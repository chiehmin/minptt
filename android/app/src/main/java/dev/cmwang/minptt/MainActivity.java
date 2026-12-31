package dev.cmwang.minptt;

import android.content.Intent;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    private static final long RENDERER_RECOVERY_COOLDOWN_MS = 3_000L;
    private static long lastRendererRecoveryMs = 0L;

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
        // Prevent Android Recents and Activity recreation (e.g. fontScale change) from replaying a stale ACTION_VIEW deep link.
        stripStaleDeepLinkIntent(getIntent(), savedInstanceState != null);
        registerPlugin(PttNativePlugin.class);
        super.onCreate(savedInstanceState);
        if (bridge != null) {
            bridge.addWebViewListener(new WebViewListener() {
                @Override
                public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    long now = SystemClock.elapsedRealtime();
                    if (now - lastRendererRecoveryMs < RENDERER_RECOVERY_COOLDOWN_MS) {
                        return false;
                    }
                    lastRendererRecoveryMs = now;
                    // Detach and destroy the dead WebView, then recreate the Activity so LMK or
                    // renderer termination does not kill the host process and inflate Vitals crashes.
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
                    runOnUiThread(() -> {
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
    protected void onNewIntent(Intent intent) {
        stripStaleDeepLinkIntent(intent, false);
        setIntent(intent);
        super.onNewIntent(intent);
    }
}
