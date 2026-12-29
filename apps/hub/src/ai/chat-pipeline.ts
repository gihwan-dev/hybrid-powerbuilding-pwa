import crypto from 'node:crypto';
import {
  A2UI_ACTION_TYPES,
  A2UI_COMPONENT_TYPES,
  A2UI_MAX_DEPTH,
  A2UI_MAX_NODES,
  A2UI_SURFACE_IDS,
  ChatMessageSchema,
  DailyMealTimelineSchema,
  DailyWorkoutPlanSchema,
  IsoDateSchema,
  assertNoSecretKeysInPayload,
  findPrototypePollutionPaths,
  type ChatMessage,
  type ChatProposal,
  type DailyMealTimeline,
  type DailyWorkoutPlan,
} from '@liftlog/sync-protocol';
import type { CredentialsStore } from '../credentials';
import type { AiRunRecord, HubDatabase } from '../db';
import type { RelayBridge } from '../relay-bridge';
import {
  HUB_CHAT_MAX_PROPOSALS,
  HUB_CHAT_MAX_REPLY_LENGTH,
  HubChatAiOutputSchema,
  writeHubChatAiOutputJsonSchemaFile,
  type HubChatAiOutput,
} from './chat-output-json-schema';
import { SchemaValidationError } from './pipeline';
import {
  buildProviderInvocation,
  runCliProcess,
  type BuildProviderInvocationOptions,
  type CliInvocation,
  type RunCliOptions,
  type RunCliResult,
} from './providers';
import {
  applyDailyWorkoutPlanSafetyGate,
  applyWorkoutProposalSafetyGate,
  evaluateJointPainRisk14d,
  injectChatReplySafetyNotice,
  type JointPainRiskAssessment,
} from './safety-gate';
import {
  deepSanitizeStrings,
  redactSecrets,
  sanitizeForbiddenPunctuation,
} from './sanitize';

const MAX_RETRY_ERROR_LENGTH = 350;
const MAX_AGY_ERROR_DETAIL_LENGTH = 400;
const MAX_CHAT_HISTORY_TURNS = 12;

export type TodayPlanScope = 'workout' | 'meal' | 'both';

class ChatAgyEnvelopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChatAgyEnvelopeError';
  }
}

export interface AiChatPipelineOptions {
  db: HubDatabase;
  credentials?: CredentialsStore | null;
  relayBridge?: RelayBridge | null;
  cliRunner?: (
    invocation: CliInvocation,
    options?: RunCliOptions,
  ) => Promise<RunCliResult>;
  cliOptions?: RunCliOptions;
  pathOptions?: BuildProviderInvocationOptions;
  now?: () => Date;
}

export interface ChatTurnOptions {
  dateISO?: string;
  contextHint?: string;
}

export interface AiChatRunResult {
  ok: boolean;
  skipped?: boolean;
  run: AiRunRecord | null;
  attempts: number;
  safetyTriggered: boolean;
  removedSuggestedWeights: number;
  output?: HubChatAiOutput;
  assistantMessage?: ChatMessage;
  error?: string;
}

export interface GenerateTodayPlansResult {
  ok: boolean;
  run: AiRunRecord;
  attempts: number;
  dateISO: string;
  scope: TodayPlanScope;
  safetyTriggered: boolean;
  removedSuggestedWeights: number;
  workoutPlan?: DailyWorkoutPlan;
  mealTimeline?: DailyMealTimeline;
  replyText?: string;
  error?: string;
}

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasExpectedChatKeys(obj: Record<string, unknown>): boolean {
  return typeof obj.replyText === 'string';
}

function collectBalancedJsonObjects(
  text: string,
): Array<Record<string, unknown>> {
  const results: Array<Record<string, unknown>> = [];

  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== '{') continue;

    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          const slice = text.slice(start, i + 1);
          try {
            const parsed = JSON.parse(slice) as unknown;
            if (isPlainJsonObject(parsed)) {
              results.push(parsed);
              if (hasExpectedChatKeys(parsed)) {
                return results;
              }
              start = i;
            }
          } catch {
            // Keep scanning when brace snippet is non-JSON log text
          }
          break;
        }
      }
    }
  }

  return results;
}

function looksLikeAgyEnvelope(obj: Record<string, unknown>): boolean {
  return (
    'structured_output' in obj ||
    (typeof obj.status === 'string' &&
      ('response' in obj || 'conversation_id' in obj || 'error' in obj))
  );
}

function sanitizeEnvelopeText(raw: string, maxLength: number): string {
  return sanitizeForbiddenPunctuation(redactSecrets(raw))
    .trim()
    .slice(0, maxLength);
}

function unwrapAgyEnvelope(
  obj: Record<string, unknown>,
  depth: number,
): Record<string, unknown> {
  if (depth > 0) {
    throw new ChatAgyEnvelopeError(
      'Nested AI CLI envelope did not contain a chat JSON payload',
    );
  }

  if (typeof obj.status === 'string' && obj.status !== 'SUCCESS') {
    const sanitizedStatus = sanitizeEnvelopeText(obj.status, 64) || 'UNKNOWN';
    const rawDetail = typeof obj.error === 'string' ? obj.error.trim() : '';
    const sanitizedDetail = rawDetail
      ? sanitizeEnvelopeText(rawDetail, MAX_AGY_ERROR_DETAIL_LENGTH)
      : '';
    const errorDetail = sanitizedDetail ? `: ${sanitizedDetail}` : '';
    throw new ChatAgyEnvelopeError(
      `AI CLI returned status ${sanitizedStatus}${errorDetail}`,
    );
  }

  if (isPlainJsonObject(obj.structured_output)) {
    return obj.structured_output;
  }

  if (typeof obj.response === 'string' && obj.response.trim().length > 0) {
    try {
      const extracted = extractChatJsonInternal(obj.response, depth + 1);
      if (isPlainJsonObject(extracted)) {
        return extracted;
      }
    } catch {
      throw new ChatAgyEnvelopeError(
        'AI CLI returned SUCCESS envelope without valid JSON payload in response',
      );
    }
  }

  throw new ChatAgyEnvelopeError(
    'AI CLI returned empty SUCCESS envelope without structured_output or response payload',
  );
}

function extractChatJsonInternal(rawStdout: string, depth: number): unknown {
  const trimmed = rawStdout.trim();
  if (!trimmed) {
    throw new Error('AI CLI returned empty stdout');
  }

  const candidates: Array<Record<string, unknown>> = [];
  let parsedAsSingleDirectObject = false;

  try {
    const direct = JSON.parse(trimmed) as unknown;
    if (isPlainJsonObject(direct)) {
      if (hasExpectedChatKeys(direct)) {
        return direct;
      }
      candidates.push(direct);
      parsedAsSingleDirectObject = true;
    }
  } catch {
    // Fall through to fenced / balanced extraction
  }

  if (!parsedAsSingleDirectObject) {
    const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
    for (const match of trimmed.matchAll(fenceRegex)) {
      const inner = match[1]?.trim();
      if (!inner) continue;
      try {
        const parsed = JSON.parse(inner) as unknown;
        if (isPlainJsonObject(parsed)) {
          if (hasExpectedChatKeys(parsed)) {
            return parsed;
          }
          candidates.push(parsed);
        }
      } catch {
        for (const balanced of collectBalancedJsonObjects(inner)) {
          if (hasExpectedChatKeys(balanced)) {
            return balanced;
          }
          candidates.push(balanced);
        }
      }
    }

    for (const balanced of collectBalancedJsonObjects(trimmed)) {
      if (hasExpectedChatKeys(balanced)) {
        return balanced;
      }
      candidates.push(balanced);
    }
  }

  if (depth === 0) {
    const agyEnvelopes: Array<Record<string, unknown>> = [];
    const nonEnvelopes: Array<Record<string, unknown>> = [];

    for (const candidate of candidates) {
      if (looksLikeAgyEnvelope(candidate)) {
        agyEnvelopes.push(candidate);
      } else {
        nonEnvelopes.push(candidate);
      }
    }

    let firstUnwrapped: Record<string, unknown> | null = null;
    let firstEnvelopeError: ChatAgyEnvelopeError | null = null;

    for (const envelope of agyEnvelopes) {
      try {
        const unwrapped = unwrapAgyEnvelope(envelope, depth);
        if (hasExpectedChatKeys(unwrapped)) {
          return unwrapped;
        }
        if (!firstUnwrapped) {
          firstUnwrapped = unwrapped;
        }
      } catch (error) {
        if (error instanceof ChatAgyEnvelopeError) {
          if (!firstEnvelopeError) {
            firstEnvelopeError = error;
          }
        } else {
          throw error;
        }
      }
    }

    if (firstUnwrapped) return firstUnwrapped;
    if (firstEnvelopeError) throw firstEnvelopeError;
    if (nonEnvelopes.length > 0) return nonEnvelopes[0];
  } else if (candidates.length > 0) {
    return candidates[0];
  }

  throw new Error('No valid JSON object found in AI CLI stdout');
}

export function extractChatJsonFromCliOutput(rawStdout: string): unknown {
  return extractChatJsonInternal(rawStdout, 0);
}

function formatLocalIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseIsoDateToUtcDays(dateISO: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) return null;
  const [yStr, mStr, dStr] = dateISO.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return Math.floor(date.getTime() / 86_400_000);
}

function filterRecent14dByDateIso(
  records: ReadonlyArray<Record<string, unknown>>,
  referenceDateISO: string,
): Array<Record<string, unknown>> {
  const refDays = parseIsoDateToUtcDays(referenceDateISO);
  if (refDays === null) return records.slice(0, 30);

  return records.filter((item) => {
    const dateISO = typeof item.dateISO === 'string' ? item.dateISO : '';
    const days = parseIsoDateToUtcDays(dateISO);
    if (days === null) return false;
    const ageDays = refDays - days;
    return ageDays >= -1 && ageDays <= 13;
  });
}

export interface ChatContextBundle {
  referenceDateISO: string;
  generatedAt: string;
  recentChatMessages: Array<Record<string, unknown>>;
  activeCycle: Record<string, unknown> | null;
  profile: Record<string, unknown> | null;
  recentBodyCheckIns14d: Array<Record<string, unknown>>;
  recentWorkouts: Array<Record<string, unknown>>;
  todayWorkoutPlan: Record<string, unknown> | null;
  todayMealTimeline: Record<string, unknown> | null;
  dietProfile: Record<string, unknown> | null;
  activeA2uiSurfaces: Record<string, Record<string, unknown>>;
  dynamicFormSchemas: Record<string, Record<string, unknown>>;
  recentDynamicRecords14d: Array<Record<string, unknown>>;
  jointPainRisk14d: JointPainRiskAssessment;
  triggerMessage?: Record<string, unknown>;
  contextHint?: string;
}

export function buildChatContextBundle(
  db: HubDatabase,
  referenceDateISO: string,
  nowIso: string,
  options?: {
    triggerMessage?: Record<string, unknown>;
    contextHint?: string;
  },
): ChatContextBundle {
  const overview = db.getOverviewSnapshot({ recentLimit: 30 });
  const v3State = db.getV3StateSnapshot({ recentLimit: 100 });
  const recentBodyCheckIns14d = filterRecent14dByDateIso(
    overview.bodyCheckIns,
    referenceDateISO,
  );
  const recentDynamicRecords14d = filterRecent14dByDateIso(
    v3State.recentDynamicRecords,
    referenceDateISO,
  );
  const schemaList = Object.values(v3State.dynamicFormSchemas);

  const jointPainRisk14d = evaluateJointPainRisk14d(
    overview.bodyCheckIns,
    referenceDateISO,
    {
      schemas: schemaList,
      records: v3State.recentDynamicRecords,
    },
  );

  return {
    referenceDateISO,
    generatedAt: nowIso,
    recentChatMessages: db.listChatMessages(MAX_CHAT_HISTORY_TURNS),
    activeCycle: overview.activeCycle,
    profile: overview.profile,
    recentBodyCheckIns14d,
    recentWorkouts: overview.workouts.slice(0, 14),
    todayWorkoutPlan: v3State.dailyWorkoutPlans[referenceDateISO] ?? null,
    todayMealTimeline: v3State.dailyMealTimelines[referenceDateISO] ?? null,
    dietProfile: v3State.dietProfile,
    activeA2uiSurfaces: v3State.a2uiSurfaces,
    dynamicFormSchemas: v3State.dynamicFormSchemas,
    recentDynamicRecords14d,
    jointPainRisk14d,
    ...(options?.triggerMessage
      ? { triggerMessage: options.triggerMessage }
      : {}),
    ...(options?.contextHint ? { contextHint: options.contextHint } : {}),
  };
}

export function buildChatPrompt(context: ChatContextBundle): string {
  return [
    '당신은 하이브리드 파워빌딩, 식단, 화면 커스터마이징(A2UI)을 함께 지원하는 개인 AI 코치입니다.',
    '아래 사용자 컨텍스트와 대화 기록을 읽고, 정확히 하나의 JSON 객체 { "replyText": "...", "proposals": [...] } 만 출력하세요.',
    '핵심 규칙:',
    '1. 마크다운 코드펜스나 앞뒤 설명 없이 순수 JSON 객체만 출력하세요.',
    `2. replyText는 자연스러운 한국어 해요체로 작성하고 최대 ${HUB_CHAT_MAX_REPLY_LENGTH}자 이내로 유지하세요.`,
    '3. 의학적 진단이나 치료 표현을 절대 사용하지 말고, 가운뎃점과 긴 대시도 절대 사용하지 마세요.',
    `4. proposals는 선택적 배열(최대 ${HUB_CHAT_MAX_PROPOSALS}개)이며 필요한 경우에만 아래 6종 제안 카드를 포함하세요:`,
    '   - workout_plan: 오늘의 동적 운동 생성 또는 재구성 (DailyWorkoutPlan)',
    '   - meal_timeline: 시간표 기반 오늘의 식단 생성 또는 결식, 외식 재분배 (DailyMealTimeline)',
    '   - diet_profile: 모호한 목표나 선호 음식에서 역산한 칼로리, 탄단지, 식사 시간 프로필 (DietProfile)',
    '   - cycle_direction: 상위 사이클 방향 제안 (AiCycleProposal)',
    '   - dynamic_form_schema: 어깨 통증 입력 등 새 데이터 수집 폼 스키마 정의 (DynamicFormSchemaDef, 관절 통증 필드는 safetyTag: "joint_pain" 및 bodyRegion 지정)',
    `   - a2ui_surface: 허용된 18종 컴포넌트(${A2UI_COMPONENT_TYPES.join(', ')})와 허용된 액션(${A2UI_ACTION_TYPES.join(', ')}), 허용된 surfaceId(${A2UI_SURFACE_IDS.join(', ')})만 사용해 최대 깊이 ${A2UI_MAX_DEPTH}, 최대 노드 ${A2UI_MAX_NODES}개로 구성한 화면 패치`,
    '5. 모호한 식단 요청이 오면 diet_profile과 meal_timeline 제안을 함께 구성해 주세요.',
    '6. 특정 부위 통증이나 맞춤 추적 요청이 오면 dynamic_form_schema와 연결된 a2ui_surface 제안을 함께 구성해 주세요.',
    '7. 최근 14일 관절 통증 위험 신호(NRS 6 이상 또는 2주 지속 NRS 3 이상)가 있으면 고중량이나 중량 증량 제안을 넣지 말고 관절 보호 안내를 포함하세요.',
    '8. 토큰, 비밀키, 비밀번호, 프로토타입 키(__proto__, constructor, prototype)를 절대 출력하지 마세요.',
    '',
    '컨텍스트 JSON:',
    JSON.stringify(context, null, 2),
  ].join('\n');
}

export function buildTodayPlansPrompt(
  context: ChatContextBundle,
  scope: TodayPlanScope,
): string {
  const requiredKinds: string[] = [];
  if (scope === 'workout' || scope === 'both') {
    requiredKinds.push('workout_plan');
  }
  if (scope === 'meal' || scope === 'both') {
    requiredKinds.push('meal_timeline');
  }

  return [
    buildChatPrompt(context),
    '',
    `추가 지시: 기준 날짜 ${context.referenceDateISO}의 오늘 계획을 생성하세요.`,
    `proposals 배열에 반드시 다음 kind를 포함해야 합니다: ${requiredKinds.join(', ')}.`,
    `각 제안의 dateISO는 반드시 "${context.referenceDateISO}" 이어야 합니다.`,
  ].join('\n');
}

function sanitizeRetryErrorLine(raw: string): string {
  return sanitizeForbiddenPunctuation(redactSecrets(raw))
    .trim()
    .slice(0, MAX_RETRY_ERROR_LENGTH);
}

export function buildChatRetryPrompt(
  originalPrompt: string,
  validationError: string,
  validationErrors: readonly string[] = [],
): string {
  const rawList =
    validationErrors.length > 0 ? validationErrors : [validationError];
  const sanitizedItems = rawList
    .map((issue) => sanitizeRetryErrorLine(issue))
    .filter((issue) => issue.length > 0);
  const errorLines =
    sanitizedItems.length > 0
      ? sanitizedItems.map((issue) => `- ${issue}`)
      : ['- Chat AI output validation failed'];

  return [
    originalPrompt,
    '',
    '이전 응답이 스키마 또는 보안 검증에 실패했습니다.',
    '검증 오류 목록 (validationErrors):',
    ...errorLines,
    '위 오류를 모두 수정해 마크다운 코드펜스나 앞뒤 설명 없이 순수 JSON 객체 { "replyText": "...", "proposals": [...] } 만 다시 출력하세요.',
  ].join('\n');
}

function validateAndParseChatOutput(
  rawStdout: string,
  requiredProposalKinds?: readonly ChatProposal['kind'][],
): HubChatAiOutput {
  const extracted = extractChatJsonFromCliOutput(rawStdout);
  const protoPaths = findPrototypePollutionPaths(extracted, 'chat_ai_output');
  if (protoPaths.length > 0) {
    throw new SchemaValidationError(
      protoPaths.map((p) => `Forbidden prototype pollution key at ${p}`),
    );
  }
  assertNoSecretKeysInPayload(extracted, 'chat_ai_output');
  const sanitized = deepSanitizeStrings(extracted);
  const parsed = HubChatAiOutputSchema.safeParse(sanitized);
  if (!parsed.success) {
    const validationErrors = parsed.error.issues.map(
      (issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`,
    );
    throw new SchemaValidationError(validationErrors);
  }

  if (requiredProposalKinds && requiredProposalKinds.length > 0) {
    const presentKinds = new Set(parsed.data.proposals.map((p) => p.kind));
    const missing = requiredProposalKinds.filter(
      (kind) => !presentKinds.has(kind),
    );
    if (missing.length > 0) {
      throw new SchemaValidationError([
        `proposals must include required kinds: ${missing.join(', ')}`,
      ]);
    }
  }

  return parsed.data;
}

export class AiChatPipeline {
  private readonly db: HubDatabase;
  private readonly credentials: CredentialsStore | null;
  private readonly relayBridge: RelayBridge | null;
  private readonly cliRunner: (
    invocation: CliInvocation,
    options?: RunCliOptions,
  ) => Promise<RunCliResult>;
  private readonly cliOptions?: RunCliOptions;
  private readonly pathOptions?: BuildProviderInvocationOptions;
  private readonly now: () => Date;

  private activeAbortController: AbortController | null = null;

  constructor(options: AiChatPipelineOptions) {
    this.db = options.db;
    this.credentials = options.credentials ?? null;
    this.relayBridge = options.relayBridge ?? null;
    this.cliRunner = options.cliRunner ?? runCliProcess;
    this.cliOptions = options.cliOptions;
    this.pathOptions = options.pathOptions;
    this.now = options.now ?? (() => new Date());
  }

  abortActiveRun(): void {
    this.activeAbortController?.abort();
  }

  private maskError(rawMessage: string): string {
    const extraSecrets: Array<string | null> = [];
    if (this.credentials) {
      try {
        extraSecrets.push(this.credentials.getDeviceToken());
        extraSecrets.push(this.credentials.getBootstrapSecret());
      } catch {
        // Ignore credential read errors during error masking
      }
    }
    return redactSecrets(rawMessage, extraSecrets);
  }

  private formatRetryErrorMessage(rawMessage: string): string {
    return sanitizeForbiddenPunctuation(this.maskError(rawMessage))
      .trim()
      .slice(0, MAX_RETRY_ERROR_LENGTH);
  }

  private safeFailRun(
    runId: string,
    fallbackRun: AiRunRecord,
    rawErrorMessage: string,
  ): { run: AiRunRecord; maskedError: string } {
    const maskedError = this.maskError(rawErrorMessage);
    const finishedAt = this.now().toISOString();
    try {
      const updated = this.db.failAiRun(runId, {
        finishedAt,
        errorMessage: maskedError,
      });
      if (updated) {
        return { run: updated, maskedError };
      }
    } catch {
      // Database may already be closed during shutdown
    }
    return {
      run: {
        ...fallbackRun,
        status: 'failed',
        finishedAt,
        errorMessage: maskedError,
      },
      maskedError,
    };
  }

  private async executePromptWithRetry(params: {
    basePrompt: string;
    runController: AbortController;
    requiredProposalKinds?: readonly ChatProposal['kind'][];
  }): Promise<{
    output: HubChatAiOutput | null;
    attempts: number;
    lastError: string;
  }> {
    const config = this.db.getAiConfig();
    let validatedOutput: HubChatAiOutput | null = null;
    let lastError = 'Unknown AI chat pipeline error';
    let lastValidationErrors: readonly string[] = [];
    let attempts = 0;

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (params.runController.signal.aborted) {
        lastError = 'AI chat run aborted due to hub shutdown';
        break;
      }

      const prompt =
        attempt === 1
          ? params.basePrompt
          : buildChatRetryPrompt(
              params.basePrompt,
              this.formatRetryErrorMessage(lastError),
              lastValidationErrors.map((issue) =>
                this.formatRetryErrorMessage(issue),
              ),
            );

      let invocation: CliInvocation | null = null;
      let chatSchemaCleanup: (() => void) | null = null;

      try {
        try {
          let effectivePathOptions = this.pathOptions;
          if (config.provider === 'agy' && !this.pathOptions?.jsonSchemaPath) {
            const tempSchema = writeHubChatAiOutputJsonSchemaFile(
              this.pathOptions?.tempDir,
            );
            chatSchemaCleanup = tempSchema.cleanup;
            effectivePathOptions = {
              ...this.pathOptions,
              jsonSchemaPath: tempSchema.filePath,
            };
          }

          invocation = buildProviderInvocation(
            config,
            prompt,
            effectivePathOptions,
          );
        } catch (error) {
          lastError =
            error instanceof Error
              ? error.message
              : 'Failed to resolve AI CLI provider';
          lastValidationErrors = [];
          break;
        }

        attempts = attempt;

        let cliResult: RunCliResult;
        try {
          const mergedSignal = this.cliOptions?.signal
            ? AbortSignal.any([
                this.cliOptions.signal,
                params.runController.signal,
              ])
            : params.runController.signal;
          cliResult = await this.cliRunner(invocation, {
            ...this.cliOptions,
            signal: mergedSignal,
          });
        } catch (error) {
          lastError =
            error instanceof Error
              ? error.message
              : 'Failed to spawn AI CLI process';
          lastValidationErrors = [];
          continue;
        }

        if (cliResult.aborted || params.runController.signal.aborted) {
          lastError = 'AI CLI aborted due to hub shutdown';
          break;
        }

        if (cliResult.timedOut) {
          lastError = `AI CLI timed out after ${cliResult.durationMs}ms`;
          break;
        }

        if (cliResult.exitCode !== 0) {
          const stderrSnippet = this.maskError(cliResult.stderr.trim()).slice(
            0,
            400,
          );
          lastError = `AI CLI exited with code ${cliResult.exitCode}${stderrSnippet ? `: ${stderrSnippet}` : ''}`;
          lastValidationErrors = [];
          continue;
        }

        try {
          validatedOutput = validateAndParseChatOutput(
            cliResult.stdout,
            params.requiredProposalKinds,
          );
          break;
        } catch (error) {
          lastError =
            error instanceof Error
              ? error.message
              : 'AI chat output validation failed';
          lastValidationErrors =
            error instanceof SchemaValidationError
              ? error.validationErrors
              : [];
        }
      } finally {
        invocation?.cleanup?.();
        chatSchemaCleanup?.();
      }
    }

    return {
      output: validatedOutput,
      attempts,
      lastError,
    };
  }

  private applySafetyGateToChatOutput(
    output: HubChatAiOutput,
    risk: JointPainRiskAssessment,
  ): {
    output: HubChatAiOutput;
    removedSuggestedWeights: number;
  } {
    if (!risk.triggered) {
      return { output, removedSuggestedWeights: 0 };
    }

    let removedSuggestedWeights = 0;
    const gatedProposals: ChatProposal[] = output.proposals.map((proposal) => {
      if (proposal.kind !== 'workout_plan') {
        return proposal;
      }
      const gated = applyWorkoutProposalSafetyGate(proposal, risk);
      removedSuggestedWeights += gated.removedSuggestedWeights;
      return gated.proposal;
    });

    const gatedReplyText = injectChatReplySafetyNotice(
      output.replyText,
      risk,
      HUB_CHAT_MAX_REPLY_LENGTH,
    );

    const sanitized = deepSanitizeStrings({
      replyText: gatedReplyText,
      proposals: gatedProposals,
    });
    assertNoSecretKeysInPayload(sanitized, 'chat_ai_output_final');
    const finalOutput = HubChatAiOutputSchema.parse(sanitized);

    return {
      output: finalOutput,
      removedSuggestedWeights,
    };
  }

  private async syncRelayIfActive(runController: AbortController): Promise<void> {
    if (
      runController.signal.aborted ||
      !this.relayBridge ||
      this.relayBridge.getStatus().state === 'unconfigured'
    ) {
      return;
    }
    try {
      await this.relayBridge.syncNow();
    } catch {
      // Local events remain safely queued in SQLite with pushed_to_relay = 0
    }
  }

  private markUserMessageStatus(
    userMessage: ChatMessage,
    status: 'completed' | 'failed',
    nowIso: string,
  ): void {
    const updatedUserMessage: ChatMessage = ChatMessageSchema.parse({
      ...userMessage,
      status,
    });
    this.db.recordLocalEvent(
      {
        eventId: `evt_chat_status_${crypto.randomUUID()}`,
        entityType: 'chat_message',
        entityKey: userMessage.messageId,
        payload: updatedUserMessage as unknown as Record<string, unknown>,
        clientUpdatedAt: nowIso,
      },
      this.db.getHubDeviceId(),
      nowIso,
    );
  }

  /**
   * Generates a real-time AI chat reply (and optional structured v3 proposals)
   * for a stored user `chat_message`. Skips cleanly if the message has already
   * been replied to (`inReplyToMessageId` dedup guard).
   */
  async replyToUserMessage(
    userMessageId: string,
    options?: ChatTurnOptions,
  ): Promise<AiChatRunResult> {
    if (this.db.hasRepliedToChatMessage(userMessageId)) {
      return {
        ok: true,
        skipped: true,
        run: null,
        attempts: 0,
        safetyTriggered: false,
        removedSuggestedWeights: 0,
      };
    }

    const userSnapshot = this.db.getSnapshot('chat_message', userMessageId);
    if (!userSnapshot || userSnapshot.deleted || !userSnapshot.payload) {
      return {
        ok: false,
        run: null,
        attempts: 0,
        safetyTriggered: false,
        removedSuggestedWeights: 0,
        error: `User chat message "${userMessageId}" not found`,
      };
    }

    const parsedUserMsg = ChatMessageSchema.safeParse(userSnapshot.payload);
    if (!parsedUserMsg.success || parsedUserMsg.data.role !== 'user') {
      return {
        ok: false,
        run: null,
        attempts: 0,
        safetyTriggered: false,
        removedSuggestedWeights: 0,
        error: `Chat message "${userMessageId}" is not a valid user message`,
      };
    }

    const userMessage = parsedUserMsg.data;
    const config = this.db.getAiConfig();
    const startDate = this.now();
    const startedAt = startDate.toISOString();
    const validDate = options?.dateISO
      ? IsoDateSchema.safeParse(options.dateISO)
      : null;
    const referenceDateISO = validDate?.success
      ? validDate.data
      : formatLocalIsoDate(startDate);
    const basedOnSeq = this.db.getLastPulledSeq();
    const runId = `airun_chat_${crypto.randomUUID()}`;

    const initialRun = this.db.createAiRun({
      id: runId,
      trigger: `chat:${userMessageId}`,
      provider: config.provider,
      startedAt,
      basedOnSeq,
    });

    const runController = new AbortController();
    this.activeAbortController = runController;
    let attempts = 0;

    try {
      const context = buildChatContextBundle(
        this.db,
        referenceDateISO,
        startedAt,
        {
          triggerMessage: userMessage as unknown as Record<string, unknown>,
          contextHint: options?.contextHint,
        },
      );
      const basePrompt = buildChatPrompt(context);

      const execResult = await this.executePromptWithRetry({
        basePrompt,
        runController,
      });
      attempts = execResult.attempts;

      if (!execResult.output) {
        const { run: failedRun, maskedError } = this.safeFailRun(
          runId,
          initialRun,
          execResult.lastError,
        );
        if (!runController.signal.aborted) {
          try {
            this.markUserMessageStatus(
              userMessage,
              'failed',
              this.now().toISOString(),
            );
            await this.syncRelayIfActive(runController);
          } catch {
            // Keep failure handling resilient during shutdown
          }
        }
        return {
          ok: false,
          run: failedRun,
          attempts,
          safetyTriggered: context.jointPainRisk14d.triggered,
          removedSuggestedWeights: 0,
          error: maskedError,
        };
      }

      const gated = this.applySafetyGateToChatOutput(
        execResult.output,
        context.jointPainRisk14d,
      );
      const finalOutput = gated.output;

      const finishedAt = this.now().toISOString();
      const hubDeviceId = this.db.getHubDeviceId();
      const assistantMessageId = `msg_ai_${crypto.randomUUID()}`;

      const assistantMessage: ChatMessage = ChatMessageSchema.parse({
        messageId: assistantMessageId,
        role: 'assistant',
        text: finalOutput.replyText,
        createdAt: finishedAt,
        status: 'completed',
        inReplyToMessageId: userMessageId,
        ...(finalOutput.proposals.length > 0
          ? { proposals: finalOutput.proposals }
          : {}),
      });

      assertNoSecretKeysInPayload(
        assistantMessage,
        `chat_message.${assistantMessageId}`,
      );

      this.db.recordLocalEvent(
        {
          eventId: `evt_chat_reply_${crypto.randomUUID()}`,
          entityType: 'chat_message',
          entityKey: assistantMessageId,
          payload: assistantMessage as unknown as Record<string, unknown>,
          clientUpdatedAt: finishedAt,
        },
        hubDeviceId,
        finishedAt,
      );

      this.db.recordChatReply(userMessageId, assistantMessageId, finishedAt);
      this.markUserMessageStatus(userMessage, 'completed', finishedAt);

      const completedRun = this.db.completeAiRun(runId, {
        finishedAt,
        producedPlanRevision: `chat-${assistantMessageId}`,
        producedCoachRevision: `chat-${assistantMessageId}`,
        summary: finalOutput.replyText.slice(0, 140),
      })!;

      await this.syncRelayIfActive(runController);

      return {
        ok: true,
        run: completedRun,
        attempts,
        safetyTriggered: context.jointPainRisk14d.triggered,
        removedSuggestedWeights: gated.removedSuggestedWeights,
        output: finalOutput,
        assistantMessage,
      };
    } catch (error) {
      const rawMessage =
        error instanceof Error
          ? error.message
          : 'Unexpected AI chat pipeline failure';
      const { run: failedRun, maskedError } = this.safeFailRun(
        runId,
        initialRun,
        rawMessage,
      );
      return {
        ok: false,
        run: failedRun,
        attempts,
        safetyTriggered: false,
        removedSuggestedWeights: 0,
        error: maskedError,
      };
    } finally {
      if (this.activeAbortController === runController) {
        this.activeAbortController = null;
      }
    }
  }

  /**
   * Generates today's dynamic workout plan and/or meal timeline via AI CLI,
   * applies the 14-day joint pain safety gate, stores `daily_workout_plan` /
   * `daily_meal_timeline` local events, and pushes to Relay.
   */
  async generateTodayPlans(
    dateISO?: string,
    scope: TodayPlanScope = 'both',
  ): Promise<GenerateTodayPlansResult> {
    const startDate = this.now();
    const startedAt = startDate.toISOString();
    const validDate = dateISO ? IsoDateSchema.safeParse(dateISO) : null;
    const targetDateISO = validDate?.success
      ? validDate.data
      : formatLocalIsoDate(startDate);
    const config = this.db.getAiConfig();
    const basedOnSeq = this.db.getLastPulledSeq();
    const runId = `airun_today_${crypto.randomUUID()}`;

    const initialRun = this.db.createAiRun({
      id: runId,
      trigger: `today_plans:${scope}:${targetDateISO}`,
      provider: config.provider,
      startedAt,
      basedOnSeq,
    });

    const runController = new AbortController();
    this.activeAbortController = runController;
    let attempts = 0;

    try {
      const context = buildChatContextBundle(
        this.db,
        targetDateISO,
        startedAt,
      );
      const basePrompt = buildTodayPlansPrompt(context, scope);
      const requiredProposalKinds: ChatProposal['kind'][] = [];
      if (scope === 'workout' || scope === 'both') {
        requiredProposalKinds.push('workout_plan');
      }
      if (scope === 'meal' || scope === 'both') {
        requiredProposalKinds.push('meal_timeline');
      }

      const execResult = await this.executePromptWithRetry({
        basePrompt,
        runController,
        requiredProposalKinds,
      });
      attempts = execResult.attempts;

      if (!execResult.output) {
        const { run: failedRun, maskedError } = this.safeFailRun(
          runId,
          initialRun,
          execResult.lastError,
        );
        return {
          ok: false,
          run: failedRun,
          attempts,
          dateISO: targetDateISO,
          scope,
          safetyTriggered: context.jointPainRisk14d.triggered,
          removedSuggestedWeights: 0,
          error: maskedError,
        };
      }

      const gated = this.applySafetyGateToChatOutput(
        execResult.output,
        context.jointPainRisk14d,
      );
      const finalOutput = gated.output;
      const finishedAt = this.now().toISOString();
      const hubDeviceId = this.db.getHubDeviceId();

      let savedWorkoutPlan: DailyWorkoutPlan | undefined;
      let savedMealTimeline: DailyMealTimeline | undefined;
      let removedSuggestedWeights = gated.removedSuggestedWeights;

      if (scope === 'workout' || scope === 'both') {
        const workoutProp = finalOutput.proposals.find(
          (p): p is Extract<ChatProposal, { kind: 'workout_plan' }> =>
            p.kind === 'workout_plan',
        );
        if (workoutProp) {
          const existingPlanSnap = this.db.getSnapshot(
            'daily_workout_plan',
            targetDateISO,
          );
          const existingRev =
            existingPlanSnap &&
            !existingPlanSnap.deleted &&
            typeof existingPlanSnap.payload?.revision === 'number'
              ? existingPlanSnap.payload.revision
              : 0;

          let candidatePlan: DailyWorkoutPlan = DailyWorkoutPlanSchema.parse(
            deepSanitizeStrings({
              ...workoutProp.plan,
              dateISO: targetDateISO,
              revision: Math.max(workoutProp.plan.revision, existingRev + 1),
              generatedBy: 'ai',
              generatedAt: finishedAt,
            }),
          );

          if (context.jointPainRisk14d.triggered) {
            const planGated = applyDailyWorkoutPlanSafetyGate(
              candidatePlan,
              context.jointPainRisk14d,
            );
            candidatePlan = planGated.plan;
            removedSuggestedWeights = Math.max(
              removedSuggestedWeights,
              planGated.removedSuggestedWeights,
            );
          }

          assertNoSecretKeysInPayload(
            candidatePlan,
            `daily_workout_plan.${targetDateISO}`,
          );

          this.db.recordLocalEvent(
            {
              eventId: `evt_daily_workout_${crypto.randomUUID()}`,
              entityType: 'daily_workout_plan',
              entityKey: targetDateISO,
              payload: candidatePlan as unknown as Record<string, unknown>,
              clientUpdatedAt: finishedAt,
            },
            hubDeviceId,
            finishedAt,
          );
          savedWorkoutPlan = candidatePlan;
        }
      }

      if (scope === 'meal' || scope === 'both') {
        const mealProp = finalOutput.proposals.find(
          (p): p is Extract<ChatProposal, { kind: 'meal_timeline' }> =>
            p.kind === 'meal_timeline',
        );
        if (mealProp) {
          const existingMealSnap = this.db.getSnapshot(
            'daily_meal_timeline',
            targetDateISO,
          );
          const existingRev =
            existingMealSnap &&
            !existingMealSnap.deleted &&
            typeof existingMealSnap.payload?.revision === 'number'
              ? existingMealSnap.payload.revision
              : 0;

          const candidateTimeline: DailyMealTimeline =
            DailyMealTimelineSchema.parse(
              deepSanitizeStrings({
                ...mealProp.timeline,
                dateISO: targetDateISO,
                revision: Math.max(mealProp.timeline.revision, existingRev + 1),
                updatedAt: finishedAt,
              }),
            );

          assertNoSecretKeysInPayload(
            candidateTimeline,
            `daily_meal_timeline.${targetDateISO}`,
          );

          this.db.recordLocalEvent(
            {
              eventId: `evt_daily_meal_${crypto.randomUUID()}`,
              entityType: 'daily_meal_timeline',
              entityKey: targetDateISO,
              payload: candidateTimeline as unknown as Record<string, unknown>,
              clientUpdatedAt: finishedAt,
            },
            hubDeviceId,
            finishedAt,
          );
          savedMealTimeline = candidateTimeline;
        }
      }

      const completedRun = this.db.completeAiRun(runId, {
        finishedAt,
        producedPlanRevision: savedWorkoutPlan
          ? `workout-${targetDateISO}-r${savedWorkoutPlan.revision}`
          : `today-${scope}-${targetDateISO}`,
        producedCoachRevision: savedMealTimeline
          ? `meal-${targetDateISO}-r${savedMealTimeline.revision}`
          : `today-${scope}-${targetDateISO}`,
        summary: finalOutput.replyText.slice(0, 140),
      })!;

      await this.syncRelayIfActive(runController);

      return {
        ok: true,
        run: completedRun,
        attempts,
        dateISO: targetDateISO,
        scope,
        safetyTriggered: context.jointPainRisk14d.triggered,
        removedSuggestedWeights,
        ...(savedWorkoutPlan ? { workoutPlan: savedWorkoutPlan } : {}),
        ...(savedMealTimeline ? { mealTimeline: savedMealTimeline } : {}),
        replyText: finalOutput.replyText,
      };
    } catch (error) {
      const rawMessage =
        error instanceof Error
          ? error.message
          : 'Unexpected generateTodayPlans failure';
      const { run: failedRun, maskedError } = this.safeFailRun(
        runId,
        initialRun,
        rawMessage,
      );
      return {
        ok: false,
        run: failedRun,
        attempts,
        dateISO: targetDateISO,
        scope,
        safetyTriggered: false,
        removedSuggestedWeights: 0,
        error: maskedError,
      };
    } finally {
      if (this.activeAbortController === runController) {
        this.activeAbortController = null;
      }
    }
  }
}
