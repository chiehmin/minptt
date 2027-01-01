// Shared loopback-only authentic `www.ptt.cc` HTML + WebSocket-to-TCP `/bbs` test-site
// server for native iOS Simulator & Android Emulator `--docker-bbs` E2E verification.
//
// Security invariants:
// - Binds strictly to `127.0.0.1:0` (ephemeral loopback port).
// - Refuses any non-loopback `tcpHost` (can NEVER bridge to `ws.ptt.cc`).
// - Never reads `.env` or formal PTT credentials; never touches `liveGuard` lockfiles.
// - Control endpoints (`/__control/*`) require a per-run random 24-byte token header.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import NodeWebSocket, { WebSocketServer } from 'ws';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

export function normalizeLoopbackHost(host) {
  const trimmed = String(host || '').trim().toLowerCase();
  const unbracketed = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
  if (!LOOPBACK_HOSTS.has(unbracketed)) {
    throw new Error(`Refusing non-loopback TCP host "${host}" in PTT test-site bridge.`);
  }
  return unbracketed;
}

export function assertLoopbackHost(host) {
  normalizeLoopbackHost(host);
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
    counters: {
      hotBoardsFetches: 0,
      boardFetches: 0,
      articleFetches: 0,
      over18GateHits: 0,
      over18UnlockedFetches: 0,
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
    const url = new URL(req.url || '/', 'http://127.0.0.1');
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
        sendJson(res, 200, { username, password, profile, isMock });
        return;
      }
      if (pathname === '/__control/state' && req.method === 'GET') {
        sendJson(res, 200, {
          articleMode: state.articleMode,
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
      sendJson(res, 404, { error: 'Unknown control endpoint' });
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
