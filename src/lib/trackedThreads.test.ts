// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, PushItem } from '../../shared/types';
import { setDemoModeOverrideForTests } from './demoMode';
import {
  applyDetailToTrackedThread,
  countBadgeUnreadThreads,
  detectUnreadMentions,
  getLastMyFloor,
  getTrackedOwnerKey,
  getTrackedThreadKey,
  loadPersistedTrackedMap,
  MAX_TRACKED_THREADS_PER_OWNER,
  reconcileMyFloorsWithDetail,
  resolveTrackedOwnerKey,
  TRACKED_INACTIVE_TTL_MS,
  TRACKED_THREADS_STORAGE_KEY,
} from './trackedThreads';
import {
  formatTrackedManualCheckNotice,
  isTrackedThreadInactiveOrMuted,
  TRACKED_AUTO_ACTIVE_WINDOW_MS,
  TRACKED_AUTO_CONCURRENCY,
  TRACKED_AUTO_YIELD_MS,
  TRACKED_FETCH_TIMEOUT_MS,
  TRACKED_GLOBAL_COOLDOWN_MS,
  TRACKED_MANUAL_CONCURRENCY,
  TRACKED_MANUAL_THREAD_COOLDOWN_MS,
  TRACKED_MAX_AUTO_CHECK,
  TRACKED_MAX_MANUAL_TAIL_PROBES,
  TRACKED_POLL_PROBE_CONCURRENCY,
  TRACKED_POLL_TIMEOUT_MS,
  TRACKED_PROGRESS_EMIT_INTERVAL_MS,
  TRACKED_RATE_LIMIT_COOLDOWN_MS,
  TRACKED_TAIL_RECENT_WINDOW_MS,
  TRACKED_THREAD_COOLDOWN_MS,
  trackedThreadsStore,
} from './trackedThreadsStore';

function makePush(overrides: Partial<PushItem> & { floor: number; userId: string }): PushItem {
  return {
    tag: '推',
    content: '測試',
    segments: [{ type: 'text', text: overrides.content ?? '測試' }],
    ipDatetime: '12/29 12:00',
    isOp: false,
    media: [],
    ...overrides,
  };
}

function makeDetail(
  board: string,
  id: string,
  pushes: PushItem[],
  extra?: Partial<ArticleDetail>,
): ArticleDetail {
  return {
    id,
    board,
    aid: '#1hC7IIek',
    author: 'opUser (原PO)',
    authorId: 'opUser',
    title: '[討論] 測試文',
    category: '討論',
    cleanTitle: '測試文',
    date: 'Tue Dec 29 12:00:00 2026',
    url: `https://www.ptt.cc/bbs/${board}/${id}.html`,
    lines: [],
    pushes,
    media: [],
    stats: { total: pushes.length, push: pushes.length, boo: 0, arrow: 0, score: pushes.length },
    ...extra,
  };
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

beforeEach(() => {
  const mem = createMemoryStorage();
  vi.stubGlobal('localStorage', mem);
  Object.defineProperty(window, 'localStorage', { value: mem, configurable: true });
  trackedThreadsStore.resetForTests();
});

describe('trackedThreads pure helpers', () => {
  it('normalizes keys case-insensitively and separates guest vs signed-in owners', () => {
    expect(getTrackedOwnerKey(null)).toBe('__guest__');
    expect(getTrackedOwnerKey('  Alice ')).toBe('alice');
    expect(getTrackedThreadKey('Gossiping', 'M.1798530555.A.1aa.html')).toBe(
      getTrackedThreadKey('gossiping', 'M.1798530555.A.1AA'),
    );
  });

  it('reconciles myFloors against authoritative pushes while keeping optimistic floors beyond max', () => {
    const pushes = [
      makePush({ floor: 1, userId: 'bob' }),
      makePush({ floor: 2, userId: 'Alice' }),
      makePush({ floor: 3, userId: 'carol' }),
    ];
    // Floor 1 was a stale optimistic guess that bob actually landed on; floor 5 is not yet in detail
    expect(reconcileMyFloorsWithDetail([1, 5], pushes, 'alice')).toEqual([2, 5]);
  });

  it('detects >>myFloor, @myId (ignoring emails and URLs), and OP replies while skipping self-mentions and deleted pushes', () => {
    const pushes: PushItem[] = [
      // At or before afterFloor -> ignored
      makePush({
        floor: 2,
        userId: 'bob',
        segments: [{ type: 'floorRef', floor: 1, raw: '>>1' }],
      }),
      // Self push mentioning own floor -> ignored for replyToMe
      makePush({
        floor: 3,
        userId: 'alice',
        segments: [{ type: 'floorRef', floor: 1, raw: '>>1' }],
      }),
      // Deleted push -> ignored
      makePush({
        floor: 4,
        userId: 'bob',
        isDeleted: true,
        segments: [{ type: 'text', text: '@alice hi' }],
      }),
      // Email & URL containing @alice -> NOT a mention
      makePush({
        floor: 5,
        userId: 'bob',
        segments: [
          { type: 'text', text: 'mail me test@alice.com or ' },
          { type: 'link', url: 'https://example.com/@alice', label: 'https://example.com/@alice' },
        ],
      }),
      // OP push -> opReply
      makePush({
        floor: 6,
        userId: 'opUser',
        isOp: true,
        segments: [{ type: 'text', text: '感謝大家' }],
      }),
      // Real @alice mention -> replyToMe
      makePush({
        floor: 7,
        userId: 'carol',
        segments: [{ type: 'text', text: '同意 @Alice 說的' }],
      }),
    ];

    expect(
      detectUnreadMentions(pushes, {
        afterFloor: 2,
        myFloors: [1],
        myUsernameLower: 'alice',
        articleAuthorId: 'opUser',
      }),
    ).toEqual({
      hasReplyToMe: true,
      firstReplyFloor: 7,
      hasOpReply: true,
      firstOpReplyFloor: 6,
    });

    // When viewer IS the OP, OP pushes do not raise hasOpReply
    expect(
      detectUnreadMentions([makePush({ floor: 3, userId: 'opUser', isOp: true })], {
        afterFloor: 1,
        myFloors: [],
        myUsernameLower: 'opuser',
        articleAuthorId: 'opUser',
      }),
    ).toEqual({
      hasReplyToMe: false,
      firstReplyFloor: null,
      hasOpReply: false,
      firstOpReplyFloor: null,
    });

    // OP inline reply directly on my floor triggers both replyToMe and opReply
    const withInline = [
      makePush({
        floor: 4,
        userId: 'alice',
        inlineReplies: [{ segments: [{ type: 'text', text: '謝謝回報' }] }],
      }),
    ];
    expect(
      detectUnreadMentions(withInline, {
        afterFloor: 2,
        myFloors: [4],
        myUsernameLower: 'alice',
        articleAuthorId: 'opUser',
      }),
    ).toEqual({
      hasReplyToMe: true,
      firstReplyFloor: 4,
      hasOpReply: true,
      firstOpReplyFloor: 4,
    });
  });

  it('excludes muted and deleted threads from badge unread summary', () => {
    const base = {
      board: 'Test',
      title: 't',
      author: 'op',
      date: '12/29',
      source: 'manual' as const,
      lastSeenFloor: 1,
      latestKnownFloor: 4,
      unreadCount: 3,
      myFloors: [],
      hasReplyToMe: false,
      firstReplyFloor: null,
      hasOpReply: false,
      firstOpReplyFloor: null,
      createdAt: 1,
      updatedAt: 1,
      lastCheckedAt: 0,
    };
    expect(
      countBadgeUnreadThreads([
        { ...base, articleId: 'M.1.A.001', hasReplyToMe: true },
        { ...base, articleId: 'M.1.A.002', muted: true, unreadCount: 10 },
        { ...base, articleId: 'M.1.A.003', deleted: true, unreadCount: 5 },
        { ...base, articleId: 'M.1.A.004', unreadCount: 0, latestKnownFloor: 1 },
      ]),
    ).toEqual({ totalUnreadPushes: 3, unreadThreadCount: 1, hasReplyToMe: true });
  });
});

describe('trackedThreadsStore lifecycle & throttled HTTPS checker', () => {
  it('upgrades source priority, isolates accounts, prunes >30d non-pinned & caps per owner, and persists', () => {
    const now = 1_800_000_000_000;
    trackedThreadsStore.upsert('alice', {
      board: 'MobileComm',
      articleId: 'M.1.A.001',
      title: '測試',
      author: 'op',
      source: 'manual',
      now,
    });
    const pushed = trackedThreadsStore.recordOwnPush(
      'alice',
      {
        board: 'mobilecomm',
        articleId: 'M.1.A.001',
        title: '測試',
        author: 'op',
        committedFloors: [10],
        currentMaxFloor: 10,
      },
      now + 1000,
    );
    expect(pushed?.source).toBe('auto_push');
    expect(getLastMyFloor(pushed!)).toBe(10);

    // Bob's bucket is completely isolated
    expect(trackedThreadsStore.getSnapshot('bob').threads).toHaveLength(0);

    // Stale (>30d) non-pinned item is pruned, pinned stale item is kept
    trackedThreadsStore.upsert('alice', {
      board: 'Test',
      articleId: 'M.1.A.002',
      title: 'pinned-old',
      author: 'op',
      source: 'manual',
      now: now - TRACKED_INACTIVE_TTL_MS - 10_000,
    });
    trackedThreadsStore.togglePinned('alice', 'Test', 'M.1.A.002', now);
    // Simulate persisted old non-pinned entry
    const raw = JSON.parse(window.localStorage.getItem(TRACKED_THREADS_STORAGE_KEY) || '{}');
    raw.byOwner.alice.threads.push({
      board: 'Test',
      articleId: 'M.1.A.003',
      title: 'stale-old',
      author: 'op',
      date: '',
      source: 'manual',
      lastSeenFloor: 0,
      latestKnownFloor: 0,
      unreadCount: 0,
      myFloors: [],
      hasReplyToMe: false,
      firstReplyFloor: null,
      hasOpReply: false,
      firstOpReplyFloor: null,
      createdAt: 1,
      updatedAt: 1,
      lastCheckedAt: 0,
    });
    window.localStorage.setItem(TRACKED_THREADS_STORAGE_KEY, JSON.stringify(raw));
    const reloaded = loadPersistedTrackedMap(now);
    expect(reloaded.alice.map((t) => t.articleId)).toContain('M.1.A.001');
    expect(reloaded.alice.map((t) => t.articleId)).not.toContain('M.1.A.003');

    // Cap enforcement
    trackedThreadsStore.resetForTests();
    window.localStorage.clear();
    for (let i = 1; i <= MAX_TRACKED_THREADS_PER_OWNER + 15; i++) {
      trackedThreadsStore.upsert('alice', {
        board: 'Test',
        articleId: `M.${i}.A.001`,
        title: `T${i}`,
        author: 'op',
        source: 'manual',
        now: now + i,
      });
    }
    expect(trackedThreadsStore.getSnapshot('alice').threads).toHaveLength(
      MAX_TRACKED_THREADS_PER_OWNER,
    );
  });

  it('enforces concurrency=2, cooldowns, Demo/18+/404 guards, active-article skip, and warm poll reuse', async () => {
    const t0 = 1_800_000_000_000;
    for (let i = 1; i <= 4; i++) {
      trackedThreadsStore.upsert('alice', {
        board: i === 4 ? 'Gossiping' : 'Test',
        articleId: `M.${i}.A.001`,
        title: `Art ${i}`,
        author: 'opUser',
        source: 'auto_push',
        lastSeenFloor: 1,
        latestKnownFloor: 1,
        myFloors: [1],
        now: t0,
      });
    }
    // Demo mode makes zero requests
    const fetchSpy = vi.fn();
    const pollSpy = vi.fn();
    const demoRes = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: false,
      now: t0 + 1000,
      deps: {
        fetchDetail: fetchSpy,
        pollOnce: pollSpy,
        hasPollingSession: () => false,
        isNative: () => false,
        isDemo: () => true,
      },
    });
    expect(demoRes.checkedCount).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();

    let inFlight = 0;
    let maxInFlight = 0;
    const pollMock = vi.fn(async ({ articleId }: { articleId: string }) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight--;
      if (articleId === 'M.1.A.001') {
        return {
          status: 'updated' as const,
          basePushCount: 1,
          totalPushes: 2,
          pushes: [
            makePush({
              floor: 2,
              userId: 'bob',
              segments: [{ type: 'floorRef', floor: 1, raw: '>>1' }],
            }),
          ],
          media: [],
        };
      }
      return { status: 'idle' as const };
    });
    const fetchMock = vi.fn(async ({ board, articleId }: { board: string; articleId: string }) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight--;
      if (articleId === 'M.2.A.001') {
        throw new Error('文章不存在或已被刪除');
      }
      if (board === 'Gossiping') {
        return makeDetail(board, articleId, [], { requiresOver18: true });
      }
      return makeDetail(board, articleId, [
        makePush({ floor: 1, userId: 'alice' }),
        makePush({ floor: 2, userId: 'carol' }),
      ]);
    });

    const sleepSpy = vi.fn(async () => {});
    const setItemSpy = vi.spyOn(window.localStorage, 'setItem');
    setItemSpy.mockClear();

    const deps = {
      fetchDetail: fetchMock,
      pollOnce: pollMock,
      hasPollingSession: (_b: string, id: string) => id === 'M.1.A.001',
      isNative: () => true,
      isDemo: () => false,
      sleep: sleepSpy,
    };

    const res = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: false,
      activeArticleKey: 'Test:M.3.A.001', // actively open -> skipped
      now: t0 + 1000,
      deps,
    });
    expect(res.checkedCount).toBe(3); // M.1 (poll), M.2 (404), M.4 (over18); M.3 skipped
    expect(maxInFlight).toBe(TRACKED_AUTO_CONCURRENCY); // auto check runs sequentially (1)
    expect(sleepSpy).toHaveBeenCalledTimes(2); // yields between 3 items (not before 1st or after last)
    expect(sleepSpy).toHaveBeenCalledWith(TRACKED_AUTO_YIELD_MS, expect.any(AbortSignal));
    expect(setItemSpy).toHaveBeenCalledTimes(1); // single batched localStorage flush
    expect(pollMock).toHaveBeenCalledTimes(1);

    const t1 = trackedThreadsStore.getThread('alice', 'Test', 'M.1.A.001')!;
    expect(t1.unreadCount).toBe(1);
    expect(t1.hasReplyToMe).toBe(true);
    expect(t1.firstReplyFloor).toBe(2);

    const t2 = trackedThreadsStore.getThread('alice', 'Test', 'M.2.A.001')!;
    expect(t2.deleted).toBe(true);

    const t4 = trackedThreadsStore.getThread('alice', 'Gossiping', 'M.4.A.001')!;
    expect(t4.requiresOver18).toBe(true);

    // Immediate re-check is blocked by global cooldown
    const skipped = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: false,
      now: t0 + 2000,
      deps,
    });
    expect(skipped.skippedByCooldown).toBe(true);
    expect(skipped.checkedCount).toBe(0);

    // After cooldown expires (still over18Confirmed=false): M.2 (deleted) and M.4 (over18) are skipped; M.3 is checked now that it's closed
    fetchMock.mockClear();
    pollMock.mockClear();
    const afterCooldown = t0 + 1000 + Math.max(TRACKED_GLOBAL_COOLDOWN_MS, TRACKED_THREAD_COOLDOWN_MS) + 100;
    await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: false,
      now: afterCooldown,
      deps,
    });
    expect(pollMock).toHaveBeenCalledTimes(1); // M.1
    expect(fetchMock).toHaveBeenCalledTimes(1); // M.3 only (M.2 deleted, M.4 over18)

    // Opening M.1 clears unread count & mention flags
    trackedThreadsStore.syncOpenedArticle(
      'alice',
      makeDetail('Test', 'M.1.A.001', [
        makePush({ floor: 1, userId: 'alice' }),
        makePush({ floor: 2, userId: 'bob' }),
      ]),
      afterCooldown + 50,
    );
    const synced = trackedThreadsStore.getThread('alice', 'Test', 'M.1.A.001')!;
    expect(synced.unreadCount).toBe(0);
    expect(synced.hasReplyToMe).toBe(false);
    expect(synced.firstReplyFloor).toBeNull();
  });

  it('caps auto checks at 10 active (<=7d or pinned) threads and allows concurrency=2 + >7d on manual force refresh', async () => {
    const now = 1_800_000_000_000;
    // 12 fresh non-pinned threads
    for (let i = 1; i <= 12; i++) {
      trackedThreadsStore.upsert('alice', {
        board: 'Test',
        articleId: `M.${100 + i}.A.001`,
        title: `Fresh ${i}`,
        author: 'op',
        source: 'manual',
        now: now - i * 60_000,
      });
    }
    // 1 stale (>7d) pinned thread -> MUST still be auto-checked
    trackedThreadsStore.upsert('alice', {
      board: 'Test',
      articleId: 'M.201.A.001',
      title: 'Stale pinned',
      author: 'op',
      source: 'manual',
      now: now - TRACKED_AUTO_ACTIVE_WINDOW_MS - 60_000,
    });
    trackedThreadsStore.togglePinned('alice', 'Test', 'M.201.A.001', now);
    // 1 stale (>7d) non-pinned thread -> skipped on auto, checked on manual force
    trackedThreadsStore.upsert('alice', {
      board: 'Test',
      articleId: 'M.202.A.001',
      title: 'Stale unpinned',
      author: 'op',
      source: 'manual',
      now: now - TRACKED_AUTO_ACTIVE_WINDOW_MS - 120_000,
    });

    const checkedIds: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const sleepSpy = vi.fn(async () => {});
    const setItemSpy = vi.spyOn(window.localStorage, 'setItem');
    setItemSpy.mockClear();

    const deps = {
      fetchDetail: vi.fn(async ({ board, articleId }: { board: string; articleId: string }) => {
        checkedIds.push(articleId);
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 10));
        inFlight--;
        return makeDetail(board, articleId, []);
      }),
      pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
      hasPollingSession: () => false,
      isNative: () => true,
      isDemo: () => false,
      sleep: sleepSpy,
    };

    const autoRes = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      now,
      deps,
    });
    expect(autoRes.checkedCount).toBe(TRACKED_MAX_AUTO_CHECK);
    expect(maxInFlight).toBe(TRACKED_AUTO_CONCURRENCY);
    expect(checkedIds).toContain('M.201.A.001'); // pinned stale included
    expect(checkedIds).not.toContain('M.202.A.001'); // unpinned stale excluded
    expect(sleepSpy).toHaveBeenCalledTimes(TRACKED_MAX_AUTO_CHECK - 1);
    expect(setItemSpy).toHaveBeenCalledTimes(1);

    // Manual force refresh within 15s skips the 10 threads just checked by auto and checks only the remaining 3 active threads
    checkedIds.length = 0;
    maxInFlight = 0;
    sleepSpy.mockClear();
    setItemSpy.mockClear();
    const immediateForceRes = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      now: now + 1000,
      deps,
    });
    expect(immediateForceRes.checkedCount).toBe(3);
    expect(immediateForceRes.skippedInactiveCount).toBe(1);
    expect(checkedIds).not.toContain('M.202.A.001'); // stale unpinned deferred to `scope: 'inactive'`

    // After the 15s manual per-thread cooldown elapses, default manual force checks all 13 active threads with concurrency=4 and 0 yields
    checkedIds.length = 0;
    maxInFlight = 0;
    sleepSpy.mockClear();
    setItemSpy.mockClear();
    const forceRes = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      now: now + TRACKED_MANUAL_THREAD_COOLDOWN_MS + 2000,
      deps,
    });
    expect(TRACKED_MANUAL_CONCURRENCY).toBe(4);
    expect(forceRes.checkedCount).toBe(13);
    expect(forceRes.skippedInactiveCount).toBe(1);
    expect(checkedIds).not.toContain('M.202.A.001');
    expect(maxInFlight).toBe(TRACKED_MANUAL_CONCURRENCY);
    expect(sleepSpy).not.toHaveBeenCalled();
    expect(setItemSpy).toHaveBeenCalledTimes(1);

    // Repeating manual refresh immediately when all active threads were just checked reports skippedByCooldown
    checkedIds.length = 0;
    const repeatForceRes = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      now: now + TRACKED_MANUAL_THREAD_COOLDOWN_MS + 3000,
      deps,
    });
    expect(repeatForceRes.checkedCount).toBe(0);
    expect(repeatForceRes.skippedByCooldown).toBe(true);
    expect(checkedIds).toHaveLength(0);

    // Explicit `scope: 'inactive'` checks stale (>7d) and muted threads without touching fresh active ones
    trackedThreadsStore.toggleMuted('alice', 'Test', 'M.101.A.001', now);
    checkedIds.length = 0;
    const inactiveRes = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      scope: 'inactive',
      now: now + TRACKED_MANUAL_THREAD_COOLDOWN_MS * 3,
      deps,
    });
    expect(inactiveRes.checkedCount).toBe(2);
    expect(checkedIds).toEqual(expect.arrayContaining(['M.101.A.001', 'M.202.A.001']));
    expect(isTrackedThreadInactiveOrMuted(trackedThreadsStore.getThread('alice', 'Test', 'M.101.A.001')!, now)).toBe(true);
  });

  it('preserves unread reply/OP flags when syncOpenedArticle receives a stale snapshot below latestKnownFloor', () => {
    const now = 1_800_000_000_000;
    trackedThreadsStore.recordOwnPush(
      'alice',
      {
        board: 'MobileComm',
        articleId: 'M.300.A.001',
        title: 'Stale sync test',
        author: 'op',
        committedFloors: [1],
        currentMaxFloor: 10,
      },
      now,
    );
    const updated = trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      now: now + 1000,
      deps: {
        fetchDetail: vi.fn(async () =>
          makeDetail('MobileComm', 'M.300.A.001', [
            makePush({ floor: 1, userId: 'alice' }),
            makePush({ floor: 10, userId: 'bob' }),
            makePush({ floor: 11, userId: 'op', isOp: true }),
            makePush({
              floor: 12,
              userId: 'carol',
              segments: [{ type: 'floorRef', floor: 1, raw: '>>1' }],
            }),
          ]),
        ),
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    return updated.then(() => {
      const before = trackedThreadsStore.getThread('alice', 'MobileComm', 'M.300.A.001')!;
      expect(before.unreadCount).toBe(2);
      expect(before.hasReplyToMe).toBe(true);
      expect(before.firstReplyFloor).toBe(12);
      expect(before.hasOpReply).toBe(true);
      expect(before.firstOpReplyFloor).toBe(11);

      // Stale 10F snapshot (e.g. desktop pane still mounted) must keep both flags intact
      trackedThreadsStore.syncOpenedArticle(
        'alice',
        makeDetail('MobileComm', 'M.300.A.001', [
          makePush({ floor: 1, userId: 'alice' }),
          makePush({ floor: 10, userId: 'bob' }),
        ]),
        now + 2000,
      );
      const afterStale = trackedThreadsStore.getThread('alice', 'MobileComm', 'M.300.A.001')!;
      expect(afterStale.unreadCount).toBe(2);
      expect(afterStale.hasReplyToMe).toBe(true);
      expect(afterStale.firstReplyFloor).toBe(12);
      expect(afterStale.hasOpReply).toBe(true);
      expect(afterStale.firstOpReplyFloor).toBe(11);

      // Partial 11F snapshot clears OP flag (at 11F) while keeping reply flag (at 12F)
      trackedThreadsStore.syncOpenedArticle(
        'alice',
        makeDetail('MobileComm', 'M.300.A.001', [
          makePush({ floor: 1, userId: 'alice' }),
          makePush({ floor: 10, userId: 'bob' }),
          makePush({ floor: 11, userId: 'op', isOp: true }),
        ]),
        now + 2500,
      );
      const afterPartial = trackedThreadsStore.getThread('alice', 'MobileComm', 'M.300.A.001')!;
      expect(afterPartial.unreadCount).toBe(1);
      expect(afterPartial.hasOpReply).toBe(false);
      expect(afterPartial.firstOpReplyFloor).toBeNull();
      expect(afterPartial.hasReplyToMe).toBe(true);
      expect(afterPartial.firstReplyFloor).toBe(12);

      // Full 12F snapshot clears everything
      trackedThreadsStore.syncOpenedArticle(
        'alice',
        makeDetail('MobileComm', 'M.300.A.001', [
          makePush({ floor: 1, userId: 'alice' }),
          makePush({ floor: 10, userId: 'bob' }),
          makePush({ floor: 11, userId: 'op', isOp: true }),
          makePush({ floor: 12, userId: 'carol' }),
        ]),
        now + 3000,
      );
      const afterFull = trackedThreadsStore.getThread('alice', 'MobileComm', 'M.300.A.001')!;
      expect(afterFull.unreadCount).toBe(0);
      expect(afterFull.hasReplyToMe).toBe(false);
      expect(afterFull.firstReplyFloor).toBeNull();
    });
  });

  it('hydrates trailing delta via pollOnce after native cold-start fetchDetail when a polling session opens', async () => {
    const now = 1_800_000_000_000;
    trackedThreadsStore.upsert('alice', {
      board: 'Test',
      articleId: 'M.301.A.001',
      title: 'Cold start',
      author: 'op',
      source: 'auto_push',
      lastSeenFloor: 1,
      latestKnownFloor: 1,
      myFloors: [1],
      now,
    });
    let sessionReady = false;
    const pollMock = vi.fn(async () => ({
      status: 'updated' as const,
      pushes: [
        makePush({
          floor: 2,
          userId: 'bob',
          segments: [{ type: 'floorRef', floor: 1, raw: '>>1' }],
        }),
      ],
      totalPushes: 2,
    }));
    const res = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      now: now + 1000,
      deps: {
        fetchDetail: vi.fn(async () => {
          sessionReady = true;
          // Static HTML still lags behind nchan `/poll` and only has 1F
          return makeDetail('Test', 'M.301.A.001', [makePush({ floor: 1, userId: 'alice' })]);
        }),
        pollOnce: pollMock,
        hasPollingSession: () => sessionReady,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    expect(res.checkedCount).toBe(1);
    expect(res.updatedCount).toBe(1);
    expect(pollMock).toHaveBeenCalledTimes(1);
    expect(pollMock).toHaveBeenCalledWith(expect.objectContaining({ sincePushCount: 1, longPoll: false }));
    const t = trackedThreadsStore.getThread('alice', 'Test', 'M.301.A.001')!;
    expect(t.latestKnownFloor).toBe(2);
    expect(t.unreadCount).toBe(1);
    expect(t.hasReplyToMe).toBe(true);
    expect(t.firstReplyFloor).toBe(2);
  });

  it('upgrades an in-flight auto check when manual force refresh is requested and does not lock out after transient errors', async () => {
    const now = 1_800_000_000_000;
    trackedThreadsStore.upsert('alice', {
      board: 'Test',
      articleId: 'M.302.A.001',
      title: 'Transient fail',
      author: 'op',
      source: 'manual',
      now,
    });
    trackedThreadsStore.upsert('alice', {
      board: 'Test',
      articleId: 'M.303.A.001',
      title: 'Second',
      author: 'op',
      source: 'manual',
      now: now - 1000,
    });

    // 1. Transient network error leaves lastCheckedAt & global cooldown untouched
    const errRes = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      now: now + 1000,
      yieldMs: 0,
      deps: {
        fetchDetail: vi.fn(async () => {
          throw new Error('Network offline');
        }),
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    expect(errRes.checkedCount).toBe(0);
    expect(trackedThreadsStore.getSnapshot('alice').lastCheckedAt).toBe(0);
    expect(trackedThreadsStore.getThread('alice', 'Test', 'M.302.A.001')!.lastCheckedAt).toBe(0);

    // 2. Immediately subsequent auto check is NOT blocked by cooldown, and a manual force call aborts & supersedes it
    let autoAborted = false;
    let resolveAutoFetch!: (d: ArticleDetail) => void;
    const autoFetch = vi.fn(
      ({ signal }: { signal?: AbortSignal }) =>
        new Promise<ArticleDetail>((resolve, reject) => {
          resolveAutoFetch = resolve;
          signal?.addEventListener(
            'abort',
            () => {
              autoAborted = true;
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true },
          );
        }),
    );
    const autoPromise = trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      now: now + 2000,
      deps: {
        fetchDetail: autoFetch,
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    expect(trackedThreadsStore.getSnapshot('alice').checking).toBe(true);
    expect(trackedThreadsStore.getSnapshot('alice').checkingManual).toBe(false);

    const forceFetch = vi.fn(
      async (params: {
        board: string;
        articleId: string;
        refresh?: boolean;
        timeoutMs?: number;
        retryOnTransient5xx?: boolean;
      }) => {
        // Native cold-start manual refresh avoids `_t=` cache-busting and uses tight non-retrying fetch
        expect(params.refresh).toBe(false);
        expect(params.timeoutMs).toBe(TRACKED_FETCH_TIMEOUT_MS);
        expect(params.retryOnTransient5xx).toBe(false);
        return makeDetail(params.board, params.articleId, [makePush({ floor: 1, userId: 'bob' })]);
      },
    );
    const forcePromise = trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      now: now + 2100,
      deps: {
        fetchDetail: forceFetch,
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    expect(autoAborted).toBe(true);
    expect(trackedThreadsStore.getSnapshot('alice').checkingManual).toBe(true);
    // Keep TS happy if abort fired synchronously before resolveAutoFetch usage
    void resolveAutoFetch;

    const [, forceRes] = await Promise.all([autoPromise, forcePromise]);
    expect(forceRes.checkedCount).toBe(2);
    expect(forceFetch).toHaveBeenCalledTimes(2);
    expect(trackedThreadsStore.getSnapshot('alice').checking).toBe(false);
    expect(trackedThreadsStore.getSnapshot('alice').checkingManual).toBe(false);
    expect(trackedThreadsStore.getSnapshot('alice').lastCheckedAt).toBe(now + 2100);
  });

  it('resolves tracked owner key consistently across auth states', () => {
    expect(
      resolveTrackedOwnerKey({
        isAuthenticated: true,
        accountState: 'connected',
        username: 'Alice',
        savedUsername: 'bob',
      }),
    ).toBe('alice');
    expect(
      resolveTrackedOwnerKey({
        isAuthenticated: false,
        accountState: 'offline_ready',
        username: 'staleUser',
        savedUsername: 'Bob',
        effectiveUsername: 'staleUser',
      }),
    ).toBe('bob');
    expect(
      resolveTrackedOwnerKey({
        isAuthenticated: false,
        accountState: 'logged_out',
        username: 'Alice',
        savedUsername: 'Alice',
      }),
    ).toBe('__guest__');
  });

  it('handles Object.prototype owner keys like constructor and rejects non-object or array byOwner', () => {
    window.localStorage.setItem(
      TRACKED_THREADS_STORAGE_KEY,
      JSON.stringify({ version: 1, byOwner: [] }),
    );
    const fromArray = loadPersistedTrackedMap();
    expect(Object.getPrototypeOf(fromArray)).toBeNull();
    expect(Object.keys(fromArray)).toEqual([]);

    window.localStorage.setItem(
      TRACKED_THREADS_STORAGE_KEY,
      JSON.stringify({ version: 1, byOwner: 'corrupt' }),
    );
    expect(Object.keys(loadPersistedTrackedMap())).toEqual([]);

    trackedThreadsStore.resetForTests();
    expect(trackedThreadsStore.getSnapshot('constructor').threads).toEqual([]);
    trackedThreadsStore.upsert('constructor', {
      board: 'Test',
      articleId: 'M.1.A.999',
      title: 'Prototype safety',
      author: 'op',
      source: 'manual',
      now: 1_800_000_000_000,
    });
    expect(trackedThreadsStore.getThread('constructor', 'Test', 'M.1.A.999')?.title).toBe(
      'Prototype safety',
    );
    expect(trackedThreadsStore.getSnapshot('constructor').threads).toHaveLength(1);
    expect(trackedThreadsStore.getSnapshot('toString').threads).toEqual([]);
  });

  it('passes latestKnownPushCount (not max floor) when polling Nest articles with deleted floor gaps', async () => {
    const now = 1_800_000_000_000;
    trackedThreadsStore.upsert('alice', {
      board: 'Test',
      articleId: 'M.400.A.001',
      title: 'Nest gap',
      author: 'op',
      source: 'manual',
      now,
    });
    // Floors 1, 2, 4, 5 (3F deleted): 4 pushes, maxFloor = 5
    const detail = makeDetail('Test', 'M.400.A.001', [
      makePush({ floor: 1, userId: 'u1' }),
      makePush({ floor: 2, userId: 'u2' }),
      makePush({ floor: 4, userId: 'u4' }),
      makePush({ floor: 5, userId: 'u5' }),
    ]);
    trackedThreadsStore.syncOpenedArticle('alice', detail, now + 100);
    const saved = trackedThreadsStore.getThread('alice', 'Test', 'M.400.A.001')!;
    expect(saved.latestKnownFloor).toBe(5);
    expect(saved.latestKnownPushCount).toBe(4);

    const pollMock = vi.fn(async () => ({ status: 'idle' as const }));
    const fetchMock = vi.fn(async () => detail);
    await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      now: now + TRACKED_MANUAL_THREAD_COOLDOWN_MS + 200,
      deps: {
        fetchDetail: fetchMock,
        pollOnce: pollMock,
        hasPollingSession: () => true,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    expect(pollMock).toHaveBeenCalledWith(expect.objectContaining({ sincePushCount: 4 }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not coalesce concurrent checks with different over18Confirmed flags', async () => {
    const now = 1_800_000_000_000;
    trackedThreadsStore.upsert('alice', {
      board: 'Gossiping',
      articleId: 'M.401.A.001',
      title: 'Over18 switch',
      author: 'op',
      source: 'manual',
      now,
    });
    let firstAborted = false;
    const firstFetch = vi.fn(
      ({ signal }: { signal?: AbortSignal }) =>
        new Promise<ArticleDetail>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            firstAborted = true;
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    );
    const secondFetch = vi.fn(async () =>
      makeDetail('Gossiping', 'M.401.A.001', [makePush({ floor: 1, userId: 'bob' })]),
    );
    const p1 = trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: false,
      now: now + 100,
      deps: {
        fetchDetail: firstFetch,
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    const p2 = trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      now: now + 150,
      deps: {
        fetchDetail: secondFetch,
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    expect(firstAborted).toBe(true);
    const [, r2] = await Promise.all([p1, p2]);
    expect(r2.checkedCount).toBe(1);
    expect(secondFetch).toHaveBeenCalledWith(expect.objectContaining({ over18: true }));
  });

  it('preserves unread reply/OP badges and latestKnownPushCount when stale static HTML lags behind /poll (A-5)', () => {
    const staleDetail = makeDetail(
      'Gossiping',
      'M.1798600000.A.999',
      Array.from({ length: 12 }, (_, i) => makePush({ floor: i + 1, userId: `u${i + 1}` })),
    );
    const prior = {
      board: 'Gossiping',
      articleId: 'M.1798600000.A.999',
      title: '[討論] 測試文',
      author: 'opUser',
      date: '12/30',
      source: 'manual' as const,
      lastSeenFloor: 10,
      latestKnownFloor: 15,
      latestKnownPushCount: 15,
      unreadCount: 5,
      myFloors: [2],
      hasReplyToMe: true,
      firstReplyFloor: 13,
      hasOpReply: true,
      firstOpReplyFloor: 14,
      requiresOver18: false,
      deleted: false,
      createdAt: 1000,
      updatedAt: 2000,
      lastCheckedAt: 2000,
    };
    const next = applyDetailToTrackedThread(prior, staleDetail, 'alice', {
      markRead: false,
      now: 3000,
    });
    expect(next.latestKnownFloor).toBe(15);
    expect(next.latestKnownPushCount).toBe(15);
    expect(next.unreadCount).toBe(5);
    expect(next.hasReplyToMe).toBe(true);
    expect(next.firstReplyFloor).toBe(13);
    expect(next.hasOpReply).toBe(true);
    expect(next.firstOpReplyFloor).toBe(14);
  });

  it('keeps Web Demo seeded tracked threads strictly in-memory without reading or writing localStorage', () => {
    const existingReal = JSON.stringify({
      version: 1,
      updatedAt: 1000,
      byOwner: {
        __guest__: [
          {
            board: 'NBA',
            articleId: 'M.1.A.001',
            title: '真實訪客追蹤',
            author: 'real',
            source: 'manual',
            lastSeenFloor: 1,
            latestKnownFloor: 2,
            unreadCount: 1,
            myFloors: [],
            hasReplyToMe: false,
            firstReplyFloor: null,
            hasOpReply: false,
            firstOpReplyFloor: null,
            createdAt: 1000,
            updatedAt: 1000,
            lastCheckedAt: 1000,
          },
        ],
      },
    });
    window.localStorage.setItem(TRACKED_THREADS_STORAGE_KEY, existingReal);
    setDemoModeOverrideForTests({ demoMode: true });
    trackedThreadsStore.resetForTests();
    try {
      // Must NOT hydrate real guest threads while in ephemeral Web Demo mode
      expect(trackedThreadsStore.getSnapshot('__guest__').threads).toHaveLength(0);
      const seeded = trackedThreadsStore.seedDemoThreads('__guest__', [
        {
          board: 'Test',
          articleId: 'M.9.A.999',
          title: 'Demo 範例串',
          author: 'demo',
          date: '12/31',
          source: 'auto_post',
          lastSeenFloor: 1,
          latestKnownFloor: 3,
          unreadCount: 2,
          myFloors: [1],
          hasReplyToMe: false,
          firstReplyFloor: null,
          hasOpReply: false,
          firstOpReplyFloor: null,
          pinned: true,
          createdAt: 2000,
          updatedAt: 2000,
          lastCheckedAt: 2000,
        },
      ]);
      expect(seeded).toBe(true);
      // Opening or marking read must NOT overwrite localStorage
      trackedThreadsStore.syncOpenedArticle(
        '__guest__',
        makeDetail('Test', 'M.9.A.999', [
          makePush({ floor: 1, userId: 'demo' }),
          makePush({ floor: 2, userId: 'u2' }),
          makePush({ floor: 3, userId: 'u3' }),
        ]),
        3000,
      );
      trackedThreadsStore.markRead('__guest__', 'Test', 'M.9.A.999', 4000);
      expect(trackedThreadsStore.getSnapshot('__guest__').threads[0]?.unreadCount).toBe(0);
      expect(window.localStorage.getItem(TRACKED_THREADS_STORAGE_KEY)).toBe(existingReal);
    } finally {
      setDemoModeOverrideForTests(null);
      trackedThreadsStore.resetForTests();
      window.localStorage.removeItem(TRACKED_THREADS_STORAGE_KEY);
    }
  });

  it('emits throttled progressive updates without mid-refresh re-sorting and persists once in finally', async () => {
    vi.useFakeTimers();
    try {
      const now = 1_800_000_000_000;
      vi.setSystemTime(now);
      trackedThreadsStore.upsert('alice', {
        board: 'Test',
        articleId: 'M.501.A.001',
        title: 'Newer read thread',
        author: 'op',
        source: 'manual',
        lastSeenFloor: 1,
        latestKnownFloor: 1,
        now,
      });
      trackedThreadsStore.upsert('alice', {
        board: 'Test',
        articleId: 'M.502.A.001',
        title: 'Older thread that gets unread push',
        author: 'op',
        source: 'manual',
        lastSeenFloor: 1,
        latestKnownFloor: 1,
        now: now - 60_000,
      });
      expect(trackedThreadsStore.getSnapshot('alice').threads.map((t) => t.articleId)).toEqual([
        'M.501.A.001',
        'M.502.A.001',
      ]);

      const resolvers = new Map<string, (d: ArticleDetail) => void>();
      const setItemSpy = vi.spyOn(window.localStorage, 'setItem');
      setItemSpy.mockClear();

      const seen: Array<{
        checking: boolean;
        done: number | null;
        total: number | null;
        order: string[];
        m502Unread: number;
      }> = [];
      const unsub = trackedThreadsStore.subscribe(() => {
        const snap = trackedThreadsStore.getSnapshot('alice');
        seen.push({
          checking: snap.checking,
          done: snap.progress?.done ?? null,
          total: snap.progress?.total ?? null,
          order: snap.threads.map((t) => t.articleId),
          m502Unread: snap.threads.find((t) => t.articleId === 'M.502.A.001')?.unreadCount ?? 0,
        });
      });

      const p = trackedThreadsStore.checkForUpdates('alice', {
        over18Confirmed: true,
        force: true,
        now: now + 1000,
        deps: {
          fetchDetail: vi.fn(
            ({ articleId }: { articleId: string }) =>
              new Promise<ArticleDetail>((resolve) => {
                resolvers.set(articleId, resolve);
              }),
          ),
          pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
          hasPollingSession: () => false,
          isNative: () => true,
          isDemo: () => false,
        },
      });

      expect(seen[0]).toEqual({
        checking: true,
        done: 0,
        total: 2,
        order: ['M.501.A.001', 'M.502.A.001'],
        m502Unread: 0,
      });

      // M.502 resolves first with a new unread push; order must NOT jump until batch finishes
      resolvers.get('M.502.A.001')!(
        makeDetail('Test', 'M.502.A.001', [
          makePush({ floor: 1, userId: 'u1' }),
          makePush({ floor: 2, userId: 'u2' }),
        ]),
      );
      await Promise.resolve();
      await Promise.resolve();
      // Throttled: hasn't emitted yet before 250ms
      expect(seen).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(TRACKED_PROGRESS_EMIT_INTERVAL_MS);
      expect(seen).toHaveLength(2);
      expect(seen[1]).toEqual({
        checking: true,
        done: 1,
        total: 2,
        order: ['M.501.A.001', 'M.502.A.001'],
        m502Unread: 1,
      });
      expect(setItemSpy).not.toHaveBeenCalled();

      // Now M.501 resolves with no new push -> batch finishes, sorts M.502 to top, persists once
      resolvers.get('M.501.A.001')!(
        makeDetail('Test', 'M.501.A.001', [makePush({ floor: 1, userId: 'u1' })]),
      );
      await p;
      unsub();

      const last = seen[seen.length - 1];
      expect(last).toEqual({
        checking: false,
        done: null,
        total: null,
        order: ['M.502.A.001', 'M.501.A.001'],
        m502Unread: 1,
      });
      expect(setItemSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs pollOnce tail catch-up and single refresh refetch on native manual cold-start, keeping refresh: true on web', async () => {
    const now = 1_800_000_000_000;
    trackedThreadsStore.upsert('alice', {
      board: 'Test',
      articleId: 'M.510.A.001',
      title: 'Refetch fallback',
      author: 'op',
      source: 'manual',
      lastSeenFloor: 1,
      latestKnownFloor: 1,
      now,
    });

    let sessionReady = false;
    const fetchMock = vi.fn(async ({ refresh }: { refresh?: boolean }) => {
      sessionReady = true;
      if (!refresh) {
        return makeDetail('Test', 'M.510.A.001', [makePush({ floor: 1, userId: 'u1' })]);
      }
      return makeDetail('Test', 'M.510.A.001', [
        makePush({ floor: 1, userId: 'u1' }),
        makePush({ floor: 2, userId: 'u2' }),
        makePush({ floor: 3, userId: 'u3' }),
      ]);
    });
    const pollMock = vi.fn(async () => ({ status: 'refetch' as const }));

    const res = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      now: now + 1000,
      deps: {
        fetchDetail: fetchMock,
        pollOnce: pollMock,
        hasPollingSession: () => sessionReady,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    expect(res.checkedCount).toBe(1);
    expect(res.updatedCount).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0]).toMatchObject({
      refresh: false,
      timeoutMs: TRACKED_FETCH_TIMEOUT_MS,
      retryOnTransient5xx: false,
    });
    expect(pollMock).toHaveBeenCalledWith(
      expect.objectContaining({ longPoll: false, timeoutMs: TRACKED_POLL_TIMEOUT_MS }),
    );
    expect(fetchMock.mock.calls[1]?.[0]).toMatchObject({ refresh: true });
    expect(trackedThreadsStore.getThread('alice', 'Test', 'M.510.A.001')?.unreadCount).toBe(2);

    // Web/PWA (isNative: false) keeps refresh: true and skips Stage B pollOnce
    const webFetch = vi.fn(async () => makeDetail('Test', 'M.510.A.001', []));
    const webPoll = vi.fn(async () => ({ status: 'idle' as const }));
    await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      now: now + TRACKED_MANUAL_THREAD_COOLDOWN_MS + 2000,
      deps: {
        fetchDetail: webFetch,
        pollOnce: webPoll,
        hasPollingSession: () => false,
        isNative: () => false,
        isDemo: () => false,
      },
    });
    expect(webFetch).toHaveBeenCalledWith(expect.objectContaining({ refresh: true }));
    expect(webPoll).not.toHaveBeenCalled();
  });

  it('uses Stage A checkHtml unchanged fast-path, prioritizes and caps Stage B tail probes, and persists html offset stamp across recordOwnPush', async () => {
    const now = 1_800_000_000_000;
    // 16 active threads: 14 older than 24h (<=7d), 1 within 24h, 1 pinned (>24h), and 1 whose HTML changes
    for (let i = 1; i <= 14; i++) {
      trackedThreadsStore.upsert('alice', {
        board: 'Test',
        articleId: `M.${600 + i}.A.001`,
        title: `Mid ${i}`,
        author: 'op',
        source: 'manual',
        now: now - TRACKED_TAIL_RECENT_WINDOW_MS - i * 60_000,
      });
    }
    trackedThreadsStore.upsert('alice', {
      board: 'Test',
      articleId: 'M.699.A.001',
      title: 'Recent 1h',
      author: 'op',
      source: 'manual',
      now: now - 3600_000,
    });
    trackedThreadsStore.upsert('alice', {
      board: 'Test',
      articleId: 'M.698.A.001',
      title: 'Pinned 3d',
      author: 'op',
      source: 'manual',
      now: now - 3 * 24 * 3600_000,
    });
    trackedThreadsStore.togglePinned('alice', 'Test', 'M.698.A.001', now);

    const probedOrder: string[] = [];
    let probeInFlight = 0;
    let maxProbeInFlight = 0;
    const phases: string[] = [];
    const unsub = trackedThreadsStore.subscribe(() => {
      const ph = trackedThreadsStore.getSnapshot('alice').progress?.phase;
      if (ph && phases[phases.length - 1] !== ph) phases.push(ph);
    });

    const checkHtmlMock = vi.fn(async ({ articleId }: { articleId: string }) => {
      if (articleId === 'M.614.A.001') {
        return {
          status: 'detail' as const,
          detail: makeDetail('Test', articleId, [makePush({ floor: 1, userId: 'bob' })]),
          htmlOffset: 900,
          htmlOffsetSig: 'sig900',
          longPollUrl: `/v1/longpoll?id=${articleId}`,
          pollOffset: 900,
        };
      }
      return {
        status: 'unchanged' as const,
        htmlOffset: 300,
        htmlOffsetSig: 'sig300',
        longPollUrl: `/v1/longpoll?id=${articleId}`,
        pollOffset: 300,
      };
    });
    const probeMock = vi.fn(async ({ longPollUrl }: { longPollUrl: string }) => {
      const id = longPollUrl.split('id=')[1]!;
      probedOrder.push(id);
      probeInFlight++;
      maxProbeInFlight = Math.max(maxProbeInFlight, probeInFlight);
      await new Promise((r) => setTimeout(r, 12));
      probeInFlight--;
      if (id === 'M.699.A.001') {
        return { status: 'changed' as const, size: 420 };
      }
      return { status: 'timeout' as const };
    });
    const fetchMock = vi.fn(async ({ board, articleId }: { board: string; articleId: string }) =>
      makeDetail(board, articleId, [makePush({ floor: 1, userId: 'carol' })]),
    );

    const res = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      now: now + 1000,
      deps: {
        fetchDetail: fetchMock,
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        checkHtml: checkHtmlMock,
        probeLongPoll: probeMock,
        getHtmlStamp: () => ({ offset: 420, offsetSig: 'sig420' }),
        isNative: () => true,
        isDemo: () => false,
      },
    });
    unsub();

    expect(res.checkedCount).toBe(16);
    expect(res.updatedCount).toBe(2); // M.614 (HTML changed) + M.699 (tail probe changed)
    expect(phases).toEqual(['checking', 'tail']);
    expect(probedOrder).toHaveLength(TRACKED_MAX_MANUAL_TAIL_PROBES);
    // Priority: htmlChanged (M.614) -> updatedWithin24h (M.699) -> pinned (M.698)
    expect(probedOrder.slice(0, 3)).toEqual(['M.614.A.001', 'M.699.A.001', 'M.698.A.001']);
    expect(maxProbeInFlight).toBe(TRACKED_POLL_PROBE_CONCURRENCY);
    // Only the 1 thread whose longpoll reported `changed` triggered a refresh refetch
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.objectContaining({ articleId: 'M.699.A.001', refresh: true }),
    );
    expect(trackedThreadsStore.getThread('alice', 'Test', 'M.699.A.001')).toMatchObject({
      lastHtmlOffset: 420,
      lastHtmlOffsetSig: 'sig420',
    });

    // recordOwnPush preserves lastHtmlOffset / lastHtmlOffsetSig, and storage reloads it cleanly
    trackedThreadsStore.recordOwnPush(
      'alice',
      {
        board: 'Test',
        articleId: 'M.699.A.001',
        title: 'Recent 1h',
        author: 'op',
        committedFloors: [2],
        currentMaxFloor: 2,
      },
      now + 2000,
    );
    const reloaded = loadPersistedTrackedMap(now + 2000).alice.find(
      (t) => t.articleId === 'M.699.A.001',
    );
    expect(reloaded?.lastHtmlOffset).toBe(420);
    expect(reloaded?.lastHtmlOffsetSig).toBe('sig420');

    // Stage B is skipped completely for `scope: 'inactive'`
    trackedThreadsStore.toggleMuted('alice', 'Test', 'M.601.A.001', now + 2000);
    probeMock.mockClear();
    await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      scope: 'inactive',
      now: now + TRACKED_MANUAL_THREAD_COOLDOWN_MS + 5000,
      deps: {
        fetchDetail: fetchMock,
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        checkHtml: checkHtmlMock,
        probeLongPoll: probeMock,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    expect(probeMock).not.toHaveBeenCalled();
  });

  it('aborts remaining requests immediately on HTTP 429/503, enforces 60s cooldown, and leaves lastCheckedAt untouched', async () => {
    const now = 1_800_000_000_000;
    for (let i = 1; i <= 6; i++) {
      trackedThreadsStore.upsert('alice', {
        board: 'Test',
        articleId: `M.${700 + i}.A.001`,
        title: `T${i}`,
        author: 'op',
        source: 'manual',
        now: now - i * 1000,
      });
    }

    let abortedSiblings = 0;
    const fetchMock = vi.fn(({ articleId, signal }: { articleId: string; signal?: AbortSignal }) => {
      if (articleId === 'M.701.A.001') {
        const err = new Error('PTT 回傳錯誤狀態碼 (429)') as Error & { status?: number };
        err.status = 429;
        return Promise.reject(err);
      }
      return new Promise<ArticleDetail>((_resolve, reject) => {
        signal?.addEventListener(
          'abort',
          () => {
            abortedSiblings++;
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          },
          { once: true },
        );
      });
    });

    const res = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      now: now + 1000,
      deps: {
        fetchDetail: fetchMock,
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    expect(res.rateLimited).toBe(true);
    expect(res.checkedCount).toBe(0);
    expect(abortedSiblings).toBeGreaterThanOrEqual(1);
    expect(fetchMock).toHaveBeenCalledTimes(TRACKED_MANUAL_CONCURRENCY); // M.705 & M.706 never started
    expect(trackedThreadsStore.getSnapshot('alice').lastCheckedAt).toBe(0);

    // Immediate retry is blocked for TRACKED_RATE_LIMIT_COOLDOWN_MS without calling fetch
    fetchMock.mockClear();
    const blocked = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      now: now + 5_000,
      deps: {
        fetchDetail: fetchMock,
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    expect(blocked).toMatchObject({ checkedCount: 0, skippedByCooldown: true, rateLimited: true });
    expect(fetchMock).not.toHaveBeenCalled();

    // After 60s cooldown, Stage B probe 503 also trips the breaker
    const poll503 = vi.fn(async () => ({ status: 'error' as const, httpStatus: 503 }));
    const res503 = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      now: now + 1000 + TRACKED_RATE_LIMIT_COOLDOWN_MS + 100,
      deps: {
        fetchDetail: vi.fn(async ({ board, articleId }) => makeDetail(board, articleId, [])),
        pollOnce: poll503,
        hasPollingSession: () => true,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    expect(res503.rateLimited).toBe(true);
    expect(formatTrackedManualCheckNotice(res503, 'active')).toEqual({
      kind: 'err',
      message: expect.stringContaining('限流'),
    });
    expect(
      formatTrackedManualCheckNotice({
        checkedCount: 0,
        updatedCount: 0,
        skippedByCooldown: false,
        skippedInactiveCount: 2,
      }),
    ).toEqual({
      kind: 'ok',
      message: expect.stringContaining('2 篇'),
    });
  });

  it('drops half-missing or malformed html offset stamps during loadPersistedTrackedMap sanitization', () => {
    const now = 1_800_000_000_000;
    window.localStorage.setItem(
      TRACKED_THREADS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        byOwner: {
          alice: {
            touchedAt: now,
            threads: [
              {
                board: 'Test',
                articleId: 'M.801.A.001',
                title: 'Bad sig',
                author: 'op',
                date: '',
                source: 'manual',
                lastSeenFloor: 0,
                latestKnownFloor: 0,
                lastHtmlOffset: 100,
                lastHtmlOffsetSig: 'bad sig with spaces!',
                unreadCount: 0,
                myFloors: [],
                hasReplyToMe: false,
                firstReplyFloor: null,
                hasOpReply: false,
                firstOpReplyFloor: null,
                createdAt: now,
                updatedAt: now,
                lastCheckedAt: 0,
              },
            ],
          },
        },
      }),
    );
    const loaded = loadPersistedTrackedMap(now).alice[0]!;
    expect(loaded.lastHtmlOffset).toBeUndefined();
    expect(loaded.lastHtmlOffsetSig).toBeUndefined();
  });

  it('does not coalesce onto a synchronously aborted in-flight check, omits skippedInactiveCount on all-failed runs, and aborts superseded auto scopes', async () => {
    const now = 1_800_000_000_000;
    trackedThreadsStore.upsert('alice', {
      board: 'Test',
      articleId: 'M.810.A.001',
      title: 'Active',
      author: 'op',
      source: 'manual',
      now,
    });
    trackedThreadsStore.upsert('alice', {
      board: 'Test',
      articleId: 'M.811.A.001',
      title: 'Muted',
      author: 'op',
      source: 'manual',
      now,
    });
    trackedThreadsStore.toggleMuted('alice', 'Test', 'M.811.A.001', now);

    // 1. Same-turn abort + restart must launch a fresh check instead of returning the aborted promise
    const ac1 = new AbortController();
    const fetch1 = vi.fn(
      ({ signal }: { signal?: AbortSignal }) =>
        new Promise<ArticleDetail>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    );
    const fetch2 = vi.fn(async ({ board, articleId }: { board: string; articleId: string }) =>
      makeDetail(board, articleId, [makePush({ floor: 1, userId: 'bob' })]),
    );
    const p1 = trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      signal: ac1.signal,
      now: now + 100,
      deps: {
        fetchDetail: fetch1,
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    ac1.abort();
    const p2 = trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      now: now + 100,
      deps: {
        fetchDetail: fetch2,
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.checkedCount).toBe(0);
    expect(r2.checkedCount).toBe(1);
    expect(fetch2).toHaveBeenCalledTimes(1);

    // 2. When all active candidates fail transiently, do NOT emit skippedInactiveCount (avoids false "no active" toast)
    const failRes = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      now: now + TRACKED_MANUAL_THREAD_COOLDOWN_MS + 500,
      deps: {
        fetchDetail: vi.fn(async () => {
          throw new Error('Network offline');
        }),
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    expect(failRes.checkedCount).toBe(0);
    expect(failRes.skippedInactiveCount).toBeUndefined();
    expect(formatTrackedManualCheckNotice(failRes, 'active')).toBeNull();

    // 3. Auto-check with a different scope aborts the prior auto-check instead of leaving it orphaned
    let firstAutoAborted = false;
    const auto1 = trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: false,
      scope: 'active',
      now: now + TRACKED_GLOBAL_COOLDOWN_MS * 2,
      deps: {
        fetchDetail: vi.fn(
          ({ signal }: { signal?: AbortSignal }) =>
            new Promise<ArticleDetail>((_resolve, reject) => {
              signal?.addEventListener('abort', () => {
                firstAutoAborted = true;
                const err = new Error('Aborted');
                err.name = 'AbortError';
                reject(err);
              });
            }),
        ),
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    const auto2 = trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: false,
      scope: 'inactive',
      now: now + TRACKED_GLOBAL_COOLDOWN_MS * 2,
      deps: {
        fetchDetail: fetch2,
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        isNative: () => true,
        isDemo: () => false,
      },
    });
    expect(firstAutoAborted).toBe(true);
    await Promise.all([auto1, auto2]);
  });

  it('trips IP-level rate-limit breaker on HTTP 403 across accounts and stops after 3 consecutive errors', async () => {
    trackedThreadsStore.resetForTests();
    const baseNow = 1_800_000_000_000;
    for (let i = 1; i <= 5; i++) {
      trackedThreadsStore.upsert('alice', {
        board: 'Test',
        articleId: `M.170000000${i}.A.001`,
        title: `Post ${i}`,
        author: 'op',
        source: 'manual',
        now: baseNow,
      });
    }
    trackedThreadsStore.upsert('bob', {
      board: 'Test',
      articleId: 'M.1700000099.A.001',
      title: 'Bob Post',
      author: 'op',
      source: 'manual',
      now: baseNow,
    });

    // 3 consecutive transient errors abort the remaining batch without issuing all 5 calls
    const errFetch = vi.fn(async () => {
      throw new Error('network down');
    });
    const errRes = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: false,
      now: baseNow + 1_000,
      deps: {
        fetchDetail: errFetch,
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        isNative: () => false,
        isDemo: () => false,
      },
    });
    expect(errFetch.mock.calls.length).toBeLessThanOrEqual(4);
    expect(errRes.rateLimited).toBeUndefined();

    // HTTP 403 sets IP-level cooldown shared with bob
    const forbiddenFetch = vi.fn(async () => {
      const err = new Error('HTTP 403 Forbidden') as Error & { status?: number };
      err.status = 403;
      throw err;
    });
    const forbiddenRes = await trackedThreadsStore.checkForUpdates('alice', {
      over18Confirmed: true,
      force: true,
      now: baseNow + 2_000,
      deps: {
        fetchDetail: forbiddenFetch,
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        isNative: () => false,
        isDemo: () => false,
      },
    });
    expect(forbiddenRes.rateLimited).toBe(true);

    const bobFetch = vi.fn();
    const bobRes = await trackedThreadsStore.checkForUpdates('bob', {
      over18Confirmed: true,
      force: true,
      now: baseNow + 3_000,
      deps: {
        fetchDetail: bobFetch,
        pollOnce: vi.fn(async () => ({ status: 'idle' as const })),
        hasPollingSession: () => false,
        isNative: () => false,
        isDemo: () => false,
      },
    });
    expect(bobRes.skippedByCooldown).toBe(true);
    expect(bobRes.rateLimited).toBe(true);
    expect(bobFetch).not.toHaveBeenCalled();
  });
});
