package dev.cmwang.minptt;

import android.content.Intent;
import androidx.activity.result.ActivityResult;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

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

    @Override
    public void load() {
        super.load();
        webSocketManager.closeSocketInternal(false);
    }

    void startSaveImageDocumentPicker(@NonNull PluginCall call, @NonNull Intent intent) {
        startActivityForResult(call, intent, "handleSaveImageDocumentResult");
    }

    void emitPluginEvent(@NonNull String eventName, @NonNull JSObject payload) {
        notifyListeners(eventName, payload);
    }

    @PluginMethod
    public void httpGet(PluginCall call) {
        httpManager.httpGet(call);
    }

    @PluginMethod
    public void cancelHttpRequest(PluginCall call) {
        httpManager.cancelHttpRequest(call);
    }

    @PluginMethod
    public void fetchLinkPreview(PluginCall call) {
        httpManager.fetchLinkPreview(call);
    }

    @PluginMethod
    public void shortenUrl(PluginCall call) {
        mediaManager.shortenUrl(call);
    }

    @PluginMethod
    public void cancelUpload(PluginCall call) {
        mediaManager.cancelUpload(call);
    }

    @PluginMethod
    public void uploadImage(PluginCall call) {
        mediaManager.uploadImage(call);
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
        systemHelper.openBrowser(call);
    }

    @PluginMethod
    public void getAppLinkStatus(PluginCall call) {
        systemHelper.getAppLinkStatus(call);
    }

    @PluginMethod
    public void openAppLinkSettings(PluginCall call) {
        systemHelper.openAppLinkSettings(call);
    }

    @PluginMethod
    public void copyToClipboard(PluginCall call) {
        systemHelper.copyToClipboard(call);
    }

    @ActivityCallback
    private void handleSaveImageDocumentResult(@Nullable PluginCall call, @NonNull ActivityResult result) {
        mediaManager.handleSaveImageDocumentResult(call, result);
    }

    @PluginMethod
    public void saveImage(PluginCall call) {
        mediaManager.saveImage(call);
    }

    @PluginMethod
    public void share(PluginCall call) {
        systemHelper.share(call);
    }

    @PluginMethod
    public void getDeviceInfo(PluginCall call) {
        systemHelper.getDeviceInfo(call);
    }

    @PluginMethod
    public void setSystemBarBackground(PluginCall call) {
        systemHelper.setSystemBarBackground(call);
    }

    @PluginMethod
    public void wsConnect(PluginCall call) {
        webSocketManager.wsConnect(call);
    }

    @PluginMethod
    public void wsSend(PluginCall call) {
        webSocketManager.wsSend(call);
    }

    @PluginMethod
    public void wsClose(PluginCall call) {
        webSocketManager.wsClose(call);
    }

    @Override
    protected void handleOnDestroy() {
        httpManager.cancelAllActiveHttpCalls();
        mediaManager.cancelAllActiveUploads();
        mediaManager.cancelAllActiveImageDownloads();
        webSocketManager.destroy();
        super.handleOnDestroy();
    }
}
