import type { DailyWorkoutPlan } from '@liftlog/sync-protocol';
import { motion, useReducedMotion } from 'framer-motion';
import {
  BarChart3,
  CalendarDays,
  Dumbbell,
  Server,
  Settings,
  Sparkles,
  UtensilsCrossed,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  AppToaster,
  DesktopSidebarResizeHandle,
  OverlayScrollArea,
  Toast,
  triggerHapticLight,
} from './components/ui';
import {
  ChatPanel,
  CoachView,
  CycleConsultView,
  stopAllHubPolling,
  syncActiveAiRunFromHub,
} from './features/coach';
import { DashboardView } from './features/dashboard';
import { DietView } from './features/diet';
import { HubView } from './features/hub';
import { OtaUpdateBanner, SettingsDrawer } from './features/settings';
import { TodayView } from './features/today';
import {
  DynamicWorkoutSession,
  WorkoutCompleteView,
  WorkoutHistoryView,
  createDynamicWorkoutDraft,
  type CompletedDynamicWorkoutResult,
  type DynamicWorkoutDraft,
} from './features/workout';
import {
  DESKTOP_CHAT_SIDEBAR_CSS_VAR,
  useDesktopChatSidebarWidth,
} from './hooks/useDesktopChatSidebarWidth';
import { useIsDesktop } from './hooks/useIsDesktop';
import { useOtaAutoUpdate } from './hooks/useOtaAutoUpdate';
import { useRelayAutoSync } from './hooks/useRelayAutoSync';
import {
  hubLocalClient,
  useHubDetectionStore,
  type HubAiProvider,
} from './services/hub-local-client';
import { useRelaySyncUiStore } from './services/relay-sync-manager';
import { cleanupLegacyGitHubSyncStorage } from './services/relay-sync-storage';
import { useWorkoutStore } from './store/workout-store';

type MobileTab = 'today' | 'diet' | 'coach' | 'dashboard';
type DesktopTab = 'today' | 'diet' | 'history' | 'dashboard' | 'hub';
type AppTab = MobileTab | DesktopTab;

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const MOBILE_NAV_ITEMS: readonly {
  id: MobileTab;
  label: string;
  Icon: typeof CalendarDays;
}[] = [
  { id: 'today', label: '오늘', Icon: CalendarDays },
  { id: 'diet', label: '식단', Icon: UtensilsCrossed },
  { id: 'coach', label: 'AI 코치', Icon: Sparkles },
  { id: 'dashboard', label: '대시보드', Icon: BarChart3 },
];

const DESKTOP_NAV_ITEMS: readonly {
  id: DesktopTab;
  label: string;
  Icon: typeof CalendarDays;
}[] = [
  { id: 'today', label: '오늘 타임라인', Icon: CalendarDays },
  { id: 'diet', label: '식단 시간표', Icon: UtensilsCrossed },
  { id: 'history', label: '운동 기록', Icon: Dumbbell },
  { id: 'dashboard', label: '사이클과 신체', Icon: BarChart3 },
  { id: 'hub', label: '허브 관리', Icon: Server },
];

const AI_PROVIDER_LABELS: Record<HubAiProvider, string> = {
  agy: 'Antigravity CLI',
  gemini: 'Gemini CLI',
  codex: 'Codex CLI',
  custom: '사용자 지정 CLI',
};

function isNewerWorkoutPlan(
  latest: DailyWorkoutPlan,
  current: DailyWorkoutPlan,
): boolean {
  if (latest.revision > current.revision) return true;
  if (latest.revision < current.revision) return false;
  return latest.generatedAt > current.generatedAt;
}

function countCompletedDraftSets(draft: DynamicWorkoutDraft): number {
  return draft.exercises.reduce(
    (sum, ex) => sum + ex.sets.filter((s) => s.completed).length,
    0,
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('today');
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isDesktopConsultOpen, setIsDesktopConsultOpen] = useState(false);
  const [activeWorkoutDraft, setActiveWorkoutDraft] =
    useState<DynamicWorkoutDraft | null>(null);
  const draftClearBaselineRef = useRef<{ dateISO: string; seq: number } | null>(
    null,
  );
  const [isWorkoutOverlayOpen, setIsWorkoutOverlayOpen] = useState(false);
  const [completedWorkoutResult, setCompletedWorkoutResult] =
    useState<CompletedDynamicWorkoutResult | null>(null);
  const [deferredInstallPrompt, setDeferredInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);

  const isDesktop = useIsDesktop();
  const chatSidebar = useDesktopChatSidebarWidth({ enabled: isDesktop });
  const shouldReduceMotion = useReducedMotion();
  const hubDetected = useHubDetectionStore((s) => s.detected);
  const hubRelayState = useHubDetectionStore((s) => s.relayState);
  const hubAiProvider = useHubDetectionStore((s) => s.aiProvider);
  const setHubDetection = useHubDetectionStore((s) => s.setDetection);

  const isRelayPaired = useRelaySyncUiStore((s) => s.isPaired);
  const relayConnectionState = useRelaySyncUiStore((s) => s.connectionState);
  const relayPendingCount = useRelaySyncUiStore((s) => s.pendingCount);
  const dailyWorkoutPlans = useWorkoutStore((s) => s.dailyWorkoutPlans);
  const workoutDraftClearedAtByDate = useWorkoutStore(
    (s) => s.workoutDraftClearedAtByDate,
  );

  const handleOpenSettings = useCallback(() => {
    setIsSettingsOpen(true);
  }, []);

  useRelayAutoSync({
    onPairingLinkDetected: handleOpenSettings,
  });
  useOtaAutoUpdate();

  useEffect(() => {
    cleanupLegacyGitHubSyncStorage();
  }, []);

  useEffect(() => {
    let cancelled = false;
    void hubLocalClient.detectLocalHub().then((result) => {
      if (cancelled) return;
      setHubDetection(result);
      if (result.detected && result.baseUrl) {
        void syncActiveAiRunFromHub(result.baseUrl).catch(() => {});
      }
    });
    return () => {
      cancelled = true;
    };
  }, [setHubDetection]);

  useEffect(() => {
    return () => {
      stopAllHubPolling();
    };
  }, []);

  useEffect(() => {
    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredInstallPrompt(event as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setDeferredInstallPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener(
        'beforeinstallprompt',
        handleBeforeInstallPrompt,
      );
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const handleInstallPwa = async () => {
    if (!deferredInstallPrompt) return;
    try {
      await deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
    } catch {
      // Ignore user cancellation
    } finally {
      setDeferredInstallPrompt(null);
    }
  };

  const navigateToCoach = useCallback(() => {
    if (!isDesktop) {
      setActiveTab('coach');
    }
  }, [isDesktop]);

  const navigateToDiet = useCallback(() => {
    setActiveTab('diet');
  }, []);

  const sidebarHubSummary = (() => {
    if (hubDetected) {
      return {
        subtitle: 'Mac 허브 연결됨',
        syncStatus:
          hubRelayState === 'connected'
            ? '실시간 동기화 정상'
            : hubRelayState === 'auth_error'
              ? 'Relay 인증 확인 필요'
              : '로컬 허브 활성',
        devicesText: 'Mac, 스마트폰',
        dotClass:
          hubRelayState === 'auth_error' ? 'bg-[#F04452]' : 'bg-[#0064FF]',
      };
    }
    if (isRelayPaired) {
      return {
        subtitle: 'Relay 연결됨',
        syncStatus:
          relayConnectionState === 'connected'
            ? relayPendingCount > 0
              ? `대기 ${relayPendingCount}건`
              : '실시간 동기화 정상'
            : relayConnectionState === 'offline'
              ? '오프라인 대기'
              : '연결 유지 중',
        devicesText: '연결된 기기 동기화',
        dotClass:
          relayConnectionState === 'reauth_required'
            ? 'bg-[#F04452]'
            : 'bg-[#03B26C]',
      };
    }
    return {
      subtitle: '동기화 미연결',
      syncStatus: '설정에서 허브 연결',
      devicesText: '로컬 기기 단독',
      dotClass: 'bg-[#8B95A1]',
    };
  })();

  const sidebarAiEngineLabel = hubAiProvider
    ? AI_PROVIDER_LABELS[hubAiProvider]
    : hubDetected || isRelayPaired
      ? '허브 설정 따름'
      : '허브 미연결';

  const handleStartOrResumeWorkout = useCallback(
    (plan: DailyWorkoutPlan) => {
      const currentSeq =
        useWorkoutStore.getState().workoutDraftClearedAtByDate[plan.dateISO] ??
        0;
      draftClearBaselineRef.current = {
        dateISO: plan.dateISO,
        seq: currentSeq,
      };
      setActiveWorkoutDraft((prev) => {
        if (!prev || prev.plan.dateISO !== plan.dateISO) {
          return createDynamicWorkoutDraft(plan);
        }
        if (
          isNewerWorkoutPlan(plan, prev.plan) &&
          countCompletedDraftSets(prev) === 0
        ) {
          return createDynamicWorkoutDraft(plan);
        }
        return prev;
      });
      setIsWorkoutOverlayOpen(true);
    },
    [],
  );

  const latestPlanForActiveDraft = activeWorkoutDraft
    ? (dailyWorkoutPlans[activeWorkoutDraft.plan.dateISO] ?? null)
    : null;
  const hasNewerPlanForActiveDraft = Boolean(
    activeWorkoutDraft &&
      latestPlanForActiveDraft &&
      isNewerWorkoutPlan(latestPlanForActiveDraft, activeWorkoutDraft.plan),
  );
  const activeDraftCompletedSets = activeWorkoutDraft
    ? countCompletedDraftSets(activeWorkoutDraft)
    : 0;

  useEffect(() => {
    if (!activeWorkoutDraft) {
      draftClearBaselineRef.current = null;
      return;
    }
    const dateISO = activeWorkoutDraft.plan.dateISO;
    const currentSeq = workoutDraftClearedAtByDate[dateISO] ?? 0;
    const baseline = draftClearBaselineRef.current;
    if (!baseline || baseline.dateISO !== dateISO) {
      draftClearBaselineRef.current = { dateISO, seq: currentSeq };
      return;
    }
    if (currentSeq > baseline.seq) {
      draftClearBaselineRef.current = null;
      setActiveWorkoutDraft(null);
      setIsWorkoutOverlayOpen(false);
    }
  }, [activeWorkoutDraft, workoutDraftClearedAtByDate]);

  useEffect(() => {
    if (
      activeWorkoutDraft &&
      latestPlanForActiveDraft &&
      hasNewerPlanForActiveDraft &&
      activeDraftCompletedSets === 0
    ) {
      setActiveWorkoutDraft(createDynamicWorkoutDraft(latestPlanForActiveDraft));
    }
  }, [
    activeWorkoutDraft,
    latestPlanForActiveDraft,
    hasNewerPlanForActiveDraft,
    activeDraftCompletedSets,
  ]);

  const isWorkoutSessionVisible =
    Boolean(activeWorkoutDraft) && isWorkoutOverlayOpen;
  const isOverlayActive =
    isWorkoutSessionVisible || Boolean(completedWorkoutResult);
  const isBackgroundInert =
    isSettingsOpen || isDesktopConsultOpen || isOverlayActive;
  const isRightSidebarInert =
    isSettingsOpen ||
    isDesktopConsultOpen ||
    Boolean(completedWorkoutResult);
  const handleSidebarResizeStart = useCallback(() => {
    chatSidebar.setIsResizing(true);
  }, [chatSidebar.setIsResizing]);
  const handleSidebarResizeEnd = useCallback(
    (finalWidth: number, didMove: boolean) => {
      chatSidebar.setIsResizing(false);
      if (didMove) {
        chatSidebar.commitWidth(finalWidth);
      }
    },
    [chatSidebar.commitWidth, chatSidebar.setIsResizing],
  );
  const desktopSidebarRootStyle: CSSProperties | undefined = isDesktop
    ? ({
        [DESKTOP_CHAT_SIDEBAR_CSS_VAR]: `${chatSidebar.width}px`,
      } as CSSProperties)
    : undefined;
  const effectiveDesktopTab: DesktopTab =
    activeTab === 'coach' ? 'today' : (activeTab as DesktopTab);
  const effectiveMobileTab: MobileTab =
    activeTab === 'history' || activeTab === 'hub'
      ? 'today'
      : (activeTab as MobileTab);

  const renderResumeWorkoutBanner = () => {
    if (!activeWorkoutDraft || isWorkoutOverlayOpen) return null;
    const completedSets = activeWorkoutDraft.exercises.reduce(
      (sum, ex) => sum + ex.sets.filter((s) => s.completed).length,
      0,
    );
    const totalSets = activeWorkoutDraft.exercises.reduce(
      (sum, ex) => sum + ex.sets.length,
      0,
    );
    return (
      <div
        role="region"
        aria-label="진행 중인 운동 배너"
        className="mx-auto mt-3 w-full max-w-md px-4 lg:max-w-none lg:px-7"
      >
        <div className="flex items-center justify-between gap-2 rounded-[16px] bg-[#E8F3FF] px-4 py-3">
          <div className="min-w-0">
            <p className="truncate text-[13px] font-bold text-[#0064FF]">
              {activeWorkoutDraft.plan.title}
            </p>
            <p className="text-[12px] font-semibold text-[#4E5968] tabular-nums">
              {completedSets}/{totalSets}세트 완료
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                triggerHapticLight();
                setIsWorkoutOverlayOpen(true);
              }}
              className="min-h-9 cursor-pointer whitespace-nowrap rounded-[10px] bg-[#0064FF] px-3 text-[12px] font-bold text-white transition-colors hover:bg-[#1B64DA]"
            >
              진행 중인 운동 이어하기
            </button>
            <button
              type="button"
              onClick={() => {
                triggerHapticLight();
                setActiveWorkoutDraft(null);
              }}
              className="min-h-9 cursor-pointer whitespace-nowrap rounded-[10px] bg-white px-2.5 text-[12px] font-semibold text-[#6B7684] transition-colors hover:bg-[#F2F4F6]"
            >
              닫기
            </button>
          </div>
        </div>
      </div>
    );
  };

  const renderMainContent = (tab: AppTab) => {
    switch (tab) {
      case 'diet':
        return (
          <DietView
            onOpenSettings={handleOpenSettings}
            onNavigateCoach={navigateToCoach}
          />
        );
      case 'dashboard':
        return (
          <DashboardView
            onOpenSettings={handleOpenSettings}
            onNavigateCoach={navigateToCoach}
          />
        );
      case 'coach':
        return <CoachView onOpenSettings={handleOpenSettings} />;
      case 'history':
        return <WorkoutHistoryView onGoToday={() => setActiveTab('today')} />;
      case 'hub':
        return <HubView onOpenSettings={handleOpenSettings} />;
      case 'today':
      default:
        return (
          <TodayView
            onOpenSettings={handleOpenSettings}
            onNavigateCoach={navigateToCoach}
            onNavigateDiet={navigateToDiet}
            onStartWorkout={handleStartOrResumeWorkout}
            hasActiveWorkoutDraft={Boolean(activeWorkoutDraft)}
            isWorkoutOverlayActive={isOverlayActive}
          />
        );
    }
  };

  return (
    <div
      style={desktopSidebarRootStyle}
      className="h-dvh overflow-hidden bg-[#F2F4F6] text-[#191F28]"
    >
      {isDesktop ? (
        <div className="flex h-dvh w-full overflow-hidden">
          <div
            inert={isBackgroundInert || undefined}
            aria-hidden={isBackgroundInert || undefined}
            className="flex min-w-0 flex-1 overflow-hidden"
          >
            {/* 1. Left Sidebar (240px) */}
            <aside
              aria-label="데스크톱 사이드바"
              className="h-dvh w-60 shrink-0 overflow-hidden border-r border-[#E5E8EB] bg-white"
            >
              <OverlayScrollArea
                orientation="vertical"
                className="h-full w-full"
                contentClassName="flex min-h-full flex-col justify-between gap-6 px-4 py-6"
              >
                <div className="space-y-6">
                  <div className="px-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[20px] font-bold tracking-tight text-[#191F28]">
                        LiftLog
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#E8F3FF] px-2 py-0.5 text-[11px] font-bold text-[#0064FF]">
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 rounded-full ${sidebarHubSummary.dotClass}`}
                        />
                        <span>Hub</span>
                      </span>
                    </div>
                    <p className="mt-1 text-[12px] font-semibold text-[#6B7684]">
                      {sidebarHubSummary.subtitle}
                    </p>
                  </div>

                  <nav aria-label="주요 메뉴" className="space-y-1">
                    {DESKTOP_NAV_ITEMS.map(({ id, label, Icon }) => {
                      const isActive = effectiveDesktopTab === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          aria-current={isActive ? 'page' : undefined}
                          onClick={() => {
                            triggerHapticLight();
                            setActiveTab(id);
                          }}
                          className={`flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-[14px] px-3 text-[14px] font-bold transition-colors active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF] ${
                            isActive
                              ? 'bg-[#E8F3FF] text-[#0064FF]'
                              : 'text-[#4E5968] hover:bg-[#F2F4F6] hover:text-[#191F28]'
                          }`}
                        >
                          <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                          <span className="truncate whitespace-nowrap">
                            {label}
                          </span>
                        </button>
                      );
                    })}
                  </nav>
                </div>

                <div className="space-y-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      hubDetected ? setActiveTab('hub') : handleOpenSettings()
                    }
                    className="w-full cursor-pointer space-y-2 rounded-[16px] bg-[#F2F4F6] p-3.5 text-left transition-colors hover:bg-[#E5E8EB]/70"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-[#6B7684]">AI 엔진</span>
                      <span className="font-bold text-[#191F28]">
                        {sidebarAiEngineLabel}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-[#6B7684]">
                        연결된 기기
                      </span>
                      <span className="truncate font-semibold text-[#191F28]">
                        {sidebarHubSummary.devicesText}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 border-t border-[#E5E8EB] pt-2 text-[11px] font-bold text-[#0064FF]">
                      <span
                        aria-hidden="true"
                        className={`h-2 w-2 rounded-full ${sidebarHubSummary.dotClass}`}
                      />
                      <span className="truncate">
                        {sidebarHubSummary.syncStatus}
                      </span>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={handleOpenSettings}
                    aria-label="설정 열기"
                    className="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-[14px] bg-[#F2F4F6] px-3.5 text-[14px] font-bold text-[#191F28] transition-colors hover:bg-[#E5E8EB]"
                  >
                    <Settings
                      className="h-4 w-4 shrink-0 text-[#4E5968]"
                      aria-hidden="true"
                    />
                    <span>설정</span>
                  </button>
                </div>
              </OverlayScrollArea>
            </aside>

            {/* 2. Center Main Column */}
            <div className="@container flex h-dvh min-w-0 flex-1 flex-col overflow-hidden">
              <OtaUpdateBanner />
              {renderResumeWorkoutBanner()}
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                {renderMainContent(effectiveDesktopTab)}
              </div>
            </div>
          </div>

          {/* 3. Desktop Chat Sidebar Resize Handle */}
          <div
            inert={isRightSidebarInert || undefined}
            aria-hidden={isRightSidebarInert || undefined}
            className={`relative h-dvh w-0 shrink-0 ${
              isWorkoutSessionVisible && !isRightSidebarInert
                ? 'z-[51]'
                : 'z-30'
            }`}
          >
            <DesktopSidebarResizeHandle
              width={chatSidebar.width}
              minWidth={chatSidebar.minWidth}
              maxWidth={chatSidebar.maxWidth}
              defaultWidth={chatSidebar.defaultWidth}
              isResizing={chatSidebar.isResizing}
              onResizeStart={handleSidebarResizeStart}
              onResizePreview={chatSidebar.setPreviewWidth}
              onResizeEnd={handleSidebarResizeEnd}
              onAdjustBy={chatSidebar.adjustWidthBy}
              onReset={chatSidebar.resetWidth}
              disabled={isRightSidebarInert}
            />
          </div>

          {/* 4. Right Persistent AI Coach Chat Panel (Resizable, default 380px) */}
          <aside
            aria-label="우측 AI 코치 채팅 패널"
            inert={isRightSidebarInert || undefined}
            aria-hidden={isRightSidebarInert || undefined}
            style={{ width: `${chatSidebar.width}px` }}
            className="h-dvh shrink-0 overflow-hidden bg-white shadow-[-1px_0_0_#E5E8EB]"
          >
            <ChatPanel
              variant="sidebar"
              onOpenCycleConsult={() => setIsDesktopConsultOpen(true)}
            />
          </aside>
        </div>
      ) : (
        <div
          inert={isBackgroundInert || undefined}
          aria-hidden={isBackgroundInert || undefined}
          className="flex h-dvh flex-col overflow-hidden"
        >
          {effectiveMobileTab === 'coach' ? (
            <div className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col overflow-hidden">
              <OtaUpdateBanner />
              {renderResumeWorkoutBanner()}
              <div className="min-h-0 flex-1 overflow-hidden">
                {renderMainContent(effectiveMobileTab)}
              </div>
            </div>
          ) : (
            <OverlayScrollArea
              orientation="vertical"
              className="min-h-0 flex-1"
              contentClassName="mx-auto w-full max-w-md"
            >
              <OtaUpdateBanner />
              {renderResumeWorkoutBanner()}
              {renderMainContent(effectiveMobileTab)}
            </OverlayScrollArea>
          )}

          <nav
            aria-label="주요 메뉴"
            className="fixed inset-x-0 bottom-0 z-30 border-t border-[#E5E8EB]/80 bg-white/95 pb-[env(safe-area-inset-bottom,0px)] backdrop-blur-sm"
          >
            <div className="mx-auto grid max-w-md grid-cols-4 gap-1 px-2 py-1.5">
              {MOBILE_NAV_ITEMS.map(({ id, label, Icon }) => {
                const isActive = effectiveMobileTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => {
                      triggerHapticLight();
                      setActiveTab(id);
                    }}
                    className={`relative z-10 flex min-h-12 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-[14px] px-1.5 py-1 text-[11px] font-bold transition-colors active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF] ${
                      isActive
                        ? 'text-white'
                        : 'text-[#6B7684] hover:text-[#191F28]'
                    }`}
                  >
                    {isActive ? (
                      <motion.span
                        layoutId="mobile-bottom-nav-indicator"
                        aria-hidden="true"
                        transition={
                          shouldReduceMotion
                            ? { duration: 0.01 }
                            : { type: 'spring', stiffness: 420, damping: 34 }
                        }
                        className="absolute inset-0 -z-10 rounded-[14px] bg-[#0064FF]"
                      />
                    ) : null}
                    <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                    <span className="whitespace-nowrap">{label}</span>
                  </button>
                );
              })}
            </div>
          </nav>
        </div>
      )}

      <SettingsDrawer
        open={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        canInstallPwa={Boolean(deferredInstallPrompt)}
        onInstallPwa={() => void handleInstallPwa()}
      />

      <CycleConsultView
        open={isDesktopConsultOpen}
        onClose={() => setIsDesktopConsultOpen(false)}
      />

      {activeWorkoutDraft && isWorkoutOverlayOpen ? (
        <DynamicWorkoutSession
          plan={activeWorkoutDraft.plan}
          draft={activeWorkoutDraft}
          onChangeDraft={(updater) =>
            setActiveWorkoutDraft((prev) => (prev ? updater(prev) : prev))
          }
          pendingUpdatedPlan={
            hasNewerPlanForActiveDraft && activeDraftCompletedSets > 0
              ? latestPlanForActiveDraft
              : null
          }
          onApplyUpdatedPlan={(nextPlan) =>
            setActiveWorkoutDraft(createDynamicWorkoutDraft(nextPlan))
          }
          onBack={() => setIsWorkoutOverlayOpen(false)}
          onNavigateCoach={() => {
            if (!isDesktop) {
              setIsWorkoutOverlayOpen(false);
              setActiveTab('coach');
            }
          }}
          onCompleted={(result) => {
            setActiveWorkoutDraft(null);
            setIsWorkoutOverlayOpen(false);
            setCompletedWorkoutResult(result);
          }}
        />
      ) : null}

      {completedWorkoutResult ? (
        <WorkoutCompleteView
          result={completedWorkoutResult}
          onBackHome={() => setCompletedWorkoutResult(null)}
        />
      ) : null}

      <Toast />
      <AppToaster />
    </div>
  );
}
