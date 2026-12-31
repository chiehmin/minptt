import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { attachPttWsRelay, normalizeClientPayload, sanitizeUpstreamCloseCode } from './wsRelay.js';
import { isAllowedPttUrl } from './pttClient.js';

describe('wsRelay binary framing & close-code sanitization', () => {
  it('concatenates fragmented Buffer[] frames without corrupting bytes', () => {
    const chunk1 = Buffer.from([0x1b, 0x5b, 0x32, 0x4a]);
    const chunk2 = Buffer.from('【主功能表】', 'utf8');
    const merged = normalizeClientPayload([chunk1, chunk2]);

    expect(Buffer.isBuffer(merged)).toBe(true);
    expect(merged.equals(Buffer.concat([chunk1, chunk2]))).toBe(true);
    expect(merged.toString('utf8')).toBe('\x1b[2J【主功能表】');
  });

  it('preserves single Buffer and ArrayBuffer payloads', () => {
    const buf = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
    expect(normalizeClientPayload(buf)).toBe(buf);

    const ab = new Uint8Array([1, 2, 3, 4]).buffer;
    expect(Array.from(normalizeClientPayload(ab))).toEqual([1, 2, 3, 4]);
  });

  it('maps unsendable upstream close codes (1005, 1006, 1015) to 1000 while keeping valid app codes', () => {
    expect(sanitizeUpstreamCloseCode(1000)).toBe(1000);
    expect(sanitizeUpstreamCloseCode(1005)).toBe(1000);
    expect(sanitizeUpstreamCloseCode(1006)).toBe(1000);
    expect(sanitizeUpstreamCloseCode(1015)).toBe(1000);
    expect(sanitizeUpstreamCloseCode(3000)).toBe(3000);
    expect(sanitizeUpstreamCloseCode(4001)).toBe(4001);
    expect(sanitizeUpstreamCloseCode(5000)).toBe(1000);
  });
});

describe('pttClient redirect host allowlist', () => {
  it('allows only https://www.ptt.cc without credentials or custom ports', () => {
    expect(isAllowedPttUrl('https://www.ptt.cc/bbs/Gossiping/index.html')).toBe(true);
    expect(isAllowedPttUrl('https://www.ptt.cc/ask/over18?from=%2Fbbs%2FGossiping%2Findex.html')).toBe(true);
    expect(isAllowedPttUrl('http://www.ptt.cc/bbs/Gossiping/index.html')).toBe(false);
    expect(isAllowedPttUrl('https://evil.example.com/bbs/Gossiping/index.html')).toBe(false);
    expect(isAllowedPttUrl('https://user:pass@www.ptt.cc/bbs/Gossiping/index.html')).toBe(false);
    expect(isAllowedPttUrl('https://www.ptt.cc:8443/bbs/Gossiping/index.html')).toBe(false);
    expect(isAllowedPttUrl('not-a-url')).toBe(false);
  });
});

describe('attachPttWsRelay loopback integration', () => {
  const servers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const close = servers.pop();
      await close?.();
    }
  });

  async function startRelayPair() {
    let lastUpstreamOrigin: string | undefined;
    let lastUpstreamWs: WebSocket | null = null;
    const upstreamWss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => upstreamWss.once('listening', () => resolve()));
    upstreamWss.on('connection', (ws, req) => {
      lastUpstreamOrigin = req.headers.origin;
      lastUpstreamWs = ws;
      ws.on('message', (data, isBinary) => {
        ws.send(data, { binary: isBinary });
      });
    });
    const upstreamPort = (upstreamWss.address() as AddressInfo).port;
    const httpServer = http.createServer();
    attachPttWsRelay(httpServer, { upstreamUrlForTests: `ws://127.0.0.1:${upstreamPort}/bbs` });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const relayPort = (httpServer.address() as AddressInfo).port;

    servers.push(async () => {
      for (const client of upstreamWss.clients) client.terminate();
      await new Promise<void>((resolve) => upstreamWss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    });

    return {
      relayUrl: `ws://127.0.0.1:${relayPort}/api/ws/bbs`,
      relayOrigin: `http://127.0.0.1:${relayPort}`,
      getLastUpstreamOrigin: () => lastUpstreamOrigin,
      getLastUpstreamWs: () => lastUpstreamWs,
    };
  }

  it('rejects non-loopback upstreamUrlForTests and non-test NODE_ENV', () => {
    const srv = http.createServer();
    expect(() =>
      attachPttWsRelay(srv, { upstreamUrlForTests: 'wss://evil.example.com/bbs' }),
    ).toThrow(/loopback/);

    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(() =>
        attachPttWsRelay(srv, { upstreamUrlForTests: 'ws://127.0.0.1:9999/bbs' }),
      ).toThrow(/NODE_ENV=test/);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('rejects disallowed Origin headers with HTTP 403', async () => {
    const { relayUrl } = await startRelayPair();
    const statusCode = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(relayUrl, { headers: { Origin: 'https://evil.example.com' } });
      ws.once('unexpected-response', (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      ws.once('open', () => {
        ws.terminate();
        reject(new Error('Expected 403 rejection for evil Origin'));
      });
      ws.once('error', () => {
        // paired with unexpected-response
      });
    });
    expect(statusCode).toBe(403);
  });

  it('relays binary payloads round-trip, injects https://term.ptt.cc Origin upstream, and sanitizes close code 1006 to 1000', async () => {
    const { relayUrl, relayOrigin, getLastUpstreamOrigin, getLastUpstreamWs } =
      await startRelayPair();
    const ws = new WebSocket(relayUrl, { headers: { Origin: relayOrigin } });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });

    const payload = Buffer.from([0x1b, 0x5b, 0x41, 0xde, 0xad, 0xbe, 0xef]);
    const echoed = await new Promise<Buffer>((resolve, reject) => {
      ws.once('message', (data) => {
        resolve(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
      });
      ws.once('error', reject);
      ws.send(payload);
    });
    expect(echoed.equals(payload)).toBe(true);
    expect(getLastUpstreamOrigin()).toBe('https://term.ptt.cc');

    const closeCode = await new Promise<number>((resolve) => {
      ws.once('close', (code) => resolve(code));
      getLastUpstreamWs()?.terminate();
    });
    expect(closeCode).toBe(1000);
  });
});
