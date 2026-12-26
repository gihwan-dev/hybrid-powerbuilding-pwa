import { ChevronRight, Layers } from 'lucide-react';
import {
  CYCLE_PHASE_META,
  getMesocycleProgress,
  type ActiveMesocycle,
} from '../../domain/mesocycle';

export interface CycleStatusCardProps {
  activeCycle: ActiveMesocycle | null;
  todayISO: string;
  historyCount: number;
  onOpenSwitchSheet: () => void;
}

export function CycleStatusCard({
  activeCycle,
  todayISO,
  historyCount,
  onOpenSwitchSheet,
}: CycleStatusCardProps) {
  if (!activeCycle) {
    return (
      <section
        aria-label="현재 훈련 사이클 상태"
        className="rounded-[24px] bg-white p-5 min-[380px]:p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex min-w-0 items-center gap-2">
            <Layers
              className="h-4 w-4 shrink-0 text-[#1B64DA]"
              aria-hidden="true"
            />
            <h2 className="text-[17px] font-bold tracking-tight text-[#191F28]">
              목적에 맞는 사이클 시작하기
            </h2>
          </div>
          {historyCount > 0 ? (
            <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-[#F2F4F6] px-2.5 py-1 text-[12px] font-semibold text-[#4E5968] tabular-nums">
              지난 이력 {historyCount}건
            </span>
          ) : null}
        </div>

        <p className="text-[13px] leading-relaxed text-[#4E5968]">
          5종 메조사이클 중 지금 시기에 맞는 블록을 시작하면 예정 세트, 반복 범위, 주간 볼륨 기준을 자동으로 맞춰줘요.
        </p>

        <button
          type="button"
          onClick={onOpenSwitchSheet}
          className="inline-flex min-h-12 w-full cursor-pointer items-center justify-between gap-2 rounded-[16px] bg-[#E8F3FF] px-4 text-[14px] font-bold text-[#1B64DA] hover:bg-[#D5E8FF] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
        >
          <span>사이클 선택 및 이력 보기</span>
          <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        </button>
      </section>
    );
  }

  const progress = getMesocycleProgress(activeCycle, todayISO);
  const meta = CYCLE_PHASE_META[activeCycle.phase];

  const statusBadges: Array<{ label: string; className: string }> = [];
  if (progress.isCompleted) {
    statusBadges.push({
      label: '종료 도달',
      className: 'bg-[#FFF5E6] text-[#B45309]',
    });
  } else {
    if (progress.isDeloadWeek) {
      statusBadges.push({
        label: '디로드 주간',
        className: 'bg-[#E8FAF0] text-[#027A48]',
      });
    }
    if (progress.isCompletionWindow) {
      statusBadges.push({
        label: '종료 임박',
        className: 'bg-[#FFF5E6] text-[#B45309]',
      });
    }
    if (statusBadges.length === 0) {
      statusBadges.push({
        label: '진행 중',
        className: 'bg-[#E8F3FF] text-[#1B64DA]',
      });
    }
  }

  return (
    <section
      aria-label="현재 훈련 사이클 상태"
      className="rounded-[24px] bg-white p-5 min-[380px]:p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <p className="text-[12px] font-semibold text-[#6B7684]">
            현재 적용 사이클
          </p>
          <h2 className="text-[18px] font-bold leading-snug tracking-tight text-[#191F28] tabular-nums">
            {meta.label} {progress.currentWeek}주차 / {progress.plannedWeeks}주
          </h2>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          {statusBadges.map((badge) => (
            <span
              key={badge.label}
              className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-3 py-1 text-[12px] font-bold ${badge.className}`}
            >
              {badge.label}
            </span>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <div
          aria-hidden="true"
          className="h-2.5 w-full overflow-hidden rounded-full bg-[#F2F4F6]"
        >
          <div
            style={{ width: `${progress.progressPct}%` }}
            className={`h-full rounded-full ${
              progress.isDeloadWeek ? 'bg-[#03B26C]' : 'bg-[#1B64DA]'
            }`}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] font-semibold text-[#6B7684] tabular-nums">
          <span>
            {progress.startDateISO} ~ {progress.endDateISO}
          </span>
          <span>
            {progress.isCompleted
              ? '계획 기간 완료'
              : `남은 기간 ${progress.daysRemaining}일`}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <span className="inline-flex items-center rounded-full bg-[#F2F4F6] px-2.5 py-1 text-[12px] font-semibold text-[#4E5968] tabular-nums">
          {meta.repRangeLabel}
        </span>
        <span className="inline-flex items-center rounded-full bg-[#F2F4F6] px-2.5 py-1 text-[12px] font-semibold text-[#4E5968] tabular-nums">
          {meta.rirTargetLabel}
        </span>
        <span className="inline-flex items-center rounded-full bg-[#F2F4F6] px-2.5 py-1 text-[12px] font-semibold text-[#4E5968] tabular-nums">
          주 {meta.volumeBandLabel}
        </span>
        <span className="inline-flex items-center rounded-full bg-[#F2F4F6] px-2.5 py-1 text-[12px] font-semibold text-[#4E5968] tabular-nums">
          HIIT {meta.hiitPerWeekLabel}
        </span>
      </div>

      <button
        type="button"
        onClick={onOpenSwitchSheet}
        className="inline-flex min-h-12 w-full cursor-pointer items-center justify-between gap-2 rounded-[16px] bg-[#F8FAFC] px-4 text-[14px] font-bold text-[#191F28] hover:bg-[#F2F4F6] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
      >
        <span className="min-w-0 truncate">
          사이클 전환 및 이력 보기
          {historyCount > 0 ? ` (${historyCount})` : ''}
        </span>
        <ChevronRight
          className="h-4 w-4 shrink-0 text-[#6B7684]"
          aria-hidden="true"
        />
      </button>
    </section>
  );
}
