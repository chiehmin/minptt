# Self-Hosted Docker `pttbbs` E2E Test Server

An isolated, disposable [`ptt/pttbbs`](https://github.com/ptt/pttbbs) container used to run full read/write BBS end-to-end tests (`src/bbs/docker.integration.test.ts`) against real `mbbsd` and `svc` daemons with **zero** traffic to `wss://ws.ptt.cc/bbs`.

> This complements (does **not** replace) `src/bbs/session.test.ts`. Docker catches real `pttbbs` behavior and upstream protocol drift; multi-packet mock tests catch network packet-splitting races and private `[PTT DDoS/BOT 偵測系統]` banners.

## Prerequisites

- Docker with Compose v2 and Buildx (e.g. **OrbStack** or `brew install colima docker docker-compose docker-buildx` on macOS, or native Docker on Linux / GitHub Actions `ubuntu-latest`).
- Default `npm run test` stays **100% offline** and skips `docker.integration.test.ts` unless `PTT_DOCKER_BBS_TEST=1` is set.

## Quick Start

```bash
# Start a fresh disposable classic PTT1 server on 127.0.0.1:3023
# (pulls prebuilt multi-arch amd64/arm64 image from GHCR in seconds once published)
npm run bbs:docker:up

# Or start the CONFIG_NEST + CONFIG_RATING + CONFIG_COMMENT_EDIT + CONFIG_MAILBOX profile
npm run bbs:docker:up:nest

# Or force a local rebuild from source (e.g. after editing docker/pttbbs/* or bumping PTTBBS_REF)
npm run bbs:docker:build       # or: npm run bbs:docker:build:nest

# Wait until healthy (usually a few seconds after the first build)
docker inspect --format '{{.State.Health.Status}}' minptt-pttbbs

# Run the full read/write E2E suite (spins up an ephemeral loopback ws <-> tcp bridge)
npm run test:bbs:docker        # classic profile
npm run test:bbs:docker:nest   # nest profile

# Stop and remove the ephemeral container (resets all seeded state)
npm run bbs:docker:down
```

## Full-Stack HTTP + BBS Mode (Official `boardd` + `ptt/pttweb`)

`Dockerfile.web` + `docker-compose.web.yml` extend the isolated container with `ptt/pttbbs`'s C++17 `daemon/boardd` gRPC service and the official Go [`ptt/pttweb`](https://github.com/ptt/pttweb) frontend on `127.0.0.1:3080` (keeping the BBS-only `classic-latest` / `nest-latest` images untouched):

```bash
npm run bbs:docker:build:web   # first local build from source (or bbs:docker:up:web once published to GHCR)
npm run test:bbs:docker:web    # Vitest end-to-end: mbbsd -> boardd -> pttweb (/hotboards, /cls/5, Over-18, /search, /b/{aid}, /poll delta, edit, delete)
npm run verify:ios:docker:web  # iOS Simulator against real mbbsd + boardd + pttweb
npm run verify:android:docker:web # Android Emulator against real mbbsd + boardd + pttweb
npm run bbs:docker:down
```

- **Templates (`pttweb-templates/`)**: `ptt/pttweb` omits its production `templates/` directory upstream (`.gitignore` excludes `templates/`; see `ptt/pttweb#9`), so `pttweb-templates/` provides the 11 required Go `html/template` files aligned with `scripts/fixtures/ui-golden/html/`. Article ANSI `<span>` rendering, Over-18 redirects/cookies, paging, `/search`, `/cls/`, `/b/{board}/{aidc}`, and `/poll` delta SHA-1 verification all execute official `pttweb` code.
- **Test-only patches (`web-patches/`)**:
  - `pttweb-test-nocache.patch`: bypasses memcached when `MemcachedAddress == "none"` (note memcached treats `Expiration: 0` as never-expire) and sets `brdCacheExpire = 0` so writes in `mbbsd` appear immediately without waiting 1–10 minutes.
  - `boardd-test-hotboards.patch`: when `MINPTT_HOTBOARDS_FALLBACK=1`, appends public boards not already in `SHM->hotboards` so `utmp.svc`'s 1.3s `utmp_update` (which requires `nuser > 1`) never empties `/bbs/hotboards.html` in a single-user E2E container.
- **Supplement seeding & upstream parity (`minptt_seed_web.c` + `entrypoint-web.sh`)**: adds `TestOver18` (`0x01000000`), compiles with `SAFE_ARTICLE_DELETE_NUSER=0` (official `pttbbs.conf` knob matching busy production boards so deleted posts leave real `(本文已被刪除)` tombstone rows in `.DIR`), seeds one Big5-encoded Over-18 article and one `TestClassic` welcome article, passes `"CaptchaRedisConfig": {}` (avoiding upstream `ptt/pttweb/config.go:85` nil deref when reCAPTCHA is disabled), and populates initial `SHM->hotboards`.

To reset all seeded posts/mail/favorites between runs:

```bash
npm run bbs:docker:down && npm run bbs:docker:up
```

## Seeded Accounts & Boards

| Kind | Name | Attributes / Purpose |
| :--- | :--- | :--- |
| User | `tester12char` / `ptt1234` | Approved regular user with max-length **12-char ID** (reproduces `bof_bbs_comment_width(12, 1) - 1 = 33`) |
| User | `testertwo` / `ptt5678` | Approved secondary user for cross-account push & mail tests |
| Board | `TestClassic` | Standard PTT1 board (post, `#AID`, title/body edit, reply, delete) |
| Board | `TestIP` | `BRD_COMMENT_SHOWIP \| BRD_ALIGNEDCMT` (33-col classic push boundary) |
| Board | `TestAlign` | `BRD_ALIGNEDCMT` (non-IP aligned board, 48-col classic push boundary) |
| Board | `TestIPRaw` | `BRD_COMMENT_SHOWIP` (IP-logging unaligned board, `45 - len(ID)` classic push boundary) |
| Board | `TestFast` | `TestIP` + `BRD_NO_FAST_COMMENT` (`fastcomment_pause = 2`s) |
| Board | `TestNoBoo` | `BRD_NO_DOWNVOTE` (verifies boo-to-fallback choice) |
| Board | `TestLock` | `post_limit_logins = 200` (verifies fast posting-restriction rejection, not timeout) |
| Board | `TestNoCmt` | `BRD_NO_COMMENTS` (verifies comment-disabled board rejection) |
| Board | `TestNoDel` | `BRD_NOSELFDELPOST` (verifies save-screen warning & self-delete rejection) |
| Board | `TestAnon` | `BRD_ANONYMOUS \| BRD_DEFAULTANONYMOUS` (default-anonymous posting & `AnonymousBoardRequiredError` abort) |
| Board | `TestAnonOpt` | `BRD_ANONYMOUS` (optional-anonymous board where blank Enter uses real ID) |
| Board | `TestFavA`, `TestFavB` | Favorite add / reorder / separator / remove persistence |
| Board | `TestNest` (`nest` only) | `BRD_SCORE` — single/multiline `vtextarea` comments, edit/delete own comment, `%` rating & `Q -> V` details |
| Board | `TestNestUp` (`nest` only) | `BRD_SCORE \| BRD_NO_DOWNVOTE` — upvote-only `%` rating |
| Board | `TestNestRO` (`nest` only) | `BRD_SCORE \| BRD_COMMENT_READONLY` — rejects editing own comments |

*(Seeded passwords are 7 ASCII chars so `genpasswd()` produces a 13-char hash fitting inside `BOF_SITE_FHASH_SIZE = 16` when passed to `person.ctl create-user`.)*

## Testing Upstream `ptt/pttbbs` Commits or Profiles

```bash
# Override pinned commit SHA or build with CONFIG_NEST=1 (profile=nest)
PTTBBS_REF=main PTTBBS_PROFILE=classic docker compose -f docker/pttbbs/docker-compose.yml up -d --build --force-recreate
```

In GitHub Actions, `.github/workflows/bbs-e2e.yml` runs a `classic` + `nest` matrix on `push` to `main` and `pull_request` when BBS, composer/mail/terminal UI, `shared/aid.ts`, `shared/bbsTailPushes.ts`, `shared/nestComments.ts`, `server/wsRelay.ts`, or `docker/pttbbs/**` paths change (not on `v*` tag pushes — confirm the latest `main` run passed before tagging), plus a weekly Sunday 04:17 Asia/Taipei drift check against upstream `ptt/pttbbs` `main` (without pushing ephemeral tags to GHCR). You can also trigger it manually via **Run workflow** with a custom `pttbbs_ref` or `profile` (`all` / `classic` / `nest`).

## Upstream Patches & Platform Notes

- `patches/fs-mail-utf8-export.patch` (upstream PR [ptt/pttbbs#174](https://github.com/ptt/pttbbs/pull/174)): fixes a classic (`CONFIG_MAILBOX` off, `MB_IS_UTF8=0`) upstream `ptt/pttbbs` bug at `aba147c577b7` (introduced in `5c2eacfc1b`), where `site/adapter/fs/mail.c:fs_create_private_message()` passed UTF-8 `bbs_owner`/`bbs_title` directly into `home_mail_end()` without calling `bof_text_export(..., 0)`, causing CJK mail subjects to be stored as UTF-8 bytes in Big5 `.DIR`. `Dockerfile` skips this patch automatically once upstream updates `site/adapter/fs/mail.c` (and the `nest` profile exercises `mailbox.svc` directly).
- **Linux `arm64` build flags**: AArch64 Linux ABI defines `wchar_t` and `char` as unsigned (unlike `x86_64`), so `Dockerfile` exports `EXT_CFLAGS="-fsigned-char -Wno-error=sign-compare"` on `aarch64` to avoid `-Werror,-Wsign-compare` in `common/sys/wcwidth.c` and signed-char Big5 assumptions.
- **`ptt/bbs-sshd` (`bbs-wsd`) intentionally deferred**: `bbs-wsd` is a separate Rust workspace requiring `logind` rather than `mbbsd -d`. The ephemeral loopback `ws` ↔ TCP bridge already exercises real WebSocket binary frames, Telnet IAC, and `mbbsd` 24×80 screens, while HTTP preface stripping is covered by offline `src/bbs/protocol.test.ts`.

## Security Invariants

- The container binds strictly to `127.0.0.1:3023` (never `0.0.0.0`).
- `src/bbs/docker.integration.test.ts` refuses any non-loopback `PTT_DOCKER_BBS_HOST` and injects an ephemeral `ws://127.0.0.1:<port>` shim inside Vitest only.
- Native `ios/` / `android/` `wss://ws.ptt.cc` allowlists, `server/wsRelay.ts`, `src/bbs/liveGuard.ts`, and `src/bbs/live.integration.test.ts` remain completely untouched and strictly locked down.
