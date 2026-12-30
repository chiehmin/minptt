import { describe, expect, it } from 'vitest';
import { normalizeCustomWsUrl, safeHttpUrl } from './safeUrl';

describe('safeHttpUrl', () => {
  it('accepts http/https URLs and rejects unsafe schemes or blanks', () => {
    expect(safeHttpUrl('https://www.ptt.cc/bbs/NBA/index.html')).toBe(
      'https://www.ptt.cc/bbs/NBA/index.html',
    );
    expect(safeHttpUrl('  http://example.com/a?b=1  ')).toBe('http://example.com/a?b=1');
    expect(safeHttpUrl('javascript:alert(1)')).toBeUndefined();
    expect(safeHttpUrl('data:text/html,hi')).toBeUndefined();
    expect(safeHttpUrl('')).toBeUndefined();
    expect(safeHttpUrl(null)).toBeUndefined();
  });
});

describe('normalizeCustomWsUrl', () => {
  it('accepts and normalizes wss: URLs case-insensitively', () => {
    expect(normalizeCustomWsUrl('wss://relay.example.com/api/ws/bbs')).toBe(
      'wss://relay.example.com/api/ws/bbs',
    );
    expect(normalizeCustomWsUrl('  WSS://Relay.Example.COM:8443/api/ws/bbs?x=1  ')).toBe(
      'wss://relay.example.com:8443/api/ws/bbs?x=1',
    );
    expect(normalizeCustomWsUrl('wss://ws.ptt2.cc/bbs')).toBe('wss://ws.ptt2.cc/bbs');
  });

  it('allows plaintext ws: strictly on loopback hosts', () => {
    expect(normalizeCustomWsUrl('ws://localhost:3000/api/ws/bbs')).toBe(
      'ws://localhost:3000/api/ws/bbs',
    );
    expect(normalizeCustomWsUrl('WS://LOCALHOST./api/ws/bbs')).toBe('ws://localhost./api/ws/bbs');
    expect(normalizeCustomWsUrl('ws://127.0.0.1:8787/bbs')).toBe('ws://127.0.0.1:8787/bbs');
    expect(normalizeCustomWsUrl('ws://127.0.0.2/bbs')).toBe('ws://127.0.0.2/bbs');
    expect(normalizeCustomWsUrl('ws://[::1]:3000/api/ws/bbs')).toBe('ws://[::1]:3000/api/ws/bbs');
    expect(normalizeCustomWsUrl('ws://[0:0:0:0:0:0:0:1]:3000/bbs')).toBe('ws://[::1]:3000/bbs');
  });

  it('rejects non-loopback ws:, wrong schemes, credentials, fragments, and malformed URLs', () => {
    const rejected = [
      '',
      '   ',
      null,
      undefined,
      'ws://relay.example.com/api/ws/bbs',
      'WS://192.168.1.10:3000/api/ws/bbs',
      'ws://10.0.0.5:3000/api/ws/bbs',
      'ws://0.0.0.0:3000/api/ws/bbs',
      'ws://localhost.evil.com/api/ws/bbs',
      'http://localhost:3000/api/ws/bbs',
      'https://relay.example.com/api/ws/bbs',
      'javascript:alert(1)',
      'wss://user:pass@relay.example.com/api/ws/bbs',
      'ws://user@localhost:3000/api/ws/bbs',
      'wss://relay.example.com/api/ws/bbs#frag',
      'wss://',
      'wss:///api/ws/bbs',
      'wss://foo bar',
      'not-a-url',
    ];
    for (const candidate of rejected) {
      expect(normalizeCustomWsUrl(candidate), `expected reject for ${String(candidate)}`).toBeNull();
    }
  });
});
