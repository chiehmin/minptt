import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';

const PTT_WSS_ENDPOINT = 'wss://ws.ptt.cc/bbs';
const PTT_REQUIRED_ORIGIN = 'https://term.ptt.cc';
const MAX_WS_PAYLOAD = 256 * 1024;
const MAX_UPSTREAM_WS_PAYLOAD = 1024 * 1024;
const MAX_BUFFERED_BYTES = 1024 * 1024;
const MAX_CONCURRENT_SESSIONS = 20;
const MAX_SESSIONS_PER_IP = 8;
const UPGRADE_RATE_WINDOW_MS = 60_000;
const MAX_UPGRADES_PER_IP_PER_WINDOW = 30;
const CLOSE_TERMINATE_GRACE_MS = 1_500;
const MAX_TRACKED_RATE_IPS = 1_000;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function getClientIp(request: IncomingMessage): string {
  return request.socket?.remoteAddress || 'unknown';
}

function scheduleForceTerminate(ws: WebSocket): void {
  const timer = setTimeout(() => {
    if (ws.readyState !== WebSocket.CLOSED) {
      try {
        ws.terminate();
      } catch {
        // ignore termination errors
      }
    }
  }, CLOSE_TERMINATE_GRACE_MS);
  timer.unref();
}

function getConfiguredAllowedOrigins(): Set<string> {
  const raw = process.env.ALLOWED_ORIGINS || '';
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, '').toLowerCase())
      .filter(Boolean),
  );
}

export function isAllowedWsOrigin(request: IncomingMessage): boolean {
  const originHeader = request.headers.origin;
  if (!originHeader || typeof originHeader !== 'string') {
    return false;
  }

  let originUrl: URL;
  try {
    originUrl = new URL(originHeader);
  } catch {
    return false;
  }

  const allowedOrigins = getConfiguredAllowedOrigins();
  if (allowedOrigins.has('*') || allowedOrigins.has(originUrl.origin.toLowerCase())) {
    return true;
  }

  const hostHeader = request.headers.host;
  if (!hostHeader) {
    return false;
  }

  if (originUrl.host.toLowerCase() === hostHeader.toLowerCase()) {
    return true;
  }

  // Allow Vite dev proxy (e.g. http://localhost:5173 -> 127.0.0.1:3001) outside production
  if (process.env.NODE_ENV !== 'production') {
    const reqHostname = hostHeader.replace(/:\d+$/, '').toLowerCase();
    const originHostname = originUrl.hostname.toLowerCase();
    if (
      originHostname === reqHostname ||
      (LOOPBACK_HOSTS.has(originHostname) && LOOPBACK_HOSTS.has(reqHostname))
    ) {
      return true;
    }
  }

  return false;
}

export function normalizeClientPayload(data: RawData): Buffer {
  if (Array.isArray(data)) {
    return Buffer.concat(data);
  }
  if (Buffer.isBuffer(data)) {
    return data;
  }
  return Buffer.from(data);
}

export function sanitizeUpstreamCloseCode(code: number): number {
  if (code === 1000 || (code >= 3000 && code <= 4999)) {
    return code;
  }
  return 1000;
}

function rejectUpgrade(socket: Duplex, statusCode: number, statusText: string): void {
  try {
    socket.write(`HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\n\r\n`);
  } catch {
    // ignore write errors on closing sockets
  }
  socket.destroy();
}

export interface AttachPttWsRelayOptions {
  /**
   * Test-only loopback upstream override (e.g. `ws://127.0.0.1:<port>/bbs`).
   * Never wired from env or production callers; rejected outside loopback.
   */
  upstreamUrlForTests?: string;
}

/**
 * Pure zero-logging binary WebSocket relay between MinPtt PWA and wss://ws.ptt.cc/bbs.
 * Injects the required Origin header that browsers cannot set natively.
 */
export function attachPttWsRelay(server: HttpServer, opts?: AttachPttWsRelayOptions): void {
  let upstreamEndpoint = PTT_WSS_ENDPOINT;
  if (opts?.upstreamUrlForTests) {
    const parsed = new URL(opts.upstreamUrlForTests);
    if (
      process.env.NODE_ENV !== 'test' ||
      (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') ||
      (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')
    ) {
      throw new Error('upstreamUrlForTests is restricted to loopback URLs under NODE_ENV=test');
    }
    upstreamEndpoint = parsed.toString();
  }
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD });
  let activeSessions = 0;
  const sessionsByIp = new Map<string, number>();
  const upgradeHitsByIp = new Map<string, number[]>();

  const isUpgradeRateLimited = (ip: string): boolean => {
    const now = Date.now();
    const cutoff = now - UPGRADE_RATE_WINDOW_MS;
    const prev = upgradeHitsByIp.get(ip);
    const recent = prev ? prev.filter((ts) => ts > cutoff) : [];
    if (recent.length >= MAX_UPGRADES_PER_IP_PER_WINDOW) {
      upgradeHitsByIp.set(ip, recent);
      return true;
    }
    recent.push(now);
    upgradeHitsByIp.delete(ip);
    upgradeHitsByIp.set(ip, recent);
    while (upgradeHitsByIp.size > MAX_TRACKED_RATE_IPS) {
      const oldest = upgradeHitsByIp.keys().next().value;
      if (oldest === undefined) break;
      upgradeHitsByIp.delete(oldest);
    }
    return false;
  };

  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    let url: URL;
    try {
      url = new URL(request.url || '/', 'http://localhost');
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }

    if (url.pathname !== '/api/ws/bbs') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    if (!isAllowedWsOrigin(request)) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    const clientIp = getClientIp(request);
    if ((sessionsByIp.get(clientIp) ?? 0) >= MAX_SESSIONS_PER_IP || isUpgradeRateLimited(clientIp)) {
      rejectUpgrade(socket, 429, 'Too Many Requests');
      return;
    }

    if (activeSessions >= MAX_CONCURRENT_SESSIONS) {
      rejectUpgrade(socket, 503, 'Service Unavailable');
      return;
    }

    wss.handleUpgrade(request, socket, head, (clientWs) => {
      wss.emit('connection', clientWs, request);
    });
  });

  wss.on('connection', (clientWs: WebSocket, request: IncomingMessage) => {
    const clientIp = getClientIp(request);
    const ipCount = sessionsByIp.get(clientIp) ?? 0;
    if (activeSessions >= MAX_CONCURRENT_SESSIONS || ipCount >= MAX_SESSIONS_PER_IP) {
      clientWs.close(1013, 'Too many concurrent sessions');
      scheduleForceTerminate(clientWs);
      return;
    }
    activeSessions++;
    sessionsByIp.set(clientIp, ipCount + 1);

    const pendingFromClient: Array<{ data: Buffer | string; isBinary: boolean }> = [];
    let closed = false;
    let clientAlive = true;
    let upstreamAlive = true;

    const upstream = new WebSocket(upstreamEndpoint, {
      headers: {
        Origin: PTT_REQUIRED_ORIGIN,
        'User-Agent': 'Mozilla/5.0 (MinPtt Relay)',
      },
      handshakeTimeout: 10_000,
      maxPayload: MAX_UPSTREAM_WS_PAYLOAD,
    });

    const cleanup = (code = 1000, reason = '') => {
      if (closed) return;
      closed = true;
      activeSessions = Math.max(0, activeSessions - 1);
      const remainingForIp = (sessionsByIp.get(clientIp) ?? 1) - 1;
      if (remainingForIp <= 0) {
        sessionsByIp.delete(clientIp);
      } else {
        sessionsByIp.set(clientIp, remainingForIp);
      }
      clearInterval(keepAlive);
      if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) {
        try {
          upstream.close();
          scheduleForceTerminate(upstream);
        } catch {
          upstream.terminate();
        }
      }
      if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
        try {
          clientWs.close(code, reason);
          scheduleForceTerminate(clientWs);
        } catch {
          clientWs.terminate();
        }
      }
    };

    const keepAlive = setInterval(() => {
      if (clientWs.readyState === WebSocket.OPEN) {
        if (!clientAlive) {
          cleanup(1001, 'Client heartbeat timeout');
          clientWs.terminate();
          return;
        }
        clientAlive = false;
        clientWs.ping();
      }
      if (upstream.readyState === WebSocket.OPEN) {
        if (!upstreamAlive) {
          cleanup(1001, 'Upstream heartbeat timeout');
          upstream.terminate();
          return;
        }
        upstreamAlive = false;
        upstream.ping();
      }
    }, 25_000);
    keepAlive.unref();

    clientWs.on('pong', () => {
      clientAlive = true;
    });
    upstream.on('pong', () => {
      upstreamAlive = true;
    });

    upstream.on('open', () => {
      upstreamAlive = true;
      for (const msg of pendingFromClient) {
        if (upstream.readyState === WebSocket.OPEN) {
          upstream.send(msg.data, { binary: msg.isBinary });
        }
      }
      pendingFromClient.length = 0;
    });

    upstream.on('message', (data, isBinary) => {
      upstreamAlive = true;
      if (clientWs.readyState === WebSocket.OPEN) {
        if (clientWs.bufferedAmount > MAX_BUFFERED_BYTES) {
          cleanup(1008, 'Client backpressure limit exceeded');
          return;
        }
        clientWs.send(data, { binary: isBinary });
      }
    });

    upstream.on('close', (code) => {
      cleanup(sanitizeUpstreamCloseCode(code), 'PTT upstream closed');
    });

    upstream.on('error', () => {
      cleanup(1011, 'PTT upstream connection error');
    });

    clientWs.on('message', (data, isBinary) => {
      clientAlive = true;
      const payload = normalizeClientPayload(data);
      if (upstream.readyState === WebSocket.OPEN) {
        if (upstream.bufferedAmount > MAX_BUFFERED_BYTES) {
          cleanup(1008, 'Upstream backpressure limit exceeded');
          return;
        }
        upstream.send(payload, { binary: isBinary });
      } else if (upstream.readyState === WebSocket.CONNECTING && pendingFromClient.length < 32) {
        pendingFromClient.push({ data: payload, isBinary });
      }
    });

    clientWs.on('close', () => cleanup(1000, 'Client closed'));
    clientWs.on('error', () => cleanup(1011, 'Client error'));
  });
}
