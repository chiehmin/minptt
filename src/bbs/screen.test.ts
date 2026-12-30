import { describe, expect, it } from 'vitest';
import { AnsiScreen } from './screen.js';

describe('AnsiScreen 24x80 emulator', () => {
  it('handles cursor positioning, SGR colors, and full-width CJK alignment', () => {
    const screen = new AnsiScreen();
    screen.feed('\x1b[2J\x1b[1;1H\x1b[1;33m【主功能表】\x1b[0m');
    expect(screen.getLineText(0)).toBe('【主功能表】');

    const rows = screen.getRows();
    expect(rows[0][0].char).toBe('【');
    expect(rows[0][0].width).toBe(2);
    expect(rows[0][0].fg).toBe(3);
    expect(rows[0][0].bold).toBe(true);
    expect(rows[0][1].width).toBe(0);
    // 6 wide chars = 12 columns
    expect(screen.getCursor()).toEqual({ row: 0, col: 12 });
  });

  it('handles erase line (CSI K) and scrolling cleanly', () => {
    const screen = new AnsiScreen();
    screen.feed('ABCDEFGH\x1b[1;4H\x1b[K');
    expect(screen.getLineText(0)).toBe('ABC');

    screen.reset();
    for (let i = 1; i <= 26; i++) {
      screen.feed(`Line ${i}${i < 26 ? '\r\n' : ''}`);
    }
    expect(screen.getLineText(0)).toBe('Line 3');
    expect(screen.getLineText(23)).toBe('Line 26');
  });

  it('clamps CSI L/M to scroll region bounds and ignores them outside scroll region', () => {
    const screen = new AnsiScreen();
    screen.feed('\x1b[2;5r'); // scroll region rows 1..4 (0-indexed)
    screen.feed('\x1b[1;1HHeader');
    screen.feed('\x1b[2;1HRow2\x1b[3;1HRow3\x1b[4;1HRow4\x1b[5;1HRow5');
    screen.feed('\x1b[6;1HFooter');

    // Cursor outside scroll region (row 0): CSI L/M must be a no-op
    screen.feed('\x1b[1;1H\x1b[5L\x1b[5M');
    expect(screen.getLineText(0)).toBe('Header');
    expect(screen.getLineText(1)).toBe('Row2');
    expect(screen.getLineText(5)).toBe('Footer');

    // Huge count inside scroll region must clamp cleanly without freezing or shifting footer
    screen.feed('\x1b[3;1H\x1b[999999L');
    expect(screen.getLineText(0)).toBe('Header');
    expect(screen.getLineText(1)).toBe('Row2');
    expect(screen.getLineText(2)).toBe('');
    expect(screen.getLineText(5)).toBe('Footer');

    screen.feed('\x1b[2;1H\x1b[999999M');
    expect(screen.getLineText(0)).toBe('Header');
    expect(screen.getLineText(5)).toBe('Footer');
  });

  it('restarts ESC on \\x1b inside CSI and aborts malformed or runaway CSI sequences', () => {
    const screen = new AnsiScreen();
    // Interrupted CSI immediately followed by a valid ESC sequence
    screen.feed('\x1b[12\x1b[2;3HHello');
    expect(screen.getLineText(1)).toBe('  Hello');

    // Malformed CSI with non-ASCII byte aborts CSI instead of swallowing text
    screen.reset();
    screen.feed('\x1b[12中文OK');
    expect(screen.getLineText(0)).toBe('中文OK');

    // Runaway CSI (> 64 parameter bytes) aborts cleanly and resumes normal output
    screen.reset();
    screen.feed(`\x1b[${'1'.repeat(80)}After`);
    expect(screen.getLineText(0)).toContain('After');

    // Negative CSI cursor-movement parameters are clamped and never throw OOB
    screen.reset();
    expect(() => {
      screen.feed('\x1b[-100A\x1b[-100B\x1b[-100C\x1b[-100DX');
    }).not.toThrow();
    expect(screen.getPlainText()).toContain('X');
  });

  it('extracts ANSI-styled runs per row, trims unstyled trailing blanks, and preserves background-colored spaces', () => {
    const screen = new AnsiScreen();
    screen.feed(
      '\x1b[2J\x1b[1;1HNormal \x1b[1;33m黃色高亮\x1b[m \x1b[32m※ 發信站: ptt.cc\x1b[m   \r\n' +
        '\x1b[44m  藍底  \x1b[m   \r\n' +
        '\x1b[7m反白\x1b[m\r\n' +
        '\x1b[38;5;31m256色略過\x1b[m\r\n' +
        '   \r\n',
    );

    expect(screen.getLineRuns(0)).toEqual([
      { text: 'Normal ' },
      { text: '黃色高亮', colorClass: 'f3 hl' },
      { text: ' ' },
      { text: '※ 發信站: ptt.cc', colorClass: 'f2' },
    ]);
    // Trailing background-colored spaces stay intact while default spaces after \x1b[m are trimmed.
    expect(screen.getLineRuns(1)).toEqual([{ text: '  藍底  ', colorClass: 'b4' }]);
    expect(screen.getLineRuns(2)).toEqual([{ text: '反白', colorClass: 'f0 b7' }]);
    // 38;5;31 must NOT treat `31` as standard red foreground.
    expect(screen.getLineRuns(3)).toEqual([{ text: '256色略過' }]);
    // Plain blank row yields no runs.
    expect(screen.getLineRuns(4)).toEqual([]);
  });
});
