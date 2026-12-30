import type { AnsiTextRun } from '../../shared/mailLines';

export interface ScreenCell {
  char: string;
  fg: number; // 0..7 standard ANSI colors (default 7 = light gray/white)
  bg: number; // 0..7 standard ANSI colors (default 0 = black)
  bold: boolean;
  reverse: boolean;
  width: 0 | 1 | 2; // 0 = continuation of wide char, 1 = normal, 2 = full-width
}

export function screenCellColorClass(cell: ScreenCell): string | undefined {
  const fg = cell.reverse ? cell.bg : cell.fg;
  const bg = cell.reverse ? cell.fg : cell.bg;
  // Omit default fg=7 even on colored backgrounds so Light Theme's `.ptt-ansi-b1..b6`
  // contrast rule renders light ink instead of dark `--ansi-f7` on dark backgrounds.
  const hasFg = fg !== 7;
  const hasBg = bg !== 0;
  if (!hasFg && !hasBg && !cell.bold) return undefined;
  const tokens: string[] = [];
  if (hasFg) tokens.push(`f${fg}`);
  if (hasBg) tokens.push(`b${bg}`);
  if (cell.bold) tokens.push('hl');
  return tokens.join(' ');
}

export const SCREEN_ROWS = 24;
export const SCREEN_COLS = 80;

function makeBlankCell(fg = 7, bg = 0, bold = false, reverse = false): ScreenCell {
  return { char: ' ', fg, bg, bold, reverse, width: 1 };
}

/**
 * PTT BBS column width calculation:
 * Standard ASCII is 1 column; CJK, full-width symbols, and Big5 box/block drawing are 2 columns.
 */
export function charDisplayWidth(ch: string): 1 | 2 {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp <= 0x7e) return 1;
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2010 && cp <= 0x203b) || // dashes, quotes, ellipsis, reference mark ※
    (cp >= 0x2190 && cp <= 0x2199) || // arrows ← ↑ → ↓
    (cp >= 0x2460 && cp <= 0x26ff) || // box drawing, block elements, geometric shapes, misc symbols
    (cp >= 0x2e80 && cp <= 0xa4cf) || // CJK radicals, punctuation, Hiragana, Katakana, Bopomofo, CJK unified
    (cp >= 0xac00 && cp <= 0xd7a3) || // Hangul
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK compatibility ideographs
    (cp >= 0xfe10 && cp <= 0xfe6f) || // CJK compatibility forms
    (cp >= 0xff00 && cp <= 0xff60) || // Fullwidth ASCII variants
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    cp >= 0x20000
  ) {
    return 2;
  }
  return 1;
}

type ParserState = 'normal' | 'esc' | 'csi';

/**
 * Deterministic 24x80 VT100/ANSI terminal screen emulator tuned for PTT BBS.
 */
export class AnsiScreen {
  readonly rowsCount = SCREEN_ROWS;
  readonly colsCount = SCREEN_COLS;

  private grid: ScreenCell[][] = [];
  private row = 0;
  private col = 0;
  private savedRow = 0;
  private savedCol = 0;

  private fg = 7;
  private bg = 0;
  private bold = false;
  private reverse = false;

  private scrollTop = 0;
  private scrollBottom = SCREEN_ROWS - 1;

  private parserState: ParserState = 'normal';
  private csiBuf = '';

  constructor() {
    this.reset();
  }

  reset(): void {
    this.grid = Array.from({ length: this.rowsCount }, () =>
      Array.from({ length: this.colsCount }, () => makeBlankCell()),
    );
    this.row = 0;
    this.col = 0;
    this.savedRow = 0;
    this.savedCol = 0;
    this.fg = 7;
    this.bg = 0;
    this.bold = false;
    this.reverse = false;
    this.scrollTop = 0;
    this.scrollBottom = this.rowsCount - 1;
    this.parserState = 'normal';
    this.csiBuf = '';
  }

  feed(text: string): void {
    for (const ch of text) {
      if (this.parserState === 'normal') {
        if (ch === '\x1b') {
          this.parserState = 'esc';
        } else if (ch === '\r') {
          this.col = 0;
        } else if (ch === '\n') {
          this.lineFeed();
        } else if (ch === '\b') {
          if (this.col > 0) this.col--;
        } else if (ch === '\t') {
          const nextTab = Math.min(this.colsCount - 1, (Math.floor(this.col / 8) + 1) * 8);
          this.col = nextTab;
        } else if (ch === '\x07' || ch === '\x00') {
          // BEL / NUL ignored
        } else if (ch.codePointAt(0)! >= 0x20) {
          this.putChar(ch);
        }
      } else if (this.parserState === 'esc') {
        if (ch === '[') {
          this.parserState = 'csi';
          this.csiBuf = '';
        } else if (ch === 'M') {
          // Reverse index
          if (this.row === this.scrollTop) {
            this.scrollDown(1);
          } else if (this.row > 0) {
            this.row--;
          }
          this.parserState = 'normal';
        } else if (ch === '7') {
          this.savedRow = this.row;
          this.savedCol = this.col;
          this.parserState = 'normal';
        } else if (ch === '8') {
          this.row = this.savedRow;
          this.col = this.savedCol;
          this.parserState = 'normal';
        } else {
          this.parserState = 'normal';
        }
      } else if (this.parserState === 'csi') {
        if (ch === '\x1b') {
          this.parserState = 'esc';
          this.csiBuf = '';
        } else {
          const code = ch.charCodeAt(0);
          if (code >= 0x40 && code <= 0x7e) {
            this.handleCsi(ch, this.csiBuf);
            this.parserState = 'normal';
            this.csiBuf = '';
          } else if (code >= 0x20 && code <= 0x3f) {
            if (this.csiBuf.length >= 64) {
              this.parserState = 'normal';
              this.csiBuf = '';
            } else {
              this.csiBuf += ch;
            }
          } else {
            this.parserState = 'normal';
            this.csiBuf = '';
            if (ch === '\r') {
              this.col = 0;
            } else if (ch === '\n') {
              this.lineFeed();
            } else if (code > 0x7e) {
              this.putChar(ch);
            }
          }
        }
      }
    }
  }

  private putChar(ch: string): void {
    const width = charDisplayWidth(ch);
    if (this.col >= this.colsCount) {
      this.col = 0;
      this.lineFeed();
    }
    if (width === 2 && this.col === this.colsCount - 1) {
      // Clear orphan last column and wrap
      this.grid[this.row][this.col] = makeBlankCell(this.fg, this.bg, this.bold, this.reverse);
      this.col = 0;
      this.lineFeed();
    }

    const line = this.grid[this.row];
    // Clean up if overwriting second half of a previous wide char
    if (line[this.col].width === 0 && this.col > 0) {
      line[this.col - 1] = makeBlankCell();
    }
    // Clean up if overwriting first half of a previous wide char
    if (width === 1 && line[this.col].width === 2 && this.col + 1 < this.colsCount) {
      line[this.col + 1] = makeBlankCell();
    }
    if (width === 2 && this.col + 1 < this.colsCount && line[this.col + 1].width === 2 && this.col + 2 < this.colsCount) {
      line[this.col + 2] = makeBlankCell();
    }

    line[this.col] = {
      char: ch,
      fg: this.fg,
      bg: this.bg,
      bold: this.bold,
      reverse: this.reverse,
      width,
    };

    if (width === 2 && this.col + 1 < this.colsCount) {
      line[this.col + 1] = {
        char: '',
        fg: this.fg,
        bg: this.bg,
        bold: this.bold,
        reverse: this.reverse,
        width: 0,
      };
    }

    this.col += width;
  }

  private lineFeed(): void {
    if (this.row === this.scrollBottom) {
      this.scrollUp(1);
    } else if (this.row < this.rowsCount - 1) {
      this.row++;
    }
  }

  private scrollUp(count: number): void {
    for (let i = 0; i < count; i++) {
      this.grid.splice(this.scrollTop, 1);
      this.grid.splice(
        this.scrollBottom,
        0,
        Array.from({ length: this.colsCount }, () => makeBlankCell()),
      );
    }
  }

  private scrollDown(count: number): void {
    for (let i = 0; i < count; i++) {
      this.grid.splice(this.scrollBottom, 1);
      this.grid.splice(
        this.scrollTop,
        0,
        Array.from({ length: this.colsCount }, () => makeBlankCell()),
      );
    }
  }

  private handleCsi(cmd: string, rawParams: string): void {
    const cleaned = rawParams.replace(/^\?/, '');
    const params =
      cleaned === ''
        ? []
        : cleaned.split(';').map((s) => (s === '' ? 0 : Math.max(0, parseInt(s, 10) || 0)));

    switch (cmd) {
      case 'H':
      case 'f': {
        const r = (params[0] || 1) - 1;
        const c = (params[1] || 1) - 1;
        this.row = Math.max(0, Math.min(this.rowsCount - 1, r));
        this.col = Math.max(0, Math.min(this.colsCount - 1, c));
        break;
      }
      case 'A':
        this.row = Math.max(0, Math.min(this.rowsCount - 1, this.row - (params[0] || 1)));
        break;
      case 'B':
        this.row = Math.max(0, Math.min(this.rowsCount - 1, this.row + (params[0] || 1)));
        break;
      case 'C':
        this.col = Math.max(0, Math.min(this.colsCount - 1, this.col + (params[0] || 1)));
        break;
      case 'D':
        this.col = Math.max(0, Math.min(this.colsCount - 1, this.col - (params[0] || 1)));
        break;
      case 'J': {
        const mode = params[0] || 0;
        if (mode === 2 || mode === 3) {
          for (let r = 0; r < this.rowsCount; r++) {
            this.clearRow(r);
          }
        } else if (mode === 0) {
          this.clearLineFrom(this.row, this.col);
          for (let r = this.row + 1; r < this.rowsCount; r++) {
            this.clearRow(r);
          }
        } else if (mode === 1) {
          for (let r = 0; r < this.row; r++) {
            this.clearRow(r);
          }
          for (let c = 0; c <= Math.min(this.col, this.colsCount - 1); c++) {
            this.grid[this.row][c] = makeBlankCell();
          }
        }
        break;
      }
      case 'K': {
        const mode = params[0] || 0;
        if (mode === 0) {
          this.clearLineFrom(this.row, this.col);
        } else if (mode === 1) {
          for (let c = 0; c <= Math.min(this.col, this.colsCount - 1); c++) {
            this.grid[this.row][c] = makeBlankCell();
          }
        } else if (mode === 2) {
          this.clearRow(this.row);
        }
        break;
      }
      case 'm': {
        const list = params.length === 0 ? [0] : params;
        for (let i = 0; i < list.length; i++) {
          const p = list[i];
          if (p === 0) {
            this.fg = 7;
            this.bg = 0;
            this.bold = false;
            this.reverse = false;
          } else if (p === 1) {
            this.bold = true;
          } else if (p === 7) {
            this.reverse = true;
          } else if (p === 22) {
            this.bold = false;
          } else if (p === 27) {
            this.reverse = false;
          } else if (p >= 30 && p <= 37) {
            this.fg = p - 30;
          } else if (p === 38 || p === 48) {
            // Skip extended 256-color (38;5;N) / truecolor (38;2;R;G;B) payloads so
            // color index arguments are never misinterpreted as standard SGR codes.
            const mode = list[i + 1];
            if (mode === 5) i += 2;
            else if (mode === 2) i += 4;
          } else if (p === 39) {
            this.fg = 7;
          } else if (p >= 40 && p <= 47) {
            this.bg = p - 40;
          } else if (p === 49) {
            this.bg = 0;
          } else if (p >= 90 && p <= 97) {
            this.fg = p - 90;
            this.bold = true;
          } else if (p >= 100 && p <= 107) {
            this.bg = p - 100;
          }
        }
        break;
      }
      case 'r': {
        const top = (params[0] || 1) - 1;
        const bottom = (params[1] || this.rowsCount) - 1;
        if (top >= 0 && bottom < this.rowsCount && top < bottom) {
          this.scrollTop = top;
          this.scrollBottom = bottom;
        } else {
          this.scrollTop = 0;
          this.scrollBottom = this.rowsCount - 1;
        }
        this.row = 0;
        this.col = 0;
        break;
      }
      case 's':
        this.savedRow = this.row;
        this.savedCol = this.col;
        break;
      case 'u':
        this.row = this.savedRow;
        this.col = this.savedCol;
        break;
      case 'L': {
        if (this.row < this.scrollTop || this.row > this.scrollBottom) break;
        const maxCount = this.scrollBottom - this.row + 1;
        const count = Math.min(Math.max(1, params[0] || 1), maxCount);
        for (let i = 0; i < count; i++) {
          this.grid.splice(this.scrollBottom, 1);
          this.grid.splice(
            this.row,
            0,
            Array.from({ length: this.colsCount }, () => makeBlankCell()),
          );
        }
        break;
      }
      case 'M': {
        if (this.row < this.scrollTop || this.row > this.scrollBottom) break;
        const maxCount = this.scrollBottom - this.row + 1;
        const count = Math.min(Math.max(1, params[0] || 1), maxCount);
        for (let i = 0; i < count; i++) {
          this.grid.splice(this.row, 1);
          this.grid.splice(
            this.scrollBottom,
            0,
            Array.from({ length: this.colsCount }, () => makeBlankCell()),
          );
        }
        break;
      }
    }
  }

  private clearRow(r: number): void {
    this.grid[r] = Array.from({ length: this.colsCount }, () => makeBlankCell());
  }

  private clearLineFrom(r: number, startCol: number): void {
    const start = Math.max(0, startCol);
    for (let c = start; c < this.colsCount; c++) {
      this.grid[r][c] = makeBlankCell();
    }
  }

  getCursor(): { row: number; col: number } {
    return { row: this.row, col: this.col };
  }

  getLineText(r: number): string {
    if (r < 0 || r >= this.rowsCount) return '';
    return this.grid[r]
      .filter((cell) => cell.width !== 0)
      .map((cell) => cell.char)
      .join('')
      .trimEnd();
  }

  /**
   * Returns contiguous ANSI-styled text runs for terminal row `r`, trimming
   * trailing unstyled blank cells while preserving background-colored padding.
   */
  getLineRuns(r: number): AnsiTextRun[] {
    if (r < 0 || r >= this.rowsCount) return [];
    const visible = this.grid[r].filter((cell) => cell.width !== 0);
    let lastNonBlank = -1;
    for (let i = visible.length - 1; i >= 0; i--) {
      const cell = visible[i];
      const effectiveBg = cell.reverse ? cell.fg : cell.bg;
      if (cell.char !== ' ' || effectiveBg !== 0) {
        lastNonBlank = i;
        break;
      }
    }
    if (lastNonBlank < 0) return [];
    const runs: AnsiTextRun[] = [];
    for (let i = 0; i <= lastNonBlank; i++) {
      const cell = visible[i];
      const colorClass = screenCellColorClass(cell);
      const prev = runs[runs.length - 1];
      if (prev && prev.colorClass === colorClass) {
        prev.text += cell.char;
      } else {
        runs.push(colorClass ? { text: cell.char, colorClass } : { text: cell.char });
      }
    }
    return runs;
  }

  getPlainText(): string {
    const out: string[] = [];
    for (let r = 0; r < this.rowsCount; r++) {
      out.push(this.getLineText(r));
    }
    return out.join('\n');
  }

  getRows(): ScreenCell[][] {
    return this.grid.map((row) => row.map((cell) => ({ ...cell })));
  }
}
