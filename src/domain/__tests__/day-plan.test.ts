import {
  countPtSessionsInWeek,
  recommendLiftTemplate,
  resolveDayPlan,
  resolveLogTemplateId,
  resolveWeekLayout,
} from '../day-plan';
import { CLASSIC_PROGRAM, PT_PROGRAM } from '../program';
import type {
  F45SessionLog,
  LowerBodyImpact,
  WeightSessionLog,
} from '../types';

function liftLog(
  dateISO: string,
  templateId: string | undefined,
  firstExerciseId: string,
): WeightSessionLog {
  return {
    id: `w_${dateISO}`,
    dateISO,
    dayKey: 'mon',
    ...(templateId ? { templateId } : {}),
    cycleWeek: 1,
    title: 'x',
    exercises: [
      {
        exerciseId: firstExerciseId,
        exerciseName: firstExerciseId,
        role: 'top',
        usedAlternative: false,
        sets: [{ setNumber: 1, weightKg: 100, actualReps: 5, rir: 2, completed: true }],
      },
    ],
  };
}

function hiitLog(dateISO: string, impact: LowerBodyImpact): F45SessionLog {
  return {
    id: `h_${dateISO}`,
    dateISO,
    dayKey: 'mon',
    classTitle: 'HIIT',
    rpe: 8,
    lowerBodyImpact: impact,
  };
}

const EMPTY_LAYOUT_STATE = { customDefaultWeeks: {}, weekLayoutOverrides: {} };

// Week of Monday 2026-12-07. PT default: mon pt, tue lift, wed hiit,
// thu pt, fri lift, sat hiit, sun lift.
const PT_WEEK = PT_PROGRAM.defaultWeek;

describe('lift recommendation for the PT program', () => {
  it('puts a leg day before tomorrow\'s HIIT when nothing is done yet', () => {
    const rec = recommendLiftTemplate({
      program: PT_PROGRAM,
      dateISO: '2026-12-08',
      weekLayout: PT_WEEK,
      weightLogs: [],
      f45Logs: [],
    });
    expect(rec?.templateId).toBe('pt_lower_a');
    expect(rec?.reasons).toEqual([
      '이번 주 아직 안 했어요',
      '하체는 HIIT 전날이 나아요',
    ]);
    expect(rec?.warning).toBeUndefined();
  });

  it('skips legs the day after a hard HIIT and picks what is left this week', () => {
    const rec = recommendLiftTemplate({
      program: PT_PROGRAM,
      dateISO: '2026-12-13',
      weekLayout: PT_WEEK,
      weightLogs: [
        liftLog('2026-12-08', 'pt_lower_a', 'squat_top'),
        liftLog('2026-12-11', 'pt_lower_b_chest', 'deadlift_top'),
      ],
      f45Logs: [hiitLog('2026-12-12', 'high')],
    });
    expect(rec?.templateId).toBe('pt_chest_arms');
    expect(rec?.doneTemplateIds).toEqual(['pt_lower_a', 'pt_lower_b_chest']);
    expect(rec?.reasons).toContain('어제 HIIT로 하체가 지쳤어요, 하체는 쉬어요');
  });

  it('still picks the only template left when it is legs, with a warning', () => {
    const rec = recommendLiftTemplate({
      program: PT_PROGRAM,
      dateISO: '2026-12-13',
      weekLayout: PT_WEEK,
      weightLogs: [
        liftLog('2026-12-08', 'pt_lower_a', 'squat_top'),
        liftLog('2026-12-11', 'pt_chest_arms', 'bench_top'),
      ],
      f45Logs: [hiitLog('2026-12-12', 'medium')],
    });
    expect(rec?.templateId).toBe('pt_lower_b_chest');
    expect(rec?.warning).toContain('하체 루틴만 남아서');
  });

  it('ignores an easy HIIT the day before', () => {
    const rec = recommendLiftTemplate({
      program: PT_PROGRAM,
      dateISO: '2026-12-13',
      weekLayout: PT_WEEK,
      weightLogs: [
        liftLog('2026-12-08', 'pt_lower_a', 'squat_top'),
        liftLog('2026-12-11', 'pt_chest_arms', 'bench_top'),
      ],
      f45Logs: [hiitLog('2026-12-12', 'low')],
    });
    expect(rec?.templateId).toBe('pt_lower_b_chest');
    expect(rec?.warning).toBeUndefined();
  });

  it('starts the rotation again once all three are done this week', () => {
    const rec = recommendLiftTemplate({
      program: PT_PROGRAM,
      dateISO: '2026-12-13',
      weekLayout: PT_WEEK,
      weightLogs: [
        liftLog('2026-12-08', 'pt_lower_a', 'squat_top'),
        liftLog('2026-12-09', 'pt_chest_arms', 'bench_top'),
        liftLog('2026-12-11', 'pt_lower_b_chest', 'deadlift_top'),
      ],
      f45Logs: [],
    });
    expect(rec?.templateId).toBe('pt_lower_a');
    expect(rec?.reasons[0]).toBe('이번 주 3개 루틴을 다 했어요');
  });

  it('does not count last week or today towards this week', () => {
    const rec = recommendLiftTemplate({
      program: PT_PROGRAM,
      dateISO: '2026-12-08',
      weekLayout: { ...PT_WEEK, wed: 'rest' },
      weightLogs: [
        liftLog('2026-12-06', 'pt_lower_a', 'squat_top'),
        liftLog('2026-12-08', 'pt_lower_a', 'squat_top'),
      ],
      f45Logs: [],
    });
    expect(rec?.doneTemplateIds).toEqual([]);
    expect(rec?.templateId).toBe('pt_lower_a');
  });

  it('recognises older logs without a template id by their first exercise', () => {
    expect(resolveLogTemplateId(liftLog('2026-12-01', undefined, 'bench_top'), PT_PROGRAM)).toBe('pt_chest_arms');
    expect(resolveLogTemplateId(liftLog('2026-12-01', undefined, 'squat_top'), PT_PROGRAM)).toBe('pt_lower_a');
    expect(resolveLogTemplateId(liftLog('2026-12-01', undefined, 'speed_bench'), PT_PROGRAM)).toBeUndefined();
    expect(resolveLogTemplateId(liftLog('2026-12-01', 'upper_a', 'bench_top'), CLASSIC_PROGRAM)).toBe('upper_a');
  });
});

describe('day plan', () => {
  it('keeps the classic weekday routine on the classic program', () => {
    const base = {
      program: CLASSIC_PROGRAM,
      ...EMPTY_LAYOUT_STATE,
      liftChoices: {},
      weightLogs: [],
      f45Logs: [],
    };
    expect(resolveDayPlan({ ...base, dateISO: '2026-12-07' }).slot).toBe('hiit');
    const tue = resolveDayPlan({ ...base, dateISO: '2026-12-08' });
    expect(tue.slot).toBe('lift');
    expect(tue.template?.id).toBe('upper_a');
    expect(tue.templateSource).toBe('fixed');
    expect(resolveDayPlan({ ...base, dateISO: '2026-12-10' }).slot).toBe('rest');
    expect(resolveDayPlan({ ...base, dateISO: '2026-12-13' }).template?.id).toBe('lower_b');
  });

  it('lets a picked template win over the recommendation and keeps the reasons', () => {
    const plan = resolveDayPlan({
      program: PT_PROGRAM,
      ...EMPTY_LAYOUT_STATE,
      dateISO: '2026-12-08',
      liftChoices: { '2026-12-08': 'pt_chest_arms' },
      weightLogs: [],
      f45Logs: [],
    });
    expect(plan.template?.id).toBe('pt_chest_arms');
    expect(plan.templateSource).toBe('chosen');
    expect(plan.recommendation?.templateId).toBe('pt_lower_a');
  });

  it('uses this week\'s changes, then the saved default, then the program default', () => {
    const custom = { ...PT_WEEK, mon: 'lift' as const, tue: 'pt' as const };
    const thisWeek = { ...PT_WEEK, mon: 'rest' as const };
    expect(resolveWeekLayout(PT_PROGRAM, '2026-12-07', EMPTY_LAYOUT_STATE).mon).toBe('pt');
    expect(
      resolveWeekLayout(PT_PROGRAM, '2026-12-14', {
        customDefaultWeeks: { pt_hybrid: custom },
        weekLayoutOverrides: { '2026-12-07': thisWeek },
      }).mon,
    ).toBe('lift');
    expect(
      resolveWeekLayout(PT_PROGRAM, '2026-12-07', {
        customDefaultWeeks: { pt_hybrid: custom },
        weekLayoutOverrides: { '2026-12-07': thisWeek },
      }).mon,
    ).toBe('rest');

    const plan = resolveDayPlan({
      program: PT_PROGRAM,
      customDefaultWeeks: { pt_hybrid: custom },
      weekLayoutOverrides: {},
      dateISO: '2026-12-14',
      liftChoices: {},
      weightLogs: [],
      f45Logs: [],
    });
    expect(plan.slot).toBe('lift');
    expect(plan.templateSource).toBe('recommended');
  });

  it('counts PT sessions inside the week only', () => {
    const logs = ['2026-12-06', '2026-12-07', '2026-12-10', '2026-12-14'].map(
      (dateISO) => ({ id: dateISO, dateISO, dayKey: 'mon' as const, parts: [] }),
    );
    expect(countPtSessionsInWeek(logs, '2026-12-07')).toBe(2);
  });
});

describe('week preview with PT and HIIT', () => {
  // The user's week: PT Mon and Tue, HIIT Wed and Sat, weights Thu, Fri, Sun.
  const USER_WEEK = {
    mon: 'pt',
    tue: 'pt',
    wed: 'hiit',
    thu: 'lift',
    fri: 'lift',
    sat: 'hiit',
    sun: 'lift',
  } as const;
  const base = {
    program: PT_PROGRAM,
    customDefaultWeeks: { pt_hybrid: { ...USER_WEEK } },
    weekLayoutOverrides: {},
    liftChoices: {},
    weightLogs: [] as WeightSessionLog[],
    f45Logs: [] as F45SessionLog[],
    todayISO: '2026-12-14',
  };

  it('spreads the three lift days over different templates instead of legs three times', () => {
    const ids = ['2026-12-17', '2026-12-18', '2026-12-20'].map(
      (dateISO) => resolveDayPlan({ ...base, dateISO }).template?.id,
    );
    expect(new Set(ids).size).toBe(3);
    expect(ids).toContain('pt_chest_arms');
    // Thu follows Wed HIIT, Fri comes before Sat HIIT.
    expect(ids).toEqual(['pt_chest_arms', 'pt_lower_a', 'pt_lower_b_chest']);
  });

  it('uses what was actually logged and plans the rest of the week around it', () => {
    const plan = (dateISO: string) =>
      resolveDayPlan({
        ...base,
        todayISO: '2026-12-17',
        dateISO,
        weightLogs: [liftLog('2026-12-17', 'pt_lower_a', 'squat_top')],
        f45Logs: [hiitLog('2026-12-16', 'low')],
      }).template?.id;
    expect(plan('2026-12-17')).toBe('pt_lower_a');
    expect(plan('2026-12-18')).toBe('pt_chest_arms');
    expect(plan('2026-12-20')).toBe('pt_lower_b_chest');
  });

  it('counts a template picked for an earlier day as planned', () => {
    const plan = resolveDayPlan({
      ...base,
      dateISO: '2026-12-18',
      liftChoices: { '2026-12-17': 'pt_lower_a' },
    });
    expect(plan.template?.id).not.toBe('pt_lower_a');
  });

  it('does not count a missed day in the past as done', () => {
    const plan = resolveDayPlan({ ...base, todayISO: '2026-12-20', dateISO: '2026-12-20' });
    expect(plan.recommendation?.doneTemplateIds).toEqual([]);
  });

  it('rests legs the day after PT worked legs', () => {
    const rec = recommendLiftTemplate({
      program: PT_PROGRAM,
      dateISO: '2026-12-16',
      weekLayout: { ...USER_WEEK, wed: 'lift' },
      weightLogs: [],
      f45Logs: [],
      ptLogs: [{ id: 'p', dateISO: '2026-12-15', dayKey: 'tue', parts: ['legs'] }],
    });
    expect(rec?.templateId).toBe('pt_chest_arms');
    expect(rec?.reasons).toContain('어제 PT에서 하체를 했어요, 하체는 쉬어요');
  });
});

describe('preview reasons', () => {
  it('says the HIIT is still ahead when it is only planned', () => {
    const plan = resolveDayPlan({
      program: PT_PROGRAM,
      customDefaultWeeks: {
        pt_hybrid: { mon: 'pt', tue: 'pt', wed: 'hiit', thu: 'lift', fri: 'lift', sat: 'hiit', sun: 'lift' },
      },
      weekLayoutOverrides: {},
      liftChoices: {},
      weightLogs: [],
      f45Logs: [],
      todayISO: '2026-12-14',
      dateISO: '2026-12-17',
    });
    expect(plan.recommendation?.reasons).toContain('전날 HIIT가 있어요, 하체는 쉬어요');
  });
});
