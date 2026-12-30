package dev.cmwang.minptt;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsIntent;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.InvalidKeyException;
import java.security.KeyStore;
import java.security.UnrecoverableKeyException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.CookieJar;
import okhttp3.Dispatcher;
import okhttp3.Dns;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.MultipartBody;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Zero-server native plugin for MinPtt on Android:
 * - Direct CORS-free HTTPS to https://www.ptt.cc (with optional maxBytes cap for low-data thumbnails)
 * - Direct WebSocket to wss://ws.ptt.cc/bbs (with Origin: https://term.ptt.cc)
 * - Hardware-backed AndroidKeyStore AES-256-GCM credential vault
 * - Chrome Custom Tabs in-app browser & native Android share sheet
 */
@CapacitorPlugin(name = "PttNative")
public class PttNativePlugin extends Plugin {

    private static final int MAX_HTTP_BYTES = 8 * 1024 * 1024;
    private static final int MAX_REDIRECTS = 5;
    private static final int MAX_WS_MESSAGE_BYTES = 1024 * 1024;
    private static final long WS_CLOSE_CANCEL_DELAY_MS = 1500L;
    private static final String PTT_WS_ORIGIN = "https://term.ptt.cc";

    private static final String ERR_REQUEST_CANCELLED = "REQUEST_CANCELLED";
    private static final String ERR_REQUEST_TIMEOUT = "REQUEST_TIMEOUT";
    private static final String ERR_INVALID_URL = "INVALID_URL";
    private static final String ERR_NETWORK_ERROR = "NETWORK_ERROR";
    private static final String ERR_RESPONSE_TOO_LARGE = "RESPONSE_TOO_LARGE";
    private static final String ERR_TOO_MANY_REDIRECTS = "TOO_MANY_REDIRECTS";
    private static final String ERR_FORBIDDEN_REDIRECT = "FORBIDDEN_REDIRECT";
    private static final String ERR_INVALID_HEADER = "INVALID_HEADER";
    private static final String ERR_INVALID_ARGUMENT = "INVALID_ARGUMENT";
    private static final int LINK_PREVIEW_MAX_REDIRECTS = 4;
    private static final int LINK_PREVIEW_DEFAULT_MAX_BYTES = 98304;
    private static final int LINK_PREVIEW_MIN_MAX_BYTES = 8192;
    private static final int LINK_PREVIEW_MAX_MAX_BYTES = 131072;
    private static final int LINK_PREVIEW_DEFAULT_TIMEOUT_MS = 4500;
    private static final int MAX_IMAGE_UPLOAD_BYTES = 10 * 1024 * 1024;
    private static final int MAX_IMAGE_SAVE_BYTES = 20 * 1024 * 1024;
    private static final int MAX_MEDIA_RESPONSE_BYTES = 64 * 1024;
    private static final String FREEIMAGE_API_KEY = "6d207e02198a847aa98d0a2a901485a5";
    private static final Map<String, String> ALLOWED_IMAGE_MIME_EXT;

    static {
        Map<String, String> m = new HashMap<>();
        m.put("image/jpeg", "jpg");
        m.put("image/png", "png");
        m.put("image/webp", "webp");
        m.put("image/gif", "gif");
        ALLOWED_IMAGE_MIME_EXT = Collections.unmodifiableMap(m);
    }

    private static final int MAX_SAVED_ACCOUNTS = 20;
    private static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    private static final String KEY_ALIAS = "minptt_ptt_cred_v1";
    private static final String PREFS_NAME = "minptt_secure_vault";
    private static final String PREF_IV = "cred_iv";
    private static final String PREF_DATA = "cred_data";

    private static final class VaultAccount {
        final String username;
        final String password;
        final long updatedAt;

        VaultAccount(String username, String password, long updatedAt) {
            this.username = username;
            this.password = password;
            this.updatedAt = updatedAt;
        }
    }

    private static final class CredentialVault {
        @Nullable
        String activeUsername;
        final List<VaultAccount> accounts;

        CredentialVault(@Nullable String activeUsername, List<VaultAccount> accounts) {
            this.activeUsername = activeUsername;
            this.accounts = accounts;
        }
    }

    private static final class ResponseTooLargeException extends IOException {
        ResponseTooLargeException(String message) {
            super(message);
        }
    }

    private static final class TooManyRedirectsException extends IOException {
        TooManyRedirectsException(String message) {
            super(message);
        }
    }

    private static final class ForbiddenRedirectException extends IOException {
        ForbiddenRedirectException(String message) {
            super(message);
        }
    }

    private static final class BlockedAddressException extends UnknownHostException {
        BlockedAddressException(String message) {
            super(message);
        }
    }

    private static final class ExposedByteArrayOutputStream extends ByteArrayOutputStream {
        byte[] buffer() {
            return this.buf;
        }
    }

    private static String classifyIoErrorCode(@Nullable Throwable e, @Nullable Call httpCall) {
        if (httpCall != null && httpCall.isCanceled()) {
            return ERR_REQUEST_CANCELLED;
        }
        if (e instanceof ResponseTooLargeException) {
            return ERR_RESPONSE_TOO_LARGE;
        }
        if (e instanceof TooManyRedirectsException) {
            return ERR_TOO_MANY_REDIRECTS;
        }
        if (e instanceof ForbiddenRedirectException) {
            return ERR_FORBIDDEN_REDIRECT;
        }
        if (e instanceof BlockedAddressException) {
            return ERR_INVALID_URL;
        }
        if (e instanceof SocketTimeoutException) {
            return ERR_REQUEST_TIMEOUT;
        }
        if (e instanceof InterruptedIOException) {
            String msg = e.getMessage();
            if (msg != null && msg.toLowerCase(Locale.ROOT).contains("timeout")) {
                return ERR_REQUEST_TIMEOUT;
            }
        }
        return ERR_NETWORK_ERROR;
    }

    private static boolean isRedirectStatus(int code) {
        return code == 301 || code == 302 || code == 303 || code == 307 || code == 308;
    }

    private static OkHttpClient createHttpClient() {
        Dispatcher dispatcher = new Dispatcher();
        dispatcher.setMaxRequests(64);
        dispatcher.setMaxRequestsPerHost(16);
        return new OkHttpClient.Builder()
            .dispatcher(dispatcher)
            .cookieJar(CookieJar.NO_COOKIES)
            .followRedirects(false)
            .followSslRedirects(false)
            .addInterceptor(chain -> {
                Request currentReq = chain.request();
                Response response = chain.proceed(currentReq);
                int redirects = 0;
                while (isRedirectStatus(response.code())) {
                    String location = response.header("Location");
                    if (location == null || location.isEmpty()) {
                        return response;
                    }
                    if (++redirects > MAX_REDIRECTS) {
                        response.close();
                        throw new TooManyRedirectsException("Too many redirects");
                    }
                    HttpUrl nextUrl = currentReq.url().resolve(location);
                    if (nextUrl == null || !isAllowedHttpUrl(nextUrl) || hasRawUserInfo(location)) {
                        response.close();
                        throw new ForbiddenRedirectException("Redirect to disallowed host blocked");
                    }
                    response.close();
                    currentReq = currentReq.newBuilder().url(nextUrl).build();
                    response = chain.proceed(currentReq);
                }
                return response;
            })
            .connectTimeout(12, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .callTimeout(15, TimeUnit.SECONDS)
            .build();
    }

    private static final OkHttpClient HTTP_CLIENT = createHttpClient();

    private static final Dns SAFE_PREVIEW_DNS = hostname -> {
        List<InetAddress> addresses = Dns.SYSTEM.lookup(hostname);
        if (addresses.isEmpty()) {
            throw new UnknownHostException("No addresses resolved for " + hostname);
        }
        for (InetAddress address : addresses) {
            if (isBlockedInetAddress(address)) {
                throw new BlockedAddressException("Blocked non-public address for " + hostname);
            }
        }
        return addresses;
    };

    private static final OkHttpClient LINK_PREVIEW_CLIENT = new OkHttpClient.Builder()
        .cookieJar(CookieJar.NO_COOKIES)
        .dns(SAFE_PREVIEW_DNS)
        .followRedirects(false)
        .followSslRedirects(false)
        .addInterceptor(chain -> {
            Request currentReq = chain.request();
            if (!isAllowedLinkPreviewUrl(currentReq.url())) {
                throw new BlockedAddressException("Blocked link preview URL");
            }
            Response response = chain.proceed(currentReq);
            int redirects = 0;
            while (isRedirectStatus(response.code())) {
                String location = response.header("Location");
                if (location == null || location.isEmpty()) {
                    return response;
                }
                if (++redirects > LINK_PREVIEW_MAX_REDIRECTS) {
                    response.close();
                    throw new TooManyRedirectsException("Too many redirects");
                }
                HttpUrl nextUrl = currentReq.url().resolve(location);
                if (nextUrl == null || !isAllowedLinkPreviewUrl(nextUrl) || hasRawUserInfo(location)) {
                    response.close();
                    throw new ForbiddenRedirectException("Redirect to blocked link preview URL");
                }
                response.close();
                currentReq = currentReq.newBuilder()
                    .url(nextUrl)
                    .removeHeader("Referer")
                    .removeHeader("Authorization")
                    .build();
                try {
                    response = chain.proceed(currentReq);
                } catch (BlockedAddressException ex) {
                    throw new ForbiddenRedirectException("Redirect resolved to blocked address");
                }
            }
            return response;
        })
        .connectTimeout(LINK_PREVIEW_DEFAULT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        .readTimeout(LINK_PREVIEW_DEFAULT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        .callTimeout(LINK_PREVIEW_DEFAULT_TIMEOUT_MS + 1500L, TimeUnit.MILLISECONDS)
        .build();

    private static final OkHttpClient IMAGE_DOWNLOAD_CLIENT = LINK_PREVIEW_CLIENT.newBuilder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .callTimeout(30, TimeUnit.SECONDS)
        .build();

    private static final OkHttpClient WS_CLIENT = new OkHttpClient.Builder()
        .cookieJar(CookieJar.NO_COOKIES)
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .build();

    private static final OkHttpClient MEDIA_SHORTEN_CLIENT = new OkHttpClient.Builder()
        .cookieJar(CookieJar.NO_COOKIES)
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(6, TimeUnit.SECONDS)
        .callTimeout(7, TimeUnit.SECONDS)
        .build();

    private static final OkHttpClient MEDIA_UPLOAD_CLIENT = new OkHttpClient.Builder()
        .cookieJar(CookieJar.NO_COOKIES)
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS)
        .writeTimeout(20, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .callTimeout(22, TimeUnit.SECONDS)
        .build();

    private static final class UploadHandle {
        boolean cancelled = false;
        @Nullable
        Call activeCall = null;
    }

    private static final int MAX_PENDING_CANCELLED_UPLOADS = 64;
    private final Object wsLock = new Object();
    private final Object vaultLock = new Object();
    private final Object uploadLock = new Object();
    private final Object saveImageLock = new Object();
    private final ConcurrentHashMap<String, Call> activeHttpCalls = new ConcurrentHashMap<>();
    private final Set<Call> activeImageDownloads = Collections.newSetFromMap(new ConcurrentHashMap<>());
    @Nullable
    private File pendingSaveImageFile = null;
    @Nullable
    private String pendingSaveImageName = null;
    private final Map<String, UploadHandle> activeUploads = new HashMap<>();
    private final Set<String> pendingCancelledUploads = new LinkedHashSet<>();
    private final ScheduledExecutorService wsCloseScheduler = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "minptt-ws-close");
        t.setDaemon(true);
        return t;
    });
    private final ExecutorService wsEventExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "minptt-ws-events");
        t.setDaemon(true);
        return t;
    });
    @Nullable
    private WebSocket activeSocket = null;
    @Nullable
    private AtomicBoolean activeSocketClosed = null;
    private long connectionToken = 0L;

    @Override
    public void load() {
        super.load();
        closeSocketInternal(false);
    }

    private static boolean hasRawUserInfo(@NonNull String rawUrl) {
        int authorityStart = -1;
        int schemeIdx = rawUrl.indexOf("://");
        if (schemeIdx >= 0) {
            authorityStart = schemeIdx + 3;
        } else if (rawUrl.startsWith("//")) {
            authorityStart = 2;
        }
        if (authorityStart < 0) return false;
        int authorityEnd = rawUrl.length();
        for (int i = authorityStart; i < authorityEnd; i++) {
            char c = rawUrl.charAt(i);
            if (c == '/' || c == '?' || c == '#') {
                authorityEnd = i;
                break;
            }
        }
        int atIdx = rawUrl.indexOf('@', authorityStart);
        return atIdx >= 0 && atIdx < authorityEnd;
    }

    private static boolean isAllowedHttpUrl(@Nullable HttpUrl url) {
        return url != null
            && "https".equalsIgnoreCase(url.scheme())
            && "www.ptt.cc".equalsIgnoreCase(url.host())
            && url.port() == 443
            && url.username().isEmpty()
            && url.password().isEmpty();
    }

    private static boolean isAllowedHttpUrl(@Nullable String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty() || hasRawUserInfo(rawUrl)) return false;
        return isAllowedHttpUrl(HttpUrl.parse(rawUrl));
    }

    private static boolean isBlockedIPv4Bytes(byte[] raw, int offset) {
        int b0 = raw[offset] & 0xFF;
        int b1 = raw[offset + 1] & 0xFF;
        int b2 = raw[offset + 2] & 0xFF;
        if (b0 == 0) return true; // 0.0.0.0/8 unspecified
        if (b0 == 10) return true; // 10.0.0.0/8 RFC1918
        if (b0 == 100 && b1 >= 64 && b1 <= 127) return true; // 100.64.0.0/10 CGNAT
        if (b0 == 127) return true; // 127.0.0.0/8 loopback
        if (b0 == 169 && b1 == 254) return true; // 169.254.0.0/16 link-local
        if (b0 == 172 && b1 >= 16 && b1 <= 31) return true; // 172.16.0.0/12 RFC1918
        if (b0 == 192 && b1 == 0 && b2 == 0) return true; // 192.0.0.0/24 IETF protocol assignments
        if (b0 == 192 && b1 == 0 && b2 == 2) return true; // 192.0.2.0/24 TEST-NET-1
        if (b0 == 192 && b1 == 168) return true; // 192.168.0.0/16 RFC1918
        if (b0 == 198 && (b1 == 18 || b1 == 19)) return true; // 198.18.0.0/15 benchmarking
        if (b0 == 198 && b1 == 51 && b2 == 100) return true; // 198.51.100.0/24 TEST-NET-2
        if (b0 == 203 && b1 == 0 && b2 == 113) return true; // 203.0.113.0/24 TEST-NET-3
        return b0 >= 224; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
    }

    private static boolean isBlockedInetAddress(@Nullable InetAddress address) {
        if (address == null) return true;
        if (
            address.isAnyLocalAddress()
                || address.isLoopbackAddress()
                || address.isLinkLocalAddress()
                || address.isSiteLocalAddress()
                || address.isMulticastAddress()
        ) {
            return true;
        }
        byte[] raw = address.getAddress();
        if (raw == null) return true;
        if (raw.length == 4) {
            return isBlockedIPv4Bytes(raw, 0);
        }
        if (raw.length == 16) {
            boolean prefixZero15 = true;
            for (int i = 0; i < 15; i++) {
                if (raw[i] != 0) {
                    prefixZero15 = false;
                    break;
                }
            }
            if (prefixZero15 && (raw[15] == 0 || raw[15] == 1)) {
                return true;
            }
            // IPv4-mapped ::ffff:0:0/96
            boolean isIpv4Mapped = true;
            for (int i = 0; i < 10; i++) {
                if (raw[i] != 0) {
                    isIpv4Mapped = false;
                    break;
                }
            }
            if (isIpv4Mapped && (raw[10] & 0xFF) == 0xFF && (raw[11] & 0xFF) == 0xFF) {
                return isBlockedIPv4Bytes(raw, 12);
            }
            // Deprecated IPv4-compatible ::/96
            boolean isIpv4Compat = true;
            for (int i = 0; i < 12; i++) {
                if (raw[i] != 0) {
                    isIpv4Compat = false;
                    break;
                }
            }
            if (isIpv4Compat) {
                return isBlockedIPv4Bytes(raw, 12);
            }
            // NAT64 well-known prefix 64:ff9b::/96
            if (
                (raw[0] & 0xFF) == 0x00
                    && (raw[1] & 0xFF) == 0x64
                    && (raw[2] & 0xFF) == 0xFF
                    && (raw[3] & 0xFF) == 0x9B
            ) {
                boolean middleZero = true;
                for (int i = 4; i < 12; i++) {
                    if (raw[i] != 0) {
                        middleZero = false;
                        break;
                    }
                }
                if (middleZero) {
                    return isBlockedIPv4Bytes(raw, 12);
                }
            }
            // IPv4-translated ::ffff:0:0:0/96 (RFC 2765)
            boolean isIpv4Translated = true;
            for (int i = 0; i < 8; i++) {
                if (raw[i] != 0) {
                    isIpv4Translated = false;
                    break;
                }
            }
            if (
                isIpv4Translated
                    && (raw[8] & 0xFF) == 0xFF
                    && (raw[9] & 0xFF) == 0xFF
                    && raw[10] == 0
                    && raw[11] == 0
            ) {
                return true;
            }
            // NAT64 local-use prefix 64:ff9b:1::/48 (RFC 8215)
            if (
                (raw[0] & 0xFF) == 0x00
                    && (raw[1] & 0xFF) == 0x64
                    && (raw[2] & 0xFF) == 0xFF
                    && (raw[3] & 0xFF) == 0x9B
                    && raw[4] == 0
                    && (raw[5] & 0xFF) == 0x01
            ) {
                return true;
            }
            int first = raw[0] & 0xFF;
            int second = raw[1] & 0xFF;
            int third = raw[2] & 0xFF;
            int fourth = raw[3] & 0xFF;
            // Teredo 2001::/32
            if (first == 0x20 && second == 0x01 && third == 0x00 && fourth == 0x00) return true;
            // Documentation 2001:db8::/32
            if (first == 0x20 && second == 0x01 && third == 0x0D && fourth == 0xB8) return true;
            // 6to4 2002::/16
            if (first == 0x20 && second == 0x02) return true;
            // ULA fc00::/7
            if ((first & 0xFE) == 0xFC) return true;
            // Link-local fe80::/10
            if (first == 0xFE && (second & 0xC0) == 0x80) return true;
            // Deprecated site-local fec0::/10
            if (first == 0xFE && (second & 0xC0) == 0xC0) return true;
            // Multicast ff00::/8
            if (first == 0xFF) return true;
            // Discard-only 100::/64
            if (first == 0x01 && second == 0x00) {
                boolean discardZero = true;
                for (int i = 2; i < 8; i++) {
                    if (raw[i] != 0) {
                        discardZero = false;
                        break;
                    }
                }
                if (discardZero) return true;
            }
            return false;
        }
        return true;
    }

    private static boolean isNumericIpv4Label(@NonNull String label) {
        if (label.isEmpty()) return false;
        if (label.length() > 2 && label.charAt(0) == '0' && (label.charAt(1) == 'x' || label.charAt(1) == 'X')) {
            for (int i = 2; i < label.length(); i++) {
                char c = label.charAt(i);
                boolean hex = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
                if (!hex) return false;
            }
            return true;
        }
        for (int i = 0; i < label.length(); i++) {
            char c = label.charAt(i);
            if (c < '0' || c > '9') return false;
        }
        return true;
    }

    @Nullable
    private static byte[] parseStrictIPv4Bytes(@NonNull String host) {
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) return null;
        byte[] out = new byte[4];
        for (int i = 0; i < 4; i++) {
            String part = parts[i];
            if (part.isEmpty() || part.length() > 3) return null;
            if (part.length() > 1 && part.charAt(0) == '0') return null; // reject octal/leading-zero
            int val = 0;
            for (int j = 0; j < part.length(); j++) {
                char c = part.charAt(j);
                if (c < '0' || c > '9') return null;
                val = val * 10 + (c - '0');
            }
            if (val > 255) return null;
            out[i] = (byte) val;
        }
        return out;
    }

    private static boolean isLegacyNumericIPv4Host(@NonNull String host) {
        if (host.isEmpty() || host.contains(":")) return false;
        String[] parts = host.split("\\.", -1);
        if (parts.length < 1 || parts.length > 4) return false;
        for (String part : parts) {
            if (!isNumericIpv4Label(part)) return false;
        }
        return true;
    }

    private static boolean isStrictIPv6LiteralSyntax(@NonNull String host) {
        if (!host.contains(":") || host.length() > 45) return false;
        for (int i = 0; i < host.length(); i++) {
            char c = host.charAt(i);
            boolean ok =
                (c >= '0' && c <= '9')
                    || (c >= 'a' && c <= 'f')
                    || (c >= 'A' && c <= 'F')
                    || c == ':'
                    || c == '.';
            if (!ok) return false;
        }
        return true;
    }

    private static boolean isAllowedLinkPreviewUrl(@Nullable HttpUrl url) {
        if (url == null) return false;
        String scheme = url.scheme();
        boolean isHttp = "http".equalsIgnoreCase(scheme);
        boolean isHttps = "https".equalsIgnoreCase(scheme);
        if (!isHttp && !isHttps) {
            return false;
        }
        if (!url.username().isEmpty() || !url.password().isEmpty()) {
            return false;
        }
        int port = url.port();
        if ((isHttp && port != 80) || (isHttps && port != 443)) {
            return false;
        }
        String host = url.host().trim().toLowerCase(Locale.ROOT);
        while (host.endsWith(".")) {
            host = host.substring(0, host.length() - 1);
        }
        if (host.startsWith("[") && host.endsWith("]")) {
            host = host.substring(1, host.length() - 1);
        }
        if (host.isEmpty()) return false;
        if (
            host.equals("localhost")
                || host.endsWith(".localhost")
                || host.equals("local")
                || host.endsWith(".local")
                || host.equals("internal")
                || host.endsWith(".internal")
        ) {
            return false;
        }
        if (!host.contains(".") && !host.contains(":")) {
            return false;
        }
        // OkHttp skips custom Dns.lookup() for IP literals; parse IPv4/legacy numeric literals purely in
        // Java (never blocking on DNS for malformed `999.999.999.999`, hex, octal, or shorthand IPv4).
        if (host.contains(":")) {
            if (!isStrictIPv6LiteralSyntax(host)) return false;
            try {
                InetAddress addr = InetAddress.getByName("[" + host + "]");
                return !isBlockedInetAddress(addr);
            } catch (Exception ex) {
                return false;
            }
        }
        byte[] strictV4 = parseStrictIPv4Bytes(host);
        if (strictV4 != null) {
            return !isBlockedIPv4Bytes(strictV4, 0);
        }
        if (isLegacyNumericIPv4Host(host)) {
            return false;
        }
        return true;
    }

    private static boolean isHtmlContentType(@Nullable String contentType) {
        if (contentType == null || contentType.isEmpty()) return false;
        String lower = contentType.toLowerCase(Locale.ROOT);
        return lower.contains("text/html") || lower.contains("application/xhtml+xml");
    }

    private static boolean isDirectImageContentType(@Nullable String contentType) {
        if (contentType == null || contentType.isEmpty()) return false;
        int semi = contentType.indexOf(';');
        String mime = (semi >= 0 ? contentType.substring(0, semi) : contentType)
            .trim()
            .toLowerCase(Locale.ROOT);
        return mime.equals("image/jpeg")
            || mime.equals("image/jpg")
            || mime.equals("image/png")
            || mime.equals("image/gif")
            || mime.equals("image/webp");
    }

    private static boolean containsClosingHeadTag(byte[] data, int len, int recentBytes) {
        int window = Math.min(len, Math.max(4096, Math.max(0, recentBytes) + 16));
        if (window < 7) return false;
        String tail = new String(data, len - window, window, StandardCharsets.ISO_8859_1)
            .toLowerCase(Locale.ROOT);
        return tail.contains("</head>");
    }

    private static String decodeTruncatedUtf8(byte[] data) {
        if (data == null || data.length == 0) return "";
        int end = data.length;
        int contCount = 0;
        while (end > 0 && contCount < 4 && (data[end - 1] & 0xC0) == 0x80) {
            end -= 1;
            contCount += 1;
        }
        if (end > 0) {
            int lead = data[end - 1] & 0xFF;
            int expectedLen;
            if ((lead & 0x80) == 0x00) {
                expectedLen = 1;
            } else if ((lead & 0xE0) == 0xC0) {
                expectedLen = 2;
            } else if ((lead & 0xF0) == 0xE0) {
                expectedLen = 3;
            } else if ((lead & 0xF8) == 0xF0) {
                expectedLen = 4;
            } else {
                expectedLen = 1;
            }
            if (1 + contCount < expectedLen) {
                end -= 1;
            } else {
                end = data.length;
            }
        } else {
            end = data.length;
        }
        return new String(data, 0, end, StandardCharsets.UTF_8);
    }

    private static byte[] readBoundedHtmlBytes(
        @NonNull Call httpCall,
        @Nullable ResponseBody body,
        int maxBytes
    ) throws IOException {
        if (body == null) return new byte[0];
        int limit = Math.max(LINK_PREVIEW_MIN_MAX_BYTES, Math.min(maxBytes, LINK_PREVIEW_MAX_MAX_BYTES));
        InputStream in = body.byteStream();
        ExposedByteArrayOutputStream out = new ExposedByteArrayOutputStream();
        boolean cancelledEarly = false;
        try {
            byte[] buf = new byte[8192];
            int total = 0;
            int read;
            while ((read = in.read(buf)) != -1) {
                if (total + read >= limit) {
                    int remaining = limit - total;
                    if (remaining > 0) {
                        out.write(buf, 0, remaining);
                    }
                    cancelledEarly = true;
                    httpCall.cancel();
                    break;
                }
                out.write(buf, 0, read);
                total += read;
                if (containsClosingHeadTag(out.buffer(), out.size(), read)) {
                    cancelledEarly = true;
                    httpCall.cancel();
                    break;
                }
            }
            return out.toByteArray();
        } finally {
            try {
                in.close();
            } catch (IOException closeEx) {
                if (!cancelledEarly) {
                    throw closeEx;
                }
            }
        }
    }

    private static boolean isAllowedWsUrl(@Nullable String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty() || hasRawUserInfo(rawUrl)) return false;
        try {
            URI uri = URI.create(rawUrl);
            int port = uri.getPort();
            return "wss".equalsIgnoreCase(uri.getScheme())
                && "ws.ptt.cc".equalsIgnoreCase(uri.getHost())
                && uri.getRawUserInfo() == null
                && (port == -1 || port == 443);
        } catch (Exception ex) {
            return false;
        }
    }

    private static String percentEncodeUnsafeUrlChars(@NonNull String input) {
        StringBuilder sb = new StringBuilder(input.length());
        for (int i = 0; i < input.length(); i++) {
            char c = input.charAt(i);
            boolean isSafeAscii =
                (c >= 'A' && c <= 'Z')
                    || (c >= 'a' && c <= 'z')
                    || (c >= '0' && c <= '9')
                    || "-._~:/?#[]@!$&'()*+,;=%".indexOf(c) >= 0;
            if (isSafeAscii && c != '[' && c != ']') {
                sb.append(c);
            } else {
                byte[] utf8 = String.valueOf(c).getBytes(StandardCharsets.UTF_8);
                for (byte b : utf8) {
                    sb.append(String.format(Locale.ROOT, "%%%02X", b & 0xFF));
                }
            }
        }
        return sb.toString();
    }

    @Nullable
    private static String sanitizeExternalUrl(@Nullable String rawUrl) {
        if (rawUrl == null) return null;
        String trimmed = rawUrl.trim();
        if (trimmed.isEmpty()) return null;
        for (int i = 0; i < trimmed.length(); i++) {
            char c = trimmed.charAt(i);
            if (c < 0x20 || c == 0x7f) return null;
        }
        HttpUrl parsed = HttpUrl.parse(trimmed);
        if (parsed == null) {
            parsed = HttpUrl.parse(percentEncodeUnsafeUrlChars(trimmed));
        }
        if (parsed == null) return null;
        String scheme = parsed.scheme();
        String host = parsed.host();
        if ((!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) || host.isEmpty()) {
            return null;
        }
        return parsed.toString();
    }

    private static byte[] readBoundedBytes(
        @NonNull Call httpCall,
        @Nullable ResponseBody body,
        int maxBytes,
        boolean truncateAtLimit
    ) throws IOException {
        return readBoundedBytesWithCap(httpCall, body, maxBytes, MAX_HTTP_BYTES, truncateAtLimit);
    }

    private static byte[] readBoundedBytesWithCap(
        @NonNull Call httpCall,
        @Nullable ResponseBody body,
        int maxBytes,
        int hardCapBytes,
        boolean truncateAtLimit
    ) throws IOException {
        if (body == null) return new byte[0];
        int limit = Math.max(1024, Math.min(maxBytes, hardCapBytes));
        if (!truncateAtLimit && body.contentLength() > limit) {
            httpCall.cancel();
            throw new ResponseTooLargeException("Response exceeds size safety limit");
        }
        InputStream in = body.byteStream();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        boolean cancelledEarly = false;
        try {
            byte[] buf = new byte[8192];
            int total = 0;
            int read;
            while ((read = in.read(buf)) != -1) {
                if (total + read > limit) {
                    if (truncateAtLimit) {
                        int remaining = limit - total;
                        if (remaining > 0) {
                            out.write(buf, 0, remaining);
                        }
                        cancelledEarly = true;
                        httpCall.cancel();
                        break;
                    }
                    cancelledEarly = true;
                    httpCall.cancel();
                    throw new ResponseTooLargeException("Response exceeds size safety limit");
                }
                out.write(buf, 0, read);
                total += read;
            }
            return out.toByteArray();
        } finally {
            try {
                in.close();
            } catch (IOException closeEx) {
                if (!cancelledEarly) {
                    throw closeEx;
                }
            }
        }
    }

    private void deleteSecretKeyLocked() {
        try {
            KeyStore ks = KeyStore.getInstance(KEYSTORE_PROVIDER);
            ks.load(null);
            if (ks.containsAlias(KEY_ALIAS)) {
                ks.deleteEntry(KEY_ALIAS);
            }
        } catch (Exception ignored) {
            // Best-effort cleanup so an invalidated or corrupted key alias can be recreated
        }
    }

    private SecretKey getOrCreateSecretKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE_PROVIDER);
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
            ks.deleteEntry(KEY_ALIAS);
        }
        KeyGenerator keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        keyGen.init(spec);
        return keyGen.generateKey();
    }

    private SharedPreferences getVaultPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void httpGet(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !isAllowedHttpUrl(url)) {
            call.reject("Only https://www.ptt.cc URLs are permitted", ERR_INVALID_URL);
            return;
        }

        String rawRequestId = call.getString("requestId");
        final String requestId =
            rawRequestId != null && !rawRequestId.trim().isEmpty() ? rawRequestId.trim() : null;
        int rawTimeoutMs = call.getInt("timeoutMs", 12000);
        int timeoutMs = Math.max(1000, Math.min(rawTimeoutMs, 60000));
        Integer requestedMaxBytes = call.getInt("maxBytes");
        boolean truncate = requestedMaxBytes != null && requestedMaxBytes > 0;
        int effectiveMaxBytes = truncate ? requestedMaxBytes : MAX_HTTP_BYTES;

        Request.Builder reqBuilder = new Request.Builder().url(url).get();

        JSObject reqHeaders = call.getObject("headers");
        if (reqHeaders != null) {
            Iterator<String> keys = reqHeaders.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                String v = reqHeaders.getString(k);
                if (v != null) {
                    try {
                        reqBuilder.header(k, v);
                    } catch (IllegalArgumentException ex) {
                        call.reject("Invalid HTTP header: " + k, ERR_INVALID_HEADER, ex);
                        return;
                    }
                }
            }
        }

        final Request request;
        try {
            request = reqBuilder.build();
        } catch (IllegalArgumentException ex) {
            call.reject("Invalid HTTP request", ERR_INVALID_URL, ex);
            return;
        }

        OkHttpClient client = timeoutMs == 12000
            ? HTTP_CLIENT
            : HTTP_CLIENT.newBuilder()
                .connectTimeout(Math.min(timeoutMs, 12000), TimeUnit.MILLISECONDS)
                .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .callTimeout(timeoutMs + 3000L, TimeUnit.MILLISECONDS)
                .build();

        final Call httpCall = client.newCall(request);
        if (requestId != null) {
            Call previous = activeHttpCalls.put(requestId, httpCall);
            if (previous != null) {
                previous.cancel();
            }
        }

        httpCall.enqueue(new Callback() {
            @Override
            public void onFailure(@NonNull Call callRef, @NonNull IOException e) {
                if (requestId != null) {
                    activeHttpCalls.remove(requestId, callRef);
                }
                String code = classifyIoErrorCode(e, callRef);
                call.reject(
                    "無法連線至 PTT: " + (e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName()),
                    code,
                    e
                );
            }

            @Override
            public void onResponse(@NonNull Call callRef, @NonNull Response response) {
                try (Response res = response) {
                    byte[] raw = readBoundedBytes(callRef, res.body(), effectiveMaxBytes, truncate);
                    JSObject out = new JSObject();
                    out.put("status", res.code());
                    out.put("body", decodeTruncatedUtf8(raw));
                    out.put("url", res.request().url().toString());
                    String lastModified = res.header("Last-Modified");
                    if (lastModified != null && !lastModified.isEmpty()) {
                        out.put("lastModified", lastModified);
                    }
                    String etag = res.header("ETag");
                    if (etag != null && !etag.isEmpty()) {
                        out.put("etag", etag);
                    }
                    if (requestId != null) {
                        activeHttpCalls.remove(requestId, callRef);
                    }
                    call.resolve(out);
                } catch (Exception ex) {
                    if (requestId != null) {
                        activeHttpCalls.remove(requestId, callRef);
                    }
                    String code = classifyIoErrorCode(ex, callRef);
                    call.reject("讀取 PTT 回應失敗: " + ex.getMessage(), code, ex);
                } finally {
                    if (requestId != null) {
                        activeHttpCalls.remove(requestId, callRef);
                    }
                }
            }
        });
    }

    @PluginMethod
    public void cancelHttpRequest(PluginCall call) {
        String rawRequestId = call.getString("requestId");
        String requestId = rawRequestId != null ? rawRequestId.trim() : "";
        if (!requestId.isEmpty()) {
            Call active = activeHttpCalls.remove(requestId);
            if (active != null) {
                active.cancel();
            }
        }
        call.resolve();
    }

    private void cancelAllActiveHttpCalls() {
        for (Map.Entry<String, Call> entry : activeHttpCalls.entrySet()) {
            if (activeHttpCalls.remove(entry.getKey(), entry.getValue())) {
                entry.getValue().cancel();
            }
        }
    }

    @PluginMethod
    public void fetchLinkPreview(PluginCall call) {
        String rawUrl = call.getString("url");
        String trimmedUrl = rawUrl != null ? rawUrl.trim() : "";
        if (trimmedUrl.isEmpty() || trimmedUrl.length() > 2048 || hasRawUserInfo(trimmedUrl)) {
            call.reject("Invalid or blocked link preview URL", ERR_INVALID_URL);
            return;
        }
        HttpUrl parsedUrl = HttpUrl.parse(trimmedUrl);
        if (!isAllowedLinkPreviewUrl(parsedUrl)) {
            call.reject("Invalid or blocked link preview URL", ERR_INVALID_URL);
            return;
        }

        int rawTimeoutMs = call.getInt("timeoutMs", LINK_PREVIEW_DEFAULT_TIMEOUT_MS);
        int timeoutMs = Math.max(1000, Math.min(rawTimeoutMs, 10000));
        int rawMaxBytes = call.getInt("maxBytes", LINK_PREVIEW_DEFAULT_MAX_BYTES);
        int maxBytes = Math.max(LINK_PREVIEW_MIN_MAX_BYTES, Math.min(rawMaxBytes, LINK_PREVIEW_MAX_MAX_BYTES));

        Request request = new Request.Builder()
            .url(parsedUrl)
            .get()
            .header("Accept", "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1")
            .header("Accept-Language", "zh-TW,zh;q=0.9,en;q=0.8")
            .header(
                "User-Agent",
                "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
            )
            .build();

        OkHttpClient client = timeoutMs == LINK_PREVIEW_DEFAULT_TIMEOUT_MS
            ? LINK_PREVIEW_CLIENT
            : LINK_PREVIEW_CLIENT.newBuilder()
                .connectTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .callTimeout(timeoutMs + 1500L, TimeUnit.MILLISECONDS)
                .build();

        client.newCall(request).enqueue(new Callback() {
            @Override
            public void onFailure(@NonNull Call httpCall, @NonNull IOException e) {
                call.reject(
                    "Link preview fetch failed: "
                        + (e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName()),
                    classifyIoErrorCode(e, httpCall),
                    e
                );
            }

            @Override
            public void onResponse(@NonNull Call httpCall, @NonNull Response response) {
                try (Response res = response) {
                    String contentType = res.header("Content-Type");
                    if (isDirectImageContentType(contentType)) {
                        httpCall.cancel();
                        if (!res.isSuccessful()) {
                            call.reject("HTTP " + res.code(), ERR_NETWORK_ERROR);
                            return;
                        }
                        JSObject out = new JSObject();
                        out.put("status", res.code());
                        out.put("body", "");
                        out.put("url", res.request().url().toString());
                        if (contentType != null && !contentType.isEmpty()) {
                            out.put("contentType", contentType);
                        }
                        call.resolve(out);
                        return;
                    }
                    if (!isHtmlContentType(contentType)) {
                        httpCall.cancel();
                        call.reject("Unsupported Content-Type", "UNSUPPORTED_CONTENT_TYPE");
                        return;
                    }
                    byte[] raw = readBoundedHtmlBytes(httpCall, res.body(), maxBytes);
                    String lowerCt = contentType != null ? contentType.toLowerCase(Locale.ROOT) : "";
                    String bodyStr = (lowerCt.contains("iso-8859-1") || lowerCt.contains("latin1"))
                        ? new String(raw, StandardCharsets.ISO_8859_1)
                        : decodeTruncatedUtf8(raw);

                    JSObject out = new JSObject();
                    out.put("status", res.code());
                    out.put("body", bodyStr);
                    out.put("url", res.request().url().toString());
                    if (contentType != null && !contentType.isEmpty()) {
                        out.put("contentType", contentType);
                    }
                    call.resolve(out);
                } catch (Exception ex) {
                    call.reject(
                        "Link preview read failed: " + ex.getMessage(),
                        classifyIoErrorCode(ex, httpCall),
                        ex
                    );
                }
            }
        });
    }

    private static boolean isValidReturnedHttpsUrl(@Nullable String raw, @NonNull String... allowedHosts) {
        if (raw == null) return false;
        String trimmed = raw.trim();
        if (!trimmed.startsWith("https://") || trimmed.length() > 2048 || hasRawUserInfo(trimmed)) {
            return false;
        }
        for (int i = 0; i < trimmed.length(); i++) {
            char c = trimmed.charAt(i);
            if (c <= 0x20 || c == 0x7f) return false;
        }
        HttpUrl parsed = HttpUrl.parse(trimmed);
        if (parsed == null || !"https".equalsIgnoreCase(parsed.scheme())) {
            return false;
        }
        if (!parsed.username().isEmpty() || !parsed.password().isEmpty()) {
            return false;
        }
        if (!isAllowedLinkPreviewUrl(parsed)) {
            return false;
        }
        String host = parsed.host().toLowerCase(Locale.ROOT);
        for (String allowed : allowedHosts) {
            if (host.equals(allowed) || host.endsWith("." + allowed)) {
                return true;
            }
        }
        return false;
    }

    private static String sanitizeUploadFilename(@Nullable String raw, @NonNull String ext) {
        String normalized = raw != null ? raw.trim().replace('\\', '/') : "";
        int slashIdx = normalized.lastIndexOf('/');
        String lastSegment = slashIdx >= 0 ? normalized.substring(slashIdx + 1) : normalized;
        int dotIdx = lastSegment.lastIndexOf('.');
        String base = dotIdx >= 0 ? lastSegment.substring(0, dotIdx) : lastSegment;
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < base.length(); i++) {
            char c = base.charAt(i);
            boolean ok =
                (c >= 'A' && c <= 'Z')
                    || (c >= 'a' && c <= 'z')
                    || (c >= '0' && c <= '9')
                    || c == '.'
                    || c == '_'
                    || c == '-';
            sb.append(ok ? c : '_');
        }
        String cleaned = sb.toString().replaceAll("^[._-]+|[._-]+$", "");
        if (cleaned.length() > 64) {
            cleaned = cleaned.substring(0, 64);
        }
        return (cleaned.isEmpty() ? "upload" : cleaned) + "." + ext;
    }

    @PluginMethod
    public void shortenUrl(PluginCall call) {
        String rawUrl = call.getString("url");
        if (rawUrl == null) {
            call.reject("Invalid or blocked URL", ERR_INVALID_URL);
            return;
        }
        String trimmed = rawUrl.trim();
        if (trimmed.isEmpty() || trimmed.length() > 2048 || hasRawUserInfo(trimmed)) {
            call.reject("Invalid or blocked URL", ERR_INVALID_URL);
            return;
        }
        for (int i = 0; i < trimmed.length(); i++) {
            char c = trimmed.charAt(i);
            if (c < 0x20 || c == 0x7f) {
                call.reject("Invalid or blocked URL", ERR_INVALID_URL);
                return;
            }
        }
        HttpUrl parsedTarget = HttpUrl.parse(trimmed);
        if (!isAllowedLinkPreviewUrl(parsedTarget)) {
            call.reject("Invalid or blocked URL", ERR_INVALID_URL);
            return;
        }
        String normalizedTarget = parsedTarget.toString();

        HttpUrl isGdBase = HttpUrl.parse("https://is.gd/create.php");
        HttpUrl tinyBase = HttpUrl.parse("https://tinyurl.com/api-create.php");
        if (isGdBase == null || tinyBase == null) {
            call.reject("Shortener endpoint error", "SHORTEN_FAILED");
            return;
        }

        HttpUrl isGdUrl = isGdBase.newBuilder()
            .addQueryParameter("format", "json")
            .addQueryParameter("url", normalizedTarget)
            .build();
        HttpUrl tinyUrl = tinyBase.newBuilder()
            .addQueryParameter("url", normalizedTarget)
            .build();

        Runnable tryTinyUrl = () -> {
            Request fallbackReq = new Request.Builder()
                .url(tinyUrl)
                .get()
                .header("Accept", "text/plain")
                .header("User-Agent", "MinPtt/1.0")
                .build();
            MEDIA_SHORTEN_CLIENT.newCall(fallbackReq).enqueue(new Callback() {
                @Override
                public void onFailure(@NonNull Call httpCall, @NonNull IOException e) {
                    call.reject("縮網址服務暫時無法使用，請稍後再試", "SHORTEN_FAILED", e);
                }

                @Override
                public void onResponse(@NonNull Call httpCall, @NonNull Response response) {
                    try (Response res = response) {
                        if (!res.isSuccessful()) {
                            call.reject("縮網址服務暫時無法使用，請稍後再試", "SHORTEN_FAILED");
                            return;
                        }
                        byte[] raw = readBoundedBytes(httpCall, res.body(), MAX_MEDIA_RESPONSE_BYTES, false);
                        String text = new String(raw, StandardCharsets.UTF_8).trim();
                        if (!isValidReturnedHttpsUrl(text, "tinyurl.com")) {
                            call.reject("縮網址服務暫時無法使用，請稍後再試", "SHORTEN_FAILED");
                            return;
                        }
                        JSObject out = new JSObject();
                        out.put("shortUrl", text);
                        out.put("provider", "tinyurl.com");
                        call.resolve(out);
                    } catch (Exception ex) {
                        call.reject("縮網址服務暫時無法使用，請稍後再試", "SHORTEN_FAILED", ex);
                    }
                }
            });
        };

        Request primaryReq = new Request.Builder()
            .url(isGdUrl)
            .get()
            .header("Accept", "application/json")
            .header("User-Agent", "MinPtt/1.0")
            .build();

        MEDIA_SHORTEN_CLIENT.newCall(primaryReq).enqueue(new Callback() {
            @Override
            public void onFailure(@NonNull Call httpCall, @NonNull IOException e) {
                tryTinyUrl.run();
            }

            @Override
            public void onResponse(@NonNull Call httpCall, @NonNull Response response) {
                try (Response res = response) {
                    if (res.isSuccessful()) {
                        byte[] raw = readBoundedBytes(httpCall, res.body(), MAX_MEDIA_RESPONSE_BYTES, false);
                        JSONObject json = new JSONObject(new String(raw, StandardCharsets.UTF_8));
                        String shortUrl = json.optString("shorturl", "").trim();
                        if (isValidReturnedHttpsUrl(shortUrl, "is.gd")) {
                            JSObject out = new JSObject();
                            out.put("shortUrl", shortUrl);
                            out.put("provider", "is.gd");
                            call.resolve(out);
                            return;
                        }
                    }
                } catch (Exception ignored) {
                    // Fall through to tinyurl.com
                }
                tryTinyUrl.run();
            }
        });
    }

    private boolean isUploadCancelled(UploadHandle handle) {
        synchronized (uploadLock) {
            return handle.cancelled;
        }
    }

    private boolean attachUploadCall(UploadHandle handle, Call httpCall) {
        synchronized (uploadLock) {
            if (handle.cancelled) {
                return false;
            }
            handle.activeCall = httpCall;
            return true;
        }
    }

    private void finishUpload(@Nullable String requestId, UploadHandle handle) {
        synchronized (uploadLock) {
            handle.activeCall = null;
            if (requestId != null && activeUploads.get(requestId) == handle) {
                activeUploads.remove(requestId);
            }
        }
    }

    private void cancelAllActiveUploads() {
        List<Call> toCancel = new ArrayList<>();
        synchronized (uploadLock) {
            for (UploadHandle handle : activeUploads.values()) {
                handle.cancelled = true;
                if (handle.activeCall != null) {
                    toCancel.add(handle.activeCall);
                    handle.activeCall = null;
                }
            }
            activeUploads.clear();
            pendingCancelledUploads.clear();
        }
        for (Call httpCall : toCancel) {
            httpCall.cancel();
        }
    }

    @PluginMethod
    public void cancelUpload(PluginCall call) {
        String rawRequestId = call.getString("requestId");
        String requestId = rawRequestId != null ? rawRequestId.trim() : "";
        if (!requestId.isEmpty()) {
            Call toCancel = null;
            synchronized (uploadLock) {
                UploadHandle handle = activeUploads.get(requestId);
                if (handle != null) {
                    handle.cancelled = true;
                    toCancel = handle.activeCall;
                    handle.activeCall = null;
                } else {
                    pendingCancelledUploads.add(requestId);
                    while (pendingCancelledUploads.size() > MAX_PENDING_CANCELLED_UPLOADS) {
                        Iterator<String> it = pendingCancelledUploads.iterator();
                        it.next();
                        it.remove();
                    }
                }
            }
            if (toCancel != null) {
                toCancel.cancel();
            }
        }
        call.resolve();
    }

    /**
     * `android.util.Base64.decode` silently skips invalid characters (unlike iOS `Data(base64Encoded:)`).
     * Validate standard RFC 4648 alphabet and trailing padding in O(n) with zero regex allocation.
     */
    private static boolean isValidStandardBase64(String s) {
        int len = s.length();
        if (len == 0 || (len & 3) != 0) return false;
        int pad = 0;
        if (s.charAt(len - 1) == '=') {
            pad++;
            if (s.charAt(len - 2) == '=') pad++;
        }
        int bodyEnd = len - pad;
        for (int i = 0; i < bodyEnd; i++) {
            char c = s.charAt(i);
            boolean ok =
                (c >= 'A' && c <= 'Z') ||
                (c >= 'a' && c <= 'z') ||
                (c >= '0' && c <= '9') ||
                c == '+' ||
                c == '/';
            if (!ok) return false;
        }
        return true;
    }

    @PluginMethod
    public void uploadImage(PluginCall call) {
        String rawRequestId = call.getString("requestId");
        final String requestId =
            rawRequestId != null && !rawRequestId.trim().isEmpty() ? rawRequestId.trim() : null;
        final UploadHandle handle = new UploadHandle();

        if (requestId != null) {
            boolean preCancelled = false;
            Call replacedCall = null;
            synchronized (uploadLock) {
                if (pendingCancelledUploads.remove(requestId)) {
                    preCancelled = true;
                } else {
                    UploadHandle prev = activeUploads.put(requestId, handle);
                    if (prev != null) {
                        prev.cancelled = true;
                        replacedCall = prev.activeCall;
                        prev.activeCall = null;
                    }
                }
            }
            if (replacedCall != null) {
                replacedCall.cancel();
            }
            if (preCancelled) {
                call.reject("已取消圖片上傳", "UPLOAD_CANCELLED");
                return;
            }
        }

        boolean startedAsync = false;
        try {
            String rawMime = call.getString("mimeType");
            String normalizedMime = rawMime != null ? rawMime.trim().toLowerCase(Locale.ROOT) : "";
            if ("image/jpg".equals(normalizedMime)) {
                normalizedMime = "image/jpeg";
            }
            String ext = ALLOWED_IMAGE_MIME_EXT.get(normalizedMime);
            if (ext == null) {
                call.reject("Unsupported image MIME type", "INVALID_MIME_TYPE");
                return;
            }

            String rawBase64 = call.getString("dataBase64");
            if (rawBase64 == null) {
                call.reject("Missing image data", "INVALID_IMAGE_DATA");
                return;
            }
            String cleanedBase64 = rawBase64.replaceAll("\\s+", "");
            if (cleanedBase64.isEmpty()) {
                call.reject("Empty image data", "INVALID_IMAGE_DATA");
                return;
            }
            if (cleanedBase64.length() > ((MAX_IMAGE_UPLOAD_BYTES * 4) / 3) + 64) {
                call.reject("圖片超過 10 MB 上限", "IMAGE_TOO_LARGE");
                return;
            }

            if (cleanedBase64.length() % 4 != 0 || !isValidStandardBase64(cleanedBase64)) {
                call.reject("Invalid base64 image data", "INVALID_IMAGE_DATA");
                return;
            }

            final byte[] imageBytes;
            try {
                imageBytes = Base64.decode(cleanedBase64, Base64.DEFAULT);
            } catch (IllegalArgumentException ex) {
                call.reject("Invalid base64 image data", "INVALID_IMAGE_DATA", ex);
                return;
            }
            if (imageBytes == null || imageBytes.length == 0) {
                call.reject("Empty image data", "INVALID_IMAGE_DATA");
                return;
            }
            if (imageBytes.length > MAX_IMAGE_UPLOAD_BYTES) {
                call.reject("圖片超過 10 MB 上限", "IMAGE_TOO_LARGE");
                return;
            }

            if (isUploadCancelled(handle)) {
                call.reject("已取消圖片上傳", "UPLOAD_CANCELLED");
                return;
            }

            final String finalMime = normalizedMime;
            final String safeFilename = sanitizeUploadFilename(call.getString("filename"), ext);
            final MediaType mediaType = MediaType.parse(finalMime);

            Runnable tryCatbox = () -> {
                if (isUploadCancelled(handle)) {
                    finishUpload(requestId, handle);
                    call.reject("已取消圖片上傳", "UPLOAD_CANCELLED");
                    return;
                }
                RequestBody fileBody = RequestBody.create(imageBytes, mediaType);
                MultipartBody body = new MultipartBody.Builder()
                    .setType(MultipartBody.FORM)
                    .addFormDataPart("reqtype", "fileupload")
                    .addFormDataPart("fileToUpload", safeFilename, fileBody)
                    .build();
                Request fallbackReq = new Request.Builder()
                    .url("https://catbox.moe/user/api.php")
                    .post(body)
                    .header("Accept", "text/plain")
                    .header("User-Agent", "MinPtt/1.0")
                    .build();
                Call fallbackCall = MEDIA_UPLOAD_CLIENT.newCall(fallbackReq);
                if (!attachUploadCall(handle, fallbackCall)) {
                    finishUpload(requestId, handle);
                    call.reject("已取消圖片上傳", "UPLOAD_CANCELLED");
                    return;
                }
                fallbackCall.enqueue(new Callback() {
                    @Override
                    public void onFailure(@NonNull Call httpCall, @NonNull IOException e) {
                        boolean cancelled = isUploadCancelled(handle);
                        finishUpload(requestId, handle);
                        if (cancelled) {
                            call.reject("已取消圖片上傳", "UPLOAD_CANCELLED");
                        } else {
                            call.reject("圖片上傳失敗，請稍後再試", "UPLOAD_FAILED", e);
                        }
                    }

                    @Override
                    public void onResponse(@NonNull Call httpCall, @NonNull Response response) {
                        try (Response res = response) {
                            if (isUploadCancelled(handle)) {
                                finishUpload(requestId, handle);
                                call.reject("已取消圖片上傳", "UPLOAD_CANCELLED");
                                return;
                            }
                            if (!res.isSuccessful()) {
                                finishUpload(requestId, handle);
                                call.reject("圖片上傳失敗，請稍後再試", "UPLOAD_FAILED");
                                return;
                            }
                            byte[] raw = readBoundedBytes(httpCall, res.body(), MAX_MEDIA_RESPONSE_BYTES, false);
                            String text = new String(raw, StandardCharsets.UTF_8).trim();
                            if (!isValidReturnedHttpsUrl(text, "catbox.moe")) {
                                finishUpload(requestId, handle);
                                call.reject("圖片上傳失敗，請稍後再試", "UPLOAD_FAILED");
                                return;
                            }
                            if (isUploadCancelled(handle)) {
                                finishUpload(requestId, handle);
                                call.reject("已取消圖片上傳", "UPLOAD_CANCELLED");
                                return;
                            }
                            finishUpload(requestId, handle);
                            JSObject out = new JSObject();
                            out.put("url", text);
                            out.put("provider", "catbox.moe");
                            call.resolve(out);
                        } catch (Exception ex) {
                            boolean cancelled = isUploadCancelled(handle);
                            finishUpload(requestId, handle);
                            if (cancelled) {
                                call.reject("已取消圖片上傳", "UPLOAD_CANCELLED");
                            } else {
                                call.reject("圖片上傳失敗，請稍後再試", "UPLOAD_FAILED", ex);
                            }
                        }
                    }
                });
            };

            RequestBody primaryFileBody = RequestBody.create(imageBytes, mediaType);
            MultipartBody primaryBody = new MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart("key", FREEIMAGE_API_KEY)
                .addFormDataPart("action", "upload")
                .addFormDataPart("format", "json")
                .addFormDataPart("source", safeFilename, primaryFileBody)
                .build();
            Request primaryReq = new Request.Builder()
                .url("https://freeimage.host/api/1/upload")
                .post(primaryBody)
                .header("Accept", "application/json")
                .header("User-Agent", "MinPtt/1.0")
                .build();

            Call primaryCall = MEDIA_UPLOAD_CLIENT.newCall(primaryReq);
            if (!attachUploadCall(handle, primaryCall)) {
                call.reject("已取消圖片上傳", "UPLOAD_CANCELLED");
                return;
            }
            startedAsync = true;
            primaryCall.enqueue(new Callback() {
                @Override
                public void onFailure(@NonNull Call httpCall, @NonNull IOException e) {
                    if (isUploadCancelled(handle)) {
                        finishUpload(requestId, handle);
                        call.reject("已取消圖片上傳", "UPLOAD_CANCELLED");
                        return;
                    }
                    tryCatbox.run();
                }

                @Override
                public void onResponse(@NonNull Call httpCall, @NonNull Response response) {
                    try (Response res = response) {
                        if (isUploadCancelled(handle)) {
                            finishUpload(requestId, handle);
                            call.reject("已取消圖片上傳", "UPLOAD_CANCELLED");
                            return;
                        }
                        if (res.isSuccessful()) {
                            byte[] raw = readBoundedBytes(httpCall, res.body(), MAX_MEDIA_RESPONSE_BYTES, false);
                            JSONObject json = new JSONObject(new String(raw, StandardCharsets.UTF_8));
                            if (json.optInt("status_code", 0) == 200) {
                                JSONObject imageObj = json.optJSONObject("image");
                                String url = imageObj != null ? imageObj.optString("url", "").trim() : "";
                                if (isValidReturnedHttpsUrl(url, "iili.io", "freeimage.host")) {
                                    if (isUploadCancelled(handle)) {
                                        finishUpload(requestId, handle);
                                        call.reject("已取消圖片上傳", "UPLOAD_CANCELLED");
                                        return;
                                    }
                                    finishUpload(requestId, handle);
                                    JSObject out = new JSObject();
                                    out.put("url", url);
                                    out.put("provider", "freeimage.host");
                                    call.resolve(out);
                                    return;
                                }
                            }
                        }
                    } catch (Exception ignored) {
                        // Fall through to catbox.moe unless cancelled
                    }
                    if (isUploadCancelled(handle)) {
                        finishUpload(requestId, handle);
                        call.reject("已取消圖片上傳", "UPLOAD_CANCELLED");
                        return;
                    }
                    tryCatbox.run();
                }
            });
        } finally {
            if (!startedAsync) {
                finishUpload(requestId, handle);
            }
        }
    }

    private void deleteVaultLocked() throws IOException {
        boolean committed = getVaultPrefs().edit().remove(PREF_IV).remove(PREF_DATA).commit();
        if (!committed) {
            throw new IOException("Failed to clear credential vault preferences");
        }
    }

    private CredentialVault readCredentialVaultLocked() throws Exception {
        SharedPreferences prefs = getVaultPrefs();
        String ivB64 = prefs.getString(PREF_IV, null);
        String dataB64 = prefs.getString(PREF_DATA, null);
        if (ivB64 == null || dataB64 == null) {
            return new CredentialVault(null, new ArrayList<>());
        }

        try {
            SecretKey key = getOrCreateSecretKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            byte[] iv = Base64.decode(ivB64, Base64.NO_WRAP);
            byte[] encrypted = Base64.decode(dataB64, Base64.NO_WRAP);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
            String jsonStr = new String(cipher.doFinal(encrypted), StandardCharsets.UTF_8);
            JSONObject payload = new JSONObject(jsonStr);

            // v2 multi-account vault format
            JSONArray rawAccounts = payload.optJSONArray("accounts");
            if (rawAccounts != null) {
                List<VaultAccount> accounts = new ArrayList<>();
                Set<String> seenLower = new HashSet<>();
                for (int i = 0; i < rawAccounts.length(); i++) {
                    JSONObject item = rawAccounts.optJSONObject(i);
                    if (item == null) continue;
                    String user = item.optString("username", "").trim();
                    String pass = item.optString("password", "");
                    if (user.isEmpty() || pass.isEmpty()) continue;
                    String lower = user.toLowerCase(Locale.ROOT);
                    if (seenLower.contains(lower)) continue;
                    seenLower.add(lower);
                    long updatedAt = item.optLong("updatedAt", 0L);
                    accounts.add(new VaultAccount(user, pass, updatedAt));
                    if (accounts.size() >= MAX_SAVED_ACCOUNTS) break;
                }
                String activeUsername = null;
                if (!payload.isNull("activeUsername")) {
                    String rawActive = payload.optString("activeUsername", "").trim();
                    if (!rawActive.isEmpty()) {
                        String lowerActive = rawActive.toLowerCase(Locale.ROOT);
                        for (VaultAccount acc : accounts) {
                            if (acc.username.toLowerCase(Locale.ROOT).equals(lowerActive)) {
                                activeUsername = acc.username;
                                break;
                            }
                        }
                    }
                }
                return new CredentialVault(activeUsername, accounts);
            }

            // Automatic v1 single-account migration
            String v1User = payload.optString("username", "").trim();
            String v1Pass = payload.optString("password", "");
            if (!v1User.isEmpty() && !v1Pass.isEmpty()) {
                List<VaultAccount> migrated = new ArrayList<>();
                migrated.add(new VaultAccount(v1User, v1Pass, 0L));
                return new CredentialVault(v1User, migrated);
            }

            throw new JSONException("Invalid credential vault format");
        } catch (KeyPermanentlyInvalidatedException ex) {
            // Key permanently invalidated by OS security state change: delete alias & wipe vault cleanly
            deleteSecretKeyLocked();
            deleteVaultLocked();
            return new CredentialVault(null, new ArrayList<>());
        } catch (InvalidKeyException | UnrecoverableKeyException ex) {
            // Key corrupted or unrecoverable: delete alias & wipe vault cleanly so future saves recreate it
            deleteSecretKeyLocked();
            deleteVaultLocked();
            return new CredentialVault(null, new ArrayList<>());
        } catch (AEADBadTagException | JSONException | IllegalArgumentException ex) {
            // Ciphertext tampered or payload permanently corrupted: wipe vault cleanly
            deleteVaultLocked();
            return new CredentialVault(null, new ArrayList<>());
        }
    }

    private void writeCredentialVaultLocked(@NonNull CredentialVault vault) throws Exception {
        if (vault.accounts.isEmpty()) {
            deleteVaultLocked();
            return;
        }
        JSONArray accountsArr = new JSONArray();
        int count = Math.min(vault.accounts.size(), MAX_SAVED_ACCOUNTS);
        for (int i = 0; i < count; i++) {
            VaultAccount entry = vault.accounts.get(i);
            JSONObject obj = new JSONObject();
            obj.put("username", entry.username);
            obj.put("password", entry.password);
            obj.put("updatedAt", entry.updatedAt);
            accountsArr.put(obj);
        }

        JSONObject payload = new JSONObject();
        payload.put("version", 2);
        payload.put("activeUsername", vault.activeUsername != null ? vault.activeUsername : JSONObject.NULL);
        payload.put("accounts", accountsArr);

        byte[] plaintext = payload.toString().getBytes(StandardCharsets.UTF_8);
        byte[] iv;
        byte[] encrypted;
        for (int attempt = 0; ; attempt++) {
            try {
                SecretKey key = getOrCreateSecretKey();
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, key);
                iv = cipher.getIV();
                encrypted = cipher.doFinal(plaintext);
                break;
            } catch (KeyPermanentlyInvalidatedException ex) {
                if (attempt > 0) throw ex;
                deleteSecretKeyLocked();
            } catch (InvalidKeyException | UnrecoverableKeyException ex) {
                if (attempt > 0) throw ex;
                deleteSecretKeyLocked();
            }
        }

        boolean committed = getVaultPrefs()
            .edit()
            .putString(PREF_IV, Base64.encodeToString(iv, Base64.NO_WRAP))
            .putString(PREF_DATA, Base64.encodeToString(encrypted, Base64.NO_WRAP))
            .commit();
        if (!committed) {
            throw new IOException("Failed to persist credential vault preferences");
        }
    }

    @PluginMethod
    public void saveCredentials(PluginCall call) {
        String rawUsername = call.getString("username");
        String password = call.getString("password");
        if (rawUsername == null || rawUsername.trim().isEmpty() || password == null || password.isEmpty()) {
            call.reject("Missing username or password", "INVALID_ARGUMENT");
            return;
        }
        String username = rawUsername.trim();
        synchronized (vaultLock) {
            try {
                CredentialVault vault = readCredentialVaultLocked();
                String lower = username.toLowerCase(Locale.ROOT);
                for (int i = vault.accounts.size() - 1; i >= 0; i--) {
                    if (vault.accounts.get(i).username.toLowerCase(Locale.ROOT).equals(lower)) {
                        vault.accounts.remove(i);
                    }
                }
                vault.accounts.add(0, new VaultAccount(username, password, System.currentTimeMillis()));
                while (vault.accounts.size() > MAX_SAVED_ACCOUNTS) {
                    vault.accounts.remove(vault.accounts.size() - 1);
                }
                vault.activeUsername = username;
                writeCredentialVaultLocked(vault);
                call.resolve();
            } catch (Exception ex) {
                call.reject("無法安全儲存憑證: " + ex.getMessage(), "KEYSTORE_ERROR", ex);
            }
        }
    }

    @PluginMethod
    public void loadCredentials(PluginCall call) {
        JSObject empty = new JSObject();
        empty.put("username", JSONObject.NULL);
        empty.put("password", JSONObject.NULL);

        String rawRequested = call.getString("username");
        String requested = rawRequested != null ? rawRequested.trim() : "";

        synchronized (vaultLock) {
            try {
                CredentialVault vault = readCredentialVaultLocked();
                String target = !requested.isEmpty() ? requested : vault.activeUsername;
                if (target == null || target.isEmpty()) {
                    call.resolve(empty);
                    return;
                }
                String targetLower = target.toLowerCase(Locale.ROOT);
                for (VaultAccount acc : vault.accounts) {
                    if (acc.username.toLowerCase(Locale.ROOT).equals(targetLower)) {
                        JSObject out = new JSObject();
                        out.put("username", acc.username);
                        out.put("password", acc.password);
                        call.resolve(out);
                        return;
                    }
                }
                call.resolve(empty);
            } catch (Exception ex) {
                // Transient Keystore/binder failure (e.g. shortly after boot): reject so caller preserves vault for retry
                call.reject(
                    "無法存取憑證保險庫: " + (ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName()),
                    "KEYSTORE_ERROR",
                    ex
                );
            }
        }
    }

    @PluginMethod
    public void clearCredentials(PluginCall call) {
        boolean deactivateOnly = Boolean.TRUE.equals(call.getBoolean("deactivateOnly", false));
        String rawRequested = call.getString("username");
        String requested = rawRequested != null ? rawRequested.trim() : "";

        synchronized (vaultLock) {
            try {
                if (!deactivateOnly && requested.isEmpty()) {
                    deleteVaultLocked();
                    call.resolve();
                    return;
                }
                CredentialVault vault = readCredentialVaultLocked();
                if (vault.accounts.isEmpty()) {
                    deleteVaultLocked();
                    call.resolve();
                    return;
                }
                if (deactivateOnly) {
                    vault.activeUsername = null;
                } else {
                    String targetLower = requested.toLowerCase(Locale.ROOT);
                    for (int i = vault.accounts.size() - 1; i >= 0; i--) {
                        if (vault.accounts.get(i).username.toLowerCase(Locale.ROOT).equals(targetLower)) {
                            vault.accounts.remove(i);
                        }
                    }
                    if (vault.activeUsername != null
                        && vault.activeUsername.toLowerCase(Locale.ROOT).equals(targetLower)) {
                        vault.activeUsername = null;
                    }
                }
                writeCredentialVaultLocked(vault);
                call.resolve();
            } catch (Exception ex) {
                call.reject(
                    "無法更新憑證保險庫: " + (ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName()),
                    "KEYSTORE_ERROR",
                    ex
                );
            }
        }
    }

    @PluginMethod
    public void listSavedAccounts(PluginCall call) {
        synchronized (vaultLock) {
            try {
                CredentialVault vault = readCredentialVaultLocked();
                JSArray accountsArr = new JSArray();
                for (VaultAccount acc : vault.accounts) {
                    accountsArr.put(acc.username);
                }
                JSObject out = new JSObject();
                out.put("accounts", accountsArr);
                out.put("activeUsername", vault.activeUsername != null ? vault.activeUsername : JSONObject.NULL);
                call.resolve(out);
            } catch (Exception ex) {
                call.reject(
                    "無法存取憑證保險庫: " + (ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName()),
                    "KEYSTORE_ERROR",
                    ex
                );
            }
        }
    }

    @PluginMethod
    public void openBrowser(PluginCall call) {
        String safeUrl = sanitizeExternalUrl(call.getString("url"));
        if (safeUrl == null) {
            call.reject("Invalid external URL", ERR_INVALID_URL);
            return;
        }
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No active activity");
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                CustomTabColorSchemeParams darkParams = new CustomTabColorSchemeParams.Builder()
                    .setToolbarColor(Color.parseColor("#111722"))
                    .build();
                CustomTabsIntent customTabsIntent = new CustomTabsIntent.Builder()
                    .setDefaultColorSchemeParams(darkParams)
                    .setShowTitle(true)
                    .setUrlBarHidingEnabled(true)
                    .build();
                customTabsIntent.launchUrl(activity, Uri.parse(safeUrl));
                call.resolve();
            } catch (Exception ex) {
                try {
                    Intent fallback = new Intent(Intent.ACTION_VIEW, Uri.parse(safeUrl));
                    activity.startActivity(fallback);
                    call.resolve();
                } catch (Exception inner) {
                    call.reject("無法開啟連結: " + inner.getMessage(), inner);
                }
            }
        });
    }

    @PluginMethod
    public void copyToClipboard(PluginCall call) {
        String text = call.getString("text", "");
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("No active context");
            return;
        }
        try {
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null) {
                call.reject("Clipboard service unavailable");
                return;
            }
            cm.setPrimaryClip(ClipData.newPlainText("MinPtt", text != null ? text : ""));
            JSObject result = new JSObject();
            result.put("copied", true);
            call.resolve(result);
        } catch (Exception ex) {
            call.reject("Failed to copy text", ex);
        }
    }

    @Nullable
    private static String[] resolveSavableImageMime(@Nullable String contentType) {
        if (contentType == null) return null;
        int semi = contentType.indexOf(';');
        String mime = (semi >= 0 ? contentType.substring(0, semi) : contentType)
            .trim()
            .toLowerCase(Locale.ROOT);
        switch (mime) {
            case "image/jpeg":
            case "image/jpg":
                return new String[] { "image/jpeg", "jpg" };
            case "image/png":
                return new String[] { "image/png", "png" };
            case "image/gif":
                return new String[] { "image/gif", "gif" };
            case "image/webp":
                return new String[] { "image/webp", "webp" };
            case "image/heic":
                return new String[] { "image/heic", "heic" };
            case "image/heif":
                return new String[] { "image/heif", "heif" };
            case "image/avif":
                return new String[] { "image/avif", "avif" };
            default:
                return null;
        }
    }

    private static boolean isEmptyOrOctetStream(@Nullable String contentType) {
        if (contentType == null || contentType.trim().isEmpty()) return true;
        int semi = contentType.indexOf(';');
        String mime = (semi >= 0 ? contentType.substring(0, semi) : contentType)
            .trim()
            .toLowerCase(Locale.ROOT);
        return mime.isEmpty() || "application/octet-stream".equals(mime);
    }

    @Nullable
    private static String[] sniffImageMime(@NonNull byte[] bytes) {
        int len = bytes.length;
        if (len < 4) return null;
        if ((bytes[0] & 0xFF) == 0xFF && (bytes[1] & 0xFF) == 0xD8 && (bytes[2] & 0xFF) == 0xFF) {
            return new String[] { "image/jpeg", "jpg" };
        }
        if (
            len >= 8
                && (bytes[0] & 0xFF) == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47
                && bytes[4] == 0x0D && bytes[5] == 0x0A && bytes[6] == 0x1A && bytes[7] == 0x0A
        ) {
            return new String[] { "image/png", "png" };
        }
        if (
            len >= 6
                && bytes[0] == 0x47 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x38
                && (bytes[4] == 0x37 || bytes[4] == 0x39) && bytes[5] == 0x61
        ) {
            return new String[] { "image/gif", "gif" };
        }
        if (
            len >= 12
                && bytes[0] == 0x52 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x46
                && bytes[8] == 0x57 && bytes[9] == 0x45 && bytes[10] == 0x42 && bytes[11] == 0x50
        ) {
            return new String[] { "image/webp", "webp" };
        }
        if (
            len >= 12
                && bytes[4] == 0x66 && bytes[5] == 0x74 && bytes[6] == 0x79 && bytes[7] == 0x70
        ) {
            String brand = new String(bytes, 8, 4, StandardCharsets.US_ASCII).toLowerCase(Locale.ROOT);
            if ("heic".equals(brand) || "heix".equals(brand) || "hevc".equals(brand) || "hevx".equals(brand)) {
                return new String[] { "image/heic", "heic" };
            }
            if ("mif1".equals(brand) || "msf1".equals(brand)) {
                return new String[] { "image/heif", "heif" };
            }
            if ("avif".equals(brand) || "avis".equals(brand)) {
                return new String[] { "image/avif", "avif" };
            }
        }
        return null;
    }

    @NonNull
    private static String resolveDownloadFilename(
        @Nullable String requested,
        @Nullable HttpUrl finalUrl,
        @NonNull String ext
    ) {
        String candidate = requested != null && !requested.trim().isEmpty() ? requested : null;
        if (candidate == null && finalUrl != null) {
            List<String> segments = finalUrl.pathSegments();
            if (!segments.isEmpty()) {
                candidate = segments.get(segments.size() - 1);
            }
        }
        String sanitized = sanitizeUploadFilename(candidate, ext);
        if (("upload." + ext).equals(sanitized)) {
            return "minptt-" + System.currentTimeMillis() + "." + ext;
        }
        return sanitized;
    }

    private void clearPendingSaveImage() {
        File stale;
        synchronized (saveImageLock) {
            stale = pendingSaveImageFile;
            pendingSaveImageFile = null;
            pendingSaveImageName = null;
        }
        if (stale != null && stale.exists()) {
            //noinspection ResultOfMethodCallIgnored
            stale.delete();
        }
    }

    private void cancelAllActiveImageDownloads() {
        for (Call active : activeImageDownloads) {
            active.cancel();
        }
        activeImageDownloads.clear();
        clearPendingSaveImage();
    }

    private void saveImageToGallery(
        @NonNull PluginCall call,
        @NonNull byte[] bytes,
        @NonNull String mimeType,
        @NonNull String filename
    ) {
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("No active context", "SAVE_FAILED");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = ctx.getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, filename);
            values.put(MediaStore.Images.Media.MIME_TYPE, mimeType);
            values.put(
                MediaStore.Images.Media.RELATIVE_PATH,
                Environment.DIRECTORY_PICTURES + File.separator + "MinPtt"
            );
            values.put(MediaStore.Images.Media.IS_PENDING, 1);

            Uri collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            Uri itemUri = null;
            try {
                itemUri = resolver.insert(collection, values);
                if (itemUri == null) {
                    call.reject("Failed to create MediaStore entry", "SAVE_FAILED");
                    return;
                }
                try (OutputStream out = resolver.openOutputStream(itemUri)) {
                    if (out == null) {
                        throw new IOException("Unable to open MediaStore output stream");
                    }
                    out.write(bytes);
                    out.flush();
                }
                ContentValues done = new ContentValues();
                done.put(MediaStore.Images.Media.IS_PENDING, 0);
                resolver.update(itemUri, done, null, null);
                JSObject result = new JSObject();
                result.put("saved", true);
                result.put("filename", filename);
                call.resolve(result);
            } catch (Exception ex) {
                if (itemUri != null) {
                    try {
                        resolver.delete(itemUri, null, null);
                    } catch (Exception ignored) {
                        // Best-effort cleanup of incomplete pending MediaStore row
                    }
                }
                call.reject("Failed to save image", "SAVE_FAILED", ex);
            }
            return;
        }

        // Android 7-9 (API 24-28): zero-permission system document saver via ACTION_CREATE_DOCUMENT
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No active activity", "SAVE_FAILED");
            return;
        }
        File tempFile = new File(ctx.getCacheDir(), "minptt-save-" + UUID.randomUUID() + ".tmp");
        try (FileOutputStream fos = new FileOutputStream(tempFile)) {
            fos.write(bytes);
            fos.flush();
        } catch (IOException ex) {
            //noinspection ResultOfMethodCallIgnored
            tempFile.delete();
            call.reject("Failed to prepare image file", "SAVE_FAILED", ex);
            return;
        }
        synchronized (saveImageLock) {
            if (pendingSaveImageFile != null) {
                //noinspection ResultOfMethodCallIgnored
                tempFile.delete();
                call.reject("Another save dialog is already open", "PRESENTATION_BUSY");
                return;
            }
            pendingSaveImageFile = tempFile;
            pendingSaveImageName = filename;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mimeType);
        intent.putExtra(Intent.EXTRA_TITLE, filename);
        activity.runOnUiThread(() -> {
            try {
                startActivityForResult(call, intent, "handleSaveImageDocumentResult");
            } catch (Exception ex) {
                clearPendingSaveImage();
                call.reject("Unable to open save dialog", "SAVE_FAILED", ex);
            }
        });
    }

    @ActivityCallback
    private void handleSaveImageDocumentResult(@Nullable PluginCall call, @NonNull ActivityResult result) {
        File tempFile;
        String filename;
        synchronized (saveImageLock) {
            tempFile = pendingSaveImageFile;
            filename = pendingSaveImageName != null ? pendingSaveImageName : "minptt-image";
            pendingSaveImageFile = null;
            pendingSaveImageName = null;
        }
        if (call == null) {
            if (tempFile != null && tempFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tempFile.delete();
            }
            return;
        }
        Intent data = result.getData();
        Uri destUri = data != null ? data.getData() : null;
        if (result.getResultCode() != Activity.RESULT_OK || destUri == null) {
            if (tempFile != null && tempFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tempFile.delete();
            }
            call.reject("Image save cancelled", ERR_REQUEST_CANCELLED);
            return;
        }
        if (tempFile == null || !tempFile.exists()) {
            call.reject("Image data expired", "SAVE_FAILED");
            return;
        }
        Context ctx = getContext();
        if (ctx == null) {
            //noinspection ResultOfMethodCallIgnored
            tempFile.delete();
            call.reject("No active context", "SAVE_FAILED");
            return;
        }
        final File sourceFile = tempFile;
        final String resolvedName = filename;
        IMAGE_DOWNLOAD_CLIENT.dispatcher().executorService().execute(() -> {
            try (
                InputStream in = new FileInputStream(sourceFile);
                OutputStream out = ctx.getContentResolver().openOutputStream(destUri)
            ) {
                if (out == null) {
                    throw new IOException("Unable to open destination output stream");
                }
                byte[] buf = new byte[8192];
                int read;
                while ((read = in.read(buf)) != -1) {
                    out.write(buf, 0, read);
                }
                out.flush();
                JSObject payload = new JSObject();
                payload.put("saved", true);
                payload.put("filename", resolvedName);
                call.resolve(payload);
            } catch (Exception ex) {
                call.reject("Failed to write image", "SAVE_FAILED", ex);
            } finally {
                if (sourceFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    sourceFile.delete();
                }
            }
        });
    }

    @PluginMethod
    public void saveImage(PluginCall call) {
        String rawUrl = call.getString("url", "");
        String trimmedUrl = rawUrl != null ? rawUrl.trim() : "";
        if (trimmedUrl.isEmpty() || hasRawUserInfo(trimmedUrl)) {
            call.reject("Invalid or blocked image URL", ERR_INVALID_URL);
            return;
        }
        HttpUrl parsed = HttpUrl.parse(trimmedUrl);
        if (!isAllowedLinkPreviewUrl(parsed)) {
            call.reject("Invalid or blocked image URL", ERR_INVALID_URL);
            return;
        }
        String requestedFilename = call.getString("filename");
        Request request = new Request.Builder()
            .url(parsed)
            .get()
            .header("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8")
            .header(
                "User-Agent",
                "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
            )
            .build();
        Call httpCall = IMAGE_DOWNLOAD_CLIENT.newCall(request);
        activeImageDownloads.add(httpCall);
        httpCall.enqueue(new Callback() {
            @Override
            public void onFailure(@NonNull Call callRef, @NonNull IOException e) {
                activeImageDownloads.remove(callRef);
                String code = classifyIoErrorCode(e, callRef);
                String message;
                if (ERR_REQUEST_CANCELLED.equals(code)) {
                    message = "Image download cancelled";
                } else if (ERR_TOO_MANY_REDIRECTS.equals(code)) {
                    message = "Too many redirects";
                } else if (ERR_FORBIDDEN_REDIRECT.equals(code)) {
                    message = "Redirect to blocked host";
                } else if (ERR_INVALID_URL.equals(code)) {
                    message = "Invalid or blocked image URL";
                } else if (ERR_REQUEST_TIMEOUT.equals(code)) {
                    message = "Image download timed out";
                } else {
                    message = "Image download failed";
                }
                call.reject(message, code, e);
            }

            @Override
            public void onResponse(@NonNull Call callRef, @NonNull Response response) {
                try (Response resp = response) {
                    if (!resp.isSuccessful()) {
                        call.reject("HTTP " + resp.code(), "DOWNLOAD_FAILED");
                        return;
                    }
                    String contentType = resp.header("Content-Type");
                    String[] resolved = resolveSavableImageMime(contentType);
                    boolean needsSniff = resolved == null && isEmptyOrOctetStream(contentType);
                    if (resolved == null && !needsSniff) {
                        call.reject("Unsupported image content type", "UNSUPPORTED_CONTENT_TYPE");
                        return;
                    }
                    byte[] bytes = readBoundedBytesWithCap(
                        callRef,
                        resp.body(),
                        MAX_IMAGE_SAVE_BYTES,
                        MAX_IMAGE_SAVE_BYTES,
                        false
                    );
                    if (bytes.length == 0) {
                        call.reject("Empty image response", "INVALID_IMAGE_DATA");
                        return;
                    }
                    String[] sniffed = sniffImageMime(bytes);
                    if (sniffed == null) {
                        if (needsSniff) {
                            call.reject("Unsupported image format", "UNSUPPORTED_CONTENT_TYPE");
                        } else {
                            call.reject("Invalid image data", "INVALID_IMAGE_DATA");
                        }
                        return;
                    }
                    if (!(!needsSniff
                            && "image/heif".equals(sniffed[0])
                            && ("image/heic".equals(resolved[0]) || "image/avif".equals(resolved[0])))) {
                        resolved = sniffed;
                    }
                    String filename = resolveDownloadFilename(
                        requestedFilename,
                        resp.request().url(),
                        resolved[1]
                    );
                    saveImageToGallery(call, bytes, resolved[0], filename);
                } catch (ResponseTooLargeException ex) {
                    call.reject("Image exceeds size limit", "IMAGE_TOO_LARGE", ex);
                } catch (IOException ex) {
                    String code = classifyIoErrorCode(ex, callRef);
                    String message = ERR_REQUEST_CANCELLED.equals(code)
                        ? "Image download cancelled"
                        : ERR_REQUEST_TIMEOUT.equals(code)
                            ? "Image download timed out"
                            : "Image download failed";
                    call.reject(message, code, ex);
                } finally {
                    activeImageDownloads.remove(callRef);
                }
            }
        });
    }

    @PluginMethod
    public void share(PluginCall call) {
        String title = call.getString("title", "");
        String text = call.getString("text", "");
        String url = call.getString("url", "");
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No active activity");
            return;
        }
        String trimmedTitle = title != null ? title.trim() : "";
        String trimmedText = text != null ? text.trim() : "";
        String safeUrl = (url != null && !url.trim().isEmpty()) ? sanitizeExternalUrl(url) : null;
        StringBuilder body = new StringBuilder();
        if (trimmedText.isEmpty()) {
            if (!trimmedTitle.isEmpty()) {
                body.append(trimmedTitle);
            }
        } else if (trimmedTitle.isEmpty() || trimmedText.equals(trimmedTitle)) {
            body.append(trimmedText);
        } else {
            body.append(trimmedTitle).append("\n").append(trimmedText);
        }
        if (safeUrl != null) {
            if (body.length() > 0) body.append("\n");
            body.append(safeUrl);
        }
        if (body.length() == 0) {
            call.reject("Nothing to share", ERR_INVALID_ARGUMENT);
            return;
        }
        final String shareSubject = trimmedTitle;
        final String shareBody = body.toString();
        activity.runOnUiThread(() -> {
            try {
                Intent sendIntent = new Intent(Intent.ACTION_SEND);
                sendIntent.setType("text/plain");
                if (!shareSubject.isEmpty()) {
                    sendIntent.putExtra(Intent.EXTRA_SUBJECT, shareSubject);
                }
                sendIntent.putExtra(Intent.EXTRA_TEXT, shareBody);
                activity.startActivity(Intent.createChooser(sendIntent, "分享文章"));
                call.resolve();
            } catch (Exception ex) {
                call.reject("無法開啟分享視窗: " + ex.getMessage(), ex);
            }
        });
    }

    private static String normalizeManufacturerName(@Nullable String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return "";
        switch (trimmed.toLowerCase(Locale.ROOT)) {
            case "google":
                return "Google";
            case "samsung":
                return "Samsung";
            case "sony":
                return "Sony";
            case "xiaomi":
                return "Xiaomi";
            case "redmi":
                return "Redmi";
            case "poco":
                return "POCO";
            case "asus":
                return "ASUS";
            case "oneplus":
                return "OnePlus";
            case "oppo":
                return "OPPO";
            case "vivo":
                return "vivo";
            case "iqoo":
                return "iQOO";
            case "realme":
                return "realme";
            case "nothing":
                return "Nothing";
            case "motorola":
                return "Motorola";
            case "htc":
                return "HTC";
            case "lg":
            case "lge":
                return "LG";
            case "huawei":
                return "HUAWEI";
            case "honor":
                return "HONOR";
            case "sharp":
                return "SHARP";
            case "zte":
                return "ZTE";
            case "tcl":
                return "TCL";
            default:
                return trimmed.substring(0, 1).toUpperCase(Locale.ROOT) + trimmed.substring(1);
        }
    }

    private static boolean startsWithBrandToken(@NonNull String model, @NonNull String brand) {
        if (brand.isEmpty()) return false;
        String lowerModel = model.toLowerCase(Locale.ROOT);
        String lowerBrand = brand.toLowerCase(Locale.ROOT);
        if (!lowerModel.startsWith(lowerBrand)) return false;
        if (lowerModel.length() == lowerBrand.length()) return true;
        char next = lowerModel.charAt(lowerBrand.length());
        return next == ' ' || next == '-' || next == '_';
    }

    private static String formatAndroidDisplayModel(@Nullable String rawManufacturer, @Nullable String rawModel) {
        String brand = normalizeManufacturerName(rawManufacturer);
        String model = rawModel != null ? rawModel.trim() : "";
        if (model.isEmpty()) {
            return brand.isEmpty() ? "Android" : brand;
        }
        if (brand.isEmpty()) {
            return model;
        }
        String rawMfgTrimmed = rawManufacturer != null ? rawManufacturer.trim() : "";
        if (startsWithBrandToken(model, brand)) {
            return brand + model.substring(brand.length());
        }
        if (!rawMfgTrimmed.isEmpty() && startsWithBrandToken(model, rawMfgTrimmed)) {
            return brand + model.substring(rawMfgTrimmed.length());
        }
        return brand + " " + model;
    }

    @PluginMethod
    public void getDeviceInfo(PluginCall call) {
        String rawManufacturer = Build.MANUFACTURER != null ? Build.MANUFACTURER.trim() : "";
        String displayModel = formatAndroidDisplayModel(rawManufacturer, Build.MODEL);
        JSObject out = new JSObject();
        out.put("platform", "android");
        out.put("model", displayModel);
        out.put("manufacturer", rawManufacturer);
        call.resolve(out);
    }

    @PluginMethod
    public void setSystemBarBackground(PluginCall call) {
        String raw = call.getString("color", "");
        String trimmed = raw != null ? raw.trim() : "";
        if (!trimmed.matches("^#[0-9A-Fa-f]{6}$")) {
            call.reject("Invalid hex color", "INVALID_ARGUMENT");
            return;
        }
        final int color;
        try {
            color = Color.parseColor(trimmed);
        } catch (IllegalArgumentException ex) {
            call.reject("Invalid hex color", "INVALID_ARGUMENT", ex);
            return;
        }
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            if (activity.getWindow() != null) {
                activity.getWindow().getDecorView().setBackgroundColor(color);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void wsConnect(PluginCall call) {
        String url = call.getString("url", "wss://ws.ptt.cc/bbs");
        if (url == null || !isAllowedWsUrl(url)) {
            call.reject("Only wss://ws.ptt.cc URLs are permitted", ERR_INVALID_URL);
            return;
        }
        String rawOrigin = call.getString("origin");
        if (rawOrigin != null && !rawOrigin.trim().isEmpty()
            && !PTT_WS_ORIGIN.equalsIgnoreCase(rawOrigin.trim())) {
            call.reject("Only https://term.ptt.cc Origin is permitted", ERR_INVALID_URL);
            return;
        }

        final Request request;
        try {
            request = new Request.Builder()
                .url(url)
                .header("Origin", PTT_WS_ORIGIN)
                .header("User-Agent", "Mozilla/5.0 (MinPtt Android)")
                .build();
        } catch (IllegalArgumentException ex) {
            call.reject("Invalid WebSocket request", ERR_INVALID_URL, ex);
            return;
        }

        final long token;
        final boolean[] terminated = new boolean[] { false };
        final AtomicBoolean socketClosed = new AtomicBoolean(false);
        WebSocket oldSocket = null;
        AtomicBoolean oldClosed = null;
        try {
            synchronized (wsLock) {
                oldSocket = activeSocket;
                oldClosed = activeSocketClosed;
                activeSocket = null;
                activeSocketClosed = null;
                token = ++connectionToken;
                WebSocket ws = WS_CLIENT.newWebSocket(request, new WebSocketListener() {
                    @Override
                    public void onOpen(@NonNull WebSocket webSocket, @NonNull Response response) {
                        synchronized (wsLock) {
                            if (connectionToken != token || terminated[0]) return;
                            emitWsEventLocked("wsOpen", new JSObject(), token);
                        }
                    }

                    @Override
                    public void onMessage(@NonNull WebSocket webSocket, @NonNull ByteString bytes) {
                        synchronized (wsLock) {
                            if (connectionToken != token || terminated[0]) return;
                        }
                        if (bytes.size() == 0) {
                            return;
                        }
                        if (bytes.size() > MAX_WS_MESSAGE_BYTES) {
                            JSObject ev = new JSObject();
                            ev.put("message", "WebSocket message exceeds size limit");
                            synchronized (wsLock) {
                                if (connectionToken != token || terminated[0]) return;
                                terminated[0] = true;
                                activeSocket = null;
                                activeSocketClosed = null;
                                emitWsEventLocked("wsError", ev, token);
                            }
                            closeSocketWithCancelFallback(webSocket, socketClosed, 1009, "Message too large");
                            return;
                        }
                        JSObject ev = new JSObject();
                        ev.put("dataBase64", Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP));
                        synchronized (wsLock) {
                            if (connectionToken != token || terminated[0]) return;
                            emitWsEventLocked("wsMessage", ev, token);
                        }
                    }

                    @Override
                    public void onMessage(@NonNull WebSocket webSocket, @NonNull String text) {
                        synchronized (wsLock) {
                            if (connectionToken != token || terminated[0]) return;
                        }
                        if (text.isEmpty()) {
                            return;
                        }
                        byte[] utf8 = text.length() > MAX_WS_MESSAGE_BYTES
                            ? null
                            : text.getBytes(StandardCharsets.UTF_8);
                        if (utf8 == null || utf8.length > MAX_WS_MESSAGE_BYTES) {
                            JSObject ev = new JSObject();
                            ev.put("message", "WebSocket message exceeds size limit");
                            synchronized (wsLock) {
                                if (connectionToken != token || terminated[0]) return;
                                terminated[0] = true;
                                activeSocket = null;
                                activeSocketClosed = null;
                                emitWsEventLocked("wsError", ev, token);
                            }
                            closeSocketWithCancelFallback(webSocket, socketClosed, 1009, "Message too large");
                            return;
                        }
                        if (utf8.length == 0) {
                            return;
                        }
                        JSObject ev = new JSObject();
                        ev.put("dataBase64", Base64.encodeToString(utf8, Base64.NO_WRAP));
                        synchronized (wsLock) {
                            if (connectionToken != token || terminated[0]) return;
                            emitWsEventLocked("wsMessage", ev, token);
                        }
                    }

                    @Override
                    public void onClosing(@NonNull WebSocket webSocket, int code, @NonNull String reason) {
                        synchronized (wsLock) {
                            if (connectionToken != token || terminated[0]) return;
                        }
                        closeSocketWithCancelFallback(webSocket, socketClosed, sanitizeWsCloseCode(code), "");
                    }

                    @Override
                    public void onClosed(@NonNull WebSocket webSocket, int code, @NonNull String reason) {
                        socketClosed.set(true);
                        JSObject ev = new JSObject();
                        ev.put("code", code);
                        ev.put("reason", reason);
                        synchronized (wsLock) {
                            if (connectionToken != token || terminated[0]) return;
                            terminated[0] = true;
                            activeSocket = null;
                            activeSocketClosed = null;
                            emitWsEventLocked("wsClose", ev, token);
                        }
                    }

                    @Override
                    public void onFailure(@NonNull WebSocket webSocket, @NonNull Throwable t, @Nullable Response response) {
                        socketClosed.set(true);
                        JSObject ev = new JSObject();
                        String errMsg = t.getMessage();
                        ev.put("message", (errMsg != null && !errMsg.isEmpty()) ? errMsg : t.getClass().getSimpleName());
                        synchronized (wsLock) {
                            if (connectionToken != token || terminated[0]) return;
                            terminated[0] = true;
                            activeSocket = null;
                            activeSocketClosed = null;
                            emitWsEventLocked("wsError", ev, token);
                        }
                    }
                });
                if (!terminated[0] && connectionToken == token) {
                    activeSocket = ws;
                    activeSocketClosed = socketClosed;
                }
            }
        } finally {
            if (oldSocket != null) {
                closeSocketWithCancelFallback(oldSocket, oldClosed, 1000, "Client reconnected");
            }
        }
        JSObject result = new JSObject();
        result.put("token", token);
        call.resolve(result);
    }

    @PluginMethod
    public void wsSend(PluginCall call) {
        String dataBase64 = call.getString("dataBase64");
        if (dataBase64 == null) {
            call.reject("Missing dataBase64", "INVALID_ARGUMENT");
            return;
        }
        byte[] bytes;
        try {
            bytes = Base64.decode(dataBase64, Base64.DEFAULT);
        } catch (IllegalArgumentException ex) {
            call.reject("Invalid dataBase64", "INVALID_ARGUMENT", ex);
            return;
        }
        WebSocket socket;
        synchronized (wsLock) {
            socket = activeSocket;
        }
        if (socket == null) {
            call.reject("WebSocket is not connected", "NOT_CONNECTED");
            return;
        }
        boolean sent = socket.send(ByteString.of(bytes));
        if (!sent) {
            call.reject("WebSocket send failed", "SEND_FAILED");
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void wsClose(PluginCall call) {
        closeSocketInternal(false);
        call.resolve();
    }

    private void closeSocketWithCancelFallback(
        @Nullable WebSocket socket,
        @Nullable AtomicBoolean closedFlag,
        int code,
        @NonNull String reason
    ) {
        if (socket == null) return;
        try {
            boolean queued = socket.close(code, reason);
            if (!queued) {
                if (closedFlag == null || !closedFlag.get()) {
                    socket.cancel();
                }
                return;
            }
            wsCloseScheduler.schedule(() -> {
                if (closedFlag == null || !closedFlag.get()) {
                    socket.cancel();
                }
            }, WS_CLOSE_CANCEL_DELAY_MS, TimeUnit.MILLISECONDS);
        } catch (Exception ignored) {
            socket.cancel();
        }
    }

    private void closeSocketInternal(boolean immediate) {
        WebSocket old;
        AtomicBoolean oldClosed;
        synchronized (wsLock) {
            connectionToken++;
            old = activeSocket;
            oldClosed = activeSocketClosed;
            activeSocket = null;
            activeSocketClosed = null;
        }
        if (old != null) {
            if (immediate) {
                try {
                    old.close(1000, "Client closed");
                } catch (Exception ignored) {
                    // Fall through to immediate cancel
                }
                old.cancel();
            } else {
                closeSocketWithCancelFallback(old, oldClosed, 1000, "Client closed");
            }
        }
    }

    private static int sanitizeWsCloseCode(int code) {
        // Matches OkHttp 4.x WebSocketProtocol.closeCodeExceptionMessage & RFC 6455 sendable codes.
        if (code < 1000 || code >= 5000) return 1000;
        if ((code >= 1004 && code <= 1006) || (code >= 1015 && code <= 2999)) return 1000;
        return code;
    }

    private void emitWsEventLocked(@NonNull String eventName, @NonNull JSObject payload, long token) {
        payload.put("token", token);
        try {
            wsEventExecutor.execute(() -> {
                synchronized (wsLock) {
                    if (connectionToken != token) return;
                }
                notifyListeners(eventName, payload);
            });
        } catch (RejectedExecutionException ignored) {
            // Plugin is shutting down (handleOnDestroy already shut down wsEventExecutor).
        }
    }

    @Override
    protected void handleOnDestroy() {
        cancelAllActiveHttpCalls();
        cancelAllActiveUploads();
        cancelAllActiveImageDownloads();
        closeSocketInternal(true);
        wsEventExecutor.shutdownNow();
        wsCloseScheduler.shutdownNow();
        super.handleOnDestroy();
    }
}
