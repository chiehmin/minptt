# MinPtt — Engineering & Agent Guide

MinPtt is a zero-ad, zero-server, open-source cross-platform PTT client packaged as a standalone **Android APK**, signed **Google Play AAB**, **unsigned ARM64 iOS IPA** (manual install via Sideloadly), signed **App Store / TestFlight IPA**, and optional **Web PWA** (`chiehmin/minptt`, site at `https://cmwang.dev/minptt/`).

---

## 1. Architecture Overview

- **Zero-Server Native Mobile Mode (`VITE_MOBILE_BUILD=1` / Capacitor 8)**:
  - Runs 100% on-device with no developer relay server.
  - Native plugin **`PttNative`** (`src/native/pttNative.ts`):
    - **Android**: `android/app/src/main/java/dev/cmwang/minptt/PttNativePlugin.java` (`OkHttp` TLS HTTP + WebSocket with `Origin: https://term.ptt.cc`, `AndroidKeyStore` AES-256-GCM encrypted v2 multi-account credential vault with `deactivateOnly` logout retention & `listSavedAccounts`, Chrome Custom Tabs, Android Share sheet).
    - **iOS**: `ios/App/App/PttNativePlugin.swift` (`URLSession` + `URLSessionWebSocketTask` with `Origin: https://term.ptt.cc`, Apple Keychain `kSecClassGenericPassword` encrypted v2 multi-account vault, `SFSafariViewController`, `UIActivityViewController`).
  - Client-side HTML parsing (`src/lib/pttHtmlParser.ts` via native `DOMParser`, incl. full ANSI `f0..f7`/`b0..b7`/`hl` tokens, conservative 80-col `hasAnsiArt` detection in `shared/pttParserCore.ts` — `detectHasAnsiArt` ignores prose `b1..b7` highlights without layout padding/multi-cell density, pure `─`/`═` dividers, single-line block kaomoji/redactions, 1-col pasted `Q` AID boxes, scattered double-spaced prose, and photo-heavy/long-prose posts with only a tiny embedded table — with `2ch` SVG box-drawing cells in `src/components/Reader/boardModeCells.tsx`, and metaline-stripped fallback recovery), real-time push hydration via `www.ptt.cc`'s `#article-polling` `/v1/longpoll` + `/poll` delta endpoints (`src/api/pttApi.ts`, `server/pttClient.ts`), Hot Articles aggregation (`shared/hotRank.ts`, `src/lib/hotThumbnailHydrator.ts` with 48 KB native `maxBytes` cap), full-site board search (`src/data/pttBoardDirectory.ts`), and opt-out cookieless Umami telemetry with `mp-edge` failover (`src/lib/analytics/`).
- **Optional Web PWA / Self-Host Mode (`server/`)**:
  - Lightweight Hono + `ws` server (`server/index.ts`, `server/pttClient.ts`, `server/pttParser.ts`, `server/wsRelay.ts`) serving `dist/` and proxying `www.ptt.cc` / `wss://ws.ptt.cc/bbs` for local testing and optional desktop/NAS self-hosting. Treat **server-only** refactors as lower priority than zero-server native/shared fixes unless they address client/shared parity drift.
- **Headless PTT BBS Engine (`src/bbs/`)**:
  - `protocol.ts`: HTTP preface strip, Telnet IAC / NAWS (`80×24`), seamless Big5 → UTF-8 auto-switch.
  - `screen.ts`: 24×80 double-width CJK ANSI screen emulator.
  - `prompts.ts`: Pure bottom-line prompt, restriction, and PTT login-block (`detectPttLoginBlock`) detectors (strictly tested).
  - `mailParser.ts`: PTT mailbox list, pager merge, and letter content parser.
  - `liveGuard.ts`: Cooldown (`os.tmpdir()/minptt-ptt-live-cooldown.json`), global circuit-breaker, and single-login guardrails for `live.integration.test.ts`.
  - `session.ts`: Singleton `pttBbsSession` handling silent Keychain/Keystore auto-login, 4-state `accountState` (`connected | reconnecting | offline_ready | logged_out`), keepalive-only foreground resume (`handleAppResume` sends `TELNET_NOP` without eagerly opening a new WebSocket), `TELNET_NOP` keepalive, anti-DDoS/rate-limit cooldown guards, FIFO serialized operation queue (`runQueuedOp`), in-flight deduplication (`inFlightMailList`, `inFlightFavorites`), classic & 2026 multiline push, post/reply (`Ctrl-P` / `y` returning `{ aid, articleId }`), push-safe article editing (`editArticleTitle` `T` / `editArticleBody` `E` / combined `editArticle`), delete article (`d`), multi-page auto-synced favorites + safe two-way `addFavoriteBoard`/`removeFavoriteBoard`/`moveFavoriteBoard`, and mailbox CRUD.
- **UI Isolation & Strict TypeScript**:
  - `ErrorBoundary` (`src/components/Layout/ErrorBoundary.tsx`) wraps the root app (`src/main.tsx`), major panels, and lazy-loaded modals (`src/App.tsx`) so isolated render errors never blank the entire app.
  - Both `tsconfig.json` and `tsconfig.server.json` enforce `strict`, `noUnusedLocals`, `noUnusedParameters`, and `noFallthroughCasesInSwitch`.
- **Shared Core (`shared/`)**:
  - `aid.ts`: Deterministic 48-bit `pttbbs` `#AID` ↔ `M./G.` conversion, Big5 byte budgeting (`splitPushText`), and `#AID` / PTT URL direct-jump parser (`parseArticleJumpTarget`).
  - `hotRank.ts`: Time-decay + per-board diversity ranking for Hot Articles.
  - `types.ts`: Shared TypeScript contracts across client and server.

---

## 2. Common Commands

```bash
npm run dev           # Run local Hono relay + Vite dev server
npm run typecheck     # Strict TypeScript check (web + server; noUnusedLocals + noUnusedParameters)
npm run test          # Run offline Vitest unit, contract & native-bridge E2E suite (1,080+ tests; default!)
npm run perf          # Run offline deterministic search/CPU/bundle perf regression check vs scripts/perf/baseline.json
npm run perf:cdp      # Run perf check plus real Headless Chrome CDP end-to-end search benchmark (0 PTT hits)
npm run perf:update   # Refresh scripts/perf/baseline.json and append a snapshot to scripts/perf/history.jsonl
npm run perf:compare -- <file.json>  # Compare current perf run against a saved report snapshot
npm run verify:ui     # Run deterministic offline Chrome CDP UI/layout verification against golden snapshot
npm run verify:ios    # Compile & run 100% offline native smoke + screenshots on iOS Simulator (0 PTT hits)
npm run verify:ios:live # Real www.ptt.cc HTTPS + real Photos saveImage on iOS Simulator (0 BBS logins; HTTPS/saveImage changes only)
npm run verify:ios:live-bbs # Human-only readonly native BBS smoke on iOS (1 WS, 24h cooldown, 1/day; NEVER agent-initiated or in CI)
npm run verify:android # Compile & run 100% offline native smoke + screenshots on Android Emulator/USB (0 PTT hits)
npm run verify:android:live # Real www.ptt.cc HTTPS + real MediaStore saveImage on Android (0 BBS logins; HTTPS/saveImage changes only)
npm run verify:android:live-bbs # Human-only readonly native BBS smoke on Android (1 WS, 24h cooldown, 1/day; NEVER agent-initiated or in CI)
npm run fixture:fetch # Fetch one public www.ptt.cc HTTPS HTML page into scripts/fixtures/ui-golden/html/
npm run test:live     # Human-only readonly PTT BBS smoke (1 WS, 24h cooldown, 1/day; write/relogin scopes & force bypass disabled)
npm run test:live:http # Stateless www.ptt.cc HTTPS-only smoke (0 BBS logins, 0 credentials, 0 writes)
npm run test:live:dry # Dry-run liveGuard lockfile/cooldown/budget check (0 network calls)
npm run test:live:status # Print current PTT live cooldown/lockout state and rolling budget
npm run bbs:docker:up # Pull & start isolated Docker pttbbs (classic) on 127.0.0.1:3023 (0 PTT hits)
npm run bbs:docker:up:nest # Pull & start isolated Docker pttbbs (CONFIG_NEST) on 127.0.0.1:3023 (0 PTT hits)
npm run bbs:docker:build # Build from source & start classic Docker pttbbs (also bbs:docker:build:nest)
npm run bbs:docker:down # Stop & remove disposable Docker pttbbs container (resets seeded state)
npm run test:bbs:docker # Run classic read/write BBS E2E suite against local Docker pttbbs (0 PTT hits; also test:bbs:docker:nest & CI bbs-e2e.yml)
npm run build:mobile  # Build standalone mobile web bundle (VITE_MOBILE_BUILD=1)
npm run build:mobile:appstore  # Build App Store mobile bundle (disables in-app self-update)
npm run build:mobile:playstore # Build Play Store mobile bundle (disables in-app self-update)
npm run build         # Build Web PWA + Node server
npm run demo:snapshot # Refresh static PTT snapshot for offline/GitHub Pages demos
npm run categories:sync # Rebuild hot-board static category lists (www.ptt.cc HTTPS only; 0 BBS logins; `--check-age <days>` / `--dry-run`)
npm run build:demo    # Build Stable Web Demo (/minptt/demo/, VITE_DEMO_MODE=true)
npm run build:demo:nightly  # Build Nightly Web Demo (/minptt/demo/nightly/)
npm run build:pages   # Snapshot + Stable/Nightly demos + assemble full _site/ distribution
npm run build:site    # Assemble GitHub Pages distribution (_site/ & latest-release.json)
npm run version:sync -- <X.Y.Z>  # Sync version across all 9 tracked files (package/lock, Android, iOS, fallbacks)
npm run version:check # Verify all 9 tracked version files match
npm run icons         # Regenerate Web PWA, iOS 1024px AppIcon & Android Adaptive PNGs from public/favicon.svg
npm run screenshots   # Capture fresh Desktop/Mobile screenshots & README/OG composites via local Chrome CDP
npm run screenshots:ios  # Capture App Store iPhone 6.9" screenshots via iOS Simulator (simctl)
npm run screenshots:ios:duo-outer  # Capture App Store iPhone Duo 3x outer screenshots (1398x2034)
npm run screenshots:ios:duo-inner  # Capture App Store iPhone Duo 3x inner screenshots (2007x2853; reuses build)
npm run playstore:assets # Generate Google Play Store graphic assets
npm run wiki:push     # Publish docs/wiki/*.md to the GitHub Wiki repository
```

---

## 3. PTT Anti-DDoS & Live Testing Policy (Mandatory)

PTT enforces strict server-side rate-limiting and `[PTT DDoS/BOT 偵測系統]` lockouts on repeated `wss://ws.ptt.cc/bbs` logins. Every agent and contributor MUST follow these rules:

1. **Default to offline tests (`npm run test`)**:
   - Use `npm run test` (1,080+ offline unit, contract, BBS protocol, and native-bridge E2E tests) for **all** everyday development, refactoring, UI, parser, and verification work.
   - **NEVER** initiate `npm run test:live`, `npm run verify:ios:live-bbs`, `npm run verify:android:live-bbs`, or `--live-bbs` autonomously as an agent — and **NEVER** run them in CI, retry loops, watch mode, or back-to-back across iOS and Android. (Even when modifying `src/bbs/`, verify offline with unit/multi-packet tests and ask the user to confirm manually on-device instead.)
   - **Do NOT** run `--live-http` (`verify:ios:live`, `verify:android:live`, `test:live:http`) reflexively either; run them **only** when modifying HTTPS / `httpGet` / `saveImage` / TLS / `www.ptt.cc` parsing code or when explicitly asked by the user.
2. **Strict human-only gate for live BBS tests (`readonly` only, 1 WS end-to-end)**:
   - Run `npm run test:live` / `--live-bbs` **ONLY** when the user explicitly requests that exact single run in the current turn AND `npm run test:live:status` is clear — and **never** run both iOS and Android live BBS on the same day.
   - Live BBS scripts are mechanically locked to **`readonly` only** (`standard` and `full` automated post/push/edit/delete/mail write scopes are **permanently disabled** because rapid automated write bursts trigger PTT DDoS/BOT bans; verify write flows manually on-device at human speed).
   - `src/bbs/liveGuard.ts` mechanically caps every run to **strictly 1 single WebSocket connection end-to-end** (`MAX_RELOGIN_WS_CONNECTIONS = 1`; `PTT_LIVE_RELOGIN_TEST=1` is permanently disabled), an atomic cross-process lockfile (`minptt-ptt-live.lock`), a **24-hour minimum cooldown**, and a rolling **1/hour, 1/24h** budget stored in `os.tmpdir()/minptt-ptt-live-cooldown.json`.
   - **`PTT_LIVE_FORCE=1` is permanently removed/ignored** — agents must never pass it or `PTT_LIVE_OVERRIDE_LOCKOUT`. Only a human after manually confirming the account is unlocked may pass `PTT_LIVE_OVERRIDE_LOCKOUT=I_VERIFIED_UNLOCKED`.
3. **Immediate hard stop on DDoS/BOT or rate-limit errors**:
   - If `beforeAll` or ANY live test sees `[PTT DDoS/BOT 偵測系統]`, `暫停連線`, `PTT 防護系統`, or `登入太頻繁`, **abort immediately** and **DO NOT retry or probe again** — retries extend PTT's lockout timer (PTT can issue 335h / 14-day+ pauses).
   - `LiveCircuitBreaker` in `src/bbs/liveGuard.ts` enforces this automatically (including raw pre-auth WebSocket frames and HTTP 403/429/503 upgrade responses): it immediately terminates active sockets, records `pttBlockedError`, skips all remaining tests without opening another WebSocket or attempting teardown re-logins, and writes an immediate lockout (`max(60m, parsed recovery × 1.25)` up to 30d for DDoS/BOT, `24h` for account warnings or auth failures, `10m` for overload/maintenance) to `minptt-ptt-live-cooldown.json`.
4. **App-side anti-storm invariants (do not weaken in `src/bbs/` or `src/api/`)**:
   - **Stateless HTTPS reading**: Browsing boards, reading articles, hot feeds, and live push polling always run over `www.ptt.cc` HTTPS — never require a BBS WebSocket just to read.
   - **Fast block detection (`detectPttLoginBlock` in `src/bbs/prompts.ts`)**: Detect `[PTT DDoS/BOT 偵測系統]` / `暫停連線` / `登入太頻繁` immediately on the initial screen, after username, and post-login (before waiting for 9s timeouts), parse PTT's full recovery duration (clamped **5m–14d / 336h**, default 15m), and tear down transport cleanly.
   - **Persisted per-account cooldown (`minptt_bbs_login_cooldown_v2` in `localStorage`)**: Persist `ddos_bot` cooldowns (up to **14d / 336h**) per account across app reloads/restarts so restarting the app cannot bypass lockout protection while keeping cooldowns and login errors isolated across saved accounts; disable `立即重連` buttons while `ddosBlockedUntil` is active.
   - **Hard guard & auto-login anti-storm guard (`src/bbs/session.ts`)**: Preserve the **60s hard guard** (`DDOS_HARD_GUARD_MS = 60_000`) preventing immediate manual retry storms after a DDoS/BOT block, and the persisted per-account auto-login anti-storm guard (`AUTO_LOGIN_GUARD_STORAGE_KEY = 'minptt_bbs_autologin_guard_v1'`): `AUTO_LOGIN_MIN_INTERVAL_MS = 3 * 60 * 1000` (3m minimum interval), max `AUTO_LOGIN_MAX_PER_WINDOW = 3` attempts per `AUTO_LOGIN_WINDOW_MS = 15 * 60 * 1000`, and `AUTO_LOGIN_FAILURE_BACKOFF_MS = [30_000, 120_000, 300_000, 900_000]` (30s / 2m / 5m / 15m failure backoff) preventing foreground/network flaps from hammering login.
   - **Keepalive (`TELNET_NOP`)**: Keep the 120s `IAC NOP` (`0xFF 0xF1`) heartbeat intact so idle authenticated sockets stay alive instead of dropping and re-logging in.

---

## 4. Critical Engineering Invariants (Do Not Break)

### Native Bridge & Platform Contracts (`scripts/native-bridge.test.mjs`)
1. **iOS `SceneDelegate.swift` trap**: Capacitor 8's iOS template instantiates a view controller directly in `SceneDelegate.swift`, bypassing `Main.storyboard`. `SceneDelegate.swift` **MUST** mount `AppBridgeViewController()` (never bare `CAPBridgeViewController()`), otherwise `PttNative` is never registered on iOS.
2. **Android `MainActivity.java`**: `registerPlugin(PttNativePlugin.class)` **MUST** be called before `super.onCreate(savedInstanceState)`.
3. **iOS Zoom Lock, Native Keyboard Viewport Lock & Shake-to-Undo Suppression**:
   - Both `index.html` (`maximum-scale=1.0, user-scalable=no`) and `AppBridgeViewController.swift` (`bouncesZoom = false`, `maximumZoomScale = 1.0`, pinch disabled) must remain intact so focusing inputs never leaves the app zoomed in.
   - `AppBridgeViewController.swift` also locks the outer `WKWebView` scroll view (`scrollView.isScrollEnabled = false`, `scrollView.bounces = false`, `scrollView.contentInsetAdjustmentBehavior = .never`, KVO `scrollOffsetObservation` snapping `contentOffset` to `.zero`) and observes `keyboardWillChangeFrameNotification` / `keyboardWillHideNotification` to sync `--keyboard-height`, `data-keyboard-open`, and `data-native-keyboard="ios"` directly on `document.documentElement` (while `src/lib/keyboardInset.ts` provides the `visualViewport` fallback for Web/PWA).
   - `AppDelegate.swift` sets `application.applicationSupportsShakeToEdit = false` so reading on iPhone never triggers native "Undo Typing" alerts.
4. **Android Double-Back-to-Exit Navigation**: `src/App.tsx` registers `@capacitor/app`'s `backButton` listener **once on mount (`[]`)** through a ref and dispatches through the LIFO overlay stack in `src/lib/backButton.ts`. At the root screen (Hot Articles, custom Boards startup root, or tablet/xl root), the first back gesture/press shows a 2-second confirmation toast (`EXIT_BACK_PROMPT_MESSAGE`, `EXIT_BACK_CONFIRM_WINDOW_MS = 2000`) and only a second back within that window calls `CapApp.exitApp()` (resetting on navigation, overlay dismissal, or app state changes so accidental single swipes never exit).
5. **Native Project Registration & Cross-Platform Parity**:
   - `ios/App/App.xcodeproj/project.pbxproj` is manually maintained (not Xcode synchronized folders): every new `.swift` file **must** be registered in `project.pbxproj` (`PBXFileReference`, `PBXBuildFile`, group, and `Sources` build phase). Android Gradle auto-compiles `.java` files under `android/app/src/main/java/`.
   - `scripts/native-bridge.test.mjs` relies on static regex/slice checks against `PttNativePlugin.swift` and `PttNativePlugin.java`; update it whenever splitting native files or adding `CAPPluginMethod` / `@PluginMethod` entries.
   - Keep iOS, Android, and `src/native/pttNative.ts` aligned on URL/port/userinfo allowlists, returned-URL host pinning, error codes, truncated UTF-8 decoding, `requestId` cancellation, and `NO_COOKIES` / `.never`.

### PTT BBS 24×80 Protocol Invariants (`src/bbs/prompts.ts`, `src/bbs/session.ts`)
> **High-fragility subsystem — HTTP-first & mandatory verification:** `src/bbs/` drives `wss://ws.ptt.cc/bbs` via 24×80 screen scraping and is extremely sensitive to timing, row shifts, encoding, and upstream PTT layout changes. **Always prefer stateless `www.ptt.cc` HTTPS** (or PTT's official **BoF / Lemmy API v3** `/api/v3/*` + `Prefer: bof-include="bbs"` tracked in GitHub Issue #53 — keep new contracts aligned with `shared/types.ts` and the planned `src/backend/` + `src/bof/` hybrid facade rather than coupling UI to 24×80 rows) whenever an HTTP endpoint can fulfill the feature. Avoid speculative BBS rewrites, never mix structural refactors with protocol behavior changes, and **every time you modify BBS connection, auth, queue, or WebSocket code** (`src/bbs/`, `PttNativePlugin` WS paths, `server/wsRelay.ts`, or `useBbsSession` wiring), complete the full checklist in **`docs/bbs-verification-checklist.md`** (offline gate + targeted multi-packet regression tests; NEVER initiate live BBS logins autonomously — verify writes manually on-device at human speed).

1. **Never match prompts on board article titles**: Lines `3..21` of a board screen contain user article titles (which frequently contain words like `水桶`, `確定`, `分類`, `禁止推薦`). Prompt/error detection must inspect **only bottom prompt lines (`22..23`)** or official non-board markers (`發表文章於【`, `無法發文: 未達看板要求權限`, `請輸入留言 (可多行`).
2. **Serialized FIFO Queue**: All interactive BBS operations (`fetchFavorites`, `addFavoriteBoard`, `removeFavoriteBoard`, `moveFavoriteBoard`, `pushArticle`, `postArticle`, `replyArticle`, `editArticleTitle`, `editArticleBody`, `editArticle`, `deleteArticle`, `fetchMailList`, `fetchOlderMails`, `fetchMailDetail`, `sendMail`, `deleteMail`) must execute inside `runQueuedOp(...)` instead of rejecting concurrent callers with a busy error. Concurrent `fetchMailList` and `fetchFavorites` calls share `inFlightMailList` / `inFlightFavorites`.
3. **Auth & Account State Stability**: Expose the 4-state `accountState` (`connected | reconnecting | offline_ready | logged_out`) cleanly so saved-credential users stay `offline_ready` / `reconnecting` rather than flashing logged-out chrome. `BbsSnapshot.isAuthenticated` remains `true` while `status === 'busy'`. Never emit snapshots on raw incoming WebSocket bytes — only on state/auth transitions.
4. **PTT Byte Limits & Push-Safe Editing**:
   - Post/reply titles: max **44 Big5 bytes** (`mbbsd/bbs.c` `DISP_TTLEN=46` minus 2 bytes to avoid `vkey_purge`).
   - Edit article titles (`editArticleTitle` via `T`): max **64 Big5 bytes** (`MAX_EDIT_TITLE_BYTES = 64`).
   - Edit article body (`editArticleBody` via `E`, combined via `editArticle`): **push-safe** — MUST preserve the header, `※ 發信站:` origin marker, and all pushes below it (`※ 編輯:` appended by PTT).
   - Classic push lines: max **33 Big5 bytes/cols** per line (`CLASSIC_PUSH_MAX_BYTES` in `shared/aid.ts`; matches 2026 `pttbbs` `bof_bbs_comment_width(12, 1) - 1 = 33` on IP-recording aligned boards, fitting 16 full-width CJK chars); Nest multiline comment boards wrap at **60 display columns** (`NEST_COMMENT_LINE_COLS = 60`), up to **15 rows** and **1,000 UTF-8 bytes** (`shared/nestComments.ts`).
   - `檔案處理` save prompts use one-shot flags (`sentSave`, `sentAnon`, `sentSign`, `sentConfirm`) because `pttbbs` keeps echoed answers visible on subsequent prompts.
5. **Auto-Reconnect Keeps Duplicate Sessions by Default**: `tryAutoLogin()` (both silent resume and interactive `ensureAuthenticated()` / `reconnectNow()`) **MUST** keep `autoKeepDuplicate: true` so users logged in on desktop are never interrupted by a duplicate-kick prompt when pushing or posting from mobile. Only pause at `needs_kick_confirm` during non-silent auto-reconnect when PTT explicitly reports `已超過最大重複登入` alongside `您想刪除其他重複登入`.
6. **Fresh-Post `#AID` Lookup & Row-22 `pressanykey()` Overlays**:
   - `ptt/pttbbs` `mbbsd/read.c` prints AID errors (`找不到這個文章代碼`, `不合法的文章代碼`, `無法使用搜尋文章代碼`) on **row 22** with `pressanykey()` on **row 23** while rows `0..2` keep board chrome. `jumpToAid()` must inspect row 22 **only** when `!isBoardListScreen(l) && row23.includes('任意鍵')` (preserving pinned row-22 title immunity when the normal board footer is active).
   - `common/bbs/aids.c` returns `0` immediately when `search.svc` has not indexed a brand-new post yet (`svc_idx == 0`). On `找不到這個文章代碼` for a recently published or fresh (`<= 5 min`) AID, `jumpToAid()` retries once and falls back to `$` + scanning up to 5 newest regular rows with strict `Q` AID verification.
   - `captureLatestPublishedMeta()` must wait for the cursor to actually arrive on the target regular row (never a single `waitForScreenUpdate` after multi-`k` movement past pinned `★` notices) before pressing `Q`.
   - **Test-change discipline**: Never weaken or flip an existing user-contract assertion (e.g., changing an auto-keep duplicate E2E test to expect `needs_kick_confirm`) to match a new change without confirming the behavior change with the user first. Every `src/bbs/` protocol fix must be verified against actual `ptt/pttbbs` C source/rows and locked with a permanent regression test simulating the exact multi-packet screen sequence.
7. **Monolith Boundaries & Test Seams**: `src/bbs/session.ts` is ~10k LOC and `src/bbs/session.test.ts` accesses private members via `as unknown as` casts and `vi.spyOn`. Prefer extracting cohesive domain modules behind the `PttBbsSession` facade rather than expanding `session.ts`, preserving those facade seams so existing tests stay green without rewrites.

### Typography, Theming & UI Rules
> **Full UI/UX Guideline (`docs/ui-guidelines.md`)**: Before modifying `src/components/`, `src/hooks/`, `src/index.css`, or navigation/gesture routing in `src/App.tsx`, read **`docs/ui-guidelines.md`** for the complete contracts covering `BoardsPanel` 5-tab layout & `px-2` full-width row anatomy (no hot-board rank column, no inline bookmark/history delete buttons), return-to-origin navigation (`preserveBoardsList: true` for `收藏`/`紀錄` without fetching the target board), gesture/LIFO back & `Escape` precedence, the shared long-press `BottomSheet` + `useMultiSelect` + docked bottom action bar pattern, the unified popup/modal density & proportion contract (canonical `SHEET_*` tokens in `src/components/UI/BottomSheet.tsx` — always reuse instead of ad-hoc padding/row heights, and never blindly shrink primary CTAs or tap targets below `min-h-[2.375rem]`), and motion/Tailwind v4/WebView traps.

1. **Use `rem` (never hardcoded `text-[Npx]`)**: Android WebView applies OS font scaling automatically while iOS `WKWebView` does not. Keep `html { font-size: 16px }` for Android/Web and `html[data-platform="ios"] { font-size: var(--ios-root-font-size, 18.5px) }` (synced live with `UIFont.preferredFont(forTextStyle: .body)` in `AppBridgeViewController.swift`).
2. **WCAG AA/AAA Light Theme**: Always use `text-[var(--accent-fg)]` on solid `bg-[var(--accent)]` buttons (white in Light Mode, dark ink in Dark/OLED). Mark intentionally dark full-screen overlays (e.g., `ImageLightbox`) with `data-surface="dark"` so the `[data-theme="light"]` contrast remap in `src/index.css` does not alter them.
3. **Single Source of Truth for Settings Previews**: Whenever changing visual tokens, typography, or colors for articles, lists, or pushes (e.g., push author/body colors, read-title contrast, font sizes), share the exact helper/CSS classes between the live component and `SettingsPanel.tsx`'s live previews (such as `src/lib/pushColorClasses.ts`) and verify both with tests so Settings previews never drift out of sync.
4. **Unified 4-Tab Responsive Shell, iPhone Duo Native Support & Clean Chrome**:
   - One shared 4-tab navigation model (`熱門` | `看板` | `信箱` | `設定`) drives the Mobile Bottom Bar (`< md` candy-bar phones), the **iPhone Duo Shared Vertical Bar** (`ios/App/App/AppBridgeViewController.swift` bridges iOS 27.1+ `traitCollection.verticalBarEdge`, `UITraitCollection.systemTraitsAffectingVerticalBarEdge`, `view.reservedRegions(kind: .occlusion / .division)`, and `horizontalSizeClass` — guarded with `#if compiler(>=6.4)` and `#available(iOS 27.1, *)` so older Xcode toolchains continue compiling cleanly — into `src/lib/iosLayoutTraits.ts`, placing the 4-tab vertical rail directly inside Apple's 84pt trailing/leading column below `--ios-vbar-occ-bottom` on outer `466×678` & unfolded sideways `951×669`, and upgrading Regular-width upright `669×951` into compact 2-pane mode with `@container`-aware `QuickPushBar`), and the 72px (plus `pl-safe`) Left Navigation Rail (`>= md`, with brand home button & live account status indicator) paired with a unified **2-pane** layout (fluid master pane `w-[clamp(18.5rem,35vw,25rem)]` or compact `w-[clamp(16.75rem,40.5vw,19.5rem)]` shared identically by `BoardsPanel` and `ArticleList` + `flex-1` `ArticleReader`) across foldables, tablets, and desktops — plus optional `layoutMode: 'auto' | 'single'` (`canUseTwoPaneLayout`, default `'auto'`, preserving iPhone Duo `verticalBarEdge`) so large-screen users can opt into single-pane navigation. `熱門` is a dedicated top-level tab (`HOT_ARTICLES_BOARD`); `看板` remains active across the boards list and drilled-in boards; `信箱` shows an unread badge dot (`mail-nav-dot`), and `設定` shows a conditional update dot (`settings-nav-dot`) only when an actionable app update is available (remaining visible while the floating `UpdateBanner` is snoozed; never add a permanent dot when up to date).
   - `MailPanel` and `SettingsPanel` always render as single inline workspaces shared across phone, tablet, and desktop (no duplicate modal vs. tab instances).
   - Top-left icon in `ArticleList`: **no left icon** on the `熱門` feed, and a **`←` Back arrow** (`showBackButton={!isHotFeed}`) whenever drilled into a specific board (both mobile single-pane and `>= md` 2-pane; on `>= md` the master pane is also collapsible).
   - Keep Article Reader chrome minimal using `@container/reader` (`30rem`) + `preferCompactDock` (not viewport `sm:`): in wide reader panes (`>= 30rem`), the top-right toolbar keeps 3 icons (Bookmark, Share, `⋯` More header popover via `moreMenuAnchor === 'header'`); in compact/narrow reader panes (`< 30rem`, including phones and narrow 2-pane tablets), the top-right keeps Bookmark and Share while the idle bottom bar merges the rounded `推文…` pill (keeping the `<textarea>` mounted for synchronous iOS focus) with 3 thumb actions (Refresh, Smart Jump when long, `⋯` More bottom sheet via `moreMenuAnchor === 'bottom'`). Inside the Article Header Card (all breakpoints), the inline `閱讀 | 看板` toggle sits opposite the category badge (`reader-mode-ansi-dot` when ANSI art is detected). Reader width (`標準 / 寬版 / 滿版`) is hidden on `< md`. Inline `>>N` floor preview pairs with a floating `返回 NF` pill, and `ImageLightbox` uses GPU FLIP double-tap/button zoom plus double-tap-drag smooth zoom.
   - Do **not** re-introduce a raw BBS Terminal UI or a `跳樓層` input box.
   - Mobile segmented tabs support horizontal touch swipe (`src/hooks/useHorizontalSwipe.ts`, excluding left-edge `startX <= 28px`, scrollable children, and vertical scroll/PTR) on Hot Articles (`全站熱門 ⇄ 最愛熱門`) and Boards (`最愛 ⇄ 熱門 ⇄ 分類 ⇄ 收藏 ⇄ 紀錄`); PTT favorites auto-sync seamlessly on login and pull-to-refresh (with two-way star add/remove and drag-reorder sync via `M`, no manual sync buttons).
   - Master brand icon (`public/favicon.svg`, synced to `site/favicon.svg`) is a flat 2D dark-canvas (`#090E1A`) folded-ribbon mark regenerated across Web/PWA, opaque 1024px iOS AppIcon, and Android adaptive + monochrome mipmaps via `npm run icons`.
   - Settings footer stays clean and minimal (`© 2026–2027 MinPtt · cmwang.dev · GitHub`, end year dynamically floored at `2027`; no duplicate version line since `關於 MinPtt` above always displays `目前版本`, with Web Demo appending only the snapshot/back-to-site link) without internal architecture jargon.
5. **Tailwind v4 CSS & Safe-Area Traps (`src/index.css`)**:
   - Keep the `@layer base` `border-color: var(--border-subtle, currentColor)` reset intact, and **never** use bare `transition` or `transition-colors` on dynamic `divide-y` list rows (it flashes white/default `border-color` on insertion/expand); use narrow transitions such as `transition-[background-color,opacity]` or `transition-[background-color,box-shadow,opacity]`.
   - Avoid unlayered custom CSS blocks that override `@layer utilities` (`sm:`, `md:`, `hover:`).
   - `@utility pt-safe` / `pb-safe` / `pl-safe` / `pr-safe` emit after Tailwind `p`/`px`/`py` shorthands: never combine them with unprefixed colliding same-axis padding on the same element (put padding on an inner wrapper or use `calc(env(...) + ...)`).
   - Modal overlays **must** use `keyboard-inset-overlay` with explicit safe-area padding (`pt-safe pl-safe pr-safe` / `sm:pt-...`) — never bare `fixed inset-0 sm:p-4`.
6. **Motion & Transitions (`src/lib/motion.ts`)**:
   - Zero third-party animation libraries. Animate only GPU-composited `transform`/`opacity` (plus `height`/`grid-template-rows` for disclosures) using the unified `cubic-bezier(0.22, 1, 0.36, 1)` curve (`120–260ms`), and clear lingering `transform`/`will-change` after completion.
   - Gate every CSS animation/transition under `@media (prefers-reduced-motion: reduce)` and every JS-driven animation via `prefersReducedMotion()`; do **not** add a separate in-app reduce-motion Settings toggle.
   - Never delay synchronous state resets expected by UX or tests (e.g., `←`/Back dismissal, Lightbox `Esc`, or `跳至 NF`).

### Performance & Architecture Hygiene
- **Never add `content-visibility: auto` to push rows or OP inline replies**: explicitly locked by `src/components/Reader/ReaderJumpAndPushHardening.test.tsx` (Issue #54) because jumping to the bottom and scrolling up causes `scrollHeight` drift.
- **Memoization & scroll hygiene**: do not bust `React.memo` by passing per-list changing aggregates to every row (e.g., `newPushCount` on `PushRow`) or unstable callback refs (`isRead`/`isBookmarked` on `HotGroupedSection`), and avoid synchronous `querySelectorAll` + `getBoundingClientRect` inside `scroll` handlers.
- **Reuse canonical SSOT helpers & UI primitives** instead of duplicating them: `resolveBbsAccountState` (`src/lib/bbsAccountState.ts`), `safeHttpUrl` (`src/lib/safeUrl.ts`), `safeStorageGet`/`safeStorageSet`/`safeStorageRemove` (`src/lib/safeStorage.ts`), `deriveUrlReplacements`/`stripTrailingUrlPunct` (`src/lib/urlReplacements.ts`), `EASE_OUT_EXPO`/`prefersReducedMotion`/`replayCssAnimation`/`triggerIconPop`/`tryVibrate` (`src/lib/motion.ts`), `LruTtlCache` (`shared/ttlCache.ts`), `isSameUserId` (`shared/pttParserCore.ts`), `parseArticleTimestamp` (`shared/aid.ts`), `formatUtc8PushTime`/`formatUtc8ArticleDate` (`shared/polling.ts`), `isAbortError`/`createAbortError` (`src/api/http.ts`), `clearWindowSelection` (`src/hooks/useGhostClickGuard.ts`), `useLongPress` (`src/hooks/useLongPress.ts`), `useMultiSelect` (`src/hooks/useMultiSelect.ts`), `makeArticleKey`/`normalizeArticleKey` (`src/store/appStorePersistence.ts`), `src/lib/pushColorClasses.ts`, and `ToggleSwitch` / `SelectionCheckbox` / `MultiSelectActionBar` / `SavedAccountsRows` / `BottomSheet` (`src/components/UI/`).
- **Module & bundle boundaries**:
  - Relative imports inside `shared/` **must** end in `.js` (`tsconfig.server.json` uses `NodeNext`).
  - Do not introduce runtime circular imports across `src/`, `server/`, or `shared/` (0 known; enforced by `scripts/native-bridge.test.mjs`).
  - Do not import tiny utilities from heavy UI chunks (e.g., `MediaWidgets.tsx`) into unrelated lazy chunks (e.g., `MailPanel.tsx`).
  - Read `import.meta.env.VITE_*` directly (not via indirect wrapper objects) wherever Vite compile-time constant folding / dead-code elimination is expected (e.g., demo mode, store-channel self-update providers).
- **Shell search**: prefer `git grep -n -E` (guarded with `|| true` inside `&&` chains) because `rg` may not be installed locally.
- **Deterministic UI snapshot verification (`.agents/skills/ui-verify/SKILL.md`)**: `happy-dom` cannot catch CSS `@layer` cascades, `divide-y` border flashes, safe-area clipping, `z-index` overlap, `ImageLightbox` zoom, or real scroll-up jitter. Whenever editing `src/components/`, `src/hooks/`, `src/index.css`, `src/lib/pttHtmlParser.ts`, `shared/pttParserCore.ts`, `shared/nestComments.ts`, or `src/App.tsx` layout/routing, run `npm run verify:ui` (100% offline Chrome CDP against `dist-demo/` + `scripts/fixtures/ui-golden/`, covering Mobile `390×844`, Tablet Portrait `768×1024`, and Desktop `1280×804`) and inspect changed screenshots in `artifacts/ui-verify/`. Keep `scripts/fixtures/ui-golden/` pinned and deterministic during routine work; fetch a fresh public `www.ptt.cc` HTTPS HTML fixture via `npm run fixture:fetch` (never BBS WebSocket) **only** when PTT changes its HTML/markup contract, a real user reports a parsing/rendering bug on a specific URL, or a new UI archetype is missing from `manifest.json`.
- **Native Simulator / Emulator verification (`.agents/skills/native-verify/SKILL.md`)**: desktop Chrome CDP cannot compile Swift/Java or test `PttNative`, Keychain/`AndroidKeyStore`, `saveImage` (iOS `PHPhotoLibrary` / Android `MediaStore`), `WKWebView`/Android `WebView`, iPhone Duo traits, or Android `KEYCODE_BACK`. Whenever editing `ios/`, `android/`, `src/native/`, `capacitor.config.ts`, `connectNative` in `src/bbs/session.ts`, or iOS/Android-only hooks/CSS (`iosLayoutTraits.ts`, `keyboardInset.ts`, `backButton.ts`), run `npm run verify:ios` (pass `--all-devices` for iPhone Duo / iPad layout changes) and `npm run verify:android` (when Android SDK/AVD or a USB device `--serial` is available; otherwise report honestly that Android was verified via CI Gradle build) and inspect `artifacts/verify-ios/` / `artifacts/verify-android/` screenshots with `read_file`. Default `verify:ios` / `verify:android` are **100% offline** (0 PTT hits). Use `verify:ios:live` / `verify:android:live` (`--live-http`, still **0 BBS logins**) whenever verifying real `www.ptt.cc` HTTPS or platform-specific `saveImage` download into Photos/`MediaStore`. Use `verify:ios:live-bbs` / `verify:android:live-bbs` (`--live-bbs`, `--scope=readonly|standard|full`) **only** when explicitly requested by the user — it shares the exact same `src/bbs/liveGuard.ts` lockfile, 15m cooldown, and `2/h` / `5/24h` rolling budget as `npm run test:live`, forbids `--all-devices` (strictly 1 device per run) and CI, hands off credentials strictly once over `127.0.0.1` (never baked into APK/IPA/logs), and counts against the single-login-per-session rule. Never enable `VITE_NATIVE_SMOKE*` in release/store builds or CI workflows; it must stay strictly dead-code-eliminated via `if (import.meta.env.VITE_NATIVE_SMOKE === '1')` in `src/main.tsx`.

### Self-Update Channels & Store Compliance (`src/lib/update/`, `src/components/Update/`)
- Control self-update at build time via `VITE_DISTRIBUTION_CHANNEL=sideload|playstore|appstore|web` (defaults to `sideload` on native builds, `web` on browser/PWA) or hard-disable with `VITE_ENABLE_SELF_UPDATE=false`.
- `playstore`, `appstore`, and `VITE_ENABLE_SELF_UPDATE=false` force `noopUpdateProvider` (zero network requests) and omit both `<UpdateBanner />` and the Settings「檢查更新」row for full store-policy compliance.
- Fully removable without touching store or BBS logic: delete `src/lib/update/` + `src/components/Update/` and remove the single `useAppUpdate()` + `<UpdateBanner />` / `appUpdate` prop wiring in `src/App.tsx`.
- **Store Screenshot 4+ Compliance (Apple Guideline 2.3.8 / 2.3.9 & Google Play)**: Even with a 16+/18+ UGC app rating, all App Store (`docs/screenshots/appstore/iphone-6.9/*.png` via `npm run screenshots:ios`) and Google Play (`docs/screenshots/playstore/`) screenshots MUST remain 4+-safe — zero 18+ boards or `滿 18 歲並納入` banners, zero military/violent/political/tragic headlines (exclude `Stock`), zero profanity or `(本文已被移除)` rows, and opaque PNGs (`hasAlpha: no`). Always visually inspect every regenerated store PNG with `read_file` before committing or uploading (see `.agents/skills/site-screenshots/SKILL.md` Section 3).

### Copywriting & Security
- **Never mention competing PTT clients** by name in `README.md`, `site/`, `docs/`, `AGENTS.md`, `.agents/skills/`, release/store metadata, UI strings, or code comments.
- **Never commit or print signing keystores, passwords, or user PTT credentials.** Release signing and store uploads use GitHub Actions Secrets (`ANDROID_KEYSTORE_*`, `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`, `APPLE_TEAM_ID`, and `ASC_API_KEY_*`).

---

## 5. Release & Verification Checklist

Before tagging a release (`vX.Y.Z`) — see `.agents/skills/release-minptt/SKILL.md` for the full step-by-step runbook:
1. Run `node scripts/sync-version.mjs X.Y.Z` (automatically syncs all 9 tracked version files: `package.json`, `package-lock.json`, `android/app/build.gradle`, `ios/App/App.xcodeproj/project.pbxproj`, `src/components/Settings/SettingsPanel.tsx`, `src/lib/update/config.ts`, `src/lib/analytics/config.ts`, `vite.config.ts`, and `scripts/build-site.mjs`). All nightly channels (`mobile.yml`, `testflight-nightly.yml`, `playstore-nightly.yml`, `pages.yml`) resolve their shared base version via `scripts/resolve-nightly-version.mjs` (honoring `package.json`'s optional `nightlyVersion` while it is strictly greater than `version`, otherwise advancing automatically to `MAJOR.MINOR.(PATCH + 1)`).
2. Verify all offline checks pass (never run `npm run test:live` as part of routine release checks unless BBS protocol code changed):
   ```bash
   npm run version:check && npm run typecheck && npm run test && npm run build:mobile && npm run build
   ```
3. **Wiki & Docs Release Check**:
   - Before tagging, review whether the release changed user-facing features, installation/sideload steps, or core architecture/protocol flows.
   - Update `docs/wiki/*.md` (and publish via `npm run wiki:push`), `README.md`, or `site/index.html` **only when substantive behavior changed** — **skip when no docs need updating** (do NOT force-edit docs on pure bugfix/patch releases).
   - **Never hardcode `vX.Y.Z` version stamps inside `docs/wiki/*.md` prose** (link to GitHub Releases instead) so wiki pages never drift out of sync across patch releases.
4. Visually inspect mobile `390×844` changes (Dark & Light themes) before shipping UI changes, and complete the Tier 0/1 device checks in `docs/manual-qa.md` against the latest Nightly build (keeping total live PTT logins minimal).
5. Push `main` and annotated tag `vX.Y.Z`; `.github/workflows/mobile.yml` runs the `verify` job (`version:check`, `typecheck`, `test`, and `npm run build`), builds signed APK + signed Play Store AAB + unsigned ARM64 IPA, publishes the GitHub Release (with auto-generated notes), and — on non-prerelease `v*` tags when `AUTO_STORE_RELEASE=true` — automatically runs `ios-appstore` (signed IPA upload to App Store Connect) and `playstore-draft` (Production draft AAB upload). Nightly `main` builds also trigger `.github/workflows/testflight-nightly.yml` (`AUTO_TESTFLIGHT_NIGHTLY=true`) and `.github/workflows/playstore-nightly.yml` (`AUTO_PLAYSTORE_NIGHTLY=true`). `.github/workflows/pages.yml` deploys the dark-only `site/` landing and legal pages (`https://cmwang.dev/minptt/`) and `latest-release.json` via `workflow_run` or `release: [published]`. Update the release with `gh release edit vX.Y.Z --title "MinPtt vX.Y.Z"` and concise Traditional Chinese release notes; if `Deploy Site` already finished before editing the notes, trigger `gh workflow run pages.yml` so `latest-release.json` picks up the updated copy.
