import { Toaster, toast } from 'sonner';

function ensureMatchMediaForToaster(): void {
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia !== 'function'
  ) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }
}

export const APP_TOASTER_OFFSET = {
  top: 'max(12px, env(safe-area-inset-top, 12px))',
} as const;

export const APP_TOASTER_MOBILE_OFFSET = {
  top: 'max(12px, env(safe-area-inset-top, 12px))',
  left: 16,
  right: 16,
} as const;

export const appToast = toast;

export function AppToaster() {
  ensureMatchMediaForToaster();

  return (
    <Toaster
      position="top-center"
      closeButton={false}
      offset={APP_TOASTER_OFFSET}
      mobileOffset={APP_TOASTER_MOBILE_OFFSET}
      toastOptions={{
        unstyled: true,
        duration: 3200,
        style: {
          zIndex: 100,
        },
        classNames: {
          toast:
            'flex w-full items-center gap-2.5 rounded-[16px] bg-[#191F28] px-4 py-3 text-[14px] font-semibold text-white shadow-[0_8px_24px_rgba(25,31,40,0.22)]',
          content: 'flex min-w-0 flex-1 flex-col gap-0.5',
          title: 'text-[14px] font-semibold leading-snug text-white',
          description: 'text-[12px] leading-relaxed text-[#D1D6DB]',
          actionButton:
            'ml-auto shrink-0 cursor-pointer rounded-[10px] bg-[#3182F6] px-3 py-1.5 text-[12px] font-bold text-white hover:bg-[#0064FF]',
          cancelButton:
            'shrink-0 cursor-pointer rounded-[10px] bg-white/10 px-2.5 py-1.5 text-[12px] font-semibold text-white',
        },
      }}
    />
  );
}
