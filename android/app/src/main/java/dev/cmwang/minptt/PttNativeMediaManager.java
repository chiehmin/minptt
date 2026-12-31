package dev.cmwang.minptt;

import static dev.cmwang.minptt.PttNativeHttpManager.*;
import static dev.cmwang.minptt.PttNativeUrlGuards.*;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.MultipartBody;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;
import org.json.JSONException;
import org.json.JSONObject;

final class PttNativeMediaManager {

    private final PttNativePlugin plugin;

    PttNativeMediaManager(@NonNull PttNativePlugin plugin) {
        this.plugin = plugin;
    }

    private static final class UploadHandle {
        boolean cancelled = false;
        @Nullable
        Call activeCall = null;
    }

    private static final class UploadFailureDiag {
        final String provider;
        final String reason;
        @Nullable
        final Integer httpStatus;

        UploadFailureDiag(@NonNull String provider, @NonNull String reason, @Nullable Integer httpStatus) {
            this.provider = provider;
            this.reason = reason;
            this.httpStatus = httpStatus;
        }
    }

    private interface UploadFallback {
        void run(@NonNull UploadFailureDiag primaryDiag);
    }

    private static String classifyUploadException(@NonNull Exception ex, @Nullable Call httpCall) {
        if (ex instanceof JSONException) {
            return "invalid_response";
        }
        String code = classifyIoErrorCode(ex, httpCall);
        if (ERR_RESPONSE_TOO_LARGE.equals(code)) {
            return "response_too_large";
        }
        if (ERR_REQUEST_TIMEOUT.equals(code)) {
            return "timeout";
        }
        return "network_error";
    }

    private static JSObject buildUploadFailureData(
        @NonNull UploadFailureDiag primary,
        @NonNull UploadFailureDiag fallback
    ) {
        JSObject data = new JSObject();
        data.put("primaryProvider", primary.provider);
        data.put("primaryReason", primary.reason);
        if (primary.httpStatus != null) {
            data.put("primaryStatus", primary.httpStatus.intValue());
        }
        data.put("fallbackProvider", fallback.provider);
        data.put("fallbackReason", fallback.reason);
        if (fallback.httpStatus != null) {
            data.put("fallbackStatus", fallback.httpStatus.intValue());
        }
        return data;
    }

    private static void rejectUploadFailed(
        @NonNull PluginCall call,
        @Nullable Exception ex,
        @NonNull UploadFailureDiag primary,
        @NonNull UploadFailureDiag fallback
    ) {
        call.reject("圖片上傳失敗，請稍後再試", "UPLOAD_FAILED", ex, buildUploadFailureData(primary, fallback));
    }

    private static final int MAX_PENDING_CANCELLED_UPLOADS = 64;
    private final Object uploadLock = new Object();
    private final Object saveImageLock = new Object();
    private final Set<Call> activeImageDownloads = Collections.newSetFromMap(new ConcurrentHashMap<>());
    @Nullable
    private File pendingSaveImageFile = null;
    @Nullable
    private String pendingSaveImageName = null;
    @Nullable
    private PluginCall pendingSaveImageCall = null;
    private final Map<String, UploadHandle> activeUploads = new HashMap<>();
    private final Set<String> pendingCancelledUploads = new LinkedHashSet<>();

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

    void cancelAllActiveUploads() {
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
            int maxCleanBase64Len = ((MAX_IMAGE_UPLOAD_BYTES * 4) / 3) + 64;
            // Reject grossly oversized payloads before allocating a whitespace-stripped copy
            // (still allows CRLF line wrapping every 64 chars).
            if (rawBase64.length() > maxCleanBase64Len + (MAX_IMAGE_UPLOAD_BYTES / 24)) {
                call.reject("圖片超過 10 MB 上限", "IMAGE_TOO_LARGE");
                return;
            }
            boolean hasWhitespace = false;
            for (int i = 0; i < rawBase64.length(); i++) {
                if (Character.isWhitespace(rawBase64.charAt(i))) {
                    hasWhitespace = true;
                    break;
                }
            }
            String cleanedBase64;
            if (hasWhitespace) {
                StringBuilder sb = new StringBuilder(Math.min(rawBase64.length(), maxCleanBase64Len));
                for (int i = 0; i < rawBase64.length(); i++) {
                    char ch = rawBase64.charAt(i);
                    if (!Character.isWhitespace(ch)) {
                        sb.append(ch);
                    }
                }
                cleanedBase64 = sb.toString();
            } else {
                cleanedBase64 = rawBase64;
            }
            if (cleanedBase64.isEmpty()) {
                call.reject("Empty image data", "INVALID_IMAGE_DATA");
                return;
            }
            if (cleanedBase64.length() > maxCleanBase64Len) {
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

            UploadFallback tryCatbox = primaryDiag -> {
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
                            rejectUploadFailed(
                                call,
                                e,
                                primaryDiag,
                                new UploadFailureDiag("catbox.moe", classifyUploadException(e, httpCall), null)
                            );
                        }
                    }

                    @Override
                    public void onResponse(@NonNull Call httpCall, @NonNull Response response) {
                        int httpStatus = 0;
                        try (Response res = response) {
                            httpStatus = res.code();
                            if (isUploadCancelled(handle)) {
                                finishUpload(requestId, handle);
                                call.reject("已取消圖片上傳", "UPLOAD_CANCELLED");
                                return;
                            }
                            if (!res.isSuccessful()) {
                                finishUpload(requestId, handle);
                                rejectUploadFailed(
                                    call,
                                    null,
                                    primaryDiag,
                                    new UploadFailureDiag("catbox.moe", "http_" + httpStatus, httpStatus)
                                );
                                return;
                            }
                            byte[] raw = readBoundedBytes(httpCall, res.body(), MAX_MEDIA_RESPONSE_BYTES, false);
                            String text = new String(raw, StandardCharsets.UTF_8).trim();
                            if (text.isEmpty()) {
                                finishUpload(requestId, handle);
                                rejectUploadFailed(
                                    call,
                                    null,
                                    primaryDiag,
                                    new UploadFailureDiag("catbox.moe", "invalid_response", httpStatus)
                                );
                                return;
                            }
                            if (!isValidReturnedHttpsUrl(text, "catbox.moe")) {
                                finishUpload(requestId, handle);
                                rejectUploadFailed(
                                    call,
                                    null,
                                    primaryDiag,
                                    new UploadFailureDiag("catbox.moe", "invalid_url", httpStatus)
                                );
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
                                rejectUploadFailed(
                                    call,
                                    ex,
                                    primaryDiag,
                                    new UploadFailureDiag(
                                        "catbox.moe",
                                        classifyUploadException(ex, httpCall),
                                        httpStatus > 0 ? httpStatus : null
                                    )
                                );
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
                    tryCatbox.run(new UploadFailureDiag("freeimage.host", classifyUploadException(e, httpCall), null));
                }

                @Override
                public void onResponse(@NonNull Call httpCall, @NonNull Response response) {
                    UploadFailureDiag primaryDiag;
                    try (Response res = response) {
                        if (isUploadCancelled(handle)) {
                            finishUpload(requestId, handle);
                            call.reject("已取消圖片上傳", "UPLOAD_CANCELLED");
                            return;
                        }
                        int httpStatus = res.code();
                        if (!res.isSuccessful()) {
                            primaryDiag = new UploadFailureDiag("freeimage.host", "http_" + httpStatus, httpStatus);
                        } else {
                            try {
                                byte[] raw = readBoundedBytes(httpCall, res.body(), MAX_MEDIA_RESPONSE_BYTES, false);
                                JSONObject json = new JSONObject(new String(raw, StandardCharsets.UTF_8));
                                int statusCode = json.optInt("status_code", 0);
                                if (statusCode != 200) {
                                    String reason = statusCode > 0 ? "api_" + statusCode : "invalid_response";
                                    primaryDiag = new UploadFailureDiag("freeimage.host", reason, httpStatus);
                                } else {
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
                                    primaryDiag = new UploadFailureDiag("freeimage.host", "invalid_url", httpStatus);
                                }
                            } catch (Exception ex) {
                                // Fall through to catbox.moe unless cancelled
                                primaryDiag = new UploadFailureDiag(
                                    "freeimage.host",
                                    classifyUploadException(ex, httpCall),
                                    httpStatus
                                );
                            }
                        }
                    }
                    if (isUploadCancelled(handle)) {
                        finishUpload(requestId, handle);
                        call.reject("已取消圖片上傳", "UPLOAD_CANCELLED");
                        return;
                    }
                    tryCatbox.run(primaryDiag);
                }
            });
        } finally {
            if (!startedAsync) {
                finishUpload(requestId, handle);
            }
        }
    }

    @Nullable
    private PluginCall clearPendingSaveImage(@Nullable PluginCall expectedCall) {
        File stale = null;
        PluginCall removedCall = null;
        synchronized (saveImageLock) {
            if (expectedCall != null && pendingSaveImageCall != expectedCall) {
                return null;
            }
            stale = pendingSaveImageFile;
            removedCall = pendingSaveImageCall;
            pendingSaveImageFile = null;
            pendingSaveImageName = null;
            pendingSaveImageCall = null;
        }
        if (stale != null && stale.exists()) {
            //noinspection ResultOfMethodCallIgnored
            stale.delete();
        }
        return removedCall;
    }

    void cancelAllActiveImageDownloads() {
        for (Call active : activeImageDownloads) {
            active.cancel();
        }
        activeImageDownloads.clear();
        PluginCall pending = clearPendingSaveImage(null);
        if (pending != null) {
            pending.reject("Image save cancelled", ERR_REQUEST_CANCELLED);
        }
    }

    private boolean saveImageToGallery(
        @NonNull PluginCall call,
        @NonNull File sourceFile,
        @NonNull String mimeType,
        @NonNull String filename
    ) {
        Context ctx = plugin.getContext();
        if (ctx == null) {
            call.reject("No active context", "SAVE_FAILED");
            return false;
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
                    return false;
                }
                try (
                    InputStream in = new FileInputStream(sourceFile);
                    OutputStream out = resolver.openOutputStream(itemUri)
                ) {
                    if (out == null) {
                        throw new IOException("Unable to open MediaStore output stream");
                    }
                    byte[] buf = new byte[8192];
                    int read;
                    while ((read = in.read(buf)) != -1) {
                        out.write(buf, 0, read);
                    }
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
            return false;
        }

        // Android 7-9 (API 24-28): zero-permission system document saver via ACTION_CREATE_DOCUMENT
        Activity activity = plugin.getActivity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            call.reject("No active activity", "SAVE_FAILED");
            return false;
        }
        synchronized (saveImageLock) {
            if (pendingSaveImageFile != null || pendingSaveImageCall != null) {
                call.reject("Another save dialog is already open", "PRESENTATION_BUSY");
                return false;
            }
            pendingSaveImageFile = sourceFile;
            pendingSaveImageName = filename;
            pendingSaveImageCall = call;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mimeType);
        intent.putExtra(Intent.EXTRA_TITLE, filename);
        activity.runOnUiThread(() -> {
            if (activity.isFinishing() || activity.isDestroyed()) {
                PluginCall pending = clearPendingSaveImage(call);
                if (pending != null) {
                    pending.reject("No active activity", "SAVE_FAILED");
                }
                return;
            }
            try {
                if (!plugin.launchSaveImageDocumentPicker(intent)) {
                    PluginCall pending = clearPendingSaveImage(call);
                    if (pending != null) {
                        pending.reject("Unable to open save dialog", "SAVE_FAILED");
                    }
                }
            } catch (Exception ex) {
                PluginCall pending = clearPendingSaveImage(call);
                if (pending != null) {
                    pending.reject("Unable to open save dialog", "SAVE_FAILED", ex);
                }
            }
        });
        return true;
    }

    void handleSaveImageDocumentResult(@NonNull ActivityResult result) {
        File tempFile;
        String filename;
        PluginCall call;
        synchronized (saveImageLock) {
            tempFile = pendingSaveImageFile;
            filename = pendingSaveImageName != null ? pendingSaveImageName : "minptt-image";
            call = pendingSaveImageCall;
            pendingSaveImageFile = null;
            pendingSaveImageName = null;
            pendingSaveImageCall = null;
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
        Context ctx = plugin.getContext();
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
                    ResponseBody body = resp.body();
                    if (body == null) {
                        call.reject("Empty image response", "INVALID_IMAGE_DATA");
                        return;
                    }
                    long declaredLength = body.contentLength();
                    if (declaredLength > MAX_IMAGE_SAVE_BYTES) {
                        callRef.cancel();
                        throw new ResponseTooLargeException("Response exceeds size safety limit");
                    }
                    Context ctx = plugin.getContext();
                    if (ctx == null) {
                        call.reject("No active context", "SAVE_FAILED");
                        return;
                    }
                    // Stream directly to a cache file and sniff the first 12 bytes early so large
                    // or chunked images never allocate ~20-52 MiB on the ART heap.
                    File tempFile = new File(ctx.getCacheDir(), "minptt-save-" + UUID.randomUUID() + ".tmp");
                    boolean handedOffToPicker = false;
                    try {
                        byte[] header = new byte[16];
                        int headerLen = 0;
                        int totalBytes = 0;
                        String[] sniffed = null;
                        boolean cancelledEarly = false;
                        InputStream in = body.byteStream();
                        try (FileOutputStream fos = new FileOutputStream(tempFile)) {
                            byte[] buf = new byte[8192];
                            int read;
                            while ((read = in.read(buf)) != -1) {
                                if (totalBytes + read > MAX_IMAGE_SAVE_BYTES) {
                                    cancelledEarly = true;
                                    callRef.cancel();
                                    throw new ResponseTooLargeException("Response exceeds size safety limit");
                                }
                                if (headerLen < header.length) {
                                    int copy = Math.min(read, header.length - headerLen);
                                    System.arraycopy(buf, 0, header, headerLen, copy);
                                    headerLen += copy;
                                    if (sniffed == null && headerLen >= 12) {
                                        sniffed = sniffImageMime(java.util.Arrays.copyOf(header, headerLen));
                                        if (sniffed == null) {
                                            cancelledEarly = true;
                                            callRef.cancel();
                                            break;
                                        }
                                    }
                                }
                                fos.write(buf, 0, read);
                                totalBytes += read;
                            }
                            if (!cancelledEarly) {
                                fos.flush();
                            }
                        } finally {
                            try {
                                in.close();
                            } catch (IOException closeEx) {
                                if (!cancelledEarly) {
                                    throw closeEx;
                                }
                            }
                        }
                        if (totalBytes == 0 && !cancelledEarly) {
                            call.reject("Empty image response", "INVALID_IMAGE_DATA");
                            return;
                        }
                        if (sniffed == null && !cancelledEarly) {
                            sniffed = sniffImageMime(java.util.Arrays.copyOf(header, headerLen));
                        }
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
                        handedOffToPicker = saveImageToGallery(call, tempFile, resolved[0], filename);
                    } finally {
                        if (!handedOffToPicker && tempFile.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            tempFile.delete();
                        }
                    }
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
                } catch (Exception ex) {
                    call.reject("Image download failed", "SAVE_FAILED", ex);
                } finally {
                    activeImageDownloads.remove(callRef);
                }
            }
        });
    }
}
