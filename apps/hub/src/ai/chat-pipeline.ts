import crypto from 'node:crypto';
import {
  A2UI_ACTION_TYPES,
  A2UI_COMPONENT_TYPES,
  A2UI_MAX_DEPTH,
  A2UI_MAX_NODES,
  A2UI_SURFACE_IDS,
  AiActivityStepSchema,
  ChatMessageSchema,
  DailyMealTimelineSchema,
  DailyWorkoutPlanSchema,
  IsoDateSchema,
  assertNoSecretKeysInPayload,
  findPrototypePollutionPaths,
  type AiActivityStep,
  type AiActivityStepKind,
  type ChatMessage,
  type ChatProposal,
  type ChatSessionSummary,
  type CoachMemoryItem,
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
import {
  COMPACTION_PRESERVE_RECENT_COUNT,
  applyMemoryUpdatesToDb,
  evaluateCompactionNeed,
  getUncompressedMessages,
  runChatCompaction,
  type ChatCompactionResult,
} from './compaction';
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
const MAX_CHAT_HISTORY_TURNS = 16;
const MAX_ACTIVITY_STEPS = 24;
const MAX_ACTIVITY_DETAIL_LENGTH = 240;

export type TodayPlanScope = 'workout' | 'meal' | 'both';

export interface ActiveChatActivitySnapshot {
  runId: string;
  userMessageId: string | null;
  status: 'running' | 'done' | 'error';
  startedAt: string;
  finishedAt: string | null;
  steps: AiActivityStep[];
}

export interface RecentDietDaySummary {
  dateISO: string;
  source: 'timeline' | 'diet_log';
  targetCalories: number | null;
  actualCalories: number;
  targetCarbsG: number | null;
  actualCarbsG: number;
  targetProteinG: number | null;
  actualProteinG: number;
  targetFatG: number | null;
  actualFatG: number;
  caloriesAdherencePct: number | null;
  proteinAdherencePct: number | null;
  completedSlots: number;
  skippedSlots: number;
  adjustedSlots: number;
  manualAdjustCount: number;
  aiAdjustCount: number;
}

export interface RecentDietHistoryContext {
  windowDays: number;
  referenceDateISO: string;
  loggedDayCount: number;
  averageCaloriesAdherencePct: number | null;
  averageProteinAdherencePct: number | null;
  dailySummaries: RecentDietDaySummary[];
  slotPatterns: {
    completed: number;
    skipped: number;
    adjusted: number;
    manual: number;
    ai: number;
  };
  frequentFoods: Array<{ name: string; count: number }>;
  frequentlySkippedOrAdjustedSlots: Array<{
    slotLabel: string;
    skippedCount: number;
    adjustedCount: number;
  }>;
  weightTrend: {
    measurementCount: number;
    startDateISO: string | null;
    startWeightKg: number | null;
    latestDateISO: string | null;
    latestWeightKg: number | null;
    deltaKg: number | null;
    summary: string;
  };
}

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

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function computePct(actual: number, target: number | null): number | null {
  if (target === null || target <= 0) return null;
  return Math.round((actual / target) * 100);
}

/**
 * Aggregates recent 14-day meal history from both v3 `daily_meal_timeline`
 * snapshots and legacy `diet_log` snapshots alongside 14-day weight trend.
 */
export function buildRecentDietHistoryContext(
  db: HubDatabase,
  todayISO: string,
  days: number = 14,
): RecentDietHistoryContext {
  const windowDays = Math.max(1, Math.min(Math.floor(days), 30));
  const refDays = parseIsoDateToUtcDays(todayISO);
  const inWindow = (dateISO: string): boolean => {
    if (refDays === null) return true;
    const d = parseIsoDateToUtcDays(dateISO);
    if (d === null) return false;
    const age = refDays - d;
    return age >= 0 && age <= windowDays - 1;
  };

  const timelineSnapshots = db.listDailyMealTimelines(60);
  const overview = db.getOverviewSnapshot({ recentLimit: 60 });

  const dailyByDate = new Map<string, RecentDietDaySummary>();
  const foodCounts = new Map<string, number>();
  const slotIssues = new Map<
    string,
    { slotLabel: string; skippedCount: number; adjustedCount: number }
  >();
  const slotPatterns = {
    completed: 0,
    skipped: 0,
    adjusted: 0,
    manual: 0,
    ai: 0,
  };

  const bumpFood = (rawName: string): void => {
    const clean = sanitizeForbiddenPunctuation(redactSecrets(rawName)).trim();
    if (!clean) return;
    foodCounts.set(clean, (foodCounts.get(clean) ?? 0) + 1);
  };

  const bumpSlotIssue = (
    slotKey: string,
    kind: 'skipped' | 'adjusted',
  ): void => {
    const cleanKey = sanitizeForbiddenPunctuation(redactSecrets(slotKey)).trim();
    if (!cleanKey) return;
    const existing = slotIssues.get(cleanKey) ?? {
      slotLabel: cleanKey,
      skippedCount: 0,
      adjustedCount: 0,
    };
    if (kind === 'skipped') existing.skippedCount += 1;
    else existing.adjustedCount += 1;
    slotIssues.set(cleanKey, existing);
  };

  // 1. v3 daily_meal_timeline snapshots (primary source)
  for (const rawTimeline of timelineSnapshots) {
    const parsed = DailyMealTimelineSchema.safeParse(rawTimeline);
    if (!parsed.success) continue;
    const tl = parsed.data;
    if (!inWindow(tl.dateISO)) continue;

    let actualCalories = 0;
    let actualCarbsG = 0;
    let actualProteinG = 0;
    let actualFatG = 0;
    let completedSlots = 0;
    let skippedSlots = 0;
    let adjustedSlots = 0;
    let manualAdjustCount = 0;
    let aiAdjustCount = 0;

    for (const slot of tl.slots) {
      if (slot.status === 'completed') {
        completedSlots += 1;
      } else if (slot.status === 'skipped') {
        skippedSlots += 1;
        bumpSlotIssue(`${slot.timeHHMM} ${slot.label}`, 'skipped');
      } else if (slot.status === 'adjusted') {
        adjustedSlots += 1;
        bumpSlotIssue(`${slot.timeHHMM} ${slot.label}`, 'adjusted');
      }

      if (slot.adjustedBy === 'manual') {
        manualAdjustCount += 1;
      } else if (slot.adjustedBy === 'ai') {
        aiAdjustCount += 1;
      }

      if (slot.status === 'completed' || slot.status === 'adjusted') {
        for (const item of slot.items) {
          actualCalories += item.calories;
          actualCarbsG += item.carbsG;
          actualProteinG += item.proteinG;
          actualFatG += item.fatG;
          bumpFood(item.name);
        }
      }
    }

    const hasLoggedAction =
      completedSlots > 0 || adjustedSlots > 0 || skippedSlots > 0;
    if (!hasLoggedAction) {
      continue;
    }

    slotPatterns.completed += completedSlots;
    slotPatterns.skipped += skippedSlots;
    slotPatterns.adjusted += adjustedSlots;
    slotPatterns.manual += manualAdjustCount;
    slotPatterns.ai += aiAdjustCount;

    dailyByDate.set(tl.dateISO, {
      dateISO: tl.dateISO,
      source: 'timeline',
      targetCalories: Math.round(tl.targetCalories),
      actualCalories: Math.round(actualCalories),
      targetCarbsG: Math.round(tl.targetCarbsG),
      actualCarbsG: Math.round(actualCarbsG),
      targetProteinG: Math.round(tl.targetProteinG),
      actualProteinG: Math.round(actualProteinG),
      targetFatG: Math.round(tl.targetFatG),
      actualFatG: Math.round(actualFatG),
      caloriesAdherencePct: computePct(actualCalories, tl.targetCalories),
      proteinAdherencePct: computePct(actualProteinG, tl.targetProteinG),
      completedSlots,
      skippedSlots,
      adjustedSlots,
      manualAdjustCount,
      aiAdjustCount,
    });
  }

  // 2. Legacy diet_log snapshots (for days without a v3 timeline)
  for (const rawLog of overview.dietLogs) {
    const dateISO = typeof rawLog.dateISO === 'string' ? rawLog.dateISO : '';
    if (!dateISO || !inWindow(dateISO) || dailyByDate.has(dateISO)) continue;
    const mealsObj =
      rawLog.meals && typeof rawLog.meals === 'object'
        ? (rawLog.meals as Record<string, unknown>)
        : {};

    let actualCalories = 0;
    let actualCarbsG = 0;
    let actualProteinG = 0;
    let actualFatG = 0;
    let completedSlots = 0;
    let skippedSlots = 0;
    let manualAdjustCount = 0;

    for (const [mealKey, mealVal] of Object.entries(mealsObj)) {
      if (!mealVal || typeof mealVal !== 'object') continue;
      const mealRec = mealVal as Record<string, unknown>;
      const done = mealRec.done === true;
      if (done) {
        completedSlots += 1;
        slotPatterns.completed += 1;
      } else {
        skippedSlots += 1;
        slotPatterns.skipped += 1;
        bumpSlotIssue(mealKey, 'skipped');
      }

      const custom = mealRec.custom;
      if (custom && typeof custom === 'object') {
        const c = custom as Record<string, unknown>;
        manualAdjustCount += 1;
        slotPatterns.manual += 1;
        if (done) {
          if (typeof c.kcal === 'number' && Number.isFinite(c.kcal)) {
            actualCalories += c.kcal;
          }
          if (typeof c.carbG === 'number' && Number.isFinite(c.carbG)) {
            actualCarbsG += c.carbG;
          }
          if (typeof c.proteinG === 'number' && Number.isFinite(c.proteinG)) {
            actualProteinG += c.proteinG;
          }
          if (typeof c.fatG === 'number' && Number.isFinite(c.fatG)) {
            actualFatG += c.fatG;
          }
          if (typeof c.name === 'string') {
            bumpFood(c.name);
          }
        }
      }
    }

    if (completedSlots > 0 || skippedSlots > 0) {
      dailyByDate.set(dateISO, {
        dateISO,
        source: 'diet_log',
        targetCalories: null,
        actualCalories: Math.round(actualCalories),
        targetCarbsG: null,
        actualCarbsG: Math.round(actualCarbsG),
        targetProteinG: null,
        actualProteinG: Math.round(actualProteinG),
        targetFatG: null,
        actualFatG: Math.round(actualFatG),
        caloriesAdherencePct: null,
        proteinAdherencePct: null,
        completedSlots,
        skippedSlots,
        adjustedSlots: 0,
        manualAdjustCount,
        aiAdjustCount: 0,
      });
    }
  }

  const dailySummaries = Array.from(dailyByDate.values()).sort((a, b) =>
    a.dateISO.localeCompare(b.dateISO),
  );

  const calAdherences = dailySummaries
    .map((d) => d.caloriesAdherencePct)
    .filter((v): v is number => v !== null);
  const proAdherences = dailySummaries
    .map((d) => d.proteinAdherencePct)
    .filter((v): v is number => v !== null);

  const averageCaloriesAdherencePct =
    calAdherences.length > 0
      ? Math.round(
          calAdherences.reduce((sum, v) => sum + v, 0) / calAdherences.length,
        )
      : null;
  const averageProteinAdherencePct =
    proAdherences.length > 0
      ? Math.round(
          proAdherences.reduce((sum, v) => sum + v, 0) / proAdherences.length,
        )
      : null;

  const frequentFoods = Array.from(foodCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([name, count]) => ({ name, count }));

  const frequentlySkippedOrAdjustedSlots = Array.from(slotIssues.values())
    .sort(
      (a, b) =>
        b.skippedCount +
        b.adjustedCount -
        (a.skippedCount + a.adjustedCount),
    )
    .slice(0, 6);

  // 3. Weight trend over the same window
  const weightPoints: Array<{ dateISO: string; weightKg: number }> = [];
  for (const checkIn of overview.bodyCheckIns) {
    const dateISO = typeof checkIn.dateISO === 'string' ? checkIn.dateISO : '';
    if (!dateISO || !inWindow(dateISO)) continue;
    const body =
      checkIn.bodyCheckIn && typeof checkIn.bodyCheckIn === 'object'
        ? (checkIn.bodyCheckIn as Record<string, unknown>)
        : null;
    const weight = body?.weightKg;
    if (typeof weight === 'number' && Number.isFinite(weight) && weight > 0) {
      weightPoints.push({ dateISO, weightKg: weight });
    }
  }
  weightPoints.sort((a, b) => a.dateISO.localeCompare(b.dateISO));

  const firstWeight = weightPoints[0] ?? null;
  const latestWeight = weightPoints[weightPoints.length - 1] ?? null;
  const deltaKg =
    firstWeight && latestWeight && weightPoints.length >= 2
      ? round1(latestWeight.weightKg - firstWeight.weightKg)
      : null;

  let weightSummary = '최근 14일 체중 기록이 아직 부족해요.';
  if (firstWeight && latestWeight) {
    if (deltaKg === null) {
      weightSummary = `최근 14일 체중 ${latestWeight.weightKg.toFixed(1)}kg (1회 측정)`;
    } else if (deltaKg > 0) {
      weightSummary = `${firstWeight.dateISO} ${firstWeight.weightKg.toFixed(1)}kg에서 ${latestWeight.dateISO} ${latestWeight.weightKg.toFixed(1)}kg로 +${deltaKg.toFixed(1)}kg 변화`;
    } else if (deltaKg < 0) {
      weightSummary = `${firstWeight.dateISO} ${firstWeight.weightKg.toFixed(1)}kg에서 ${latestWeight.dateISO} ${latestWeight.weightKg.toFixed(1)}kg로 ${deltaKg.toFixed(1)}kg 감소`;
    } else {
      weightSummary = `${firstWeight.dateISO}부터 ${latestWeight.dateISO}까지 ${latestWeight.weightKg.toFixed(1)}kg 유지`;
    }
  }

  return {
    windowDays,
    referenceDateISO: todayISO,
    loggedDayCount: dailySummaries.length,
    averageCaloriesAdherencePct,
    averageProteinAdherencePct,
    dailySummaries,
    slotPatterns,
    frequentFoods,
    frequentlySkippedOrAdjustedSlots,
    weightTrend: {
      measurementCount: weightPoints.length,
      startDateISO: firstWeight?.dateISO ?? null,
      startWeightKg: firstWeight?.weightKg ?? null,
      latestDateISO: latestWeight?.dateISO ?? null,
      latestWeightKg: latestWeight?.weightKg ?? null,
      deltaKg,
      summary: weightSummary,
    },
  };
}

export interface ChatContextBundle {
  referenceDateISO: string;
  generatedAt: string;
  coachMemories: CoachMemoryItem[];
  chatSessionSummary: ChatSessionSummary | null;
  recentChatMessages: Array<Record<string, unknown>>;
  recentDietHistory14d: RecentDietHistoryContext;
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

  const coachMemories = db.listCoachMemories({
    includeArchived: false,
    limit: 50,
  });
  const chatSessionSummary = db.getChatSessionSummary();
  const recentDietHistory14d = buildRecentDietHistoryContext(
    db,
    referenceDateISO,
    14,
  );

  const allParsedMessages: ChatMessage[] = [];
  for (const rawMsg of db.listChatMessages(200)) {
    const res = ChatMessageSchema.safeParse(rawMsg);
    if (res.success) {
      allParsedMessages.push(res.data);
    }
  }

  let activeWindowMessages: ChatMessage[];
  if (chatSessionSummary) {
    const uncompressed = getUncompressedMessages(
      allParsedMessages,
      chatSessionSummary,
    );
    activeWindowMessages =
      uncompressed.length >= COMPACTION_PRESERVE_RECENT_COUNT
        ? uncompressed.slice(-MAX_CHAT_HISTORY_TURNS)
        : allParsedMessages.slice(-COMPACTION_PRESERVE_RECENT_COUNT);
  } else {
    activeWindowMessages = allParsedMessages.slice(-MAX_CHAT_HISTORY_TURNS);
  }

  return {
    referenceDateISO,
    generatedAt: nowIso,
    coachMemories,
    chatSessionSummary,
    recentChatMessages: activeWindowMessages.map(
      (msg) =>
        ({
          messageId: msg.messageId,
          role: msg.role,
          text: msg.text,
          createdAt: msg.createdAt,
          ...(msg.status ? { status: msg.status } : {}),
          ...(msg.inReplyToMessageId
            ? { inReplyToMessageId: msg.inReplyToMessageId }
            : {}),
        }) as Record<string, unknown>,
    ),
    recentDietHistory14d,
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
    '아래 사용자 컨텍스트(영구 코치 메모리, 이전 대화 요약, 최근 14일 식단 이력과 체중 추세, 최근 대화 기록)를 읽고, 정확히 하나의 JSON 객체 { "replyText": "...", "proposals": [...], "memoryUpdates": [...] } 만 출력하세요.',
    '핵심 규칙:',
    '1. 마크다운 코드펜스나 앞뒤 설명 없이 순수 JSON 객체만 출력하세요.',
    `2. replyText는 자연스러운 한국어 해요체로 작성하고 최대 ${HUB_CHAT_MAX_REPLY_LENGTH}자 이내로 유지하세요.`,
    '3. 의학적 진단이나 치료 표현을 절대 사용하지 말고, 가운뎃점과 긴 대시도 절대 사용하지 마세요.',
    `4. proposals는 선택적 배열(최대 ${HUB_CHAT_MAX_PROPOSALS}개)이며 필요한 경우에만 아래 7종 제안 카드를 포함하세요:`,
    '   - workout_plan: 오늘 또는 앞으로 수행할 미완료 동적 운동 계획 생성 또는 재구성 (DailyWorkoutPlan)',
    '   - workout_log_completion: 사용자가 이미 완료한 운동이나 PT 기록을 오늘 또는 지정 날짜의 완료 기록으로 즉시 반영 (WorkoutLogCompletion)',
    '   - meal_timeline: 시간표 기반 오늘의 식단 생성 또는 결식, 외식 재분배 (DailyMealTimeline)',
    '   - diet_profile: 모호한 목표나 선호 음식에서 역산한 칼로리, 탄단지, 식사 시간 프로필 (DietProfile)',
    '   - cycle_direction: 상위 사이클 방향 제안 (AiCycleProposal)',
    '   - dynamic_form_schema: 어깨 통증 입력 등 새 데이터 수집 폼 스키마 정의 (DynamicFormSchemaDef, 관절 통증 필드는 safetyTag: "joint_pain" 및 bodyRegion 지정)',
    `   - a2ui_surface: 허용된 18종 컴포넌트(${A2UI_COMPONENT_TYPES.join(', ')})와 허용된 액션(${A2UI_ACTION_TYPES.join(', ')}), 허용된 surfaceId(${A2UI_SURFACE_IDS.join(', ')})만 사용해 최대 깊이 ${A2UI_MAX_DEPTH}, 최대 노드 ${A2UI_MAX_NODES}개로 구성한 화면 패치`,
    '4-1. 완료 운동 기록(workout_log_completion) 작성 규칙:',
    '   - 사용자가 이미 수행한 PT 또는 개인 운동 메모(종목, 세트, 중량, 횟수 등)를 붙여 넣고 오늘(또는 지정 날짜) 운동 완료로 반영해 달라고 요청하면 workout_plan 대신 반드시 workout_log_completion 제안을 생성하세요.',
    '   - 세트별 중량과 횟수는 exercises[].sets 배열({ setNumber, weightKg, reps, rir?, isWarmup? })에 정확히 구조화하고, exercises[].name에는 깔끔한 종목명만 넣으세요(중량이나 횟수를 종목 이름에 우겨 넣지 마세요).',
    '   - 예시: "스트레이트 암 풀다운 20kg 20회, 25kg 10회, 30kg 10회, 35kg 10회 2세트" -> name: "스트레이트 암 풀다운", muscleGroup: "back", sets: [{ setNumber: 1, weightKg: 20, reps: 20 }, { setNumber: 2, weightKg: 25, reps: 10 }, { setNumber: 3, weightKg: 30, reps: 10 }, { setNumber: 4, weightKg: 35, reps: 10 }, { setNumber: 5, weightKg: 35, reps: 10 }]. 맨몸 운동은 weightKg: 0을 사용하세요.',
    '   - muscleGroup은 가능하면 chest, back, quads, posterior_chain, shoulders_arms, functional_core 중 하나를 사용하고, 종목별 트레이너 큐잉이나 팁은 exercises[].note에 담으세요.',
    '   - mergeMode는 같은 날짜 기존 기록을 교체할 때 "replace"(기본), 하루 2회 운동처럼 기존 완료 기록 뒤에 합칠 때 "append"로 지정하세요. 반대로 앞으로 할 운동을 짜 달라는 요청은 workout_plan을 사용하세요.',
    '5. 모호한 식단 요청이 오면 diet_profile과 meal_timeline 제안을 함께 구성해 주세요.',
    '   - todayMealTimeline이 컨텍스트에 이미 있을 때 부분 수정(예: 저녁만 변경)을 제안하면, 이미 먹은 끼니(status: "completed")의 상태와 항목을 초기화하지 말고 그대로 유지하며, revision은 현재 값보다 1 이상 크게 설정하세요.',
    '   - todayWorkoutPlan, dynamicFormSchemas, activeA2uiSurfaces가 이미 있을 때도 새 제안의 revision(또는 version)을 기존 값보다 1 이상 크게 설정하고, proposalId는 매번 고유하게 생성하세요.',
    '6. 특정 부위 통증이나 맞춤 추적 요청이 오면 dynamic_form_schema와 연결된 a2ui_surface 제안을 함께 구성해 주세요.',
    '7. 최근 14일 식단 이력(recentDietHistory14d)의 준수율, 자주 먹은 음식, 자주 건너뛴 시간대, 체중 추세와 코치 메모리(coachMemories)를 적극 반영해 현실적인 제안을 만드세요.',
    '8. 대화 중 선호/기피 음식, 식사 습관, 관절 제약, 일정 패턴, 훈련 메모, 목표 맥락 등 장기 기억이 새로 확인되거나 바뀌면 memoryUpdates(최대 5건)에 { op: "upsert" | "remove", memoryId?, category, content } 형식으로 기록하세요.',
    '9. 최근 14일 관절 통증 위험 신호(NRS 6 이상 또는 2주 지속 NRS 3 이상)가 있으면 고중량이나 중량 증량 제안을 넣지 말고 관절 보호 안내를 포함하세요.',
    '10. 토큰, 비밀키, 비밀번호, 프로토타입 키(__proto__, constructor, prototype)를 절대 출력하지 마세요.',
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

function nextMonotonicIsoTimestampHub(
  baseIso: string,
  existingTs: string | undefined,
  incomingTs: string | undefined,
): string {
  const baseMs = Date.parse(baseIso);
  let targetMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  if (incomingTs) {
    const incomingMs = Date.parse(incomingTs);
    if (Number.isFinite(incomingMs) && incomingMs > targetMs) {
      targetMs = incomingMs;
    }
  }
  if (existingTs) {
    const existingMs = Date.parse(existingTs);
    if (Number.isFinite(existingMs) && existingMs >= targetMs) {
      targetMs = existingMs + 1;
    }
  }
  return new Date(targetMs).toISOString();
}

function getSnapshotRevision(
  snap: { deleted: boolean; payload: Record<string, unknown> | null } | null,
  field: 'revision' | 'version',
): number {
  if (!snap || snap.deleted || !snap.payload) return 0;
  const val = snap.payload[field];
  return typeof val === 'number' && Number.isFinite(val) && val > 0
    ? Math.floor(val)
    : 0;
}

function getSnapshotTimestamp(
  snap: { deleted: boolean; payload: Record<string, unknown> | null } | null,
  field: 'updatedAt' | 'generatedAt',
): string | undefined {
  if (!snap || snap.deleted || !snap.payload) return undefined;
  const val = snap.payload[field];
  return typeof val === 'string' && val.trim().length > 0 ? val : undefined;
}

function deduplicateProposalId(
  rawId: string,
  usedIds: Set<string>,
): string {
  const base = rawId.trim() || `prop_${crypto.randomUUID().slice(0, 8)}`;
  if (!usedIds.has(base)) {
    usedIds.add(base);
    return base;
  }
  const suffix = `_${crypto.randomUUID().slice(0, 8)}`;
  const truncated = base.slice(0, Math.max(1, 128 - suffix.length));
  const uniqueId = `${truncated}${suffix}`;
  usedIds.add(uniqueId);
  return uniqueId;
}

export function normalizeChatProposalsForReply(
  db: HubDatabase,
  proposals: readonly ChatProposal[],
  finishedAt: string,
): ChatProposal[] {
  if (proposals.length === 0) return [];

  const usedProposalIds = new Set<string>();
  for (const rawMsg of db.listChatMessages(200)) {
    const rawProps = rawMsg.proposals;
    if (!Array.isArray(rawProps)) continue;
    for (const item of rawProps) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        if (typeof rec.proposalId === 'string' && rec.proposalId.trim()) {
          usedProposalIds.add(rec.proposalId.trim());
        }
        if (
          rec.kind === 'cycle_direction' &&
          rec.proposal &&
          typeof rec.proposal === 'object'
        ) {
          const innerId = (rec.proposal as Record<string, unknown>).proposalId;
          if (typeof innerId === 'string' && innerId.trim()) {
            usedProposalIds.add(innerId.trim());
          }
        }
      }
    }
  }

  // Also include historical & dismissed cycle proposalIds from profile_snapshot
  const profileSnap = db.getSnapshot('profile_snapshot', 'current');
  if (profileSnap && !profileSnap.deleted && profileSnap.payload) {
    const rawHistory = profileSnap.payload.cycleHistory;
    if (Array.isArray(rawHistory)) {
      for (const entry of rawHistory) {
        if (entry && typeof entry === 'object') {
          const pid = (entry as Record<string, unknown>).proposalId;
          if (typeof pid === 'string' && pid.trim()) {
            usedProposalIds.add(pid.trim());
          }
        }
      }
    }
    const rawDismissed = profileSnap.payload.dismissedCycleProposalIds;
    if (Array.isArray(rawDismissed)) {
      for (const pid of rawDismissed) {
        if (typeof pid === 'string' && pid.trim()) {
          usedProposalIds.add(pid.trim());
        }
      }
    }
  }

  return proposals.map((proposal): ChatProposal => {
    const uniqueProposalId = deduplicateProposalId(
      proposal.proposalId,
      usedProposalIds,
    );

    switch (proposal.kind) {
      case 'workout_plan': {
        const snap = db.getSnapshot('daily_workout_plan', proposal.plan.dateISO);
        const existingRev = getSnapshotRevision(snap, 'revision');
        const existingTs = getSnapshotTimestamp(snap, 'generatedAt');
        return {
          ...proposal,
          proposalId: uniqueProposalId,
          plan: {
            ...proposal.plan,
            revision: Math.max(proposal.plan.revision, existingRev + 1),
            generatedAt: nextMonotonicIsoTimestampHub(
              finishedAt,
              existingTs,
              proposal.plan.generatedAt,
            ),
          },
        };
      }
      case 'workout_log_completion': {
        let latestExistingTs: string | undefined;
        let latestExistingMs = -Infinity;
        const considerTs = (candidate: string | undefined): void => {
          if (!candidate) return;
          const ms = Date.parse(candidate);
          if (Number.isFinite(ms) && ms > latestExistingMs) {
            latestExistingMs = ms;
            latestExistingTs = candidate;
          }
        };
        const workoutSnaps = db.listSnapshots('workout_session', {
          includeDeleted: true,
          limit: 100,
        });
        for (const snap of workoutSnaps) {
          if (snap.deleted) {
            considerTs(snap.updatedAt);
            continue;
          }
          const snapDate =
            snap.payload && typeof snap.payload.dateISO === 'string'
              ? snap.payload.dateISO
              : null;
          if (snapDate !== proposal.completion.dateISO) continue;
          considerTs(getSnapshotTimestamp(snap, 'updatedAt'));
          considerTs(snap.updatedAt);
        }
        return {
          ...proposal,
          proposalId: uniqueProposalId,
          completion: {
            ...proposal.completion,
            updatedAt: nextMonotonicIsoTimestampHub(
              finishedAt,
              latestExistingTs,
              proposal.completion.updatedAt,
            ),
          },
        };
      }
      case 'meal_timeline': {
        const snap = db.getSnapshot(
          'daily_meal_timeline',
          proposal.timeline.dateISO,
        );
        const existingRev = getSnapshotRevision(snap, 'revision');
        const existingTs = getSnapshotTimestamp(snap, 'updatedAt');
        return {
          ...proposal,
          proposalId: uniqueProposalId,
          timeline: {
            ...proposal.timeline,
            revision: Math.max(proposal.timeline.revision, existingRev + 1),
            updatedAt: nextMonotonicIsoTimestampHub(
              finishedAt,
              existingTs,
              proposal.timeline.updatedAt,
            ),
          },
        };
      }
      case 'diet_profile': {
        const snap = db.getSnapshot('diet_profile', 'current');
        const existingTs = getSnapshotTimestamp(snap, 'updatedAt');
        return {
          ...proposal,
          proposalId: uniqueProposalId,
          profile: {
            ...proposal.profile,
            updatedAt: nextMonotonicIsoTimestampHub(
              finishedAt,
              existingTs,
              proposal.profile.updatedAt,
            ),
          },
        };
      }
      case 'cycle_direction': {
        const activeSnap = db.getSnapshot('active_cycle', 'current');
        const activeCycleProposalId =
          activeSnap &&
          !activeSnap.deleted &&
          typeof activeSnap.payload?.proposalId === 'string'
            ? activeSnap.payload.proposalId
            : null;
        if (activeCycleProposalId) {
          usedProposalIds.add(activeCycleProposalId);
        }
        const uniqueInnerId = deduplicateProposalId(
          proposal.proposal.proposalId,
          usedProposalIds,
        );
        return {
          ...proposal,
          proposalId: uniqueProposalId,
          proposal: {
            ...proposal.proposal,
            proposalId: uniqueInnerId,
          },
        };
      }
      case 'dynamic_form_schema': {
        const snap = db.getSnapshot(
          'dynamic_form_schema',
          proposal.schema.schemaId,
        );
        const existingVer = getSnapshotRevision(snap, 'version');
        const existingTs = getSnapshotTimestamp(snap, 'updatedAt');
        return {
          ...proposal,
          proposalId: uniqueProposalId,
          schema: {
            ...proposal.schema,
            version: Math.max(proposal.schema.version, existingVer + 1),
            updatedAt: nextMonotonicIsoTimestampHub(
              finishedAt,
              existingTs,
              proposal.schema.updatedAt,
            ),
          },
        };
      }
      case 'a2ui_surface': {
        const snap = db.getSnapshot('a2ui_surface', proposal.surface.surfaceId);
        const existingRev = getSnapshotRevision(snap, 'revision');
        const existingTs = getSnapshotTimestamp(snap, 'updatedAt');
        return {
          ...proposal,
          proposalId: uniqueProposalId,
          surface: {
            ...proposal.surface,
            revision: Math.max(proposal.surface.revision, existingRev + 1),
            updatedAt: nextMonotonicIsoTimestampHub(
              finishedAt,
              existingTs,
              proposal.surface.updatedAt,
            ),
          },
        };
      }
    }
  });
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
  private activeChatActivity: ActiveChatActivitySnapshot | null = null;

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

  getActiveChatActivity(): ActiveChatActivitySnapshot | null {
    if (!this.activeChatActivity) return null;
    return {
      ...this.activeChatActivity,
      steps: this.activeChatActivity.steps.map((step) => ({ ...step })),
    };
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

  private sanitizeActivityText(raw: string, maxLen: number): string {
    return sanitizeForbiddenPunctuation(
      this.maskError(raw).replace(/github_pat_/gi, '[REDACTED]'),
    )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxLen);
  }

  private startActivitySession(
    runId: string,
    userMessageId: string | null,
    startedAt: string,
  ): void {
    this.activeChatActivity = {
      runId,
      userMessageId,
      status: 'running',
      startedAt,
      finishedAt: null,
      steps: [],
    };
  }

  private addActivityStep(
    kind: AiActivityStepKind,
    label: string,
    detail?: string,
  ): string {
    const stepId = `step_${kind}_${crypto.randomUUID().slice(0, 8)}`;
    if (
      !this.activeChatActivity ||
      this.activeChatActivity.steps.length >= MAX_ACTIVITY_STEPS
    ) {
      return stepId;
    }
    const cleanLabel =
      this.sanitizeActivityText(label, 120) || 'AI 작업 단계 진행';
    const cleanDetail = detail
      ? this.sanitizeActivityText(detail, MAX_ACTIVITY_DETAIL_LENGTH)
      : undefined;
    const step: AiActivityStep = AiActivityStepSchema.parse({
      stepId,
      kind,
      label: cleanLabel,
      ...(cleanDetail ? { detail: cleanDetail } : {}),
      status: 'running',
      startedAt: this.now().toISOString(),
    });
    this.activeChatActivity.steps.push(step);
    return stepId;
  }

  private finishActivityStep(
    stepId: string,
    status: 'done' | 'error',
    detail?: string,
  ): void {
    if (!this.activeChatActivity) return;
    const target = this.activeChatActivity.steps.find(
      (s) => s.stepId === stepId,
    );
    if (!target) return;
    const finishedAt = this.now().toISOString();
    const startedMs = Date.parse(target.startedAt);
    const finishedMs = Date.parse(finishedAt);
    const durationMs =
      Number.isFinite(startedMs) && Number.isFinite(finishedMs)
        ? Math.max(0, finishedMs - startedMs)
        : 0;
    const cleanDetail = detail
      ? this.sanitizeActivityText(detail, MAX_ACTIVITY_DETAIL_LENGTH)
      : target.detail;
    target.status = status;
    target.finishedAt = finishedAt;
    target.durationMs = Math.min(3_600_000, durationMs);
    if (cleanDetail) {
      target.detail = cleanDetail;
    }
  }

  private finishActivitySession(status: 'done' | 'error'): AiActivityStep[] {
    if (!this.activeChatActivity) return [];
    const finishedAt = this.now().toISOString();
    for (const step of this.activeChatActivity.steps) {
      if (step.status === 'running') {
        this.finishActivityStep(step.stepId, status);
      }
    }
    this.activeChatActivity.status = status;
    this.activeChatActivity.finishedAt = finishedAt;
    return this.activeChatActivity.steps.map((step) => ({ ...step }));
  }

  private handleCliStreamLine(line: string, source: 'stdout' | 'stderr'): void {
    if (!this.activeChatActivity) return;
    if (this.activeChatActivity.steps.length >= MAX_ACTIVITY_STEPS - 4) return;
    const trimmed = line.trim();
    if (!trimmed) return;

    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        const rawType = typeof parsed.type === 'string' ? parsed.type : '';
        if (rawType === 'thinking' || rawType === 'reasoning') {
          const text =
            typeof parsed.text === 'string'
              ? parsed.text
              : typeof parsed.content === 'string'
                ? parsed.content
                : '';
          if (text.trim()) {
            const stepId = this.addActivityStep(
              'thinking',
              'AI 추론 진행',
              text,
            );
            this.finishActivityStep(stepId, 'done', text);
          }
          return;
        }
        if (rawType === 'tool_call' || rawType === 'tool_use') {
          const toolName =
            typeof parsed.name === 'string'
              ? parsed.name
              : typeof parsed.tool === 'string'
                ? parsed.tool
                : '도구';
          const detail =
            typeof parsed.summary === 'string'
              ? parsed.summary
              : `${toolName} 호출`;
          const stepId = this.addActivityStep(
            'tool_call',
            `도구 실행 (${this.sanitizeActivityText(toolName, 40)})`,
            detail,
          );
          this.finishActivityStep(stepId, 'done', detail);
          return;
        }
      } catch {
        // Non-JSON line
      }
    }

    if (source === 'stderr' && trimmed.length >= 4) {
      const clean = this.sanitizeActivityText(trimmed, 180);
      if (clean) {
        const runningThinking = [...this.activeChatActivity.steps]
          .reverse()
          .find((s) => s.kind === 'thinking' && s.status === 'running');
        if (runningThinking) {
          runningThinking.detail = clean;
        }
      }
    }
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
    trackActivity?: boolean;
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

    const providerLabel =
      config.provider === 'agy'
        ? 'Antigravity AI'
        : config.provider === 'gemini'
          ? 'Gemini AI'
          : config.provider === 'codex'
            ? 'Codex AI'
            : '개인 CLI AI';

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
      const thinkingStepId = params.trackActivity
        ? this.addActivityStep(
            'thinking',
            attempt === 1
              ? `${providerLabel} 추론 중`
              : `${providerLabel} 재시도 추론 중`,
            config.model ? `모델 ${config.model}` : '기본 모델로 응답 구성 중',
          )
        : null;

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
          if (thinkingStepId) {
            this.finishActivityStep(thinkingStepId, 'error', lastError);
          }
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
            onStdoutLine: (line) => {
              this.cliOptions?.onStdoutLine?.(line);
              if (params.trackActivity) {
                this.handleCliStreamLine(line, 'stdout');
              }
            },
            onStderrLine: (line) => {
              this.cliOptions?.onStderrLine?.(line);
              if (params.trackActivity) {
                this.handleCliStreamLine(line, 'stderr');
              }
            },
          });
        } catch (error) {
          lastError =
            error instanceof Error
              ? error.message
              : 'Failed to spawn AI CLI process';
          lastValidationErrors = [];
          if (thinkingStepId) {
            this.finishActivityStep(thinkingStepId, 'error', lastError);
          }
          continue;
        }

        if (cliResult.aborted || params.runController.signal.aborted) {
          lastError = 'AI CLI aborted due to hub shutdown';
          if (thinkingStepId) {
            this.finishActivityStep(thinkingStepId, 'error', lastError);
          }
          break;
        }

        if (cliResult.timedOut) {
          lastError = `AI CLI timed out after ${cliResult.durationMs}ms`;
          if (thinkingStepId) {
            this.finishActivityStep(thinkingStepId, 'error', lastError);
          }
          break;
        }

        if (cliResult.exitCode !== 0) {
          const stderrSnippet = this.maskError(cliResult.stderr.trim()).slice(
            0,
            400,
          );
          lastError = `AI CLI exited with code ${cliResult.exitCode}${stderrSnippet ? `: ${stderrSnippet}` : ''}`;
          lastValidationErrors = [];
          if (thinkingStepId) {
            this.finishActivityStep(thinkingStepId, 'error', lastError);
          }
          continue;
        }

        if (thinkingStepId) {
          this.finishActivityStep(
            thinkingStepId,
            'done',
            `응답 수신 완료 (${Math.max(1, Math.round(cliResult.durationMs / 100) / 10)}초)`,
          );
        }

        const validationStepId = params.trackActivity
          ? this.addActivityStep('validation', '스키마 및 안전 검증')
          : null;
        try {
          validatedOutput = validateAndParseChatOutput(
            cliResult.stdout,
            params.requiredProposalKinds,
          );
          if (validationStepId) {
            this.finishActivityStep(
              validationStepId,
              'done',
              `제안 카드 ${validatedOutput.proposals.length}건 검증 완료`,
            );
          }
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
          if (validationStepId) {
            const safeStepError =
              error instanceof Error && error.name === 'SecretPayloadError'
                ? '민감 정보 포함 응답을 차단하고 재시도해요'
                : lastError;
            this.finishActivityStep(validationStepId, 'error', safeStepError);
          }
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
      ...(output.memoryUpdates && output.memoryUpdates.length > 0
        ? { memoryUpdates: output.memoryUpdates }
        : {}),
      ...(output.sessionSummaryUpdate
        ? { sessionSummaryUpdate: output.sessionSummaryUpdate }
        : {}),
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

  async compactConversation(options?: {
    force?: boolean;
    signal?: AbortSignal;
  }): Promise<ChatCompactionResult> {
    const compactController = new AbortController();
    const prevController = this.activeAbortController;
    const isStandaloneRun = prevController === null;
    if (isStandaloneRun) {
      this.activeAbortController = compactController;
    }

    const onExternalAbort = (): void => {
      compactController.abort();
    };
    if (options?.signal) {
      if (options.signal.aborted) {
        compactController.abort();
      } else {
        options.signal.addEventListener('abort', onExternalAbort, {
          once: true,
        });
      }
    }

    try {
      return await runChatCompaction({
        db: this.db,
        relayBridge: this.relayBridge,
        cliRunner: this.cliRunner,
        cliOptions: this.cliOptions,
        pathOptions: this.pathOptions,
        force: options?.force ?? false,
        now: this.now,
        signal: compactController.signal,
      });
    } finally {
      options?.signal?.removeEventListener('abort', onExternalAbort);
      if (isStandaloneRun && this.activeAbortController === compactController) {
        this.activeAbortController = null;
      }
    }
  }

  private maybeRunAutoCompaction(
    runController: AbortController,
    trackActivity: boolean,
  ): Promise<ChatCompactionResult | null> {
    const rawMsgs = this.db.listChatMessages(500);
    const parsedMsgs: ChatMessage[] = [];
    for (const raw of rawMsgs) {
      const res = ChatMessageSchema.safeParse(raw);
      if (res.success) parsedMsgs.push(res.data);
    }
    const existingSummary = this.db.getChatSessionSummary();
    const need = evaluateCompactionNeed(parsedMsgs, existingSummary, {
      force: false,
    });
    if (!need.shouldCompact) {
      return Promise.resolve(null);
    }

    const stepId = trackActivity
      ? this.addActivityStep(
          'compaction',
          '대화 컨텍스트 자동 컴팩션',
          `미압축 ${need.uncompressedCount}건 중 ${need.messagesToCompact.length}건 요약 및 메모리 추출`,
        )
      : null;

    return this.compactConversation({
      force: false,
      signal: runController.signal,
    })
      .then((res) => {
        if (stepId) {
          this.finishActivityStep(
            stepId,
            'done',
            `이전 대화 ${res.compactedMessageCount}건 정리 완료 (최근 ${res.preservedMessageCount}건 유지)`,
          );
        }
        return res;
      })
      .catch(() => {
        if (stepId) {
          this.finishActivityStep(stepId, 'error', '자동 컴팩션 건너뜀');
        }
        return null;
      });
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
    this.startActivitySession(runId, userMessageId, startedAt);
    let attempts = 0;

    try {
      // Auto-compact before prompt construction if uncompressed backlog exceeds threshold
      await this.maybeRunAutoCompaction(runController, true);

      const contextStepId = this.addActivityStep(
        'context',
        '최근 14일 식단 이력 및 체중 추세 조회',
      );
      const context = buildChatContextBundle(
        this.db,
        referenceDateISO,
        startedAt,
        {
          triggerMessage: userMessage as unknown as Record<string, unknown>,
          contextHint: options?.contextHint,
        },
      );
      this.finishActivityStep(
        contextStepId,
        'done',
        `식단 ${context.recentDietHistory14d.loggedDayCount}일치, 코치 메모리 ${context.coachMemories.length}건, 운동 ${context.recentWorkouts.length}건 반영`,
      );

      const safetyStepId = this.addActivityStep(
        'safety_gate',
        '14일 관절 안전 게이트 점검',
      );
      const safetyDetail = context.jointPainRisk14d.triggered
        ? `관절 위험 신호 감지 (${context.jointPainRisk14d.reasons.slice(0, 2).join(', ')})`
        : '관절 위험 신호 없음';
      this.finishActivityStep(safetyStepId, 'done', safetyDetail);

      const basePrompt = buildChatPrompt(context);

      const execResult = await this.executePromptWithRetry({
        basePrompt,
        runController,
        trackActivity: true,
      });
      attempts = execResult.attempts;

      if (!execResult.output) {
        this.finishActivitySession('error');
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
      const finishedAt = this.now().toISOString();
      const normalizedProposals = normalizeChatProposalsForReply(
        this.db,
        gated.output.proposals,
        finishedAt,
      );
      const finalOutput: HubChatAiOutput = {
        ...gated.output,
        proposals: normalizedProposals,
      };
      const hubDeviceId = this.db.getHubDeviceId();

      if (finalOutput.memoryUpdates && finalOutput.memoryUpdates.length > 0) {
        const memStepId = this.addActivityStep(
          'memory',
          '코치 메모리 업데이트',
        );
        const memRes = applyMemoryUpdatesToDb(
          this.db,
          finalOutput.memoryUpdates,
          finishedAt,
        );
        this.finishActivityStep(
          memStepId,
          'done',
          `장기 기억 ${memRes.appliedCount}건 반영`,
        );
      }

      const saveStepId = this.addActivityStep('sync', '응답 저장 완료');
      this.finishActivityStep(saveStepId, 'done', '어시스턴트 응답을 로컬 DB에 저장했어요');
      const persistedActivitySteps = (
        this.activeChatActivity?.steps ?? []
      ).map((step) => ({ ...step }));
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
        ...(persistedActivitySteps.length > 0
          ? { activitySteps: persistedActivitySteps.slice(0, MAX_ACTIVITY_STEPS) }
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

      const relayStepId = this.addActivityStep('sync', 'Relay 동기화 반영');
      await this.syncRelayIfActive(runController);
      this.finishActivityStep(relayStepId, 'done', '동기화 완료');
      this.finishActivitySession('done');

      // Check post-turn compaction threshold (e.g., 16th message just completed)
      if (!runController.signal.aborted) {
        await this.maybeRunAutoCompaction(runController, false);
      }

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
      this.finishActivitySession('error');
      const rawMessage =
        error instanceof Error
          ? error.message
          : 'Unexpected AI chat pipeline failure';
      const { run: failedRun, maskedError } = this.safeFailRun(
        runId,
        initialRun,
        rawMessage,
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
          // Keep failure handling resilient during shutdown or DB errors
        }
      }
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

      if (finalOutput.memoryUpdates && finalOutput.memoryUpdates.length > 0) {
        applyMemoryUpdatesToDb(this.db, finalOutput.memoryUpdates, finishedAt);
      }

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
