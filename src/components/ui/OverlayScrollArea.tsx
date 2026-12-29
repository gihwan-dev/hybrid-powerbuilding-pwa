import { ScrollArea } from '@base-ui/react/scroll-area';
import {
  useCallback,
  useEffect,
  useRef,
  type AriaRole,
  type MutableRefObject,
  type ReactNode,
  type Ref,
  type UIEventHandler,
} from 'react';

export type OverlayScrollOrientation = 'vertical' | 'horizontal' | 'both';

export interface OverlayScrollAreaProps {
  children: ReactNode;
  orientation?: OverlayScrollOrientation;
  /**
   * For horizontal-only scroll areas, translates vertical mouse wheel (deltaY)
   * into horizontal scrollLeft movement when horizontal overflow exists.
   * Defaults to true when orientation is 'horizontal'.
   */
  wheelHorizontal?: boolean;
  className?: string;
  viewportClassName?: string;
  contentClassName?: string;
  viewportRef?: Ref<HTMLDivElement>;
  contentRef?: Ref<HTMLDivElement>;
  onScroll?: UIEventHandler<HTMLDivElement>;
  ariaLabel?: string;
  role?: AriaRole;
  testId?: string;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (!ref) return;
  if (typeof ref === 'function') {
    ref(value);
  } else {
    (ref as MutableRefObject<T | null>).current = value;
  }
}

export function OverlayScrollArea({
  children,
  orientation = 'vertical',
  wheelHorizontal,
  className = '',
  viewportClassName = '',
  contentClassName = '',
  viewportRef,
  contentRef,
  onScroll,
  ariaLabel,
  role,
  testId,
}: OverlayScrollAreaProps) {
  const internalViewportRef = useRef<HTMLDivElement | null>(null);
  const enableWheelHorizontal =
    wheelHorizontal ?? orientation === 'horizontal';

  const setViewportNode = useCallback(
    (node: HTMLDivElement | null) => {
      internalViewportRef.current = node;
      assignRef(viewportRef, node);
    },
    [viewportRef],
  );

  useEffect(() => {
    if (!enableWheelHorizontal || orientation !== 'horizontal') {
      return undefined;
    }
    const viewport = internalViewportRef.current;
    if (!viewport) {
      return undefined;
    }

    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      if (event.deltaY === 0) return;
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;

      const maxScrollLeft = viewport.scrollWidth - viewport.clientWidth;
      if (maxScrollLeft <= 0) return;

      const currentLeft = viewport.scrollLeft;
      const nextLeft = Math.max(
        0,
        Math.min(maxScrollLeft, currentLeft + event.deltaY),
      );
      if (nextLeft === currentLeft) return;

      event.preventDefault();
      viewport.scrollLeft = nextLeft;
    };

    viewport.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      viewport.removeEventListener('wheel', handleWheel);
    };
  }, [enableWheelHorizontal, orientation]);

  const showVertical = orientation === 'vertical' || orientation === 'both';
  const showHorizontal = orientation === 'horizontal' || orientation === 'both';
  const isHorizontalOnly = orientation === 'horizontal';

  return (
    <ScrollArea.Root
      data-testid={testId}
      className={`relative min-w-0 ${
        isHorizontalOnly ? '' : 'flex min-h-0 flex-col'
      } ${className}`.trim()}
    >
      <ScrollArea.Viewport
        ref={setViewportNode}
        role={role}
        aria-label={ariaLabel}
        data-overlay-orientation={orientation}
        onScroll={onScroll}
        className={`overlay-scroll-viewport min-w-0 w-full focus-visible:outline-none ${
          isHorizontalOnly ? '' : 'min-h-0 flex-auto'
        } ${viewportClassName}`.trim()}
      >
        <ScrollArea.Content
          ref={contentRef}
          style={
            orientation === 'vertical'
              ? { minWidth: 0, width: '100%' }
              : undefined
          }
          className={contentClassName || undefined}
        >
          {children}
        </ScrollArea.Content>
      </ScrollArea.Viewport>

      {showVertical ? (
        <ScrollArea.Scrollbar
          orientation="vertical"
          keepMounted
          className="overlay-scroll-bar absolute z-20 m-0.5 flex w-1.5 touch-none select-none rounded-full opacity-0 transition-opacity duration-200 data-[hovering]:opacity-100 data-[scrolling]:opacity-100"
        >
          <ScrollArea.Thumb className="w-full rounded-full bg-[#191F28]/20 transition-colors duration-150 hover:bg-[#191F28]/35" />
        </ScrollArea.Scrollbar>
      ) : null}

      {showHorizontal ? (
        <ScrollArea.Scrollbar
          orientation="horizontal"
          keepMounted
          className="overlay-scroll-bar absolute z-20 m-0.5 flex h-1.5 touch-none select-none rounded-full opacity-0 transition-opacity duration-200 data-[hovering]:opacity-100 data-[scrolling]:opacity-100"
        >
          <ScrollArea.Thumb className="h-full rounded-full bg-[#191F28]/20 transition-colors duration-150 hover:bg-[#191F28]/35" />
        </ScrollArea.Scrollbar>
      ) : null}

      {showVertical && showHorizontal ? (
        <ScrollArea.Corner className="pointer-events-none bg-transparent" />
      ) : null}
    </ScrollArea.Root>
  );
}
