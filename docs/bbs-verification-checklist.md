# PTT BBS Connection & Protocol Verification Checklist

> **Handle with extreme care.** MinPtt's 24×80 BBS WebSocket engine (`src/bbs/`) relies on Telnet/ANSI screen scraping against `wss://ws.ptt.cc/bbs`. Minor timing, row-index, encoding, or prompt-matching regressions can silently mis-target a mail row, drop pushes, corrupt an edit, leave a user stuck logged out, or trigger a server-side `[PTT DDoS/BOT 偵測系統]` lockout.

---

## 1. Pre-Change Gate — HTTP-First & BoF / Lemmy API v3 Alignment

Before modifying `src/bbs/` or adding any new BBS WebSocket operation:

1. **Prefer HTTP over BBS whenever possible**:
   - Use stateless `www.ptt.cc` HTTPS (`/bbs/*`, `/v1/longpoll`, `/poll`) for all read paths, previews, search, and live push polling. Never introduce a BBS WebSocket dependency for a read-only flow.
2. **Align with PTT's official BoF / Lemmy API v3 roadmap (GitHub Issue #53)**:
   - PTT's `ptt/pttbbs` `bof/` layer exposes **Lemmy API v3 (`/api/v3/*`)** plus **`bof_extensions: ["bbs"]`** (via HTTP header `Prefer: bof-include="bbs"` and `/api/v3/bbs/*`) — already live on `www.ptt2.cc` (`/api/v3/site`), with `www.ptt.cc` tracked in Issue #53.
   - Keep `src/bbs/` strictly isolated from UI/store code and model new data contracts cleanly against `shared/types.ts` so callers can migrate behind the planned hybrid backend facade (`src/backend/` + `src/bof/` vs. legacy `src/api/` + `src/bbs/`) without leaking 24×80 row/screen semantics into React components.
   - Reserve BBS WebSocket strictly for capabilities not yet exposed over HTTP/BoF (e.g., PTT1 interactive writes before `www.ptt.cc/api/v3/site` opens, and terminal-only flows such as PttCoin/lottery tracked in Issue #44).
   - Note when designing BoF HTTP calls: `OPTIONS` on `www.ptt2.cc` omits `DELETE` in CORS, so native builds must route BoF requests through native HTTP (not `fetch` in WebView) with strict `www.ptt.cc` / `www.ptt2.cc` host allowlists.
3. **Avoid speculative rewrites**:
   - When touching `src/bbs/`, keep changes minimal and surgical. Verify every screen/row assumption against actual `ptt/pttbbs` C source and do **not** mix structural refactoring with protocol behavior changes in the same commit.

---

## 2. When This Checklist Is Mandatory

Run through this checklist whenever changing any of the following:
- `src/bbs/*` (`protocol.ts`, `screen.ts`, `prompts.ts`, `mailParser.ts`, `session.ts`, `liveGuard.ts`)
- `src/hooks/useBbsSession.ts` or `src/lib/bbsAccountState.ts`
- WebSocket paths in `ios/App/App/PttNativePlugin.swift`, `android/app/src/main/java/dev/cmwang/minptt/PttNativePlugin.java`, or `server/wsRelay.ts`
- BBS auth, reconnect, cooldown, or account-switch wiring in `src/App.tsx`, `src/components/Terminal/LoginModal.tsx`, or `src/components/Mail/MailPanel.tsx`

---

## 3. Automated Verification Gate (Always Run)

1. **Strict TypeScript + offline BBS & caller suites**:
   ```bash
   npm run typecheck && npx vitest run src/bbs/ scripts/native-bridge.test.mjs src/App.pushReconciliation.test.tsx src/App.shellGuards.test.ts src/components/Mail/MailPanel.test.tsx src/components/sheetsAndModals.test.tsx
   ```
2. **Full offline suite before pushing**:
   ```bash
   npm run test && npm run build:mobile && npm run build
   ```
   When changing `ios/`, `android/`, `src/native/`, or `connectNative` in `src/bbs/session.ts`, also run the offline native simulator/emulator verification suite (see `.agents/skills/native-verify/SKILL.md`): `npm run verify:ios` (and `npm run verify:android` when Android SDK/AVD is installed).
3. **Permanent offline regression test**:
   - Every protocol/state-machine bug fix or change in `src/bbs/` **must** include a multi-packet offline regression test in `src/bbs/` reproducing the exact 24×80 screen sequence. Never weaken or flip existing user-contract assertions without user confirmation.
4. **Self-hosted Docker `pttbbs` + `pttweb` E2E suite (0 formal-site hits, CI & release automated)**:
   - Full read/write flows against real `mbbsd` (`classic` & `CONFIG_NEST`), Chrome CDP `verify:fullstack:docker`, and official `boardd` + `ptt/pttweb` (`test:bbs:docker:web`) run via `.github/workflows/bbs-e2e.yml` on `main` pushes / PRs touching BBS, parser/HTTP, or full-stack E2E paths, weekly schedule, and manual `workflow_dispatch`. Locally, run `npm run bbs:docker:up && npm run test:bbs:docker` (or `npm run verify:gate -- --run --tier pr`) for everyday BBS edits, and `npm run verify:gate -- --run --tier release --base <prev-tag> --strict-missing` before releasing (which also runs native `verify:ios:docker:web` / `:nest` and `verify:android:docker:web` / `:nest`). Confirm a passing pinned `push`/`workflow_dispatch` full-matrix `bbs-e2e.yml` run on the exact `main` `HEAD` SHA before pushing a `v*` tag (enforced by `mobile.yml`). See `docker/pttbbs/README.md`.

---

## 4. Live Verification Gate (Human-Only, Readonly, Strict Anti-DDoS)

**Agents must NEVER initiate `test:live` or `--live-bbs` autonomously** — and **NEVER** run them in CI, retry loops, or back-to-back across iOS and Android. Only run when explicitly requested by the user after checking `npm run test:live:status` is clear, and run `test:live:http` / `--live-http` only when modifying HTTPS / `saveImage` / `www.ptt.cc` parsing code:

```bash
npm run test:live:status   # inspect cooldown/lockout & 1h/24h budget (0 network)
npm run test:live:http     # stateless www.ptt.cc HTML/polling smoke (0 BBS logins; HTTPS changes only)
npm run test:live          # readonly only (0 writes, strictly 1 WS)
npm run verify:ios:live-bbs -- --scope=readonly     # native iOS connectNative (readonly only, 1 WS)
npm run verify:android:live-bbs -- --scope=readonly # native Android connectNative (readonly only, 1 WS)
```

- Automated write scopes (`standard` / `full`) and multi-connection relogin mode (`PTT_LIVE_RELOGIN_TEST=1`) are **permanently disabled** because rapid post/push/edit/delete/mail bursts and repeated logins trigger multi-week PTT DDoS/BOT lockouts. Verify write flows manually on-device at human speed using `docs/manual-qa.md`.
- Capped by `src/bbs/liveGuard.ts` to **strictly 1 single WebSocket connection end-to-end**, an atomic cross-process lockfile (`minptt-ptt-live.lock`), a **24-hour minimum cooldown**, and a rolling **1/hour, 1/24h** budget (`os.tmpdir()/minptt-ptt-live-cooldown.json`). `PTT_LIVE_FORCE=1` is permanently removed/ignored.
- **Hard stop**: if ANY raw pre-auth frame, HTTP upgrade (`403`/`429`/`503`), or error contains `[PTT DDoS/BOT 偵測系統]`, `暫停連線`, `PTT 防護系統`, `登入太頻繁`, account warnings/bans, or password failures, **abort immediately and do NOT retry** (sockets are terminated synchronously and lockout is persisted: `max(60m, parsed recovery × 1.25)` up to 30d for DDoS/BOT, `24h` for account/auth warnings; only a human after confirming unlock may pass `PTT_LIVE_OVERRIDE_LOCKOUT=I_VERIFIED_UNLOCKED`).

---

## 5. Complete BBS Functional Verification Matrix

Verify every affected item below (mark offline coverage vs. live/manual check when reporting back):

### A. Transport, Framing & Encoding
- [ ] HTTP preface strip, Telnet IAC / NAWS (`80×24`), and seamless Big5 → UTF-8 auto-switch (`protocol.ts`)
- [ ] Double-width CJK ANSI cursor positioning & wide-char cell overwrites (`screen.ts`)
- [ ] `Origin: https://term.ptt.cc`, WSS port 443 / no userinfo, no cookies (`CookieJar.NO_COOKIES` / `.never`), 1 MiB incoming message cap
- [ ] Stale socket teardown on `load()` / reconnect / destroy, iOS 10s ping/pong timeout, Android 1.5s close-cancel fallback, and no swallowed `NSURLErrorCancelled` on the active socket

### B. Auth, Multi-Account, Keepalive & Anti-DDoS
- [ ] `connect` + `login` (wrong password rejected cleanly without retry storm; valid login reaches main menu)
- [ ] `submit2faCode` (2FA prompt transitions cleanly and `LoginModal` stays dismissible via `取消登入`)
- [ ] `respondKickDuplicate` & duplicate-session policy: `tryAutoLogin` / `ensureAuthenticated` / `reconnectNow` keep `autoKeepDuplicate: true`; only pause at `needs_kick_confirm` when PTT explicitly reports `已超過最大重複登入` alongside `您想刪除其他重複登入`
- [ ] `tryAutoLogin(silent)`, `handleAppResume`, `reconnectNow`, `ensureAuthenticated` preserve 4-state `accountState` (`connected | reconnecting | offline_ready | logged_out`) without flashing logged-out chrome
- [ ] Multi-account vault (`refreshSavedAccounts`, `loginSavedAccount`, `switchAccount`, `removeSavedAccount`, `deactivateOnly` logout): credentials, errors, cooldowns, mail cache, and drafts remain isolated per account
- [ ] `TELNET_NOP` (`0xFF 0xF1`) 120s keepalive stays intact on idle authenticated sockets
- [ ] Fast `detectPttLoginBlock` on initial screen, post-username, and post-login (clamped 5m–14d / 336h); persisted per-account cooldown (`minptt_bbs_login_cooldown_v2`, up to 14d), disabled `立即重連` while `ddosBlockedUntil` is active, 60s hard guard (`DDOS_HARD_GUARD_MS`), and auto-login anti-storm guard (`minptt_bbs_autologin_guard_v1`: 3m min interval, max 3/15m, backoff `30s/2m/5m/15m`)

### C. Queue, Concurrency & Screen-Safety Guards
- [ ] All interactive operations execute inside FIFO `runQueuedOp(...)` (never rejecting concurrent callers as busy)
- [ ] Concurrent `fetchMailList` and `fetchFavorites` deduplicate via `inFlightMailList` / `inFlightFavorites`
- [ ] `BbsSnapshot.isAuthenticated` stays `true` while `status === 'busy'`; no snapshots emitted on raw incoming WS bytes
- [ ] Board article titles (rows `3..21`) containing `水桶`, `確定`, `分類`, `禁止推薦`, `確定要刪除` never trigger false prompt/restriction matches
- [ ] Mail subjects containing `確定要刪除` never trigger false board-delete or `ensureMainMenu` `n\r` loops (`hasMailListChrome` guards intact)
- [ ] Interrupted or failed operations cleanly unwind back to main menu (`ensureMainMenu`) without corrupting the next queued command

### D. Board Navigation & `#AID` Lookup
- [ ] Enter board (`s<board>\r`), skip splash/進板畫面 (`任意鍵`), dismiss `DONOTHING` prompts safely
- [ ] `jumpToAid` inspects row-22 AID errors (`找不到這個文章代碼`, `不合法的文章代碼`, `無法使用搜尋文章代碼`) **only** when `!isBoardListScreen(l) && row23.includes('任意鍵')`
- [ ] Fresh-post (`<= 5 min`) `找不到這個文章代碼` retries once and falls back to `$` + scanning up to 5 newest regular rows with strict `Q` AID verification
- [ ] `captureLatestPublishedMeta` waits for cursor arrival past pinned `★` notices before pressing `Q`

### E. Posting, Replying, Editing & Deleting
- [ ] `postArticle` on `Test` board: category selection, 44 Big5-byte title limit, `sanitizeBbsLine`/`sanitizeBbsSingleLine`, `commitVeditSave` one-shot flags (`sentSave`, `sentAnon`, `sentSign`, `sentConfirm`), returns `{ aid, articleId }`
- [ ] Anonymous board safety: omitting `anonymous` aborts with `Ctrl-C` and throws instead of silently posting with real ID (`r\r`); `anonymous: true` sends `\r`, `false` sends `r\r`
- [ ] `replyArticle`: verifies `/(F)看板/` on rows `21..23` before sending `f\r` (otherwise `q\r` + throw), waits up to 600ms for `^Y` title clear echo, handles quote vs. no-quote
- [ ] `editArticleTitle` (`T`, max 64 Big5 bytes), `editArticleBody` (`E`, **push-safe**: preserves header, `※ 發信站:` origin marker, and all pushes below it), and combined `editArticle`
- [ ] `deleteArticle` (`d`): confirms target row, removes post cleanly, handles rejection errors

### F. Classic Push, Nest Comments, Rating & Tail Sync
- [ ] Classic `pushArticle` (single-line & auto-split multi-line, dynamically sized via `b_config` `i`-screen `BRD_COMMENT_SHOWIP`/`BRD_ALIGNEDCMT` and `calcClassicPushMaxBytes` with 33-col fail-safe `CLASSIC_PUSH_MAX_BYTES` and pre-confirm truncation recovery): `推`/`噓`/`→` selection, `detectBbsRestriction` checks after `1/2/3`, chunk, and `y\r` commit, cooldown handling, `AbortSignal` cancellation, and `PushPartialError` preserving `sentCount`, `totalCount`, `remainingText`, and `sentLines` when `idx > 0`
- [ ] Nest `pushArticle`: `vtextarea` 64-byte code-point-safe UTF-8 pacing (60 cols, 15 rows, 1,000 UTF-8 bytes), returns/reports `PushArticleResult` (`mode`, `sentLines`, `truncated`)
- [ ] Nest comment management: `listMyComments`, `editMyComment` (1,000ms `^Y` clear wait + emptiness verification; `Ctrl-C` abort if still non-empty), `deleteMyComment`
- [ ] Decoupled rating: `rateArticle` and `fetchArticleRatingDetails` (when tested on a Nest-enabled board)
- [ ] `fetchArticleTailPushes`: verifies `isArticleReaderScreen` before `'b'` and before merge; sets `hasGap: true` on 2-page cap, disjoint pages, incomplete `G`, or early reader exit; skipped on Nest articles

### G. Favorites Tree & Native Separators
- [ ] `fetchFavoriteTree` & `fetchFavorites` (multi-page merge, preserves folders)
- [ ] `addFavoriteBoard`, `removeFavoriteBoard`, `moveFavoriteBoard` (including cross-page moves and reload persistence)
- [ ] `addFavoriteSeparator` & `removeFavoriteSeparator` (mid-list `L` and bottom `L+M`, restores exact tree)

### H. Mailbox CRUD & Parser
- [ ] `fetchMailList` & `fetchOlderMails` (including `M`/`R` unread flags, tight `125+` index+flag, `alice(nick)` stripping, `N/N` footer without `%`)
- [ ] `fetchMailDetail`: cursor/fingerprint verification, `isMailReaderScreen` check, pagination retry once (throws on timeout/exit instead of caching partial), 24-page cap sets `truncated: true` and skips caching, `LruTtlCache` (50 / 10m), shift invalidation & owner-switch cache clear
- [ ] `sendMail`: recipient validation, non-empty subject `<= 64` Big5 bytes, `commitVeditSave`, post-save return-to-menu verification, rejection detection
- [ ] `deleteMail`: rejects `m`/`M`/`D`/`d`-marked rows before `d`, matches row-23 confirm strictly, re-verifies cursor/row identity on confirm (aborts with `n\r` on mismatch), waits for post-confirm completion before shifting/clearing cache
