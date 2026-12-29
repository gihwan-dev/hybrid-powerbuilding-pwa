import { useId } from 'react';
import { triggerHapticLight, triggerHapticMedium } from './haptics';

const FIRST_ROW = [0, 1, 2, 3, 4, 5] as const;
const SECOND_ROW = [6, 7, 8, 9, 10] as const;

export interface NrsSeverityMeta {
  label: string;
  badgeClass: string;
  activeButtonClass: string;
}

export function getNrsSeverityMeta(score: number): NrsSeverityMeta {
  if (!Number.isFinite(score) || score <= 0) {
    return {
      label: '통증 없음',
      badgeClass: 'bg-[#E8F8F0] text-[#03B26C]',
      activeButtonClass: 'bg-[#03B26C] text-white border-[#03B26C]',
    };
  }
  if (score <= 2) {
    return {
      label: '경미',
      badgeClass: 'bg-[#E8F3FF] text-[#0064FF]',
      activeButtonClass: 'bg-[#0064FF] text-white border-[#0064FF]',
    };
  }
  if (score <= 4) {
    return {
      label: '주의',
      badgeClass: 'bg-[#FFF4E5] text-[#D97706]',
      activeButtonClass: 'bg-[#FF9F0A] text-white border-[#FF9F0A]',
    };
  }
  if (score <= 6) {
    return {
      label: '강도 조절',
      badgeClass: 'bg-[#FFEBE9] text-[#E11D48]',
      activeButtonClass: 'bg-[#F04452] text-white border-[#F04452]',
    };
  }
  return {
    label: '부하 중단 권고',
    badgeClass: 'bg-[#FEE2E2] text-[#B91C1C]',
    activeButtonClass: 'bg-[#DC2626] text-white border-[#DC2626]',
  };
}

export interface NrsScaleProps {
  label: string;
  value: number | null;
  onChange: (score: number) => void;
  minLabel?: string;
  maxLabel?: string;
  error?: string;
}

export function NrsScale({
  label,
  value,
  onChange,
  minLabel = '0 통증 없음',
  maxLabel = '10 극심한 통증',
  error,
}: NrsScaleProps) {
  const labelId = useId();
  const errorId = useId();
  const safeScore =
    typeof value === 'number' && Number.isFinite(value)
      ? Math.max(0, Math.min(10, Math.round(value)))
      : null;
  const severity = safeScore !== null ? getNrsSeverityMeta(safeScore) : null;

  const handleSelect = (score: number) => {
    if (score >= 6) {
      triggerHapticMedium();
    } else {
      triggerHapticLight();
    }
    onChange(score);
  };

  const renderRow = (scores: readonly number[], colsClass: string) => (
    <div className={`grid gap-1.5 ${colsClass}`}>
      {scores.map((score) => {
        const isSelected = safeScore === score;
        const itemSeverity = getNrsSeverityMeta(score);
        return (
          <button
            key={score}
            type="button"
            aria-pressed={isSelected}
            aria-label={`${label} ${score}점`}
            onClick={() => handleSelect(score)}
            className={`flex min-h-11 cursor-pointer items-center justify-center rounded-[12px] border text-[15px] font-bold tabular-nums transition-colors duration-150 active:scale-[0.96] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF] ${
              isSelected
                ? itemSeverity.activeButtonClass
                : 'border-transparent bg-[#F2F4F6] text-[#191F28] hover:bg-[#E5E8EB]'
            }`}
          >
            {score}
          </button>
        );
      })}
    </div>
  );

  return (
    <div
      role="group"
      aria-labelledby={labelId}
      aria-describedby={error ? errorId : undefined}
      className="space-y-2"
    >
      <div className="flex items-center justify-between gap-2">
        <span id={labelId} className="text-[14px] font-bold text-[#191F28]">
          {label}
        </span>
        {severity && safeScore !== null ? (
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] font-bold tabular-nums ${severity.badgeClass}`}
          >
            <span>NRS {safeScore}</span>
            <span>{severity.label}</span>
          </span>
        ) : (
          <span className="text-[12px] font-semibold text-[#6B7684]">
            점수 선택
          </span>
        )}
      </div>

      <div className="space-y-1.5">
        {renderRow(FIRST_ROW, 'grid-cols-6')}
        {renderRow(SECOND_ROW, 'grid-cols-5')}
      </div>

      <div className="flex items-center justify-between text-[11px] font-medium text-[#6B7684]">
        <span>{minLabel}</span>
        <span>{maxLabel}</span>
      </div>

      {error ? (
        <p id={errorId} role="alert" className="text-[12px] font-semibold text-[#F04452]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
