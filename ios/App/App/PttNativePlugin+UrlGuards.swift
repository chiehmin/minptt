import Foundation

extension PttNativePlugin {
    static func isTimeoutError(_ error: Error) -> Bool {
        let nsErr = error as NSError
        return nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorTimedOut
    }

    static func isCancelledError(_ error: Error) -> Bool {
        let nsErr = error as NSError
        return nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled
    }

    /// Strips any trailing incomplete UTF-8 multi-byte sequence so truncated slices
    /// decode cleanly without mojibake or a trailing replacement character.
    static func decodeTruncatedUtf8(_ data: Data) -> String {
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

    static func isAllowedHttpUrl(_ url: URL) -> Bool {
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

    static func isBlockedIPv4(_ b0: UInt8, _ b1: UInt8, _ b2: UInt8, _ b3: UInt8) -> Bool {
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

    static func isBlockedIPv6(_ bytes: [UInt8]) -> Bool {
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

    static func isBlockedLinkPreviewHostname(_ rawHost: String) -> Bool {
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

    static func isAllowedLinkPreviewUrlSyntax(_ url: URL) -> Bool {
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

    enum DnsValidationResult {
        case allowed
        case blocked
        case networkError
        case timedOut
    }

    private static let dnsQueue = DispatchQueue(
        label: "dev.cmwang.minptt.dns",
        qos: .utility,
        attributes: .concurrent
    )
    private static let dnsTimeoutQueue = DispatchQueue(
        label: "dev.cmwang.minptt.dns.timeout",
        qos: .utility
    )
    private static let dnsLock = NSLock()
    private static var activeDnsLookups = 0
    private static let maxPreviewDnsLookups = 12
    private static let maxConcurrentDnsLookups = 16

    static func validateLinkPreviewUrlAndDns(
        _ url: URL,
        timeoutSeconds: TimeInterval,
        reserved: Bool = false,
        completion: @escaping (DnsValidationResult) -> Void
    ) {
        guard isAllowedLinkPreviewUrlSyntax(url), let rawHost = url.host,
              !rawHost.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            completion(.blocked)
            return
        }
        guard timeoutSeconds > 0 else {
            completion(.timedOut)
            return
        }
        let limit = reserved ? maxConcurrentDnsLookups : maxPreviewDnsLookups
        dnsLock.lock()
        guard activeDnsLookups < limit else {
            dnsLock.unlock()
            completion(.timedOut)
            return
        }
        activeDnsLookups += 1
        dnsLock.unlock()

        let boundedTimeout = max(0.25, timeoutSeconds)
        let settleLock = NSLock()
        var settled = false
        var timeoutItem: DispatchWorkItem?

        let finish: (DnsValidationResult) -> Void = { result in
            settleLock.lock()
            if settled {
                settleLock.unlock()
                return
            }
            settled = true
            let item = timeoutItem
            timeoutItem = nil
            settleLock.unlock()
            item?.cancel()
            completion(result)
        }

        let item = DispatchWorkItem {
            finish(.timedOut)
        }
        settleLock.lock()
        timeoutItem = item
        settleLock.unlock()
        dnsTimeoutQueue.asyncAfter(deadline: .now() + boundedTimeout, execute: item)

        dnsQueue.async {
            let result = evaluateLinkPreviewUrlAndDns(url)
            dnsLock.lock()
            activeDnsLookups = max(0, activeDnsLookups - 1)
            dnsLock.unlock()
            finish(result)
        }
    }

    static func validateLinkPreviewUrlAndDns(_ url: URL) -> Bool {
        return evaluateLinkPreviewUrlAndDns(url) == .allowed
    }

    private static func evaluateLinkPreviewUrlAndDns(_ url: URL) -> DnsValidationResult {
        guard isAllowedLinkPreviewUrlSyntax(url), let rawHost = url.host else {
            return .blocked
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
            return .networkError
        }

        var count = 0
        var cursor: UnsafeMutablePointer<addrinfo>? = first
        while let info = cursor {
            guard let sa = info.pointee.ai_addr else {
                return .blocked
            }
            let family = Int32(sa.pointee.sa_family)
            if family == AF_INET {
                let sin = UnsafeRawPointer(sa).assumingMemoryBound(to: sockaddr_in.self).pointee
                var sAddr = sin.sin_addr.s_addr
                let bytes = withUnsafeBytes(of: &sAddr) { Array($0) }
                if bytes.count != 4 || isBlockedIPv4(bytes[0], bytes[1], bytes[2], bytes[3]) {
                    return .blocked
                }
                count += 1
            } else if family == AF_INET6 {
                let sin6 = UnsafeRawPointer(sa).assumingMemoryBound(to: sockaddr_in6.self).pointee
                var addr6 = sin6.sin6_addr
                let bytes = withUnsafeBytes(of: &addr6) { Array($0) }
                if isBlockedIPv6(bytes) {
                    return .blocked
                }
                count += 1
            } else {
                return .blocked
            }
            cursor = info.pointee.ai_next
        }
        return count > 0 ? .allowed : .networkError
    }

    func isAllowedHttpUrl(_ url: URL) -> Bool {
        return Self.isAllowedHttpUrl(url)
    }

    static func hasRawUserInfo(_ rawUrl: String) -> Bool {
        let trimmed = rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let schemeRange = trimmed.range(of: "://") else {
            if trimmed.hasPrefix("//") {
                let after = trimmed.dropFirst(2)
                let endIdx = after.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) ?? after.endIndex
                return after[..<endIdx].contains("@")
            }
            return false
        }
        let after = trimmed[schemeRange.upperBound...]
        let endIdx = after.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) ?? after.endIndex
        return after[..<endIdx].contains("@")
    }

    #if DEBUG
    /// Debug-only loopback port (`1024..65535`) injected exclusively via
    /// `SIMCTL_CHILD_MINPTT_DEBUG_LOOPBACK_PORT` by `scripts/verify-ios-sim.mjs --docker-bbs`.
    /// Compiled out completely in Release builds. Never relaxes `isAllowedHttpUrl` / `isAllowedWsUrl`.
    /// Fails closed (returns `nil`) if rewriting fails while loopback mode is active.
    static func debugLoopbackPort() -> Int? {
        guard let raw = ProcessInfo.processInfo.environment["MINPTT_DEBUG_LOOPBACK_PORT"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
              let port = Int(raw),
              port >= 1024 && port <= 65535 else {
            return nil
        }
        return port
    }

    static func rewriteHttpUrlForDebugLoopback(_ url: URL) -> URL? {
        guard let port = debugLoopbackPort() else { return url }
        guard var comps = URLComponents(url: url, resolvingAgainstBaseURL: true) else {
            return nil
        }
        comps.scheme = "http"
        comps.host = "127.0.0.1"
        comps.port = port
        return comps.url
    }

    static func rewriteWsUrlForDebugLoopback(_ url: URL) -> URL? {
        guard let port = debugLoopbackPort() else { return url }
        guard var comps = URLComponents(url: url, resolvingAgainstBaseURL: true) else {
            return nil
        }
        comps.scheme = "ws"
        comps.host = "127.0.0.1"
        comps.port = port
        return comps.url
    }

    static func isAllowedDebugLoopbackRedirect(_ url: URL) -> Bool {
        guard let port = debugLoopbackPort() else { return false }
        return url.scheme?.lowercased() == "http"
            && url.host == "127.0.0.1"
            && url.port == port
            && url.user == nil
            && url.password == nil
    }

    static func restoreLogicalPttUrl(_ url: URL) -> String {
        guard isAllowedDebugLoopbackRedirect(url),
              var comps = URLComponents(url: url, resolvingAgainstBaseURL: true) else {
            return url.absoluteString
        }
        comps.scheme = "https"
        comps.host = "www.ptt.cc"
        comps.port = nil
        return comps.url?.absoluteString ?? url.absoluteString
    }
    #else
    static func rewriteHttpUrlForDebugLoopback(_ url: URL) -> URL? { return url }
    static func rewriteWsUrlForDebugLoopback(_ url: URL) -> URL? { return url }
    static func isAllowedDebugLoopbackRedirect(_ url: URL) -> Bool { return false }
    static func restoreLogicalPttUrl(_ url: URL) -> String { return url.absoluteString }
    #endif

    func isAllowedWsUrl(_ url: URL) -> Bool {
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

    func isSafeExternalUrl(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), let host = url.host, !host.isEmpty else {
            return false
        }
        return scheme == "https" || scheme == "http"
    }

    func parseSafeExternalUrl(_ rawUrl: String) -> URL? {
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

    static func isBlockedIpLiteral(_ rawHost: String) -> Bool {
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

    static func isValidReturnedHttpsUrl(_ raw: String, allowedHosts: [String]) -> Bool {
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
}
