import Foundation
import UIKit
import Security
import SafariServices
import Photos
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
        CAPPluginMethod(name: "wsConnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "wsSend", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "wsClose", returnType: CAPPluginReturnPromise)
    ]

    private let keychainService = "dev.cmwang.minptt.ptt"
    private let keychainAccount = "default"
    private let keychainInstallSentinelKey = "dev.cmwang.minptt.keychain_initialized_v1"
    private let keychainPendingCleanupKey = "dev.cmwang.minptt.keychain_pending_cleanup_v1"
    private let maxSavedAccounts = 20
    private let vaultLock = NSLock()
    private var vaultInitialized = false

    private let httpLock = NSLock()
    private var activeHttpTasks: [String: URLSessionDataTask] = [:]

    fileprivate static let pttWsOrigin = "https://term.ptt.cc"
    fileprivate static let maxHttpRedirects = 5
    fileprivate static let maxHttpBytes = 8 * 1024 * 1024
    fileprivate static let maxWsMessageBytes = 1024 * 1024
    fileprivate static let wsConnectTimeoutSeconds: TimeInterval = 12
    fileprivate static let wsPongTimeoutSeconds: TimeInterval = 10

    private final class UploadHandle {
        var cancelled = false
        var task: URLSessionDataTask?
    }

    private static let maxPendingCancelledUploads = 64
    private let uploadLock = NSLock()
    private var activeUploads: [String: UploadHandle] = [:]
    private var pendingCancelledUploadIds: [String] = []

    private struct VaultAccount {
        let username: String
        let password: String
        let updatedAt: Int64
    }

    private struct CredentialVault {
        var activeUsername: String?
        var accounts: [VaultAccount]
    }

    private enum VaultReadResult {
        case empty
        case loaded(CredentialVault)
        case corrupted
        case error(OSStatus)
    }

    private let httpSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        cfg.urlCache = nil
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.timeoutIntervalForRequest = 30
        cfg.timeoutIntervalForResource = 65
        return URLSession(configuration: cfg, delegate: BoundedHttpDelegate(), delegateQueue: nil)
    }()

    private var httpDelegate: BoundedHttpDelegate? {
        return httpSession.delegate as? BoundedHttpDelegate
    }

    private let linkPreviewSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        cfg.urlCache = nil
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.timeoutIntervalForRequest = 10
        cfg.timeoutIntervalForResource = 12
        return URLSession(configuration: cfg, delegate: LinkPreviewSessionDelegate(), delegateQueue: nil)
    }()

    private var linkPreviewDelegate: LinkPreviewSessionDelegate? {
        return linkPreviewSession.delegate as? LinkPreviewSessionDelegate
    }

    private let mediaToolsSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        cfg.urlCache = nil
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.timeoutIntervalForRequest = 20
        cfg.timeoutIntervalForResource = 20
        return URLSession(configuration: cfg, delegate: MediaToolsSessionDelegate(), delegateQueue: nil)
    }()

    private var mediaToolsDelegate: MediaToolsSessionDelegate? {
        return mediaToolsSession.delegate as? MediaToolsSessionDelegate
    }

    private let mediaShortenSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        cfg.urlCache = nil
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.timeoutIntervalForRequest = 6
        cfg.timeoutIntervalForResource = 7
        return URLSession(configuration: cfg, delegate: MediaToolsSessionDelegate(), delegateQueue: nil)
    }()

    private var mediaShortenDelegate: MediaToolsSessionDelegate? {
        return mediaShortenSession.delegate as? MediaToolsSessionDelegate
    }

    private let imageDownloadSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        cfg.urlCache = nil
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.timeoutIntervalForRequest = 20
        cfg.timeoutIntervalForResource = 30
        return URLSession(configuration: cfg, delegate: ImageDownloadSessionDelegate(), delegateQueue: nil)
    }()

    private var imageDownloadDelegate: ImageDownloadSessionDelegate? {
        return imageDownloadSession.delegate as? ImageDownloadSessionDelegate
    }

    fileprivate static let maxImageSaveBytes = 20 * 1024 * 1024
    fileprivate static let maxImageSaveRedirects = 4
    private static let imageSaveTimeoutSeconds: TimeInterval = 30
    fileprivate static let savableImageMimeTypes: [String: (mime: String, ext: String)] = [
        "image/jpeg": ("image/jpeg", "jpg"),
        "image/jpg": ("image/jpeg", "jpg"),
        "image/png": ("image/png", "png"),
        "image/gif": ("image/gif", "gif"),
        "image/webp": ("image/webp", "webp"),
        "image/heic": ("image/heic", "heic"),
        "image/heif": ("image/heif", "heif"),
        "image/avif": ("image/avif", "avif")
    ]

    private static let maxImageUploadBytes = 10 * 1024 * 1024
    private static let maxMediaResponseBytes = 64 * 1024
    private static let freeimageApiKey = "6d207e02198a847aa98d0a2a901485a5"
    private static let allowedImageMimeTypes: [String: String] = [
        "image/jpeg": "jpg",
        "image/png": "png",
        "image/webp": "webp",
        "image/gif": "gif"
    ]
    private static let urlQueryValueAllowed = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
    )

    private let wsQueue = DispatchQueue(label: "dev.cmwang.minptt.ws")
    private var wsSession: URLSession?
    private var wsTask: URLSessionWebSocketTask?
    private var connectTimer: DispatchSourceTimer?
    private var pingTimer: DispatchSourceTimer?
    private var pongTimer: DispatchSourceTimer?
    private var connectionToken: Int = 0

    override public func load() {
        super.load()
        vaultLock.lock()
        ensureFreshInstallKeychainCleanupLocked()
        vaultLock.unlock()
        wsQueue.async { [weak self] in
            self?.teardownSocketLocked()
        }
    }

    fileprivate static func isTimeoutError(_ error: Error) -> Bool {
        let nsErr = error as NSError
        return nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorTimedOut
    }

    fileprivate static func isCancelledError(_ error: Error) -> Bool {
        let nsErr = error as NSError
        return nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled
    }

    /// Strips any trailing incomplete UTF-8 multi-byte sequence so truncated slices
    /// decode cleanly without mojibake or a trailing replacement character.
    fileprivate static func decodeTruncatedUtf8(_ data: Data) -> String {
        guard !data.isEmpty else { return "" }
        let start = data.startIndex
        var end = data.count
        var contCount = 0
        while end > 0 && contCount < 4 && (data[start + end - 1] & 0xC0) == 0x80 {
            end -= 1
            contCount += 1
        }
        if end > 0 {
            let lead = data[start + end - 1]
            let expectedLen: Int
            if (lead & 0x80) == 0x00 {
                expectedLen = 1
            } else if (lead & 0xE0) == 0xC0 {
                expectedLen = 2
            } else if (lead & 0xF0) == 0xE0 {
                expectedLen = 3
            } else if (lead & 0xF8) == 0xF0 {
                expectedLen = 4
            } else {
                expectedLen = 1
            }
            if 1 + contCount < expectedLen {
                end -= 1
            } else {
                end = data.count
            }
        } else {
            end = data.count
        }
        if end == data.count {
            return String(decoding: data, as: UTF8.self)
        }
        return String(decoding: data.prefix(end), as: UTF8.self)
    }

    fileprivate static func isAllowedHttpUrl(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "https" && url.host?.lowercased() == "www.ptt.cc" else {
            return false
        }
        guard url.user == nil && url.password == nil else {
            return false
        }
        if let port = url.port, port != 443 {
            return false
        }
        return true
    }

    fileprivate static func isBlockedIPv4(_ b0: UInt8, _ b1: UInt8, _ b2: UInt8, _ b3: UInt8) -> Bool {
        if b0 == 0 { return true } // 0.0.0.0/8 unspecified
        if b0 == 10 { return true } // 10.0.0.0/8 RFC1918
        if b0 == 100 && b1 >= 64 && b1 <= 127 { return true } // 100.64.0.0/10 CGNAT
        if b0 == 127 { return true } // 127.0.0.0/8 loopback
        if b0 == 169 && b1 == 254 { return true } // 169.254.0.0/16 link-local
        if b0 == 172 && b1 >= 16 && b1 <= 31 { return true } // 172.16.0.0/12 RFC1918
        if b0 == 192 && b1 == 0 && b2 == 0 { return true } // 192.0.0.0/24 IETF protocol assignments
        if b0 == 192 && b1 == 0 && b2 == 2 { return true } // 192.0.2.0/24 TEST-NET-1
        if b0 == 192 && b1 == 168 { return true } // 192.168.0.0/16 RFC1918
        if b0 == 198 && (b1 == 18 || b1 == 19) { return true } // 198.18.0.0/15 benchmarking
        if b0 == 198 && b1 == 51 && b2 == 100 { return true } // 198.51.100.0/24 TEST-NET-2
        if b0 == 203 && b1 == 0 && b2 == 113 { return true } // 203.0.113.0/24 TEST-NET-3
        if b0 >= 224 { return true } // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
        _ = b3
        return false
    }

    fileprivate static func isBlockedIPv6(_ bytes: [UInt8]) -> Bool {
        guard bytes.count == 16 else { return true }
        // :: (unspecified) and ::1 (loopback)
        if bytes[0..<15].allSatisfy({ $0 == 0 }) && (bytes[15] == 0 || bytes[15] == 1) {
            return true
        }
        // IPv4-mapped ::ffff:0:0/96
        if bytes[0..<10].allSatisfy({ $0 == 0 }) && bytes[10] == 0xff && bytes[11] == 0xff {
            return isBlockedIPv4(bytes[12], bytes[13], bytes[14], bytes[15])
        }
        // Deprecated IPv4-compatible ::/96
        if bytes[0..<12].allSatisfy({ $0 == 0 }) {
            return isBlockedIPv4(bytes[12], bytes[13], bytes[14], bytes[15])
        }
        // NAT64 well-known prefix 64:ff9b::/96
        if bytes[0] == 0x00 && bytes[1] == 0x64 && bytes[2] == 0xff && bytes[3] == 0x9b
            && bytes[4..<12].allSatisfy({ $0 == 0 }) {
            return isBlockedIPv4(bytes[12], bytes[13], bytes[14], bytes[15])
        }
        // IPv4-translated ::ffff:0:0:0/96 (RFC 2765)
        if bytes[0..<8].allSatisfy({ $0 == 0 })
            && bytes[8] == 0xff && bytes[9] == 0xff
            && bytes[10] == 0 && bytes[11] == 0 {
            return true
        }
        // NAT64 local-use prefix 64:ff9b:1::/48 (RFC 8215)
        if bytes[0] == 0x00 && bytes[1] == 0x64 && bytes[2] == 0xff && bytes[3] == 0x9b
            && bytes[4] == 0x00 && bytes[5] == 0x01 {
            return true
        }
        // Teredo 2001::/32
        if bytes[0] == 0x20 && bytes[1] == 0x01 && bytes[2] == 0x00 && bytes[3] == 0x00 {
            return true
        }
        // Documentation 2001:db8::/32
        if bytes[0] == 0x20 && bytes[1] == 0x01 && bytes[2] == 0x0d && bytes[3] == 0xb8 {
            return true
        }
        // 6to4 2002::/16
        if bytes[0] == 0x20 && bytes[1] == 0x02 {
            return true
        }
        // ULA fc00::/7
        if (bytes[0] & 0xfe) == 0xfc { return true }
        // Link-local fe80::/10
        if bytes[0] == 0xfe && (bytes[1] & 0xc0) == 0x80 { return true }
        // Deprecated site-local fec0::/10
        if bytes[0] == 0xfe && (bytes[1] & 0xc0) == 0xc0 { return true }
        // Multicast ff00::/8
        if bytes[0] == 0xff { return true }
        // Discard-only 100::/64
        if bytes[0] == 0x01 && bytes[1] == 0x00 && bytes[2..<8].allSatisfy({ $0 == 0 }) {
            return true
        }
        return false
    }

    fileprivate static func isBlockedLinkPreviewHostname(_ rawHost: String) -> Bool {
        var host = rawHost.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        while host.hasSuffix(".") {
            host.removeLast()
        }
        if host.hasPrefix("[") && host.hasSuffix("]") {
            host = String(host.dropFirst().dropLast())
        }
        if host.isEmpty { return true }
        if host == "localhost"
            || host.hasSuffix(".localhost")
            || host == "local"
            || host.hasSuffix(".local")
            || host == "internal"
            || host.hasSuffix(".internal") {
            return true
        }
        if !host.contains(".") && !host.contains(":") {
            return true
        }
        return false
    }

    fileprivate static func isAllowedLinkPreviewUrlSyntax(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              url.user == nil,
              url.password == nil,
              let host = url.host,
              !isBlockedLinkPreviewHostname(host) else {
            return false
        }
        if let port = url.port {
            let expectedPort = scheme == "https" ? 443 : 80
            if port != expectedPort {
                return false
            }
        }
        return true
    }

    fileprivate static func validateLinkPreviewUrlAndDns(_ url: URL) -> Bool {
        guard isAllowedLinkPreviewUrlSyntax(url), let rawHost = url.host else {
            return false
        }
        var cleanHost = rawHost.trimmingCharacters(in: .whitespacesAndNewlines)
        if cleanHost.hasPrefix("[") && cleanHost.hasSuffix("]") {
            cleanHost = String(cleanHost.dropFirst().dropLast())
        }
        var hints = addrinfo()
        hints.ai_family = AF_UNSPEC
        hints.ai_socktype = SOCK_STREAM
        var res: UnsafeMutablePointer<addrinfo>?
        let status = getaddrinfo(cleanHost, nil, &hints, &res)
        defer {
            if let r = res {
                freeaddrinfo(r)
            }
        }
        guard status == 0, let first = res else {
            return false
        }

        var count = 0
        var cursor: UnsafeMutablePointer<addrinfo>? = first
        while let info = cursor {
            guard let sa = info.pointee.ai_addr else {
                return false
            }
            let family = Int32(sa.pointee.sa_family)
            if family == AF_INET {
                let sin = UnsafeRawPointer(sa).assumingMemoryBound(to: sockaddr_in.self).pointee
                var sAddr = sin.sin_addr.s_addr
                let bytes = withUnsafeBytes(of: &sAddr) { Array($0) }
                if bytes.count != 4 || isBlockedIPv4(bytes[0], bytes[1], bytes[2], bytes[3]) {
                    return false
                }
                count += 1
            } else if family == AF_INET6 {
                let sin6 = UnsafeRawPointer(sa).assumingMemoryBound(to: sockaddr_in6.self).pointee
                var addr6 = sin6.sin6_addr
                let bytes = withUnsafeBytes(of: &addr6) { Array($0) }
                if isBlockedIPv6(bytes) {
                    return false
                }
                count += 1
            } else {
                return false
            }
            cursor = info.pointee.ai_next
        }
        return count > 0
    }

    private func isAllowedHttpUrl(_ url: URL) -> Bool {
        return Self.isAllowedHttpUrl(url)
    }

    private func isAllowedWsUrl(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "wss" && url.host?.lowercased() == "ws.ptt.cc" else {
            return false
        }
        guard url.user == nil && url.password == nil else {
            return false
        }
        if let port = url.port, port != 443 {
            return false
        }
        return true
    }

    private func isSafeExternalUrl(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), let host = url.host, !host.isEmpty else {
            return false
        }
        return scheme == "https" || scheme == "http"
    }

    private func parseSafeExternalUrl(_ rawUrl: String) -> URL? {
        let trimmed = rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if trimmed.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7f }) {
            return nil
        }
        if let url = URL(string: trimmed), isSafeExternalUrl(url) {
            return url
        }
        var allowed = CharacterSet.urlQueryAllowed
        allowed.insert(charactersIn: "#:/?&=%+@!$'()*,;-._~")
        if let encoded = trimmed.addingPercentEncoding(withAllowedCharacters: allowed),
           let url = URL(string: encoded),
           isSafeExternalUrl(url) {
            return url
        }
        return nil
    }

    @objc public func httpGet(_ call: CAPPluginCall) {
        guard let urlStr = call.getString("url"),
              let url = URL(string: urlStr),
              isAllowedHttpUrl(url) else {
            call.reject("Only https://www.ptt.cc URLs are permitted", "INVALID_URL")
            return
        }

        let rawRequestId = (call.getString("requestId") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let requestId: String? = rawRequestId.isEmpty ? nil : rawRequestId
        let rawTimeoutMs = call.getInt("timeoutMs") ?? 12000
        let timeoutMs = max(1000, min(rawTimeoutMs, 60000))
        let timeoutSeconds = Double(timeoutMs) / 1000.0
        let maxBytes = call.getInt("maxBytes")
        let truncateAtLimit: Bool
        let effectiveLimit: Int
        if let cap = maxBytes, cap > 0 {
            truncateAtLimit = true
            effectiveLimit = max(1024, min(cap, Self.maxHttpBytes))
        } else {
            truncateAtLimit = false
            effectiveLimit = Self.maxHttpBytes
        }

        var request = URLRequest(
            url: url,
            cachePolicy: .reloadIgnoringLocalCacheData,
            timeoutInterval: timeoutSeconds
        )
        request.httpMethod = "GET"
        request.httpShouldHandleCookies = false

        if let headers = call.getObject("headers") {
            for (k, v) in headers {
                if let str = v as? String {
                    if k.isEmpty || k.contains("\r") || k.contains("\n") || str.contains("\r") || str.contains("\n") {
                        call.reject("Invalid HTTP header", "INVALID_HEADER")
                        return
                    }
                    request.setValue(str, forHTTPHeaderField: k)
                }
            }
        }

        guard let delegate = httpDelegate else {
            call.reject("HTTP session unavailable", "NETWORK_ERROR")
            return
        }

        let task = httpSession.dataTask(with: request)
        delegate.register(
            task: task,
            maxBytes: effectiveLimit,
            truncateAtLimit: truncateAtLimit,
            fallbackUrl: urlStr,
            timeoutSeconds: timeoutSeconds + 5.0,
            call: call
        ) { [weak self, weak task] in
            guard let self = self, let requestId = requestId else { return }
            self.httpLock.lock()
            if let existing = self.activeHttpTasks[requestId], existing === task {
                self.activeHttpTasks.removeValue(forKey: requestId)
            }
            self.httpLock.unlock()
        }

        if let requestId = requestId {
            httpLock.lock()
            let previousTask = activeHttpTasks.updateValue(task, forKey: requestId)
            httpLock.unlock()
            if let previousTask = previousTask {
                delegate.cancel(task: previousTask)
            }
        }

        task.resume()
    }

    @objc public func cancelHttpRequest(_ call: CAPPluginCall) {
        let rawRequestId = (call.getString("requestId") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !rawRequestId.isEmpty {
            httpLock.lock()
            let taskToCancel = activeHttpTasks.removeValue(forKey: rawRequestId)
            httpLock.unlock()
            if let task = taskToCancel {
                if let delegate = httpDelegate {
                    delegate.cancel(task: task)
                } else {
                    task.cancel()
                }
            }
        }
        call.resolve()
    }

    @objc public func fetchLinkPreview(_ call: CAPPluginCall) {
        guard let urlStr = call.getString("url")?.trimmingCharacters(in: .whitespacesAndNewlines),
              let url = URL(string: urlStr),
              Self.isAllowedLinkPreviewUrlSyntax(url) else {
            call.reject("Invalid or blocked link preview URL", "INVALID_URL")
            return
        }

        let rawTimeoutMs = call.getInt("timeoutMs") ?? 4500
        let timeoutMs = max(1000, min(rawTimeoutMs, 10000))
        let timeoutSeconds = Double(timeoutMs) / 1000.0
        let rawMaxBytes = call.getInt("maxBytes") ?? 98304
        let maxBytes = max(8192, min(rawMaxBytes, 131072))

        DispatchQueue.global(qos: .utility).async { [weak self] in
            guard let self = self else {
                call.reject("Plugin deallocated", "NETWORK_ERROR")
                return
            }
            guard Self.validateLinkPreviewUrlAndDns(url) else {
                call.reject("Blocked non-public link preview URL", "INVALID_URL")
                return
            }
            guard let delegate = self.linkPreviewDelegate else {
                call.reject("Link preview session unavailable", "NETWORK_ERROR")
                return
            }

            var request = URLRequest(
                url: url,
                cachePolicy: .reloadIgnoringLocalCacheData,
                timeoutInterval: timeoutSeconds
            )
            request.httpMethod = "GET"
            request.httpShouldHandleCookies = false
            request.setValue("text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", forHTTPHeaderField: "Accept")
            request.setValue("zh-TW,zh;q=0.9,en;q=0.8", forHTTPHeaderField: "Accept-Language")
            request.setValue(
                "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
                forHTTPHeaderField: "User-Agent"
            )

            let task = self.linkPreviewSession.dataTask(with: request)
            delegate.register(
                task: task,
                maxBytes: maxBytes,
                maxRedirects: 4,
                fallbackUrl: url.absoluteString,
                timeoutSeconds: timeoutSeconds + 1.0,
                call: call
            )
            task.resume()
        }
    }

    private func makeMediaToolsTask(
        with request: URLRequest,
        completion: @escaping (Data?, HTTPURLResponse?, Error?) -> Void
    ) -> URLSessionDataTask {
        let task = mediaToolsSession.dataTask(with: request)
        mediaToolsDelegate?.register(
            taskId: task.taskIdentifier,
            maxBytes: Self.maxMediaResponseBytes,
            completion: completion
        )
        return task
    }

    private func makeMediaShortenTask(
        with request: URLRequest,
        completion: @escaping (Data?, HTTPURLResponse?, Error?) -> Void
    ) -> URLSessionDataTask {
        let task = mediaShortenSession.dataTask(with: request)
        mediaShortenDelegate?.register(
            taskId: task.taskIdentifier,
            maxBytes: Self.maxMediaResponseBytes,
            completion: completion
        )
        return task
    }

    private static func isBlockedIpLiteral(_ rawHost: String) -> Bool {
        var clean = rawHost.trimmingCharacters(in: .whitespacesAndNewlines)
        while clean.hasSuffix(".") {
            clean.removeLast()
        }
        if clean.hasPrefix("[") && clean.hasSuffix("]") {
            clean = String(clean.dropFirst().dropLast())
        }
        if clean.isEmpty { return true }

        var v4 = in_addr()
        if inet_pton(AF_INET, clean, &v4) == 1 {
            var sAddr = v4.s_addr
            let bytes = withUnsafeBytes(of: &sAddr) { Array($0) }
            return bytes.count != 4 || isBlockedIPv4(bytes[0], bytes[1], bytes[2], bytes[3])
        }
        // Reject non-canonical shorthand/hex/octal/integer IPv4 literals (e.g. 127.1, 0x7f.0.0.1, 2130706433)
        var legacyV4 = in_addr()
        if inet_aton(clean, &legacyV4) != 0 {
            return true
        }
        if clean.contains(":") {
            var v6 = in6_addr()
            if inet_pton(AF_INET6, clean, &v6) == 1 {
                let bytes = withUnsafeBytes(of: &v6) { Array($0) }
                return isBlockedIPv6(bytes)
            }
            // Fail-closed on malformed IPv6 literals
            return true
        }
        return false
    }

    private static func isValidReturnedHttpsUrl(_ raw: String, allowedHosts: [String]) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("https://"),
              trimmed.count <= 2048,
              !trimmed.unicodeScalars.contains(where: { $0.value <= 0x20 || $0.value == 0x7f }),
              let url = URL(string: trimmed),
              url.scheme?.lowercased() == "https",
              Self.isAllowedLinkPreviewUrlSyntax(url),
              let host = url.host?.lowercased(),
              !Self.isBlockedIpLiteral(host),
              allowedHosts.contains(where: { host == $0 || host.hasSuffix(".\($0)") }) else {
            return false
        }
        return true
    }

    private static func sanitizeUploadFilename(_ raw: String?, ext: String) -> String {
        let lastComponent = (raw ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\\", with: "/")
            .split(separator: "/")
            .last
            .map(String.init) ?? ""
        let base: String
        if let dotIdx = lastComponent.lastIndex(of: ".") {
            base = String(lastComponent[..<dotIdx])
        } else {
            base = lastComponent
        }
        let allowed = CharacterSet(
            charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-"
        )
        var cleaned = ""
        for scalar in base.unicodeScalars {
            if allowed.contains(scalar) {
                cleaned.unicodeScalars.append(scalar)
            } else {
                cleaned.append("_")
            }
        }
        cleaned = cleaned.trimmingCharacters(in: CharacterSet(charactersIn: "._-"))
        if cleaned.count > 64 {
            cleaned = String(cleaned.prefix(64))
        }
        return "\(cleaned.isEmpty ? "upload" : cleaned).\(ext)"
    }

    private static func buildMultipartBody(
        boundary: String,
        fields: [(String, String)],
        fileField: String,
        filename: String,
        mimeType: String,
        fileData: Data
    ) -> Data {
        var body = Data()
        for (name, value) in fields {
            body.append(Data("--\(boundary)\r\n".utf8))
            body.append(Data("Content-Disposition: form-data; name=\"\(name)\"\r\n\r\n".utf8))
            body.append(Data("\(value)\r\n".utf8))
        }
        body.append(Data("--\(boundary)\r\n".utf8))
        body.append(Data("Content-Disposition: form-data; name=\"\(fileField)\"; filename=\"\(filename)\"\r\n".utf8))
        body.append(Data("Content-Type: \(mimeType)\r\n\r\n".utf8))
        body.append(fileData)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        return body
    }

    @objc public func shortenUrl(_ call: CAPPluginCall) {
        guard let rawUrl = call.getString("url")?.trimmingCharacters(in: .whitespacesAndNewlines),
              !rawUrl.isEmpty,
              rawUrl.count <= 2048,
              !rawUrl.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7f }),
              let parsedUrl = URL(string: rawUrl),
              Self.isAllowedLinkPreviewUrlSyntax(parsedUrl),
              let host = parsedUrl.host,
              !Self.isBlockedIpLiteral(host),
              let encoded = parsedUrl.absoluteString.addingPercentEncoding(withAllowedCharacters: Self.urlQueryValueAllowed) else {
            call.reject("Invalid or blocked URL", "INVALID_URL")
            return
        }

        guard let isGdUrl = URL(string: "https://is.gd/create.php?format=json&url=\(encoded)"),
              let tinyUrl = URL(string: "https://tinyurl.com/api-create.php?url=\(encoded)") else {
            call.reject("Invalid URL encoding", "INVALID_URL")
            return
        }

        let tryTinyUrl: () -> Void = { [weak self] in
            guard let self = self else {
                call.reject("Plugin deallocated")
                return
            }
            var fallbackReq = URLRequest(
                url: tinyUrl,
                cachePolicy: .reloadIgnoringLocalCacheData,
                timeoutInterval: 6.0
            )
            fallbackReq.httpMethod = "GET"
            fallbackReq.httpShouldHandleCookies = false
            fallbackReq.setValue("text/plain", forHTTPHeaderField: "Accept")
            fallbackReq.setValue("MinPtt/1.0", forHTTPHeaderField: "User-Agent")

            self.makeMediaShortenTask(with: fallbackReq) { data, http, error in
                guard error == nil,
                      let http = http,
                      (200...299).contains(http.statusCode),
                      let data = data,
                      data.count <= Self.maxMediaResponseBytes,
                      let text = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
                      Self.isValidReturnedHttpsUrl(text, allowedHosts: ["tinyurl.com"]) else {
                    call.reject("縮網址服務暫時無法使用，請稍後再試", "SHORTEN_FAILED")
                    return
                }
                call.resolve([
                    "shortUrl": text,
                    "provider": "tinyurl.com"
                ])
            }.resume()
        }

        var primaryReq = URLRequest(
            url: isGdUrl,
            cachePolicy: .reloadIgnoringLocalCacheData,
            timeoutInterval: 6.0
        )
        primaryReq.httpMethod = "GET"
        primaryReq.httpShouldHandleCookies = false
        primaryReq.setValue("application/json", forHTTPHeaderField: "Accept")
        primaryReq.setValue("MinPtt/1.0", forHTTPHeaderField: "User-Agent")

        makeMediaShortenTask(with: primaryReq) { data, http, error in
            if error == nil,
               let http = http,
               (200...299).contains(http.statusCode),
               let data = data,
               data.count <= Self.maxMediaResponseBytes,
               let json = try? JSONSerialization.jsonObject(with: data, options: []) as? [String: Any],
               let rawShort = (json["shorturl"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
               Self.isValidReturnedHttpsUrl(rawShort, allowedHosts: ["is.gd"]) {
                call.resolve([
                    "shortUrl": rawShort,
                    "provider": "is.gd"
                ])
                return
            }
            tryTinyUrl()
        }.resume()
    }

    @objc public func cancelUpload(_ call: CAPPluginCall) {
        let rawRequestId = (call.getString("requestId") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !rawRequestId.isEmpty {
            var taskToCancel: URLSessionDataTask?
            uploadLock.lock()
            if let handle = activeUploads[rawRequestId] {
                handle.cancelled = true
                taskToCancel = handle.task
                handle.task = nil
            } else {
                if !pendingCancelledUploadIds.contains(rawRequestId) {
                    if pendingCancelledUploadIds.count >= Self.maxPendingCancelledUploads {
                        pendingCancelledUploadIds.removeFirst()
                    }
                    pendingCancelledUploadIds.append(rawRequestId)
                }
            }
            uploadLock.unlock()
            taskToCancel?.cancel()
        }
        call.resolve()
    }

    @objc public func uploadImage(_ call: CAPPluginCall) {
        let rawRequestId = (call.getString("requestId") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let requestId: String? = rawRequestId.isEmpty ? nil : rawRequestId
        let handle = UploadHandle()

        if let requestId = requestId {
            var preCancelled = false
            var replacedTask: URLSessionDataTask?
            uploadLock.lock()
            if let idx = pendingCancelledUploadIds.firstIndex(of: requestId) {
                pendingCancelledUploadIds.remove(at: idx)
                preCancelled = true
            } else {
                if let prev = activeUploads[requestId] {
                    prev.cancelled = true
                    replacedTask = prev.task
                    prev.task = nil
                }
                activeUploads[requestId] = handle
            }
            uploadLock.unlock()
            replacedTask?.cancel()
            if preCancelled {
                call.reject("已取消圖片上傳", "UPLOAD_CANCELLED")
                return
            }
        }

        let finishUpload: () -> Void = { [weak self] in
            guard let self = self else { return }
            self.uploadLock.lock()
            handle.task = nil
            if let requestId = requestId, self.activeUploads[requestId] === handle {
                self.activeUploads.removeValue(forKey: requestId)
            }
            self.uploadLock.unlock()
        }

        let isUploadCancelled: () -> Bool = { [weak self] in
            guard let self = self else { return true }
            self.uploadLock.lock()
            let cancelled = handle.cancelled
            self.uploadLock.unlock()
            return cancelled
        }

        let attachTask: (URLSessionDataTask) -> Bool = { [weak self] task in
            guard let self = self else { return false }
            self.uploadLock.lock()
            let cancelled = handle.cancelled
            if !cancelled {
                handle.task = task
            }
            self.uploadLock.unlock()
            return !cancelled
        }

        var startedAsync = false
        defer {
            if !startedAsync {
                finishUpload()
            }
        }

        let rawMime = (call.getString("mimeType") ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let normalizedMime = rawMime == "image/jpg" ? "image/jpeg" : rawMime
        guard let ext = Self.allowedImageMimeTypes[normalizedMime] else {
            call.reject("Unsupported image MIME type", "INVALID_MIME_TYPE")
            return
        }

        guard let rawBase64 = call.getString("dataBase64") else {
            call.reject("Missing image data", "INVALID_IMAGE_DATA")
            return
        }
        let cleanedBase64 = rawBase64.components(separatedBy: .whitespacesAndNewlines).joined()
        if cleanedBase64.isEmpty {
            call.reject("Empty image data", "INVALID_IMAGE_DATA")
            return
        }
        if cleanedBase64.count > ((Self.maxImageUploadBytes * 4) / 3) + 64 {
            call.reject("圖片超過 10 MB 上限", "IMAGE_TOO_LARGE")
            return
        }
        guard let imageData = Data(base64Encoded: cleanedBase64), !imageData.isEmpty else {
            call.reject("Invalid base64 image data", "INVALID_IMAGE_DATA")
            return
        }
        if imageData.count > Self.maxImageUploadBytes {
            call.reject("圖片超過 10 MB 上限", "IMAGE_TOO_LARGE")
            return
        }

        let safeFilename = Self.sanitizeUploadFilename(call.getString("filename"), ext: ext)
        guard let freeimageUrl = URL(string: "https://freeimage.host/api/1/upload"),
              let catboxUrl = URL(string: "https://catbox.moe/user/api.php") else {
            call.reject("Invalid upload endpoint", "UPLOAD_FAILED")
            return
        }

        if isUploadCancelled() {
            call.reject("已取消圖片上傳", "UPLOAD_CANCELLED")
            return
        }

        let tryCatbox: () -> Void = { [weak self] in
            guard let self = self else {
                call.reject("Plugin deallocated")
                return
            }
            if isUploadCancelled() {
                finishUpload()
                call.reject("已取消圖片上傳", "UPLOAD_CANCELLED")
                return
            }
            let boundary = "MinPttBoundary-\(UUID().uuidString)"
            let body = Self.buildMultipartBody(
                boundary: boundary,
                fields: [("reqtype", "fileupload")],
                fileField: "fileToUpload",
                filename: safeFilename,
                mimeType: normalizedMime,
                fileData: imageData
            )
            var fallbackReq = URLRequest(
                url: catboxUrl,
                cachePolicy: .reloadIgnoringLocalCacheData,
                timeoutInterval: 20.0
            )
            fallbackReq.httpMethod = "POST"
            fallbackReq.httpShouldHandleCookies = false
            fallbackReq.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
            fallbackReq.setValue("text/plain", forHTTPHeaderField: "Accept")
            fallbackReq.setValue("MinPtt/1.0", forHTTPHeaderField: "User-Agent")
            fallbackReq.httpBody = body

            let fallbackTask = self.makeMediaToolsTask(with: fallbackReq) { data, http, error in
                let cancelled = isUploadCancelled()
                finishUpload()
                if cancelled {
                    call.reject("已取消圖片上傳", "UPLOAD_CANCELLED")
                    return
                }
                guard error == nil,
                      let http = http,
                      (200...299).contains(http.statusCode),
                      let data = data,
                      data.count <= Self.maxMediaResponseBytes,
                      let text = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
                      Self.isValidReturnedHttpsUrl(text, allowedHosts: ["catbox.moe"]) else {
                    call.reject("圖片上傳失敗，請稍後再試", "UPLOAD_FAILED")
                    return
                }
                call.resolve([
                    "url": text,
                    "provider": "catbox.moe"
                ])
            }
            guard attachTask(fallbackTask) else {
                self.mediaToolsDelegate?.unregister(taskId: fallbackTask.taskIdentifier)
                finishUpload()
                call.reject("已取消圖片上傳", "UPLOAD_CANCELLED")
                return
            }
            fallbackTask.resume()
        }

        let boundary = "MinPttBoundary-\(UUID().uuidString)"
        let primaryBody = Self.buildMultipartBody(
            boundary: boundary,
            fields: [
                ("key", Self.freeimageApiKey),
                ("action", "upload"),
                ("format", "json")
            ],
            fileField: "source",
            filename: safeFilename,
            mimeType: normalizedMime,
            fileData: imageData
        )
        var primaryReq = URLRequest(
            url: freeimageUrl,
            cachePolicy: .reloadIgnoringLocalCacheData,
            timeoutInterval: 20.0
        )
        primaryReq.httpMethod = "POST"
        primaryReq.httpShouldHandleCookies = false
        primaryReq.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        primaryReq.setValue("application/json", forHTTPHeaderField: "Accept")
        primaryReq.setValue("MinPtt/1.0", forHTTPHeaderField: "User-Agent")
        primaryReq.httpBody = primaryBody

        let primaryTask = makeMediaToolsTask(with: primaryReq) { [weak self] data, http, error in
            if isUploadCancelled() {
                finishUpload()
                call.reject("已取消圖片上傳", "UPLOAD_CANCELLED")
                return
            }
            if error == nil,
               let http = http,
               (200...299).contains(http.statusCode),
               let data = data,
               data.count <= Self.maxMediaResponseBytes,
               let json = try? JSONSerialization.jsonObject(with: data, options: []) as? [String: Any],
               let statusCode = (json["status_code"] as? NSNumber)?.intValue,
               statusCode == 200,
               let imageObj = json["image"] as? [String: Any],
               let rawUrl = (imageObj["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
               Self.isValidReturnedHttpsUrl(rawUrl, allowedHosts: ["iili.io", "freeimage.host"]) {
                finishUpload()
                call.resolve([
                    "url": rawUrl,
                    "provider": "freeimage.host"
                ])
                return
            }
            if self == nil {
                call.reject("Plugin deallocated")
                return
            }
            if isUploadCancelled() {
                finishUpload()
                call.reject("已取消圖片上傳", "UPLOAD_CANCELLED")
                return
            }
            tryCatbox()
        }
        guard attachTask(primaryTask) else {
            mediaToolsDelegate?.unregister(taskId: primaryTask.taskIdentifier)
            call.reject("已取消圖片上傳", "UPLOAD_CANCELLED")
            return
        }
        startedAsync = true
        primaryTask.resume()
    }

    private func keychainBaseQuery() -> [String: Any] {
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: keychainAccount
        ]
    }

    private func deleteKeychainVaultLocked() -> OSStatus {
        return SecItemDelete(keychainBaseQuery() as CFDictionary)
    }

    private static func isKeychainDeleteOk(_ status: OSStatus) -> Bool {
        return status == errSecSuccess || status == errSecItemNotFound
    }

    /// Upgrade-safe reinstall cleanup: iOS preserves Keychain items across uninstalls,
    /// so on first launch (sentinel absent) wipe residual Keychain entries ONLY when
    /// `Library/WebKit/WebsiteData` does not already exist (in-place upgrades keep data).
    private func ensureFreshInstallKeychainCleanupLocked() {
        if vaultInitialized {
            return
        }
        let defaults = UserDefaults.standard
        if defaults.bool(forKey: keychainInstallSentinelKey) {
            vaultInitialized = true
            return
        }
        guard let libraryUrl = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first else {
            return
        }
        let websiteDataUrl = libraryUrl.appendingPathComponent("WebKit/WebsiteData", isDirectory: true)
        var isDir: ObjCBool = false
        let hasExistingWebKitData =
            FileManager.default.fileExists(atPath: websiteDataUrl.path, isDirectory: &isDir) && isDir.boolValue
        let shouldCleanup = defaults.bool(forKey: keychainPendingCleanupKey) || !hasExistingWebKitData
        if shouldCleanup {
            defaults.set(true, forKey: keychainPendingCleanupKey)
            let delStatus = deleteKeychainVaultLocked()
            guard Self.isKeychainDeleteOk(delStatus) else {
                return
            }
            defaults.removeObject(forKey: keychainPendingCleanupKey)
        }
        defaults.set(true, forKey: keychainInstallSentinelKey)
        vaultInitialized = true
    }

    private func readCredentialVaultLocked() -> VaultReadResult {
        var query = keychainBaseQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound {
            return .empty
        }
        if status != errSecSuccess {
            return .error(status)
        }
        guard let data = item as? Data,
              let obj = try? JSONSerialization.jsonObject(with: data, options: []) as? [String: Any] else {
            return .corrupted
        }

        // v2 multi-account vault format
        if let rawAccounts = obj["accounts"] as? [[String: Any]] {
            var parsed: [VaultAccount] = []
            var seenLower = Set<String>()
            for entry in rawAccounts {
                guard let rawUser = entry["username"] as? String,
                      let password = entry["password"] as? String else {
                    continue
                }
                let username = rawUser.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !username.isEmpty, !password.isEmpty else {
                    continue
                }
                let lower = username.lowercased()
                if seenLower.contains(lower) {
                    continue
                }
                seenLower.insert(lower)
                let updatedAt = (entry["updatedAt"] as? NSNumber)?.int64Value ?? 0
                parsed.append(VaultAccount(username: username, password: password, updatedAt: updatedAt))
                if parsed.count >= maxSavedAccounts {
                    break
                }
            }
            let rawActive = (obj["activeUsername"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let activeUsername: String?
            if let rawActive = rawActive, !rawActive.isEmpty {
                let lowerActive = rawActive.lowercased()
                activeUsername = parsed.first(where: { $0.username.lowercased() == lowerActive })?.username
            } else {
                activeUsername = nil
            }
            return .loaded(CredentialVault(activeUsername: activeUsername, accounts: parsed))
        }

        // Automatic v1 single-account migration
        if let rawUser = obj["username"] as? String,
           let password = obj["password"] as? String {
            let username = rawUser.trimmingCharacters(in: .whitespacesAndNewlines)
            if !username.isEmpty && !password.isEmpty {
                let migrated = CredentialVault(
                    activeUsername: username,
                    accounts: [VaultAccount(username: username, password: password, updatedAt: 0)]
                )
                return .loaded(migrated)
            }
        }

        return .corrupted
    }

    private func writeCredentialVaultLocked(_ vault: CredentialVault) -> OSStatus {
        if vault.accounts.isEmpty {
            let delStatus = deleteKeychainVaultLocked()
            return Self.isKeychainDeleteOk(delStatus) ? errSecSuccess : delStatus
        }
        let accountsJson: [[String: Any]] = vault.accounts.prefix(maxSavedAccounts).map { entry in
            [
                "username": entry.username,
                "password": entry.password,
                "updatedAt": entry.updatedAt
            ]
        }
        let payload: [String: Any] = [
            "version": 2,
            "activeUsername": vault.activeUsername ?? NSNull(),
            "accounts": accountsJson
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []) else {
            return errSecParam
        }

        let query = keychainBaseQuery()
        let updateAttrs: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let updateStatus = SecItemUpdate(query as CFDictionary, updateAttrs as CFDictionary)
        if updateStatus == errSecSuccess {
            return errSecSuccess
        }
        // Only add when the item does not exist; never delete existing accounts on transient errors (e.g. -25308 / errSecIO).
        guard updateStatus == errSecItemNotFound else {
            return updateStatus
        }
        var addAttrs = query
        addAttrs[kSecValueData as String] = data
        addAttrs[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(addAttrs as CFDictionary, nil)
    }

    @objc public func saveCredentials(_ call: CAPPluginCall) {
        guard let username = call.getString("username")?.trimmingCharacters(in: .whitespacesAndNewlines),
              !username.isEmpty,
              let password = call.getString("password"),
              !password.isEmpty else {
            call.reject("Missing username or password", "INVALID_ARGUMENT")
            return
        }

        vaultLock.lock()
        defer { vaultLock.unlock() }
        ensureFreshInstallKeychainCleanupLocked()

        var vault: CredentialVault
        switch readCredentialVaultLocked() {
        case .empty:
            vault = CredentialVault(activeUsername: nil, accounts: [])
        case .loaded(let existing):
            vault = existing
        case .corrupted:
            let delStatus = deleteKeychainVaultLocked()
            guard Self.isKeychainDeleteOk(delStatus) else {
                call.reject("Keychain 清理失敗 (OSStatus \(delStatus))", "KEYCHAIN_ERROR")
                return
            }
            vault = CredentialVault(activeUsername: nil, accounts: [])
        case .error(let status):
            call.reject("Keychain 讀取失敗 (OSStatus \(status))", "KEYCHAIN_ERROR")
            return
        }

        let lower = username.lowercased()
        vault.accounts.removeAll { $0.username.lowercased() == lower }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        vault.accounts.insert(VaultAccount(username: username, password: password, updatedAt: nowMs), at: 0)
        if vault.accounts.count > maxSavedAccounts {
            vault.accounts = Array(vault.accounts.prefix(maxSavedAccounts))
        }
        vault.activeUsername = username

        let status = writeCredentialVaultLocked(vault)
        if status == errSecSuccess {
            call.resolve()
        } else if status == errSecParam {
            call.reject("無法編碼憑證資料", "ENCODE_ERROR")
        } else {
            call.reject("Keychain 儲存失敗 (OSStatus \(status))", "KEYCHAIN_ERROR")
        }
    }

    @objc public func loadCredentials(_ call: CAPPluginCall) {
        let requestedUsername = call.getString("username")?.trimmingCharacters(in: .whitespacesAndNewlines)

        vaultLock.lock()
        defer { vaultLock.unlock() }
        ensureFreshInstallKeychainCleanupLocked()

        let vault: CredentialVault
        switch readCredentialVaultLocked() {
        case .empty:
            call.resolve([
                "username": NSNull(),
                "password": NSNull()
            ])
            return
        case .corrupted:
            let delStatus = deleteKeychainVaultLocked()
            guard Self.isKeychainDeleteOk(delStatus) else {
                call.reject("Keychain 清理失敗 (OSStatus \(delStatus))", "KEYCHAIN_ERROR")
                return
            }
            call.resolve([
                "username": NSNull(),
                "password": NSNull()
            ])
            return
        case .error(let status):
            call.reject("Keychain 讀取失敗 (OSStatus \(status))", "KEYCHAIN_ERROR")
            return
        case .loaded(let loaded):
            vault = loaded
        }

        let targetUsername: String?
        if let requested = requestedUsername, !requested.isEmpty {
            targetUsername = requested
        } else {
            targetUsername = vault.activeUsername
        }

        guard let target = targetUsername, !target.isEmpty else {
            call.resolve([
                "username": NSNull(),
                "password": NSNull()
            ])
            return
        }

        let targetLower = target.lowercased()
        guard let matched = vault.accounts.first(where: { $0.username.lowercased() == targetLower }) else {
            call.resolve([
                "username": NSNull(),
                "password": NSNull()
            ])
            return
        }

        call.resolve([
            "username": matched.username,
            "password": matched.password
        ])
    }

    @objc public func clearCredentials(_ call: CAPPluginCall) {
        let deactivateOnly = call.getBool("deactivateOnly") ?? false
        let requestedUsername = call.getString("username")?.trimmingCharacters(in: .whitespacesAndNewlines)

        vaultLock.lock()
        defer { vaultLock.unlock() }
        ensureFreshInstallKeychainCleanupLocked()

        if !deactivateOnly && (requestedUsername == nil || requestedUsername!.isEmpty) {
            let delStatus = deleteKeychainVaultLocked()
            if Self.isKeychainDeleteOk(delStatus) {
                call.resolve()
            } else {
                call.reject("Keychain 清除失敗 (OSStatus \(delStatus))", "KEYCHAIN_ERROR")
            }
            return
        }

        var vault: CredentialVault
        switch readCredentialVaultLocked() {
        case .empty:
            call.resolve()
            return
        case .corrupted:
            let delStatus = deleteKeychainVaultLocked()
            if Self.isKeychainDeleteOk(delStatus) {
                call.resolve()
            } else {
                call.reject("Keychain 清除失敗 (OSStatus \(delStatus))", "KEYCHAIN_ERROR")
            }
            return
        case .error(let status):
            call.reject("Keychain 讀取失敗 (OSStatus \(status))", "KEYCHAIN_ERROR")
            return
        case .loaded(let loaded):
            vault = loaded
        }

        if deactivateOnly {
            vault.activeUsername = nil
        } else if let target = requestedUsername, !target.isEmpty {
            let targetLower = target.lowercased()
            vault.accounts.removeAll { $0.username.lowercased() == targetLower }
            if let active = vault.activeUsername, active.lowercased() == targetLower {
                vault.activeUsername = nil
            }
        }

        let status = writeCredentialVaultLocked(vault)
        if status == errSecSuccess {
            call.resolve()
        } else {
            call.reject("Keychain 更新失敗 (OSStatus \(status))", "KEYCHAIN_ERROR")
        }
    }

    @objc public func listSavedAccounts(_ call: CAPPluginCall) {
        vaultLock.lock()
        defer { vaultLock.unlock() }
        ensureFreshInstallKeychainCleanupLocked()

        let vault: CredentialVault
        switch readCredentialVaultLocked() {
        case .empty:
            call.resolve([
                "accounts": [String](),
                "activeUsername": NSNull()
            ])
            return
        case .corrupted:
            let delStatus = deleteKeychainVaultLocked()
            guard Self.isKeychainDeleteOk(delStatus) else {
                call.reject("Keychain 清理失敗 (OSStatus \(delStatus))", "KEYCHAIN_ERROR")
                return
            }
            call.resolve([
                "accounts": [String](),
                "activeUsername": NSNull()
            ])
            return
        case .error(let status):
            call.reject("Keychain 讀取失敗 (OSStatus \(status))", "KEYCHAIN_ERROR")
            return
        case .loaded(let loaded):
            vault = loaded
        }

        let usernames = vault.accounts.map { $0.username }
        call.resolve([
            "accounts": usernames,
            "activeUsername": vault.activeUsername ?? NSNull()
        ])
    }

    private func topMostViewController() -> UIViewController? {
        guard var top = bridge?.viewController else { return nil }
        while let presented = top.presentedViewController, !presented.isBeingDismissed {
            top = presented
        }
        return top
    }

    private func presentOnTopMost(
        _ controller: UIViewController,
        call: CAPPluginCall,
        configurePopover: ((UIViewController) -> Void)? = nil
    ) {
        guard let presenter = topMostViewController() else {
            call.reject("No active view controller")
            return
        }
        let performPresent = { [weak presenter] in
            guard let presenter = presenter else {
                call.reject("No active view controller")
                return
            }
            if presenter.presentedViewController != nil {
                call.reject("Another view controller is already being presented", "PRESENTATION_BUSY")
                return
            }
            configurePopover?(presenter)
            presenter.present(controller, animated: true) {
                call.resolve()
            }
        }
        if let coordinator = presenter.transitionCoordinator {
            coordinator.animate(alongsideTransition: nil) { _ in
                performPresent()
            }
        } else {
            performPresent()
        }
    }

    @objc public func openBrowser(_ call: CAPPluginCall) {
        guard let urlStr = call.getString("url"),
              let url = parseSafeExternalUrl(urlStr) else {
            call.reject("Invalid external URL", "INVALID_URL")
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.reject("No active view controller")
                return
            }
            let safari = SFSafariViewController(url: url)
            safari.preferredBarTintColor = UIColor(red: 17.0 / 255.0, green: 23.0 / 255.0, blue: 34.0 / 255.0, alpha: 1.0)
            safari.preferredControlTintColor = UIColor(red: 52.0 / 255.0, green: 211.0 / 255.0, blue: 153.0 / 255.0, alpha: 1.0)
            safari.dismissButtonStyle = .close
            self.presentOnTopMost(safari, call: call)
        }
    }

    @objc public func copyToClipboard(_ call: CAPPluginCall) {
        let text = call.getString("text") ?? ""
        DispatchQueue.main.async {
            UIPasteboard.general.string = text
            call.resolve(["copied": true])
        }
    }

    fileprivate static func sniffImageMime(_ data: Data) -> (mime: String, ext: String)? {
        let count = data.count
        guard count >= 4 else { return nil }
        let bytes = [UInt8](data.prefix(16))
        if bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
            return ("image/jpeg", "jpg")
        }
        if count >= 8
            && bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47
            && bytes[4] == 0x0D && bytes[5] == 0x0A && bytes[6] == 0x1A && bytes[7] == 0x0A {
            return ("image/png", "png")
        }
        if count >= 6
            && bytes[0] == 0x47 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x38
            && (bytes[4] == 0x37 || bytes[4] == 0x39) && bytes[5] == 0x61 {
            return ("image/gif", "gif")
        }
        if count >= 12
            && bytes[0] == 0x52 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x46
            && bytes[8] == 0x57 && bytes[9] == 0x45 && bytes[10] == 0x42 && bytes[11] == 0x50 {
            return ("image/webp", "webp")
        }
        if count >= 12
            && bytes[4] == 0x66 && bytes[5] == 0x74 && bytes[6] == 0x79 && bytes[7] == 0x70 {
            let brand = String(bytes: bytes[8..<12], encoding: .ascii)?.lowercased() ?? ""
            if brand == "heic" || brand == "heix" || brand == "hevc" || brand == "hevx" {
                return ("image/heic", "heic")
            }
            if brand == "mif1" || brand == "msf1" {
                return ("image/heif", "heif")
            }
            if brand == "avif" || brand == "avis" {
                return ("image/avif", "avif")
            }
        }
        return nil
    }

    private static func resolveDownloadFilename(requested: String?, finalUrl: URL?, ext: String) -> String {
        let candidate = (requested?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false)
            ? requested
            : finalUrl?.lastPathComponent
        let sanitized = sanitizeUploadFilename(candidate, ext: ext)
        if sanitized == "upload.\(ext)" {
            return "minptt-\(Int64(Date().timeIntervalSince1970 * 1000)).\(ext)"
        }
        return sanitized
    }

    @objc public func saveImage(_ call: CAPPluginCall) {
        guard let urlStr = call.getString("url")?.trimmingCharacters(in: .whitespacesAndNewlines),
              let url = URL(string: urlStr),
              Self.isAllowedLinkPreviewUrlSyntax(url) else {
            call.reject("Invalid or blocked image URL", "INVALID_URL")
            return
        }
        let requestedFilename = call.getString("filename")

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else {
                call.reject("Plugin unavailable", "SAVE_FAILED")
                return
            }
            guard Self.validateLinkPreviewUrlAndDns(url) else {
                call.reject("Invalid or blocked image URL", "INVALID_URL")
                return
            }
            guard let delegate = self.imageDownloadDelegate else {
                call.reject("Image downloader unavailable", "SAVE_FAILED")
                return
            }

            var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
            request.httpMethod = "GET"
            request.httpShouldHandleCookies = false
            request.setValue(
                "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
                forHTTPHeaderField: "Accept"
            )
            request.setValue(
                "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
                forHTTPHeaderField: "User-Agent"
            )

            let task = self.imageDownloadSession.dataTask(with: request)
            delegate.register(
                task: task,
                maxBytes: Self.maxImageSaveBytes,
                maxRedirects: Self.maxImageSaveRedirects,
                timeoutSeconds: Self.imageSaveTimeoutSeconds
            ) { result in
                switch result {
                case .failure(let failure):
                    call.reject(failure.message, failure.code, failure.error)
                case .success(let payload):
                    let filename = Self.resolveDownloadFilename(
                        requested: requestedFilename,
                        finalUrl: payload.finalUrl ?? url,
                        ext: payload.ext
                    )
                    PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
                        guard status == .authorized || status == .limited else {
                            call.reject("Photo library add permission denied", "PERMISSION_DENIED")
                            return
                        }
                        PHPhotoLibrary.shared().performChanges({
                            let creationRequest = PHAssetCreationRequest.forAsset()
                            let options = PHAssetResourceCreationOptions()
                            options.originalFilename = filename
                            creationRequest.addResource(with: .photo, data: payload.data, options: options)
                        }) { success, error in
                            if success {
                                call.resolve(["saved": true, "filename": filename])
                            } else {
                                call.reject(
                                    error?.localizedDescription ?? "Failed to save image to Photos",
                                    "SAVE_FAILED",
                                    error
                                )
                            }
                        }
                    }
                }
            }
            task.resume()
        }
    }

    @objc public func share(_ call: CAPPluginCall) {
        let trimmedTitle = (call.getString("title") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedText = (call.getString("text") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let urlStr = call.getString("url") ?? ""

        var items: [Any] = []
        let shareText: String
        if trimmedText.isEmpty {
            shareText = trimmedTitle
        } else if trimmedTitle.isEmpty || trimmedText == trimmedTitle {
            shareText = trimmedText
        } else {
            shareText = "\(trimmedTitle)\n\(trimmedText)"
        }
        if !shareText.isEmpty {
            items.append(shareText)
        }
        if !urlStr.isEmpty, let url = parseSafeExternalUrl(urlStr) {
            items.append(url)
        }
        if items.isEmpty {
            call.reject("Nothing to share", "INVALID_ARGUMENT")
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.reject("No active view controller")
                return
            }
            let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
            self.presentOnTopMost(sheet, call: call) { presenter in
                if let popover = sheet.popoverPresentationController {
                    popover.sourceView = presenter.view
                    popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: 120, width: 1, height: 1)
                    popover.permittedArrowDirections = []
                }
            }
        }
    }

    private static let appleDeviceMarketingNames: [String: String] = [
        // iPhone 18 / Duo series (2026–2027)
        "iPhone19,2": "iPhone 18 Pro",
        "iPhone19,3": "iPhone 18 Pro Max",
        "iPhone19,4": "iPhone Duo",
        // iPhone 17 series (2025–2026)
        "iPhone18,1": "iPhone 17 Pro",
        "iPhone18,2": "iPhone 17 Pro Max",
        "iPhone18,3": "iPhone 17",
        "iPhone18,4": "iPhone Air",
        "iPhone18,5": "iPhone 17e",
        // iPhone 16 series (2024–2025)
        "iPhone17,1": "iPhone 16 Pro",
        "iPhone17,2": "iPhone 16 Pro Max",
        "iPhone17,3": "iPhone 16",
        "iPhone17,4": "iPhone 16 Plus",
        "iPhone17,5": "iPhone 16e",
        // iPhone 15 series (2023)
        "iPhone16,1": "iPhone 15 Pro",
        "iPhone16,2": "iPhone 15 Pro Max",
        "iPhone15,4": "iPhone 15",
        "iPhone15,5": "iPhone 15 Plus",
        // iPhone 14 series (2022)
        "iPhone15,2": "iPhone 14 Pro",
        "iPhone15,3": "iPhone 14 Pro Max",
        "iPhone14,7": "iPhone 14",
        "iPhone14,8": "iPhone 14 Plus",
        // iPhone SE (3rd generation, 2022)
        "iPhone14,6": "iPhone SE (3rd generation)",
        // iPhone 13 series (2021)
        "iPhone14,2": "iPhone 13 Pro",
        "iPhone14,3": "iPhone 13 Pro Max",
        "iPhone14,4": "iPhone 13 mini",
        "iPhone14,5": "iPhone 13",
        // iPhone 12 series (2020)
        "iPhone13,1": "iPhone 12 mini",
        "iPhone13,2": "iPhone 12",
        "iPhone13,3": "iPhone 12 Pro",
        "iPhone13,4": "iPhone 12 Pro Max",
        // iPhone SE (2nd generation, 2020)
        "iPhone12,8": "iPhone SE (2nd generation)",
        // iPhone 11 series (2019)
        "iPhone12,1": "iPhone 11",
        "iPhone12,3": "iPhone 11 Pro",
        "iPhone12,5": "iPhone 11 Pro Max",
        // iPhone XS / XR (2018)
        "iPhone11,2": "iPhone XS",
        "iPhone11,4": "iPhone XS Max",
        "iPhone11,6": "iPhone XS Max",
        "iPhone11,8": "iPhone XR",
        // iPhone X / 8 (2017)
        "iPhone10,1": "iPhone 8",
        "iPhone10,4": "iPhone 8",
        "iPhone10,2": "iPhone 8 Plus",
        "iPhone10,5": "iPhone 8 Plus",
        "iPhone10,3": "iPhone X",
        "iPhone10,6": "iPhone X",
        // iPad Pro M5 (2025)
        "iPad17,1": "iPad Pro 11-inch (M5)",
        "iPad17,2": "iPad Pro 11-inch (M5)",
        "iPad17,3": "iPad Pro 13-inch (M5)",
        "iPad17,4": "iPad Pro 13-inch (M5)",
        // iPad Air M4 (2026)
        "iPad16,8": "iPad Air 11-inch (M4)",
        "iPad16,9": "iPad Air 11-inch (M4)",
        "iPad16,10": "iPad Air 13-inch (M4)",
        "iPad16,11": "iPad Air 13-inch (M4)",
        // iPad Pro M4 (2024)
        "iPad16,3": "iPad Pro 11-inch (M4)",
        "iPad16,4": "iPad Pro 11-inch (M4)",
        "iPad16,5": "iPad Pro 13-inch (M4)",
        "iPad16,6": "iPad Pro 13-inch (M4)",
        // iPad mini (A17 Pro, 2024)
        "iPad16,1": "iPad mini (A17 Pro)",
        "iPad16,2": "iPad mini (A17 Pro)",
        // iPad (A16, 2025) & iPad Air M3 (2025)
        "iPad15,3": "iPad Air 11-inch (M3)",
        "iPad15,4": "iPad Air 11-inch (M3)",
        "iPad15,5": "iPad Air 13-inch (M3)",
        "iPad15,6": "iPad Air 13-inch (M3)",
        "iPad15,7": "iPad (A16)",
        "iPad15,8": "iPad (A16)",
        // iPad Air M2 (2024) & iPad Pro M2 (2022) & iPad mini (6th gen, 2021)
        "iPad14,8": "iPad Air 11-inch (M2)",
        "iPad14,9": "iPad Air 11-inch (M2)",
        "iPad14,10": "iPad Air 13-inch (M2)",
        "iPad14,11": "iPad Air 13-inch (M2)",
        "iPad14,3": "iPad Pro 11-inch (M2)",
        "iPad14,4": "iPad Pro 11-inch (M2)",
        "iPad14,5": "iPad Pro 12.9-inch (M2)",
        "iPad14,6": "iPad Pro 12.9-inch (M2)",
        "iPad14,1": "iPad mini (6th generation)",
        "iPad14,2": "iPad mini (6th generation)",
        // iPad (10th gen, 2022), iPad Air M1 (2022), iPad Pro M1 (2021), iPad Air 4 (2020)
        "iPad13,18": "iPad (10th generation)",
        "iPad13,19": "iPad (10th generation)",
        "iPad13,16": "iPad Air (M1)",
        "iPad13,17": "iPad Air (M1)",
        "iPad13,4": "iPad Pro 11-inch (M1)",
        "iPad13,5": "iPad Pro 11-inch (M1)",
        "iPad13,6": "iPad Pro 11-inch (M1)",
        "iPad13,7": "iPad Pro 11-inch (M1)",
        "iPad13,8": "iPad Pro 12.9-inch (M1)",
        "iPad13,9": "iPad Pro 12.9-inch (M1)",
        "iPad13,10": "iPad Pro 12.9-inch (M1)",
        "iPad13,11": "iPad Pro 12.9-inch (M1)",
        "iPad13,1": "iPad Air (4th generation)",
        "iPad13,2": "iPad Air (4th generation)",
        // iPad (9th gen, 2021)
        "iPad12,1": "iPad (9th generation)",
        "iPad12,2": "iPad (9th generation)"
    ]

    private static func rawMachineIdentifier() -> String {
        var systemInfo = utsname()
        uname(&systemInfo)
        let machine = withUnsafePointer(to: &systemInfo.machine) { ptr in
            ptr.withMemoryRebound(to: CChar.self, capacity: Int(_SYS_NAMELEN)) { cStr in
                String(cString: cStr)
            }
        }
        if (machine == "x86_64" || machine == "arm64" || machine == "i386"),
           let simId = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"],
           !simId.isEmpty {
            return simId
        }
        return machine
    }

    private static func marketingName(for machineId: String, fallbackModel: String) -> String {
        if let mapped = appleDeviceMarketingNames[machineId] {
            return mapped
        }
        if machineId.hasPrefix("iPhone") {
            return "iPhone"
        }
        if machineId.hasPrefix("iPad") {
            return "iPad"
        }
        if machineId.hasPrefix("iPod") {
            return "iPod touch"
        }
        return fallbackModel.isEmpty ? "iOS" : fallbackModel
    }

    @objc public func getDeviceInfo(_ call: CAPPluginCall) {
        let machineId = Self.rawMachineIdentifier()
        if let mapped = Self.appleDeviceMarketingNames[machineId] {
            call.resolve([
                "platform": "ios",
                "model": mapped,
                "machineId": machineId
            ])
            return
        }
        DispatchQueue.main.async {
            let model = Self.marketingName(for: machineId, fallbackModel: UIDevice.current.model)
            call.resolve([
                "platform": "ios",
                "model": model,
                "machineId": machineId
            ])
        }
    }

    @objc public func wsConnect(_ call: CAPPluginCall) {
        let urlStr = call.getString("url") ?? "wss://ws.ptt.cc/bbs"

        guard let url = URL(string: urlStr), isAllowedWsUrl(url) else {
            call.reject("Only wss://ws.ptt.cc URLs are permitted", "INVALID_URL")
            return
        }
        if let rawOrigin = call.getString("origin")?.trimmingCharacters(in: .whitespacesAndNewlines),
           !rawOrigin.isEmpty,
           rawOrigin.lowercased() != Self.pttWsOrigin {
            call.reject("Only https://term.ptt.cc Origin is permitted", "INVALID_URL")
            return
        }

        wsQueue.async { [weak self] in
            guard let self = self else {
                call.reject("Plugin deallocated")
                return
            }
            self.teardownSocketLocked()
            let token = self.connectionToken

            var request = URLRequest(url: url)
            request.setValue(Self.pttWsOrigin, forHTTPHeaderField: "Origin")
            request.setValue("Mozilla/5.0 (MinPtt iOS)", forHTTPHeaderField: "User-Agent")

            let cfg = URLSessionConfiguration.ephemeral
            cfg.httpCookieAcceptPolicy = .never
            cfg.httpShouldSetCookies = false
            cfg.httpCookieStorage = nil
            let opQueue = OperationQueue()
            opQueue.maxConcurrentOperationCount = 1
            let proxy = PttWebSocketDelegateProxy(owner: self)
            let session = URLSession(configuration: cfg, delegate: proxy, delegateQueue: opQueue)
            let task = session.webSocketTask(with: request)
            task.maximumMessageSize = Self.maxWsMessageBytes

            self.wsSession = session
            self.wsTask = task

            let timer = DispatchSource.makeTimerSource(queue: self.wsQueue)
            timer.schedule(deadline: .now() + Self.wsConnectTimeoutSeconds)
            timer.setEventHandler { [weak self] in
                guard let self = self, self.connectionToken == token, self.wsTask === task else { return }
                self.teardownSocketLocked()
                self.notifyListeners("wsError", data: [
                    "message": "WebSocket connect timeout",
                    "token": token
                ])
            }
            self.connectTimer = timer
            timer.resume()

            call.resolve(["token": token])
            task.resume()
        }
    }

    @objc public func wsSend(_ call: CAPPluginCall) {
        guard let b64 = call.getString("dataBase64"),
              let data = Data(base64Encoded: b64) else {
            call.reject("Invalid dataBase64", "INVALID_ARGUMENT")
            return
        }

        wsQueue.async { [weak self] in
            guard let self = self, let task = self.wsTask else {
                call.reject("WebSocket is not connected", "NOT_CONNECTED")
                return
            }
            task.send(.data(data)) { error in
                if let error = error {
                    call.reject("傳送失敗: \(error.localizedDescription)", "SEND_FAILED", error)
                } else {
                    call.resolve()
                }
            }
        }
    }

    @objc public func wsClose(_ call: CAPPluginCall) {
        wsQueue.async { [weak self] in
            self?.teardownSocketLocked()
            call.resolve()
        }
    }

    private func teardownSocketLocked() {
        connectionToken += 1
        connectTimer?.cancel()
        connectTimer = nil
        pingTimer?.cancel()
        pingTimer = nil
        pongTimer?.cancel()
        pongTimer = nil
        if let task = wsTask {
            task.cancel(with: .normalClosure, reason: nil)
            wsTask = nil
        }
        if let session = wsSession {
            session.invalidateAndCancel()
            wsSession = nil
        }
    }

    private func startPingTimerLocked(task: URLSessionWebSocketTask, token: Int) {
        pingTimer?.cancel()
        pongTimer?.cancel()
        pongTimer = nil
        let timer = DispatchSource.makeTimerSource(queue: wsQueue)
        timer.schedule(deadline: .now() + 25, repeating: 25)
        timer.setEventHandler { [weak self] in
            guard let self = self, self.connectionToken == token, self.wsTask === task else { return }
            if self.pongTimer != nil {
                return
            }
            let timeoutTimer = DispatchSource.makeTimerSource(queue: self.wsQueue)
            timeoutTimer.schedule(deadline: .now() + Self.wsPongTimeoutSeconds)
            timeoutTimer.setEventHandler { [weak self] in
                guard let self = self, self.connectionToken == token, self.wsTask === task else { return }
                self.teardownSocketLocked()
                self.notifyListeners("wsError", data: [
                    "message": "WebSocket ping timeout",
                    "token": token
                ])
            }
            self.pongTimer = timeoutTimer
            timeoutTimer.resume()

            task.sendPing { [weak self] error in
                guard let self = self else { return }
                self.wsQueue.async {
                    guard self.connectionToken == token, self.wsTask === task else { return }
                    self.pongTimer?.cancel()
                    self.pongTimer = nil
                    if let error = error {
                        self.teardownSocketLocked()
                        self.notifyListeners("wsError", data: [
                            "message": error.localizedDescription,
                            "token": token
                        ])
                    }
                }
            }
        }
        pingTimer = timer
        timer.resume()
    }

    private func scheduleReceiveLoop(task: URLSessionWebSocketTask, token: Int) {
        task.receive { [weak self] result in
            guard let self = self else { return }
            self.wsQueue.async {
                guard self.connectionToken == token, self.wsTask === task else { return }
                switch result {
                case .success(let message):
                    let rawData: Data
                    switch message {
                    case .data(let d):
                        rawData = d
                    case .string(let s):
                        rawData = Data(s.utf8)
                    @unknown default:
                        rawData = Data()
                    }
                    if rawData.count > Self.maxWsMessageBytes {
                        self.teardownSocketLocked()
                        self.notifyListeners("wsError", data: [
                            "message": "WebSocket message exceeds size limit",
                            "token": token
                        ])
                        return
                    }
                    if !rawData.isEmpty {
                        self.notifyListeners("wsMessage", data: [
                            "dataBase64": rawData.base64EncodedString(),
                            "token": token
                        ])
                    }
                    self.scheduleReceiveLoop(task: task, token: token)
                case .failure(let error):
                    // Intentional wsClose/reconnect already cleared wsTask & bumped connectionToken above.
                    // If self.wsTask === task, even NSURLErrorCancelled is an external/OS cancellation and must be surfaced.
                    self.teardownSocketLocked()
                    self.notifyListeners("wsError", data: [
                        "message": error.localizedDescription,
                        "token": token
                    ])
                }
            }
        }
    }

    fileprivate func handleWsDidOpen(webSocketTask: URLSessionWebSocketTask) {
        wsQueue.async { [weak self] in
            guard let self = self, self.wsTask === webSocketTask else { return }
            self.connectTimer?.cancel()
            self.connectTimer = nil
            let token = self.connectionToken
            self.startPingTimerLocked(task: webSocketTask, token: token)
            self.notifyListeners("wsOpen", data: ["token": token])
            self.scheduleReceiveLoop(task: webSocketTask, token: token)
        }
    }

    fileprivate func handleWsDidClose(
        webSocketTask: URLSessionWebSocketTask,
        closeCode: URLSessionWebSocketTask.CloseCode,
        reason: Data?
    ) {
        wsQueue.async { [weak self] in
            guard let self = self, self.wsTask === webSocketTask else { return }
            let token = self.connectionToken
            let reasonStr = reason.flatMap { String(data: $0, encoding: .utf8) } ?? ""
            self.teardownSocketLocked()
            self.notifyListeners("wsClose", data: [
                "code": closeCode.rawValue,
                "reason": reasonStr,
                "token": token
            ])
        }
    }

    fileprivate func handleWsDidComplete(task: URLSessionTask, error: Error?) {
        wsQueue.async { [weak self] in
            guard let self = self, self.wsTask === task else { return }
            let token = self.connectionToken
            if let error = error {
                // Intentional wsClose/reconnect clears wsTask first; surface external cancellation here.
                self.teardownSocketLocked()
                self.notifyListeners("wsError", data: [
                    "message": error.localizedDescription,
                    "token": token
                ])
            } else {
                self.teardownSocketLocked()
                self.notifyListeners("wsClose", data: [
                    "code": URLSessionWebSocketTask.CloseCode.normalClosure.rawValue,
                    "reason": "",
                    "token": token
                ])
            }
        }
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
    }
}

/// Weak delegate proxy breaking the URLSession -> delegate strong retain cycle on PttNativePlugin.
private final class PttWebSocketDelegateProxy: NSObject, URLSessionWebSocketDelegate {
    private weak var owner: PttNativePlugin?

    init(owner: PttNativePlugin) {
        self.owner = owner
        super.init()
    }

    func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didOpenWithProtocol protocol: String?
    ) {
        owner?.handleWsDidOpen(webSocketTask: webSocketTask)
    }

    func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
        reason: Data?
    ) {
        owner?.handleWsDidClose(webSocketTask: webSocketTask, closeCode: closeCode, reason: reason)
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didCompleteWithError error: Error?
    ) {
        owner?.handleWsDidComplete(task: task, error: error)
    }
}

/// Shared taskIdentifier-multiplexed delegate for https://www.ptt.cc HTTP GET calls.
/// Enforces redirect allowlist & max hops, streaming byte cap (truncate or reject),
/// per-request total deadline, caller cancellation, and Last-Modified/ETag headers
/// while reusing TLS/HTTP2 connections across calls.
private final class BoundedHttpDelegate: NSObject, URLSessionDataDelegate {
    private final class TaskState {
        let maxBytes: Int
        let truncateAtLimit: Bool
        let fallbackUrl: String
        let call: CAPPluginCall
        let onComplete: () -> Void
        var buffer = Data()
        var statusCode = 200
        var finalUrl: String
        var lastModified: String?
        var etag: String?
        var redirectCount = 0
        var receivedResponse = false
        var timeoutItem: DispatchWorkItem?

        init(
            maxBytes: Int,
            truncateAtLimit: Bool,
            fallbackUrl: String,
            call: CAPPluginCall,
            onComplete: @escaping () -> Void
        ) {
            self.maxBytes = maxBytes
            self.truncateAtLimit = truncateAtLimit
            self.fallbackUrl = fallbackUrl
            self.finalUrl = fallbackUrl
            self.call = call
            self.onComplete = onComplete
        }
    }

    private let lock = NSLock()
    private let timeoutQueue = DispatchQueue(label: "dev.cmwang.minptt.http.timeout")
    private var states: [Int: TaskState] = [:]

    func register(
        task: URLSessionDataTask,
        maxBytes: Int,
        truncateAtLimit: Bool,
        fallbackUrl: String,
        timeoutSeconds: TimeInterval,
        call: CAPPluginCall,
        onComplete: @escaping () -> Void
    ) {
        let taskId = task.taskIdentifier
        let state = TaskState(
            maxBytes: maxBytes,
            truncateAtLimit: truncateAtLimit,
            fallbackUrl: fallbackUrl,
            call: call,
            onComplete: onComplete
        )
        let timeoutItem = DispatchWorkItem { [weak self, weak task] in
            guard let self = self else { return }
            self.reject(taskId: taskId, message: "連線至 PTT 逾時", code: "REQUEST_TIMEOUT")
            task?.cancel()
        }
        state.timeoutItem = timeoutItem
        lock.lock()
        states[taskId] = state
        lock.unlock()
        timeoutQueue.asyncAfter(deadline: .now() + timeoutSeconds, execute: timeoutItem)
    }

    func cancel(task: URLSessionDataTask) {
        reject(taskId: task.taskIdentifier, message: "請求已取消", code: "REQUEST_CANCELLED")
        task.cancel()
    }

    private func takeState(for taskId: Int) -> TaskState? {
        lock.lock()
        let state = states.removeValue(forKey: taskId)
        let timeoutItem = state?.timeoutItem
        state?.timeoutItem = nil
        lock.unlock()
        timeoutItem?.cancel()
        return state
    }

    private func finishSuccess(state: TaskState) {
        state.onComplete()
        let bodyStr = state.truncateAtLimit
            ? PttNativePlugin.decodeTruncatedUtf8(state.buffer)
            : (String(data: state.buffer, encoding: .utf8) ?? String(decoding: state.buffer, as: UTF8.self))
        var result: [String: Any] = [
            "status": state.statusCode,
            "body": bodyStr,
            "url": state.finalUrl
        ]
        if let lastModified = state.lastModified, !lastModified.isEmpty {
            result["lastModified"] = lastModified
        }
        if let etag = state.etag, !etag.isEmpty {
            result["etag"] = etag
        }
        state.call.resolve(result)
    }

    private func reject(taskId: Int, message: String, code: String, error: Error? = nil) {
        guard let state = takeState(for: taskId) else { return }
        state.onComplete()
        if let error = error {
            state.call.reject(message, code, error)
        } else {
            state.call.reject(message, code)
        }
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        let taskId = task.taskIdentifier
        guard let targetUrl = request.url, PttNativePlugin.isAllowedHttpUrl(targetUrl) else {
            reject(taskId: taskId, message: "Redirect to disallowed host blocked", code: "FORBIDDEN_REDIRECT")
            task.cancel()
            completionHandler(nil)
            return
        }
        lock.lock()
        guard let state = states[taskId] else {
            lock.unlock()
            completionHandler(nil)
            return
        }
        state.redirectCount += 1
        let exceeded = state.redirectCount > PttNativePlugin.maxHttpRedirects
        lock.unlock()
        if exceeded {
            reject(taskId: taskId, message: "Too many redirects", code: "TOO_MANY_REDIRECTS")
            task.cancel()
            completionHandler(nil)
            return
        }
        var sanitized = request
        sanitized.httpShouldHandleCookies = false
        completionHandler(sanitized)
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        let taskId = dataTask.taskIdentifier
        guard let http = response as? HTTPURLResponse else {
            reject(taskId: taskId, message: "無效的 HTTP 回應", code: "INVALID_RESPONSE")
            completionHandler(.cancel)
            return
        }
        lock.lock()
        guard let state = states[taskId] else {
            lock.unlock()
            completionHandler(.cancel)
            return
        }
        state.receivedResponse = true
        state.statusCode = http.statusCode
        state.finalUrl = http.url?.absoluteString ?? state.fallbackUrl
        state.lastModified = http.value(forHTTPHeaderField: "Last-Modified")
        state.etag = http.value(forHTTPHeaderField: "ETag")
        let tooLarge = !state.truncateAtLimit && http.expectedContentLength > Int64(state.maxBytes)
        lock.unlock()
        if tooLarge {
            reject(taskId: taskId, message: "PTT 回應超過安全大小限制", code: "RESPONSE_TOO_LARGE")
            completionHandler(.cancel)
            return
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let taskId = dataTask.taskIdentifier
        var completedState: TaskState?
        var exceededLimit = false
        lock.lock()
        if let state = states[taskId] {
            if state.truncateAtLimit {
                let remaining = state.maxBytes - state.buffer.count
                if remaining > 0 {
                    state.buffer.append(data.prefix(remaining))
                }
                if state.buffer.count >= state.maxBytes {
                    completedState = states.removeValue(forKey: taskId)
                    completedState?.timeoutItem?.cancel()
                    completedState?.timeoutItem = nil
                }
            } else if state.buffer.count + data.count > state.maxBytes {
                exceededLimit = true
                completedState = states.removeValue(forKey: taskId)
                completedState?.timeoutItem?.cancel()
                completedState?.timeoutItem = nil
            } else {
                state.buffer.append(data)
            }
        }
        lock.unlock()
        if let state = completedState {
            if exceededLimit {
                state.onComplete()
                state.call.reject("PTT 回應超過安全大小限制", "RESPONSE_TOO_LARGE")
            } else {
                finishSuccess(state: state)
            }
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let state = takeState(for: task.taskIdentifier) else { return }
        if let error = error {
            state.onComplete()
            let code: String
            if PttNativePlugin.isCancelledError(error) {
                code = "REQUEST_CANCELLED"
            } else if PttNativePlugin.isTimeoutError(error) {
                code = "REQUEST_TIMEOUT"
            } else {
                code = "NETWORK_ERROR"
            }
            state.call.reject("無法連線至 PTT: \(error.localizedDescription)", code, error)
            return
        }
        if !state.receivedResponse {
            state.onComplete()
            state.call.reject("無效的 HTTP 回應", "INVALID_RESPONSE")
            return
        }
        finishSuccess(state: state)
    }
}

/// Shared taskIdentifier-multiplexed, SSRF-safe bounded HTML / direct-image fetcher for Open Graph link previews.
/// Validates DNS on every redirect hop (max 4), accepts HTML or direct image responses
/// (cancelling binary image bodies immediately without downloading), and cancels HTML
/// streams early once `maxBytes` or `</head>` is reached.
private final class LinkPreviewSessionDelegate: NSObject, URLSessionDataDelegate {
    private final class TaskState {
        let maxBytes: Int
        let maxRedirects: Int
        let fallbackUrl: String
        let call: CAPPluginCall
        var buffer = Data()
        var statusCode = 200
        var finalUrl: String
        var contentType = ""
        var redirectCount = 0
        var timeoutItem: DispatchWorkItem?

        init(maxBytes: Int, maxRedirects: Int, fallbackUrl: String, call: CAPPluginCall) {
            self.maxBytes = maxBytes
            self.maxRedirects = maxRedirects
            self.fallbackUrl = fallbackUrl
            self.finalUrl = fallbackUrl
            self.call = call
        }
    }

    private static func isDirectImageContentType(_ contentType: String) -> Bool {
        let mime = contentType
            .split(separator: ";", maxSplits: 1, omittingEmptySubsequences: false)
            .first?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased() ?? ""
        return mime == "image/jpeg"
            || mime == "image/jpg"
            || mime == "image/png"
            || mime == "image/gif"
            || mime == "image/webp"
    }

    private let lock = NSLock()
    private let timeoutQueue = DispatchQueue(label: "dev.cmwang.minptt.preview.timeout")
    private var states: [Int: TaskState] = [:]

    func register(
        task: URLSessionDataTask,
        maxBytes: Int,
        maxRedirects: Int,
        fallbackUrl: String,
        timeoutSeconds: TimeInterval,
        call: CAPPluginCall
    ) {
        let taskId = task.taskIdentifier
        let state = TaskState(
            maxBytes: maxBytes,
            maxRedirects: maxRedirects,
            fallbackUrl: fallbackUrl,
            call: call
        )
        let timeoutItem = DispatchWorkItem { [weak self, weak task] in
            guard let self = self else { return }
            self.rejectOnce(taskId: taskId, message: "Link preview request timed out", code: "REQUEST_TIMEOUT")
            task?.cancel()
        }
        state.timeoutItem = timeoutItem
        lock.lock()
        states[taskId] = state
        lock.unlock()
        timeoutQueue.asyncAfter(deadline: .now() + timeoutSeconds, execute: timeoutItem)
    }

    private func takeState(for taskId: Int) -> TaskState? {
        lock.lock()
        let state = states.removeValue(forKey: taskId)
        let timeoutItem = state?.timeoutItem
        state?.timeoutItem = nil
        lock.unlock()
        timeoutItem?.cancel()
        return state
    }

    private func rejectOnce(taskId: Int, message: String, code: String, error: Error? = nil) {
        guard let state = takeState(for: taskId) else { return }
        if let error = error {
            state.call.reject(message, code, error)
        } else {
            state.call.reject(message, code)
        }
    }

    private func finishSuccess(state: TaskState) {
        let lowerCt = state.contentType.lowercased()
        let bodyStr: String
        if lowerCt.contains("iso-8859-1") || lowerCt.contains("latin1") {
            bodyStr = String(data: state.buffer, encoding: .isoLatin1)
                ?? PttNativePlugin.decodeTruncatedUtf8(state.buffer)
        } else {
            bodyStr = PttNativePlugin.decodeTruncatedUtf8(state.buffer)
        }
        var result: [String: Any] = [
            "status": state.statusCode,
            "body": bodyStr,
            "url": state.finalUrl
        ]
        if !state.contentType.isEmpty {
            result["contentType"] = state.contentType
        }
        state.call.resolve(result)
    }

    private func hasClosingHeadTag(_ data: Data, recentBytes: Int) -> Bool {
        let windowLen = min(data.count, max(4096, recentBytes + 16))
        guard windowLen >= 7 else { return false }
        let tail = data.suffix(windowLen)
        guard let text = String(data: tail, encoding: .isoLatin1) else { return false }
        return text.range(of: "</head>", options: .caseInsensitive) != nil
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        let taskId = task.taskIdentifier
        lock.lock()
        guard let state = states[taskId] else {
            lock.unlock()
            completionHandler(nil)
            return
        }
        state.redirectCount += 1
        let exceeded = state.redirectCount > state.maxRedirects
        lock.unlock()
        if exceeded {
            rejectOnce(taskId: taskId, message: "Too many redirects", code: "TOO_MANY_REDIRECTS")
            task.cancel()
            completionHandler(nil)
            return
        }
        guard let targetUrl = request.url else {
            rejectOnce(taskId: taskId, message: "Redirect to blocked host", code: "FORBIDDEN_REDIRECT")
            task.cancel()
            completionHandler(nil)
            return
        }
        DispatchQueue.global(qos: .utility).async { [weak self, weak task] in
            guard let self = self, let task = task else {
                completionHandler(nil)
                return
            }
            guard PttNativePlugin.validateLinkPreviewUrlAndDns(targetUrl) else {
                self.rejectOnce(taskId: taskId, message: "Redirect to blocked host", code: "FORBIDDEN_REDIRECT")
                task.cancel()
                completionHandler(nil)
                return
            }
            self.lock.lock()
            let stillActive = self.states[taskId] != nil
            self.lock.unlock()
            guard stillActive else {
                completionHandler(nil)
                return
            }
            var sanitized = request
            sanitized.httpShouldHandleCookies = false
            completionHandler(sanitized)
        }
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        let taskId = dataTask.taskIdentifier
        guard let http = response as? HTTPURLResponse else {
            rejectOnce(taskId: taskId, message: "Invalid HTTP response", code: "INVALID_RESPONSE")
            completionHandler(.cancel)
            return
        }
        let statusCode = http.statusCode
        let contentType = http.value(forHTTPHeaderField: "Content-Type") ?? ""
        let lowerCt = contentType.lowercased()
        let finalUrl = http.url?.absoluteString

        lock.lock()
        guard let state = states[taskId] else {
            lock.unlock()
            completionHandler(.cancel)
            return
        }
        state.statusCode = statusCode
        state.finalUrl = finalUrl ?? state.fallbackUrl
        state.contentType = contentType
        lock.unlock()

        if Self.isDirectImageContentType(contentType) {
            if (200...299).contains(statusCode) {
                if let settled = takeState(for: taskId) {
                    finishSuccess(state: settled)
                }
            } else {
                rejectOnce(taskId: taskId, message: "HTTP \(statusCode)", code: "NETWORK_ERROR")
            }
            completionHandler(.cancel)
            return
        }
        guard lowerCt.contains("text/html") || lowerCt.contains("application/xhtml+xml") else {
            rejectOnce(taskId: taskId, message: "Unsupported Content-Type", code: "UNSUPPORTED_CONTENT_TYPE")
            completionHandler(.cancel)
            return
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let taskId = dataTask.taskIdentifier
        var completedState: TaskState?
        lock.lock()
        if let state = states[taskId] {
            let remaining = state.maxBytes - state.buffer.count
            let appendedCount = remaining > 0 ? min(remaining, data.count) : 0
            if appendedCount > 0 {
                state.buffer.append(data.prefix(appendedCount))
            }
            if state.buffer.count >= state.maxBytes || hasClosingHeadTag(state.buffer, recentBytes: appendedCount) {
                completedState = states.removeValue(forKey: taskId)
                completedState?.timeoutItem?.cancel()
                completedState?.timeoutItem = nil
            }
        }
        lock.unlock()
        if let state = completedState {
            finishSuccess(state: state)
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let state = takeState(for: task.taskIdentifier) else { return }
        if let error = error {
            let code: String
            if PttNativePlugin.isCancelledError(error) {
                code = "REQUEST_CANCELLED"
            } else if PttNativePlugin.isTimeoutError(error) {
                code = "REQUEST_TIMEOUT"
            } else {
                code = "NETWORK_ERROR"
            }
            state.call.reject("Link preview fetch failed: \(error.localizedDescription)", code, error)
        } else {
            finishSuccess(state: state)
        }
    }
}

/// Shared delegate for URL shortener & image upload requests: disables redirects and
/// enforces a strict streaming byte cap on responses instead of buffering unbounded bodies.
private final class MediaToolsSessionDelegate: NSObject, URLSessionDataDelegate {
    private final class TaskState {
        let maxBytes: Int
        let completion: (Data?, HTTPURLResponse?, Error?) -> Void
        var response: HTTPURLResponse?
        var buffer = Data()

        init(maxBytes: Int, completion: @escaping (Data?, HTTPURLResponse?, Error?) -> Void) {
            self.maxBytes = maxBytes
            self.completion = completion
        }
    }

    private let lock = NSLock()
    private var states: [Int: TaskState] = [:]

    func register(taskId: Int, maxBytes: Int, completion: @escaping (Data?, HTTPURLResponse?, Error?) -> Void) {
        lock.lock()
        states[taskId] = TaskState(maxBytes: maxBytes, completion: completion)
        lock.unlock()
    }

    func unregister(taskId: Int) {
        lock.lock()
        states.removeValue(forKey: taskId)
        lock.unlock()
    }

    private func takeState(for taskId: Int) -> TaskState? {
        lock.lock()
        let state = states.removeValue(forKey: taskId)
        lock.unlock()
        return state
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        // Do not follow redirects on third-party media upload / shortener API calls.
        completionHandler(nil)
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        let taskId = dataTask.taskIdentifier
        let http = response as? HTTPURLResponse
        var oversizedState: TaskState?
        lock.lock()
        if let state = states[taskId] {
            state.response = http
            if let http = http, http.expectedContentLength > Int64(state.maxBytes) {
                oversizedState = states.removeValue(forKey: taskId)
            }
        }
        lock.unlock()
        if let state = oversizedState {
            let err = NSError(
                domain: "MinPttMediaTools",
                code: -1,
                userInfo: [NSLocalizedDescriptionKey: "Response exceeds size limit"]
            )
            state.completion(nil, state.response, err)
            completionHandler(.cancel)
            return
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let taskId = dataTask.taskIdentifier
        var oversizedState: TaskState?
        lock.lock()
        if let state = states[taskId] {
            if state.buffer.count + data.count > state.maxBytes {
                oversizedState = states.removeValue(forKey: taskId)
            } else {
                state.buffer.append(data)
            }
        }
        lock.unlock()
        if let state = oversizedState {
            let err = NSError(
                domain: "MinPttMediaTools",
                code: -1,
                userInfo: [NSLocalizedDescriptionKey: "Response exceeds size limit"]
            )
            state.completion(nil, state.response, err)
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let state = takeState(for: task.taskIdentifier) else { return }
        if let error = error {
            state.completion(nil, state.response, error)
        } else {
            state.completion(state.buffer, state.response, nil)
        }
    }
}

/// Shared delegate for SSRF-safe, cookie-less, bounded image downloads (used by `saveImage`).
private final class ImageDownloadSessionDelegate: NSObject, URLSessionDataDelegate {
    struct DownloadPayload {
        let data: Data
        let mime: String
        let ext: String
        let finalUrl: URL?
    }

    struct DownloadFailure: Error {
        let code: String
        let message: String
        let error: Error?
    }

    private final class TaskState {
        let maxBytes: Int
        let maxRedirects: Int
        let completion: (Result<DownloadPayload, DownloadFailure>) -> Void
        var redirectCount = 0
        var resolvedMime = ""
        var resolvedExt = ""
        var needsSniff = false
        var finalUrl: URL?
        var buffer = Data()
        var timeoutItem: DispatchWorkItem?

        init(
            maxBytes: Int,
            maxRedirects: Int,
            completion: @escaping (Result<DownloadPayload, DownloadFailure>) -> Void
        ) {
            self.maxBytes = maxBytes
            self.maxRedirects = maxRedirects
            self.completion = completion
        }
    }

    private let lock = NSLock()
    private let timeoutQueue = DispatchQueue(label: "dev.cmwang.minptt.imagedownload.timeout")
    private var states: [Int: TaskState] = [:]

    func register(
        task: URLSessionDataTask,
        maxBytes: Int,
        maxRedirects: Int,
        timeoutSeconds: TimeInterval,
        completion: @escaping (Result<DownloadPayload, DownloadFailure>) -> Void
    ) {
        let taskId = task.taskIdentifier
        let state = TaskState(maxBytes: maxBytes, maxRedirects: maxRedirects, completion: completion)
        let timeoutItem = DispatchWorkItem { [weak self, weak task] in
            guard let self = self else { return }
            self.failOnce(taskId: taskId, code: "REQUEST_TIMEOUT", message: "Image download timed out")
            task?.cancel()
        }
        state.timeoutItem = timeoutItem
        lock.lock()
        states[taskId] = state
        lock.unlock()
        timeoutQueue.asyncAfter(deadline: .now() + timeoutSeconds, execute: timeoutItem)
    }

    private func takeState(for taskId: Int) -> TaskState? {
        lock.lock()
        let state = states.removeValue(forKey: taskId)
        let timeoutItem = state?.timeoutItem
        state?.timeoutItem = nil
        lock.unlock()
        timeoutItem?.cancel()
        return state
    }

    private func failOnce(taskId: Int, code: String, message: String, error: Error? = nil) {
        guard let state = takeState(for: taskId) else { return }
        state.completion(.failure(DownloadFailure(code: code, message: message, error: error)))
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        let taskId = task.taskIdentifier
        lock.lock()
        guard let state = states[taskId] else {
            lock.unlock()
            completionHandler(nil)
            return
        }
        state.redirectCount += 1
        let exceeded = state.redirectCount > state.maxRedirects
        lock.unlock()
        if exceeded {
            failOnce(taskId: taskId, code: "TOO_MANY_REDIRECTS", message: "Too many redirects")
            task.cancel()
            completionHandler(nil)
            return
        }
        guard let targetUrl = request.url else {
            failOnce(taskId: taskId, code: "FORBIDDEN_REDIRECT", message: "Redirect to blocked host")
            task.cancel()
            completionHandler(nil)
            return
        }
        DispatchQueue.global(qos: .userInitiated).async { [weak self, weak task] in
            guard let self = self, let task = task else {
                completionHandler(nil)
                return
            }
            guard PttNativePlugin.validateLinkPreviewUrlAndDns(targetUrl) else {
                self.failOnce(taskId: taskId, code: "FORBIDDEN_REDIRECT", message: "Redirect to blocked host")
                task.cancel()
                completionHandler(nil)
                return
            }
            self.lock.lock()
            let stillActive = self.states[taskId] != nil
            self.lock.unlock()
            guard stillActive else {
                completionHandler(nil)
                return
            }
            var sanitized = request
            sanitized.httpShouldHandleCookies = false
            sanitized.setValue(nil, forHTTPHeaderField: "Referer")
            sanitized.setValue(nil, forHTTPHeaderField: "Authorization")
            completionHandler(sanitized)
        }
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        let taskId = dataTask.taskIdentifier
        guard let http = response as? HTTPURLResponse else {
            failOnce(taskId: taskId, code: "INVALID_RESPONSE", message: "Invalid HTTP response")
            completionHandler(.cancel)
            return
        }
        guard (200...299).contains(http.statusCode) else {
            failOnce(taskId: taskId, code: "DOWNLOAD_FAILED", message: "HTTP \(http.statusCode)")
            completionHandler(.cancel)
            return
        }
        let rawCt = http.value(forHTTPHeaderField: "Content-Type") ?? ""
        let normalizedMime = rawCt
            .split(separator: ";", maxSplits: 1, omittingEmptySubsequences: false)
            .first?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased() ?? ""

        let matched = PttNativePlugin.savableImageMimeTypes[normalizedMime]
        let needsSniff = matched == nil && (normalizedMime.isEmpty || normalizedMime == "application/octet-stream")
        if matched == nil && !needsSniff {
            failOnce(taskId: taskId, code: "UNSUPPORTED_CONTENT_TYPE", message: "Unsupported image content type")
            completionHandler(.cancel)
            return
        }

        var oversized = false
        var active = false
        lock.lock()
        if let state = states[taskId] {
            active = true
            if http.expectedContentLength > Int64(state.maxBytes) {
                oversized = true
            } else {
                state.resolvedMime = matched?.mime ?? ""
                state.resolvedExt = matched?.ext ?? ""
                state.needsSniff = needsSniff
                state.finalUrl = http.url
                if http.expectedContentLength > 0 && http.expectedContentLength <= Int64(state.maxBytes) {
                    state.buffer.reserveCapacity(min(Int(http.expectedContentLength), 1_048_576))
                }
            }
        }
        lock.unlock()

        if !active {
            completionHandler(.cancel)
            return
        }
        if oversized {
            failOnce(taskId: taskId, code: "IMAGE_TOO_LARGE", message: "Image exceeds size limit")
            completionHandler(.cancel)
            return
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let taskId = dataTask.taskIdentifier
        var oversized = false
        lock.lock()
        if let state = states[taskId] {
            if state.buffer.count + data.count > state.maxBytes {
                oversized = true
            } else {
                state.buffer.append(data)
            }
        }
        lock.unlock()
        if oversized {
            failOnce(taskId: taskId, code: "IMAGE_TOO_LARGE", message: "Image exceeds size limit")
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let state = takeState(for: task.taskIdentifier) else { return }
        if let error = error {
            let code: String
            if PttNativePlugin.isCancelledError(error) {
                code = "REQUEST_CANCELLED"
            } else if PttNativePlugin.isTimeoutError(error) {
                code = "REQUEST_TIMEOUT"
            } else {
                code = "NETWORK_ERROR"
            }
            state.completion(.failure(DownloadFailure(code: code, message: error.localizedDescription, error: error)))
            return
        }
        guard !state.buffer.isEmpty else {
            state.completion(.failure(DownloadFailure(code: "INVALID_IMAGE_DATA", message: "Empty image response", error: nil)))
            return
        }
        guard let sniffed = PttNativePlugin.sniffImageMime(state.buffer) else {
            let code = state.needsSniff ? "UNSUPPORTED_CONTENT_TYPE" : "INVALID_IMAGE_DATA"
            let message = state.needsSniff ? "Unsupported image format" : "Invalid image data"
            state.completion(.failure(DownloadFailure(code: code, message: message, error: nil)))
            return
        }
        var mime = sniffed.mime
        var ext = sniffed.ext
        if !state.needsSniff
            && sniffed.mime == "image/heif"
            && (state.resolvedMime == "image/heic" || state.resolvedMime == "image/avif")
        {
            mime = state.resolvedMime
            ext = state.resolvedExt
        }
        state.completion(.success(DownloadPayload(data: state.buffer, mime: mime, ext: ext, finalUrl: state.finalUrl)))
    }
}
