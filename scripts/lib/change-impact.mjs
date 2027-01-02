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

const EXTENSION_SEAM_FILES = new Set([
  'src/main.tsx',
  'src/components/Layout/PwaInstallPrompt.tsx',
  'src/components/Settings/SettingsAccountSection.tsx',
  'src/components/Settings/SettingsPanel.tsx',
  'src/components/Terminal/LoginModal.tsx',
  'src/lib/analytics/config.ts',
  'src/lib/analytics/events.ts',
  'src/lib/update/config.ts',
  'src/lib/update/enabled.ts',
  'src/lib/update/providers/registry.ts',
  'src/store/appStorePersistence.ts',
  'src/api/pttApi.ts',
  'src/api/hotFeed.ts',
  'src/api/linkPreview.ts',
  'src/api/mediaTools.ts',
  'src/lib/trackedThreadsStore.ts',
  'src/bbs/session.ts',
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
  let extensionChanged = false;
  let dockerBbsChanged = false;
  let dockerWebChanged = false;
  let dockerFilesChanged = false;
  let nestRelevantChanged = false;
  let nativeTestSiteChanged = false;
  let nativeIosTestSiteChanged = false;
  let nativeAndroidTestSiteChanged = false;
  let categorySeedsCheckRequired = false;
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
      /^(?:README|LICENSE|CHANGELOG|AGENTS|CLAUDE)\.md$/i.test(file) ||
      file === 'LICENSE' ||
      file.startsWith('docs/') ||
      file.startsWith('site/') ||
      file.startsWith('.agents/') ||
      file.startsWith('.github/ISSUE_TEMPLATE/') ||
      (file.startsWith('docker/pttbbs/') && file.endsWith('.md'))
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
      if (file.includes('bbs-e2e')) {
        dockerBbsChanged = true;
        dockerWebChanged = true;
        nestRelevantChanged = true;
      }
      if (file.includes('native-verify')) {
        nativeIosChanged = true;
        nativeAndroidChanged = true;
      }
      if (file.includes('mobile') || file.includes('playstore') || file.includes('testflight') || file.includes('export-appstore-ipa')) {
        storeDceRequired = true;
      }
      continue;
    }

    if (file.startsWith('extension/')) {
      extensionChanged = true;
      clientChanged = true;
      categories.add('extension');
      continue;
    }

    if (file.startsWith('docker/pttbbs/')) {
      dockerBbsChanged = true;
      dockerWebChanged = true;
      dockerFilesChanged = true;
      nestRelevantChanged = true;
      categories.add('docker_bbs');
      continue;
    }

    if (file.startsWith('scripts/')) {
      scriptsChanged = true;
      categories.add('scripts');
      const testOnlyScript = isTestOnlyFile(file);
      if (file.includes('verify-ui-snapshot') || file.includes('build-ui-golden') || file.startsWith('scripts/fixtures/ui-golden/')) {
        uiChanged = true;
        allScreenshots = true;
      }
      if (file.includes('verify-fullstack-bbs')) {
        dockerBbsChanged = true;
        nestRelevantChanged = true;
      }
      if (file.includes('pttweb.integration')) {
        dockerWebChanged = true;
        categories.add('docker_bbs');
      }
      if (!testOnlyScript && file.includes('verify-ios-sim')) {
        nativeIosChanged = true;
      }
      if (!testOnlyScript && (file.includes('native-smoke-bundle') || file.includes('ptt-test-site') || file.includes('mock-pttbbs-tcp'))) {
        nativeIosChanged = true;
        nativeAndroidChanged = true;
        nativeTestSiteChanged = true;
        if (file.includes('ptt-test-site')) {
          dockerWebChanged = true;
          nestRelevantChanged = true;
        }
      }
      if (!testOnlyScript && file.includes('extension')) {
        extensionChanged = true;
        clientChanged = true;
        categories.add('extension');
      }
      if (!testOnlyScript && file.includes('verify-android-emu')) {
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
        nativeIosTestSiteChanged = true;
      }
      if (/Billing/i.test(file)) {
        billingChanged = true;
        humanOnlyNotes.add('iOS StoreKit billing changed — verify sandbox purchase on TestFlight/Xcode.');
      }
      if (/Http|Media|UrlGuards/i.test(file)) {
        nativeHttpsOrSaveImageChanged = true;
        if (/Http|UrlGuards/i.test(file)) nativeIosTestSiteChanged = true;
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
        nativeAndroidTestSiteChanged = true;
      }
      if (/Billing/i.test(file)) {
        billingChanged = true;
        humanOnlyNotes.add('Android Play Billing changed — verify on Internal Testing track when payments profile exists.');
      }
      if (/Http|Media|UrlGuards|network_security/i.test(file)) {
        nativeHttpsOrSaveImageChanged = true;
        if (/Http|UrlGuards|network_security/i.test(file)) nativeAndroidTestSiteChanged = true;
      }
      if (/DebugLoopback/i.test(file) || file === 'android/app/src/debug/AndroidManifest.xml') {
        nativeAndroidTestSiteChanged = true;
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
      if (file === 'vite.config.ts' || file === 'index.html') {
        extensionChanged = true;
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
        dockerWebChanged = true;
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
      if (!isTestOnlyFile(file) && /(?:pttParserCore|pttHtmlParser|polling)/i.test(file)) {
        dockerWebChanged = true;
      }
      if (!isTestOnlyFile(file) && (/(?:^|\/|\b)nest/i.test(file) || /(?:^|\/)rating/i.test(file) || /(?:Nest|Rating)/.test(file))) {
        nestRelevantChanged = true;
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
        nestRelevantChanged = true;
        categories.add('docker_bbs');
        continue;
      }

      if (!testOnly && (/(?:^|\/)nest/i.test(file) || /(?:^|\/)rating/i.test(file) || /(?:Nest|Rating)/.test(file))) {
        nestRelevantChanged = true;
      }

      if (!testOnly && EXTENSION_SEAM_FILES.has(file)) {
        extensionChanged = true;
        categories.add('extension');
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
        if (!testOnly && (/extension/i.test(file) || file === 'src/native/pttNative.ts')) {
          extensionChanged = true;
          storeDceRequired = true;
          categories.add('extension');
        }
        if (!testOnly) {
          bbsChecklistRequired = true;
          nativeHttpsOrSaveImageChanged = true;
          nativeTestSiteChanged = true;
        }
        continue;
      }

      if (file === 'src/lib/nativeSmoke.ts') {
        nativeSharedChanged = true;
        nativeTestSiteChanged = true;
        nestRelevantChanged = true;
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
            dockerWebChanged = true;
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
            if (file.includes('pttHtmlParser')) dockerWebChanged = true;
          }
          if (file.includes('bbsAccountState') || file.includes('bbsSessionProxy') || file.includes('bbsDailyLogin') || file.includes('bbsCooldown')) {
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
    categorySeedsCheckRequired = true;
    codeChanged = true;
    clientChanged = true;
    serverChanged = true;
    uiChanged = true;
    nativeIosChanged = true;
    nativeAndroidChanged = true;
    dockerBbsChanged = true;
    dockerWebChanged = true;
    nativeTestSiteChanged = true;
    extensionChanged = true;
    storeDceRequired = true;
    perfChanged = true;
    allScreenshots = true;
  }

  const includeNest = tier === 'release' || nestRelevantChanged;
  const dockerStartCmd = (profile) => {
    const suffix = profile === 'classic' ? '' : `:${profile}`;
    const base = dockerFilesChanged ? `npm run bbs:docker:build${suffix}` : `npm run bbs:docker:up${suffix}`;
    return profile === 'nest' ? base : `PTTBBS_PROFILE=classic ${base}`;
  };
  const checkBundleDir = (dir, pattern, label) =>
    `test -f ${dir}/index.html && (rc=0; grep -rqE "${pattern}" ${dir} || rc=$?; if [ "$rc" -eq 0 ]; then echo "${label} leaked into ${dir}/" >&2; exit 1; elif [ "$rc" -ne 1 ]; then echo "${label} scan failed (grep exit $rc)" >&2; exit "$rc"; fi)`;
  const checkDistBundle = (pattern, label) => checkBundleDir('dist', pattern, label);
  const extLeakPattern =
    'minptt_ext_bbs_ws_lock|minptt_ext_dnr_over18_lock|ALREADY_CONNECTED_IN_OTHER_TAB|declarativeNetRequest|globalThis\\\\.chrome|\\\\.permissions|https://\\\\*/\\\\*|未授與網站存取權限|選用 HTTPS|擴充功能明文|不會永久儲存密碼';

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

  if (categorySeedsCheckRequired) {
    addCheck({
      id: 'category-seeds-fresh',
      label: 'Hot-board category seeds freshness (<= 1d from UTC midnight)',
      cmd: 'npm run categories:sync -- --check-age 1',
      reason: 'release gate requires fresh category seeds',
      tier: 'release',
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

  const hasWebBuild =
    tier !== 'quick' && (clientChanged || serverChanged || workflowChanged || versionChanged || extensionChanged);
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

  // Run `verify-extension --require-dist --dist-only` before `build-mobile` overwrites `dist/` so
  // reverse DCE inspects only the fresh Web PWA bundle (`store-dce` checks Play Store / App Store /
  // Mobile, and `verify-ui` scans fresh `dist-demo/` right after building it).
  if (tier !== 'quick' && extensionChanged) {
    addCheck({
      id: 'verify-extension',
      label: 'Build & offline Chrome MV3 extension verification',
      cmd: 'MINPTT_SKIP_TSC=1 npm run build:extension && node scripts/verify-extension.mjs --require-dist --dist-only',
      reason: 'extension/adapter/seam/vite/index.html modified or release tier',
      requires: 'chrome',
      tier: 'pr',
    });
  }

  // Run full-stack Chrome CDP + Docker pttbbs right after build-web-server/perf while dist/
  // still holds the Web PWA bundle (before build-mobile overwrites dist/ with VITE_MOBILE_BUILD=1).
  if (tier !== 'quick' && dockerBbsChanged) {
    const fullstackSkip = hasWebBuild ? ' --skip-build' : '';
    addCheck({
      id: 'bbs-docker-fullstack-classic',
      label: 'Full-stack Chrome CDP + Docker pttbbs E2E (classic)',
      cmd: `trap 'npm run bbs:docker:down >/dev/null 2>&1 || true' EXIT; rm -rf artifacts/fullstack-bbs/classic && ${dockerStartCmd('classic')} && PTT_DOCKER_BBS_TEST=1 PTT_DOCKER_BBS_PROFILE=classic MINPTT_SKIP_TSC=1 node scripts/verify-fullstack-bbs.mjs --out-dir artifacts/fullstack-bbs/classic${fullstackSkip}`,
      reason: 'BBS/composer/terminal/docker/pttbbs path modified',
      requires: ['docker', 'chrome'],
      dockerProfile: 'classic',
      tier: 'pr',
    });
    if (includeNest) {
      addCheck({
        id: 'bbs-docker-fullstack-nest',
        label: 'Full-stack Chrome CDP + Docker pttbbs E2E (CONFIG_NEST)',
        cmd: `trap 'npm run bbs:docker:down >/dev/null 2>&1 || true' EXIT; rm -rf artifacts/fullstack-bbs/nest && ${dockerStartCmd('nest')} && PTT_DOCKER_BBS_TEST=1 PTT_DOCKER_BBS_PROFILE=nest MINPTT_SKIP_TSC=1 node scripts/verify-fullstack-bbs.mjs --out-dir artifacts/fullstack-bbs/nest${fullstackSkip}`,
        reason: 'Nest/rating/docker/fullstack path modified',
        requires: ['docker', 'chrome'],
        dockerProfile: 'nest',
        tier: 'pr',
      });
    }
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
    const storePattern = 'api\\\\.github\\\\.com|latest-release\\\\.json|AppUpdateHost|MINPTT_NATIVE_SMOKE_';
    addCheck({
      id: 'store-dce',
      label: 'Play Store & App Store self-update DCE & smoke-leak check',
      cmd: `MINPTT_SKIP_TSC=1 npm run build:mobile:playstore && ${checkDistBundle(storePattern, 'Play Store self-update/smoke')} && ${checkDistBundle(extLeakPattern, 'Play Store extension')} && MINPTT_SKIP_TSC=1 npm run build:mobile:appstore && ${checkDistBundle(storePattern, 'App Store self-update/smoke')} && ${checkDistBundle(extLeakPattern, 'App Store extension')} && MINPTT_SKIP_TSC=1 npm run build:mobile && ${checkDistBundle('MINPTT_NATIVE_SMOKE_', 'Mobile smoke harness')} && ${checkDistBundle(extLeakPattern, 'Mobile extension')}`,
      reason: 'update/store/vite/App/workflow modified',
      tier: 'pr',
    });
  }

  if (tier !== 'quick' && uiChanged) {
    const demoDceSuffix =
      extensionChanged || storeDceRequired
        ? ` && ${checkBundleDir('dist-demo', extLeakPattern, 'Demo extension')}`
        : '';
    addCheck({
      id: 'verify-ui',
      label: 'Offline Chrome CDP UI snapshot & Tier 0 telemetry',
      cmd: `MINPTT_SKIP_TSC=1 npm run verify:ui${demoDceSuffix}`,
      reason: 'UI/CSS/parser/fixture modified',
      requires: 'chrome',
      tier: 'pr',
    });
    addCheck({
      id: 'ui-triage',
      label: 'Tier 1 zero-token PNG anomaly & diff triage',
      cmd: 'node scripts/ai-ui-triage.mjs --dir artifacts/ui-verify --telemetry artifacts/ui-verify/telemetry.json --out artifacts/ui-triage --strict',
      reason: 'triage verify:ui screenshots into compact contact sheets',
      requires: 'chrome',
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
      requires: 'android',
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
      requires: 'xcode',
      tier: 'pr',
    });
  }

  if (tier !== 'quick' && dockerBbsChanged) {
    addCheck({
      id: 'bbs-docker-classic',
      label: 'Real Docker pttbbs E2E (classic profile)',
      cmd: `trap 'npm run bbs:docker:down >/dev/null 2>&1 || true' EXIT; ${dockerStartCmd('classic')} && PTT_DOCKER_BBS_PROFILE=classic npm run test:bbs:docker`,
      reason: 'BBS/composer/terminal/docker/pttbbs path modified',
      requires: 'docker',
      dockerProfile: 'classic',
      tier: 'pr',
    });
    if (includeNest) {
      addCheck({
        id: 'bbs-docker-nest',
        label: 'Real Docker pttbbs E2E (CONFIG_NEST profile)',
        cmd: `trap 'npm run bbs:docker:down >/dev/null 2>&1 || true' EXIT; ${dockerStartCmd('nest')} && npm run test:bbs:docker:nest`,
        reason: 'Nest/rating/docker/fullstack path modified',
        requires: 'docker',
        dockerProfile: 'nest',
        tier: 'pr',
      });
    }
  }

  if (tier !== 'quick' && dockerWebChanged) {
    addCheck({
      id: 'bbs-docker-web',
      label: 'Real Docker pttbbs + boardd + pttweb E2E (classic)',
      cmd: `trap 'npm run bbs:docker:down >/dev/null 2>&1 || true' EXIT; ${dockerStartCmd('web')} && PTT_DOCKER_BBS_PROFILE=classic npm run test:bbs:docker:web`,
      reason: 'pttweb/HTTP parser/polling/docker path modified',
      requires: 'docker',
      dockerProfile: 'web',
      tier: 'pr',
    });
  }

  const runAndroidTestSite =
    tier !== 'quick' &&
    (tier === 'release' ||
      nativeTestSiteChanged ||
      nativeAndroidTestSiteChanged ||
      ((nativeAndroidChanged || nativeSharedChanged) && (dockerBbsChanged || dockerWebChanged)));
  if (runAndroidTestSite) {
    addCheck({
      id: 'verify-android-docker-web',
      label: 'Android Emulator test-site E2E (pttbbs + boardd + pttweb)',
      cmd: `trap 'npm run bbs:docker:down >/dev/null 2>&1 || true' EXIT; rm -rf artifacts/verify-android-docker/web && ${dockerStartCmd('web')} && PTT_DOCKER_BBS_PROFILE=classic MINPTT_SKIP_TSC=1 node scripts/verify-android-emu.mjs --docker-bbs --profile classic --with-web --skip-typecheck --out-dir artifacts/verify-android-docker/web`,
      reason: 'release gate or native Android bridge + test-site path modified',
      requires: ['android', 'docker'],
      dockerProfile: 'web',
      tier: tier === 'release' ? 'release' : 'pr',
    });
    if (includeNest) {
      addCheck({
        id: 'verify-android-docker-nest',
        label: 'Android Emulator test-site E2E (CONFIG_NEST)',
        cmd: `trap 'npm run bbs:docker:down >/dev/null 2>&1 || true' EXIT; rm -rf artifacts/verify-android-docker/nest && ${dockerStartCmd('nest')} && MINPTT_SKIP_TSC=1 node scripts/verify-android-emu.mjs --docker-bbs --profile nest --skip-typecheck --out-dir artifacts/verify-android-docker/nest`,
        reason: 'release gate or native Android bridge + CONFIG_NEST path modified',
        requires: ['android', 'docker'],
        dockerProfile: 'nest',
        tier: tier === 'release' ? 'release' : 'pr',
      });
    }
    addCheck({
      id: 'ui-triage-android-docker',
      label: 'Tier 1 Android test-site screenshot anomaly scan',
      cmd: 'node scripts/ai-ui-triage.mjs --dir artifacts/verify-android-docker --ignore-top-pct 0.055 --ignore-bottom-pct 0.03 --out artifacts/ui-triage-android-docker --strict',
      reason: 'scan Android test-site E2E screenshots for blank/band regressions',
      requires: ['android', 'docker'],
      tier: tier === 'release' ? 'release' : 'pr',
    });
  }

  const runIosTestSite =
    tier !== 'quick' &&
    (tier === 'release' ||
      nativeTestSiteChanged ||
      nativeIosTestSiteChanged ||
      ((nativeIosChanged || nativeSharedChanged) && (dockerBbsChanged || dockerWebChanged)));
  if (runIosTestSite) {
    addCheck({
      id: 'verify-ios-docker-web',
      label: 'iOS Simulator test-site E2E (pttbbs + boardd + pttweb)',
      cmd: `trap 'npm run bbs:docker:down >/dev/null 2>&1 || true' EXIT; rm -rf artifacts/verify-ios-docker/web && ${dockerStartCmd('web')} && PTT_DOCKER_BBS_PROFILE=classic MINPTT_SKIP_TSC=1 node scripts/verify-ios-sim.mjs --docker-bbs --profile classic --with-web --skip-typecheck --out-dir artifacts/verify-ios-docker/web`,
      reason: 'release gate or native iOS bridge + test-site path modified',
      requires: ['xcode', 'docker'],
      dockerProfile: 'web',
      tier: tier === 'release' ? 'release' : 'pr',
    });
    if (includeNest) {
      addCheck({
        id: 'verify-ios-docker-nest',
        label: 'iOS Simulator test-site E2E (CONFIG_NEST)',
        cmd: `trap 'npm run bbs:docker:down >/dev/null 2>&1 || true' EXIT; rm -rf artifacts/verify-ios-docker/nest && ${dockerStartCmd('nest')} && MINPTT_SKIP_TSC=1 node scripts/verify-ios-sim.mjs --docker-bbs --profile nest --skip-typecheck --out-dir artifacts/verify-ios-docker/nest`,
        reason: 'release gate or native iOS bridge + CONFIG_NEST path modified',
        requires: ['xcode', 'docker'],
        dockerProfile: 'nest',
        tier: tier === 'release' ? 'release' : 'pr',
      });
    }
    addCheck({
      id: 'ui-triage-ios-docker',
      label: 'Tier 1 iOS test-site screenshot anomaly scan',
      cmd: 'node scripts/ai-ui-triage.mjs --dir artifacts/verify-ios-docker --ignore-top-pct 0.06 --ignore-bottom-pct 0.035 --out artifacts/ui-triage-ios-docker --strict',
      reason: 'scan iOS test-site E2E screenshots for blank/band regressions',
      requires: ['xcode', 'docker'],
      tier: tier === 'release' ? 'release' : 'pr',
    });
  }

  if (tier === 'release') {
    humanOnlyNotes.add('Complete independent adversarial review (`.agents/skills/adversarial-review/SKILL.md`) over `<prev-tag>..HEAD` until `0 P0 · 0 P1 · 0 actionable P2`.');
    humanOnlyNotes.add('Push `main` first and confirm a passing pinned `push`/`workflow_dispatch` `.github/workflows/bbs-e2e.yml` (`profile=all`) run on the exact `HEAD` SHA before pushing the `v*` tag.');
    humanOnlyNotes.add('Complete TestFlight / Google Play Internal upgrade smoke & manual store console submission (`docs/manual-qa.md`).');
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
    dockerFilesChanged,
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
