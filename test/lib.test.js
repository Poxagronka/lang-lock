const test = require('node:test');
const assert = require('node:assert/strict');
const LangLock = require('../extension/lib.js');

globalThis.LangLock = LangLock;
const { siteRule } = require('../extension/rules.js');
const { acceptLanguage, languageList, rewriteLocaleUrl, pickAlternate, pickSwitcher, firstReachable, pageLanguage, dropsPage } = LangLock;

test('Accept-Language value', () => {
  assert.equal(acceptLanguage('en'), 'en');
  assert.equal(acceptLanguage('pl-PL'), 'pl-PL,pl;q=0.9');
  assert.equal(acceptLanguage('pt-BR'), 'pt-BR,pt;q=0.9');
  assert.deepEqual(languageList('de-AT'), ['de-AT', 'de']);
});

test('path token keeps shape and case', () => {
  assert.equal(rewriteLocaleUrl('https://www.microsoft.com/el-gr/', 'en'), 'https://www.microsoft.com/en-us/');
  assert.equal(rewriteLocaleUrl('https://x.com/el-GR/a', 'de'), 'https://x.com/de-DE/a');
  assert.equal(rewriteLocaleUrl('https://x.com/el_gr', 'en-GB'), 'https://x.com/en_gb');
  assert.equal(rewriteLocaleUrl('https://www.intercity.pl/pl/', 'en'), 'https://www.intercity.pl/en/');
  assert.equal(rewriteLocaleUrl('https://x.com/PL/', 'en'), 'https://x.com/EN/');
  assert.equal(rewriteLocaleUrl('https://www.renfe.com/es/es', 'en'), 'https://www.renfe.com/es/en');
});

test('a country code is not a language token', () => {
  assert.equal(rewriteLocaleUrl('https://www.paypal.com/gr/home', 'en'), null);
  assert.equal(rewriteLocaleUrl('https://www.lot.com/gr/pl', 'en'), 'https://www.lot.com/gr/en');
});

test('no token, or the token is already the target', () => {
  assert.equal(rewriteLocaleUrl('https://www.olx.pl/', 'en'), null);
  assert.equal(rewriteLocaleUrl('https://x.com/products/123', 'en'), null);
  assert.equal(rewriteLocaleUrl('https://x.com/en-us/', 'en'), null);
  assert.equal(rewriteLocaleUrl('https://x.com/a/b/pl/', 'en'), null); // Only segments 1-2.
});

test('query token', () => {
  assert.equal(rewriteLocaleUrl('https://x.com/?hl=pl', 'en'), 'https://x.com/?hl=en');
  assert.equal(rewriteLocaleUrl('https://x.com/?locale=pl_PL&q=1', 'de'), 'https://x.com/?locale=de_DE&q=1');
  assert.equal(rewriteLocaleUrl('https://x.com/?lang=foo', 'en'), null);
});

test('hreflang pick: exact, then primary subtag', () => {
  const alts = [
    { hreflang: 'x-default', href: 'd' },
    { hreflang: 'en-GB', href: 'gb' },
    { hreflang: 'en', href: 'en' },
    { hreflang: 'de', href: 'de' },
  ];
  assert.equal(pickAlternate(alts, 'en').href, 'en');
  assert.equal(pickAlternate(alts, 'en-GB').href, 'gb');
  assert.equal(pickAlternate(alts, 'en-US').href, 'en');
  assert.equal(pickAlternate(alts, 'pl'), null);
});

test('site rules', () => {
  assert.equal(siteRule('https://www.google.com/', 'en'), 'https://www.google.com/?hl=en');
  assert.equal(siteRule('https://www.google.com/?hl=pl', 'en'), null);
  assert.equal(siteRule('https://www.paypal.com/gr/home', 'en'), 'https://www.paypal.com/gr/home?locale.x=en_GR');
  assert.equal(siteRule('https://www.mbank.pl/indywidualny/', 'en'), 'https://www.mbank.pl/en/');
  assert.equal(siteRule('https://www.mbank.pl/indywidualny/', 'de'), null);
  assert.equal(siteRule('https://www.mbank.pl/kontakt/', 'en'), null);
  assert.equal(siteRule('https://www.trenitalia.com/it.html', 'de'), 'https://www.trenitalia.com/de.html');
  assert.equal(siteRule('https://example.com/', 'en'), null);
});

test('a token that is not the page language is a word, not a locale', () => {
  assert.equal(rewriteLocaleUrl('https://x.com/id/12345', 'en', 'pl'), null);
  assert.equal(rewriteLocaleUrl('https://x.com/uk/shop', 'de', 'en'), null);
  assert.equal(rewriteLocaleUrl('https://x.com/de/it/', 'en', 'de'), 'https://x.com/en/it/');
  assert.equal(rewriteLocaleUrl('https://x.com/?lang=it&hl=pl', 'en', 'pl'), 'https://x.com/?lang=it&hl=en');
  assert.equal(rewriteLocaleUrl('https://www.intercity.pl/pl/', 'en', 'pl-PL'), 'https://www.intercity.pl/en/');
});

test("Chrome's legacy detector codes match the popup tags", () => {
  assert.ok(LangLock.sameLang('iw', 'he'));
  assert.ok(LangLock.sameLang('no', 'nb'));
  assert.equal(rewriteLocaleUrl('https://x.com/no/', 'nb', 'no'), null);
});

// A fake fetch: url -> final URL after redirects (status 200), or a number (that status, no redirect).
const site = (map) => async (url) => {
  const v = map[url];
  return typeof v === 'number' ? { ok: v < 300, url } : { ok: true, url: v };
};

test('a sticky locale cookie: the URL token that leads back here is still the target', async () => {
  // cmux.com with NEXT_LOCALE=pl: every fetch ends on /pl, but a navigation to /en resets the cookie.
  const pl = 'https://cmux.com/pl';
  const en = 'https://cmux.com/en';
  const get = site({ 'https://cmux.com/': pl, [en]: pl, [`${en}#top`]: pl });
  assert.equal(await firstReachable(['https://cmux.com/', en], pl, en, get), en);
  // The tab URL keeps its fragment: a fetch that ends on /pl still leads back to /pl#top.
  assert.equal(await firstReachable(['https://cmux.com/', `${en}#top`], `${pl}#top`, `${en}#top`, get), `${en}#top`);
});

test('a redirect back here is a dead end for a candidate that is not the URL token', async () => {
  // aliexpress.com from Spain: hreflang en -> www.aliexpress.com -> 302 es.aliexpress.com.
  const from = 'https://es.aliexpress.com/?gatewayAdapt=glo2esp';
  assert.equal(await firstReachable(['https://www.aliexpress.com/'], from, null, site({ 'https://www.aliexpress.com/': from })), null);
});

test('a candidate that lands elsewhere still wins, and a 404 is never a target', async () => {
  const get = site({ 'https://x.com/': 'https://x.com/pl', 'https://x.com/en': 'https://x.com/en', 'https://x.com/de': 404 });
  assert.equal(await firstReachable(['https://x.com/', 'https://x.com/en'], 'https://x.com/pl', null, get), 'https://x.com/en');
  assert.equal(await firstReachable(['https://x.com/de'], 'https://x.com/pl', 'https://x.com/de', get), null);
});

test('a locale host that forwards to another host is navigated itself', async () => {
  const get = site({ 'https://en.example.com/': 'https://example.com/', 'https://www.example.com/': 'https://example.com/' });
  const from = 'https://pl.example.com/';
  assert.equal(await firstReachable(['https://en.example.com/'], from, null, get), 'https://en.example.com/');
  assert.equal(await firstReachable(['https://www.example.com/'], from, null, get), 'https://example.com/');
});

test('page language: the <html lang> UI wins over user text in the target language', () => {
  assert.equal(pageLanguage('pl', 'en', 'en'), 'pl'); // Polish UI, English user-written titles
  assert.equal(pageLanguage('en', 'de', 'en'), 'de'); // a boilerplate lang="en" on a German page
  assert.equal(pageLanguage('', 'pl', 'en'), 'pl');
  assert.equal(pageLanguage('pl', null, 'en'), 'pl');
  assert.equal(pageLanguage('en-US', 'en', 'en'), undefined);
  assert.equal(pageLanguage('', null, 'en'), undefined);
});

test('rewriteLocaleHost swaps a locale subdomain', () => {
  const { rewriteLocaleHost } = LangLock;
  assert.deepEqual(rewriteLocaleHost('https://pl.example.com/a?q=1', 'en', 'pl'), [
    'https://en.example.com/a?q=1',
    'https://www.example.com/a?q=1',
  ]);
  assert.deepEqual(rewriteLocaleHost('https://pl.example.com/a?q=1', 'de', 'pl'), ['https://de.example.com/a?q=1']);
  assert.deepEqual(rewriteLocaleHost('https://it.example.com/', 'en', 'en'), []);
  assert.deepEqual(rewriteLocaleHost('https://pl.com/', 'en', 'pl'), []);
  assert.deepEqual(rewriteLocaleHost('https://en.example.com/', 'en', 'pl'), []);
});

test('a candidate that ends on an already tried URL is navigated itself: the hop can set a cookie', async () => {
  // The site's en. host sets a language cookie, then redirects to the apex, which a sticky cookie bounced to the source page.
  const from = 'https://ru.example.com/';
  const apex = 'https://example.com/';
  const en = 'https://en.example.com/';
  const get = site({ [apex]: apex, [en]: apex });
  assert.equal(await firstReachable([en], from, null, get, [apex]), en);
  assert.equal(await firstReachable([apex, en], from, null, get), apex);
});

test('switcher link: exact language name, and a home link only names the host of the other version', () => {
  const from = 'https://www.example.de/frauen/zaehne/?utm_source=x';
  const own = { href: 'https://www.example.de/', text: '\n\t Deutsch ' };
  const menu = { href: 'https://www.example-europe.com', text: '\n\t English ' };
  const deep = { href: 'https://www.example-europe.com?pageid=173&artdetail=315', text: 'please visit example-europe.com' };
  const other = { href: 'https://www.example.fr/', text: 'Français' };
  // The menu names the English host. The banner link to that host keeps the page.
  assert.equal(pickSwitcher([deep, menu, own, other], 'en', 'de', from), 'https://www.example-europe.com/?pageid=173&artdetail=315');
  // A deeper page is not thrown to a home page. A home page is.
  assert.equal(pickSwitcher([menu, own, other], 'en', 'de', from), null);
  assert.equal(pickSwitcher([menu, own, other], 'en', 'de', 'https://www.example.de/?utm_source=x'), 'https://www.example-europe.com/');
  // The name in the page language counts. A same-origin locale home does not, from a deeper page.
  assert.equal(pickSwitcher([own, { href: 'https://www.example.de/en/zaehne/', text: 'Englisch' }], 'en', 'de', from), 'https://www.example.de/en/zaehne/');
  assert.equal(pickSwitcher([own, { href: 'https://www.example.de/en/', text: 'English' }], 'en', 'de', from), null);
  // No link names the page's own language: a link named "English" is not a switcher.
  assert.equal(pickSwitcher([menu, deep], 'en', 'de', from), null);
  // Only exact text counts, a link to this page is not a target, and a broken <html lang> gives nothing.
  assert.equal(pickSwitcher([own, { href: 'https://www.example.de/presse/', text: 'English press' }], 'en', 'de', from), null);
  assert.equal(pickSwitcher([own, { href: `${from}#`, text: 'English' }], 'en', 'de', from), null);
  assert.equal(pickSwitcher([own, menu, deep], 'en', 'c++', from), null);
  // A query that only sets the locale is still a home link.
  assert.equal(pickSwitcher([own, { href: 'https://www.example.de/?lang=en', text: 'English' }], 'en', 'de', from), null);
  // Two different deeper links to the other host: no link is known to be this page.
  assert.equal(pickSwitcher([deep, menu, own, { href: 'https://www.example-europe.com/login', text: 'Login' }], 'en', 'de', from), null);
  // The same deeper link twice is one link.
  assert.equal(pickSwitcher([deep, deep, menu, own], 'en', 'de', from), 'https://www.example-europe.com/?pageid=173&artdetail=315');
});

test('switcher link: a menu of language codes, with the own language on a button', () => {
  const home = 'https://www.example.pl/';
  const codes = ['ar', 'fr', 'ru'].map((c) => ({ href: `https://www.example.pl/${c}/`, text: `\n\t ${c.toUpperCase()} ` }));
  const en = { href: 'https://www.example.pl/en/', text: '\n\t EN ' };
  assert.equal(pickSwitcher([en, ...codes], 'en', 'pl', home), 'https://www.example.pl/en/');
  // A lone "EN" link is not a switcher.
  assert.equal(pickSwitcher([en], 'en', 'pl', home), null);
});

test('a candidate at an ancestor path is another, shallower page', () => {
  assert.equal(dropsPage('https://shop.pl.example.com/store/2185038/pages/all-items.html?x=1', 'https://shop.example.com/store/2185038'), true);
  assert.equal(dropsPage('https://example.com/pl/a/b', 'https://example.com/en/'), true);
  assert.equal(dropsPage('https://example.com/pl/', 'https://example.com/'), false);
  assert.equal(dropsPage('https://example.com/pl/a', 'https://example.com/en/a'), false);
  assert.equal(dropsPage('https://example.com/a?x=1', 'https://example.com/a?x=2'), false);
  assert.equal(dropsPage('https://example.com/', 'https://example.com/en/'), false);
  assert.equal(dropsPage('https://example.com/de/produkte/x', 'https://example.com/en/products/x'), false);
});
