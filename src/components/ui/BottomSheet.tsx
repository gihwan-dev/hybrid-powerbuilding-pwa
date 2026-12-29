import { X } from 'lucide-react';
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  type ReactNode,
} from 'react';
import { Drawer } from 'vaul';
import { OverlayScrollArea } from './OverlayScrollArea';

const NestedBottomSheetContext = createContext(false);
const openSheetStack: string[] = [];

function ensureMatchMediaForDrawer(): void {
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

export interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  hideCloseButton?: boolean;
  closeLabel?: string;
  dismissible?: boolean;
  children: ReactNode;
}

export function BottomSheet({
  open,
  onClose,
  title,
  description,
  hideCloseButton = false,
  closeLabel = '닫기',
  dismissible = true,
  children,
}: BottomSheetProps) {
  ensureMatchMediaForDrawer();

  const sheetId = useId();
  const isNested = useContext(NestedBottomSheetContext);
  const DrawerRoot = isNested ? Drawer.NestedRoot : Drawer.Root;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;

    openSheetStack.push(sheetId);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (!dismissible) return;
      if (openSheetStack[openSheetStack.length - 1] !== sheetId) return;

      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      const idx = openSheetStack.lastIndexOf(sheetId);
      if (idx !== -1) {
        openSheetStack.splice(idx, 1);
      }
    };
  }, [open, sheetId, dismissible]);

  return (
    <DrawerRoot
      open={open}
      dismissible={dismissible}
      repositionInputs={false}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
    >
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-[60] bg-[#191F28]/45 backdrop-blur-[1px]" />
        <Drawer.Content
          onEscapeKeyDown={(event) => {
            event.preventDefault();
          }}
          className="fixed inset-x-0 bottom-0 z-[60] mx-auto flex max-h-[88dvh] w-full max-w-lg flex-col rounded-t-[28px] bg-white px-5 pt-3 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] text-[#191F28] shadow-[0_-12px_36px_rgba(25,31,40,0.14)] focus:outline-none"
        >
          <div className="mx-auto mb-3 flex shrink-0 justify-center">
            <Drawer.Handle
              aria-hidden="true"
              className="h-1.5 w-10 rounded-full bg-[#E5E8EB]"
            />
          </div>

          <div className="flex shrink-0 items-start justify-between gap-3">
            <div className="min-w-0 flex-1 pt-1">
              <Drawer.Title className="text-[19px] font-bold leading-snug tracking-tight text-[#191F28]">
                {title}
              </Drawer.Title>
              {description ? (
                <Drawer.Description className="mt-1 text-[14px] leading-relaxed text-[#6B7684]">
                  {description}
                </Drawer.Description>
              ) : (
                <Drawer.Description className="sr-only">
                  {title}
                </Drawer.Description>
              )}
            </div>

            {!hideCloseButton ? (
              <button
                type="button"
                onClick={onClose}
                aria-label={closeLabel}
                className="inline-flex min-h-12 min-w-12 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#6B7684] transition-transform duration-150 hover:bg-[#F2F4F6] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <NestedBottomSheetContext.Provider value={true}>
            <OverlayScrollArea
              orientation="vertical"
              className="mt-4 min-h-0 flex-1"
              viewportClassName="overscroll-contain"
            >
              {children}
            </OverlayScrollArea>
          </NestedBottomSheetContext.Provider>
        </Drawer.Content>
      </Drawer.Portal>
    </DrawerRoot>
  );
}
