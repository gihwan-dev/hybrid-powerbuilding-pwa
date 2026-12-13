import { useId, useState } from 'react';
import { BottomSheet } from '../../components/ui';
import {
  CUSTOM_MEAL_NAME_MAX,
  type CustomMeal,
  type CustomMealField,
  type CustomMealInput,
  type CustomMealValidation,
} from '../../domain/diet';

export interface CustomMealSheetProps {
  open: boolean;
  mealTitle: string;
  /** The custom meal already saved for this meal, to edit it. Read once on mount. */
  initial?: CustomMeal;
  onClose: () => void;
  onSubmit: (input: CustomMealInput) => CustomMealValidation;
}

const EMPTY_INPUT: CustomMealInput = {
  name: '',
  kcal: '',
  carbG: '',
  proteinG: '',
  fatG: '',
};

const NUMBER_FIELDS: { field: Exclude<CustomMealField, 'name'>; label: string; unit: string }[] = [
  { field: 'kcal', label: '칼로리', unit: 'kcal' },
  { field: 'carbG', label: '탄수화물', unit: 'g' },
  { field: 'proteinG', label: '단백질', unit: 'g' },
  { field: 'fatG', label: '지방', unit: 'g' },
];

function toInput(meal: CustomMeal | undefined): CustomMealInput {
  if (!meal) return EMPTY_INPUT;
  return {
    name: meal.name,
    kcal: String(meal.kcal),
    carbG: String(meal.carbG),
    proteinG: String(meal.proteinG),
    fatG: String(meal.fatG),
  };
}

function parseOrNull(raw: string): number | null {
  const trimmed = raw.trim().replace(',', '.');
  if (!trimmed) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** Calories implied by the macros (4/4/9), to help catch a typo. */
function estimateKcal(input: CustomMealInput): number | null {
  const carb = parseOrNull(input.carbG);
  const protein = parseOrNull(input.proteinG);
  const fat = parseOrNull(input.fatG);
  if (carb === null || protein === null || fat === null) return null;
  return Math.round(carb * 4 + protein * 4 + fat * 9);
}

const inputClass =
  'min-h-12 w-full rounded-[14px] bg-[#F2F4F6] px-4 text-base text-[#191F28] placeholder:text-[#8B95A1] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] aria-[invalid=true]:ring-2 aria-[invalid=true]:ring-[#F04452]';

export function CustomMealSheet({
  open,
  mealTitle,
  initial,
  onClose,
  onSubmit,
}: CustomMealSheetProps) {
  const idPrefix = useId();
  const [input, setInput] = useState<CustomMealInput>(() => toInput(initial));
  const [errors, setErrors] = useState<Partial<Record<CustomMealField, string>>>({});

  const update = (field: CustomMealField, value: string) => {
    setInput((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) {
      setErrors((prev) => {
        const { [field]: _removed, ...rest } = prev;
        return rest;
      });
    }
  };

  const estimate = estimateKcal(input);

  const fieldProps = (field: CustomMealField) => {
    const id = `${idPrefix}-${field}`;
    const error = errors[field];
    return {
      id,
      'aria-invalid': error ? true : undefined,
      'aria-describedby': error ? `${id}-error` : undefined,
    };
  };

  const renderError = (field: CustomMealField) =>
    errors[field] ? (
      <p
        id={`${idPrefix}-${field}-error`}
        className="text-[13px] font-medium text-[#F04452]"
      >
        {errors[field]}
      </p>
    ) : null;

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={`${mealTitle} 직접 입력`}
      description="먹은 음식의 칼로리와 탄단지를 넣으면 이 끼니 대신 계산해요"
    >
      <form
        noValidate
        aria-label={`${mealTitle} 직접 입력`}
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const result = onSubmit(input);
          if (result.ok) onClose();
          else setErrors(result.errors);
        }}
      >
        <div className="space-y-1.5">
          <label
            htmlFor={`${idPrefix}-name`}
            className="text-[14px] font-semibold text-[#4E5968]"
          >
            음식 이름
          </label>
          <input
            {...fieldProps('name')}
            type="text"
            value={input.name}
            maxLength={CUSTOM_MEAL_NAME_MAX}
            onChange={(event) => update('name', event.target.value)}
            placeholder="예: 김치찌개 정식"
            autoComplete="off"
            className={inputClass}
          />
          {renderError('name')}
        </div>

        <div className="grid grid-cols-2 gap-3">
          {NUMBER_FIELDS.map(({ field, label, unit }) => (
            <div key={field} className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-${field}`}
                className="text-[14px] font-semibold text-[#4E5968]"
              >
                {label} ({unit})
              </label>
              <input
                {...fieldProps(field)}
                type="text"
                inputMode="decimal"
                value={input[field]}
                onChange={(event) => update(field, event.target.value)}
                placeholder="0"
                autoComplete="off"
                className={`${inputClass} tabular-nums`}
              />
              {renderError(field)}
            </div>
          ))}
        </div>

        {estimate !== null ? (
          <p className="text-[13px] font-medium text-[#6B7684] tabular-nums">
            탄단지로 계산하면 약 {estimate}kcal이에요
          </p>
        ) : null}

        <button
          type="submit"
          className="flex min-h-[52px] w-full cursor-pointer items-center justify-center rounded-[16px] bg-[#1B64DA] px-4 text-[16px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
        >
          저장
        </button>
      </form>
    </BottomSheet>
  );
}
