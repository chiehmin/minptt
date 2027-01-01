package dev.cmwang.minptt;

import static dev.cmwang.minptt.PttNativeHttpManager.WS_CLIENT;
import static dev.cmwang.minptt.PttNativeUrlGuards.*;

import android.util.Base64;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;

final class PttNativeWebSocketManager {

    private final PttNativePlugin plugin;

    PttNativeWebSocketManager(@NonNull PttNativePlugin plugin) {
        this.plugin = plugin;
    }

    private final Object wsLock = new Object();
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
                .url(PttNativeDebugLoopback.rewriteWsUrl(url))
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

    public void wsSend(PluginCall call) {
        String dataBase64 = call.getString("dataBase64");
        if (dataBase64 == null) {
            call.reject("Missing dataBase64", "INVALID_ARGUMENT");
            return;
        }
        if (!dataBase64.isEmpty() && !PttNativeUrlGuards.isValidStandardBase64(dataBase64)) {
            call.reject("Invalid dataBase64", "INVALID_ARGUMENT");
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

    void closeSocketInternal(boolean immediate) {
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
                try {
                    synchronized (wsLock) {
                        if (connectionToken != token) return;
                    }
                    plugin.emitPluginEvent(eventName, payload);
                } catch (RuntimeException ex) {
                    android.util.Log.w("PttNativeWS", "Failed emitting WS event " + eventName, ex);
                }
            });
        } catch (RejectedExecutionException ignored) {
            // Plugin is shutting down (handleOnDestroy already shut down wsEventExecutor).
        }
    }

    void destroy() {
        closeSocketInternal(true);
        wsEventExecutor.shutdownNow();
        wsCloseScheduler.shutdownNow();
    }
}
