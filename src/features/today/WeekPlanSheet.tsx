import { BottomSheet, SegmentedTabs, showToast } from '../../components/ui';
import { PROGRAMS, SLOT_LABELS, SLOT_ORDER } from '../../domain/program';
import { DAY_ORDER, ROUTINE_DAYS } from '../../domain/routine-model-a';
import type { SlotKind, WeekLayout } from '../../domain/types';
import { useSoundHaptics } from '../../hooks/useSoundHaptics';
import { useWorkoutStore } from '../../store/workout-store';

export interface WeekPlanSheetProps {
  open: boolean;
  onClose: () => void;
  mondayISO: string;
  weekLayout: WeekLayout;
  hasWeekChanges: boolean;
}

const SLOT_OPTIONS = SLOT_ORDER.map((slot) => ({
  value: slot,
  label: SLOT_LABELS[slot],
}));

export function WeekPlanSheet({
  open,
  onClose,
  mondayISO,
  weekLayout,
  hasWeekChanges,
}: WeekPlanSheetProps) {
  const programId = useWorkoutStore((s) => s.programId);
  const setProgram = useWorkoutStore((s) => s.setProgram);
  const setWeekSlot = useWorkoutStore((s) => s.setWeekSlot);
  const saveWeekAsDefault = useWorkoutStore((s) => s.saveWeekAsDefault);
  const resetWeekLayout = useWorkoutStore((s) => s.resetWeekLayout);
  const { triggerTapHaptic } = useSoundHaptics();

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="프로그램과 요일 배치"
      description="PT 요일이 바뀌면 이번 주만 바꿀 수 있어요"
    >
      <div className="space-y-6">
        <div className="space-y-2">
          <p className="text-[13px] font-semibold text-[#4E5968]">프로그램</p>
          {PROGRAMS.map((program) => {
            const isSelected = program.id === programId;
            return (
              <button
                key={program.id}
                type="button"
                aria-pressed={isSelected}
                onClick={() => {
                  triggerTapHaptic();
                  if (!isSelected) {
                    setProgram(program.id);
                    showToast(`${program.name} 프로그램으로 바꿨어요`);
                  }
                }}
                className={`flex min-h-[64px] w-full cursor-pointer flex-col justify-center rounded-[16px] px-4 py-3 text-left active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                  isSelected
                    ? 'bg-[#E8F3FF] ring-2 ring-[#3182F6]'
                    : 'bg-[#F2F4F6] hover:bg-[#E5E8EB]'
                }`}
              >
                <span className="text-[15px] font-bold text-[#191F28]">
                  {program.name}
                </span>
                <span className="mt-0.5 text-[13px] font-medium text-[#4E5968]">
                  {program.description}
                </span>
              </button>
            );
          })}
        </div>

        <div className="space-y-3">
          <p className="text-[13px] font-semibold text-[#4E5968]">
            이번 주 요일 배치
          </p>
          {DAY_ORDER.map((dayKey) => (
            <div key={dayKey} className="flex items-center gap-3">
              <span className="w-9 shrink-0 text-[14px] font-bold text-[#191F28]">
                {ROUTINE_DAYS[dayKey].shortLabel}
              </span>
              <div className="min-w-0 flex-1">
                <SegmentedTabs<SlotKind>
                  ariaLabel={`${ROUTINE_DAYS[dayKey].fullLabel} 배치`}
                  options={SLOT_OPTIONS}
                  value={weekLayout[dayKey]}
                  onChange={(slot) => {
                    triggerTapHaptic();
                    setWeekSlot(mondayISO, dayKey, slot);
                  }}
                />
              </div>
            </div>
          ))}
        </div>

        <div className="space-y-2">
          <button
            type="button"
            disabled={!hasWeekChanges}
            onClick={() => {
              triggerTapHaptic();
              saveWeekAsDefault(mondayISO);
              showToast('이 배치를 기본으로 저장했어요');
            }}
            className="min-h-[52px] w-full cursor-pointer rounded-[18px] bg-[#1B64DA] px-5 text-[16px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] disabled:cursor-not-allowed disabled:bg-[#D1D6DB]"
          >
            이 배치를 기본으로 저장하기
          </button>
          <button
            type="button"
            disabled={!hasWeekChanges}
            onClick={() => {
              triggerTapHaptic();
              resetWeekLayout(mondayISO);
              showToast('이번 주를 기본 배치로 되돌렸어요');
            }}
            className="min-h-12 w-full cursor-pointer rounded-[16px] px-4 text-[14px] font-semibold text-[#4E5968] hover:bg-[#F2F4F6] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] disabled:cursor-not-allowed disabled:text-[#B0B8C1]"
          >
            기본 배치로 되돌리기
          </button>
        </div>
      </div>
    </BottomSheet>
  );
}
