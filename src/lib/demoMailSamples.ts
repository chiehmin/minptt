import type { ArticleDetail, MailDetail, MailSummary } from '../../shared/types';
import { buildMailRichLines } from '../../shared/mailLines';
import type { DemoSnapshot } from './demoSnapshot';
import { formatPttArticleDateOnly } from './formatArticleMeta';
import type { TrackedThread } from './trackedThreads';

export const DEMO_MAIL_SAMPLE_COUNT = 5;

export interface DemoMailFixtures {
  mails: MailSummary[];
  details: Map<number, MailDetail>;
}

/**
 * Pure, offline sample inbox fixtures for the read-only Web Demo (`VITE_DEMO_MODE=true`).
 * Always guard calls with `CAN_USE_DEMO_SNAPSHOT && isDemoMode() && !isNativeApp()` so Vite
 * dead-code-eliminates this module from all production mobile and web builds.
 */
export function createDemoMailFixtures(): DemoMailFixtures {
  const mails: MailSummary[] = [
    {
      index: 5,
      date: '12/31',
      author: 'minptt',
      title: '歡迎體驗 MinPtt 線上試用版！',
      isUnread: true,
      isReplied: false,
      isMarked: false,
      isReply: false,
    },
    {
      index: 4,
      date: '12/31',
      author: 'demohelper',
      title: 'Re: [教學] 長按信件即可多選刪除，也支援右滑返回',
      isUnread: true,
      isReplied: false,
      isMarked: false,
      isReply: true,
    },
    {
      index: 3,
      date: '12/30',
      author: 'pttguide',
      title: 'Re: [閒聊] 這週末要一起去看球賽嗎？',
      isUnread: false,
      isReplied: true,
      isMarked: false,
      isReply: true,
    },
    {
      index: 2,
      date: '12/29',
      author: 'sysnote',
      title: '[重要] 帳號安全與保護標記提醒（範例）',
      isUnread: false,
      isReplied: false,
      isMarked: true,
      isReply: false,
    },
    {
      index: 1,
      date: '12/28',
      author: '[備.忘.錄]',
      title: 'Re: [請益] 長標題顯示與左右邊距對齊測試範例信件內容',
      isUnread: false,
      isReplied: false,
      isMarked: false,
      isReply: true,
    },
  ];

  const welcomeLines = [
    '歡迎使用 MinPtt 線上試用版！',
    '',
    '此收件匣為本機靜態範例資料，方便你直接體驗：',
    '  ● 支援 PTT ANSI 彩色信件與引文排版',
    '  ● 點選「選取」或長按信件，測試底部多選刪除列',
    '  ● 閱讀信件時可由螢幕往右滑動返回列表',
    '',
    ': 請問線上試用版會連線到我的 PTT 帳號嗎？',
    '不會。所有試用資料皆在瀏覽器本機模擬，不會進行任何登入或寄信操作。',
    '',
    '--',
    '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 203.0.113.10 (臺灣)',
  ];
  const welcomeRichLines = buildMailRichLines(welcomeLines);
  welcomeRichLines[0] = {
    ...welcomeRichLines[0],
    segments: [{ type: 'text', text: welcomeLines[0], colorClass: 'f2 hl' }],
  };
  welcomeRichLines[3] = {
    ...welcomeRichLines[3],
    segments: [
      { type: 'text', text: '  ● ', colorClass: 'f6 hl' },
      { type: 'text', text: '支援 PTT ' },
      { type: 'text', text: 'ANSI 彩色信件', colorClass: 'f3 hl' },
      { type: 'text', text: '與引文排版' },
    ],
  };

  const makeDetail = (
    mail: MailSummary,
    authorDisplay: string,
    dateFull: string,
    lines: string[],
    richLines?: MailDetail['richLines'],
  ): MailDetail => ({
    index: mail.index,
    author: authorDisplay,
    authorId: mail.author,
    title: mail.title,
    date: dateFull,
    lines,
    richLines: richLines ?? buildMailRichLines(lines),
  });

  const details = new Map<number, MailDetail>([
    [5, makeDetail(mails[0], 'minptt (MinPtt 團隊)', 'Thu Dec 31 09:00:00 2026', welcomeLines, welcomeRichLines)],
    [
      4,
      makeDetail(mails[1], 'demohelper (小幫手)', 'Thu Dec 31 08:20:00 2026', [
        '※ 引述《guest (訪客)》之銘言：',
        ': 要怎麼一次整理很多封舊站內信？',
        '',
        '可以點右上角「選取」，或直接長按任一封信件（電腦版按右鍵）。',
        '勾選多封後，底部操作列會提供「全選」與「刪除」二次確認；',
        '若勾選到帶有 m 保護標記的信件，也會在刪除前先提醒你。',
        '',
        '--',
        '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 203.0.113.11 (臺灣)',
      ]),
    ],
    [
      3,
      makeDetail(mails[2], 'pttguide (球友)', 'Wed Dec 30 21:15:00 2026', [
        '沒問題！那我們週六下午一點半在捷運站出口集合。',
        '到時候先去買飲料再進場看球。',
        '',
        ': 週六下午我有空，大概一點半方便嗎？',
        '',
        '--',
        '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 203.0.113.12 (臺灣)',
      ]),
    ],
    [
      2,
      makeDetail(mails[3], 'sysnote (系統範例)', 'Tue Dec 29 14:40:00 2026', [
        '這是一封帶有 m 保護標記的範例信件。',
        '',
        '在正式 App 中，MinPtt 採零中繼架構，帳密僅加密儲存於裝置本機',
        '（iOS Keychain / Android Keystore），並於批次刪信時依大到小順序執行，',
        '同時提醒已標記 m 的信件可能無法被刪除。',
        '',
        '--',
        '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 203.0.113.13 (臺灣)',
      ]),
    ],
    [
      1,
      makeDetail(mails[4], '[備.忘.錄]', 'Mon Dec 28 19:05:00 2026', [
        '這是寄信備份範例，用來示範已讀信件齊左對齊後更寬敞的標題空間。',
        '',
        '--',
        '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 203.0.113.14 (臺灣)',
      ]),
    ],
  ]);

  return { mails, details };
}

interface DemoThreadSeed {
  board: string;
  articleId: string;
  title: string;
  author: string;
  date: string;
  pushCount: number;
}

const FALLBACK_TRACKED_SEEDS: readonly DemoThreadSeed[] = [
  {
    board: 'Soft_Job',
    articleId: 'M.1797814677.A.688',
    title: '[請益] 如何讓AI撰寫的程式符合內部規範',
    author: 'devguest',
    date: '12/30',
    pushCount: 70,
  },
  {
    board: 'C_Chat',
    articleId: 'M.1798340569.A.F34',
    title: '[Vtub]博衣こより1st Live "Dream Spark"發錢',
    author: 'vtubfan',
    date: '12/30',
    pushCount: 70,
  },
  {
    board: 'NBA',
    articleId: 'M.1798265140.A.C62',
    title: '[BOX ] Nuggets 116:108 Warriors',
    author: 'jason911152',
    date: '12/29',
    pushCount: 70,
  },
  {
    board: 'C_Chat',
    articleId: 'M.1798337279.A.50B',
    title: '[閒聊] 誰再說AI好做遊戲我一定扁他==',
    author: 'gamedev',
    date: '12/29',
    pushCount: 70,
  },
];

function pickSnapshotSeeds(snapshot: DemoSnapshot | null): DemoThreadSeed[] {
  if (!snapshot?.articles) return [...FALLBACK_TRACKED_SEEDS];
  const entries = Object.values(snapshot.articles).filter(
    (a): a is ArticleDetail =>
      Boolean(a && a.board && a.id && a.title && !a.requiresOver18 && a.board !== 'Gossiping'),
  );
  if (entries.length === 0) return [...FALLBACK_TRACKED_SEEDS];

  const picked: DemoThreadSeed[] = [];
  const seenKeys = new Set<string>();
  const seenBoards = new Set<string>();
  const toSeed = (a: ArticleDetail): DemoThreadSeed => ({
    board: a.board,
    articleId: a.id,
    title: a.title,
    author: a.authorId || a.author || 'guest',
    date: formatPttArticleDateOnly(a.date) || '12/30',
    pushCount: Math.max(12, a.pushes?.length ?? 0),
  });

  // Prefer articles with plenty of pushes across distinct boards so jump badges feel realistic
  const sorted = [...entries].sort((a, b) => (b.pushes?.length ?? 0) - (a.pushes?.length ?? 0));
  for (const pass of [0, 1] as const) {
    for (const art of sorted) {
      if (picked.length >= 4) break;
      const key = `${art.board.toLowerCase()}:${art.id}`;
      if (seenKeys.has(key)) continue;
      if (pass === 0 && seenBoards.has(art.board.toLowerCase())) continue;
      seenKeys.add(key);
      seenBoards.add(art.board.toLowerCase());
      picked.push(toSeed(art));
    }
  }
  return picked.length >= 2 ? picked : [...FALLBACK_TRACKED_SEEDS];
}

export function createDemoTrackedThreads(
  snapshot: DemoSnapshot | null,
  now = Date.now(),
): TrackedThread[] {
  const seeds = pickSnapshotSeeds(snapshot);
  const presets = [
    {
      source: 'auto_post' as const,
      pinned: true,
      unread: 5,
      hasReplyToMe: true,
      hasOpReply: false,
      ageMs: 8 * 60_000,
    },
    {
      source: 'auto_push' as const,
      pinned: false,
      unread: 3,
      hasReplyToMe: false,
      hasOpReply: true,
      ageMs: 35 * 60_000,
    },
    {
      source: 'manual' as const,
      pinned: false,
      unread: 2,
      hasReplyToMe: false,
      hasOpReply: false,
      ageMs: 2 * 3600_000,
    },
    {
      source: 'auto_push' as const,
      pinned: false,
      unread: 0,
      hasReplyToMe: false,
      hasOpReply: false,
      ageMs: 14 * 3600_000,
    },
  ] as const;

  return seeds.slice(0, presets.length).map((seed, i) => {
    const preset = presets[i];
    const total = Math.max(10, seed.pushCount);
    const unread = Math.min(preset.unread, total - 1);
    const lastSeen = total - unread;
    const myFloors =
      preset.source === 'auto_post'
        ? [1]
        : preset.source === 'auto_push'
          ? [Math.max(1, lastSeen - 2)]
          : [];
    const updatedAt = now - preset.ageMs;
    return {
      board: seed.board,
      articleId: seed.articleId,
      title: seed.title,
      author: seed.author,
      date: seed.date,
      source: preset.source,
      lastSeenFloor: lastSeen,
      latestKnownFloor: total,
      latestKnownPushCount: total,
      unreadCount: unread,
      myFloors,
      hasReplyToMe: preset.hasReplyToMe,
      firstReplyFloor: preset.hasReplyToMe ? Math.min(total, lastSeen + 2) : null,
      hasOpReply: preset.hasOpReply,
      firstOpReplyFloor: preset.hasOpReply ? Math.min(total, lastSeen + 1) : null,
      pinned: preset.pinned,
      createdAt: updatedAt - 30 * 60_000,
      updatedAt,
      lastCheckedAt: now - 5 * 60_000,
    };
  });
}
