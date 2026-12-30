// Shared anti-DDoS live-test guard & single-use loopback credential handoff for
// `scripts/verify-ios-sim.mjs --live-bbs` and `scripts/verify-android-emu.mjs --live-bbs`.
//
// Reuses `src/bbs/liveGuard.ts` IN-PROCESS (via `tsx/esm/api`) so Node `test:live`,
// iOS `--live-bbs`, and Android `--live-bbs` share the exact same:
//   - atomic cross-process lockfile (`os.tmpdir()/minptt-ptt-live.lock`, host PID)
//   - cooldown/lockout state (`os.tmpdir()/minptt-ptt-live-cooldown.json`)
//   - 24h cooldown, rolling 1/h & 1/24h budget, readonly-only, strictly 1 WS, no force bypass
//
// Credentials are NEVER embedded into `dist/`, `App.app`, `APK`, logs, or reports:
// they are served strictly ONCE over `127.0.0.1:<ephemeralPort>` with a random
// 32-byte single-use token, then wiped from memory and the server closes immediately.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { REPO_ROOT } from './native-smoke-bundle.mjs';

export function loadLivePttCredentials() {
  const envUser = process.env.PTT_USERNAME?.trim();
  const envPass = process.env.PTT_PASSWORD?.trim();
  if (envUser && envPass) return { username: envUser, password: envPass };

  const envPath = join(REPO_ROOT, '.env');
  if (!existsSync(envPath)) return null;

  const lines = readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  const kv = {};
  for (const line of lines) {
    const eq = line.indexOf('=');
    if (eq > 0) {
      const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
      const val = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
      kv[key] = val;
    }
  }
  const kvUser = kv.PTT_USERNAME || kv.PTT_USER || kv.PTT_ID;
  const kvPass = kv.PTT_PASSWORD || kv.PTT_PASS;
  if (kvUser && kvPass) return { username: kvUser, password: kvPass };

  if (lines.length >= 2 && !lines[0].includes('=') && !lines[1].includes('=')) {
    return { username: lines[0], password: lines[1] };
  }
  return null;
}

export async function loadLiveGuardModule() {
  const { register } = await import('tsx/esm/api');
  register();
  return import('../../src/bbs/liveGuard.ts');
}

export async function prepareGuardedLiveBbsSession({ scope, dryRun, deviceCount }) {
  if (process.env.CI) {
    throw new Error('--live-bbs is strictly forbidden in CI environments.');
  }
  if (scope !== 'readonly') {
    throw new Error(
      `Automated live BBS write scope "${scope}" is permanently disabled (only --scope=readonly is allowed) ` +
        'because automated post/push/edit/delete/mail bursts trigger PTT DDoS/BOT lockouts. ' +
        'Verify write flows manually on-device at human speed instead.',
    );
  }
  if (deviceCount !== 1) {
    throw new Error(
      `--live-bbs must target strictly 1 device per invocation (got ${deviceCount}). Never combine --live-bbs with --all-devices.`,
    );
  }

  const guard = await loadLiveGuardModule();
  const lock = guard.acquireLiveRunLock();
  const releaseLock = () => {
    try {
      lock.release();
    } catch {
      // ignore
    }
  };
  const onSignal = () => releaseLock();
  process.once('exit', onSignal);

  if (process.env.PTT_LIVE_FORCE === '1') {
    console.warn(
      '[live-bbs-guard] Ignoring PTT_LIVE_FORCE=1 (normal cooldown bypass has been permanently removed).',
    );
  }
  const creds = loadLivePttCredentials();
  const check = guard.checkLiveCooldown({
    overrideLockout: process.env.PTT_LIVE_OVERRIDE_LOCKOUT,
  });

  console.log(
    `[live-bbs-guard] scope=${scope} credsPresent=${Boolean(creds)} allowed=${check.allowed} ` +
      `runs1h=${check.runsLastHour}/${guard.LIVE_MAX_RUNS_PER_HOUR} ` +
      `runs24h=${check.runsLastDay}/${guard.LIVE_MAX_RUNS_PER_DAY} ` +
      `remainingMs=${check.remainingMs} kind=${check.kind ?? 'none'}`,
  );

  if (dryRun) {
    releaseLock();
    return { dryRun: true, allowed: check.allowed, reason: check.reason, credsPresent: Boolean(creds) };
  }

  if (!creds) {
    releaseLock();
    throw new Error('Missing PTT credentials (set PTT_USERNAME/PTT_PASSWORD or add to .env).');
  }
  if (!check.allowed) {
    releaseLock();
    throw new Error(check.reason || 'Blocked by PTT anti-DDoS live guard.');
  }

  // Record BEFORE launching the app so even a crash mid-login counts against cooldown/budget.
  guard.recordLiveRunStart();

  let remainingCreds = { username: creds.username, password: creds.password };
  const token = randomBytes(32).toString('hex');
  let closed = false;

  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Cache-Control': 'no-store',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    if (req.method !== 'GET' || reqUrl.pathname !== '/creds' || reqUrl.searchParams.get('token') !== token) {
      res.writeHead(403, { ...cors, 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }
    if (!remainingCreds) {
      res.writeHead(410, { ...cors, 'Content-Type': 'text/plain' });
      res.end('Gone');
      return;
    }
    const payload = JSON.stringify(remainingCreds);
    remainingCreds = null;
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
    res.end(payload, () => {
      closeServer();
    });
  });

  const closeServer = () => {
    if (closed) return;
    closed = true;
    remainingCreds = null;
    clearTimeout(autoCloseTimer);
    try {
      server.close();
    } catch {
      // ignore
    }
  };
  const autoCloseTimer = setTimeout(closeServer, 240_000);

  await new Promise((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise);
    server.listen(0, '127.0.0.1', () => resolvePromise());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  if (!port) {
    closeServer();
    releaseLock();
    throw new Error('Failed to bind ephemeral loopback credential server.');
  }

  return {
    dryRun: false,
    port,
    credsUrl: `http://127.0.0.1:${port}/creds?token=${token}`,
    recordIfBlocked(errorOrText) {
      if (!errorOrText) return null;
      const cls = guard.classifyPttLiveBlockError(errorOrText);
      if (cls.isBlock && cls.kind) {
        guard.recordLiveRunBlocked(cls.message, {
          kind: cls.kind,
          blockMs: cls.recommendedBlockMs,
        });
        return cls;
      }
      return null;
    },
    redact(text) {
      let out = String(text || '');
      for (const secret of [creds.username, creds.password, token]) {
        if (secret && secret.length >= 2) {
          const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          out = out.replace(new RegExp(escaped, 'gi'), '[REDACTED]');
        }
      }
      return out;
    },
    cleanup() {
      closeServer();
      releaseLock();
    },
  };
}
