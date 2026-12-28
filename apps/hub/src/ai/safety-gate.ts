import {
  AiPipelineOutputSchema,
  JointPainEntrySchema,
  type AiPipelineOutput,
  type JointPainArea,
} from '@liftlog/sync-protocol';
import { deepSanitizeStrings } from './sanitize';

const JOINT_PAIN_AREA_LABELS: Record<JointPainArea, string> = {
  knee: '무릎',
  lower_back: '허리',
  shoulder: '어깨',
  elbow: '팔꿈치',
  hip: '고관절',
  wrist: '손목',
  ankle: '발목',
};

export interface JointPainRiskAssessment {
  triggered: boolean;
  acuteHighPainAreas: Array<{ area: JointPainArea; maxScore: number; latestDateISO: string }>;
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

/**
 * Detects recent 14-day joint pain safety signals:
 * - Acute high pain: NRS >= 6 on any day in the last 14 days
 * - Persistent moderate pain: NRS >= 3 across a 2-week span (>= 7 days between earliest and latest record within 14 days)
 */
export function evaluateJointPainRisk14d(
  bodyCheckIns: ReadonlyArray<Record<string, unknown>>,
  referenceDateISO: string,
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

  for (const raw of bodyCheckIns) {
    const dateISO = typeof raw.dateISO === 'string' ? raw.dateISO : '';
    const days = parseIsoDateToUtcDays(dateISO);
    if (days === null) continue;

    const ageDays = refDays - days;
    if (ageDays < 0 || ageDays > 13) continue;

    const rawPainList = Array.isArray(raw.jointPain) ? raw.jointPain : [];
    for (const item of rawPainList) {
      const parsed = JointPainEntrySchema.safeParse(item);
      if (!parsed.success || parsed.data.score <= 0) continue;

      const list = areaRecords.get(parsed.data.area) ?? [];
      list.push({ days, dateISO, score: parsed.data.score });
      areaRecords.set(parsed.data.area, list);
    }
  }

  const acuteHighPainAreas: JointPainRiskAssessment['acuteHighPainAreas'] = [];
  const persistentModerateAreas: JointPainRiskAssessment['persistentModerateAreas'] = [];
  const reasons: string[] = [];

  for (const [area, records] of areaRecords.entries()) {
    const sorted = [...records].sort((a, b) => a.days - b.days);
    const label = JOINT_PAIN_AREA_LABELS[area];

    const highRecords = sorted.filter((r) => r.score >= 6);
    if (highRecords.length > 0) {
      const maxScore = Math.max(...highRecords.map((r) => r.score));
      const latest = highRecords[highRecords.length - 1]!;
      acuteHighPainAreas.push({
        area,
        maxScore,
        latestDateISO: latest.dateISO,
      });
      reasons.push(
        `${label} 통증 NRS ${maxScore} (최근 14일 내 6 이상 감지)`,
      );
    }

    const moderateRecords = sorted.filter((r) => r.score >= 3);
    if (moderateRecords.length >= 2) {
      const first = moderateRecords[0]!;
      const last = moderateRecords[moderateRecords.length - 1]!;
      const spanDays = last.days - first.days;
      if (spanDays >= 7) {
        const maxScore = Math.max(...moderateRecords.map((r) => r.score));
        persistentModerateAreas.push({
          area,
          maxScore,
          spanDays,
          count: moderateRecords.length,
        });
        reasons.push(
          `${label} 통증 NRS 3 이상이 2주에 걸쳐 지속 (${spanDays + 1}일 간격, 최대 ${maxScore})`,
        );
      }
    }
  }

  return {
    triggered:
      acuteHighPainAreas.length > 0 || persistentModerateAreas.length > 0,
    acuteHighPainAreas,
    persistentModerateAreas,
    reasons,
  };
}

function hasNonDiagnosticSafetyGuidance(text: string): boolean {
  const hasStopLoad =
    text.includes('부하 중단') ||
    text.includes('부하를 중단') ||
    text.includes('훈련을 중단');
  const hasProfessionalCheck =
    text.includes('전문 진료') ||
    text.includes('전문의') ||
    text.includes('의료 전문가') ||
    text.includes('진료 확인');
  return hasStopLoad && hasProfessionalCheck;
}

/**
 * Code-enforced safety gate:
 * 1) Blocks positive weightDeltaKg increases in aiPlan when joint pain risk is active.
 * 2) Guarantees non-diagnostic load cessation + professional evaluation advice in aiCoach.
 */
export function applySafetyGate(
  input: AiPipelineOutput,
  bodyCheckIns: ReadonlyArray<Record<string, unknown>>,
  referenceDateISO: string,
): SafetyGateResult {
  const assessment = evaluateJointPainRisk14d(bodyCheckIns, referenceDateISO);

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
      if (
        override.weightDeltaKg !== undefined &&
        override.weightDeltaKg > 0
      ) {
        blockedWeightIncreases += 1;
        const { weightDeltaKg: _removed, ...rest } = override;
        const safetySuffix = '관절 통증 안전 게이트로 중량 증량을 차단했어요.';
        const nextReason = rest.reason.includes('안전 게이트')
          ? rest.reason
          : `${rest.reason} (${safetySuffix})`;
        return {
          ...rest,
          reason: nextReason,
        };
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

  const safetyNotice = `안전 안내: 최근 ${signalSummary} 신호가 확인되어 중량 증량을 차단했어요. 통증이 유발되는 동작은 즉시 부하 중단을 권장하며, 정확한 확인을 위해 전문 진료 확인을 받아보시길 권해드려요.`;
  const safetyActionItem =
    '통증 유발 동작 즉시 부하 중단 및 전문 진료 확인 권장';

  let injectedCoachSafetyNotice = false;
  let nextRecovery = input.aiCoach.sections.recovery;
  if (!hasNonDiagnosticSafetyGuidance(nextRecovery)) {
    nextRecovery = `${safetyNotice} ${nextRecovery}`.trim();
    injectedCoachSafetyNotice = true;
  }

  const nextActionItems = [...input.aiCoach.actionItems];
  const alreadyHasActionItem = nextActionItems.some((item) =>
    hasNonDiagnosticSafetyGuidance(item),
  );
  if (!alreadyHasActionItem) {
    nextActionItems.unshift(safetyActionItem);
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
