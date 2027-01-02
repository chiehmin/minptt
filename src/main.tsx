import React from 'react';
import ReactDOM from 'react-dom/client';
import { SplashScreen } from '@capacitor/splash-screen';
import { isNativeApp } from './native/pttNative';
import { IS_EXTENSION_BUILD, isExtensionApp } from './native/extensionEnv';
import { isDemoMode } from './lib/demoMode';
import { installKeyboardInsetSync } from './lib/keyboardInset';
import App from './App';
import { ErrorBoundary } from './components/Layout/ErrorBoundary';
import './index.css';

installKeyboardInsetSync();

// Register PWA Service Worker only on Web (not inside Capacitor native WebView, Chrome extension, or Demo builds)
if (
  import.meta.env.PROD &&
  !IS_EXTENSION_BUILD &&
  !isNativeApp() &&
  !isExtensionApp() &&
  !isDemoMode() &&
  'serviceWorker' in navigator
) {
  const SW_RELOAD_GUARD_KEY = 'minptt_sw_chunk_reload_ts';
  let hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  const triggerGuardedReload = (): boolean => {
    if (reloading) return false;
    try {
      const now = Date.now();
      const prev = Number(window.sessionStorage.getItem(SW_RELOAD_GUARD_KEY) || '0');
      if (Number.isFinite(prev) && now - prev < 10_000) return false;
      window.sessionStorage.setItem(SW_RELOAD_GUARD_KEY, String(now));
    } catch {
      // Without sessionStorage we cannot guard against an infinite reload loop; skip auto-reload.
      return false;
    }
    reloading = true;
    window.location.reload();
    return true;
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    triggerGuardedReload();
  });
  window.addEventListener('vite:preloadError', (event) => {
    if (triggerGuardedReload()) {
      event.preventDefault();
    }
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary variant="app">
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);

if (isNativeApp()) {
  const hideSplash = () => {
    SplashScreen.hide().catch(() => {});
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(hideSplash));
  } else {
    hideSplash();
  }
}

// Dead-code-eliminated in all normal/store/demo builds (VITE_NATIVE_SMOKE is only set by verify:ios / verify:android).
if (import.meta.env.VITE_NATIVE_SMOKE === '1') {
  void import('./lib/nativeSmoke').then((m) => m.runNativeSmokeSuite());
}
