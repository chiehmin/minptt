import { describe, expect, it, vi } from 'vitest';
import { PttStreamDecoder } from './protocol.js';

describe('PttStreamDecoder', () => {
  it('strips HTTP/1.1 200 OK preamble and decodes subsequent Big5 payload', () => {
    const decoder = new PttStreamDecoder();
    const preamble = new TextEncoder().encode('HTTP/1.1 200 OK\r\n\r\nHello PTT');
    expect(decoder.feed(preamble)).toBe('Hello PTT');
  });

  it('filters Telnet IAC sequences and answers DO NAWS with 80x24', () => {
    const onSendRaw = vi.fn();
    const decoder = new PttStreamDecoder({ onSendRaw });
    // "AB" + IAC DO NAWS + "CD" + IAC SB 24 1 IAC SE + "E"
    const payload = new Uint8Array([
      0x41, 0x42,
      255, 253, 31,
      0x43, 0x44,
      255, 250, 24, 1, 255, 240,
      0x45,
    ]);
    expect(decoder.feed(payload)).toBe('ABCDE');
    expect(onSendRaw).toHaveBeenCalledTimes(1);
    const sent = onSendRaw.mock.calls[0][0] as Uint8Array;
    expect(Array.from(sent)).toEqual([255, 251, 31, 255, 250, 31, 0, 80, 0, 24, 255, 240]);
  });

  it('auto-switches from Big5 to UTF-8 when armed and valid UTF-8 CJK arrives', () => {
    const decoder = new PttStreamDecoder();
    // Big5 bytes for "請" = 0xBD 0xD0
    expect(decoder.feed(new Uint8Array([0xbd, 0xd0]))).toBe('請');
    expect(decoder.getEncoding()).toBe('big5');

    decoder.armAutoUtf8Switch();
    // Still Big5 "密" = 0xB1 0x4B -> fails strict UTF-8, stays Big5
    expect(decoder.feed(new Uint8Array([0xb1, 0x4b]))).toBe('密');
    expect(decoder.getEncoding()).toBe('big5');

    // Now PTT switches to UTF-8 "主功能表"
    const utf8Chunk = new TextEncoder().encode('【主功能表】');
    expect(decoder.feed(utf8Chunk)).toBe('【主功能表】');
    expect(decoder.getEncoding()).toBe('utf-8');
  });

  it('auto-switches to UTF-8 cleanly even when a trailing multi-byte char is split across frames', () => {
    const decoder = new PttStreamDecoder();
    decoder.armAutoUtf8Switch();

    const full = new TextEncoder().encode('請輸入您的密碼：');
    // Split mid-character inside the final 3-byte UTF-8 char ("：")
    const part1 = full.subarray(0, full.length - 1);
    const part2 = full.subarray(full.length - 1);

    const out1 = decoder.feed(part1);
    expect(decoder.getEncoding()).toBe('utf-8');
    const out2 = decoder.feed(part2);
    expect(out1 + out2).toBe('請輸入您的密碼：');
  });

  it('falls back from UTF-8 to Big5 on real Big5 wrong-password bytes and resets on setEncoding("utf-8") (Issue #39)', () => {
    const decoder = new PttStreamDecoder();
    decoder.armAutoUtf8Switch();
    expect(decoder.feed(new TextEncoder().encode('請輸入您的密碼：'))).toBe('請輸入您的密碼：');
    expect(decoder.getEncoding()).toBe('utf-8');
    expect(decoder.hasFallenBackToBig5()).toBe(false);

    decoder.setBig5Fallback(true);
    // Real Big5 bytes for "密碼不對或無此帳號。請檢查大小寫及有無輸入錯誤。"
    const big5WrongPass = new Uint8Array([
      0x1b, 0x5b, 0x32, 0x32, 0x3b, 0x31, 0x48, // ESC[22;1H
      0xb1, 0x4b, 0xbd, 0x58, 0xa4, 0xa3, 0xb9, 0xef, 0xa9, 0xce, 0xb5, 0x4c,
      0xa6, 0xb9, 0xb1, 0x62, 0xb8, 0xb9, 0xa1, 0x43, 0xbd, 0xd0, 0xc0, 0xcb,
      0xac, 0x64, 0xa4, 0x6a, 0xa4, 0x70, 0xbc, 0x67, 0xa4, 0xce, 0xa6, 0xb3,
      0xb5, 0x4c, 0xbf, 0xe9, 0xa4, 0x4a, 0xbf, 0xf9, 0xbb, 0x7e, 0xa1, 0x43,
    ]);
    const decoded = decoder.feed(big5WrongPass);
    expect(decoded).toBe('\x1b[22;1H密碼不對或無此帳號。請檢查大小寫及有無輸入錯誤。');
    expect(decoder.getEncoding()).toBe('big5');
    expect(decoder.hasFallenBackToBig5()).toBe(true);

    // Subsequent Big5 login prompt ("請輸入代號，或以 new 註冊: ") decodes cleanly
    const big5Prompt = new Uint8Array([
      0xbd, 0xd0, 0xbf, 0xe9, 0xa4, 0x4a, 0xa5, 0x4e, 0xb8, 0xb9, 0xa1, 0x41,
      0xa9, 0xce, 0xa5, 0x48, 0x20, 0x6e, 0x65, 0x77, 0x20, 0xb5, 0xf9, 0xa5,
      0x55, 0x3a, 0x20,
    ]);
    expect(decoder.feed(big5Prompt)).toBe('請輸入代號，或以 new 註冊: ');

    decoder.setEncoding('utf-8');
    expect(decoder.getEncoding()).toBe('utf-8');
    expect(decoder.hasFallenBackToBig5()).toBe(false);
  });

  it('preserves a valid UTF-8 prefix and strips Telnet IAC when Big5 follows in the same chunk (Issue #39)', () => {
    const decoder = new PttStreamDecoder();
    decoder.setEncoding('utf-8');
    decoder.setBig5Fallback(true);

    const utf8Prefix = new TextEncoder().encode('正在檢查密碼...\r\n\x1b[22;1H\x1b[K');
    const iacNop = new Uint8Array([255, 241]);
    // Big5 "密碼不對"
    const big5Tail = new Uint8Array([0xb1, 0x4b, 0xbd, 0x58, 0xa4, 0xa3, 0xb9, 0xef]);
    const combined = new Uint8Array([...utf8Prefix, ...iacNop, ...big5Tail]);

    expect(decoder.feed(combined)).toBe('正在檢查密碼...\r\n\x1b[22;1H\x1b[K密碼不對');
    expect(decoder.getEncoding()).toBe('big5');
  });

  it('does NOT falsely trigger Big5 fallback on valid UTF-8 split across chunks, yet preserves split Big5 0xC2 lead bytes (Issue #39)', () => {
    const decoder = new PttStreamDecoder();
    decoder.setEncoding('utf-8');
    decoder.setBig5Fallback(true);

    const validUtf8 = new TextEncoder().encode('密碼正確！開始登入系統…');
    let assembled = '';
    for (let i = 0; i < validUtf8.length; i++) {
      assembled += decoder.feed(validUtf8.subarray(i, i + 1));
      expect(decoder.getEncoding()).toBe('utf-8');
      expect(decoder.hasFallenBackToBig5()).toBe(false);
    }
    expect(assembled).toBe('密碼正確！開始登入系統…');

    // Split a Big5 char whose first byte (0xC2) happens to be a valid UTF-8 2-byte lead: 0xC2 0xEA = "鎖"
    expect(decoder.feed(new Uint8Array([0xc2]))).toBe('');
    expect(decoder.getEncoding()).toBe('utf-8');
    expect(decoder.feed(new Uint8Array([0xea, 0xa9, 0x77]))).toBe('鎖定');
    expect(decoder.getEncoding()).toBe('big5');
    expect(decoder.hasFallenBackToBig5()).toBe(true);
  });

  it('does NOT trigger Big5 fallback when disarmed and preserves pending UTF-8 bytes across toggle (Issue #39)', () => {
    const decoder = new PttStreamDecoder();
    decoder.setEncoding('utf-8');
    decoder.setBig5Fallback(true);
    const charBytes = new TextEncoder().encode('主');
    expect(decoder.feed(charBytes.subarray(0, 2))).toBe('');
    decoder.setBig5Fallback(false);
    expect(decoder.feed(charBytes.subarray(2))).toBe('主');
    expect(decoder.getEncoding()).toBe('utf-8');

    // Invalid UTF-8 after disarming stays in UTF-8 replacement mode
    const out = decoder.feed(new Uint8Array([0xb1, 0x4b]));
    expect(out).toContain('\uFFFD');
    expect(decoder.getEncoding()).toBe('utf-8');
  });

  it('keeps Telnet subnegotiation active across escaped IAC IAC SE until a real IAC SE', () => {
    const decoder = new PttStreamDecoder();
    // "A" + IAC SB 24 IAC IAC SE 'X' 'Y' IAC SE + "B"
    const payload = new Uint8Array([
      0x41,
      255, 250, 24, 255, 255, 240, 0x58, 0x59, 255, 240,
      0x42,
    ]);
    expect(decoder.feed(payload)).toBe('AB');
  });

  it('buffers trailing incomplete UTF-8 character across frame boundary during autoSwitchUtf8', () => {
    const decoder = new PttStreamDecoder();
    decoder.armAutoUtf8Switch();
    const promptBytes = new TextEncoder().encode('\x1b[21;1H請輸入您的密碼: ');
    // Cut right inside the first 3-byte UTF-8 character '請' (E8 AB | 8B ...)
    const splitAt = 7 + 2;
    const part1 = decoder.feed(promptBytes.subarray(0, splitAt));
    const part2 = decoder.feed(promptBytes.subarray(splitAt));
    expect(decoder.getEncoding()).toBe('utf-8');
    expect(part1 + part2).toBe('\x1b[21;1H請輸入您的密碼: ');
  });
});
