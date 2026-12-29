import { useId, useState } from 'react';
import { clamp } from '../../domain/math';
import { triggerHapticLight } from './haptics';
import { NumericPadSheet } from './NumericPadSheet';

export interface NumberStepperProps {
  label: string;
  value: number;
  step?: number;
  min?: number;
  max?: number;
  unitLabel?: string;
  unit?: string;
  padUnitLabel?: string;
  allowDecimal?: boolean;
  prefix?: string;
  zeroOverrideLabel?: string;
  padTitle?: string;
  directInput?: boolean;
  placeholder?: string;
  error?: string;
  onChange: (nextValue: number) => void;
  onStepFeedback?: () => void;
}

export function NumberStepper({
  label,
  value,
  step = 1,
  min = 0,
  max = 9999,
  unitLabel,
  unit,
  padUnitLabel,
  allowDecimal = false,
  prefix = '',
  zeroOverrideLabel,
  padTitle,
  directInput = false,
  placeholder,
  error,
  onChange,
  onStepFeedback,
}: NumberStepperProps) {
  const [isPadOpen, setIsPadOpen] = useState(false);
  const inputId = useId();
  const errorId = useId();

  const resolvedUnit = unitLabel ?? unit ?? '';
  const effectivePadUnit = padUnitLabel ?? resolvedUnit;

  const commitStep = (direction: -1 | 1) => {
    const rawNext = value + direction * step;
    const clamped = clamp(rawNext, min, max);
    const rounded = allowDecimal
      ? Number(clamped.toFixed(2))
      : Math.round(clamped);
    if (rounded !== value) {
      onChange(rounded);
      triggerHapticLight();
      onStepFeedback?.();
    }
  };

  const handleDirectInputChange = (rawText: string) => {
    const trimmed = rawText.trim();
    if (trimmed === '' || trimmed === '-') {
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      return;
    }
    const clamped = clamp(parsed, min, max);
    const rounded = allowDecimal
      ? Number(clamped.toFixed(2))
      : Math.round(clamped);
    onChange(rounded);
  };

  const showZeroOverride = value === 0 && Boolean(zeroOverrideLabel);
  const accessibleValueText = showZeroOverride
    ? zeroOverrideLabel
    : `${prefix}${value}${resolvedUnit}`;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        {directInput ? (
          <label
            htmlFor={inputId}
            className="text-[13px] font-semibold text-[#6B7684]"
          >
            {label}
          </label>
        ) : (
          <span className="text-[13px] font-semibold text-[#6B7684]">
            {label}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => commitStep(-1)}
          disabled={value <= min}
          aria-label={`${label} ${step}${effectivePadUnit} 감소`}
          className="min-h-[56px] min-w-[64px] shrink-0 cursor-pointer rounded-[16px] bg-[#F2F4F6] px-3 text-[16px] font-bold text-[#191F28] tabular-nums transition-transform duration-150 hover:bg-[#E5E8EB] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF]"
        >
          -{step}
        </button>

        {directInput ? (
          <div className="flex min-h-[56px] min-w-0 flex-1 items-center justify-center gap-1 rounded-[16px] bg-[#F2F4F6] px-3 focus-within:ring-2 focus-within:ring-[#0064FF]">
            {prefix ? (
              <span className="text-[20px] font-bold text-[#191F28]">
                {prefix}
              </span>
            ) : null}
            <input
              id={inputId}
              type="number"
              inputMode={allowDecimal ? 'decimal' : 'numeric'}
              min={min}
              max={max}
              step={step}
              value={Number.isFinite(value) ? value : ''}
              placeholder={placeholder}
              aria-invalid={error ? 'true' : undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => handleDirectInputChange(event.target.value)}
              className="w-full min-w-0 bg-transparent text-center text-[26px] font-bold leading-none tracking-tight text-[#191F28] tabular-nums focus:outline-none"
            />
            {resolvedUnit ? (
              <span className="shrink-0 text-[14px] font-semibold leading-none text-[#6B7684]">
                {resolvedUnit}
              </span>
            ) : null}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setIsPadOpen(true)}
            aria-label={`${label} ${accessibleValueText}, 직접 입력 열기`}
            className="flex min-h-[56px] min-w-0 flex-1 cursor-pointer items-center justify-center rounded-[16px] bg-[#F2F4F6] px-3 tabular-nums transition-transform duration-150 hover:bg-[#E5E8EB] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF]"
          >
            {showZeroOverride ? (
              <span className="text-[22px] font-bold leading-none text-[#191F28]">
                {zeroOverrideLabel}
              </span>
            ) : (
              <span className="inline-flex items-baseline gap-1">
                <span className="text-[26px] font-bold leading-none tracking-tight text-[#191F28]">
                  {prefix}
                  {value}
                </span>
                {resolvedUnit ? (
                  <span className="text-[14px] font-semibold leading-none text-[#6B7684]">
                    {resolvedUnit}
                  </span>
                ) : null}
              </span>
            )}
          </button>
        )}

        <button
          type="button"
          onClick={() => commitStep(1)}
          disabled={value >= max}
          aria-label={`${label} ${step}${effectivePadUnit} 증가`}
          className="min-h-[56px] min-w-[64px] shrink-0 cursor-pointer rounded-[16px] bg-[#F2F4F6] px-3 text-[16px] font-bold text-[#191F28] tabular-nums transition-transform duration-150 hover:bg-[#E5E8EB] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF]"
        >
          +{step}
        </button>
      </div>

      {error ? (
        <p id={errorId} role="alert" className="text-[12px] font-semibold text-[#F04452]">
          {error}
        </p>
      ) : null}

      {!directInput ? (
        <NumericPadSheet
          open={isPadOpen}
          onClose={() => setIsPadOpen(false)}
          title={padTitle ?? `${label} 입력`}
          value={value}
          min={min}
          max={max}
          allowDecimal={allowDecimal}
          unitLabel={effectivePadUnit}
          onConfirm={(nextVal) => {
            onChange(nextVal);
            triggerHapticLight();
            onStepFeedback?.();
          }}
        />
      ) : null}
    </div>
  );
}
