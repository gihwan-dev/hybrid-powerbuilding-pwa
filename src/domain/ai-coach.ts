import { z } from 'zod';
import { AiCycleProposalSchema } from './mesocycle';

const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;

const CoachIsoDateSchema = z
  .string()
  .regex(isoDatePattern)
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
  dateISO: CoachIsoDateSchema,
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
  basedOnLogDate: CoachIsoDateSchema.nullable().default(null),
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
