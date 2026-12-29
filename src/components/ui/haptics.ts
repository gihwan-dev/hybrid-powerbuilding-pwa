import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';

export type HapticFeedbackKind =
  | 'light'
  | 'medium'
  | 'success'
  | 'warning'
  | 'error';

function canUseNativeHaptics(): boolean {
  try {
    return (
      typeof Capacitor !== 'undefined' &&
      typeof Capacitor.isNativePlatform === 'function' &&
      Capacitor.isNativePlatform()
    );
  } catch {
    return false;
  }
}

export async function triggerHaptic(
  kind: HapticFeedbackKind = 'light',
): Promise<void> {
  if (!canUseNativeHaptics()) {
    return;
  }

  try {
    switch (kind) {
      case 'light':
        await Haptics.impact({ style: ImpactStyle.Light });
        return;
      case 'medium':
        await Haptics.impact({ style: ImpactStyle.Medium });
        return;
      case 'success':
        await Haptics.notification({ type: NotificationType.Success });
        return;
      case 'warning':
        await Haptics.notification({ type: NotificationType.Warning });
        return;
      case 'error':
        await Haptics.notification({ type: NotificationType.Error });
        return;
    }
  } catch {
    // No-op when haptics are unavailable on device or simulator
  }
}

export function triggerHapticLight(): void {
  void triggerHaptic('light');
}

export function triggerHapticMedium(): void {
  void triggerHaptic('medium');
}

export function triggerHapticSuccess(): void {
  void triggerHaptic('success');
}
