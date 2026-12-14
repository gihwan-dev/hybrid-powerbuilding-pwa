import { describe, expect, it } from 'vitest';
import {
  HIIT_MOVES,
  buildHiitPlan,
  findHiitProtections,
  findRecentHiitMoves,
  type HiitBuildInput,
} from '../hiit-builder';
import { PT_PROGRAM } from '../program';
import type { F45SessionLog, WeightSessionLog } from '../types';

const byName = new Map(HIIT_MOVES.map((m) => [m.name, m]));

function movesOf(input: HiitBuildInput) {
  const plan = buildHiitPlan(input);
  return plan.moveNames.map((name) => {
    const move = byName.get(name);
    if (!move) throw new Error(`unknown move ${name}`);
    return move;
  });
}

const baseInput: HiitBuildInput = {
  format: 'emom',
  minutes: 30,
  equipment: ['dumbbell', 'barbell', 'bodyweight'],
  seed: '2026-12-09#0',
};

describe('buildHiitPlan', () => {
  it('builds each format with the right size and time', () => {
    const emom = buildHiitPlan({ ...baseInput, minutes: 20 });
    expect(emom.moveNames).toHaveLength(4);
    expect(emom.totalMinutes).toBe(20);
    expect(emom.blocks[0]?.detail).toContain('5바퀴');

    const amrap = buildHiitPlan({ ...baseInput, format: 'amrap', minutes: 30 });
    expect(amrap.blocks).toHaveLength(3);
    expect(amrap.blocks.every((b) => b.moves.length === 3)).toBe(true);
    expect(amrap.totalMinutes).toBe(28);

    const tabata = buildHiitPlan({ ...baseInput, format: 'tabata', minutes: 20 });
    expect(tabata.blocks).toHaveLength(4);
    expect(tabata.totalMinutes).toBe(19);

    const interval = buildHiitPlan({ ...baseInput, format: 'interval', minutes: 20 });
    expect(interval.moveNames).toHaveLength(6);
    expect(interval.blocks[0]?.title).toBe('인터벌 3라운드');
    expect(interval.totalMinutes).toBe(20);
  });

  it('never repeats a move and mixes the body', () => {
    for (let i = 0; i < 20; i += 1) {
      const moves = movesOf({ ...baseInput, seed: `seed-${i}` });
      expect(new Set(moves.map((m) => m.id)).size).toBe(moves.length);
      expect(new Set(moves.map((m) => m.pattern)).size).toBeGreaterThanOrEqual(4);
    }
  });

  it('uses only the equipment I picked', () => {
    for (let i = 0; i < 20; i += 1) {
      const moves = movesOf({
        ...baseInput,
        format: 'amrap',
        minutes: 40,
        equipment: ['bodyweight'],
        seed: `bw-${i}`,
      });
      expect(moves).toHaveLength(12);
      expect(moves.every((m) => m.equipment === 'bodyweight')).toBe(true);
    }
  });

  it('is the same for the same seed and changes with a new one', () => {
    const a = buildHiitPlan(baseInput);
    const b = buildHiitPlan(baseInput);
    expect(a).toEqual(b);
    const others = Array.from({ length: 5 }, (_, i) =>
      buildHiitPlan({ ...baseInput, seed: `other-${i}` }).moveNames.join(),
    );
    expect(others.some((names) => names !== a.moveNames.join())).toBe(true);
  });

  it('leaves out heavy leg work when legs are protected', () => {
    for (let i = 0; i < 30; i += 1) {
      const plan = buildHiitPlan({
        ...baseInput,
        seed: `legs-${i}`,
        protections: [{ region: 'legs', because: '내일 하체 A 루틴이라서' }],
      });
      const moves = plan.moveNames.map((n) => byName.get(n));
      expect(moves.every((m) => m?.stress.legs !== 2)).toBe(true);
      expect(plan.lowerBodyImpact).not.toBe('high');
      expect(plan.reasons).toContain('내일 하체 A 루틴이라서 하체 부담을 줄였어요');
    }
  });

  it('keeps sprint formats away from heavy technical barbell lifts', () => {
    for (let i = 0; i < 20; i += 1) {
      const moves = movesOf({
        ...baseInput,
        format: 'tabata',
        minutes: 40,
        equipment: ['barbell', 'bodyweight'],
        seed: `sprint-${i}`,
      });
      expect(moves.some((m) => m.notForSprints)).toBe(false);
    }
  });

  it('prefers moves the last HIIT did not use', () => {
    const first = buildHiitPlan(baseInput);
    const next = buildHiitPlan({
      ...baseInput,
      seed: '2026-12-12#0',
      recentMoveNames: first.moveNames,
    });
    expect(next.moveNames.some((n) => first.moveNames.includes(n))).toBe(false);
    expect(next.reasons).toContain('지난 HIIT와 다른 종목으로 골랐어요');
  });
});

describe('findHiitProtections', () => {
  const layoutState = { customDefaultWeeks: {}, weekLayoutOverrides: {} };

  it('protects legs after a logged leg day and the PT parts planned tomorrow', () => {
    // PT program: Tue lift, Wed HIIT, Thu PT.
    const legDay: WeightSessionLog = {
      id: 'w1',
      dateISO: '2026-12-08',
      dayKey: 'tue',
      cycleWeek: 1,
      templateId: 'pt_lower_a',
      exercises: [],
    } as unknown as WeightSessionLog;
    const protections = findHiitProtections({
      program: PT_PROGRAM,
      dateISO: '2026-12-09',
      ...layoutState,
      liftChoices: {},
      weightLogs: [legDay],
      f45Logs: [],
      ptLogs: [],
    });
    expect(protections).toEqual(
      expect.arrayContaining([
        { region: 'legs', because: '어제 하체 A 루틴을 해서' },
        { region: 'pull', because: '내일 PT라서' },
        { region: 'overhead', because: '내일 PT라서' },
      ]),
    );
  });

  it('protects what tomorrow\'s lift will load', () => {
    // Saturday HIIT, Sunday lift; chosen chest day.
    const protections = findHiitProtections({
      program: PT_PROGRAM,
      dateISO: '2026-12-12',
      ...layoutState,
      liftChoices: { '2026-12-13': 'pt_chest_arms' },
      weightLogs: [],
      f45Logs: [],
      ptLogs: [],
    });
    expect(protections).toEqual([
      { region: 'push', because: '내일 가슴 + 팔 루틴이라서' },
    ]);
  });
});

describe('findRecentHiitMoves', () => {
  it('reads the latest earlier HIIT that kept its moves', () => {
    const logs: F45SessionLog[] = [
      { id: 'a', dateISO: '2026-12-02', dayKey: 'wed', classTitle: 'x', rpe: 7, lowerBodyImpact: 'low', moves: ['버피'] },
      { id: 'b', dateISO: '2026-12-05', dayKey: 'sat', classTitle: 'x', rpe: 7, lowerBodyImpact: 'low', moves: ['푸시업'] },
      { id: 'c', dateISO: '2026-12-06', dayKey: 'sun', classTitle: 'x', rpe: 7, lowerBodyImpact: 'low' },
      { id: 'd', dateISO: '2026-12-09', dayKey: 'wed', classTitle: 'x', rpe: 7, lowerBodyImpact: 'low', moves: ['브이업'] },
    ];
    expect(findRecentHiitMoves(logs, '2026-12-09')).toEqual(['푸시업']);
  });
});

describe('reshuffling', () => {
  it('swaps out the moves of the plan it replaces', () => {
    const first = buildHiitPlan(baseInput);
    const next = buildHiitPlan({
      ...baseInput,
      seed: '2026-12-09#1',
      avoidMoveNames: first.moveNames,
    });
    expect(next.moveNames.some((n) => first.moveNames.includes(n))).toBe(false);
    expect(next.reasons).not.toContain('지난 HIIT와 다른 종목으로 골랐어요');
  });
});
