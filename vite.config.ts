import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
// @ts-expect-error -- untyped local ESM helper without a .d.ts declaration
import { resolveNightlyBaseVersion } from './scripts/resolve-nightly-version.mjs';

const isMobileBuild = process.env.VITE_MOBILE_BUILD === '1';
const isDemoBuild =
  process.env.VITE_DEMO_MODE === 'true' || process.env.VITE_DEMO_MODE === '1';
const pkgJson = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8'),
);
const pkgVersion = pkgJson.version;

function normalizeBasePath(raw?: string): string {
  const trimmed = (raw || '/').trim();
  if (!trimmed || trimmed === '/') return '/';
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

function resolveAppVersion(): string {
  if (process.env.VITE_APP_VERSION) {
    return process.env.VITE_APP_VERSION.replace(/^v/i, '');
  }
  const base = String(pkgVersion || '0.5.15').replace(/^v/i, '');
  const isNightly =
    process.env.VITE_DEMO_CHANNEL === 'nightly' ||
    process.env.VITE_NIGHTLY_BUILD === 'true';
  if (isNightly) {
    const nightlyBase = resolveNightlyBaseVersion({
      version: base,
      nightlyVersion: pkgJson.nightlyVersion,
    });
    let sha = 'local';
    try {
      sha = execSync('git rev-parse --short=7 HEAD', {
        cwd: __dirname,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .toString()
        .trim();
    } catch {
      // fallback to local
    }
    return `${nightlyBase}-nightly+${sha || 'local'}`;
  }
  return base;
}

const basePath = normalizeBasePath(process.env.VITE_BASE_PATH);
const appVersion = resolveAppVersion();

// Must remain completely self-contained: Workbox serializes this function via `.toString()` into `sw.js`.
export const boardApiRuntimeCachePattern = ({
  url,
  sameOrigin = true,
}: {
  url: URL;
  sameOrigin?: boolean;
}): boolean =>
  sameOrigin &&
  url.pathname.startsWith('/api/boards/') &&
  !/\/poll\/?$/i.test(url.pathname) &&
  url.searchParams.get('refresh') !== '1' &&
  url.searchParams.get('preview') !== '1' &&
  !url.searchParams.has('_t');

export default defineConfig({
  base: basePath,
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(appVersion),
  },
  plugins: [
    react(),
    tailwindcss(),
    ...(!isMobileBuild && !isDemoBuild
      ? [
          VitePWA({
            registerType: 'autoUpdate',
            // src/main.tsx registers /sw.js only on Web production builds (never native/demo)
            injectRegister: null,
            includeManifestIcons: false,
            manifest: {
              name: 'MinPtt — 純淨無廣告 PTT',
              short_name: 'MinPtt',
              description: '零廣告、開源跨平台 PTT 瀏覽與互動 PWA（支援 Web / Android / iOS / 平板）',
              theme_color: '#0b0f17',
              background_color: '#0b0f17',
              display: 'standalone',
              orientation: 'any',
              start_url: basePath,
              scope: basePath,
              lang: 'zh-Hant-TW',
              categories: ['social', 'news', 'utilities'],
              icons: [
                {
                  src: `${basePath}icons/icon-192.png`,
                  sizes: '192x192',
                  type: 'image/png',
                  purpose: 'any',
                },
                {
                  src: `${basePath}icons/icon-512.png`,
                  sizes: '512x512',
                  type: 'image/png',
                  purpose: 'any',
                },
                {
                  src: `${basePath}icons/icon-maskable-512.png`,
                  sizes: '512x512',
                  type: 'image/png',
                  purpose: 'maskable',
                },
              ],
            },
            workbox: {
              globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
              navigateFallback: `${basePath}index.html`,
              navigateFallbackDenylist: (() => {
                const escapedBase = basePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                return [
                  /^\/api\//,
                  new RegExp(`^${escapedBase}api/`),
                  new RegExp(`^${escapedBase}sw\\.js$`),
                  new RegExp(`^${escapedBase}workbox-.*\\.js$`),
                  new RegExp(`^${escapedBase}manifest\\.webmanifest$`),
                ];
              })(),
              runtimeCaching: [
                {
                  urlPattern: boardApiRuntimeCachePattern,
                  handler: 'NetworkFirst',
                  options: {
                    cacheName: 'minptt-api-cache',
                    networkTimeoutSeconds: 6,
                    cacheableResponse: {
                      statuses: [200],
                    },
                    expiration: {
                      maxEntries: 60,
                      maxAgeSeconds: 60 * 10,
                    },
                  },
                },
              ],
            },
            devOptions: {
              enabled: false,
            },
          }),
        ]
      : []),
  ],
  build: {
    outDir: process.env.VITE_OUT_DIR || 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes('/node_modules/react/') ||
            id.includes('/node_modules/react-dom/') ||
            id.includes('/node_modules/scheduler/')
          ) {
            return 'vendor-react';
          }
          if (id.includes('/node_modules/lucide-react/')) {
            return 'vendor-icons';
          }
          if (id.includes('/node_modules/@capacitor/')) {
            return 'vendor-capacitor';
          }
          if (id.includes('/src/data/pttBoardDirectory')) {
            return 'board-directory';
          }
        },
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api/ws': {
        target: 'http://127.0.0.1:3001',
        ws: true,
        changeOrigin: true,
      },
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
});
