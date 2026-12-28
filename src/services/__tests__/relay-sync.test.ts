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
});
