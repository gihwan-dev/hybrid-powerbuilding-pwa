import { Tabs } from '@base-ui/react/tabs';
import { motion, useReducedMotion } from 'framer-motion';
import { useId, type ReactNode } from 'react';
import { triggerHapticLight } from './haptics';

export interface AnimatedTabItem<T extends string = string> {
  value: T;
  label: string;
  badge?: string | number;
  content?: ReactNode;
}

export interface AnimatedTabsProps<T extends string = string> {
  items: readonly AnimatedTabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel?: string;
  layoutGroupId?: string;
  className?: string;
}

export function AnimatedTabs<T extends string = string>({
  items,
  value,
  onChange,
  ariaLabel = '탭 전환',
  layoutGroupId,
  className = '',
}: AnimatedTabsProps<T>) {
  const generatedId = useId();
  const indicatorLayoutId = layoutGroupId ?? `animated-tabs-${generatedId}`;
  const shouldReduceMotion = useReducedMotion();
  const hasPanels = items.some((item) => item.content !== undefined);

  return (
    <Tabs.Root
      value={value}
      onValueChange={(nextValue) => {
        if (typeof nextValue === 'string' && nextValue !== value) {
          triggerHapticLight();
          onChange(nextValue as T);
        }
      }}
      className={className}
    >
      <Tabs.List
        aria-label={ariaLabel}
        className="relative flex w-full items-center gap-1 rounded-[16px] bg-[#F2F4F6] p-1"
      >
        {items.map((item) => {
          const isActive = item.value === value;
          return (
            <Tabs.Tab
              key={item.value}
              value={item.value}
              className={`relative z-10 flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[12px] px-3 py-2 text-[14px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF] ${
                isActive
                  ? 'text-[#191F28]'
                  : 'text-[#6B7684] hover:text-[#191F28]'
              }`}
            >
              {isActive ? (
                <motion.span
                  layoutId={indicatorLayoutId}
                  aria-hidden="true"
                  transition={
                    shouldReduceMotion
                      ? { duration: 0.01 }
                      : { type: 'spring', stiffness: 420, damping: 34 }
                  }
                  className="absolute inset-0 -z-10 rounded-[12px] bg-white shadow-[0_2px_8px_rgba(25,31,40,0.08)]"
                />
              ) : null}
              <span className="truncate">{item.label}</span>
              {item.badge !== undefined ? (
                <span
                  className={`inline-flex items-center rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${
                    isActive
                      ? 'bg-[#E8F3FF] text-[#0064FF]'
                      : 'bg-[#E5E8EB] text-[#6B7684]'
                  }`}
                >
                  {item.badge}
                </span>
              ) : null}
            </Tabs.Tab>
          );
        })}
      </Tabs.List>

      {hasPanels
        ? items.map((item) => (
            <Tabs.Panel
              key={item.value}
              value={item.value}
              className="mt-3 focus:outline-none"
            >
              {item.content}
            </Tabs.Panel>
          ))
        : null}
    </Tabs.Root>
  );
}
