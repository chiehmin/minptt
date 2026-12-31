import Foundation
import Security
import Capacitor

extension PttNativePlugin {
    private static func sharedKeychainBaseQuery() -> [String: Any] {
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: sharedKeychainService,
            kSecAttrAccount as String: sharedKeychainAccount
        ]
    }

    private func keychainBaseQuery() -> [String: Any] {
        return Self.sharedKeychainBaseQuery()
    }

    private static func deleteSharedKeychainVaultLocked() -> OSStatus {
        return SecItemDelete(sharedKeychainBaseQuery() as CFDictionary)
    }

    private func deleteKeychainVaultLocked() -> OSStatus {
        return Self.deleteSharedKeychainVaultLocked()
    }

    private static func isKeychainDeleteOk(_ status: OSStatus) -> Bool {
        return status == errSecSuccess || status == errSecItemNotFound
    }

    /// Run from `AppDelegate.application(_:didFinishLaunchingWithOptions:)` BEFORE
    /// `SceneDelegate` / `CAPBridgeViewController` initializes `WKWebView` (which can create
    /// `Library/WebKit/WebsiteData` prior to `PttNativePlugin.load()`).
    @discardableResult
    static func performFreshInstallKeychainCleanupBeforeWebView() -> OSStatus {
        sharedVaultLock.lock()
        defer { sharedVaultLock.unlock() }
        return ensureFreshInstallKeychainCleanupSharedLocked()
    }

    @discardableResult
    private static func ensureFreshInstallKeychainCleanupSharedLocked() -> OSStatus {
        let defaults = UserDefaults.standard
        if defaults.bool(forKey: sharedKeychainInstallSentinelKey) {
            return errSecSuccess
        }
        guard let libraryUrl = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first else {
            return errSecIO
        }
        let websiteDataUrl = libraryUrl.appendingPathComponent("WebKit/WebsiteData", isDirectory: true)
        var isDir: ObjCBool = false
        let hasExistingWebKitData =
            FileManager.default.fileExists(atPath: websiteDataUrl.path, isDirectory: &isDir) && isDir.boolValue
        let shouldCleanup = defaults.bool(forKey: sharedKeychainPendingCleanupKey) || !hasExistingWebKitData
        if shouldCleanup {
            defaults.set(true, forKey: sharedKeychainPendingCleanupKey)
            let delStatus = deleteSharedKeychainVaultLocked()
            guard isKeychainDeleteOk(delStatus) else {
                return delStatus
            }
            defaults.removeObject(forKey: sharedKeychainPendingCleanupKey)
        }
        defaults.set(true, forKey: sharedKeychainInstallSentinelKey)
        return errSecSuccess
    }

    /// Upgrade-safe reinstall cleanup: iOS preserves Keychain items across uninstalls,
    /// so on first launch (sentinel absent) wipe residual Keychain entries ONLY when
    /// `Library/WebKit/WebsiteData` does not already exist (in-place upgrades keep data).
    /// Also retries pending cleanup if Keychain was locked during `didFinishLaunching`.
    @discardableResult
    func ensureFreshInstallKeychainCleanupLocked() -> OSStatus {
        if vaultInitialized {
            return errSecSuccess
        }
        let status = Self.ensureFreshInstallKeychainCleanupSharedLocked()
        if status == errSecSuccess {
            vaultInitialized = true
        }
        return status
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
        let initStatus = ensureFreshInstallKeychainCleanupLocked()
        guard initStatus == errSecSuccess else {
            call.reject("Keychain 初始化清理失敗 (OSStatus \(initStatus))", "KEYCHAIN_ERROR")
            return
        }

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
        let initStatus = ensureFreshInstallKeychainCleanupLocked()
        guard initStatus == errSecSuccess else {
            call.reject("Keychain 初始化清理失敗 (OSStatus \(initStatus))", "KEYCHAIN_ERROR")
            return
        }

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
        let initStatus = ensureFreshInstallKeychainCleanupLocked()
        guard initStatus == errSecSuccess else {
            call.reject("Keychain 初始化清理失敗 (OSStatus \(initStatus))", "KEYCHAIN_ERROR")
            return
        }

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
        let initStatus = ensureFreshInstallKeychainCleanupLocked()
        guard initStatus == errSecSuccess else {
            call.reject("Keychain 初始化清理失敗 (OSStatus \(initStatus))", "KEYCHAIN_ERROR")
            return
        }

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
}
