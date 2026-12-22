// Site rules for what the generic layers miss. Each rule was verified in research/.
// test(url) matches the page, to(url, target) returns the URL to try, or null.
// The URL patterns are RE2 strings: siteRule and the DNR rules of earlyRules use the same ones.

const GOOGLE = '^https?://www\\.google\\.[a-z.]+/';
// Polish sites: the English section exists but nothing on the home page links to it by hreflang.
const ENGLISH_HOMES = [
  ['www\\.mbank\\.pl', 'https://www.mbank.pl/en/'],
  ['www\\.pkobp\\.pl', 'https://www.pkobp.pl/en'],
  ['www\\.ing\\.pl', 'https://en.ing.pl/'],
  ['www\\.(santander|erste)\\.pl', 'https://www.erste.pl/en'],
  ['www\\.zus\\.pl', 'https://lang.zus.pl/'], // hreflang en-US points to /en/, which is mostly Polish.
  ['www\\.uw\\.edu\\.pl', 'https://en.uw.edu.pl/'],
  // Home pages, including the banks' landing redirects.
].map(([host, en]) => [`^https?://${host}/(indywidualny/?|klient-indywidualny/?)?([?#].*)?$`, en]);

const SITE_RULES = [
  // Google treats Accept-Language "en" as no preference and falls back to the geo-IP language.
  {
    test: (u) => new RegExp(GOOGLE).test(u.href) && !u.searchParams.has('hl'),
    to: (u, t) => (u.searchParams.set('hl', t), u.href),
  },
  // PayPal picks the language from geo-IP (/gr/home -> Greek). locale.x=<lang>_<REGION> overrides it.
  {
    test: (u) => /(^|\.)paypal\.com$/.test(u.hostname) && !u.searchParams.has('locale.x'),
    to: (u, t) => {
      const country = /^\/([a-z]{2})\//.exec(u.pathname);
      const region = country ? country[1].toUpperCase() : new Intl.Locale(t).maximize().region;
      u.searchParams.set('locale.x', `${LangLock.primary(t)}_${region}`);
      return u.href;
    },
  },
  // Trenitalia keeps the locale in the file name: /it.html -> /en.html.
  {
    test: (u) => u.hostname === 'www.trenitalia.com' && /^\/[a-z]{2}\.html$/.test(u.pathname),
    to: (u, t) => (u.pathname = `/${LangLock.primary(t)}.html`, u.href),
  },
  ...ENGLISH_HOMES.map(([home, en]) => ({
    test: (u) => new RegExp(home).test(u.href),
    to: (u, t) => (LangLock.primary(t) === 'en' ? en : null),
  })),
];

function siteRule(href, target) {
  const u = new URL(href);
  const rule = SITE_RULES.find((r) => r.test(u));
  return rule ? rule.to(u, target) : null;
}

// The site rules that are safe before the request, as DNR rules. PayPal and Trenitalia stay in content.js:
// locale.x on a checkout URL is a risk. An allow rule wins over a redirect of the same priority, so a URL
// that already has "hl" stays as it is.
function earlyRules(target, firstId) {
  const hl = LangLock.redirectRule(firstId, {
    regexFilter: GOOGLE,
    redirect: { transform: { queryTransform: { addOrReplaceParams: [{ key: 'hl', value: target }] } } },
  });
  const keep = { ...hl, id: firstId + 1, condition: { ...hl.condition, regexFilter: `${GOOGLE}[^#]*[?&]hl=` }, action: { type: 'allow' } };
  const homes = LangLock.primary(target) === 'en' ? ENGLISH_HOMES : [];
  return [
    hl,
    keep,
    ...homes.map(([regexFilter, url], i) => LangLock.redirectRule(firstId + 2 + i, { regexFilter, redirect: { url } }, [new URL(url).hostname])),
  ];
}

if (typeof module === 'object') module.exports = { siteRule, earlyRules };
