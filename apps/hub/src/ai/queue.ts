import type { StoredSyncEvent, SyncEntityType } from '@liftlog/sync-protocol';
import type { AiRunRecord, HubDatabase } from '../db';
import type { AiPipeline, AiPipelineRunResult } from './pipeline';

export const AUTO_AI_TRIGGER_ENTITY_TYPES: ReadonlySet<SyncEntityType> =
  new Set<SyncEntityType>(['workout_session', 'body_checkin', 'coach_request']);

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
  onRunFinished?: (result: AiPipelineRunResult) => void;
}

/**
 * Debounced single-concurrency queue for automatic and manual AI coaching runs.
 */
export class AiRunQueue {
  private readonly db: HubDatabase;
  private readonly pipeline: AiPipeline;
  private readonly onRunFinished?: (result: AiPipelineRunResult) => void;

  private stopped = false;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private activePromise: Promise<AiPipelineRunResult> | null = null;
  private pendingAutoTrigger: string | null = null;

  constructor(options: AiRunQueueOptions) {
    this.db = options.db;
    this.pipeline = options.pipeline;
    this.onRunFinished = options.onRunFinished;
  }

  isRunning(): boolean {
    return this.activePromise !== null;
  }

  onIncomingEvents(events: readonly StoredSyncEvent[]): void {
    if (this.stopped) return;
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

  scheduleAutoRun(trigger: string, debounceMs?: number): void {
    if (this.stopped) return;
    const delay =
      debounceMs !== undefined
        ? Math.max(0, debounceMs)
        : this.db.getAiConfig().debounceMs;

    this.pendingAutoTrigger = trigger;

    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (this.stopped) return;
      void this.flushPendingAutoRun().catch(() => {
        // Prevent unhandled promise rejection on background auto runs
      });
    }, delay);
    this.debounceTimer.unref?.();
  }

  private async flushPendingAutoRun(): Promise<void> {
    if (this.stopped || this.activePromise !== null) return;
    const trigger = this.pendingAutoTrigger;
    if (!trigger) return;
    this.pendingAutoTrigger = null;

    try {
      await this.executeUnderLock(trigger);
    } catch {
      // Defensive catch to keep background loop resilient
    }

    if (!this.stopped && this.pendingAutoTrigger !== null) {
      void this.flushPendingAutoRun().catch(() => {
        // Prevent unhandled rejection on chained auto run
      });
    }
  }

  async runManual(trigger: string = 'manual'): Promise<AiPipelineRunResult> {
    if (this.activePromise !== null) {
      throw new AiRunAlreadyActiveError(this.db.getActiveAiRun());
    }

    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingAutoTrigger = null;

    const result = await this.executeUnderLock(trigger);

    if (!this.stopped && this.pendingAutoTrigger !== null) {
      void this.flushPendingAutoRun().catch(() => {
        // Prevent unhandled rejection
      });
    }

    return result;
  }

  startManualAsync(trigger: string = 'manual'): Promise<AiPipelineRunResult> {
    if (this.activePromise !== null) {
      throw new AiRunAlreadyActiveError(this.db.getActiveAiRun());
    }

    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingAutoTrigger = null;

    const promise = this.executeUnderLock(trigger);
    void promise
      .catch(() => {
        // Swallow rejection on background-triggered manual runs
      })
      .finally(() => {
        if (!this.stopped && this.pendingAutoTrigger !== null) {
          void this.flushPendingAutoRun().catch(() => {
            // Prevent unhandled rejection
          });
        }
      });
    return promise;
  }

  private executeUnderLock(trigger: string): Promise<AiPipelineRunResult> {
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
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pipeline.abortActiveRun();
  }

  async stopAndWait(): Promise<void> {
    this.stop();
    await this.waitForIdle();
  }
}
