'use strict';

/* ==========================================================================
   Hương Việt — Security Primitives (src/server/security.js)
   Zero external dependencies · Node.js built-in node:crypto only
   scrypt PIN hashing · SHA-256 session tokens · HttpOnly cookies · CSRF
   Sliding-window rate limiter · Security headers · CWE-1236 cell sanitizer
   ========================================================================== */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const qrCrypto = require('./qr-crypto');

const SESSION_COOKIE_NAME = 'hv_session';
const GUEST_SESSION_COOKIE_NAME = 'hv_guest_session';
const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTIONS = Object.freeze({ N: 16384, r: 8, p: 1 });
const DEFAULT_SESSION_MAX_AGE_SEC = 12 * 60 * 60; // 12 hours
const DEFAULT_GUEST_SESSION_MAX_AGE_SEC = qrCrypto.GUEST_SESSION_TTL_SEC; // 3 hours (10800s)
const HEX_RE = /^[0-9a-f]+$/i;
const PIN_RE = /^\d{4,8}$/;
const FORMULA_TRIGGER_RE = /^(?:\s*[=+\-@]|[\t\r\n])/;
const PURE_NEGATIVE_NUMBER_RE = /^-\d+(?:\.\d+)?$/;
const UNSAFE_COOKIE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UNSAFE_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const CONTENT_SECURITY_POLICY =
  "default-src 'self'; " +
  "script-src 'self' 'unsafe-inline'; " +
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
  "font-src 'self' data: https://fonts.gstatic.com; " +
  "img-src 'self' data: blob: https:; " +
  "connect-src 'self' ws: wss:; " +
  "frame-ancestors 'self'; " +
  "base-uri 'self'; " +
  "form-action 'self'";

/**
 * Validates that a staff PIN consists of 4 to 8 ASCII digits.
 * Rejects whitespace, letters, Unicode digits, booleans, and objects.
 */
function isValidPin(pin) {
  if (pin === null || pin === undefined || typeof pin === 'boolean' || typeof pin === 'object') {
    return false;
  }
  return PIN_RE.test(String(pin));
}

/**
 * Hashes a PIN using scrypt (N=16384, r=8, p=1, keylen=64) with a 16-byte random hex salt.
 * Returns { hash, salt } as lowercase hex strings.
 */
function hashPin(pin, existingSalt) {
  const salt =
    typeof existingSalt === 'string' && existingSalt.length > 0
      ? existingSalt
      : crypto.randomBytes(16).toString('hex');
  const hash = crypto
    .scryptSync(String(pin ?? ''), salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS)
    .toString('hex');
  return { hash, salt };
}

/**
 * Verifies a plaintext PIN against stored hex hash and salt in constant time.
 * Always returns a boolean and never throws on malformed inputs.
 */
function verifyPin(pin, storedHash, storedSalt) {
  try {
    if (pin === null || pin === undefined || typeof pin === 'boolean' || typeof pin === 'object') {
      return false;
    }
    if (typeof storedHash !== 'string' || typeof storedSalt !== 'string') {
      return false;
    }
    if (!storedHash || !storedSalt || storedHash.length !== SCRYPT_KEYLEN * 2 || !HEX_RE.test(storedHash)) {
      return false;
    }
    const storedBuf = Buffer.from(storedHash, 'hex');
    const derivedBuf = crypto.scryptSync(String(pin), storedSalt, SCRYPT_KEYLEN, SCRYPT_OPTIONS);
    if (storedBuf.length !== derivedBuf.length || storedBuf.length === 0) {
      return false;
    }
    return crypto.timingSafeEqual(storedBuf, derivedBuf);
  } catch (_) {
    return false;
  }
}

const MAX_CONCURRENT_SCRYPT = 4;
let activeScryptCount = 0;
const scryptWaitQueue = [];

function runScryptAsync(password, salt, keylen, options) {
  return new Promise((resolve, reject) => {
    const start = () => {
      activeScryptCount++;
      crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
        activeScryptCount--;
        const next = scryptWaitQueue.shift();
        if (next) next();
        if (err) reject(err);
        else resolve(derivedKey);
      });
    };
    if (activeScryptCount < MAX_CONCURRENT_SCRYPT) {
      start();
    } else {
      scryptWaitQueue.push(start);
    }
  });
}

/**
 * Asynchronous version of hashPin using crypto.scrypt with concurrency limiting
 * to prevent blocking the Node.js event loop under burst traffic (BE-017).
 */
async function hashPinAsync(pin, existingSalt) {
  const salt =
    typeof existingSalt === 'string' && existingSalt.length > 0
      ? existingSalt
      : crypto.randomBytes(16).toString('hex');
  const derived = await runScryptAsync(String(pin ?? ''), salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS);
  return { hash: derived.toString('hex'), salt };
}

/**
 * Asynchronous constant-time PIN verification using crypto.scrypt with concurrency limiting.
 * Always resolves to a boolean and never rejects on malformed inputs.
 */
async function verifyPinAsync(pin, storedHash, storedSalt) {
  try {
    if (pin === null || pin === undefined || typeof pin === 'boolean' || typeof pin === 'object') {
      return false;
    }
    if (typeof storedHash !== 'string' || typeof storedSalt !== 'string') {
      return false;
    }
    if (!storedHash || !storedSalt || storedHash.length !== SCRYPT_KEYLEN * 2 || !HEX_RE.test(storedHash)) {
      return false;
    }
    const storedBuf = Buffer.from(storedHash, 'hex');
    const derivedBuf = await runScryptAsync(String(pin), storedSalt, SCRYPT_KEYLEN, SCRYPT_OPTIONS);
    if (storedBuf.length !== derivedBuf.length || storedBuf.length === 0) {
      return false;
    }
    return crypto.timingSafeEqual(storedBuf, derivedBuf);
  } catch (_) {
    return false;
  }
}

/**
 * Recursively scans a parsed JSON value for prototype-pollution keys
 * (__proto__, constructor, prototype). Returns the offending key name or null.
 */
function findUnsafeJsonKey(value, maxDepth = 32, _depth = 0) {
  if (_depth > maxDepth) return '__depth_exceeded__';
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findUnsafeJsonKey(value[i], maxDepth, _depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (UNSAFE_JSON_KEYS.has(k)) return k;
    const hit = findUnsafeJsonKey(value[k], maxDepth, _depth + 1);
    if (hit) return hit;
  }
  return null;
}

/**
 * Generates a cryptographically strong 256-bit session token encoded as base64url.
 */
function generateSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Returns the lowercase SHA-256 hex digest of a raw session token.
 * Only this hash should ever be persisted in the database.
 */
function hashToken(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

/**
 * Safely parses a Cookie header string into a null-prototype key/value map.
 */
function parseCookies(cookieHeader) {
  const cookies = Object.create(null);
  if (typeof cookieHeader !== 'string' || cookieHeader.length === 0) {
    return cookies;
  }
  const pairs = cookieHeader.split(';');
  for (let i = 0; i < pairs.length; i++) {
    const part = pairs[i];
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (!key || UNSAFE_COOKIE_KEYS.has(key)) continue;
    let val = part.slice(eqIdx + 1).trim();
    if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
      val = val.slice(1, -1);
    }
    try {
      cookies[key] = decodeURIComponent(val);
    } catch (_) {
      cookies[key] = val;
    }
  }
  return cookies;
}

/**
 * Builds the Set-Cookie header value for an authenticated staff session.
 */
function buildSessionCookie(token, { maxAgeSec = DEFAULT_SESSION_MAX_AGE_SEC, isSecure = false } = {}) {
  const safeToken = String(token || '').replace(/[;\r\n\s]/g, '');
  const safeMaxAge = Math.max(0, Math.floor(Number(maxAgeSec) || 0));
  const parts = [
    `${SESSION_COOKIE_NAME}=${safeToken}`,
    'Path=/',
    `Max-Age=${safeMaxAge}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isSecure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/**
 * Builds the Set-Cookie header value that clears the staff session cookie.
 */
function buildClearSessionCookie({ isSecure = false } = {}) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isSecure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/**
 * Builds the Set-Cookie header value for an authenticated 3-hour guest table QR session.
 */
function buildGuestSessionCookie(
  token,
  { maxAgeSec = DEFAULT_GUEST_SESSION_MAX_AGE_SEC, isSecure = false } = {}
) {
  const safeToken = String(token || '').replace(/[;\r\n\s]/g, '');
  const safeMaxAge = Math.max(0, Math.floor(Number(maxAgeSec) || 0));
  const parts = [
    `${GUEST_SESSION_COOKIE_NAME}=${safeToken}`,
    'Path=/',
    `Max-Age=${safeMaxAge}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isSecure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/**
 * Builds the Set-Cookie header value that clears the guest table session cookie.
 */
function buildClearGuestSessionCookie({ isSecure = false } = {}) {
  const parts = [
    `${GUEST_SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isSecure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/**
 * Determines whether the incoming request arrived over HTTPS.
 * Trusts X-Forwarded-Proto only when TRUST_PROXY=1.
 */
function isRequestHttps(req) {
  if (!req) return false;
  if (req.socket && req.socket.encrypted === true) return true;
  if (process.env.TRUST_PROXY === '1' && req.headers) {
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    if (proto === 'https') return true;
  }
  return false;
}

const { normalizeIp } = require('./network');

/**
 * Extracts a safe client IP address from the request.
 * Only trusts X-Forwarded-For when TRUST_PROXY=1, parsing from the right
 * by TRUSTED_PROXY_HOPS (default 1) to prevent client-supplied spoofing (BE-009).
 */
function getClientIp(req) {
  if (!req) return '127.0.0.1';
  if (process.env.TRUST_PROXY === '1' && req.headers) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim().length > 0) {
      const rawHops = Math.floor(Number(process.env.TRUSTED_PROXY_HOPS));
      const hops = Number.isFinite(rawHops) && rawHops >= 1 ? rawHops : 1;
      const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length > 0) {
        const idx = Math.max(0, parts.length - hops);
        const norm = normalizeIp(parts[idx]);
        if (norm) return norm;
      }
    }
  }
  const remote =
    (req.socket && req.socket.remoteAddress) ||
    (req.connection && req.connection.remoteAddress) ||
    '';
  const normRemote = normalizeIp(String(remote));
  if (normRemote) return normRemote;
  const cleaned = String(remote).trim().slice(0, 64);
  return cleaned || '127.0.0.1';
}

/**
 * Creates a sliding-window failure rate limiter with temporary lockout
 * and bounded memory (maxEntries oldest-key eviction, BE-014).
 *
 * @param {object} [options]
 * @param {number} [options.windowMs=900000]   Rolling observation window in ms (default 15m)
 * @param {number} [options.max=5]             Max failures allowed inside window before lock
 * @param {number} [options.lockMs=300000]     Lockout duration in ms once max reached (default 5m)
 * @param {number} [options.maxEntries=10000]  Hard cap on tracked keys to prevent OOM DoS
 */
function createRateLimiter({
  windowMs = 15 * 60 * 1000,
  max = 5,
  lockMs = 5 * 60 * 1000,
  maxEntries = 10000,
} = {}) {
  const safeWindowMs = Math.max(1000, Number(windowMs) || 15 * 60 * 1000);
  const safeMax = Math.max(1, Math.floor(Number(max) || 5));
  const safeLockMs = Math.max(1000, Number(lockMs) || 5 * 60 * 1000);
  const safeMaxEntries = Math.max(100, Math.floor(Number(maxEntries) || 10000));
  const entries = new Map();
  let lastPruneAt = 0;

  function normalizeKey(key) {
    return String(key ?? 'unknown').slice(0, 128);
  }

  function pruneStale(now, force = false) {
    if (!force && entries.size < 1000) return;
    if (!force && now - lastPruneAt < 5000 && entries.size < safeMaxEntries) return;
    lastPruneAt = now;
    const cutoff = now - safeWindowMs;
    for (const [k, rec] of entries.entries()) {
      const lockExpired = !rec.lockedUntil || rec.lockedUntil <= now;
      const latest = rec.timestamps.length > 0 ? rec.timestamps[rec.timestamps.length - 1] : 0;
      if (lockExpired && latest <= cutoff) {
        entries.delete(k);
      }
    }
    // Hard cap eviction: remove oldest insertion-order keys if still above safeMaxEntries
    while (entries.size >= safeMaxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
  }

  function trimEntry(rec, now) {
    const cutoff = now - safeWindowMs;
    while (rec.timestamps.length > 0 && rec.timestamps[0] <= cutoff) {
      rec.timestamps.shift();
    }
    if (rec.lockedUntil && rec.lockedUntil <= now) {
      rec.lockedUntil = 0;
    }
  }

  function snapshot(rec, now) {
    if (!rec) {
      return { allowed: true, locked: false, count: 0, remaining: safeMax, retryAfterSec: 0 };
    }
    const locked = rec.lockedUntil > now;
    const retryAfterSec = locked ? Math.max(1, Math.ceil((rec.lockedUntil - now) / 1000)) : 0;
    const count = rec.timestamps.length;
    const remaining = locked ? 0 : Math.max(0, safeMax - count);
    return {
      allowed: !locked,
      locked,
      count,
      remaining,
      retryAfterSec,
    };
  }

  function check(key) {
    const now = Date.now();
    const k = normalizeKey(key);
    const rec = entries.get(k);
    if (!rec) return snapshot(null, now);
    trimEntry(rec, now);
    if (!rec.lockedUntil && rec.timestamps.length === 0) {
      entries.delete(k);
      return snapshot(null, now);
    }
    return snapshot(rec, now);
  }

  function recordFailure(key) {
    const now = Date.now();
    pruneStale(now, entries.size >= safeMaxEntries);
    const k = normalizeKey(key);
    let rec = entries.get(k);
    if (!rec) {
      rec = { timestamps: [], lockedUntil: 0 };
      entries.set(k, rec);
    } else {
      // Refresh insertion order for approximate LRU eviction
      entries.delete(k);
      entries.set(k, rec);
    }
    trimEntry(rec, now);
    rec.timestamps.push(now);
    if (rec.timestamps.length >= safeMax) {
      rec.lockedUntil = now + safeLockMs;
    }
    return snapshot(rec, now);
  }

  function reset(key) {
    entries.delete(normalizeKey(key));
  }

  function clearAll() {
    entries.clear();
  }

  return { check, recordFailure, reset, clearAll, size: () => entries.size };
}

function getExpectedRequestHost(req) {
  if (!req || !req.headers) return '';
  if (process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-host']) {
    return String(req.headers['x-forwarded-host']).split(',')[0].trim().toLowerCase();
  }
  return String(req.headers.host || '').trim().toLowerCase();
}

/**
 * Validates Origin (or Referer when Origin is absent) against the request Host header.
 * Allows requests with neither Origin nor Referer (non-browser CLI/curl/test clients).
 * Blocks mismatched origins, invalid URLs, non-http(s) schemes, and opaque "null" origins.
 */
function isSafeSameOrigin(req) {
  if (!req || !req.headers) return true;
  const originHeader = req.headers.origin;
  const refererHeader = req.headers.referer;
  const hasOrigin = originHeader !== undefined && originHeader !== null && String(originHeader).trim() !== '';
  const hasReferer = refererHeader !== undefined && refererHeader !== null && String(refererHeader).trim() !== '';

  if (!hasOrigin && !hasReferer) {
    return true;
  }

  const expectedHost = getExpectedRequestHost(req);
  if (!expectedHost) return false;

  const candidate = hasOrigin ? String(originHeader).trim() : String(refererHeader).trim();
  if (candidate.toLowerCase() === 'null') return false;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    return parsed.host.toLowerCase() === expectedHost;
  } catch (_) {
    return false;
  }
}

/**
 * Returns the standard security headers map for the given response profile.
 */
function getSecurityHeaders({
  isApi = false,
  isPrivatePage = false,
  isHttps = false,
  allowMicrophone = false,
  allowCamera = false,
} = {}) {
  const camPolicy = allowCamera ? 'camera=(self)' : 'camera=()';
  const micPolicy = allowMicrophone ? 'microphone=(self)' : 'microphone=()';
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': `${camPolicy}, ${micPolicy}, geolocation=()`,
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  };
  if (isPrivatePage || isApi) {
    headers['X-Robots-Tag'] = 'noindex, nofollow';
  }
  if (isApi) {
    headers['Cache-Control'] = 'no-store';
  }
  if (isHttps) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  return headers;
}

/**
 * Applies security headers directly to a Node http.ServerResponse.
 */
function applySecurityHeaders(res, options = {}) {
  if (!res || res.headersSent || typeof res.setHeader !== 'function') return;
  const headers = getSecurityHeaders(options);
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i++) {
    res.setHeader(keys[i], headers[keys[i]]);
  }
}

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) for inline text cells.
 * Prefixes values starting with =, +, -, @, \t, or \r with a single quote ('),
 * except pure negative numeric literals such as -123 or -45.67.
 */
function sanitizeSpreadsheetCell(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (str.length === 0) return '';
  if (FORMULA_TRIGGER_RE.test(str) && !PURE_NEGATIVE_NUMBER_RE.test(str)) {
    return `'${str}`;
  }
  return str;
}

const PERMISSIONS_CATALOG = Object.freeze([
  // --- view (Hiển thị màn hình · 5) ---
  Object.freeze({ key: 'view:kitchen', group: 'view', label: 'Màn hình Bếp (KDS)', desc: 'Truy cập giao diện chế biến món tại bếp (/kitchen)' }),
  Object.freeze({ key: 'view:hall', group: 'view', label: 'Màn hình Phục vụ (Hall)', desc: 'Truy cập giao diện chạy bàn & nhận món (/hall)' }),
  Object.freeze({ key: 'view:pos', group: 'view', label: 'Màn hình Thu ngân (POS)', desc: 'Truy cập giao diện bán hàng & thu ngân (/pos)' }),
  Object.freeze({ key: 'view:admin', group: 'view', label: 'Trang Quản trị (Admin)', desc: 'Truy cập khu vực quản trị quán (/admin)' }),
  Object.freeze({ key: 'view:clock', group: 'view', label: 'Màn hình Chấm công', desc: 'Truy cập kiosk chấm công nhân viên (/clock)' }),

  // --- admin (Tab con Quản trị · 11) ---
  Object.freeze({ key: 'admin:reports', group: 'admin', label: 'Báo cáo & Doanh thu', desc: 'Xem KPI doanh thu, biểu đồ và thống kê bán hàng' }),
  Object.freeze({ key: 'admin:invoices', group: 'admin', label: 'Sổ Hoá đơn & Ca làm', desc: 'Xem lịch sử hoá đơn, Z-Report và biến động két tiền' }),
  Object.freeze({ key: 'admin:menu', group: 'admin', label: 'Thực đơn, Topping & BOM', desc: 'Thêm/sửa món ăn, tuỳ chọn, allergen và định lượng công thức' }),
  Object.freeze({ key: 'admin:inventory', group: 'admin', label: 'Kho nguyên liệu', desc: 'Quản lý tồn kho, nhập/xuất và kiểm kê nguyên liệu' }),
  Object.freeze({ key: 'admin:crm', group: 'admin', label: 'Khách hàng & Đặt bàn', desc: 'Quản lý danh sách khách hàng CRM và lịch đặt bàn' }),
  Object.freeze({ key: 'admin:staff', group: 'admin', label: 'Nhân viên & Chấm công', desc: 'Quản lý hồ sơ nhân sự, lịch làm và bảng chấm công' }),
  Object.freeze({ key: 'admin:promos', group: 'admin', label: 'Khuyến mãi & Voucher', desc: 'Tạo và quản lý mã giảm giá, chương trình ưu đãi' }),
  Object.freeze({ key: 'admin:features', group: 'admin', label: 'Công tắc tính năng', desc: 'Bật/tắt khu bếp, giọng nói KDS, gọi món nhóm và thanh toán tại bàn' }),
  Object.freeze({ key: 'admin:tables', group: 'admin', label: 'Sơ đồ bàn & Mã QR', desc: 'Cấu hình khu vực bàn, in và xoay mã QR HMAC' }),
  Object.freeze({ key: 'admin:settings', group: 'admin', label: 'Cài đặt quán & Két tiền', desc: 'Chỉnh thông tin quán, VietQR, máy in ESC/POS và bảo mật QR' }),
  Object.freeze({ key: 'admin:audit', group: 'admin', label: 'Nhật ký & Bảo mật', desc: 'Xem audit_logs bất biến, cảnh báo bất thường và cách ly mạng' }),

  // --- action (Thao tác vận hành & nhạy cảm · 16) ---
  Object.freeze({ key: 'action:kitchen_bump', group: 'action', label: 'Ra món / Đáp món (KDS)', desc: 'Chuyển trạng thái nấu, đáp món sẵn sàng và ra lệnh giọng nói' }),
  Object.freeze({ key: 'action:hall_serve', group: 'action', label: 'Bưng món / Phục vụ (Hall)', desc: 'Đánh dấu món đã bưng ra bàn và xử lý chuông gọi phục vụ' }),
  Object.freeze({ key: 'action:qr_approve', group: 'action', label: 'Duyệt đơn QR từ xa', desc: 'Chấp nhận hoặc từ chối đơn gọi món QR trong hàng đợi duyệt' }),
  Object.freeze({ key: 'action:pos_order', group: 'action', label: 'Tạo đơn & thêm món (POS)', desc: 'Lập đơn tại quầy, chuyển/gộp/tách bàn và sửa số lượng khách' }),
  Object.freeze({ key: 'action:pos_checkout', group: 'action', label: 'Thanh toán hoá đơn (POS)', desc: 'Thu tiền mặt, chuyển khoản QR hoặc thẻ và xuất hoá đơn' }),
  Object.freeze({ key: 'action:pos_qr_verify', group: 'action', label: 'Xác nhận VietQR tại bàn', desc: 'Duyệt hoặc từ chối yêu cầu xác nhận chuyển khoản của khách' }),
  Object.freeze({ key: 'action:pos_discount_high', group: 'action', label: 'Giảm giá cao (> 20%)', desc: 'Áp mức chiết khấu trên 20% mà không cần PIN duyệt của Quản lý' }),
  Object.freeze({ key: 'action:pos_void_cancel', group: 'action', label: 'Huỷ món / Huỷ đơn', desc: 'Huỷ món đã gửi bếp hoặc huỷ đơn mở không cần PIN duyệt' }),
  Object.freeze({ key: 'action:pos_invoice_adjust', group: 'action', label: 'Điều chỉnh / Hoàn hoá đơn', desc: 'Áp giảm giá bù, đổi PT thanh toán, hoàn tiền hoặc huỷ HĐ đã TT' }),
  Object.freeze({ key: 'action:shift_open_close', group: 'action', label: 'Mở / Đóng ca thu ngân', desc: 'Mở ca, đếm mệnh giá tiền VNĐ và chốt Z-Report cuối ca' }),
  Object.freeze({ key: 'action:cash_movement_high', group: 'action', label: 'Nộp két / Chi vặt > 200k', desc: 'Ghi nhận nộp két an toàn hoặc chi vặt lớn không cần PIN duyệt' }),
  Object.freeze({ key: 'action:drawer_no_sale', group: 'action', label: 'Mở két không bán hàng', desc: 'Kích xung mở két tiền mặt thủ công (No-Sale / Test Pulse)' }),
  Object.freeze({ key: 'action:staff_reset_pin', group: 'action', label: 'Đặt lại PIN nhân viên', desc: 'Reset mã PIN và thu hồi phiên đăng nhập của nhân viên' }),
  Object.freeze({ key: 'action:attendance_adjust', group: 'action', label: 'Điều chỉnh chấm công', desc: 'Sửa giờ vào/ra, tăng ca kèm lý do bắt buộc trong nhật ký' }),
  Object.freeze({ key: 'action:backup_export', group: 'action', label: 'Xuất sao lưu dữ liệu', desc: 'Tải file backup JSON toàn hệ thống và xuất báo cáo Excel (.xlsx)' }),
  Object.freeze({ key: 'action:permissions_manage', group: 'action', label: 'Quản lý phân quyền', desc: 'Cấu hình quyền mặc định theo vai trò và ghi đè quyền từng nhân viên' }),
]);

const ALL_PERMISSION_KEYS = Object.freeze(PERMISSIONS_CATALOG.map((p) => p.key));
const ALL_PERMISSION_KEYS_SET = new Set(ALL_PERMISSION_KEYS);

const CONFIGURABLE_ROLES = Object.freeze(['manager', 'cashier', 'chef', 'kitchen', 'hall']);

const DEFAULT_ROLE_PERMISSIONS = Object.freeze({
  owner: Object.freeze([...ALL_PERMISSION_KEYS]),
  manager: Object.freeze(ALL_PERMISSION_KEYS.filter((k) => k !== 'action:permissions_manage')),
  cashier: Object.freeze([
    'view:pos',
    'view:clock',
    'action:pos_order',
    'action:pos_checkout',
    'action:pos_qr_verify',
    'action:qr_approve',
    'action:shift_open_close',
  ]),
  chef: Object.freeze([
    'view:kitchen',
    'view:hall',
    'view:clock',
    'action:kitchen_bump',
    'action:hall_serve',
  ]),
  kitchen: Object.freeze([
    'view:kitchen',
    'view:clock',
    'action:kitchen_bump',
  ]),
  hall: Object.freeze([
    'view:hall',
    'view:clock',
    'action:hall_serve',
    'action:qr_approve',
  ]),
});

const ROLE_PERMISSIONS = Object.freeze({
  owner: Object.freeze([
    'owner',
    'manager',
    'admin',
    'cashier',
    'chef',
    'kitchen',
    'hall',
    'orders:read',
    'orders:write',
    'orders:cancel',
    'orders:void_item',
    'orders:checkout',
    'orders:kitchen',
    'orders:serve',
    'discount:high',
    'tables:manage',
    'shifts:manage',
    'alerts:resolve',
    'admin:menu',
    'admin:inventory',
    'admin:recipes',
    'admin:staff',
    'admin:attendance',
    'admin:settings',
    'admin:reports',
    'admin:audit',
    'admin:security',
    'action:backup_export',
    ...ALL_PERMISSION_KEYS,
  ]),
  manager: Object.freeze([
    'manager',
    'admin',
    'cashier',
    'chef',
    'kitchen',
    'hall',
    'orders:read',
    'orders:write',
    'orders:cancel',
    'orders:void_item',
    'orders:checkout',
    'orders:kitchen',
    'orders:serve',
    'discount:high',
    'tables:manage',
    'shifts:manage',
    'alerts:resolve',
    'admin:menu',
    'admin:inventory',
    'admin:recipes',
    'admin:staff',
    'admin:attendance',
    'admin:settings',
    'admin:reports',
    'admin:audit',
    'admin:security',
    'action:backup_export',
  ]),
  cashier: Object.freeze([
    'cashier',
    'orders:read',
    'orders:write',
    'orders:checkout',
    'tables:manage',
    'shifts:manage',
    'alerts:resolve',
  ]),
  chef: Object.freeze([
    'chef',
    'kitchen',
    'orders:read',
    'orders:kitchen',
  ]),
  kitchen: Object.freeze([
    'kitchen',
    'orders:read',
    'orders:kitchen',
  ]),
  hall: Object.freeze([
    'hall',
    'orders:read',
    'orders:serve',
    'alerts:resolve',
  ]),
});

/**
 * Normalizes a role string, mapping legacy 'admin' alias to 'manager'.
 * 'owner' stays 'owner' at the top of the hierarchy.
 */
function normalizeRole(role) {
  const r = String(role || '').trim().toLowerCase();
  if (r === 'admin') return 'manager';
  return r;
}

/**
 * Checks whether `role` satisfies at least one entry in `allowedRoles`.
 * Hierarchy: owner > manager (alias admin) > cashier / chef / kitchen / hall; chef >= kitchen.
 */
function hasRole(role, allowedRoles) {
  const userRole = normalizeRole(role);
  if (!userRole || !Object.prototype.hasOwnProperty.call(ROLE_PERMISSIONS, userRole)) {
    return false;
  }
  const list = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];
  if (list.length === 0) return false;
  if (userRole === 'owner') return true;

  const userPerms = ROLE_PERMISSIONS[userRole];
  for (let i = 0; i < list.length; i++) {
    const required = normalizeRole(list[i]);
    if (!required) continue;
    if (userRole === required || userPerms.includes(required)) {
      return true;
    }
  }
  return false;
}

/**
 * Filters a custom permission override map so only valid keys with 'allow' | 'deny' remain.
 * Any 'inherit', null, undefined, or unknown key is omitted/deleted cleanly.
 */
function sanitizeCustomPermissions(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return out;
  }
  const keys = Object.keys(input);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (!ALL_PERMISSION_KEYS_SET.has(key)) continue;
    const rawVal = input[key];
    if (typeof rawVal !== 'string') continue;
    const val = rawVal.trim().toLowerCase();
    if (val === 'allow' || val === 'deny') {
      out[key] = val;
    }
  }
  return out;
}

/**
 * Resolves the sorted effective permission key list for a role plus optional
 * per-role defaults map and per-staff custom allow/deny overrides.
 * - `owner` always receives all 32 permissions immutably.
 * - `action:permissions_manage` is excluded by default for non-owners unless explicitly allowed.
 */
function resolveEffectivePermissions(role, rolePermsMap, customPerms) {
  const normRole = normalizeRole(role);
  if (normRole === 'owner') {
    return [...ALL_PERMISSION_KEYS].sort();
  }

  const hasCustomRoleList =
    rolePermsMap &&
    typeof rolePermsMap === 'object' &&
    Object.prototype.hasOwnProperty.call(rolePermsMap, normRole) &&
    Array.isArray(rolePermsMap[normRole]);

  const base = hasCustomRoleList
    ? rolePermsMap[normRole]
    : Object.prototype.hasOwnProperty.call(DEFAULT_ROLE_PERMISSIONS, normRole)
    ? DEFAULT_ROLE_PERMISSIONS[normRole]
    : [];

  const effective = new Set();
  for (let i = 0; i < base.length; i++) {
    const key = base[i];
    if (!ALL_PERMISSION_KEYS_SET.has(key)) continue;
    if (key === 'action:permissions_manage') continue;
    effective.add(key);
  }

  const cleanOverrides = sanitizeCustomPermissions(customPerms);
  const overrideKeys = Object.keys(cleanOverrides);
  for (let i = 0; i < overrideKeys.length; i++) {
    const key = overrideKeys[i];
    if (cleanOverrides[key] === 'allow') {
      effective.add(key);
    } else if (cleanOverrides[key] === 'deny') {
      effective.delete(key);
    }
  }

  return Array.from(effective).sort();
}

/**
 * Safely checks whether a user object or role string holds `permKey`.
 * `owner` always returns true. Never throws on malformed input.
 */
function hasPermission(userOrRole, permKey, rolePermsMap) {
  if (typeof permKey !== 'string' || !permKey) return false;

  if (typeof userOrRole === 'string') {
    const normRole = normalizeRole(userOrRole);
    if (normRole === 'owner') return true;
    return resolveEffectivePermissions(normRole, rolePermsMap, {}).includes(permKey);
  }

  if (!userOrRole || typeof userOrRole !== 'object') {
    return false;
  }

  const normRole = normalizeRole(userOrRole.role);
  if (normRole === 'owner' || userOrRole.is_owner === true) {
    return true;
  }

  if (Array.isArray(userOrRole.permissions)) {
    return userOrRole.permissions.includes(permKey);
  }
  if (Array.isArray(userOrRole.effective_permissions)) {
    return userOrRole.effective_permissions.includes(permKey);
  }

  let custom = userOrRole.custom_permissions;
  if (!custom && typeof userOrRole.custom_permissions_json === 'string') {
    try {
      custom = JSON.parse(userOrRole.custom_permissions_json);
    } catch (_) {
      custom = {};
    }
  }
  return resolveEffectivePermissions(normRole, rolePermsMap, custom).includes(permKey);
}

const DEFAULT_QR_SECRET_FILE = path.join(__dirname, '..', '..', 'data', '.qr_secret');
let qrSecretFilePath = DEFAULT_QR_SECRET_FILE;
let cachedFileSecretPath = null;
let cachedFileSecretValue = null;
let cachedMemorySecret = null;
let lastQrSecretSource = 'file';

/**
 * Configures the file path used to persist the auto-generated QR HMAC secret (0o600).
 * Pass null to keep the secret purely in memory (useful for ephemeral :memory: tests).
 */
function setQrSecretFile(filePath) {
  const next = filePath === null ? null : String(filePath || '').trim() || DEFAULT_QR_SECRET_FILE;
  if (next !== qrSecretFilePath) {
    qrSecretFilePath = next;
    cachedFileSecretPath = null;
    cachedFileSecretValue = null;
  }
}

/**
 * Returns the active QR HMAC secret source ('env' | 'file' | 'memory').
 */
function getQrSecretSource() {
  if (typeof process.env.HV_QR_SECRET === 'string' && process.env.HV_QR_SECRET.trim().length > 0) {
    return 'env';
  }
  return lastQrSecretSource;
}

/**
 * Returns the HMAC secret used to sign table QR tokens.
 * Priority: HV_QR_SECRET env var -> persisted 0o600 secret file -> in-memory random 32B hex.
 */
function getQrSecret() {
  const envSecret = process.env.HV_QR_SECRET;
  if (typeof envSecret === 'string' && envSecret.trim().length > 0) {
    lastQrSecretSource = 'env';
    return envSecret.trim();
  }

  if (!qrSecretFilePath) {
    if (!cachedMemorySecret) {
      cachedMemorySecret = crypto.randomBytes(32).toString('hex');
    }
    lastQrSecretSource = 'memory';
    return cachedMemorySecret;
  }

  if (cachedFileSecretPath === qrSecretFilePath && cachedFileSecretValue) {
    lastQrSecretSource = 'file';
    return cachedFileSecretValue;
  }

  try {
    if (fs.existsSync(qrSecretFilePath)) {
      const existing = fs.readFileSync(qrSecretFilePath, 'utf8').trim();
      if (existing.length >= 32) {
        cachedFileSecretPath = qrSecretFilePath;
        cachedFileSecretValue = existing;
        lastQrSecretSource = 'file';
        return existing;
      }
    }
  } catch (_) {}

  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(path.dirname(qrSecretFilePath), { recursive: true });
    fs.writeFileSync(qrSecretFilePath, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
    try {
      fs.chmodSync(qrSecretFilePath, 0o600);
    } catch (_) {}
    cachedFileSecretPath = qrSecretFilePath;
    cachedFileSecretValue = generated;
    lastQrSecretSource = 'file';
    return generated;
  } catch (err) {
    if (!cachedMemorySecret) {
      cachedMemorySecret = generated;
    }
    lastQrSecretSource = 'memory';
    console.error(
      '[Hương Việt][SECURITY] KHÔNG THỂ ghi file .qr_secret (%s): đang dùng khoá HMAC tạm trong bộ nhớ! Tất cả mã QR đã in sẽ vô hiệu khi khởi động lại. Đặt HV_QR_SECRET trong biến môi trường.',
      err && err.message ? err.message : err
    );
    return cachedMemorySecret;
  }
}

/**
 * Signs a table QR token using HMAC-SHA256 truncated to 16 base64url chars (96 bits).
 */
function signTableQrToken(tableCode, version = 1) {
  const code = String(tableCode || '').trim().toUpperCase();
  const ver = Math.max(1, Math.floor(Number(version) || 1));
  const payload = `table:${code}:v${ver}`;
  return crypto
    .createHmac('sha256', getQrSecret())
    .update(payload, 'utf8')
    .digest('base64url')
    .slice(0, 16);
}

/**
 * Verifies a table QR token in constant time. Never throws on malformed input.
 */
function verifyTableQrToken(tableCode, token, version = 1) {
  try {
    if (typeof token !== 'string' || token.length !== 16) return false;
    const code = String(tableCode || '').trim();
    if (!code) return false;
    const expected = signTableQrToken(code, version);
    const a = Buffer.from(token, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || a.length !== 16) return false;
    return crypto.timingSafeEqual(a, b);
  } catch (_) {
    return false;
  }
}

module.exports = {
  SESSION_COOKIE_NAME,
  GUEST_SESSION_COOKIE_NAME,
  DEFAULT_GUEST_SESSION_MAX_AGE_SEC,
  CONTENT_SECURITY_POLICY,
  PERMISSIONS_CATALOG,
  ALL_PERMISSION_KEYS,
  CONFIGURABLE_ROLES,
  DEFAULT_ROLE_PERMISSIONS,
  ROLE_PERMISSIONS,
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
  getSecurityHeaders,
  applySecurityHeaders,
  sanitizeSpreadsheetCell,
  normalizeRole,
  hasRole,
  sanitizeCustomPermissions,
  resolveEffectivePermissions,
  hasPermission,
  setQrSecretFile,
  getQrSecret,
  getQrSecretSource,
  signTableQrToken,
  verifyTableQrToken,
  qrCrypto,
  createQrCryptoManager: qrCrypto.createQrCryptoManager,
};
