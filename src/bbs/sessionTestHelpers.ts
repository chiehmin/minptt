export class FakePttWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = FakePttWebSocket.CONNECTING;
  binaryType = 'arraybuffer';
  onopen: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: ArrayBuffer | string }) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  sent: string[] = [];

  private readonly onSend: (text: string, ws: FakePttWebSocket) => void;

  constructor(onSend: (text: string, ws: FakePttWebSocket) => void) {
    this.onSend = onSend;
    queueMicrotask(() => {
      this.readyState = FakePttWebSocket.OPEN;
      this.onopen?.({});
    });
  }

  emitScreen(lines: Record<number, string>): void {
    const chunks = ['\x1b[2J'];
    for (const [rowStr, text] of Object.entries(lines)) {
      const r = Number(rowStr) + 1;
      chunks.push(`\x1b[${r};1H${text}`);
    }
    const bytes = new TextEncoder().encode(chunks.join(''));
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    this.onmessage?.({ data: ab });
  }

  /** Emits cursor-addressed updates WITHOUT clearing the terminal (\x1b[2J), matching real PTT keystroke echoes. */
  emitPatch(lines: Record<number, string>): void {
    const chunks = [];
    for (const [rowStr, text] of Object.entries(lines)) {
      const r = Number(rowStr) + 1;
      chunks.push(`\x1b[${r};1H${text}`);
    }
    const bytes = new TextEncoder().encode(chunks.join(''));
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    this.onmessage?.({ data: ab });
  }

  send(data: ArrayBuffer | Uint8Array | string): void {
    const text =
      typeof data === 'string'
        ? data
        : new TextDecoder('utf-8').decode(
            data instanceof ArrayBuffer ? new Uint8Array(data) : data,
          );
    this.sent.push(text);
    queueMicrotask(() => this.onSend(text, this));
  }

  close(): void {
    this.readyState = FakePttWebSocket.CLOSED;
    this.onclose?.({});
  }
}

export const MAIN_MENU_SCREEN: Record<number, string> = {
  0: '【主功能表】                     批踢踢實業坊',
  14: '                      (F)avorite     【 我 的 最愛 】',
  16: '                      (M)ail         【 私人信件區 】',
  22: '                      (G)oodbye         離開，再見…',
  23: ' 主選單  | demo | 線上100人 (h)說明',
};

export const MAIL_MENU_SCREEN: Record<number, string> = {
  0: '【電子郵件】',
  5: '  (R)ead   讀取信件',
  23: ' 郵件選單',
};

export const BOARD_LIST_SCREEN: Record<number, string> = {
  0: '【板主:SYSOP】 測試板                                     看板《Test》',
  1: '[→]閱讀 [z]精華區 [s]選擇看板 [b]進板 [i]看板設定',
  2: '   編號    日 期 作  者       文  章  標  題                             人氣:3',
  18: '●  707    12/27 demo         □ [測試] Hello',
  20: '    ★  !   1/19 mod          □ [公告] 水桶一年+退文起跳',
  23: ' 文章列表  (^P)發表 (y)回應 (X)推文 (d)刪除 (→)閱讀 (b)進板  (←)離開 (h)說明',
};

export function installMockWs(handler: (text: string, ws: FakePttWebSocket) => void) {
  const OriginalWs = globalThis.WebSocket;
  const OriginalWindow = globalThis.window;
  let lastWs: FakePttWebSocket | null = null;

  class MockWs extends FakePttWebSocket {
    constructor() {
      super(handler);
      lastWs = this;
    }
  }

  (globalThis as unknown as Record<string, unknown>).WebSocket = MockWs;
  (globalThis as unknown as Record<string, unknown>).window = {
    location: { protocol: 'https:', host: 'localhost' },
    localStorage: {
      getItem: (k: string) => (k === 'minptt_analytics_opt_out' ? '1' : null),
      setItem: () => {},
      removeItem: () => {},
    },
  };

  return {
    getWs: () => lastWs!,
    restore: () => {
      (globalThis as unknown as Record<string, unknown>).WebSocket = OriginalWs;
      (globalThis as unknown as Record<string, unknown>).window = OriginalWindow;
    },
  };
}
