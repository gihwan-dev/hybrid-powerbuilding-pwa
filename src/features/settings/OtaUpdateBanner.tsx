import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import { showToast } from '../../components/ui';
import { useSoundHaptics } from '../../hooks/useSoundHaptics';
import { otaUpdater, useOtaUiStore } from '../../services/ota-updater';
import { useWorkoutStore } from '../../store/workout-store';

export function OtaUpdateBanner() {
  const isNative = useOtaUiStore((s) => s.isNative);
  const status = useOtaUiStore((s) => s.status);
  const readyBundle = useOtaUiStore((s) => s.readyBundle);
  const bannerDismissedVersion = useOtaUiStore((s) => s.bannerDismissedVersion);
  const dismissBannerForVersion = useOtaUiStore(
    (s) => s.dismissBannerForVersion,
  );
  const activeSession = useWorkoutStore((s) => s.activeSession);
  const { triggerTapHaptic } = useSoundHaptics();
  const [isApplying, setIsApplying] = useState(false);

  if (
    !isNative ||
    status !== 'ready' ||
    !readyBundle ||
    bannerDismissedVersion === readyBundle.version ||
    activeSession !== null
  ) {
    return null;
  }

  const handleApplyNow = async () => {
    triggerTapHaptic();
    setIsApplying(true);
    try {
      const result = await otaUpdater.applyReadyUpdate();
      if (!result.ok && result.error) {
        showToast(result.error);
      }
    } finally {
      setIsApplying(false);
    }
  };

  const handleDismiss = () => {
    triggerTapHaptic();
    dismissBannerForVersion(readyBundle.version);
  };

  return (
    <div className="px-4 pt-3">
      <section
        aria-label="앱 업데이트 알림"
        className="rounded-[20px] bg-white p-4 shadow-[0_1px_3px_rgba(15,23,42,0.06)] space-y-3"
      >
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#E8F3FF] text-[#1B64DA]">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="text-[14px] font-bold tracking-tight text-[#191F28] tabular-nums">
              새 버전(v{readyBundle.version})이 준비됐어요
            </p>
            <p className="text-[12px] leading-relaxed text-[#4E5968]">
              지금 바로 적용하거나 앱을 다시 실행하면 자동으로 반영돼요.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={isApplying}
            onClick={handleDismiss}
            className="min-h-11 cursor-pointer rounded-[14px] bg-[#F2F4F6] px-3 text-[13px] font-bold text-[#4E5968] hover:bg-[#E5E8EB] disabled:opacity-50 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            나중에
          </button>
          <button
            type="button"
            disabled={isApplying}
            onClick={() => void handleApplyNow()}
            className="min-h-11 cursor-pointer rounded-[14px] bg-[#1B64DA] px-3 text-[13px] font-bold text-white hover:bg-[#1552B8] disabled:opacity-50 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            {isApplying ? '적용 중...' : '지금 적용'}
          </button>
        </div>
      </section>
    </div>
  );
}
