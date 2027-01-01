package dev.cmwang.minptt;

import android.content.Intent;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import okhttp3.HttpUrl;

/**
 * Release-build no-op stub: guarantees zero loopback transport code exists in Release APK/AAB
 * artifacts even when {@code minifyEnabled} is {@code false}.
 */
final class PttNativeDebugLoopback {

    private PttNativeDebugLoopback() {}

    static void configureFromIntent(@Nullable Intent intent, boolean isDebuggable, boolean isRecreated) {}

    @NonNull
    static HttpUrl rewriteHttpUrl(@NonNull HttpUrl url) {
        return url;
    }

    static boolean isAllowedRedirectUrl(@Nullable HttpUrl url) {
        return false;
    }

    @NonNull
    static String restoreLogicalUrl(@NonNull HttpUrl url) {
        return url.toString();
    }

    @NonNull
    static String rewriteWsUrl(@NonNull String url) {
        return url;
    }
}
