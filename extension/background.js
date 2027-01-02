// MinPtt Chrome MV3 background service worker.
// Keeps DNR session rules scoped strictly to this extension's own origin (`initiatorDomains`)
// and individual tabs (`tabIds`), cleans up orphaned `over18` rules on tab close/reload,
// and opens/focuses a single standalone app window (`type: 'popup'`) instead of duplicates
// (removing browser tab/bookmarks chrome and preventing extra BBS logins).

const DNR_RULE_WS_ORIGIN_ID = 1;
const DNR_RULE_PTT_NO_COOKIE_ID = 2;
const DNR_RULE_OVER18_BASE_ID = 1000;
const DNR_RULE_OVER18_MAX_ID = 29999;
const EXTENSION_DNR_LOCK_NAME = 'minptt_ext_dnr_over18_lock';
const APP_WINDOW_DEFAULT_WIDTH = 1280;
const APP_WINDOW_DEFAULT_HEIGHT = 840;

async function withCrossTabDnrLock(fn) {
  if (typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function') {
    return navigator.locks.request(EXTENSION_DNR_LOCK_NAME, { ifAvailable: false }, async () =>
      fn(),
    );
  }
  return fn();
}

async function ensureBaseSessionRules(purgeAllOver18 = false) {
  const extId = chrome.runtime.id;
  const dnr = chrome.declarativeNetRequest;
  if (!extId || !dnr?.updateSessionRules) return;
  try {
    await withCrossTabDnrLock(async () => {
      const removeRuleIds = [DNR_RULE_WS_ORIGIN_ID, DNR_RULE_PTT_NO_COOKIE_ID];
      if (purgeAllOver18 && typeof dnr.getSessionRules === 'function') {
        const liveTabIds = new Set();
        let querySucceeded = false;
        try {
          const openTabs = await chrome.tabs.query({
            url: `${chrome.runtime.getURL('index.html')}*`,
          });
          for (const tab of openTabs) {
            if (typeof tab?.id === 'number' && tab.id >= 0) liveTabIds.add(tab.id);
          }
          querySucceeded = true;
        } catch {
          // If querying fails, skip aggressive purge rather than deleting a live tab's rule.
        }
        if (querySucceeded) {
          const existing = await dnr.getSessionRules();
          for (const rule of existing) {
            if (
              typeof rule?.id === 'number' &&
              rule.id >= DNR_RULE_OVER18_BASE_ID &&
              rule.id <= DNR_RULE_OVER18_MAX_ID
            ) {
              const ruleTabs = Array.isArray(rule.condition?.tabIds) ? rule.condition.tabIds : [];
              if (!ruleTabs.some((id) => liveTabIds.has(id))) {
                removeRuleIds.push(rule.id);
              }
            }
          }
        }
      }
      await dnr.updateSessionRules({
        removeRuleIds,
        addRules: [
          {
            id: DNR_RULE_WS_ORIGIN_ID,
            priority: 1,
            action: {
              type: 'modifyHeaders',
              requestHeaders: [
                { header: 'Origin', operation: 'set', value: 'https://term.ptt.cc' },
                { header: 'Cookie', operation: 'remove' },
              ],
              responseHeaders: [{ header: 'Set-Cookie', operation: 'remove' }],
            },
            condition: {
              urlFilter: '|wss://ws.ptt.cc/bbs|',
              isUrlFilterCaseSensitive: true,
              initiatorDomains: [extId],
              resourceTypes: ['websocket'],
            },
          },
          {
            id: DNR_RULE_PTT_NO_COOKIE_ID,
            priority: 1,
            action: {
              type: 'modifyHeaders',
              requestHeaders: [{ header: 'Cookie', operation: 'remove' }],
              responseHeaders: [{ header: 'Set-Cookie', operation: 'remove' }],
            },
            condition: {
              requestDomains: ['www.ptt.cc'],
              initiatorDomains: [extId],
              resourceTypes: ['xmlhttprequest', 'other'],
            },
          },
        ],
      });
    });
  } catch {
    // Also registered idempotently by the extension page before its first request.
  }
}

async function purgeOver18RulesForTab(tabId) {
  const dnr = chrome.declarativeNetRequest;
  if (
    typeof tabId !== 'number' ||
    !dnr?.getSessionRules ||
    !dnr?.updateSessionRules
  ) {
    return;
  }
  try {
    await withCrossTabDnrLock(async () => {
      const existing = await dnr.getSessionRules();
      const staleIds = [];
      for (const rule of existing) {
        if (
          typeof rule?.id === 'number' &&
          rule.id >= DNR_RULE_OVER18_BASE_ID &&
          rule.id <= DNR_RULE_OVER18_MAX_ID &&
          Array.isArray(rule.condition?.tabIds) &&
          rule.condition.tabIds.includes(tabId)
        ) {
          staleIds.push(rule.id);
        }
      }
      if (staleIds.length > 0) {
        await dnr.updateSessionRules({ removeRuleIds: staleIds });
      }
    });
  } catch {
    // Best-effort cleanup; next adapter init/update also retries.
  }
}

let openWindowPromise = null;

async function focusExistingWindow(windowId) {
  if (typeof windowId !== 'number' || typeof chrome.windows?.update !== 'function') return;
  let updateInfo = { focused: true };
  if (typeof chrome.windows.get === 'function') {
    const win = await chrome.windows.get(windowId).catch(() => null);
    if (win?.state === 'minimized') {
      updateInfo = { focused: true, state: 'normal' };
    }
  }
  await chrome.windows.update(windowId, updateInfo).catch(() => {});
}

async function openOrFocusMinPttWindowImpl() {
  const appUrl = chrome.runtime.getURL('index.html');
  try {
    const existingTabs = await chrome.tabs.query({ url: `${appUrl}*` });
    const existing = existingTabs.find((tab) => typeof tab.id === 'number');
    if (existing && typeof existing.id === 'number') {
      await chrome.tabs.update(existing.id, { active: true });
      await focusExistingWindow(existing.windowId);
      return;
    }
  } catch {
    // Fall through to opening a new standalone app window
  }
  if (typeof chrome.windows?.create === 'function') {
    try {
      await chrome.windows.create({
        url: appUrl,
        type: 'popup',
        width: APP_WINDOW_DEFAULT_WIDTH,
        height: APP_WINDOW_DEFAULT_HEIGHT,
        focused: true,
      });
      return;
    } catch {
      // Fall back to a normal tab if popup window creation is unsupported/rejected.
    }
  }
  await chrome.tabs.create({ url: appUrl });
}

function openOrFocusMinPttWindow() {
  if (!openWindowPromise) {
    openWindowPromise = openOrFocusMinPttWindowImpl().finally(() => {
      openWindowPromise = null;
    });
  }
  return openWindowPromise;
}

chrome.runtime.onInstalled.addListener(() => {
  void ensureBaseSessionRules(true).catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  void ensureBaseSessionRules(true).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void purgeOver18RulesForTab(tabId).catch(() => {});
});

chrome.action.onClicked.addListener(() => {
  void openOrFocusMinPttWindow().catch(() => {});
});
