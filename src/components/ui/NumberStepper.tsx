import { useEffect, useId, useState } from 'react';
import { clamp } from '../../domain/math';
import { triggerHapticLight } from './haptics';
import { NumericPadSheet } from './NumericPadSheet';

function getDecimalPlaces(num: number): number {
  if (!Number.isFinite(num) || Number.isInteger(num)) return 0;
  const str = num.toString().toLowerCase();
  if (str.includes('e-')) {
    const [base = '', expPart = '0'] = str.split('e-');
    const exp = Number(expPart);
    const frac = base.split('.')[1]?.length ?? 0;
    return frac + (Number.isFinite(exp) ? exp : 0);
  }
  const dotIdx = str.indexOf('.');
  return dotIdx >= 0 ? str.length - dotIdx - 1 : 0;
}

export interface NumberStepperProps {
  label: string;
  value: number | null;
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
  onClear?: () => void;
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
  onClear,
  onStepFeedback,
}: NumberStepperProps) {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) && max >= safeMin ? max : safeMin;
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1;
  const hasFiniteValue = typeof value === 'number' && Number.isFinite(value);
  const safeNumericValue = hasFiniteValue ? value : safeMin;

  const [isPadOpen, setIsPadOpen] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const [draftText, setDraftText] = useState<string>(() =>
    hasFiniteValue ? String(value) : '',
  );
  const inputId = useId();
  const errorId = useId();

  useEffect(() => {
    if (!isFocused) {
      setDraftText(hasFiniteValue ? String(value) : '');
    }
  }, [hasFiniteValue, value, isFocused]);

  const resolvedUnit = unitLabel ?? unit ?? '';
  const effectivePadUnit = padUnitLabel ?? resolvedUnit;

  const stepDecimals = getDecimalPlaces(safeStep);
  const precision = allowDecimal ? Math.max(2, stepDecimals) : stepDecimals;
  const roundValue = (raw: number): number =>
    precision > 0
      ? Number(raw.toFixed(Math.min(precision, 10)))
      : Math.round(raw);

  const commitStep = (direction: -1 | 1) => {
    const rawNext = hasFiniteValue
      ? safeNumericValue + direction * safeStep
      : safeMin;
    const clamped = clamp(rawNext, safeMin, safeMax);
    const rounded = roundValue(clamped);
    if (!hasFiniteValue || rounded !== safeNumericValue) {
      onChange(rounded);
      setDraftText(String(rounded));
      triggerHapticLight();
      onStepFeedback?.();
    }
  };

  const handleDirectInputChange = (rawText: string) => {
    setDraftText(rawText);
    const trimmed = rawText.trim();
    if (trimmed === '') {
      onClear?.();
      return;
    }
    if (trimmed === '-' || trimmed === '.' || trimmed === '-.' || trimmed.endsWith('.')) {
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      return;
    }
    if (parsed >= safeMin && parsed <= safeMax) {
      const rounded = roundValue(parsed);
      onChange(rounded);
    }
  };

  const commitDraftText = () => {
    const trimmed = draftText.trim();
    if (trimmed === '') {
      if (onClear) {
        onClear();
        setDraftText('');
      } else {
        setDraftText(hasFiniteValue ? String(value) : '');
      }
      return;
    }

    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setDraftText(hasFiniteValue ? String(value) : '');
      return;
    }

    const clamped = clamp(parsed, safeMin, safeMax);
    const rounded = roundValue(clamped);
    onChange(rounded);
    setDraftText(String(rounded));
  };

  const showZeroOverride = safeNumericValue === 0 && Boolean(zeroOverrideLabel);
  const accessibleValueText = showZeroOverride
    ? zeroOverrideLabel
    : `${prefix}${safeNumericValue}${resolvedUnit}`;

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
          disabled={!hasFiniteValue || safeNumericValue <= safeMin}
          aria-label={`${label} ${safeStep}${effectivePadUnit} 감소`}
          className="min-h-[56px] min-w-[64px] shrink-0 cursor-pointer rounded-[16px] bg-[#F2F4F6] px-3 text-[16px] font-bold text-[#191F28] tabular-nums transition-transform duration-150 hover:bg-[#E5E8EB] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF]"
        >
          -{safeStep}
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
              type="text"
              inputMode={allowDecimal || stepDecimals > 0 ? 'decimal' : 'numeric'}
              value={draftText}
              placeholder={placeholder}
              aria-invalid={error ? 'true' : undefined}
              aria-describedby={error ? errorId : undefined}
              onFocus={() => {
                setIsFocused(true);
                setDraftText(hasFiniteValue ? String(value) : '');
              }}
              onBlur={() => {
                setIsFocused(false);
                commitDraftText();
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  commitDraftText();
                }
              }}
              onChange={(event) => handleDirectInputChange(event.target.value)}
              className="w-full min-w-0 bg-transparent text-center text-[26px] font-bold leading-none tracking-tight text-[#191F28] tabular-nums placeholder:text-[18px] placeholder:font-semibold placeholder:text-[#8B95A1] focus:outline-none"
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
                  {safeNumericValue}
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
          disabled={hasFiniteValue && safeNumericValue >= safeMax}
          aria-label={`${label} ${safeStep}${effectivePadUnit} 증가`}
          className="min-h-[56px] min-w-[64px] shrink-0 cursor-pointer rounded-[16px] bg-[#F2F4F6] px-3 text-[16px] font-bold text-[#191F28] tabular-nums transition-transform duration-150 hover:bg-[#E5E8EB] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF]"
        >
          +{safeStep}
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
          value={safeNumericValue}
          min={safeMin}
          max={safeMax}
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
