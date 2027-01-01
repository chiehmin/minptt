package dev.cmwang.minptt;

import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.lifecycle.Lifecycle;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    private static final long RENDERER_RECOVERY_COOLDOWN_MS = 15_000L;
    private static long lastRendererRecoveryMs = -RENDERER_RECOVERY_COOLDOWN_MS;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private boolean rendererRecoveryPending = false;
    private boolean pendingRendererRecreate = false;
    private boolean resettingWebViewScroll = false;

    private void snapWebViewScrollToOrigin(View view) {
        if (resettingWebViewScroll) {
            return;
        }
        resettingWebViewScroll = true;
        try {
            view.scrollTo(0, 0);
        } finally {
            resettingWebViewScroll = false;
        }
    }

    /**
     * Prevents Chromium WebView >= 139 from double-handling IME insets or panning the outer
     * document above the edge-to-edge status bar while Capacitor's SystemBars already reserves
     * IME height via decorView bottom padding (adjustResize layout pass).
     */
    private void configureWebViewViewportGuards(WebView webView) {
        ViewCompat.setOnApplyWindowInsetsListener(webView, (v, insets) -> {
            WindowInsetsCompat target = insets;
            Window window = getWindow();
            if (window != null) {
                int softInputAdjust =
                    window.getAttributes().softInputMode & WindowManager.LayoutParams.SOFT_INPUT_MASK_ADJUST;
                boolean isAdjustNothing = softInputAdjust == WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING;
                int decorPadBottom = window.getDecorView() != null ? window.getDecorView().getPaddingBottom() : 0;
                Insets imeInsets = insets.getInsets(WindowInsetsCompat.Type.ime());
                if (!isAdjustNothing && decorPadBottom > 0 && imeInsets.bottom > 0) {
                    int remainingBottom = Math.max(0, imeInsets.bottom - decorPadBottom);
                    // Zeroing instead of consuming preserves Chromium safe-area recalculation (crbug/461332423).
                    target = new WindowInsetsCompat.Builder(insets)
                        .setInsets(
                            WindowInsetsCompat.Type.ime(),
                            Insets.of(imeInsets.left, imeInsets.top, imeInsets.right, remainingBottom)
                        )
                        .setVisible(WindowInsetsCompat.Type.ime(), remainingBottom > 0)
                        .build();
                }
            }
            WindowInsetsCompat applied = ViewCompat.onApplyWindowInsets(v, target);
            if (v.getScrollX() != 0 || v.getScrollY() != 0) {
                snapWebViewScrollToOrigin(v);
            }
            return applied;
        });

        webView.setOnScrollChangeListener((v, scrollX, scrollY, oldScrollX, oldScrollY) -> {
            if (scrollX != 0 || scrollY != 0) {
                snapWebViewScrollToOrigin(v);
            }
        });
    }

    private static void stripStaleDeepLinkIntent(Intent intent, boolean isRecreated) {
        if (
            intent != null &&
            (isRecreated || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) &&
            Intent.ACTION_VIEW.equals(intent.getAction()) &&
            intent.getData() != null
        ) {
            intent.setAction(Intent.ACTION_MAIN);
            intent.setData(null);
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        boolean isDebuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        // Inspect the original intent before stripStaleDeepLinkIntent rewrites ACTION_VIEW -> ACTION_MAIN.
        PttNativeDebugLoopback.configureFromIntent(getIntent(), isDebuggable, savedInstanceState != null);
        // Prevent Android Recents and Activity recreation (e.g. fontScale change) from replaying a stale ACTION_VIEW deep link.
        stripStaleDeepLinkIntent(getIntent(), savedInstanceState != null);
        registerPlugin(PttNativePlugin.class);
        super.onCreate(savedInstanceState);
        if (bridge != null) {
            if (bridge.getWebView() != null) {
                configureWebViewViewportGuards(bridge.getWebView());
            }
            bridge.addWebViewListener(new WebViewListener() {
                @Override
                public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    if (isFinishing() || isDestroyed() || rendererRecoveryPending) {
                        return true;
                    }
                    boolean isForeground = getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED);
                    long now = SystemClock.elapsedRealtime();
                    if (isForeground && now - lastRendererRecoveryMs < RENDERER_RECOVERY_COOLDOWN_MS) {
                        return false;
                    }
                    rendererRecoveryPending = true;
                    // Detach and destroy the dead WebView so LMK or renderer termination does not
                    // kill the host process and inflate Vitals crashes.
                    if (view != null) {
                        ViewParent parent = view.getParent();
                        if (parent instanceof ViewGroup) {
                            ((ViewGroup) parent).removeView(view);
                        }
                        try {
                            view.destroy();
                        } catch (RuntimeException ignored) {
                            // Ignore teardown failures on an already-terminated renderer.
                        }
                    }
                    if (!isForeground) {
                        // Defer recreation until the user returns to avoid background LMK thrashing.
                        pendingRendererRecreate = true;
                        return true;
                    }
                    lastRendererRecoveryMs = now;
                    mainHandler.post(() -> {
                        if (!isFinishing() && !isDestroyed()) {
                            recreate();
                        }
                    });
                    return true;
                }
            });
        }
    }

    @Override
    public void onStart() {
        super.onStart();
        if (pendingRendererRecreate) {
            pendingRendererRecreate = false;
            if (!isFinishing() && !isDestroyed()) {
                lastRendererRecoveryMs = SystemClock.elapsedRealtime();
                mainHandler.post(() -> {
                    if (!isFinishing() && !isDestroyed()) {
                        recreate();
                    }
                });
            }
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        stripStaleDeepLinkIntent(intent, false);
        setIntent(intent);
        super.onNewIntent(intent);
    }
}
