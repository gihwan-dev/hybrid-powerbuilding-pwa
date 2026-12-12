import { Check, Settings } from 'lucide-react';
import { useState } from 'react';
import { BottomSheet } from '../../components/ui';
import {
  diffFoods,
  getSwapOptions,
  resolveLineFood,
  roundMacros,
  sumMeal,
  summarizeDietDay,
  type FoodItem,
  type Macros,
  type Meal,
  type MealLine,
} from '../../domain/diet';
import { useSoundHaptics } from '../../hooks/useSoundHaptics';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';

export interface DietViewProps {
  onOpenSettings: () => void;
}

interface SwapTarget {
  meal: Meal;
  line: MealLine;
  current: FoodItem;
}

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
  const toggleMealDone = useWorkoutStore((s) => s.toggleMealDone);
  const swapMealFood = useWorkoutStore((s) => s.swapMealFood);
  const { triggerTapHaptic } = useSoundHaptics();
  const [swapTarget, setSwapTarget] = useState<SwapTarget | null>(null);

  const todayISO = getLocalTodayIso();
  const log = dietLogs.find((item) => item.dateISO === todayISO);
  const summary = summarizeDietDay(todayISO, log);
  const { plan, eaten, planned } = summary;

  const proteinPct = Math.min(100, (eaten.proteinG / plan.targets.proteinG) * 100);
  const proteinLeft = Math.max(0, plan.targets.proteinG - eaten.proteinG);

  return (
    <main className="mx-auto w-full max-w-md space-y-4 px-4 pt-[calc(0.75rem+env(safe-area-inset-top,0px))] pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))]">
      <header className="flex items-center justify-between gap-2">
        <h1 className="text-[22px] font-bold tracking-tight text-[#191F28]">
          식단
        </h1>
        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="설정 열기"
          className="inline-flex min-h-12 min-w-12 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-[#4E5968] shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-[#E5E8EB]/60 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
        >
          <Settings className="h-5 w-5" aria-hidden="true" />
        </button>
      </header>

      <section
        aria-label="오늘 먹은 양"
        className="rounded-[24px] bg-white p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-5"
      >
        <div className="space-y-2">
          <div className="flex items-end justify-between gap-2">
            <p className="text-[14px] font-semibold text-[#4E5968]">단백질</p>
            <p className="text-[13px] font-semibold text-[#6B7684] tabular-nums">
              {summary.doneMealCount}/{plan.meals.length}끼 먹음
            </p>
          </div>
          <p className="text-[32px] font-bold leading-none tracking-tight text-[#191F28] tabular-nums">
            {eaten.proteinG}g
            <span className="ml-1 text-[17px] font-semibold text-[#6B7684]">
              / {plan.targets.proteinG}g
            </span>
          </p>
          <div
            role="progressbar"
            aria-label="단백질"
            aria-valuemin={0}
            aria-valuemax={plan.targets.proteinG}
            aria-valuenow={eaten.proteinG}
            className="h-3 w-full overflow-hidden rounded-full bg-[#E8F3FF]"
          >
            <div
              style={{ width: `${proteinPct}%` }}
              className="h-full rounded-full bg-[#1B64DA]"
            />
          </div>
          <p className="text-[13px] font-medium text-[#4E5968] tabular-nums">
            {proteinLeft > 0
              ? `${proteinLeft}g 남았어요`
              : '오늘 단백질 목표를 채웠어요'}
          </p>
        </div>

        <div className="space-y-3 border-t border-[#F2F4F6] pt-4">
          <MacroBar label="칼로리" value={eaten.kcal} target={plan.targets.kcal} unit="kcal" />
          <MacroBar label="탄수화물" value={eaten.carbG} target={plan.targets.carbG} unit="g" />
          <MacroBar label="지방" value={eaten.fatG} target={plan.targets.fatG} unit="g" />
        </div>

        <p className="text-[12px] leading-relaxed text-[#6B7684] tabular-nums">
          {plan.name}을 다 먹으면 {planned.kcal}kcal, 단백질 {planned.proteinG}g,
          탄수화물 {planned.carbG}g이에요. 영양 성분은 추정치예요.
        </p>
      </section>

      {plan.meals.map((meal) => {
        const state = log?.meals[meal.id];
        const picks = state?.picks ?? {};
        const isDone = state?.done ?? false;
        const total = roundMacros(sumMeal(meal, picks));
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

            <ul className="divide-y divide-[#F2F4F6]">
              {meal.lines.map((line) => {
                const food = resolveLineFood(line, picks);
                const swappable = getSwapOptions(line).length > 1;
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
          </section>
        );
      })}

      <BottomSheet
        open={swapTarget !== null}
        onClose={() => setSwapTarget(null)}
        title={swapTarget ? `${swapTarget.meal.title} ${swapTarget.current.name} 바꾸기` : '바꾸기'}
        description="트레이너 말로는 단백질 급원은 아무거나 바꿔도 돼요"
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
    </main>
  );
}
