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

const SESSION_COOKIE_NAME = 'hv_session';
const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTIONS = Object.freeze({ N: 16384, r: 8, p: 1 });
const DEFAULT_SESSION_MAX_AGE_SEC = 12 * 60 * 60; // 12 hours
const HEX_RE = /^[0-9a-f]+$/i;
const PIN_RE = /^\d{4,8}$/;
const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;
const PURE_NEGATIVE_NUMBER_RE = /^-\d+(?:\.\d+)?$/;
const UNSAFE_COOKIE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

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

/**
 * Extracts a safe client IP address from the request.
 * Only trusts X-Forwarded-For (first hop) when TRUST_PROXY=1.
 */
function getClientIp(req) {
  if (!req) return '127.0.0.1';
  if (process.env.TRUST_PROXY === '1' && req.headers) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim().length > 0) {
      const firstHop = xff.split(',')[0].trim().replace(/[^\da-fA-F:._-]/g, '').slice(0, 64);
      if (firstHop) return firstHop;
    }
  }
  const remote =
    (req.socket && req.socket.remoteAddress) ||
    (req.connection && req.connection.remoteAddress) ||
    '';
  const cleaned = String(remote).trim().slice(0, 64);
  return cleaned || '127.0.0.1';
}

/**
 * Creates a sliding-window failure rate limiter with temporary lockout.
 *
 * @param {object} [options]
 * @param {number} [options.windowMs=900000]  Rolling observation window in ms (default 15m)
 * @param {number} [options.max=5]            Max failures allowed inside window before lock
 * @param {number} [options.lockMs=300000]    Lockout duration in ms once max reached (default 5m)
 */
function createRateLimiter({ windowMs = 15 * 60 * 1000, max = 5, lockMs = 5 * 60 * 1000 } = {}) {
  const safeWindowMs = Math.max(1000, Number(windowMs) || 15 * 60 * 1000);
  const safeMax = Math.max(1, Math.floor(Number(max) || 5));
  const safeLockMs = Math.max(1000, Number(lockMs) || 5 * 60 * 1000);
  const entries = new Map();

  function normalizeKey(key) {
    return String(key ?? 'unknown');
  }

  function pruneStale(now) {
    if (entries.size < 1000) return;
    const cutoff = now - safeWindowMs;
    for (const [k, rec] of entries.entries()) {
      const lockExpired = !rec.lockedUntil || rec.lockedUntil <= now;
      const latest = rec.timestamps.length > 0 ? rec.timestamps[rec.timestamps.length - 1] : 0;
      if (lockExpired && latest <= cutoff) {
        entries.delete(k);
      }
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
    pruneStale(now);
    const k = normalizeKey(key);
    let rec = entries.get(k);
    if (!rec) {
      rec = { timestamps: [], lockedUntil: 0 };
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

  return { check, recordFailure, reset, clearAll };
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
function getSecurityHeaders({ isApi = false, isPrivatePage = false, isHttps = false } = {}) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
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

const ROLE_PERMISSIONS = Object.freeze({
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
    'admin:backup',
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
 */
function normalizeRole(role) {
  const r = String(role || '').trim().toLowerCase();
  if (r === 'admin') return 'manager';
  return r;
}

/**
 * Checks whether `role` satisfies at least one entry in `allowedRoles`.
 * Hierarchy: manager (alias admin) > cashier / chef / kitchen / hall; chef >= kitchen.
 */
function hasRole(role, allowedRoles) {
  const userRole = normalizeRole(role);
  if (!userRole || !Object.prototype.hasOwnProperty.call(ROLE_PERMISSIONS, userRole)) {
    return false;
  }
  const list = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];
  if (list.length === 0) return false;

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
  } catch (_) {
    if (!cachedMemorySecret) {
      cachedMemorySecret = generated;
    }
    lastQrSecretSource = 'memory';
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
  CONTENT_SECURITY_POLICY,
  ROLE_PERMISSIONS,
  isValidPin,
  hashPin,
  verifyPin,
  generateSessionToken,
  hashToken,
  parseCookies,
  buildSessionCookie,
  buildClearSessionCookie,
  isRequestHttps,
  getClientIp,
  createRateLimiter,
  isSafeSameOrigin,
  getSecurityHeaders,
  applySecurityHeaders,
  sanitizeSpreadsheetCell,
  normalizeRole,
  hasRole,
  setQrSecretFile,
  getQrSecret,
  getQrSecretSource,
  signTableQrToken,
  verifyTableQrToken,
};
