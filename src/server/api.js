'use strict';

/* ==========================================================================
   Hương Việt — Complete REST API Router (src/server/api.js)
   Atomic transactions · Post-commit WebSocket broadcasts · Integer-VND math
   ========================================================================== */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  getBusinessClock,
  calcOrderTotals,
  calcAttendanceMinutes,
  DEMO_STAFF_PINS,
  inferDishStationId,
  normalizeTableCode,
  foldVi,
  MAX_VND,
  MAX_ORDER_VND,
  MAX_CASH_VND,
  MAX_ITEMS_PER_REQUEST,
  MAX_LINES_PER_ORDER,
  MIN_SORT_ORDER,
  MAX_SORT_ORDER,
} = require('./db');
const Modifiers = require('./modifiers');
const security = require('./security');
const i18nPack = require('../shared/i18n-pack');
const { createLocalAiTranslator, SUPPORTED_LANGS } = require('./ai-translator');
const {
  SESSION_COOKIE_NAME,
  GUEST_SESSION_COOKIE_NAME,
  DEFAULT_GUEST_SESSION_MAX_AGE_SEC,
  isValidPin,
  hashPin,
  verifyPin,
  hashPinAsync,
  verifyPinAsync,
  findUnsafeJsonKey,
  generateSessionToken,
  hashToken,
  parseCookies,
  buildSessionCookie,
  buildClearSessionCookie,
  buildGuestSessionCookie,
  buildClearGuestSessionCookie,
  isRequestHttps,
  getClientIp,
  createRateLimiter,
  isSafeSameOrigin,
  hasRole,
} = security;

const VALID_LANGS = new Set(Array.isArray(SUPPORTED_LANGS) ? SUPPORTED_LANGS : ['vi', 'en', 'zh', 'ja', 'ko']);
const VALID_SCREEN_LANGS = new Set(['inherit', 'vi', 'en', 'zh', 'ja', 'ko']);
const SCREEN_LANG_KEYS = Object.freeze([
  ['storefront', 'lang_screen_storefront'],
  ['order', 'lang_screen_order'],
  ['clock', 'lang_screen_clock'],
  ['kitchen', 'lang_screen_kitchen'],
  ['hall', 'lang_screen_hall'],
  ['pos', 'lang_screen_pos'],
  ['admin', 'lang_screen_admin'],
]);

function isWeakSequentialPin(pin) {
  const s = String(pin || '');
  if (/^(\d)\1+$/.test(s)) return true;
  return false;
}

class ApiError extends Error {
  constructor(status, code, message, details = {}, headers = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.headers = headers || {};
    this.expose = true;
  }
}

function assertOrderTotalsWithinBounds(totals, { checkLineCount = true } = {}) {
  if (checkLineCount && totals.line_count > MAX_LINES_PER_ORDER) {
    throw new ApiError(
      400,
      'TOO_MANY_ORDER_LINES',
      `Tổng số dòng món đang mở của đơn hàng không được vượt quá ${MAX_LINES_PER_ORDER} dòng`
    );
  }
  if (
    !Number.isSafeInteger(totals.subtotal) ||
    !Number.isSafeInteger(totals.grand_total) ||
    totals.subtotal < 0 ||
    totals.grand_total < 0 ||
    totals.subtotal > MAX_ORDER_VND ||
    totals.grand_total > MAX_ORDER_VND
  ) {
    throw new ApiError(
      400,
      'ORDER_TOTAL_EXCEEDED',
      'Tổng giá trị đơn hàng vượt quá hạn mức an toàn cho phép'
    );
  }
}

function toFiniteNumber(val) {
  if (val === null || val === undefined || typeof val === 'boolean' || typeof val === 'object') {
    return NaN;
  }
  if (typeof val === 'string' && val.trim() === '') {
    return NaN;
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : NaN;
}

function clampNum(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function parseSortOrder(rawVal) {
  const raw = toFiniteNumber(rawVal);
  if (!Number.isFinite(raw)) {
    throw new ApiError(400, 'INVALID_SORT_ORDER', 'Thứ tự sắp xếp không hợp lệ');
  }
  return Math.min(MAX_SORT_ORDER, Math.max(MIN_SORT_ORDER, Math.round(raw)));
}

function daysInMonth(year, month1Based) {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function isValidIsoDate(str) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(String(str || ''));
  if (!m) return false;
  const y = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  const d = parseInt(m[3], 10);
  return d >= 1 && d <= daysInMonth(y, mo);
}

function isValidIsoMonth(str) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(str || ''));
}

function isValidIsoYear(str) {
  return /^\d{4}$/.test(String(str || ''));
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, err) {
  if (err instanceof ApiError) {
    const details = err.details || {};
    const body = {
      ok: false,
      error: err.message,
      code: err.code,
      details,
    };
    if (details.attemptsLeft !== undefined) body.attemptsLeft = details.attemptsLeft;
    if (details.retryAfterSec !== undefined) body.retryAfterSec = details.retryAfterSec;
    return sendJson(res, err.status, body, err.headers || {});
  }
  console.error('[Hương Việt API 500]', err);
  return sendJson(res, 500, {
    ok: false,
    error: 'Lỗi máy chủ nội bộ, vui lòng thử lại.',
    code: 'INTERNAL_ERROR',
    details: {},
  });
}

const MENU_JSON_BODY_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB for custom dish image uploads
const MAX_IMAGE_DATA_URL_LEN = 1_258_291; // ~1.2 MiB encoded data URI string
const MAX_IMAGE_HTTP_URL_LEN = 2048;

function validateMenuImageUrl(raw) {
  if (raw === null) return null;
  if (typeof raw !== 'string') {
    throw new ApiError(400, 'INVALID_IMAGE_URL', 'Đường dẫn ảnh món ăn phải là chuỗi hoặc null');
  }
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new ApiError(400, 'INVALID_IMAGE_URL', 'Đường dẫn ảnh chứa ký tự không hợp lệ');
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:')) {
    if (trimmed.length > MAX_IMAGE_DATA_URL_LEN) {
      throw new ApiError(
        400,
        'IMAGE_URL_TOO_LARGE',
        'Ảnh tải lên vượt quá giới hạn dung lượng (~1.2MB sau mã hóa)'
      );
    }
    const mData = /^data:image\/(webp|png|jpeg|jpg);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(trimmed);
    if (!mData) {
      throw new ApiError(
        400,
        'INVALID_IMAGE_URL',
        'Chỉ chấp nhận ảnh data URI định dạng webp, png, jpeg hoặc jpg (base64 hợp lệ)'
      );
    }
    if (mData[2].length % 4 === 1) {
      throw new ApiError(400, 'INVALID_IMAGE_URL', 'Dữ liệu ảnh base64 không hợp lệ');
    }
    return trimmed;
  }

  if (trimmed.startsWith('/images/')) {
    if (
      trimmed.length > MAX_IMAGE_HTTP_URL_LEN ||
      trimmed.includes('..') ||
      trimmed.includes('\\') ||
      /[\s"'<>]/.test(trimmed)
    ) {
      throw new ApiError(400, 'INVALID_IMAGE_URL', 'Đường dẫn ảnh nội bộ /images/... không hợp lệ');
    }
    return trimmed;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    if (trimmed.length > MAX_IMAGE_HTTP_URL_LEN || /[\s"'<>]/.test(trimmed)) {
      throw new ApiError(400, 'INVALID_IMAGE_URL', 'URL ảnh http(s):// không hợp lệ');
    }
    try {
      const parsed = new URL(trimmed);
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
        throw new Error('Bad URL');
      }
    } catch (_) {
      throw new ApiError(400, 'INVALID_IMAGE_URL', 'URL ảnh http(s):// không hợp lệ');
    }
    return trimmed;
  }

  throw new ApiError(
    400,
    'INVALID_IMAGE_URL',
    'Đường dẫn ảnh không hợp lệ (chỉ hỗ trợ data:image/(webp|png|jpeg|jpg);base64,..., /images/..., http:// hoặc https://)'
  );
}

function formatStoreSettings(raw = {}) {
  const s = raw || {};
  const vatNum = Number.isFinite(Number(s.default_vat_rate)) ? Number(s.default_vat_rate) : 8;
  const svcNum = Number.isFinite(Number(s.default_service_rate)) ? Number(s.default_service_rate) : 0;
  return {
    qr_base_url: String(s.qr_base_url ?? ''),
    restaurant_name: String(s.restaurant_name ?? 'NHÀ HÀNG HƯƠNG VIỆT'),
    restaurant_address: String(s.restaurant_address ?? ''),
    restaurant_phone: String(s.restaurant_phone ?? ''),
    default_vat_rate: String(vatNum),
    default_service_rate: String(svcNum),
    timezone: String(s.timezone ?? 'Asia/Ho_Chi_Minh'),
    // Wave-3 canonical store_settings keys
    store_name: String(s.restaurant_name ?? 'NHÀ HÀNG HƯƠNG VIỆT'),
    address: String(s.restaurant_address ?? ''),
    phone: String(s.restaurant_phone ?? ''),
    wifi_name: String(s.wifi_name ?? ''),
    wifi_pass: String(s.wifi_pass ?? ''),
    vat_percent: vatNum,
    service_charge_percent: svcNum,
    receipt_footer: String(s.receipt_footer ?? ''),
    bank_bin: String(s.bank_bin ?? ''),
    bank_name: String(s.bank_name ?? ''),
    bank_account: String(s.bank_account ?? ''),
    bank_holder: String(s.bank_holder ?? ''),
    // Wave-6 + M3 QR security & cash drawer hardware settings
    qr_security_mode: ['rsa_aes256', 'signed', 'approval_queue', 'open_demo'].includes(String(s.qr_security_mode || 'rsa_aes256'))
      ? String(s.qr_security_mode || 'rsa_aes256')
      : 'rsa_aes256',
    qr_rotation_interval_sec: Number.isFinite(Number(s.qr_rotation_interval_sec))
      ? Math.max(60, Math.min(3600, Math.round(Number(s.qr_rotation_interval_sec))))
      : 900,
    qr_rotation_grace_sec:
      s.qr_rotation_grace_sec !== undefined && s.qr_rotation_grace_sec !== null && String(s.qr_rotation_grace_sec).trim() !== '' && Number.isFinite(Number(s.qr_rotation_grace_sec))
        ? Math.max(0, Math.min(1800, Math.round(Number(s.qr_rotation_grace_sec))))
        : 180,
    qr_guest_session_ttl_sec: Number.isFinite(Number(s.qr_guest_session_ttl_sec))
      ? Math.max(60, Math.min(86400, Math.round(Number(s.qr_guest_session_ttl_sec))))
      : DEFAULT_GUEST_SESSION_MAX_AGE_SEC,
    // Multi-language settings (VI/EN/ZH/JA/KO)
    lang_global: VALID_LANGS.has(String(s.lang_global || 'vi').trim().toLowerCase())
      ? String(s.lang_global || 'vi').trim().toLowerCase()
      : 'vi',
    lang_screen_storefront: VALID_SCREEN_LANGS.has(String(s.lang_screen_storefront || 'inherit').trim().toLowerCase())
      ? String(s.lang_screen_storefront || 'inherit').trim().toLowerCase()
      : 'inherit',
    lang_screen_order: VALID_SCREEN_LANGS.has(String(s.lang_screen_order || 'inherit').trim().toLowerCase())
      ? String(s.lang_screen_order || 'inherit').trim().toLowerCase()
      : 'inherit',
    lang_screen_clock: VALID_SCREEN_LANGS.has(String(s.lang_screen_clock || 'inherit').trim().toLowerCase())
      ? String(s.lang_screen_clock || 'inherit').trim().toLowerCase()
      : 'inherit',
    lang_screen_kitchen: VALID_SCREEN_LANGS.has(String(s.lang_screen_kitchen || 'inherit').trim().toLowerCase())
      ? String(s.lang_screen_kitchen || 'inherit').trim().toLowerCase()
      : 'inherit',
    lang_screen_hall: VALID_SCREEN_LANGS.has(String(s.lang_screen_hall || 'inherit').trim().toLowerCase())
      ? String(s.lang_screen_hall || 'inherit').trim().toLowerCase()
      : 'inherit',
    lang_screen_pos: VALID_SCREEN_LANGS.has(String(s.lang_screen_pos || 'inherit').trim().toLowerCase())
      ? String(s.lang_screen_pos || 'inherit').trim().toLowerCase()
      : 'inherit',
    lang_screen_admin: VALID_SCREEN_LANGS.has(String(s.lang_screen_admin || 'inherit').trim().toLowerCase())
      ? String(s.lang_screen_admin || 'inherit').trim().toLowerCase()
      : 'inherit',
    qr_max_items: Math.max(1, Math.min(200, Math.round(Number(s.qr_max_items) || 20))),
    qr_max_qty_per_line: Math.max(1, Math.min(99, Math.round(Number(s.qr_max_qty_per_line) || 10))),
    qr_approval_threshold: Math.max(0, Math.round(Number(s.qr_approval_threshold) || 1500000)),
    drawer_mode: s.drawer_mode === 'escpos_lan' ? 'escpos_lan' : 'manual_box',
    drawer_printer_host: String(s.drawer_printer_host ?? ''),
    drawer_printer_port: Math.max(1, Math.min(65535, Math.round(Number(s.drawer_printer_port) || 9100))),
    drawer_pin: Number(s.drawer_pin) === 1 ? 1 : 0,
    // Wave-7 feature toggles, KDS voice, group QR, pay-at-table & thank-you screen
    station_split_enabled: s.station_split_enabled === '0' || s.station_split_enabled === 0 || s.station_split_enabled === false ? 0 : 1,
    kds_voice_enabled: s.kds_voice_enabled === '0' || s.kds_voice_enabled === 0 || s.kds_voice_enabled === false ? 0 : 1,
    kds_voice_wake_phrases: String(s.kds_voice_wake_phrases ?? 'ra đồ,đáp đồ,lên món,xong món,bếp xong'),
    kds_voice_min_confidence: Number.isFinite(Number(s.kds_voice_min_confidence))
      ? Math.max(0.1, Math.min(0.99, Number(s.kds_voice_min_confidence)))
      : 0.65,
    qr_group_session_enabled: s.qr_group_session_enabled === '0' || s.qr_group_session_enabled === 0 || s.qr_group_session_enabled === false ? 0 : 1,
    qr_max_party_size: Math.max(1, Math.min(30, Math.round(Number(s.qr_max_party_size) || 20))),
    pay_at_table_enabled: s.pay_at_table_enabled === '0' || s.pay_at_table_enabled === 0 || s.pay_at_table_enabled === false ? 0 : 1,
    pay_split_equal_enabled: s.pay_split_equal_enabled === '0' || s.pay_split_equal_enabled === 0 || s.pay_split_equal_enabled === false ? 0 : 1,
    pay_split_by_item_enabled: s.pay_split_by_item_enabled === '0' || s.pay_split_by_item_enabled === 0 || s.pay_split_by_item_enabled === false ? 0 : 1,
    pay_at_table_tts_enabled: s.pay_at_table_tts_enabled === '0' || s.pay_at_table_tts_enabled === 0 || s.pay_at_table_tts_enabled === false ? 0 : 1,
    thank_you_template: ['truyen_thong', 'hien_dai', 'tri_an_voucher'].includes(String(s.thank_you_template || ''))
      ? String(s.thank_you_template)
      : 'truyen_thong',
    thank_you_title: String(s.thank_you_title ?? ''),
    thank_you_message: String(s.thank_you_message ?? ''),
    thank_you_note: String(s.thank_you_note ?? ''),
    thank_you_voucher_code: String(s.thank_you_voucher_code ?? 'CAMON10'),
    thank_you_show_voucher: s.thank_you_show_voucher === '0' || s.thank_you_show_voucher === 0 || s.thank_you_show_voucher === false ? 0 : 1,
    bank_account_no: String(s.bank_account ?? ''),
    bank_account_name: String(s.bank_holder ?? ''),
    panic_lockdown_enabled:
      s.panic_lockdown_enabled === '1' || s.panic_lockdown_enabled === 1 || s.panic_lockdown_enabled === true ? 1 : 0,
    panic_lockdown_message: String(
      s.panic_lockdown_message ||
        'Nhà hàng tạm ngưng nhận đơn QR trực tuyến. Quý khách vui lòng gọi nhân viên tại bàn để được hỗ trợ ngay.'
    ),
  };
}

function buildLanguageConfig(rawSettings = {}) {
  const s = formatStoreSettings(rawSettings);
  const screens = {};
  for (let i = 0; i < SCREEN_LANG_KEYS.length; i++) {
    const [screen, key] = SCREEN_LANG_KEYS[i];
    screens[screen] = s[key];
  }
  return {
    global_lang: s.lang_global,
    lang_global: s.lang_global,
    screens,
    supported_langs: Array.from(VALID_LANGS),
  };
}

/**
 * Redacts internal secrets/topology from settings for unauthenticated HTTP and WS payloads (BE-005).
 */
function toPublicSettings(rawOrFormatted = {}) {
  const s = formatStoreSettings(rawOrFormatted);
  return {
    qr_base_url: s.qr_base_url,
    restaurant_name: s.restaurant_name,
    restaurant_address: s.restaurant_address,
    restaurant_phone: s.restaurant_phone,
    store_name: s.store_name,
    address: s.address,
    phone: s.phone,
    default_vat_rate: s.default_vat_rate,
    default_service_rate: s.default_service_rate,
    vat_percent: s.vat_percent,
    service_charge_percent: s.service_charge_percent,
    timezone: s.timezone,
    wifi_name: s.wifi_name,
    wifi_pass: '',
    drawer_printer_host: '',
    drawer_printer_port: 0,
    receipt_footer: s.receipt_footer,
    bank_bin: s.bank_bin,
    bank_name: s.bank_name,
    bank_account: s.bank_account,
    bank_holder: s.bank_holder,
    bank_account_no: s.bank_account_no,
    bank_account_name: s.bank_account_name,
    qr_security_mode: s.qr_security_mode,
    qr_rotation_interval_sec: s.qr_rotation_interval_sec,
    qr_rotation_grace_sec: s.qr_rotation_grace_sec,
    qr_guest_session_ttl_sec: s.qr_guest_session_ttl_sec,
    lang_global: s.lang_global,
    lang_screen_storefront: s.lang_screen_storefront,
    lang_screen_order: s.lang_screen_order,
    lang_screen_clock: s.lang_screen_clock,
    lang_screen_kitchen: s.lang_screen_kitchen,
    lang_screen_hall: s.lang_screen_hall,
    lang_screen_pos: s.lang_screen_pos,
    lang_screen_admin: s.lang_screen_admin,
    qr_max_items: s.qr_max_items,
    qr_max_qty_per_line: s.qr_max_qty_per_line,
    station_split_enabled: s.station_split_enabled,
    kds_voice_enabled: s.kds_voice_enabled,
    qr_group_session_enabled: s.qr_group_session_enabled,
    qr_max_party_size: s.qr_max_party_size,
    pay_at_table_enabled: s.pay_at_table_enabled,
    pay_split_equal_enabled: s.pay_split_equal_enabled,
    pay_split_by_item_enabled: s.pay_split_by_item_enabled,
    pay_at_table_tts_enabled: s.pay_at_table_tts_enabled,
    thank_you_template: s.thank_you_template,
    thank_you_title: s.thank_you_title,
    thank_you_message: s.thank_you_message,
    thank_you_note: s.thank_you_note,
    thank_you_voucher_code: s.thank_you_voucher_code,
    thank_you_show_voucher: s.thank_you_show_voucher,
    panic_lockdown_enabled: s.panic_lockdown_enabled,
    panic_lockdown_message: s.panic_lockdown_message,
  };
}

/**
 * Strips internal operational fields from table records for unauthenticated callers (BE-007).
 */
function toPublicTable(t) {
  if (!t || typeof t !== 'object') return t;
  return {
    id: t.id,
    code: t.code,
    name: t.name,
    zone: t.zone,
    seats: t.seats,
    status: t.status,
    guest_count: t.guest_count,
    sort_order: t.sort_order,
  };
}

function resolveModifiersWithOverrides(db, rawList) {
  const baseList = Modifiers.normalizeModifiers(rawList);
  if (!baseList.length) return { modifiers: [], extra_price: 0 };
  const overrides = typeof db.listModifierOverrides === 'function' ? db.listModifierOverrides() : [];
  if (!overrides.length) {
    return { modifiers: baseList, extra_price: Modifiers.calcExtraPrice(baseList) };
  }
  const ovMap = new Map(overrides.map((o) => [o.id, o]));
  let extra_price = 0;
  const resolved = baseList.map((m) => {
    const ov = ovMap.get(m.id);
    if (ov && Number(ov.available) === 0) {
      throw new ApiError(400, 'MODIFIER_UNAVAILABLE', `Topping/khẩu vị "${m.label}" hiện đang tạm hết`);
    }
    const price = ov && ov.price !== null && ov.price !== undefined ? Math.max(0, Math.round(Number(ov.price))) : Number(m.price) || 0;
    extra_price += price;
    return { ...m, price };
  });
  return { modifiers: resolved, extra_price };
}

function safeRecordAudit(db, entry, nowIso = new Date().toISOString()) {
  try {
    if (typeof db.insertAuditLog === 'function') {
      db.insertAuditLog(entry, nowIso);
    }
  } catch (_) {}
}

function buildRecipeCostReport(dish, recipeRows = []) {
  const price = Math.max(0, Math.round(Number(dish && dish.price) || 0));
  let bomRaw = 0;
  const lines = (recipeRows || []).map((r) => {
    const qty = Math.round(Number(r.qty_per_portion || 0) * 10000) / 10000;
    const unitCost = Math.max(0, Math.round(Number(r.unit_cost || 0)));
    const lineCost = Math.round(qty * unitCost);
    bomRaw += lineCost;
    return {
      ingredient_id: Number(r.ingredient_id),
      ingredient_name: String(r.ingredient_name || ''),
      unit: String(r.unit || ''),
      unit_cost: unitCost,
      stock_qty: Math.round(Number(r.stock_qty || 0) * 100) / 100,
      qty_per_portion: qty,
      line_cost: lineCost,
    };
  });
  const bom_cost = Math.round(bomRaw);
  const food_cost_pct = price > 0 ? Math.round((bom_cost / price) * 1000) / 10 : 0;
  return { lines, bom_cost, food_cost_pct };
}

function deductBomForInvoiceItems(db, invoiceLines = [], invoiceCode = '', nowIso = new Date().toISOString()) {
  if (typeof db.listRecipesForDish !== 'function' || typeof db.updateIngredient !== 'function') {
    return;
  }
  const usageByIng = new Map();
  for (let i = 0; i < invoiceLines.length; i++) {
    const line = invoiceLines[i];
    if (!line || !line.item_id) continue;
    const qty = Number(line.qty) || 0;
    if (qty <= 0) continue;
    const rec = db.listRecipesForDish(line.item_id);
    for (let j = 0; j < rec.length; j++) {
      const r = rec[j];
      const delta = Number(r.qty_per_portion || 0) * qty;
      if (delta > 0) {
        usageByIng.set(r.ingredient_id, (usageByIng.get(r.ingredient_id) || 0) + delta);
      }
    }
  }
  for (const [ingId, totalUsed] of usageByIng.entries()) {
    const existing = db.getIngredientById(ingId);
    if (!existing) continue;
    const roundedUsed = Math.round(totalUsed * 1000) / 1000;
    const nextStock = Math.max(0, Math.round((existing.stock_qty - roundedUsed) * 100) / 100);
    const actualDelta = Math.round((nextStock - existing.stock_qty) * 100) / 100;
    if (actualDelta !== 0) {
      db.updateIngredient(ingId, { stock_qty: nextStock }, nowIso);
      db.insertInventoryLog(
        {
          ingredient_id: ingId,
          delta_qty: actualDelta,
          reason: 'usage',
          note: `Xuất tự động HĐ #${invoiceCode}`,
        },
        nowIso
      );
    }
  }
}

function readJsonBody(req, maxBytes = 1048576, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let aborted = false;

    const timer = setTimeout(() => {
      if (aborted) return;
      aborted = true;
      try { req.pause(); } catch (_) {}
      reject(new ApiError(408, 'REQUEST_TIMEOUT', 'Hết thời gian chờ đọc dữ liệu yêu cầu'));
    }, Math.max(1000, timeoutMs));
    if (timer.unref) timer.unref();

    const finish = (fn, arg) => {
      clearTimeout(timer);
      fn(arg);
    };

    req.on('data', (chunk) => {
      if (aborted) return;
      total += chunk.length;
      if (total > maxBytes) {
        aborted = true;
        try {
          req.resume();
        } catch (_) {}
        const limitMb = Math.round((maxBytes / 1048576) * 10) / 10;
        finish(
          reject,
          new ApiError(
            413,
            'PAYLOAD_TOO_LARGE',
            `Dữ liệu gửi lên vượt quá giới hạn ${limitMb}MB`,
            {},
            { Connection: 'close' }
          )
        );
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (aborted) return;
      aborted = true;
      if (total === 0) {
        try { req.rawBody = ''; } catch (_) {}
        finish(resolve, {});
        return;
      }
      const rawFull = Buffer.concat(chunks, total).toString('utf8');
      try { req.rawBody = rawFull; } catch (_) {}
      const raw = rawFull.trim();
      if (!raw) {
        finish(resolve, {});
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (_) {
        finish(reject, new ApiError(400, 'INVALID_JSON', 'Dữ liệu JSON không hợp lệ'));
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        finish(
          reject,
          new ApiError(400, 'INVALID_JSON_OBJECT', 'Dữ liệu gửi lên phải là một JSON object')
        );
        return;
      }
      const badKey = findUnsafeJsonKey(parsed);
      if (badKey) {
        finish(
          reject,
          new ApiError(
            400,
            'UNSAFE_JSON_KEY',
            badKey === '__depth_exceeded__'
              ? 'Cấu trúc JSON quá sâu không hợp lệ'
              : `Khóa JSON không được phép: ${badKey}`
          )
        );
        return;
      }
      finish(resolve, parsed);
    });

    req.on('error', () => {
      if (!aborted) {
        aborted = true;
        finish(reject, new ApiError(400, 'REQUEST_STREAM_ERROR', 'Lỗi đọc dữ liệu yêu cầu'));
      }
    });
  });
}

function detectLanIps() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const list of Object.values(nets)) {
    for (const iface of list || []) {
      const isV4 = iface.family === 'IPv4' || iface.family === 4;
      if (!isV4 || iface.internal) continue;
      const addr = iface.address;
      if (!addr || addr.startsWith('127.') || addr.startsWith('169.254.')) continue;
      if (!ips.includes(addr)) ips.push(addr);
    }
  }
  const rank = (ip) =>
    ip.startsWith('192.168.')
      ? 0
      : ip.startsWith('10.')
      ? 1
      : /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)
      ? 2
      : 3;
  return ips.sort((a, b) => rank(a) - rank(b));
}

function buildNetworkInfo({ settings = {}, port = 8080, req = null } = {}) {
  const detectedLanIps = detectLanIps();
  const configuredBaseUrl = String(settings.qr_base_url || '')
    .trim()
    .replace(/\/+$/, '');
  let effectiveQrBaseUrl = configuredBaseUrl;
  if (!effectiveQrBaseUrl) {
    if (detectedLanIps.length > 0) {
      effectiveQrBaseUrl = `http://${detectedLanIps[0]}:${port}`;
    } else if (req && req.headers && req.headers.host) {
      effectiveQrBaseUrl = `http://${req.headers.host}`;
    } else {
      effectiveQrBaseUrl = `http://localhost:${port}`;
    }
  }
  return {
    detectedLanIps,
    port,
    configuredBaseUrl,
    effectiveQrBaseUrl,
  };
}

function parseEntityId(rawParam, notFoundCode, notFoundMsg) {
  let decoded;
  try {
    decoded = decodeURIComponent(String(rawParam || ''));
  } catch (_) {
    throw new ApiError(400, 'INVALID_ENTITY_ID', 'Mã định danh trên đường dẫn không hợp lệ');
  }
  const s = decoded.trim();
  if (!/^\d+$/.test(s)) {
    throw new ApiError(404, notFoundCode, notFoundMsg);
  }
  const id = Number(s);
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new ApiError(404, notFoundCode, notFoundMsg);
  }
  return id;
}

function slugifyVi(str) {
  return foldVi(str)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/* ---------------- Revenue Analytics Builder (#35 & #37) ---------------- */
function enumerateDaysBetween(fromStr, toStr) {
  const [fy, fm, fd] = fromStr.split('-').map(Number);
  const [ty, tm, td] = toStr.split('-').map(Number);
  const cur = new Date(Date.UTC(fy, fm - 1, fd));
  const end = new Date(Date.UTC(ty, tm - 1, td));
  const days = [];
  while (cur <= end && days.length <= 400) {
    const y = cur.getUTCFullYear();
    const m = String(cur.getUTCMonth() + 1).padStart(2, '0');
    const d = String(cur.getUTCDate()).padStart(2, '0');
    days.push(`${y}-${m}-${d}`);
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return days;
}

function enumerateMonthsBetween(fromStr, toStr) {
  const [fy, fm] = fromStr.slice(0, 7).split('-').map(Number);
  const [ty, tm] = toStr.slice(0, 7).split('-').map(Number);
  let y = fy;
  let m = fm;
  const months = [];
  while ((y < ty || (y === ty && m <= tm)) && months.length <= 240) {
    months.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return months;
}

function computeRevenueReport(db, searchParams, { forExport = false } = {}) {
  const clock = getBusinessClock(new Date());
  const period = String(searchParams.get('period') || 'day').toLowerCase();
  if (!['day', 'month', 'year', 'custom'].includes(period)) {
    throw new ApiError(400, 'INVALID_PERIOD', 'Kỳ báo cáo không hợp lệ (chỉ hỗ trợ day, month, year, custom)');
  }

  let dateParam = clock.business_date;
  let monthParam = clock.business_month;
  let yearParam = clock.business_year;
  let rangeFrom = clock.business_date;
  let rangeTo = clock.business_date;
  let rangeLabel = '';

  if (period === 'day') {
    dateParam = String(searchParams.get('date') || clock.business_date).trim();
    if (!isValidIsoDate(dateParam)) {
      throw new ApiError(400, 'INVALID_DATE', 'Định dạng ngày không hợp lệ (yêu cầu YYYY-MM-DD)');
    }
    rangeFrom = dateParam;
    rangeTo = dateParam;
    rangeLabel = `Ngày ${dateParam}`;
  } else if (period === 'month') {
    const rawDate = searchParams.get('date');
    monthParam = String(
      searchParams.get('month') || (rawDate ? String(rawDate).slice(0, 7) : clock.business_month)
    ).trim();
    if (!isValidIsoMonth(monthParam)) {
      throw new ApiError(400, 'INVALID_MONTH', 'Định dạng tháng không hợp lệ (yêu cầu YYYY-MM)');
    }
    const [y, m] = monthParam.split('-').map(Number);
    const maxD = daysInMonth(y, m);
    rangeFrom = `${monthParam}-01`;
    rangeTo = `${monthParam}-${String(maxD).padStart(2, '0')}`;
    rangeLabel = `Tháng ${monthParam}`;
  } else if (period === 'year') {
    const rawDate = searchParams.get('date');
    yearParam = String(
      searchParams.get('year') || (rawDate ? String(rawDate).slice(0, 4) : clock.business_year)
    ).trim();
    if (!isValidIsoYear(yearParam)) {
      throw new ApiError(400, 'INVALID_YEAR', 'Định dạng năm không hợp lệ (yêu cầu YYYY)');
    }
    rangeFrom = `${yearParam}-01-01`;
    rangeTo = `${yearParam}-12-31`;
    rangeLabel = `Năm ${yearParam}`;
  } else {
    rangeFrom = String(searchParams.get('from') || clock.business_date).trim();
    rangeTo = String(searchParams.get('to') || rangeFrom).trim();
    if (!isValidIsoDate(rangeFrom) || !isValidIsoDate(rangeTo) || rangeFrom > rangeTo) {
      throw new ApiError(
        400,
        'INVALID_DATE_RANGE',
        'Khoảng ngày tùy chọn không hợp lệ (yêu cầu YYYY-MM-DD và từ ngày <= đến ngày)'
      );
    }
    rangeLabel = `${rangeFrom} → ${rangeTo}`;
  }

  const { invoices: periodInvoices, items: periodItems, itemsByInvoiceId } = db.queryInvoicesForPeriod({
    period,
    date: dateParam,
    month: monthParam,
    year: yearParam,
    from: rangeFrom,
    to: rangeTo,
  });

  const qRaw = forExport ? '' : String(searchParams.get('q') || '').trim();
  const qFold = qRaw ? foldVi(qRaw) : '';

  const filteredInvoices = qFold
    ? periodInvoices.filter((inv) => {
        const hay = foldVi(
          `${inv.invoice_code} ${inv.table_code} ${inv.table_name} ${inv.zone} ${inv.cashier_name} ${inv.payment_method} ${inv.note}`
        );
        return hay.includes(qFold);
      })
    : periodInvoices;

  const getInvoiceNetTotal = (inv) => {
    if (!inv || inv.status === 'voided') return 0;
    const orig = Number(inv.grand_total) || 0;
    if (inv.adjusted_total !== null && inv.adjusted_total !== undefined) {
      return Math.max(0, Math.round(Number(inv.adjusted_total) || 0));
    }
    const refunded = Math.max(0, Math.round(Number(inv.refunded_total) || 0));
    return Math.max(0, orig - refunded);
  };

  const activeInvoices = [];
  const voidedInvoiceIds = new Set();
  let grossRevenue = 0;
  let refundedTotal = 0;
  let voidedCount = 0;

  let revenue = 0;
  let subtotal = 0;
  let discountTotal = 0;
  let vatTotal = 0;
  let serviceTotal = 0;
  let itemsSold = 0;

  for (let i = 0; i < periodInvoices.length; i++) {
    const inv = periodInvoices[i];
    const orig = Number(inv.grand_total) || 0;
    grossRevenue += orig;
    if (inv.status === 'voided') {
      voidedCount += 1;
      voidedInvoiceIds.add(inv.id);
      refundedTotal += Math.max(0, Number(inv.refunded_total) || orig);
      continue;
    }
    const net = getInvoiceNetTotal(inv);
    refundedTotal += Math.max(0, Number(inv.refunded_total) || Math.max(0, orig - net));
    activeInvoices.push(inv);
    revenue += net;
    subtotal += Number(inv.subtotal) || 0;
    discountTotal += Number(inv.discount_amount) || 0;
    vatTotal += Number(inv.vat_amount) || 0;
    serviceTotal += Number(inv.service_amount) || 0;
    itemsSold += Number(inv.item_count) || 0;
  }

  const activePeriodItems = voidedInvoiceIds.size > 0
    ? periodItems.filter((it) => !voidedInvoiceIds.has(it.invoice_id))
    : periodItems;

  const invoiceCount = activeInvoices.length;
  const avgOrderValue = invoiceCount > 0 ? Math.round(revenue / invoiceCount) : 0;
  const taxAndServiceTotal = vatTotal + serviceTotal;

  // Estimated COGS using menu_items.cost_price when available, else 36% fallback
  const menuList = typeof db.listMenuItems === 'function' ? db.listMenuItems({ includeInactive: true }) : [];
  const costById = new Map();
  for (let i = 0; i < menuList.length; i++) {
    const m = menuList[i];
    if (m && m.cost_price !== null && m.cost_price !== undefined) {
      costById.set(m.id, Math.max(0, Math.round(Number(m.cost_price))));
    }
  }
  let cogsTotal = 0;
  for (let i = 0; i < activePeriodItems.length; i++) {
    const it = activePeriodItems[i];
    const qty = Number(it.qty) || 0;
    const unitCost = costById.has(it.item_id)
      ? costById.get(it.item_id)
      : Math.round((Number(it.unit_price) || 0) * 0.36);
    cogsTotal += unitCost * qty;
  }
  const grossProfit = Math.max(0, subtotal - discountTotal - cogsTotal);
  const netSales = Math.max(0, subtotal - discountTotal);
  const grossMarginPercent = netSales > 0 ? Math.round((grossProfit / netSales) * 1000) / 10 : 0;

  const kpis = {
    revenue,
    grossRevenue,
    refundedTotal,
    voidedCount,
    subtotal,
    subtotalTotal: subtotal,
    invoiceCount,
    avgOrderValue,
    discountTotal,
    vatTotal,
    serviceTotal,
    taxAndServiceTotal,
    itemsSold,
    cogsTotal,
    grossProfit,
    grossMarginPercent,
  };

  // Time-series buckets (guaranteeing SUM(series.revenue) === kpis.revenue)
  const series = [];
  if (period === 'day') {
    const buckets = Array.from({ length: 24 }, (_, hr) => ({
      label: `${String(hr).padStart(2, '0')}:00`,
      key: `${dateParam}T${String(hr).padStart(2, '0')}`,
      hour: hr,
      revenue: 0,
      orders: 0,
    }));
    for (let i = 0; i < activeInvoices.length; i++) {
      const hr = clampNum(activeInvoices[i].business_hour, 0, 23);
      buckets[hr].revenue += getInvoiceNetTotal(activeInvoices[i]);
      buckets[hr].orders += 1;
    }
    series.push(...buckets);
  } else if (period === 'month') {
    const [y, m] = monthParam.split('-').map(Number);
    const maxD = daysInMonth(y, m);
    const byDate = new Map();
    for (let d = 1; d <= maxD; d++) {
      const dd = String(d).padStart(2, '0');
      const key = `${monthParam}-${dd}`;
      const pt = { label: `${dd}/${String(m).padStart(2, '0')}`, key, revenue: 0, orders: 0 };
      byDate.set(key, pt);
      series.push(pt);
    }
    for (let i = 0; i < activeInvoices.length; i++) {
      const pt = byDate.get(activeInvoices[i].business_date);
      if (pt) {
        pt.revenue += getInvoiceNetTotal(activeInvoices[i]);
        pt.orders += 1;
      }
    }
  } else if (period === 'year') {
    const byMonth = new Map();
    for (let m = 1; m <= 12; m++) {
      const mm = String(m).padStart(2, '0');
      const key = `${yearParam}-${mm}`;
      const pt = { label: `T${m}`, key, revenue: 0, orders: 0 };
      byMonth.set(key, pt);
      series.push(pt);
    }
    for (let i = 0; i < activeInvoices.length; i++) {
      const pt = byMonth.get(activeInvoices[i].business_month);
      if (pt) {
        pt.revenue += getInvoiceNetTotal(activeInvoices[i]);
        pt.orders += 1;
      }
    }
  } else {
    const daySpan =
      Math.round(
        (Date.parse(`${rangeTo}T00:00:00Z`) - Date.parse(`${rangeFrom}T00:00:00Z`)) / 86400000
      ) + 1;
    if (daySpan <= 62) {
      const days = enumerateDaysBetween(rangeFrom, rangeTo);
      const byDate = new Map();
      for (let i = 0; i < days.length; i++) {
        const key = days[i];
        const pt = { label: `${key.slice(8, 10)}/${key.slice(5, 7)}`, key, revenue: 0, orders: 0 };
        byDate.set(key, pt);
        series.push(pt);
      }
      for (let i = 0; i < activeInvoices.length; i++) {
        const pt = byDate.get(activeInvoices[i].business_date);
        if (pt) {
          pt.revenue += getInvoiceNetTotal(activeInvoices[i]);
          pt.orders += 1;
        }
      }
    } else {
      const months = enumerateMonthsBetween(rangeFrom, rangeTo);
      const byMo = new Map();
      for (let i = 0; i < months.length; i++) {
        const key = months[i];
        const pt = { label: key, key, revenue: 0, orders: 0 };
        byMo.set(key, pt);
        series.push(pt);
      }
      for (let i = 0; i < activeInvoices.length; i++) {
        const pt = byMo.get(activeInvoices[i].business_month);
        if (pt) {
          pt.revenue += getInvoiceNetTotal(activeInvoices[i]);
          pt.orders += 1;
        }
      }
    }
  }

  // Dish performance ranking
  const dishMap = new Map();
  let totalDishRevenue = 0;
  for (let i = 0; i < activePeriodItems.length; i++) {
    const it = activePeriodItems[i];
    const key = it.item_id || it.dish_name || `item-${i}`;
    let entry = dishMap.get(key);
    if (!entry) {
      entry = {
        item_id: it.item_id || '',
        dish_name: it.dish_name,
        tab: it.tab || '',
        cat: it.cat || '',
        portion: it.portion || '1 phần',
        unit_price: Number(it.unit_price) || 0,
        qty: 0,
        revenue: 0,
      };
      dishMap.set(key, entry);
    }
    const qty = Number(it.qty) || 0;
    const lineRev =
      it.line_total !== undefined ? Number(it.line_total) : (Number(it.unit_price) || 0) * qty;
    entry.qty += qty;
    entry.revenue += lineRev;
    totalDishRevenue += lineRev;
  }

  const allDishSales = Array.from(dishMap.values())
    .sort((a, b) => b.revenue - a.revenue || b.qty - a.qty)
    .map((d) => ({
      ...d,
      unit_price: d.qty > 0 ? Math.round(d.revenue / d.qty) : d.unit_price,
      sharePercent:
        totalDishRevenue > 0 ? Math.round((d.revenue / totalDishRevenue) * 1000) / 10 : 0,
    }));

  // Payment breakdown (always cash, transfer, card)
  const pmDefs = [
    { method: 'cash', label: 'Tiền mặt' },
    { method: 'transfer', label: 'Chuyển khoản' },
    { method: 'card', label: 'Thẻ ngân hàng' },
  ];
  const pmMap = new Map(pmDefs.map((d) => [d.method, { ...d, count: 0, revenue: 0 }]));
  for (let i = 0; i < activeInvoices.length; i++) {
    const inv = activeInvoices[i];
    const slot = pmMap.get(inv.payment_method);
    if (slot) {
      slot.count += 1;
      slot.revenue += getInvoiceNetTotal(inv);
    }
  }
  const paymentBreakdown = Array.from(pmMap.values()).map((p) => ({
    ...p,
    sharePercent: revenue > 0 ? Math.round((p.revenue / revenue) * 1000) / 10 : 0,
  }));

  return {
    period,
    range: { from: rangeFrom, to: rangeTo, label: rangeLabel },
    businessDate: clock.business_date,
    kpis,
    series,
    topDishes: allDishSales,
    allDishSales,
    paymentBreakdown,
    invoices: filteredInvoices,
    itemsByInvoiceId,
  };
}

/* ==========================================================================
   Main API Router Factory
   ========================================================================== */
function createApiHandler(options = {}) {
  const db = options.db;
  if (!db) {
    throw new Error('createApiHandler requires a database instance ({ db })');
  }
  const wsHub = options.wsHub || { broadcast() { return 0; } };
  const qr = options.qr || require('./qr');
  const xlsx = options.xlsx || require('./xlsx');
  const sec = options.security || security;
  const drawerMod = options.drawer || (() => { try { return require('./drawer'); } catch (_) { return null; } })();
  const networkMod = options.network || (() => { try { return require('./network'); } catch (_) { return null; } })();
  const voiceMod = options.voice || (() => { try { return require('./voice'); } catch (_) { return null; } })();
  const qrCrypto =
    options.qrCrypto ||
    (sec && typeof sec.createQrCryptoManager === 'function'
      ? sec.createQrCryptoManager({
          keyFilePath:
            db.dbPath && db.dbPath !== ':memory:'
              ? path.join(path.dirname(db.dbPath), '.qr_keys.json')
              : null,
          db,
        })
      : require('./qr-crypto').createQrCryptoManager({
          keyFilePath:
            db.dbPath && db.dbPath !== ':memory:'
              ? path.join(path.dirname(db.dbPath), '.qr_keys.json')
              : null,
          db,
        }));
  const aiTranslator =
    options.aiTranslator ||
    createLocalAiTranslator({
      db,
      pack: i18nPack,
    });
  const badgeDisplayCache = new Map();
  const getPort =
    typeof options.getPort === 'function'
      ? options.getPort
      : () => Number(process.env.PORT) || 8080;
  const rootDir = path.resolve(options.rootDir || path.join(__dirname, '..', '..'));
  const backupsDir = db.dbPath && db.dbPath !== ':memory:'
    ? path.join(path.dirname(db.dbPath), 'backups')
    : path.join(rootDir, 'data', 'backups');

  const loginIpLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 25, lockMs: 5 * 60 * 1000 });
  const loginAcctLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 5, lockMs: 5 * 60 * 1000 });
  const clockIpLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 40, lockMs: 2 * 60 * 1000 });
  const overrideLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 8, lockMs: 5 * 60 * 1000 });
  const publicPostLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 40, lockMs: 60 * 1000 });
  const qrTableLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 20, lockMs: 60 * 1000 });
  const qrBadTokenLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 15, lockMs: 2 * 60 * 1000 });
  const qrVerifyLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 60, lockMs: 60 * 1000 });
  const qrEnterLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 30, lockMs: 60 * 1000 });
  const qrRenderLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 60, lockMs: 60 * 1000 });
  const i18nTranslateLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 90, lockMs: 60 * 1000 });
  const alertsIpLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 20, lockMs: 60 * 1000 });
  const reservationsIpLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 12, lockMs: 2 * 60 * 1000 });
  const payClaimLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 10, lockMs: 60 * 1000 });
  const groupQrLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 30, lockMs: 60 * 1000 });
  const webhookLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 60, lockMs: 60 * 1000 });
  const SESSION_TTL_SEC = 12 * 3600;

  function signQr(code, version = 1) {
    if (sec && typeof sec.signTableQrToken === 'function') {
      return sec.signTableQrToken(String(code || '').trim(), Number(version) || 1);
    }
    return '';
  }

  function verifyQr(code, token, version = 1) {
    if (sec && typeof sec.verifyTableQrToken === 'function') {
      return sec.verifyTableQrToken(String(code || '').trim(), String(token || '').trim(), Number(version) || 1);
    }
    return true;
  }

  function attachTableQr(table, effectiveBaseUrl = '', settingsArg = null) {
    if (!table) return table;
    const s = settingsArg || formatStoreSettings(db.getSettings());
    const ver = Math.max(1, Math.round(Number(table.qr_token_version) || 1));
    const base = String(effectiveBaseUrl || '').replace(/\/+$/, '');

    if (s.qr_security_mode === 'rsa_aes256' && qrCrypto && typeof qrCrypto.sealTableQr === 'function') {
      const rotInterval = Math.max(60, Math.min(3600, Math.round(Number(s.qr_rotation_interval_sec) || 900)));
      const rotGrace = Math.max(0, Math.min(1800, Math.round(Number(s.qr_rotation_grace_sec ?? 180))));
      const sealed = qrCrypto.sealTableQr({
        tableCode: table.code,
        rotEpoch: ver,
        ttlSec: rotInterval + rotGrace,
      });
      const qr_url = `${base}/order?ban=${encodeURIComponent(table.code)}&e=${encodeURIComponent(sealed.token)}`;
      return {
        ...table,
        qr_token_version: ver,
        qr_token: sealed.token,
        qr_url,
        qr_kid: sealed.kid,
        qr_expires_at: new Date(sealed.expSec * 1000).toISOString(),
        qr_mode: 'rsa_aes256',
      };
    }

    const qr_token = signQr(table.code, ver);
    const qr_url = `${base}/order?ban=${encodeURIComponent(table.code)}&t=${encodeURIComponent(qr_token)}`;
    return { ...table, qr_token_version: ver, qr_token, qr_url, qr_mode: s.qr_security_mode };
  }

  function attachTablesQr(tables, req) {
    const rawSettings = db.getSettings();
    const formatted = formatStoreSettings(rawSettings);
    const net = buildNetworkInfo({ settings: rawSettings, port: getPort(), req });
    return (tables || []).map((t) => attachTableQr(t, net.effectiveQrBaseUrl, formatted));
  }

  function checkHoneypot(body, req, entityCode = '') {
    const hp1 = String(body && body.website !== undefined ? body.website : '').trim();
    const hp2 = String(body && body._hp !== undefined ? body._hp : '').trim();
    if (hp1 || hp2) {
      auditForReq(req, { action: 'qr.blocked', entity_type: 'table', entity_id: String(entityCode), detail: 'Chặn yêu cầu nghi vấn bot (honeypot)' });
      throw new ApiError(400, 'BOT_DETECTED', 'Yêu cầu không hợp lệ');
    }
  }

  function resolveAuth(req) {
    const ip = getClientIp(req);
    const cookies = parseCookies(req.headers && req.headers.cookie);
    const rawToken = cookies[SESSION_COOKIE_NAME] || '';
    const hadSessionCookie = Boolean(rawToken);
    if (!rawToken || typeof db.getSessionByTokenHash !== 'function') {
      req.auth = { authenticated: false, hadSessionCookie, sessionInvalid: false, tokenHash: '', staff: null, ip };
      return req.auth;
    }
    const tokenHash = hashToken(rawToken);
    const sess = db.getSessionByTokenHash(tokenHash);
    if (!sess || !sess.staff) {
      req.auth = { authenticated: false, hadSessionCookie: true, sessionInvalid: true, tokenHash: '', staff: null, ip };
      return req.auth;
    }
    req.auth = { authenticated: true, hadSessionCookie: true, sessionInvalid: false, tokenHash, staff: sess.staff, session: sess, ip };
    return req.auth;
  }

  function isPosScreenReferer(req) {
    const ref = req && req.headers && req.headers.referer;
    if (typeof ref !== 'string') return false;
    const trimmedRef = ref.trim();
    if (!trimmedRef || /[\x00-\x20\x7f\\]/.test(trimmedRef)) return false;
    if (!isSafeSameOrigin(req)) return false;
    const rawPathMatch = /^https?:\/\/[^/?#\\]+([^?#]*)/i.exec(trimmedRef);
    if (!rawPathMatch) return false;
    const rawPath = rawPathMatch[1];
    if (!/^\/(?:pos|thanh-toan)\/?$/i.test(rawPath)) {
      return false;
    }
    const expectedHost =
      process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-host']
        ? String(req.headers['x-forwarded-host']).split(',')[0].trim().toLowerCase()
        : String((req.headers && req.headers.host) || '').trim().toLowerCase();
    if (!expectedHost) return false;
    try {
      const u = new URL(trimmedRef);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      if (u.host.toLowerCase() !== expectedHost) return false;
      const p = u.pathname.replace(/\/+$/, '').toLowerCase();
      return p === '/pos' || p === '/thanh-toan';
    } catch (_) {
      return false;
    }
  }

  function isDeferredPosRequest(req, body) {
    if (!body || body.source !== 'pos') return false;
    if (req._listenerRole === 'public') return false;
    if (req._internalOpsAllowed === false) return false;
    if (body.qr_token || body.e || body.t) return false;
    if (req._listenerRole === 'internal') return isSafeSameOrigin(req);
    return isPosScreenReferer(req);
  }

  function resolveGuestSession(req, { touch = false } = {}) {
    const cookies = parseCookies(req.headers && req.headers.cookie);
    const headerTok = String((req.headers && req.headers['x-hv-guest-session']) || '').trim();
    const cookieTok = String(cookies[GUEST_SESSION_COOKIE_NAME] || '').trim();
    const rawToken = headerTok || cookieTok;
    if (!rawToken) {
      return { present: false, ok: false, code: 'GUEST_SESSION_MISSING', session: null, remaining_sec: 0 };
    }
    const tokenHash = hashToken(rawToken);
    if (!tokenHash || typeof db.verifyGuestSession !== 'function') {
      return { present: true, ok: false, code: 'GUEST_SESSION_NOT_FOUND', session: null, remaining_sec: 0 };
    }
    const res = db.verifyGuestSession(tokenHash, { touch });
    return { present: true, tokenHash, ...res };
  }

  function parseStrictPartySize(raw, maxAllowed = 30) {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1 || raw > maxAllowed) {
      return NaN;
    }
    return raw;
  }

  function extractRawTableQrToken(input) {
    if (typeof input !== 'string') return '';
    const trimmed = input.trim();
    if (!trimmed) return '';
    if (/[\x00-\x1f\x7f]/.test(trimmed) || /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(trimmed)) return '';
    if (trimmed.length > 1024) return trimmed;
    if (/^https?:\/\//i.test(trimmed) || trimmed.includes('?')) {
      try {
        const u = new URL(trimmed, 'http://localhost');
        const eParam = u.searchParams.get('e') || u.searchParams.get('t') || u.searchParams.get('qr_token');
        if (eParam) return String(eParam).trim();
      } catch (_) {}
    }
    return trimmed;
  }

  function extractUrlTableCodeHints(rawInput) {
    const hints = [];
    if (typeof rawInput !== 'string') return hints;
    const trimmed = rawInput.trim();
    if (!trimmed || trimmed.length > 1024) return hints;
    if (/^https?:\/\//i.test(trimmed) || trimmed.includes('?')) {
      try {
        const u = new URL(trimmed, 'http://localhost');
        for (const key of ['table_code', 'ban']) {
          for (const v of u.searchParams.getAll(key)) {
            if (String(v || '').trim()) hints.push(String(v).trim());
          }
        }
      } catch (_) {}
    }
    return hints;
  }

  function assertTableCodeHintsMatch(actualTableCode, { body, url, rawInput } = {}) {
    const expected = normalizeTableCode(String(actualTableCode || ''));
    const hints = [];
    if (body && typeof body === 'object') {
      if (body.table_code !== undefined && String(body.table_code).trim() !== '') {
        hints.push(String(body.table_code).trim());
      }
      if (body.ban !== undefined && String(body.ban).trim() !== '') {
        hints.push(String(body.ban).trim());
      }
    }
    if (url && url.searchParams) {
      for (const key of ['table_code', 'ban']) {
        for (const v of url.searchParams.getAll(key)) {
          if (String(v || '').trim()) hints.push(String(v).trim());
        }
      }
    }
    if (rawInput) {
      hints.push(...extractUrlTableCodeHints(rawInput));
    }
    for (const h of hints) {
      if (normalizeTableCode(h) !== expected) {
        throw new ApiError(403, 'TABLE_MISMATCH', 'Mã bàn không khớp với mã QR đã quét');
      }
    }
  }

  async function autoTranslateMenuItemBounded(savedItem) {
    if (!savedItem || !aiTranslator || typeof aiTranslator.translateMenuCatalog !== 'function') return;
    let timer = null;
    try {
      const done = await Promise.race([
        aiTranslator
          .translateMenuCatalog({
            menuItems: [savedItem],
            modifiers: [],
            langs: ['en', 'zh', 'ja', 'ko'],
            forceRefresh: true,
          })
          .then(() => true),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(false), 1500);
          if (typeof timer.unref === 'function') timer.unref();
        }),
      ]);
      if (done) {
        broadcastEvents([
          { type: 'i18n:updated', payload: { action: 'dish_translated', dishId: savedItem.id }, options: { staffOnly: false } },
        ]);
      }
    } catch (_) {
      // Best-effort auto-translation must never fail menu mutations
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function verifyGuestAccess(req, table, suppliedQrToken, settingsArg = null) {
    const s = settingsArg || formatStoreSettings(db.getSettings());
    const auth = req.auth || { ip: getClientIp(req) };
    // 1. Check 3-hour guest session cookie / X-HV-Guest-Session header first (unaffected by RSA key rotation)
    const gs = resolveGuestSession(req, { touch: true });
    if (gs.present) {
      if (!gs.ok) {
        throw new ApiError(
          401,
          'GUEST_SESSION_EXPIRED',
          'Phiên bàn đã hết hạn (quá 3 tiếng) — vui lòng quét lại mã QR tại bàn',
          {},
          { 'Set-Cookie': buildClearGuestSessionCookie({ isSecure: isRequestHttps(req) }) }
        );
      }
      if (normalizeTableCode(gs.session.table_code) !== normalizeTableCode(table.code)) {
        throw new ApiError(
          403,
          'TABLE_MISMATCH',
          'Phiên bàn hiện tại không khớp với bàn yêu cầu'
        );
      }
      return { ok: true, via: 'guest_session', guestSession: gs.session };
    }

    // 2. Legacy open_demo bypass
    if (s.qr_security_mode === 'open_demo') {
      return { ok: true, via: 'open_demo', guestSession: null };
    }

    // 3. Direct QR token fallback (RSA+AES-256 HVQR1 or legacy HMAC under non-rsa mode)
    const tok = extractRawTableQrToken(String(suppliedQrToken || ''));
    if (tok) {
      const badChk = qrBadTokenLimiter.check(`qr_bad:${auth.ip}`);
      if (!badChk.allowed) {
        throw new ApiError(
          429,
          'RATE_LIMITED',
          `Quá nhiều mã QR không hợp lệ. Vui lòng thử lại sau ${badChk.retryAfterSec}s.`,
          { retryAfterSec: badChk.retryAfterSec },
          { 'Retry-After': String(badChk.retryAfterSec) }
        );
      }
    }
    if (tok && tok.length <= 1024) {
      if (qrCrypto && typeof qrCrypto.unsealTableQr === 'function') {
        const unsealed = qrCrypto.unsealTableQr(tok);
        if (
          unsealed &&
          unsealed.ok &&
          normalizeTableCode(unsealed.tableCode) === normalizeTableCode(table.code) &&
          Number(unsealed.rotEpoch) === Math.max(1, Number(table.qr_token_version) || 1)
        ) {
          return { ok: true, via: 'rsa_qr', guestSession: null };
        }
      }
      if (s.qr_security_mode !== 'rsa_aes256') {
        if (verifyQr(table.code, tok, table.qr_token_version || 1)) {
          return { ok: true, via: 'hmac_qr', guestSession: null };
        }
      }
    }
    if (tok) {
      qrBadTokenLimiter.recordFailure(`qr_bad:${auth.ip}`);
    }
    auditForReq(req, {
      action: 'qr.blocked',
      entity_type: 'table',
      entity_id: table.code,
      detail: `Mã QR bàn ${table.code} không hợp lệ hoặc đã xoay phiên bản v${table.qr_token_version || 1}`,
    });
    throw new ApiError(
      403,
      'INVALID_QR_TOKEN',
      'Mã QR bàn không hợp lệ hoặc đã được cấp mới — vui lòng quét lại mã QR tại bàn'
    );
  }

  function verifyEmployeeQrBadge(rawQrToken) {
    if (typeof rawQrToken !== 'string') {
      return { ok: false, status: 401, code: 'INVALID_QR_TOKEN', message: 'Thẻ QR nhân viên không hợp lệ' };
    }
    const trimmed = rawQrToken.trim();
    if (!trimmed || trimmed.length > 768) {
      return { ok: false, status: 401, code: 'INVALID_QR_TOKEN', message: 'Thẻ QR nhân viên không hợp lệ' };
    }
    if (!qrCrypto || typeof qrCrypto.unsealEmployeeBadge !== 'function') {
      return { ok: false, status: 503, code: 'QR_CRYPTO_UNAVAILABLE', message: 'Hệ thống mã hóa thẻ QR chưa sẵn sàng' };
    }
    const unsealed = qrCrypto.unsealEmployeeBadge(trimmed);
    if (!unsealed || !unsealed.ok) {
      return { ok: false, status: 401, code: 'INVALID_QR_TOKEN', message: 'Thẻ QR nhân viên không hợp lệ hoặc bị giả mạo' };
    }
    const staffRow = typeof db.getStaffAuthById === 'function' ? db.getStaffAuthById(unsealed.staffId) : null;
    if (!staffRow || Number(staffRow.active) !== 1) {
      return { ok: false, status: 401, code: 'INVALID_QR_TOKEN', message: 'Tài khoản nhân viên không tồn tại hoặc đã ngừng hoạt động' };
    }
    if (staffRow.locked_until && Date.parse(staffRow.locked_until) > Date.now()) {
      const retryAfterSec = Math.max(1, Math.ceil((Date.parse(staffRow.locked_until) - Date.now()) / 1000));
      return {
        ok: false,
        status: 423,
        code: 'ACCOUNT_LOCKED',
        message: `Tài khoản ${staffRow.staff_code} đang bị tạm khóa. Vui lòng thử lại sau ${retryAfterSec} giây.`,
        retryAfterSec,
      };
    }
    if (
      staffRow.badge_revoked_at ||
      !staffRow.badge_id ||
      String(staffRow.badge_id) !== String(unsealed.badgeId) ||
      Math.max(1, Number(staffRow.badge_version) || 1) !== Number(unsealed.badgeVersion)
    ) {
      return { ok: false, status: 401, code: 'BADGE_REVOKED', message: 'Thẻ QR nhân viên đã bị thu hồi hoặc đã được cấp mới' };
    }
    const safeStaff = db.getStaffById(staffRow.id);
    if (!safeStaff) {
      return { ok: false, status: 401, code: 'INVALID_QR_TOKEN', message: 'Không tìm thấy thông tin nhân viên' };
    }
    return { ok: true, staffRow, staff: safeStaff, unsealed };
  }

  function clearBadgeDisplayCacheForStaff(staffId) {
    const prefix = `${staffId}:`;
    for (const k of badgeDisplayCache.keys()) {
      if (k.startsWith(prefix)) badgeDisplayCache.delete(k);
    }
  }

  function getOrSealStaffBadgeDisplay(staffRec) {
    if (!staffRec || !staffRec.has_badge || !staffRec.badge_id || staffRec.badge_revoked_at) {
      return null;
    }
    const st = qrCrypto.getStatus();
    const cacheKey = `${staffRec.id}:${staffRec.badge_version}:${staffRec.badge_id}:${st.employeeActiveKid || 0}`;
    if (badgeDisplayCache.has(cacheKey)) {
      return badgeDisplayCache.get(cacheKey);
    }
    const sealed = qrCrypto.sealEmployeeBadge({
      staffId: staffRec.id,
      badgeVersion: Math.max(1, Number(staffRec.badge_version) || 1),
      badgeId: staffRec.badge_id,
    });
    const svg = qr.toSVG(sealed.base45Token, { ecc: 'M', size: 280 });
    const entry = {
      base45Token: sealed.base45Token,
      base45_token: sealed.base45Token,
      token: sealed.token,
      kid: sealed.kid,
      svg,
      qr_svg: svg,
    };
    badgeDisplayCache.set(cacheKey, entry);
    return entry;
  }

  function enrichStaffWithAttendance(staff) {
    if (!staff) return null;
    const openAtt = typeof db.getOpenAttendanceForStaff === 'function' ? db.getOpenAttendanceForStaff(staff.id) : null;
    return {
      ...staff,
      clocked_in: Boolean(openAtt),
      attendance_status: openAtt ? openAtt.status : 'off',
    };
  }

  function auditForReq(req, entry, nowIso = new Date().toISOString()) {
    const st = entry._staff || (req && req.auth && req.auth.staff) || null;
    const authz = entry._authorizer || null;
    const ip = (req && req.auth && req.auth.ip) || getClientIp(req);
    safeRecordAudit(db, {
      actor: st ? `${st.staff_code} · ${st.name}` : (entry.actor || 'Khách'),
      actor_id: st ? st.id : null,
      actor_code: st ? st.staff_code : '',
      actor_name: st ? st.name : (entry.actor_name || 'Khách'),
      actor_role: st ? st.role : 'guest',
      authorizer_id: authz ? authz.id : null,
      authorizer_name: authz ? `${authz.staff_code} · ${authz.name}` : '',
      ip_address: ip,
      action: entry.action,
      entity_type: entry.entity_type || '',
      entity_id: entry.entity_id || '',
      detail: entry.detail || '',
    }, nowIso);
  }

  function requireAuth(req) {
    if (!req.auth || !req.auth.authenticated || !req.auth.staff) {
      throw new ApiError(401, 'AUTH_REQUIRED', 'Vui lòng đăng nhập bằng mã nhân viên và PIN');
    }
    return req.auth.staff;
  }

  function requireRoles(req, allowedRoles) {
    const staff = requireAuth(req);
    if (!hasRole(staff.role, allowedRoles)) {
      throw new ApiError(403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này');
    }
    return staff;
  }

  function isOwner(staff) {
    return Boolean(staff && (staff.role === 'owner' || staff.is_owner === true));
  }

  function requireOwner(req, msg = 'Chỉ Chủ quán (owner) mới có quyền thực hiện thao tác này') {
    const staff = requireAuth(req);
    if (!isOwner(staff)) {
      throw new ApiError(403, 'OWNER_ONLY', msg);
    }
    return staff;
  }

  function staffCan(staff, permKey) {
    if (!staff) return false;
    if (isOwner(staff)) return true;
    const roleMap = typeof db.getRolePermissionsMap === 'function' ? db.getRolePermissionsMap() : undefined;
    if (sec && typeof sec.hasPermission === 'function') {
      return sec.hasPermission(staff, permKey, roleMap);
    }
    return hasRole(staff.role, ['manager']);
  }

  function requirePermission(req, permKey, msg = 'Bạn không có quyền thực hiện thao tác này') {
    const staff = requireAuth(req);
    if (!staffCan(staff, permKey)) {
      throw new ApiError(403, 'FORBIDDEN', msg, { required_permission: permKey });
    }
    return staff;
  }

  function requireAnyPermission(req, permKeys, msg = 'Bạn không có quyền thực hiện thao tác này') {
    const staff = requireAuth(req);
    if (isOwner(staff)) return staff;
    if (Array.isArray(permKeys) && permKeys.some((k) => staffCan(staff, k))) return staff;
    throw new ApiError(403, 'FORBIDDEN', msg, { required_permissions: permKeys });
  }

  function normalizeLoginRequirementList(raw) {
    if (raw === undefined || raw === null) return [];
    const items = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : [];
    const out = [];
    const maxItems = Math.min(items.length, 32);
    for (let i = 0; i < maxItems; i++) {
      if (typeof items[i] !== 'string') continue;
      const trimmed = items[i].trim().slice(0, 64);
      if (trimmed && !out.includes(trimmed)) {
        out.push(trimmed);
      }
    }
    return out;
  }

  function enforceLoginRequirements(req, staff, body, nowIso) {
    const reqPerms = normalizeLoginRequirementList(body && body.required_permissions);
    const reqRoles = normalizeLoginRequirementList(body && body.required_roles);
    if (reqPerms.length === 0 && reqRoles.length === 0) return;
    if (isOwner(staff)) return;

    const permOk = reqPerms.length === 0 || reqPerms.some((p) => staffCan(staff, p));
    const roleOk = reqRoles.length === 0 || hasRole(staff.role, reqRoles);
    if (permOk && roleOk) return;

    const missingParts = [];
    if (!permOk) missingParts.push(`quyền ${reqPerms.join(' / ')}`);
    if (!roleOk) missingParts.push(`vai trò ${reqRoles.join(' / ')}`);
    const reqDesc = missingParts.join(' và ');

    auditForReq(req, {
      _staff: staff,
      action: 'auth.stepup_permission_denied',
      entity_type: 'staff',
      entity_id: String(staff.id),
      detail: `Từ chối xác thực bước thêm (${staff.staff_code} · ${staff.role}): chưa có ${reqDesc}`,
    }, nowIso);

    throw new ApiError(
      403,
      'PERMISSION_DENIED',
      `Tài khoản ${staff.staff_code} (${staff.role}) chưa được cấp ${reqDesc}. Vui lòng quét thẻ nhân viên có quyền.`,
      {
        required_permissions: reqPerms,
        required_roles: reqRoles,
        staff_code: staff.staff_code,
        role: staff.role,
      }
    );
  }

  function requireManagerOverride(req, overridePin, actionLabel = 'Thao tác nhạy cảm', bypassPerm = '') {
    const staff = requireAuth(req);
    if (isOwner(staff)) return staff;
    if (bypassPerm && staffCan(staff, bypassPerm)) {
      return staff;
    }
    if (!bypassPerm && hasRole(staff.role, ['manager'])) {
      return staff;
    }
    const rawPin = String(overridePin ?? '').trim();
    if (!rawPin) {
      throw new ApiError(
        403,
        'MANAGER_OVERRIDE_REQUIRED',
        `${actionLabel} cần mã PIN xác nhận của Chủ quán hoặc Quản lý`
      );
    }
    const key = `${req.auth.ip}:${staff.id}`;
    const chk = overrideLimiter.check(key);
    if (!chk.allowed) {
      throw new ApiError(
        429,
        'OVERRIDE_LOCKED',
        `Nhập sai PIN quản lý quá nhiều lần. Vui lòng thử lại sau ${chk.retryAfterSec} giây.`,
        { retryAfterSec: chk.retryAfterSec },
        { 'Retry-After': String(chk.retryAfterSec) }
      );
    }
    if (!isValidPin(rawPin)) {
      overrideLimiter.recordFailure(key);
      auditForReq(req, { action: 'auth.override_failed', entity_type: 'auth', entity_id: staff.staff_code, detail: `Nhập PIN duyệt quản lý không hợp lệ cho ${actionLabel}` });
      throw new ApiError(403, 'INVALID_OVERRIDE_PIN', 'Mã PIN Quản lý không hợp lệ');
    }
    const managers = db.listManagerAuthRows();
    const matched = managers.find((mgr) => verifyPin(rawPin, mgr.pin_hash, mgr.pin_salt));
    if (!matched) {
      overrideLimiter.recordFailure(key);
      auditForReq(req, { action: 'auth.override_failed', entity_type: 'auth', entity_id: staff.staff_code, detail: `Từ chối duyệt quản lý cho ${actionLabel} (sai PIN)` });
      throw new ApiError(403, 'INVALID_OVERRIDE_PIN', 'Mã PIN Quản lý không chính xác');
    }
    overrideLimiter.reset(key);
    return { id: matched.id, staff_code: matched.staff_code, name: matched.name, role: matched.role };
  }

  async function requireManagerOverrideAsync(
    req,
    overridePin,
    actionLabel = 'Thao tác nhạy cảm',
    bypassPerm = '',
    { ownerOnly = false, overrideQrToken = '', forceVerifyToken = false } = {}
  ) {
    const staff = requireAuth(req);
    const rawQr = String(overrideQrToken ?? '').trim();
    if (!forceVerifyToken) {
      if (!ownerOnly && isOwner(staff)) return staff;
      if (!ownerOnly && bypassPerm && staffCan(staff, bypassPerm)) {
        return staff;
      }
      if (!ownerOnly && !bypassPerm && hasRole(staff.role, ['manager'])) {
        return staff;
      }
    }
    const key = `${req.auth.ip}:${staff.id}`;
    if (rawQr) {
      const chk = overrideLimiter.check(key);
      if (!chk.allowed) {
        throw new ApiError(
          429,
          'OVERRIDE_LOCKED',
          `Xác minh duyệt quản lý thất bại quá nhiều lần. Vui lòng thử lại sau ${chk.retryAfterSec} giây.`,
          { retryAfterSec: chk.retryAfterSec },
          { 'Retry-After': String(chk.retryAfterSec) }
        );
      }
      const v = verifyEmployeeQrBadge(rawQr);
      if (!v.ok) {
        overrideLimiter.recordFailure(key);
        auditForReq(req, { action: 'auth.override_failed', entity_type: 'auth', entity_id: staff.staff_code, detail: `Từ chối duyệt thẻ QR cho ${actionLabel} (${v.code})` });
        throw new ApiError(v.status, v.code, v.message);
      }
      const holder = v.staff;
      const allowed = ownerOnly
        ? isOwner(holder)
        : isOwner(holder) || hasRole(holder.role, ['manager']) || (bypassPerm && staffCan(holder, bypassPerm));
      if (!allowed) {
        overrideLimiter.recordFailure(key);
        auditForReq(req, { action: 'auth.override_failed', entity_type: 'auth', entity_id: staff.staff_code, detail: `Thẻ QR ${holder.staff_code} không đủ quyền duyệt cho ${actionLabel}` });
        throw new ApiError(
          403,
          ownerOnly ? 'OWNER_ONLY' : 'FORBIDDEN',
          ownerOnly
            ? `${actionLabel} cần thẻ QR xác nhận của Chủ quán (owner)`
            : `${actionLabel} cần thẻ QR xác nhận của Chủ quán hoặc Quản lý`
        );
      }
      overrideLimiter.reset(key);
      return { id: holder.id, staff_code: holder.staff_code, name: holder.name, role: holder.role };
    }

    const rawPin = String(overridePin ?? '').trim();
    if (!rawPin) {
      throw new ApiError(
        403,
        ownerOnly ? 'OWNER_OVERRIDE_REQUIRED' : 'MANAGER_OVERRIDE_REQUIRED',
        ownerOnly
          ? `${actionLabel} cần mã PIN hoặc thẻ QR xác nhận của Chủ quán (owner)`
          : `${actionLabel} cần mã PIN hoặc thẻ QR xác nhận của Chủ quán hoặc Quản lý`
      );
    }
    const chk = overrideLimiter.check(key);
    if (!chk.allowed) {
      throw new ApiError(
        429,
        'OVERRIDE_LOCKED',
        `Nhập sai PIN quản lý quá nhiều lần. Vui lòng thử lại sau ${chk.retryAfterSec} giây.`,
        { retryAfterSec: chk.retryAfterSec },
        { 'Retry-After': String(chk.retryAfterSec) }
      );
    }
    if (!isValidPin(rawPin)) {
      overrideLimiter.recordFailure(key);
      auditForReq(req, { action: 'auth.override_failed', entity_type: 'auth', entity_id: staff.staff_code, detail: `Nhập PIN duyệt không hợp lệ cho ${actionLabel}` });
      throw new ApiError(403, 'INVALID_OVERRIDE_PIN', ownerOnly ? 'Mã PIN Chủ quán không hợp lệ' : 'Mã PIN Quản lý không hợp lệ');
    }
    const managers = db.listManagerAuthRows().filter((m) => (ownerOnly ? String(m.role).toLowerCase() === 'owner' : true));
    let matched = null;
    for (let i = 0; i < managers.length; i++) {
      const mgr = managers[i];
      const ok = await verifyPinAsync(rawPin, mgr.pin_hash, mgr.pin_salt);
      if (ok) {
        matched = mgr;
        break;
      }
    }
    if (!matched) {
      overrideLimiter.recordFailure(key);
      auditForReq(req, { action: 'auth.override_failed', entity_type: 'auth', entity_id: staff.staff_code, detail: `Từ chối duyệt cho ${actionLabel} (sai PIN)` });
      throw new ApiError(403, 'INVALID_OVERRIDE_PIN', ownerOnly ? 'Mã PIN Chủ quán không chính xác' : 'Mã PIN Quản lý không chính xác');
    }
    overrideLimiter.reset(key);
    return { id: matched.id, staff_code: matched.staff_code, name: matched.name, role: matched.role };
  }

  function enforcePanicLockdown(settingsArg) {
    const s = settingsArg || formatStoreSettings(db.getSettings());
    if (s.panic_lockdown_enabled === 1) {
      throw new ApiError(
        503,
        'SERVICE_LOCKDOWN',
        s.panic_lockdown_message ||
          'Nhà hàng tạm ngưng nhận đơn QR trực tuyến. Quý khách vui lòng gọi nhân viên tại bàn để được hỗ trợ ngay.'
      );
    }
  }

  const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;

  function readIdempotencyKey(req) {
    const raw = req && req.headers && req.headers['idempotency-key'];
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const key = String(raw).trim();
    if (!IDEMPOTENCY_KEY_RE.test(key)) {
      throw new ApiError(
        400,
        'INVALID_IDEMPOTENCY_KEY',
        'Idempotency-Key phải dài 8–128 ký tự và chỉ chứa A-Z, a-z, 0-9, ., _, :, -'
      );
    }
    if (key.toLowerCase().startsWith('webhook_evt:')) {
      throw new ApiError(
        400,
        'INVALID_IDEMPOTENCY_KEY',
        'Idempotency-Key không được bắt đầu bằng tiền tố hệ thống webhook_evt:'
      );
    }
    return key;
  }

  function hashRequestPayload(body) {
    return crypto.createHash('sha256').update(JSON.stringify(body || {}), 'utf8').digest('hex');
  }

  function checkIdempotencyReplay(req, res, method, reqPath, body) {
    const rawKey = readIdempotencyKey(req);
    if (!rawKey || typeof db.getIdempotencyKey !== 'function') return { key: null, requestHash: '', replayed: false };
    if (typeof db.pruneExpiredIdempotencyKeys === 'function') {
      db.pruneExpiredIdempotencyKeys();
    }
    const key = `client_idem:${method}:${reqPath}:${rawKey}`;
    const requestHash = hashRequestPayload(body);
    const existing = db.getIdempotencyKey(key);
    if (existing) {
      if (existing.method !== method || existing.path !== reqPath || existing.request_hash !== requestHash) {
        throw new ApiError(
          409,
          'IDEMPOTENCY_KEY_REUSED',
          'Idempotency-Key đã được sử dụng cho một yêu cầu khác (khác đường dẫn hoặc nội dung)'
        );
      }
      let payload;
      try {
        payload = JSON.parse(existing.response_json);
      } catch (_) {
        payload = { ok: true };
      }
      sendJson(res, Number(existing.status_code) || 200, payload, { 'X-Idempotent-Replay': '1' });
      return { key, requestHash, replayed: true };
    }
    return { key, requestHash, replayed: false };
  }

  function saveIdempotencyResponse(idem, method, reqPath, statusCode, payload) {
    if (!idem || !idem.key || typeof db.saveIdempotencyKey !== 'function') return;
    try {
      db.saveIdempotencyKey({
        key: idem.key,
        method,
        path: reqPath,
        request_hash: idem.requestHash,
        status_code: statusCode,
        response_json: JSON.stringify(payload),
        expires_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
      });
    } catch (_) {}
  }

  function sendJsonIdem(res, statusCode, payload, idem, method, reqPath) {
    saveIdempotencyResponse(idem, method, reqPath, statusCode, payload);
    sendJson(res, statusCode, payload);
  }

  function isPublicRequest(method, pathname) {
    if (method === 'GET') {
      if (
        pathname === '/api/health' ||
        pathname === '/api/ready' ||
        pathname === '/api/menu' ||
        pathname === '/api/tables' ||
        pathname === '/api/tables/public' ||
        pathname === '/api/settings' ||
        pathname === '/api/settings/public' ||
        pathname === '/api/qr' ||
        pathname === '/api/qr/status' ||
        pathname === '/api/qr/my-session' ||
        pathname === '/api/qr/session' ||
        pathname === '/api/qr/bill' ||
        pathname === '/api/i18n/config' ||
        /^\/api\/i18n\/bundle\/[^/]+$/.test(pathname) ||
        pathname === '/api/promotions' ||
        pathname === '/api/bootstrap' ||
        pathname === '/api/auth/me' ||
        pathname === '/api/auth/demo-hints' ||
        pathname === '/api/clock/status' ||
        /^\/api\/tables\/[^/]+\/session$/.test(pathname)
      ) {
        return true;
      }
      return false;
    }
    if (method === 'POST') {
      if (
        pathname === '/api/auth/login' ||
        pathname === '/api/auth/login-qr' ||
        pathname === '/api/auth/logout' ||
        pathname === '/api/clock/punch' ||
        pathname === '/api/orders' ||
        pathname === '/api/alerts' ||
        pathname === '/api/reservations' ||
        pathname === '/api/qr/verify' ||
        pathname === '/api/qr/enter' ||
        pathname === '/api/qr/session/join' ||
        pathname === '/api/qr/session/update-qty' ||
        pathname === '/api/qr/pay-claim' ||
        pathname === '/api/i18n/translate' ||
        pathname === '/api/webhooks/vietqr' ||
        /^\/api\/orders\/[^/]+\/items$/.test(pathname)
      ) {
        return true;
      }
      return false;
    }
    return false;
  }

  function isDeferredOpsRequest(method, pathname) {
    if (method === 'GET') {
      return (
        pathname === '/api/orders' ||
        /^\/api\/orders\/[^/]+$/.test(pathname) ||
        pathname === '/api/stations' ||
        pathname === '/api/alerts' ||
        pathname === '/api/reservations' ||
        pathname === '/api/pos/qr-payments'
      );
    }
    if (method === 'POST') {
      return (
        pathname === '/api/kitchen/batch' ||
        pathname === '/api/hall/serve-batch' ||
        /^\/api\/reservations\/[^/]+\/check-in$/.test(pathname) ||
        /^\/api\/orders\/[^/]+\/(move-table|merge-table)$/.test(pathname)
      );
    }
    if (method === 'PATCH') {
      return (
        /^\/api\/order-items\/[^/]+$/.test(pathname) ||
        /^\/api\/alerts\/[^/]+\/resolve$/.test(pathname) ||
        /^\/api\/pos\/tables\/[^/]+\/party-size$/.test(pathname)
      );
    }
    return false;
  }

  function enforceRbacGate(req, method, pathname) {
    // Self-service auth routes
    if (pathname === '/api/auth/change-pin' || pathname === '/api/auth/verify-override') {
      requireAuth(req);
      return;
    }
    if (isPublicRequest(method, pathname)) return;

    // Deferred operational routes: allow anonymous (no cookie), reject revoked/invalid hv_session cookie with 401!
    if (isDeferredOpsRequest(method, pathname)) {
      if (req.auth && req.auth.sessionInvalid) {
        throw new ApiError(
          401,
          'SESSION_INVALID',
          'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
          {},
          { 'Set-Cookie': buildClearSessionCookie({ isSecure: isRequestHttps(req) }) }
        );
      }
      if (!req.auth || !req.auth.authenticated) {
        return;
      }
      // If authenticated, fall through to enforce RBAC permissions below
    }

    // Require login for everything else
    requireAuth(req);

    // Owner-only Employee QR Badge Studio (MUST precede /api/admin/staff generic RBAC rule!)
    if (
      (pathname === '/api/admin/staff-badges' && method === 'GET') ||
      (/^\/api\/admin\/staff\/[^/]+\/badge\/(issue|revoke)$/.test(pathname) && method === 'POST')
    ) {
      requireOwner(req, 'Chỉ Chủ quán (owner) mới được truy cập Xưởng thẻ QR nhân viên');
      return;
    }

    // Granular Permissions API (Wave 8)
    if (pathname === '/api/admin/permissions' && method === 'GET') {
      requirePermission(req, 'action:permissions_manage', 'Chỉ Chủ quán hoặc người được uỷ quyền mới xem được ma trận phân quyền');
      return;
    }
    if (
      /^\/api\/admin\/permissions\/(roles|staff)\/[^/]+$/.test(pathname) &&
      (method === 'PUT' || method === 'PATCH')
    ) {
      requireOwner(req, 'Chỉ Chủ quán (owner) mới được thay đổi phân quyền');
      return;
    }

    // Rotating QR keys & Local AI i18n Admin APIs (M3)
    if (pathname === '/api/admin/qr-keys/rotate' && method === 'POST') {
      requireAnyPermission(req, ['admin:tables', 'admin:settings']);
      return;
    }
    if (pathname === '/api/admin/settings/language' && method === 'PUT') {
      requirePermission(req, 'admin:settings');
      return;
    }
    if (pathname === '/api/admin/i18n/translate-all' && method === 'POST') {
      requireAnyPermission(req, ['admin:settings', 'admin:menu']);
      return;
    }
    if (pathname === '/api/admin/i18n/status' && method === 'GET') {
      requireAnyPermission(req, ['admin:settings', 'view:admin']);
      return;
    }

    // Emergency recovery, integrity, sessions, lockdown (Red-Team Wave Contracts #1–#5)
    if (
      (pathname === '/api/admin/health/integrity' && method === 'GET') ||
      (pathname === '/api/admin/db/integrity-check' && method === 'POST')
    ) {
      requireAnyPermission(req, ['view:admin', 'admin:audit']);
      return;
    }
    if (pathname === '/api/admin/backup/sqlite' && method === 'GET') {
      requireOwner(req, 'Chỉ Chủ quán (owner) mới được tải bản sao lưu SQLite nhị phân');
      return;
    }
    if (pathname === '/api/admin/restore' && method === 'POST') {
      requireOwner(req, 'Chỉ Chủ quán (owner) mới được khôi phục dữ liệu hệ thống');
      return;
    }
    if (pathname === '/api/admin/sessions/revoke-all' && method === 'POST') {
      requireOwner(req, 'Chỉ Chủ quán (owner) mới được thu hồi toàn bộ phiên đăng nhập');
      return;
    }
    if (pathname === '/api/admin/sessions' || /^\/api\/admin\/sessions\/[^/]+(?:\/revoke)?$/.test(pathname)) {
      requireAnyPermission(req, ['admin:staff', 'admin:audit']);
      return;
    }
    if (pathname === '/api/admin/security/lockdown' && method === 'POST') {
      requireAnyPermission(req, ['admin:settings', 'admin:audit']);
      return;
    }

    // Kitchen stations
    if (pathname === '/api/stations' && method === 'GET') {
      requireAnyPermission(req, ['view:kitchen', 'view:hall', 'view:pos', 'view:admin', 'admin:features']);
      return;
    }
    if (pathname.startsWith('/api/admin/stations')) {
      requirePermission(req, 'admin:features');
      return;
    }
    // Kitchen / Voice Bump
    if (pathname === '/api/kitchen/batch' || pathname === '/api/kitchen/voice-bump') {
      requirePermission(req, 'action:kitchen_bump');
      return;
    }
    // Hall
    if (pathname === '/api/hall/serve-batch') {
      requirePermission(req, 'action:hall_serve');
      return;
    }
    // QR approval queue
    if (/^\/api\/orders\/[^/]+\/(approve-qr|reject-qr)$/.test(pathname) && method === 'POST') {
      requirePermission(req, 'action:qr_approve');
      return;
    }
    // Order item status updates
    if (/^\/api\/order-items\/[^/]+$/.test(pathname) && method === 'PATCH') {
      requireAnyPermission(req, ['action:kitchen_bump', 'action:hall_serve', 'action:pos_order', 'action:pos_void_cancel']);
      return;
    }
    // Alerts read/resolve
    if (pathname === '/api/alerts' && method === 'GET') {
      requireAnyPermission(req, ['view:hall', 'view:pos', 'view:kitchen', 'view:admin']);
      return;
    }
    if (/^\/api\/alerts\/[^/]+\/resolve$/.test(pathname)) {
      requireAnyPermission(req, ['action:hall_serve', 'action:pos_order', 'view:pos']);
      return;
    }
    // Orders read
    if ((pathname === '/api/orders' || /^\/api\/orders\/[^/]+$/.test(pathname)) && method === 'GET') {
      requireAnyPermission(req, ['view:kitchen', 'view:hall', 'view:pos', 'view:admin']);
      return;
    }
    // POS QR Payments & Party-size update
    if (/^\/api\/pos\/tables\/[^/]+\/party-size$/.test(pathname) && method === 'PATCH') {
      requireAnyPermission(req, ['action:hall_serve', 'action:pos_order', 'view:pos']);
      return;
    }
    if (pathname === '/api/pos/qr-payments' || /^\/api\/pos\/qr-payments\/[^/]+\/(verify|reject)$/.test(pathname)) {
      requirePermission(req, 'action:pos_qr_verify');
      return;
    }
    // Shifts & drawer
    if (pathname === '/api/admin/shifts' && method === 'GET') {
      requireAnyPermission(req, ['action:shift_open_close', 'admin:invoices', 'admin:reports']);
      return;
    }
    if (
      (pathname === '/api/admin/shifts/open' ||
        pathname === '/api/admin/shifts/close' ||
        pathname === '/api/admin/shifts/movement' ||
        pathname === '/api/admin/shifts/open-drawer') &&
      method === 'POST'
    ) {
      requireAnyPermission(req, ['action:shift_open_close', 'action:drawer_no_sale', 'action:cash_movement_high']);
      return;
    }
    if (pathname === '/api/admin/drawer/events' && method === 'GET') {
      requireAnyPermission(req, ['action:shift_open_close', 'admin:invoices', 'admin:audit']);
      return;
    }
    // Post-payment invoice adjustments (caller needs pos_invoice_adjust OR cashier pos_checkout + Manager PIN)
    if (/^\/api\/admin\/invoices\/[^/]+\/(adjust|adjustments)$/.test(pathname)) {
      requireAnyPermission(req, ['action:pos_invoice_adjust', 'action:pos_checkout', 'admin:invoices']);
      return;
    }
    // Strict checkout permission (cannot be bypassed by action:pos_order!)
    if (/^\/api\/orders\/[^/]+\/(checkout|split-checkout)$/.test(pathname)) {
      requirePermission(req, 'action:pos_checkout');
      return;
    }
    // POS mutations & invoices & reservations
    if (
      /^\/api\/orders\/[^/]+\/(pricing|move-table|merge-table|cancel)$/.test(pathname) ||
      /^\/api\/invoices\/[^/]+$/.test(pathname)
    ) {
      requireAnyPermission(req, ['action:pos_order', 'action:pos_checkout', 'action:pos_void_cancel']);
      return;
    }
    if (pathname === '/api/reservations' && method === 'GET') {
      requireAnyPermission(req, ['view:hall', 'view:pos', 'view:admin']);
      return;
    }
    if (/^\/api\/reservations\/[^/]+\/check-in$/.test(pathname)) {
      requireAnyPermission(req, ['action:pos_order', 'action:hall_serve', 'view:pos']);
      return;
    }
    if (/^\/api\/reservations\/[^/]+$/.test(pathname)) {
      requireAnyPermission(req, ['action:pos_order', 'action:pos_checkout', 'admin:tables']);
      return;
    }
    // Admin granular tabs (Wave 8)
    if (pathname.startsWith('/api/admin/revenue')) {
      requirePermission(req, 'admin:reports');
      return;
    }
    if (pathname === '/api/admin/invoices' && method === 'GET') {
      requirePermission(req, 'admin:invoices');
      return;
    }
    if (
      pathname.startsWith('/api/admin/menu') ||
      pathname.startsWith('/api/admin/modifiers') ||
      pathname.startsWith('/api/admin/recipes')
    ) {
      requirePermission(req, 'admin:menu');
      return;
    }
    if (pathname.startsWith('/api/admin/inventory')) {
      requirePermission(req, 'admin:inventory');
      return;
    }
    if (pathname.startsWith('/api/admin/customers')) {
      requirePermission(req, 'admin:crm');
      return;
    }
    if (pathname.startsWith('/api/admin/staff')) {
      requirePermission(req, 'admin:staff');
      return;
    }
    if (pathname.startsWith('/api/admin/attendance')) {
      requireAnyPermission(req, ['admin:staff', 'action:attendance_adjust']);
      return;
    }
    if (pathname.startsWith('/api/admin/promotions')) {
      requirePermission(req, 'admin:promos');
      return;
    }
    if (pathname.startsWith('/api/admin/tables')) {
      requirePermission(req, 'admin:tables');
      return;
    }
    if (pathname.startsWith('/api/admin/settings') || (pathname === '/api/settings' && method === 'PUT') || pathname === '/api/network-info') {
      requirePermission(req, 'admin:settings');
      return;
    }
    if (pathname.startsWith('/api/admin/audit-logs') || pathname.startsWith('/api/admin/security/')) {
      requirePermission(req, 'admin:audit');
      return;
    }
    if (pathname === '/api/admin/backup') {
      requirePermission(req, 'action:backup_export');
      return;
    }
    if (pathname.startsWith('/api/admin/')) {
      requireRoles(req, ['owner', 'manager']);
      return;
    }
  }

  function broadcastEvents(events) {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      try {
        if (ev.publicPayload !== undefined) {
          wsHub.broadcast(ev.type, ev.payload, {
            ...(ev.options || {}),
            publicPayload: ev.publicPayload,
          });
        } else {
          wsHub.broadcast(ev.type, ev.payload, ev.options || undefined);
        }
      } catch (_) {}
    }
  }

  async function handleApi(req, res, parsedUrlArg) {
    let url;
    try {
      url =
        parsedUrlArg ||
        new URL(req.url || '/api', `http://${(req.headers && req.headers.host) || 'localhost'}`);
    } catch (_) {
      sendError(res, new ApiError(400, 'INVALID_URL', 'Đường dẫn yêu cầu không hợp lệ'));
      return true;
    }

    const method = String(req.method || 'GET').toUpperCase();
    const pathname =
      url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;

    try {
      let m;
      const auth = resolveAuth(req);
      const isMutation = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';

      // Global CSRF Origin/Referer check on all state-changing mutations (BE-026 + deferred-auth ops).
      // isSafeSameOrigin(req) permits requests with neither Origin nor Referer (CLI/curl/webhook/tests)
      // and rejects cross-origin, cross-port, opaque "null", or non-http(s) Origin/Referer.
      if (isMutation && !isSafeSameOrigin(req)) {
        throw new ApiError(403, 'CSRF_REJECTED', 'Yêu cầu bị từ chối do nguồn gốc không hợp lệ');
      }

      /* ====================================================================
         GROUP 0: AUTH, RBAC, EMPLOYEE TIME CLOCK & SECURITY ANOMALIES
         ==================================================================== */

      // GET /api/auth/me
      if (method === 'GET' && pathname === '/api/auth/me') {
        if (auth.sessionInvalid) {
          sendJson(
            res,
            401,
            {
              ok: false,
              authenticated: false,
              is_owner: false,
              permissions: [],
              staff: null,
              code: 'SESSION_INVALID',
              error: 'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
              details: {},
            },
            { 'Set-Cookie': buildClearSessionCookie({ isSecure: isRequestHttps(req) }) }
          );
          return true;
        }
        const enriched = auth.authenticated && auth.staff ? enrichStaffWithAttendance(auth.staff) : null;
        sendJson(res, 200, {
          ok: true,
          authenticated: Boolean(enriched),
          is_owner: Boolean(enriched && enriched.is_owner),
          permissions: enriched ? (enriched.permissions || []) : [],
          staff: enriched,
        });
        return true;
      }

      // GET /api/auth/demo-hints (BE-022: fail closed in production unless HV_DEMO_HINTS=1)
      if (method === 'GET' && pathname === '/api/auth/demo-hints') {
        const isProd = process.env.NODE_ENV === 'production';
        const enabled = isProd
          ? process.env.HV_DEMO_HINTS === '1'
          : process.env.HV_DEMO_HINTS !== '0';
        if (!enabled) {
          sendJson(res, 200, { ok: true, enabled: false, accounts: [] });
          return true;
        }
        const allStaff = db.listStaff().items;
        const accounts = allStaff
          .filter((s) => s.active === 1 && s.must_change_pin === 1 && DEMO_STAFF_PINS[s.staff_code])
          .sort((a, b) => (a.role === 'owner' ? 0 : 1) - (b.role === 'owner' ? 0 : 1) || String(a.staff_code).localeCompare(String(b.staff_code)))
          .map((s) => ({
            staff_code: s.staff_code,
            name: s.name,
            role: s.role,
            is_owner: s.role === 'owner',
            demo_pin: DEMO_STAFF_PINS[s.staff_code],
          }));
        sendJson(res, 200, { ok: true, enabled: accounts.length > 0, accounts });
        return true;
      }

      // POST /api/auth/login
      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const staffCode = String(body.staff_code ?? '').trim().toUpperCase();
        const pin = String(body.pin ?? '').trim();
        if (!staffCode || !pin) {
          throw new ApiError(400, 'INVALID_CREDENTIALS', 'Vui lòng nhập đầy đủ mã nhân viên và PIN');
        }
        if (staffCode.length > 24 || !/^[A-Z0-9_-]{2,24}$/.test(staffCode)) {
          loginIpLimiter.recordFailure(auth.ip);
          throw new ApiError(401, 'INVALID_CREDENTIALS', 'Mã nhân viên hoặc PIN không chính xác');
        }
        const ipKey = auth.ip;
        const acctKey = `${auth.ip}:${staffCode}`;
        const ipChk = loginIpLimiter.check(ipKey);
        if (!ipChk.allowed) {
          throw new ApiError(
            429,
            'TOO_MANY_ATTEMPTS',
            `Quá nhiều lần đăng nhập sai từ thiết bị này. Thử lại sau ${ipChk.retryAfterSec} giây.`,
            { retryAfterSec: ipChk.retryAfterSec },
            { 'Retry-After': String(ipChk.retryAfterSec) }
          );
        }
        const acctChk = loginAcctLimiter.check(acctKey);
        if (!acctChk.allowed) {
          throw new ApiError(
            423,
            'ACCOUNT_LOCKED',
            `Tài khoản đang bị tạm khóa. Vui lòng thử lại sau ${acctChk.retryAfterSec} giây.`,
            { retryAfterSec: acctChk.retryAfterSec },
            { 'Retry-After': String(acctChk.retryAfterSec) }
          );
        }

        const staffRow = db.getStaffAuthByCode(staffCode);
        const nowIso = new Date().toISOString();
        if (!staffRow || Number(staffRow.active) !== 1) {
          loginIpLimiter.recordFailure(ipKey);
          const f = loginAcctLimiter.recordFailure(acctKey);
          auditForReq(req, { action: 'auth.login_failed', entity_type: 'auth', entity_id: staffCode, detail: `Đăng nhập thất bại: không tìm thấy tài khoản hoạt động ${staffCode}` }, nowIso);
          throw new ApiError(401, 'INVALID_CREDENTIALS', 'Mã nhân viên hoặc PIN không chính xác', { attemptsLeft: Math.max(0, 5 - (f.count || 1)) });
        }

        if (staffRow.locked_until && Date.parse(staffRow.locked_until) > Date.now()) {
          const retryAfterSec = Math.max(1, Math.ceil((Date.parse(staffRow.locked_until) - Date.now()) / 1000));
          throw new ApiError(
            423,
            'ACCOUNT_LOCKED',
            `Tài khoản ${staffCode} đang bị tạm khóa. Vui lòng thử lại sau ${retryAfterSec} giây.`,
            { retryAfterSec },
            { 'Retry-After': String(retryAfterSec) }
          );
        }

        const pinOk = isValidPin(pin) && (await verifyPinAsync(pin, staffRow.pin_hash, staffRow.pin_salt));
        if (!pinOk) {
          loginIpLimiter.recordFailure(ipKey);
          loginAcctLimiter.recordFailure(acctKey);
          const failState = db.recordStaffLoginFailure(staffRow.id, { maxAttempts: 5, lockMs: 5 * 60 * 1000, nowIso });
          const attemptsLeft = Math.max(0, 5 - failState.failed_attempts);
          if (failState.locked) {
            auditForReq(req, {
              _staff: { id: staffRow.id, staff_code: staffRow.staff_code, name: staffRow.name, role: staffRow.role },
              action: 'auth.lockout',
              entity_type: 'staff',
              entity_id: String(staffRow.id),
              detail: `Khóa tạm 5 phút do nhập sai PIN 5 lần liên tiếp`,
            }, nowIso);
            throw new ApiError(
              423,
              'ACCOUNT_LOCKED',
              `Nhập sai PIN 5 lần — tài khoản ${staffCode} bị tạm khóa 5 phút.`,
              { retryAfterSec: 300, attemptsLeft: 0 },
              { 'Retry-After': '300' }
            );
          }
          auditForReq(req, {
            _staff: { id: staffRow.id, staff_code: staffRow.staff_code, name: staffRow.name, role: staffRow.role },
            action: 'auth.login_failed',
            entity_type: 'staff',
            entity_id: String(staffRow.id),
            detail: `Sai mã PIN (còn ${attemptsLeft} lần thử)`,
          }, nowIso);
          throw new ApiError(
            401,
            'INVALID_CREDENTIALS',
            `Mã PIN không chính xác (còn ${attemptsLeft} lần thử)`,
            { attemptsLeft }
          );
        }

        // BE-024: Reset only per-account limiter on success, never IP-wide limiter!
        loginAcctLimiter.reset(acctKey);
        db.resetStaffLoginFailures(staffRow.id, nowIso);
        const liveStaff = db.getStaffById(staffRow.id);
        enforceLoginRequirements(req, liveStaff, body, nowIso);
        const rawToken = generateSessionToken();
        const tokenHash = hashToken(rawToken);
        const expiresAt = new Date(Date.now() + SESSION_TTL_SEC * 1000).toISOString();
        db.createSession({
          token_hash: tokenHash,
          staff_id: staffRow.id,
          staff_code: staffRow.staff_code,
          role: staffRow.role,
          ip_address: auth.ip,
          user_agent: String((req.headers && req.headers['user-agent']) || ''),
          expires_at: expiresAt,
        }, nowIso);
        const safeStaff = enrichStaffWithAttendance(liveStaff);
        auditForReq(req, {
          _staff: safeStaff,
          action: 'auth.login_ok',
          entity_type: 'staff',
          entity_id: String(safeStaff.id),
          detail: `Đăng nhập thành công (${safeStaff.role})`,
        }, nowIso);
        const cookieStr = buildSessionCookie(rawToken, {
          maxAgeSec: SESSION_TTL_SEC,
          isSecure: isRequestHttps(req),
        });
        sendJson(
          res,
          200,
          {
            ok: true,
            is_owner: Boolean(safeStaff.is_owner),
            permissions: safeStaff.permissions || [],
            staff: safeStaff,
          },
          { 'Set-Cookie': cookieStr }
        );
        return true;
      }

      // POST /api/auth/logout
      if (method === 'POST' && pathname === '/api/auth/logout') {
        const nowIso = new Date().toISOString();
        if (auth.tokenHash) {
          db.revokeSession(auth.tokenHash, nowIso);
          if (typeof wsHub.disconnectByTokenHash === 'function') {
            wsHub.disconnectByTokenHash(auth.tokenHash, {
              scope: 'single',
              session_ref: auth.tokenHash.slice(0, 12),
              staff_id: auth.staff ? auth.staff.id : null,
            });
          }
          if (auth.staff) {
            auditForReq(req, {
              action: 'auth.logout',
              entity_type: 'staff',
              entity_id: String(auth.staff.id),
              detail: 'Đăng xuất khỏi phiên làm việc',
            }, nowIso);
          }
        }
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildClearSessionCookie({ isSecure: isRequestHttps(req) }) });
        return true;
      }

      // POST /api/auth/change-pin
      if (method === 'POST' && pathname === '/api/auth/change-pin') {
        const me = requireAuth(req);
        const limKey = `chpin:${auth.ip}:${me.id}`;
        const limChk = overrideLimiter.check(limKey);
        if (!limChk.allowed) {
          throw new ApiError(
            429,
            'TOO_MANY_ATTEMPTS',
            `Nhập sai PIN hiện tại quá nhiều lần. Vui lòng thử lại sau ${limChk.retryAfterSec} giây.`,
            { retryAfterSec: limChk.retryAfterSec },
            { 'Retry-After': String(limChk.retryAfterSec) }
          );
        }
        const body = await readJsonBody(req);
        const currentPin = String(body.current_pin ?? '').trim();
        const newPin = String(body.new_pin ?? '').trim();
        const full = db.getStaffAuthById(me.id);
        const curOk = full && (await verifyPinAsync(currentPin, full.pin_hash, full.pin_salt));
        if (!curOk) {
          overrideLimiter.recordFailure(limKey);
          auditForReq(req, {
            action: 'auth.pin_change_failed',
            entity_type: 'staff',
            entity_id: String(me.id),
            detail: 'Nhập sai mã PIN hiện tại khi đổi PIN',
          });
          throw new ApiError(401, 'INVALID_CURRENT_PIN', 'Mã PIN hiện tại không chính xác');
        }
        overrideLimiter.reset(limKey);
        if (!isValidPin(newPin)) {
          throw new ApiError(400, 'INVALID_PIN_FORMAT', 'Mã PIN mới phải gồm 4 đến 8 chữ số');
        }
        if (isWeakSequentialPin(newPin) || newPin === currentPin) {
          throw new ApiError(400, 'WEAK_PIN', 'Mã PIN mới không được trùng PIN cũ hoặc lặp một chữ số');
        }
        const nowIso = new Date().toISOString();
        const { hash, salt } = await hashPinAsync(newPin);
        db.updateStaffPin(me.id, { pin_hash: hash, pin_salt: salt, must_change_pin: 0 }, nowIso);
        db.revokeOtherSessionsForStaff(me.id, auth.tokenHash, nowIso);
        if (typeof wsHub.disconnectByStaffId === 'function') {
          wsHub.disconnectByStaffId(me.id, {
            keepTokenHash: auth.tokenHash,
            payload: { scope: 'staff_pin_change', staff_id: me.id },
          });
        }
        auditForReq(req, {
          action: 'auth.pin_change',
          entity_type: 'staff',
          entity_id: String(me.id),
          detail: 'Đổi mã PIN cá nhân và thu hồi các phiên thiết bị khác',
        }, nowIso);
        sendJson(res, 200, { ok: true, staff: enrichStaffWithAttendance(db.getStaffById(me.id)) });
        return true;
      }

      // POST /api/auth/login-qr (RSA-2048 + AES-256-GCM Employee QR Badge login with live SQLite permissions)
      if (method === 'POST' && pathname === '/api/auth/login-qr') {
        const ipKey = auth.ip;
        const ipChk = loginIpLimiter.check(ipKey);
        if (!ipChk.allowed) {
          throw new ApiError(
            429,
            'TOO_MANY_ATTEMPTS',
            `Quá nhiều lần đăng nhập sai từ thiết bị này. Thử lại sau ${ipChk.retryAfterSec} giây.`,
            { retryAfterSec: ipChk.retryAfterSec },
            { 'Retry-After': String(ipChk.retryAfterSec) }
          );
        }
        const body = await readJsonBody(req);
        const rawQr = typeof body.qr_token === 'string'
          ? body.qr_token
          : typeof body.token === 'string'
          ? body.token
          : '';
        const nowIso = new Date().toISOString();
        const v = verifyEmployeeQrBadge(rawQr);
        if (!v.ok) {
          loginIpLimiter.recordFailure(ipKey);
          auditForReq(req, {
            action: 'auth.login_qr_failed',
            entity_type: 'auth',
            entity_id: 'qr_badge',
            detail: `Đăng nhập thẻ QR thất bại (${v.code})`,
          }, nowIso);
          throw new ApiError(
            v.status,
            v.code,
            v.message,
            v.retryAfterSec ? { retryAfterSec: v.retryAfterSec } : {},
            v.retryAfterSec ? { 'Retry-After': String(v.retryAfterSec) } : {}
          );
        }

        db.resetStaffLoginFailures(v.staffRow.id, nowIso);
        enforceLoginRequirements(req, v.staff, body, nowIso);
        const rawToken = generateSessionToken();
        const tokenHash = hashToken(rawToken);
        const expiresAt = new Date(Date.now() + SESSION_TTL_SEC * 1000).toISOString();
        db.createSession({
          token_hash: tokenHash,
          staff_id: v.staffRow.id,
          staff_code: v.staffRow.staff_code,
          role: v.staffRow.role,
          ip_address: auth.ip,
          user_agent: String((req.headers && req.headers['user-agent']) || ''),
          expires_at: expiresAt,
        }, nowIso);
        const safeStaff = enrichStaffWithAttendance(v.staff);
        auditForReq(req, {
          _staff: safeStaff,
          action: 'auth.login_qr_ok',
          entity_type: 'staff',
          entity_id: String(safeStaff.id),
          detail: `Đăng nhập bằng thẻ QR nhân viên thành công (${safeStaff.role}, v${v.unsealed.badgeVersion})`,
        }, nowIso);
        const cookieStr = buildSessionCookie(rawToken, {
          maxAgeSec: SESSION_TTL_SEC,
          isSecure: isRequestHttps(req),
        });
        sendJson(
          res,
          200,
          {
            ok: true,
            is_owner: Boolean(safeStaff.is_owner),
            permissions: safeStaff.permissions || [],
            staff: safeStaff,
          },
          { 'Set-Cookie': cookieStr }
        );
        return true;
      }

      // POST /api/auth/verify-override
      if (method === 'POST' && pathname === '/api/auth/verify-override') {
        requireAuth(req);
        const body = await readJsonBody(req);
        const rawQr = String(body.qr_token ?? body.override_qr_token ?? '').trim();
        const mgr = await requireManagerOverrideAsync(req, body.pin, 'Xác minh Quản lý', '', {
          overrideQrToken: rawQr,
          forceVerifyToken: Boolean(rawQr),
        });
        const info = { id: mgr.id, staff_code: mgr.staff_code, name: mgr.name, role: mgr.role };
        sendJson(res, 200, { ok: true, manager: info, authorizer: info, staff: info });
        return true;
      }

      // GET /api/clock/status (public summary; activeStaff only for manager)
      if (method === 'GET' && pathname === '/api/clock/status') {
        const live = db.listLiveAttendance();
        const workingCount = live.filter((r) => r.status === 'working').length;
        const onBreakCount = live.filter((r) => r.status === 'on_break').length;
        const isMgr = auth.authenticated && auth.staff && hasRole(auth.staff.role, ['manager']);
        sendJson(res, 200, {
          ok: true,
          serverTime: new Date().toISOString(),
          workingCount,
          onBreakCount,
          ...(isMgr ? { activeStaff: live } : {}),
        });
        return true;
      }

      // POST /api/clock/punch (Employee QR Badge OR PIN-verified anti-buddy-punching, BE-004 + M3)
      if (method === 'POST' && pathname === '/api/clock/punch') {
        const ipChk = clockIpLimiter.check(auth.ip);
        if (!ipChk.allowed) {
          throw new ApiError(429, 'RATE_LIMITED', `Quá nhiều lượt chấm công. Thử lại sau ${ipChk.retryAfterSec}s.`, { retryAfterSec: ipChk.retryAfterSec }, { 'Retry-After': String(ipChk.retryAfterSec) });
        }
        const body = await readJsonBody(req);
        const rawQr = typeof body.qr_token === 'string' ? body.qr_token.trim() : '';
        const staffCode = String(body.staff_code ?? '').trim().toUpperCase();
        const pin = String(body.pin ?? '').trim();
        const action = String(body.action ?? '').trim().toLowerCase();
        const note = String(body.note ?? '').trim().slice(0, 240);
        if (!['clock_in', 'break_start', 'break_end', 'clock_out'].includes(action)) {
          throw new ApiError(400, 'INVALID_CLOCK_ACTION', 'Thao tác chấm công không hợp lệ');
        }
        const nowIso = new Date().toISOString();
        let staffRow = null;
        let safeStaff = null;

        if (rawQr) {
          const v = verifyEmployeeQrBadge(rawQr);
          if (!v.ok) {
            clockIpLimiter.recordFailure(auth.ip);
            auditForReq(req, {
              action: 'attendance.punch_qr_failed',
              entity_type: 'attendance',
              entity_id: 'qr_badge',
              detail: `Chấm công thẻ QR thất bại (${v.code})`,
            }, nowIso);
            throw new ApiError(
              v.status,
              v.code,
              v.message,
              v.retryAfterSec ? { retryAfterSec: v.retryAfterSec } : {},
              v.retryAfterSec ? { 'Retry-After': String(v.retryAfterSec) } : {}
            );
          }
          staffRow = v.staffRow;
          safeStaff = v.staff;
          db.resetStaffLoginFailures(staffRow.id, nowIso);
        } else {
          if (!staffCode || !pin) {
            throw new ApiError(400, 'INVALID_CREDENTIALS', 'Vui lòng quét thẻ QR nhân viên hoặc nhập mã nhân viên và PIN cá nhân');
          }
          if (staffCode.length > 24 || !/^[A-Z0-9_-]{2,24}$/.test(staffCode)) {
            clockIpLimiter.recordFailure(auth.ip);
            throw new ApiError(401, 'INVALID_CREDENTIALS', 'Mã nhân viên hoặc PIN chấm công không chính xác');
          }
          const acctKey = `${auth.ip}:${staffCode}`;
          const acctChk = loginAcctLimiter.check(acctKey);
          if (!acctChk.allowed) {
            throw new ApiError(
              423,
              'ACCOUNT_LOCKED',
              `Tài khoản ${staffCode} đang bị tạm khóa. Vui lòng thử lại sau ${acctChk.retryAfterSec} giây.`,
              { retryAfterSec: acctChk.retryAfterSec },
              { 'Retry-After': String(acctChk.retryAfterSec) }
            );
          }
          staffRow = db.getStaffAuthByCode(staffCode);
          if (!staffRow || Number(staffRow.active) !== 1) {
            clockIpLimiter.recordFailure(auth.ip);
            loginAcctLimiter.recordFailure(acctKey);
            throw new ApiError(401, 'INVALID_CREDENTIALS', 'Mã nhân viên hoặc PIN chấm công không chính xác');
          }
          if (staffRow.locked_until && Date.parse(staffRow.locked_until) > Date.now()) {
            const retryAfterSec = Math.max(1, Math.ceil((Date.parse(staffRow.locked_until) - Date.now()) / 1000));
            throw new ApiError(
              423,
              'ACCOUNT_LOCKED',
              `Tài khoản ${staffCode} đang bị tạm khóa. Vui lòng thử lại sau ${retryAfterSec} giây.`,
              { retryAfterSec },
              { 'Retry-After': String(retryAfterSec) }
            );
          }
          const pinOk = isValidPin(pin) && (await verifyPinAsync(pin, staffRow.pin_hash, staffRow.pin_salt));
          if (!pinOk) {
            clockIpLimiter.recordFailure(auth.ip);
            loginAcctLimiter.recordFailure(acctKey);
            const failState = db.recordStaffLoginFailure(staffRow.id, { maxAttempts: 5, lockMs: 5 * 60 * 1000, nowIso });
            if (failState && failState.locked) {
              auditForReq(req, {
                _staff: { id: staffRow.id, staff_code: staffRow.staff_code, name: staffRow.name, role: staffRow.role },
                action: 'auth.lockout',
                entity_type: 'staff',
                entity_id: String(staffRow.id),
                detail: 'Khóa tạm 5 phút do nhập sai PIN chấm công 5 lần liên tiếp',
              }, nowIso);
              throw new ApiError(
                423,
                'ACCOUNT_LOCKED',
                `Nhập sai PIN 5 lần — tài khoản ${staffCode} bị tạm khóa 5 phút.`,
                { retryAfterSec: 300, attemptsLeft: 0 },
                { 'Retry-After': '300' }
              );
            }
            throw new ApiError(401, 'INVALID_CREDENTIALS', 'Mã nhân viên hoặc PIN chấm công không chính xác');
          }
          // Reset only per-account failures; NEVER reset clockIpLimiter on another account's success (BE-004)!
          loginAcctLimiter.reset(acctKey);
          db.resetStaffLoginFailures(staffRow.id, nowIso);
          safeStaff = db.getStaffById(staffRow.id);
        }

        const { record, message } = db.tx(() => {
          const open = db.getOpenAttendanceForStaff(staffRow.id);
          if (action === 'clock_in') {
            if (open) throw new ApiError(409, 'ALREADY_CLOCKED_IN', `${safeStaff.name} đang trong ca làm việc (chưa tan ca)`);
            const shiftLabelMap = { morning: 'Ca sáng', afternoon: 'Ca chiều', evening: 'Ca tối', full: 'Full' };
            const rec = db.insertAttendance({
              staff_id: safeStaff.id,
              staff_code: safeStaff.staff_code,
              staff_name: safeStaff.name,
              role: safeStaff.role,
              shift_label: shiftLabelMap[safeStaff.shift] || 'Ca hiện tại',
              clock_in: nowIso,
              ip_address: auth.ip,
              status: 'working',
              note,
            }, nowIso);
            return { record: rec, message: `Đã vào ca lúc ${getBusinessClock(new Date(nowIso)).hm}` };
          }
          if (!open) throw new ApiError(409, 'NOT_CLOCKED_IN', `${safeStaff.name} chưa chấm công Vào ca`);
          if (action === 'break_start') {
            if (open.status === 'on_break') throw new ApiError(409, 'ALREADY_ON_BREAK', 'Bạn đang ở trạng thái nghỉ giữa ca');
            const rec = db.updateAttendance(open.id, {
              status: 'on_break',
              break_start: nowIso,
              note: note || open.note,
            }, nowIso);
            return { record: rec, message: `Bắt đầu nghỉ giữa ca lúc ${getBusinessClock(new Date(nowIso)).hm}` };
          }
          if (action === 'break_end') {
            if (open.status !== 'on_break') throw new ApiError(409, 'NOT_ON_BREAK', 'Bạn chưa bắt đầu nghỉ giữa ca');
            const rec = db.updateAttendance(open.id, {
              status: 'working',
              break_end: nowIso,
              note: note || open.note,
            }, nowIso);
            return { record: rec, message: `Quay lại ca lúc ${getBusinessClock(new Date(nowIso)).hm}` };
          }
          // clock_out
          const mins = calcAttendanceMinutes({
            clock_in: open.clock_in,
            break_start: open.break_start,
            break_end: open.break_end,
            clock_out: nowIso,
          });
          const rec = db.updateAttendance(open.id, {
            status: 'done',
            clock_out: nowIso,
            worked_minutes: mins.worked_minutes,
            overtime_minutes: mins.overtime_minutes,
            note: note || open.note,
          }, nowIso);
          return {
            record: rec,
            message: `Tan ca thành công — Tổng ${Math.floor(mins.worked_minutes / 60)}g ${mins.worked_minutes % 60}p${mins.overtime_minutes > 0 ? ` (tăng ca ${mins.overtime_minutes}p)` : ''}`,
          };
        });
        auditForReq(req, {
          _staff: safeStaff,
          action: `attendance.${action}`,
          entity_type: 'attendance',
          entity_id: String(record.id),
          detail: `${message}${rawQr ? ' · Thẻ QR' : ''}${note ? ` · ${note}` : ''}`,
        }, nowIso);
        broadcastEvents([{ type: 'attendance:updated', payload: { action, record } }]);
        sendJson(res, 200, { ok: true, record, staff: enrichStaffWithAttendance(safeStaff), message });
        return true;
      }

      // Enforce RBAC gate on all remaining endpoints
      enforceRbacGate(req, method, pathname);

      /* ====================================================================
         M3: ROTATING RSA+AES-256 TABLE QR, 3H GUEST SESSIONS,
             OWNER-ONLY EMPLOYEE QR BADGE STUDIO & LOCAL AI I18N APIS
         ==================================================================== */

      // GET /api/qr/status (public/admin — zero secrets!)
      if (method === 'GET' && pathname === '/api/qr/status') {
        const s = formatStoreSettings(db.getSettings());
        const st = qrCrypto.getStatus();
        sendJson(res, 200, {
          ok: true,
          mode: s.qr_security_mode,
          tableActiveKid: st.tableActiveKid,
          tableGraceKids: st.tableGraceKids,
          tableRevokedCount: st.tableRevokedCount,
          employeeActiveKid: st.employeeActiveKid,
          lastRotatedAt: st.lastRotatedAt,
          nextRotationAt: st.nextRotationAt,
          rotationIntervalSec: s.qr_rotation_interval_sec,
          rotationGraceSec: s.qr_rotation_grace_sec,
          guestSessionTtlSec: s.qr_guest_session_ttl_sec,
          rotation_interval_sec: s.qr_rotation_interval_sec,
          rotation_grace_sec: s.qr_rotation_grace_sec,
          guest_session_ttl_sec: s.qr_guest_session_ttl_sec,
          ttl_sec: s.qr_guest_session_ttl_sec,
        });
        return true;
      }

      // POST /api/qr/verify (public, rate-limited — verifies rotating Table QR before party_size step)
      if (method === 'POST' && pathname === '/api/qr/verify') {
        const vChk = qrVerifyLimiter.check(`qr_ver:${auth.ip}`);
        if (!vChk.allowed) {
          throw new ApiError(429, 'RATE_LIMITED', `Quá nhiều lượt kiểm tra mã QR. Thử lại sau ${vChk.retryAfterSec}s.`, { retryAfterSec: vChk.retryAfterSec }, { 'Retry-After': String(vChk.retryAfterSec) });
        }
        qrVerifyLimiter.recordFailure(`qr_ver:${auth.ip}`);
        const body = await readJsonBody(req);
        const rawInput = typeof body.qr_token === 'string'
          ? body.qr_token
          : typeof body.token === 'string'
          ? body.token
          : typeof body.e === 'string'
          ? body.e
          : typeof body.url === 'string'
          ? body.url
          : '';
        const rawToken = extractRawTableQrToken(rawInput);
        if (!rawToken || rawToken.length > 1024) {
          throw new ApiError(401, 'INVALID_QR_TOKEN', 'Mã QR bàn không hợp lệ');
        }
        const unsealed = qrCrypto.unsealTableQr(rawToken);
        if (!unsealed || !unsealed.ok) {
          const errCode = unsealed && unsealed.code === 'QR_TOKEN_EXPIRED' ? 'QR_TOKEN_EXPIRED' : 'INVALID_QR_TOKEN';
          throw new ApiError(
            401,
            errCode,
            errCode === 'QR_TOKEN_EXPIRED'
              ? 'Mã QR bàn đã hết hạn hoặc đã xoay khóa — vui lòng quét lại mã QR mới trên bàn'
              : 'Mã QR bàn không hợp lệ hoặc bị giả mạo'
          );
        }
        const table = db.findTableByCode(unsealed.tableCode);
        if (!table) {
          throw new ApiError(404, 'TABLE_NOT_FOUND', 'Bàn không tồn tại hoặc đã ngừng phục vụ');
        }
        if (Number(unsealed.rotEpoch) !== Math.max(1, Number(table.qr_token_version) || 1)) {
          throw new ApiError(401, 'QR_TOKEN_EXPIRED', 'Mã QR bàn đã được cấp mới — vui lòng quét mã mới trên bàn');
        }
        assertTableCodeHintsMatch(table.code, { body, url, rawInput });
        const sessions = db.listGuestSessionsByTable(table.code);
        const partySize = sessions.length > 0 ? Math.max(...sessions.map((s) => Number(s.party_size) || 1)) : 0;
        sendJson(res, 200, {
          ok: true,
          valid: true,
          table_code: table.code,
          table_name: table.name,
          zone: table.zone,
          seats: table.seats,
          kid: unsealed.kid,
          exp_sec: unsealed.expSec,
          has_active_session: sessions.length > 0,
          party_size: partySize,
          requires_party_size: true,
        });
        return true;
      }

      // POST /api/qr/enter (public, rate-limited — verifies Table QR + mandatory integer party_size 1..30 -> 3h guest session)
      if (method === 'POST' && pathname === '/api/qr/enter') {
        const s = formatStoreSettings(db.getSettings());
        enforcePanicLockdown(s);
        const eChk = qrEnterLimiter.check(`qr_ent:${auth.ip}`);
        if (!eChk.allowed) {
          throw new ApiError(429, 'RATE_LIMITED', `Quá nhiều lượt vào bàn. Thử lại sau ${eChk.retryAfterSec}s.`, { retryAfterSec: eChk.retryAfterSec }, { 'Retry-After': String(eChk.retryAfterSec) });
        }
        qrEnterLimiter.recordFailure(`qr_ent:${auth.ip}`);
        const body = await readJsonBody(req);
        checkHoneypot(body, req, String(body.table_code || ''));

        const rawInput = typeof body.qr_token === 'string'
          ? body.qr_token
          : typeof body.token === 'string'
          ? body.token
          : typeof body.e === 'string'
          ? body.e
          : typeof body.url === 'string'
          ? body.url
          : '';
        const rawToken = extractRawTableQrToken(rawInput);
        if (!rawToken || rawToken.length > 1024) {
          throw new ApiError(401, 'INVALID_QR_TOKEN', 'Mã QR bàn không hợp lệ');
        }
        const unsealed = qrCrypto.unsealTableQr(rawToken);
        if (!unsealed || !unsealed.ok) {
          const errCode = unsealed && unsealed.code === 'QR_TOKEN_EXPIRED' ? 'QR_TOKEN_EXPIRED' : 'INVALID_QR_TOKEN';
          throw new ApiError(
            401,
            errCode,
            errCode === 'QR_TOKEN_EXPIRED'
              ? 'Mã QR bàn đã hết hạn hoặc đã xoay khóa — vui lòng quét lại mã QR mới trên bàn'
              : 'Mã QR bàn không hợp lệ hoặc bị giả mạo'
          );
        }
        const table = db.findTableByCode(unsealed.tableCode);
        if (!table) {
          throw new ApiError(404, 'TABLE_NOT_FOUND', 'Bàn không tồn tại hoặc đã ngừng phục vụ');
        }
        if (Number(unsealed.rotEpoch) !== Math.max(1, Number(table.qr_token_version) || 1)) {
          throw new ApiError(401, 'QR_TOKEN_EXPIRED', 'Mã QR bàn đã được cấp mới — vui lòng quét mã mới trên bàn');
        }
        assertTableCodeHintsMatch(table.code, { body, url, rawInput });

        const partySize = parseStrictPartySize(body.party_size, 30);
        if (!Number.isFinite(partySize)) {
          throw new ApiError(400, 'INVALID_PARTY_SIZE', 'Vui lòng chọn số lượng khách hợp lệ (1–30 người)');
        }

        const rawGuestToken = generateSessionToken();
        const guestTokenHash = hashToken(rawGuestToken);
        const ttlSec = Math.max(60, Math.min(86400, Math.round(Number(s.qr_guest_session_ttl_sec) || DEFAULT_GUEST_SESSION_MAX_AGE_SEC)));
        const guestName = String(body.guest_name || '').trim().replace(/[<>]/g, '').slice(0, 32) || 'Khách';
        const nowIso = new Date().toISOString();

        const { created, tablePublic } = db.tx(() => {
          const existing = db.listGuestSessionsByTable(table.code);
          const openOrd = db.getOpenOrderByTableId(table.id);
          const sess = db.insertGuestSession({
            table_code: table.code,
            order_id: openOrd ? openOrd.id : null,
            party_size: partySize,
            guest_token_hash: guestTokenHash,
            guest_name: guestName,
            role: existing.length === 0 ? 'host' : 'member',
            ttl_sec: ttlSec,
            qr_kid: unsealed.kid,
          }, nowIso);
          if (table.status === 'empty' || Number(table.guest_count) <= 0) {
            db.updateTable(table.id, { guest_count: partySize }, nowIso);
          }
          if (openOrd && Number(openOrd.guest_count) <= 0) {
            db.updateOrder(openOrd.id, { guest_count: partySize, updated_at: nowIso });
          }
          const refreshed = db.getTableSummaryById(table.id) || table;
          return { created: sess, tablePublic: toPublicTable(refreshed) };
        });

        const safeSession = {
          id: created.id,
          table_code: created.table_code,
          order_id: created.order_id,
          party_size: created.party_size,
          guest_name: created.guest_name,
          role: created.role,
          created_at: created.created_at,
          expires_at: created.expires_at,
          qr_kid: created.qr_kid,
        };
        const cookieStr = buildGuestSessionCookie(rawGuestToken, {
          maxAgeSec: ttlSec,
          isSecure: isRequestHttps(req),
        });
        sendJson(
          res,
          201,
          {
            ok: true,
            guest_session_token: rawGuestToken,
            token: rawGuestToken,
            session: safeSession,
            table: tablePublic,
            expires_at: created.expires_at,
            ttl_sec: ttlSec,
            remaining_sec: ttlSec,
          },
          { 'Set-Cookie': cookieStr }
        );
        return true;
      }

      // GET /api/qr/my-session (public — verifies 3-hour guest session cookie or X-HV-Guest-Session header)
      if (method === 'GET' && pathname === '/api/qr/my-session') {
        const gs = resolveGuestSession(req, { touch: true });
        if (!gs.present) {
          throw new ApiError(401, 'GUEST_SESSION_REQUIRED', 'Chưa có phiên bàn — vui lòng quét mã QR tại bàn');
        }
        if (!gs.ok) {
          throw new ApiError(
            401,
            'GUEST_SESSION_EXPIRED',
            'Phiên bàn đã hết hạn (quá 3 tiếng) — vui lòng quét lại mã QR tại bàn',
            {},
            { 'Set-Cookie': buildClearGuestSessionCookie({ isSecure: isRequestHttps(req) }) }
          );
        }
        const table = db.findTableByCode(gs.session.table_code);
        const openRaw = table ? db.getOpenOrderByTableId(table.id) : null;
        const order = openRaw ? db.getHydratedOrder(openRaw.id) : null;
        const s = formatStoreSettings(db.getSettings());
        const safeSession = {
          id: gs.session.id,
          table_code: gs.session.table_code,
          order_id: gs.session.order_id,
          party_size: gs.session.party_size,
          guest_name: gs.session.guest_name,
          role: gs.session.role,
          created_at: gs.session.created_at,
          expires_at: gs.session.expires_at,
          last_seen_at: gs.session.last_seen_at,
          qr_kid: gs.session.qr_kid,
        };
        sendJson(res, 200, {
          ok: true,
          session: safeSession,
          table: table ? toPublicTable(db.getTableSummaryById(table.id) || table) : null,
          order,
          expires_at: gs.session.expires_at,
          remaining_sec: gs.remaining_sec,
          ttl_sec: s.qr_guest_session_ttl_sec,
        });
        return true;
      }

      // POST /api/admin/qr-keys/rotate (auth: admin:tables | admin:settings | owner)
      if (method === 'POST' && pathname === '/api/admin/qr-keys/rotate') {
        requireAnyPermission(req, ['admin:tables', 'admin:settings']);
        const body = await readJsonBody(req);
        const s = formatStoreSettings(db.getSettings());
        const revokeGrace = body.revoke_grace === true;
        const graceSec = revokeGrace
          ? 0
          : body.grace_sec !== undefined && Number.isFinite(toFiniteNumber(body.grace_sec))
          ? Math.max(0, Math.min(1800, Math.round(toFiniteNumber(body.grace_sec))))
          : s.qr_rotation_grace_sec;
        const rotated = qrCrypto.rotateTableQrKeys({ graceSec, force: revokeGrace });
        if (revokeGrace) {
          qrCrypto.revokeGraceKeys();
        }
        const nowIso = new Date().toISOString();
        const status = qrCrypto.getStatus();
        auditForReq(req, {
          action: 'qr.keys_rotated',
          entity_type: 'qr_key_ring',
          entity_id: String(rotated.activeKid),
          detail: `Xoay khóa RSA mã QR bàn sang kid=${rotated.activeKid} (trước: ${rotated.previousKid ?? 'none'}, revoke_grace=${revokeGrace ? 'có' : 'không'})`,
        }, nowIso);
        const rawTables = db.getTablesWithSummary();
        const staffTables = attachTablesQr(rawTables, req);
        broadcastEvents([
          {
            type: 'tables:updated',
            payload: { action: 'keys_rotated', tables: staffTables },
            publicPayload: { action: 'keys_rotated', tables: rawTables.map(toPublicTable) },
          },
          {
            type: 'qr:keys_rotated',
            payload: {
              activeKid: rotated.activeKid,
              previousKid: rotated.previousKid,
              graceUntil: rotated.graceUntil,
              rotatedAt: rotated.rotatedAt,
              active_kid: rotated.activeKid,
              previous_kid: rotated.previousKid,
              grace_until: rotated.graceUntil,
              rotated_at: rotated.rotatedAt,
              status,
            },
            options: { staffOnly: true },
          },
        ]);
        sendJson(res, 200, {
          ok: true,
          activeKid: rotated.activeKid,
          previousKid: rotated.previousKid,
          graceUntil: rotated.graceUntil,
          rotatedAt: rotated.rotatedAt,
          status,
        });
        return true;
      }

      // GET /api/admin/staff-badges (OWNER ONLY -> 403 OWNER_ONLY)
      if (method === 'GET' && pathname === '/api/admin/staff-badges') {
        requireOwner(req, 'Chỉ Chủ quán (owner) mới được truy cập Xưởng thẻ QR nhân viên');
        const allStaff = db.listStaff().items;
        const items = allStaff.map((s) => {
          const display = getOrSealStaffBadgeDisplay(s);
          return {
            id: s.id,
            staff_id: s.id,
            staff_code: s.staff_code,
            name: s.name,
            role: s.role,
            active: s.active,
            shift: s.shift,
            is_owner: Boolean(s.is_owner),
            has_badge: Boolean(s.has_badge && display),
            badge_id: s.badge_id || null,
            badge_version: Math.max(1, Number(s.badge_version) || 1),
            badge_issued_at: s.badge_issued_at || null,
            badge_revoked_at: s.badge_revoked_at || null,
            badge_issued_by: s.badge_issued_by || null,
            permissions: s.permissions || [],
            effective_permissions: s.effective_permissions || s.permissions || [],
            custom_permissions: s.custom_permissions || {},
            permissions_count: (s.permissions || []).length,
            base45Token: display ? display.base45Token : null,
            base45_token: display ? display.base45Token : null,
            token: display ? display.token : null,
            svg: display ? display.svg : null,
            qr_svg: display ? display.svg : null,
            badge: display
              ? {
                  staff_id: s.id,
                  staff_code: s.staff_code,
                  badge_id: s.badge_id,
                  badge_version: Math.max(1, Number(s.badge_version) || 1),
                  issued_at: s.badge_issued_at || null,
                  badge_issued_at: s.badge_issued_at || null,
                  kid: display.kid,
                  base45Token: display.base45Token,
                  base45_token: display.base45Token,
                  token: display.token,
                  svg: display.svg,
                  qr_svg: display.svg,
                }
              : null,
          };
        });
        sendJson(res, 200, {
          ok: true,
          items,
          staff: items,
          badges: items,
          qr_status: qrCrypto.getStatus(),
        });
        return true;
      }

      // POST /api/admin/staff/:id/badge/issue (OWNER ONLY -> 403 OWNER_ONLY)
      m = /^\/api\/admin\/staff\/([^/]+)\/badge\/issue$/.exec(pathname);
      if (method === 'POST' && m) {
        const owner = requireOwner(req, 'Chỉ Chủ quán (owner) mới được cấp thẻ QR nhân viên');
        const staffId = parseEntityId(m[1], 'STAFF_NOT_FOUND', 'Không tìm thấy nhân viên');
        const body = await readJsonBody(req);
        const rotate = body.rotate === true;
        const nowIso = new Date().toISOString();
        const existing = db.getStaffById(staffId);
        if (!existing) {
          throw new ApiError(404, 'STAFF_NOT_FOUND', 'Không tìm thấy nhân viên');
        }
        const hadPriorBadge = Boolean(existing.badge_id);
        const shouldRevoke = rotate || hadPriorBadge;
        const isSelf = staffId === owner.id;
        const updated = db.issueStaffBadge(staffId, {
          issuedBy: `${owner.staff_code} · ${owner.name}`,
          rotate,
          revokeSessions: shouldRevoke && !isSelf,
          nowIso,
        });
        if (!updated) {
          throw new ApiError(404, 'STAFF_NOT_FOUND', 'Không tìm thấy nhân viên');
        }
        if (shouldRevoke && isSelf && typeof db.revokeOtherSessionsForStaff === 'function') {
          db.revokeOtherSessionsForStaff(staffId, auth.tokenHash, nowIso);
        }
        clearBadgeDisplayCacheForStaff(staffId);
        const sealed = qrCrypto.sealEmployeeBadge({
          staffId: updated.id,
          badgeVersion: Math.max(1, Number(updated.badge_version) || 1),
          badgeId: updated.badge_id,
        });
        const svg = qr.toSVG(sealed.base45Token, { ecc: 'M', size: 320 });
        const st = qrCrypto.getStatus();
        badgeDisplayCache.set(
          `${updated.id}:${updated.badge_version}:${updated.badge_id}:${st.employeeActiveKid || 0}`,
          {
            base45Token: sealed.base45Token,
            base45_token: sealed.base45Token,
            token: sealed.token,
            kid: sealed.kid,
            svg,
            qr_svg: svg,
          }
        );
        auditForReq(req, {
          action: 'staff.badge_issued',
          entity_type: 'staff',
          entity_id: String(staffId),
          detail: `${shouldRevoke ? 'Cấp mới (xoay)' : 'Cấp'} thẻ QR cho ${updated.staff_code} · ${updated.name} (v${updated.badge_version})`,
        }, nowIso);
        if (shouldRevoke && typeof wsHub.disconnectByStaffId === 'function') {
          wsHub.disconnectByStaffId(staffId, {
            keepTokenHash: isSelf ? auth.tokenHash : '',
            payload: { scope: 'badge_reissued', staff_id: staffId },
          });
        }
        broadcastEvents([
          { type: 'staff:updated', payload: { action: 'badge_issued', item: updated }, options: { staffOnly: true } },
        ]);
        const badgePayload = {
          staff_id: updated.id,
          staff_code: updated.staff_code,
          badge_id: updated.badge_id,
          badge_version: updated.badge_version,
          issued_at: updated.badge_issued_at,
          badge_issued_at: updated.badge_issued_at,
          kid: sealed.kid,
          base45Token: sealed.base45Token,
          base45_token: sealed.base45Token,
          token: sealed.token,
          svg,
          qr_svg: svg,
        };
        sendJson(res, 201, {
          ok: true,
          staff: updated,
          badge: badgePayload,
          base45Token: sealed.base45Token,
          base45_token: sealed.base45Token,
          token: sealed.token,
          svg,
          qr_svg: svg,
        });
        return true;
      }

      // POST /api/admin/staff/:id/badge/revoke (OWNER ONLY -> 403 OWNER_ONLY, disconnects WS 4401)
      m = /^\/api\/admin\/staff\/([^/]+)\/badge\/revoke$/.exec(pathname);
      if (method === 'POST' && m) {
        const owner = requireOwner(req, 'Chỉ Chủ quán (owner) mới được thu hồi thẻ QR nhân viên');
        const staffId = parseEntityId(m[1], 'STAFF_NOT_FOUND', 'Không tìm thấy nhân viên');
        const nowIso = new Date().toISOString();
        const revoked = db.revokeStaffBadge(staffId, {
          revokedBy: `${owner.staff_code} · ${owner.name}`,
          revokeSessions: true,
          nowIso,
        });
        if (!revoked) {
          throw new ApiError(404, 'STAFF_NOT_FOUND', 'Không tìm thấy nhân viên');
        }
        clearBadgeDisplayCacheForStaff(staffId);
        auditForReq(req, {
          action: 'staff.badge_revoked',
          entity_type: 'staff',
          entity_id: String(staffId),
          detail: `Thu hồi thẻ QR và ${revoked.revoked_sessions || 0} phiên của ${revoked.staff_code} · ${revoked.name}`,
        }, nowIso);
        if (typeof wsHub.disconnectByStaffId === 'function') {
          wsHub.disconnectByStaffId(staffId, {
            payload: { scope: 'badge_revoked', staff_id: staffId },
          });
        }
        broadcastEvents([
          { type: 'staff:updated', payload: { action: 'badge_revoked', item: revoked }, options: { staffOnly: true } },
        ]);
        sendJson(res, 200, {
          ok: true,
          staff: revoked,
          revoked_sessions: revoked.revoked_sessions || 0,
        });
        return true;
      }

      // GET /api/i18n/config (public)
      if (method === 'GET' && pathname === '/api/i18n/config') {
        const rawSettings = db.getSettings();
        const langCfg = buildLanguageConfig(rawSettings);
        const aiSt = aiTranslator.getStatus();
        sendJson(res, 200, {
          ok: true,
          ...langCfg,
          lang_meta: i18nPack.LANG_META || {},
          ai_status: {
            available: aiSt.available,
            activeEngine: aiSt.activeEngine,
            localLlmReachable: aiSt.localLlmReachable,
            supportedLangs: aiSt.supportedLangs,
            cacheCount: aiSt.cacheCount,
            glossaryVersion: aiSt.glossaryVersion,
            zeroExternalApi: true,
          },
        });
        return true;
      }

      // GET /api/i18n/bundle/:lang (public)
      m = /^\/api\/i18n\/bundle\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && m) {
        let lang;
        try {
          lang = decodeURIComponent(m[1]).trim().toLowerCase();
        } catch (_) {
          throw new ApiError(400, 'INVALID_LOCALE', 'Mã ngôn ngữ không hợp lệ');
        }
        if (!VALID_LANGS.has(lang)) {
          throw new ApiError(400, 'INVALID_LOCALE', 'Ngôn ngữ không được hỗ trợ (chỉ hỗ trợ vi, en, zh, ja, ko)');
        }
        const menuItems = db.listMenuItems({ includeInactive: false });
        const rawBundle = await aiTranslator.getBundle(lang, {
          menuItems,
          modifiers: Modifiers.ALL_MODIFIERS || [],
        });
        const bundle = { ...rawBundle, menuById: { ...(rawBundle.menuById || {}) } };
        const staticMenuItems = (i18nPack && i18nPack.MENU_TRANSLATIONS && i18nPack.MENU_TRANSLATIONS.items) || {};
        for (let i = 0; i < menuItems.length; i++) {
          const item = menuItems[i];
          if (!item || !item.id) continue;
          const liveName = String(item.name || '');
          const liveDesc = String(item.description || '');
          const livePortion = String(item.portion || '');
          if (lang === 'vi') {
            bundle.menuById[item.id] = {
              name: liveName,
              description: liveDesc,
              portion: livePortion,
            };
            continue;
          }
          const staticEntry = staticMenuItems[item.id];
          const staticVi = staticEntry && staticEntry.vi ? staticEntry.vi : null;
          if (!staticVi) continue;
          const nameChanged = liveName !== String(staticVi.name || '');
          const descChanged = liveDesc !== String(staticVi.description || '');
          const portionChanged = livePortion !== String(staticVi.portion || '');
          if (!nameChanged && !descChanged && !portionChanged) continue;
          const base = bundle.menuById[item.id]
            ? { ...bundle.menuById[item.id] }
            : { name: liveName, description: liveDesc, portion: livePortion };
          const [nameRes, descRes, portRes] = await Promise.all([
            nameChanged && liveName
              ? aiTranslator.translateText({ text: liveName, src: 'vi', tgt: lang, context: 'menu_name' })
              : null,
            descChanged && liveDesc
              ? aiTranslator.translateText({ text: liveDesc, src: 'vi', tgt: lang, context: 'menu_desc' })
              : null,
            portionChanged && livePortion
              ? aiTranslator.translateText({ text: livePortion, src: 'vi', tgt: lang, context: 'menu_portion' })
              : null,
          ]);
          if (nameChanged) base.name = nameRes ? nameRes.translated : liveName;
          if (descChanged) base.description = descRes ? descRes.translated : liveDesc;
          if (portionChanged) base.portion = portRes ? portRes.translated : livePortion;
          bundle.menuById[item.id] = base;
        }
        sendJson(res, 200, { ok: true, ...bundle });
        return true;
      }

      // POST /api/i18n/translate (public, rate-limited)
      if (method === 'POST' && pathname === '/api/i18n/translate') {
        const tChk = i18nTranslateLimiter.check(`i18n:${auth.ip}`);
        if (!tChk.allowed) {
          throw new ApiError(429, 'RATE_LIMITED', `Quá nhiều lượt dịch. Vui lòng thử lại sau ${tChk.retryAfterSec}s.`, { retryAfterSec: tChk.retryAfterSec }, { 'Retry-After': String(tChk.retryAfterSec) });
        }
        i18nTranslateLimiter.recordFailure(`i18n:${auth.ip}`);
        const body = await readJsonBody(req);
        if (typeof body.text !== 'string' || !body.text.trim()) {
          throw new ApiError(400, 'INVALID_TEXT', 'Nội dung cần dịch không được để trống');
        }
        if (Buffer.byteLength(body.text, 'utf8') > 4096 || body.text.length > 4096) {
          throw new ApiError(400, 'TEXT_TOO_LONG', 'Nội dung dịch vượt quá giới hạn 4096 byte');
        }
        const src = String(body.src || 'vi').trim().toLowerCase();
        const tgt = String(body.tgt || '').trim().toLowerCase();
        if (!VALID_LANGS.has(src) || !VALID_LANGS.has(tgt)) {
          throw new ApiError(400, 'INVALID_LOCALE', 'Ngôn ngữ nguồn hoặc đích không hợp lệ (chỉ hỗ trợ vi, en, zh, ja, ko)');
        }
        const context = String(body.context || 'general').trim().slice(0, 64) || 'general';
        const canForceRefresh = Boolean(
          auth.authenticated &&
          auth.staff &&
          (staffCan(auth.staff, 'admin:settings') || staffCan(auth.staff, 'admin:menu'))
        );
        let result;
        try {
          result = await aiTranslator.translateText({
            text: body.text,
            src,
            tgt,
            context,
            forceRefresh: canForceRefresh && Boolean(body.forceRefresh),
          });
        } catch (trErr) {
          if (trErr && (trErr.code === 'INVALID_LOCALE' || trErr.code === 'TEXT_TOO_LONG')) {
            throw new ApiError(400, trErr.code, trErr.message);
          }
          throw trErr;
        }
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      // PUT /api/admin/settings/language (auth: admin:settings or owner)
      if (method === 'PUT' && pathname === '/api/admin/settings/language') {
        requirePermission(req, 'admin:settings');
        const body = await readJsonBody(req);
        const patch = {};
        const rawGlobal = body.lang_global !== undefined ? body.lang_global : body.global_lang;
        if (rawGlobal !== undefined) {
          const gl = String(rawGlobal ?? '').trim().toLowerCase();
          if (!VALID_LANGS.has(gl)) {
            throw new ApiError(400, 'INVALID_LOCALE', 'Ngôn ngữ mặc định toàn hệ thống không hợp lệ (vi, en, zh, ja, ko)');
          }
          patch.lang_global = gl;
        }
        if (body.screens !== undefined) {
          if (!body.screens || typeof body.screens !== 'object' || Array.isArray(body.screens)) {
            throw new ApiError(400, 'INVALID_LOCALE', 'Trường screens phải là một đối tượng cấu hình ngôn ngữ');
          }
          for (let i = 0; i < SCREEN_LANG_KEYS.length; i++) {
            const [screen, key] = SCREEN_LANG_KEYS[i];
            if (body.screens[screen] !== undefined) {
              const sv = String(body.screens[screen] ?? '').trim().toLowerCase();
              if (!VALID_SCREEN_LANGS.has(sv)) {
                throw new ApiError(400, 'INVALID_LOCALE', `Ngôn ngữ cho màn hình "${screen}" không hợp lệ`);
              }
              patch[key] = sv;
            }
          }
        }
        for (let i = 0; i < SCREEN_LANG_KEYS.length; i++) {
          const [screen, key] = SCREEN_LANG_KEYS[i];
          if (body[key] !== undefined) {
            const sv = String(body[key] ?? '').trim().toLowerCase();
            if (!VALID_SCREEN_LANGS.has(sv)) {
              throw new ApiError(400, 'INVALID_LOCALE', `Ngôn ngữ cho màn hình "${screen}" không hợp lệ`);
            }
            patch[key] = sv;
          }
        }

        const nowIso = new Date().toISOString();
        const rawUpdated = db.tx(() => {
          const upd = db.updateSettings(patch, nowIso);
          auditForReq(req, {
            action: 'settings.language_updated',
            entity_type: 'settings',
            entity_id: 'language',
            detail: `Cập nhật cài đặt ngôn ngữ hệ thống (${Object.keys(patch).join(', ') || 'không đổi'})`,
          }, nowIso);
          return upd;
        });
        const formatted = formatStoreSettings(rawUpdated);
        const langCfg = buildLanguageConfig(rawUpdated);
        const net = buildNetworkInfo({ settings: rawUpdated, port: getPort(), req });
        broadcastEvents([
          {
            type: 'settings:language_updated',
            payload: langCfg,
            options: { staffOnly: false },
          },
          {
            type: 'settings:updated',
            payload: { settings: formatted, network: net, effectiveQrBaseUrl: net.effectiveQrBaseUrl },
            publicPayload: { settings: toPublicSettings(formatted), effectiveQrBaseUrl: net.effectiveQrBaseUrl },
          },
        ]);
        sendJson(res, 200, { ok: true, ...langCfg, settings: formatted });
        return true;
      }

      // POST /api/admin/i18n/translate-all (auth: admin:settings | admin:menu | owner)
      if (method === 'POST' && pathname === '/api/admin/i18n/translate-all') {
        requireAnyPermission(req, ['admin:settings', 'admin:menu']);
        const body = await readJsonBody(req);
        let langs = ['en', 'zh', 'ja', 'ko'];
        if (body.langs !== undefined) {
          if (!Array.isArray(body.langs) || body.langs.length === 0) {
            throw new ApiError(400, 'INVALID_LOCALE', 'Danh sách ngôn ngữ cần dịch không hợp lệ');
          }
          langs = body.langs.map((l) => String(l || '').trim().toLowerCase());
          for (const l of langs) {
            if (!VALID_LANGS.has(l)) {
              throw new ApiError(400, 'INVALID_LOCALE', `Ngôn ngữ "${l}" không được hỗ trợ`);
            }
          }
        }
        const menuItems = db.listMenuItems({ includeInactive: false });
        const result = await aiTranslator.translateMenuCatalog({
          menuItems,
          modifiers: Modifiers.ALL_MODIFIERS || [],
          langs,
          forceRefresh: Boolean(body.forceRefresh),
        });
        const nowIso = new Date().toISOString();
        auditForReq(req, {
          action: 'i18n.translate_all',
          entity_type: 'i18n',
          entity_id: 'catalog',
          detail: `Dịch tự động thực đơn (${result.translatedCount} mới, ${result.cachedCount} cache, engine=${result.engine})`,
        }, nowIso);
        broadcastEvents([
          {
            type: 'i18n:updated',
            payload: { action: 'translate_all', ...result },
            options: { staffOnly: false },
          },
        ]);
        sendJson(res, 200, { ok: true, ...result, result });
        return true;
      }

      // GET /api/admin/i18n/status (auth: admin:settings | view:admin | owner)
      if (method === 'GET' && pathname === '/api/admin/i18n/status') {
        requireAnyPermission(req, ['admin:settings', 'view:admin']);
        if (url.searchParams.get('probe') === '1' && typeof aiTranslator.probeLocalLlm === 'function') {
          await aiTranslator.probeLocalLlm();
        }
        const st = aiTranslator.getStatus();
        const stats = typeof db.getTranslationStats === 'function'
          ? db.getTranslationStats()
          : { total: st.cacheCount, byLang: {}, byEngine: {}, byContext: {}, lastUpdatedAt: null };
        sendJson(res, 200, {
          ok: true,
          status: { ...st, stats },
          ...st,
          stats,
        });
        return true;
      }

      /* ====================================================================
         WAVE-8: OWNER PERMISSIONS MATRIX & PER-STAFF CUSTOM OVERRIDES
         ==================================================================== */

      // GET /api/admin/permissions
      if (method === 'GET' && pathname === '/api/admin/permissions') {
        requirePermission(req, 'action:permissions_manage', 'Chỉ Chủ quán hoặc người được uỷ quyền mới xem được ma trận phân quyền');
        sendJson(res, 200, {
          ok: true,
          catalog: sec.PERMISSIONS_CATALOG || [],
          configurable_roles: sec.CONFIGURABLE_ROLES || ['manager', 'cashier', 'chef', 'kitchen', 'hall'],
          role_permissions: db.getRolePermissionsMap(),
          default_role_permissions: sec.DEFAULT_ROLE_PERMISSIONS || {},
          staff: db.listStaff().items,
        });
        return true;
      }

      // PUT /api/admin/permissions/roles/:role (Owner ONLY)
      m = /^\/api\/admin\/permissions\/roles\/([^/]+)$/.exec(pathname);
      if (m && (method === 'PUT' || method === 'PATCH')) {
        const owner = requireOwner(req, 'Chỉ Chủ quán (owner) mới được thay đổi phân quyền vai trò');
        const targetRole = decodeURIComponent(m[1]).trim().toLowerCase();
        if (targetRole === 'owner') {
          throw new ApiError(403, 'OWNER_PROTECTED', 'Không thể thay đổi toàn quyền bất biến của Chủ quán');
        }
        const allowedCfg = sec.CONFIGURABLE_ROLES || ['manager', 'cashier', 'chef', 'kitchen', 'hall'];
        if (!allowedCfg.includes(targetRole)) {
          throw new ApiError(400, 'INVALID_ROLE', `Vai trò "${targetRole}" không hợp lệ`);
        }
        const body = await readJsonBody(req);
        const validSet = new Set(sec.ALL_PERMISSION_KEYS || []);
        const rawPerms = Array.isArray(body.permissions) ? body.permissions : [];
        const cleanPerms = Array.from(new Set(rawPerms.filter((k) => validSet.has(k)))).sort();
        const nowIso = new Date().toISOString();
        const rolePermissions = db.tx(() => {
          const map = db.setRolePermissions(targetRole, cleanPerms, {
            updated_by_name: `${owner.staff_code} · ${owner.name}`,
            nowIso,
          });
          auditForReq(req, {
            action: 'permissions.role_update',
            entity_type: 'role_permissions',
            entity_id: targetRole,
            detail: `Cập nhật ${cleanPerms.length} quyền cho vai trò "${targetRole}"`,
          }, nowIso);
          return map;
        });
        broadcastEvents([
          { type: 'permissions:updated', payload: { scope: 'role', role: targetRole, permissions: cleanPerms } },
        ]);
        sendJson(res, 200, { ok: true, role: targetRole, permissions: cleanPerms, role_permissions: rolePermissions });
        return true;
      }

      // PUT /api/admin/permissions/staff/:id (Owner ONLY)
      m = /^\/api\/admin\/permissions\/staff\/([^/]+)$/.exec(pathname);
      if (m && (method === 'PUT' || method === 'PATCH')) {
        requireOwner(req, 'Chỉ Chủ quán (owner) mới được thay đổi phân quyền riêng của nhân viên');
        const targetId = parseEntityId(m[1], 'STAFF_NOT_FOUND', 'Không tìm thấy nhân viên');
        const body = await readJsonBody(req);
        const rawCustom = body.custom_permissions && typeof body.custom_permissions === 'object' ? body.custom_permissions : {};
        const nowIso = new Date().toISOString();
        const updatedStaff = db.tx(() => {
          const existing = db.getStaffById(targetId);
          if (!existing) throw new ApiError(404, 'STAFF_NOT_FOUND', 'Không tìm thấy nhân viên');
          if (isOwner(existing)) {
            throw new ApiError(403, 'OWNER_PROTECTED', 'Không thể ghi đè toàn quyền bất biến của tài khoản Chủ quán');
          }
          const clean = typeof sec.sanitizeCustomPermissions === 'function'
            ? sec.sanitizeCustomPermissions(rawCustom)
            : {};
          const upd = db.updateStaffCustomPermissions(targetId, clean, nowIso);
          auditForReq(req, {
            action: 'permissions.staff_update',
            entity_type: 'staff',
            entity_id: String(targetId),
            detail: `Cập nhật phân quyền riêng cho ${upd.staff_code} · ${upd.name} (${Object.keys(clean).length} ghi đè)`,
          }, nowIso);
          return upd;
        });
        broadcastEvents([
          { type: 'permissions:updated', payload: { scope: 'staff', staff_id: targetId, staff: updatedStaff } },
          { type: 'staff:updated', payload: { action: 'permissions_updated', item: updatedStaff } },
        ]);
        sendJson(res, 200, { ok: true, staff: updatedStaff });
        return true;
      }

      // GET /api/admin/attendance
      if (method === 'GET' && pathname === '/api/admin/attendance') {
        const dateParam = String(url.searchParams.get('date') || '').trim();
        const staffIdParam = url.searchParams.get('staff_id');
        const items = db.listAttendance({
          date: dateParam,
          staff_id: staffIdParam !== null && staffIdParam !== '' ? Number(staffIdParam) : null,
        });
        const live = db.listLiveAttendance();
        const totalMin = items.reduce((s, r) => s + (Number(r.worked_minutes) || 0), 0);
        const otMin = items.reduce((s, r) => s + (Number(r.overtime_minutes) || 0), 0);
        sendJson(res, 200, {
          ok: true,
          items,
          live,
          summary: {
            workingCount: live.filter((r) => r.status === 'working').length,
            onBreakCount: live.filter((r) => r.status === 'on_break').length,
            totalHours: Math.round((totalMin / 60) * 10) / 10,
            overtimeHours: Math.round((otMin / 60) * 10) / 10,
          },
        });
        return true;
      }

      // PATCH /api/admin/attendance/:id
      m = /^\/api\/admin\/attendance\/([^/]+)$/.exec(pathname);
      if (m && method === 'PATCH') {
        const attId = parseEntityId(m[1], 'ATTENDANCE_NOT_FOUND', 'Không tìm thấy bản ghi chấm công');
        const mgr = requirePermission(req, 'action:attendance_adjust');
        const body = await readJsonBody(req);
        const reason = String(body.note ?? '').trim();
        if (!reason) {
          throw new ApiError(400, 'NOTE_REQUIRED', 'Vui lòng nhập lý do điều chỉnh chấm công');
        }
        const nowIso = new Date().toISOString();
        const { updated, before } = db.tx(() => {
          const existing = db.getAttendanceById(attId);
          if (!existing) throw new ApiError(404, 'ATTENDANCE_NOT_FOUND', 'Không tìm thấy bản ghi chấm công');
          const nextIn = body.clock_in || existing.clock_in;
          const nextOut = body.clock_out !== undefined ? (body.clock_out || null) : existing.clock_out;
          const nextBs = body.break_start !== undefined ? (body.break_start || null) : existing.break_start;
          const nextBe = body.break_end !== undefined ? (body.break_end || null) : existing.break_end;
          const mins = calcAttendanceMinutes({ clock_in: nextIn, break_start: nextBs, break_end: nextBe, clock_out: nextOut });
          const nextStatus = nextOut ? 'done' : existing.status;
          const upd = db.updateAttendance(attId, {
            clock_in: nextIn,
            break_start: nextBs,
            break_end: nextBe,
            clock_out: nextOut,
            worked_minutes: mins.worked_minutes,
            overtime_minutes: mins.overtime_minutes,
            status: nextStatus,
            note: reason,
            adjusted_by_id: mgr.id,
            adjusted_by_name: `${mgr.staff_code} · ${mgr.name}`,
          }, nowIso);
          auditForReq(req, {
            action: 'attendance.adjust',
            entity_type: 'attendance',
            entity_id: String(attId),
            detail: `Điều chỉnh công ${existing.staff_code} (${existing.worked_minutes}p → ${upd.worked_minutes}p) · Lý do: ${reason}`,
          }, nowIso);
          return { updated: upd, before: existing };
        });
        broadcastEvents([{ type: 'attendance:updated', payload: { action: 'adjusted', record: updated, before } }]);
        sendJson(res, 200, { ok: true, item: updated });
        return true;
      }

      function computeSecurityAnomalies() {
        const anomalies = [];
        const nowMs = Date.now();
        const dayAgoMs = nowMs - 24 * 3600 * 1000;
        const settings = formatStoreSettings(db.getSettings());
        const allStaff = db.listStaff().items;
        const defaultPinCount = allStaff.filter((s) => s.active === 1 && s.must_change_pin === 1).length;
        if (defaultPinCount > 0) {
          anomalies.push({
            id: 'default-pins',
            severity: 'high',
            code: 'DEFAULT_PINS_ACTIVE',
            title: `${defaultPinCount} tài khoản đang dùng mã PIN mặc định`,
            detail: 'Yêu cầu nhân viên đổi mã PIN riêng ngay trước khi vận hành chính thức.',
          });
        }
        if (settings.qr_security_mode === 'open_demo') {
          anomalies.push({
            id: 'open-qr-warning',
            severity: 'high',
            code: 'OPEN_QR_MODE_WARNING',
            title: 'Đang bật chế độ gọi món QR mở (open_demo)',
            detail: 'Khách hoặc người lạ ngoài quán có thể đoán số bàn để gửi đơn. Nên bật "signed" hoặc "approval_queue".',
          });
        }
        const logs = db.listAuditLogs({ limit: 300 });
        const lockouts = logs.filter((l) => l.action === 'auth.lockout');
        if (lockouts.length > 0) {
          anomalies.push({
            id: 'pin-lockouts',
            severity: 'high',
            code: 'PIN_LOCKOUT_EVENTS',
            title: `Phát hiện ${lockouts.length} lượt khóa tài khoản do sai PIN`,
            detail: `Gần nhất: ${lockouts[0].actor || lockouts[0].entity_id} (${lockouts[0].ip_address || 'LAN'}).`,
          });
        }
        const qrBlocked = logs.filter((l) => l.action === 'qr.blocked' && Date.parse(l.created_at) >= dayAgoMs);
        if (qrBlocked.length >= 3) {
          anomalies.push({
            id: 'qr-blocked-burst',
            severity: 'high',
            code: 'QR_BLOCKED_BURST',
            title: `Phát hiện ${qrBlocked.length} lượt gửi đơn QR sai mã/nghi spam trong 24h`,
            detail: `Gần nhất: ${qrBlocked[0].detail || qrBlocked[0].ip_address}.`,
          });
        }
        const voids = logs.filter((l) => l.action === 'order.void_item' || l.action === 'order.cancel');
        if (voids.length >= 3) {
          anomalies.push({
            id: 'high-voids',
            severity: 'medium',
            code: 'HIGH_VOID_RATE',
            title: `Tần suất hủy món/đơn cao (${voids.length} lượt gần đây)`,
            detail: 'Kiểm tra lại lý do hủy và người duyệt Quản lý trong Nhật ký bất biến.',
          });
        }
        if (typeof db.listDrawerEvents === 'function') {
          const noSales = db.listDrawerEvents({ limit: 200 }).filter(
            (ev) => ev.kind === 'no_sale' && Date.parse(ev.created_at) >= dayAgoMs
          );
          if (noSales.length >= 3) {
            anomalies.push({
              id: 'frequent-no-sale',
              severity: 'medium',
              code: 'FREQUENT_NO_SALE',
              title: `Mở két không bán hàng (No-Sale) ${noSales.length} lần trong 24h`,
              detail: 'Kiểm tra lại camera quầy thu ngân và lý do mở két thủ công.',
            });
          }
        }
        if (typeof db.listInvoiceAdjustments === 'function') {
          const recentAdj = db.listInvoiceAdjustments({ limit: 200 }).filter(
            (a) => (a.kind === 'partial_refund' || a.kind === 'full_refund' || a.kind === 'void_paid') && Date.parse(a.created_at) >= dayAgoMs
          );
          if (recentAdj.length >= 2) {
            anomalies.push({
              id: 'high-invoice-adjustments',
              severity: 'high',
              code: 'HIGH_INVOICE_ADJUSTMENTS',
              title: `Phát hiện ${recentAdj.length} lượt hoàn tiền/huỷ hoá đơn đã TT trong 24h`,
              detail: 'Đối soát chứng từ Credit Note và người duyệt trong Sổ Hoá đơn.',
            });
          }
        }
        const closedShifts = db.listShifts().history;
        const bigVar = closedShifts.find((sh) => Math.abs(Number(sh.variance) || 0) > 50000);
        if (bigVar) {
          anomalies.push({
            id: 'drawer-variance',
            severity: 'high',
            code: 'SHIFT_CASH_VARIANCE',
            title: `Lệch két lớn ở ${bigVar.shift_label} (${Number(bigVar.variance).toLocaleString('vi-VN')}đ)`,
            detail: `Thu ngân ${bigVar.cashier_name} — ${bigVar.note || 'Cần đối soát lại chứng từ.'}`,
          });
        }
        const liveAtt = db.listLiveAttendance();
        const over12h = liveAtt.filter((a) => Number(a.elapsed_minutes) > 720);
        if (over12h.length > 0) {
          anomalies.push({
            id: 'long-shifts',
            severity: 'medium',
            code: 'LONG_OPEN_ATTENDANCE',
            title: `${over12h.length} nhân viên chưa chấm Tan ca (>12 giờ)`,
            detail: over12h.map((a) => `${a.staff_code} · ${a.staff_name}`).join(', '),
          });
        }
        if (sec && typeof sec.getQrSecretSource === 'function' && sec.getQrSecretSource() === 'memory') {
          anomalies.push({
            id: 'ephemeral-qr-secret',
            severity: 'high',
            code: 'EPHEMERAL_QR_SECRET',
            title: 'Khóa HMAC ký mã QR đang chạy tạm trong bộ nhớ',
            detail: 'Không thể ghi file data/.qr_secret. Đặt biến môi trường HV_QR_SECRET để mã QR đã in không mất hiệu lực khi khởi động lại.',
          });
        }
        return { anomalies, defaultPinCount, settings };
      }

      // GET /api/admin/security/anomalies
      if (method === 'GET' && pathname === '/api/admin/security/anomalies') {
        const { anomalies } = computeSecurityAnomalies();
        sendJson(res, 200, { ok: true, items: anomalies, checkedAt: new Date().toISOString() });
        return true;
      }

      // GET /api/admin/security/posture
      if (method === 'GET' && pathname === '/api/admin/security/posture') {
        const { anomalies, defaultPinCount, settings } = computeSecurityAnomalies();
        const isProd = process.env.NODE_ENV === 'production';
        const demoHintsEnabled = isProd
          ? process.env.HV_DEMO_HINTS === '1'
          : process.env.HV_DEMO_HINTS !== '0';
        const netPosture = networkMod && typeof networkMod.getNetworkPosture === 'function'
          ? networkMod.getNetworkPosture(process.env, {
              publicPort: getPort(),
              qrSecretSource: sec && typeof sec.getQrSecretSource === 'function' ? sec.getQrSecretSource() : 'memory',
            })
          : {
              split_enabled: process.env.SPLIT_INTERNAL_SERVER === '1',
              internal_host: process.env.INTERNAL_HOST || '127.0.0.1',
              internal_port: Number(process.env.INTERNAL_PORT) || 0,
              public_port: getPort(),
              internal_allowed_cidrs: [],
              trust_proxy: process.env.TRUST_PROXY === '1',
              demo_hints_enabled: demoHintsEnabled,
              qr_secret_source: sec && typeof sec.getQrSecretSource === 'function' ? sec.getQrSecretSource() : 'memory',
            };
        netPosture.demo_hints_enabled = demoHintsEnabled;
        sendJson(res, 200, {
          ok: true,
          network: netPosture,
          qr: {
            mode: settings.qr_security_mode,
            max_items: settings.qr_max_items,
            max_qty_per_line: settings.qr_max_qty_per_line,
            approval_threshold: settings.qr_approval_threshold,
            secret_source: netPosture.qr_secret_source || 'auto',
          },
          lockdown: {
            enabled: settings.panic_lockdown_enabled === 1,
            message: settings.panic_lockdown_message,
          },
          drawer: {
            mode: settings.drawer_mode,
            printer_host: settings.drawer_printer_host,
            printer_port: settings.drawer_printer_port,
            pin: settings.drawer_pin,
          },
          defaultPinCount,
          anomalyCount: anomalies.length,
          highSeverityCount: anomalies.filter((a) => a.severity === 'high').length,
          checkedAt: new Date().toISOString(),
        });
        return true;
      }

      /* ====================================================================
         GROUP A: BOOTSTRAP, NETWORK, SETTINGS & QR (#1 - #4)
         ==================================================================== */

      // #1 GET /api/bootstrap
      if (method === 'GET' && pathname === '/api/bootstrap') {
        const clock = getBusinessClock(new Date());
        const rawSettings = db.getSettings();
        const formattedSettings = formatStoreSettings(rawSettings);
        const safeSettings = auth.authenticated
          ? formattedSettings
          : toPublicSettings(rawSettings);
        const networkRaw = buildNetworkInfo({ settings: rawSettings, port: getPort(), req });
        const network = auth.authenticated
          ? networkRaw
          : { effectiveQrBaseUrl: networkRaw.effectiveQrBaseUrl, port: networkRaw.port };
        const includeInactive =
          auth.authenticated &&
          auth.staff &&
          hasRole(auth.staff.role, ['manager']) &&
          url.searchParams.get('include_inactive_menu') === '1';
        const rawTables = db.getTablesWithSummary();
        const tables = auth.authenticated && auth.staff && hasRole(auth.staff.role, ['cashier', 'manager'])
          ? rawTables.map((t) => attachTableQr(t, networkRaw.effectiveQrBaseUrl, formattedSettings))
          : auth.authenticated
          ? rawTables.map(({ qr_token_version: _qv, ...rest }) => rest)
          : rawTables.map(toPublicTable);
        sendJson(res, 200, {
          ok: true,
          serverTime: clock.iso,
          businessDate: clock.business_date,
          settings: safeSettings,
          i18n: buildLanguageConfig(rawSettings),
          network,
          menu: db.listMenuItems({ includeInactive }),
          tables,
        });
        return true;
      }

      // #2 GET /api/network-info
      if (method === 'GET' && pathname === '/api/network-info') {
        const settings = db.getSettings();
        const network = buildNetworkInfo({ settings, port: getPort(), req });
        sendJson(res, 200, {
          ok: true,
          ...network,
        });
        return true;
      }

      // #3 PUT /api/settings
      if (method === 'PUT' && pathname === '/api/settings') {
        const body = await readJsonBody(req);
        const patch = {};

        if (body.qr_base_url !== undefined) {
          const rawUrl = String(body.qr_base_url ?? '')
            .trim()
            .replace(/\/+$/, '');
          if (rawUrl !== '') {
            if (!/^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/i.test(rawUrl)) {
              throw new ApiError(
                400,
                'INVALID_BASE_URL',
                'Địa chỉ Base URL không hợp lệ (phải bắt đầu bằng http:// hoặc https://)'
              );
            }
            try {
              const u = new URL(rawUrl);
              if (u.protocol !== 'http:' && u.protocol !== 'https:') {
                throw new Error('Bad protocol');
              }
            } catch (_) {
              throw new ApiError(
                400,
                'INVALID_BASE_URL',
                'Địa chỉ Base URL không hợp lệ (phải bắt đầu bằng http:// hoặc https://)'
              );
            }
          }
          patch.qr_base_url = rawUrl;
        }

        if (body.restaurant_name !== undefined) {
          const name = String(body.restaurant_name ?? '').trim();
          if (!name) {
            throw new ApiError(400, 'INVALID_RESTAURANT_NAME', 'Tên nhà hàng không được để trống');
          }
          patch.restaurant_name = name;
        }

        if (body.restaurant_address !== undefined) {
          patch.restaurant_address = String(body.restaurant_address ?? '').trim();
        }

        if (body.restaurant_phone !== undefined) {
          patch.restaurant_phone = String(body.restaurant_phone ?? '').trim();
        }

        if (body.default_vat_rate !== undefined) {
          const v = toFiniteNumber(body.default_vat_rate);
          if (!Number.isFinite(v) || v < 0 || v > 100) {
            throw new ApiError(400, 'INVALID_RATE', 'Thuế VAT mặc định phải nằm trong khoảng 0% đến 100%');
          }
          patch.default_vat_rate = String(v);
        }

        if (body.default_service_rate !== undefined) {
          const s = toFiniteNumber(body.default_service_rate);
          if (!Number.isFinite(s) || s < 0 || s > 100) {
            throw new ApiError(400, 'INVALID_RATE', 'Phí phục vụ mặc định phải nằm trong khoảng 0% đến 100%');
          }
          patch.default_service_rate = String(s);
        }

        if (body.timezone !== undefined && String(body.timezone).trim()) {
          patch.timezone = String(body.timezone).trim();
        }

        const nowIso = new Date().toISOString();
        const settings = db.tx(() => {
          const upd = db.updateSettings(patch, nowIso);
          auditForReq(req, {
            actor: 'Quản lý',
            action: 'settings.update',
            entity_type: 'settings',
            entity_id: 'store',
            detail: `Cập nhật cài đặt (${Object.keys(patch).join(', ') || 'không đổi'})`,
          }, nowIso);
          return upd;
        });
        const formatted = formatStoreSettings(settings);
        const network = buildNetworkInfo({ settings, port: getPort(), req });

        broadcastEvents([
          {
            type: 'settings:updated',
            payload: { settings: formatted, network, effectiveQrBaseUrl: network.effectiveQrBaseUrl },
            publicPayload: { settings: toPublicSettings(formatted), effectiveQrBaseUrl: network.effectiveQrBaseUrl },
          },
        ]);

        sendJson(res, 200, {
          ok: true,
          settings: formatted,
          network,
          effectiveQrBaseUrl: network.effectiveQrBaseUrl,
        });
        return true;
      }

      // GET /api/settings (public), GET /api/settings/public & GET /api/admin/settings
      if (method === 'GET' && (pathname === '/api/settings' || pathname === '/api/settings/public' || pathname === '/api/admin/settings')) {
        const rawSet = db.getSettings();
        const settings =
          pathname === '/api/settings/public' || !auth.authenticated || !auth.staff
            ? toPublicSettings(rawSet)
            : formatStoreSettings(rawSet);
        sendJson(res, 200, { ok: true, settings });
        return true;
      }

      // PATCH /api/admin/settings
      if (method === 'PATCH' && pathname === '/api/admin/settings') {
        const body = await readJsonBody(req);
        const patch = {};

        const storeName = body.store_name !== undefined ? body.store_name : body.restaurant_name;
        if (storeName !== undefined) {
          const nm = String(storeName ?? '').trim();
          if (!nm) throw new ApiError(400, 'INVALID_RESTAURANT_NAME', 'Tên nhà hàng không được để trống');
          patch.restaurant_name = nm;
        }
        const addr = body.address !== undefined ? body.address : body.restaurant_address;
        if (addr !== undefined) patch.restaurant_address = String(addr ?? '').trim();

        const ph = body.phone !== undefined ? body.phone : body.restaurant_phone;
        if (ph !== undefined) patch.restaurant_phone = String(ph ?? '').trim();

        if (body.qr_base_url !== undefined) {
          const rawUrl = String(body.qr_base_url ?? '').trim().replace(/\/+$/, '');
          if (rawUrl !== '' && !/^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/i.test(rawUrl)) {
            throw new ApiError(400, 'INVALID_BASE_URL', 'Địa chỉ Base URL không hợp lệ');
          }
          patch.qr_base_url = rawUrl;
        }

        const rawVat = body.vat_percent !== undefined ? body.vat_percent : body.default_vat_rate;
        if (rawVat !== undefined) {
          const v = toFiniteNumber(rawVat);
          if (!Number.isFinite(v) || v < 0 || v > 100) {
            throw new ApiError(400, 'INVALID_RATE', 'Thuế VAT phải nằm trong khoảng 0% đến 100%');
          }
          patch.default_vat_rate = String(v);
        }

        const rawSvc = body.service_charge_percent !== undefined ? body.service_charge_percent : body.default_service_rate;
        if (rawSvc !== undefined) {
          const s = toFiniteNumber(rawSvc);
          if (!Number.isFinite(s) || s < 0 || s > 100) {
            throw new ApiError(400, 'INVALID_RATE', 'Phí phục vụ phải nằm trong khoảng 0% đến 100%');
          }
          patch.default_service_rate = String(s);
        }

        if (body.qr_security_mode !== undefined) {
          const qm = String(body.qr_security_mode).trim();
          if (!['rsa_aes256', 'signed', 'approval_queue', 'open_demo'].includes(qm)) {
            throw new ApiError(400, 'INVALID_QR_MODE', 'Chế độ bảo mật QR không hợp lệ');
          }
          patch.qr_security_mode = qm;
        }
        if (body.qr_rotation_interval_sec !== undefined) {
          const ri = Math.round(toFiniteNumber(body.qr_rotation_interval_sec));
          if (!Number.isFinite(ri) || ri < 60 || ri > 3600) {
            throw new ApiError(400, 'INVALID_QR_ROTATION', 'Chu kỳ xoay khóa QR phải từ 60 đến 3600 giây');
          }
          patch.qr_rotation_interval_sec = String(ri);
        }
        if (body.qr_rotation_grace_sec !== undefined) {
          const rg = Math.round(toFiniteNumber(body.qr_rotation_grace_sec));
          if (!Number.isFinite(rg) || rg < 0 || rg > 1800) {
            throw new ApiError(400, 'INVALID_QR_ROTATION', 'Thời gian chuyển tiếp khóa QR phải từ 0 đến 1800 giây');
          }
          patch.qr_rotation_grace_sec = String(rg);
        }
        if (body.qr_guest_session_ttl_sec !== undefined) {
          const gt = Math.round(toFiniteNumber(body.qr_guest_session_ttl_sec));
          if (!Number.isFinite(gt) || gt < 60 || gt > 86400) {
            throw new ApiError(400, 'INVALID_GUEST_TTL', 'Thời hạn phiên khách QR phải từ 60 đến 86400 giây');
          }
          patch.qr_guest_session_ttl_sec = String(gt);
        }
        let langChanged = false;
        const rawLangGlobal = body.lang_global !== undefined ? body.lang_global : body.global_lang;
        if (rawLangGlobal !== undefined) {
          const gl = String(rawLangGlobal ?? '').trim().toLowerCase();
          if (!VALID_LANGS.has(gl)) {
            throw new ApiError(400, 'INVALID_LOCALE', 'Ngôn ngữ mặc định toàn hệ thống không hợp lệ');
          }
          patch.lang_global = gl;
          langChanged = true;
        }
        if (body.screens && typeof body.screens === 'object' && !Array.isArray(body.screens)) {
          for (let i = 0; i < SCREEN_LANG_KEYS.length; i++) {
            const [screen, key] = SCREEN_LANG_KEYS[i];
            if (body.screens[screen] !== undefined) {
              const sv = String(body.screens[screen] ?? '').trim().toLowerCase();
              if (!VALID_SCREEN_LANGS.has(sv)) {
                throw new ApiError(400, 'INVALID_LOCALE', `Ngôn ngữ màn hình "${screen}" không hợp lệ`);
              }
              patch[key] = sv;
              langChanged = true;
            }
          }
        }
        for (let i = 0; i < SCREEN_LANG_KEYS.length; i++) {
          const [screen, key] = SCREEN_LANG_KEYS[i];
          if (body[key] !== undefined) {
            const sv = String(body[key] ?? '').trim().toLowerCase();
            if (!VALID_SCREEN_LANGS.has(sv)) {
              throw new ApiError(400, 'INVALID_LOCALE', `Ngôn ngữ màn hình "${screen}" không hợp lệ`);
            }
            patch[key] = sv;
            langChanged = true;
          }
        }
        if (body.qr_max_items !== undefined) {
          const n = Math.round(toFiniteNumber(body.qr_max_items));
          if (!Number.isFinite(n) || n < 1 || n > 200) throw new ApiError(400, 'INVALID_QR_LIMIT', 'Số dòng tối đa mỗi đơn QR phải từ 1 đến 200');
          patch.qr_max_items = String(n);
        }
        if (body.qr_max_qty_per_line !== undefined) {
          const n = Math.round(toFiniteNumber(body.qr_max_qty_per_line));
          if (!Number.isFinite(n) || n < 1 || n > 99) throw new ApiError(400, 'INVALID_QR_LIMIT', 'Số lượng tối đa mỗi món QR phải từ 1 đến 99');
          patch.qr_max_qty_per_line = String(n);
        }
        if (body.qr_approval_threshold !== undefined) {
          const n = Math.round(toFiniteNumber(body.qr_approval_threshold));
          if (!Number.isFinite(n) || n < 0) throw new ApiError(400, 'INVALID_QR_THRESHOLD', 'Ngưỡng duyệt đơn QR phải >= 0');
          patch.qr_approval_threshold = String(n);
        }
        if (body.drawer_mode !== undefined) {
          const dm = String(body.drawer_mode).trim();
          if (!['manual_box', 'escpos_lan'].includes(dm)) {
            throw new ApiError(400, 'INVALID_DRAWER_MODE', 'Chế độ két tiền không hợp lệ');
          }
          patch.drawer_mode = dm;
        }
        if (body.drawer_printer_host !== undefined) {
          patch.drawer_printer_host = String(body.drawer_printer_host ?? '').trim().slice(0, 128);
        }
        if (body.drawer_printer_port !== undefined) {
          const p = Math.round(toFiniteNumber(body.drawer_printer_port));
          if (!Number.isFinite(p) || p < 1 || p > 65535) throw new ApiError(400, 'INVALID_PORT', 'Cổng máy in phải từ 1 đến 65535');
          patch.drawer_printer_port = String(p);
        }
        if (body.drawer_pin !== undefined) {
          const dp = Number(body.drawer_pin) === 1 ? '1' : '0';
          patch.drawer_pin = dp;
        }
        // Wave-7 boolean toggles (stored as '1' | '0')
        for (const bk of [
          'station_split_enabled',
          'kds_voice_enabled',
          'qr_group_session_enabled',
          'pay_at_table_enabled',
          'pay_split_equal_enabled',
          'pay_split_by_item_enabled',
          'pay_at_table_tts_enabled',
          'thank_you_show_voucher',
          'panic_lockdown_enabled',
        ]) {
          if (body[bk] !== undefined) {
            patch[bk] = body[bk] === 0 || body[bk] === '0' || body[bk] === false ? '0' : '1';
          }
        }
        if (body.panic_lockdown_message !== undefined) {
          patch.panic_lockdown_message = String(body.panic_lockdown_message ?? '').trim().slice(0, 300);
        }
        if (body.kds_voice_wake_phrases !== undefined) {
          patch.kds_voice_wake_phrases = String(body.kds_voice_wake_phrases ?? '').trim().slice(0, 300);
        }
        if (body.kds_voice_min_confidence !== undefined) {
          const c = toFiniteNumber(body.kds_voice_min_confidence);
          if (!Number.isFinite(c) || c < 0.1 || c > 0.99) {
            throw new ApiError(400, 'INVALID_CONFIDENCE', 'Độ tin cậy giọng nói phải từ 0.1 đến 0.99');
          }
          patch.kds_voice_min_confidence = String(Math.round(c * 100) / 100);
        }
        if (body.qr_max_party_size !== undefined) {
          const mp = Math.round(toFiniteNumber(body.qr_max_party_size));
          if (!Number.isFinite(mp) || mp < 1 || mp > 30) {
            throw new ApiError(400, 'INVALID_PARTY_SIZE', 'Số khách tối đa mỗi bàn phải từ 1 đến 30');
          }
          patch.qr_max_party_size = String(mp);
        }
        if (body.thank_you_template !== undefined) {
          const tmpl = String(body.thank_you_template).trim();
          if (!['truyen_thong', 'hien_dai', 'tri_an_voucher'].includes(tmpl)) {
            throw new ApiError(400, 'INVALID_TEMPLATE', 'Mẫu màn hình cảm ơn không hợp lệ');
          }
          patch.thank_you_template = tmpl;
        }
        for (const tk of ['thank_you_title', 'thank_you_message', 'thank_you_note', 'thank_you_voucher_code']) {
          if (body[tk] !== undefined) patch[tk] = String(body[tk] ?? '').trim().slice(0, 300);
        }
        if (body.bank_account_no !== undefined && body.bank_account === undefined) {
          patch.bank_account = String(body.bank_account_no ?? '').trim();
        }
        if (body.bank_account_name !== undefined && body.bank_holder === undefined) {
          patch.bank_holder = String(body.bank_account_name ?? '').trim();
        }

        for (const k of ['wifi_name', 'wifi_pass', 'receipt_footer', 'bank_bin', 'bank_name', 'bank_account', 'bank_holder', 'timezone']) {
          if (body[k] !== undefined) patch[k] = String(body[k] ?? '').trim();
        }

        const nowIso = new Date().toISOString();
        const rawUpdated = db.tx(() => {
          const upd = db.updateSettings(patch, nowIso);
          auditForReq(req, {
            actor: 'Quản lý',
            action: 'settings.update',
            entity_type: 'settings',
            entity_id: 'store',
            detail: `Cập nhật cài đặt quán (${Object.keys(patch).join(', ') || 'không đổi'})`,
          }, nowIso);
          return upd;
        });
        const settings = formatStoreSettings(rawUpdated);
        const network = buildNetworkInfo({ settings, port: getPort(), req });
        const events = [
          {
            type: 'settings:updated',
            payload: { settings, network, effectiveQrBaseUrl: network.effectiveQrBaseUrl },
            publicPayload: { settings: toPublicSettings(settings), effectiveQrBaseUrl: network.effectiveQrBaseUrl },
          },
        ];
        if (langChanged) {
          events.push({
            type: 'settings:language_updated',
            payload: buildLanguageConfig(rawUpdated),
            options: { staffOnly: false },
          });
        }
        if (patch.panic_lockdown_enabled !== undefined || patch.panic_lockdown_message !== undefined) {
          events.push({
            type: 'security:lockdown',
            payload: { enabled: settings.panic_lockdown_enabled === 1, message: settings.panic_lockdown_message },
            options: { staffOnly: false },
          });
        }
        broadcastEvents(events);
        sendJson(res, 200, { ok: true, settings, network, effectiveQrBaseUrl: network.effectiveQrBaseUrl });
        return true;
      }

      // #4 GET /api/qr (M3: V1-V20 up to 1200 bytes + Alphanumeric auto-mode)
      if (method === 'GET' && pathname === '/api/qr') {
        if (!auth.authenticated) {
          const rChk = qrRenderLimiter.check(`qr_svg:${auth.ip}`);
          if (!rChk.allowed) {
            throw new ApiError(
              429,
              'RATE_LIMITED',
              `Quá nhiều yêu cầu tạo ảnh QR. Vui lòng thử lại sau ${rChk.retryAfterSec}s.`,
              { retryAfterSec: rChk.retryAfterSec },
              { 'Retry-After': String(rChk.retryAfterSec) }
            );
          }
          qrRenderLimiter.recordFailure(`qr_svg:${auth.ip}`);
        }
        const text = String(url.searchParams.get('text') || '').trim();
        if (!text) {
          throw new ApiError(400, 'QR_EMPTY_TEXT', 'Nội dung mã QR không được để trống');
        }
        const byteLen = Buffer.byteLength(text, 'utf8');
        if (byteLen > 1200) {
          throw new ApiError(400, 'QR_PAYLOAD_TOO_LARGE', 'Nội dung mã QR vượt quá giới hạn 1200 byte');
        }
        const format = String(url.searchParams.get('format') || 'svg').toLowerCase();
        if (format !== 'svg' && format !== 'json') {
          throw new ApiError(400, 'INVALID_FORMAT', 'Định dạng mã QR chỉ hỗ trợ svg hoặc json');
        }
        const ecc = String(url.searchParams.get('ecc') || 'M').toUpperCase();
        if (!['L', 'M', 'Q', 'H'].includes(ecc)) {
          throw new ApiError(400, 'INVALID_ECC', 'Mức sửa lỗi QR chỉ hỗ trợ L, M, Q, H');
        }
        const rawMode = String(url.searchParams.get('mode') || 'auto').toLowerCase();
        const mode = ['auto', 'byte', 'alphanumeric'].includes(rawMode) ? rawMode : 'auto';
        const rawSize = url.searchParams.get('size');
        const parsedSize = rawSize !== null && rawSize !== '' ? toFiniteNumber(rawSize) : 256;
        const sizeParam =
          Number.isFinite(parsedSize) && parsedSize > 0
            ? Math.min(4096, Math.max(32, Math.round(parsedSize)))
            : 256;
        const rawMargin = url.searchParams.get('margin');
        const parsedMargin = rawMargin !== null && rawMargin !== '' ? toFiniteNumber(rawMargin) : 4;
        const marginParam = Number.isFinite(parsedMargin)
          ? Math.min(32, Math.max(0, Math.floor(parsedMargin)))
          : 4;

        let qrData;
        try {
          qrData = qr.encode(text, { ecc, mode });
        } catch (qrErr) {
          const errCode =
            qrErr && (qrErr.code === 'QR_PAYLOAD_TOO_LARGE' || /too large|exceed/i.test(String(qrErr.message || '')))
              ? 'QR_PAYLOAD_TOO_LARGE'
              : (qrErr && qrErr.code) || 'QR_ENCODE_ERROR';
          throw new ApiError(
            400,
            errCode,
            (qrErr && qrErr.message) || 'Không thể tạo mã QR cho nội dung này'
          );
        }

        if (format === 'json') {
          sendJson(res, 200, {
            ok: true,
            text: qrData.text,
            version: qrData.version,
            ecc: qrData.ecc,
            mode: qrData.mode || mode,
            mask: qrData.mask,
            size: qrData.size,
            modules: qrData.modules,
          });
          return true;
        }

        const svg = qr.toSVG(qrData, {
          margin: marginParam,
          size: sizeParam,
          dark: '#000000',
          light: '#ffffff',
        });
        const svgBuf = Buffer.from(svg, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Content-Length': svgBuf.length,
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(svgBuf);
        return true;
      }

      /* ====================================================================
         GROUP B: TABLES, TABLE SESSION & ADMIN TABLE CRUD (#5 - #9)
         ==================================================================== */

      // #5 GET /api/tables & GET /api/tables/public
      if (method === 'GET' && pathname === '/api/tables/public') {
        const publicTables = db.getTablesWithSummary().map((t) => ({
          id: t.id,
          code: t.code,
          name: t.name,
          zone: t.zone,
          seats: t.seats,
          status: t.status,
          guest_count: t.guest_count,
          sort_order: t.sort_order,
        }));
        sendJson(res, 200, { ok: true, tables: publicTables });
        return true;
      }

      if (method === 'GET' && pathname === '/api/tables') {
        const rawTables = db.getTablesWithSummary();
        const isStaffQrViewer = auth.authenticated && auth.staff && hasRole(auth.staff.role, ['cashier', 'manager']);
        const tables = isStaffQrViewer
          ? attachTablesQr(rawTables, req)
          : auth.authenticated
          ? rawTables.map(({ qr_token_version: _qv, ...rest }) => rest)
          : rawTables.map(toPublicTable);
        sendJson(res, 200, { ok: true, tables });
        return true;
      }

      // POST /api/admin/tables/rotate-all-qr
      if (method === 'POST' && pathname === '/api/admin/tables/rotate-all-qr') {
        requirePermission(req, 'admin:tables');
        const nowIso = new Date().toISOString();
        const result = db.tx(() => {
          const rot = db.rotateAllTablesQrVersion(nowIso);
          auditForReq(req, {
            action: 'table.rotate_all_qr',
            entity_type: 'table',
            entity_id: 'all',
            detail: `Xoay mã QR cho toàn bộ ${rot.updatedCount} bàn (vô hiệu hóa ảnh QR cũ)`,
          }, nowIso);
          return rot;
        });
        const tables = attachTablesQr(result.tables, req);
        broadcastEvents([
          {
            type: 'tables:updated',
            payload: { action: 'rotated_all', tables },
            publicPayload: { action: 'rotated_all', tables: result.tables.map(toPublicTable) },
          },
        ]);
        sendJson(res, 200, { ok: true, updatedCount: result.updatedCount, tables });
        return true;
      }

      // POST /api/admin/tables/:id/rotate-qr
      m = /^\/api\/admin\/tables\/([^/]+)\/rotate-qr$/.exec(pathname);
      if (method === 'POST' && m) {
        requirePermission(req, 'admin:tables');
        const tableId = parseEntityId(m[1], 'TABLE_NOT_FOUND', 'Không tìm thấy bàn');
        const nowIso = new Date().toISOString();
        const updated = db.tx(() => {
          const t = db.rotateTableQrVersion(tableId, nowIso);
          if (!t) throw new ApiError(404, 'TABLE_NOT_FOUND', 'Không tìm thấy bàn');
          auditForReq(req, {
            action: 'table.rotate_qr',
            entity_type: 'table',
            entity_id: String(t.id),
            detail: `Xoay mã QR bàn ${t.name} lên phiên bản v${t.qr_token_version}`,
          }, nowIso);
          return t;
        });
        const settings = db.getSettings();
        const formattedSettings = formatStoreSettings(settings);
        const net = buildNetworkInfo({ settings, port: getPort(), req });
        const tableWithQr = attachTableQr(updated, net.effectiveQrBaseUrl, formattedSettings);
        const rawTables = db.getTablesWithSummary();
        const allTables = attachTablesQr(rawTables, req);
        broadcastEvents([
          {
            type: 'tables:updated',
            payload: { action: 'rotated', table: tableWithQr, tables: allTables },
            publicPayload: { action: 'rotated', table: toPublicTable(updated), tables: rawTables.map(toPublicTable) },
          },
        ]);
        sendJson(res, 200, {
          ok: true,
          table: tableWithQr,
          qr_token: tableWithQr.qr_token,
          qr_url: tableWithQr.qr_url,
          qr_token_version: tableWithQr.qr_token_version,
        });
        return true;
      }

      // #6 GET /api/tables/:code/session
      m = /^\/api\/tables\/([^/]+)\/session$/.exec(pathname);
      if (method === 'GET' && m) {
        let code;
        try {
          code = decodeURIComponent(m[1]);
        } catch (_) {
          throw new ApiError(400, 'INVALID_TABLE_CODE', 'Mã bàn không hợp lệ');
        }
        const table = db.findTableByCode(code);
        if (!table) {
          throw new ApiError(404, 'TABLE_NOT_FOUND', 'Bàn không tồn tại hoặc đã ngừng phục vụ');
        }
        const isStaffCaller = auth.authenticated && auth.staff;
        if (!isStaffCaller) {
          const w6s = formatStoreSettings(db.getSettings());
          const suppliedToken = String(
            url.searchParams.get('e') || url.searchParams.get('t') || url.searchParams.get('qr_token') || ''
          ).trim();
          verifyGuestAccess(req, table, suppliedToken, w6s);
        }
        const rawSummary = db.getTableSummaryById(table.id);
        const tableSummary = isStaffCaller
          ? rawSummary
          : (() => {
              const { qr_token_version: _qv, ...rest } = rawSummary || {};
              return rest;
            })();
        let openOrder = null;
        const openRaw = db.getOpenOrderByTableId(table.id);
        if (openRaw) {
          openOrder = db.getHydratedOrder(openRaw.id);
        } else if (table.active_order_id) {
          const cand = db.getHydratedOrder(table.active_order_id);
          if (cand && cand.status === 'open') openOrder = cand;
        }
        const pendingAlerts = db.listAlerts({ status: 'pending', table_id: table.id });
        sendJson(res, 200, {
          ok: true,
          table: tableSummary,
          order: openOrder,
          pendingAlerts,
        });
        return true;
      }

      // #7 POST /api/admin/tables
      if (method === 'POST' && pathname === '/api/admin/tables') {
        const body = await readJsonBody(req);
        const rawCode = String(body.code ?? '').trim();
        if (!rawCode || rawCode.length > 24 || /[\s/?#&]/.test(rawCode)) {
          throw new ApiError(
            400,
            'INVALID_TABLE_CODE',
            'Mã bàn không hợp lệ (không để trống, tối đa 24 ký tự và không chứa khoảng trắng)'
          );
        }
        const code = /^\d$/.test(rawCode) ? `0${rawCode}` : rawCode;
        const rawSeats = body.seats !== undefined ? toFiniteNumber(body.seats) : 4;
        const seats = Number.isFinite(rawSeats) ? Math.round(rawSeats) : NaN;
        if (!Number.isSafeInteger(seats) || seats < 1 || seats > 60) {
          throw new ApiError(400, 'INVALID_SEATS', 'Số ghế của bàn phải từ 1 đến 60');
        }
        const explicitSortOrder =
          body.sort_order !== undefined && body.sort_order !== null
            ? parseSortOrder(body.sort_order)
            : undefined;
        const zone = String(body.zone || 'Sân vườn').trim() || 'Sân vườn';
        const name = String(body.name || '').trim() || `Bàn ${code}`;
        const nowIso = new Date().toISOString();

        const { summary, allTables } = db.tx(() => {
          if (db.findTableByCode(code)) {
            throw new ApiError(409, 'DUPLICATE_TABLE_CODE', `Mã bàn "${code}" đã tồn tại`);
          }
          const sortOrder =
            explicitSortOrder !== undefined
              ? explicitSortOrder
              : /^\d+$/.test(code)
              ? Math.min(MAX_SORT_ORDER, Math.max(MIN_SORT_ORDER, Math.round(Number(code)) || 0))
              : undefined;
          const inserted = db.insertTable({
            code,
            name,
            zone,
            seats,
            sort_order: sortOrder,
            nowIso,
          });
          return {
            summary: db.getTableSummaryById(inserted.id),
            allTables: db.getTablesWithSummary(),
          };
        });

        broadcastEvents([
          {
            type: 'tables:updated',
            payload: { action: 'created', table: summary, tables: allTables },
          },
        ]);

        const net = buildNetworkInfo({ settings: db.getSettings(), port: getPort(), req });
        sendJson(res, 201, { ok: true, table: attachTableQr(summary, net.effectiveQrBaseUrl) });
        return true;
      }

      // #8 PATCH /api/admin/tables/:id & #9 DELETE /api/admin/tables/:id
      m = /^\/api\/admin\/tables\/([^/]+)$/.exec(pathname);
      if (m && (method === 'PATCH' || method === 'DELETE')) {
        const tableId = parseEntityId(m[1], 'TABLE_NOT_FOUND', 'Không tìm thấy bàn');

        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const nowIso = new Date().toISOString();

          const { summary, allTables, updatedOpenOrder } = db.tx(() => {
            const existing = db.getTableById(tableId);
            if (!existing) {
              throw new ApiError(404, 'TABLE_NOT_FOUND', 'Không tìm thấy bàn');
            }
            const patch = {};

            if (body.code !== undefined) {
              const rawCode = String(body.code ?? '').trim();
              if (!rawCode || rawCode.length > 24 || /[\s/?#&]/.test(rawCode)) {
                throw new ApiError(400, 'INVALID_TABLE_CODE', 'Mã bàn không hợp lệ');
              }
              const nextCode = /^\d$/.test(rawCode) ? `0${rawCode}` : rawCode;
              const dup = db.findTableByCode(nextCode);
              if (dup && dup.id !== existing.id) {
                throw new ApiError(409, 'DUPLICATE_TABLE_CODE', `Mã bàn "${nextCode}" đã tồn tại`);
              }
              patch.code = nextCode;
            }

            if (body.name !== undefined) {
              const nm = String(body.name ?? '').trim();
              if (!nm) {
                throw new ApiError(400, 'INVALID_TABLE_NAME', 'Tên bàn không được để trống');
              }
              patch.name = nm;
            }

            if (body.zone !== undefined) {
              const zn = String(body.zone ?? '').trim();
              if (!zn) {
                throw new ApiError(400, 'INVALID_ZONE', 'Khu vực không được để trống');
              }
              patch.zone = zn;
            }

            if (body.seats !== undefined) {
              const rawSeats = toFiniteNumber(body.seats);
              const seats = Number.isFinite(rawSeats) ? Math.round(rawSeats) : NaN;
              if (!Number.isSafeInteger(seats) || seats < 1 || seats > 60) {
                throw new ApiError(400, 'INVALID_SEATS', 'Số ghế của bàn phải từ 1 đến 60');
              }
              patch.seats = seats;
            }

            if (body.sort_order !== undefined && body.sort_order !== null) {
              patch.sort_order = parseSortOrder(body.sort_order);
            }

            db.updateTable(existing.id, patch, nowIso);
            const openOrd = db.getOpenOrderByTableId(existing.id);
            return {
              summary: db.getTableSummaryById(existing.id),
              allTables: db.getTablesWithSummary(),
              updatedOpenOrder: openOrd ? db.getHydratedOrder(openOrd.id) : null,
            };
          });

          const events = [
            {
              type: 'tables:updated',
              payload: { action: 'updated', table: summary, tables: allTables },
            },
          ];
          if (updatedOpenOrder) {
            events.push({ type: 'order:updated', payload: { order: updatedOpenOrder } });
          }
          broadcastEvents(events);

          const net = buildNetworkInfo({ settings: db.getSettings(), port: getPort(), req });
          sendJson(res, 200, { ok: true, table: attachTableQr(summary, net.effectiveQrBaseUrl) });
          return true;
        }

        // DELETE /api/admin/tables/:id
        const { deletedId, allTables, unassignedReservation } = db.tx(() => {
          const existing = db.getTableById(tableId);
          if (!existing) {
            throw new ApiError(404, 'TABLE_NOT_FOUND', 'Không tìm thấy bàn');
          }
          const openOrd = db.getOpenOrderByTableId(existing.id);
          if (existing.active_order_id != null || openOrd != null) {
            throw new ApiError(
              409,
              'TABLE_HAS_OPEN_ORDER',
              `Không thể xoá ${existing.name} khi đang có khách hoặc đơn chưa thanh toán`
            );
          }
          const prevResvId = existing.active_reservation_id;
          db.deleteTable(existing.id);
          auditForReq(req, {
            actor: 'Quản lý',
            action: 'table.delete',
            entity_type: 'table',
            entity_id: String(existing.id),
            detail: `Xoá ${existing.name} (mã ${existing.code})`,
          }, new Date().toISOString());
          return {
            deletedId: existing.id,
            allTables: db.getTablesWithSummary(),
            unassignedReservation: prevResvId != null ? db.getReservationById(prevResvId) : null,
          };
        });

        const delEvents = [
          {
            type: 'tables:updated',
            payload: { action: 'deleted', deletedId, tables: allTables },
          },
        ];
        if (unassignedReservation) {
          delEvents.push({
            type: 'reservation:updated',
            payload: { reservation: unassignedReservation },
          });
        }
        broadcastEvents(delEvents);

        sendJson(res, 200, { ok: true, deletedId });
        return true;
      }

      /* ====================================================================
         GROUP C: MENU CATALOG, STOCK TOGGLE & DISH CRUD (#10 - #14)
         ==================================================================== */

      // #10 GET /api/menu & GET /api/admin/menu
      if (method === 'GET' && (pathname === '/api/menu' || pathname === '/api/admin/menu')) {
        const includeInactive =
          url.searchParams.get('all') === '1' ||
          url.searchParams.get('include_inactive') === '1';
        sendJson(res, 200, {
          ok: true,
          items: db.listMenuItems({ includeInactive }),
        });
        return true;
      }

      // #13 POST /api/admin/menu/reset-stock (STATIC BEFORE /api/admin/menu/:id)
      if (method === 'POST' && pathname === '/api/admin/menu/reset-stock') {
        const body = await readJsonBody(req);
        const targetAvailable =
          body.available === undefined ? 1 : body.available ? 1 : 0;
        const nowIso = new Date().toISOString();

        const { updatedCount, items } = db.tx(() => {
          const cnt = db.resetAllMenuStock(targetAvailable, nowIso);
          return {
            updatedCount: cnt,
            items: db.listMenuItems({ includeInactive: false }),
          };
        });

        broadcastEvents([
          {
            type: 'menu:updated',
            payload: { action: 'reset_stock', available: targetAvailable, items },
          },
        ]);

        sendJson(res, 200, { ok: true, updatedCount, items });
        return true;
      }

      // #11 POST /api/admin/menu
      if (method === 'POST' && pathname === '/api/admin/menu') {
        const body = await readJsonBody(req, MENU_JSON_BODY_MAX_BYTES);
        const name = String(body.name ?? '').trim();
        if (!name) {
          throw new ApiError(400, 'INVALID_DISH_NAME', 'Tên món ăn không được để trống');
        }
        const rawPrice = toFiniteNumber(body.price);
        const price = Number.isFinite(rawPrice) ? Math.round(rawPrice) : NaN;
        if (!Number.isFinite(rawPrice) || !Number.isSafeInteger(price) || price < 1 || price > MAX_VND) {
          throw new ApiError(
            400,
            'INVALID_PRICE',
            'Giá bán phải là số nguyên từ 1đ đến 1.000.000.000.000đ'
          );
        }
        let cost_price = null;
        if (body.cost_price !== undefined && body.cost_price !== null && body.cost_price !== '') {
          const rawCost = toFiniteNumber(body.cost_price);
          const cp = Number.isFinite(rawCost) ? Math.round(rawCost) : NaN;
          if (!Number.isFinite(rawCost) || !Number.isSafeInteger(cp) || cp < 0 || cp > MAX_VND) {
            throw new ApiError(400, 'INVALID_COST_PRICE', 'Giá vốn phải là số nguyên từ 0đ đến 1.000.000.000.000đ');
          }
          cost_price = cp;
        }
        const explicitSortOrder =
          body.sort_order !== undefined && body.sort_order !== null
            ? parseSortOrder(body.sort_order)
            : undefined;

        const explicitIdRaw = body.id !== undefined && body.id !== null ? String(body.id).trim() : '';
        const baseSlug = slugifyVi(explicitIdRaw || name) || `mon-${Date.now()}`;
        const tab = String(body.tab || 'Phở & Bún').trim() || 'Phở & Bún';
        const cat = String(body.cat || 'Món mới').trim() || 'Món mới';
        const portion = String(body.portion || '1 phần').trim() || '1 phần';
        const description = String(body.description ?? body.desc ?? '').trim();
        const image_key = String(body.image_key || 'pho_bo').trim() || 'pho_bo';
        const image_url =
          body.image_url !== undefined ? validateMenuImageUrl(body.image_url) : null;
        const allergens =
          body.allergens !== undefined ? Modifiers.normalizeAllergens(body.allergens) : [];
        const station_id =
          typeof body.station_id === 'string' && body.station_id.trim()
            ? body.station_id.trim().toLowerCase()
            : inferDishStationId({ name, tab, cat });
        const is_cutout = body.is_cutout ? 1 : 0;
        const available = body.available === undefined ? 1 : body.available ? 1 : 0;
        const nowIso = new Date().toISOString();

        const { item, items } = db.tx(() => {
          let dishId = baseSlug;
          const existing = db.getMenuItemById(dishId);
          let createdOrReactivated;

          if (explicitIdRaw) {
            if (existing && existing.active === 1) {
              throw new ApiError(409, 'DUPLICATE_MENU_ID', `Mã món "${dishId}" đã tồn tại`);
            }
            if (existing && existing.active === 0) {
              createdOrReactivated = db.updateMenuItem(
                dishId,
                {
                  name,
                  tab,
                  cat,
                  portion,
                  price,
                  cost_price,
                  description,
                  image_key,
                  image_url,
                  allergens,
                  station_id,
                  is_cutout,
                  available,
                  active: 1,
                  ...(explicitSortOrder !== undefined ? { sort_order: explicitSortOrder } : {}),
                },
                nowIso
              );
            } else {
              createdOrReactivated = db.insertMenuItem(
                {
                  id: dishId,
                  name,
                  tab,
                  cat,
                  portion,
                  price,
                  cost_price,
                  description,
                  image_key,
                  image_url,
                  allergens,
                  station_id,
                  is_cutout,
                  available,
                  active: 1,
                  sort_order: explicitSortOrder,
                },
                nowIso
              );
            }
          } else {
            let suffix = 2;
            while (db.getMenuItemById(dishId)) {
              dishId = `${baseSlug}-${suffix++}`;
            }
            createdOrReactivated = db.insertMenuItem(
              {
                id: dishId,
                name,
                tab,
                cat,
                portion,
                price,
                cost_price,
                description,
                image_key,
                image_url,
                allergens,
                station_id,
                is_cutout,
                available,
                active: 1,
                sort_order: explicitSortOrder,
              },
              nowIso
            );
          }

          auditForReq(req, {
            actor: 'Quản lý',
            action: 'dish.create',
            entity_type: 'menu_item',
            entity_id: createdOrReactivated.id,
            detail: `Thêm món "${createdOrReactivated.name}" (${createdOrReactivated.price.toLocaleString('vi-VN')}đ)`,
          }, nowIso);

          return {
            item: createdOrReactivated,
            items: db.listMenuItems({ includeInactive: false }),
          };
        });

        broadcastEvents([
          {
            type: 'menu:updated',
            payload: { action: 'created', item, items },
          },
        ]);

        await autoTranslateMenuItemBounded(item);

        sendJson(res, 201, { ok: true, item });
        return true;
      }

      // #12 PATCH /api/admin/menu/:id & #14 DELETE /api/admin/menu/:id
      m = /^\/api\/admin\/menu\/([^/]+)$/.exec(pathname);
      if (m && (method === 'PATCH' || method === 'DELETE')) {
        let dishId;
        try {
          dishId = decodeURIComponent(m[1]).trim();
        } catch (_) {
          throw new ApiError(400, 'INVALID_MENU_ID', 'Mã món không hợp lệ');
        }
        const nowIso = new Date().toISOString();

        if (method === 'PATCH') {
          const body = await readJsonBody(req, MENU_JSON_BODY_MAX_BYTES);
          const validatedImageUrl =
            body.image_url !== undefined ? validateMenuImageUrl(body.image_url) : undefined;
          const { updated, items } = db.tx(() => {
            const existing = db.getMenuItemById(dishId);
            if (!existing) {
              throw new ApiError(404, 'MENU_ITEM_NOT_FOUND', 'Không tìm thấy món ăn trong thực đơn');
            }
            const patch = {};
            if (body.name !== undefined) {
              const nm = String(body.name ?? '').trim();
              if (!nm) throw new ApiError(400, 'INVALID_DISH_NAME', 'Tên món không được để trống');
              patch.name = nm;
            }
            if (body.tab !== undefined) {
              const tb = String(body.tab ?? '').trim();
              if (!tb) throw new ApiError(400, 'INVALID_TAB', 'Danh mục chính không được để trống');
              patch.tab = tb;
            }
            if (body.cat !== undefined) {
              const ct = String(body.cat ?? '').trim();
              if (!ct) throw new ApiError(400, 'INVALID_CAT', 'Nhóm phụ không được để trống');
              patch.cat = ct;
            }
            if (body.portion !== undefined) {
              patch.portion = String(body.portion ?? '').trim() || '1 phần';
            }
            if (body.price !== undefined) {
              const rawPr = toFiniteNumber(body.price);
              const pr = Number.isFinite(rawPr) ? Math.round(rawPr) : NaN;
              if (!Number.isFinite(rawPr) || !Number.isSafeInteger(pr) || pr < 1 || pr > MAX_VND) {
                throw new ApiError(
                  400,
                  'INVALID_PRICE',
                  'Giá bán phải là số nguyên từ 1đ đến 1.000.000.000.000đ'
                );
              }
              patch.price = pr;
            }
            if (body.cost_price !== undefined) {
              if (body.cost_price === null || body.cost_price === '') {
                patch.cost_price = null;
              } else {
                const rawCp = toFiniteNumber(body.cost_price);
                const cp = Number.isFinite(rawCp) ? Math.round(rawCp) : NaN;
                if (!Number.isFinite(rawCp) || !Number.isSafeInteger(cp) || cp < 0 || cp > MAX_VND) {
                  throw new ApiError(400, 'INVALID_COST_PRICE', 'Giá vốn phải là số nguyên từ 0đ đến 1.000.000.000.000đ');
                }
                patch.cost_price = cp;
              }
            }
            if (body.description !== undefined || body.desc !== undefined) {
              patch.description = String(body.description ?? body.desc ?? '').trim();
            }
            if (body.image_key !== undefined) {
              patch.image_key = String(body.image_key ?? '').trim() || existing.image_key;
            }
            if (validatedImageUrl !== undefined) {
              patch.image_url = validatedImageUrl;
            }
            if (body.allergens !== undefined) {
              patch.allergens = Modifiers.normalizeAllergens(body.allergens);
            }
            if (body.station_id !== undefined && String(body.station_id).trim()) {
              patch.station_id = String(body.station_id).trim().toLowerCase();
            }
            if (body.is_cutout !== undefined) {
              patch.is_cutout = body.is_cutout ? 1 : 0;
            }
            if (body.available !== undefined) {
              patch.available = body.available ? 1 : 0;
            }
            if (body.active !== undefined) {
              patch.active = body.active ? 1 : 0;
              if (patch.active === 1 && existing.active === 0 && body.available === undefined) {
                patch.available = 1;
              }
            }
            if (body.sort_order !== undefined && body.sort_order !== null) {
              patch.sort_order = parseSortOrder(body.sort_order);
            }

            const item = db.updateMenuItem(dishId, patch, nowIso);
            const isRestore = existing.active === 0 && item.active === 1;
            auditForReq(req, {
              actor: 'Quản lý',
              action: isRestore ? 'dish.restore' : 'dish.update',
              entity_type: 'menu_item',
              entity_id: item.id,
              detail: isRestore
                ? `Khôi phục món "${item.name}"`
                : `Cập nhật món "${item.name}" (${Object.keys(patch).join(', ') || 'không đổi'})`,
            }, nowIso);
            return {
              updated: item,
              items: db.listMenuItems({ includeInactive: false }),
            };
          });

          broadcastEvents([
            {
              type: 'menu:updated',
              payload: { action: 'updated', item: updated, items },
            },
          ]);

          if (
            body.name !== undefined ||
            body.description !== undefined ||
            body.desc !== undefined ||
            body.portion !== undefined ||
            body.tab !== undefined ||
            body.cat !== undefined
          ) {
            await autoTranslateMenuItemBounded(updated);
          }

          sendJson(res, 200, { ok: true, item: updated });
          return true;
        }

        // DELETE /api/admin/menu/:id (soft-delete preserving historical snapshots)
        const { updated, items } = db.tx(() => {
          const existing = db.getMenuItemById(dishId);
          if (!existing) {
            throw new ApiError(404, 'MENU_ITEM_NOT_FOUND', 'Không tìm thấy món ăn trong thực đơn');
          }
          const item = db.softDeleteMenuItem(dishId, nowIso);
          auditForReq(req, {
            actor: 'Quản lý',
            action: 'dish.delete',
            entity_type: 'menu_item',
            entity_id: item.id,
            detail: `Xoá mềm món "${item.name}"`,
          }, nowIso);
          return {
            updated: item,
            items: db.listMenuItems({ includeInactive: false }),
          };
        });

        broadcastEvents([
          {
            type: 'menu:updated',
            payload: { action: 'deleted', item: updated, items },
          },
        ]);

        sendJson(res, 200, { ok: true, item: updated });
        return true;
      }

      /* ====================================================================
         GROUP D: ORDERS, ROUNDS, KDS, HALL & POS OPERATIONS (#15 - #27)
         ==================================================================== */

      // #15 POST /api/orders
      if (method === 'POST' && pathname === '/api/orders') {
        const body = await readJsonBody(req);
        if (auth.sessionInvalid && (body.source === 'pos' || req._listenerRole === 'internal')) {
          throw new ApiError(
            401,
            'SESSION_INVALID',
            'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
            {},
            { 'Set-Cookie': buildClearSessionCookie({ isSecure: isRequestHttps(req) }) }
          );
        }
        if (auth.authenticated && auth.staff && !staffCan(auth.staff, 'action:pos_order') && body.source === 'pos') {
          throw new ApiError(403, 'FORBIDDEN', 'Bạn không có quyền tạo đơn POS');
        }
        const isPosCaller = Boolean(
          (auth.authenticated && auth.staff && staffCan(auth.staff, 'action:pos_order')) ||
            (!auth.authenticated && !auth.sessionInvalid && isDeferredPosRequest(req, body))
        );
        const w6Settings = formatStoreSettings(db.getSettings());
        if (!isPosCaller) {
          enforcePanicLockdown(w6Settings);
        }
        const idem = checkIdempotencyReplay(req, res, 'POST', pathname, body);
        if (idem.replayed) return true;
        let verifiedGuest = null;
        if (!isPosCaller) {
          checkHoneypot(body, req, String(body.table_code || ''));
          const chk = publicPostLimiter.check(`orders:${auth.ip}`);
          if (!chk.allowed) {
            throw new ApiError(429, 'RATE_LIMITED', `Quá nhiều lượt gửi đơn. Thử lại sau ${chk.retryAfterSec}s.`, { retryAfterSec: chk.retryAfterSec }, { 'Retry-After': String(chk.retryAfterSec) });
          }
          publicPostLimiter.recordFailure(`orders:${auth.ip}`);
          const tblCodeRaw = String(body.table_code || '').trim();
          if (tblCodeRaw) {
            const tblCheck = db.findTableByCode(tblCodeRaw);
            const normCode = tblCheck ? tblCheck.code : normalizeTableCode(tblCodeRaw);
            if (tblCheck) {
              verifiedGuest = verifyGuestAccess(req, tblCheck, body.qr_token ?? body.e ?? body.t, w6Settings);
              // Increment qrTableLimiter ONLY after guest verification succeeds so spoofers can't lock out a table (BE-018)
              const tChk = qrTableLimiter.check(`qr_tbl:${normCode}`);
              if (!tChk.allowed) {
                auditForReq(req, { action: 'qr.blocked', entity_type: 'table', entity_id: normCode, detail: 'Vượt giới hạn tốc độ gọi món QR theo bàn' });
                throw new ApiError(429, 'RATE_LIMITED', `Bàn ${normCode} gửi đơn quá nhanh, vui lòng thử lại sau ${tChk.retryAfterSec}s.`, { retryAfterSec: tChk.retryAfterSec }, { 'Retry-After': String(tChk.retryAfterSec) });
              }
              qrTableLimiter.recordFailure(`qr_tbl:${normCode}`);
            }
          }
        }
        const orderType = isPosCaller && body.order_type === 'takeaway' ? 'takeaway' : 'dine_in';
        const source = isPosCaller
          ? (['qr', 'pos', 'reservation'].includes(body.source) ? body.source : 'pos')
          : 'qr';
        const allowEmpty = isPosCaller && source === 'pos' && body.allow_empty === true;
        if (Array.isArray(body.items) && body.items.length > MAX_ITEMS_PER_REQUEST) {
          throw new ApiError(
            400,
            'TOO_MANY_ITEMS',
            'Số dòng món trong một yêu cầu không được vượt quá 500 mục'
          );
        }
        const rawItems = Array.isArray(body.items) ? body.items : [];

        if (!allowEmpty && rawItems.length === 0) {
          throw new ApiError(400, 'EMPTY_ORDER', 'Vui lòng chọn ít nhất 1 món trước khi gửi bếp');
        }
        if (!isPosCaller && rawItems.length > w6Settings.qr_max_items) {
          auditForReq(req, { action: 'qr.blocked', entity_type: 'table', entity_id: String(body.table_code || ''), detail: `Vượt giới hạn dòng món QR (${rawItems.length}/${w6Settings.qr_max_items})` });
          throw new ApiError(400, 'ORDER_LIMIT_EXCEEDED', `Mỗi lần gọi món qua QR tối đa ${w6Settings.qr_max_items} món khác nhau`);
        }

        const parsedItems = rawItems.map((entry) => {
          if (!entry || typeof entry !== 'object') {
            throw new ApiError(400, 'INVALID_ORDER_ITEM', 'Dữ liệu món gọi không hợp lệ');
          }
          const item_id = String(entry.item_id ?? entry.id ?? '').trim();
          const rawQty = toFiniteNumber(entry.qty);
          const qty = Number.isFinite(rawQty) ? Math.round(rawQty) : NaN;
          if (!item_id || !Number.isSafeInteger(qty) || qty < 1 || qty > 999) {
            throw new ApiError(400, 'INVALID_ORDER_ITEM', 'Mã món hoặc số lượng món không hợp lệ');
          }
          if (!isPosCaller && qty > w6Settings.qr_max_qty_per_line) {
            throw new ApiError(400, 'ORDER_LIMIT_EXCEEDED', `Mỗi món qua QR tối đa ${w6Settings.qr_max_qty_per_line} phần`);
          }
          const { modifiers, extra_price } = resolveModifiersWithOverrides(db, entry.modifiers);
          const custom_note = String(entry.custom_note || '').trim();
          const rawNote = String(entry.note || '').trim();
          const note = modifiers.length
            ? Modifiers.formatNoteWithModifiers(modifiers, custom_note || rawNote)
            : rawNote || custom_note;
          return {
            item_id,
            qty,
            note,
            custom_note,
            modifiers,
            extra_price,
            instant_serve: Boolean(isPosCaller && source === 'pos' && entry.instant_serve === true),
          };
        });

        const roundNote = String(body.round_note ?? '').trim();
        const orderNote = String(body.note ?? '').trim();
        const clock = getBusinessClock(new Date());

        const { hydratedOrder, roundNo, addedItems, allTables, autoCheckedInResv, needsApproval } = db.tx(() => {
          // 1. Validate all menu items exist & are in stock atomically
          const missingIds = [];
          const unavailable = [];
          const dishById = new Map();

          for (let i = 0; i < parsedItems.length; i++) {
            const id = parsedItems[i].item_id;
            if (dishById.has(id)) continue;
            const dish = db.getMenuItemById(id);
            if (!dish) {
              missingIds.push(id);
            } else {
              dishById.set(id, dish);
              if (dish.available === 0 || dish.active === 0) {
                unavailable.push({ id: dish.id, name: dish.name });
              }
            }
          }

          if (missingIds.length > 0) {
            throw new ApiError(
              404,
              'MENU_ITEM_NOT_FOUND',
              `Không tìm thấy món trong thực đơn: ${missingIds.join(', ')}`,
              { missingIds }
            );
          }
          if (unavailable.length > 0) {
            throw new ApiError(
              409,
              'SOLD_OUT',
              `Món đã hết hàng: ${unavailable.map((d) => d.name).join(', ')}`,
              { unavailableItems: unavailable }
            );
          }

          const settings = db.getSettings();
          const defaultVat = clampNum(settings.default_vat_rate, 0, 100);
          const defaultService = clampNum(settings.default_service_rate, 0, 100);

          let activeOrder;
          let nextRound;
          let checkedInResv = null;

          if (orderType === 'dine_in') {
            const rawTableCode = String(body.table_code ?? '').trim();
            if (!rawTableCode) {
              throw new ApiError(400, 'MISSING_TABLE', 'Vui lòng chọn bàn trước khi gửi đơn');
            }
            const table = db.findTableByCode(rawTableCode);
            if (!table) {
              throw new ApiError(404, 'TABLE_NOT_FOUND', 'Bàn không tồn tại hoặc đã ngừng phục vụ');
            }

            const existingOpen = db.getOpenOrderByTableId(table.id);
            if (!existingOpen) {
              nextRound = parsedItems.length > 0 ? 1 : 0;
              const verifiedPartySize =
                verifiedGuest && verifiedGuest.guestSession && Number(verifiedGuest.guestSession.party_size) > 0
                  ? Math.round(clampNum(verifiedGuest.guestSession.party_size, 1, 60))
                  : 0;
              const guests =
                body.guest_count !== undefined && Number.isFinite(toFiniteNumber(body.guest_count))
                  ? Math.round(clampNum(toFiniteNumber(body.guest_count), 1, 60))
                  : verifiedPartySize > 0
                  ? verifiedPartySize
                  : table.guest_count > 0
                  ? table.guest_count
                  : Math.min(2, table.seats);

              let linkedResvId = null;
              if (table.active_reservation_id != null) {
                const candidateResv = db.getReservationById(table.active_reservation_id);
                if (candidateResv && candidateResv.status === 'confirmed') {
                  linkedResvId = candidateResv.id;
                }
              }

              activeOrder = db.insertOrder({
                order_code: db.nextOrderCode(clock.compactDate),
                order_type: 'dine_in',
                table_id: table.id,
                table_code: table.code,
                table_name: table.name,
                zone: table.zone,
                guest_count: guests,
                reservation_id: linkedResvId,
                status: 'open',
                current_round: nextRound,
                discount_type: 'amount',
                discount_value: 0,
                vat_rate: defaultVat,
                service_rate: defaultService,
                note: orderNote,
                opened_at: clock.iso,
                updated_at: clock.iso,
              });

              if (linkedResvId != null) {
                checkedInResv = db.updateReservation(linkedResvId, {
                  status: 'checked_in',
                  table_id: table.id,
                  zone: table.zone,
                  checked_in_at: clock.iso,
                });
              }

              db.updateTable(
                table.id,
                {
                  status: 'occupied',
                  guest_count: guests,
                  active_order_id: activeOrder.id,
                  active_reservation_id: null,
                },
                clock.iso
              );
            } else {
              nextRound =
                parsedItems.length > 0 ? existingOpen.current_round + 1 : existingOpen.current_round;
              const orderPatch = {
                current_round: nextRound,
                updated_at: clock.iso,
              };
              const rawNextGuests = toFiniteNumber(body.guest_count);
              if (Number.isFinite(rawNextGuests) && rawNextGuests > 0) {
                orderPatch.guest_count = Math.round(clampNum(rawNextGuests, 1, 60));
              }
              if (orderNote && !existingOpen.note) {
                orderPatch.note = orderNote;
              }
              activeOrder = db.updateOrder(existingOpen.id, orderPatch);

              db.updateTable(
                table.id,
                {
                  status: table.status === 'payment_requested' ? 'payment_requested' : 'occupied',
                  active_order_id: activeOrder.id,
                  ...(orderPatch.guest_count ? { guest_count: orderPatch.guest_count } : {}),
                },
                clock.iso
              );
            }
          } else {
            // takeaway / walk-in
            nextRound = parsedItems.length > 0 ? 1 : 0;
            const guests =
              body.guest_count !== undefined && Number.isFinite(toFiniteNumber(body.guest_count))
                ? Math.round(clampNum(toFiniteNumber(body.guest_count), 1, 60))
                : 1;
            activeOrder = db.insertOrder({
              order_code: db.nextOrderCode(clock.compactDate),
              order_type: 'takeaway',
              table_id: null,
              table_code: 'MV',
              table_name: 'Mang về',
              zone: 'Mang về',
              guest_count: guests,
              status: 'open',
              current_round: nextRound,
              discount_type: 'amount',
              discount_value: 0,
              vat_rate: defaultVat,
              service_rate: defaultService,
              note: orderNote,
              opened_at: clock.iso,
              updated_at: clock.iso,
            });
          }

          let estimatedSubtotal = 0;
          let totalPortions = 0;
          for (let i = 0; i < parsedItems.length; i++) {
            const p = parsedItems[i];
            const dish = dishById.get(p.item_id);
            estimatedSubtotal += (dish.price + p.extra_price) * p.qty;
            totalPortions += p.qty;
          }
          const needsApproval =
            !isPosCaller &&
            source === 'qr' &&
            (w6Settings.qr_security_mode === 'approval_queue' ||
              estimatedSubtotal >= w6Settings.qr_approval_threshold ||
              totalPortions >= 12);

          const rawGuestToken = String(body.guest_token ?? body.gt ?? '').trim();
          const guestSess = rawGuestToken && typeof db.getGuestSessionByTokenHash === 'function'
            ? db.getGuestSessionByTokenHash(hashToken(rawGuestToken))
            : (verifiedGuest && verifiedGuest.guestSession ? verifiedGuest.guestSession : null);
          const validGuestSess = guestSess && activeOrder.table_code && guestSess.table_code === activeOrder.table_code
            ? guestSess
            : null;
          if (activeOrder.table_code && typeof db.linkGuestSessionsToOrder === 'function') {
            db.linkGuestSessionsToOrder(activeOrder.table_code, activeOrder.id);
          }

          const insertedItems = [];
          for (let i = 0; i < parsedItems.length; i++) {
            const p = parsedItems[i];
            const dish = dishById.get(p.item_id);
            const itemStatus = p.instant_serve
              ? 'served'
              : needsApproval
              ? 'pending_approval'
              : 'pending';
            const itemRow = db.insertOrderItem({
              order_id: activeOrder.id,
              round_no: nextRound,
              item_id: dish.id,
              dish_name: dish.name,
              portion: dish.portion,
              image_key: dish.image_key,
              image_url: dish.image_url ?? null,
              allergens: dish.allergens || [],
              is_cutout: dish.is_cutout,
              tab: dish.tab,
              cat: dish.cat,
              unit_price: dish.price + p.extra_price,
              qty: p.qty,
              note: p.note,
              custom_note: p.custom_note,
              modifiers: p.modifiers,
              round_note: roundNote || orderNote,
              source,
              status: itemStatus,
              guest_session_id: validGuestSess ? validGuestSess.id : null,
              guest_label: validGuestSess ? validGuestSess.guest_name : null,
              ordered_at: clock.iso,
              cooking_at: p.instant_serve ? clock.iso : null,
              ready_at: p.instant_serve ? clock.iso : null,
              served_at: p.instant_serve ? clock.iso : null,
            });
            insertedItems.push(itemRow);
          }

          const hydrated = db.getHydratedOrder(activeOrder.id);
          assertOrderTotalsWithinBounds(hydrated.totals);

          return {
            hydratedOrder: hydrated,
            roundNo: nextRound,
            addedItems: insertedItems,
            allTables: db.getTablesWithSummary(),
            autoCheckedInResv: checkedInResv,
            needsApproval,
          };
        });

        const createOrderEvents = [
          {
            type: needsApproval ? 'qr:approval_needed' : 'order:created',
            payload: { order: hydratedOrder, round_no: roundNo, added_items: addedItems, approval_status: needsApproval ? 'pending_approval' : 'approved' },
          },
          {
            type: 'tables:updated',
            payload: { tables: allTables },
          },
        ];
        if (autoCheckedInResv) {
          createOrderEvents.push({
            type: 'reservation:updated',
            payload: { reservation: autoCheckedInResv },
          });
        }
        broadcastEvents(createOrderEvents);

        sendJsonIdem(
          res,
          201,
          {
            ok: true,
            order: hydratedOrder,
            round_no: roundNo,
            added_items: addedItems,
            approval_status: needsApproval ? 'pending_approval' : 'approved',
          },
          idem,
          'POST',
          pathname
        );
        return true;
      }

      // #16 GET /api/orders
      if (method === 'GET' && pathname === '/api/orders') {
        const status = String(url.searchParams.get('status') || 'open').toLowerCase();
        if (!['open', 'paid', 'cancelled', 'all', 'pending_approval'].includes(status)) {
          throw new ApiError(400, 'INVALID_ORDER_STATUS', 'Trạng thái lọc đơn hàng không hợp lệ');
        }
        const orders =
          status === 'pending_approval'
            ? db
                .listHydratedOrders({ status: 'open' })
                .filter(
                  (ord) =>
                    Array.isArray(ord.items) &&
                    ord.items.some((it) => it && it.status === 'pending_approval')
                )
            : db.listHydratedOrders({ status });
        sendJson(res, 200, {
          ok: true,
          orders,
        });
        return true;
      }

      // POST /api/orders/:id/approve-qr
      m = /^\/api\/orders\/([^/]+)\/approve-qr$/.exec(pathname);
      if (method === 'POST' && m) {
        requirePermission(req, 'action:qr_approve');
        const orderId = parseEntityId(m[1], 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
        const nowIso = new Date().toISOString();
        const { hydratedOrder, approvedCount, allTables } = db.tx(() => {
          const order = db.getOrderRaw(orderId);
          if (!order) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
          const items = db.listOrderItems(orderId);
          let count = 0;
          for (const it of items) {
            if (it.status === 'pending_approval') {
              db.updateOrderItem(it.id, { status: 'pending' });
              count++;
            }
          }
          if (count === 0) {
            throw new ApiError(409, 'NO_PENDING_APPROVAL', 'Đơn hàng này không có món nào đang chờ duyệt');
          }
          db.updateOrder(orderId, { updated_at: nowIso });
          auditForReq(req, {
            action: 'qr.approve',
            entity_type: 'order',
            entity_id: String(orderId),
            detail: `Duyệt ${count} món QR đơn ${order.order_code} (${order.table_name || 'Bàn'}) chuyển vào bếp`,
          }, nowIso);
          return {
            hydratedOrder: db.getHydratedOrder(orderId),
            approvedCount: count,
            allTables: db.getTablesWithSummary(),
          };
        });
        broadcastEvents([
          { type: 'order:updated', payload: { order: hydratedOrder, action: 'qr_approved' } },
          { type: 'tables:updated', payload: { tables: allTables } },
        ]);
        sendJson(res, 200, { ok: true, approvedCount, order: hydratedOrder });
        return true;
      }

      // POST /api/orders/:id/reject-qr
      m = /^\/api\/orders\/([^/]+)\/reject-qr$/.exec(pathname);
      if (method === 'POST' && m) {
        requirePermission(req, 'action:qr_approve');
        const orderId = parseEntityId(m[1], 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
        const body = await readJsonBody(req);
        const reason = String(body.reason || 'Từ chối đơn QR nghi vấn / spam').trim();
        const nowIso = new Date().toISOString();
        const { hydratedOrder, rejectedCount, allTables } = db.tx(() => {
          const order = db.getOrderRaw(orderId);
          if (!order) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
          const items = db.listOrderItems(orderId);
          let count = 0;
          let activeLeft = 0;
          for (const it of items) {
            if (it.status === 'pending_approval') {
              db.updateOrderItem(it.id, { status: 'cancelled', cancelled_at: nowIso, cancel_reason: reason });
              count++;
            } else if (it.status !== 'cancelled') {
              activeLeft++;
            }
          }
          if (count === 0) {
            throw new ApiError(409, 'NO_PENDING_APPROVAL', 'Đơn hàng này không có món nào đang chờ duyệt');
          }
          if (activeLeft === 0 && order.status === 'open') {
            db.updateOrder(orderId, { status: 'cancelled', closed_at: nowIso, updated_at: nowIso });
            if (order.table_id != null) {
              db.updateTable(order.table_id, { status: 'empty', guest_count: 0, active_order_id: null }, nowIso);
            }
          } else {
            db.updateOrder(orderId, { updated_at: nowIso });
          }
          auditForReq(req, {
            action: 'qr.reject',
            entity_type: 'order',
            entity_id: String(orderId),
            detail: `Từ chối ${count} món QR đơn ${order.order_code} (${reason})`,
          }, nowIso);
          return {
            hydratedOrder: db.getHydratedOrder(orderId),
            rejectedCount: count,
            allTables: db.getTablesWithSummary(),
          };
        });
        broadcastEvents([
          { type: 'order:updated', payload: { order: hydratedOrder, action: 'qr_rejected' } },
          { type: 'tables:updated', payload: { tables: allTables } },
        ]);
        sendJson(res, 200, { ok: true, rejectedCount, order: hydratedOrder });
        return true;
      }

      // #18 POST /api/orders/:id/items
      m = /^\/api\/orders\/([^/]+)\/items$/.exec(pathname);
      if (method === 'POST' && m) {
        const orderId = parseEntityId(m[1], 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
        const body = await readJsonBody(req);
        if (auth.sessionInvalid && (body.source === 'pos' || req._listenerRole === 'internal')) {
          throw new ApiError(
            401,
            'SESSION_INVALID',
            'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
            {},
            { 'Set-Cookie': buildClearSessionCookie({ isSecure: isRequestHttps(req) }) }
          );
        }
        const w6Settings = formatStoreSettings(db.getSettings());
        const isStaffCaller = Boolean(auth.authenticated && auth.staff);
        const isPosCaller = Boolean(
          (isStaffCaller && staffCan(auth.staff, 'action:pos_order')) ||
            (!isStaffCaller && !auth.sessionInvalid && isDeferredPosRequest(req, body))
        );
        if (isStaffCaller && !isPosCaller) {
          throw new ApiError(403, 'FORBIDDEN', 'Bạn không có quyền thêm món vào đơn hàng');
        }
        if (!isPosCaller) {
          enforcePanicLockdown(w6Settings);
          checkHoneypot(body, req, String(body.table_code || orderId));
          const chk = publicPostLimiter.check(`orders:${auth.ip}`);
          if (!chk.allowed) {
            throw new ApiError(429, 'RATE_LIMITED', `Quá nhiều lượt gửi đơn. Thử lại sau ${chk.retryAfterSec}s.`, { retryAfterSec: chk.retryAfterSec }, { 'Retry-After': String(chk.retryAfterSec) });
          }
          publicPostLimiter.recordFailure(`orders:${auth.ip}`);
        }
        const idem = checkIdempotencyReplay(req, res, 'POST', pathname, body);
        if (idem.replayed) return true;

        let verifiedGuestForItems = null;
        if (!isPosCaller) {
          const preOrder = db.getOrderRaw(orderId);
          if (!preOrder) {
            throw new ApiError(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
          }
          if (preOrder.status !== 'open') {
            throw new ApiError(409, 'ORDER_NOT_OPEN', 'Đơn hàng đã đóng, không thể thêm món');
          }
          if (preOrder.order_type !== 'dine_in' || !preOrder.table_code) {
            throw new ApiError(403, 'FORBIDDEN', 'Khách QR chỉ được gọi thêm món cho đơn tại bàn');
          }
          const tblCheck = db.findTableByCode(preOrder.table_code);
          if (!tblCheck) {
            throw new ApiError(404, 'TABLE_NOT_FOUND', 'Không tìm thấy bàn tương ứng với đơn hàng');
          }
          verifiedGuestForItems = verifyGuestAccess(req, tblCheck, body.qr_token ?? body.e ?? body.t, w6Settings);
          const tChk = qrTableLimiter.check(`qr_tbl:${tblCheck.code}`);
          if (!tChk.allowed) {
            auditForReq(req, { action: 'qr.blocked', entity_type: 'table', entity_id: tblCheck.code, detail: 'Vượt giới hạn tốc độ gọi thêm món QR theo bàn' });
            throw new ApiError(429, 'RATE_LIMITED', `Bàn ${tblCheck.code} gửi đơn quá nhanh, vui lòng thử lại sau ${tChk.retryAfterSec}s.`, { retryAfterSec: tChk.retryAfterSec }, { 'Retry-After': String(tChk.retryAfterSec) });
          }
          qrTableLimiter.recordFailure(`qr_tbl:${tblCheck.code}`);
        }

        if (Array.isArray(body.items) && body.items.length > MAX_ITEMS_PER_REQUEST) {
          throw new ApiError(
            400,
            'TOO_MANY_ITEMS',
            'Số dòng món trong một yêu cầu không được vượt quá 500 mục'
          );
        }
        const rawItems = Array.isArray(body.items) ? body.items : [];
        if (rawItems.length === 0) {
          throw new ApiError(400, 'EMPTY_ITEMS', 'Vui lòng chọn ít nhất 1 món để thêm vào đơn');
        }
        if (!isPosCaller && rawItems.length > w6Settings.qr_max_items) {
          auditForReq(req, { action: 'qr.blocked', entity_type: 'order', entity_id: String(orderId), detail: `Vượt giới hạn dòng món QR (${rawItems.length}/${w6Settings.qr_max_items})` });
          throw new ApiError(400, 'ORDER_LIMIT_EXCEEDED', `Mỗi lần gọi món qua QR tối đa ${w6Settings.qr_max_items} món khác nhau`);
        }

        const parsedItems = rawItems.map((entry) => {
          if (!entry || typeof entry !== 'object') {
            throw new ApiError(400, 'INVALID_ORDER_ITEM', 'Dữ liệu món thêm không hợp lệ');
          }
          const item_id = String(entry.item_id ?? entry.id ?? '').trim();
          const rawQty = toFiniteNumber(entry.qty);
          const qty = Number.isFinite(rawQty) ? Math.round(rawQty) : NaN;
          if (!item_id || !Number.isSafeInteger(qty) || qty < 1 || qty > 999) {
            throw new ApiError(400, 'INVALID_ORDER_ITEM', 'Mã món hoặc số lượng món không hợp lệ');
          }
          if (!isPosCaller && qty > w6Settings.qr_max_qty_per_line) {
            throw new ApiError(400, 'ORDER_LIMIT_EXCEEDED', `Số lượng mỗi món qua QR tối đa ${w6Settings.qr_max_qty_per_line} phần`);
          }
          const { modifiers, extra_price } = resolveModifiersWithOverrides(db, entry.modifiers);
          const custom_note = String(entry.custom_note || '').trim();
          const rawNote = String(entry.note || '').trim();
          const note = modifiers.length
            ? Modifiers.formatNoteWithModifiers(modifiers, custom_note || rawNote)
            : rawNote || custom_note;
          return {
            item_id,
            qty,
            note,
            custom_note,
            modifiers,
            extra_price,
            instant_serve: Boolean(isPosCaller && entry.instant_serve === true),
          };
        });

        const roundNote = String(body.round_note || '').trim();
        const nowIso = new Date().toISOString();

        const { hydratedOrder, roundNo, addedItems, allTables, needsApproval } = db.tx(() => {
          const order = db.getOrderRaw(orderId);
          if (!order) {
            throw new ApiError(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
          }
          if (order.status !== 'open') {
            throw new ApiError(409, 'ORDER_NOT_OPEN', 'Đơn hàng đã đóng, không thể thêm món');
          }

          const missingIds = [];
          const unavailable = [];
          const dishById = new Map();
          for (let i = 0; i < parsedItems.length; i++) {
            const id = parsedItems[i].item_id;
            if (dishById.has(id)) continue;
            const dish = db.getMenuItemById(id);
            if (!dish) missingIds.push(id);
            else {
              dishById.set(id, dish);
              if (dish.available === 0 || dish.active === 0) {
                unavailable.push({ id: dish.id, name: dish.name });
              }
            }
          }
          if (missingIds.length > 0) {
            throw new ApiError(404, 'MENU_ITEM_NOT_FOUND', `Không tìm thấy món: ${missingIds.join(', ')}`);
          }
          if (unavailable.length > 0) {
            throw new ApiError(
              409,
              'SOLD_OUT',
              `Món đã hết hàng: ${unavailable.map((d) => d.name).join(', ')}`,
              { unavailableItems: unavailable }
            );
          }

          let addedSubtotal = 0;
          for (let i = 0; i < parsedItems.length; i++) {
            const p = parsedItems[i];
            const dish = dishById.get(p.item_id);
            addedSubtotal += (dish.price + p.extra_price) * p.qty;
          }
          const requireApproval =
            !isPosCaller &&
            (w6Settings.qr_security_mode === 'approval_queue' ||
              (w6Settings.qr_approval_threshold > 0 && addedSubtotal >= w6Settings.qr_approval_threshold));

          const nextRound = order.current_round + 1;
          db.updateOrder(order.id, { current_round: nextRound, updated_at: nowIso });

          const validItemGuestSess =
            verifiedGuestForItems && verifiedGuestForItems.guestSession && verifiedGuestForItems.guestSession.table_code === order.table_code
              ? verifiedGuestForItems.guestSession
              : null;
          const inserted = [];
          for (let i = 0; i < parsedItems.length; i++) {
            const p = parsedItems[i];
            const dish = dishById.get(p.item_id);
            const itemStatus = p.instant_serve
              ? 'served'
              : requireApproval
              ? 'pending_approval'
              : 'pending';
            inserted.push(
              db.insertOrderItem({
                order_id: order.id,
                round_no: nextRound,
                item_id: dish.id,
                dish_name: dish.name,
                portion: dish.portion,
                image_key: dish.image_key,
                image_url: dish.image_url ?? null,
                allergens: dish.allergens || [],
                is_cutout: dish.is_cutout,
                tab: dish.tab,
                cat: dish.cat,
                unit_price: dish.price + p.extra_price,
                qty: p.qty,
                note: p.note,
                custom_note: p.custom_note,
                modifiers: p.modifiers,
                round_note: roundNote,
                source: isPosCaller ? 'pos' : 'qr',
                status: itemStatus,
                guest_session_id: validItemGuestSess ? validItemGuestSess.id : null,
                guest_label: validItemGuestSess ? validItemGuestSess.guest_name : null,
                ordered_at: nowIso,
                cooking_at: p.instant_serve ? nowIso : null,
                ready_at: p.instant_serve ? nowIso : null,
                served_at: p.instant_serve ? nowIso : null,
              })
            );
          }

          const hydrated = db.getHydratedOrder(order.id);
          assertOrderTotalsWithinBounds(hydrated.totals);

          return {
            hydratedOrder: hydrated,
            roundNo: nextRound,
            addedItems: inserted,
            allTables: db.getTablesWithSummary(),
            needsApproval: requireApproval,
          };
        });

        const events = [];
        if (needsApproval) {
          events.push({
            type: 'order:pending_approval',
            payload: { order: hydratedOrder, round_no: roundNo, added_items: addedItems },
          });
        } else if (addedItems.some((it) => it.status === 'pending')) {
          events.push({
            type: 'order:created',
            payload: { order: hydratedOrder, round_no: roundNo, added_items: addedItems },
          });
        }
        events.push(
          {
            type: 'order:updated',
            payload: { order: hydratedOrder, added_items: addedItems },
          },
          {
            type: 'tables:updated',
            payload: { tables: allTables },
            publicPayload: { tables: allTables.map(toPublicTable) },
          }
        );
        broadcastEvents(events);

        sendJsonIdem(
          res,
          200,
          {
            ok: true,
            order: hydratedOrder,
            round_no: roundNo,
            added_items: addedItems,
            approval_status: needsApproval ? 'pending_approval' : 'approved',
          },
          idem,
          'POST',
          pathname
        );
        return true;
      }

      // #22 PATCH /api/orders/:id/pricing
      m = /^\/api\/orders\/([^/]+)\/pricing$/.exec(pathname);
      if (method === 'PATCH' && m) {
        const orderId = parseEntityId(m[1], 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
        const body = await readJsonBody(req);
        const nowIso = new Date().toISOString();

        const preOrder = db.getOrderRaw(orderId);
        if (!preOrder) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
        if (preOrder.status !== 'open') {
          throw new ApiError(409, 'ORDER_NOT_OPEN', 'Đơn hàng đã đóng, không thể chỉnh sửa giá');
        }

        const effTypePre =
          body.discount_type !== undefined ? body.discount_type : preOrder.discount_type;
        if (body.discount_type !== undefined && !['amount', 'percent'].includes(body.discount_type)) {
          throw new ApiError(400, 'INVALID_DISCOUNT_TYPE', 'Loại giảm giá chỉ hỗ trợ amount hoặc percent');
        }
        let effDiscountValPre = Number(preOrder.discount_value) || 0;
        if (body.discount_value !== undefined) {
          const dv = toFiniteNumber(body.discount_value);
          if (!Number.isFinite(dv) || dv < 0) {
            throw new ApiError(400, 'INVALID_DISCOUNT_VALUE', 'Giá trị giảm giá không hợp lệ');
          }
          if (effTypePre === 'percent' && dv > 100) {
            throw new ApiError(400, 'INVALID_DISCOUNT_VALUE', 'Phần trăm giảm giá phải từ 0% đến 100%');
          }
          effDiscountValPre =
            effTypePre === 'percent'
              ? Math.round(clampNum(dv, 0, 100))
              : Math.min(MAX_VND, Math.max(0, Math.round(dv)));
        } else if (effTypePre === 'percent' && effDiscountValPre > 100) {
          effDiscountValPre = 100;
        }

        // Compute effective discount % OUTSIDE db.tx() so failed override audit logs are NOT rolled back (BE-024)!
        let highDiscAuthorizer = null;
        if (body.discount_type !== undefined || body.discount_value !== undefined) {
          const preHydrated = db.getHydratedOrder(orderId);
          const preSub = preHydrated && preHydrated.totals ? Number(preHydrated.totals.subtotal) || 0 : 0;
          const effPctPre =
            effTypePre === 'percent'
              ? effDiscountValPre
              : preSub > 0
              ? (Math.min(preSub, effDiscountValPre) / preSub) * 100
              : 0;
          if (effPctPre > 20) {
            highDiscAuthorizer = await requireManagerOverrideAsync(
              req,
              body.override_pin,
              'Giảm giá trên 20%',
              'action:pos_discount_high',
              { overrideQrToken: body.override_qr_token || body.qr_token }
            );
          }
        }

        const { hydratedOrder, allTables } = db.tx(() => {
          const order = db.getOrderRaw(orderId);
          if (!order) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
          if (order.status !== 'open') {
            throw new ApiError(409, 'ORDER_NOT_OPEN', 'Đơn hàng đã đóng, không thể chỉnh sửa giá');
          }

          const patch = { updated_at: nowIso };
          if (body.discount_type !== undefined) {
            patch.discount_type = body.discount_type;
          }
          if (body.discount_value !== undefined) {
            patch.discount_value = effDiscountValPre;
          } else if (patch.discount_type === 'percent' && order.discount_value > 100) {
            patch.discount_value = 100;
          }
          if (body.vat_rate !== undefined) {
            const vr = toFiniteNumber(body.vat_rate);
            if (!Number.isFinite(vr) || vr < 0 || vr > 100) {
              throw new ApiError(400, 'INVALID_VAT_RATE', 'Thuế VAT phải từ 0% đến 100%');
            }
            patch.vat_rate = vr;
          }
          if (body.service_rate !== undefined) {
            const sr = toFiniteNumber(body.service_rate);
            if (!Number.isFinite(sr) || sr < 0 || sr > 100) {
              throw new ApiError(400, 'INVALID_SERVICE_RATE', 'Phí phục vụ phải từ 0% đến 100%');
            }
            patch.service_rate = sr;
          }
          if (body.guest_count !== undefined) {
            const rawGc = toFiniteNumber(body.guest_count);
            const gc = Number.isFinite(rawGc) ? Math.round(rawGc) : NaN;
            if (!Number.isSafeInteger(gc) || gc < 0 || gc > 60) {
              throw new ApiError(400, 'INVALID_GUEST_COUNT', 'Số lượng khách phải từ 0 đến 60');
            }
            patch.guest_count = gc;
            if (order.table_id != null) {
              db.updateTable(order.table_id, { guest_count: gc }, nowIso);
            }
          }
          if (body.note !== undefined) {
            patch.note = String(body.note ?? '').trim();
          }

          db.updateOrder(order.id, patch);
          const hydrated = db.getHydratedOrder(order.id);
          assertOrderTotalsWithinBounds(hydrated.totals);
          const effPct =
            hydrated.totals.discount_type === 'percent'
              ? hydrated.totals.discount_value
              : hydrated.totals.subtotal > 0
              ? (hydrated.totals.discount_amount / hydrated.totals.subtotal) * 100
              : 0;
          if (effPct > 20 && (body.discount_type !== undefined || body.discount_value !== undefined)) {
            if (!highDiscAuthorizer) {
              throw new ApiError(
                403,
                'MANAGER_OVERRIDE_REQUIRED',
                'Giảm giá trên 20% cần mã PIN xác nhận của Chủ quán hoặc Quản lý'
              );
            }
            auditForReq(req, {
              _authorizer: highDiscAuthorizer,
              action: 'order.high_discount',
              entity_type: 'order',
              entity_id: String(order.id),
              detail: `Áp dụng giảm giá ${Math.round(effPct)}% (${hydrated.totals.discount_amount.toLocaleString('vi-VN')}đ) cho ${order.order_code}`,
            }, nowIso);
          }
          return {
            hydratedOrder: hydrated,
            allTables: db.getTablesWithSummary(),
          };
        });

        broadcastEvents([
          { type: 'order:updated', payload: { order: hydratedOrder } },
          {
            type: 'tables:updated',
            payload: { tables: allTables },
            publicPayload: { tables: allTables.map(toPublicTable) },
          },
        ]);

        sendJson(res, 200, { ok: true, order: hydratedOrder });
        return true;
      }

      // #23 POST /api/orders/:id/move-table
      m = /^\/api\/orders\/([^/]+)\/move-table$/.exec(pathname);
      if (method === 'POST' && m) {
        const orderId = parseEntityId(m[1], 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
        const body = await readJsonBody(req);
        const targetCodeRaw = String(body.target_table_code ?? '').trim();
        if (!targetCodeRaw) {
          throw new ApiError(400, 'MISSING_TARGET_TABLE', 'Vui lòng chọn bàn đích để chuyển');
        }
        const nowIso = new Date().toISOString();

        const { hydratedOrder, sourceTable, targetTable, allTables, updatedReservation } = db.tx(() => {
          const order = db.getOrderRaw(orderId);
          if (!order) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
          if (order.status !== 'open') {
            throw new ApiError(409, 'ORDER_NOT_OPEN', 'Chỉ có thể chuyển bàn cho đơn đang mở');
          }
          const target = db.findTableByCode(targetCodeRaw);
          if (!target) {
            throw new ApiError(404, 'TABLE_NOT_FOUND', 'Không tìm thấy bàn đích');
          }
          if (order.table_id != null && order.table_id === target.id) {
            throw new ApiError(400, 'SAME_TABLE', 'Đơn hàng hiện đã ở bàn này');
          }
          if (
            target.active_order_id != null ||
            db.getOpenOrderByTableId(target.id) != null ||
            target.status === 'occupied' ||
            target.status === 'payment_requested' ||
            (target.active_reservation_id != null &&
              target.active_reservation_id !== order.reservation_id) ||
            (target.status === 'reserved' &&
              (order.reservation_id == null ||
                target.active_reservation_id !== order.reservation_id))
          ) {
            throw new ApiError(
              409,
              'TARGET_TABLE_OCCUPIED',
              `Bàn ${target.code} đang có đơn mở hoặc đã được đặt trước cho khách khác`
            );
          }

          const sourceTableId = order.table_id;
          let hasBillAlert = false;

          if (sourceTableId != null) {
            const pendingAlerts = db.listAlerts({ status: 'pending', table_id: sourceTableId });
            for (let i = 0; i < pendingAlerts.length; i++) {
              const al = pendingAlerts[i];
              if (al.type === 'request_bill') hasBillAlert = true;
              db.updateAlert(al.id, {
                table_id: target.id,
                table_code: target.code,
                table_name: target.name,
                zone: target.zone,
                order_id: order.id,
              });
            }
            const srcTbl = db.getTableById(sourceTableId);
            db.updateTable(
              sourceTableId,
              {
                status: 'empty',
                guest_count: 0,
                active_order_id: null,
                ...(srcTbl && srcTbl.active_reservation_id === order.reservation_id
                  ? { active_reservation_id: null }
                  : {}),
              },
              nowIso
            );
          }

          let nextResvId = order.reservation_id;
          let movedResv = null;
          if (
            target.active_reservation_id != null &&
            target.active_reservation_id === order.reservation_id
          ) {
            movedResv = db.updateReservation(target.active_reservation_id, {
              status: 'checked_in',
              table_id: target.id,
              zone: target.zone,
              checked_in_at: nowIso,
            });
            nextResvId = target.active_reservation_id;
          } else if (nextResvId != null) {
            const linkedResv = db.getReservationById(nextResvId);
            if (linkedResv && linkedResv.status === 'checked_in') {
              movedResv = db.updateReservation(linkedResv.id, {
                table_id: target.id,
                zone: target.zone,
              });
            }
          }

          db.updateOrder(order.id, {
            order_type: 'dine_in',
            table_id: target.id,
            table_code: target.code,
            table_name: target.name,
            zone: target.zone,
            reservation_id: nextResvId,
            updated_at: nowIso,
          });

          db.updateTable(
            target.id,
            {
              status: hasBillAlert ? 'payment_requested' : 'occupied',
              guest_count: Math.max(1, order.guest_count || 2),
              active_order_id: order.id,
              active_reservation_id: null,
            },
            nowIso
          );

          return {
            hydratedOrder: db.getHydratedOrder(order.id),
            sourceTable: sourceTableId != null ? db.getTableSummaryById(sourceTableId) : null,
            targetTable: db.getTableSummaryById(target.id),
            allTables: db.getTablesWithSummary(),
            updatedReservation: movedResv,
          };
        });

        const moveEvents = [
          { type: 'order:updated', payload: { order: hydratedOrder } },
          { type: 'tables:updated', payload: { tables: allTables } },
        ];
        if (updatedReservation) {
          moveEvents.push({
            type: 'reservation:updated',
            payload: { reservation: updatedReservation },
          });
        }
        broadcastEvents(moveEvents);

        sendJson(res, 200, {
          ok: true,
          order: hydratedOrder,
          sourceTable,
          targetTable,
        });
        return true;
      }

      // #24 POST /api/orders/:id/merge-table
      m = /^\/api\/orders\/([^/]+)\/merge-table$/.exec(pathname);
      if (method === 'POST' && m) {
        const orderId = parseEntityId(m[1], 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng nguồn');
        const body = await readJsonBody(req);
        const targetCodeRaw = String(body.target_table_code ?? '').trim();
        if (!targetCodeRaw) {
          throw new ApiError(400, 'MISSING_TARGET_TABLE', 'Vui lòng chọn bàn đích để gộp');
        }
        const nowIso = new Date().toISOString();

        const {
          hydratedTargetOrder,
          closedSourceOrderId,
          sourceTable,
          targetTable,
          allTables,
          resolvedAlertIds,
          sourceTableCode,
          updatedReservation,
        } = db.tx(() => {
          const sourceOrder = db.getOrderRaw(orderId);
          if (!sourceOrder) {
            throw new ApiError(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng nguồn');
          }
          if (sourceOrder.status !== 'open') {
            throw new ApiError(409, 'ORDER_NOT_OPEN', 'Chỉ có thể gộp đơn hàng đang mở');
          }
          const target = db.findTableByCode(targetCodeRaw);
          if (!target) {
            throw new ApiError(404, 'TABLE_NOT_FOUND', 'Không tìm thấy bàn đích');
          }
          if (sourceOrder.table_id != null && sourceOrder.table_id === target.id) {
            throw new ApiError(400, 'SAME_TABLE', 'Không thể gộp bàn vào chính nó');
          }
          const targetOrder = db.getOpenOrderByTableId(target.id);
          if (!targetOrder || targetOrder.id === sourceOrder.id) {
            throw new ApiError(
              409,
              'TARGET_TABLE_EMPTY',
              `Bàn ${target.code} hiện đang trống — vui lòng dùng chức năng Chuyển bàn`
            );
          }

          const sourceItems = db.listOrderItems(sourceOrder.id);
          const roundShift = Math.max(0, targetOrder.current_round);
          for (let i = 0; i < sourceItems.length; i++) {
            const it = sourceItems[i];
            db.updateOrderItem(it.id, {
              order_id: targetOrder.id,
              round_no: it.round_no + roundShift,
            });
          }

          const nextCurrentRound =
            roundShift + Math.max(sourceItems.length > 0 ? 1 : 0, sourceOrder.current_round);
          const mergedGuests = Math.min(
            60,
            (targetOrder.guest_count || 0) + (sourceOrder.guest_count || 0)
          );
          const mergedNote = [targetOrder.note, sourceOrder.note].filter(Boolean).join(' | ');

          let nextTargetResvId = targetOrder.reservation_id;
          let mergedResvUpdate = null;
          if (sourceOrder.reservation_id != null) {
            const srcResv = db.getReservationById(sourceOrder.reservation_id);
            if (targetOrder.reservation_id == null) {
              nextTargetResvId = sourceOrder.reservation_id;
              if (srcResv && srcResv.status === 'checked_in') {
                mergedResvUpdate = db.updateReservation(srcResv.id, {
                  table_id: target.id,
                  zone: target.zone,
                });
              }
            } else if (targetOrder.reservation_id !== sourceOrder.reservation_id) {
              if (srcResv && srcResv.status === 'checked_in') {
                mergedResvUpdate = db.updateReservation(srcResv.id, { status: 'completed' });
              }
            }
          }

          db.updateOrder(targetOrder.id, {
            current_round: nextCurrentRound,
            guest_count: mergedGuests,
            reservation_id: nextTargetResvId,
            note: mergedNote,
            updated_at: nowIso,
          });

          const sourceTableId = sourceOrder.table_id;
          const srcCode = sourceOrder.table_code;
          db.updateOrder(sourceOrder.id, {
            status: 'cancelled',
            table_id: null,
            reservation_id: null,
            closed_at: nowIso,
            updated_at: nowIso,
            note: [sourceOrder.note, `Đã gộp sang ${target.name}`].filter(Boolean).join(' | '),
          });

          let resIds = [];
          if (sourceTableId != null) {
            resIds = db.resolveAlertsForTable(sourceTableId, nowIso);
            const srcTbl = db.getTableById(sourceTableId);
            db.updateTable(
              sourceTableId,
              {
                status: 'empty',
                guest_count: 0,
                active_order_id: null,
                ...(srcTbl && srcTbl.active_reservation_id === sourceOrder.reservation_id
                  ? { active_reservation_id: null }
                  : {}),
              },
              nowIso
            );
          }

          db.updateTable(
            target.id,
            {
              guest_count: mergedGuests,
            },
            nowIso
          );

          const hydratedTarget = db.getHydratedOrder(targetOrder.id);
          assertOrderTotalsWithinBounds(hydratedTarget.totals);

          return {
            hydratedTargetOrder: hydratedTarget,
            closedSourceOrderId: sourceOrder.id,
            sourceTable: sourceTableId != null ? db.getTableSummaryById(sourceTableId) : null,
            targetTable: db.getTableSummaryById(target.id),
            allTables: db.getTablesWithSummary(),
            resolvedAlertIds: resIds,
            sourceTableCode: srcCode,
            updatedReservation: mergedResvUpdate,
          };
        });

        const events = [
          {
            type: 'order:updated',
            payload: { order: hydratedTargetOrder, mergedFromOrderId: closedSourceOrderId },
          },
          { type: 'tables:updated', payload: { tables: allTables } },
        ];
        if (updatedReservation) {
          events.push({
            type: 'reservation:updated',
            payload: { reservation: updatedReservation },
          });
        }
        if (resolvedAlertIds.length > 0) {
          events.push({
            type: 'alert:resolved',
            payload: { alertIds: resolvedAlertIds, tableCode: sourceTableCode },
          });
        }
        broadcastEvents(events);

        sendJson(res, 200, {
          ok: true,
          targetOrder: hydratedTargetOrder,
          closedSourceOrderId,
          sourceTable,
          targetTable,
        });
        return true;
      }

      // #25 POST /api/orders/:id/split-checkout
      m = /^\/api\/orders\/([^/]+)\/split-checkout$/.exec(pathname);
      if (method === 'POST' && m) {
        const orderId = parseEntityId(m[1], 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
        const body = await readJsonBody(req);
        const idem = checkIdempotencyReplay(req, res, 'POST', pathname, body);
        if (idem.replayed) return true;

        const paymentMethod = String(body.payment_method || '').toLowerCase();
        if (!['cash', 'transfer', 'card'].includes(paymentMethod)) {
          throw new ApiError(
            400,
            'INVALID_PAYMENT_METHOD',
            'Phương thức thanh toán không hợp lệ (cash, transfer, card)'
          );
        }

        if (Array.isArray(body.items) && body.items.length > MAX_ITEMS_PER_REQUEST) {
          throw new ApiError(
            400,
            'TOO_MANY_ITEMS',
            'Số dòng món trong một yêu cầu không được vượt quá 500 mục'
          );
        }
        const rawSplitItems = Array.isArray(body.items) ? body.items : [];
        if (rawSplitItems.length === 0) {
          throw new ApiError(400, 'EMPTY_SPLIT', 'Vui lòng chọn ít nhất 1 món để tách hoá đơn');
        }

        const requestedById = new Map();
        for (let i = 0; i < rawSplitItems.length; i++) {
          const entry = rawSplitItems[i];
          if (!entry || typeof entry !== 'object') {
            throw new ApiError(400, 'INVALID_SPLIT_ITEM', 'Dữ liệu món tách không hợp lệ');
          }
          const lineId = toFiniteNumber(entry.order_item_id ?? entry.id);
          if (!Number.isSafeInteger(lineId) || lineId < 1) {
            throw new ApiError(400, 'INVALID_SPLIT_ITEM', 'Mã dòng món tách không hợp lệ');
          }
          const rawQty = toFiniteNumber(entry.qty);
          const qty = Number.isFinite(rawQty) ? Math.round(rawQty) : NaN;
          if (!Number.isSafeInteger(qty) || qty < 1 || qty > 999) {
            throw new ApiError(400, 'INVALID_SPLIT_QTY', 'Số lượng món tách phải là số nguyên từ 1 đến 999');
          }
          requestedById.set(lineId, (requestedById.get(lineId) || 0) + qty);
        }

        const clock = getBusinessClock(new Date());

        // RTB-001: Enforce >20% high-discount manager override BEFORE db.tx() so failed override audit logs persist
        let highDiscAuthorizer = null;
        if (body.discount_type !== undefined || body.discount_value !== undefined) {
          const preDiscountType = body.discount_type !== undefined ? body.discount_type : 'amount';
          if (!['amount', 'percent'].includes(preDiscountType)) {
            throw new ApiError(400, 'INVALID_DISCOUNT_TYPE', 'Loại giảm giá không hợp lệ');
          }
          const preDiscountVal = body.discount_value !== undefined ? toFiniteNumber(body.discount_value) : 0;
          if (!Number.isFinite(preDiscountVal) || preDiscountVal < 0) {
            throw new ApiError(400, 'INVALID_DISCOUNT_VALUE', 'Giá trị giảm giá không hợp lệ');
          }
          const preClampedVal =
            preDiscountType === 'percent'
              ? Math.round(clampNum(preDiscountVal, 0, 100))
              : Math.min(MAX_VND, Math.max(0, Math.round(preDiscountVal)));
          const preParent = db.getOrderRaw(orderId);
          if (preParent && preParent.status === 'open') {
            const preLineMap = new Map(db.listOrderItems(preParent.id).map((l) => [l.id, l]));
            let preSub = 0;
            for (const [lineId, splitQty] of requestedById.entries()) {
              const line = preLineMap.get(lineId);
              if (line && line.status !== 'cancelled' && splitQty <= line.qty) {
                preSub += (Number(line.unit_price) || 0) * splitQty;
              }
            }
            const effPctPre =
              preDiscountType === 'percent'
                ? preClampedVal
                : preSub > 0
                ? (Math.min(preSub, preClampedVal) / preSub) * 100
                : 0;
            if (effPctPre > 20) {
              highDiscAuthorizer = await requireManagerOverrideAsync(
                req,
                body.override_pin,
                'Giảm giá trên 20%',
                'action:pos_discount_high',
                { overrideQrToken: body.override_qr_token || body.qr_token }
              );
            }
          }
        }

        const {
          hydratedInvoice,
          remainingOrder,
          tableSummary,
          allTables,
          resolvedAlertIds,
          parentOrderSnapshot,
          completedReservation,
          drawerHint,
        } = db.tx(() => {
          const parentOrder = db.getOrderRaw(orderId);
          if (!parentOrder) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
          if (parentOrder.status !== 'open') {
            throw new ApiError(409, 'ORDER_NOT_OPEN', 'Đơn hàng đã đóng, không thể tách hoá đơn');
          }

          const parentLines = db.listOrderItems(parentOrder.id);
          const preSplitSub = parentLines
            .filter((it) => it.status !== 'cancelled')
            .reduce((acc, it) => acc + (Number(it.unit_price) || 0) * (Number(it.qty) || 0), 0);
          const lineById = new Map(parentLines.map((l) => [l.id, l]));
          const splitPlan = [];
          const virtualSplitItems = [];

          for (const [lineId, splitQty] of requestedById.entries()) {
            const line = lineById.get(lineId);
            if (!line || line.status === 'cancelled') {
              throw new ApiError(
                400,
                'INVALID_SPLIT_ITEM',
                'Món chọn tách không thuộc đơn hàng hoặc đã bị huỷ'
              );
            }
            if (splitQty > line.qty) {
              throw new ApiError(
                400,
                'SPLIT_QTY_EXCEEDS',
                `Số lượng tách (${splitQty}) vượt quá số lượng trên đơn (${line.qty}) của món ${line.dish_name}`
              );
            }
            splitPlan.push({ line, splitQty });
            virtualSplitItems.push({
              ...line,
              qty: splitQty,
              status: 'served',
            });
          }

          const discountType =
            body.discount_type !== undefined ? body.discount_type : 'amount';
          if (!['amount', 'percent'].includes(discountType)) {
            throw new ApiError(400, 'INVALID_DISCOUNT_TYPE', 'Loại giảm giá không hợp lệ');
          }
          const discountVal =
            body.discount_value !== undefined ? toFiniteNumber(body.discount_value) : 0;
          if (!Number.isFinite(discountVal) || discountVal < 0) {
            throw new ApiError(400, 'INVALID_DISCOUNT_VALUE', 'Giá trị giảm giá không hợp lệ');
          }
          const clampedDiscountVal =
            discountType === 'percent'
              ? Math.round(clampNum(discountVal, 0, 100))
              : Math.min(MAX_VND, Math.max(0, Math.round(discountVal)));
          const vatRate =
            body.vat_rate !== undefined ? toFiniteNumber(body.vat_rate) : parentOrder.vat_rate;
          const serviceRate =
            body.service_rate !== undefined
              ? toFiniteNumber(body.service_rate)
              : parentOrder.service_rate;
          if (
            !Number.isFinite(vatRate) ||
            vatRate < 0 ||
            vatRate > 100 ||
            !Number.isFinite(serviceRate) ||
            serviceRate < 0 ||
            serviceRate > 100
          ) {
            throw new ApiError(400, 'INVALID_RATE', 'Thuế VAT / phí phục vụ không hợp lệ');
          }

          const totals = calcOrderTotals({
            items: virtualSplitItems,
            discount_type: discountType,
            discount_value: clampedDiscountVal,
            vat_rate: vatRate,
            service_rate: serviceRate,
          });
          assertOrderTotalsWithinBounds(totals, { checkLineCount: false });
          const splitEffPct =
            totals.discount_type === 'percent'
              ? totals.discount_value
              : totals.subtotal > 0
              ? (totals.discount_amount / totals.subtotal) * 100
              : 0;
          if (splitEffPct > 20 && (body.discount_type !== undefined || body.discount_value !== undefined)) {
            if (!highDiscAuthorizer) {
              throw new ApiError(
                403,
                'MANAGER_OVERRIDE_REQUIRED',
                'Giảm giá trên 20% cần mã PIN hoặc thẻ QR xác nhận của Chủ quán hoặc Quản lý'
              );
            }
            auditForReq(req, {
              _authorizer: highDiscAuthorizer,
              action: 'order.high_discount',
              entity_type: 'order',
              entity_id: String(parentOrder.id),
              detail: `Áp dụng giảm giá tách đơn ${Math.round(splitEffPct)}% (${totals.discount_amount.toLocaleString('vi-VN')}đ) cho ${parentOrder.order_code}`,
            }, clock.iso);
          }

          const rawCashInput =
            body.cash_tendered !== undefined
              ? body.cash_tendered
              : body.amount_received !== undefined
              ? body.amount_received
              : body.cash_received;
          let cashTendered = totals.grand_total;
          let changeDue = 0;
          if (paymentMethod === 'cash') {
            if (rawCashInput !== undefined && rawCashInput !== null && rawCashInput !== '') {
              const rawCash = toFiniteNumber(rawCashInput);
              const maxAllowedCash = Math.min(
                MAX_CASH_VND,
                Math.max(MAX_VND, totals.grand_total * 2)
              );
              if (!Number.isFinite(rawCash) || rawCash < 0 || rawCash > maxAllowedCash) {
                throw new ApiError(
                  400,
                  'INVALID_CASH_AMOUNT',
                  'Số tiền khách đưa không hợp lệ hoặc vượt quá giới hạn cho phép'
                );
              }
              cashTendered = Math.round(rawCash);
              if (!Number.isSafeInteger(cashTendered) || cashTendered > maxAllowedCash) {
                throw new ApiError(
                  400,
                  'INVALID_CASH_AMOUNT',
                  'Số tiền khách đưa không hợp lệ hoặc vượt quá giới hạn cho phép'
                );
              }
              if (cashTendered < totals.grand_total) {
                throw new ApiError(
                  400,
                  'INSUFFICIENT_CASH',
                  'Tiền khách đưa nhỏ hơn tổng tiền cần thanh toán',
                  { grand_total: totals.grand_total, cash_tendered: rawCashInput }
                );
              }
            }
            changeDue = cashTendered - totals.grand_total;
          }

          const childOrder = db.insertOrder({
            order_code: db.nextOrderCode(clock.compactDate),
            order_type: parentOrder.order_type,
            table_id: parentOrder.table_id,
            table_code: parentOrder.table_code,
            table_name: parentOrder.table_name,
            zone: parentOrder.zone,
            guest_count: Math.max(1, parentOrder.guest_count || 1),
            parent_order_id: parentOrder.id,
            status: 'paid',
            current_round: 1,
            discount_type: totals.discount_type,
            discount_value: totals.discount_value,
            vat_rate: totals.vat_rate,
            service_rate: totals.service_rate,
            note: String(body.note || 'Tách hoá đơn').trim(),
            opened_at: parentOrder.opened_at,
            updated_at: clock.iso,
            closed_at: clock.iso,
          });

          const invoiceLines = [];
          for (let i = 0; i < splitPlan.length; i++) {
            const { line, splitQty } = splitPlan[i];
            if (splitQty < line.qty) {
              db.updateOrderItem(line.id, { qty: line.qty - splitQty });
              db.insertOrderItem({
                order_id: childOrder.id,
                round_no: line.round_no,
                item_id: line.item_id,
                dish_name: line.dish_name,
                portion: line.portion,
                image_key: line.image_key,
                image_url: line.image_url ?? null,
                allergens: line.allergens || [],
                is_cutout: line.is_cutout,
                tab: line.tab,
                cat: line.cat,
                unit_price: line.unit_price,
                qty: splitQty,
                note: line.note,
                round_note: line.round_note,
                source: line.source,
                status: 'served',
                ordered_at: line.ordered_at,
                cooking_at: line.cooking_at || clock.iso,
                ready_at: line.ready_at || clock.iso,
                served_at: line.served_at || clock.iso,
              });
            } else {
              db.updateOrderItem(line.id, {
                order_id: childOrder.id,
                status: 'served',
                cooking_at: line.cooking_at || clock.iso,
                ready_at: line.ready_at || clock.iso,
                served_at: line.served_at || clock.iso,
              });
            }

            invoiceLines.push({
              item_id: line.item_id,
              dish_name: line.dish_name,
              tab: line.tab,
              cat: line.cat,
              portion: line.portion,
              unit_price: line.unit_price,
              qty: splitQty,
              line_total: line.unit_price * splitQty,
              note: line.note,
            });
          }

          const cashierName = req.auth && req.auth.staff ? req.auth.staff.name : 'Thu ngân';
          const invoice = db.insertInvoiceWithItems(
            {
              invoice_code: db.nextInvoiceCode(clock.compactDate),
              order_id: childOrder.id,
              order_type: parentOrder.order_type,
              is_split: 1,
              table_code: parentOrder.table_code || 'MV',
              table_name: parentOrder.table_name || 'Mang về',
              zone: parentOrder.zone || 'Mang về',
              guest_count: Math.max(1, parentOrder.guest_count || 1),
              item_count: totals.item_count,
              subtotal: totals.subtotal,
              discount_type: totals.discount_type,
              discount_value: totals.discount_value,
              discount_amount: totals.discount_amount,
              vat_rate: totals.vat_rate,
              vat_amount: totals.vat_amount,
              service_rate: totals.service_rate,
              service_amount: totals.service_amount,
              grand_total: totals.grand_total,
              payment_method: paymentMethod,
              cash_tendered: cashTendered,
              change_due: changeDue,
              cashier_name: cashierName,
              note: String(body.note || '').trim(),
              opened_at: parentOrder.opened_at,
              paid_at: clock.iso,
              business_date: clock.business_date,
              business_month: clock.business_month,
              business_year: clock.business_year,
              business_hour: clock.business_hour,
            },
            invoiceLines
          );

          const remainingItems = db
            .listOrderItems(parentOrder.id)
            .filter((it) => it.status !== 'cancelled');
          let remOrder = null;
          let resIds = [];
          let finishedResv = null;

          if (remainingItems.length > 0) {
            const parentPatch = { updated_at: clock.iso };
            // S2CB-001: Proportionally prorate fixed-amount discount onto the remaining items so
            // splitting cannot inflate a <=20% fixed-amount discount to >20% (up to 100%) on remainder
            if (parentOrder.discount_type === 'amount' && Number(parentOrder.discount_value) > 0) {
              const remainingSub = remainingItems.reduce(
                (acc, it) => acc + (Number(it.unit_price) || 0) * (Number(it.qty) || 0),
                0
              );
              const origAmt = Number(parentOrder.discount_value) || 0;
              const origEffPct = preSplitSub > 0 ? (Math.min(preSplitSub, origAmt) / preSplitSub) * 100 : 0;
              let proratedDiscountVal =
                preSplitSub > 0
                  ? Math.min(Math.round(origAmt * (remainingSub / preSplitSub)), remainingSub)
                  : 0;
              if (origEffPct <= 20 && remainingSub > 0 && (proratedDiscountVal / remainingSub) * 100 > 20) {
                proratedDiscountVal = Math.floor(remainingSub * 0.2);
              }
              parentPatch.discount_value = Math.max(0, proratedDiscountVal);
            }
            db.updateOrder(parentOrder.id, parentPatch);
            remOrder = db.getHydratedOrder(parentOrder.id);
            assertOrderTotalsWithinBounds(remOrder.totals);
          } else {
            db.updateOrder(parentOrder.id, {
              status: 'paid',
              closed_at: clock.iso,
              updated_at: clock.iso,
            });
            if (parentOrder.reservation_id != null) {
              const r = db.getReservationById(parentOrder.reservation_id);
              if (r && r.status === 'checked_in') {
                finishedResv = db.updateReservation(r.id, { status: 'completed' });
              }
            }
            if (typeof db.purgeGroupSessionsForOrder === 'function') {
              db.purgeGroupSessionsForOrder(parentOrder.id, parentOrder.table_code);
            }
            if (parentOrder.table_id != null) {
              resIds = db.resolveAlertsForTable(parentOrder.table_id, clock.iso);
              db.updateTable(
                parentOrder.table_id,
                {
                  status: 'empty',
                  guest_count: 0,
                  active_order_id: null,
                },
                clock.iso
              );
            }
          }

          const tblSummary =
            parentOrder.table_id != null ? db.getTableSummaryById(parentOrder.table_id) : null;

          let drawerHint = { kick_recommended: false, escpos_hex: '' };
          if (invoice.payment_method === 'cash' && typeof db.insertDrawerEvent === 'function') {
            const w6s = formatStoreSettings(db.getSettings());
            const pulse = drawerMod ? drawerMod.buildEscPosKickPulse({ pin: w6s.drawer_pin }) : { hex: '1B 70 00 19 FA' };
            const curSh = db.listShifts().current;
            const me = req.auth && req.auth.staff;
            db.insertDrawerEvent({
              shift_id: curSh ? curSh.id : null,
              kind: 'cash_sale',
              reason: `Thu tiền mặt tách đơn ${invoice.invoice_code}`,
              staff_id: me ? me.id : null,
              staff_code: me ? me.staff_code : '',
              staff_name: me ? me.name : invoice.cashier_name,
              hardware_mode: w6s.drawer_mode,
              escpos_hex: pulse.hex,
              dispatched: 0,
            }, clock.iso);
            drawerHint = { kick_recommended: true, escpos_hex: pulse.hex };
          }

          auditForReq(req, {
            action: 'order.split_checkout',
            entity_type: 'invoice',
            entity_id: String(invoice.id),
            detail: `Tách thanh toán HĐ ${invoice.invoice_code} (Đơn ${parentOrder.order_code}, Bàn ${invoice.table_code}, ${splitPlan.length} dòng món, PT: ${paymentMethod}, giảm ${totals.discount_amount.toLocaleString('vi-VN')}đ, tổng ${totals.grand_total.toLocaleString('vi-VN')}đ)`,
          }, clock.iso);

          return {
            hydratedInvoice: invoice,
            remainingOrder: remOrder,
            tableSummary: tblSummary,
            allTables: db.getTablesWithSummary(),
            resolvedAlertIds: resIds,
            parentOrderSnapshot: db.getHydratedOrder(parentOrder.id),
            completedReservation: finishedResv,
            drawerHint,
          };
        });

        const events = [
          {
            type: 'invoice:paid',
            payload: {
              invoice: hydratedInvoice,
              isSplit: true,
              orderId,
              remainingOrder,
              table: tableSummary,
            },
          },
          {
            type: 'order:updated',
            payload: { order: remainingOrder || parentOrderSnapshot },
          },
          {
            type: 'tables:updated',
            payload: { table: tableSummary, tables: allTables },
          },
        ];
        if (completedReservation) {
          events.push({
            type: 'reservation:updated',
            payload: { reservation: completedReservation },
          });
        }
        if (resolvedAlertIds.length > 0) {
          events.push({
            type: 'alert:resolved',
            payload: {
              alertIds: resolvedAlertIds,
              tableCode: tableSummary ? tableSummary.code : null,
            },
          });
        }
        broadcastEvents(events);
        const closedTableCode = !remainingOrder
          ? ((parentOrderSnapshot && parentOrderSnapshot.table_code) || (tableSummary && tableSummary.code) || null)
          : null;
        if (closedTableCode && typeof wsHub.disconnectGuestSessionsByTable === 'function') {
          wsHub.disconnectGuestSessionsByTable(closedTableCode, 'TABLE_CHECKED_OUT');
        }

        sendJsonIdem(
          res,
          201,
          {
            ok: true,
            invoice: hydratedInvoice,
            remainingOrder,
            table: tableSummary,
            drawer: drawerHint,
          },
          idem,
          'POST',
          pathname
        );
        return true;
      }

      // #26 POST /api/orders/:id/checkout
      m = /^\/api\/orders\/([^/]+)\/checkout$/.exec(pathname);
      if (method === 'POST' && m) {
        const orderId = parseEntityId(m[1], 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
        const body = await readJsonBody(req);
        const idem = checkIdempotencyReplay(req, res, 'POST', pathname, body);
        if (idem.replayed) return true;

        const paymentMethod = String(body.payment_method || '').toLowerCase();
        if (!['cash', 'transfer', 'card'].includes(paymentMethod)) {
          throw new ApiError(
            400,
            'INVALID_PAYMENT_METHOD',
            'Phương thức thanh toán không hợp lệ (chỉ hỗ trợ cash, transfer, card)'
          );
        }

        const clock = getBusinessClock(new Date());

        // S2CB-001 helper: verify whether this order already has a prior non-split manager approval covering targetEffPct
        const hasPriorOrderHighDiscountApproval = (targetOrderId, targetEffPct) => {
          if (typeof db.listAuditLogs !== 'function') return false;
          const logs = db.listAuditLogs({ action: 'order.high_discount', limit: 500 });
          const idStr = String(targetOrderId);
          for (let i = 0; i < logs.length; i++) {
            const l = logs[i];
            if (l.entity_type !== 'order' || String(l.entity_id) !== idStr) continue;
            const detail = String(l.detail || '');
            // Ignore split-checkout high-discount approvals (those approved only the split child invoice)
            if (/giảm giá tách đơn/i.test(detail)) continue;
            const pctMatch = /giảm giá(?:\s+khi thanh toán)?\s+(\d+(?:\.\d+)?)%/i.exec(detail);
            if (!pctMatch) continue;
            const approvedPct = Number(pctMatch[1]);
            if (Number.isFinite(approvedPct) && targetEffPct <= approvedPct + 0.5) {
              return true;
            }
          }
          return false;
        };

        // RTB-001, RTB-002 & S2CB-001: Enforce manager override for cancel_unserved and >20% high discount BEFORE db.tx()
        let voidUnservedAuthorizer = null;
        let highDiscAuthorizer = null;
        let discountChangedOnCheckout = false;
        const preOrder = db.getOrderRaw(orderId);
        if (preOrder && preOrder.status === 'open') {
          const preActiveItems = db.listOrderItems(preOrder.id).filter((it) => it.status !== 'cancelled');
          const preUnserved = preActiveItems.filter((it) => it.status !== 'served');
          if (body.unserved_action === 'cancel_unserved' && preUnserved.length > 0) {
            voidUnservedAuthorizer = await requireManagerOverrideAsync(
              req,
              body.override_pin,
              'Huỷ món chưa làm khi thanh toán',
              'action:pos_void_cancel',
              { overrideQrToken: body.override_qr_token || body.qr_token }
            );
          }
          // Always evaluate effective discount % (even when body.discount_* is omitted or unchanged)
          // so subtotal shrinks via split-checkout, item voids, or cancel_unserved cannot silently exceed 20%
          const hasDiscountInput =
            body.discount_type !== undefined || body.discount_value !== undefined;
          const preDiscountType =
            body.discount_type !== undefined ? body.discount_type : preOrder.discount_type;
          if (!['amount', 'percent'].includes(preDiscountType)) {
            throw new ApiError(400, 'INVALID_DISCOUNT_TYPE', 'Loại giảm giá không hợp lệ');
          }
          const preDiscountVal =
            body.discount_value !== undefined
              ? toFiniteNumber(body.discount_value)
              : Number(preOrder.discount_value) || 0;
          if (!Number.isFinite(preDiscountVal) || preDiscountVal < 0) {
            throw new ApiError(400, 'INVALID_DISCOUNT_VALUE', 'Giá trị giảm giá không hợp lệ');
          }
          const preClampedVal =
            preDiscountType === 'percent'
              ? Math.round(clampNum(preDiscountVal, 0, 100))
              : Math.min(MAX_VND, Math.max(0, Math.round(preDiscountVal)));
          const preBillableItems =
            body.unserved_action === 'cancel_unserved'
              ? preActiveItems.filter((it) => it.status === 'served')
              : preActiveItems;
          const preAllSub = preActiveItems.reduce(
            (acc, it) => acc + (Number(it.unit_price) || 0) * (Number(it.qty) || 0),
            0
          );
          const preBillSub = preBillableItems.reduce(
            (acc, it) => acc + (Number(it.unit_price) || 0) * (Number(it.qty) || 0),
            0
          );
          const prevType = preOrder.discount_type;
          const prevVal = Number(preOrder.discount_value) || 0;
          const prevEffPct =
            prevType === 'percent'
              ? prevVal
              : preAllSub > 0
              ? (Math.min(preAllSub, prevVal) / preAllSub) * 100
              : 0;
          const effPctPre =
            preDiscountType === 'percent'
              ? preClampedVal
              : preBillSub > 0
              ? (Math.min(preBillSub, preClampedVal) / preBillSub) * 100
              : 0;
          discountChangedOnCheckout =
            hasDiscountInput &&
            (preDiscountType !== prevType ||
              preClampedVal > prevVal ||
              effPctPre > prevEffPct + 0.001);
          const hasPriorHighDiscApproval =
            effPctPre > 20 ? hasPriorOrderHighDiscountApproval(preOrder.id, effPctPre) : false;
          if (effPctPre > 20 && (discountChangedOnCheckout || !hasPriorHighDiscApproval)) {
            highDiscAuthorizer = await requireManagerOverrideAsync(
              req,
              body.override_pin,
              'Giảm giá trên 20%',
              'action:pos_discount_high',
              { overrideQrToken: body.override_qr_token || body.qr_token }
            );
          }
        }

        const {
          hydratedInvoice,
          closedOrder,
          tableSummary,
          allTables,
          resolvedAlertIds,
          autoTransitionedItems,
          autoToStatus,
          completedReservation,
          drawerHint,
        } = db.tx(() => {
          const order = db.getOrderRaw(orderId);
          if (!order) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
          if (order.status !== 'open') {
            throw new ApiError(409, 'ORDER_NOT_OPEN', 'Đơn hàng đã thanh toán hoặc đã huỷ');
          }

          // BE-016: Prevent double collection when verified VietQR partial/full payments already exist
          if (typeof db.listQrPayments === 'function' && body.reconcile_qr_payments !== true) {
            const verifiedQrPays = db.listQrPayments({ order_id: order.id, status: 'verified', limit: 100 });
            if (verifiedQrPays.length > 0) {
              const verifiedTotal = verifiedQrPays.reduce((s, p) => s + (Number(p.amount) || 0), 0);
              throw new ApiError(
                409,
                'QR_PAYMENT_EXISTS',
                `Đơn hàng đã thu ${verifiedTotal.toLocaleString('vi-VN')}đ qua VietQR tại bàn — vui lòng đối soát hoặc gửi reconcile_qr_payments: true để tránh thu trùng`,
                { verifiedTotal, verifiedCount: verifiedQrPays.length }
              );
            }
          }

          const allItems = db.listOrderItems(order.id);
          const activeItems = allItems.filter((it) => it.status !== 'cancelled');
          if (activeItems.length === 0) {
            throw new ApiError(
              400,
              'NO_BILLABLE_ITEMS',
              'Đơn hàng không có món hợp lệ để thanh toán'
            );
          }

          const unserved = activeItems.filter((it) => it.status !== 'served');
          const transitioned = [];
          let targetStatus = null;

          if (unserved.length > 0) {
            if (!body.unserved_action) {
              throw new ApiError(
                409,
                'UNSERVED_ITEMS',
                `Còn ${unserved.length} dòng món chưa xác nhận phục vụ. Vui lòng chọn đánh dấu đã phục vụ tất cả hoặc huỷ món chưa làm.`,
                {
                  unservedItems: unserved,
                  unservedLineCount: unserved.length,
                  unservedCount: unserved.reduce((acc, x) => acc + x.qty, 0),
                }
              );
            }
            if (!['serve_all', 'cancel_unserved'].includes(body.unserved_action)) {
              throw new ApiError(
                400,
                'INVALID_UNSERVED_ACTION',
                'Tùy chọn xử lý món chưa phục vụ chỉ hỗ trợ serve_all hoặc cancel_unserved'
              );
            }

            if (body.unserved_action === 'serve_all') {
              targetStatus = 'served';
              for (let i = 0; i < unserved.length; i++) {
                const it = unserved[i];
                transitioned.push(
                  db.updateOrderItem(it.id, {
                    status: 'served',
                    cooking_at: it.cooking_at || clock.iso,
                    ready_at: it.ready_at || clock.iso,
                    served_at: clock.iso,
                  })
                );
              }
            } else {
              if (!voidUnservedAuthorizer) {
                throw new ApiError(
                  403,
                  'MANAGER_OVERRIDE_REQUIRED',
                  'Huỷ món chưa làm khi thanh toán cần mã PIN hoặc thẻ QR xác nhận của Chủ quán hoặc Quản lý'
                );
              }
              targetStatus = 'cancelled';
              const cancelledSummary = [];
              for (let i = 0; i < unserved.length; i++) {
                const it = unserved[i];
                cancelledSummary.push(`"${it.dish_name}" ×${it.qty}`);
                transitioned.push(
                  db.updateOrderItem(it.id, {
                    status: 'cancelled',
                    cancelled_at: clock.iso,
                    cancel_reason: 'Huỷ món chưa làm khi thanh toán',
                  })
                );
              }
              auditForReq(req, {
                _authorizer: voidUnservedAuthorizer,
                action: 'order.void_item',
                entity_type: 'order',
                entity_id: String(order.id),
                detail: `Huỷ ${unserved.length} món chưa phục vụ khi thanh toán (${order.table_name || 'Mang về'}): ${cancelledSummary.join(', ')}`,
              }, clock.iso);
            }
          }

          const finalItems = db
            .listOrderItems(order.id)
            .filter((it) => it.status !== 'cancelled');
          if (finalItems.length === 0) {
            throw new ApiError(
              400,
              'NO_BILLABLE_ITEMS',
              'Không còn món nào hợp lệ để thanh toán sau khi huỷ các món chưa phục vụ'
            );
          }

          const discountType =
            body.discount_type !== undefined ? body.discount_type : order.discount_type;
          if (!['amount', 'percent'].includes(discountType)) {
            throw new ApiError(400, 'INVALID_DISCOUNT_TYPE', 'Loại giảm giá không hợp lệ');
          }
          const discountVal =
            body.discount_value !== undefined
              ? toFiniteNumber(body.discount_value)
              : Number(order.discount_value) || 0;
          if (!Number.isFinite(discountVal) || discountVal < 0) {
            throw new ApiError(400, 'INVALID_DISCOUNT_VALUE', 'Giá trị giảm giá không hợp lệ');
          }
          const clampedDiscountVal =
            discountType === 'percent'
              ? Math.round(clampNum(discountVal, 0, 100))
              : Math.min(MAX_VND, Math.max(0, Math.round(discountVal)));
          const vatRate =
            body.vat_rate !== undefined ? toFiniteNumber(body.vat_rate) : order.vat_rate;
          const serviceRate =
            body.service_rate !== undefined
              ? toFiniteNumber(body.service_rate)
              : order.service_rate;
          if (
            !Number.isFinite(vatRate) ||
            vatRate < 0 ||
            vatRate > 100 ||
            !Number.isFinite(serviceRate) ||
            serviceRate < 0 ||
            serviceRate > 100
          ) {
            throw new ApiError(400, 'INVALID_RATE', 'Thuế VAT / phí phục vụ không hợp lệ');
          }

          const totals = calcOrderTotals({
            items: finalItems,
            discount_type: discountType,
            discount_value: clampedDiscountVal,
            vat_rate: vatRate,
            service_rate: serviceRate,
          });
          assertOrderTotalsWithinBounds(totals, { checkLineCount: false });
          const checkoutEffPct =
            totals.discount_type === 'percent'
              ? totals.discount_value
              : totals.subtotal > 0
              ? (totals.discount_amount / totals.subtotal) * 100
              : 0;
          const txHasPriorHighDiscApproval =
            checkoutEffPct > 20 ? hasPriorOrderHighDiscountApproval(order.id, checkoutEffPct) : false;
          if (checkoutEffPct > 20 && (discountChangedOnCheckout || !txHasPriorHighDiscApproval)) {
            if (!highDiscAuthorizer) {
              throw new ApiError(
                403,
                'MANAGER_OVERRIDE_REQUIRED',
                'Giảm giá trên 20% cần mã PIN hoặc thẻ QR xác nhận của Chủ quán hoặc Quản lý'
              );
            }
            auditForReq(req, {
              _authorizer: highDiscAuthorizer,
              action: 'order.high_discount',
              entity_type: 'order',
              entity_id: String(order.id),
              detail: `Áp dụng giảm giá khi thanh toán ${Math.round(checkoutEffPct)}% (${totals.discount_amount.toLocaleString('vi-VN')}đ) cho ${order.order_code}`,
            }, clock.iso);
          }

          const rawCashInput =
            body.cash_tendered !== undefined
              ? body.cash_tendered
              : body.amount_received !== undefined
              ? body.amount_received
              : body.cash_received;
          let cashTendered = totals.grand_total;
          let changeDue = 0;
          if (paymentMethod === 'cash') {
            if (rawCashInput !== undefined && rawCashInput !== null && rawCashInput !== '') {
              const rawCash = toFiniteNumber(rawCashInput);
              const maxAllowedCash = Math.min(
                MAX_CASH_VND,
                Math.max(MAX_VND, totals.grand_total * 2)
              );
              if (!Number.isFinite(rawCash) || rawCash < 0 || rawCash > maxAllowedCash) {
                throw new ApiError(
                  400,
                  'INVALID_CASH_AMOUNT',
                  'Số tiền khách đưa không hợp lệ hoặc vượt quá giới hạn cho phép'
                );
              }
              cashTendered = Math.round(rawCash);
              if (!Number.isSafeInteger(cashTendered) || cashTendered > maxAllowedCash) {
                throw new ApiError(
                  400,
                  'INVALID_CASH_AMOUNT',
                  'Số tiền khách đưa không hợp lệ hoặc vượt quá giới hạn cho phép'
                );
              }
              if (cashTendered < totals.grand_total) {
                throw new ApiError(
                  400,
                  'INSUFFICIENT_CASH',
                  'Tiền khách đưa nhỏ hơn tổng cần thanh toán',
                  { grand_total: totals.grand_total, cash_tendered: rawCashInput }
                );
              }
            }
            changeDue = cashTendered - totals.grand_total;
          }

          const finalNote =
            body.note !== undefined ? String(body.note ?? '').trim() : order.note || '';

          db.updateOrder(order.id, {
            status: 'paid',
            discount_type: totals.discount_type,
            discount_value: totals.discount_value,
            vat_rate: totals.vat_rate,
            service_rate: totals.service_rate,
            note: finalNote,
            closed_at: clock.iso,
            updated_at: clock.iso,
          });

          let finishedResv = null;
          if (order.reservation_id != null) {
            const resv = db.getReservationById(order.reservation_id);
            if (resv && resv.status === 'checked_in') {
              finishedResv = db.updateReservation(resv.id, { status: 'completed' });
            }
          }

          const cashierName = req.auth && req.auth.staff ? req.auth.staff.name : 'Thu ngân';
          const invoiceLines = finalItems.map((it) => ({
            item_id: it.item_id,
            dish_name: it.dish_name,
            tab: it.tab,
            cat: it.cat,
            portion: it.portion,
            unit_price: it.unit_price,
            qty: it.qty,
            line_total: it.unit_price * it.qty,
            note: it.note,
          }));

          const invoice = db.insertInvoiceWithItems(
            {
              invoice_code: db.nextInvoiceCode(clock.compactDate),
              order_id: order.id,
              order_type: order.order_type,
              is_split: 0,
              table_code: order.table_code || 'MV',
              table_name: order.table_name || 'Mang về',
              zone: order.zone || 'Mang về',
              guest_count: order.guest_count || 1,
              item_count: totals.item_count,
              subtotal: totals.subtotal,
              discount_type: totals.discount_type,
              discount_value: totals.discount_value,
              discount_amount: totals.discount_amount,
              vat_rate: totals.vat_rate,
              vat_amount: totals.vat_amount,
              service_rate: totals.service_rate,
              service_amount: totals.service_amount,
              grand_total: totals.grand_total,
              payment_method: paymentMethod,
              cash_tendered: cashTendered,
              change_due: changeDue,
              cashier_name: cashierName,
              note: finalNote,
              opened_at: order.opened_at,
              paid_at: clock.iso,
              business_date: clock.business_date,
              business_month: clock.business_month,
              business_year: clock.business_year,
              business_hour: clock.business_hour,
            },
            invoiceLines
          );

          deductBomForInvoiceItems(db, invoiceLines, invoice.invoice_code, clock.iso);

          let resIds = [];
          let tblSummary = null;
          if (typeof db.purgeGroupSessionsForOrder === 'function') {
            db.purgeGroupSessionsForOrder(order.id, order.table_code);
          }
          if (order.table_id != null) {
            resIds = db.resolveAlertsForTable(order.table_id, clock.iso);
            db.updateTable(
              order.table_id,
              {
                status: 'empty',
                guest_count: 0,
                active_order_id: null,
              },
              clock.iso
            );
            tblSummary = db.getTableSummaryById(order.table_id);
          }

          let drawerHint = { kick_recommended: false, escpos_hex: '' };
          if (invoice.payment_method === 'cash' && typeof db.insertDrawerEvent === 'function') {
            const w6s = formatStoreSettings(db.getSettings());
            const pulse = drawerMod ? drawerMod.buildEscPosKickPulse({ pin: w6s.drawer_pin }) : { hex: '1B 70 00 19 FA' };
            const curSh = db.listShifts().current;
            const me = req.auth && req.auth.staff;
            db.insertDrawerEvent({
              shift_id: curSh ? curSh.id : null,
              kind: 'cash_sale',
              reason: `Thu tiền mặt HĐ ${invoice.invoice_code}`,
              staff_id: me ? me.id : null,
              staff_code: me ? me.staff_code : '',
              staff_name: me ? me.name : invoice.cashier_name,
              hardware_mode: w6s.drawer_mode,
              escpos_hex: pulse.hex,
              dispatched: 0,
            }, clock.iso);
            drawerHint = { kick_recommended: true, escpos_hex: pulse.hex };
          }

          auditForReq(req, {
            action: 'order.checkout',
            entity_type: 'invoice',
            entity_id: String(invoice.id),
            detail: `Thanh toán HĐ ${invoice.invoice_code} (Đơn ${order.order_code}, Bàn ${invoice.table_code}, PT: ${paymentMethod}, giảm ${totals.discount_amount.toLocaleString('vi-VN')}đ, tổng ${totals.grand_total.toLocaleString('vi-VN')}đ)`,
          }, clock.iso);

          return {
            hydratedInvoice: invoice,
            closedOrder: db.getHydratedOrder(order.id),
            tableSummary: tblSummary,
            allTables: db.getTablesWithSummary(),
            resolvedAlertIds: resIds,
            autoTransitionedItems: transitioned,
            autoToStatus: targetStatus,
            completedReservation: finishedResv,
            drawerHint,
          };
        });

        const events = [];
        if (autoTransitionedItems.length > 0) {
          events.push({
            type: 'order:item_status',
            payload: {
              orderId: closedOrder.id,
              tableCode: closedOrder.table_code,
              zone: closedOrder.zone,
              toStatus: autoToStatus,
              items: autoTransitionedItems,
            },
          });
        }
        events.push(
          {
            type: 'invoice:paid',
            payload: {
              invoice: hydratedInvoice,
              orderId: closedOrder.id,
              tableCode: closedOrder.table_code,
              table: tableSummary,
            },
          },
          {
            type: 'order:updated',
            payload: { order: closedOrder },
          },
          {
            type: 'tables:updated',
            payload: { table: tableSummary, tables: allTables },
          }
        );
        if (completedReservation) {
          events.push({
            type: 'reservation:updated',
            payload: { reservation: completedReservation },
          });
        }
        if (resolvedAlertIds.length > 0) {
          events.push({
            type: 'alert:resolved',
            payload: {
              alertIds: resolvedAlertIds,
              tableCode: closedOrder.table_code,
            },
          });
        }
        broadcastEvents(events);
        const closedTableCode = (closedOrder && closedOrder.table_code) || (tableSummary && tableSummary.code) || null;
        if (closedTableCode && typeof wsHub.disconnectGuestSessionsByTable === 'function') {
          wsHub.disconnectGuestSessionsByTable(closedTableCode, 'TABLE_CHECKED_OUT');
        }

        sendJsonIdem(
          res,
          201,
          {
            ok: true,
            invoice: hydratedInvoice,
            table: tableSummary,
            drawer: drawerHint,
          },
          idem,
          'POST',
          pathname
        );
        return true;
      }

      // #27 POST /api/orders/:id/cancel
      m = /^\/api\/orders\/([^/]+)\/cancel$/.exec(pathname);
      if (method === 'POST' && m) {
        const orderId = parseEntityId(m[1], 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
        const body = await readJsonBody(req);
        const reason = String(body.reason || 'Huỷ toàn bộ đơn').trim() || 'Huỷ toàn bộ đơn';
        const authorizer = await requireManagerOverrideAsync(req, body.override_pin, 'Huỷ đơn hàng', 'action:pos_void_cancel', {
          overrideQrToken: body.override_qr_token || body.qr_token,
        });
        const nowIso = new Date().toISOString();

        const { cancelledOrder, tableSummary, allTables, resolvedAlertIds, completedReservation, didClose } =
          db.tx(() => {
            const order = db.getOrderRaw(orderId);
            if (!order) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
            if (order.status === 'paid') {
              throw new ApiError(409, 'ORDER_ALREADY_PAID', 'Đơn hàng đã thanh toán, không thể huỷ');
            }

            const didClose = order.status === 'open';
            let resIds = [];
            let finishedResv = null;
            if (didClose) {
              const items = db.listOrderItems(order.id);
              for (let i = 0; i < items.length; i++) {
                if (items[i].status !== 'cancelled') {
                  db.updateOrderItem(items[i].id, {
                    status: 'cancelled',
                    cancelled_at: nowIso,
                    cancel_reason: reason,
                  });
                }
              }
              db.updateOrder(order.id, {
                status: 'cancelled',
                closed_at: nowIso,
                updated_at: nowIso,
                note: [order.note, reason].filter(Boolean).join(' | '),
              });
              if (order.reservation_id != null) {
                const resv = db.getReservationById(order.reservation_id);
                if (resv && resv.status === 'checked_in') {
                  finishedResv = db.updateReservation(resv.id, { status: 'completed' });
                }
              }
              if (typeof db.purgeGroupSessionsForOrder === 'function') {
                db.purgeGroupSessionsForOrder(order.id, order.table_code);
              }
              if (order.table_id != null) {
                resIds = db.resolveAlertsForTable(order.table_id, nowIso);
                const tbl = db.getTableById(order.table_id);
                db.updateTable(
                  order.table_id,
                  {
                    status: 'empty',
                    guest_count: 0,
                    active_order_id: null,
                    ...(tbl && tbl.active_reservation_id === order.reservation_id
                      ? { active_reservation_id: null }
                      : {}),
                  },
                  nowIso
                );
              }
            }

            auditForReq(req, {
              _authorizer: authorizer,
              action: 'order.cancel',
              entity_type: 'order',
              entity_id: String(order.id),
              detail: `Huỷ đơn ${order.order_code} (${order.table_name || 'Mang về'}) — ${reason}`,
            }, nowIso);

            return {
              cancelledOrder: db.getHydratedOrder(order.id),
              tableSummary: order.table_id != null ? db.getTableSummaryById(order.table_id) : null,
              allTables: db.getTablesWithSummary(),
              resolvedAlertIds: resIds,
              completedReservation: finishedResv,
              didClose,
            };
          });

        if (didClose) {
          const events = [
            { type: 'order:updated', payload: { order: cancelledOrder } },
            { type: 'tables:updated', payload: { table: tableSummary, tables: allTables } },
          ];
          if (completedReservation) {
            events.push({
              type: 'reservation:updated',
              payload: { reservation: completedReservation },
            });
          }
          if (resolvedAlertIds.length > 0) {
            events.push({
              type: 'alert:resolved',
              payload: { alertIds: resolvedAlertIds, tableCode: cancelledOrder.table_code },
            });
          }
          broadcastEvents(events);
        }
        const closedTableCode = (cancelledOrder && cancelledOrder.table_code) || (tableSummary && tableSummary.code) || null;
        if (didClose && closedTableCode && typeof wsHub.disconnectGuestSessionsByTable === 'function') {
          wsHub.disconnectGuestSessionsByTable(closedTableCode, 'TABLE_CHECKED_OUT');
        }

        sendJson(res, 200, {
          ok: true,
          orderId: cancelledOrder.id,
          order: cancelledOrder,
          table: tableSummary,
        });
        return true;
      }

      // #17 GET /api/orders/:id (MATCHED AFTER /api/orders/:id/* SUB-ROUTES)
      m = /^\/api\/orders\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && m) {
        const orderId = parseEntityId(m[1], 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
        const order = db.getHydratedOrder(orderId);
        if (!order) {
          throw new ApiError(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
        }
        sendJson(res, 200, { ok: true, order });
        return true;
      }

      // #19 PATCH /api/order-items/:id
      m = /^\/api\/order-items\/([^/]+)$/.exec(pathname);
      if (method === 'PATCH' && m) {
        const itemId = parseEntityId(m[1], 'ORDER_ITEM_NOT_FOUND', 'Không tìm thấy dòng món gọi');
        const body = await readJsonBody(req);
        const preItem = db.getOrderItemById(itemId);
        const hasStatus = body.status !== undefined;
        const normalizedStatus = hasStatus ? String(body.status ?? '').trim().toLowerCase() : '';
        const wantsUndo = body.undo === true;
        const hasQty = body.qty !== undefined;
        const rawQ = hasQty ? toFiniteNumber(body.qty) : NaN;
        const isAuthenticated = Boolean(req.auth && req.auth.authenticated && req.auth.staff);

        // 1. Block unauthenticated promotion/mutation out of pending_approval (QR approval queue)
        if (preItem && preItem.status === 'pending_approval' && hasStatus && normalizedStatus !== 'pending_approval') {
          if (normalizedStatus === 'cancelled') {
            requireAnyPermission(req, ['action:pos_void_cancel', 'action:qr_approve']);
          } else {
            requirePermission(req, 'action:qr_approve');
          }
        }

        // 2. Auth-first on non-positive/invalid qty or ANY qty decrement (before 400 INVALID_QTY)
        if (hasQty) {
          const isBadOrNonPositive = !Number.isFinite(rawQ) || rawQ <= 0 || !Number.isInteger(rawQ);
          const isDecrementRaw =
            Number.isFinite(rawQ) && Number.isInteger(rawQ) && preItem != null && rawQ < Number(preItem.qty);
          if ((isBadOrNonPositive || isDecrementRaw) && !isAuthenticated) {
            requireAnyPermission(req, ['action:pos_void_cancel', 'action:pos_order']);
          }
        }

        // 3. Auth-first on status rollbacks & cancellations (before 400 INVALID_STATUS / 409 ALREADY_SERVED)
        if (wantsUndo) {
          requirePermission(req, 'action:kitchen_bump');
        }
        if (hasStatus && !wantsUndo) {
          if (normalizedStatus === 'cancelled') {
            if (preItem && preItem.status === 'pending_approval') {
              requireAnyPermission(req, ['action:pos_void_cancel', 'action:qr_approve']);
            } else {
              requireAnyPermission(req, ['action:pos_void_cancel', 'action:pos_order']);
            }
          } else if (
            normalizedStatus === 'pending' ||
            (preItem && preItem.status === 'ready_for_hall' && normalizedStatus === 'cooking') ||
            (preItem && preItem.status === 'served' && normalizedStatus !== 'served')
          ) {
            requirePermission(req, 'action:kitchen_bump');
          }
        }

        // 4. Block unauthenticated cancel_reason tampering (even on already-cancelled items)
        if (body.cancel_reason !== undefined) {
          requireAnyPermission(req, ['action:pos_void_cancel', 'action:pos_order']);
        }

        let parsedQty = NaN;
        if (hasQty) {
          if (!Number.isFinite(rawQ) || rawQ < 0 || rawQ > 999 || !Number.isInteger(rawQ)) {
            throw new ApiError(400, 'INVALID_QTY', 'Số lượng món phải là số nguyên từ 0 đến 999');
          }
          parsedQty = rawQ;
        }

        const wantsCancelStatus = hasStatus && normalizedStatus === 'cancelled';
        const wantsQtyZero = hasQty && parsedQty === 0;
        const wantsQtyDecrement = hasQty && preItem != null && parsedQty < Number(preItem.qty);
        const wantsCancelOrDecrement = wantsCancelStatus || wantsQtyZero || wantsQtyDecrement;
        let cancelAuthorizer = null;
        if (wantsCancelOrDecrement) {
          if (preItem && preItem.status === 'pending_approval' && wantsCancelStatus && !wantsQtyZero && !wantsQtyDecrement) {
            requireAnyPermission(req, ['action:pos_void_cancel', 'action:qr_approve']);
          } else {
            requireAnyPermission(req, ['action:pos_void_cancel', 'action:pos_order']);
          }
          cancelAuthorizer = await requireManagerOverrideAsync(
            req,
            body.override_pin,
            wantsQtyDecrement && parsedQty > 0 && !wantsCancelStatus ? 'Giảm số lượng món trong đơn' : 'Huỷ món trong đơn',
            'action:pos_void_cancel',
            { overrideQrToken: body.override_qr_token || body.qr_token }
          );
        }
        const nowIso = new Date().toISOString();

        const { fromStatus, updatedItem, hydratedOrder, allTables } = db.tx(() => {
          const item = db.getOrderItemById(itemId);
          if (!item) {
            throw new ApiError(404, 'ORDER_ITEM_NOT_FOUND', 'Không tìm thấy dòng món gọi');
          }
          const order = db.getOrderRaw(item.order_id);
          if (!order) {
            throw new ApiError(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng');
          }
          if (order.status !== 'open') {
            throw new ApiError(409, 'ORDER_NOT_OPEN', 'Đơn hàng đã đóng, không thể cập nhật món');
          }

          const prevStatus = item.status;
          const patch = {};
          let qtyCancelled = false;
          let didUndoRollback = false;

          // 1. Undo transfer to Hall -> back to cooking (ONLY if still ready_for_hall; requires staff auth + audit)
          if (body.undo === true) {
            if (prevStatus === 'served') {
              throw new ApiError(
                409,
                'ALREADY_SERVED',
                'Món đã được phục vụ cho khách, không thể hoàn tác'
              );
            }
            if (prevStatus === 'cancelled') {
              throw new ApiError(409, 'ITEM_CANCELLED', 'Món đã bị huỷ, không thể hoàn tác');
            }
            if (prevStatus !== 'ready_for_hall') {
              throw new ApiError(
                409,
                'INVALID_UNDO',
                'Chỉ có thể hoàn tác món vừa chuyển sang màn hình Hall'
              );
            }
            patch.status = 'cooking';
            patch.ready_at = null;
            patch.cooking_at = item.cooking_at || nowIso;
            didUndoRollback = true;
          }

          // 2. Quantity adjustment (+/-; strictly validated integer >= 0; 0 cancels & decrement requires auth+override+audit)
          if (body.qty !== undefined) {
            const q = parsedQty;
            if (prevStatus === 'cancelled') {
              throw new ApiError(
                409,
                'ITEM_CANCELLED',
                'Không thể điều chỉnh số lượng món đã huỷ'
              );
            }
            if (q < Number(item.qty)) {
              requireAnyPermission(req, ['action:pos_void_cancel', 'action:pos_order']);
            }
            if (q === 0) {
              qtyCancelled = true;
              patch.status = 'cancelled';
              patch.cancelled_at = nowIso;
              patch.cancel_reason =
                String(body.cancel_reason || 'Giảm số lượng về 0').trim() ||
                'Giảm số lượng về 0';
            } else {
              patch.qty = q;
            }
          }

          // 3. Per-line note update
          if (body.note !== undefined) {
            patch.note = String(body.note ?? '').trim();
          }

          // 4. Explicit status transition
          if (body.status !== undefined && body.undo !== true && !qtyCancelled) {
            const to = normalizedStatus;
            if (prevStatus === 'pending_approval' && to !== 'pending_approval') {
              if (to === 'cancelled') {
                requireAnyPermission(req, ['action:pos_void_cancel', 'action:qr_approve']);
              } else {
                requirePermission(req, 'action:qr_approve');
              }
            }
            if (!['cooking', 'ready_for_hall', 'served', 'cancelled'].includes(to)) {
              throw new ApiError(400, 'INVALID_STATUS', 'Trạng thái món không hợp lệ');
            }
            if (prevStatus === 'cancelled') {
              if (to !== 'cancelled') {
                throw new ApiError(
                  409,
                  'ITEM_CANCELLED',
                  'Món đã bị huỷ, không thể chuyển trạng thái'
                );
              }
            } else if (to === 'cooking') {
              if (prevStatus === 'served') {
                throw new ApiError(
                  409,
                  'ALREADY_SERVED',
                  'Món đã phục vụ cho khách, không thể chuyển ngược lại bếp'
                );
              }
              if (prevStatus === 'ready_for_hall') {
                requirePermission(req, 'action:kitchen_bump');
                patch.ready_at = null;
                didUndoRollback = true;
              }
              patch.status = 'cooking';
              patch.cooking_at = item.cooking_at || nowIso;
            } else if (to === 'ready_for_hall') {
              if (prevStatus === 'served') {
                throw new ApiError(
                  409,
                  'ALREADY_SERVED',
                  'Món đã phục vụ cho khách, không thể chuyển ngược lại Hall'
                );
              }
              patch.status = 'ready_for_hall';
              patch.cooking_at = item.cooking_at || nowIso;
              patch.ready_at = item.ready_at || nowIso;
            } else if (to === 'served') {
              patch.status = 'served';
              patch.cooking_at = item.cooking_at || nowIso;
              patch.ready_at = item.ready_at || nowIso;
              patch.served_at = item.served_at || nowIso;
            } else if (to === 'cancelled') {
              patch.status = 'cancelled';
              patch.cancelled_at = nowIso;
              patch.cancel_reason =
                String(body.cancel_reason || 'Huỷ món').trim() || 'Huỷ món';
            }
          }

          if (body.cancel_reason !== undefined && patch.status === undefined && prevStatus === 'cancelled') {
            requireAnyPermission(req, ['action:pos_void_cancel', 'action:pos_order']);
            patch.cancel_reason = String(body.cancel_reason || '').trim();
          }

          const updated = db.updateOrderItem(item.id, patch);
          db.updateOrder(order.id, { updated_at: nowIso });
          if (prevStatus === 'pending_approval' && updated.status !== 'pending_approval' && updated.status !== 'cancelled') {
            auditForReq(req, {
              action: 'qr.approve',
              entity_type: 'order_item',
              entity_id: String(item.id),
              detail: `Duyệt món QR "${item.dish_name}" ×${updated.qty} (${order.table_name || 'Mang về'}) sang ${updated.status}`,
            }, nowIso);
          }
          if (didUndoRollback) {
            auditForReq(req, {
              action: 'kitchen.undo_item',
              entity_type: 'order_item',
              entity_id: String(item.id),
              detail: `Hoàn tác món "${item.dish_name}" ×${item.qty} (${order.table_name || 'Mang về'}) từ Hall về Bếp`,
            }, nowIso);
          }
          if (updated.status === 'cancelled' && prevStatus !== 'cancelled') {
            auditForReq(req, {
              _authorizer: cancelAuthorizer,
              action: 'order.void_item',
              entity_type: 'order_item',
              entity_id: String(item.id),
              detail: `Huỷ món "${item.dish_name}" ×${item.qty} (${order.table_name || 'Mang về'}) — ${updated.cancel_reason || 'Không rõ lý do'}`,
            }, nowIso);
          } else if (patch.qty !== undefined && patch.qty < Number(item.qty)) {
            auditForReq(req, {
              _authorizer: cancelAuthorizer,
              action: 'order.void_item',
              entity_type: 'order_item',
              entity_id: String(item.id),
              detail: `Giảm số lượng món "${item.dish_name}" từ ×${item.qty} xuống ×${patch.qty} (${order.table_name || 'Mang về'})`,
            }, nowIso);
          }
          const hydrated = db.getHydratedOrder(order.id);
          if (patch.qty !== undefined && patch.qty > item.qty) {
            assertOrderTotalsWithinBounds(hydrated.totals);
          }

          return {
            fromStatus: prevStatus,
            updatedItem: updated,
            hydratedOrder: hydrated,
            allTables: db.getTablesWithSummary(),
          };
        });

        const events = [];
        if (updatedItem.status !== fromStatus) {
          events.push({
            type: 'order:item_status',
            payload: {
              orderId: hydratedOrder.id,
              tableCode: hydratedOrder.table_code,
              zone: hydratedOrder.zone,
              fromStatus,
              toStatus: updatedItem.status,
              items: [updatedItem],
            },
          });
        }
        events.push(
          { type: 'order:updated', payload: { order: hydratedOrder } },
          { type: 'tables:updated', payload: { tables: allTables } }
        );
        broadcastEvents(events);

        sendJson(res, 200, {
          ok: true,
          item: updatedItem,
          order: hydratedOrder,
        });
        return true;
      }

      // #20 POST /api/kitchen/batch
      if (method === 'POST' && pathname === '/api/kitchen/batch') {
        const body = await readJsonBody(req);
        const action = String(body.action || '').trim();
        if (!['start_cooking', 'transfer_to_hall'].includes(action)) {
          throw new ApiError(
            400,
            'INVALID_ACTION',
            'Thao tác bếp hàng loạt chỉ hỗ trợ start_cooking hoặc transfer_to_hall'
          );
        }
        if (body.item_ids !== undefined && body.item_ids !== null && !Array.isArray(body.item_ids)) {
          throw new ApiError(
            400,
            'INVALID_ITEM_IDS',
            'Danh sách mã dòng món (item_ids) phải là một mảng số nguyên dương'
          );
        }
        if (Array.isArray(body.item_ids) && body.item_ids.length > MAX_ITEMS_PER_REQUEST) {
          throw new ApiError(
            400,
            'TOO_MANY_ITEMS',
            'Danh sách món xử lý hàng loạt không được vượt quá 500 mục'
          );
        }
        const hasItemIds = Array.isArray(body.item_ids) && body.item_ids.length > 0;
        const hasOrderId = body.order_id !== undefined && body.order_id !== null;
        if (!hasItemIds && !hasOrderId) {
          throw new ApiError(
            400,
            'MISSING_BATCH_TARGET',
            'Vui lòng chỉ định order_id hoặc danh sách item_ids'
          );
        }

        let parsedBatchOrderId = null;
        if (hasOrderId) {
          parsedBatchOrderId = toFiniteNumber(body.order_id);
          if (!Number.isSafeInteger(parsedBatchOrderId) || parsedBatchOrderId < 1) {
            throw new ApiError(400, 'INVALID_ORDER_ID', 'Mã đơn hàng (order_id) không hợp lệ');
          }
        }
        let parsedBatchRoundNo = null;
        if (body.round_no !== undefined && body.round_no !== null) {
          parsedBatchRoundNo = toFiniteNumber(body.round_no);
          if (!Number.isSafeInteger(parsedBatchRoundNo) || parsedBatchRoundNo < 1) {
            throw new ApiError(400, 'INVALID_ROUND_NO', 'Số lượt gọi (round_no) không hợp lệ');
          }
        }
        let parsedBatchItemIds = null;
        if (hasItemIds) {
          parsedBatchItemIds = Array.from(
            new Set(
              body.item_ids.map((rawId) => {
                const id = toFiniteNumber(rawId);
                if (!Number.isSafeInteger(id) || id < 1) {
                  throw new ApiError(
                    400,
                    'INVALID_ITEM_IDS',
                    'Danh sách mã dòng món (item_ids) phải chứa các số nguyên dương hợp lệ'
                  );
                }
                return id;
              })
            )
          );
        }

        const eligibleStatuses =
          action === 'start_cooking' ? ['pending'] : ['pending', 'cooking'];
        const toStatus = action === 'start_cooking' ? 'cooking' : 'ready_for_hall';
        const nowIso = new Date().toISOString();

        const { updatedItems, affectedOrders, itemsByOrder, allTables } = db.tx(() => {
          const candidates = db.queryOpenOrderItemsForBatch({
            order_id: parsedBatchOrderId,
            round_no: parsedBatchRoundNo,
            item_ids: parsedBatchItemIds,
            statuses: eligibleStatuses,
          });

          const updated = [];
          const orderIds = new Set();
          const grouped = new Map();

          for (let i = 0; i < candidates.length; i++) {
            const it = candidates[i];
            const patch = {
              status: toStatus,
              cooking_at: it.cooking_at || nowIso,
              ...(toStatus === 'ready_for_hall' ? { ready_at: it.ready_at || nowIso } : {}),
            };
            const u = db.updateOrderItem(it.id, patch);
            updated.push(u);
            orderIds.add(u.order_id);
            const list = grouped.get(u.order_id) || [];
            list.push(u);
            grouped.set(u.order_id, list);
          }

          const hydratedOrders = [];
          for (const oid of orderIds) {
            db.updateOrder(oid, { updated_at: nowIso });
            const ho = db.getHydratedOrder(oid);
            if (ho) hydratedOrders.push(ho);
          }

          return {
            updatedItems: updated,
            affectedOrders: hydratedOrders,
            itemsByOrder: grouped,
            allTables: db.getTablesWithSummary(),
          };
        });

        const events = [];
        for (let i = 0; i < affectedOrders.length; i++) {
          const ord = affectedOrders[i];
          events.push(
            {
              type: 'order:item_status',
              payload: {
                orderId: ord.id,
                tableCode: ord.table_code,
                zone: ord.zone,
                fromStatus: action === 'start_cooking' ? 'pending' : 'cooking',
                toStatus,
                items: itemsByOrder.get(ord.id) || [],
              },
            },
            {
              type: 'order:updated',
              payload: { order: ord },
            }
          );
        }
        if (affectedOrders.length > 0) {
          events.push({ type: 'tables:updated', payload: { tables: allTables } });
        }
        broadcastEvents(events);

        sendJson(res, 200, {
          ok: true,
          action,
          updatedCount: updatedItems.length,
          updatedItems,
        });
        return true;
      }

      // #21 POST /api/hall/serve-batch
      if (method === 'POST' && pathname === '/api/hall/serve-batch') {
        const body = await readJsonBody(req);
        if (body.item_ids !== undefined && body.item_ids !== null && !Array.isArray(body.item_ids)) {
          throw new ApiError(
            400,
            'INVALID_ITEM_IDS',
            'Danh sách mã dòng món (item_ids) phải là một mảng số nguyên dương'
          );
        }
        if (Array.isArray(body.item_ids) && body.item_ids.length > MAX_ITEMS_PER_REQUEST) {
          throw new ApiError(
            400,
            'TOO_MANY_ITEMS',
            'Danh sách món xử lý hàng loạt không được vượt quá 500 mục'
          );
        }
        const hasTableCode = Boolean(body.table_code && String(body.table_code).trim());
        const hasOrderId = body.order_id !== undefined && body.order_id !== null;
        const hasItemIds = Array.isArray(body.item_ids) && body.item_ids.length > 0;

        if (!hasTableCode && !hasOrderId && !hasItemIds) {
          throw new ApiError(
            400,
            'MISSING_BATCH_TARGET',
            'Vui lòng chỉ định table_code, order_id hoặc danh sách item_ids'
          );
        }

        let parsedServeOrderId = null;
        if (hasOrderId) {
          parsedServeOrderId = toFiniteNumber(body.order_id);
          if (!Number.isSafeInteger(parsedServeOrderId) || parsedServeOrderId < 1) {
            throw new ApiError(400, 'INVALID_ORDER_ID', 'Mã đơn hàng (order_id) không hợp lệ');
          }
        }
        let parsedServeItemIds = null;
        if (hasItemIds) {
          parsedServeItemIds = Array.from(
            new Set(
              body.item_ids.map((rawId) => {
                const id = toFiniteNumber(rawId);
                if (!Number.isSafeInteger(id) || id < 1) {
                  throw new ApiError(
                    400,
                    'INVALID_ITEM_IDS',
                    'Danh sách mã dòng món (item_ids) phải chứa các số nguyên dương hợp lệ'
                  );
                }
                return id;
              })
            )
          );
        }

        const nowIso = new Date().toISOString();

        const { updatedItems, affectedOrders, itemsByOrder, allTables } = db.tx(() => {
          let table = null;
          if (hasTableCode) {
            table = db.findTableByCode(body.table_code);
            if (!table) {
              throw new ApiError(404, 'TABLE_NOT_FOUND', 'Không tìm thấy bàn yêu cầu');
            }
          }

          const candidates = db.queryOpenOrderItemsForBatch({
            table_id: table ? table.id : null,
            order_id: parsedServeOrderId,
            item_ids: parsedServeItemIds,
            statuses: ['ready_for_hall'],
          });

          const updated = [];
          const orderIds = new Set();
          const grouped = new Map();

          for (let i = 0; i < candidates.length; i++) {
            const it = candidates[i];
            const u = db.updateOrderItem(it.id, {
              status: 'served',
              cooking_at: it.cooking_at || nowIso,
              ready_at: it.ready_at || nowIso,
              served_at: it.served_at || nowIso,
            });
            updated.push(u);
            orderIds.add(u.order_id);
            const list = grouped.get(u.order_id) || [];
            list.push(u);
            grouped.set(u.order_id, list);
          }

          const hydratedOrders = [];
          for (const oid of orderIds) {
            db.updateOrder(oid, { updated_at: nowIso });
            const ho = db.getHydratedOrder(oid);
            if (ho) hydratedOrders.push(ho);
          }

          return {
            updatedItems: updated,
            affectedOrders: hydratedOrders,
            itemsByOrder: grouped,
            allTables: db.getTablesWithSummary(),
          };
        });

        const events = [];
        for (let i = 0; i < affectedOrders.length; i++) {
          const ord = affectedOrders[i];
          events.push(
            {
              type: 'order:item_status',
              payload: {
                orderId: ord.id,
                tableCode: ord.table_code,
                zone: ord.zone,
                fromStatus: 'ready_for_hall',
                toStatus: 'served',
                items: itemsByOrder.get(ord.id) || [],
              },
            },
            {
              type: 'order:updated',
              payload: { order: ord },
            }
          );
        }
        if (affectedOrders.length > 0) {
          events.push({ type: 'tables:updated', payload: { tables: allTables } });
        }
        broadcastEvents(events);

        sendJson(res, 200, {
          ok: true,
          updatedCount: updatedItems.length,
          updatedItems,
        });
        return true;
      }

      /* ====================================================================
         GROUP E: SERVICE ALERTS & RESERVATIONS (#28 - #34)
         ==================================================================== */

      // #28 GET /api/alerts
      if (method === 'GET' && pathname === '/api/alerts') {
        const status = String(url.searchParams.get('status') || 'pending').toLowerCase();
        if (!['pending', 'resolved', 'all'].includes(status)) {
          throw new ApiError(400, 'INVALID_ALERT_STATUS', 'Trạng thái thông báo không hợp lệ');
        }
        sendJson(res, 200, {
          ok: true,
          alerts: db.listAlerts({ status }),
        });
        return true;
      }

      // #29 POST /api/alerts
      if (method === 'POST' && pathname === '/api/alerts') {
        const body = await readJsonBody(req);
        const type = String(body.type || '').trim();
        if (!['call_waiter', 'request_bill'].includes(type)) {
          throw new ApiError(
            400,
            'INVALID_ALERT_TYPE',
            'Loại yêu cầu chỉ hỗ trợ call_waiter hoặc request_bill'
          );
        }
        const rawTableCode = String(body.table_code ?? '').trim();
        if (!rawTableCode) {
          throw new ApiError(400, 'MISSING_TABLE', 'Vui lòng chọn bàn để gửi yêu cầu');
        }
        const isStaffCaller = auth.authenticated && auth.staff;
        if (!isStaffCaller) {
          const w6s = formatStoreSettings(db.getSettings());
          enforcePanicLockdown(w6s);
          checkHoneypot(body, req, rawTableCode);
          const aChk = alertsIpLimiter.check(`alerts:${auth.ip}`);
          if (!aChk.allowed) {
            throw new ApiError(429, 'RATE_LIMITED', `Quá nhiều lượt gửi yêu cầu. Vui lòng thử lại sau ${aChk.retryAfterSec}s.`, { retryAfterSec: aChk.retryAfterSec }, { 'Retry-After': String(aChk.retryAfterSec) });
          }
          alertsIpLimiter.recordFailure(`alerts:${auth.ip}`);
          const tblCheck = db.findTableByCode(rawTableCode);
          if (tblCheck) {
            verifyGuestAccess(req, tblCheck, body.qr_token ?? body.e ?? body.t, w6s);
          }
        }
        const nowIso = new Date().toISOString();

        const { alert, tableSummary, allTables, coalesced } = db.tx(() => {
          const table = db.findTableByCode(rawTableCode);
          if (!table) {
            throw new ApiError(404, 'TABLE_NOT_FOUND', 'Không tìm thấy bàn yêu cầu');
          }
          const openOrder = db.getOpenOrderByTableId(table.id);
          if (type === 'request_bill' && !openOrder) {
            throw new ApiError(
              409,
              'NO_ACTIVE_ORDER',
              'Bàn hiện chưa có đơn gọi món nào để yêu cầu thanh toán'
            );
          }

          const defaultMsg =
            type === 'request_bill'
              ? 'Khách yêu cầu thanh toán tại bàn'
              : 'Khách gọi nhân viên hỗ trợ';
          const existing = db.findPendingAlert(table.id, type);
          const customMsg = String(body.message || '').trim();

          let savedAlert;
          let isCoalesced = false;
          if (existing) {
            savedAlert = db.updateAlert(existing.id, {
              message: customMsg || existing.message || defaultMsg,
              order_id: openOrder ? openOrder.id : existing.order_id,
            });
            isCoalesced = true;
          } else {
            savedAlert = db.insertAlert({
              table_id: table.id,
              table_code: table.code,
              table_name: table.name,
              zone: table.zone,
              order_id: openOrder ? openOrder.id : null,
              type,
              message: customMsg || defaultMsg,
              status: 'pending',
              created_at: nowIso,
            });
          }

          if (type === 'request_bill' && openOrder) {
            db.updateTable(table.id, { status: 'payment_requested' }, nowIso);
          }

          return {
            alert: savedAlert,
            tableSummary: db.getTableSummaryById(table.id),
            allTables: db.getTablesWithSummary(),
            coalesced: isCoalesced,
          };
        });

        broadcastEvents([
          { type: 'alert:created', payload: { alert, table: tableSummary, coalesced } },
          { type: 'tables:updated', payload: { table: tableSummary, tables: allTables } },
        ]);

        sendJson(res, 201, {
          ok: true,
          alert,
          table: tableSummary,
          coalesced,
        });
        return true;
      }

      // #30 PATCH /api/alerts/:id/resolve
      m = /^\/api\/alerts\/([^/]+)\/resolve$/.exec(pathname);
      if (method === 'PATCH' && m) {
        const alertId = parseEntityId(m[1], 'ALERT_NOT_FOUND', 'Không tìm thấy yêu cầu hỗ trợ');
        const nowIso = new Date().toISOString();

        const { resolvedAlert, tableSummary, allTables } = db.tx(() => {
          const alert = db.getAlertById(alertId);
          if (!alert) {
            throw new ApiError(404, 'ALERT_NOT_FOUND', 'Không tìm thấy yêu cầu hỗ trợ');
          }
          const updated = db.updateAlert(alert.id, {
            status: 'resolved',
            resolved_at: alert.resolved_at || nowIso,
          });

          let tblSummary = null;
          if (updated.table_id != null) {
            const t = db.getTableById(updated.table_id);
            if (t) {
              if (
                t.status === 'payment_requested' &&
                !db.findPendingAlert(t.id, 'request_bill')
              ) {
                const openOrd = db.getOpenOrderByTableId(t.id);
                db.updateTable(
                  t.id,
                  {
                    status:
                      openOrd || t.active_order_id
                        ? 'occupied'
                        : t.active_reservation_id
                        ? 'reserved'
                        : 'empty',
                  },
                  nowIso
                );
              }
              tblSummary = db.getTableSummaryById(t.id);
            }
          }

          return {
            resolvedAlert: updated,
            tableSummary: tblSummary,
            allTables: db.getTablesWithSummary(),
          };
        });

        broadcastEvents([
          {
            type: 'alert:resolved',
            payload: {
              alert: resolvedAlert,
              alertIds: [resolvedAlert.id],
              tableCode: resolvedAlert.table_code,
            },
          },
          {
            type: 'tables:updated',
            payload: { table: tableSummary, tables: allTables },
          },
        ]);

        sendJson(res, 200, {
          ok: true,
          alert: resolvedAlert,
          table: tableSummary,
        });
        return true;
      }

      // #31 GET /api/reservations
      if (method === 'GET' && pathname === '/api/reservations') {
        const date = url.searchParams.get('date') || null;
        const status = url.searchParams.get('status') || null;
        sendJson(res, 200, {
          ok: true,
          reservations: db.listReservations({ date, status }),
        });
        return true;
      }

      // #32 POST /api/reservations
      if (method === 'POST' && pathname === '/api/reservations') {
        const body = await readJsonBody(req);
        const isStaffCaller = auth.authenticated && auth.staff;
        if (!isStaffCaller) {
          enforcePanicLockdown();
          checkHoneypot(body, req, String(body.phone || 'reservation'));
          const rChk = reservationsIpLimiter.check(`resv:${auth.ip}`);
          if (!rChk.allowed) {
            throw new ApiError(429, 'RATE_LIMITED', `Quá nhiều lượt đặt bàn. Vui lòng thử lại sau ${rChk.retryAfterSec}s.`, { retryAfterSec: rChk.retryAfterSec }, { 'Retry-After': String(rChk.retryAfterSec) });
          }
          reservationsIpLimiter.recordFailure(`resv:${auth.ip}`);
        }
        const customer_name = String(body.customer_name ?? body.name ?? '').trim();
        if (customer_name.length < 2) {
          throw new ApiError(
            400,
            'INVALID_CUSTOMER_NAME',
            'Vui lòng nhập tên khách đặt bàn (ít nhất 2 ký tự)'
          );
        }
        const phone = String(body.phone ?? '').trim();
        if (!/^[0-9 +]{9,13}$/.test(phone)) {
          throw new ApiError(400, 'INVALID_PHONE', 'Số điện thoại đặt bàn không hợp lệ');
        }
        const rawGuestInput = body.guest_count ?? body.guests;
        const rawGuestNum =
          rawGuestInput === undefined || rawGuestInput === null || rawGuestInput === ''
            ? 2
            : toFiniteNumber(rawGuestInput);
        const guest_count = Number.isFinite(rawGuestNum) ? Math.round(rawGuestNum) : NaN;
        if (!Number.isSafeInteger(guest_count) || guest_count < 1 || guest_count > 60) {
          throw new ApiError(400, 'INVALID_GUEST_COUNT', 'Số lượng khách đặt bàn phải từ 1 đến 60');
        }

        const clock = getBusinessClock(new Date());
        const rawSeating = String(body.seating_key ?? body.where ?? '').toLowerCase();
        const seating_key =
          rawSeating === 'indoor' || body.zone === 'Trong nhà' ? 'indoor' : 'garden';
        const zone =
          String(body.zone || (seating_key === 'indoor' ? 'Trong nhà' : 'Sân vườn')).trim() ||
          'Sân vườn';

        const booking_date = String(body.booking_date ?? body.book_date ?? body.date ?? '').trim();
        if (!booking_date || !isValidIsoDate(booking_date)) {
          throw new ApiError(400, 'INVALID_BOOKING_DATE', 'Ngày đặt bàn không hợp lệ (YYYY-MM-DD)');
        }
        const booking_time = String(body.booking_time ?? body.book_time ?? body.time ?? '').trim();
        if (!booking_time || !/^([01]?\d|2[0-3]):[0-5]\d$/.test(booking_time)) {
          throw new ApiError(400, 'INVALID_BOOKING_TIME', 'Giờ đặt bàn không hợp lệ (HH:MM)');
        }

        const occasion = String(body.occasion || '').trim();
        const note = String(body.note || '').trim();
        const rawPre = Array.isArray(body.preordered_items)
          ? body.preordered_items
          : Array.isArray(body.prepicked)
          ? body.prepicked
          : Array.isArray(body.items)
          ? body.items
          : [];
        if (rawPre.length > MAX_ITEMS_PER_REQUEST) {
          throw new ApiError(
            400,
            'TOO_MANY_ITEMS',
            'Danh sách món đặt trước không được vượt quá 500 mục'
          );
        }

        const { reservation, assignedTable, allTables } = db.tx(() => {
          const preordered = [];
          for (let i = 0; i < rawPre.length; i++) {
            const p = rawPre[i];
            if (!p || typeof p !== 'object') continue;
            const id = String(p.item_id ?? p.id ?? '').trim();
            const rawPreQty = toFiniteNumber(p.qty);
            const qty = Number.isFinite(rawPreQty) ? Math.round(rawPreQty) : NaN;
            if (!id || !Number.isSafeInteger(qty) || qty < 1 || qty > 999) continue;
            const dish = db.getMenuItemById(id);
            if (!dish) continue;
            preordered.push({
              item_id: dish.id,
              dish_name: dish.name,
              unit_price: dish.price,
              qty,
            });
          }

          let targetTable = null;
          if (body.table_code !== undefined && body.table_code !== null && String(body.table_code).trim()) {
            targetTable = db.findTableByCode(body.table_code);
            if (!targetTable) {
              throw new ApiError(404, 'TABLE_NOT_FOUND', 'Không tìm thấy bàn để gán đặt trước');
            }
            if (
              targetTable.status !== 'empty' ||
              targetTable.active_order_id != null ||
              targetTable.active_reservation_id != null ||
              db.getOpenOrderByTableId(targetTable.id) != null
            ) {
              throw new ApiError(409, 'TABLE_OCCUPIED', `Bàn ${targetTable.code} hiện không trống`);
            }
          }

          const created = db.insertReservation({
            reservation_code: db.nextReservationCode(clock.compactDate),
            customer_name,
            phone,
            guest_count,
            zone: targetTable ? targetTable.zone : zone,
            seating_key,
            booking_date,
            booking_time,
            occasion,
            note,
            preordered_json: JSON.stringify(preordered),
            table_id: targetTable ? targetTable.id : null,
            status: 'confirmed',
            created_at: clock.iso,
          });

          let tblSummary = null;
          if (targetTable) {
            db.updateTable(
              targetTable.id,
              {
                status: 'reserved',
                active_reservation_id: created.id,
                guest_count,
              },
              clock.iso
            );
            tblSummary = db.getTableSummaryById(targetTable.id);
          }

          return {
            reservation: created,
            assignedTable: tblSummary,
            allTables: targetTable ? db.getTablesWithSummary() : null,
          };
        });

        const events = [{ type: 'reservation:created', payload: { reservation } }];
        if (allTables) {
          events.push({
            type: 'tables:updated',
            payload: { table: assignedTable, tables: allTables },
          });
        }
        broadcastEvents(events);

        sendJson(res, 201, {
          ok: true,
          reservation,
          ...(assignedTable ? { table: assignedTable } : {}),
        });
        return true;
      }

      // #33 POST /api/reservations/:id/check-in
      m = /^\/api\/reservations\/([^/]+)\/check-in$/.exec(pathname);
      if (method === 'POST' && m) {
        const resvId = parseEntityId(m[1], 'RESERVATION_NOT_FOUND', 'Không tìm thấy phiếu đặt bàn');
        const body = await readJsonBody(req);
        const sendPreordered = body.send_preordered !== false;
        const clock = getBusinessClock(new Date());

        const { updatedResv, tableSummary, hydratedOrder, addedItems, allTables } = db.tx(() => {
          const resv = db.getReservationById(resvId);
          if (!resv) {
            throw new ApiError(404, 'RESERVATION_NOT_FOUND', 'Không tìm thấy phiếu đặt bàn');
          }
          if (resv.status !== 'confirmed') {
            throw new ApiError(
              409,
              'INVALID_RESERVATION_STATE',
              'Phiếu đặt bàn này đã nhận bàn hoặc đã huỷ'
            );
          }

          let targetTable = null;
          if (body.table_code !== undefined && body.table_code !== null && String(body.table_code).trim()) {
            targetTable = db.findTableByCode(body.table_code);
            if (!targetTable) {
              throw new ApiError(404, 'TABLE_NOT_FOUND', 'Không tìm thấy bàn để nhận khách');
            }
          } else if (resv.table_id != null) {
            targetTable = db.getTableById(resv.table_id);
          }

          if (!targetTable) {
            throw new ApiError(400, 'MISSING_TABLE', 'Vui lòng chọn bàn để nhận khách (Check-in)');
          }

          if (
            targetTable.active_order_id != null ||
            db.getOpenOrderByTableId(targetTable.id) != null ||
            targetTable.status === 'occupied' ||
            targetTable.status === 'payment_requested' ||
            (targetTable.active_reservation_id != null &&
              targetTable.active_reservation_id !== resv.id) ||
            (targetTable.status === 'reserved' && targetTable.active_reservation_id !== resv.id)
          ) {
            throw new ApiError(
              409,
              'TABLE_OCCUPIED',
              `Bàn ${targetTable.code} hiện đang có khách hoặc đã được đặt trước cho khách khác`
            );
          }

          // Free previously reserved table if checking in to a different table
          if (resv.table_id != null && resv.table_id !== targetTable.id) {
            const prevTbl = db.getTableById(resv.table_id);
            if (
              prevTbl &&
              prevTbl.active_reservation_id === resv.id &&
              prevTbl.active_order_id == null
            ) {
              db.updateTable(
                prevTbl.id,
                { status: 'empty', guest_count: 0, active_reservation_id: null },
                clock.iso
              );
            }
          }

          const availablePre = [];
          if (sendPreordered && Array.isArray(resv.preordered_items)) {
            for (let i = 0; i < resv.preordered_items.length; i++) {
              const p = resv.preordered_items[i];
              const dish = db.getMenuItemById(p.item_id);
              if (dish && dish.available === 1 && dish.active === 1) {
                const preQty = Math.min(999, Math.max(1, Math.round(clampNum(p.qty, 1, 999))));
                availablePre.push({ dish, qty: preQty });
              }
            }
          }

          const settings = db.getSettings();
          const defaultVat = clampNum(settings.default_vat_rate, 0, 100);
          const defaultService = clampNum(settings.default_service_rate, 0, 100);
          const roundNo = availablePre.length > 0 ? 1 : 0;

          const newOrder = db.insertOrder({
            order_code: db.nextOrderCode(clock.compactDate),
            order_type: 'dine_in',
            table_id: targetTable.id,
            table_code: targetTable.code,
            table_name: targetTable.name,
            zone: targetTable.zone,
            guest_count: resv.guest_count,
            reservation_id: resv.id,
            status: 'open',
            current_round: roundNo,
            discount_type: 'amount',
            discount_value: 0,
            vat_rate: defaultVat,
            service_rate: defaultService,
            note: resv.note || '',
            opened_at: clock.iso,
            updated_at: clock.iso,
          });

          const insertedItems = [];
          for (let i = 0; i < availablePre.length; i++) {
            const { dish, qty } = availablePre[i];
            insertedItems.push(
              db.insertOrderItem({
                order_id: newOrder.id,
                round_no: 1,
                item_id: dish.id,
                dish_name: dish.name,
                portion: dish.portion,
                image_key: dish.image_key,
                image_url: dish.image_url ?? null,
              allergens: dish.allergens || [],
                is_cutout: dish.is_cutout,
                tab: dish.tab,
                cat: dish.cat,
                unit_price: dish.price,
                qty,
                note: '',
                round_note: resv.note || 'Món đặt trước',
                source: 'reservation',
                status: 'pending',
                ordered_at: clock.iso,
              })
            );
          }

          const hydrated = db.getHydratedOrder(newOrder.id);
          assertOrderTotalsWithinBounds(hydrated.totals);

          const nextResv = db.updateReservation(resv.id, {
            status: 'checked_in',
            table_id: targetTable.id,
            zone: targetTable.zone,
            checked_in_at: clock.iso,
          });

          db.updateTable(
            targetTable.id,
            {
              status: 'occupied',
              guest_count: resv.guest_count,
              active_order_id: newOrder.id,
              active_reservation_id: null,
            },
            clock.iso
          );

          return {
            updatedResv: nextResv,
            tableSummary: db.getTableSummaryById(targetTable.id),
            hydratedOrder: hydrated,
            addedItems: insertedItems,
            allTables: db.getTablesWithSummary(),
          };
        });

        broadcastEvents([
          { type: 'reservation:updated', payload: { reservation: updatedResv } },
          { type: 'tables:updated', payload: { table: tableSummary, tables: allTables } },
          {
            type: 'order:created',
            payload: {
              order: hydratedOrder,
              round_no: hydratedOrder.current_round,
              added_items: addedItems,
            },
          },
        ]);

        sendJson(res, 200, {
          ok: true,
          reservation: updatedResv,
          table: tableSummary,
          order: hydratedOrder,
        });
        return true;
      }

      // #34 PATCH /api/reservations/:id
      m = /^\/api\/reservations\/([^/]+)$/.exec(pathname);
      if (method === 'PATCH' && m) {
        requireAnyPermission(req, ['action:pos_order', 'action:pos_checkout', 'admin:tables']);
        const resvId = parseEntityId(m[1], 'RESERVATION_NOT_FOUND', 'Không tìm thấy phiếu đặt bàn');
        const body = await readJsonBody(req);
        const nowIso = new Date().toISOString();

        const { updatedResv, assignedTableSummary, allTables } = db.tx(() => {
          const resv = db.getReservationById(resvId);
          if (!resv) {
            throw new ApiError(404, 'RESERVATION_NOT_FOUND', 'Không tìm thấy phiếu đặt bàn');
          }

          const patch = {};
          if (body.status !== undefined) {
            if (!['confirmed', 'cancelled', 'completed'].includes(body.status)) {
              throw new ApiError(400, 'INVALID_RESERVATION_STATUS', 'Trạng thái đặt bàn không hợp lệ');
            }
            patch.status = body.status;
          }
          if (body.note !== undefined) patch.note = String(body.note ?? '').trim();
          if (body.booking_date !== undefined) {
            if (!isValidIsoDate(body.booking_date)) {
              throw new ApiError(400, 'INVALID_BOOKING_DATE', 'Ngày đặt bàn không hợp lệ');
            }
            patch.booking_date = String(body.booking_date).trim();
          }
          if (body.booking_time !== undefined) {
            if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(String(body.booking_time).trim())) {
              throw new ApiError(400, 'INVALID_BOOKING_TIME', 'Giờ đặt bàn không hợp lệ');
            }
            patch.booking_time = String(body.booking_time).trim();
          }
          if (body.guest_count !== undefined) {
            const rawGc = toFiniteNumber(body.guest_count);
            const gc = Number.isFinite(rawGc) ? Math.round(rawGc) : NaN;
            if (!Number.isSafeInteger(gc) || gc < 1 || gc > 60) {
              throw new ApiError(400, 'INVALID_GUEST_COUNT', 'Số khách phải từ 1 đến 60');
            }
            patch.guest_count = gc;
          }

          let activeTableId = resv.table_id;
          const linkedOpenOrder = db.getOpenOrderByReservationId(resv.id);

          if (linkedOpenOrder != null) {
            if (patch.status === 'confirmed' || patch.status === 'cancelled') {
              throw new ApiError(
                409,
                'RESERVATION_HAS_OPEN_ORDER',
                'Khách đặt bàn đang có đơn gọi món chưa thanh toán — không thể huỷ hoặc đặt lại trạng thái phiếu đặt bàn'
              );
            }
            if (body.table_code !== undefined) {
              const rawCode = body.table_code === null ? '' : String(body.table_code).trim();
              if (!rawCode) {
                throw new ApiError(
                  409,
                  'RESERVATION_HAS_OPEN_ORDER',
                  'Khách đặt bàn đang có đơn gọi món chưa thanh toán — không thể bỏ gán bàn'
                );
              }
              const target = db.findTableByCode(rawCode);
              if (!target) {
                throw new ApiError(404, 'TABLE_NOT_FOUND', 'Không tìm thấy bàn');
              }
              const currentTableId = linkedOpenOrder.table_id ?? resv.table_id;
              if (target.id !== currentTableId) {
                throw new ApiError(
                  409,
                  'RESERVATION_HAS_OPEN_ORDER',
                  'Khách đặt bàn đang có đơn gọi món chưa thanh toán — vui lòng dùng chức năng Chuyển bàn trên POS'
                );
              }
            }
            activeTableId = linkedOpenOrder.table_id ?? resv.table_id;
            const savedWithOpenOrder = db.updateReservation(resv.id, patch);
            return {
              updatedResv: savedWithOpenOrder,
              assignedTableSummary: activeTableId ? db.getTableSummaryById(activeTableId) : null,
              allTables: db.getTablesWithSummary(),
            };
          }

          const effectiveStatus = patch.status || resv.status;
          if (effectiveStatus === 'checked_in' && body.table_code !== undefined) {
            throw new ApiError(
              409,
              'INVALID_RESERVATION_STATE',
              'Không thể đổi bàn trực tiếp cho phiếu đã nhận bàn'
            );
          }

          const releaseOwnedReservationTable = (tableId) => {
            if (tableId == null) return;
            const prevTbl = db.getTableById(tableId);
            if (prevTbl && prevTbl.active_reservation_id === resv.id) {
              if (
                prevTbl.active_order_id == null &&
                db.getOpenOrderByTableId(prevTbl.id) == null &&
                prevTbl.status !== 'occupied' &&
                prevTbl.status !== 'payment_requested'
              ) {
                db.updateTable(
                  prevTbl.id,
                  { status: 'empty', guest_count: 0, active_reservation_id: null },
                  nowIso
                );
              } else {
                db.updateTable(prevTbl.id, { active_reservation_id: null }, nowIso);
              }
            }
          };

          if (
            (patch.status === 'cancelled' || patch.status === 'completed') &&
            body.table_code === undefined
          ) {
            releaseOwnedReservationTable(resv.table_id);
            if (patch.status === 'cancelled') {
              patch.table_id = null;
              activeTableId = null;
            }
          } else if (body.table_code !== undefined) {
            const rawCode = body.table_code === null ? '' : String(body.table_code).trim();
            if (!rawCode || effectiveStatus === 'cancelled') {
              releaseOwnedReservationTable(resv.table_id);
              patch.table_id = null;
              activeTableId = null;
            } else {
              const target = db.findTableByCode(rawCode);
              if (!target) {
                throw new ApiError(404, 'TABLE_NOT_FOUND', 'Không tìm thấy bàn');
              }
              if (
                effectiveStatus === 'confirmed' &&
                (target.active_order_id != null ||
                  db.getOpenOrderByTableId(target.id) != null ||
                  target.status === 'occupied' ||
                  target.status === 'payment_requested' ||
                  (target.active_reservation_id != null &&
                    target.active_reservation_id !== resv.id) ||
                  (target.status === 'reserved' && target.active_reservation_id !== resv.id))
              ) {
                throw new ApiError(409, 'TABLE_OCCUPIED', `Bàn ${target.code} hiện không trống`);
              }

              releaseOwnedReservationTable(resv.table_id);
              patch.table_id = target.id;
              patch.zone = target.zone;
              activeTableId = target.id;

              if (effectiveStatus === 'confirmed') {
                db.updateTable(
                  target.id,
                  {
                    status: 'reserved',
                    guest_count: patch.guest_count || resv.guest_count,
                    active_reservation_id: resv.id,
                  },
                  nowIso
                );
              }
            }
          } else if (effectiveStatus === 'confirmed' && resv.table_id != null) {
            const t = db.getTableById(resv.table_id);
            const hasNoOpenOrder =
              t != null &&
              t.active_order_id == null &&
              db.getOpenOrderByTableId(t.id) == null &&
              t.status !== 'occupied' &&
              t.status !== 'payment_requested';
            if (t && t.active_reservation_id === resv.id && hasNoOpenOrder) {
              if (patch.guest_count !== undefined || t.status !== 'reserved') {
                db.updateTable(
                  t.id,
                  {
                    status: 'reserved',
                    guest_count: patch.guest_count || resv.guest_count,
                    active_reservation_id: resv.id,
                  },
                  nowIso
                );
              }
            } else if (t && t.status === 'empty' && hasNoOpenOrder && t.active_reservation_id == null) {
              db.updateTable(
                t.id,
                {
                  status: 'reserved',
                  guest_count: patch.guest_count || resv.guest_count,
                  active_reservation_id: resv.id,
                },
                nowIso
              );
              activeTableId = t.id;
            } else {
              patch.table_id = null;
              activeTableId = null;
            }
          }

          const saved = db.updateReservation(resv.id, patch);
          if (patch.status === 'cancelled' && resv.status !== 'cancelled') {
            auditForReq(req, {
              action: 'reservation.cancel',
              entity_type: 'reservation',
              entity_id: String(resv.id),
              detail: `Huỷ phiếu đặt bàn ${resv.customer_name || '#' + resv.id}`,
            }, nowIso);
          }
          return {
            updatedResv: saved,
            assignedTableSummary: activeTableId ? db.getTableSummaryById(activeTableId) : null,
            allTables: db.getTablesWithSummary(),
          };
        });

        broadcastEvents([
          { type: 'reservation:updated', payload: { reservation: updatedResv } },
          { type: 'tables:updated', payload: { tables: allTables } },
        ]);

        sendJson(res, 200, {
          ok: true,
          reservation: updatedResv,
          table: assignedTableSummary,
        });
        return true;
      }

      /* ====================================================================
         GROUP F: REVENUE ANALYTICS, INVOICE DETAIL & .XLSX EXPORT (#35 - #37)
         ==================================================================== */

      // #37 GET /api/admin/revenue/export.xlsx (STATIC BEFORE /api/admin/revenue)
      if (method === 'GET' && pathname === '/api/admin/revenue/export.xlsx') {
        const report = computeRevenueReport(db, url.searchParams, { forExport: true });
        const settings = db.getSettings();
        const allInvoices = db.queryAllInvoicesSummary();

        const xlsxBuf = xlsx.buildRevenueReportXlsx({
          restaurantName: settings.restaurant_name || 'NHÀ HÀNG HƯƠNG VIỆT',
          settings,
          period: report.period,
          range: report.range,
          businessDate: report.businessDate,
          kpis: report.kpis,
          series: report.series,
          dishSales: report.allDishSales,
          paymentBreakdown: report.paymentBreakdown,
          invoices: report.invoices,
          allInvoices,
        });

        const filename = xlsx.getSuggestedFilename(report);
        res.writeHead(200, {
          'Content-Type':
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Content-Length': xlsxBuf.length,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(xlsxBuf);
        return true;
      }

      // #35 GET /api/admin/revenue
      if (method === 'GET' && pathname === '/api/admin/revenue') {
        const report = computeRevenueReport(db, url.searchParams, { forExport: false });
        sendJson(res, 200, {
          ok: true,
          period: report.period,
          range: report.range,
          businessDate: report.businessDate,
          kpis: report.kpis,
          series: report.series,
          topDishes: report.topDishes,
          paymentBreakdown: report.paymentBreakdown,
          invoices: report.invoices,
        });
        return true;
      }

      // #36 GET /api/invoices/:id
      m = /^\/api\/invoices\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && m) {
        let idOrCode;
        try {
          idOrCode = decodeURIComponent(m[1]).trim();
        } catch (_) {
          throw new ApiError(400, 'INVALID_INVOICE_ID', 'Mã hoá đơn không hợp lệ');
        }
        const invoice = db.getHydratedInvoice(idOrCode);
        if (!invoice) {
          throw new ApiError(404, 'INVOICE_NOT_FOUND', 'Không tìm thấy hoá đơn');
        }
        sendJson(res, 200, { ok: true, invoice });
        return true;
      }

      /* ====================================================================
         GROUP G: WAVE-3 BACK-OFFICE & POS APIS
         (Invoices Ledger, Inventory, Staff, Customers, Promotions, Shifts, Modifiers)
         ==================================================================== */

      // GET /api/admin/invoices
      if (method === 'GET' && pathname === '/api/admin/invoices') {
        const q = String(url.searchParams.get('q') || '').trim();
        const methodFilter = String(url.searchParams.get('method') || '').trim();
        const statusFilter = String(url.searchParams.get('status') || '').trim();
        const limitRaw = url.searchParams.get('limit');
        const limit = limitRaw !== null && limitRaw !== '' ? toFiniteNumber(limitRaw) : 200;
        const { items, total } = db.listInvoicesFiltered({
          q,
          method: methodFilter,
          status: statusFilter,
          limit: Number.isFinite(limit) ? limit : 200,
        });
        sendJson(res, 200, { ok: true, items, invoices: items, total });
        return true;
      }

      // GET /api/admin/invoices/:id/adjustments
      m = /^\/api\/admin\/invoices\/([^/]+)\/adjustments$/.exec(pathname);
      if (method === 'GET' && m) {
        requireAnyPermission(req, ['action:pos_invoice_adjust', 'action:pos_checkout', 'admin:invoices']);
        const invoiceId = parseEntityId(m[1], 'INVOICE_NOT_FOUND', 'Không tìm thấy hoá đơn');
        const inv = db.getHydratedInvoice(invoiceId);
        if (!inv) throw new ApiError(404, 'INVOICE_NOT_FOUND', 'Không tìm thấy hoá đơn');
        const items = db.listInvoiceAdjustments({ invoice_id: invoiceId, limit: 100 });
        sendJson(res, 200, { ok: true, invoice: inv, items });
        return true;
      }

      // POST /api/admin/invoices/:id/adjust
      m = /^\/api\/admin\/invoices\/([^/]+)\/adjust$/.exec(pathname);
      if (method === 'POST' && m) {
        const me = requireAnyPermission(req, ['action:pos_invoice_adjust', 'action:pos_checkout', 'admin:invoices']);
        const invoiceId = parseEntityId(m[1], 'INVOICE_NOT_FOUND', 'Không tìm thấy hoá đơn');
        const body = await readJsonBody(req);
        const kind = String(body.kind || '').trim();
        if (!['discount_adjust', 'method_change', 'partial_refund', 'full_refund', 'void_paid'].includes(kind)) {
          throw new ApiError(400, 'INVALID_ADJUST_KIND', 'Loại điều chỉnh hoá đơn không hợp lệ');
        }
        const reason = String(body.reason || '').trim();
        if (reason.length < 3) {
          throw new ApiError(400, 'REASON_REQUIRED', 'Vui lòng nhập lý do điều chỉnh hoá đơn (ít nhất 3 ký tự)');
        }
        const authorizer = await requireManagerOverrideAsync(req, body.override_pin, 'Điều chỉnh/Hoàn tiền hoá đơn đã TT', 'action:pos_invoice_adjust', {
          overrideQrToken: body.override_qr_token || body.qr_token,
        });
        const nowIso = new Date().toISOString();

        const { updatedInvoice, adjustment, drawerEvent } = db.tx(() => {
          const inv = db.getHydratedInvoice(invoiceId);
          if (!inv) throw new ApiError(404, 'INVOICE_NOT_FOUND', 'Không tìm thấy hoá đơn');
          if (inv.status === 'voided') {
            throw new ApiError(409, 'INVOICE_ALREADY_VOIDED', 'Hoá đơn đã bị huỷ trước đó');
          }
          if (inv.status === 'refunded' && kind !== 'method_change') {
            throw new ApiError(409, 'INVOICE_ALREADY_REFUNDED', 'Hoá đơn đã hoàn tiền toàn bộ, không thể điều chỉnh lại');
          }
          const origTotal = Math.max(0, Math.round(Number(inv.grand_total) || 0));
          const prevAdjusted = inv.adjusted_total !== null && inv.adjusted_total !== undefined ? Math.round(Number(inv.adjusted_total)) : origTotal;
          const prevRefunded = Math.max(0, Math.round(Number(inv.refunded_total) || 0));
          const remaining = Math.max(0, origTotal - prevRefunded);
          const beforeMethod = String(inv.payment_method || 'cash');

          let afterTotal = prevAdjusted;
          let afterMethod = beforeMethod;
          let refundAmount = 0;
          let refundMethod = '';
          let nextStatus = inv.status || 'paid';
          let nextRefunded = prevRefunded;

          if (kind === 'discount_adjust') {
            let newTotal;
            if (body.new_total !== undefined && body.new_total !== null && body.new_total !== '') {
              newTotal = Math.round(toFiniteNumber(body.new_total));
            } else {
              const discType = body.discount_type === 'percent' ? 'percent' : 'amount';
              const discVal = Math.max(0, toFiniteNumber(body.discount_value) || 0);
              const totals = calcOrderTotals({
                items: [{ unit_price: inv.subtotal, qty: 1 }],
                discount_type: discType,
                discount_value: discVal,
                vat_rate: inv.vat_rate,
                service_rate: inv.service_rate,
              });
              newTotal = totals.grand_total;
            }
            if (!Number.isFinite(newTotal) || newTotal < 0 || newTotal > origTotal) {
              throw new ApiError(400, 'INVALID_NEW_TOTAL', 'Tổng tiền sau điều chỉnh phải từ 0đ đến tổng hoá đơn gốc');
            }
            afterTotal = newTotal;
            refundAmount = Math.max(0, prevAdjusted - afterTotal);
            if (refundAmount > remaining) refundAmount = remaining;
            refundMethod = refundAmount > 0 ? (['cash', 'transfer', 'card'].includes(body.refund_method) ? body.refund_method : beforeMethod) : '';
            nextRefunded = prevRefunded + refundAmount;
            nextStatus = 'adjusted';
          } else if (kind === 'method_change') {
            const nm = String(body.new_method || '').trim().toLowerCase();
            if (!['cash', 'transfer', 'card'].includes(nm)) {
              throw new ApiError(400, 'INVALID_PAYMENT_METHOD', 'Phương thức thanh toán mới không hợp lệ');
            }
            if (nm === beforeMethod) {
              throw new ApiError(400, 'NO_CHANGE', 'Phương thức thanh toán mới trùng phương thức cũ');
            }
            afterMethod = nm;
            nextStatus = inv.status === 'paid' ? 'adjusted' : inv.status;
          } else if (kind === 'partial_refund') {
            const amt = Math.round(toFiniteNumber(body.refund_amount));
            if (!Number.isFinite(amt) || amt <= 0 || amt > remaining) {
              throw new ApiError(400, 'INVALID_REFUND_AMOUNT', `Số tiền hoàn phải từ 1đ đến ${remaining.toLocaleString('vi-VN')}đ`);
            }
            refundAmount = amt;
            refundMethod = ['cash', 'transfer', 'card'].includes(body.refund_method) ? body.refund_method : beforeMethod;
            nextRefunded = prevRefunded + refundAmount;
            afterTotal = Math.max(0, origTotal - nextRefunded);
            nextStatus = nextRefunded >= origTotal ? 'refunded' : 'adjusted';
          } else if (kind === 'full_refund') {
            if (remaining <= 0) throw new ApiError(409, 'NOTHING_TO_REFUND', 'Hoá đơn đã hoàn hết số tiền');
            refundAmount = remaining;
            refundMethod = ['cash', 'transfer', 'card'].includes(body.refund_method) ? body.refund_method : beforeMethod;
            nextRefunded = origTotal;
            afterTotal = 0;
            nextStatus = 'refunded';
          } else if (kind === 'void_paid') {
            refundAmount = remaining;
            refundMethod = remaining > 0 ? (['cash', 'transfer', 'card'].includes(body.refund_method) ? body.refund_method : beforeMethod) : '';
            nextRefunded = origTotal;
            afterTotal = 0;
            nextStatus = 'voided';
          }

          const curShift = db.listShifts().current;
          const adj = db.insertInvoiceAdjustment({
            invoice_id: inv.id,
            order_id: inv.order_id,
            order_code: '',
            shift_id: curShift ? curShift.id : null,
            kind,
            before_total: prevAdjusted,
            after_total: afterTotal,
            delta_amount: afterTotal - prevAdjusted,
            before_method: beforeMethod,
            after_method: afterMethod,
            refund_amount: refundAmount,
            refund_method: refundMethod,
            reason,
            actor_id: me.id,
            actor_code: me.staff_code,
            actor_name: me.name,
            authorizer_id: authorizer.id,
            authorizer_name: `${authorizer.staff_code} · ${authorizer.name}`,
          }, nowIso);

          const updated = db.updateInvoiceAdjustmentFields(inv.id, {
            status: nextStatus,
            payment_method: afterMethod,
            adjusted_total: afterTotal,
            refunded_total: nextRefunded,
          });

          let dEv = null;
          if (refundMethod === 'cash' && refundAmount > 0 && typeof db.insertDrawerEvent === 'function') {
            const w6s = formatStoreSettings(db.getSettings());
            const pulse = drawerMod ? drawerMod.buildEscPosKickPulse({ pin: w6s.drawer_pin }) : { hex: '1B 70 00 19 FA' };
            dEv = db.insertDrawerEvent({
              shift_id: curShift ? curShift.id : null,
              kind: 'cash_refund',
              reason: `Hoàn tiền mặt ${inv.invoice_code}: ${refundAmount.toLocaleString('vi-VN')}đ (${reason})`,
              staff_id: me.id,
              staff_code: me.staff_code,
              staff_name: me.name,
              authorizer_id: authorizer.id,
              authorizer_name: `${authorizer.staff_code} · ${authorizer.name}`,
              hardware_mode: w6s.drawer_mode,
              escpos_hex: pulse.hex,
              dispatched: 0,
            }, nowIso);
          }

          auditForReq(req, {
            _authorizer: authorizer,
            action: `invoice.${kind}`,
            entity_type: 'invoice',
            entity_id: String(inv.id),
            detail: `${inv.invoice_code}: ${kind} (${prevAdjusted.toLocaleString('vi-VN')}đ → ${afterTotal.toLocaleString('vi-VN')}đ${refundAmount > 0 ? `, hoàn ${refundAmount.toLocaleString('vi-VN')}đ ${refundMethod}` : ''}${afterMethod !== beforeMethod ? `, ${beforeMethod}→${afterMethod}` : ''}) · ${reason}`,
          }, nowIso);

          return { updatedInvoice: updated, adjustment: adj, drawerEvent: dEv };
        });

        broadcastEvents([
          { type: 'invoices:updated', payload: { action: 'adjusted', invoice: updatedInvoice, adjustment } },
          { type: 'shifts:updated', payload: { action: 'invoice_adjusted', adjustment, drawerEvent } },
        ]);
        sendJson(res, 200, { ok: true, invoice: updatedInvoice, adjustment, drawerEvent });
        return true;
      }

      // --- INVENTORY & LOGS ---
      // GET /api/admin/inventory & POST /api/admin/inventory
      if (pathname === '/api/admin/inventory' && method === 'GET') {
        const lowStockOnly = url.searchParams.get('low_stock') === '1';
        const includeInactive = url.searchParams.get('all') === '1';
        const category = String(url.searchParams.get('category') || '').trim();
        const q = String(url.searchParams.get('q') || '').trim();
        const { items, summary } = db.listIngredients({ includeInactive, lowStockOnly, category, q });
        const logs = db.listInventoryLogs(50);
        sendJson(res, 200, { ok: true, items, logs, summary });
        return true;
      }

      if (pathname === '/api/admin/inventory' && method === 'POST') {
        const body = await readJsonBody(req);
        const name = String(body.name ?? '').trim();
        if (!name) throw new ApiError(400, 'INVALID_NAME', 'Tên nguyên liệu không được để trống');
        const stock_qty = body.stock_qty !== undefined ? toFiniteNumber(body.stock_qty) : 0;
        const min_qty = body.min_qty !== undefined ? toFiniteNumber(body.min_qty) : 0;
        const unit_cost = body.unit_cost !== undefined ? toFiniteNumber(body.unit_cost) : 0;
        if (!Number.isFinite(stock_qty) || stock_qty < 0 || !Number.isFinite(min_qty) || min_qty < 0 || !Number.isFinite(unit_cost) || unit_cost < 0) {
          throw new ApiError(400, 'INVALID_NUMBER', 'Số lượng tồn, định mức và đơn giá phải >= 0');
        }
        const nowIso = new Date().toISOString();
        const item = db.tx(() => {
          const created = db.insertIngredient(
            {
              name,
              category: body.category || 'Nguyên liệu chính',
              unit: body.unit || 'kg',
              stock_qty,
              min_qty,
              unit_cost,
              supplier: body.supplier || '',
              active: 1,
            },
            nowIso
          );
          if (stock_qty > 0) {
            db.insertInventoryLog(
              { ingredient_id: created.id, delta_qty: stock_qty, reason: 'import', note: 'Khởi tạo tồn kho' },
              nowIso
            );
          }
          return created;
        });
        broadcastEvents([{ type: 'inventory:updated', payload: { action: 'created', item } }]);
        sendJson(res, 201, { ok: true, item });
        return true;
      }

      // POST /api/admin/inventory/:id/adjust
      m = /^\/api\/admin\/inventory\/([^/]+)\/adjust$/.exec(pathname);
      if (m && method === 'POST') {
        const ingId = parseEntityId(m[1], 'INGREDIENT_NOT_FOUND', 'Không tìm thấy nguyên liệu');
        const body = await readJsonBody(req);
        const reason = String(body.reason || 'import').trim().toLowerCase();
        if (!['import', 'usage', 'waste', 'adjust'].includes(reason)) {
          throw new ApiError(400, 'INVALID_REASON', 'Lý do điều chỉnh phải là import, usage, waste hoặc adjust');
        }
        const nowIso = new Date().toISOString();
        const { item, log } = db.tx(() => {
          const existing = db.getIngredientById(ingId);
          if (!existing) throw new ApiError(404, 'INGREDIENT_NOT_FOUND', 'Không tìm thấy nguyên liệu');

          let deltaQty;
          if (body.new_stock_qty !== undefined && body.new_stock_qty !== null && body.new_stock_qty !== '') {
            const target = toFiniteNumber(body.new_stock_qty);
            if (!Number.isFinite(target) || target < 0) {
              throw new ApiError(400, 'INVALID_QTY', 'Số lượng kiểm kê mới phải >= 0');
            }
            deltaQty = Math.round((target - existing.stock_qty) * 100) / 100;
          } else {
            const rawDelta = toFiniteNumber(body.delta_qty);
            if (!Number.isFinite(rawDelta) || rawDelta === 0) {
              throw new ApiError(400, 'INVALID_QTY', 'Số lượng điều chỉnh phải khác 0');
            }
            if ((reason === 'usage' || reason === 'waste') && rawDelta > 0) {
              deltaQty = -Math.round(rawDelta * 100) / 100;
            } else if (reason === 'import' && rawDelta < 0) {
              deltaQty = Math.abs(Math.round(rawDelta * 100) / 100);
            } else {
              deltaQty = Math.round(rawDelta * 100) / 100;
            }
          }

          const nextStock = Math.max(0, Math.round((existing.stock_qty + deltaQty) * 100) / 100);
          const actualDelta = Math.round((nextStock - existing.stock_qty) * 100) / 100;
          const updated = db.updateIngredient(ingId, { stock_qty: nextStock }, nowIso);
          const createdLog = db.insertInventoryLog(
            {
              ingredient_id: ingId,
              delta_qty: actualDelta,
              reason,
              note: String(body.note || '').trim(),
            },
            nowIso
          );
          auditForReq(req, {
            actor: 'Quản lý',
            action: 'inventory.adjust',
            entity_type: 'ingredient',
            entity_id: String(ingId),
            detail: `${reason === 'import' ? 'Nhập kho' : reason === 'usage' ? 'Xuất bếp' : reason === 'waste' ? 'Hao hụt' : 'Kiểm kê'} ${existing.name} (${actualDelta > 0 ? '+' : ''}${actualDelta} ${existing.unit})`,
          }, nowIso);
          return { item: updated, log: createdLog };
        });
        broadcastEvents([{ type: 'inventory:updated', payload: { action: 'adjusted', item, log } }]);
        sendJson(res, 200, { ok: true, item, log });
        return true;
      }

      // PATCH /api/admin/inventory/:id & DELETE /api/admin/inventory/:id
      m = /^\/api\/admin\/inventory\/([^/]+)$/.exec(pathname);
      if (m && (method === 'PATCH' || method === 'DELETE')) {
        const ingId = parseEntityId(m[1], 'INGREDIENT_NOT_FOUND', 'Không tìm thấy nguyên liệu');
        const nowIso = new Date().toISOString();
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const patch = {};
          if (body.name !== undefined) {
            const nm = String(body.name ?? '').trim();
            if (!nm) throw new ApiError(400, 'INVALID_NAME', 'Tên nguyên liệu không được để trống');
            patch.name = nm;
          }
          for (const k of ['category', 'unit', 'supplier']) {
            if (body[k] !== undefined) patch[k] = String(body[k] ?? '').trim();
          }
          for (const k of ['stock_qty', 'min_qty', 'unit_cost']) {
            if (body[k] !== undefined) {
              const v = toFiniteNumber(body[k]);
              if (!Number.isFinite(v) || v < 0) throw new ApiError(400, 'INVALID_NUMBER', `Giá trị ${k} phải >= 0`);
              patch[k] = v;
            }
          }
          if (body.active !== undefined) patch.active = body.active ? 1 : 0;
          const item = db.tx(() => {
            if (!db.getIngredientById(ingId)) throw new ApiError(404, 'INGREDIENT_NOT_FOUND', 'Không tìm thấy nguyên liệu');
            return db.updateIngredient(ingId, patch, nowIso);
          });
          broadcastEvents([{ type: 'inventory:updated', payload: { action: 'updated', item } }]);
          sendJson(res, 200, { ok: true, item });
          return true;
        }
        const item = db.tx(() => {
          if (!db.getIngredientById(ingId)) throw new ApiError(404, 'INGREDIENT_NOT_FOUND', 'Không tìm thấy nguyên liệu');
          return db.updateIngredient(ingId, { active: 0 }, nowIso);
        });
        broadcastEvents([{ type: 'inventory:updated', payload: { action: 'deleted', item } }]);
        sendJson(res, 200, { ok: true, item });
        return true;
      }

      // --- STAFF ---
      const VALID_ROLES = new Set(['owner', 'manager', 'cashier', 'chef', 'kitchen', 'hall']);
      const VALID_SHIFTS = new Set(['morning', 'afternoon', 'evening', 'full']);
      if (pathname === '/api/admin/staff' && method === 'GET') {
        const { items, summary } = db.listStaff({
          role: String(url.searchParams.get('role') || ''),
          active: String(url.searchParams.get('active') || ''),
          q: String(url.searchParams.get('q') || ''),
        });
        sendJson(res, 200, { ok: true, items, summary });
        return true;
      }

      if (pathname === '/api/admin/staff' && method === 'POST') {
        const me = requireAuth(req);
        const body = await readJsonBody(req);
        const name = String(body.name ?? '').trim();
        if (!name) throw new ApiError(400, 'INVALID_NAME', 'Họ tên nhân viên không được để trống');
        const role = String(body.role || 'hall').trim().toLowerCase();
        if (!VALID_ROLES.has(role)) throw new ApiError(400, 'INVALID_ROLE', 'Vai trò nhân viên không hợp lệ');
        if (role === 'owner' && !isOwner(me)) {
          throw new ApiError(403, 'OWNER_ONLY', 'Chỉ Chủ quán (owner) mới được tạo tài khoản Chủ quán');
        }
        const shift = String(body.shift || 'morning').trim().toLowerCase();
        if (!VALID_SHIFTS.has(shift)) throw new ApiError(400, 'INVALID_SHIFT', 'Ca làm việc không hợp lệ');
        const rawCode = String(body.staff_code ?? '').trim().toUpperCase();
        if (rawCode && !/^[A-Z0-9_-]{2,16}$/.test(rawCode)) {
          throw new ApiError(400, 'INVALID_STAFF_CODE', 'Mã nhân viên chỉ gồm chữ in hoa, số, gạch ngang/dưới');
        }
        const rawPin = body.pin !== undefined && body.pin !== null && String(body.pin).trim() !== ''
          ? String(body.pin).trim()
          : '';
        if (rawPin && !isValidPin(rawPin)) {
          throw new ApiError(400, 'INVALID_PIN_FORMAT', 'Mã PIN phải gồm 4 đến 8 chữ số');
        }
        let generatedPin = null;
        let effectivePin = rawPin;
        if (!effectivePin) {
          if (body.auto_pin === true) {
            generatedPin = String(crypto.randomInt(100000, 1000000));
            effectivePin = generatedPin;
          } else {
            throw new ApiError(400, 'PIN_REQUIRED', 'Vui lòng nhập mã PIN (4–8 chữ số) hoặc bật auto_pin: true để sinh PIN ngẫu nhiên');
          }
        }
        const hashedNew = await hashPinAsync(effectivePin);
        const nowIso = new Date().toISOString();
        const item = db.tx(() => {
          const staff_code = rawCode || db.nextStaffCode();
          if (db.getStaffAuthByCode(staff_code)) {
            throw new ApiError(409, 'DUPLICATE_STAFF_CODE', `Mã nhân viên "${staff_code}" đã tồn tại`);
          }
          const created = db.insertStaff(
            {
              staff_code,
              name,
              role,
              phone: String(body.phone || '').trim(),
              shift,
              salary_note: String(body.salary_note || '').trim(),
              pin_hash: hashedNew.hash,
              pin_salt: hashedNew.salt,
              must_change_pin: 1,
              active: body.active === undefined ? 1 : body.active ? 1 : 0,
            },
            nowIso
          );
          auditForReq(req, {
            action: 'staff.create',
            entity_type: 'staff',
            entity_id: String(created.id),
            detail: `Thêm nhân viên ${created.staff_code} · ${created.name} (${created.role})`,
          }, nowIso);
          return created;
        });
        sendJson(res, 201, {
          ok: true,
          item,
          ...(generatedPin ? { temporary_pin: generatedPin } : {}),
        });
        return true;
      }

      m = /^\/api\/admin\/staff\/([^/]+)$/.exec(pathname);
      if (m && (method === 'PATCH' || method === 'DELETE')) {
        const me = requireAuth(req);
        const staffId = parseEntityId(m[1], 'STAFF_NOT_FOUND', 'Không tìm thấy nhân viên');
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const patch = {};
          if (body.staff_code !== undefined) {
            const sc = String(body.staff_code ?? '').trim().toUpperCase();
            if (!/^[A-Z0-9_-]{2,16}$/.test(sc)) throw new ApiError(400, 'INVALID_STAFF_CODE', 'Mã nhân viên không hợp lệ');
            patch.staff_code = sc;
          }
          if (body.name !== undefined) {
            const nm = String(body.name ?? '').trim();
            if (!nm) throw new ApiError(400, 'INVALID_NAME', 'Họ tên nhân viên không được để trống');
            patch.name = nm;
          }
          if (body.role !== undefined) {
            const r = String(body.role).trim().toLowerCase();
            if (!VALID_ROLES.has(r)) throw new ApiError(400, 'INVALID_ROLE', 'Vai trò nhân viên không hợp lệ');
            if (r === 'owner' && !isOwner(me)) {
              throw new ApiError(403, 'OWNER_ONLY', 'Chỉ Chủ quán (owner) mới được gán vai trò Chủ quán');
            }
            patch.role = r;
          }
          if (body.shift !== undefined) {
            const sh = String(body.shift).trim().toLowerCase();
            if (!VALID_SHIFTS.has(sh)) throw new ApiError(400, 'INVALID_SHIFT', 'Ca làm việc không hợp lệ');
            patch.shift = sh;
          }
          if (body.phone !== undefined) patch.phone = String(body.phone ?? '').trim();
          if (body.salary_note !== undefined) patch.salary_note = String(body.salary_note ?? '').trim();
          if (body.active !== undefined) patch.active = body.active ? 1 : 0;
          let resetPinHash = null;
          if (body.pin !== undefined && body.pin !== null && String(body.pin).trim() !== '') {
            const p = String(body.pin).trim();
            if (!isValidPin(p)) throw new ApiError(400, 'INVALID_PIN_FORMAT', 'Mã PIN phải gồm 4 đến 8 chữ số');
            resetPinHash = await hashPinAsync(p);
          }
          const nowIso = new Date().toISOString();
          const item = db.tx(() => {
            const existing = db.getStaffById(staffId);
            if (!existing) throw new ApiError(404, 'STAFF_NOT_FOUND', 'Không tìm thấy nhân viên');
            if (isOwner(existing) && !isOwner(me)) {
              throw new ApiError(403, 'OWNER_PROTECTED', 'Không thể sửa, tạm nghỉ hoặc đặt lại PIN của tài khoản Chủ quán');
            }
            if (isOwner(existing) && patch.role && patch.role !== 'owner') {
              throw new ApiError(403, 'OWNER_PROTECTED', 'Không thể hạ quyền tài khoản Chủ quán');
            }
            if (isOwner(existing) && patch.active === 0) {
              throw new ApiError(403, 'OWNER_PROTECTED', 'Không thể tạm nghỉ tài khoản Chủ quán');
            }
            if (patch.staff_code && patch.staff_code !== existing.staff_code) {
              const dup = db.getStaffAuthByCode(patch.staff_code);
              if (dup && dup.id !== staffId) throw new ApiError(409, 'DUPLICATE_STAFF_CODE', `Mã nhân viên "${patch.staff_code}" đã tồn tại`);
            }
            let upd = Object.keys(patch).length ? db.updateStaff(staffId, patch, nowIso) : existing;
            if (resetPinHash) {
              if (!isOwner(me) && !staffCan(me, 'action:staff_reset_pin')) {
                throw new ApiError(403, 'FORBIDDEN', 'Bạn không có quyền đặt lại PIN nhân viên');
              }
              upd = db.updateStaffPin(staffId, { pin_hash: resetPinHash.hash, pin_salt: resetPinHash.salt, must_change_pin: 1 }, nowIso);
              db.revokeAllSessionsForStaff(staffId, nowIso);
              auditForReq(req, {
                action: 'staff.pin_reset',
                entity_type: 'staff',
                entity_id: String(staffId),
                detail: `Đặt lại PIN cho ${upd.staff_code} · ${upd.name} (buộc đổi PIN & thu hồi phiên)`,
              }, nowIso);
            }
            if (patch.active === 0) {
              db.revokeAllSessionsForStaff(staffId, nowIso);
            }
            return upd;
          });
          if ((resetPinHash || patch.active === 0) && typeof wsHub.disconnectByStaffId === 'function') {
            wsHub.disconnectByStaffId(staffId, {
              payload: {
                scope: patch.active === 0 ? 'staff_deactivated' : 'staff_pin_reset',
                staff_id: staffId,
              },
            });
          }
          sendJson(res, 200, { ok: true, item });
          return true;
        }
        const okDel = db.tx(() => {
          const existing = db.getStaffById(staffId);
          if (!existing) throw new ApiError(404, 'STAFF_NOT_FOUND', 'Không tìm thấy nhân viên');
          if (isOwner(existing)) {
            throw new ApiError(403, 'OWNER_PROTECTED', 'Không thể xoá tài khoản Chủ quán');
          }
          db.revokeAllSessionsForStaff(staffId, new Date().toISOString());
          const ok = db.deleteStaff(staffId);
          auditForReq(req, {
            action: 'staff.delete',
            entity_type: 'staff',
            entity_id: String(staffId),
            detail: `Xoá nhân viên ${existing.staff_code} · ${existing.name}`,
          });
          return ok;
        });
        if (okDel && typeof wsHub.disconnectByStaffId === 'function') {
          wsHub.disconnectByStaffId(staffId, {
            payload: { scope: 'staff_deleted', staff_id: staffId },
          });
        }
        sendJson(res, 200, { ok: okDel, deletedId: staffId });
        return true;
      }

      // --- CUSTOMERS ---
      const VALID_TIERS = new Set(['regular', 'silver', 'gold', 'vip']);
      if (pathname === '/api/admin/customers' && method === 'GET') {
        const { items, summary } = db.listCustomers({
          tier: String(url.searchParams.get('tier') || ''),
          q: String(url.searchParams.get('q') || ''),
        });
        sendJson(res, 200, { ok: true, items, summary });
        return true;
      }

      if (pathname === '/api/admin/customers' && method === 'POST') {
        const body = await readJsonBody(req);
        const name = String(body.name ?? '').trim();
        if (!name) throw new ApiError(400, 'INVALID_NAME', 'Tên khách hàng không được để trống');
        const tier = String(body.tier || 'regular').trim().toLowerCase();
        if (!VALID_TIERS.has(tier)) throw new ApiError(400, 'INVALID_TIER', 'Hạng thành viên không hợp lệ');
        const visits = body.visits !== undefined ? Math.max(0, Math.round(toFiniteNumber(body.visits) || 0)) : 0;
        const total_spent = body.total_spent !== undefined ? Math.max(0, Math.round(toFiniteNumber(body.total_spent) || 0)) : 0;
        const points = body.points !== undefined ? Math.max(0, Math.round(toFiniteNumber(body.points) || 0)) : Math.floor(total_spent / 10000);
        const item = db.tx(() =>
          db.insertCustomer(
            {
              name,
              phone: String(body.phone || '').trim(),
              visits,
              total_spent,
              points,
              tier,
              favorite_dish: String(body.favorite_dish || '').trim(),
              notes: String(body.notes || '').trim(),
            },
            new Date().toISOString()
          )
        );
        sendJson(res, 201, { ok: true, item });
        return true;
      }

      m = /^\/api\/admin\/customers\/([^/]+)$/.exec(pathname);
      if (m && (method === 'PATCH' || method === 'DELETE')) {
        const custId = parseEntityId(m[1], 'CUSTOMER_NOT_FOUND', 'Không tìm thấy khách hàng');
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const patch = {};
          if (body.name !== undefined) {
            const nm = String(body.name ?? '').trim();
            if (!nm) throw new ApiError(400, 'INVALID_NAME', 'Tên khách hàng không được để trống');
            patch.name = nm;
          }
          if (body.tier !== undefined) {
            const t = String(body.tier).trim().toLowerCase();
            if (!VALID_TIERS.has(t)) throw new ApiError(400, 'INVALID_TIER', 'Hạng thành viên không hợp lệ');
            patch.tier = t;
          }
          for (const k of ['phone', 'favorite_dish', 'notes']) {
            if (body[k] !== undefined) patch[k] = String(body[k] ?? '').trim();
          }
          for (const k of ['visits', 'total_spent', 'points']) {
            if (body[k] !== undefined) {
              const v = toFiniteNumber(body[k]);
              if (!Number.isFinite(v) || v < 0) throw new ApiError(400, 'INVALID_NUMBER', `Giá trị ${k} phải >= 0`);
              patch[k] = v;
            }
          }
          const item = db.tx(() => {
            if (!db.getCustomerById(custId)) throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Không tìm thấy khách hàng');
            return db.updateCustomer(custId, patch, new Date().toISOString());
          });
          sendJson(res, 200, { ok: true, item });
          return true;
        }
        const okDel = db.tx(() => {
          if (!db.getCustomerById(custId)) throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Không tìm thấy khách hàng');
          return db.deleteCustomer(custId);
        });
        sendJson(res, 200, { ok: okDel, deletedId: custId });
        return true;
      }

      // --- PROMOTIONS / VOUCHERS ---
      if (pathname === '/api/promotions' && method === 'GET') {
        const clock = getBusinessClock(new Date());
        const items = db.listPromotions({ activeOnly: url.searchParams.get('all') !== '1', todayDate: clock.business_date });
        sendJson(res, 200, { ok: true, items });
        return true;
      }

      if (pathname === '/api/admin/promotions' && method === 'GET') {
        sendJson(res, 200, { ok: true, items: db.listPromotions({ activeOnly: false }) });
        return true;
      }

      if (pathname === '/api/admin/promotions' && method === 'POST') {
        const body = await readJsonBody(req);
        const code = String(body.code ?? '').trim().toUpperCase();
        const name = String(body.name ?? '').trim();
        if (!code || !/^[A-Z0-9_-]{2,32}$/.test(code)) {
          throw new ApiError(400, 'INVALID_CODE', 'Mã voucher chỉ gồm chữ in hoa, số, gạch ngang/dưới (2–32 ký tự)');
        }
        if (!name) throw new ApiError(400, 'INVALID_NAME', 'Tên chương trình khuyến mãi không được để trống');
        const type = body.type === 'fixed' ? 'fixed' : 'percent';
        const rawVal = toFiniteNumber(body.value);
        if (!Number.isFinite(rawVal) || rawVal <= 0) throw new ApiError(400, 'INVALID_VALUE', 'Giá trị giảm phải > 0');
        if (type === 'percent' && rawVal > 100) throw new ApiError(400, 'INVALID_VALUE', 'Phần trăm giảm tối đa 100%');
        const min_order = body.min_order !== undefined ? Math.max(0, Math.round(toFiniteNumber(body.min_order) || 0)) : 0;
        const max_discount =
          body.max_discount !== undefined && body.max_discount !== null && body.max_discount !== ''
            ? Math.max(0, Math.round(toFiniteNumber(body.max_discount) || 0))
            : null;
        const expires_at = body.expires_at ? String(body.expires_at).trim() : null;
        if (expires_at && !isValidIsoDate(expires_at)) {
          throw new ApiError(400, 'INVALID_DATE', 'Ngày hết hạn không hợp lệ (YYYY-MM-DD)');
        }
        const item = db.tx(() => {
          if (db.findPromotionByCode(code)) {
            throw new ApiError(409, 'DUPLICATE_PROMO_CODE', `Mã voucher "${code}" đã tồn tại`);
          }
          return db.insertPromotion(
            {
              code,
              name,
              type,
              value: Math.round(rawVal),
              min_order,
              max_discount,
              expires_at,
              active: body.active === undefined ? 1 : body.active ? 1 : 0,
            },
            new Date().toISOString()
          );
        });
        broadcastEvents([{ type: 'promotions:updated', payload: { action: 'created', item } }]);
        sendJson(res, 201, { ok: true, item });
        return true;
      }

      m = /^\/api\/admin\/promotions\/([^/]+)$/.exec(pathname);
      if (m && (method === 'PATCH' || method === 'DELETE')) {
        const promoId = parseEntityId(m[1], 'PROMO_NOT_FOUND', 'Không tìm thấy mã khuyến mãi');
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const patch = {};
          if (body.code !== undefined) {
            const c = String(body.code ?? '').trim().toUpperCase();
            if (!/^[A-Z0-9_-]{2,32}$/.test(c)) throw new ApiError(400, 'INVALID_CODE', 'Mã voucher không hợp lệ');
            patch.code = c;
          }
          if (body.name !== undefined) {
            const nm = String(body.name ?? '').trim();
            if (!nm) throw new ApiError(400, 'INVALID_NAME', 'Tên khuyến mãi không được để trống');
            patch.name = nm;
          }
          if (body.type !== undefined) patch.type = body.type === 'fixed' ? 'fixed' : 'percent';
          if (body.value !== undefined) {
            const v = toFiniteNumber(body.value);
            if (!Number.isFinite(v) || v <= 0) throw new ApiError(400, 'INVALID_VALUE', 'Giá trị giảm phải > 0');
            patch.value = Math.round(v);
          }
          if (body.min_order !== undefined) patch.min_order = Math.max(0, Math.round(toFiniteNumber(body.min_order) || 0));
          if (body.max_discount !== undefined) {
            patch.max_discount =
              body.max_discount === null || body.max_discount === ''
                ? null
                : Math.max(0, Math.round(toFiniteNumber(body.max_discount) || 0));
          }
          if (body.expires_at !== undefined) {
            const exp = body.expires_at ? String(body.expires_at).trim() : null;
            if (exp && !isValidIsoDate(exp)) throw new ApiError(400, 'INVALID_DATE', 'Ngày hết hạn không hợp lệ');
            patch.expires_at = exp;
          }
          if (body.active !== undefined) patch.active = body.active ? 1 : 0;
          const item = db.tx(() => {
            const existing = db.getPromotionById(promoId);
            if (!existing) throw new ApiError(404, 'PROMO_NOT_FOUND', 'Không tìm thấy mã khuyến mãi');
            if (patch.code && patch.code !== existing.code) {
              const dup = db.findPromotionByCode(patch.code);
              if (dup && dup.id !== promoId) throw new ApiError(409, 'DUPLICATE_PROMO_CODE', `Mã voucher "${patch.code}" đã tồn tại`);
            }
            const nextType = patch.type || existing.type;
            const nextVal = patch.value !== undefined ? patch.value : existing.value;
            if (nextType === 'percent' && nextVal > 100) throw new ApiError(400, 'INVALID_VALUE', 'Phần trăm giảm tối đa 100%');
            return db.updatePromotion(promoId, patch, new Date().toISOString());
          });
          broadcastEvents([{ type: 'promotions:updated', payload: { action: 'updated', item } }]);
          sendJson(res, 200, { ok: true, item });
          return true;
        }
        const okDel = db.tx(() => {
          if (!db.getPromotionById(promoId)) throw new ApiError(404, 'PROMO_NOT_FOUND', 'Không tìm thấy mã khuyến mãi');
          return db.deletePromotion(promoId);
        });
        broadcastEvents([{ type: 'promotions:updated', payload: { action: 'deleted', deletedId: promoId } }]);
        sendJson(res, 200, { ok: okDel, deletedId: promoId });
        return true;
      }

      // --- SHIFTS (CASHIER Z-REPORT) ---
      if (pathname === '/api/admin/shifts' && method === 'GET') {
        const { current, history } = db.listShifts();
        const liveSummary = db.computeShiftLiveSummary(current);
        sendJson(res, 200, { ok: true, current, history, liveSummary });
        return true;
      }

      if (pathname === '/api/admin/shifts/open' && method === 'POST') {
        const me = requirePermission(req, 'action:shift_open_close');
        const body = await readJsonBody(req);
        const denoms = body.denominations && typeof body.denominations === 'object' ? body.denominations : null;
        const denomTotal = denoms && drawerMod ? drawerMod.sumDenominations(denoms) : null;
        const rawOpening = body.opening_cash !== undefined && body.opening_cash !== '' && body.opening_cash !== null
          ? toFiniteNumber(body.opening_cash)
          : denomTotal !== null
          ? denomTotal
          : 0;
        if (!Number.isFinite(rawOpening) || rawOpening < 0) {
          throw new ApiError(400, 'INVALID_CASH', 'Tiền đầu ca phải >= 0');
        }
        const openingCash = Math.round(rawOpening);
        const shift_label = String(body.shift_label || 'Ca hiện tại').trim() || 'Ca hiện tại';
        const note = String(body.note || '').trim();
        const w6s = formatStoreSettings(db.getSettings());
        const pulse = drawerMod ? drawerMod.buildEscPosKickPulse({ pin: w6s.drawer_pin }) : { hex: '1B 70 00 19 FA' };
        const shift = db.tx(() => {
          const { current } = db.listShifts();
          if (current) throw new ApiError(409, 'SHIFT_ALREADY_OPEN', 'Đang có ca thu ngân mở — vui lòng chốt ca hiện tại trước khi mở ca mới');
          const openedAt = new Date().toISOString();
          const created = db.insertShift({
            staff_id: me.id,
            staff_code: me.staff_code,
            cashier_name: me.name,
            shift_label,
            opening_cash: openingCash,
            opening_denominations: denoms || {},
            expected_cash: openingCash,
            status: 'open',
            note,
            opened_at: openedAt,
          });
          if (typeof db.insertDrawerEvent === 'function') {
            db.insertDrawerEvent({
              shift_id: created.id,
              kind: 'open_shift',
              reason: `Mở ${shift_label} (${openingCash.toLocaleString('vi-VN')}đ)`,
              staff_id: me.id,
              staff_code: me.staff_code,
              staff_name: me.name,
              hardware_mode: w6s.drawer_mode,
              escpos_hex: pulse.hex,
              dispatched: 0,
            }, openedAt);
          }
          auditForReq(req, {
            action: 'shift.open',
            entity_type: 'shift',
            entity_id: String(created.id),
            detail: `Mở ${shift_label} — Tiền đầu ca ${openingCash.toLocaleString('vi-VN')}đ`,
          }, openedAt);
          return created;
        });
        const liveSummary = db.computeShiftLiveSummary(shift);
        broadcastEvents([{ type: 'shifts:updated', payload: { action: 'opened', shift, liveSummary } }]);
        sendJson(res, 201, { ok: true, shift, liveSummary });
        return true;
      }

      if (pathname === '/api/admin/shifts/close' && method === 'POST') {
        const me = requirePermission(req, 'action:shift_open_close');
        const body = await readJsonBody(req);
        const denoms =
          body.denominations && typeof body.denominations === 'object'
            ? drawerMod && typeof drawerMod.normalizeDenominations === 'function'
              ? drawerMod.normalizeDenominations(body.denominations)
              : body.denominations
            : null;
        const denomTotal = denoms && drawerMod ? drawerMod.sumDenominations(denoms) : null;
        const countedCash = body.counted_cash !== undefined && body.counted_cash !== '' && body.counted_cash !== null
          ? toFiniteNumber(body.counted_cash)
          : denomTotal !== null
          ? denomTotal
          : NaN;
        if (!Number.isFinite(countedCash) || countedCash < 0 || countedCash > MAX_CASH_VND) {
          throw new ApiError(400, 'INVALID_CASH', 'Vui lòng nhập số tiền mặt thực đếm hợp lệ (0 đến giới hạn cho phép)');
        }
        const w6s = formatStoreSettings(db.getSettings());
        const pulse = drawerMod ? drawerMod.buildEscPosKickPulse({ pin: w6s.drawer_pin }) : { hex: '1B 70 00 19 FA' };
        const closedShift = db.tx(() => {
          const { current } = db.listShifts();
          const target =
            body.shift_id !== undefined && body.shift_id !== null
              ? db.getShiftById(Number(body.shift_id))
              : current;
          if (!target || target.status !== 'open') {
            throw new ApiError(404, 'NO_OPEN_SHIFT', 'Không có ca thu ngân đang mở để chốt');
          }
          const closedAt = new Date().toISOString();
          const closed = db.closeShift(target.id, {
            counted_cash: Math.round(countedCash),
            closing_denominations: denoms,
            note: String(body.note || '').trim(),
            closed_at: closedAt,
          });
          if (typeof db.insertDrawerEvent === 'function') {
            db.insertDrawerEvent({
              shift_id: closed.id,
              kind: 'close_shift',
              reason: `Chốt ${closed.shift_label} — Thực đếm ${Math.round(countedCash).toLocaleString('vi-VN')}đ (lệch ${closed.variance > 0 ? '+' : ''}${Number(closed.variance || 0).toLocaleString('vi-VN')}đ)`,
              staff_id: me.id,
              staff_code: me.staff_code,
              staff_name: me.name,
              hardware_mode: w6s.drawer_mode,
              escpos_hex: pulse.hex,
              dispatched: 0,
            }, closedAt);
          }
          auditForReq(req, {
            action: 'shift.close',
            entity_type: 'shift',
            entity_id: String(closed.id),
            detail: `Chốt ${closed.shift_label} — Thực đếm ${Math.round(countedCash).toLocaleString('vi-VN')}đ (chênh lệch ${closed.variance > 0 ? '+' : ''}${Number(closed.variance || 0).toLocaleString('vi-VN')}đ)`,
          }, closedAt);
          return closed;
        });
        broadcastEvents([{ type: 'shifts:updated', payload: { action: 'closed', shift: closedShift } }]);
        sendJson(res, 200, { ok: true, shift: closedShift });
        return true;
      }

      // POST /api/admin/shifts/movement (cash_in | cash_out | safe_drop)
      if (pathname === '/api/admin/shifts/movement' && method === 'POST') {
        const me = requireAnyPermission(req, ['action:shift_open_close', 'action:cash_movement_high']);
        const body = await readJsonBody(req);
        const kind = String(body.kind || '').trim();
        if (!['cash_in', 'cash_out', 'safe_drop'].includes(kind)) {
          throw new ApiError(400, 'INVALID_MOVEMENT_KIND', 'Loại giao dịch két phải là cash_in, cash_out hoặc safe_drop');
        }
        const amount = Math.round(toFiniteNumber(body.amount));
        if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_CASH_VND) {
          throw new ApiError(400, 'INVALID_AMOUNT', 'Số tiền thu/chi phải lớn hơn 0đ');
        }
        const reason = String(body.reason || '').trim();
        if (!reason) {
          throw new ApiError(400, 'REASON_REQUIRED', 'Vui lòng nhập lý do thu/chi két');
        }
        const needsOverride = kind === 'safe_drop' || (kind === 'cash_out' && amount > 200000);
        const authorizer = needsOverride
          ? await requireManagerOverrideAsync(
              req,
              body.override_pin,
              kind === 'safe_drop' ? 'Nộp két an toàn' : 'Chi tiền mặt trên 200.000đ',
              'action:cash_movement_high',
              { overrideQrToken: body.override_qr_token || body.qr_token }
            )
          : null;
        const w6s = formatStoreSettings(db.getSettings());
        const pulse = drawerMod ? drawerMod.buildEscPosKickPulse({ pin: w6s.drawer_pin }) : { hex: '1B 70 00 19 FA' };
        const nowIso = new Date().toISOString();
        const { movement, liveSummary, current } = db.tx(() => {
          const cur = db.listShifts().current;
          if (!cur) throw new ApiError(409, 'NO_OPEN_SHIFT', 'Chưa mở ca thu ngân — vui lòng mở ca trước khi thu/chi két');
          const mv = db.insertCashMovement({
            shift_id: cur.id,
            kind,
            amount,
            reason,
            staff_id: me.id,
            staff_code: me.staff_code,
            staff_name: me.name,
            authorizer_id: authorizer ? authorizer.id : null,
            authorizer_name: authorizer ? `${authorizer.staff_code} · ${authorizer.name}` : '',
          }, nowIso);
          if (typeof db.insertDrawerEvent === 'function') {
            db.insertDrawerEvent({
              shift_id: cur.id,
              kind,
              reason: `${kind}: ${amount.toLocaleString('vi-VN')}đ — ${reason}`,
              staff_id: me.id,
              staff_code: me.staff_code,
              staff_name: me.name,
              authorizer_id: authorizer ? authorizer.id : null,
              authorizer_name: authorizer ? `${authorizer.staff_code} · ${authorizer.name}` : '',
              hardware_mode: w6s.drawer_mode,
              escpos_hex: pulse.hex,
              dispatched: 0,
            }, nowIso);
          }
          auditForReq(req, {
            _authorizer: authorizer,
            action: `shift.${kind}`,
            entity_type: 'cash_movement',
            entity_id: String(mv.id),
            detail: `${kind === 'cash_in' ? 'Thu thêm' : kind === 'cash_out' ? 'Chi vặt' : 'Nộp két'} ${amount.toLocaleString('vi-VN')}đ · ${reason}`,
          }, nowIso);
          return { movement: mv, liveSummary: db.computeShiftLiveSummary(cur), current: cur };
        });
        broadcastEvents([{ type: 'shifts:updated', payload: { action: 'movement', movement, liveSummary } }]);
        sendJson(res, 201, { ok: true, movement, shift: current, liveSummary });
        return true;
      }

      // POST /api/admin/shifts/open-drawer (no_sale | test_pulse)
      if (pathname === '/api/admin/shifts/open-drawer' && method === 'POST') {
        const me = requireAnyPermission(req, ['action:shift_open_close', 'action:drawer_no_sale']);
        const body = await readJsonBody(req);
        const kind = String(body.kind || 'no_sale').trim();
        if (!['no_sale', 'test_pulse'].includes(kind)) {
          throw new ApiError(400, 'INVALID_DRAWER_KIND', 'Loại mở két chỉ hỗ trợ no_sale hoặc test_pulse');
        }
        const reason = String(body.reason || (kind === 'test_pulse' ? 'Kiểm tra xung mở két ESC/POS' : '')).trim();
        if (kind === 'no_sale' && !reason) {
          throw new ApiError(400, 'REASON_REQUIRED', 'Vui lòng nhập lý do mở két không bán hàng (No-Sale)');
        }
        const authorizer = kind === 'no_sale'
          ? await requireManagerOverrideAsync(
              req,
              body.override_pin,
              'Mở két không bán hàng (No-Sale)',
              'action:drawer_no_sale',
              { overrideQrToken: body.override_qr_token || body.qr_token }
            )
          : (staffCan(me, 'action:drawer_no_sale')
              ? me
              : await requireManagerOverrideAsync(
                  req,
                  body.override_pin,
                  'Kiểm tra xung mở két',
                  'action:drawer_no_sale',
                  { overrideQrToken: body.override_qr_token || body.qr_token }
                ));
        const w6s = formatStoreSettings(db.getSettings());
        const pulse = drawerMod ? drawerMod.buildEscPosKickPulse({ pin: w6s.drawer_pin }) : { hex: '1B 70 00 19 FA', base64: '' };
        let dispatched = false;
        let hardwareMsg = 'Đã ghi nhận sự kiện mở két (chế độ hộp tiền thủ công — không có máy in LAN kết nối).';
        let tcpError = null;
        if (w6s.drawer_mode === 'escpos_lan' && w6s.drawer_printer_host && drawerMod && typeof drawerMod.sendTcpKickPulse === 'function') {
          const tcpRes = await drawerMod.sendTcpKickPulse({
            host: w6s.drawer_printer_host,
            port: w6s.drawer_printer_port,
            pin: w6s.drawer_pin,
            timeoutMs: 1500,
          });
          dispatched = Boolean(tcpRes.dispatched);
          tcpError = tcpRes.error || null;
          hardwareMsg = dispatched
            ? `Đã gửi xung ESC/POS (${pulse.hex}) tới ${w6s.drawer_printer_host}:${w6s.drawer_printer_port}.`
            : `Không kết nối được máy in két (${w6s.drawer_printer_host}:${w6s.drawer_printer_port}): ${tcpError || 'lỗi mạng'}`;
        }
        const nowIso = new Date().toISOString();
        const curShift = db.listShifts().current;
        const event = db.insertDrawerEvent({
          shift_id: curShift ? curShift.id : null,
          kind,
          reason,
          staff_id: me.id,
          staff_code: me.staff_code,
          staff_name: me.name,
          authorizer_id: authorizer ? authorizer.id : null,
          authorizer_name: authorizer ? `${authorizer.staff_code} · ${authorizer.name}` : '',
          hardware_mode: w6s.drawer_mode,
          escpos_hex: pulse.hex,
          dispatched: dispatched ? 1 : 0,
        }, nowIso);
        auditForReq(req, {
          _authorizer: authorizer,
          action: `drawer.${kind}`,
          entity_type: 'drawer',
          entity_id: String(event.id),
          detail: `${kind === 'no_sale' ? 'Mở két No-Sale' : 'Kiểm tra xung mở két'} (${w6s.drawer_mode}, hex ${pulse.hex}, dispatched=${dispatched}) · ${reason}`,
        }, nowIso);
        broadcastEvents([{ type: 'shifts:updated', payload: { action: 'drawer_opened', event } }]);
        sendJson(res, 200, {
          ok: true,
          event,
          dispatched,
          hardware_mode: w6s.drawer_mode,
          escpos_hex: pulse.hex,
          error: tcpError,
          message: hardwareMsg,
        });
        return true;
      }

      // GET /api/admin/drawer/events
      if (pathname === '/api/admin/drawer/events' && method === 'GET') {
        requireAnyPermission(req, ['action:shift_open_close', 'admin:invoices', 'admin:audit']);
        const shiftIdRaw = url.searchParams.get('shift_id');
        const items = db.listDrawerEvents({
          shift_id: shiftIdRaw !== null && shiftIdRaw !== '' ? Number(shiftIdRaw) : null,
          limit: 100,
        });
        sendJson(res, 200, { ok: true, items });
        return true;
      }

      // --- MODIFIER OVERRIDES (TOPPINGS / PREFERENCES) ---
      if (pathname === '/api/admin/modifiers' && method === 'GET') {
        const overrides = db.listModifierOverrides();
        const ovMap = new Map(overrides.map((o) => [o.id, o]));
        const items = Modifiers.ALL_MODIFIERS.map((mod) => {
          const ov = ovMap.get(mod.id);
          const price = ov && ov.price !== null && ov.price !== undefined ? Number(ov.price) : Number(mod.price) || 0;
          const available = ov ? Number(ov.available) : 1;
          return {
            id: mod.id,
            label: mod.label,
            kind: mod.kind,
            default_price: Number(mod.price) || 0,
            price,
            available,
            overridden: Boolean(ov),
          };
        });
        sendJson(res, 200, { ok: true, items });
        return true;
      }

      m = /^\/api\/admin\/modifiers\/([^/]+)$/.exec(pathname);
      if (m && method === 'PATCH') {
        let modId;
        try {
          modId = decodeURIComponent(m[1]).trim();
        } catch (_) {
          throw new ApiError(400, 'INVALID_MODIFIER_ID', 'Mã topping không hợp lệ');
        }
        const canonical = Modifiers.getModifierById(modId);
        if (!canonical) {
          throw new ApiError(404, 'MODIFIER_NOT_FOUND', 'Không tìm thấy khẩu vị/topping này');
        }
        const body = await readJsonBody(req);
        const patch = {};
        if (body.price !== undefined) {
          if (body.price === null || body.price === '') {
            patch.price = null;
          } else {
            const p = toFiniteNumber(body.price);
            if (!Number.isFinite(p) || p < 0 || p > MAX_VND) {
              throw new ApiError(400, 'INVALID_PRICE', 'Giá topping phải từ 0đ trở lên');
            }
            patch.price = Math.round(p);
          }
        }
        if (body.available !== undefined) {
          patch.available = body.available ? 1 : 0;
        }
        const ov = db.tx(() => db.upsertModifierOverride(modId, patch, new Date().toISOString()));
        const item = {
          id: canonical.id,
          label: canonical.label,
          kind: canonical.kind,
          default_price: Number(canonical.price) || 0,
          price: ov.price !== null && ov.price !== undefined ? Number(ov.price) : Number(canonical.price) || 0,
          available: Number(ov.available),
          overridden: true,
        };
        broadcastEvents([{ type: 'modifiers:updated', payload: { action: 'updated', item } }]);
        sendJson(res, 200, { ok: true, item });
        return true;
      }

      /* ====================================================================
         GROUP H: WAVE-4 BOM RECIPES, AUDIT LOGS, HEALTH & BACKUP
         ==================================================================== */

      // GET /api/admin/recipes
      if (pathname === '/api/admin/recipes' && method === 'GET') {
        const dishesRaw = db.listMenuItems({ includeInactive: false });
        const recipesByDish = {};
        const dishes = dishesRaw.map((dish) => {
          const recRows = db.listRecipesForDish(dish.id);
          const rep = buildRecipeCostReport(dish, recRows);
          recipesByDish[dish.id] = {
            dish_id: dish.id,
            dish_name: dish.name,
            price: dish.price,
            cost_price: dish.cost_price,
            bom_cost: rep.bom_cost,
            food_cost_pct: rep.food_cost_pct,
            lines: rep.lines,
          };
          return {
            id: dish.id,
            name: dish.name,
            tab: dish.tab,
            cat: dish.cat,
            price: dish.price,
            cost_price: dish.cost_price,
            bom_cost: rep.bom_cost,
            food_cost_pct: rep.food_cost_pct,
            lines: rep.lines,
          };
        });
        sendJson(res, 200, { ok: true, recipesByDish, dishes });
        return true;
      }

      // GET /api/admin/recipes/:dishId & PUT /api/admin/recipes/:dishId
      m = /^\/api\/admin\/recipes\/([^/]+)$/.exec(pathname);
      if (m && (method === 'GET' || method === 'PUT')) {
        let dishId;
        try {
          dishId = decodeURIComponent(m[1]).trim();
        } catch (_) {
          throw new ApiError(400, 'INVALID_MENU_ID', 'Mã món không hợp lệ');
        }
        if (method === 'GET') {
          const dish = db.getMenuItemById(dishId);
          if (!dish) throw new ApiError(404, 'MENU_ITEM_NOT_FOUND', 'Không tìm thấy món ăn');
          const rep = buildRecipeCostReport(dish, db.listRecipesForDish(dishId));
          sendJson(res, 200, {
            ok: true,
            dishId,
            dish,
            lines: rep.lines,
            bom_cost: rep.bom_cost,
            food_cost_pct: rep.food_cost_pct,
          });
          return true;
        }
        const body = await readJsonBody(req);
        if (!Array.isArray(body.lines)) {
          throw new ApiError(400, 'INVALID_RECIPE', 'Danh sách nguyên liệu công thức phải là mảng');
        }
        const nowIso = new Date().toISOString();
        const result = db.tx(() => {
          const dish = db.getMenuItemById(dishId);
          if (!dish) throw new ApiError(404, 'MENU_ITEM_NOT_FOUND', 'Không tìm thấy món ăn');
          const dedup = new Map();
          for (let i = 0; i < body.lines.length; i++) {
            const entry = body.lines[i];
            const ingId = Number(entry && entry.ingredient_id);
            const qty = toFiniteNumber(entry && entry.qty_per_portion);
            if (!Number.isSafeInteger(ingId) || ingId < 1 || !Number.isFinite(qty) || qty <= 0) {
              throw new ApiError(400, 'INVALID_RECIPE_LINE', 'Nguyên liệu hoặc định lượng công thức không hợp lệ (số lượng phải > 0)');
            }
            if (!db.getIngredientById(ingId)) {
              throw new ApiError(404, 'INGREDIENT_NOT_FOUND', `Không tìm thấy nguyên liệu ID ${ingId}`);
            }
            dedup.set(ingId, Math.round(((dedup.get(ingId) || 0) + qty) * 10000) / 10000);
          }
          const normalizedLines = Array.from(dedup.entries()).map(([ingredient_id, qty_per_portion]) => ({
            ingredient_id,
            qty_per_portion,
          }));
          const savedRows = db.replaceDishRecipe(dishId, normalizedLines);
          const rep = buildRecipeCostReport(dish, savedRows);
          let updatedDish = dish;
          if (body.sync_cost_price === true) {
            updatedDish = db.updateMenuItem(dishId, { cost_price: Math.round(rep.bom_cost) }, nowIso);
          }
          auditForReq(req, {
            actor: 'Quản lý',
            action: 'recipe.update',
            entity_type: 'recipe',
            entity_id: dishId,
            detail: `Cập nhật BOM "${dish.name}" (${normalizedLines.length} NL, giá vốn ${rep.bom_cost.toLocaleString('vi-VN')}đ)${body.sync_cost_price ? ' · đồng bộ giá vốn' : ''}`,
          }, nowIso);
          return { dish: updatedDish, rep };
        });
        broadcastEvents([
          { type: 'recipes:updated', payload: { dishId, bom_cost: result.rep.bom_cost } },
          ...(body.sync_cost_price
            ? [{ type: 'menu:updated', payload: { action: 'updated', item: result.dish, items: db.listMenuItems({ includeInactive: false }) } }]
            : []),
        ]);
        sendJson(res, 200, {
          ok: true,
          dishId,
          dish: result.dish,
          lines: result.rep.lines,
          bom_cost: result.rep.bom_cost,
          food_cost_pct: result.rep.food_cost_pct,
        });
        return true;
      }

      // GET /api/admin/audit-logs?limit=100&action=
      if (pathname === '/api/admin/audit-logs' && method === 'GET') {
        const limitRaw = url.searchParams.get('limit');
        const limit = limitRaw !== null && limitRaw !== '' ? toFiniteNumber(limitRaw) : 100;
        const action = String(url.searchParams.get('action') || '').trim();
        const items = db.listAuditLogs({
          limit: Number.isFinite(limit) ? limit : 100,
          action,
        });
        sendJson(res, 200, { ok: true, items });
        return true;
      }

      // GET /api/health & GET /api/ready (Contract #7: real lightweight DB probe)
      if ((pathname === '/api/health' || pathname === '/api/ready') && method === 'GET') {
        const settingsNow = (() => {
          try {
            return formatStoreSettings(db.getSettings());
          } catch (_) {
            return { panic_lockdown_enabled: 0 };
          }
        })();
        let dbHealthy = false;
        try {
          dbHealthy = typeof db.ping === 'function' ? db.ping() : true;
        } catch (_) {
          dbHealthy = false;
        }
        const nowIso = new Date().toISOString();
        const isMgr = auth.authenticated && auth.staff && hasRole(auth.staff.role, ['manager']);
        if (!dbHealthy) {
          sendJson(res, 503, {
            ok: false,
            status: 'degraded',
            panic_lockdown: settingsNow.panic_lockdown_enabled === 1,
            time: nowIso,
            ...(isMgr ? { storage: db.engine || 'sqlite', error: 'Database probe failed' } : {}),
          });
          return true;
        }
        if (!isMgr) {
          sendJson(res, 200, {
            ok: true,
            status: 'healthy',
            service: 'huong-viet-pos',
            version: '2.0.0',
            panic_lockdown: settingsNow.panic_lockdown_enabled === 1,
            time: nowIso,
          });
          return true;
        }
        const dishes = db.listMenuItems({ includeInactive: false }).length;
        const tables = db.listTablesRaw().length;
        const openOrders = db.listHydratedOrders({ status: 'open' }).length;
        const lowStock = db.listIngredients().summary.lowStockCount;
        const activeSessionCount =
          typeof db.listActiveSessions === 'function' ? db.listActiveSessions().length : 0;
        sendJson(res, 200, {
          ok: true,
          status: 'healthy',
          service: 'huong-viet-pos',
          version: '2.0.0',
          storage: db.engine || 'sqlite',
          panic_lockdown: settingsNow.panic_lockdown_enabled === 1,
          uptimeSec: Math.floor(process.uptime()),
          time: nowIso,
          activeSessionCount,
          counts: { dishes, tables, openOrders, lowStock },
        });
        return true;
      }

      // GET /api/admin/health/integrity & POST /api/admin/db/integrity-check (Contract #1)
      if (
        (pathname === '/api/admin/health/integrity' && method === 'GET') ||
        (pathname === '/api/admin/db/integrity-check' && method === 'POST')
      ) {
        const report =
          typeof db.runIntegrityCheck === 'function'
            ? db.runIntegrityCheck()
            : {
                ok: true,
                storage: db.engine || 'unknown',
                sqlite_version: null,
                integrity: 'ok',
                integrity_messages: ['ok'],
                foreign_key_issues: [],
                db_size_bytes: 0,
                wal_size_bytes: 0,
                checked_at: new Date().toISOString(),
              };
        if (method === 'POST') {
          auditForReq(req, {
            action: 'db.integrity_check',
            entity_type: 'database',
            entity_id: report.storage,
            detail: `Kiểm tra toàn vẹn DB: ${report.integrity} (FK lỗi: ${report.foreign_key_issues.length})`,
          });
        }
        sendJson(res, report.ok ? 200 : 503, report);
        return true;
      }

      // GET /api/admin/backup (Contract #2: full lossless schema_version 2 + SHA-256 checksum)
      if (pathname === '/api/admin/backup' && method === 'GET') {
        const clock = getBusinessClock(new Date());
        const wantsAuth = url.searchParams.get('include_auth') === '1';
        if (wantsAuth && !isOwner(auth.staff)) {
          throw new ApiError(403, 'OWNER_ONLY', 'Chỉ Chủ quán (owner) mới được xuất kèm mã băm PIN nhân viên');
        }
        const includeAuth = Boolean(wantsAuth && isOwner(auth.staff));
        const data =
          typeof db.exportFullBackup === 'function'
            ? db.exportFullBackup({ includeAuth })
            : {
                settings: db.getSettings(),
                tables: db.listTablesRaw(),
                menu_items: db.listMenuItems({ includeInactive: true }),
              };
        const checksum_sha256 = crypto
          .createHash('sha256')
          .update(JSON.stringify(data), 'utf8')
          .digest('hex');
        const snapshot = {
          ok: true,
          schema_version: 2,
          exported_at: clock.iso,
          service: 'huong-viet-pos',
          version: '2.0.0',
          storage: db.engine || 'sqlite',
          includes_auth: includeAuth,
          checksum_sha256,
          data,
        };
        auditForReq(req, {
          action: 'backup.export',
          entity_type: 'database',
          entity_id: db.engine || 'sqlite',
          detail: `Xuất sao lưu JSON đầy đủ (schema v2, include_auth=${includeAuth ? 1 : 0}, sha256=${checksum_sha256.slice(0, 12)})`,
        }, clock.iso);
        const body = Buffer.from(JSON.stringify(snapshot, null, 2), 'utf8');
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': body.length,
          'Content-Disposition': `attachment; filename="huong-viet-backup-${clock.business_date}.json"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(body);
        return true;
      }

      // GET /api/admin/backup/sqlite (Contract #2: owner-only binary VACUUM INTO snapshot)
      if (pathname === '/api/admin/backup/sqlite' && method === 'GET') {
        requireOwner(req, 'Chỉ Chủ quán (owner) mới được tải bản sao lưu SQLite nhị phân');
        if (db.engine !== 'sqlite' || typeof db.createSqliteSnapshot !== 'function') {
          throw new ApiError(409, 'JSON_FALLBACK_UNSUPPORTED', 'Chế độ JSON fallback không hỗ trợ xuất ảnh chụp SQLite nhị phân');
        }
        const clock = getBusinessClock(new Date());
        const tmpFile = path.join(
          backupsDir,
          `snapshot-${clock.business_date}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.sqlite`
        );
        let buf;
        try {
          db.createSqliteSnapshot(tmpFile);
          buf = fs.readFileSync(tmpFile);
        } finally {
          try {
            if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
          } catch (_) {}
        }
        auditForReq(req, {
          action: 'backup.sqlite_export',
          entity_type: 'database',
          entity_id: 'sqlite',
          detail: `Xuất ảnh chụp SQLite VACUUM INTO (${buf.length} bytes)`,
        }, clock.iso);
        res.writeHead(200, {
          'Content-Type': 'application/x-sqlite3',
          'Content-Length': buf.length,
          'Content-Disposition': `attachment; filename="huong-viet-${clock.business_date}.sqlite"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(buf);
        return true;
      }

      // POST /api/admin/restore (Contract #3: owner-only + owner override PIN + pre-restore safety backup)
      if (pathname === '/api/admin/restore' && method === 'POST') {
        requireOwner(req, 'Chỉ Chủ quán (owner) mới được khôi phục dữ liệu hệ thống');
        const body = await readJsonBody(req, 25 * 1024 * 1024, 30000);
        if (body.confirm !== true) {
          throw new ApiError(400, 'CONFIRM_REQUIRED', 'Vui lòng xác nhận confirm: true trước khi khôi phục toàn bộ dữ liệu');
        }
        const ownerAuthz = await requireManagerOverrideAsync(
          req,
          body.override_pin,
          'Khôi phục dữ liệu hệ thống',
          '',
          { ownerOnly: true, overrideQrToken: body.override_qr_token || body.qr_token }
        );
        if (Number(body.schema_version) !== 2) {
          throw new ApiError(400, 'UNSUPPORTED_SCHEMA_VERSION', 'Chỉ hỗ trợ khôi phục bản sao lưu schema_version: 2');
        }
        if (!body.data || typeof body.data !== 'object' || Array.isArray(body.data)) {
          throw new ApiError(400, 'INVALID_BACKUP_DATA', 'Dữ liệu khôi phục (data) không hợp lệ');
        }
        const KNOWN_BACKUP_TABLES = [
          'tables', 'kitchen_stations', 'menu_items', 'ingredients', 'dish_recipes',
          'inventory_logs', 'staff', 'role_permissions', 'attendance_logs', 'customers',
          'reservations', 'promotions', 'shifts', 'cash_movements', 'drawer_events',
          'orders', 'order_items', 'invoices', 'invoice_items', 'invoice_adjustments',
          'qr_payments', 'alerts', 'modifier_overrides', 'audit_logs',
          'table_guest_sessions', 'i18n_translations',
        ];
        if (
          body.data.settings !== undefined &&
          (!body.data.settings || typeof body.data.settings !== 'object' || Array.isArray(body.data.settings))
        ) {
          throw new ApiError(400, 'INVALID_BACKUP_DATA', 'Trường settings trong bản sao lưu phải là một object hợp lệ');
        }
        for (const tblKey of KNOWN_BACKUP_TABLES) {
          if (body.data[tblKey] === undefined) continue;
          if (!Array.isArray(body.data[tblKey])) {
            throw new ApiError(400, 'INVALID_BACKUP_DATA', `Bảng "${tblKey}" trong bản sao lưu phải là một mảng hợp lệ`);
          }
          for (let i = 0; i < body.data[tblKey].length; i++) {
            const row = body.data[tblKey][i];
            if (!row || typeof row !== 'object' || Array.isArray(row)) {
              throw new ApiError(400, 'INVALID_BACKUP_DATA', `Dòng ${i} của bảng "${tblKey}" không hợp lệ`);
            }
          }
        }
        if (Array.isArray(body.data.staff)) {
          const hasActiveOwner = body.data.staff.some(
            (s) => s && String(s.role || '').toLowerCase() === 'owner' && Number(s.active ?? 1) !== 0
          );
          if (!hasActiveOwner) {
            throw new ApiError(
              400,
              'INVALID_BACKUP_DATA',
              'Bản sao lưu phải chứa ít nhất 1 tài khoản Chủ quán (owner) đang hoạt động'
            );
          }
        }
        const computedChecksum = crypto
          .createHash('sha256')
          .update(JSON.stringify(body.data), 'utf8')
          .digest('hex');
        if (body.checksum_sha256 !== undefined && body.checksum_sha256 !== null && String(body.checksum_sha256).trim() !== '') {
          const supplied = String(body.checksum_sha256).trim().toLowerCase();
          if (supplied !== computedChecksum) {
            throw new ApiError(400, 'CHECKSUM_MISMATCH', 'Mã kiểm tra toàn vẹn SHA-256 không khớp — bản sao lưu có thể bị chỉnh sửa hoặc hư hỏng');
          }
        }
        const nowIso = new Date().toISOString();
        const safeTs = nowIso.replace(/[:.]/g, '-');
        const preRestoreFileName = `pre-restore-${safeTs}-${crypto.randomBytes(3).toString('hex')}.json`;
        const preRestorePath = path.join(backupsDir, preRestoreFileName);
        fs.mkdirSync(backupsDir, { recursive: true });
        const preData = db.exportFullBackup({ includeAuth: true });
        const preChecksum = crypto.createHash('sha256').update(JSON.stringify(preData), 'utf8').digest('hex');
        fs.writeFileSync(
          preRestorePath,
          JSON.stringify(
            {
              schema_version: 2,
              exported_at: nowIso,
              reason: 'pre-restore-safety-snapshot',
              storage: db.engine || 'sqlite',
              includes_auth: true,
              checksum_sha256: preChecksum,
              data: preData,
            },
            null,
            2
          ),
          { encoding: 'utf8', mode: 0o600 }
        );

        const counts = db.restoreFullBackup(body.data, { nowIso });
        const revoked_sessions =
          typeof db.revokeAllSessions === 'function'
            ? db.revokeAllSessions({ keepTokenHash: auth.tokenHash, nowIso })
            : 0;
        if (typeof wsHub.disconnectAllStaff === 'function') {
          wsHub.disconnectAllStaff({
            keepTokenHash: auth.tokenHash,
            payload: { scope: 'system_restore' },
          });
        }
        auditForReq(req, {
          _authorizer: ownerAuthz,
          action: 'system.restore',
          entity_type: 'database',
          entity_id: db.engine || 'sqlite',
          detail: `Khôi phục dữ liệu từ backup (sha256=${computedChecksum.slice(0, 12)}, bản an toàn=${preRestoreFileName}, thu hồi ${revoked_sessions} phiên)`,
        }, nowIso);
        sendJson(res, 200, {
          ok: true,
          pre_restore_backup: `data/backups/${preRestoreFileName}`,
          counts,
          revoked_sessions,
        });
        return true;
      }

      // GET /api/admin/sessions (Contract #4)
      if (pathname === '/api/admin/sessions' && method === 'GET') {
        const list =
          typeof db.listActiveSessions === 'function'
            ? db.listActiveSessions(auth.tokenHash).map(({ _token_hash: _th, ...pub }) => pub)
            : [];
        sendJson(res, 200, { ok: true, sessions: list });
        return true;
      }

      // POST /api/admin/sessions/revoke-all (Contract #4: owner-only)
      if (pathname === '/api/admin/sessions/revoke-all' && method === 'POST') {
        requireOwner(req, 'Chỉ Chủ quán (owner) mới được thu hồi toàn bộ phiên đăng nhập');
        const body = await readJsonBody(req);
        const keepCurrent = body.keep_current !== false;
        const keepHash = keepCurrent ? auth.tokenHash : '';
        const nowIso = new Date().toISOString();
        const revoked =
          typeof db.revokeAllSessions === 'function'
            ? db.revokeAllSessions({ keepTokenHash: keepHash, nowIso })
            : 0;
        if (typeof wsHub.disconnectAllStaff === 'function') {
          wsHub.disconnectAllStaff({
            keepTokenHash: keepHash,
            payload: { scope: 'all', keep_current: keepCurrent },
          });
        }
        auditForReq(req, {
          action: 'auth.sessions_revoked_all',
          entity_type: 'session',
          entity_id: 'all',
          detail: `Thu hồi ${revoked} phiên đăng nhập nhân viên (giữ phiên hiện tại=${keepCurrent ? 'có' : 'không'})`,
        }, nowIso);
        const headers = keepCurrent ? {} : { 'Set-Cookie': buildClearSessionCookie({ isSecure: isRequestHttps(req) }) };
        sendJson(res, 200, { ok: true, revoked }, headers);
        return true;
      }

      // DELETE /api/admin/sessions/:sessionRef & POST /api/admin/sessions/:sessionRef/revoke (Contract #4)
      m = /^\/api\/admin\/sessions\/([^/]+)(?:\/revoke)?$/.exec(pathname);
      if (m && (method === 'DELETE' || (method === 'POST' && pathname.endsWith('/revoke')))) {
        const sessionRef = decodeURIComponent(m[1]).trim().toLowerCase();
        const target = typeof db.getSessionByRef === 'function' ? db.getSessionByRef(sessionRef) : null;
        if (!target) {
          throw new ApiError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy phiên đăng nhập đang hoạt động');
        }
        if (String(target.role).toLowerCase() === 'owner' && !isOwner(auth.staff)) {
          throw new ApiError(403, 'OWNER_PROTECTED', 'Chỉ Chủ quán (owner) mới được thu hồi phiên của Chủ quán');
        }
        const nowIso = new Date().toISOString();
        db.revokeSession(target.token_hash, nowIso);
        if (typeof wsHub.disconnectByTokenHash === 'function') {
          wsHub.disconnectByTokenHash(target.token_hash, {
            scope: 'single',
            session_ref: sessionRef,
            staff_id: target.staff_id,
          });
        }
        auditForReq(req, {
          action: 'auth.session_revoked',
          entity_type: 'session',
          entity_id: sessionRef,
          detail: `Thu hồi phiên ${sessionRef} của ${target.staff_code} (${target.role})`,
        }, nowIso);
        sendJson(res, 200, { ok: true, session_ref: sessionRef, staff_id: target.staff_id });
        return true;
      }

      // POST /api/admin/security/lockdown (Contract #5: Emergency Panic Lockdown)
      if (pathname === '/api/admin/security/lockdown' && method === 'POST') {
        const body = await readJsonBody(req);
        const enabled = body.enabled === true || body.enabled === 1 || body.enabled === '1';
        const message =
          body.message !== undefined && String(body.message).trim() !== ''
            ? String(body.message).trim().slice(0, 300)
            : formatStoreSettings(db.getSettings()).panic_lockdown_message;
        const wantRevoke = body.revoke_sessions === true;
        const wantRotate = body.rotate_qr_secrets === true;
        if ((wantRevoke || wantRotate) && !isOwner(auth.staff)) {
          throw new ApiError(403, 'OWNER_ONLY', 'Chỉ Chủ quán (owner) mới được thu hồi toàn bộ phiên hoặc xoay toàn bộ mã QR');
        }
        const nowIso = new Date().toISOString();
        let revoked_sessions = 0;
        let rotated_tables = 0;
        const rawUpdated = db.tx(() => {
          const upd = db.updateSettings(
            {
              panic_lockdown_enabled: enabled ? '1' : '0',
              panic_lockdown_message: message,
            },
            nowIso
          );
          if (wantRevoke && typeof db.revokeAllSessions === 'function') {
            revoked_sessions = db.revokeAllSessions({ keepTokenHash: auth.tokenHash, nowIso });
          }
          if (wantRotate && typeof db.rotateAllTablesQrVersion === 'function') {
            rotated_tables = db.rotateAllTablesQrVersion(nowIso).updatedCount || 0;
            if (qrCrypto && typeof qrCrypto.rotateTableQrKeys === 'function') {
              qrCrypto.rotateTableQrKeys({ graceSec: 0, force: true });
              qrCrypto.revokeGraceKeys();
            }
          }
          auditForReq(req, {
            action: enabled ? 'security.lockdown_on' : 'security.lockdown_off',
            entity_type: 'security',
            entity_id: 'lockdown',
            detail: `${enabled ? 'BẬT' : 'TẮT'} chế độ khóa khẩn cấp QR trực tuyến (thu hồi phiên=${revoked_sessions}, xoay QR=${rotated_tables})`,
          }, nowIso);
          return upd;
        });
        if (wantRevoke && typeof wsHub.disconnectAllStaff === 'function') {
          wsHub.disconnectAllStaff({
            keepTokenHash: auth.tokenHash,
            payload: { scope: 'lockdown_revoke', keep_current: true },
          });
        }
        const settings = formatStoreSettings(rawUpdated);
        const network = buildNetworkInfo({ settings, port: getPort(), req });
        const events = [
          {
            type: 'security:lockdown',
            payload: { enabled, message },
            options: { staffOnly: false },
          },
          {
            type: 'settings:updated',
            payload: { settings, network, effectiveQrBaseUrl: network.effectiveQrBaseUrl },
            publicPayload: { settings: toPublicSettings(settings), effectiveQrBaseUrl: network.effectiveQrBaseUrl },
          },
        ];
        if (wantRotate) {
          const allTables = attachTablesQr(db.getTablesWithSummary(), req);
          events.push({
            type: 'tables:updated',
            payload: { action: 'rotated_all', tables: allTables },
            publicPayload: { action: 'rotated_all', tables: allTables.map(toPublicTable) },
          });
        }
        broadcastEvents(events);
        sendJson(res, 200, {
          ok: true,
          enabled,
          message,
          revoked_sessions,
          rotated_tables,
        });
        return true;
      }

      /* ====================================================================
         GROUP I: WAVE-7 STATIONS, VOICE BUMP, GROUP QR & PAY-AT-TABLE VIETQR
         ==================================================================== */

      function verifyGuestQrOrThrow(tableCode, suppliedToken, w7s) {
        const tbl = db.findTableByCode(tableCode);
        if (!tbl) throw new ApiError(404, 'TABLE_NOT_FOUND', 'Không tìm thấy bàn');
        const res = verifyGuestAccess(req, tbl, suppliedToken, w7s);
        return { table: tbl, verified: res };
      }

      function buildBillSnapshot(tableCode, order, w7s) {
        const grandTotal = order ? Math.max(0, Math.round(Number(order.grand_total) || 0)) : 0;
        const payments = order ? db.listQrPayments({ order_id: order.id }) : [];
        const verifiedTotal = payments
          .filter((p) => p.status === 'verified')
          .reduce((s, p) => s + (Number(p.amount) || 0), 0);
        const pendingTotal = payments
          .filter((p) => p.status === 'pending_verify')
          .reduce((s, p) => s + (Number(p.amount) || 0), 0);
        const remaining = Math.max(0, grandTotal - verifiedTotal);
        const guestMap = new Map();
        if (order && Array.isArray(order.items)) {
          for (const it of order.items) {
            if (!it || it.status === 'cancelled') continue;
            const gKey = it.guest_label || 'Dùng chung';
            const entry = guestMap.get(gKey) || { guest_label: gKey, total: 0, item_count: 0, item_ids: [] };
            entry.total += (Number(it.unit_price) || 0) * (Number(it.qty) || 0);
            entry.item_count += Number(it.qty) || 0;
            entry.item_ids.push(it.id);
            guestMap.set(gKey, entry);
          }
        }
        const paidItemIds = new Set();
        for (const p of payments) {
          if (p.status === 'verified' || p.status === 'pending_verify') {
            try {
              const ids = JSON.parse(p.item_ids_json || '[]');
              for (const id of ids) paidItemIds.add(Number(id));
            } catch (_) {}
          }
        }
        const thankYou = {
          template: w7s.thank_you_template,
          title: w7s.thank_you_title || 'Cảm ơn quý khách!',
          message: w7s.thank_you_message || 'Hương Việt trân trọng cảm ơn quý khách đã dùng bữa. Chúc quý khách một ngày thật vui!',
          note: w7s.thank_you_note || 'Mọi góp ý xin chia sẻ cùng nhân viên phục vụ.',
          voucher_code: w7s.thank_you_voucher_code || 'CAMON10',
          show_voucher: w7s.thank_you_show_voucher === 1,
        };
        return {
          grand_total: grandTotal,
          verified_total: verifiedTotal,
          pending_total: pendingTotal,
          remaining,
          paid_item_ids: Array.from(paidItemIds),
          by_guest: Array.from(guestMap.values()),
          qr_payments: payments,
          thank_you: thankYou,
        };
      }

      function formatVndSpeech(n) {
        return Math.round(Number(n) || 0).toLocaleString('vi-VN');
      }

      function executeVerifyQrPayment(paymentId, { verifier = null, source = 'pos', nowIso = new Date().toISOString() } = {}) {
        const w7s = formatStoreSettings(db.getSettings());
        const result = db.tx(() => {
          const pay = db.getQrPaymentById(paymentId);
          if (!pay) throw new ApiError(404, 'QR_PAYMENT_NOT_FOUND', 'Không tìm thấy yêu cầu thanh toán QR');
          if (pay.status === 'verified') {
            const ord = db.getHydratedOrder(pay.order_id);
            const snap = buildBillSnapshot(pay.table_code, ord, w7s);
            return { payment: pay, order: ord, remaining: snap.remaining, settled: snap.remaining <= 0, invoice: null, alreadyVerified: true, allTables: db.getTablesWithSummary() };
          }
          if (pay.status === 'rejected') {
            throw new ApiError(409, 'PAYMENT_ALREADY_REJECTED', 'Yêu cầu thanh toán này đã bị từ chối');
          }
          const verified = db.updateQrPayment(pay.id, {
            status: 'verified',
            source: source === 'webhook' ? 'webhook' : pay.source,
            verified_at: nowIso,
            verified_by_id: verifier ? verifier.id : null,
            verified_by_name: verifier ? `${verifier.staff_code} · ${verifier.name}` : 'Webhook Ngân hàng',
          });
          const order = db.getHydratedOrder(pay.order_id);
          const snap = buildBillSnapshot(pay.table_code, order, w7s);
          let invoice = null;
          let settled = false;
          if (order && order.status === 'open' && snap.remaining <= 0) {
            settled = true;
            const clock = getBusinessClock(new Date(nowIso));
            const openItems = db.listOrderItems(order.id).filter((it) => it.status !== 'cancelled');
            for (const it of openItems) {
              if (it.status !== 'served') {
                db.updateOrderItem(it.id, {
                  status: 'served',
                  cooking_at: it.cooking_at || nowIso,
                  ready_at: it.ready_at || nowIso,
                  served_at: it.served_at || nowIso,
                });
              }
            }
            const totals = calcOrderTotals({
              items: openItems,
              discount_type: order.discount_type,
              discount_value: order.discount_value,
              vat_rate: order.vat_rate,
              service_rate: order.service_rate,
            });
            invoice = db.insertInvoiceWithItems(
              {
                invoice_code: db.nextInvoiceCode(clock.compactDate),
                order_id: order.id,
                order_type: order.order_type,
                is_split: 0,
                table_code: order.table_code || pay.table_code || 'MV',
                table_name: order.table_name || `Bàn ${pay.table_code}`,
                zone: order.zone || 'Mang về',
                guest_count: order.guest_count || 1,
                item_count: totals.item_count,
                subtotal: totals.subtotal,
                discount_type: totals.discount_type,
                discount_value: totals.discount_value,
                discount_amount: totals.discount_amount,
                vat_rate: totals.vat_rate,
                vat_amount: totals.vat_amount,
                service_rate: totals.service_rate,
                service_amount: totals.service_amount,
                grand_total: totals.grand_total,
                payment_method: 'transfer',
                cash_tendered: 0,
                change_due: 0,
                cashier_name: verifier ? verifier.name : 'VietQR Tự động',
                note: `Thanh toán VietQR tại bàn (${pay.transfer_ref})`,
                opened_at: order.opened_at,
                paid_at: clock.iso,
                business_date: clock.business_date,
                business_month: clock.business_month,
                business_year: clock.business_year,
                business_hour: clock.business_hour,
              },
              openItems.map((it) => ({
                item_id: it.item_id,
                dish_name: it.dish_name,
                portion: it.portion,
                unit_price: it.unit_price,
                qty: it.qty,
                line_total: it.unit_price * it.qty,
                note: it.note,
              }))
            );
            deductBomForInvoiceItems(db, openItems, invoice.invoice_code, clock.iso);
            db.updateOrder(order.id, { status: 'paid', closed_at: clock.iso, updated_at: clock.iso });
            if (typeof db.purgeGroupSessionsForOrder === 'function') {
              db.purgeGroupSessionsForOrder(order.id, order.table_code);
            }
            if (order.table_id != null) {
              db.resolveAlertsForTable(order.table_id, clock.iso);
              db.updateTable(order.table_id, { status: 'empty', guest_count: 0, active_order_id: null }, clock.iso);
            }
          }
          auditForReq(req, {
            _staff: verifier || undefined,
            action: 'payment.qr_verified',
            entity_type: 'qr_payment',
            entity_id: String(verified.id),
            detail: `Xác nhận CK ${verified.transfer_ref} bàn ${verified.table_code}: ${formatVndSpeech(verified.amount)}đ (${settled ? 'ĐÃ ĐỦ — đóng bàn' : `còn thiếu ${formatVndSpeech(snap.remaining)}đ`})`,
          }, nowIso);
          return {
            payment: verified,
            order: db.getHydratedOrder(pay.order_id),
            remaining: snap.remaining,
            settled,
            invoice,
            alreadyVerified: false,
            allTables: db.getTablesWithSummary(),
          };
        });
        const speakText = result.settled
          ? `Bàn ${result.payment.table_code} đã thanh toán đủ ${formatVndSpeech(result.payment.amount)} đồng!`
          : `Bàn ${result.payment.table_code} đã thanh toán ${formatVndSpeech(result.payment.amount)} đồng. Còn thiếu ${formatVndSpeech(result.remaining)} đồng!`;
        if (!result.alreadyVerified) {
          const evs = [
            {
              type: 'payment:verified',
              payload: {
                payment: result.payment,
                tableCode: result.payment.table_code,
                orderId: result.payment.order_id,
                amount: result.payment.amount,
                remaining: result.remaining,
                settled: result.settled,
                speak_text: speakText,
                invoice: result.invoice,
              },
            },
          ];
          if (result.settled && result.invoice) {
            evs.push(
              { type: 'invoice:paid', payload: { invoice: result.invoice, orderId: result.payment.order_id, tableCode: result.payment.table_code } },
              { type: 'order:updated', payload: { order: result.order } },
              { type: 'tables:updated', payload: { tables: result.allTables } }
            );
          }
          broadcastEvents(evs);
          if (result.settled) {
            const closedTableCode =
              (result.order && result.order.table_code) ||
              (result.payment && result.payment.table_code) ||
              null;
            if (closedTableCode && typeof wsHub.disconnectGuestSessionsByTable === 'function') {
              wsHub.disconnectGuestSessionsByTable(closedTableCode, 'TABLE_CHECKED_OUT');
            }
          }
        }
        return { ...result, speak_text: speakText };
      }

      // --- KITCHEN STATIONS ---
      if (pathname === '/api/stations' && method === 'GET') {
        if (auth.authenticated) {
          requireAnyPermission(req, ['view:kitchen', 'view:hall', 'view:pos', 'view:admin', 'admin:features']);
        }
        const items = db.listKitchenStations();
        sendJson(res, 200, { ok: true, items, stations: items });
        return true;
      }

      if (pathname === '/api/admin/stations' && method === 'POST') {
        requirePermission(req, 'admin:features');
        const body = await readJsonBody(req);
        const name = String(body.name || '').trim();
        if (!name) throw new ApiError(400, 'INVALID_STATION_NAME', 'Tên khu bếp không được để trống');
        const id = slugifyVi(String(body.id || name)).replace(/-/g, '_').slice(0, 24) || `st_${Date.now()}`;
        const station = db.tx(() => {
          if (db.getKitchenStationById(id)) {
            throw new ApiError(409, 'DUPLICATE_STATION_ID', `Mã khu bếp "${id}" đã tồn tại`);
          }
          const created = db.insertKitchenStation({
            id,
            name,
            short_name: String(body.short_name || name).trim(),
            color: String(body.color || '#0284c7').trim(),
            sort_order: Number(body.sort_order) || 10,
            active: body.active === undefined ? 1 : body.active ? 1 : 0,
          });
          auditForReq(req, { action: 'station.create', entity_type: 'station', entity_id: created.id, detail: `Tạo khu bếp "${created.name}"` });
          return created;
        });
        const items = db.listKitchenStations();
        broadcastEvents([{ type: 'stations:updated', payload: { action: 'created', station, items } }]);
        sendJson(res, 201, { ok: true, station, items });
        return true;
      }

      if (pathname === '/api/admin/stations/assign' && method === 'POST') {
        requirePermission(req, 'admin:features');
        const body = await readJsonBody(req);
        const station_id = String(body.station_id || 'hot').trim();
        if (!db.getKitchenStationById(station_id)) {
          throw new ApiError(404, 'STATION_NOT_FOUND', `Không tìm thấy khu bếp "${station_id}"`);
        }
        const resAssign = db.tx(() => {
          const r = db.assignDishesToStation({
            item_ids: Array.isArray(body.item_ids) ? body.item_ids : [],
            category: String(body.category || '').trim(),
            tab: String(body.tab || '').trim(),
            station_id,
          });
          auditForReq(req, { action: 'station.assign', entity_type: 'station', entity_id: station_id, detail: `Gán ${r.updatedCount} món sang khu "${station_id}"` });
          return r;
        });
        const items = db.listMenuItems({ includeInactive: false });
        broadcastEvents([
          { type: 'stations:updated', payload: { action: 'assigned', ...resAssign } },
          { type: 'menu:updated', payload: { action: 'updated', items } },
        ]);
        sendJson(res, 200, { ok: true, ...resAssign });
        return true;
      }

      m = /^\/api\/admin\/stations\/([^/]+)$/.exec(pathname);
      if (m && (method === 'PATCH' || method === 'DELETE')) {
        requirePermission(req, 'admin:features');
        const stId = decodeURIComponent(m[1]).trim();
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const station = db.tx(() => {
            const upd = db.updateKitchenStation(stId, body);
            if (!upd) throw new ApiError(404, 'STATION_NOT_FOUND', 'Không tìm thấy khu bếp');
            auditForReq(req, { action: 'station.update', entity_type: 'station', entity_id: upd.id, detail: `Cập nhật khu bếp "${upd.name}"` });
            return upd;
          });
          const items = db.listKitchenStations();
          broadcastEvents([{ type: 'stations:updated', payload: { action: 'updated', station, items } }]);
          sendJson(res, 200, { ok: true, station, items });
          return true;
        }
        if (stId === 'hot') {
          throw new ApiError(409, 'CANNOT_DELETE_DEFAULT_STATION', 'Không thể xoá khu bếp mặc định (Bếp nóng)');
        }
        const okDel = db.tx(() => {
          const existing = db.getKitchenStationById(stId);
          if (!existing) throw new ApiError(404, 'STATION_NOT_FOUND', 'Không tìm thấy khu bếp');
          const ok = db.deleteKitchenStation(stId);
          auditForReq(req, { action: 'station.delete', entity_type: 'station', entity_id: stId, detail: `Xoá khu bếp "${existing.name}" (chuyển món về Bếp nóng)` });
          return ok;
        });
        const items = db.listKitchenStations();
        broadcastEvents([{ type: 'stations:updated', payload: { action: 'deleted', deletedId: stId, items } }]);
        sendJson(res, 200, { ok: okDel, deletedId: stId, items });
        return true;
      }

      // --- KDS VOICE BUMP ---
      if (pathname === '/api/kitchen/voice-bump' && method === 'POST') {
        requirePermission(req, 'action:kitchen_bump');
        const w7s = formatStoreSettings(db.getSettings());
        if (w7s.kds_voice_enabled !== 1) {
          throw new ApiError(403, 'FEATURE_DISABLED', 'Tính năng nhận diện giọng nói KDS đang tắt trong Cài đặt');
        }
        if (!voiceMod || typeof voiceMod.matchVoiceCommand !== 'function') {
          throw new ApiError(503, 'VOICE_MODULE_UNAVAILABLE', 'Module nhận diện giọng nói chưa sẵn sàng');
        }
        const body = await readJsonBody(req);
        const rawTranscript = String(body.transcript || '').trim();
        if (rawTranscript.length > 240) {
          sendJson(res, 200, {
            ok: true,
            matched: false,
            reason: 'TRANSCRIPT_TOO_LONG',
            message: 'Câu lệnh giọng nói vượt quá 240 ký tự — đã từ chối để tránh đáp nhầm món.',
          });
          return true;
        }
        const transcript = rawTranscript;
        const rawConf =
          body.confidence === undefined || body.confidence === null || body.confidence === ''
            ? NaN
            : toFiniteNumber(body.confidence);
        const confidence = Number.isFinite(rawConf) && rawConf >= 0 && rawConf <= 1 ? rawConf : 0;
        const stationFilter = String(body.station_id || '').trim();
        const wakePhrases = String(w7s.kds_voice_wake_phrases || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const openOrders = db.listHydratedOrders({ status: 'open' });
        const activeItems = [];
        for (const ord of openOrders) {
          for (const it of ord.items || []) {
            if (!it || !['pending', 'cooking'].includes(it.status)) continue;
            if (stationFilter && stationFilter !== 'all' && it.station_id !== stationFilter) continue;
            activeItems.push({ ...it, table_code: ord.table_code, table_name: ord.table_name, order_id: ord.id });
          }
        }
        const match = voiceMod.matchVoiceCommand(transcript, {
          activeItems,
          wakePhrases: wakePhrases.length ? wakePhrases : undefined,
          minConfidence: w7s.kds_voice_min_confidence,
          confidence,
        });
        if (!match.matched) {
          sendJson(res, 200, {
            ok: true,
            matched: false,
            reason: match.reason,
            tableCode: match.tableCode || null,
            dishQuery: match.dishQuery || null,
            candidates: match.candidates || [],
          });
          return true;
        }
        const nowIso = new Date().toISOString();
        const { updatedItem, hydratedOrder, allTables } = db.tx(() => {
          const target = db.getOrderItemById(match.item.id);
          if (!target) throw new ApiError(404, 'ORDER_ITEM_NOT_FOUND', 'Không tìm thấy món cần đáp');
          if (!['pending', 'cooking'].includes(target.status)) {
            throw new ApiError(409, 'ITEM_ALREADY_UPDATED', 'Món đã đổi trạng thái (đã ra/phục vụ/huỷ), vui lòng thử lại');
          }
          const upd = db.updateOrderItem(target.id, {
            status: 'ready_for_hall',
            cooking_at: target.cooking_at || nowIso,
            ready_at: nowIso,
          });
          db.updateOrder(target.order_id, { updated_at: nowIso });
          auditForReq(req, {
            action: 'kitchen.voice_bump',
            entity_type: 'order_item',
            entity_id: String(target.id),
            detail: `Đáp món bằng giọng nói "${transcript}" → Bàn ${match.tableCode} · ${target.dish_name} (score ${match.score})`,
          }, nowIso);
          return {
            updatedItem: upd,
            hydratedOrder: db.getHydratedOrder(target.order_id),
            allTables: db.getTablesWithSummary(),
          };
        });
        broadcastEvents([
          { type: 'order:item_status', payload: { orderId: hydratedOrder.id, tableCode: hydratedOrder.table_code, toStatus: 'ready_for_hall', item: updatedItem } },
          { type: 'item:ready', payload: { orderId: hydratedOrder.id, tableCode: hydratedOrder.table_code, item: updatedItem } },
          { type: 'order:updated', payload: { order: hydratedOrder } },
          { type: 'tables:updated', payload: { tables: allTables } },
        ]);
        sendJson(res, 200, {
          ok: true,
          matched: true,
          item: updatedItem,
          order: hydratedOrder,
          tableCode: match.tableCode,
          score: match.score,
          wakePhrase: match.wakePhrase,
        });
        return true;
      }

      // --- GROUP QR TABLE SESSIONS (EPHEMERAL PRIVACY) ---
      if (pathname === '/api/qr/session' && method === 'GET') {
        const w7s = formatStoreSettings(db.getSettings());
        const tableCode = String(url.searchParams.get('ban') || url.searchParams.get('table_code') || '').trim();
        const qrTok = String(url.searchParams.get('e') || url.searchParams.get('t') || url.searchParams.get('qr_token') || '').trim();
        const gt = String(url.searchParams.get('gt') || url.searchParams.get('guest_token') || '').trim();
        const { table: tbl, verified } = verifyGuestQrOrThrow(tableCode, qrTok, w7s);
        const sessions = db.listGuestSessionsByTable(tbl.code);
        const partySize = sessions.length > 0 ? Math.max(...sessions.map((s) => Number(s.party_size) || 1)) : 0;
        const youRow = gt
          ? sessions.find((s) => s.guest_token_hash === hashToken(gt))
          : (verified && verified.guestSession ? sessions.find((s) => s.id === verified.guestSession.id) : null);
        const openRaw = db.getOpenOrderByTableId(tbl.id);
        const fullOrder = openRaw ? db.getHydratedOrder(openRaw.id) : null;
        const isStaffViewer = auth.authenticated && auth.staff;
        const canSeeOrderDetails = Boolean(youRow || isStaffViewer || sessions.length === 0);
        const sharedItems = canSeeOrderDetails && fullOrder
          ? (fullOrder.items || []).filter((it) => it && it.status !== 'cancelled').map((it) => ({
              id: it.id,
              item_id: it.item_id,
              dish_name: it.dish_name,
              qty: it.qty,
              unit_price: it.unit_price,
              status: it.status,
              guest_label: it.guest_label || 'Dùng chung',
              is_mine: Boolean(youRow && it.guest_session_id === youRow.id),
            }))
          : [];
        sendJson(res, 200, {
          ok: true,
          enabled: w7s.qr_group_session_enabled === 1,
          active: sessions.length > 0,
          table_code: tbl.code,
          table_name: tbl.name,
          seats: tbl.seats,
          max_party_size: w7s.qr_max_party_size,
          party_size: partySize,
          joined_count: sessions.length,
          is_full: partySize > 0 && sessions.length >= partySize,
          is_member: Boolean(youRow),
          you: youRow ? { id: youRow.id, guest_name: youRow.guest_name, role: youRow.role } : null,
          members: sessions.map((s) => ({ id: s.id, guest_name: s.guest_name, role: s.role })),
          order: canSeeOrderDetails ? fullOrder : null,
          shared_items: sharedItems,
        });
        return true;
      }

      if (pathname === '/api/qr/session/join' && method === 'POST') {
        const w7s = formatStoreSettings(db.getSettings());
        enforcePanicLockdown(w7s);
        if (w7s.qr_group_session_enabled !== 1) {
          throw new ApiError(403, 'FEATURE_DISABLED', 'Tính năng gọi món nhóm QR đang tạm tắt');
        }
        const gChk = groupQrLimiter.check(`grp_join:${auth.ip}`);
        if (!gChk.allowed) {
          throw new ApiError(429, 'RATE_LIMITED', `Quá nhiều lượt tham gia bàn. Vui lòng thử lại sau ${gChk.retryAfterSec}s.`, { retryAfterSec: gChk.retryAfterSec }, { 'Retry-After': String(gChk.retryAfterSec) });
        }
        groupQrLimiter.recordFailure(`grp_join:${auth.ip}`);
        const body = await readJsonBody(req);
        const tableCode = String(body.table_code || body.ban || '').trim();
        checkHoneypot(body, req, tableCode);
        const { table: tbl } = verifyGuestQrOrThrow(tableCode, body.qr_token ?? body.e ?? body.t, w7s);
        const guestName = String(body.guest_name || '').trim().replace(/[<>]/g, '').slice(0, 32);
        if (!guestName) {
          throw new ApiError(400, 'INVALID_GUEST_NAME', 'Vui lòng nhập tên gọi ngắn của bạn (1–32 ký tự)');
        }
        const rawGuestToken = generateSessionToken();
        const guestTokenHash = hashToken(rawGuestToken);
        const nowIso = new Date().toISOString();
        const { session, members, partySize } = db.tx(() => {
          const existing = db.listGuestSessionsByTable(tbl.code);
          const openOrd = db.getOpenOrderByTableId(tbl.id);
          if (existing.length === 0) {
            const ps = parseStrictPartySize(body.party_size, w7s.qr_max_party_size);
            if (!Number.isFinite(ps)) {
              throw new ApiError(400, 'INVALID_PARTY_SIZE', `Số người phải là số nguyên từ 1 đến ${w7s.qr_max_party_size}`);
            }
            const created = db.insertGuestSession({
              table_code: tbl.code,
              order_id: openOrd ? openOrd.id : null,
              party_size: ps,
              guest_token_hash: guestTokenHash,
              guest_name: guestName,
              role: 'host',
            }, nowIso);
            return { session: created, members: [created], partySize: ps };
          }
          const curPartySize = Math.max(...existing.map((s) => Number(s.party_size) || 1));
          if (existing.length >= curPartySize) {
            throw new ApiError(409, 'PARTY_FULL', `Bàn đã đủ ${existing.length}/${curPartySize} khách — liên hệ nhân viên nếu đi thêm người`);
          }
          const created = db.insertGuestSession({
            table_code: tbl.code,
            order_id: openOrd ? openOrd.id : existing[0].order_id,
            party_size: curPartySize,
            guest_token_hash: guestTokenHash,
            guest_name: guestName,
            role: 'member',
          }, nowIso);
          return { session: created, members: [...existing, created], partySize: curPartySize };
        });
        const msg = `${guestName} đã tham gia bàn ${tbl.code} (${members.length}/${partySize})`;
        broadcastEvents([
          {
            type: 'group:updated',
            payload: {
              table_code: tbl.code,
              party_size: partySize,
              joined_count: members.length,
              members: members.map((m) => ({ id: m.id, guest_name: m.guest_name, role: m.role })),
              message: msg,
            },
          },
        ]);
        sendJson(res, 201, {
          ok: true,
          guest_token: rawGuestToken,
          you: { id: session.id, guest_name: session.guest_name, role: session.role },
          table_code: tbl.code,
          party_size: partySize,
          joined_count: members.length,
          members: members.map((m) => ({ id: m.id, guest_name: m.guest_name, role: m.role })),
          message: msg,
        });
        return true;
      }

      if (pathname === '/api/qr/session/update-qty' && method === 'POST') {
        const w7s = formatStoreSettings(db.getSettings());
        enforcePanicLockdown(w7s);
        if (w7s.qr_group_session_enabled !== 1) {
          throw new ApiError(403, 'FEATURE_DISABLED', 'Tính năng gọi món nhóm QR đang tạm tắt');
        }
        const gChk = groupQrLimiter.check(`grp_upd:${auth.ip}`);
        if (!gChk.allowed) {
          throw new ApiError(429, 'RATE_LIMITED', `Thao tác quá nhanh. Vui lòng thử lại sau ${gChk.retryAfterSec}s.`, { retryAfterSec: gChk.retryAfterSec }, { 'Retry-After': String(gChk.retryAfterSec) });
        }
        groupQrLimiter.recordFailure(`grp_upd:${auth.ip}`);
        const body = await readJsonBody(req);
        const tableCode = String(body.table_code || body.ban || '').trim();
        checkHoneypot(body, req, tableCode);
        const { table: tbl, verified } = verifyGuestQrOrThrow(tableCode, body.qr_token ?? body.e ?? body.t, w7s);
        const gt = String(body.guest_token ?? body.gt ?? '').trim();
        const guestSess = gt
          ? db.getGuestSessionByTokenHash(hashToken(gt))
          : (verified && verified.guestSession ? verified.guestSession : null);
        if (!guestSess || guestSess.table_code !== tbl.code) {
          throw new ApiError(403, 'GUEST_TOKEN_REQUIRED', 'Vui lòng tham gia bàn trước khi điều chỉnh số lượng món');
        }
        const actorName = guestSess.guest_name;
        const orderItemId = Number(body.order_item_id ?? body.item_id);
        const delta = body.delta !== undefined ? Math.round(toFiniteNumber(body.delta)) : NaN;
        const targetQty = body.qty !== undefined ? Math.round(toFiniteNumber(body.qty)) : NaN;
        if (!Number.isSafeInteger(orderItemId) || orderItemId < 1) {
          throw new ApiError(400, 'INVALID_ORDER_ITEM', 'Mã món trong đơn không hợp lệ');
        }
        const nowIso = new Date().toISOString();
        const { updatedItem, hydratedOrder, msg } = db.tx(() => {
          const item = db.getOrderItemById(orderItemId);
          if (!item) throw new ApiError(404, 'ORDER_ITEM_NOT_FOUND', 'Không tìm thấy món trong đơn');
          const ord = db.getOrderRaw(item.order_id);
          if (!ord || ord.status !== 'open' || ord.table_code !== tbl.code) {
            throw new ApiError(409, 'ORDER_NOT_OPEN', 'Món không thuộc đơn đang mở của bàn này');
          }
          if (!['pending', 'pending_approval'].includes(item.status)) {
            throw new ApiError(409, 'ITEM_LOCKED', 'Món đã vào bếp chế biến — vui lòng gọi nhân viên nếu cần đổi');
          }
          const nextQty = Number.isFinite(targetQty) ? targetQty : (Number.isFinite(delta) ? item.qty + delta : item.qty);
          if (nextQty > w7s.qr_max_qty_per_line) {
            throw new ApiError(400, 'ORDER_LIMIT_EXCEEDED', `Mỗi món tối đa ${w7s.qr_max_qty_per_line} phần`);
          }
          let upd;
          let message;
          if (nextQty <= 0) {
            const isOwnerOrHost =
              guestSess.role === 'host' ||
              (item.guest_session_id !== null && Number(item.guest_session_id) === Number(guestSess.id));
            if (!isOwnerOrHost) {
              throw new ApiError(403, 'FORBIDDEN', 'Chỉ người gọi món hoặc chủ bàn mới được xoá món khỏi đơn');
            }
            upd = db.updateOrderItem(item.id, { status: 'cancelled', cancelled_at: nowIso, cancel_reason: `${actorName} đã bỏ món` });
            message = `${actorName} đã xoá ${item.dish_name}`;
          } else {
            const diff = nextQty - item.qty;
            upd = db.updateOrderItem(item.id, { qty: nextQty });
            message = diff >= 0
              ? `${actorName} đã thêm ${Math.abs(diff)} ${item.dish_name}`
              : `${actorName} đã bớt ${Math.abs(diff)} ${item.dish_name}`;
          }
          db.updateOrder(ord.id, { updated_at: nowIso });
          return { updatedItem: upd, hydratedOrder: db.getHydratedOrder(ord.id), msg: message };
        });
        broadcastEvents([
          { type: 'group:updated', payload: { table_code: tbl.code, order_id: hydratedOrder.id, message: msg, item: updatedItem } },
          { type: 'order:updated', payload: { order: hydratedOrder } },
        ]);
        sendJson(res, 200, { ok: true, item: updatedItem, order: hydratedOrder, message: msg });
        return true;
      }

      m = /^\/api\/pos\/tables\/([^/]+)\/party-size$/.exec(pathname);
      if (m && method === 'PATCH') {
        if (auth.authenticated) {
          requireAnyPermission(req, ['action:hall_serve', 'action:pos_order', 'view:pos']);
        }
        const code = decodeURIComponent(m[1]).trim();
        const tbl = db.findTableByCode(code);
        if (!tbl) throw new ApiError(404, 'TABLE_NOT_FOUND', 'Không tìm thấy bàn');
        const body = await readJsonBody(req);
        const w7s = formatStoreSettings(db.getSettings());
        const ps = parseStrictPartySize(body.party_size, Math.max(30, w7s.qr_max_party_size));
        if (!Number.isFinite(ps)) {
          throw new ApiError(400, 'INVALID_PARTY_SIZE', 'Số khách không hợp lệ (1–30)');
        }
        const members = db.updateGroupPartySize(tbl.code, ps);
        const openOrd = db.getOpenOrderByTableId(tbl.id);
        if (openOrd) db.updateOrder(openOrd.id, { guest_count: ps, updated_at: new Date().toISOString() });
        db.updateTable(tbl.id, { guest_count: ps }, new Date().toISOString());
        broadcastEvents([
          { type: 'group:updated', payload: { table_code: tbl.code, party_size: ps, joined_count: members.length, message: `Nhân viên đã cập nhật bàn ${tbl.code} thành ${ps} khách` } },
          { type: 'tables:updated', payload: { tables: db.getTablesWithSummary() } },
        ]);
        sendJson(res, 200, { ok: true, table_code: tbl.code, party_size: ps, joined_count: members.length });
        return true;
      }

      // --- PAY-AT-TABLE VIETQR + SPLIT CHECK + PAYMENT CLAIMS ---
      if (pathname === '/api/qr/bill' && method === 'GET') {
        const w7s = formatStoreSettings(db.getSettings());
        const tableCode = String(url.searchParams.get('ban') || url.searchParams.get('table_code') || '').trim();
        const qrTok = String(url.searchParams.get('e') || url.searchParams.get('t') || url.searchParams.get('qr_token') || '').trim();
        const { table: tbl } = verifyGuestQrOrThrow(tableCode, qrTok, w7s);
        const openRaw = db.getOpenOrderByTableId(tbl.id);
        let order = openRaw ? db.getHydratedOrder(openRaw.id) : null;
        if (!order) {
          // Check most recently paid order for thank-you display
          const paidOrders = db.listHydratedOrders({ status: 'paid' }).filter((o) => o.table_code === tbl.code);
          order = paidOrders.length ? paidOrders[paidOrders.length - 1] : null;
        }
        const snap = buildBillSnapshot(tbl.code, order, w7s);
        sendJson(res, 200, {
          ok: true,
          table_code: tbl.code,
          table_name: tbl.name,
          order,
          ...snap,
          settings: {
            pay_at_table_enabled: w7s.pay_at_table_enabled,
            pay_split_equal_enabled: w7s.pay_split_equal_enabled,
            pay_split_by_item_enabled: w7s.pay_split_by_item_enabled,
            bank_name: w7s.bank_name,
            bank_bin: w7s.bank_bin,
            bank_account_no: w7s.bank_account,
            bank_account_name: w7s.bank_holder,
          },
        });
        return true;
      }

      if (pathname === '/api/qr/pay-claim' && method === 'POST') {
        const w7s = formatStoreSettings(db.getSettings());
        enforcePanicLockdown(w7s);
        if (w7s.pay_at_table_enabled !== 1) {
          throw new ApiError(403, 'FEATURE_DISABLED', 'Thanh toán QR tại bàn đang tạm tắt — vui lòng thanh toán tại quầy');
        }
        const pcChk = payClaimLimiter.check(`pay_claim:${auth.ip}`);
        if (!pcChk.allowed) {
          throw new ApiError(429, 'RATE_LIMITED', `Gửi yêu cầu thanh toán quá nhanh. Vui lòng thử lại sau ${pcChk.retryAfterSec}s.`, { retryAfterSec: pcChk.retryAfterSec }, { 'Retry-After': String(pcChk.retryAfterSec) });
        }
        payClaimLimiter.recordFailure(`pay_claim:${auth.ip}`);
        const body = await readJsonBody(req);
        const idem = checkIdempotencyReplay(req, res, 'POST', pathname, body);
        if (idem.replayed) return true;
        const tableCode = String(body.table_code || body.ban || '').trim();
        checkHoneypot(body, req, tableCode);
        const { table: tbl } = verifyGuestQrOrThrow(tableCode, body.qr_token ?? body.e ?? body.t, w7s);
        const openRaw = db.getOpenOrderByTableId(tbl.id);
        if (!openRaw) throw new ApiError(404, 'NO_ACTIVE_ORDER', 'Bàn hiện không có đơn cần thanh toán');
        const order = db.getHydratedOrder(openRaw.id);
        const existingPending = db.listQrPayments({ order_id: order.id, status: 'pending_verify', limit: 20 });
        if (existingPending.length >= 5) {
          throw new ApiError(429, 'TOO_MANY_PENDING_CLAIMS', 'Bàn đang có quá nhiều yêu cầu xác nhận chuyển khoản chờ duyệt — vui lòng đợi nhân viên kiểm tra');
        }
        const snap = buildBillSnapshot(tbl.code, order, w7s);
        if (snap.remaining <= 0) {
          throw new ApiError(409, 'ALREADY_PAID', 'Hoá đơn bàn này đã được thanh toán đủ');
        }
        const splitMode = ['full', 'equal', 'by_item'].includes(body.split_mode) ? body.split_mode : 'full';
        let amount = 0;
        let itemIds = [];
        let partLabel = String(body.part_label || '').trim().slice(0, 64);

        if (splitMode === 'full') {
          amount = snap.remaining;
          if (!partLabel) partLabel = 'Toàn bộ hoá đơn';
        } else if (splitMode === 'by_item') {
          if (w7s.pay_split_by_item_enabled !== 1) {
            throw new ApiError(403, 'FEATURE_DISABLED', 'Tính năng chia theo món đang tắt');
          }
          const reqIds = Array.isArray(body.item_ids) ? body.item_ids.map(Number).filter(Boolean) : [];
          if (!reqIds.length) throw new ApiError(400, 'EMPTY_ITEMS', 'Vui lòng chọn ít nhất 1 món để thanh toán');
          const paidSet = new Set((snap.paid_item_ids || []).map(Number));
          const alreadyPaid = reqIds.filter((id) => paidSet.has(id));
          if (alreadyPaid.length > 0) {
            throw new ApiError(409, 'ITEM_ALREADY_PAID', 'Một số món đã được thanh toán trước đó', { paid_item_ids: alreadyPaid });
          }
          const idSet = new Set(reqIds);
          let itemsSubtotal = 0;
          for (const it of order.items || []) {
            if (it && it.status !== 'cancelled' && idSet.has(Number(it.id))) {
              itemsSubtotal += (Number(it.unit_price) || 0) * (Number(it.qty) || 0);
              itemIds.push(Number(it.id));
            }
          }
          if (itemsSubtotal <= 0) throw new ApiError(400, 'INVALID_AMOUNT', 'Không tính được số tiền món đã chọn');
          // Prorate order-level discount/service/VAT ratio onto selected items (BE-016)
          const ordSub = order.totals ? Number(order.totals.subtotal) || 0 : 0;
          const ordGrand = order.totals ? Number(order.totals.grand_total) || 0 : 0;
          amount = ordSub > 0 ? Math.round((itemsSubtotal * ordGrand) / ordSub) : itemsSubtotal;
          if (amount > snap.remaining) amount = snap.remaining;
          if (!partLabel) partLabel = `Theo món (${itemIds.length} dòng)`;
        } else {
          // equal
          if (w7s.pay_split_equal_enabled !== 1) {
            throw new ApiError(403, 'FEATURE_DISABLED', 'Tính năng chia đều đang tắt');
          }
          const rawAmt = Math.round(toFiniteNumber(body.amount));
          if (!Number.isFinite(rawAmt) || rawAmt <= 0) {
            const parts = Math.max(1, Math.min(30, Math.round(toFiniteNumber(body.parts) || 2)));
            amount = Math.min(snap.remaining, Math.ceil(snap.remaining / parts));
          } else {
            amount = rawAmt;
          }
          if (!partLabel) partLabel = 'Chia đều';
        }
        if (amount <= 0 || amount > snap.remaining) {
          throw new ApiError(400, 'INVALID_AMOUNT', `Số tiền phải từ 1đ đến ${formatVndSpeech(snap.remaining)}đ`);
        }
        const cleanCode = tbl.code.replace(/[^A-Za-z0-9]/g, '').toUpperCase().padStart(2, '0');
        let transferRef = '';
        const suppliedRef = String(body.transfer_ref || '').trim().toUpperCase();
        if (suppliedRef) {
          const refPrefix = `HVB${cleanCode}`;
          if (
            /^HVB[A-Z0-9]{2,12}[0-9A-Z]{6,8}$/.test(suppliedRef) &&
            suppliedRef.startsWith(refPrefix) &&
            !db.getQrPaymentByRef(suppliedRef)
          ) {
            transferRef = suppliedRef;
          }
        }
        if (!transferRef) {
          for (let attempt = 0; attempt < 8; attempt++) {
            const cand = `HVB${cleanCode}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
            if (!db.getQrPaymentByRef(cand)) {
              transferRef = cand;
              break;
            }
          }
        }
        if (!transferRef) {
          transferRef = `HVB${cleanCode}${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        }
        const nowIso = new Date().toISOString();
        const payment = db.insertQrPayment({
          order_id: order.id,
          order_code: order.order_code,
          table_code: tbl.code,
          split_mode: splitMode,
          part_label: partLabel,
          amount,
          transfer_ref: transferRef,
          item_ids: itemIds,
          status: 'pending_verify',
          source: 'guest_claim',
          note: String(body.note || '').trim().slice(0, 200),
        }, nowIso);
        broadcastEvents([
          {
            type: 'payment:claimed',
            payload: {
              payment,
              tableCode: tbl.code,
              orderId: order.id,
              amount,
              remaining: Math.max(0, snap.remaining - amount),
              message: `Bàn ${tbl.code} báo đã chuyển khoản ${formatVndSpeech(amount)}đ (${transferRef})`,
            },
          },
        ]);
        sendJsonIdem(
          res,
          201,
          {
            ok: true,
            payment,
            transfer_ref: transferRef,
            remaining_after_verify: Math.max(0, snap.remaining - amount),
          },
          idem,
          'POST',
          pathname
        );
        return true;
      }

      if (pathname === '/api/pos/qr-payments' && method === 'GET') {
        if (auth.authenticated) {
          requirePermission(req, 'action:pos_qr_verify');
        }
        const statusFilter = String(url.searchParams.get('status') || '').trim();
        const items = db.listQrPayments({ status: statusFilter || undefined, limit: 200 });
        const orderCache = new Map();
        const enriched = items.map((p) => {
          if (!orderCache.has(p.order_id)) orderCache.set(p.order_id, db.getHydratedOrder(p.order_id));
          const ord = orderCache.get(p.order_id);
          const snap = buildBillSnapshot(p.table_code, ord, formatStoreSettings(db.getSettings()));
          return { ...p, remaining: snap.remaining, grand_total: snap.grand_total };
        });
        const all = db.listQrPayments({ limit: 500 });
        sendJson(res, 200, {
          ok: true,
          items: enriched,
          summary: {
            pendingCount: all.filter((p) => p.status === 'pending_verify').length,
            verifiedCount: all.filter((p) => p.status === 'verified').length,
            rejectedCount: all.filter((p) => p.status === 'rejected').length,
          },
        });
        return true;
      }

      m = /^\/api\/pos\/qr-payments\/([^/]+)\/verify$/.exec(pathname);
      if (m && method === 'POST') {
        const me = requirePermission(req, 'action:pos_qr_verify');
        const payId = parseEntityId(m[1], 'QR_PAYMENT_NOT_FOUND', 'Không tìm thấy yêu cầu thanh toán QR');
        const resVerify = executeVerifyQrPayment(payId, { verifier: me, source: 'pos' });
        sendJson(res, 200, { ok: true, ...resVerify });
        return true;
      }

      m = /^\/api\/pos\/qr-payments\/([^/]+)\/reject$/.exec(pathname);
      if (m && method === 'POST') {
        const me = requirePermission(req, 'action:pos_qr_verify');
        const payId = parseEntityId(m[1], 'QR_PAYMENT_NOT_FOUND', 'Không tìm thấy yêu cầu thanh toán QR');
        const body = await readJsonBody(req);
        const reason = String(body.reason || 'Chưa nhận được biến động số dư').trim();
        const nowIso = new Date().toISOString();
        const updated = db.tx(() => {
          const pay = db.getQrPaymentById(payId);
          if (!pay) throw new ApiError(404, 'QR_PAYMENT_NOT_FOUND', 'Không tìm thấy yêu cầu thanh toán QR');
          if (pay.status === 'verified') throw new ApiError(409, 'ALREADY_VERIFIED', 'Giao dịch này đã được xác nhận');
          const upd = db.updateQrPayment(pay.id, {
            status: 'rejected',
            note: reason,
            verified_at: nowIso,
            verified_by_id: me.id,
            verified_by_name: `${me.staff_code} · ${me.name}`,
          });
          auditForReq(req, {
            action: 'payment.qr_rejected',
            entity_type: 'qr_payment',
            entity_id: String(upd.id),
            detail: `Từ chối CK ${upd.transfer_ref} bàn ${upd.table_code} (${reason})`,
          }, nowIso);
          return upd;
        });
        broadcastEvents([{ type: 'payment:rejected', payload: { payment: updated, tableCode: updated.table_code } }]);
        sendJson(res, 200, { ok: true, payment: updated });
        return true;
      }

      // POST /api/webhooks/vietqr (secret-gated + fail-closed amount + optional HMAC/timestamp + event dedupe, BE-003)
      if (pathname === '/api/webhooks/vietqr' && method === 'POST') {
        const wChk = webhookLimiter.check(`wh:${auth.ip}`);
        if (!wChk.allowed) {
          throw new ApiError(429, 'RATE_LIMITED', `Quá nhiều yêu cầu webhook. Thử lại sau ${wChk.retryAfterSec}s.`, { retryAfterSec: wChk.retryAfterSec }, { 'Retry-After': String(wChk.retryAfterSec) });
        }
        webhookLimiter.recordFailure(`wh:${auth.ip}`);

        const expectedSecret = String(process.env.HV_VIETQR_WEBHOOK_SECRET || '').trim();
        if (!expectedSecret) {
          throw new ApiError(503, 'WEBHOOK_NOT_CONFIGURED', 'VietQR webhook chưa được cấu hình HV_VIETQR_WEBHOOK_SECRET');
        }

        const sigHeader = String(req.headers['x-webhook-signature'] || '').trim().toLowerCase();
        const tsHeader = String(req.headers['x-webhook-timestamp'] || '').trim();
        const headerSecret = String(req.headers['x-webhook-secret'] || '').trim();
        const authHeader = String(req.headers['authorization'] || '').trim();
        const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
        const suppliedSecret = headerSecret || bearer;

        let body;
        if (sigHeader) {
          const tsNum = Number(tsHeader);
          if (!Number.isFinite(tsNum) || Math.abs(Date.now() - (tsNum > 1e12 ? tsNum : tsNum * 1000)) > 5 * 60 * 1000) {
            throw new ApiError(401, 'INVALID_WEBHOOK_TIMESTAMP', 'Dấu thời gian webhook không hợp lệ hoặc đã hết hạn (±5 phút)');
          }
          body = await readJsonBody(req);
          const rawForSig = typeof req.rawBody === 'string' ? req.rawBody : JSON.stringify(body);
          const payloadStr = `${tsHeader}.${rawForSig}`;
          const expectedSig = crypto
            .createHmac('sha256', expectedSecret)
            .update(payloadStr, 'utf8')
            .digest('hex');
          const sigClean = sigHeader.replace(/^sha256=/, '');
          const a = Buffer.from(sigClean, 'utf8');
          const b = Buffer.from(expectedSig, 'utf8');
          if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
            throw new ApiError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Chữ ký HMAC webhook không hợp lệ');
          }
        } else {
          const a = Buffer.from(suppliedSecret, 'utf8');
          const b = Buffer.from(expectedSecret, 'utf8');
          if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
            throw new ApiError(401, 'INVALID_WEBHOOK_SECRET', 'Chữ ký/secret webhook không hợp lệ');
          }
          body = await readJsonBody(req);
        }

        const rawEvtId = String(req.headers['x-event-id'] || body.event_id || '').trim().slice(0, 96);
        const dedupeKey = rawEvtId ? `webhook_evt:${rawEvtId}` : '';
        const whRequestHash = hashRequestPayload(body);
        if (dedupeKey && typeof db.getIdempotencyKey === 'function') {
          const seen = db.getIdempotencyKey(dedupeKey);
          if (seen) {
            if (seen.request_hash && seen.request_hash !== whRequestHash) {
              throw new ApiError(
                409,
                'IDEMPOTENCY_KEY_REUSED',
                'event_id webhook đã được xử lý trước đó với nội dung/số tiền khác'
              );
            }
            sendJson(res, 200, JSON.parse(seen.response_json), { 'X-Idempotent-Replay': '1' });
            return true;
          }
        }

        const ref = String(body.transfer_ref || body.reference || body.description || '').trim().toUpperCase();
        if (!ref) throw new ApiError(400, 'MISSING_TRANSFER_REF', 'Thiếu mã nội dung chuyển khoản');

        // CRITICAL FIX BE-003: Fail closed on missing/null/empty/non-numeric/<=0 amount!
        const rawAmt = body.amount;
        const paidAmt =
          rawAmt === undefined || rawAmt === null || rawAmt === '' || typeof rawAmt === 'boolean'
            ? NaN
            : Math.round(toFiniteNumber(rawAmt));
        if (!Number.isFinite(paidAmt) || paidAmt <= 0) {
          throw new ApiError(400, 'AMOUNT_MISMATCH', 'Thiếu hoặc sai định dạng số tiền webhook (yêu cầu số nguyên dương)');
        }

        const matchPay = db.getQrPaymentByRef(ref);
        if (!matchPay) throw new ApiError(404, 'QR_PAYMENT_NOT_FOUND', `Không tìm thấy mã CK ${ref}`);
        if (paidAmt < Number(matchPay.amount)) {
          throw new ApiError(400, 'AMOUNT_MISMATCH', `Số tiền webhook (${paidAmt}) nhỏ hơn số tiền yêu cầu (${matchPay.amount})`);
        }
        const resVerify = executeVerifyQrPayment(matchPay.id, { verifier: null, source: 'webhook' });
        const payload = { ok: true, ...resVerify };
        if (dedupeKey && typeof db.saveIdempotencyKey === 'function') {
          try {
            db.saveIdempotencyKey({
              key: dedupeKey,
              method: 'POST',
              path: pathname,
              request_hash: hashRequestPayload(body),
              status_code: 200,
              response_json: JSON.stringify(payload),
              expires_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
            });
          } catch (_) {}
        }
        sendJson(res, 200, payload);
        return true;
      }

      // Unmatched /api/* route -> consistent JSON 404
      sendJson(res, 404, {
        ok: false,
        error: `Không tìm thấy API endpoint: ${method} ${pathname}`,
        code: 'API_NOT_FOUND',
        details: {},
      });
      return true;
    } catch (err) {
      if (!res.headersSent) {
        sendError(res, err);
      } else {
        res.destroy();
      }
      return true;
    }
  }

  handleApi.handle = handleApi;
  handleApi.qrCrypto = qrCrypto;
  handleApi.aiTranslator = aiTranslator;
  return handleApi;
}

module.exports = {
  createApiHandler,
  createApiRouter: createApiHandler,
  ApiError,
  assertOrderTotalsWithinBounds,
  MAX_VND,
  MAX_ORDER_VND,
  MAX_CASH_VND,
  MAX_ITEMS_PER_REQUEST,
  MAX_LINES_PER_ORDER,
  detectLanIps,
  buildNetworkInfo,
  computeRevenueReport,
};
