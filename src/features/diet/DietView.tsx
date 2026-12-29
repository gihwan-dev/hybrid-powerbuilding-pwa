import type { MealSlot } from '@liftlog/sync-protocol';
import {
  CheckCircle2,
  Clock,
  Loader2,
  Plus,
  Settings,
  Sparkles,
  UtensilsCrossed,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  AnimatedTabs,
  FullHeightPage,
  OverlayScrollArea,
  triggerHapticLight,
  triggerHapticSuccess,
} from '../../components/ui';
import { addIsoDays } from '../../domain/fatigue-engine';
import { useIsDesktop } from '../../hooks/useIsDesktop';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';
import { A2UISurfaceSlot } from '../a2ui';
import {
  cancelAiGenerationTask,
  persistV3EntityToLocalHub,
  requestGenerateTodayPlans,
  sendCoachChatMessage,
  useAiGenerationStore,
  useElapsedSeconds,
} from '../coach/chat-service';
import { MealAdjustSheet } from './MealAdjustSheet';
import {
  MEAL_SLOT_STATUS_LABELS,
  findActiveMealSlotId,
  formatSlotItemsSummary,
  sortMealSlots,
  sumSlotItems,
  summarizeMealTimeline,
  toggleMealSlotCompleted,
} from './meal-timeline-utils';

export interface DietViewProps {
  onOpenSettings: () => void;
  onNavigateCoach?: () => void;
}

type DayOffset = 'yesterday' | 'today' | 'tomorrow';

function getStatusBadgeClass(status: MealSlot['status']): string {
  switch (status) {
    case 'completed':
      return 'bg-[#E8F8F0] text-[#03B26C]';
    case 'skipped':
      return 'bg-[#F2F4F6] text-[#6B7684]';
    case 'adjusted':
      return 'bg-[#FFF4E5] text-[#D97706]';
    default:
      return 'bg-[#E8F3FF] text-[#0064FF]';
  }
}

export function DietView({
  onOpenSettings,
  onNavigateCoach,
}: DietViewProps) {
  const dailyMealTimelines = useWorkoutStore((s) => s.dailyMealTimelines);
  const dietProfile = useWorkoutStore((s) => s.dietProfile);
  const upsertDailyMealTimeline = useWorkoutStore(
    (s) => s.upsertDailyMealTimeline,
  );
  const isDesktop = useIsDesktop();
  const mealTask = useAiGenerationStore((s) => s.meal);
  const isGeneratingMeal = Boolean(mealTask?.active);
  const mealElapsed = useElapsedSeconds(
    isGeneratingMeal && mealTask ? mealTask.startedAtMs : null,
  );

  const todayISO = getLocalTodayIso();
  const [dayOffset, setDayOffset] = useState<DayOffset>('today');
  const [adjustTarget, setAdjustTarget] = useState<{
    open: boolean;
    slot: MealSlot | null;
    defaultTab: 'ai' | 'manual';
  }>({ open: false, slot: null, defaultTab: 'ai' });

  const selectedDateISO = useMemo(() => {
    if (dayOffset === 'yesterday') return addIsoDays(todayISO, -1);
    if (dayOffset === 'tomorrow') return addIsoDays(todayISO, 1);
    return todayISO;
  }, [dayOffset, todayISO]);

  const timeline = dailyMealTimelines[selectedDateISO];
  const sortedSlots = useMemo(
    () => (timeline ? sortMealSlots(timeline.slots) : []),
    [timeline],
  );
  const summary = useMemo(
    () => (timeline ? summarizeMealTimeline(timeline) : null),
    [timeline],
  );
  const activeSlotId = useMemo(
    () => (timeline ? findActiveMealSlotId(timeline.slots) : null),
    [timeline],
  );

  const handleToggleDone = (slot: MealSlot) => {
    if (!timeline) return;
    const next = toggleMealSlotCompleted(timeline, slot.slotId);
    const saved = upsertDailyMealTimeline(next);
    if (saved) {
      persistV3EntityToLocalHub(
        'daily_meal_timeline',
        saved.dateISO,
        saved,
        saved.updatedAt,
      );
      triggerHapticSuccess();
      const nowDone = slot.status !== 'completed';
      toast.success(
        nowDone
          ? `${slot.timeHHMM} ${slot.label} 먹었어요 기록 완료`
          : `${slot.timeHHMM} ${slot.label} 완료를 취소했어요`,
      );
    }
  };

  const handleAiRedesign = async () => {
    triggerHapticLight();
    const res = await requestGenerateTodayPlans('meal', selectedDateISO);
    if (res.ok && res.mode === 'chat_fallback' && !isDesktop) {
      onNavigateCoach?.();
    }
  };

  const targetCal = timeline?.targetCalories ?? dietProfile?.dailyCalories ?? 0;
  const targetCarbs = timeline?.targetCarbsG ?? dietProfile?.carbsG ?? 0;
  const targetProtein = timeline?.targetProteinG ?? dietProfile?.proteinG ?? 0;
  const targetFat = timeline?.targetFatG ?? dietProfile?.fatG ?? 0;

  return (
    <>
      <FullHeightPage
        header={
          <div className="space-y-3 @[640px]:flex @[640px]:items-center @[640px]:justify-between @[640px]:gap-4 @[640px]:space-y-0">
            <header className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <UtensilsCrossed
                  className="h-5 w-5 shrink-0 text-[#0064FF]"
                  aria-hidden="true"
                />
                <h1 className="text-[22px] font-bold tracking-tight text-[#191F28] lg:text-[26px]">
                  오늘 식단 시간표
                </h1>
              </div>

              {!isDesktop ? (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  aria-label="설정 열기"
                  className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-[#4E5968] shadow-[0_1px_2px_rgba(25,31,40,0.05)] hover:bg-[#E5E8EB]/60"
                >
                  <Settings className="h-5 w-5" aria-hidden="true" />
                </button>
              ) : null}
            </header>

            <div className="@[640px]:w-72 @[640px]:shrink-0">
              <AnimatedTabs
                ariaLabel="식단 날짜 선택"
                layoutGroupId="diet-day-tabs"
                value={dayOffset}
                onChange={setDayOffset}
                items={[
                  { value: 'yesterday', label: '어제' },
                  { value: 'today', label: '오늘' },
                  { value: 'tomorrow', label: '내일' },
                ]}
              />
            </div>
          </div>
        }
      >

      <OverlayScrollArea
        orientation="vertical"
        className="lg:min-h-0 lg:flex-1"
        contentClassName="flex flex-col gap-4 lg:min-h-full @[640px]:h-full"
      >
        <div className="space-y-4 @[640px]:grid @[640px]:min-h-0 @[640px]:flex-1 @[640px]:grid-cols-12 @[640px]:gap-5 @[640px]:space-y-0">
          <OverlayScrollArea
            orientation="vertical"
            className="@[640px]:col-span-5 @[640px]:h-full @[640px]:min-h-0"
            contentClassName="flex flex-col gap-4 @[640px]:min-h-full"
          >
            <A2UISurfaceSlot
              surfaceId="meal_timeline_top"
              dateISO={selectedDateISO}
              onSendChatIntent={(text) => {
                void sendCoachChatMessage({ text, dateISO: selectedDateISO });
                if (!isDesktop) onNavigateCoach?.();
              }}
            />

            <section
              aria-label="남은 열량과 탄단지 요약"
              className="shrink-0 space-y-3 rounded-[20px] bg-white p-5 shadow-[0_2px_10px_rgba(25,31,40,0.04)]"
            >
            <div className="flex items-baseline justify-between gap-2">
              <span className="whitespace-nowrap text-[13px] font-semibold text-[#6B7684]">
                남은 열량
              </span>
              <span className="whitespace-nowrap text-[24px] font-bold tracking-tight text-[#191F28] tabular-nums">
                {summary
                  ? `${summary.remaining.calories.toLocaleString()} kcal`
                  : targetCal > 0
                    ? `${Math.round(targetCal).toLocaleString()} kcal`
                    : '목표 미설정'}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {[
                {
                  label: '탄수',
                  remaining:
                    summary?.remaining.carbsG ?? Math.round(targetCarbs),
                  consumed: summary?.consumed.carbsG ?? 0,
                  target: Math.max(1, targetCarbs),
                  barClass: 'bg-[#3182F6]',
                },
                {
                  label: '단백질',
                  remaining:
                    summary?.remaining.proteinG ?? Math.round(targetProtein),
                  consumed: summary?.consumed.proteinG ?? 0,
                  target: Math.max(1, targetProtein),
                  barClass: 'bg-[#0064FF]',
                },
                {
                  label: '지방',
                  remaining: summary?.remaining.fatG ?? Math.round(targetFat),
                  consumed: summary?.consumed.fatG ?? 0,
                  target: Math.max(1, targetFat),
                  barClass: 'bg-[#FF9F0A]',
                },
              ].map((macro) => {
                const pct =
                  targetCal > 0
                    ? Math.min(
                        100,
                        Math.round((macro.consumed / macro.target) * 100),
                      )
                    : 0;
                return (
                  <div
                    key={macro.label}
                    className="min-w-0 space-y-1.5 rounded-[14px] bg-[#F2F4F6] px-2.5 py-2.5"
                  >
                    <div className="flex flex-col gap-0.5">
                      <span className="whitespace-nowrap text-[11px] font-semibold text-[#6B7684]">
                        {macro.label}
                      </span>
                      <span className="whitespace-nowrap text-[13px] font-bold text-[#191F28] tabular-nums">
                        {macro.remaining}g 남음
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E8F3FF]">
                      <div
                        className={`h-full rounded-full ${macro.barClass}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section
            aria-label="식단 프로필과 AI 재설계"
            className="flex flex-col justify-between gap-4 rounded-[20px] bg-white p-5 shadow-[0_2px_10px_rgba(25,31,40,0.04)] @[640px]:min-h-0 @[640px]:flex-1"
          >
            <div className="space-y-3">
              <div className="space-y-1">
                <span className="inline-flex items-center rounded-full bg-[#E8F3FF] px-2.5 py-0.5 text-[11px] font-bold text-[#0064FF]">
                  식단 프로필
                </span>
                <p className="text-[14px] font-bold leading-relaxed text-[#191F28]">
                  {dietProfile
                    ? `${dietProfile.goalSummary} (${Math.round(dietProfile.dailyCalories)} kcal)`
                    : 'AI와 대화해 나에게 맞는 식단 프로필을 만들어 보세요'}
                </p>
              </div>

              {dietProfile ? (
                <div className="space-y-2.5 rounded-[16px] bg-[#F8FAFC] p-3.5 text-[12px]">
                  {dietProfile.mealTimes.length > 0 ? (
                    <div className="space-y-1">
                      <p className="font-semibold text-[#6B7684]">
                        기본 식사 시간
                      </p>
                      <div className="flex flex-wrap gap-1.5 tabular-nums">
                        {dietProfile.mealTimes.map((time) => (
                          <span
                            key={time}
                            className="rounded-full bg-white px-2.5 py-0.5 font-bold text-[#4E5968]"
                          >
                            {time}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {dietProfile.preferredFoods.length > 0 ? (
                    <div className="space-y-1">
                      <p className="font-semibold text-[#6B7684]">선호 음식</p>
                      <p className="font-medium leading-relaxed text-[#4E5968]">
                        {dietProfile.preferredFoods.join(', ')}
                      </p>
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="rounded-[16px] bg-[#F8FAFC] p-3.5 text-[13px] leading-relaxed text-[#6B7684]">
                  칼로리와 탄단지를 직접 계산하지 않아도 괜찮아요. 평소 자주 먹는 음식과 식사 시간만 알려주면 AI가 자동으로 시간표를 구성해 드려요.
                </p>
              )}
            </div>

            <button
              type="button"
              disabled={isGeneratingMeal}
              onClick={() => void handleAiRedesign()}
              className="inline-flex min-h-11 w-full shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[14px] bg-[#E8F3FF] px-4 text-[13px] font-bold text-[#0064FF] transition-colors hover:bg-[#D5E8FF] disabled:cursor-not-allowed disabled:opacity-70"
            >
              {isGeneratingMeal ? (
                <>
                  <Loader2
                    className="h-3.5 w-3.5 shrink-0 animate-spin"
                    aria-hidden="true"
                  />
                  <span className="tabular-nums">
                    {mealTask?.message ?? 'AI가 식단 시간표를 만들고 있어요'} (
                    {mealElapsed}초)
                  </span>
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>AI와 식단 재설계</span>
                </>
              )}
            </button>
          </section>
        </OverlayScrollArea>

        <section
          aria-label="시간대별 식단 타임라인"
          className="space-y-3 @[640px]:col-span-7 @[640px]:flex @[640px]:h-full @[640px]:min-h-0 @[640px]:flex-col @[640px]:gap-4 @[640px]:space-y-0 @[640px]:rounded-[20px] @[640px]:bg-white @[640px]:p-5 @[640px]:shadow-[0_2px_10px_rgba(25,31,40,0.04)]"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 px-1 @[640px]:px-0">
            <h2 className="text-[16px] font-bold text-[#191F28] lg:text-[18px]">
              시간표 ({sortedSlots.length}개 슬롯)
            </h2>
            <button
              type="button"
              onClick={() => {
                triggerHapticLight();
                setAdjustTarget({ open: true, slot: null, defaultTab: 'manual' });
              }}
              className="inline-flex min-h-10 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full bg-white px-3.5 text-[13px] font-bold text-[#0064FF] shadow-[0_1px_2px_rgba(25,31,40,0.05)] transition-colors hover:bg-[#E8F3FF] @[640px]:bg-[#E8F3FF] @[640px]:shadow-none @[640px]:hover:bg-[#D5E8FF]"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>시간 슬롯 추가</span>
            </button>
          </div>

          {isGeneratingMeal ? (
            <div
              role="status"
              aria-live="polite"
              className="shrink-0 space-y-2.5 rounded-[20px] bg-[#E8F3FF] p-4"
            >
              <div className="flex items-center justify-between gap-2 text-[14px] font-bold text-[#0064FF]">
                <div className="flex min-w-0 items-center gap-2">
                  <Loader2
                    className="h-4 w-4 shrink-0 animate-spin"
                    aria-hidden="true"
                  />
                  <span className="truncate tabular-nums">
                    {mealTask?.message ?? 'AI가 식단 시간표를 만들고 있어요'} (
                    {mealElapsed}초)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => cancelAiGenerationTask('meal')}
                  className="shrink-0 cursor-pointer whitespace-nowrap rounded-full bg-white/80 px-2.5 py-0.5 text-[11px] font-bold text-[#4E5968] transition-colors hover:bg-white hover:text-[#191F28]"
                >
                  취소
                </button>
              </div>
              <div aria-hidden="true" className="space-y-2">
                <div className="h-3.5 w-3/4 animate-pulse rounded-full bg-[#0064FF]/15" />
                <div className="h-3.5 w-1/2 animate-pulse rounded-full bg-[#0064FF]/10" />
              </div>
            </div>
          ) : null}

          {sortedSlots.length === 0 ? (
            <div className="space-y-4 rounded-[20px] bg-white p-6 text-center shadow-[0_2px_10px_rgba(25,31,40,0.04)] @[640px]:flex @[640px]:flex-1 @[640px]:flex-col @[640px]:items-center @[640px]:justify-center @[640px]:bg-[#F8FAFC] @[640px]:shadow-none">
              <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-[16px] bg-[#E8F3FF] text-[#0064FF]">
                <Clock className="h-6 w-6" aria-hidden="true" />
              </div>
              <div className="space-y-1">
                <h3 className="text-[16px] font-bold text-[#191F28]">
                  아직 이 날의 식단 시간표가 없어요
                </h3>
                <p className="text-[13px] leading-relaxed text-[#6B7684]">
                  선호하는 음식과 식사 시간을 AI 코치에게 알려주거나, 직접 시간 슬롯을 추가해 보세요.
                </p>
              </div>
              <div className="flex w-full max-w-sm flex-wrap justify-center gap-2">
                <button
                  type="button"
                  disabled={isGeneratingMeal}
                  onClick={() => void handleAiRedesign()}
                  className="inline-flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[14px] bg-[#0064FF] px-4 text-[14px] font-bold text-white transition-colors hover:bg-[#1B64DA] disabled:cursor-not-allowed disabled:opacity-70"
                >
                  {isGeneratingMeal ? (
                    <>
                      <Loader2
                        className="h-4 w-4 shrink-0 animate-spin"
                        aria-hidden="true"
                      />
                      <span className="tabular-nums">
                        {mealTask?.message ?? 'AI가 식단 시간표를 만들고 있어요'} (
                        {mealElapsed}초)
                      </span>
                    </>
                  ) : (
                    <span>AI와 식단 시간표 만들기</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setAdjustTarget({
                      open: true,
                      slot: null,
                      defaultTab: 'manual',
                    })
                  }
                  className="min-h-11 flex-1 cursor-pointer whitespace-nowrap rounded-[14px] bg-[#F2F4F6] px-4 text-[14px] font-bold text-[#191F28] transition-colors hover:bg-[#E5E8EB] lg:bg-white"
                >
                  직접 슬롯 추가
                </button>
              </div>
            </div>
          ) : (
            <OverlayScrollArea
              orientation="vertical"
              className="@[640px]:min-h-0 @[640px]:flex-1"
              contentClassName="space-y-3"
            >
              {sortedSlots.map((slot) => {
                const totals = sumSlotItems(slot.items);
                const isCompleted = slot.status === 'completed';
                const isActive = slot.slotId === activeSlotId;
                const statusLabel =
                  isActive && slot.status === 'upcoming'
                    ? '지금 식사'
                    : MEAL_SLOT_STATUS_LABELS[slot.status];

                return (
                  <article
                    key={slot.slotId}
                    aria-label={`${slot.timeHHMM} ${slot.label}`}
                    className={`space-y-3 rounded-[20px] p-4 shadow-[0_2px_10px_rgba(25,31,40,0.04)] @[640px]:shadow-none ${
                      isActive
                        ? 'border border-[#0064FF] bg-[#E8F3FF]/30'
                        : 'border border-[#E5E8EB]/70 bg-white @[640px]:bg-[#F8FAFC]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`min-w-0 truncate text-[14px] font-bold tabular-nums ${
                            isActive ? 'text-[#0064FF]' : 'text-[#191F28]'
                          }`}
                        >
                          {slot.timeHHMM} {slot.label}
                        </span>
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-bold ${getStatusBadgeClass(slot.status)}`}
                        >
                          {isCompleted ? (
                            <CheckCircle2
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                          ) : null}
                          <span>{statusLabel}</span>
                        </span>
                      </div>

                      <span className="shrink-0 whitespace-nowrap text-[13px] font-bold text-[#191F28] tabular-nums">
                        {slot.status === 'skipped'
                          ? '0 kcal'
                          : `${totals.calories} kcal`}
                      </span>
                    </div>

                    <div className="space-y-1">
                      <p className="text-[14px] leading-relaxed text-[#4E5968]">
                        {formatSlotItemsSummary(slot)}
                      </p>
                      {slot.status !== 'skipped' ? (
                        <p className="text-[12px] font-semibold text-[#6B7684] tabular-nums">
                          탄수 {totals.carbsG}g, 단백질 {totals.proteinG}g, 지방{' '}
                          {totals.fatG}g
                        </p>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        aria-pressed={isCompleted}
                        onClick={() => handleToggleDone(slot)}
                        className={`min-h-10 flex-1 cursor-pointer whitespace-nowrap rounded-[12px] px-3 text-[13px] font-bold transition-colors active:scale-[0.98] ${
                          isCompleted
                            ? 'bg-[#E8F8F0] text-[#03B26C]'
                            : 'bg-[#0064FF] text-white hover:bg-[#1B64DA]'
                        }`}
                      >
                        {isCompleted ? '먹었어요 완료' : '먹었어요'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          triggerHapticLight();
                          setAdjustTarget({
                            open: true,
                            slot,
                            defaultTab: 'ai',
                          });
                        }}
                        className="min-h-10 flex-1 cursor-pointer whitespace-nowrap rounded-[12px] border border-[#E5E8EB] bg-white px-3 text-[13px] font-bold text-[#0064FF] transition-colors hover:bg-[#E8F3FF]/50 active:scale-[0.98]"
                      >
                        조정하기
                      </button>
                    </div>
                  </article>
                );
              })}
            </OverlayScrollArea>
          )}
        </section>
      </div>
      </OverlayScrollArea>
      </FullHeightPage>

      <MealAdjustSheet
        open={adjustTarget.open}
        onClose={() => setAdjustTarget((prev) => ({ ...prev, open: false }))}
        dateISO={selectedDateISO}
        timeline={timeline}
        slot={adjustTarget.slot}
        dietProfile={dietProfile}
        defaultTab={adjustTarget.defaultTab}
        onAiRequestSent={() => {
          if (!isDesktop) {
            onNavigateCoach?.();
          }
        }}
      />
    </>
  );
}
