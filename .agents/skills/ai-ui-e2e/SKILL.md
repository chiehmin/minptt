---
name: ai-ui-e2e
description: >-
  Token-efficient, high-coverage AI UI end-to-end verification using a 4-tier pyramid
  (Tier 0 deterministic DOM/geometry telemetry, Tier 1 zero-token PNG pixel-diff +
  Skia repeated-band & blank-screen heuristics + change-impact routing, Tier 2 batched
  contact sheets & BEFORE/AFTER/DIFF triptychs read at medium resolution, and Tier 3
  scoped exploratory AI + regression ratchet). Use whenever verifying UI changes,
  inspecting verify:ui / verify:ios / verify:android screenshots, or turning a newly
  caught visual bug into a permanent zero-token check.
---

# Token-Efficient AI UI End-to-End Testing (4-Tier Pyramid)

Reading every raw screenshot (`45+` Chrome CDP PNGs plus iOS/Android simulator shots) at full resolution burns **60k–120k vision tokens** per run and still misses subtle regressions like 2px overflow, placeholder clipping, or keyboard-viewport double subtraction.

Instead, push **95%+ of checks into deterministic code (0 AI tokens)** and reserve vision tokens strictly for changed, newly added, or anomaly-flagged screens packed into labeled contact sheets.

---

## 1. The 4-Tier Pyramid & Token Budget

| Tier | Mechanism | Cost | What It Catches |
| :--- | :--- | :--- | :--- |
| **Tier 0** | Deterministic DOM/geometry/style probes inside `scripts/verify-ui-snapshot.mjs` (`telemetry.json`) & `src/lib/nativeSmoke.ts` | **0 tokens** | `scrollWidth` overflow, `overflow: clip` hidden `clippedPanes` (`getBoundingClientRect()`), truncated `<input>`/`<textarea>` placeholders (`canvas.measureText`), clipped compact pills/tabs, small touch targets, lingering `animate-*` classes, `content-visibility: auto`, scroll monotonicity, `console.error` / `pageerror`. |
| **Tier 1** | `scripts/ai-ui-triage.mjs` (pure Node `node:zlib`, 0 npm deps) + `scripts/lib/change-impact.mjs` | **0 tokens** | Blank/solid/ErrorBoundary screens (`blank-or-solid`), WebView GPU/Skia tile aliasing (`repeated-horizontal-band`), pixel diffs vs `--baseline` (ignoring dynamic OS status bar & home indicator), and `git diff` routing of unchanged screens out of Tier 2. |
| **Tier 2** | Batched `3×2` (portrait) / `2×2` (landscape) contact sheets + optional `BEFORE \| AFTER \| DIFF` triptychs | **~400–2,000 tokens** | Visual polish, typography hierarchy, contrast feel, awkward line wraps, spacing/alignment, icon clarity, Dark/Light/OLED parity. Read sheets with `read_file` at **`MediaResolution: "medium"`**; zoom into an individual raw PNG at **`"high"`** *only* if a tile looks suspect or is red-bordered (`flagged`). |
| **Tier 3** | Scoped exploratory AI walk + **Regression Ratchet** | **~1k–5k tokens** | Novel user-journey bugs, state-transition edge cases, and copy/UX awkwardness on brand-new features or release sign-off. Every bug caught MUST be downgraded into a permanent Tier 0 assertion or Tier 1 rule so AI never pays tokens to catch it twice. |

**Rule of thumb**: A typical 1-component UI PR should spend **`< 2,000` vision tokens** (vs `~80,000` naive) while checking **100%** of screenshots with Tier 0 + Tier 1.

---

## 2. Standard Workflow

### A. Before editing UI (optional, best for visual diffs)
Preserve the current clean screenshots as a baseline when `artifacts/ui-verify/` already exists:
```bash
rm -rf artifacts/ui-verify-before && cp -R artifacts/ui-verify artifacts/ui-verify-before
```

### B. After editing UI — run Tier 0 + Tier 1
```bash
# Chrome CDP (Mobile 390x844 + Tablet 768x1024 + Desktop 1280x804, Dark/Light/OLED)
MINPTT_SKIP_TSC=1 npm run verify:ui

# With a before-baseline (skips all unchanged screens; builds BEFORE|AFTER|DIFF triptychs)
node scripts/ai-ui-triage.mjs \
  --dir artifacts/ui-verify \
  --baseline artifacts/ui-verify-before \
  --telemetry artifacts/ui-verify/telemetry.json \
  --out artifacts/ui-triage \
  --triptychs \
  --strict

# Without a baseline (still scans ALL PNGs with Tier 1 anomaly detectors; scopes Tier 2 sheets by git diff)
node scripts/ai-ui-triage.mjs \
  --dir artifacts/ui-verify \
  --diff-base HEAD \
  --telemetry artifacts/ui-verify/telemetry.json \
  --out artifacts/ui-triage \
  --strict
```

### C. Native iOS / Android screenshots (ignore dynamic status-bar clock & home indicator)
```bash
node scripts/ai-ui-triage.mjs \
  --dir artifacts/verify-android \
  --ignore-top-pct 0.055 --ignore-bottom-pct 0.03 \
  --out artifacts/ui-triage-android \
  --strict

node scripts/ai-ui-triage.mjs \
  --dir artifacts/verify-ios \
  --ignore-top-pct 0.06 --ignore-bottom-pct 0.035 \
  --out artifacts/ui-triage-ios \
  --strict
```

### D. Tier 2 — inspect ONLY escalated outputs
1. Read `artifacts/ui-triage/summary.md` first (tiny text output).
2. If `escalated === 0` and exit code is `0`, **stop — 0 images to open**.
3. Otherwise open only the listed `sheet-*.png` (and `triptych-*.png` if changed) with `read_file` using `ImageOptions: { MediaResolution: "medium" }`.
4. Only when a specific tile (`[A2]`, etc.) has a red border or looks visually wrong, open its original PNG from `summary.md` at `MediaResolution: "high"`.

### E. Updating a baseline
Never update a baseline while `--strict` reports flagged anomalies:
```bash
node scripts/ai-ui-triage.mjs --dir artifacts/ui-verify --update-baseline artifacts/ui-verify-before
```

---

## 3. Tier 3 — Scoped Exploratory Checklist (New Features / Releases Only)

Only walk journeys mapped to the changed area (never re-explore the whole app):
1. Check `scripts/lib/change-impact.mjs` output (`npm run verify:gate -- --plan`) for matching `docs/manual-qa.md` tags.
2. Stress **adversarial states** in `verify-ui-snapshot.mjs` or `verify-fullstack-bbs.mjs` / `verify:ios:docker` / `verify:android:docker`:
   - Empty state, long CJK title/placeholder, untitled `(無標題)`, deleted tombstone, 500-push list.
   - Rapid toggles (Dark ↔ Light ↔ OLED, Reading ↔ Board Mode, reverse list on/off).
   - Keyboard open/close on iOS & Android + narrow (`390px`), `sm:` boundary (`640–767px`), tablet (`768px`), and desktop (`1280px`).
   - Escape / Android `KEYCODE_BACK` LIFO dismiss + touch swipe-back exclusion (`data-no-swipe`).
   - Stale-cache / 404 optimistic post + push + edit + delete + offline/error recovery.
3. **Never dump full `document.body.innerHTML`** into context. Always extract compact JSON (`data-testid`, `getBoundingClientRect()`, `aria-pressed`, visible button labels, short text counts).

---

## 4. The Regression Ratchet (Mandatory After Every Visual/UX Bug)

Whenever a human, reviewer, or Tier 2/3 inspection catches a visual bug:
1. Fix the root cause.
2. Add a **specific regression test** (Vitest + CDP / native smoke).
3. Ask: *"Could a generalized detector catch this **entire bug class** at Tier 0 or Tier 1?"*
   - *Clipped pane hidden by `overflow: clip`* → Tier 0 `clippedPanes` check (already added).
   - *Truncated input placeholder* → Tier 0 `truncatedPlaceholders` check (`canvas.measureText`).
   - *Android WebView Skia tile duplication* → Tier 1 `repeated-horizontal-band` detector.
   - *Blank / white / black crash screen* → Tier 1 `blank-or-solid` detector.
   - *Single-line toast wrapping an orphan char* → Tier 0 toast-line-count check.
   - If yes, upgrade Tier 0/1 and cover the detector with a unit test in `scripts/ai-ui-triage.test.mjs` so future agents pay **0 tokens** for that bug class forever.
