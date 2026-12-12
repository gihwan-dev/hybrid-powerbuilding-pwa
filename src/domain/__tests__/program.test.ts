import legacy from './fixtures/legacy-prescriptions.json';
import { buildDemoSeedState } from '../demo-seed';
import { prescribeSession } from '../progression-engine';
import {
  CLASSIC_PROGRAM,
  PROGRAMS,
  PT_PROGRAM,
  findTemplateById,
  getClassicTemplateForDay,
  getProgram,
} from '../program';
import { DAY_ORDER, DEFAULT_USER_PROFILE, ROUTINE_DAYS } from '../routine-model-a';
import type { CycleWeek, PrescribedSession } from '../types';

function project(s: PrescribedSession) {
  return {
    title: s.title,
    subtitle: s.subtitle,
    isDeloadWeek: s.isDeloadWeek,
    exercises: s.exercises.map((e) => ({
      id: e.definition.id,
      activeName: e.activeName,
      usedAlternative: e.usedAlternative,
      weight: e.prescribedWeightKg,
      sets: e.sets,
      reps: [e.repsMin, e.repsMax],
      rir: [e.targetRirMin, e.targetRirMax],
      badge: e.progressionBadge,
      tone: e.progressionTone,
      reason: e.progressionReason,
      last: e.lastSessionSummary,
      deload: e.isDeloadAdjusted,
    })),
  };
}

const seed = buildDemoSeedState('2026-12-12');
const SCENARIOS: {
  name: string;
  logs: typeof seed.weightLogs;
  rm: typeof DEFAULT_USER_PROFILE.baseOneRm;
  alt: Record<string, boolean>;
}[] = [
  { name: 'empty-default', logs: [], rm: DEFAULT_USER_PROFILE.baseOneRm, alt: {} },
  { name: 'seed-default', logs: seed.weightLogs, rm: seed.userProfile.baseOneRm, alt: {} },
  {
    name: 'seed-custom-rm-alt',
    logs: seed.weightLogs,
    rm: { bench: 110, squat: 150, deadlift: 180, ohp: 60 },
    alt: { pendlay_row: true, weighted_dips: true },
  },
];
const CYCLE_WEEKS: CycleWeek[] = [1, 2, 3, 4, 5, 6];

describe('Routines detached from weekdays', () => {
  it('prescribes exactly what the weekday routine prescribed before (snapshot of the old engine)', () => {
    const expected = legacy as Record<string, unknown>;
    let compared = 0;
    for (const sc of SCENARIOS) {
      for (const dayKey of DAY_ORDER) {
        for (const cycleWeek of CYCLE_WEEKS) {
          const key = `${sc.name}/${dayKey}/w${cycleWeek}`;
          const byDay = prescribeSession({
            dayKey,
            cycleWeek,
            weightLogs: sc.logs,
            baseOneRm: sc.rm,
            preferAlternatives: sc.alt,
          });
          expect(project(byDay), key).toEqual(expected[key]);

          const template = getClassicTemplateForDay(dayKey);
          if (template) {
            const byTemplate = prescribeSession({
              dayKey,
              template,
              cycleWeek,
              weightLogs: sc.logs,
              baseOneRm: sc.rm,
              preferAlternatives: sc.alt,
            });
            expect(project(byTemplate), key).toEqual(expected[key]);
          }
          compared += 1;
        }
      }
    }
    expect(compared).toBe(SCENARIOS.length * 7 * 6);
  });

  it('gives the same template the same prescription on any weekday', () => {
    const template = getClassicTemplateForDay('fri')!;
    const onFriday = prescribeSession({
      dayKey: 'fri',
      template,
      cycleWeek: 3,
      weightLogs: seed.weightLogs,
      baseOneRm: seed.userProfile.baseOneRm,
    });
    const onMonday = prescribeSession({
      dayKey: 'mon',
      template,
      cycleWeek: 3,
      weightLogs: seed.weightLogs,
      baseOneRm: seed.userProfile.baseOneRm,
    });
    expect(project(onMonday)).toEqual(project(onFriday));
    expect(onMonday.templateId).toBe('lower_a');
  });

  it('keeps the classic program identical to the weekday routine', () => {
    expect(CLASSIC_PROGRAM.templates.map((t) => t.id)).toEqual([
      'upper_a',
      'lower_a',
      'upper_b',
      'lower_b',
    ]);
    for (const dayKey of DAY_ORDER) {
      const template = getClassicTemplateForDay(dayKey);
      const day = ROUTINE_DAYS[dayKey];
      if (day.type === 'weight') {
        expect(template?.exercises).toBe(day.exercises);
        expect(CLASSIC_PROGRAM.defaultWeek[dayKey]).toBe('lift');
      } else {
        expect(template).toBeUndefined();
      }
    }
  });

  it('builds PT templates from existing exercises so their history carries over', () => {
    const classicIds = new Set(
      CLASSIC_PROGRAM.templates.flatMap((t) => t.exercises.map((e) => e.id)),
    );
    for (const template of PT_PROGRAM.templates) {
      for (const ex of template.exercises) {
        expect(classicIds.has(ex.id)).toBe(true);
        expect(ex.primaryMuscles).not.toContain('back');
      }
    }
    expect(getProgram('unknown').id).toBe(CLASSIC_PROGRAM.id);
    const allIds = PROGRAMS.flatMap((p) => p.templates.map((t) => t.id));
    expect(new Set(allIds).size).toBe(allIds.length);
    expect(findTemplateById('pt_chest_arms')?.title).toBe('가슴 + 팔');
  });
});
