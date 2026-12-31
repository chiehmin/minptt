package dev.cmwang.minptt;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import okhttp3.Call;
import okhttp3.HttpUrl;
import okhttp3.ResponseBody;

final class PttNativeUrlGuards {

    private PttNativeUrlGuards() {}

    static final int MAX_HTTP_BYTES = 8 * 1024 * 1024;
    static final int MAX_REDIRECTS = 5;
    static final int MAX_WS_MESSAGE_BYTES = 1024 * 1024;
    static final long WS_CLOSE_CANCEL_DELAY_MS = 1500L;
    static final String PTT_WS_ORIGIN = "https://term.ptt.cc";

    static final String ERR_REQUEST_CANCELLED = "REQUEST_CANCELLED";
    static final String ERR_REQUEST_TIMEOUT = "REQUEST_TIMEOUT";
    static final String ERR_INVALID_URL = "INVALID_URL";
    static final String ERR_NETWORK_ERROR = "NETWORK_ERROR";
    static final String ERR_RESPONSE_TOO_LARGE = "RESPONSE_TOO_LARGE";
    static final String ERR_TOO_MANY_REDIRECTS = "TOO_MANY_REDIRECTS";
    static final String ERR_FORBIDDEN_REDIRECT = "FORBIDDEN_REDIRECT";
    static final String ERR_INVALID_HEADER = "INVALID_HEADER";
    static final String ERR_INVALID_ARGUMENT = "INVALID_ARGUMENT";
    static final int LINK_PREVIEW_MAX_REDIRECTS = 4;
    static final int LINK_PREVIEW_DEFAULT_MAX_BYTES = 98304;
    static final int LINK_PREVIEW_MIN_MAX_BYTES = 8192;
    static final int LINK_PREVIEW_MAX_MAX_BYTES = 131072;
    static final int LINK_PREVIEW_DEFAULT_TIMEOUT_MS = 4500;
    static final int MAX_IMAGE_UPLOAD_BYTES = 10 * 1024 * 1024;
    static final int MAX_IMAGE_SAVE_BYTES = 20 * 1024 * 1024;
    static final int MAX_MEDIA_RESPONSE_BYTES = 64 * 1024;
    static final String FREEIMAGE_API_KEY = "6d207e02198a847aa98d0a2a901485a5";
    static final Map<String, String> ALLOWED_IMAGE_MIME_EXT;

    static {
        Map<String, String> m = new HashMap<>();
        m.put("image/jpeg", "jpg");
        m.put("image/png", "png");
        m.put("image/webp", "webp");
        m.put("image/gif", "gif");
        ALLOWED_IMAGE_MIME_EXT = Collections.unmodifiableMap(m);
    }

    static final class ResponseTooLargeException extends IOException {
        ResponseTooLargeException(String message) {
            super(message);
        }
    }

    static final class TooManyRedirectsException extends IOException {
        TooManyRedirectsException(String message) {
            super(message);
        }
    }

    static final class ForbiddenRedirectException extends IOException {
        ForbiddenRedirectException(String message) {
            super(message);
        }
    }

    static final class BlockedAddressException extends UnknownHostException {
        BlockedAddressException(String message) {
            super(message);
        }
    }

    static final class ExposedByteArrayOutputStream extends ByteArrayOutputStream {
        byte[] buffer() {
            return this.buf;
        }
    }

    static String classifyIoErrorCode(@Nullable Throwable e, @Nullable Call httpCall) {
        // Check specific limit/policy/timeout exceptions before `httpCall.isCanceled()`, because
        // `readBoundedBytesWithCap` and OkHttp's `callTimeout` both call `cancel()` before throwing.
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
        if (httpCall != null && httpCall.isCanceled()) {
            return ERR_REQUEST_CANCELLED;
        }
        return ERR_NETWORK_ERROR;
    }

    static boolean isRedirectStatus(int code) {
        return code == 301 || code == 302 || code == 303 || code == 307 || code == 308;
    }

    static boolean hasRawUserInfo(@NonNull String rawUrl) {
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

    static boolean isAllowedHttpUrl(@Nullable HttpUrl url) {
        return url != null
            && "https".equalsIgnoreCase(url.scheme())
            && "www.ptt.cc".equalsIgnoreCase(url.host())
            && url.port() == 443
            && url.username().isEmpty()
            && url.password().isEmpty();
    }

    static boolean isAllowedHttpUrl(@Nullable String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty() || hasRawUserInfo(rawUrl)) return false;
        return isAllowedHttpUrl(HttpUrl.parse(rawUrl));
    }

    static boolean isBlockedIPv4Bytes(byte[] raw, int offset) {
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

    static boolean isBlockedInetAddress(@Nullable InetAddress address) {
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

    static boolean isNumericIpv4Label(@NonNull String label) {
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
    static byte[] parseStrictIPv4Bytes(@NonNull String host) {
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

    static boolean isLegacyNumericIPv4Host(@NonNull String host) {
        if (host.isEmpty() || host.contains(":")) return false;
        String[] parts = host.split("\\.", -1);
        if (parts.length < 1 || parts.length > 4) return false;
        for (String part : parts) {
            if (!isNumericIpv4Label(part)) return false;
        }
        return true;
    }

    static boolean isStrictIPv6LiteralSyntax(@NonNull String host) {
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

    static boolean isAllowedLinkPreviewUrl(@Nullable HttpUrl url) {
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

    static boolean isHtmlContentType(@Nullable String contentType) {
        if (contentType == null || contentType.isEmpty()) return false;
        String lower = contentType.toLowerCase(Locale.ROOT);
        return lower.contains("text/html") || lower.contains("application/xhtml+xml");
    }

    static boolean isDirectImageContentType(@Nullable String contentType) {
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

    static boolean containsClosingHeadTag(byte[] data, int len, int recentBytes) {
        int window = Math.min(len, Math.max(4096, Math.max(0, recentBytes) + 16));
        if (window < 7) return false;
        String tail = new String(data, len - window, window, StandardCharsets.ISO_8859_1)
            .toLowerCase(Locale.ROOT);
        return tail.contains("</head>");
    }

    static String decodeTruncatedUtf8(byte[] data) {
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

    static byte[] readBoundedHtmlBytes(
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

    static boolean isAllowedWsUrl(@Nullable String rawUrl) {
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

    static String percentEncodeUnsafeUrlChars(@NonNull String input) {
        StringBuilder sb = new StringBuilder(input.length());
        for (int i = 0; i < input.length(); ) {
            int cp = input.codePointAt(i);
            i += Character.charCount(cp);
            boolean isSafeAscii =
                (cp >= 'A' && cp <= 'Z')
                    || (cp >= 'a' && cp <= 'z')
                    || (cp >= '0' && cp <= '9')
                    || (cp < 0x80 && "-._~:/?#[]@!$&'()*+,;=%".indexOf(cp) >= 0);
            if (isSafeAscii && cp != '[' && cp != ']') {
                sb.append((char) cp);
            } else {
                byte[] utf8 = new String(Character.toChars(cp)).getBytes(StandardCharsets.UTF_8);
                for (byte b : utf8) {
                    sb.append(String.format(Locale.ROOT, "%%%02X", b & 0xFF));
                }
            }
        }
        return sb.toString();
    }

    @Nullable
    static String sanitizeExternalUrl(@Nullable String rawUrl) {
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

    static byte[] readBoundedBytes(
        @NonNull Call httpCall,
        @Nullable ResponseBody body,
        int maxBytes,
        boolean truncateAtLimit
    ) throws IOException {
        return readBoundedBytesWithCap(httpCall, body, maxBytes, MAX_HTTP_BYTES, truncateAtLimit);
    }

    static byte[] readBoundedBytesWithCap(
        @NonNull Call httpCall,
        @Nullable ResponseBody body,
        int maxBytes,
        int hardCapBytes,
        boolean truncateAtLimit
    ) throws IOException {
        if (body == null) return new byte[0];
        int limit = Math.max(1024, Math.min(maxBytes, hardCapBytes));
        long contentLength = body.contentLength();
        if (!truncateAtLimit && contentLength > limit) {
            httpCall.cancel();
            throw new ResponseTooLargeException("Response exceeds size safety limit");
        }
        int initialCapacity = (contentLength > 0 && contentLength <= limit)
            ? (int) Math.min(contentLength, 1_048_576L)
            : Math.min(limit, 32 * 1024);
        InputStream in = body.byteStream();
        final int maxCapacity = limit;
        final class ExactByteArrayOutputStream extends ByteArrayOutputStream {
            ExactByteArrayOutputStream(int size) {
                super(size);
            }
            @Override
            public synchronized void write(byte[] b, int off, int len) {
                int minCapacity = count + len;
                if (minCapacity > buf.length) {
                    int doubled = buf.length > (maxCapacity / 2) ? maxCapacity : Math.max(buf.length * 2, 1024);
                    int nextCapacity = Math.min(maxCapacity, Math.max(minCapacity, doubled));
                    if (nextCapacity > buf.length) {
                        buf = java.util.Arrays.copyOf(buf, nextCapacity);
                    }
                }
                super.write(b, off, len);
            }
            byte[] toExactByteArray() {
                return (count == buf.length) ? buf : toByteArray();
            }
        }
        ExactByteArrayOutputStream out = new ExactByteArrayOutputStream(initialCapacity);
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
            return out.toExactByteArray();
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

    static boolean isValidReturnedHttpsUrl(@Nullable String raw, @NonNull String... allowedHosts) {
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

    static String sanitizeUploadFilename(@Nullable String raw, @NonNull String ext) {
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

    /**
    /**
     * `android.util.Base64.decode` silently skips invalid characters (unlike iOS `Data(base64Encoded:)`).
     * Validate standard RFC 4648 alphabet and trailing padding in O(n) with zero regex allocation.
     */
    static boolean isValidStandardBase64(String s) {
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

    @Nullable
    static String[] resolveSavableImageMime(@Nullable String contentType) {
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

    static boolean isEmptyOrOctetStream(@Nullable String contentType) {
        if (contentType == null || contentType.trim().isEmpty()) return true;
        int semi = contentType.indexOf(';');
        String mime = (semi >= 0 ? contentType.substring(0, semi) : contentType)
            .trim()
            .toLowerCase(Locale.ROOT);
        return mime.isEmpty() || "application/octet-stream".equals(mime);
    }

    @Nullable
    static String[] sniffImageMime(@NonNull byte[] bytes) {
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
    static String resolveDownloadFilename(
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
}
