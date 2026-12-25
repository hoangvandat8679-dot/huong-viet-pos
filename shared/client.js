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

    return {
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
    return () => clearInterval(id);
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
    if (typeof typeOrOpts === 'string') {
      type = typeOrOpts;
    } else if (typeOrOpts && typeof typeOrOpts === 'object') {
      type = typeOrOpts.type || 'info';
      if (duration === undefined) duration = typeOrOpts.duration;
    }
    if (type === 'warning') type = 'warn';
    if (type === 'danger') type = 'error';

    const ttl =
      Number(duration) > 0
        ? Number(duration)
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

  function renderItemCustomizationHtml(item, order) {
    if (!item) return '';
    const mods = extractModifiers(item);
    const roundOrOrderNote = String(item.round_note || (order && order.note) || '').trim();

    if (mods.length > 0) {
      const pills = mods
        .map((m) => {
          const label = String(m.label || '').trim();
          if (!label) return '';
          const price = Number(m.price) || 0;
          if (m.kind === 'topping') {
            const pTag = price > 0 ? ` (+${Math.round(price / 1000)}k)` : ' (Miễn phí)';
            return `<span class="hv-mod-pill is-top">➕ ${escapeHtml(label + pTag)}</span>`;
          }
          const isExcl = /^(không|ít|đổi)\b/i.test(label);
          const icon = isExcl ? '🚫 ' : '✨ ';
          return `<span class="hv-mod-pill ${isExcl ? 'is-excl' : 'is-pref'}">${icon}${escapeHtml(label)}</span>`;
        })
        .filter(Boolean)
        .join('');

      const customNote = String(item.custom_note || '').trim();
      const extraNotes = [customNote, roundOrOrderNote && roundOrOrderNote !== customNote ? roundOrOrderNote : '']
        .filter(Boolean)
        .join(' · ');

      return (
        (pills ? `<div class="hv-mods-wrap">${pills}</div>` : '') +
        (extraNotes ? `<div class="hv-note-callout">📝 Ghi chú: ${escapeHtml(extraNotes)}</div>` : '')
      );
    }

    const n1 = String(item.note || '').trim();
    const combined = n1 && roundOrOrderNote && n1 !== roundOrOrderNote
      ? `${n1} (${roundOrOrderNote})`
      : n1 || roundOrOrderNote;
    return combined ? `<div class="hv-note-callout">Ghi chú: ${escapeHtml(combined)}</div>` : '';
  }

  const PAYMENT_LABELS = Object.freeze({
    cash: 'Tiền mặt',
    transfer: 'Chuyển khoản',
    card: 'Thẻ ngân hàng',
  });

  global.HVClient = {
    HVApiError,
    STATUS_LABELS,
    TABLE_STATUS_LABELS,
    PAYMENT_LABELS,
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
    escapeHtml,
    extractModifiers,
    renderItemCustomizationHtml,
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
})(typeof window !== 'undefined' ? window : globalThis);
