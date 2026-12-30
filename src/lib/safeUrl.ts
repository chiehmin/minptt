/**
 * Returns the normalized `href` if `raw` is a syntactically valid `http:` or
 * `https:` URL, or `undefined` otherwise (rejecting `javascript:`, `data:`, etc.).
 * Kept in a standalone leaf module so lightweight lazy chunks (e.g. `MailPanel`)
 * do not pull in `MediaWidgets` / `ImageLightbox`.
 */
export function safeHttpUrl(raw: string | null | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    // invalid URL
  }
  return undefined;
}

const IPV4_LOOPBACK_RE =
  /^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return normalized === 'localhost' || normalized === '::1' || IPV4_LOOPBACK_RE.test(normalized);
}

/**
 * Validates and normalizes a user-configured BBS WebSocket relay URL (`minptt_ws_url`
 * or `PttBbsSession.setEndpoint`).
 *
 * Uses `new URL()` for case-insensitive scheme/host parsing, allowing `wss:` on any
 * valid host and plaintext `ws:` strictly on loopback hosts (`localhost`, `127.0.0.0/8`,
 * `[::1]`). Rejects empty hostnames, embedded credentials, and URL fragments.
 */
export function normalizeCustomWsUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !/^wss?:\/\/[^/\\]/i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname || parsed.username || parsed.password || parsed.hash) {
      return null;
    }
    if (parsed.protocol === 'wss:') {
      return parsed.href;
    }
    if (parsed.protocol === 'ws:' && isLoopbackHostname(parsed.hostname)) {
      return parsed.href;
    }
  } catch {
    // invalid URL
  }
  return null;
}
