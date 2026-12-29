import { useId } from 'react';
import { triggerHapticLight } from './haptics';

export interface SegmentedChoiceOption {
  value: string;
  label: string;
  description?: string;
}

export interface SegmentedChoiceProps {
  label?: string;
  options: readonly SegmentedChoiceOption[];
  value: string | string[];
  onChange: (nextValue: string | string[]) => void;
  multiple?: boolean;
  columns?: 2 | 'auto';
  error?: string;
}

export function SegmentedChoice({
  label,
  options,
  value,
  onChange,
  multiple = false,
  columns = 2,
  error,
}: SegmentedChoiceProps) {
  const labelId = useId();
  const errorId = useId();

  const selectedList = Array.isArray(value)
    ? value
    : value
      ? [value]
      : [];

  const handleSelect = (optionValue: string) => {
    triggerHapticLight();
    if (multiple) {
      const exists = selectedList.includes(optionValue);
      const next = exists
        ? selectedList.filter((item) => item !== optionValue)
        : [...selectedList, optionValue];
      onChange(next);
      return;
    }
    onChange(optionValue);
  };

  const containerClass =
    columns === 2
      ? 'grid grid-cols-2 gap-2'
      : 'flex flex-wrap items-center gap-2';

  return (
    <div
      role="group"
      aria-labelledby={label ? labelId : undefined}
      aria-describedby={error ? errorId : undefined}
      className="space-y-2"
    >
      {label ? (
        <span id={labelId} className="block text-[14px] font-bold text-[#191F28]">
          {label}
        </span>
      ) : null}

      <div className={containerClass}>
        {options.map((option) => {
          const isSelected = selectedList.includes(option.value);
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={isSelected}
              onClick={() => handleSelect(option.value)}
              className={`flex min-h-12 cursor-pointer flex-col items-center justify-center rounded-[14px] border px-3.5 py-2.5 text-center transition-colors duration-150 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF] ${
                isSelected
                  ? 'border-[#0064FF] bg-[#E8F3FF] text-[#0064FF]'
                  : 'border-transparent bg-[#F2F4F6] text-[#191F28] hover:bg-[#E5E8EB]'
              }`}
            >
              <span className="text-[14px] font-bold leading-snug">
                {option.label}
              </span>
              {option.description ? (
                <span
                  className={`mt-0.5 text-[11px] font-medium ${
                    isSelected ? 'text-[#3182F6]' : 'text-[#6B7684]'
                  }`}
                >
                  {option.description}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {error ? (
        <p id={errorId} role="alert" className="text-[12px] font-semibold text-[#F04452]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
