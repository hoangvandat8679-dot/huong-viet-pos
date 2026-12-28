'use strict';

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.HVI18n = factory(root);
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (root) {
  const GUEST_SCREENS = new Set(['storefront', 'order']);
  const STAFF_SCREENS = new Set(['clock', 'kitchen', 'hall', 'pos', 'admin']);
  const GUEST_STORAGE_KEY = 'hv_guest_lang';
  const STYLE_ID = 'hv-i18n-style';

  const FALLBACK_LANGS = ['vi', 'en', 'zh', 'ja', 'ko'];
  const FALLBACK_META = {
    vi: { code: 'vi', label: 'Tiếng Việt', nativeLabel: 'Tiếng Việt', native: 'Tiếng Việt', short: 'VI', flag: '🇻🇳', htmlLang: 'vi', dir: 'ltr' },
    en: { code: 'en', label: 'English', nativeLabel: 'English', native: 'English', short: 'EN', flag: '🇬🇧', htmlLang: 'en', dir: 'ltr' },
    zh: { code: 'zh', label: '中文', nativeLabel: '简体中文', native: '简体中文', short: '中文', flag: '🇨🇳', htmlLang: 'zh-Hans', dir: 'ltr' },
    ja: { code: 'ja', label: '日本語', nativeLabel: '日本語', native: '日本語', short: '日本語', flag: '🇯🇵', htmlLang: 'ja', dir: 'ltr' },
    ko: { code: 'ko', label: '한국어', nativeLabel: '한국어', native: '한국어', short: '한국어', flag: '🇰🇷', htmlLang: 'ko', dir: 'ltr' },
  };

  function hasOwn(obj, key) {
    return obj != null && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key);
  }

  function mergeOwnMap(baseObj, remoteObj) {
    const out = {};
    if (baseObj && typeof baseObj === 'object') {
      for (const k of Object.keys(baseObj)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (hasOwn(baseObj, k)) out[k] = baseObj[k];
      }
    }
    if (remoteObj && typeof remoteObj === 'object') {
      for (const k of Object.keys(remoteObj)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (hasOwn(remoteObj, k)) out[k] = remoteObj[k];
      }
    }
    return out;
  }

  function getPack() {
    if (root && root.HVI18nPack) return root.HVI18nPack;
    if (typeof window !== 'undefined' && window.HVI18nPack) return window.HVI18nPack;
    if (typeof window !== 'undefined' && window.__HV_FACTORIES__ && typeof window.__HV_FACTORIES__.i18nPack === 'function') {
      try {
        window.__HV_FACTORIES__.i18nPack();
        if (window.HVI18nPack) return window.HVI18nPack;
      } catch (_) {}
    }
    if (typeof require === 'function') {
      try {
        return require('../../shared/i18n-pack');
      } catch (_) {}
    }
    return null;
  }

  function getSupportedLangs() {
    const p = getPack();
    return (p && Array.isArray(p.SUPPORTED_LANGS) && p.SUPPORTED_LANGS.length)
      ? p.SUPPORTED_LANGS.slice()
      : FALLBACK_LANGS.slice();
  }

  function getLangMetaMap() {
    const p = getPack();
    return (p && p.LANG_META) ? p.LANG_META : FALLBACK_META;
  }

  function isValidLang(val) {
    if (typeof val !== 'string') return false;
    const clean = val.trim().toLowerCase().replace(/_/g, '-');
    const langs = getSupportedLangs();
    return langs.includes(clean) || langs.includes(clean.split('-')[0]);
  }

  function normalizeLang(val) {
    if (!isValidLang(val)) return 'vi';
    const clean = val.trim().toLowerCase().replace(/_/g, '-');
    const langs = getSupportedLangs();
    if (langs.includes(clean)) return clean;
    return clean.split('-')[0];
  }

  function normalizeScreen(screen) {
    const s = String(screen || 'storefront').trim().toLowerCase();
    if (GUEST_SCREENS.has(s) || STAFF_SCREENS.has(s)) return s;
    return 'storefront';
  }

  function readGuestStorageLang() {
    try {
      const store = (typeof localStorage !== 'undefined') ? localStorage : (root && root.localStorage);
      if (!store || typeof store.getItem !== 'function') return null;
      const saved = store.getItem(GUEST_STORAGE_KEY);
      if (saved && isValidLang(saved)) return normalizeLang(saved);
    } catch (_) {}
    return null;
  }

  function writeGuestStorageLang(lang) {
    try {
      const store = (typeof localStorage !== 'undefined') ? localStorage : (root && root.localStorage);
      if (store && typeof store.setItem === 'function') {
        store.setItem(GUEST_STORAGE_KEY, lang);
      }
    } catch (_) {}
  }

  function normalizeConfig(raw) {
    const out = {
      global_lang: 'vi',
      screens: {
        storefront: 'inherit',
        order: 'inherit',
        clock: 'inherit',
        kitchen: 'inherit',
        hall: 'inherit',
        pos: 'inherit',
        admin: 'inherit',
      },
    };
    if (!raw || typeof raw !== 'object') return out;
    const g = raw.global_lang || raw.lang_global || raw.global;
    if (isValidLang(g)) out.global_lang = normalizeLang(g);

    const srcScreens = raw.screens && typeof raw.screens === 'object' ? raw.screens : raw;
    for (const sc of Object.keys(out.screens)) {
      const val = srcScreens[sc] || srcScreens[`lang_screen_${sc}`];
      if (typeof val === 'string') {
        const clean = val.trim().toLowerCase();
        if (clean === 'inherit' || clean === '') {
          out.screens[sc] = 'inherit';
        } else if (isValidLang(clean)) {
          out.screens[sc] = normalizeLang(clean);
        }
      }
    }
    return out;
  }

  function resolveEffectiveLang(screen, cfg, forceLang) {
    const sc = normalizeScreen(screen);
    const normCfg = normalizeConfig(cfg);
    const screenDef = normCfg.screens[sc];
    const hasScreenOverride = screenDef && screenDef !== 'inherit' && isValidLang(screenDef);
    const globalDef = isValidLang(normCfg.global_lang) ? normalizeLang(normCfg.global_lang) : 'vi';

    if (GUEST_SCREENS.has(sc)) {
      if (forceLang && isValidLang(forceLang)) return normalizeLang(forceLang);
      const guestSaved = readGuestStorageLang();
      if (guestSaved) return guestSaved;
      if (hasScreenOverride) return normalizeLang(screenDef);
      return globalDef;
    }

    // Staff screens: forceLang > screen_default > global_default > 'vi'
    if (forceLang && isValidLang(forceLang)) return normalizeLang(forceLang);
    if (hasScreenOverride) return normalizeLang(screenDef);
    return globalDef;
  }

  // Runtime state
  let currentScreen = 'storefront';
  let currentConfig = normalizeConfig(null);
  let currentLang = 'vi';
  let currentBundle = null;
  let langSeq = 0;
  const bundleCache = new Map();
  const listeners = new Set();
  const switcherSyncCallbacks = new Set();

  function getStaticBundleFor(lang) {
    const code = normalizeLang(lang);
    const pack = getPack();
    if (pack && typeof pack.getStaticBundle === 'function') {
      return pack.getStaticBundle(code);
    }
    const metaMap = getLangMetaMap();
    return {
      lang: code,
      meta: hasOwn(metaMap, code) ? metaMap[code] : FALLBACK_META.vi,
      ui: {},
      tabs: {},
      categories: {},
      zones: {},
      stations: {},
      allergens: {},
      modifiers: {},
      modifierGroups: {},
      quickNotes: {},
      menuById: {},
      statuses: {},
      spotlights: {},
      thankYouTemplates: {},
      weekdays: ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'],
      engine: 'pack',
      zeroExternalApi: true,
    };
  }

  function mergeBundles(baseBundle, remoteBundle) {
    if (!remoteBundle || typeof remoteBundle !== 'object') return baseBundle;
    return {
      lang: normalizeLang(remoteBundle.lang || baseBundle.lang),
      meta: mergeOwnMap(baseBundle.meta, remoteBundle.meta),
      ui: mergeOwnMap(baseBundle.ui, remoteBundle.ui),
      tabs: mergeOwnMap(baseBundle.tabs, remoteBundle.tabs),
      categories: mergeOwnMap(baseBundle.categories, remoteBundle.categories),
      zones: mergeOwnMap(baseBundle.zones, remoteBundle.zones),
      stations: mergeOwnMap(baseBundle.stations, remoteBundle.stations),
      allergens: mergeOwnMap(baseBundle.allergens, remoteBundle.allergens),
      modifiers: mergeOwnMap(baseBundle.modifiers, remoteBundle.modifiers),
      modifierGroups: mergeOwnMap(baseBundle.modifierGroups, remoteBundle.modifierGroups),
      quickNotes: mergeOwnMap(baseBundle.quickNotes, remoteBundle.quickNotes),
      menuById: mergeOwnMap(baseBundle.menuById, remoteBundle.menuById),
      statuses: mergeOwnMap(baseBundle.statuses, remoteBundle.statuses),
      spotlights: mergeOwnMap(baseBundle.spotlights, remoteBundle.spotlights),
      thankYouTemplates: mergeOwnMap(baseBundle.thankYouTemplates, remoteBundle.thankYouTemplates),
      weekdays: Array.isArray(remoteBundle.weekdays) && remoteBundle.weekdays.length === 7
        ? remoteBundle.weekdays.slice()
        : baseBundle.weekdays,
      engine: remoteBundle.engine || baseBundle.engine || 'pack',
      zeroExternalApi: true,
    };
  }

  function canUseNetworkFetch() {
    if (typeof fetch !== 'function') return false;
    try {
      const loc = (typeof location !== 'undefined') ? location : (root && root.location);
      if (loc && loc.protocol === 'file:') return false;
    } catch (_) {}
    return true;
  }

  async function safeFetchJson(url, timeoutMs = 2500) {
    if (!canUseNetworkFetch()) return null;
    let timer = null;
    try {
      const opts = { method: 'GET', headers: { Accept: 'application/json' } };
      if (typeof AbortController === 'function') {
        const ac = new AbortController();
        opts.signal = ac.signal;
        timer = setTimeout(() => { try { ac.abort(); } catch (_) {} }, timeoutMs);
      }
      const res = await fetch(url, opts);
      if (!res || !res.ok) return null;
      return await res.json();
    } catch (_) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function injectStylesOnce() {
    const doc = (typeof document !== 'undefined') ? document : (root && root.document);
    if (!doc || !doc.head || typeof doc.getElementById !== 'function') return;
    if (doc.getElementById(STYLE_ID)) return;

    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = [
      ':root {',
      '  --hv-cjk-zh: "Be Vietnam Pro", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif;',
      '  --hv-cjk-ja: "Be Vietnam Pro", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", "Noto Sans CJK JP", system-ui, sans-serif;',
      '  --hv-cjk-ko: "Be Vietnam Pro", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK KR", system-ui, sans-serif;',
      '}',
      'html[data-hv-lang="zh"], html[lang^="zh"] { font-family: var(--hv-cjk-zh); }',
      'html[data-hv-lang="zh"] body, html[lang^="zh"] body { --sans: var(--hv-cjk-zh); --hv-sans: var(--hv-cjk-zh); }',
      'html[data-hv-lang="ja"], html[lang^="ja"] { font-family: var(--hv-cjk-ja); }',
      'html[data-hv-lang="ja"] body, html[lang^="ja"] body { --sans: var(--hv-cjk-ja); --hv-sans: var(--hv-cjk-ja); }',
      'html[data-hv-lang="ko"], html[lang^="ko"] { font-family: var(--hv-cjk-ko); }',
      'html[data-hv-lang="ko"] body, html[lang^="ko"] body { --sans: var(--hv-cjk-ko); --hv-sans: var(--hv-cjk-ko); }',
      '.hv-lang-sw { position: relative; display: inline-flex; align-items: center; gap: 4px; font-family: var(--sans, var(--hv-sans, system-ui, sans-serif)); }',
      '.hv-lang-sw-pills { display: inline-flex; align-items: center; gap: 3px; padding: 3px; border-radius: 999px; border: 1px solid var(--line, rgba(31,26,22,.16)); background: rgba(255,255,255,.55); backdrop-filter: blur(8px); }',
      '.hv-lang-btn { appearance: none; border: 1px solid transparent; background: transparent; color: var(--ink, #1f1a16); font: 600 12px/1 var(--sans, var(--hv-sans, system-ui, sans-serif)); padding: 7px 10px; min-height: 32px; border-radius: 999px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; transition: background .16s ease, color .16s ease, border-color .16s ease; white-space: nowrap; }',
      '.hv-lang-btn:hover { background: rgba(31,26,22,.08); }',
      '.hv-lang-btn.is-active { background: #1f1a16; color: #f6ede0; }',
      '.hv-lang-dd-trigger { appearance: none; border: 1px solid var(--line, rgba(31,26,22,.18)); background: rgba(255,255,255,.68); color: var(--ink, #1f1a16); font: 600 12.5px/1 var(--sans, var(--hv-sans, system-ui, sans-serif)); padding: 0 11px; min-height: 36px; border-radius: 999px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; transition: border-color .16s ease, background .16s ease; white-space: nowrap; }',
      '.hv-lang-dd-trigger:hover { border-color: var(--ink, #1f1a16); }',
      '.hv-lang-dd-menu { position: absolute; right: 0; top: calc(100% + 6px); min-width: 158px; padding: 5px; border-radius: 12px; border: 1px solid var(--line, rgba(31,26,22,.16)); background: #f4efe6; box-shadow: 0 12px 28px rgba(17,12,10,.18); z-index: 950; display: none; flex-direction: column; gap: 2px; }',
      '.hv-lang-sw.is-open .hv-lang-dd-menu { display: flex; }',
      '.hv-lang-dd-opt { appearance: none; border: 0; background: transparent; color: #1f1a16; font: 500 13px/1.2 var(--sans, var(--hv-sans, system-ui, sans-serif)); padding: 9px 10px; border-radius: 8px; cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 8px; text-align: left; width: 100%; }',
      '.hv-lang-dd-opt:hover { background: rgba(31,26,22,.08); }',
      '.hv-lang-dd-opt.is-active { background: #1f1a16; color: #f6ede0; font-weight: 700; }',
      'body.night .hv-lang-sw-pills, .order-view .hv-lang-sw-pills, .hv-lang-sw.is-dark .hv-lang-sw-pills { background: rgba(255,255,255,.06); border-color: rgba(245,236,222,.16); }',
      'body.night .hv-lang-btn, .order-view .hv-lang-btn, .hv-lang-sw.is-dark .hv-lang-btn { color: #f5ecde; }',
      'body.night .hv-lang-btn:hover, .order-view .hv-lang-btn:hover, .hv-lang-sw.is-dark .hv-lang-btn:hover { background: rgba(245,236,222,.12); }',
      'body.night .hv-lang-btn.is-active, .order-view .hv-lang-btn.is-active, .hv-lang-sw.is-dark .hv-lang-btn.is-active { background: var(--gold, #efb444); color: var(--gold-ink, #2a1a06); }',
      'body.night .hv-lang-dd-trigger, .order-view .hv-lang-dd-trigger, .hv-lang-sw.is-dark .hv-lang-dd-trigger { background: rgba(255,255,255,.07); border-color: rgba(245,236,222,.2); color: #f5ecde; }',
      'body.night .hv-lang-dd-menu, .order-view .hv-lang-dd-menu, .hv-lang-sw.is-dark .hv-lang-dd-menu { background: #1e1613; border-color: rgba(239,180,68,.35); box-shadow: 0 14px 32px rgba(0,0,0,.48); }',
      'body.night .hv-lang-dd-opt, .order-view .hv-lang-dd-opt, .hv-lang-sw.is-dark .hv-lang-dd-opt { color: #f5ecde; }',
      'body.night .hv-lang-dd-opt:hover, .order-view .hv-lang-dd-opt:hover, .hv-lang-sw.is-dark .hv-lang-dd-opt:hover { background: rgba(245,236,222,.1); }',
      'body.night .hv-lang-dd-opt.is-active, .order-view .hv-lang-dd-opt.is-active, .hv-lang-sw.is-dark .hv-lang-dd-opt.is-active { background: var(--gold, #efb444); color: #2a1a06; }',
      'body.hv-app .hv-lang-sw-pills, .hv-lang-sw.is-ops .hv-lang-sw-pills { background: var(--hv-surface-2, #f8fafc); border-color: var(--hv-line-strong, #cbd5e1); }',
      'body.hv-app .hv-lang-btn, .hv-lang-sw.is-ops .hv-lang-btn { color: var(--hv-ink, #0f172a); }',
      'body.hv-app .hv-lang-btn.is-active, .hv-lang-sw.is-ops .hv-lang-btn.is-active { background: var(--hv-primary-soft, #f0fdfa); color: var(--hv-primary, #0f766e); border-color: var(--hv-border-teal, #99f6e4); }',
      'body.hv-app .hv-lang-dd-trigger, .hv-lang-sw.is-ops .hv-lang-dd-trigger { background: var(--hv-surface-1, #ffffff); border-color: var(--hv-line-strong, #cbd5e1); color: var(--hv-ink, #0f172a); border-radius: 10px; min-height: 34px; }',
      'body.hv-app .hv-lang-dd-menu, .hv-lang-sw.is-ops .hv-lang-dd-menu { background: var(--hv-surface-1, #ffffff); border-color: var(--hv-line, #e2e8f0); }',
      'body.hv-app .hv-lang-dd-opt, .hv-lang-sw.is-ops .hv-lang-dd-opt { color: var(--hv-ink, #0f172a); }',
      'body.hv-app .hv-lang-dd-opt.is-active, .hv-lang-sw.is-ops .hv-lang-dd-opt.is-active { background: var(--hv-primary-soft, #f0fdfa); color: var(--hv-primary, #0f766e); }',
      '@media (max-width: 640px) { .hv-lang-btn { min-height: 38px; padding: 8px 9px; } .hv-lang-dd-trigger { min-height: 40px; } }',
    ].join('\n');
    doc.head.appendChild(style);
  }

  function syncHtmlAttributes(lang) {
    const doc = (typeof document !== 'undefined') ? document : (root && root.document);
    if (!doc || !doc.documentElement) return;
    const meta = getLangMetaMap()[lang] || FALLBACK_META.vi;
    doc.documentElement.lang = meta.htmlLang || lang;
    if (doc.documentElement.dataset) {
      doc.documentElement.dataset.hvLang = lang;
    } else if (typeof doc.documentElement.setAttribute === 'function') {
      doc.documentElement.setAttribute('data-hv-lang', lang);
    }
  }

  function notifyLangChanged() {
    for (const syncFn of switcherSyncCallbacks) {
      try { syncFn(currentLang); } catch (_) {}
    }
    const meta = getLangMetaMap()[currentLang] || FALLBACK_META.vi;
    for (const fn of listeners) {
      try { fn(currentLang, { lang: currentLang, meta, bundle: currentBundle }); } catch (_) {}
    }
    try {
      const win = (typeof window !== 'undefined') ? window : root;
      if (win && typeof win.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        win.dispatchEvent(new CustomEvent('hv:lang-change', {
          detail: { lang: currentLang, meta, bundle: currentBundle },
        }));
      }
    } catch (_) {}
  }

  async function loadBundle(lang, { fetchRemote = true, forceRefresh = false } = {}) {
    const startSeq = langSeq;
    const code = normalizeLang(lang);
    const staticBundle = getStaticBundleFor(code);

    if (!forceRefresh && bundleCache.has(code)) {
      const cached = bundleCache.get(code);
      if (code === currentLang && startSeq === langSeq) currentBundle = cached;
      return cached;
    }

    let merged = staticBundle;
    if (fetchRemote && canUseNetworkFetch()) {
      const remote = await safeFetchJson(`/api/i18n/bundle/${encodeURIComponent(code)}`, 2500);
      if (remote && typeof remote === 'object') {
        merged = mergeBundles(staticBundle, remote);
      }
    }

    bundleCache.set(code, merged);
    if (code === currentLang && startSeq === langSeq) currentBundle = merged;
    return merged;
  }

  async function init({
    screen = 'storefront',
    config = null,
    forceLang = null,
    fetchConfig = true,
    fetchBundle = true,
  } = {}) {
    const seq = ++langSeq;
    currentScreen = normalizeScreen(screen);
    injectStylesOnce();

    if (config && typeof config === 'object') {
      currentConfig = normalizeConfig(config);
    } else if (fetchConfig && canUseNetworkFetch()) {
      const remoteCfg = await safeFetchJson('/api/i18n/config', 2000);
      if (seq !== langSeq) {
        return {
          lang: currentLang,
          config: getConfig(),
          bundle: currentBundle,
        };
      }
      if (remoteCfg) currentConfig = normalizeConfig(remoteCfg);
    }

    const nextLang = resolveEffectiveLang(currentScreen, currentConfig, forceLang);
    currentLang = nextLang;
    currentBundle = getStaticBundleFor(nextLang);
    syncHtmlAttributes(currentLang);

    // Load remote bundle (silent fallback to static pack) with stale-race guard
    const loaded = await loadBundle(nextLang, { fetchRemote: fetchBundle });
    if (seq !== langSeq || nextLang !== currentLang) {
      return {
        lang: currentLang,
        config: getConfig(),
        bundle: currentBundle,
      };
    }
    currentBundle = loaded;
    applyDom();
    notifyLangChanged();

    return {
      lang: currentLang,
      config: getConfig(),
      bundle: currentBundle,
    };
  }

  async function setLang(lang, { persistGuest = true, apply = true, fetchBundle = true } = {}) {
    const seq = ++langSeq;
    const code = normalizeLang(lang);
    currentLang = code;
    if (persistGuest && GUEST_SCREENS.has(currentScreen)) {
      writeGuestStorageLang(code);
    }
    currentBundle = getStaticBundleFor(code);
    syncHtmlAttributes(code);

    if (fetchBundle) {
      const loaded = await loadBundle(code, { fetchRemote: true });
      if (seq !== langSeq || code !== currentLang) {
        return currentLang;
      }
      currentBundle = loaded;
    }
    if (seq !== langSeq || code !== currentLang) {
      return currentLang;
    }
    if (apply) {
      applyDom();
    }
    notifyLangChanged();
    return code;
  }

  function getLang() {
    return currentLang;
  }

  function getScreen() {
    return currentScreen;
  }

  function getConfig() {
    return {
      global_lang: currentConfig.global_lang,
      screens: Object.assign({}, currentConfig.screens),
    };
  }

  function setConfig(nextConfig) {
    currentConfig = normalizeConfig(nextConfig);
    return getConfig();
  }

  async function applyRemoteConfig(nextConfig, { fetchBundle = true } = {}) {
    currentConfig = normalizeConfig(nextConfig);
    const nextLang = resolveEffectiveLang(currentScreen, currentConfig, null);
    if (nextLang !== currentLang) {
      const seq = ++langSeq;
      currentLang = nextLang;
      currentBundle = getStaticBundleFor(nextLang);
      syncHtmlAttributes(nextLang);
      const loaded = await loadBundle(nextLang, { fetchRemote: fetchBundle });
      if (seq !== langSeq || nextLang !== currentLang) {
        return currentLang;
      }
      currentBundle = loaded;
      applyDom();
      notifyLangChanged();
    }
    return currentLang;
  }

  function getBundle() {
    if (!currentBundle) currentBundle = getStaticBundleFor(currentLang);
    return currentBundle;
  }

  function interpolate(str, vars) {
    if (!vars || typeof vars !== 'object') return str;
    return String(str).replace(/\{([A-Za-z0-9_.-]+)\}/g, (m, k) => {
      return Object.prototype.hasOwnProperty.call(vars, k) && vars[k] !== undefined && vars[k] !== null
        ? String(vars[k])
        : m;
    });
  }

  function t(key, vars, fallback) {
    if (!key) return '';
    const b = getBundle();
    const pack = getPack();
    let raw = (b && hasOwn(b.ui, key) && typeof b.ui[key] === 'string') ? b.ui[key] : null;
    if (raw === null && pack && pack.UI_STRINGS) {
      const langMap = hasOwn(pack.UI_STRINGS, currentLang) ? pack.UI_STRINGS[currentLang] : null;
      if (hasOwn(langMap, key) && typeof langMap[key] === 'string') raw = langMap[key];
      else if (hasOwn(pack.UI_STRINGS, 'vi') && hasOwn(pack.UI_STRINGS.vi, key) && typeof pack.UI_STRINGS.vi[key] === 'string') {
        raw = pack.UI_STRINGS.vi[key];
      }
    }
    if (raw === null) {
      raw = (typeof fallback === 'string' && fallback) ? fallback : String(key);
    }
    return interpolate(raw, vars);
  }

  function tMenu(itemOrId, field = 'name') {
    if (!itemOrId) return '';
    const b = getBundle();
    const id = typeof itemOrId === 'string' ? itemOrId : (hasOwn(itemOrId, 'id') ? itemOrId.id : null);
    const f = field === 'desc' ? 'description' : field;
    if (id && b && hasOwn(b.menuById, id) && hasOwn(b.menuById[id], f) && typeof b.menuById[id][f] === 'string') {
      return b.menuById[id][f];
    }
    if (typeof itemOrId === 'object') {
      if (hasOwn(itemOrId, f) && typeof itemOrId[f] === 'string') return itemOrId[f];
      if (f === 'description' && hasOwn(itemOrId, 'desc') && typeof itemOrId.desc === 'string') return itemOrId.desc;
    }
    return typeof itemOrId === 'string' ? itemOrId : '';
  }

  function tTab(tabName) {
    if (!tabName) return '';
    const b = getBundle();
    if (b && hasOwn(b.tabs, tabName) && typeof b.tabs[tabName] === 'string') return b.tabs[tabName];
    return String(tabName);
  }

  function tCat(catName) {
    if (!catName) return '';
    const b = getBundle();
    if (b && hasOwn(b.categories, catName) && typeof b.categories[catName] === 'string') return b.categories[catName];
    return String(catName);
  }

  function tZone(zoneName) {
    if (!zoneName) return '';
    const b = getBundle();
    if (b && hasOwn(b.zones, zoneName) && typeof b.zones[zoneName] === 'string') return b.zones[zoneName];
    return String(zoneName);
  }

  function tStation(stationOrId, { short = false } = {}) {
    if (!stationOrId) return '';
    const id = typeof stationOrId === 'string' ? stationOrId : (hasOwn(stationOrId, 'id') ? stationOrId.id : null);
    const b = getBundle();
    if (id && b && hasOwn(b.stations, id) && b.stations[id] && typeof b.stations[id] === 'object') {
      const st = b.stations[id];
      const val = short
        ? (hasOwn(st, 'short') && st.short ? st.short : (hasOwn(st, 'name') ? st.name : ''))
        : (hasOwn(st, 'name') ? st.name : '');
      if (typeof val === 'string' && val) return val;
    }
    if (typeof stationOrId === 'object') {
      const sName = hasOwn(stationOrId, 'short_name') ? stationOrId.short_name : '';
      const name = hasOwn(stationOrId, 'name') ? stationOrId.name : '';
      return short ? (sName || name || '') : (name || '');
    }
    return String(stationOrId);
  }

  function tModifier(modOrId) {
    if (!modOrId) return '';
    const b = getBundle();
    if (typeof modOrId === 'string') {
      if (b && hasOwn(b.modifiers, modOrId) && typeof b.modifiers[modOrId] === 'string') return b.modifiers[modOrId];
      const pack = getPack();
      if (pack && typeof pack.lookupPackTranslation === 'function') {
        const hit = pack.lookupPackTranslation(modOrId, 'vi', currentLang);
        if (hit) return hit;
      }
      return modOrId;
    }
    if (typeof modOrId === 'object') {
      const mid = hasOwn(modOrId, 'id') ? modOrId.id : null;
      if (mid && b && hasOwn(b.modifiers, mid) && typeof b.modifiers[mid] === 'string') {
        return b.modifiers[mid];
      }
      if (hasOwn(modOrId, 'label') && typeof modOrId.label === 'string') return modOrId.label;
    }
    return '';
  }

  function tModifierGroup(title) {
    if (!title) return '';
    const b = getBundle();
    if (b && hasOwn(b.modifierGroups, title) && typeof b.modifierGroups[title] === 'string') return b.modifierGroups[title];
    return String(title);
  }

  function tQuickNote(note) {
    if (!note) return '';
    const b = getBundle();
    if (b && hasOwn(b.quickNotes, note) && typeof b.quickNotes[note] === 'string') return b.quickNotes[note];
    return String(note);
  }

  function tAllergen(code, { short = false } = {}) {
    if (!code) return '';
    const b = getBundle();
    if (b && hasOwn(b.allergens, code) && b.allergens[code]) {
      const entry = b.allergens[code];
      if (typeof entry === 'string') return entry;
      if (typeof entry === 'object') {
        const sh = hasOwn(entry, 'short') ? entry.short : '';
        const lb = hasOwn(entry, 'label') ? entry.label : '';
        return short ? (sh || lb || String(code)) : (lb || sh || String(code));
      }
    }
    return String(code);
  }

  function tStatus(statusKey) {
    if (statusKey === undefined || statusKey === null) return '';
    const key = String(statusKey);
    const b = getBundle();
    if (b && hasOwn(b.statuses, key) && typeof b.statuses[key] === 'string') return b.statuses[key];
    return t(`order.status.${key}`, null, key);
  }

  function tRole(roleKey) {
    if (!roleKey) return '';
    return t(`role.${String(roleKey).toLowerCase()}`, null, String(roleKey));
  }

  function tError(code, fallbackMsg) {
    if (!code) return fallbackMsg || t('err.NETWORK');
    return t(`err.${code}`, null, fallbackMsg || String(code));
  }

  function safeBrHtml(raw) {
    // Allow strictly <br> / <br/> breaks while escaping all other HTML
    const escaped = String(raw)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    return escaped.replace(/&lt;br\s*\/?&gt;/gi, '<br>');
  }

  function parseVarsAttr(el) {
    if (!el || typeof el.getAttribute !== 'function') return null;
    const raw = el.getAttribute('data-i18n-vars');
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function applyDom(rootEl) {
    const scope = rootEl || (typeof document !== 'undefined' ? document : (root && root.document));
    if (!scope || typeof scope.querySelectorAll !== 'function') return;

    const textNodes = scope.querySelectorAll('[data-i18n]');
    for (const el of textNodes) {
      const key = el.getAttribute('data-i18n');
      if (!key) continue;
      el.textContent = t(key, parseVarsAttr(el));
    }

    const htmlNodes = scope.querySelectorAll('[data-i18n-html]');
    for (const el of htmlNodes) {
      const key = el.getAttribute('data-i18n-html');
      if (!key) continue;
      el.innerHTML = safeBrHtml(t(key, parseVarsAttr(el)));
    }

    const phNodes = scope.querySelectorAll('[data-i18n-placeholder]');
    for (const el of phNodes) {
      const key = el.getAttribute('data-i18n-placeholder');
      if (!key) continue;
      el.placeholder = t(key, parseVarsAttr(el));
    }

    const titleNodes = scope.querySelectorAll('[data-i18n-title]');
    for (const el of titleNodes) {
      const key = el.getAttribute('data-i18n-title');
      if (!key) continue;
      el.setAttribute('title', t(key, parseVarsAttr(el)));
    }

    const ariaNodes = scope.querySelectorAll('[data-i18n-aria]');
    for (const el of ariaNodes) {
      const key = el.getAttribute('data-i18n-aria');
      if (!key) continue;
      el.setAttribute('aria-label', t(key, parseVarsAttr(el)));
    }
  }

  function renderSwitcher(container, {
    variant = 'pills',
    theme = 'auto',
    persistGuest = true,
    onChange: onSelectChange,
  } = {}) {
    const doc = (typeof document !== 'undefined') ? document : (root && root.document);
    if (!doc || !container) return null;

    if (typeof container._hvLangCleanup === 'function') {
      try { container._hvLangCleanup(); } catch (_) {}
    }

    injectStylesOnce();

    const langs = getSupportedLangs();
    const metaMap = getLangMetaMap();

    const wrap = doc.createElement('div');
    wrap.className = 'hv-lang-sw';
    if (theme === 'dark') wrap.classList.add('is-dark');
    else if (theme === 'ops') wrap.classList.add('is-ops');

    let pickSeq = 0;
    async function handlePick(code) {
      const myPick = ++pickSeq;
      const expected = normalizeLang(code);
      const active = await setLang(code, { persistGuest, apply: true, fetchBundle: true });
      if (myPick === pickSeq && active === expected && getLang() === active && typeof onSelectChange === 'function') {
        try { onSelectChange(active); } catch (_) {}
      }
    }

    let syncFn = null;
    let onDocClick = null;
    let onDocKey = null;

    if (variant === 'dropdown') {
      const trigger = doc.createElement('button');
      trigger.type = 'button';
      trigger.className = 'hv-lang-dd-trigger';
      trigger.setAttribute('aria-haspopup', 'listbox');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.setAttribute('aria-label', 'Language');

      const menu = doc.createElement('div');
      menu.className = 'hv-lang-dd-menu';
      menu.setAttribute('role', 'listbox');
      menu.setAttribute('aria-label', 'Select language');

      const optionBtns = new Map();
      for (const code of langs) {
        const meta = (hasOwn(metaMap, code) ? metaMap[code] : null) || FALLBACK_META[code];
        const opt = doc.createElement('button');
        opt.type = 'button';
        opt.className = 'hv-lang-dd-opt';
        opt.setAttribute('role', 'option');
        opt.dataset.hvLangOpt = code;

        const left = doc.createElement('span');
        left.textContent = `${meta.flag} ${meta.nativeLabel || meta.label}`;
        const right = doc.createElement('span');
        right.textContent = meta.short;
        right.style.opacity = '0.7';
        right.style.fontSize = '11px';

        opt.appendChild(left);
        opt.appendChild(right);
        opt.addEventListener('click', (e) => {
          e.stopPropagation();
          closeMenu();
          handlePick(code);
        });
        menu.appendChild(opt);
        optionBtns.set(code, opt);
      }

      function closeMenu() {
        wrap.classList.remove('is-open');
        trigger.setAttribute('aria-expanded', 'false');
      }

      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = wrap.classList.toggle('is-open');
        trigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      });

      onDocClick = (e) => {
        if (!wrap.contains(e.target)) closeMenu();
      };
      onDocKey = (e) => {
        if (e.key === 'Escape' && wrap.classList.contains('is-open')) {
          closeMenu();
          try { trigger.focus(); } catch (_) {}
        }
      };
      if (typeof doc.addEventListener === 'function') {
        doc.addEventListener('click', onDocClick);
        doc.addEventListener('keydown', onDocKey);
      }

      function syncDropdown(activeLang) {
        const meta = (hasOwn(metaMap, activeLang) ? metaMap[activeLang] : null) || FALLBACK_META.vi;
        trigger.textContent = `${meta.flag} ${meta.short} ▾`;
        for (const [code, btn] of optionBtns.entries()) {
          const active = code === activeLang;
          btn.classList.toggle('is-active', active);
          btn.setAttribute('aria-selected', active ? 'true' : 'false');
        }
      }

      wrap.appendChild(trigger);
      wrap.appendChild(menu);
      syncDropdown(currentLang);
      syncFn = syncDropdown;
      switcherSyncCallbacks.add(syncDropdown);
    } else {
      const pills = doc.createElement('div');
      pills.className = 'hv-lang-sw-pills';
      pills.setAttribute('role', 'group');
      pills.setAttribute('aria-label', 'Language switcher');

      const pillBtns = new Map();
      for (const code of langs) {
        const meta = (hasOwn(metaMap, code) ? metaMap[code] : null) || FALLBACK_META[code];
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'hv-lang-btn';
        btn.dataset.hvLangOpt = code;
        btn.setAttribute('aria-label', meta.nativeLabel || meta.label);
        btn.textContent = meta.short;
        btn.addEventListener('click', () => handlePick(code));
        pills.appendChild(btn);
        pillBtns.set(code, btn);
      }

      function syncPills(activeLang) {
        for (const [code, btn] of pillBtns.entries()) {
          const active = code === activeLang;
          btn.classList.toggle('is-active', active);
          btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        }
      }

      wrap.appendChild(pills);
      syncPills(currentLang);
      syncFn = syncPills;
      switcherSyncCallbacks.add(syncPills);
    }

    let cleaned = false;
    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      if (typeof doc.removeEventListener === 'function') {
        if (onDocClick) doc.removeEventListener('click', onDocClick);
        if (onDocKey) doc.removeEventListener('keydown', onDocKey);
      }
      if (syncFn) {
        switcherSyncCallbacks.delete(syncFn);
      }
      if (container._hvLangCleanup === cleanup) {
        container._hvLangCleanup = null;
      }
    }

    container._hvLangCleanup = cleanup;
    wrap.destroy = cleanup;

    const win = (typeof window !== 'undefined') ? window : root;
    if (win && typeof win.__HV_REGISTER_DISPOSE__ === 'function') {
      try { win.__HV_REGISTER_DISPOSE__(cleanup); } catch (_) {}
    }

    container.innerHTML = '';
    container.appendChild(wrap);
    return wrap;
  }

  function onChange(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }

  return {
    SUPPORTED_LANGS: getSupportedLangs(),
    LANG_META: getLangMetaMap(),
    GUEST_STORAGE_KEY,
    init,
    loadBundle,
    setLang,
    getLang,
    getScreen,
    getConfig,
    setConfig,
    getBundle,
    resolveEffectiveLang,
    applyRemoteConfig,
    t,
    tMenu,
    tTab,
    tCat,
    tCategory: tCat,
    tZone,
    tStation,
    tModifier,
    tModifierGroup,
    tQuickNote,
    tAllergen,
    tStatus,
    tRole,
    tError,
    applyDom,
    renderSwitcher,
    onChange,
  };
});
