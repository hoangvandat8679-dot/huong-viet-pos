'use strict';

/* ==========================================================================
   Hương Việt — HTTP Static, Clean-Route, REST API & WebSocket Server (server.js)
   Entrypoint: node --no-warnings server.js (0.0.0.0:${PORT || 8080})
   ========================================================================== */

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const { createDatabase } = require('./src/server/db');
const { createWsHub } = require('./src/server/ws');
const { createApiHandler, detectLanIps } = require('./src/server/api');
const qr = require('./src/server/qr');
const xlsx = require('./src/server/xlsx');
const security = require('./src/server/security');
const network = require('./src/server/network');
const drawer = require('./src/server/drawer');
const voice = require('./src/server/voice');
const { createLocalAiTranslator } = require('./src/server/ai-translator');

const DEFAULT_ROOT = __dirname;

/**
 * Safely resolves port number, preserving PORT=0 for ephemeral test binding.
 */
function resolvePort(explicitPort) {
  if (explicitPort !== undefined && explicitPort !== null && explicitPort !== '') {
    const p = Number(explicitPort);
    if (Number.isInteger(p) && p >= 0 && p <= 65535) return p;
  }
  if (process.env.PORT !== undefined && process.env.PORT !== '') {
    const p = Number(process.env.PORT);
    if (Number.isInteger(p) && p >= 0 && p <= 65535) return p;
  }
  return 8080;
}

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.txt': 'text/plain; charset=utf-8',
});

const NO_CACHE_EXTS = new Set(['.html', '.css', '.js', '.mjs', '.json', '.webmanifest']);

// Clean HTML screen routes: checked dynamically on disk per request (never cached at boot)
const CLEAN_HTML_ROUTES = Object.freeze({
  '/': { file: 'src/web/storefront/index.html', title: 'Hương Việt', role: 'Trang chủ & Đặt bàn', required: true, allowCamera: true },
  '/order': { file: 'src/web/storefront/index.html', title: 'Gọi món tại bàn', role: 'QR Table Ordering', required: true, allowCamera: true },
  '/kitchen': { file: 'src/web/kitchen/kitchen.html', title: 'Màn hình Bếp (Kitchen KDS)', role: 'Bếp · KDS', privatePage: true, allowCamera: true, allowMicrophone: true },
  '/bep': { file: 'src/web/kitchen/kitchen.html', title: 'Màn hình Bếp (Kitchen KDS)', role: 'Bếp · KDS', privatePage: true, allowCamera: true, allowMicrophone: true },
  '/hall': { file: 'src/web/hall/hall.html', title: 'Màn hình Phục vụ (Hall Runner)', role: 'Phục vụ · Hall', privatePage: true, allowCamera: true },
  '/pos': { file: 'src/web/pos/pos.html', title: 'Màn hình Thu ngân & Thanh toán (POS)', role: 'Thu ngân · POS', privatePage: true, allowCamera: true },
  '/thanh-toan': { file: 'src/web/pos/pos.html', title: 'Màn hình Thu ngân & Thanh toán (POS)', role: 'Thu ngân · POS', privatePage: true, allowCamera: true },
  '/admin': { file: 'src/web/admin/admin.html', title: 'Trang Quản trị Hệ thống (Admin)', role: 'Quản trị · Admin', privatePage: true, allowCamera: true },
  '/quan-tri': { file: 'src/web/admin/admin.html', title: 'Trang Quản trị Hệ thống (Admin)', role: 'Quản trị · Admin', privatePage: true, allowCamera: true },
  '/clock': { file: 'src/web/clock/clock.html', title: 'Chấm công nhân viên', role: 'Chấm công · Clock', privatePage: true, allowCamera: true },
  '/cham-cong': { file: 'src/web/clock/clock.html', title: 'Chấm công nhân viên', role: 'Chấm công · Clock', privatePage: true, allowCamera: true },
});

// Deferred-auth internal operational screen map for WS upgrade (strictly excludes /admin)
const WS_OPS_SCREEN_MAP = Object.freeze({
  kitchen: 'kitchen',
  bep: 'kitchen',
  hall: 'hall',
  pos: 'pos',
  'thanh-toan': 'pos',
  clock: 'clock',
  'cham-cong': 'clock',
});

function resolveOpsScreenFromReferer(req) {
  const ref = req && req.headers && req.headers.referer;
  if (typeof ref !== 'string') return null;
  const trimmedRef = ref.trim();
  if (!trimmedRef || /[\x00-\x20\x7f\\]/.test(trimmedRef)) return null;
  const rawPathMatch = /^https?:\/\/[^/?#\\]+([^?#]*)/i.exec(trimmedRef);
  if (!rawPathMatch) return null;
  const rawPath = rawPathMatch[1];
  if (!/^\/(?:kitchen|bep|hall|pos|thanh-toan|clock|cham-cong)\/?$/i.test(rawPath)) {
    return null;
  }
  const expectedHost =
    process.env.TRUST_PROXY === '1' && req.headers && req.headers['x-forwarded-host']
      ? String(req.headers['x-forwarded-host']).split(',')[0].trim().toLowerCase()
      : String((req.headers && req.headers.host) || '').trim().toLowerCase();
  if (!expectedHost) return null;
  try {
    const u = new URL(trimmedRef);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.host.toLowerCase() !== expectedHost) return null;
    const refPath = u.pathname.replace(/\/+$/, '').toLowerCase();
    const seg = refPath.startsWith('/') ? refPath.slice(1) : refPath;
    if (seg && Object.prototype.hasOwnProperty.call(WS_OPS_SCREEN_MAP, seg)) {
      return WS_OPS_SCREEN_MAP[seg];
    }
  } catch (_) {}
  return null;
}

function resolveDeferredOpsScreen(req, parsedUrl) {
  const screenParam = parsedUrl ? String(parsedUrl.searchParams.get('screen') || '').trim().toLowerCase() : '';
  if (screenParam && Object.prototype.hasOwnProperty.call(WS_OPS_SCREEN_MAP, screenParam)) {
    return WS_OPS_SCREEN_MAP[screenParam];
  }
  return resolveOpsScreenFromReferer(req);
}

// Public URL -> internal source path mapping (preserves zero-regression URLs after src/ refactor)
const CLEAN_ASSET_ROUTES = Object.freeze({
  '/style.css': 'src/web/storefront/style.css',
  '/app.js': 'src/web/storefront/app.js',
  '/kitchen.css': 'src/web/kitchen/kitchen.css',
  '/kitchen.js': 'src/web/kitchen/kitchen.js',
  '/hall.css': 'src/web/hall/hall.css',
  '/hall.js': 'src/web/hall/hall.js',
  '/pos.css': 'src/web/pos/pos.css',
  '/pos.js': 'src/web/pos/pos.js',
  '/admin.css': 'src/web/admin/admin.css',
  '/admin.js': 'src/web/admin/admin.js',
  '/clock.css': 'src/web/clock/clock.css',
  '/clock.js': 'src/web/clock/clock.js',
  '/shared/ops.css': 'src/web/shared/ops.css',
  '/shared/client.js': 'src/web/shared/client.js',
  '/shared/i18n.js': 'src/web/shared/i18n.js',
  '/shared/qr-scanner.js': 'src/web/shared/qr-scanner.js',
});

// Universal Node + Browser UMD bundles exposed under /shared/*
const SHARED_SERVER_MODULES = Object.freeze({
  '/shared/qr.js': 'src/server/qr.js',
  '/shared/modifiers.js': 'src/server/modifiers.js',
  '/shared/voice.js': 'src/server/voice.js',
  '/shared/i18n-pack.js': 'src/shared/i18n-pack.js',
  '/shared/jsqr.js': 'tests/vendor/jsqr.js',
});

// Sensitive backend/internal paths inside rootDir that must NEVER be served statically
const BLOCKED_TOP_DIRS = new Set(['data', 'deploy', '.github', 'docs', 'lib', 'node_modules', 'public', 'scripts', 'src', 'tests', 'tools']);
const BLOCKED_ROOT_FILES = new Set([
  'server.js',
  'package.json',
  'package-lock.json',
  'build.py',
  'readme.md',
  'project.md',
  'security.md',
  'caddyfile',
  'dockerfile',
]);
const BLOCKED_FILE_RE = /\.(db|sqlite|sqlite3)([-.].*)?$|\.(py|log|md|sql|tmp|yml|yaml|conf|env|sh|bak|corrupt)(?:[-.].*)?$|\/caddyfile$|\/dockerfile$/i;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderFallbackHtml({ title, role, file }) {
  const safeTitle = escapeHtml(title);
  const safeRole = escapeHtml(role);
  const safeFile = escapeHtml(file);
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${safeTitle} — Hương Việt</title>
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="/shared/ops.css">
</head>
<body class="hv-app">
  <header class="hv-topbar">
    <div class="hv-topbar-brand">
      <a href="/" class="hv-brand">HƯƠNG VIỆT</a>
      <span class="hv-role-tag">${safeRole}</span>
    </div>
    <nav class="hv-screen-nav" aria-label="Chuyển màn hình">
      <a href="/">Thực khách</a>
      <a href="/kitchen">Bếp (KDS)</a>
      <a href="/hall">Hall</a>
      <a href="/pos">Thu ngân (POS)</a>
      <a href="/admin">Quản trị</a>
      <a href="/clock">Chấm công</a>
    </nav>
    <div class="hv-topbar-end">
      <span class="hv-ws-badge is-connecting" id="ws-status" data-hv-ws-status>Đang kết nối…</span>
    </div>
  </header>
  <main class="hv-main hv-fallback-wrap">
    <section class="hv-card hv-empty">
      <p class="hv-eyebrow">Hệ thống vận hành nhà hàng Hương Việt</p>
      <h1 class="hv-fallback-title">${safeTitle}</h1>
      <p class="hv-muted">Máy chủ Backend API &amp; WebSocket thời gian thực đang hoạt động bình thường. Giao diện <code>${safeFile}</code> đã sẵn sàng để gắn kết.</p>
      <div class="hv-fallback-actions">
        <a class="hv-btn hv-btn-gold" href="/">← Về trang Thực khách</a>
        <a class="hv-btn hv-btn-outline" href="/api/bootstrap">Kiểm tra API Bootstrap</a>
      </div>
    </section>
  </main>
  <script src="/shared/client.js"></script>
  <script>
    if (window.HVClient) {
      window.HVClient.connectWS();
    }
  </script>
</body>
</html>`;
}

function sendJson(res, statusCode, payload, securityOpts = { isApi: true }) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  security.applySecurityHeaders(res, securityOpts);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendPlainError(res, statusCode, message, extraHeaders = {}, securityOpts = {}) {
  const body = Buffer.from(message, 'utf8');
  security.applySecurityHeaders(res, securityOpts);
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

async function serveDiskFile(
  req,
  res,
  absPath,
  { contentTypeOverride, forceNoCache = false, isPrivatePage = false, allowMicrophone = false, allowCamera = false } = {}
) {
  let stat;
  try {
    stat = await fsp.stat(absPath);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return false;
    throw err;
  }
  if (!stat.isFile()) return false;

  const ext = path.extname(absPath).toLowerCase();
  const contentType = contentTypeOverride || MIME_TYPES[ext] || 'application/octet-stream';
  const noCache = forceNoCache || NO_CACHE_EXTS.has(ext);
  const cacheControl = noCache ? 'no-cache' : 'public, max-age=3600';
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const isHttps = security.isRequestHttps(req);

  security.applySecurityHeaders(res, { isApi: false, isPrivatePage, isHttps, allowMicrophone, allowCamera });

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, {
      ETag: etag,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end();
    return true;
  }

  const headers = {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': cacheControl,
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
  };

  if (req.method === 'HEAD') {
    res.writeHead(200, headers);
    res.end();
    return true;
  }

  res.writeHead(200, headers);
  const stream = fs.createReadStream(absPath);
  stream.on('error', () => {
    if (!res.headersSent) {
      sendPlainError(res, 500, 'Lỗi đọc tệp tin', {}, { isPrivatePage, isHttps, allowMicrophone, allowCamera });
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
  return true;
}

function isSensitiveRelativePath(relPosix) {
  const segments = relPosix.split('/').filter(Boolean);
  if (segments.length === 0) return true;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg === '.' || seg === '..' || seg.startsWith('.')) return true;
  }
  const firstLower = segments[0].toLowerCase();
  if (BLOCKED_TOP_DIRS.has(firstLower)) return true;
  if (segments.length === 1 && BLOCKED_ROOT_FILES.has(firstLower)) return true;

  const lowerRel = relPosix.toLowerCase();
  if (BLOCKED_FILE_RE.test(lowerRel)) return true;
  return false;
}

/**
 * Creates a full Hương Việt HTTP + REST + WebSocket application server instance.
 *
 * @param {object} [options]
 * @param {string} [options.dbPath] - Custom SQLite file path (falls back to process.env.HV_DB_PATH or data/huong-viet.db)
 * @param {boolean} [options.forceJsonFallback] - Forces JSON fallback persistence store for testing
 * @param {Date} [options.seedNow] - Deterministic clock override for initial DB seeding
 * @param {number} [options.port] - Listening port (0 allowed for ephemeral test port)
 * @param {string} [options.host] - Listening host (defaults to process.env.HOST or '0.0.0.0')
 * @param {string} [options.rootDir] - Static root directory (defaults to __dirname)
 * @param {boolean} [options.quiet] - Suppresses startup console output when true
 */
function createAppServer(options = {}) {
  const rootDir = path.resolve(options.rootDir || DEFAULT_ROOT);
  let realRootDir = rootDir;
  try {
    realRootDir = fs.realpathSync(rootDir);
  } catch (_) {}

  const configuredPort = resolvePort(options.port);
  const configuredHost = options.host || process.env.HOST || undefined;
  const dbPath =
    options.dbPath ||
    process.env.HV_DB_PATH ||
    path.join(rootDir, 'data', 'huong-viet.db');

  // Persist QR HMAC secret beside DB (mode 0o600), or keep in-memory for :memory: DBs
  if (dbPath === ':memory:') {
    security.setQrSecretFile(null);
  } else {
    security.setQrSecretFile(path.join(path.dirname(dbPath), '.qr_secret'));
  }

  const splitEnabled =
    options.splitInternalServer !== undefined
      ? Boolean(options.splitInternalServer)
      : process.env.SPLIT_INTERNAL_SERVER === '1';
  const configuredInternalPort =
    options.internalPort !== undefined && options.internalPort !== null && options.internalPort !== ''
      ? resolvePort(options.internalPort)
      : process.env.INTERNAL_PORT !== undefined && process.env.INTERNAL_PORT !== ''
      ? resolvePort(process.env.INTERNAL_PORT)
      : null;
  const internalHost = options.internalHost || process.env.INTERNAL_HOST || '127.0.0.1';
  const hasExplicitCidrs = Boolean(
    (Array.isArray(options.internalAllowedCidrs)
      ? options.internalAllowedCidrs.length > 0
      : options.internalAllowedCidrs && String(options.internalAllowedCidrs).trim().length > 0) ||
      (process.env.INTERNAL_ALLOWED_CIDRS && process.env.INTERNAL_ALLOWED_CIDRS.trim().length > 0)
  );
  const internalAllowedCidrs = network.parseCidrList(
    options.internalAllowedCidrs || process.env.INTERNAL_ALLOWED_CIDRS
  );

  const db = createDatabase({
    dbPath,
    forceJsonFallback: Boolean(options.forceJsonFallback),
    seedNow: options.seedNow,
  });

  const qrKeyFilePath =
    dbPath === ':memory:'
      ? null
      : options.qrKeyFilePath ||
        process.env.HV_QR_KEY_FILE ||
        path.join(path.dirname(dbPath), '.qr_keys.json');

  const qrCrypto = security.createQrCryptoManager({
    keyFilePath: qrKeyFilePath,
    db,
  });

  const aiTranslator = createLocalAiTranslator({
    db,
    ...(options.aiUrl !== undefined ? { aiUrl: options.aiUrl } : {}),
    ...(options.aiModel !== undefined ? { aiModel: options.aiModel } : {}),
  });

  const resolveGuestUpgradeAuth = (rawToken) => {
    const clean = typeof rawToken === 'string' ? rawToken.trim() : '';
    if (!clean || !db || typeof db.verifyGuestSession !== 'function') return null;
    const tokenHash = security.hashToken(clean);
    if (!tokenHash) return null;
    try {
      const ver = db.verifyGuestSession(tokenHash, { touch: false });
      if (ver && ver.ok && ver.session) {
        return {
          isStaff: false,
          guestSessionHash: tokenHash,
          guestTableCode: ver.session.table_code || null,
          guestExpiresAt: ver.session.expires_at,
          guestExpired: false,
        };
      }
      if (ver && ver.session && (ver.code === 'GUEST_SESSION_EXPIRED' || ver.code === 'GUEST_SESSION_REVOKED')) {
        return {
          isStaff: false,
          guestSessionHash: tokenHash,
          guestTableCode: ver.session.table_code || null,
          guestExpiresAt: ver.session.expires_at || 0,
          guestExpired: true,
          guestExpiredReason: ver.code,
        };
      }
    } catch (_) {}
    return null;
  };

  const server = http.createServer();
  server.headersTimeout = 15000;
  server.requestTimeout = 30000;
  server.keepAliveTimeout = 65000;
  const internalServer = splitEnabled ? http.createServer() : null;
  if (internalServer) {
    internalServer.headersTimeout = 15000;
    internalServer.requestTimeout = 30000;
    internalServer.keepAliveTimeout = 65000;
  }

  const verifyUpgrade = (req) => {
    const cookies = security.parseCookies(req.headers && req.headers.cookie);
    let parsedUrl = null;
    try {
      parsedUrl = new URL(req.url || '/', `http://${(req.headers && req.headers.host) || 'localhost'}`);
    } catch (_) {}

    // 1. Authenticated staff session cookie (highest precedence)
    const rawStaffToken = cookies[security.SESSION_COOKIE_NAME];
    if (rawStaffToken && db && typeof db.getSessionByTokenHash === 'function') {
      const tokenHash = security.hashToken(rawStaffToken);
      if (tokenHash) {
        try {
          const session = db.getSessionByTokenHash(tokenHash);
          if (
            session &&
            !session.revoked_at &&
            (!session.expires_at || Date.parse(session.expires_at) > Date.now())
          ) {
            return {
              isStaff: true,
              staff_id: session.staff_id ?? (session.staff && session.staff.id) ?? session.id ?? null,
              staff_code: (session.staff && (session.staff.staff_code || session.staff.code)) || session.staff_code || null,
              role: (session.staff && session.staff.role) || session.role || null,
              token_hash: tokenHash,
            };
          }
        } catch (_) {}
      }
    }

    // 2a. Explicit guest token (header or query param)
    const headerGuestToken = req.headers && req.headers['x-hv-guest-session'];
    const queryGuestToken = parsedUrl
      ? parsedUrl.searchParams.get('guest_token') || parsedUrl.searchParams.get('guest_session') || ''
      : '';
    const explicitGuestToken = String(headerGuestToken || queryGuestToken || '').trim();
    if (explicitGuestToken) {
      return resolveGuestUpgradeAuth(explicitGuestToken);
    }

    const rawGuestCookie = cookies[security.GUEST_SESSION_COOKIE_NAME];
    const refererOpsScreen = resolveOpsScreenFromReferer(req);

    // 2b. Evaluate guest session cookie unconditionally so an expired/revoked guest session
    //     can NEVER evade 4408 eviction via spoofed Referer or ?screen=pos (RTA-04)
    if (rawGuestCookie) {
      const guestAuth = resolveGuestUpgradeAuth(rawGuestCookie);
      if (guestAuth && guestAuth.guestExpired) {
        return guestAuth;
      }
      if (guestAuth && !refererOpsScreen) {
        return guestAuth;
      }
    }

    // 3. Deferred-auth internal operational screen (?screen=kitchen|hall|pos|clock or Referer; NEVER /admin, NEVER public split listener)
    const listenerRole =
      req._hvListenerRole ||
      (splitEnabled
        ? req.socket && req.socket.server === internalServer
          ? 'internal'
          : 'public'
        : 'single');
    const canAccessInternalOps =
      listenerRole === 'internal' ||
      (listenerRole === 'single' &&
        (!hasExplicitCidrs || network.isIpInCidrs(security.getClientIp(req), internalAllowedCidrs)));
    if (canAccessInternalOps) {
      const opsScreen = resolveDeferredOpsScreen(req, parsedUrl);
      if (opsScreen) {
        return { isOpsScreen: true, opsScreen };
      }
    }

    // 2c. Guest session cookie fallback (including public listener when spoofed Referer was supplied)
    if (rawGuestCookie) {
      return resolveGuestUpgradeAuth(rawGuestCookie);
    }

    return null;
  };

  const guestSweepIntervalMs =
    Number(options.guestSweepIntervalMs) > 0
      ? Number(options.guestSweepIntervalMs)
      : Number(process.env.WS_GUEST_SWEEP_MS) > 0
      ? Number(process.env.WS_GUEST_SWEEP_MS)
      : 2000;

  const wsHub = createWsHub({
    server,
    path: '/ws',
    heartbeatMs: 25000,
    guestSweepIntervalMs,
    verifyUpgrade,
  });

  if (!options.disableQrAutoRotation) {
    qrCrypto.startAutoRotation({
      getIntervalSec: () => {
        try {
          return db.getSettings().qr_rotation_interval_sec;
        } catch (_) {
          return undefined;
        }
      },
      getGraceSec: () => {
        try {
          return db.getSettings().qr_rotation_grace_sec;
        } catch (_) {
          return undefined;
        }
      },
      onRotated: (result) => {
        try {
          const status = qrCrypto.getStatus();
          wsHub.broadcast(
            'qr:keys_rotated',
            {
              activeKid: result.activeKid,
              previousKid: result.previousKid,
              graceUntil: result.graceUntil,
              rotatedAt: result.rotatedAt,
              active_kid: result.activeKid,
              previous_kid: result.previousKid,
              grace_until: result.graceUntil,
              rotated_at: result.rotatedAt,
              status,
            },
            { staffOnly: true }
          );
        } catch (_) {}
      },
    });
  }

  const getPort = () => {
    const addr = server.address();
    return addr && typeof addr === 'object' && typeof addr.port === 'number'
      ? addr.port
      : configuredPort;
  };

  const getInternalPort = () => {
    if (!internalServer) return null;
    const addr = internalServer.address();
    return addr && typeof addr === 'object' && typeof addr.port === 'number'
      ? addr.port
      : configuredInternalPort;
  };

  const apiHandler = createApiHandler({
    db,
    wsHub,
    qr,
    xlsx,
    security,
    qrCrypto,
    aiTranslator,
    drawer,
    network,
    voice,
    getPort,
    rootDir,
  });

  const sendStealth404 = (res, isHttps) => {
    sendPlainError(res, 404, 'Not Found', {}, { isApi: false, isHttps });
  };

  const handleHttpRequest = async (req, res, listenerRole) => {
    const isHttps = security.isRequestHttps(req);
    try {
      // Internal listener enforces CIDR allowlist before any route parsing (stealth 404)
      if (listenerRole === 'internal') {
        const clientIp = security.getClientIp(req);
        if (!network.isIpInCidrs(clientIp, internalAllowedCidrs)) {
          sendStealth404(res, isHttps);
          return;
        }
      }

      const rawUrl = req.url || '/';
      if (/^\/[\/\\]/.test(rawUrl)) {
        sendStealth404(res, isHttps);
        return;
      }
      const isRawApi = /^\/api(?:[/?#]|$)/.test(rawUrl);
      if (rawUrl.includes('..')) {
        // Check raw URL before URL() normalizes away encoded/unencoded '../' traversal probes
        let rawDecoded = rawUrl;
        try {
          rawDecoded = decodeURIComponent(rawUrl.split('?')[0]);
        } catch (_) {
          if (isRawApi) {
            sendJson(
              res,
              400,
              {
                ok: false,
                error: 'Đường dẫn yêu cầu không hợp lệ',
                code: 'INVALID_URL',
                details: {},
              },
              { isApi: true, isHttps }
            );
          } else {
            sendPlainError(res, 400, 'Malformed URI', {}, { isHttps });
          }
          return;
        }
        const rawSegs = rawDecoded.split('/');
        if (rawSegs.includes('..')) {
          sendPlainError(res, 403, 'Forbidden', {}, { isApi: isRawApi, isHttps });
          return;
        }
      }

      let parsedUrl;
      try {
        parsedUrl = new URL(rawUrl, `http://${req.headers.host || 'localhost'}`);
      } catch (_) {
        if (isRawApi) {
          sendJson(
            res,
            400,
            {
              ok: false,
              error: 'Đường dẫn yêu cầu không hợp lệ',
              code: 'INVALID_URL',
              details: {},
            },
            { isApi: true, isHttps }
          );
        } else {
          sendPlainError(res, 400, 'Bad Request', {}, { isHttps });
        }
        return;
      }

      const pathname = parsedUrl.pathname;
      const routeClass = network.classifyPath(pathname, req.method);

      // Network plane isolation: stealth 404 (identical to nonexistent URL — never 401/403!)
      if (listenerRole === 'public' && routeClass === 'internal') {
        sendStealth404(res, isHttps);
        return;
      }
      if (listenerRole === 'single' && hasExplicitCidrs && routeClass === 'internal') {
        const clientIp = security.getClientIp(req);
        if (!network.isIpInCidrs(clientIp, internalAllowedCidrs)) {
          sendStealth404(res, isHttps);
          return;
        }
      }

      // 1. Mount /api/* REST router (never falls through to static HTML)
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        req._listenerRole = listenerRole;
        req._internalOpsAllowed =
          listenerRole === 'internal' ||
          (listenerRole === 'single' &&
            (!hasExplicitCidrs || network.isIpInCidrs(security.getClientIp(req), internalAllowedCidrs)));
        security.applySecurityHeaders(res, { isApi: true, isHttps });
        if (req.method === 'OPTIONS') {
          res.writeHead(204, {
            'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Accept, Idempotency-Key, X-HV-Guest-Session',
            'Cache-Control': 'no-store',
          });
          res.end();
          return;
        }
        const handled = await apiHandler(req, res, parsedUrl);
        if (handled === false && !res.headersSent) {
          sendJson(
            res,
            404,
            {
              ok: false,
              error: `Không tìm thấy API endpoint: ${req.method} ${pathname}`,
              code: 'API_NOT_FOUND',
            },
            { isApi: true, isHttps }
          );
        }
        return;
      }

      // 2. Non-API routes only accept GET and HEAD
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendPlainError(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' }, { isHttps });
        return;
      }

      // 2b. /robots.txt -> never list internal routes in Disallow to avoid leaking paths
      if (pathname === '/robots.txt') {
        const robotsBuf = Buffer.from('User-agent: *\nAllow: /\n', 'utf8');
        security.applySecurityHeaders(res, { isApi: false, isHttps });
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': robotsBuf.length,
          'Cache-Control': 'public, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(req.method === 'HEAD' ? undefined : robotsBuf);
        return;
      }

      // 3. /favicon.ico -> 204 No Content (prevents browser 404 console noise)
      if (pathname === '/favicon.ico') {
        security.applySecurityHeaders(res, { isApi: false, isHttps });
        res.writeHead(204, {
          'Cache-Control': 'public, max-age=86400',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end();
        return;
      }

      // 4. Trailing-slash canonical redirect for clean HTML routes (e.g. /order/?ban=05 -> /order?ban=05)
      if (pathname.length > 1 && pathname.endsWith('/')) {
        const trimmed = pathname.replace(/\/+$/, '') || '/';
        if (Object.prototype.hasOwnProperty.call(CLEAN_HTML_ROUTES, trimmed)) {
          const targetDef = CLEAN_HTML_ROUTES[trimmed];
          security.applySecurityHeaders(res, {
            isApi: false,
            isPrivatePage: Boolean(targetDef.privatePage),
            isHttps,
          });
          res.writeHead(302, {
            Location: trimmed + (parsedUrl.search || ''),
            'Cache-Control': 'no-store',
          });
          res.end();
          return;
        }
      }

      // 5. /shared/qr.js & /shared/modifiers.js -> universal Node + Browser UMD bundles
      if (Object.prototype.hasOwnProperty.call(SHARED_SERVER_MODULES, pathname)) {
        const relModule = SHARED_SERVER_MODULES[pathname];
        const primaryLibPath = path.join(rootDir, relModule);
        let ok = await serveDiskFile(req, res, primaryLibPath, {
          contentTypeOverride: 'application/javascript; charset=utf-8',
          forceNoCache: true,
        });
        if (!ok && rootDir !== DEFAULT_ROOT) {
          ok = await serveDiskFile(req, res, path.join(DEFAULT_ROOT, relModule), {
            contentTypeOverride: 'application/javascript; charset=utf-8',
            forceNoCache: true,
          });
        }
        if (!ok) sendPlainError(res, 404, `Không tìm thấy ${pathname}`, {}, { isHttps });
        return;
      }

      // 5b. Mapped CSS/JS screen & shared assets (preserves root URLs like /admin.js, /shared/ops.css)
      if (Object.prototype.hasOwnProperty.call(CLEAN_ASSET_ROUTES, pathname)) {
        const relAsset = CLEAN_ASSET_ROUTES[pathname];
        const primaryAssetPath = path.join(rootDir, relAsset);
        let ok = await serveDiskFile(req, res, primaryAssetPath);
        if (!ok && rootDir !== DEFAULT_ROOT && pathname.startsWith('/shared/')) {
          ok = await serveDiskFile(req, res, path.join(DEFAULT_ROOT, relAsset));
        }
        if (!ok) sendPlainError(res, 404, 'Not Found', {}, { isHttps });
        return;
      }

      // 6. Clean HTML screen routes (dynamic per-request disk check + Vietnamese fallback)
      if (Object.prototype.hasOwnProperty.call(CLEAN_HTML_ROUTES, pathname)) {
        const routeDef = CLEAN_HTML_ROUTES[pathname];
        const isPrivatePage = Boolean(routeDef.privatePage);
        const allowMicrophone = Boolean(routeDef.allowMicrophone) && (pathname === '/kitchen' || pathname === '/bep');
        const allowCamera = Boolean(routeDef.allowCamera);
        const htmlPath = path.join(rootDir, routeDef.file);
        const served = await serveDiskFile(req, res, htmlPath, {
          contentTypeOverride: 'text/html; charset=utf-8',
          forceNoCache: true,
          isPrivatePage,
          allowMicrophone,
          allowCamera,
        });
        if (served) return;

        if (routeDef.required) {
          sendPlainError(
            res,
            404,
            `Không tìm thấy ${routeDef.file}`,
            {},
            { isPrivatePage, isHttps, allowMicrophone, allowCamera }
          );
          return;
        }

        const fallbackBuf = Buffer.from(renderFallbackHtml(routeDef), 'utf8');
        security.applySecurityHeaders(res, { isApi: false, isPrivatePage, isHttps, allowMicrophone, allowCamera });
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': fallbackBuf.length,
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(req.method === 'HEAD' ? undefined : fallbackBuf);
        return;
      }

      // 7. Static asset handler with strict path-traversal & sensitive-file protection
      let decodedPath;
      try {
        decodedPath = decodeURIComponent(pathname);
      } catch (_) {
        sendPlainError(res, 400, 'Malformed URI', {}, { isHttps });
        return;
      }

      if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
        sendPlainError(res, 403, 'Forbidden', {}, { isHttps });
        return;
      }

      const relPosix = decodedPath.replace(/^\/+/, '');
      if (!relPosix || isSensitiveRelativePath(relPosix)) {
        sendPlainError(res, 403, 'Forbidden', {}, { isHttps });
        return;
      }

      // 7a. /images/* -> public/images/* (strict realpath containment check)
      if (relPosix === 'images' || relPosix.startsWith('images/')) {
        const imagesRel = relPosix.slice('images/'.length);
        if (!imagesRel) {
          sendPlainError(res, 403, 'Forbidden', {}, { isHttps });
          return;
        }
        const imagesDir = path.resolve(rootDir, 'public', 'images');
        let realImagesDir;
        try {
          realImagesDir = await fsp.realpath(imagesDir);
        } catch (_) {
          sendPlainError(res, 404, 'Not Found', {}, { isHttps });
          return;
        }
        const imgCandidate = path.resolve(imagesDir, imagesRel);
        if (
          imgCandidate === imagesDir ||
          !imgCandidate.startsWith(imagesDir + path.sep)
        ) {
          sendPlainError(res, 403, 'Forbidden', {}, { isHttps });
          return;
        }
        let realImgCandidate;
        try {
          realImgCandidate = await fsp.realpath(imgCandidate);
        } catch (err) {
          if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
            sendPlainError(res, 404, 'Not Found', {}, { isHttps });
            return;
          }
          sendPlainError(res, 403, 'Forbidden', {}, { isHttps });
          return;
        }
        if (
          realImgCandidate === realImagesDir ||
          !realImgCandidate.startsWith(realImagesDir + path.sep)
        ) {
          sendPlainError(res, 403, 'Forbidden', {}, { isHttps });
          return;
        }
        const imgServed = await serveDiskFile(req, res, realImgCandidate);
        if (!imgServed) sendPlainError(res, 404, 'Not Found', {}, { isHttps });
        return;
      }

      // 7b. Reject direct browsing of /public/* or unexpected root static files
      const candidatePath = path.resolve(rootDir, relPosix);
      if (
        candidatePath === rootDir ||
        !candidatePath.startsWith(rootDir + path.sep)
      ) {
        sendPlainError(res, 403, 'Forbidden', {}, { isHttps });
        return;
      }

      // Verify target exists and symlink realpath remains strictly inside realRootDir
      let realCandidate;
      try {
        realCandidate = await fsp.realpath(candidatePath);
      } catch (err) {
        if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
          sendPlainError(res, 404, 'Not Found', {}, { isHttps });
          return;
        }
        sendPlainError(res, 403, 'Forbidden', {}, { isHttps });
        return;
      }

      if (
        realCandidate === realRootDir ||
        !realCandidate.startsWith(realRootDir + path.sep)
      ) {
        sendPlainError(res, 403, 'Forbidden', {}, { isHttps });
        return;
      }

      const served = await serveDiskFile(req, res, realCandidate);
      if (!served) {
        sendPlainError(res, 404, 'Not Found', {}, { isHttps });
      }
    } catch (_) {
      if (!res.headersSent) {
        sendPlainError(res, 500, 'Internal Server Error', {}, { isHttps });
      } else {
        res.destroy();
      }
    }
  };

  server.on('request', (req, res) => {
    handleHttpRequest(req, res, splitEnabled ? 'public' : 'single');
  });

  let onInternalUpgrade = null;
  if (internalServer) {
    internalServer.on('request', (req, res) => {
      handleHttpRequest(req, res, 'internal');
    });
    onInternalUpgrade = (req, socket, head) => {
      socket.on('error', () => {});
      const clientIp = security.getClientIp(req);
      if (!network.isIpInCidrs(clientIp, internalAllowedCidrs)) {
        socket.write(
          'HTTP/1.1 404 Not Found\r\n' +
            'Content-Type: text/plain; charset=utf-8\r\n' +
            'Content-Length: 9\r\n' +
            'Connection: close\r\n\r\nNot Found'
        );
        socket.destroy();
        return;
      }
      req._hvListenerRole = 'internal';
      wsHub.handleUpgrade(req, socket, head);
    };
    internalServer.on('upgrade', onInternalUpgrade);
  }

  let closed = false;

  const listenOne = (srv, port, host) =>
    new Promise((resolve, reject) => {
      const onError = (err) => {
        srv.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        srv.off('error', onError);
        const addr = srv.address();
        resolve(addr && typeof addr === 'object' ? addr.port : port);
      };
      srv.once('error', onError);
      srv.once('listening', onListening);
      srv.listen(port, host);
    });

  const closeOne = (srv) =>
    new Promise((resolve) => {
      if (!srv || !srv.listening) {
        resolve();
        return;
      }
      let settled = false;
      let forceTimer = null;
      const done = () => {
        if (settled) return;
        settled = true;
        if (forceTimer) {
          clearTimeout(forceTimer);
          forceTimer = null;
        }
        resolve();
      };
      if (typeof srv.closeIdleConnections === 'function') {
        try {
          srv.closeIdleConnections();
        } catch (_) {}
      }
      srv.close(done);
      forceTimer = setTimeout(() => {
        if (typeof srv.closeAllConnections === 'function') {
          try {
            srv.closeAllConnections();
          } catch (_) {}
        }
        done();
      }, 250);
    });

  return {
    server,
    internalServer,
    db,
    wsHub,
    qrCrypto,
    aiTranslator,
    api: apiHandler,
    get port() {
      return getPort();
    },
    get internalPort() {
      return getInternalPort();
    },
    async listen(listenPort = configuredPort, listenHost = configuredHost) {
      const actualPort = await listenOne(server, listenPort, listenHost);
      let actualInternalPort = null;
      if (internalServer) {
        const targetInternalPort =
          configuredInternalPort !== null
            ? configuredInternalPort
            : actualPort === 0
            ? 0
            : actualPort + 1;
        try {
          actualInternalPort = await listenOne(internalServer, targetInternalPort, internalHost);
        } catch (err) {
          await closeOne(server);
          throw err;
        }
      }
      if (!options.quiet) {
        const lanIps = detectLanIps();
        if (internalServer) {
          console.log(`[Hương Việt] Public Storefront:  http://localhost:${actualPort}`);
          console.log(`[Hương Việt] Internal Ops Plane: http://${internalHost}:${actualInternalPort}`);
        } else {
          console.log(`[Hương Việt] Máy chủ đang chạy tại http://localhost:${actualPort}`);
        }
        for (const ip of lanIps) {
          console.log(`[Hương Việt] Mạng LAN (QR Bàn):   http://${ip}:${actualPort}`);
        }
      }
      return actualPort;
    },
    close() {
      if (closed) return Promise.resolve();
      closed = true;
      try {
        qrCrypto.stopAutoRotation();
      } catch (_) {}
      try {
        wsHub.close();
      } catch (_) {}
      if (internalServer && onInternalUpgrade) {
        try {
          internalServer.off('upgrade', onInternalUpgrade);
        } catch (_) {}
      }
      return Promise.all([closeOne(server), closeOne(internalServer)]).then(() => {
        try {
          if (db && typeof db.close === 'function') db.close();
        } catch (_) {}
      });
    },
  };
}

if (require.main === module) {
  const app = createAppServer();
  app.listen().catch((err) => {
    console.error('[Hương Việt] Không thể khởi động máy chủ:', err.message);
    process.exit(1);
  });

  let shuttingDown = false;
  const shutdown = (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    const timer = setTimeout(() => process.exit(exitCode), 3000);
    timer.unref();
    app.close().then(() => process.exit(exitCode), () => process.exit(exitCode));
  };
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  process.on('unhandledRejection', (reason) => {
    console.error('[Hương Việt][UNHANDLED_REJECTION]', reason && reason.stack ? reason.stack : reason);
  });
  process.on('uncaughtException', (err) => {
    console.error('[Hương Việt][UNCAUGHT_EXCEPTION]', err && err.stack ? err.stack : err);
    shutdown(1);
  });
}

module.exports = {
  createAppServer,
  resolvePort,
  detectLanIps,
};
