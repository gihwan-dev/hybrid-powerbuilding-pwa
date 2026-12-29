import {
  useCallback,
  useEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  DESKTOP_CHAT_SIDEBAR_DEFAULT_WIDTH,
  DESKTOP_CHAT_SIDEBAR_LARGE_STEP,
  DESKTOP_CHAT_SIDEBAR_STEP,
} from '../../hooks/useDesktopChatSidebarWidth';

export interface DesktopSidebarResizeHandleProps {
  width: number;
  minWidth: number;
  maxWidth: number;
  defaultWidth?: number;
  isResizing: boolean;
  onResizeStart: () => void;
  onResizePreview: (nextWidth: number) => number;
  onResizeEnd: (finalWidth: number, didMove: boolean) => void;
  onAdjustBy: (deltaPx: number) => void;
  onReset: () => void;
  disabled?: boolean;
}

interface ActiveDragState {
  pointerId: number;
  startX: number;
  startWidth: number;
  latestWidth: number;
  hasMoved: boolean;
}

export function DesktopSidebarResizeHandle({
  width,
  minWidth,
  maxWidth,
  defaultWidth = DESKTOP_CHAT_SIDEBAR_DEFAULT_WIDTH,
  isResizing,
  onResizeStart,
  onResizePreview,
  onResizeEnd,
  onAdjustBy,
  onReset,
  disabled = false,
}: DesktopSidebarResizeHandleProps) {
  const handleRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<ActiveDragState | null>(null);
  const lastMoveEventRef = useRef<Event | null>(null);
  const cleanupWindowListenersRef = useRef<(() => void) | null>(null);

  const onResizePreviewRef = useRef(onResizePreview);
  onResizePreviewRef.current = onResizePreview;
  const onResizeEndRef = useRef(onResizeEnd);
  onResizeEndRef.current = onResizeEnd;
  const boundsRef = useRef({ minWidth, maxWidth });
  boundsRef.current = { minWidth, maxWidth };

  const detachWindowListeners = useCallback(() => {
    cleanupWindowListenersRef.current?.();
    cleanupWindowListenersRef.current = null;
  }, []);

  const applyPointerMove = useCallback(
    (nativeEvent: Event, clientX: number, pointerId: number) => {
      if (lastMoveEventRef.current === nativeEvent) return;
      lastMoveEventRef.current = nativeEvent;

      const drag = dragRef.current;
      if (!drag || drag.pointerId !== pointerId) return;

      const { minWidth: currentMin, maxWidth: currentMax } = boundsRef.current;
      const deltaX = drag.startX - clientX;
      const candidateWidth = Math.round(
        Math.min(currentMax, Math.max(currentMin, drag.startWidth + deltaX)),
      );
      if (candidateWidth === drag.latestWidth) {
        return;
      }

      drag.hasMoved = true;
      const clamped = onResizePreviewRef.current(candidateWidth);
      drag.latestWidth = clamped;
    },
    [],
  );

  const finishDrag = useCallback(
    (pointerId?: number) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (pointerId !== undefined && drag.pointerId !== pointerId) return;

      const finalWidth = drag.latestWidth;
      const didMove = drag.hasMoved;
      const activePointerId = drag.pointerId;
      dragRef.current = null;
      lastMoveEventRef.current = null;
      detachWindowListeners();

      const el = handleRef.current;
      if (el) {
        try {
          if (el.hasPointerCapture?.(activePointerId)) {
            el.releasePointerCapture?.(activePointerId);
          }
        } catch {
          // Ignore synthetic event environments without pointer capture
        }
      }

      onResizeEndRef.current(finalWidth, didMove);
    },
    [detachWindowListeners],
  );

  useEffect(() => {
    return () => {
      detachWindowListeners();
      lastMoveEventRef.current = null;
      if (dragRef.current) {
        const finalWidth = dragRef.current.latestWidth;
        const didMove = dragRef.current.hasMoved;
        dragRef.current = null;
        onResizeEndRef.current(finalWidth, didMove);
      }
    };
  }, [detachWindowListeners]);

  useEffect(() => {
    if (disabled && dragRef.current) {
      finishDrag();
    }
  }, [disabled, finishDrag]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (dragRef.current || event.isPrimary === false) return;
    if (event.button !== 0) return;

    event.preventDefault();
    detachWindowListeners();
    lastMoveEventRef.current = null;

    const pointerId = event.pointerId;
    dragRef.current = {
      pointerId,
      startX: event.clientX,
      startWidth: width,
      latestWidth: width,
      hasMoved: false,
    };

    try {
      event.currentTarget.setPointerCapture?.(pointerId);
    } catch {
      // Fallback window listeners below keep drag active without pointer capture
    }

    onResizeStart();

    const onWindowPointerMove = (moveEvent: PointerEvent) => {
      applyPointerMove(moveEvent, moveEvent.clientX, moveEvent.pointerId);
    };
    const onWindowPointerUp = (upEvent: PointerEvent) => {
      finishDrag(upEvent.pointerId);
    };
    const onWindowPointerCancel = (cancelEvent: PointerEvent) => {
      finishDrag(cancelEvent.pointerId);
    };

    window.addEventListener('pointermove', onWindowPointerMove);
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('pointercancel', onWindowPointerCancel);

    cleanupWindowListenersRef.current = () => {
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerCancel);
    };
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    applyPointerMove(event.nativeEvent, event.clientX, event.pointerId);
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    finishDrag(event.pointerId);
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    finishDrag(event.pointerId);
  };

  const handleLostPointerCapture = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    finishDrag(event.pointerId);
  };

  const handleDoubleClick = () => {
    if (disabled) return;
    onReset();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const step = event.shiftKey
      ? DESKTOP_CHAT_SIDEBAR_LARGE_STEP
      : DESKTOP_CHAT_SIDEBAR_STEP;

    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onAdjustBy(step);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onAdjustBy(-step);
    } else if (event.key === 'Home') {
      event.preventDefault();
      onReset();
    }
  };

  return (
    <div
      ref={handleRef}
      role="separator"
      aria-orientation="vertical"
      aria-label="AI 코치 사이드바 너비 조절"
      aria-valuenow={width}
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      tabIndex={disabled ? -1 : 0}
      data-testid="desktop-chat-sidebar-resize-handle"
      data-resizing={isResizing ? 'true' : undefined}
      title={`드래그하여 너비 조절, 더블클릭하여 기본 크기(${defaultWidth}px)로 복원`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handleLostPointerCapture}
      onDoubleClick={handleDoubleClick}
      onKeyDown={handleKeyDown}
      className="group absolute inset-y-0 -left-1 flex w-2 cursor-col-resize touch-none select-none items-center justify-center focus-visible:outline-none"
    >
      <span
        aria-hidden="true"
        className={`h-full transition-colors duration-150 ${
          isResizing
            ? 'w-[3px] bg-[#0064FF]'
            : 'w-[2px] bg-transparent group-hover:bg-[#3182F6]/65 group-focus-visible:w-[3px] group-focus-visible:bg-[#0064FF]'
        }`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute h-9 w-1 rounded-full transition-opacity duration-150 ${
          isResizing
            ? 'bg-[#0064FF] opacity-100 ring-2 ring-[#0064FF]/25'
            : 'bg-[#3182F6] opacity-0 group-hover:opacity-90 group-focus-visible:bg-[#0064FF] group-focus-visible:opacity-100 group-focus-visible:ring-2 group-focus-visible:ring-[#0064FF]/30'
        }`}
      />
    </div>
  );
}
