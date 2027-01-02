import { useEffect, useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { useAppSettings, useAppStoreActions } from '../../store/useAppStore';
import { isNativeApp } from '../../native/pttNative';
import { IS_EXTENSION_BUILD, isExtensionApp } from '../../native/extensionEnv';
import { isDemoMode } from '../../lib/demoMode';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function PwaInstallPrompt() {
  const settings = useAppSettings();
  const { updateSettings } = useAppStoreActions();
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isIosSafari, setIsIosSafari] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);

  useEffect(() => {
    if (IS_EXTENSION_BUILD || isNativeApp() || isExtensionApp()) return;
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    setIsStandalone(standalone);

    const ua = window.navigator.userAgent;
    const isIpadOs =
      window.navigator.platform === 'MacIntel' && (window.navigator.maxTouchPoints ?? 0) > 1;
    const ios = (/iPad|iPhone|iPod/.test(ua) || isIpadOs) && !('MSStream' in window);
    const safari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
    setIsIosSafari(ios && safari);

    const handler = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  if (IS_EXTENSION_BUILD || isNativeApp() || isExtensionApp() || isDemoMode() || isStandalone || settings.pwaBannerDismissed) return null;
  if (!deferredPrompt && !isIosSafari) return null;

  const handleInstall = async () => {
    if (!deferredPrompt) return;
    const promptEvent = deferredPrompt;
    try {
      await promptEvent.prompt();
      await promptEvent.userChoice;
    } catch {
      // Ignore InvalidStateError / AbortError if prompt was already consumed or cancelled
    } finally {
      setDeferredPrompt(null);
    }
  };

  return (
    <div
      data-top-banner="true"
      className="pt-safe pl-safe pr-safe shrink-0 border-b border-emerald-500/20 bg-emerald-500/10 text-xs text-emerald-200"
    >
      <div className="flex w-full items-center justify-between gap-2 px-3.5 py-2 md:pl-4 md:pr-3">
        <div className="flex min-w-0 items-center gap-2">
          {deferredPrompt ? (
            <Download className="h-4 w-4 shrink-0 text-emerald-400" />
          ) : (
            <Share className="h-4 w-4 shrink-0 text-emerald-400" />
          )}
          <span className="truncate">
            {deferredPrompt
              ? '將 MinPtt 安裝到主畫面，享有全螢幕無廣告 App 體驗'
              : '點選 Safari 底部「分享」→「加入主畫面」即可當作獨立 App 使用'}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {deferredPrompt && (
            <button
              type="button"
              onClick={handleInstall}
              className="inline-flex min-h-[2.125rem] items-center justify-center rounded-lg bg-emerald-500 px-3 py-1.5 text-[0.75rem] font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110"
            >
              安裝
            </button>
          )}
          <button
            type="button"
            onClick={() => updateSettings({ pwaBannerDismissed: true })}
            aria-label="關閉安裝提示"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-emerald-300 transition active:scale-95 hover:bg-black/15"
            title="不再顯示"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
