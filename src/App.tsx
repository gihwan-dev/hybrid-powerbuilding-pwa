import {
  BarChart3,
  Dumbbell,
  Server,
  Settings,
  Smartphone,
  Sparkles,
  UtensilsCrossed,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AppToaster, Toast } from './components/ui';
import { CoachView } from './features/coach';
import { DashboardView } from './features/dashboard';
import { DietView } from './features/diet';
import { HubView } from './features/hub';
import { OtaUpdateBanner, SettingsDrawer } from './features/settings';
import {
  SessionCompleteView,
  TodayView,
  WorkoutSessionOverlay,
} from './features/today';
import { useGitHubAutoSync } from './hooks/useGitHubAutoSync';
import { useIsDesktop } from './hooks/useIsDesktop';
import { useOtaAutoUpdate } from './hooks/useOtaAutoUpdate';
import { useRelayAutoSync } from './hooks/useRelayAutoSync';
import {
  hubLocalClient,
  useHubDetectionStore,
} from './services/hub-local-client';
import { useRelaySyncUiStore } from './services/relay-sync-manager';
import { useWorkoutStore } from './store/workout-store';

type AppTab = 'today' | 'diet' | 'dashboard' | 'coach' | 'hub';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const APK_DOWNLOAD_URL =
  'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/latest/download/power-hybrid-release.apk';

const CORE_NAV_ITEMS: readonly {
  id: Exclude<AppTab, 'hub'>;
  label: string;
  Icon: typeof Dumbbell;
}[] = [
  { id: 'today', label: '오늘', Icon: Dumbbell },
  { id: 'diet', label: '식단', Icon: UtensilsCrossed },
  { id: 'dashboard', label: '대시보드', Icon: BarChart3 },
  { id: 'coach', label: '코치', Icon: Sparkles },
];

const DESKTOP_NAV_ITEMS: readonly {
  id: AppTab;
  label: string;
  Icon: typeof Dumbbell;
}[] = [
  ...CORE_NAV_ITEMS,
  { id: 'hub', label: '허브 관리', Icon: Server },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('today');
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [deferredInstallPrompt, setDeferredInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);

  const isDesktop = useIsDesktop();
  const hubDetected = useHubDetectionStore((s) => s.detected);
  const hubRelayState = useHubDetectionStore((s) => s.relayState);
  const setHubDetection = useHubDetectionStore((s) => s.setDetection);

  const isRelayPaired = useRelaySyncUiStore((s) => s.isPaired);
  const relayConnectionState = useRelaySyncUiStore((s) => s.connectionState);
  const relayPendingCount = useRelaySyncUiStore((s) => s.pendingCount);

  const isWorkoutOverlayOpen = useWorkoutStore((s) => s.isWorkoutOverlayOpen);
  const lastCompletedSummary = useWorkoutStore((s) => s.lastCompletedSummary);
  const dismissCompletedSummary = useWorkoutStore(
    (s) => s.dismissCompletedSummary,
  );

  const handleOpenSettings = useCallback(() => {
    setIsSettingsOpen(true);
  }, []);

  useRelayAutoSync({
    onPairingLinkDetected: handleOpenSettings,
  });
  useGitHubAutoSync();
  useOtaAutoUpdate();

  useEffect(() => {
    let cancelled = false;
    void hubLocalClient.detectLocalHub().then((result) => {
      if (!cancelled) {
        setHubDetection(result);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [setHubDetection]);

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
      // Ignore user cancellation or browser prompt errors
    } finally {
      setDeferredInstallPrompt(null);
    }
  };

  const showBottomNav =
    !isDesktop && !isWorkoutOverlayOpen && !lastCompletedSummary;
  const effectiveSettingsOpen = isSettingsOpen && !isWorkoutOverlayOpen;
  const isBackgroundInert = isWorkoutOverlayOpen || effectiveSettingsOpen;

  const mobileNavItems = hubDetected ? DESKTOP_NAV_ITEMS : CORE_NAV_ITEMS;

  const sidebarConnectionBadge = (() => {
    if (hubDetected) {
      if (hubRelayState === 'connected') {
        return {
          title: '데스크톱 허브 실행 중',
          status: 'Relay 연결됨',
          dotClass: 'bg-[#03B26C]',
        };
      }
      if (hubRelayState === 'auth_error') {
        return {
          title: '데스크톱 허브 실행 중',
          status: 'Relay 인증 오류',
          dotClass: 'bg-[#F04452]',
        };
      }
      return {
        title: '데스크톱 허브 실행 중',
        status: hubRelayState === 'connecting' ? 'Relay 연결 중' : '로컬 허브 활성',
        dotClass: 'bg-[#3182F6]',
      };
    }

    if (relayConnectionState === 'reauth_required') {
      return {
        title: '모바일 Relay 동기화',
        status: '재연결 필요',
        dotClass: 'bg-[#F04452]',
      };
    }
    if (isRelayPaired) {
      if (relayConnectionState === 'connected') {
        return {
          title: '모바일 Relay 동기화',
          status:
            relayPendingCount > 0
              ? `실시간 연결 (대기 ${relayPendingCount}건)`
              : '실시간 연결됨',
          dotClass: 'bg-[#03B26C]',
        };
      }
      if (relayConnectionState === 'offline') {
        return {
          title: '모바일 Relay 동기화',
          status: `오프라인 대기 (${relayPendingCount}건)`,
          dotClass: 'bg-[#FF9F0A]',
        };
      }
      return {
        title: '모바일 Relay 동기화',
        status: '연결됨',
        dotClass: 'bg-[#3182F6]',
      };
    }
    return {
      title: '동기화 미연결',
      status: '설정에서 허브 연결',
      dotClass: 'bg-[#8B95A1]',
    };
  })();

  const activeContent = lastCompletedSummary ? (
    <SessionCompleteView
      summary={lastCompletedSummary}
      onGoCoach={() => {
        dismissCompletedSummary();
        setActiveTab('coach');
      }}
      onDone={dismissCompletedSummary}
    />
  ) : activeTab === 'today' ? (
    <TodayView onOpenSettings={handleOpenSettings} />
  ) : activeTab === 'diet' ? (
    <DietView onOpenSettings={handleOpenSettings} />
  ) : activeTab === 'dashboard' ? (
    <DashboardView onOpenSettings={handleOpenSettings} />
  ) : activeTab === 'hub' ? (
    <HubView onOpenSettings={handleOpenSettings} />
  ) : (
    <CoachView onOpenSettings={handleOpenSettings} />
  );

  return (
    <div className="min-h-dvh bg-[#F2F4F6] text-[#191F28]">
      <div
        inert={isBackgroundInert || undefined}
        aria-hidden={isBackgroundInert || undefined}
      >
        {isDesktop ? (
          <div className="flex min-h-dvh w-full">
            <aside
              aria-label="데스크톱 사이드바"
              className="fixed inset-y-0 left-0 z-30 flex w-60 flex-col justify-between border-r border-[#E5E8EB] bg-white px-4 py-6"
            >
              <div className="space-y-6">
                <div className="px-2">
                  <p className="text-[18px] font-bold tracking-tight text-[#191F28]">
                    리프트로그
                  </p>
                  <p className="mt-0.5 text-[12px] font-semibold text-[#6B7684]">
                    하이브리드 파워빌딩
                  </p>
                </div>

                <nav aria-label="주요 메뉴" className="space-y-1">
                  {DESKTOP_NAV_ITEMS.map(({ id, label, Icon }) => {
                    const isActive = activeTab === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-current={isActive ? 'page' : undefined}
                        onClick={() => setActiveTab(id)}
                        className={`flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-[14px] px-3.5 text-[14px] font-bold active:scale-[0.98] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                          isActive
                            ? 'bg-[#E8F3FF] text-[#1B64DA]'
                            : 'text-[#4E5968] hover:bg-[#F2F4F6] hover:text-[#191F28]'
                        }`}
                      >
                        <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                        <span className="truncate">{label}</span>
                      </button>
                    );
                  })}
                </nav>
              </div>

              <div className="space-y-2.5 border-t border-[#F2F4F6] pt-4">
                <button
                  type="button"
                  onClick={() =>
                    hubDetected ? setActiveTab('hub') : handleOpenSettings()
                  }
                  className="flex w-full cursor-pointer items-start gap-2.5 rounded-[14px] bg-[#F8FAFC] px-3.5 py-3 text-left hover:bg-[#F2F4F6] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                >
                  <span
                    aria-hidden="true"
                    className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${sidebarConnectionBadge.dotClass}`}
                  />
                  <div className="min-w-0">
                    <p className="truncate text-[12px] font-bold text-[#191F28]">
                      {sidebarConnectionBadge.title}
                    </p>
                    <p className="truncate text-[12px] font-medium text-[#6B7684] tabular-nums">
                      {sidebarConnectionBadge.status}
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={handleOpenSettings}
                  aria-label="설정 열기"
                  className="flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-[14px] bg-[#F2F4F6] px-3.5 text-[14px] font-bold text-[#191F28] hover:bg-[#E5E8EB] active:scale-[0.98] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                >
                  <Settings className="h-4 w-4 shrink-0 text-[#4E5968]" aria-hidden="true" />
                  <span>설정</span>
                </button>

                <a
                  href={APK_DOWNLOAD_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-[12px] bg-[#E8F3FF] px-3 text-[12px] font-bold text-[#1B64DA] hover:bg-[#D5E8FF]"
                >
                  <Smartphone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Android APK 받기</span>
                </a>
              </div>
            </aside>

            <div className="min-w-0 flex-1 pl-60">
              {!lastCompletedSummary ? <OtaUpdateBanner /> : null}
              {activeContent}
            </div>
          </div>
        ) : (
          <>
            <div className="mx-auto flex w-full max-w-md items-start justify-center">
              <div className="w-full min-w-0 flex-1">
                {!lastCompletedSummary ? <OtaUpdateBanner /> : null}
                {activeContent}
              </div>
            </div>

            {showBottomNav ? (
              <nav
                aria-label="주요 메뉴"
                className="fixed inset-x-0 bottom-0 z-30 border-t border-[#E5E8EB]/80 bg-white/95 backdrop-blur-sm pb-[env(safe-area-inset-bottom,0px)]"
              >
                <div
                  className={`mx-auto grid max-w-md gap-1 px-2 py-1.5 ${
                    mobileNavItems.length === 5 ? 'grid-cols-5' : 'grid-cols-4'
                  }`}
                >
                  {mobileNavItems.map(({ id, label, Icon }) => {
                    const isActive = activeTab === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-current={isActive ? 'page' : undefined}
                        onClick={() => setActiveTab(id)}
                        className={`flex min-h-12 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-[14px] px-2 py-1 text-[12px] font-semibold active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                          isActive
                            ? 'text-[#1B64DA]'
                            : 'text-[#4E5968] hover:text-[#191F28]'
                        }`}
                      >
                        <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                        <span className="whitespace-nowrap">{label}</span>
                      </button>
                    );
                  })}
                </div>
              </nav>
            ) : null}
          </>
        )}
      </div>

      <SettingsDrawer
        open={effectiveSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        canInstallPwa={Boolean(deferredInstallPrompt)}
        onInstallPwa={() => void handleInstallPwa()}
      />

      {isWorkoutOverlayOpen ? <WorkoutSessionOverlay /> : null}

      <Toast />
      <AppToaster />
    </div>
  );
}
