import {
  Check,
  Copy,
  KeyRound,
  Laptop,
  Link2,
  Play,
  RefreshCw,
  Server,
  Settings,
  Smartphone,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FullHeightPage, OverlayScrollArea, showToast } from '../../components/ui';
import { ensureHubActiveRunPolling } from '../coach/chat-service';
import {
  ALLOWED_HUB_AI_PROVIDERS,
  HubLocalApiError,
  hubLocalClient,
  useHubDetectionStore,
  type HubAiConfig,
  type HubAiProvider,
  type HubAiRunRecord,
  type HubDeviceSummary,
  type HubMorningAutoScope,
  type HubPairCreateResponse,
  type HubProviderAvailability,
  type HubRelayState,
  type HubStatusResponse,
} from '../../services/hub-local-client';

const MORNING_SCOPE_OPTIONS: ReadonlyArray<{
  value: HubMorningAutoScope;
  label: string;
}> = [
  { value: 'both', label: '식단 + 운동' },
  { value: 'meal', label: '식단만' },
  { value: 'workout', label: '운동만' },
];

export interface HubViewProps {
  onOpenSettings: () => void;
}

const RELAY_STATE_META: Record<
  HubRelayState,
  { label: string; className: string }
> = {
  connected: {
    label: '연결됨',
    className: 'bg-[#E8FAF0] text-[#027A48]',
  },
  connecting: {
    label: '연결 중',
    className: 'bg-[#E8F3FF] text-[#1B64DA]',
  },
  disconnected: {
    label: '연결 끊김',
    className: 'bg-[#FFF5E6] text-[#B45309]',
  },
  auth_error: {
    label: '인증 오류',
    className: 'bg-[#FFEBEE] text-[#C92A2A]',
  },
  unconfigured: {
    label: '미설정',
    className: 'bg-[#F2F4F6] text-[#4E5968]',
  },
};

const AI_RUN_STATUS_META: Record<
  HubAiRunRecord['status'],
  { label: string; className: string }
> = {
  succeeded: {
    label: '성공',
    className: 'bg-[#E8FAF0] text-[#027A48]',
  },
  running: {
    label: '실행 중',
    className: 'bg-[#E8F3FF] text-[#1B64DA]',
  },
  failed: {
    label: '실패',
    className: 'bg-[#FFEBEE] text-[#C92A2A]',
  },
};

const PROVIDER_SHORT_LABEL: Record<HubAiProvider, string> = {
  agy: 'Antigravity',
  gemini: 'Gemini CLI',
  codex: 'Codex CLI',
  custom: '사용자 지정',
};

function formatLocalTimestamp(iso: string | null): string {
  if (!iso) return '기록 없음';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '기록 없음';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

function formatRunDuration(
  startedAt: string,
  finishedAt: string | null,
): string {
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return '계산 중';
  if (!finishedAt) return '진행 중';
  const endMs = Date.parse(finishedAt);
  if (!Number.isFinite(endMs) || endMs < startMs) return '0초';
  const totalSec = Math.max(1, Math.round((endMs - startMs) / 1000));
  if (totalSec < 60) return `${totalSec}초`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}분 ${secs}초`;
}

function formatCountdown(remainingSeconds: number): string {
  if (remainingSeconds <= 0) return '만료됨';
  const mins = String(Math.floor(remainingSeconds / 60)).padStart(2, '0');
  const secs = String(remainingSeconds % 60).padStart(2, '0');
  return `${mins}:${secs} 남음`;
}

export const DEFAULT_PUBLIC_APP_URL =
  'https://gihwan-dev.github.io/hybrid-powerbuilding-pwa/';

function isLoopbackHostname(hostname: string | undefined): boolean {
  if (!hostname) return false;
  const lower = hostname.trim().toLowerCase();
  return (
    lower === '127.0.0.1' ||
    lower === 'localhost' ||
    lower === '::1' ||
    lower === '[::1]'
  );
}

export function buildPairingLink(
  relayUrl: string,
  code: string,
  options?: {
    location?: { origin?: string; pathname?: string; hostname?: string };
    publicAppUrl?: string;
  },
): string {
  const loc =
    options?.location ??
    (typeof window !== 'undefined' ? window.location : undefined);
  const envPublicUrl =
    options?.publicAppUrl ??
    (typeof import.meta !== 'undefined' &&
    import.meta.env &&
    typeof import.meta.env.VITE_PUBLIC_APP_URL === 'string'
      ? import.meta.env.VITE_PUBLIC_APP_URL
      : undefined);

  const fallbackPublicBase =
    (envPublicUrl?.trim() || DEFAULT_PUBLIC_APP_URL).replace(/#.*$/, '');

  const baseOrigin =
    loc?.origin && !isLoopbackHostname(loc.hostname)
      ? `${loc.origin}${loc.pathname ?? '/'}`.replace(/#.*$/, '')
      : fallbackPublicBase;

  return `${baseOrigin}#pair?relay=${encodeURIComponent(relayUrl)}&code=${encodeURIComponent(code)}`;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }

  if (typeof document === 'undefined' || !document.body) {
    return false;
  }

  let textarea: HTMLTextAreaElement | null = null;
  try {
    textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok =
      typeof document.execCommand === 'function' &&
      document.execCommand('copy');
    return Boolean(ok);
  } catch {
    return false;
  } finally {
    if (textarea && textarea.parentNode) {
      textarea.parentNode.removeChild(textarea);
    }
  }
}

export function HubView({ onOpenSettings }: HubViewProps) {
  const detected = useHubDetectionStore((s) => s.detected);
  const baseUrl = useHubDetectionStore((s) => s.baseUrl);
  const setLiveStatus = useHubDetectionStore((s) => s.setLiveStatus);

  const [status, setStatus] = useState<HubStatusResponse | null>(null);
  const [devices, setDevices] = useState<HubDeviceSummary[]>([]);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [providers, setProviders] = useState<HubProviderAvailability[]>([]);
  const [aiRuns, setAiRuns] = useState<HubAiRunRecord[]>([]);

  const [providerDraft, setProviderDraft] = useState<HubAiProvider>('agy');
  const [modelDraft, setModelDraft] = useState('');
  const [customCmdDraft, setCustomCmdDraft] = useState('');
  const [autoAiDraft, setAutoAiDraft] = useState(true);
  const [morningAutoEnabledDraft, setMorningAutoEnabledDraft] = useState(true);
  const [morningTimeDraft, setMorningTimeDraft] = useState('06:30');
  const [morningScopeDraft, setMorningScopeDraft] =
    useState<HubMorningAutoScope>('both');
  const [lastMorningAutoDateISO, setLastMorningAutoDateISO] = useState<
    string | null
  >(null);
  const configLoadedOnceRef = useRef(false);

  const [pairingData, setPairingData] = useState<HubPairCreateResponse | null>(
    null,
  );
  const [remainingPairSeconds, setRemainingPairSeconds] = useState(0);
  const [copiedField, setCopiedField] = useState<
    'code' | 'relay' | 'link' | null
  >(null);
  const [copyError, setCopyError] = useState<string | null>(null);

  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSyncingNow, setIsSyncingNow] = useState(false);
  const [isCreatingCode, setIsCreatingCode] = useState(false);
  const [isRevokingId, setIsRevokingId] = useState<string | null>(null);
  const [isSavingConfig, setIsSavingConfig] = useState(false);
  const [isTriggeringAi, setIsTriggeringAi] = useState(false);
  const [hubError, setHubError] = useState<string | null>(null);
  const [aiFeedback, setAiFeedback] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const syncFormFromConfig = useCallback((cfg: HubAiConfig) => {
    setProviderDraft(
      ALLOWED_HUB_AI_PROVIDERS.includes(cfg.provider) ? cfg.provider : 'agy',
    );
    setModelDraft(cfg.model ?? '');
    setCustomCmdDraft(cfg.customCommand?.join(' ') ?? '');
    setAutoAiDraft(cfg.autoAiEnabled);
    setMorningAutoEnabledDraft(cfg.morningAutoEnabled ?? true);
    setMorningTimeDraft(cfg.morningTimeHHMM ?? '06:30');
    setMorningScopeDraft(cfg.morningScope ?? 'both');
  }, []);

  const refreshHubData = useCallback(
    async (options?: { syncConfigForm?: boolean; forceStatusFetch?: boolean }) => {
      if (!baseUrl) return;
      setIsLoading(true);
      setHubError(null);
      try {
        const detectionState = useHubDetectionStore.getState();
        const hasFreshCachedStatus =
          !options?.forceStatusFetch &&
          detectionState.cachedStatus !== null &&
          detectionState.cachedStatusAtMs !== null &&
          Date.now() - detectionState.cachedStatusAtMs < 1_500;

        const statusPromise = hasFreshCachedStatus
          ? Promise.resolve(detectionState.cachedStatus!)
          : hubLocalClient.getStatus(baseUrl);

        const [statusRes, aiCfgRes, runsRes, devicesOutcome] =
          await Promise.all([
            statusPromise,
            hubLocalClient.getAiConfig(baseUrl),
            hubLocalClient.listAiRuns(baseUrl, 20),
            hubLocalClient
              .listDevices(baseUrl)
              .then((res) => ({ ok: true as const, devices: res.devices }))
              .catch((err: unknown) => ({
                ok: false as const,
                error:
                  err instanceof Error
                    ? err.message
                    : '연결된 기기 목록을 불러오지 못했어요.',
              })),
          ]);

        if (!mountedRef.current) return;

        setStatus(statusRes);
        useHubDetectionStore.getState().setCachedStatus(statusRes);
        ensureHubActiveRunPolling(
          baseUrl,
          statusRes.activeAiRun,
          statusRes.lastAiRun?.id ?? null,
        );
        setProviders(aiCfgRes.availableProviders);
        setAiRuns(runsRes.runs);
        setLastMorningAutoDateISO(
          aiCfgRes.lastMorningAutoDateISO ??
            statusRes.lastMorningAutoDateISO ??
            null,
        );

        if (options?.syncConfigForm || !configLoadedOnceRef.current) {
          syncFormFromConfig(aiCfgRes.config);
          configLoadedOnceRef.current = true;
        }

        if (devicesOutcome.ok) {
          setDevices(devicesOutcome.devices);
          setDevicesError(null);
        } else {
          setDevices([]);
          setDevicesError(devicesOutcome.error);
        }
      } catch (error) {
        if (!mountedRef.current) return;
        setHubError(
          error instanceof Error
            ? error.message
            : '허브 상태를 불러오지 못했어요.',
        );
      } finally {
        if (mountedRef.current) {
          setIsLoading(false);
        }
      }
    },
    [baseUrl, setLiveStatus, syncFormFromConfig],
  );

  useEffect(() => {
    configLoadedOnceRef.current = false;
    if (detected && baseUrl) {
      void refreshHubData({ syncConfigForm: true });
    }
  }, [detected, baseUrl, refreshHubData]);

  // Countdown timer for active 6-digit pairing code
  useEffect(() => {
    if (!pairingData) {
      setRemainingPairSeconds(0);
      return;
    }
    const updateRemaining = () => {
      const expiresMs = Date.parse(pairingData.expiresAt);
      if (!Number.isFinite(expiresMs)) {
        setRemainingPairSeconds(0);
        return;
      }
      setRemainingPairSeconds(
        Math.max(0, Math.ceil((expiresMs - Date.now()) / 1000)),
      );
    };
    updateRemaining();
    const timer = setInterval(updateRemaining, 1_000);
    return () => clearInterval(timer);
  }, [pairingData]);

  // Poll AI runs and status while an AI coaching run is in progress
  const hasRunningAiJob = Boolean(
    status?.activeAiRun || aiRuns.some((run) => run.status === 'running'),
  );

  useEffect(() => {
    if (!detected || !baseUrl || !hasRunningAiJob) return;
    const timer = setInterval(() => {
      void Promise.all([
        hubLocalClient.getStatus(baseUrl),
        hubLocalClient.listAiRuns(baseUrl, 20),
      ])
        .then(([nextStatus, nextRuns]) => {
          if (!mountedRef.current) return;
          setStatus(nextStatus);
          ensureHubActiveRunPolling(
            baseUrl,
            nextStatus.activeAiRun,
            nextStatus.lastAiRun?.id ?? null,
          );
          setLiveStatus(
            nextStatus.relayState,
            nextStatus.lastSyncAt,
            nextStatus.aiConfig?.provider ?? null,
          );
          setAiRuns(nextRuns.runs);
        })
        .catch(() => {
          // Transient polling error ignored until next tick
        });
    }, 2_000);
    return () => clearInterval(timer);
  }, [detected, baseUrl, hasRunningAiJob, setLiveStatus]);

  const handleHubSyncNow = async () => {
    if (!baseUrl || isSyncingNow) return;
    setIsSyncingNow(true);
    setHubError(null);
    try {
      const res = await hubLocalClient.syncNow(baseUrl);
      showToast(
        `허브 동기화 완료 (수신 ${res.pulledCount}건, 전송 ${res.pushedCount}건)`,
      );
      await refreshHubData({ forceStatusFetch: true });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : '허브 동기화에 실패했어요.';
      setHubError(message);
      showToast(message);
    } finally {
      setIsSyncingNow(false);
    }
  };

  const handleCreatePairingCode = async () => {
    if (!baseUrl || isCreatingCode) return;
    setIsCreatingCode(true);
    setHubError(null);
    try {
      const created = await hubLocalClient.createPairingCode(baseUrl);
      setPairingData(created);
      setCopiedField(null);
      setCopyError(null);
      showToast('6자리 페어링 코드를 발급했어요');
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : '페어링 코드를 발급하지 못했어요.';
      setHubError(message);
      showToast(message);
    } finally {
      setIsCreatingCode(false);
    }
  };

  const handleCopyPairingCode = async () => {
    if (!pairingData) return;
    setCopyError(null);
    const ok = await copyTextToClipboard(pairingData.code);
    if (ok) {
      setCopiedField('code');
      showToast('6자리 코드를 복사했어요');
    } else {
      const msg =
        '자동 복사에 실패했어요. 위의 6자리 코드를 직접 선택해 복사해 주세요.';
      setCopyError(msg);
      showToast(msg);
    }
  };

  const handleCopyRelayUrl = async () => {
    if (!pairingData) return;
    setCopyError(null);
    const ok = await copyTextToClipboard(pairingData.relayUrl);
    if (ok) {
      setCopiedField('relay');
      showToast('Relay 주소를 복사했어요');
    } else {
      const msg =
        '자동 복사에 실패했어요. 위의 Relay 주소를 직접 선택해 복사해 주세요.';
      setCopyError(msg);
      showToast(msg);
    }
  };

  const handleCopyPairingLink = async () => {
    if (!pairingData) return;
    setCopyError(null);
    const link = buildPairingLink(pairingData.relayUrl, pairingData.code);
    const ok = await copyTextToClipboard(link);
    if (ok) {
      setCopiedField('link');
      showToast('페어링 링크를 복사했어요');
    } else {
      const msg =
        '자동 복사에 실패했어요. Relay 주소와 6자리 코드를 앱 설정에 직접 입력해 주세요.';
      setCopyError(msg);
      showToast(msg);
    }
  };

  const handleRevokeDevice = async (deviceId: string) => {
    if (!baseUrl || isRevokingId) return;
    setIsRevokingId(deviceId);
    try {
      await hubLocalClient.revokeDevice(baseUrl, deviceId);
      setConfirmRevokeId(null);
      showToast('기기 연결을 해제했어요');
      await refreshHubData({ forceStatusFetch: true });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : '기기 연결을 해제하지 못했어요.';
      showToast(message);
    } finally {
      setIsRevokingId(null);
    }
  };

  const handleSaveAiConfig = async () => {
    if (!baseUrl || isSavingConfig) return;
    setIsSavingConfig(true);
    setAiFeedback(null);
    try {
      const customParts =
        providerDraft === 'custom'
          ? customCmdDraft
              .trim()
              .split(/\s+/)
              .filter((part) => part.length > 0)
          : null;

      if (providerDraft === 'custom' && (!customParts || customParts.length === 0)) {
        setAiFeedback({
          tone: 'error',
          text: '사용자 지정 CLI 명령어를 입력해 주세요.',
        });
        return;
      }

      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(morningTimeDraft.trim())) {
        setAiFeedback({
          tone: 'error',
          text: '아침 자동 생성 시간은 HH:MM 형식(예: 06:30)으로 입력해 주세요.',
        });
        return;
      }

      const updated = await hubLocalClient.updateAiConfig(baseUrl, {
        provider: providerDraft,
        model: modelDraft.trim() ? modelDraft.trim() : null,
        ...(providerDraft === 'custom' ? { customCommand: customParts } : {}),
        autoAiEnabled: autoAiDraft,
        morningAutoEnabled: morningAutoEnabledDraft,
        morningTimeHHMM: morningTimeDraft.trim(),
        morningScope: morningScopeDraft,
      });

      setProviders(updated.availableProviders);
      syncFormFromConfig(updated.config);
      if (updated.lastMorningAutoDateISO !== undefined) {
        setLastMorningAutoDateISO(updated.lastMorningAutoDateISO);
      }
      if (status) {
        setLiveStatus(
          status.relayState,
          status.lastSyncAt,
          updated.config.provider,
        );
      }
      setAiFeedback({
        tone: 'success',
        text: '개인 AI 코치 설정을 저장했어요.',
      });
      showToast('AI 설정을 저장했어요');
    } catch (error) {
      setAiFeedback({
        tone: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'AI 설정을 저장하지 못했어요.',
      });
    } finally {
      setIsSavingConfig(false);
    }
  };

  const handleTriggerAiRun = async () => {
    if (!baseUrl || isTriggeringAi || hasRunningAiJob) return;
    setIsTriggeringAi(true);
    setAiFeedback(null);
    try {
      const triggered = await hubLocalClient.triggerAiRun(baseUrl, {
        async: true,
        trigger: 'manual',
      });
      if (triggered.activeAiRun) {
        ensureHubActiveRunPolling(baseUrl, triggered.activeAiRun);
      }
      setAiFeedback({
        tone: 'success',
        text: '개인 AI 코칭 실행을 시작했어요. 완료되면 이력에 자동 반영돼요.',
      });
      showToast('AI 코칭을 시작했어요');
      await refreshHubData({ forceStatusFetch: true });
    } catch (error) {
      const message =
        error instanceof HubLocalApiError && error.status === 409
          ? '이미 AI 코칭이 실행 중이에요. 완료될 때까지 기다려 주세요.'
          : error instanceof Error
            ? error.message
            : 'AI 코칭을 실행하지 못했어요.';
      setAiFeedback({ tone: 'error', text: message });
      showToast(message);
    } finally {
      setIsTriggeringAi(false);
    }
  };

  if (!detected || !baseUrl) {
    return (
      <FullHeightPage
        header={
          <header className="flex items-center justify-between gap-2">
            <div>
              <h1 className="text-[22px] font-bold tracking-tight text-[#191F28] lg:text-[26px]">
                허브 관리
              </h1>
              <p className="mt-0.5 text-[13px] font-medium text-[#4E5968]">
                로컬 데스크톱 허브 상태와 개인 AI 코칭을 관리해요
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="설정 열기"
              className="inline-flex min-h-12 min-w-12 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-[#4E5968] shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-[#E5E8EB]/60 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] lg:hidden"
            >
              <Settings className="h-5 w-5" aria-hidden="true" />
            </button>
          </header>
        }
      >

        <section
          aria-label="데스크톱 허브 안내"
          className="space-y-5 rounded-[24px] bg-white p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] lg:flex lg:flex-1 lg:flex-col lg:justify-center lg:p-8"
        >
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-[16px] bg-[#E8F3FF] text-[#1B64DA]">
            <Server className="h-6 w-6" aria-hidden="true" />
          </div>

          <div className="space-y-2">
            <h2 className="text-[19px] font-bold tracking-tight text-[#191F28]">
              이 기기에서는 데스크톱 허브가 실행 중이지 않아요
            </h2>
            <p className="text-[14px] leading-relaxed text-[#4E5968]">
              데스크톱 허브는 개인 Mac 컴퓨터에서 실행되며 로컬 SQLite에 모든 운동 기록을 보관하고 개인 CLI로 AI 코칭을 자동 생성해요.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-[16px] bg-[#F8FAFC] p-4 space-y-1">
              <p className="text-[13px] font-bold text-[#191F28]">
                모바일이나 일반 브라우저에서 열었다면
              </p>
              <p className="text-[13px] leading-relaxed text-[#4E5968]">
                설정에서 데스크톱 허브가 발급한 6자리 페어링 코드를 입력해 바로 동기화할 수 있어요.
              </p>
            </div>
            <div className="rounded-[16px] bg-[#F8FAFC] p-4 space-y-1">
              <p className="text-[13px] font-bold text-[#191F28]">
                Mac 데스크톱 허브에서 관리하려면
              </p>
              <p className="text-[13px] leading-relaxed text-[#4E5968]">
                로컬 허브 서버(http://127.0.0.1:4318)로 접속하면 페어링 코드 발급과 AI 코치 실행을 바로 할 수 있어요.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-[16px] bg-[#1B64DA] px-5 text-[15px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] sm:w-auto"
          >
            <KeyRound className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>모바일 Relay 페어링 설정 열기</span>
          </button>
        </section>
      </FullHeightPage>
    );
  }

  const relayState: HubRelayState = status?.relayState ?? 'unconfigured';
  const relayBadge = RELAY_STATE_META[relayState];
  const totalEventsCount = status?.totalSyncEvents ?? status?.lastPulledSeq ?? 0;

  return (
    <FullHeightPage
      className="gap-5"
      bodyClassName="gap-5"
      header={
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-[22px] font-bold tracking-tight text-[#191F28] lg:text-[26px]">
              허브 관리
            </h1>
            <p className="mt-0.5 text-[13px] font-medium text-[#4E5968]">
              데스크톱 허브 동기화, 모바일 기기 페어링, 개인 AI 코칭 실행을 한곳에서 제어해요
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isLoading}
              onClick={() => void refreshHubData({ forceStatusFetch: true })}
              className="inline-flex min-h-12 cursor-pointer items-center gap-1.5 rounded-full bg-white px-4 text-[13px] font-bold text-[#191F28] shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-[#E5E8EB]/60 disabled:opacity-50 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              <RefreshCw
                className={`h-4 w-4 shrink-0 text-[#1B64DA] ${isLoading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>상태 새로고침</span>
            </button>

            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="설정 열기"
              className="inline-flex min-h-12 min-w-12 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-[#4E5968] shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-[#E5E8EB]/60 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] lg:hidden"
            >
              <Settings className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </header>
      }
    >

      {hubError ? (
        <p
          role="alert"
          className="shrink-0 rounded-[16px] bg-[#FFEBEE] px-4 py-3 text-[13px] font-semibold text-[#C92A2A]"
        >
          {hubError}
        </p>
      ) : null}

      <OverlayScrollArea
        orientation="vertical"
        className="lg:min-h-0 lg:flex-1"
        contentClassName="flex flex-col gap-5 lg:min-h-full @[640px]:h-full"
      >
        <div className="space-y-5 @[640px]:grid @[640px]:min-h-0 @[640px]:flex-1 @[640px]:grid-cols-12 @[640px]:gap-5 @[640px]:space-y-0">
          {/* Left column: Hub status + Pairing + Devices */}
          <OverlayScrollArea
            orientation="vertical"
            className="@[640px]:col-span-6 @[640px]:h-full @[640px]:min-h-0"
            contentClassName="flex flex-col gap-4 @[640px]:min-h-full"
          >
          {/* 1. 허브 상태 히어로 카드 */}
          <section
            aria-label="허브 상태"
            className="shrink-0 space-y-5 rounded-[24px] bg-white p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)]"
          >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="inline-flex h-11 w-11 items-center justify-center rounded-[14px] bg-[#E8F3FF] text-[#1B64DA]">
              <Server className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[18px] font-bold text-[#191F28]">
                  로컬 데스크톱 허브
                </h2>
                <span
                  className={`inline-flex items-center whitespace-nowrap rounded-full px-3 py-1 text-[12px] font-bold ${relayBadge.className}`}
                >
                  {relayBadge.label}
                </span>
              </div>
              <p className="mt-0.5 text-[13px] text-[#6B7684]">
                {status?.relayUrl
                  ? `Relay: ${status.relayUrl}`
                  : 'Relay 주소가 아직 설정되지 않았어요'}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isSyncingNow || relayState === 'unconfigured'}
            onClick={() => void handleHubSyncNow()}
            className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-[14px] bg-[#1B64DA] px-5 text-[14px] font-bold text-white hover:bg-[#1552B8] disabled:cursor-not-allowed disabled:opacity-40 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            <RefreshCw
              className={`h-4 w-4 shrink-0 ${isSyncingNow ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{isSyncingNow ? '동기화 중...' : '지금 동기화'}</span>
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="min-w-0 rounded-[16px] bg-[#F8FAFC] p-4">
            <p className="text-[12px] font-semibold text-[#6B7684]">
              로컬 SQLite 이벤트
            </p>
            <p className="mt-1.5 whitespace-nowrap text-[24px] font-bold leading-none tracking-tight text-[#191F28] tabular-nums">
              {totalEventsCount.toLocaleString()}건
            </p>
          </div>
          <div className="min-w-0 rounded-[16px] bg-[#F8FAFC] p-4">
            <p className="text-[12px] font-semibold text-[#6B7684]">
              대기 중인 전송
            </p>
            <p className="mt-1.5 whitespace-nowrap text-[24px] font-bold leading-none tracking-tight text-[#191F28] tabular-nums">
              {(status?.pendingOutboundCount ?? 0).toLocaleString()}건
            </p>
          </div>
          <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-[16px] bg-[#F8FAFC] px-4 py-3">
            <p className="text-[12px] font-semibold text-[#6B7684]">
              마지막 동기화
            </p>
            <p className="whitespace-nowrap text-[14px] font-bold text-[#191F28] tabular-nums">
              {formatLocalTimestamp(status?.lastSyncAt ?? null)}
            </p>
          </div>
        </div>

        {status?.relayAuthError || status?.lastSyncError ? (
          <p
            role="alert"
            className="rounded-[14px] bg-[#FFEBEE] px-4 py-3 text-[13px] font-semibold text-[#C92A2A]"
          >
            {status.relayAuthError ?? status.lastSyncError}
          </p>
        ) : null}
      </section>

          {/* 2. 모바일 기기 페어링 카드 */}
          <section
            aria-label="모바일 기기 페어링"
            className="shrink-0 space-y-4 rounded-[24px] bg-white p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)]"
          >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-[17px] font-bold text-[#191F28]">
                모바일 기기 페어링
              </h2>
              <p className="mt-0.5 text-[13px] text-[#4E5968]">
                1회용 6자리 코드를 발급해 스마트폰 앱과 30초 안에 연결해요
              </p>
            </div>
            <KeyRound
              className="h-5 w-5 shrink-0 text-[#1B64DA]"
              aria-hidden="true"
            />
          </div>

          {pairingData ? (
            <div className="space-y-4 rounded-[18px] bg-[#F8FAFC] p-5 text-center">
              <div className="space-y-1">
                <p className="text-[12px] font-semibold text-[#6B7684]">
                  페어링 코드
                </p>
                <p
                  data-testid="hub-pairing-code"
                  className="font-mono text-[36px] font-bold tracking-[0.25em] text-[#191F28] tabular-nums"
                >
                  {pairingData.code}
                </p>
                <p
                  className={`text-[13px] font-bold tabular-nums ${
                    remainingPairSeconds > 0
                      ? 'text-[#1B64DA]'
                      : 'text-[#C92A2A]'
                  }`}
                >
                  {formatCountdown(remainingPairSeconds)}
                </p>
              </div>

              <div className="rounded-[12px] bg-white px-3.5 py-2.5 text-left">
                <p className="text-[11px] font-semibold text-[#6B7684]">
                  Relay 주소 (Android 앱 설정용)
                </p>
                <p
                  data-testid="hub-pairing-relay-url"
                  className="mt-0.5 break-all font-mono text-[12px] font-semibold text-[#191F28] select-all"
                >
                  {pairingData.relayUrl}
                </p>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <button
                  type="button"
                  onClick={() => void handleCopyPairingCode()}
                  className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-1.5 rounded-[14px] bg-white px-3 text-[13px] font-bold text-[#191F28] shadow-[0_1px_2px_rgba(15,23,42,0.06)] hover:bg-[#F2F4F6] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                >
                  {copiedField === 'code' ? (
                    <Check className="h-4 w-4 text-[#027A48]" aria-hidden="true" />
                  ) : (
                    <Copy className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>코드 복사</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyRelayUrl()}
                  className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-1.5 rounded-[14px] bg-white px-3 text-[13px] font-bold text-[#191F28] shadow-[0_1px_2px_rgba(15,23,42,0.06)] hover:bg-[#F2F4F6] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                >
                  {copiedField === 'relay' ? (
                    <Check className="h-4 w-4 text-[#027A48]" aria-hidden="true" />
                  ) : (
                    <Copy className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>Relay 주소 복사</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyPairingLink()}
                  className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-1.5 rounded-[14px] bg-[#E8F3FF] px-3 text-[13px] font-bold text-[#1B64DA] hover:bg-[#D5E8FF] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                >
                  {copiedField === 'link' ? (
                    <Check className="h-4 w-4 text-[#027A48]" aria-hidden="true" />
                  ) : (
                    <Link2 className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>페어링 링크 복사</span>
                </button>
              </div>

              {copyError ? (
                <p
                  role="alert"
                  className="rounded-[12px] bg-[#FFEBEE] px-3.5 py-2.5 text-left text-[12px] font-semibold text-[#C92A2A]"
                >
                  {copyError}
                </p>
              ) : null}
            </div>
          ) : null}

          <button
            type="button"
            disabled={isCreatingCode || relayState === 'unconfigured'}
            onClick={() => void handleCreatePairingCode()}
            className="min-h-[52px] w-full cursor-pointer rounded-[16px] bg-[#1B64DA] px-5 text-[15px] font-bold text-white hover:bg-[#1552B8] disabled:cursor-not-allowed disabled:opacity-40 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            {isCreatingCode ? '코드 발급 중...' : '6자리 코드 발급'}
          </button>
        </section>

          {/* 3. 연결된 기기 목록 카드 */}
          <section
            aria-label="연결된 기기 목록"
            className="space-y-4 rounded-[24px] bg-white p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] @[640px]:flex-1"
          >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-[17px] font-bold text-[#191F28]">
                연결된 기기 목록
              </h2>
              <p className="mt-0.5 text-[13px] text-[#4E5968]">
                허브와 페어링된 모바일 기기의 접속 상태를 확인하고 차단할 수 있어요
              </p>
            </div>
            <span className="shrink-0 whitespace-nowrap rounded-full bg-[#F2F4F6] px-3 py-1 text-[12px] font-bold text-[#4E5968] tabular-nums">
              {devices.length}대
            </span>
          </div>

          {devicesError ? (
            <p className="rounded-[14px] bg-[#F8FAFC] px-4 py-3 text-[13px] font-medium text-[#6B7684]">
              {devicesError}
            </p>
          ) : devices.length === 0 ? (
            <p className="rounded-[14px] bg-[#F8FAFC] px-4 py-4 text-[13px] font-medium text-[#6B7684]">
              아직 연결된 기기가 없어요. 6자리 코드를 발급해 모바일을 연결해 보세요.
            </p>
          ) : (
            <ul className="space-y-2.5">
              {devices.map((device) => {
                const isRevoked = Boolean(device.revokedAt);
                const canRevoke = device.role === 'client' && !isRevoked;
                const isConfirming = confirmRevokeId === device.deviceId;
                return (
                  <li
                    key={device.deviceId}
                    className="rounded-[16px] bg-[#F8FAFC] p-4 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white text-[#4E5968]">
                          {device.role === 'hub' ? (
                            <Laptop className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <Smartphone className="h-4 w-4" aria-hidden="true" />
                          )}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[14px] font-bold text-[#191F28]">
                              {device.label}
                            </span>
                            <span
                              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold ${
                                device.role === 'hub'
                                  ? 'bg-[#E8F3FF] text-[#1B64DA]'
                                  : 'bg-[#E5E8EB] text-[#4E5968]'
                              }`}
                            >
                              {device.role === 'hub' ? '허브' : '모바일'}
                            </span>
                            {isRevoked ? (
                              <span className="inline-flex items-center rounded-full bg-[#FFEBEE] px-2 py-0.5 text-[11px] font-bold text-[#C92A2A]">
                                해제됨
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-0.5 text-[12px] text-[#6B7684] tabular-nums">
                            최근 접속 {formatLocalTimestamp(device.lastSeenAt)}
                          </p>
                        </div>
                      </div>

                      {canRevoke && !isConfirming ? (
                        <button
                          type="button"
                          onClick={() => setConfirmRevokeId(device.deviceId)}
                          className="inline-flex min-h-10 shrink-0 cursor-pointer items-center gap-1 rounded-[12px] bg-white px-3 text-[13px] font-bold text-[#C92A2A] hover:bg-[#FFEBEE] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>연결 끊기</span>
                        </button>
                      ) : null}
                    </div>

                    {isConfirming ? (
                      <div
                        role="alert"
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[#FFEBEE] px-3.5 py-2.5"
                      >
                        <span className="text-[12px] font-semibold text-[#C92A2A]">
                          이 기기의 동기화 권한을 즉시 해제할까요?
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isRevokingId === device.deviceId}
                            onClick={() => void handleRevokeDevice(device.deviceId)}
                            className="min-h-9 cursor-pointer rounded-[10px] bg-[#C92A2A] px-3 text-[12px] font-bold text-white hover:bg-[#A61E1E] disabled:opacity-50"
                          >
                            해제 확인
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRevokeId(null)}
                            className="min-h-9 cursor-pointer rounded-[10px] bg-white px-3 text-[12px] font-semibold text-[#4E5968]"
                          >
                            취소
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          </section>
        </OverlayScrollArea>

        {/* Right column: Personal AI Config + Recent AI Run History */}
        <OverlayScrollArea
          orientation="vertical"
          className="@[640px]:col-span-6 @[640px]:h-full @[640px]:min-h-0"
          contentClassName="flex flex-col gap-4 @[640px]:min-h-full"
        >
          {/* 4. 개인 AI 코치 실행기 카드 */}
          <section
            aria-label="개인 AI 코치 실행기"
            className="shrink-0 space-y-5 rounded-[24px] bg-white p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)]"
          >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-[17px] font-bold text-[#191F28]">
                개인 AI 코치 실행기
              </h2>
              <p className="mt-0.5 text-[13px] text-[#4E5968]">
                설치된 개인 CLI를 선택하고 자동 또는 수동으로 AI 코칭을 생성해요
              </p>
            </div>
            <Sparkles
              className="h-5 w-5 shrink-0 text-[#1B64DA]"
              aria-hidden="true"
            />
          </div>

          <div
            role="group"
            aria-label="개인 AI 프로바이더 선택"
            className="grid grid-cols-2 gap-2"
          >
            {providers.map((provider) => {
              const isSelected = providerDraft === provider.id;
              return (
                <button
                  key={provider.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setProviderDraft(provider.id)}
                  className={`flex min-h-14 cursor-pointer flex-col items-start justify-center rounded-[14px] px-3.5 py-2.5 text-left active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                    isSelected
                      ? 'bg-[#E8F3FF] ring-2 ring-[#1B64DA]'
                      : 'bg-[#F8FAFC] hover:bg-[#F2F4F6]'
                  }`}
                >
                  <span className="text-[14px] font-bold text-[#191F28]">
                    {PROVIDER_SHORT_LABEL[provider.id]}
                  </span>
                  <span
                    className={`mt-1 inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold ${
                      provider.installed
                        ? 'bg-[#E8FAF0] text-[#027A48]'
                        : 'bg-[#E5E8EB] text-[#6B7684]'
                    }`}
                  >
                    {provider.installed ? '설치됨' : '미설치'}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <label
                htmlFor="hub-ai-model"
                className="block text-[13px] font-semibold text-[#191F28]"
              >
                모델 이름 (선택)
              </label>
              <input
                id="hub-ai-model"
                type="text"
                value={modelDraft}
                onChange={(event) => setModelDraft(event.target.value)}
                placeholder="비워 두면 CLI 기본 모델을 사용해요"
                autoComplete="off"
                className="min-h-12 w-full rounded-[14px] bg-[#F2F4F6] px-4 text-base text-[#191F28] placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
              />
            </div>

            {providerDraft === 'custom' ? (
              <div className="space-y-1.5">
                <label
                  htmlFor="hub-ai-custom-cmd"
                  className="block text-[13px] font-semibold text-[#191F28]"
                >
                  사용자 지정 CLI 명령어
                </label>
                <input
                  id="hub-ai-custom-cmd"
                  type="text"
                  value={customCmdDraft}
                  onChange={(event) => setCustomCmdDraft(event.target.value)}
                  placeholder="/usr/local/bin/my-coach-cli --json"
                  autoComplete="off"
                  className="min-h-12 w-full rounded-[14px] bg-[#F2F4F6] px-4 text-base text-[#191F28] placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                />
              </div>
            ) : null}

            <button
              type="button"
              role="switch"
              aria-checked={autoAiDraft}
              onClick={() => setAutoAiDraft((prev) => !prev)}
              className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 rounded-[14px] bg-[#F8FAFC] px-4 py-2.5 text-left active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              <span className="text-[14px] font-semibold text-[#191F28]">
                운동 및 체크인 수신 시 자동 AI 코칭 실행
              </span>
              <span
                aria-hidden="true"
                className={`inline-flex h-7 w-12 shrink-0 items-center rounded-full p-0.5 ${
                  autoAiDraft ? 'bg-[#1B64DA]' : 'bg-[#6B7684]'
                }`}
              >
                <span
                  className={`h-6 w-6 rounded-full bg-white shadow-sm transition-transform duration-150 ${
                    autoAiDraft ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </span>
            </button>

            {/* 매일 아침 자동 식단/운동 생성 설정 */}
            <div className="space-y-3 rounded-[16px] bg-[#F8FAFC] p-4">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[14px] font-bold text-[#191F28]">
                    매일 아침 자동 식단/운동 생성
                  </p>
                  <p className="mt-0.5 text-[12px] text-[#6B7684] tabular-nums">
                    마지막 자동 생성:{' '}
                    {lastMorningAutoDateISO ?? '아직 기록 없음'}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label="매일 아침 자동 식단/운동 생성 켜기"
                  aria-checked={morningAutoEnabledDraft}
                  onClick={() => setMorningAutoEnabledDraft((prev) => !prev)}
                  className="inline-flex min-h-10 shrink-0 cursor-pointer items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                >
                  <span
                    aria-hidden="true"
                    className={`inline-flex h-7 w-12 items-center rounded-full p-0.5 ${
                      morningAutoEnabledDraft ? 'bg-[#1B64DA]' : 'bg-[#6B7684]'
                    }`}
                  >
                    <span
                      className={`h-6 w-6 rounded-full bg-white shadow-sm transition-transform duration-150 ${
                        morningAutoEnabledDraft
                          ? 'translate-x-5'
                          : 'translate-x-0'
                      }`}
                    />
                  </span>
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3">
                <div className="space-y-1">
                  <label
                    htmlFor="hub-morning-time"
                    className="block text-[12px] font-semibold text-[#4E5968]"
                  >
                    실행 시각 (24시간)
                  </label>
                  <input
                    id="hub-morning-time"
                    type="time"
                    value={morningTimeDraft}
                    onChange={(event) => setMorningTimeDraft(event.target.value)}
                    disabled={!morningAutoEnabledDraft}
                    className="min-h-11 w-full rounded-[12px] bg-white px-3.5 text-[14px] font-semibold text-[#191F28] tabular-nums border border-[#E5E8EB] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[#3182F6]"
                  />
                </div>

                <div className="space-y-1">
                  <span className="block text-[12px] font-semibold text-[#4E5968]">
                    자동 생성 범위
                  </span>
                  <div
                    role="group"
                    aria-label="매일 아침 자동 생성 범위"
                    className="grid grid-cols-3 gap-1 rounded-[12px] bg-white p-1 border border-[#E5E8EB]"
                  >
                    {MORNING_SCOPE_OPTIONS.map((opt) => {
                      const active = morningScopeDraft === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          disabled={!morningAutoEnabledDraft}
                          aria-pressed={active}
                          onClick={() => setMorningScopeDraft(opt.value)}
                          className={`min-h-9 min-w-0 cursor-pointer whitespace-nowrap rounded-[9px] px-1.5 text-[12px] font-bold transition-colors disabled:opacity-50 ${
                            active
                              ? 'bg-[#E8F3FF] text-[#0064FF]'
                              : 'text-[#6B7684] hover:text-[#191F28]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              disabled={isSavingConfig}
              onClick={() => void handleSaveAiConfig()}
              className="min-h-12 cursor-pointer rounded-[14px] bg-[#F2F4F6] px-4 text-[14px] font-bold text-[#191F28] hover:bg-[#E5E8EB] disabled:opacity-50 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              {isSavingConfig ? '저장 중...' : '설정 저장'}
            </button>
            <button
              type="button"
              disabled={isTriggeringAi || hasRunningAiJob}
              onClick={() => void handleTriggerAiRun()}
              className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-1.5 rounded-[14px] bg-[#1B64DA] px-4 text-[14px] font-bold text-white hover:bg-[#1552B8] disabled:cursor-not-allowed disabled:opacity-40 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              <Play className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {hasRunningAiJob || isTriggeringAi
                  ? 'AI 코칭 실행 중...'
                  : 'AI 코칭 지금 실행'}
              </span>
            </button>
          </div>

          {aiFeedback ? (
            <p
              role={aiFeedback.tone === 'error' ? 'alert' : 'status'}
              className={`rounded-[14px] px-4 py-3 text-[13px] font-semibold ${
                aiFeedback.tone === 'error'
                  ? 'bg-[#FFEBEE] text-[#C92A2A]'
                  : 'bg-[#E8FAF0] text-[#027A48]'
              }`}
            >
              {aiFeedback.text}
            </p>
          ) : null}
        </section>

          {/* 5. 최근 AI 실행 이력 카드 */}
          <section
            aria-label="최근 AI 실행 이력"
            className="flex flex-col space-y-4 rounded-[24px] bg-white p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] @[640px]:min-h-0 @[640px]:flex-1"
          >
            <div className="flex shrink-0 items-center justify-between gap-2">
              <div>
                <h2 className="text-[17px] font-bold text-[#191F28]">
                  최근 AI 실행 이력
                </h2>
                <p className="mt-0.5 text-[13px] text-[#4E5968]">
                  실행 중인 작업은 완료될 때까지 자동으로 상태를 갱신해요
                </p>
              </div>
              {hasRunningAiJob ? (
                <span className="inline-flex shrink-0 items-center rounded-full bg-[#E8F3FF] px-3 py-1 text-[12px] font-bold text-[#1B64DA]">
                  실행 중
                </span>
              ) : null}
            </div>

            {aiRuns.length === 0 ? (
              <p className="rounded-[14px] bg-[#F8FAFC] px-4 py-4 text-[13px] font-medium text-[#6B7684]">
                아직 AI 코칭 실행 이력이 없어요. AI 코칭 지금 실행 버튼을 눌러 첫 리포트를 만들어 보세요.
              </p>
            ) : (
              <OverlayScrollArea
                orientation="vertical"
                className="@[640px]:min-h-[180px] @[640px]:flex-1"
              >
                <ul className="space-y-2.5">
                  {aiRuns.map((run) => {
                    const statusMeta = AI_RUN_STATUS_META[run.status];
                    const providerLabel =
                      PROVIDER_SHORT_LABEL[run.provider] ?? run.provider;
                    return (
                      <li
                        key={run.id}
                        className="space-y-1.5 rounded-[16px] bg-[#F8FAFC] p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold ${statusMeta.className}`}
                            >
                              {statusMeta.label}
                            </span>
                            <span className="text-[13px] font-bold text-[#191F28]">
                              {providerLabel}
                            </span>
                            <span className="text-[12px] font-semibold text-[#6B7684] tabular-nums">
                              {formatRunDuration(run.startedAt, run.finishedAt)}
                            </span>
                          </div>
                          <span className="text-[12px] font-medium text-[#6B7684] tabular-nums">
                            {formatLocalTimestamp(run.startedAt)}
                          </span>
                        </div>

                        {run.summary ? (
                          <p className="text-[13px] leading-relaxed text-[#191F28]">
                            {run.summary}
                          </p>
                        ) : null}

                        {run.errorMessage ? (
                          <p className="text-[12px] font-semibold leading-relaxed text-[#C92A2A]">
                            {run.errorMessage}
                          </p>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </OverlayScrollArea>
            )}
          </section>
        </OverlayScrollArea>
      </div>
      </OverlayScrollArea>
    </FullHeightPage>
  );
}
