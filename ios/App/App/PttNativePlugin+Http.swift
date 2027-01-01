import Foundation
import Capacitor

extension PttNativePlugin {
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

        guard let transportUrl = Self.rewriteHttpUrlForDebugLoopback(url) else {
            call.reject("Only https://www.ptt.cc URLs are permitted", "INVALID_URL")
            return
        }
        var request = URLRequest(
            url: transportUrl,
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

        let deadline = Date().addingTimeInterval(timeoutSeconds + 1.0)
        Self.validateLinkPreviewUrlAndDns(url, timeoutSeconds: deadline.timeIntervalSinceNow) { [weak self] dnsResult in
            guard let self = self else {
                call.reject("Plugin deallocated", "NETWORK_ERROR")
                return
            }
            switch dnsResult {
            case .blocked:
                call.reject("Blocked non-public link preview URL", "INVALID_URL")
                return
            case .networkError:
                call.reject("Link preview DNS resolution failed", "NETWORK_ERROR")
                return
            case .timedOut:
                call.reject("Link preview DNS resolution timed out", "REQUEST_TIMEOUT")
                return
            case .allowed:
                break
            }
            let remainingTimeout = deadline.timeIntervalSinceNow
            guard remainingTimeout > 0.1 else {
                call.reject("Link preview timed out", "REQUEST_TIMEOUT")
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
                timeoutSeconds: remainingTimeout,
                call: call
            )
            task.resume()
        }
    }
}

/// Shared taskIdentifier-multiplexed delegate for https://www.ptt.cc HTTP GET calls.
/// Enforces redirect allowlist & max hops, streaming byte cap (truncate or reject),
/// per-request total deadline, caller cancellation, and Last-Modified/ETag headers
/// while reusing TLS/HTTP2 connections across calls.
final class BoundedHttpDelegate: NSObject, URLSessionDataDelegate {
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
        guard let targetUrl = request.url else {
            reject(taskId: taskId, message: "Redirect to disallowed host blocked", code: "FORBIDDEN_REDIRECT")
            task.cancel()
            completionHandler(nil)
            return
        }
        if let rawLocation = response.value(forHTTPHeaderField: "Location"),
           PttNativePlugin.hasRawUserInfo(rawLocation) {
            reject(taskId: taskId, message: "Redirect to disallowed host blocked", code: "FORBIDDEN_REDIRECT")
            task.cancel()
            completionHandler(nil)
            return
        }
        let allowedPttRedirect = PttNativePlugin.isAllowedHttpUrl(targetUrl)
        let allowedLoopbackRedirect = PttNativePlugin.isAllowedDebugLoopbackRedirect(targetUrl)
        guard allowedPttRedirect || allowedLoopbackRedirect else {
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
        if allowedPttRedirect {
            guard let rewritten = PttNativePlugin.rewriteHttpUrlForDebugLoopback(targetUrl) else {
                reject(taskId: taskId, message: "Redirect to disallowed host blocked", code: "FORBIDDEN_REDIRECT")
                task.cancel()
                completionHandler(nil)
                return
            }
            sanitized.url = rewritten
        }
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
        state.finalUrl = http.url.map { PttNativePlugin.restoreLogicalPttUrl($0) } ?? state.fallbackUrl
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
final class LinkPreviewSessionDelegate: NSObject, URLSessionDataDelegate {
    private final class TaskState {
        let maxBytes: Int
        let maxRedirects: Int
        let fallbackUrl: String
        let deadline: Date
        let call: CAPPluginCall
        var buffer = Data()
        var statusCode = 200
        var finalUrl: String
        var contentType = ""
        var redirectCount = 0
        var timeoutItem: DispatchWorkItem?

        init(maxBytes: Int, maxRedirects: Int, fallbackUrl: String, deadline: Date, call: CAPPluginCall) {
            self.maxBytes = maxBytes
            self.maxRedirects = maxRedirects
            self.fallbackUrl = fallbackUrl
            self.deadline = deadline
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
            deadline: Date().addingTimeInterval(timeoutSeconds),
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
        let remainingTimeout = state.deadline.timeIntervalSinceNow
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
        PttNativePlugin.validateLinkPreviewUrlAndDns(targetUrl, timeoutSeconds: remainingTimeout) { [weak self, weak task] result in
            guard let self = self, let task = task else {
                completionHandler(nil)
                return
            }
            switch result {
            case .blocked:
                self.rejectOnce(taskId: taskId, message: "Redirect to blocked host", code: "FORBIDDEN_REDIRECT")
                task.cancel()
                completionHandler(nil)
                return
            case .networkError:
                self.rejectOnce(taskId: taskId, message: "Link preview redirect DNS resolution failed", code: "NETWORK_ERROR")
                task.cancel()
                completionHandler(nil)
                return
            case .timedOut:
                self.rejectOnce(taskId: taskId, message: "Link preview DNS resolution timed out", code: "REQUEST_TIMEOUT")
                task.cancel()
                completionHandler(nil)
                return
            case .allowed:
                break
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
