---
name: release-minptt
description: >-
  End-to-end MinPtt release runbook: inspect changes since the previous tag, rebuild hot-board
  article category seeds when stale, check whether docs/wiki need updates, sync all 9 version
  files, run the offline verification gate, push main and an annotated tag, verify GitHub Actions
  + release assets, publish concise Traditional Chinese release notes, and confirm GitHub Pages /
  AltStore / Obtainium deploy. Use whenever cutting a new MinPtt release (vX.Y.Z).
---

# MinPtt Release Runbook

Follow these steps strictly in order when cutting release `vX.Y.Z`. Never mention competing PTT clients anywhere, and never run `npm run test:live` unless `src/bbs/` protocol code changed in this release (and at most once per session).

## 1. Review Scope & Docs

1. Confirm a clean working tree on `main` (`git status --short`) and inspect commits since the previous release:
   ```bash
   git describe --tags --abbrev=0 --match 'v*'
   git log --oneline <prev-tag>..HEAD
   ```
2. **Wiki, Docs & Store Screenshots Check**:
   - Update `docs/wiki/*.md` (publish via `npm run wiki:push`), `README.md`, or `site/index.html` **only** when substantive user-facing features, install steps, or architecture changed. Skip on pure bugfix/patch releases. Never hardcode `vX.Y.Z` stamps inside `docs/wiki/*.md` prose (link to GitHub Releases instead).
   - **Store Screenshot 4+ Compliance Gate (Apple Guideline 2.3.8 / 2.3.9 & Google Play)**: Whenever refreshing `docs/screenshots/appstore/iphone-6.9/*.png` (`npm run screenshots:ios`) or `docs/screenshots/playstore/` (`npm run screenshots` + `npm run playstore:assets`) for a store submission, **open and visually inspect every PNG** via `read_file` before committing or uploading to confirm: (a) zero 18+ boards or yellow `滿 18 歲並納入` banners, (b) zero military/violent/political/tragic headlines (no `Stock` breaking war news), (c) zero profanity/vulgarity/`(本文已被移除)` rows, and (d) opaque PNGs (`hasAlpha: no`) matching target store dimensions. See `.agents/skills/site-screenshots/SKILL.md` Section 3 for full rules.
3. **Hot-Board Article Category Seeds Gate (Mandatory before release)**:
   - Rebuild `src/data/pttBoardCategorySeeds.ts` from live public `www.ptt.cc` HTTPS index pages (0 BBS logins, 0 WebSockets) so both first-time visitors and infrequent visitors returning after `>= 14` days automatically pick up current board categories and drop retired/renamed ones:
     ```bash
     npm run categories:sync
     git diff src/data/pttBoardCategorySeeds.ts
     ```
   - Visually inspect `git diff src/data/pttBoardCategorySeeds.ts` for obvious one-off noise, profanity, or dynamic slash-encoded trade tags before committing (commit it either in its own `chore(data): refresh hot-board category seeds` commit or alongside the release bump).
   - You may skip re-fetching **only** during a rapid same-day patch release when `BOARD_CATEGORY_SEEDS_UPDATED_AT` is already fresh (`npm run categories:sync -- --check-age 1` exits `0`), unless the user explicitly asks to rebuild. Never bypass a failed run by deleting existing entries.

## 2. Bump Version & Verify Offline Gate

```bash
node scripts/sync-version.mjs X.Y.Z
npm run version:check && npm run typecheck && npm run test && npm run build:mobile && npm run build && npm run perf -- --skip-build
```

Because Chrome CDP (`ui-verify`) and native Simulator/Emulator (`native-verify.yml`) checks run locally rather than automatically on GitHub Actions, also run the matching local offline suite before tagging whenever those layers changed since the previous tag:
- UI / CSS / parser / layout changed: `npm run verify:ui`
- `ios/`, `android/`, `src/native/`, or native hooks/CSS changed: `npm run verify:ios && npm run verify:android` (add `verify:ios:live` / `verify:android:live` — 0 BBS logins — when HTTPS/`saveImage`/`uploadImage` changed).
- BBS / composer / mail / full-stack paths changed: confirm `.github/workflows/bbs-e2e.yml` passed on the target `main` `HEAD` before pushing a `v*` tag (it does not auto-run on tag pushes; trigger `gh workflow run bbs-e2e.yml --ref main` if skipped).

All 9 tracked version files must match and every check must exit `0` before committing (if legitimate multi-release bundle growth pushes `bundle.*` over the 5% gate against a stale `scripts/perf/baseline.json`, refresh it first with `npm run perf:update` and remember Ubuntu CI `gzip` can sit ~1 KiB higher than macOS).

## 3. Commit, Tag & Push

```bash
git add -A
git commit -m "chore(release): bump version to X.Y.Z"
git tag -a vX.Y.Z -m "MinPtt vX.Y.Z"
git push origin main vX.Y.Z
```

## 4. Monitor CI & Verify Release Assets

1. Pushing `main` + `vX.Y.Z` triggers `.github/workflows/mobile.yml` (tag + `main`) and `.github/workflows/pages.yml` (`main` push, plus follow-up `workflow_run` after `Mobile App` completes). When `AUTO_STORE_RELEASE=true` is enabled, the stable `vX.Y.Z` tag run also automatically uploads the signed iOS App Store IPA to App Store Connect (`ios-appstore`) and stages the signed Play Store AAB as a Google Play Production Draft (`playstore-draft`, ready for manual review & submission in console). Watch every triggered run with `gh run list` / `gh run watch` (never shell `sleep`) until all conclude `success`.
2. Confirm the signed APK and unsigned ARM64 IPA are attached and `vX.Y.Z` is marked `Latest` (note: `isLatest` is not a valid `gh release view --json` field):
   ```bash
   gh release view vX.Y.Z --json name,tagName,isDraft,isPrerelease,url,assets
   gh release list --limit 3
   ```

## 5. Update Release Notes & Confirm Pages Sync

1. `softprops/action-gh-release` initializes the release with auto-generated commit notes. Replace them with concise, user-facing Traditional Chinese notes (grouped under clear headings like `### 新增與最佳化` / `### 修正`, zero competitor names, no internal jargon):
   ```bash
   gh release edit vX.Y.Z --title "MinPtt vX.Y.Z" --notes-file - <<'EOF'
   ...
   EOF
   ```
2. Wait for the `workflow_run` `Deploy Site` run triggered by the tag build to finish `success` so `https://cmwang.dev/minptt/`, `altstore-source.json`, and `obtainium-stable.json` update. Because `pages.yml` does **not** trigger on `release: edited`, run `gh workflow run pages.yml` and watch it to `success` if `Deploy Site` already started or finished before you edited the release notes.
