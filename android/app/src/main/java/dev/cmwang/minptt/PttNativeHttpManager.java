package dev.cmwang.minptt;

import static dev.cmwang.minptt.PttNativeUrlGuards.*;

import androidx.annotation.NonNull;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.IOException;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.CookieJar;
import okhttp3.Dispatcher;
import okhttp3.Dns;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;
import org.json.JSONException;

final class PttNativeHttpManager {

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
                    boolean allowedPttRedirect = isAllowedHttpUrl(nextUrl);
                    boolean allowedLoopbackRedirect = PttNativeDebugLoopback.isAllowedRedirectUrl(nextUrl);
                    if (nextUrl == null || (!allowedPttRedirect && !allowedLoopbackRedirect) || hasRawUserInfo(location)) {
                        response.close();
                        throw new ForbiddenRedirectException("Redirect to disallowed host blocked");
                    }
                    HttpUrl redirectTarget = allowedPttRedirect
                        ? PttNativeDebugLoopback.rewriteHttpUrl(nextUrl)
                        : nextUrl;
                    response.close();
                    currentReq = currentReq.newBuilder().url(redirectTarget).build();
                    response = chain.proceed(currentReq);
                }
                return response;
            })
            .connectTimeout(12, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .callTimeout(15, TimeUnit.SECONDS)
            .build();
    }

    static final OkHttpClient HTTP_CLIENT = createHttpClient();

    static final Dns SAFE_PREVIEW_DNS = hostname -> {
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

    static final OkHttpClient LINK_PREVIEW_CLIENT = new OkHttpClient.Builder()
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

    static final OkHttpClient IMAGE_DOWNLOAD_CLIENT = LINK_PREVIEW_CLIENT.newBuilder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .callTimeout(30, TimeUnit.SECONDS)
        .build();

    static final OkHttpClient WS_CLIENT = new OkHttpClient.Builder()
        .cookieJar(CookieJar.NO_COOKIES)
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .build();

    static final OkHttpClient MEDIA_SHORTEN_CLIENT = new OkHttpClient.Builder()
        .cookieJar(CookieJar.NO_COOKIES)
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(6, TimeUnit.SECONDS)
        .callTimeout(7, TimeUnit.SECONDS)
        .build();

    static final OkHttpClient MEDIA_UPLOAD_CLIENT = new OkHttpClient.Builder()
        .cookieJar(CookieJar.NO_COOKIES)
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS)
        .writeTimeout(20, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .callTimeout(22, TimeUnit.SECONDS)
        .build();

    private final ConcurrentHashMap<String, Call> activeHttpCalls = new ConcurrentHashMap<>();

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

        HttpUrl parsedUrl = HttpUrl.parse(url);
        if (parsedUrl == null) {
            call.reject("Only https://www.ptt.cc URLs are permitted", ERR_INVALID_URL);
            return;
        }
        Request.Builder reqBuilder = new Request.Builder()
            .url(PttNativeDebugLoopback.rewriteHttpUrl(parsedUrl))
            .get();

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
                    out.put("url", PttNativeDebugLoopback.restoreLogicalUrl(res.request().url()));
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

    void cancelAllActiveHttpCalls() {
        for (Map.Entry<String, Call> entry : activeHttpCalls.entrySet()) {
            if (activeHttpCalls.remove(entry.getKey(), entry.getValue())) {
                entry.getValue().cancel();
            }
        }
    }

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
}
