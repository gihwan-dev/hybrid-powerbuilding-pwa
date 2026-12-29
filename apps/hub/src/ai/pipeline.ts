import crypto from 'node:crypto';
import {
  AiPipelineOutputSchema,
  assertNoSecretKeysInPayload,
  type AiPipelineOutput,
} from '@liftlog/sync-protocol';
import type { CredentialsStore } from '../credentials';
import type { AiRunRecord, HubDatabase, HubOverviewSnapshot } from '../db';
import type { RelayBridge } from '../relay-bridge';
import {
  buildProviderInvocation,
  runCliProcess,
  type BuildProviderInvocationOptions,
  type CliInvocation,
  type RunCliOptions,
  type RunCliResult,
} from './providers';
import { applySafetyGate } from './safety-gate';
import {
  deepSanitizeStrings,
  redactSecrets,
  sanitizeForbiddenPunctuation,
} from './sanitize';

const MAX_RETRY_ERROR_LENGTH = 350;
const MAX_AGY_ERROR_DETAIL_LENGTH = 400;

export class SchemaValidationError extends Error {
  readonly validationErrors: readonly string[];

  constructor(validationErrors: readonly string[]) {
    super(`Schema validation failed: ${validationErrors.join('; ')}`);
    this.name = 'SchemaValidationError';
    this.validationErrors = [...validationErrors];
  }
}

class AgyEnvelopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgyEnvelopeError';
  }
}

export interface AiPipelineOptions {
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

export interface AiPipelineRunResult {
  ok: boolean;
  run: AiRunRecord;
  attempts: number;
  safetyTriggered: boolean;
  blockedWeightIncreases: number;
  output?: AiPipelineOutput;
  error?: string;
}

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasExpectedCoachingKeys(obj: Record<string, unknown>): boolean {
  return 'aiPlan' in obj && 'aiCoach' in obj;
}

function collectBalancedJsonObjects(text: string): Array<Record<string, unknown>> {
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
              if (hasExpectedCoachingKeys(parsed)) {
                return results;
              }
              // Advance past the parsed object so we don't re-scan nested objects first
              start = i;
            }
          } catch {
            // Invalid brace snippet (e.g. log preamble like opts={foo:bar}); keep scanning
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

function unwrapAgyJsonEnvelope(
  obj: Record<string, unknown>,
  depth: number,
): Record<string, unknown> {
  if (depth > 0) {
    throw new AgyEnvelopeError(
      'Nested AI CLI envelope did not contain a coaching JSON payload',
    );
  }

  if (typeof obj.status === 'string' && obj.status !== 'SUCCESS') {
    const sanitizedStatus = sanitizeEnvelopeText(obj.status, 64) || 'UNKNOWN';
    const rawDetail = typeof obj.error === 'string' ? obj.error.trim() : '';
    const sanitizedDetail = rawDetail
      ? sanitizeEnvelopeText(rawDetail, MAX_AGY_ERROR_DETAIL_LENGTH)
      : '';
    const errorDetail = sanitizedDetail ? `: ${sanitizedDetail}` : '';
    throw new AgyEnvelopeError(
      `AI CLI returned status ${sanitizedStatus}${errorDetail}`,
    );
  }

  if (isPlainJsonObject(obj.structured_output)) {
    return obj.structured_output;
  }

  if (typeof obj.response === 'string' && obj.response.trim().length > 0) {
    try {
      const extracted = extractJsonFromCliOutputInternal(
        obj.response,
        depth + 1,
      );
      if (isPlainJsonObject(extracted)) {
        return extracted;
      }
    } catch {
      throw new AgyEnvelopeError(
        'AI CLI returned SUCCESS envelope without valid JSON payload in response',
      );
    }
  }

  throw new AgyEnvelopeError(
    'AI CLI returned empty SUCCESS envelope without structured_output or response payload',
  );
}

function extractJsonFromCliOutputInternal(
  rawStdout: string,
  depth: number,
): unknown {
  const trimmed = rawStdout.trim();
  if (!trimmed) {
    throw new Error('AI CLI returned empty stdout');
  }

  const candidates: Array<Record<string, unknown>> = [];
  let parsedAsSingleDirectObject = false;

  // 1. Direct JSON parse
  try {
    const direct = JSON.parse(trimmed) as unknown;
    if (isPlainJsonObject(direct)) {
      if (hasExpectedCoachingKeys(direct)) {
        return direct;
      }
      candidates.push(direct);
      parsedAsSingleDirectObject = true;
    }
  } catch {
    // Fall through to fenced / balanced extraction
  }

  if (!parsedAsSingleDirectObject) {
    // 2. Scan all fenced code blocks
    const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
    for (const match of trimmed.matchAll(fenceRegex)) {
      const inner = match[1]?.trim();
      if (!inner) continue;
      try {
        const parsed = JSON.parse(inner) as unknown;
        if (isPlainJsonObject(parsed)) {
          if (hasExpectedCoachingKeys(parsed)) {
            return parsed;
          }
          candidates.push(parsed);
        }
      } catch {
        for (const balanced of collectBalancedJsonObjects(inner)) {
          if (hasExpectedCoachingKeys(balanced)) {
            return balanced;
          }
          candidates.push(balanced);
        }
      }
    }

    // 3. Scan all balanced top-level `{ ... }` snippets in raw stdout
    for (const balanced of collectBalancedJsonObjects(trimmed)) {
      if (hasExpectedCoachingKeys(balanced)) {
        return balanced;
      }
      candidates.push(balanced);
    }
  }

  // Evaluate agy envelopes only after checking all candidates for direct coaching payloads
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
    let firstEnvelopeError: AgyEnvelopeError | null = null;

    for (const envelope of agyEnvelopes) {
      try {
        const unwrapped = unwrapAgyJsonEnvelope(envelope, depth);
        if (hasExpectedCoachingKeys(unwrapped)) {
          return unwrapped;
        }
        if (!firstUnwrapped) {
          firstUnwrapped = unwrapped;
        }
      } catch (error) {
        if (error instanceof AgyEnvelopeError) {
          if (!firstEnvelopeError) {
            firstEnvelopeError = error;
          }
        } else {
          throw error;
        }
      }
    }

    if (firstUnwrapped) {
      return firstUnwrapped;
    }

    if (firstEnvelopeError) {
      throw firstEnvelopeError;
    }

    if (nonEnvelopes.length > 0) {
      return nonEnvelopes[0];
    }
  } else if (candidates.length > 0) {
    return candidates[0];
  }

  throw new Error('No valid JSON object found in AI CLI stdout');
}

/**
 * Extracts a JSON object from CLI stdout by inspecting direct JSON,
 * `agy --output-format json` envelopes (`structured_output` / `response`),
 * fenced markdown code blocks, and balanced `{ ... }` candidates,
 * preferring an object containing both `aiPlan` and `aiCoach`.
 */
export function extractJsonFromCliOutput(rawStdout: string): unknown {
  return extractJsonFromCliOutputInternal(rawStdout, 0);
}

function formatLocalIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function findUnhandledCoachRequests(
  overview: HubOverviewSnapshot,
): Array<Record<string, unknown>> {
  const handled = new Set<string>();
  const existingCoach = overview.aiCoach;
  if (existingCoach && Array.isArray(existingCoach.handledRequestIds)) {
    for (const id of existingCoach.handledRequestIds) {
      if (typeof id === 'string') handled.add(id);
    }
  }

  return overview.coachRequests.filter((req) => {
    const id = typeof req.id === 'string' ? req.id : '';
    return id.length > 0 && !handled.has(id);
  });
}

function buildMinimalOutputExample(
  referenceDateISO: string,
  nowIso: string,
): AiPipelineOutput {
  return {
    aiPlan: {
      schemaVersion: 1,
      revision: `plan-${referenceDateISO}-1`,
      generatedAt: nowIso,
      basedOnLogDate: referenceDateISO,
      summary: '최근 회복 흐름에 맞춰 주요 리프트 강도를 안정적으로 유지해요',
      coachingNote: '보조 운동은 무리하지 않고 깔끔한 가동범위로 진행해요',
      sessionOverrides: [
        {
          targetDateISO: referenceDateISO,
          dayKey: 'wed',
          reason: '하체 피로도를 고려해 탑세트 강도를 미세 조정해요',
          exerciseOverrides: [
            {
              exerciseId: 'squat_top',
              weightDeltaKg: 0,
              sets: 1,
              repsMin: 3,
              repsMax: 5,
              reason: '직전 세션 RPE와 회복 상태를 반영해 중량을 유지해요',
            },
          ],
        },
      ],
    },
    aiCoach: {
      schemaVersion: 1,
      revision: `coach-${referenceDateISO}-1`,
      generatedAt: nowIso,
      basedOnLogDate: referenceDateISO,
      headline: '볼륨은 안정적이고 회복 리듬을 지키는 것이 핵심이에요',
      sections: {
        training: '상체와 하체 볼륨 균형이 안정적으로 유지되고 있어요',
        recovery: '수면 시간과 관절 컨디션을 우선적으로 살펴 주세요',
        nutrition: '훈련 전후 탄수화물과 단백질을 고르게 챙겨 주세요',
        nextFocus: '다음 세션에서는 호흡과 브레이싱 안정성에 집중해요',
      },
      actionItems: ['본세트 전에 워밍업 세트를 충분히 진행해요'],
      handledRequestIds: [],
      replyToRequests: [],
      cycleProposal: {
        proposalId: `prop-${referenceDateISO}`,
        createdAt: nowIso,
        recommendedPhase: 'strength',
        plannedWeeks: 4,
        title: '스트렝스 전환 4주 블록',
        rationaleMetrics: ['최근 4주 볼륨 목표를 안정적으로 달성했어요'],
        weeklyAdjustments: {
          repRange: '탑세트 3~5회, 백오프 5~6회',
          rirTarget: 'RIR 1~3',
          volumeBand: '부위당 주 8~12세트',
          hiitPerWeek: '주 1회',
          dietAlignment: '유지 식단과 훈련 전후 탄수화물 확보',
        },
        alternatives: [
          {
            phase: 'hypertrophy',
            title: '근비대 유지 블록',
            whenToPick: '관절 피로가 없고 근육량 증가를 우선할 때 선택해요',
          },
        ],
      },
    },
  };
}

export function buildCoachingPrompt(
  overview: HubOverviewSnapshot,
  referenceDateISO: string,
  nowIso: string,
): string {
  const unhandledCoachRequests = findUnhandledCoachRequests(overview);
  const contextPayload = {
    referenceDateISO,
    generatedAt: nowIso,
    profile: overview.profile,
    activeCycle: overview.activeCycle,
    previousAiPlanRevision:
      typeof overview.aiPlan?.revision === 'string'
        ? overview.aiPlan.revision
        : null,
    previousAiCoachRevision:
      typeof overview.aiCoach?.revision === 'string'
        ? overview.aiCoach.revision
        : null,
    recentWorkouts: overview.workouts.slice(0, 14),
    recentF45Sessions: overview.f45Sessions.slice(0, 10),
    recentPtSessions: overview.ptSessions.slice(0, 10),
    recentRecoveryChecks: overview.recoveryChecks.slice(0, 14),
    recentDietLogs: overview.dietLogs.slice(0, 14),
    recentBodyCheckIns: overview.bodyCheckIns.slice(0, 14),
    unhandledCoachRequests,
  };
  const minimalExample = buildMinimalOutputExample(referenceDateISO, nowIso);

  return [
    '당신은 하이브리드 파워빌딩 개인 코치입니다.',
    '아래 JSON 스냅샷을 분석하고, 정확히 하나의 JSON 객체 { "aiPlan": ..., "aiCoach": ... } 만 출력하세요.',
    '규칙:',
    '1. 마크다운 코드펜스나 앞뒤 설명 없이 순수 JSON 객체만 출력하세요.',
    '2. 한국어 해요체를 사용하고, 가운뎃점과 긴 대시는 절대 사용하지 마세요.',
    '3. aiPlan은 schemaVersion: 1, revision, generatedAt, basedOnLogDate(YYYY-MM-DD 또는 null), summary, coachingNote(선택), sessionOverrides 배열을 포함해야 합니다. sessionOverrides의 각 항목에는 targetDateISO(YYYY-MM-DD), dayKey(mon~sun), templateId 중 하나 이상과 비어 있지 않은 reason 문자열, exerciseOverrides 배열이 반드시 있어야 합니다. exerciseOverrides의 각 항목에도 exerciseId와 비어 있지 않은 reason 문자열이 필수입니다. 조정할 세션이 없으면 sessionOverrides를 빈 배열 []로 출력하세요.',
    '4. aiCoach는 schemaVersion: 1, revision, generatedAt, basedOnLogDate(YYYY-MM-DD 또는 null), headline, sections({ training, recovery, nutrition(선택), nextFocus }), actionItems, handledRequestIds, replyToRequests, cycleProposal(선택)을 포함해야 합니다.',
    '5. cycleProposal을 포함할 때 proposalId, createdAt, recommendedPhase, plannedWeeks(1~8 정수), title, rationaleMetrics, weeklyAdjustments, alternatives가 모두 필요하며, weeklyAdjustments의 repRange, rirTarget, volumeBand, hiitPerWeek, dietAlignment는 모두 비어 있지 않은 문자열(예: hiitPerWeek는 숫자가 아닌 "주 1회")이어야 합니다.',
    '6. 최근 14일 관절 통증 NRS 6 이상 또는 2주 지속 NRS 3 이상이 보이면 중량 증량(weightDeltaKg > 0 또는 절대 중량 weightKg 상향)을 넣지 말고, 비진단 안전 안내(부하 중단 및 전문 진료 확인 권장)를 작성하세요.',
    '7. 토큰, 비밀키, 비밀번호 같은 민감한 키나 문자열을 절대 출력하지 마세요.',
    '',
    '최소 완전한 출력 JSON 예시 (실제 값은 아래 입력 스냅샷에 맞춰 작성하세요):',
    JSON.stringify(minimalExample, null, 2),
    '',
    '입력 스냅샷 JSON:',
    JSON.stringify(contextPayload, null, 2),
  ].join('\n');
}

function sanitizeRetryErrorLine(raw: string): string {
  return sanitizeForbiddenPunctuation(redactSecrets(raw))
    .trim()
    .slice(0, MAX_RETRY_ERROR_LENGTH);
}

export function buildRetryPrompt(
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
      : ['- AI output validation failed'];

  return [
    originalPrompt,
    '',
    '이전 응답이 스키마 검증에 실패했습니다.',
    '검증 오류 목록 (validationErrors):',
    ...errorLines,
    '누락된 필수 필드를 반드시 채우고 위 오류를 모두 수정해 마크다운 코드펜스나 앞뒤 설명 없이 순수 JSON 객체 { "aiPlan": ..., "aiCoach": ... } 만 다시 출력하세요.',
    '특히 aiPlan.sessionOverrides의 각 항목에는 targetDateISO, dayKey, templateId 중 하나 이상과 비어 있지 않은 reason 문자열이 필수이며, exerciseOverrides의 각 항목에도 exerciseId와 비어 있지 않은 reason 문자열이 필수입니다.',
  ].join('\n');
}

function validateAndParseOutput(rawStdout: string): AiPipelineOutput {
  const extracted = extractJsonFromCliOutput(rawStdout);
  assertNoSecretKeysInPayload(extracted, 'ai_output');
  const sanitized = deepSanitizeStrings(extracted);
  const parsed = AiPipelineOutputSchema.safeParse(sanitized);
  if (!parsed.success) {
    const validationErrors = parsed.error.issues.map(
      (issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`,
    );
    throw new SchemaValidationError(validationErrors);
  }
  return parsed.data;
}

export class AiPipeline {
  private readonly db: HubDatabase;
  private readonly credentials: CredentialsStore | null;
  private readonly relayBridge: RelayBridge | null;
  private readonly cliRunner: (
    invocation: CliInvocation,
    options?: RunCliOptions,
  ) => Promise<RunCliResult>;
  private readonly cliOptions?: RunCliOptions;
  private readonly pathOptions?: AiPipelineOptions['pathOptions'];
  private readonly now: () => Date;

  private activeAbortController: AbortController | null = null;

  constructor(options: AiPipelineOptions) {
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

  async run(trigger: string): Promise<AiPipelineRunResult> {
    const config = this.db.getAiConfig();
    const startDate = this.now();
    const startedAt = startDate.toISOString();
    const referenceDateISO = formatLocalIsoDate(startDate);
    const basedOnSeq = this.db.getLastPulledSeq();
    const runId = `airun_${crypto.randomUUID()}`;

    const initialRun = this.db.createAiRun({
      id: runId,
      trigger,
      provider: config.provider,
      startedAt,
      basedOnSeq,
    });

    const runController = new AbortController();
    this.activeAbortController = runController;
    let attempts = 0;

    try {
      const overview = this.db.getOverviewSnapshot({ recentLimit: 30 });
      const basePrompt = buildCoachingPrompt(overview, referenceDateISO, startedAt);

      let validatedOutput: AiPipelineOutput | null = null;
      let lastError = 'Unknown AI pipeline error';
      let lastValidationErrors: readonly string[] = [];

      for (let attempt = 1; attempt <= 2; attempt += 1) {
        if (runController.signal.aborted) {
          lastError = 'AI run aborted due to hub shutdown';
          break;
        }

        const prompt =
          attempt === 1
            ? basePrompt
            : buildRetryPrompt(
                basePrompt,
                this.formatRetryErrorMessage(lastError),
                lastValidationErrors.map((issue) =>
                  this.formatRetryErrorMessage(issue),
                ),
              );

        let invocation: CliInvocation | null = null;
        try {
          try {
            invocation = buildProviderInvocation(
              config,
              prompt,
              this.pathOptions,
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
              ? AbortSignal.any([this.cliOptions.signal, runController.signal])
              : runController.signal;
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

          if (cliResult.aborted || runController.signal.aborted) {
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
            validatedOutput = validateAndParseOutput(cliResult.stdout);
            break;
          } catch (error) {
            lastError =
              error instanceof Error
                ? error.message
                : 'AI output validation failed';
            lastValidationErrors =
              error instanceof SchemaValidationError
                ? error.validationErrors
                : [];
          }
        } finally {
          invocation?.cleanup?.();
        }
      }

      if (!validatedOutput) {
        const { run: failedRun, maskedError } = this.safeFailRun(
          runId,
          initialRun,
          lastError,
        );
        return {
          ok: false,
          run: failedRun,
          attempts,
          safetyTriggered: false,
          blockedWeightIncreases: 0,
          error: maskedError,
        };
      }

      // Apply code-enforced safety gate (core bodyCheckIns + dynamic joint_pain records)
      // and re-verify strict schemas + secret guard
      const gated = applySafetyGate(
        validatedOutput,
        overview.bodyCheckIns,
        referenceDateISO,
        {
          schemas: this.db.listDynamicFormSchemas(100),
          records: this.db.listRecentDynamicRecords(100),
        },
      );
      const finalSanitized = deepSanitizeStrings(gated.output);
      assertNoSecretKeysInPayload(finalSanitized, 'ai_output_final');
      const finalOutput = AiPipelineOutputSchema.parse(finalSanitized);

      const finishedAt = this.now().toISOString();
      const hubDeviceId = this.db.getHubDeviceId();

      this.db.recordLocalEvent(
        {
          eventId: `evt_ai_plan_${crypto.randomUUID()}`,
          entityType: 'ai_plan',
          entityKey: 'current',
          payload: finalOutput.aiPlan as unknown as Record<string, unknown>,
          clientUpdatedAt: finishedAt,
        },
        hubDeviceId,
        finishedAt,
      );

      this.db.recordLocalEvent(
        {
          eventId: `evt_ai_coach_${crypto.randomUUID()}`,
          entityType: 'ai_coach',
          entityKey: 'current',
          payload: finalOutput.aiCoach as unknown as Record<string, unknown>,
          clientUpdatedAt: finishedAt,
        },
        hubDeviceId,
        finishedAt,
      );

      const completedRun = this.db.completeAiRun(runId, {
        finishedAt,
        producedPlanRevision: finalOutput.aiPlan.revision,
        producedCoachRevision: finalOutput.aiCoach.revision,
        summary: finalOutput.aiCoach.headline,
      })!;

      if (
        !runController.signal.aborted &&
        this.relayBridge &&
        this.relayBridge.getStatus().state !== 'unconfigured'
      ) {
        try {
          await this.relayBridge.syncNow();
        } catch {
          // Events stay safely queued in SQLite with pushed_to_relay = 0 until next sync
        }
      }

      return {
        ok: true,
        run: completedRun,
        attempts,
        safetyTriggered: gated.assessment.triggered,
        blockedWeightIncreases: gated.blockedWeightIncreases,
        output: finalOutput,
      };
    } catch (error) {
      const rawMessage =
        error instanceof Error
          ? error.message
          : 'Unexpected AI pipeline failure';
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
        blockedWeightIncreases: 0,
        error: maskedError,
      };
    } finally {
      if (this.activeAbortController === runController) {
        this.activeAbortController = null;
      }
    }
  }
}
