import Foundation
import Capacitor

extension PttNativePlugin {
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
        guard let transportUrl = Self.rewriteWsUrlForDebugLoopback(url) else {
            call.reject("Only wss://ws.ptt.cc URLs are permitted", "INVALID_URL")
            return
        }

        wsQueue.async { [weak self] in
            guard let self = self else {
                call.reject("Plugin deallocated")
                return
            }
            self.teardownSocketLocked()
            let token = self.connectionToken

            var request = URLRequest(url: transportUrl)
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

    func teardownSocketLocked() {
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
