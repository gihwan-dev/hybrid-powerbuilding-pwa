import { afterEach, describe, expect, it, vi } from 'vitest';
import { HubDatabase } from '../db';
import type { GenerateTodayPlansResult, TodayPlanScope } from './chat-pipeline';
import {
  MorningAutoScheduler,
  type MorningSchedulerQueueLike,
} from './morning-scheduler';

function makeSuccessResult(
  dateISO: string,
  scope: TodayPlanScope,
): GenerateTodayPlansResult {
  return {
    ok: true,
    run: {
      id: 'run_morning_1',
      trigger: `today_plans:${scope}:${dateISO}`,
      provider: 'agy',
      status: 'succeeded',
      startedAt: `${dateISO}T06:30:00.000Z`,
      finishedAt: `${dateISO}T06:30:05.000Z`,
      basedOnSeq: 0,
      producedPlanRevision: `workout-${dateISO}-r1`,
      producedCoachRevision: `meal-${dateISO}-r1`,
      errorMessage: null,
      summary: '오늘 계획 생성 완료',
    },
    attempts: 1,
    dateISO,
    scope,
    safetyTriggered: false,
    removedSuggestedWeights: 0,
  };
}

function makeFailedResult(
  dateISO: string,
  scope: TodayPlanScope,
): GenerateTodayPlansResult {
  return {
    ok: false,
    run: {
      id: 'run_morning_fail',
      trigger: `today_plans:${scope}:${dateISO}`,
      provider: 'agy',
      status: 'failed',
      startedAt: `${dateISO}T06:30:00.000Z`,
      finishedAt: `${dateISO}T06:30:05.000Z`,
      basedOnSeq: 0,
      producedPlanRevision: null,
      producedCoachRevision: null,
      errorMessage: 'Temporary CLI failure',
      summary: null,
    },
    attempts: 1,
    dateISO,
    scope,
    safetyTriggered: false,
    removedSuggestedWeights: 0,
    error: 'Temporary CLI failure',
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('MorningAutoScheduler', () => {
  it('runs on schedule at morningTimeHHMM, prevents duplicate runs, and skips before time', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      morningAutoEnabled: true,
      morningTimeHHMM: '06:30',
      morningScope: 'both',
    });

    const calls: Array<{ dateISO?: string; scope?: TodayPlanScope }> = [];
    const queue: MorningSchedulerQueueLike = {
      async enqueueGenerateTodayPlans(params) {
        const normalized =
          typeof params === 'string'
            ? { dateISO: params, scope: 'both' as const }
            : (params ?? {});
        calls.push(normalized);
        return makeSuccessResult(
          normalized.dateISO ?? '2026-12-29',
          normalized.scope ?? 'both',
        );
      },
    };

    let currentTime = new Date(2026, 11, 29, 6, 15, 0); // 06:15 local
    const scheduler = new MorningAutoScheduler({
      db,
      aiQueue: queue,
      now: () => currentTime,
    });

    // 06:15 < 06:30 -> skipped
    const beforeRes = await scheduler.tick();
    expect(beforeRes.action).toBe('before_time');
    expect(calls).toHaveLength(0);

    // 06:30 >= 06:30 -> triggers once
    currentTime = new Date(2026, 11, 29, 6, 30, 0);
    const onTimeRes = await scheduler.tick();
    expect(onTimeRes.action).toBe('generated');
    expect(onTimeRes.dateISO).toBe('2026-12-29');
    expect(onTimeRes.scope).toBe('both');
    expect(calls).toHaveLength(1);
    expect(db.getLastMorningAutoDateISO()).toBe('2026-12-29');

    // Second tick on same day -> already_done, no duplicate call
    currentTime = new Date(2026, 11, 29, 7, 0, 0);
    const dupRes = await scheduler.tick();
    expect(dupRes.action).toBe('already_done');
    expect(calls).toHaveLength(1);
    db.close();
  });

  it('catches up immediately after Mac sleep wake-up later in the morning', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      morningAutoEnabled: true,
      morningTimeHHMM: '06:30',
      morningScope: 'meal',
    });

    const calls: Array<{ dateISO?: string; scope?: TodayPlanScope }> = [];
    const queue: MorningSchedulerQueueLike = {
      async enqueueGenerateTodayPlans(params) {
        const normalized =
          typeof params === 'string'
            ? { dateISO: params, scope: 'meal' as const }
            : (params ?? {});
        calls.push(normalized);
        return makeSuccessResult(
          normalized.dateISO ?? '2026-12-29',
          normalized.scope ?? 'meal',
        );
      },
    };

    // Mac wakes up at 09:45 local time
    const scheduler = new MorningAutoScheduler({
      db,
      aiQueue: queue,
      now: () => new Date(2026, 11, 29, 9, 45, 0),
    });

    const res = await scheduler.tick();
    expect(res.action).toBe('generated');
    expect(res.scope).toBe('meal');
    expect(calls).toEqual([{ dateISO: '2026-12-29', scope: 'meal' }]);
    expect(db.getLastMorningAutoDateISO()).toBe('2026-12-29');
    db.close();
  });

  it('respects morningAutoEnabled=false and skips when today plans already exist', async () => {
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      morningAutoEnabled: false,
      morningTimeHHMM: '06:30',
      morningScope: 'workout',
    });

    const calls: number[] = [];
    const queue: MorningSchedulerQueueLike = {
      async enqueueGenerateTodayPlans() {
        calls.push(1);
        return makeSuccessResult('2026-12-29', 'workout');
      },
    };

    const scheduler = new MorningAutoScheduler({
      db,
      aiQueue: queue,
      now: () => new Date(2026, 11, 29, 8, 0, 0),
    });

    const disabledRes = await scheduler.tick();
    expect(disabledRes.action).toBe('disabled');
    expect(calls).toHaveLength(0);

    // Re-enable, but pre-populate today's workout plan
    db.setAiConfig({ morningAutoEnabled: true });
    db.recordLocalEvent(
      {
        eventId: 'evt_existing_workout_plan',
        entityType: 'daily_workout_plan',
        entityKey: '2026-12-29',
        payload: { dateISO: '2026-12-29', revision: 1 },
        clientUpdatedAt: '2026-12-29T06:00:00.000Z',
      },
      'client-1',
      '2026-12-29T06:00:00.000Z',
    );

    const existsRes = await scheduler.tick();
    expect(existsRes.action).toBe('already_exists');
    expect(calls).toHaveLength(0);
    expect(db.getLastMorningAutoDateISO()).toBe('2026-12-29');
    db.close();
  });

  it('caps failures at 2 retries per day and clears interval on stop()', async () => {
    vi.useFakeTimers();
    const db = new HubDatabase({ dbPath: ':memory:' });
    db.setAiConfig({
      morningAutoEnabled: true,
      morningTimeHHMM: '06:30',
      morningScope: 'both',
    });

    let attempts = 0;
    const queue: MorningSchedulerQueueLike = {
      async enqueueGenerateTodayPlans() {
        attempts += 1;
        return makeFailedResult('2026-12-29', 'both');
      },
    };

    const scheduler = new MorningAutoScheduler({
      db,
      aiQueue: queue,
      intervalMs: 60_000,
      maxRetriesPerDay: 2,
      now: () => new Date(2026, 11, 29, 7, 0, 0),
    });

    const first = await scheduler.tick();
    expect(first.action).toBe('failed');
    const second = await scheduler.tick();
    expect(second.action).toBe('failed');
    const third = await scheduler.tick();
    expect(third.action).toBe('retry_limit_reached');
    expect(attempts).toBe(2);
    expect(db.getLastMorningAutoDateISO()).toBeNull();

    scheduler.start();
    expect(scheduler.isRunning()).toBe(true);
    scheduler.stop();
    expect(scheduler.isRunning()).toBe(false);
    db.close();
  });
});
