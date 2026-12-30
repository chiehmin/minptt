export type PttEncoding = 'big5' | 'utf-8';

const IAC = 255;
const DONT = 254;
const DO = 253;
const WONT = 252;
const WILL = 251;
const SB = 250;
const SE = 240;
const OPT_NAWS = 31;

type IacState = 'data' | 'iac' | 'iac_opt' | 'sb' | 'sb_iac';

export interface ProtocolOptions {
  onSendRaw?: (bytes: Uint8Array) => void;
}

function trimIncompleteUtf8Tail(bytes: Uint8Array): Uint8Array {
  const len = bytes.length;
  if (len === 0) return bytes;
  let i = len - 1;
  let contCount = 0;
  while (i >= 0 && contCount < 3 && (bytes[i] & 0xc0) === 0x80) {
    i--;
    contCount++;
  }
  if (i < 0) return bytes;
  const lead = bytes[i];
  let expectedLen = 0;
  if (lead >= 0xc2 && lead <= 0xdf) expectedLen = 2;
  else if (lead >= 0xe0 && lead <= 0xef) expectedLen = 3;
  else if (lead >= 0xf0 && lead <= 0xf4) expectedLen = 4;
  else return bytes;
  return len - i < expectedLen ? bytes.subarray(0, i) : bytes;
}

function sliceIncompleteUtf8Tail(bytes: Uint8Array): Uint8Array {
  const trimmed = trimIncompleteUtf8Tail(bytes);
  return trimmed.length === bytes.length ? new Uint8Array(0) : bytes.slice(trimmed.length);
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * Finds the last ASCII (< 0x40) boundary strictly before the first invalid UTF-8
 * sequence in `bytes`. Because Big5 multi-byte sequences only use bytes >= 0x40
 * (lead 0x81..0xFE, trail 0x40..0x7E / 0xA1..0xFE), bytes 0x00..0x3F (ESC, CR,
 * LF, space, digits, '.') can never split a Big5 character. This keeps any valid
 * UTF-8 prefix in the same packet intact while decoding the full reverted Big5
 * segment cleanly.
 */
function findUtf8ToBig5SplitIndex(bytes: Uint8Array): number {
  let i = 0;
  let lastSafeBoundary = 0;
  const len = bytes.length;
  while (i < len) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      i += 1;
      if (b0 < 0x40) {
        lastSafeBoundary = i;
      }
      continue;
    }
    if (b0 >= 0xc2 && b0 <= 0xdf) {
      if (i + 1 >= len || (bytes[i + 1] & 0xc0) !== 0x80) break;
      i += 2;
      continue;
    }
    if (b0 >= 0xe0 && b0 <= 0xef) {
      if (i + 2 >= len) break;
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if (
        (b1 & 0xc0) !== 0x80 ||
        (b2 & 0xc0) !== 0x80 ||
        (b0 === 0xe0 && b1 < 0xa0) ||
        (b0 === 0xed && b1 >= 0xa0)
      ) {
        break;
      }
      i += 3;
      continue;
    }
    if (b0 >= 0xf0 && b0 <= 0xf4) {
      if (i + 3 >= len) break;
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if (
        (b1 & 0xc0) !== 0x80 ||
        (b2 & 0xc0) !== 0x80 ||
        (b3 & 0xc0) !== 0x80 ||
        (b0 === 0xf0 && b1 < 0x90) ||
        (b0 === 0xf4 && b1 >= 0x90)
      ) {
        break;
      }
      i += 4;
      continue;
    }
    break;
  }
  return lastSafeBoundary;
}

/**
 * Decodes raw binary frames from wss://ws.ptt.cc/bbs:
 * 1. Strips optional initial "HTTP/1.1 200 OK\r\n...\r\n\r\n" preamble
 * 2. Filters Telnet IAC negotiation bytes (replying NAWS 80x24 if requested)
 * 3. Decodes Big5 initially and seamlessly switches to UTF-8 once enabled/detected
 */
export class PttStreamDecoder {
  private preambleDone = false;
  private preambleBuf: number[] = [];
  private iacState: IacState = 'data';
  private iacCmd = 0;

  private encoding: PttEncoding = 'big5';
  private autoSwitchUtf8 = false;
  private allowBig5Fallback = false;
  private fellBackToBig5 = false;
  private utf8PendingBytes: Uint8Array = new Uint8Array(0);
  private autoSwitchPendingBytes: Uint8Array = new Uint8Array(0);
  private big5Decoder = new TextDecoder('big5');
  private utf8Decoder = new TextDecoder('utf-8');
  private utf8FatalStream = new TextDecoder('utf-8', { fatal: true });
  private utf8Strict = new TextDecoder('utf-8', { fatal: true });
  private onSendRaw?: (bytes: Uint8Array) => void;

  constructor(options: ProtocolOptions = {}) {
    this.onSendRaw = options.onSendRaw;
  }

  getEncoding(): PttEncoding {
    return this.encoding;
  }

  setEncoding(enc: PttEncoding): void {
    this.encoding = enc;
    this.autoSwitchUtf8 = false;
    this.allowBig5Fallback = false;
    this.fellBackToBig5 = false;
    this.utf8PendingBytes = new Uint8Array(0);
    this.autoSwitchPendingBytes = new Uint8Array(0);
    this.big5Decoder = new TextDecoder('big5');
    this.utf8Decoder = new TextDecoder('utf-8');
    this.utf8FatalStream = new TextDecoder('utf-8', { fatal: true });
  }

  /**
   * Called after sending "<username>," to let decoder automatically lock onto UTF-8
   * as soon as PTT begins transmitting valid multi-byte UTF-8 sequences.
   */
  armAutoUtf8Switch(): void {
    this.autoSwitchUtf8 = true;
    this.autoSwitchPendingBytes = new Uint8Array(0);
  }

  /**
   * Enables/disables automatic fallback from UTF-8 back to Big5 when an invalid
   * (non-truncated) UTF-8 byte sequence arrives. Used during password verification
   * because PTT reverts to Big5 on wrong-password rejection after `<username>,`.
   */
  setBig5Fallback(enabled: boolean): void {
    if (enabled) {
      this.fellBackToBig5 = false;
    }
    if (this.allowBig5Fallback === enabled) return;
    this.allowBig5Fallback = enabled;
    if (this.encoding !== 'utf-8') return;
    if (enabled) {
      this.utf8FatalStream = new TextDecoder('utf-8', { fatal: true });
      if (this.utf8PendingBytes.length > 0) {
        try {
          this.utf8FatalStream.decode(this.utf8PendingBytes, { stream: true });
        } catch {
          this.utf8PendingBytes = new Uint8Array(0);
          this.utf8FatalStream = new TextDecoder('utf-8', { fatal: true });
        }
      }
    } else {
      this.utf8Decoder = new TextDecoder('utf-8');
      if (this.utf8PendingBytes.length > 0) {
        this.utf8Decoder.decode(this.utf8PendingBytes, { stream: true });
      }
    }
  }

  /**
   * Returns true if the decoder reverted from UTF-8 to Big5 on an invalid UTF-8
   * byte sequence since the last `setBig5Fallback(true)`, `setEncoding`, or `reset`.
   */
  hasFallenBackToBig5(): boolean {
    return this.fellBackToBig5;
  }

  reset(): void {
    this.preambleDone = false;
    this.preambleBuf = [];
    this.iacState = 'data';
    this.iacCmd = 0;
    this.encoding = 'big5';
    this.autoSwitchUtf8 = false;
    this.allowBig5Fallback = false;
    this.fellBackToBig5 = false;
    this.utf8PendingBytes = new Uint8Array(0);
    this.autoSwitchPendingBytes = new Uint8Array(0);
    this.big5Decoder = new TextDecoder('big5');
    this.utf8Decoder = new TextDecoder('utf-8');
    this.utf8FatalStream = new TextDecoder('utf-8', { fatal: true });
  }

  private updateUtf8Pending(cleanBytes: Uint8Array): void {
    if (cleanBytes.length === 0) return;
    const tailSlice =
      cleanBytes.length > 3 ? cleanBytes.subarray(cleanBytes.length - 3) : cleanBytes;
    const sample =
      this.utf8PendingBytes.length > 0 && cleanBytes.length < 4
        ? concatBytes(this.utf8PendingBytes, tailSlice)
        : tailSlice;
    this.utf8PendingBytes = sliceIncompleteUtf8Tail(sample);
  }

  feed(chunk: Uint8Array): string {
    let cleanBytes = this.stripPreambleAndTelnet(chunk);
    if (cleanBytes.length === 0) return '';

    if (this.autoSwitchUtf8 && this.encoding === 'big5') {
      const combined =
        this.autoSwitchPendingBytes.length > 0
          ? concatBytes(this.autoSwitchPendingBytes, cleanBytes)
          : cleanBytes;
      this.autoSwitchPendingBytes = new Uint8Array(0);
      const probeBytes = trimIncompleteUtf8Tail(combined);
      const hasHighBytes = probeBytes.some((b) => b >= 0x80);
      if (hasHighBytes) {
        try {
          this.utf8Strict.decode(probeBytes);
          // Valid non-ASCII UTF-8 confirmed -> switch session to UTF-8 and decode full combined bytes
          this.encoding = 'utf-8';
          this.autoSwitchUtf8 = false;
          this.utf8PendingBytes = new Uint8Array(0);
          this.utf8Decoder = new TextDecoder('utf-8');
          this.utf8FatalStream = new TextDecoder('utf-8', { fatal: true });
          cleanBytes = combined;
        } catch {
          // Still Big5 bytes, fall through to Big5 stream decoder with full combined bytes
          cleanBytes = combined;
        }
      } else if (probeBytes.length < combined.length) {
        // Buffer trailing incomplete multi-byte UTF-8 sequence across frame boundary so
        // the first post-username UTF-8 character isn't mis-fed into the Big5 decoder.
        this.autoSwitchPendingBytes = combined.slice(probeBytes.length);
        cleanBytes = probeBytes;
      } else {
        cleanBytes = combined;
      }
    }

    if (this.encoding === 'utf-8') {
      if (this.allowBig5Fallback) {
        const combined = concatBytes(this.utf8PendingBytes, cleanBytes);
        try {
          // Streaming fatal decoder buffers incomplete valid multi-byte tails across chunks
          // without triggering fallback, throwing only on genuinely invalid UTF-8 sequences.
          const decoded = this.utf8FatalStream.decode(cleanBytes, { stream: true });
          this.utf8PendingBytes = sliceIncompleteUtf8Tail(combined);
          return decoded;
        } catch {
          const splitIdx = findUtf8ToBig5SplitIndex(combined);
          const utf8Prefix =
            splitIdx > 0 ? this.utf8Strict.decode(combined.subarray(0, splitIdx)) : '';
          const big5Tail = splitIdx > 0 ? combined.subarray(splitIdx) : combined;
          this.encoding = 'big5';
          this.autoSwitchUtf8 = false;
          this.allowBig5Fallback = false;
          this.fellBackToBig5 = true;
          this.utf8PendingBytes = new Uint8Array(0);
          this.utf8Decoder = new TextDecoder('utf-8');
          this.utf8FatalStream = new TextDecoder('utf-8', { fatal: true });
          this.big5Decoder = new TextDecoder('big5');
          return utf8Prefix + this.big5Decoder.decode(big5Tail, { stream: true });
        }
      }
      const decoded = this.utf8Decoder.decode(cleanBytes, { stream: true });
      this.updateUtf8Pending(cleanBytes);
      return decoded;
    }
    return this.big5Decoder.decode(cleanBytes, { stream: true });
  }

  private stripPreambleAndTelnet(chunk: Uint8Array): Uint8Array {
    let input = chunk;

    if (!this.preambleDone) {
      const httpPrefix = [0x48, 0x54, 0x54, 0x50, 0x2f]; // "HTTP/"
      for (let i = 0; i < chunk.length; i++) {
        this.preambleBuf.push(chunk[i]);
      }

      // Immediately bail out if any received prefix byte doesn't match "HTTP/"
      let matchesHttpPrefix = true;
      const checkLen = Math.min(this.preambleBuf.length, httpPrefix.length);
      for (let i = 0; i < checkLen; i++) {
        if (this.preambleBuf[i] !== httpPrefix[i]) {
          matchesHttpPrefix = false;
          break;
        }
      }

      if (!matchesHttpPrefix) {
        this.preambleDone = true;
        input = new Uint8Array(this.preambleBuf);
        this.preambleBuf = [];
      } else if (this.preambleBuf.length < httpPrefix.length) {
        return new Uint8Array(0);
      } else {
        // Find \r\n\r\n
        let sepIdx = -1;
        for (let i = 0; i <= this.preambleBuf.length - 4; i++) {
          if (
            this.preambleBuf[i] === 0x0d &&
            this.preambleBuf[i + 1] === 0x0a &&
            this.preambleBuf[i + 2] === 0x0d &&
            this.preambleBuf[i + 3] === 0x0a
          ) {
            sepIdx = i + 4;
            break;
          }
        }
        if (sepIdx === -1) {
          if (this.preambleBuf.length > 512) {
            this.preambleDone = true;
            input = new Uint8Array(this.preambleBuf);
            this.preambleBuf = [];
          } else {
            return new Uint8Array(0);
          }
        } else {
          this.preambleDone = true;
          input = new Uint8Array(this.preambleBuf.slice(sepIdx));
          this.preambleBuf = [];
        }
      }
    }

    const out: number[] = [];
    for (let i = 0; i < input.length; i++) {
      const b = input[i];
      switch (this.iacState) {
        case 'data':
          if (b === IAC) {
            this.iacState = 'iac';
          } else {
            out.push(b);
          }
          break;
        case 'iac':
          if (b === IAC) {
            out.push(IAC);
            this.iacState = 'data';
          } else if (b === DO || b === DONT || b === WILL || b === WONT) {
            this.iacCmd = b;
            this.iacState = 'iac_opt';
          } else if (b === SB) {
            this.iacState = 'sb';
          } else {
            this.iacState = 'data';
          }
          break;
        case 'iac_opt':
          if (this.iacCmd === DO && b === OPT_NAWS && this.onSendRaw) {
            // Reply WILL NAWS + window size 80x24
            this.onSendRaw(
              new Uint8Array([IAC, WILL, OPT_NAWS, IAC, SB, OPT_NAWS, 0, 80, 0, 24, IAC, SE]),
            );
          }
          this.iacState = 'data';
          break;
        case 'sb':
          if (b === IAC) {
            this.iacState = 'sb_iac';
          }
          break;
        case 'sb_iac':
          if (b === SE) {
            this.iacState = 'data';
          } else {
            this.iacState = 'sb';
          }
          break;
      }
    }

    return new Uint8Array(out);
  }
}

export function encodeUtf8Bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}
