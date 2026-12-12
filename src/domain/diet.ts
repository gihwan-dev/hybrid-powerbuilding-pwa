/**
 * The trainer's meal plan, hardcoded. Nutrition values are estimates from
 * common Korean and USDA references: chicken breast is counted raw, cooked
 * rice is about 150kcal per 100g as in a 210g instant rice bowl.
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
  sweet_potato_150: { id: 'sweet_potato_150', name: '고구마', amount: '150g', kcal: 129, proteinG: 2.4, fatG: 0.1, carbG: 30 },
  chicken_100: { id: 'chicken_100', name: '닭가슴살', amount: '100g', kcal: 110, proteinG: 23, fatG: 1.5, carbG: 0 },
  eggs_2: { id: 'eggs_2', name: '계란', amount: '2개', kcal: 140, proteinG: 12.6, fatG: 9.5, carbG: 0.7 },
  protein_shake: { id: 'protein_shake', name: '프로틴 쉐이크', amount: '1잔', kcal: 120, proteinG: 24, fatG: 1.5, carbG: 3 },
  almond_15: { id: 'almond_15', name: '아몬드', amount: '15g', kcal: 87, proteinG: 3.2, fatG: 7.5, carbG: 3.2 },
} as const satisfies Record<string, FoodItem>;

export type FoodId = keyof typeof FOODS;

/** Foods a line can be swapped for. The trainer said any protein source is fine. */
export const SWAP_GROUPS = {
  protein: ['chicken_100', 'eggs_2', 'protein_shake'],
  meal4_carb: ['sweet_potato_150', 'rice_150'],
} as const satisfies Record<string, readonly FoodId[]>;

export type SwapGroupId = keyof typeof SWAP_GROUPS;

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
  /** The first day this plan applies. A new plan from the trainer gets a new entry. */
  effectiveFrom: string;
  name: string;
  targets: Macros;
  meals: Meal[];
}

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
];

export interface DietMealState {
  done: boolean;
  /** lineId to foodId, only for lines swapped away from the default. */
  picks: Record<string, string>;
}

export interface DietDayLog {
  dateISO: string;
  planId: string;
  meals: Record<string, DietMealState>;
}

export const ZERO_MACROS: Macros = { kcal: 0, proteinG: 0, fatG: 0, carbG: 0 };

export function getMealPlanForDate(dateISO: string): MealPlan {
  let current = MEAL_PLANS[0] as MealPlan;
  for (const plan of MEAL_PLANS) {
    if (plan.effectiveFrom <= dateISO && plan.effectiveFrom >= current.effectiveFrom) {
      current = plan;
    }
  }
  return current;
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

export interface DietDaySummary {
  plan: MealPlan;
  /** Everything in the plan with today's swaps. */
  planned: Macros;
  /** Only meals marked as eaten. */
  eaten: Macros;
  doneMealCount: number;
}

export function summarizeDietDay(
  dateISO: string,
  log: DietDayLog | undefined,
): DietDaySummary {
  const plan = getMealPlanById(log?.planId) ?? getMealPlanForDate(dateISO);
  let planned = ZERO_MACROS;
  let eaten = ZERO_MACROS;
  let doneMealCount = 0;
  for (const meal of plan.meals) {
    const state = log?.meals[meal.id];
    const total = sumMeal(meal, state?.picks ?? {});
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

/** What changes if `next` replaces `current`, rounded for display. */
export function diffFoods(current: FoodItem, next: FoodItem): Macros {
  return roundMacros({
    kcal: next.kcal - current.kcal,
    proteinG: next.proteinG - current.proteinG,
    fatG: next.fatG - current.fatG,
    carbG: next.carbG - current.carbG,
  });
}
