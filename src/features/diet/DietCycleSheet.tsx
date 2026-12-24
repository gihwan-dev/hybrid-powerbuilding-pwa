import { useId } from 'react';
import { BottomSheet } from '../../components/ui';
import type { CarbCycleWeek, DietCycleConfig } from '../../domain/diet';
import { addIsoDays, getMondayIsoDate } from '../../domain/fatigue-engine';
import { useSoundHaptics } from '../../hooks/useSoundHaptics';

export interface DietCycleSheetProps {
  open: boolean;
  todayISO: string;
  dietCycle: DietCycleConfig;
  onClose: () => void;
  onSelectStartDate: (startDateISO: string) => void;
  onSelectWeekOverride: (week: CarbCycleWeek | null) => void;
}

const WEEK_MODES: readonly {
  value: CarbCycleWeek | null;
  label: string;
}[] = [
  { value: null, label: '날짜 자동' },
  { value: 1, label: '1주차 고정' },
  { value: 2, label: '2주차 고정' },
];

function formatKoreanShortDate(dateISO: string): string {
  const [, month, day] = dateISO.split('-');
  return `${Number(month)}월 ${Number(day)}일`;
}

export function DietCycleSheet({
  open,
  todayISO,
  dietCycle,
  onClose,
  onSelectStartDate,
  onSelectWeekOverride,
}: DietCycleSheetProps) {
  const dateInputId = useId();
  const { triggerTapHaptic } = useSoundHaptics();

  const thisMondayISO = getMondayIsoDate(todayISO);
  const nextMondayISO = addIsoDays(thisMondayISO, 7);
  const endDateISO = addIsoDays(dietCycle.startDateISO, 13);

  const quickDates = [
    { label: '다음 주 월요일', dateISO: nextMondayISO },
    { label: '이번 주 월요일', dateISO: thisMondayISO },
    { label: '오늘부터', dateISO: todayISO },
  ];

  const modeDescription =
    dietCycle.weekOverride === 1
      ? '날짜와 상관없이 1주차(고탄수 월, 수) 식단을 적용하고 있어요.'
      : dietCycle.weekOverride === 2
        ? '날짜와 상관없이 2주차(고탄수 월 1회) 식단을 적용하고 있어요.'
        : '시작일 기준으로 1주차 7일 뒤 2주차 7일이 자동으로 바뀌어요.';

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="2주 탄수 사이클링 일정"
      description="시작일을 바꾸거나 1주차, 2주차를 직접 고를 수 있어요"
    >
      <div className="divide-y divide-[#F2F4F6]">
        <section className="space-y-3 pb-5">
          <h3 className="text-[15px] font-bold text-[#191F28]">주차 적용 방식</h3>
          <div className="grid grid-cols-3 gap-2">
            {WEEK_MODES.map(({ value, label }) => {
              const isSelected = dietCycle.weekOverride === value;
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => {
                    triggerTapHaptic();
                    onSelectWeekOverride(value);
                  }}
                  className={`min-h-12 cursor-pointer whitespace-nowrap rounded-[14px] px-2 text-[13px] font-bold active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                    isSelected
                      ? 'bg-[#1B64DA] text-white hover:bg-[#1552B8]'
                      : 'bg-[#F2F4F6] text-[#4E5968] hover:bg-[#E5E8EB]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <p className="text-[13px] leading-relaxed text-[#6B7684]">
            {modeDescription}
          </p>
        </section>

        <section className="space-y-3 pt-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[15px] font-bold text-[#191F28]">2주 시작일</h3>
            <span className="whitespace-nowrap text-[13px] font-semibold text-[#4E5968] tabular-nums">
              {dietCycle.startDateISO} ~ {endDateISO}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {quickDates.map((preset) => {
              const isSelected =
                dietCycle.weekOverride === null &&
                dietCycle.startDateISO === preset.dateISO;
              return (
                <button
                  key={preset.label}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => {
                    triggerTapHaptic();
                    onSelectStartDate(preset.dateISO);
                  }}
                  className={`flex min-h-12 cursor-pointer flex-col items-center justify-center rounded-[14px] px-2 py-1.5 text-center active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                    isSelected
                      ? 'bg-[#E8F3FF] text-[#1B64DA] ring-2 ring-[#3182F6]'
                      : 'bg-[#F2F4F6] text-[#191F28] hover:bg-[#E5E8EB]'
                  }`}
                >
                  <span className="whitespace-nowrap text-[12px] font-bold">
                    {preset.label}
                  </span>
                  <span className="whitespace-nowrap text-[11px] font-medium text-[#6B7684] tabular-nums">
                    {formatKoreanShortDate(preset.dateISO)}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="space-y-1.5 pt-1">
            <label
              htmlFor={dateInputId}
              className="block text-[14px] font-semibold text-[#4E5968]"
            >
              직접 날짜 선택
            </label>
            <input
              id={dateInputId}
              type="date"
              value={dietCycle.startDateISO}
              onChange={(event) => {
                const next = event.target.value;
                if (next) {
                  triggerTapHaptic();
                  onSelectStartDate(next);
                }
              }}
              className="min-h-12 w-full rounded-[14px] bg-[#F2F4F6] px-4 text-base text-[#191F28] tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            />
          </div>
        </section>
      </div>
    </BottomSheet>
  );
}
