importScripts('lib.js', 'rules.js');

const ALL_TYPES = [
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest',
  'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other',
];
const REDIRECT_PAUSE_MS = 15000; // A tab that we just redirected is never redirected again within this window.
const FIRST_LEARNED = 1000; // Learned swaps have ids from here up, in the order we learned them. The DNR rules are their only store.
const MAX_LEARNED = 500; // Chrome allows 1000 regex rules.

// Changes of the dynamic rules run one after another, because each one reads the rules first.
let queue = Promise.resolve();
const serial = (job) => (queue = queue.then(job, job));

async function getLang() {
  const { lang } = await chrome.storage.sync.get('lang');
  return lang || 'en';
}

// Rule 1 sets Accept-Language on every request. Rule 2 hands the language to the MAIN-world
// navigator override through a Server-Timing response header (read synchronously at document_start).
// Their priority is above the allow rule of earlyRules, which else switches them off.
async function applyRules(keepLearned) {
  const lang = await getLang();
  const { excluded = [] } = await chrome.storage.sync.get('excluded');
  const addRules = lang === 'off' ? [] : [
    {
      id: 1,
      priority: 2,
      condition: { resourceTypes: ALL_TYPES },
      action: {
        type: 'modifyHeaders',
        requestHeaders: [{ header: 'accept-language', operation: 'set', value: LangLock.acceptLanguage(lang) }],
      },
    },
    {
      id: 2,
      priority: 2,
      condition: { resourceTypes: ['main_frame', 'sub_frame'] },
      action: {
        type: 'modifyHeaders',
        responseHeaders: [
          { header: 'server-timing', operation: 'append', value: `langlock;desc="${LangLock.languageList(lang).join(',')}"` },
        ],
      },
    },
    ...earlyRules(lang, 3),
    // The sites excluded in the popup. An allow rule of a higher priority switches off the header rules (priority 2)
    // and the redirect rules (priority 1), for the site's own pages and for the requests that they start.
    ...(excluded.length
      ? [
        { id: 998, priority: 3, condition: { requestDomains: excluded, resourceTypes: ALL_TYPES }, action: { type: 'allow' } },
        { id: 999, priority: 3, condition: { initiatorDomains: excluded, resourceTypes: ALL_TYPES }, action: { type: 'allow' } },
      ]
      : []),
  ];
  const old = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = old.map((r) => r.id).filter((id) => !keepLearned || id < FIRST_LEARNED);
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
}

chrome.runtime.onInstalled.addListener(async () => {
  const { lang } = await chrome.storage.sync.get('lang');
  if (!lang) await chrome.storage.sync.set({ lang: 'en' });
  await serial(() => applyRules(true));
});
chrome.runtime.onStartup.addListener(() => serial(() => applyRules(true))); // Brings back a built-in rule that recover() removed.
chrome.storage.onChanged.addListener((changes) => {
  if (changes.lang) serial(() => applyRules(false));
  else if (changes.excluded) serial(() => applyRules(true));
});

async function redirectTarget(tabId, { candidates, token, tried, pageLang }, from) {
  const key = `tab${tabId}`;
  const now = Date.now();
  const last = (await chrome.storage.session.get(key))[key];
  if (last && new URL(last.to).origin === new URL(from).origin && now - last.at < REDIRECT_PAUSE_MS) return null;
  const url = await LangLock.firstReachable(candidates, from, token, fetch, tried);
  if (url) await chrome.storage.session.set({ [key]: { at: now, from, to: url, pageLang } });
  return url;
}

// The page we redirected from, when this tab just landed on our redirect target. Only once per redirect:
// that page can answer with an error too.
async function undoTarget(tabId, url) {
  const key = `tab${tabId}`;
  const last = (await chrome.storage.session.get(key))[key];
  if (!last?.from || new URL(last.to).origin !== new URL(url).origin || Date.now() - last.at >= REDIRECT_PAUSE_MS) return null;
  await chrome.storage.session.set({ [key]: { at: last.at, to: last.to } });
  return last.from;
}

// The page we redirected to has loaded in the target language: from now on, redirect such URLs before the request.
async function learn(tab, url, target) {
  if (tab.incognito) return;
  const last = (await chrome.storage.session.get(`tab${tab.id}`))[`tab${tab.id}`];
  if (!last?.from || last.to.split('#')[0] !== url.split('#')[0] || (await getLang()) !== target) return;
  const swap = LangLock.swapRule(last.from, last.to, target, last.pageLang);
  const rules = await chrome.declarativeNetRequest.getDynamicRules();
  if (!swap || rules.some((r) => r.condition.regexFilter === swap.regexFilter)) return;
  const learned = rules.map((r) => r.id).filter((id) => id >= FIRST_LEARNED).sort((a, b) => a - b);
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: learned.slice(0, Math.max(0, learned.length + 1 - MAX_LEARNED)),
    addRules: [
      LangLock.redirectRule((learned.at(-1) ?? FIRST_LEARNED - 1) + 1, swap, [last.from, last.to].map((u) => new URL(u).hostname)),
    ],
  });
}

// Safety net: no content script runs on the error page of a redirect loop, so watch the page loads that our rules
// redirected. webRequest shows a DNR redirect as "307 Internal Redirect", but only the first one of a request.
const chains = new Map(); // requestId -> { urls: the redirect chain, ours: a rule redirected it }
const PAGES = { urls: ['<all_urls>'], types: ['main_frame'] };
chrome.webRequest.onBeforeRedirect.addListener(({ requestId, url, redirectUrl, statusLine }) => {
  const chain = chains.get(requestId) || { urls: [url], ours: false };
  chain.urls.push(redirectUrl);
  chain.ours ||= statusLine.includes('Internal Redirect');
  chains.set(requestId, chain);
}, PAGES);

// Chrome reports a redirect loop as net::ERR_ABORTED, the same as a page load that the user stopped. In a loop the same
// URL comes back again and again. One bounce is normal: the site can set its language cookie on the way.
// An error status or a dead host says nothing about "hl" (a transform rule), only about a swap.
async function recover({ tabId, documentLifecycle, error }, urls) {
  const dead = !error || /NAME_NOT_RESOLVED|CONNECTION_REFUSED|ERR_CERT_/.test(error);
  const suspects = dead ? urls : urls.filter((u) => urls.filter((v) => v === u).length > 2);
  const rules = await chrome.declarativeNetRequest.getDynamicRules();
  const bad = rules.filter(({ action, condition }) => {
    if (action.type !== 'redirect' || (dead && action.redirect.transform)) return false;
    return suspects.some((u) => new RegExp(condition.regexFilter).test(u));
  });
  if (!bad.length) return;
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: bad.map((r) => r.id) });
  if (tabId < 0 || documentLifecycle !== 'active') return; // A prerender must not move the page that the user sees.
  // The note pauses content.js on the original page. Without "from" there is nothing to undo or to learn.
  await chrome.storage.session.set({ [`tab${tabId}`]: { at: Date.now(), to: urls[0] } });
  await chrome.tabs.update(tabId, { url: urls[0] });
}
function onEnd(details) {
  const chain = chains.get(details.requestId);
  chains.delete(details.requestId);
  if (chain?.ours && (details.error || details.statusCode >= 400)) serial(() => recover(details, chain.urls));
}
chrome.webRequest.onCompleted.addListener(onEnd, PAGES);
chrome.webRequest.onErrorOccurred.addListener(onEnd, PAGES);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!sender.tab) return false;
  if (msg.type === 'redirect') redirectTarget(sender.tab.id, msg, sender.url).then(sendResponse);
  else if (msg.type === 'undo') undoTarget(sender.tab.id, sender.url).then(sendResponse);
  else {
    if (msg.type === 'landed') serial(() => learn(sender.tab, sender.url, msg.target));
    return false;
  }
  return true;
});
chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(`tab${tabId}`));
