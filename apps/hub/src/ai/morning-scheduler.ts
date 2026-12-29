import type { HubDatabase, MorningAutoScope } from '../db';
import type { GenerateTodayPlansResult, TodayPlanScope } from './chat-pipeline';

export const DEFAULT_MORNING_SCHEDULER_INTERVAL_MS = 60_000;
export const DEFAULT_MORNING_MAX_RETRIES_PER_DAY = 2;

export interface MorningSchedulerQueueLike {
  enqueueGenerateTodayPlans(
    paramsOrDateISO?:
      | string
      | { dateISO?: string; scope?: TodayPlanScope },
    scope?: TodayPlanScope,
  ): Promise<GenerateTodayPlansResult>;
}

export interface MorningAutoSchedulerOptions {
  db: HubDatabase;
  aiQueue: MorningSchedulerQueueLike;
  intervalMs?: number;
  maxRetriesPerDay?: number;
  now?: () => Date;
}

export interface MorningTickResult {
  action:
    | 'disabled'
    | 'before_time'
    | 'already_done'
    | 'already_exists'
    | 'retry_limit_reached'
    | 'in_flight'
    | 'generated'
    | 'failed';
  dateISO: string;
  scope?: TodayPlanScope;
  error?: string;
}

function formatLocalIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatLocalHHMM(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

function hasSnapshotForDate(
  db: HubDatabase,
  entityType: 'daily_workout_plan' | 'daily_meal_timeline',
  dateISO: string,
): boolean {
  const snap = db.getSnapshot(entityType, dateISO);
  return Boolean(snap && !snap.deleted && snap.payload !== null);
}

function resolveMissingScope(
  db: HubDatabase,
  dateISO: string,
  configuredScope: MorningAutoScope,
): TodayPlanScope | null {
  const hasWorkout = hasSnapshotForDate(db, 'daily_workout_plan', dateISO);
  const hasMeal = hasSnapshotForDate(db, 'daily_meal_timeline', dateISO);

  if (configuredScope === 'workout') {
    return hasWorkout ? null : 'workout';
  }
  if (configuredScope === 'meal') {
    return hasMeal ? null : 'meal';
  }
  if (hasWorkout && hasMeal) {
    return null;
  }
  if (!hasWorkout && !hasMeal) {
    return 'both';
  }
  return hasWorkout ? 'meal' : 'workout';
}

export class MorningAutoScheduler {
  private readonly db: HubDatabase;
  private readonly aiQueue: MorningSchedulerQueueLike;
  private readonly intervalMs: number;
  private readonly maxRetriesPerDay: number;
  private readonly now: () => Date;

  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private inFlight = false;
  private failedDateISO: string | null = null;
  private failedAttemptsForDate = 0;

  constructor(options: MorningAutoSchedulerOptions) {
    this.db = options.db;
    this.aiQueue = options.aiQueue;
    this.intervalMs = Math.max(
      100,
      Math.floor(options.intervalMs ?? DEFAULT_MORNING_SCHEDULER_INTERVAL_MS),
    );
    this.maxRetriesPerDay = Math.max(
      0,
      Math.floor(
        options.maxRetriesPerDay ?? DEFAULT_MORNING_MAX_RETRIES_PER_DAY,
      ),
    );
    this.now = options.now ?? (() => new Date());
  }

  start(): void {
    if (this.timer !== null) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      if (this.stopped) return;
      void this.tick().catch(() => {
        // Keep background scheduler resilient
      });
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  isRunning(): boolean {
    return this.timer !== null && !this.stopped;
  }

  getRetryState(): { dateISO: string | null; failedAttempts: number } {
    return {
      dateISO: this.failedDateISO,
      failedAttempts: this.failedAttemptsForDate,
    };
  }

  async tick(): Promise<MorningTickResult> {
    const currentDate = this.now();
    const todayISO = formatLocalIsoDate(currentDate);
    const nowHHMM = formatLocalHHMM(currentDate);

    if (this.failedDateISO !== null && this.failedDateISO !== todayISO) {
      this.failedDateISO = null;
      this.failedAttemptsForDate = 0;
    }

    if (this.inFlight) {
      return { action: 'in_flight', dateISO: todayISO };
    }

    const config = this.db.getAiConfig();
    if (!config.morningAutoEnabled) {
      return { action: 'disabled', dateISO: todayISO };
    }

    if (nowHHMM < config.morningTimeHHMM) {
      return { action: 'before_time', dateISO: todayISO };
    }

    if (this.db.getLastMorningAutoDateISO() === todayISO) {
      return { action: 'already_done', dateISO: todayISO };
    }

    const neededScope = resolveMissingScope(
      this.db,
      todayISO,
      config.morningScope,
    );
    if (!neededScope) {
      this.db.setLastMorningAutoDateISO(todayISO);
      return { action: 'already_exists', dateISO: todayISO };
    }

    if (
      this.failedDateISO === todayISO &&
      this.failedAttemptsForDate >= this.maxRetriesPerDay
    ) {
      return { action: 'retry_limit_reached', dateISO: todayISO };
    }

    this.inFlight = true;
    try {
      const result = await this.aiQueue.enqueueGenerateTodayPlans({
        dateISO: todayISO,
        scope: neededScope,
      });

      if (result.ok) {
        this.db.setLastMorningAutoDateISO(todayISO);
        this.failedDateISO = null;
        this.failedAttemptsForDate = 0;
        return {
          action: 'generated',
          dateISO: todayISO,
          scope: neededScope,
        };
      }

      this.failedDateISO = todayISO;
      this.failedAttemptsForDate += 1;
      return {
        action: 'failed',
        dateISO: todayISO,
        scope: neededScope,
        error: result.error ?? 'Morning auto generation failed',
      };
    } catch (error) {
      this.failedDateISO = todayISO;
      this.failedAttemptsForDate += 1;
      return {
        action: 'failed',
        dateISO: todayISO,
        scope: neededScope,
        error:
          error instanceof Error
            ? error.message
            : 'Unexpected morning auto generation failure',
      };
    } finally {
      this.inFlight = false;
    }
  }
}
