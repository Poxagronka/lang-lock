# Lang Lock — Privacy Policy

Last updated: 2026-12-22.

## What Lang Lock collects

Nothing leaves your device for us. Lang Lock has no server, no analytics, no telemetry and no ads. It never sends your browsing history, page content, cookies or personal data to the developer or to anyone else. It does not keep a list of the pages you visit. It does remember, on your device only, the sites where it switched the language (see "What Lang Lock stores"). It reads a sample of the page text only to detect the page language on your device.

Debug log is an option in the popup, and it is off by default. When you turn it on, Lang Lock keeps its last 50 language decisions on your device: the page URL, the detected languages and the redirect result. It never sends them. You copy them yourself with the Copy debug log button. Turning the option off deletes them.

## What Lang Lock stores

**Your language.** The language you pick in the popup (for example `en` or `off`). Chrome keeps it in `chrome.storage.sync`, so it follows your Chrome profile if you turn on Chrome sync.

**Sites where Lang Lock is off.** The sites that you exclude with the "Disable on <site>" button in the popup, for example `example.com`. Chrome keeps this list in `chrome.storage.sync`, so it follows your Chrome profile if you turn on Chrome sync. Lang Lock never sends it. Click "Enable on <site>" to remove a site.

**Sites where a redirect worked.** When Lang Lock moves you to a site's own translation and that page loads in your language, it can remember the replacement. The next visit then opens the translation at once. It remembers:

- the site address and the language part to replace, for example "on `https://shop.example`, replace `/pl/` with `/en/`". When the language is the second part of the path, the first part is stored too (for example `/gr/el/`),
- for a home page: the address of its translation.

This list shows which sites you used in another language. It has no visit times, no page text and no other pages. Chrome keeps it on your device as `declarativeNetRequest` rules of the extension. Lang Lock never sends it, and Chrome does not sync it. Lang Lock adds nothing to the list in an incognito window.

The list is deleted when you change the language, choose "Off" or uninstall Lang Lock. It holds at most 500 entries, and the oldest one goes first. Lang Lock also deletes an entry when the replacement stops working.

**A note per tab.** Lang Lock keeps a short-lived note per tab in `chrome.storage.session` (the time of its last redirect in that tab, and the URLs it redirected from and to) to prevent redirect loops, to undo a redirect that lands on an error page and to confirm that a redirect worked. Lang Lock deletes the note when the tab closes, and Chrome deletes it when the browser closes.

## What leaves your browser

Nothing goes to the developer or to any analytics or ad service. The extension changes requests that your browser already sends, and sends a few requests of its own:

- It sets the `Accept-Language` header to your language on requests to the sites you visit.
- It changes some page addresses before the request: it adds your language (`hl`) to Google addresses that have none, it opens the English section for a short built-in list of home pages, and it uses the remembered replacements.
- Before it moves a page to the site's own translation, the extension's background script sends its own status-check requests: a `HEAD` request to each candidate translated URL, then a `GET` request when the `HEAD` request fails, until one answers 2xx. It can repeat the checks once on the same page. A request to the site you are on carries your cookies for that site, as a normal visit does. A request to another origin carries no cookies. A candidate URL comes from the page itself (its `hreflang` links or its own URL) or from a small built-in list of known translation URLs, so it can be on another domain that the page links to (for example the site's English subdomain).

The page text sample that decides "is this page already in my language" stays on your device: Chrome's built-in `chrome.i18n.detectLanguage` runs locally.

## Why Lang Lock needs access to all sites

The language must be set on every site you open, before the page loads. `<all_urls>` lets the `declarativeNetRequest` rules change the `Accept-Language` header and open the translation on every site, lets the content script read the page language and `hreflang` links, and lets the service worker check a translated URL before it redirects you. The extension cannot do its single job on a site it has no access to.

## Why Lang Lock needs webRequest

A remembered replacement can stop working: the site can send the browser back again and again, or answer with an error page. `webRequest` lets Lang Lock see the addresses and the result of each page load. When its own rule caused the problem, it deletes that rule and opens the original page. Lang Lock only observes. It does not block or change requests with `webRequest`, and it does not read their content. It keeps the addresses of a redirected page load in memory until that load ends. When it opens the original page again, it puts that address in the note per tab. It never sends them.

## Contact

Open an issue in the project repository.
