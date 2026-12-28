/* ==========================================================================
   Hương Việt — Operational Browser SDK (shared/client.js)
   Exposes window.HVClient for /kitchen, /hall, /pos, and /admin
   ========================================================================== */
(function (global) {
  'use strict';

  const BACKOFF_STEPS = [500, 1000, 2000, 5000, 10000, 15000];
  const BACKOFF_MAX_MS = 15000;
  const SOUND_STORAGE_KEY = 'hv-ops-sound';
  const OUTBOX_STORAGE_KEY = 'hv-ops-outbox';

  let currentTimezone = 'Asia/Ho_Chi_Minh';
  let serverOffsetMs = 0;
  let lastNetBannerStatus = 'online';
  let activeWsHandle = null;
  let reAuthInFlight = false;
  let outboxFlushing = false;

  const AUTH_EXEMPT_401_RE = /^\/api\/(auth\/login|auth\/login-qr|auth\/me|auth\/verify-override|auth\/logout|auth\/demo-hints|clock\/punch)(\?|$)/i;
  const DEFERRED_OPS_SCREENS = new Set(['clock', 'kitchen', 'hall', 'pos']);

  function getCurrentScreen() {
    if (typeof document !== 'undefined' && document.body) {
      const attr = String(document.body.getAttribute('data-hv-screen') || '').trim().toLowerCase();
      if (attr) return attr;
    }
    const p = String((global.location && global.location.pathname) || '').toLowerCase();
    if (p.startsWith('/clock') || p.startsWith('/cham-cong')) return 'clock';
    if (p.startsWith('/kitchen') || p.startsWith('/bep')) return 'kitchen';
    if (p.startsWith('/hall')) return 'hall';
    if (p.startsWith('/pos') || p.startsWith('/thanh-toan')) return 'pos';
    if (p.startsWith('/admin') || p.startsWith('/quan-tri')) return 'admin';
    if (p.startsWith('/order')) return 'order';
    return 'storefront';
  }

  function isDeferredOpsScreen() {
    return DEFERRED_OPS_SCREENS.has(getCurrentScreen());
  }

  function t(key, vars, fallback) {
    try {
      if (global.HVI18n && typeof global.HVI18n.t === 'function') {
        return global.HVI18n.t(key, vars, fallback);
      }
    } catch (_) {}
    if (typeof fallback === 'string' && fallback) {
      if (!vars || typeof vars !== 'object') return fallback;
      return fallback.replace(/\{([A-Za-z0-9_.-]+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m));
    }
    return String(key || '');
  }

  function extractQrToken(scanned) {
    if (!scanned) return '';
    const raw = typeof scanned === 'string' ? scanned : (scanned.token || scanned.raw || '');
    // Preserve trailing Base45 ASCII space (0x20); only strip BOM, leading spaces/newlines, and trailing CR/LF/TAB
    return String(raw).replace(/^\uFEFF/, '').replace(/^[ \r\n\t]+/, '').replace(/[\r\n\t]+$/, '');
  }

  let opsI18nInited = false;
  function initOpsI18n() {
    if (opsI18nInited || typeof document === 'undefined') return;
    const screen = getCurrentScreen();
    if (screen === 'storefront' || screen === 'order') return;
    if (!global.HVI18n || typeof global.HVI18n.init !== 'function') return;
    opsI18nInited = true;
    Promise.resolve(global.HVI18n.init({ screen }))
      .then(() => {
        try {
          if (typeof global.HVI18n.applyDom === 'function') global.HVI18n.applyDom();
          if (typeof renderIdentityPill === 'function') renderIdentityPill();
        } catch (_) {}
      })
      .catch(() => {});
  }

  async function handleLanguageConfigUpdated(payload) {
    try {
      const cfg = (payload && payload.config) || payload || {};
      if (global.HVI18n && typeof global.HVI18n.applyRemoteConfig === 'function') {
        await global.HVI18n.applyRemoteConfig(cfg);
        if (typeof global.HVI18n.applyDom === 'function') global.HVI18n.applyDom();
      }
      if (typeof renderIdentityPill === 'function') renderIdentityPill();
    } catch (_) {}
    if (typeof global.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      global.dispatchEvent(new CustomEvent('hv:language-updated', { detail: payload || {} }));
    }
  }

  async function handleI18nCatalogUpdated(payload) {
    try {
      if (global.HVI18n && typeof global.HVI18n.loadBundle === 'function') {
        const lang = typeof global.HVI18n.getLang === 'function' ? global.HVI18n.getLang() : 'vi';
        await global.HVI18n.loadBundle(lang, { fetchRemote: true, forceRefresh: true, force: true });
        if (typeof global.HVI18n.applyDom === 'function') global.HVI18n.applyDom();
      }
      if (typeof renderIdentityPill === 'function') renderIdentityPill();
    } catch (_) {}
    if (typeof global.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      global.dispatchEvent(new CustomEvent('hv:i18n-updated', { detail: payload || {} }));
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initOpsI18n, { once: true });
    } else {
      setTimeout(initOpsI18n, 0);
    }
    const onLangChangedEvt = () => {
      try {
        if (typeof renderIdentityPill === 'function') renderIdentityPill();
      } catch (_) {}
    };
    if (typeof global.addEventListener === 'function') {
      global.addEventListener('hv:lang-change', onLangChangedEvt);
      if (typeof global.__HV_REGISTER_DISPOSE__ === 'function') {
        global.__HV_REGISTER_DISPOSE__(() => {
          global.removeEventListener('hv:lang-change', onLangChangedEvt);
        });
      }
    }
  }

  function withJitter(ms) {
    const base = Math.min(BACKOFF_MAX_MS, Math.max(250, Number(ms) || 500));
    const factor = 0.7 + Math.random() * 0.6; // +/- 30%
    return Math.min(BACKOFF_MAX_MS, Math.round(base * factor));
  }

  function newIdempotencyKey(prefix = 'hv') {
    const safePrefix = String(prefix || 'hv').replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 16) || 'hv';
    try {
      if (global.crypto && typeof global.crypto.randomUUID === 'function') {
        return `${safePrefix}-${global.crypto.randomUUID()}`;
      }
    } catch (_) {}
    const rand = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 8);
    return `${safePrefix}-${Date.now().toString(36)}-${rand}`;
  }

  function localIsoDate(tz, dateInput) {
    const d = dateInput ? toDate(dateInput) || new Date() : new Date(Date.now() + serverOffsetMs);
    const zone = tz || currentTimezone || 'Asia/Ho_Chi_Minh';
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(d);
    } catch (_) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    }
  }

  function isValidHexColor(color, fallback = '#0f766e') {
    const s = String(color || '').trim();
    return /^#[0-9a-fA-F]{3,8}$/.test(s) ? s : fallback;
  }

  function emvTag(id, value) {
    const v = String(value ?? '');
    return id + String(v.length).padStart(2, '0') + v;
  }

  function crc16Ccitt(str) {
    let crc = 0xffff;
    const s = String(str ?? '');
    for (let i = 0; i < s.length; i++) {
      crc ^= s.charCodeAt(i) << 8;
      for (let j = 0; j < 8; j++) {
        crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
      }
    }
    return crc.toString(16).toUpperCase().padStart(4, '0');
  }

  function buildVietQrPayload(bin, acct, amount, ref) {
    const b = String(bin || '970436').replace(/\D/g, '') || '970436';
    const a = String(acct || '0123456789').trim() || '0123456789';
    const amt = Math.round(Number(amount) || 0);
    const consumer = emvTag('00', b) + emvTag('01', a);
    const merchant = emvTag('00', 'A000000727') + emvTag('01', consumer) + emvTag('02', 'QRIBFTTA');
    const cleanRef = String(ref || '').replace(/[^\w\s-]/g, '').trim().slice(0, 25);
    const payload =
      emvTag('00', '01') +
      emvTag('01', '12') +
      emvTag('38', merchant) +
      emvTag('53', '704') +
      (amt > 0 ? emvTag('54', String(amt)) : '') +
      emvTag('58', 'VN') +
      (cleanRef ? emvTag('62', emvTag('08', cleanRef)) : '') +
      '6304';
    return payload + crc16Ccitt(payload);
  }

  function withButtonLock(btn, fn, busyText) {
    if (typeof fn !== 'function') return Promise.resolve();
    if (!btn) return Promise.resolve().then(fn);
    if (btn.dataset.hvBusy === '1' || btn.disabled) return Promise.resolve();
    btn.dataset.hvBusy = '1';
    const prevDisabled = btn.disabled;
    const prevText = busyText !== undefined ? btn.textContent : null;
    btn.disabled = true;
    if (busyText !== undefined) btn.textContent = busyText;
    return Promise.resolve()
      .then(fn)
      .finally(() => {
        delete btn.dataset.hvBusy;
        btn.disabled = prevDisabled;
        if (prevText !== null) btn.textContent = prevText;
      });
  }

  /* ---------------- Persistent Offline Outbox & Network Banner ---------------- */
  function readOutbox() {
    try {
      const raw = global.localStorage && global.localStorage.getItem(OUTBOX_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function writeOutbox(items) {
    try {
      if (global.localStorage) {
        if (!items.length) global.localStorage.removeItem(OUTBOX_STORAGE_KEY);
        else global.localStorage.setItem(OUTBOX_STORAGE_KEY, JSON.stringify(items.slice(-30)));
      }
    } catch (_) {}
    renderNetBanner();
  }

  function addOutboxItem(entry) {
    if (!entry || !entry.endpoint) return null;
    const key = entry.idempotencyKey || newIdempotencyKey('ob');
    const items = readOutbox().filter((x) => x && x.idempotencyKey !== key);
    const rec = {
      idempotencyKey: key,
      endpoint: String(entry.endpoint),
      method: String(entry.method || 'POST').toUpperCase(),
      body: entry.body,
      label: String(entry.label || 'Yêu cầu chờ gửi lại'),
      createdAt: entry.createdAt || new Date().toISOString(),
    };
    items.push(rec);
    writeOutbox(items);
    return rec;
  }

  function removeOutboxItem(idempotencyKey) {
    writeOutbox(readOutbox().filter((x) => x && x.idempotencyKey !== idempotencyKey));
  }

  async function flushOutbox() {
    if (outboxFlushing) return { sent: 0, remaining: readOutbox().length };
    const queue = readOutbox();
    if (!queue.length) return { sent: 0, remaining: 0 };
    outboxFlushing = true;
    renderNetBanner();
    let sent = 0;
    try {
      for (const item of queue) {
        try {
          await api(item.endpoint, {
            method: item.method || 'POST',
            body: item.body,
            headers: { 'Idempotency-Key': item.idempotencyKey },
          });
          removeOutboxItem(item.idempotencyKey);
          sent++;
        } catch (err) {
          if (err && (err.status === 0 || err.status === 401 || err.status === 503)) break;
          if (err && err.status >= 400 && err.status < 500) {
            // Deterministic rejection; stop auto-retrying this item
            removeOutboxItem(item.idempotencyKey);
            toast(`Yêu cầu chờ gửi lại thất bại: ${err.message}`, 'error', 5000);
          } else {
            break;
          }
        }
      }
      if (sent > 0) {
        toast(`Đã gửi lại thành công ${sent} yêu cầu chờ.`, 'success');
      }
    } finally {
      outboxFlushing = false;
      renderNetBanner();
    }
    return { sent, remaining: readOutbox().length };
  }

  const outbox = {
    list: readOutbox,
    count: () => readOutbox().length,
    add: addOutboxItem,
    remove: removeOutboxItem,
    flush: flushOutbox,
    clear: () => writeOutbox([]),
  };

  function ensureNetBanner() {
    if (typeof document === 'undefined' || !document.body) return null;
    if (document.body.getAttribute('data-hv-screen') === 'storefront') return null;
    let el = document.getElementById('hv-net-banner');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'hv-net-banner';
    el.className = 'hv-net-banner hv-no-print';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.hidden = true;
    el.innerHTML = `
      <span class="hv-net-banner-dot" aria-hidden="true"></span>
      <span id="hv-net-banner-text" class="hv-net-banner-text">Đang kết nối lại máy chủ…</span>
      <span id="hv-net-outbox-badge" class="hv-net-outbox-badge" hidden>0 chờ gửi lại</span>
      <button type="button" id="hv-net-retry-btn" class="hv-btn hv-btn-xs hv-btn-outline">Thử lại ngay</button>
    `;
    const topbar = document.querySelector('.hv-topbar');
    if (topbar && topbar.parentNode) {
      topbar.parentNode.insertBefore(el, topbar.nextSibling);
    } else {
      document.body.insertBefore(el, document.body.firstChild);
    }
    el.querySelector('#hv-net-retry-btn')?.addEventListener('click', () => {
      if (activeWsHandle && typeof activeWsHandle.reconnect === 'function') {
        activeWsHandle.reconnect();
      }
      if (readOutbox().length > 0) {
        flushOutbox();
      } else {
        get('/api/health').then(() => {
          setNetworkBannerStatus('online');
        }).catch(() => {
          setNetworkBannerStatus('offline');
        });
      }
    });
    return el;
  }

  function renderNetBanner() {
    if (typeof document === 'undefined' || !document.body) return;
    const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const pendingCount = readOutbox().length;
    const effective = isBrowserOffline ? 'offline' : lastNetBannerStatus;
    const show = effective === 'offline' || effective === 'reconnecting' || pendingCount > 0;
    const el = show ? ensureNetBanner() : document.getElementById('hv-net-banner');
    if (!el) return;
    if (!show) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.classList.toggle('is-offline', effective === 'offline');
    el.classList.toggle('is-reconnecting', effective === 'reconnecting');
    el.classList.toggle('is-outbox-only', effective === 'online' && pendingCount > 0);
    const txt = el.querySelector('#hv-net-banner-text');
    const badge = el.querySelector('#hv-net-outbox-badge');
    const retryBtn = el.querySelector('#hv-net-retry-btn');
    if (txt) {
      if (effective === 'offline') {
        txt.textContent = 'Mất kết nối mạng — dữ liệu có thể chưa cập nhật';
      } else if (effective === 'reconnecting') {
        txt.textContent = 'Đang kết nối lại máy chủ…';
      } else {
        txt.textContent = outboxFlushing ? 'Đang gửi lại các yêu cầu đang chờ…' : 'Đã kết nối lại — có yêu cầu chờ gửi lại';
      }
    }
    if (badge) {
      badge.hidden = pendingCount <= 0;
      badge.textContent = `${pendingCount} chờ gửi lại`;
    }
    if (retryBtn) {
      retryBtn.textContent = effective === 'online' && pendingCount > 0 ? 'Gửi lại' : 'Thử lại ngay';
      retryBtn.disabled = outboxFlushing;
    }
  }

  function setNetworkBannerStatus(nextStatus) {
    lastNetBannerStatus = nextStatus || 'online';
    renderNetBanner();
  }

  if (typeof global.addEventListener === 'function') {
    global.addEventListener('offline', () => setNetworkBannerStatus('offline'));
    global.addEventListener('online', () => {
      if (lastNetBannerStatus === 'offline') setNetworkBannerStatus('reconnecting');
      if (readOutbox().length > 0) flushOutbox();
    });
  }

  class HVApiError extends Error {
    constructor(message, { status = 0, code = 'NETWORK_ERROR', details = null, data = null } = {}) {
      super(message);
      this.name = 'HVApiError';
      this.status = status;
      this.code = code;
      this.details = details;
      this.data = data;
    }
  }

  function setTimezone(tz) {
    if (tz && typeof tz === 'string') {
      currentTimezone = tz.trim();
    }
  }

  function syncServerTime(serverTimeIso) {
    if (!serverTimeIso) return;
    const serverMs = Date.parse(serverTimeIso);
    if (Number.isFinite(serverMs)) {
      serverOffsetMs = serverMs - Date.now();
    }
  }

  function buildApiUrl(path, params) {
    let urlStr = String(path || '');
    if (!/^https?:\/\//i.test(urlStr)) {
      if (!urlStr.startsWith('/')) {
        urlStr = '/api/' + urlStr.replace(/^api\//, '');
      }
    }
    if (params && typeof params === 'object') {
      const sp = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== '') {
          sp.append(k, String(v));
        }
      }
      const qs = sp.toString();
      if (qs) {
        urlStr += (urlStr.includes('?') ? '&' : '?') + qs;
      }
    }
    return urlStr;
  }

  async function api(path, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const url = buildApiUrl(path, options.params || options.query);
    const headers = Object.assign({ Accept: 'application/json' }, options.headers || {});

    let body = options.body;
    if (
      body !== undefined &&
      body !== null &&
      typeof body !== 'string' &&
      !(typeof FormData !== 'undefined' && body instanceof FormData) &&
      !(typeof Blob !== 'undefined' && body instanceof Blob)
    ) {
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      body = JSON.stringify(body);
    }

    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 15000;
    const controller =
      !options.signal && typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

    let res;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : body,
        credentials: 'same-origin',
        signal: options.signal || (controller ? controller.signal : undefined),
        cache: 'no-store',
      });
    } catch (netErr) {
      if (timer) clearTimeout(timer);
      const isTimeout = netErr && netErr.name === 'AbortError';
      setNetworkBannerStatus('offline');
      throw new HVApiError(
        isTimeout
          ? 'Yêu cầu quá thời gian phản hồi, vui lòng thử lại'
          : 'Không thể kết nối tới máy chủ Hương Việt',
        { status: 0, code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR' }
      );
    } finally {
      if (timer) clearTimeout(timer);
    }

    if (lastNetBannerStatus === 'offline') {
      setNetworkBannerStatus('online');
    }

    const ct = (res.headers.get('content-type') || '').toLowerCase();
    let data = null;
    if (res.status !== 204) {
      const rawText = await res.text();
      if (rawText) {
        if (ct.includes('application/json') || rawText.trim().startsWith('{')) {
          try {
            data = JSON.parse(rawText);
          } catch (_) {
            data = { raw: rawText };
          }
        } else {
          data = rawText;
        }
      }
    }

    if (data && typeof data === 'object' && data.serverTime) {
      syncServerTime(data.serverTime);
    }
    if (data && typeof data === 'object' && data.settings && data.settings.timezone) {
      setTimezone(data.settings.timezone);
    }

    if (!res.ok || (data && typeof data === 'object' && data.ok === false)) {
      const errObj = data && typeof data === 'object' && data.error;
      const msg =
        (errObj && typeof errObj === 'object' ? errObj.message : errObj) ||
        `Yêu cầu thất bại (HTTP ${res.status})`;
      const errCode =
        (errObj && typeof errObj === 'object' ? errObj.code : null) ||
        (data && typeof data === 'object' && data.code) ||
        `HTTP_${res.status}`;
      const apiErr = new HVApiError(msg, {
        status: res.status,
        code: errCode,
        details: (data && typeof data === 'object' && data.details) || null,
        data,
      });

      if (
        res.status === 401 &&
        !AUTH_EXEMPT_401_RE.test(url) &&
        !options.skipAuthIntercept &&
        typeof handleAuthExpired === 'function'
      ) {
        handleAuthExpired(apiErr);
      }

      throw apiErr;
    }

    return data;
  }

  function get(path, params, options = {}) {
    return api(path, Object.assign({}, options, { method: 'GET', params }));
  }

  function post(path, body, options = {}) {
    return api(path, Object.assign({}, options, { method: 'POST', body }));
  }

  function put(path, body, options = {}) {
    return api(path, Object.assign({}, options, { method: 'PUT', body }));
  }

  function patch(path, body, options = {}) {
    return api(path, Object.assign({}, options, { method: 'PATCH', body }));
  }

  const API_OPT_KEYS = new Set(['params', 'query', 'headers', 'body', 'signal', 'timeoutMs', 'skipAuthIntercept']);
  function del(path, bodyOrOptions = {}, explicitOptions) {
    if (explicitOptions && typeof explicitOptions === 'object') {
      return api(path, Object.assign({}, explicitOptions, { method: 'DELETE', body: bodyOrOptions }));
    }
    if (!bodyOrOptions || typeof bodyOrOptions !== 'object') {
      return api(path, { method: 'DELETE' });
    }
    const keys = Object.keys(bodyOrOptions);
    if (!keys.length) return api(path, { method: 'DELETE' });
    const optsPart = {};
    const bodyPart = {};
    let hasOptKey = false;
    let hasBodyKey = false;
    for (const k of keys) {
      if (API_OPT_KEYS.has(k)) {
        optsPart[k] = bodyOrOptions[k];
        hasOptKey = true;
      } else {
        bodyPart[k] = bodyOrOptions[k];
        hasBodyKey = true;
      }
    }
    if (hasOptKey && !hasBodyKey) {
      return api(path, Object.assign({}, optsPart, { method: 'DELETE' }));
    }
    return api(
      path,
      Object.assign({}, optsPart, {
        method: 'DELETE',
        body: hasBodyKey ? bodyPart : optsPart.body,
      })
    );
  }

  /* ---------------- WebSocket Auto-Reconnecting Client ---------------- */
  const WS_STATUS_TEXT = {
    connecting: 'Đang kết nối…',
    online: 'Trực tuyến',
    reconnecting: 'Đang kết nối lại…',
    offline: 'Mất kết nối',
  };

  function updateWsDomBadge(status, selector) {
    if (typeof document === 'undefined') return;
    const els = document.querySelectorAll(selector || '[data-hv-ws-status], #ws-status');
    for (const el of els) {
      el.classList.remove('is-connecting', 'is-online', 'is-reconnecting', 'is-offline');
      el.classList.add(`is-${status}`);
      el.textContent = WS_STATUS_TEXT[status] || status;
    }
  }

  function connectWS(options = {}) {
    const proto = global.location && global.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = (global.location && global.location.host) || 'localhost:8080';
    const screenParam = String(options.screen || getCurrentScreen() || '').trim().toLowerCase();
    let url = options.url || `${proto}//${host}/ws`;
    if (!options.url && screenParam && DEFERRED_OPS_SCREENS.has(screenParam)) {
      url += `?screen=${encodeURIComponent(screenParam)}`;
    }

    const listeners = new Map();
    let ws = null;
    let attempt = 0;
    let reconnectTimer = null;
    let manuallyClosed = false;
    let hasConnectedOnce = false;
    let status = 'connecting';

    function setStatus(nextStatus) {
      status = nextStatus;
      if (options.autoBadge !== false) {
        updateWsDomBadge(nextStatus, options.statusSelector);
      }
      if (nextStatus === 'online') {
        setNetworkBannerStatus('online');
      } else if (nextStatus === 'reconnecting') {
        setNetworkBannerStatus('reconnecting');
      } else if (nextStatus === 'offline' && !manuallyClosed) {
        setNetworkBannerStatus('offline');
      }
      if (typeof options.onStatusChange === 'function') {
        try {
          options.onStatusChange(nextStatus, { attempt, hasConnectedOnce });
        } catch (err) {
          console.warn('[HV WS] onStatusChange error:', err);
        }
      }
    }

    function emit(type, envelope) {
      const set = listeners.get(type);
      if (set) {
        for (const fn of set) {
          try {
            fn(envelope.payload, envelope);
          } catch (err) {
            console.warn('[HV WS] listener error:', type, err);
          }
        }
      }
      const wildcard = listeners.get('*');
      if (wildcard) {
        for (const fn of wildcard) {
          try {
            fn(envelope);
          } catch (err) {
            console.warn('[HV WS] wildcard listener error:', type, err);
          }
        }
      }
    }

    function scheduleReconnect() {
      if (manuallyClosed || reconnectTimer) return;
      const baseDelay = BACKOFF_STEPS[Math.min(attempt, BACKOFF_STEPS.length - 1)];
      const delay = withJitter(baseDelay);
      attempt++;
      setStatus(hasConnectedOnce ? 'reconnecting' : 'connecting');
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        openSocket();
      }, delay);
    }

    function openSocket() {
      if (manuallyClosed) return;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        return;
      }

      setStatus(hasConnectedOnce ? 'reconnecting' : 'connecting');

      try {
        ws = new WebSocket(url);
      } catch (_) {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        const isReconnect = hasConnectedOnce;
        hasConnectedOnce = true;
        attempt = 0;
        setStatus('online');

        if (typeof options.onConnect === 'function') {
          try {
            options.onConnect({ isReconnect });
          } catch (err) {
            console.warn('[HV WS] onConnect error:', err);
          }
        }
        if (isReconnect && typeof options.onReconnect === 'function') {
          try {
            options.onReconnect();
          } catch (err) {
            console.warn('[HV WS] onReconnect error:', err);
          }
        }
        if (readOutbox().length > 0) {
          flushOutbox();
        }
      };

      ws.onmessage = (ev) => {
        if (!ev || typeof ev.data !== 'string') return;
        let envelope;
        try {
          envelope = JSON.parse(ev.data);
        } catch (_) {
          return;
        }
        if (!envelope || typeof envelope.type !== 'string') return;

        const cb = options.onEvent || options.onMessage;
        if (typeof cb === 'function') {
          try {
            cb(envelope);
          } catch (err) {
            console.warn('[HV WS] onEvent error:', envelope.type, err);
          }
        }
        if (options.handlers && typeof options.handlers === 'object') {
          const h = options.handlers[envelope.type];
          if (typeof h === 'function') {
            try {
              h(envelope.payload, envelope);
            } catch (err) {
              console.warn('[HV WS] handler error:', envelope.type, err);
            }
          }
          if (typeof options.handlers['*'] === 'function') {
            try {
              options.handlers['*'](envelope);
            } catch (err) {
              console.warn('[HV WS] wildcard handler error:', envelope.type, err);
            }
          }
        }
        emit(envelope.type, envelope);
        if (envelope.type === 'permissions:updated' && typeof handleLivePermissionsUpdated === 'function') {
          handleLivePermissionsUpdated();
        }
        if (envelope.type === 'session:revoked' && typeof handleSessionRevoked === 'function') {
          handleSessionRevoked(envelope.payload || {});
        }
        if (envelope.type === 'settings:language_updated' && typeof handleLanguageConfigUpdated === 'function') {
          handleLanguageConfigUpdated(envelope.payload || {});
        }
        if (envelope.type === 'i18n:updated' && typeof handleI18nCatalogUpdated === 'function') {
          handleI18nCatalogUpdated(envelope.payload || {});
        }
      };

      ws.onerror = () => {
        // Handled cleanly in onclose without polluting console.error
      };

      ws.onclose = (ev) => {
        ws = null;
        if (manuallyClosed) {
          setStatus('offline');
          return;
        }
        if (ev && ev.code === 4401 && currentStaff) {
          handleSessionRevoked({ reason: 'ws_4401' });
        }
        scheduleReconnect();
      };
    }

    function onWake() {
      if (manuallyClosed) return;
      if (!ws || ws.readyState === WebSocket.CLOSED) {
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        attempt = 0;
        openSocket();
      }
    }

    function onVisChange() {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        onWake();
      }
    }

    if (typeof global.addEventListener === 'function') {
      global.addEventListener('online', onWake);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisChange);
    }

    openSocket();

    const handle = {
      on(eventType, fn) {
        if (!listeners.has(eventType)) listeners.set(eventType, new Set());
        listeners.get(eventType).add(fn);
        return () => this.off(eventType, fn);
      },
      off(eventType, fn) {
        const set = listeners.get(eventType);
        if (set) set.delete(fn);
      },
      send(type, payload = {}) {
        if (!ws || ws.readyState !== WebSocket.OPEN) return false;
        try {
          ws.send(JSON.stringify({ type, payload, ts: Date.now() }));
          return true;
        } catch (_) {
          return false;
        }
      },
      reconnect() {
        manuallyClosed = false;
        if (ws) {
          try {
            ws.close();
          } catch (_) {}
          ws = null;
        }
        onWake();
      },
      close() {
        manuallyClosed = true;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        if (typeof global.removeEventListener === 'function') {
          global.removeEventListener('online', onWake);
        }
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', onVisChange);
        }
        if (ws) {
          try {
            ws.close(1000, 'Client closed');
          } catch (_) {}
          ws = null;
        }
        setStatus('offline');
      },
      isConnected() {
        return Boolean(ws && ws.readyState === WebSocket.OPEN);
      },
      getStatus() {
        return status;
      },
    };
    activeWsHandle = handle;
    if (typeof global.__HV_REGISTER_DISPOSE__ === 'function') {
      try {
        global.__HV_REGISTER_DISPOSE__(() => {
          if (activeWsHandle === handle) activeWsHandle = null;
          handle.close();
        });
      } catch (_) {}
    }
    return handle;
  }

  /* ---------------- Formatting, Vietnamese Fold, Escaping & Images ---------------- */
  function vndNumber(amount) {
    const num = Number(amount);
    const safe = Number.isFinite(num) ? Math.round(num) : 0;
    return safe.toLocaleString('vi-VN');
  }

  function vnd(amount) {
    return vndNumber(amount) + 'đ';
  }

  function parseVnd(str) {
    if (typeof str === 'number') return Number.isFinite(str) ? Math.round(str) : 0;
    const digits = String(str ?? '').replace(/[^\d-]/g, '');
    const n = parseInt(digits, 10);
    return Number.isFinite(n) ? n : 0;
  }

  function fold(str) {
    return String(str ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'd')
      .toLowerCase()
      .trim();
  }

  function isSafeImageUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const s = url.trim();
    if (!s) return false;
    if (s.includes('..') || s.includes('\\')) return false;
    if (/^data:image\/(webp|png|jpeg|jpg);base64,[a-z0-9+/=\s]+$/i.test(s)) return true;
    if (/^\/images\/[^\s<>"']+$/i.test(s)) return true;
    if (/^https?:\/\/[^\s<>"']+$/i.test(s)) return true;
    return false;
  }

  function imgSrc(key) {
    if (!key) return '/images/pho_bo.webp';
    const s = String(key).trim();
    if (global.IMG && global.IMG[s]) return global.IMG[s];
    if (/^(https?:|data:|\/)/i.test(s)) {
      return isSafeImageUrl(s) ? s : '/images/pho_bo.webp';
    }
    if (s.includes('..') || s.includes('\\')) return '/images/pho_bo.webp';
    if (s.startsWith('images/')) return '/' + s;
    if (/\.(webp|png|jpe?g|gif)$/i.test(s)) return '/images/' + s;
    return `/images/${s.replace(/[^A-Za-z0-9_/-]/g, '') || 'pho_bo'}.webp`;
  }

  function dishImageSrc(dish) {
    if (!dish) return imgSrc('');
    if (typeof dish === 'string') {
      return isSafeImageUrl(dish) ? dish.trim() : imgSrc(dish);
    }
    const rawUrl = dish.image_url || dish.imageUrl || '';
    if (isSafeImageUrl(rawUrl)) return String(rawUrl).trim();
    return imgSrc(dish.image_key || dish.key || '');
  }

  const HTML_ESCAPE_MAP = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };

  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
  }

  /* ---------------- Time, Duration, SLA & Live Ticker ---------------- */
  function toDate(input) {
    if (!input && input !== 0) return null;
    const d = input instanceof Date ? input : new Date(input);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function formatTime(input) {
    const d = toDate(input);
    if (!d) return '—';
    try {
      return new Intl.DateTimeFormat('vi-VN', {
        timeZone: currentTimezone,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(d);
    } catch (_) {
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      return `${hh}:${mm}`;
    }
  }

  function formatDateTime(input) {
    const d = toDate(input);
    if (!d) return '—';
    try {
      const parts = new Intl.DateTimeFormat('vi-VN', {
        timeZone: currentTimezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(d);
      const map = {};
      for (const p of parts) map[p.type] = p.value;
      return `${map.hour}:${map.minute} · ${map.day}/${map.month}/${map.year}`;
    } catch (_) {
      return `${formatTime(d)} · ${d.toLocaleDateString('vi-VN')}`;
    }
  }

  function elapsedSeconds(isoOrMs, nowMs) {
    const d = toDate(isoOrMs);
    if (!d) return 0;
    const effectiveNow =
      nowMs !== undefined ? Number(nowMs) : Date.now() + serverOffsetMs;
    return Math.max(0, Math.floor((effectiveNow - d.getTime()) / 1000));
  }

  function formatDuration(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const mm = String(mins).padStart(2, '0');
    const ss = String(secs).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function slaLevel(seconds, warnOrOpts, lateArg) {
    const s = Math.max(0, Number(seconds) || 0);
    let warn = 300;
    let late = 600;
    if (typeof warnOrOpts === 'number') {
      warn = warnOrOpts;
      if (typeof lateArg === 'number') late = lateArg;
    } else if (warnOrOpts && typeof warnOrOpts === 'object') {
      if (Number.isFinite(warnOrOpts.warn)) warn = warnOrOpts.warn;
      if (Number.isFinite(warnOrOpts.late)) late = warnOrOpts.late;
    }
    if (s >= late) return 'late';
    if (s >= warn) return 'warn';
    return 'ok';
  }

  function startTicker(callback, intervalMs = 1000) {
    if (typeof callback !== 'function') return () => {};
    const step = () => {
      try {
        callback(Date.now() + serverOffsetMs);
      } catch (_) {}
    };
    const id = setInterval(step, Math.max(200, Number(intervalMs) || 1000));
    const stop = () => clearInterval(id);
    if (typeof global.__HV_REGISTER_DISPOSE__ === 'function') {
      try {
        global.__HV_REGISTER_DISPOSE__(stop);
      } catch (_) {}
    }
    return stop;
  }

  /* ---------------- Web Audio Synthesized Chime ---------------- */
  let audioCtx = null;
  let soundEnabled = true;
  try {
    const saved = localStorage.getItem(SOUND_STORAGE_KEY);
    if (saved === '0' || saved === 'false') soundEnabled = false;
  } catch (_) {}

  function isSoundEnabled() {
    return soundEnabled;
  }

  function setSoundEnabled(enabled) {
    soundEnabled = Boolean(enabled);
    try {
      localStorage.setItem(SOUND_STORAGE_KEY, soundEnabled ? '1' : '0');
    } catch (_) {}
    if (soundEnabled) unlockAudio();
    return soundEnabled;
  }

  async function unlockAudio() {
    const Ctx = global.AudioContext || global.webkitAudioContext;
    if (!Ctx) return false;
    try {
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }
      const running = audioCtx.state === 'running';
      if (running && typeof hideAudioUnlockBanner === 'function') hideAudioUnlockBanner();
      return running;
    } catch (_) {
      return false;
    }
  }

  if (typeof global.addEventListener === 'function') {
    const autoUnlock = () => {
      unlockAudio();
      global.removeEventListener('pointerdown', autoUnlock, true);
      global.removeEventListener('keydown', autoUnlock, true);
    };
    global.addEventListener('pointerdown', autoUnlock, { capture: true, passive: true });
    global.addEventListener('keydown', autoUnlock, { capture: true, passive: true });
  }

  const NOTIF_STORAGE_KEY = 'hv-ops-notif';
  const TTS_STORAGE_KEY = 'hv-ops-tts';

  let desktopNotifEnabled = false;
  let ttsEnabled = false;
  try {
    desktopNotifEnabled = localStorage.getItem(NOTIF_STORAGE_KEY) === '1';
    ttsEnabled = localStorage.getItem(TTS_STORAGE_KEY) === '1';
  } catch (_) {}

  const CHIME_SEQUENCES = {
    order: [
      { freq: 523.25, start: 0, dur: 0.14, type: 'triangle', gain: 0.18 },
      { freq: 783.99, start: 0.13, dur: 0.28, type: 'sine', gain: 0.20 },
    ],
    alert: [
      { freq: 659.25, start: 0, dur: 0.11, type: 'triangle', gain: 0.20 },
      { freq: 880.0, start: 0.12, dur: 0.13, type: 'triangle', gain: 0.22 },
      { freq: 659.25, start: 0.26, dur: 0.22, type: 'sine', gain: 0.18 },
    ],
    ready: [
      { freq: 783.99, start: 0, dur: 0.12, type: 'sine', gain: 0.14 },
      { freq: 1046.5, start: 0.11, dur: 0.24, type: 'sine', gain: 0.16 },
    ],
    // Crisp double cash-register "ting-ting"
    payment: [
      { freq: 1046.5, start: 0, dur: 0.10, type: 'sine', gain: 0.20 },
      { freq: 1567.98, start: 0.08, dur: 0.22, type: 'sine', gain: 0.18 },
      { freq: 1318.51, start: 0.22, dur: 0.12, type: 'sine', gain: 0.18 },
      { freq: 2093.0, start: 0.28, dur: 0.30, type: 'sine', gain: 0.16 },
    ],
    // Distinct 3-note QR approval attention motif
    approval: [
      { freq: 587.33, start: 0, dur: 0.11, type: 'triangle', gain: 0.20 },
      { freq: 783.99, start: 0.13, dur: 0.11, type: 'triangle', gain: 0.22 },
      { freq: 1174.66, start: 0.26, dur: 0.28, type: 'sine', gain: 0.22 },
    ],
    warn: [
      { freq: 330.0, start: 0, dur: 0.12, type: 'triangle', gain: 0.16 },
      { freq: 246.94, start: 0.13, dur: 0.20, type: 'triangle', gain: 0.16 },
    ],
    // Low double security/lockout pulse
    security: [
      { freq: 220.0, start: 0, dur: 0.16, type: 'sawtooth', gain: 0.10 },
      { freq: 196.0, start: 0.22, dur: 0.24, type: 'sawtooth', gain: 0.11 },
    ],
  };

  function isAudioUnlocked() {
    return Boolean(audioCtx && audioCtx.state === 'running');
  }

  function hideAudioUnlockBanner() {
    if (typeof document === 'undefined') return;
    const el = document.getElementById('hv-audio-unlock-banner');
    if (el) el.remove();
  }

  function showAudioUnlockBannerIfNeeded() {
    if (typeof document === 'undefined' || !document.body) return;
    if (!soundEnabled || isAudioUnlocked()) {
      hideAudioUnlockBanner();
      return;
    }
    const screen = document.body.getAttribute('data-hv-screen');
    if (!screen || screen === 'storefront' || screen === 'landing') return;
    if (document.getElementById('hv-audio-unlock-banner')) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'hv-audio-unlock-banner';
    btn.className = 'hv-audio-unlock-banner hv-no-print';
    btn.innerHTML =
      '<span class="hv-audio-dot" aria-hidden="true"></span>' +
      '<span>Chạm để bật chuông báo</span>' +
      '<span class="hv-audio-unlock-close" data-unlock-dismiss="1" aria-label="Ẩn">✕</span>';
    btn.addEventListener('click', async (e) => {
      if (e.target && e.target.closest && e.target.closest('[data-unlock-dismiss]')) {
        e.stopPropagation();
        hideAudioUnlockBanner();
        return;
      }
      const ok = await unlockAudio();
      if (ok) {
        hideAudioUnlockBanner();
        playChime('ready');
        toast('Đã bật chuông báo âm thanh', 'success', 2000);
      }
    });
    document.body.appendChild(btn);
  }

  let titleFlashTimer = null;
  let baseDocTitle = '';
  let hiddenUnreadCount = 0;

  function stopTitleFlash() {
    if (titleFlashTimer) {
      clearInterval(titleFlashTimer);
      titleFlashTimer = null;
    }
    hiddenUnreadCount = 0;
    if (baseDocTitle && typeof document !== 'undefined') {
      document.title = baseDocTitle;
    }
  }

  function startTitleFlash(label) {
    if (typeof document === 'undefined' || !document.hidden) return;
    if (!baseDocTitle) baseDocTitle = document.title || 'Hương Việt';
    hiddenUnreadCount += 1;
    const altTitle = `(${hiddenUnreadCount}) ${label || 'Đơn mới'} — Hương Việt`;
    let flip = true;
    document.title = altTitle;
    if (titleFlashTimer) clearInterval(titleFlashTimer);
    titleFlashTimer = setInterval(() => {
      if (!document.hidden) {
        stopTitleFlash();
        return;
      }
      document.title = flip ? baseDocTitle : altTitle;
      flip = !flip;
    }, 1100);
  }

  if (typeof document !== 'undefined') {
    const onVisResetTitle = () => {
      if (!document.hidden) stopTitleFlash();
    };
    document.addEventListener('visibilitychange', onVisResetTitle);
    if (typeof global.__HV_REGISTER_DISPOSE__ === 'function') {
      global.__HV_REGISTER_DISPOSE__(() => {
        stopTitleFlash();
        document.removeEventListener('visibilitychange', onVisResetTitle);
      });
    }
  }

  async function ensurePermission() {
    if (typeof Notification === 'undefined') return 'unsupported';
    if (Notification.permission === 'granted') return 'granted';
    if (Notification.permission === 'denied') return 'denied';
    try {
      return await Notification.requestPermission();
    } catch (_) {
      return Notification.permission || 'default';
    }
  }

  function isDesktopNotifEnabled() {
    return desktopNotifEnabled;
  }

  async function setDesktopNotifEnabled(enabled) {
    if (enabled) {
      const perm = await ensurePermission();
      if (perm !== 'granted') {
        desktopNotifEnabled = false;
        try { localStorage.setItem(NOTIF_STORAGE_KEY, '0'); } catch (_) {}
        return false;
      }
      desktopNotifEnabled = true;
    } else {
      desktopNotifEnabled = false;
    }
    try { localStorage.setItem(NOTIF_STORAGE_KEY, desktopNotifEnabled ? '1' : '0'); } catch (_) {}
    return desktopNotifEnabled;
  }

  function isTtsEnabled() {
    return ttsEnabled;
  }

  function setTtsEnabled(enabled) {
    ttsEnabled = Boolean(enabled);
    try { localStorage.setItem(TTS_STORAGE_KEY, ttsEnabled ? '1' : '0'); } catch (_) {}
    return ttsEnabled;
  }

  function speakVietnamese(text) {
    if (!ttsEnabled || !text) return false;
    if (typeof global.speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') {
      return false;
    }
    try {
      global.speechSynthesis.cancel();
      const ut = new SpeechSynthesisUtterance(String(text));
      ut.lang = 'vi-VN';
      ut.rate = 1.04;
      ut.volume = 0.9;
      global.speechSynthesis.speak(ut);
      return true;
    } catch (_) {
      return false;
    }
  }

  function playChime(kind = 'order') {
    if (!soundEnabled) return false;
    const Ctx = global.AudioContext || global.webkitAudioContext;
    if (!Ctx) return false;
    try {
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().then(() => {
          if (audioCtx && audioCtx.state === 'running') hideAudioUnlockBanner();
        }).catch(() => {});
        if (audioCtx.state !== 'running') {
          showAudioUnlockBannerIfNeeded();
          return false;
        }
      }
      hideAudioUnlockBanner();
      const notes = CHIME_SEQUENCES[kind] || CHIME_SEQUENCES.order;
      const now = audioCtx.currentTime;
      for (const n of notes) {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = n.type;
        osc.frequency.setValueAtTime(n.freq, now + n.start);
        gain.gain.setValueAtTime(0.0001, now + n.start);
        gain.gain.exponentialRampToValueAtTime(n.gain, now + n.start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + n.start);
        osc.stop(now + n.start + n.dur + 0.02);
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function notify(opts = {}) {
    const kind = opts.kind || 'order';
    const title = opts.title ? String(opts.title) : '';
    const body = opts.body ? String(opts.body) : '';
    playChime(kind);

    const canVibrate =
      typeof navigator !== 'undefined' &&
      typeof navigator.vibrate === 'function' &&
      (!navigator.userActivation || navigator.userActivation.hasBeenActive);
    if (opts.vibrate !== false && canVibrate) {
      try {
        navigator.vibrate(kind === 'approval' || kind === 'payment' ? [120, 60, 120, 60, 120] : [120, 60, 120]);
      } catch (_) {}
    }

    if (ttsEnabled && opts.speak !== false && (opts.speakText || body || title)) {
      speakVietnamese(opts.speakText || body || title);
    }

    if (typeof document !== 'undefined' && document.hidden) {
      startTitleFlash(title || 'Thông báo mới');
      if (desktopNotifEnabled && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
          new Notification(title || 'Hương Việt', {
            body: body || title || 'Có cập nhật mới trên hệ thống',
            tag: `hv-${kind}`,
            renotify: true,
          });
        } catch (_) {}
      }
    }

    if (opts.toast !== false && title && body) {
      toast(`${title}: ${body}`, opts.toastType || (kind === 'security' || kind === 'warn' ? 'warn' : 'info'));
    }
  }

  async function testSound(kind = 'payment') {
    if (!soundEnabled) {
      setSoundEnabled(true);
    }
    const unlocked = await unlockAudio();
    if (unlocked) hideAudioUnlockBanner();
    const played = playChime(kind);
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.vibrate === 'function' &&
      (!navigator.userActivation || navigator.userActivation.hasBeenActive)
    ) {
      try { navigator.vibrate([80, 40, 80]); } catch (_) {}
    }
    if (ttsEnabled) {
      speakVietnamese('Chuông báo Hương Việt đang hoạt động tốt.');
    }
    toast(
      played ? 'Đã phát âm báo thử nghiệm!' : 'Vui lòng chạm màn hình để bật âm thanh trình duyệt.',
      played ? 'success' : 'warn',
      2500
    );
    return played;
  }

  function mountAudioControls(anchorEl, opts = {}) {
    if (!anchorEl || typeof document === 'undefined') return null;
    if (anchorEl.parentElement && anchorEl.parentElement.querySelector('.hv-notif-wrap')) {
      return anchorEl.parentElement.querySelector('.hv-notif-wrap');
    }
    const wrap = document.createElement('div');
    wrap.className = 'hv-notif-wrap';
    wrap.innerHTML = `
      <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-hv-test-sound="1" title="Thử âm báo" aria-label="Thử âm báo">
        ${morphIcon('bell', { size: 13 })}
        <span class="hv-btn-kbd">Thử</span>
      </button>
      <button type="button" class="hv-icon-btn" data-hv-notif-gear="1" title="Cài đặt thông báo" aria-haspopup="true" aria-expanded="false" aria-label="Cài đặt thông báo đa kênh" style="width:32px;height:32px;">
        ${morphIcon('more', { size: 14 })}
      </button>
      <div class="hv-notif-menu" data-hv-notif-menu="1" hidden>
        <div class="hv-notif-head"><span>Thông báo đa kênh</span></div>
        <label class="hv-notif-row">
          <span>Thông báo trình duyệt</span>
          <input type="checkbox" data-hv-toggle-desktop="1" ${desktopNotifEnabled ? 'checked' : ''}>
        </label>
        <label class="hv-notif-row">
          <span>Giọng đọc tiếng Việt</span>
          <input type="checkbox" data-hv-toggle-tts="1" ${ttsEnabled ? 'checked' : ''}>
        </label>
        <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-hv-test-sound="1">
          ${morphIcon('bell', { size: 13 })}
          Phát thử chuông (${escapeHtml(opts.sampleKind || 'payment')})
        </button>
      </div>
    `;
    anchorEl.insertAdjacentElement('afterend', wrap);

    const gearBtn = wrap.querySelector('[data-hv-notif-gear]');
    const menu = wrap.querySelector('[data-hv-notif-menu]');
    const desktopChk = wrap.querySelector('[data-hv-toggle-desktop]');
    const ttsChk = wrap.querySelector('[data-hv-toggle-tts]');

    wrap.querySelectorAll('[data-hv-test-sound]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        testSound(opts.sampleKind || 'payment');
      });
    });

    gearBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = menu.hidden;
      menu.hidden = !willOpen;
      gearBtn.setAttribute('aria-expanded', String(willOpen));
    });

    desktopChk?.addEventListener('change', async () => {
      const ok = await setDesktopNotifEnabled(desktopChk.checked);
      desktopChk.checked = ok;
      if (desktopChk.checked) {
        toast('Đã bật thông báo trình duyệt khi ẩn tab.', 'success', 2500);
      } else if (!ok && typeof Notification !== 'undefined' && Notification.permission === 'denied') {
        toast('Trình duyệt đang chặn thông báo — hãy bật lại trong cài đặt trang.', 'warn', 3500);
      }
    });

    ttsChk?.addEventListener('change', () => {
      setTtsEnabled(ttsChk.checked);
      if (ttsChk.checked) {
        speakVietnamese('Đã bật giọng đọc tiếng Việt.');
        toast('Đã bật giọng đọc tiếng Việt.', 'success', 2200);
      }
    });

    const onOutside = (e) => {
      if (!menu.hidden && !wrap.contains(e.target)) {
        menu.hidden = true;
        gearBtn.setAttribute('aria-expanded', 'false');
      }
    };
    document.addEventListener('click', onOutside);
    if (typeof global.__HV_REGISTER_DISPOSE__ === 'function') {
      global.__HV_REGISTER_DISPOSE__(() => document.removeEventListener('click', onOutside));
    }

    setTimeout(showAudioUnlockBannerIfNeeded, 800);
    return wrap;
  }

  const notifications = {
    isAudioUnlocked,
    ensurePermission,
    isDesktopNotifEnabled,
    setDesktopNotifEnabled,
    isTtsEnabled,
    setTtsEnabled,
    notify,
    testSound,
    mountAudioControls,
    showAudioUnlockBannerIfNeeded,
  };

  /* ---------------- Accessible Top-Layer Toast Notifications ---------------- */
  let toastStackEl = null;
  let srLiveEl = null;

  function ensureToastDom() {
    if (typeof document === 'undefined' || !document.body) return null;
    if (!srLiveEl) {
      srLiveEl = document.getElementById('hv-sr-live');
      if (!srLiveEl) {
        srLiveEl = document.createElement('div');
        srLiveEl.id = 'hv-sr-live';
        srLiveEl.className = 'hv-sr-only';
        srLiveEl.setAttribute('aria-live', 'polite');
        srLiveEl.setAttribute('aria-atomic', 'true');
        document.body.appendChild(srLiveEl);
      }
    }
    if (!toastStackEl) {
      toastStackEl = document.getElementById('hv-toast-stack');
      if (!toastStackEl) {
        toastStackEl = document.createElement('div');
        toastStackEl.id = 'hv-toast-stack';
        toastStackEl.className = 'hv-toast-stack';
        toastStackEl.setAttribute('role', 'region');
        toastStackEl.setAttribute('aria-label', 'Thông báo hệ thống');
        if (typeof HTMLElement !== 'undefined' && 'popover' in HTMLElement.prototype) {
          toastStackEl.setAttribute('popover', 'manual');
        }
        document.body.appendChild(toastStackEl);
      }
    }
    return toastStackEl;
  }

  function promoteToastStack(stack) {
    if (!stack || typeof stack.showPopover !== 'function') return;
    try {
      // Re-promote so toasts stay visible above newly opened <dialog> modals
      if (stack.matches(':popover-open')) stack.hidePopover();
      stack.showPopover();
    } catch (_) {}
  }

  function toast(message, typeOrOpts = 'info', durationMs) {
    const stack = ensureToastDom();
    if (!stack) return null;

    const priorFocus =
      typeof document !== 'undefined' ? document.activeElement : null;

    let type = 'info';
    let duration = durationMs;
    let action = null;
    if (typeof typeOrOpts === 'string') {
      type = typeOrOpts;
    } else if (typeOrOpts && typeof typeOrOpts === 'object') {
      type = typeOrOpts.type || 'info';
      if (duration === undefined) duration = typeOrOpts.duration;
      if (typeOrOpts.action && typeof typeOrOpts.action.onClick === 'function') {
        action = typeOrOpts.action;
      }
    }
    if (type === 'warning') type = 'warn';
    if (type === 'danger') type = 'error';

    const ttl =
      Number(duration) > 0
        ? Number(duration)
        : action
        ? 7000
        : type === 'error' || type === 'warn'
        ? 4500
        : 3200;

    const item = document.createElement('div');
    item.className = `hv-toast is-${type}`;

    const msgSpan = document.createElement('div');
    msgSpan.className = 'hv-toast-msg';
    msgSpan.textContent = String(message ?? '');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'hv-toast-close';
    closeBtn.setAttribute('aria-label', 'Đóng thông báo');
    closeBtn.textContent = '✕';

    item.appendChild(msgSpan);
    if (action) {
      const actBtn = document.createElement('button');
      actBtn.type = 'button';
      actBtn.className = 'hv-toast-action';
      actBtn.textContent = String(action.label || 'Hoàn tác');
      actBtn.addEventListener('click', () => {
        try {
          action.onClick();
        } catch (_) {}
        item.remove();
      });
      item.appendChild(actBtn);
    }
    item.appendChild(closeBtn);

    while (stack.children.length >= 5) {
      stack.firstElementChild.remove();
    }
    stack.appendChild(item);
    promoteToastStack(stack);

    // Announce visible message text to assistive technologies
    const text = String(message ?? '');
    if (typeof document.ariaNotify === 'function') {
      try {
        document.ariaNotify(text);
      } catch (_) {}
    } else if (srLiveEl) {
      srLiveEl.textContent = '';
      setTimeout(() => {
        if (srLiveEl) srLiveEl.textContent = text;
      }, 20);
    }

    let timer = null;
    let hovered = false;
    let focused = false;

    const dismiss = () => {
      if (timer) clearTimeout(timer);
      const hadFocus = item.contains(document.activeElement);
      const nextToastBtn =
        (item.nextElementSibling && item.nextElementSibling.querySelector('.hv-toast-close')) ||
        (item.previousElementSibling && item.previousElementSibling.querySelector('.hv-toast-close'));
      item.remove();
      if (hadFocus) {
        if (nextToastBtn) {
          nextToastBtn.focus();
        } else if (priorFocus && priorFocus.isConnected && typeof priorFocus.focus === 'function') {
          priorFocus.focus();
        }
      }
      if (stack.children.length === 0 && typeof stack.hidePopover === 'function') {
        try {
          if (stack.matches(':popover-open')) stack.hidePopover();
        } catch (_) {}
      }
    };

    const armTimer = () => {
      if (timer) clearTimeout(timer);
      if (!hovered && !focused) {
        timer = setTimeout(dismiss, ttl);
      }
    };

    closeBtn.addEventListener('click', dismiss);
    item.addEventListener('pointerenter', () => {
      hovered = true;
      if (timer) clearTimeout(timer);
    });
    item.addEventListener('pointerleave', () => {
      hovered = false;
      armTimer();
    });
    item.addEventListener('focusin', () => {
      focused = true;
      if (timer) clearTimeout(timer);
    });
    item.addEventListener('focusout', (e) => {
      if (!item.contains(e.relatedTarget)) {
        focused = false;
        armTimer();
      }
    });

    armTimer();
    return { dismiss, element: item };
  }

  /* ---------------- Light-Dismiss Progressive Enhancement for <dialog closedby="any"> ---------------- */
  if (
    typeof document !== 'undefined' &&
    typeof HTMLDialogElement !== 'undefined' &&
    !('closedBy' in HTMLDialogElement.prototype)
  ) {
    let downDialog = null;
    const isOutside = (e, dlg) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    document.addEventListener('pointerdown', (e) => {
      const dlg = e.target && e.target.tagName === 'DIALOG' ? e.target : null;
      downDialog =
        dlg && dlg.open && dlg.getAttribute('closedby') === 'any' && isOutside(e, dlg)
          ? dlg
          : null;
    });
    document.addEventListener('pointerup', (e) => {
      if (downDialog && downDialog.open && isOutside(e, downDialog)) {
        downDialog.close();
      }
      downDialog = null;
    });
  }

  const STATUS_LABELS = Object.freeze({
    pending: 'Chờ bếp',
    cooking: 'Đang chế biến',
    ready_for_hall: 'Chờ mang ra',
    served: 'Đã phục vụ',
    cancelled: 'Đã huỷ',
  });

  const TABLE_STATUS_LABELS = Object.freeze({
    empty: 'Trống',
    occupied: 'Có khách',
    payment_requested: 'Chờ thanh toán',
    reserved: 'Đã đặt trước',
  });

  function extractModifiers(item) {
    if (!item) return [];
    if (Array.isArray(item.modifiers)) return item.modifiers;
    if (typeof item.modifiers_json === 'string' && item.modifiers_json.trim().startsWith('[')) {
      try {
        const parsed = JSON.parse(item.modifiers_json);
        if (Array.isArray(parsed)) return parsed;
      } catch (_) {}
    }
    return [];
  }

  /* ---------------- Inline SVG Morphicons (Zero External CDNs) ---------------- */
  const MORPH_PATHS = Object.freeze({
    chef: '<path d="M6 13.8A4 4 0 0 1 7.4 6a5 5 0 0 1 9.2 0A4 4 0 0 1 18 13.8V19H6z"/><path d="M6 16h12"/>',
    bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
    'bell-off': '<path d="M13.73 21a2 2 0 0 1-3.46 0"/><path d="M18.63 13A17.89 17.89 0 0 1 18 8"/><path d="M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14"/><path d="M18 8a6 6 0 0 0-9.33-5"/><line x1="2" y1="2" x2="22" y2="22"/>',
    check: '<polyline points="20 6 9 17 4 12"/>',
    flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/>',
    ban: '<circle cx="12" cy="12" r="9"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/>',
    plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
    sparkle: '<path d="M12 3l1.9 5.3L19 10l-5.1 1.7L12 17l-1.9-5.3L5 10l5.1-1.7z"/><path d="M19 3v3M20.5 4.5h-3"/>',
    receipt: '<path d="M4 2v20l2-1.2L8 22l2-1.2L12 22l2-1.2L16 22l2-1.2L20 22V2l-2 1.2L16 2l-2 1.2L12 2l-2 1.2L8 2l-2 1.2z"/><line x1="8" y1="8" x2="16" y2="8"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="16" x2="13" y2="16"/>',
    qr: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14v1M14 20h1M17 17h4v4h-4z"/>',
    chart: '<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/><line x1="3" y1="20" x2="21" y2="20"/>',
    table: '<rect x="3" y="5" width="18" height="14" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="10" y1="10" x2="10" y2="19"/>',
    dish: '<path d="M3 17h18"/><path d="M5 17a7 7 0 0 1 14 0"/><circle cx="12" cy="8" r="1.4"/><line x1="2" y1="20" x2="22" y2="20"/>',
    refresh: '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>',
    printer: '<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8" rx="1"/>',
    calendar: '<rect x="3" y="4" width="18" height="17" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
    note: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/>',
    search: '<circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.2" y2="16.2"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    undo: '<polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/>',
    alert: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    card: '<rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/>',
    cash: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.8"/><path d="M6 12h.01M18 12h.01"/>',
    arrowRight: '<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>',
    layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
    trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6M9 6V4h6v2"/>',
    edit: '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4z"/>',
    chevronLeft: '<polyline points="15 18 9 12 15 6"/>',
    chevronRight: '<polyline points="9 18 15 12 9 6"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
    more: '<circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/><circle cx="5" cy="12" r="1.4"/>',
    shieldAlert: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
    eyeOff: '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="M21 2l-9.6 9.6"/><path d="M15.5 7.5l3 3L22 7l-3-3"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  });

  function morphIcon(name, opts = {}) {
    const body = MORPH_PATHS[name] || MORPH_PATHS.sparkle;
    const size = Number(opts.size) > 0 ? Number(opts.size) : 0;
    const extraCls = opts.cls ? ` ${escapeHtml(opts.cls)}` : '';
    const sizeAttr = size ? ` width="${size}" height="${size}" style="width:${size}px;height:${size}px"` : '';
    return `<svg class="hv-mi${extraCls}" viewBox="0 0 24 24" aria-hidden="true"${sizeAttr}>${body}</svg>`;
  }

  /* ---------------- Motion.so / WAAPI Spring Stagger Helper ---------------- */
  function prefersReducedMotion() {
    return (
      typeof global.matchMedia === 'function' &&
      global.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  function animateEnter(selectorOrEls, opts = {}) {
    if (typeof document === 'undefined' || prefersReducedMotion()) return;
    let els = [];
    if (typeof selectorOrEls === 'string') {
      const root = opts.root || document;
      els = Array.from(root.querySelectorAll(selectorOrEls));
    } else if (selectorOrEls && typeof selectorOrEls.length === 'number') {
      els = Array.from(selectorOrEls);
    } else if (selectorOrEls) {
      els = [selectorOrEls];
    }
    if (!els.length) return;
    const maxItems = Number(opts.max) > 0 ? Number(opts.max) : 24;
    const stagger = Number(opts.stagger) >= 0 ? Number(opts.stagger) : 34;
    const duration = Number(opts.duration) > 0 ? Number(opts.duration) : 320;
    const distance = Number(opts.y) >= 0 ? Number(opts.y) : 10;

    els.slice(0, maxItems).forEach((el, idx) => {
      if (!el || typeof el.animate !== 'function') return;
      try {
        el.animate(
          [
            { opacity: 0, transform: `translateY(${distance}px) scale(0.985)` },
            { opacity: 1, transform: 'translateY(0px) scale(1)' },
          ],
          {
            duration,
            delay: Math.min(idx * stagger, 280),
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'backwards',
          }
        );
      } catch (_) {}
    });
  }

  function renderItemCustomizationHtml(item, order, opts) {
    if (!item) return '';
    const excludeOrderNote = Boolean(opts && opts.excludeOrderNote);
    const mods = extractModifiers(item);
    const roundOrOrderNote = excludeOrderNote
      ? ''
      : String(item.round_note || (order && order.note) || '').trim();

    if (mods.length > 0) {
      const pills = mods
        .map((m) => {
          const label = String(m.label || '').trim();
          if (!label) return '';
          const price = Number(m.price) || 0;
          if (m.kind === 'topping') {
            const pTag = price > 0
              ? ` <span class="hv-mod-price">(+${Math.round(price / 1000)}k)</span>`
              : ` <span class="hv-mod-price">(Miễn phí)</span>`;
            return `<span class="hv-mod-pill is-top">${morphIcon('plus', { size: 12 })}<span>${escapeHtml(label)}</span>${pTag}</span>`;
          }
          const isExcl = /^(không|ít|đổi|giảm|bớt)\b/i.test(label);
          const iconSvg = morphIcon(isExcl ? 'ban' : 'sparkle', { size: 12 });
          return `<span class="hv-mod-pill ${isExcl ? 'is-excl' : 'is-pref'}">${iconSvg}<span>${escapeHtml(label)}</span></span>`;
        })
        .filter(Boolean)
        .join('');

      const customNote = String(item.custom_note || '').trim();
      const extraNotes = [customNote, roundOrOrderNote && roundOrOrderNote !== customNote ? roundOrOrderNote : '']
        .filter(Boolean)
        .join(' · ');

      return (
        (pills ? `<div class="hv-mods-wrap">${pills}</div>` : '') +
        (extraNotes ? `<div class="hv-note-callout">${morphIcon('note', { size: 14 })}<span><strong>Ghi chú:</strong> ${escapeHtml(extraNotes)}</span></div>` : '')
      );
    }

    const n1 = String(item.note || '').trim();
    const combined = n1 && roundOrOrderNote && n1 !== roundOrOrderNote
      ? `${n1} (${roundOrOrderNote})`
      : n1 || roundOrOrderNote;
    return combined
      ? `<div class="hv-note-callout">${morphIcon('note', { size: 14 })}<span><strong>Ghi chú:</strong> ${escapeHtml(combined)}</span></div>`
      : '';
  }

  /* ---------------- Allergen & Dietary Safety Badges ---------------- */
  const ALLERGEN_META = Object.freeze({
    spicy: { label: 'Cay', short: 'Cay', severity: 'warn' },
    peanut: { label: 'Đậu phộng', short: 'Đ.phộng', severity: 'high' },
    shellfish: { label: 'Hải sản / Tôm', short: 'Hải sản', severity: 'high' },
    fish_sauce: { label: 'Nước mắm / Cá', short: 'Cá/Mắm', severity: 'info' },
    gluten: { label: 'Gluten', short: 'Gluten', severity: 'info' },
    dairy: { label: 'Sữa', short: 'Sữa', severity: 'info' },
    egg: { label: 'Trứng', short: 'Trứng', severity: 'info' },
    vegetarian: { label: 'Chay', short: 'Chay', severity: 'ok' },
  });

  function renderAllergenBadgesHtml(allergens, opts = {}) {
    let list = [];
    if (Array.isArray(allergens)) {
      list = allergens;
    } else if (typeof allergens === 'string' && allergens.trim()) {
      try {
        const parsed = JSON.parse(allergens);
        if (Array.isArray(parsed)) list = parsed;
      } catch (_) {
        list = allergens.split(',').map((s) => s.trim()).filter(Boolean);
      }
    }
    if (!list.length) return '';
    const useShort = Boolean(opts.compact);
    const pills = list
      .map((raw) => {
        const key = String(raw || '').trim().toLowerCase();
        const meta = ALLERGEN_META[key];
        if (!meta) return '';
        const text = useShort ? meta.short : meta.label;
        return `<span class="hv-alg hv-alg-${escapeHtml(key)}" title="${escapeHtml(meta.label)}">${escapeHtml(text)}</span>`;
      })
      .filter(Boolean)
      .join('');
    return pills ? `<div class="hv-allergens" aria-label="Cảnh báo dị ứng & chế độ ăn">${pills}</div>` : '';
  }

  const PAYMENT_LABELS = Object.freeze({
    cash: 'Tiền mặt',
    transfer: 'Chuyển khoản',
    card: 'Thẻ ngân hàng',
  });

  /* ==========================================================================
     Wave-5 Authentication, RBAC Gate, Staff Identity Pill & Override PIN Pad
     NEVER trusts localStorage for identity — always queries /api/auth/me!
     ========================================================================== */
  const ROLE_LABELS = Object.freeze({
    owner: 'Chủ quán',
    manager: 'Quản lý',
    admin: 'Quản lý',
    cashier: 'Thu ngân',
    chef: 'Bếp trưởng',
    kitchen: 'Nhân viên bếp',
    hall: 'Phục vụ',
  });

  const NAV_PERM_MAP = Object.freeze({
    '/kitchen': 'view:kitchen',
    '/bep': 'view:kitchen',
    '/hall': 'view:hall',
    '/pos': 'view:pos',
    '/thanh-toan': 'view:pos',
    '/admin': 'view:admin',
    '/quan-tri': 'view:admin',
    '/clock': 'view:clock',
    '/cham-cong': 'view:clock',
  });

  const SCREEN_TITLES = Object.freeze({
    kitchen: 'Màn hình Bếp · KDS',
    hall: 'Màn hình Phục vụ · Hall',
    pos: 'Quầy Thu ngân · POS',
    admin: 'Bảng Quản trị · Admin',
  });

  function roleLabel(role) {
    const r = String(role || '').trim().toLowerCase();
    return ROLE_LABELS[r] || role || 'Nhân viên';
  }

  function normalizeRole(role) {
    const r = String(role || '').trim().toLowerCase();
    return r === 'admin' ? 'manager' : r;
  }

  function isOwner(staff) {
    const target = staff !== undefined ? staff : currentStaff;
    if (!target) return false;
    return normalizeRole(target.role) === 'owner' || Boolean(target.is_owner);
  }

  function isManager(staff) {
    const target = staff !== undefined ? staff : currentStaff;
    if (!target) return false;
    const norm = normalizeRole(target.role);
    return norm === 'owner' || Boolean(target.is_owner) || norm === 'manager';
  }

  function getPermissions(staff) {
    const target = staff !== undefined ? staff : currentStaff;
    if (!target) return [];
    if (Array.isArray(target.permissions)) return target.permissions.slice();
    if (Array.isArray(target.effective_permissions)) return target.effective_permissions.slice();
    return [];
  }

  function can(perm, staff) {
    const target = staff !== undefined ? staff : currentStaff;
    if (!target) return false;
    if (isOwner(target)) return true;
    const key = String(perm || '').trim();
    if (!key) return true;
    if (Array.isArray(target.permissions) || Array.isArray(target.effective_permissions)) {
      return getPermissions(target).includes(key);
    }
    // Fallback only if server payload lacks permissions array
    if (key === 'action:permissions_manage') return false;
    return isManager(target);
  }

  function hasRole(role, allowedRoles) {
    if (!role) return false;
    const norm = normalizeRole(role);
    if (norm === 'owner' || norm === 'manager') return true;
    if (!Array.isArray(allowedRoles) || allowedRoles.length === 0) return true;
    return allowedRoles.some((allowed) => {
      const a = normalizeRole(allowed);
      if (a === norm) return true;
      if (a === 'kitchen' && norm === 'chef') return true;
      return false;
    });
  }

  function applyNavVisibility() {
    if (typeof document === 'undefined') return;
    const links = document.querySelectorAll('.hv-screen-nav a[href]');
    for (const a of links) {
      const rawHref = (a.getAttribute('href') || '').trim();
      const pathOnly = rawHref.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
      if (pathOnly === '/') {
        a.classList.remove('is-perm-hidden');
        a.removeAttribute('hidden');
        continue;
      }
      const reqPerm = NAV_PERM_MAP[pathOnly];
      if (!reqPerm) continue;
      if (!currentStaff) {
        a.classList.remove('is-perm-hidden');
        continue;
      }
      const allowed = can(reqPerm);
      a.classList.toggle('is-perm-hidden', !allowed);
    }
  }

  function initialsOf(name) {
    const parts = String(name || 'NV').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'NV';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  let currentStaff = null;
  let lastRequiredRoles = null;
  let lastRequiredOpts = null;
  let staffPillMenuOpen = false;
  let activeGateCleanup = null;
  let authListeners = new Set();
  let permRefreshInFlight = false;

  async function handleLivePermissionsUpdated() {
    if (permRefreshInFlight) return;
    permRefreshInFlight = true;
    try {
      const prevStaff = currentStaff;
      const updated = await me(true);
      applyNavVisibility();
      if (typeof global.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        global.dispatchEvent(new CustomEvent('hv:permissions-updated', { detail: updated }));
      }
      if (!updated && prevStaff && lastRequiredRoles && !isAuthModalOpen()) {
        showLoginGate(lastRequiredRoles, lastRequiredOpts || {});
        return;
      }
      if (updated && prevStaff && lastRequiredOpts && lastRequiredOpts.permission && !can(lastRequiredOpts.permission, updated)) {
        showRoleDeniedGate(updated, lastRequiredRoles || [], lastRequiredOpts);
      }
    } finally {
      permRefreshInFlight = false;
    }
  }

  async function handleSessionRevoked(payload = {}) {
    if (reAuthInFlight) return;
    const targetStaffId = payload && payload.staff_id;
    if (payload.scope === 'single' && targetStaffId && currentStaff && String(currentStaff.id) !== String(targetStaffId)) {
      // Wait and verify anyway only if same staff; otherwise ignore
      return;
    }
    reAuthInFlight = true;
    try {
      const updated = await me(true);
      if (!updated) {
        toast('Phiên đăng nhập của bạn đã bị thu hồi hoặc hết hạn.', 'warn', 5000);
        if (typeof global.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
          global.dispatchEvent(new CustomEvent('hv:session-revoked', { detail: payload }));
        }
        if (lastRequiredRoles && !isAuthModalOpen()) {
          showLoginGate(lastRequiredRoles, lastRequiredOpts || {});
        }
      }
    } finally {
      reAuthInFlight = false;
    }
  }

  function handleAuthExpired(err) {
    if (reAuthInFlight) return;
    if (typeof document === 'undefined' || !document.body) return;
    const screen = getCurrentScreen();
    if (screen === 'storefront' || screen === 'order') return;
    if (isDeferredOpsScreen()) {
      // Deferred ops screens NEVER open a blocking upfront login gate on background 401s.
      // Only clear stale staff identity when server explicitly signals SESSION_INVALID.
      if (err && err.code === 'SESSION_INVALID') {
        const hadStaff = Boolean(currentStaff);
        currentStaff = null;
        staffPillMenuOpen = false;
        emitAuthChange();
        if (hadStaff) {
          toast('Phiên đăng nhập đã hết hạn — tiếp tục chế độ vận hành chung.', 'warn', 4500);
        }
        if (typeof global.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
          global.dispatchEvent(new CustomEvent('hv:auth-expired', { detail: { error: err } }));
        }
        if (activeWsHandle && typeof activeWsHandle.reconnect === 'function') {
          try { activeWsHandle.reconnect(); } catch (_) {}
        }
      }
      return;
    }
    if (isAuthModalOpen()) return;
    reAuthInFlight = true;
    try {
      const hadStaff = Boolean(currentStaff);
      currentStaff = null;
      staffPillMenuOpen = false;
      emitAuthChange();
      if (hadStaff) {
        toast((err && err.message) || 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.', 'warn', 5000);
      }
      if (typeof global.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        global.dispatchEvent(new CustomEvent('hv:auth-expired', { detail: { error: err } }));
      }
      if (lastRequiredRoles) {
        Promise.resolve(requireRole(lastRequiredRoles, lastRequiredOpts || {})).finally(() => {
          reAuthInFlight = false;
        });
        return;
      }
    } catch (_) {}
    reAuthInFlight = false;
  }

  function emitAuthChange() {
    renderIdentityPill();
    applyNavVisibility();
    for (const fn of authListeners) {
      try { fn(currentStaff); } catch (_) {}
    }
  }

  function onAuthChange(fn) {
    if (typeof fn !== 'function') return () => {};
    authListeners.add(fn);
    return () => authListeners.delete(fn);
  }

  function getStaff() {
    return currentStaff;
  }

  function isAuthModalOpen() {
    if (typeof document === 'undefined') return false;
    const gate = document.getElementById('hv-auth-gate');
    if (gate && !gate.hidden) return true;
    const su = document.getElementById('dlg-hv-stepup');
    if (su && su.open) return true;
    const ov = document.getElementById('dlg-hv-override');
    if (ov && ov.open) return true;
    const cp = document.getElementById('dlg-hv-change-pin');
    if (cp && cp.open) return true;
    if (global.HVQrScanner && typeof global.HVQrScanner.isOpen === 'function' && global.HVQrScanner.isOpen()) {
      return true;
    }
    return false;
  }

  async function me(force = false) {
    if (!force && currentStaff) return currentStaff;
    try {
      const res = await get('/api/auth/me', undefined, { skipAuthIntercept: true });
      if (res && res.serverTime) syncServerTime(res.serverTime);
      if (res && res.authenticated && res.staff) {
        currentStaff = res.staff;
      } else {
        currentStaff = null;
      }
    } catch (err) {
      // Do NOT clear currentStaff on transient network errors (status === 0)
      if (!err || err.status === 401 || err.status === 403) {
        currentStaff = null;
      }
    }
    emitAuthChange();
    return currentStaff;
  }

  async function initDeferredOps(opts = {}) {
    lastRequiredRoles = null;
    lastRequiredOpts = null;
    const staff = await me(true);
    applyNavVisibility();
    renderIdentityPill();
    return staff;
  }

  async function login(staff_code, pin) {
    const code = String(staff_code || '').trim().toUpperCase();
    const res = await post(
      '/api/auth/login',
      {
        staff_code: code,
        pin: String(pin || '').trim(),
      },
      { skipAuthIntercept: true }
    );
    if (res && res.staff) {
      currentStaff = res.staff;
      emitAuthChange();
      if (activeWsHandle && typeof activeWsHandle.reconnect === 'function') {
        try { activeWsHandle.reconnect(); } catch (_) {}
      }
    }
    return res && res.staff ? res.staff : null;
  }

  async function loginQr(qrToken) {
    const token = extractQrToken(qrToken);
    if (!token) {
      throw new HVApiError('Vui lòng quét hoặc nhập mã thẻ QR nhân viên hợp lệ.', {
        status: 400,
        code: 'INVALID_QR_TOKEN',
      });
    }
    const res = await post('/api/auth/login-qr', { qr_token: token }, { skipAuthIntercept: true });
    if (res && res.staff) {
      currentStaff = res.staff;
      emitAuthChange();
      if (activeWsHandle && typeof activeWsHandle.reconnect === 'function') {
        try { activeWsHandle.reconnect(); } catch (_) {}
      }
    }
    return res && res.staff ? res.staff : null;
  }

  async function logout(opts = {}) {
    try {
      await post('/api/auth/logout', {}, { skipAuthIntercept: true });
    } catch (_) {}
    currentStaff = null;
    staffPillMenuOpen = false;
    emitAuthChange();
    if (activeWsHandle && typeof activeWsHandle.reconnect === 'function' && isDeferredOpsScreen()) {
      try { activeWsHandle.reconnect(); } catch (_) {}
    }
    if (opts.reprompt !== false && lastRequiredRoles) {
      await requireRole(lastRequiredRoles, lastRequiredOpts || {});
    } else if (opts.reload) {
      try { global.location.reload(); } catch (_) {}
    } else if (isDeferredOpsScreen() && opts.silent !== true) {
      toast('Đã đăng xuất — tiếp tục chế độ vận hành chung.', 'info', 3000);
    }
  }

  async function submitChangePin(current_pin, new_pin) {
    const res = await post('/api/auth/change-pin', {
      current_pin: String(current_pin || '').trim(),
      new_pin: String(new_pin || '').trim(),
    });
    if (currentStaff) {
      currentStaff = Object.assign({}, currentStaff, { must_change_pin: 0 });
      emitAuthChange();
    }
    return res;
  }

  /* ---------------- Active Staff Identity Pill in Topbar ---------------- */
  function closeStaffMenu() {
    staffPillMenuOpen = false;
    const menu = document.getElementById('hv-staff-menu');
    const btn = document.getElementById('hv-staff-pill-btn');
    if (menu) menu.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  function renderIdentityPill() {
    if (typeof document === 'undefined' || !document.body) return;
    const topbarEnd = document.querySelector('.hv-topbar-end, .hv-topbar-right');
    if (!topbarEnd) return;

    let wrap = document.getElementById('hv-staff-wrap');
    if (!currentStaff) {
      if (isDeferredOpsScreen()) {
        if (!wrap) {
          wrap = document.createElement('div');
          wrap.id = 'hv-staff-wrap';
          wrap.className = 'hv-staff-wrap';
          topbarEnd.appendChild(wrap);
        }
        wrap.innerHTML = `
          <button type="button" id="hv-topbar-scan-badge-btn" class="hv-btn hv-btn-sm hv-btn-outline hv-scan-badge-btn" title="Quét thẻ QR nhân viên để đăng nhập">
            ${morphIcon('qr', { size: 14 })}
            <span>${escapeHtml(t('auth.topbar_scan_badge', null, 'Quét thẻ NV'))}</span>
          </button>
        `;
        wrap.querySelector('#hv-topbar-scan-badge-btn')?.addEventListener('click', () => {
          requireStepUp({
            title: t('auth.login_title', null, 'Đăng nhập bằng thẻ QR nhân viên'),
            reason: t(
              'auth.stepup_desc',
              null,
              'Quét thẻ nhân viên (RSA + AES-256) để mở tính năng bảo mật và lưu nhật ký thao tác.'
            ),
          });
        });
        return;
      }
      if (wrap) wrap.remove();
      return;
    }

    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'hv-staff-wrap';
      wrap.className = 'hv-staff-wrap';
      topbarEnd.appendChild(wrap);
    }

    const st = currentStaff;
    const ownerFlag = isOwner(st);
    const ownerCls = ownerFlag ? ' is-owner' : '';
    const rLabel = roleLabel(st.role);
    const shortName = String(st.name || 'Nhân viên').trim().split(/\s+/).slice(-2).join(' ');
    const needsPinChange = Number(st.must_change_pin) === 1;
    const showClockItem = can('view:clock', st);
    const attText =
      st.attendance_status === 'on_break'
        ? 'Đang nghỉ giữa ca'
        : st.clocked_in || st.attendance_status === 'working'
        ? 'Đang trong ca'
        : 'Chưa vào ca';

    wrap.innerHTML = `
      <button type="button" id="hv-staff-pill-btn" class="hv-staff-pill${ownerCls}" aria-haspopup="menu" aria-expanded="${staffPillMenuOpen ? 'true' : 'false'}" aria-label="Tài khoản nhân viên đang đăng nhập">
        <span class="hv-staff-avatar${ownerCls}">${escapeHtml(initialsOf(st.name))}</span>
        <span class="hv-staff-pill-text">
          <span class="hv-staff-code">${escapeHtml(st.staff_code || 'NV')}</span>
          <span>· ${escapeHtml(shortName)}</span>
        </span>
        <span class="hv-staff-role-chip${ownerCls}">${escapeHtml(rLabel)}</span>
        ${needsPinChange ? '<span class="hv-staff-dot-warn" title="Đang dùng mã PIN mặc định"></span>' : ''}
      </button>
      <div id="hv-staff-menu" class="hv-staff-menu" role="menu" ${staffPillMenuOpen ? '' : 'hidden'}>
        <div class="hv-staff-menu-head">
          <strong class="hv-staff-menu-name">${escapeHtml(st.staff_code || '')} · ${escapeHtml(st.name || '')}</strong>
          <div class="hv-staff-menu-meta">
            <span class="hv-role-pill${ownerCls}" style="${ownerFlag ? '' : 'background:#f0fdfa;border:1px solid #99f6e4;color:#0f766e;'}">${escapeHtml(rLabel)}</span>
            <span>${escapeHtml(attText)}</span>
          </div>
        </div>
        ${needsPinChange ? '<div class="hv-staff-menu-warn">Bạn đang dùng mã PIN mặc định. Hãy đổi mã PIN ngay để bảo mật.</div>' : ''}
        <button type="button" class="hv-staff-menu-item" data-hv-auth-act="switch-badge" role="menuitem">
          ${morphIcon('qr', { size: 15 })}
          <span>${escapeHtml(t('auth.switch_account', null, 'Đổi tài khoản (Quét thẻ)'))}</span>
        </button>
        ${showClockItem ? `<a href="/clock" class="hv-staff-menu-item" role="menuitem">
          ${morphIcon('clock', { size: 15 })}
          <span>Chấm công</span>
        </a>` : ''}
        <button type="button" class="hv-staff-menu-item" data-hv-auth-act="change-pin" role="menuitem">
          ${morphIcon('key', { size: 15 })}
          <span>Đổi mã PIN</span>
        </button>
        <button type="button" class="hv-staff-menu-item is-danger" data-hv-auth-act="logout" role="menuitem">
          ${morphIcon('logout', { size: 15 })}
          <span>Đăng xuất</span>
        </button>
      </div>
    `;

    const btn = document.getElementById('hv-staff-pill-btn');
    const menu = document.getElementById('hv-staff-menu');
    if (btn && menu) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        staffPillMenuOpen = !staffPillMenuOpen;
        menu.hidden = !staffPillMenuOpen;
        btn.setAttribute('aria-expanded', String(staffPillMenuOpen));
      });
    }
    wrap.querySelector('[data-hv-auth-act="switch-badge"]')?.addEventListener('click', () => {
      closeStaffMenu();
      requireStepUp({
        allowSwitch: true,
        title: 'Đổi nhân viên bằng thẻ QR',
        reason: 'Quét thẻ QR nhân viên mới để chuyển tài khoản làm việc.',
      });
    });
    wrap.querySelector('[data-hv-auth-act="change-pin"]')?.addEventListener('click', () => {
      closeStaffMenu();
      openChangePinModal();
    });
    wrap.querySelector('[data-hv-auth-act="logout"]')?.addEventListener('click', () => {
      closeStaffMenu();
      logout({ reprompt: Boolean(lastRequiredRoles) });
    });
  }

  if (typeof document !== 'undefined') {
    const onDocClickCloseMenu = (e) => {
      if (!staffPillMenuOpen) return;
      const wrap = document.getElementById('hv-staff-wrap');
      if (wrap && !wrap.contains(e.target)) closeStaffMenu();
    };
    const onDocKeyCloseMenu = (e) => {
      if (staffPillMenuOpen && e.key === 'Escape') closeStaffMenu();
    };
    document.addEventListener('click', onDocClickCloseMenu);
    document.addEventListener('keydown', onDocKeyCloseMenu);
    if (typeof global.__HV_REGISTER_DISPOSE__ === 'function') {
      global.__HV_REGISTER_DISPOSE__(() => {
        document.removeEventListener('click', onDocClickCloseMenu);
        document.removeEventListener('keydown', onDocKeyCloseMenu);
      });
    }
  }

  /* ---------------- Shared Keypad & PIN Dots Helper ---------------- */
  function renderPinDotsHtml(len, minDots = 6) {
    const total = Math.max(minDots, Math.min(8, len));
    let out = '';
    for (let i = 0; i < total; i++) {
      out += `<span class="hv-pin-dot${i < len ? ' is-filled' : ''}"></span>`;
    }
    return out;
  }

  function buildKeypadHtml(prefix) {
    const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
    return `
      <div class="hv-keypad" data-hv-keypad="${escapeHtml(prefix)}">
        ${digits.map((d) => `<button type="button" class="hv-key" data-key="${d}">${d}</button>`).join('')}
        <button type="button" class="hv-key is-fn" data-key="clear">Xoá</button>
        <button type="button" class="hv-key" data-key="0">0</button>
        <button type="button" class="hv-key is-fn" data-key="back" aria-label="Xoá một số">⌫</button>
      </div>
    `;
  }

  /* ---------------- Daylight Slate PIN Login Gate (#hv-auth-gate) ---------------- */
  function removeAuthGate() {
    if (activeGateCleanup) {
      try { activeGateCleanup(); } catch (_) {}
      activeGateCleanup = null;
    }
    const existing = document.getElementById('hv-auth-gate');
    if (existing) existing.remove();
  }

  function isStaffAuthorizedForGate(staff, allowedRoles, opts) {
    if (!staff) return false;
    if (isOwner(staff)) return true;
    const reqPerm = opts && opts.permission ? String(opts.permission).trim() : '';
    if (reqPerm && (Array.isArray(staff.permissions) || Array.isArray(staff.effective_permissions))) {
      return can(reqPerm, staff);
    }
    return hasRole(staff.role, allowedRoles);
  }

  function showRoleDeniedGate(staff, allowedRoles, opts) {
    return new Promise((resolve) => {
      removeAuthGate();
      const gate = document.createElement('div');
      gate.id = 'hv-auth-gate';
      gate.className = 'hv-auth-gate';
      gate.setAttribute('role', 'dialog');
      gate.setAttribute('aria-modal', 'true');
      gate.setAttribute('aria-labelledby', 'hv-denied-title');

      const neededText = (allowedRoles || []).map(roleLabel).filter((v, i, a) => a.indexOf(v) === i).join(' / ');
      const screenKey = document.body?.getAttribute('data-hv-screen') || '';
      const screenLabel = SCREEN_TITLES[screenKey] || 'Màn hình vận hành';

      gate.innerHTML = `
        <div class="hv-auth-card">
          <div class="hv-auth-head">
            <div class="hv-denied-icon">${morphIcon('shieldAlert', { size: 28 })}</div>
            <span class="hv-auth-logo">403 · Không đủ quyền</span>
            <h1 id="hv-denied-title" class="hv-auth-title">Truy cập bị từ chối</h1>
            <p class="hv-auth-subtitle">
              Bạn đang đăng nhập với tài khoản <strong>${escapeHtml(staff.staff_code || '')} · ${escapeHtml(staff.name || '')}</strong>
              (${escapeHtml(roleLabel(staff.role))}).<br>
              ${escapeHtml(screenLabel)} yêu cầu quyền: <strong>${escapeHtml(neededText || (opts && opts.permission) || 'Quản lý')}</strong>.
            </p>
          </div>
          <div class="hv-denied-actions">
            <button type="button" id="hv-denied-switch" class="hv-btn hv-btn-primary hv-auth-submit">
              ${morphIcon('logout', { size: 16 })}
              Đổi tài khoản khác
            </button>
            <div class="hv-denied-nav">
              <a href="/clock" class="hv-btn hv-btn-sm hv-btn-outline">Chấm công</a>
              <a href="/hall" class="hv-btn hv-btn-sm hv-btn-outline">Phục vụ Hall</a>
              <a href="/kitchen" class="hv-btn hv-btn-sm hv-btn-outline">Màn hình Bếp</a>
              <a href="/" class="hv-btn hv-btn-sm hv-btn-ghost">Trang khách</a>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(gate);

      gate.querySelector('#hv-denied-switch')?.addEventListener('click', async () => {
        try { await post('/api/auth/logout', {}); } catch (_) {}
        currentStaff = null;
        emitAuthChange();
        removeAuthGate();
        resolve(requireRole(allowedRoles, opts));
      });
    });
  }

  function showLoginGate(allowedRoles, opts) {
    return new Promise((resolve) => {
      removeAuthGate();

      const gate = document.createElement('div');
      gate.id = 'hv-auth-gate';
      gate.className = 'hv-auth-gate';
      gate.setAttribute('role', 'dialog');
      gate.setAttribute('aria-modal', 'true');
      gate.setAttribute('aria-labelledby', 'hv-login-title');

      const screenKey = getCurrentScreen();
      const screenLabel = SCREEN_TITLES[screenKey] || 'Hệ thống Hương Việt';
      const neededText = (allowedRoles || []).map(roleLabel).filter((v, i, a) => a.indexOf(v) === i).join(' / ');

      let pin = '';
      let busy = false;
      let lockTimer = null;
      let lockUntil = 0;
      let activeTab = 'qr';

      gate.innerHTML = `
        <div class="hv-auth-card hv-auth-card-dual">
          <div class="hv-auth-head">
            <span class="hv-auth-logo">${morphIcon('lock', { size: 13 })} Hương Việt · Bảo mật</span>
            <h1 id="hv-login-title" class="hv-auth-title">${escapeHtml(screenLabel)}</h1>
            <p class="hv-auth-subtitle">Quét thẻ QR Nhân viên (RSA + AES-256) hoặc nhập mã NV &amp; mã PIN dự phòng${neededText ? ` (Quyền: <strong>${escapeHtml(neededText)}</strong>)` : ''}</p>
          </div>

          <div class="hv-auth-tabs" role="tablist" aria-label="Phương thức đăng nhập">
            <button type="button" class="hv-auth-tab is-active" data-auth-tab="qr" role="tab" aria-selected="true">
              ${morphIcon('qr', { size: 14 })}
              <span>Thẻ QR Nhân viên</span>
            </button>
            <button type="button" class="hv-auth-tab" data-auth-tab="pin" role="tab" aria-selected="false">
              ${morphIcon('key', { size: 14 })}
              <span>Mã NV + PIN (Dự phòng)</span>
            </button>
          </div>

          <div class="hv-auth-dual-grid">
            <div id="hv-login-qr-pane" class="hv-auth-pane is-active" data-auth-pane="qr">
              <div class="hv-qr-login-box">
                <div class="hv-qr-badge-hero">${morphIcon('qr', { size: 32 })}</div>
                <strong class="hv-qr-login-title">Đăng nhập bằng thẻ QR nhân viên</strong>
                <p class="hv-qr-login-desc">Quét thẻ nhân viên mã hoá RSA + AES-256 bằng camera, tải ảnh QR hoặc đầu đọc USB.</p>
                <button type="button" id="hv-login-qr-scan-btn" class="hv-btn hv-btn-qr hv-auth-submit">
                  ${morphIcon('qr', { size: 16 })}
                  <span>Quét thẻ QR Nhân viên</span>
                </button>
                <div class="hv-qr-input-row">
                  <input type="text" id="hv-login-qr-input" class="hv-input" autocomplete="off" spellcheck="false" placeholder="Hoặc quét USB / dán mã HV1:...">
                  <button type="button" id="hv-login-qr-submit" class="hv-btn hv-btn-outline">Xác nhận</button>
                </div>
                <div id="hv-login-qr-msg" class="hv-auth-msg is-error" hidden></div>
              </div>
            </div>

            <div id="hv-login-pin-pane" class="hv-auth-pane" data-auth-pane="pin">
              <div class="hv-auth-field">
                <label class="hv-label" for="hv-login-code">Mã nhân viên (Dự phòng PIN)</label>
                <input type="text" id="hv-login-code" class="hv-input hv-auth-code-input" placeholder="VD: NV01" maxlength="16" autocomplete="off" autocapitalize="characters" spellcheck="false">
              </div>

              <div class="hv-auth-field">
                <span class="hv-label">Mã PIN cá nhân</span>
                <div id="hv-login-dots" class="hv-pin-display is-focused" aria-label="Đã nhập 0 chữ số">${renderPinDotsHtml(0, 6)}</div>
              </div>

              <div id="hv-login-msg" class="hv-auth-msg is-error" hidden></div>

              ${buildKeypadHtml('login')}

              <button type="button" id="hv-login-submit" class="hv-btn hv-btn-primary hv-auth-submit">
                Đăng nhập
              </button>

              <div id="hv-demo-box" class="hv-demo-box" hidden>
                <div class="hv-demo-label">
                  <span>Tài khoản Demo — đổi PIN ngay khi chạy thật</span>
                </div>
                <div id="hv-demo-chips" class="hv-demo-chips"></div>
              </div>
            </div>
          </div>

          <div class="hv-auth-foot-links">
            <a href="/clock">${morphIcon('clock', { size: 13 })} Chấm công nhân viên</a>
            <span>·</span>
            <a href="/">← Trang khách</a>
          </div>
        </div>
      `;

      document.body.appendChild(gate);

      const codeEl = gate.querySelector('#hv-login-code');
      const dotsEl = gate.querySelector('#hv-login-dots');
      const msgEl = gate.querySelector('#hv-login-msg');
      const submitBtn = gate.querySelector('#hv-login-submit');
      const keypadEl = gate.querySelector('[data-hv-keypad="login"]');
      const demoBox = gate.querySelector('#hv-demo-box');
      const demoChips = gate.querySelector('#hv-demo-chips');
      const qrScanBtn = gate.querySelector('#hv-login-qr-scan-btn');
      const qrInputEl = gate.querySelector('#hv-login-qr-input');
      const qrSubmitBtn = gate.querySelector('#hv-login-qr-submit');
      const qrMsgEl = gate.querySelector('#hv-login-qr-msg');
      const tabBtns = Array.from(gate.querySelectorAll('[data-auth-tab]'));
      const panes = Array.from(gate.querySelectorAll('[data-auth-pane]'));

      const setAuthTab = (tab) => {
        activeTab = tab === 'pin' ? 'pin' : 'qr';
        tabBtns.forEach((b) => {
          const on = b.getAttribute('data-auth-tab') === activeTab;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-selected', String(on));
        });
        panes.forEach((p) => {
          p.classList.toggle('is-active', p.getAttribute('data-auth-pane') === activeTab);
        });
        if (activeTab === 'pin') {
          try { codeEl.focus(); } catch (_) {}
        } else {
          try { qrInputEl.focus(); } catch (_) {}
        }
      };
      tabBtns.forEach((b) => b.addEventListener('click', () => setAuthTab(b.getAttribute('data-auth-tab'))));

      const updateDots = (shake = false) => {
        dotsEl.innerHTML = renderPinDotsHtml(pin.length, 6);
        dotsEl.setAttribute('aria-label', `Đã nhập ${pin.length} chữ số`);
        if (shake) {
          dotsEl.classList.remove('is-error');
          void dotsEl.offsetWidth;
          dotsEl.classList.add('is-error');
          setTimeout(() => dotsEl.classList.remove('is-error'), 420);
        }
      };

      const setMsg = (text, kind = 'error') => {
        if (!text) {
          msgEl.hidden = true;
          msgEl.textContent = '';
          return;
        }
        msgEl.className = `hv-auth-msg is-${kind}`;
        msgEl.textContent = text;
        msgEl.hidden = false;
      };

      const setQrMsg = (text, kind = 'error') => {
        if (!text) {
          qrMsgEl.hidden = true;
          qrMsgEl.textContent = '';
          return;
        }
        qrMsgEl.className = `hv-auth-msg is-${kind}`;
        qrMsgEl.textContent = text;
        qrMsgEl.hidden = false;
      };

      const setControlsDisabled = (disabled) => {
        submitBtn.disabled = disabled;
        if (qrScanBtn) qrScanBtn.disabled = disabled;
        if (qrSubmitBtn) qrSubmitBtn.disabled = disabled;
        for (const btn of keypadEl.querySelectorAll('button')) {
          btn.disabled = disabled;
        }
      };

      const stopLockCountdown = () => {
        if (lockTimer) {
          clearInterval(lockTimer);
          lockTimer = null;
        }
      };

      const startLockCountdown = (seconds) => {
        stopLockCountdown();
        const sec = Math.max(1, Math.ceil(Number(seconds) || 60));
        lockUntil = Date.now() + sec * 1000;
        setControlsDisabled(true);
        const tick = () => {
          const left = Math.max(0, Math.ceil((lockUntil - Date.now()) / 1000));
          if (left <= 0) {
            stopLockCountdown();
            setControlsDisabled(false);
            setMsg('Bạn có thể thử đăng nhập lại.', 'info');
            setQrMsg('Bạn có thể thử quét lại.', 'info');
            return;
          }
          const txt = `Tài khoản tạm khoá do nhập sai nhiều lần. Thử lại sau ${left}s.`;
          setMsg(txt, 'warn');
          setQrMsg(txt, 'warn');
        };
        tick();
        lockTimer = setInterval(tick, 1000);
      };

      const pressDigit = (d) => {
        if (busy || Date.now() < lockUntil) return;
        if (pin.length >= 8) return;
        pin += d;
        setMsg('');
        updateDots(false);
      };

      const doQrLogin = async (rawToken) => {
        if (busy || Date.now() < lockUntil) return;
        const tok = extractQrToken(rawToken);
        if (!tok) {
          setQrMsg('Vui lòng quét hoặc dán mã thẻ QR nhân viên (HV1:...).', 'error');
          return;
        }
        busy = true;
        setControlsDisabled(true);
        setQrMsg('');
        try {
          const staff = await loginQr(tok);
          if (!staff) throw new HVApiError('Không nhận được thông tin tài khoản');
          if (!isStaffAuthorizedForGate(staff, allowedRoles, opts)) {
            removeAuthGate();
            resolve(showRoleDeniedGate(staff, allowedRoles, opts));
            return;
          }
          removeAuthGate();
          resolve(staff);
        } catch (err) {
          if (err && (err.status === 423 || err.status === 429)) {
            const retrySec = Number(err.data && (err.data.retryAfterSec || err.data.retry_after_sec)) || 60;
            startLockCountdown(retrySec);
          } else {
            setQrMsg((err && err.message) || 'Thẻ QR nhân viên không hợp lệ hoặc đã bị thu hồi.', 'error');
          }
        } finally {
          busy = false;
          if (Date.now() >= lockUntil) setControlsDisabled(false);
        }
      };

      if (qrScanBtn) {
        qrScanBtn.addEventListener('click', () => {
          if (busy || Date.now() < lockUntil) return;
          if (!global.HVQrScanner || typeof global.HVQrScanner.open !== 'function') {
            setQrMsg('Trình quét camera chưa sẵn sàng — hãy dán mã thẻ QR vào ô bên dưới.', 'warn');
            if (qrInputEl) qrInputEl.focus();
            return;
          }
          global.HVQrScanner.open({
            purpose: 'employee',
            title: screenLabel,
            subtitle: 'Quét thẻ nhân viên mã hoá RSA + AES-256',
            onScan: async (scanned) => {
              const tok = extractQrToken(scanned);
              if (qrInputEl) qrInputEl.value = tok;
              await doQrLogin(tok);
            },
          });
        });
      }

      if (qrSubmitBtn) {
        qrSubmitBtn.addEventListener('click', () => doQrLogin(qrInputEl ? qrInputEl.value : ''));
      }

      const doSubmit = async () => {
        if (busy || Date.now() < lockUntil) return;
        const code = String(codeEl.value || '').trim().toUpperCase();
        if (!code) {
          setMsg('Vui lòng nhập mã nhân viên (VD: NV01).', 'error');
          codeEl.focus();
          return;
        }
        if (pin.length < 4) {
          setMsg('Vui lòng nhập mã PIN từ 4 đến 8 chữ số.', 'error');
          updateDots(true);
          return;
        }

        busy = true;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Đang xác thực…';
        try {
          const staff = await login(code, pin);
          if (!staff) throw new HVApiError('Không nhận được thông tin tài khoản');
          if (!isStaffAuthorizedForGate(staff, allowedRoles, opts)) {
            removeAuthGate();
            resolve(showRoleDeniedGate(staff, allowedRoles, opts));
            return;
          }
          removeAuthGate();
          if (Number(staff.must_change_pin) === 1) {
            toast('Đang dùng mã PIN mặc định — nên đổi PIN trong menu tài khoản.', 'warn', 5000);
          }
          resolve(staff);
        } catch (err) {
          pin = '';
          updateDots(true);
          if (err && (err.status === 423 || err.status === 429)) {
            const retrySec = Number(err.data && (err.data.retryAfterSec || err.data.retry_after_sec)) || 60;
            startLockCountdown(retrySec);
          } else if (err && err.status === 401) {
            const left = err.data && err.data.attemptsLeft;
            const extra = typeof left === 'number' ? ` (còn ${left} lần thử)` : '';
            setMsg((err.message || 'Sai mã nhân viên hoặc mã PIN') + extra, 'error');
          } else {
            setMsg((err && err.message) || 'Không thể đăng nhập, vui lòng thử lại', 'error');
          }
        } finally {
          busy = false;
          if (Date.now() >= lockUntil) {
            submitBtn.disabled = false;
          }
          submitBtn.textContent = 'Đăng nhập';
        }
      };

      keypadEl.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-key]');
        if (!btn || busy || Date.now() < lockUntil) return;
        const k = btn.getAttribute('data-key');
        if (k === 'clear') {
          pin = '';
          setMsg('');
          updateDots(false);
        } else if (k === 'back') {
          pin = pin.slice(0, -1);
          updateDots(false);
        } else if (/^\d$/.test(k)) {
          pressDigit(k);
        }
      });

      submitBtn.addEventListener('click', doSubmit);

      const onKeydown = (e) => {
        if (!gate.isConnected) return;
        if (global.HVQrScanner && typeof global.HVQrScanner.isOpen === 'function' && global.HVQrScanner.isOpen()) {
          return;
        }
        const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
        if (e.key === 'Enter') {
          if (e.target === qrInputEl) {
            e.preventDefault();
            doQrLogin(qrInputEl.value);
            return;
          }
          e.preventDefault();
          doSubmit();
          return;
        }
        if (tag === 'input' && (e.target === codeEl || e.target === qrInputEl)) return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (/^\d$/.test(e.key)) {
          e.preventDefault();
          pressDigit(e.key);
        } else if (e.key === 'Backspace') {
          e.preventDefault();
          pin = pin.slice(0, -1);
          updateDots(false);
        } else if (e.key === 'Escape') {
          pin = '';
          updateDots(false);
        }
      };
      document.addEventListener('keydown', onKeydown);

      activeGateCleanup = () => {
        stopLockCountdown();
        document.removeEventListener('keydown', onKeydown);
      };

      // Fetch optional demo hints (only when backend exposes unchanged demo PINs)
      get('/api/auth/demo-hints', undefined, { skipAuthIntercept: true })
        .then((res) => {
          if (!gate.isConnected) return;
          if (!res || !res.enabled || !Array.isArray(res.accounts) || !res.accounts.length) return;
          demoBox.hidden = false;
          demoChips.innerHTML = res.accounts
            .map((acc) => {
              const allowed = hasRole(acc.role, allowedRoles);
              const isOwn = normalizeRole(acc.role) === 'owner';
              const cls = isOwn ? 'is-owner' : allowed ? 'is-recommended' : 'is-dim';
              return `
                <button type="button" class="hv-demo-chip ${cls}" data-demo-code="${escapeHtml(acc.staff_code)}" data-demo-pin="${escapeHtml(acc.demo_pin || '')}">
                  <span class="hv-demo-chip-code">${escapeHtml(acc.staff_code)}</span>
                  <span>${escapeHtml(roleLabel(acc.role))}</span>
                  ${acc.demo_pin ? `<span class="hv-demo-chip-pin">· ${escapeHtml(acc.demo_pin)}</span>` : ''}
                </button>
              `;
            })
            .join('');
          demoChips.addEventListener('click', (e) => {
            const chip = e.target.closest('[data-demo-code]');
            if (!chip || busy || Date.now() < lockUntil) return;
            codeEl.value = chip.getAttribute('data-demo-code') || '';
            const demoPin = chip.getAttribute('data-demo-pin') || '';
            if (demoPin) {
              pin = demoPin.replace(/\D/g, '').slice(0, 8);
              updateDots(false);
              setMsg(`Đã điền tài khoản demo ${codeEl.value} — nhấn Đăng nhập để vào.`, 'info');
            } else {
              pin = '';
              updateDots(false);
              setMsg(`Đã chọn ${codeEl.value}. Hãy nhập mã PIN trên bàn phím số.`, 'info');
            }
          });
        })
        .catch(() => {});

      setTimeout(() => {
        try { codeEl.focus(); } catch (_) {}
      }, 60);
    });
  }

  async function requireRole(allowedRoles = [], opts = {}) {
    lastRequiredRoles = Array.isArray(allowedRoles) ? allowedRoles : [];
    lastRequiredOpts = opts && typeof opts === 'object' ? opts : {};
    const staff = await me(true);
    if (!staff) {
      return showLoginGate(lastRequiredRoles, lastRequiredOpts);
    }
    if (!isStaffAuthorizedForGate(staff, lastRequiredRoles, lastRequiredOpts)) {
      return showRoleDeniedGate(staff, lastRequiredRoles, lastRequiredOpts);
    }
    applyNavVisibility();
    return staff;
  }

  /* ---------------- Deferred Ops Step-Up Employee QR Auth (#dlg-hv-stepup) ---------------- */
  async function requireStepUp(opts = {}) {
    const {
      reason = '',
      subtitle = '',
      title = '',
      permission = '',
      anyPermission = null,
      roles = null,
      allowSwitch = false,
      isPaymentTakeover = false,
      allowPinFallback = true,
    } = opts || {};

    const permList = [];
    if (typeof permission === 'string' && permission.trim()) permList.push(permission.trim());
    if (Array.isArray(anyPermission)) {
      for (const p of anyPermission) {
        if (typeof p === 'string' && p.trim() && !permList.includes(p.trim())) {
          permList.push(p.trim());
        }
      }
    }

    const rolesList = Array.isArray(roles)
      ? roles.map((r) => String(r || '').trim()).filter(Boolean)
      : [];

    const meetsRequirement = (staff) => {
      if (!staff) return false;
      if (isOwner(staff)) return true;
      if (permList.length > 0 && !permList.some((p) => can(p, staff))) return false;
      if (rolesList.length > 0 && !hasRole(staff.role, rolesList)) return false;
      return true;
    };

    if (!allowSwitch) {
      const cur = currentStaff || (await me(true));
      if (cur && meetsRequirement(cur)) {
        return cur;
      }
    }

    if (typeof document === 'undefined' || !document.body) {
      return null;
    }

    return new Promise((resolve) => {
      const existing = document.getElementById('dlg-hv-stepup');
      if (existing) {
        try { if (existing.open && typeof existing.close === 'function') existing.close(); } catch (_) {}
        existing.remove();
      }

      const dlg = document.createElement('dialog');
      dlg.id = 'dlg-hv-stepup';
      dlg.className = 'hv-dialog hv-auth-dialog hv-stepup-dialog hv-no-print';
      dlg.setAttribute('aria-labelledby', 'dlg-hv-su-title');

      const effectiveTitle =
        title ||
        (isPaymentTakeover
          ? t('auth.payment_takeover_title', null, 'Đăng nhập tiếp quản thanh toán')
          : t('auth.stepup_title', null, 'Xác thực thẻ QR nhân viên'));
      const effectiveReason =
        reason ||
        subtitle ||
        (isPaymentTakeover
          ? 'Quét thẻ QR thu ngân (RSA + AES-256) để tiếp quản và chốt thanh toán cho khách.'
          : 'Quét thẻ QR nhân viên (RSA + AES-256) để thực hiện thao tác bảo mật và ghi nhật ký.');

      const mismatchNotice =
        currentStaff && !allowSwitch && !meetsRequirement(currentStaff)
          ? `<div class="hv-auth-msg is-warn" style="margin-top:8px;">Tài khoản hiện tại (<strong>${escapeHtml(currentStaff.staff_code)}</strong>) chưa có quyền yêu cầu — vui lòng quét thẻ nhân viên có quyền.</div>`
          : '';

      let activeTab = 'qr';
      let pin = '';
      let busy = false;
      let resolved = false;

      dlg.innerHTML = `
        <div class="hv-dialog-head">
          <h2 id="dlg-hv-su-title">${escapeHtml(effectiveTitle)}</h2>
          <button type="button" class="hv-round-btn" data-su-cancel="1" aria-label="Đóng">✕</button>
        </div>
        <div class="hv-dialog-body">
          <div class="hv-override-reason hv-stepup-reason${isPaymentTakeover ? ' is-takeover' : ''}">
            ${morphIcon(isPaymentTakeover ? 'shield' : 'qr', { size: 15 })}
            <span>${escapeHtml(effectiveReason)}</span>
          </div>
          ${mismatchNotice}
          ${
            allowPinFallback !== false
              ? `<div class="hv-auth-tabs" role="tablist" aria-label="Phương thức xác thực">
                  <button type="button" class="hv-auth-tab is-active" data-su-tab="qr" role="tab" aria-selected="true">${morphIcon('qr', { size: 14 })}<span>Thẻ QR Nhân viên</span></button>
                  <button type="button" class="hv-auth-tab" data-su-tab="pin" role="tab" aria-selected="false">${morphIcon('key', { size: 14 })}<span>Mã NV + PIN (Dự phòng)</span></button>
                </div>`
              : ''
          }
          <div id="hv-su-qr-panel" class="hv-stepup-panel">
            <button type="button" id="hv-su-qr-btn" class="hv-btn hv-btn-qr hv-auth-submit">
              ${morphIcon('qr', { size: 16 })}
              <span>Quét thẻ QR Nhân viên (RSA + AES-256)</span>
            </button>
            <div class="hv-qr-input-row">
              <input type="text" id="hv-su-qr-input" class="hv-input" autocomplete="off" spellcheck="false" placeholder="Hoặc quét USB / dán mã HV1:...">
              <button type="button" id="hv-su-qr-submit" class="hv-btn hv-btn-outline">Xác nhận thẻ QR</button>
            </div>
          </div>
          ${
            allowPinFallback !== false
              ? `<div id="hv-su-pin-panel" class="hv-stepup-panel" hidden>
                  <div class="hv-auth-field">
                    <label class="hv-label" for="hv-su-code">Mã nhân viên</label>
                    <input type="text" id="hv-su-code" class="hv-input hv-auth-code-input" placeholder="VD: NV01" maxlength="16" autocomplete="off" autocapitalize="characters" spellcheck="false">
                  </div>
                  <div class="hv-auth-field">
                    <span class="hv-label">Mã PIN cá nhân</span>
                    <div id="hv-su-dots" class="hv-pin-display is-focused" aria-label="Đã nhập 0 chữ số">${renderPinDotsHtml(0, 6)}</div>
                  </div>
                  ${buildKeypadHtml('stepup')}
                  <button type="button" id="hv-su-pin-submit" class="hv-btn hv-btn-primary hv-auth-submit">Đăng nhập</button>
                </div>`
              : ''
          }
          <div id="hv-su-msg" class="hv-auth-msg is-error" hidden></div>
        </div>
        <div class="hv-dialog-foot">
          <button type="button" class="hv-btn hv-btn-outline" data-su-cancel="1">Huỷ bỏ</button>
        </div>
      `;

      document.body.appendChild(dlg);

      const qrPanel = dlg.querySelector('#hv-su-qr-panel');
      const pinPanel = dlg.querySelector('#hv-su-pin-panel');
      const qrBtn = dlg.querySelector('#hv-su-qr-btn');
      const qrInput = dlg.querySelector('#hv-su-qr-input');
      const qrSubmit = dlg.querySelector('#hv-su-qr-submit');
      const codeEl = dlg.querySelector('#hv-su-code');
      const dotsEl = dlg.querySelector('#hv-su-dots');
      const keypadEl = dlg.querySelector('[data-hv-keypad="stepup"]');
      const pinSubmit = dlg.querySelector('#hv-su-pin-submit');
      const msgEl = dlg.querySelector('#hv-su-msg');
      const tabBtns = Array.from(dlg.querySelectorAll('[data-su-tab]'));

      const setSuMsg = (text, kind = 'error') => {
        if (!text) {
          msgEl.hidden = true;
          msgEl.textContent = '';
          return;
        }
        msgEl.className = `hv-auth-msg is-${kind}`;
        msgEl.textContent = text;
        msgEl.hidden = false;
      };

      const updateDots = (shake = false) => {
        if (!dotsEl) return;
        dotsEl.innerHTML = renderPinDotsHtml(pin.length, 6);
        dotsEl.setAttribute('aria-label', `Đã nhập ${pin.length} chữ số`);
        if (shake) {
          dotsEl.classList.remove('is-error');
          void dotsEl.offsetWidth;
          dotsEl.classList.add('is-error');
          setTimeout(() => dotsEl.classList.remove('is-error'), 420);
        }
      };

      const prevStaff = currentStaff;
      let prevSessionCleared = false;

      const finish = (staff) => {
        if (resolved) return;
        resolved = true;
        document.removeEventListener('keydown', onSuKeydown, true);
        if (typeof dlg.close === 'function' && dlg.open) dlg.close();
        dlg.remove();
        if (!staff && prevSessionCleared) {
          currentStaff = null;
          staffPillMenuOpen = false;
          emitAuthChange();
          if (activeWsHandle && typeof activeWsHandle.reconnect === 'function' && isDeferredOpsScreen()) {
            try { activeWsHandle.reconnect(); } catch (_) {}
          }
        }
        resolve(staff || null);
      };

      const handleAuthenticatedStaff = async (staff) => {
        if (!staff) {
          setSuMsg('Không nhận được thông tin nhân viên từ máy chủ.');
          return false;
        }
        if (!meetsRequirement(staff)) {
          // Do NOT mutate currentStaff, emitAuthChange(), or reconnect WS!
          // Purge the unauthorized session cookie silently so /api/auth/me never stays logged in as unauthorized staff.
          await post('/api/auth/logout', {}, { skipAuthIntercept: true }).catch(() => {});
          if (prevStaff) {
            prevSessionCleared = true;
          }
          const reqDesc = permList.length ? permList.join(' / ') : (rolesList.length ? rolesList.join(' / ') : '');
          setSuMsg(
            `403 — Tài khoản ${staff.staff_code} (${roleLabel(staff.role)}) chưa được cấp quyền ${reqDesc || 'yêu cầu'}. Vui lòng quét thẻ nhân viên có quyền.`,
            'error'
          );
          return false;
        }
        currentStaff = staff;
        prevSessionCleared = false;
        emitAuthChange();
        if (activeWsHandle && typeof activeWsHandle.reconnect === 'function') {
          try { activeWsHandle.reconnect(); } catch (_) {}
        }
        toast(
          isPaymentTakeover
            ? `Thu ngân ${staff.staff_code} · ${staff.name} đã tiếp quản thanh toán`
            : `Đã xác thực: ${staff.staff_code} · ${staff.name}`,
          'success'
        );
        finish(staff);
        return true;
      };

      const submitQr = async (rawToken) => {
        if (busy) return;
        const tok = extractQrToken(rawToken);
        if (!tok) {
          setSuMsg('Vui lòng quét thẻ QR hoặc dán mã HV1:... hợp lệ.');
          return;
        }
        busy = true;
        setSuMsg('');
        if (qrBtn) qrBtn.disabled = true;
        if (qrSubmit) qrSubmit.disabled = true;
        try {
          const payload = {
            qr_token: tok,
            ...(permList.length ? { required_permissions: permList } : {}),
            ...(rolesList.length ? { required_roles: rolesList } : {}),
          };
          const res = await post('/api/auth/login-qr', payload, { skipAuthIntercept: true });
          const staff = res && res.staff ? res.staff : null;
          await handleAuthenticatedStaff(staff);
        } catch (err) {
          setSuMsg((err && err.message) || 'Thẻ QR nhân viên không hợp lệ hoặc đã bị thu hồi.');
        } finally {
          busy = false;
          if (qrBtn) qrBtn.disabled = false;
          if (qrSubmit) qrSubmit.disabled = false;
        }
      };

      const submitPin = async () => {
        if (busy || !codeEl) return;
        const code = String(codeEl.value || '').trim().toUpperCase();
        if (!code) {
          setSuMsg('Vui lòng nhập mã nhân viên (VD: NV01).');
          codeEl.focus();
          return;
        }
        if (pin.length < 4) {
          setSuMsg('Vui lòng nhập mã PIN từ 4 đến 8 chữ số.');
          updateDots(true);
          return;
        }
        busy = true;
        setSuMsg('');
        if (pinSubmit) {
          pinSubmit.disabled = true;
          pinSubmit.textContent = 'Đang xác thực…';
        }
        try {
          const payload = {
            staff_code: code,
            pin: String(pin || '').trim(),
            ...(permList.length ? { required_permissions: permList } : {}),
            ...(rolesList.length ? { required_roles: rolesList } : {}),
          };
          const res = await post('/api/auth/login', payload, { skipAuthIntercept: true });
          const staff = res && res.staff ? res.staff : null;
          const ok = await handleAuthenticatedStaff(staff);
          if (!ok) {
            pin = '';
            updateDots(true);
          }
        } catch (err) {
          pin = '';
          updateDots(true);
          setSuMsg((err && err.message) || 'Sai mã nhân viên hoặc mã PIN.');
        } finally {
          busy = false;
          if (pinSubmit) {
            pinSubmit.disabled = false;
            pinSubmit.textContent = 'Đăng nhập';
          }
        }
      };

      tabBtns.forEach((b) => {
        b.addEventListener('click', () => {
          activeTab = b.getAttribute('data-su-tab') === 'pin' ? 'pin' : 'qr';
          tabBtns.forEach((tb) => {
            const on = tb.getAttribute('data-su-tab') === activeTab;
            tb.classList.toggle('is-active', on);
            tb.setAttribute('aria-selected', String(on));
          });
          if (qrPanel) qrPanel.hidden = activeTab !== 'qr';
          if (pinPanel) pinPanel.hidden = activeTab !== 'pin';
          setSuMsg('');
          if (activeTab === 'pin' && codeEl) codeEl.focus();
          else if (qrInput) qrInput.focus();
        });
      });

      if (qrBtn) {
        qrBtn.addEventListener('click', () => {
          if (busy) return;
          if (!global.HVQrScanner || typeof global.HVQrScanner.open !== 'function') {
            setSuMsg('Trình quét camera chưa sẵn sàng — hãy dán mã thẻ QR vào ô bên dưới.', 'warn');
            if (qrInput) qrInput.focus();
            return;
          }
          global.HVQrScanner.open({
            purpose: 'employee',
            title: effectiveTitle,
            subtitle: effectiveReason,
            onScan: async (scanned) => {
              const tok = extractQrToken(scanned);
              if (qrInput) qrInput.value = tok;
              await submitQr(tok);
            },
          });
        });
      }

      if (qrSubmit) {
        qrSubmit.addEventListener('click', () => submitQr(qrInput ? qrInput.value : ''));
      }

      if (keypadEl) {
        keypadEl.addEventListener('click', (e) => {
          const btn = e.target.closest('button[data-key]');
          if (!btn || busy) return;
          const k = btn.getAttribute('data-key');
          if (k === 'clear') {
            pin = '';
            setSuMsg('');
            updateDots(false);
          } else if (k === 'back') {
            pin = pin.slice(0, -1);
            updateDots(false);
          } else if (/^\d$/.test(k) && pin.length < 8) {
            pin += k;
            setSuMsg('');
            updateDots(false);
          }
        });
      }

      if (pinSubmit) pinSubmit.addEventListener('click', submitPin);

      const onSuKeydown = (e) => {
        if (!dlg.isConnected) return;
        if (global.HVQrScanner && typeof global.HVQrScanner.isOpen === 'function' && global.HVQrScanner.isOpen()) {
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
          return;
        }
        if (e.key === 'Enter') {
          if (activeTab === 'qr' && e.target === qrInput) {
            e.preventDefault();
            e.stopPropagation();
            submitQr(qrInput.value);
            return;
          }
          if (activeTab === 'pin') {
            e.preventDefault();
            e.stopPropagation();
            submitPin();
            return;
          }
        }
        if (activeTab !== 'pin') return;
        if (e.target === codeEl || e.target === qrInput) return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (/^\d$/.test(e.key)) {
          e.preventDefault();
          e.stopPropagation();
          if (pin.length < 8) {
            pin += e.key;
            setSuMsg('');
            updateDots(false);
          }
        } else if (e.key === 'Backspace') {
          e.preventDefault();
          e.stopPropagation();
          pin = pin.slice(0, -1);
          updateDots(false);
        }
      };

      dlg.querySelectorAll('[data-su-cancel]').forEach((b) => b.addEventListener('click', () => finish(null)));
      dlg.addEventListener('cancel', (e) => {
        e.preventDefault();
        finish(null);
      });
      document.addEventListener('keydown', onSuKeydown, true);

      if (typeof dlg.showModal === 'function') dlg.showModal();
      else dlg.setAttribute('open', '');
    });
  }

  /* ---------------- Change PIN Dialog (#dlg-hv-change-pin) ---------------- */
  function openChangePinModal() {
    if (typeof document === 'undefined' || !document.body) return;
    let dlg = document.getElementById('dlg-hv-change-pin');
    if (dlg) dlg.remove();

    const needsChange = currentStaff && Number(currentStaff.must_change_pin) === 1;
    dlg = document.createElement('dialog');
    dlg.id = 'dlg-hv-change-pin';
    dlg.className = 'hv-dialog hv-auth-dialog hv-no-print';
    dlg.setAttribute('closedby', 'any');
    dlg.setAttribute('aria-labelledby', 'dlg-hv-cp-title');
    dlg.innerHTML = `
      <div class="hv-dialog-head">
        <h2 id="dlg-hv-cp-title">Đổi mã PIN cá nhân</h2>
        <button type="button" class="hv-round-btn" data-cp-close="1" aria-label="Đóng">✕</button>
      </div>
      <div class="hv-dialog-body">
        ${needsChange ? '<div class="hv-pin-warn-banner">⚠️ Tài khoản đang dùng mã PIN mặc định. Vui lòng đổi sang mã PIN riêng (4–8 số, không lặp đơn giản).</div>' : ''}
        <div class="hv-field">
          <label class="hv-label" for="hv-cp-current">Mã PIN hiện tại</label>
          <input type="password" id="hv-cp-current" class="hv-input" inputmode="numeric" maxlength="8" placeholder="••••••" autocomplete="off">
        </div>
        <div class="hv-field">
          <label class="hv-label" for="hv-cp-new">Mã PIN mới (4–8 chữ số)</label>
          <input type="password" id="hv-cp-new" class="hv-input" inputmode="numeric" maxlength="8" placeholder="Nhập PIN mới" autocomplete="off">
        </div>
        <div class="hv-field">
          <label class="hv-label" for="hv-cp-confirm">Nhập lại mã PIN mới</label>
          <input type="password" id="hv-cp-confirm" class="hv-input" inputmode="numeric" maxlength="8" placeholder="Xác nhận PIN mới" autocomplete="off">
        </div>
        <div id="hv-cp-msg" class="hv-auth-msg is-error" hidden></div>
      </div>
      <div class="hv-dialog-foot">
        <button type="button" class="hv-btn hv-btn-outline" data-cp-close="1">Huỷ</button>
        <button type="button" id="hv-cp-save" class="hv-btn hv-btn-primary">Cập nhật mã PIN</button>
      </div>
    `;
    document.body.appendChild(dlg);

    const curEl = dlg.querySelector('#hv-cp-current');
    const newEl = dlg.querySelector('#hv-cp-new');
    const confEl = dlg.querySelector('#hv-cp-confirm');
    const msgEl = dlg.querySelector('#hv-cp-msg');
    const saveBtn = dlg.querySelector('#hv-cp-save');

    const close = () => {
      if (typeof dlg.close === 'function' && dlg.open) dlg.close();
      dlg.remove();
    };
    const showErr = (text) => {
      msgEl.textContent = text;
      msgEl.hidden = !text;
    };

    dlg.querySelectorAll('[data-cp-close]').forEach((b) => b.addEventListener('click', close));
    dlg.addEventListener('cancel', () => setTimeout(() => dlg.remove(), 0));

    const handleSave = async () => {
      const cur = String(curEl.value || '').trim();
      const np = String(newEl.value || '').trim();
      const cf = String(confEl.value || '').trim();
      if (!/^\d{4,8}$/.test(cur)) {
        showErr('Vui lòng nhập mã PIN hiện tại hợp lệ (4–8 chữ số).');
        return;
      }
      if (!/^\d{4,8}$/.test(np)) {
        showErr('Mã PIN mới phải gồm 4–8 chữ số.');
        return;
      }
      if (/^(\d)\1+$/.test(np)) {
        showErr('Không dùng mã PIN lặp cùng một chữ số (VD: 111111).');
        return;
      }
      if (np !== cf) {
        showErr('Mã PIN mới và xác nhận không khớp.');
        return;
      }
      if (np === cur) {
        showErr('Mã PIN mới phải khác mã PIN hiện tại.');
        return;
      }
      saveBtn.disabled = true;
      saveBtn.textContent = 'Đang lưu…';
      showErr('');
      try {
        await submitChangePin(cur, np);
        toast('Đã cập nhật mã PIN mới thành công!', 'success');
        close();
      } catch (err) {
        showErr((err && err.message) || 'Không thể đổi mã PIN');
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Cập nhật mã PIN';
      }
    };

    saveBtn.addEventListener('click', handleSave);
    [curEl, newEl, confEl].forEach((inp) => {
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          handleSave();
        }
      });
    });

    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
    setTimeout(() => { try { curEl.focus(); } catch (_) {} }, 50);
  }

  function changePin(current_pin, new_pin) {
    if (current_pin === undefined && new_pin === undefined) {
      openChangePinModal();
      return Promise.resolve(null);
    }
    return submitChangePin(current_pin, new_pin);
  }

  /* ---------------- Manager Override QR + PIN Dialog (#dlg-hv-override) ---------------- */
  function requestManagerOverride(reason = 'Thao tác yêu cầu quyền Quản lý') {
    return new Promise((resolve) => {
      if (typeof document === 'undefined' || !document.body) {
        resolve(null);
        return;
      }
      const old = document.getElementById('dlg-hv-override');
      if (old) old.remove();

      const dlg = document.createElement('dialog');
      dlg.id = 'dlg-hv-override';
      dlg.className = 'hv-dialog hv-auth-dialog hv-no-print';
      dlg.setAttribute('aria-labelledby', 'dlg-hv-ov-title');

      let activeTab = 'qr';
      let pin = '';
      let busy = false;
      let resolved = false;

      dlg.innerHTML = `
        <div class="hv-dialog-head">
          <h2 id="dlg-hv-ov-title">Xác nhận quyền Quản lý</h2>
          <button type="button" class="hv-round-btn" data-ov-cancel="1" aria-label="Đóng">✕</button>
        </div>
        <div class="hv-dialog-body">
          <div class="hv-override-reason">
            ${morphIcon('shieldAlert', { size: 15 })}
            <strong>Yêu cầu duyệt:</strong> ${escapeHtml(reason)}
          </div>
          <div class="hv-auth-tabs" role="tablist" aria-label="Phương thức phê duyệt Quản lý">
            <button type="button" class="hv-auth-tab is-active" data-ov-tab="qr" role="tab" aria-selected="true">${morphIcon('qr', { size: 14 })}<span>Quét thẻ QR Quản lý</span></button>
            <button type="button" class="hv-auth-tab" data-ov-tab="pin" role="tab" aria-selected="false">${morphIcon('key', { size: 14 })}<span>Mã PIN Quản lý</span></button>
          </div>
          <div id="hv-ov-qr-panel" class="hv-stepup-panel">
            <p class="hv-muted" style="font-size:0.78rem;text-align:center;">
              Nhờ Quản lý hoặc Chủ quán quét thẻ QR nhân viên (RSA + AES-256) để phê duyệt thao tác này.
            </p>
            <button type="button" id="hv-ov-qr-scan" class="hv-btn hv-btn-qr hv-auth-submit">
              ${morphIcon('qr', { size: 16 })}
              <span>Quét thẻ QR Quản lý phê duyệt</span>
            </button>
            <div class="hv-qr-input-row">
              <input type="text" id="hv-ov-qr-input" class="hv-input" autocomplete="off" spellcheck="false" placeholder="Hoặc quét USB / dán mã thẻ Quản lý HV1:...">
              <button type="button" id="hv-ov-qr-confirm" class="hv-btn hv-btn-outline">Phê duyệt bằng thẻ QR</button>
            </div>
          </div>
          <div id="hv-ov-pin-panel" class="hv-stepup-panel" hidden>
            <p class="hv-muted" style="font-size:0.78rem;text-align:center;">
              Nhờ Quản lý nhập mã PIN để phê duyệt thao tác này. Hệ thống sẽ ghi nhận cả nhân viên thực hiện và người duyệt.
            </p>
            <div id="hv-ov-dots" class="hv-pin-display is-focused" aria-label="Đã nhập 0 chữ số">${renderPinDotsHtml(0, 6)}</div>
            ${buildKeypadHtml('override')}
          </div>
          <div id="hv-ov-msg" class="hv-auth-msg is-error" hidden></div>
        </div>
        <div class="hv-dialog-foot">
          <button type="button" class="hv-btn hv-btn-outline" data-ov-cancel="1">Huỷ bỏ</button>
          <button type="button" id="hv-ov-confirm" class="hv-btn hv-btn-primary">Phê duyệt</button>
        </div>
      `;

      document.body.appendChild(dlg);

      const qrPanel = dlg.querySelector('#hv-ov-qr-panel');
      const pinPanel = dlg.querySelector('#hv-ov-pin-panel');
      const qrScanBtn = dlg.querySelector('#hv-ov-qr-scan');
      const qrInput = dlg.querySelector('#hv-ov-qr-input');
      const qrConfirmBtn = dlg.querySelector('#hv-ov-qr-confirm');
      const dotsEl = dlg.querySelector('#hv-ov-dots');
      const msgEl = dlg.querySelector('#hv-ov-msg');
      const confirmBtn = dlg.querySelector('#hv-ov-confirm');
      const keypadEl = dlg.querySelector('[data-hv-keypad="override"]');
      const tabBtns = Array.from(dlg.querySelectorAll('[data-ov-tab]'));

      const updateDots = (shake = false) => {
        dotsEl.innerHTML = renderPinDotsHtml(pin.length, 6);
        dotsEl.setAttribute('aria-label', `Đã nhập ${pin.length} chữ số`);
        if (shake) {
          dotsEl.classList.remove('is-error');
          void dotsEl.offsetWidth;
          dotsEl.classList.add('is-error');
          setTimeout(() => dotsEl.classList.remove('is-error'), 420);
        }
      };

      const finish = (val) => {
        if (resolved) return;
        resolved = true;
        document.removeEventListener('keydown', onOvKeydown, true);
        if (typeof dlg.close === 'function' && dlg.open) dlg.close();
        dlg.remove();
        resolve(val);
      };

      const doVerifyQr = async (rawToken) => {
        if (busy) return;
        const tok = extractQrToken(rawToken);
        if (!tok) {
          msgEl.textContent = 'Vui lòng quét hoặc dán mã thẻ QR Quản lý hợp lệ.';
          msgEl.hidden = false;
          return;
        }
        busy = true;
        confirmBtn.disabled = true;
        if (qrScanBtn) qrScanBtn.disabled = true;
        if (qrConfirmBtn) qrConfirmBtn.disabled = true;
        msgEl.hidden = true;
        try {
          const res = await post('/api/auth/verify-override', { qr_token: tok }, { skipAuthIntercept: true });
          if (res && res.ok && res.manager) {
            toast(`Đã phê duyệt bởi Quản lý ${res.manager.name || res.manager.staff_code}`, 'success');
            finish({ ok: true, qr_token: tok, override_qr_token: tok, manager: res.manager });
            return;
          }
          throw new HVApiError('Thẻ QR không có quyền Quản lý phê duyệt');
        } catch (err) {
          msgEl.textContent = (err && err.message) || 'Thẻ QR Quản lý không hợp lệ hoặc không đủ quyền';
          msgEl.hidden = false;
        } finally {
          busy = false;
          confirmBtn.disabled = false;
          if (qrScanBtn) qrScanBtn.disabled = false;
          if (qrConfirmBtn) qrConfirmBtn.disabled = false;
        }
      };

      const doVerifyPin = async () => {
        if (busy) return;
        if (pin.length < 4) {
          msgEl.textContent = 'Vui lòng nhập mã PIN Quản lý (4–8 số).';
          msgEl.hidden = false;
          updateDots(true);
          return;
        }
        busy = true;
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Đang kiểm tra…';
        msgEl.hidden = true;
        try {
          const res = await post('/api/auth/verify-override', { pin }, { skipAuthIntercept: true });
          if (res && res.ok && res.manager) {
            toast(`Đã phê duyệt bởi Quản lý ${res.manager.name || res.manager.staff_code}`, 'success');
            finish({ ok: true, pin, manager: res.manager });
            return;
          }
          throw new HVApiError('Mã PIN Quản lý không hợp lệ');
        } catch (err) {
          pin = '';
          updateDots(true);
          msgEl.textContent = (err && err.message) || 'Mã PIN Quản lý không chính xác';
          msgEl.hidden = false;
        } finally {
          busy = false;
          confirmBtn.disabled = false;
          confirmBtn.textContent = 'Phê duyệt';
        }
      };

      const doVerifyActive = () => {
        if (activeTab === 'qr') {
          return doVerifyQr(qrInput ? qrInput.value : '');
        }
        return doVerifyPin();
      };

      tabBtns.forEach((b) => {
        b.addEventListener('click', () => {
          activeTab = b.getAttribute('data-ov-tab') === 'pin' ? 'pin' : 'qr';
          tabBtns.forEach((tb) => {
            const on = tb.getAttribute('data-ov-tab') === activeTab;
            tb.classList.toggle('is-active', on);
            tb.setAttribute('aria-selected', String(on));
          });
          if (qrPanel) qrPanel.hidden = activeTab !== 'qr';
          if (pinPanel) pinPanel.hidden = activeTab !== 'pin';
          msgEl.hidden = true;
        });
      });

      if (qrScanBtn) {
        qrScanBtn.addEventListener('click', () => {
          if (busy) return;
          if (!global.HVQrScanner || typeof global.HVQrScanner.open !== 'function') {
            msgEl.textContent = 'Trình quét camera chưa sẵn sàng — hãy dán mã thẻ QR Quản lý hoặc chuyển sang tab PIN.';
            msgEl.hidden = false;
            return;
          }
          global.HVQrScanner.open({
            purpose: 'employee',
            title: 'Quét thẻ QR Quản lý phê duyệt',
            subtitle: reason,
            onScan: async (scanned) => {
              const tok = extractQrToken(scanned);
              if (qrInput) qrInput.value = tok;
              await doVerifyQr(tok);
            },
          });
        });
      }

      if (qrConfirmBtn) {
        qrConfirmBtn.addEventListener('click', () => doVerifyQr(qrInput ? qrInput.value : ''));
      }

      const onOvKeydown = (e) => {
        if (!dlg.isConnected) return;
        if (global.HVQrScanner && typeof global.HVQrScanner.isOpen === 'function' && global.HVQrScanner.isOpen()) {
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
          return;
        }
        if (e.key === 'Enter') {
          if (activeTab === 'qr' && e.target === qrInput) {
            e.preventDefault();
            e.stopPropagation();
            doVerifyQr(qrInput.value);
            return;
          }
          if (activeTab === 'pin') {
            e.preventDefault();
            e.stopPropagation();
            doVerifyPin();
            return;
          }
        }
        if (activeTab !== 'pin' || e.target === qrInput) return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (/^\d$/.test(e.key)) {
          e.preventDefault();
          e.stopPropagation();
          if (pin.length < 8) {
            pin += e.key;
            msgEl.hidden = true;
            updateDots(false);
          }
        } else if (e.key === 'Backspace') {
          e.preventDefault();
          e.stopPropagation();
          pin = pin.slice(0, -1);
          updateDots(false);
        }
      };

      keypadEl.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-key]');
        if (!btn || busy) return;
        const k = btn.getAttribute('data-key');
        if (k === 'clear') {
          pin = '';
          msgEl.hidden = true;
          updateDots(false);
        } else if (k === 'back') {
          pin = pin.slice(0, -1);
          updateDots(false);
        } else if (/^\d$/.test(k) && pin.length < 8) {
          pin += k;
          msgEl.hidden = true;
          updateDots(false);
        }
      });

      dlg.querySelectorAll('[data-ov-cancel]').forEach((b) => b.addEventListener('click', () => finish(null)));
      confirmBtn.addEventListener('click', doVerifyActive);
      dlg.addEventListener('cancel', (e) => {
        e.preventDefault();
        finish(null);
      });
      document.addEventListener('keydown', onOvKeydown, true);

      if (typeof dlg.showModal === 'function') dlg.showModal();
      else dlg.setAttribute('open', '');
    });
  }

  const auth = {
    ROLE_LABELS,
    roleLabel,
    isOwner,
    isManager,
    getPermissions,
    can,
    applyNavVisibility,
    hasRole,
    getStaff,
    current: getStaff,
    me,
    initDeferredOps,
    isDeferredOpsScreen,
    getCurrentScreen,
    login,
    loginQr,
    logout,
    changePin,
    openChangePinModal,
    requestManagerOverride,
    requireRole,
    requireStepUp,
    renderIdentityPill,
    isAuthModalOpen,
    onChange: onAuthChange,
  };

  const apiExport = {
    HVApiError,
    STATUS_LABELS,
    TABLE_STATUS_LABELS,
    PAYMENT_LABELS,
    ALLERGEN_META,
    ROLE_LABELS,
    auth,
    t,
    requestManagerOverride,
    api,
    get,
    post,
    put,
    patch,
    del,
    connectWS,
    vnd,
    vndNumber,
    parseVnd,
    fold,
    imgSrc,
    isSafeImageUrl,
    dishImageSrc,
    escapeHtml,
    isValidHexColor,
    newIdempotencyKey,
    localIsoDate,
    emvTag,
    crc16Ccitt,
    buildVietQrPayload,
    withButtonLock,
    outbox,
    setNetworkBannerStatus,
    extractModifiers,
    renderItemCustomizationHtml,
    renderAllergenBadgesHtml,
    morphIcon,
    animateEnter,
    setTimezone,
    syncServerTime,
    formatTime,
    formatDateTime,
    elapsedSeconds,
    formatDuration,
    slaLevel,
    startTicker,
    unlockAudio,
    setSoundEnabled,
    isSoundEnabled,
    playChime,
    notifications,
    toast,
  };

  global.HVClient = apiExport;
  global.HV = apiExport;
})(typeof window !== 'undefined' ? window : globalThis);
