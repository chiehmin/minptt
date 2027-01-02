import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { verifyDemoAssets } from './build-site.mjs';
import { isValidSnapshotData } from './generate-demo-snapshot.mjs';
import { resolveNightlyBaseVersion } from './resolve-nightly-version.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const IOS_APP_DIR = join(root, 'ios/App/App');
const ANDROID_PLUGIN_DIR = join(root, 'android/app/src/main/java/dev/cmwang/minptt');

function readIosPlugin(filename) {
  return readFileSync(join(IOS_APP_DIR, filename), 'utf8');
}

function readIosPluginAll() {
  return readdirSync(IOS_APP_DIR)
    .filter((f) => /^PttNativePlugin.*\.swift$/.test(f))
    .sort()
    .map((f) => readFileSync(join(IOS_APP_DIR, f), 'utf8'))
    .join('\n');
}

function readAndroidPlugin(filename) {
  return readFileSync(join(ANDROID_PLUGIN_DIR, filename), 'utf8');
}

function readAndroidPluginAll() {
  return readdirSync(ANDROID_PLUGIN_DIR)
    .filter((f) => /^PttNative.*\.java$/.test(f))
    .sort()
    .map((f) => readFileSync(join(ANDROID_PLUGIN_DIR, f), 'utf8'))
    .join('\n');
}

function sliceBetween(src, startMarker, endMarker, label) {
  const start = src.indexOf(startMarker);
  expect(start, `${label}: missing start marker ${startMarker}`).toBeGreaterThan(-1);
  if (endMarker === null) return src.slice(start);
  const end = src.indexOf(endMarker, start + startMarker.length);
  expect(end, `${label}: missing end marker ${endMarker}`).toBeGreaterThan(start);
  return src.slice(start, end);
}

const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.css',
  '.html',
  '.md',
  '.json',
  '.java',
  '.swift',
  '.xml',
]);

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === 'dist-server' || entry === '_site') {
      continue;
    }
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkFiles(full, out);
    } else if (TEXT_EXTENSIONS.has(extname(entry).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

describe('Native Capacitor bridge plugin registration contracts', () => {
  it('iOS SceneDelegate mounts AppBridgeViewController (not bare CAPBridgeViewController)', () => {
    const scene = readFileSync(join(root, 'ios/App/App/SceneDelegate.swift'), 'utf8');
    expect(scene).toContain('AppBridgeViewController()');
    expect(scene).not.toMatch(/rootViewController\s*=\s*CAPBridgeViewController\(\)/);
  });

  it('iOS AppDelegate disables Shake-to-Undo alerts and src/ avoids legacy document.execCommand', () => {
    const appDelegate = readFileSync(join(root, 'ios/App/App/AppDelegate.swift'), 'utf8');
    expect(appDelegate).toContain('application.applicationSupportsShakeToEdit = false');

    const srcFiles = walkFiles(join(root, 'src'));
    const execCommandOffenders = [];
    for (const file of srcFiles) {
      if (/\bexecCommand\s*\(/.test(readFileSync(file, 'utf8'))) {
        execCommandOffenders.push(file.slice(root.length + 1));
      }
    }
    expect(execCommandOffenders).toEqual([]);
  });

  it('iOS AppBridgeViewController registers PttNativePlugin, locks zoom/scroll, syncs Dynamic Type, and tracks keyboard inset', () => {
    const vc = readFileSync(join(root, 'ios/App/App/AppBridgeViewController.swift'), 'utf8');
    expect(vc).toContain('capacitorDidLoad()');
    expect(vc).toContain('registerPluginInstance(PttNativePlugin())');
    expect(vc).toContain('bouncesZoom = false');
    expect(vc).toContain('maximumZoomScale = 1.0');
    expect(vc).toContain('scrollView.isScrollEnabled = false');
    expect(vc).toContain('scrollView.bounces = false');
    expect(vc).toContain('scrollView.contentInsetAdjustmentBehavior = .never');
    expect(vc).toContain('scrollOffsetObservation');
    expect(vc).toContain('\\.contentOffset');
    expect(vc).toContain('keyboardWillChangeFrameNotification');
    expect(vc).toContain('keyboardWillHideNotification');
    expect(vc).toContain('--keyboard-height');
    expect(vc).toContain('data-keyboard-open');
    expect(vc).toContain('data-native-keyboard');
    expect(vc).toContain('preferredFont(forTextStyle: .body)');
    expect(vc).toContain('--ios-root-font-size');
    // iPhone Duo / iOS 27.1+ layout trait bridging (guarded for older Xcode compatibility)
    expect(vc).toContain('#if compiler(>=6.4)');
    expect(vc).toContain('#available(iOS 27.1, *)');
    expect(vc).toContain('traitCollection.verticalBarEdge');
    expect(vc).toContain('systemTraitsAffectingVerticalBarEdge');
    expect(vc).toContain('reservedRegions(kind: .division)');
    expect(vc).toContain('data-ios-vertical-bar-edge');
    expect(vc).toContain('data-ios-h-size-class');
    expect(vc).toContain('minptt:ios-traits-change');
  });

  it('index.css defines iOS comfortable root typography scale without altering Android default', () => {
    const css = readFileSync(join(root, 'src/index.css'), 'utf8');
    expect(css).toContain('html[data-platform="ios"]');
    expect(css).toContain('--ios-root-font-size');
  });

  it('index.html locks viewport scale for native app feel without accidental zoom-in', () => {
    const html = readFileSync(join(root, 'index.html'), 'utf8');
    expect(html).toContain('maximum-scale=1.0');
    expect(html).toContain('user-scalable=no');
  });

  it('iOS PttNativePlugin conforms to CAPBridgedPlugin with full native method parity', () => {
    const iosCore = readIosPlugin('PttNativePlugin.swift');
    expect(iosCore).toContain('CAPBridgedPlugin');
    expect(iosCore).toContain('jsName = "PttNative"');
    const plugin = readIosPluginAll();
    for (const method of [
      'httpGet',
      'cancelHttpRequest',
      'fetchLinkPreview',
      'shortenUrl',
      'uploadImage',
      'cancelUpload',
      'saveCredentials',
      'loadCredentials',
      'clearCredentials',
      'listSavedAccounts',
      'openBrowser',
      'copyToClipboard',
      'saveImage',
      'share',
      'getDeviceInfo',
      'wsConnect',
      'wsSend',
      'wsClose',
    ]) {
      expect(plugin).toContain(`name: "${method}"`);
    }
    expect(plugin).toContain('@objc public func fetchLinkPreview(');
    expect(plugin).toContain('@objc public func listSavedAccounts(');
    expect(plugin).toContain('"version": 2');
    expect(plugin).toContain('"activeUsername"');
    expect(plugin).toContain('call.getBool("deactivateOnly")');
    expect(plugin).toContain('SFSafariViewController');
    expect(plugin).toContain('kSecClassGenericPassword');
    expect(plugin).toContain('uname(&systemInfo)');
    expect(plugin).toContain('SIMULATOR_MODEL_IDENTIFIER');
    expect(plugin).toContain('"iPhone18,2": "iPhone 17 Pro Max"');
    expect(plugin).toContain('"iPhone18,1": "iPhone 17 Pro"');
    expect(plugin).toContain('"iPhone18,3": "iPhone 17"');
    expect(plugin).toContain('"iPhone18,4": "iPhone Air"');
    expect(plugin).toContain('"iPhone19,4": "iPhone Duo"');
    expect(plugin).toContain('cfg.timeoutIntervalForResource = 65');
    expect(plugin).toContain('result["lastModified"] = lastModified');
    expect(plugin).toContain('result["etag"] = etag');
  });

  it('enforces #21 Keychain/Keystore reliability, reinstall sentinel, and Android backup/D2D exclusion contracts', () => {
    const iosPlugin = readIosPluginAll();
    const iosVault = readIosPlugin('PttNativePlugin+Vault.swift');
    // deleteKeychainVaultLocked returns OSStatus and callers check errSecSuccess / errSecItemNotFound
    expect(iosVault).toContain('private func deleteKeychainVaultLocked() -> OSStatus');
    expect(iosVault).toContain('status == errSecSuccess || status == errSecItemNotFound');
    // writeCredentialVaultLocked only calls SecItemAdd on errSecItemNotFound and never calls SecItemDelete on update error
    const iosWriteVault = sliceBetween(
      iosVault,
      'private func writeCredentialVaultLocked(',
      '@objc public func saveCredentials(',
      'iosWriteVault',
    );
    expect(iosWriteVault).toContain('guard updateStatus == errSecItemNotFound else');
    expect(iosWriteVault).toContain('return updateStatus');
    expect(iosWriteVault).toContain('SecItemAdd(');
    expect(iosWriteVault).not.toContain('SecItemDelete(');
    // Upgrade-safe first-launch UserDefaults sentinel runs in AppDelegate before WKWebView init
    // and checks Library/WebKit/WebsiteData (retried in plugin.load() if Keychain was locked).
    const iosAppDelegate = readIosPlugin('AppDelegate.swift');
    expect(iosAppDelegate).toContain('PttNativePlugin.performFreshInstallKeychainCleanupBeforeWebView()');
    expect(iosPlugin).toContain('override public func load()');
    expect(iosPlugin).toContain('ensureFreshInstallKeychainCleanupLocked()');
    expect(iosVault).toContain('static func performFreshInstallKeychainCleanupBeforeWebView()');
    expect(iosVault).toContain('UserDefaults.standard');
    expect(iosVault).toContain('WebKit/WebsiteData');
    expect(iosVault).toContain('fileExists(atPath: websiteDataUrl.path, isDirectory: &isDir)');

    const androidPlugin = readAndroidPluginAll();
    const androidVault = readAndroidPlugin('PttNativeCredentialVault.java');
    // deleteSecretKeyLocked deletes KEY_ALIAS and is invoked on key invalidation / unrecoverable errors
    expect(androidVault).toContain('private void deleteSecretKeyLocked()');
    expect(androidVault).toContain('ks.deleteEntry(KEY_ALIAS)');
    expect(androidVault).toContain('UnrecoverableKeyException');
    const androidReadVault = sliceBetween(
      androidVault,
      'private CredentialVault readCredentialVaultLocked(',
      'private void writeCredentialVaultLocked(',
      'androidReadVault',
    );
    expect(androidReadVault).toContain('KeyPermanentlyInvalidatedException');
    expect(androidReadVault).toContain('InvalidKeyException');
    expect(androidReadVault).toContain('UnrecoverableKeyException');
    expect(androidReadVault).toContain('InvalidAlgorithmParameterException');
    expect(androidReadVault).toContain('encrypted.length < 16');
    expect(androidReadVault).not.toMatch(/catch\s*\([^)]*IllegalBlockSizeException/);
    expect(androidReadVault).toContain('deleteSecretKeyLocked();');
    expect(androidReadVault).not.toContain('.apply()');
    // writeCredentialVaultLocked retries once on key invalidation and uses checked .commit()
    const androidWriteVault = sliceBetween(
      androidVault,
      'private void writeCredentialVaultLocked(',
      'public void saveCredentials(',
      'androidWriteVault',
    );
    expect(androidWriteVault).toContain('deleteSecretKeyLocked();');
    expect(androidWriteVault).toContain('if (attempt > 0) throw ex;');
    expect(androidWriteVault).toContain('.commit();');
    expect(androidWriteVault).toContain('if (!committed)');
    expect(androidWriteVault).not.toContain('.apply()');
    // No SharedPreferences .apply() left anywhere in Android PttNative*.java
    expect(androidPlugin).not.toContain('.apply()');

    // Android manifest + API < 31 fullBackupContent + API 31+ dataExtractionRules exclude cloud & D2D transfer
    const manifest = readFileSync(join(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
    expect(manifest).toContain('android:allowBackup="false"');
    expect(manifest).toContain('android:fullBackupContent="@xml/backup_rules"');
    expect(manifest).toContain('android:dataExtractionRules="@xml/data_extraction_rules"');

    const backupRules = readFileSync(
      join(root, 'android/app/src/main/res/xml/backup_rules.xml'),
      'utf8',
    );
    expect(backupRules).toContain('<full-backup-content>');
    expect(backupRules).toContain('<exclude domain="root" path="." />');
    expect(backupRules).toContain('<exclude domain="sharedpref" path="." />');

    const extractionRules = readFileSync(
      join(root, 'android/app/src/main/res/xml/data_extraction_rules.xml'),
      'utf8',
    );
    expect(extractionRules).toContain('<cloud-backup>');
    expect(extractionRules).toContain('<device-transfer>');
    expect(extractionRules).toContain('<exclude domain="root" path="." />');
    expect(extractionRules).toContain('<exclude domain="sharedpref" path="." />');

    // Privacy wiki discloses all 5 third-party endpoints, installId, and iOS reinstall sentinel without vX.Y.Z stamps
    const privacyWiki = readFileSync(join(root, 'docs/wiki/Privacy-and-Security.md'), 'utf8');
    for (const token of [
      'freeimage.host',
      'catbox.moe',
      'is.gd',
      'tinyurl.com',
      'mp-edge.chiehmin18.workers.dev',
      'installId',
      'Library/WebKit/WebsiteData',
      'UserDefaults',
      'dataExtractionRules',
    ]) {
      expect(privacyWiki).toContain(token);
    }
    expect(privacyWiki).not.toMatch(/\bv\d+\.\d+\.\d+\b/);
  });

  it('enforces #22 native HTTP cancellation, streaming delegates, UTF-8 decoding, and WS/URL hardening contracts', () => {
    const pttNativeTs = readFileSync(join(root, 'src/native/pttNative.ts'), 'utf8');
    expect(pttNativeTs).toContain('requestId?: string');
    expect(pttNativeTs).toContain('cancelHttpRequest(options: { requestId: string }): Promise<void>');
    expect(pttNativeTs).toContain('export function cancelNativeHttpRequest(requestId: string): void');

    const iosPlugin = readIosPluginAll();
    const iosHttp = readIosPlugin('PttNativePlugin+Http.swift');
    const iosWs = readIosPlugin('PttNativePlugin+WebSocket.swift');
    expect(iosPlugin).toContain('name: "cancelHttpRequest"');
    expect(iosHttp).toContain('@objc public func cancelHttpRequest(');
    expect(iosPlugin).toContain('var activeHttpTasks: [String: URLSessionDataTask]');
    expect(iosPlugin).toContain('let linkPreviewSession: URLSession');
    expect(iosPlugin).not.toContain('public let linkPreviewSession: URLSession');
    expect(iosPlugin).toContain('class MediaToolsSessionDelegate: NSObject, URLSessionDataDelegate');
    expect(iosPlugin).toContain('maxHttpRedirects = 5');
    expect(iosPlugin).toContain('decodeTruncatedUtf8(');
    // Shared URLSession delegates multiplexed by taskIdentifier (no per-call finishTasksAndInvalidate)
    expect(iosPlugin).toContain('task.taskIdentifier');
    expect(iosPlugin).not.toContain('finishTasksAndInvalidate()');
    // UTF-8 branch in fetchLinkPreview no longer falls back to .isoLatin1 on non-Latin1 responses
    const iosPreviewDelegate = sliceBetween(
      iosHttp,
      'class LinkPreviewSessionDelegate:',
      null,
      'iosPreviewDelegate',
    );
    expect(iosPreviewDelegate).not.toContain('String(data: buffer, encoding: .utf8)');
    expect(iosPreviewDelegate).toContain('PttNativePlugin.decodeTruncatedUtf8(state.buffer)');
    // iOS WS lifecycle: pong timeout, max message cap, strict Origin, no swallowing NSURLErrorCancelled when wsTask === task
    expect(iosPlugin).toContain('var pongTimer: DispatchSourceTimer?');
    expect(iosPlugin).not.toContain('public var pongTimer: DispatchSourceTimer?');
    expect(iosPlugin).toContain('wsPongTimeoutSeconds');
    expect(iosWs).toContain('WebSocket ping timeout');
    expect(iosPlugin).toContain('maxWsMessageBytes = 1024 * 1024');
    expect(iosPlugin).toContain('pttWsOrigin = "https://term.ptt.cc"');
    expect(iosWs).toContain('request.setValue(Self.pttWsOrigin, forHTTPHeaderField: "Origin")');
    const iosWsSection = sliceBetween(
      iosWs,
      'private func startPingTimerLocked(',
      'private final class PttWebSocketDelegateProxy',
      'iosWsSection',
    ).replace(/^\s*\/\/.*$/gm, '');
    expect(iosWsSection).not.toContain('NSURLErrorCancelled');
    // Port 443 + userinfo guards
    expect(iosPlugin).toContain('url.user == nil && url.password == nil');
    expect(iosPlugin).toContain('if let port = url.port, port != 443');
    // Unified native error codes
    for (const code of ['REQUEST_CANCELLED', 'REQUEST_TIMEOUT', 'INVALID_URL', 'NETWORK_ERROR']) {
      expect(iosPlugin).toContain(`"${code}"`);
    }

    const androidPlugin = readAndroidPluginAll();
    const androidGuards = readAndroidPlugin('PttNativeUrlGuards.java');
    const androidHttp = readAndroidPlugin('PttNativeHttpManager.java');
    expect(androidPlugin).toContain('public void cancelHttpRequest(PluginCall call)');
    expect(androidHttp).toContain('ConcurrentHashMap<String, Call>');
    expect(androidHttp).toContain('dispatcher.setMaxRequests(64)');
    expect(androidHttp).toContain('dispatcher.setMaxRequestsPerHost(16)');
    expect(androidHttp).toContain('.callTimeout(15, TimeUnit.SECONDS)');
    expect(androidPlugin).toContain('cancelAllActiveHttpCalls()');
    expect(androidPlugin).toContain('public void load()');
    // ExposedByteArrayOutputStream avoids O(N^2) out.toByteArray() inside readBoundedHtmlBytes loop
    expect(androidGuards).toContain('class ExposedByteArrayOutputStream extends ByteArrayOutputStream');
    const androidReadHtml = sliceBetween(
      androidGuards,
      'static byte[] readBoundedHtmlBytes(',
      'static boolean isAllowedWsUrl(',
      'androidReadHtml',
    );
    expect(androidReadHtml).toContain('ExposedByteArrayOutputStream');
    expect(androidReadHtml).toContain('out.buffer(), out.size(), read');
    expect((androidReadHtml.match(/out\.toByteArray\(\)/g) ?? [])).toHaveLength(1);
    // Media clients disable redirects
    const androidShortenClient = sliceBetween(
      androidHttp,
      'MEDIA_SHORTEN_CLIENT =',
      'MEDIA_UPLOAD_CLIENT =',
      'androidShortenClient',
    );
    expect(androidShortenClient).toContain('.followRedirects(false)');
    expect(androidShortenClient).toContain('.followSslRedirects(false)');
    const androidUploadClient = sliceBetween(
      androidHttp,
      'MEDIA_UPLOAD_CLIENT =',
      'private final ConcurrentHashMap<String, Call>',
      'androidUploadClient',
    );
    expect(androidUploadClient).toContain('.followRedirects(false)');
    expect(androidUploadClient).toContain('.followSslRedirects(false)');
    // Dynamic header setting wrapped in IllegalArgumentException catch
    expect(androidPlugin).toContain('catch (IllegalArgumentException ex)');
    // Port 443 + userinfo guards
    expect(androidPlugin).toContain('url.port() == 443');
    expect(androidPlugin).toContain('url.username().isEmpty()');
    expect(androidPlugin).toContain('url.password().isEmpty()');
    expect(androidPlugin).toContain('uri.getRawUserInfo() == null');
    expect(androidPlugin).toContain('(port == -1 || port == 443)');
    // Strict Origin lock, delayed cancel() after close(), and 1 MiB incoming message cap
    expect(androidPlugin).toContain('PTT_WS_ORIGIN = "https://term.ptt.cc"');
    expect(androidPlugin).toContain('.header("Origin", PTT_WS_ORIGIN)');
    expect(androidPlugin).toContain('WS_CLOSE_CANCEL_DELAY_MS = 1500L');
    expect(androidPlugin).toContain('closeSocketWithCancelFallback(');
    expect(androidPlugin).toContain('MAX_WS_MESSAGE_BYTES = 1024 * 1024');
    // Unified native error codes
    for (const code of ['REQUEST_CANCELLED', 'REQUEST_TIMEOUT', 'INVALID_URL', 'NETWORK_ERROR']) {
      expect(androidPlugin).toContain(`"${code}"`);
    }
  });

  it('Android PttNativePlugin implements full native method parity with Keystore & Custom Tabs', () => {
    const facade = readAndroidPlugin('PttNativePlugin.java');
    expect(facade).toContain('@CapacitorPlugin(name = "PttNative")');
    for (const method of [
      'public void httpGet',
      'public void cancelHttpRequest',
      'public void fetchLinkPreview',
      'public void shortenUrl',
      'public void uploadImage',
      'public void cancelUpload',
      'public void saveCredentials',
      'public void loadCredentials',
      'public void clearCredentials',
      'public void listSavedAccounts',
      'public void openBrowser',
      'public void copyToClipboard',
      'public void saveImage',
      'public void share',
      'public void getDeviceInfo',
      'public void wsConnect',
      'public void wsSend',
      'public void wsClose',
    ]) {
      expect(facade).toContain(method);
    }
    const plugin = readAndroidPluginAll();
    expect(plugin).toContain('payload.put("version", 2)');
    expect(plugin).toContain('"activeUsername"');
    expect(plugin).toContain('call.getBoolean("deactivateOnly", false)');
    expect(plugin).toContain('AndroidKeyStore');
    expect(plugin).toContain('CustomTabsIntent');
    expect(plugin).toContain('Build.MANUFACTURER');
    expect(plugin).toContain('Build.MODEL');
    expect(plugin).toContain('out.put("lastModified", lastModified)');
    expect(plugin).toContain('out.put("etag", etag)');
    expect(plugin).toContain('Math.min(timeoutMs, 12000)');
  });

  it('Android MainActivity registers PttNativePlugin before super.onCreate', () => {
    const main = readFileSync(
      join(root, 'android/app/src/main/java/dev/cmwang/minptt/MainActivity.java'),
      'utf8',
    );
    const regIdx = main.indexOf('registerPlugin(PttNativePlugin.class)');
    const superIdx = main.indexOf('super.onCreate');
    expect(regIdx).toBeGreaterThan(-1);
    expect(superIdx).toBeGreaterThan(regIdx);
  });

  it('App.tsx handles Android backButton on a stable mount listener with double-back-to-exit guard', () => {
    const app = readFileSync(join(root, 'src/App.tsx'), 'utf8');
    expect(app).toContain("CapApp.addListener('backButton'");
    expect(app).toContain('EXIT_BACK_CONFIRM_WINDOW_MS = 2000');
    expect(app).toContain("EXIT_BACK_PROMPT_MESSAGE = '再返回一次即可退出'");
    const appWithoutLineComments = app.replace(/^\s*\/\/.*$/gm, '');
    const exitMatches = appWithoutLineComments.match(/CapApp\.exitApp\s*\(/g) ?? [];
    expect(exitMatches).toHaveLength(1);
  });

  it('Android manifest & App.tsx support PTT web deep links and guard openBrowser against self-loop', () => {
    const manifest = readFileSync(
      join(root, 'android/app/src/main/AndroidManifest.xml'),
      'utf8',
    );
    expect(manifest).toContain('android.intent.action.VIEW');
    expect(manifest).toContain('android.intent.category.DEFAULT');
    expect(manifest).toContain('android.intent.category.BROWSABLE');
    expect(manifest).toContain('android:host="www.ptt.cc"');
    expect(manifest).toContain('android:host="ptt.cc"');
    expect(manifest).toContain('android:pathPrefix="/bbs/"');
    expect(manifest).toContain('android:path="/ask/over18"');
    expect(manifest).toContain('android:path="/ask/over18/"');
    expect(manifest).not.toContain('android:pathPrefix="/ask/over18"');
    expect(manifest).toContain('<queries>');
    expect(manifest).toContain('android.support.customtabs.action.CustomTabsService');

    const mainActivity = readFileSync(
      join(root, 'android/app/src/main/java/dev/cmwang/minptt/MainActivity.java'),
      'utf8',
    );
    expect(mainActivity).toContain('FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY');

    const systemHelper = readAndroidPlugin('PttNativeSystemHelper.java');
    expect(systemHelper).toContain('CustomTabsClient.getPackageName');
    expect(systemHelper).toContain('resolveExternalBrowserPackages');
    expect(systemHelper).toContain('customTabsIntent.intent.setPackage');
    expect(systemHelper).toContain('NO_BROWSER');
    expect(systemHelper).toContain('com.android.intentresolver');
    expect(systemHelper).toContain('MATCH_DEFAULT_ONLY');
    expect(systemHelper).toContain('DomainVerificationManager');
    expect(systemHelper).toContain('ACTION_APP_OPEN_BY_DEFAULT_SETTINGS');
    expect(systemHelper).toContain('ACTION_APPLICATION_DETAILS_SETTINGS');

    const androidEntry = readAndroidPlugin('PttNativePlugin.java');
    expect(androidEntry).toContain('public void getAppLinkStatus(PluginCall call)');
    expect(androidEntry).toContain('public void openAppLinkSettings(PluginCall call)');

    const settingsPanel = readFileSync(
      join(root, 'src/components/Settings/SettingsPanel.tsx'),
      'utf8',
    );
    expect(settingsPanel).toContain('settings-android-app-links');
    expect(settingsPanel).toContain('openAndroidAppLinkSettings');

    const app = readFileSync(join(root, 'src/App.tsx'), 'utf8');
    expect(app).toContain("CapApp.addListener('appUrlOpen'");
    expect(app).toContain('CapApp.getLaunchUrl');
    expect(app).toContain('parsePttDeepLinkUrl');
  });

  it('enforces native redirect host allowlist, backup hardening, and safe WS/VC handling', () => {
    const androidPlugin = readAndroidPluginAll();
    const androidWs = readAndroidPlugin('PttNativeWebSocketManager.java');
    expect(androidPlugin).toContain('.followRedirects(false)');
    expect(androidPlugin).toContain('.followSslRedirects(false)');
    expect(androidPlugin).toContain('isAllowedHttpUrl(nextUrl)');
    expect(androidPlugin).toContain('KeyPermanentlyInvalidatedException');
    expect(androidPlugin).toContain('AEADBadTagException');
    expect(androidPlugin).toContain('httpCall.cancel();');
    expect(androidPlugin).toContain('boolean sent = socket.send(');
    // Android WebSocket connectionToken + activeSocket + single-thread event executor + C2 parity contract
    const androidWsConnect = sliceBetween(
      androidWs,
      'public void wsConnect(',
      'public void wsSend(',
      'androidWsConnect',
    );
    expect(androidWsConnect).toContain('synchronized (wsLock)');
    expect(androidWsConnect).toContain('oldSocket = activeSocket;');
    expect(androidWsConnect).toContain('token = ++connectionToken;');
    expect(androidWsConnect).toContain('activeSocket = ws;');
    expect(androidWsConnect).toContain('if (connectionToken != token || terminated[0]) return;');
    expect(androidWsConnect).toContain('if (bytes.size() == 0)');
    expect(androidWsConnect).toContain('if (text.isEmpty())');
    expect(androidWsConnect).toContain('sanitizeWsCloseCode(code)');
    expect(androidWsConnect).toContain('emitWsEventLocked("wsOpen"');
    expect(androidWsConnect).toContain('emitWsEventLocked("wsMessage"');
    expect(androidWsConnect).toContain('emitWsEventLocked("wsClose"');
    expect(androidWsConnect).toContain('emitWsEventLocked("wsError"');
    expect(androidWsConnect).toContain('result.put("token", token);');
    expect(androidWsConnect).toContain('call.resolve(result);');
    expect(androidPlugin).toContain('private final ExecutorService wsEventExecutor = Executors.newSingleThreadExecutor(');
    expect(androidPlugin).toContain('payload.put("token", token);');
    expect(androidPlugin).toContain('wsEventExecutor.execute(');
    expect(androidPlugin).toContain('wsEventExecutor.shutdownNow();');
    expect(androidPlugin).toContain('private static int sanitizeWsCloseCode(int code)');
    const androidWsSend = sliceBetween(
      androidWs,
      'public void wsSend(',
      'public void wsClose(',
      'androidWsSend',
    );
    expect(androidWsSend).toContain('socket = activeSocket;');
    expect(androidWsSend).toContain('"NOT_CONNECTED"');
    expect(androidWsSend).toContain('"SEND_FAILED"');

    const manifest = readFileSync(
      join(root, 'android/app/src/main/AndroidManifest.xml'),
      'utf8',
    );
    expect(manifest).toContain('android:allowBackup="false"');

    const iosPlugin = readIosPluginAll();
    const iosWs = readIosPlugin('PttNativePlugin+WebSocket.swift');
    expect(iosPlugin).toContain('willPerformHTTPRedirection');
    expect(iosPlugin).toContain('PttNativePlugin.isAllowedHttpUrl(targetUrl)');
    expect(iosPlugin).toContain('topMostViewController()');
    expect(iosWs).toContain('task.sendPing { [weak self] error in');
    // iOS WebSocket delegate proxy + wsOpen-before-receive + didCompleteWithError contract
    expect(iosWs).toContain('class PttWebSocketDelegateProxy: NSObject, URLSessionWebSocketDelegate');
    expect(iosWs).toContain('didOpenWithProtocol protocol: String?');
    expect(iosWs).toContain('didCloseWith closeCode: URLSessionWebSocketTask.CloseCode');
    expect(iosWs).toContain('didCompleteWithError error: Error?');
    expect(iosWs).toContain('owner?.handleWsDidOpen(webSocketTask: webSocketTask)');
    expect(iosWs).toContain('owner?.handleWsDidClose(webSocketTask: webSocketTask, closeCode: closeCode, reason: reason)');
    expect(iosWs).toContain('owner?.handleWsDidComplete(task: task, error: error)');
    const iosHandleOpen = sliceBetween(
      iosWs,
      'fileprivate func handleWsDidOpen(',
      'fileprivate func handleWsDidClose(',
      'iosHandleOpen',
    );
    const openNotifyIdx = iosHandleOpen.indexOf('self.notifyListeners("wsOpen"');
    const receiveLoopIdx = iosHandleOpen.indexOf('self.scheduleReceiveLoop(');
    expect(openNotifyIdx).toBeGreaterThan(-1);
    expect(receiveLoopIdx).toBeGreaterThan(openNotifyIdx);
    const iosWsSend = sliceBetween(
      iosWs,
      '@objc public func wsSend(',
      '@objc public func wsClose(',
      'iosWsSend',
    );
    expect(iosWsSend).toContain('let task = self.wsTask');
    expect(iosWsSend).toContain('"NOT_CONNECTED"');
    expect(iosWsSend).toContain('"SEND_FAILED"');
    const iosTeardown = sliceBetween(
      iosWs,
      'func teardownSocketLocked()',
      'private func startPingTimerLocked(',
      'iosTeardown',
    );
    expect(iosTeardown).toContain('connectionToken += 1');
    expect(iosTeardown).toContain('connectTimer?.cancel()');
    const iosWsConnect = sliceBetween(
      iosWs,
      '@objc public func wsConnect(',
      '@objc public func wsSend(',
      'iosWsConnect',
    );
    expect(iosPlugin).toContain('wsConnectTimeoutSeconds: TimeInterval = 12');
    expect(iosPlugin).toContain('var connectTimer: DispatchSourceTimer?');
    expect(iosPlugin).not.toContain('public var connectTimer: DispatchSourceTimer?');
    expect(iosWsConnect).toContain('Self.wsConnectTimeoutSeconds');
    expect(iosWsConnect).toContain('WebSocket connect timeout');
    expect(iosWsConnect).not.toContain('timeoutIntervalForRequest');
    const iosResolveIdx = iosWsConnect.indexOf('call.resolve(["token": token])');
    const iosResumeIdx = iosWsConnect.indexOf('task.resume()');
    expect(iosResolveIdx).toBeGreaterThan(-1);
    expect(iosResumeIdx).toBeGreaterThan(iosResolveIdx);
    expect(iosHandleOpen).toContain('self.connectTimer?.cancel()');
    expect(iosHandleOpen).toContain('self.notifyListeners("wsOpen", data: ["token": token])');
    const iosHandleClose = sliceBetween(
      iosWs,
      'fileprivate func handleWsDidClose(',
      'fileprivate func handleWsDidComplete(',
      'iosHandleClose',
    );
    expect(iosHandleClose.indexOf('let token = self.connectionToken')).toBeLessThan(
      iosHandleClose.indexOf('self.teardownSocketLocked()'),
    );
    expect(iosHandleClose).toContain('"token": token');
    const iosHandleComplete = sliceBetween(
      iosWs,
      'fileprivate func handleWsDidComplete(',
      'private final class PttWebSocketDelegateProxy',
      'iosHandleComplete',
    );
    expect(iosHandleComplete.indexOf('let token = self.connectionToken')).toBeLessThan(
      iosHandleComplete.indexOf('self.teardownSocketLocked()'),
    );
    expect(iosHandleComplete).toContain('"token": token');

    // C3: SettingsPanel and PttBbsSession share normalizeCustomWsUrl for minptt_ws_url validation
    const sessionSrc = readFileSync(join(root, 'src/bbs/session.ts'), 'utf8');
    const settingsSrc = readFileSync(join(root, 'src/components/Settings/SettingsPanel.tsx'), 'utf8');
    expect(sessionSrc).toContain('normalizeCustomWsUrl');
    expect(settingsSrc).toContain('normalizeCustomWsUrl');

    // Native smoke harness is strictly gated behind build-time VITE_NATIVE_SMOKE === '1'
    const mainSrc = readFileSync(join(root, 'src/main.tsx'), 'utf8');
    expect(mainSrc).toContain("if (import.meta.env.VITE_NATIVE_SMOKE === '1')");
    expect(mainSrc).toContain("import('./lib/nativeSmoke')");
    expect(mainSrc).not.toMatch(/^import\s+.*nativeSmoke/m);
    const demoModeSrc = readFileSync(join(root, 'src/lib/demoMode.ts'), 'utf8');
    expect(demoModeSrc).toContain("import.meta.env.VITE_NATIVE_SMOKE === '1'");

    // Release workflows and shared store actions must NEVER enable VITE_NATIVE_SMOKE, and the
    // dedicated native-verify workflow must never upload binary APK/IPA/AAB/APP artifacts.
    for (const relPath of [
      '.github/workflows/mobile.yml',
      '.github/workflows/testflight-nightly.yml',
      '.github/workflows/playstore-nightly.yml',
      '.github/workflows/pages.yml',
      '.github/actions/export-appstore-ipa/action.yml',
    ]) {
      expect(readFileSync(join(root, relPath), 'utf8'), `${relPath} must not reference VITE_NATIVE_SMOKE`).not.toContain('VITE_NATIVE_SMOKE');
    }
    const nativeVerifyWf = readFileSync(join(root, '.github/workflows/native-verify.yml'), 'utf8');
    expect(nativeVerifyWf).toContain('contents: read');
    expect(nativeVerifyWf).not.toMatch(/\.(?:apk|ipa|aab|app)\b/i);

    expect(androidPlugin).toContain('public void setSystemBarBackground(PluginCall call)');
    expect(androidPlugin).toContain('getDecorView().setBackgroundColor(color)');
    const androidStyles = readFileSync(
      join(root, 'android/app/src/main/res/values/styles.xml'),
      'utf8',
    );
    expect(androidStyles).toContain('<item name="android:windowBackground">#0b0f17</item>');

    // Release Android manifest keeps cleartext disabled; loopback-only config lives strictly under src/debug/
    expect(manifest).not.toContain('usesCleartextTraffic');
    expect(manifest).not.toContain('networkSecurityConfig');
    const debugNetCfg = readFileSync(
      join(root, 'android/app/src/debug/res/xml/network_security_config_debug.xml'),
      'utf8',
    );
    expect(debugNetCfg).toContain('>127.0.0.1<');
    expect(debugNetCfg).toContain('>localhost<');
    expect(debugNetCfg).not.toContain('base-config');

    // Native --live-bbs guard shares src/bbs/liveGuard.ts, blocks CI, and caps at 1 device per run
    const liveGuardBridge = readFileSync(join(root, 'scripts/lib/native-live-guard.mjs'), 'utf8');
    expect(liveGuardBridge).toContain("import('../../src/bbs/liveGuard.ts')");
    expect(liveGuardBridge).toContain('if (process.env.CI)');
    expect(liveGuardBridge).toContain('if (deviceCount !== 1)');
    expect(liveGuardBridge).toContain('guard.acquireLiveRunLock()');
    expect(liveGuardBridge).toContain('guard.checkLiveCooldown(');
    expect(liveGuardBridge).toContain('guard.recordLiveRunStart()');
    expect(liveGuardBridge).toContain('guard.recordLiveRunBlocked(');

    const iosVc = readFileSync(join(root, 'ios/App/App/AppBridgeViewController.swift'), 'utf8');
    expect(iosVc).toContain('if (!document.documentElement)');
    expect(iosVc).toContain('installDynamicTypeUserScript()');

    // Debug-only loopback transport rewrite (for --docker-bbs) must stay strictly isolated to
    // `#if DEBUG` on iOS and `src/debug/` on Android, with zero Release leakage and untouched
    // `isAllowedHttpUrl` / `isAllowedWsUrl` allowlists.
    const iosGuards = readIosPlugin('PttNativePlugin+UrlGuards.swift');
    const debugStart = iosGuards.indexOf('#if DEBUG');
    expect(debugStart).toBeGreaterThan(-1);
    const iosAfterDebug = iosGuards.slice(debugStart);
    const iosDebugBlock = sliceBetween(iosAfterDebug, '#if DEBUG', '#else', 'iosDebugLoopback');
    const iosReleaseBlock = sliceBetween(iosAfterDebug, '#else', '#endif', 'iosReleaseLoopback');
    const iosOutsideDebug =
      iosGuards.slice(0, debugStart) + iosAfterDebug.slice(iosAfterDebug.indexOf('#else'));
    expect(iosDebugBlock).toContain('MINPTT_DEBUG_LOOPBACK_PORT');
    expect(iosDebugBlock).toContain('port >= 1024 && port <= 65535');
    expect(iosDebugBlock).toContain('resolvingAgainstBaseURL: true');
    expect(iosOutsideDebug).not.toContain('MINPTT_DEBUG_LOOPBACK_PORT');
    expect(iosReleaseBlock).not.toContain('127.0.0.1');
    expect(iosReleaseBlock).not.toContain('localhost');
    expect(iosReleaseBlock).not.toContain('http://');
    expect(iosReleaseBlock).not.toContain('ws://');
    expect(iosReleaseBlock).not.toContain('MINPTT_DEBUG_LOOPBACK_PORT');
    expect(iosReleaseBlock).toContain('return false');
    expect(readIosPlugin('PttNativePlugin+Http.swift')).toContain('hasRawUserInfo(rawLocation)');

    const androidDebugLoopback = readFileSync(
      join(root, 'android/app/src/debug/java/dev/cmwang/minptt/PttNativeDebugLoopback.java'),
      'utf8',
    );
    const androidReleaseLoopback = readFileSync(
      join(root, 'android/app/src/release/java/dev/cmwang/minptt/PttNativeDebugLoopback.java'),
      'utf8',
    );
    expect(androidDebugLoopback).toContain('isDebuggable');
    expect(androidDebugLoopback).toContain('port >= 1024 && port <= 65535');
    expect(androidReleaseLoopback).not.toContain('127.0.0.1');
    expect(androidReleaseLoopback).not.toContain('localhost');
    expect(androidReleaseLoopback).not.toContain('getIntExtra');
    expect(androidReleaseLoopback).not.toContain('http://');
    expect(androidReleaseLoopback).not.toContain('ws://');
    expect(androidReleaseLoopback).toContain('return false;');
  });

  it('enforces SSRF-safe fetchLinkPreview contracts on iOS & Android while keeping httpGet locked to www.ptt.cc', () => {
    const iosPlugin = readIosPluginAll();
    const iosHttp = readIosPlugin('PttNativePlugin+Http.swift');
    // httpGet remains strictly locked to https://www.ptt.cc
    expect(iosPlugin).toContain('url.scheme?.lowercased() == "https" && url.host?.lowercased() == "www.ptt.cc"');
    const iosHttpGet = sliceBetween(
      iosHttp,
      '@objc public func httpGet(',
      '@objc public func fetchLinkPreview(',
      'iosHttpGet',
    );
    expect(iosHttpGet).toContain('isAllowedHttpUrl(url)');
    expect(iosHttpGet).toContain('Only https://www.ptt.cc URLs are permitted');

    // iOS fetchLinkPreview SSRF + DNS + redirect + Content-Type + bounded stream contracts
    expect(iosPlugin).toContain('getaddrinfo(');
    expect(iosPlugin).toContain('freeaddrinfo(');
    expect(iosPlugin).toContain('isBlockedIPv4(');
    expect(iosPlugin).toContain('isBlockedIPv6(');
    expect(iosPlugin).toContain('validateLinkPreviewUrlAndDns(');
    expect(iosPlugin).toContain('class LinkPreviewSessionDelegate: NSObject, URLSessionDataDelegate');
    expect(iosPlugin).toContain('cfg.httpCookieAcceptPolicy = .never');
    expect(iosPlugin).toContain('cfg.urlCache = nil');
    expect(iosPlugin).toContain('UNSUPPORTED_CONTENT_TYPE');
    expect(iosPlugin).toContain('isDirectImageContentType(');
    expect(iosPlugin).toContain('hasClosingHeadTag(');

    const androidPlugin = readAndroidPluginAll();
    const androidHttp = readAndroidPlugin('PttNativeHttpManager.java');
    // httpGet remains strictly locked to https://www.ptt.cc
    expect(androidPlugin).toContain('"https".equalsIgnoreCase(url.scheme())');
    expect(androidPlugin).toContain('"www.ptt.cc".equalsIgnoreCase(url.host())');
    const androidHttpGet = sliceBetween(
      androidHttp,
      'public void httpGet(',
      'public void fetchLinkPreview(',
      'androidHttpGet',
    );
    expect(androidHttpGet).toContain('isAllowedHttpUrl(url)');
    expect(androidHttpGet).toContain('Only https://www.ptt.cc URLs are permitted');

    // Android fetchLinkPreview SSRF + custom Dns + CookieJar.NO_COOKIES + manual redirect + bounded stream contracts
    expect(androidPlugin).toContain('CookieJar.NO_COOKIES');
    expect(androidPlugin).toContain('SAFE_PREVIEW_DNS');
    expect(androidPlugin).toContain('isBlockedInetAddress(');
    expect(androidPlugin).toContain('isBlockedIPv4Bytes(');
    expect(androidPlugin).toContain('parseStrictIPv4Bytes(');
    expect(androidPlugin).toContain('isLegacyNumericIPv4Host(');
    expect(androidPlugin).toContain('isAllowedLinkPreviewUrl(');
    expect(androidPlugin).toContain('LINK_PREVIEW_MAX_REDIRECTS = 4');
    expect(androidPlugin).toContain('UNSUPPORTED_CONTENT_TYPE');
    expect(androidPlugin).toContain('isDirectImageContentType(');
    expect(androidPlugin).toContain('containsClosingHeadTag(');
  });

  it('enforces shortenUrl & uploadImage allowlist contracts on iOS & Android while keeping httpGet locked to www.ptt.cc', () => {
    const iosPlugin = readIosPluginAll();
    const iosHttp = readIosPlugin('PttNativePlugin+Http.swift');
    expect(iosPlugin).toContain('name: "shortenUrl"');
    expect(iosPlugin).toContain('name: "uploadImage"');
    expect(iosPlugin).toContain('@objc public func shortenUrl(');
    expect(iosPlugin).toContain('@objc public func uploadImage(');
    expect(iosPlugin).toContain('isAllowedLinkPreviewUrlSyntax(parsedUrl)');
    expect(iosPlugin).toContain('isBlockedIpLiteral(');
    expect(iosPlugin).toContain('inet_aton(');
    expect(iosPlugin).toContain('Self.isAllowedLinkPreviewUrlSyntax(url)');
    expect(iosPlugin).toContain('!Self.isBlockedIpLiteral(host)');
    expect(iosPlugin).toContain('https://is.gd/create.php?format=json&url=');
    expect(iosPlugin).toContain('https://tinyurl.com/api-create.php?url=');
    expect(iosPlugin).toContain('https://freeimage.host/api/1/upload');
    expect(iosPlugin).toContain('https://catbox.moe/user/api.php');
    expect(iosPlugin).toContain('maxImageUploadBytes = 10 * 1024 * 1024');
    expect(iosPlugin).toContain('"image/jpeg": "jpg"');
    expect(iosPlugin).toContain('"image/png": "png"');
    expect(iosPlugin).toContain('"image/webp": "webp"');
    expect(iosPlugin).toContain('"image/gif": "gif"');
    // httpGet remains strictly locked to www.ptt.cc
    const iosHttpGet = sliceBetween(
      iosHttp,
      '@objc public func httpGet(',
      '@objc public func fetchLinkPreview(',
      'iosHttpGet (media)',
    );
    expect(iosHttpGet).toContain('isAllowedHttpUrl(url)');

    const androidPlugin = readAndroidPluginAll();
    const androidHttp = readAndroidPlugin('PttNativeHttpManager.java');
    expect(androidPlugin).toContain('public void shortenUrl(PluginCall call)');
    expect(androidPlugin).toContain('public void uploadImage(PluginCall call)');
    expect(androidPlugin).toContain('isValidStandardBase64(cleanedBase64)');
    expect(androidPlugin).toContain('MEDIA_SHORTEN_CLIENT');
    expect(androidPlugin).toContain('MEDIA_UPLOAD_CLIENT');
    expect(androidPlugin).toContain('MAX_IMAGE_UPLOAD_BYTES = 10 * 1024 * 1024');
    expect(androidPlugin).toContain('https://is.gd/create.php');
    expect(androidPlugin).toContain('https://tinyurl.com/api-create.php');
    expect(androidPlugin).toContain('https://freeimage.host/api/1/upload');
    expect(androidPlugin).toContain('https://catbox.moe/user/api.php');
    expect(androidPlugin).toContain('MultipartBody.Builder()');
    expect(androidPlugin).toContain('isAllowedLinkPreviewUrl(parsedTarget)');
    expect(androidPlugin).toContain('if (!isAllowedLinkPreviewUrl(parsed))');
    // httpGet remains strictly locked to www.ptt.cc
    const androidHttpGet = sliceBetween(
      androidHttp,
      'public void httpGet(',
      'public void fetchLinkPreview(',
      'androidHttpGet (media)',
    );
    expect(androidHttpGet).toContain('isAllowedHttpUrl(url)');

    const serverIndex = readFileSync(join(root, 'server/index.ts'), 'utf8');
    expect(serverIndex).toContain("allowMethods: ['GET', 'POST', 'OPTIONS']");
    expect(serverIndex).toContain("'/api/tools/shorten-url'");
    expect(serverIndex).toContain("'/api/tools/upload-image'");
    expect(serverIndex).toContain('bodyLimit(');

    // Native upload cancellation & timeout alignment contracts (API-4)
    expect(iosPlugin).toContain('name: "cancelUpload"');
    expect(iosPlugin).toContain('@objc public func cancelUpload(');
    expect(iosPlugin).toContain('cfg.timeoutIntervalForResource = 20');
    expect(iosPlugin).toContain('UPLOAD_CANCELLED');
    expect(androidPlugin).toContain('public void cancelUpload(PluginCall call)');
    expect(androidPlugin).toContain('UPLOAD_CANCELLED');
    expect(androidPlugin).toContain('cancelAllActiveUploads()');

    // Native clipboard write contract (RDR-2; avoids legacy editing commands forbidden above)
    expect(iosPlugin).toContain('name: "copyToClipboard"');
    expect(iosPlugin).toContain('@objc public func copyToClipboard(');
    expect(iosPlugin).toContain('UIPasteboard.general.string');
    expect(androidPlugin).toContain('public void copyToClipboard(PluginCall call)');
    expect(androidPlugin).toContain('ClipboardManager');

    // iOS Info.plist camera usage description contract (NAT-1)
    const infoPlist = readFileSync(join(root, 'ios/App/App/Info.plist'), 'utf8');
    expect(infoPlist).toContain('<key>NSCameraUsageDescription</key>');
    expect(infoPlist).toContain('允許 MinPtt 使用相機拍攝照片，以便插入文章或推文。');
    expect(infoPlist).toContain('<key>NSPhotoLibraryUsageDescription</key>');
    expect(infoPlist).toContain('<key>NSPhotoLibraryAddUsageDescription</key>');
    expect(infoPlist).toContain('<key>ITSAppUsesNonExemptEncryption</key>');
    expect(infoPlist).toContain('<false/>');
    expect(infoPlist).toContain('<key>CFBundleLocalizations</key>');
    expect(infoPlist).toContain('<string>zh-Hant</string>');

    // iOS App Store PrivacyInfo.xcprivacy, ExportOptions & Xcode project contracts
    const privacyManifestPath = join(root, 'ios/App/App/PrivacyInfo.xcprivacy');
    expect(existsSync(privacyManifestPath)).toBe(true);
    const privacyManifest = readFileSync(privacyManifestPath, 'utf8');
    expect(privacyManifest).toContain('<key>NSPrivacyTracking</key>');
    expect(privacyManifest).toContain('<false/>');
    expect(privacyManifest).toContain('<key>NSPrivacyCollectedDataTypes</key>');
    expect(privacyManifest).toContain('<string>NSPrivacyCollectedDataTypeDeviceID</string>');
    expect(privacyManifest).toContain('<string>NSPrivacyCollectedDataTypeCoarseLocation</string>');
    expect(privacyManifest).not.toContain('NSPrivacyCollectedDataTypeOtherDiagnosticData');
    expect(privacyManifest).toContain('<key>NSPrivacyAccessedAPITypes</key>');
    expect(privacyManifest).toContain('<string>NSPrivacyAccessedAPICategoryUserDefaults</string>');
    expect(privacyManifest).toContain('<string>CA92.1</string>');

    expect(infoPlist).toMatch(/<key>UILaunchStoryboardName<\/key>\s*<string>[^<\s]+<\/string>/);
    expect(infoPlist).not.toMatch(/<key>UIRequiresFullScreen<\/key>\s*<true\s*\/>/);
    const ipadOrientationsMatch = infoPlist.match(
      /<key>UISupportedInterfaceOrientations~ipad<\/key>\s*<array>([\s\S]*?)<\/array>/,
    );
    expect(ipadOrientationsMatch, 'missing UISupportedInterfaceOrientations~ipad').toBeTruthy();
    for (const orientation of [
      'UIInterfaceOrientationPortrait',
      'UIInterfaceOrientationPortraitUpsideDown',
      'UIInterfaceOrientationLandscapeLeft',
      'UIInterfaceOrientationLandscapeRight',
    ]) {
      expect(ipadOrientationsMatch[1]).toContain(`<string>${orientation}</string>`);
    }

    const pbxproj = readFileSync(join(root, 'ios/App/App.xcodeproj/project.pbxproj'), 'utf8');
    expect(pbxproj).toContain('PrivacyInfo.xcprivacy in Resources');
    const deviceFamilyMatches = pbxproj.match(/TARGETED_DEVICE_FAMILY\s*=\s*[^;]+;/g) ?? [];
    expect(deviceFamilyMatches.length).toBeGreaterThanOrEqual(2);
    for (const entry of deviceFamilyMatches) {
      expect(entry).toBe('TARGETED_DEVICE_FAMILY = "1,2";');
    }
    expect(pbxproj).not.toContain('CODE_SIGN_IDENTITY = "iPhone Developer";');
    expect(pbxproj).toContain('"zh-Hant"');
    const iosSwiftFiles = readdirSync(IOS_APP_DIR).filter((f) => f.endsWith('.swift')).sort();
    expect(iosSwiftFiles.length).toBeGreaterThanOrEqual(7);
    for (const swiftFile of iosSwiftFiles) {
      expect(pbxproj, `${swiftFile} in PBXBuildFile/Sources`).toContain(`${swiftFile} in Sources`);
      expect(pbxproj, `${swiftFile} in PBXFileReference`).toContain(`/* ${swiftFile} */ = {isa = PBXFileReference`);
    }

    const exportOptionsPath = join(root, 'ios/App/ExportOptions.AppStore.plist');
    expect(existsSync(exportOptionsPath)).toBe(true);
    const exportOptions = readFileSync(exportOptionsPath, 'utf8');
    expect(exportOptions).toContain('<string>app-store-connect</string>');
    expect(exportOptions).toContain('<key>uploadSymbols</key>');

    // Bilingual App Store & Play Store legal, support & release runbooks
    for (const rel of [
      'site/privacy.html',
      'site/terms.html',
      'site/support.html',
      'docs/ios-appstore.md',
      'docs/android-playstore.md',
    ]) {
      expect(existsSync(join(root, rel)), `missing ${rel}`).toBe(true);
    }

    // Play Store & App Store build scripts and CI auto-AAB contract (self-update disabled)
    const pkgJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    expect(pkgJson.scripts['build:mobile:playstore']).toContain('VITE_DISTRIBUTION_CHANNEL=playstore');
    expect(pkgJson.scripts['build:mobile:appstore']).toContain('VITE_DISTRIBUTION_CHANNEL=appstore');

    const mobileWorkflow = readFileSync(join(root, '.github/workflows/mobile.yml'), 'utf8');
    expect(mobileWorkflow).toContain('npm run build:mobile:playstore');
    expect(mobileWorkflow).toContain('VITE_DISTRIBUTION_CHANNEL: playstore');
    expect(mobileWorkflow).toContain('name: minptt-android-aab');
    expect(mobileWorkflow).toContain('Download Play Store AAB artifact');
    expect(mobileWorkflow).toContain("vars.AUTO_STORE_RELEASE == 'true'");
    expect(mobileWorkflow).toContain('playstore-draft:');
    expect(mobileWorkflow).toContain('--allow-production-draft');
    expect(mobileWorkflow).toContain('--status "draft"');
    expect(mobileWorkflow).toContain('GITHUB_RUN_ATTEMPT');
    expect(mobileWorkflow).toContain('6000000 + 10#${GITHUB_RUN_NUMBER} * 10');
    expect(mobileWorkflow).not.toContain('if [ "${{ steps.sign.outputs.signing_mode }}"');

    // Automated nightly TestFlight workflow contract (gated to trusted main pushes + repo variable)
    const tfWorkflow = readFileSync(
      join(root, '.github/workflows/testflight-nightly.yml'),
      'utf8',
    );
    expect(tfWorkflow).toContain('branches: [main]');
    expect(tfWorkflow).toContain('cancel-in-progress: true');
    expect(tfWorkflow).toContain('testflight-nightly-noop-{0}');
    expect(tfWorkflow).toContain("vars.AUTO_TESTFLIGHT_NIGHTLY == 'true'");
    expect(tfWorkflow).toContain('github.event.workflow_run.head_repository.full_name == github.repository');
    expect(tfWorkflow).toContain('mobile.yml/runs?branch=main&event=push&status=success&per_page=1');
    expect(tfWorkflow).toContain('UPSTREAM_RUN_ATTEMPT');
    expect(tfWorkflow).toContain('RELEASE_TAG_AT_SHA');

    // Public un-gated demo snapshot must never fetch with over18=true or contain Over-18 boards
    const demoGenSrc = readFileSync(join(root, 'scripts/generate-demo-snapshot.mjs'), 'utf8');
    expect(demoGenSrc).not.toContain('over18: true');
    const demoSnap = JSON.parse(readFileSync(join(root, 'site/demo-snapshot.json'), 'utf8'));
    const forbiddenOver18 = new Set(['gossiping', 'beauty', 'hatepolitics', 'sex', 'japanavgirls', 'ac_in']);
    expect(demoSnap.hotBoards.some((b) => forbiddenOver18.has(String(b.name).toLowerCase()))).toBe(false);
    expect(demoSnap.hotArticles.articles.some((a) => forbiddenOver18.has(String(a.board).toLowerCase()))).toBe(false);
    expect(Object.keys(demoSnap.boards).some((k) => forbiddenOver18.has(k.toLowerCase()))).toBe(false);
    expect(Object.keys(demoSnap.articles).some((k) => forbiddenOver18.has(k.split(':')[0].toLowerCase()))).toBe(false);
    expect(tfWorkflow).toContain('uses: ./.github/actions/setup-ios-spm');
    expect(tfWorkflow).toContain('uses: ./.github/actions/export-appstore-ipa');
    expect(tfWorkflow).toContain('AuthKey_*.p8');
    expect(mobileWorkflow).toContain('uses: ./.github/actions/setup-ios-spm');
    expect(mobileWorkflow).toContain('uses: ./.github/actions/export-appstore-ipa');
    expect(mobileWorkflow).toContain('AuthKey_*.p8');

    const setupIosAction = readFileSync(
      join(root, '.github/actions/setup-ios-spm/action.yml'),
      'utf8',
    );
    expect(setupIosAction).toContain('actions/setup-node@v7');
    expect(setupIosAction).toContain('ios/build/SourcePackages');

    const exportAction = readFileSync(
      join(root, '.github/actions/export-appstore-ipa/action.yml'),
      'utf8',
    );
    expect(exportAction).toContain('npm run build:mobile:appstore');
    expect(exportAction).toContain('embedded.mobileprovision');
    expect(exportAction).toContain('codesign --verify --deep --strict');
    expect(exportAction).toContain('AuthKey_*.p8');

    const pagesWorkflow = readFileSync(join(root, '.github/workflows/pages.yml'), 'utf8');
    expect(pagesWorkflow).toContain('github.event.workflow_run.head_repository.full_name == github.repository');
    expect(pagesWorkflow).toContain('types: [published]');

    // Archive step must stay unsigned (no -allowProvisioningUpdates / API key) so
    // ephemeral runners never mint a new "Apple Development: Created via API" cert
    // per build; -exportArchive handles reusable cloud-managed distribution signing.
    const archiveStart = exportAction.indexOf('xcodebuild archive \\');
    const exportStart = exportAction.indexOf('xcodebuild -exportArchive \\', archiveStart);
    expect(archiveStart, 'export-appstore-ipa archive start').toBeGreaterThan(0);
    expect(exportStart, 'export-appstore-ipa export start').toBeGreaterThan(archiveStart);
    const archiveBlock = exportAction.slice(archiveStart, exportStart);
    expect(archiveBlock, 'export-appstore-ipa disables archive signing').toContain('CODE_SIGNING_ALLOWED=NO');
    expect(archiveBlock, 'export-appstore-ipa avoids archive provisioning updates').not.toContain('-allowProvisioningUpdates');
    expect(archiveBlock, 'export-appstore-ipa avoids archive API auth').not.toContain('-authenticationKeyPath');
    expect(mobileWorkflow).not.toContain('xcodebuild archive \\');
    expect(tfWorkflow).not.toContain('xcodebuild archive \\');

    // Unsigned archives (CODE_SIGNING_ALLOWED=NO) do not embed entitlement files during archive;
    // fail loudly if an `.entitlements` file is ever added so CI switches to ad-hoc/signed archive.
    const findEntitlements = (dir, out = []) => {
      if (!existsSync(dir)) return out;
      for (const entry of readdirSync(dir)) {
        if (entry === 'build' || entry === 'DerivedData' || entry === 'Pods' || entry === 'SourcePackages') continue;
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) findEntitlements(full, out);
        else if (entry.endsWith('.entitlements')) out.push(full.slice(root.length + 1));
      }
      return out;
    };
    expect(
      findEntitlements(join(root, 'ios')),
      'Found .entitlements under ios/ while mobile.yml/testflight-nightly.yml use CODE_SIGNING_ALLOWED=NO; switch to ad-hoc or remove CODE_SIGNING_ALLOWED=NO before enabling capabilities.',
    ).toEqual([]);

    // Automated nightly Play Store Internal Testing workflow contract
    const playWorkflow = readFileSync(
      join(root, '.github/workflows/playstore-nightly.yml'),
      'utf8',
    );
    expect(playWorkflow).toContain('branches: [main]');
    expect(playWorkflow).toContain('cancel-in-progress: false');
    expect(playWorkflow).not.toContain('cancel-in-progress: true');
    expect(playWorkflow).toContain('playstore-nightly-noop-{0}');
    expect(playWorkflow).toContain("vars.AUTO_PLAYSTORE_NIGHTLY == 'true'");
    expect(playWorkflow).toContain('github.event.workflow_run.head_repository.full_name == github.repository');
    expect(playWorkflow).toContain('scripts/upload-play-internal.mjs');
    expect(playWorkflow).toContain('--track "internal"');
    expect(playWorkflow).toContain('GOOGLE_PLAY_SERVICE_ACCOUNT_JSON');
    expect(playWorkflow).toContain('--json databaseId,headSha,number');
    expect(playWorkflow).not.toContain('runNumber');
    expect(playWorkflow).toContain('skip_upload=');
    expect(playWorkflow).toContain('--paginate "repos/${REPO}/tags?per_page=100"');

    // Unified nightly version train contract across all 4 workflows
    expect(mobileWorkflow).toContain('node scripts/resolve-nightly-version.mjs');
    expect(tfWorkflow).toContain('node scripts/resolve-nightly-version.mjs');
    expect(playWorkflow).toContain('node scripts/resolve-nightly-version.mjs');
    expect(playWorkflow).toContain('node scripts/resolve-nightly-version.mjs --stdin');
    expect(pagesWorkflow).toContain('node scripts/resolve-nightly-version.mjs');
    expect(resolveNightlyBaseVersion({ version: '0.4.11', nightlyVersion: '0.5.0' })).toBe('0.5.0');
    expect(resolveNightlyBaseVersion({ version: '0.5.0', nightlyVersion: '0.5.0' })).toBe('0.5.1');
    expect(resolveNightlyBaseVersion({ version: '0.5.1', nightlyVersion: '0.5.0' })).toBe('0.5.2');
    expect(resolveNightlyBaseVersion({ version: '0.4.11' })).toBe('0.4.12');
    expect(() => resolveNightlyBaseVersion({ version: '0.4.11', nightlyVersion: 'v0.5' })).toThrow();

    // Demo snapshot partial-failure guard & verification contract (NAT-2)
    const demoGen = readFileSync(join(root, 'scripts/generate-demo-snapshot.mjs'), 'utf8');
    expect(demoGen).toContain('if (!isValidSnapshotData({ hotBoards, hotArticles, boards, articles }))');

    // F1: Keep src/bbs/ out of the eager static runtime import graph so `bbs-core` stays lazy
    const staticBbsImportViolations = [];
    const scanSrc = (dir) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          if (entry === 'bbs') continue;
          scanSrc(full);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry) || /\.test\.(ts|tsx)$/.test(entry)) continue;
        const rel = full.slice(root.length + 1);
        if (rel === 'src/lib/nativeSmoke.ts') continue; // DCE'd unless VITE_ENABLE_NATIVE_SMOKE
        const content = readFileSync(full, 'utf8');
        const re = /^\s*import(?!\s+type\b)[^;]*?from\s+['"]([^'"]*bbs\/[^'"]*)['"]/gm;
        let m;
        while ((m = re.exec(content)) !== null) {
          staticBbsImportViolations.push(`${rel}: ${m[1]}`);
        }
      }
    };
    scanSrc(join(root, 'src'));
    expect(staticBbsImportViolations).toEqual([]);

    // F2: Keep src/, server/, and shared/ free of runtime circular imports (and prevent parser/polling drift)
    const runtimeFiles = [];
    const collectRuntime = (dir) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          collectRuntime(full);
          continue;
        }
        if (/\.(ts|tsx|js|mjs)$/.test(entry) && !/\.test\./.test(entry) && !/\.d\.ts$/.test(entry)) {
          runtimeFiles.push(full);
        }
      }
    };
    for (const sub of ['src', 'server', 'shared']) collectRuntime(join(root, sub));
    const runtimeFileSet = new Set(runtimeFiles);
    const resolveRel = (fromFile, spec) => {
      if (!spec.startsWith('.')) return null;
      let base = join(fromFile, '..', spec);
      if (base.endsWith('.js')) base = base.slice(0, -3);
      for (const cand of [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.js`,
        `${base}.mjs`,
        join(base, 'index.ts'),
        join(base, 'index.tsx'),
      ]) {
        if (runtimeFileSet.has(cand)) return cand;
      }
      return null;
    };
    const adj = new Map();
    const impRe = /(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
    for (const f of runtimeFiles) {
      const stripped = readFileSync(f, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      const deps = new Set();
      for (const m of stripped.matchAll(impRe)) {
        if (/^\s*(?:import|export)\s+type\b/.test(m[0])) continue;
        const resolved = resolveRel(f, m[1]);
        if (resolved) deps.add(resolved);
      }
      adj.set(f, [...deps]);
    }
    const visitState = new Map();
    const stack = [];
    const cycles = [];
    const dfs = (u) => {
      visitState.set(u, 1);
      stack.push(u);
      for (const v of adj.get(u) || []) {
        if (visitState.get(v) === 1) {
          cycles.push(
            stack
              .slice(stack.indexOf(v))
              .concat(v)
              .map((p) => p.slice(root.length + 1))
              .join(' -> '),
          );
        } else if (!visitState.get(v)) {
          dfs(v);
        }
      }
      stack.pop();
      visitState.set(u, 2);
    };
    for (const f of runtimeFiles) if (!visitState.get(f)) dfs(f);
    expect(cycles).toEqual([]);
  });

  it('enforces WebSocket relay Origin validation, maxPayload limit, session cap, and non-wildcard CORS', () => {
    const wsRelay = readFileSync(join(root, 'server/wsRelay.ts'), 'utf8');
    expect(wsRelay).toContain('isAllowedWsOrigin');
    expect(wsRelay).toContain('ALLOWED_ORIGINS');
    expect(wsRelay).toMatch(/maxPayload:\s*(?:MAX_WS_PAYLOAD|256 \* 1024)/);
    expect(wsRelay).toContain('256 * 1024');
    expect(wsRelay).toContain('MAX_CONCURRENT_SESSIONS = 20');
    expect(wsRelay).toContain('404');
    expect(wsRelay).toContain('socket.destroy()');

    const serverIndex = readFileSync(join(root, 'server/index.ts'), 'utf8');
    expect(serverIndex).not.toMatch(/origin:\s*['"]\*['"]/);
    expect(serverIndex).toContain('CORS_ORIGIN');
    expect(serverIndex).toContain('cachedIndexHtml');
  });

  it('contains zero hardcoded pixel font sizes (text-[Npx]) in UI source files', () => {
    const uiFiles = [...walkFiles(join(root, 'src')), join(root, 'index.html')];
    const pixelFontRe = /text-\[\d+(?:\.\d+)?px\]/;
    const offenders = [];
    for (const file of uiFiles) {
      const content = readFileSync(file, 'utf8');
      if (pixelFontRe.test(content)) {
        offenders.push(file.slice(root.length + 1));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('contains zero mentions of competing PTT clients across code, docs, and site', () => {
    const forbiddenRe = new RegExp(
      '\\b(?:' + ['j', 'be', 'mo', 'pi'].map((p) => `${p}ptt`).join('|') + ')\\b',
      'i',
    );
    const scanFiles = [
      ...walkFiles(join(root, 'src')),
      ...walkFiles(join(root, 'server')),
      ...walkFiles(join(root, 'shared')),
      ...walkFiles(join(root, 'site')),
      ...walkFiles(join(root, 'docs')),
      ...walkFiles(join(root, 'scripts')),
      join(root, 'index.html'),
    ];
    for (const entry of readdirSync(root)) {
      if (/^README/i.test(entry) && entry.endsWith('.md')) {
        scanFiles.push(join(root, entry));
      }
    }
    const demoSnapshotPath = join(root, 'site', 'demo-snapshot.json');
    const offenders = [];
    for (const file of scanFiles) {
      if (!existsSync(file) || file === demoSnapshotPath) continue;
      const content = readFileSync(file, 'utf8');
      if (forbiddenRe.test(content)) {
        offenders.push(file.slice(root.length + 1));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('rejects hollow/partial demo snapshots in both isValidSnapshotData and verifyDemoAssets (NAT-2)', () => {
    const full = {
      hotBoards: [{ name: 'NBA' }],
      hotArticles: { articles: [{ id: 'M.1.A.1', board: 'NBA' }] },
      boards: { nba: { board: 'NBA', articles: [] } },
      articles: { 'nba:M.1.A.1': { id: 'M.1.A.1' } },
    };
    expect(isValidSnapshotData(full)).toBe(true);
    expect(isValidSnapshotData({ ...full, hotBoards: [] })).toBe(false);
    expect(isValidSnapshotData({ ...full, hotArticles: { articles: [] } })).toBe(false);
    expect(isValidSnapshotData({ ...full, boards: {} })).toBe(false);
    expect(isValidSnapshotData({ ...full, articles: {} })).toBe(false);

    const tmpDir = mkdtempSync(join(tmpdir(), 'minptt-demo-verify-'));
    try {
      writeFileSync(join(tmpDir, 'index.html'), '<script src="/minptt/demo/app.js"></script>', 'utf8');
      writeFileSync(join(tmpDir, 'app.js'), 'console.log(1);', 'utf8');

      for (const hollow of [
        { hotBoards: [], boards: {}, articles: {} },
        { hotBoards: [{ name: 'NBA' }], boards: {}, articles: {} },
        { hotBoards: [{ name: 'NBA' }], boards: { nba: {} }, articles: {} },
      ]) {
        writeFileSync(join(tmpDir, 'demo-snapshot.json'), JSON.stringify(hollow), 'utf8');
        expect(() => verifyDemoAssets(tmpDir, '/minptt/demo/', 'Test demo', true)).toThrow(
          'failed schema validation',
        );
      }

      writeFileSync(join(tmpDir, 'demo-snapshot.json'), JSON.stringify(full), 'utf8');
      expect(() => verifyDemoAssets(tmpDir, '/minptt/demo/', 'Test demo', true)).not.toThrow();
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('never mixes @utility pt-safe/pb-safe/pl-safe/pr-safe with unprefixed colliding padding utilities on the same element', () => {
    // In Tailwind v4, custom @utility pt-safe/pb-safe/pl-safe/pr-safe emit AFTER built-in py-*/px-*/p-*
    // shorthands, silently clobbering padding-top/bottom/left/right to 0px when combined on one element.
    const rules = [
      { safe: 'pt-safe', conflict: /^(?:p|py|pt)-/ },
      { safe: 'pb-safe', conflict: /^(?:p|py|pb)-/ },
      { safe: 'pl-safe', conflict: /^(?:p|px|pl)-/ },
      { safe: 'pr-safe', conflict: /^(?:p|px|pr)-/ },
    ];
    const violations = [];
    const scanDir = (dir) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) {
          scanDir(full);
        } else if (entry.endsWith('.tsx') && !entry.endsWith('.test.tsx')) {
          const src = readFileSync(full, 'utf8');
          const rel = full.slice(root.length + 1);
          const attrRe = /className\s*=\s*(?:"([^"]+)"|'([^']+)'|\{`([^`]+)`\})/g;
          let m;
          while ((m = attrRe.exec(src)) !== null) {
            const raw = m[1] ?? m[2] ?? m[3] ?? '';
            const tokens = raw.replace(/\$\{[\s\S]*?\}/g, ' ').split(/\s+/).filter(Boolean);
            const unprefixed = tokens.filter((t) => !t.includes(':'));
            for (const { safe, conflict } of rules) {
              if (!unprefixed.includes(safe)) continue;
              const hit = unprefixed.find((t) => t !== safe && conflict.test(t));
              if (hit) {
                const line = src.slice(0, m.index).split('\n').length;
                violations.push(`${rel}:${line} combines "${safe}" with "${hit}"`);
              }
            }
          }
        }
      }
    };
    scanDir(join(root, 'src'));
    expect(violations).toEqual([]);
  });

  it('declares Android adjustResize, guards iPad floating keyboard, prevents startup FOUC, and avoids duplicate SW registration (#25)', () => {
    const manifest = readFileSync(
      join(root, 'android/app/src/main/AndroidManifest.xml'),
      'utf8',
    );
    expect(manifest).toContain('android:windowSoftInputMode="adjustResize"');

    const vc = readFileSync(join(root, 'ios/App/App/AppBridgeViewController.swift'), 'utf8');
    expect(vc).toContain('view.bounds.intersection(converted)');
    expect(vc).toContain('isDockedBottom');

    const indexHtml = readFileSync(join(root, 'index.html'), 'utf8');
    expect(indexHtml).toContain("window.localStorage.getItem('minptt_state_v1')");
    expect(indexHtml).toContain("setAttribute('data-theme', theme)");

    const mainTsx = readFileSync(join(root, 'src/main.tsx'), 'utf8');
    expect(mainTsx.indexOf('SplashScreen.hide')).toBeGreaterThan(mainTsx.indexOf('.render('));

    const viteConfig = readFileSync(join(root, 'vite.config.ts'), 'utf8');
    expect(viteConfig).toContain('injectRegister: null');
  });

  it('pins returned provider hosts, strips WS cookies, decodes truncated UTF-8 on Android, sanitizes Android share URLs, and cancels duplicate upload requestIds', () => {
    const iosPlugin = readIosPluginAll();
    const androidPlugin = readAndroidPluginAll();
    const androidHttp = readAndroidPlugin('PttNativeHttpManager.java');
    const androidSys = readAndroidPlugin('PttNativeSystemHelper.java');

    // Returned URL provider host pinning on both platforms
    expect(iosPlugin).toContain('isValidReturnedHttpsUrl(text, allowedHosts: ["tinyurl.com"])');
    expect(iosPlugin).toContain('isValidReturnedHttpsUrl(rawShort, allowedHosts: ["is.gd"])');
    expect(iosPlugin).toContain('isValidReturnedHttpsUrl(text, allowedHosts: ["catbox.moe"])');
    expect(iosPlugin).toContain('isValidReturnedHttpsUrl(rawUrl, allowedHosts: ["iili.io", "freeimage.host"])');
    expect(androidPlugin).toContain('isValidReturnedHttpsUrl(text, "tinyurl.com")');
    expect(androidPlugin).toContain('isValidReturnedHttpsUrl(shortUrl, "is.gd")');
    expect(androidPlugin).toContain('isValidReturnedHttpsUrl(text, "catbox.moe")');
    expect(androidPlugin).toContain('isValidReturnedHttpsUrl(url, "iili.io", "freeimage.host")');

    // Explicit cookie rejection on WS clients
    const iosWsIdx = iosPlugin.indexOf('let cfg = URLSessionConfiguration.ephemeral\n            cfg.httpCookieAcceptPolicy = .never');
    expect(iosWsIdx).toBeGreaterThan(-1);
    const androidWsSlice = sliceBetween(
      androidHttp,
      'WS_CLIENT = new OkHttpClient.Builder()',
      'MEDIA_SHORTEN_CLIENT =',
      'androidWsSlice',
    );
    expect(androidWsSlice).toContain('.cookieJar(CookieJar.NO_COOKIES)');

    // Android </head> scan window parity & truncated UTF-8 decoding
    expect(androidPlugin).toContain('Math.max(4096, Math.max(0, recentBytes) + 16)');
    expect(androidPlugin).toContain('static String decodeTruncatedUtf8(byte[] data)');
    expect(androidPlugin).toContain('out.put("body", decodeTruncatedUtf8(raw));');
    expect(androidPlugin).toContain(': decodeTruncatedUtf8(raw);');

    // Android share URL sanitization & empty-share rejection
    const androidShareSlice = sliceBetween(
      androidSys,
      'public void share(PluginCall call)',
      'private static String normalizeManufacturerName',
      'androidShareSlice',
    );
    expect(androidShareSlice).toContain('sanitizeExternalUrl(url)');
    expect(androidShareSlice).toContain('call.reject("Nothing to share", ERR_INVALID_ARGUMENT)');
    expect(iosPlugin).toContain('call.reject("Nothing to share", "INVALID_ARGUMENT")');

    // Duplicate uploadImage requestId cancels prior in-flight task/call
    expect(iosPlugin).toContain('replacedTask?.cancel()');
    expect(androidPlugin).toContain('replacedCall.cancel()');
  });

  it('enforces saveImage SSRF, 20 MiB cap, MIME/magic-byte, Photos/MediaStore & zero-storage-permission contracts', () => {
    const pttNativeTs = readFileSync(join(root, 'src/native/pttNative.ts'), 'utf8');
    expect(pttNativeTs).toContain('saveImage?(options: { url: string; filename?: string })');
    expect(pttNativeTs).toContain('export async function saveImageNative(');
    expect(pttNativeTs).toContain("'PERMISSION_DENIED'");

    const iosPlugin = readIosPluginAll();
    expect(iosPlugin).toContain('import Photos');
    expect(iosPlugin).toContain('maxImageSaveBytes = 20 * 1024 * 1024');
    expect(iosPlugin).toContain('final class ImageDownloadSessionDelegate: NSObject, URLSessionDataDelegate');
    expect(iosPlugin).not.toContain('public final class ImageDownloadSessionDelegate');
    expect(iosPlugin).toContain('imageDownloadSession.invalidateAndCancel()');
    expect(iosPlugin).toContain('PHPhotoLibrary.requestAuthorization(for: .addOnly)');
    expect(iosPlugin).toContain('PHAssetCreationRequest.forAsset()');
    expect(iosPlugin).toContain('PERMISSION_DENIED');
    expect(iosPlugin).toContain('sniffImageMime(');
    expect(iosPlugin).toContain('let code = state.needsSniff ? "UNSUPPORTED_CONTENT_TYPE" : "INVALID_IMAGE_DATA"');
    expect(iosPlugin).toContain('validateLinkPreviewUrlAndDns(targetUrl, timeoutSeconds: remainingTimeout)');
    expect(iosPlugin).toContain('dev.cmwang.minptt.dns');
    expect(iosPlugin).toContain('maxConcurrentDnsLookups = 16');
    expect(iosPlugin).not.toContain('DispatchSemaphore(value: 0)');
    expect(iosPlugin).not.toContain('top.presentedViewController is SFSafariViewController');
    expect(iosPlugin).toContain('mediaShortenSession.invalidateAndCancel()');
    expect(iosPlugin).toContain('min(Int(http.expectedContentLength), 1_048_576)');
    expect(iosPlugin).toContain('if PttNativePlugin.isCancelledError(error) {');

    const androidPlugin = readAndroidPluginAll();
    expect(androidPlugin).toContain('MAX_IMAGE_SAVE_BYTES = 20 * 1024 * 1024');
    expect(androidPlugin).toContain('IMAGE_DOWNLOAD_CLIENT = LINK_PREVIEW_CLIENT.newBuilder()');
    expect(androidPlugin).toContain('cancelAllActiveImageDownloads()');
    expect(androidPlugin).toContain('MediaStore.Images.Media.IS_PENDING');
    expect(androidPlugin).toContain('Environment.DIRECTORY_PICTURES + File.separator + "MinPtt"');
    expect(androidPlugin).toContain('Intent.ACTION_CREATE_DOCUMENT');
    expect(androidPlugin).toContain('registerForActivityResult');
    expect(androidPlugin).toContain('pendingSaveImageCall');
    expect(androidPlugin).toContain('handleSaveImageDocumentResult');
    expect(androidPlugin).toContain('sniffImageMime(');
    expect(androidPlugin).toContain('call.reject("Invalid image data", "INVALID_IMAGE_DATA")');
    expect(androidPlugin).toContain('hasRawUserInfo(trimmedUrl)');
    expect(androidPlugin).toContain('BlockedAddressException');
    expect(androidPlugin).toContain('parseStrictIPv4Bytes');
    expect(androidPlugin).toContain('removeHeader("Referer")');
    expect(androidPlugin).toContain('removeHeader("Authorization")');
    expect(androidPlugin).not.toContain('.apply()');

    // Android manifest remains zero-storage-permission (uses MediaStore on API 29+ and ACTION_CREATE_DOCUMENT on API 24-28)
    const manifest = readFileSync(join(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
    expect(manifest).not.toContain('WRITE_EXTERNAL_STORAGE');
    expect(manifest).not.toContain('READ_EXTERNAL_STORAGE');
    expect(manifest).not.toContain('READ_MEDIA_IMAGES');
  });

  it('wires useResolvedImageSrc into image surfaces and preserves corsImageBlob safety contracts (#75)', () => {
    const mediaWidgets = readFileSync(join(root, 'src/components/Reader/MediaWidgets.tsx'), 'utf8');
    const articleRow = readFileSync(join(root, 'src/components/Articles/ArticleRow.tsx'), 'utf8');
    const corsImageBlob = readFileSync(join(root, 'src/lib/corsImageBlob.ts'), 'utf8');
    const nativeSmoke = readFileSync(join(root, 'src/lib/nativeSmoke.ts'), 'utf8');

    expect(mediaWidgets).toContain("from '../../lib/corsImageBlob'");
    expect((mediaWidgets.match(/useResolvedImageSrc\(/g) || []).length).toBeGreaterThanOrEqual(4);
    expect(articleRow).toContain("from '../../lib/corsImageBlob'");
    expect(articleRow).toContain('useResolvedImageSrc(thumbUrl');

    expect(corsImageBlob).toContain("window.location.protocol !== 'http:' && window.location.protocol !== 'https:'");
    expect(corsImageBlob).toContain("mode: 'cors'");
    expect(corsImageBlob).toContain("credentials: 'omit'");
    expect(corsImageBlob).toContain('image\\/svg\\+xml');
    expect(corsImageBlob).toContain('MAX_CORS_IMAGE_BYTES = 20 * 1024 * 1024');

    expect(nativeSmoke).toContain("runCheck('live-http-verb-image-load'");
    expect(nativeSmoke).toContain('https://i.verb.tw/WJbbWFLs.jpg');
  });

  it('enforces v0.5.3 stability contracts (thread-safe WS listeners, orphan WS close, Android error/bar/intent guards, iOS DNS/Safari/Vault guards, tablist overflow)', () => {
    const iosPlugin = readFileSync(join(root, 'ios/App/App/PttNativePlugin.swift'), 'utf8');
    const iosUrlGuards = readFileSync(join(root, 'ios/App/App/PttNativePlugin+UrlGuards.swift'), 'utf8');
    const iosSystem = readFileSync(join(root, 'ios/App/App/PttNativePlugin+System.swift'), 'utf8');
    const iosVault = readFileSync(join(root, 'ios/App/App/PttNativePlugin+Vault.swift'), 'utf8');
    const androidPlugin = readFileSync(join(root, 'android/app/src/main/java/dev/cmwang/minptt/PttNativePlugin.java'), 'utf8');
    const androidWs = readFileSync(join(root, 'android/app/src/main/java/dev/cmwang/minptt/PttNativeWebSocketManager.java'), 'utf8');
    const androidGuards = readFileSync(join(root, 'android/app/src/main/java/dev/cmwang/minptt/PttNativeUrlGuards.java'), 'utf8');
    const androidSys = readFileSync(join(root, 'android/app/src/main/java/dev/cmwang/minptt/PttNativeSystemHelper.java'), 'utf8');
    const mainActivity = readFileSync(join(root, 'android/app/src/main/java/dev/cmwang/minptt/MainActivity.java'), 'utf8');
    const pttNativeTs = readFileSync(join(root, 'src/native/pttNative.ts'), 'utf8');
    const readerTsx = readFileSync(join(root, 'src/components/Reader/ArticleReader.tsx'), 'utf8');

    // C-H1 / C-L1: iOS synchronized listenerLock + nullable removeAllListeners tearing down orphan WS
    expect(iosPlugin).toContain('let listenerLock = NSRecursiveLock()');
    expect(iosPlugin).toContain('override public func removeAllListeners(_ call: CAPPluginCall?)');
    expect(iosPlugin).toContain('override public func notifyListeners(');
    expect(iosPlugin).toContain('self?.teardownSocketLocked()');

    // C-H2 / C-L1 / C-M2: Android synchronized safeListeners + orphan WS close + config change bar reapply
    expect(androidPlugin).toContain('private final Object listenerLock = new Object();');
    expect(androidPlugin).toContain('public void removeAllListeners()');
    expect(androidPlugin).toContain('webSocketManager.closeSocketInternal(false);');
    expect(androidPlugin).toContain('handleOnConfigurationChanged');
    expect(androidSys).toContain('reapplySystemBarBackground');
    expect(androidWs).toContain('isValidStandardBase64(dataBase64)');
    expect(androidWs).toContain('catch (RuntimeException ex)');

    // C-M1: classifyIoErrorCode checks ResponseTooLargeException & timeout before httpCall.isCanceled()
    const tooLargeIdx = androidGuards.indexOf('e instanceof ResponseTooLargeException');
    const timeoutIdx = androidGuards.indexOf('e instanceof InterruptedIOException');
    const canceledIdx = androidGuards.indexOf('httpCall != null && httpCall.isCanceled()');
    expect(tooLargeIdx).toBeGreaterThan(-1);
    expect(timeoutIdx).toBeGreaterThan(-1);
    expect(canceledIdx).toBeGreaterThan(tooLargeIdx);
    expect(canceledIdx).toBeGreaterThan(timeoutIdx);

    // C-M4: MainActivity strips stale ACTION_VIEW on savedInstanceState != null and updates intent in onNewIntent
    expect(mainActivity).toContain('stripStaleDeepLinkIntent(getIntent(), savedInstanceState != null)');
    expect(mainActivity).toContain('setIntent(intent);');

    // C-M3 / C-L2 / C-L3: iOS bounded DNS, no stacked SFSafariViewController, vault cleanup status check
    expect(iosUrlGuards).toContain('enum DnsValidationResult');
    expect(iosSystem).toContain('top is SFSafariViewController');
    expect(pttNativeTs).toContain("code === 'PRESENTATION_BUSY'");
    expect(iosVault).toContain('func ensureFreshInstallKeychainCleanupLocked() -> OSStatus');

    // Reader push filter tablist must not vertically scroll or extend underline below border
    expect(readerTsx).toContain('overflow-x-auto overflow-y-hidden overscroll-x-contain border-b');
    expect(readerTsx).not.toContain('inset-x-0 -bottom-px h-0.5');

    // Native consumable tip jar (StoreKit 2 + Google Play Billing 9.x) parity & store-channel gate
    const iosBilling = readIosPlugin('PttNativePlugin+Billing.swift');
    expect(iosPlugin).toContain('name: "getTipProducts"');
    expect(iosPlugin).toContain('name: "purchaseTip"');
    expect(iosBilling).toContain('import StoreKit');
    expect(iosBilling).toContain('dev.cmwang.minptt.tip.');
    expect(iosBilling).toContain('Transaction.updates');
    expect(iosBilling).toContain('Transaction.unfinished');
    expect(iosBilling).toContain('product.type == .consumable');

    const androidBilling = readAndroidPlugin('PttNativeBillingManager.java');
    expect(androidPlugin).toContain('public void getTipProducts(PluginCall call)');
    expect(androidPlugin).toContain('public void purchaseTip(PluginCall call)');
    expect(androidPlugin).toContain('billingManager.destroy()');
    expect(androidBilling).toContain('dev.cmwang.minptt.tip.');
    expect(androidBilling).toContain('enableAutoServiceReconnection()');
    expect(androidBilling).toContain('enablePendingPurchases(');
    expect(androidBilling).toContain('consumeAsync(');
    expect(androidBilling).toContain('consumingTokens');
    expect(androidBilling).toContain('prefsLock');
    expect(androidBilling).toContain('reconcileGeneration');
    expect(androidBilling).toContain('clearPendingTipReconciliationIfClean(');
    expect(androidBilling).toContain('BillingClient.ConnectionState.CONNECTING');
    expect(androidBilling).toContain('client != billingClient');
    expect(androidBilling).toContain('!consumingTokens.isEmpty()');
    expect(androidBilling).toContain('hasActiveConsume = true');
    expect(androidBilling).toContain('if (hasActiveConsume)');
    expect(androidBilling).toContain('if (consumingTokens.isEmpty())');
    expect(androidBilling).toContain('allowReplaceDuringActiveFlow');
    const onResumeIdx = androidBilling.indexOf('void onResume()');
    const onResumeEnd = androidBilling.indexOf('private void scheduleResumeFallback', onResumeIdx);
    const onResumeSlice = androidBilling.slice(onResumeIdx, onResumeEnd);
    expect(onResumeSlice.indexOf('scheduleResumeFallback(')).toBeGreaterThan(-1);
    expect(onResumeSlice.indexOf('reconcileUnconsumedTipPurchases(')).toBeGreaterThan(-1);
    expect(onResumeSlice.indexOf('scheduleResumeFallback(')).toBeLessThan(
      onResumeSlice.indexOf('reconcileUnconsumedTipPurchases('),
    );

    const androidGradle = readFileSync(join(root, 'android/app/build.gradle'), 'utf8');
    expect(androidGradle).toContain('com.android.billingclient:billing:9.2.1');

    const tipJarTs = readFileSync(join(root, 'src/lib/tipJar.ts'), 'utf8');
    expect(tipJarTs).toContain("channel === 'appstore' && platform === 'ios'");
    expect(tipJarTs).toContain("channel === 'playstore' && platform === 'android'");
  });

  it('keeps uploadImage failure diagnostics in parity and isolates CI --live-http block handling', async () => {
    const iosMedia = readIosPlugin('PttNativePlugin+Media.swift');
    const androidMedia = readAndroidPlugin('PttNativeMediaManager.java');
    for (const key of [
      'primaryProvider',
      'primaryReason',
      'primaryStatus',
      'fallbackProvider',
      'fallbackReason',
      'fallbackStatus',
      '圖片上傳失敗，請稍後再試',
      'UPLOAD_FAILED',
    ]) {
      expect(iosMedia, `iOS media missing ${key}`).toContain(key);
      expect(androidMedia, `Android media missing ${key}`).toContain(key);
    }

    const wf = readFileSync(join(root, '.github/workflows/native-verify.yml'), 'utf8');
    const mobileWf = readFileSync(join(root, '.github/workflows/mobile.yml'), 'utf8');
    const bbsWf = readFileSync(join(root, '.github/workflows/bbs-e2e.yml'), 'utf8');
    const liveHttpJob = sliceBetween(wf, '  live-http:\n', '  ios-sim:\n', 'live-http job');
    const iosSimJob = sliceBetween(wf, '  ios-sim:\n', '  ios-sim-ipad:\n', 'ios-sim job');
    const androidEmuJob = wf.slice(wf.indexOf('  android-emu:\n'));
    const nativeOnBlock = sliceBetween(wf, 'on:\n', '\nconcurrency:\n', 'native-verify on block');
    expect(nativeOnBlock).toContain('workflow_dispatch:');
    expect(nativeOnBlock).not.toMatch(/^\s*(?:push|pull_request):/m);
    expect(mobileWf).not.toMatch(/^\s*ui-verify:/m);
    expect(bbsWf).not.toContain("tags:\n      - 'v*'");
    expect(liveHttpJob).toContain('runs-on: ubuntu-latest');
    expect(liveHttpJob).toContain('PTT_LIVE_HTTP_WARN_ON_BLOCK: "1"');
    expect(liveHttpJob).toContain('npm run test:live:http');
    expect(iosSimJob).not.toContain('npm run test:live:http');
    expect(iosSimJob).toContain('--live-http --skip-typecheck --keep-booted --skip-shots --warn-on-ip-block');
    expect(androidEmuJob).toContain('--live-http --skip-typecheck --keep-booted --warn-on-ip-block');
    // Offline smoke invocations must stay strictly enforced without --warn-on-ip-block.
    for (const line of wf.split('\n')) {
      if (line.includes('--warn-on-ip-block')) {
        expect(line).toContain('--live-http');
      }
    }

    for (const scriptPath of ['scripts/verify-ios-sim.mjs', 'scripts/verify-android-emu.mjs']) {
      const src = readFileSync(join(root, scriptPath), 'utf8');
      expect(src).toContain("const warnOnIpBlock = opts.warnOnIpBlock && mode === 'live-http';");
    }

    const { summarizeNativeSmokeReport } = await import('./lib/native-smoke-bundle.mjs');
    const sample = {
      passed: 2,
      failed: 4,
      checks: [
        { name: 'ok-1', ok: true, ms: 1 },
        { name: 'ok-2', ok: true, ms: 1 },
        { name: 'ptt', ok: false, ms: 10, blockedBy: 'ptt_http' },
        { name: 'up', ok: false, ms: 10, blockedBy: 'upload_host' },
        { name: 'photos', ok: false, ms: 45_000, blockedBy: 'ios_photos_daemon' },
        { name: 'real', ok: false, ms: 10 },
      ],
    };
    expect(summarizeNativeSmokeReport(sample, { warnOnIpBlock: false })).toEqual({
      total: 6,
      passed: 2,
      warned: 0,
      hardFailed: 4,
    });
    expect(summarizeNativeSmokeReport(sample, { warnOnIpBlock: true })).toEqual({
      total: 6,
      passed: 2,
      warned: 3,
      hardFailed: 1,
    });
    // Preserves extra log-only failure counts (e.g. liveBbsGuard) and ignores unknown blockedBy values.
    expect(
      summarizeNativeSmokeReport(
        {
          passed: 1,
          failed: 2,
          checks: [
            { name: 'ok-1', ok: true, ms: 1 },
            { name: 'unknown', ok: false, ms: 1, blockedBy: 'something_else' },
          ],
        },
        { warnOnIpBlock: true },
      ),
    ).toEqual({
      total: 2,
      passed: 1,
      warned: 0,
      hardFailed: 2,
    });
  });

  it('enforces v0.5.18 native lifecycle, streaming, billing, DNS, and Info.plist hardening contracts', () => {
    const mainActivity = readFileSync(
      join(root, 'android/app/src/main/java/dev/cmwang/minptt/MainActivity.java'),
      'utf8',
    );
    const androidGuards = readAndroidPlugin('PttNativeUrlGuards.java');
    const androidMedia = readAndroidPlugin('PttNativeMediaManager.java');
    const androidBilling = readAndroidPlugin('PttNativeBillingManager.java');
    const androidSys = readAndroidPlugin('PttNativeSystemHelper.java');
    const androidPlugin = readAndroidPlugin('PttNativePlugin.java');
    const iosVc = readFileSync(join(root, 'ios/App/App/AppBridgeViewController.swift'), 'utf8');
    const iosUrlGuards = readIosPlugin('PttNativePlugin+UrlGuards.swift');
    const iosSystem = readIosPlugin('PttNativePlugin+System.swift');
    const iosPlugin = readIosPlugin('PttNativePlugin.swift');
    const infoPlist = readFileSync(join(root, 'ios/App/App/Info.plist'), 'utf8');

    expect(mainActivity).toContain('pendingRendererRecreate');
    expect(mainActivity).toContain('Lifecycle.State.STARTED');
    expect(mainActivity).toContain('mainHandler.post(');
    expect(mainActivity).toContain('-RENDERER_RECOVERY_COOLDOWN_MS');
    expect(mainActivity).toContain('configureWebViewViewportGuards');
    expect(mainActivity).toContain('ViewCompat.setOnApplyWindowInsetsListener');
    expect(mainActivity).toContain('WindowInsetsCompat.Type.ime()');
    expect(mainActivity).toContain('ViewCompat.onApplyWindowInsets');
    expect(mainActivity).toContain('setOnScrollChangeListener');
    expect(mainActivity).toContain('resettingWebViewScroll');
    expect(mainActivity).not.toContain('WindowInsetsCompat.CONSUMED');

    expect(androidGuards).toContain('1_048_576L');
    expect(androidGuards).toContain('codePointAt');
    expect(androidMedia).toContain('minptt-save-');
    expect(androidMedia).toContain('pendingSaveImageCall');
    expect(androidBilling).toContain('PREFS_EXECUTOR');
    expect(androidBilling).toContain('ConnectionState.CONNECTED');
    expect(androidBilling).toContain('pending && targetGen == lastWrittenReconcileGen');
    expect(androidBilling).not.toContain('writePendingTipReconciliation(true, -1L)');
    expect(androidSys).toContain('ActivityNotFoundException');
    expect(androidSys).toContain('isFinishing()');
    expect(androidPlugin).toContain('releaseCall(');
    expect(androidPlugin).not.toContain('unwrapCall(');

    expect(iosVc).toContain('lastAppliedKeyboardFormatted');
    expect(iosVc).toContain('func resetKeyboardInsetCache()');
    expect(iosVc).toContain('keyboardIsLocalUserInfoKey');
    expect(iosVc).toContain('keyboardDidHideNotification');
    expect(iosVc).toContain('setContentOffset(.zero, animated: false)');
    expect(iosUrlGuards).toContain('case networkError');
    expect(iosSystem).toContain('top is UIActivityViewController');
    expect(iosPlugin).toContain('releaseCall(');
    expect(infoPlist).not.toContain('UISceneStoryboardFile');
    expect(infoPlist).not.toContain('UIMainStoryboardFile');
  });
});
