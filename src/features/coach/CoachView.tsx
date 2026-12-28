import {
  Check,
  MessageSquare,
  RefreshCw,
  Scale,
  Send,
  Settings,
  Target,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { showToast } from '../../components/ui';
import {
  COACH_CONDITION_TAGS,
  type CoachRequest,
} from '../../domain/ai-coach';
import { TRAINING_GOAL_META } from '../../domain/body-metrics';
import {
  CYCLE_PHASE_META,
  isCycleProposalActive,
  type CyclePhaseId,
} from '../../domain/mesocycle';
import { useIsDesktop } from '../../hooks/useIsDesktop';
import { useSoundHaptics } from '../../hooks/useSoundHaptics';
import {
  isGitHubSyncConfigured,
  loadGitHubSyncConfig,
} from '../../services/github-sync-storage';
import {
  relaySyncManager,
  useRelaySyncUiStore,
} from '../../services/relay-sync-manager';
import { syncManager, useSyncUiStore } from '../../services/sync-manager';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';
import { BodyCheckInSheet, TrainingGoalSheet } from '../body-metrics';
import {
  CycleProposalCard,
  CycleStatusCard,
  CycleSwitchSheet,
} from '../mesocycle';

export interface CoachViewProps {
  onOpenSettings: () => void;
}

const MAX_RECENT_REQUESTS = 10;

function formatLocalTimestamp(iso: string | null): string {
  if (!iso) return '시간 정보 없음';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '시간 정보 없음';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

function summarizeRequest(request: CoachRequest): string {
  const parts: string[] = [];
  if (request.tags.length > 0) {
    parts.push(request.tags.join(', '));
  }
  if (request.note.trim().length > 0) {
    parts.push(request.note.trim());
  }
  return parts.join(' / ');
}

export function CoachView({ onOpenSettings }: CoachViewProps) {
  const aiCoachReport = useWorkoutStore((s) => s.aiCoachReport);
  const coachRequests = useWorkoutStore((s) => s.coachRequests);
  const syncMeta = useWorkoutStore((s) => s.syncMeta);
  const trainingGoal = useWorkoutStore((s) => s.trainingGoal);
  const bodyCheckInLogs = useWorkoutStore((s) => s.bodyCheckInLogs);
  const activeCycle = useWorkoutStore((s) => s.activeCycle);
  const cycleHistory = useWorkoutStore((s) => s.cycleHistory);
  const dismissedCycleProposalIds = useWorkoutStore(
    (s) => s.dismissedCycleProposalIds,
  );
  const acceptCycleProposal = useWorkoutStore((s) => s.acceptCycleProposal);
  const dismissCycleProposal = useWorkoutStore((s) => s.dismissCycleProposal);
  const addCoachRequest = useWorkoutStore((s) => s.addCoachRequest);
  const removeCoachRequest = useWorkoutStore((s) => s.removeCoachRequest);

  const isGitHubSyncing = useSyncUiStore((s) => s.isSyncing);
  const configVersion = useSyncUiStore((s) => s.configVersion);
  const isRelayPaired = useRelaySyncUiStore((s) => s.isPaired);
  const isRelaySyncing = useRelaySyncUiStore((s) => s.isSyncing);
  const isSyncing = isGitHubSyncing || isRelaySyncing;

  const isDesktop = useIsDesktop();
  const { triggerTapHaptic } = useSoundHaptics();

  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [noteDraft, setNoteDraft] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isBodyCheckInOpen, setIsBodyCheckInOpen] = useState(false);
  const [isGoalSheetOpen, setIsGoalSheetOpen] = useState(false);
  const [isCycleSheetOpen, setIsCycleSheetOpen] = useState(false);
  const [submitFeedback, setSubmitFeedback] = useState<{
    tone: 'success' | 'pending';
    text: string;
  } | null>(null);
  const todayISO = getLocalTodayIso();

  const activeProposal = useMemo(() => {
    const proposal = aiCoachReport?.cycleProposal;
    if (
      !isCycleProposalActive(
        proposal,
        dismissedCycleProposalIds,
        activeCycle,
        todayISO,
        cycleHistory,
      )
    ) {
      return null;
    }
    return proposal ?? null;
  }, [
    aiCoachReport,
    dismissedCycleProposalIds,
    activeCycle,
    todayISO,
    cycleHistory,
  ]);

  const handleAcceptProposal = (
    chosenPhase?: CyclePhaseId,
    customWeeks?: number,
  ) => {
    if (!activeProposal) return;
    triggerTapHaptic();
    const created = acceptCycleProposal(activeProposal, chosenPhase, customWeeks);
    if (!created) return;
    showToast(
      `${CYCLE_PHASE_META[created.phase].label} ${created.plannedWeeks}주 사이클을 시작했어요`,
    );
    if (isGitHubSyncConfigured(loadGitHubSyncConfig())) {
      void syncManager.pushPendingChanges();
    }
  };

  const handleDismissProposal = (proposalId: string) => {
    triggerTapHaptic();
    dismissCycleProposal(proposalId);
    showToast('현재 사이클을 그대로 유지해요');
    if (isGitHubSyncConfigured(loadGitHubSyncConfig())) {
      void syncManager.pushPendingChanges();
    }
  };

  const isSyncConfigured = useMemo(() => {
    void configVersion;
    return isRelayPaired || isGitHubSyncConfigured(loadGitHubSyncConfig());
  }, [configVersion, isRelayPaired, syncMeta.lastPullAt, syncMeta.lastPushAt]);

  const sortedRecentRequests = useMemo(() => {
    return [...coachRequests]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, MAX_RECENT_REQUESTS);
  }, [coachRequests]);

  const requestById = useMemo(() => {
    const map = new Map<string, CoachRequest>();
    for (const item of coachRequests) {
      map.set(item.id, item);
    }
    return map;
  }, [coachRequests]);

  const handledIdSet = useMemo(
    () => new Set(aiCoachReport?.handledRequestIds ?? []),
    [aiCoachReport],
  );

  const pendingRequestDateSet = useMemo(
    () => new Set(syncMeta.pendingRequestDates),
    [syncMeta.pendingRequestDates],
  );

  const canSubmit =
    (selectedTags.length > 0 || noteDraft.trim().length > 0) && !isSubmitting;

  const handleToggleTag = (tag: string) => {
    triggerTapHaptic();
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag],
    );
  };

  const handleRefreshSync = async () => {
    triggerTapHaptic();
    if (isRelayPaired) {
      const result = await relaySyncManager.syncNow();
      if (result.ok) {
        if (result.aiCoachUpdated) {
          showToast('최신 AI 코칭 리포트를 불러왔어요');
        } else {
          showToast('허브 동기화를 마쳤어요');
        }
      } else {
        showToast(result.error ?? '동기화를 완료하지 못했어요');
      }
      return;
    }

    if (!isGitHubSyncConfigured(loadGitHubSyncConfig())) {
      onOpenSettings();
      return;
    }

    const result = await syncManager.syncNow();
    if (result.ok) {
      if (result.pull.coachStatus === 'loaded') {
        showToast('최신 AI 코칭 리포트를 불러왔어요');
      } else {
        showToast('동기화를 마쳤어요. 아직 도착한 코칭 리포트는 없어요');
      }
    } else {
      showToast(result.error ?? '동기화를 완료하지 못했어요');
    }
  };

  const handleSubmitRequest = async () => {
    if (!canSubmit) return;
    triggerTapHaptic();

    const todayISO = getLocalTodayIso();
    const created = addCoachRequest({
      dateISO: todayISO,
      tags: selectedTags,
      note: noteDraft,
    });
    if (!created) return;

    setSelectedTags([]);
    setNoteDraft('');

    if (isRelayPaired) {
      setIsSubmitting(true);
      try {
        const syncResult = await relaySyncManager.syncNow();
        if (syncResult.ok) {
          setSubmitFeedback({
            tone: 'success',
            text: '요청을 저장하고 데스크톱 허브로 전달했어요.',
          });
          showToast('코치에게 요청을 전달했어요');
        } else {
          setSubmitFeedback({
            tone: 'pending',
            text: '기기에 먼저 저장했어요. 온라인이 되면 허브로 자동 전달돼요.',
          });
          showToast('기기에 저장했어요. 나중에 자동으로 전달돼요');
        }
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    const configuredNow = isGitHubSyncConfigured(loadGitHubSyncConfig());
    if (!configuredNow) {
      setSubmitFeedback({
        tone: 'pending',
        text: '기기에 저장했어요. GitHub 동기화를 연결하면 코치에게 전달돼요.',
      });
      showToast('요청을 기기에 저장했어요');
      return;
    }

    setIsSubmitting(true);
    try {
      const pushResult = await syncManager.pushPendingChanges();
      if (pushResult.ok) {
        setSubmitFeedback({
          tone: 'success',
          text: '요청을 저장하고 GitHub 데이터 저장소에 전달했어요.',
        });
        showToast('코치에게 요청을 전달했어요');
      } else {
        setSubmitFeedback({
          tone: 'pending',
          text: '기기에 먼저 저장했어요. 온라인이 되면 자동으로 전달돼요.',
        });
        showToast('기기에 저장했어요. 나중에 자동으로 전달돼요');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteRequest = async (requestId: string) => {
    triggerTapHaptic();
    removeCoachRequest(requestId);
    showToast('남긴 요청을 삭제했어요');

    if (isGitHubSyncConfigured(loadGitHubSyncConfig())) {
      await syncManager.pushPendingChanges();
    }
  };

  return (
    <main className="mx-auto w-full max-w-md space-y-4 px-4 pt-[calc(0.75rem+env(safe-area-inset-top,0px))] pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))] lg:max-w-6xl lg:space-y-6 lg:px-8 lg:py-8">
      <header className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-[22px] font-bold tracking-tight text-[#191F28] lg:text-[26px]">
            AI 코치
          </h1>
          <p className="mt-0.5 text-[13px] font-medium text-[#4E5968]">
            최신 코칭 리포트를 확인하고 다음 훈련 요청을 남길 수 있어요
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={isSyncing}
            onClick={() => void handleRefreshSync()}
            aria-label="코칭 리포트 새로고침"
            className="inline-flex min-h-12 min-w-12 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-white px-3.5 text-[13px] font-bold text-[#191F28] shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-[#E5E8EB]/60 disabled:opacity-50 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            <RefreshCw
              className={`h-4 w-4 shrink-0 text-[#1B64DA] ${isSyncing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span className="whitespace-nowrap">새로고침</span>
          </button>

          {!isDesktop ? (
            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="설정 열기"
              className="inline-flex min-h-12 min-w-12 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-[#4E5968] shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-[#E5E8EB]/60 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              <Settings className="h-5 w-5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </header>

      <div className="space-y-4 lg:grid lg:grid-cols-12 lg:items-start lg:gap-6 lg:space-y-0">
        <div className="space-y-4 lg:col-span-7">

      <section
        aria-label="코치 참고용 신체 체크인 및 목적"
        className="flex flex-wrap items-center gap-2"
      >
        <button
          type="button"
          onClick={() => {
            triggerTapHaptic();
            setIsBodyCheckInOpen(true);
          }}
          className="inline-flex min-h-12 min-w-[168px] flex-1 cursor-pointer items-center justify-between gap-2 rounded-[16px] bg-white px-3.5 text-[13px] font-bold text-[#191F28] shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-[#F8FAFC] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <Scale
              className="h-4 w-4 shrink-0 text-[#1B64DA]"
              aria-hidden="true"
            />
            <span className="truncate">신체 체크인</span>
          </span>
          <span
            className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold ${
              bodyCheckInLogs[todayISO]
                ? 'bg-[#E8FAF0] text-[#027A48]'
                : 'bg-[#E8F3FF] text-[#1B64DA]'
            }`}
          >
            {bodyCheckInLogs[todayISO] ? '오늘 완료' : '기록하기'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            triggerTapHaptic();
            setIsGoalSheetOpen(true);
          }}
          className="inline-flex min-h-12 max-w-full min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-[16px] bg-white px-3 text-[13px] font-bold text-[#4E5968] shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-[#F8FAFC] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
        >
          <Target
            className="h-4 w-4 shrink-0 text-[#1B64DA]"
            aria-hidden="true"
          />
          <span className="truncate">
            {TRAINING_GOAL_META[trainingGoal.primary].label}
          </span>
        </button>
      </section>

      {activeProposal ? (
        <CycleProposalCard
          key={activeProposal.proposalId}
          proposal={activeProposal}
          onAccept={handleAcceptProposal}
          onDismiss={handleDismissProposal}
        />
      ) : null}

      <CycleStatusCard
        activeCycle={activeCycle}
        todayISO={todayISO}
        historyCount={cycleHistory.length}
        onOpenSwitchSheet={() => {
          triggerTapHaptic();
          setIsCycleSheetOpen(true);
        }}
      />

      <section
        aria-label="최신 AI 코칭 리포트"
        className="rounded-[24px] bg-white p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-5"
      >
        {aiCoachReport ? (
          <>
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {aiCoachReport.basedOnLogDate ? (
                  <span className="inline-flex items-center rounded-full bg-[#E8F3FF] px-3 py-1 text-[12px] font-bold text-[#1B64DA] tabular-nums">
                    기준 기록 {aiCoachReport.basedOnLogDate}
                  </span>
                ) : null}
                <span className="text-[12px] font-semibold text-[#6B7684] tabular-nums">
                  생성 {formatLocalTimestamp(aiCoachReport.generatedAt)}
                </span>
              </div>

              <h2 className="text-[18px] font-bold leading-snug tracking-tight text-[#191F28]">
                {aiCoachReport.headline}
              </h2>
            </div>

            <div className="space-y-3">
              <div className="rounded-[16px] bg-[#F8FAFC] p-4 space-y-1">
                <h3 className="text-[13px] font-bold text-[#1B64DA]">
                  운동 분석
                </h3>
                <p className="text-[14px] leading-relaxed text-[#191F28]">
                  {aiCoachReport.sections.training}
                </p>
              </div>

              <div className="rounded-[16px] bg-[#F8FAFC] p-4 space-y-1">
                <h3 className="text-[13px] font-bold text-[#1B64DA]">
                  회복 상태
                </h3>
                <p className="text-[14px] leading-relaxed text-[#191F28]">
                  {aiCoachReport.sections.recovery}
                </p>
              </div>

              {aiCoachReport.sections.nutrition?.trim() ? (
                <div className="rounded-[16px] bg-[#F8FAFC] p-4 space-y-1">
                  <h3 className="text-[13px] font-bold text-[#1B64DA]">
                    식단 피드백
                  </h3>
                  <p className="text-[14px] leading-relaxed text-[#191F28]">
                    {aiCoachReport.sections.nutrition}
                  </p>
                </div>
              ) : null}

              <div className="rounded-[16px] bg-[#F8FAFC] p-4 space-y-1">
                <h3 className="text-[13px] font-bold text-[#1B64DA]">
                  다음 세션 전략
                </h3>
                <p className="text-[14px] leading-relaxed text-[#191F28]">
                  {aiCoachReport.sections.nextFocus}
                </p>
              </div>
            </div>

            {aiCoachReport.actionItems.length > 0 ? (
              <div className="space-y-2.5 border-t border-[#F2F4F6] pt-4">
                <h3 className="text-[15px] font-bold text-[#191F28]">
                  실행 포인트
                </h3>
                <ol className="space-y-2">
                  {aiCoachReport.actionItems.map((item, index) => (
                    <li
                      key={`${index}-${item}`}
                      className="flex items-start gap-2.5 text-[14px] leading-relaxed text-[#191F28]"
                    >
                      <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#E8F3FF] text-[12px] font-bold text-[#1B64DA] tabular-nums">
                        {index + 1}
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ol>
              </div>
            ) : null}

            {aiCoachReport.replyToRequests.length > 0 ? (
              <div className="space-y-3 border-t border-[#F2F4F6] pt-4">
                <div className="flex items-center gap-1.5">
                  <MessageSquare
                    className="h-4 w-4 shrink-0 text-[#1B64DA]"
                    aria-hidden="true"
                  />
                  <h3 className="text-[15px] font-bold text-[#191F28]">
                    남긴 요청에 대한 코치 답변
                  </h3>
                </div>

                <div className="space-y-2.5">
                  {aiCoachReport.replyToRequests.map((reply) => {
                    const matched = requestById.get(reply.requestId);
                    return (
                      <div
                        key={reply.requestId}
                        className="rounded-[16px] bg-[#E8F3FF]/60 p-4 space-y-2"
                      >
                        {matched ? (
                          <div className="space-y-1">
                            <p className="text-[12px] font-semibold text-[#4E5968] tabular-nums">
                              내 요청 ({matched.dateISO})
                            </p>
                            <p className="text-[13px] font-semibold text-[#191F28]">
                              {summarizeRequest(matched)}
                            </p>
                          </div>
                        ) : null}
                        <p className="text-[14px] leading-relaxed text-[#191F28]">
                          {reply.answer}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <h2 className="text-[17px] font-bold text-[#191F28]">
                {isSyncConfigured
                  ? '아직 도착한 코칭 리포트가 없어요'
                  : '아직 코칭 리포트가 없어요'}
              </h2>
              <p className="text-[14px] leading-relaxed text-[#4E5968]">
                {isSyncConfigured
                  ? '정기 AI 점검이 완료되면 여기에서 최신 운동과 회복 리포트를 볼 수 있어요.'
                  : 'GitHub 데이터 저장소를 연결하면 최신 AI 코칭 리포트를 자동으로 불러와요.'}
              </p>
              {syncMeta.lastAiCoachStatus === 'error' && syncMeta.lastError ? (
                <p
                  role="alert"
                  className="rounded-[12px] bg-[#FFEBEE] px-3.5 py-2.5 text-[13px] font-semibold text-[#C92A2A]"
                >
                  {syncMeta.lastError}
                </p>
              ) : null}
            </div>

            {isSyncConfigured ? (
              <button
                type="button"
                disabled={isSyncing}
                onClick={() => void handleRefreshSync()}
                className="inline-flex min-h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-[14px] bg-[#1B64DA] px-4 text-[15px] font-bold text-white hover:bg-[#1552B8] disabled:opacity-50 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
              >
                <RefreshCw
                  className={`h-4 w-4 shrink-0 ${isSyncing ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>지금 동기화</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex min-h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-[14px] bg-[#1B64DA] px-4 text-[15px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
              >
                <Settings className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>GitHub 동기화 설정</span>
              </button>
            )}
          </div>
        )}
      </section>

        </div>

        <div className="space-y-4 lg:col-span-5">
      <section
        aria-label="코치에게 상태와 요청 남기기"
        className="rounded-[24px] bg-white p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-5"
      >
        <div className="space-y-1">
          <h2 className="text-[17px] font-bold text-[#191F28]">
            코치에게 상태와 요청 남기기
          </h2>
          <p className="text-[13px] leading-relaxed text-[#4E5968]">
            운동 강도와 루틴 조정에 참고할 컨디션이나 요청을 남겨 주세요.
          </p>
        </div>

        <div className="flex flex-wrap gap-2" role="group" aria-label="컨디션 태그">
          {COACH_CONDITION_TAGS.map((tag) => {
            const isSelected = selectedTags.includes(tag);
            return (
              <button
                key={tag}
                type="button"
                aria-pressed={isSelected}
                onClick={() => handleToggleTag(tag)}
                className={`inline-flex min-h-12 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-4 text-[13px] font-bold active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                  isSelected
                    ? 'bg-[#1B64DA] text-white hover:bg-[#1552B8]'
                    : 'bg-[#F2F4F6] text-[#4E5968] hover:bg-[#E5E8EB]'
                }`}
              >
                {isSelected ? (
                  <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                ) : null}
                <span>{tag}</span>
              </button>
            );
          })}
        </div>

        <div className="space-y-2">
          <label
            htmlFor="coach-request-note"
            className="block text-[14px] font-semibold text-[#191F28]"
          >
            코치에게 남길 메모
          </label>
          <textarea
            id="coach-request-note"
            rows={3}
            value={noteDraft}
            onChange={(event) => setNoteDraft(event.target.value)}
            placeholder="내일 스쿼트 대신 상체나 무릎 부담이 적은 루틴으로 바꾸고 싶어요"
            className="w-full resize-none rounded-[14px] bg-[#F2F4F6] px-4 py-3 text-base leading-relaxed text-[#191F28] placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          />
        </div>

        <button
          type="button"
          disabled={!canSubmit}
          onClick={() => void handleSubmitRequest()}
          className="inline-flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-[16px] bg-[#1B64DA] px-5 text-[16px] font-bold text-white hover:bg-[#1552B8] disabled:cursor-not-allowed disabled:opacity-40 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
        >
          <Send className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{isSubmitting ? '전달 중...' : '코치에게 전달'}</span>
        </button>

        {submitFeedback ? (
          <p
            role="status"
            className={`rounded-[14px] px-4 py-3 text-[13px] font-semibold ${
              submitFeedback.tone === 'success'
                ? 'bg-[#E8FAF0] text-[#027A48]'
                : 'bg-[#F2F4F6] text-[#4E5968]'
            }`}
          >
            {submitFeedback.text}
          </p>
        ) : null}

        <p className="text-[12px] leading-relaxed text-[#6B7684]">
          남긴 요청은 다음 정기 AI 점검에 반영되고, 급한 조정은 Orca 채팅에서 바로 요청할 수 있어요.
        </p>

        <div className="space-y-3 border-t border-[#F2F4F6] pt-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[15px] font-bold text-[#191F28]">
              최근 남긴 요청
            </h3>
            {syncMeta.pendingRequestDates.length > 0 ? (
              <span className="inline-flex items-center rounded-full bg-[#FFF4E5] px-2.5 py-0.5 text-[11px] font-bold text-[#B54708] tabular-nums">
                전송 대기 {syncMeta.pendingRequestDates.length}건
              </span>
            ) : null}
          </div>

          {sortedRecentRequests.length === 0 ? (
            <p className="rounded-[14px] bg-[#F8FAFC] px-4 py-4 text-[13px] font-medium text-[#6B7684]">
              아직 남긴 요청이 없어요. 위에서 태그나 메모를 입력해 코치에게 전달해 보세요.
            </p>
          ) : (
            <ul className="space-y-2.5">
              {sortedRecentRequests.map((req) => {
                const isHandled = handledIdSet.has(req.id);
                const isPendingUpload = pendingRequestDateSet.has(req.dateISO);
                return (
                  <li
                    key={req.id}
                    className="rounded-[16px] bg-[#F8FAFC] p-4 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[12px] font-semibold text-[#6B7684] tabular-nums">
                          {req.dateISO}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                            isHandled
                              ? 'bg-[#E8FAF0] text-[#027A48]'
                              : 'bg-[#E5E8EB] text-[#4E5968]'
                          }`}
                        >
                          {isHandled ? '반영됨' : '대기 중'}
                        </span>
                        {isPendingUpload ? (
                          <span className="inline-flex items-center rounded-full bg-[#FFF4E5] px-2.5 py-0.5 text-[11px] font-bold text-[#B54708]">
                            전송 대기
                          </span>
                        ) : null}
                      </div>

                      <button
                        type="button"
                        aria-label="요청 삭제"
                        onClick={() => void handleDeleteRequest(req.id)}
                        className="inline-flex min-h-10 min-w-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#6B7684] hover:bg-[#E5E8EB] hover:text-[#191F28] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>

                    {req.tags.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {req.tags.map((tag) => (
                          <span
                            key={tag}
                            className="inline-flex items-center rounded-full bg-white px-2.5 py-1 text-[12px] font-bold text-[#1B64DA]"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    ) : null}

                    {req.note.trim().length > 0 ? (
                      <p className="text-[14px] leading-relaxed text-[#191F28]">
                        {req.note}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
        </div>
      </div>

      <BodyCheckInSheet
        open={isBodyCheckInOpen}
        onClose={() => setIsBodyCheckInOpen(false)}
        dateISO={todayISO}
      />

      <TrainingGoalSheet
        open={isGoalSheetOpen}
        onClose={() => setIsGoalSheetOpen(false)}
      />

      <CycleSwitchSheet
        open={isCycleSheetOpen}
        onClose={() => setIsCycleSheetOpen(false)}
      />
    </main>
  );
}
