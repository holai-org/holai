/* holai plugin-UI i18n.
 *
 * Every plugin page includes the loader once:
 *     <script src="/plugins-i18n.js"></script>
 * and marks its texts:
 *     <span data-i18n="KEY">English text</span>     (textContent)
 *     <input ... data-i18n-ph="KEY" placeholder="…"> (placeholder)
 *     <button data-i18n-title="KEY" title="…">       (title attribute)
 * Dynamic strings in the page's own script use the synchronous helper:
 *     const t = window.holaiT.t;  ... t('SAVED', { model }) ...
 *
 * Translations are flat { KEY: "text with {vars}" } objects in the plugin's
 * <dir>/ui/i18n/<lang>.json (en.json included — it is the fallback table for
 * keys whose language file has no entry yet). Language chosen from
 * localStorage 'holai_lang', else the browser's first language with a file,
 * else English. A tiny language select is injected bottom-right when more
 * than one language file exists.
 */
(function () {
  'use strict';
  const LANGS = ['en', 'ru', 'es', 'de', 'pl', 'fr', 'nl']; // matches the server catalog
  const LS_KEY = 'holai_lang';
  const base = (l) => String(l || '').toLowerCase().split(/[-_]/)[0];

  let currentTable = null; // filled after the language JSON arrives

  // {vars} substitution for a given translated (or raw) string
  function fmt(s, vars = {}) {
    for (const [k, v] of Object.entries(vars)) {
      s = s.replaceAll(`{${k}}`, v == null ? '' : String(v));
    }
    return s;
  }

  const t = (key, vars = {}) => {
    const s = currentTable ? currentTable[key] : null;
    return s == null ? key : fmt(s, vars); // untranslated → visible key, never blank
  };

  function apply() {
    document.documentElement.lang = holaiT.lang;
    for (const el of document.querySelectorAll('[data-i18n]')) {
      const k = el.getAttribute('data-i18n');
      if (currentTable && currentTable[k] != null) el.textContent = t(k);
    }
    for (const el of document.querySelectorAll('[data-i18n-ph]')) {
      const k = el.getAttribute('data-i18n-ph');
      if (currentTable && currentTable[k] != null) el.placeholder = t(k);
    }
    for (const el of document.querySelectorAll('[data-i18n-title]')) {
      const k = el.getAttribute('data-i18n-title');
      if (currentTable && currentTable[k] != null) el.title = t(k);
    }
  }

  async function switchTo(newLang) {
    currentTable = newLang === 'en' ? en : { ...en, ...((await loadFile(newLang)) || {}) };
    holaiT.lang = newLang;
    apply();
    // dynamic page strings (rows, buttons drawn by the page's own script)
    // re-render on this event — pages listening re-call their draw functions
    window.dispatchEvent(new CustomEvent('holaiT:lang', { detail: { lang: newLang } }));
  }

  // resolves once the language table is loaded — pages that draw translated
  // content immediately must await it, otherwise t() returns the raw key
  let readyResolve;
  const ready = new Promise((r) => { readyResolve = r; });

  const holaiT = { lang: 'en', langs: [], t, apply, switchTo, ready };
  // assigned SYNCHRONOUSLY, before any network fetch — plugin pages run their
  // own scripts the moment the loader tag is parsed and may call t() earlier
  // than the translations arrive (the loader must never be the bottleneck)
  window.holaiT = holaiT;

  let en = {}; // live language change + init share the English base table

  async function loadFile(lang) {
    try {
      // 'reload' = fetch fresh from the network every page load, never the
      // disk cache (a stale cached table used to fall back to the English
      // merge and showed untranslated new keys)
      const r = await fetch(`i18n/${lang}.json`, { cache: 'reload' });
      if (!r.ok) return null;
      const j = await r.json();
      if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
      return j;
    } catch { return null; }
  }

  (async function init() {
    // probe availability fresh on EVERY load — no session cache: a probe
    // cached when some plugins had no language files locked pages in English
    // for the rest of the browser session even after the files were added
    en = (await loadFile('en')) || {};
    const files = {};
    await Promise.all(LANGS.map(async (l) => { if (l !== 'en') files[l] = await loadFile(l); }));
    const present = ['en', ...LANGS.filter((l) => l !== 'en' && files[l])];
    holaiT.langs = present;

    const saved = base(
      // a NATIVE client (mobile dashboard) passes its app language as ?lang=
      // — it outranks localStorage, which a foreign WebView does not have
      new URLSearchParams(location.search).get('lang')
      || localStorage.getItem(LS_KEY) || ''
    );
    const lang = present.includes(saved) ? saved
      : (navigator.languages || []).map(base).find((b) => present.includes(b)) || 'en';
    currentTable = lang === 'en' ? en : { ...en, ...files[lang] };
    holaiT.lang = lang;
    readyResolve();

    if (document.readyState === 'loading') {
      await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));
    }
    apply();
    /* language selection happens in the dashboard menu only — no in-page select */

  })();

  // live language change: the dashboard (same origin) updates 'holai_lang' —
  // the storage event reaches this iframe/plugin tab, so rebuild the table
  // and re-apply the annotations WITHOUT a page reload; dynamic page strings
  // pick the new wording on their next render. Attached from the first tick —
  // sessions with a single language simply never fire it.
  window.addEventListener('storage', (e) => {
    if (e.key !== LS_KEY || !e.newValue) return;
    const want = base(e.newValue);
    if (holaiT.langs.includes(want) && want !== holaiT.lang) switchTo(want);
  });
})();

/* the loader file doubles as the server-sent asset; safe to execute as a script */
