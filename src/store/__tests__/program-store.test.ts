import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CORRUPTED_BACKUP_KEY,
  STORAGE_KEY,
  createWorkoutStore,
} from '../workout-store';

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

describe('program, week layout and PT state', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 12, 10, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('loads data saved before programs existed and keeps every log', () => {
    const seeded = createWorkoutStore(createMemoryStorage());
    const full = JSON.parse(seeded.getState().exportBackupJson()) as Record<
      string,
      unknown
    >;
    for (const key of [
      'programId',
      'customDefaultWeeks',
      'weekLayoutOverrides',
      'liftChoices',
      'ptLogs',
      'dietLogs',
    ]) {
      delete full[key];
    }
    const oldRaw = JSON.stringify(full);
    const storage = createMemoryStorage({ [STORAGE_KEY]: oldRaw });

    const store = createWorkoutStore(storage);
    const state = store.getState();
    expect(state.isDemoMode).toBe(true);
    expect(state.weightLogs).toEqual(full.weightLogs);
    expect(state.f45Logs).toEqual(full.f45Logs);
    expect(state.programId).toBe('classic_powerbuilding');
    expect(state.ptLogs).toEqual([]);
    expect(state.dietLogs).toEqual([]);
    expect(state.weekLayoutOverrides).toEqual({});
    expect(storage.getItem(CORRUPTED_BACKUP_KEY)).toBeNull();

    // The same old shape is accepted as a backup file too.
    const other = createWorkoutStore(createMemoryStorage());
    expect(other.getState().importBackupJson(oldRaw)).toEqual({ ok: true });
    expect(other.getState().programId).toBe('classic_powerbuilding');
  });

  it('changes one week, saves it as the default and resets a week', () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().setProgram('pt_hybrid');
    store.getState().setWeekSlot('2026-12-07', 'mon', 'lift');
    store.getState().setWeekSlot('2026-12-07', 'tue', 'pt');
    expect(store.getState().weekLayoutOverrides['2026-12-07']).toEqual({
      mon: 'lift',
      tue: 'pt',
      wed: 'hiit',
      thu: 'pt',
      fri: 'lift',
      sat: 'hiit',
      sun: 'lift',
    });

    store.getState().saveWeekAsDefault('2026-12-07');
    expect(store.getState().weekLayoutOverrides).toEqual({});
    expect(store.getState().customDefaultWeeks.pt_hybrid?.mon).toBe('lift');

    store.getState().setWeekSlot('2026-12-14', 'sun', 'rest');
    expect(store.getState().weekLayoutOverrides['2026-12-14']?.mon).toBe('lift');
    store.getState().resetWeekLayout('2026-12-14');
    expect(store.getState().weekLayoutOverrides).toEqual({});

    const persisted = JSON.parse(storage.getItem(STORAGE_KEY) ?? '{}') as {
      programId?: string;
      customDefaultWeeks?: Record<string, unknown>;
    };
    expect(persisted.programId).toBe('pt_hybrid');
    expect(persisted.customDefaultWeeks?.pt_hybrid).toBeDefined();
  });

  it('switching programs drops picks and this-week changes made for the old one', () => {
    const store = createWorkoutStore(createMemoryStorage());
    store.getState().setProgram('pt_hybrid');
    store.getState().chooseLiftTemplate('2026-12-12', 'pt_chest_arms');
    store.getState().chooseLiftTemplate('2026-12-13', 'upper_a');
    expect(store.getState().liftChoices).toEqual({ '2026-12-12': 'pt_chest_arms' });
    store.getState().setWeekSlot('2026-12-07', 'sat', 'lift');

    store.getState().setProgram('classic_powerbuilding');
    expect(store.getState().liftChoices).toEqual({});
    expect(store.getState().weekLayoutOverrides).toEqual({});

    store.getState().setProgram('pt_hybrid');
    store.getState().chooseLiftTemplate('2026-12-12', 'pt_lower_a');
    store.getState().chooseLiftTemplate('2026-12-12', null);
    expect(store.getState().liftChoices).toEqual({});
  });

  it('logs PT with the parts done, back and shoulders when none are picked', () => {
    const store = createWorkoutStore(createMemoryStorage());
    store.getState().logPtSession({ dateISO: '2026-12-07', parts: [] });
    expect(store.getState().ptLogs[0]).toMatchObject({
      dateISO: '2026-12-07',
      dayKey: 'mon',
      parts: ['back', 'shoulders'],
    });

    store.getState().logPtSession({
      dateISO: '2026-12-07',
      parts: ['chest', 'arms', 'chest'],
      note: '  가볍게  ',
    });
    expect(store.getState().ptLogs).toHaveLength(1);
    expect(store.getState().ptLogs[0]).toMatchObject({
      parts: ['chest', 'arms'],
      note: '가볍게',
    });

    store.getState().removePtSession('2026-12-07');
    expect(store.getState().ptLogs).toEqual([]);
  });

  it('keeps the chosen program when demo data is cleared', () => {
    const store = createWorkoutStore(createMemoryStorage());
    store.getState().setProgram('pt_hybrid');
    store.getState().resetToLiveCleanState();
    expect(store.getState().programId).toBe('pt_hybrid');
    expect(store.getState().weightLogs).toEqual([]);
  });
});

describe('diet log', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 12, 10, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('marks meals eaten and swaps foods, saving only what changed', () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().toggleMealDone('2026-12-12', 'm1');
    store.getState().swapMealFood('2026-12-12', 'm4', 'carb', 'rice_150');
    store.getState().swapMealFood('2026-12-12', 'm4', 'protein', 'chicken_100');
    expect(store.getState().dietLogs).toEqual([
      {
        dateISO: '2026-12-12',
        planId: 'trainer_2026_12',
        meals: {
          m1: { done: true, picks: {} },
          m4: { done: false, picks: { carb: 'rice_150', protein: 'chicken_100' } },
        },
      },
    ]);

    // Back to the default food clears the swap; a food from another group is ignored.
    store.getState().swapMealFood('2026-12-12', 'm4', 'carb', 'sweet_potato_150');
    store.getState().swapMealFood('2026-12-12', 'm4', 'protein', 'rice_150');
    store.getState().swapMealFood('2026-12-12', 'm9', 'carb', 'rice_150');
    store.getState().toggleMealDone('2026-12-12', 'm1');
    expect(store.getState().dietLogs[0]?.meals).toEqual({
      m1: { done: false, picks: {} },
      m4: { done: false, picks: { protein: 'chicken_100' } },
    });

    const persisted = JSON.parse(storage.getItem(STORAGE_KEY) ?? '{}') as {
      dietLogs?: unknown[];
    };
    expect(persisted.dietLogs).toHaveLength(1);
  });

  it('replaces a meal with a custom one and goes back to the plan', () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().swapMealFood('2026-12-12', 'm3', 'protein', 'protein_shake');

    const invalid = store.getState().setCustomMeal('2026-12-12', 'm3', {
      name: '',
      kcal: '-5',
      carbG: '10',
      proteinG: '10',
      fatG: '10',
    });
    expect(invalid.ok).toBe(false);
    expect(store.getState().dietLogs[0]?.meals.m3?.custom).toBeUndefined();

    const input = { name: '돈까스', kcal: '900', carbG: '90', proteinG: '35', fatG: '40' };
    expect(store.getState().setCustomMeal('2026-12-12', 'm3', input).ok).toBe(true);
    // An unknown meal is ignored.
    store.getState().setCustomMeal('2026-12-12', 'm9', input);
    expect(store.getState().dietLogs[0]?.meals).toEqual({
      m3: {
        done: false,
        picks: { protein: 'protein_shake' },
        custom: { name: '돈까스', kcal: 900, carbG: 90, proteinG: 35, fatG: 40 },
      },
    });

    // It survives a reload from storage.
    const reloaded = createWorkoutStore(storage);
    expect(reloaded.getState().dietLogs[0]?.meals.m3?.custom?.name).toBe('돈까스');

    store.getState().clearCustomMeal('2026-12-12', 'm3');
    expect(store.getState().dietLogs[0]?.meals.m3).toEqual({
      done: false,
      picks: { protein: 'protein_shake' },
    });
  });

  it('loads saved diet logs from before custom meals existed', () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().toggleMealDone('2026-12-12', 'm1');
    const raw = JSON.parse(storage.getItem(STORAGE_KEY) ?? '{}') as {
      dietLogs: { meals: Record<string, unknown> }[];
    };
    expect(raw.dietLogs[0]?.meals.m1).toEqual({ done: true, picks: {} });
    const reloaded = createWorkoutStore(storage);
    expect(reloaded.getState().dietLogs[0]?.meals.m1).toEqual({ done: true, picks: {} });
  });

  it('migrates saved state lacking dietCycle and persists start date and week overrides', () => {
    const storage = createMemoryStorage();
    const seeded = createWorkoutStore(storage);
    seeded.getState().toggleMealDone('2026-12-12', 'm1');

    const snapshot = JSON.parse(storage.getItem(STORAGE_KEY) ?? '{}') as Record<
      string,
      unknown
    >;
    delete snapshot.dietCycle;
    storage.setItem(STORAGE_KEY, JSON.stringify(snapshot));

    const migrated = createWorkoutStore(storage);
    expect(migrated.getState().dietCycle).toEqual({
      startDateISO: '2026-12-28',
      weekOverride: null,
    });
    expect(migrated.getState().dietLogs[0]?.planId).toBe('trainer_2026_12');
    expect(storage.getItem(CORRUPTED_BACKUP_KEY)).toBeNull();

    // Advance to Week 1 Wednesday (2026-12-30) and toggle a meal, then switch to Week 2.
    vi.setSystemTime(new Date(2026, 11, 30, 10, 0, 0));
    migrated.getState().toggleMealDone('2026-12-30', 'm1');
    migrated.getState().swapMealFood('2026-12-30', 'm2', 'fat', 'olive_oil_15');
    expect(
      migrated.getState().dietLogs.find((l) => l.dateISO === '2026-12-30')?.planId,
    ).toBe('carb_cycle_high_6');

    migrated.getState().setDietCycleWeekOverride(2);
    const todayLog = migrated
      .getState()
      .dietLogs.find((l) => l.dateISO === '2026-12-30');
    expect(todayLog?.planId).toBe('carb_cycle_med_2_small');
    expect(todayLog?.meals.m1?.done).toBe(true);
    expect(todayLog?.meals.m2?.picks).toEqual({ fat: 'olive_oil_15' });
    // Past log keeps its original planId.
    expect(
      migrated.getState().dietLogs.find((l) => l.dateISO === '2026-12-12')?.planId,
    ).toBe('trainer_2026_12');

    // Setting a new start date resets weekOverride back to automatic tracking.
    migrated.getState().setDietCycleStartDate('2027-01-04');
    expect(migrated.getState().dietCycle).toEqual({
      startDateISO: '2027-01-04',
      weekOverride: null,
    });
    // Invalid start date is ignored.
    migrated.getState().setDietCycleStartDate('2027-02-30');
    expect(migrated.getState().dietCycle.startDateISO).toBe('2027-01-04');

    const reloaded = createWorkoutStore(storage);
    expect(reloaded.getState().dietCycle).toEqual({
      startDateISO: '2027-01-04',
      weekOverride: null,
    });
  });
});
