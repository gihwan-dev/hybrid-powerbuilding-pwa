import { useEffect } from 'react';
import { otaUpdater } from '../services/ota-updater';

export function useOtaAutoUpdate(): void {
  useEffect(() => {
    void otaUpdater.checkForUpdates({ force: false });

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void otaUpdater.checkForUpdates({ force: false });
      }
    };

    const handleFocus = () => {
      void otaUpdater.checkForUpdates({ force: false });
    };

    const handleOnline = () => {
      void otaUpdater.checkForUpdates({ force: false });
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
    };
  }, []);
}
