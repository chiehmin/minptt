// Single source of truth for mapping changed repository paths to:
//   - impacted domains (UI, parser, BBS, native iOS/Android, API, perf, docs, etc.)
//   - minimal-yet-complete automated verification checks (`scripts/verify-gate.mjs`)
//   - relevant screenshot filename patterns (`scripts/ai-ui-triage.mjs`)
//   - mandatory checklists & residual `docs/manual-qa.md` tags
//
// Zero external dependencies; safe to import from both Node CLI scripts and Vitest.

const VERSION_FILES = new Set([
  'package.json',
  'package-lock.json',
  'android/app/build.gradle',
  'ios/App/App.xcodeproj/project.pbxproj',
  'src/components/Settings/SettingsPanel.tsx',
  'src/lib/update/config.ts',
  'src/lib/analytics/config.ts',
  'vite.config.ts',
  'scripts/build-site.mjs',
]);

function normalizePath(p) {
  return String(p || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
}

function isTestOnlyFile(file) {
  return (
    /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(file) ||
    file === 'src/bbs/sessionTestHelpers.ts' ||
    file.startsWith('scripts/fixtures/')
  );
}

/**
 * Analyze a list of changed repo-relative paths and compute the verification plan.
 */
export function analyzeChangeImpact(rawFiles, options = {}) {
  const tier = options.tier === 'quick' || options.tier === 'release' ? options.tier : 'pr';
  const files = [...new Set((rawFiles || []).map(normalizePath).filter(Boolean))].sort();
  const categories = new Set();
  const screenshotPatterns = new Set();
  const manualQaTags = new Set();
  const humanOnlyNotes = new Set();
  let allScreenshots = false;
  let bbsChecklistRequired = false;
  let storeDceRequired = false;
  let codeChanged = false;
  let serverChanged = false;
  let clientChanged = false;
  let nativeIosChanged = false;
  let nativeAndroidChanged = false;
  let nativeSharedChanged = false;
  let dockerBbsChanged = false;
  let perfChanged = false;
  let uiChanged = false;
  let versionChanged = false;
  let billingChanged = false;
  let workflowChanged = false;
  let scriptsChanged = false;
  let iPhoneDuoOrIpadChanged = false;
  let nativeHttpsOrSaveImageChanged = false;

  for (const file of files) {
    if (VERSION_FILES.has(file)) {
      versionChanged = true;
      categories.add('version');
    }

    // Pure docs/site/markdown changes
    if (
      /^(?:README|LICENSE|CHANGELOG|AGENTS)\.md$/i.test(file) ||
      file === 'LICENSE' ||
      file.startsWith('docs/') ||
      file.startsWith('site/') ||
      file.startsWith('.agents/') ||
      file.startsWith('.github/ISSUE_TEMPLATE/')
    ) {
      categories.add('docs');
      if (file.startsWith('site/') || file === 'README.md' || file.startsWith('docs/wiki/')) {
        scriptsChanged = true; // run native-bridge/store-links checks
      }
      if (file.startsWith('docs/screenshots/')) {
        humanOnlyNotes.add('Store screenshot assets modified — verify 4+ compliance & inspect visually.');
      }
      continue;
    }

    codeChanged = true;

    if (file.startsWith('.github/workflows/') || file.startsWith('.github/actions/')) {
      workflowChanged = true;
      categories.add('ci');
      if (file.includes('bbs-e2e')) dockerBbsChanged = true;
      if (file.includes('mobile') || file.includes('playstore') || file.includes('testflight')) {
        storeDceRequired = true;
      }
      continue;
    }

    if (file.startsWith('docker/pttbbs/')) {
      dockerBbsChanged = true;
      categories.add('docker_bbs');
      continue;
    }

    if (file.startsWith('scripts/')) {
      scriptsChanged = true;
      categories.add('scripts');
      if (file.includes('verify-ui-snapshot') || file.includes('build-ui-golden') || file.startsWith('scripts/fixtures/ui-golden/')) {
        uiChanged = true;
        allScreenshots = true;
      }
      if (file.includes('verify-fullstack-bbs')) {
        dockerBbsChanged = true;
      }
      if (file.includes('verify-ios-sim')) {
        nativeIosChanged = true;
      }
      if (file.includes('native-smoke-bundle') || file.includes('ptt-test-site') || file.includes('mock-pttbbs-tcp')) {
        nativeIosChanged = true;
        nativeAndroidChanged = true;
      }
      if (file.includes('verify-android-emu')) {
        nativeAndroidChanged = true;
      }
      if (file.startsWith('scripts/perf/')) {
        perfChanged = true;
      }
      continue;
    }

    if (file.startsWith('ios/')) {
      nativeIosChanged = true;
      categories.add('native_ios');
      if (/WebSocket|PttNativePlugin\+WebSocket/i.test(file)) {
        bbsChecklistRequired = true;
      }
      if (/Billing/i.test(file)) {
        billingChanged = true;
        humanOnlyNotes.add('iOS StoreKit billing changed — verify sandbox purchase on TestFlight/Xcode.');
      }
      if (/Http|Media|UrlGuards/i.test(file)) {
        nativeHttpsOrSaveImageChanged = true;
      }
      if (/AppBridgeViewController/i.test(file)) {
        iPhoneDuoOrIpadChanged = true;
      }
      allScreenshots = true;
      continue;
    }

    if (file.startsWith('android/')) {
      nativeAndroidChanged = true;
      categories.add('native_android');
      if (/WebSocket/i.test(file)) {
        bbsChecklistRequired = true;
      }
      if (/Billing/i.test(file)) {
        billingChanged = true;
        humanOnlyNotes.add('Android Play Billing changed — verify on Internal Testing track when payments profile exists.');
      }
      if (/Http|Media|UrlGuards|network_security/i.test(file)) {
        nativeHttpsOrSaveImageChanged = true;
      }
      allScreenshots = true;
      continue;
    }

    if (file === 'capacitor.config.ts' || file === 'index.html' || file === 'vite.config.ts' || file === 'tsconfig.json' || file === 'tsconfig.server.json' || file === 'vitest.config.ts') {
      clientChanged = true;
      if (file === 'tsconfig.server.json') serverChanged = true;
      if (file === 'capacitor.config.ts' || file === 'index.html') {
        nativeSharedChanged = true;
        uiChanged = true;
        allScreenshots = true;
      }
      if (file === 'vite.config.ts') {
        storeDceRequired = true;
        perfChanged = true;
      }
      categories.add('ci');
      continue;
    }

    if (file === 'package.json' || file === 'package-lock.json') {
      clientChanged = true;
      serverChanged = true;
      storeDceRequired = true;
      perfChanged = true;
      continue;
    }

    if (file.startsWith('server/')) {
      serverChanged = true;
      categories.add('api');
      if (file === 'server/wsRelay.ts') {
        bbsChecklistRequired = true;
        dockerBbsChanged = true;
      }
      if (file === 'server/pttParser.ts' || file === 'server/pttClient.ts') {
        categories.add('parser');
      }
      continue;
    }

    if (file.startsWith('shared/')) {
      clientChanged = true;
      serverChanged = true;
      if (file.includes('Parser') || file.includes('nestComments') || file.includes('bbsTailPushes') || file.includes('aid')) {
        categories.add('parser');
        if (!isTestOnlyFile(file)) {
          uiChanged = true;
          allScreenshots = true;
        }
      }
      if (file.includes('aid') || file.includes('bbsTailPushes') || file.includes('nestComments')) {
        dockerBbsChanged = true;
      }
      if (file.includes('hotRank') || file.includes('polling') || file.includes('ttlCache')) {
        perfChanged = true;
      }
      continue;
    }

    if (file.startsWith('src/')) {
      clientChanged = true;
      const testOnly = isTestOnlyFile(file);

      if (file === 'src/bbs/docker.integration.test.ts') {
        dockerBbsChanged = true;
        categories.add('docker_bbs');
        continue;
      }

      if (file.startsWith('src/bbs/')) {
        categories.add('bbs');
        if (!testOnly) {
          bbsChecklistRequired = true;
          dockerBbsChanged = true;
          manualQaTags.add('T0-3');
          manualQaTags.add('T0-4');
          manualQaTags.add('T2-1');
          humanOnlyNotes.add('BBS protocol modified — verify 1 manual real-site flow at human speed only after maintenance & lockout expiry (never agent-initiated --live-bbs).');
        }
        continue;
      }

      if (file.startsWith('src/native/')) {
        nativeSharedChanged = true;
        categories.add('native_bridge');
        if (!testOnly) {
          bbsChecklistRequired = true;
          nativeHttpsOrSaveImageChanged = true;
        }
        continue;
      }

      if (file === 'src/lib/nativeSmoke.ts') {
        nativeSharedChanged = true;
        categories.add('native_bridge');
        continue;
      }

      if (file.startsWith('src/lib/update/') || file.startsWith('src/components/Update/')) {
        storeDceRequired = true;
        categories.add('store');
        uiChanged = true;
        screenshotPatterns.add('settings');
        screenshotPatterns.add('hot');
        manualQaTags.add('T1-6');
        continue;
      }

      if (file === 'src/index.css') {
        categories.add('css');
        uiChanged = true;
        nativeSharedChanged = true;
        allScreenshots = true;
        manualQaTags.add('T0-1');
        continue;
      }

      if (file === 'src/lib/iosLayoutTraits.ts') {
        nativeIosChanged = true;
        iPhoneDuoOrIpadChanged = true;
        uiChanged = true;
        allScreenshots = true;
        continue;
      }

      if (file === 'src/lib/keyboardInset.ts' || file === 'src/lib/backButton.ts') {
        nativeSharedChanged = true;
        uiChanged = true;
        screenshotPatterns.add('board-search');
        screenshotPatterns.add('reversed');
        screenshotPatterns.add('settings');
        screenshotPatterns.add('bug-report');
        continue;
      }

      if (file === 'src/App.tsx' || file.startsWith('src/app/')) {
        categories.add('ui');
        if (!testOnly) {
          uiChanged = true;
          allScreenshots = true;
          if (file === 'src/App.tsx') {
            bbsChecklistRequired = true;
            storeDceRequired = true;
          }
          if (file.includes('Favorite')) {
            manualQaTags.add('T1-4');
          }
          if (file.includes('Polling') || file.includes('Hot')) {
            manualQaTags.add('T0-2');
          }
        }
        continue;
      }

      if (file.startsWith('src/components/')) {
        categories.add('ui');
        if (!testOnly) {
          uiChanged = true;
          if (file.includes('/Reader/')) {
            for (const p of ['nba', 'nest', 'long-thread', 'lightbox', 'collapsed-image', 'signature', 'verb', 'desktop', 'tablet', 'toast']) {
              screenshotPatterns.add(p);
            }
            manualQaTags.add('T0-2');
            manualQaTags.add('T0-3');
            manualQaTags.add('T1-1');
          } else if (file.includes('/Articles/') || file.includes('BoardSearch')) {
            for (const p of ['hot', 'board-dock', 'board-search', 'reversed', 'same-thread', 'last-visited', 'desktop', 'tablet']) {
              screenshotPatterns.add(p);
            }
            perfChanged = true;
            manualQaTags.add('T0-1');
            manualQaTags.add('T1-2');
          } else if (file.includes('/Boards/')) {
            for (const p of ['boards', 'hot', 'desktop', 'tablet']) {
              screenshotPatterns.add(p);
            }
            perfChanged = true;
            manualQaTags.add('T1-4');
          } else if (file.includes('/Mail/')) {
            for (const p of ['mail', 'tracked']) {
              screenshotPatterns.add(p);
            }
            manualQaTags.add('T1-5');
            if (file.includes('MailPanel')) bbsChecklistRequired = true;
          } else if (file.includes('/Settings/')) {
            for (const p of ['settings', 'bug-report', 'desktop-nba-light', 'tablet-single-settings']) {
              screenshotPatterns.add(p);
            }
            manualQaTags.add('T0-5');
          } else if (file.includes('/Composer/')) {
            dockerBbsChanged = true;
            screenshotPatterns.add('composer');
            screenshotPatterns.add('nba');
            manualQaTags.add('T1-3');
          } else if (file.includes('/Terminal/')) {
            dockerBbsChanged = true;
            if (file.includes('LoginModal')) bbsChecklistRequired = true;
            manualQaTags.add('T2-1');
          } else {
            // Shared UI primitives (BottomSheet, Toast, ErrorBoundary, etc.)
            allScreenshots = true;
          }
        }
        continue;
      }

      if (file.startsWith('src/hooks/')) {
        categories.add('ui');
        if (!testOnly) {
          uiChanged = true;
          if (file === 'src/hooks/useBbsSession.ts') {
            bbsChecklistRequired = true;
            dockerBbsChanged = true;
          }
          if (file.includes('Swipe') || file.includes('Gesture') || file.includes('LongPress') || file.includes('MultiSelect')) {
            allScreenshots = true;
          }
        }
        continue;
      }

      if (file.startsWith('src/api/')) {
        categories.add('api');
        if (!testOnly) {
          perfChanged = true;
          if (file === 'src/api/pttApi.ts') {
            categories.add('parser');
            nativeHttpsOrSaveImageChanged = true;
            uiChanged = true;
            allScreenshots = true;
          }
        }
        continue;
      }

      if (file.startsWith('src/lib/') || file.startsWith('src/store/') || file.startsWith('src/backend/') || file.startsWith('src/data/') || file.startsWith('src/perf/')) {
        categories.add('api');
        if (!testOnly) {
          if (file.includes('pttHtmlParser') || file.includes('pushColorClasses') || file.includes('demoSnapshot') || file.includes('motion')) {
            uiChanged = true;
            allScreenshots = true;
          }
          if (file.includes('bbsAccountState') || file.includes('bbsSessionProxy')) {
            bbsChecklistRequired = true;
            dockerBbsChanged = true;
          }
          if (file.includes('search') || file.includes('Search') || file.includes('pttBoardDirectory') || file.includes('hotThumbnail') || file.startsWith('src/perf/')) {
            perfChanged = true;
          }
        }
        continue;
      }
    }
  }

  if (tier === 'release') {
    versionChanged = true;
    codeChanged = true;
    clientChanged = true;
    serverChanged = true;
    uiChanged = true;
    nativeIosChanged = true;
    nativeAndroidChanged = true;
    storeDceRequired = true;
    perfChanged = true;
    allScreenshots = true;
  }

  const checks = [];
  const addCheck = (c) => {
    if (!checks.some((existing) => existing.id === c.id)) checks.push(c);
  };

  if (versionChanged) {
    addCheck({
      id: 'version-check',
      label: 'Version sync across 9 tracked files',
      cmd: 'npm run version:check',
      reason: 'version-tracked file modified',
      tier: 'quick',
    });
  }

  if (codeChanged || clientChanged || serverChanged) {
    addCheck({
      id: 'typecheck',
      label: 'Strict TypeScript check (web + server)',
      cmd: 'npm run typecheck',
      reason: 'source/config modified',
      tier: 'quick',
    });
    addCheck({
      id: 'unit-tests',
      label: 'Offline Vitest unit & contract suite',
      cmd: 'npm run test',
      reason: 'source/script/config modified',
      tier: 'quick',
    });
  } else if (scriptsChanged) {
    addCheck({
      id: 'bridge-contract-tests',
      label: 'Native bridge & store-link contract tests',
      cmd: 'npx vitest run scripts/native-bridge.test.mjs scripts/store-links.test.mjs',
      reason: 'docs/site/README changed',
      tier: 'quick',
    });
  }

  const hasWebBuild = tier !== 'quick' && (clientChanged || serverChanged || workflowChanged || versionChanged);
  if (hasWebBuild) {
    addCheck({
      id: 'build-web-server',
      label: 'Build Web PWA + Node server',
      cmd: 'npm run build',
      reason: 'client/server/config modified',
      tier: 'pr',
    });
  }

  // Run perf immediately after build-web-server (before build-mobile overwrites dist/ with
  // VITE_MOBILE_BUILD=1); when build-web-server is omitted, let `npm run perf` build web itself.
  if (tier !== 'quick' && (perfChanged || clientChanged)) {
    addCheck({
      id: 'perf',
      label: 'Offline search/CPU/bundle perf check',
      cmd: hasWebBuild ? 'npm run perf -- --skip-build' : 'npm run perf -- --build',
      reason: 'search/ranking/bundle/client path modified',
      tier: 'pr',
    });
  }

  if (tier !== 'quick' && (clientChanged || nativeIosChanged || nativeAndroidChanged || nativeSharedChanged || storeDceRequired)) {
    addCheck({
      id: 'build-mobile',
      label: 'Build standalone mobile bundle',
      cmd: 'MINPTT_SKIP_TSC=1 npm run build:mobile',
      reason: 'mobile/shared source modified',
      tier: 'pr',
    });
  }

  if (tier !== 'quick' && storeDceRequired) {
    addCheck({
      id: 'store-dce',
      label: 'Play Store & App Store self-update DCE check',
      cmd: 'MINPTT_SKIP_TSC=1 npm run build:mobile:playstore && ! grep -rqE "api\\.github\\.com|latest-release\\.json|AppUpdateHost" dist && MINPTT_SKIP_TSC=1 npm run build:mobile:appstore && ! grep -rqE "api\\.github\\.com|latest-release\\.json|AppUpdateHost" dist && MINPTT_SKIP_TSC=1 npm run build:mobile',
      reason: 'update/store/vite/App/workflow modified',
      tier: 'pr',
    });
  }

  if (tier !== 'quick' && uiChanged) {
    addCheck({
      id: 'verify-ui',
      label: 'Offline Chrome CDP UI snapshot & Tier 0 telemetry',
      cmd: 'MINPTT_SKIP_TSC=1 npm run verify:ui',
      reason: 'UI/CSS/parser/fixture modified',
      requires: 'chrome',
      tier: 'pr',
    });
    addCheck({
      id: 'ui-triage',
      label: 'Tier 1 zero-token PNG anomaly & diff triage',
      cmd: 'node scripts/ai-ui-triage.mjs --dir artifacts/ui-verify --telemetry artifacts/ui-verify/telemetry.json --out artifacts/ui-triage --strict',
      reason: 'triage verify:ui screenshots into compact contact sheets',
      tier: 'pr',
    });
  }

  if (tier !== 'quick' && (nativeAndroidChanged || nativeSharedChanged)) {
    addCheck({
      id: 'verify-android',
      label: 'Offline Android Emulator native smoke',
      cmd: 'MINPTT_SKIP_TSC=1 npm run verify:android',
      reason: 'Android/native/shared WebView code modified',
      requires: 'android',
      tier: 'pr',
    });
    if (nativeAndroidChanged) {
      addCheck({
        id: 'android-release-compile',
        label: 'Android Release Java compilation (source-set check)',
        cmd: 'cd android && ./gradlew compileReleaseJavaWithJavac',
        reason: 'Android Java modified (ensures release source set compiles)',
        requires: 'android',
        tier: 'pr',
      });
    }
    addCheck({
      id: 'ui-triage-android',
      label: 'Tier 1 Android screenshot Skia/blank anomaly scan',
      cmd: 'node scripts/ai-ui-triage.mjs --dir artifacts/verify-android --ignore-top-pct 0.055 --ignore-bottom-pct 0.03 --out artifacts/ui-triage-android --strict',
      reason: 'catch Android WebView Skia tile duplication at 0 vision tokens',
      tier: 'pr',
    });
  }

  if (tier !== 'quick' && (nativeIosChanged || nativeSharedChanged)) {
    addCheck({
      id: 'verify-ios',
      label: iPhoneDuoOrIpadChanged
        ? 'Offline iOS Simulator native smoke (all devices: iPhone/Duo/iPad)'
        : 'Offline iOS Simulator native smoke',
      cmd: iPhoneDuoOrIpadChanged
        ? 'MINPTT_SKIP_TSC=1 node scripts/verify-ios-sim.mjs --all-devices'
        : 'MINPTT_SKIP_TSC=1 npm run verify:ios',
      reason: 'iOS/native/shared WebView code modified',
      requires: 'xcode',
      tier: 'pr',
    });
    addCheck({
      id: 'ui-triage-ios',
      label: 'Tier 1 iOS screenshot anomaly scan',
      cmd: 'node scripts/ai-ui-triage.mjs --dir artifacts/verify-ios --ignore-top-pct 0.06 --ignore-bottom-pct 0.035 --out artifacts/ui-triage-ios --strict',
      reason: 'catch iOS blank/band rendering regressions at 0 vision tokens',
      tier: 'pr',
    });
  }

  if (tier !== 'quick' && dockerBbsChanged) {
    addCheck({
      id: 'bbs-docker-classic',
      label: 'Real Docker pttbbs E2E (classic profile)',
      cmd: "trap 'npm run bbs:docker:down >/dev/null 2>&1 || true' EXIT; npm run bbs:docker:up && npm run test:bbs:docker",
      reason: 'BBS/composer/terminal/docker/pttbbs path modified',
      requires: 'docker',
      tier: 'pr',
    });
    if (tier === 'release' || files.some((f) => /nest|Nest|rating|Rating|docker\/pttbbs|verify-fullstack|docker\.integration/.test(f))) {
      addCheck({
        id: 'bbs-docker-nest',
        label: 'Real Docker pttbbs E2E (CONFIG_NEST profile)',
        cmd: "trap 'npm run bbs:docker:down >/dev/null 2>&1 || true' EXIT; npm run bbs:docker:up:nest && npm run test:bbs:docker:nest",
        reason: 'Nest/rating/docker/fullstack path modified',
        requires: 'docker',
        tier: 'pr',
      });
    }
  }

  if (nativeHttpsOrSaveImageChanged) {
    humanOnlyNotes.add(
      'Native HTTPS / saveImage / parser touched — optionally run `npm run verify:ios:live` & `npm run verify:android:live` (stateless HTTPS, 0 BBS logins) once www.ptt.cc is online.',
    );
  }
  if (billingChanged) {
    humanOnlyNotes.add('Billing/IAP code touched — verify purchase/restore flow manually in StoreKit sandbox / Google Play license testing.');
  }
  if (bbsChecklistRequired) {
    humanOnlyNotes.add('Complete `docs/bbs-verification-checklist.md` before merging/pushing.');
  }

  return {
    tier,
    files,
    categories: [...categories].sort(),
    checks,
    screenshotScope: {
      all: allScreenshots || (uiChanged && screenshotPatterns.size === 0),
      patterns: [...screenshotPatterns].sort(),
    },
    bbsChecklistRequired,
    storeDceRequired,
    manualQaTags: [...manualQaTags].sort(),
    humanOnlyNotes: [...humanOnlyNotes],
  };
}

/**
 * Returns true if a screenshot filename matches the computed `screenshotScope`.
 */
export function matchesScreenshotScope(filename, scope) {
  if (!scope || scope.all) return true;
  if (!Array.isArray(scope.patterns) || scope.patterns.length === 0) return false;
  const lower = String(filename || '').toLowerCase();
  return scope.patterns.some((p) => lower.includes(p.toLowerCase()));
}
