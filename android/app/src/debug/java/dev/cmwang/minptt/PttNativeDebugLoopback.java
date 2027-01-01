package dev.cmwang.minptt;

import android.content.Intent;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import java.net.URI;
import java.net.URISyntaxException;
import okhttp3.HttpUrl;

/**
 * Debug-only transport loopback helper (excluded from release builds via Android source sets;
 * see {@code src/release/java/dev/cmwang/minptt/PttNativeDebugLoopback.java}).
 *
 * <p>Allows {@code scripts/verify-android-emu.mjs --docker-bbs} to route already-allowlisted
 * {@code https://www.ptt.cc} and {@code wss://ws.ptt.cc} requests to an ephemeral
 * {@code 127.0.0.1:<port>} test-site bridge (forwarded via {@code adb reverse}) without ever
 * relaxing {@code PttNativeUrlGuards#isAllowedHttpUrl} or {@code isAllowedWsUrl}.
 */
final class PttNativeDebugLoopback {

    private static final String EXTRA_PORT = "minptt_debug_loopback_port";
    private static volatile int loopbackPort = 0;

    private PttNativeDebugLoopback() {}

    static void configureFromIntent(@Nullable Intent intent, boolean isDebuggable, boolean isRecreated) {
        if (!isDebuggable) {
            loopbackPort = 0;
            return;
        }
        if (intent == null) {
            if (!isRecreated) loopbackPort = 0;
            return;
        }
        boolean fromHistory = (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0;
        boolean isView = Intent.ACTION_VIEW.equals(intent.getAction());
        if (fromHistory || isView) {
            // Strip EXTRA_PORT in place so stripStaleDeepLinkIntent rewriting ACTION_VIEW -> ACTION_MAIN
            // cannot let a later in-process Activity recreation activate an external intent's port.
            intent.removeExtra(EXTRA_PORT);
            // Ignore stale Recents replays and external deep links; on Activity recreation after
            // onNewIntent replaced getIntent(), preserve the already-active debug loopback port.
            if (!isRecreated) loopbackPort = 0;
            return;
        }
        if (isRecreated && !intent.hasExtra(EXTRA_PORT)) {
            return;
        }
        int port = intent.getIntExtra(EXTRA_PORT, 0);
        if (port == 0) {
            String raw = intent.getStringExtra(EXTRA_PORT);
            if (raw != null && !raw.trim().isEmpty()) {
                try {
                    port = Integer.parseInt(raw.trim());
                } catch (NumberFormatException ignored) {
                    port = 0;
                }
            }
        }
        loopbackPort = (port >= 1024 && port <= 65535) ? port : 0;
    }

    @NonNull
    static HttpUrl rewriteHttpUrl(@NonNull HttpUrl url) {
        int port = loopbackPort;
        if (port == 0) return url;
        return url.newBuilder().scheme("http").host("127.0.0.1").port(port).build();
    }

    static boolean isAllowedRedirectUrl(@Nullable HttpUrl url) {
        int port = loopbackPort;
        return port != 0
            && url != null
            && "http".equalsIgnoreCase(url.scheme())
            && "127.0.0.1".equals(url.host())
            && url.port() == port
            && url.username().isEmpty()
            && url.password().isEmpty();
    }

    @NonNull
    static String restoreLogicalUrl(@NonNull HttpUrl url) {
        if (!isAllowedRedirectUrl(url)) return url.toString();
        return url.newBuilder().scheme("https").host("www.ptt.cc").port(443).build().toString();
    }

    @NonNull
    static String rewriteWsUrl(@NonNull String url) {
        int port = loopbackPort;
        if (port == 0) return url;
        try {
            URI parsed = URI.create(url);
            String rawPath = parsed.getRawPath();
            if (rawPath == null || rawPath.isEmpty()) rawPath = "/bbs";
            String rawQuery = parsed.getRawQuery();
            String rebuilt = "ws://127.0.0.1:" + port + rawPath + (rawQuery != null ? "?" + rawQuery : "");
            return new URI(rebuilt).toASCIIString();
        } catch (IllegalArgumentException | URISyntaxException ex) {
            // Fail closed: never leak a request to real ws.ptt.cc while loopback mode is active.
            throw new IllegalArgumentException("Failed to rewrite WebSocket URL for debug loopback", ex);
        }
    }
}
