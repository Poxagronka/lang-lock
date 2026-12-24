// Pure helpers shared by the service worker, the content script and the node tests.

// Chrome's language detector still answers with the legacy codes "iw" (Hebrew) and "no" (Norwegian).
const ALIASES = { iw: 'he', no: 'nb', in: 'id' };
const primary = (tag) => {
  const p = tag.split(/[-_]/)[0].toLowerCase();
  return ALIASES[p] || p;
};
const sameLang = (a, b) => primary(a) === primary(b);
// The first page language that is not the target: <html lang> (the UI), then the text detector.
// User text such as English titles on a Polish site must not hide a UI in another language.
const pageLanguage = (htmlLang, textLang, target) => [htmlLang, textLang].find((l) => l && !sameLang(l, target));

// "pl-PL" -> ["pl-PL", "pl"], "en" -> ["en"].
function languageList(tag) {
  return tag.includes('-') ? [tag, primary(tag)] : [tag];
}

// "pl-PL" -> "pl-PL,pl;q=0.9", "en" -> "en".
function acceptLanguage(tag) {
  const [first, second] = languageList(tag);
  return second ? `${first},${second};q=0.9` : first;
}

const KNOWN = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
const TOKEN = /^([a-z]{2})(?:([-_])([a-z]{2}))?$/i;
const LOCALE_PARAMS = ['hl', 'lang', 'locale', 'language'];

// Parse a URL locale token ("en", "el-gr", "pl_PL"). Null when it is not a known language.
function parseToken(s) {
  const m = TOKEN.exec(s || '');
  return m && KNOWN.of(m[1].toLowerCase()) ? { lang: m[1], sep: m[2], region: m[3] } : null;
}

// Rewrite a token to the target, keeping its shape and case: "el-gr" -> "en-us", "PL" -> "EN".
function rewriteToken(tok, target) {
  let out = primary(target);
  if (tok.region) {
    const region = new Intl.Locale(target).maximize().region || tok.region;
    const r = tok.region === tok.region.toUpperCase() ? region.toUpperCase() : region.toLowerCase();
    out += tok.sep + r;
  }
  return tok.lang === tok.lang.toUpperCase() ? out.toUpperCase() : out;
}

// Replace an existing locale token: path segment 2 then 1 ("/es/es" is country/language),
// or a hl/lang/locale/language query value. A token counts only when it names the page's own
// language (pageLang), so a word such as /id/ or /it/ is not taken for a locale.
// Returns the new URL, or null when the URL has no token or already carries the target.
function rewriteLocaleUrl(href, target, pageLang) {
  const u = new URL(href);
  const segs = u.pathname.split('/');
  for (const i of [2, 1]) {
    const tok = parseToken(segs[i]);
    if (!tok || (pageLang && !sameLang(tok.lang, pageLang))) continue;
    if (sameLang(tok.lang, target)) return null;
    segs[i] = rewriteToken(tok, target);
    u.pathname = segs.join('/');
    return u.href;
  }
  for (const p of LOCALE_PARAMS) {
    const tok = parseToken(u.searchParams.get(p));
    if (!tok || (pageLang && !sameLang(tok.lang, pageLang))) continue;
    if (sameLang(tok.lang, target)) return null;
    u.searchParams.set(p, rewriteToken(tok, target));
    return u.href;
  }
  return null;
}

// Swap a locale subdomain for the target: "pl.example.com" -> "en.example.com". For English, also the
// "www" host, where many sites keep their default English version. Only a label that names the page's
// own language counts, so a host such as "it.example.com" on an English page is left alone.
function rewriteLocaleHost(href, target, pageLang) {
  const u = new URL(href);
  const [label, ...rest] = u.hostname.split('.');
  const tok = parseToken(label);
  if (rest.length < 2 || !tok || !sameLang(tok.lang, pageLang) || sameLang(tok.lang, target)) return [];
  const labels = primary(target) === 'en' ? ['en', 'www'] : [primary(target)];
  return labels.map((l) => ((u.hostname = [l, ...rest].join('.')), u.href));
}

// Pick the hreflang alternate for the target: exact match, then the bare primary subtag, then any region.
function pickAlternate(alternates, target) {
  const t = target.toLowerCase();
  return (
    alternates.find((a) => a.hreflang.toLowerCase() === t) ||
    alternates.find((a) => a.hreflang.toLowerCase() === primary(t)) ||
    alternates.find((a) => a.hreflang.toLowerCase() !== 'x-default' && sameLang(a.hreflang, t)) ||
    null
  );
}

// Pick the site's own language switcher link for the target. Only exact link text counts: the name of the
// target language in itself or in the page language ("English", "Englisch"). Looser matches (title,
// aria-label) led to wrong pages in research. The page must also link its own language by name ("Deutsch"),
// so a stray link named "English" in an article is not a switcher.
// A menu of language codes ("EN", "FR") often shows the own language on a button, not a link.
// Then the code of the target counts, when at least two links carry a language code.
// A switcher often links to the home page of the other version, and from a deeper page that loses the page.
// A query that only sets the locale ("/?lang=en") is still a home link.
// Then a home link on another origin only names that origin. The target is the deeper link to that origin,
// when the page has exactly one: with several, no link is known to be this page.
// A home link itself is the target only from a home page.
function pickSwitcher(links, target, pageLang, from) {
  const [to, own] = [primary(target), primary(pageLang)];
  if (!parseToken(own)) return null;
  const name = (lang, locale) => new Intl.DisplayNames([locale], { type: 'language' }).of(lang).toLowerCase();
  const text = (l) => l.text.trim().toLowerCase();
  const codes = new Set(links.map(text).filter((t) => t.length === 2 && parseToken(t)));
  if (!links.some((l) => text(l) === name(own, own)) && codes.size < 2) return null;
  const names = [name(to, to), name(to, own), ...(codes.size > 1 ? [to] : [])];
  const here = new URL(from);
  const homePath = (u) => /^\/([a-z]{2}([-_][a-z]{2})?\/?)?$/i.test(u.pathname);
  const isHome = (u) => homePath(u) && [...u.searchParams.keys()].every((k) => LOCALE_PARAMS.includes(k));
  for (const l of links) {
    if (!names.includes(text(l))) continue;
    const u = new URL(l.href);
    if (u.href.split('#')[0] === from.split('#')[0]) continue;
    if (!isHome(u)) return u.href;
    const others = u.origin === here.origin ? [] : links.map((x) => new URL(x.href)).filter((x) => x.origin === u.origin && !isHome(x));
    const deeper = [...new Set(others.map((x) => x.href))];
    if (deeper.length === 1) return deeper[0];
    if (homePath(here)) return u.href;
  }
  return null;
}

// Same origin and pathname, with one trailing slash ignored.
const samePath = (a, b) => {
  const key = (href) => ((u) => u.origin + u.pathname.replace(/(.)\/$/, '$1'))(new URL(href));
  return key(a) === key(b);
};

// A locale host that forwards to another host can set the language cookie on the way, so navigate it itself.
// Final URL of the first candidate that answers 2xx (HEAD, then GET) somewhere other than `from`.
// A redirect to the path of `from` with another query also leads back: a geo redirect sends the visitor to the
// same page and drops its query. A candidate on that path that answers itself is another page ("?lang=en").
// A candidate that leads back to `from` is a dead end, except the URL token (`token`): a URL that names
// the target language can reset a sticky site locale on a navigation, never on a fetch (cmux.com sets
// its NEXT_LOCALE cookie only for Sec-Fetch-Dest: document). Then the token itself is the target.
// A candidate that ends on a `tried` URL stays itself: its own hop can set the cookie that the tried URL needs.
async function firstReachable(candidates, from, token, get = fetch, tried = []) {
  const here = from.split('#')[0];
  let sticky = null;
  for (const url of candidates) {
    for (const method of ['HEAD', 'GET']) {
      const credentials = new URL(url).origin === new URL(from).origin ? 'include' : 'omit';
      const res = await get(url, { method, redirect: 'follow', credentials, signal: AbortSignal.timeout(4000) }).catch(() => null);
      if (res?.ok) {
        const back = res.url === here || (res.url !== url.split('#')[0] && samePath(res.url, from));
        if (!back) {
          const forwards = parseToken(new URL(url).hostname.split('.')[0]) && new URL(res.url).host !== new URL(url).host;
          return tried.includes(res.url) || forwards ? url : res.url;
        }
        if (url === token) sticky = url;
        break;
      }
    }
  }
  return sticky;
}

// The hreflang set describes this page unless it has alternates in the page language and none of them is this
// page: some sites put the hreflang of another page (mobile hosts, no query) on a checkout page.
function describesPage(alternates, href, pageLang) {
  const own = alternates.filter((a) => sameLang(a.hreflang, pageLang));
  return !own.length || own.some((a) => samePath(a.href, href));
}

// A candidate whose path is an ancestor of this page's path ("/store/1" from "/store/1/pages/all.html") is another,
// shallower page: some sites point the hreflang of every sub-page to the section root. Locale segments in the first
// two positions do not count, so "/pl/" -> "/" and "/pl/a" -> "/en/a" stay valid, but "/pl/a/b" -> "/en/" does not.
function dropsPage(from, to) {
  const segs = (href) => new URL(href).pathname.split('/').filter((s, i) => s && !(i <= 2 && parseToken(s)));
  const [a, b] = [segs(to), segs(from)];
  return a.length < b.length && a.every((s, i) => s === b[i]);
}

// A learned swap as the {regexFilter, redirect} parts of a DNR rule, or null when one redirect proves nothing about
// other URLs: a translated slug, or an unprefixed deep page that got a prefix. The parts of the URL stay literal.
// The old token must name the page's own language (pageLang): my.example.com on a Polish page is not Burmese.
function swapRule(from, to, target, pageLang) {
  const [a, b] = [new URL(from), new URL(to)];
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const names = (s, lang) => {
    const tok = parseToken(s);
    return !!tok && sameLang(tok.lang, lang);
  };
  const origin = `^${escape(a.origin)}`;
  // Locale host: pl.example.com/x -> en.example.com/x.
  if (a.host !== b.host && a.pathname + a.search === b.pathname + b.search && names(a.hostname.split('.')[0], pageLang)) {
    return { regexFilter: `${origin}/(.*)`, redirect: { regexSubstitution: `${b.origin}/\\1` } };
  }
  if (a.origin === b.origin && a.search === b.search) {
    const [old, now] = [a, b].map((u) => u.pathname.split('/'));
    const i = old.findIndex((s, k) => s !== now[k]);
    // Path token: /pl/x -> /en/x, /gr/el/x -> /gr/en/x.
    if ((i === 1 || i === 2) && names(old[i], pageLang) && names(now[i], target) && old.toSpliced(i, 1, now[i]).join('/') === b.pathname) {
      const prefix = old.slice(0, i).join('/');
      return {
        regexFilter: `${origin}${escape(prefix)}/${old[i]}([/?#].*)?$`,
        redirect: { regexSubstitution: `${a.origin}${prefix}/${now[i]}\\1` },
      };
    }
    // Dropped token: /pl/x -> /x, /pl -> /.
    if (names(old[1], pageLang) && `/${old.slice(2).join('/')}` === b.pathname) {
      return { regexFilter: `${origin}/${old[1]}(?:/(.*)|([?#].*)?)$`, redirect: { regexSubstitution: `${a.origin}/\\1\\2` } };
    }
  }
  // The home page alone.
  return a.pathname + a.search === '/' ? { regexFilter: `${origin}/$`, redirect: { url: b.href.split('#')[0] } } : null;
}

// A DNR rule that redirects a page load before the request. Links on the hosts in `except` stay as they are,
// so a click on the site's own language switcher works.
function redirectRule(id, { regexFilter, redirect }, except) {
  return {
    id,
    priority: 1,
    condition: {
      regexFilter,
      isUrlFilterCaseSensitive: true,
      resourceTypes: ['main_frame'],
      requestMethods: ['get'],
      ...(except && { excludedInitiatorDomains: [...new Set(except)] }),
    },
    action: { type: 'redirect', redirect },
  };
}

// The site that a user excludes in the popup: the registrable part of a host, by a short rule and no suffix list.
// An IP address or a one-label host is the site itself. "www.example.co.uk" -> "example.co.uk".
function siteOf(hostname) {
  const labels = hostname.split('.');
  if (labels.length < 3 || /^[\d.]+$|:/.test(hostname)) return hostname;
  const second = /^[a-z]{2}$/.test(labels.at(-1)) && /^(co|com|org|net|gov|edu|ac)$/.test(labels.at(-2));
  return labels.slice(second ? -3 : -2).join('.');
}

// True when the host is an excluded site or one of its subdomains.
function isExcluded(hostname, list) {
  return list.some((site) => hostname === site || hostname.endsWith(`.${site}`));
}

const LangLock = { primary, sameLang, pageLanguage, languageList, acceptLanguage, parseToken, rewriteLocaleUrl, rewriteLocaleHost, pickAlternate, pickSwitcher, firstReachable, dropsPage, describesPage, swapRule, redirectRule, siteOf, isExcluded };
if (typeof module === 'object') module.exports = LangLock;
else globalThis.LangLock = LangLock;
