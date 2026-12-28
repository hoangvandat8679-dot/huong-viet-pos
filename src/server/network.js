'use strict';

/* ==========================================================================
   Hương Việt — Network Isolation & CIDR Policy (src/server/network.js)
   Zero external dependencies · IPv4/IPv6 CIDR matching · Dual-port routing
   Stealth 404 classification for public storefront vs internal ops planes
   ========================================================================== */

const DEFAULT_INTERNAL_CIDRS = Object.freeze([
  '127.0.0.0/8',
  '::1/128',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '100.64.0.0/10',
  'fc00::/7',
]);

const INTERNAL_EXACT_PAGES = new Set([
  '/kitchen',
  '/bep',
  '/hall',
  '/pos',
  '/thanh-toan',
  '/admin',
  '/quan-tri',
  '/clock',
  '/cham-cong',
]);

const INTERNAL_PAGE_PREFIXES = [
  '/kitchen/',
  '/bep/',
  '/hall/',
  '/pos/',
  '/thanh-toan/',
  '/admin/',
  '/quan-tri/',
  '/clock/',
  '/cham-cong/',
];

const INTERNAL_ASSET_RE = /^\/(?:kitchen|hall|pos|admin|clock)\.[^/]+$/i;

const INTERNAL_API_PREFIXES = [
  '/api/auth',
  '/api/admin',
  '/api/staff',
  '/api/shifts',
  '/api/reports',
  '/api/invoices',
  '/api/drawer',
  '/api/stations',
  '/api/kitchen',
  '/api/hall',
  '/api/clock',
  '/api/pos',
];

const INTERNAL_ORDER_QR_ACTION_RE = /^\/api\/orders\/[^/]+\/(?:approve-qr|reject-qr)$/i;
const PUBLIC_TABLE_SESSION_RE = /^\/api\/tables\/[^/]+\/session$/i;
const PUBLIC_I18N_BUNDLE_RE = /^\/api\/i18n\/bundle\/[^/]+$/i;
const PUBLIC_ORDER_ITEMS_RE = /^\/api\/orders\/[^/]+\/items$/i;

const PUBLIC_EXACT_ASSETS = new Set([
  '/',
  '/order',
  '/style.css',
  '/app.js',
  '/shared/qr.js',
  '/shared/modifiers.js',
  '/shared/voice.js',
  '/shared/ops.css',
  '/shared/client.js',
  '/shared/i18n-pack.js',
  '/shared/i18n.js',
  '/shared/qr-scanner.js',
  '/shared/jsqr.js',
  '/favicon.ico',
  '/robots.txt',
  '/ws',
]);

const PUBLIC_READ_APIS = new Set([
  '/api/health',
  '/api/ready',
  '/api/bootstrap',
  '/api/menu',
  '/api/tables/public',
  '/api/settings/public',
  '/api/qr',
  '/api/qr/status',
  '/api/qr/my-session',
  '/api/qr/session',
  '/api/qr/bill',
  '/api/i18n/config',
]);

const PUBLIC_POST_APIS = new Set([
  '/api/reservations',
  '/api/orders',
  '/api/alerts',
  '/api/webhooks/vietqr',
  '/api/qr/verify',
  '/api/qr/enter',
  '/api/qr/session/join',
  '/api/qr/session/update-qty',
  '/api/qr/pay-claim',
  '/api/i18n/translate',
]);

/**
 * Parses a strict dotted-quad IPv4 string into an unsigned 32-bit integer, or null.
 */
function parseIpv4(ip) {
  if (typeof ip !== 'string') return null;
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (let i = 0; i < 4; i++) {
    const seg = parts[i];
    if (!/^\d{1,3}$/.test(seg)) return null;
    const n = Number(seg);
    if (n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value >>> 0;
}

/**
 * Parses an IPv6 string (including :: compression and embedded IPv4 tail)
 * into a 128-bit BigInt, or null.
 */
function parseIpv6(rawIp) {
  if (typeof rawIp !== 'string') return null;
  let ip = rawIp.trim();
  if (!ip) return null;

  const doubleColonIdx = ip.indexOf('::');
  if (doubleColonIdx !== -1 && ip.indexOf('::', doubleColonIdx + 2) !== -1) {
    return null; // multiple :: forbidden
  }

  let left = [];
  let right = [];
  if (doubleColonIdx !== -1) {
    const leftStr = ip.slice(0, doubleColonIdx);
    const rightStr = ip.slice(doubleColonIdx + 2);
    left = leftStr ? leftStr.split(':') : [];
    right = rightStr ? rightStr.split(':') : [];
  } else {
    left = ip.split(':');
  }

  // Handle trailing embedded IPv4 (e.g. ::ffff:127.0.0.1)
  const tailArr = doubleColonIdx !== -1 ? right : left;
  if (tailArr.length > 0 && tailArr[tailArr.length - 1].includes('.')) {
    const v4 = parseIpv4(tailArr.pop());
    if (v4 === null) return null;
    tailArr.push(((v4 >>> 16) & 0xffff).toString(16));
    tailArr.push((v4 & 0xffff).toString(16));
  }

  let groups;
  if (doubleColonIdx !== -1) {
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...new Array(missing).fill('0'), ...right];
  } else {
    if (left.length !== 8) return null;
    groups = left;
  }

  let value = 0n;
  for (let i = 0; i < 8; i++) {
    const g = groups[i];
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    value = (value << 16n) | BigInt(parseInt(g, 16));
  }
  return value;
}

/**
 * Strips brackets / IPv6 zone IDs and converts IPv4-mapped IPv6 addresses
 * (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1) to canonical IPv4 form.
 */
function normalizeIp(rawIp) {
  if (typeof rawIp !== 'string') return '';
  let s = rawIp.trim();
  if (!s) return '';
  if (s.startsWith('[') && s.endsWith(']')) {
    s = s.slice(1, -1);
  }
  const zoneIdx = s.indexOf('%');
  if (zoneIdx !== -1) {
    s = s.slice(0, zoneIdx);
  }
  const v4 = parseIpv4(s);
  if (v4 !== null) {
    return `${(v4 >>> 24) & 0xff}.${(v4 >>> 16) & 0xff}.${(v4 >>> 8) & 0xff}.${v4 & 0xff}`;
  }
  const v6 = parseIpv6(s);
  if (v6 !== null) {
    // Check ::ffff:0:0/96 IPv4-mapped IPv6 range
    if ((v6 >> 32n) === 0xffffn) {
      const mapped = Number(v6 & 0xffffffffn) >>> 0;
      return `${(mapped >>> 24) & 0xff}.${(mapped >>> 16) & 0xff}.${(mapped >>> 8) & 0xff}.${mapped & 0xff}`;
    }
    return s.toLowerCase();
  }
  return '';
}

/**
 * Parses an IPv4 or IPv6 CIDR expression (e.g. '192.168.0.0/16' or 'fc00::/7').
 */
function parseCidr(cidrStr) {
  if (typeof cidrStr !== 'string') return null;
  const trimmed = cidrStr.trim();
  if (!trimmed) return null;

  const slashIdx = trimmed.indexOf('/');
  const rawAddr = slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx).trim();
  const rawBits = slashIdx === -1 ? null : trimmed.slice(slashIdx + 1).trim();

  let addr = rawAddr;
  if (addr.startsWith('[') && addr.endsWith(']')) addr = addr.slice(1, -1);
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx !== -1) addr = addr.slice(0, zoneIdx);

  const v4 = parseIpv4(addr);
  if (v4 !== null) {
    const bits = rawBits === null ? 32 : /^\d+$/.test(rawBits) ? Number(rawBits) : -1;
    if (bits < 0 || bits > 32) return null;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return { version: 4, value: (v4 & mask) >>> 0, mask, bits };
  }

  const v6 = parseIpv6(addr);
  if (v6 !== null) {
    const bits = rawBits === null ? 128 : /^\d+$/.test(rawBits) ? Number(rawBits) : -1;
    if (bits < 0 || bits > 128) return null;
    const mask = bits === 0 ? 0n : (((1n << BigInt(bits)) - 1n) << BigInt(128 - bits));
    return { version: 6, value: v6 & mask, mask, bits };
  }

  return null;
}

/**
 * Checks whether an IP address falls within a single CIDR block.
 */
function isIpInCidr(rawIp, rawCidr) {
  const normalized = normalizeIp(rawIp);
  if (!normalized) return false;
  const cidr = typeof rawCidr === 'object' && rawCidr && 'version' in rawCidr ? rawCidr : parseCidr(rawCidr);
  if (!cidr) return false;

  const ipV4 = parseIpv4(normalized);
  if (cidr.version === 4) {
    if (ipV4 === null) return false;
    return ((ipV4 & cidr.mask) >>> 0) === cidr.value;
  }

  const ipV6 = ipV4 !== null ? (0xffff00000000n | BigInt(ipV4)) : parseIpv6(normalized);
  if (ipV6 === null) return false;
  return (ipV6 & cidr.mask) === cidr.value;
}

/**
 * Checks whether an IP address matches any CIDR in a list.
 */
function isIpInCidrs(rawIp, cidrs = DEFAULT_INTERNAL_CIDRS) {
  const list = Array.isArray(cidrs) ? cidrs : parseCidrList(cidrs);
  if (list.length === 0) return false;
  for (let i = 0; i < list.length; i++) {
    if (isIpInCidr(rawIp, list[i])) return true;
  }
  return false;
}

/**
 * Parses a comma/whitespace-separated CIDR list or array into clean CIDR strings.
 * Falls back to DEFAULT_INTERNAL_CIDRS when empty or unset.
 */
function parseCidrList(raw) {
  if (Array.isArray(raw)) {
    const out = raw.map((x) => String(x || '').trim()).filter(Boolean);
    return out.length > 0 ? out : [...DEFAULT_INTERNAL_CIDRS];
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const out = raw
      .split(/[,\s]+/)
      .map((x) => x.trim())
      .filter(Boolean);
    return out.length > 0 ? out : [...DEFAULT_INTERNAL_CIDRS];
  }
  return [...DEFAULT_INTERNAL_CIDRS];
}

/**
 * Classifies an HTTP pathname + method into 'public' or 'internal'.
 * Defaults fail-closed to 'internal' for unrecognized routes.
 */
function classifyPath(pathname, method = 'GET') {
  const raw = String(pathname || '/');
  const trimmed = raw.length > 1 ? raw.replace(/\/+$/, '') || '/' : raw;
  const lower = trimmed.toLowerCase();
  const verb = String(method || 'GET').toUpperCase();
  const isRead = verb === 'GET' || verb === 'HEAD';

  // Explicit internal pages & operational screen assets
  if (INTERNAL_EXACT_PAGES.has(lower)) return 'internal';
  for (let i = 0; i < INTERNAL_PAGE_PREFIXES.length; i++) {
    if (lower.startsWith(INTERNAL_PAGE_PREFIXES[i])) return 'internal';
  }
  if (INTERNAL_ASSET_RE.test(lower)) return 'internal';

  // Explicit internal API namespaces
  for (let i = 0; i < INTERNAL_API_PREFIXES.length; i++) {
    const prefix = INTERNAL_API_PREFIXES[i];
    if (lower === prefix || lower.startsWith(`${prefix}/`)) return 'internal';
  }
  if (INTERNAL_ORDER_QR_ACTION_RE.test(lower)) return 'internal';

  // Explicit public assets, landing/order pages, and WebSocket endpoint
  if (PUBLIC_EXACT_ASSETS.has(lower)) return 'public';
  if (lower.startsWith('/images/')) return 'public';

  // Public read-only APIs (GET/HEAD/OPTIONS only)
  if (PUBLIC_READ_APIS.has(lower)) {
    return isRead || verb === 'OPTIONS' ? 'public' : 'internal';
  }
  if (PUBLIC_I18N_BUNDLE_RE.test(lower)) {
    return isRead || verb === 'OPTIONS' ? 'public' : 'internal';
  }
  if (PUBLIC_TABLE_SESSION_RE.test(lower)) {
    return isRead || verb === 'OPTIONS' ? 'public' : 'internal';
  }

  // Public POST submission APIs (POST/OPTIONS only; GET/PATCH/DELETE are internal)
  if (PUBLIC_POST_APIS.has(lower)) {
    return verb === 'POST' || verb === 'OPTIONS' ? 'public' : 'internal';
  }
  if (PUBLIC_ORDER_ITEMS_RE.test(lower)) {
    return verb === 'POST' || verb === 'OPTIONS' ? 'public' : 'internal';
  }

  // Fail closed: any unknown route or API is treated as internal
  return 'internal';
}

/**
 * Returns the active network & security posture summary for Admin diagnostics.
 */
function getNetworkPosture(env = process.env, options = {}) {
  const e = env && typeof env === 'object' ? env : process.env;
  const splitEnabled =
    options.splitEnabled !== undefined
      ? Boolean(options.splitEnabled)
      : e.SPLIT_INTERNAL_SERVER === '1';
  const publicPort =
    options.publicPort !== undefined
      ? Number(options.publicPort)
      : e.PORT !== undefined && e.PORT !== ''
      ? Number(e.PORT)
      : 8080;
  const internalPortRaw =
    options.internalPort !== undefined
      ? options.internalPort
      : e.INTERNAL_PORT !== undefined && e.INTERNAL_PORT !== ''
      ? Number(e.INTERNAL_PORT)
      : splitEnabled
      ? publicPort === 0
        ? 0
        : publicPort + 1
      : null;

  const cidrs = parseCidrList(options.internalAllowedCidrs || e.INTERNAL_ALLOWED_CIDRS);
  const hasEnvSecret = Boolean(e.HV_QR_SECRET && String(e.HV_QR_SECRET).trim().length > 0);

  return {
    split_enabled: splitEnabled,
    internal_host: options.internalHost || e.INTERNAL_HOST || '127.0.0.1',
    internal_port: internalPortRaw === null ? null : Number(internalPortRaw),
    public_port: Number.isFinite(publicPort) ? publicPort : 8080,
    internal_allowed_cidrs: cidrs,
    trust_proxy: e.TRUST_PROXY === '1',
    demo_hints_enabled: e.HV_DEMO_HINTS !== '0',
    qr_secret_source: options.qrSecretSource || (hasEnvSecret ? 'env' : 'file'),
  };
}

module.exports = {
  DEFAULT_INTERNAL_CIDRS,
  normalizeIp,
  parseIpv4,
  parseIpv6,
  parseCidr,
  parseCidrList,
  isIpInCidr,
  isIpInCidrs,
  classifyPath,
  getNetworkPosture,
};
