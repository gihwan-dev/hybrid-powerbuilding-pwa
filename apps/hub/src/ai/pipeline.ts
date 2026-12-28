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
  type CliInvocation,
  type RunCliOptions,
  type RunCliResult,
} from './providers';
import { applySafetyGate } from './safety-gate';
import { deepSanitizeStrings, redactSecrets } from './sanitize';

export interface AiPipelineOptions {
  db: HubDatabase;
  credentials?: CredentialsStore | null;
  relayBridge?: RelayBridge | null;
  cliRunner?: (
    invocation: CliInvocation,
    options?: RunCliOptions,
  ) => Promise<RunCliResult>;
  cliOptions?: RunCliOptions;
  pathOptions?: {
    currentPath?: string;
    homeDir?: string;
    nodeExecPath?: string;
  };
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

/**
 * Extracts a JSON object from CLI stdout by inspecting direct JSON, all fenced
 * markdown code blocks, and all balanced `{ ... }` candidates, preferring an
 * object containing both `aiPlan` and `aiCoach`.
 */
export function extractJsonFromCliOutput(rawStdout: string): unknown {
  const trimmed = rawStdout.trim();
  if (!trimmed) {
    throw new Error('AI CLI returned empty stdout');
  }

  const candidates: Array<Record<string, unknown>> = [];

  // 1. Direct JSON parse
  try {
    const direct = JSON.parse(trimmed) as unknown;
    if (isPlainJsonObject(direct)) {
      if (hasExpectedCoachingKeys(direct)) {
        return direct;
      }
      candidates.push(direct);
    }
  } catch {
    // Fall through to fenced / balanced extraction
  }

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

  if (candidates.length > 0) {
    return candidates[0];
  }

  throw new Error('No valid JSON object found in AI CLI stdout');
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

  return [
    '당신은 하이브리드 파워빌딩 개인 코치입니다.',
    '아래 JSON 스냅샷을 분석하고, 정확히 하나의 JSON 객체 { "aiPlan": ..., "aiCoach": ... } 만 출력하세요.',
    '규칙:',
    '1. 마크다운 코드펜스나 앞뒤 설명 없이 순수 JSON 객체만 출력하세요.',
    '2. 한국어 해요체를 사용하고, 가운뎃점과 긴 대시는 절대 사용하지 마세요.',
    '3. aiPlan은 schemaVersion: 1, revision, generatedAt, basedOnLogDate(YYYY-MM-DD 또는 null), summary, coachingNote(선택), sessionOverrides 배열을 포함해야 합니다.',
    '4. aiCoach는 schemaVersion: 1, revision, generatedAt, basedOnLogDate(YYYY-MM-DD 또는 null), headline, sections({ training, recovery, nutrition?, nextFocus }), actionItems, handledRequestIds, replyToRequests, cycleProposal(선택)을 포함해야 합니다.',
    '5. cycleProposal을 포함할 때 weeklyAdjustments의 필드는 반드시 repRange, rirTarget, volumeBand, hiitPerWeek, dietAlignment 문자열이어야 합니다.',
    '6. 최근 14일 관절 통증 NRS 6 이상 또는 2주 지속 NRS 3 이상이 보이면 중량 증량(weightDeltaKg > 0 또는 절대 중량 weightKg 상향)을 넣지 말고, 비진단 안전 안내(부하 중단 및 전문 진료 확인 권장)를 작성하세요.',
    '7. 토큰, 비밀키, 비밀번호 같은 민감한 키나 문자열을 절대 출력하지 마세요.',
    '',
    '입력 스냅샷 JSON:',
    JSON.stringify(contextPayload, null, 2),
  ].join('\n');
}

function buildRetryPrompt(
  originalPrompt: string,
  validationError: string,
): string {
  return [
    originalPrompt,
    '',
    '이전 응답이 스키마 검증에 실패했습니다. 아래 오류를 모두 수정해 순수 JSON 객체 { "aiPlan": ..., "aiCoach": ... } 만 다시 출력하세요:',
    validationError,
  ].join('\n');
}

function validateAndParseOutput(rawStdout: string): AiPipelineOutput {
  const extracted = extractJsonFromCliOutput(rawStdout);
  assertNoSecretKeysInPayload(extracted, 'ai_output');
  const sanitized = deepSanitizeStrings(extracted);
  const parsed = AiPipelineOutputSchema.safeParse(sanitized);
  if (!parsed.success) {
    const formattedIssues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Schema validation failed: ${formattedIssues}`);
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

      for (let attempt = 1; attempt <= 2; attempt += 1) {
        if (runController.signal.aborted) {
          lastError = 'AI run aborted due to hub shutdown';
          break;
        }

        const prompt =
          attempt === 1
            ? basePrompt
            : buildRetryPrompt(basePrompt, lastError);

        let invocation: CliInvocation;
        try {
          invocation = buildProviderInvocation(config, prompt, this.pathOptions);
        } catch (error) {
          lastError =
            error instanceof Error
              ? error.message
              : 'Failed to resolve AI CLI provider';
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

      // Apply code-enforced safety gate and re-verify strict schemas + secret guard
      const gated = applySafetyGate(
        validatedOutput,
        overview.bodyCheckIns,
        referenceDateISO,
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
