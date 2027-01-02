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
let lastOpenedTabId = null;
let lastOpenedWindowId = null;

function isValidTabId(id) {
  return typeof id === 'number' && id >= 0;
}

function isAppTabUrl(rawUrl, appUrl) {
  return (
    typeof rawUrl === 'string' &&
    (rawUrl === appUrl || rawUrl.startsWith(`${appUrl}?`) || rawUrl.startsWith(`${appUrl}#`))
  );
}

async function focusExistingWindow(windowId) {
  if (typeof windowId !== 'number' || typeof chrome.windows?.update !== 'function') return true;
  let updateInfo = { focused: true };
  if (typeof chrome.windows.get === 'function') {
    const win = await chrome.windows.get(windowId).catch(() => null);
    if (win?.state === 'minimized') {
      updateInfo = { focused: true, state: 'normal' };
    }
  }
  try {
    await chrome.windows.update(windowId, updateInfo);
    return true;
  } catch {
    if (typeof chrome.windows.get === 'function') {
      const stillExists = await chrome.windows.get(windowId).catch(() => null);
      if (!stillExists) return false;
    }
    return true;
  }
}

async function findExistingMinPttTab(appUrl) {
  const existingTabs = await chrome.tabs.query({ url: `${appUrl}*` });
  const committed = existingTabs.find((tab) => isValidTabId(tab?.id));
  if (committed) return committed;

  // `chrome.tabs.query({ url })` ignores uncommitted `pendingUrl` right after creation resolves.
  if (isValidTabId(lastOpenedTabId) && typeof chrome.tabs.get === 'function') {
    const pendingTab = await chrome.tabs.get(lastOpenedTabId).catch(() => null);
    if (
      pendingTab &&
      isValidTabId(pendingTab.id) &&
      (isAppTabUrl(pendingTab.url, appUrl) || isAppTabUrl(pendingTab.pendingUrl, appUrl))
    ) {
      return pendingTab;
    }
  }
  if (typeof lastOpenedWindowId === 'number' && typeof chrome.windows?.get === 'function') {
    const win = await chrome.windows.get(lastOpenedWindowId, { populate: true }).catch(() => null);
    const pendingTab = Array.isArray(win?.tabs)
      ? win.tabs.find(
          (tab) =>
            isValidTabId(tab?.id) &&
            (isAppTabUrl(tab.url, appUrl) || isAppTabUrl(tab.pendingUrl, appUrl)),
        )
      : null;
    if (pendingTab) return pendingTab;
  }
  return null;
}

async function openOrFocusMinPttWindowImpl() {
  const appUrl = chrome.runtime.getURL('index.html');
  try {
    const existing = await findExistingMinPttTab(appUrl);
    if (existing && isValidTabId(existing.id)) {
      await chrome.tabs.update(existing.id, { active: true });
      const focused = await focusExistingWindow(existing.windowId);
      if (focused) {
        lastOpenedTabId = existing.id;
        lastOpenedWindowId = typeof existing.windowId === 'number' ? existing.windowId : null;
        return;
      }
      if (lastOpenedTabId === existing.id) lastOpenedTabId = null;
      if (lastOpenedWindowId === existing.windowId) lastOpenedWindowId = null;
    }
  } catch {
    // Fall through to opening a new standalone app window
  }
  if (typeof chrome.windows?.create === 'function') {
    try {
      const created = await chrome.windows.create({
        url: appUrl,
        type: 'popup',
        width: APP_WINDOW_DEFAULT_WIDTH,
        height: APP_WINDOW_DEFAULT_HEIGHT,
        focused: true,
      });
      if (typeof created?.id === 'number') {
        lastOpenedWindowId = created.id;
        const firstTab = Array.isArray(created.tabs) ? created.tabs[0] : null;
        lastOpenedTabId = isValidTabId(firstTab?.id) ? firstTab.id : null;
        return;
      }
    } catch {
      // Fall back to a normal tab if popup window creation is unsupported/rejected.
    }
  }
  const createdTab = await chrome.tabs.create({ url: appUrl });
  lastOpenedTabId = isValidTabId(createdTab?.id) ? createdTab.id : null;
  lastOpenedWindowId = typeof createdTab?.windowId === 'number' ? createdTab.windowId : null;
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
  if (tabId === lastOpenedTabId) {
    lastOpenedTabId = null;
  }
  void purgeOver18RulesForTab(tabId).catch(() => {});
});

if (typeof chrome.windows?.onRemoved?.addListener === 'function') {
  chrome.windows.onRemoved.addListener((windowId) => {
    if (windowId === lastOpenedWindowId) {
      lastOpenedWindowId = null;
    }
  });
}

chrome.action.onClicked.addListener(() => {
  void openOrFocusMinPttWindow().catch(() => {});
});
