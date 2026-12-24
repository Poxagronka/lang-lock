// Local checks: page scripts see the overridden navigator.language from their very first line, a redirect that lands
// on an error page is undone, and learned swaps redirect before the request. Exits 1 when a check fails.
// Usage: node scripts/navcheck.mjs [lang]
import { createServer } from 'node:http';
import { launch, setTarget } from './browser.mjs';

const LANG = process.argv[2] || 'de-AT';
const PAGE = `<!doctype html><html><head><script>
window.early = [navigator.language, navigator.languages.join(',')].join(' | ');
</script></head><body><p>test</p><iframe src="/frame"></iframe></body></html>`;
const FRAME = `<script>window.early = navigator.language</script>`;

let hits = 0; // Server requests: an unchanged count means the page came from the HTTP cache.
let log = []; // { at, line: "<method> <host><url>", language }
let broken = false; // Then the translations of loop.test and gone.test do not work any more.
const html = (lang, body, headTags = '') => `<!doctype html><html lang="${lang}"><head>${headTags}</head><body>${body}</body></html>`;
const POLISH = `<p>${'Witamy na naszej stronie. Znajdziesz tutaj wszystkie informacje o naszych usługach i cenach. '.repeat(5)}</p>`;
const ENGLISH = `<p>${'Welcome to our site. Here you can find all the information about our services and prices. '.repeat(5)}</p>`;
const TO_EN = '<link rel="alternate" hreflang="en" href="/en/page">';

// The .test sites: /pl/... is Polish, /en/... is English, and other paths are Polish pages with an hreflang link only.
function testSite(req, res, host) {
  const send = (status, body) => res.writeHead(status, { 'content-type': 'text/html' }).end(body);
  if (host === 'www.google.test') return send(req.url.includes('q=busy') ? 429 : 200, html('en', ENGLISH));
  // A bot wall that blocks every browser page load after the first one.
  if (host === 'wall.test' && req.method === 'GET' && log.filter((l) => l.line.startsWith('GET wall.test')).length > 1) return send(403, html('en', 'blocked'));
  if (/^\/en\b/.test(req.url)) {
    if (broken && host === 'loop.test') return res.writeHead(302, { location: req.url.replace('/en', '/pl') }).end();
    if (broken && host === 'gone.test') return send(404, html('en', 'not found'));
    return send(200, html('en', `${ENGLISH}<a id="pl" href="/pl/click">Polski</a>`));
  }
  if (host === 'silent.test') return send(200, html('', 'ok')); // Names no language at all.
  return send(200, html('pl', POLISH, /^\/pl\b/.test(req.url) ? '' : TO_EN));
}
const server = createServer((req, res) => {
  hits++;
  const host = req.headers.host.split(':')[0];
  if (!req.url.startsWith('/favicon')) log.push({ at: Date.now(), line: `${req.method} ${host}${req.url}`, language: req.headers['accept-language'] });
  if (host.endsWith('.test') && host !== 'insecure.test') return testSite(req, res, host);
  // A bot wall: the HEAD check gets 200, the browser navigation gets 403.
  if (req.url === '/en') return res.writeHead(req.method === 'HEAD' ? 200 : 403).end('blocked');
  if (req.url === '/pl') return res.writeHead(200, { 'content-type': 'text/html' }).end(html('pl', POLISH, '<link rel="alternate" hreflang="en" href="/en">'));
  const headers = { 'content-type': 'text/html', 'cache-control': 'max-age=3600' };
  if (req.url === '/own-timing') headers['server-timing'] = 'db;dur=53';
  res.writeHead(200, headers);
  res.end(req.url === '/frame' ? FRAME : PAGE);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

let failed = 0;
const check = (label, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : ` | ${JSON.stringify(detail)}`}`);
};
const { ctx, sw } = await launch([`--host-resolver-rules=MAP en.dead.test ~NOTFOUND, MAP *.test 127.0.0.1:${port}`]);

// Part 1: navigator.language.
await setTarget(sw, LANG);
let page = await ctx.newPage();
const TAGS = LANG.includes('-') ? `${LANG},${LANG.split('-')[0]}` : LANG;
const report = async (label, first = LANG, all = TAGS, timing = `langlock:${all}`) => {
  const early = await page.evaluate(() => window.early);
  const frame = await page.frames()[1]?.evaluate(() => window.early);
  const got = await page.evaluate(() =>
    performance.getEntriesByType('navigation')[0].serverTiming.map((t) => `${t.name}:${t.description}`).join(' '),
  );
  check(`navigator.language: ${label}`, early === `${first} | ${all}` && frame === first && got === timing, { early, frame, got });
};
const base = `http://127.0.0.1:${port}`;
await page.goto(`${base}/`);
await report('http 127.0.0.1 (secure context)');
await page.reload();
await report('reload (HTTP cache)');
await page.goto(`${base}/own-timing`);
await page.goBack();
await report('back (bfcache / cache)');
await page.goto(`${base}/own-timing`);
await report('page with its own Server-Timing', LANG, TAGS, `db: langlock:${TAGS}`);
await page.goto(`http://insecure.test:${port}/`);
await report('http insecure.test (insecure)');
const before = hits;
await page.goto(`${base}/`);
await report('second visit');
check('the second visit came from the HTTP cache', hits === before, { before, hits });
await setTarget(sw, 'fr');
await page.goto(`${base}/`);
await report('target fr, cached page', 'fr', 'fr');
await page.goto('https://example.com/');
const real = await page.evaluate(() => [navigator.language, navigator.languages.join(','), isSecureContext].join(' | '));
check('navigator.language: real https site', real === 'fr | fr | true', real);

// Part 2: redirects. Each open() is a new tab with an empty server log.
await setTarget(sw, 'en');
let navs;
const open = async (url) => {
  await page.close();
  page = await ctx.newPage();
  [log, navs] = [[], []];
  page.on('framenavigated', (f) => f === page.mainFrame() && navs.push(f.url()));
  await page.goto(url).catch(() => {}); // The extension can replace the page while it loads.
};
const lines = () => log.map((l) => l.line);
const learned = () => sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).filter((r) => r.id >= 1000).map((r) => r.condition.regexFilter));
const until = async (test, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (await test()) return true;
  return false;
};
const learns = async (url, n) => (await open(url), until(async () => (await learned()).length === n));
const QUIET_MS = 5000; // Longer than SETTLE_MS plus a redirect: a ping-pong shows up in this time.

await open(`${base}/pl`);
await page.waitForTimeout(QUIET_MS);
check('a redirect to a 403 page is undone, once', navs.map((u) => u.replace(base, '')).join(' ') === '/pl /en /pl', navs);
await open('http://wall.test/pl/a');
await page.waitForTimeout(QUIET_MS);
check('an original page that is blocked too is not undone again', navs.map((u) => u.replace('http://wall.test', '')).join(' ') === '/pl/a /en/a /pl/a', navs);
check('and nothing is learned', (await learned()).length === 0, await learned());

check('first visit redirects and learns', (await learns('http://path.test/pl/a', 1)) && page.url() === 'http://path.test/en/a', [page.url(), await learned()]);
const wait = log.find((l) => l.line === 'GET path.test/en/a')?.at - log[0].at;
check('fast path redirects without the 1500 ms wait', wait < 1000, { wait });
await open('http://path.test/pl/a');
check('second visit sends no request for the old URL', lines().join() === 'GET path.test/en/a', lines());
await open('http://path.test/pl/deep/b?c=1#d');
check('another deep page under the prefix is direct', lines().join() === 'GET path.test/en/deep/b?c=1' && page.url().endsWith('/en/deep/b?c=1#d'), [lines(), page.url()]);
await open('http://path.test/plan');
check('a look-alike path is not rewritten', lines()[0] === 'GET path.test/plan', lines());
await open('http://path.test/en/a');
await page.click('#pl');
check('an in-site click to the old language is not rewritten', await until(() => lines().includes('GET path.test/pl/click')), lines());

await open('http://slow.test/page');
await until(() => page.url().endsWith('/en/page'));
const slow = log.find((l) => l.line === 'GET slow.test/en/page')?.at - log[0].at;
check('<html lang> without a second signal waits for the slow path', slow >= 1500, { slow, lines: lines() });
await open('http://silent.test/a');
await sw.evaluate(async () => {
  const tab = (await chrome.tabs.query({})).find((t) => t.url === 'http://silent.test/a');
  await chrome.storage.session.set({ [`tab${tab.id}`]: { at: Date.now(), from: 'http://silent.test/pl/a', to: tab.url, pageLang: 'pl' } });
});
await page.waitForTimeout(QUIET_MS);
check('a page that names no language confirms nothing', !(await learned()).some((r) => r.includes('silent')), await learned());

// A learned swap that stops working: back to the original page, and the rule is gone.
for (const [host, label] of [['loop.test', 'a redirect loop'], ['gone.test', 'a 404 page']]) {
  broken = false;
  const n = (await learned()).length;
  check(`${host}: learned`, await learns(`http://${host}/pl/a`, n + 1), await learned());
  broken = true;
  navs = [];
  await page.goto(`http://${host}/pl/b`).catch(() => {}); // The same tab: the undo note of /pl/a must not win.
  const back = await until(async () => page.url() === `http://${host}/pl/b` && (await page.title().then(() => page.locator('html').getAttribute('lang')).catch(() => '')) === 'pl');
  const settled = navs.length;
  await page.waitForTimeout(QUIET_MS);
  check(`${label} goes back to the original page and stays`, back && page.url() === `http://${host}/pl/b` && navs.length === settled, navs);
  check(`${label} removes the rule`, (await learned()).length === n, await learned());
}

const hosts = await learned();
await sw.evaluate(async () => {
  const swap = LangLock.swapRule('http://pl.dead.test/a', 'http://en.dead.test/a', 'en', 'pl');
  await chrome.declarativeNetRequest.updateDynamicRules({ addRules: [LangLock.redirectRule(1099, swap)] });
});
await open('http://pl.dead.test/pl/b');
check('a dead translation host goes back to the original page', await until(() => page.url() === 'http://pl.dead.test/pl/b'), navs);
check('a dead translation host removes the rule', (await learned()).join() === hosts.join(), await learned());

await open('http://www.google.test/search?q=a');
check('search URL gets hl before the request', lines().join() === 'GET www.google.test/search?q=a&hl=en' && log[0].language === 'en', log);
await open('http://www.google.test/search?q=a&hl=de');
check('explicit hl stays, and the header rules still apply', lines().join() === 'GET www.google.test/search?q=a&hl=de' && log[0].language === 'en', log);
await open('http://www.google.test/search?q=busy');
await page.waitForTimeout(1000);
await open('http://www.google.test/search?q=a');
check('an error status does not remove the hl rule', lines()[0] === 'GET www.google.test/search?q=a&hl=en', lines());

// Calls into the service worker for what a page cannot trigger here.
await sw.evaluate(async () => {
  await chrome.storage.session.set({ tab999: { at: Date.now(), from: 'http://private.test/pl/a', to: 'http://private.test/en/a', pageLang: 'pl' } });
  await learn({ id: 999, incognito: true }, 'http://private.test/en/a', 'en');
});
check('an incognito tab learns nothing', !(await learned()).some((r) => r.includes('private')), await learned());
await sw.evaluate(() => applyRules(true));
check('an extension update keeps the learned rules', (await learned()).length === 1, await learned());
await sw.evaluate(async () => {
  const addRules = Array.from({ length: 499 }, (_, i) => LangLock.redirectRule(1100 + i, { regexFilter: `^http://fill${i}\\.test/$`, redirect: { url: 'http://x.test/' } }));
  await chrome.declarativeNetRequest.updateDynamicRules({ addRules });
});
await open('http://new.test/pl/a');
await until(async () => (await learned()).some((r) => r.includes('new')));
const full = await learned();
check('the oldest learned rule goes after 500', full.length === 500 && full.some((r) => r.includes('new')) && !full.some((r) => r.includes('path')), full.length);

// A site excluded in the popup: no redirect, no header, no navigator override. Removed from the list, it works again.
const exclude = (list) =>
  sw.evaluate(async (l) => {
    await chrome.storage.sync.set({ excluded: l });
    for (let i = 0; i < 100; i++) {
      if ((await chrome.declarativeNetRequest.getDynamicRules()).some((r) => r.id === 998) === l.length > 0) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('rules not applied');
  }, list);
await exclude(['skip.test']);
await open('http://www.skip.test/page');
await page.waitForTimeout(QUIET_MS);
const nav = await page.evaluate(() => navigator.language);
check('an excluded site is not redirected and gets no header', page.url() === 'http://www.skip.test/page' && log[0].language !== 'en' && nav !== 'en', { url: page.url(), log, nav });
check('excluding a site keeps the learned rules', (await learned()).length === 500, (await learned()).length);
await exclude([]);
await open('http://www.skip.test/page');
check('after the site leaves the list, the redirect happens again', (await until(() => page.url() === 'http://www.skip.test/en/page')) && log[0].language === 'en', [page.url(), log]);
await setTarget(sw, 'fr');
check('a language change clears the learned rules', await until(async () => (await learned()).length === 0), await learned());
await setTarget(sw, 'off');
await page.goto(`${base}/`);
await report('off', 'pl-PL', 'pl-PL', '');
await ctx.close();
server.close();
console.log(failed ? `${failed} checks failed` : 'all checks passed');
process.exitCode = failed ? 1 : 0;
