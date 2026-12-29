import type { StoredSyncEvent, SyncEntityType } from '@liftlog/sync-protocol';
import type { AiRunRecord, HubDatabase } from '../db';
import type {
  ActiveChatActivitySnapshot,
  AiChatPipeline,
  AiChatRunResult,
  ChatTurnOptions,
  GenerateTodayPlansResult,
  TodayPlanScope,
} from './chat-pipeline';
import type { ChatCompactionResult } from './compaction';
import type { AiPipeline, AiPipelineRunResult } from './pipeline';

export const AUTO_AI_TRIGGER_ENTITY_TYPES: ReadonlySet<SyncEntityType> =
  new Set<SyncEntityType>(['workout_session', 'body_checkin', 'coach_request']);

export const DEFAULT_CHAT_DEBOUNCE_MS = 400;

export class AiRunAlreadyActiveError extends Error {
  readonly activeRun: AiRunRecord | null;

  constructor(activeRun: AiRunRecord | null) {
    super('An AI coaching run is already in progress');
    this.name = 'AiRunAlreadyActiveError';
    this.activeRun = activeRun;
  }
}

export interface AiRunQueueOptions {
  db: HubDatabase;
  pipeline: AiPipeline;
  chatPipeline?: AiChatPipeline | null;
  chatDebounceMs?: number;
  onRunFinished?: (result: AiPipelineRunResult) => void;
  onChatFinished?: (result: AiChatRunResult) => void;
  onTodayPlansFinished?: (result: GenerateTodayPlansResult) => void;
}

interface QueuedChatTask {
  kind: 'chat';
  messageId: string;
  options?: ChatTurnOptions;
  ready: boolean;
  waiters: Array<{
    resolve: (result: AiChatRunResult) => void;
    reject: (error: Error) => void;
  }>;
}

interface QueuedTodayPlansTask {
  kind: 'today_plans';
  dateISO?: string;
  scope: TodayPlanScope;
  waiters: Array<{
    resolve: (result: GenerateTodayPlansResult) => void;
    reject: (error: Error) => void;
  }>;
}

interface QueuedCompactTask {
  kind: 'compact';
  force: boolean;
  waiters: Array<{
    resolve: (result: ChatCompactionResult) => void;
    reject: (error: Error) => void;
  }>;
}

type SerializedInteractiveTask =
  | QueuedChatTask
  | QueuedTodayPlansTask
  | QueuedCompactTask;

/**
 * Debounced single-concurrency queue for automatic coaching runs, manual runs,
 * real-time AI chat replies (400ms short debounce, independent of autoAiEnabled),
 * and today's dynamic workout/meal plan generation.
 */
export class AiRunQueue {
  private readonly db: HubDatabase;
  private readonly pipeline: AiPipeline;
  private readonly chatPipeline: AiChatPipeline | null;
  private readonly chatDebounceMs: number;
  private readonly onRunFinished?: (result: AiPipelineRunResult) => void;
  private readonly onChatFinished?: (result: AiChatRunResult) => void;
  private readonly onTodayPlansFinished?: (
    result: GenerateTodayPlansResult,
  ) => void;

  private stopped = false;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private chatDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private activePromise: Promise<unknown> | null = null;
  private activeChatMessageId: string | null = null;
  private activeChatTask: QueuedChatTask | null = null;
  private pendingAutoTrigger: string | null = null;
  private autoTriggerReady = false;
  private readonly interactiveTasks: SerializedInteractiveTask[] = [];

  constructor(options: AiRunQueueOptions) {
    this.db = options.db;
    this.pipeline = options.pipeline;
    this.chatPipeline = options.chatPipeline ?? null;
    this.chatDebounceMs = Math.max(
      0,
      Math.floor(options.chatDebounceMs ?? DEFAULT_CHAT_DEBOUNCE_MS),
    );
    this.onRunFinished = options.onRunFinished;
    this.onChatFinished = options.onChatFinished;
    this.onTodayPlansFinished = options.onTodayPlansFinished;
  }

  isRunning(): boolean {
    return this.activePromise !== null;
  }

  hasChatPipeline(): boolean {
    return this.chatPipeline !== null;
  }

  getActiveChatActivity(): ActiveChatActivitySnapshot | null {
    return this.chatPipeline?.getActiveChatActivity() ?? null;
  }

  onIncomingEvents(events: readonly StoredSyncEvent[]): void {
    if (this.stopped) return;

    // 1. Real-time pending user chat messages bypass autoAiEnabled and 15s debounce
    if (this.chatPipeline) {
      let queuedAnyChat = false;
      for (const event of events) {
        if (event.deleted || event.entityType !== 'chat_message') continue;
        const payload = event.payload;
        if (!payload || payload.role !== 'user' || payload.status !== 'pending') {
          continue;
        }
        const messageId =
          typeof payload.messageId === 'string' && payload.messageId.trim()
            ? payload.messageId.trim()
            : event.entityKey;
        if (!messageId) continue;
        if (this.isChatMessageAlreadyHandledOrQueued(messageId)) {
          continue;
        }
        this.interactiveTasks.push({
          kind: 'chat',
          messageId,
          ready: false,
          waiters: [],
        });
        queuedAnyChat = true;
      }

      if (queuedAnyChat) {
        this.scheduleChatFlush(this.chatDebounceMs);
      }
    }

    // 2. Legacy automatic coaching debounce (respects autoAiEnabled)
    const config = this.db.getAiConfig();
    if (!config.autoAiEnabled) return;

    const matchingTypes = new Set<SyncEntityType>();
    for (const event of events) {
      if (event.deleted) continue;
      if (AUTO_AI_TRIGGER_ENTITY_TYPES.has(event.entityType)) {
        matchingTypes.add(event.entityType);
      }
    }

    if (matchingTypes.size === 0) return;
    const triggerLabel = `auto:${Array.from(matchingTypes).sort().join(',')}`;
    this.scheduleAutoRun(triggerLabel, config.debounceMs);
  }

  private isChatMessageAlreadyHandledOrQueued(messageId: string): boolean {
    if (this.activeChatMessageId === messageId) return true;
    if (
      this.interactiveTasks.some(
        (task) => task.kind === 'chat' && task.messageId === messageId,
      )
    ) {
      return true;
    }
    try {
      if (this.db.hasRepliedToChatMessage(messageId)) {
        return true;
      }
    } catch {
      // Ignore DB lookup errors if closing
    }
    return false;
  }

  private scheduleChatFlush(delayMs: number): void {
    if (this.stopped) return;
    if (this.chatDebounceTimer !== null) {
      clearTimeout(this.chatDebounceTimer);
      this.chatDebounceTimer = null;
    }

    const markChatTasksReady = (): void => {
      for (const task of this.interactiveTasks) {
        if (task.kind === 'chat') {
          task.ready = true;
        }
      }
      if (!this.stopped) {
        void this.drainNextJob().catch(() => {
          // Keep background drain loop resilient
        });
      }
    };

    if (delayMs <= 0) {
      markChatTasksReady();
      return;
    }

    this.chatDebounceTimer = setTimeout(() => {
      this.chatDebounceTimer = null;
      if (this.stopped) return;
      markChatTasksReady();
    }, delayMs);
    this.chatDebounceTimer.unref?.();
  }

  scheduleAutoRun(trigger: string, debounceMs?: number): void {
    if (this.stopped) return;
    const delay =
      debounceMs !== undefined
        ? Math.max(0, debounceMs)
        : this.db.getAiConfig().debounceMs;

    this.pendingAutoTrigger = trigger;
    this.autoTriggerReady = false;

    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (this.stopped) return;
      this.autoTriggerReady = true;
      void this.drainNextJob().catch(() => {
        // Prevent unhandled promise rejection on background auto runs
      });
    }, delay);
    this.debounceTimer.unref?.();
  }

  enqueueChatMessage(
    messageId: string,
    options?: ChatTurnOptions & { immediate?: boolean },
  ): Promise<AiChatRunResult> {
    if (this.stopped) {
      return Promise.resolve({
        ok: false,
        run: null,
        attempts: 0,
        safetyTriggered: false,
        removedSuggestedWeights: 0,
        error: 'AI queue is stopped',
      });
    }
    if (!this.chatPipeline) {
      return Promise.reject(new Error('Chat AI pipeline is not configured'));
    }

    if (this.db.hasRepliedToChatMessage(messageId)) {
      return Promise.resolve({
        ok: true,
        skipped: true,
        run: null,
        attempts: 0,
        safetyTriggered: false,
        removedSuggestedWeights: 0,
      });
    }

    if (this.activeChatTask && this.activeChatTask.messageId === messageId) {
      const runningTask = this.activeChatTask;
      return new Promise<AiChatRunResult>((resolve, reject) => {
        runningTask.waiters.push({ resolve, reject });
      });
    }

    const existingTask = this.interactiveTasks.find(
      (task): task is QueuedChatTask =>
        task.kind === 'chat' && task.messageId === messageId,
    );

    return new Promise<AiChatRunResult>((resolve, reject) => {
      if (existingTask) {
        existingTask.waiters.push({ resolve, reject });
        if (options?.immediate) {
          existingTask.ready = true;
          void this.drainNextJob().catch(() => {});
        }
        return;
      }

      const immediate = options?.immediate ?? true;
      this.interactiveTasks.push({
        kind: 'chat',
        messageId,
        options: {
          ...(options?.dateISO ? { dateISO: options.dateISO } : {}),
          ...(options?.contextHint ? { contextHint: options.contextHint } : {}),
        },
        ready: immediate,
        waiters: [{ resolve, reject }],
      });

      if (immediate) {
        void this.drainNextJob().catch(() => {});
      } else {
        this.scheduleChatFlush(this.chatDebounceMs);
      }
    });
  }

  runChatMessage(
    messageId: string,
    options?: ChatTurnOptions,
  ): Promise<AiChatRunResult> {
    return this.enqueueChatMessage(messageId, {
      ...options,
      immediate: true,
    });
  }

  enqueueGenerateTodayPlans(
    paramsOrDateISO?:
      | string
      | { dateISO?: string; scope?: TodayPlanScope },
    scopeArg?: TodayPlanScope,
  ): Promise<GenerateTodayPlansResult> {
    if (this.stopped) {
      return Promise.reject(new Error('AI queue is stopped'));
    }
    if (!this.chatPipeline) {
      return Promise.reject(new Error('Chat AI pipeline is not configured'));
    }

    const dateISO =
      typeof paramsOrDateISO === 'string'
        ? paramsOrDateISO
        : paramsOrDateISO?.dateISO;
    const scope: TodayPlanScope =
      typeof paramsOrDateISO === 'object' && paramsOrDateISO !== null
        ? (paramsOrDateISO.scope ?? scopeArg ?? 'both')
        : (scopeArg ?? 'both');

    return new Promise<GenerateTodayPlansResult>((resolve, reject) => {
      this.interactiveTasks.push({
        kind: 'today_plans',
        ...(dateISO ? { dateISO } : {}),
        scope,
        waiters: [{ resolve, reject }],
      });
      void this.drainNextJob().catch(() => {});
    });
  }

  runGenerateTodayPlans(
    dateISO?: string,
    scope: TodayPlanScope = 'both',
  ): Promise<GenerateTodayPlansResult> {
    return this.enqueueGenerateTodayPlans(dateISO, scope);
  }

  enqueueCompactChat(options?: {
    force?: boolean;
  }): Promise<ChatCompactionResult> {
    if (this.stopped) {
      return Promise.reject(new Error('AI queue is stopped'));
    }
    if (!this.chatPipeline) {
      return Promise.reject(new Error('Chat AI pipeline is not configured'));
    }

    return new Promise<ChatCompactionResult>((resolve, reject) => {
      this.interactiveTasks.push({
        kind: 'compact',
        force: options?.force ?? true,
        waiters: [{ resolve, reject }],
      });
      void this.drainNextJob().catch(() => {});
    });
  }

  private async drainNextJob(): Promise<void> {
    if (this.stopped || this.activePromise !== null) return;

    // Prioritize interactive chat and today-plan tasks ahead of background coaching runs
    const readyInteractiveIdx = this.interactiveTasks.findIndex(
      (task) =>
        task.kind === 'today_plans' || task.kind === 'compact' || task.ready,
    );

    if (readyInteractiveIdx >= 0) {
      const [task] = this.interactiveTasks.splice(readyInteractiveIdx, 1);
      if (task) {
        await this.executeInteractiveTask(task);
        if (!this.stopped) {
          void this.drainNextJob().catch(() => {});
        }
      }
      return;
    }

    if (this.autoTriggerReady && this.pendingAutoTrigger !== null) {
      const trigger = this.pendingAutoTrigger;
      this.pendingAutoTrigger = null;
      this.autoTriggerReady = false;

      try {
        await this.executeCoachingUnderLock(trigger);
      } catch {
        // Defensive catch to keep background loop resilient
      }

      if (!this.stopped) {
        void this.drainNextJob().catch(() => {});
      }
    }
  }

  private async executeInteractiveTask(
    task: SerializedInteractiveTask,
  ): Promise<void> {
    if (!this.chatPipeline) {
      const err = new Error('Chat AI pipeline is not configured');
      for (const waiter of task.waiters) {
        waiter.reject(err);
      }
      return;
    }

    if (task.kind === 'chat') {
      this.activeChatMessageId = task.messageId;
      this.activeChatTask = task;
      const runPromise = this.chatPipeline
        .replyToUserMessage(task.messageId, task.options)
        .then((result) => {
          try {
            this.onChatFinished?.(result);
          } catch {
            // Listener errors must never crash queue
          }
          for (const waiter of task.waiters) {
            waiter.resolve(result);
          }
          return result;
        })
        .catch((error: unknown) => {
          const err =
            error instanceof Error ? error : new Error(String(error));
          for (const waiter of task.waiters) {
            waiter.reject(err);
          }
          throw err;
        })
        .finally(() => {
          this.activeChatMessageId = null;
          this.activeChatTask = null;
          this.activePromise = null;
        });

      this.activePromise = runPromise;
      try {
        await runPromise;
      } catch {
        // Error already forwarded to waiters
      }
      return;
    }

    if (task.kind === 'compact') {
      const runPromise = this.chatPipeline
        .compactConversation({ force: task.force })
        .then((result) => {
          for (const waiter of task.waiters) {
            waiter.resolve(result);
          }
          return result;
        })
        .catch((error: unknown) => {
          const err = error instanceof Error ? error : new Error(String(error));
          for (const waiter of task.waiters) {
            waiter.reject(err);
          }
          throw err;
        })
        .finally(() => {
          this.activePromise = null;
        });

      this.activePromise = runPromise;
      try {
        await runPromise;
      } catch {
        // Error already forwarded to waiters
      }
      return;
    }

    const runPromise = this.chatPipeline
      .generateTodayPlans(task.dateISO, task.scope)
      .then((result) => {
        try {
          this.onTodayPlansFinished?.(result);
        } catch {
          // Listener errors must never crash queue
        }
        for (const waiter of task.waiters) {
          waiter.resolve(result);
        }
        return result;
      })
      .catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        for (const waiter of task.waiters) {
          waiter.reject(err);
        }
        throw err;
      })
      .finally(() => {
        this.activePromise = null;
      });

    this.activePromise = runPromise;
    try {
      await runPromise;
    } catch {
      // Error already forwarded to waiters
    }
  }

  async runManual(trigger: string = 'manual'): Promise<AiPipelineRunResult> {
    if (this.stopped) {
      throw new Error('AI queue is stopped');
    }
    if (this.activePromise !== null) {
      throw new AiRunAlreadyActiveError(this.db.getActiveAiRun());
    }

    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingAutoTrigger = null;
    this.autoTriggerReady = false;

    const result = await this.executeCoachingUnderLock(trigger);

    if (!this.stopped) {
      void this.drainNextJob().catch(() => {
        // Prevent unhandled rejection
      });
    }

    return result;
  }

  startManualAsync(trigger: string = 'manual'): Promise<AiPipelineRunResult> {
    if (this.stopped) {
      return Promise.reject(new Error('AI queue is stopped'));
    }
    if (this.activePromise !== null) {
      throw new AiRunAlreadyActiveError(this.db.getActiveAiRun());
    }

    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingAutoTrigger = null;
    this.autoTriggerReady = false;

    const promise = this.executeCoachingUnderLock(trigger);
    void promise
      .catch(() => {
        // Swallow rejection on background-triggered manual runs
      })
      .finally(() => {
        if (!this.stopped) {
          void this.drainNextJob().catch(() => {
            // Prevent unhandled rejection
          });
        }
      });
    return promise;
  }

  private executeCoachingUnderLock(
    trigger: string,
  ): Promise<AiPipelineRunResult> {
    const runPromise = this.pipeline
      .run(trigger)
      .then((result) => {
        try {
          this.onRunFinished?.(result);
        } catch {
          // Listener errors must never crash queue
        }
        return result;
      })
      .finally(() => {
        this.activePromise = null;
      });

    this.activePromise = runPromise;
    return runPromise;
  }

  async waitForIdle(): Promise<void> {
    while (this.activePromise !== null) {
      try {
        await this.activePromise;
      } catch {
        // Continue waiting until queue settles
      }
    }
  }

  stop(): void {
    this.stopped = true;
    this.pendingAutoTrigger = null;
    this.autoTriggerReady = false;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.chatDebounceTimer !== null) {
      clearTimeout(this.chatDebounceTimer);
      this.chatDebounceTimer = null;
    }

    // Settle any unstarted queued interactive tasks so callers never hang
    const pendingTasks = this.interactiveTasks.splice(
      0,
      this.interactiveTasks.length,
    );
    for (const task of pendingTasks) {
      if (task.kind === 'chat') {
        for (const waiter of task.waiters) {
          waiter.resolve({
            ok: false,
            run: null,
            attempts: 0,
            safetyTriggered: false,
            removedSuggestedWeights: 0,
            error: 'AI queue stopped before task started',
          });
        }
      } else {
        const stopErr = new Error('AI queue stopped before task started');
        for (const waiter of task.waiters) {
          waiter.reject(stopErr);
        }
      }
    }

    this.pipeline.abortActiveRun();
    this.chatPipeline?.abortActiveRun();
  }

  async stopAndWait(): Promise<void> {
    this.stop();
    await this.waitForIdle();
  }
}
