import {
  AiPipelineOutputSchema,
  DailyWorkoutPlanSchema,
  DynamicFormSchemaDefSchema,
  DynamicRecordSchema,
  JointPainEntrySchema,
  type AiPipelineOutput,
  type ChatProposal,
  type DailyWorkoutPlan,
  type DynamicFormSchemaDef,
  type JointPainArea,
} from '@liftlog/sync-protocol';
import { deepSanitizeStrings, sanitizeForbiddenPunctuation } from './sanitize';

const JOINT_PAIN_AREA_LABELS: Record<JointPainArea, string> = {
  knee: '무릎',
  lower_back: '허리',
  shoulder: '어깨',
  elbow: '팔꿈치',
  hip: '고관절',
  wrist: '손목',
  ankle: '발목',
};

const REGION_TO_JOINT_AREA: ReadonlyArray<{
  area: JointPainArea;
  patterns: readonly RegExp[];
}> = [
  { area: 'knee', patterns: [/\bknees?\b/i, /무릎/] },
  { area: 'lower_back', patterns: [/lower[_ -]?backs?/i, /\blumbar\b/i, /허리/, /요추/] },
  { area: 'shoulder', patterns: [/\bshoulders?\b/i, /어깨/, /견관절/] },
  { area: 'elbow', patterns: [/\belbows?\b/i, /팔꿈치/, /주관절/] },
  { area: 'hip', patterns: [/\bhips?\b/i, /고관절/, /엉덩이/] },
  { area: 'wrist', patterns: [/\bwrists?\b/i, /손목/] },
  { area: 'ankle', patterns: [/\bankles?\b/i, /발목/] },
];

const GENERAL_BACK_PATTERN = /\bback\b/i;
const EXCLUDED_BACK_PATTERN = /(?:upper|mid)\s+back/i;

export const SAFETY_GATE_COACH_NOTICE_PREFIX =
  '안전 안내(자동 적용): 통증이 유발되는 동작은 즉시 부하 중단을 권장하며, 정확한 확인을 위해 전문 진료 확인을 권장해요.';

export const SAFETY_GATE_ACTION_ITEM =
  '통증 유발 동작 즉시 부하 중단 및 전문 진료 확인 권장';

export const SAFETY_GATE_PROTECTION_BADGE = '관절 보호 모드';

const WORKOUT_EXERCISE_SAFETY_NOTE =
  '관절 보호 모드로 고중량 제안을 제외했어요. 통증이 없는 가벼운 부하로만 확인해 주세요.';

export interface DynamicJointPainContext {
  schemas: ReadonlyArray<Record<string, unknown>>;
  records: ReadonlyArray<Record<string, unknown>>;
}

export interface JointPainRiskAssessment {
  triggered: boolean;
  acuteHighPainAreas: Array<{
    area: JointPainArea;
    maxScore: number;
    latestDateISO: string;
  }>;
  persistentModerateAreas: Array<{
    area: JointPainArea;
    maxScore: number;
    spanDays: number;
    count: number;
  }>;
  reasons: string[];
}

export interface SafetyGateResult {
  output: AiPipelineOutput;
  assessment: JointPainRiskAssessment;
  blockedWeightIncreases: number;
  injectedCoachSafetyNotice: boolean;
}

export type WorkoutPlanChatProposal = Extract<
  ChatProposal,
  { kind: 'workout_plan' }
>;

export interface DailyWorkoutPlanSafetyGateResult {
  plan: DailyWorkoutPlan;
  triggered: boolean;
  removedSuggestedWeights: number;
  safetyNoticePrefix: string;
}

export interface WorkoutProposalSafetyGateResult {
  proposal: WorkoutPlanChatProposal;
  triggered: boolean;
  removedSuggestedWeights: number;
  safetyNoticePrefix: string;
}

function parseIsoDateToUtcDays(dateISO: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) return null;
  const [yStr, mStr, dStr] = dateISO.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return Math.floor(date.getTime() / 86_400_000);
}

function resolveDynamicJointPainArea(
  bodyRegion?: string,
  fieldKey?: string,
  label?: string,
): JointPainArea | null {
  const candidates = [bodyRegion, fieldKey, label]
    .filter(
      (item): item is string =>
        typeof item === 'string' && item.trim().length > 0,
    )
    .map((candidate) =>
      candidate
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/[_-]+/g, ' '),
    );

  for (const normalized of candidates) {
    for (const rule of REGION_TO_JOINT_AREA) {
      if (rule.patterns.some((pattern) => pattern.test(normalized))) {
        return rule.area;
      }
    }
  }

  for (const normalized of candidates) {
    if (
      GENERAL_BACK_PATTERN.test(normalized) &&
      !EXCLUDED_BACK_PATTERN.test(normalized)
    ) {
      return 'lower_back';
    }
  }

  return null;
}

function evaluatePainRecordsWindow(
  records: ReadonlyArray<{ days: number; dateISO: string; score: number }>,
  label: string,
): {
  acute: { maxScore: number; latestDateISO: string } | null;
  persistent: { maxScore: number; spanDays: number; count: number } | null;
  reasons: string[];
} {
  const sorted = [...records].sort((a, b) => a.days - b.days);
  const reasons: string[] = [];
  let acute: { maxScore: number; latestDateISO: string } | null = null;
  let persistent: { maxScore: number; spanDays: number; count: number } | null =
    null;

  const highRecords = sorted.filter((r) => r.score >= 6);
  if (highRecords.length > 0) {
    const maxScore = Math.max(...highRecords.map((r) => r.score));
    const latest = highRecords[highRecords.length - 1]!;
    acute = {
      maxScore,
      latestDateISO: latest.dateISO,
    };
    reasons.push(`${label} 통증 NRS ${maxScore} (최근 14일 내 6 이상 감지)`);
  }

  const moderateRecords = sorted.filter((r) => r.score >= 3);
  if (moderateRecords.length >= 2) {
    const first = moderateRecords[0]!;
    const last = moderateRecords[moderateRecords.length - 1]!;
    const spanDays = last.days - first.days;
    if (spanDays >= 7) {
      const maxScore = Math.max(...moderateRecords.map((r) => r.score));
      persistent = {
        maxScore,
        spanDays,
        count: moderateRecords.length,
      };
      reasons.push(
        `${label} 통증 NRS 3 이상이 2주에 걸쳐 지속 (${spanDays + 1}일 간격, 최대 ${maxScore})`,
      );
    }
  }

  return { acute, persistent, reasons };
}

/**
 * Detects recent 14-day joint pain safety signals (allowing 1-day cross-timezone lead)
 * from both core `body_checkin` jointPain entries and dynamic form records with
 * `safetyTag === 'joint_pain'`:
 * - Acute high pain: NRS >= 6 on any day in the window
 * - Persistent moderate pain: NRS >= 3 across a 2-week span (>= 7 days between earliest and latest record)
 */
export function evaluateJointPainRisk14d(
  bodyCheckIns: ReadonlyArray<Record<string, unknown>>,
  referenceDateISO: string,
  dynamicContext?: DynamicJointPainContext,
): JointPainRiskAssessment {
  const refDays = parseIsoDateToUtcDays(referenceDateISO);
  if (refDays === null) {
    return {
      triggered: false,
      acuteHighPainAreas: [],
      persistentModerateAreas: [],
      reasons: [],
    };
  }

  const areaRecords = new Map<
    JointPainArea,
    Array<{ days: number; dateISO: string; score: number }>
  >();
  const customAreaRecords = new Map<
    string,
    Array<{ days: number; dateISO: string; score: number }>
  >();

  for (const raw of bodyCheckIns) {
    const dateISO = typeof raw.dateISO === 'string' ? raw.dateISO : '';
    const days = parseIsoDateToUtcDays(dateISO);
    if (days === null) continue;

    const ageDays = refDays - days;
    // Allow 1-day lead (-1) when mobile timezone is ahead of hub local date
    if (ageDays < -1 || ageDays > 13) continue;

    const rawPainList = Array.isArray(raw.jointPain) ? raw.jointPain : [];
    for (const item of rawPainList) {
      const parsed = JointPainEntrySchema.safeParse(item);
      if (!parsed.success || parsed.data.score <= 0) continue;

      const list = areaRecords.get(parsed.data.area) ?? [];
      list.push({ days, dateISO, score: parsed.data.score });
      areaRecords.set(parsed.data.area, list);
    }
  }

  if (dynamicContext && dynamicContext.schemas.length > 0 && dynamicContext.records.length > 0) {
    const schemaById = new Map<string, DynamicFormSchemaDef>();
    for (const rawSchema of dynamicContext.schemas) {
      const parsedSchema = DynamicFormSchemaDefSchema.safeParse(rawSchema);
      if (!parsedSchema.success) continue;
      const existing = schemaById.get(parsedSchema.data.schemaId);
      if (!existing || parsedSchema.data.version >= existing.version) {
        schemaById.set(parsedSchema.data.schemaId, parsedSchema.data);
      }
    }

    for (const rawRecord of dynamicContext.records) {
      const parsedRecord = DynamicRecordSchema.safeParse(rawRecord);
      if (!parsedRecord.success) continue;

      const record = parsedRecord.data;
      const days = parseIsoDateToUtcDays(record.dateISO);
      if (days === null) continue;

      const ageDays = refDays - days;
      if (ageDays < -1 || ageDays > 13) continue;

      const schema = schemaById.get(record.schemaId);
      if (!schema) continue;

      for (const field of schema.fields) {
        if (field.safetyTag !== 'joint_pain') continue;
        if (!Object.prototype.hasOwnProperty.call(record.values, field.key)) {
          continue;
        }
        const rawVal = record.values[field.key];
        if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) {
          continue;
        }
        const score = Math.max(0, Math.min(10, Math.round(rawVal)));
        if (score <= 0) continue;

        const mappedArea = resolveDynamicJointPainArea(
          field.bodyRegion,
          field.key,
          field.label,
        );
        if (mappedArea) {
          const list = areaRecords.get(mappedArea) ?? [];
          list.push({ days, dateISO: record.dateISO, score });
          areaRecords.set(mappedArea, list);
        } else {
          const customLabel =
            sanitizeForbiddenPunctuation(
              field.bodyRegion?.trim() || field.label.trim() || field.key,
            ) || field.key;
          const list = customAreaRecords.get(customLabel) ?? [];
          list.push({ days, dateISO: record.dateISO, score });
          customAreaRecords.set(customLabel, list);
        }
      }
    }
  }

  const acuteHighPainAreas: JointPainRiskAssessment['acuteHighPainAreas'] = [];
  const persistentModerateAreas: JointPainRiskAssessment['persistentModerateAreas'] = [];
  const reasons: string[] = [];

  for (const [area, records] of areaRecords.entries()) {
    const label = JOINT_PAIN_AREA_LABELS[area];
    const evalResult = evaluatePainRecordsWindow(records, label);
    if (evalResult.acute) {
      acuteHighPainAreas.push({
        area,
        maxScore: evalResult.acute.maxScore,
        latestDateISO: evalResult.acute.latestDateISO,
      });
    }
    if (evalResult.persistent) {
      persistentModerateAreas.push({
        area,
        maxScore: evalResult.persistent.maxScore,
        spanDays: evalResult.persistent.spanDays,
        count: evalResult.persistent.count,
      });
    }
    reasons.push(...evalResult.reasons);
  }

  let customTriggered = false;
  for (const [customLabel, records] of customAreaRecords.entries()) {
    const evalResult = evaluatePainRecordsWindow(records, customLabel);
    if (evalResult.acute || evalResult.persistent) {
      customTriggered = true;
      reasons.push(...evalResult.reasons);
    }
  }

  return {
    triggered:
      acuteHighPainAreas.length > 0 ||
      persistentModerateAreas.length > 0 ||
      customTriggered,
    acuteHighPainAreas,
    persistentModerateAreas,
    reasons,
  };
}

function buildDeterministicSafetyNotice(risk: JointPainRiskAssessment): string {
  const signalSummary = risk.reasons.join(', ');
  return signalSummary
    ? `${SAFETY_GATE_COACH_NOTICE_PREFIX} (감지 근거: ${signalSummary})`
    : SAFETY_GATE_COACH_NOTICE_PREFIX;
}

/**
 * Prepends deterministic non-diagnostic safety guidance to a chat reply when
 * a 14-day joint pain risk signal is triggered, clamped to `maxLength`.
 */
export function injectChatReplySafetyNotice(
  replyText: string,
  risk: JointPainRiskAssessment,
  maxLength: number = 2000,
): string {
  const cleanReply = sanitizeForbiddenPunctuation(replyText).trim();
  if (!risk.triggered) {
    return cleanReply.slice(0, maxLength);
  }
  if (cleanReply.includes(SAFETY_GATE_COACH_NOTICE_PREFIX)) {
    return cleanReply.slice(0, maxLength);
  }
  const notice = sanitizeForbiddenPunctuation(
    buildDeterministicSafetyNotice(risk),
  );
  const combined = cleanReply ? `${notice}\n\n${cleanReply}` : notice;
  return combined.slice(0, maxLength).trim();
}

/**
 * Applies the 14-day joint pain safety gate directly to a `DailyWorkoutPlan`:
 * 1) Removes `suggestedWeightKg` from exercises to avoid risky high-load prescriptions.
 * 2) Adds `'관절 보호 모드'` badge to `safetyBadges`.
 * 3) Prepends deterministic non-diagnostic safety guidance to `reason`.
 */
export function applyDailyWorkoutPlanSafetyGate(
  plan: DailyWorkoutPlan,
  risk: JointPainRiskAssessment,
): DailyWorkoutPlanSafetyGateResult {
  if (!risk.triggered) {
    return {
      plan,
      triggered: false,
      removedSuggestedWeights: 0,
      safetyNoticePrefix: '',
    };
  }

  let removedSuggestedWeights = 0;

  const nextExercises = plan.exercises.map((exercise) => {
    const nextExercise = { ...exercise };
    if (nextExercise.suggestedWeightKg !== undefined) {
      delete nextExercise.suggestedWeightKg;
      removedSuggestedWeights += 1;

      const existingNote = sanitizeForbiddenPunctuation(
        nextExercise.note?.trim() ?? '',
      );
      if (!existingNote.includes(SAFETY_GATE_PROTECTION_BADGE)) {
        const mergedNote = existingNote
          ? `${WORKOUT_EXERCISE_SAFETY_NOTE} ${existingNote}`
          : WORKOUT_EXERCISE_SAFETY_NOTE;
        nextExercise.note = sanitizeForbiddenPunctuation(mergedNote)
          .slice(0, 300)
          .trim();
      } else {
        nextExercise.note = existingNote.slice(0, 300).trim();
      }
    }
    return nextExercise;
  });

  const existingBadges = (plan.safetyBadges ?? []).map((badge) =>
    sanitizeForbiddenPunctuation(badge).slice(0, 64).trim(),
  ).filter((badge) => badge.length > 0);
  const nextSafetyBadges = existingBadges.includes(SAFETY_GATE_PROTECTION_BADGE)
    ? existingBadges.slice(0, 12)
    : [SAFETY_GATE_PROTECTION_BADGE, ...existingBadges].slice(0, 12);

  const prefix = sanitizeForbiddenPunctuation(SAFETY_GATE_COACH_NOTICE_PREFIX);
  const existingReason = sanitizeForbiddenPunctuation(plan.reason.trim());
  const nextReason = existingReason.includes(prefix)
    ? existingReason.slice(0, 400).trim()
    : sanitizeForbiddenPunctuation(`${prefix} ${existingReason}`)
        .slice(0, 400)
        .trim();

  const gatedPlan = DailyWorkoutPlanSchema.parse(
    deepSanitizeStrings({
      ...plan,
      safetyBadges: nextSafetyBadges,
      reason: nextReason,
      exercises: nextExercises,
    }),
  );

  return {
    plan: gatedPlan,
    triggered: true,
    removedSuggestedWeights,
    safetyNoticePrefix: prefix,
  };
}

/**
 * Applies the 14-day joint pain safety gate to a `workout_plan` chat proposal.
 */
export function applyWorkoutProposalSafetyGate(
  proposal: WorkoutPlanChatProposal,
  risk: JointPainRiskAssessment,
): WorkoutProposalSafetyGateResult {
  const gated = applyDailyWorkoutPlanSafetyGate(proposal.plan, risk);
  if (!gated.triggered) {
    return {
      proposal,
      triggered: false,
      removedSuggestedWeights: 0,
      safetyNoticePrefix: '',
    };
  }

  return {
    proposal: {
      ...proposal,
      plan: gated.plan,
    },
    triggered: true,
    removedSuggestedWeights: gated.removedSuggestedWeights,
    safetyNoticePrefix: gated.safetyNoticePrefix,
  };
}

/**
 * Code-enforced safety gate for legacy AiPlan/AiCoach coaching pipeline:
 * 1) Blocks both positive weightDeltaKg increases and absolute weightKg overrides in aiPlan.
 * 2) Deterministically prepends non-diagnostic load cessation + professional check guidance in aiCoach.
 */
export function applySafetyGate(
  input: AiPipelineOutput,
  bodyCheckIns: ReadonlyArray<Record<string, unknown>>,
  referenceDateISO: string,
  dynamicContext?: DynamicJointPainContext,
): SafetyGateResult {
  const assessment = evaluateJointPainRisk14d(
    bodyCheckIns,
    referenceDateISO,
    dynamicContext,
  );

  if (!assessment.triggered) {
    return {
      output: input,
      assessment,
      blockedWeightIncreases: 0,
      injectedCoachSafetyNotice: false,
    };
  }

  let blockedWeightIncreases = 0;

  const nextSessionOverrides = input.aiPlan.sessionOverrides.map((session) => ({
    ...session,
    exerciseOverrides: session.exerciseOverrides.map((override) => {
      const hasPositiveDelta =
        override.weightDeltaKg !== undefined && override.weightDeltaKg > 0;
      const hasAbsoluteWeight = override.weightKg !== undefined;

      if (hasPositiveDelta || hasAbsoluteWeight) {
        blockedWeightIncreases += 1;
        const nextOverride = { ...override };
        if (hasPositiveDelta) {
          delete nextOverride.weightDeltaKg;
        }
        if (hasAbsoluteWeight) {
          delete nextOverride.weightKg;
        }
        const safetySuffix = '관절 통증 안전 게이트로 중량 증량을 차단했어요.';
        nextOverride.reason = nextOverride.reason.includes('안전 게이트')
          ? nextOverride.reason
          : `${nextOverride.reason} (${safetySuffix})`;
        return nextOverride;
      }
      return override;
    }),
  }));

  const signalSummary = assessment.reasons.join(', ');
  const planSafetyNote = `안전 게이트 적용: ${signalSummary}. 관절 보호를 위해 중량 증량을 차단했어요.`;
  const nextCoachingNote = input.aiPlan.coachingNote
    ? input.aiPlan.coachingNote.includes('안전 게이트')
      ? input.aiPlan.coachingNote
      : `${planSafetyNote} ${input.aiPlan.coachingNote}`
    : planSafetyNote;

  const nextAiPlan = {
    ...input.aiPlan,
    coachingNote: nextCoachingNote,
    sessionOverrides: nextSessionOverrides,
  };

  const deterministicSafetyNotice = buildDeterministicSafetyNotice(assessment);

  let injectedCoachSafetyNotice = false;
  let nextRecovery = input.aiCoach.sections.recovery;
  if (!nextRecovery.includes(SAFETY_GATE_COACH_NOTICE_PREFIX)) {
    nextRecovery = `${deterministicSafetyNotice} ${nextRecovery}`.trim();
    injectedCoachSafetyNotice = true;
  }

  const nextActionItems = [...input.aiCoach.actionItems];
  if (!nextActionItems.includes(SAFETY_GATE_ACTION_ITEM)) {
    nextActionItems.unshift(SAFETY_GATE_ACTION_ITEM);
    injectedCoachSafetyNotice = true;
  }

  const nextAiCoach = {
    ...input.aiCoach,
    sections: {
      ...input.aiCoach.sections,
      recovery: nextRecovery,
    },
    actionItems: nextActionItems,
  };

  const sanitized = deepSanitizeStrings({
    aiPlan: nextAiPlan,
    aiCoach: nextAiCoach,
  });
  const validated = AiPipelineOutputSchema.parse(sanitized);

  return {
    output: validated,
    assessment,
    blockedWeightIncreases,
    injectedCoachSafetyNotice,
  };
}
