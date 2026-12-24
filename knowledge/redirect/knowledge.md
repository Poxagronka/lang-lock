# Redirect knowledge

## Language versions on separate domains (2026-11-21)

- A site kept each language on its own registrable domain. A page had `<html lang="de">`, no `<link rel="alternate" hreflang>` and no locale token in path, query or host. Result: "no candidate URL".
- The page had two signals. A language menu listed the languages by name ("English", "Deutsch"), and each link went to the home page of that domain. A banner link went to the same page on the English domain, but its text did not name a language.
- The path is translated on the other domain. The same path answers 404 there.
- Fix: `pickSwitcher` in `extension/lib.js`. It is the last candidate layer, so a site that worked before keeps its behaviour.
- Rules of the layer: only exact link text counts (the name of the target language in itself or in the page language). The page must also link its own language by name. A home link on another origin only names that origin. The target is the deeper link to that origin, when the page has exactly one. A home link is the target only from a home page. A query that only sets the locale (`/?lang=en`) does not make a link deeper.
- This replaces the earlier "never follow switcher links" decision with the strict form that `research/FINDINGS.md` recommends. The 3 wrong hits there came from `title` and `aria-label` matches.
- The same site runs a cookie test. A `GET` with no cookies ends on a 200 stub page at another URL. `HEAD` answers 200 with no redirect, so `firstReachable` returns the candidate itself. If `HEAD` failed, `firstReachable` would return the stub URL. Not fixed: no live case yet.
- Verification: unit test in `test/lib.test.js`. Live check (2026-11-21): Playwright Chromium with the unpacked extension, locale `de-DE`, target `en`. Result: redirect to the banner link, then the site's own 301 to the translated page, `lang=en`.
## Sticky language cookie on a cross-origin candidate (2026-10-31)

- A Django site kept the locale in `django_language`. With that cookie, the apex host (the hreflang target) answers `302` to the locale subdomain. Without it, the apex answers English.
- `firstReachable` omits credentials cross-origin, so the check saw 200 and the real navigation bounced back. The tab guard then stopped all other candidates.
- The site's `en.` host sets `en_subdomain=1`, then redirects to the apex. With that cookie the apex stays English. A check that returned the final URL lost this hop.
- `www` does not reset anything: with the cookie it redirects to the locale subdomain.
- Fix: the tab guard now holds the list of tried candidates. A return to the page tries the next candidate, so the loop ends after each candidate once. A candidate that ends on a tried URL is navigated itself.
- `credentials: 'include'` was rejected: it sends cookies to other origins and changes cookie state during a check.

## Locale only in the subdomain (2026-10-31)

- A search-results page had `<html lang="pl">`, no hreflang links and no locale token in path or query. The locale lived only in the host (`pl.example.com`).
- Result: "no candidate URL", because no layer looked at the host.
- Fix: `rewriteLocaleHost` in `extension/lib.js`. It swaps the leading host label when it names the page language.
- English sites often keep the default English version on `www`, not on `en.`. So for English the candidates are `en.` then `www.`. `firstReachable` skips a host that does not resolve.
- Verification: unit tests in `test/lib.test.js`.
- Live check (2026-10-31): Playwright Chromium with uBlock Origin Lite, target `en`, a `pl.` search page with no hreflang. Result: redirect to the `www` host, same path and query, `lang=en`. The `en.` host did not resolve, and `firstReachable` skipped it.

## Sticky locale cookies vs the reachability check (2026-10-21)

- cmux.com (Next.js) sets a `NEXT_LOCALE` cookie when the user opens `/pl`.
- With that cookie, `/` answers `307 /pl`.
- `/en` sets `NEXT_LOCALE=en` only when `Sec-Fetch-Dest` is not `empty`.
- So no `fetch()` can reset the cookie, from the service worker or from the page. Only a top-level navigation can.
- Effect: the reachability check fetched `/en`, saw it end on `/pl` (back at `from`), and dropped the candidate. The user stayed on `/pl`.
- Fix: `firstReachable(candidates, from, token, get)` keeps the URL-token candidate as a fallback when its fetch bounces back to `from`. A candidate that is not the URL token is still a dead end in that case (aliexpress.com: `www` -> 302 `es.aliexpress.com`).
- `sender.url` keeps the `#hash` of the tab URL. `res.url` of a fetch does not. Compare with the fragment handled on both sides.
- Verification: Playwright Chromium live run on 2026-10-21, locale `es-ES`, target `en`, page `https://cmux.com/pl`. Result: URL `https://cmux.com/`, `lang=en`, cookie `NEXT_LOCALE=en`. Unit tests: `test/lib.test.js` (3 `firstReachable` cases).

## Test tooling (2026-10-21)

- The cmux in-app browser is WKWebView. It runs no Chrome extensions. Use Playwright Chromium (`scripts/browser.mjs`) for live checks.

## Sticky cookie bounces to a sibling locale host (2026-11-30)

- A site kept a sticky language cookie (`ru`). A `pl.` page, target `en`: the extension went to the apex, the apex answered 302 to `ru.`, and the extension then went back to the apex, to `ru.` again, and only then to `en.`. That was 3 extension redirects.
- The bounce landed on another locale subdomain, so the per-origin `sessionStorage` `tried` list did not see it.
- The hreflang `en` URL was equal to the `x-default` URL. That URL lets the site choose the language, so a sticky cookie can bounce it. Now such a hreflang target goes after the token and the locale hosts (`content.js`).
- `en.` forwarded cross-host to the apex and set the language cookie on the way. `firstReachable` returned the apex and lost that hop. Now a locale host that forwards to another host is navigated itself (`lib.js`).
- Verification: unit test in `test/lib.test.js`, failed before the fix and passes after it. Live run (Playwright Chromium, target `en`, cookie `ru` set): exactly one extension redirect, to the `en.` host. Final page `lang=en`.
- Not fixed: the tab guard is still per origin. The error-page undo in `background.js` compares origins, so it will not undo when the candidate host differs from the landing host.

## Switcher menu of language codes (2026-12-20)

- A page had `<html lang="pl">`, no hreflang and no locale token. Its menu listed codes (`EN`, `AR`, `FR`, `RU`) as links. The current language `PL` was a `<button>`, not a link. Result: "no candidate URL".
- Fix: in `pickSwitcher` the target code (`en`) counts as a name when at least two links carry a language code. That set also replaces the "page links its own language by name" guard. A lone `EN` link is still not a switcher.
- Verification: unit test in `test/lib.test.js`, failed before the fix and passes after it. Live check: Playwright Chromium, target `en`. Result: redirect to `/en/`, `lang=en`.

## Hreflang to a shallower page (2026-12-21)

- Symptom: a deep store page (`/store/<id>/pages/all-items.html`), target `en`. The extension went to the store root (`/store/<id>`), a different page.
- Cause: the site points the hreflang of every sub-page of a section to the section root.
- Fix: `dropsPage` in `lib.js`. A candidate whose path is an ancestor of the page path is dropped. Locale segments in the first two path positions do not count. It applies to hreflang and switcher candidates, not to site rules (a verified rule may map to a home page).
- Verification: unit test in `test/lib.test.js`, failed before the fix and passes after it.
- Not done: a live check. The site serves a captcha to Playwright.

## Hreflang of another page, and a geo bounce with a new query (2026-12-24)

- Symptom 1: a checkout page of a marketplace (`/p/trade/confirm.html?ids=1`, page language pl). The extension went to the en hreflang URL on a mobile host. That URL has no query, so the checkout broke.
- Cause 1: the hreflang set describes another page. The pl alternate is a mobile host, not this page.
- Fix 1: `describesPage` in `lib.js`. When some alternate is in the page language and none of them has the origin and path of this page, `redirect()` in `content.js` skips the hreflang alternate. One trailing slash does not count.
- Symptom 2: a home page with a query (`pl.` host, `?aff=1`). The en candidate redirected by geo to the same `pl.` home page with another query. The tab moved there and lost its params.
- Cause 2: `firstReachable` compared the full final URL to `from`, so the new query made it a different page.
- Fix 2: a redirected candidate that ends on the origin and path of `from` also leads back to `from`. It follows the same branch: the URL token stays sticky, any other candidate is a dead end. A candidate on that path that answers itself (`?lang=en`) still wins.
- Verification: unit tests in `test/lib.test.js`, failed before the fix and pass after it.
- Not done: a live check.

## Redirect before the request (2026-12-22)

Design facts:

- Learned swaps are dynamic DNR rules with ids from 1000 up. The rules are the only store. Ids below 1000 are the header rules and the early rules from `rules.js`.
- `swapRule` in `lib.js` generalises only a locale host, a path token in segment 1 or 2, and a dropped token in segment 1. A home page is learned alone. All else gives null, because one redirect proves nothing about other URLs.
- The replaced token must name the page's own language, as in `rewriteLocaleUrl`. A host such as `my.` or a path such as `/my/` on a Polish page is a word, not Burmese.
- The safety net also removes a rule when the translation host is dead (name not resolved, connection refused, certificate error). A built-in rule that it removed comes back at the next browser start.
- A swap is learned after the target page loaded and `<html lang>` or the reliable text language names the target. A page that names no language confirms nothing. One live site serves its English page with `<html lang="pl">`, so it is never learned.
- `excludedInitiatorDomains` keeps clicks inside the site out of the rule. A typed URL, a bookmark and an external link have another initiator or none.
- `/pl` that lands on `/en/` (a trailing slash is added) is not learned: the segment count differs.

Chrome behaviour (verified live with Playwright Chromium, build 1248, on 2026-12-22):

- `webRequest.onBeforeRedirect` shows a DNR redirect with status line `HTTP/1.1 307 Internal Redirect`. It shows only the FIRST internal redirect of a request. Later ones are missing, but the server's own redirects all show.
- A redirect loop ends in `onErrorOccurred` with `net::ERR_ABORTED`, not `net::ERR_TOO_MANY_REDIRECTS`. The page itself shows ERR_TOO_MANY_REDIRECTS. So the safety net detects a loop by a URL that occurs three times in the chain.
- Chrome can retry the failed load by itself about 1 second later, as a new request that starts at the last URL of the chain.
- An `allow` rule also switches off `modifyHeaders` rules of the same priority, not only of a lower one. The header rules have priority 2, the redirect and allow rules have priority 1.
- At the same priority, `allow` wins over `redirect`.
- `regexFilter` is matched against the URL with its `#fragment`. A pattern that ends in `/$` does not match `/#top`. A redirect keeps the fragment.
- In `regexSubstitution` a group that did not match gives an empty string.
- `queryTransform` keeps the encoding of the other parameters, but `&x` becomes `&x=`.
- `responseStatus` of the navigation entry is already set at `document_start`.
- The `webRequest` permission adds no install warning to `<all_urls>` (`chrome.management.getPermissionWarningsByManifest` gives the same text with and without it).

Undo ping-pong:

- Symptom: a search page redirected to a 429 page. The undo went back, the original page now answered 429 too, and the undo ran again and again for 15 seconds.
- Cause: the per-tab note stayed valid after an undo. Fix: an undo removes `from` from the note, so it runs once per redirect.
- Verification: `npm run navcheck` failed before the fix (check "an original page that is blocked too") and passes after it.

## Excluded sites (2026-12-24)

- Two `allow` rules of priority 3 (ids 998 and 999, one on `requestDomains`, one on `initiatorDomains`) switch off the header rules of priority 2. Verified with `npm run navcheck`: with the rules, the server gets the browser's own `Accept-Language` and `navigator.language` is not overridden. Without them (content-script check only), the server gets `en` and `navigator.language` is `en`.
- So the content-script check alone stops the redirect but not the header or the navigator override. Both parts are needed.
