import UIKit
import WebKit
import Capacitor

/// Custom Capacitor bridge controller registering MinPtt's native PttNativePlugin
/// for zero-server direct PTT HTTP and WebSocket connections on iOS, iPadOS & iPhone Duo.
@objc(AppBridgeViewController)
class AppBridgeViewController: CAPBridgeViewController {
    private var dynamicTypeUserScript: WKUserScript?
    private var scrollOffsetObservation: NSKeyValueObservation?
    private var keyboardObserversRegistered = false
    private var traitRegistrationStorage: AnyObject?
    private var lastSyncedLayoutSignature: String?
    private var lastInstalledScriptSignature: String?
    private var lastAppliedKeyboardFormatted: String?

    deinit {
        scrollOffsetObservation?.invalidate()
        scrollOffsetObservation = nil
        NotificationCenter.default.removeObserver(self)
    }

    private func preferredRootFontPx() -> CGFloat {
        // iOS default Dynamic Type .body is 17pt. Map 17pt -> 18.5px root (~1.156x)
        // to match Android WebView readability & Apple HIG body proportions while
        // respecting the user's iOS Text Size setting within safe layout bounds.
        let bodyPt = UIFont.preferredFont(forTextStyle: .body).pointSize
        return min(max(bodyPt + 1.5, 16.5), 21.0)
    }

    private func sizeClassName(_ sizeClass: UIUserInterfaceSizeClass) -> String {
        switch sizeClass {
        case .compact:
            return "compact"
        case .regular:
            return "regular"
        case .unspecified:
            return "unspecified"
        @unknown default:
            return "unspecified"
        }
    }

    private func verticalBarEdgeName() -> String {
        #if compiler(>=6.4)
        if #available(iOS 27.1, *) {
            switch traitCollection.verticalBarEdge {
            case .leading:
                return "leading"
            case .trailing:
                return "trailing"
            case .unspecified:
                return "none"
            @unknown default:
                return "none"
            }
        }
        #endif
        return "none"
    }

    private func foldDivisionMetrics() -> (axis: String, start: CGFloat, size: CGFloat) {
        #if compiler(>=6.4)
        if #available(iOS 27.1, *), isViewLoaded {
            let divisions = view.reservedRegions(kind: .division)
            if let region = divisions.first(where: { $0.isActive && ($0.frame.width > 0 || $0.frame.height > 0) }) {
                if region.frame.height >= region.frame.width {
                    return ("vertical", region.frame.minX, region.frame.width)
                }
                return ("horizontal", region.frame.minY, region.frame.height)
            }
        }
        #endif
        return ("none", 0, 0)
    }

    private func verticalBarOcclusionBottom(edge: String) -> CGFloat {
        #if compiler(>=6.4)
        if #available(iOS 27.1, *), isViewLoaded, edge != "none" {
            let bounds = view.bounds
            let occlusions = view.reservedRegions(kind: .occlusion)
            var maxBottom: CGFloat = 0
            for region in occlusions where region.isActive {
                let f = region.frame
                // Only count occlusions anchored near the active vertical bar edge in the upper half
                let onTrailing = edge == "trailing" && f.maxX >= bounds.width * 0.5
                let onLeading = edge == "leading" && f.minX <= bounds.width * 0.5
                if (onTrailing || onLeading) && f.minY < bounds.height * 0.5 {
                    maxBottom = max(maxBottom, f.maxY)
                }
            }
            return maxBottom
        }
        #endif
        return 0
    }

    private struct LayoutTraitSnapshot {
        let rootFontPx: String
        let horizontalSizeClass: String
        let verticalSizeClass: String
        let verticalBarEdge: String
        let foldAxis: String
        let foldStartPx: String
        let foldSizePx: String
        let vBarInsetPx: String
        let vBarOccBottomPx: String
        let boundsSummary: String

        var scriptSignature: String {
            "\(rootFontPx)|\(horizontalSizeClass)|\(verticalSizeClass)|\(verticalBarEdge)|\(foldAxis)|\(foldStartPx)|\(foldSizePx)|\(vBarInsetPx)|\(vBarOccBottomPx)"
        }

        var signature: String {
            "\(scriptSignature)|\(boundsSummary)"
        }
    }

    private func currentLayoutTraitSnapshot() -> LayoutTraitSnapshot {
        let px = String(format: "%.2f", preferredRootFontPx())
        let hClass = sizeClassName(traitCollection.horizontalSizeClass)
        let vClass = sizeClassName(traitCollection.verticalSizeClass)
        let vBarEdge = verticalBarEdgeName()
        let fold = foldDivisionMetrics()
        let sa = isViewLoaded ? view.safeAreaInsets : .zero
        let b = isViewLoaded ? view.bounds : .zero
        let vBarInset: CGFloat = vBarEdge == "trailing" ? sa.right : (vBarEdge == "leading" ? sa.left : 0)
        let vBarOccBottom = verticalBarOcclusionBottom(edge: vBarEdge)
        return LayoutTraitSnapshot(
            rootFontPx: px,
            horizontalSizeClass: hClass,
            verticalSizeClass: vClass,
            verticalBarEdge: vBarEdge,
            foldAxis: fold.axis,
            foldStartPx: String(format: "%.1f", fold.start),
            foldSizePx: String(format: "%.1f", fold.size),
            vBarInsetPx: String(format: "%.1f", vBarInset),
            vBarOccBottomPx: String(format: "%.1f", vBarOccBottom),
            boundsSummary: String(format: "%.0fx%.0f|%.0f,%.0f,%.0f,%.0f", b.width, b.height, sa.top, sa.right, sa.bottom, sa.left)
        )
    }

    private func layoutTraitsScriptSource(for snapshot: LayoutTraitSnapshot) -> String {
        return """
        (function() {
          var detail = {
            horizontalSizeClass: '\(snapshot.horizontalSizeClass)',
            verticalSizeClass: '\(snapshot.verticalSizeClass)',
            verticalBarEdge: '\(snapshot.verticalBarEdge)',
            foldAxis: '\(snapshot.foldAxis)',
            foldStart: \(snapshot.foldStartPx),
            foldSize: \(snapshot.foldSizePx),
            vBarInset: \(snapshot.vBarInsetPx),
            vBarOccBottom: \(snapshot.vBarOccBottomPx)
          };
          var apply = function() {
            var root = document.documentElement;
            if (!root) return false;
            root.setAttribute('data-platform', 'ios');
            root.setAttribute('data-native-keyboard', 'ios');
            root.style.setProperty('--ios-root-font-size', '\(snapshot.rootFontPx)px');
            root.setAttribute('data-ios-h-size-class', detail.horizontalSizeClass);
            root.setAttribute('data-ios-v-size-class', detail.verticalSizeClass);
            root.setAttribute('data-ios-vertical-bar-edge', detail.verticalBarEdge);
            root.setAttribute('data-ios-fold-axis', detail.foldAxis);
            root.style.setProperty('--ios-fold-start', '\(snapshot.foldStartPx)px');
            root.style.setProperty('--ios-fold-size', '\(snapshot.foldSizePx)px');
            root.style.setProperty('--ios-vbar-inset', '\(snapshot.vBarInsetPx)px');
            root.style.setProperty('--ios-vbar-occ-bottom', '\(snapshot.vBarOccBottomPx)px');
            try {
              window.dispatchEvent(new CustomEvent('minptt:ios-traits-change', { detail: detail }));
            } catch (e) {}
            return true;
          };
          if (!apply()) {
            document.addEventListener('DOMContentLoaded', apply, { once: true });
          }
        })();
        """
    }

    private func installDynamicTypeUserScript() {
        installLayoutTraitsUserScript(for: currentLayoutTraitSnapshot())
    }

    private func installLayoutTraitsUserScript(for snapshot: LayoutTraitSnapshot) {
        guard let ucc = webView?.configuration.userContentController else { return }
        let newScript = WKUserScript(
            source: layoutTraitsScriptSource(for: snapshot),
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        if let previous = dynamicTypeUserScript {
            let preserved = ucc.userScripts.filter { $0 !== previous }
            ucc.removeAllUserScripts()
            for script in preserved {
                ucc.addUserScript(script)
            }
        }
        ucc.addUserScript(newScript)
        dynamicTypeUserScript = newScript
        lastInstalledScriptSignature = snapshot.scriptSignature
    }

    private func syncLayoutTraitsToWebView(force: Bool) {
        let snapshot = currentLayoutTraitSnapshot()
        if !force && snapshot.signature == lastSyncedLayoutSignature {
            return
        }
        lastSyncedLayoutSignature = snapshot.signature
        let scriptChanged = snapshot.scriptSignature != lastInstalledScriptSignature
        if ((force && dynamicTypeUserScript == nil) || scriptChanged) {
            installLayoutTraitsUserScript(for: snapshot)
        }
        if force || scriptChanged {
            webView?.evaluateJavaScript(layoutTraitsScriptSource(for: snapshot), completionHandler: nil)
        }

        #if DEBUG
        if isViewLoaded {
            let b = view.bounds
            let sa = view.safeAreaInsets
            var occlusionDesc = "none"
            #if compiler(>=6.4)
            if #available(iOS 27.1, *) {
                let occ = view.reservedRegions(kind: .occlusion)
                if !occ.isEmpty {
                    occlusionDesc = occ.map {
                        let f = $0.frame
                        return String(format: "(%.1f,%.1f,%.1fx%.1f active=%@)", f.minX, f.minY, f.width, f.height, $0.isActive ? "1" : "0")
                    }.joined(separator: ",")
                }
            }
            #endif
            NSLog(
                "[MinPtt][iOSLayout] bounds=%.1fx%.1f safe=(t:%.1f,r:%.1f,b:%.1f,l:%.1f) h=%@ v=%@ vBar=%@ fold=%@(%.1f,%.1f) occ=%@",
                b.width, b.height,
                sa.top, sa.right, sa.bottom, sa.left,
                snapshot.horizontalSizeClass,
                snapshot.verticalSizeClass,
                snapshot.verticalBarEdge,
                snapshot.foldAxis,
                Double(snapshot.foldStartPx) ?? 0,
                Double(snapshot.foldSizePx) ?? 0,
                occlusionDesc
            )
        }
        #endif
    }

    private func registerLayoutTraitChangesIfSupported() {
        guard traitRegistrationStorage == nil else { return }
        if #available(iOS 17.0, *) {
            var traits: [UITrait] = [
                UITraitHorizontalSizeClass.self,
                UITraitVerticalSizeClass.self,
                UITraitPreferredContentSizeCategory.self,
            ]
            #if compiler(>=6.4)
            if #available(iOS 27.1, *) {
                traits.append(contentsOf: UITraitCollection.systemTraitsAffectingVerticalBarEdge)
            }
            #endif
            traitRegistrationStorage = registerForTraitChanges(traits) { (controller: AppBridgeViewController, _) in
                controller.syncLayoutTraitsToWebView(force: false)
            }
        }
    }

    private func registerKeyboardObservers() {
        guard !keyboardObserversRegistered else { return }
        keyboardObserversRegistered = true
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleKeyboardWillChangeFrame(_:)),
            name: UIResponder.keyboardWillChangeFrameNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleKeyboardWillChangeFrame(_:)),
            name: UIResponder.keyboardDidChangeFrameNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleKeyboardWillHide(_:)),
            name: UIResponder.keyboardWillHideNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleKeyboardWillHide(_:)),
            name: UIResponder.keyboardDidHideNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleSceneDidEnterBackground(_:)),
            name: UIScene.didEnterBackgroundNotification,
            object: nil
        )
    }

    @objc private func handleKeyboardWillChangeFrame(_ notification: Notification) {
        if let isLocal = notification.userInfo?[UIResponder.keyboardIsLocalUserInfoKey] as? Bool, !isLocal {
            return
        }
        guard isViewLoaded, let window = view.window else {
            return
        }
        if presentedViewController != nil {
            applyKeyboardHeightToWebView(0)
            return
        }
        guard let endFrame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else {
            return
        }
        let windowFrame = window.convert(endFrame, from: nil)
        let converted = view.convert(windowFrame, from: nil)
        let intersection = view.bounds.intersection(converted)
        // Ignore iPad floating / split / off-screen keyboards that are not docked across the bottom edge
        let isDockedBottom =
            !intersection.isNull &&
            !intersection.isEmpty &&
            view.bounds.width > 0 &&
            converted.maxY >= view.bounds.maxY - 12 &&
            intersection.width >= view.bounds.width * 0.75
        guard isDockedBottom else {
            applyKeyboardHeightToWebView(0)
            return
        }
        let rawHeight = max(0, intersection.height)
        let maxHeight = max(0, view.bounds.height * 0.75)
        let kbHeight = min(rawHeight, maxHeight)
        applyKeyboardHeightToWebView(kbHeight)
    }

    @objc private func handleKeyboardWillHide(_ notification: Notification) {
        applyKeyboardHeightToWebView(0)
    }

    @objc private func handleSceneDidEnterBackground(_ notification: Notification) {
        applyKeyboardHeightToWebView(0)
    }

    /// Clears the deduped keyboard-height cache after a WebView reload or WKWebContent recovery
    /// so the next keyboard frame always re-applies CSS variables to the fresh document.
    func resetKeyboardInsetCache() {
        lastAppliedKeyboardFormatted = nil
    }

    private func applyKeyboardHeightToWebView(_ rawHeight: CGFloat, force: Bool = false) {
        let kbHeight = rawHeight > 0.5 ? rawHeight : 0
        let formatted = kbHeight > 0 ? String(format: "%.1f", kbHeight) : "0"
        let isOpen = kbHeight > 0 ? "true" : "false"
        if !force, lastAppliedKeyboardFormatted == formatted {
            return
        }
        lastAppliedKeyboardFormatted = formatted

        webView?.scrollView.setContentOffset(.zero, animated: false)

        let script = """
        (function() {
          if (!document.documentElement) return;
          document.documentElement.setAttribute('data-native-keyboard', 'ios');
          document.documentElement.style.setProperty('--keyboard-height', '\(formatted)px');
          document.documentElement.setAttribute('data-keyboard-open', '\(isOpen)');
          window.scrollTo(0, 0);
        })();
        """
        webView?.evaluateJavaScript(script, completionHandler: nil)
    }

    override open func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(PttNativePlugin())

        // Inject iOS Dynamic Type scale, native keyboard marker & iPhone Duo layout traits at document start (zero FOUC)
        installDynamicTypeUserScript()
        syncLayoutTraitsToWebView(force: true)
        registerLayoutTraitChangesIfSupported()
        #if DEBUG
        installSimulatorBootstrapUserScriptIfNeeded()
        #endif

        // Behave like a native iOS app: never pinch-zoom, auto-zoom, or shift the outer WKWebView scroll view
        if let scrollView = webView?.scrollView {
            scrollView.bouncesZoom = false
            scrollView.minimumZoomScale = 1.0
            scrollView.maximumZoomScale = 1.0
            scrollView.pinchGestureRecognizer?.isEnabled = false
            scrollView.isScrollEnabled = false
            scrollView.bounces = false
            scrollView.contentInsetAdjustmentBehavior = .never
            scrollOffsetObservation?.invalidate()
            scrollOffsetObservation = scrollView.observe(\.contentOffset, options: [.new]) { [weak scrollView] _, change in
                guard let scrollView = scrollView, let offset = change.newValue else { return }
                if abs(offset.y) > 0.5 || abs(offset.x) > 0.5 {
                    scrollView.setContentOffset(.zero, animated: false)
                }
            }
        }

        registerKeyboardObservers()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        syncLayoutTraitsToWebView(force: false)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        syncLayoutTraitsToWebView(force: false)
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        syncLayoutTraitsToWebView(force: false)
    }

    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        coordinator.animate(alongsideTransition: { _ in
            self.syncLayoutTraitsToWebView(force: false)
        }, completion: { _ in
            self.syncLayoutTraitsToWebView(force: false)
        })
    }

    #if DEBUG
    /// Debug-only helper allowing Simulator screenshot scripts to launch
    /// specific routes/themes in iOS Simulator without altering Release builds.
    private func installSimulatorBootstrapUserScriptIfNeeded() {
        let env = ProcessInfo.processInfo.environment
        let simHash = env["MINPTT_SIM_HASH"] ?? ""
        let simTheme = env["MINPTT_SIM_THEME"] ?? ""
        let simAction = env["MINPTT_SIM_ACTION"] ?? ""
        let simFavorites = env["MINPTT_SIM_FAVORITES"] ?? ""
        guard !simHash.isEmpty || !simTheme.isEmpty || !simAction.isEmpty || !simFavorites.isEmpty else {
            return
        }
        guard let ucc = webView?.configuration.userContentController else { return }

        let payload: [String: Any] = [
            "hash": simHash,
            "theme": simTheme,
            "action": simAction,
            "favorites": simFavorites
                .split(separator: ",")
                .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                .filter { !$0.isEmpty }
        ]
        guard let jsonData = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let jsonText = String(data: jsonData, encoding: .utf8) else {
            return
        }

        let source = """
        (function() {
          var cfg = \(jsonText);
          try {
            var key = 'minptt_state_v1';
            var raw = window.localStorage.getItem(key);
            var parsed = raw ? JSON.parse(raw) : {};
            if (!parsed || typeof parsed !== 'object') parsed = {};
            if (!parsed.settings || typeof parsed.settings !== 'object') parsed.settings = {};
            if (cfg.theme) {
              parsed.settings.theme = cfg.theme;
            }
            parsed.settings.over18Confirmed = false;
            parsed.settings.autoLoadImages = true;
            if (Array.isArray(cfg.favorites) && cfg.favorites.length > 0) {
              parsed.favorites = cfg.favorites;
            }
            window.localStorage.setItem(key, JSON.stringify(parsed));
            if (cfg.theme && document.documentElement) {
              document.documentElement.setAttribute('data-theme', cfg.theme);
            }
          } catch (e) {}

          if (cfg.hash) {
            try {
              window.location.hash = cfg.hash;
            } catch (e) {}
          }

          if (cfg.action) {
            var runAction = function() {
              var tries = 0;
              var timer = window.setInterval(function() {
                tries += 1;
                if (tries > 80) {
                  window.clearInterval(timer);
                  return;
                }
                if (cfg.action === 'tab:boards' || cfg.action === 'tab:settings' || cfg.action === 'tab:hot') {
                  var labelMap = { 'tab:boards': '看板', 'tab:settings': '設定', 'tab:hot': '熱門' };
                  var wanted = labelMap[cfg.action];
                  var navBtns = document.querySelectorAll('nav button, [role="tablist"] button, button');
                  for (var i = 0; i < navBtns.length; i++) {
                    var txt = (navBtns[i].textContent || '').trim();
                    if (txt === wanted) {
                      navBtns[i].click();
                      window.clearInterval(timer);
                      return;
                    }
                  }
                } else if (cfg.action === 'boardMode:on') {
                  var btn = document.querySelector('[data-testid="reader-board-mode-toggle"], button[aria-label*="看板模式"], button[title*="看板模式"]');
                  if (btn) {
                    var pressed = btn.getAttribute('aria-pressed') === 'true' || (btn.textContent || '').indexOf('閱讀') >= 0;
                    if (!pressed) {
                      btn.click();
                    }
                    window.clearInterval(timer);
                    return;
                  }
                } else if (cfg.action === 'scrollPushes') {
                  var articleEl = document.querySelector('article');
                  if (articleEl && articleEl.parentElement && articleEl.parentElement.scrollHeight > 900) {
                    articleEl.parentElement.scrollTop = Math.min(480, Math.round(articleEl.parentElement.scrollHeight * 0.42));
                    window.clearInterval(timer);
                    return;
                  }
                }
              }, 250);
            };
            if (document.readyState === 'loading') {
              document.addEventListener('DOMContentLoaded', runAction, { once: true });
            } else {
              runAction();
            }
          }
        })();
        """

        ucc.addUserScript(
            WKUserScript(
                source: source,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            )
        )
    }
    #endif

    override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        if previousTraitCollection?.preferredContentSizeCategory != traitCollection.preferredContentSizeCategory
            || previousTraitCollection?.horizontalSizeClass != traitCollection.horizontalSizeClass
            || previousTraitCollection?.verticalSizeClass != traitCollection.verticalSizeClass
        {
            syncLayoutTraitsToWebView(force: false)
        }
    }
}
