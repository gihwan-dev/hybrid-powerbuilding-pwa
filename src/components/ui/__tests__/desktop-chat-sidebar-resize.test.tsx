import '@testing-library/jest-dom/vitest';
import type { DailyWorkoutPlan } from '@liftlog/sync-protocol';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { DesktopSidebarResizeHandle } from '../DesktopSidebarResizeHandle';
import {
  DESKTOP_CHAT_SIDEBAR_CSS_VAR,
  DESKTOP_CHAT_SIDEBAR_DEFAULT_WIDTH,
  DESKTOP_CHAT_SIDEBAR_LARGE_STEP,
  DESKTOP_CHAT_SIDEBAR_MAX_WIDTH,
  DESKTOP_CHAT_SIDEBAR_MIN_WIDTH,
  DESKTOP_CHAT_SIDEBAR_STEP,
  DESKTOP_CHAT_SIDEBAR_STORAGE_KEY,
  clampDesktopChatSidebarWidth,
  getMaxDesktopChatSidebarWidth,
  readPersistedDesktopChatSidebarWidth,
  useDesktopChatSidebarWidth,
} from '../../../hooks/useDesktopChatSidebarWidth';
import { useHubDetectionStore } from '../../../services/hub-local-client';
import { useWorkoutStore } from '../../../store/workout-store';

function setViewportSize(width: number, height = 900) {
  Object.defineProperty(window, 'innerWidth', {
    writable: true,
    configurable: true,
    value: width,
  });
  Object.defineProperty(window, 'innerHeight', {
    writable: true,
    configurable: true,
    value: height,
  });
}

function mockDesktopMatchMedia(isDesktop: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: query.includes('min-width: 1024px') ? isDesktop : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function dispatchPointerEvent(
  target: Element | Node | Window | Document,
  type:
    | 'pointerdown'
    | 'pointermove'
    | 'pointerup'
    | 'pointercancel'
    | 'lostpointercapture',
  init: {
    clientX: number;
    pointerId?: number;
    button?: number;
    isPrimary?: boolean;
  },
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX,
    button: init.button ?? 0,
  });
  Object.defineProperty(event, 'pointerId', {
    configurable: true,
    value: init.pointerId ?? 1,
  });
  if (init.isPrimary !== undefined) {
    Object.defineProperty(event, 'isPrimary', {
      configurable: true,
      value: init.isPrimary,
    });
  }
  fireEvent(target, event);
}

const SAMPLE_WORKOUT_PLAN: DailyWorkoutPlan = {
  dateISO: '2026-12-29',
  title: '상체 프레스 세션',
  focusSummary: '벤치프레스 메인 + 보조',
  reason: '컨디션 정상으로 표준 볼륨 적용',
  estimatedMinutes: 45,
  safetyBadges: ['관절 안전'],
  generatedAt: '2026-12-29T01:00:00.000Z',
  generatedBy: 'ai',
  revision: 1,
  exercises: [
    {
      exerciseId: 'bench_press',
      name: '바벨 벤치프레스',
      muscleGroup: 'chest',
      sets: 3,
      repsRange: '8회',
      suggestedWeightKg: 80,
      targetRir: 2,
      restSeconds: 90,
      alternatives: [],
    },
  ],
};

describe('Desktop resizable AI chat sidebar', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 29, 10, 0, 0));
    window.localStorage.clear();
    setViewportSize(1440, 900);
    mockDesktopMatchMedia(true);
    useWorkoutStore.getState().loadDemoData();
    useHubDetectionStore.setState({
      detected: false,
      baseUrl: null,
      relayState: 'unconfigured',
      lastSyncAt: null,
      aiProvider: null,
      cachedStatus: null,
      cachedStatusAtMs: null,
    });
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    document.documentElement.style.removeProperty(DESKTOP_CHAT_SIDEBAR_CSS_VAR);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    document.documentElement.style.cursor = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('computes dynamic max width and clamps safely across desktop viewport sizes', () => {
    expect(getMaxDesktopChatSidebarWidth(1440)).toBe(
      DESKTOP_CHAT_SIDEBAR_MAX_WIDTH,
    );
    expect(getMaxDesktopChatSidebarWidth(1200)).toBe(560);
    expect(getMaxDesktopChatSidebarWidth(1024)).toBe(384);
    expect(getMaxDesktopChatSidebarWidth(800)).toBe(
      DESKTOP_CHAT_SIDEBAR_MIN_WIDTH,
    );

    expect(clampDesktopChatSidebarWidth(200, 1440)).toBe(
      DESKTOP_CHAT_SIDEBAR_MIN_WIDTH,
    );
    expect(clampDesktopChatSidebarWidth(900, 1440)).toBe(
      DESKTOP_CHAT_SIDEBAR_MAX_WIDTH,
    );
    expect(clampDesktopChatSidebarWidth(500, 1024)).toBe(384);
    expect(clampDesktopChatSidebarWidth(Number.NaN, 1440)).toBe(
      DESKTOP_CHAT_SIDEBAR_DEFAULT_WIDTH,
    );
  });

  it('supports smooth pointer dragging with pointer capture, body cursor/select lock, clamping, and persistence', () => {
    render(<App />);

    const handle = screen.getByRole('separator', {
      name: 'AI 코치 사이드바 너비 조절',
    });
    const sidebar = screen.getByRole('complementary', {
      name: '우측 AI 코치 채팅 패널',
    });

    expect(handle).toHaveAttribute('aria-orientation', 'vertical');
    expect(handle).toHaveAttribute('aria-valuenow', '380');
    expect(handle).toHaveAttribute('aria-valuemin', '300');
    expect(handle).toHaveAttribute('aria-valuemax', '680');
    expect(handle).toHaveAttribute('tabindex', '0');
    expect(sidebar).toHaveStyle({ width: '380px' });
    expect(
      document.documentElement.style.getPropertyValue(
        DESKTOP_CHAT_SIDEBAR_CSS_VAR,
      ),
    ).toBe('380px');

    const setPointerCapture = vi.fn();
    const releasePointerCapture = vi.fn();
    const hasPointerCapture = vi.fn(() => true);
    Object.defineProperty(handle, 'setPointerCapture', {
      configurable: true,
      value: setPointerCapture,
    });
    Object.defineProperty(handle, 'releasePointerCapture', {
      configurable: true,
      value: releasePointerCapture,
    });
    Object.defineProperty(handle, 'hasPointerCapture', {
      configurable: true,
      value: hasPointerCapture,
    });

    // Drag left by 120px -> width increases from 380px to 500px
    dispatchPointerEvent(handle, 'pointerdown', { clientX: 1060, pointerId: 7 });
    expect(setPointerCapture).toHaveBeenCalledWith(7);
    expect(handle).toHaveAttribute('data-resizing', 'true');
    expect(document.body.style.cursor).toBe('col-resize');
    expect(document.body.style.userSelect).toBe('none');

    // Pointer moves even on window outside handle
    dispatchPointerEvent(window, 'pointermove', { clientX: 940, pointerId: 7 });
    expect(sidebar).toHaveStyle({ width: '500px' });
    expect(handle).toHaveAttribute('aria-valuenow', '500');
    expect(
      document.documentElement.style.getPropertyValue(
        DESKTOP_CHAT_SIDEBAR_CSS_VAR,
      ),
    ).toBe('500px');

    // Exceed max bound (drag far left) -> clamps to 680px
    dispatchPointerEvent(window, 'pointermove', { clientX: 100, pointerId: 7 });
    expect(sidebar).toHaveStyle({ width: '680px' });
    expect(handle).toHaveAttribute('aria-valuenow', '680');

    // Exceed min bound (drag far right) -> clamps to 300px
    dispatchPointerEvent(window, 'pointermove', { clientX: 1400, pointerId: 7 });
    expect(sidebar).toHaveStyle({ width: '300px' });
    expect(handle).toHaveAttribute('aria-valuenow', '300');

    // Settle at 460px and release
    dispatchPointerEvent(window, 'pointermove', { clientX: 980, pointerId: 7 });
    dispatchPointerEvent(window, 'pointerup', { clientX: 980, pointerId: 7 });

    expect(releasePointerCapture).toHaveBeenCalledWith(7);
    expect(handle).not.toHaveAttribute('data-resizing');
    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');
    expect(sidebar).toHaveStyle({ width: '460px' });
    expect(
      window.localStorage.getItem(DESKTOP_CHAT_SIDEBAR_STORAGE_KEY),
    ).toBe('460');
  });

  it('supports keyboard ArrowLeft, ArrowRight, Shift+Arrow, Home, and double-click reset', () => {
    render(<App />);

    const handle = screen.getByRole('separator', {
      name: 'AI 코치 사이드바 너비 조절',
    });
    const sidebar = screen.getByRole('complementary', {
      name: '우측 AI 코치 채팅 패널',
    });

    // ArrowLeft widens by 16px
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(sidebar).toHaveStyle({
      width: `${DESKTOP_CHAT_SIDEBAR_DEFAULT_WIDTH + DESKTOP_CHAT_SIDEBAR_STEP}px`,
    });
    expect(handle).toHaveAttribute('aria-valuenow', '396');
    expect(
      window.localStorage.getItem(DESKTOP_CHAT_SIDEBAR_STORAGE_KEY),
    ).toBe('396');

    // Shift+ArrowLeft widens by 32px
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
    expect(sidebar).toHaveStyle({
      width: `${396 + DESKTOP_CHAT_SIDEBAR_LARGE_STEP}px`,
    });
    expect(handle).toHaveAttribute('aria-valuenow', '428');

    // ArrowRight narrows by 16px
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(sidebar).toHaveStyle({ width: '412px' });

    // Shift+ArrowRight narrows by 32px
    fireEvent.keyDown(handle, { key: 'ArrowRight', shiftKey: true });
    expect(sidebar).toHaveStyle({ width: '380px' });

    // Widen again then Home resets to 380px
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
    expect(sidebar).toHaveStyle({ width: '412px' });
    fireEvent.keyDown(handle, { key: 'Home' });
    expect(sidebar).toHaveStyle({ width: '380px' });
    expect(
      window.localStorage.getItem(DESKTOP_CHAT_SIDEBAR_STORAGE_KEY),
    ).toBe('380');

    // Widen then double-click resets to 380px
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
    expect(sidebar).toHaveStyle({ width: '412px' });
    fireEvent.doubleClick(handle);
    expect(sidebar).toHaveStyle({ width: '380px' });
    expect(handle).toHaveAttribute('aria-valuenow', '380');
    expect(
      window.localStorage.getItem(DESKTOP_CHAT_SIDEBAR_STORAGE_KEY),
    ).toBe('380');
  });

  it('dynamically clamps persisted sidebar width when the browser viewport shrinks', () => {
    window.localStorage.setItem(DESKTOP_CHAT_SIDEBAR_STORAGE_KEY, '620');
    setViewportSize(1440, 900);

    render(<App />);

    const handle = screen.getByRole('separator', {
      name: 'AI 코치 사이드바 너비 조절',
    });
    const sidebar = screen.getByRole('complementary', {
      name: '우측 AI 코치 채팅 패널',
    });

    expect(sidebar).toHaveStyle({ width: '620px' });
    expect(handle).toHaveAttribute('aria-valuemax', '680');

    // Shrink viewport to 1024px -> max becomes 384px, sidebar clamps automatically
    act(() => {
      setViewportSize(1024, 768);
      window.dispatchEvent(new Event('resize'));
    });

    expect(handle).toHaveAttribute('aria-valuemax', '384');
    expect(handle).toHaveAttribute('aria-valuenow', '384');
    expect(sidebar).toHaveStyle({ width: '384px' });
    expect(
      document.documentElement.style.getPropertyValue(
        DESKTOP_CHAT_SIDEBAR_CSS_VAR,
      ),
    ).toBe('384px');

    // Expand viewport back to 1440px -> preferred 620px restores seamlessly
    act(() => {
      setViewportSize(1440, 900);
      window.dispatchEvent(new Event('resize'));
    });
    expect(handle).toHaveAttribute('aria-valuemax', '680');
    expect(sidebar).toHaveStyle({ width: '620px' });
  });

  it('restores persisted width and safely falls back to 380px on corrupted or unavailable localStorage', () => {
    window.localStorage.setItem(DESKTOP_CHAT_SIDEBAR_STORAGE_KEY, '512');
    expect(readPersistedDesktopChatSidebarWidth()).toBe(512);

    const first = render(<App />);
    expect(
      screen.getByRole('complementary', { name: '우측 AI 코치 채팅 패널' }),
    ).toHaveStyle({ width: '512px' });
    first.unmount();

    // Corrupted / non-finite / negative values fall back to 380px
    for (const invalidValue of ['not-a-number', 'NaN', 'Infinity', '-120', '0', '   ']) {
      window.localStorage.setItem(DESKTOP_CHAT_SIDEBAR_STORAGE_KEY, invalidValue);
      expect(readPersistedDesktopChatSidebarWidth()).toBe(
        DESKTOP_CHAT_SIDEBAR_DEFAULT_WIDTH,
      );
    }

    // Out-of-bounds positive finite values clamp cleanly
    window.localStorage.setItem(DESKTOP_CHAT_SIDEBAR_STORAGE_KEY, '150');
    expect(readPersistedDesktopChatSidebarWidth()).toBe(
      DESKTOP_CHAT_SIDEBAR_MIN_WIDTH,
    );
    window.localStorage.setItem(DESKTOP_CHAT_SIDEBAR_STORAGE_KEY, '1200');
    expect(readPersistedDesktopChatSidebarWidth()).toBe(
      DESKTOP_CHAT_SIDEBAR_MAX_WIDTH,
    );

    // Private mode / throwing localStorage falls back cleanly without crashing
    const getItemSpy = vi
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new DOMException('Storage disabled', 'SecurityError');
      });
    const setItemSpy = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new DOMException('Storage disabled', 'QuotaExceededError');
      });

    expect(readPersistedDesktopChatSidebarWidth()).toBe(
      DESKTOP_CHAT_SIDEBAR_DEFAULT_WIDTH,
    );

    render(<App />);
    const handle = screen.getByRole('separator', {
      name: 'AI 코치 사이드바 너비 조절',
    });
    const sidebar = screen.getByRole('complementary', {
      name: '우측 AI 코치 채팅 패널',
    });
    expect(sidebar).toHaveStyle({ width: '380px' });

    // Resizing still updates in-memory layout even if setItem throws
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
    expect(sidebar).toHaveStyle({ width: '412px' });

    getItemSpy.mockRestore();
    setItemSpy.mockRestore();
  });

  it('syncs DynamicWorkoutSession fixed overlay and bottom bar offset CSS variable during resize', () => {
    useWorkoutStore.getState().upsertDailyWorkoutPlan(SAMPLE_WORKOUT_PLAN);
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: '오늘 운동 시작하기' }));

    const session = screen.getByRole('region', {
      name: '동적 오늘의 운동 실행',
    });
    const bottomBar = within(session).getByLabelText('운동 하단 액션 바');

    expect(session.className).toContain(
      'lg:right-[var(--liftlog-chat-sidebar-width,380px)]',
    );
    expect(bottomBar.className).toContain(
      'lg:right-[var(--liftlog-chat-sidebar-width,380px)]',
    );
    expect(
      document.documentElement.style.getPropertyValue(
        DESKTOP_CHAT_SIDEBAR_CSS_VAR,
      ),
    ).toBe('380px');

    const handle = screen.getByRole('separator', {
      name: 'AI 코치 사이드바 너비 조절',
    });
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });

    expect(
      document.documentElement.style.getPropertyValue(
        DESKTOP_CHAT_SIDEBAR_CSS_VAR,
      ),
    ).toBe('444px');
    expect(
      screen.getByRole('complementary', { name: '우측 AI 코치 채팅 패널' }),
    ).toHaveStyle({ width: '444px' });
  });

  it('does not render resize handle, attach resize listener, or set desktop sidebar CSS variable on mobile (< 1024px)', () => {
    setViewportSize(375, 812);
    mockDesktopMatchMedia(false);

    const appRender = render(<App />);

    expect(
      screen.queryByRole('separator', { name: 'AI 코치 사이드바 너비 조절' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('complementary', { name: '우측 AI 코치 채팅 패널' }),
    ).not.toBeInTheDocument();
    expect(
      document.documentElement.style.getPropertyValue(
        DESKTOP_CHAT_SIDEBAR_CSS_VAR,
      ),
    ).toBe('');
    appRender.unmount();

    // Directly verify hook skips window resize listener when enabled=false
    const addListenerSpy = vi.spyOn(window, 'addEventListener');
    const removeListenerSpy = vi.spyOn(window, 'removeEventListener');

    function HookProbe({ enabled }: { enabled: boolean }) {
      const state = useDesktopChatSidebarWidth({ enabled });
      return <div data-testid="probe-width">{state.width}</div>;
    }

    const probe = render(<HookProbe enabled={false} />);
    expect(
      addListenerSpy.mock.calls.filter(([name]) => name === 'resize'),
    ).toHaveLength(0);

    probe.rerender(<HookProbe enabled={true} />);
    expect(
      addListenerSpy.mock.calls.filter(([name]) => name === 'resize'),
    ).toHaveLength(1);

    probe.rerender(<HookProbe enabled={false} />);
    expect(
      removeListenerSpy.mock.calls.filter(([name]) => name === 'resize'),
    ).toHaveLength(1);
    probe.unmount();
  });

  it('ignores non-primary mouse buttons and secondary/concurrent pointers during active drag', () => {
    render(<App />);
    const handle = screen.getByRole('separator', {
      name: 'AI 코치 사이드바 너비 조절',
    });
    const sidebar = screen.getByRole('complementary', {
      name: '우측 AI 코치 채팅 패널',
    });

    // Right click (button: 2) must be ignored
    dispatchPointerEvent(handle, 'pointerdown', {
      clientX: 1060,
      pointerId: 1,
      button: 2,
    });
    expect(handle).not.toHaveAttribute('data-resizing');
    expect(document.body.style.cursor).toBe('');

    // Non-primary touch/pen pointer (isPrimary: false) must be ignored
    dispatchPointerEvent(handle, 'pointerdown', {
      clientX: 1060,
      pointerId: 2,
      isPrimary: false,
    });
    expect(handle).not.toHaveAttribute('data-resizing');

    // Start primary pointer drag (pointerId: 10)
    dispatchPointerEvent(handle, 'pointerdown', {
      clientX: 1060,
      pointerId: 10,
      isPrimary: true,
    });
    expect(handle).toHaveAttribute('data-resizing', 'true');

    // Second concurrent pointerdown (pointerId: 11) must be ignored and must not reset drag
    dispatchPointerEvent(handle, 'pointerdown', {
      clientX: 900,
      pointerId: 11,
      isPrimary: true,
    });
    dispatchPointerEvent(window, 'pointermove', {
      clientX: 800,
      pointerId: 11,
    });
    expect(sidebar).toHaveStyle({ width: '380px' });

    // Primary pointer move still works and persists on pointerup
    dispatchPointerEvent(window, 'pointermove', {
      clientX: 960,
      pointerId: 10,
    });
    expect(sidebar).toHaveStyle({ width: '480px' });

    // Pointerup from unrelated pointerId 11 must not terminate pointer 10 drag
    dispatchPointerEvent(window, 'pointerup', {
      clientX: 800,
      pointerId: 11,
    });
    expect(handle).toHaveAttribute('data-resizing', 'true');

    // Primary pointerup completes drag and persists 480px
    dispatchPointerEvent(window, 'pointerup', {
      clientX: 960,
      pointerId: 10,
    });
    expect(handle).not.toHaveAttribute('data-resizing');
    expect(
      window.localStorage.getItem(DESKTOP_CHAT_SIDEBAR_STORAGE_KEY),
    ).toBe('480');
  });

  it('cleans up drag state and persists width on pointercancel and lostpointercapture', () => {
    render(<App />);
    const handle = screen.getByRole('separator', {
      name: 'AI 코치 사이드바 너비 조절',
    });
    const sidebar = screen.getByRole('complementary', {
      name: '우측 AI 코치 채팅 패널',
    });

    // 1. pointercancel
    dispatchPointerEvent(handle, 'pointerdown', { clientX: 1060, pointerId: 3 });
    dispatchPointerEvent(window, 'pointermove', { clientX: 1000, pointerId: 3 });
    expect(sidebar).toHaveStyle({ width: '440px' });
    dispatchPointerEvent(window, 'pointercancel', { clientX: 1000, pointerId: 3 });
    expect(handle).not.toHaveAttribute('data-resizing');
    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');
    expect(
      window.localStorage.getItem(DESKTOP_CHAT_SIDEBAR_STORAGE_KEY),
    ).toBe('440');

    // 2. lostpointercapture
    dispatchPointerEvent(handle, 'pointerdown', { clientX: 1000, pointerId: 4 });
    dispatchPointerEvent(handle, 'pointermove', { clientX: 950, pointerId: 4 });
    expect(sidebar).toHaveStyle({ width: '490px' });
    dispatchPointerEvent(handle, 'lostpointercapture', {
      clientX: 950,
      pointerId: 4,
    });
    expect(handle).not.toHaveAttribute('data-resizing');
    expect(
      window.localStorage.getItem(DESKTOP_CHAT_SIDEBAR_STORAGE_KEY),
    ).toBe('490');
  });

  it('cleans up body styles and listeners on unmount during drag, avoids premature cleanup on inline callback changes, and deduplicates bubbling pointermove', () => {
    const onResizeStart = vi.fn();
    const onResizePreview = vi.fn((next: number) => next);
    const onResizeEnd1 = vi.fn();
    const onResizeEnd2 = vi.fn();

    const { rerender, unmount } = render(
      <DesktopSidebarResizeHandle
        width={380}
        minWidth={300}
        maxWidth={680}
        isResizing={false}
        onResizeStart={onResizeStart}
        onResizePreview={onResizePreview}
        onResizeEnd={onResizeEnd1}
        onAdjustBy={vi.fn()}
        onReset={vi.fn()}
      />,
    );

    const handle = screen.getByRole('separator', {
      name: 'AI 코치 사이드바 너비 조절',
    });

    dispatchPointerEvent(handle, 'pointerdown', { clientX: 1060, pointerId: 5 });
    expect(onResizeStart).toHaveBeenCalledTimes(1);

    // Re-render with a fresh inline onResizeEnd callback while dragging must NOT end drag
    rerender(
      <DesktopSidebarResizeHandle
        width={380}
        minWidth={300}
        maxWidth={680}
        isResizing={true}
        onResizeStart={onResizeStart}
        onResizePreview={onResizePreview}
        onResizeEnd={onResizeEnd2}
        onAdjustBy={vi.fn()}
        onReset={vi.fn()}
      />,
    );
    expect(onResizeEnd1).not.toHaveBeenCalled();
    expect(onResizeEnd2).not.toHaveBeenCalled();

    // Bubbling pointermove on handle must invoke onResizePreview only ONCE (no duplicate window call)
    dispatchPointerEvent(handle, 'pointermove', { clientX: 1010, pointerId: 5 });
    expect(onResizePreview).toHaveBeenCalledTimes(1);
    expect(onResizePreview).toHaveBeenCalledWith(430);

    // Unmount mid-drag cleans up via latest ref callback
    unmount();
    expect(onResizeEnd2).toHaveBeenCalledTimes(1);
    expect(onResizeEnd2).toHaveBeenCalledWith(430, true);

    // Full App unmount mid-drag restores document.body cursor and userSelect
    const appRender = render(<App />);
    const appHandle = screen.getByRole('separator', {
      name: 'AI 코치 사이드바 너비 조절',
    });
    dispatchPointerEvent(appHandle, 'pointerdown', {
      clientX: 1060,
      pointerId: 9,
    });
    expect(document.body.style.cursor).toBe('col-resize');
    expect(document.body.style.userSelect).toBe('none');
    appRender.unmount();
    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');
  });

  it('preserves saved preferredWidth when dragging further left at the viewport clamp ceiling', () => {
    window.localStorage.setItem(DESKTOP_CHAT_SIDEBAR_STORAGE_KEY, '620');
    setViewportSize(1024, 768);

    render(<App />);

    const handle = screen.getByRole('separator', {
      name: 'AI 코치 사이드바 너비 조절',
    });
    const sidebar = screen.getByRole('complementary', {
      name: '우측 AI 코치 채팅 패널',
    });

    // Clamped to 384px at 1024px viewport while 620px remains preferred
    expect(sidebar).toHaveStyle({ width: '384px' });
    expect(handle).toHaveAttribute('aria-valuemax', '384');

    // Attempt to drag further left past the 384px ceiling
    dispatchPointerEvent(handle, 'pointerdown', { clientX: 640, pointerId: 12 });
    dispatchPointerEvent(window, 'pointermove', { clientX: 520, pointerId: 12 });
    dispatchPointerEvent(window, 'pointerup', { clientX: 520, pointerId: 12 });

    // LocalStorage preference must NOT be overwritten with 384px
    expect(
      window.localStorage.getItem(DESKTOP_CHAT_SIDEBAR_STORAGE_KEY),
    ).toBe('620');

    // Expanding viewport back to 1440px restores 620px intact
    act(() => {
      setViewportSize(1440, 900);
      window.dispatchEvent(new Event('resize'));
    });
    expect(sidebar).toHaveStyle({ width: '620px' });
  });

  it('disables sidebar and resize handle when CycleConsultView opens and stacks BottomSheet z-[60] above workout overlay and handle', () => {
    useWorkoutStore.getState().upsertDailyWorkoutPlan(SAMPLE_WORKOUT_PLAN);
    render(<App />);

    // Open workout overlay -> handle wrapper uses z-[51] above z-50 workout overlay
    fireEvent.click(screen.getByRole('button', { name: '오늘 운동 시작하기' }));
    const handle = screen.getByTestId('desktop-chat-sidebar-resize-handle');
    const handleWrapper = handle.parentElement!;
    expect(handleWrapper.className).toContain('z-[51]');

    // Open CycleConsultView from right ChatPanel -> sidebar & handle become inert/disabled and BottomSheet renders at z-[60]
    const sidebar = screen.getByRole('complementary', {
      name: '우측 AI 코치 채팅 패널',
    });
    fireEvent.click(within(sidebar).getByRole('button', { name: '사이클 상담' }));

    expect(sidebar).toHaveAttribute('aria-hidden', 'true');
    expect(handleWrapper).toHaveAttribute('aria-hidden', 'true');
    expect(handleWrapper.className).toContain('z-30');
    expect(handle).toHaveAttribute('tabindex', '-1');

    // Keyboard resize ignored while disabled
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
    expect(sidebar).toHaveStyle({ width: '380px' });

    // BottomSheet dialog content and overlay use z-[60] (above z-50 workout & z-[51] handle)
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('z-[60]');
  });
});
