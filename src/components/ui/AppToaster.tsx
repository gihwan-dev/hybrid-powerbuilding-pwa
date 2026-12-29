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

export const appToast = toast;

export function AppToaster() {
  ensureMatchMediaForToaster();

  return (
    <Toaster
      position="top-center"
      closeButton={false}
      offset="max(12px, env(safe-area-inset-top, 12px))"
      toastOptions={{
        duration: 3200,
        style: {
          zIndex: 100,
        },
        classNames: {
          toast:
            'rounded-[16px] bg-[#191F28] text-white border-0 shadow-[0_8px_24px_rgba(25,31,40,0.22)] px-4 py-3 text-[14px] font-semibold',
          title: 'text-[14px] font-semibold text-white',
          description: 'text-[12px] text-[#D1D6DB]',
          actionButton:
            'rounded-[10px] bg-[#3182F6] px-3 py-1.5 text-[12px] font-bold text-white hover:bg-[#0064FF]',
          cancelButton:
            'rounded-[10px] bg-white/10 px-2.5 py-1.5 text-[12px] font-semibold text-white',
        },
      }}
    />
  );
}
