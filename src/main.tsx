import React from 'react';
import ReactDOM from 'react-dom/client';
import { SplashScreen } from '@capacitor/splash-screen';
import { isNativeApp } from './native/pttNative';
import { isDemoMode } from './lib/demoMode';
import { installKeyboardInsetSync } from './lib/keyboardInset';
import App from './App';
import { ErrorBoundary } from './components/Layout/ErrorBoundary';
import './index.css';

installKeyboardInsetSync();

// Register PWA Service Worker only on Web (not inside Capacitor native WebView or Demo builds)
if (import.meta.env.PROD && !isNativeApp() && !isDemoMode() && 'serviceWorker' in navigator) {
  const SW_RELOAD_GUARD_KEY = 'minptt_sw_chunk_reload_ts';
  const triggerGuardedReload = () => {
    try {
      const now = Date.now();
      const prev = Number(window.sessionStorage.getItem(SW_RELOAD_GUARD_KEY) || '0');
      if (Number.isFinite(prev) && now - prev < 10_000) return;
      window.sessionStorage.setItem(SW_RELOAD_GUARD_KEY, String(now));
    } catch {
      // sessionStorage may throw in restricted contexts; still allow reload once per page load
    }
    window.location.reload();
  };
  let hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    if (reloading) return;
    reloading = true;
    triggerGuardedReload();
  });
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    if (reloading) return;
    reloading = true;
    triggerGuardedReload();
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
