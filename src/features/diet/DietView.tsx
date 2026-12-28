import { CalendarDays, Check, PencilLine, Settings } from 'lucide-react';
import { useState } from 'react';
import { BottomSheet, SegmentedTabs, showToast } from '../../components/ui';
import {
  CARB_CYCLE_GUIDES,
  CARB_LEVEL_LABELS,
  diffFoods,
  getCarbCyclePlanForWeekDay,
  getSwapOptions,
  mealTotal,
  resolveDietCycleStatus,
  resolveLineFood,
  roundMacros,
  summarizeDietDay,
  summarizeDietPlan,
  type CarbCycleWeek,
  type CarbLevel,
  type FoodItem,
  type Macros,
  type Meal,
  type MealLine,
  type SwapGroupId,
} from '../../domain/diet';
import { DAY_ORDER, ROUTINE_DAYS } from '../../domain/routine-model-a';
import type { DayKey } from '../../domain/types';
import { useIsDesktop } from '../../hooks/useIsDesktop';
import { useSoundHaptics } from '../../hooks/useSoundHaptics';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';
import { CustomMealSheet } from './CustomMealSheet';
import { DietCycleSheet } from './DietCycleSheet';

export interface DietViewProps {
  onOpenSettings: () => void;
}

interface SwapTarget {
  meal: Meal;
  line: MealLine;
  current: FoodItem;
}

interface PreviewDay {
  week: CarbCycleWeek;
  dayKey: DayKey;
}

const WEEK_TAB_OPTIONS: readonly { value: '1' | '2'; label: string }[] = [
  { value: '1', label: '1주차' },
  { value: '2', label: '2주차' },
];

const CARB_BADGE_STYLE: Record<CarbLevel, string> = {
  high: 'bg-[#E8F3FF] text-[#1B64DA]',
  medium: 'bg-[#FFF5E6] text-[#B45309]',
  low: 'bg-[#F2F4F6] text-[#4E5968]',
};

function formatSigned(value: number, unit: string): string {
  if (value === 0) return `0${unit}`;
  return `${value > 0 ? '+' : ''}${value}${unit}`;
}

function formatDiff(diff: Macros): string {
  const parts = [`단백질 ${formatSigned(diff.proteinG, 'g')}`];
  if (diff.carbG !== 0) parts.push(`탄수 ${formatSigned(diff.carbG, 'g')}`);
  if (diff.fatG !== 0) parts.push(`지방 ${formatSigned(diff.fatG, 'g')}`);
  parts.push(formatSigned(diff.kcal, 'kcal'));
  return parts.join(', ');
}

function formatKoreanMonthDay(dateISO: string): string {
  const [, month, day] = dateISO.split('-');
  return `${Number(month)}월 ${Number(day)}일`;
}

function getSwapDescription(swapGroup: SwapGroupId | undefined): string {
  if (swapGroup === 'fat_15') {
    return '지방은 견과류, 계란으로 채우고 부족하면 올리브오일을 써도 좋아요';
  }
  if (swapGroup === 'meal4_carb') {
    return '탄수화물 급원을 바꿀 수 있어요';
  }
  return '단백질 급원은 편한 음식으로 바꿔도 돼요';
}

function MacroBar({
  label,
  value,
  target,
  unit,
}: {
  label: string;
  value: number;
  target: number;
  unit: string;
}) {
  const pct = target > 0 ? Math.min(100, (value / target) * 100) : 0;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-semibold text-[#4E5968]">{label}</span>
        <span className="whitespace-nowrap text-[13px] font-bold text-[#191F28] tabular-nums">
          {value} / {target}
          {unit}
        </span>
      </div>
      <div
        aria-hidden="true"
        className="h-2 w-full overflow-hidden rounded-full bg-[#F2F4F6]"
      >
        <div
          style={{ width: `${pct}%` }}
          className="h-full rounded-full bg-[#8B95A1]"
        />
      </div>
    </div>
  );
}

export function DietView({ onOpenSettings }: DietViewProps) {
  const dietLogs = useWorkoutStore((s) => s.dietLogs);
  const dietCycle = useWorkoutStore((s) => s.dietCycle);
  const toggleMealDone = useWorkoutStore((s) => s.toggleMealDone);
  const swapMealFood = useWorkoutStore((s) => s.swapMealFood);
  const setCustomMeal = useWorkoutStore((s) => s.setCustomMeal);
  const clearCustomMeal = useWorkoutStore((s) => s.clearCustomMeal);
  const setDietCycleStartDate = useWorkoutStore((s) => s.setDietCycleStartDate);
  const setDietCycleWeekOverride = useWorkoutStore(
    (s) => s.setDietCycleWeekOverride,
  );
  const isDesktop = useIsDesktop();
  const { triggerTapHaptic } = useSoundHaptics();
  const [swapTarget, setSwapTarget] = useState<SwapTarget | null>(null);
  const [customTarget, setCustomTarget] = useState<Meal | null>(null);
  const [isCycleSheetOpen, setIsCycleSheetOpen] = useState(false);
  const [preview, setPreview] = useState<PreviewDay | null>(null);

  const todayISO = getLocalTodayIso();
  const cycleStatus = resolveDietCycleStatus(todayISO, dietCycle);
  const todayLog = dietLogs.find((item) => item.dateISO === todayISO);

  const isPreviewing = preview !== null;
  const displayedWeek: CarbCycleWeek = preview?.week ?? cycleStatus.week ?? 1;
  const displayedDayKey: DayKey | null = preview
    ? preview.dayKey
    : cycleStatus.week !== null
      ? cycleStatus.dayKey
      : null;

  const summary = preview
    ? summarizeDietPlan(getCarbCyclePlanForWeekDay(preview.week, preview.dayKey))
    : summarizeDietDay(todayISO, todayLog, dietCycle);

  const { plan, eaten, planned } = summary;
  const activeLog = isPreviewing ? undefined : todayLog;
  const hasCustomMeal = plan.meals.some((meal) => activeLog?.meals[meal.id]?.custom);

  const displayedMacros = isPreviewing ? planned : eaten;
  const proteinPct = Math.min(
    100,
    (displayedMacros.proteinG / plan.targets.proteinG) * 100,
  );
  const proteinLeft = Math.max(0, plan.targets.proteinG - eaten.proteinG);

  const handleSelectStripWeek = (nextWeekValue: '1' | '2') => {
    triggerTapHaptic();
    const nextWeek: CarbCycleWeek = nextWeekValue === '1' ? 1 : 2;
    const targetDayKey = preview?.dayKey ?? cycleStatus.dayKey;
    if (cycleStatus.week === nextWeek && targetDayKey === cycleStatus.dayKey) {
      setPreview(null);
      return;
    }
    setPreview({ week: nextWeek, dayKey: targetDayKey });
  };

  const handleSelectStripDay = (dayKey: DayKey) => {
    triggerTapHaptic();
    if (cycleStatus.week === displayedWeek && dayKey === cycleStatus.dayKey) {
      setPreview(null);
      return;
    }
    setPreview({ week: displayedWeek, dayKey });
  };

  let cycleBadgeText = '';
  let cycleSubtitle = '';
  if (cycleStatus.phase === 'legacy') {
    cycleBadgeText = `${formatKoreanMonthDay(cycleStatus.startDateISO)} 시작`;
    cycleSubtitle = `${cycleStatus.daysUntilStart}일 뒤 2주 탄수 사이클링이 시작돼요. 아래 요일을 눌러 미리 볼 수 있어요.`;
  } else if (cycleStatus.phase === 'active') {
    cycleBadgeText = `${cycleStatus.week}주차 ${cycleStatus.dayNumber}일차`;
    cycleSubtitle =
      cycleStatus.week === 1
        ? `1주차 고탄수 2회 (월, 수) 진행 중 (${cycleStatus.startDateISO} ~ ${cycleStatus.endDateISO})`
        : `2주차 고탄수 1회 축소 진행 중 (${cycleStatus.startDateISO} ~ ${cycleStatus.endDateISO})`;
  } else if (cycleStatus.phase === 'override') {
    cycleBadgeText = `${cycleStatus.week}주차 고정`;
    cycleSubtitle =
      cycleStatus.week === 1
        ? '1주차(고탄수 2회) 식단을 직접 적용 중이에요.'
        : '2주차(고탄수 1회 축소) 식단을 직접 적용 중이에요.';
  } else {
    cycleBadgeText = `${cycleStatus.week}주차 반복`;
    cycleSubtitle = '2주 기간이 끝나 사이클을 반복 중이에요. 새 시작일로 바꿀 수 있어요.';
  }

  return (
    <main className="mx-auto w-full max-w-md space-y-4 px-4 pt-[calc(0.75rem+env(safe-area-inset-top,0px))] pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))] lg:max-w-6xl lg:space-y-6 lg:px-8 lg:py-8">
      <header className="flex items-center justify-between gap-2">
        <h1 className="text-[22px] font-bold tracking-tight text-[#191F28] lg:text-[26px]">
          식단
        </h1>
        {!isDesktop ? (
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="설정 열기"
            className="inline-flex min-h-12 min-w-12 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-[#4E5968] shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-[#E5E8EB]/60 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            <Settings className="h-5 w-5" aria-hidden="true" />
          </button>
        ) : null}
      </header>

      <div className="space-y-4 lg:grid lg:grid-cols-12 lg:items-start lg:gap-6 lg:space-y-0">
        <div className="space-y-4 lg:col-span-5">

      <section
        aria-label="2주 탄수 사이클링 일정"
        className="rounded-[24px] bg-white p-5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-3.5"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[16px] font-bold text-[#191F28]">
                2주 탄수 사이클링
              </h2>
              <span className="inline-flex items-center whitespace-nowrap rounded-full bg-[#E8F3FF] px-2.5 py-0.5 text-[12px] font-bold text-[#1B64DA] tabular-nums">
                {cycleBadgeText}
              </span>
            </div>
            <p className="text-[12px] leading-relaxed text-[#6B7684] tabular-nums">
              {cycleSubtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              triggerTapHaptic();
              setIsCycleSheetOpen(true);
            }}
            className="inline-flex min-h-12 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-[12px] bg-[#F2F4F6] px-3 text-[13px] font-semibold text-[#4E5968] hover:bg-[#E5E8EB] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            <CalendarDays className="h-4 w-4 shrink-0" aria-hidden="true" />
            일정 설정
          </button>
        </div>

        <SegmentedTabs
          ariaLabel="탄수 사이클링 주차 선택"
          options={WEEK_TAB_OPTIONS}
          value={String(displayedWeek) as '1' | '2'}
          onChange={handleSelectStripWeek}
        />

        <div className="grid grid-cols-7 gap-1">
          {DAY_ORDER.map((dayKey) => {
            const dayDef = ROUTINE_DAYS[dayKey];
            const dayPlan = getCarbCyclePlanForWeekDay(displayedWeek, dayKey);
            const level = dayPlan.carbLevel ?? 'medium';
            const shortRice = dayPlan.carbTiming?.shortRiceLabel ?? '';
            const isSelected = displayedDayKey === dayKey;
            const isTodayCell =
              cycleStatus.week === displayedWeek && cycleStatus.dayKey === dayKey;

            return (
              <button
                key={dayKey}
                type="button"
                aria-pressed={isSelected}
                aria-label={`${displayedWeek}주차 ${dayDef.fullLabel} ${CARB_LEVEL_LABELS[level].full} ${dayPlan.carbTiming?.riceLabel ?? ''}${isTodayCell ? ' 오늘' : ''}`}
                onClick={() => handleSelectStripDay(dayKey)}
                className={`flex min-h-[70px] min-w-0 cursor-pointer flex-col items-center justify-between rounded-[14px] px-0.5 py-2 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                  isSelected
                    ? 'bg-[#F8FBFF] ring-2 ring-[#3182F6]'
                    : 'bg-[#F9FAFB] hover:bg-[#F2F4F6]'
                }`}
              >
                <span
                  className={`whitespace-nowrap text-[12px] font-semibold ${
                    isSelected || isTodayCell ? 'text-[#1B64DA]' : 'text-[#4E5968]'
                  }`}
                >
                  {dayDef.shortLabel}
                </span>
                <span
                  className={`inline-flex items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-bold ${CARB_BADGE_STYLE[level]}`}
                >
                  {CARB_LEVEL_LABELS[level].short}
                </span>
                <span className="whitespace-nowrap text-[10px] font-semibold text-[#6B7684] tabular-nums">
                  {shortRice}
                </span>
              </button>
            );
          })}
        </div>

        {isPreviewing ? (
          <div className="flex items-center justify-between gap-2 rounded-[14px] bg-[#F2F4F6] px-3.5 py-2">
            <span className="text-[13px] font-semibold text-[#4E5968]">
              {preview.week}주차 {ROUTINE_DAYS[preview.dayKey].fullLabel} 미리보기
            </span>
            <button
              type="button"
              onClick={() => {
                triggerTapHaptic();
                setPreview(null);
              }}
              className="inline-flex min-h-12 cursor-pointer items-center whitespace-nowrap rounded-[10px] px-2.5 text-[13px] font-bold text-[#1B64DA] hover:bg-white active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              오늘로 돌아가기
            </button>
          </div>
        ) : null}
      </section>

      <section
        aria-label={isPreviewing ? '선택한 날 식단 목표' : '오늘 먹은 양'}
        className="rounded-[24px] bg-white p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-5"
      >
        {plan.carbLevel && plan.carbTiming ? (
          <div className="space-y-2.5 border-b border-[#F2F4F6] pb-4">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-1 text-[12px] font-bold ${CARB_BADGE_STYLE[plan.carbLevel]}`}
              >
                {CARB_LEVEL_LABELS[plan.carbLevel].full}
              </span>
              <span className="text-[15px] font-bold text-[#191F28] tabular-nums">
                {plan.carbTiming.riceLabel} ({plan.carbTiming.riceGrams.toLocaleString()}g)
              </span>
            </div>
            <div className="rounded-[14px] bg-[#F9FAFB] px-3.5 py-2.5 text-[13px] leading-relaxed text-[#4E5968] tabular-nums space-y-0.5">
              <p>
                <span className="font-bold text-[#191F28]">운동 후 50~60%</span>{' '}
                {plan.carbTiming.postWorkoutMinG}~{plan.carbTiming.postWorkoutMaxG}g 한 끼 섭취
              </p>
              <p>
                <span className="font-bold text-[#191F28]">나머지 40~50%</span>{' '}
                {plan.carbTiming.restOfDayMinG}~{plan.carbTiming.restOfDayMaxG}g 하루 분할 섭취
              </p>
            </div>
          </div>
        ) : null}

        <div className="space-y-2">
          <div className="flex items-end justify-between gap-2">
            <p className="text-[14px] font-semibold text-[#4E5968]">단백질</p>
            <p className="text-[13px] font-semibold text-[#6B7684] tabular-nums">
              {isPreviewing
                ? `총 ${plan.meals.length}끼 계획`
                : `${summary.doneMealCount}/${plan.meals.length}끼 먹음`}
            </p>
          </div>
          <p className="text-[32px] font-bold leading-none tracking-tight text-[#191F28] tabular-nums">
            {displayedMacros.proteinG}g
            <span className="ml-1 text-[17px] font-semibold text-[#6B7684]">
              / {plan.targets.proteinG}g
            </span>
          </p>
          <div
            role="progressbar"
            aria-label="단백질"
            aria-valuemin={0}
            aria-valuemax={plan.targets.proteinG}
            aria-valuenow={displayedMacros.proteinG}
            className="h-3 w-full overflow-hidden rounded-full bg-[#E8F3FF]"
          >
            <div
              style={{ width: `${proteinPct}%` }}
              className="h-full rounded-full bg-[#1B64DA]"
            />
          </div>
          <p className="text-[13px] font-medium text-[#4E5968] tabular-nums">
            {isPreviewing
              ? `목표 탄수 ${plan.targets.carbG}g, 지방 ${plan.targets.fatG}g`
              : proteinLeft > 0
                ? `${proteinLeft}g 남았어요`
                : '오늘 단백질 목표를 채웠어요'}
          </p>
        </div>

        <div className="space-y-3 border-t border-[#F2F4F6] pt-4">
          <MacroBar
            label="칼로리"
            value={displayedMacros.kcal}
            target={plan.targets.kcal}
            unit="kcal"
          />
          <MacroBar
            label="탄수화물"
            value={displayedMacros.carbG}
            target={plan.targets.carbG}
            unit="g"
          />
          <MacroBar
            label="지방"
            value={displayedMacros.fatG}
            target={plan.targets.fatG}
            unit="g"
          />
        </div>

        <p className="text-[12px] leading-relaxed text-[#6B7684] tabular-nums">
          {hasCustomMeal ? '직접 입력한 끼니까지 합쳐' : `${plan.name} 기준으로`} 다 먹으면{' '}
          {planned.kcal}kcal, 단백질 {planned.proteinG}g, 탄수화물 {planned.carbG}g,
          지방 {planned.fatG}g이에요. 영양 성분은 추정치예요.
        </p>
      </section>

        </div>

        <div className="space-y-4 lg:col-span-7">
      {plan.meals.map((meal) => {
        const state = activeLog?.meals[meal.id];
        const picks = state?.picks ?? {};
        const isDone = state?.done ?? false;
        const custom = state?.custom;
        const total = roundMacros(mealTotal(meal, state));
        return (
          <section
            key={meal.id}
            aria-label={meal.title}
            className="rounded-[20px] bg-white p-5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <h2 className="text-[17px] font-bold text-[#191F28]">{meal.title}</h2>
                {meal.note ? (
                  <span className="whitespace-nowrap rounded-full bg-[#F2F4F6] px-2.5 py-0.5 text-[12px] font-semibold text-[#4E5968]">
                    {meal.note}
                  </span>
                ) : null}
              </div>
              <span className="whitespace-nowrap text-[13px] font-semibold text-[#6B7684] tabular-nums">
                단백질 {total.proteinG}g, {total.kcal}kcal
              </span>
            </div>

            {custom ? (
              <div className="flex min-h-12 items-start justify-between gap-3 rounded-[16px] bg-[#F9FAFB] px-4 py-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="break-all text-[15px] font-semibold text-[#191F28]">
                      {custom.name}
                    </span>
                    <span className="whitespace-nowrap rounded-full bg-[#E8F3FF] px-2 py-0.5 text-[12px] font-semibold text-[#1B64DA]">
                      직접 입력
                    </span>
                  </div>
                  <p className="text-[13px] font-medium text-[#4E5968] tabular-nums">
                    탄수 {total.carbG}g, 단백질 {total.proteinG}g, 지방 {total.fatG}g
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={`${meal.title} 직접 입력 수정`}
                  onClick={() => {
                    triggerTapHaptic();
                    setCustomTarget(meal);
                  }}
                  className="inline-flex min-h-12 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-[12px] px-3 text-[14px] font-semibold text-[#1B64DA] hover:bg-[#F2F4F6] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                >
                  수정
                </button>
              </div>
            ) : (
              <ul className="divide-y divide-[#F2F4F6]">
                {meal.lines.map((line) => {
                  const food = resolveLineFood(line, picks);
                  const swappable = !isPreviewing && getSwapOptions(line).length > 1;
                  return (
                    <li
                      key={line.id}
                      className="flex min-h-12 items-center justify-between gap-3 py-1.5"
                    >
                      <span className="text-[15px] font-medium text-[#191F28]">
                        {food.name} {food.amount}
                      </span>
                      {swappable ? (
                        <button
                          type="button"
                          aria-label={`${meal.title} ${food.name} 바꾸기`}
                          onClick={() => {
                            triggerTapHaptic();
                            setSwapTarget({ meal, line, current: food });
                          }}
                          className="inline-flex min-h-12 cursor-pointer items-center whitespace-nowrap rounded-[12px] px-3 text-[14px] font-semibold text-[#1B64DA] hover:bg-[#F2F4F6] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                        >
                          바꾸기
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}

            {!isPreviewing ? (
              <>
                {custom ? (
                  <button
                    type="button"
                    aria-label={`${meal.title} 원래 식단으로`}
                    onClick={() => {
                      triggerTapHaptic();
                      clearCustomMeal(todayISO, meal.id);
                    }}
                    className="flex min-h-12 w-full cursor-pointer items-center justify-center rounded-[14px] bg-[#F2F4F6] px-4 text-[15px] font-semibold text-[#4E5968] hover:bg-[#E5E8EB] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                  >
                    원래 식단으로
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label={`${meal.title} 다른 음식 직접 입력`}
                    onClick={() => {
                      triggerTapHaptic();
                      setCustomTarget(meal);
                    }}
                    className="flex min-h-12 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[14px] bg-[#F2F4F6] px-4 text-[15px] font-semibold text-[#4E5968] hover:bg-[#E5E8EB] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                  >
                    <PencilLine className="h-4 w-4" aria-hidden="true" />
                    다른 음식 직접 입력
                  </button>
                )}

                <button
                  type="button"
                  aria-pressed={isDone}
                  aria-label={`${meal.title} 먹음`}
                  onClick={() => {
                    triggerTapHaptic();
                    toggleMealDone(todayISO, meal.id);
                  }}
                  className={`flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-[16px] px-4 text-[16px] font-bold active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                    isDone
                      ? 'bg-[#E8FAF0] text-[#027A48]'
                      : 'bg-[#1B64DA] text-white hover:bg-[#1552B8]'
                  }`}
                >
                  {isDone ? (
                    <>
                      <Check className="h-5 w-5" aria-hidden="true" />
                      먹었어요
                    </>
                  ) : (
                    '먹음'
                  )}
                </button>
              </>
            ) : null}
          </section>
        );
      })}

      <section
        aria-label="식단 가이드"
        className="rounded-[20px] bg-white p-5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-3"
      >
        <h2 className="text-[16px] font-bold text-[#191F28]">식단 가이드</h2>
        <ul className="divide-y divide-[#F2F4F6]">
          {CARB_CYCLE_GUIDES.map((guide) => (
            <li key={guide.id} className="space-y-1 py-2.5 first:pt-0 last:pb-0">
              <p className="text-[14px] font-bold text-[#191F28]">{guide.title}</p>
              <p className="text-[13px] leading-relaxed text-[#4E5968]">
                {guide.detail}
              </p>
            </li>
          ))}
        </ul>
      </section>
        </div>
      </div>

      <BottomSheet
        open={swapTarget !== null}
        onClose={() => setSwapTarget(null)}
        title={swapTarget ? `${swapTarget.meal.title} ${swapTarget.current.name} 바꾸기` : '바꾸기'}
        description={getSwapDescription(swapTarget?.line.swapGroup)}
      >
        {swapTarget ? (
          <div className="space-y-2">
            {getSwapOptions(swapTarget.line).map((option) => {
              const isCurrent = option.id === swapTarget.current.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={isCurrent}
                  onClick={() => {
                    triggerTapHaptic();
                    swapMealFood(
                      todayISO,
                      swapTarget.meal.id,
                      swapTarget.line.id,
                      option.id,
                    );
                    setSwapTarget(null);
                  }}
                  className={`flex min-h-[60px] w-full cursor-pointer items-center justify-between gap-3 rounded-[16px] px-4 py-3 text-left active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                    isCurrent
                      ? 'bg-[#E8F3FF] ring-2 ring-[#3182F6]'
                      : 'bg-[#F2F4F6] hover:bg-[#E5E8EB]'
                  }`}
                >
                  <span className="text-[15px] font-bold text-[#191F28]">
                    {option.name} {option.amount}
                  </span>
                  <span className="text-right text-[12px] font-semibold text-[#4E5968] tabular-nums">
                    {isCurrent
                      ? '지금 식단'
                      : formatDiff(diffFoods(swapTarget.current, option))}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}
      </BottomSheet>

      {customTarget ? (
        <CustomMealSheet
          key={customTarget.id}
          open
          mealTitle={customTarget.title}
          initial={todayLog?.meals[customTarget.id]?.custom}
          onClose={() => setCustomTarget(null)}
          onSubmit={(input) => setCustomMeal(todayISO, customTarget.id, input)}
        />
      ) : null}

      <DietCycleSheet
        open={isCycleSheetOpen}
        todayISO={todayISO}
        dietCycle={dietCycle}
        onClose={() => setIsCycleSheetOpen(false)}
        onSelectStartDate={(startDateISO) => {
          setDietCycleStartDate(startDateISO);
          setPreview(null);
          showToast(`시작일을 ${formatKoreanMonthDay(startDateISO)}로 바꿨어요`);
        }}
        onSelectWeekOverride={(week) => {
          setDietCycleWeekOverride(week);
          setPreview(null);
          showToast(
            week === null
              ? '시작일 기준 자동 전환으로 바꿨어요'
              : `${week}주차 식단으로 바꿨어요`,
          );
        }}
      />
    </main>
  );
}
