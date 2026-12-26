import { Activity, ChevronRight, Scale, ShieldAlert, Target } from 'lucide-react';
import {
  BENCHMARK_SEX_LABELS,
  RELATIVE_STRENGTH_LIFT_ORDER,
  TRAINING_GOAL_META,
  type BodyMetricsSummary,
  type JointPainSafetyLevel,
  type TrainingGoalProfile,
  type WhtrStatus,
} from '../../domain/body-metrics';
import { MUSCLE_GROUP_LABELS } from '../../domain/routine-model-a';

export interface BodyMetricsDashboardSectionProps {
  summary: BodyMetricsSummary;
  trainingGoal: TrainingGoalProfile;
  onOpenCheckIn: () => void;
  onOpenGoalSheet: () => void;
}

const WHTR_BADGE_STYLES: Record<WhtrStatus, string> = {
  optimal: 'bg-[#E8FAF0] text-[#027A48]',
  caution: 'bg-[#FFF5E6] text-[#B45309]',
  cut_signal: 'bg-[#FFEBEE] text-[#C92A2A]',
};

const PAIN_BADGE_STYLES: Record<JointPainSafetyLevel, string> = {
  mild: 'bg-[#E8FAF0] text-[#027A48]',
  modify: 'bg-[#FFF5E6] text-[#B45309]',
  stop: 'bg-[#FFEBEE] text-[#C92A2A]',
};

function formatDaysAgo(days: number | null): string {
  if (days === null) return '아직 기록 없음';
  if (days === 0) return '오늘 기록 완료';
  return `${days}일 전 기록`;
}

function formatSignedPct(value: number): string {
  const rounded = Number(value.toFixed(2));
  const normalized = Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
  const sign = normalized > 0 ? '+' : '';
  return `${sign}${normalized.toFixed(2)}%`;
}

function formatSignedNumber(value: number, unit: string): string {
  const rounded = Number(value.toFixed(1));
  const normalized = Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
  const sign = normalized > 0 ? '+' : '';
  return `${sign}${normalized.toFixed(1)}${unit}`;
}

export function BodyMetricsDashboardSection({
  summary,
  trainingGoal,
  onOpenCheckIn,
  onOpenGoalSheet,
}: BodyMetricsDashboardSectionProps) {
  const goalMeta = TRAINING_GOAL_META[trainingGoal.primary];
  const {
    weightTrend,
    bodyComposition,
    whtr,
    relativeStrength,
    liftRatios,
    pushPullBalance,
    jointPain14d,
    restingHr,
    functionalCheck,
  } = summary;

  const hasSafetyOrRecoveryRecords =
    jointPain14d.hasRecords ||
    restingHr.latestBpm !== null ||
    functionalCheck.dateISO !== null;

  return (
    <div className="space-y-4">
      <section
        aria-label="신체 체크인 및 목적 바로가기"
        className="rounded-[24px] bg-white p-5 min-[380px]:p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onOpenGoalSheet}
            className="inline-flex min-h-12 cursor-pointer items-center gap-1.5 rounded-full bg-[#E8F3FF] px-3.5 text-[13px] font-bold text-[#1B64DA] hover:bg-[#D5E8FF] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            <Target className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="whitespace-nowrap">목적 {goalMeta.label}</span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          </button>

          <span className="text-[12px] font-semibold text-[#6B7684] tabular-nums">
            {formatDaysAgo(weightTrend.daysSinceLastCheckIn)}
          </span>
        </div>

        {trainingGoal.focusMuscles.length > 0 ? (
          <p className="text-[13px] font-medium text-[#4E5968]">
            우선 부위{' '}
            {trainingGoal.focusMuscles
              .map((muscle) => MUSCLE_GROUP_LABELS[muscle])
              .join(', ')}{' '}
            ({trainingGoal.preferredBlockWeeks}주 블록)
          </p>
        ) : (
          <p className="text-[13px] font-medium text-[#4E5968]">
            {goalMeta.description} ({trainingGoal.preferredBlockWeeks}주 블록)
          </p>
        )}

        <button
          type="button"
          onClick={onOpenCheckIn}
          className="inline-flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-[16px] bg-[#1B64DA] px-4 text-[15px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
        >
          <Scale className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>오늘 신체 체크인</span>
        </button>
      </section>

      <section
        aria-label="체중 추세와 허리/키 비율"
        className="rounded-[24px] bg-white p-5 min-[380px]:p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[17px] font-bold tracking-tight text-[#191F28]">
            체중 추세
          </h2>
          {weightTrend.hasTrendData && weightTrend.weeklyChangePct !== null ? (
            <span className="inline-flex shrink-0 items-center rounded-full bg-[#E8F3FF] px-3 py-1 text-[12px] font-bold text-[#1B64DA] tabular-nums">
              {weightTrend.trendMethod === 'two_week_avg' ? '주간 ' : '추정 '}
              {formatSignedPct(weightTrend.weeklyChangePct)}
            </span>
          ) : (
            <span className="inline-flex shrink-0 items-center rounded-full bg-[#F2F4F6] px-3 py-1 text-[12px] font-semibold text-[#6B7684]">
              기준 체중
            </span>
          )}
        </div>

        <div className="space-y-1">
          <p className="text-[32px] font-bold leading-none tracking-tight text-[#191F28] tabular-nums">
            {weightTrend.sevenDayAvgKg.toFixed(1)}kg
          </p>
          <p className="text-[13px] leading-relaxed text-[#4E5968] tabular-nums">
            {weightTrend.hasTrendData && weightTrend.weeklyChangeKg !== null
              ? weightTrend.trendMethod === 'two_week_avg'
                ? `7일 이동평균 기준 주당 ${formatSignedNumber(weightTrend.weeklyChangeKg, 'kg')} 변화하고 있어요`
                : `최근 기록 기준 추정 주당 ${formatSignedNumber(weightTrend.weeklyChangeKg, 'kg')} 변화하고 있어요`
              : '체중을 3일 이상 간격으로 남기면 주간 변화율을 계산해요'}
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F2F4F6] pt-3.5">
          <div className="space-y-0.5">
            <p className="text-[12px] font-semibold text-[#6B7684]">
              허리/키 비율 (WHtR)
            </p>
            <p className="text-[15px] font-bold text-[#191F28] tabular-nums">
              {whtr.ratio !== null && whtr.waistCm !== null
                ? `${whtr.ratio.toFixed(3)} (${whtr.waistCm}cm)`
                : '아직 허리둘레 기록 없음'}
            </p>
          </div>
          {whtr.status && whtr.statusLabel ? (
            <span
              className={`inline-flex shrink-0 items-center rounded-full px-3 py-1 text-[12px] font-bold ${WHTR_BADGE_STYLES[whtr.status]}`}
            >
              {whtr.statusLabel}
            </span>
          ) : null}
        </div>
      </section>

      <section
        aria-label="근육량과 체지방 지표"
        className="rounded-[24px] bg-white p-5 min-[380px]:p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[17px] font-bold tracking-tight text-[#191F28]">
            근육량과 체지방
          </h2>
          <span className="text-[12px] font-semibold text-[#6B7684] tabular-nums">
            신장 {bodyComposition.heightCm}cm 기준
          </span>
        </div>

        <div className="space-y-1">
          <p className="text-[13px] font-semibold text-[#6B7684]">보정 FFMI</p>
          <div className="flex flex-wrap items-baseline gap-2.5 tabular-nums">
            <span className="text-[32px] font-bold leading-none tracking-tight text-[#191F28]">
              {bodyComposition.normalizedFfmi !== null
                ? bodyComposition.normalizedFfmi.toFixed(2)
                : '계산 불가'}
            </span>
            {bodyComposition.ffmi !== null ? (
              <span className="text-[14px] font-semibold text-[#4E5968]">
                FFMI {bodyComposition.ffmi.toFixed(2)}
              </span>
            ) : null}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 border-t border-[#F2F4F6] pt-3.5 tabular-nums">
          <div className="rounded-[14px] bg-[#F8FAFC] p-3">
            <p className="text-[12px] font-semibold text-[#6B7684]">제지방량</p>
            <p className="mt-1 text-[17px] font-bold text-[#191F28]">
              {bodyComposition.leanMassKg.toFixed(2)}kg
            </p>
          </div>
          <div className="rounded-[14px] bg-[#F8FAFC] p-3">
            <p className="text-[12px] font-semibold text-[#6B7684]">체지방률</p>
            <p className="mt-1 text-[17px] font-bold text-[#191F28]">
              {bodyComposition.bodyFatPct.toFixed(1)}%
              {bodyComposition.bodyFatDeltaPct !== null ? (
                <span className="ml-1 text-[12px] font-semibold text-[#1B64DA]">
                  ({formatSignedNumber(bodyComposition.bodyFatDeltaPct, '%p')})
                </span>
              ) : null}
            </p>
          </div>
        </div>

        {bodyComposition.skeletalMuscleKg !== null ? (
          <p className="text-[13px] font-semibold text-[#4E5968] tabular-nums">
            최근 인바디 골격근량 {bodyComposition.skeletalMuscleKg.toFixed(1)}kg
          </p>
        ) : null}
      </section>

      <section
        aria-label="상대 근력 배수와 균형 비율"
        className="rounded-[24px] bg-white p-5 min-[380px]:p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[17px] font-bold tracking-tight text-[#191F28]">
            상대 근력 및 균형
          </h2>
          <span className="inline-flex shrink-0 items-center rounded-full bg-[#F2F4F6] px-3 py-1 text-[12px] font-semibold text-[#4E5968] tabular-nums">
            {BENCHMARK_SEX_LABELS[summary.sexForBenchmarks]} 기준 (
            {weightTrend.effectiveBodyweightKg.toFixed(1)}kg)
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          {RELATIVE_STRENGTH_LIFT_ORDER.map((liftKey) => {
            const metric = relativeStrength[liftKey];
            return (
              <div
                key={liftKey}
                className="rounded-[16px] bg-[#F8FAFC] p-3.5 space-y-1.5 tabular-nums"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[13px] font-semibold text-[#4E5968]">
                    {metric.label}
                  </span>
                  <span className="rounded-full bg-[#E8F3FF] px-2 py-0.5 text-[11px] font-bold text-[#1B64DA]">
                    {metric.tierLabel}
                  </span>
                </div>
                <p className="text-[22px] font-bold leading-none text-[#191F28]">
                  {metric.ratio.toFixed(2)}x
                </p>
                <p className="text-[12px] font-medium text-[#6B7684]">
                  추정 1RM {metric.oneRmKg}kg
                </p>
              </div>
            );
          })}
        </div>

        <div className="grid grid-cols-3 divide-x divide-[#F2F4F6] border-t border-[#F2F4F6] pt-4 text-center tabular-nums">
          <div className="pr-2">
            <p className="text-[11px] font-semibold text-[#6B7684]">
              벤치/스쿼트
            </p>
            <p className="mt-1 text-[15px] font-bold text-[#191F28]">
              {liftRatios.benchToSquatPct !== null
                ? `${liftRatios.benchToSquatPct.toFixed(1)}%`
                : '없음'}
            </p>
          </div>
          <div className="px-2">
            <p className="text-[11px] font-semibold text-[#6B7684]">
              데드/스쿼트
            </p>
            <p className="mt-1 text-[15px] font-bold text-[#191F28]">
              {liftRatios.deadliftToSquatPct !== null
                ? `${liftRatios.deadliftToSquatPct.toFixed(1)}%`
                : '없음'}
            </p>
          </div>
          <div className="pl-2">
            <p className="text-[11px] font-semibold text-[#6B7684]">OHP/벤치</p>
            <p className="mt-1 text-[15px] font-bold text-[#191F28]">
              {liftRatios.ohpToBenchPct !== null
                ? `${liftRatios.ohpToBenchPct.toFixed(1)}%`
                : '없음'}
            </p>
          </div>
        </div>

        <div className="rounded-[16px] bg-[#F8FAFC] p-4 space-y-1.5 tabular-nums">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13px] font-bold text-[#191F28]">
              최근 7일 당기기/밀기 비율
            </span>
            <span className="text-[12px] font-semibold text-[#1B64DA]">
              {pushPullBalance.targetRangeLabel}
            </span>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-[18px] font-bold text-[#191F28]">
              {pushPullBalance.pullToPushRatio !== null
                ? `${pushPullBalance.pullToPushRatio.toFixed(2)} (${pushPullBalance.statusLabel})`
                : pushPullBalance.statusLabel}
            </span>
            <span className="text-[12px] font-semibold text-[#4E5968]">
              당기기 {pushPullBalance.pullSets}세트 / 밀기{' '}
              {pushPullBalance.pushSets}세트
            </span>
          </div>
        </div>
      </section>

      <section
        aria-label="최근 14일 관절 통증 및 회복 지표"
        className="rounded-[24px] bg-white p-5 min-[380px]:p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[17px] font-bold tracking-tight text-[#191F28]">
            관절 안전과 회복 지표
          </h2>
          <span className="text-[12px] font-semibold text-[#6B7684]">
            최근 14일
          </span>
        </div>

        {!hasSafetyOrRecoveryRecords ? (
          <div className="space-y-3 rounded-[16px] bg-[#F8FAFC] p-4">
            <div className="space-y-1">
              <p className="text-[15px] font-bold text-[#191F28]">
                아직 기록 없어요
              </p>
              <p className="text-[13px] leading-relaxed text-[#4E5968]">
                관절 통증, 안정시 심박수, 월 1회 기능성 체크를 남기면 14일 추이를 한눈에 보여드려요.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenCheckIn}
              className="min-h-12 w-full cursor-pointer rounded-[14px] bg-white px-4 text-[14px] font-bold text-[#1B64DA] shadow-[0_1px_2px_rgba(15,23,42,0.05)] hover:bg-[#E8F3FF] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              지금 신체 체크인하기
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5">
                <ShieldAlert
                  className="h-4 w-4 shrink-0 text-[#4E5968]"
                  aria-hidden="true"
                />
                <h3 className="text-[14px] font-bold text-[#191F28]">
                  14일 관절 통증 집계
                </h3>
              </div>

              {jointPain14d.areas.length > 0 ? (
                <ul className="space-y-2">
                  {jointPain14d.areas.map((item) => (
                    <li
                      key={item.area}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] bg-[#F8FAFC] px-3.5 py-3 tabular-nums"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-[14px] font-bold text-[#191F28]">
                          {item.label}
                        </span>
                        <span className="text-[13px] font-semibold text-[#4E5968]">
                          최대 NRS {item.maxScore} ({item.loggedDays}일)
                        </span>
                      </div>
                      <span
                        className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[12px] font-bold ${PAIN_BADGE_STYLES[item.safetyLevel]}`}
                      >
                        {item.safetyLabel}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[13px] text-[#4E5968]">
                  최근 14일 동안 기록된 관절 통증이 없어요.
                </p>
              )}

              {jointPain14d.hasRecords ? (
                <p className="text-[13px] leading-relaxed text-[#4E5968]">
                  {jointPain14d.guidance}
                </p>
              ) : null}
            </div>

            {restingHr.latestBpm !== null ? (
              <div className="space-y-1.5 border-t border-[#F2F4F6] pt-3.5 tabular-nums">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Activity
                      className="h-4 w-4 shrink-0 text-[#4E5968]"
                      aria-hidden="true"
                    />
                    <span className="text-[14px] font-bold text-[#191F28]">
                      안정시 심박수 (RHR)
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {restingHr.isElevated ? (
                      <span className="inline-flex items-center rounded-full bg-[#FFF5E6] px-2.5 py-0.5 text-[12px] font-bold text-[#B45309]">
                        +5 bpm 이상 주의
                      </span>
                    ) : null}
                    {restingHr.latestDateISO ? (
                      <span className="text-[12px] font-semibold text-[#6B7684]">
                        {restingHr.latestDateISO}
                      </span>
                    ) : null}
                  </div>
                </div>
                <p className="text-[14px] font-semibold text-[#191F28]">
                  최신 {restingHr.latestBpm} bpm
                  {restingHr.avg14dBpm !== null
                    ? ` (14일 평균 ${restingHr.avg14dBpm} bpm)`
                    : ''}
                </p>
              </div>
            ) : null}

            {functionalCheck.dateISO !== null ? (
              <div className="space-y-1.5 border-t border-[#F2F4F6] pt-3.5 tabular-nums">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[14px] font-bold text-[#191F28]">
                    최근 기능성 체크
                  </span>
                  <span className="text-[12px] font-semibold text-[#6B7684]">
                    {functionalCheck.dateISO}
                  </span>
                </div>

                {functionalCheck.sidePlankLeftSec !== null ||
                functionalCheck.sidePlankRightSec !== null ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-[13px] font-semibold text-[#191F28]">
                      {functionalCheck.sidePlankLeftSec !== null &&
                      functionalCheck.sidePlankRightSec !== null
                        ? `사이드 플랭크 좌 ${functionalCheck.sidePlankLeftSec}초 / 우 ${functionalCheck.sidePlankRightSec}초${
                            functionalCheck.sidePlankAsymmetryPct !== null
                              ? ` (편차 ${functionalCheck.sidePlankAsymmetryPct.toFixed(1)}%)`
                              : ''
                          }`
                        : functionalCheck.sidePlankLeftSec !== null
                          ? `사이드 플랭크 좌 ${functionalCheck.sidePlankLeftSec}초`
                          : `사이드 플랭크 우 ${functionalCheck.sidePlankRightSec}초`}
                    </p>
                    {functionalCheck.sidePlankAsymmetryFlag ? (
                      <span className="inline-flex items-center rounded-full bg-[#FFF5E6] px-2.5 py-0.5 text-[11px] font-bold text-[#B45309]">
                        좌우 편차 15% 이상 주의
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {functionalCheck.conditioningScore !== null ? (
                  <p className="text-[13px] text-[#4E5968]">
                    3분 컨디셔닝{' '}
                    {functionalCheck.conditioningLabel
                      ? `${functionalCheck.conditioningLabel} `
                      : ''}
                    {functionalCheck.conditioningScore}
                  </p>
                ) : null}

                {functionalCheck.deepSquatPass !== null ||
                functionalCheck.straightLegRaisePass !== null ? (
                  <div className="flex flex-wrap gap-2 pt-0.5">
                    {functionalCheck.deepSquatPass !== null ? (
                      <span
                        className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[12px] font-bold ${
                          functionalCheck.deepSquatPass
                            ? 'bg-[#E8FAF0] text-[#027A48]'
                            : 'bg-[#FFF5E6] text-[#B45309]'
                        }`}
                      >
                        딥스쿼트{' '}
                        {functionalCheck.deepSquatPass ? '통과' : '보완 필요'}
                      </span>
                    ) : null}
                    {functionalCheck.straightLegRaisePass !== null ? (
                      <span
                        className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[12px] font-bold ${
                          functionalCheck.straightLegRaisePass
                            ? 'bg-[#E8FAF0] text-[#027A48]'
                            : 'bg-[#FFF5E6] text-[#B45309]'
                        }`}
                      >
                        직거상{' '}
                        {functionalCheck.straightLegRaisePass
                          ? '통과'
                          : '보완 필요'}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
