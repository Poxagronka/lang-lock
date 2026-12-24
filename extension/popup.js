const TAGS = [
  'en', 'en-GB', 'en-US', 'ar', 'bg', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'es', 'es-419', 'et', 'fa', 'fi', 'fil', 'fr',
  'he', 'hi', 'hr', 'hu', 'id', 'it', 'ja', 'ko', 'lt', 'lv', 'ms', 'nb', 'nl', 'pl', 'pt-BR', 'pt-PT', 'ro', 'ru', 'sk',
  'sl', 'sr', 'sv', 'sw', 'ta', 'th', 'tr', 'uk', 'ur', 'vi', 'zh-CN', 'zh-TW', 'kk',
];
const names = new Intl.DisplayNames([chrome.i18n.getUILanguage()], { type: 'language' });
const select = document.getElementById('lang');
select.add(new Option('Off', 'off'));
TAGS.map((t) => [names.of(t), t])
  .sort(([a], [b]) => a.localeCompare(b))
  .forEach(([name, t]) => select.add(new Option(`${name} (${t})`, t)));
chrome.storage.sync.get('lang').then(({ lang }) => (select.value = lang || 'en'));
select.addEventListener('change', () => chrome.storage.sync.set({ lang: select.value }));

// Exclude the site of the current tab from all of Lang Lock's work, or take it back. The reload shows the change.
const siteButton = document.getElementById('site');
chrome.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
  if (!/^https?:/.test(tab?.url || '')) return;
  const site = LangLock.siteOf(new URL(tab.url).hostname);
  let { excluded = [] } = await chrome.storage.sync.get('excluded');
  const show = () => (siteButton.textContent = `${excluded.includes(site) ? 'Enable' : 'Disable'} on ${site}`);
  show();
  siteButton.hidden = false;
  siteButton.addEventListener('click', async () => {
    excluded = excluded.includes(site) ? excluded.filter((s) => s !== site) : [...excluded, site];
    await chrome.storage.sync.set({ excluded });
    show();
    chrome.tabs.reload(tab.id);
  });
});

// Debug log: off by default. Records stay in chrome.storage.local until it is turned off.
const debug = document.getElementById('debug');
const copy = document.getElementById('copy');
chrome.storage.sync.get('debug').then(({ debug: on }) => {
  debug.checked = !!on;
  copy.hidden = !on;
});
debug.addEventListener('change', () => {
  copy.hidden = !debug.checked;
  chrome.storage.sync.set({ debug: debug.checked });
  if (!debug.checked) chrome.storage.local.remove('log');
});
copy.addEventListener('click', async () => {
  const { log = [] } = await chrome.storage.local.get('log');
  await navigator.clipboard.writeText(JSON.stringify(log, null, 1));
  copy.textContent = `Copied ${log.length} entries`;
});
