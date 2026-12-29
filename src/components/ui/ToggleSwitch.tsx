import { Switch } from '@base-ui/react/switch';
import { useId } from 'react';
import { triggerHapticLight } from './haptics';

function ensurePointerEventForSwitch(): void {
  if (
    typeof window !== 'undefined' &&
    typeof window.PointerEvent === 'undefined' &&
    typeof window.MouseEvent === 'function'
  ) {
    Object.defineProperty(window, 'PointerEvent', {
      writable: true,
      configurable: true,
      value: window.MouseEvent,
    });
  }
}

export interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  error?: string;
  disabled?: boolean;
  id?: string;
}

export function ToggleSwitch({
  checked,
  onChange,
  label,
  description,
  error,
  disabled = false,
  id,
}: ToggleSwitchProps) {
  ensurePointerEventForSwitch();
  const generatedId = useId();
  const errorId = useId();
  const switchId = id ?? generatedId;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-3 rounded-[16px] bg-[#F2F4F6] px-4 py-3">
        <label
          htmlFor={switchId}
          className="min-w-0 flex-1 cursor-pointer select-none"
        >
          <span className="block text-[14px] font-bold text-[#191F28]">
            {label}
          </span>
          {description ? (
            <span className="mt-0.5 block text-[12px] text-[#6B7684]">
              {description}
            </span>
          ) : null}
        </label>

        <Switch.Root
          id={switchId}
          checked={checked}
          disabled={disabled}
          aria-label={label}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={error ? errorId : undefined}
          onCheckedChange={(nextChecked) => {
            triggerHapticLight();
            onChange(nextChecked);
          }}
          className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF] disabled:cursor-not-allowed disabled:opacity-45 ${
            checked ? 'bg-[#0064FF]' : 'bg-[#D1D6DB]'
          }`}
        >
          <Switch.Thumb
            className={`block h-6 w-6 rounded-full bg-white shadow-[0_1px_3px_rgba(25,31,40,0.2)] transition-transform duration-200 ${
              checked ? 'translate-x-5' : 'translate-x-0'
            }`}
          />
        </Switch.Root>
      </div>

      {error ? (
        <p id={errorId} role="alert" className="text-[12px] font-semibold text-[#F04452]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
