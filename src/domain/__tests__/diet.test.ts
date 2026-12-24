import {
  CARB_CYCLE_GUIDES,
  CARB_CYCLE_SCHEDULE,
  DEFAULT_CARB_CYCLE_START_ISO,
  FOODS,
  MEAL_PLANS,
  diffFoods,
  getCarbCyclePlanForWeekDay,
  getMealPlanForDate,
  getSwapOptions,
  mealTotal,
  resolveDietCycleStatus,
  resolveLineFood,
  summarizeDietDay,
  summarizeDietPlan,
  validateCustomMeal,
} from '../diet';
import { addIsoDays } from '../fatigue-engine';
import type { DayKey } from '../types';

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

  it('picks the legacy plan before the carb cycling start date and carb cycling from start date on', () => {
    expect(getMealPlanForDate('2026-12-12').id).toBe('trainer_2026_12');
    expect(getMealPlanForDate('2026-12-27').id).toBe('trainer_2026_12');
    expect(getMealPlanForDate('2026-12-28').id).toBe('carb_cycle_high_5');
    expect(getMealPlanForDate('2027-01-04').id).toBe('carb_cycle_high_6');
  });
});

describe('2-week carb cycling meal plan', () => {
  const days: readonly DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

  it('matches every day of Week 1 (2026-12-28 to 2027-01-03)', () => {
    const expectedWeek1 = [
      { dayKey: 'mon', level: 'high', riceLabel: '햇반 5개', riceGrams: 1050, carbG: 345, proteinG: 140, fatG: 50 },
      { dayKey: 'tue', level: 'medium', riceLabel: '햇반 3개', riceGrams: 630, carbG: 207, proteinG: 140, fatG: 60 },
      { dayKey: 'wed', level: 'high', riceLabel: '햇반 6개', riceGrams: 1260, carbG: 414, proteinG: 140, fatG: 50 },
      { dayKey: 'thu', level: 'low', riceLabel: '큰햇반 1개', riceGrams: 300, carbG: 98, proteinG: 140, fatG: 65 },
      { dayKey: 'fri', level: 'medium', riceLabel: '햇반 3개', riceGrams: 630, carbG: 207, proteinG: 140, fatG: 60 },
      { dayKey: 'sat', level: 'low', riceLabel: '큰햇반 1개', riceGrams: 300, carbG: 98, proteinG: 140, fatG: 65 },
      { dayKey: 'sun', level: 'low', riceLabel: '큰햇반 1개', riceGrams: 300, carbG: 98, proteinG: 140, fatG: 65 },
    ] as const;

    expectedWeek1.forEach((expected, index) => {
      const dateISO = addIsoDays(DEFAULT_CARB_CYCLE_START_ISO, index);
      const status = resolveDietCycleStatus(dateISO);
      expect(status.phase).toBe('active');
      expect(status.week).toBe(1);
      expect(status.dayNumber).toBe(index + 1);
      expect(status.dayKey).toBe(expected.dayKey);
      expect(status.plan.carbLevel).toBe(expected.level);
      expect(status.plan.carbTiming?.riceLabel).toBe(expected.riceLabel);
      expect(status.plan.carbTiming?.riceGrams).toBe(expected.riceGrams);
      expect(status.plan.targets.carbG).toBe(expected.carbG);
      expect(status.plan.targets.proteinG).toBe(expected.proteinG);
      expect(status.plan.targets.fatG).toBe(expected.fatG);
    });
  });

  it('matches every day of Week 2 (2027-01-04 to 2027-01-10) with cutting acceleration', () => {
    const expectedWeek2 = [
      { dayKey: 'mon', level: 'high', riceLabel: '햇반 6개', riceGrams: 1260, carbG: 414, proteinG: 140, fatG: 50 },
      { dayKey: 'tue', level: 'medium', riceLabel: '햇반 2개 + 작은햇반 1개', riceGrams: 550, carbG: 181, proteinG: 140, fatG: 60 },
      { dayKey: 'wed', level: 'medium', riceLabel: '햇반 2개 + 작은햇반 1개', riceGrams: 550, carbG: 181, proteinG: 140, fatG: 60 },
      { dayKey: 'thu', level: 'low', riceLabel: '큰햇반 1개', riceGrams: 300, carbG: 98, proteinG: 140, fatG: 65 },
      { dayKey: 'fri', level: 'medium', riceLabel: '햇반 2개 + 작은햇반 1개', riceGrams: 550, carbG: 181, proteinG: 140, fatG: 60 },
      { dayKey: 'sat', level: 'low', riceLabel: '큰햇반 1개', riceGrams: 300, carbG: 98, proteinG: 140, fatG: 65 },
      { dayKey: 'sun', level: 'low', riceLabel: '큰햇반 1개', riceGrams: 300, carbG: 98, proteinG: 140, fatG: 65 },
    ] as const;

    expectedWeek2.forEach((expected, index) => {
      const dateISO = addIsoDays(DEFAULT_CARB_CYCLE_START_ISO, 7 + index);
      const status = resolveDietCycleStatus(dateISO);
      expect(status.phase).toBe('active');
      expect(status.week).toBe(2);
      expect(status.dayNumber).toBe(8 + index);
      expect(status.dayKey).toBe(expected.dayKey);
      expect(status.plan.carbLevel).toBe(expected.level);
      expect(status.plan.carbTiming?.riceLabel).toBe(expected.riceLabel);
      expect(status.plan.carbTiming?.riceGrams).toBe(expected.riceGrams);
      expect(status.plan.targets.carbG).toBe(expected.carbG);
      expect(status.plan.targets.proteinG).toBe(expected.proteinG);
      expect(status.plan.targets.fatG).toBe(expected.fatG);
    });
  });

  it('places 50 to 60 percent of rice in the post-workout meal and reaches daily protein targets', () => {
    const uniquePlanIds = new Set([
      ...days.map((d) => CARB_CYCLE_SCHEDULE[1][d]),
      ...days.map((d) => CARB_CYCLE_SCHEDULE[2][d]),
    ]);

    for (const planId of uniquePlanIds) {
      const dayPlan = MEAL_PLANS.find((item) => item.id === planId)!;
      const timing = dayPlan.carbTiming!;
      expect(timing.postWorkoutMinG).toBe(Math.round(timing.riceGrams * 0.5));
      expect(timing.postWorkoutMaxG).toBe(Math.round(timing.riceGrams * 0.6));
      expect(timing.restOfDayMinG).toBe(Math.round(timing.riceGrams * 0.4));
      expect(timing.restOfDayMaxG).toBe(Math.round(timing.riceGrams * 0.5));

      const postWorkoutMeal = dayPlan.meals.find((m) => m.id === 'm3')!;
      const postWorkoutCarbFood = FOODS[postWorkoutMeal.lines[0]!.defaultFoodId];
      const postWorkoutRatio = postWorkoutCarbFood.carbG / timing.riceCarbG;
      expect(postWorkoutRatio).toBeGreaterThanOrEqual(0.5);
      expect(postWorkoutRatio).toBeLessThanOrEqual(0.6);

      const summary = summarizeDietPlan(dayPlan);
      expect(summary.planned.proteinG).toBeGreaterThanOrEqual(dayPlan.targets.proteinG);
      expect(Math.abs(summary.planned.fatG - dayPlan.targets.fatG)).toBeLessThanOrEqual(3);
    }
  });

  it('supports fat swaps between nuts, eggs and olive oil and includes all diet guides', () => {
    const lowDay = getCarbCyclePlanForWeekDay(1, 'thu');
    const fatLine = lowDay.meals[1]!.lines.find((line) => line.id === 'fat')!;
    expect(getSwapOptions(fatLine).map((f) => f.id)).toEqual([
      'nuts_30',
      'eggs_3',
      'olive_oil_15',
    ]);
    expect(resolveLineFood(fatLine, { fat: 'olive_oil_15' }).fatG).toBe(15);

    const guideText = CARB_CYCLE_GUIDES.map((g) => g.detail).join(' ');
    expect(guideText).toContain('65~70g');
    expect(guideText).toContain('50~60%');
    expect(guideText).toContain('올리브오일');
    expect(guideText).toContain('김치');
  });

  it('handles pre-start countdown, custom start dates, repeating cycle after 14 days, and manual week override', () => {
    const beforeStart = resolveDietCycleStatus('2026-12-24');
    expect(beforeStart.phase).toBe('legacy');
    expect(beforeStart.daysUntilStart).toBe(4);
    expect(beforeStart.plan.id).toBe('trainer_2026_12');

    const repeating = resolveDietCycleStatus('2027-01-11');
    expect(repeating.phase).toBe('repeating');
    expect(repeating.week).toBe(1);
    expect(repeating.plan.id).toBe('carb_cycle_high_5');

    const jan4Start = resolveDietCycleStatus('2027-01-17', {
      startDateISO: '2027-01-04',
      weekOverride: null,
    });
    expect(jan4Start.phase).toBe('active');
    expect(jan4Start.week).toBe(2);
    expect(jan4Start.dayNumber).toBe(14);
    expect(jan4Start.endDateISO).toBe('2027-01-17');

    const pinnedWeek2 = resolveDietCycleStatus('2026-12-24', {
      startDateISO: '2026-12-28',
      weekOverride: 2,
    });
    expect(pinnedWeek2.phase).toBe('override');
    expect(pinnedWeek2.week).toBe(2);
    expect(pinnedWeek2.plan.id).toBe('carb_cycle_low_big_1');
  });
});

describe('custom meal', () => {
  const custom = { name: '김치찌개 정식', kcal: 750, proteinG: 30, fatG: 25, carbG: 95 };

  it('replaces the whole meal in the day total and keeps picks for later', () => {
    const m3 = plan.meals[2]!;
    const state = { done: true, picks: { protein: 'protein_shake' }, custom };
    expect(mealTotal(m3, state)).toEqual({ kcal: 750, proteinG: 30, fatG: 25, carbG: 95 });
    // Without the custom meal the swap still applies.
    expect(mealTotal(m3, { done: true, picks: { protein: 'protein_shake' } }).kcal).toBe(570);

    const summary = summarizeDietDay('2026-12-12', {
      dateISO: '2026-12-12',
      planId: plan.id,
      meals: { m1: { done: true, picks: {} }, m3: state },
    });
    // m1 565kcal P40.6 + custom 750kcal P30
    expect(summary.eaten).toEqual({ kcal: 1315, proteinG: 71, fatG: 37, carbG: 165 });
    // Plan was 2113kcal with m3 at 560kcal; the custom meal adds 190kcal.
    expect(summary.planned.kcal).toBe(2303);
  });

  it('accepts zero and decimals, trims the name', () => {
    const result = validateCustomMeal({
      name: '  제로콜라 ',
      kcal: '0',
      carbG: '0',
      proteinG: '0.25',
      fatG: '1,5',
    });
    expect(result).toEqual({
      ok: true,
      value: { name: '제로콜라', kcal: 0, carbG: 0, proteinG: 0.3, fatG: 1.5 },
    });
  });

  it('rejects empty, negative, non-numeric and too large values', () => {
    const result = validateCustomMeal({
      name: '   ',
      kcal: '',
      carbG: '-1',
      proteinG: 'abc',
      fatG: '9999',
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toEqual({
      name: '음식 이름을 입력해 주세요',
      kcal: '값을 입력해 주세요',
      carbG: '0 이상으로 입력해 주세요',
      proteinG: '숫자만 입력해 주세요',
      fatG: '500 이하로 입력해 주세요',
    });
    const tooLong = { name: 'a'.repeat(31), kcal: '1', carbG: '1', proteinG: '1', fatG: '1' };
    expect(validateCustomMeal(tooLong).ok).toBe(false);
  });
});
