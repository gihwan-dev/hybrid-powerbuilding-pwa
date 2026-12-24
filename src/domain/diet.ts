import { addIsoDays, diffIsoDays, getDayKeyFromIsoDate } from './fatigue-engine';
import type { DayKey } from './types';

/**
 * Meal plans and macro estimates. Nutrition values are estimates from
 * common Korean and USDA references: chicken breast is counted raw, cooked
 * rice is about 150kcal and 32.9g carb per 100g (210g bowl -> ~69g carb,
 * 300g large bowl -> ~98g carb, 130g small bowl -> ~43g carb).
 */

export interface Macros {
  kcal: number;
  proteinG: number;
  fatG: number;
  carbG: number;
}

export interface FoodItem extends Macros {
  id: string;
  name: string;
  amount: string;
}

export const FOODS = {
  rice_210: { id: 'rice_210', name: '햇반', amount: '210g', kcal: 315, proteinG: 5, fatG: 1, carbG: 69 },
  rice_300: { id: 'rice_300', name: '햇반', amount: '300g', kcal: 450, proteinG: 7, fatG: 1, carbG: 98 },
  rice_150: { id: 'rice_150', name: '쌀밥', amount: '150g', kcal: 225, proteinG: 3.4, fatG: 0.4, carbG: 49 },
  rice_130: { id: 'rice_130', name: '작은햇반', amount: '130g', kcal: 195, proteinG: 3, fatG: 0.6, carbG: 43 },
  rice_210_half: { id: 'rice_210_half', name: '햇반 반 개', amount: '105g', kcal: 158, proteinG: 2.5, fatG: 0.5, carbG: 34.5 },
  rice_315: { id: 'rice_315', name: '햇반 1.5개', amount: '315g', kcal: 473, proteinG: 7.5, fatG: 1.5, carbG: 103.5 },
  rice_630: { id: 'rice_630', name: '햇반 3개', amount: '630g', kcal: 945, proteinG: 15, fatG: 3, carbG: 207 },
  rice_big_half: { id: 'rice_big_half', name: '큰햇반 반 개', amount: '150g', kcal: 225, proteinG: 3.5, fatG: 0.5, carbG: 49 },
  sweet_potato_150: { id: 'sweet_potato_150', name: '고구마', amount: '150g', kcal: 129, proteinG: 2.4, fatG: 0.1, carbG: 30 },
  chicken_100: { id: 'chicken_100', name: '닭가슴살', amount: '100g', kcal: 110, proteinG: 23, fatG: 1.5, carbG: 0 },
  eggs_2: { id: 'eggs_2', name: '계란', amount: '2개', kcal: 140, proteinG: 12.6, fatG: 9.5, carbG: 0.7 },
  eggs_3: { id: 'eggs_3', name: '계란', amount: '3개', kcal: 210, proteinG: 18.9, fatG: 14.3, carbG: 1.1 },
  protein_shake: { id: 'protein_shake', name: '프로틴 쉐이크', amount: '1잔', kcal: 120, proteinG: 24, fatG: 1.5, carbG: 3 },
  almond_15: { id: 'almond_15', name: '아몬드', amount: '15g', kcal: 87, proteinG: 3.2, fatG: 7.5, carbG: 3.2 },
  nuts_30: { id: 'nuts_30', name: '견과류', amount: '30g', kcal: 174, proteinG: 6.4, fatG: 15, carbG: 6.4 },
  olive_oil_15: { id: 'olive_oil_15', name: '올리브오일', amount: '15g (1큰술)', kcal: 132, proteinG: 0, fatG: 15, carbG: 0 },
} as const satisfies Record<string, FoodItem>;

export type FoodId = keyof typeof FOODS;

/** Foods a line can be swapped for. */
export const SWAP_GROUPS = {
  protein: ['chicken_100', 'eggs_2', 'protein_shake'],
  meal4_carb: ['sweet_potato_150', 'rice_150'],
  fat_15: ['nuts_30', 'eggs_3', 'olive_oil_15'],
} as const satisfies Record<string, readonly FoodId[]>;

export type SwapGroupId = keyof typeof SWAP_GROUPS;

export type CarbLevel = 'high' | 'medium' | 'low';

export type CarbCycleWeek = 1 | 2;

export interface DietCycleConfig {
  /** First day of the 2-week carb cycling schedule (YYYY-MM-DD). */
  startDateISO: string;
  /** Manual override for Week 1 or Week 2; null derives week from startDateISO. */
  weekOverride: CarbCycleWeek | null;
}

export const DEFAULT_CARB_CYCLE_START_ISO = '2026-12-28';

export const DEFAULT_DIET_CYCLE_CONFIG: DietCycleConfig = {
  startDateISO: DEFAULT_CARB_CYCLE_START_ISO,
  weekOverride: null,
};

export interface CarbTimingGuide {
  riceLabel: string;
  shortRiceLabel: string;
  riceGrams: number;
  riceCarbG: number;
  postWorkoutMinG: number;
  postWorkoutMaxG: number;
  restOfDayMinG: number;
  restOfDayMaxG: number;
}

export interface MealLine {
  id: string;
  defaultFoodId: FoodId;
  swapGroup?: SwapGroupId;
}

export interface Meal {
  id: string;
  title: string;
  note?: string;
  lines: MealLine[];
}

export interface MealPlan {
  id: string;
  /** The first day this plan applies. */
  effectiveFrom: string;
  name: string;
  targets: Macros;
  meals: Meal[];
  carbLevel?: CarbLevel;
  carbTiming?: CarbTimingGuide;
}

export type CarbCyclePlanId =
  | 'carb_cycle_high_5'
  | 'carb_cycle_high_6'
  | 'carb_cycle_med_3'
  | 'carb_cycle_med_2_small'
  | 'carb_cycle_low_big_1';

export const CARB_LEVEL_LABELS: Record<CarbLevel, { full: string; short: string }> = {
  high: { full: '고탄수', short: '고' },
  medium: { full: '중탄수', short: '중' },
  low: { full: '저탄수', short: '저' },
};

export const CARB_CYCLE_GUIDES = [
  {
    id: 'rice_ref',
    title: '햇반 탄수화물 기준',
    detail:
      '햇반 1개(210g)는 순수 탄수화물 약 65~70g(앱 계산 69g), 큰햇반(300g) 약 98g, 작은햇반(130g) 약 43g으로 계산해요.',
  },
  {
    id: 'carb_timing',
    title: '탄수화물 타이밍',
    detail:
      '운동 후 하루 쌀밥 총량의 50~60%를 한 끼에 먹고, 나머지 40~50%는 하루에 걸쳐 나눠 먹어요. 예를 들어 쌀밥 약 1kg이면 운동 후 500~600g, 나머지 400~500g을 분할해요.',
  },
  {
    id: 'fat_source',
    title: '지방 보충',
    detail:
      '지방은 견과류와 계란 등으로 채우고, 부족할 때는 올리브오일을 활용해도 좋아요.',
  },
  {
    id: 'sodium',
    title: '염분 섭취',
    detail: '김치, 소금, 후리가케는 제한 없이 편하게 곁들여도 돼요.',
  },
] as const;

export const CARB_CYCLE_SCHEDULE: Record<
  CarbCycleWeek,
  Record<DayKey, CarbCyclePlanId>
> = {
  1: {
    mon: 'carb_cycle_high_5',
    tue: 'carb_cycle_med_3',
    wed: 'carb_cycle_high_6',
    thu: 'carb_cycle_low_big_1',
    fri: 'carb_cycle_med_3',
    sat: 'carb_cycle_low_big_1',
    sun: 'carb_cycle_low_big_1',
  },
  2: {
    mon: 'carb_cycle_high_6',
    tue: 'carb_cycle_med_2_small',
    wed: 'carb_cycle_med_2_small',
    thu: 'carb_cycle_low_big_1',
    fri: 'carb_cycle_med_2_small',
    sat: 'carb_cycle_low_big_1',
    sun: 'carb_cycle_low_big_1',
  },
};

export const MEAL_PLANS: readonly MealPlan[] = [
  {
    id: 'trainer_2026_12',
    effectiveFrom: '2026-12-12',
    name: '트레이너 식단',
    targets: { kcal: 2000, proteinG: 140, fatG: 60, carbG: 225 },
    meals: [
      {
        id: 'm1',
        title: '1끼',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_210' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
          { id: 'protein2', defaultFoodId: 'eggs_2', swapGroup: 'protein' },
        ],
      },
      {
        id: 'm2',
        title: '2끼',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_210' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
          { id: 'fat', defaultFoodId: 'almond_15' },
        ],
      },
      {
        id: 'm3',
        title: '3끼',
        note: '운동 후',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_300' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
        ],
      },
      {
        id: 'm4',
        title: '4끼',
        lines: [
          { id: 'carb', defaultFoodId: 'sweet_potato_150', swapGroup: 'meal4_carb' },
          { id: 'protein', defaultFoodId: 'eggs_2', swapGroup: 'protein' },
          { id: 'protein2', defaultFoodId: 'protein_shake', swapGroup: 'protein' },
          { id: 'fat', defaultFoodId: 'almond_15' },
        ],
      },
    ],
  },
  {
    id: 'carb_cycle_high_5',
    effectiveFrom: DEFAULT_CARB_CYCLE_START_ISO,
    name: '고탄수 식단 (햇반 5개)',
    carbLevel: 'high',
    carbTiming: {
      riceLabel: '햇반 5개',
      shortRiceLabel: '5개',
      riceGrams: 1050,
      riceCarbG: 345,
      postWorkoutMinG: 525,
      postWorkoutMaxG: 630,
      restOfDayMinG: 420,
      restOfDayMaxG: 525,
    },
    targets: { kcal: 2390, proteinG: 140, fatG: 50, carbG: 345 },
    meals: [
      {
        id: 'm1',
        title: '1끼',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_210' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
          { id: 'protein2', defaultFoodId: 'eggs_2', swapGroup: 'protein' },
        ],
      },
      {
        id: 'm2',
        title: '2끼',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_210' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
          { id: 'fat', defaultFoodId: 'nuts_30', swapGroup: 'fat_15' },
        ],
      },
      {
        id: 'm3',
        title: '3끼',
        note: '운동 후 60%',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_630' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
        ],
      },
      {
        id: 'm4',
        title: '4끼',
        lines: [
          { id: 'protein', defaultFoodId: 'protein_shake', swapGroup: 'protein' },
          { id: 'fat', defaultFoodId: 'nuts_30', swapGroup: 'fat_15' },
        ],
      },
    ],
  },
  {
    id: 'carb_cycle_high_6',
    effectiveFrom: DEFAULT_CARB_CYCLE_START_ISO,
    name: '고탄수 식단 (햇반 6개)',
    carbLevel: 'high',
    carbTiming: {
      riceLabel: '햇반 6개',
      shortRiceLabel: '6개',
      riceGrams: 1260,
      riceCarbG: 414,
      postWorkoutMinG: 630,
      postWorkoutMaxG: 756,
      restOfDayMinG: 504,
      restOfDayMaxG: 630,
    },
    targets: { kcal: 2666, proteinG: 140, fatG: 50, carbG: 414 },
    meals: [
      {
        id: 'm1',
        title: '1끼',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_210' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
          { id: 'protein2', defaultFoodId: 'eggs_2', swapGroup: 'protein' },
        ],
      },
      {
        id: 'm2',
        title: '2끼',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_210' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
          { id: 'fat', defaultFoodId: 'nuts_30', swapGroup: 'fat_15' },
        ],
      },
      {
        id: 'm3',
        title: '3끼',
        note: '운동 후 50%',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_630' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
        ],
      },
      {
        id: 'm4',
        title: '4끼',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_210' },
          { id: 'protein', defaultFoodId: 'protein_shake', swapGroup: 'protein' },
          { id: 'fat', defaultFoodId: 'nuts_30', swapGroup: 'fat_15' },
        ],
      },
    ],
  },
  {
    id: 'carb_cycle_med_3',
    effectiveFrom: DEFAULT_CARB_CYCLE_START_ISO,
    name: '중탄수 식단 (햇반 3개)',
    carbLevel: 'medium',
    carbTiming: {
      riceLabel: '햇반 3개',
      shortRiceLabel: '3개',
      riceGrams: 630,
      riceCarbG: 207,
      postWorkoutMinG: 315,
      postWorkoutMaxG: 378,
      restOfDayMinG: 252,
      restOfDayMaxG: 315,
    },
    targets: { kcal: 1928, proteinG: 140, fatG: 60, carbG: 207 },
    meals: [
      {
        id: 'm1',
        title: '1끼',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_210' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
          { id: 'protein2', defaultFoodId: 'eggs_2', swapGroup: 'protein' },
        ],
      },
      {
        id: 'm2',
        title: '2끼',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_210_half' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
          { id: 'fat', defaultFoodId: 'nuts_30', swapGroup: 'fat_15' },
        ],
      },
      {
        id: 'm3',
        title: '3끼',
        note: '운동 후 50%',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_315' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
        ],
      },
      {
        id: 'm4',
        title: '4끼',
        lines: [
          { id: 'protein', defaultFoodId: 'protein_shake', swapGroup: 'protein' },
          { id: 'protein2', defaultFoodId: 'eggs_2', swapGroup: 'protein' },
          { id: 'fat', defaultFoodId: 'nuts_30', swapGroup: 'fat_15' },
        ],
      },
    ],
  },
  {
    id: 'carb_cycle_med_2_small',
    effectiveFrom: DEFAULT_CARB_CYCLE_START_ISO,
    name: '중탄수 식단 (햇반 2개 + 작은햇반 1개)',
    carbLevel: 'medium',
    carbTiming: {
      riceLabel: '햇반 2개 + 작은햇반 1개',
      shortRiceLabel: '2+소1',
      riceGrams: 550,
      riceCarbG: 181,
      postWorkoutMinG: 275,
      postWorkoutMaxG: 330,
      restOfDayMinG: 220,
      restOfDayMaxG: 275,
    },
    targets: { kcal: 1824, proteinG: 140, fatG: 60, carbG: 181 },
    meals: [
      {
        id: 'm1',
        title: '1끼',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_130' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
          { id: 'protein2', defaultFoodId: 'eggs_2', swapGroup: 'protein' },
        ],
      },
      {
        id: 'm2',
        title: '2끼',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_210_half' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
          { id: 'fat', defaultFoodId: 'nuts_30', swapGroup: 'fat_15' },
        ],
      },
      {
        id: 'm3',
        title: '3끼',
        note: '운동 후 57%',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_315' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
        ],
      },
      {
        id: 'm4',
        title: '4끼',
        lines: [
          { id: 'protein', defaultFoodId: 'protein_shake', swapGroup: 'protein' },
          { id: 'protein2', defaultFoodId: 'eggs_2', swapGroup: 'protein' },
          { id: 'fat', defaultFoodId: 'nuts_30', swapGroup: 'fat_15' },
        ],
      },
    ],
  },
  {
    id: 'carb_cycle_low_big_1',
    effectiveFrom: DEFAULT_CARB_CYCLE_START_ISO,
    name: '저탄수 식단 (큰햇반 1개)',
    carbLevel: 'low',
    carbTiming: {
      riceLabel: '큰햇반 1개',
      shortRiceLabel: '큰1',
      riceGrams: 300,
      riceCarbG: 98,
      postWorkoutMinG: 150,
      postWorkoutMaxG: 180,
      restOfDayMinG: 120,
      restOfDayMaxG: 150,
    },
    targets: { kcal: 1537, proteinG: 140, fatG: 65, carbG: 98 },
    meals: [
      {
        id: 'm1',
        title: '1끼',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_big_half' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
          { id: 'fat', defaultFoodId: 'eggs_3', swapGroup: 'fat_15' },
        ],
      },
      {
        id: 'm2',
        title: '2끼',
        lines: [
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
          { id: 'fat', defaultFoodId: 'nuts_30', swapGroup: 'fat_15' },
        ],
      },
      {
        id: 'm3',
        title: '3끼',
        note: '운동 후 50%',
        lines: [
          { id: 'carb', defaultFoodId: 'rice_big_half' },
          { id: 'protein', defaultFoodId: 'chicken_100', swapGroup: 'protein' },
        ],
      },
      {
        id: 'm4',
        title: '4끼',
        lines: [
          { id: 'protein', defaultFoodId: 'protein_shake', swapGroup: 'protein' },
          { id: 'fat', defaultFoodId: 'eggs_3', swapGroup: 'fat_15' },
          { id: 'fat2', defaultFoodId: 'nuts_30', swapGroup: 'fat_15' },
        ],
      },
    ],
  },
];

/** Something eaten instead of a whole planned meal, with the user's own numbers. */
export interface CustomMeal extends Macros {
  name: string;
}

export interface DietMealState {
  done: boolean;
  /** lineId to foodId, only for lines swapped away from the default. */
  picks: Record<string, string>;
  /**
   * Replaces the whole meal when set. Picks are kept so going back to the
   * plan restores the swaps made before.
   */
  custom?: CustomMeal;
}

export interface DietDayLog {
  dateISO: string;
  planId: string;
  meals: Record<string, DietMealState>;
}

export const ZERO_MACROS: Macros = { kcal: 0, proteinG: 0, fatG: 0, carbG: 0 };

export interface DietCycleStatus {
  phase: 'legacy' | 'active' | 'repeating' | 'override';
  week: CarbCycleWeek | null;
  dayNumber: number | null;
  daysUntilStart: number;
  startDateISO: string;
  endDateISO: string;
  dayKey: DayKey;
  plan: MealPlan;
}

export function getCarbCyclePlanForWeekDay(
  week: CarbCycleWeek,
  dayKey: DayKey,
): MealPlan {
  const planId = CARB_CYCLE_SCHEDULE[week][dayKey];
  return getMealPlanById(planId) ?? (MEAL_PLANS[0] as MealPlan);
}

export function resolveDietCycleStatus(
  dateISO: string,
  config: DietCycleConfig = DEFAULT_DIET_CYCLE_CONFIG,
): DietCycleStatus {
  const dayKey = getDayKeyFromIsoDate(dateISO);
  const startDateISO = config.startDateISO;
  const endDateISO = addIsoDays(startDateISO, 13);
  const diff = diffIsoDays(startDateISO, dateISO);

  if (config.weekOverride !== null) {
    return {
      phase: 'override',
      week: config.weekOverride,
      dayNumber: diff >= 0 && diff < 14 ? diff + 1 : null,
      daysUntilStart: diff < 0 ? -diff : 0,
      startDateISO,
      endDateISO,
      dayKey,
      plan: getCarbCyclePlanForWeekDay(config.weekOverride, dayKey),
    };
  }

  if (diff < 0) {
    return {
      phase: 'legacy',
      week: null,
      dayNumber: null,
      daysUntilStart: -diff,
      startDateISO,
      endDateISO,
      dayKey,
      plan: MEAL_PLANS[0] as MealPlan,
    };
  }

  const weekIndex = Math.floor(diff / 7);
  const week: CarbCycleWeek = weekIndex % 2 === 0 ? 1 : 2;
  const isInitialBlock = diff < 14;

  return {
    phase: isInitialBlock ? 'active' : 'repeating',
    week,
    dayNumber: isInitialBlock ? diff + 1 : null,
    daysUntilStart: 0,
    startDateISO,
    endDateISO,
    dayKey,
    plan: getCarbCyclePlanForWeekDay(week, dayKey),
  };
}

export function getMealPlanForDate(
  dateISO: string,
  config: DietCycleConfig = DEFAULT_DIET_CYCLE_CONFIG,
): MealPlan {
  return resolveDietCycleStatus(dateISO, config).plan;
}

export function getMealPlanById(planId: string | undefined): MealPlan | undefined {
  return MEAL_PLANS.find((plan) => plan.id === planId);
}

export function findFood(foodId: string | undefined): FoodItem | undefined {
  if (!foodId) return undefined;
  return (FOODS as Record<string, FoodItem>)[foodId];
}

export function getSwapOptions(line: MealLine): FoodItem[] {
  if (!line.swapGroup) return [];
  return SWAP_GROUPS[line.swapGroup].map((id) => FOODS[id]);
}

/** The food eaten on a line: the swap if it's valid for that line, otherwise the default. */
export function resolveLineFood(line: MealLine, picks: Record<string, string>): FoodItem {
  const picked = picks[line.id];
  if (picked && line.swapGroup) {
    const allowed: readonly string[] = SWAP_GROUPS[line.swapGroup];
    const food = findFood(picked);
    if (food && allowed.includes(picked)) return food;
  }
  return FOODS[line.defaultFoodId];
}

export function addMacros(a: Macros, b: Macros): Macros {
  return {
    kcal: a.kcal + b.kcal,
    proteinG: a.proteinG + b.proteinG,
    fatG: a.fatG + b.fatG,
    carbG: a.carbG + b.carbG,
  };
}

export function roundMacros(m: Macros): Macros {
  return {
    kcal: Math.round(m.kcal),
    proteinG: Math.round(m.proteinG),
    fatG: Math.round(m.fatG),
    carbG: Math.round(m.carbG),
  };
}

export function sumMeal(meal: Meal, picks: Record<string, string>): Macros {
  return meal.lines.reduce(
    (acc, line) => addMacros(acc, resolveLineFood(line, picks)),
    ZERO_MACROS,
  );
}

/** A meal's total for the day: the custom meal if there is one, otherwise the plan with swaps. */
export function mealTotal(meal: Meal, state: DietMealState | undefined): Macros {
  if (state?.custom) {
    const { name: _name, ...macros } = state.custom;
    return macros;
  }
  return sumMeal(meal, state?.picks ?? {});
}

export const CUSTOM_MEAL_NAME_MAX = 30;
export const CUSTOM_MEAL_LIMITS: Macros = {
  kcal: 5000,
  proteinG: 500,
  fatG: 500,
  carbG: 1000,
};

/** What the user typed, before it's checked. Numbers come in as text from inputs. */
export type CustomMealInput = Record<keyof CustomMeal, string>;

export type CustomMealField = keyof CustomMeal;

export type CustomMealValidation =
  | { ok: true; value: CustomMeal }
  | { ok: false; errors: Partial<Record<CustomMealField, string>> };

const MACRO_FIELDS: readonly (keyof Macros)[] = ['kcal', 'carbG', 'proteinG', 'fatG'];

/** Checks a custom meal. Every number is required; 0 is fine, negatives are not. */
export function validateCustomMeal(input: CustomMealInput): CustomMealValidation {
  const errors: Partial<Record<CustomMealField, string>> = {};
  const name = input.name.trim();
  if (!name) errors.name = '음식 이름을 입력해 주세요';
  else if (name.length > CUSTOM_MEAL_NAME_MAX) {
    errors.name = `이름은 ${CUSTOM_MEAL_NAME_MAX}자까지 쓸 수 있어요`;
  }

  const macros: Macros = { ...ZERO_MACROS };
  for (const field of MACRO_FIELDS) {
    const raw = input[field].trim().replace(',', '.');
    if (!raw) {
      errors[field] = '값을 입력해 주세요';
      continue;
    }
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      errors[field] = '숫자만 입력해 주세요';
    } else if (value < 0) {
      errors[field] = '0 이상으로 입력해 주세요';
    } else if (value > CUSTOM_MEAL_LIMITS[field]) {
      errors[field] = `${CUSTOM_MEAL_LIMITS[field]} 이하로 입력해 주세요`;
    } else {
      macros[field] = Math.round(value * 10) / 10;
    }
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { name, ...macros } };
}

export interface DietDaySummary {
  plan: MealPlan;
  /** Everything in the plan with today's swaps and custom meals. */
  planned: Macros;
  /** Only meals marked as eaten. */
  eaten: Macros;
  doneMealCount: number;
}

export function summarizeDietPlan(
  plan: MealPlan,
  log?: DietDayLog,
): DietDaySummary {
  let planned = ZERO_MACROS;
  let eaten = ZERO_MACROS;
  let doneMealCount = 0;
  for (const meal of plan.meals) {
    const state = log?.meals[meal.id];
    const total = mealTotal(meal, state);
    planned = addMacros(planned, total);
    if (state?.done) {
      eaten = addMacros(eaten, total);
      doneMealCount += 1;
    }
  }
  return {
    plan,
    planned: roundMacros(planned),
    eaten: roundMacros(eaten),
    doneMealCount,
  };
}

export function summarizeDietDay(
  dateISO: string,
  log: DietDayLog | undefined,
  config: DietCycleConfig = DEFAULT_DIET_CYCLE_CONFIG,
): DietDaySummary {
  const plan = getMealPlanById(log?.planId) ?? getMealPlanForDate(dateISO, config);
  return summarizeDietPlan(plan, log);
}

/** What changes if `next` replaces `current`, rounded for display. */
export function diffFoods(current: FoodItem, next: FoodItem): Macros {
  return roundMacros({
    kcal: next.kcal - current.kcal,
    proteinG: next.proteinG - current.proteinG,
    fatG: next.fatG - current.fatG,
    carbG: next.carbG - current.carbG,
  });
}
