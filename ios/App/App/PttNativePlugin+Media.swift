import Foundation
import Photos
import Capacitor

extension PttNativePlugin {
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

    private struct UploadFailureDiag {
        let provider: String
        let reason: String
        let httpStatus: Int?
    }

    private static func classifyUploadError(_ error: Error) -> String {
        let nsError = error as NSError
        if nsError.domain == "MinPttMediaTools" && nsError.code == -1 {
            return "response_too_large"
        }
        if nsError.domain == NSURLErrorDomain && nsError.code == URLError.timedOut.rawValue {
            return "timeout"
        }
        return "network_error"
    }

    private static func buildUploadFailureData(
        primary: UploadFailureDiag,
        fallback: UploadFailureDiag
    ) -> PluginCallResultData {
        var data: PluginCallResultData = [
            "primaryProvider": primary.provider,
            "primaryReason": primary.reason,
            "fallbackProvider": fallback.provider,
            "fallbackReason": fallback.reason
        ]
        if let status = primary.httpStatus {
            data["primaryStatus"] = status
        }
        if let status = fallback.httpStatus {
            data["fallbackStatus"] = status
        }
        return data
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
        body.reserveCapacity(fileData.count + 1024)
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
        let maxCleanBase64Len = ((Self.maxImageUploadBytes * 4) / 3) + 64
        // Reject grossly oversized payloads before allocating a whitespace-stripped copy
        // (still allows CRLF line wrapping every 64 chars).
        if rawBase64.utf8.count > maxCleanBase64Len + (Self.maxImageUploadBytes / 24) {
            call.reject("圖片超過 10 MB 上限", "IMAGE_TOO_LARGE")
            return
        }
        let hasWhitespace = rawBase64.unicodeScalars.contains(where: { CharacterSet.whitespacesAndNewlines.contains($0) })
        let cleanedBase64: String
        if hasWhitespace {
            var filtered = String.UnicodeScalarView()
            filtered.reserveCapacity(min(rawBase64.utf8.count, maxCleanBase64Len))
            for scalar in rawBase64.unicodeScalars {
                if !CharacterSet.whitespacesAndNewlines.contains(scalar) {
                    filtered.append(scalar)
                }
            }
            cleanedBase64 = String(filtered)
        } else {
            cleanedBase64 = rawBase64
        }
        if cleanedBase64.isEmpty {
            call.reject("Empty image data", "INVALID_IMAGE_DATA")
            return
        }
        if cleanedBase64.utf8.count > maxCleanBase64Len {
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

        let tryCatbox: (UploadFailureDiag) -> Void = { [weak self] primaryDiag in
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
                let fallbackDiag: UploadFailureDiag
                if let error = error {
                    fallbackDiag = UploadFailureDiag(
                        provider: "catbox.moe",
                        reason: Self.classifyUploadError(error),
                        httpStatus: http?.statusCode
                    )
                } else if let http = http {
                    if !(200...299).contains(http.statusCode) {
                        fallbackDiag = UploadFailureDiag(
                            provider: "catbox.moe",
                            reason: "http_\(http.statusCode)",
                            httpStatus: http.statusCode
                        )
                    } else if let data = data, data.count > Self.maxMediaResponseBytes {
                        fallbackDiag = UploadFailureDiag(
                            provider: "catbox.moe",
                            reason: "response_too_large",
                            httpStatus: http.statusCode
                        )
                    } else if let data = data,
                              let text = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
                              !text.isEmpty {
                        if Self.isValidReturnedHttpsUrl(text, allowedHosts: ["catbox.moe"]) {
                            call.resolve([
                                "url": text,
                                "provider": "catbox.moe"
                            ])
                            return
                        }
                        fallbackDiag = UploadFailureDiag(
                            provider: "catbox.moe",
                            reason: "invalid_url",
                            httpStatus: http.statusCode
                        )
                    } else {
                        fallbackDiag = UploadFailureDiag(
                            provider: "catbox.moe",
                            reason: "invalid_response",
                            httpStatus: http.statusCode
                        )
                    }
                } else {
                    fallbackDiag = UploadFailureDiag(
                        provider: "catbox.moe",
                        reason: "network_error",
                        httpStatus: nil
                    )
                }
                call.reject(
                    "圖片上傳失敗，請稍後再試",
                    "UPLOAD_FAILED",
                    nil,
                    Self.buildUploadFailureData(primary: primaryDiag, fallback: fallbackDiag)
                )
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
            let primaryDiag: UploadFailureDiag
            if let error = error {
                primaryDiag = UploadFailureDiag(
                    provider: "freeimage.host",
                    reason: Self.classifyUploadError(error),
                    httpStatus: http?.statusCode
                )
            } else if let http = http {
                if !(200...299).contains(http.statusCode) {
                    primaryDiag = UploadFailureDiag(
                        provider: "freeimage.host",
                        reason: "http_\(http.statusCode)",
                        httpStatus: http.statusCode
                    )
                } else if let data = data, data.count > Self.maxMediaResponseBytes {
                    primaryDiag = UploadFailureDiag(
                        provider: "freeimage.host",
                        reason: "response_too_large",
                        httpStatus: http.statusCode
                    )
                } else if let data = data,
                          let json = try? JSONSerialization.jsonObject(with: data, options: []) as? [String: Any],
                          let statusCode = (json["status_code"] as? NSNumber)?.intValue {
                    if statusCode != 200 {
                        let reason = statusCode > 0 ? "api_\(statusCode)" : "invalid_response"
                        primaryDiag = UploadFailureDiag(
                            provider: "freeimage.host",
                            reason: reason,
                            httpStatus: http.statusCode
                        )
                    } else if let imageObj = json["image"] as? [String: Any],
                              let rawUrl = (imageObj["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                              Self.isValidReturnedHttpsUrl(rawUrl, allowedHosts: ["iili.io", "freeimage.host"]) {
                        finishUpload()
                        call.resolve([
                            "url": rawUrl,
                            "provider": "freeimage.host"
                        ])
                        return
                    } else {
                        primaryDiag = UploadFailureDiag(
                            provider: "freeimage.host",
                            reason: "invalid_url",
                            httpStatus: http.statusCode
                        )
                    }
                } else {
                    primaryDiag = UploadFailureDiag(
                        provider: "freeimage.host",
                        reason: "invalid_response",
                        httpStatus: http.statusCode
                    )
                }
            } else {
                primaryDiag = UploadFailureDiag(
                    provider: "freeimage.host",
                    reason: "network_error",
                    httpStatus: nil
                )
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
            tryCatbox(primaryDiag)
        }
        guard attachTask(primaryTask) else {
            mediaToolsDelegate?.unregister(taskId: primaryTask.taskIdentifier)
            call.reject("已取消圖片上傳", "UPLOAD_CANCELLED")
            return
        }
        startedAsync = true
        primaryTask.resume()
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

        let deadline = Date().addingTimeInterval(Self.imageSaveTimeoutSeconds)
        Self.validateLinkPreviewUrlAndDns(url, timeoutSeconds: deadline.timeIntervalSinceNow, reserved: true) { [weak self] dnsResult in
            guard let self = self else {
                call.reject("Plugin unavailable", "SAVE_FAILED")
                return
            }
            switch dnsResult {
            case .blocked:
                call.reject("Invalid or blocked image URL", "INVALID_URL")
                return
            case .networkError:
                call.reject("Image download DNS resolution failed", "NETWORK_ERROR")
                return
            case .timedOut:
                call.reject("Image download DNS resolution timed out", "REQUEST_TIMEOUT")
                return
            case .allowed:
                break
            }
            let remainingTimeout = deadline.timeIntervalSinceNow
            guard remainingTimeout > 0.1 else {
                call.reject("Image download timed out", "REQUEST_TIMEOUT")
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
                timeoutSeconds: remainingTimeout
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
}

/// Shared delegate for URL shortener & image upload requests: disables redirects and
/// enforces a strict streaming byte cap on responses instead of buffering unbounded bodies.
final class MediaToolsSessionDelegate: NSObject, URLSessionDataDelegate {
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
final class ImageDownloadSessionDelegate: NSObject, URLSessionDataDelegate {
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
        let deadline: Date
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
            deadline: Date,
            completion: @escaping (Result<DownloadPayload, DownloadFailure>) -> Void
        ) {
            self.maxBytes = maxBytes
            self.maxRedirects = maxRedirects
            self.deadline = deadline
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
        let state = TaskState(
            maxBytes: maxBytes,
            maxRedirects: maxRedirects,
            deadline: Date().addingTimeInterval(timeoutSeconds),
            completion: completion
        )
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
        let remainingTimeout = state.deadline.timeIntervalSinceNow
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
        PttNativePlugin.validateLinkPreviewUrlAndDns(targetUrl, timeoutSeconds: remainingTimeout, reserved: true) { [weak self, weak task] result in
            guard let self = self, let task = task else {
                completionHandler(nil)
                return
            }
            switch result {
            case .blocked:
                self.failOnce(taskId: taskId, code: "FORBIDDEN_REDIRECT", message: "Redirect to blocked host")
                task.cancel()
                completionHandler(nil)
                return
            case .networkError:
                self.failOnce(taskId: taskId, code: "NETWORK_ERROR", message: "Image download redirect DNS resolution failed")
                task.cancel()
                completionHandler(nil)
                return
            case .timedOut:
                self.failOnce(taskId: taskId, code: "REQUEST_TIMEOUT", message: "Image download DNS resolution timed out")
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
