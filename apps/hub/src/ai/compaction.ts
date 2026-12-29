import crypto from 'node:crypto';
import {
  ChatMessageSchema,
  ChatSessionSummarySchema,
  CoachMemoryItemSchema,
  assertNoSecretKeysInPayload,
  findPrototypePollutionPaths,
  findSecretIssuesInPayload,
  isForbiddenPrototypeKey,
  type ChatMessage,
  type ChatSessionSummary,
  type CoachMemoryItem,
} from '@liftlog/sync-protocol';
import type { HubDatabase } from '../db';
import type { RelayBridge } from '../relay-bridge';
import {
  CHAT_COMPACTION_OUTPUT_JSON_SCHEMA,
  ChatCompactionAiOutputSchema,
  HUB_CHAT_MAX_SUMMARY_LENGTH,
  writeChatCompactionOutputJsonSchemaFile,
  type ChatCompactionAiOutput,
  type ChatMemoryUpdate,
} from './chat-output-json-schema';
import {
  buildProviderInvocation,
  runCliProcess,
  type BuildProviderInvocationOptions,
  type CliInvocation,
  type RunCliOptions,
  type RunCliResult,
} from './providers';
import {
  deepSanitizeStrings,
  redactSecrets,
  sanitizeForbiddenPunctuation,
} from './sanitize';

export const COMPACTION_MESSAGE_THRESHOLD = 16;
export const COMPACTION_CHAR_THRESHOLD = 6_000;
export const COMPACTION_PRESERVE_RECENT_COUNT = 6;

export interface CompactionNeedAssessment {
  shouldCompact: boolean;
  reason: 'none' | 'message_count' | 'char_count' | 'manual';
  uncompressedMessages: ChatMessage[];
  messagesToCompact: ChatMessage[];
  preservedRecentMessages: ChatMessage[];
  uncompressedCount: number;
  uncompressedChars: number;
}

export interface ApplyMemoryUpdatesResult {
  appliedCount: number;
  upserted: CoachMemoryItem[];
  removedIds: string[];
}

export interface RunChatCompactionOptions {
  db: HubDatabase;
  relayBridge?: RelayBridge | null;
  cliRunner?: (
    invocation: CliInvocation,
    options?: RunCliOptions,
  ) => Promise<RunCliResult>;
  cliOptions?: RunCliOptions;
  pathOptions?: BuildProviderInvocationOptions;
  force?: boolean;
  now?: () => Date;
  signal?: AbortSignal;
}

export interface ChatCompactionResult {
  ok: boolean;
  compacted: boolean;
  usedFallback: boolean;
  reason: 'none' | 'message_count' | 'char_count' | 'manual';
  compactedMessageCount: number;
  preservedMessageCount: number;
  appliedMemoryUpdates: number;
  summary: ChatSessionSummary | null;
  error?: string;
}

function normalizeTextForComparison(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

function parseChatMessagesFromDb(db: HubDatabase): ChatMessage[] {
  const rawList = db.listChatMessages(500);
  const parsed: ChatMessage[] = [];
  for (const item of rawList) {
    const res = ChatMessageSchema.safeParse(item);
    if (res.success) {
      parsed.push(res.data);
    }
  }
  return parsed;
}

export function getUncompressedMessages(
  messages: readonly ChatMessage[],
  existingSummary: ChatSessionSummary | null,
): ChatMessage[] {
  if (!existingSummary) {
    return [...messages];
  }
  const coveredIdx = messages.findIndex(
    (msg) => msg.messageId === existingSummary.coveredUntilMessageId,
  );
  if (coveredIdx === -1) {
    return [...messages];
  }
  return messages.slice(coveredIdx + 1);
}

export function evaluateCompactionNeed(
  messages: readonly ChatMessage[],
  existingSummary: ChatSessionSummary | null,
  options?: { force?: boolean },
): CompactionNeedAssessment {
  const uncompressedMessages = getUncompressedMessages(
    messages,
    existingSummary,
  );
  const uncompressedCount = uncompressedMessages.length;
  const uncompressedChars = uncompressedMessages.reduce(
    (sum, msg) => sum + msg.text.length,
    0,
  );

  const preserveCount = Math.min(
    COMPACTION_PRESERVE_RECENT_COUNT,
    uncompressedMessages.length,
  );
  const compactCount = Math.max(0, uncompressedMessages.length - preserveCount);
  const messagesToCompact = uncompressedMessages.slice(0, compactCount);
  const preservedRecentMessages = uncompressedMessages.slice(compactCount);

  if (options?.force) {
    // For manual compaction, compact everything older than the latest 6 messages,
    // or if there are <= 6 uncompressed messages total, compact all but the latest 1 if at least 2 exist.
    let manualCompact = messagesToCompact;
    let manualPreserved = preservedRecentMessages;
    if (manualCompact.length === 0 && uncompressedMessages.length >= 2) {
      manualCompact = uncompressedMessages.slice(
        0,
        uncompressedMessages.length - 1,
      );
      manualPreserved = uncompressedMessages.slice(
        uncompressedMessages.length - 1,
      );
    }
    return {
      shouldCompact: manualCompact.length > 0,
      reason: manualCompact.length > 0 ? 'manual' : 'none',
      uncompressedMessages,
      messagesToCompact: manualCompact,
      preservedRecentMessages: manualPreserved,
      uncompressedCount,
      uncompressedChars,
    };
  }

  if (messagesToCompact.length === 0) {
    return {
      shouldCompact: false,
      reason: 'none',
      uncompressedMessages,
      messagesToCompact: [],
      preservedRecentMessages,
      uncompressedCount,
      uncompressedChars,
    };
  }

  if (uncompressedCount >= COMPACTION_MESSAGE_THRESHOLD) {
    return {
      shouldCompact: true,
      reason: 'message_count',
      uncompressedMessages,
      messagesToCompact,
      preservedRecentMessages,
      uncompressedCount,
      uncompressedChars,
    };
  }

  if (uncompressedChars >= COMPACTION_CHAR_THRESHOLD) {
    return {
      shouldCompact: true,
      reason: 'char_count',
      uncompressedMessages,
      messagesToCompact,
      preservedRecentMessages,
      uncompressedCount,
      uncompressedChars,
    };
  }

  return {
    shouldCompact: false,
    reason: 'none',
    uncompressedMessages,
    messagesToCompact: [],
    preservedRecentMessages,
    uncompressedCount,
    uncompressedChars,
  };
}

function sanitizeSummaryText(raw: string): string {
  const cleaned = sanitizeForbiddenPunctuation(redactSecrets(raw))
    .replace(/\r\n/g, '\n')
    .trim();
  if (cleaned.length <= HUB_CHAT_MAX_SUMMARY_LENGTH) {
    return cleaned;
  }
  return `${cleaned.slice(0, HUB_CHAT_MAX_SUMMARY_LENGTH - 3).trimEnd()}...`;
}

export function buildDeterministicFallbackSummary(
  messagesToCompact: readonly ChatMessage[],
  existingSummary: ChatSessionSummary | null,
): string {
  const sections: string[] = [];
  if (existingSummary?.summaryText.trim()) {
    sections.push(existingSummary.summaryText.trim().slice(0, 600));
  }

  const lines: string[] = [];
  for (const msg of messagesToCompact) {
    const roleLabel = msg.role === 'user' ? '사용자' : '코치';
    const compactLine = sanitizeForbiddenPunctuation(redactSecrets(msg.text))
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    if (compactLine) {
      lines.push(`[${roleLabel}] ${compactLine}`);
    }
  }

  if (lines.length > 0) {
    const recentSlice = lines.slice(-10).join('\n');
    sections.push(`최근 정리된 대화 핵심:\n${recentSlice}`);
  }

  const combined = sections.join('\n\n').trim();
  return sanitizeSummaryText(
    combined || '이전 코치 대화 맥락을 요약해 보관했어요.',
  );
}

export function applyMemoryUpdatesToDb(
  db: HubDatabase,
  updates: readonly ChatMemoryUpdate[],
  nowIso: string = new Date().toISOString(),
): ApplyMemoryUpdatesResult {
  if (updates.length === 0) {
    return { appliedCount: 0, upserted: [], removedIds: [] };
  }

  const existingMemories = db.listCoachMemories({
    includeArchived: true,
    limit: 200,
  });
  const byId = new Map<string, CoachMemoryItem>();
  const byCategoryContent = new Map<string, CoachMemoryItem>();

  for (const item of existingMemories) {
    byId.set(item.memoryId, item);
    if (!item.archived) {
      byCategoryContent.set(
        `${item.category}:${normalizeTextForComparison(item.content)}`,
        item,
      );
    }
  }

  const hubDeviceId = db.getHubDeviceId();
  const upserted: CoachMemoryItem[] = [];
  const removedIds: string[] = [];

  for (const update of updates) {
    const cleanContent = sanitizeForbiddenPunctuation(
      redactSecrets(update.content),
    )
      .trim()
      .slice(0, 240);
    if (!cleanContent) continue;

    if (update.op === 'remove') {
      const target =
        (update.memoryId ? byId.get(update.memoryId) : undefined) ??
        byCategoryContent.get(
          `${update.category}:${normalizeTextForComparison(cleanContent)}`,
        );
      if (!target) continue;

      const parsedArchived = CoachMemoryItemSchema.safeParse({
        ...target,
        archived: true,
        updatedAt: nowIso,
      });
      if (!parsedArchived.success) continue;
      const archivedItem: CoachMemoryItem = parsedArchived.data;
      if (
        findSecretIssuesInPayload(
          archivedItem,
          `coach_memory.${archivedItem.memoryId}`,
        ).length > 0
      ) {
        continue;
      }

      db.recordLocalEvent(
        {
          eventId: `evt_coach_mem_rm_${crypto.randomUUID()}`,
          entityType: 'coach_memory',
          entityKey: archivedItem.memoryId,
          payload: archivedItem as unknown as Record<string, unknown>,
          clientUpdatedAt: nowIso,
        },
        hubDeviceId,
        nowIso,
      );
      byId.set(archivedItem.memoryId, archivedItem);
      removedIds.push(archivedItem.memoryId);
      continue;
    }

    const dedupKey = `${update.category}:${normalizeTextForComparison(cleanContent)}`;
    const matched =
      (update.memoryId ? byId.get(update.memoryId) : undefined) ??
      byCategoryContent.get(dedupKey);

    const requestedMemoryId = update.memoryId?.trim();
    if (requestedMemoryId && isForbiddenPrototypeKey(requestedMemoryId)) {
      continue;
    }

    const memoryId =
      matched?.memoryId ??
      (requestedMemoryId || `mem_${crypto.randomUUID().slice(0, 12)}`);

    const parsedNext = CoachMemoryItemSchema.safeParse({
      memoryId,
      category: update.category,
      content: cleanContent,
      source: matched?.source ?? 'ai',
      pinned: matched?.pinned ?? false,
      updatedAt: nowIso,
    });
    if (!parsedNext.success) continue;
    const nextItem: CoachMemoryItem = parsedNext.data;
    if (
      findSecretIssuesInPayload(nextItem, `coach_memory.${nextItem.memoryId}`)
        .length > 0
    ) {
      continue;
    }

    db.recordLocalEvent(
      {
        eventId: `evt_coach_mem_up_${crypto.randomUUID()}`,
        entityType: 'coach_memory',
        entityKey: nextItem.memoryId,
        payload: nextItem as unknown as Record<string, unknown>,
        clientUpdatedAt: nowIso,
      },
      hubDeviceId,
      nowIso,
    );
    byId.set(nextItem.memoryId, nextItem);
    byCategoryContent.set(dedupKey, nextItem);
    upserted.push(nextItem);
  }

  return {
    appliedCount: upserted.length + removedIds.length,
    upserted,
    removedIds,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function extractCompactionJson(rawStdout: string): unknown {
  const trimmed = rawStdout.trim();
  if (!trimmed) {
    throw new Error('Empty compaction stdout');
  }

  const unwrapIfAgyEnvelope = (obj: Record<string, unknown>): unknown => {
    if (typeof obj.status === 'string' && obj.status !== 'SUCCESS') {
      throw new Error(`Compaction CLI returned status ${obj.status}`);
    }
    if (isPlainObject(obj.structured_output)) {
      return obj.structured_output;
    }
    if (typeof obj.response === 'string' && obj.response.trim().length > 0) {
      const inner = JSON.parse(obj.response.trim()) as unknown;
      if (isPlainObject(inner)) return inner;
    }
    return obj;
  };

  try {
    const direct = JSON.parse(trimmed) as unknown;
    if (isPlainObject(direct)) {
      return unwrapIfAgyEnvelope(direct);
    }
  } catch {
    // Try fenced JSON
  }

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch?.[1]) {
    const parsed = JSON.parse(fenceMatch[1].trim()) as unknown;
    if (isPlainObject(parsed)) {
      return unwrapIfAgyEnvelope(parsed);
    }
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as unknown;
    if (isPlainObject(parsed)) {
      return unwrapIfAgyEnvelope(parsed);
    }
  }

  throw new Error('No JSON object found in compaction CLI output');
}

function buildCompactionPrompt(params: {
  existingSummary: ChatSessionSummary | null;
  activeMemories: readonly CoachMemoryItem[];
  messagesToCompact: readonly ChatMessage[];
}): string {
  return [
    '당신은 개인 피트니스 AI 코치의 대화 메모리 관리자입니다.',
    '이전 요약, 현재 코치 메모리, 그리고 압축 대상 대화를 읽고 정확히 하나의 JSON 객체 { "summaryText": "...", "memoryUpdates": [...] } 만 출력하세요.',
    '규칙:',
    `1. summaryText는 한국어로 핵심 맥락, 최근 의사결정, 식단/운동/관절 흐름을 간결히 통합해 최대 ${HUB_CHAT_MAX_SUMMARY_LENGTH}자 이내로 작성하세요.`,
    '2. memoryUpdates는 선택적 배열(최대 5건)이며, 장기적으로 기억해야 할 선호/기피 음식, 식사 습관, 관절 제약, 일정 패턴, 훈련 메모, 목표 맥락만 upsert 또는 remove로 추출하세요.',
    '3. 가운뎃점과 긴 대시를 쓰지 말고, 비밀값이나 토큰은 절대 출력하지 마세요.',
    '4. 마크다운 코드펜스 없이 순수 JSON만 출력하세요.',
    '',
    '입력 데이터:',
    JSON.stringify(
      {
        existingSummary: params.existingSummary?.summaryText ?? null,
        activeMemories: params.activeMemories.map((m) => ({
          memoryId: m.memoryId,
          category: m.category,
          content: m.content,
          pinned: m.pinned,
        })),
        messagesToCompact: params.messagesToCompact.map((m) => ({
          messageId: m.messageId,
          role: m.role,
          createdAt: m.createdAt,
          text: m.text,
        })),
      },
      null,
      2,
    ),
  ].join('\n');
}

export async function runChatCompaction(
  options: RunChatCompactionOptions,
): Promise<ChatCompactionResult> {
  const now = options.now ?? (() => new Date());
  const db = options.db;
  const messages = parseChatMessagesFromDb(db);
  const existingSummary = db.getChatSessionSummary();
  const assessment = evaluateCompactionNeed(messages, existingSummary, {
    force: options.force,
  });

  if (!assessment.shouldCompact || assessment.messagesToCompact.length === 0) {
    return {
      ok: true,
      compacted: false,
      usedFallback: false,
      reason: 'none',
      compactedMessageCount: 0,
      preservedMessageCount: assessment.preservedRecentMessages.length,
      appliedMemoryUpdates: 0,
      summary: existingSummary,
    };
  }

  const activeMemories = db.listCoachMemories({
    includeArchived: false,
    limit: 50,
  });
  const prompt = buildCompactionPrompt({
    existingSummary,
    activeMemories,
    messagesToCompact: assessment.messagesToCompact,
  });

  const cliRunner = options.cliRunner ?? runCliProcess;
  const config = db.getAiConfig();
  let aiOutput: ChatCompactionAiOutput | null = null;
  let usedFallback = false;

  let invocation: CliInvocation | null = null;
  let schemaCleanup: (() => void) | null = null;

  try {
    let effectivePathOptions = options.pathOptions;
    if (config.provider === 'agy' && !options.pathOptions?.jsonSchemaPath) {
      const tempSchema = writeChatCompactionOutputJsonSchemaFile(
        options.pathOptions?.tempDir,
      );
      schemaCleanup = tempSchema.cleanup;
      effectivePathOptions = {
        ...options.pathOptions,
        jsonSchemaPath: tempSchema.filePath,
      };
    }

    invocation = buildProviderInvocation(config, prompt, effectivePathOptions);
    const cliResult = await cliRunner(invocation, {
      ...options.cliOptions,
      ...(options.signal ? { signal: options.signal } : {}),
    });

    if (
      !cliResult.aborted &&
      !cliResult.timedOut &&
      cliResult.exitCode === 0 &&
      cliResult.stdout.trim().length > 0
    ) {
      const extracted = extractCompactionJson(cliResult.stdout);
      if (
        findPrototypePollutionPaths(extracted, 'chat_compaction_output')
          .length === 0
      ) {
        assertNoSecretKeysInPayload(extracted, 'chat_compaction_output');
        const sanitized = deepSanitizeStrings(extracted);
        const parsed = ChatCompactionAiOutputSchema.safeParse(sanitized);
        if (parsed.success) {
          aiOutput = parsed.data;
        }
      }
    }
  } catch {
    // Fall back to deterministic compaction so chat is never blocked
  } finally {
    invocation?.cleanup?.();
    schemaCleanup?.();
  }

  let finalSummaryText: string;
  let memoryUpdates: ChatMemoryUpdate[] = [];

  if (aiOutput) {
    finalSummaryText = sanitizeSummaryText(aiOutput.summaryText);
    memoryUpdates = aiOutput.memoryUpdates ?? [];
  } else {
    usedFallback = true;
    finalSummaryText = buildDeterministicFallbackSummary(
      assessment.messagesToCompact,
      existingSummary,
    );
  }

  const nowIso = now().toISOString();
  const memResult = applyMemoryUpdatesToDb(db, memoryUpdates, nowIso);

  const lastCompactedMsg =
    assessment.messagesToCompact[assessment.messagesToCompact.length - 1]!;
  const coveredIdx = messages.findIndex(
    (m) => m.messageId === lastCompactedMsg.messageId,
  );
  const coveredMessageCount = existingSummary
    ? existingSummary.coveredMessageCount + assessment.messagesToCompact.length
    : coveredIdx >= 0
      ? coveredIdx + 1
      : assessment.messagesToCompact.length;

  const nextSummary: ChatSessionSummary = ChatSessionSummarySchema.parse({
    summaryId: 'current',
    summaryText: finalSummaryText,
    coveredUntilMessageId: lastCompactedMsg.messageId,
    coveredMessageCount,
    compactedAt: nowIso,
    updatedAt: nowIso,
    compactionCount: (existingSummary?.compactionCount ?? 0) + 1,
  });

  assertNoSecretKeysInPayload(nextSummary, 'chat_session_summary.current');

  db.recordLocalEvent(
    {
      eventId: `evt_chat_summary_${crypto.randomUUID()}`,
      entityType: 'chat_session_summary',
      entityKey: 'current',
      payload: nextSummary as unknown as Record<string, unknown>,
      clientUpdatedAt: nowIso,
    },
    db.getHubDeviceId(),
    nowIso,
  );

  if (
    options.relayBridge &&
    !options.signal?.aborted &&
    options.relayBridge.getStatus().state !== 'unconfigured'
  ) {
    try {
      await options.relayBridge.syncNow();
    } catch {
      // Local events remain safely queued in SQLite
    }
  }

  return {
    ok: true,
    compacted: true,
    usedFallback,
    reason: assessment.reason,
    compactedMessageCount: assessment.messagesToCompact.length,
    preservedMessageCount: assessment.preservedRecentMessages.length,
    appliedMemoryUpdates: memResult.appliedCount,
    summary: nextSummary,
  };
}

export { CHAT_COMPACTION_OUTPUT_JSON_SCHEMA };
