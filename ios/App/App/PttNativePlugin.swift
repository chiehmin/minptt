import Foundation
import UIKit
import Security
import SafariServices
import Photos
import StoreKit
import Capacitor

/// Zero-server native plugin for MinPtt on iOS / iPadOS:
/// - Direct CORS-free HTTPS to https://www.ptt.cc (with optional maxBytes cap for low-data thumbnails)
/// - Direct WebSocket to wss://ws.ptt.cc/bbs (with Origin: https://term.ptt.cc)
/// - Apple Keychain encrypted credential vault (never stored in WebView localStorage)
/// - Native SFSafariViewController in-app browser & UIActivityViewController share sheet
@objc(PttNativePlugin)
public class PttNativePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PttNativePlugin"
    public let jsName = "PttNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "httpGet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelHttpRequest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fetchLinkPreview", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shortenUrl", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "uploadImage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelUpload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveCredentials", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "loadCredentials", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearCredentials", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listSavedAccounts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openBrowser", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "copyToClipboard", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveImage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getDeviceInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getTipProducts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purchaseTip", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "wsConnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "wsSend", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "wsClose", returnType: CAPPluginReturnPromise)
    ]

    static let sharedKeychainService = "dev.cmwang.minptt.ptt"
    static let sharedKeychainAccount = "default"
    static let sharedKeychainInstallSentinelKey = "dev.cmwang.minptt.keychain_initialized_v1"
    static let sharedKeychainPendingCleanupKey = "dev.cmwang.minptt.keychain_pending_cleanup_v1"
    static let sharedVaultLock = NSLock()

    let keychainService = PttNativePlugin.sharedKeychainService
    let keychainAccount = PttNativePlugin.sharedKeychainAccount
    let keychainInstallSentinelKey = PttNativePlugin.sharedKeychainInstallSentinelKey
    let keychainPendingCleanupKey = PttNativePlugin.sharedKeychainPendingCleanupKey
    let maxSavedAccounts = 20
    let vaultLock = PttNativePlugin.sharedVaultLock
    var vaultInitialized = false

    let httpLock = NSLock()
    var activeHttpTasks: [String: URLSessionDataTask] = [:]

    let billingLock = NSLock()
    var billingTransactionTask: Task<Void, Never>?
    var billingPurchaseInFlight = false
    var cachedTipProducts: [String: Product] = [:]
    var finishingTipTransactionTasks: [UInt64: Task<Void, Never>] = [:]

    static let pttWsOrigin = "https://term.ptt.cc"
    static let maxHttpRedirects = 5
    static let maxHttpBytes = 8 * 1024 * 1024
    static let maxWsMessageBytes = 1024 * 1024
    static let wsConnectTimeoutSeconds: TimeInterval = 12
    static let wsPongTimeoutSeconds: TimeInterval = 10

    final class UploadHandle {
        var cancelled = false
        var task: URLSessionDataTask?
    }

    static let maxPendingCancelledUploads = 64
    let uploadLock = NSLock()
    var activeUploads: [String: UploadHandle] = [:]
    var pendingCancelledUploadIds: [String] = []

    struct VaultAccount {
        let username: String
        let password: String
        let updatedAt: Int64
    }

    struct CredentialVault {
        var activeUsername: String?
        var accounts: [VaultAccount]
    }

    enum VaultReadResult {
        case empty
        case loaded(CredentialVault)
        case corrupted
        case error(OSStatus)
    }

    let httpSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        cfg.urlCache = nil
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.timeoutIntervalForRequest = 30
        cfg.timeoutIntervalForResource = 65
        return URLSession(configuration: cfg, delegate: BoundedHttpDelegate(), delegateQueue: nil)
    }()

    var httpDelegate: BoundedHttpDelegate? {
        return httpSession.delegate as? BoundedHttpDelegate
    }

    let linkPreviewSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        cfg.urlCache = nil
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.timeoutIntervalForRequest = 10
        cfg.timeoutIntervalForResource = 12
        return URLSession(configuration: cfg, delegate: LinkPreviewSessionDelegate(), delegateQueue: nil)
    }()

    var linkPreviewDelegate: LinkPreviewSessionDelegate? {
        return linkPreviewSession.delegate as? LinkPreviewSessionDelegate
    }

    let mediaToolsSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        cfg.urlCache = nil
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.timeoutIntervalForRequest = 20
        cfg.timeoutIntervalForResource = 20
        return URLSession(configuration: cfg, delegate: MediaToolsSessionDelegate(), delegateQueue: nil)
    }()

    var mediaToolsDelegate: MediaToolsSessionDelegate? {
        return mediaToolsSession.delegate as? MediaToolsSessionDelegate
    }

    let mediaShortenSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        cfg.urlCache = nil
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.timeoutIntervalForRequest = 6
        cfg.timeoutIntervalForResource = 7
        return URLSession(configuration: cfg, delegate: MediaToolsSessionDelegate(), delegateQueue: nil)
    }()

    var mediaShortenDelegate: MediaToolsSessionDelegate? {
        return mediaShortenSession.delegate as? MediaToolsSessionDelegate
    }

    let imageDownloadSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        cfg.urlCache = nil
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.timeoutIntervalForRequest = 20
        cfg.timeoutIntervalForResource = 30
        return URLSession(configuration: cfg, delegate: ImageDownloadSessionDelegate(), delegateQueue: nil)
    }()

    var imageDownloadDelegate: ImageDownloadSessionDelegate? {
        return imageDownloadSession.delegate as? ImageDownloadSessionDelegate
    }

    static let maxImageSaveBytes = 20 * 1024 * 1024
    static let maxImageSaveRedirects = 4
    static let imageSaveTimeoutSeconds: TimeInterval = 30
    static let savableImageMimeTypes: [String: (mime: String, ext: String)] = [
        "image/jpeg": ("image/jpeg", "jpg"),
        "image/jpg": ("image/jpeg", "jpg"),
        "image/png": ("image/png", "png"),
        "image/gif": ("image/gif", "gif"),
        "image/webp": ("image/webp", "webp"),
        "image/heic": ("image/heic", "heic"),
        "image/heif": ("image/heif", "heif"),
        "image/avif": ("image/avif", "avif")
    ]

    static let maxImageUploadBytes = 10 * 1024 * 1024
    static let maxMediaResponseBytes = 64 * 1024
    static let freeimageApiKey = "6d207e02198a847aa98d0a2a901485a5"
    static let allowedImageMimeTypes: [String: String] = [
        "image/jpeg": "jpg",
        "image/png": "png",
        "image/webp": "webp",
        "image/gif": "gif"
    ]
    static let urlQueryValueAllowed = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
    )

    let wsQueue = DispatchQueue(label: "dev.cmwang.minptt.ws")
    let listenerLock = NSRecursiveLock()
    var wsSession: URLSession?
    var wsTask: URLSessionWebSocketTask?
    var connectTimer: DispatchSourceTimer?
    var pingTimer: DispatchSourceTimer?
    var pongTimer: DispatchSourceTimer?
    var connectionToken: Int = 0

    override public func addEventListener(_ eventName: String, listener: CAPPluginCall) {
        listenerLock.lock()
        super.addEventListener(eventName, listener: listener)
        listenerLock.unlock()
    }

    override public func removeEventListener(_ eventName: String, listener: CAPPluginCall) {
        listenerLock.lock()
        super.removeEventListener(eventName, listener: listener)
        listenerLock.unlock()
    }

    override public func removeAllListeners(_ call: CAPPluginCall?) {
        var removed: [CAPPluginCall] = []
        listenerLock.lock()
        if call != nil, let map = eventListeners {
            let enumerator = map.objectEnumerator()
            while let entry = enumerator.nextObject() {
                if let list = entry as? [CAPPluginCall] {
                    removed.append(contentsOf: list)
                }
            }
        }
        eventListeners?.removeAllObjects()
        listenerLock.unlock()
        if call != nil {
            for saved in removed {
                bridge?.releaseCall(saved)
            }
        } else {
            DispatchQueue.main.async { [weak self] in
                (self?.bridge?.viewController as? AppBridgeViewController)?.resetKeyboardInsetCache()
            }
        }
        // Close orphaned BBS WebSocket on WebView reload / WKWebContent recovery.
        wsQueue.async { [weak self] in
            self?.teardownSocketLocked()
        }
        call?.resolve()
    }

    override public func getListeners(_ eventName: String) -> [CAPPluginCall]? {
        listenerLock.lock()
        defer { listenerLock.unlock() }
        guard let list = eventListeners?[eventName] as? [CAPPluginCall] else { return nil }
        return list
    }

    override public func hasListeners(_ eventName: String) -> Bool {
        listenerLock.lock()
        defer { listenerLock.unlock() }
        guard let list = eventListeners?[eventName] as? [CAPPluginCall] else { return false }
        return !list.isEmpty
    }

    override public func notifyListeners(_ eventName: String, data: [String: Any]?, retainUntilConsumed retain: Bool) {
        listenerLock.lock()
        let snapshot: [CAPPluginCall]
        if let list = eventListeners?[eventName] as? [CAPPluginCall], !list.isEmpty {
            snapshot = list
        } else {
            snapshot = []
            if retain {
                super.notifyListeners(eventName, data: data, retainUntilConsumed: true)
            }
        }
        listenerLock.unlock()
        for call in snapshot {
            let result = CAPPluginCallResult(data)
            call.successHandler(result, call)
        }
    }

    override public func load() {
        super.load()
        vaultLock.lock()
        ensureFreshInstallKeychainCleanupLocked()
        vaultLock.unlock()
        wsQueue.async { [weak self] in
            self?.teardownSocketLocked()
        }
        startBillingTransactionObserverIfNeeded()
    }

    deinit {
        httpLock.lock()
        let tasksToCancel = Array(activeHttpTasks.values)
        activeHttpTasks.removeAll()
        httpLock.unlock()
        for task in tasksToCancel {
            task.cancel()
        }
        uploadLock.lock()
        for handle in activeUploads.values {
            handle.cancelled = true
            handle.task?.cancel()
            handle.task = nil
        }
        activeUploads.removeAll()
        pendingCancelledUploadIds.removeAll()
        uploadLock.unlock()
        httpSession.invalidateAndCancel()
        linkPreviewSession.invalidateAndCancel()
        mediaToolsSession.invalidateAndCancel()
        mediaShortenSession.invalidateAndCancel()
        imageDownloadSession.invalidateAndCancel()
        connectTimer?.cancel()
        connectTimer = nil
        pingTimer?.cancel()
        pingTimer = nil
        pongTimer?.cancel()
        pongTimer = nil
        wsTask?.cancel(with: .normalClosure, reason: nil)
        wsTask = nil
        wsSession?.invalidateAndCancel()
        wsSession = nil
        billingLock.lock()
        billingTransactionTask?.cancel()
        billingTransactionTask = nil
        cachedTipProducts.removeAll()
        for task in finishingTipTransactionTasks.values {
            task.cancel()
        }
        finishingTipTransactionTasks.removeAll()
        billingLock.unlock()
    }
}
