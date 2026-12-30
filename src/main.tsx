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
