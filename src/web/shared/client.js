/* ==========================================================================
   Hương Việt — Operational Browser SDK (shared/client.js)
   Exposes window.HVClient for /kitchen, /hall, /pos, and /admin
   ========================================================================== */
(function (global) {
  'use strict';

  const BACKOFF_STEPS = [500, 1000, 2000, 5000];
  const SOUND_STORAGE_KEY = 'hv-ops-sound';

  let currentTimezone = 'Asia/Ho_Chi_Minh';
  let serverOffsetMs = 0;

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
        signal: options.signal || (controller ? controller.signal : undefined),
        cache: 'no-store',
      });
    } catch (netErr) {
      if (timer) clearTimeout(timer);
      const isTimeout = netErr && netErr.name === 'AbortError';
      throw new HVApiError(
        isTimeout
          ? 'Yêu cầu quá thời gian phản hồi, vui lòng thử lại'
          : 'Không thể kết nối tới máy chủ Hương Việt',
        { status: 0, code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR' }
      );
    } finally {
      if (timer) clearTimeout(timer);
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
      const msg =
        (data && typeof data === 'object' && data.error) ||
        `Yêu cầu thất bại (HTTP ${res.status})`;
      throw new HVApiError(msg, {
        status: res.status,
        code: (data && typeof data === 'object' && data.code) || `HTTP_${res.status}`,
        details: (data && typeof data === 'object' && data.details) || null,
        data,
      });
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

  function del(path, bodyOrOptions = {}) {
    const isOpts =
      bodyOrOptions &&
      typeof bodyOrOptions === 'object' &&
      ('params' in bodyOrOptions ||
        'query' in bodyOrOptions ||
        'headers' in bodyOrOptions ||
        'body' in bodyOrOptions ||
        'signal' in bodyOrOptions ||
        'timeoutMs' in bodyOrOptions);
    if (isOpts) {
      return api(path, Object.assign({}, bodyOrOptions, { method: 'DELETE' }));
    }
    const hasBody =
      bodyOrOptions && typeof bodyOrOptions === 'object' && Object.keys(bodyOrOptions).length > 0;
    return api(path, { method: 'DELETE', body: hasBody ? bodyOrOptions : undefined });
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
    const url = options.url || `${proto}//${host}/ws`;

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
      if (typeof options.onStatusChange === 'function') {
        try {
          options.onStatusChange(nextStatus, { attempt, hasConnectedOnce });
        } catch (_) {}
      }
    }

    function emit(type, envelope) {
      const set = listeners.get(type);
      if (set) {
        for (const fn of set) {
          try {
            fn(envelope.payload, envelope);
          } catch (_) {}
        }
      }
      const wildcard = listeners.get('*');
      if (wildcard) {
        for (const fn of wildcard) {
          try {
            fn(envelope);
          } catch (_) {}
        }
      }
    }

    function scheduleReconnect() {
      if (manuallyClosed || reconnectTimer) return;
      const delay = BACKOFF_STEPS[Math.min(attempt, BACKOFF_STEPS.length - 1)];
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
          } catch (_) {}
        }
        if (isReconnect && typeof options.onReconnect === 'function') {
          try {
            options.onReconnect();
          } catch (_) {}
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
          } catch (_) {}
        }
        if (options.handlers && typeof options.handlers === 'object') {
          const h = options.handlers[envelope.type];
          if (typeof h === 'function') {
            try {
              h(envelope.payload, envelope);
            } catch (_) {}
          }
          if (typeof options.handlers['*'] === 'function') {
            try {
              options.handlers['*'](envelope);
            } catch (_) {}
          }
        }
        emit(envelope.type, envelope);
      };

      ws.onerror = () => {
        // Handled cleanly in onclose without polluting console.error
      };

      ws.onclose = () => {
        ws = null;
        if (manuallyClosed) {
          setStatus('offline');
          return;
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
    if (typeof global.__HV_REGISTER_DISPOSE__ === 'function') {
      try {
        global.__HV_REGISTER_DISPOSE__(() => handle.close());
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

  function imgSrc(key) {
    if (!key) return '/images/pho_bo.webp';
    const s = String(key).trim();
    if (global.IMG && global.IMG[s]) return global.IMG[s];
    if (/^(https?:|data:|\/)/i.test(s)) return s;
    if (s.startsWith('images/')) return '/' + s;
    if (/\.(webp|png|jpe?g|svg|gif)$/i.test(s)) return '/images/' + s;
    return `/images/${s}.webp`;
  }

  function isSafeImageUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const s = url.trim();
    if (!s) return false;
    if (/^data:image\/(webp|png|jpeg|jpg);base64,[a-z0-9+/=\s]+$/i.test(s)) return true;
    if (/^\/images\/[^\s<>"']+$/i.test(s)) return true;
    if (/^https?:\/\/[^\s<>"']+$/i.test(s)) return true;
    return false;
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
      return audioCtx.state === 'running';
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
    warn: [
      { freq: 330.0, start: 0, dur: 0.12, type: 'triangle', gain: 0.16 },
      { freq: 246.94, start: 0.13, dur: 0.20, type: 'triangle', gain: 0.16 },
    ],
  };

  function playChime(kind = 'order') {
    if (!soundEnabled) return false;
    const Ctx = global.AudioContext || global.webkitAudioContext;
    if (!Ctx) return false;
    try {
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
        if (audioCtx.state !== 'running') return false;
      }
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

  const apiExport = {
    HVApiError,
    STATUS_LABELS,
    TABLE_STATUS_LABELS,
    PAYMENT_LABELS,
    ALLERGEN_META,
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
    toast,
  };

  global.HVClient = apiExport;
  global.HV = apiExport;
})(typeof window !== 'undefined' ? window : globalThis);
