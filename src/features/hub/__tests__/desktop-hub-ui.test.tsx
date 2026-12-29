import '@testing-library/jest-dom/vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { useToastStore } from '../../../components/ui';
import { useHubDetectionStore } from '../../../services/hub-local-client';
import { relaySyncManager } from '../../../services/relay-sync-manager';
import { useWorkoutStore } from '../../../store/workout-store';
import {
  buildPairingLink,
  copyTextToClipboard,
  DEFAULT_PUBLIC_APP_URL,
  HubView,
} from '../HubView';

function mockMatchMedia(desktop: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: desktop && query.includes('1024px'),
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

function assertCleanCopyAndStyling(root: HTMLElement) {
  const text = root.textContent ?? '';
  expect(text).not.toContain('\u00b7');
  expect(text).not.toContain('\u2014');
  expect(/\p{Extended_Pictographic}/u.test(text)).toBe(false);

  root.querySelectorAll('*').forEach((el) => {
    const className =
      typeof el.className === 'string'
        ? el.className
        : (el.getAttribute('class') ?? '');
    expect(className).not.toMatch(/\bborder-l-/);
    expect(className).not.toContain('transition-all');
  });
}

describe('Desktop responsive sidebar and Hub Management Console UI', () => {
  beforeEach(() => {
    mockMatchMedia(true);
    relaySyncManager.disconnect();
    useHubDetectionStore.getState().reset();
    useToastStore.getState().dismiss();
    useWorkoutStore.getState().resetToLiveCleanState();
  });

  afterEach(() => {
    cleanup();
    mockMatchMedia(false);
    relaySyncManager.disconnect();
    useHubDetectionStore.getState().reset();
    useToastStore.getState().dismiss();
    vi.restoreAllMocks();
  });

  it('renders desktop sidebar with 5 tabs and friendly empty state when local hub is absent', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('Not Found', { status: 404 }),
    );

    const { container } = render(<App />);

    const sidebar = screen.getByRole('complementary', {
      name: '데스크톱 사이드바',
    });
    const nav = within(sidebar).getByRole('navigation', { name: '주요 메뉴' });
    expect(
      within(nav).getByRole('button', { name: '오늘 타임라인' }),
    ).toBeInTheDocument();
    expect(
      within(nav).getByRole('button', { name: '식단 시간표' }),
    ).toBeInTheDocument();
    expect(
      within(nav).getByRole('button', { name: '운동 기록' }),
    ).toBeInTheDocument();
    expect(
      within(nav).getByRole('button', { name: '사이클과 신체' }),
    ).toBeInTheDocument();
    expect(
      within(nav).getByRole('button', { name: '허브 관리' }),
    ).toBeInTheDocument();

    fireEvent.click(within(nav).getByRole('button', { name: '허브 관리' }));

    expect(
      screen.getByText('이 기기에서는 데스크톱 허브가 실행 중이지 않아요'),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: '모바일 Relay 페어링 설정 열기' }),
    );
    expect(
      screen.getByRole('dialog', { name: '설정 및 데이터 관리' }),
    ).toBeInTheDocument();

    assertCleanCopyAndStyling(container);
  });

  it('auto-detects local hub and operates status, pairing code, device revoke, personal AI config/run, and run history without exposing claude', async () => {
    let devicesState = [
      {
        deviceId: 'hub-primary',
        role: 'hub',
        label: 'Mac 데스크톱 허브',
        createdAt: '2026-12-01T00:00:00.000Z',
        lastSeenAt: '2026-12-28T09:00:00.000Z',
        revokedAt: null as string | null,
      },
      {
        deviceId: 'mobile-galaxy-1',
        role: 'client',
        label: 'Galaxy S25',
        createdAt: '2026-12-02T00:00:00.000Z',
        lastSeenAt: '2026-12-28T08:55:00.000Z',
        revokedAt: null as string | null,
      },
    ];

    let aiConfigState = {
      provider: 'agy',
      model: null as string | null,
      customCommand: null as string[] | null,
      autoAiEnabled: true,
      debounceMs: 15000,
    };

    let runsState = [
      {
        id: 'airun_1',
        trigger: 'auto:workout_session',
        provider: 'agy',
        status: 'succeeded',
        startedAt: '2026-12-28T08:30:00.000Z',
        finishedAt: '2026-12-28T08:30:14.000Z',
        basedOnSeq: 41,
        producedPlanRevision: 'plan-1',
        producedCoachRevision: 'coach-1',
        errorMessage: null,
        summary: '상체 볼륨이 안정적으로 유지되고 있어요',
      },
    ];

    let syncNowCount = 0;
    let savedConfigPayload: Record<string, unknown> | null = null;
    let triggerRunCalled = false;
    const initialApiCalls = {
      status: 0,
      aiConfig: 0,
      aiRuns: 0,
      devices: 0,
    };

    const providersWithSneakyClaude = [
      {
        id: 'agy',
        label: 'Antigravity CLI (개인)',
        installed: true,
        executablePath: '/usr/local/bin/agy',
        isDefault: true,
      },
      {
        id: 'gemini',
        label: 'Gemini CLI (개인)',
        installed: true,
        executablePath: '/usr/local/bin/gemini',
        isDefault: false,
      },
      {
        id: 'codex',
        label: 'Codex CLI (개인)',
        installed: false,
        executablePath: null,
        isDefault: false,
      },
      {
        id: 'custom',
        label: '사용자 지정 CLI',
        installed: false,
        executablePath: null,
        isDefault: false,
      },
      {
        id: 'claude',
        label: 'Claude CLI',
        installed: true,
        executablePath: '/usr/local/bin/claude',
        isDefault: false,
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/health' && method === 'GET') {
        return new Response(
          JSON.stringify({
            ok: true,
            service: 'liftlog-hub',
            version: '0.1.0',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/api/status' && method === 'GET') {
        initialApiCalls.status += 1;
        return new Response(
          JSON.stringify({
            relayUrl: 'https://relay.example.workers.dev',
            relayConnected: true,
            relayState: 'connected',
            relayAuthError: null,
            lastSyncAt: '2026-12-28T09:00:00.000Z',
            lastSyncError: null,
            lastPulledSeq: 42,
            hubDeviceId: 'hub-primary',
            aiConfig: aiConfigState,
            availableProviders: providersWithSneakyClaude,
            activeAiRun: runsState.find((r) => r.status === 'running') ?? null,
            lastAiRun: runsState[0] ?? null,
            pendingOutboundCount: 0,
            totalSyncEvents: 42,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/api/sync/now' && method === 'POST') {
        syncNowCount += 1;
        return new Response(
          JSON.stringify({
            ok: true,
            pulledCount: 2,
            pushedCount: 1,
            latestSeq: 44,
            lastSyncAt: '2026-12-28T09:05:00.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/api/pairing/create' && method === 'POST') {
        return new Response(
          JSON.stringify({
            code: 'KL78MN',
            expiresAt: new Date(Date.now() + 295_000).toISOString(),
            relayUrl: 'https://relay.example.workers.dev',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/api/devices' && method === 'GET') {
        initialApiCalls.devices += 1;
        return new Response(JSON.stringify({ devices: devicesState }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.pathname === '/api/devices/revoke' && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { deviceId: string };
        devicesState = devicesState.map((d) =>
          d.deviceId === body.deviceId
            ? { ...d, revokedAt: '2026-12-28T09:06:00.000Z' }
            : d,
        );
        return new Response(
          JSON.stringify({
            deviceId: body.deviceId,
            revokedAt: '2026-12-28T09:06:00.000Z',
            closedSockets: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/api/ai/config' && method === 'GET') {
        initialApiCalls.aiConfig += 1;
        return new Response(
          JSON.stringify({
            config: aiConfigState,
            availableProviders: providersWithSneakyClaude,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/api/ai/config' && method === 'PUT') {
        savedConfigPayload = JSON.parse(String(init?.body)) as Record<
          string,
          unknown
        >;
        aiConfigState = {
          ...aiConfigState,
          ...(savedConfigPayload as Partial<typeof aiConfigState>),
        };
        return new Response(
          JSON.stringify({
            config: aiConfigState,
            availableProviders: providersWithSneakyClaude,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/api/ai/run' && method === 'POST') {
        triggerRunCalled = true;
        const newRun = {
          id: 'airun_2',
          trigger: 'manual',
          provider: aiConfigState.provider,
          status: 'succeeded',
          startedAt: '2026-12-28T09:07:00.000Z',
          finishedAt: '2026-12-28T09:07:08.000Z',
          basedOnSeq: 44,
          producedPlanRevision: 'plan-2',
          producedCoachRevision: 'coach-2',
          errorMessage: null,
          summary: '수동 실행으로 최신 코칭을 반영했어요',
        };
        runsState = [newRun, ...runsState];
        return new Response(
          JSON.stringify({
            accepted: true,
            status: 'running',
            activeAiRun: null,
          }),
          { status: 202, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/api/ai/runs' && method === 'GET') {
        initialApiCalls.aiRuns += 1;
        return new Response(JSON.stringify({ runs: runsState }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('Not Found', { status: 404 });
    });

    const { container } = render(<App />);

    // Wait for local hub detection in sidebar badge
    await waitFor(() => {
      expect(screen.getAllByText('Mac 허브 연결됨').length).toBeGreaterThanOrEqual(
        1,
      );
    });

    fireEvent.click(screen.getByRole('button', { name: '허브 관리' }));

    // 1. Hub Status Hero Card
    const statusCard = await screen.findByRole('region', { name: '허브 상태' });
    await waitFor(() => {
      expect(within(statusCard).getByText('42건')).toBeInTheDocument();
    });
    expect(within(statusCard).getByText('연결됨')).toBeInTheDocument();
    // M4: initial load invokes each of the 4 Hub endpoints exactly once (no duplicate refetch)
    expect(initialApiCalls).toEqual({
      status: 1,
      aiConfig: 1,
      aiRuns: 1,
      devices: 1,
    });

    fireEvent.click(
      within(statusCard).getByRole('button', { name: '지금 동기화' }),
    );
    await waitFor(() => {
      expect(syncNowCount).toBe(1);
    });

    // 2. Pairing Card: issue 6-digit code, display Relay URL, and offer 3 copy actions
    const copiedTexts: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (text: string) => {
          copiedTexts.push(text);
        }),
      },
    });

    const pairingCard = screen.getByRole('region', { name: '모바일 기기 페어링' });
    fireEvent.click(
      within(pairingCard).getByRole('button', { name: '6자리 코드 발급' }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('hub-pairing-code')).toHaveTextContent('KL78MN');
    });
    expect(screen.getByTestId('hub-pairing-relay-url')).toHaveTextContent(
      'https://relay.example.workers.dev',
    );
    expect(
      within(pairingCard).getByRole('button', { name: '코드 복사' }),
    ).toBeInTheDocument();
    expect(
      within(pairingCard).getByRole('button', { name: 'Relay 주소 복사' }),
    ).toBeInTheDocument();
    expect(
      within(pairingCard).getByRole('button', { name: '페어링 링크 복사' }),
    ).toBeInTheDocument();

    fireEvent.click(
      within(pairingCard).getByRole('button', { name: 'Relay 주소 복사' }),
    );
    fireEvent.click(
      within(pairingCard).getByRole('button', { name: '페어링 링크 복사' }),
    );
    await waitFor(() => {
      expect(copiedTexts).toHaveLength(2);
    });
    expect(copiedTexts[0]).toBe('https://relay.example.workers.dev');
    // H1: pairing link generated from loopback localhost uses public HTTPS app URL, never loopback
    expect(copiedTexts[1]).toMatch(/^https:\/\//);
    expect(copiedTexts[1]).not.toContain('localhost');
    expect(copiedTexts[1]).not.toContain('127.0.0.1');
    expect(copiedTexts[1]).toContain('code=KL78MN');

    // 3. Devices Card: list & 2-step revoke
    const devicesCard = screen.getByRole('region', { name: '연결된 기기 목록' });
    expect(within(devicesCard).getByText('Galaxy S25')).toBeInTheDocument();
    fireEvent.click(
      within(devicesCard).getByRole('button', { name: '연결 끊기' }),
    );
    fireEvent.click(
      within(devicesCard).getByRole('button', { name: '해제 확인' }),
    );
    await waitFor(() => {
      expect(within(devicesCard).getByText('해제됨')).toBeInTheDocument();
    });

    // 4. Personal AI Coach Runner: claude NEVER exposed; select gemini, set model, save, run
    const aiCard = screen.getByRole('region', { name: '개인 AI 코치 실행기' });
    expect(within(aiCard).queryByText(/claude/i)).not.toBeInTheDocument();
    expect(within(aiCard).getByText('Antigravity')).toBeInTheDocument();
    expect(within(aiCard).getByText('Gemini CLI')).toBeInTheDocument();

    fireEvent.click(within(aiCard).getByRole('button', { name: /Gemini CLI/ }));
    fireEvent.change(within(aiCard).getByLabelText('모델 이름 (선택)'), {
      target: { value: 'gemini-2.5-pro' },
    });
    fireEvent.click(within(aiCard).getByRole('button', { name: '설정 저장' }));

    await waitFor(() => {
      expect(savedConfigPayload).toEqual({
        provider: 'gemini',
        model: 'gemini-2.5-pro',
        autoAiEnabled: true,
        morningAutoEnabled: true,
        morningTimeHHMM: '06:30',
        morningScope: 'both',
      });
    });

    fireEvent.click(
      within(aiCard).getByRole('button', { name: 'AI 코칭 지금 실행' }),
    );
    await waitFor(() => {
      expect(triggerRunCalled).toBe(true);
    });

    // 5. Recent AI Run History Card shows both runs
    const historyCard = screen.getByRole('region', {
      name: '최근 AI 실행 이력',
    });
    await waitFor(() => {
      expect(
        within(historyCard).getByText('수동 실행으로 최신 코칭을 반영했어요'),
      ).toBeInTheDocument();
    });
    expect(
      within(historyCard).getByText('상체 볼륨이 안정적으로 유지되고 있어요'),
    ).toBeInTheDocument();

    assertCleanCopyAndStyling(container);
  });

  it('H1 & L3: buildPairingLink avoids loopback URLs and clipboard handles execCommand fallback and failure notice', async () => {
    // H1: 127.0.0.1 and localhost always resolve to public HTTPS app URL
    const fromLoopbackIp = buildPairingLink(
      'https://relay.example.workers.dev',
      'AB23CD',
      {
        location: {
          origin: 'http://127.0.0.1:4318',
          hostname: '127.0.0.1',
          pathname: '/',
        },
      },
    );
    expect(fromLoopbackIp).toBe(
      `${DEFAULT_PUBLIC_APP_URL}#pair?relay=${encodeURIComponent('https://relay.example.workers.dev')}&code=AB23CD`,
    );
    expect(fromLoopbackIp).not.toContain('127.0.0.1');

    const withCustomPublicUrl = buildPairingLink(
      'https://relay.example.workers.dev',
      'AB23CD',
      {
        location: {
          origin: 'http://localhost:4318',
          hostname: 'localhost',
          pathname: '/',
        },
        publicAppUrl: 'https://liftlog.example.app/',
      },
    );
    expect(withCustomPublicUrl).toBe(
      `https://liftlog.example.app/#pair?relay=${encodeURIComponent('https://relay.example.workers.dev')}&code=AB23CD`,
    );

    // L3: execCommand fallback succeeds when navigator.clipboard fails
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn().mockRejectedValue(new Error('denied')),
      },
    });
    const execCommandMock = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: execCommandMock,
    });
    expect(await copyTextToClipboard('AB23CD')).toBe(true);
    expect(execCommandMock).toHaveBeenCalledWith('copy');

    // L3: when both clipboard API and execCommand fail, HubView displays error notice
    execCommandMock.mockReturnValue(false);
    expect(await copyTextToClipboard('AB23CD')).toBe(false);

    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname === '/api/status') {
        return new Response(
          JSON.stringify({
            relayUrl: 'https://relay.example.workers.dev',
            relayConnected: true,
            relayState: 'connected',
            relayAuthError: null,
            lastSyncAt: null,
            lastSyncError: null,
            lastPulledSeq: 0,
            hubDeviceId: 'hub-primary',
            aiConfig: {
              provider: 'agy',
              model: null,
              customCommand: null,
              autoAiEnabled: true,
              debounceMs: 15000,
            },
            availableProviders: [],
            activeAiRun: null,
            lastAiRun: null,
            pendingOutboundCount: 0,
            totalSyncEvents: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/api/ai/config') {
        return new Response(
          JSON.stringify({
            config: {
              provider: 'agy',
              model: null,
              customCommand: null,
              autoAiEnabled: true,
              debounceMs: 15000,
            },
            availableProviders: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/api/ai/runs') {
        return new Response(JSON.stringify({ runs: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.pathname === '/api/devices') {
        return new Response(JSON.stringify({ devices: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.pathname === '/api/pairing/create') {
        return new Response(
          JSON.stringify({
            code: 'ZX98CV',
            expiresAt: new Date(Date.now() + 300_000).toISOString(),
            relayUrl: 'https://relay.example.workers.dev',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('Not Found', { status: 404 });
    });

    render(<HubView onOpenSettings={() => undefined} />);
    const pairingCard = await screen.findByRole('region', {
      name: '모바일 기기 페어링',
    });
    fireEvent.click(
      within(pairingCard).getByRole('button', { name: '6자리 코드 발급' }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('hub-pairing-code')).toHaveTextContent('ZX98CV');
    });

    fireEvent.click(
      within(pairingCard).getByRole('button', { name: '코드 복사' }),
    );
    await waitFor(() => {
      expect(
        within(pairingCard).getByText(
          '자동 복사에 실패했어요. 위의 6자리 코드를 직접 선택해 복사해 주세요.',
        ),
      ).toBeInTheDocument();
    });
  });
});
