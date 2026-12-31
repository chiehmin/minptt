import Foundation
import UIKit
import SafariServices
import Capacitor

extension PttNativePlugin {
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
            guard let presenter = presenter, presenter.viewIfLoaded?.window != nil else {
                call.reject("No active view controller")
                return
            }
            if presenter.isBeingDismissed || presenter.presentedViewController != nil {
                call.reject("Another view controller is already being presented", "PRESENTATION_BUSY")
                return
            }
            configurePopover?(presenter)
            presenter.present(controller, animated: true) {
                call.resolve()
            }
        }
        if let coordinator = presenter.transitionCoordinator ?? presenter.presentedViewController?.transitionCoordinator {
            coordinator.animate(alongsideTransition: nil) { context in
                if context.isCancelled {
                    call.reject("Another view controller is already being presented", "PRESENTATION_BUSY")
                    return
                }
                DispatchQueue.main.async {
                    performPresent()
                }
            }
        } else if presenter.presentedViewController?.isBeingDismissed == true {
            DispatchQueue.main.async {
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
            if let top = self.topMostViewController(),
               top is SFSafariViewController {
                call.reject("In-app browser is already open", "PRESENTATION_BUSY")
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
            if let top = self.topMostViewController(), top is UIActivityViewController {
                call.reject("Share sheet is already open", "PRESENTATION_BUSY")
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
}
