/**
 * Build-time Chrome MV3 extension environment helpers.
 *
 * Kept intentionally separate from `src/native/pttNative.ts` so:
 * 1. Existing Vitest suites mocking `../native/pttNative` without `importOriginal`
 *    continue to work untouched.
 * 2. Callers gate extension-only branches with `CAN_RUN_EXTENSION_BUILD && isExtensionApp()`
 *    and non-extension branches with `!IS_EXTENSION_BUILD && !isExtensionApp()`, matching
 *    `src/lib/demoMode.ts`, so Vite/Rollup constant-folds and dead-code-eliminates all
 *    extension-only code from Web, Demo, iOS, Android, Play Store, and App Store builds
 *    (and drops PWA/relay code from `dist-extension/`).
 */

export const EXTENSION_LINK_PREVIEW_ORIGIN = 'https://*/*';

/** Compile-time constant: `true` strictly in `VITE_EXTENSION_BUILD=1` builds. */
export const IS_EXTENSION_BUILD: boolean = import.meta.env.VITE_EXTENSION_BUILD === '1';

/** Compile-time gate: `true` in extension builds or Vitest (DCEs extension code in all other prod builds). */
export const CAN_RUN_EXTENSION_BUILD: boolean =
  IS_EXTENSION_BUILD || import.meta.env.MODE === 'test';

interface ChromePermissionsApi {
  contains(permissions: { origins: string[] }): Promise<boolean>;
  request(permissions: { origins: string[] }): Promise<boolean>;
}

interface ChromeRuntimeLike {
  permissions?: ChromePermissionsApi;
}

function getChromePermissions(): ChromePermissionsApi | null {
  if (!CAN_RUN_EXTENSION_BUILD) return null;
  const g = globalThis as typeof globalThis & { chrome?: ChromeRuntimeLike };
  const perms = g.chrome?.permissions;
  if (!perms || typeof perms.contains !== 'function' || typeof perms.request !== 'function') {
    return null;
  }
  return perms;
}

let extensionOverrideForTests: boolean | null = null;

/** Test-only hook to simulate `VITE_EXTENSION_BUILD=1` without mutating `import.meta.env`. */
export function setExtensionModeOverrideForTests(override: boolean | null): void {
  extensionOverrideForTests = override;
}

/**
 * Returns `true` strictly inside the Chrome MV3 extension build (`VITE_EXTENSION_BUILD=1`).
 * Never returns `true` in Capacitor native apps or Web/PWA/Demo builds.
 */
export function isExtensionApp(): boolean {
  if (import.meta.env.MODE === 'test' && extensionOverrideForTests !== null) {
    return extensionOverrideForTests;
  }
  return IS_EXTENSION_BUILD;
}

export async function hasExtensionLinkPreviewPermission(): Promise<boolean> {
  if (!CAN_RUN_EXTENSION_BUILD || !isExtensionApp()) return false;
  const perms = getChromePermissions();
  if (!perms) return false;
  try {
    return Boolean(await perms.contains({ origins: [EXTENSION_LINK_PREVIEW_ORIGIN] }));
  } catch {
    return false;
  }
}

/**
 * Requests the optional all-HTTPS host permission inside a user gesture so the Chrome
 * extension can fetch link preview metadata on demand. Returns `false` if denied or unavailable.
 */
export async function requestExtensionLinkPreviewPermission(): Promise<boolean> {
  if (!CAN_RUN_EXTENSION_BUILD || !isExtensionApp()) return false;
  const perms = getChromePermissions();
  if (!perms) return false;
  try {
    return Boolean(await perms.request({ origins: [EXTENSION_LINK_PREVIEW_ORIGIN] }));
  } catch {
    return false;
  }
}
