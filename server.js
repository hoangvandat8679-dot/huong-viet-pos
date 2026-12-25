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
  '/': { file: 'src/web/storefront/index.html', title: 'Hương Việt', role: 'Trang chủ & Đặt bàn', required: true },
  '/order': { file: 'src/web/storefront/index.html', title: 'Gọi món tại bàn', role: 'QR Table Ordering', required: true },
  '/kitchen': { file: 'src/web/kitchen/kitchen.html', title: 'Màn hình Bếp (Kitchen KDS)', role: 'Bếp · KDS' },
  '/bep': { file: 'src/web/kitchen/kitchen.html', title: 'Màn hình Bếp (Kitchen KDS)', role: 'Bếp · KDS' },
  '/hall': { file: 'src/web/hall/hall.html', title: 'Màn hình Phục vụ (Hall Runner)', role: 'Phục vụ · Hall' },
  '/pos': { file: 'src/web/pos/pos.html', title: 'Màn hình Thu ngân & Thanh toán (POS)', role: 'Thu ngân · POS' },
  '/thanh-toan': { file: 'src/web/pos/pos.html', title: 'Màn hình Thu ngân & Thanh toán (POS)', role: 'Thu ngân · POS' },
  '/admin': { file: 'src/web/admin/admin.html', title: 'Trang Quản trị Hệ thống (Admin)', role: 'Quản trị · Admin' },
  '/quan-tri': { file: 'src/web/admin/admin.html', title: 'Trang Quản trị Hệ thống (Admin)', role: 'Quản trị · Admin' },
});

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
  '/shared/ops.css': 'src/web/shared/ops.css',
  '/shared/client.js': 'src/web/shared/client.js',
});

// Universal Node + Browser UMD bundles exposed under /shared/*
const SHARED_SERVER_MODULES = Object.freeze({
  '/shared/qr.js': 'src/server/qr.js',
  '/shared/modifiers.js': 'src/server/modifiers.js',
});

// Sensitive backend/internal paths inside rootDir that must NEVER be served statically
const BLOCKED_TOP_DIRS = new Set(['data', 'docs', 'lib', 'node_modules', 'public', 'scripts', 'src', 'tests', 'tools']);
const BLOCKED_ROOT_FILES = new Set([
  'server.js',
  'package.json',
  'package-lock.json',
  'build.py',
  'readme.md',
  'project.md',
  'security.md',
]);
const BLOCKED_FILE_RE = /\.(db|sqlite|sqlite3)([-.].*)?$|\.(py|log|md|sql|tmp|yml|yaml)$/i;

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

function sendJson(res, statusCode, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendPlainError(res, statusCode, message, extraHeaders = {}) {
  const body = Buffer.from(message, 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

async function serveDiskFile(req, res, absPath, { contentTypeOverride, forceNoCache = false } = {}) {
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
    if (!res.headersSent) sendPlainError(res, 500, 'Lỗi đọc tệp tin');
    else res.destroy();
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

  const db = createDatabase({
    dbPath,
    forceJsonFallback: Boolean(options.forceJsonFallback),
    seedNow: options.seedNow,
  });

  const server = http.createServer();
  const wsHub = createWsHub({ server, path: '/ws', heartbeatMs: 25000 });

  const getPort = () => {
    const addr = server.address();
    return addr && typeof addr === 'object' && typeof addr.port === 'number'
      ? addr.port
      : configuredPort;
  };

  const apiHandler = createApiHandler({
    db,
    wsHub,
    qr,
    xlsx,
    getPort,
    rootDir,
  });

  server.on('request', async (req, res) => {
    try {
      const rawUrl = req.url || '/';
      const isRawApi = /^\/api(?:[/?#]|$)/.test(rawUrl);
      if (rawUrl.includes('..')) {
        // Check raw URL before URL() normalizes away encoded/unencoded '../' traversal probes
        let rawDecoded = rawUrl;
        try {
          rawDecoded = decodeURIComponent(rawUrl.split('?')[0]);
        } catch (_) {
          if (isRawApi) {
            sendJson(res, 400, {
              ok: false,
              error: 'Đường dẫn yêu cầu không hợp lệ',
              code: 'INVALID_URL',
              details: {},
            });
          } else {
            sendPlainError(res, 400, 'Malformed URI');
          }
          return;
        }
        const rawSegs = rawDecoded.split('/');
        if (rawSegs.includes('..')) {
          sendPlainError(res, 403, 'Forbidden');
          return;
        }
      }

      let parsedUrl;
      try {
        parsedUrl = new URL(rawUrl, `http://${req.headers.host || 'localhost'}`);
      } catch (_) {
        if (isRawApi) {
          sendJson(res, 400, {
            ok: false,
            error: 'Đường dẫn yêu cầu không hợp lệ',
            code: 'INVALID_URL',
            details: {},
          });
        } else {
          sendPlainError(res, 400, 'Bad Request');
        }
        return;
      }

      const pathname = parsedUrl.pathname;

      // 1. Mount /api/* REST router (never falls through to static HTML)
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        if (req.method === 'OPTIONS') {
          res.writeHead(204, {
            'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Accept',
            'Cache-Control': 'no-store',
          });
          res.end();
          return;
        }
        const handled = await apiHandler(req, res, parsedUrl);
        if (handled === false && !res.headersSent) {
          sendJson(res, 404, {
            ok: false,
            error: `Không tìm thấy API endpoint: ${req.method} ${pathname}`,
            code: 'API_NOT_FOUND',
          });
        }
        return;
      }

      // 2. Non-API routes only accept GET and HEAD
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendPlainError(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
        return;
      }

      // 3. /favicon.ico -> 204 No Content (prevents browser 404 console noise)
      if (pathname === '/favicon.ico') {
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
        if (!ok) sendPlainError(res, 404, `Không tìm thấy ${pathname}`);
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
        if (!ok) sendPlainError(res, 404, 'Not Found');
        return;
      }

      // 6. Clean HTML screen routes (dynamic per-request disk check + Vietnamese fallback)
      if (Object.prototype.hasOwnProperty.call(CLEAN_HTML_ROUTES, pathname)) {
        const routeDef = CLEAN_HTML_ROUTES[pathname];
        const htmlPath = path.join(rootDir, routeDef.file);
        const served = await serveDiskFile(req, res, htmlPath, {
          contentTypeOverride: 'text/html; charset=utf-8',
          forceNoCache: true,
        });
        if (served) return;

        if (routeDef.required) {
          sendPlainError(res, 404, `Không tìm thấy ${routeDef.file}`);
          return;
        }

        const fallbackBuf = Buffer.from(renderFallbackHtml(routeDef), 'utf8');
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
        sendPlainError(res, 400, 'Malformed URI');
        return;
      }

      if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
        sendPlainError(res, 403, 'Forbidden');
        return;
      }

      const relPosix = decodedPath.replace(/^\/+/, '');
      if (!relPosix || isSensitiveRelativePath(relPosix)) {
        sendPlainError(res, 403, 'Forbidden');
        return;
      }

      // 7a. /images/* -> public/images/* (strict realpath containment check)
      if (relPosix === 'images' || relPosix.startsWith('images/')) {
        const imagesRel = relPosix.slice('images/'.length);
        if (!imagesRel) {
          sendPlainError(res, 403, 'Forbidden');
          return;
        }
        const imagesDir = path.resolve(rootDir, 'public', 'images');
        let realImagesDir;
        try {
          realImagesDir = await fsp.realpath(imagesDir);
        } catch (_) {
          sendPlainError(res, 404, 'Not Found');
          return;
        }
        const imgCandidate = path.resolve(imagesDir, imagesRel);
        if (
          imgCandidate === imagesDir ||
          !imgCandidate.startsWith(imagesDir + path.sep)
        ) {
          sendPlainError(res, 403, 'Forbidden');
          return;
        }
        let realImgCandidate;
        try {
          realImgCandidate = await fsp.realpath(imgCandidate);
        } catch (err) {
          if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
            sendPlainError(res, 404, 'Not Found');
            return;
          }
          sendPlainError(res, 403, 'Forbidden');
          return;
        }
        if (
          realImgCandidate === realImagesDir ||
          !realImgCandidate.startsWith(realImagesDir + path.sep)
        ) {
          sendPlainError(res, 403, 'Forbidden');
          return;
        }
        const imgServed = await serveDiskFile(req, res, realImgCandidate);
        if (!imgServed) sendPlainError(res, 404, 'Not Found');
        return;
      }

      // 7b. Reject direct browsing of /public/* or unexpected root static files
      const candidatePath = path.resolve(rootDir, relPosix);
      if (
        candidatePath === rootDir ||
        !candidatePath.startsWith(rootDir + path.sep)
      ) {
        sendPlainError(res, 403, 'Forbidden');
        return;
      }

      // Verify target exists and symlink realpath remains strictly inside realRootDir
      let realCandidate;
      try {
        realCandidate = await fsp.realpath(candidatePath);
      } catch (err) {
        if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
          sendPlainError(res, 404, 'Not Found');
          return;
        }
        sendPlainError(res, 403, 'Forbidden');
        return;
      }

      if (
        realCandidate === realRootDir ||
        !realCandidate.startsWith(realRootDir + path.sep)
      ) {
        sendPlainError(res, 403, 'Forbidden');
        return;
      }

      const served = await serveDiskFile(req, res, realCandidate);
      if (!served) {
        sendPlainError(res, 404, 'Not Found');
      }
    } catch (_) {
      if (!res.headersSent) {
        sendPlainError(res, 500, 'Internal Server Error');
      } else {
        res.destroy();
      }
    }
  });

  let closed = false;

  return {
    server,
    db,
    wsHub,
    api: apiHandler,
    get port() {
      return getPort();
    },
    listen(listenPort = configuredPort, listenHost = configuredHost) {
      return new Promise((resolve, reject) => {
        const onError = (err) => {
          server.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.off('error', onError);
          const actualPort = getPort();
          if (!options.quiet) {
            const lanIps = detectLanIps();
            console.log(`[Hương Việt] Máy chủ đang chạy tại http://localhost:${actualPort}`);
            for (const ip of lanIps) {
              console.log(`[Hương Việt] Mạng LAN (QR Bàn):   http://${ip}:${actualPort}`);
            }
          }
          resolve(actualPort);
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(listenPort, listenHost);
      });
    },
    close() {
      if (closed) return Promise.resolve();
      closed = true;
      return new Promise((resolve) => {
        try {
          wsHub.close();
        } catch (_) {}
        if (typeof server.closeIdleConnections === 'function') {
          try {
            server.closeIdleConnections();
          } catch (_) {}
        }
        server.close(() => {
          try {
            if (db && typeof db.close === 'function') db.close();
          } catch (_) {}
          resolve();
        });
        if (typeof server.closeAllConnections === 'function') {
          setTimeout(() => {
            try {
              server.closeAllConnections();
            } catch (_) {}
          }, 250).unref();
        }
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

  const shutdown = () => {
    const timer = setTimeout(() => process.exit(0), 3000);
    timer.unref();
    app.close().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  createAppServer,
  resolvePort,
  detectLanIps,
};
