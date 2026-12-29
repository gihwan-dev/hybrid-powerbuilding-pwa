import { useCallback, useEffect, useState } from 'react';

export const DESKTOP_CHAT_SIDEBAR_STORAGE_KEY =
  'liftlog:desktop-chat-sidebar-width';
export const DESKTOP_CHAT_SIDEBAR_CSS_VAR = '--liftlog-chat-sidebar-width';
export const DESKTOP_CHAT_SIDEBAR_DEFAULT_WIDTH = 380;
export const DESKTOP_CHAT_SIDEBAR_MIN_WIDTH = 300;
export const DESKTOP_CHAT_SIDEBAR_MAX_WIDTH = 680;
export const DESKTOP_LEFT_SIDEBAR_WIDTH = 240;
export const DESKTOP_CENTER_MIN_WIDTH = 400;
export const DESKTOP_CHAT_SIDEBAR_STEP = 16;
export const DESKTOP_CHAT_SIDEBAR_LARGE_STEP = 32;

const FALLBACK_VIEWPORT_WIDTH = 1440;

export function getDesktopViewportWidth(): number {
  if (
    typeof window !== 'undefined' &&
    Number.isFinite(window.innerWidth) &&
    window.innerWidth > 0
  ) {
    return window.innerWidth;
  }
  return FALLBACK_VIEWPORT_WIDTH;
}

export function getMaxDesktopChatSidebarWidth(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return DESKTOP_CHAT_SIDEBAR_MAX_WIDTH;
  }
  const availableWidth = Math.floor(
    viewportWidth - DESKTOP_LEFT_SIDEBAR_WIDTH - DESKTOP_CENTER_MIN_WIDTH,
  );
  return Math.max(
    DESKTOP_CHAT_SIDEBAR_MIN_WIDTH,
    Math.min(DESKTOP_CHAT_SIDEBAR_MAX_WIDTH, availableWidth),
  );
}

export function clampDesktopChatSidebarWidth(
  width: number,
  viewportWidth: number,
): number {
  const maxWidth = getMaxDesktopChatSidebarWidth(viewportWidth);
  if (!Number.isFinite(width)) {
    return Math.min(
      Math.max(DESKTOP_CHAT_SIDEBAR_DEFAULT_WIDTH, DESKTOP_CHAT_SIDEBAR_MIN_WIDTH),
      maxWidth,
    );
  }
  return Math.round(
    Math.min(maxWidth, Math.max(DESKTOP_CHAT_SIDEBAR_MIN_WIDTH, width)),
  );
}

export function readPersistedDesktopChatSidebarWidth(): number {
  if (typeof window === 'undefined') {
    return DESKTOP_CHAT_SIDEBAR_DEFAULT_WIDTH;
  }
  try {
    const raw = window.localStorage.getItem(DESKTOP_CHAT_SIDEBAR_STORAGE_KEY);
    if (raw === null || raw.trim() === '') {
      return DESKTOP_CHAT_SIDEBAR_DEFAULT_WIDTH;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return DESKTOP_CHAT_SIDEBAR_DEFAULT_WIDTH;
    }
    return Math.round(
      Math.min(
        DESKTOP_CHAT_SIDEBAR_MAX_WIDTH,
        Math.max(DESKTOP_CHAT_SIDEBAR_MIN_WIDTH, parsed),
      ),
    );
  } catch {
    return DESKTOP_CHAT_SIDEBAR_DEFAULT_WIDTH;
  }
}

export function writePersistedDesktopChatSidebarWidth(width: number): void {
  if (typeof window === 'undefined' || !Number.isFinite(width)) {
    return;
  }
  try {
    window.localStorage.setItem(
      DESKTOP_CHAT_SIDEBAR_STORAGE_KEY,
      String(Math.round(width)),
    );
  } catch {
    // Ignore storage quota or private mode errors
  }
}

export interface UseDesktopChatSidebarWidthOptions {
  enabled: boolean;
}

export interface DesktopChatSidebarWidthState {
  width: number;
  minWidth: number;
  maxWidth: number;
  defaultWidth: number;
  isResizing: boolean;
  setIsResizing: (next: boolean) => void;
  setPreviewWidth: (nextWidth: number) => number;
  commitWidth: (nextWidth: number) => number;
  adjustWidthBy: (deltaPx: number) => number;
  resetWidth: () => number;
}

export function useDesktopChatSidebarWidth({
  enabled,
}: UseDesktopChatSidebarWidthOptions): DesktopChatSidebarWidthState {
  const [preferredWidth, setPreferredWidth] = useState<number>(() =>
    readPersistedDesktopChatSidebarWidth(),
  );
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    getDesktopViewportWidth(),
  );
  const [isResizing, setIsResizing] = useState(false);

  const minWidth = DESKTOP_CHAT_SIDEBAR_MIN_WIDTH;
  const maxWidth = getMaxDesktopChatSidebarWidth(viewportWidth);
  const width = clampDesktopChatSidebarWidth(preferredWidth, viewportWidth);

  useEffect(() => {
    if (typeof window === 'undefined' || !enabled) return undefined;

    const handleResize = () => {
      setViewportWidth(getDesktopViewportWidth());
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) {
      setIsResizing(false);
    }
  }, [enabled]);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const rootStyle = document.documentElement.style;
    if (enabled) {
      rootStyle.setProperty(DESKTOP_CHAT_SIDEBAR_CSS_VAR, `${width}px`);
    } else {
      rootStyle.removeProperty(DESKTOP_CHAT_SIDEBAR_CSS_VAR);
    }
    return () => {
      rootStyle.removeProperty(DESKTOP_CHAT_SIDEBAR_CSS_VAR);
    };
  }, [enabled, width]);

  useEffect(() => {
    if (typeof document === 'undefined' || !isResizing) return undefined;

    const prevBodyCursor = document.body.style.cursor;
    const prevBodyUserSelect = document.body.style.userSelect;
    const prevRootCursor = document.documentElement.style.cursor;

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    document.documentElement.style.cursor = 'col-resize';

    return () => {
      document.body.style.cursor = prevBodyCursor;
      document.body.style.userSelect = prevBodyUserSelect;
      document.documentElement.style.cursor = prevRootCursor;
    };
  }, [isResizing]);

  const setPreviewWidth = useCallback((nextWidth: number): number => {
    const currentViewport = getDesktopViewportWidth();
    const clamped = clampDesktopChatSidebarWidth(nextWidth, currentViewport);
    setPreferredWidth(clamped);
    return clamped;
  }, []);

  const commitWidth = useCallback((nextWidth: number): number => {
    const currentViewport = getDesktopViewportWidth();
    const clamped = clampDesktopChatSidebarWidth(nextWidth, currentViewport);
    setPreferredWidth(clamped);
    writePersistedDesktopChatSidebarWidth(clamped);
    return clamped;
  }, []);

  const adjustWidthBy = useCallback(
    (deltaPx: number): number => {
      const currentViewport = getDesktopViewportWidth();
      const clamped = clampDesktopChatSidebarWidth(
        width + deltaPx,
        currentViewport,
      );
      if (clamped === width) {
        return width;
      }
      setPreferredWidth(clamped);
      writePersistedDesktopChatSidebarWidth(clamped);
      return clamped;
    },
    [width],
  );

  const resetWidth = useCallback((): number => {
    const currentViewport = getDesktopViewportWidth();
    const clamped = clampDesktopChatSidebarWidth(
      DESKTOP_CHAT_SIDEBAR_DEFAULT_WIDTH,
      currentViewport,
    );
    setPreferredWidth(clamped);
    writePersistedDesktopChatSidebarWidth(DESKTOP_CHAT_SIDEBAR_DEFAULT_WIDTH);
    return clamped;
  }, []);

  return {
    width,
    minWidth,
    maxWidth,
    defaultWidth: DESKTOP_CHAT_SIDEBAR_DEFAULT_WIDTH,
    isResizing,
    setIsResizing,
    setPreviewWidth,
    commitWidth,
    adjustWidthBy,
    resetWidth,
  };
}
