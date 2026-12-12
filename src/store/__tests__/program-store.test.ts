import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorkoutStore } from '../workout-store';

export function createMemoryStorage(initial?: Record<string, string>): Storage {
  const map = new Map<string, string>(initial ? Object.entries(initial) : []);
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

describe('workout sessions chosen by template', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Saturday 2026-12-12
    vi.setSystemTime(new Date(2026, 11, 12, 10, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs any template on any weekday and records which template it was', () => {
    const store = createWorkoutStore(createMemoryStorage());
    store.getState().resetToLiveCleanState();

    // Monday is an F45 day in the old weekday routine, but a template still runs
    store.getState().startWorkout('mon', {
      templateId: 'pt_chest_arms',
      dateISO: '2026-12-07',
    });
    const session = store.getState().activeSession;
    expect(session?.templateId).toBe('pt_chest_arms');
    expect(session?.title).toBe('가슴 + 팔');
    expect(session?.exercises.map((e) => e.exerciseId)).toEqual([
      'bench_top',
      'bench_backoff',
      'incline_db_press',
      'incline_curl_cable_ext',
    ]);

    // Swapping to an alternative re-prescribes inside the same template
    store.getState().swapExerciseAlternative(2);
    expect(store.getState().activeSession?.exercises[2]?.usedAlternative).toBe(true);
    expect(store.getState().activeSession?.exercises).toHaveLength(4);

    store.getState().tapCompleteCurrentSet();
    store.getState().confirmCurrentSetRir(2);
    store.getState().finishWorkout();

    const log = store.getState().weightLogs.at(-1);
    expect(log?.templateId).toBe('pt_chest_arms');
    expect(log?.dayKey).toBe('mon');
    expect(log?.dateISO).toBe('2026-12-07');
  });

  it('still starts the weekday routine when no template is given', () => {
    const store = createWorkoutStore(createMemoryStorage());
    store.getState().resetToLiveCleanState();
    store.getState().startWorkout('tue');
    const session = store.getState().activeSession;
    expect(session?.title).toBe('상체 A');
    expect(session?.templateId).toBe('upper_a');
  });
});
