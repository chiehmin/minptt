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

# Or force a local rebuild from source (e.g. after editing docker/pttbbs/* or bumping PTTBBS_REF)
npm run bbs:docker:build

# Wait until healthy (usually a few seconds after the first build)
docker inspect --format '{{.State.Health.Status}}' minptt-pttbbs

# Run the full read/write E2E suite (spins up an ephemeral loopback ws <-> tcp bridge)
npm run test:bbs:docker

# Stop and remove the ephemeral container (resets all seeded state)
npm run bbs:docker:down
```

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
| Board | `TestFast` | `TestIP` + `BRD_NO_FAST_COMMENT` (`fastcomment_pause = 2`s) |
| Board | `TestNoBoo` | `BRD_NO_DOWNVOTE` (verifies boo-to-fallback choice) |
| Board | `TestFavA`, `TestFavB` | Favorite add / reorder / remove persistence |

*(Seeded passwords are 7 ASCII chars so `genpasswd()` produces a 13-char hash fitting inside `BOF_SITE_FHASH_SIZE = 16` when passed to `person.ctl create-user`.)*

## Testing Upstream `ptt/pttbbs` Commits or Profiles

```bash
# Override pinned commit SHA or build with CONFIG_NEST=1 (profile=nest)
PTTBBS_REF=main PTTBBS_PROFILE=classic docker compose -f docker/pttbbs/docker-compose.yml up -d --build --force-recreate
```

In GitHub Actions, run `.github/workflows/bbs-e2e.yml` via **Run workflow** with a custom `pttbbs_ref` (or let it trigger automatically on `v*` release tags and `src/bbs/**` changes).

## Upstream Patches

- `patches/fs-mail-utf8-export.patch`: fixes a classic (`CONFIG_MAILBOX` off, `MB_IS_UTF8=0`) upstream `ptt/pttbbs` bug at `aba147c577b7` (introduced in `5c2eacfc1b`), where `site/adapter/fs/mail.c:fs_create_private_message()` passed UTF-8 `bbs_owner`/`bbs_title` directly into `home_mail_end()` without calling `bof_text_export(..., 0)`, causing CJK mail subjects to be stored as UTF-8 bytes in Big5 `.DIR`. `Dockerfile` skips this patch automatically if upstream has already updated `site/adapter/fs/mail.c`.

## Security Invariants

- The container binds strictly to `127.0.0.1:3023` (never `0.0.0.0`).
- `src/bbs/docker.integration.test.ts` refuses any non-loopback `PTT_DOCKER_BBS_HOST` and injects an ephemeral `ws://127.0.0.1:<port>` shim inside Vitest only.
- Native `ios/` / `android/` `wss://ws.ptt.cc` allowlists, `server/wsRelay.ts`, `src/bbs/liveGuard.ts`, and `src/bbs/live.integration.test.ts` remain completely untouched and strictly locked down.
