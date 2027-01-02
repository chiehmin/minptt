---
name: adversarial-review
description: >-
  Run an independent, fresh-context adversarial code review convergence loop
  before finishing non-trivial changes, when auditing a diff, PR, or merged
  commits, and before cutting a release (`<prev-tag>..HEAD`). Spawns fresh
  read-only reviewer subagent(s) with zero shared implementation history, triages
  `P0/P1/actionable P2` findings directly against code, fixes verified issues
  with regression tests, and repeats bounded rounds until `0 P0 / 0 P1 / 0
  actionable P2` remain. Portable across projects and agent harnesses
  (Antigravity, Claude Code, Codex, T3 Code).
---

# Independent Adversarial Review (Convergence Loop)

Authors suffer from confirmation bias: tests written by the implementer tend to validate the same assumptions as the code. This skill eliminates that bias with a fresh, independent reviewer loop that converges to **`0 P0 · 0 P1 · 0 actionable P2`**.

---

## 1. When to Run (and Tiering)

Choose the tier before starting so routine edits stay fast while risky changes get deep coverage:

| Tier | Scope | R1 Reviewers | Max Rounds |
| :--- | :--- | :--- | :---: |
| **Skip** | 1-line typo, pure comment/doc wording tweak, formatting-only change, or pure version bump with zero logic edits | 0 | 0 |
| **Standard** | Focused single-domain feature, bug fix, or refactor (`<= ~300` changed LOC and 1–2 layers) | **1** fresh reviewer | **3** |
| **Deep / Release** | Large or multi-layer diff (`> ~300` LOC or `>= 8` files), auth/security/crypto/payments, concurrency/state machines/protocols/networking, DB/schema migrations, CI/release pipelines, or **pre-release audits** (`<prev-tag>..HEAD`) | **2–3** parallel domain-specialist reviewers | **4** |

> For **audit-only** requests ("check my changes / PR / recent commits — don't edit yet"), run R1, verify findings against code, and report the triaged list without modifying files.

---

## 2. Severity Rubric

Every finding **must** cite an exact `file:line`, a concrete trigger scenario, and user/system impact. Reject vague "consider improving" comments.

- **`P0` (Blocker)**: data loss or corruption; security vulnerability (injection, auth bypass, secret leak, SSRF, debug/test harness shipped in release); crash, deadlock, or infinite loop; broken build or release artifact; violated hard safety, privacy, or rate-limit invariant.
- **`P1` (High)**: reproducible functional bug; race condition, stale closure, or abort/cancel leak; broken user contract or regression; missing error handling that leaves a stuck or misleading state; broken UI/accessibility (overlap, clipping, trapped focus, unreachable control, lost input).
- **`P2` (Actionable Medium)**: real edge-case bug; resource or listener leak; cache or invalidation inconsistency; missing test covering a changed branch or failure mode; meaningful performance regression; drift between code and docs/contracts/schemas.
- **Non-blocking (`P3` / Nit — does NOT keep the loop open)**: pure style preference, speculative refactor of untouched code, hypothetical issue impossible under enforced invariants, or renaming without ambiguity.

---

## 3. Spawning a Fresh Reviewer (Tool-Agnostic)

The reviewer **must** run in a fresh context with **no shared implementation history** and **read-only** intent (never edit files inside a reviewer). Use whichever mechanism your active harness provides:

- **Antigravity**: `invoke_subagent` with `TypeName: "research"` (read-only).
- **Claude Code**: `Agent` (read-only `Explore` / `general-purpose` instructed not to edit) in a fresh context.
- **Codex**: `spawn_agent` / review subagent in a fresh context.
- **T3 Code multi-provider orchestration**: `delegate_task` with `role: "review"` (especially effective when routing to a **different provider/model** for cross-model diversity; follow workspace/worktree diff rules so the reviewer sees uncommitted edits).
- **No subagent tool available**: do **not** fake an independent review. Mark it `SKIPPED_UNAVAILABLE` in the receipt (you may still run a clearly labeled single-pass self-audit if helpful).

---

## 4. The Convergence Loop (`R1 → R2 → … → Rn`)

### Step A — R1: Full-Scope Audit

1. Capture the exact review target:
   - In-progress work: `git diff <base>...HEAD` + `git diff HEAD` (or `git diff --cached` + unstaged `git diff`) + untracked new files (`git ls-files --others --exclude-standard`) so staged changes and newly added files are never skipped.
   - Pre-release audit: `<prev-tag>..HEAD` (including commits merged from other branches, PRs, or parallel agents).
2. Load repository invariants (`AGENTS.md`, `CLAUDE.md`, or equivalent) and any acceptance contract or domain checklist.
3. For **Deep / Release** tier, split R1 across **2–3 orthogonal domains** so each reviewer reads deeply instead of skimming, for example:
   - *Logic, state, caching, concurrency, and data flow*
   - *UI, styling, layout, gestures, accessibility, and responsive behavior*
   - *Security, auth, external protocols/rate limits, CI/release isolation, and contracts*
4. Brief each reviewer with the prompt template in **Section 6** (plus the diff or exact file paths/commands to inspect, and the relevant checklists).

### Step B — Triage, Fix & Re-Verify (Coordinator)

1. **Verify every reported finding directly in code** (never blindly apply feedback, and never silently drop a finding).
2. Classify each finding:
   - `FIXED` — valid issue; note what changed and the regression test added.
   - `FALSE_POSITIVE` — disproven with exact `file:line` or invariant evidence.
   - `OUT_OF_SCOPE` — pre-existing untouched issue (note for a follow-up issue if severe; do not ignore if it blocks the release).
   - `DEFERRED` — `P3`/non-blocking (or `P0–P2` only with explicit user approval).
3. Fix all valid `P0`, `P1`, and `actionable P2` findings in one clean batch.
4. **Test-contract discipline**: never weaken, skip, or flip an existing user-contract assertion to make a fix pass without explicit user confirmation (and call out any intentional contract tightening in your final summary).
5. **Regression ratchet**: add or tighten a permanent test for every valid bug class caught (at the lowest layer that faithfully reproduces it).
6. **Re-run all affected verification checks** (typecheck, tests, lint, build, UI/E2E as applicable) *before* launching the next review round.

### Step C — R2+: Fresh Convergence Re-Check

1. Spawn a **brand-new** reviewer (do not reuse R1's conversation unless the user explicitly asks to continue with that reviewer).
2. Provide:
   - The original task brief / acceptance contract.
   - The **delta diff** since the prior round (plus exact touched file paths so the reviewer can read surrounding context). For uncommitted work where `git diff HEAD` stays cumulative, snapshot the pre-fix state before editing (e.g., a temporary WIP round commit, `git stash create`, or a saved `git diff HEAD` patch — note `git stash create` prints an empty string if no tracked files changed and both `git stash create` and `git diff HEAD` cover **tracked files only**, so copy/snapshot untracked files separately or stage them into the WIP round commit).
   - The prior round's findings table — including **`FALSE_POSITIVE` and `OUT_OF_SCOPE` rejections with your evidence** — so the new reviewer can both verify fixes introduced no regressions *and* challenge bad rejections.
3. Instruct the reviewer not to expand scope into untouched legacy code unless a new edit broke it.

### Step D — Stop & Circuit-Breaker Rules

- **Converged**: `0 P0 · 0 P1 · 0 actionable P2` on the latest production code. *(If a final edit only adds/adjusts a test with zero production-code diff and the test passes, you may stop without another full round — note this explicitly. On **Deep / Release** tier, or whenever a dismissal is disputed, dismissing any new `P0`/`P1` as `FALSE_POSITIVE` with zero code edits requires a fresh next-round check of your evidence within the max-rounds budget — or explicit user sign-off — rather than unilateral closure.)*
- **Anti-churn stop**: if R2+ reports only `P3`/style nits or repeats an already-disproven false positive with no new evidence, stop and record them as non-blocking.
- **Max rounds reached** (default: 3 Standard, 4 Deep/Release): stop looping and **do not** claim convergence. Report the remaining open findings (with evidence) to the user for a decision.

---

## 5. Universal Attack Checklist

Append any repository-specific checklist (from `AGENTS.md`, `CLAUDE.md`, or domain skills) before dispatching:

- **Correctness & boundaries**: empty/null/undefined inputs, off-by-one, zero/negative/NaN, timezone/DST/clock skew, Unicode/encoding/byte-length limits, error/partial-failure paths.
- **Async, concurrency & cancellation**: race conditions, stale closures, out-of-order responses, missing `AbortController` propagation, double-submit/re-entrancy, cleanup after unmount/disconnect/backgrounding, lost timers/listeners.
- **State, caching & persistence**: cache poisoning, missing invalidation on mutation/error/account switch, `localStorage`/disk write failure (`QuotaExceededError`/read-only — fail closed vs. fail open), partial rollback, schema migration safety.
- **Security & release isolation**: injection (XSS, SQL, shell, path traversal), auth/permission checks, SSRF/URL/origin/redirect allowlists, secret/PII leakage in logs or artifacts, debug/test-only flags or harnesses leaking into production/release builds, external rate-limit/anti-abuse guards.
- **Contracts & compatibility**: API/CLI/IPC signatures, serialization compatibility, config/env defaults, CI workflow trigger/permission/`needs` edge cases, docs drifting from behavior.
- **UI, CSS & accessibility** *(when applicable)*: overflow/clipping, z-index/stacking, safe areas, keyboard/focus trap & restore, touch vs. desktop pointer/IME/`e.repeat`, reduced motion, theme contrast, text truncation at small viewports or large OS font sizes.
- **Performance & resources**: unnecessary re-renders, memoization busts, O(N²) loops, layout thrashing in scroll handlers, unclosed handles/sockets/containers, accidental bundle bloat or lazy-chunk contamination.
- **Tests**: assertions that actually fail when the bug returns, no weakened/flipped existing user contracts, coverage of failure/cancel/boundary paths (not just happy paths).

---

## 6. Reviewer Prompt Template

```text
Perform a strict, read-only, adversarial review of the changes described below.
Do NOT edit any files. Assume there are subtle bugs and try to break the code.

Scope / Goal:
<1-3 sentence task summary or Acceptance Contract, plus repo invariants pointer>

Domain Focus (optional):
<e.g., Logic/state/concurrency | UI/CSS/a11y | Security/auth/release>

How to inspect:
<paste diff or exact git diff command + untracked/changed file paths>

Prior-Round Dispositions (R2+ only):
<list prior P0/P1/P2 findings marked FIXED or FALSE_POSITIVE/OUT_OF_SCOPE with evidence;
verify fixes introduced no regressions and challenge any weak rejection>

Attack Checklist:
<universal checklist items relevant to the diff + repo-specific invariants>

Output format:
- List only concrete, evidence-backed findings grouped by `P0`, `P1`, `P2` (actionable), and `P3` (non-blocking nits).
- For every finding include: exact `file:line`, trigger scenario, impact, and minimal suggested fix.
- Do not pad with praise or speculative refactors of untouched code.
- End with an exact verdict line: `Verdict: X P0 · Y P1 · Z actionable P2`.
```

---

## 7. Pre-Release Mode (`<prev-tag>..HEAD`)

When invoked before tagging a release:
1. Inspect `git log --oneline <prev-tag>..HEAD` and identify any commits merged from other branches, PRs, or parallel agents that have **not** yet gone through an adversarial review loop.
2. Run at least one **Deep / Release** R1 pass over every unreviewed commit (or the full `<prev-tag>..HEAD` diff when in doubt, checking cross-commit interactions).
3. Verify zero debug/test harnesses, stray secrets, PII, or unverified workflow changes enter the release, and converge to `0 P0 · 0 P1 · 0 actionable P2` before tagging — or obtain **explicit user sign-off** if stopped (`STOPPED_MAX_ROUNDS`) or `SKIPPED_UNAVAILABLE` (no subagent tool in the harness).

---

## 8. Convergence Receipt (Include in Final Reply)

Always include a concise receipt in the final delivery or release summary:

- **Review Loop**: `R1 (0 P0 · 2 P1 · 4 P2) → R2 (0 P0 · 0 P1 · 1 P2) → R3 (0 P0 · 0 P1 · 0 P2) [converged]` *(or `[converged · N deferred]` / `[audit-only]` / `SKIPPED (<reason>)` / `SKIPPED_UNAVAILABLE` / `STOPPED_MAX_ROUNDS`)*
- **Scope & Reviewers**: `<base>..HEAD` or working tree; tier & reviewer count/domains (plus harness/model if cross-model).
- **Dispositions**: brief summary of key fixes, any `FALSE_POSITIVE` / `OUT_OF_SCOPE` rejections with 1-line rationale, and any intentional test-contract change or post-verdict test-only edit.
