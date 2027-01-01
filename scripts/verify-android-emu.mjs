#!/usr/bin/env node
// Automated, 100% offline Android Emulator native verification for MinPtt.
//
// Compiles the real Android debug APK (`app-debug.apk`) with the build-time-gated
// `VITE_NATIVE_SMOKE=1` demo bundle, boots (or reuses) an Android Emulator AVD,
// installs & launches the app, streams `adb logcat` for the structured `PttNative`
// + WebView smoke report, captures PNG screenshots, tests hardware KEYCODE_BACK
// double-back-to-exit, and restores `dist/` on exit.
//
// Zero external PTT requests, zero BBS logins.
//
// Usage:
//   npm run verify:android                                   # 100% offline
//   npm run verify:android:live                              # real www.ptt.cc HTTPS + saveImage (0 BBS logins)
//   npm run verify:android:live-bbs -- --scope=readonly      # 1 guarded native BBS login (shared liveGuard)
//   node scripts/verify-android-emu.mjs --serial <adb-id>    # target a plugged-in real USB/Wi-Fi Android device
//   node scripts/verify-android-emu.mjs --avd MinPtt_API_35
//   node scripts/verify-android-emu.mjs --live-bbs --dry-run # 0 network calls; check cooldown/lock/creds
//   node scripts/verify-android-emu.mjs --skip-build --keep-booted

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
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

const APP_ID = 'dev.cmwang.minptt';
const RESULT_MARKER = 'MINPTT_NATIVE_SMOKE_RESULT:';
const SHOT_MARKER = 'MINPTT_NATIVE_SMOKE_SHOT:';
const ACTION_MARKER = 'MINPTT_NATIVE_SMOKE_ACTION:';

function isAppInForeground(adb, serial, env) {
  const win = runCmd(adb, ['-s', serial, 'shell', 'dumpsys', 'window', 'windows'], {
    env,
    allowFail: true,
  }).stdout || '';
  const focusLine = win
    .split('\n')
    .filter((l) => l.includes('mCurrentFocus') || l.includes('mFocusedApp'))
    .join('\n');
  if (focusLine.includes(`${APP_ID}/`) && focusLine.includes('MainActivity')) return true;
  if (focusLine.trim().length > 0 && !focusLine.includes(APP_ID)) return false;
  const act = runCmd(adb, ['-s', serial, 'shell', 'dumpsys', 'activity', 'activities'], {
    env,
    allowFail: true,
  }).stdout || '';
  return act
    .split('\n')
    .some(
      (l) =>
        (l.includes('topResumedActivity') || l.includes('mResumedActivity')) &&
        l.includes(`${APP_ID}/`) &&
        l.includes('MainActivity'),
    );
}

async function ensureAppForeground(adb, serial, env) {
  if (isAppInForeground(adb, serial, env)) return true;
  runCmd(adb, ['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_BACK'], { env, allowFail: true });
  await new Promise((r) => setTimeout(r, 400));
  if (isAppInForeground(adb, serial, env)) return true;
  runCmd(adb, ['-s', serial, 'shell', 'am', 'start', '-n', `${APP_ID}/.MainActivity`], {
    env,
    allowFail: true,
  });
  const deadline = Date.now() + 4_000;
  while (Date.now() < deadline) {
    if (isAppInForeground(adb, serial, env)) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return isAppInForeground(adb, serial, env);
}

function parseArgs(argv) {
  const opts = {
    skipBuild: false,
    buildOnly: false,
    skipTypecheck: process.env.MINPTT_SKIP_TSC === '1',
    skipShots: false,
    keepBooted: false,
    warnOnIpBlock: false,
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
    serial: null,
    avd: null,
    headless: true,
    outDir: join(REPO_ROOT, 'artifacts/verify-android'),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--skip-build') opts.skipBuild = true;
    else if (a === '--build-only') opts.buildOnly = true;
    else if (a === '--skip-typecheck') opts.skipTypecheck = true;
    else if (a === '--skip-shots') opts.skipShots = true;
    else if (a === '--keep-booted') opts.keepBooted = true;
    else if (a === '--warn-on-ip-block') opts.warnOnIpBlock = true;
    else if (a === '--window') opts.headless = false;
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
    else if (a === '--serial' && i + 1 < argv.length) opts.serial = argv[++i];
    else if (a === '--avd' && i + 1 < argv.length) opts.avd = argv[++i];
    else if (a === '--out-dir' && i + 1 < argv.length) opts.outDir = resolve(argv[++i]);
  }
  return opts;
}

function detectAndroidToolchain() {
  const home = homedir();
  const javaCandidates = [
    process.env.JAVA_HOME,
    '/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home',
    '/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home',
    '/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home',
    '/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home',
  ].filter(Boolean);
  const javaHome = javaCandidates.find((p) => existsSync(join(p, 'bin/java'))) || null;

  const sdkCandidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    join(home, 'Library/Android/sdk'),
    join(home, 'Android/Sdk'),
  ].filter(Boolean);
  const sdkRoot = sdkCandidates.find((p) => existsSync(p)) || null;
  const adb = sdkRoot && existsSync(join(sdkRoot, 'platform-tools/adb')) ? join(sdkRoot, 'platform-tools/adb') : null;
  const emulator = sdkRoot && existsSync(join(sdkRoot, 'emulator/emulator')) ? join(sdkRoot, 'emulator/emulator') : null;

  return { javaHome, sdkRoot, adb, emulator };
}

function printSetupInstructions(missing) {
  console.error(`[verify:android] Missing Android toolchain: ${missing.join(', ')}`);
  console.error(`
One-time setup (macOS Apple Silicon, ~8-11 GB disk space):
  1. brew install openjdk@21
  2. brew install --cask android-commandlinetools
  3. export JAVA_HOME="$(brew --prefix openjdk@21)/libexec/openjdk.jdk/Contents/Home"
     export ANDROID_HOME="$HOME/Library/Android/sdk"
     mkdir -p "$ANDROID_HOME"
  4. yes | sdkmanager --sdk_root="$ANDROID_HOME" --licenses
     sdkmanager --sdk_root="$ANDROID_HOME" \\
       "platform-tools" "emulator" "platforms;android-36" "build-tools;35.0.0" \\
       "system-images;android-35;google_apis;arm64-v8a"
  5. mkdir -p "$ANDROID_HOME/cmdline-tools"
     cp -R /opt/homebrew/share/android-commandlinetools/cmdline-tools/latest "$ANDROID_HOME/cmdline-tools/latest"
     echo "no" | "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd -n MinPtt_API_35 \\
       -k "system-images;android-35;google_apis;arm64-v8a" -d pixel_8 --force
     sed -i '' 's/^hw\\.gpu\\.enabled=no/hw.gpu.enabled=yes/; s/^hw\\.ramSize=2G/hw.ramSize=4G/' \\
       "$HOME/.android/avd/MinPtt_API_35.avd/config.ini"

See .agents/skills/native-verify/SKILL.md for full details.
`);
}

function runCmd(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd ?? REPO_ROOT,
    env: opts.env ?? process.env,
    encoding: 'utf8',
    stdio: opts.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
  });
  if (res.status !== 0 && !opts.allowFail) {
    const detail = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`Command failed (${cmd} ${args.join(' ')}):\n${detail}`);
  }
  return res;
}

function listOnlineEmulators(adb, env) {
  const out = execFileSync(adb, ['devices'], { env, encoding: 'utf8' });
  return out
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((parts) => parts.length >= 2 && parts[1] === 'device')
    .map((parts) => parts[0]);
}

async function waitForBoot(adb, serial, env, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = runCmd(adb, ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], {
      env,
      allowFail: true,
    });
    if (res.stdout.trim() === '1') {
      await new Promise((r) => setTimeout(r, 2_000));
      return;
    }
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error(`Timed out waiting for Android device ${serial} to finish booting.`);
}

function captureScreenshot(adb, serial, outPath, env) {
  try {
    const png = execFileSync(adb, ['-s', serial, 'exec-out', 'screencap', '-p'], {
      env,
      maxBuffer: 25 * 1024 * 1024,
      timeout: 15_000,
    });
    writeFileSync(outPath, png);
  } catch (err) {
    console.warn(`[verify:android]   screencap failed (${outPath}): ${err?.message || err}`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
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
  if ((mode === 'live-bbs' || mode === 'docker-bbs') && (opts.skipBuild || opts.buildOnly)) {
    throw new Error(`--skip-build / --build-only cannot be combined with --${mode} (needs fresh ephemeral loopback URL).`);
  }
  if (opts.skipBuild && opts.buildOnly) {
    throw new Error('--skip-build and --build-only cannot be combined.');
  }

  const tc = detectAndroidToolchain();
  const missing = [];
  if (!tc.javaHome) missing.push('JDK 21/17 (JAVA_HOME)');
  if (!tc.sdkRoot) missing.push('ANDROID_HOME');
  if (!opts.buildOnly && !tc.adb) missing.push('platform-tools/adb');
  if (!opts.buildOnly && !tc.emulator && !opts.serial) missing.push('emulator');
  if (missing.length > 0 && !opts.dryRun) {
    printSetupInstructions(missing);
    process.exit(1);
  }

  let liveBbsGuard = null;
  if (mode === 'live-bbs') {
    liveBbsGuard = await prepareGuardedLiveBbsSession({
      scope: opts.scope,
      dryRun: opts.dryRun,
      deviceCount: 1,
    });
    if (liveBbsGuard.dryRun) {
      if (missing.length > 0) {
        console.log(`[verify:android] Note: Android toolchain missing (${missing.join(', ')}).`);
      }
      if (!liveBbsGuard.allowed || !liveBbsGuard.credsPresent) {
        if (liveBbsGuard.reason) console.error(liveBbsGuard.reason);
        process.exit(1);
      }
      console.log('[verify:android] Dry-run OK (0 network calls).');
      return;
    }
  }

  const env = {
    ...process.env,
    JAVA_HOME: tc.javaHome,
    ANDROID_HOME: tc.sdkRoot,
    ANDROID_SDK_ROOT: tc.sdkRoot,
    PATH: `${join(tc.javaHome, 'bin')}:${join(tc.sdkRoot, 'platform-tools')}:${join(tc.sdkRoot, 'emulator')}:${process.env.PATH || ''}`,
  };

  let bundleHandle = null;
  let startedEmulatorSerial = null;
  let activeSerial = null;
  let reversedPort = null;
  let mockTcp = null;
  let testSite = null;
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
        console.log(`[verify:android] Started local deterministic mock TCP BBS on 127.0.0.1:${targetTcpPort} (NOT real pttbbs).`);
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
        console.log(`[verify:android] Verified loopback pttbbs TCP at ${targetTcpHost}:${targetTcpPort} (profile=${opts.profile}).`);
      }
      let upstreamHttpUrl = '';
      if (opts.withWeb) {
        const hostForUrl = targetTcpHost.includes(':') ? `[${targetTcpHost.replace(/^\[|\]$/g, '')}]` : targetTcpHost;
        upstreamHttpUrl = `http://${hostForUrl}:${opts.webPort}`;
        await waitForHttpReady(`${upstreamHttpUrl}/bbs/hotboards.html`, 10_000);
        console.log(`[verify:android] Verified loopback pttweb HTTP at ${upstreamHttpUrl}.`);
      }
      testSite = await startPttTestSite({
        tcpHost: targetTcpHost,
        tcpPort: targetTcpPort,
        upstreamHttpUrl,
        profile: opts.profile,
        isMock: opts.mockBbs,
      });
      console.log(`[verify:android] Started local PTT test-site bridge at ${testSite.origin} (0 formal PTT hits).`);
    }

    if (!opts.skipBuild) {
      console.log(`[verify:android] Building ${mode} native smoke bundle & syncing Android...`);
      bundleHandle = prepareNativeSmokeBundle('android', {
        mode,
        scope: opts.scope,
        credsUrl: liveBbsGuard?.credsUrl || '',
        controlUrl: testSite?.controlBaseUrl || '',
        controlToken: testSite?.token || '',
        testSitePort: testSite?.port || 0,
        skipShots: opts.skipShots,
        skipTypecheck: opts.skipTypecheck,
      });
      console.log('[verify:android] Compiling Android Debug APK (./gradlew assembleDebug)...');
      runCmd('./gradlew', ['assembleDebug'], {
        cwd: join(REPO_ROOT, 'android'),
        env,
        inherit: true,
      });
    }

    const apkPath = join(REPO_ROOT, 'android/app/build/outputs/apk/debug/app-debug.apk');
    if (!existsSync(apkPath)) {
      throw new Error(`Compiled APK not found at ${apkPath} (re-run without --skip-build).`);
    }
    if (opts.buildOnly) {
      console.log(`[verify:android] Build-only complete: ${apkPath}`);
      return;
    }

    const online = listOnlineEmulators(tc.adb, env);
    let serial = opts.serial ? online.find((s) => s === opts.serial) || null : online[0] || null;
    if (opts.serial && !serial) {
      throw new Error(`Requested Android device "${opts.serial}" is not online. Connected: ${online.join(', ') || 'none'}`);
    }
    let deviceLabel = serial || 'android-emulator';
    if (!serial) {
      const avds = execFileSync(tc.emulator, ['-list-avds'], { env, encoding: 'utf8' })
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const chosen = opts.avd ? avds.find((a) => a === opts.avd) : avds[0];
      if (!chosen) {
        printSetupInstructions(['AVD (no Android Virtual Device created)']);
        process.exit(1);
      }
      deviceLabel = chosen;
      console.log(`[verify:android] Booting AVD "${chosen}"...`);
      const emuArgs = ['-avd', chosen, '-no-audio', '-no-boot-anim', '-no-snapshot-save'];
      if (opts.headless) emuArgs.push('-no-window');
      const emuProc = spawn(tc.emulator, emuArgs, { env, detached: true, stdio: 'ignore' });
      emuProc.unref();

      const deadline = Date.now() + 90_000;
      while (Date.now() < deadline && !serial) {
        await new Promise((r) => setTimeout(r, 2_000));
        serial = listOnlineEmulators(tc.adb, env)[0] || null;
      }
      if (!serial) throw new Error('Timed out waiting for Android Emulator to appear in `adb devices`.');
      startedEmulatorSerial = serial;
      await waitForBoot(tc.adb, serial, env);
    }

    activeSerial = serial;
    const outDir = join(opts.outDir, slugifyDeviceName(deviceLabel));
    mkdirSync(outDir, { recursive: true });

    const portToReverse = liveBbsGuard?.port || testSite?.port || 0;
    if (portToReverse) {
      runCmd(tc.adb, ['-s', serial, 'reverse', `tcp:${portToReverse}`, `tcp:${portToReverse}`], { env });
      reversedPort = portToReverse;
    }

    runCmd(tc.adb, ['-s', serial, 'shell', 'am', 'force-stop', APP_ID], { env, allowFail: true });
    runCmd(tc.adb, ['-s', serial, 'install', '-r', apkPath], { env });
    // Reset persisted app state on emulators (matches iOS uninstall+install); never wipe real USB devices.
    if (serial.startsWith('emulator-')) {
      runCmd(tc.adb, ['-s', serial, 'shell', 'settings', 'put', 'global', 'hide_error_dialogs', '1'], {
        env,
        allowFail: true,
      });
      runCmd(tc.adb, ['-s', serial, 'shell', 'settings', 'put', 'secure', 'anr_show_background', '0'], {
        env,
        allowFail: true,
      });
      runCmd(
        tc.adb,
        ['-s', serial, 'shell', 'am', 'broadcast', '-a', 'android.intent.action.CLOSE_SYSTEM_DIALOGS'],
        { env, allowFail: true },
      );
      const winDump =
        runCmd(tc.adb, ['-s', serial, 'shell', 'dumpsys', 'window', 'windows'], {
          env,
          allowFail: true,
        }).stdout || '';
      if (winDump.includes('Application Not Responding')) {
        runCmd(tc.adb, ['-s', serial, 'shell', 'am', 'force-stop', 'com.google.android.apps.nexuslauncher'], {
          env,
          allowFail: true,
        });
      }
      runCmd(tc.adb, ['-s', serial, 'shell', 'pm', 'clear', APP_ID], { env, allowFail: true });
    }
    runCmd(tc.adb, ['-s', serial, 'logcat', '-c'], { env, allowFail: true });
    const startArgs = ['-s', serial, 'shell', 'am', 'start', '-n', `${APP_ID}/.MainActivity`];
    if (testSite?.port) {
      startArgs.push('--ei', 'minptt_debug_loopback_port', String(testSite.port));
    }
    runCmd(tc.adb, startArgs, { env });

    const timeoutMs = mode === 'live-bbs' || mode === 'docker-bbs' ? 240_000 : mode === 'live-http' ? 150_000 : 120_000;
    const { report, logsText } = await new Promise((resolvePromise, rejectPromise) => {
      const takenShots = new Set();
      const handledActions = new Set();
      const logLines = [];
      let buf = '';
      let settled = false;

      const logcat = spawn(tc.adb, ['-s', serial, 'logcat', '-v', 'brief', 'Capacitor/Console:I', 'chromium:I', 'AndroidRuntime:E', 'DEBUG:F', 'libc:F', '*:S'], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const finish = (err, parsed) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          logcat.kill('SIGTERM');
        } catch {
          // ignore
        }
        const safeLogs = logLines.map((l) => (liveBbsGuard ? liveBbsGuard.redact(l) : l));
        const logsText = safeLogs.join('\n');
        writeFileSync(join(outDir, 'logcat.log'), `${logsText}\n`, 'utf8');
        if (err) {
          if (liveBbsGuard) {
            liveBbsGuard.recordIfBlocked(logsText);
          }
          rejectPromise(err);
        } else {
          resolvePromise({ report: parsed, logsText });
        }
      };

      const handleLine = (line) => {
        const clean = line.replace(/\r/g, '');
        if (!clean.trim()) return;
        logLines.push(clean);
        const shotName = extractSmokeMarker(clean, SHOT_MARKER);
        if (shotName && /^[a-z0-9_-]+$/i.test(shotName) && !takenShots.has(shotName)) {
          takenShots.add(shotName);
          if (opts.skipShots) {
            console.log(`[verify:android]   shot skipped (--skip-shots): ${shotName}.png`);
          } else {
            captureScreenshot(tc.adb, serial, join(outDir, `${shotName}.png`), env);
            console.log(`[verify:android]   shot: ${shotName}.png`);
          }
        }
        const actionName = extractSmokeMarker(clean, ACTION_MARKER);
        if (actionName && /^[a-z0-9_-]+$/i.test(actionName) && !handledActions.has(actionName)) {
          handledActions.add(actionName);
          if (actionName.startsWith('back')) {
            runCmd(tc.adb, ['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_BACK'], {
              env,
              allowFail: true,
            });
            console.log(`[verify:android]   action: ${actionName} (KEYCODE_BACK)`);
          }
        }
        const resultJson = extractSmokeMarker(clean, RESULT_MARKER);
        if (resultJson) {
          try {
            const parsed = JSON.parse(resultJson);
            writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
            finish(null, parsed);
          } catch (e) {
            finish(new Error(`Failed to parse smoke result JSON: ${e.message}`));
          }
        }
      };

      logcat.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const parts = buf.split('\n');
        buf = parts.pop() ?? '';
        for (const p of parts) handleLine(p);
      });

      const timer = setTimeout(() => {
        captureScreenshot(tc.adb, serial, join(outDir, 'timeout.png'), env);
        finish(new Error(`Timed out after ${timeoutMs / 1000}s waiting for ${RESULT_MARKER}. See ${join(outDir, 'logcat.log')}`));
      }, timeoutMs);
    });

    // Dismiss any presented share chooser / Custom Tab back to MainActivity before testing back-to-exit.
    if (report.presentedNativeSheet) {
      await new Promise((r) => setTimeout(r, 400));
      await ensureAppForeground(tc.adb, serial, env);
      await new Promise((r) => setTimeout(r, 300));
    }

    // 1. Single back at root MUST stay alive (shows 2s confirmation toast).
    runCmd(tc.adb, ['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_BACK'], { env, allowFail: true });
    await new Promise((r) => setTimeout(r, 450));
    const fgAfterSingleBack = isAppInForeground(tc.adb, serial, env);
    report.checks.push({
      name: 'android-single-back-stays-alive',
      ok: fgAfterSingleBack,
      ms: 450,
      detail: fgAfterSingleBack ? 'stayed in foreground' : 'app left foreground on single back',
    });
    if (fgAfterSingleBack) report.passed += 1;
    else report.failed += 1;

    // 2. Waiting past EXIT_BACK_CONFIRM_WINDOW_MS (2000ms) resets the window -> another single back stays alive.
    await new Promise((r) => setTimeout(r, 2_300));
    runCmd(tc.adb, ['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_BACK'], { env, allowFail: true });
    await new Promise((r) => setTimeout(r, 450));
    const fgAfterSlowBack = isAppInForeground(tc.adb, serial, env);
    report.checks.push({
      name: 'android-back-window-resets',
      ok: fgAfterSlowBack,
      ms: 2_750,
      detail: fgAfterSlowBack ? 'window reset cleanly (>2s)' : 'exited on slow second back (>2s)',
    });
    if (fgAfterSlowBack) report.passed += 1;
    else report.failed += 1;

    // 3. Immediate second back within 2s calls CapApp.exitApp() and leaves foreground.
    const doubleStart = Date.now();
    runCmd(tc.adb, ['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_BACK'], { env, allowFail: true });
    let exitedOnDouble = false;
    while (Date.now() - doubleStart < 2_500) {
      if (!isAppInForeground(tc.adb, serial, env)) {
        exitedOnDouble = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    report.checks.push({
      name: 'android-double-back-exits',
      ok: exitedOnDouble,
      ms: Date.now() - doubleStart,
      detail: exitedOnDouble ? 'exited foreground cleanly' : 'stayed in foreground after double back',
    });
    if (exitedOnDouble) report.passed += 1;
    else report.failed += 1;

    // In live modes, confirm MediaStore actually wrote the PNG to Pictures/MinPtt/ and clean it up.
    if ((mode === 'live-http' || mode === 'live-bbs') && report.savedImageFilename && /^[a-z0-9._-]+$/i.test(report.savedImageFilename)) {
      const remotePath = `/sdcard/Pictures/MinPtt/${report.savedImageFilename}`;
      const lsRes = runCmd(tc.adb, ['-s', serial, 'shell', 'ls', '-l', remotePath], {
        env,
        allowFail: true,
      });
      const existsOnDisk = lsRes.status === 0;
      report.checks.push({
        name: 'android-mediastore-file-verified',
        ok: existsOnDisk,
        ms: 50,
        detail: existsOnDisk ? remotePath : `Missing ${remotePath}`,
      });
      if (existsOnDisk) {
        report.passed += 1;
        runCmd(tc.adb, ['-s', serial, 'shell', 'rm', '-f', remotePath], { env, allowFail: true });
      } else {
        report.failed += 1;
      }
    }

    if (liveBbsGuard) {
      const blocked =
        liveBbsGuard.recordIfBlocked(report.bbsBlockedError) ||
        liveBbsGuard.recordIfBlocked(logsText);
      if (blocked) {
        console.error(`[verify:android] PTT BLOCK DETECTED (${blocked.kind}): ${blocked.message}`);
        report.failed += 1;
      }
    }

    writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

    runCmd(tc.adb, ['-s', serial, 'shell', 'am', 'force-stop', APP_ID], { env, allowFail: true });

    const summary = summarizeNativeSmokeReport(report, { warnOnIpBlock });
    const warnSuffix = summary.warned > 0 ? `, ${summary.warned} warned (IP/upstream block)` : '';
    console.log(
      `[verify:android] ${deviceLabel}: ${summary.passed}/${summary.total} passed${warnSuffix} (${report.viewport.width}×${report.viewport.height}@${report.viewport.dpr}x)`,
    );
    printNativeSmokeChecks('verify:android', report.checks, { warnOnIpBlock });
    if (summary.hardFailed > 0) {
      process.exitCode = 1;
    } else {
      console.log(`\n[verify:android] ALL PASSED. Artifacts: ${outDir}`);
    }
  } finally {
    if (reversedPort && activeSerial) {
      runCmd(tc.adb, ['-s', activeSerial, 'reverse', '--remove', `tcp:${reversedPort}`], {
        env,
        allowFail: true,
      });
    }
    if (startedEmulatorSerial && !opts.keepBooted) {
      runCmd(tc.adb, ['-s', startedEmulatorSerial, 'emu', 'kill'], { env, allowFail: true });
    }
    if (testSite) await testSite.close().catch(() => {});
    if (mockTcp) await mockTcp.close().catch(() => {});
    liveBbsGuard?.cleanup();
    restoreNativeSmokeBundle(bundleHandle);
  }
}

main().catch((err) => {
  console.error(`[verify:android] ERROR: ${err.message}`);
  process.exit(1);
});
