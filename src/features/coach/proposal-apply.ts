import type {
  A2UISurface,
  A2UISurfaceId,
  ChatProposal,
  DailyMealTimeline,
  DailyWorkoutPlan,
  DietProfile,
  DynamicFormSchemaDef,
  MealSlot,
  WorkoutLogCompletion,
} from '@liftlog/sync-protocol';
import { calculateE1rm, inferPrimaryLiftKey } from '../../domain/e1rm-engine';
import { getDayKeyFromIsoDate } from '../../domain/fatigue-engine';
import { clamp } from '../../domain/math';
import type { ActiveMesocycle, MesocycleHistoryEntry } from '../../domain/mesocycle';
import type {
  CompletedSetLog,
  CycleWeek,
  WeightExerciseLog,
  WeightSessionLog,
} from '../../domain/types';
import type { AppliedProposalRecord } from '../../store/schemas';
import { sortMealSlots } from '../diet/meal-timeline-utils';

export type ProposalApplyStatus = 'available' | 'applied' | 'superseded';

export interface ProposalStatusContext {
  dailyWorkoutPlans: Record<string, DailyWorkoutPlan>;
  dailyMealTimelines: Record<string, DailyMealTimeline>;
  dietProfile: DietProfile | null;
  activeCycle: ActiveMesocycle | null;
  cycleHistory: readonly MesocycleHistoryEntry[];
  a2uiSurfaces: Partial<Record<A2UISurfaceId, A2UISurface>>;
  dynamicFormSchemas: Record<string, DynamicFormSchemaDef>;
  weightLogs?: readonly WeightSessionLog[];
  appliedProposals: Record<string, AppliedProposalRecord>;
}

const MAX_MEAL_SLOTS = 12;
const MAX_WORKOUT_SESSION_EXERCISES = 30;
const MAX_WORKOUT_SESSION_DURATION_MINUTES = 600;

/**
 * Produces an ISO timestamp strictly greater than every valid previous timestamp
 * and at least `Date.now()`. This prevents Hub polling or Relay LWW sync from
 * rolling back a freshly applied proposal or undo.
 */
export function nextMonotonicIsoTimestamp(
  ...previousTimestamps: Array<string | null | undefined>
): string {
  let maxMs = Date.now();
  for (const ts of previousTimestamps) {
    if (!ts) continue;
    const parsed = Date.parse(ts);
    if (Number.isFinite(parsed) && parsed >= maxMs) {
      maxMs = parsed + 1;
    }
  }
  return new Date(maxMs).toISOString();
}

function parseTimeMinutes(timeHHMM: string): number | null {
  const parts = timeHHMM.split(':');
  if (parts.length !== 2) return null;
  const hh = Number(parts[0]);
  const mm = Number(parts[1]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm)) return null;
  return hh * 60 + mm;
}

function normalizeMealLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

function extractMealOrderNumber(label: string): number | null {
  const match = label.trim().match(/(\d+)\s*끼/);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isInteger(num) && num > 0 ? num : null;
}

/**
 * Extracts a precise meal category tag so distinct meal types (e.g. `snack` vs
 * `pre_workout` vs `post_workout` vs `dinner`) never cross-match.
 * Word-boundary regexes prevent false English substring matches (`pre` in `prepare`).
 */
export function extractMealCategoryTag(label: string): string | null {
  const normalized = label.trim().toLowerCase();
  if (normalized.includes('아침') || /\bbreakfast\b/.test(normalized)) {
    return 'breakfast';
  }
  if (normalized.includes('점심') || /\blunch\b/.test(normalized)) {
    return 'lunch';
  }
  if (
    /운동\s*전/.test(normalized) ||
    /\bpre(?:[\s_-]?workout)?\b/.test(normalized)
  ) {
    return 'pre_workout';
  }
  if (
    /운동\s*후/.test(normalized) ||
    /\bpost(?:[\s_-]?workout)?\b/.test(normalized)
  ) {
    return 'post_workout';
  }
  if (normalized.includes('야식') || /\blate[\s_-]?snack\b/.test(normalized)) {
    return 'late_snack';
  }
  if (normalized.includes('간식') || /\bsnack\b/.test(normalized)) {
    return 'snack';
  }
  if (normalized.includes('저녁') || /\bdinner\b/.test(normalized)) {
    return 'dinner';
  }
  const orderNum = extractMealOrderNumber(normalized);
  if (orderNum !== null) {
    return `meal_${orderNum}`;
  }
  return null;
}

function areOrderNumbersCompatible(
  a: number | null,
  b: number | null,
): boolean {
  return a === null || b === null || a === b;
}

/**
 * Performs global 4-pass matching across all incoming slots against existing slots:
 *   Pass 1: Exact `slotId` match
 *   Pass 2: Exact normalized label match
 *   Pass 3: Precise meal category tag match (with compatible meal order numbers)
 *   Pass 4: Time proximity within 60 minutes (forbidding cross-category mismatches)
 *
 * Global multi-pass prevents an earlier incoming slot from stealing an exact
 * `slotId` or label match that belongs to a later incoming slot.
 */
function matchIncomingSlotsGlobally(
  existingSlots: readonly MealSlot[],
  incomingSlots: readonly MealSlot[],
): {
  matchedExistingByIncoming: number[];
  usedExistingIndices: Set<number>;
} {
  const matchedExistingByIncoming = new Array<number>(incomingSlots.length).fill(
    -1,
  );
  const usedExistingIndices = new Set<number>();

  const existingMeta = existingSlots.map((slot) => ({
    slotId: slot.slotId,
    normLabel: normalizeMealLabel(slot.label),
    category: extractMealCategoryTag(slot.label),
    orderNum: extractMealOrderNumber(slot.label),
    minutes: parseTimeMinutes(slot.timeHHMM),
  }));

  const incomingMeta = incomingSlots.map((slot) => ({
    slotId: slot.slotId,
    normLabel: normalizeMealLabel(slot.label),
    category: extractMealCategoryTag(slot.label),
    orderNum: extractMealOrderNumber(slot.label),
    minutes: parseTimeMinutes(slot.timeHHMM),
  }));

  // Pass 1: Exact slotId
  for (let inIdx = 0; inIdx < incomingSlots.length; inIdx += 1) {
    const targetId = incomingMeta[inIdx]!.slotId;
    for (let exIdx = 0; exIdx < existingSlots.length; exIdx += 1) {
      if (usedExistingIndices.has(exIdx)) continue;
      if (existingMeta[exIdx]!.slotId === targetId) {
        matchedExistingByIncoming[inIdx] = exIdx;
        usedExistingIndices.add(exIdx);
        break;
      }
    }
  }

  // Pass 2: Exact normalized label
  for (let inIdx = 0; inIdx < incomingSlots.length; inIdx += 1) {
    if (matchedExistingByIncoming[inIdx] !== -1) continue;
    const targetLabel = incomingMeta[inIdx]!.normLabel;
    for (let exIdx = 0; exIdx < existingSlots.length; exIdx += 1) {
      if (usedExistingIndices.has(exIdx)) continue;
      if (existingMeta[exIdx]!.normLabel === targetLabel) {
        matchedExistingByIncoming[inIdx] = exIdx;
        usedExistingIndices.add(exIdx);
        break;
      }
    }
  }

  // Pass 3: Precise category tag (prefer closest timeHHMM within category window so e.g. 10:30 morning snack does not match 16:30 afternoon snack)
  for (let inIdx = 0; inIdx < incomingSlots.length; inIdx += 1) {
    if (matchedExistingByIncoming[inIdx] !== -1) continue;
    const inM = incomingMeta[inIdx]!;
    if (!inM.category) continue;

    const maxCategoryTimeDiff =
      inM.category === 'snack' || inM.category === 'late_snack' ? 120 : 180;
    let bestExIdx = -1;
    let bestTimeDiff = maxCategoryTimeDiff + 1;
    for (let exIdx = 0; exIdx < existingSlots.length; exIdx += 1) {
      if (usedExistingIndices.has(exIdx)) continue;
      const exM = existingMeta[exIdx]!;
      if (exM.category !== inM.category) continue;
      if (!areOrderNumbersCompatible(inM.orderNum, exM.orderNum)) continue;
      const diff =
        inM.minutes !== null && exM.minutes !== null
          ? Math.abs(inM.minutes - exM.minutes)
          : 0;
      if (diff < bestTimeDiff) {
        bestTimeDiff = diff;
        bestExIdx = exIdx;
      }
    }
    if (bestExIdx !== -1) {
      matchedExistingByIncoming[inIdx] = bestExIdx;
      usedExistingIndices.add(bestExIdx);
    }
  }

  // Pass 4: Time proximity within 60 minutes (forbidding different explicit categories or order numbers)
  const proximityCandidates: Array<{
    inIdx: number;
    exIdx: number;
    diff: number;
  }> = [];
  for (let inIdx = 0; inIdx < incomingSlots.length; inIdx += 1) {
    if (matchedExistingByIncoming[inIdx] !== -1) continue;
    const inM = incomingMeta[inIdx]!;
    if (inM.minutes === null) continue;

    for (let exIdx = 0; exIdx < existingSlots.length; exIdx += 1) {
      if (usedExistingIndices.has(exIdx)) continue;
      const exM = existingMeta[exIdx]!;
      if (exM.minutes === null) continue;
      if (
        inM.category !== null &&
        exM.category !== null &&
        inM.category !== exM.category
      ) {
        continue;
      }
      if (!areOrderNumbersCompatible(inM.orderNum, exM.orderNum)) continue;
      const diff = Math.abs(inM.minutes - exM.minutes);
      if (diff <= 60) {
        proximityCandidates.push({ inIdx, exIdx, diff });
      }
    }
  }

  proximityCandidates.sort(
    (a, b) => a.diff - b.diff || a.inIdx - b.inIdx || a.exIdx - b.exIdx,
  );
  for (const cand of proximityCandidates) {
    if (matchedExistingByIncoming[cand.inIdx] !== -1) continue;
    if (usedExistingIndices.has(cand.exIdx)) continue;
    matchedExistingByIncoming[cand.inIdx] = cand.exIdx;
    usedExistingIndices.add(cand.exIdx);
  }

  return { matchedExistingByIncoming, usedExistingIndices };
}

function capMealSlotsToLimit(
  slots: readonly MealSlot[],
  maxSlots: number = MAX_MEAL_SLOTS,
): MealSlot[] {
  const sorted = sortMealSlots(slots);
  if (sorted.length <= maxSlots) return sorted;

  const getPriority = (slot: MealSlot): number => {
    if (slot.status === 'completed') return 3;
    if (slot.status === 'skipped' && slot.adjustedBy === 'manual') return 2;
    if (slot.adjustedBy === 'manual') return 1;
    return 0;
  };

  const indexed = sorted.map((slot, index) => ({
    slot,
    index,
    priority: getPriority(slot),
  }));
  indexed.sort((a, b) => b.priority - a.priority || a.index - b.index);
  return sortMealSlots(indexed.slice(0, maxSlots).map((entry) => entry.slot));
}

/**
 * Merges a `meal_timeline` proposal onto the current timeline for that date:
 * - Always bumps `revision` above the current revision and refreshes `updatedAt` monotonically.
 * - Uses global 4-pass slot matching to prevent mis-matching new meal additions onto completed slots.
 * - Preserves already-eaten (`completed`) slots and manually `skipped` slots even when the AI
 *   echoes them as `upcoming` or omits them in a partial update (e.g. updating only dinner).
 * - Enforces `DailyMealTimelineSchema`'s 12-slot maximum, prioritizing completed/manual slots.
 */
export function prepareMealTimelineForApply(
  prevTimeline: DailyMealTimeline | undefined,
  incoming: DailyMealTimeline,
): DailyMealTimeline {
  const nextRevision = Math.max(
    incoming.revision,
    (prevTimeline?.revision ?? 0) + 1,
  );
  const nextUpdatedAt = nextMonotonicIsoTimestamp(
    prevTimeline?.updatedAt,
    incoming.updatedAt,
  );

  if (!prevTimeline) {
    return {
      ...incoming,
      revision: nextRevision,
      updatedAt: nextUpdatedAt,
      slots: capMealSlotsToLimit(incoming.slots),
    };
  }

  const { matchedExistingByIncoming, usedExistingIndices } =
    matchIncomingSlotsGlobally(prevTimeline.slots, incoming.slots);
  const mergedSlots: MealSlot[] = [];

  for (let inIdx = 0; inIdx < incoming.slots.length; inIdx += 1) {
    const incomingSlot = incoming.slots[inIdx]!;
    const matchIdx = matchedExistingByIncoming[inIdx]!;

    if (matchIdx < 0) {
      mergedSlots.push(incomingSlot);
      continue;
    }

    const existingSlot = prevTimeline.slots[matchIdx]!;

    if (existingSlot.status === 'completed') {
      if (incomingSlot.status === 'completed') {
        mergedSlots.push({
          ...incomingSlot,
          ...(incomingSlot.note === undefined && existingSlot.note !== undefined
            ? { note: existingSlot.note }
            : {}),
          ...(incomingSlot.adjustedBy === undefined &&
          existingSlot.adjustedBy !== undefined
            ? { adjustedBy: existingSlot.adjustedBy }
            : {}),
        });
      } else {
        // Already eaten meal must never be reset to upcoming by an AI partial/full proposal
        mergedSlots.push({
          ...existingSlot,
          status: 'completed',
        });
      }
      continue;
    }

    if (
      existingSlot.status === 'skipped' &&
      existingSlot.adjustedBy === 'manual' &&
      incomingSlot.status === 'upcoming'
    ) {
      mergedSlots.push({
        ...existingSlot,
        status: 'skipped',
      });
      continue;
    }

    mergedSlots.push(incomingSlot);
  }

  // Keep any already-completed or manually skipped slot omitted by a partial AI proposal
  for (let i = 0; i < prevTimeline.slots.length; i += 1) {
    if (usedExistingIndices.has(i)) continue;
    const existingSlot = prevTimeline.slots[i]!;
    if (
      existingSlot.status === 'completed' ||
      (existingSlot.status === 'skipped' &&
        existingSlot.adjustedBy === 'manual')
    ) {
      mergedSlots.push(existingSlot);
    }
  }

  return {
    ...incoming,
    revision: nextRevision,
    updatedAt: nextUpdatedAt,
    slots: capMealSlotsToLimit(mergedSlots),
  };
}

export function prepareWorkoutPlanForApply(
  prevPlan: DailyWorkoutPlan | undefined,
  incoming: DailyWorkoutPlan,
): DailyWorkoutPlan {
  return {
    ...incoming,
    revision: Math.max(incoming.revision, (prevPlan?.revision ?? 0) + 1),
    generatedAt: nextMonotonicIsoTimestamp(
      prevPlan?.generatedAt,
      incoming.generatedAt,
    ),
  };
}

export interface PreparedWorkoutLogCompletion {
  nextLog: WeightSessionLog;
  removeSessionIds: string[];
  previousLogsForDate: WeightSessionLog[];
}

export interface WorkoutLogCompletionSummary {
  exerciseCount: number;
  setCount: number;
  totalVolumeKg: number;
}

function formatWeightNumber(weightKg: number): string {
  const rounded = Number(weightKg.toFixed(2));
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

/**
 * Formats completed sets into a compact, readable summary by grouping consecutive
 * identical sets (e.g. `20kg x 20, 25kg x 10, 30kg x 10, 35kg x 10 (2세트)`).
 */
export function formatCompletedExerciseSetsSummary(
  sets: ReadonlyArray<{
    weightKg: number;
    reps?: number;
    actualReps?: number;
    isWarmup?: boolean;
  }>,
): string {
  if (sets.length === 0) return '';

  const groups: Array<{
    weightKg: number;
    reps: number;
    isWarmup: boolean;
    count: number;
  }> = [];

  for (const s of sets) {
    const weightKg = Math.max(0, Number(s.weightKg.toFixed(2)));
    const reps = Math.max(0, Math.round(s.reps ?? s.actualReps ?? 0));
    const isWarmup = Boolean(s.isWarmup);
    const prev = groups[groups.length - 1];
    if (
      prev &&
      prev.weightKg === weightKg &&
      prev.reps === reps &&
      prev.isWarmup === isWarmup
    ) {
      prev.count += 1;
    } else {
      groups.push({ weightKg, reps, isWarmup, count: 1 });
    }
  }

  return groups
    .map((group) => {
      const base =
        group.weightKg === 0
          ? `맨몸 x ${group.reps}`
          : `${formatWeightNumber(group.weightKg)}kg x ${group.reps}`;
      const warmupSuffix = group.isWarmup ? ' 워밍업' : '';
      const countSuffix = group.count > 1 ? ` (${group.count}세트)` : '';
      return `${base}${warmupSuffix}${countSuffix}`;
    })
    .join(', ');
}

export function summarizeWorkoutLogCompletion(
  completion: WorkoutLogCompletion,
): WorkoutLogCompletionSummary {
  let setCount = 0;
  let totalVolumeKg = 0;
  for (const ex of completion.exercises) {
    for (const set of ex.sets) {
      setCount += 1;
      totalVolumeKg += Math.max(0, set.weightKg) * Math.max(0, set.reps);
    }
  }
  return {
    exerciseCount: completion.exercises.length,
    setCount,
    totalVolumeKg: Math.round(totalVolumeKg),
  };
}

function defaultCreateWorkoutSessionId(prefix: string): string {
  const rand =
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10).padEnd(8, '0');
  return `${prefix}_${Date.now()}_${rand}`;
}

function convertCompletionExercisesToWeightLogs(
  completion: WorkoutLogCompletion,
): WeightExerciseLog[] {
  return completion.exercises.map((ex) => {
    const liftKey = inferPrimaryLiftKey(ex.exerciseId, ex.name);
    const sets: CompletedSetLog[] = ex.sets.map((s, idx) => {
      const safeWeight = Math.max(0, Number(s.weightKg.toFixed(2)));
      const safeReps = Math.max(1, Math.round(s.reps));
      const safeRir =
        s.rir !== undefined && Number.isFinite(s.rir)
          ? clamp(Number(s.rir.toFixed(1)), 0, 10)
          : null;
      const computedE1rm =
        liftKey && !s.isWarmup && safeWeight > 0 && safeReps > 0
          ? calculateE1rm(safeWeight, safeReps, safeRir ?? 0)
          : undefined;
      return {
        setNumber: Number.isInteger(s.setNumber) && s.setNumber >= 1 ? s.setNumber : idx + 1,
        weightKg: safeWeight,
        actualReps: safeReps,
        rir: safeRir,
        completed: true,
        ...(s.isWarmup ? { isWarmup: true } : {}),
        ...(computedE1rm !== undefined && computedE1rm > 0
          ? { e1rmKg: computedE1rm }
          : {}),
      };
    });

    const trimmedNote = ex.note?.trim().slice(0, 300);
    return {
      exerciseId: ex.exerciseId,
      exerciseName: ex.name.trim(),
      role: liftKey ? 'top' : 'accessory',
      ...(liftKey ? { liftKey } : {}),
      muscleGroup: ex.muscleGroup.trim(),
      ...(trimmedNote ? { note: trimmedNote } : {}),
      usedAlternative: false,
      sets,
    };
  });
}

function deduplicateAppendedExerciseIds(
  existingExercises: readonly WeightExerciseLog[],
  incomingExercises: readonly WeightExerciseLog[],
): WeightExerciseLog[] {
  const usedIds = new Set(existingExercises.map((ex) => ex.exerciseId));
  return incomingExercises.map((ex) => {
    let candidate = ex.exerciseId;
    let suffix = 2;
    while (usedIds.has(candidate)) {
      candidate = `${ex.exerciseId}_${suffix}`.slice(0, 128);
      suffix += 1;
    }
    usedIds.add(candidate);
    return candidate === ex.exerciseId ? ex : { ...ex, exerciseId: candidate };
  });
}

/**
 * Converts a `workout_log_completion` proposal into a `WeightSessionLog` ready to
 * persist into `weightLogs`, Hub SQLite, and Relay:
 * - `mergeMode === 'append'`: preserves existing completed exercises/sets for that
 *   date and appends the new exercises behind them.
 * - `mergeMode === 'replace'`: replaces existing logs for that date (reusing the
 *   latest session ID on that date so Relay/Hub doesn't accumulate duplicates) and
 *   returns all replaced logs in `previousLogsForDate` for 1-tap Undo.
 */
export function prepareWorkoutLogCompletionForApply(
  existingWeightLogs: readonly WeightSessionLog[],
  completion: WorkoutLogCompletion,
  cycleWeek: CycleWeek,
  createId: (prefix: string) => string = defaultCreateWorkoutSessionId,
): PreparedWorkoutLogCompletion {
  const previousLogsForDate = existingWeightLogs.filter(
    (log) => log.dateISO === completion.dateISO,
  );
  const incomingExercises = convertCompletionExercisesToWeightLogs(completion);
  const nextUpdatedAt = nextMonotonicIsoTimestamp(
    ...previousLogsForDate.map((log) => log.updatedAt),
    completion.updatedAt,
  );
  const dayKey = getDayKeyFromIsoDate(completion.dateISO);
  const trimmedTitle = completion.title.trim().slice(0, 120) || '완료한 운동';
  const trimmedNote = completion.overallNotes?.trim().slice(0, 600);

  if (completion.mergeMode === 'append' && previousLogsForDate.length > 0) {
    const targetLog = previousLogsForDate[previousLogsForDate.length - 1]!;
    if (
      targetLog.exercises.length + incomingExercises.length <=
      MAX_WORKOUT_SESSION_EXERCISES
    ) {
      const mergedExercises = [
        ...targetLog.exercises,
        ...deduplicateAppendedExerciseIds(targetLog.exercises, incomingExercises),
      ];
      const mergedTitle =
        targetLog.title.trim() === trimmedTitle
          ? targetLog.title.trim()
          : `${targetLog.title.trim()} + ${trimmedTitle}`.slice(0, 120);
      const mergedDuration =
        targetLog.durationMinutes !== undefined ||
        completion.durationMinutes !== undefined
          ? Math.min(
              MAX_WORKOUT_SESSION_DURATION_MINUTES,
              Math.max(
                1,
                (targetLog.durationMinutes ?? 0) +
                  (completion.durationMinutes ?? 0),
              ),
            )
          : undefined;
      const mergedNote = [targetLog.note?.trim(), trimmedNote]
        .filter((part): part is string => Boolean(part))
        .join('\n')
        .slice(0, 600);

      const nextLog: WeightSessionLog = {
        ...targetLog,
        title: mergedTitle,
        sessionKind: targetLog.sessionKind ?? completion.sessionKind,
        ...(mergedDuration !== undefined
          ? { durationMinutes: mergedDuration }
          : {}),
        ...(mergedNote ? { note: mergedNote } : {}),
        updatedAt: nextUpdatedAt,
        exercises: mergedExercises,
      };

      return {
        nextLog,
        removeSessionIds: [],
        previousLogsForDate: [targetLog],
      };
    }

    // Exceeding the 30-exercise per-session sync limit splits into a separate
    // same-day session so existing records stay intact and sync validation passes.
    const splitSessionId = createId(
      completion.sessionKind === 'pt' ? 'pt_workout' : 'chat_workout',
    );
    const clampedDuration =
      completion.durationMinutes !== undefined
        ? Math.min(
            MAX_WORKOUT_SESSION_DURATION_MINUTES,
            Math.max(1, completion.durationMinutes),
          )
        : undefined;
    const splitLog: WeightSessionLog = {
      id: splitSessionId,
      dateISO: completion.dateISO,
      dayKey,
      cycleWeek,
      title: trimmedTitle,
      sessionKind: completion.sessionKind,
      ...(clampedDuration !== undefined
        ? { durationMinutes: clampedDuration }
        : {}),
      ...(trimmedNote ? { note: trimmedNote } : {}),
      updatedAt: nextUpdatedAt,
      exercises: incomingExercises,
    };

    return {
      nextLog: splitLog,
      removeSessionIds: [],
      previousLogsForDate: [],
    };
  }

  const reusedTarget =
    previousLogsForDate.length > 0
      ? previousLogsForDate[previousLogsForDate.length - 1]!
      : null;
  const sessionId =
    reusedTarget?.id ??
    createId(completion.sessionKind === 'pt' ? 'pt_workout' : 'chat_workout');
  const removeSessionIds =
    previousLogsForDate.length > 1
      ? previousLogsForDate.slice(0, -1).map((log) => log.id)
      : [];
  const clampedDuration =
    completion.durationMinutes !== undefined
      ? Math.min(
          MAX_WORKOUT_SESSION_DURATION_MINUTES,
          Math.max(1, completion.durationMinutes),
        )
      : undefined;

  const nextLog: WeightSessionLog = {
    id: sessionId,
    dateISO: completion.dateISO,
    dayKey,
    cycleWeek,
    title: trimmedTitle,
    sessionKind: completion.sessionKind,
    ...(clampedDuration !== undefined
      ? { durationMinutes: clampedDuration }
      : {}),
    ...(trimmedNote ? { note: trimmedNote } : {}),
    updatedAt: nextUpdatedAt,
    exercises: incomingExercises,
  };

  return {
    nextLog,
    removeSessionIds,
    previousLogsForDate,
  };
}

export function prepareDietProfileForApply(
  prevProfile: DietProfile | null,
  incoming: DietProfile,
): DietProfile {
  return {
    ...incoming,
    updatedAt: nextMonotonicIsoTimestamp(
      prevProfile?.updatedAt,
      incoming.updatedAt,
    ),
  };
}

export function prepareDynamicFormSchemaForApply(
  prevSchema: DynamicFormSchemaDef | undefined,
  incoming: DynamicFormSchemaDef,
): DynamicFormSchemaDef {
  return {
    ...incoming,
    version: Math.max(incoming.version, (prevSchema?.version ?? 0) + 1),
    updatedAt: nextMonotonicIsoTimestamp(
      prevSchema?.updatedAt,
      incoming.updatedAt,
    ),
  };
}

export function prepareA2uiSurfaceForApply(
  prevSurface: A2UISurface | undefined,
  incoming: A2UISurface,
): A2UISurface {
  return {
    ...incoming,
    revision: Math.max(incoming.revision, (prevSurface?.revision ?? 0) + 1),
    updatedAt: nextMonotonicIsoTimestamp(
      prevSurface?.updatedAt,
      incoming.updatedAt,
    ),
  };
}

function stableJsonEqual(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/**
 * Computes whether a proposal card is `available`, `applied`, or `superseded`.
 *
 * CRITICAL INVARIANT:
 * A proposal that has NEVER been applied by the user MUST NEVER return `superseded`
 * or falsely lock as `applied`.
 * - When `appliedProposals[proposalId]` exists, compares against the exact snapshot written
 *   on apply (`applied` if still current, `superseded` if later modified/replaced/removed).
 * - Without an explicit `appliedProposals` record (legacy / cross-device fallback), requires
 *   BOTH metadata AND core content equality (exercises/slots/macros/fields/nodes) to return
 *   `applied`, and NEVER returns `superseded` from revision/timestamp comparisons alone.
 */
export function resolveProposalApplyStatus(
  proposal: ChatProposal,
  ctx: ProposalStatusContext,
): ProposalApplyStatus {
  const appliedRecord = ctx.appliedProposals[proposal.proposalId];

  if (appliedRecord) {
    switch (proposal.kind) {
      case 'workout_plan': {
        const current = ctx.dailyWorkoutPlans[proposal.plan.dateISO];
        if (
          current &&
          current.revision === appliedRecord.appliedRevision &&
          current.generatedAt === appliedRecord.appliedUpdatedAt
        ) {
          return 'applied';
        }
        return 'superseded';
      }
      case 'workout_log_completion': {
        const weightLogs = ctx.weightLogs ?? [];
        const targetId = appliedRecord.appliedSessionId ?? appliedRecord.entityKey;
        const current = weightLogs.find((log) => log.id === targetId);
        if (
          current &&
          current.updatedAt !== undefined &&
          current.updatedAt === appliedRecord.appliedUpdatedAt
        ) {
          return 'applied';
        }
        return 'superseded';
      }
      case 'meal_timeline': {
        const current = ctx.dailyMealTimelines[proposal.timeline.dateISO];
        if (
          current &&
          current.revision === appliedRecord.appliedRevision &&
          current.updatedAt === appliedRecord.appliedUpdatedAt
        ) {
          return 'applied';
        }
        return 'superseded';
      }
      case 'diet_profile': {
        if (
          ctx.dietProfile &&
          ctx.dietProfile.updatedAt === appliedRecord.appliedUpdatedAt
        ) {
          return 'applied';
        }
        return 'superseded';
      }
      case 'cycle_direction': {
        if (
          ctx.activeCycle &&
          ((appliedRecord.appliedCycleId &&
            ctx.activeCycle.id === appliedRecord.appliedCycleId) ||
            ctx.activeCycle.proposalId === proposal.proposal.proposalId)
        ) {
          return 'applied';
        }
        return 'superseded';
      }
      case 'dynamic_form_schema': {
        const current = ctx.dynamicFormSchemas[proposal.schema.schemaId];
        if (
          current &&
          current.version === appliedRecord.appliedRevision &&
          current.updatedAt === appliedRecord.appliedUpdatedAt
        ) {
          return 'applied';
        }
        return 'superseded';
      }
      case 'a2ui_surface': {
        const current = ctx.a2uiSurfaces[proposal.surface.surfaceId];
        if (
          current &&
          current.revision === appliedRecord.appliedRevision &&
          current.updatedAt === appliedRecord.appliedUpdatedAt
        ) {
          return 'applied';
        }
        return 'superseded';
      }
    }
  }

  // Backward-compatible exact-content match fallback (e.g. applied on another device
  // or prior to appliedProposals persistence). Requires full core content equality so
  // colliding metadata on a never-applied proposal can NEVER falsely lock it.
  switch (proposal.kind) {
    case 'workout_plan': {
      const current = ctx.dailyWorkoutPlans[proposal.plan.dateISO];
      if (
        current &&
        current.revision === proposal.plan.revision &&
        current.generatedAt === proposal.plan.generatedAt &&
        current.title === proposal.plan.title &&
        current.focusSummary === proposal.plan.focusSummary &&
        stableJsonEqual(current.exercises, proposal.plan.exercises)
      ) {
        return 'applied';
      }
      return 'available';
    }
    case 'workout_log_completion': {
      const weightLogs = ctx.weightLogs ?? [];
      const expectedExercises = convertCompletionExercisesToWeightLogs(
        proposal.completion,
      );
      const matched = weightLogs.find(
        (log) =>
          log.dateISO === proposal.completion.dateISO &&
          log.updatedAt === proposal.completion.updatedAt &&
          log.title === proposal.completion.title &&
          stableJsonEqual(log.exercises, expectedExercises),
      );
      return matched ? 'applied' : 'available';
    }
    case 'meal_timeline': {
      const current = ctx.dailyMealTimelines[proposal.timeline.dateISO];
      if (
        current &&
        current.revision === proposal.timeline.revision &&
        current.updatedAt === proposal.timeline.updatedAt &&
        current.targetCalories === proposal.timeline.targetCalories &&
        stableJsonEqual(
          sortMealSlots(current.slots),
          sortMealSlots(proposal.timeline.slots),
        )
      ) {
        return 'applied';
      }
      return 'available';
    }
    case 'diet_profile': {
      if (
        ctx.dietProfile &&
        ctx.dietProfile.updatedAt === proposal.profile.updatedAt &&
        ctx.dietProfile.dailyCalories === proposal.profile.dailyCalories &&
        ctx.dietProfile.carbsG === proposal.profile.carbsG &&
        ctx.dietProfile.proteinG === proposal.profile.proteinG &&
        ctx.dietProfile.fatG === proposal.profile.fatG &&
        ctx.dietProfile.goalSummary === proposal.profile.goalSummary &&
        stableJsonEqual(ctx.dietProfile.mealTimes, proposal.profile.mealTimes)
      ) {
        return 'applied';
      }
      return 'available';
    }
    case 'cycle_direction': {
      if (ctx.activeCycle?.proposalId === proposal.proposal.proposalId) {
        return 'applied';
      }
      if (
        ctx.cycleHistory.some(
          (entry) => entry.proposalId === proposal.proposal.proposalId,
        )
      ) {
        return 'superseded';
      }
      return 'available';
    }
    case 'dynamic_form_schema': {
      const current = ctx.dynamicFormSchemas[proposal.schema.schemaId];
      if (
        current &&
        current.version === proposal.schema.version &&
        current.updatedAt === proposal.schema.updatedAt &&
        current.title === proposal.schema.title &&
        current.targetSurfaceId === proposal.schema.targetSurfaceId &&
        stableJsonEqual(current.fields, proposal.schema.fields)
      ) {
        return 'applied';
      }
      return 'available';
    }
    case 'a2ui_surface': {
      const current = ctx.a2uiSurfaces[proposal.surface.surfaceId];
      if (
        current &&
        current.revision === proposal.surface.revision &&
        current.updatedAt === proposal.surface.updatedAt &&
        current.schemaId === proposal.surface.schemaId &&
        stableJsonEqual(current.nodes, proposal.surface.nodes)
      ) {
        return 'applied';
      }
      return 'available';
    }
  }
}
