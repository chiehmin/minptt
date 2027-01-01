// Shared loopback-only authentic `www.ptt.cc` HTML + WebSocket-to-TCP `/bbs` test-site
// server for native iOS Simulator & Android Emulator `--docker-bbs` E2E verification.
//
// Security invariants:
// - Binds strictly to `127.0.0.1:0` (ephemeral loopback port).
// - Refuses any non-loopback `tcpHost` (can NEVER bridge to `ws.ptt.cc`).
// - Never reads `.env` or formal PTT credentials; never touches `liveGuard` lockfiles.
// - Control endpoints (`/__control/*`) require a per-run random 24-byte token header.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import NodeWebSocket, { WebSocketServer } from 'ws';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
export const DEFAULT_PTTWEB_PUSH_SECRET = 'minptt-docker-test-push-secret';

export function sha1Hex(input) {
  return createHash('sha1').update(String(input), 'utf8').digest('hex');
}

/** Exact SHA-1 channel hash from `ptt/pttweb/pushstream/stream.go` `GetPushChannel`. */
export function getPushChannelId(brdname, filename, secret = DEFAULT_PTTWEB_PUSH_SECRET) {
  return sha1Hex(`${brdname}/${filename}/${secret}`);
}

/** Exact SHA-1 payload signature from `ptt/pttweb/pushstream/stream.go` `PushNotification.Sign`. */
export function signPushNotification(brdname, filename, size, secret = DEFAULT_PTTWEB_PUSH_SECRET) {
  return sha1Hex(`${brdname}/${filename}/${size}/${secret}`);
}

export function normalizeLoopbackHost(host) {
  const trimmed = String(host || '').trim().toLowerCase();
  const unbracketed = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
  if (!LOOPBACK_HOSTS.has(unbracketed)) {
    throw new Error(`Refusing non-loopback host "${host}" in PTT test-site bridge.`);
  }
  return unbracketed;
}

export function assertLoopbackHost(host) {
  normalizeLoopbackHost(host);
}

/**
 * Validates and normalizes an optional upstream loopback `ptt/pttweb` HTTP base URL.
 * Strictly requires plain `http://` on a loopback host with no credentials and returns
 * the normalized `http://host[:port]` origin (ignoring any path/query/hash).
 */
export function normalizeLoopbackHttpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error(`Invalid upstream HTTP URL "${rawUrl}" in PTT test-site bridge.`);
  }
  if (parsed.protocol !== 'http:') {
    throw new Error(`Refusing non-http upstream URL "${rawUrl}" in PTT test-site bridge.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Refusing upstream URL with credentials in PTT test-site bridge.`);
  }
  const host = normalizeLoopbackHost(parsed.hostname);
  const formattedHost = host.includes(':') ? `[${host}]` : host;
  const port = parsed.port ? `:${parsed.port}` : '';
  return `http://${formattedHost}${port}`;
}

export async function waitForHttpReady(urlStr, timeoutMs = 15_000) {
  const origin = normalizeLoopbackHttpUrl(urlStr);
  const parsed = new URL(String(urlStr).trim());
  const probePath = parsed.pathname && parsed.pathname !== '/' ? `${parsed.pathname}${parsed.search}` : '/bbs/hotboards.html';
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise((resolveReady) => {
      const req = http.get(`${origin}${probePath}`, { timeout: 1_500 }, (res) => {
        res.resume();
        resolveReady(Boolean(res.statusCode && res.statusCode >= 200 && res.statusCode < 400));
      });
      req.on('error', () => resolveReady(false));
      req.on('timeout', () => {
        req.destroy();
        resolveReady(false);
      });
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Upstream loopback pttweb HTTP endpoint ${origin}${probePath} not reachable after ${timeoutMs}ms.`);
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderHotBoardsHtml(boards) {
  const rows = boards
    .map(
      (b) => `
    <div class="b-ent">
      <a class="board" href="/bbs/${encodeURIComponent(b.name)}/index.html">
        <div class="board-name">${escapeHtml(b.name)}</div>
        <div class="board-nuser"><span class="hl f4">${escapeHtml(b.nuserRaw ?? '1')}</span></div>
        <div class="board-class">${escapeHtml(b.className ?? 'TEST')}</div>
        <div class="board-title">&#9678;${escapeHtml(b.title ?? b.name)}</div>
      </a>
    </div>`,
    )
    .join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><title>熱門看板 - 批踢踢實業坊</title></head><body><div class="b-list-container action-bar-margin bbs-screen">${rows}</div></body></html>`;
}

export function renderOver18Html(fromPath = '/bbs/TestOver18/index.html') {
  return `<!doctype html><html><head><meta charset="utf-8"><title>批踢踢實業坊</title></head><body>
  <div class="over18-notice">
    <p>本網站已依網站內容分級規定處理</p>
    <form action="/ask/over18" method="post">
      <input type="hidden" name="from" value="${escapeHtml(fromPath)}">
      <button class="btn-big" type="submit" name="yes" value="yes">我同意，我已年滿十八歲</button>
    </form>
  </div>
</body></html>`;
}

function renderRent(board, item) {
  const nrec = item.pushRaw ? `<span class="hl f2">${escapeHtml(item.pushRaw)}</span>` : '';
  const titleHtml = item.isDeleted
    ? escapeHtml(item.title)
    : `<a href="/bbs/${encodeURIComponent(board)}/${encodeURIComponent(item.id)}.html">${escapeHtml(item.title)}</a>`;
  return `
  <div class="r-ent">
    <div class="nrec">${nrec}</div>
    <div class="title">${titleHtml}</div>
    <div class="meta">
      <div class="author">${escapeHtml(item.isDeleted ? '-' : item.author || 'tester12char')}</div>
      <div class="article-menu"></div>
      <div class="date">${escapeHtml(item.date || ' 1/01')}</div>
      <div class="mark">${escapeHtml(item.mark || '')}</div>
    </div>
  </div>`;
}

/**
 * Render a `www.ptt.cc`-format board index page. `articles` is supplied newest-first
 * and emitted oldest-first inside `.r-list-container` (matching real `www.ptt.cc`,
 * because `parseBoardPage` reverses regular articles).
 */
export function renderBoardPageHtml(board, { articles = [], pinnedArticles = [] } = {}) {
  const regularHtml = [...articles].reverse().map((a) => renderRent(board, a)).join('\n');
  const pinnedHtml =
    pinnedArticles.length > 0
      ? `<div class="r-list-sep"></div>\n${pinnedArticles.map((a) => renderRent(board, a)).join('\n')}`
      : '';
  return `<!doctype html><html><head><meta charset="utf-8"><title>看板 ${escapeHtml(board)} 文章列表 - 批踢踢實業坊</title></head><body>
  <div id="topbar"><a class="board" href="/bbs/${encodeURIComponent(board)}/index.html"><span class="board-label">看板 </span>${escapeHtml(board)}</a></div>
  <div class="btn-group btn-group-paging"><a class="btn wide" href="/bbs/${encodeURIComponent(board)}/index1.html">最舊</a><a class="btn wide disabled">‹ 上頁</a><a class="btn wide disabled">下頁 ›</a><a class="btn wide" href="/bbs/${encodeURIComponent(board)}/index.html">最新</a></div>
  <div class="r-list-container action-bar-margin bbs-screen">
    ${regularHtml}
    ${pinnedHtml}
  </div>
</body></html>`;
}

export function renderArticleHtml({
  board,
  author = 'tester12char (Tester12)',
  title,
  date = 'Fri Jan  1 12:00:00 2027',
  bodyLines = [],
  pushes = [],
  commentMode = 'legacy',
  rating = null,
}) {
  const pushesHtml = pushes
    .map(
      (p) =>
        `<div class="push"><span class="f1 hl push-tag">${escapeHtml(p.tag || '→')} </span><span class="f3 hl push-userid">${escapeHtml(p.userId)}</span><span class="f3 push-content">: ${escapeHtml(p.content)}</span><span class="push-ipdatetime"> ${escapeHtml(p.ipDatetime || '127.0.0.1 01/01 12:00')}\n</span></div>`,
    )
    .join('\n');
  const ratingHtml =
    commentMode === 'nest'
      ? `<div id="article-rating" class="article-rating" data-rating-enabled="true" data-rating-upvotes="${Number(rating?.upvotes ?? 0)}" data-rating-downvotes="${Number(rating?.downvotes ?? 0)}" data-rating-score="${Number(rating?.score ?? 0)}"></div>`
      : '';
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)} - 看板 ${escapeHtml(board)} - 批踢踢實業坊</title></head><body>
  <div id="topbar"><a class="board" href="/bbs/${encodeURIComponent(board)}/index.html"><span class="board-label">看板 </span>${escapeHtml(board)}</a></div>
  <div id="main-content" class="bbs-screen bbs-content"><div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">${escapeHtml(author)}</span></div><div class="article-metaline-right"><span class="article-meta-tag">看板</span><span class="article-meta-value">${escapeHtml(board)}</span></div><div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">${escapeHtml(title)}</span></div><div class="article-metaline"><span class="article-meta-tag">時間</span><span class="article-meta-value">${escapeHtml(date)}</span></div>${bodyLines.map(escapeHtml).join('\n')}

--
<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 127.0.0.1
</span>${ratingHtml}${pushesHtml}</div>
</body></html>`;
}

export async function waitForTcpReady(host, port, timeoutMs = 15_000) {
  const normalizedHost = normalizeLoopbackHost(host);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise((resolveReady) => {
      const sock = net.createConnection({ host: normalizedHost, port });
      sock.once('connect', () => {
        sock.destroy();
        resolveReady(true);
      });
      sock.once('error', () => {
        sock.destroy();
        resolveReady(false);
      });
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Test-site BBS TCP endpoint ${normalizedHost}:${port} not reachable after ${timeoutMs}ms.`);
}

export async function startPttTestSite(options = {}) {
  const tcpHost = normalizeLoopbackHost(options.tcpHost || '127.0.0.1');
  const tcpPort = options.tcpPort === undefined ? 3023 : Number(options.tcpPort);
  if (!Number.isInteger(tcpPort) || tcpPort < 1 || tcpPort > 65535) {
    throw new Error(`Invalid test-site TCP port: "${options.tcpPort}" (expected integer 1..65535).`);
  }
  const profile = (options.profile || 'classic').trim().toLowerCase();
  if (profile !== 'classic' && profile !== 'nest') {
    throw new Error(`Invalid test-site profile: "${options.profile}" (expected "classic" or "nest").`);
  }
  const isMock = Boolean(options.isMock);
  const upstreamOrigin = options.upstreamHttpUrl ? normalizeLoopbackHttpUrl(options.upstreamHttpUrl) : '';
  const realWeb = Boolean(upstreamOrigin);
  const pushStreamSecret = String(
    options.pushStreamSecret ?? (realWeb ? process.env.PTTWEB_PUSH_SECRET || DEFAULT_PTTWEB_PUSH_SECRET : ''),
  ).trim();
  const username = (options.username || 'tester12char').trim();
  const password = options.password || 'ptt1234';

  const token = randomBytes(24).toString('hex');
  const pinnedNotice = {
    id: 'M.1700000001.A.001',
    title: '[公告] 置底公告對照（不可誤抓）',
    author: 'SYSOP',
    date: '12/01',
    pushRaw: '',
    mark: 'M',
    isDeleted: false,
  };

  const makeInitialState = () => ({
    articleMode: '404',
    boardArticles: [],
    nestArticles: [],
    articles: {}, // `${board.toLowerCase()}:${id}` -> { title, author, date, bodyLines, pushes, commentMode, rating }
    force404Paths: [], // lowercase pathnames forced to 404 even when proxying real pttweb
    pollChannels: Object.create(null), // channelId -> { board, id, lastOffset, cacheKey }
    counters: {
      hotBoardsFetches: 0,
      classFetches: 0,
      searchFetches: 0,
      boardFetches: 0,
      articleFetches: 0,
      over18GateHits: 0,
      over18UnlockedFetches: 0,
      pollFetches: 0,
      longPollFetches: 0,
      wsConnections: 0,
    },
    wsOrigins: [],
  });
  const state = makeInitialState();
  const resetState = () => {
    const fresh = makeInitialState();
    Object.assign(state, fresh);
  };

  const activeTcp = new Set();
  const wss = new WebSocketServer({ noServer: true });
  wss.on('connection', (ws, req) => {
    state.counters.wsConnections += 1;
    state.wsOrigins.push(String(req.headers.origin || ''));
    const tcp = net.createConnection({ host: tcpHost, port: tcpPort });
    activeTcp.add(tcp);
    tcp.setNoDelay(true);
    const pending = [];
    let ready = false;

    tcp.on('connect', () => {
      ready = true;
      for (const chunk of pending.splice(0, pending.length)) tcp.write(chunk);
    });
    tcp.on('data', (chunk) => {
      if (ws.readyState === NodeWebSocket.OPEN) ws.send(chunk);
    });
    const closeWs = () => {
      activeTcp.delete(tcp);
      if (ws.readyState === NodeWebSocket.OPEN || ws.readyState === NodeWebSocket.CONNECTING) {
        ws.close();
      }
    };
    tcp.on('close', closeWs);
    tcp.on('error', closeWs);

    ws.on('message', (data) => {
      const buf = Buffer.isBuffer(data)
        ? data
        : data instanceof ArrayBuffer
          ? Buffer.from(data)
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(String(data), 'utf8');
      if (ready && !tcp.destroyed) tcp.write(buf);
      else if (!tcp.destroyed) pending.push(buf);
    });
    ws.on('close', () => {
      if (!tcp.destroyed) tcp.end();
    });
    ws.on('error', () => {
      if (!tcp.destroyed) tcp.destroy();
    });
  });

  const sendHtml = (res, status, html) => {
    res.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(html);
  };

  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Test-Site-Token',
    'Cache-Control': 'no-store',
  };

  const sendJson = (res, status, payload) => {
    res.writeHead(status, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
  };

  const readJsonBody = (req) =>
    new Promise((resolveBody, rejectBody) => {
      const chunks = [];
      let total = 0;
      req.on('data', (c) => {
        total += c.length;
        if (total > 256 * 1024) {
          rejectBody(new Error('Body too large'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        try {
          resolveBody(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
        } catch (err) {
          rejectBody(err);
        }
      });
      req.on('error', rejectBody);
    });

  const readRawBody = (req, maxBytes = 64 * 1024) =>
    new Promise((resolveBody, rejectBody) => {
      let settled = false;
      let ended = false;
      const done = (err, buf) => {
        if (settled) return;
        settled = true;
        if (err) rejectBody(err);
        else resolveBody(buf);
      };
      const tooLarge = () => {
        const err = new Error('Body too large');
        err.code = 'ERR_BODY_TOO_LARGE';
        return err;
      };
      const cl = Number.parseInt(String(req.headers['content-length'] || ''), 10);
      if (Number.isFinite(cl) && cl > maxBytes) {
        req.resume();
        done(tooLarge());
        return;
      }
      const chunks = [];
      let total = 0;
      req.on('data', (c) => {
        if (settled) return;
        total += c.length;
        if (total > maxBytes) {
          req.resume();
          done(tooLarge());
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        ended = true;
        done(null, Buffer.concat(chunks));
      });
      req.on('close', () => {
        if (!ended) done(new Error('Request aborted'));
      });
      req.on('error', (err) => done(err));
    });

  const safeDecode = (s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };

  const normalizePathKey = (rawPath) => {
    const stripped = String(rawPath || '').trim().split(/[?#]/, 1)[0];
    if (!stripped) return '';
    let decoded;
    try {
      decoded = decodeURIComponent(stripped);
    } catch {
      return '';
    }
    if (decoded.includes('\0') || decoded.includes('\\')) return '';
    const collapsed = decoded.replace(/\/{2,}/g, '/');
    return path.posix.normalize(collapsed.startsWith('/') ? collapsed : `/${collapsed}`).toLowerCase();
  };

  const matchesIfNoneMatch = (headerVal, etag) => {
    const raw = String(headerVal || '').trim();
    if (!raw) return false;
    if (raw === '*') return true;
    const stripWeak = (t) => t.trim().replace(/^W\//, '');
    const target = stripWeak(etag);
    return raw.split(',').some((part) => {
      const candidate = stripWeak(part);
      return candidate.startsWith('"') && candidate.endsWith('"') && candidate === target;
    });
  };

  const sanitizeUpstreamLocation = (rawLocation) => {
    const value = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation;
    if (!value || typeof value !== 'string') return null;
    if (value.includes('\\') || /[\r\n\0]/.test(value)) return null;
    let parsed;
    try {
      parsed = new URL(value, 'https://www.ptt.cc');
    } catch {
      return null;
    }
    if (parsed.username || parsed.password) return null;
    if (parsed.origin !== 'https://www.ptt.cc' && parsed.origin !== upstreamOrigin) return null;
    if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) return null;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  };

  const extractPollingAttrs = (html) => {
    const tagMatch = /<div\b[^>]*\bid=["']article-polling["'][^>]*>/i.exec(html);
    if (!tagMatch) return null;
    const tag = tagMatch[0];
    const pollMatch = /\bdata-pollurl=["']([^"']+)["']/i.exec(tag);
    const offsetMatch = /\bdata-offset=["'](\d+)["']/i.exec(tag);
    if (!pollMatch || !offsetMatch) return null;
    const pollUrl = pollMatch[1].replace(/&amp;/g, '&');
    const ckMatch = /(?:[?&])cacheKey=([^&]+)/i.exec(pollUrl);
    return {
      offset: Number.parseInt(offsetMatch[1], 10),
      cacheKey: ckMatch ? safeDecode(ckMatch[1]) : '',
      pollUrl,
    };
  };

  const fetchUpstream = (method, pathAndQuery, headers, bodyBuf, maxBytes = 16 * 1024 * 1024) =>
    new Promise((resolveUpstream, rejectUpstream) => {
      const target = new URL(`${upstreamOrigin}${pathAndQuery}`);
      if (target.origin !== upstreamOrigin) {
        rejectUpstream(new Error(`Refusing cross-origin upstream path: ${pathAndQuery}`));
        return;
      }
      let settled = false;
      const done = (err, val) => {
        if (settled) return;
        settled = true;
        if (err) rejectUpstream(err);
        else resolveUpstream(val);
      };
      const req = http.request(
        target,
        {
          method,
          headers,
          timeout: 12_000,
        },
        (upstreamRes) => {
          const chunks = [];
          let total = 0;
          upstreamRes.on('data', (c) => {
            if (settled) return;
            total += c.length;
            if (total > maxBytes) {
              const err = new Error('Upstream response too large');
              upstreamRes.destroy(err);
              req.destroy(err);
              done(err);
              return;
            }
            chunks.push(c);
          });
          upstreamRes.on('end', () => {
            done(null, {
              status: upstreamRes.statusCode || 502,
              headers: upstreamRes.headers,
              body: Buffer.concat(chunks),
            });
          });
          upstreamRes.on('error', (err) => done(err));
        },
      );
      req.on('error', (err) => done(err));
      req.on('timeout', () => {
        req.destroy(new Error('Upstream pttweb timeout'));
      });
      if (bodyBuf && bodyBuf.length > 0) req.write(bodyBuf);
      req.end();
    });

  const recordArticlePollingChannel = (board, id, html) => {
    if (!pushStreamSecret) return;
    const attrs = extractPollingAttrs(html);
    if (!attrs || !Number.isFinite(attrs.offset)) return;
    const channelId = getPushChannelId(board, id, pushStreamSecret);
    state.pollChannels[channelId] = {
      board,
      id,
      lastOffset: attrs.offset,
      cacheKey: attrs.cacheKey,
    };
  };

  const bumpPathCounter = (pathname, req, status) => {
    if (pathname === '/ask/over18') state.counters.over18GateHits += 1;
    else if (pathname === '/bbs/hotboards.html' || pathname === '/bbs/' || pathname === '/bbs/index.html') {
      state.counters.hotBoardsFetches += 1;
    } else if (/^\/cls\/\d+$/.test(pathname)) state.counters.classFetches += 1;
    else if (/^\/poll\//.test(pathname)) state.counters.pollFetches += 1;
    else if (/^\/bbs\/([^/]+)\/([MG]\.\d+\.A(?:\.[0-9A-Za-z]+)?)\.html$/.test(pathname)) {
      state.counters.articleFetches += 1;
    } else if (/^\/bbs\/([^/]+)\/search$/.test(pathname)) {
      state.counters.searchFetches += 1;
    } else {
      const bm = /^\/bbs\/([^/]+)\/index\d*\.html$/.exec(pathname);
      if (bm) {
        if (safeDecode(bm[1]).toLowerCase() === 'testover18' && status === 200 && /(?:^|;\s*)over18=1(?:;|$)/.test(String(req.headers.cookie || ''))) {
          state.counters.over18UnlockedFetches += 1;
        } else {
          state.counters.boardFetches += 1;
        }
      }
    }
  };

  const tokenBuf = Buffer.from(token, 'utf8');
  const isAuthorizedControl = (req) => {
    const hdr = String(req.headers['x-test-site-token'] || '');
    const hdrBuf = Buffer.from(hdr, 'utf8');
    if (hdrBuf.length !== tokenBuf.length) return false;
    return timingSafeEqual(hdrBuf, tokenBuf);
  };

  let listenPort = 0;
  const server = http.createServer(async (req, res) => {
    try {
    const rawUrl = req.url || '/';
    if (!rawUrl.startsWith('/') || rawUrl.startsWith('//') || rawUrl.includes('\\')) {
      res.writeHead(400, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      res.end('Bad Request');
      return;
    }
    const url = new URL(rawUrl, 'http://127.0.0.1');
    const pathname = url.pathname;

    if (req.method === 'OPTIONS' && pathname.startsWith('/__control/')) {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    // Redirect-guard probes (reached via PttNative.httpGet('https://www.ptt.cc/__control/redirect-*'))
    if (pathname === '/__control/redirect-evil') {
      res.writeHead(302, { Location: 'https://evil.example/pwn', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    if (pathname === '/__control/redirect-other-port') {
      const otherPort = listenPort === 9999 ? 9998 : 9999;
      res.writeHead(302, { Location: `http://127.0.0.1:${otherPort}/other`, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    if (pathname === '/__control/redirect-ptt-abs') {
      res.writeHead(302, { Location: 'https://www.ptt.cc/bbs/hotboards.html', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    if (pathname.startsWith('/__control/')) {
      if (!isAuthorizedControl(req)) {
        sendJson(res, 403, { error: 'Forbidden' });
        return;
      }
      if (pathname === '/__control/config' && req.method === 'GET') {
        sendJson(res, 200, { username, password, profile, isMock, realWeb });
        return;
      }
      if (pathname === '/__control/state' && req.method === 'GET') {
        sendJson(res, 200, {
          articleMode: state.articleMode,
          force404Paths: state.force404Paths,
          counters: state.counters,
          wsOrigins: state.wsOrigins,
          boardArticleCount: state.boardArticles.length,
        });
        return;
      }
      if (pathname === '/__control/state' && req.method === 'POST') {
        try {
          const patch = await readJsonBody(req);
          if (patch.articleMode === '404' || patch.articleMode === '200') {
            state.articleMode = patch.articleMode;
          }
          if (Array.isArray(patch.force404Paths)) {
            state.force404Paths = patch.force404Paths.map((p) => normalizePathKey(p)).filter(Boolean);
          }
          if (Array.isArray(patch.boardArticles)) state.boardArticles = patch.boardArticles;
          if (Array.isArray(patch.nestArticles)) state.nestArticles = patch.nestArticles;
          if (patch.articles && typeof patch.articles === 'object') {
            for (const [k, v] of Object.entries(patch.articles)) {
              state.articles[String(k).toLowerCase()] = v;
            }
          }
          sendJson(res, 200, { ok: true, counters: state.counters });
        } catch (err) {
          sendJson(res, 400, { error: String(err?.message || err) });
        }
        return;
      }
      if (pathname === '/__control/close-ws' && req.method === 'POST') {
        let closed = 0;
        for (const client of wss.clients) {
          closed += 1;
          try {
            client.close(1001, 'Simulated idle disconnect');
          } catch {
            // ignore
          }
        }
        sendJson(res, 200, { ok: true, closed });
        return;
      }
      sendJson(res, 404, { error: 'Unknown control endpoint' });
      return;
    }

    if (realWeb) {
      const rawPathPart = rawUrl.split(/[?#]/, 1)[0];
      if (/%2f|%5c|%00/i.test(rawPathPart)) {
        res.writeHead(400, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        res.end('Bad Request');
        return;
      }
      let decodedPath;
      try {
        decodedPath = decodeURIComponent(rawPathPart);
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        res.end('Bad Request');
        return;
      }
      if (decodedPath.includes('\0') || decodedPath.includes('\\') || decodedPath.split('/').includes('..')) {
        res.writeHead(400, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        res.end('Bad Request');
        return;
      }
      const normalizedPathKey = normalizePathKey(pathname);
      if (normalizedPathKey && state.force404Paths.includes(normalizedPathKey)) {
        bumpPathCounter(pathname, req, 404);
        sendHtml(res, 404, '<!doctype html><html><head><title>404</title></head><body>404 - Not Found.</body></html>');
        return;
      }
      if (pathname === '/v1/longpoll' && pushStreamSecret) {
        const method = req.method || 'GET';
        if (method !== 'GET' && method !== 'HEAD') {
          res.writeHead(405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        state.counters.longPollFetches += 1;
        const channelId = url.searchParams.get('id') || '';
        const entry = state.pollChannels[channelId];
        if (!entry) {
          sendJson(res, 404, { error: 'unknown channel' });
          return;
        }
        try {
          const artPath = `/bbs/${encodeURIComponent(entry.board)}/${encodeURIComponent(entry.id)}.html`;
          const live = await fetchUpstream(
            'GET',
            artPath,
            { host: 'www.ptt.cc', cookie: 'over18=1', 'accept-encoding': 'identity' },
            null,
          );
          if (live.status !== 200) {
            res.writeHead(live.status === 404 ? 404 : 502, { 'Cache-Control': 'no-store' });
            res.end();
            return;
          }
          const attrs = extractPollingAttrs(live.body.toString('utf8'));
          if (!attrs || !Number.isFinite(attrs.offset)) {
            res.writeHead(204, { 'Cache-Control': 'no-store' });
            res.end();
            return;
          }
          const etag = `"off-${attrs.offset}"`;
          const lastMod = new Date().toUTCString();
          if (matchesIfNoneMatch(req.headers['if-none-match'], etag)) {
            res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-store' });
            res.end();
            return;
          }
          entry.lastOffset = attrs.offset;
          entry.cacheKey = attrs.cacheKey || entry.cacheKey;
          const sig = signPushNotification(entry.board, entry.id, attrs.offset, pushStreamSecret);
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            ETag: etag,
            'Last-Modified': lastMod,
            'Cache-Control': 'no-store',
          });
          if (method === 'HEAD') {
            res.end();
            return;
          }
          res.end(
            JSON.stringify({
              brdname: entry.board,
              filename: entry.id,
              size: attrs.offset,
              sig,
              cacheKey: entry.cacheKey,
            }),
          );
        } catch {
          res.writeHead(502, { 'Cache-Control': 'no-store' });
          res.end('upstream error');
        }
        return;
      }
      if (
        pathname.startsWith('/bbs/') ||
        pathname.startsWith('/cls/') ||
        pathname === '/ask/over18' ||
        pathname.startsWith('/b/') ||
        pathname.startsWith('/poll/')
      ) {
        const method = req.method || 'GET';
        let reqBody = null;
        if (method === 'POST' || method === 'PUT') {
          try {
            reqBody = await readRawBody(req);
          } catch (err) {
            if (!res.destroyed && !res.headersSent) {
              if (err && err.code === 'ERR_BODY_TOO_LARGE') {
                res.writeHead(413, { 'Content-Type': 'text/plain', Connection: 'close', 'Cache-Control': 'no-store' });
                res.end('Payload Too Large');
              } else {
                res.writeHead(400, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
                res.end('Bad Request');
              }
            }
            return;
          }
        }
        const fwdHeaders = { host: 'www.ptt.cc', 'accept-encoding': 'identity' };
        for (const h of ['cookie', 'user-agent', 'accept', 'accept-language', 'content-type']) {
          if (req.headers[h] !== undefined) fwdHeaders[h] = req.headers[h];
        }
        if (reqBody !== null) fwdHeaders['content-length'] = String(reqBody.length);
        try {
          const up = await fetchUpstream(method, `${pathname}${url.search}`, fwdHeaders, reqBody);
          bumpPathCounter(pathname, req, up.status);
          if (up.status === 200) {
            const am = /^\/bbs\/([^/]+)\/([MG]\.\d+\.A(?:\.[0-9A-Za-z]+)?)\.html$/.exec(pathname);
            if (am || pathname.startsWith('/b/')) {
              const html = up.body.toString('utf8');
              const attrs = extractPollingAttrs(html);
              const pm = attrs && /^\/poll\/([^/]+)\/([MG]\.\d+\.A(?:\.[0-9A-Za-z]+)?)\.html(?:[?]|$)/.exec(attrs.pollUrl);
              if (pm) recordArticlePollingChannel(safeDecode(pm[1]), safeDecode(pm[2]), html);
              else if (am) recordArticlePollingChannel(safeDecode(am[1]), safeDecode(am[2]), html);
            }
          }
          const respHeaders = { 'Cache-Control': 'no-store' };
          for (const h of ['content-type', 'set-cookie', 'content-language']) {
            if (up.headers[h] !== undefined) respHeaders[h] = up.headers[h];
          }
          if (up.headers.location !== undefined) {
            const safeLoc = sanitizeUpstreamLocation(up.headers.location);
            if (!safeLoc) {
              res.writeHead(502, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
              res.end('Bad Gateway (disallowed upstream redirect)');
              return;
            }
            respHeaders.location = safeLoc;
          }
          res.writeHead(up.status, respHeaders);
          res.end(up.body);
        } catch {
          res.writeHead(502, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
          res.end('Bad Gateway (upstream pttweb unreachable)');
        }
        return;
      }
      sendHtml(res, 404, '<!doctype html><html><body>Not Found</body></html>');
      return;
    }

    if (pathname === '/ask/over18') {
      state.counters.over18GateHits += 1;
      sendHtml(res, 200, renderOver18Html(url.searchParams.get('from') || '/bbs/TestOver18/index.html'));
      return;
    }

    if (pathname === '/bbs/hotboards.html') {
      state.counters.hotBoardsFetches += 1;
      const boards = [
        { name: 'TestClassic', nuserRaw: '2', className: 'TEST', title: 'Classic E2E Test Board' },
        { name: 'TestOver18', nuserRaw: '1', className: 'TEST', title: 'Over-18 Gate Test Board' },
        ...(profile === 'nest'
          ? [{ name: 'TestNest', nuserRaw: '2', className: 'TEST', title: 'Nest E2E Test Board' }]
          : []),
      ];
      sendHtml(res, 200, renderHotBoardsHtml(boards));
      return;
    }

    const articleMatch = /^\/bbs\/([^/]+)\/([MG]\.\d+\.A\.[0-9A-Za-z]+)\.html$/.exec(pathname);
    if (articleMatch) {
      const board = decodeURIComponent(articleMatch[1]);
      const id = decodeURIComponent(articleMatch[2]);
      state.counters.articleFetches += 1;
      const key = `${board.toLowerCase()}:${id.toLowerCase()}`;
      const record = state.articles[key];
      if (!record || state.articleMode === '404') {
        sendHtml(res, 404, '<!doctype html><html><head><title>404</title></head><body>404 - Not Found.</body></html>');
        return;
      }
      sendHtml(res, 200, renderArticleHtml({ board, ...record }));
      return;
    }

    const boardMatch = /^\/bbs\/([^/]+)\/(?:index\d*\.html|search)$/.exec(pathname);
    if (boardMatch) {
      const board = decodeURIComponent(boardMatch[1]);
      const lower = board.toLowerCase();
      if (lower === 'testover18') {
        const cookie = String(req.headers.cookie || '');
        if (!/(?:^|;\s*)over18=1(?:;|$)/.test(cookie)) {
          res.writeHead(302, {
            Location: `/ask/over18?from=${encodeURIComponent(pathname)}`,
            'Cache-Control': 'no-store',
          });
          res.end();
          return;
        }
        state.counters.over18UnlockedFetches += 1;
        sendHtml(
          res,
          200,
          renderBoardPageHtml('TestOver18', {
            articles: [
              {
                id: 'M.1798300099.A.18A',
                title: '[測試] Over18 已通過測試',
                author: username,
                date: ' 1/01',
                pushRaw: '1',
                isDeleted: false,
              },
            ],
          }),
        );
        return;
      }
      state.counters.boardFetches += 1;
      if (lower === 'testclassic') {
        sendHtml(
          res,
          200,
          renderBoardPageHtml('TestClassic', {
            articles: state.boardArticles,
            pinnedArticles: [pinnedNotice],
          }),
        );
        return;
      }
      if (lower === 'testnest') {
        sendHtml(
          res,
          200,
          renderBoardPageHtml('TestNest', {
            articles: state.nestArticles,
            pinnedArticles: [],
          }),
        );
        return;
      }
      sendHtml(res, 200, renderBoardPageHtml(board));
      return;
    }

    if (pathname.startsWith('/v1/longpoll') || pathname.startsWith('/poll')) {
      res.writeHead(400, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      res.end('no polling session');
      return;
    }

    sendHtml(res, 404, '<!doctype html><html><body>Not Found</body></html>');
    } catch (err) {
      if (!res.headersSent) {
        const statusCode = err instanceof URIError ? 400 : 500;
        res.writeHead(statusCode, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        res.end(statusCode === 400 ? 'Bad Request' : 'Internal Server Error');
      } else {
        res.end();
      }
    }
  });

  server.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/bbs') {
        wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
        return;
      }
    } catch {
      // malformed URL -> drop socket
    }
    socket.destroy();
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  listenPort = port;

  return {
    port,
    token,
    profile,
    isMock,
    realWeb,
    upstreamOrigin,
    state,
    resetState,
    origin: `http://127.0.0.1:${port}`,
    controlBaseUrl: `http://127.0.0.1:${port}/__control`,
    close: async () => {
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      for (const tcp of activeTcp) {
        try {
          tcp.destroy();
        } catch {
          // ignore
        }
      }
      await new Promise((r) => wss.close(() => r()));
      server.closeAllConnections?.();
      await new Promise((r) => server.close(() => r()));
    },
  };
}
