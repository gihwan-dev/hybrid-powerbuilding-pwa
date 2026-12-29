import { Plus, Settings, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  CollapsibleSection,
  FullHeightPage,
  OverlayScrollArea,
  SparklineChart,
  triggerHapticLight,
} from '../../components/ui';
import {
  calculateBodyMetricsSummary,
  type JointPainSafetyLevel,
} from '../../domain/body-metrics';
import {
  calculateCnsFatigue,
  getMondayIsoDate,
} from '../../domain/fatigue-engine';
import { CYCLE_PHASE_META, getMesocycleProgress } from '../../domain/mesocycle';
import { calculateWeeklyMuscleVolume } from '../../domain/volume-engine';
import { useIsDesktop } from '../../hooks/useIsDesktop';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';
import { A2UISurfaceSlot, extractDynamicJointPainRecords } from '../a2ui';
import { BodyCheckInSheet } from '../body-metrics';
import { CycleConsultView, sendCoachChatMessage } from '../coach';
import { CycleSwitchSheet } from '../mesocycle';
import { CnsFatigueCard } from './CnsFatigueCard';
import { MuscleVolumeCard } from './MuscleVolumeCard';

export interface DashboardViewProps {
  onOpenSettings: () => void;
  onNavigateCoach?: () => void;
}

const PAIN_BADGE_STYLE: Record<JointPainSafetyLevel, string> = {
  mild: 'bg-[#E8F3FF] text-[#0064FF]',
  modify: 'bg-[#FFF4E5] text-[#B45309]',
  stop: 'bg-[#FEE2E2] text-[#B91C1C]',
};

export function DashboardView({
  onOpenSettings,
  onNavigateCoach,
}: DashboardViewProps) {
  const currentCycleWeek = useWorkoutStore((s) => s.currentCycleWeek);
  const userProfile = useWorkoutStore((s) => s.userProfile);
  const weightLogs = useWorkoutStore((s) => s.weightLogs);
  const f45Logs = useWorkoutStore((s) => s.f45Logs);
  const recoveryLogs = useWorkoutStore((s) => s.recoveryLogs);
  const trainingGoal = useWorkoutStore((s) => s.trainingGoal);
  const bodyCheckInLogs = useWorkoutStore((s) => s.bodyCheckInLogs);
  const activeCycle = useWorkoutStore((s) => s.activeCycle);
  const dynamicFormSchemas = useWorkoutStore((s) => s.dynamicFormSchemas);
  const dynamicRecords = useWorkoutStore((s) => s.dynamicRecords);
  const dailyMealTimelines = useWorkoutStore((s) => s.dailyMealTimelines);

  const isDesktop = useIsDesktop();
  const [isBodyCheckInOpen, setIsBodyCheckInOpen] = useState(false);
  const [isCycleConsultOpen, setIsCycleConsultOpen] = useState(false);
  const [isCycleSwitchOpen, setIsCycleSwitchOpen] = useState(false);

  const todayISO = getLocalTodayIso();
  const mondayISO = getMondayIsoDate(todayISO);

  const activeCycleProgress = activeCycle
    ? getMesocycleProgress(activeCycle, todayISO)
    : null;

  const dynamicJointPain = useMemo(
    () => extractDynamicJointPainRecords(dynamicFormSchemas, dynamicRecords),
    [dynamicFormSchemas, dynamicRecords],
  );

  const bodyMetrics = useMemo(
    () =>
      calculateBodyMetricsSummary({
        referenceDateISO: todayISO,
        userProfile,
        trainingGoal,
        bodyCheckInLogs,
        weightLogs,
        dynamicJointPain,
      }),
    [
      todayISO,
      userProfile,
      trainingGoal,
      bodyCheckInLogs,
      weightLogs,
      dynamicJointPain,
    ],
  );

  const weightSparklinePoints = useMemo(() => {
    return Object.values(bodyCheckInLogs)
      .filter((log) => typeof log.bodyCheckIn?.weightKg === 'number')
      .sort((a, b) => a.dateISO.localeCompare(b.dateISO))
      .slice(-7)
      .map((log) => ({
        label: log.dateISO === todayISO ? '오늘' : log.dateISO.slice(5),
        value: log.bodyCheckIn!.weightKg!,
      }));
  }, [bodyCheckInLogs, todayISO]);

  const mealAdherencePct = useMemo(() => {
    const timelines = Object.values(dailyMealTimelines)
      .sort((a, b) => b.dateISO.localeCompare(a.dateISO))
      .slice(0, 7);
    if (timelines.length === 0) return null;
    let done = 0;
    let total = 0;
    for (const tl of timelines) {
      for (const slot of tl.slots) {
        if (slot.status === 'skipped') continue;
        total += 1;
        if (slot.status === 'completed') done += 1;
      }
    }
    return total > 0 ? Math.round((done / total) * 100) : null;
  }, [dailyMealTimelines]);

  const isVolumeDeload = activeCycleProgress
    ? activeCycleProgress.isDeloadWeek
    : currentCycleWeek === 6;

  const cns = useMemo(
    () =>
      calculateCnsFatigue({
        referenceDateISO: todayISO,
        cycleWeek: isVolumeDeload ? 6 : currentCycleWeek,
        weightLogs,
        f45Logs,
        recoveryLogs,
      }),
    [todayISO, isVolumeDeload, currentCycleWeek, weightLogs, f45Logs, recoveryLogs],
  );

  const weeklyVolume = useMemo(
    () =>
      calculateWeeklyMuscleVolume({
        weekStartISO: mondayISO,
        weightLogs,
        cycleWeek: currentCycleWeek,
        activeCyclePhase: activeCycle?.phase ?? null,
        isCycleDeloadWeek: activeCycleProgress?.isDeloadWeek ?? false,
      }),
    [mondayISO, weightLogs, currentCycleWeek, activeCycle, activeCycleProgress],
  );

  const combinedPainBadges = useMemo(() => {
    const standard = bodyMetrics.jointPain14d.areas
      .filter((item) => item.maxScore > 0)
      .map((item) => ({
        key: `std_${item.area}`,
        label: `${item.label} ${item.safetyLabel} (NRS ${item.maxScore})`,
        level: item.safetyLevel,
        maxScore: item.maxScore,
      }));
    const custom = (bodyMetrics.jointPain14d.customAreas ?? [])
      .filter((item) => item.maxScore > 0)
      .map((item) => ({
        key: `custom_${item.bodyRegion}`,
        label: `${item.label} ${item.safetyLabel} (NRS ${item.maxScore})`,
        level: item.safetyLevel,
        maxScore: item.maxScore,
      }));
    return [...standard, ...custom].sort((a, b) => b.maxScore - a.maxScore);
  }, [bodyMetrics.jointPain14d]);

  const avgRelativeStrength = Number(
    (
      (bodyMetrics.relativeStrength.bench.ratio +
        bodyMetrics.relativeStrength.squat.ratio +
        bodyMetrics.relativeStrength.deadlift.ratio) /
      3
    ).toFixed(2),
  );

  const weightDeltaText = useMemo(() => {
    const delta = bodyMetrics.weightTrend.weeklyChangeKg;
    if (delta === null) return '최근 7일 평균';
    const normalized = Math.abs(delta) < 0.05 ? 0 : delta;
    const sign = normalized > 0 ? '+' : '';
    return `${sign}${normalized.toFixed(1)} kg / 주`;
  }, [bodyMetrics.weightTrend.weeklyChangeKg]);

  return (
    <>
      <FullHeightPage
        header={
          <header className="flex items-center justify-between gap-2">
            <h1 className="text-[24px] font-bold tracking-tight text-[#191F28] lg:text-[26px]">
              대시보드
            </h1>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  triggerHapticLight();
                  setIsBodyCheckInOpen(true);
                }}
                className="inline-flex min-h-10 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full bg-[#0064FF] px-3.5 text-[13px] font-bold text-white transition-colors hover:bg-[#1B64DA] active:scale-[0.98]"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>신체 체크인</span>
              </button>

              {!isDesktop ? (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  aria-label="설정 열기"
                  className="inline-flex min-h-10 min-w-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-[#4E5968] shadow-[0_1px_2px_rgba(25,31,40,0.05)] hover:bg-[#E5E8EB]/60"
                >
                  <Settings className="h-5 w-5" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </header>
        }
      >

      <OverlayScrollArea
        orientation="vertical"
        className="lg:min-h-0 lg:flex-1"
        contentClassName="flex flex-col gap-4 lg:min-h-full @[640px]:h-full"
      >
        <div className="space-y-4 @[640px]:grid @[640px]:min-h-0 @[640px]:flex-1 @[640px]:grid-cols-12 @[640px]:gap-5 @[640px]:space-y-0">
          {/* Left column: Cycle + Body KPIs */}
          <OverlayScrollArea
            orientation="vertical"
            className="@[640px]:col-span-5 @[640px]:h-full @[640px]:min-h-0"
            contentClassName="flex flex-col gap-4 @[640px]:min-h-full"
          >
          {/* Card 1: 현재 사이클 방향 */}
          <section
            aria-label="현재 사이클 방향"
            className="shrink-0 space-y-4 rounded-[20px] bg-white p-5 shadow-[0_2px_10px_rgba(25,31,40,0.04)]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center whitespace-nowrap rounded-full bg-[#E8F3FF] px-3 py-1 text-[12px] font-bold text-[#0064FF] tabular-nums">
                {activeCycleProgress
                  ? `진행 중 ${activeCycleProgress.currentWeek}주차 / ${activeCycleProgress.plannedWeeks}주`
                  : '사이클 시작 전'}
              </span>
              <button
                type="button"
                onClick={() => {
                  triggerHapticLight();
                  setIsCycleSwitchOpen(true);
                }}
                className="cursor-pointer whitespace-nowrap text-[12px] font-bold text-[#6B7684] hover:text-[#191F28]"
              >
                사이클 직접 변경
              </button>
            </div>

            <div className="space-y-1">
              <h2 className="text-[20px] font-bold tracking-tight text-[#191F28]">
                {activeCycle
                  ? `${CYCLE_PHASE_META[activeCycle.phase].label} 사이클`
                  : '나만의 훈련 사이클을 설정해 보세요'}
              </h2>
              <p className="text-[14px] leading-relaxed text-[#6B7684]">
                {activeCycle
                  ? activeCycle.reason ||
                    CYCLE_PHASE_META[activeCycle.phase].summary
                  : '목표와 관절 상태에 맞춰 AI 코치가 매일 운동과 식단 방향을 맞춰드려요.'}
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                triggerHapticLight();
                setIsCycleConsultOpen(true);
              }}
              className="flex min-h-12 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[14px] bg-[#E8F3FF] px-4 text-[14px] font-bold text-[#0064FF] transition-colors hover:bg-[#D5E8FF] active:scale-[0.98]"
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              <span>AI와 사이클 방향 상담하기</span>
            </button>
          </section>

          {/* Card 2: 신체 핵심 지표 2x2 그리드 */}
          <section
            aria-label="신체 핵심 지표"
            className="flex flex-col space-y-3.5 rounded-[20px] bg-white p-5 shadow-[0_2px_10px_rgba(25,31,40,0.04)] @[640px]:min-h-0 @[640px]:flex-1"
          >
            <h2 className="shrink-0 text-[17px] font-bold text-[#191F28]">
              신체 핵심 지표
            </h2>

            <div className="grid grid-cols-2 gap-2.5 @[640px]:flex-1">
              {/* 1. 7일 평균 체중 */}
              <div className="flex flex-col justify-between gap-2 rounded-[16px] bg-[#F2F4F6] p-4">
                <span className="text-[12px] font-semibold text-[#6B7684]">
                  7일 평균 체중
                </span>
                <div className="space-y-0.5 tabular-nums">
                  <p className="text-[20px] font-bold text-[#191F28]">
                    {bodyMetrics.weightTrend.sevenDayAvgKg} kg
                  </p>
                  <p className="text-[11px] font-bold text-[#0064FF]">
                    {weightDeltaText}
                  </p>
                </div>
              </div>

              {/* 2. 허리 신장비 WHtR */}
              <div className="flex flex-col justify-between gap-2 rounded-[16px] bg-[#F2F4F6] p-4">
                <span className="text-[12px] font-semibold text-[#6B7684]">
                  허리 신장비 (WHtR)
                </span>
                <div className="flex flex-col items-start gap-1 tabular-nums">
                  <p className="text-[20px] font-bold text-[#191F28]">
                    {bodyMetrics.whtr.ratio !== null
                      ? bodyMetrics.whtr.ratio.toFixed(2)
                      : '미측정'}
                  </p>
                  <span className="whitespace-nowrap rounded-full bg-[#E8F3FF] px-2.5 py-0.5 text-[11px] font-bold text-[#0064FF]">
                    {bodyMetrics.whtr.statusLabel
                      ? `${bodyMetrics.whtr.statusLabel} 범위`
                      : '허리둘레 입력 필요'}
                  </span>
                </div>
              </div>

              {/* 3. 상대 근력 */}
              <div className="flex flex-col justify-between gap-2 rounded-[16px] bg-[#F2F4F6] p-4">
                <span className="text-[12px] font-semibold text-[#6B7684]">
                  상대 근력
                </span>
                <div className="space-y-0.5 tabular-nums">
                  <p className="text-[20px] font-bold text-[#191F28]">
                    {avgRelativeStrength}x
                  </p>
                  <p className="text-[11px] font-semibold text-[#6B7684]">
                    벤치 {bodyMetrics.relativeStrength.bench.ratio}x / 데드{' '}
                    {bodyMetrics.relativeStrength.deadlift.ratio}x
                  </p>
                </div>
              </div>

              {/* 4. 14일 관절 안전 (코어 + 동적 safetyTag:'joint_pain' 통합) */}
              <div
                aria-label="14일 관절 안전"
                className="flex flex-col justify-between gap-2 rounded-[16px] bg-[#F2F4F6] p-4"
              >
                <span className="text-[12px] font-semibold text-[#6B7684]">
                  14일 관절 안전
                </span>
                <div className="flex flex-wrap gap-1 tabular-nums">
                  {combinedPainBadges.length > 0 ? (
                    <>
                      {combinedPainBadges.slice(0, 3).map((badge) => (
                        <span
                          key={badge.key}
                          className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-bold ${PAIN_BADGE_STYLE[badge.level]}`}
                        >
                          {badge.label}
                        </span>
                      ))}
                      {combinedPainBadges.length > 3 ? (
                        <span className="inline-flex items-center rounded-full bg-white px-2.5 py-1 text-[11px] font-bold text-[#6B7684]">
                          +{combinedPainBadges.length - 3}
                        </span>
                      ) : null}
                    </>
                  ) : (
                    <span className="inline-flex items-center rounded-full bg-[#E8F8F0] px-2.5 py-1 text-[11px] font-bold text-[#03B26C]">
                      통증 없음 (안전)
                    </span>
                  )}
                </div>
              </div>
            </div>
          </section>
          </OverlayScrollArea>

          {/* Right column: Trend Chart + A2UI Widgets + Deep Analytics */}
          <OverlayScrollArea
            orientation="vertical"
            className="@[640px]:col-span-7 @[640px]:h-full @[640px]:min-h-0"
            contentClassName="flex flex-col gap-4 @[640px]:min-h-full"
          >
            {/* Card 3: 최근 체중 및 칼로리 준수 추세 */}
            <section
              aria-label="최근 체중 및 칼로리 준수 추세"
              className="flex flex-col justify-between space-y-3 rounded-[20px] bg-white p-5 shadow-[0_2px_10px_rgba(25,31,40,0.04)] @[640px]:flex-1"
            >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[17px] font-bold text-[#191F28]">
                최근 체중 및 칼로리 준수 추세
              </h2>
              {mealAdherencePct !== null ? (
                <span className="whitespace-nowrap rounded-full bg-[#E8F3FF] px-2.5 py-0.5 text-[12px] font-bold text-[#0064FF] tabular-nums">
                  식단 준수율 {mealAdherencePct}%
                </span>
              ) : null}
            </div>
            <SparklineChart
              data={weightSparklinePoints}
              unit="kg"
              ariaLabel="최근 체중 추세 차트"
              emptyLabel="신체 체크인에 체중을 기록하면 최근 추세가 표시돼요"
            />
          </section>

          {/* A2UI Custom Dashboard Widgets Slot */}
          <A2UISurfaceSlot
            surfaceId="dashboard_widgets"
            dateISO={todayISO}
            onSendChatIntent={(text) => {
              void sendCoachChatMessage({ text, dateISO: todayISO });
              if (!isDesktop) onNavigateCoach?.();
            }}
          />

          {/* Optional collapsible deep analytics */}
          <CollapsibleSection
            title="세부 운동 분석 보기"
            subtitle="신경계 피로도와 주간 부위별 볼륨을 확인해요"
          >
            <div className="space-y-4">
              <CnsFatigueCard cns={cns} />
              <MuscleVolumeCard
                summaries={weeklyVolume}
                isDeloadWeek={isVolumeDeload}
              />
            </div>
          </CollapsibleSection>
        </OverlayScrollArea>
      </div>
      </OverlayScrollArea>
      </FullHeightPage>

      <BodyCheckInSheet
        open={isBodyCheckInOpen}
        onClose={() => setIsBodyCheckInOpen(false)}
        dateISO={todayISO}
      />

      <CycleConsultView
        open={isCycleConsultOpen}
        onClose={() => setIsCycleConsultOpen(false)}
        onNavigateCoach={onNavigateCoach}
      />

      <CycleSwitchSheet
        open={isCycleSwitchOpen}
        onClose={() => setIsCycleSwitchOpen(false)}
      />
    </>
  );
}
