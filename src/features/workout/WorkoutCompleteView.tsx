import {
  CheckCircle2,
  Clock,
  Dumbbell,
  ShieldCheck,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { OverlayScrollArea, triggerHapticLight } from '../../components/ui';
import { useWorkoutStore } from '../../store/workout-store';
import { A2UISurfaceSlot } from '../a2ui';
import {
  persistV3EntityToLocalHub,
  sendCoachChatMessage,
} from '../coach/chat-service';
import type { CompletedDynamicWorkoutResult } from './DynamicWorkoutSession';

export interface WorkoutCompleteViewProps {
  result: CompletedDynamicWorkoutResult;
  onBackHome: () => void;
}

const CONDITION_CHIPS = [
  '매우 좋음',
  '적당함',
  '조금 피곤함',
  '근육통 있음',
] as const;

export function WorkoutCompleteView({
  result,
  onBackHome,
}: WorkoutCompleteViewProps) {
  const updateLatestWorkoutNote = useWorkoutStore(
    (s) => s.updateLatestWorkoutNote,
  );
  const [selectedCondition, setSelectedCondition] = useState<string | null>(
    null,
  );

  const handleSelectCondition = (chip: string) => {
    triggerHapticLight();
    setSelectedCondition(chip);
    updateLatestWorkoutNote(result.sessionId, `운동 후 컨디션: ${chip}`);
    const updatedSession = useWorkoutStore
      .getState()
      .weightLogs.find((item) => item.id === result.sessionId);
    if (updatedSession) {
      persistV3EntityToLocalHub(
        'workout_session',
        updatedSession.id,
        updatedSession,
        updatedSession.updatedAt,
      );
    }
    toast.success(`운동 후 컨디션(${chip})을 기록했어요`);
  };

  return (
    <div
      role="region"
      aria-label="운동 완료 및 AI 피드백"
      className="fixed inset-0 z-50 flex flex-col bg-[#F2F4F6] text-[#191F28]"
    >
      <OverlayScrollArea
        orientation="vertical"
        className="min-h-0 flex-1"
        contentClassName="px-4 pt-[calc(1.25rem+env(safe-area-inset-top,0px))] pb-28"
      >
        <div className="mx-auto w-full max-w-lg space-y-5">
          <section className="space-y-2">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-[#E8F3FF] px-3 py-1 text-[13px] font-bold text-[#0064FF]">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              <span>오늘의 운동 완료!</span>
            </div>
            <h1 className="text-[26px] font-bold tracking-tight text-[#191F28]">
              오늘도 목표를 달성했어요
            </h1>
            <p className="text-[14px] text-[#6B7684]">
              꾸준한 기록이 더 강한 내일을 만들어요.
            </p>
          </section>

          <section aria-label="운동 요약" className="grid grid-cols-3 gap-2.5">
            <div className="space-y-2 rounded-[20px] bg-white p-4 shadow-[0_2px_10px_rgba(25,31,40,0.04)]">
              <div className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] bg-[#E8F3FF] text-[#0064FF]">
                <Clock className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <p className="text-[11px] font-semibold text-[#6B7684]">
                  총 운동 시간
                </p>
                <p className="mt-0.5 text-[18px] font-bold text-[#191F28] tabular-nums">
                  {result.durationMinutes}분
                </p>
              </div>
            </div>

            <div className="space-y-2 rounded-[20px] bg-white p-4 shadow-[0_2px_10px_rgba(25,31,40,0.04)]">
              <div className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] bg-[#E8F3FF] text-[#0064FF]">
                <Dumbbell className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <p className="text-[11px] font-semibold text-[#6B7684]">
                  총 볼륨
                </p>
                <p className="mt-0.5 text-[18px] font-bold text-[#191F28] tabular-nums">
                  {result.tonnageKg.toLocaleString()} kg
                </p>
              </div>
            </div>

            <div className="space-y-2 rounded-[20px] bg-white p-4 shadow-[0_2px_10px_rgba(25,31,40,0.04)]">
              <div className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] bg-[#E8F3FF] text-[#0064FF]">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <p className="text-[11px] font-semibold text-[#6B7684]">
                  완료 종목
                </p>
                <p className="mt-0.5 text-[18px] font-bold text-[#191F28] tabular-nums">
                  {result.completedExercises}/{result.totalExercises}
                </p>
              </div>
            </div>
          </section>

          <section
            aria-label="AI 코치 피드백"
            className="space-y-3.5 rounded-[20px] bg-white p-5 shadow-[0_2px_10px_rgba(25,31,40,0.04)]"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="inline-flex h-9 w-9 items-center justify-center rounded-[12px] bg-[#E8F3FF] text-[#0064FF]">
                  <Sparkles className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-[16px] font-bold text-[#191F28]">
                    AI 코치 피드백
                  </h2>
                  <p className="text-[12px] text-[#6B7684]">오늘의 루틴 분석</p>
                </div>
              </div>
              <span className="shrink-0 whitespace-nowrap rounded-full bg-[#F2F4F6] px-2.5 py-1 text-[11px] font-bold text-[#4E5968]">
                {result.title}
              </span>
            </div>

            <div className="space-y-2 rounded-[14px] bg-[#F2F4F6] p-4 text-[14px] leading-relaxed text-[#191F28]">
              <p>{result.reason}</p>
              {result.topSetHighlight ? (
                <p>
                  특히{' '}
                  <strong className="text-[#0064FF] tabular-nums">
                    {result.topSetHighlight}
                  </strong>{' '}
                  세트가 탄탄하게 마무리됐어요.
                </p>
              ) : (
                <p>오늘 총 {result.completedSets}세트를 안전하게 완료했어요.</p>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-[#E8F3FF] px-3 py-1 text-[12px] font-bold text-[#0064FF]">
                <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />
                <span>적정 강도 유지</span>
              </span>
              {result.safetyBadges.map((badge) => (
                <span
                  key={badge}
                  className="inline-flex items-center gap-1 rounded-full bg-[#F2F4F6] px-3 py-1 text-[12px] font-semibold text-[#4E5968]"
                >
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{badge}</span>
                </span>
              ))}
            </div>
          </section>

          <section
            aria-label="운동 후 컨디션 확인"
            className="space-y-3 rounded-[20px] bg-white p-5 shadow-[0_2px_10px_rgba(25,31,40,0.04)]"
          >
            <p className="text-[15px] font-bold text-[#191F28]">
              오늘 운동 후 컨디션은 어떤가요?
            </p>
            <div className="flex flex-wrap gap-2">
              {CONDITION_CHIPS.map((chip) => {
                const isSelected = selectedCondition === chip;
                return (
                  <button
                    key={chip}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => handleSelectCondition(chip)}
                    className={`cursor-pointer whitespace-nowrap rounded-full px-3.5 py-2 text-[13px] font-bold transition-colors ${
                      isSelected
                        ? 'bg-[#E8F3FF] text-[#0064FF]'
                        : 'bg-[#F2F4F6] text-[#4E5968] hover:bg-[#E5E8EB]'
                    }`}
                  >
                    {chip}
                  </button>
                );
              })}
            </div>
          </section>

          <A2UISurfaceSlot
            surfaceId="workout_feedback"
            dateISO={result.dateISO}
            onSendChatIntent={(text) =>
              void sendCoachChatMessage({ text, dateISO: result.dateISO })
            }
          />
        </div>
      </OverlayScrollArea>

      <div className="fixed inset-x-0 bottom-0 z-40 bg-[#F2F4F6]/95 px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] backdrop-blur-sm">
        <div className="mx-auto w-full max-w-lg">
          <button
            type="button"
            onClick={onBackHome}
            className="flex min-h-[52px] w-full cursor-pointer items-center justify-center whitespace-nowrap rounded-[16px] bg-[#0064FF] px-5 text-[15px] font-bold text-white transition-colors hover:bg-[#1B64DA] active:scale-[0.98]"
          >
            오늘 홈으로 돌아가기
          </button>
        </div>
      </div>
    </div>
  );
}
