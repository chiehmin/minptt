# MinPtt — Engineering & Agent Guide

MinPtt is a zero-ad, zero-server, open-source cross-platform PTT client packaged as a standalone **Android APK**, signed **Google Play AAB**, **unsigned ARM64 iOS IPA** (Sideloadly), signed **App Store / TestFlight IPA**, and optional **Web PWA** (`chiehmin/minptt`, `https://cmwang.dev/minptt/`).

> Keep this file concise (`< 22 KB`) so agent harnesses never truncate later rules; place exhaustive UI/protocol/QA specs in `docs/` and `.agents/skills/`.

---

## 0. Mandatory Workflow & Skill Routing

| Task | Required Skill / Doc |
| :--- | :--- |
| Non-trivial feature, fix, or refactor | `.agents/skills/autonomous-delivery/SKILL.md` (7-phase loop → honest receipt) |
| Finish non-trivial work / audit diff / pre-release | `.agents/skills/adversarial-review/SKILL.md` (fresh read-only reviewer(s) → `0 P0 · 0 P1 · 0 actionable P2`) |
| Cut a release (`vX.Y.Z`) | `.agents/skills/release-minptt/SKILL.md` (review `<prev-tag>..HEAD` → seeds → `version:sync` → `npm run verify:gate -- --run --tier release --base <prev-tag> --strict-missing` → push `main` + CI `bbs-e2e.yml` → tag) |
| UI / CSS / parser / layout | `docs/ui-guidelines.md` + `ui-verify` + `ai-ui-e2e` skills |
| Native (`ios/`, `android/`, `src/native/`, `connectNative`, native CSS/hooks) | `.agents/skills/native-verify/SKILL.md` |
| BBS / WS / auth / queue | `docs/bbs-verification-checklist.md` + `docker/pttbbs/README.md` |
| Store screenshots / manual QA | `site-screenshots` skill / `docs/manual-qa.md` |

---

## 1. Architecture Overview

- **Zero-Server Native Mobile (`VITE_MOBILE_BUILD=1` / Capacitor 8)**: runs on-device via **`PttNative`** (`src/native/pttNative.ts`):
  - **Android**: `android/app/src/main/java/dev/cmwang/minptt/PttNativePlugin.java` (`OkHttp` TLS HTTP + WS, `Origin: https://term.ptt.cc`, `AndroidKeyStore` AES-256-GCM v2 multi-account vault w/ `deactivateOnly` & `listSavedAccounts`, Custom Tabs, Share).
  - **iOS**: `ios/App/App/PttNativePlugin.swift` (`URLSession` + `URLSessionWebSocketTask`, `Origin: https://term.ptt.cc`, Keychain `kSecClassGenericPassword` v2 vault, `SFSafariViewController`, `UIActivityViewController`).
  - HTML parsing via native `DOMParser` (`src/lib/pttHtmlParser.ts`, ANSI `f0..f7`/`b0..b7`/`hl`, conservative 80-col `detectHasAnsiArt` in `shared/pttParserCore.ts`, `2ch` SVG box-drawing in `src/components/Reader/boardModeCells.tsx`, metaline-stripped fallback). Push polling via `#article-polling` `/v1/longpoll` + `/poll` (`src/api/pttApi.ts`, `server/pttClient.ts`). Hot Articles (`shared/hotRank.ts`, `src/lib/hotThumbnailHydrator.ts`, 48 KB `maxBytes` cap). Board directory (`src/data/pttBoardDirectory.ts`). Opt-out cookieless Umami + `mp-edge` failover (`src/lib/analytics/`).
- **Optional Web PWA / Self-Host (`server/`)**: Hono + `ws` (`index.ts`, `pttClient.ts`, `pttParser.ts`, `wsRelay.ts`) serving `dist/` and proxying `www.ptt.cc` / `wss://ws.ptt.cc/bbs`. Lower priority than native/shared fixes unless fixing client/shared parity drift.
- **Headless PTT BBS Engine (`src/bbs/`)**: `protocol.ts` (HTTP preface strip, Telnet IAC/NAWS `80×24`, Big5→UTF-8), `screen.ts` (24×80 CJK ANSI emulator), `prompts.ts` (bottom-line & `detectPttLoginBlock`), `mailParser.ts`, `liveGuard.ts`, `session.ts` (singleton `pttBbsSession`: silent auto-login, 4-state `accountState`, keepalive-only `handleAppResume`, `TELNET_NOP`, FIFO `runQueuedOp`, deduplicated `inFlightMailList`/`inFlightFavorites`, classic & Nest push, post/reply, push-safe edit `T`/`E`, delete `d`, two-way favorites `add`/`remove`/`move`, mailbox CRUD).
- **UI Isolation & Strict TS**: `ErrorBoundary` (`src/components/Layout/ErrorBoundary.tsx`) wraps root (`src/main.tsx`), major panels, and lazy modals (`src/App.tsx`). Both `tsconfig.json` and `tsconfig.server.json` enforce `strict`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch`.
- **Shared Core (`shared/`)**: `aid.ts` (48-bit `#AID` ↔ `M./G.`, `splitPushText`, `parseArticleJumpTarget`), `hotRank.ts`, `types.ts`.

---

## 2. Common Commands

See `package.json` for the complete script list. Key commands:

```bash
npm run dev                  # Local Hono relay + Vite dev server
npm run doctor               # Chrome, Xcode/iOS, Android, Docker, gh & PTT lock status
npm run typecheck / test / perf  # Strict tsc, offline Vitest, search/CPU/bundle perf
npm run verify:gate -- --run --tier pr
npm run verify:gate -- --run --tier release --base <prev-tag> --strict-missing
npm run verify:ui / ui:triage    # Offline Chrome CDP UI check + Tier 1 PNG triage
npm run verify:ios               # Offline iOS smoke (also :docker, :docker:nest, :docker:web)
npm run verify:android           # Offline Android smoke (also :docker, :docker:nest, :docker:web)
npm run bbs:docker:up            # Docker pttbbs 127.0.0.1:3023 (:up:nest, :up:web, :build*, :down)
npm run test:bbs:docker          # Docker E2E (:nest, :web, verify:fullstack:docker)
npm run build / build:mobile     # Also build:mobile:{appstore,playstore}, build:{demo,pages,site}
npm run categories:sync          # Refresh category seeds (HTTPS only; --check-age <d>, --dry-run)
npm run version:sync -- <X.Y.Z>  # Sync 9 version files (verify: version:check)
npm run test:live:status / test:live:http  # Lock status (0 net) / HTTPS smoke (0 BBS logins)
npm run icons / screenshots / screenshots:ios / playstore:assets / wiki:push
```

---

## 3. PTT Anti-DDoS & Live Testing Policy (Mandatory)

PTT imposes severe `[PTT DDoS/BOT 偵測系統]` lockouts (up to 335h / 14d+) on repeated `wss://ws.ptt.cc/bbs` logins:

1. **Default to offline + isolated Docker test site**: use `npm run test` and local Docker `pttbbs`/`pttweb` (`127.0.0.1`, **0 formal PTT hits**) for all everyday dev and release E2E. **NEVER** initiate `npm run test:live`, `verify:ios:live-bbs`, `verify:android:live-bbs`, or `--live-bbs` autonomously — and **NEVER** run them in CI, retry loops, watch mode, or back-to-back iOS + Android. Do **not** run `--live-http` (`verify:*:live`, `test:live:http`) reflexively; run only when modifying HTTPS/`httpGet`/`saveImage`/TLS/`www.ptt.cc` parsing or when explicitly asked.
2. **Strict human-only live BBS gate (`readonly`, 1 WS)**: run **only** when the user explicitly requests that exact single run in the current turn AND `npm run test:live:status` is clear (never both iOS and Android on the same day). Automated write scopes (`standard`/`full`) and `PTT_LIVE_RELOGIN_TEST=1` are permanently disabled. `src/bbs/liveGuard.ts` locks every run to `MAX_RELOGIN_WS_CONNECTIONS = 1`, atomic lockfile `minptt-ptt-live.lock`, **24h** minimum cooldown, and **1/h, 1/24h** rolling budget in `os.tmpdir()/minptt-ptt-live-cooldown.json`. `PTT_LIVE_FORCE=1` is removed/ignored; never pass `PTT_LIVE_OVERRIDE_LOCKOUT` (human-only `I_VERIFIED_UNLOCKED` after confirming unlock).
3. **Immediate hard stop**: on `[PTT DDoS/BOT 偵測系統]`, `暫停連線`, `PTT 防護系統`, or `登入太頻繁`, abort immediately and **never** retry. `LiveCircuitBreaker` (incl. raw pre-auth frames and HTTP 403/429/503) terminates sockets, skips remaining tests/re-logins, and persists lockout (`max(60m, parsed × 1.25)` up to 30d for DDoS/BOT; `24h` auth/warning; `10m` overload/maintenance).
4. **App-side anti-storm invariants (do not weaken)**:
   - Stateless `www.ptt.cc` HTTPS for all reads, hot feeds, and push polling (never require BBS WS to read).
   - Fast `detectPttLoginBlock` (`src/bbs/prompts.ts`) on initial screen, after username, and post-login (clamped **5m–14d / 336h**, default `15m`) with clean teardown.
   - Persisted per-account cooldown `minptt_bbs_login_cooldown_v2` (up to **14d / 336h**); disable `立即重連` while `ddosBlockedUntil` is active; isolate cooldowns/errors across saved accounts.
   - **60s hard guard** (`DDOS_HARD_GUARD_MS = 60_000`) and persisted per-account auto-login anti-storm guard (`AUTO_LOGIN_GUARD_STORAGE_KEY = 'minptt_bbs_autologin_guard_v1'`): **3m** min interval (`AUTO_LOGIN_MIN_INTERVAL_MS`), max **3 / 15m** (`AUTO_LOGIN_MAX_PER_WINDOW` / `AUTO_LOGIN_WINDOW_MS`), backoff **`[30s, 2m, 5m, 15m]`** (`AUTO_LOGIN_FAILURE_BACKOFF_MS`).
   - **120s `TELNET_NOP`** (`0xFF 0xF1`) keepalive heartbeat intact; `handleAppResume` sends `TELNET_NOP` without eagerly opening a new WS.

---

## 4. Critical Engineering Invariants (Do Not Break)

### Native Bridge & Platform Contracts (`scripts/native-bridge.test.mjs`)
1. **iOS `SceneDelegate.swift`**: Capacitor 8 bypasses `Main.storyboard`; **MUST** mount `AppBridgeViewController()` (never bare `CAPBridgeViewController()`), else `PttNative` is unregistered.
2. **Android `MainActivity.java`**: call `registerPlugin(PttNativePlugin.class)` **before** `super.onCreate(savedInstanceState)`.
3. **iOS zoom/keyboard lock & shake-to-undo**: keep `index.html` (`maximum-scale=1.0, user-scalable=no`) and `AppBridgeViewController.swift` zoom lock (`bouncesZoom = false`, `maximumZoomScale = 1.0`, pinch disabled), outer `WKWebView` `scrollView` lock (`.never`, KVO snapping `contentOffset` to `.zero`), native keyboard frame observers syncing `--keyboard-height`, `data-keyboard-open`, `data-native-keyboard="ios"` (`src/lib/keyboardInset.ts` is the Web/PWA fallback), and `AppDelegate.swift` `applicationSupportsShakeToEdit = false`.
4. **Android double-back-to-exit**: `src/App.tsx` registers `@capacitor/app` `backButton` **once on mount (`[]`)** via ref, dispatching through LIFO stack (`src/lib/backButton.ts`). At root, first back shows a **2s** toast (`EXIT_BACK_PROMPT_MESSAGE`, `EXIT_BACK_CONFIRM_WINDOW_MS = 2000`, resetting on nav/overlay/app-state); only a second back within that window calls `CapApp.exitApp()`.
5. **Project registration & parity**: manually register every new `.swift` file in `ios/App/App.xcodeproj/project.pbxproj` (`PBXFileReference`, `PBXBuildFile`, group, `Sources` phase). Update static checks in `scripts/native-bridge.test.mjs` when splitting native files or adding plugin methods. Keep iOS, Android, and `src/native/pttNative.ts` aligned on URL/port/userinfo allowlists, returned-URL host pinning, error codes, truncated UTF-8, `requestId` cancel, and `NO_COOKIES`/`.never`.

### PTT BBS 24×80 Protocol Invariants (`src/bbs/`, `docs/bbs-verification-checklist.md`)
> **High-fragility — HTTP-first**: prefer stateless `www.ptt.cc` HTTPS (or official BoF / Lemmy API v3 `/api/v3/*` + `Prefer: bof-include="bbs"`, Issue #53) over 24×80 scraping. Never mix structural refactors with protocol behavior changes; complete `docs/bbs-verification-checklist.md` whenever touching BBS/WS/auth/queue code.

1. **Bottom-line prompt immunity**: rows `3..21` hold user article titles; match prompts/errors **only** on rows `22..23` or official non-board markers (`發表文章於【`, `無法發文: 未達看板要求權限`, `請輸入留言 (可多行`).
2. **Serialized FIFO queue**: run all interactive BBS ops inside `runQueuedOp(...)`; deduplicate concurrent `fetchMailList` / `fetchFavorites` via `inFlightMailList` / `inFlightFavorites`.
3. **Auth stability**: maintain 4-state `accountState` (`connected | reconnecting | offline_ready | logged_out`); keep `BbsSnapshot.isAuthenticated === true` while `status === 'busy'`; emit snapshots only on state/auth transitions, never on raw WS bytes.
4. **Byte limits & push-safe edit**: post/reply title max **44 Big5 bytes** (`DISP_TTLEN=46 - 2`); edit title (`T`) max **64 Big5 bytes** (`MAX_EDIT_TITLE_BYTES`); edit body (`E`) MUST preserve header, `※ 發信站:`, and all pushes below it; classic push width is dynamically computed via `calcClassicPushMaxBytes` + `b_config` `i`-screen (`BRD_COMMENT_SHOWIP`/`BRD_ALIGNEDCMT`), fail-safe to **33 Big5 bytes/cols** (`CLASSIC_PUSH_MAX_BYTES`) with pre-confirm truncation recovery; Nest multiline wraps at **60 display cols**, up to **15 rows** / **1,000 UTF-8 bytes** (`shared/nestComments.ts`); `檔案處理` prompts use one-shot flags (`sentSave`, `sentAnon`, `sentSign`, `sentConfirm`).
5. **Keep duplicate sessions**: `tryAutoLogin()` **MUST** keep `autoKeepDuplicate: true`; only pause at `needs_kick_confirm` during non-silent auto-reconnect when PTT reports `已超過最大重複登入` + `您想刪除其他重複登入`.
6. **Fresh-post `#AID` & row-22 overlays**: inspect row-22 AID errors **only** when `!isBoardListScreen(l) && row23.includes('任意鍵')`. On `找不到這個文章代碼` for recent/fresh (`<= 5 min`) AIDs, retry once and fall back to `$` + scan up to 5 newest regular rows with strict `Q` AID verification. `captureLatestPublishedMeta()` must wait for cursor arrival on the target regular row before pressing `Q`. Verify protocol fixes against `ptt/pttbbs` C source, add multi-packet regression tests, and **never** weaken/flip existing user-contract assertions without user approval.
7. **Monolith seams**: prefer cohesive domain modules behind the `PttBbsSession` facade rather than growing `session.ts`, preserving existing test seams.

### Typography, Theming & UI Rules (`docs/ui-guidelines.md`)
Read **`docs/ui-guidelines.md`** before modifying `src/components/`, `src/hooks/`, `src/index.css`, or navigation/gesture routing in `src/App.tsx` (covers `BoardsPanel` 5-tab layout, `preserveBoardsList`, LIFO back/`Escape`, long-press `BottomSheet` + `SHEET_*` tokens, `min-h-[2.375rem]` tap targets, `MailPanel` badges, and bottom search dock). Key highlights:
1. **`rem`-only (no `text-[Npx]`)**: `html { font-size: 16px }` on Android/Web; `html[data-platform="ios"] { font-size: var(--ios-root-font-size, 18.5px) }` synced with `UIFont.preferredFont(forTextStyle: .body)`.
2. **WCAG contrast**: use `text-[var(--accent-fg)]` on solid `bg-[var(--accent)]` buttons; mark intentionally dark overlays (e.g. `ImageLightbox`) with `data-surface="dark"`.
3. **Settings preview SSOT**: share exact helper/CSS classes between live components and `SettingsPanel.tsx` previews (e.g. `src/lib/pushColorClasses.ts`).
4. **4-tab shell & chrome**: shared `熱門 | 看板 | 信箱 | 設定` drives Mobile Bottom Bar (`< md`), **iPhone Duo shared vertical bar** (`#if compiler(>=6.4)` + `#available(iOS 27.1, *)`, `verticalBarEdge`, `reservedRegions`, 84pt rail below `--ios-vbar-occ-bottom` on `466×678` / `951×669`, compact 2-pane upright `669×951`, via `src/lib/iosLayoutTraits.ts`), and 72px Left Rail (`>= md`, 2-pane + optional `layoutMode: 'auto' | 'single'`). Single inline `MailPanel` & `SettingsPanel` across all sizes. Reader switches via `@container/reader` (`30rem`) + `preferCompactDock`. No raw BBS Terminal UI or `跳樓層` input. Minimal footer `© 2026–2027 MinPtt · cmwang.dev · GitHub` (no duplicate version line). Master icon `public/favicon.svg` (synced to `site/favicon.svg`, regenerated via `npm run icons`).
5. **Tailwind v4 & safe-area traps**: keep `@layer base` `border-color` reset; never use bare `transition`/`transition-colors` on dynamic `divide-y` rows (use narrow lists like `transition-[background-color,opacity]`); avoid unlayered CSS overriding `@layer utilities`; never combine `pt-safe`/`pb-safe`/`pl-safe`/`pr-safe` with colliding same-axis `p*` shorthands; modal overlays must use `keyboard-inset-overlay` + safe-area padding.
6. **Motion (`src/lib/motion.ts`)**: zero third-party animation libs; GPU-composited `transform`/`opacity` only (plus `height`/`grid-template-rows` disclosures), `cubic-bezier(0.22, 1, 0.36, 1)` (`120–260ms`); clear lingering `transform`/`will-change`; gate under `prefers-reduced-motion` / `prefersReducedMotion()` (no in-app toggle); never delay synchronous state resets.

### Performance & Architecture Hygiene
- **Never add `content-visibility: auto` to push rows or OP inline replies** (locked by `ReaderJumpAndPushHardening.test.tsx`, Issue #54).
- **Memoization & scroll**: don't bust `React.memo` with per-list aggregates (`newPushCount` on `PushRow`) or unstable callback refs (`isRead`/`isBookmarked` on `HotGroupedSection`); avoid `querySelectorAll` + `getBoundingClientRect` inside `scroll` handlers.
- **Reuse canonical SSOT helpers**: `resolveBbsAccountState` (`src/lib/bbsAccountState.ts`), `safeHttpUrl` (`src/lib/safeUrl.ts`), `safeStorageGet`/`Set`/`Remove` (`src/lib/safeStorage.ts`), `deriveUrlReplacements`/`stripTrailingUrlPunct` (`src/lib/urlReplacements.ts`), `EASE_OUT_EXPO`/`prefersReducedMotion`/`replayCssAnimation`/`triggerIconPop`/`tryVibrate` (`src/lib/motion.ts`), `LruTtlCache` (`shared/ttlCache.ts`), `isSameUserId` (`shared/pttParserCore.ts`), `parseArticleTimestamp` (`shared/aid.ts`), `formatUtc8PushTime`/`formatUtc8ArticleDate` (`shared/polling.ts`), `isAbortError`/`createAbortError` (`src/api/http.ts`), `clearWindowSelection` (`src/hooks/useGhostClickGuard.ts`), `useLongPress`, `useMultiSelect`, `makeArticleKey`/`normalizeArticleKey` (`src/store/appStorePersistence.ts`), `src/lib/pushColorClasses.ts`, and `ToggleSwitch` / `SelectionCheckbox` / `MultiSelectActionBar` / `SavedAccountsRows` / `BottomSheet` (`src/components/UI/`).
- **Module & bundle boundaries**: relative imports in `shared/` **must** end in `.js` (`NodeNext`); 0 runtime circular imports (`native-bridge.test.mjs`); don't pull tiny helpers from heavy UI chunks into unrelated lazy chunks; read `import.meta.env.VITE_*` directly for Vite DCE. Prefer `git grep -n -E` (`|| true` in `&&` chains).
- **Verification & smoke isolation**: `happy-dom` misses CSS `@layer`, Skia aliasing, safe-area clipping, and Swift/Java compilation — follow `ui-verify`, `ai-ui-e2e`, `native-verify` (incl. `cd android && ./gradlew compileReleaseJavaWithJavac` when touching Android Java), and `autonomous-delivery`. Keep `VITE_NATIVE_SMOKE*` strictly behind `if (import.meta.env.VITE_NATIVE_SMOKE === '1')` in `src/main.tsx` and **never** set it in release/store builds or CI workflows.

### Self-Update Channels & Store Compliance (`src/lib/update/`, `src/components/Update/`)
- `VITE_DISTRIBUTION_CHANNEL=sideload|playstore|appstore|web` (or `VITE_ENABLE_SELF_UPDATE=false`). `playstore`, `appstore`, and `false` force `noopUpdateProvider` (0 requests) and hide `<UpdateBanner />` and Settings「檢查更新」; must stay removable by deleting those two folders + wiring in `src/App.tsx`.
- **Store Screenshot 4+ Compliance** (Apple 2.3.8/2.3.9 & Google Play): all store PNGs must be 4+-safe (no 18+ boards/banners, no military/violent/political/tragic headlines incl. `Stock`, no profanity/`(本文已被移除)`, opaque `hasAlpha: no`). Inspect every regenerated PNG via `read_file`.

### Copywriting & Security
- **Never mention competing PTT clients** anywhere in the repo, docs, skills, release/store metadata, UI strings, or comments.
- **Never commit or print keystores, passwords, or user credentials.** Release signing/uploads use GitHub Actions Secrets (`ANDROID_KEYSTORE_*`, `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`, `APPLE_TEAM_ID`, `ASC_API_KEY_*`).

---

## 5. Release & Verification Checklist

Full runbook: **`.agents/skills/release-minptt/SKILL.md`**. Before tagging `vX.Y.Z`:
1. **Adversarial review**: run `adversarial-review` (Pre-Release Mode) over `<prev-tag>..HEAD` (incl. commits merged from other branches/agents) until **`0 P0 · 0 P1 · 0 actionable P2`**; scan for PII, secrets, and competitor names.
2. **Docs/wiki & category seeds**: update `docs/wiki/*.md` (defer `npm run wiki:push` until after tag), `README.md`, or `site/index.html` only for substantive changes (no hardcoded `vX.Y.Z` stamps in wiki prose). Confirm `npm run categories:sync -- --check-age 1` passes (rebuild & inspect diff if stale).
3. **Sync versions**: `node scripts/sync-version.mjs X.Y.Z` (9 tracked files: `package.json`, `package-lock.json`, `android/app/build.gradle`, `ios/App/App.xcodeproj/project.pbxproj`, `SettingsPanel.tsx`, `update/config.ts`, `analytics/config.ts`, `vite.config.ts`, `build-site.mjs`). Nightlies use `scripts/resolve-nightly-version.mjs`.
4. **Release + test-site E2E gate (0 formal PTT hits)**: run `npm run verify:gate -- --run --tier release --base <prev-tag> --strict-missing` (offline checks + `store-dce` + `verify:ui` + offline `verify:ios`/`verify:android` + Android release compile + Docker `pttbbs`/`pttweb` + Chrome CDP `verify:fullstack:docker` + native `verify:{ios,android}:docker:{web,nest}` + triage + hygiene). Inspect escalated sheets and confirm 0 stray Docker containers. **Never** run formal-site `test:live`/`--live-bbs` autonomously.
5. **Two-phase push & tag**: stage explicit paths only (never `git add -A`), commit bump, push `main` **first**, confirm a passing pinned **non-schedule `push`/`workflow_dispatch` full-matrix** `bbs-e2e.yml` run on exact `HEAD` SHA (dispatch `gh workflow run bbs-e2e.yml --ref main -f profile=all` if missing; `mobile.yml` `require-bbs-e2e` enforces this on `v*` tags), then push annotated tag `vX.Y.Z`.
6. **Publish & receipt**: verify `mobile.yml` (on non-prerelease `v*` tags with `AUTO_STORE_RELEASE=true`: `ios-appstore` + `playstore-draft` Production Draft + Internal), update Traditional Chinese notes (`gh release edit`), dispatch `gh workflow run pages.yml` after editing notes if no `Deploy Site` run started afterward and confirm `latest-release.json` (plus `npm run wiki:push` if `docs/wiki/` changed), and report an honest receipt (Review Loop, Test-Site E2E, `verify:gate`, store build numbers, and `HUMAN_ONLY` QA per `docs/manual-qa.md`).
