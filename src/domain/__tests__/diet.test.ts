import {
  FOODS,
  MEAL_PLANS,
  diffFoods,
  getMealPlanForDate,
  getSwapOptions,
  resolveLineFood,
  summarizeDietDay,
} from '../diet';

const plan = MEAL_PLANS[0]!;

describe('trainer meal plan', () => {
  it('matches the trainer\'s four meals', () => {
    const describeMeal = (i: number) =>
      plan.meals[i]!.lines.map((l) => `${FOODS[l.defaultFoodId].name} ${FOODS[l.defaultFoodId].amount}`);
    expect(describeMeal(0)).toEqual(['햇반 210g', '닭가슴살 100g', '계란 2개']);
    expect(describeMeal(1)).toEqual(['햇반 210g', '닭가슴살 100g', '아몬드 15g']);
    expect(describeMeal(2)).toEqual(['햇반 300g', '닭가슴살 100g']);
    expect(plan.meals[2]!.note).toBe('운동 후');
    expect(describeMeal(3)).toEqual(['고구마 150g', '계란 2개', '프로틴 쉐이크 1잔', '아몬드 15g']);
    expect(plan.targets).toEqual({ kcal: 2000, proteinG: 140, fatG: 60, carbG: 225 });
  });

  it('adds up the whole day and only counts meals marked eaten', () => {
    const empty = summarizeDietDay('2026-12-12', undefined);
    expect(empty.planned).toEqual({ kcal: 2113, proteinG: 144, fatG: 43, carbG: 277 });
    expect(empty.eaten).toEqual({ kcal: 0, proteinG: 0, fatG: 0, carbG: 0 });

    const partial = summarizeDietDay('2026-12-12', {
      dateISO: '2026-12-12',
      planId: plan.id,
      meals: { m1: { done: true, picks: {} }, m3: { done: true, picks: { protein: 'protein_shake' } } },
    });
    // m1 565kcal P40.6; m3 with a shake instead of chicken 570kcal P31
    expect(partial.eaten.kcal).toBe(1135);
    expect(partial.eaten.proteinG).toBe(72);
    expect(partial.doneMealCount).toBe(2);
  });

  it('swaps only within a line\'s group and shows the difference', () => {
    const m4 = plan.meals[3]!;
    const carb = m4.lines[0]!;
    expect(getSwapOptions(carb).map((f) => f.id)).toEqual(['sweet_potato_150', 'rice_150']);
    expect(resolveLineFood(carb, { carb: 'rice_150' }).id).toBe('rice_150');
    // A protein food can't replace the carb line.
    expect(resolveLineFood(carb, { carb: 'chicken_100' }).id).toBe('sweet_potato_150');
    // Almonds have no swaps.
    expect(getSwapOptions(m4.lines[3]!)).toEqual([]);

    expect(diffFoods(FOODS.chicken_100, FOODS.eggs_2)).toEqual({
      kcal: 30,
      proteinG: -10,
      fatG: 8,
      carbG: 1,
    });
  });

  it('picks the plan in effect on a date', () => {
    expect(getMealPlanForDate('2026-12-12').id).toBe('trainer_2026_12');
    expect(getMealPlanForDate('2027-03-01').id).toBe('trainer_2026_12');
  });
});
