---
name: native-verify
description: >-
  Run MinPtt's automated native client verification inside real iOS Simulator
  (`npm run verify:ios*`) and Android Emulator / USB device (`npm run verify:android*`),
  compiling the actual Swift/Java Capacitor shells (`App.app` / `app-debug.apk`),
  exercising `PttNative` bridge methods (Keychain/Keystore, URL/Origin allowlists,
  SSRF guards, `saveImage` to Photos/MediaStore, device info, clipboard), verifying
  real WKWebView / Android WebView rendering, and (for explicit human-only
  readonly checks) running a single anti-DDoS-guarded native BBS login
  (`--live-bbs --scope=readonly`, sharing `src/bbs/liveGuard.ts`; write scopes
  and agent-initiated runs are forbidden).
  Use whenever modifying `ios/`, `android/`, `src/native/`, `capacitor.config.ts`,
  native-specific CSS/hooks, `saveImage`, or `connectNative` in `src/bbs/session.ts`.
---

# MinPtt Native Simulator & Device Verification

`npm run verify:ui` runs inside desktop Headless Chrome CDP and cannot compile Swift/Java, verify `PttNative` plugin registration (`SceneDelegate` / `MainActivity`), test Apple Keychain / `AndroidKeyStore`, test real `saveImage` (`PHPhotoLibrary` vs. Android `MediaStore`), catch `WKWebView` / Android `WebView` quirks, or test iPhone Duo / iOS Dynamic Type / Android `KEYCODE_BACK` / native `connectNative` WebSocket token correlation.

## 1. Four Verification Modes

| Mode | Commands | Network / PTT | When to Run |
| :--- | :--- | :--- | :--- |
| **Offline (default)** | `npm run verify:ios` / `npm run verify:android` | **0 network, 0 BBS logins** (bundled `demo-snapshot.json` + golden fixtures; `DemoBanner` hidden) | Mandatory after any `ios/`, `android/`, `src/native/`, `capacitor.config.ts`, `connectNative`, or native-only CSS/hook edit. |
| **Isolated Test Site (`--docker-bbs`)** | `npm run verify:ios:docker` / `npm run verify:android:docker` (add `-- --profile nest`, `:web` / `-- --with-web` for real `boardd` + `ptt/pttweb` on `:3080`, or `-- --mock-bbs`) | **100% loopback `127.0.0.1` only, 0 formal PTT hits** (routes `https://www.ptt.cc` & `wss://ws.ptt.cc/bbs` via debug-only `#if DEBUG` / `src/debug/` transport rewrite to `scripts/lib/ptt-test-site.mjs` ↔ local Docker `pttbbs` `:3023` + optional real `pttweb` `:3080`; never touches `liveGuard`) | Whenever verifying real native `PttNative` HTTP HTML parsing, Over-18 redirects, `Origin` pinning, or full post/push/edit/delete/favorites/mail flows on iOS/Android. Pass `--with-web` (with `npm run bbs:docker:up:web`) to proxy HTTP through official `boardd` + `ptt/pttweb` (`/search`, `/cls/5`, `/poll` delta). Pass `--mock-bbs` only to smoke-test the native bridge when Docker is absent locally (clearly tagged `isMock: true`). |
| **Live HTTPS (`--live-http`)** | `npm run verify:ios:live` / `npm run verify:android:live` | Stateless `www.ptt.cc` HTTPS + `cmwang.dev/minptt/apple-touch-icon.png` (`7.2 KB`), **0 BBS logins, 0 writes** | **ONLY** when modifying `saveImage`, `httpGet`, TLS/cookies, `over18`, or `www.ptt.cc` parsing (or explicitly asked). Do NOT run reflexively on unrelated changes. |
| **Live BBS (`--live-bbs`)** | `npm run verify:ios:live-bbs -- --scope=readonly` / `verify:android:live-bbs` | **Strictly 1 native BBS login, readonly only** (shares `src/bbs/liveGuard.ts` **24h cooldown** & **`1/h`, `1/24h`** budget; write scopes & `PTT_LIVE_FORCE=1` permanently disabled) | **NEVER agent-initiated.** Human-only when explicitly requested for that exact single device after `npm run test:live:status` is `READY`. **NEVER** run in CI, retry loops, `--all-devices`, or back-to-back iOS + Android on the same day. |

## 2. Common Commands

```bash
# Offline (default, deterministic)
npm run verify:ios
node scripts/verify-ios-sim.mjs --device "iPhone Duo"
node scripts/verify-ios-sim.mjs --all-devices          # iPhone 18 Pro + iPhone Duo + iPad Pro 13"
npm run verify:android
node scripts/verify-android-emu.mjs --serial <adb-id> # run directly on a plugged-in real Android phone

# Live HTTPS + real image download (0 BBS logins)
npm run verify:ios:live
npm run verify:android:live

# Guarded Live BBS (NEVER agent-initiated; readonly only; standard/full permanently disabled)
node scripts/verify-ios-sim.mjs --live-bbs --dry-run  # 0 network; inspect cooldown/lock/creds
npm run verify:ios:live-bbs -- --scope=readonly       # 1 WS, keepalive/favorites/mail read (0 writes)
npm run verify:android:live-bbs -- --scope=readonly   # same on Android Emulator or USB device (--serial; never same day as iOS)
```

## 3. What Gets Verified

1. **All modes (offline + live)**:
   - Real `xcodebuild -sdk iphonesimulator` (`App.app`, ad-hoc signed `CODE_SIGN_IDENTITY=-` so Keychain works) / `./gradlew assembleDebug` (`app-debug.apk`).
   - `Capacitor.isNativePlatform() === true`, `data-platform`, iOS `data-native-keyboard="ios"` & root `fontSize`.
   - `PttNative.getDeviceInfo()` (catches missing `SceneDelegate` / `MainActivity` plugin registration).
   - `httpGet` allowlist (`evil.example`, `http://`, userinfo → `INVALID_URL`).
   - `wsConnect` allowlist & `Origin` pinning (`evil.example`, `ws://`, wrong `Origin` → `INVALID_URL`).
   - SSRF, scheme & upload-input guards on `fetchLinkPreview`, `shortenUrl`, `saveImage`, and `uploadImage` (`127.0.0.1`, `169.254.169.254`, `[::1]`, raw userinfo, `ftp://`, `javascript:`, `file://`, invalid MIME `text/html`/`image/svg+xml`, empty/invalid base64).
   - Keychain / `AndroidKeyStore` round-trip (`saveCredentials` / `loadCredentials` / `listSavedAccounts` / `clearCredentials`) with throwaway `__minptt_smoke__` (always cleaned up in `finally`).
   - `copyToClipboard` sanity check.
   - Real WebView rendering & zero horizontal overflow across Hot Articles (Dark), Boards, NBA `[BOX ]` (`M.1798265140.A.C62`) auto 80-col Board Mode (`.ptt-board-mode`), and Settings (Light theme toggle + Bug Report `BottomSheet` open / `Escape` close + restore Dark & Hot root).
   - Android additionally sends `adb shell input keyevent KEYCODE_BACK` at the root screen and asserts the app stays alive (double-back-to-exit).
   - Zero uncaught `window.error` or `unhandledrejection`.
   - Saves `report.json`, console/logcat logs, and PNG screenshots (`01-hot-dark.png`, `02-nba-board-mode.png`, `03-settings-light.png`, `04-bug-report-light.png` in offline/live modes; `01-docker-optimistic-404.png`, `02-docker-tombstone.png` in `--docker-bbs` mode) under `artifacts/verify-ios/<device>/` or `artifacts/verify-android/<device>/`. **Always inspect changed screenshots with `read_file` (or batched `npm run ui:triage` contact sheets).**
2. **Additional in `--live-http` / `--live-bbs`**:
   - Built with `VITE_DEMO_MODE=false` (authentic native UI; Bug Report preview asserts real iOS/iPadOS/Android platform, NOT Demo).
   - Real `PttNative.httpGet('https://www.ptt.cc/bbs/hotboards.html')` → HTTP 200.
   - Real `PttNative.saveImage('https://cmwang.dev/minptt/apple-touch-icon.png')` → `{ saved: true }` (iOS pre-grants `photos-add` via `simctl privacy` to test `PHPhotoLibrary`; Android verifies the PNG was written to `/sdcard/Pictures/MinPtt/` via `adb shell ls` and deletes it afterward).
   - Real `PttNative.saveImage('https://cmwang.dev/minptt/')` → rejects with `UNSUPPORTED_CONTENT_TYPE`.
   - Real `PttNative.shortenUrl('https://cmwang.dev/minptt/')` → HTTPS URL on pinned `is.gd` or `tinyurl.com` host (`provider` verified).
   - Real `PttNative.uploadImage` (69-byte 1×1 PNG) → HTTPS URL on pinned `iili.io`, `freeimage.host`, or `catbox.moe` host (`provider` verified).
3. **Additional in `--live-bbs`**:
   - Single-use ephemeral `127.0.0.1:<port>` credential handoff (Android uses `adb reverse` + debug-only `android/app/src/debug/res/xml/network_security_config_debug.xml`); credentials are **never** baked into `dist/`, `App.app`, `APK`, logs, or `report.json`.
   - Hard-caps native `PttNative.wsConnect` to **1** call and verifies a finite numeric `C1` `token` is returned.
   - Runs **`readonly` only** (login + `TELNET_NOP` + favorites + mailbox read) with `1.2s` pacing between BBS ops. Automated write scopes (`standard` / `full`) are permanently disabled; verify post/push/edit/delete/mail manually on-device at human speed (`docs/manual-qa.md`).
   - On ANY PTT DDoS/BOT, rate-limit, account-warning, or auth-failure marker: disconnects immediately, skips remaining steps & cleanup, and persists the exact lockout into `os.tmpdir()/minptt-ptt-live-cooldown.json`.

## 4. Safety Invariants

- **Zero leakage into release builds**: `src/main.tsx` dynamically imports `./lib/nativeSmoke` strictly behind `if (import.meta.env.VITE_NATIVE_SMOKE === '1')`. Never set `VITE_NATIVE_SMOKE*` in release scripts, `mobile.yml`, `testflight-nightly.yml`, `playstore-nightly.yml`, `pages.yml`, `export-appstore-ipa`, or `.env*` (enforced by `scripts/native-bridge.test.mjs`). The dedicated `.github/workflows/native-verify.yml` workflow builds disposable simulator/debug binaries strictly for testing and never uploads compiled `.apk`/`.ipa`/`.aab`/`.app` artifacts. `android/app/src/main/AndroidManifest.xml` MUST stay free of `usesCleartextTraffic` / `networkSecurityConfig`.
- **Single-device & anti-DDoS**: `--live-bbs` refuses `process.env.CI`, refuses `--all-devices` (`deviceCount !== 1`), refuses `--skip-build`, and shares the exact same `minptt-ptt-live.lock` and `minptt-ptt-live-cooldown.json` as `npm run test:live`.
- **Real iOS device**: `xcrun simctl` targets iOS Simulators; for physical iPhones without local Xcode signing profiles, verify on the latest `TestFlight` Nightly using `docs/manual-qa.md`.

## 5. Android One-Time Setup (macOS Apple Silicon, ~8–10 GB disk)

Confirm free disk space (`df -h /`) and ask the user before installing (skip step 1 if `/opt/homebrew/opt/openjdk@21` is already installed):

```bash
brew install openjdk@21
brew install --cask android-commandlinetools
export JAVA_HOME="$(brew --prefix openjdk@21)/libexec/openjdk.jdk/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk"
mkdir -p "$ANDROID_HOME"
yes | sdkmanager --sdk_root="$ANDROID_HOME" --licenses
sdkmanager --sdk_root="$ANDROID_HOME" \
  "platform-tools" "emulator" "platforms;android-36" "build-tools;35.0.0" \
  "system-images;android-35;google_apis;arm64-v8a"
# Copy (do not symlink) Homebrew cmdline-tools so avdmanager resolves ANDROID_HOME cleanly:
mkdir -p "$ANDROID_HOME/cmdline-tools"
cp -R /opt/homebrew/share/android-commandlinetools/cmdline-tools/latest "$ANDROID_HOME/cmdline-tools/latest"
echo "no" | "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd -n MinPtt_API_35 \
  -k "system-images;android-35;google_apis;arm64-v8a" -d pixel_8 --force
# Enable hardware GPU & 4 GB RAM (avdmanager defaults to no GPU / 2 GB, causing slow boots & System UI ANRs):
sed -i '' 's/^hw\.gpu\.enabled=no/hw.gpu.enabled=yes/; s/^hw\.ramSize=2G/hw.ramSize=4G/' \
  "$HOME/.android/avd/MinPtt_API_35.avd/config.ini"
```

`scripts/verify-android-emu.mjs` automatically detects `/opt/homebrew/opt/openjdk@21` and `~/Library/Android/sdk`.
