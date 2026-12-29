import {
  Activity,
  Loader2,
  Scale,
  Send,
  ShieldAlert,
  Sparkles,
  TrendingDown,
} from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import {
  BottomSheet,
  OverlayScrollArea,
  triggerHapticLight,
  triggerHapticSuccess,
} from '../../components/ui';
import { calculateBodyMetricsSummary } from '../../domain/body-metrics';
import {
  CYCLE_PHASE_META,
  getMesocycleProgress,
  type CyclePhaseId,
} from '../../domain/mesocycle';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';
import { extractDynamicJointPainRecords } from '../a2ui/dynamic-form-validator';
import {
  persistV3EntityToLocalHub,
  sendCoachChatMessage,
  useElapsedSeconds,
} from './chat-service';

export interface CycleConsultViewProps {
  open: boolean;
  onClose: () => void;
  onNavigateCoach?: () => void;
}

interface StrategyOption {
  id: string;
  title: string;
  description: string;
  recommended?: boolean;
  phase: CyclePhaseId;
  weeks: number;
  prompt: string;
}

const QUICK_QUESTIONS = [
  '무릎 통증 대체 운동 알려줘',
  '단백질 섭취량 늘려야 할까?',
  '상체 볼륨 루틴 추천해줘',
] as const;

export function CycleConsultView({
  open,
  onClose,
  onNavigateCoach,
}: CycleConsultViewProps) {
  const activeCycle = useWorkoutStore((s) => s.activeCycle);
  const userProfile = useWorkoutStore((s) => s.userProfile);
  const trainingGoal = useWorkoutStore((s) => s.trainingGoal);
  const bodyCheckInLogs = useWorkoutStore((s) => s.bodyCheckInLogs);
  const weightLogs = useWorkoutStore((s) => s.weightLogs);
  const dynamicFormSchemas = useWorkoutStore((s) => s.dynamicFormSchemas);
  const dynamicRecords = useWorkoutStore((s) => s.dynamicRecords);
  const startManualCycle = useWorkoutStore((s) => s.startManualCycle);

  const [selectedStrategyId, setSelectedStrategyId] = useState<string>('keep');
  const [questionDraft, setQuestionDraft] = useState('');
  const [sendingStrategyId, setSendingStrategyId] = useState<string | null>(
    null,
  );
  const [isSendingQuestion, setIsSendingQuestion] = useState(false);
  const [sendingStartedAtMs, setSendingStartedAtMs] = useState<number | null>(
    null,
  );
  const isSendingAny = sendingStrategyId !== null || isSendingQuestion;
  const sendingElapsed = useElapsedSeconds(
    isSendingAny ? sendingStartedAtMs : null,
  );
  const todayISO = getLocalTodayIso();

  const metrics = useMemo(() => {
    const dynPain = extractDynamicJointPainRecords(
      dynamicFormSchemas,
      dynamicRecords,
    );
    return calculateBodyMetricsSummary({
      referenceDateISO: todayISO,
      userProfile,
      trainingGoal,
      bodyCheckInLogs,
      weightLogs,
      dynamicJointPain: dynPain,
    });
  }, [
    todayISO,
    userProfile,
    trainingGoal,
    bodyCheckInLogs,
    weightLogs,
    dynamicFormSchemas,
    dynamicRecords,
  ]);

  const progress = activeCycle
    ? getMesocycleProgress(activeCycle, todayISO)
    : null;
  const activePhaseLabel = activeCycle
    ? CYCLE_PHASE_META[activeCycle.phase].label
    : '사이클 미설정';

  const topPain = useMemo(() => {
    const all = [
      ...metrics.jointPain14d.areas.map((a) => ({
        label: a.label,
        maxScore: a.maxScore,
      })),
      ...(metrics.jointPain14d.customAreas ?? []).map((a) => ({
        label: a.label,
        maxScore: a.maxScore,
      })),
    ];
    if (all.length === 0) return null;
    all.sort((a, b) => b.maxScore - a.maxScore);
    return all[0] ?? null;
  }, [metrics.jointPain14d]);

  const strategies: readonly StrategyOption[] = [
    {
      id: 'keep',
      title: activeCycle
        ? `현재 ${activePhaseLabel} 유지하기`
        : '감량 근보존 사이클 시작하기',
      description: activeCycle
        ? `${progress?.currentWeek ?? 1}주차 페이스를 유지하면서 관절 부하가 큰 동작만 가볍게 조절해요.`
        : '주간 감량 페이스를 유지하면서 관절 부하가 큰 동작만 가볍게 조절해요.',
      recommended: true,
      phase: activeCycle ? activeCycle.phase : 'cut_retention',
      weeks: activeCycle ? activeCycle.plannedWeeks : 4,
      prompt: activeCycle
        ? `현재 ${activePhaseLabel} ${progress?.currentWeek ?? 1}주차 방향을 유지하면서 관절 부담만 줄이는 세부 조정을 잡아줘`
        : '감량 근보존 1주차 방향을 시작하면서 관절 부담만 줄이는 세부 조정을 잡아줘',
    },
    {
      id: 'upper_focus',
      title: '관절 부담 줄이고 상체 볼륨 강화',
      description:
        '불편한 부위 굴곡 동작을 줄이고 등, 어깨, 가슴 볼륨을 탄탄하게 늘려요.',
      phase: 'hypertrophy',
      weeks: 5,
      prompt: '관절 부담을 줄이고 상체 볼륨을 강화하는 근비대 사이클로 전환하고 싶어',
    },
    {
      id: 'recovery',
      title: '회복 및 유지기 전환',
      description:
        '관절과 컨디션 회복을 우선으로 2주간 유지 칼로리와 가벼운 강도로 전환해요.',
      phase: 'resensitization_recovery',
      weeks: 2,
      prompt: '2주간 관절 회복과 유지기 칼로리 중심으로 사이클을 전환해줘',
    },
  ];

  const handleSelectStrategy = async (strategy: StrategyOption) => {
    if (isSendingAny) return;
    triggerHapticSuccess();
    setSelectedStrategyId(strategy.id);
    setSendingStrategyId(strategy.id);
    setSendingStartedAtMs(Date.now());
    try {
      const keepExistingCycle = strategy.id === 'keep' && Boolean(activeCycle);
      if (!keepExistingCycle) {
        const created = startManualCycle(
          strategy.phase,
          strategy.weeks,
          strategy.title,
        );
        if (created) {
          persistV3EntityToLocalHub('active_cycle', 'current', created);
        }
      }
      const sent = await sendCoachChatMessage({
        text: strategy.prompt,
        dateISO: todayISO,
        contextHint: `cycle_consult:${strategy.phase}`,
      });
      if (!sent) {
        toast.error(
          keepExistingCycle
            ? 'AI 코치에게 메시지를 보내지 못했어요'
            : '사이클은 변경했지만 AI 코치에게 메시지를 보내지 못했어요',
        );
        return;
      }
      toast.success(
        keepExistingCycle
          ? `${strategy.title} 방향을 코치에게 전달했어요`
          : `${strategy.title} 방향을 반영하고 코치에게 전달했어요`,
      );
      onClose();
      onNavigateCoach?.();
    } finally {
      setSendingStrategyId(null);
      setSendingStartedAtMs(null);
    }
  };

  const handleSendQuestion = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || isSendingAny) return;
    triggerHapticLight();
    setIsSendingQuestion(true);
    setSendingStartedAtMs(Date.now());
    try {
      const sent = await sendCoachChatMessage({
        text: trimmed,
        dateISO: todayISO,
        contextHint: 'cycle_consult',
      });
      if (!sent) {
        return;
      }
      setQuestionDraft('');
      toast.success('AI 코치에게 사이클 상담 질문을 보냈어요');
      onClose();
      onNavigateCoach?.();
    } finally {
      setIsSendingQuestion(false);
      setSendingStartedAtMs(null);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void handleSendQuestion(questionDraft);
  };

  const progressPct = progress
    ? Math.min(100, Math.round((progress.currentWeek / progress.plannedWeeks) * 100))
    : 0;

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="AI 사이클 방향 상담"
      description="현재 체중과 관절 컨디션을 바탕으로 다음 블록 방향을 결정해요"
    >
      <div className="space-y-4 pb-2">
        <section
          aria-label="현재 사이클 요약"
          className="space-y-3 rounded-[20px] bg-[#F2F4F6] p-4"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="inline-flex items-center gap-1 rounded-full bg-[#E8F3FF] px-2.5 py-0.5 text-[11px] font-bold text-[#0064FF]">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                <span>진행 중인 사이클</span>
              </span>
              <h3 className="mt-1.5 text-[17px] font-bold text-[#191F28]">
                {activePhaseLabel}
              </h3>
            </div>
            <span className="shrink-0 whitespace-nowrap text-[14px] font-bold text-[#0064FF] tabular-nums">
              {progress
                ? `${progress.currentWeek}주차 / ${progress.plannedWeeks}주`
                : '시작 전'}
            </span>
          </div>

          <div className="h-2 w-full overflow-hidden rounded-full bg-[#E8F3FF]">
            <div
              className="h-full rounded-full bg-[#0064FF] transition-transform duration-300"
              style={{ width: `${Math.max(10, progressPct)}%` }}
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="flex items-center gap-2.5 rounded-[14px] bg-white p-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[#E8F3FF] text-[#0064FF]">
                <Scale className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-[#6B7684]">현재 체중</p>
                <p className="truncate text-[14px] font-bold text-[#191F28] tabular-nums">
                  {metrics.weightTrend.sevenDayAvgKg}kg
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2.5 rounded-[14px] bg-[#FFF4E5]/70 p-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-white text-[#D97706]">
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-[#92400E]">관절 상태</p>
                <p className="truncate text-[14px] font-bold text-[#B45309] tabular-nums">
                  {topPain
                    ? `${topPain.label} NRS ${topPain.maxScore}`
                    : '통증 없음'}
                </p>
              </div>
            </div>
          </div>
        </section>

        <section aria-label="추천 방향 선택" className="space-y-2.5">
          <p className="text-[13px] font-bold text-[#4E5968]">
            원하는 방향을 누르면 사이클에 반영하고 AI 코치와 세부 조정을 이어가요
          </p>

          {strategies.map((item) => {
            const isSelected = selectedStrategyId === item.id;
            const isSendingThis = sendingStrategyId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={isSendingAny}
                onClick={() => void handleSelectStrategy(item)}
                className={`w-full cursor-pointer rounded-[18px] border p-4 text-left transition-colors active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-70 ${
                  isSelected
                    ? 'border-[#0064FF] bg-[#E8F3FF]/35'
                    : 'border-[#E5E8EB] bg-white hover:border-[#3182F6]'
                }`}
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {isSendingThis ? (
                      <Loader2
                        className="h-4 w-4 shrink-0 animate-spin text-[#0064FF]"
                        aria-hidden="true"
                      />
                    ) : item.id === 'keep' ? (
                      <TrendingDown className="h-4 w-4 text-[#0064FF]" aria-hidden="true" />
                    ) : (
                      <Activity className="h-4 w-4 text-[#4E5968]" aria-hidden="true" />
                    )}
                    <span className="text-[15px] font-bold text-[#191F28]">
                      {isSendingThis
                        ? `AI 코치에게 전달 중 (${sendingElapsed}초)`
                        : item.title}
                    </span>
                  </div>
                  {item.recommended && !isSendingThis ? (
                    <span className="shrink-0 whitespace-nowrap rounded-full bg-[#E8F3FF] px-2 py-0.5 text-[11px] font-bold text-[#0064FF]">
                      추천
                    </span>
                  ) : null}
                </div>
                <p className="text-[13px] leading-relaxed text-[#6B7684]">
                  {item.description}
                </p>
              </button>
            );
          })}
        </section>

        <div className="space-y-2.5 border-t border-[#F2F4F6] pt-3">
          <OverlayScrollArea
            orientation="horizontal"
            wheelHorizontal={true}
            className="w-full"
            contentClassName="flex items-center gap-1.5 pb-1"
          >
            {QUICK_QUESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                disabled={isSendingAny}
                onClick={() => void handleSendQuestion(q)}
                className="shrink-0 cursor-pointer whitespace-nowrap rounded-full bg-[#F2F4F6] px-3 py-1.5 text-[12px] font-semibold text-[#4E5968] transition-colors hover:bg-[#E8F3FF] hover:text-[#0064FF] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {q}
              </button>
            ))}
          </OverlayScrollArea>

          <form onSubmit={handleSubmit} className="flex items-center gap-2">
            <input
              type="text"
              value={questionDraft}
              onChange={(event) => setQuestionDraft(event.target.value)}
              placeholder="AI 코치에게 궁금한 점을 물어보세요"
              aria-label="사이클 상담 질문 입력"
              className="min-h-12 min-w-0 flex-1 rounded-[14px] bg-[#F2F4F6] px-4 text-[14px] text-[#191F28] placeholder:text-[#8B95A1] focus:bg-white focus:outline-2 focus:outline-[#0064FF]"
            />
            <button
              type="submit"
              disabled={!questionDraft.trim() || isSendingAny}
              aria-label="상담 질문 전송"
              className="inline-flex h-12 w-12 shrink-0 cursor-pointer items-center justify-center rounded-[14px] bg-[#0064FF] text-white transition-colors hover:bg-[#1B64DA] disabled:opacity-40"
            >
              {isSendingQuestion ? (
                <Loader2
                  className="h-4 w-4 animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <Send className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </form>
        </div>
      </div>
    </BottomSheet>
  );
}
