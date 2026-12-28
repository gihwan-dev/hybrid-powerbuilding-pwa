import {
  ChevronDown,
  Download,
  ExternalLink,
  RefreshCw,
  Smartphone,
  Upload,
} from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { normalizePairingCode } from '@liftlog/sync-protocol';
import { BottomSheet, NumberStepper, showToast } from '../../components/ui';
import type { CycleWeek } from '../../domain/types';
import { useSoundHaptics } from '../../hooks/useSoundHaptics';
import {
  clearGitHubSyncConfig,
  isGitHubSyncConfigured,
  loadGitHubSyncConfig,
  sanitizeGitHubSyncConfig,
  saveGitHubSyncConfig,
  type GitHubSyncConfig,
} from '../../services/github-sync-storage';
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
import { syncManager, useSyncUiStore } from '../../services/sync-manager';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';

export interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  canInstallPwa?: boolean;
  onInstallPwa?: () => void;
}

const CYCLE_WEEKS: readonly { week: CycleWeek; label: string }[] = [
  { week: 1, label: '1주' },
  { week: 2, label: '2주' },
  { week: 3, label: '3주' },
  { week: 4, label: '4주' },
  { week: 5, label: '5주' },
  { week: 6, label: '6주(디로드)' },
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
  const currentCycleWeek = useWorkoutStore((s) => s.currentCycleWeek);
  const userProfile = useWorkoutStore((s) => s.userProfile);
  const weightLogs = useWorkoutStore((s) => s.weightLogs);
  const f45Logs = useWorkoutStore((s) => s.f45Logs);
  const recoveryLogs = useWorkoutStore((s) => s.recoveryLogs);
  const bodyCheckInLogs = useWorkoutStore((s) => s.bodyCheckInLogs);
  const settings = useWorkoutStore((s) => s.settings);
  const aiPlan = useWorkoutStore((s) => s.aiPlan);
  const aiCoachReport = useWorkoutStore((s) => s.aiCoachReport);
  const syncMeta = useWorkoutStore((s) => s.syncMeta);
  const activeSession = useWorkoutStore((s) => s.activeSession);

  const loadDemoData = useWorkoutStore((s) => s.loadDemoData);
  const resetToLiveCleanState = useWorkoutStore((s) => s.resetToLiveCleanState);
  const setCycleWeek = useWorkoutStore((s) => s.setCycleWeek);
  const updateBaseOneRm = useWorkoutStore((s) => s.updateBaseOneRm);
  const updateUserProfile = useWorkoutStore((s) => s.updateUserProfile);
  const updateSettings = useWorkoutStore((s) => s.updateSettings);
  const clearSyncError = useWorkoutStore((s) => s.clearSyncError);
  const exportBackupJson = useWorkoutStore((s) => s.exportBackupJson);
  const importBackupJson = useWorkoutStore((s) => s.importBackupJson);

  const isSyncing = useSyncUiStore((s) => s.isSyncing);
  const isTesting = useSyncUiStore((s) => s.isTesting);
  const setIsTesting = useSyncUiStore((s) => s.setIsTesting);
  const bumpConfigVersion = useSyncUiStore((s) => s.bumpConfigVersion);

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

  const { triggerTapHaptic } = useSoundHaptics();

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
  const [syncDraft, setSyncDraft] = useState<GitHubSyncConfig>(() =>
    loadGitHubSyncConfig(),
  );
  const [isSyncSaved, setIsSyncSaved] = useState(() =>
    isGitHubSyncConfigured(loadGitHubSyncConfig()),
  );
  const [syncFeedback, setSyncFeedback] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);
  const [backupFeedback, setBackupFeedback] = useState<{
    tone: 'success' | 'error';
    text: string;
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
    setSyncFeedback(null);
    setRelayFeedback(null);
    useRelaySyncUiStore.getState().syncFromStorage();
    const loadedRelay = loadRelaySyncConfig();
    setDeviceNameDraft(loadedRelay.deviceName || inferDefaultDeviceName());
    setRelayUrlDraft((prev) => loadedRelay.relayUrl || prev);

    const loaded = loadGitHubSyncConfig();
    setSyncDraft(loaded);
    setIsSyncSaved(isGitHubSyncConfigured(loaded));
    if (otaIsNative && !otaNativeVersion && !otaNativeVersionError) {
      void otaUpdater.refreshCurrentVersion();
    }
  }, [open, otaIsNative, otaNativeVersion, otaNativeVersionError]);

  useEffect(() => {
    if (!open || !pendingPairingPrefill) return;
    const loadedRelay = loadRelaySyncConfig();
    const currentlyPaired = isRelaySyncConfigured(loadedRelay);

    if (currentlyPaired) {
      // Protect existing hub connection from being silently overwritten by an external link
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
    triggerTapHaptic();
    loadDemoData();
    setConfirmLiveReset(false);
    showToast('3주 샘플 기록을 불러왔어요');
  };

  const handleResetToLiveClick = () => {
    triggerTapHaptic();
    if (hasLiveLogs) {
      setConfirmLiveReset(true);
      return;
    }
    resetToLiveCleanState();
    setConfirmLiveReset(false);
    showToast('내 기록 모드로 1주차부터 시작해요');
  };

  const handleConfirmLiveReset = () => {
    triggerTapHaptic();
    resetToLiveCleanState();
    setConfirmLiveReset(false);
    showToast('실전 기록을 비우고 1주차부터 새로 시작해요');
  };

  const pendingUploadCount =
    syncMeta.pendingLogDates.length +
    syncMeta.pendingRequestDates.length +
    (syncMeta.profileDirty ? 1 : 0);

  const lastSyncIso = (() => {
    if (syncMeta.lastPushAt && syncMeta.lastPullAt) {
      return syncMeta.lastPushAt >= syncMeta.lastPullAt
        ? syncMeta.lastPushAt
        : syncMeta.lastPullAt;
    }
    return syncMeta.lastPushAt ?? syncMeta.lastPullAt;
  })();

  const aiPlanStatusLabel = (() => {
    if (aiPlan && syncMeta.lastAiPlanStatus === 'loaded') {
      return `반영됨 (${formatLocalTimestamp(syncMeta.lastAiPlanAppliedAt)})`;
    }
    if (syncMeta.lastAiPlanStatus === 'not_found') {
      return '아직 AI 조정안 없음';
    }
    if (syncMeta.lastAiPlanStatus === 'error') {
      return '불러오기 오류';
    }
    if (aiPlan) {
      return `반영됨 (${formatLocalTimestamp(syncMeta.lastAiPlanAppliedAt)})`;
    }
    return '아직 확인하지 않았어요';
  })();

  const aiCoachStatusLabel = (() => {
    if (aiCoachReport && syncMeta.lastAiCoachStatus === 'loaded') {
      return `반영됨 (${formatLocalTimestamp(syncMeta.lastAiCoachAppliedAt)})`;
    }
    if (syncMeta.lastAiCoachStatus === 'not_found') {
      return '아직 코칭 리포트 없음';
    }
    if (syncMeta.lastAiCoachStatus === 'error') {
      return '불러오기 오류';
    }
    if (aiCoachReport) {
      return `반영됨 (${formatLocalTimestamp(syncMeta.lastAiCoachAppliedAt)})`;
    }
    return '아직 확인하지 않았어요';
  })();

  const normalizedPairingCode = normalizePairingCode(pairingCodeDraft).slice(0, 6);
  const canSubmitPairing =
    !isPairingSubmitting &&
    relayUrlDraft.trim().length > 0 &&
    normalizedPairingCode.length === 6;

  const relayStatusBadge = (() => {
    if (relayConnectionState === 'reauth_required') {
      return {
        label: '재연결 필요',
        className: 'bg-[#FFEBEE] text-[#C92A2A]',
      };
    }
    if (!isRelayPaired) {
      return {
        label: '연결 안 됨',
        className: 'bg-[#F2F4F6] text-[#4E5968]',
      };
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
      return {
        label: '동기화 중',
        className: 'bg-[#E8F3FF] text-[#1B64DA]',
      };
    }
    if (relayConnectionState === 'offline') {
      return {
        label: '오프라인 대기',
        className: 'bg-[#FFF5E6] text-[#B45309]',
      };
    }
    return {
      label: '연결됨',
      className: 'bg-[#E8FAF0] text-[#027A48]',
    };
  })();

  const handlePairWithRelay = async () => {
    triggerTapHaptic();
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
        showToast('허브와 연결했어요');
      } else {
        if (result.paired) {
          setPairingCodeDraft('');
          setRelayUrlDraft(urlCheck.url);
          setFromExternalPairingLink(false);
        }
        setRelayFeedback({
          tone: 'error',
          text: result.error ?? '허브 연결에 실패했어요. 코드를 다시 확인해 주세요.',
        });
      }
    } finally {
      setIsPairingSubmitting(false);
    }
  };

  const handleRelaySyncNow = async () => {
    triggerTapHaptic();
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
      showToast('허브 동기화를 완료했어요');
    } else if (result.error) {
      setRelayFeedback({ tone: 'error', text: result.error });
    }
  };

  const handleDisconnectRelay = () => {
    triggerTapHaptic();
    relaySyncManager.disconnect();
    setPairingCodeDraft('');
    setFromExternalPairingLink(false);
    setAlreadyPairedLinkNotice(false);
    setRelayFeedback({
      tone: 'success',
      text: '허브 연결을 해제하고 기기 토큰을 삭제했어요.',
    });
    showToast('허브 연결을 해제했어요');
  };

  const handleTestGitHubConnection = async () => {
    triggerTapHaptic();
    const cleaned = sanitizeGitHubSyncConfig(syncDraft);
    setSyncDraft(cleaned);

    if (!isGitHubSyncConfigured(cleaned)) {
      setSyncFeedback({
        tone: 'error',
        text: '사용자명, 데이터 레포명, 브랜치, PAT를 모두 입력해 주세요.',
      });
      return;
    }

    setIsTesting(true);
    setSyncFeedback(null);
    try {
      const result = await syncManager.testConnection(cleaned);
      if (result.ok) {
        saveGitHubSyncConfig(cleaned);
        bumpConfigVersion();
        setIsSyncSaved(true);
        clearSyncError();
        setSyncFeedback({
          tone: 'success',
          text: result.isPrivate
            ? '비공개 저장소 연결을 확인하고 설정을 저장했어요.'
            : '저장소 연결을 확인하고 설정을 저장했어요.',
        });
        showToast('GitHub 연결을 확인했어요');
      } else {
        setSyncFeedback({
          tone: 'error',
          text: result.error,
        });
      }
    } finally {
      setIsTesting(false);
    }
  };

  const handleSyncNow = async () => {
    triggerTapHaptic();
    const cleaned = sanitizeGitHubSyncConfig(syncDraft);
    setSyncDraft(cleaned);

    if (!isGitHubSyncConfigured(cleaned)) {
      setSyncFeedback({
        tone: 'error',
        text: '사용자명, 데이터 레포명, 브랜치, PAT를 모두 입력해 주세요.',
      });
      return;
    }

    saveGitHubSyncConfig(cleaned);
    bumpConfigVersion();
    setIsSyncSaved(true);
    setSyncFeedback(null);

    const result = await syncManager.syncNow();
    if (result.ok) {
      const aiText =
        result.pull.status === 'loaded' && result.pull.coachStatus === 'loaded'
          ? 'AI 조정안과 코칭 리포트를 반영했어요.'
          : result.pull.status === 'loaded'
            ? 'AI 조정안을 반영했어요.'
            : result.pull.coachStatus === 'loaded'
              ? 'AI 코칭 리포트를 반영했어요.'
              : '아직 AI 조정안이 없어 기록만 동기화했어요.';
      setSyncFeedback({
        tone: 'success',
        text: `동기화를 마쳤어요. ${aiText}`,
      });
      showToast('GitHub 동기화를 완료했어요');
    } else {
      setSyncFeedback({
        tone: 'error',
        text: result.error ?? '동기화를 완료하지 못했어요. 나중에 다시 시도해 주세요.',
      });
    }
  };

  const handleDisconnectGitHub = () => {
    triggerTapHaptic();
    clearGitHubSyncConfig();
    bumpConfigVersion();
    syncManager.resetPullCooldown();
    setSyncDraft({ owner: '', repo: '', branch: 'main', token: '' });
    setIsSyncSaved(false);
    clearSyncError();
    setSyncFeedback({
      tone: 'success',
      text: '연결을 해제하고 로컬 PAT를 삭제했어요.',
    });
    showToast('GitHub 연결을 해제했어요');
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
      return {
        label: '다운로드 중',
        className: 'bg-[#E8F3FF] text-[#1B64DA]',
      };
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
      return {
        label: '확인 실패',
        className: 'bg-[#FFEBEE] text-[#C92A2A]',
      };
    }
    if (otaStatus === 'up_to_date') {
      return {
        label: '최신 버전',
        className: 'bg-[#E8FAF0] text-[#027A48]',
      };
    }
    return {
      label: '최신 버전',
      className: 'bg-[#F2F4F6] text-[#4E5968]',
    };
  })();

  const handleCheckOtaUpdate = async () => {
    triggerTapHaptic();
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
    triggerTapHaptic();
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
    triggerTapHaptic();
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
      showToast('JSON 백업 파일을 내보냈어요');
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
        showToast('백업 데이터를 복원했어요');
      } else {
        setBackupFeedback({
          tone: 'error',
          text: result.error,
        });
      }
    } catch {
      setBackupFeedback({
        tone: 'error',
        text: '파일을 읽지 못했어요. JSON 파일인지 확인해 주세요.',
      });
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="설정 및 데이터 관리"
      description="주기화 주차, 기준 1RM, 알림 및 백업을 한곳에서 관리해요"
    >
      <div className="divide-y divide-[#F2F4F6]">
        <section className="space-y-3 pb-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[16px] font-bold text-[#191F28]">데이터 모드</h3>
            <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-[#E8F3FF] px-3 py-1 text-[12px] font-bold text-[#1B64DA]">
              {isDemoMode ? '체험 데이터 사용 중' : '내 실전 기록 모드'}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={handleLoadDemo}
              className="min-h-12 cursor-pointer rounded-[14px] bg-[#F2F4F6] px-4 text-[14px] font-bold text-[#191F28] hover:bg-[#E5E8EB] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              3주 샘플 기록 불러오기
            </button>
            <button
              type="button"
              onClick={handleResetToLiveClick}
              className="min-h-12 cursor-pointer rounded-[14px] bg-[#F2F4F6] px-4 text-[14px] font-bold text-[#4E5968] hover:bg-[#E5E8EB] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              내 실전 기록으로 초기화
            </button>
          </div>

          {confirmLiveReset ? (
            <div
              role="alert"
              className="space-y-3 rounded-[14px] bg-[#FFEBEE] p-4"
            >
              <p className="text-[14px] font-semibold leading-relaxed text-[#C92A2A]">
                정말 실전 기록을 비우고 1주차부터 시작할까요?
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleConfirmLiveReset}
                  className="min-h-12 cursor-pointer rounded-[14px] bg-[#C92A2A] px-3 text-[14px] font-bold text-white hover:bg-[#A61E1E] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                >
                  기록 초기화하기
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmLiveReset(false)}
                  className="min-h-12 cursor-pointer rounded-[14px] bg-white px-3 text-[14px] font-semibold text-[#191F28] hover:bg-[#F2F4F6] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                >
                  취소
                </button>
              </div>
            </div>
          ) : null}
        </section>

        <section className="space-y-3 py-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[16px] font-bold text-[#191F28]">
              주기화 주차 관리
            </h3>
            <span className="shrink-0 whitespace-nowrap text-[13px] font-semibold text-[#6B7684] tabular-nums">
              현재 {currentCycleWeek}주차
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {CYCLE_WEEKS.map(({ week, label }) => {
              const isSelected = currentCycleWeek === week;
              return (
                <button
                  key={week}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => {
                    triggerTapHaptic();
                    setCycleWeek(week);
                    showToast(`${label}로 변경했어요`);
                  }}
                  className={`min-h-12 min-w-0 cursor-pointer whitespace-nowrap rounded-[14px] px-1.5 text-[13px] font-bold min-[380px]:px-2 min-[380px]:text-[14px] tabular-nums active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
                    isSelected
                      ? 'bg-[#1B64DA] text-white hover:bg-[#1552B8]'
                      : 'bg-[#F2F4F6] text-[#4E5968] hover:bg-[#E5E8EB]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </section>

        <section className="space-y-4 py-5">
          <h3 className="text-[16px] font-bold text-[#191F28]">
            기준 1RM 및 체중
          </h3>

          <div className="space-y-4">
            <NumberStepper
              label="벤치프레스 1RM"
              value={userProfile.baseOneRm.bench}
              step={2.5}
              min={0}
              max={400}
              unitLabel="kg"
              allowDecimal
              onChange={(bench) => updateBaseOneRm({ bench })}
              onStepFeedback={triggerTapHaptic}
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
              onStepFeedback={triggerTapHaptic}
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
              onStepFeedback={triggerTapHaptic}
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
              onStepFeedback={triggerTapHaptic}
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
              onStepFeedback={triggerTapHaptic}
            />
          </div>
        </section>

        <section className="space-y-4 py-5">
          <h3 className="text-[16px] font-bold text-[#191F28]">알림</h3>

          <div className="space-y-2">
            <button
              type="button"
              role="switch"
              aria-checked={settings.soundEnabled}
              onClick={() => {
                triggerTapHaptic();
                updateSettings({ soundEnabled: !settings.soundEnabled });
              }}
              className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 rounded-[14px] bg-[#F2F4F6] px-4 py-2.5 text-left active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              <span className="text-[14px] font-semibold text-[#191F28]">
                휴식 종료 차임벨 소리 켜기
              </span>
              <span
                aria-hidden="true"
                className={`inline-flex h-7 w-12 shrink-0 items-center rounded-full p-0.5 ${
                  settings.soundEnabled ? 'bg-[#1B64DA]' : 'bg-[#6B7684]'
                }`}
              >
                <span
                  className={`h-6 w-6 rounded-full bg-white shadow-sm transition-transform duration-150 ${
                    settings.soundEnabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </span>
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={settings.vibrationEnabled}
              onClick={() => {
                updateSettings({ vibrationEnabled: !settings.vibrationEnabled });
              }}
              className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 rounded-[14px] bg-[#F2F4F6] px-4 py-2.5 text-left active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              <span className="text-[14px] font-semibold text-[#191F28]">
                터치 및 타이머 진동 켜기
              </span>
              <span
                aria-hidden="true"
                className={`inline-flex h-7 w-12 shrink-0 items-center rounded-full p-0.5 ${
                  settings.vibrationEnabled ? 'bg-[#1B64DA]' : 'bg-[#6B7684]'
                }`}
              >
                <span
                  className={`h-6 w-6 rounded-full bg-white shadow-sm transition-transform duration-150 ${
                    settings.vibrationEnabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </span>
            </button>
          </div>
        </section>

        <section className="space-y-4 py-5" aria-label="허브 연결 설정">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-[16px] font-bold text-[#191F28]">
                허브 연결 (6자리 페어링 코드)
              </h3>
              <p className="mt-0.5 text-[12px] leading-relaxed text-[#6B7684]">
                데스크톱 허브에서 발급한 코드로 모바일과 실시간 동기화해요
              </p>
            </div>
            <span
              className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-3 py-1 text-[12px] font-bold ${relayStatusBadge.className}`}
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
              <div className="space-y-1.5 rounded-[16px] bg-[#F2F4F6] px-4 py-3.5 text-[13px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#4E5968]">연결 기기</span>
                  <span className="font-semibold text-[#191F28]">
                    {relayConnectedDeviceName || '내 기기'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#4E5968]">Relay 주소</span>
                  <span className="max-w-[200px] truncate font-semibold text-[#191F28]">
                    {relayConnectedUrl}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#4E5968]">마지막 동기화</span>
                  <span className="font-semibold text-[#191F28] tabular-nums">
                    {formatLocalTimestamp(relayLastSyncAt)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#4E5968]">대기 중인 이벤트</span>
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
                  className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-1.5 rounded-[14px] bg-[#1B64DA] px-3 text-[14px] font-bold text-white hover:bg-[#1552B8] disabled:opacity-50 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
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
                  className="min-h-12 cursor-pointer rounded-[14px] bg-[#F2F4F6] px-3 text-[14px] font-bold text-[#4E5968] hover:bg-[#E5E8EB] disabled:opacity-50 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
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
                  className="block text-[14px] font-semibold text-[#191F28]"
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
                  className="min-h-12 w-full rounded-[14px] bg-[#F2F4F6] px-4 text-base text-[#191F28] placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="relay-pairing-code"
                    className="block text-[14px] font-semibold text-[#191F28]"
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
                    className="min-h-12 w-full rounded-[14px] bg-[#F2F4F6] px-4 font-mono text-base font-bold tracking-[0.2em] text-[#191F28] placeholder:font-sans placeholder:font-normal placeholder:tracking-normal placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="relay-device-name"
                    className="block text-[14px] font-semibold text-[#191F28]"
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
                    className="min-h-12 w-full rounded-[14px] bg-[#F2F4F6] px-4 text-base text-[#191F28] placeholder:text-[#6B7684] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                  />
                </div>
              </div>

              <button
                type="button"
                disabled={!canSubmitPairing}
                onClick={() => void handlePairWithRelay()}
                className="min-h-[52px] w-full cursor-pointer rounded-[14px] bg-[#1B64DA] px-4 text-[15px] font-bold text-white hover:bg-[#1552B8] disabled:cursor-not-allowed disabled:opacity-40 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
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
              className={`rounded-[14px] px-4 py-3 text-[13px] font-semibold ${
                relayFeedback.tone === 'error'
                  ? 'bg-[#FFEBEE] text-[#C92A2A]'
                  : 'bg-[#E8FAF0] text-[#027A48]'
              }`}
            >
              {relayFeedback.text}
            </p>
          ) : null}
        </section>

        <section className="py-5" aria-label="GitHub 동기화 설정">
          <details className="group space-y-4">
            <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 rounded-[14px] bg-[#F8FAFC] px-4 py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]">
              <div className="flex min-w-0 items-center gap-2">
                <ChevronDown
                  className="h-4 w-4 shrink-0 text-[#4E5968] transition-transform duration-150 group-open:rotate-180"
                  aria-hidden="true"
                />
                <span className="text-[15px] font-bold text-[#191F28]">
                  고급 / 기존 GitHub 동기화
                </span>
              </div>
              <span
                className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-3 py-1 text-[12px] font-bold ${
                  isSyncing
                    ? 'bg-[#E8F3FF] text-[#1B64DA]'
                    : isSyncSaved
                      ? 'bg-[#E8FAF0] text-[#027A48]'
                      : 'bg-[#F2F4F6] text-[#4E5968]'
                }`}
              >
                {isSyncing ? '동기화 중' : isSyncSaved ? '연결됨' : '연결 안 됨'}
              </span>
            </summary>

            <div className="space-y-4 pt-1">
              {isRelayPaired ? (
                <p className="rounded-[12px] bg-[#E8F3FF] px-3.5 py-2.5 text-[12px] font-semibold leading-relaxed text-[#1B64DA]">
                  허브 Relay가 기본 동기화 채널로 동작 중이에요. 기존 GitHub 동기화는 수동 백업이나 호환 용도로만 유지돼요.
                </p>
              ) : null}

          <div className="space-y-1.5 rounded-[14px] bg-[#F2F4F6] px-4 py-3 text-[13px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#4E5968]">마지막 동기화</span>
              <span className="font-semibold text-[#191F28] tabular-nums">
                {formatLocalTimestamp(lastSyncIso)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#4E5968]">대기 중인 업로드</span>
              <span className="font-semibold text-[#191F28] tabular-nums">
                {pendingUploadCount}건
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#4E5968]">AI 조정안</span>
              <span className="font-semibold text-[#191F28] tabular-nums">
                {aiPlanStatusLabel}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#4E5968]">AI 코칭 리포트</span>
              <span className="font-semibold text-[#191F28] tabular-nums">
                {aiCoachStatusLabel}
              </span>
            </div>
            {syncMeta.lastError ? (
              <p className="pt-1 text-[12px] font-semibold text-[#C92A2A]">
                {syncMeta.lastError}
              </p>
            ) : null}
          </div>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <label
                htmlFor="github-sync-owner"
                className="block text-[14px] font-semibold text-[#191F28]"
              >
                GitHub 사용자명
              </label>
              <input
                id="github-sync-owner"
                type="text"
                value={syncDraft.owner}
                onChange={(event) =>
                  setSyncDraft((prev) => ({
                    ...prev,
                    owner: event.target.value,
                  }))
                }
                placeholder="GitHub 아이디를 입력해요"
                autoComplete="off"
                className="min-h-12 w-full rounded-[14px] bg-[#F2F4F6] px-4 text-base text-[#191F28] placeholder:text-[#4E5968] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="github-sync-repo"
                  className="block text-[14px] font-semibold text-[#191F28]"
                >
                  데이터 레포명
                </label>
                <input
                  id="github-sync-repo"
                  type="text"
                  value={syncDraft.repo}
                  onChange={(event) =>
                    setSyncDraft((prev) => ({
                      ...prev,
                      repo: event.target.value,
                    }))
                  }
                  placeholder="liftlog-data"
                  autoComplete="off"
                  className="min-h-12 w-full rounded-[14px] bg-[#F2F4F6] px-4 text-base text-[#191F28] placeholder:text-[#4E5968] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="github-sync-branch"
                  className="block text-[14px] font-semibold text-[#191F28]"
                >
                  브랜치
                </label>
                <input
                  id="github-sync-branch"
                  type="text"
                  value={syncDraft.branch}
                  onChange={(event) =>
                    setSyncDraft((prev) => ({
                      ...prev,
                      branch: event.target.value,
                    }))
                  }
                  placeholder="main"
                  autoComplete="off"
                  className="min-h-12 w-full rounded-[14px] bg-[#F2F4F6] px-4 text-base text-[#191F28] placeholder:text-[#4E5968] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="github-sync-token"
                className="block text-[14px] font-semibold text-[#191F28]"
              >
                Fine-grained PAT
              </label>
              <input
                id="github-sync-token"
                type="password"
                value={syncDraft.token}
                onChange={(event) =>
                  setSyncDraft((prev) => ({
                    ...prev,
                    token: event.target.value,
                  }))
                }
                placeholder="github_pat_로 시작하는 토큰을 입력해요"
                autoComplete="off"
                className="min-h-12 w-full rounded-[14px] bg-[#F2F4F6] px-4 text-base text-[#191F28] placeholder:text-[#4E5968] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
              />
              <p className="text-[12px] leading-relaxed text-[#6B7684]">
                토큰은 이 기기의 브라우저 저장소에만 로컬 전용으로 보관되며 GitHub 데이터 파일과 JSON 백업에는 절대 포함되지 않아요.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={isTesting || isSyncing}
              onClick={() => void handleTestGitHubConnection()}
              className="min-h-12 cursor-pointer rounded-[14px] bg-[#F2F4F6] px-3 text-[14px] font-bold text-[#191F28] hover:bg-[#E5E8EB] disabled:opacity-50 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              {isTesting ? '확인 중...' : '연결 테스트'}
            </button>
            <button
              type="button"
              disabled={isTesting || isSyncing}
              onClick={() => void handleSyncNow()}
              className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-1.5 rounded-[14px] bg-[#1B64DA] px-3 text-[14px] font-bold text-white hover:bg-[#1552B8] disabled:opacity-50 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              <RefreshCw
                className={`h-4 w-4 shrink-0 ${isSyncing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>지금 동기화</span>
            </button>
          </div>

          <button
            type="button"
            disabled={isTesting || isSyncing}
            onClick={handleDisconnectGitHub}
            className="min-h-12 w-full cursor-pointer rounded-[14px] bg-[#F2F4F6] px-4 text-[14px] font-bold text-[#4E5968] hover:bg-[#E5E8EB] disabled:opacity-50 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            연결 해제
          </button>

          {syncFeedback ? (
            <p
              role={syncFeedback.tone === 'error' ? 'alert' : 'status'}
              className={`rounded-[14px] px-4 py-3 text-[13px] font-semibold ${
                syncFeedback.tone === 'error'
                  ? 'bg-[#FFEBEE] text-[#C92A2A]'
                  : 'bg-[#E8FAF0] text-[#027A48]'
              }`}
            >
              {syncFeedback.text}
            </p>
          ) : null}
            </div>
          </details>
        </section>

        <section className="space-y-3 py-5" aria-label="앱 업데이트 설정">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[16px] font-bold text-[#191F28]">
              앱 업데이트
            </h3>
            <span
              className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-3 py-1 text-[12px] font-bold ${otaBadge.className}`}
            >
              {otaBadge.label}
            </span>
          </div>

          <div className="space-y-1.5 rounded-[14px] bg-[#F2F4F6] px-4 py-3 text-[13px]">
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
                  className="inline-flex min-h-12 min-w-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[14px] bg-[#F2F4F6] px-3 text-[14px] font-bold text-[#191F28] hover:bg-[#E5E8EB] disabled:opacity-50 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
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
                    className="inline-flex min-h-12 min-w-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-[14px] bg-[#1B64DA] px-3 text-[14px] font-bold text-white hover:bg-[#1552B8] disabled:opacity-50 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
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
                  className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-[#FFF4E5] px-4 text-[14px] font-bold text-[#B45309] hover:bg-[#FFE8C8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
                >
                  <ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>릴리스 페이지에서 새 APK 받기</span>
                </a>
              ) : null}
            </div>
          ) : null}
        </section>

        <section className="space-y-3 pt-5">
          <h3 className="text-[16px] font-bold text-[#191F28]">
            백업 및 앱 설치
          </h3>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={handleExportBackup}
              className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-1.5 rounded-[14px] bg-[#F2F4F6] px-3 text-[14px] font-bold text-[#191F28] hover:bg-[#E5E8EB] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>JSON 백업 내보내기</span>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-1.5 rounded-[14px] bg-[#F2F4F6] px-3 text-[14px] font-bold text-[#191F28] hover:bg-[#E5E8EB] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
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
              className={`rounded-[14px] px-4 py-3 text-[13px] font-semibold ${
                backupFeedback.tone === 'error'
                  ? 'bg-[#FFEBEE] text-[#C92A2A]'
                  : 'bg-[#E8FAF0] text-[#027A48]'
              }`}
            >
              {backupFeedback.text}
            </p>
          ) : null}

          {canInstallPwa && onInstallPwa ? (
            <button
              type="button"
              onClick={() => {
                triggerTapHaptic();
                onInstallPwa();
              }}
              className="inline-flex min-h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-[14px] bg-[#1B64DA] px-4 text-[14px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              <Smartphone className="h-4 w-4" aria-hidden="true" />
              <span>홈 화면에 앱 설치하기</span>
            </button>
          ) : null}

          <a
            href={APK_DOWNLOAD_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-[#E8F3FF] px-4 text-[14px] font-bold text-[#1B64DA] hover:bg-[#D5E8FF] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            <Smartphone className="h-4 w-4" aria-hidden="true" />
            <span>Android 설치 파일(APK) 받기</span>
          </a>
        </section>
      </div>
    </BottomSheet>
  );
}
