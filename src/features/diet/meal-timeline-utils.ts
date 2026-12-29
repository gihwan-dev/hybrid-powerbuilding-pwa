import type {
  DailyMealTimeline,
  DietProfile,
  MealSlot,
  MealSlotItem,
  MealSlotStatus,
} from '@liftlog/sync-protocol';

export interface MealMacroTotals {
  calories: number;
  carbsG: number;
  proteinG: number;
  fatG: number;
}

export interface TimelineNutritionSummary {
  consumed: MealMacroTotals;
  planned: MealMacroTotals;
  remaining: MealMacroTotals;
  completedCount: number;
  totalCount: number;
}

export const MEAL_SLOT_STATUS_LABELS: Record<MealSlotStatus, string> = {
  upcoming: '예정',
  completed: '완료',
  skipped: '건너뜀',
  adjusted: '조정됨',
};

export function sumSlotItems(items: readonly MealSlotItem[]): MealMacroTotals {
  let calories = 0;
  let carbsG = 0;
  let proteinG = 0;
  let fatG = 0;
  for (const item of items) {
    calories += Number.isFinite(item.calories) ? item.calories : 0;
    carbsG += Number.isFinite(item.carbsG) ? item.carbsG : 0;
    proteinG += Number.isFinite(item.proteinG) ? item.proteinG : 0;
    fatG += Number.isFinite(item.fatG) ? item.fatG : 0;
  }
  return {
    calories: Math.round(calories),
    carbsG: Math.round(carbsG),
    proteinG: Math.round(proteinG),
    fatG: Math.round(fatG),
  };
}

export function sortMealSlots(slots: readonly MealSlot[]): MealSlot[] {
  return [...slots].sort((a, b) => a.timeHHMM.localeCompare(b.timeHHMM));
}

export function summarizeMealTimeline(
  timeline: DailyMealTimeline,
): TimelineNutritionSummary {
  const consumed: MealMacroTotals = {
    calories: 0,
    carbsG: 0,
    proteinG: 0,
    fatG: 0,
  };
  const planned: MealMacroTotals = {
    calories: 0,
    carbsG: 0,
    proteinG: 0,
    fatG: 0,
  };
  let completedCount = 0;

  for (const slot of timeline.slots) {
    if (slot.status === 'skipped') continue;
    const totals = sumSlotItems(slot.items);
    planned.calories += totals.calories;
    planned.carbsG += totals.carbsG;
    planned.proteinG += totals.proteinG;
    planned.fatG += totals.fatG;

    if (slot.status === 'completed') {
      completedCount += 1;
      consumed.calories += totals.calories;
      consumed.carbsG += totals.carbsG;
      consumed.proteinG += totals.proteinG;
      consumed.fatG += totals.fatG;
    }
  }

  return {
    consumed,
    planned,
    remaining: {
      calories: Math.max(0, Math.round(timeline.targetCalories - consumed.calories)),
      carbsG: Math.max(0, Math.round(timeline.targetCarbsG - consumed.carbsG)),
      proteinG: Math.max(0, Math.round(timeline.targetProteinG - consumed.proteinG)),
      fatG: Math.max(0, Math.round(timeline.targetFatG - consumed.fatG)),
    },
    completedCount,
    totalCount: timeline.slots.length,
  };
}

export function findActiveMealSlotId(slots: readonly MealSlot[]): string | null {
  const sorted = sortMealSlots(slots);
  const firstOpen = sorted.find(
    (slot) => slot.status === 'upcoming' || slot.status === 'adjusted',
  );
  return firstOpen?.slotId ?? null;
}

export function formatSlotItemsSummary(slot: MealSlot): string {
  if (slot.status === 'skipped') {
    return slot.note?.trim() || '이번 끼니를 건너뛰었어요';
  }
  if (slot.items.length === 0) {
    return '등록된 메뉴가 없어요';
  }
  return slot.items
    .map((item) =>
      item.amountText.trim()
        ? `${item.name} ${item.amountText}`
        : item.name,
    )
    .join(', ');
}

function nextMonotonicTimestamp(prevIso?: string): string {
  let nextMs = Date.now();
  if (prevIso) {
    const prevMs = Date.parse(prevIso);
    if (Number.isFinite(prevMs) && prevMs >= nextMs) {
      nextMs = prevMs + 1;
    }
  }
  return new Date(nextMs).toISOString();
}

export function toggleMealSlotCompleted(
  timeline: DailyMealTimeline,
  slotId: string,
): DailyMealTimeline {
  const nowIso = nextMonotonicTimestamp(timeline.updatedAt);
  return {
    ...timeline,
    revision: timeline.revision + 1,
    updatedAt: nowIso,
    slots: timeline.slots.map((slot) => {
      if (slot.slotId !== slotId) return slot;
      const nextStatus: MealSlotStatus =
        slot.status === 'completed' ? 'upcoming' : 'completed';
      return {
        ...slot,
        status: nextStatus,
      };
    }),
  };
}

export function upsertSlotInTimeline(
  existing: DailyMealTimeline | undefined,
  dateISO: string,
  slot: MealSlot,
  dietProfile: DietProfile | null,
): DailyMealTimeline {
  const nowIso = nextMonotonicTimestamp(existing?.updatedAt);
  const base: DailyMealTimeline = existing ?? {
    dateISO,
    revision: 0,
    targetCalories: dietProfile?.dailyCalories ?? 2100,
    targetCarbsG: dietProfile?.carbsG ?? 220,
    targetProteinG: dietProfile?.proteinG ?? 145,
    targetFatG: dietProfile?.fatG ?? 60,
    slots: [],
    updatedAt: nowIso,
  };

  const exists = base.slots.some((item) => item.slotId === slot.slotId);
  const nextSlots = exists
    ? base.slots.map((item) => (item.slotId === slot.slotId ? slot : item))
    : [...base.slots, slot];

  return {
    ...base,
    revision: base.revision + 1,
    updatedAt: nowIso,
    slots: sortMealSlots(nextSlots),
  };
}

export function createMealSlotId(): string {
  return `slot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}
