// Single-source-of-truth version synchronizer for MinPtt.
//
// Usage:
//   node scripts/sync-version.mjs                        # Sync package.json version to Android & iOS
//   node scripts/sync-version.mjs 0.2.0                  # Bump package.json to 0.2.0 and sync everywhere
//   node scripts/sync-version.mjs --check                # Exit non-zero if tracked version files drifted
//   node scripts/sync-version.mjs --ios-only 0.1.0 --build-number 42
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER_RE = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const ANDROID_GRADLE = 'android/app/build.gradle';
const IOS_PBXPROJ = 'ios/App/App.xcodeproj/project.pbxproj';

const FALLBACK_VERSION_TARGETS = [
  {
    file: 'src/components/Settings/SettingsPanel.tsx',
    label: 'APP_VERSION fallback',
    pattern: /(const APP_VERSION = import\.meta\.env\.VITE_APP_VERSION \|\| ')([^']+)(';)/g,
  },
  {
    file: 'src/lib/update/config.ts',
    label: 'DEFAULT_FALLBACK_VERSION',
    pattern: /(const DEFAULT_FALLBACK_VERSION = ')([^']+)(';)/g,
  },
  {
    file: 'src/lib/analytics/config.ts',
    label: 'DEFAULT_FALLBACK_VERSION',
    pattern: /(const DEFAULT_FALLBACK_VERSION = ')([^']+)(';)/g,
  },
  {
    file: 'vite.config.ts',
    label: 'pkgVersion fallback',
    pattern: /(String\(pkgVersion \|\| ')([^']+)('\))/g,
  },
  {
    file: 'scripts/build-site.mjs',
    label: 'JSON-LD / landing fallback version',
    pattern: /(String\((?:pkg\.)?version \|\| ')([^']+)('\))/g,
  },
];

function readJson(rel) {
  return JSON.parse(readFileSync(join(root, rel), 'utf8'));
}

function writeJson(rel, obj) {
  writeFileSync(join(root, rel), `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}

function parseArgs(argv) {
  let check = false;
  let iosOnly = false;
  let buildNumber = null;
  let explicitVersion = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check') check = true;
    else if (arg === '--ios-only') iosOnly = true;
    else if (arg === '--build-number' && i + 1 < argv.length) buildNumber = argv[++i];
    else if (!arg.startsWith('-') && !explicitVersion) explicitVersion = arg;
  }
  return { check, iosOnly, buildNumber, explicitVersion };
}

function toIosMarketingVersion(semver) {
  return semver.split(/[-+]/)[0];
}

const { check, iosOnly, buildNumber, explicitVersion } = parseArgs(process.argv.slice(2));
const rootPkg = readJson('package.json');
let targetVersion = rootPkg.version;

if (explicitVersion) {
  const m = SEMVER_RE.exec(explicitVersion.trim());
  if (!m) {
    console.error(`Invalid semver version: "${explicitVersion}"`);
    process.exit(1);
  }
  targetVersion = m[1];
}

if (!targetVersion || !SEMVER_RE.test(targetVersion)) {
  console.error(`Invalid root package.json version: "${targetVersion}"`);
  process.exit(1);
}

const iosMarketingVersion = toIosMarketingVersion(targetVersion);
const drifts = [];
const updated = [];

if (!iosOnly) {
  if (rootPkg.version !== targetVersion) {
    if (check) drifts.push(`package.json: ${rootPkg.version} !== ${targetVersion}`);
    else {
      rootPkg.version = targetVersion;
      writeJson('package.json', rootPkg);
      updated.push('package.json');
    }
  }

  const lock = readJson('package-lock.json');
  let lockChanged = false;
  if (lock.version !== targetVersion) {
    if (check) drifts.push(`package-lock.json (root): ${lock.version} !== ${targetVersion}`);
    else {
      lock.version = targetVersion;
      lockChanged = true;
    }
  }
  if (lock.packages?.[''] && lock.packages[''].version !== targetVersion) {
    if (check) drifts.push(`package-lock.json (packages[""]): ${lock.packages[''].version} !== ${targetVersion}`);
    else {
      lock.packages[''].version = targetVersion;
      lockChanged = true;
    }
  }
  if (lockChanged) {
    writeJson('package-lock.json', lock);
    updated.push('package-lock.json');
  }

  const gradleAbs = join(root, ANDROID_GRADLE);
  const gradleOriginal = readFileSync(gradleAbs, 'utf8');
  const gradleMatches = [...gradleOriginal.matchAll(/def fallbackPackageVersion = "([^"]+)"/g)];
  if (gradleMatches.length === 0) {
    console.error(`No fallbackPackageVersion found in ${ANDROID_GRADLE}`);
    process.exit(1);
  }
  for (const m of gradleMatches) {
    if (m[1] !== targetVersion && check) {
      drifts.push(`${ANDROID_GRADLE}: fallbackPackageVersion ${m[1]} !== ${targetVersion}`);
    }
  }
  if (!check) {
    const gradleNext = gradleOriginal.replace(
      /def fallbackPackageVersion = "[^"]+"/g,
      `def fallbackPackageVersion = "${targetVersion}"`,
    );
    if (gradleNext !== gradleOriginal) {
      writeFileSync(gradleAbs, gradleNext, 'utf8');
      updated.push(ANDROID_GRADLE);
    }
  }

  for (const target of FALLBACK_VERSION_TARGETS) {
    const abs = join(root, target.file);
    const original = readFileSync(abs, 'utf8');
    const matches = [...original.matchAll(target.pattern)];
    if (matches.length === 0) {
      console.error(`No ${target.label} found in ${target.file}`);
      process.exit(1);
    }
    for (const m of matches) {
      if (m[2] !== targetVersion && check) {
        drifts.push(`${target.file}: ${target.label} ${m[2]} !== ${targetVersion}`);
      }
    }
    if (!check) {
      const next = original.replace(target.pattern, `$1${targetVersion}$3`);
      if (next !== original) {
        writeFileSync(abs, next, 'utf8');
        updated.push(target.file);
      }
    }
  }
}

const pbxAbs = join(root, IOS_PBXPROJ);
const pbxOriginal = readFileSync(pbxAbs, 'utf8');
let pbxNext = pbxOriginal;
const marketingMatches = [...pbxOriginal.matchAll(/MARKETING_VERSION = "?([^";]+)"?;/g)];
if (marketingMatches.length === 0) {
  console.error(`No MARKETING_VERSION entries found in ${IOS_PBXPROJ}`);
  process.exit(1);
}
for (const m of marketingMatches) {
  if (m[1].trim() !== iosMarketingVersion && check) {
    drifts.push(`${IOS_PBXPROJ}: MARKETING_VERSION ${m[1].trim()} !== ${iosMarketingVersion}`);
  }
}
if (!check) {
  pbxNext = pbxNext.replace(
    /MARKETING_VERSION = "?[^";]+"?;/g,
    `MARKETING_VERSION = ${iosMarketingVersion};`,
  );
  if (buildNumber && /^\d+(?:\.\d+){0,2}$/.test(buildNumber)) {
    const pbxBuildNumber = buildNumber.includes('.') ? `"${buildNumber}"` : buildNumber;
    pbxNext = pbxNext.replace(
      /CURRENT_PROJECT_VERSION = "?[^";]+"?;/g,
      `CURRENT_PROJECT_VERSION = ${pbxBuildNumber};`,
    );
  }
  if (pbxNext !== pbxOriginal) {
    writeFileSync(pbxAbs, pbxNext, 'utf8');
    updated.push(IOS_PBXPROJ);
  }
}

if (check) {
  if (drifts.length > 0) {
    console.error(`Version drift detected (expected ${targetVersion} / iOS ${iosMarketingVersion}):`);
    for (const d of drifts) console.error(`  - ${d}`);
    process.exit(1);
  }
  console.log(`All version files are in sync at ${targetVersion} (iOS ${iosMarketingVersion}).`);
} else if (updated.length > 0) {
  console.log(`Synced version ${targetVersion} (iOS ${iosMarketingVersion}) to: ${updated.join(', ')}`);
} else {
  console.log(`Version already in sync at ${targetVersion} (iOS ${iosMarketingVersion}).`);
}
