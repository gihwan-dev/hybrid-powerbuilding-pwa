import {
  SecretPayloadError,
  type AiCoachReport,
  type AiPlan,
  type StoredSyncEvent,
  type SyncEventInput,
} from '@liftlog/sync-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkoutStore, STORAGE_KEY } from '../../store/workout-store';
import {
  createHubLocalClient,
  SYNC_HUB_AI_TIMEOUT_MS,
} from '../hub-local-client';
import {
  createRelaySyncClient,
  RelaySyncError,
  WS_CLOSE_CODE_REVOKED,
  WS_CLOSE_CODE_TOKEN_ROTATED,
} from '../relay-sync-client';
import {
  coalescePendingEvents,
  createRelaySyncManager,
  shouldIncomingEventWin,
  type RelaySyncUiState,
  type RelayWebSocketLike,
} from '../relay-sync-manager';
import {
  isRelaySyncConfigured,
  loadRelaySyncConfig,
  parsePairingLinkParams,
  RELAY_SYNC_CONFIG_KEY,
  validateRelayUrl,
} from '../relay-sync-storage';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

class FakeRelayWebSocket implements RelayWebSocketLike {
  static instances: FakeRelayWebSocket[] = [];
  readyState = 0;
  readonly url: string;
  readonly sent: string[] = [];
  closed = false;

  private listeners = {
    open: new Set<() => void>(),
    message: new Set<(e: { data: unknown }) => void>(),
    close: new Set<(e?: { code?: number; reason?: string }) => void>(),
    error: new Set<(e: unknown) => void>(),
  };

  constructor(url: string) {
    this.url = url;
    FakeRelayWebSocket.instances.push(this);
  }

  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(
    type: 'message',
    listener: (e: { data: unknown }) => void,
  ): void;
  addEventListener(
    type: 'close',
    listener: (e?: { code?: number; reason?: string }) => void,
  ): void;
  addEventListener(type: 'error', listener: (e: unknown) => void): void;
  addEventListener(
    type: keyof FakeRelayWebSocket['listeners'],
    listener: never,
  ): void {
    (this.listeners[type] as Set<unknown>).add(listener);
  }

  removeEventListener(type: 'open', listener: () => void): void;
  removeEventListener(
    type: 'message',
    listener: (e: { data: unknown }) => void,
  ): void;
  removeEventListener(
    type: 'close',
    listener: (e?: { code?: number; reason?: string }) => void,
  ): void;
  removeEventListener(type: 'error', listener: (e: unknown) => void): void;
  removeEventListener(
    type: keyof FakeRelayWebSocket['listeners'],
    listener: never,
  ): void {
    (this.listeners[type] as Set<unknown>).delete(listener);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closed = true;
    this.readyState = 3;
    for (const fn of [...this.listeners.close]) fn({ code, reason });
  }

  emitOpen(): void {
    this.readyState = 1;
    for (const fn of [...this.listeners.open]) fn();
  }

  emitMessage(data: unknown): void {
    const serialized = typeof data === 'string' ? data : JSON.stringify(data);
    for (const fn of [...this.listeners.message]) fn({ data: serialized });
  }

  emitServerClose(code: number = 1006, reason: string = ''): void {
    this.readyState = 3;
    for (const fn of [...this.listeners.close]) fn({ code, reason });
  }
}

const SAMPLE_AI_PLAN: AiPlan = {
  schemaVersion: 1,
  revision: 'plan-rev-relay-01',
  generatedAt: '2026-12-28T08:00:00.000Z',
  basedOnLogDate: '2026-12-27',
  summary: '허브에서 계산한 스쿼트 중량 조정안이에요',
  sessionOverrides: [],
};

const SAMPLE_AI_COACH: AiCoachReport = {
  schemaVersion: 1,
  revision: 'coach-rev-relay-01',
  generatedAt: '2026-12-28T08:00:00.000Z',
  basedOnLogDate: '2026-12-27',
  headline: '회복 컨디션이 좋아요',
  sections: {
    training: '상체와 하체 볼륨 균형이 안정적이에요.',
    recovery: '수면 리듬이 잘 유지되고 있어요.',
    nextFocus: '다음 세션은 탑세트 집중도를 높여요.',
  },
  actionItems: ['워밍업을 충분히 진행해요'],
  handledRequestIds: [],
  replyToRequests: [],
};

afterEach(() => {
  FakeRelayWebSocket.instances = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Relay sync storage, URL validation, secret guard, and pairing link parsing', () => {
  it('allows https:// and loopback http:// URLs and rejects insecure remote http:// or credentials', () => {
    expect(validateRelayUrl('https://relay.example.workers.dev/').ok).toBe(true);
    expect(validateRelayUrl('http://127.0.0.1:8787').ok).toBe(true);
    expect(validateRelayUrl('http://localhost:4318/').ok).toBe(true);

    expect(validateRelayUrl('http://relay.example.com').ok).toBe(false);
    expect(validateRelayUrl('https://user:pass@relay.example.com').ok).toBe(false);
    expect(validateRelayUrl('javascript:alert(1)').ok).toBe(false);
    expect(validateRelayUrl('').ok).toBe(false);
    // L1: reject query strings, hash fragments, and trailing empty ? or #
    expect(validateRelayUrl('https://relay.example.workers.dev?foo=1').ok).toBe(
      false,
    );
    expect(validateRelayUrl('https://relay.example.workers.dev#frag').ok).toBe(
      false,
    );
    expect(validateRelayUrl('https://relay.example.workers.dev?').ok).toBe(
      false,
    );
    expect(validateRelayUrl('https://relay.example.workers.dev#').ok).toBe(
      false,
    );
    expect(validateRelayUrl('http://127.0.0.1:8787?debug=1').ok).toBe(false);
    expect(validateRelayUrl('http://127.0.0.1:8787?').ok).toBe(false);
    expect(validateRelayUrl('http://127.0.0.1:8787#').ok).toBe(false);
  });

  it('parses hash and query pairing links safely', () => {
    expect(
      parsePairingLinkParams({
        hash: '#pair?relay=https%3A%2F%2Frelay.example.workers.dev&code=ab-23 cd',
        search: '',
      }),
    ).toEqual({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'AB23CD',
    });

    expect(
      parsePairingLinkParams({
        hash: '',
        search: '?pair=1&relay=http://127.0.0.1:8787&code=xy78zw',
      }),
    ).toEqual({
      relayUrl: 'http://127.0.0.1:8787',
      code: 'XY78ZW',
    });

    // Rejects remote http:// in pairing link
    expect(
      parsePairingLinkParams({
        hash: '#pair?relay=http://evil.example.com&code=AB23CD',
      }),
    ).toEqual({
      code: 'AB23CD',
    });
  });

  it('blocks secret payloads and hub-only entity types before sending network requests', async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const client = createRelaySyncClient(fetchSpy);
    const config = {
      relayUrl: 'https://relay.example.workers.dev',
      deviceId: 'dev_mobile_001',
      deviceToken: 'tok_mobile_secret_1234567890abcdef',
      deviceName: 'Galaxy',
      pairedAt: '2026-12-28T08:00:00.000Z',
      enabled: true,
    };

    // Single ownership: client cannot push ai_plan or ai_coach
    await expect(
      client.pushEvents(config, [
        {
          eventId: 'evt_illegal_ai_plan_1',
          entityType: 'ai_plan',
          entityKey: 'current',
          payload: { revision: 'x' },
          clientUpdatedAt: '2026-12-28T08:00:00.000Z',
        },
      ]),
    ).rejects.toThrow(RelaySyncError);

    await expect(
      client.pushEvents(config, [
        {
          eventId: 'evt_illegal_ai_coach_1',
          entityType: 'ai_coach',
          entityKey: 'current',
          payload: { revision: 'x' },
          clientUpdatedAt: '2026-12-28T08:00:00.000Z',
        },
      ]),
    ).rejects.toThrow(RelaySyncError);

    // Secret guard: assertNoSecretKeysInPayload rejects secret keys and token prefixes
    await expect(
      client.pushEvents(config, [
        {
          eventId: 'evt_secret_leak_001',
          entityType: 'coach_request',
          entityKey: 'req-1',
          payload: {
            id: 'req-1',
            deviceToken: 'tok_leak_1234567890',
          },
          clientUpdatedAt: '2026-12-28T08:00:00.000Z',
        },
      ]),
    ).rejects.toThrow(SecretPayloadError);

    await expect(
      client.pushEvents(config, [
        {
          eventId: 'evt_secret_pat_002',
          entityType: 'coach_request',
          entityKey: 'req-2',
          payload: {
            id: 'req-2',
            note: 'github_pat_1234567890abcdef',
          },
          clientUpdatedAt: '2026-12-28T08:00:00.000Z',
        },
      ]),
    ).rejects.toThrow(SecretPayloadError);

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('Relay sync manager: pairing, ownership merge, offline coalescing, WS & auth revocation', () => {
  it('pairs device, pulls full history + AI outputs, pushes local-only records, and isolates deviceToken from Zustand & JSON backup', async () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();

    // Seed a local record before pairing
    store.getState().logF45Session({
      dateISO: '2026-12-27',
      classTitle: 'HIIT 인터벌',
      rpe: 8,
      lowerBodyImpact: 'medium',
    });

    const serverEvents: StoredSyncEvent[] = [
      {
        serverSeq: 1,
        eventId: 'evt_hub_ai_plan_001',
        deviceId: 'hub-primary',
        entityType: 'ai_plan',
        entityKey: 'current',
        payload: SAMPLE_AI_PLAN as unknown as Record<string, unknown>,
        deleted: false,
        clientUpdatedAt: '2026-12-28T08:00:00.000Z',
        receivedAt: '2026-12-28T08:00:01.000Z',
      },
      {
        serverSeq: 2,
        eventId: 'evt_hub_ai_coach_001',
        deviceId: 'hub-primary',
        entityType: 'ai_coach',
        entityKey: 'current',
        payload: SAMPLE_AI_COACH as unknown as Record<string, unknown>,
        deleted: false,
        clientUpdatedAt: '2026-12-28T08:00:00.000Z',
        receivedAt: '2026-12-28T08:00:02.000Z',
      },
    ];
    let nextSeq = 3;
    const pushedEventsLog: SyncEventInput[] = [];
    const deviceToken = 'tok_mobile_isolated_secret_9876543210';

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/pair/claim' && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as {
          code: string;
          deviceId: string;
          label: string;
        };
        expect(body.code).toBe('AB23CD');
        expect(body.label).toBe('내 스마트폰');
        return new Response(
          JSON.stringify({
            deviceId: body.deviceId,
            role: 'client',
            deviceToken,
            latestSeq: 2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/sync/pull' && method === 'GET') {
        const after = Number(url.searchParams.get('after') ?? '0');
        const matching = serverEvents.filter((e) => e.serverSeq > after);
        return new Response(
          JSON.stringify({
            events: matching,
            latestSeq: nextSeq - 1,
            hasMore: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/sync/push' && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as {
          events: SyncEventInput[];
        };
        pushedEventsLog.push(...body.events);
        const acks = body.events.map((ev) => ({
          eventId: ev.eventId,
          serverSeq: nextSeq++,
          duplicate: false,
        }));
        return new Response(
          JSON.stringify({
            acceptedCount: acks.length,
            duplicateCount: 0,
            latestSeq: nextSeq - 1,
            events: acks,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/ws/ticket' && method === 'POST') {
        return new Response(
          JSON.stringify({
            ticket: 'ws_ticket_pair_00001111',
            expiresAt: '2026-12-28T08:01:00.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response('{}', { status: 404 });
    };

    const uiPatches: Partial<RelaySyncUiState>[] = [];
    const manager = createRelaySyncManager({
      store,
      storage,
      client: createRelaySyncClient(fetchImpl),
      WebSocketImpl: FakeRelayWebSocket,
      onUiPatch: (patch) => uiPatches.push(patch),
      nowMs: () => Date.parse('2026-12-28T08:05:00.000Z'),
    });

    const pairRes = await manager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'ab 23 cd',
      deviceName: '내 스마트폰',
    });

    expect(pairRes.ok).toBe(true);
    expect(pairRes.pulledCount).toBe(2);
    expect(pairRes.pushedCount).toBeGreaterThanOrEqual(2);

    // Hub AI outputs applied to Zustand store
    expect(store.getState().aiPlan?.revision).toBe('plan-rev-relay-01');
    expect(store.getState().aiCoachReport?.revision).toBe('coach-rev-relay-01');

    // Local-only f45_session and profile_snapshot were pushed, NEVER ai_plan or ai_coach
    const pushedTypes = pushedEventsLog.map((e) => e.entityType);
    expect(pushedTypes).toContain('f45_session');
    expect(pushedTypes).toContain('profile_snapshot');
    expect(pushedTypes).not.toContain('ai_plan');
    expect(pushedTypes).not.toContain('ai_coach');

    // Strict secret isolation: deviceToken only in RELAY_SYNC_CONFIG_KEY, NEVER in Zustand, backup, UI state, or push payloads
    expect(storage.getItem(RELAY_SYNC_CONFIG_KEY)).toContain(deviceToken);
    expect(storage.getItem(STORAGE_KEY) ?? '').not.toContain(deviceToken);
    expect(store.getState().exportBackupJson()).not.toContain(deviceToken);
    expect(JSON.stringify(uiPatches)).not.toContain(deviceToken);
    expect(JSON.stringify(pushedEventsLog)).not.toContain(deviceToken);

    manager.disconnect();
  });

  it('protects newer local records from older remote events via Date.parse and coalesces offline edits', async () => {
    expect(
      shouldIncomingEventWin(
        '2026-12-28T08:00:00.000Z',
        '2026-12-28T09:00:00.000Z',
      ),
    ).toBe(false);
    expect(
      shouldIncomingEventWin(
        '2026-12-28T10:00:00.000Z',
        '2026-12-28T09:00:00.000Z',
      ),
    ).toBe(true);

    // Coalescing keeps latest edit per entityType:entityKey
    const coalesced = coalescePendingEvents(
      [
        {
          eventId: 'evt_body_001',
          entityType: 'body_checkin',
          entityKey: '2026-12-28',
          payload: { dateISO: '2026-12-28', bodyCheckIn: { weightKg: 80.5 } },
          clientUpdatedAt: '2026-12-28T08:00:00.000Z',
        },
      ],
      [
        {
          eventId: 'evt_body_002',
          entityType: 'body_checkin',
          entityKey: '2026-12-28',
          payload: { dateISO: '2026-12-28', bodyCheckIn: { weightKg: 80.2 } },
          clientUpdatedAt: '2026-12-28T08:05:00.000Z',
        },
      ],
    );
    expect(coalesced).toHaveLength(1);
    expect(coalesced[0]?.eventId).toBe('evt_body_002');

    // Pull conflict protection: newer local body_checkin must NOT be overwritten by older remote event
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();

    let nowMs = Date.parse('2026-12-28T10:00:00.000Z');
    let online = false;

    const remoteEvents: StoredSyncEvent[] = [
      {
        serverSeq: 10,
        eventId: 'evt_old_checkin',
        deviceId: 'other-phone',
        entityType: 'body_checkin',
        entityKey: '2026-12-28',
        payload: {
          dateISO: '2026-12-28',
          updatedAt: '2026-12-28T07:00:00.000Z',
          bodyCheckIn: { weightKg: 99.9 },
          jointPain: [],
        },
        deleted: false,
        clientUpdatedAt: '2026-12-28T07:00:00.000Z',
        receivedAt: '2026-12-28T07:00:01.000Z',
      },
    ];

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname === '/pair/claim') {
        const body = JSON.parse(String(init?.body)) as { deviceId: string };
        return new Response(
          JSON.stringify({
            deviceId: body.deviceId,
            role: 'client',
            deviceToken: 'tok_conflict_test_1234567890',
            latestSeq: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/pull') {
        const after = Number(url.searchParams.get('after') ?? '0');
        const list = remoteEvents.filter((e) => e.serverSeq > after);
        return new Response(
          JSON.stringify({ events: list, latestSeq: 10, hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/push') {
        const body = JSON.parse(String(init?.body)) as { events: SyncEventInput[] };
        return new Response(
          JSON.stringify({
            acceptedCount: body.events.length,
            duplicateCount: 0,
            latestSeq: 11,
            events: body.events.map((e, i) => ({
              eventId: e.eventId,
              serverSeq: 11 + i,
              duplicate: false,
            })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const manager = createRelaySyncManager({
      store,
      storage,
      client: createRelaySyncClient(fetchImpl),
      WebSocketImpl: null,
      nowMs: () => nowMs,
      isOnline: () => online,
      onUiPatch: () => {},
    });

    // Save local body check-in with newer timestamp 2026-12-28T10:00:00Z
    vi.setSystemTime(new Date(nowMs));
    store.getState().saveBodyCheckIn({
      dateISO: '2026-12-28',
      bodyCheckIn: { weightKg: 78.4 },
    });

    online = true;
    await manager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'CD34EF',
    });

    // Older remote weight (99.9kg at 07:00Z) must NOT overwrite newer local weight (78.4kg at 10:00Z)
    expect(
      store.getState().bodyCheckInLogs['2026-12-28']?.bodyCheckIn?.weightKg,
    ).toBe(78.4);

    // Offline edit queues cleanly without touching remote until online
    online = false;
    nowMs = Date.parse('2026-12-28T11:00:00.000Z');
    store.getState().saveBodyCheckIn({
      dateISO: '2026-12-28',
      bodyCheckIn: { weightKg: 78.1 },
    });
    const offlineRes = await manager.syncNow();
    expect(offlineRes.skipped).toBe(true);
    expect(manager.getPendingEvents().length).toBeGreaterThanOrEqual(1);

    // Back online flushes pending queue
    online = true;
    const onlineRes = await manager.syncNow();
    expect(onlineRes.ok).toBe(true);
    expect(manager.getPendingEvents()).toHaveLength(0);

    manager.disconnect();
  });

  it('pulls immediately on WS sync_available and stops reconnecting permanently on 401/403 or WS close 4001/4002', async () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();

    let remoteSeq = 0;
    const remoteEvents: StoredSyncEvent[] = [];
    let ticketCalls = 0;

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname === '/pair/claim') {
        const body = JSON.parse(String(init?.body)) as { deviceId: string };
        return new Response(
          JSON.stringify({
            deviceId: body.deviceId,
            role: 'client',
            deviceToken: 'tok_ws_live_secret_1234567890',
            latestSeq: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/pull') {
        const after = Number(url.searchParams.get('after') ?? '0');
        const list = remoteEvents.filter((e) => e.serverSeq > after);
        return new Response(
          JSON.stringify({ events: list, latestSeq: remoteSeq, hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/push') {
        const body = JSON.parse(String(init?.body)) as { events: SyncEventInput[] };
        return new Response(
          JSON.stringify({
            acceptedCount: body.events.length,
            duplicateCount: 0,
            latestSeq: ++remoteSeq,
            events: body.events.map((e) => ({
              eventId: e.eventId,
              serverSeq: remoteSeq,
              duplicate: false,
            })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/ws/ticket') {
        ticketCalls += 1;
        return new Response(
          JSON.stringify({
            ticket: `ws_ticket_live_${ticketCalls}_abcdef`,
            expiresAt: '2026-12-28T09:00:00.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    let lastConnectionState: RelaySyncUiState['connectionState'] = 'disconnected';
    const manager = createRelaySyncManager({
      store,
      storage,
      client: createRelaySyncClient(fetchImpl),
      WebSocketImpl: FakeRelayWebSocket,
      reconnectDelaysMs: [20, 40],
      onUiPatch: (patch) => {
        if (patch.connectionState) {
          lastConnectionState = patch.connectionState;
        }
      },
    });

    await manager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'EF45GH',
    });

    // Wait for WS ticket -> FakeRelayWebSocket creation
    await new Promise((r) => setTimeout(r, 20));
    expect(FakeRelayWebSocket.instances).toHaveLength(1);
    const ws1 = FakeRelayWebSocket.instances[0]!;
    expect(ws1.url).toMatch(/^wss:\/\/relay\.example\.workers\.dev\/ws\?ticket=/);
    ws1.emitOpen();
    expect(lastConnectionState).toBe('connected');

    // Hub pushes new ai_coach and Relay broadcasts sync_available -> immediate pull updates store
    remoteSeq += 1;
    remoteEvents.push({
      serverSeq: remoteSeq,
      eventId: 'evt_live_coach_push',
      deviceId: 'hub-primary',
      entityType: 'ai_coach',
      entityKey: 'current',
      payload: SAMPLE_AI_COACH as unknown as Record<string, unknown>,
      deleted: false,
      clientUpdatedAt: '2026-12-28T08:15:00.000Z',
      receivedAt: '2026-12-28T08:15:01.000Z',
    });
    ws1.emitMessage({
      type: 'sync_available',
      latestSeq: remoteSeq,
      originDeviceId: 'hub-primary',
    });

    await new Promise((r) => setTimeout(r, 30));
    expect(store.getState().aiCoachReport?.revision).toBe('coach-rev-relay-01');
    // Remote Relay pull must NOT dirty GitHub sync flags (prevents cross-sync loops)
    expect(store.getState().syncMeta.profileDirty).toBe(false);
    expect(store.getState().syncMeta.pendingLogDates).toEqual([]);

    // WS close 4001 (revoked) must halt reconnects permanently and clear deviceToken
    ws1.emitServerClose(WS_CLOSE_CODE_REVOKED, 'revoked');
    expect(lastConnectionState).toBe('reauth_required');
    expect(loadRelaySyncConfig(storage).deviceToken).toBe('');
    expect(loadRelaySyncConfig(storage).enabled).toBe(false);

    await new Promise((r) => setTimeout(r, 90));
    expect(FakeRelayWebSocket.instances).toHaveLength(1);
    expect(ticketCalls).toBe(1);

    // Also verify WS close 4002 (token rotated) triggers reauth_required without retrying
    await manager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'EF45GH',
    });
    await new Promise((r) => setTimeout(r, 20));
    const ws2 = FakeRelayWebSocket.instances[1]!;
    ws2.emitOpen();
    ws2.emitServerClose(WS_CLOSE_CODE_TOKEN_ROTATED, 'token_rotated');
    expect(lastConnectionState).toBe('reauth_required');
    await new Promise((r) => setTimeout(r, 90));
    expect(FakeRelayWebSocket.instances).toHaveLength(2);
  });

  it('H2: prunes stale pendingEvents when a newer remote event wins so hub snapshot is not rolled back', async () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();

    let nowMs = Date.parse('2026-12-28T09:50:00.000Z');
    let online = true;
    let nextSeq = 1;
    const pushedEvents: SyncEventInput[] = [];
    const remoteEvents: StoredSyncEvent[] = [];

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname === '/pair/claim') {
        const body = JSON.parse(String(init?.body)) as { deviceId: string };
        return new Response(
          JSON.stringify({
            deviceId: body.deviceId,
            role: 'client',
            deviceToken: 'tok_h2_prune_secret_1234567890',
            latestSeq: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/pull') {
        const after = Number(url.searchParams.get('after') ?? '0');
        const list = remoteEvents.filter((e) => e.serverSeq > after);
        const maxSeq = Math.max(
          nextSeq - 1,
          remoteEvents.reduce((m, e) => Math.max(m, e.serverSeq), 0),
        );
        return new Response(
          JSON.stringify({ events: list, latestSeq: maxSeq, hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/push') {
        const body = JSON.parse(String(init?.body)) as { events: SyncEventInput[] };
        pushedEvents.push(...body.events);
        const acks = body.events.map((e) => ({
          eventId: e.eventId,
          serverSeq: nextSeq++,
          duplicate: false,
        }));
        return new Response(
          JSON.stringify({
            acceptedCount: acks.length,
            duplicateCount: 0,
            latestSeq: nextSeq - 1,
            events: acks,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const manager = createRelaySyncManager({
      store,
      storage,
      client: createRelaySyncClient(fetchImpl),
      WebSocketImpl: null,
      nowMs: () => nowMs,
      isOnline: () => online,
      onUiPatch: () => {},
    });

    await manager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'AB23CD',
    });
    pushedEvents.length = 0;

    // Go offline and make a local edit at T=10:00 -> queued in pendingEvents
    vi.useFakeTimers({ shouldAdvanceTime: true });
    online = false;
    nowMs = Date.parse('2026-12-28T10:00:00.000Z');
    vi.setSystemTime(new Date(nowMs));
    store.getState().saveBodyCheckIn({
      dateISO: '2026-12-28',
      bodyCheckIn: { weightKg: 80.0 },
    });
    manager.captureLocalChanges();
    expect(
      manager
        .getPendingEvents()
        .some(
          (ev) =>
            ev.entityType === 'body_checkin' && ev.entityKey === '2026-12-28',
        ),
    ).toBe(true);

    // Meanwhile another device pushed a newer edit at T=10:05
    remoteEvents.push({
      serverSeq: nextSeq++,
      eventId: 'evt_remote_newer_1005',
      deviceId: 'other-phone',
      entityType: 'body_checkin',
      entityKey: '2026-12-28',
      payload: {
        dateISO: '2026-12-28',
        updatedAt: '2026-12-28T10:05:00.000Z',
        bodyCheckIn: { weightKg: 79.2 },
        jointPain: [],
      },
      deleted: false,
      clientUpdatedAt: '2026-12-28T10:05:00.000Z',
      receivedAt: '2026-12-28T10:05:01.000Z',
    });

    // Come back online and sync: T=10:05 wins, stale T=10:00 body_checkin must be pruned and NOT pushed
    online = true;
    nowMs = Date.parse('2026-12-28T10:06:00.000Z');
    const syncRes = await manager.syncNow();
    expect(syncRes.ok).toBe(true);
    expect(
      store.getState().bodyCheckInLogs['2026-12-28']?.bodyCheckIn?.weightKg,
    ).toBe(79.2);
    expect(
      pushedEvents.some(
        (ev) =>
          ev.entityType === 'body_checkin' && ev.entityKey === '2026-12-28',
      ),
    ).toBe(false);
    expect(manager.getPendingEvents()).toHaveLength(0);

    manager.disconnect();
  });

  it('H3: never uploads demo seed data during initial pairing and replaces demo logs cleanly with server data', async () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().loadDemoData();
    expect(store.getState().isDemoMode).toBe(true);
    expect(store.getState().weightLogs.length).toBeGreaterThan(0);

    const pushedEvents: SyncEventInput[] = [];
    const serverEvents: StoredSyncEvent[] = [
      {
        serverSeq: 1,
        eventId: 'evt_server_real_f45',
        deviceId: 'other-phone',
        entityType: 'f45_session',
        entityKey: 'real_f45_001',
        payload: {
          id: 'real_f45_001',
          dateISO: '2026-12-28',
          dayKey: 'mon',
          classTitle: '실제 서버 세션',
          rpe: 7,
          lowerBodyImpact: 'low',
        },
        deleted: false,
        clientUpdatedAt: '2026-12-28T09:00:00.000Z',
        receivedAt: '2026-12-28T09:00:01.000Z',
      },
      {
        serverSeq: 2,
        eventId: 'evt_server_ai_plan',
        deviceId: 'hub-primary',
        entityType: 'ai_plan',
        entityKey: 'current',
        payload: SAMPLE_AI_PLAN as unknown as Record<string, unknown>,
        deleted: false,
        clientUpdatedAt: '2026-12-28T09:05:00.000Z',
        receivedAt: '2026-12-28T09:05:01.000Z',
      },
    ];

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname === '/pair/claim') {
        const body = JSON.parse(String(init?.body)) as { deviceId: string };
        return new Response(
          JSON.stringify({
            deviceId: body.deviceId,
            role: 'client',
            deviceToken: 'tok_h3_demo_guard_1234567890',
            latestSeq: 2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/pull') {
        const after = Number(url.searchParams.get('after') ?? '0');
        const list = serverEvents.filter((e) => e.serverSeq > after);
        return new Response(
          JSON.stringify({ events: list, latestSeq: 2, hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/push') {
        const body = JSON.parse(String(init?.body)) as { events: SyncEventInput[] };
        pushedEvents.push(...body.events);
        return new Response(
          JSON.stringify({
            acceptedCount: body.events.length,
            duplicateCount: 0,
            latestSeq: 3,
            events: body.events.map((e, i) => ({
              eventId: e.eventId,
              serverSeq: 3 + i,
              duplicate: false,
            })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const manager = createRelaySyncManager({
      store,
      storage,
      client: createRelaySyncClient(fetchImpl),
      WebSocketImpl: null,
      onUiPatch: () => {},
    });

    const pairRes = await manager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'GH56JK',
    });
    expect(pairRes.ok).toBe(true);

    // Zero demo records uploaded to Relay
    expect(pushedEvents).toHaveLength(0);
    // Demo seed wiped and replaced exclusively with server data
    expect(store.getState().isDemoMode).toBe(false);
    expect(store.getState().weightLogs).toHaveLength(0);
    expect(store.getState().f45Logs).toHaveLength(1);
    expect(store.getState().f45Logs[0]?.id).toBe('real_f45_001');
    expect(store.getState().aiPlan?.revision).toBe('plan-rev-relay-01');

    // Also verify demo mode with empty server pushes nothing
    manager.disconnect();
    store.getState().loadDemoData();
    serverEvents.length = 0;
    const emptyPairRes = await manager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'GH56JK',
    });
    expect(emptyPairRes.ok).toBe(true);
    expect(pushedEvents).toHaveLength(0);
    expect(store.getState().isDemoMode).toBe(true);

    manager.disconnect();
  });

  it('M1: reloads latest meta after async pullAllSince so concurrent local edits are not overwritten or lost', async () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();

    let nowMs = Date.parse('2026-12-28T10:00:00.000Z');
    const pullGate: { release: (() => void) | null } = { release: null };
    let pullCount = 0;
    const pushedEvents: SyncEventInput[] = [];

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname === '/pair/claim') {
        const body = JSON.parse(String(init?.body)) as { deviceId: string };
        return new Response(
          JSON.stringify({
            deviceId: body.deviceId,
            role: 'client',
            deviceToken: 'tok_m1_race_secret_1234567890',
            latestSeq: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/pull') {
        pullCount += 1;
        if (pullCount === 2) {
          // Pause second pull while a concurrent local edit happens
          await new Promise<void>((resolve) => {
            pullGate.release = resolve;
          });
          return new Response(
            JSON.stringify({
              events: [
                {
                  serverSeq: 15,
                  eventId: 'evt_stale_remote_1005',
                  deviceId: 'other-phone',
                  entityType: 'body_checkin',
                  entityKey: '2026-12-28',
                  payload: {
                    dateISO: '2026-12-28',
                    updatedAt: '2026-12-28T10:05:00.000Z',
                    bodyCheckIn: { weightKg: 95.0 },
                    jointPain: [],
                  },
                  deleted: false,
                  clientUpdatedAt: '2026-12-28T10:05:00.000Z',
                  receivedAt: '2026-12-28T10:05:01.000Z',
                },
              ],
              latestSeq: 15,
              hasMore: false,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ events: [], latestSeq: 0, hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/push') {
        const body = JSON.parse(String(init?.body)) as { events: SyncEventInput[] };
        pushedEvents.push(...body.events);
        return new Response(
          JSON.stringify({
            acceptedCount: body.events.length,
            duplicateCount: 0,
            latestSeq: 16,
            events: body.events.map((e, i) => ({
              eventId: e.eventId,
              serverSeq: 16 + i,
              duplicate: false,
            })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const manager = createRelaySyncManager({
      store,
      storage,
      client: createRelaySyncClient(fetchImpl),
      WebSocketImpl: null,
      nowMs: () => nowMs,
      onUiPatch: () => {},
    });

    await manager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'JK78MN',
    });
    pushedEvents.length = 0;

    // Start syncNow (triggers paused pull #2)
    const syncPromise = manager.syncNow();
    while (!pullGate.release) {
      await new Promise((r) => setTimeout(r, 5));
    }

    // While pull #2 is in-flight, user edits body_checkin at T=10:10
    vi.useFakeTimers({ shouldAdvanceTime: true });
    nowMs = Date.parse('2026-12-28T10:10:00.000Z');
    vi.setSystemTime(new Date(nowMs));
    store.getState().saveBodyCheckIn({
      dateISO: '2026-12-28',
      bodyCheckIn: { weightKg: 77.7 },
    });
    manager.captureLocalChanges();

    // Release pull #2 carrying older T=10:05 remote event
    pullGate.release();
    const res = await syncPromise;
    expect(res.ok).toBe(true);

    // Concurrent local T=10:10 edit must survive and be pushed, NOT overwritten by T=10:05
    expect(
      store.getState().bodyCheckInLogs['2026-12-28']?.bodyCheckIn?.weightKg,
    ).toBe(77.7);
    expect(
      manager.getMeta().entityUpdatedAt['body_checkin:2026-12-28'],
    ).toBe('2026-12-28T10:10:00.000Z');
    expect(
      pushedEvents.some(
        (ev) =>
          ev.entityType === 'body_checkin' &&
          (ev.payload as { bodyCheckIn?: { weightKg?: number } })?.bodyCheckIn
            ?.weightKg === 77.7,
      ),
    ).toBe(true);

    manager.disconnect();
  });

  it('M2: recovers cleanly when initial sync fails after claim and preserves entityUpdatedAt when re-pairing same relay', async () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();

    let nowMs = Date.parse('2026-12-28T10:00:00.000Z');
    let failFirstPull = true;
    const remoteEvents: StoredSyncEvent[] = [];

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname === '/pair/claim') {
        const body = JSON.parse(String(init?.body)) as { deviceId: string };
        return new Response(
          JSON.stringify({
            deviceId: body.deviceId,
            role: 'client',
            deviceToken: 'tok_m2_recovery_secret_123456',
            latestSeq: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/pull') {
        if (failFirstPull) {
          failFirstPull = false;
          return new Response('Temporary Unavailable', { status: 503 });
        }
        const after = Number(url.searchParams.get('after') ?? '0');
        const list = remoteEvents.filter((e) => e.serverSeq > after);
        return new Response(
          JSON.stringify({ events: list, latestSeq: 5, hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/push') {
        const body = JSON.parse(String(init?.body)) as { events: SyncEventInput[] };
        return new Response(
          JSON.stringify({
            acceptedCount: body.events.length,
            duplicateCount: 0,
            latestSeq: 6,
            events: body.events.map((e, i) => ({
              eventId: e.eventId,
              serverSeq: 6 + i,
              duplicate: false,
            })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const manager = createRelaySyncManager({
      store,
      storage,
      client: createRelaySyncClient(fetchImpl),
      WebSocketImpl: null,
      nowMs: () => nowMs,
      onUiPatch: () => {},
    });

    // 1. Partial failure: claim succeeds, initial pull fails with 503
    const partialRes = await manager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'MN89PQ',
    });
    expect(partialRes.ok).toBe(false);
    expect(partialRes.paired).toBe(true);
    expect(partialRes.error).toContain('기기는 연결됐지만 초기 동기화에 실패했어요');
    expect(isRelaySyncConfigured(loadRelaySyncConfig(storage))).toBe(true);

    // Follow-up syncNow succeeds cleanly
    const retryRes = await manager.syncNow();
    expect(retryRes.ok).toBe(true);

    // 2. Make newer local edit at T=11:00, simulate revocation, then re-pair to same relayUrl
    vi.useFakeTimers({ shouldAdvanceTime: true });
    nowMs = Date.parse('2026-12-28T11:00:00.000Z');
    vi.setSystemTime(new Date(nowMs));
    store.getState().saveBodyCheckIn({
      dateISO: '2026-12-28',
      bodyCheckIn: { weightKg: 76.5 },
    });
    manager.captureLocalChanges();

    // Server still has older T=09:00 event for the same date
    remoteEvents.push({
      serverSeq: 3,
      eventId: 'evt_old_server_0900',
      deviceId: 'other-phone',
      entityType: 'body_checkin',
      entityKey: '2026-12-28',
      payload: {
        dateISO: '2026-12-28',
        updatedAt: '2026-12-28T09:00:00.000Z',
        bodyCheckIn: { weightKg: 88.0 },
        jointPain: [],
      },
      deleted: false,
      clientUpdatedAt: '2026-12-28T09:00:00.000Z',
      receivedAt: '2026-12-28T09:00:01.000Z',
    });

    const repairRes = await manager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'PQ23RS',
    });
    expect(repairRes.ok).toBe(true);
    // Preserved entityUpdatedAt protects newer local 76.5kg against older 88.0kg server event
    expect(
      store.getState().bodyCheckInLogs['2026-12-28']?.bodyCheckIn?.weightKg,
    ).toBe(76.5);

    manager.disconnect();
  });

  it('H1 (503 recovery): preserves server past profile_snapshot when recovering via syncNow() after initial pull 503', async () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();
    const defaultSquat = store.getState().userProfile.baseOneRm.squat;

    let failFirstPull = true;
    const pushedEvents: SyncEventInput[] = [];
    const serverProfileEvent: StoredSyncEvent = {
      serverSeq: 1,
      eventId: 'evt_server_past_profile',
      deviceId: 'other-phone',
      entityType: 'profile_snapshot',
      entityKey: 'current',
      payload: {
        schemaVersion: 1,
        isDemoMode: false,
        programId: store.getState().programId,
        currentCycleWeek: 3,
        userProfile: {
          heightCm: 178,
          weightKg: 84.5,
          bodyFatPct: 14.5,
          baseOneRm: {
            bench: 120,
            squat: 165,
            deadlift: 205,
            ohp: 75,
          },
        },
        trainingGoal: store.getState().trainingGoal,
      },
      deleted: false,
      clientUpdatedAt: '2026-12-20T00:00:00.000Z',
      receivedAt: '2026-12-20T00:00:01.000Z',
    };

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname === '/pair/claim') {
        const body = JSON.parse(String(init?.body)) as { deviceId: string };
        return new Response(
          JSON.stringify({
            deviceId: body.deviceId,
            role: 'client',
            deviceToken: 'tok_h1_503_recovery_1234567890',
            latestSeq: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/pull') {
        if (failFirstPull) {
          failFirstPull = false;
          return new Response('Service Unavailable', { status: 503 });
        }
        const after = Number(url.searchParams.get('after') ?? '0');
        const list = after < 1 ? [serverProfileEvent] : [];
        return new Response(
          JSON.stringify({ events: list, latestSeq: 1, hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/push') {
        const body = JSON.parse(String(init?.body)) as { events: SyncEventInput[] };
        pushedEvents.push(...body.events);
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
      return new Response('{}', { status: 404 });
    };

    const manager = createRelaySyncManager({
      store,
      storage,
      client: createRelaySyncClient(fetchImpl),
      WebSocketImpl: null,
      nowMs: () => Date.parse('2026-12-28T10:00:00.000Z'),
      onUiPatch: () => {},
    });

    const partial = await manager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'RS23TU',
    });
    expect(partial.ok).toBe(false);
    expect(partial.paired).toBe(true);
    expect(manager.getMeta().initialPullCompleted).toBe(false);
    expect(manager.getPendingEvents()).toHaveLength(0);
    expect(store.getState().userProfile.baseOneRm.squat).toBe(defaultSquat);

    // Retry via syncNow(): must pull after=0 first so past server profile wins and default profile is NOT pushed
    const recovered = await manager.syncNow();
    expect(recovered.ok).toBe(true);
    expect(manager.getMeta().initialPullCompleted).toBe(true);
    expect(store.getState().userProfile.baseOneRm.squat).toBe(165);
    expect(store.getState().userProfile.weightKg).toBe(84.5);
    expect(
      pushedEvents.some((ev) => ev.entityType === 'profile_snapshot'),
    ).toBe(false);

    manager.disconnect();
  });

  it('M1 (Round 2): keeps syncedHashes clean on empty-server demo pairing so live reset emits no demo tombstones, and wipes demo seed on subsequent syncNow()', async () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().loadDemoData();
    const demoWorkoutIds = new Set(store.getState().weightLogs.map((w) => w.id));
    expect(demoWorkoutIds.size).toBeGreaterThan(0);

    const serverEvents: StoredSyncEvent[] = [];
    const pushedEvents: SyncEventInput[] = [];
    let nextSeq = 1;

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname === '/pair/claim') {
        const body = JSON.parse(String(init?.body)) as { deviceId: string };
        return new Response(
          JSON.stringify({
            deviceId: body.deviceId,
            role: 'client',
            deviceToken: 'tok_r2_m1_demo_secret_12345678',
            latestSeq: nextSeq - 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/pull') {
        const after = Number(url.searchParams.get('after') ?? '0');
        const list = serverEvents.filter((e) => e.serverSeq > after);
        return new Response(
          JSON.stringify({
            events: list,
            latestSeq: nextSeq - 1,
            hasMore: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/push') {
        const body = JSON.parse(String(init?.body)) as { events: SyncEventInput[] };
        pushedEvents.push(...body.events);
        const acks = body.events.map((e) => ({
          eventId: e.eventId,
          serverSeq: nextSeq++,
          duplicate: false,
        }));
        return new Response(
          JSON.stringify({
            acceptedCount: acks.length,
            duplicateCount: 0,
            latestSeq: nextSeq - 1,
            events: acks,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const manager = createRelaySyncManager({
      store,
      storage,
      client: createRelaySyncClient(fetchImpl),
      WebSocketImpl: null,
      onUiPatch: () => {},
    });

    // Part A: Pair demo device with empty server -> syncedHashes must stay empty -> live reset must NOT emit demo tombstones
    const pairEmpty = await manager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'UV45WX',
    });
    expect(pairEmpty.ok).toBe(true);
    expect(Object.keys(manager.getMeta().syncedHashes)).toHaveLength(0);
    expect(pushedEvents).toHaveLength(0);

    store.getState().resetToLiveCleanState();
    const afterReset = await manager.syncNow();
    expect(afterReset.ok).toBe(true);
    const demoTombstones = pushedEvents.filter(
      (ev) => ev.deleted && demoWorkoutIds.has(ev.entityKey),
    );
    expect(demoTombstones).toHaveLength(0);

    // Part B: Demo device paired to empty server later receives real server event via syncNow() -> demo seed wiped cleanly
    manager.disconnect();
    pushedEvents.length = 0;
    serverEvents.length = 0;
    nextSeq = 1;
    store.getState().loadDemoData();
    expect(store.getState().isDemoMode).toBe(true);
    expect(store.getState().weightLogs.length).toBeGreaterThan(0);

    await manager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'UV45WX',
    });
    expect(store.getState().isDemoMode).toBe(true);

    serverEvents.push({
      serverSeq: nextSeq++,
      eventId: 'evt_later_real_f45',
      deviceId: 'other-phone',
      entityType: 'f45_session',
      entityKey: 'real_later_f45',
      payload: {
        id: 'real_later_f45',
        dateISO: '2026-12-28',
        dayKey: 'mon',
        classTitle: '실제 후속 세션',
        rpe: 8,
        lowerBodyImpact: 'medium',
      },
      deleted: false,
      clientUpdatedAt: '2026-12-28T11:00:00.000Z',
      receivedAt: '2026-12-28T11:00:01.000Z',
    });

    const laterSync = await manager.syncNow();
    expect(laterSync.ok).toBe(true);
    expect(store.getState().isDemoMode).toBe(false);
    expect(store.getState().weightLogs).toHaveLength(0);
    expect(store.getState().f45Logs).toHaveLength(1);
    expect(store.getState().f45Logs[0]?.id).toBe('real_later_f45');
    expect(pushedEvents).toHaveLength(0);

    manager.disconnect();
  });

  it('syncs all 7 v3 entities bidirectionally, handles chat round-trip via WebSocket events_available, preserves A2UI history, protects demo mode, and prunes superseded pending events', async () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();

    let nextSeq = 1;
    const serverEvents: StoredSyncEvent[] = [];
    const pushedEvents: SyncEventInput[] = [];

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/pair/claim' && method === 'POST') {
        return new Response(
          JSON.stringify({
            deviceId: 'mobile_v3_01',
            role: 'client',
            deviceToken: 'tok_v3_mobile_secret_123456',
            latestSeq: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/ws/ticket' && method === 'POST') {
        return new Response(
          JSON.stringify({
            ticket: 'ws_ticket_v3_01_1234567890',
            expiresAt: '2026-12-29T13:00:00.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/sync/pull' && method === 'GET') {
        const after = Number(url.searchParams.get('after') ?? '0');
        const slice = serverEvents.filter((ev) => ev.serverSeq > after);
        const latestSeq = serverEvents.reduce(
          (max, ev) => Math.max(max, ev.serverSeq),
          0,
        );
        return new Response(
          JSON.stringify({
            events: slice,
            latestSeq,
            hasMore: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/sync/push' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          events: SyncEventInput[];
        };
        const acks = body.events.map((ev) => {
          pushedEvents.push(ev);
          const seq = nextSeq++;
          serverEvents.push({
            serverSeq: seq,
            eventId: ev.eventId,
            deviceId: 'mobile_v3_01',
            entityType: ev.entityType,
            entityKey: ev.entityKey,
            payload: ev.payload,
            deleted: Boolean(ev.deleted),
            clientUpdatedAt: ev.clientUpdatedAt,
            receivedAt: ev.clientUpdatedAt,
          });
          return { eventId: ev.eventId, serverSeq: seq, duplicate: false };
        });
        return new Response(
          JSON.stringify({
            acceptedCount: acks.length,
            duplicateCount: 0,
            latestSeq: nextSeq - 1,
            events: acks,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response('{}', { status: 404 });
    };

    let currentMs = Date.parse('2026-12-29T09:00:00.000Z');
    const manager = createRelaySyncManager({
      store,
      storage,
      client: createRelaySyncClient(fetchImpl),
      WebSocketImpl: FakeRelayWebSocket,
      nowMs: () => currentMs,
      onUiPatch: () => {},
    });

    const pairRes = await manager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'V3SYNC',
    });
    expect(pairRes.ok).toBe(true);
    await vi.waitFor(() => {
      expect(FakeRelayWebSocket.instances.length).toBeGreaterThanOrEqual(1);
    });
    const ws = FakeRelayWebSocket.instances[0]!;
    expect(ws).toBeDefined();
    ws.emitOpen();

    // 1. Mutate all 7 v3 entities locally and push to Relay
    currentMs = Date.parse('2026-12-29T09:05:00.000Z');
    store.getState().appendChatMessage({
      messageId: 'msg_phone_1',
      role: 'user',
      text: '오늘 어깨 통증 체크인 카드 만들어 주세요',
      createdAt: '2026-12-29T09:05:00.000Z',
      status: 'pending',
    });
    store.getState().upsertDailyWorkoutPlan({
      dateISO: '2026-12-29',
      revision: 1,
      title: '오늘 상체 루틴',
      focusSummary: '가슴, 등 균형',
      estimatedMinutes: 50,
      safetyBadges: [],
      generatedBy: 'user',
      generatedAt: '2026-12-29T09:05:00.000Z',
      reason: '기본 상체 구성',
      exercises: [
        {
          exerciseId: 'bench_1',
          name: '벤치프레스',
          muscleGroup: 'chest',
          sets: 3,
          repsRange: '6~8',
          targetRir: 2,
          restSeconds: 150,
          alternatives: [],
        },
      ],
    });
    store.getState().upsertDailyMealTimeline({
      dateISO: '2026-12-29',
      revision: 1,
      targetCalories: 2200,
      targetCarbsG: 230,
      targetProteinG: 165,
      targetFatG: 62,
      slots: [
        {
          slotId: 'm1',
          timeHHMM: '08:00',
          label: '아침',
          items: [
            {
              name: '오트밀',
              amountText: '1볼',
              calories: 450,
              carbsG: 60,
              proteinG: 25,
              fatG: 10,
            },
          ],
          status: 'completed',
        },
      ],
      updatedAt: '2026-12-29T09:05:00.000Z',
    });
    store.getState().setDietProfile({
      goalSummary: '체지방 완만 감량',
      dailyCalories: 2200,
      carbsG: 230,
      proteinG: 165,
      fatG: 62,
      preferredFoods: ['닭가슴살'],
      avoidedFoods: [],
      mealTimes: ['08:00', '12:30', '19:00'],
      updatedAt: '2026-12-29T09:05:00.000Z',
    });
    store.getState().upsertDynamicFormSchema({
      schemaId: 'shoulder_pain',
      version: 1,
      title: '어깨 통증 기록',
      targetSurfaceId: 'checkin_form',
      createdBy: 'ai',
      createdAt: '2026-12-29T09:05:00.000Z',
      updatedAt: '2026-12-29T09:05:00.000Z',
      fields: [
        {
          key: 'shoulderPainNrs',
          label: '어깨 통증',
          type: 'nrs_0_10',
          required: true,
          safetyTag: 'joint_pain',
          bodyRegion: 'shoulders',
        },
      ],
    });
    store.getState().upsertA2uiSurface({
      surfaceId: 'checkin_form',
      revision: 1,
      title: '어깨 체크인 v1',
      createdBy: 'ai',
      updatedAt: '2026-12-29T09:05:00.000Z',
      schemaId: 'shoulder_pain',
      nodes: [
        {
          id: 'nrs_1',
          type: 'NrsScale',
          props: { fieldKey: 'shoulderPainNrs', label: '어깨 통증' },
        },
      ],
    });
    const savedMorningRecord = store.getState().saveDynamicRecord({
      schemaId: 'shoulder_pain',
      schemaVersion: 1,
      dateISO: '2026-12-29',
      recordedAt: '2026-12-29T09:05:00.000Z',
      values: { shoulderPainNrs: 7 },
    });
    const savedAfternoonRecord = store.getState().saveDynamicRecord({
      schemaId: 'shoulder_pain',
      schemaVersion: 1,
      dateISO: '2026-12-29',
      recordedAt: '2026-12-29T18:05:00.000Z',
      values: { shoulderPainNrs: 2 },
    });
    expect(savedMorningRecord?.recordId).toBeDefined();
    expect(savedAfternoonRecord?.recordId).toBeDefined();

    const pushPass = await manager.syncNow();
    expect(pushPass.ok).toBe(true);

    const pushedTypes = new Set(pushedEvents.map((ev) => ev.entityType));
    expect(pushedTypes.has('chat_message')).toBe(true);
    expect(pushedTypes.has('daily_workout_plan')).toBe(true);
    expect(pushedTypes.has('daily_meal_timeline')).toBe(true);
    expect(pushedTypes.has('diet_profile')).toBe(true);
    expect(pushedTypes.has('a2ui_surface')).toBe(true);
    expect(pushedTypes.has('dynamic_form_schema')).toBe(true);
    expect(pushedTypes.has('dynamic_record')).toBe(true);

    const pushedDynRecs = pushedEvents.filter(
      (ev) => ev.entityType === 'dynamic_record',
    );
    expect(pushedDynRecs).toHaveLength(2);
    const pushedDynKeys = pushedDynRecs.map((ev) => ev.entityKey);
    expect(pushedDynKeys).toContain(savedMorningRecord!.recordId);
    expect(pushedDynKeys).toContain(savedAfternoonRecord!.recordId);

    // Pull both same-day dynamic_records into a second fresh device and verify neither overwrites the other
    const secondStorage = createMemoryStorage();
    const secondStore = createWorkoutStore(secondStorage);
    secondStore.getState().resetToLiveCleanState();
    const secondManager = createRelaySyncManager({
      store: secondStore,
      storage: secondStorage,
      client: createRelaySyncClient(fetchImpl),
      WebSocketImpl: null,
      nowMs: () => currentMs,
      onUiPatch: () => {},
    });
    const secondPair = await secondManager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'V3SYNC',
    });
    expect(secondPair.ok).toBe(true);
    expect(secondStore.getState().dynamicRecords).toHaveLength(2);
    const pulledScores = secondStore
      .getState()
      .dynamicRecords.map((rec) => rec.values.shoulderPainNrs)
      .sort((a, b) => Number(a) - Number(b));
    expect(pulledScores).toEqual([2, 7]);
    secondManager.disconnect();

    // 2. Hub replies to chat_message + pushes updated A2UI surface rev 2 -> WS events_available pulls automatically
    serverEvents.push(
      {
        serverSeq: nextSeq++,
        eventId: 'evt_hub_user_done',
        deviceId: 'hub-primary',
        entityType: 'chat_message',
        entityKey: 'msg_phone_1',
        payload: {
          messageId: 'msg_phone_1',
          role: 'user',
          text: '오늘 어깨 통증 체크인 카드 만들어 주세요',
          createdAt: '2026-12-29T09:05:00.000Z',
          status: 'completed',
        },
        deleted: false,
        clientUpdatedAt: '2026-12-29T09:05:02.000Z',
        receivedAt: '2026-12-29T09:05:02.000Z',
      },
      {
        serverSeq: nextSeq++,
        eventId: 'evt_hub_ai_reply',
        deviceId: 'hub-primary',
        entityType: 'chat_message',
        entityKey: 'msg_ai_reply_1',
        payload: {
          messageId: 'msg_ai_reply_1',
          role: 'assistant',
          text: '어깨 체크인 카드를 v2로 업데이트했어요.',
          createdAt: '2026-12-29T09:05:02.000Z',
          status: 'completed',
          inReplyToMessageId: 'msg_phone_1',
        },
        deleted: false,
        clientUpdatedAt: '2026-12-29T09:05:02.000Z',
        receivedAt: '2026-12-29T09:05:02.000Z',
      },
      {
        serverSeq: nextSeq++,
        eventId: 'evt_hub_surface_v2',
        deviceId: 'hub-primary',
        entityType: 'a2ui_surface',
        entityKey: 'checkin_form',
        payload: {
          surfaceId: 'checkin_form',
          revision: 2,
          title: '어깨 체크인 v2',
          createdBy: 'ai',
          updatedAt: '2026-12-29T09:06:00.000Z',
          schemaId: 'shoulder_pain',
          nodes: [
            {
              id: 'banner_v2',
              type: 'StatusBanner',
              props: { title: '어깨 보호 중', tone: 'warning' },
            },
            {
              id: 'nrs_1',
              type: 'NrsScale',
              props: { fieldKey: 'shoulderPainNrs', label: '어깨 통증' },
            },
          ],
        },
        deleted: false,
        clientUpdatedAt: '2026-12-29T09:06:00.000Z',
        receivedAt: '2026-12-29T09:06:00.000Z',
      },
    );

    ws.emitMessage({ type: 'events_available', latestSeq: nextSeq - 1 });
    await new Promise((resolve) => setTimeout(resolve, 25));

    const stateAfterPull = store.getState();
    expect(stateAfterPull.chatMessages).toHaveLength(2);
    expect(stateAfterPull.chatMessages[0]?.status).toBe('completed');
    expect(stateAfterPull.chatMessages[1]?.messageId).toBe('msg_ai_reply_1');
    expect(stateAfterPull.chatMessages[1]?.inReplyToMessageId).toBe(
      'msg_phone_1',
    );
    // A2UI surface updated to rev 2 AND previous rev 1 preserved in history
    expect(stateAfterPull.a2uiSurfaces.checkin_form?.revision).toBe(2);
    expect(stateAfterPull.a2uiSurfaceHistory.checkin_form).toHaveLength(1);
    expect(stateAfterPull.a2uiSurfaceHistory.checkin_form?.[0]?.revision).toBe(
      1,
    );

    // 3. Remote-win pruning: queue an older local diet_profile change offline, then remote newer diet_profile wins & prunes pending
    currentMs = Date.parse('2026-12-29T09:10:00.000Z');
    store.getState().setDietProfile({
      goalSummary: '로컬 오프라인 임시 수정',
      dailyCalories: 2100,
      carbsG: 210,
      proteinG: 165,
      fatG: 60,
      preferredFoods: ['고구마'],
      avoidedFoods: [],
      mealTimes: ['08:00', '13:00', '19:00'],
      updatedAt: '2026-12-29T09:10:00.000Z',
    });
    const capturedOffline = manager.captureLocalChanges();
    expect(
      capturedOffline.some((ev) => ev.entityType === 'diet_profile'),
    ).toBe(true);
    expect(manager.getPendingEvents().length).toBeGreaterThan(0);

    // Remote has a newer diet_profile at 09:15:00Z
    serverEvents.push({
      serverSeq: nextSeq++,
      eventId: 'evt_remote_diet_newer',
      deviceId: 'hub-primary',
      entityType: 'diet_profile',
      entityKey: 'current',
      payload: {
        goalSummary: '허브 최신 식단 프로필',
        dailyCalories: 2350,
        carbsG: 270,
        proteinG: 170,
        fatG: 65,
        preferredFoods: ['현미밥', '연어'],
        avoidedFoods: [],
        mealTimes: ['08:00', '12:30', '19:00'],
        updatedAt: '2026-12-29T09:15:00.000Z',
      },
      deleted: false,
      clientUpdatedAt: '2026-12-29T09:15:00.000Z',
      receivedAt: '2026-12-29T09:15:00.000Z',
    });

    const pushedBeforeConflict = pushedEvents.length;
    const conflictSync = await manager.syncNow();
    expect(conflictSync.ok).toBe(true);
    expect(store.getState().dietProfile?.goalSummary).toBe(
      '허브 최신 식단 프로필',
    );
    expect(manager.getPendingEvents()).toHaveLength(0);
    // Superseded local diet_profile event was pruned and NOT pushed
    const pushedAfterConflict = pushedEvents.slice(pushedBeforeConflict);
    expect(
      pushedAfterConflict.some((ev) => ev.entityType === 'diet_profile'),
    ).toBe(false);

    // 4. Demo mode protection: v3 entities in demo mode are never captured or uploaded
    store.getState().loadDemoData();
    store.getState().appendChatMessage({
      messageId: 'msg_demo_blocked',
      role: 'user',
      text: '데모 채팅은 업로드되면 안 돼요',
      createdAt: '2026-12-29T09:20:00.000Z',
      status: 'pending',
    });
    expect(manager.captureLocalChanges()).toHaveLength(0);

    manager.disconnect();
  });

  it('uses extended 185s timeout in hubLocalClient for synchronous sendChatMessage and generateTodayPlans calls', async () => {
    const observedDelays: number[] = [];
    const originalSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      fn: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof delay === 'number') {
        observedDelays.push(delay);
      }
      return originalSetTimeout(fn, delay, ...args);
    }) as typeof setTimeout);

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/chat/send')) {
        return new Response(
          JSON.stringify({
            ok: true,
            message: {
              messageId: 'msg_1',
              role: 'user',
              text: '안녕',
              createdAt: '2026-12-29T12:00:00.000Z',
              status: 'completed',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          dateISO: '2026-12-29',
          scope: 'both',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const client = createHubLocalClient(mockFetch);
    await client.sendChatMessage('http://127.0.0.1:4318', {
      text: '비동기 요청',
    });
    await client.sendChatMessage('http://127.0.0.1:4318', {
      text: '동기 요청',
      async: false,
    });
    await client.generateTodayPlans('http://127.0.0.1:4318', {
      scope: 'both',
      async: false,
    });

    expect(observedDelays).toEqual([
      10_000,
      SYNC_HUB_AI_TIMEOUT_MS,
      SYNC_HUB_AI_TIMEOUT_MS,
    ]);
    expect(SYNC_HUB_AI_TIMEOUT_MS).toBe(185_000);
  });

  it('synchronizes coach_memory and chat_session_summary bidirectionally between client store and Relay', async () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();

    const pushedEvents: SyncEventInput[] = [];
    const serverEvents: StoredSyncEvent[] = [
      {
        serverSeq: 1,
        eventId: 'evt_srv_mem_1',
        deviceId: 'hub-primary',
        entityType: 'coach_memory',
        entityKey: 'mem_hub_1',
        payload: {
          memoryId: 'mem_hub_1',
          category: 'injury_constraint',
          content: '오른쪽 어깨 전면 통증 주의, 딥스 대신 케이블 프레스 선호',
          source: 'ai',
          pinned: true,
          updatedAt: '2026-12-29T08:00:00.000Z',
        },
        deleted: false,
        clientUpdatedAt: '2026-12-29T08:00:00.000Z',
        receivedAt: '2026-12-29T08:00:01.000Z',
      },
      {
        serverSeq: 2,
        eventId: 'evt_srv_summary_1',
        deviceId: 'hub-primary',
        entityType: 'chat_session_summary',
        entityKey: 'current',
        payload: {
          summaryId: 'current',
          summaryText: '감량 식단 2150kcal와 주 4회 상하체 분할을 유지하고 있어요.',
          coveredUntilMessageId: 'msg_10',
          coveredMessageCount: 10,
          compactedAt: '2026-12-29T08:05:00.000Z',
          updatedAt: '2026-12-29T08:05:00.000Z',
          compactionCount: 1,
        },
        deleted: false,
        clientUpdatedAt: '2026-12-29T08:05:00.000Z',
        receivedAt: '2026-12-29T08:05:01.000Z',
      },
    ];

    let nextSeq = 3;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname === '/pair/claim') {
        const body = JSON.parse(String(init?.body)) as { deviceId: string };
        return new Response(
          JSON.stringify({
            deviceId: body.deviceId,
            role: 'client',
            deviceToken: 'tok_mem_sync_secret_1234567890',
            latestSeq: 2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/pull') {
        const after = Number(url.searchParams.get('after') ?? '0');
        const list = serverEvents.filter((e) => e.serverSeq > after);
        return new Response(
          JSON.stringify({ events: list, latestSeq: nextSeq - 1, hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/push') {
        const body = JSON.parse(String(init?.body)) as {
          events: SyncEventInput[];
        };
        pushedEvents.push(...body.events);
        const acks = body.events.map((ev) => ({
          eventId: ev.eventId,
          serverSeq: nextSeq++,
          duplicate: false,
        }));
        return new Response(
          JSON.stringify({
            acceptedCount: acks.length,
            duplicateCount: 0,
            latestSeq: nextSeq - 1,
            events: acks,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const manager = createRelaySyncManager({
      store,
      storage,
      client: createRelaySyncClient(fetchImpl),
      WebSocketImpl: null,
      nowMs: () => Date.parse('2026-12-29T09:00:00.000Z'),
      onUiPatch: () => {},
    });

    const pairRes = await manager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'AB23CD',
    });
    expect(pairRes.ok).toBe(true);

    // Pulled from Hub -> applied to local store
    expect(store.getState().coachMemories).toHaveLength(1);
    expect(store.getState().coachMemories[0]?.memoryId).toBe('mem_hub_1');
    expect(store.getState().chatSessionSummary?.coveredMessageCount).toBe(10);

    // Client creates a new coach_memory and updates summary -> pushed to Relay
    pushedEvents.length = 0;
    store.getState().upsertCoachMemory({
      memoryId: 'mem_client_1',
      category: 'diet_habit',
      content: '저녁 식사 후 산책 20분 습관 유지',
      source: 'user',
      pinned: false,
      updatedAt: '2026-12-29T09:00:00.000Z',
    });
    store.getState().setChatSessionSummary({
      summaryId: 'current',
      summaryText: '감량 식단과 저녁 산책 습관까지 포함해 요약했어요.',
      coveredUntilMessageId: 'msg_20',
      coveredMessageCount: 20,
      compactedAt: '2026-12-29T09:00:00.000Z',
      updatedAt: '2026-12-29T09:00:00.000Z',
      compactionCount: 2,
    });

    const syncRes = await manager.syncNow();
    expect(syncRes.ok).toBe(true);
    expect(
      pushedEvents.some(
        (ev) =>
          ev.entityType === 'coach_memory' && ev.entityKey === 'mem_client_1',
      ),
    ).toBe(true);
    expect(
      pushedEvents.some(
        (ev) =>
          ev.entityType === 'chat_session_summary' &&
          ev.entityKey === 'current',
      ),
    ).toBe(true);

    manager.disconnect();
  });

  it('M-3: clears demo coachMemories and chatSessionSummary before applying real server events', async () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().loadDemoData();
    store.getState().upsertCoachMemory({
      memoryId: 'mem_demo_only',
      category: 'preference',
      content: '체험 모드 전용 메모리',
      source: 'user',
      pinned: false,
      updatedAt: '2026-12-28T00:00:00.000Z',
    });
    store.getState().setChatSessionSummary({
      summaryId: 'current',
      summaryText: '체험 모드 전용 요약',
      coveredUntilMessageId: 'msg_demo_1',
      coveredMessageCount: 4,
      compactedAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
      compactionCount: 1,
    });

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname === '/pair/claim') {
        const body = JSON.parse(String(init?.body)) as { deviceId: string };
        return new Response(
          JSON.stringify({
            deviceId: body.deviceId,
            role: 'client',
            deviceToken: 'tok_demo_clear_mem_1234567890',
            latestSeq: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/sync/pull') {
        const after = Number(url.searchParams.get('after') ?? '0');
        return new Response(
          JSON.stringify({
            events:
              after === 0
                ? [
                    {
                      serverSeq: 1,
                      eventId: 'evt_srv_real_f45',
                      deviceId: 'hub-primary',
                      entityType: 'f45_session',
                      entityKey: 'f45_real_1',
                      payload: {
                        id: 'f45_real_1',
                        dateISO: '2026-12-28',
                        dayKey: 'mon',
                        classTitle: '실전 하이브리드',
                        rpe: 7,
                        lowerBodyImpact: 'low',
                      },
                      deleted: false,
                      clientUpdatedAt: '2026-12-28T09:00:00.000Z',
                      receivedAt: '2026-12-28T09:00:01.000Z',
                    },
                  ]
                : [],
            latestSeq: 1,
            hasMore: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const manager = createRelaySyncManager({
      store,
      storage,
      client: createRelaySyncClient(fetchImpl),
      WebSocketImpl: null,
      onUiPatch: () => {},
    });

    const pairRes = await manager.pairWithCode({
      relayUrl: 'https://relay.example.workers.dev',
      code: 'KL23MN',
    });
    expect(pairRes.ok).toBe(true);
    expect(store.getState().isDemoMode).toBe(false);
    expect(store.getState().coachMemories).toEqual([]);
    expect(store.getState().chatSessionSummary).toBeNull();

    manager.disconnect();
  });
});
