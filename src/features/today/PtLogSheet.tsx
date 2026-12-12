import { useEffect, useState } from 'react';
import { BottomSheet, showToast } from '../../components/ui';
import {
  DEFAULT_PT_PARTS,
  PT_BODY_PART_LABELS,
  PT_BODY_PART_ORDER,
} from '../../domain/day-plan';
import type { PtBodyPart, PtSessionLog } from '../../domain/types';
import { useSoundHaptics } from '../../hooks/useSoundHaptics';
import { useWorkoutStore } from '../../store/workout-store';

export interface PtLogSheetProps {
  open: boolean;
  onClose: () => void;
  dateISO: string;
  existingLog?: PtSessionLog;
}

export function PtLogSheet({
  open,
  onClose,
  dateISO,
  existingLog,
}: PtLogSheetProps) {
  const logPtSession = useWorkoutStore((s) => s.logPtSession);
  const removePtSession = useWorkoutStore((s) => s.removePtSession);
  const { triggerTapHaptic } = useSoundHaptics();

  const [parts, setParts] = useState<PtBodyPart[]>(
    existingLog?.parts ?? [...DEFAULT_PT_PARTS],
  );

  useEffect(() => {
    if (open) {
      setParts(existingLog?.parts ?? [...DEFAULT_PT_PARTS]);
    }
  }, [open, existingLog]);

  const togglePart = (part: PtBodyPart) => {
    triggerTapHaptic();
    setParts((prev) =>
      prev.includes(part) ? prev.filter((p) => p !== part) : [...prev, part],
    );
  };

  const handleSave = () => {
    triggerTapHaptic();
    const ordered = PT_BODY_PART_ORDER.filter((p) => parts.includes(p));
    logPtSession({ dateISO, parts: ordered });
    showToast('PT 기록을 저장했어요');
    onClose();
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="PT 기록하기"
      description="오늘 트레이너와 한 부위를 골라요"
    >
      <div className="space-y-5">
        <div className="grid grid-cols-3 gap-2">
          {PT_BODY_PART_ORDER.map((part) => {
            const isSelected = parts.includes(part);
            return (
              <button
                key={part}
                type="button"
                aria-pressed={isSelected}
                onClick={() => togglePart(part)}
                className={`min-h-12 cursor-pointer whitespace-nowrap rounded-[14px] px-3 text-[15px] font-semibold active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                  isSelected
                    ? 'bg-[#1B64DA] text-white'
                    : 'bg-[#F2F4F6] text-[#191F28] hover:bg-[#E5E8EB]'
                }`}
              >
                {PT_BODY_PART_LABELS[part]}
              </button>
            );
          })}
        </div>

        <div className="space-y-2">
          <button
            type="button"
            onClick={handleSave}
            className="min-h-[56px] w-full cursor-pointer rounded-[18px] bg-[#1B64DA] px-5 text-[17px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            PT 기록 저장하기
          </button>
          {existingLog ? (
            <button
              type="button"
              onClick={() => {
                triggerTapHaptic();
                removePtSession(dateISO);
                showToast('PT 기록을 지웠어요');
                onClose();
              }}
              className="min-h-12 w-full cursor-pointer rounded-[16px] px-4 text-[14px] font-semibold text-[#4E5968] hover:bg-[#F2F4F6] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              PT 기록 지우기
            </button>
          ) : null}
        </div>
      </div>
    </BottomSheet>
  );
}
