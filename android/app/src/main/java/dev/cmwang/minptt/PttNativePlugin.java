package dev.cmwang.minptt;

import android.content.Intent;
import android.content.res.Configuration;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.PluginResult;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Zero-server native plugin for MinPtt on Android:
 * - Direct CORS-free HTTPS to https://www.ptt.cc (with optional maxBytes cap for low-data thumbnails)
 * - Direct WebSocket to wss://ws.ptt.cc/bbs (with Origin: https://term.ptt.cc)
 * - Hardware-backed AndroidKeyStore AES-256-GCM credential vault
 * - Chrome Custom Tabs in-app browser & native Android share sheet
 */
@CapacitorPlugin(name = "PttNative")
public class PttNativePlugin extends Plugin {

    private final PttNativeHttpManager httpManager = new PttNativeHttpManager();
    private final PttNativeMediaManager mediaManager = new PttNativeMediaManager(this);
    private final PttNativeCredentialVault credentialVault = new PttNativeCredentialVault(this);
    private final PttNativeWebSocketManager webSocketManager = new PttNativeWebSocketManager(this);
    private final PttNativeSystemHelper systemHelper = new PttNativeSystemHelper(this);
    private final PttNativeBillingManager billingManager = new PttNativeBillingManager(this);
    private final Object listenerLock = new Object();
    private final Map<String, List<PluginCall>> safeListeners = new HashMap<>();
    private volatile long bridgeThreadId = -1L;
    @Nullable
    private ActivityResultLauncher<Intent> saveImageDocumentLauncher;

    /**
     * Routes `resolve`/`reject` back onto Capacitor's single-threaded `CapacitorPlugins` handler
     * so `Bridge.releaseCall` does not mutate Capacitor's unsynchronized `savedCalls` HashMap
     * concurrently from OkHttp, Play Billing, timeout, or UI threads.
     */
    private final class BridgeThreadPluginCall extends PluginCall {
        @NonNull
        final PluginCall delegate;

        BridgeThreadPluginCall(@NonNull PluginCall delegate) {
            super(
                null,
                delegate.getPluginId(),
                delegate.getCallbackId(),
                delegate.getMethodName(),
                delegate.getData()
            );
            this.delegate = delegate;
        }

        private void runOnBridgeThread(@NonNull Runnable task) {
            long targetId = bridgeThreadId;
            if (targetId != -1L && Thread.currentThread().getId() == targetId) {
                task.run();
                return;
            }
            Bridge currentBridge = bridge;
            if (currentBridge != null) {
                currentBridge.execute(task);
            } else {
                task.run();
            }
        }

        @Override
        public void successCallback(PluginResult successResult) {
            runOnBridgeThread(() -> delegate.successCallback(successResult));
        }

        @Override
        public void resolve(JSObject data) {
            runOnBridgeThread(() -> delegate.resolve(data));
        }

        @Override
        public void resolve() {
            runOnBridgeThread(delegate::resolve);
        }

        @Override
        public void errorCallback(String msg) {
            runOnBridgeThread(() -> delegate.errorCallback(msg));
        }

        @Override
        public void reject(String msg, String code, Exception ex, JSObject data) {
            runOnBridgeThread(() -> delegate.reject(msg, code, ex, data));
        }

        @Override
        public void setKeepAlive(Boolean keepAlive) {
            delegate.setKeepAlive(keepAlive);
        }

        @Override
        public boolean isKeptAlive() {
            return delegate.isKeptAlive();
        }

        @Override
        public void save() {
            delegate.save();
        }

        @Override
        public void release(Bridge bridge) {
            runOnBridgeThread(() -> delegate.release(bridge));
        }
    }

    @NonNull
    private PluginCall wrapCall(@NonNull PluginCall call) {
        if (bridgeThreadId == -1L && "CapacitorPlugins".equals(Thread.currentThread().getName())) {
            bridgeThreadId = Thread.currentThread().getId();
        }
        if (call instanceof BridgeThreadPluginCall) return call;
        return new BridgeThreadPluginCall(call);
    }

    @Override
    public void load() {
        super.load();
        if (bridge != null) {
            saveImageDocumentLauncher = bridge.registerForActivityResult(
                new ActivityResultContracts.StartActivityForResult(),
                mediaManager::handleSaveImageDocumentResult
            );
        }
        webSocketManager.closeSocketInternal(false);
        billingManager.onLoad();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        billingManager.onResume();
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration newConfig) {
        super.handleOnConfigurationChanged(newConfig);
        // Re-apply theme decorView background after Capacitor SystemBars resets it to windowBackground.
        systemHelper.reapplySystemBarBackground();
    }

    @Override
    @PluginMethod(returnType = PluginMethod.RETURN_NONE)
    public void addListener(PluginCall call) {
        String eventName = call.getString("eventName");
        if (eventName == null || eventName.isEmpty()) return;
        call.setKeepAlive(true);
        synchronized (listenerLock) {
            List<PluginCall> listeners = safeListeners.get(eventName);
            if (listeners == null) {
                listeners = new ArrayList<>();
                safeListeners.put(eventName, listeners);
            }
            listeners.add(call);
        }
    }

    @Override
    @PluginMethod(returnType = PluginMethod.RETURN_NONE)
    public void removeListener(PluginCall call) {
        String eventName = call.getString("eventName");
        String callbackId = call.getString("callbackId");
        PluginCall savedCall = bridge != null ? bridge.getSavedCall(callbackId) : null;
        if (savedCall != null) {
            synchronized (listenerLock) {
                List<PluginCall> listeners = eventName != null ? safeListeners.get(eventName) : null;
                if (listeners != null) {
                    listeners.remove(savedCall);
                }
            }
            bridge.releaseCall(savedCall);
        }
    }

    @Override
    @PluginMethod(returnType = PluginMethod.RETURN_PROMISE)
    public void removeAllListeners(PluginCall call) {
        List<PluginCall> removed = new ArrayList<>();
        synchronized (listenerLock) {
            for (List<PluginCall> listeners : safeListeners.values()) {
                if (listeners != null) {
                    removed.addAll(listeners);
                }
            }
            safeListeners.clear();
        }
        if (bridge != null) {
            for (PluginCall saved : removed) {
                if (saved != null) {
                    bridge.releaseCall(saved);
                }
            }
        }
        webSocketManager.closeSocketInternal(false);
        call.resolve();
    }

    @Override
    public void removeAllListeners() {
        synchronized (listenerLock) {
            safeListeners.clear();
        }
        // Close orphaned BBS WebSocket and detach pending billing call on WebView reload (Bridge.reset()).
        webSocketManager.closeSocketInternal(false);
        billingManager.detachPendingCallOnReset();
    }

    @Override
    public boolean hasListeners(String eventName) {
        synchronized (listenerLock) {
            List<PluginCall> listeners = safeListeners.get(eventName);
            return listeners != null && !listeners.isEmpty();
        }
    }

    @Override
    protected void notifyListeners(String eventName, JSObject data, boolean retainUntilConsumed) {
        List<PluginCall> snapshot;
        synchronized (listenerLock) {
            List<PluginCall> listeners = safeListeners.get(eventName);
            if (listeners == null || listeners.isEmpty()) {
                snapshot = Collections.emptyList();
                if (retainUntilConsumed) {
                    super.notifyListeners(eventName, data, true);
                }
            } else {
                snapshot = new ArrayList<>(listeners);
            }
        }
        for (PluginCall call : snapshot) {
            if (call != null) {
                call.resolve(data);
            }
        }
    }

    boolean launchSaveImageDocumentPicker(@NonNull Intent intent) {
        ActivityResultLauncher<Intent> launcher = saveImageDocumentLauncher;
        if (launcher == null) return false;
        launcher.launch(intent);
        return true;
    }

    void emitPluginEvent(@NonNull String eventName, @NonNull JSObject payload) {
        notifyListeners(eventName, payload);
    }

    @PluginMethod
    public void httpGet(PluginCall call) {
        httpManager.httpGet(wrapCall(call));
    }

    @PluginMethod
    public void cancelHttpRequest(PluginCall call) {
        httpManager.cancelHttpRequest(wrapCall(call));
    }

    @PluginMethod
    public void fetchLinkPreview(PluginCall call) {
        httpManager.fetchLinkPreview(wrapCall(call));
    }

    @PluginMethod
    public void shortenUrl(PluginCall call) {
        mediaManager.shortenUrl(wrapCall(call));
    }

    @PluginMethod
    public void cancelUpload(PluginCall call) {
        mediaManager.cancelUpload(wrapCall(call));
    }

    @PluginMethod
    public void uploadImage(PluginCall call) {
        mediaManager.uploadImage(wrapCall(call));
    }

    @PluginMethod
    public void saveCredentials(PluginCall call) {
        credentialVault.saveCredentials(call);
    }

    @PluginMethod
    public void loadCredentials(PluginCall call) {
        credentialVault.loadCredentials(call);
    }

    @PluginMethod
    public void clearCredentials(PluginCall call) {
        credentialVault.clearCredentials(call);
    }

    @PluginMethod
    public void listSavedAccounts(PluginCall call) {
        credentialVault.listSavedAccounts(call);
    }

    @PluginMethod
    public void openBrowser(PluginCall call) {
        systemHelper.openBrowser(wrapCall(call));
    }

    @PluginMethod
    public void getAppLinkStatus(PluginCall call) {
        systemHelper.getAppLinkStatus(wrapCall(call));
    }

    @PluginMethod
    public void openAppLinkSettings(PluginCall call) {
        systemHelper.openAppLinkSettings(wrapCall(call));
    }

    @PluginMethod
    public void copyToClipboard(PluginCall call) {
        systemHelper.copyToClipboard(wrapCall(call));
    }

    @PluginMethod
    public void saveImage(PluginCall call) {
        mediaManager.saveImage(wrapCall(call));
    }

    @PluginMethod
    public void share(PluginCall call) {
        systemHelper.share(wrapCall(call));
    }

    @PluginMethod
    public void getDeviceInfo(PluginCall call) {
        systemHelper.getDeviceInfo(wrapCall(call));
    }

    @PluginMethod
    public void getTipProducts(PluginCall call) {
        billingManager.getTipProducts(wrapCall(call));
    }

    @PluginMethod
    public void purchaseTip(PluginCall call) {
        billingManager.purchaseTip(wrapCall(call));
    }

    @PluginMethod
    public void setSystemBarBackground(PluginCall call) {
        systemHelper.setSystemBarBackground(wrapCall(call));
    }

    @PluginMethod
    public void wsConnect(PluginCall call) {
        webSocketManager.wsConnect(wrapCall(call));
    }

    @PluginMethod
    public void wsSend(PluginCall call) {
        webSocketManager.wsSend(wrapCall(call));
    }

    @PluginMethod
    public void wsClose(PluginCall call) {
        webSocketManager.wsClose(wrapCall(call));
    }

    @Override
    protected void handleOnDestroy() {
        httpManager.cancelAllActiveHttpCalls();
        mediaManager.cancelAllActiveUploads();
        mediaManager.cancelAllActiveImageDownloads();
        webSocketManager.destroy();
        billingManager.destroy();
        super.handleOnDestroy();
    }
}
