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
import {
  clearGitHubSyncConfig,
} from '../../../services/github-sync-storage';
import { useHubDetectionStore } from '../../../services/hub-local-client';
import {
  relaySyncManager,
  useRelaySyncUiStore,
} from '../../../services/relay-sync-manager';
import {
  loadRelaySyncConfig,
  saveRelaySyncConfig,
} from '../../../services/relay-sync-storage';
import { useWorkoutStore } from '../../../store/workout-store';
import { SettingsDrawer } from '../SettingsDrawer';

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

describe('SettingsDrawer Relay pairing UI and pairing link prefill', () => {
  beforeEach(() => {
    relaySyncManager.disconnect();
    clearGitHubSyncConfig();
    useHubDetectionStore.getState().reset();
    useToastStore.getState().dismiss();
    useWorkoutStore.getState().resetToLiveCleanState();
    useRelaySyncUiStore.getState().setPendingPairingPrefill(null);
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    cleanup();
    relaySyncManager.disconnect();
    clearGitHubSyncConfig();
    useHubDetectionStore.getState().reset();
    useToastStore.getState().dismiss();
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  it('auto-uppercases 6-char pairing code, pairs cleanly, and switches to connected state with disconnect action', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.endsWith('/pair/claim') && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as {
          code: string;
          deviceId: string;
          label: string;
        };
        return new Response(
          JSON.stringify({
            deviceId: body.deviceId,
            role: 'client',
            deviceToken: 'tok_ui_paired_secret_1234567890',
            latestSeq: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('/sync/pull')) {
        return new Response(
          JSON.stringify({ events: [], latestSeq: 0, hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('/sync/push')) {
        const body = JSON.parse(String(init?.body)) as {
          events: Array<{ eventId: string }>;
        };
        return new Response(
          JSON.stringify({
            acceptedCount: body.events.length,
            duplicateCount: 0,
            latestSeq: body.events.length,
            events: body.events.map((e, i) => ({
              eventId: e.eventId,
              serverSeq: i + 1,
              duplicate: false,
            })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('/ws/ticket')) {
        return new Response(
          JSON.stringify({
            ticket: 'ws_ticket_ui_test_12345678',
            expiresAt: '2026-12-28T10:00:00.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response('Not Found', { status: 404 });
    });

    const { container } = render(
      <SettingsDrawer open onClose={() => undefined} />,
    );

    const relaySection = screen.getByLabelText('허브 연결 설정');
    const urlInput = within(relaySection).getByLabelText('Relay 주소');
    const codeInput = within(relaySection).getByLabelText('6자리 페어링 코드');
    const connectBtn = within(relaySection).getByRole('button', {
      name: '연결하기',
    });

    expect(connectBtn).toBeDisabled();

    fireEvent.change(urlInput, {
      target: { value: 'https://relay.example.workers.dev' },
    });
    // L2: formatted code with spaces and multiple hyphens is not truncated
    fireEvent.change(codeInput, {
      target: { value: 'ab - 23 - cd' },
    });

    expect(codeInput).toHaveValue('AB23CD');
    expect(connectBtn).toBeEnabled();

    fireEvent.click(connectBtn);

    await waitFor(() => {
      expect(
        within(relaySection).getByText(
          '데스크톱 허브와 연결하고 기존 기록 동기화를 마쳤어요.',
        ),
      ).toBeInTheDocument();
    });

    expect(loadRelaySyncConfig().deviceToken).toBe(
      'tok_ui_paired_secret_1234567890',
    );
    expect(
      within(relaySection).getByRole('button', { name: '지금 동기화' }),
    ).toBeInTheDocument();

    // Legacy GitHub section is organized inside collapsible summary
    expect(
      screen.getByText('고급 / 기존 GitHub 동기화'),
    ).toBeInTheDocument();

    assertCleanCopyAndStyling(container);

    // Disconnect clears local Relay token
    fireEvent.click(
      within(relaySection).getByRole('button', { name: '연결 해제' }),
    );
    expect(loadRelaySyncConfig().deviceToken).toBe('');
    expect(
      within(relaySection).getByRole('button', { name: '연결하기' }),
    ).toBeInTheDocument();
  });

  it('prefills Relay URL and 6-char code from #pair link and strips sensitive params from URL without auto-claiming', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('Not Found', { status: 404 }));

    window.history.replaceState(
      null,
      '',
      '/#pair?relay=https%3A%2F%2Frelay.example.workers.dev&code=xy78zw',
    );

    render(<App />);

    const dialog = await screen.findByRole('dialog', {
      name: '설정 및 데이터 관리',
    });
    const relaySection = within(dialog).getByLabelText('허브 연결 설정');

    expect(within(relaySection).getByLabelText('Relay 주소')).toHaveValue(
      'https://relay.example.workers.dev',
    );
    expect(within(relaySection).getByLabelText('6자리 페어링 코드')).toHaveValue(
      'XY78ZW',
    );
    // M3: external pairing link confirmation notice displayed
    expect(
      within(relaySection).getByText(
        '외부 페어링 링크에서 입력된 주소예요. 본인의 Relay 도메인이 맞는지 확인한 뒤 연결해 주세요.',
      ),
    ).toBeInTheDocument();

    // Pairing params stripped immediately from URL
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('');

    // Must NOT auto-claim /pair/claim without explicit user tap
    const claimedAutomatically = fetchSpy.mock.calls.some((call) =>
      String(call[0]).includes('/pair/claim'),
    );
    expect(claimedAutomatically).toBe(false);

    assertCleanCopyAndStyling(document.body);
  });

  it('M3: strips invalid pairing params from URL and guards already-paired devices from link overwrite', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('Not Found', { status: 404 }),
    );

    // 1. Invalid pairing link parameters are stripped even when parse fails
    window.history.replaceState(
      null,
      '',
      '/#pair?relay=http%3A%2F%2Fevil.example.com&code=',
    );
    render(<App />);
    await waitFor(() => {
      expect(window.location.hash).toBe('');
      expect(window.location.search).toBe('');
    });
    cleanup();

    // 2. Already paired device opening a pairing link must NOT overwrite current config
    saveRelaySyncConfig({
      relayUrl: 'https://my-hub.example.workers.dev',
      deviceId: 'dev_existing_001',
      deviceToken: 'tok_existing_device_1234567890',
      deviceName: '기존 스마트폰',
      pairedAt: '2026-12-28T08:00:00.000Z',
      enabled: true,
    });
    useRelaySyncUiStore.getState().syncFromStorage();

    window.history.replaceState(
      null,
      '',
      '/#pair?relay=https%3A%2F%2Fother.example.workers.dev&code=AB23CD',
    );

    render(<App />);
    const dialog = await screen.findByRole('dialog', {
      name: '설정 및 데이터 관리',
    });
    const relaySection = within(dialog).getByLabelText('허브 연결 설정');

    expect(
      within(relaySection).getByText(
        '이미 다른 허브에 연결되어 있어요. 새 링크로 바꾸려면 먼저 연결을 해제해 주세요.',
      ),
    ).toBeInTheDocument();
    expect(loadRelaySyncConfig().relayUrl).toBe(
      'https://my-hub.example.workers.dev',
    );
    expect(window.location.hash).toBe('');

    assertCleanCopyAndStyling(document.body);
  });

  it('H1 (App integration with useRelayAutoSync mounted): preserves past server profile_snapshot and avoids duplicate /sync/pull and /ws/ticket during pairing', async () => {
    let pullCalls = 0;
    let ticketCalls = 0;
    const pushedEntityTypes: string[] = [];

    const serverProfileEvent = {
      serverSeq: 1,
      eventId: 'evt_srv_profile_app_01',
      deviceId: 'other-phone',
      entityType: 'profile_snapshot',
      entityKey: 'current',
      payload: {
        schemaVersion: 1,
        isDemoMode: false,
        programId: useWorkoutStore.getState().programId,
        currentCycleWeek: 4,
        userProfile: {
          heightCm: 180,
          weightKg: 86.0,
          bodyFatPct: 15.0,
          baseOneRm: {
            bench: 125,
            squat: 175,
            deadlift: 210,
            ohp: 80,
          },
        },
        trainingGoal: useWorkoutStore.getState().trainingGoal,
      },
      deleted: false,
      clientUpdatedAt: '2026-12-20T00:00:00.000Z',
      receivedAt: '2026-12-20T00:00:01.000Z',
    };

    const origWebSocket = globalThis.WebSocket;
    class MockAppWebSocket {
      readyState = 0;
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
      send = vi.fn();
      close = vi.fn();
      constructor() {}
    }
    Object.defineProperty(globalThis, 'WebSocket', {
      configurable: true,
      writable: true,
      value: MockAppWebSocket,
    });

    try {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url.endsWith('/pair/claim') && method === 'POST') {
          const body = JSON.parse(String(init?.body)) as { deviceId: string };
          return new Response(
            JSON.stringify({
              deviceId: body.deviceId,
              role: 'client',
              deviceToken: 'tok_app_integration_secret_12345',
              latestSeq: 1,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (url.includes('/sync/pull')) {
          pullCalls += 1;
          const after = Number(new URL(url).searchParams.get('after') ?? '0');
          return new Response(
            JSON.stringify({
              events: after < 1 ? [serverProfileEvent] : [],
              latestSeq: 1,
              hasMore: false,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (url.includes('/sync/push')) {
          const body = JSON.parse(String(init?.body)) as {
            events: Array<{ eventId: string; entityType: string }>;
          };
          pushedEntityTypes.push(...body.events.map((e) => e.entityType));
          return new Response(
            JSON.stringify({
              acceptedCount: body.events.length,
              duplicateCount: 0,
              latestSeq: 2,
              events: body.events.map((e, i) => ({
                eventId: e.eventId,
                serverSeq: 2 + i,
                duplicate: false,
              })),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (url.includes('/ws/ticket')) {
          ticketCalls += 1;
          return new Response(
            JSON.stringify({
              ticket: `ws_ticket_app_int_${ticketCalls}_abcdef`,
              expiresAt: '2026-12-28T11:00:00.000Z',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        return new Response('Not Found', { status: 404 });
      });

      render(<App />);

      fireEvent.click(screen.getByRole('button', { name: '설정 열기' }));
      const dialog = screen.getByRole('dialog', { name: '설정 및 데이터 관리' });
      const relaySection = within(dialog).getByLabelText('허브 연결 설정');

      fireEvent.change(within(relaySection).getByLabelText('Relay 주소'), {
        target: { value: 'https://relay.example.workers.dev' },
      });
      fireEvent.change(
        within(relaySection).getByLabelText('6자리 페어링 코드'),
        { target: { value: 'AB23CD' } },
      );
      fireEvent.click(
        within(relaySection).getByRole('button', { name: '연결하기' }),
      );

      await waitFor(() => {
        expect(
          within(relaySection).getByText(
            '데스크톱 허브와 연결하고 기존 기록 동기화를 마쳤어요.',
          ),
        ).toBeInTheDocument();
      });

      // Allow React effects after bumpConfigVersion() to settle
      await new Promise((r) => setTimeout(r, 30));

      // Server's past profile_snapshot must be preserved and NEVER overwritten by default profile
      expect(useWorkoutStore.getState().userProfile.baseOneRm.squat).toBe(175);
      expect(useWorkoutStore.getState().userProfile.weightKg).toBe(86.0);
      expect(pushedEntityTypes).not.toContain('profile_snapshot');
      // Zero duplicate /sync/pull or /ws/ticket requests from useRelayAutoSync
      expect(pullCalls).toBe(1);
      expect(ticketCalls).toBe(1);
    } finally {
      Object.defineProperty(globalThis, 'WebSocket', {
        configurable: true,
        writable: true,
        value: origWebSocket,
      });
    }
  });
});
