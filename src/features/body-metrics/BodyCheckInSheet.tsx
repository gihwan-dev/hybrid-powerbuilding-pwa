import { ChevronDown, Minus, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BottomSheet, showToast } from '../../components/ui';
import {
  BODY_CHECKIN_LIMITS,
  JOINT_PAIN_AREA_LABELS,
  JOINT_PAIN_AREA_ORDER,
  JOINT_PAIN_SAFETY_LABELS,
  getJointPainSafetyLevel,
  type JointPainArea,
  type JointPainEntry,
  type JointPainSafetyLevel,
} from '../../domain/body-metrics';
import { clamp } from '../../domain/math';
import { useSoundHaptics } from '../../hooks/useSoundHaptics';
import {
  isGitHubSyncConfigured,
  loadGitHubSyncConfig,
} from '../../services/github-sync-storage';
import { syncManager } from '../../services/sync-manager';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';

export interface BodyCheckInSheetProps {
  open: boolean;
  onClose: () => void;
  dateISO?: string;
}

const SAFETY_BADGE_STYLES: Record<JointPainSafetyLevel, string> = {
  mild: 'bg-[#E8FAF0] text-[#027A48]',
  modify: 'bg-[#FFF5E6] text-[#B45309]',
  stop: 'bg-[#FFEBEE] text-[#C92A2A]',
};

const RATING_OPTIONS: readonly (1 | 2 | 3 | 4 | 5)[] = [1, 2, 3, 4, 5];

interface NumericFieldValidation {
  ok: true;
  value: number | undefined;
}

interface NumericFieldError {
  ok: false;
  error: string;
}

function validateOptionalNumericDraft(
  raw: string,
  min: number,
  max: number,
  label: string,
  unit: string,
): NumericFieldValidation | NumericFieldError {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: undefined };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return {
      ok: false,
      error: `${label}은 ${min}~${max}${unit} 범위로 입력해 주세요.`,
    };
  }
  return { ok: true, value: parsed };
}

function parseOptionalFloat(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return undefined;
  return parsed;
}

function formatInputValue(value: number | undefined): string {
  return value !== undefined && Number.isFinite(value) ? String(value) : '';
}

function formatPassStatus(value: boolean | undefined): string {
  if (value === true) return '통과';
  if (value === false) return '보완 필요';
  return '미측정';
}

export function BodyCheckInSheet({
  open,
  onClose,
  dateISO,
}: BodyCheckInSheetProps) {
  const targetDateISO = dateISO ?? getLocalTodayIso();
  const saveBodyCheckIn = useWorkoutStore((s) => s.saveBodyCheckIn);

  const { triggerTapHaptic } = useSoundHaptics();

  const [weightDraft, setWeightDraft] = useState('');
  const [measuredFasted, setMeasuredFasted] = useState(true);
  const [painMap, setPainMap] = useState<
    Partial<Record<JointPainArea, { score: number; note: string }>>
  >({});

  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [waistDraft, setWaistDraft] = useState('');
  const [bodyFatDraft, setBodyFatDraft] = useState('');
  const [skeletalMuscleDraft, setSkeletalMuscleDraft] = useState('');
  const [restingHrDraft, setRestingHrDraft] = useState('');
  const [sleepHoursDraft, setSleepHoursDraft] = useState('');
  const [energyScore, setEnergyScore] = useState<1 | 2 | 3 | 4 | 5 | undefined>(
    undefined,
  );
  const [sorenessScore, setSorenessScore] = useState<
    1 | 2 | 3 | 4 | 5 | undefined
  >(undefined);

  const [isFunctionalOpen, setIsFunctionalOpen] = useState(false);
  const [sidePlankLeftDraft, setSidePlankLeftDraft] = useState('');
  const [sidePlankRightDraft, setSidePlankRightDraft] = useState('');
  const [conditioningScoreDraft, setConditioningScoreDraft] = useState('');
  const [conditioningLabelDraft, setConditioningLabelDraft] = useState('');
  const [deepSquatPass, setDeepSquatPass] = useState<boolean | undefined>(
    undefined,
  );
  const [straightLegRaisePass, setStraightLegRaisePass] = useState<
    boolean | undefined
  >(undefined);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;

    const { bodyCheckInLogs, userProfile } = useWorkoutStore.getState();
    const existing = bodyCheckInLogs[targetDateISO];
    const latestLoggedWeight = Object.values(bodyCheckInLogs)
      .filter((entry) => entry.bodyCheckIn?.weightKg !== undefined)
      .sort((a, b) => a.dateISO.localeCompare(b.dateISO))
      .pop()?.bodyCheckIn?.weightKg;

    const initialWeight = existing
      ? existing.bodyCheckIn?.weightKg
      : (latestLoggedWeight ?? userProfile.weightKg);

    setWeightDraft(formatInputValue(initialWeight));
    setMeasuredFasted(existing?.bodyCheckIn?.measuredFasted ?? true);

    const nextPain: Partial<
      Record<JointPainArea, { score: number; note: string }>
    > = {};
    for (const item of existing?.jointPain ?? []) {
      nextPain[item.area] = {
        score: item.score,
        note: item.note ?? '',
      };
    }
    setPainMap(nextPain);

    setWaistDraft(formatInputValue(existing?.bodyCheckIn?.waistCm));
    setBodyFatDraft(formatInputValue(existing?.bodyCheckIn?.bodyFatPct));
    setSkeletalMuscleDraft(
      formatInputValue(existing?.bodyCheckIn?.skeletalMuscleKg),
    );
    setRestingHrDraft(formatInputValue(existing?.bodyCheckIn?.restingHrBpm));
    setSleepHoursDraft(formatInputValue(existing?.readiness?.sleepHours));
    setEnergyScore(existing?.readiness?.energyScore);
    setSorenessScore(existing?.readiness?.sorenessScore);

    setSidePlankLeftDraft(
      formatInputValue(existing?.functionalCheck?.sidePlankLeftSec),
    );
    setSidePlankRightDraft(
      formatInputValue(existing?.functionalCheck?.sidePlankRightSec),
    );
    setConditioningScoreDraft(
      formatInputValue(existing?.functionalCheck?.conditioningScore),
    );
    setConditioningLabelDraft(
      existing?.functionalCheck?.conditioningLabel ?? '',
    );
    setDeepSquatPass(existing?.functionalCheck?.deepSquatPass);
    setStraightLegRaisePass(existing?.functionalCheck?.straightLegRaisePass);

    setIsDetailOpen(false);
    setIsFunctionalOpen(false);
    setValidationError(null);
  }, [open, targetDateISO]);

  const handleStepWeight = (delta: number) => {
    triggerTapHaptic();
    setValidationError(null);
    const fallbackWeight = useWorkoutStore.getState().userProfile.weightKg;
    const current = parseOptionalFloat(weightDraft) ?? fallbackWeight;
    const next = Number(
      clamp(
        current + delta,
        BODY_CHECKIN_LIMITS.weightKg.min,
        BODY_CHECKIN_LIMITS.weightKg.max,
      ).toFixed(1),
    );
    setWeightDraft(next.toFixed(1));
  };

  const handleTogglePainArea = (area: JointPainArea) => {
    triggerTapHaptic();
    setValidationError(null);
    setPainMap((prev) => {
      if (prev[area]) {
        const { [area]: _removed, ...rest } = prev;
        return rest;
      }
      return {
        ...prev,
        [area]: { score: 2, note: '' },
      };
    });
  };

  const handleChangePainScore = (area: JointPainArea, nextScore: number) => {
    setValidationError(null);
    const safeScore = clamp(Math.round(nextScore), 0, 10);
    setPainMap((prev) => {
      const current = prev[area];
      if (!current) return prev;
      return {
        ...prev,
        [area]: { ...current, score: safeScore },
      };
    });
  };

  const handleChangePainNote = (area: JointPainArea, note: string) => {
    setPainMap((prev) => {
      const current = prev[area];
      if (!current) return prev;
      return {
        ...prev,
        [area]: { ...current, note },
      };
    });
  };

  const activePainAreas = JOINT_PAIN_AREA_ORDER.filter(
    (area) => painMap[area] !== undefined,
  );

  const hasDetailValues = Boolean(
    waistDraft.trim() ||
      bodyFatDraft.trim() ||
      skeletalMuscleDraft.trim() ||
      restingHrDraft.trim() ||
      sleepHoursDraft.trim() ||
      energyScore !== undefined ||
      sorenessScore !== undefined,
  );

  const hasFunctionalValues = Boolean(
    sidePlankLeftDraft.trim() ||
      sidePlankRightDraft.trim() ||
      conditioningScoreDraft.trim() ||
      conditioningLabelDraft.trim() ||
      deepSquatPass !== undefined ||
      straightLegRaisePass !== undefined,
  );

  const handleSave = () => {
    triggerTapHaptic();

    const weightCheck = validateOptionalNumericDraft(
      weightDraft,
      BODY_CHECKIN_LIMITS.weightKg.min,
      BODY_CHECKIN_LIMITS.weightKg.max,
      '체중',
      'kg',
    );
    if (!weightCheck.ok) {
      setValidationError(weightCheck.error);
      return;
    }

    const waistCheck = validateOptionalNumericDraft(
      waistDraft,
      BODY_CHECKIN_LIMITS.waistCm.min,
      BODY_CHECKIN_LIMITS.waistCm.max,
      '허리둘레',
      'cm',
    );
    if (!waistCheck.ok) {
      setIsDetailOpen(true);
      setValidationError(waistCheck.error);
      return;
    }

    const bodyFatCheck = validateOptionalNumericDraft(
      bodyFatDraft,
      BODY_CHECKIN_LIMITS.bodyFatPct.min,
      BODY_CHECKIN_LIMITS.bodyFatPct.max,
      '체지방률',
      '%',
    );
    if (!bodyFatCheck.ok) {
      setIsDetailOpen(true);
      setValidationError(bodyFatCheck.error);
      return;
    }

    const skeletalCheck = validateOptionalNumericDraft(
      skeletalMuscleDraft,
      BODY_CHECKIN_LIMITS.skeletalMuscleKg.min,
      BODY_CHECKIN_LIMITS.skeletalMuscleKg.max,
      '골격근량',
      'kg',
    );
    if (!skeletalCheck.ok) {
      setIsDetailOpen(true);
      setValidationError(skeletalCheck.error);
      return;
    }

    const rhrCheck = validateOptionalNumericDraft(
      restingHrDraft,
      BODY_CHECKIN_LIMITS.restingHrBpm.min,
      BODY_CHECKIN_LIMITS.restingHrBpm.max,
      '안정시 심박수',
      'bpm',
    );
    if (!rhrCheck.ok) {
      setIsDetailOpen(true);
      setValidationError(rhrCheck.error);
      return;
    }

    const sleepCheck = validateOptionalNumericDraft(
      sleepHoursDraft,
      BODY_CHECKIN_LIMITS.sleepHours.min,
      BODY_CHECKIN_LIMITS.sleepHours.max,
      '수면 시간',
      '시간',
    );
    if (!sleepCheck.ok) {
      setIsDetailOpen(true);
      setValidationError(sleepCheck.error);
      return;
    }

    const plankLeftCheck = validateOptionalNumericDraft(
      sidePlankLeftDraft,
      BODY_CHECKIN_LIMITS.sidePlankSec.min,
      BODY_CHECKIN_LIMITS.sidePlankSec.max,
      '사이드 플랭크 왼쪽 기록',
      '초',
    );
    if (!plankLeftCheck.ok) {
      setIsFunctionalOpen(true);
      setValidationError(plankLeftCheck.error);
      return;
    }

    const plankRightCheck = validateOptionalNumericDraft(
      sidePlankRightDraft,
      BODY_CHECKIN_LIMITS.sidePlankSec.min,
      BODY_CHECKIN_LIMITS.sidePlankSec.max,
      '사이드 플랭크 오른쪽 기록',
      '초',
    );
    if (!plankRightCheck.ok) {
      setIsFunctionalOpen(true);
      setValidationError(plankRightCheck.error);
      return;
    }

    const condCheck = validateOptionalNumericDraft(
      conditioningScoreDraft,
      BODY_CHECKIN_LIMITS.conditioningScore.min,
      BODY_CHECKIN_LIMITS.conditioningScore.max,
      '3분 컨디셔닝 기록',
      '',
    );
    if (!condCheck.ok) {
      setIsFunctionalOpen(true);
      setValidationError(condCheck.error);
      return;
    }

    const hasWeight = weightCheck.value !== undefined;
    const bodyCheckIn = {
      ...(hasWeight ? { weightKg: weightCheck.value, measuredFasted } : {}),
      ...(waistCheck.value !== undefined ? { waistCm: waistCheck.value } : {}),
      ...(bodyFatCheck.value !== undefined
        ? { bodyFatPct: bodyFatCheck.value }
        : {}),
      ...(skeletalCheck.value !== undefined
        ? { skeletalMuscleKg: skeletalCheck.value }
        : {}),
      ...(rhrCheck.value !== undefined
        ? { restingHrBpm: rhrCheck.value }
        : {}),
    };

    const readiness = {
      ...(sleepCheck.value !== undefined
        ? { sleepHours: sleepCheck.value }
        : {}),
      ...(energyScore !== undefined ? { energyScore } : {}),
      ...(sorenessScore !== undefined ? { sorenessScore } : {}),
    };

    const jointPain: JointPainEntry[] = activePainAreas.map((area) => {
      const item = painMap[area]!;
      const trimmedNote = item.note.trim();
      return {
        area,
        score: item.score,
        ...(trimmedNote ? { note: trimmedNote } : {}),
      };
    });

    const conditioningLabel = conditioningLabelDraft.trim();
    const functionalCheck = {
      ...(plankLeftCheck.value !== undefined
        ? { sidePlankLeftSec: plankLeftCheck.value }
        : {}),
      ...(plankRightCheck.value !== undefined
        ? { sidePlankRightSec: plankRightCheck.value }
        : {}),
      ...(condCheck.value !== undefined
        ? { conditioningScore: condCheck.value }
        : {}),
      ...(conditioningLabel ? { conditioningLabel } : {}),
      ...(deepSquatPass !== undefined ? { deepSquatPass } : {}),
      ...(straightLegRaisePass !== undefined ? { straightLegRaisePass } : {}),
    };

    const hasAnyInput =
      Object.keys(bodyCheckIn).length > 0 ||
      Object.keys(readiness).length > 0 ||
      jointPain.length > 0 ||
      Object.keys(functionalCheck).length > 0;

    if (!hasAnyInput) {
      setValidationError('체중이나 관절 상태 등 1개 이상 입력해 주세요');
      return;
    }

    const saved = saveBodyCheckIn({
      dateISO: targetDateISO,
      replace: true,
      ...(Object.keys(bodyCheckIn).length > 0 ? { bodyCheckIn } : {}),
      ...(Object.keys(readiness).length > 0 ? { readiness } : {}),
      jointPain,
      ...(Object.keys(functionalCheck).length > 0 ? { functionalCheck } : {}),
    });

    if (!saved) {
      setValidationError('체크인 날짜 형식을 확인하지 못했어요.');
      return;
    }

    setValidationError(null);
    onClose();
    showToast('오늘 신체 체크인을 저장했어요');

    if (isGitHubSyncConfigured(loadGitHubSyncConfig())) {
      void syncManager.pushPendingChanges();
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="오늘 신체 체크인"
      description="체중과 관절 상태만 먼저 15초 안에 남겨요"
    >
      <div className="space-y-6">
        <section aria-label="오늘 체중 입력" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="checkin-weight-kg"
              className="text-[14px] font-bold text-[#191F28]"
            >
              오늘 체중
            </label>
            <div className="flex items-center gap-2">
              {weightDraft.trim() !== '' ? (
                <button
                  type="button"
                  aria-label="체중 입력 비우기"
                  onClick={() => {
                    triggerTapHaptic();
                    setWeightDraft('');
                    setValidationError(null);
                  }}
                  className="inline-flex min-h-9 cursor-pointer items-center rounded-[10px] bg-[#F2F4F6] px-2.5 text-[12px] font-semibold text-[#4E5968] hover:bg-[#E5E8EB] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                >
                  비우기
                </button>
              ) : null}
              <span className="text-[12px] font-semibold text-[#6B7684] tabular-nums">
                {targetDateISO}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleStepWeight(-0.1)}
              aria-label="체중 0.1kg 감소"
              className="min-h-[56px] min-w-[64px] shrink-0 cursor-pointer rounded-[16px] bg-[#F2F4F6] px-3 text-[16px] font-bold text-[#191F28] tabular-nums hover:bg-[#E5E8EB] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              -0.1
            </button>

            <div className="flex min-h-[56px] min-w-0 flex-1 items-center justify-center rounded-[16px] bg-[#F2F4F6] px-3">
              <input
                id="checkin-weight-kg"
                type="number"
                inputMode="decimal"
                step="0.1"
                min={BODY_CHECKIN_LIMITS.weightKg.min}
                max={BODY_CHECKIN_LIMITS.weightKg.max}
                value={weightDraft}
                placeholder="미측정"
                onChange={(event) => {
                  setWeightDraft(event.target.value);
                  setValidationError(null);
                }}
                aria-label="오늘 체중 (kg)"
                className="w-full min-w-0 bg-transparent text-center text-[26px] font-bold tracking-tight text-[#191F28] tabular-nums placeholder:text-[18px] placeholder:font-semibold placeholder:text-[#6B7684] focus:outline-none"
              />
              <span className="shrink-0 pl-1 text-[15px] font-semibold text-[#4E5968]">
                kg
              </span>
            </div>

            <button
              type="button"
              onClick={() => handleStepWeight(0.1)}
              aria-label="체중 0.1kg 증가"
              className="min-h-[56px] min-w-[64px] shrink-0 cursor-pointer rounded-[16px] bg-[#F2F4F6] px-3 text-[16px] font-bold text-[#191F28] tabular-nums hover:bg-[#E5E8EB] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              +0.1
            </button>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={measuredFasted}
            onClick={() => {
              triggerTapHaptic();
              setMeasuredFasted((prev) => !prev);
            }}
            className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 rounded-[14px] bg-[#F8FAFC] px-4 py-2.5 text-left active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            <span className="text-[14px] font-semibold text-[#191F28]">
              공복 측정
            </span>
            <span
              aria-hidden="true"
              className={`inline-flex h-7 w-12 shrink-0 items-center rounded-full p-0.5 ${
                measuredFasted ? 'bg-[#1B64DA]' : 'bg-[#6B7684]'
              }`}
            >
              <span
                className={`h-6 w-6 rounded-full bg-white shadow-sm transition-transform duration-150 ${
                  measuredFasted ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </span>
          </button>
        </section>

        <section
          aria-label="관절 통증 체크"
          className="space-y-3 border-t border-[#F2F4F6] pt-5"
        >
          <div className="space-y-0.5">
            <h3 className="text-[15px] font-bold text-[#191F28]">관절 통증</h3>
            <p className="text-[13px] text-[#6B7684]">
              불편한 부위가 있으면 눌러서 0부터 10까지 점수를 남겨요
            </p>
          </div>

          <div
            role="group"
            aria-label="관절 부위 선택"
            className="flex flex-wrap gap-2"
          >
            {JOINT_PAIN_AREA_ORDER.map((area) => {
              const active = painMap[area];
              return (
                <button
                  key={area}
                  type="button"
                  aria-pressed={Boolean(active)}
                  onClick={() => handleTogglePainArea(area)}
                  className={`inline-flex min-h-12 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-4 text-[14px] font-bold tabular-nums active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                    active
                      ? 'bg-[#1B64DA] text-white hover:bg-[#1552B8]'
                      : 'bg-[#F2F4F6] text-[#4E5968] hover:bg-[#E5E8EB]'
                  }`}
                >
                  <span>{JOINT_PAIN_AREA_LABELS[area]}</span>
                  {active ? <span>{active.score}</span> : null}
                </button>
              );
            })}
          </div>

          {activePainAreas.length > 0 ? (
            <div className="space-y-3 pt-1">
              {activePainAreas.map((area) => {
                const entry = painMap[area]!;
                const safety = getJointPainSafetyLevel(entry.score);
                const areaLabel = JOINT_PAIN_AREA_LABELS[area];

                return (
                  <div
                    key={area}
                    className="space-y-3 rounded-[18px] bg-[#F8FAFC] p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[15px] font-bold text-[#191F28]">
                          {areaLabel}
                        </span>
                        <span className="text-[15px] font-bold text-[#191F28] tabular-nums">
                          NRS {entry.score}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[12px] font-bold ${SAFETY_BADGE_STYLES[safety]}`}
                        >
                          {JOINT_PAIN_SAFETY_LABELS[safety]}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleTogglePainArea(area)}
                        className="inline-flex min-h-11 cursor-pointer items-center rounded-[10px] px-3 text-[13px] font-semibold text-[#6B7684] hover:bg-[#E5E8EB] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                      >
                        해제
                      </button>
                    </div>

                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        aria-label={`${areaLabel} 통증 점수 1 감소`}
                        disabled={entry.score <= 0}
                        onClick={() => {
                          triggerTapHaptic();
                          handleChangePainScore(area, entry.score - 1);
                        }}
                        className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-[12px] bg-white text-[#191F28] shadow-[0_1px_2px_rgba(15,23,42,0.05)] disabled:opacity-40 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                      >
                        <Minus className="h-4 w-4" aria-hidden="true" />
                      </button>

                      <input
                        type="range"
                        min={0}
                        max={10}
                        step={1}
                        value={entry.score}
                        aria-label={`${areaLabel} 통증 NRS 점수`}
                        onChange={(event) =>
                          handleChangePainScore(
                            area,
                            Number(event.target.value),
                          )
                        }
                        className="h-2 min-w-0 flex-1 accent-[#1B64DA]"
                      />

                      <button
                        type="button"
                        aria-label={`${areaLabel} 통증 점수 1 증가`}
                        disabled={entry.score >= 10}
                        onClick={() => {
                          triggerTapHaptic();
                          handleChangePainScore(area, entry.score + 1);
                        }}
                        className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-[12px] bg-white text-[#191F28] shadow-[0_1px_2px_rgba(15,23,42,0.05)] disabled:opacity-40 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                      >
                        <Plus className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>

                    {safety === 'stop' ? (
                      <p className="rounded-[12px] bg-[#FFEBEE] px-3 py-2 text-[12px] font-semibold leading-relaxed text-[#C92A2A]">
                        NRS 6 이상이면 해당 동작 부하를 멈추고 전문 진료를 확인해 주세요.
                      </p>
                    ) : safety === 'modify' ? (
                      <p className="rounded-[12px] bg-[#FFF5E6] px-3 py-2 text-[12px] font-semibold leading-relaxed text-[#B45309]">
                        통증이 올라오지 않는 범위로 가동범위와 중량을 조절해 주세요.
                      </p>
                    ) : null}

                    <input
                      type="text"
                      value={entry.note}
                      maxLength={200}
                      onChange={(event) =>
                        handleChangePainNote(area, event.target.value)
                      }
                      aria-label={`${areaLabel} 통증 메모`}
                      placeholder="짧은 메모를 남길 수 있어요 (선택)"
                      className="min-h-12 w-full rounded-[12px] bg-white px-3.5 text-base text-[#191F28] placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                    />
                  </div>
                );
              })}
            </div>
          ) : null}
        </section>

        <section className="border-t border-[#F2F4F6] pt-3">
          <button
            type="button"
            aria-expanded={isDetailOpen}
            onClick={() => {
              triggerTapHaptic();
              setIsDetailOpen((prev) => !prev);
            }}
            className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 rounded-[14px] px-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            <span className="min-w-0 text-[15px] font-bold text-[#191F28]">
              허리둘레, 인바디, 심박수 더 적기
            </span>
            <span className="inline-flex shrink-0 items-center gap-1.5">
              {hasDetailValues ? (
                <span className="rounded-full bg-[#E8F3FF] px-2.5 py-0.5 text-[11px] font-bold text-[#1B64DA]">
                  입력됨
                </span>
              ) : null}
              <ChevronDown
                aria-hidden="true"
                className={`h-5 w-5 shrink-0 text-[#6B7684] transition-transform duration-150 ${
                  isDetailOpen ? 'rotate-180' : ''
                }`}
              />
            </span>
          </button>

          {isDetailOpen ? (
            <div className="mt-3 space-y-4 rounded-[18px] bg-[#F8FAFC] p-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label
                    htmlFor="checkin-waist-cm"
                    className="block text-[13px] font-semibold text-[#4E5968]"
                  >
                    허리둘레 (cm)
                  </label>
                  <input
                    id="checkin-waist-cm"
                    type="number"
                    inputMode="decimal"
                    step="0.1"
                    min={BODY_CHECKIN_LIMITS.waistCm.min}
                    max={BODY_CHECKIN_LIMITS.waistCm.max}
                    value={waistDraft}
                    onChange={(event) => {
                      setWaistDraft(event.target.value);
                      setValidationError(null);
                    }}
                    placeholder="예: 78.5"
                    className="min-h-12 w-full rounded-[12px] bg-white px-3 text-base text-[#191F28] tabular-nums placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="checkin-bodyfat-pct"
                    className="block text-[13px] font-semibold text-[#4E5968]"
                  >
                    체지방률 (%)
                  </label>
                  <input
                    id="checkin-bodyfat-pct"
                    type="number"
                    inputMode="decimal"
                    step="0.1"
                    min={BODY_CHECKIN_LIMITS.bodyFatPct.min}
                    max={BODY_CHECKIN_LIMITS.bodyFatPct.max}
                    value={bodyFatDraft}
                    onChange={(event) => {
                      setBodyFatDraft(event.target.value);
                      setValidationError(null);
                    }}
                    placeholder="예: 15.0"
                    className="min-h-12 w-full rounded-[12px] bg-white px-3 text-base text-[#191F28] tabular-nums placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="checkin-skeletal-kg"
                    className="block text-[13px] font-semibold text-[#4E5968]"
                  >
                    골격근량 (kg)
                  </label>
                  <input
                    id="checkin-skeletal-kg"
                    type="number"
                    inputMode="decimal"
                    step="0.1"
                    min={BODY_CHECKIN_LIMITS.skeletalMuscleKg.min}
                    max={BODY_CHECKIN_LIMITS.skeletalMuscleKg.max}
                    value={skeletalMuscleDraft}
                    onChange={(event) => {
                      setSkeletalMuscleDraft(event.target.value);
                      setValidationError(null);
                    }}
                    placeholder="예: 33.2"
                    className="min-h-12 w-full rounded-[12px] bg-white px-3 text-base text-[#191F28] tabular-nums placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="checkin-rhr-bpm"
                    className="block text-[13px] font-semibold text-[#4E5968]"
                  >
                    안정시 심박수 (bpm)
                  </label>
                  <input
                    id="checkin-rhr-bpm"
                    type="number"
                    inputMode="numeric"
                    step="1"
                    min={BODY_CHECKIN_LIMITS.restingHrBpm.min}
                    max={BODY_CHECKIN_LIMITS.restingHrBpm.max}
                    value={restingHrDraft}
                    onChange={(event) => {
                      setRestingHrDraft(event.target.value);
                      setValidationError(null);
                    }}
                    placeholder="예: 56"
                    className="min-h-12 w-full rounded-[12px] bg-white px-3 text-base text-[#191F28] tabular-nums placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="checkin-sleep-hours"
                  className="block text-[13px] font-semibold text-[#4E5968]"
                >
                  수면 시간 (시간)
                </label>
                <input
                  id="checkin-sleep-hours"
                  type="number"
                  inputMode="decimal"
                  step="0.5"
                  min={BODY_CHECKIN_LIMITS.sleepHours.min}
                  max={BODY_CHECKIN_LIMITS.sleepHours.max}
                  value={sleepHoursDraft}
                  onChange={(event) => {
                    setSleepHoursDraft(event.target.value);
                    setValidationError(null);
                  }}
                  placeholder="예: 7.5"
                  className="min-h-12 w-full rounded-[12px] bg-white px-3 text-base text-[#191F28] tabular-nums placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                />
              </div>

              <div className="space-y-1.5">
                <span className="block text-[13px] font-semibold text-[#4E5968]">
                  컨디션 (1 낮음, 5 최상)
                </span>
                <div
                  role="group"
                  aria-label="컨디션 점수 선택"
                  className="grid grid-cols-5 gap-1.5"
                >
                  {RATING_OPTIONS.map((score) => {
                    const selected = energyScore === score;
                    return (
                      <button
                        key={score}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          triggerTapHaptic();
                          setEnergyScore(selected ? undefined : score);
                          setValidationError(null);
                        }}
                        className={`min-h-12 cursor-pointer rounded-[12px] text-[15px] font-bold tabular-nums active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                          selected
                            ? 'bg-[#1B64DA] text-white'
                            : 'bg-white text-[#4E5968] hover:bg-[#E5E8EB]'
                        }`}
                      >
                        {score}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="block text-[13px] font-semibold text-[#4E5968]">
                  근육통 (1 없음, 5 심함)
                </span>
                <div
                  role="group"
                  aria-label="근육통 점수 선택"
                  className="grid grid-cols-5 gap-1.5"
                >
                  {RATING_OPTIONS.map((score) => {
                    const selected = sorenessScore === score;
                    return (
                      <button
                        key={score}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          triggerTapHaptic();
                          setSorenessScore(selected ? undefined : score);
                          setValidationError(null);
                        }}
                        className={`min-h-12 cursor-pointer rounded-[12px] text-[15px] font-bold tabular-nums active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                          selected
                            ? 'bg-[#1B64DA] text-white'
                            : 'bg-white text-[#4E5968] hover:bg-[#E5E8EB]'
                        }`}
                      >
                        {score}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : null}
        </section>

        <section className="border-t border-[#F2F4F6] pt-3">
          <button
            type="button"
            aria-expanded={isFunctionalOpen}
            onClick={() => {
              triggerTapHaptic();
              setIsFunctionalOpen((prev) => !prev);
            }}
            className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 rounded-[14px] px-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            <span className="min-w-0 text-[15px] font-bold text-[#191F28]">
              월 1회 기능성 체크
            </span>
            <span className="inline-flex shrink-0 items-center gap-1.5">
              {hasFunctionalValues ? (
                <span className="rounded-full bg-[#E8F3FF] px-2.5 py-0.5 text-[11px] font-bold text-[#1B64DA]">
                  입력됨
                </span>
              ) : null}
              <ChevronDown
                aria-hidden="true"
                className={`h-5 w-5 shrink-0 text-[#6B7684] transition-transform duration-150 ${
                  isFunctionalOpen ? 'rotate-180' : ''
                }`}
              />
            </span>
          </button>

          {isFunctionalOpen ? (
            <div className="mt-3 space-y-4 rounded-[18px] bg-[#F8FAFC] p-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label
                    htmlFor="checkin-plank-left"
                    className="block text-[13px] font-semibold text-[#4E5968]"
                  >
                    사이드 플랭크 좌 (초)
                  </label>
                  <input
                    id="checkin-plank-left"
                    type="number"
                    inputMode="numeric"
                    min={BODY_CHECKIN_LIMITS.sidePlankSec.min}
                    max={BODY_CHECKIN_LIMITS.sidePlankSec.max}
                    value={sidePlankLeftDraft}
                    onChange={(event) => {
                      setSidePlankLeftDraft(event.target.value);
                      setValidationError(null);
                    }}
                    placeholder="예: 65"
                    className="min-h-12 w-full rounded-[12px] bg-white px-3 text-base text-[#191F28] tabular-nums placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="checkin-plank-right"
                    className="block text-[13px] font-semibold text-[#4E5968]"
                  >
                    사이드 플랭크 우 (초)
                  </label>
                  <input
                    id="checkin-plank-right"
                    type="number"
                    inputMode="numeric"
                    min={BODY_CHECKIN_LIMITS.sidePlankSec.min}
                    max={BODY_CHECKIN_LIMITS.sidePlankSec.max}
                    value={sidePlankRightDraft}
                    onChange={(event) => {
                      setSidePlankRightDraft(event.target.value);
                      setValidationError(null);
                    }}
                    placeholder="예: 60"
                    className="min-h-12 w-full rounded-[12px] bg-white px-3 text-base text-[#191F28] tabular-nums placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label
                    htmlFor="checkin-cond-score"
                    className="block text-[13px] font-semibold text-[#4E5968]"
                  >
                    3분 컨디셔닝 기록
                  </label>
                  <input
                    id="checkin-cond-score"
                    type="number"
                    inputMode="decimal"
                    min={BODY_CHECKIN_LIMITS.conditioningScore.min}
                    max={BODY_CHECKIN_LIMITS.conditioningScore.max}
                    value={conditioningScoreDraft}
                    onChange={(event) => {
                      setConditioningScoreDraft(event.target.value);
                      setValidationError(null);
                    }}
                    placeholder="예: 45"
                    className="min-h-12 w-full rounded-[12px] bg-white px-3 text-base text-[#191F28] tabular-nums placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="checkin-cond-label"
                    className="block text-[13px] font-semibold text-[#4E5968]"
                  >
                    종목 이름
                  </label>
                  <input
                    id="checkin-cond-label"
                    type="text"
                    maxLength={80}
                    value={conditioningLabelDraft}
                    onChange={(event) => {
                      setConditioningLabelDraft(event.target.value);
                      setValidationError(null);
                    }}
                    placeholder="예: 버피 횟수"
                    className="min-h-12 w-full rounded-[12px] bg-white px-3 text-base text-[#191F28] placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                  />
                </div>
              </div>

              <div className="space-y-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-[#4E5968]">
                      딥스쿼트 자가 체크
                    </span>
                    <span className="text-[12px] font-semibold text-[#6B7684]">
                      {formatPassStatus(deepSquatPass)}
                    </span>
                  </div>
                  <div
                    role="group"
                    aria-label="딥스쿼트 자가 체크 선택"
                    className="grid grid-cols-2 gap-2"
                  >
                    <button
                      type="button"
                      aria-pressed={deepSquatPass === true}
                      onClick={() => {
                        triggerTapHaptic();
                        setDeepSquatPass((prev) =>
                          prev === true ? undefined : true,
                        );
                        setValidationError(null);
                      }}
                      className={`min-h-11 cursor-pointer rounded-[12px] px-3 text-[14px] font-bold active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                        deepSquatPass === true
                          ? 'bg-[#03B26C] text-white'
                          : 'bg-white text-[#4E5968] hover:bg-[#E5E8EB]'
                      }`}
                    >
                      통과
                    </button>
                    <button
                      type="button"
                      aria-pressed={deepSquatPass === false}
                      onClick={() => {
                        triggerTapHaptic();
                        setDeepSquatPass((prev) =>
                          prev === false ? undefined : false,
                        );
                        setValidationError(null);
                      }}
                      className={`min-h-11 cursor-pointer rounded-[12px] px-3 text-[14px] font-bold active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                        deepSquatPass === false
                          ? 'bg-[#FF9F0A] text-white'
                          : 'bg-white text-[#4E5968] hover:bg-[#E5E8EB]'
                      }`}
                    >
                      보완 필요
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-[#4E5968]">
                      직거상(ASLR) 자가 체크
                    </span>
                    <span className="text-[12px] font-semibold text-[#6B7684]">
                      {formatPassStatus(straightLegRaisePass)}
                    </span>
                  </div>
                  <div
                    role="group"
                    aria-label="직거상(ASLR) 자가 체크 선택"
                    className="grid grid-cols-2 gap-2"
                  >
                    <button
                      type="button"
                      aria-pressed={straightLegRaisePass === true}
                      onClick={() => {
                        triggerTapHaptic();
                        setStraightLegRaisePass((prev) =>
                          prev === true ? undefined : true,
                        );
                        setValidationError(null);
                      }}
                      className={`min-h-11 cursor-pointer rounded-[12px] px-3 text-[14px] font-bold active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                        straightLegRaisePass === true
                          ? 'bg-[#03B26C] text-white'
                          : 'bg-white text-[#4E5968] hover:bg-[#E5E8EB]'
                      }`}
                    >
                      통과
                    </button>
                    <button
                      type="button"
                      aria-pressed={straightLegRaisePass === false}
                      onClick={() => {
                        triggerTapHaptic();
                        setStraightLegRaisePass((prev) =>
                          prev === false ? undefined : false,
                        );
                        setValidationError(null);
                      }}
                      className={`min-h-11 cursor-pointer rounded-[12px] px-3 text-[14px] font-bold active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                        straightLegRaisePass === false
                          ? 'bg-[#FF9F0A] text-white'
                          : 'bg-white text-[#4E5968] hover:bg-[#E5E8EB]'
                      }`}
                    >
                      보완 필요
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </section>

        <div className="sticky bottom-0 -mx-5 space-y-2.5 border-t border-[#F2F4F6] bg-white/95 px-5 pt-3 pb-1 backdrop-blur-sm">
          {validationError ? (
            <p
              role="alert"
              className="rounded-[12px] bg-[#FFEBEE] px-3.5 py-2.5 text-[13px] font-semibold text-[#C92A2A]"
            >
              {validationError}
            </p>
          ) : null}

          <button
            type="button"
            onClick={handleSave}
            className="min-h-[56px] w-full cursor-pointer rounded-[18px] bg-[#1B64DA] px-5 text-[17px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            오늘 체크인 저장
          </button>
        </div>
      </div>
    </BottomSheet>
  );
}
