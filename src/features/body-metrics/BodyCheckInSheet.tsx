import type { DynamicFieldValue } from '@liftlog/sync-protocol';
import {
  Activity,
  FileText,
  Ruler,
  Scale,
  Sparkles,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  BottomSheet,
  NrsScale,
  NumberStepper,
  SegmentedChoice,
  ToggleSwitch,
  triggerHapticSuccess,
  type SegmentedChoiceOption,
} from '../../components/ui';
import {
  BODY_CHECKIN_LIMITS,
  WHTR_STATUS_LABELS,
  classifyWhtr,
  type JointPainEntry,
} from '../../domain/body-metrics';
import {
  isGitHubSyncConfigured,
  loadGitHubSyncConfig,
} from '../../services/github-sync-storage';
import { syncManager } from '../../services/sync-manager';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';
import { A2UISurfaceSlot, validateDynamicFormValues } from '../a2ui';

export interface BodyCheckInSheetProps {
  open: boolean;
  onClose: () => void;
  dateISO?: string;
}

const FATIGUE_OPTIONS: readonly SegmentedChoiceOption[] = [
  { value: '5', label: '가뿐해요' },
  { value: '4', label: '보통이에요' },
  { value: '2', label: '조금 피곤해요' },
  { value: '1', label: '많이 지쳤어요' },
];

function formatKoreanDateShort(dateISO: string): string {
  const [, month, day] = dateISO.split('-').map(Number);
  if (!month || !day) return dateISO;
  return `${month}월 ${day}일`;
}

export function BodyCheckInSheet({
  open,
  onClose,
  dateISO,
}: BodyCheckInSheetProps) {
  const targetDateISO = dateISO ?? getLocalTodayIso();
  const userProfile = useWorkoutStore((s) => s.userProfile);
  const bodyCheckInLogs = useWorkoutStore((s) => s.bodyCheckInLogs);
  const checkinSurface = useWorkoutStore(
    (s) => s.a2uiSurfaces.checkin_form ?? null,
  );
  const hiddenSurfaceIds = useWorkoutStore((s) => s.hiddenA2uiSurfaceIds);
  const dynamicFormSchemas = useWorkoutStore((s) => s.dynamicFormSchemas);
  const dynamicRecords = useWorkoutStore((s) => s.dynamicRecords);
  const saveBodyCheckIn = useWorkoutStore((s) => s.saveBodyCheckIn);
  const saveDynamicRecord = useWorkoutStore((s) => s.saveDynamicRecord);

  const [weightKg, setWeightKg] = useState<number | null>(null);
  const [measuredFasted, setMeasuredFasted] = useState<boolean>(true);
  const [waistCm, setWaistCm] = useState<number | null>(null);
  const [kneePainScore, setKneePainScore] = useState<number>(0);
  const [fatigueChoice, setFatigueChoice] = useState<string>('4');
  const [memo, setMemo] = useState<string>('');
  const [validationError, setValidationError] = useState<string | null>(null);

  const [dynamicDraftValues, setDynamicDraftValues] = useState<
    Record<string, DynamicFieldValue | undefined>
  >({});
  const [dynamicErrors, setDynamicErrors] = useState<Record<string, string>>({});

  const activeDynamicSchema = useMemo(() => {
    if (!checkinSurface || hiddenSurfaceIds.includes('checkin_form')) {
      return null;
    }
    if (!checkinSurface.schemaId) return null;
    return dynamicFormSchemas[checkinSurface.schemaId] ?? null;
  }, [checkinSurface, hiddenSurfaceIds, dynamicFormSchemas]);

  const previousWeightKg = useMemo(() => {
    const prevLogs = Object.values(bodyCheckInLogs)
      .filter(
        (log) =>
          log.dateISO < targetDateISO &&
          typeof log.bodyCheckIn?.weightKg === 'number',
      )
      .sort((a, b) => b.dateISO.localeCompare(a.dateISO));
    return prevLogs[0]?.bodyCheckIn?.weightKg ?? null;
  }, [bodyCheckInLogs, targetDateISO]);

  useEffect(() => {
    if (!open) return;
    const existing = bodyCheckInLogs[targetDateISO];
    const latestLoggedWeight = Object.values(bodyCheckInLogs)
      .filter((entry) => typeof entry.bodyCheckIn?.weightKg === 'number')
      .sort((a, b) => a.dateISO.localeCompare(b.dateISO))
      .pop()?.bodyCheckIn?.weightKg;

    const initialWeight = existing
      ? (existing.bodyCheckIn?.weightKg ?? null)
      : (latestLoggedWeight ?? userProfile.weightKg);

    setWeightKg(initialWeight);
    setMeasuredFasted(existing?.bodyCheckIn?.measuredFasted ?? true);
    setWaistCm(existing?.bodyCheckIn?.waistCm ?? null);

    const existingKnee = existing?.jointPain.find((p) => p.area === 'knee');
    setKneePainScore(existingKnee?.score ?? 0);
    setMemo(existing?.note ?? existingKnee?.note ?? '');

    const energy = existing?.readiness?.energyScore;
    if (energy === 5 || energy === 4 || energy === 2 || energy === 1) {
      setFatigueChoice(String(energy));
    } else if (energy === 3) {
      setFatigueChoice('4');
    } else {
      setFatigueChoice('4');
    }

    setValidationError(null);
    setDynamicErrors({});
  }, [open, targetDateISO]);

  const weightDiffBadge = useMemo(() => {
    if (weightKg === null || previousWeightKg === null) return null;
    const diff = Number((weightKg - previousWeightKg).toFixed(1));
    const sign = diff > 0 ? '+' : '';
    return `이전 대비 ${sign}${diff.toFixed(1)}kg`;
  }, [weightKg, previousWeightKg]);

  const liveWhtrBadge = useMemo(() => {
    if (waistCm === null || userProfile.heightCm <= 0) return null;
    const ratio = Number((waistCm / userProfile.heightCm).toFixed(2));
    const status = classifyWhtr(ratio);
    return `WHtR ${ratio.toFixed(2)} ${WHTR_STATUS_LABELS[status]}`;
  }, [waistCm, userProfile.heightCm]);

  const handleSave = () => {
    setValidationError(null);
    setDynamicErrors({});

    let validatedDynamicValues: Record<string, DynamicFieldValue> | null = null;
    if (activeDynamicSchema) {
      const validation = validateDynamicFormValues(
        activeDynamicSchema,
        dynamicDraftValues,
      );
      if (!validation.ok) {
        setDynamicErrors(validation.errors);
        setValidationError('추가된 체크인 항목을 확인해 주세요');
        return;
      }
      if (Object.keys(validation.values).length > 0) {
        validatedDynamicValues = validation.values;
      }
    }

    const existing = bodyCheckInLogs[targetDateISO];
    const preservedOtherPain: JointPainEntry[] = (existing?.jointPain ?? []).filter(
      (item) => item.area !== 'knee',
    );
    const trimmedMemo = memo.trim().slice(0, 300);
    const kneeNote = trimmedMemo.slice(0, 200);
    const nextJointPain: JointPainEntry[] = [
      ...preservedOtherPain,
      ...(kneePainScore > 0
        ? [
            {
              area: 'knee' as const,
              score: kneePainScore,
              ...(kneeNote ? { note: kneeNote } : {}),
            },
          ]
        : []),
    ];

    const preservedBodyFields = {
      ...(existing?.bodyCheckIn?.bodyFatPct !== undefined
        ? { bodyFatPct: existing.bodyCheckIn.bodyFatPct }
        : {}),
      ...(existing?.bodyCheckIn?.skeletalMuscleKg !== undefined
        ? { skeletalMuscleKg: existing.bodyCheckIn.skeletalMuscleKg }
        : {}),
      ...(existing?.bodyCheckIn?.restingHrBpm !== undefined
        ? { restingHrBpm: existing.bodyCheckIn.restingHrBpm }
        : {}),
    };

    const bodyCheckIn = {
      ...preservedBodyFields,
      ...(weightKg !== null ? { weightKg, measuredFasted } : {}),
      ...(waistCm !== null ? { waistCm } : {}),
    };

    const parsedEnergy = Number(fatigueChoice);
    const energyScore =
      parsedEnergy === 1 ||
      parsedEnergy === 2 ||
      parsedEnergy === 4 ||
      parsedEnergy === 5
        ? parsedEnergy
        : 4;

    const savedCore = saveBodyCheckIn({
      dateISO: targetDateISO,
      replace: true,
      ...(Object.keys(bodyCheckIn).length > 0 ? { bodyCheckIn } : {}),
      readiness: {
        ...(existing?.readiness ?? {}),
        energyScore,
      },
      jointPain: nextJointPain,
      ...(existing?.functionalCheck
        ? { functionalCheck: existing.functionalCheck }
        : {}),
      note: trimmedMemo,
    });

    if (!savedCore) {
      setValidationError('체크인 날짜 형식을 확인하지 못했어요');
      return;
    }

    if (activeDynamicSchema && validatedDynamicValues) {
      const existingDynamicRecord = dynamicRecords.find(
        (rec) =>
          rec.schemaId === activeDynamicSchema.schemaId &&
          rec.dateISO === targetDateISO,
      );
      const savedDynamic = saveDynamicRecord({
        ...(existingDynamicRecord?.recordId
          ? { recordId: existingDynamicRecord.recordId }
          : {}),
        schemaId: activeDynamicSchema.schemaId,
        schemaVersion: activeDynamicSchema.version,
        dateISO: targetDateISO,
        recordedAt: new Date().toISOString(),
        values: validatedDynamicValues,
        ...(trimmedMemo ? { note: trimmedMemo } : {}),
      });
      if (!savedDynamic) {
        setValidationError('추가 항목을 저장하지 못했어요');
        return;
      }
    }

    triggerHapticSuccess();
    toast.success('신체 체크인을 저장하고 AI에 반영했어요');
    onClose();

    if (isGitHubSyncConfigured(loadGitHubSyncConfig())) {
      void syncManager.pushPendingChanges();
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="신체 체크인"
      description="오늘 컨디션과 관절 상태를 남기면 AI 코칭에 바로 반영돼요"
    >
      <div className="space-y-4 pb-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div>
            <p className="text-[12px] font-semibold text-[#6B7684]">오늘의 기록</p>
            <p className="text-[18px] font-bold text-[#191F28] tabular-nums">
              {formatKoreanDateShort(targetDateISO)}
            </p>
          </div>
          <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-[#E8F3FF] px-3 py-1 text-[12px] font-bold text-[#0064FF]">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>AI 코칭 연동</span>
          </span>
        </div>

        <section
          aria-label="체중 입력"
          className="space-y-3 rounded-[20px] border border-[#E5E8EB]/70 bg-white p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] bg-[#E8F3FF] text-[#0064FF]">
                <Scale className="h-4 w-4" aria-hidden="true" />
              </span>
              <h3 className="text-[15px] font-bold text-[#191F28]">체중</h3>
            </div>
            {weightDiffBadge ? (
              <span className="whitespace-nowrap rounded-full bg-[#E8F3FF] px-2.5 py-0.5 text-[11px] font-bold text-[#0064FF] tabular-nums">
                {weightDiffBadge}
              </span>
            ) : null}
          </div>

          <NumberStepper
            label="오늘 체중 (kg)"
            value={weightKg}
            step={0.1}
            min={BODY_CHECKIN_LIMITS.weightKg.min}
            max={BODY_CHECKIN_LIMITS.weightKg.max}
            unit="kg"
            allowDecimal
            directInput
            placeholder="미측정"
            onChange={(val) => setWeightKg(val)}
            onClear={() => setWeightKg(null)}
          />

          <ToggleSwitch
            label="공복 측정"
            checked={measuredFasted}
            onChange={setMeasuredFasted}
          />
        </section>

        <section
          aria-label="허리둘레 입력"
          className="space-y-3 rounded-[20px] border border-[#E5E8EB]/70 bg-white p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] bg-[#E8F3FF] text-[#0064FF]">
                <Ruler className="h-4 w-4" aria-hidden="true" />
              </span>
              <h3 className="text-[15px] font-bold text-[#191F28]">허리둘레</h3>
            </div>
            {liveWhtrBadge ? (
              <span className="whitespace-nowrap rounded-full bg-[#E8F3FF] px-2.5 py-0.5 text-[11px] font-bold text-[#0064FF] tabular-nums">
                {liveWhtrBadge}
              </span>
            ) : null}
          </div>

          <NumberStepper
            label="허리둘레 (cm)"
            value={waistCm}
            step={0.5}
            min={BODY_CHECKIN_LIMITS.waistCm.min}
            max={BODY_CHECKIN_LIMITS.waistCm.max}
            unit="cm"
            allowDecimal
            directInput
            placeholder="미측정"
            onChange={(val) => setWaistCm(val)}
            onClear={() => setWaistCm(null)}
          />
        </section>

        <section
          aria-label="관절 및 컨디션 체크"
          className="space-y-4 rounded-[20px] border border-[#E5E8EB]/70 bg-white p-4"
        >
          <div className="flex items-center gap-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] bg-[#E8F3FF] text-[#0064FF]">
              <Activity className="h-4 w-4" aria-hidden="true" />
            </span>
            <h3 className="text-[15px] font-bold text-[#191F28]">
              관절 및 컨디션 체크
            </h3>
          </div>

          <NrsScale
            label="무릎 통증 (NRS)"
            value={kneePainScore}
            onChange={setKneePainScore}
          />

          <div className="h-px bg-[#F2F4F6]" />

          <SegmentedChoice
            label="전신 피로도"
            options={FATIGUE_OPTIONS}
            value={fatigueChoice}
            columns={2}
            onChange={(val) => {
              if (typeof val === 'string') setFatigueChoice(val);
            }}
          />
        </section>

        {/* A2UI Dynamic Check-in Form Slot */}
        <A2UISurfaceSlot
          surfaceId="checkin_form"
          dateISO={targetDateISO}
          hideSubmitButtons={true}
          externalErrors={dynamicErrors}
          onValuesChange={(values) => {
            setDynamicDraftValues(values);
            if (Object.keys(dynamicErrors).length > 0) {
              setDynamicErrors({});
            }
          }}
        />

        <section
          aria-label="메모 입력"
          className="space-y-2 rounded-[20px] border border-[#E5E8EB]/70 bg-white p-4"
        >
          <div className="flex items-center gap-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] bg-[#E8F3FF] text-[#0064FF]">
              <FileText className="h-4 w-4" aria-hidden="true" />
            </span>
            <label
              htmlFor="checkin-memo-textarea"
              className="text-[15px] font-bold text-[#191F28]"
            >
              메모
            </label>
          </div>
          <textarea
            id="checkin-memo-textarea"
            rows={3}
            value={memo}
            onChange={(event) => setMemo(event.target.value)}
            placeholder="컨디션이나 특이사항을 간단히 적어보세요"
            className="w-full resize-none rounded-[14px] bg-[#F2F4F6] px-3.5 py-2.5 text-[14px] text-[#191F28] placeholder:text-[#8B95A1] focus:bg-white focus:outline-2 focus:outline-[#0064FF]"
          />
        </section>

        {validationError ? (
          <p
            role="alert"
            className="rounded-[14px] bg-[#FEE2E2] px-4 py-3 text-[13px] font-semibold text-[#B91C1C]"
          >
            {validationError}
          </p>
        ) : null}

        <button
          type="button"
          onClick={handleSave}
          className="flex min-h-[52px] w-full cursor-pointer items-center justify-center whitespace-nowrap rounded-[16px] bg-[#0064FF] px-5 text-[15px] font-bold text-white transition-colors hover:bg-[#1B64DA] active:scale-[0.98]"
        >
          체크인 저장하고 AI 반영하기
        </button>
      </div>
    </BottomSheet>
  );
}
