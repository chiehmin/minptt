---
name: ui-verify
description: >-
  Run MinPtt's deterministic, 100% offline UI & parser snapshot verification suite
  (Vitest golden corpus + real Headless Chrome CDP assertions across Mobile 390x844
  and Desktop 1280x804 in Dark & Light themes), and decide when to keep the pinned
  golden fixtures versus fetching a fresh public www.ptt.cc HTTPS HTML fixture after
  PTT markup changes or user-reported rendering regressions. Use whenever modifying
  UI components, hooks, CSS, parsers, or article-display rules.
---

# MinPtt UI Snapshot Verification & Fixture Maintenance

MinPtt's Vitest suite runs in `happy-dom`, which cannot catch CSS `@layer` cascade bugs, `divide-y` border flashes, safe-area clipping, `z-index` overlap, `ImageLightbox` GPU FLIP zoom, or real scroll-up `scrollHeight` jitter (Issue #54). Always pair `npm run test` with this deterministic real-browser check for UI or parser changes.

> **Native changes (`ios/`, `android/`, `src/native/`, `capacitor.config.ts`, `connectNative`)**: desktop Chrome CDP cannot compile Swift/Java or exercise `PttNative` / Keychain / `AndroidKeyStore` / `WKWebView` / Android `WebView`. Also follow `.agents/skills/native-verify/SKILL.md` (`npm run verify:ios` and `npm run verify:android`).

## 1. Run Deterministic UI Verification

```bash
npm run verify:ui
```

What this runs (100% offline, zero external network requests, zero PTT hits):
1. Builds `dist-demo/` (`npm run build:demo`, pass `--skip-build` to reuse an existing build).
2. Serves `dist-demo/` locally on `127.0.0.1` with `site/demo-snapshot.json` merged with the pinned golden corpus in `scripts/fixtures/ui-golden/articles.json` (plus local SVG fixture images).
3. Blocks all external network traffic via CDP `Fetch` interception (returning a deterministic 1×1 PNG for external image URLs so `<img>` loads cleanly with zero flakiness).
4. Verifies across **Mobile `390×844`** and **Desktop `1280×804`** (Dark & Light themes):
   - Zero `console.error` and zero uncaught `pageerror`.
   - Zero horizontal overflow across Hot Articles, Boards, Mail, Settings, and Reader.
   - Real NBA boxscore (`NBA/M.1798265140.A.C62`) & Baseball ANSI table auto-enable 80-col Board Mode and toggle back to Reading Mode.
   - Prose with `b1..b7` ANSI highlights (`Gossiping/M.1798332486.A.0F7`), photo-heavy post (`C_Chat/M.1798340569.A.F34`), and synthetic ANSI false-positives (`Test/M.1798000502.A.003`) stay in Reading Mode.
   - Hyphenated board (`Boy-Girl`) long prose with 0 pushes.
   - 500-push thread (`Test/M.1798000500.A.001`): `ImageLightbox` opens in `data-surface="dark"`, double-click zooms, `Escape` closes; `3-5F` merged pushes; `>>12` floor preview + jump + floating `返回 NF` pill; jump-to-bottom + step-up scroll shows zero `content-visibility: auto` and monotonic `scrollTop` (Issue #54).
   - 2026 Nest multiline comment & rating article (`Test/M.1798000501.A.002`): rating score `37`, multiline body, no classic BBS tail-sync hint.
   - 4-tab navigation, Reader More bottom sheet `Escape` dismiss, Light theme toggle, and reader-width visibility (`< md` hidden, `>= md` visible).
   - Desktop 2-pane side-by-side layout with `desktop-nav-rail`.
5. Writes PNG screenshots and Tier 0 DOM/geometry `telemetry.json` into gitignored `artifacts/ui-verify/`. To inspect screenshots without burning vision tokens on unchanged screens, follow `.agents/skills/ai-ui-e2e/SKILL.md` (`npm run ui:triage -- --dir artifacts/ui-verify --telemetry artifacts/ui-verify/telemetry.json --strict`) and inspect only escalated contact sheets with `read_file` at `MediaResolution: "medium"`.

Separately, `npm run test` runs `src/lib/uiGoldenSnapshot.test.ts` (recomputing `detectHasAnsiArt` on every golden article + all `site/demo-snapshot.json` articles, and asserting exact `DOMParser` === `Cheerio` parity on every raw HTML fixture in `scripts/fixtures/ui-golden/html/`).

## 2. When to Fetch Fresh PTT Data vs. Keep Deterministic Fixtures

The golden corpus in `scripts/fixtures/ui-golden/` is **intentionally pinned** so refactoring and CI stay 100% deterministic.

### DO NOT refetch when:
- Running routine refactors, dedup, cleanup, bug fixes, or styling tweaks.
- Adjusting existing CSS/animation/layout behavior that is already represented in `manifest.json`.
- Executing inside CI or retry loops.

### DO fetch or add a new fixture when:
1. **PTT changes its Web HTML or styling contract** — e.g., new CSS classes/attributes for Nest comments, rating bars, metalines, push rows, `#article-polling`, or `/ask/over18` gates.
2. **A real user reports a parsing or rendering regression on a specific PTT URL** — e.g., an article falsely triggering Board Mode, a real boxscore failing to trigger Board Mode, broken table/image/video extraction, or broken board pagination.
3. **A new UI archetype is added** that is missing from `scripts/fixtures/ui-golden/manifest.json` (e.g., a new comment/flag/embed format).
4. **Live smoke or `site/demo-snapshot.json` shows drift** against `manifest.json` (`pttFormatVersion` changes).

## 3. How to Add a Fresh PTT HTML Fixture (HTTPS Only)

Always use stateless `www.ptt.cc` HTTPS via `npm run fixture:fetch` — **NEVER** open a BBS WebSocket or run `npm run test:live` just to grab HTML fixtures:

```bash
npm run fixture:fetch -- --url "https://www.ptt.cc/bbs/<Board>/<ArticleId>.html" --slug <kebab-case-slug>
```

Then:
1. Inspect the saved `scripts/fixtures/ui-golden/html/<slug>.html` and trim/anonymize unrelated personal data or excessive push rows while preserving the exact markup that triggered the issue.
2. Register the fixture in `scripts/fixtures/ui-golden/manifest.json` (and update `scripts/build-ui-golden-fixtures.mjs` if rebuilding `articles.json`), documenting `purpose`, `expected`, and bumping `pttFormatVersion` when PTT's markup format changed.
3. If the new case also requires a distinct rendered UI journey (beyond parser parity), add an article record or assertion in `scripts/verify-ui-snapshot.mjs`.
4. Run `npm run test && npm run verify:ui` and verify all assertions pass and the new screenshot looks right via `read_file`.
