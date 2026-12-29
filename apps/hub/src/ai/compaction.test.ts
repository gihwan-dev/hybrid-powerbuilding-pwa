import type { ChatMessage } from '@liftlog/sync-protocol';
import { describe, expect, it } from 'vitest';
import { MemoryCredentialsStore } from '../credentials';
import { HubDatabase } from '../db';
import { RelayBridge } from '../relay-bridge';
import { HubHttpServer } from '../server';
import {
  ChatMemoryUpdateSchema,
} from './chat-output-json-schema';
import { AiChatPipeline } from './chat-pipeline';
import {
  COMPACTION_CHAR_THRESHOLD,
  COMPACTION_MESSAGE_THRESHOLD,
  COMPACTION_PRESERVE_RECENT_COUNT,
  applyMemoryUpdatesToDb,
  evaluateCompactionNeed,
  runChatCompaction,
} from './compaction';
import { AiPipeline } from './pipeline';
import { AiRunQueue } from './queue';
import { redactSecrets } from './sanitize';

function seedChatMessages(
  db: HubDatabase,
  count: number,
  options?: { textPrefix?: string; startMinute?: number },
): ChatMessage[] {
  const prefix = options?.textPrefix ?? '운동과 식단 기록 문의';
  const startMinute = options?.startMinute ?? 0;
  const created: ChatMessage[] = [];
  for (let i = 0; i < count; i += 1) {
    const mins = startMinute + i;
    const hour = String(Math.floor(mins / 60) % 24).padStart(2, '0');
    const min = String(mins % 60).padStart(2, '0');
    const ts = `2026-12-29T${hour}:${min}:00.000Z`;
    const msg: ChatMessage = {
      messageId: `msg_seq_${String(i + 1).padStart(3, '0')}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: `${prefix} #${i + 1}`,
      createdAt: ts,
      status: 'completed',
    };
    db.recordLocalEvent(
      {
        eventId: `evt_seed_${msg.messageId}`,
        entityType: 'chat_message',
        entityKey: msg.messageId,
        payload: msg as unknown as Record<string, unknown>,
        clientUpdatedAt: ts,
      },
      'client-1',
      ts,
    );
    created.push(msg);
  }
  return created;
}

describe('Chat auto-compaction engine and POST /api/chat/compact', () => {
  it('triggers compaction at 16+ uncompressed messages, preserves latest 6 messages, and extracts coach_memory', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });
    const seeded = seedChatMessages(db, COMPACTION_MESSAGE_THRESHOLD);

    const preCheck = evaluateCompactionNeed(seeded, null);
    expect(preCheck.shouldCompact).toBe(true);
    expect(preCheck.reason).toBe('message_count');
    expect(preCheck.messagesToCompact).toHaveLength(
      COMPACTION_MESSAGE_THRESHOLD - COMPACTION_PRESERVE_RECENT_COUNT,
    );
    expect(preCheck.preservedRecentMessages).toHaveLength(
      COMPACTION_PRESERVE_RECENT_COUNT,
    );

    const result = await runChatCompaction({
      db,
      now: () => new Date('2026-12-29T12:00:00.000Z'),
      cliRunner: async () => ({
        stdout: JSON.stringify({
          summaryText:
            '무릎 통증을 관리하면서 주 4회 상하체 분할과 2200kcal 감량 식단을 유지 중이에요.',
          memoryUpdates: [
            {
              op: 'upsert',
              category: 'diet_habit',
              content: '평일 점심은 닭가슴살 현미 도시락을 선호함',
            },
            {
              op: 'upsert',
              category: 'injury_constraint',
              content: '왼쪽 무릎 뻐근함이 있어 고중량 딥스쿼트는 주의 필요',
            },
          ],
        }),
        stderr: '',
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        durationMs: 12,
      }),
    });

    expect(result.ok).toBe(true);
    expect(result.compacted).toBe(true);
    expect(result.usedFallback).toBe(false);
    expect(result.compactedMessageCount).toBe(10);
    expect(result.preservedMessageCount).toBe(6);
    expect(result.appliedMemoryUpdates).toBe(2);
    expect(result.summary?.summaryId).toBe('current');
    expect(result.summary?.coveredUntilMessageId).toBe('msg_seq_010');
    expect(result.summary?.coveredMessageCount).toBe(10);
    expect(result.summary?.compactionCount).toBe(1);

    const storedSummary = db.getChatSessionSummary();
    expect(storedSummary?.coveredUntilMessageId).toBe('msg_seq_010');

    const storedMemories = db.listCoachMemories();
    expect(storedMemories).toHaveLength(2);
    expect(storedMemories.map((m) => m.category).sort()).toEqual([
      'diet_habit',
      'injury_constraint',
    ]);

    // After compaction, only 6 messages remain uncompressed -> should not re-trigger
    const postCheck = evaluateCompactionNeed(seeded, storedSummary);
    expect(postCheck.shouldCompact).toBe(false);
    expect(postCheck.uncompressedCount).toBe(6);
  });

  it('triggers auto-compaction when uncompressed characters reach 6,000+ even with fewer than 16 messages', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });
    const longPrefix = '가'.repeat(700);
    const seeded = seedChatMessages(db, 10, { textPrefix: longPrefix });
    const totalChars = seeded.reduce((sum, m) => sum + m.text.length, 0);
    expect(totalChars).toBeGreaterThanOrEqual(COMPACTION_CHAR_THRESHOLD);

    const assessment = evaluateCompactionNeed(seeded, null);
    expect(assessment.shouldCompact).toBe(true);
    expect(assessment.reason).toBe('char_count');
    expect(assessment.messagesToCompact).toHaveLength(4);
    expect(assessment.preservedRecentMessages).toHaveLength(6);
  });

  it('falls back to deterministic summary without failing when AI CLI errors out', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(1)'],
    });
    seedChatMessages(db, 16, { textPrefix: '점심 식단 재분배 요청' });

    const result = await runChatCompaction({
      db,
      now: () => new Date('2026-12-29T13:00:00.000Z'),
      cliRunner: async () => ({
        stdout: '',
        stderr: 'CLI crashed unexpectedly',
        exitCode: 1,
        signal: null,
        timedOut: false,
        aborted: false,
        durationMs: 8,
      }),
    });

    expect(result.ok).toBe(true);
    expect(result.compacted).toBe(true);
    expect(result.usedFallback).toBe(true);
    expect(result.summary?.summaryText).toContain('점심 식단 재분배 요청');
    expect(result.summary?.coveredUntilMessageId).toBe('msg_seq_010');
    expect(result.summary?.compactionCount).toBe(1);
  });

  it('exposes manual compaction via POST /api/chat/compact (200 sync and 202 async)', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });
    seedChatMessages(db, 8, { textPrefix: '수동 대화 정리 테스트' });

    const credentials = new MemoryCredentialsStore();
    const relayBridge = new RelayBridge({ db, credentials });
    const aiPipeline = new AiPipeline({ db, credentials, relayBridge });
    const chatPipeline = new AiChatPipeline({
      db,
      credentials,
      relayBridge,
      now: () => new Date('2026-12-29T14:00:00.000Z'),
      cliRunner: async () => ({
        stdout: JSON.stringify({
          summaryText: '수동 컴팩션으로 요약된 핵심 대화입니다.',
          memoryUpdates: [
            {
              op: 'upsert',
              category: 'schedule',
              content: '평일 오전 7시에 운동을 진행하는 패턴',
            },
          ],
        }),
        stderr: '',
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        durationMs: 5,
      }),
    });
    const aiQueue = new AiRunQueue({ db, pipeline: aiPipeline, chatPipeline });
    const server = new HubHttpServer({
      db,
      relayBridge,
      aiQueue,
      port: 0,
    });

    const addr = await server.listen();
    try {
      const syncRes = await fetch(`${addr.url}/api/chat/compact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true, async: false }),
      });
      expect(syncRes.status).toBe(200);
      const syncBody = (await syncRes.json()) as {
        ok: boolean;
        compacted: boolean;
        compactedMessageCount: number;
        summary: { summaryText: string } | null;
      };
      expect(syncBody.ok).toBe(true);
      expect(syncBody.compacted).toBe(true);
      expect(syncBody.compactedMessageCount).toBe(2);
      expect(syncBody.summary?.summaryText).toContain('수동 컴팩션');

      const asyncRes = await fetch(`${addr.url}/api/chat/compact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true, async: true }),
      });
      expect(asyncRes.status).toBe(202);
      const asyncBody = (await asyncRes.json()) as {
        accepted: boolean;
        status: string;
      };
      expect(asyncBody.accepted).toBe(true);
      expect(asyncBody.status).toBe('queued');
      await aiQueue.waitForIdle();
    } finally {
      aiQueue.stop();
      await server.close();
      db.close();
    }
  });

  it('H-2: rejects prototype key in ChatMemoryUpdateSchema.memoryId, safely skips invalid memory updates, and marks userMessage failed in outer catch', async () => {
    expect(
      ChatMemoryUpdateSchema.safeParse({
        op: 'upsert',
        memoryId: '__proto__',
        category: 'preference',
        content: '테스트',
      }).success,
    ).toBe(false);

    const db = new HubDatabase({ dbPath: ':memory:' });
    // Even if an unvalidated bad memoryId reaches applyMemoryUpdatesToDb, it skips cleanly without throwing
    const applied = applyMemoryUpdatesToDb(
      db,
      [
        {
          op: 'upsert',
          memoryId: 'constructor',
          category: 'preference',
          content: '건너뛸 항목',
        },
        {
          op: 'upsert',
          category: 'diet_habit',
          content: '정상 저장될 항목',
        },
      ],
      '2026-12-29T15:00:00.000Z',
    );
    expect(applied.appliedCount).toBe(1);
    expect(db.listCoachMemories()).toHaveLength(1);
    expect(db.listCoachMemories()[0]?.content).toBe('정상 저장될 항목');

    // Outer catch in replyToUserMessage marks userMessage as 'failed' instead of leaving it stuck 'pending'
    const userMsg: ChatMessage = {
      messageId: 'msg_outer_catch_1',
      role: 'user',
      text: '예외 복구 테스트',
      createdAt: '2026-12-29T15:01:00.000Z',
      status: 'pending',
    };
    db.recordLocalEvent(
      {
        eventId: 'evt_outer_catch_1',
        entityType: 'chat_message',
        entityKey: userMsg.messageId,
        payload: userMsg as unknown as Record<string, unknown>,
        clientUpdatedAt: userMsg.createdAt,
      },
      'client-1',
      userMsg.createdAt,
    );

    const throwingPipeline = new AiChatPipeline({
      db,
      now: () => new Date('2026-12-29T15:01:05.000Z'),
      cliRunner: async () => {
        throw new Error('Unexpected runner error');
      },
    });
    // Force an unexpected throw inside try block before executePromptWithRetry
    const origGetOverview = db.getOverviewSnapshot.bind(db);
    db.getOverviewSnapshot = () => {
      db.getOverviewSnapshot = origGetOverview;
      throw new Error('Simulated unexpected failure');
    };

    const res = await throwingPipeline.replyToUserMessage(userMsg.messageId);
    expect(res.ok).toBe(false);
    const latestUserSnap = db.getSnapshot('chat_message', userMsg.messageId);
    expect(latestUserSnap?.payload?.status).toBe('failed');
    db.close();
  });

  it('M-4 & M-5: supports /api/v3/memories/upsert + /delete with archivedCoachMemories in /api/v3/state, and aborts standalone compactConversation on abortActiveRun', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });
    seedChatMessages(db, 8, { textPrefix: '중단 테스트 메시지' });

    const credentials = new MemoryCredentialsStore();
    const relayBridge = new RelayBridge({ db, credentials });
    const aiPipeline = new AiPipeline({ db, credentials, relayBridge });

    let receivedAbortSignal: AbortSignal | undefined;
    const chatPipeline = new AiChatPipeline({
      db,
      credentials,
      relayBridge,
      now: () => new Date('2026-12-29T16:00:00.000Z'),
      cliRunner: async (_inv, opts) => {
        receivedAbortSignal = opts?.signal;
        return new Promise((resolve) => {
          opts?.signal?.addEventListener(
            'abort',
            () => {
              resolve({
                stdout: '',
                stderr: '',
                exitCode: null,
                signal: 'SIGTERM',
                timedOut: false,
                aborted: true,
                durationMs: 5,
              });
            },
            { once: true },
          );
        });
      },
    });

    // M-5: abortActiveRun() immediately aborts standalone compactConversation()
    const compactPromise = chatPipeline.compactConversation({ force: true });
    await new Promise((r) => setTimeout(r, 10));
    expect(receivedAbortSignal?.aborted).toBe(false);
    chatPipeline.abortActiveRun();
    const compactRes = await compactPromise;
    expect(receivedAbortSignal?.aborted).toBe(true);
    expect(compactRes.ok).toBe(true);

    // M-4: HTTP memory upsert/delete + archivedCoachMemories in /api/v3/state
    const aiQueue = new AiRunQueue({ db, pipeline: aiPipeline, chatPipeline });
    const server = new HubHttpServer({ db, relayBridge, aiQueue, port: 0 });
    const addr = await server.listen();
    try {
      const upRes = await fetch(`${addr.url}/api/v3/memories/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memoryId: 'mem_http_1',
          category: 'preference',
          content: '아침 공복 유산소 선호',
          source: 'user',
          pinned: true,
          updatedAt: '2026-12-29T16:01:00.000Z',
        }),
      });
      expect(upRes.status).toBe(200);

      const delRes = await fetch(`${addr.url}/api/v3/memories/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memoryId: 'mem_http_1',
          updatedAt: '2026-12-29T16:02:00.000Z',
        }),
      });
      expect(delRes.status).toBe(200);

      const stateRes = await fetch(`${addr.url}/api/v3/state`);
      const stateBody = (await stateRes.json()) as {
        coachMemories: Array<{ memoryId: string }>;
        archivedCoachMemories: Array<{ memoryId: string; archived?: boolean }>;
      };
      expect(
        stateBody.coachMemories.some((m) => m.memoryId === 'mem_http_1'),
      ).toBe(false);
      expect(
        stateBody.archivedCoachMemories.some(
          (m) => m.memoryId === 'mem_http_1' && m.archived === true,
        ),
      ).toBe(true);

      // M-1 (round 2): Relay tombstone (deleted=1) exposed in deletedCoachMemories of /api/v3/state
      db.applyPulledEvents([
        {
          serverSeq: 99,
          eventId: 'evt_mobile_del_mem_99',
          deviceId: 'mobile-phone-1',
          entityType: 'coach_memory',
          entityKey: 'mem_deleted_on_mobile',
          payload: null,
          deleted: true,
          clientUpdatedAt: '2026-12-29T16:05:00.000Z',
          receivedAt: '2026-12-29T16:05:01.000Z',
        },
      ]);
      const stateAfterDelRes = await fetch(`${addr.url}/api/v3/state`);
      const stateAfterDelBody = (await stateAfterDelRes.json()) as {
        deletedCoachMemories: Array<{ memoryId: string; deletedAt: string }>;
      };
      expect(stateAfterDelBody.deletedCoachMemories).toContainEqual({
        memoryId: 'mem_deleted_on_mobile',
        deletedAt: '2026-12-29T16:05:00.000Z',
      });
    } finally {
      aiQueue.stop();
      await server.close();
      db.close();
    }
  });

  it('L-1 & L-3 (round 2): accumulates coveredMessageCount past 200 messages and redacts standalone PEM BEGIN headers', async () => {
    // L-3: standalone PEM header without END line is redacted
    const pemHeader = `-----${'BEGIN'} RSA ${'PRIVATE'} ${'KEY'}-----`;
    const redacted = redactSecrets(`error snippet: ${pemHeader} truncated`);
    expect(redacted).not.toContain(pemHeader);
    expect(redacted).toContain('[REDACTED]');

    // L-1: coveredMessageCount accumulates accurately past 200 messages
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      provider: 'custom',
      customCommand: [process.execPath, '-e', 'process.exit(0)'],
    });
    seedChatMessages(db, 16, { textPrefix: '누적 카운트 테스트' });

    // Pre-seed summary with coveredMessageCount = 210 covering msg_seq_002
    db.recordLocalEvent(
      {
        eventId: 'evt_summary_210',
        entityType: 'chat_session_summary',
        entityKey: 'current',
        payload: {
          summaryId: 'current',
          summaryText: '이전 210건 요약',
          coveredUntilMessageId: 'msg_seq_002',
          coveredMessageCount: 210,
          compactedAt: '2026-12-29T10:00:00.000Z',
          updatedAt: '2026-12-29T10:00:00.000Z',
          compactionCount: 15,
        },
        clientUpdatedAt: '2026-12-29T10:00:00.000Z',
      },
      'hub-primary',
      '2026-12-29T10:00:00.000Z',
    );

    const res = await runChatCompaction({
      db,
      force: true,
      now: () => new Date('2026-12-29T17:00:00.000Z'),
      cliRunner: async () => ({
        stdout: JSON.stringify({
          summaryText: '누적 218건 요약 완료',
          memoryUpdates: [],
        }),
        stderr: '',
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        durationMs: 5,
      }),
    });

    // 14 uncompressed messages after msg_seq_002 -> preserve 6, compact 8 -> 210 + 8 = 218
    expect(res.ok).toBe(true);
    expect(res.compactedMessageCount).toBe(8);
    expect(res.summary?.coveredMessageCount).toBe(218);
    expect(res.summary?.compactionCount).toBe(16);
    db.close();
  });
});
