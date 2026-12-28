import { Capacitor } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import './index.css';
import { notifyOtaAppReady } from './services/ota-updater';

// Notify CapacitorUpdater immediately on native boot before any network calls
// so the 10-second rollback watchdog confirms the active bundle is healthy.
void notifyOtaAppReady();

async function configureNativeStatusBar(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await StatusBar.setOverlaysWebView({ overlay: false });
    await StatusBar.setStyle({ style: Style.Light });
    await StatusBar.setBackgroundColor({ color: '#F2F4F6' });
  } catch {
    // Ignore when StatusBar plugin is unavailable
  }
}

void configureNativeStatusBar();

// The Android app ships its web bundle inside the APK, so it needs no service
// worker. Older builds registered one, and it kept serving the cached old
// bundle after an APK update. Remove it (and its caches) and reload once.
// localStorage, where workout data lives, is not touched.
async function removeServiceWorkers(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  const registrations = await navigator.serviceWorker.getRegistrations();
  if (registrations.length === 0) return;
  await Promise.all(registrations.map((registration) => registration.unregister()));
  if ('caches' in window) {
    const keys = await caches.keys();
    await Promise.all(keys.map((key) => caches.delete(key)));
  }
  if (navigator.serviceWorker.controller) window.location.reload();
}

if (Capacitor.isNativePlatform()) {
  void removeServiceWorkers().catch(() => {
    // Leave the app running if the cleanup fails
  });
} else {
  registerSW({ immediate: true });
}

const rootElement = document.getElementById('root');

if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
