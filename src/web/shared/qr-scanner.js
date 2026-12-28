'use strict';

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.HVQrScanner = factory(root);
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (root) {
  const STYLE_ID = 'hv-qr-scanner-style';
  const DIALOG_ID = 'hv-qr-scanner-dialog';

  const VI_DEFAULTS = {
    'scanner.title_table': 'Quét mã QR tại bàn',
    'scanner.title_employee': 'Quét thẻ QR Nhân viên',
    'scanner.subtitle_table': 'Đưa camera vào mã QR đặt trên bàn ăn của bạn',
    'scanner.subtitle_employee': 'Quét thẻ nhân viên mã hoá RSA + AES-256 để xác thực',
    'scanner.cam_starting': 'Đang mở camera…',
    'scanner.cam_unavailable': 'Không thể mở camera trên thiết bị này. Hãy tải ảnh mã QR hoặc nhập/quét bằng đầu đọc USB.',
    'scanner.upload_btn': 'Chọn / Chụp ảnh mã QR',
    'scanner.manual_label': 'Hoặc quét bằng máy đọc USB / dán mã QR',
    'scanner.manual_ph': 'Dán chuỗi HV1:... hoặc URL mã QR…',
    'scanner.manual_submit': 'Xác nhận mã QR',
    'scanner.demo_label': 'Thẻ QR Demo nhanh',
    'scanner.decode_failed': 'Không tìm thấy mã QR hợp lệ trong ảnh.',
    'scanner.wrong_purpose_table': 'Đây là thẻ QR nhân viên — vui lòng quét mã QR trên bàn.',
    'scanner.wrong_purpose_employee': 'Đây là mã QR bàn — vui lòng quét thẻ QR nhân viên.',
    'scanner.camera_ready': 'Camera đang hoạt động — hướng vào mã QR',
    'err.INVALID_QR_TOKEN': 'Mã QR không hợp lệ hoặc đã bị giả mạo.',
    'common.cancel': 'Huỷ bỏ',
    'common.close': 'Đóng',
  };

  function tr(key, fallback) {
    try {
      const i18n = (typeof window !== 'undefined' && window.HVI18n) || (root && root.HVI18n);
      if (i18n && typeof i18n.t === 'function') {
        const res = i18n.t(key, null, fallback || VI_DEFAULTS[key] || key);
        if (res && res !== key) return res;
      }
    } catch (_) {}
    return fallback || VI_DEFAULTS[key] || key;
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // =========================================================================
  // QR Payload Parser & Purpose Validator
  // =========================================================================
  const RE_HV1_BASE45 = /^HV1:[0-9A-Z $%*+\-./:]{380,600}$/;
  const RE_HVB1_B64 = /^HVB1\.[A-Za-z0-9_-]{380,520}$/;
  const RE_RAW_B64 = /^[A-Za-z0-9_-]{400,520}$/;

  function hasDangerousUriScheme(trimmed) {
    const raw = String(trimmed == null ? '' : trimmed);
    const normalized = raw.replace(/^[\u0000-\u0020\u007f]+/, '').replace(/[\u0000-\u001f\u007f]+/g, '');
    if (!/^[a-z][a-z0-9+.-]*:/i.test(normalized)) return false;
    if (/^https?:\/\//i.test(normalized)) return false;
    if (/^HV1:/i.test(normalized)) return false;
    return true;
  }

  function looksLikeTableQrUrl(trimmed) {
    if (/^HV1:/i.test(trimmed) || /^HVB1\./i.test(trimmed)) return false;
    if (hasDangerousUriScheme(trimmed)) return false;
    if (/^https?:\/\//i.test(trimmed)) return true;
    if (/^\/?order(?:\?|$|#)/i.test(trimmed)) return true;
    if (/^[?#]/.test(trimmed) && /(?:^|[?&#])(ban|table|e|q|t|token)=/i.test(trimmed)) return true;
    if (/(?:^|[?&#])(ban|table|e|q|t)=/i.test(trimmed)) return true;
    return false;
  }

  function extractTableUrlParams(trimmed) {
    if (/^HV1:/i.test(trimmed) || /^HVB1\./i.test(trimmed)) return null;
    if (hasDangerousUriScheme(trimmed)) return null;
    let urlObj = null;
    try {
      if (/^https?:\/\//i.test(trimmed)) {
        urlObj = new URL(trimmed);
      } else if (trimmed.startsWith('?')) {
        urlObj = new URL('/order' + trimmed, 'https://hv.local');
      } else if (trimmed.startsWith('#')) {
        urlObj = new URL('/' + trimmed, 'https://hv.local');
      } else if (trimmed.startsWith('/')) {
        urlObj = new URL(trimmed, 'https://hv.local');
      } else if (/^order(?:[?#]|$)/i.test(trimmed)) {
        urlObj = new URL('/' + trimmed, 'https://hv.local');
      } else if (/(?:^|&)(ban|table|e|q|t|token)=/i.test(trimmed)) {
        urlObj = new URL('/order?' + trimmed, 'https://hv.local');
      }
    } catch (_) {
      return null;
    }
    if (!urlObj) return null;

    const sp = urlObj.searchParams;
    let hp = new URLSearchParams();
    if (urlObj.hash && urlObj.hash.includes('?')) {
      hp = new URLSearchParams(urlObj.hash.slice(urlObj.hash.indexOf('?') + 1));
    }

    const pick = (keys) => {
      for (const k of keys) {
        const v1 = sp.get(k);
        if (v1 && v1.trim()) return v1.trim();
        const v2 = hp.get(k);
        if (v2 && v2.trim()) return v2.trim();
      }
      return '';
    };

    const tableCode = pick(['ban', 'table']) || null;
    const encToken = pick(['e', 'q']);
    const legacyToken = pick(['t', 'token']);
    const token = encToken || legacyToken;

    if (!encToken && !legacyToken && !tableCode) return null;

    return {
      tableCode,
      token,
      encToken,
      legacyToken,
      format: encToken
        ? 'table_url_encrypted'
        : (legacyToken ? 'table_url_signed' : 'table_url_ban'),
    };
  }

  function parseQrPayload(rawInput, purpose = 'any') {
    const mode = purpose === 'table' || purpose === 'employee' ? purpose : 'any';
    if (typeof rawInput !== 'string') {
      return { ok: false, code: 'EMPTY_QR', message: tr('err.INVALID_QR_TOKEN') };
    }

    // Strip UTF-8 BOM only
    const noBom = rawInput.replace(/^\uFEFF/, '');
    if (noBom.length > 2048) {
      return { ok: false, code: 'QR_TOO_LONG', message: tr('err.INVALID_QR_TOKEN') };
    }

    // Preserve significant trailing Base45 ASCII space (0x20) for HV1:... payloads,
    // while stripping leading spaces/tabs/newlines and trailing CR/LF/tabs.
    const lineStripped = noBom.replace(/^[ \r\n\t]+/, '').replace(/[\r\n\t]+$/, '');
    if (/[\u0000-\u001f\u007f]/.test(lineStripped)) {
      return { ok: false, code: 'INVALID_QR_TOKEN', message: tr('err.INVALID_QR_TOKEN') };
    }
    const trimmed = lineStripped.trim();
    if (!trimmed) {
      return { ok: false, code: 'EMPTY_QR', message: tr('err.INVALID_QR_TOKEN') };
    }

    // Reject dangerous non-HTTP(S) URI schemes (javascript:, data:, vbscript:, file:, blob:, etc.)
    if (hasDangerousUriScheme(trimmed)) {
      return { ok: false, code: 'INVALID_QR_TOKEN', message: tr('err.INVALID_QR_TOKEN') };
    }

    // Detect Employee QR Badge formats (checking HV1: with preserved trailing ASCII space first)
    const hv1Candidate = lineStripped.startsWith('HV1:') ? lineStripped : null;
    const isHv1 = Boolean(hv1Candidate && RE_HV1_BASE45.test(hv1Candidate));
    const isHvb1 = RE_HVB1_B64.test(trimmed);
    const isRawB64 = RE_RAW_B64.test(trimmed);
    const isExplicitEmployeePrefix = /^HV1:/i.test(trimmed) || /^HVB1\./i.test(trimmed);
    const isTableUrl = looksLikeTableQrUrl(trimmed);

    if (mode === 'employee') {
      if (isTableUrl) {
        return {
          ok: false,
          code: 'WRONG_QR_PURPOSE',
          message: tr('scanner.wrong_purpose_employee'),
        };
      }
      if (isHv1) {
        return {
          ok: true,
          purpose: 'employee',
          raw: hv1Candidate,
          token: hv1Candidate,
          tableCode: null,
          format: 'hv1_base45',
        };
      }
      if (isHvb1) {
        return {
          ok: true,
          purpose: 'employee',
          raw: trimmed,
          token: trimmed,
          tableCode: null,
          format: 'hvb1_b64url',
        };
      }
      if (isRawB64) {
        return {
          ok: true,
          purpose: 'employee',
          raw: trimmed,
          token: trimmed,
          tableCode: null,
          format: 'raw_b64url',
        };
      }
      return { ok: false, code: 'INVALID_QR_TOKEN', message: tr('err.INVALID_QR_TOKEN') };
    }

    if (mode === 'table') {
      if (isHv1 || isHvb1 || isExplicitEmployeePrefix) {
        return {
          ok: false,
          code: 'WRONG_QR_PURPOSE',
          message: tr('scanner.wrong_purpose_table'),
        };
      }
      if (isTableUrl) {
        const extracted = extractTableUrlParams(trimmed);
        if (extracted) {
          return {
            ok: true,
            purpose: 'table',
            raw: trimmed,
            token: extracted.token,
            tableCode: extracted.tableCode,
            format: extracted.format,
          };
        }
        return { ok: false, code: 'INVALID_QR_TOKEN', message: tr('err.INVALID_QR_TOKEN') };
      }
      if (isRawB64) {
        return {
          ok: true,
          purpose: 'table',
          raw: trimmed,
          token: trimmed,
          tableCode: null,
          format: 'raw_b64url',
        };
      }
      return { ok: false, code: 'INVALID_QR_TOKEN', message: tr('err.INVALID_QR_TOKEN') };
    }

    // mode === 'any'
    if (isHv1) {
      return { ok: true, purpose: 'employee', raw: hv1Candidate, token: hv1Candidate, tableCode: null, format: 'hv1_base45' };
    }
    if (isHvb1) {
      return { ok: true, purpose: 'employee', raw: trimmed, token: trimmed, tableCode: null, format: 'hvb1_b64url' };
    }
    if (isTableUrl) {
      const extracted = extractTableUrlParams(trimmed);
      if (extracted) {
        return {
          ok: true,
          purpose: 'table',
          raw: trimmed,
          token: extracted.token,
          tableCode: extracted.tableCode,
          format: extracted.format,
        };
      }
    }
    if (isRawB64) {
      return { ok: true, purpose: 'any', raw: trimmed, token: trimmed, tableCode: null, format: 'raw_b64url' };
    }
    return { ok: false, code: 'INVALID_QR_TOKEN', message: tr('err.INVALID_QR_TOKEN') };
  }

  // =========================================================================
  // Lazy jsQR Loader (Live Server + Offline Preview Factory Support)
  // =========================================================================
  let jsqrPromise = null;

  function ensureJsQr() {
    const win = (typeof window !== 'undefined') ? window : root;
    if (win && typeof win.jsQR === 'function') {
      return Promise.resolve(win.jsQR);
    }
    if (win && win.__HV_FACTORIES__ && typeof win.__HV_FACTORIES__.jsqr === 'function') {
      try {
        win.__HV_FACTORIES__.jsqr();
        if (typeof win.jsQR === 'function') return Promise.resolve(win.jsQR);
      } catch (_) {}
    }
    if (typeof document === 'undefined') return Promise.resolve(null);
    if (jsqrPromise) return jsqrPromise;

    jsqrPromise = new Promise((resolve) => {
      const existing = document.querySelector('script[data-hv-lazy-jsqr]');
      if (existing) {
        if (win && typeof win.jsQR === 'function') {
          resolve(win.jsQR);
          return;
        }
        existing.addEventListener('load', () => resolve(win && typeof win.jsQR === 'function' ? win.jsQR : null), { once: true });
        existing.addEventListener('error', () => { jsqrPromise = null; resolve(null); }, { once: true });
        return;
      }
      const sc = document.createElement('script');
      sc.src = '/shared/jsqr.js';
      sc.async = true;
      sc.dataset.hvLazyJsqr = '1';
      sc.onload = () => resolve(win && typeof win.jsQR === 'function' ? win.jsQR : null);
      sc.onerror = () => { jsqrPromise = null; resolve(null); };
      (document.head || document.documentElement).appendChild(sc);
    });
    return jsqrPromise;
  }

  // =========================================================================
  // Native BarcodeDetector & Image File Decoding
  // =========================================================================
  let cachedBarcodeDetectorPromise = null;

  async function getBarcodeDetector() {
    if (cachedBarcodeDetectorPromise) return cachedBarcodeDetectorPromise;
    cachedBarcodeDetectorPromise = (async () => {
      if (typeof window === 'undefined' || typeof window.BarcodeDetector !== 'function') return null;
      try {
        if (typeof window.BarcodeDetector.getSupportedFormats === 'function') {
          const formats = await window.BarcodeDetector.getSupportedFormats();
          if (!Array.isArray(formats) || !formats.includes('qr_code')) return null;
        }
        return new window.BarcodeDetector({ formats: ['qr_code'] });
      } catch (_) {
        return null;
      }
    })();
    return cachedBarcodeDetectorPromise;
  }

  function drawScaledToCanvas(source, srcW, srcH, maxDim) {
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH, 1));
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    // White backing guarantees crisp contrast for transparent PNG/SVG QR files
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(source, 0, 0, w, h);
    return { canvas, ctx, w, h };
  }

  async function decodeImageFile(file) {
    if (!file || typeof document === 'undefined') return null;

    let bitmap = null;
    let imgEl = null;
    let objectUrl = null;

    try {
      let srcObj = null;
      let srcW = 0;
      let srcH = 0;

      if (typeof createImageBitmap === 'function') {
        try {
          bitmap = await createImageBitmap(file);
          srcObj = bitmap;
          srcW = bitmap.width;
          srcH = bitmap.height;
        } catch (_) {
          bitmap = null;
        }
      }

      if (!srcObj) {
        objectUrl = URL.createObjectURL(file);
        imgEl = await new Promise((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = () => reject(new Error('IMAGE_LOAD_FAILED'));
          im.src = objectUrl;
        });
        srcObj = imgEl;
        srcW = imgEl.naturalWidth || imgEl.width;
        srcH = imgEl.naturalHeight || imgEl.height;
      }

      if (!srcW || !srcH) return null;

      // Try native BarcodeDetector first
      const detector = await getBarcodeDetector();
      if (detector) {
        try {
          const pass1 = drawScaledToCanvas(srcObj, srcW, srcH, 1400);
          const hits = await detector.detect(pass1.canvas);
          if (Array.isArray(hits) && hits[0] && hits[0].rawValue) {
            return hits[0].rawValue;
          }
        } catch (_) {}
      }

      // Fallback to jsQR with explicit inversionAttempts option
      const jsqr = await ensureJsQr();
      if (typeof jsqr !== 'function') return null;

      for (const maxDim of [1400, 800]) {
        const { ctx, w, h } = drawScaledToCanvas(srcObj, srcW, srcH, maxDim);
        const imgData = ctx.getImageData(0, 0, w, h);
        const res = jsqr(imgData.data, w, h, { inversionAttempts: 'attemptBoth' });
        if (res && typeof res.data === 'string' && res.data.length > 0) {
          return res.data;
        }
      }
      return null;
    } catch (_) {
      return null;
    } finally {
      if (bitmap && typeof bitmap.close === 'function') {
        try { bitmap.close(); } catch (_) {}
      }
      if (objectUrl) {
        try { URL.revokeObjectURL(objectUrl); } catch (_) {}
      }
    }
  }

  // =========================================================================
  // Scoped Standalone Styles (works on Storefront + all 5 Ops/Admin screens)
  // =========================================================================
  function injectStylesOnce() {
    if (typeof document === 'undefined' || !document.head) return;
    if (document.getElementById(STYLE_ID)) return;

    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = [
      'dialog.hv-qrs-dlg { width: min(520px, calc(100vw - 24px)); max-height: calc(100dvh - 24px); padding: 0; border: 1px solid var(--hv-line, rgba(15,23,42,.15)); border-radius: 18px; background: var(--hv-surface-1, #ffffff); color: var(--hv-ink, #0f172a); box-shadow: 0 24px 64px rgba(15,23,42,.36); font-family: var(--hv-sans, var(--sans, system-ui, -apple-system, sans-serif)); overflow: hidden; margin: auto; }',
      'dialog.hv-qrs-dlg::backdrop { background: rgba(15,23,42,.62); backdrop-filter: blur(4px); }',
      '.hv-qrs-wrap { display: flex; flex-direction: column; max-height: calc(100dvh - 24px); }',
      '.hv-qrs-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 16px 18px 12px; border-bottom: 1px solid var(--hv-line, #e2e8f0); }',
      '.hv-qrs-title { margin: 0; font-size: 17px; font-weight: 700; line-height: 1.25; }',
      '.hv-qrs-sub { margin: 4px 0 0; font-size: 13px; color: var(--hv-muted, #475569); line-height: 1.4; }',
      '.hv-qrs-close { appearance: none; border: 1px solid var(--hv-line-strong, #cbd5e1); background: var(--hv-surface-2, #f8fafc); color: var(--hv-ink, #0f172a); width: 34px; height: 34px; border-radius: 999px; font-size: 16px; cursor: pointer; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; }',
      '.hv-qrs-close:hover { background: var(--hv-line, #e2e8f0); }',
      '.hv-qrs-body { padding: 14px 18px 18px; overflow-y: auto; display: flex; flex-direction: column; gap: 14px; }',
      '.hv-qrs-stage { position: relative; width: 100%; aspect-ratio: 4 / 3; max-height: 280px; border-radius: 14px; overflow: hidden; background: #0f172a; display: flex; align-items: center; justify-content: center; }',
      '.hv-qrs-stage.is-hidden { display: none; }',
      '.hv-qrs-video { width: 100%; height: 100%; object-fit: cover; display: block; }',
      '.hv-qrs-reticle { position: absolute; width: 172px; height: 172px; border: 2px solid rgba(255,255,255,.82); border-radius: 14px; box-shadow: 0 0 0 9999px rgba(15,23,42,.36); pointer-events: none; }',
      '.hv-qrs-cam-status { position: absolute; left: 10px; right: 10px; bottom: 10px; background: rgba(15,23,42,.74); color: #f8fafc; font-size: 12px; font-weight: 500; padding: 6px 10px; border-radius: 999px; text-align: center; }',
      '.hv-qrs-notice { padding: 10px 12px; border-radius: 10px; font-size: 13px; line-height: 1.45; background: #f8fafc; border: 1px solid #cbd5e1; color: #334155; }',
      '.hv-qrs-notice.is-err { background: #fef2f2; border-color: #fecaca; color: #b91c1c; }',
      '.hv-qrs-notice.is-hidden { display: none; }',
      '.hv-qrs-actions { display: flex; flex-wrap: wrap; gap: 8px; }',
      '.hv-qrs-btn { appearance: none; border: 1px solid var(--hv-line-strong, #cbd5e1); background: var(--hv-surface-2, #f8fafc); color: var(--hv-ink, #0f172a); font: 600 13px/1.2 inherit; padding: 10px 14px; min-height: 40px; border-radius: 10px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; transition: background .15s ease, border-color .15s ease; }',
      '.hv-qrs-btn:hover { background: var(--hv-line, #e2e8f0); }',
      '.hv-qrs-btn-primary { background: var(--hv-primary, #0f766e); border-color: var(--hv-primary, #0f766e); color: #ffffff; }',
      '.hv-qrs-btn-primary:hover { filter: brightness(0.94); background: var(--hv-primary, #0f766e); }',
      '.hv-qrs-file-input { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }',
      '.hv-qrs-manual { display: flex; flex-direction: column; gap: 6px; }',
      '.hv-qrs-label { font-size: 12px; font-weight: 600; color: var(--hv-muted, #475569); }',
      '.hv-qrs-input-row { display: flex; gap: 8px; }',
      '.hv-qrs-input { flex: 1; min-width: 0; min-height: 40px; padding: 8px 12px; border-radius: 10px; border: 1px solid var(--hv-line-strong, #cbd5e1); background: var(--hv-surface-1, #ffffff); color: var(--hv-ink, #0f172a); font: 500 13px/1.2 monospace; }',
      '.hv-qrs-demo { display: flex; flex-direction: column; gap: 8px; padding-top: 8px; border-top: 1px dashed var(--hv-line, #e2e8f0); }',
      '.hv-qrs-demo-grid { display: flex; flex-wrap: wrap; gap: 6px; }',
      '.hv-qrs-demo-chip { appearance: none; border: 1px solid var(--hv-border-teal, #99f6e4); background: var(--hv-primary-soft, #f0fdfa); color: var(--hv-primary, #0f766e); font: 600 12px/1.2 inherit; padding: 7px 10px; border-radius: 8px; cursor: pointer; text-align: left; }',
      '.hv-qrs-demo-chip:hover { filter: brightness(0.96); }',
      '.hv-qrs-foot { display: flex; justify-content: flex-end; gap: 8px; padding: 12px 18px; border-top: 1px solid var(--hv-line, #e2e8f0); background: var(--hv-surface-2, #f8fafc); }',
      'body.night dialog.hv-qrs-dlg, .order-view dialog.hv-qrs-dlg { background: #1e1613; color: #f5ecde; border-color: rgba(239,180,68,.32); }',
      'body.night .hv-qrs-head, body.night .hv-qrs-foot { border-color: rgba(245,236,222,.12); background: #16100e; }',
      'body.night .hv-qrs-sub, body.night .hv-qrs-label { color: rgba(245,236,222,.68); }',
      'body.night .hv-qrs-input { background: #110c0a; color: #f5ecde; border-color: rgba(245,236,222,.22); }',
      'body.night .hv-qrs-btn { background: rgba(255,255,255,.08); color: #f5ecde; border-color: rgba(245,236,222,.18); }',
      'body.night .hv-qrs-btn-primary { background: #efb444; border-color: #efb444; color: #2a1a06; }',
    ].join('\n');
    document.head.appendChild(style);
  }

  // =========================================================================
  // Active Scanner Modal Controller
  // =========================================================================
  let activeSession = null;

  function isOpen() {
    return Boolean(activeSession && !activeSession.closed);
  }

  function close() {
    if (activeSession && typeof activeSession.close === 'function') {
      activeSession.close();
    }
  }

  function open(options = {}) {
    if (typeof document === 'undefined') {
      const p = Promise.resolve(null);
      return {
        close: () => {},
        dialog: null,
        promise: p,
        then: p.then.bind(p),
        catch: p.catch.bind(p),
        finally: p.finally.bind(p),
      };
    }

    // Ensure only one scanner dialog exists at a time
    close();
    injectStylesOnce();

    const stale = document.getElementById(DIALOG_ID);
    if (stale) {
      try { if (stale.open) stale.close(); } catch (_) {}
      stale.remove();
    }

    const purpose = options.purpose === 'employee' || options.purpose === 'any' ? options.purpose : 'table';
    const allowDemoCards = Boolean(options.allowDemoCards && Array.isArray(options.demoCards) && options.demoCards.length > 0);
    const demoCards = allowDemoCards ? options.demoCards.slice() : [];
    const preferCamera = options.preferCamera !== false;
    const title = options.title || (purpose === 'employee' ? tr('scanner.title_employee') : tr('scanner.title_table'));
    const subtitle = options.subtitle || (purpose === 'employee' ? tr('scanner.subtitle_employee') : tr('scanner.subtitle_table'));

    const dlg = document.createElement('dialog');
    dlg.id = DIALOG_ID;
    dlg.className = 'hv-qrs-dlg';
    dlg.setAttribute('tabindex', '-1');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('aria-label', title);

    const demoHtml = allowDemoCards
      ? `<div class="hv-qrs-demo">
          <div class="hv-qrs-label">${escapeHtml(tr('scanner.demo_label'))}</div>
          <div class="hv-qrs-demo-grid">
            ${demoCards.map((c, idx) => (
              `<button type="button" class="hv-qrs-demo-chip" data-qrs-demo-idx="${idx}">${escapeHtml(c.label || c.code || ('Demo #' + (idx + 1)))}${c.sublabel ? ' · ' + escapeHtml(c.sublabel) : ''}</button>`
            )).join('')}
          </div>
        </div>`
      : '';

    dlg.innerHTML = [
      '<div class="hv-qrs-wrap">',
      '  <div class="hv-qrs-head">',
      '    <div>',
      `      <h2 class="hv-qrs-title">${escapeHtml(title)}</h2>`,
      `      <p class="hv-qrs-sub">${escapeHtml(subtitle)}</p>`,
      '    </div>',
      `    <button type="button" class="hv-qrs-close" data-qrs-close aria-label="${escapeHtml(tr('common.close'))}">✕</button>`,
      '  </div>',
      '  <div class="hv-qrs-body">',
      '    <div class="hv-qrs-stage" data-qrs-stage>',
      '      <video class="hv-qrs-video" data-qrs-video playsinline muted autoplay></video>',
      '      <div class="hv-qrs-reticle" aria-hidden="true"></div>',
      `      <div class="hv-qrs-cam-status" data-qrs-cam-status>${escapeHtml(tr('scanner.cam_starting'))}</div>`,
      '    </div>',
      '    <div class="hv-qrs-notice is-hidden" data-qrs-notice role="status" aria-live="polite"></div>',
      '    <div class="hv-qrs-actions">',
      `      <button type="button" class="hv-qrs-btn" data-qrs-upload-btn>📷 ${escapeHtml(tr('scanner.upload_btn'))}</button>`,
      '      <input type="file" accept="image/*" capture="environment" class="hv-qrs-file-input" data-qrs-file-input />',
      '    </div>',
      '    <div class="hv-qrs-manual">',
      `      <label class="hv-qrs-label" for="hv-qrs-manual-input">${escapeHtml(tr('scanner.manual_label'))}</label>`,
      '      <div class="hv-qrs-input-row">',
      `        <input id="hv-qrs-manual-input" type="text" class="hv-qrs-input" autocomplete="off" spellcheck="false" placeholder="${escapeHtml(tr('scanner.manual_ph'))}" />`,
      `        <button type="button" class="hv-qrs-btn hv-qrs-btn-primary" data-qrs-manual-btn>${escapeHtml(tr('scanner.manual_submit'))}</button>`,
      '      </div>',
      '    </div>',
      demoHtml,
      '  </div>',
      '  <div class="hv-qrs-foot">',
      `    <button type="button" class="hv-qrs-btn" data-qrs-cancel>${escapeHtml(tr('common.cancel'))}</button>`,
      '  </div>',
      '</div>',
    ].join('\n');

    document.body.appendChild(dlg);

    const stageEl = dlg.querySelector('[data-qrs-stage]');
    const videoEl = dlg.querySelector('[data-qrs-video]');
    const camStatusEl = dlg.querySelector('[data-qrs-cam-status]');
    const noticeEl = dlg.querySelector('[data-qrs-notice]');
    const uploadBtn = dlg.querySelector('[data-qrs-upload-btn]');
    const fileInput = dlg.querySelector('[data-qrs-file-input]');
    const manualInput = dlg.querySelector('#hv-qrs-manual-input');
    const manualBtn = dlg.querySelector('[data-qrs-manual-btn]');
    const closeBtn = dlg.querySelector('[data-qrs-close]');
    const cancelBtn = dlg.querySelector('[data-qrs-cancel]');

    let resolvePromise;
    const promise = new Promise((resolve) => { resolvePromise = resolve; });

    let closed = false;
    let processingScan = false;
    let mediaStream = null;
    let rafId = 0;
    let lastDecodeTs = 0;
    let frameCounter = 0;
    let scanCanvas = null;
    let scanCtx = null;

    // USB/BT HID Keyboard-Wedge state
    let hidBuf = '';
    let hidLastTs = 0;
    let hidResetTimer = null;

    function showNotice(msg, isError) {
      if (!noticeEl) return;
      noticeEl.textContent = msg;
      noticeEl.classList.remove('is-hidden');
      noticeEl.classList.toggle('is-err', Boolean(isError));
    }

    function clearNotice() {
      if (!noticeEl) return;
      noticeEl.textContent = '';
      noticeEl.classList.add('is-hidden');
      noticeEl.classList.remove('is-err');
    }

    function stopMediaTracks(stream) {
      if (!stream || typeof stream.getTracks !== 'function') return;
      for (const track of stream.getTracks()) {
        try { track.stop(); } catch (_) {}
      }
    }

    function cleanup(result, wasCancelled) {
      if (closed) return;
      closed = true;
      if (activeSession && activeSession.dialog === dlg) {
        activeSession = null;
      }

      if (rafId) {
        try { cancelAnimationFrame(rafId); } catch (_) {}
        rafId = 0;
      }
      if (hidResetTimer) {
        clearTimeout(hidResetTimer);
        hidResetTimer = null;
      }
      if (mediaStream) {
        stopMediaTracks(mediaStream);
        mediaStream = null;
      }
      if (videoEl) {
        try { videoEl.pause(); } catch (_) {}
        try { videoEl.srcObject = null; } catch (_) {}
      }

      document.removeEventListener('keydown', onDocKeydown, true);
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', onPageHide);
      }

      try {
        if (typeof dlg.close === 'function' && dlg.open) dlg.close();
      } catch (_) {}
      try { dlg.remove(); } catch (_) {}

      if (wasCancelled && typeof options.onCancel === 'function') {
        try { options.onCancel(); } catch (_) {}
      }
      resolvePromise(result !== undefined ? result : null);
    }

    async function handleDecoded(rawText, source) {
      if (closed || processingScan) return;
      processingScan = true;
      clearNotice();

      try {
        const parsed = parseQrPayload(rawText, purpose);
        if (!parsed.ok) {
          showNotice(parsed.message || tr('err.INVALID_QR_TOKEN'), true);
          return;
        }
        parsed.source = source || 'manual';

        if (typeof options.onScan === 'function') {
          try {
            const verdict = await options.onScan(parsed);
            if (verdict === false) {
              showNotice(tr('err.INVALID_QR_TOKEN'), true);
              return;
            }
          } catch (err) {
            showNotice((err && err.message) || tr('err.INVALID_QR_TOKEN'), true);
            return;
          }
        }
        cleanup(parsed, false);
      } finally {
        processingScan = false;
      }
    }

    function isEditableTarget(el) {
      if (!el) return false;
      const tag = (el.tagName || '').toUpperCase();
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
    }

    function onDocKeydown(e) {
      if (closed) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        cleanup(null, true);
        return;
      }

      // Never intercept printable keys while focused inside a text input
      if (isEditableTarget(document.activeElement) || isEditableTarget(e.target)) {
        return;
      }

      const now = Date.now();
      if ((e.key === 'Enter' || e.key === 'Tab') && hidBuf.length >= 16) {
        e.preventDefault();
        e.stopPropagation();
        const captured = hidBuf;
        hidBuf = '';
        if (hidResetTimer) { clearTimeout(hidResetTimer); hidResetTimer = null; }
        handleDecoded(captured, 'hid');
        return;
      }

      if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const inActiveBurst = hidBuf.length >= 1 && hidLastTs && (now - hidLastTs) <= 80;
        if (inActiveBurst && (e.key === ' ' || hidBuf.length >= 2)) {
          e.preventDefault();
          e.stopPropagation();
        }
        if (hidLastTs && (now - hidLastTs) > 80) {
          hidBuf = '';
        }
        hidBuf += e.key;
        hidLastTs = now;
        if (hidResetTimer) clearTimeout(hidResetTimer);
        hidResetTimer = setTimeout(() => { hidBuf = ''; hidLastTs = 0; }, 250);
      }
    }

    function onPageHide() {
      cleanup(null, true);
    }

    // Event bindings
    document.addEventListener('keydown', onDocKeydown, true);
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', onPageHide);
      if (typeof window.__HV_REGISTER_DISPOSE__ === 'function') {
        try { window.__HV_REGISTER_DISPOSE__(() => cleanup(null, false)); } catch (_) {}
      }
    }

    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      cleanup(null, true);
    });

    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) {
        cleanup(null, true);
      }
    });

    dlg.addEventListener('paste', (e) => {
      if (isEditableTarget(e.target)) return;
      const text = e.clipboardData && e.clipboardData.getData('text');
      if (text && text.trim()) {
        e.preventDefault();
        handleDecoded(text, 'paste');
      }
    });

    if (closeBtn) closeBtn.addEventListener('click', () => cleanup(null, true));
    if (cancelBtn) cancelBtn.addEventListener('click', () => cleanup(null, true));

    if (uploadBtn && fileInput) {
      uploadBtn.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        fileInput.value = '';
        if (!file) return;
        clearNotice();
        const decoded = await decodeImageFile(file);
        if (!decoded) {
          showNotice(tr('scanner.decode_failed'), true);
          return;
        }
        await handleDecoded(decoded, 'image');
      });
    }

    if (manualBtn && manualInput) {
      const submitManual = () => {
        const val = manualInput.value;
        if (!val || !val.trim()) return;
        handleDecoded(val, 'manual');
      };
      manualBtn.addEventListener('click', submitManual);
      manualInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitManual();
        }
      });
    }

    if (allowDemoCards) {
      dlg.querySelectorAll('[data-qrs-demo-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-qrs-demo-idx'));
          const card = demoCards[idx];
          if (card && card.token) {
            handleDecoded(card.token, 'demo');
          }
        });
      });
    }

    // Show modal and focus dialog container so initial focus does not sit on the close button
    try {
      if (typeof dlg.showModal === 'function') dlg.showModal();
      else dlg.setAttribute('open', '');
    } catch (_) {
      dlg.setAttribute('open', '');
    }
    if (typeof dlg.focus === 'function') {
      try { dlg.focus(); } catch (_) {}
    }

    // Start live camera scanning (gracefully degrades if unavailable)
    async function startCamera() {
      if (!preferCamera || typeof navigator === 'undefined' || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        if (stageEl) stageEl.classList.add('is-hidden');
        showNotice(tr('scanner.cam_unavailable'), false);
        return;
      }

      let stream = null;
      try {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: false,
          });
        } catch (err) {
          if (err && err.name === 'OverconstrainedError') {
            stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          } else {
            throw err;
          }
        }
      } catch (_) {
        if (!closed) {
          if (stageEl) stageEl.classList.add('is-hidden');
          showNotice(tr('scanner.cam_unavailable'), false);
        }
        return;
      }

      // Critical race guard: if modal closed while getUserMedia was pending, immediately stop tracks!
      if (closed) {
        stopMediaTracks(stream);
        return;
      }

      mediaStream = stream;
      videoEl.srcObject = stream;
      try { await videoEl.play(); } catch (_) {}

      if (closed) {
        stopMediaTracks(stream);
        return;
      }

      if (camStatusEl) camStatusEl.textContent = tr('scanner.camera_ready');

      const detector = await getBarcodeDetector();
      const jsqr = detector ? null : await ensureJsQr();

      if (closed) return;

      const tick = async (ts) => {
        if (closed) return;
        rafId = requestAnimationFrame(tick);

        if (processingScan || !videoEl || videoEl.readyState < 2) return;
        if (ts - lastDecodeTs < 90) return;
        lastDecodeTs = ts;
        frameCounter++;

        try {
          if (detector) {
            const codes = await detector.detect(videoEl);
            if (!closed && Array.isArray(codes) && codes[0] && codes[0].rawValue) {
              await handleDecoded(codes[0].rawValue, 'camera');
            }
            return;
          }

          if (typeof jsqr === 'function') {
            const vw = videoEl.videoWidth || 640;
            const vh = videoEl.videoHeight || 480;
            const scale = Math.min(1, 720 / Math.max(vw, vh, 1));
            const cw = Math.max(1, Math.round(vw * scale));
            const ch = Math.max(1, Math.round(vh * scale));
            if (!scanCanvas) {
              scanCanvas = document.createElement('canvas');
              scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });
            }
            if (scanCanvas.width !== cw || scanCanvas.height !== ch) {
              scanCanvas.width = cw;
              scanCanvas.height = ch;
            }
            scanCtx.drawImage(videoEl, 0, 0, cw, ch);
            const frame = scanCtx.getImageData(0, 0, cw, ch);
            // Always pass 'attemptBoth' so vendored jsQR's module-global defaultOptions.inversionAttempts is never mutated
            const hit = jsqr(frame.data, cw, ch, { inversionAttempts: 'attemptBoth' });
            if (!closed && hit && typeof hit.data === 'string' && hit.data.length > 0) {
              await handleDecoded(hit.data, 'camera');
            }
          }
        } catch (_) {}
      };

      rafId = requestAnimationFrame(tick);
    }

    startCamera();

    const handle = {
      get closed() { return closed; },
      dialog: dlg,
      close: () => cleanup(null, false),
      promise,
      then: promise.then.bind(promise),
      catch: promise.catch.bind(promise),
      finally: promise.finally.bind(promise),
    };
    activeSession = handle;
    return handle;
  }

  return {
    open,
    close,
    isOpen,
    parseQrPayload,
    parsePayload: parseQrPayload,
    ensureJsQr,
    ensureJsQR: ensureJsQr,
    decodeImageFile,
  };
});
