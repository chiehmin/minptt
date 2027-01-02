---
name: release-minptt
description: >-
  End-to-end MinPtt release runbook: inspect changes since the previous tag,
  enforce independent adversarial review convergence (`0 P0 / 0 P1 / 0 actionable P2`),
  rebuild hot-board article category seeds when stale, check whether docs/wiki
  need updates, sync all 9 version files, run the full offline + isolated test-site
  E2E release gate (`npm run verify:gate -- --run --tier release --base <prev-tag> --strict-missing`),
  push main and verify CI `bbs-e2e.yml` before pushing an annotated tag, verify GitHub Actions +
  release assets, publish concise Traditional Chinese release notes, confirm GitHub
  Pages deploy, and emit an honest release receipt. Use whenever cutting a new
  MinPtt release (vX.Y.Z).
---

# MinPtt Release Runbook

Follow these steps strictly in order when cutting release `vX.Y.Z`. Never mention competing PTT clients anywhere. **Never initiate formal-site `npm run test:live` or `--live-bbs` autonomously** (strictly human-only, readonly, 1 WS when explicitly requested — see `AGENTS.md` §3). All automated release BBS/Web E2E runs against the isolated loopback Docker `pttbbs` + `boardd` + `pttweb` test site (**0 formal PTT hits**).

---

## 1. Review Scope, Adversarial Review Gate & Docs

1. Confirm a clean working tree on `main`, fetch tags, and inspect commits since the previous **stable** release:
   ```bash
   git status --short && git fetch origin --no-tags main 'refs/tags/v*:refs/tags/v*'
   PREV_TAG="$(git describe --tags --abbrev=0 --match 'v*' --exclude '*-*')"
   echo "PREV_TAG=${PREV_TAG}"
   git log --oneline "${PREV_TAG}..HEAD"
   ```
   Confirm `HEAD` is not behind `origin/main` (rebase/fast-forward first if needed), and confirm `PREV_TAG` is non-empty and does not point directly at `HEAD` when expecting new commits. *(Drop `--exclude '*-*'` only when intentionally diffing consecutive prereleases.)*
2. **Independent Adversarial Review Gate (Mandatory before tagging)**:
   - Follow **`.agents/skills/adversarial-review/SKILL.md`** in **Pre-Release Mode** over `${PREV_TAG}..HEAD` (specifically catching any commits merged from other branches, PRs, or parallel agents that have not yet gone through the loop, plus cross-commit interactions).
   - Also scan `git diff "${PREV_TAG}..HEAD"` for PII, secrets, or competing client names.
   - Commit any verified review fixes in their own explicit atomic commit(s) before Step 2.2 (do not mix them into `chore(release): bump version to X.Y.Z`).
   - Do **not** proceed to tagging until the loop converges to **`0 P0 · 0 P1 · 0 actionable P2`** — or, if findings remain or the review is `SKIPPED_UNAVAILABLE` (no subagent tool in the harness), until you obtain **explicit user sign-off**.
3. **Wiki, Docs & Store Screenshots Check**:
   - Update `docs/wiki/*.md`, `README.md`, or `site/index.html` **only** when substantive user-facing features, install steps, or architecture changed. Skip on pure bugfix/patch releases. Never hardcode `vX.Y.Z` stamps inside `docs/wiki/*.md` prose (link to GitHub Releases instead). Commit doc/screenshot edits before Step 2.2, and **defer `npm run wiki:push` until after the release tag succeeds** (so aborted releases do not publish ahead-of-time wiki docs).
   - **Store Screenshot 4+ Compliance Gate (Apple Guideline 2.3.8 / 2.3.9 & Google Play)**: Whenever refreshing `docs/screenshots/appstore/iphone-6.9/*.png` (`npm run screenshots:ios`) or `docs/screenshots/playstore/` (`npm run screenshots` + `npm run playstore:assets`) for a store submission, **open and visually inspect every PNG** via `read_file` before committing or uploading to confirm: (a) zero 18+ boards or yellow `滿 18 歲並納入` banners, (b) zero military/violent/political/tragic headlines (no `Stock` breaking war news), (c) zero profanity/vulgarity/`(本文已被移除)` rows, and (d) opaque PNGs (`hasAlpha: no`) matching target store dimensions. See `.agents/skills/site-screenshots/SKILL.md` Section 3 for full rules.
4. **Hot-Board Article Category Seeds Gate (Mandatory before release)**:
   - Check freshness first (0 network calls; `--check-age 1` measures age from `BOARD_CATEGORY_SEEDS_UPDATED_AT` at **UTC midnight `00:00 UTC`**, not a rolling 24h window):
     ```bash
     npm run categories:sync -- --check-age 1
     ```
   - If stale (exits non-zero) — or whenever the user explicitly asks to rebuild — rebuild `src/data/pttBoardCategorySeeds.ts` from live public `www.ptt.cc` HTTPS index pages (0 BBS logins, 0 WebSockets) and inspect the diff for one-off noise, profanity, or dynamic slash-encoded trade tags:
     ```bash
     npm run categories:sync
     git diff src/data/pttBoardCategorySeeds.ts
     ```
   - Commit refreshed seeds in its own `chore(data): refresh hot-board category seeds` commit (or stage explicitly with the release bump). Never bypass a failed run by deleting existing entries or hand-editing `BOARD_CATEGORY_SEEDS_UPDATED_AT` (single-board errors preserve prior seeds; if `> 25%` of boards fail, the script aborts without overwriting — pause and retry or get user sign-off before releasing).

---

## 2. Bump Version & Run Full Release + Test-Site E2E Gate

1. Check local toolchain readiness (Chrome, Xcode/iOS Simulator, Android SDK/Emulator, Docker, `gh`):
   ```bash
   npm run doctor
   ```
2. Sync all 9 tracked version files to `X.Y.Z`:
   ```bash
   node scripts/sync-version.mjs X.Y.Z
   ```
   *(If legitimate multi-release bundle growth pushes `bundle.*` over the 5% gate against a stale `scripts/perf/baseline.json`, inspect `npm run perf` first and — if justified — refresh it in a dedicated `chore(perf): refresh perf baseline ...` commit via `npm run perf:update`, noting Ubuntu CI `gzip` can sit ~1 KiB higher than macOS.)*
3. Run the unified release verification gate against `${PREV_TAG}` with `--strict-missing` (fails if any required toolchain/check is skipped):
   ```bash
   npm run verify:gate -- --run --tier release --base "${PREV_TAG}" --strict-missing
   ```
   This single gate executes (all **0 formal PTT hits**):
   - **Core offline**: `version:check`, `categories:sync -- --check-age 1`, `typecheck`, full `npm run test`, `npm run build` (Web PWA + server), `npm run perf -- --skip-build`, `build:mobile`, and Play Store + App Store DCE / smoke-harness leak check (`store-dce`).
   - **Web UI CDP**: `verify:ui` + `ai-ui-triage --strict`.
   - **Isolated Docker Test-Site E2E (Protocol + Full-Stack Web + Official `pttweb`)**:
     - `verify:fullstack:docker` (`classic` & `CONFIG_NEST`) — Chrome CDP + real Docker `pttbbs`.
     - `test:bbs:docker` (`classic`), `test:bbs:docker:nest` (`CONFIG_NEST`), and `test:bbs:docker:web` (real `mbbsd` + `daemon/boardd` + official `ptt/pttweb` on `:3080`).
   - **Native Offline Smoke**: `verify:android` + `./gradlew compileReleaseJavaWithJavac` + `ai-ui-triage --strict`, and `verify:ios` + `ai-ui-triage --strict` (automatically uses `--all-devices` when `AppBridgeViewController` or `iosLayoutTraits.ts` changed).
   - **Native Isolated Test-Site E2E (`PttNative` ↔ real `pttbbs` / `pttweb`, 0 formal PTT hits)**:
     - `verify:android:docker:web` (`classic` + real `boardd` + `pttweb`) & `verify:android:docker:nest` (`CONFIG_NEST`) + triage.
     - `verify:ios:docker:web` (`classic` + real `boardd` + `pttweb`) & `verify:ios:docker:nest` (`CONFIG_NEST`) + triage.
   - **Hygiene**: `git diff --check`, no staged secrets, no `MINPTT_NATIVE_SMOKE_` in `dist/` / `ios/App/App/public/` / `android/app/src/main/assets/public/`, no stray `ios/.../swiftpm/`.
   - *(If `verify:gate` catches a defect requiring a code edit, fix it, re-run the affected checks first, run a delta `adversarial-review` round until `0 P0 · 0 P1 · 0 actionable P2`, and commit the fix separately before proceeding to Step 3.)*
4. **Additional conditional checks (when impacted since `${PREV_TAG}`)**:
   - **iPhone Duo / iPad layout changes** (if not auto-triggered): `MINPTT_SKIP_TSC=1 node scripts/verify-ios-sim.mjs --all-devices`.
   - **HTTPS / `httpGet` / `saveImage` / `uploadImage` / `www.ptt.cc` parser changes only** (stateless HTTPS, **0 BBS logins**): optionally run `npm run test:live:http`, `npm run verify:ios:live`, and `npm run verify:android:live` locally (residential IP avoids datacenter blocks).
   - **Visual triage**: inspect `artifacts/verify-gate/receipt.md` and any escalated contact sheets / triptychs from `artifacts/ui-triage*` via `read_file` at `MediaResolution: "medium"`.
5. **Handling unavailable toolchains honestly**:
   - If the current machine lacks Docker, Android Emulator, or Xcode, do **not** bypass `--strict-missing` silently or claim the suite passed.
   - To run missing suites on CI against the **exact release commit**, **first complete Step 3.1–3.2 (commit and push `main`, without pushing the tag)**, then dispatch `.github/workflows/bbs-e2e.yml` (`-f profile=all`) for Docker/Web E2E and `gh workflow run native-verify.yml --ref main -f docker_bbs=true` (add `-f include_ipad=true` if iPad layout changed; wait for `bbs-e2e.yml` to refresh `:-latest` GHCR images first if `docker/pttbbs/` changed) for offline `ios-sim` (`--skip-shots`) and Android offline + Docker test-site (`classic-web` & `nest`) smoke. Note: `native-verify.yml` does **not** run `android-release-compile` (`compileReleaseJavaWithJavac`), `ai-ui-triage`, `verify:ui` (if Chrome is missing), `iPhone Duo`, or iOS `--docker-bbs` (which requires a local macOS host with Docker/OrbStack/Colima).
   - Record every non-run check explicitly as `SKIPPED_UNAVAILABLE` (or `SKIPPED_FLAG` if explicitly waived by the user) in the final receipt, and pause for user sign-off if a required test-site check could not run anywhere.
   - Confirm no stray Docker container remains (`docker ps -a --filter name=minptt-pttbbs`).

---

## 3. Commit, Push `main`, Verify CI `bbs-e2e.yml`, Then Tag

1. Stage **explicit paths only** (never `git add -A`) — the 9 synced version files (plus `src/data/pttBoardCategorySeeds.ts` if updated in this commit) — and verify `git status --short` has no stray edits:
   ```bash
   git add package.json package-lock.json android/app/build.gradle \
     ios/App/App.xcodeproj/project.pbxproj src/components/Settings/SettingsPanel.tsx \
     src/lib/update/config.ts src/lib/analytics/config.ts vite.config.ts scripts/build-site.mjs
   git status --short && git diff --cached --check
   git commit -m "chore(release): bump version to X.Y.Z"
   ```
2. **Push `main` first** (do **not** push the `vX.Y.Z` tag yet):
   ```bash
   git push origin main
   ```
3. **Confirm a passing, pinned, full-matrix CI `BBS E2E` run on the exact `main` `HEAD` SHA** (`.github/workflows/bbs-e2e.yml` does not trigger on `v*` tag pushes and is path-filtered on `main`; `.github/workflows/mobile.yml`'s `require-bbs-e2e` job enforces this gate before signing Android, publishing the GitHub Release, or uploading to App Store / Play Store):
   ```bash
   HEAD_SHA="$(git rev-parse HEAD)"
   gh run list --workflow bbs-e2e.yml --commit "${HEAD_SHA}" --json databaseId,event,status,conclusion,url --limit 10
   ```
   Verify there is a `completed` / `success` run with `event` in `push` or `workflow_dispatch` (NOT `schedule` or `pull_request`) whose jobs (`gh run view <id>`) all passed inside that **same** run: the 4 split suites (`auth-posts`, `guards-anon`, `interactions`, `fullstack`) for both `classic` and `nest` (rejecting custom-ref `(/ all)` runs) **and** `Real pttweb + boardd E2E (classic)`. Otherwise dispatch it explicitly:
   ```bash
   gh workflow run bbs-e2e.yml --ref main -f profile=all
   ```
   Wait until `bbs-e2e.yml` completes `success` for `${HEAD_SHA}` (and confirm `mobile.yml` on `main` is healthy).
4. **Create and push the annotated tag**:
   ```bash
   git tag -a vX.Y.Z -m "MinPtt vX.Y.Z"
   git push origin vX.Y.Z
   ```

---

## 4. Monitor CI & Verify Release Assets

1. Pushing `vX.Y.Z` triggers `.github/workflows/mobile.yml` (`verify`, `require-bbs-e2e`, `android`, `ios`, `release`, and — on non-prerelease `v*` tags when `AUTO_STORE_RELEASE=true` — `ios-appstore` uploading the signed IPA to App Store Connect and `playstore-draft` staging the signed AAB as a Google Play Production Draft + Internal release). Monitor all triggered runs with `gh run list` / `gh run watch` (never shell `sleep`) until every job concludes `success`.
2. Confirm the signed APK, signed Play Store AAB, and unsigned ARM64 IPA are attached and `vX.Y.Z` is marked `Latest` for stable releases (prerelease tags `vX.Y.Z-*` are intentionally `isPrerelease: true` and `make_latest: false`; note `isLatest` is not a valid `gh release view --json` field):
   ```bash
   gh release view vX.Y.Z --json name,tagName,isDraft,isPrerelease,url,assets
   gh release list --limit 3
   ```

---

## 5. Update Release Notes, Confirm Pages Sync & Emit Receipt

1. `softprops/action-gh-release` initializes the release with auto-generated commit notes. Replace them with concise, user-facing Traditional Chinese notes (grouped under clear headings like `### 新增與最佳化` / `### 修正`, zero competitor names, no internal jargon):
   ```bash
   gh release edit vX.Y.Z --title "MinPtt vX.Y.Z" --notes-file - <<'EOF'
   ...
   EOF
   ```
2. Sync `https://cmwang.dev/minptt/` and `latest-release.json` via `pages.yml`. Because `softprops/action-gh-release` runs with `GITHUB_TOKEN` (suppressing `release: published`), `pages.yml`'s `workflow_run` trigger is scoped to `branches: [main]` (ignoring tag pushes), and `pages.yml` never fires on `release: edited`, **dispatch `gh workflow run pages.yml` whenever no `Deploy Site` run started after `gh release edit`**, watch it to `success`, and verify `https://cmwang.dev/minptt/latest-release.json` reflects `vX.Y.Z` and the updated Traditional Chinese copy *(for stable releases; prereleases do not supersede an existing stable entry)*. If `docs/wiki/*.md` changed since `${PREV_TAG}`, run `npm run wiki:push` now.
3. **Final Honest Release Receipt**: report:
   - Tag, commit SHA, included commits (`${PREV_TAG}..vX.Y.Z`), iOS marketing/build version, Android `versionCode`, and GitHub Release + Actions run links.
   - **Review Loop receipt** (`R1..Rn -> 0 P0 · 0 P1 · 0 actionable P2`, scope, reviewers, any rejected false positives or intentional test-contract changes).
   - **Verification Gate & Test-Site E2E receipt** separating **`PASS`**, **`SKIPPED_UNAVAILABLE` / `SKIPPED_FLAG`**, and **`HUMAN_ONLY`** (TestFlight / Google Play Internal upgrade smoke, manual store console submission, and formal PTT manual write check when unlocked per `docs/manual-qa.md`).
