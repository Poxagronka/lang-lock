// ISOLATED world, top frame, document_start. When the page text is not in the target language,
// ask the service worker to move to the site's own version: site rule, hreflang, URL locale token, locale subdomain, switcher link.
(async () => {
  const SETTLE_MS = 1500; // Let client-side rendering put its text in place first.
  const LOG_SIZE = 50;
  const GUARD = `langlock:${location.href}`;
  if (window.top !== window) return;
  const { lang: target = 'en', debug, excluded = [] } = await chrome.storage.sync.get(['lang', 'debug', 'excluded']);
  if (LangLock.isExcluded(location.hostname, excluded)) return; // The user switched Lang Lock off on this site.
  const rec = { at: new Date().toISOString(), url: location.href, target };
  // With "Debug log" on in the popup, keep why this page was or was not redirected. It never leaves the device.
  const done = async (result) => {
    if (!debug) return;
    const { log = [] } = await chrome.storage.local.get('log');
    await chrome.storage.local.set({ log: [...log, { ...rec, result }].slice(-LOG_SIZE) });
  };
  // Our redirect landed on an error page (a bot wall can answer 403 to the browser but 2xx to the check): go back.
  if (performance.getEntriesByType('navigation')[0]?.responseStatus >= 400) {
    const from = await chrome.runtime.sendMessage({ type: 'undo' });
    await done(from ? `undo to ${from}` : 'error page, nothing to undo');
    if (from) location.replace(from);
    return;
  }
  // Candidates this tab already navigated to from here. Coming back means that a sticky cookie bounced us: try the next one.
  const tried = JSON.parse(sessionStorage.getItem(GUARD) || '[]');
  if (target === 'off') return;

  const parsed = new Promise((r) => (document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', r, { once: true }) : r()));
  const head = new Promise((r) => {
    const check = () => document.body && (seen.disconnect(), r());
    const seen = new MutationObserver(check);
    seen.observe(document, { childList: true, subtree: true });
    check();
  });
  const alternates = () =>
    [...document.querySelectorAll('link[rel~="alternate"][hreflang]')].map((l) => ({ hreflang: l.getAttribute('hreflang'), href: l.href }));

  // Try to leave a page in pageLang. True when a redirect started.
  const redirect = async (pageLang, links) => {
    const alts = alternates();
    const token = LangLock.rewriteLocaleUrl(location.href, target, pageLang);
    // An hreflang set of another page would lose this page (a checkout and its query): skip it.
    const alt = LangLock.describesPage(alts, location.href, pageLang) ? LangLock.pickAlternate(alts, target)?.href : null;
    // The x-default URL lets the site choose the language, so a sticky cookie can bounce it: a URL that names the target goes first.
    const negotiates = alts.some((a) => a.hreflang.toLowerCase() === 'x-default' && a.href === alt);
    const rule = siteRule(location.href, target);
    const candidates = [
      ...new Set([
        rule,
        negotiates ? null : alt,
        token,
        ...LangLock.rewriteLocaleHost(location.href, target, pageLang),
        alt,
        LangLock.pickSwitcher(links, target, pageLang, location.href),
      ]),
    ].filter((u) => u && u !== location.href && !tried.includes(u) && (u === rule || !LangLock.dropsPage(location.href, u)));
    Object.assign(rec, { hreflangs: alts.map((a) => a.hreflang), candidates });
    const url = candidates.length && (await chrome.runtime.sendMessage({ type: 'redirect', candidates, token, tried, pageLang }));
    if (!url) return false;
    sessionStorage.setItem(GUARD, JSON.stringify([...tried, url]));
    await done(`redirect to ${url}`);
    location.replace(url);
    return true;
  };

  // Fast path, when <head> is parsed: <html lang> alone can be wrong, so the URL or the page's own hreflang must agree.
  await Promise.race([head, parsed]);
  const htmlLang = document.documentElement?.lang;
  if (htmlLang && !LangLock.sameLang(htmlLang, target)) {
    const here = location.href.split('#')[0];
    const agrees =
      LangLock.rewriteLocaleUrl(location.href, target, htmlLang) ||
      LangLock.rewriteLocaleHost(location.href, target, htmlLang).length ||
      alternates().some((a) => a.href.split('#')[0] === here && LangLock.sameLang(a.hreflang, htmlLang));
    if (agrees && (await redirect(htmlLang, []))) return;
  }

  await parsed;
  await new Promise((r) => setTimeout(r, SETTLE_MS));
  const text = (document.body?.innerText || '').slice(0, 5000);
  const det = await chrome.i18n.detectLanguage(text);
  const textLang = det.isReliable ? det.languages[0]?.language : null;
  const pageLang = LangLock.pageLanguage(document.documentElement.lang, textLang, target);
  Object.assign(rec, { htmlLang: document.documentElement.lang, detected: det.languages[0], reliable: det.isReliable, pageLang });
  if (!pageLang) {
    // No signal at all is not a confirmation.
    if (document.documentElement.lang || textLang) chrome.runtime.sendMessage({ type: 'landed', target });
    return done('page is already in the target language');
  }
  const links = [...document.querySelectorAll('a[href]')]
    .filter((a) => /^https?:$/.test(a.protocol))
    .map((a) => ({ href: a.href, text: a.textContent }));
  if (await redirect(pageLang, links)) return;
  if (rec.candidates.length) return done('no candidate reachable, or paused after a recent redirect');
  return done(tried.length ? 'every candidate already tried in this tab' : 'no candidate URL');
})();
