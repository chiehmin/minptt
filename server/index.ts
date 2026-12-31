import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import type { Server as HttpServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getArticleDetail,
  getArticlePreviewDetail,
  getBoardArticles,
  getBoardClass,
  getHotArticles,
  getHotBoards,
  pollArticlePushes,
} from './pttClient.js';
import type { HotScanMode } from '../shared/hotRank.js';
import { isPreviewableUrl } from '../shared/linkPreview.js';
import { fetchServerLinkPreview } from './linkPreview.js';
import { MediaToolsError, shortenUrlServer, uploadImageServer } from './mediaTools.js';
import { attachPttWsRelay } from './wsRelay.js';

export const MAX_SHORTEN_BODY_BYTES = 16 * 1024;
export const MAX_UPLOAD_BODY_BYTES = 15 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const TOOLS_RATE_WINDOW_MS = 60_000;
const TOOLS_MAX_REQUESTS_PER_IP = 60;
const LINK_PREVIEW_MAX_REQUESTS_PER_IP = 120;
const MAX_RATE_TRACKED_IPS = 1_000;

function createIpRateLimiter(maxRequests: number, windowMs: number): (ip: string) => boolean {
  const hitsByIp = new Map<string, number[]>();
  return (ip: string): boolean => {
    const now = Date.now();
    const cutoff = now - windowMs;
    const prev = hitsByIp.get(ip);
    const recent = prev ? prev.filter((ts) => ts > cutoff) : [];
    if (recent.length >= maxRequests) {
      hitsByIp.set(ip, recent);
      return true;
    }
    recent.push(now);
    hitsByIp.delete(ip);
    hitsByIp.set(ip, recent);
    while (hitsByIp.size > MAX_RATE_TRACKED_IPS) {
      const oldest = hitsByIp.keys().next().value;
      if (oldest === undefined) break;
      hitsByIp.delete(oldest);
    }
    return false;
  };
}

function getClientIp(env: unknown): string {
  const typed = env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  return typed?.incoming?.socket?.remoteAddress || 'local';
}

export function createApp(options?: { corsOrigin?: string }): Hono {
  const app = new Hono();

  const rawCorsOrigin = options?.corsOrigin ?? process.env.CORS_ORIGIN ?? '';
  const configuredCorsOrigins = rawCorsOrigin
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, '').toLowerCase())
    .filter(Boolean);

  const isAllowedOrigin = (origin: string, host: string | undefined): string | null => {
    if (!origin) return null;
    if (configuredCorsOrigins.includes('*')) return '*';
    const normalized = origin.replace(/\/+$/, '').toLowerCase();
    if (configuredCorsOrigins.includes(normalized)) return origin;
    if (host) {
      try {
        const parsed = new URL(origin);
        if (parsed.host.toLowerCase() === host.toLowerCase()) {
          return origin;
        }
        if (process.env.NODE_ENV !== 'production') {
          const reqHostname = host.replace(/:\d+$/, '').toLowerCase();
          const originHostname = parsed.hostname.toLowerCase();
          if (LOOPBACK_HOSTS.has(originHostname) && LOOPBACK_HOSTS.has(reqHostname)) {
            return origin;
          }
        }
      } catch {
        return null;
      }
    }
    return null;
  };

  const isToolsRateLimited = createIpRateLimiter(TOOLS_MAX_REQUESTS_PER_IP, TOOLS_RATE_WINDOW_MS);
  const isLinkPreviewRateLimited = createIpRateLimiter(
    LINK_PREVIEW_MAX_REQUESTS_PER_IP,
    TOOLS_RATE_WINDOW_MS,
  );

  app.use(
    '/api/*',
    cors({
      origin: (origin, c) => isAllowedOrigin(origin, c.req.header('host')),
      allowMethods: ['GET', 'POST', 'OPTIONS'],
    }),
  );

  // Guard POST /api/tools/* against cross-site text/plain CSRF and abusive bursts
  app.use('/api/tools/*', async (c, next) => {
    if (c.req.method === 'POST') {
      const contentType = (c.req.header('content-type') || '').split(';', 1)[0].trim().toLowerCase();
      if (contentType !== 'application/json') {
        return c.json({ error: 'Content-Type 必須為 application/json' }, 415);
      }
      const origin = c.req.header('origin');
      if (origin && !isAllowedOrigin(origin, c.req.header('host'))) {
        return c.json({ error: '禁止跨來源存取' }, 403);
      }
      if (isToolsRateLimited(getClientIp(c.env))) {
        return c.json({ error: '請求過於頻繁，請稍後再試' }, 429);
      }
    }
    await next();
  });

  app.get('/api/health', (c) => {
    return c.json({
      ok: true,
      name: 'MinPtt Relay',
      timestamp: new Date().toISOString(),
    });
  });

  const toUpstreamErrorStatus = (
    err: unknown,
    message: string,
    notFoundToken?: string,
  ): 400 | 403 | 404 | 429 | 502 | 503 => {
    if (message.includes('無效')) return 400;
    const raw =
      err && typeof err === 'object' ? (err as { status?: unknown }).status : undefined;
    if (raw === 404 || (notFoundToken && message.includes(notFoundToken))) return 404;
    if (raw === 403 || raw === 429 || raw === 503) return raw;
    if (typeof raw === 'number' && raw >= 520 && raw <= 526) return 503;
    return 502;
  };

  app.get('/api/boards/hot', async (c) => {
    try {
      const refresh = c.req.query('refresh') === '1';
      const boards = await getHotBoards(refresh);
      return c.json({ boards });
    } catch (err) {
      const message = err instanceof Error ? err.message : '無法取得熱門看板';
      return c.json({ error: message }, toUpstreamErrorStatus(err, message));
    }
  });

  app.get('/api/boards/cls/:id', async (c) => {
    try {
      const rawId = c.req.param('id');
      if (!/^\d+$/.test(rawId)) {
        return c.json({ error: '無效的分類代碼' }, 400);
      }
      const classId = Number(rawId);
      const refresh = c.req.query('refresh') === '1';
      const data = await getBoardClass(classId, refresh);
      return c.json(data);
    } catch (err) {
      const message = err instanceof Error ? err.message : '無法取得分類看板';
      return c.json({ error: message }, toUpstreamErrorStatus(err, message, '找不到'));
    }
  });

  app.get('/api/articles/hot', async (c) => {
    try {
      const rawMode = c.req.query('mode') || 'unified';
      const mode: HotScanMode =
        rawMode === 'favorites' ? 'favorites' : rawMode === 'all' ? 'all' : 'unified';
      const over18 = c.req.query('over18') !== '0';
      const refresh = c.req.query('refresh') === '1';
      const favParam = c.req.query('favorites') || '';
      const favorites = favParam
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const data = await getHotArticles({ mode, favorites, over18, refresh });
      return c.json(data);
    } catch (err) {
      const message = err instanceof Error ? err.message : '無法取得熱門文章';
      return c.json({ error: message }, toUpstreamErrorStatus(err, message));
    }
  });

  app.get('/api/boards/:board/articles', async (c) => {
    try {
      const board = c.req.param('board');
      const pageParam = c.req.query('page');
      const page = pageParam ? parseInt(pageParam, 10) : null;
      const query = c.req.query('q') || null;
      const over18 = c.req.query('over18') !== '0';
      const refresh = c.req.query('refresh') === '1';

      const data = await getBoardArticles({
        board,
        page: page && Number.isFinite(page) ? page : null,
        query,
        over18,
        refresh,
      });
      return c.json(data);
    } catch (err) {
      const message = err instanceof Error ? err.message : '無法取得看板文章';
      return c.json({ error: message }, toUpstreamErrorStatus(err, message, '找不到'));
    }
  });

  app.get('/api/boards/:board/articles/:articleId', async (c) => {
    try {
      const board = c.req.param('board');
      const articleId = c.req.param('articleId');
      const over18 = c.req.query('over18') !== '0';
      const isPreview = c.req.query('preview') === '1';
      if (isPreview) {
        const rawMaxBytes = c.req.query('maxBytes');
        const parsedMaxBytes = rawMaxBytes !== undefined ? parseInt(rawMaxBytes, 10) : NaN;
        const maxBytes = Number.isFinite(parsedMaxBytes) ? parsedMaxBytes : undefined;
        const preview = await getArticlePreviewDetail({
          board,
          articleId,
          over18,
          maxBytes,
          signal: c.req.raw.signal,
        });
        return c.json(preview);
      }
      const refresh = c.req.query('refresh') === '1';
      const rawExpected = c.req.query('expectedPushScore');
      const parsedExpected = rawExpected !== undefined ? parseInt(rawExpected, 10) : NaN;
      const expectedPushScore = Number.isFinite(parsedExpected) ? parsedExpected : undefined;

      const article = await getArticleDetail({
        board,
        articleId,
        over18,
        refresh,
        expectedPushScore,
      });
      return c.json(article);
    } catch (err) {
      const message = err instanceof Error ? err.message : '無法取得文章內容';
      return c.json({ error: message }, toUpstreamErrorStatus(err, message, '不存在'));
    }
  });

  app.get('/api/boards/:board/articles/:articleId/poll', async (c) => {
    try {
      const board = c.req.param('board');
      const articleId = c.req.param('articleId');
      const over18 = c.req.query('over18') !== '0';
      const longPoll = c.req.query('long') === '1';
      const rawWait = c.req.query('waitMs');
      const parsedWait = rawWait !== undefined ? parseInt(rawWait, 10) : NaN;
      const timeoutMs = Number.isFinite(parsedWait) ? parsedWait : undefined;
      const rawSince = c.req.query('sincePushCount');
      const parsedSince = rawSince !== undefined ? parseInt(rawSince, 10) : NaN;
      const sincePushCount =
        Number.isInteger(parsedSince) && parsedSince >= 0 ? parsedSince : undefined;

      const result = await pollArticlePushes({
        board,
        articleId,
        over18,
        longPoll,
        timeoutMs,
        sincePushCount,
        signal: c.req.raw.signal,
      });
      c.header('Cache-Control', 'no-store');
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : '無法輪詢最新推文';
      c.header('Cache-Control', 'no-store');
      return c.json({ error: message }, toUpstreamErrorStatus(err, message, '不存在'));
    }
  });

  app.get('/api/link-preview', async (c) => {
    const origin = c.req.header('origin');
    if (origin && !isAllowedOrigin(origin, c.req.header('host'))) {
      return c.json({ error: '禁止跨來源存取' }, 403);
    }
    if (isLinkPreviewRateLimited(getClientIp(c.env))) {
      return c.json({ error: '請求過於頻繁，請稍後再試' }, 429);
    }
    const rawUrl = c.req.query('url')?.trim() ?? '';
    if (!rawUrl || !isPreviewableUrl(rawUrl)) {
      return c.json({ error: '無效或不支援的網址' }, 400);
    }
    try {
      const preview = await fetchServerLinkPreview(rawUrl);
      c.header('Cache-Control', 'public, max-age=300');
      return c.json({ preview });
    } catch {
      return c.json({ preview: null });
    }
  });

  app.post(
    '/api/tools/shorten-url',
    bodyLimit({
      maxSize: MAX_SHORTEN_BODY_BYTES,
      onError: (c) => c.json({ error: '請求內容過大' }, 413),
    }),
    async (c) => {
      const body = (await c.req.json().catch(() => null)) as { url?: unknown } | null;
      if (!body || typeof body.url !== 'string') {
        return c.json({ error: '無效或不支援的網址' }, 400);
      }
      try {
        const result = await shortenUrlServer(body.url);
        return c.json(result);
      } catch (err) {
        if (err instanceof MediaToolsError) {
          return c.json({ error: err.message }, err.status);
        }
        return c.json({ error: '縮網址服務暫時無法使用，請稍後再試' }, 502);
      }
    },
  );

  app.post(
    '/api/tools/upload-image',
    bodyLimit({
      maxSize: MAX_UPLOAD_BODY_BYTES,
      onError: (c) => c.json({ error: '圖片超過 10 MB 上限' }, 413),
    }),
    async (c) => {
      const body = (await c.req.json().catch(() => null)) as {
        dataBase64?: unknown;
        filename?: unknown;
        mimeType?: unknown;
      } | null;
      if (!body || typeof body.dataBase64 !== 'string' || typeof body.mimeType !== 'string') {
        return c.json({ error: '缺少必要圖片上傳參數' }, 400);
      }
      try {
        const result = await uploadImageServer({
          dataBase64: body.dataBase64,
          filename: typeof body.filename === 'string' ? body.filename : undefined,
          mimeType: body.mimeType,
        });
        return c.json(result);
      } catch (err) {
        if (err instanceof MediaToolsError) {
          return c.json({ error: err.message }, err.status);
        }
        return c.json({ error: '圖片上傳服務暫時無法使用，請稍後再試' }, 502);
      }
    },
  );

  // Serve built PWA frontend in production
  const distDir = path.resolve(process.cwd(), 'dist');
  if (process.env.NODE_ENV === 'production' && fs.existsSync(distDir)) {
    const indexPath = path.join(distDir, 'index.html');
    const cachedIndexHtml = fs.existsSync(indexPath)
      ? fs.readFileSync(indexPath, 'utf-8')
      : null;

    app.use('/sw.js', async (c, next) => {
      await next();
      c.header('Cache-Control', 'no-cache, no-store, must-revalidate');
    });
    app.use('/', async (c, next) => {
      await next();
      c.header('Cache-Control', 'no-cache');
    });
    app.use('/index.html', async (c, next) => {
      await next();
      c.header('Cache-Control', 'no-cache');
    });
    app.use('/*', serveStatic({ root: './dist' }));
    app.get('*', (c) => {
      const reqPath = c.req.path;
      if (reqPath.startsWith('/api/') || /\.(?:js|css|png|svg|ico|webmanifest|map)$/.test(reqPath)) {
        return c.notFound();
      }
      if (cachedIndexHtml === null) {
        return c.notFound();
      }
      c.header('Cache-Control', 'no-cache');
      return c.html(cachedIndexHtml);
    });
  }

  return app;
}

export const app = createApp();

const PORT = parseInt(process.env.PORT || (process.env.NODE_ENV === 'production' ? '3000' : '3001'), 10);
const HOST = process.env.HOST || '0.0.0.0';

function getLanIps(): string[] {
  const nets = os.networkInterfaces();
  const ips: string[] = [];
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family === 'IPv4' && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  return ips;
}

if (!process.env.VITEST) {
  const server = serve(
    {
      fetch: app.fetch,
      port: PORT,
      hostname: HOST,
    },
    () => {
      console.log(`\n🚀 MinPtt Server running on http://localhost:${PORT}`);
      if (process.env.NODE_ENV === 'production') {
        for (const ip of getLanIps()) {
          console.log(`📱 LAN (手機/平板測試): http://${ip}:${PORT}`);
        }
      }
    },
  );

  const httpServer = server as unknown as HttpServer;
  attachPttWsRelay(httpServer);

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const forceTimer = setTimeout(() => process.exit(0), 5_000);
    forceTimer.unref();
    httpServer.close(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
