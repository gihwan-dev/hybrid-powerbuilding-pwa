import { Check, History, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BottomSheet, showToast } from '../../components/ui';
import {
  CYCLE_PHASE_META,
  CYCLE_PHASE_ORDER,
  MESOCYCLE_WEEK_OPTIONS,
  type CyclePhaseId,
} from '../../domain/mesocycle';
import { useSoundHaptics } from '../../hooks/useSoundHaptics';
import {
  isGitHubSyncConfigured,
  loadGitHubSyncConfig,
} from '../../services/github-sync-storage';
import { syncManager } from '../../services/sync-manager';
import { useWorkoutStore } from '../../store/workout-store';

export interface CycleSwitchSheetProps {
  open: boolean;
  onClose: () => void;
}

export function CycleSwitchSheet({ open, onClose }: CycleSwitchSheetProps) {
  const activeCycle = useWorkoutStore((s) => s.activeCycle);
  const cycleHistory = useWorkoutStore((s) => s.cycleHistory);
  const startManualCycle = useWorkoutStore((s) => s.startManualCycle);
  const clearActiveCycle = useWorkoutStore((s) => s.clearActiveCycle);

  const { triggerTapHaptic } = useSoundHaptics();

  const [selectedPhase, setSelectedPhase] = useState<CyclePhaseId>(
    () => useWorkoutStore.getState().activeCycle?.phase ?? 'hypertrophy',
  );
  const [plannedWeeks, setPlannedWeeks] = useState<number>(
    () =>
      useWorkoutStore.getState().activeCycle?.plannedWeeks ??
      CYCLE_PHASE_META.hypertrophy.defaultWeeks,
  );
  const [reasonDraft, setReasonDraft] = useState('');

  useEffect(() => {
    if (!open) return;
    const current = useWorkoutStore.getState().activeCycle;
    const nextPhase = current?.phase ?? 'hypertrophy';
    setSelectedPhase(nextPhase);
    setPlannedWeeks(
      current?.plannedWeeks ?? CYCLE_PHASE_META[nextPhase].defaultWeeks,
    );
    setReasonDraft('');
  }, [open]);

  const selectedMeta = CYCLE_PHASE_META[selectedPhase];

  const handleSelectPhase = (phase: CyclePhaseId) => {
    triggerTapHaptic();
    setSelectedPhase(phase);
    setPlannedWeeks(CYCLE_PHASE_META[phase].defaultWeeks);
  };

  const handleStartCycle = () => {
    triggerTapHaptic();
    const created = startManualCycle(selectedPhase, plannedWeeks, reasonDraft);
    if (!created) return;
    onClose();
    showToast(`${selectedMeta.label} ${plannedWeeks}주 사이클을 시작했어요`);

    if (isGitHubSyncConfigured(loadGitHubSyncConfig())) {
      void syncManager.pushPendingChanges();
    }
  };

  const handleClearCycle = () => {
    triggerTapHaptic();
    clearActiveCycle();
    onClose();
    showToast('기본 프로그램 모드로 되돌렸어요');

    if (isGitHubSyncConfigured(loadGitHubSyncConfig())) {
      void syncManager.pushPendingChanges();
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="메조사이클 선택 및 이력"
      description="5종 훈련 블록을 비교하고 지금 시기에 맞는 사이클로 전환할 수 있어요"
    >
      <div className="space-y-6">
        <section aria-label="5종 메조사이클 블록 선택" className="space-y-2.5">
          <h3 className="text-[15px] font-bold text-[#191F28]">
            훈련 블록 선택
          </h3>

          <div className="space-y-2.5">
            {CYCLE_PHASE_ORDER.map((phase) => {
              const meta = CYCLE_PHASE_META[phase];
              const isSelected = selectedPhase === phase;
              const isCurrentActive = activeCycle?.phase === phase;

              return (
                <button
                  key={phase}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => handleSelectPhase(phase)}
                  className={`w-full cursor-pointer rounded-[16px] p-4 text-left active:scale-[0.98] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                    isSelected
                      ? 'bg-[#E8F3FF] ring-2 ring-[#1B64DA]'
                      : 'bg-[#F8FAFC] hover:bg-[#F2F4F6]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`text-[15px] font-bold ${
                            isSelected ? 'text-[#1B64DA]' : 'text-[#191F28]'
                          }`}
                        >
                          {meta.label}
                        </span>
                        <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-bold text-[#4E5968] tabular-nums">
                          {meta.recommendedWeeksLabel}
                        </span>
                        {isCurrentActive ? (
                          <span className="rounded-full bg-[#E8FAF0] px-2 py-0.5 text-[11px] font-bold text-[#027A48]">
                            현재 적용 중
                          </span>
                        ) : null}
                      </div>

                      <p className="text-[13px] leading-snug text-[#4E5968]">
                        {meta.summary}
                      </p>
                    </div>

                    {isSelected ? (
                      <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#1B64DA] text-white">
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    ) : null}
                  </div>

                  {isSelected ? (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      <span className="rounded-full bg-white/90 px-2.5 py-0.5 text-[11px] font-semibold text-[#4E5968] tabular-nums">
                        {meta.repRangeLabel}
                      </span>
                      <span className="rounded-full bg-white/90 px-2.5 py-0.5 text-[11px] font-semibold text-[#4E5968] tabular-nums">
                        {meta.rirTargetLabel}
                      </span>
                      <span className="rounded-full bg-white/90 px-2.5 py-0.5 text-[11px] font-semibold text-[#4E5968] tabular-nums">
                        주 {meta.volumeBandLabel}
                      </span>
                      <span className="rounded-full bg-white/90 px-2.5 py-0.5 text-[11px] font-semibold text-[#4E5968] tabular-nums">
                        HIIT {meta.hiitPerWeekLabel}
                      </span>
                    </div>
                  ) : null}
                </button>
              );
            })}
          </div>
        </section>

        <section
          aria-label="사이클 기간 선택"
          className="space-y-2.5 border-t border-[#F2F4F6] pt-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[15px] font-bold text-[#191F28]">
              계획 기간 (1~8주)
            </h3>
            <span className="text-[12px] font-semibold text-[#1B64DA] tabular-nums">
              추천 {selectedMeta.defaultWeeks}주
            </span>
          </div>

          <div className="grid grid-cols-4 gap-2">
            {MESOCYCLE_WEEK_OPTIONS.map((weeks) => {
              const isSelected = plannedWeeks === weeks;
              return (
                <button
                  key={weeks}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => {
                    triggerTapHaptic();
                    setPlannedWeeks(weeks);
                  }}
                  className={`min-h-11 cursor-pointer rounded-[12px] px-2 text-[14px] font-bold tabular-nums active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                    isSelected
                      ? 'bg-[#1B64DA] text-white hover:bg-[#1552B8]'
                      : 'bg-[#F2F4F6] text-[#4E5968] hover:bg-[#E5E8EB]'
                  }`}
                >
                  {weeks}주
                </button>
              );
            })}
          </div>
        </section>

        <section
          aria-label="전환 메모 입력"
          className="space-y-2 border-t border-[#F2F4F6] pt-5"
        >
          <label
            htmlFor="cycle-switch-reason"
            className="block text-[14px] font-bold text-[#191F28]"
          >
            전환 메모 (선택)
          </label>
          <input
            id="cycle-switch-reason"
            type="text"
            value={reasonDraft}
            onChange={(event) => setReasonDraft(event.target.value)}
            placeholder="예: 상체 볼륨 보강 후 3대 중량 갱신 준비"
            className="min-h-12 w-full rounded-[14px] bg-[#F2F4F6] px-4 text-base text-[#191F28] placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          />
        </section>

        <section
          aria-label="지난 사이클 이력"
          className="space-y-3 border-t border-[#F2F4F6] pt-5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1.5">
              <History
                className="h-4 w-4 shrink-0 text-[#4E5968]"
                aria-hidden="true"
              />
              <h3 className="text-[15px] font-bold text-[#191F28]">
                지난 사이클 이력
              </h3>
            </div>
            <span className="text-[12px] font-semibold text-[#6B7684] tabular-nums">
              총 {cycleHistory.length}건
            </span>
          </div>

          {cycleHistory.length === 0 ? (
            <p className="rounded-[14px] bg-[#F8FAFC] px-4 py-3.5 text-[13px] font-medium text-[#6B7684]">
              아직 완료한 사이클 이력이 없어요.
            </p>
          ) : (
            <ul className="space-y-2">
              {cycleHistory.slice(0, 10).map((entry) => {
                const entryMeta = CYCLE_PHASE_META[entry.phase];
                return (
                  <li
                    key={`${entry.id}-${entry.endDateISO}`}
                    className="rounded-[14px] bg-[#F8FAFC] p-3.5 space-y-1 tabular-nums"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[14px] font-bold text-[#191F28]">
                        {entryMeta.label}
                      </span>
                      <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-bold text-[#4E5968]">
                        {entry.completedWeeks}주 완료 / {entry.plannedWeeks}주 계획
                      </span>
                    </div>
                    <p className="text-[12px] font-semibold text-[#6B7684]">
                      {entry.startDateISO} ~ {entry.endDateISO}
                    </p>
                    {entry.summaryNote ? (
                      <p className="text-[12px] text-[#4E5968]">
                        {entry.summaryNote}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div className="sticky bottom-0 -mx-5 border-t border-[#F2F4F6] bg-white px-5 pt-3 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))] space-y-2">
          <button
            type="button"
            onClick={handleStartCycle}
            className="min-h-[52px] w-full cursor-pointer rounded-[16px] bg-[#1B64DA] px-4 text-[16px] font-bold text-white tabular-nums hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            {selectedMeta.label} {plannedWeeks}주 시작하기
          </button>

          {activeCycle ? (
            <button
              type="button"
              onClick={handleClearCycle}
              className="inline-flex min-h-11 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[14px] bg-[#F2F4F6] px-4 text-[14px] font-semibold text-[#4E5968] hover:bg-[#E5E8EB] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>기본 모드로 되돌리기</span>
            </button>
          ) : null}
        </div>
      </div>
    </BottomSheet>
  );
}
