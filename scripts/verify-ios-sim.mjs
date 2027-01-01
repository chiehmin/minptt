#!/usr/bin/env node
// Automated, 100% offline iOS Simulator native verification for MinPtt.
//
// Compiles the real Xcode iOS app (`App.app`, Debug, iphonesimulator) with the
// build-time-gated `VITE_NATIVE_SMOKE=1` demo bundle, boots an iOS Simulator
// (default: iPhone 18 Pro; supports iPhone Duo / iPad Pro), installs & launches
// the app, streams native console logs for the structured `PttNative` + WKWebView
// smoke report, captures PNG screenshots, and restores `dist/` on exit.
//
// Zero external PTT requests, zero BBS logins.
//
// Usage:
//   npm run verify:ios                                   # 100% offline, iPhone 18 Pro
//   npm run verify:ios:live                              # real www.ptt.cc HTTPS + saveImage (0 BBS logins)
//   npm run verify:ios:live-bbs -- --scope=readonly      # 1 guarded native BBS login (shared liveGuard)
//   node scripts/verify-ios-sim.mjs --device "iPhone Duo"
//   node scripts/verify-ios-sim.mjs --all-devices        # offline/live-http only (forbidden with --live-bbs)
//   node scripts/verify-ios-sim.mjs --live-bbs --dry-run # 0 network calls; check cooldown/lock/creds
//   node scripts/verify-ios-sim.mjs --skip-build --keep-booted

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  extractSmokeMarker,
  prepareNativeSmokeBundle,
  printNativeSmokeChecks,
  REPO_ROOT,
  restoreNativeSmokeBundle,
  slugifyDeviceName,
  summarizeNativeSmokeReport,
} from './lib/native-smoke-bundle.mjs';
import { prepareGuardedLiveBbsSession } from './lib/native-live-guard.mjs';
import { startMockPttbbsTcp } from './lib/mock-pttbbs-tcp.mjs';
import { assertLoopbackHost, startPttTestSite, waitForHttpReady, waitForTcpReady } from './lib/ptt-test-site.mjs';

const BUNDLE_ID = 'dev.cmwang.minptt';
const DERIVED_DATA = process.env.MINPTT_IOS_DERIVED_DATA || '/tmp/minptt-ios-verify-build';
const DEFAULT_DEVICES = ['iPhone 18 Pro', 'iPhone 17 Pro', 'iPhone 17'];
const ALL_DEVICES = ['iPhone 18 Pro', 'iPhone Duo', 'iPad Pro 13-inch (M5)'];
const RESULT_MARKER = 'MINPTT_NATIVE_SMOKE_RESULT:';
const SHOT_MARKER = 'MINPTT_NATIVE_SMOKE_SHOT:';

function parseArgs(argv) {
  const opts = {
    skipBuild: false,
    skipTypecheck: process.env.MINPTT_SKIP_TSC === '1',
    skipShots: false,
    keepBooted: false,
    warnOnIpBlock: false,
    allDevices: false,
    liveHttp: false,
    liveBbs: false,
    dockerBbs: false,
    mockBbs: false,
    withWeb: false,
    webPort: Number(process.env.PTT_DOCKER_WEB_PORT || '3080'),
    profile: (process.env.PTT_DOCKER_BBS_PROFILE || 'classic').trim().toLowerCase(),
    tcpHost: (process.env.PTT_DOCKER_BBS_HOST || '127.0.0.1').trim(),
    tcpPort: Number(process.env.PTT_DOCKER_BBS_PORT || '3023'),
    dryRun: false,
    scope: 'readonly',
    devices: [],
    outDir: join(REPO_ROOT, 'artifacts/verify-ios'),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--skip-build') opts.skipBuild = true;
    else if (a === '--skip-typecheck') opts.skipTypecheck = true;
    else if (a === '--skip-shots') opts.skipShots = true;
    else if (a === '--keep-booted') opts.keepBooted = true;
    else if (a === '--warn-on-ip-block') opts.warnOnIpBlock = true;
    else if (a === '--all-devices') opts.allDevices = true;
    else if (a === '--live-http') opts.liveHttp = true;
    else if (a === '--live-bbs') opts.liveBbs = true;
    else if (a === '--docker-bbs') opts.dockerBbs = true;
    else if (a === '--mock-bbs') opts.mockBbs = true;
    else if (a === '--with-web') opts.withWeb = true;
    else if (a.startsWith('--web-port=')) { opts.withWeb = true; opts.webPort = Number(a.slice('--web-port='.length).trim()); }
    else if (a === '--web-port' && i + 1 < argv.length) { opts.withWeb = true; opts.webPort = Number(argv[++i]); }
    else if (a.startsWith('--profile=')) opts.profile = a.slice('--profile='.length).trim().toLowerCase();
    else if (a === '--profile' && i + 1 < argv.length) opts.profile = argv[++i].trim().toLowerCase();
    else if (a.startsWith('--tcp-port=')) opts.tcpPort = Number(a.slice('--tcp-port='.length).trim());
    else if (a === '--tcp-port' && i + 1 < argv.length) opts.tcpPort = Number(argv[++i]);
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a.startsWith('--scope=')) opts.scope = a.slice('--scope='.length);
    else if (a === '--scope' && i + 1 < argv.length) opts.scope = argv[++i];
    else if (a === '--device' && i + 1 < argv.length) opts.devices.push(argv[++i]);
    else if (a === '--out-dir' && i + 1 < argv.length) opts.outDir = resolve(argv[++i]);
  }
  return opts;
}

function getXcodeEnv() {
  const devDir =
    process.env.DEVELOPER_DIR && existsSync(process.env.DEVELOPER_DIR)
      ? process.env.DEVELOPER_DIR
      : existsSync('/Applications/Xcode.app/Contents/Developer')
        ? '/Applications/Xcode.app/Contents/Developer'
        : undefined;
  return { ...process.env, ...(devDir ? { DEVELOPER_DIR: devDir } : {}) };
}

function runCmd(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd ?? REPO_ROOT,
    env: opts.env ?? getXcodeEnv(),
    encoding: 'utf8',
    stdio: opts.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}),
  });
  if (res.status !== 0 && !opts.allowFail) {
    const detail = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`Command failed (${cmd} ${args.join(' ')}):\n${detail}`);
  }
  return res;
}

function listAvailableIosDevices(xcodeEnv) {
  const runtimesJson = JSON.parse(
    execFileSync('xcrun', ['simctl', 'list', 'runtimes', '-j'], { env: xcodeEnv, encoding: 'utf8' }),
  );
  const runtimes = (runtimesJson.runtimes || [])
    .filter((r) => r.isAvailable && /iOS/i.test(r.name || r.identifier))
    .sort((a, b) =>
      String(b.version || '').localeCompare(String(a.version || ''), undefined, { numeric: true }),
    );
  if (runtimes.length === 0) {
    throw new Error('No available iOS Simulator runtime. Run `xcodebuild -downloadPlatform iOS`.');
  }
  const devicesJson = JSON.parse(
    execFileSync('xcrun', ['simctl', 'list', 'devices', 'available', '-j'], {
      env: xcodeEnv,
      encoding: 'utf8',
    }),
  );
  return { runtimes, devicesByRuntime: devicesJson.devices || {} };
}

function resolveSimulator(preferredNames, inventory) {
  for (const rt of inventory.runtimes) {
    const list = inventory.devicesByRuntime[rt.identifier] || [];
    for (const name of preferredNames) {
      const hit = list.find((d) => d.name === name && d.isAvailable);
      if (hit) {
        return { udid: hit.udid, name: hit.name, runtime: rt.name, state: hit.state };
      }
    }
  }
  return null;
}

function resolveFirstAvailableByPrefix(inventory, prefixRe) {
  for (const rt of inventory.runtimes) {
    const list = inventory.devicesByRuntime[rt.identifier] || [];
    const hit = list.find((d) => d.isAvailable && prefixRe.test(d.name || ''));
    if (hit) {
      return { udid: hit.udid, name: hit.name, runtime: rt.name, state: hit.state };
    }
  }
  return null;
}

function resolveFirstAvailableIphone(inventory) {
  return resolveFirstAvailableByPrefix(inventory, /^iPhone\b/i);
}

function captureScreenshot(udid, outPath, xcodeEnv) {
  const candidates = [[], ['--display=internal'], ['--display=primary'], ['--display=1']];
  for (const extra of candidates) {
    const res = runCmd('xcrun', ['simctl', 'io', udid, 'screenshot', ...extra, '--type=png', outPath], {
      env: xcodeEnv,
      allowFail: true,
    });
    if (res.status === 0 && existsSync(outPath)) return true;
  }
  // Multi-display simulators (e.g. iPhone Duo): inspect enumerate output for the first port/screen UUID.
  const enumRes = runCmd('xcrun', ['simctl', 'io', udid, 'enumerate'], {
    env: xcodeEnv,
    allowFail: true,
  });
  const uuidMatch = (enumRes.stdout || '').match(
    /[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}/i,
  );
  if (uuidMatch) {
    const res = runCmd(
      'xcrun',
      ['simctl', 'io', udid, 'screenshot', `--display=${uuidMatch[0]}`, '--type=png', outPath],
      { env: xcodeEnv, allowFail: true },
    );
    if (res.status === 0 && existsSync(outPath)) return true;
  }
  return false;
}

function stripAnsi(s) {
  return s.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');
}

function runSmokeOnDevice(sim, appPath, outDir, xcodeEnv, { keepBooted, skipShots, warnOnIpBlock, grantPhotos, debugLoopbackPort, timeoutMs, redact, recordIfBlocked }) {
  const deviceOutDir = join(outDir, slugifyDeviceName(sim.name));
  mkdirSync(deviceOutDir, { recursive: true });
  const wasBooted = sim.state === 'Booted';
  const isCi = Boolean(process.env.CI);
  const bootStart = Date.now();

  console.log(`\n[verify:ios] Booting ${sim.name} (${sim.runtime}, ${sim.udid})...`);
  if (!wasBooted) {
    const t0 = Date.now();
    runCmd('xcrun', ['simctl', 'boot', sim.udid], { env: xcodeEnv, allowFail: true });
    console.log(`[verify:ios]   simctl boot issued in ${Date.now() - t0}ms`);
  }
  const tStatus = Date.now();
  runCmd('xcrun', ['simctl', 'bootstatus', sim.udid, '-b'], { env: xcodeEnv });
  console.log(
    `[verify:ios]   simctl bootstatus ready in ${Date.now() - tStatus}ms (since phase start ${Date.now() - bootStart}ms)`,
  );
  // On fresh cold-booted CI simulators (iOS 27.x), `simctl ui appearance` + `terminate` +
  // `uninstall` stall 105-135s waiting on SpringBoard/Installd before the app is even installed.
  // MinPtt sets its own theme/status-bar without reading prefers-color-scheme, and ephemeral CI
  // simulators have no prior install unless reused (`wasBooted`, e.g. the --live-http pass).
  if (!isCi) {
    const tUi = Date.now();
    runCmd('xcrun', ['simctl', 'ui', sim.udid, 'appearance', 'dark'], {
      env: xcodeEnv,
      allowFail: true,
      timeoutMs: 8_000,
    });
    console.log(`[verify:ios]   simctl ui appearance dark in ${Date.now() - tUi}ms`);
  }
  if (wasBooted || !isCi) {
    const tTerm = Date.now();
    runCmd('xcrun', ['simctl', 'terminate', sim.udid, BUNDLE_ID], {
      env: xcodeEnv,
      allowFail: true,
      timeoutMs: 15_000,
    });
    runCmd('xcrun', ['simctl', 'uninstall', sim.udid, BUNDLE_ID], {
      env: xcodeEnv,
      allowFail: true,
      timeoutMs: 15_000,
    });
    console.log(`[verify:ios]   simctl terminate+uninstall done in ${Date.now() - tTerm}ms`);
  } else {
    console.log('[verify:ios]   skipping ui appearance & terminate/uninstall on fresh CI simulator');
  }
  const tInstall = Date.now();
  runCmd('xcrun', ['simctl', 'install', sim.udid, appPath], { env: xcodeEnv });
  console.log(`[verify:ios]   simctl install done in ${Date.now() - tInstall}ms`);
  if (grantPhotos) {
    const tPriv = Date.now();
    const privRes = runCmd('xcrun', ['simctl', 'privacy', sim.udid, 'grant', 'photos-add', BUNDLE_ID], {
      env: xcodeEnv,
      allowFail: true,
      timeoutMs: 15_000,
    });
    const privErr = (privRes.stderr || '').trim().replace(/\s+/g, ' ');
    console.log(
      `[verify:ios]   simctl privacy grant photos-add status=${privRes.status ?? 'timeout'} in ${Date.now() - tPriv}ms${privErr ? ` (${privErr})` : ''}`,
    );
  }

  return new Promise((resolvePromise, rejectPromise) => {
    const takenShots = new Set();
    let buffer = '';
    let result = null;
    let settled = false;
    const logLines = [];

    const finish = (err, report) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        logStream.kill('SIGTERM');
      } catch {
        // ignore
      }
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      runCmd('xcrun', ['simctl', 'terminate', sim.udid, BUNDLE_ID], {
        env: xcodeEnv,
        allowFail: true,
        timeoutMs: 10_000,
      });
      if (!wasBooted && !keepBooted) {
        runCmd('xcrun', ['simctl', 'shutdown', sim.udid], { env: xcodeEnv, allowFail: true });
      }
      const safeLogs = logLines.map((l) => (redact ? redact(l) : l));
      const logsText = safeLogs.join('\n');
      writeFileSync(join(deviceOutDir, 'console.log'), `${logsText}\n`, 'utf8');
      if (err) {
        if (recordIfBlocked) {
          recordIfBlocked(logsText);
        }
        rejectPromise(err);
      } else {
        resolvePromise({ report, deviceOutDir, shots: Array.from(takenShots), logsText });
      }
    };

    let firstOutputLogged = false;
    const launchStart = Date.now();
    const handleLine = (rawLine) => {
      const line = stripAnsi(rawLine);
      if (!line.trim()) return;
      if (!firstOutputLogged) {
        firstOutputLogged = true;
        console.log(`[verify:ios]   first app output in ${Date.now() - launchStart}ms`);
      }
      logLines.push(line);

      const shotName = extractSmokeMarker(line, SHOT_MARKER);
      if (shotName && /^[a-z0-9_-]+$/i.test(shotName) && !takenShots.has(shotName)) {
        takenShots.add(shotName);
        if (skipShots) {
          console.log(`[verify:ios]   shot skipped (--skip-shots): ${shotName}.png`);
        } else {
          if (!isCi && shotName.includes('light')) {
            runCmd('xcrun', ['simctl', 'ui', sim.udid, 'appearance', 'light'], {
              env: xcodeEnv,
              allowFail: true,
              timeoutMs: 8_000,
            });
          }
          const tShot = Date.now();
          const shotPath = join(deviceOutDir, `${shotName}.png`);
          const ok = captureScreenshot(sim.udid, shotPath, xcodeEnv);
          console.log(`[verify:ios]   shot: ${shotName}.png${ok ? '' : ' (FAILED)'} (${Date.now() - tShot}ms)`);
        }
      }

      const resultJson = extractSmokeMarker(line, RESULT_MARKER);
      if (resultJson && !result) {
        try {
          result = JSON.parse(resultJson);
          if (skipShots && summarizeNativeSmokeReport(result, { warnOnIpBlock }).hardFailed > 0) {
            captureScreenshot(sim.udid, join(deviceOutDir, 'failure.png'), xcodeEnv);
          }
          writeFileSync(join(deviceOutDir, 'report.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
          finish(null, result);
        } catch (parseErr) {
          finish(new Error(`Failed to parse smoke result JSON: ${parseErr.message}\nLine: ${line}`));
        }
      }
    };

    const onChunk = (chunk) => {
      buffer += chunk.toString('utf8');
      const parts = buffer.split('\n');
      buffer = parts.pop() ?? '';
      for (const part of parts) handleLine(part);
    };

    // Also attach unified log stream in case Capacitor logs via OSLog rather than PTY stdout.
    const logStream = spawn(
      'xcrun',
      [
        'simctl',
        'spawn',
        sim.udid,
        'log',
        'stream',
        '--style',
        'compact',
        '--level',
        'info',
        '--predicate',
        'process == "App" AND eventMessage CONTAINS "MINPTT_NATIVE_SMOKE_"',
      ],
      { env: xcodeEnv, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    let logBuf = '';
    logStream.stdout.on('data', (chunk) => {
      logBuf += chunk.toString('utf8');
      const parts = logBuf.split('\n');
      logBuf = parts.pop() ?? '';
      for (const part of parts) handleLine(part);
    });

    const launchEnv = debugLoopbackPort
      ? { ...xcodeEnv, SIMCTL_CHILD_MINPTT_DEBUG_LOOPBACK_PORT: String(debugLoopbackPort) }
      : xcodeEnv;
    const child = spawn(
      'xcrun',
      ['simctl', 'launch', '--console-pty', '--terminate-running-process', sim.udid, BUNDLE_ID],
      { env: launchEnv, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);
    child.on('exit', (code, signal) => {
      if (buffer) handleLine(buffer);
      if (!result && !settled) {
        captureScreenshot(sim.udid, join(deviceOutDir, 'failure.png'), xcodeEnv);
        finish(
          new Error(
            `iOS app exited before emitting smoke result (code=${code}, signal=${signal}). See ${join(deviceOutDir, 'console.log')}`,
          ),
        );
      }
    });

    const timer = setTimeout(() => {
      captureScreenshot(sim.udid, join(deviceOutDir, 'timeout.png'), xcodeEnv);
      finish(
        new Error(
          `Timed out after ${timeoutMs / 1000}s waiting for ${RESULT_MARKER}. See ${join(deviceOutDir, 'console.log')}`,
        ),
      );
    }, timeoutMs);
  });
}

async function main() {
  if (process.platform !== 'darwin') {
    throw new Error('iOS Simulator verification requires macOS with Xcode installed.');
  }
  const opts = parseArgs(process.argv.slice(2));
  const xcodeEnv = getXcodeEnv();
  const inventory = listAvailableIosDevices(xcodeEnv);

  const requestedNames = opts.allDevices
    ? ALL_DEVICES
    : opts.devices.length > 0
      ? opts.devices
      : null;

  const targets = [];
  if (requestedNames) {
    for (const name of requestedNames) {
      let sim = resolveSimulator([name], inventory);
      if (!sim && /^ipad$/i.test(name.trim())) {
        sim = resolveFirstAvailableByPrefix(inventory, /^iPad\b/i);
        if (sim) {
          console.log(`[verify:ios] Auto-selected iPad simulator "${sim.name}" (${sim.runtime}).`);
        }
      }
      if (!sim) {
        throw new Error(
          `Requested iOS Simulator "${name}" is not available. Run \`xcrun simctl list devices available\`.`,
        );
      }
      targets.push(sim);
    }
  } else {
    let sim = resolveSimulator(DEFAULT_DEVICES, inventory);
    if (!sim) {
      sim = resolveFirstAvailableIphone(inventory);
      if (sim) {
        console.log(
          `[verify:ios] Default simulators (${DEFAULT_DEVICES.join(', ')}) unavailable; auto-selected "${sim.name}" (${sim.runtime}).`,
        );
      }
    }
    if (!sim) {
      throw new Error(
        `No available iPhone simulators found (preferred: ${DEFAULT_DEVICES.join(', ')}). Pass --device "<name>".`,
      );
    }
    targets.push(sim);
  }

  const modeFlags = [opts.liveBbs, opts.liveHttp, opts.dockerBbs].filter(Boolean).length;
  if (modeFlags > 1) {
    throw new Error('Only one of --docker-bbs, --live-http, or --live-bbs may be passed at a time.');
  }
  if (opts.mockBbs && !opts.dockerBbs) {
    throw new Error('--mock-bbs requires --docker-bbs.');
  }
  if (opts.withWeb && !opts.dockerBbs) {
    throw new Error('--with-web / --web-port requires --docker-bbs.');
  }
  if (opts.withWeb && opts.mockBbs) {
    throw new Error('--with-web cannot be combined with --mock-bbs (requires real Docker pttbbs + pttweb).');
  }
  if (opts.withWeb && opts.profile !== 'classic') {
    throw new Error(`--with-web currently supports only --profile classic (got "${opts.profile}").`);
  }
  if (opts.withWeb && (!Number.isInteger(opts.webPort) || opts.webPort < 1 || opts.webPort > 65535)) {
    throw new Error(`Invalid --web-port "${opts.webPort}" (expected integer 1..65535).`);
  }
  const mode = opts.dockerBbs ? 'docker-bbs' : opts.liveBbs ? 'live-bbs' : opts.liveHttp ? 'live-http' : 'offline';
  // Only --live-http (never offline, --docker-bbs, or --live-bbs) may downgrade verified IP/upstream blocks to warnings.
  const warnOnIpBlock = opts.warnOnIpBlock && mode === 'live-http';
  if ((mode === 'live-bbs' || mode === 'docker-bbs') && opts.skipBuild) {
    throw new Error(`--skip-build cannot be combined with --${mode} (needs fresh ephemeral loopback URL).`);
  }
  let liveBbsGuard = null;
  let mockTcp = null;
  let testSite = null;
  if (mode === 'live-bbs') {
    liveBbsGuard = await prepareGuardedLiveBbsSession({
      scope: opts.scope,
      dryRun: opts.dryRun,
      deviceCount: targets.length,
    });
    if (liveBbsGuard.dryRun) {
      if (!liveBbsGuard.allowed || !liveBbsGuard.credsPresent) {
        if (liveBbsGuard.reason) console.error(liveBbsGuard.reason);
        process.exit(1);
      }
      console.log('[verify:ios] Dry-run OK (0 network calls).');
      return;
    }
  }

  let bundleHandle = null;
  const swiftpmDir = join(REPO_ROOT, 'ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm');
  const hadSwiftpmBefore = existsSync(swiftpmDir);
  try {
    if (mode === 'docker-bbs') {
      if (opts.profile !== 'classic' && opts.profile !== 'nest') {
        throw new Error(`Invalid --profile "${opts.profile}" (expected "classic" or "nest").`);
      }
      let targetTcpHost = opts.tcpHost;
      let targetTcpPort = opts.tcpPort;
      if (opts.mockBbs) {
        mockTcp = await startMockPttbbsTcp();
        targetTcpHost = '127.0.0.1';
        targetTcpPort = mockTcp.port;
        console.log(`[verify:ios] Started local deterministic mock TCP BBS on 127.0.0.1:${targetTcpPort} (NOT real pttbbs).`);
      } else {
        assertLoopbackHost(targetTcpHost);
        if (!Number.isInteger(targetTcpPort) || targetTcpPort < 1 || targetTcpPort > 65535) {
          throw new Error(`Invalid --tcp-port "${opts.tcpPort}" (expected integer 1..65535).`);
        }
        try {
          await waitForTcpReady(targetTcpHost, targetTcpPort, 5_000);
        } catch (err) {
          const hint = opts.withWeb
            ? `Start Docker pttbbs + pttweb first (\`npm run bbs:docker:up:web\` or \`npm run bbs:docker:build:web\`), or forward a remote port to 127.0.0.1:${targetTcpPort}.`
            : `Start Docker pttbbs first (\`npm run bbs:docker:up\`), forward a remote port to 127.0.0.1:${targetTcpPort}, or pass \`--mock-bbs\` to test the native bridge without Docker.`;
          throw new Error(`${err.message}\n${hint}`);
        }
        console.log(`[verify:ios] Verified loopback pttbbs TCP at ${targetTcpHost}:${targetTcpPort} (profile=${opts.profile}).`);
      }
      let upstreamHttpUrl = '';
      if (opts.withWeb) {
        const hostForUrl = targetTcpHost.includes(':') ? `[${targetTcpHost.replace(/^\[|\]$/g, '')}]` : targetTcpHost;
        upstreamHttpUrl = `http://${hostForUrl}:${opts.webPort}`;
        await waitForHttpReady(`${upstreamHttpUrl}/bbs/hotboards.html`, 10_000);
        console.log(`[verify:ios] Verified loopback pttweb HTTP at ${upstreamHttpUrl}.`);
      }
      testSite = await startPttTestSite({
        tcpHost: targetTcpHost,
        tcpPort: targetTcpPort,
        upstreamHttpUrl,
        profile: opts.profile,
        isMock: opts.mockBbs,
      });
      console.log(`[verify:ios] Started local PTT test-site bridge at ${testSite.origin} (0 formal PTT hits).`);
    }

    // Always finish web bundling + xcodebuild BEFORE booting the simulator: on 3-vCPU CI
    // macOS VMs, overlapping simulator cold-boot with vite/xcodebuild thrashes CPU/RAM/I/O
    // (empirically slowing vite build 5s -> 209s and xcodebuild 69s -> 306s).
    if (!opts.skipBuild) {
      if (process.env.CI) {
        const rtSummary = inventory.runtimes.map((r) => r.name || r.identifier).join(', ');
        console.log(`[verify:ios] Available iOS runtimes: ${rtSummary}`);
      }
      console.log(`[verify:ios] Building ${mode} native smoke bundle & syncing iOS...`);
      bundleHandle = prepareNativeSmokeBundle('ios', {
        mode,
        scope: opts.scope,
        credsUrl: liveBbsGuard?.credsUrl || '',
        controlUrl: testSite?.controlBaseUrl || '',
        controlToken: testSite?.token || '',
        testSitePort: testSite?.port || 0,
        skipShots: opts.skipShots,
        skipTypecheck: opts.skipTypecheck,
      });

      const spmDir =
        process.env.MINPTT_IOS_SPM_DIR || join(REPO_ROOT, 'ios/build/SourcePackages');
      const spmArgs = existsSync(spmDir) ? ['-clonedSourcePackagesDirPath', spmDir] : [];
      if (spmArgs.length > 0) {
        console.log(`[verify:ios] Reusing SwiftPM packages dir: ${spmDir}`);
      }

      console.log('[verify:ios] Compiling MinPtt for iOS Simulator (Debug, iphonesimulator)...');
      runCmd(
        'xcodebuild',
        [
          '-project',
          'ios/App/App.xcodeproj',
          '-scheme',
          'App',
          '-configuration',
          'Debug',
          '-sdk',
          'iphonesimulator',
          '-destination',
          `id=${targets[0].udid}`,
          '-derivedDataPath',
          DERIVED_DATA,
          ...spmArgs,
          'CODE_SIGN_IDENTITY=-',
          'CODE_SIGNING_REQUIRED=NO',
          'build',
        ],
        { env: xcodeEnv, inherit: true },
      );
    }

    const appPath = join(DERIVED_DATA, 'Build/Products/Debug-iphonesimulator/App.app');
    if (!existsSync(appPath)) {
      throw new Error(`Compiled App.app not found at ${appPath} (re-run without --skip-build).`);
    }

    const timeoutMs =
      mode === 'live-bbs' || mode === 'docker-bbs'
        ? 240_000
        : mode === 'live-http'
          ? 180_000
          : process.env.CI
            ? 180_000
            : 120_000;
    let totalFailed = 0;
    for (const sim of targets) {
      if (testSite) testSite.resetState();
      const { report, deviceOutDir, logsText } = await runSmokeOnDevice(
        sim,
        appPath,
        opts.outDir,
        xcodeEnv,
        {
          keepBooted: opts.keepBooted,
          skipShots: opts.skipShots,
          warnOnIpBlock,
          grantPhotos: mode === 'live-http' || mode === 'live-bbs',
          debugLoopbackPort: testSite?.port || 0,
          timeoutMs,
          redact: liveBbsGuard?.redact,
          recordIfBlocked: liveBbsGuard?.recordIfBlocked,
        },
      );
      if (liveBbsGuard) {
        const blocked =
          liveBbsGuard.recordIfBlocked(report.bbsBlockedError) ||
          liveBbsGuard.recordIfBlocked(logsText);
        if (blocked) {
          console.error(`[verify:ios] PTT BLOCK DETECTED (${blocked.kind}): ${blocked.message}`);
          totalFailed += 1;
        }
      }
      const summary = summarizeNativeSmokeReport(report, { warnOnIpBlock });
      const warnSuffix = summary.warned > 0 ? `, ${summary.warned} warned (IP/upstream block)` : '';
      console.log(
        `[verify:ios] ${sim.name} [${mode}${mode === 'live-bbs' ? `/${opts.scope}` : ''}]: ${summary.passed}/${summary.total} passed${warnSuffix} (${report.viewport.width}×${report.viewport.height}@${report.viewport.dpr}x, rootFont=${report.rootFontSizePx}px)`,
      );
      printNativeSmokeChecks('verify:ios', report.checks, { warnOnIpBlock });
      if (summary.hardFailed > 0) {
        totalFailed += summary.hardFailed;
        console.error(`[verify:ios] ${sim.name} had ${summary.hardFailed} failure(s). Artifacts: ${deviceOutDir}`);
      }
    }

    if (totalFailed > 0) {
      process.exitCode = 1;
    } else {
      console.log(`\n[verify:ios] ALL PASSED. Artifacts: ${opts.outDir}`);
    }
  } finally {
    if (testSite) await testSite.close().catch(() => {});
    if (mockTcp) await mockTcp.close().catch(() => {});
    liveBbsGuard?.cleanup();
    restoreNativeSmokeBundle(bundleHandle);
    if (!opts.skipBuild && !hadSwiftpmBefore && existsSync(swiftpmDir)) {
      rmSync(swiftpmDir, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error(`[verify:ios] ERROR: ${err.message}`);
  process.exit(1);
});
