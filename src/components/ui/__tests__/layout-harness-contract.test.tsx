import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { DashboardView } from '../../../features/dashboard';
import { DietView } from '../../../features/diet';
import { HubView } from '../../../features/hub';
import { TodayView } from '../../../features/today';
import { WorkoutHistoryView } from '../../../features/workout';
import {
  hubLocalClient,
  useHubDetectionStore,
} from '../../../services/hub-local-client';
import { useWorkoutStore } from '../../../store/workout-store';

const RAW_OVERFLOW_TOKEN_REGEX =
  /(?:^|\s)(?:[^\s]+:)*!?overflow-(?:x-|y-)?(?:auto|scroll)!?(?=\s|$)/;
const TRANSITION_ALL_TOKEN_REGEX =
  /(?:^|\s)(?:[^\s]+:)*!?transition-all!?(?=\s|$)/;
const BORDER_LEFT_TOKEN_REGEX =
  /(?:^|\s)(?:[^\s]+:)*!?border-l(?:-[^\s]+)?!?(?=\s|$)/;

function mockViewportMediaQuery(isDesktop: boolean) {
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

function getElementClassString(el: Element): string {
  return typeof (el as HTMLElement).className === 'string'
    ? (el as HTMLElement).className
    : (el.getAttribute('class') ?? '');
}

function assertFullHeightDesktopContract(container: HTMLElement, viewName: string) {
  const root = container.firstElementChild;
  expect(root, `${viewName} must render a root element`).not.toBeNull();
  expect(root).toHaveAttribute('data-layout-shell', 'full-height-page');
  expect(root?.tagName).toBe('MAIN');

  const rootClasses = getElementClassString(root!);
  expect(rootClasses, `${viewName} root must enforce lg:h-full`).toContain(
    'lg:h-full',
  );
  expect(rootClasses, `${viewName} root must enforce lg:min-h-0`).toContain(
    'lg:min-h-0',
  );
  expect(rootClasses, `${viewName} root must enforce lg:max-w-none`).toContain(
    'lg:max-w-none',
  );
  expect(rootClasses, `${viewName} root must enforce flex-col`).toContain(
    'flex-col',
  );

  const headerSlot = root!.querySelector('[data-layout-slot="header"]');
  expect(headerSlot, `${viewName} must render fixed header slot`).not.toBeNull();
  expect(getElementClassString(headerSlot!)).toContain('shrink-0');

  const bodySlot = root!.querySelector('[data-layout-slot="body"]');
  expect(bodySlot, `${viewName} must render expanding body slot`).not.toBeNull();
  const bodyClasses = getElementClassString(bodySlot!);
  expect(bodyClasses).toContain('flex-1');
  expect(bodyClasses).toContain('min-h-0');
  expect(bodyClasses).toContain('flex-col');

  // Verify no raw overflow-*-auto / overflow-*-scroll classes exist outside OverlayScrollArea
  const allElements = container.querySelectorAll('*');
  allElements.forEach((el) => {
    const className = getElementClassString(el);
    expect(
      RAW_OVERFLOW_TOKEN_REGEX.test(className),
      `${viewName} rendered forbidden raw overflow class "${className}" on <${el.tagName.toLowerCase()}>`,
    ).toBe(false);
    expect(
      TRANSITION_ALL_TOKEN_REGEX.test(className),
      `${viewName} rendered forbidden transition-all class`,
    ).toBe(false);
    expect(
      BORDER_LEFT_TOKEN_REGEX.test(className),
      `${viewName} rendered forbidden border-l / border-l-* class`,
    ).toBe(false);
  });
}

describe('DOM layout harness contract (Desktop FullHeightPage & OverlayScrollArea)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 29, 10, 0, 0));
    mockViewportMediaQuery(true);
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
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('enforces FullHeightPage shell and zero raw overflow classes on TodayView', () => {
    const { container } = render(
      <TodayView onOpenSettings={vi.fn()} onNavigateDiet={vi.fn()} />,
    );
    assertFullHeightDesktopContract(container, 'TodayView');
  });

  it('enforces FullHeightPage shell and zero raw overflow classes on DietView', () => {
    const { container } = render(<DietView onOpenSettings={vi.fn()} />);
    assertFullHeightDesktopContract(container, 'DietView');
  });

  it('enforces FullHeightPage shell and zero raw overflow classes on DashboardView', () => {
    const { container } = render(<DashboardView onOpenSettings={vi.fn()} />);
    assertFullHeightDesktopContract(container, 'DashboardView');
  });

  it('enforces FullHeightPage shell and zero raw overflow classes on HubView (disconnected & connected)', async () => {
    const disconnected = render(<HubView onOpenSettings={vi.fn()} />);
    assertFullHeightDesktopContract(disconnected.container, 'HubView(offline)');
    disconnected.unmount();

    const mockProviders = [
      {
        id: 'agy' as const,
        label: 'Antigravity',
        installed: true,
        executablePath: '/usr/local/bin/agy',
        isDefault: true,
      },
      {
        id: 'gemini' as const,
        label: 'Gemini CLI',
        installed: true,
        executablePath: '/usr/local/bin/gemini',
        isDefault: false,
      },
    ];

    vi.spyOn(hubLocalClient, 'getStatus').mockResolvedValue({
      relayUrl: 'https://relay.example.com',
      relayConnected: true,
      relayState: 'connected',
      lastSyncAt: '2026-12-29T01:00:00.000Z',
      lastPulledSeq: 12,
      hubDeviceId: 'hub-primary',
      totalSyncEvents: 12,
      pendingOutboundCount: 0,
      relayAuthError: null,
      lastSyncError: null,
      aiConfig: {
        provider: 'agy',
        model: null,
        customCommand: null,
        autoAiEnabled: true,
        debounceMs: 15000,
      },
      availableProviders: mockProviders,
      activeAiRun: null,
      lastAiRun: null,
    });
    vi.spyOn(hubLocalClient, 'getAiConfig').mockResolvedValue({
      config: {
        provider: 'agy',
        model: null,
        customCommand: null,
        autoAiEnabled: true,
        debounceMs: 15000,
      },
      availableProviders: mockProviders,
    });
    vi.spyOn(hubLocalClient, 'listAiRuns').mockResolvedValue({ runs: [] });
    vi.spyOn(hubLocalClient, 'listDevices').mockResolvedValue({ devices: [] });

    useHubDetectionStore.setState({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
      relayState: 'connected',
      aiProvider: 'agy',
    });

    const connected = render(<HubView onOpenSettings={vi.fn()} />);
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: '상태 새로고침' }),
      ).toBeEnabled();
    });
    assertFullHeightDesktopContract(connected.container, 'HubView(connected)');
  });

  it('enforces FullHeightPage shell and zero raw overflow classes on WorkoutHistoryView (populated & empty)', () => {
    const populated = render(<WorkoutHistoryView onGoToday={vi.fn()} />);
    assertFullHeightDesktopContract(
      populated.container,
      'WorkoutHistoryView(populated)',
    );
    populated.unmount();

    useWorkoutStore.getState().resetToLiveCleanState();
    const empty = render(<WorkoutHistoryView onGoToday={vi.fn()} />);
    assertFullHeightDesktopContract(empty.container, 'WorkoutHistoryView(empty)');
  });

  it('preserves mobile (< 1024px) 4-tab bottom navigation and FullHeightPage shell intact', () => {
    Object.defineProperty(window, 'innerWidth', {
      writable: true,
      configurable: true,
      value: 375,
    });
    mockViewportMediaQuery(false);
    const { container } = render(<App />);

    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    expect(within(nav).getByRole('button', { name: '오늘' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: '식단' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: 'AI 코치' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: '대시보드' })).toBeInTheDocument();
    expect(
      screen.queryByRole('separator', { name: 'AI 코치 사이드바 너비 조절' }),
    ).not.toBeInTheDocument();

    const shell = container.querySelector('[data-layout-shell="full-height-page"]');
    expect(shell).not.toBeNull();
  });

  it('enforces resizable desktop sidebar harness contract across 1440px and 1024px viewports', () => {
    window.localStorage.clear();
    Object.defineProperty(window, 'innerWidth', {
      writable: true,
      configurable: true,
      value: 1440,
    });
    mockViewportMediaQuery(true);

    const { container, unmount } = render(<App />);
    const main = container.querySelector('main');
    expect(main?.closest('.\\@container')).not.toBeNull();
    const handle = screen.getByRole('separator', {
      name: 'AI 코치 사이드바 너비 조절',
    });
    expect(handle).toHaveAttribute('aria-valuemin', '300');
    expect(handle).toHaveAttribute('aria-valuemax', '680');
    expect(handle).toHaveAttribute('aria-valuenow', '380');

    container.querySelectorAll('*').forEach((el) => {
      const className = getElementClassString(el);
      expect(RAW_OVERFLOW_TOKEN_REGEX.test(className)).toBe(false);
      expect(TRANSITION_ALL_TOKEN_REGEX.test(className)).toBe(false);
      expect(BORDER_LEFT_TOKEN_REGEX.test(className)).toBe(false);
    });
    unmount();

    Object.defineProperty(window, 'innerWidth', {
      writable: true,
      configurable: true,
      value: 1024,
    });
    const compact = render(<App />);
    const compactHandle = screen.getByRole('separator', {
      name: 'AI 코치 사이드바 너비 조절',
    });
    expect(compactHandle).toHaveAttribute('aria-valuemin', '300');
    expect(compactHandle).toHaveAttribute('aria-valuemax', '384');
    expect(compactHandle).toHaveAttribute('aria-valuenow', '380');
    compact.unmount();
  });
});
