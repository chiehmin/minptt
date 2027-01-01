# MinPtt UI & UX Guidelines

Canonical design, layout, interaction, gesture, and motion reference for agents and contributors editing MinPtt's interface. Every rule here reflects shipped behavior and real-device lessons; keep new screens aligned with these patterns instead of inventing one-off variants.

---

## 1. Typography, Scaling & Theming

1. **`rem`-only typography (never hardcoded `text-[Npx]`)**:
   - Android WebView scales text with the OS font size automatically; iOS `WKWebView` does not. Keep `html { font-size: 16px }` on Android/Web and `html[data-platform="ios"] { font-size: var(--ios-root-font-size, 18.5px) }` (synced live with `UIFont.preferredFont(forTextStyle: .body)` in `ios/App/App/AppBridgeViewController.swift`).
   - Use shared font-scale tokens (`getBoardFontScaleClasses` / `BOARD_FONT_SCALE_CLASSES` in `src/components/Boards/boardsPanelUtils.ts`, `LIST_TITLE_FONT_CLASS` / `LIST_META_FONT_CLASS` / `ARTICLE_BODY_FONT_CLASS` in `src/lib/pushColorClasses.ts`) rather than ad-hoc utility classes.
2. **Contrast & Light/Dark/OLED parity (`src/index.css`)**:
   - Always pair solid `bg-[var(--accent)]` surfaces (buttons, selected checkboxes, active badges) with `text-[var(--accent-fg)]` (white in Light Mode, dark ink in Dark/OLED) — never hardcoded `text-white` or `text-black`.
   - Keep `Re:` reply badges visibly readable against both Dark/OLED and Light surfaces (do not fade them to low-contrast muted text).
   - Mark intentionally dark full-screen overlays (e.g., `ImageLightbox`) with `data-surface="dark"` so the `[data-theme="light"]` contrast remap does not alter them.
   - Destructive text actions in sheets/headers use `text-rose-400 hover:bg-rose-500/10 active:bg-rose-500/15`; solid destructive confirm buttons use `bg-rose-600 text-white hover:bg-rose-500`.
3. **Single source of truth for Settings previews**:
   - Share exact helper/CSS classes between live components and `SettingsPanel.tsx` previews (`src/lib/pushColorClasses.ts`, etc.) and lock parity with tests so Settings previews never drift.
4. **Mail ANSI colors**:
   - Preserve PTT ANSI foreground/background/highlight styles in `MailReaderView.tsx` via `shared/mailLines.ts` (`buildMailRichLines` / `mailAnsiClassToCss`), respecting active theme tokens.
5. **Alignment & vertical centering**:
   - Keep pill inputs, icons, badges, and segmented controls cleanly vertically centered (`inline-flex` / `flex items-center`, matching `leading-` and symmetric vertical padding — e.g., `QuickPushBar`'s `以 <user> 推文…` pill and `ArticleReader`'s push filter tabs).
   - Non-scrolling pill/tab strips that are meant to stay anchored inside a panel (e.g., `ArticleReader` push filter tablist `全部 / 推 / 噓 / 原PO / 有圖`) must not drift into awkward vertical clipping or unintended scrollbars; verify both Dark and Light rendering at `390×844`.
   - **Centered floating toasts (`ToastHost`)**: never center with `fixed left-1/2 -translate-x-1/2` without a full-width wrapper — CSS shrink-to-fit caps its available width at `50vw` (~195px on phones), wrapping 12-char CJK messages like `剛剛已檢查過，請稍後再試` into a single-char orphan at iOS's `18.5px` root font size. Always use a `pointer-events-none fixed inset-x-0 flex justify-center px-4` outer wrapper around a `w-fit max-w-full` pill (`text-left` with leading check icon, `text-center text-balance` without icon).

---

## 2. Responsive Shell & Chrome

1. **Unified 4-tab navigation (`熱門 | 看板 | 信箱 | 設定`)**:
   - Drives Mobile Bottom Bar (`< md`), iPhone Duo shared vertical bar (`src/lib/iosLayoutTraits.ts`, preserving `verticalBarEdge` and `--ios-vbar-occ-bottom`), and `>= md` 72px Left Navigation Rail (`+ pl-safe`) paired with a 2-pane workspace (plus optional `layoutMode: 'single'`).
   - `熱門` is a dedicated top-level tab (`HOT_ARTICLES_BOARD`). `看板` stays active across the boards list and drilled-in boards.
   - `信箱` shows `mail-nav-dot` only when unread; `設定` shows `settings-nav-dot` only when an actionable app update exists (including while `UpdateBanner` is snoozed — never permanently).
   - **Unified `站內信 | 追蹤` subtab dots & soft-tinted unread pills**: both `站內信` (`mail-subtab-inbox-badge`) and `追蹤` (`mail-subtab-tracked-badge`) show the exact same compact `h-1.5 w-1.5 rounded-full bg-rose-400` dot — matching `mail-nav-dot` (`bg-rose-400` whenever unread mail or unmuted tracked updates exist, never mixing red and green dots or dot + numeric pill), while both header `N 未讀` pills share `bg-rose-500/18 text-rose-400`. Keep reply-to-me vs. regular-push distinction at the individual row level in `TrackedThreadsView` using soft-tinted numeric count pills (`bg-rose-500/18 text-rose-300` vs. `bg-[var(--accent-soft)] text-[var(--accent-strong)]`) instead of glaring solid `bg-rose-500` (reserve solid `bg-rose-600` strictly for explicit destructive confirmation buttons).
   - `MailPanel` and `SettingsPanel` are always single inline workspaces across all breakpoints (never duplicate modal vs. tab instances).
   - **Uniform compact `MailPanel` margins (`px-3 sm:px-4`) & no dead unread-dot gutter**: `MailPanel` header/segmented bar, loading skeleton, `MailListRow`, and `TrackedThreadsView` (rows, filter bar, demo banner) all share `px-3 sm:px-4` (`mx-3 sm:mx-4` for banners) to match `ArticleReader` and `ArticleList`. Never reserve a permanent empty left-hand column on `MailListRow` for an unread dot (which pushes read rows deeply inward); instead, render the unread dot inline on the title row only when `mail.isUnread` (paired with bold text and a subtle `bg-[var(--accent)]/[0.035]` tint), and mount `SelectionCheckbox` so it smoothly collapses to `w-0` outside selection mode. Keep the `站內信 | 追蹤` segmented bar mounted during multi-select (no vertical list jump), disabling tab switches only while sequential BBS deletion is running.
   - **Progressive `TrackedThreadsView` refresh without mid-flight row jumps**: `trackedThreadsStore.checkForUpdates` emits throttled (`250ms`) progress updates (`檢查中 X/Y…` with `font-mono-num` during Stage A HTML check, `同步即時推文…` during Stage B decoupled `/v1/longpoll` tail probe) while updating unread counts **in place** without re-sorting; sorting, pruning, and `localStorage` persistence happen once in `finally` so rows never jump under a user's finger. Default refresh covers pinned (unless muted) and unmuted threads updated within 7 days; muted or older threads are grouped under a quiet `tracked-check-inactive-btn`（「檢查較舊／已靜音（N 篇）」）at the bottom of the `全部` filter (hidden in Web Demo and disabled while `checkingManual`).
2. **`ArticleList` & `ArticleReader` chrome**:
   - `ArticleList` top-left: **no left icon** on `熱門`; **`←` back arrow** whenever drilled into a board (`showBackButton={!isHotFeed}`).
   - Push-count filter chips route to server-side `recommend:` search rather than slow unbounded client-side pagination.
   - **Static hot-board category filter lists (`src/data/pttBoardCategorySeeds.ts`)**: `ArticleList` reads each board's curated 4–6 high-signal categories directly from `getBoardCategorySeed(board)` (no runtime `localStorage` collection, decay, per-visit locking, or auto-eviction). Unlisted boards and boards with slash-encoded dynamic tags (e.g., `HardwareSale`) omit the category filter completely. Refresh `pttBoardCategorySeeds.ts` before releases via `npm run categories:sync` (excludes `公告`, `置底`, `水桶`, and `其他`). Tapping a category chip present in loaded rows filters locally (0 requests, case-insensitive via `categoriesMatch`); tapping a chip absent from loaded rows triggers a silent `onSearch(buildCategorySearchQuery(cat, articles))` (using `[cat` for 3-letter/padded ASCII brackets such as `[BOX ]`, `[cat]` otherwise, suppressing the search bar and header `搜:` badge).
   - **Mobile bottom search & heat dock (`ArticleList`, `board-category-dock` / `board-category-strip`, `BoardSearchSheet`)**: regular boards keep a **single** `board-category-strip` DOM node. On mobile (`< md`), the top-right `Search` button is hidden on individual boards (`hidden md:flex`; `熱門` keeps its top-right filter button) and the floating bottom dock renders a zero-horizontal-scroll split pair — a frosted-glass search trigger pill (`board-mobile-search-trigger`, `搜尋或分類…` when seeded or `搜尋文章…` when unseeded; switches to a tinted active tag with a sibling `board-mobile-search-clear` `×` button when a category or search query is active, suppressing duplicate header `搜:` chrome while mounted) beside a grouped `爆 | N推+` companion pill (`ChevronUp`, `backdrop-blur-md`, `data-no-swipe="true"`, `visibility: hidden` after the hide transition completes, backed by `--filter-dock-scrim` strong enough to mask text behind the inter-pill gap and `--filter-capsule-shadow`). Tapping the trigger pill synchronously focuses the bottom-pinned input (`focus({ preventScroll: true })`, no redundant `autoFocus`) inside `BoardSearchSheet` (`BottomSheet` with `portal`, `keyboardMode="lift"` — on native iOS `data-native-keyboard="ios"`, uses a full-screen non-blurred `fixed inset-0` backdrop and GPU `translate3d(0, calc(-1 * var(--keyboard-height, 0px)), 0)` synced to UIKit's curve-7 spring with a solid `.board-search-sheet-skirt` preventing any gap; on Android/Web `adjustResize`, stays on plain `keyboard-inset-overlay` without `transform`/`will-change` to avoid Chromium WebView 124's fixed-layer stale-clip bug; `useSheetSwipeDismiss` on the grabber only, `onMouseDown` `preventDefault()` on `author:` / clear buttons so tapping never blurs the input, and back/`Escape` dismiss that preserves any active filter), combining a single deduplicated row of push-threshold presets (`100` / `50` / board `pushThreshold` / `20`) + `author:`, the board's optional static category chips (`board-search-sheet-categories`, hidden when empty), an optional `#AID`/URL direct-jump banner, and the keyboard-adjacent input form (submitting or picking a preset/category closes the sheet; external `activeQuery` values such as `thread:` never auto-open the modal sheet over results). On `>= md`, the same `board-category-strip` promotes to a flat in-flow header strip under the board title (`md:static`, `全部`, `爆`, `N推+` with `ChevronDown`, and the board's static category chips if present, with dynamic `chip-strip-fade-*` edge fades synced in `useLayoutEffect`). Dock readiness is keyed by `boardLower` so cold board loads glide up after rows paint while cached board switches appear on frame 0 and same-board chip reloads stay anchored under the user's finger. On mobile, scrolling away from the newest edge gently hides the dock via pure `stepFilterDockScrollVisibility` hysteresis (`36px` hide / `20px` show, pinned within `24px` of the newest edge, iOS bounce-guarded, short lists `<= 60px` overflow stay visible, direction flipped when `reverseArticleList` is active, anchor synced on programmatic `scrollTop` restoration/prepend compensation and when closing `searchOpen` or after `useKeyboardOpen()` settles; also yields to `searchOpen`, `isKeyboardOpen` plus a brief 220ms dismiss hold so the dock never flashes mid-air above a closing IME — and `mobile-bottom-nav` itself hides via `html[data-keyboard-open="true"]` so it never flashes mid-screen during dismiss — and `isPullUpIndicatorVisible`); while hidden with a filter or search active, display a compact tappable `board-active-filter-pill` beside the board title to reveal it. Pair with `pb-[3.75rem]` (plus `--safe-area-bottom` when `hasBottomNav` is `false`, `md:pb-0`) on the feed content and `extraBottomOffset` on `ToastHost` / `UpdateBanner` on `< md` regular board views (both bottom-nav and side-rail shells, reset via `md:`).
   - **Same-title thread highlighting (`ArticleList` / `HotGroupedSection`, no Settings toggle)**: when the active/selected article (compared via `normalizeArticleKey`/`makeArticleKey` so board casing never mismatches, or the last tapped article in the current board, remembered across mobile swipe-back where `selectedArticleKey` clears, or a `thread:` search query) has at least 2 currently visible non-deleted matches in the same board (using `displayedHotArticles` for grouped Hot Feed so collapsed `> 4` rows never cause a lone highlight; normalized via `normalizeThreadTitleText` / `getArticleThreadKey`, ignoring empty subjects after `[category]`), non-selected matching rows receive `data-same-thread="root" | "reply"` with theme-aware warm tokens (`--thread-*` in `src/index.css`, including `[data-read-style="subtle"]` overrides and WCAG AA `>= 4.5:1` across rest/hover/active) and a 2px `inset` left bar (`box-shadow`, never `border-l-2`, so text alignment stays fixed and `divide-y` borders never flash).
   - **Last-visited article marker on single-pane return (`ArticleList` / `ArticleRow` / `HotGroupedSection` / `PinnedArticleRow`, Issue #77, no Settings toggle)**: tracks `lastVisitedArticle` normalized via `makeArticleKey(board, id)` (updated on non-optimistic row click, external `selectedArticleKey`, and mobile `activeReaderArticleKey` — strictly gated on `isArticleListScope` in `src/App.tsx` so `收藏`/`紀錄` `preserveBoardsList` and `追蹤` `isMailMobileReader` never pollute the hidden list; masked synchronously via `scopeBoard === boardLower` and cleared in `useEffect` on `boardLower` change, with `lastFocusedThread` synced from the same `visitedSyncKey`; scoped per `group.key` in `HotGroupedSection` and compared in `areHotGroupedSectionPropsEqual`). When `!isTwoPane && !selected && !art.isDeleted` (after returning from Reader on mobile where `selectedArticleKey` clears to `null`; hidden in 2-pane layouts including beside an empty reader and while actively peeking), the row receives `data-last-visited="true"` and an `absolute` vertically centered `3px` rounded capsule bar (`--last-visited-bar`, emerald distinct from amber `--thread-*`), paired with whisper-soft `--last-visited-row-bg` (`>= 4.5:1` WCAG AA contrast for `--text-read` across Dark/OLED/Light) only on non-same-thread rows so same-thread tint/contrast stays unchanged and the emerald capsule overlays the 2px amber bar to pinpoint the exact exited post with zero horizontal shift or `divide-y` flash.
   - **Link previews & collapsed image URLs**: `LinkPreviewCard` is governed by a single `showLinkPreviews` toggle (`顯示網址預覽卡片`, default `true` on fresh installs; legacy persisted state omitting `showLinkPreviews` inherits `autoLoadImages` so existing opt-outs are never silently flipped on) covering both article body and compact push/inline-reply previews (`MAX_LINK_PREVIEWS_PER_PUSH = 2`, `MAX_PUSH_LINK_PREVIEWS_PER_ARTICLE = 30`, skipping blocked/hidden pushes, deduplicated by `#hash`-stripped URL and canonical `ptt.cc` article URL, wrapped in `flex flex-col items-start` + `data-no-long-press="true"` inside `PushRow`) — keep it separate from `autoLoadImages` and do **not** add a second push-only toggle. When `autoLoadImages` is off, collapsed `AutoImage` buttons (`auto-image-expand-btn`) and direct-image-only preview short links always render collapsed with the sanitized source host/path of the actual image URL (`formatCollapsedImageSource`, stripping `https://` and URL userinfo while preserving `http://`), and tapping an expanded direct-image preview opens the target URL via `onOpenLink` / `openExternalUrl` (never `openLightboxByUrl`, since dynamic preview links are not in `article.media`). `LinkPreviewCard` observes the reader scroll container with a bottom-only `rootMargin: '0px 0px 240px 0px'` and defers revealing strictly-above-viewport responses while `isUserInteracting()` is true to prevent upward-scroll jumps (Issue #54).
   - `ArticleReader` switches chrome via `@container/reader` (`30rem`) + `preferCompactDock` (not viewport `sm:`): wide panes keep Bookmark / Share / `⋯` in the top-right; compact panes move Refresh / Smart Jump / `⋯` (bottom sheet) onto the idle bottom dock beside the rounded `推文…` pill (keep `<textarea>` mounted for synchronous iOS focus).
   - Keep the inline `閱讀 | 看板` toggle inside the Article Header Card opposite the category badge. Hide reader width (`標準 / 寬版 / 滿版`) on `< md`.
   - **Uniform compact reader horizontal margin (`px-3`)**: in compact reader panes (`< 30rem`), `<article>`, its loading skeleton wrapper, and `MailReaderView` body use **`px-3` (`0.75rem`)** so the article title, metadata, and body align flush with the full-bleed `push-section-card` header/tabs, `PushRow` (`px-3`), `live-bottom-footer` (`px-3`), Board Mode header (`px-3`), `QuickPushBar`, and `ArticleList` (on iOS where `1rem = 18.5px+`, `px-4` creates an overly wide inset and shifts article text inward relative to pushes). Every full-bleed child inside `<article>` (Board Mode container, `push-section-card`, `live-bottom-footer`) must pair **`-mx-3`** (resetting to `@[30rem]/reader:mx-0` on wide panes where `<article>` widens to `@[30rem]/reader:px-6` and cards sit framed inside it). Never change one without matching the others.
   - Never re-introduce a raw BBS Terminal UI or a `跳樓層` input box.
3. **Clean branding, copy & Settings**:
   - Never mention competing PTT client names in UI copy, docs, comments, or metadata.
   - Settings footer stays minimal (`© 2026–2027 MinPtt · cmwang.dev · GitHub`, end year dynamically floored at `2027`; no duplicate version line since `關於 MinPtt` above always displays `目前版本`, with Web Demo appending only the snapshot/back-to-site link) without internal architecture jargon.
   - Store-channel builds (`appstore`, `playstore`) and `VITE_ENABLE_SELF_UPDATE=false` omit `UpdateBanner` and「檢查更新」.
   - In-app PTT web links stay inside MinPtt by default; on Android, guide users to system「預設開啟 / 開啟支援的連結」directly from Settings so external PTT link handoff stays transparent and consistent with iOS expectations.
   - Tip jar tiers use coffee-themed naming (store-only builds).

---

## 3. `BoardsPanel` Layout & Row Anatomy

1. **5-tab segmented bar (`最愛 | 熱門 | 分類 | 收藏 | 紀錄`)**:
   - `分類` (full-site `/cls/1` directory tree, `BoardClassBrowser.tsx`) is a standalone top-level tab — do **not** nest it inside `熱門`.
   - Use `@container` adjustments (`@max-[21rem]:text-[0.6875rem]`, `@max-[22rem]:gap-0.5`, `@max-[19.5rem]:hidden` on icons) so all 5 tabs fit without clipping on narrow 2-pane columns and phones.
   - Keep the search input mounted across all 5 tabs to prevent vertical layout jumps on tab switch. On `收藏` and `紀錄`, it filters locally and must **not** trigger full-site board search or navigate to a nonexistent board on `Enter`.
2. **Uniform horizontal alignment across all 5 tabs**:
   - The scroll container (`[data-testid="boards-list-scroll"]`) uses `px-1.5` and **every** row uses `px-2` (total `0.875rem` inset from each edge). Subheaders use `px-2 pb-1`; `BoardClassBrowser` breadcrumb bar uses `mx-1.5`.
   - Show persistent active-row highlight **only** in 2-pane mode (`isTwoPane !== false`), never sticky on single-pane mobile after navigating back.
3. **Board rows (`BoardDirectoryRow` in `src/components/Boards/BoardsListRows.tsx`)**:
   - Shared across Hot Boards, Category Directory, and Search Results.
   - **No leading numeric rank column** on Hot Boards — rankings waste horizontal width and squeeze board names and subtitles.
   - **Row 1**: board name (`truncate font-semibold`) + optional `className` badge + online count pill (`ml-auto font-mono-num`) + compact aligned favorite `Star` (`-my-1 -mr-2 h-8 w-9 md:-mr-1.5 md:h-7 md:w-8`). Folder rows in `BoardClassBrowser` also place their category pill on Row 1.
   - **Row 2**: full-width single-line subtitle (`truncate`, `mt-0.5`).
4. **Saved article rows (`收藏` & `紀錄` — `SavedArticleItemRow`)**:
   - **No inline per-row delete buttons (`Trash2`)** — matching `TrackedThreadsView`, rows stay calm, full-width, and distraction-free.
   - **Row 1**: board name (`font-semibold text-[var(--accent-strong)]`) + `· {author || '-'}` (`truncate text-[var(--text-muted)]`) + right-aligned `metaRight` (`ml-auto font-mono-num whitespace-nowrap text-[var(--text-muted)]` — date-only via `formatPttArticleDateOnly` for `收藏` so raw PTT `ctime` timestamps never squeeze the author ID, relative age via `formatRelativeAge` for `紀錄`).
   - **Row 2**: full-width title (`mt-0.5 line-clamp-2`).
   - Keep `<button>` directly wrapping `<div>` (metadata row) and `<p>` (title) with any leading selection checkbox rendered as a sibling `<span aria-hidden="true">` so `button > div` / `button > p` DOM & font-scale contracts remain intact.

---

## 4. Navigation, Return-to-Origin & Swipe Gestures

1. **Always return to origin — never hijack into the target board**:
   - Opening an article from **`收藏`**, **`紀錄`**, or a `BoardsPanel` `#AID`/URL jump calls `handleSelectBookmark(board, articleId, { preserveBoardsList: true })` (via `handleOpenFromBoardsPanel` in `src/App.tsx`). Likewise, opening an article from **`追蹤`** on mobile stays inside `activeSection === 'mail'`.
   - When `stayInBoardsList` is active (`activeSection === 'boards' && !boardDrillOpen`), **do not** mutate `selectedBoard`, `activeQuery`, or `boardDrillOpen`:
     - Zero redundant `fetchBoardPage` call for the article's board.
     - Push (`minptt-page-push-in` + `minptt-underlay-push`), interactive swipe-back (`readerSwipeBackHost.getUnderlay` → `boardsContainerRef`), Reader `←` (`minptt-page-pop-reveal`), and Android `backButton` all reveal/return directly to `BoardsPanel` on the exact same `收藏`/`紀錄` tab.
     - `<ErrorBoundary resetKey="boards-panel-${selectedBoard}">` is never remounted.
     - Keep `selectedArticle` routing isolated — Over-18 confirmation on a saved article whose board differs from `selectedBoard` must skip reloading the hidden unrelated `selectedBoard`.
   - Jumping to another `#AID`/PTT URL **inside** `ArticleReader` (`handleJumpToArticleFromReader`) preserves `preserveBoardsList` when already anchored in `BoardsPanel`.
   - **Callers that MUST route into the target board (`preserveBoardsList: false`)**: external deep links (`appUrlOpen` / `getLaunchUrl`), `ArticleList.onJumpToArticle`, desktop 2-pane `追蹤` handoff, and foldable unfold from `mail`.
   - **Explicit board drill-in**: tapping the board pill inside `ArticleReader` (`onSelectBoard={handleSelectBoard}`) or `前往 {board} 看板` in `SavedArticleActionSheet` drills into `ArticleList`.
   - **Normal board articles**: opening an article from a drilled-in board (`boardDrillOpen === true`) MUST continue returning to `ArticleList` (not `BoardsPanel`).
2. **Scroll restoration without WebKit `scrollTop = 0` flicker**:
   - Keep `BoardsPanel` mounted while inside the `boards` section on mobile (`mountBoardsPane`). Restore `scrollTop` synchronously in `useLayoutEffect` whenever `isVisible || isPeeking` (frame 0 during swipe-back/push), ignoring stale `scrollTop = 0` scroll events emitted as `display: none` lifts.
   - Switching tabs inside `BoardsPanel` resets `scrollTop` to `0` synchronously before paint so the outgoing tab's offset never flashes.
3. **Horizontal swipe & conflict avoidance (`src/hooks/useHorizontalSwipe.ts`)**:
   - Exclude left-edge `startX <= 28px`, horizontally scrollable children, and active vertical scroll / PTR.
   - Inside `分類` (`clsPath.length > 1`), swiping right pops to the parent folder (on iOS, set `edgeExclusionPx: 0` when `canPopCls` so the left-edge gesture pops the folder instead of competing with the previous tab). Only when at folder root (`clsPath.length === 1`) does swiping right move to `熱門`.
   - Disable `useHorizontalSwipe` completely while in search mode, drag/reorder mode, multi-select mode, or when any action sheet is open.
4. **LIFO Back button & `Escape` hierarchy (`src/lib/backButton.ts`)**:
   - Dismiss layers strictly innermost-first:
     1. Active drag gesture
     2. Topmost `BottomSheet` / action sheet / lightbox / modal
     3. Inline batch-delete confirmation (so an accidental Back/`Esc` never discards a multi-item selection)
     4. Multi-select mode or favorite batch-reorder mode
     5. Article Reader → drilled-in `ArticleList` → active search query → non-root tab
     6. At root on Android: first Back shows a 2-second confirmation toast (`EXIT_BACK_PROMPT_MESSAGE`, `EXIT_BACK_CONFIRM_WINDOW_MS = 2000`); only a second Back within that window calls `CapApp.exitApp()`.
   - Every `Escape` `keydown` listener MUST guard `if (e.key !== 'Escape' || e.defaultPrevented) return;` and call `e.preventDefault()` when handled.

---

## 5. Long-Press Action Sheets & Multi-Select Pattern

Reuse this unified pattern across `收藏`, `紀錄`, and future multi-select lists (such as `追蹤` or `信箱`):

1. **Shared primitives (do not duplicate)**:
   - `useLongPress` (`src/hooks/useLongPress.ts`): `450ms` touch delay, `10px` move cancel, `tryVibrate(12)`, desktop `contextmenu`.
   - `useGhostClickGuard` (`src/hooks/useGhostClickGuard.ts`): pair with `clearWindowSelection()`, arming `2000ms` on touch sheet open and `450ms` (`DEFAULT_LONG_PRESS_GHOST_CLICK_MS`) on `onLongPressTouchEnd`. **Use a dedicated `useGhostClickGuard()` instance** rather than sharing `BoardsPanel`'s drag guard (whose `disarmOnPointerAndMouse` depends on drag `lastTouchTimeRef`).
   - `useMultiSelect` (`src/hooks/useMultiSelect.ts`): generic `string | number`-keyed multi-select state (shared by `BoardsPanel` and `MailPanel`) with automatic pruning against `validKeys` (preserving `Set` identity when unchanged) and visible-subset `toggleSelectAll` (never wiping hidden selections outside an active filter).
   - `MultiSelectActionBar` (`src/components/UI/MultiSelectActionBar.tsx`): shared docked bottom batch-action bar with default (`全選` / count / delete), inline confirmation (`.minptt-confirm-in`), and optional sequential busy/progress + stop state (used by `MailPanel`).
   - `BottomSheet` (`src/components/UI/BottomSheet.tsx`) + `useSheetSwipeDismiss`: mobile bottom sheet / desktop centered modal with `keyboard-inset-overlay`, safe-area padding, `data-sheet-open`, and swipe-down dismissal.
2. **Entry points & exit hygiene**:
   - **Row gesture**: in `收藏`/`紀錄`, long-press (touch) or right-click (desktop) opens `SavedArticleActionSheet` with 3 concise actions: `前往 {board} 看板`, `多選刪除` (pre-selecting that row), divider, and destructive single-item removal (`移除收藏` / `移除此筆紀錄`, using idempotent `removeBookmarks([key])` / `removeHistoryItems([key])` — never `toggleBookmark`). In `信箱` (where no board-jump action exists and deletion is irreversible over BBS), long-press/right-click enters multi-select directly with that mail pre-selected.
   - **Visible entry**: show a quiet `選取` text button (`BoardsPanel` subheader beside the count / `清除紀錄`; `MailPanel` header beside `寫信`) instead of a bare ambiguous icon.
   - **Active multi-select chrome**: hide `選取` (and `清除紀錄` / `寫信`); place a matching `取消` button (`.minptt-confirm-in`, `停止` during active BBS mail batch delete) at the top right (beside the search input in `BoardsPanel`, or in the header in `MailPanel`). Keep segmented tab bars mounted so list rows never jump vertically; tapping anywhere on a row (or desktop right-click via `touchDisabled: selectionMode`) toggles selection.
   - **Automatic cleanup**: exit multi-select and clear open sheets / confirm state whenever the panel hides (`!isVisible`), the active tab changes, the backing list becomes empty, or a batch deletion completes. Reset inline batch-delete confirmation whenever `selectedCount` changes.
3. **Unified selection visual contract** (`SelectionCheckbox` in `src/components/UI/SelectionCheckbox.tsx`, shared by `SavedArticleItemRow` and `MailListRow`):
   - Checkbox: `h-5 w-5 rounded-md border` — selected `border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]` with `Check` (`h-3.5 w-3.5 stroke-[2.5]`); unselected `border-[var(--border-strong)] bg-[var(--bg-surface)]`.
   - Keep `SelectionCheckbox` mounted, switching its `w-0 mr-0` ↔ `w-5 mr-2.5` footprint in a single layout pass (do **not** animate `width` or `margin`, which triggers per-frame reflow stutter and cascading 1→2 line wraps on `line-clamp-2` titles). Animate **only** GPU-composited `opacity` and `transform` (`-translate-x-1 scale-75 opacity-0` ↔ `translate-x-0 scale-100 opacity-100`, `150ms cubic-bezier(0.22, 1, 0.36, 1) motion-reduce:transition-none`) with `items-center` vertical alignment on the row.
   - Selected row tint: `bg-[var(--accent-soft)]/55 hover:bg-[var(--accent-soft)]/70`, `data-selected="true"`, and `aria-pressed={selectionMode ? selected : undefined}` on the inner `<button>`.
4. **Docked bottom batch action bar (`MultiSelectActionBar`)**:
   - Mount as a **`position: absolute inset-x-0 bottom-0 z-10` overlay** inside a `relative overflow-hidden` panel container (directly above `mobile-bottom-nav` on mobile; `md:pb-[max(0.625rem,env(safe-area-inset-bottom,0px))]` for side-rail layouts) gliding up via `.minptt-dock-up` (`translate3d(0, 100%, 0) → 0`). **Never** mount it as an in-flow `shrink-0` flex sibling (which instantly squeezes the scroll container's height and causes jitter), and do not use `.minptt-preview-in` (which slides downward from `-4px`). Pair with `pb-24` on the scroll content while active so the final row remains scrollable above the bar, and keep `shrink-0` on the top header chrome.
   - Default layout: `全選` / `取消全選` (visible items) | `已選 N 篇` | `移除 (N)` (disabled when `0`).
   - Inline confirmation swaps via `.minptt-confirm-in`: `確定移除 N 篇收藏/紀錄？ [取消] [確認移除]`.
   - **Article key casing**: always normalize keys via `makeArticleKey` / `normalizeArticleKey` (`src/store/appStorePersistence.ts`) — lowercase the **board** prefix while preserving exact `articleId` casing (e.g., `nba:M.1798265140.A.C62`). Never call `.toLowerCase()` on the whole `board:id` string.
5. **Unified popup, modal & `BottomSheet` density and proportion contract (mandatory for all new popups)**:
   - **Goal — balanced, cohesive, never blindly cramped**: iOS uses `1rem = 18.5px` (+15.6% vs Android/Web `16px`), so ad-hoc `p-5` / `min-h-[2.75rem]` / `space-y-1` inflates every sheet on iPhone, while blindly shrinking buttons ruins legibility and triggers mis-taps. **Always import and reuse the canonical `SHEET_*` tokens from `src/components/UI/BottomSheet.tsx`** instead of hand-coding one-off header padding, close-button sizes, or row heights.
   - **Standard shell & header**:
     - Mobile drag grabber: `pt-2.5 pb-1.5` around `h-1 w-10` (built into `BottomSheet`). Pass `showGrabber={false}` whenever a sheet has **no** `swipe` handler (e.g., `ManualCopySheet`) so we never display a non-functional grabber or stack extra `pt-*` above it.
     - Standard (non-flush) `BottomSheet` uses `px-4` (`sm:pt-3.5 sm:pb-4`); header uses `SHEET_HEADER_CLASS` (1-line) or `SHEET_HEADER_START_CLASS` (wrapping 2-line titles/subtitles) with uniform `pb-2.5`.
     - Flush form/detail modals (`LoginModal`, `MailComposeSheet`, `ReportContentModal`) use `SHEET_FLUSH_HEADER_CLASS` (`px-4 pt-0.5 pb-2.5 sm:py-3`) and `SHEET_FLUSH_BODY_CLASS` (`px-4 py-3.5 sm:p-4`) — never `p-5` / `px-5` on mobile.
     - Full-screen mobile composers (`PostComposerModal`, `h-full w-full` on `< sm`, framed modal only at `sm:+`) match other full-screen mobile panes (`ArticleReader`, `ArticleList`, `MailPanel`, `SettingsPanel`) with `px-3` outer horizontal padding (`sm:px-4` on desktop; top bar `pl-2 pr-3 sm:pl-3 sm:pr-4` so the leading `h-9 w-9` `X` glyph visually balances against `px-3` cards), `-mx-3 px-3 sm:-mx-4 sm:px-4` edge-bleed on horizontal chip strips so pills never hard-clip at an inner inset, and `px-3` (`p-3` on the body textarea) inner padding so card text aligns on one vertical axis.
     - Sheet title: `SHEET_TITLE_CLASS` (`text-sm font-bold text-[var(--text-primary)]`); subtitle: `SHEET_SUBTITLE_CLASS` (`text-[0.75rem] text-[var(--text-muted)]`). Do not mix `text-base` or `fontScale.boardName` inside popup headers.
     - Close button: `SHEET_CLOSE_BTN_CLASS` (`h-9 w-9`, `~41.6px` on iOS / `36px` on Android) with `<X className="h-4 w-4" />` — never `h-10 w-10` or `h-4.5 w-4.5` on sheets (only full-screen overlays like `ImageLightbox` may use `h-10 w-10`). Full-screen composer modals (`PostComposerModal`) place `X` on the left opposite the primary submit button to prevent accidental taps.
   - **Canonical list & control density inside popups**:

     | Popup element | Canonical class / token | iOS (`18.5px`) | Android (`16px`) | Where to use |
     | :--- | :--- | :---: | :---: | :--- |
     | Action list container | `SHEET_ACTION_LIST_CLASS` (`mt-1.5 space-y-0.5 pb-2 sm:pb-0`) | 2.3px gap | 2px gap | `ArticleMoreSheet`, `Author`/`PushUser`, `ArticleAction`, `BoardAction`, `SavedArticle`, `TrackedThread` |
     | Single-line & 2-line action row | `SHEET_ACTION_ROW_CLASS` (`min-h-[2.375rem] gap-2.5 px-3 py-2 text-sm`) | **44px** | 38px | Every menu row; keep `py-2` on 2-line rows (e.g., `標記看到這裡`) so they breathe naturally |
     | Destructive / moderation row | `SHEET_ACTION_ROW_DANGER_CLASS` inside `SHEET_ACTION_DIVIDER_CLASS` | **44px** | 38px | Always separate `移除` / `刪除` / `封鎖` / `檢舉` / `取消追蹤` with a top hairline (`mt-1 pt-1 border-t`) |
     | Inline control row | `min-h-[2.375rem] px-3 py-1.5`, inner label `gap-2.5` | **44px** | 38px | Rows embedding a compact segmented control (e.g., `新增分隔線` `在上方 \| 在下方`) |
     | Content / card body | `SHEET_CONTENT_BODY_CLASS` (`mt-2.5 pb-2.5 sm:pb-0`) | 11.6px inset | 10px inset | `RatingDetailsSheet`, `SettingsBugReportSheet`, `SettingsTipJarSection` |
     | Multi-line radio / option card | `space-y-1.5` list, `rounded-xl border px-3 py-2` | comfortable | comfortable | `ReportContentModal` reason list; keep section gap `space-y-3` (not `space-y-4`) |
     | Rich transactional tier card | `space-y-2` list, `min-h-[3.25rem] rounded-xl border px-3 py-2.5` | 60px | 52px | `SettingsTipJarSection` coffee tiers (title + badge + description + price pill) |
     | Read-only dense record list | `divide-y rounded-xl border`, row `px-3 py-2 text-xs` | ~38px | ~33px | `RatingDetailsSheet` voter log (`SavedAccountsRows` uses `compact` `px-3 py-[6px]` / `py-1.5`) |
     | Secondary / preset grid button | `min-h-[2.5rem]` (`px-3 py-2`) | 46px | 40px | `PushThresholdSheet` presets, `BugReportSheet` secondary pair, `ReportContentModal` secondary links |
     | Primary CTA / confirm CTA | `min-h-[2.75rem]` (`px-4 py-2.5`) | 51px | 44px | `填寫問題回報表單`, `隱藏並提交回報`, `透過 Email 回報給開發者` |

   - **Do NOT blindly shrink**:
     - Never drop tappable popup action rows below `min-h-[2.375rem]` (`~44px` on iOS).
     - Never shrink primary CTAs below `min-h-[2.75rem]` or standalone modal action buttons (`立即重連` / `＋ 新增其他帳號` / `登出`) so they stay easy to hit and distinct from nearby controls.
     - Never flatten `space-y-0.5` action rows into tight `divide-y` with `py-1`, collapse multi-line subtitle rows to `py-1`, or drop the `SHEET_ACTION_DIVIDER_CLASS` separator above destructive actions.
     - Keep desktop mouse popovers (`ArticleMoreSheet` when `anchor !== 'bottom'`) aligned with `min-h-[2.375rem] gap-2.5 py-2 text-xs` inside `p-1.5` and `space-y-0.5`.

---

## 6. Motion, CSS & Performance Traps

1. **Motion language (`src/lib/motion.ts`, `src/index.css`)**:
   - Zero third-party animation libraries.
   - Unified easing curve: `cubic-bezier(0.22, 1, 0.36, 1)` (`120–260ms`). Animate only GPU-composited `transform`/`opacity` (plus `height`/`grid-template-rows` disclosures); never transition `width`/`margin` on list-row controls. Clear lingering `transform`/`will-change` when finished (use `backwards`, not `both`, when ending at identity).
   - Reuse existing keyframes: `.minptt-dock-up` (190ms bottom bar slide-up), `.minptt-preview-in` (160ms downward popover/preview), `.minptt-confirm-in` (130ms), `.minptt-fade-in` (180ms), `.minptt-pill-in` (180ms), `.minptt-sheet-up`, `.minptt-popover-desktop`, `.minptt-collapse-grid`, `.minptt-page-push-in` / `.minptt-underlay-push` / `.minptt-page-pop-reveal`.
   - Gate **every** CSS animation/transition with `@media (prefers-reduced-motion: reduce)` or `motion-reduce:transition-none`, and JS animations with `prefersReducedMotion()`. Do not add a separate in-app reduce-motion toggle.
   - Never delay synchronous state resets expected by UX or tests (`←`/Back, Lightbox `Esc`, `跳至 NF`).
2. **Tailwind v4 & safe-area rules**:
   - Keep `@layer base { border-color: var(--border-subtle, currentColor); }` intact.
   - Never put bare `transition` or `transition-colors` on dynamic list rows (especially `divide-y`, where it flashes white borders); use narrow lists like `transition-[background-color,opacity]`.
   - Never add unlayered custom CSS that overrides `@layer utilities` (`sm:`, `md:`, `hover:`).
   - `@utility pt-safe` / `pb-safe` / `pl-safe` / `pr-safe` emit after Tailwind `p`/`px`/`py` shorthands — never combine them with colliding same-axis padding on the same element.
   - All modal/sheet overlays use `keyboard-inset-overlay` + explicit safe-area padding (prefer `BottomSheet`).
3. **WebView & scroll performance**:
   - **Never** add `content-visibility: auto` to push rows or OP inline replies (causes `scrollHeight` drift when scrolling up from bottom — Issue #54).
   - Keep `contain: layout style paint` on `settings-panel-scroll section` to avoid Android AOSP WebView hardware raster tile aliasing on tall (`> 8192px`) scroll layers.
   - Keep `React.memo` effective on list rows (no per-list changing aggregates or unstable inline callbacks on every row) and avoid synchronous `querySelectorAll` / `getBoundingClientRect` inside `scroll` handlers.

---

## 7. Verification Checklist for UI Changes

1. Run `npm run typecheck && git diff --check && npm run test` (100% offline).
2. Add/update permanent Vitest tests for every new interaction, DOM/font-scale contract, keyboard/back LIFO order, and swipe-back/return-to-origin path (including a negative check confirming existing board-article return behavior did not regress).
3. Run deterministic offline Chrome CDP verification (`npm run verify:ui` or `node scripts/verify-ui-snapshot.mjs --out-dir artifacts/ui-verify-...`; see `.agents/skills/ui-verify/SKILL.md`) and **visually inspect** affected screenshots in both Dark and Light themes at `390×844` (and `768×1024` / `1280×804` when shell/2-pane layout changed).
4. If editing `ios/`, `android/`, `src/native/`, `capacitor.config.ts`, or native-only hooks/CSS (`iosLayoutTraits.ts`, `keyboardInset.ts`, `backButton.ts`), also run offline `npm run verify:ios` and `npm run verify:android` (see `.agents/skills/native-verify/SKILL.md`).
