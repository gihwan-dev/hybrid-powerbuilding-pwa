import { describe, expect, it } from 'vitest';
import {
  AiCoachReportSchema,
  AiCycleProposalSchema,
  AiPipelineOutputSchema,
  AiPlanSchema,
  CLIENT_WRITABLE_ENTITY_TYPES,
  DeviceSummarySchema,
  HUB_ONLY_ENTITY_TYPES,
  HubBootstrapResponseSchema,
  PAIRING_CODE_ALPHABET,
  PairClaimRequestSchema,
  PairClaimResponseSchema,
  PairCreateRequestSchema,
  PairCreateResponseSchema,
  SYNC_ENTITY_TYPES,
  SecretPayloadError,
  StoredSyncEventSchema,
  SyncEntityTypeSchema,
  SyncEventInputSchema,
  SyncPullResponseSchema,
  SyncPushRequestSchema,
  SyncPushResponseSchema,
  WsClientMessageSchema,
  WsServerMessageSchema,
  WsTicketResponseSchema,
  assertNoSecretKeysInPayload,
  canRoleWriteEntity,
  findSecretIssuesInPayload,
} from './index';

const NOW_ISO = '2026-12-28T09:00:00.000Z';

describe('entity ownership policy', () => {
  it('defines all client-writable and hub-only entity types', () => {
    expect(CLIENT_WRITABLE_ENTITY_TYPES).toEqual([
      'workout_session',
      'f45_session',
      'pt_session',
      'recovery_check',
      'diet_log',
      'body_checkin',
      'coach_request',
      'profile_snapshot',
      'active_cycle',
      'chat_message',
      'daily_workout_plan',
      'daily_meal_timeline',
      'diet_profile',
      'a2ui_surface',
      'dynamic_form_schema',
      'dynamic_record',
      'coach_memory',
      'chat_session_summary',
    ]);
    expect(HUB_ONLY_ENTITY_TYPES).toEqual(['ai_plan', 'ai_coach']);
    expect(SYNC_ENTITY_TYPES).toHaveLength(20);
  });

  it('allows hub to write every entity type and blocks client from hub-only entities', () => {
    for (const entityType of SYNC_ENTITY_TYPES) {
      expect(SyncEntityTypeSchema.parse(entityType)).toBe(entityType);
      expect(canRoleWriteEntity('hub', entityType)).toBe(true);
    }

    for (const entityType of CLIENT_WRITABLE_ENTITY_TYPES) {
      expect(canRoleWriteEntity('client', entityType)).toBe(true);
    }

    expect(canRoleWriteEntity('client', 'ai_plan')).toBe(false);
    expect(canRoleWriteEntity('client', 'ai_coach')).toBe(false);
  });

  it('rejects unknown entity types at runtime', () => {
    expect(
      canRoleWriteEntity('hub', 'unknown_entity' as never),
    ).toBe(false);
    expect(
      canRoleWriteEntity('client', 'unknown_entity' as never),
    ).toBe(false);
  });
});

describe('secret payload guard', () => {
  it('allows normal training and check-in payloads including words like pattern or path', () => {
    const safePayload = {
      dateISO: '2026-12-28',
      movementPattern: 'hinge',
      pattern: 'push_pull',
      path: 'local/workout',
      exercises: [
        { exerciseId: 'bench_top', weightKg: 100, reps: 5, rir: 2 },
      ],
      note: 'Felt solid today',
    };

    expect(findSecretIssuesInPayload(safePayload)).toEqual([]);
    expect(() => assertNoSecretKeysInPayload(safePayload)).not.toThrow();
    expect(() => assertNoSecretKeysInPayload(null)).not.toThrow();
  });

  it('rejects forbidden secret keys at top level, nested paths, plurals, and concatenated names', () => {
    const badPayloads = [
      { token: 'abc' },
      { tokens: ['abc'] },
      { deviceToken: 'abc' },
      { devicetoken: 'abc' },
      { accesstoken: 'abc' },
      { refreshtoken: 'abc' },
      { authtoken: 'abc' },
      { bootstrapsecret: 'abc' },
      { pat: 'abc' },
      { nested: { githubPat: 'abc' } },
      { nested: { github_pat: 'abc' } },
      { items: [{ apiKey: 'abc' }] },
      { items: [{ apiKeys: ['abc'] }] },
      { items: [{ api_keys: ['abc'] }] },
      { keys: { privateKeys: ['abc'], accessKeys: ['abc'] } },
      { config: { bootstrap_secret: 'abc' } },
      { config: { secrets: ['abc'] } },
      { auth: { password: 'abc' } },
      { auth: { passwords: ['abc'] } },
      { session: { cookies: ['sid=1'] } },
      { headers: { Authorization: 'something' } },
    ];

    for (const payload of badPayloads) {
      expect(() => assertNoSecretKeysInPayload(payload)).toThrow(
        SecretPayloadError,
      );
    }
  });

  it('rejects embedded Bearer tokens and secret prefixes in prose without echoing the secret', () => {
    const fakePat = 'github_pat_11ABCDEF0123456789_secretValue999';
    const fakeBearer = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_payload';

    for (const [text, secret] of [
      [`Accidentally pasted ${fakePat}`, fakePat],
      [`Failed request with Bearer ${fakeBearer} on retry`, fakeBearer],
    ] as const) {
      const payload = { note: text };

      let thrown: unknown;
      try {
        assertNoSecretKeysInPayload(payload);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(SecretPayloadError);
      expect((thrown as Error).message).not.toContain(secret);
      expect((thrown as Error).message).toContain('payload.note');
    }
  });

  it('blocks secret keys and github_pat_ values inside SyncEventInputSchema', () => {
    const withKey = SyncEventInputSchema.safeParse({
      eventId: 'evt-12345678',
      entityType: 'profile_snapshot',
      entityKey: 'profile',
      payload: { githubPat: 'anything' },
      clientUpdatedAt: NOW_ISO,
    });
    expect(withKey.success).toBe(false);

    const withPrefix = SyncEventInputSchema.safeParse({
      eventId: 'evt-12345679',
      entityType: 'coach_request',
      entityKey: 'req-1',
      payload: { note: 'github_pat_1234567890abcdef' },
      clientUpdatedAt: NOW_ISO,
    });
    expect(withPrefix.success).toBe(false);
  });
});

describe('sync, pairing, device, and websocket Zod schemas', () => {
  it('validates SyncEventInputSchema, StoredSyncEventSchema, push and pull schemas', () => {
    const validEvent = {
      eventId: 'evt-workout-0001',
      entityType: 'workout_session' as const,
      entityKey: '2026-12-28:upper_a',
      payload: { totalSets: 14, rpe: 8 },
      clientUpdatedAt: NOW_ISO,
    };

    expect(SyncEventInputSchema.parse(validEvent)).toEqual(validEvent);

    expect(
      SyncEventInputSchema.safeParse({
        ...validEvent,
        eventId: 'short',
      }).success,
    ).toBe(false);

    expect(
      SyncPushRequestSchema.safeParse({ events: [] }).success,
    ).toBe(false);

    const tooMany = Array.from({ length: 101 }, (_, idx) => ({
      ...validEvent,
      eventId: `evt-bulk-${String(idx).padStart(4, '0')}`,
    }));
    expect(SyncPushRequestSchema.safeParse({ events: tooMany }).success).toBe(
      false,
    );

    const stored = StoredSyncEventSchema.parse({
      ...validEvent,
      serverSeq: 1,
      deviceId: 'pixel-9',
      receivedAt: NOW_ISO,
      deleted: false,
    });
    expect(stored.serverSeq).toBe(1);

    const pushRes = SyncPushResponseSchema.parse({
      acceptedCount: 1,
      duplicateCount: 0,
      latestSeq: 1,
      events: [{ eventId: validEvent.eventId, serverSeq: 1, duplicate: false }],
    });
    expect(pushRes.latestSeq).toBe(1);

    const pullRes = SyncPullResponseSchema.parse({
      events: [stored],
      latestSeq: 1,
      hasMore: false,
    });
    expect(pullRes.events).toHaveLength(1);
  });

  it('validates pairing code alphabet, TTL bounds, and claim normalization', () => {
    expect(PAIRING_CODE_ALPHABET).not.toMatch(/[0O1I]/);
    expect(PAIRING_CODE_ALPHABET).toHaveLength(32);

    expect(PairCreateRequestSchema.parse({})).toEqual({ ttlSeconds: 300 });
    expect(PairCreateRequestSchema.safeParse({ ttlSeconds: 59 }).success).toBe(
      false,
    );
    expect(PairCreateRequestSchema.safeParse({ ttlSeconds: 601 }).success).toBe(
      false,
    );

    expect(
      PairCreateResponseSchema.safeParse({
        code: 'AB23CD',
        expiresAt: NOW_ISO,
      }).success,
    ).toBe(true);
    expect(
      PairCreateResponseSchema.safeParse({
        code: 'AB01OI',
        expiresAt: NOW_ISO,
      }).success,
    ).toBe(false);

    const claim = PairClaimRequestSchema.parse({
      code: ' ab2-3cd ',
      deviceId: 'android-phone-1',
      label: 'Galaxy Phone',
    });
    expect(claim.code).toBe('AB23CD');

    expect(
      PairClaimResponseSchema.parse({
        deviceId: 'android-phone-1',
        role: 'client',
        deviceToken: 'tok_0123456789abcdef',
        latestSeq: 0,
      }).role,
    ).toBe('client');
  });

  it('enforces strict DeviceSummarySchema without token fields', () => {
    const valid = DeviceSummarySchema.parse({
      deviceId: 'hub-1',
      role: 'hub',
      label: 'Mac Hub',
      createdAt: NOW_ISO,
      lastSeenAt: NOW_ISO,
      revokedAt: null,
    });
    expect(valid.deviceId).toBe('hub-1');

    expect(
      DeviceSummarySchema.safeParse({
        ...valid,
        tokenHash: 'deadbeef',
      }).success,
    ).toBe(false);

    expect(
      DeviceSummarySchema.safeParse({
        ...valid,
        deviceToken: 'secret-token-value',
      }).success,
    ).toBe(false);
  });

  it('validates bootstrap, WS ticket, and WS client/server messages', () => {
    expect(
      HubBootstrapResponseSchema.parse({
        hubId: 'primary',
        deviceId: 'hub-primary',
        deviceToken: 'tok_0123456789abcdef',
      }).hubId,
    ).toBe('primary');

    expect(
      WsTicketResponseSchema.parse({
        ticket: 'ticket_0123456789abcdef',
        expiresAt: NOW_ISO,
      }).ticket,
    ).toContain('ticket_');

    expect(
      WsClientMessageSchema.parse({ type: 'ping', ts: 1700000000000 }),
    ).toEqual({ type: 'ping', ts: 1700000000000 });

    expect(
      WsServerMessageSchema.parse({ type: 'pong', ts: 1700000000000 }),
    ).toEqual({ type: 'pong', ts: 1700000000000 });

    expect(
      WsServerMessageSchema.parse({
        type: 'sync_available',
        latestSeq: 42,
        originDeviceId: 'android-1',
      }),
    ).toEqual({
      type: 'sync_available',
      latestSeq: 42,
      originDeviceId: 'android-1',
    });
  });

  it('validates shared single-source-of-truth AI plan, coach, and cycleProposal schemas', () => {
    const validPlan = AiPlanSchema.parse({
      schemaVersion: 1,
      revision: 'rev-1',
      generatedAt: NOW_ISO,
      basedOnLogDate: '2026-12-28',
      summary: '강도를 유지해요',
      sessionOverrides: [],
    });

    const validProposal = AiCycleProposalSchema.parse({
      proposalId: 'prop-1',
      createdAt: NOW_ISO,
      recommendedPhase: 'strength',
      plannedWeeks: 4,
      title: '스트렝스 전환',
      weeklyAdjustments: {
        repRange: '1~5회',
        rirTarget: 'RIR 1~3',
        volumeBand: '8~12세트',
        hiitPerWeek: '주 0~1회',
        dietAlignment: '유지 식단',
      },
    });

    const validCoach = AiCoachReportSchema.parse({
      schemaVersion: 1,
      revision: 'coach-1',
      generatedAt: NOW_ISO,
      basedOnLogDate: '2026-12-28',
      headline: '회복이 안정적이에요',
      sections: {
        training: '볼륨이 적절해요',
        recovery: '수면이 충분해요',
        nextFocus: '다음 세션 집중',
      },
      cycleProposal: validProposal,
    });

    expect(
      AiPipelineOutputSchema.safeParse({
        aiPlan: validPlan,
        aiCoach: validCoach,
      }).success,
    ).toBe(true);

    // Missing hiitPerWeek must fail validation consistently across client and hub
    expect(
      AiCycleProposalSchema.safeParse({
        ...validProposal,
        weeklyAdjustments: {
          repRange: '1~5회',
          rirTarget: 'RIR 1~3',
          volumeBand: '8~12세트',
          dietAlignment: '유지 식단',
        },
      }).success,
    ).toBe(false);
  });
});
