---
name: autonomous-delivery
description: >-
  End-to-end high-trust agentic development workflow for delivering MinPtt features
  and bug fixes autonomously with minimal user babysitting and near-zero regression
  risk. Enforces an upfront Acceptance Contract, impact-aware verification gate
  (`npm run verify:gate`), token-efficient 4-tier visual triage (`ai-ui-e2e`),
  independent fresh-context adversarial review (convergence to 0 P0/P1/actionable P2),
  the Regression Ratchet, and an honest Verification Receipt separating PASS from
  SKIPPED_UNAVAILABLE and HUMAN_ONLY items.
---

# Autonomous Delivery Workflow (Zero-Babysitting Protocol)

Use this workflow whenever the user gives a requirement ("幫我加 X", "修 Y", "重構 Z") and expects it delivered completely without acting as the manual QA tester.

---

## Core Principle: Replace "Trust Me" with Mechanical Proof

Regressions slip through autonomous agents for 4 repeatable reasons:
1. **Unstated contract** — the agent optimizes for the wrong edge case.
2. **`happy-dom` blind spots** — CSS `overflow: clip`, WebView Skia tile aliasing, keyboard insets, and truncated placeholders pass unit tests cleanly.
3. **Forgotten checks & silent skips** — the agent forgets `verify:android`, `perf`, `store DCE`, or claims "verified" when Docker/emulator wasn't installed.
4. **Same-agent confirmation bias** — the author writes tests matching its own assumptions.

The 7 phases below eliminate all four structurally.

---

## Phase 1 — Acceptance Contract (Before Editing)

Write a crisp 5-line contract in your working notes (and share briefly if non-trivial):
- **Goal**: what changes for the user.
- **Observable behavior**: exact UI/state/API behavior across Dark/Light/OLED, Mobile (`390px`) / `sm:` (`640–767px`) / Tablet (`768px`) / Desktop (`1280px`), and iOS/Android as applicable.
- **Non-goals**: what must NOT change.
- **Invariants**: check `AGENTS.md`, plus `docs/ui-guidelines.md` (for UI/CSS/navigation) or `docs/bbs-verification-checklist.md` (for BBS/WS/auth).
- **Failure modes**: empty/loading/error/offline/stale-cache/keyboard-open/concurrent-op states.

Ask the user **only** when there is a genuine product ambiguity with meaningfully different outcomes. Otherwise follow existing repository conventions and state the assumption.

---

## Phase 2 — Impact Plan & Pre-Edit Baseline

1. Preview the required checks and impacted screens:
   ```bash
   npm run doctor               # check Chrome, Xcode/iOS, Android, Docker readiness
   npm run verify:gate -- --plan --files <planned-paths>
   ```
2. If editing UI and `artifacts/ui-verify/` already exists, snapshot a baseline so Tier 1 can produce exact `BEFORE | AFTER | DIFF` triptychs:
   ```bash
   rm -rf artifacts/ui-verify-before && cp -R artifacts/ui-verify artifacts/ui-verify-before
   ```
3. Check for concurrent edits (`git status -s && git fetch origin main`) so you never collide with another agent or branch.

---

## Phase 3 — Minimal-Blast-Radius Implementation + Failing-First Tests

- Reuse canonical SSOT helpers listed in `AGENTS.md` (never duplicate parsers, `safeStorage`, `BottomSheet` `SHEET_*` tokens, `motion.ts`, `pushColorClasses.ts`, etc.).
- Keep `src/bbs/` structural refactors strictly separate from protocol behavior changes.
- For every bug fix, write a test that reproduces the failure **before** (or right alongside) fixing it — prefer the lowest layer that actually reproduces the bug class (`happy-dom` for logic, Chrome CDP `verify:ui` for CSS/layout/scroll, Docker `pttbbs` / `verify:ios:docker` / `verify:android:docker` for real BBS & WebView).
- **Never** weaken, skip, or flip an existing user-contract assertion to make a new change pass without explicit user approval.

---

## Phase 4 — Closed-Loop Verification Gate

Run the single impact-aware gate instead of manually remembering commands:
```bash
npm run verify:gate -- --run --tier pr                                    # routine feature / bugfix
npm run verify:gate -- --run --tier release --base <prev-tag> --strict-missing  # release / cross-cutting change
```
The gate automatically:
- Runs `version:check`, `typecheck`, `test` (plus `category-seeds-fresh` in `release` tier) in parallel.
- Builds `web+server` / `mobile` and runs `store-dce` (incl. `MINPTT_NATIVE_SMOKE_` leak check), `npm run perf -- --skip-build` (or `--build` if only perf files changed), `verify:ui`, `ui:triage --strict`, `verify:android` (+ Release Java compile + Android triage), `verify:ios` (+ iOS triage), `bbs-docker` (`classic`/`nest`/`web`), Chrome CDP `verify:fullstack:docker` (`classic`/`nest`), and native `verify:{android,ios}:docker:{web,nest}` (+ triage) strictly according to `scripts/lib/change-impact.mjs`.
- Checks hygiene (`git diff --check`, no staged secrets, no `MINPTT_NATIVE_SMOKE_` in `dist/` / synced native `public/`, no stray `ios/.../swiftpm/`).
- Reads `coverage/coverage-summary.json` (if present) and highlights any touched file under 70% line coverage.
- Writes `artifacts/verify-gate/receipt.md` + `receipt.json`.

**For BBS / native test-site changes**: `verify:gate` automatically schedules Docker/test-site suites when impacted (and all of them in `--tier release`); run `npm run verify:ios:docker -- --mock-bbs` only to smoke-test the native bridge when Docker is absent locally, and confirm `.github/workflows/bbs-e2e.yml` on CI. **NEVER** run formal-site `--live-bbs` or `test:live` autonomously.

---

## Phase 5 — Token-Efficient Visual Triage (`ai-ui-e2e`)

If `verify:ui`, `verify:ios`, or `verify:android` ran:
1. Follow `.agents/skills/ai-ui-e2e/SKILL.md`.
2. Read `artifacts/ui-triage/summary.md` first.
3. Open **only** escalated `sheet-*.png` / `triptych-*.png` via `read_file` at `MediaResolution: "medium"`; zoom to `"high"` on individual raw PNGs only if flagged or suspect.
4. For any UI change involving text truncation, contrast, keyboard lift, or Skia rendering, verify both Dark and Light themes (and both iOS + Android if native CSS/hooks/bridge changed).

---

## Phase 6 — Independent Adversarial Review (Convergence Loop)

Before committing or reporting "done" on any non-trivial change (anything beyond a 1-line typo/doc edit), follow **`.agents/skills/adversarial-review/SKILL.md`** end-to-end until **`0 P0 · 0 P1 · 0 actionable P2`** remain (using its tiering: 1 fresh reviewer / up to 3 rounds for Standard; 2–3 parallel domain-specialist reviewers / up to 4 rounds for Deep/Release, tool-agnostic fresh read-only subagent or `delegate_task`, delta R2+ re-checks with prior rejections, and circuit-breaker rules).

Append these **MinPtt-specific attack checks** to the universal checklist:
- `overflow: clip` / Tailwind v4 `@layer` / `divide-y` bare `transition` flashes / `pt-safe` + `p*` collisions / `WKWebView` & Android WebView Skia quirks.
- Release-build isolation (`#if DEBUG`, `src/debug/`, `VITE_NATIVE_SMOKE`, store-channel DCE for `api.github.com` / `latest-release.json` / `AppUpdateHost`), URL/Origin/redirect allowlists, and SSRF guards.
- PTT anti-DDoS invariants (60s hard guard, auto-login anti-storm guard, 120s `TELNET_NOP`, `autoKeepDuplicate: true`, zero autonomous `--live-bbs` / `test:live`, row-22/23-only prompt matching).
- `rem`-only typography (no `text-[Npx]`), `content-visibility: auto` forbidden on push rows, zero hardcoded competitor names, and Settings preview SSOT parity.

---

## Phase 7 — Regression Ratchet & Honest Delivery

1. **Regression Ratchet**: if Phase 4, 5, or 6 (or the user) caught a bug, promote the bug **class** into a permanent Tier 0 DOM probe, Tier 1 PNG heuristic (`scripts/ai-ui-triage.mjs`), or contract test (`scripts/native-bridge.test.mjs`) whenever feasible.
2. **Clean commit**: stage explicit paths only (never `git add -A`), re-check `git status -s` and `git diff --check`. Before pushing, confirm `git fetch origin main` shows `BEHIND == 0` and clean `dist/` + `rm -rf ios/.../swiftpm`.
3. **Honest Delivery Report**: summarize:
   - What changed (concise, with clickable `file://` links).
   - The `verify:gate` receipt (clearly distinguishing **`PASS`**, **`SKIPPED_UNAVAILABLE`**, and **`HUMAN_ONLY`** — **never** summarize a skipped check as verified).
   - The `adversarial-review` convergence receipt (`R1..Rn -> 0 P0 · 0 P1 · 0 actionable P2`, tier/reviewers, dispositions, and any rejected false positives or intentional contract changes).
   - Any bugs caught and fixed + generalized ratchets added.
   - The exact (ideally empty!) residual checklist from `docs/manual-qa.md` that truly requires human eyes/hands (e.g., StoreKit sandbox, real formal PTT write at human speed, physical-device haptics).
