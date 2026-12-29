import type {
  A2UISurface,
  A2UISurfaceId,
  ChatProposal,
  DailyMealTimeline,
  DailyWorkoutPlan,
  DietProfile,
  DynamicFormSchemaDef,
  MealSlot,
} from '@liftlog/sync-protocol';
import type { ActiveMesocycle, MesocycleHistoryEntry } from '../../domain/mesocycle';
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
  appliedProposals: Record<string, AppliedProposalRecord>;
}

/**
 * Produces an ISO timestamp strictly greater than every valid previous timestamp
 * and at least `nowIso` (or `Date.now()`). This prevents Hub polling or Relay LWW
 * sync from rolling back a freshly applied proposal or undo.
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

function extractMealOrderTag(label: string): string | null {
  const normalized = label.trim().toLowerCase();
  const numMatch = normalized.match(/(\d+)\s*끼/);
  if (numMatch) return `meal_${numMatch[1]}`;
  if (normalized.includes('아침') || normalized.includes('breakfast')) {
    return 'breakfast';
  }
  if (normalized.includes('점심') || normalized.includes('lunch')) {
    return 'lunch';
  }
  if (
    normalized.includes('운동 전') ||
    normalized.includes('pre') ||
    normalized.includes('간식')
  ) {
    return 'pre_workout';
  }
  if (normalized.includes('운동 후') || normalized.includes('post')) {
    return 'post_workout';
  }
  if (normalized.includes('저녁') || normalized.includes('dinner')) {
    return 'dinner';
  }
  return null;
}

function findMatchingExistingSlotIndex(
  existingSlots: readonly MealSlot[],
  usedExistingIndices: ReadonlySet<number>,
  incomingSlot: MealSlot,
): number {
  // 1. Exact slotId match
  for (let i = 0; i < existingSlots.length; i += 1) {
    if (usedExistingIndices.has(i)) continue;
    if (existingSlots[i]!.slotId === incomingSlot.slotId) {
      return i;
    }
  }

  // 2. Exact trimmed label match or meal order/category tag match (e.g. 1끼 / 아침)
  const incomingLabel = incomingSlot.label.trim().toLowerCase();
  const incomingTag = extractMealOrderTag(incomingSlot.label);
  for (let i = 0; i < existingSlots.length; i += 1) {
    if (usedExistingIndices.has(i)) continue;
    const candidate = existingSlots[i]!;
    if (candidate.label.trim().toLowerCase() === incomingLabel) {
      return i;
    }
    if (incomingTag && extractMealOrderTag(candidate.label) === incomingTag) {
      return i;
    }
  }

  // 3. Closest timeHHMM within 60 minutes
  const incomingMin = parseTimeMinutes(incomingSlot.timeHHMM);
  if (incomingMin !== null) {
    let bestIdx = -1;
    let bestDiff = 61;
    for (let i = 0; i < existingSlots.length; i += 1) {
      if (usedExistingIndices.has(i)) continue;
      const candMin = parseTimeMinutes(existingSlots[i]!.timeHHMM);
      if (candMin === null) continue;
      const diff = Math.abs(candMin - incomingMin);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) return bestIdx;
  }

  return -1;
}

/**
 * Merges a `meal_timeline` proposal onto the current timeline for that date:
 * - Always bumps `revision` above the current revision and refreshes `updatedAt` monotonically.
 * - Preserves already-eaten (`completed`) slots even when the AI echoes them as `upcoming`
 *   or omits them in a partial update (e.g. updating only dinner).
 * - Preserves manually skipped slots when the AI echoes them as `upcoming`.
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
      slots: sortMealSlots(incoming.slots),
    };
  }

  const usedExistingIndices = new Set<number>();
  const mergedSlots: MealSlot[] = [];

  for (const incomingSlot of incoming.slots) {
    const matchIdx = findMatchingExistingSlotIndex(
      prevTimeline.slots,
      usedExistingIndices,
      incomingSlot,
    );

    if (matchIdx < 0) {
      mergedSlots.push(incomingSlot);
      continue;
    }

    usedExistingIndices.add(matchIdx);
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

  // Keep any already-completed slot that was omitted by a partial AI proposal
  for (let i = 0; i < prevTimeline.slots.length; i += 1) {
    if (usedExistingIndices.has(i)) continue;
    const existingSlot = prevTimeline.slots[i]!;
    if (existingSlot.status === 'completed') {
      mergedSlots.push(existingSlot);
    }
  }

  return {
    ...incoming,
    revision: nextRevision,
    updatedAt: nextUpdatedAt,
    slots: sortMealSlots(mergedSlots),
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

/**
 * Computes whether a proposal card is `available`, `applied`, or `superseded`.
 *
 * CRITICAL INVARIANT:
 * A proposal that has NEVER been applied by the user MUST NEVER return `superseded`.
 * `superseded` is returned ONLY when THIS proposal was actually applied previously
 * (recorded in `appliedProposals` or `cycleHistory`) and the underlying entity was
 * later modified, replaced, or removed.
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

  // Backward-compatible exact-match detection (e.g. proposal applied on another device
  // or prior to appliedProposals persistence). Never returns `superseded` unless
  // cycleHistory explicitly proves this exact cycle proposal was previously active.
  switch (proposal.kind) {
    case 'workout_plan': {
      const current = ctx.dailyWorkoutPlans[proposal.plan.dateISO];
      if (
        current &&
        current.revision === proposal.plan.revision &&
        current.generatedAt === proposal.plan.generatedAt &&
        current.title === proposal.plan.title
      ) {
        return 'applied';
      }
      return 'available';
    }
    case 'meal_timeline': {
      const current = ctx.dailyMealTimelines[proposal.timeline.dateISO];
      if (
        current &&
        current.revision === proposal.timeline.revision &&
        current.updatedAt === proposal.timeline.updatedAt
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
        ctx.dietProfile.goalSummary === proposal.profile.goalSummary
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
        current.updatedAt === proposal.schema.updatedAt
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
        current.updatedAt === proposal.surface.updatedAt
      ) {
        return 'applied';
      }
      return 'available';
    }
  }
}
