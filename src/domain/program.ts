import { DAY_ORDER, ROUTINE_DAYS, findExerciseById } from './routine-model-a';
import type {
  DayKey,
  ExerciseDefinition,
  SessionTemplate,
  SlotKind,
  TrainingProgram,
  WeekLayout,
} from './types';

export const SLOT_LABELS: Record<SlotKind, string> = {
  lift: '웨이트',
  pt: 'PT',
  hiit: 'HIIT',
  rest: '휴식',
};

export const SLOT_ORDER: readonly SlotKind[] = ['lift', 'pt', 'hiit', 'rest'];

function pickExercises(ids: readonly string[]): ExerciseDefinition[] {
  return ids.map((id) => {
    const found = findExerciseById(id);
    if (!found) {
      throw new Error(`Unknown exercise id in program template: ${id}`);
    }
    return found;
  });
}

const CLASSIC_TEMPLATE_IDS: Partial<Record<DayKey, string>> = {
  tue: 'upper_a',
  fri: 'lower_a',
  sat: 'upper_b',
  sun: 'lower_b',
};

const CLASSIC_LEG_TEMPLATES = new Set(['lower_a', 'lower_b']);

/** The original weekday routine, one template per weight day, unchanged. */
export const CLASSIC_TEMPLATES: SessionTemplate[] = DAY_ORDER.flatMap(
  (dayKey) => {
    const day = ROUTINE_DAYS[dayKey];
    const id = CLASSIC_TEMPLATE_IDS[dayKey];
    if (day.type !== 'weight' || !id) return [];
    return [
      {
        id,
        title: day.title,
        subtitle: day.subtitle,
        legs: CLASSIC_LEG_TEMPLATES.has(id),
        exercises: day.exercises,
      },
    ];
  },
);

export const CLASSIC_PROGRAM: TrainingProgram = {
  id: 'classic_powerbuilding',
  name: '하이브리드 파워빌딩',
  description: '요일 고정 주 4회 웨이트 + F45 2회',
  templates: CLASSIC_TEMPLATES,
  defaultWeek: {
    mon: 'hiit',
    tue: 'lift',
    wed: 'hiit',
    thu: 'rest',
    fri: 'lift',
    sat: 'lift',
    sun: 'lift',
  },
  fixedTemplateByDay: CLASSIC_TEMPLATE_IDS,
};

/**
 * PT covers back and shoulders twice a week, so the lift days rotate three
 * templates without rows, pull-ups or presses overhead. Exercise ids are
 * shared with the classic routine, so progression history carries over.
 */
export const PT_PROGRAM: TrainingProgram = {
  id: 'pt_hybrid',
  name: 'PT 병행 (등, 어깨는 PT)',
  description: 'PT 2회 + HIIT 2회 + 웨이트 3회, 오늘 할 루틴을 추천해요',
  templates: [
    {
      id: 'pt_lower_a',
      title: '하체 A',
      subtitle: '백 스쿼트 탑세트와 후면 사슬',
      legs: true,
      exercises: pickExercises([
        'squat_top',
        'squat_backoff',
        'rdl',
        'bulgarian_split_squat',
        'hanging_leg_raise',
      ]),
    },
    {
      id: 'pt_chest_arms',
      title: '가슴 + 팔',
      subtitle: '벤치 탑세트와 가슴, 팔 볼륨',
      legs: false,
      exercises: pickExercises([
        'bench_top',
        'bench_backoff',
        'incline_db_press',
        'incline_curl_cable_ext',
      ]),
    },
    {
      id: 'pt_lower_b_chest',
      title: '하체 B + 가슴',
      subtitle: '데드리프트 탑세트와 딥스',
      legs: true,
      exercises: pickExercises([
        'deadlift_top',
        'deadlift_backoff',
        'single_leg_rdl',
        'weighted_dips',
        'hanging_leg_raise',
      ]),
    },
  ],
  defaultWeek: {
    mon: 'pt',
    tue: 'lift',
    wed: 'hiit',
    thu: 'pt',
    fri: 'lift',
    sat: 'hiit',
    sun: 'lift',
  },
  ptCoveredMuscles: ['back'],
  ptSessionsPerWeek: 2,
};

export const PROGRAMS: readonly TrainingProgram[] = [PT_PROGRAM, CLASSIC_PROGRAM];

export const DEFAULT_PROGRAM_ID = CLASSIC_PROGRAM.id;

export function getProgram(programId: string | undefined): TrainingProgram {
  return PROGRAMS.find((p) => p.id === programId) ?? CLASSIC_PROGRAM;
}

export function getTemplate(
  program: TrainingProgram,
  templateId: string | undefined,
): SessionTemplate | undefined {
  if (!templateId) return undefined;
  return program.templates.find((t) => t.id === templateId);
}

/** Template ids are unique across programs, so a log or session can name one alone. */
export function findTemplateById(
  templateId: string | undefined,
): SessionTemplate | undefined {
  if (!templateId) return undefined;
  for (const program of PROGRAMS) {
    const found = getTemplate(program, templateId);
    if (found) return found;
  }
  return undefined;
}

/** The classic template a weekday maps to, or undefined on F45 and rest days. */
export function getClassicTemplateForDay(
  dayKey: DayKey,
): SessionTemplate | undefined {
  return getTemplate(CLASSIC_PROGRAM, CLASSIC_TEMPLATE_IDS[dayKey]);
}

export function cloneWeekLayout(layout: WeekLayout): WeekLayout {
  return { ...layout };
}
