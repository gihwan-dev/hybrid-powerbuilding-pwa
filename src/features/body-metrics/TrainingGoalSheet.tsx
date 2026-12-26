import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BottomSheet, showToast } from '../../components/ui';
import {
  BENCHMARK_SEX_LABELS,
  PREFERRED_BLOCK_WEEKS_OPTIONS,
  TRAINING_GOAL_META,
  TRAINING_GOAL_PRIMARY_ORDER,
  type BenchmarkSex,
  type PreferredBlockWeeks,
  type TrainingGoalPrimary,
} from '../../domain/body-metrics';
import { MUSCLE_GROUP_LABELS } from '../../domain/routine-model-a';
import type { MuscleGroupId } from '../../domain/types';
import { MUSCLE_GROUP_ORDER } from '../../domain/volume-engine';
import { useSoundHaptics } from '../../hooks/useSoundHaptics';
import {
  isGitHubSyncConfigured,
  loadGitHubSyncConfig,
} from '../../services/github-sync-storage';
import { syncManager } from '../../services/sync-manager';
import { useWorkoutStore } from '../../store/workout-store';

export interface TrainingGoalSheetProps {
  open: boolean;
  onClose: () => void;
}

const BENCHMARK_SEX_OPTIONS: readonly BenchmarkSex[] = ['male', 'female'];

export function TrainingGoalSheet({ open, onClose }: TrainingGoalSheetProps) {
  const updateTrainingGoal = useWorkoutStore((s) => s.updateTrainingGoal);

  const { triggerTapHaptic } = useSoundHaptics();

  const [primary, setPrimary] = useState<TrainingGoalPrimary>(
    () => useWorkoutStore.getState().trainingGoal.primary,
  );
  const [focusMuscles, setFocusMuscles] = useState<MuscleGroupId[]>(
    () => [...useWorkoutStore.getState().trainingGoal.focusMuscles],
  );
  const [sexForBenchmarks, setSexForBenchmarks] = useState<BenchmarkSex>(
    () => useWorkoutStore.getState().trainingGoal.sexForBenchmarks,
  );
  const [preferredBlockWeeks, setPreferredBlockWeeks] =
    useState<PreferredBlockWeeks>(
      () => useWorkoutStore.getState().trainingGoal.preferredBlockWeeks,
    );

  useEffect(() => {
    if (!open) return;
    const current = useWorkoutStore.getState().trainingGoal;
    setPrimary(current.primary);
    setFocusMuscles([...current.focusMuscles]);
    setSexForBenchmarks(current.sexForBenchmarks);
    setPreferredBlockWeeks(current.preferredBlockWeeks);
  }, [open]);

  const handleToggleMuscle = (muscle: MuscleGroupId) => {
    triggerTapHaptic();
    setFocusMuscles((prev) => {
      if (prev.includes(muscle)) {
        return prev.filter((item) => item !== muscle);
      }
      if (prev.length >= 2) {
        return prev;
      }
      return [...prev, muscle];
    });
  };

  const handleSave = () => {
    triggerTapHaptic();
    updateTrainingGoal({
      primary,
      focusMuscles,
      sexForBenchmarks,
      preferredBlockWeeks,
    });
    onClose();
    showToast(`${TRAINING_GOAL_META[primary].label} 목적으로 저장했어요`);

    if (isGitHubSyncConfigured(loadGitHubSyncConfig())) {
      void syncManager.pushPendingChanges();
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="훈련 목적 설정"
      description="지금 집중할 목표와 우선 부위를 고르면 지표 기준에 바로 반영해요"
    >
      <div className="space-y-6">
        <section aria-label="주 훈련 목적 선택" className="space-y-2.5">
          <h3 className="text-[15px] font-bold text-[#191F28]">
            지금 가장 중요한 목적
          </h3>

          <div className="space-y-2">
            {TRAINING_GOAL_PRIMARY_ORDER.map((goalKey) => {
              const meta = TRAINING_GOAL_META[goalKey];
              const isSelected = primary === goalKey;
              return (
                <button
                  key={goalKey}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => {
                    triggerTapHaptic();
                    setPrimary(goalKey);
                  }}
                  className={`flex min-h-[64px] w-full cursor-pointer items-center justify-between gap-3 rounded-[16px] px-4 py-3 text-left active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                    isSelected
                      ? 'bg-[#E8F3FF] ring-2 ring-[#1B64DA]'
                      : 'bg-[#F2F4F6] hover:bg-[#E5E8EB]'
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <p
                      className={`text-[15px] font-bold ${
                        isSelected ? 'text-[#1B64DA]' : 'text-[#191F28]'
                      }`}
                    >
                      {meta.label}
                    </p>
                    <p className="text-[13px] leading-snug text-[#4E5968]">
                      {meta.description}
                    </p>
                  </div>
                  {isSelected ? (
                    <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#1B64DA] text-white">
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </section>

        <section
          aria-label="우선 집중 부위 선택"
          className="space-y-2.5 border-t border-[#F2F4F6] pt-5"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[15px] font-bold text-[#191F28]">
              우선 집중 부위
            </h3>
            <span className="text-[13px] font-semibold text-[#6B7684] tabular-nums">
              최대 2개 ({focusMuscles.length}/2)
            </span>
          </div>

          <div
            role="group"
            aria-label="집중 부위 선택"
            className="flex flex-wrap gap-2"
          >
            {MUSCLE_GROUP_ORDER.map((muscle) => {
              const isSelected = focusMuscles.includes(muscle);
              const isDisabled = !isSelected && focusMuscles.length >= 2;
              return (
                <button
                  key={muscle}
                  type="button"
                  aria-pressed={isSelected}
                  disabled={isDisabled}
                  onClick={() => handleToggleMuscle(muscle)}
                  className={`inline-flex min-h-12 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-4 text-[14px] font-bold active:scale-[0.97] transition-transform duration-150 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                    isSelected
                      ? 'bg-[#1B64DA] text-white hover:bg-[#1552B8]'
                      : 'bg-[#F2F4F6] text-[#4E5968] hover:bg-[#E5E8EB]'
                  }`}
                >
                  {isSelected ? (
                    <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : null}
                  <span>{MUSCLE_GROUP_LABELS[muscle]}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section
          aria-label="상대 근력 기준선 성별"
          className="space-y-2.5 border-t border-[#F2F4F6] pt-5"
        >
          <div className="space-y-0.5">
            <h3 className="text-[15px] font-bold text-[#191F28]">
              상대 근력 기준선
            </h3>
            <p className="text-[13px] text-[#6B7684]">
              4대 리프트 체중 대비 티어 계산에 사용해요
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {BENCHMARK_SEX_OPTIONS.map((sex) => {
              const isSelected = sexForBenchmarks === sex;
              return (
                <button
                  key={sex}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => {
                    triggerTapHaptic();
                    setSexForBenchmarks(sex);
                  }}
                  className={`min-h-12 cursor-pointer rounded-[14px] px-4 text-[15px] font-bold active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                    isSelected
                      ? 'bg-[#1B64DA] text-white hover:bg-[#1552B8]'
                      : 'bg-[#F2F4F6] text-[#4E5968] hover:bg-[#E5E8EB]'
                  }`}
                >
                  {BENCHMARK_SEX_LABELS[sex]} 기준
                </button>
              );
            })}
          </div>
        </section>

        <section
          aria-label="선호 블록 길이 선택"
          className="space-y-2.5 border-t border-[#F2F4F6] pt-5"
        >
          <h3 className="text-[15px] font-bold text-[#191F28]">
            선호 블록 길이
          </h3>

          <div className="grid grid-cols-3 gap-2">
            {PREFERRED_BLOCK_WEEKS_OPTIONS.map((weeks) => {
              const isSelected = preferredBlockWeeks === weeks;
              return (
                <button
                  key={weeks}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => {
                    triggerTapHaptic();
                    setPreferredBlockWeeks(weeks);
                  }}
                  className={`min-h-12 cursor-pointer rounded-[14px] px-3 text-[15px] font-bold tabular-nums active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                    isSelected
                      ? 'bg-[#1B64DA] text-white hover:bg-[#1552B8]'
                      : 'bg-[#F2F4F6] text-[#4E5968] hover:bg-[#E5E8EB]'
                  }`}
                >
                  {weeks}주
                </button>
              );
            })}
          </div>
        </section>

        <div className="pt-1">
          <button
            type="button"
            onClick={handleSave}
            className="min-h-[56px] w-full cursor-pointer rounded-[18px] bg-[#1B64DA] px-5 text-[17px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            목적 저장하기
          </button>
        </div>
      </div>
    </BottomSheet>
  );
}
