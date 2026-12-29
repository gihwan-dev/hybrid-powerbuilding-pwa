import { normalizePairingCode } from '@liftlog/sync-protocol';
import {
  Clock,
  Download,
  ExternalLink,
  Laptop,
  RefreshCw,
  Smartphone,
  Sparkles,
  Upload,
} from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { toast } from 'sonner';
import {
  BottomSheet,
  CollapsibleSection,
  NumberStepper,
  ToggleSwitch,
  showToast,
  triggerHapticLight,
} from '../../components/ui';
import {
  hubLocalClient,
  useHubDetectionStore,
  type HubAiProvider,
  type HubMorningAutoScope,
} from '../../services/hub-local-client';
import {
  DEFAULT_OTA_RELEASE_URL,
  otaUpdater,
  useOtaUiStore,
} from '../../services/ota-updater';
import {
  relaySyncManager,
  useRelaySyncUiStore,
} from '../../services/relay-sync-manager';
import {
  inferDefaultDeviceName,
  isRelaySyncConfigured,
  loadRelaySyncConfig,
  validateRelayUrl,
} from '../../services/relay-sync-storage';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';

export interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  canInstallPwa?: boolean;
  onInstallPwa?: () => void;
}

const AI_PROVIDER_LABELS: Record<HubAiProvider, string> = {
  agy: 'Antigravity CLI',
  gemini: 'Gemini CLI',
  codex: 'Codex CLI',
  custom: '사용자 지정 CLI',
};

const MORNING_SCOPE_OPTIONS: ReadonlyArray<{
  value: HubMorningAutoScope;
  label: string;
}> = [
  { value: 'both', label: '식단 + 운동' },
  { value: 'meal', label: '식단만' },
  { value: 'workout', label: '운동만' },
];

const APK_DOWNLOAD_URL =
  'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/latest/download/power-hybrid-release.apk';

async function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.onerror = () => {
      reject(new Error('파일을 읽지 못했어요'));
    };
    reader.readAsText(file);
  });
}

function formatLocalTimestamp(iso: string | null): string {
  if (!iso) return '아직 기록 없음';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '아직 기록 없음';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

export function SettingsDrawer({
  open,
  onClose,
  canInstallPwa = false,
  onInstallPwa,
}: SettingsDrawerProps) {
  const isDemoMode = useWorkoutStore((s) => s.isDemoMode);
  const userProfile = useWorkoutStore((s) => s.userProfile);
  const weightLogs = useWorkoutStore((s) => s.weightLogs);
  const f45Logs = useWorkoutStore((s) => s.f45Logs);
  const recoveryLogs = useWorkoutStore((s) => s.recoveryLogs);
  const bodyCheckInLogs = useWorkoutStore((s) => s.bodyCheckInLogs);
  const settings = useWorkoutStore((s) => s.settings);
  const activeSession = useWorkoutStore((s) => s.activeSession);

  const loadDemoData = useWorkoutStore((s) => s.loadDemoData);
  const resetToLiveCleanState = useWorkoutStore((s) => s.resetToLiveCleanState);
  const updateBaseOneRm = useWorkoutStore((s) => s.updateBaseOneRm);
  const updateUserProfile = useWorkoutStore((s) => s.updateUserProfile);
  const updateSettings = useWorkoutStore((s) => s.updateSettings);
  const exportBackupJson = useWorkoutStore((s) => s.exportBackupJson);
  const importBackupJson = useWorkoutStore((s) => s.importBackupJson);

  const hubDetected = useHubDetectionStore((s) => s.detected);
  const hubBaseUrl = useHubDetectionStore((s) => s.baseUrl);
  const hubAiProvider = useHubDetectionStore((s) => s.aiProvider);
  const cachedHubStatus = useHubDetectionStore((s) => s.cachedStatus);

  const relayConnectionState = useRelaySyncUiStore((s) => s.connectionState);
  const isRelayPaired = useRelaySyncUiStore((s) => s.isPaired);
  const isRelaySyncing = useRelaySyncUiStore((s) => s.isSyncing);
  const relayPendingCount = useRelaySyncUiStore((s) => s.pendingCount);
  const relayLastSyncAt = useRelaySyncUiStore((s) => s.lastSyncAt);
  const relayLastError = useRelaySyncUiStore((s) => s.lastError);
  const relayConnectedUrl = useRelaySyncUiStore((s) => s.relayUrl);
  const relayConnectedDeviceName = useRelaySyncUiStore((s) => s.deviceName);
  const pendingPairingPrefill = useRelaySyncUiStore(
    (s) => s.pendingPairingPrefill,
  );
  const setPendingPairingPrefill = useRelaySyncUiStore(
    (s) => s.setPendingPairingPrefill,
  );

  const otaIsNative = useOtaUiStore((s) => s.isNative);
  const otaStatus = useOtaUiStore((s) => s.status);
  const otaNativeVersion = useOtaUiStore((s) => s.nativeVersion);
  const otaNativeVersionError = useOtaUiStore((s) => s.nativeVersionError);
  const otaBundleVersion = useOtaUiStore((s) => s.bundleVersion);
  const otaMinNativeVersion = useOtaUiStore((s) => s.minNativeVersion);
  const otaReleaseUrl = useOtaUiStore((s) => s.releaseUrl);
  const otaReadyBundle = useOtaUiStore((s) => s.readyBundle);
  const otaLastCheckedAt = useOtaUiStore((s) => s.lastCheckedAt);
  const otaLastError = useOtaUiStore((s) => s.lastError);

  const [isApplyingOta, setIsApplyingOta] = useState(false);
  const [confirmLiveReset, setConfirmLiveReset] = useState(false);
  const [relayUrlDraft, setRelayUrlDraft] = useState(
    () => loadRelaySyncConfig().relayUrl,
  );
  const [pairingCodeDraft, setPairingCodeDraft] = useState('');
  const [deviceNameDraft, setDeviceNameDraft] = useState(
    () => loadRelaySyncConfig().deviceName || inferDefaultDeviceName(),
  );
  const [isPairingSubmitting, setIsPairingSubmitting] = useState(false);
  const [fromExternalPairingLink, setFromExternalPairingLink] = useState(false);
  const [alreadyPairedLinkNotice, setAlreadyPairedLinkNotice] = useState(false);
  const [relayFeedback, setRelayFeedback] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);
  const [backupFeedback, setBackupFeedback] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);

  const [morningAutoEnabled, setMorningAutoEnabled] = useState(
    () => cachedHubStatus?.aiConfig?.morningAutoEnabled ?? true,
  );
  const [morningTimeHHMM, setMorningTimeHHMM] = useState(
    () => cachedHubStatus?.aiConfig?.morningTimeHHMM ?? '06:30',
  );
  const [morningScope, setMorningScope] = useState<HubMorningAutoScope>(
    () => cachedHubStatus?.aiConfig?.morningScope ?? 'both',
  );
  const [lastMorningAutoDateISO, setLastMorningAutoDateISO] = useState<
    string | null
  >(() => cachedHubStatus?.lastMorningAutoDateISO ?? null);
  const [isSavingMorning, setIsSavingMorning] = useState(false);

  const confirmedMorningRef = useRef<{
    morningAutoEnabled: boolean;
    morningTimeHHMM: string;
    morningScope: HubMorningAutoScope;
  }>({
    morningAutoEnabled: cachedHubStatus?.aiConfig?.morningAutoEnabled ?? true,
    morningTimeHHMM: cachedHubStatus?.aiConfig?.morningTimeHHMM ?? '06:30',
    morningScope: cachedHubStatus?.aiConfig?.morningScope ?? 'both',
  });
  const latestMorningDraftRef = useRef<{
    morningAutoEnabled: boolean;
    morningTimeHHMM: string;
    morningScope: HubMorningAutoScope;
  }>({ ...confirmedMorningRef.current });
  const morningSaveInFlightRef = useRef(false);
  const pendingMorningSaveRef = useRef<{
    morningAutoEnabled: boolean;
    morningTimeHHMM: string;
    morningScope: HubMorningAutoScope;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setFromExternalPairingLink(false);
      setAlreadyPairedLinkNotice(false);
      return;
    }

    setConfirmLiveReset(false);
    setBackupFeedback(null);
    setRelayFeedback(null);
    useRelaySyncUiStore.getState().syncFromStorage();
    const loadedRelay = loadRelaySyncConfig();
    setDeviceNameDraft(loadedRelay.deviceName || inferDefaultDeviceName());
    setRelayUrlDraft((prev) => loadedRelay.relayUrl || prev);

    if (hubDetected && hubBaseUrl) {
      void hubLocalClient
        .getAiConfig(hubBaseUrl)
        .then((res) => {
          const loaded = {
            morningAutoEnabled: res.config.morningAutoEnabled ?? true,
            morningTimeHHMM: res.config.morningTimeHHMM ?? '06:30',
            morningScope: res.config.morningScope ?? 'both',
          };
          confirmedMorningRef.current = loaded;
          latestMorningDraftRef.current = loaded;
          setMorningAutoEnabled(loaded.morningAutoEnabled);
          setMorningTimeHHMM(loaded.morningTimeHHMM);
          setMorningScope(loaded.morningScope);
          setLastMorningAutoDateISO(res.lastMorningAutoDateISO ?? null);
        })
        .catch(() => {
          // Ignore transient hub read errors
        });
    }

    if (otaIsNative && !otaNativeVersion && !otaNativeVersionError) {
      void otaUpdater.refreshCurrentVersion();
    }
  }, [
    open,
    hubDetected,
    hubBaseUrl,
    otaIsNative,
    otaNativeVersion,
    otaNativeVersionError,
  ]);

  useEffect(() => {
    if (!open || !pendingPairingPrefill) return;
    const loadedRelay = loadRelaySyncConfig();
    const currentlyPaired = isRelaySyncConfigured(loadedRelay);

    if (currentlyPaired) {
      setAlreadyPairedLinkNotice(true);
      setFromExternalPairingLink(false);
      setRelayUrlDraft(loadedRelay.relayUrl);
    } else {
      setAlreadyPairedLinkNotice(false);
      setFromExternalPairingLink(
        Boolean(pendingPairingPrefill.fromExternalLink ?? true),
      );
      if (pendingPairingPrefill.relayUrl) {
        setRelayUrlDraft(pendingPairingPrefill.relayUrl);
      }
      if (pendingPairingPrefill.code) {
        setPairingCodeDraft(pendingPairingPrefill.code);
      }
    }
    setPendingPairingPrefill(null);
  }, [open, pendingPairingPrefill, setPendingPairingPrefill]);

  const hasLiveLogs =
    !isDemoMode &&
    (weightLogs.length > 0 ||
      f45Logs.length > 0 ||
      recoveryLogs.length > 0 ||
      Object.keys(bodyCheckInLogs).length > 0);

  const handleLoadDemo = () => {
    triggerHapticLight();
    loadDemoData();
    setConfirmLiveReset(false);
    showToast('3주 샘플 기록을 불러왔어요');
  };

  const handleResetToLiveClick = () => {
    triggerHapticLight();
    if (hasLiveLogs) {
      setConfirmLiveReset(true);
      return;
    }
    resetToLiveCleanState();
    setConfirmLiveReset(false);
    showToast('내 기록 모드로 1주차부터 시작해요');
  };

  const handleConfirmLiveReset = () => {
    triggerHapticLight();
    resetToLiveCleanState();
    setConfirmLiveReset(false);
    showToast('실전 기록을 비우고 1주차부터 새로 시작해요');
  };

  const normalizedPairingCode = normalizePairingCode(pairingCodeDraft).slice(
    0,
    6,
  );
  const canSubmitPairing =
    !isPairingSubmitting &&
    relayUrlDraft.trim().length > 0 &&
    normalizedPairingCode.length === 6;

  const relayStatusBadge = (() => {
    if (relayConnectionState === 'reauth_required') {
      return { label: '재연결 필요', className: 'bg-[#FFEBEE] text-[#C92A2A]' };
    }
    if (hubDetected && !isRelayPaired) {
      return {
        label: 'Mac 허브 온라인',
        className: 'bg-[#E8F3FF] text-[#0064FF]',
      };
    }
    if (!isRelayPaired) {
      return { label: '연결 안 됨', className: 'bg-[#F2F4F6] text-[#4E5968]' };
    }
    if (relayConnectionState === 'connected') {
      return {
        label: '실시간 연결됨',
        className: 'bg-[#E8FAF0] text-[#027A48]',
      };
    }
    if (
      isRelaySyncing ||
      relayConnectionState === 'syncing' ||
      relayConnectionState === 'connecting'
    ) {
      return { label: '동기화 중', className: 'bg-[#E8F3FF] text-[#1B64DA]' };
    }
    if (relayConnectionState === 'offline') {
      return {
        label: '오프라인 대기',
        className: 'bg-[#FFF5E6] text-[#B45309]',
      };
    }
    return { label: '연결됨', className: 'bg-[#E8FAF0] text-[#027A48]' };
  })();

  const handlePairWithRelay = async () => {
    triggerHapticLight();
    const urlCheck = validateRelayUrl(relayUrlDraft);
    if (!urlCheck.ok) {
      setRelayFeedback({ tone: 'error', text: urlCheck.error });
      return;
    }
    if (normalizedPairingCode.length !== 6) {
      setRelayFeedback({
        tone: 'error',
        text: '6자리 페어링 코드를 모두 입력해 주세요.',
      });
      return;
    }

    setIsPairingSubmitting(true);
    setRelayFeedback(null);
    try {
      const result = await relaySyncManager.pairWithCode({
        relayUrl: urlCheck.url,
        code: normalizedPairingCode,
        deviceName: deviceNameDraft.trim() || inferDefaultDeviceName(),
      });
      if (result.ok) {
        setPairingCodeDraft('');
        setRelayUrlDraft(urlCheck.url);
        setFromExternalPairingLink(false);
        setAlreadyPairedLinkNotice(false);
        setRelayFeedback({
          tone: 'success',
          text: '데스크톱 허브와 연결하고 기존 기록 동기화를 마쳤어요.',
        });
        toast.success('허브와 연결했어요');
      } else {
        if (result.paired) {
          setPairingCodeDraft('');
          setRelayUrlDraft(urlCheck.url);
          setFromExternalPairingLink(false);
        }
        setRelayFeedback({
          tone: 'error',
          text:
            result.error ??
            '허브 연결에 실패했어요. 코드를 다시 확인해 주세요.',
        });
      }
    } finally {
      setIsPairingSubmitting(false);
    }
  };

  const handleRelaySyncNow = async () => {
    triggerHapticLight();
    setRelayFeedback(null);
    const result = await relaySyncManager.syncNow();
    if (result.ok) {
      const aiNote =
        result.aiPlanUpdated || result.aiCoachUpdated
          ? ' 최신 AI 코칭을 반영했어요.'
          : '';
      setRelayFeedback({
        tone: 'success',
        text: `허브 동기화를 마쳤어요.${aiNote}`,
      });
      toast.success('허브 동기화를 완료했어요');
    } else if (result.error) {
      setRelayFeedback({ tone: 'error', text: result.error });
    }
  };

  const handleDisconnectRelay = () => {
    triggerHapticLight();
    relaySyncManager.disconnect();
    setPairingCodeDraft('');
    setFromExternalPairingLink(false);
    setAlreadyPairedLinkNotice(false);
    setRelayFeedback({
      tone: 'success',
      text: '허브 연결을 해제하고 기기 토큰을 삭제했어요.',
    });
    toast.success('허브 연결을 해제했어요');
  };

  const flushMorningSaveQueue = async () => {
    if (!hubDetected || !hubBaseUrl || morningSaveInFlightRef.current) return;
    morningSaveInFlightRef.current = true;
    setIsSavingMorning(true);
    try {
      while (pendingMorningSaveRef.current) {
        const nextToSave = pendingMorningSaveRef.current;
        pendingMorningSaveRef.current = null;
        try {
          const res = await hubLocalClient.updateAiConfig(hubBaseUrl, {
            morningAutoEnabled: nextToSave.morningAutoEnabled,
            morningTimeHHMM: nextToSave.morningTimeHHMM,
            morningScope: nextToSave.morningScope,
          });
          const saved = {
            morningAutoEnabled:
              res.config.morningAutoEnabled ?? nextToSave.morningAutoEnabled,
            morningTimeHHMM:
              res.config.morningTimeHHMM ?? nextToSave.morningTimeHHMM,
            morningScope: res.config.morningScope ?? nextToSave.morningScope,
          };
          confirmedMorningRef.current = saved;
          if (!pendingMorningSaveRef.current) {
            latestMorningDraftRef.current = saved;
            setMorningAutoEnabled(saved.morningAutoEnabled);
            setMorningTimeHHMM(saved.morningTimeHHMM);
            setMorningScope(saved.morningScope);
          }
          if (res.lastMorningAutoDateISO !== undefined) {
            setLastMorningAutoDateISO(res.lastMorningAutoDateISO);
          }
          toast.success('매일 아침 자동 생성 설정을 저장했어요');
        } catch {
          // Roll back UI to last confirmed values when save fails
          if (!pendingMorningSaveRef.current) {
            const rollback = confirmedMorningRef.current;
            latestMorningDraftRef.current = rollback;
            setMorningAutoEnabled(rollback.morningAutoEnabled);
            setMorningTimeHHMM(rollback.morningTimeHHMM);
            setMorningScope(rollback.morningScope);
          }
          toast.error('매일 아침 자동 생성 설정을 저장하지 못했어요');
        }
      }
    } finally {
      morningSaveInFlightRef.current = false;
      setIsSavingMorning(false);
    }
  };

  const handleSaveMorningConfig = async (patch: {
    morningAutoEnabled?: boolean;
    morningTimeHHMM?: string;
    morningScope?: HubMorningAutoScope;
  }) => {
    if (!hubDetected || !hubBaseUrl) return;
    const base = latestMorningDraftRef.current;
    const next = {
      morningAutoEnabled: patch.morningAutoEnabled ?? base.morningAutoEnabled,
      morningTimeHHMM: (patch.morningTimeHHMM ?? base.morningTimeHHMM).trim(),
      morningScope: patch.morningScope ?? base.morningScope,
    };
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(next.morningTimeHHMM)) {
      const rollback = confirmedMorningRef.current;
      latestMorningDraftRef.current = rollback;
      setMorningTimeHHMM(rollback.morningTimeHHMM);
      toast.error('실행 시각은 HH:MM 형식으로 입력해 주세요');
      return;
    }

    latestMorningDraftRef.current = next;
    pendingMorningSaveRef.current = next;
    await flushMorningSaveQueue();
  };

  const otaBusy = otaStatus === 'checking' || otaStatus === 'downloading';

  const otaBadge = (() => {
    if (!otaIsNative) {
      return {
        label: '웹 앱 자동 업데이트 중',
        className: 'bg-[#E8F3FF] text-[#1B64DA]',
      };
    }
    if (otaStatus === 'checking') {
      return { label: '확인 중', className: 'bg-[#E8F3FF] text-[#1B64DA]' };
    }
    if (otaStatus === 'downloading') {
      return { label: '다운로드 중', className: 'bg-[#E8F3FF] text-[#1B64DA]' };
    }
    if (otaStatus === 'ready') {
      return {
        label: '업데이트 준비됨',
        className: 'bg-[#E8FAF0] text-[#027A48]',
      };
    }
    if (otaStatus === 'native_update_required') {
      return {
        label: 'APK 업데이트 필요',
        className: 'bg-[#FFF4E5] text-[#B45309]',
      };
    }
    if (otaStatus === 'error') {
      return { label: '확인 실패', className: 'bg-[#FFEBEE] text-[#C92A2A]' };
    }
    if (otaStatus === 'up_to_date') {
      return { label: '최신 버전', className: 'bg-[#E8FAF0] text-[#027A48]' };
    }
    return { label: '최신 버전', className: 'bg-[#F2F4F6] text-[#4E5968]' };
  })();

  const handleCheckOtaUpdate = async () => {
    triggerHapticLight();
    const result = await otaUpdater.checkForUpdates({ force: true });
    if (result.status === 'ready' && result.readyBundle) {
      showToast(`새 버전(v${result.readyBundle.version})이 준비됐어요`);
    } else if (result.status === 'up_to_date') {
      showToast('최신 버전을 사용 중이에요');
    } else if (result.status === 'native_update_required') {
      showToast('새 APK 설치가 필요해요');
    } else if (!result.ok && result.error) {
      showToast(result.error);
    }
  };

  const handleApplyOtaUpdate = async () => {
    triggerHapticLight();
    setIsApplyingOta(true);
    try {
      const result = await otaUpdater.applyReadyUpdate();
      if (!result.ok && result.error) {
        showToast(result.error);
      }
    } finally {
      setIsApplyingOta(false);
    }
  };

  const handleExportBackup = () => {
    triggerHapticLight();
    const filename = `liftlog-backup-${getLocalTodayIso()}.json`;

    try {
      const json = exportBackupJson();
      if (typeof URL.createObjectURL !== 'function') {
        setBackupFeedback({
          tone: 'error',
          text: '이 브라우저에서는 파일 다운로드를 지원하지 않아요.',
        });
        return;
      }

      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 1000);

      setBackupFeedback({
        tone: 'success',
        text: `${filename} 백업 파일을 내려받았어요.`,
      });
      toast.success('JSON 백업 파일을 내보냈어요');
    } catch {
      setBackupFeedback({
        tone: 'error',
        text: '백업 파일 생성에 실패했어요. 다시 시도해 주세요.',
      });
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    try {
      const rawText = await readFileAsText(file);
      const result = importBackupJson(rawText);
      if (result.ok) {
        setBackupFeedback({
          tone: 'success',
          text: '백업 데이터를 성공적으로 불러왔어요.',
        });
        toast.success('백업 데이터를 복원했어요');
      } else {
        setBackupFeedback({ tone: 'error', text: result.error });
      }
    } catch {
      setBackupFeedback({
        tone: 'error',
        text: '파일을 읽지 못했어요. JSON 파일인지 확인해 주세요.',
      });
    }
  };

  const weightUnit = settings.weightUnit ?? 'kg';
  const autoMacroCalc = settings.autoMacroCalc ?? true;
  const autoCoachReplanNotice = settings.autoCoachReplanNotice ?? true;
  const aiEngineLabel = hubAiProvider
    ? AI_PROVIDER_LABELS[hubAiProvider]
    : hubDetected || isRelayPaired
      ? '허브 설정 따름'
      : '허브 미연결';

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="설정 및 데이터 관리"
      description="허브 동기화, AI 코치, 단위 및 데이터 백업을 한곳에서 관리해요"
    >
      <div className="space-y-5 pb-3">
        {/* 1. Mac 허브 / Relay 연결 카드 */}
        <section
          aria-label="허브 연결 설정"
          className="space-y-4 rounded-[20px] border border-[#E5E8EB]/80 bg-white p-4"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-3">
              <div className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] bg-[#E8F3FF] text-[#0064FF]">
                <Laptop className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h3 className="text-[15px] font-bold text-[#191F28]">
                  {isRelayPaired
                    ? 'Mac 허브 연결됨'
                    : hubDetected
                      ? '로컬 Mac 허브 실행 중'
                      : '허브 연결 (6자리 페어링 코드)'}
                </h3>
                <p className="mt-0.5 text-[12px] text-[#6B7684]">
                  데스크톱 허브와 모바일 간 실시간 동기화
                </p>
              </div>
            </div>
            <span
              className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-bold ${relayStatusBadge.className}`}
            >
              {relayStatusBadge.label}
            </span>
          </div>

          {relayConnectionState === 'reauth_required' ? (
            <p
              role="alert"
              className="rounded-[14px] bg-[#FFEBEE] px-4 py-3 text-[13px] font-semibold leading-relaxed text-[#C92A2A]"
            >
              기기 연결이 해제됐어요. 데스크톱 허브에서 새 6자리 코드를 발급해 다시 연결해 주세요.
            </p>
          ) : null}

          {alreadyPairedLinkNotice ? (
            <p
              role="alert"
              className="rounded-[14px] bg-[#FFF5E6] px-4 py-3 text-[13px] font-semibold leading-relaxed text-[#B45309]"
            >
              이미 다른 허브에 연결되어 있어요. 새 링크로 바꾸려면 먼저 연결을 해제해 주세요.
            </p>
          ) : null}

          {!isRelayPaired && fromExternalPairingLink ? (
            <p
              role="status"
              className="rounded-[14px] bg-[#FFF5E6] px-4 py-3 text-[13px] font-semibold leading-relaxed text-[#B45309]"
            >
              외부 페어링 링크에서 입력된 주소예요. 본인의 Relay 도메인이 맞는지 확인한 뒤 연결해 주세요.
            </p>
          ) : null}

          {isRelayPaired ? (
            <div className="space-y-3">
              <div className="space-y-1.5 rounded-[14px] bg-[#F2F4F6] px-3.5 py-3 text-[13px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#6B7684]">연결 기기</span>
                  <span className="font-semibold text-[#191F28]">
                    {relayConnectedDeviceName || '내 기기'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#6B7684]">Relay 주소</span>
                  <span className="max-w-[200px] truncate font-semibold text-[#191F28]">
                    {relayConnectedUrl}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#6B7684]">마지막 동기화</span>
                  <span className="font-semibold text-[#191F28] tabular-nums">
                    {formatLocalTimestamp(relayLastSyncAt)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#6B7684]">대기 중인 이벤트</span>
                  <span className="font-semibold text-[#191F28] tabular-nums">
                    {relayPendingCount}건
                  </span>
                </div>
                {relayLastError ? (
                  <p className="pt-1 text-[12px] font-semibold text-[#C92A2A]">
                    {relayLastError}
                  </p>
                ) : null}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={isRelaySyncing}
                  onClick={() => void handleRelaySyncNow()}
                  className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[14px] bg-[#0064FF] px-3 text-[14px] font-bold text-white transition-colors hover:bg-[#1B64DA] disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-4 w-4 shrink-0 ${isRelaySyncing ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>지금 동기화</span>
                </button>
                <button
                  type="button"
                  disabled={isRelaySyncing}
                  onClick={handleDisconnectRelay}
                  className="min-h-11 cursor-pointer whitespace-nowrap rounded-[14px] bg-[#F2F4F6] px-3 text-[14px] font-bold text-[#4E5968] transition-colors hover:bg-[#E5E8EB] disabled:opacity-50"
                >
                  연결 해제
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label
                  htmlFor="relay-sync-url"
                  className="block text-[13px] font-semibold text-[#191F28]"
                >
                  Relay 주소
                </label>
                <input
                  id="relay-sync-url"
                  type="url"
                  value={relayUrlDraft}
                  onChange={(event) => setRelayUrlDraft(event.target.value)}
                  placeholder="https://relay.example.workers.dev"
                  autoComplete="off"
                  className="min-h-11 w-full rounded-[12px] bg-[#F2F4F6] px-3.5 text-base text-[#191F28] placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-[#0064FF]"
                />
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="relay-pairing-code"
                    className="block text-[13px] font-semibold text-[#191F28]"
                  >
                    6자리 페어링 코드
                  </label>
                  <input
                    id="relay-pairing-code"
                    type="text"
                    inputMode="text"
                    maxLength={20}
                    value={pairingCodeDraft}
                    onChange={(event) =>
                      setPairingCodeDraft(
                        normalizePairingCode(event.target.value).slice(0, 6),
                      )
                    }
                    placeholder="AB23CD"
                    autoComplete="off"
                    className="min-h-11 w-full rounded-[12px] bg-[#F2F4F6] px-3.5 font-mono text-base font-bold tracking-[0.2em] text-[#191F28] placeholder:font-sans placeholder:font-normal placeholder:tracking-normal placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-[#0064FF]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="relay-device-name"
                    className="block text-[13px] font-semibold text-[#191F28]"
                  >
                    기기 이름
                  </label>
                  <input
                    id="relay-device-name"
                    type="text"
                    maxLength={80}
                    value={deviceNameDraft}
                    onChange={(event) => setDeviceNameDraft(event.target.value)}
                    placeholder="내 스마트폰"
                    autoComplete="off"
                    className="min-h-11 w-full rounded-[12px] bg-[#F2F4F6] px-3.5 text-base text-[#191F28] placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-[#0064FF]"
                  />
                </div>
              </div>

              <button
                type="button"
                disabled={!canSubmitPairing}
                onClick={() => void handlePairWithRelay()}
                className="min-h-12 w-full cursor-pointer whitespace-nowrap rounded-[14px] bg-[#0064FF] px-4 text-[15px] font-bold text-white transition-colors hover:bg-[#1B64DA] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {isPairingSubmitting ? '연결하고 동기화하는 중...' : '연결하기'}
              </button>

              <p className="text-[12px] leading-relaxed text-[#6B7684]">
                기기 인증 토큰은 이 브라우저의 분리된 로컬 저장소에만 보관되며 JSON 백업이나 동기화 데이터에는 포함되지 않아요.
              </p>
            </div>
          )}

          {relayFeedback ? (
            <p
              role={relayFeedback.tone === 'error' ? 'alert' : 'status'}
              className={`rounded-[12px] px-3.5 py-2.5 text-[13px] font-semibold ${
                relayFeedback.tone === 'error'
                  ? 'bg-[#FFEBEE] text-[#C92A2A]'
                  : 'bg-[#E8FAF0] text-[#027A48]'
              }`}
            >
              {relayFeedback.text}
            </p>
          ) : null}
        </section>

        {/* 2. AI 코치 및 매일 아침 자동 생성 설정 */}
        <section aria-label="AI 코치 설정" className="space-y-2.5">
          <h3 className="px-1 text-[13px] font-bold text-[#6B7684]">
            AI 코치 설정
          </h3>
          <div className="space-y-3 rounded-[20px] border border-[#E5E8EB]/80 bg-white p-4">
            <div className="flex items-center justify-between gap-2 pb-1">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] bg-[#F2F4F6] text-[#0064FF]">
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                </span>
                <span className="text-[14px] font-bold text-[#191F28]">
                  AI 엔진
                </span>
              </div>
              <span className="rounded-full bg-[#E8F3FF] px-3 py-1 text-[12px] font-bold text-[#0064FF]">
                {aiEngineLabel}
              </span>
            </div>

            {/* 매일 아침 자동 식단/운동 생성 */}
            <div className="space-y-2.5 rounded-[14px] bg-[#F8FAFC] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Clock
                    className="h-4 w-4 shrink-0 text-[#0064FF]"
                    aria-hidden="true"
                  />
                  <span className="text-[13px] font-bold text-[#191F28]">
                    매일 아침 자동 식단/운동 생성
                  </span>
                </div>
                <span className="text-[11px] font-semibold text-[#6B7684] tabular-nums">
                  {isSavingMorning
                    ? '저장 중...'
                    : `마지막 생성: ${lastMorningAutoDateISO ?? '기록 없음'}`}
                </span>
              </div>

              {hubDetected && hubBaseUrl ? (
                <div className="space-y-2.5">
                  <ToggleSwitch
                    label="매일 아침 자동 생성 켜기"
                    description="Mac 허브가 지정 시각에 오늘 계획을 자동으로 준비해요"
                    checked={morningAutoEnabled}
                    onChange={(checked) => {
                      setMorningAutoEnabled(checked);
                      void handleSaveMorningConfig({
                        morningAutoEnabled: checked,
                      });
                    }}
                  />

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label
                        htmlFor="settings-morning-time"
                        className="block text-[12px] font-semibold text-[#4E5968]"
                      >
                        실행 시각
                      </label>
                      <input
                        id="settings-morning-time"
                        type="time"
                        value={morningTimeHHMM}
                        disabled={!morningAutoEnabled}
                        onChange={(e) => {
                          setMorningTimeHHMM(e.target.value);
                          latestMorningDraftRef.current = {
                            ...latestMorningDraftRef.current,
                            morningTimeHHMM: e.target.value,
                          };
                        }}
                        onBlur={() => {
                          const nextTime =
                            latestMorningDraftRef.current.morningTimeHHMM.trim();
                          if (
                            nextTime ===
                            confirmedMorningRef.current.morningTimeHHMM
                          ) {
                            return;
                          }
                          void handleSaveMorningConfig({
                            morningTimeHHMM: nextTime,
                          });
                        }}
                        className="min-h-10 w-full rounded-[10px] border border-[#E5E8EB] bg-white px-3 text-[13px] font-semibold text-[#191F28] tabular-nums disabled:opacity-50"
                      />
                    </div>

                    <div className="space-y-1">
                      <span className="block text-[12px] font-semibold text-[#4E5968]">
                        생성 범위
                      </span>
                      <div className="grid grid-cols-3 gap-1 rounded-[10px] border border-[#E5E8EB] bg-white p-1">
                        {MORNING_SCOPE_OPTIONS.map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            disabled={!morningAutoEnabled}
                            aria-pressed={morningScope === opt.value}
                            onClick={() => {
                              setMorningScope(opt.value);
                              void handleSaveMorningConfig({
                                morningScope: opt.value,
                              });
                            }}
                            className={`min-h-8 cursor-pointer whitespace-nowrap rounded-[8px] px-1.5 text-[11px] font-bold transition-colors disabled:opacity-50 ${
                              morningScope === opt.value
                                ? 'bg-[#E8F3FF] text-[#0064FF]'
                                : 'text-[#6B7684]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-[12px] leading-relaxed text-[#6B7684]">
                  Mac 데스크톱 허브에서 매일 아침 자동 생성 시각과 범위를 설정할 수 있어요 (기본 {morningTimeHHMM}, 식단 + 운동).
                </p>
              )}
            </div>

            <ToggleSwitch
              label="식단 및 운동 자동 재구성 알림"
              description="컨디션 변화에 맞춰 계획을 자동으로 조정해 알려드려요"
              checked={autoCoachReplanNotice}
              onChange={(checked) =>
                updateSettings({ autoCoachReplanNotice: checked })
              }
            />

            <ToggleSwitch
              label="휴식 종료 차임벨 소리 켜기"
              checked={settings.soundEnabled}
              onChange={(checked) => updateSettings({ soundEnabled: checked })}
            />

            <ToggleSwitch
              label="터치 및 타이머 진동 켜기"
              checked={settings.vibrationEnabled}
              onChange={(checked) =>
                updateSettings({ vibrationEnabled: checked })
              }
            />
          </div>
        </section>

        {/* 3. 신체 및 단위 설정 */}
        <section aria-label="신체 및 단위 설정" className="space-y-2.5">
          <h3 className="px-1 text-[13px] font-bold text-[#6B7684]">
            신체 및 단위 설정
          </h3>
          <div className="space-y-3 rounded-[20px] border border-[#E5E8EB]/80 bg-white p-4">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[14px] font-bold text-[#191F28]">
                  체중 단위
                </span>
                <div
                  role="group"
                  aria-label="체중 단위 선택"
                  className="inline-flex rounded-full bg-[#F2F4F6] p-1"
                >
                  {(['kg', 'lb'] as const).map((unit) => {
                    const selected = weightUnit === unit;
                    return (
                      <button
                        key={unit}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          triggerHapticLight();
                          updateSettings({ weightUnit: unit });
                        }}
                        className={`min-h-8 cursor-pointer rounded-full px-3.5 text-[13px] font-bold transition-colors ${
                          selected
                            ? 'bg-[#E8F3FF] text-[#0064FF]'
                            : 'text-[#6B7684] hover:text-[#191F28]'
                        }`}
                      >
                        {unit}
                      </button>
                    );
                  })}
                </div>
              </div>
              <p className="text-[11px] text-[#6B7684]">
                선호 표시 단위로 저장되며 내부 기록은 kg 기준으로 안전하게 보관돼요
              </p>
            </div>

            <ToggleSwitch
              label="목표 칼로리 및 탄단지 자동 계산"
              description="최근 체중과 활동량을 바탕으로 매일 자동 계산해요"
              checked={autoMacroCalc}
              onChange={(checked) => updateSettings({ autoMacroCalc: checked })}
            />

            <CollapsibleSection title="기준 1RM 및 체중 수정">
              <div className="space-y-3">
                <NumberStepper
                  label="벤치프레스 1RM"
                  value={userProfile.baseOneRm.bench}
                  step={2.5}
                  min={0}
                  max={400}
                  unitLabel="kg"
                  allowDecimal
                  onChange={(bench) => updateBaseOneRm({ bench })}
                />
                <NumberStepper
                  label="백 스쿼트 1RM"
                  value={userProfile.baseOneRm.squat}
                  step={2.5}
                  min={0}
                  max={500}
                  unitLabel="kg"
                  allowDecimal
                  onChange={(squat) => updateBaseOneRm({ squat })}
                />
                <NumberStepper
                  label="데드리프트 1RM"
                  value={userProfile.baseOneRm.deadlift}
                  step={2.5}
                  min={0}
                  max={500}
                  unitLabel="kg"
                  allowDecimal
                  onChange={(deadlift) => updateBaseOneRm({ deadlift })}
                />
                <NumberStepper
                  label="OHP 1RM"
                  value={userProfile.baseOneRm.ohp}
                  step={2.5}
                  min={0}
                  max={300}
                  unitLabel="kg"
                  allowDecimal
                  onChange={(ohp) => updateBaseOneRm({ ohp })}
                />
                <NumberStepper
                  label="체중 (kg)"
                  value={userProfile.weightKg}
                  step={0.5}
                  min={30}
                  max={250}
                  unitLabel="kg"
                  allowDecimal
                  onChange={(weightKg) => updateUserProfile({ weightKg })}
                />
              </div>
            </CollapsibleSection>
          </div>
        </section>

        {/* 4. 앱 업데이트 (OTA) */}
        <section
          aria-label="앱 업데이트 설정"
          className="space-y-3 rounded-[20px] border border-[#E5E8EB]/80 bg-white p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[15px] font-bold text-[#191F28]">
              앱 업데이트
            </h3>
            <span
              className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-3 py-1 text-[12px] font-bold ${otaBadge.className}`}
            >
              {otaBadge.label}
            </span>
          </div>

          <div className="space-y-1.5 rounded-[14px] bg-[#F2F4F6] px-3.5 py-3 text-[13px]">
            {otaIsNative ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#4E5968]">네이티브 버전</span>
                  <span className="font-semibold text-[#191F28] tabular-nums">
                    {otaNativeVersion
                      ? `v${otaNativeVersion}`
                      : otaNativeVersionError || otaStatus === 'error'
                        ? '확인 실패'
                        : '확인 중'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#4E5968]">번들 버전</span>
                  <span className="font-semibold text-[#191F28] tabular-nums">
                    v{otaBundleVersion}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#4E5968]">마지막 확인</span>
                  <span className="font-semibold text-[#191F28] tabular-nums">
                    {formatLocalTimestamp(otaLastCheckedAt)}
                  </span>
                </div>
                {otaReadyBundle ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#4E5968]">준비된 버전</span>
                    <span className="font-semibold text-[#027A48] tabular-nums">
                      v{otaReadyBundle.version}
                    </span>
                  </div>
                ) : null}
                {otaStatus === 'native_update_required' &&
                otaMinNativeVersion ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#4E5968]">필요한 APK</span>
                    <span className="font-semibold text-[#B45309] tabular-nums">
                      v{otaMinNativeVersion} 이상
                    </span>
                  </div>
                ) : null}
                {otaLastError ? (
                  <p className="pt-1 text-[12px] font-semibold text-[#C92A2A]">
                    {otaLastError}
                  </p>
                ) : null}
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#4E5968]">현재 버전</span>
                  <span className="font-semibold text-[#191F28] tabular-nums">
                    v{otaBundleVersion}
                  </span>
                </div>
                <p className="pt-1 text-[12px] leading-relaxed text-[#4E5968]">
                  웹 환경에서는 새 버전이 배포될 때마다 자동으로 최신 화면이 반영돼요.
                </p>
              </>
            )}
          </div>

          {otaIsNative ? (
            <div className="space-y-2">
              <div
                className={`grid gap-2 ${otaReadyBundle ? 'grid-cols-2' : 'grid-cols-1'}`}
              >
                <button
                  type="button"
                  disabled={otaBusy || isApplyingOta}
                  onClick={() => void handleCheckOtaUpdate()}
                  className="inline-flex min-h-11 min-w-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[14px] bg-[#F2F4F6] px-3 text-[14px] font-bold text-[#191F28] transition-colors hover:bg-[#E5E8EB] disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-4 w-4 shrink-0 ${otaBusy ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{otaBusy ? '확인 중...' : '업데이트 확인'}</span>
                </button>

                {otaReadyBundle ? (
                  <button
                    type="button"
                    disabled={isApplyingOta || Boolean(activeSession)}
                    onClick={() => void handleApplyOtaUpdate()}
                    className="inline-flex min-h-11 min-w-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-[14px] bg-[#0064FF] px-3 text-[14px] font-bold text-white transition-colors hover:bg-[#1B64DA] disabled:opacity-50"
                  >
                    {isApplyingOta ? '적용 중...' : '지금 적용'}
                  </button>
                ) : null}
              </div>

              {otaReadyBundle && activeSession ? (
                <p className="text-[12px] leading-relaxed text-[#4E5968]">
                  운동 진행 중에는 운동을 마친 뒤 업데이트를 적용할 수 있어요.
                </p>
              ) : null}

              {otaStatus === 'native_update_required' ? (
                <a
                  href={otaReleaseUrl ?? DEFAULT_OTA_RELEASE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-[14px] bg-[#FFF4E5] px-4 text-[14px] font-bold text-[#B45309] transition-colors hover:bg-[#FFE8C8]"
                >
                  <ExternalLink
                    className="h-4 w-4 shrink-0"
                    aria-hidden="true"
                  />
                  <span>릴리스 페이지에서 새 APK 받기</span>
                </a>
              ) : null}
            </div>
          ) : null}
        </section>

        {/* 5. 데이터 백업 및 모드 */}
        <section
          aria-label="데이터 백업 및 앱 설치"
          className="space-y-3 rounded-[20px] border border-[#E5E8EB]/80 bg-white p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[15px] font-bold text-[#191F28]">
              데이터 백업 및 앱 설치
            </h3>
            <span className="whitespace-nowrap rounded-full bg-[#E8F3FF] px-2.5 py-0.5 text-[11px] font-bold text-[#0064FF]">
              {isDemoMode ? '체험 데이터 사용 중' : '내 실전 기록 모드'}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={handleExportBackup}
              className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[12px] bg-[#F2F4F6] px-3 text-[13px] font-bold text-[#191F28] transition-colors hover:bg-[#E5E8EB]"
            >
              <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>JSON 백업 내보내기</span>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[12px] bg-[#F2F4F6] px-3 text-[13px] font-bold text-[#191F28] transition-colors hover:bg-[#E5E8EB]"
            >
              <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>JSON 백업 불러오기</span>
            </button>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            aria-label="JSON 백업 파일 선택"
            onChange={(event) => void handleFileChange(event)}
            className="sr-only text-base"
          />

          {backupFeedback ? (
            <p
              role={backupFeedback.tone === 'error' ? 'alert' : 'status'}
              className={`rounded-[12px] px-3.5 py-2.5 text-[13px] font-semibold ${
                backupFeedback.tone === 'error'
                  ? 'bg-[#FFEBEE] text-[#C92A2A]'
                  : 'bg-[#E8FAF0] text-[#027A48]'
              }`}
            >
              {backupFeedback.text}
            </p>
          ) : null}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={handleLoadDemo}
              className="min-h-11 cursor-pointer whitespace-nowrap rounded-[12px] bg-[#F2F4F6] px-3 text-[13px] font-bold text-[#191F28] transition-colors hover:bg-[#E5E8EB]"
            >
              3주 샘플 기록 불러오기
            </button>
            <button
              type="button"
              onClick={handleResetToLiveClick}
              className="min-h-11 cursor-pointer whitespace-nowrap rounded-[12px] bg-[#F2F4F6] px-3 text-[13px] font-bold text-[#4E5968] transition-colors hover:bg-[#E5E8EB]"
            >
              내 실전 기록으로 초기화
            </button>
          </div>

          {confirmLiveReset ? (
            <div
              role="alert"
              className="space-y-2.5 rounded-[14px] bg-[#FFEBEE] p-3.5"
            >
              <p className="text-[13px] font-semibold text-[#C92A2A]">
                정말 실전 기록을 비우고 1주차부터 시작할까요?
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleConfirmLiveReset}
                  className="min-h-10 cursor-pointer rounded-[12px] bg-[#C92A2A] px-3 text-[13px] font-bold text-white"
                >
                  기록 초기화하기
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmLiveReset(false)}
                  className="min-h-10 cursor-pointer rounded-[12px] bg-white px-3 text-[13px] font-semibold text-[#191F28]"
                >
                  취소
                </button>
              </div>
            </div>
          ) : null}

          {canInstallPwa && onInstallPwa ? (
            <button
              type="button"
              onClick={() => {
                triggerHapticLight();
                onInstallPwa();
              }}
              className="inline-flex min-h-11 w-full cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-[14px] bg-[#0064FF] px-4 text-[14px] font-bold text-white transition-colors hover:bg-[#1B64DA]"
            >
              <Smartphone className="h-4 w-4" aria-hidden="true" />
              <span>홈 화면에 앱 설치하기</span>
            </button>
          ) : null}

          <a
            href={APK_DOWNLOAD_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-[14px] bg-[#E8F3FF] px-4 text-[14px] font-bold text-[#0064FF] transition-colors hover:bg-[#D5E8FF]"
          >
            <Smartphone className="h-4 w-4" aria-hidden="true" />
            <span>Android 설치 파일(APK) 받기</span>
          </a>
        </section>
      </div>
    </BottomSheet>
  );
}
