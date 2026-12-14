import { useMemo, useState } from 'react';
import { BottomSheet, SegmentedTabs } from '../../components/ui';
import {
  HIIT_EQUIPMENT_LABELS,
  HIIT_EQUIPMENT_ORDER,
  HIIT_FORMAT_HELP,
  HIIT_FORMAT_LABELS,
  HIIT_FORMAT_ORDER,
  HIIT_MINUTE_OPTIONS,
  buildHiitPlan,
  type HiitMinutes,
  type HiitPlan,
  type HiitProtection,
} from '../../domain/hiit-builder';
import type { HiitEquipment, HiitFormat } from '../../domain/types';
import { useSoundHaptics } from '../../hooks/useSoundHaptics';
import { HiitPlanView } from './HiitPlanView';

export interface HiitBuilderSheetProps {
  open: boolean;
  onClose: () => void;
  dateISO: string;
  protections: readonly HiitProtection[];
  recentMoveNames: readonly string[];
  /** The plan already picked for the day; the choices start from it. */
  initialPlan?: HiitPlan;
  onUsePlan: (plan: HiitPlan) => void;
}

const FORMAT_OPTIONS = HIIT_FORMAT_ORDER.map((value) => ({
  value,
  label: HIIT_FORMAT_LABELS[value],
}));

const MINUTE_OPTIONS = HIIT_MINUTE_OPTIONS.map((value) => ({
  value: String(value) as `${HiitMinutes}`,
  label: `${value}분`,
}));

export function HiitBuilderSheet({
  open,
  onClose,
  dateISO,
  protections,
  recentMoveNames,
  initialPlan,
  onUsePlan,
}: HiitBuilderSheetProps) {
  const { triggerTapHaptic } = useSoundHaptics();
  const [equipment, setEquipment] = useState<HiitEquipment[]>(() =>
    initialPlan && initialPlan.equipment.length > 0
      ? [...initialPlan.equipment]
      : [...HIIT_EQUIPMENT_ORDER],
  );
  const [format, setFormat] = useState<HiitFormat>(initialPlan?.format ?? 'emom');
  const [minutes, setMinutes] = useState<HiitMinutes>(initialPlan?.minutes ?? 30);
  const [reshuffleCount, setReshuffleCount] = useState(0);
  // Reopening with a picked plan asks for a new one, so skip its moves.
  const [avoidMoveNames, setAvoidMoveNames] = useState<string[]>(
    () => initialPlan?.moveNames ?? [],
  );

  const plan = useMemo(
    () =>
      buildHiitPlan({
        format,
        minutes,
        equipment,
        protections,
        recentMoveNames,
        avoidMoveNames,
        seed: `${dateISO}#${reshuffleCount}`,
      }),
    [
      format,
      minutes,
      equipment,
      protections,
      recentMoveNames,
      avoidMoveNames,
      dateISO,
      reshuffleCount,
    ],
  );

  const toggleEquipment = (item: HiitEquipment) => {
    triggerTapHaptic();
    setEquipment((prev) => {
      if (prev.includes(item)) {
        // Keep at least one kind picked.
        return prev.length === 1 ? prev : prev.filter((e) => e !== item);
      }
      return HIIT_EQUIPMENT_ORDER.filter((e) => e === item || prev.includes(e));
    });
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="오늘 HIIT 구성"
      description="장비와 형식을 고르면 종목과 시간을 짜 드려요"
    >
      <div className="space-y-5">
        <div className="space-y-2">
          <p className="text-[13px] font-semibold text-[#4E5968]">쓸 장비</p>
          <div className="grid grid-cols-3 gap-2">
            {HIIT_EQUIPMENT_ORDER.map((item) => {
              const isSelected = equipment.includes(item);
              return (
                <button
                  key={item}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => toggleEquipment(item)}
                  className={`min-h-12 cursor-pointer whitespace-nowrap rounded-[14px] px-3 text-[14px] font-semibold active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                    isSelected
                      ? 'bg-[#1B64DA] text-white'
                      : 'bg-[#F2F4F6] text-[#191F28] hover:bg-[#E5E8EB]'
                  }`}
                >
                  {HIIT_EQUIPMENT_LABELS[item]}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <p className="text-[13px] font-semibold text-[#4E5968]">형식</p>
          <SegmentedTabs
            ariaLabel="HIIT 형식"
            options={FORMAT_OPTIONS}
            value={format}
            onChange={(next) => {
              triggerTapHaptic();
              setFormat(next);
            }}
          />
          <p className="text-[12px] font-medium leading-relaxed text-[#6B7684]">
            {HIIT_FORMAT_HELP[format]}
          </p>
        </div>

        <div className="space-y-2">
          <p className="text-[13px] font-semibold text-[#4E5968]">시간</p>
          <SegmentedTabs
            ariaLabel="HIIT 시간"
            options={MINUTE_OPTIONS}
            value={String(minutes) as `${HiitMinutes}`}
            onChange={(next) => {
              triggerTapHaptic();
              setMinutes(Number(next) as HiitMinutes);
            }}
          />
        </div>

        <HiitPlanView plan={plan} />

        <div className="space-y-2">
          <button
            type="button"
            onClick={() => {
              triggerTapHaptic();
              onUsePlan(plan);
            }}
            className="min-h-[56px] w-full cursor-pointer rounded-[18px] bg-[#1B64DA] px-5 text-[17px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            이 구성으로 하기
          </button>
          <button
            type="button"
            onClick={() => {
              triggerTapHaptic();
              setAvoidMoveNames(plan.moveNames);
              setReshuffleCount((n) => n + 1);
            }}
            className="min-h-12 w-full cursor-pointer rounded-[16px] px-4 text-[14px] font-semibold text-[#1B64DA] hover:bg-[#F2F4F6] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            다른 종목으로 다시 짜기
          </button>
        </div>
      </div>
    </BottomSheet>
  );
}
