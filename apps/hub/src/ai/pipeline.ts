import crypto from 'node:crypto';
import {
  AiPipelineOutputSchema,
  assertNoSecretKeysInPayload,
  type AiPipelineOutput,
} from '@liftlog/sync-protocol';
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
import { deepSanitizeStrings } from './sanitize';

export interface AiPipelineOptions {
  db: HubDatabase;
  relayBridge?: RelayBridge | null;
  cliRunner?: (
    invocation: CliInvocation,
    prompt: string,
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

/**
 * Extracts a JSON object from CLI stdout, supporting raw JSON, markdown fenced JSON,
 * or an embedded top-level JSON object surrounded by explanatory text.
 */
export function extractJsonFromCliOutput(rawStdout: string): unknown {
  const trimmed = rawStdout.trim();
  if (!trimmed) {
    throw new Error('AI CLI returned empty stdout');
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    // Fall through to fenced / balanced extraction
  }

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch && fenceMatch[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {
      // Fall through to balanced scan
    }
  }

  const firstBrace = trimmed.indexOf('{');
  if (firstBrace === -1) {
    throw new Error('No JSON object found in AI CLI stdout');
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = firstBrace; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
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
        const candidate = trimmed.slice(firstBrace, i + 1);
        return JSON.parse(candidate);
      }
    }
  }

  throw new Error('Unterminated JSON object in AI CLI stdout');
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
    '6. 최근 14일 관절 통증 NRS 6 이상 또는 2주 지속 NRS 3 이상이 보이면 중량 증량(weightDeltaKg > 0)을 넣지 말고, 비진단 안전 안내(부하 중단 및 전문 진료 확인 권장)를 작성하세요.',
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
  private readonly relayBridge: RelayBridge | null;
  private readonly cliRunner: (
    invocation: CliInvocation,
    prompt: string,
    options?: RunCliOptions,
  ) => Promise<RunCliResult>;
  private readonly cliOptions?: RunCliOptions;
  private readonly pathOptions?: AiPipelineOptions['pathOptions'];
  private readonly now: () => Date;

  constructor(options: AiPipelineOptions) {
    this.db = options.db;
    this.relayBridge = options.relayBridge ?? null;
    this.cliRunner = options.cliRunner ?? runCliProcess;
    this.cliOptions = options.cliOptions;
    this.pathOptions = options.pathOptions;
    this.now = options.now ?? (() => new Date());
  }

  async run(trigger: string): Promise<AiPipelineRunResult> {
    const config = this.db.getAiConfig();
    const startDate = this.now();
    const startedAt = startDate.toISOString();
    const referenceDateISO = formatLocalIsoDate(startDate);
    const basedOnSeq = this.db.getLastPulledSeq();
    const runId = `airun_${crypto.randomUUID()}`;

    this.db.createAiRun({
      id: runId,
      trigger,
      provider: config.provider,
      startedAt,
      basedOnSeq,
    });

    let invocation: CliInvocation;
    try {
      invocation = buildProviderInvocation(config, this.pathOptions);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to resolve AI CLI provider';
      const failedRun = this.db.failAiRun(runId, {
        finishedAt: this.now().toISOString(),
        errorMessage: message,
      })!;
      return {
        ok: false,
        run: failedRun,
        attempts: 0,
        safetyTriggered: false,
        blockedWeightIncreases: 0,
        error: message,
      };
    }

    const overview = this.db.getOverviewSnapshot({ recentLimit: 30 });
    const basePrompt = buildCoachingPrompt(overview, referenceDateISO, startedAt);

    let validatedOutput: AiPipelineOutput | null = null;
    let lastError = 'Unknown AI pipeline error';
    let attempts = 0;

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      attempts = attempt;
      const prompt =
        attempt === 1
          ? basePrompt
          : buildRetryPrompt(basePrompt, lastError);

      let cliResult: RunCliResult;
      try {
        cliResult = await this.cliRunner(invocation, prompt, this.cliOptions);
      } catch (error) {
        lastError =
          error instanceof Error ? error.message : 'Failed to spawn AI CLI process';
        continue;
      }

      if (cliResult.timedOut) {
        lastError = `AI CLI timed out after ${cliResult.durationMs}ms`;
        break;
      }

      if (cliResult.exitCode !== 0) {
        const stderrSnippet = cliResult.stderr.trim().slice(0, 400);
        lastError = `AI CLI exited with code ${cliResult.exitCode}${stderrSnippet ? `: ${stderrSnippet}` : ''}`;
        continue;
      }

      try {
        validatedOutput = validateAndParseOutput(cliResult.stdout);
        break;
      } catch (error) {
        lastError =
          error instanceof Error ? error.message : 'AI output validation failed';
      }
    }

    if (!validatedOutput) {
      const failedRun = this.db.failAiRun(runId, {
        finishedAt: this.now().toISOString(),
        errorMessage: lastError,
      })!;
      return {
        ok: false,
        run: failedRun,
        attempts,
        safetyTriggered: false,
        blockedWeightIncreases: 0,
        error: lastError,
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

    if (this.relayBridge && this.relayBridge.getStatus().state !== 'unconfigured') {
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
  }
}
