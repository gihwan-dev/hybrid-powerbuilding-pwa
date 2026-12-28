import { z } from 'zod';

export const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const IsoDateSchema = z
  .string()
  .regex(ISO_DATE_PATTERN)
  .refine((value) => {
    const [yStr, mStr, dStr] = value.split('-');
    const year = Number(yStr);
    const month = Number(mStr);
    const day = Number(dStr);
    const date = new Date(Date.UTC(year, month - 1, day));
    return (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    );
  }, '유효한 날짜 형식(YYYY-MM-DD)이 아니에요');

export const AI_DAY_KEYS = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
] as const;

export type AiDayKey = (typeof AI_DAY_KEYS)[number];

export const AiDayKeySchema = z.enum(AI_DAY_KEYS);

export const CYCLE_PHASE_ORDER = [
  'hypertrophy',
  'strength',
  'functional_conditioning',
  'cut_retention',
  'resensitization_recovery',
] as const;

export type CyclePhaseId = (typeof CYCLE_PHASE_ORDER)[number];

export type MesocycleStartedBy = 'default' | 'manual' | 'ai_proposal';

export const CyclePhaseIdSchema = z.enum(
  CYCLE_PHASE_ORDER,
) satisfies z.ZodType<CyclePhaseId>;

export const MesocycleStartedBySchema = z.enum([
  'default',
  'manual',
  'ai_proposal',
]) satisfies z.ZodType<MesocycleStartedBy>;

export const ActiveMesocycleSchema = z.object({
  id: z.string().min(1),
  phase: CyclePhaseIdSchema,
  startDateISO: IsoDateSchema,
  plannedWeeks: z.number().int().min(1).max(8),
  startedBy: MesocycleStartedBySchema,
  proposalId: z.string().min(1).optional(),
  reason: z.string().min(1),
});

export const MesocycleHistoryEntrySchema = z.object({
  id: z.string().min(1),
  phase: CyclePhaseIdSchema,
  startDateISO: IsoDateSchema,
  endDateISO: IsoDateSchema,
  plannedWeeks: z.number().int().min(1).max(8),
  completedWeeks: z.number().int().min(0).max(52),
  proposalId: z.string().min(1).optional(),
  summaryNote: z.string().optional(),
});

export const AiCycleWeeklyAdjustmentsSchema = z.object({
  repRange: z.string().min(1),
  rirTarget: z.string().min(1),
  volumeBand: z.string().min(1),
  hiitPerWeek: z.string().min(1),
  dietAlignment: z.string().min(1),
});

export const AiCycleAlternativeSchema = z.object({
  phase: CyclePhaseIdSchema,
  title: z.string().min(1),
  whenToPick: z.string().min(1),
});

export const AiCycleProposalSchema = z.object({
  proposalId: z.string().min(1),
  createdAt: z.string().min(1),
  recommendedPhase: CyclePhaseIdSchema,
  plannedWeeks: z.number().int().min(1).max(8),
  title: z.string().min(1),
  rationaleMetrics: z.array(z.string().min(1)).default([]),
  weeklyAdjustments: AiCycleWeeklyAdjustmentsSchema,
  alternatives: z.array(AiCycleAlternativeSchema).default([]),
  cautionNote: z.string().nullish(),
  expiresAt: z.string().nullish(),
});

export type ActiveMesocycle = z.infer<typeof ActiveMesocycleSchema>;
export type MesocycleHistoryEntry = z.infer<typeof MesocycleHistoryEntrySchema>;
export type AiCycleWeeklyAdjustments = z.infer<
  typeof AiCycleWeeklyAdjustmentsSchema
>;
export type AiCycleAlternative = z.infer<typeof AiCycleAlternativeSchema>;
export type AiCycleProposal = z.infer<typeof AiCycleProposalSchema>;

export const AiExerciseOverrideSchema = z.object({
  exerciseId: z.string().min(1),
  weightKg: z.number().finite().min(0).optional(),
  weightDeltaKg: z.number().finite().optional(),
  sets: z.number().int().min(1).max(12).optional(),
  reps: z.number().int().min(1).max(100).optional(),
  repsMin: z.number().int().min(1).max(100).optional(),
  repsMax: z.number().int().min(1).max(100).optional(),
  rpe: z.number().finite().min(1).max(10).optional(),
  targetRirMin: z.number().finite().min(0).max(10).optional(),
  targetRirMax: z.number().finite().min(0).max(10).optional(),
  useAlternative: z.boolean().optional(),
  replaceExerciseId: z.string().min(1).optional(),
  exerciseName: z.string().min(1).optional(),
  deload: z.boolean().optional(),
  intensityNote: z.string().optional(),
  reason: z.string().min(1),
});

export const AiSessionOverrideSchema = z
  .object({
    targetDateISO: IsoDateSchema.optional(),
    dayKey: AiDayKeySchema.optional(),
    templateId: z.string().min(1).optional(),
    suggestedTemplateId: z.string().min(1).optional(),
    deload: z.boolean().optional(),
    intensityNote: z.string().optional(),
    reason: z.string().min(1),
    exerciseOverrides: z.array(AiExerciseOverrideSchema).default([]),
  })
  .refine(
    (item) => Boolean(item.targetDateISO || item.dayKey || item.templateId),
    'targetDateISO, dayKey, templateId 중 하나 이상이 필요해요',
  );

export const AiPlanSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.string().min(1),
  generatedAt: z.string().min(1),
  basedOnLogDate: IsoDateSchema.nullable(),
  summary: z.string().min(1),
  coachingNote: z.string().optional(),
  sessionOverrides: z.array(AiSessionOverrideSchema).default([]),
});

export const AiPlanFetchStatusSchema = z.enum([
  'none',
  'loaded',
  'not_found',
  'error',
]);

export const SyncMetaSchema = z.object({
  pendingLogDates: z.array(IsoDateSchema).default([]),
  pendingRequestDates: z.array(IsoDateSchema).default([]),
  profileDirty: z.boolean().default(false),
  lastPushAt: z.string().nullable().default(null),
  lastPullAt: z.string().nullable().default(null),
  lastAiPlanAppliedAt: z.string().nullable().default(null),
  lastAiPlanStatus: AiPlanFetchStatusSchema.default('none'),
  lastAiCoachAppliedAt: z.string().nullable().default(null),
  lastAiCoachStatus: AiPlanFetchStatusSchema.default('none'),
  lastError: z.string().nullable().default(null),
});

export type AiExerciseOverride = z.infer<typeof AiExerciseOverrideSchema>;
export type AiSessionOverride = z.infer<typeof AiSessionOverrideSchema>;
export type AiPlan = z.infer<typeof AiPlanSchema>;
export type AiPlanFetchStatus = z.infer<typeof AiPlanFetchStatusSchema>;
export type SyncMeta = z.infer<typeof SyncMetaSchema>;

export const COACH_CONDITION_TAGS = [
  '무릎 통증',
  '허리 뻐근함',
  '어깨 불편',
  '수면 부족',
  '하체 피로 누적',
  '컨디션 가벼움',
] as const;

export type CoachConditionTag = (typeof COACH_CONDITION_TAGS)[number];

export const CoachRequestSchema = z.object({
  id: z.string().min(1),
  createdAt: z.string().min(1),
  dateISO: IsoDateSchema,
  tags: z.array(z.string().min(1)).default([]),
  note: z.string().default(''),
});

export const AiCoachSectionsSchema = z.object({
  training: z.string().min(1),
  recovery: z.string().min(1),
  nutrition: z.string().optional(),
  nextFocus: z.string().min(1),
});

export const AiCoachRequestReplySchema = z.object({
  requestId: z.string().min(1),
  answer: z.string().min(1),
});

export const AiCoachReportSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.string().min(1),
  generatedAt: z.string().min(1),
  basedOnLogDate: IsoDateSchema.nullable().default(null),
  headline: z.string().min(1),
  sections: AiCoachSectionsSchema,
  actionItems: z.array(z.string().min(1)).default([]),
  handledRequestIds: z.array(z.string().min(1)).default([]),
  replyToRequests: z.array(AiCoachRequestReplySchema).default([]),
  cycleProposal: AiCycleProposalSchema.optional(),
});

export type CoachRequest = z.infer<typeof CoachRequestSchema>;
export type AiCoachSections = z.infer<typeof AiCoachSectionsSchema>;
export type AiCoachRequestReply = z.infer<typeof AiCoachRequestReplySchema>;
export type AiCoachReport = z.infer<typeof AiCoachReportSchema>;

export const AiPipelineOutputSchema = z.object({
  aiPlan: AiPlanSchema,
  aiCoach: AiCoachReportSchema,
});

export type AiPipelineOutput = z.infer<typeof AiPipelineOutputSchema>;

export const JOINT_PAIN_AREA_ORDER = [
  'knee',
  'lower_back',
  'shoulder',
  'elbow',
  'hip',
  'wrist',
  'ankle',
] as const;

export type JointPainArea = (typeof JOINT_PAIN_AREA_ORDER)[number];

export const JointPainAreaSchema = z.enum(
  JOINT_PAIN_AREA_ORDER,
) satisfies z.ZodType<JointPainArea>;

export const JointPainEntrySchema = z.object({
  area: JointPainAreaSchema,
  score: z.number().int().min(0).max(10),
  note: z.string().max(200).optional(),
});

export type JointPainEntry = z.infer<typeof JointPainEntrySchema>;
