import { addIsoDays, getDayKeyFromIsoDate, getMondayIsoDate } from './fatigue-engine';
import { CLASSIC_PROGRAM, getTemplate } from './program';
import { DAY_ORDER } from './routine-model-a';
import type {
  DayKey,
  F45SessionLog,
  PtBodyPart,
  PtSessionLog,
  SessionTemplate,
  SlotKind,
  TrainingProgram,
  WeekLayout,
  WeightSessionLog,
} from './types';

export const PT_BODY_PART_LABELS: Record<PtBodyPart, string> = {
  back: '등',
  shoulders: '어깨',
  chest: '가슴',
  arms: '팔',
  legs: '하체',
  core: '코어',
};

export const PT_BODY_PART_ORDER: readonly PtBodyPart[] = [
  'back',
  'shoulders',
  'chest',
  'arms',
  'legs',
  'core',
];

/** What the trainer is expected to cover when nothing else is picked. */
export const DEFAULT_PT_PARTS: readonly PtBodyPart[] = ['back', 'shoulders'];

export interface WeekLayoutState {
  /** Per-program default week the user saved, replacing the program's own. */
  customDefaultWeeks: Record<string, WeekLayout>;
  /** Changes for one week only, keyed by that week's Monday. */
  weekLayoutOverrides: Record<string, WeekLayout>;
}

export function getDefaultWeekFor(
  program: TrainingProgram,
  state: Pick<WeekLayoutState, 'customDefaultWeeks'>,
): WeekLayout {
  return { ...(state.customDefaultWeeks[program.id] ?? program.defaultWeek) };
}

export function resolveWeekLayout(
  program: TrainingProgram,
  mondayISO: string,
  state: WeekLayoutState,
): WeekLayout {
  return {
    ...(state.weekLayoutOverrides[mondayISO] ??
      getDefaultWeekFor(program, state)),
  };
}

/**
 * Which template a lift log was. New logs name it; older logs are matched
 * by their first exercise, which is a top set unique to each template.
 */
export function resolveLogTemplateId(
  log: WeightSessionLog,
  program: TrainingProgram,
): string | undefined {
  if (log.templateId) {
    const own = getTemplate(program, log.templateId);
    if (own) return own.id;
  }
  const firstId = log.exercises[0]?.exerciseId;
  if (!firstId) return undefined;
  return program.templates.find((t) => t.exercises[0]?.id === firstId)?.id;
}

function isLegTemplateLog(log: WeightSessionLog, program: TrainingProgram): boolean {
  const id = resolveLogTemplateId(log, program);
  if (id) return getTemplate(program, id)?.legs ?? false;
  return log.exercises.some(
    (ex) =>
      ex.exerciseId.startsWith('squat') || ex.exerciseId.startsWith('deadlift'),
  );
}

/** Logs made up for days that are planned but not done yet. */
const PLANNED_LOG_PREFIX = 'planned_';

function isPlannedLog(log: { id: string }): boolean {
  return log.id.startsWith(PLANNED_LOG_PREFIX);
}

export interface LiftRecommendation {
  templateId: string;
  /** Short chips that say why, in plain words. */
  reasons: string[];
  /** Set when the pick goes against a rule because nothing else was left. */
  warning?: string;
  /** Templates already done this week before this date. */
  doneTemplateIds: string[];
}

export interface RecommendLiftInput {
  program: TrainingProgram;
  dateISO: string;
  weekLayout: WeekLayout;
  weightLogs: WeightSessionLog[];
  f45Logs: F45SessionLog[];
  ptLogs?: PtSessionLog[];
}

export function recommendLiftTemplate(
  input: RecommendLiftInput,
): LiftRecommendation | null {
  const { program, dateISO, weekLayout, weightLogs, f45Logs } = input;
  const ptLogs = input.ptLogs ?? [];
  if (program.templates.length === 0) return null;

  const mondayISO = getMondayIsoDate(dateISO);
  const yesterdayISO = addIsoDays(dateISO, -1);
  const tomorrowISO = addIsoDays(dateISO, 1);

  const doneTemplateIds: string[] = [];
  for (const log of weightLogs) {
    if (log.dateISO < mondayISO || log.dateISO >= dateISO) continue;
    const id = resolveLogTemplateId(log, program);
    if (id && !doneTemplateIds.includes(id)) doneTemplateIds.push(id);
  }

  const yesterdayHiit = f45Logs.find((log) => log.dateISO === yesterdayISO);
  const yesterdayLegsLog = weightLogs.find(
    (log) => log.dateISO === yesterdayISO && isLegTemplateLog(log, program),
  );
  const yesterdayPtLegs = ptLogs.some(
    (log) => log.dateISO === yesterdayISO && log.parts.includes('legs'),
  );
  const legsTiredReason = yesterdayLegsLog
    ? isPlannedLog(yesterdayLegsLog)
      ? '전날 하체 루틴이 잡혀 있어요'
      : '어제 하체를 했어요'
    : yesterdayHiit && yesterdayHiit.lowerBodyImpact !== 'low'
      ? isPlannedLog(yesterdayHiit)
        ? '전날 HIIT가 있어요'
        : '어제 HIIT로 하체가 지쳤어요'
      : yesterdayPtLegs
        ? '어제 PT에서 하체를 했어요'
        : null;

  // Look ahead only inside this week's layout; a HIIT log can't exist yet.
  const tomorrowKey = getDayKeyFromIsoDate(tomorrowISO);
  const tomorrowIsHiit =
    getMondayIsoDate(tomorrowISO) === mondayISO &&
    weekLayout[tomorrowKey] === 'hiit';

  const allDone = program.templates.every((t) =>
    doneTemplateIds.includes(t.id),
  );
  const remaining = allDone
    ? [...program.templates]
    : program.templates.filter((t) => !doneTemplateIds.includes(t.id));

  const reasons: string[] = [];
  if (allDone) {
    reasons.push(`이번 주 ${program.templates.length}개 루틴을 다 했어요`);
  }

  if (legsTiredReason) {
    const upper = remaining.find((t) => !t.legs);
    if (upper) {
      if (!allDone) reasons.push('이번 주 아직 안 했어요');
      reasons.push(`${legsTiredReason}, 하체는 쉬어요`);
      return { templateId: upper.id, reasons, doneTemplateIds };
    }
    const legs = remaining[0];
    if (!legs) return null;
    if (!allDone) reasons.push('이번 주 남은 루틴이에요');
    return {
      templateId: legs.id,
      reasons,
      warning: `${legsTiredReason}. 하체 루틴만 남아서 골랐어요. 컨디션 보고 무게를 조절하세요`,
      doneTemplateIds,
    };
  }

  if (tomorrowIsHiit) {
    const legs = remaining.find((t) => t.legs);
    if (legs) {
      if (!allDone) reasons.push('이번 주 아직 안 했어요');
      reasons.push('하체는 HIIT 전날이 나아요');
      return { templateId: legs.id, reasons, doneTemplateIds };
    }
  }

  const pick = remaining[0];
  if (!pick) return null;
  if (!allDone) reasons.push('이번 주 아직 안 했어요');
  return { templateId: pick.id, reasons, doneTemplateIds };
}

export interface DayPlan {
  dayKey: DayKey;
  dateISO: string;
  slot: SlotKind;
  /** The lift template for this day, picked by the user, fixed, or recommended. */
  template?: SessionTemplate;
  templateSource?: 'chosen' | 'fixed' | 'recommended';
  recommendation?: LiftRecommendation;
}

export interface ResolveDayPlanInput extends WeekLayoutState {
  program: TrainingProgram;
  dateISO: string;
  liftChoices: Record<string, string>;
  weightLogs: WeightSessionLog[];
  f45Logs: F45SessionLog[];
  ptLogs?: PtSessionLog[];
  /**
   * The real today. When the date is later in the same week, the days from
   * today up to it count as done as planned, so a preview of Sunday sees
   * what Thursday and Friday are going to be.
   */
  todayISO?: string;
}

/**
 * Logs as they will look on dateISO if every day from today until then
 * goes as planned. Days before today keep only what was really logged.
 */
function withPlannedDaysBefore(
  input: ResolveDayPlanInput,
  weekLayout: WeekLayout,
): Pick<ResolveDayPlanInput, 'weightLogs' | 'f45Logs'> {
  const { program, dateISO, todayISO } = input;
  let weightLogs = input.weightLogs;
  let f45Logs = input.f45Logs;
  if (!todayISO || todayISO >= dateISO) return { weightLogs, f45Logs };

  const mondayISO = getMondayIsoDate(dateISO);
  let dayISO = todayISO > mondayISO ? todayISO : mondayISO;
  for (; dayISO < dateISO; dayISO = addIsoDays(dayISO, 1)) {
    const dayKey = getDayKeyFromIsoDate(dayISO);
    const slot = weekLayout[dayKey];
    if (slot === 'lift') {
      if (weightLogs.some((log) => log.dateISO === dayISO)) continue;
      const plan = resolveDayPlan({
        ...input,
        dateISO: dayISO,
        todayISO: undefined,
        weightLogs,
        f45Logs,
      });
      if (!plan.template) continue;
      weightLogs = [
        ...weightLogs,
        {
          id: `${PLANNED_LOG_PREFIX}${dayISO}`,
          dateISO: dayISO,
          dayKey,
          templateId: plan.template.id,
          cycleWeek: 1,
          title: plan.template.title,
          exercises: [],
        },
      ];
    } else if (slot === 'hiit') {
      if (f45Logs.some((log) => log.dateISO === dayISO)) continue;
      // Not logged yet, so assume the usual load on the legs.
      f45Logs = [
        ...f45Logs,
        {
          id: `${PLANNED_LOG_PREFIX}${dayISO}`,
          dateISO: dayISO,
          dayKey,
          classTitle: 'HIIT',
          rpe: 7,
          lowerBodyImpact: 'medium',
        },
      ];
    }
  }
  return { weightLogs, f45Logs };
}

export function resolveDayPlan(input: ResolveDayPlanInput): DayPlan {
  const { program, dateISO } = input;
  const dayKey = getDayKeyFromIsoDate(dateISO);
  const mondayISO = getMondayIsoDate(dateISO);
  const weekLayout = resolveWeekLayout(program, mondayISO, input);
  const slot = weekLayout[dayKey];
  const base: DayPlan = { dayKey, dateISO, slot };
  if (slot !== 'lift') return base;

  const planned = withPlannedDaysBefore(input, weekLayout);
  const recommendation =
    recommendLiftTemplate({
      program,
      dateISO,
      weekLayout,
      weightLogs: planned.weightLogs,
      f45Logs: planned.f45Logs,
      ...(input.ptLogs ? { ptLogs: input.ptLogs } : {}),
    }) ?? undefined;

  const chosen = getTemplate(program, input.liftChoices[dateISO]);
  if (chosen) {
    return {
      ...base,
      template: chosen,
      templateSource: 'chosen',
      ...(recommendation ? { recommendation } : {}),
    };
  }

  const fixed = getTemplate(program, program.fixedTemplateByDay?.[dayKey]);
  if (fixed) {
    return { ...base, template: fixed, templateSource: 'fixed' };
  }

  const recommended = getTemplate(program, recommendation?.templateId);
  if (recommended && recommendation) {
    return {
      ...base,
      template: recommended,
      templateSource: 'recommended',
      recommendation,
    };
  }
  return base;
}

export function countPtSessionsInWeek(
  ptLogs: PtSessionLog[],
  mondayISO: string,
): number {
  const sundayISO = addIsoDays(mondayISO, 6);
  return ptLogs.filter(
    (log) => log.dateISO >= mondayISO && log.dateISO <= sundayISO,
  ).length;
}

export function isClassicProgram(program: TrainingProgram): boolean {
  return program.id === CLASSIC_PROGRAM.id;
}

export { DAY_ORDER };
