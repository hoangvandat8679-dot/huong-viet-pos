'use strict';

/* ==========================================================================
   Hương Việt — Zero-Dependency RFC 6455 WebSocket Server & Broadcast Hub (/ws)
   7/16/64-bit outbound frames · Masked inbound stream parser + fragmentation
   25s ping/pong heartbeat · { type, payload, ts } broadcasts
   ========================================================================== */

const crypto = require('node:crypto');
const { isSafeSameOrigin, getClientIp } = require('./security');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const OPCODE_CONT = 0x0;
const OPCODE_TEXT = 0x1;
const OPCODE_BIN = 0x2;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;

const MAX_FRAME_BYTES = 1 * 1024 * 1024;   // 1 MiB inbound single-frame limit
const MAX_MESSAGE_BYTES = 2 * 1024 * 1024; // 2 MiB inbound fragmented-message limit
const DEFAULT_MAX_CLIENTS = 500;
const DEFAULT_MAX_CLIENTS_PER_IP = 50;

const GUEST_EXPIRED_CLOSE_CODE = 4408;
const GUEST_EXPIRED_CLOSE_REASON = 'Guest session expired (3h)';
const DEFAULT_GUEST_SWEEP_MS = 10000;

const STRICT_STAFF_ONLY_PREFIXES = [
  'audit:',
  'security:',
  'staff:',
  'permissions:',
  'attendance:',
  'shift:',
  'shifts:',
  'invoice:',
  'invoices:',
  'inventory:',
  'recipe:',
  'recipes:',
  'session:',
  'settings:',
];

const OPS_SCREEN_ALLOWED_PREFIXES = [
  'orders:',
  'order:',
  'item:',
  'alerts:',
  'alert:',
  'payment:',
  'reservation:',
  'reservations:',
  'group:',
];

const OPS_SCREEN_ALLOWED_EVENTS = new Set([
  'tables:updated',
  'stations:updated',
  'settings:language_updated',
  'i18n:updated',
  'qr:approval_needed',
]);

const STAFF_ROLE_SET = new Set(['owner', 'manager', 'cashier', 'chef', 'kitchen', 'hall']);

// All prefixes hidden from anonymous/guest clients by default
const STAFF_ONLY_PREFIXES = [
  ...STRICT_STAFF_ONLY_PREFIXES,
  ...OPS_SCREEN_ALLOWED_PREFIXES,
  'tables:',
  'stations:',
  'qr:',
];

function isStrictStaffOnlyEvent(type) {
  const t = String(type || '');
  if (t === 'settings:language_updated') return false;
  for (let i = 0; i < STRICT_STAFF_ONLY_PREFIXES.length; i++) {
    if (t.startsWith(STRICT_STAFF_ONLY_PREFIXES[i])) return true;
  }
  return false;
}

function isOpsAllowedEvent(type) {
  const t = String(type || '');
  if (OPS_SCREEN_ALLOWED_EVENTS.has(t)) return true;
  for (let i = 0; i < OPS_SCREEN_ALLOWED_PREFIXES.length; i++) {
    if (t.startsWith(OPS_SCREEN_ALLOWED_PREFIXES[i])) return true;
  }
  return false;
}

function isStaffOnlyEvent(type) {
  const t = String(type || '');
  if (t === 'settings:language_updated') return false;
  for (let i = 0; i < STAFF_ONLY_PREFIXES.length; i++) {
    if (t.startsWith(STAFF_ONLY_PREFIXES[i])) return true;
  }
  return false;
}

/**
 * Encodes an unmasked server-to-client RFC 6455 frame supporting
 * 7-bit (<126), 16-bit (126..65535), and 64-bit (>=65536) payload lengths.
 */
function encodeFrame(opcode, payloadBuffer = Buffer.alloc(0)) {
  const payload = Buffer.isBuffer(payloadBuffer)
    ? payloadBuffer
    : Buffer.from(String(payloadBuffer), 'utf8');
  const len = payload.length;
  let header;

  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 65535) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return len > 0 ? Buffer.concat([header, payload], header.length + len) : header;
}

function isValidEchoCloseCode(code) {
  return (
    (code >= 1000 && code <= 1003) ||
    (code >= 1007 && code <= 1011) ||
    (code >= 3000 && code <= 4999)
  );
}

function parseExpiresAtMs(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (val instanceof Date) {
    const ms = val.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return Number.isFinite(n) ? n : null;
    }
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/**
 * Creates an RFC 6455 WebSocket broadcast hub and attaches to a Node http.Server.
 *
 * @param {object} [options]
 * @param {import('node:http').Server} [options.server]
 * @param {string} [options.path='/ws']
 * @param {number} [options.heartbeatMs=25000]
 * @param {number} [options.guestSweepIntervalMs=10000]
 * @param {(client: object, msg: any) => void} [options.onMessage]
 * @param {(req: import('node:http').IncomingMessage) => object|null} [options.verifyUpgrade]
 */
function createWsHub({
  server,
  path: wsPath = '/ws',
  heartbeatMs = 25000,
  guestSweepIntervalMs = DEFAULT_GUEST_SWEEP_MS,
  maxClients = Math.max(10, Number(process.env.WS_MAX_CLIENTS) || DEFAULT_MAX_CLIENTS),
  maxPerIp = Math.max(5, Number(process.env.WS_MAX_CLIENTS_PER_IP) || DEFAULT_MAX_CLIENTS_PER_IP),
  onMessage,
  verifyUpgrade,
} = {}) {
  const clients = new Set();
  const sweepIntervalMs = Math.max(20, Number(guestSweepIntervalMs) || DEFAULT_GUEST_SWEEP_MS);
  let nextClientId = 1;
  let attachedServer = null;

  function writeRaw(client, frameBuf) {
    if (client.closed || !client.socket || !client.socket.writable) return false;
    try {
      client.socket.write(frameBuf);
      return true;
    } catch (_) {
      destroyClient(client);
      return false;
    }
  }

  function destroyClient(client) {
    if (client.closed) return;
    client.closed = true;
    clients.delete(client);
    client.rx = Buffer.alloc(0);
    client.fragments = [];
    client.fragmentBytes = 0;
    try {
      client.socket.destroy();
    } catch (_) {}
  }

  function closeClient(client, code = 1000, reason = '') {
    if (client.closed) return;
    client.closed = true;
    clients.delete(client);
    client.rx = Buffer.alloc(0);
    client.fragments = [];
    client.fragmentBytes = 0;

    try {
      if (client.socket && client.socket.writable) {
        const reasonBuf = reason ? Buffer.from(String(reason).slice(0, 120), 'utf8') : Buffer.alloc(0);
        const closePayload = Buffer.allocUnsafe(2 + reasonBuf.length);
        closePayload.writeUInt16BE(code, 0);
        if (reasonBuf.length > 0) reasonBuf.copy(closePayload, 2);
        client.socket.write(encodeFrame(OPCODE_CLOSE, closePayload));
        client.socket.end();
      }
    } catch (_) {}

    const killTimer = setTimeout(() => {
      try {
        client.socket.destroy();
      } catch (_) {}
    }, 300);
    if (killTimer.unref) killTimer.unref();
  }

  function isGuestExpired(client, now = Date.now()) {
    return Boolean(
      client &&
      !client.closed &&
      !client.isStaff &&
      typeof client.guestExpiresAt === 'number' &&
      Number.isFinite(client.guestExpiresAt) &&
      now >= client.guestExpiresAt
    );
  }

  function expireGuestClient(
    client,
    reason = 'GUEST_SESSION_EXPIRED',
    closeReason = GUEST_EXPIRED_CLOSE_REASON
  ) {
    if (!client || client.closed) return false;
    send(client, 'session:guest_expired', {
      table_code: client.guestTableCode || null,
      reason: String(reason || 'GUEST_SESSION_EXPIRED'),
    });
    closeClient(client, GUEST_EXPIRED_CLOSE_CODE, closeReason);
    return true;
  }

  function sweepExpiredGuests(now = Date.now()) {
    let expired = 0;
    for (const client of [...clients]) {
      if (client.closed) {
        clients.delete(client);
        continue;
      }
      if (isGuestExpired(client, now)) {
        if (expireGuestClient(client, 'GUEST_SESSION_EXPIRED', GUEST_EXPIRED_CLOSE_REASON)) {
          expired++;
        }
      }
    }
    return expired;
  }

  function dispatchCompleteMessage(client, opcode, payloadBuf) {
    if (isGuestExpired(client)) {
      expireGuestClient(client);
      return;
    }
    if (opcode !== OPCODE_TEXT) return;
    let parsed;
    try {
      parsed = JSON.parse(payloadBuf.toString('utf8'));
    } catch (_) {
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;

    // Application-level JSON ping support alongside RFC 6455 0x9/0xA control ping/pong
    if (parsed.type === 'ping') {
      send(client, 'pong', parsed.payload || {});
    }
    if (typeof onMessage === 'function') {
      try {
        onMessage(client, parsed);
      } catch (_) {}
    }
  }

  function processIncomingChunk(client, chunk) {
    if (client.closed || !chunk || chunk.length === 0) return;
    if (isGuestExpired(client)) {
      expireGuestClient(client);
      return;
    }

    client.rx =
      client.rx.length === 0
        ? Buffer.from(chunk)
        : Buffer.concat([client.rx, chunk], client.rx.length + chunk.length);

    while (!client.closed && client.rx.length >= 2) {
      const b0 = client.rx[0];
      const b1 = client.rx[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;

      // Extensions were not negotiated (RSV must be 0), and client->server frames MUST be masked
      if (rsv !== 0 || !masked) {
        closeClient(client, 1002, 'Protocol error');
        return;
      }

      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (client.rx.length < 4) break;
        payloadLen = client.rx.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (client.rx.length < 10) break;
        const bigLen = client.rx.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_FRAME_BYTES)) {
          closeClient(client, 1009, 'Frame too large');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      // Control frames (0x8..0xF) must NEVER be fragmented and must have payload <= 125 bytes
      if (opcode >= 0x8 && (!fin || payloadLen > 125)) {
        closeClient(client, 1002, 'Invalid control frame');
        return;
      }

      if (payloadLen > MAX_FRAME_BYTES) {
        closeClient(client, 1009, 'Frame too large');
        return;
      }

      const maskOffset = offset;
      const dataOffset = maskOffset + 4;
      const totalFrameBytes = dataOffset + payloadLen;

      if (client.rx.length < totalFrameBytes) {
        break;
      }

      const payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = client.rx[dataOffset + i] ^ client.rx[maskOffset + (i & 3)];
      }

      client.rx =
        totalFrameBytes === client.rx.length
          ? Buffer.alloc(0)
          : Buffer.from(client.rx.subarray(totalFrameBytes));

      client.isAlive = true;

      if (isGuestExpired(client)) {
        expireGuestClient(client);
        return;
      }

      if (opcode === OPCODE_CLOSE) {
        if (payload.length === 1) {
          closeClient(client, 1002);
          return;
        }
        const rawCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        const echoCode = isValidEchoCloseCode(rawCode) ? rawCode : 1002;
        closeClient(client, echoCode);
        return;
      }

      if (opcode === OPCODE_PING) {
        writeRaw(client, encodeFrame(OPCODE_PONG, payload));
        continue;
      }

      if (opcode === OPCODE_PONG) {
        client.isAlive = true;
        continue;
      }

      if (opcode === OPCODE_TEXT || opcode === OPCODE_BIN) {
        if (client.fragments.length > 0) {
          closeClient(client, 1002, 'Unfinished fragmented message');
          return;
        }
        if (fin) {
          dispatchCompleteMessage(client, opcode, payload);
        } else {
          client.fragmentOpcode = opcode;
          client.fragments.push(payload);
          client.fragmentBytes = payload.length;
        }
        continue;
      }

      if (opcode === OPCODE_CONT) {
        if (client.fragments.length === 0) {
          closeClient(client, 1002, 'Unexpected continuation frame');
          return;
        }
        client.fragmentBytes += payload.length;
        if (client.fragmentBytes > MAX_MESSAGE_BYTES) {
          closeClient(client, 1009, 'Message too large');
          return;
        }
        client.fragments.push(payload);
        if (fin) {
          const fullBuf = Buffer.concat(client.fragments, client.fragmentBytes);
          const msgOpcode = client.fragmentOpcode;
          client.fragments = [];
          client.fragmentBytes = 0;
          client.fragmentOpcode = 0;
          dispatchCompleteMessage(client, msgOpcode, fullBuf);
        }
        continue;
      }

      closeClient(client, 1002, 'Unsupported opcode');
      return;
    }
  }

  function handleUpgrade(req, socket, head) {
    socket.on('error', () => {});

    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch (_) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (pathname !== wsPath) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const upgradeHeader = String(req.headers.upgrade || '').toLowerCase();
    const wsKey = req.headers['sec-websocket-key'];
    const wsVersion = req.headers['sec-websocket-version'];

    if (wsVersion && String(wsVersion).trim() !== '13') {
      socket.write(
        'HTTP/1.1 426 Upgrade Required\r\n' +
          'Sec-WebSocket-Version: 13\r\n' +
          'Connection: close\r\n\r\n'
      );
      socket.destroy();
      return;
    }

    if (upgradeHeader !== 'websocket' || !wsKey || typeof wsKey !== 'string' || !wsKey.trim()) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    // Reject cross-site WebSocket handshakes (CSWSH); allows absent Origin for CLI/test clients
    if (!isSafeSameOrigin(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const clientIp = getClientIp(req);
    if (clients.size >= maxClients) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    let ipCount = 0;
    for (const c of clients) {
      if (!c.closed && c.ip === clientIp) ipCount++;
    }
    if (ipCount >= maxPerIp) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    let auth = null;
    if (typeof verifyUpgrade === 'function') {
      try {
        auth = verifyUpgrade(req) || null;
      } catch (_) {
        auth = null;
      }
    }

    const acceptKey = crypto
      .createHash('sha1')
      .update(wsKey.trim() + WS_GUID)
      .digest('base64');

    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30000);

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey}\r\n` +
        '\r\n'
    );

    const hasGuestContext = Boolean(
      auth &&
      (
        auth.guestSessionHash ||
        auth.guest_session_hash ||
        auth.guestTableCode ||
        auth.guest_table_code ||
        auth.guestExpiresAt != null ||
        auth.guest_expires_at != null ||
        auth.guestExpired === true
      )
    );
    const isOpsScreenHint = Boolean(auth && auth.isOpsScreen === true);
    const hasExplicitStaffIdentity = Boolean(
      auth && (auth.staff_id != null || auth.staffId != null || auth.token_hash || auth.tokenHash)
    );
    const hasLegacyStaffIdentity =
      !hasGuestContext &&
      !isOpsScreenHint &&
      (
        hasExplicitStaffIdentity ||
        Boolean(auth && auth.role && STAFF_ROLE_SET.has(String(auth.role).toLowerCase()))
      );
    const isStaff = Boolean(
      auth && (typeof auth.isStaff === 'boolean' ? auth.isStaff : hasLegacyStaffIdentity)
    );
    const isOpsScreen = isOpsScreenHint;
    const opsScreen = auth && auth.opsScreen ? String(auth.opsScreen) : null;
    const rawStaffId = auth ? (auth.staff_id ?? auth.staffId ?? auth.id) : null;
    const rawTokenHash = auth ? (auth.token_hash || auth.tokenHash || null) : null;

    const guestSessionHash =
      !isStaff && auth && (auth.guestSessionHash || auth.guest_session_hash)
        ? String(auth.guestSessionHash || auth.guest_session_hash)
        : null;
    const guestTableCode =
      !isStaff && auth && (auth.guestTableCode || auth.guest_table_code)
        ? String(auth.guestTableCode || auth.guest_table_code).trim()
        : null;
    const guestExpiresAt =
      !isStaff && auth
        ? parseExpiresAtMs(auth.guestExpiresAt ?? auth.guest_expires_at)
        : null;
    const alreadyExpiredGuest =
      !isStaff &&
      Boolean(
        (auth && auth.guestExpired === true) ||
        (guestExpiresAt !== null && Date.now() >= guestExpiresAt)
      );

    const client = {
      id: nextClientId++,
      socket,
      ip: clientIp,
      rx: Buffer.alloc(0),
      fragments: [],
      fragmentBytes: 0,
      fragmentOpcode: 0,
      isAlive: true,
      closed: false,
      connectedAt: Date.now(),
      isStaff,
      role: isStaff && auth && auth.role ? String(auth.role) : null,
      staffId: isStaff && rawStaffId != null ? rawStaffId : null,
      tokenHash: isStaff && rawTokenHash ? String(rawTokenHash) : null,
      isOpsScreen,
      opsScreen,
      guestSessionHash,
      guestTableCode,
      guestExpiresAt,
    };

    if (alreadyExpiredGuest) {
      const reason = (auth && auth.guestExpiredReason) || 'GUEST_SESSION_EXPIRED';
      expireGuestClient(client, reason, GUEST_EXPIRED_CLOSE_REASON);
      return;
    }

    clients.add(client);

    socket.on('data', (chunk) => processIncomingChunk(client, chunk));
    socket.on('end', () => destroyClient(client));
    socket.on('close', () => destroyClient(client));
    socket.on('error', () => destroyClient(client));

    if (head && head.length > 0) {
      processIncomingChunk(client, head);
    }
  }

  function attach(httpServer) {
    if (!httpServer || attachedServer === httpServer) return;
    attachedServer = httpServer;
    httpServer.on('upgrade', handleUpgrade);
  }

  if (server) {
    attach(server);
  }

  const pingFrame = encodeFrame(OPCODE_PING, Buffer.alloc(0));
  const heartbeatInterval = setInterval(() => {
    for (const client of clients) {
      if (client.closed) {
        clients.delete(client);
        continue;
      }
      if (!client.isAlive) {
        destroyClient(client);
        continue;
      }
      client.isAlive = false;
      writeRaw(client, pingFrame);
    }
  }, heartbeatMs);
  if (heartbeatInterval.unref) heartbeatInterval.unref();

  const guestSweepInterval = setInterval(() => {
    sweepExpiredGuests();
  }, sweepIntervalMs);
  if (guestSweepInterval.unref) guestSweepInterval.unref();

  function send(client, type, payload = {}) {
    const envelope = JSON.stringify({ type, payload, ts: Date.now() });
    const frame = encodeFrame(OPCODE_TEXT, Buffer.from(envelope, 'utf8'));
    return writeRaw(client, frame);
  }

  function broadcast(type, payload = {}, options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const strictStaffOnly = opts.strictStaffOnly === true;
    const staffOnly = strictStaffOnly
      ? true
      : typeof opts.staffOnly === 'boolean'
      ? opts.staffOnly
      : isStaffOnlyEvent(type);

    // Fail-closed operational channel gate:
    // - Public / explicit { staffOnly: false } events: delivered to all clients
    // - Staff-only events: isOpsScreen receives ONLY if !strictStaffOnly && !isStrictStaffOnlyEvent(type) && isOpsAllowedEvent(type)
    const allowOpsScreen =
      !staffOnly || (!strictStaffOnly && !isStrictStaffOnlyEvent(type) && isOpsAllowedEvent(type));

    const now = Date.now();
    const hasPublicPayload = opts.publicPayload !== undefined;
    const primaryFrame = encodeFrame(
      OPCODE_TEXT,
      Buffer.from(JSON.stringify({ type, payload, ts: now }), 'utf8')
    );
    const publicFrame = hasPublicPayload
      ? encodeFrame(
          OPCODE_TEXT,
          Buffer.from(JSON.stringify({ type, payload: opts.publicPayload, ts: now }), 'utf8')
        )
      : null;

    let delivered = 0;
    for (const client of [...clients]) {
      if (client.closed) {
        clients.delete(client);
        continue;
      }
      if (isGuestExpired(client, now)) {
        expireGuestClient(client);
        continue;
      }
      if (hasPublicPayload) {
        const canReceivePrimary =
          client.isStaff ||
          (client.isOpsScreen && opts.allowOpsPrimary === true && !strictStaffOnly && !isStrictStaffOnlyEvent(type));
        if (writeRaw(client, canReceivePrimary ? primaryFrame : publicFrame)) delivered++;
        continue;
      }
      if (staffOnly) {
        if (!client.isStaff && !(client.isOpsScreen && allowOpsScreen)) continue;
      }
      if (writeRaw(client, primaryFrame)) delivered++;
    }
    return delivered;
  }

  function disconnectByTokenHash(tokenHash, payload = null) {
    if (!tokenHash) return 0;
    const targetHash = String(tokenHash);
    let kicked = 0;
    for (const client of [...clients]) {
      if (client.tokenHash && client.tokenHash === targetHash) {
        if (payload) send(client, 'session:revoked', payload);
        closeClient(client, 4401, 'Session revoked');
        kicked++;
      }
    }
    return kicked;
  }

  function disconnectByStaffId(staffId, { keepTokenHash = '', payload = null } = {}) {
    if (staffId === null || staffId === undefined) return 0;
    const targetId = String(staffId);
    const keep = keepTokenHash ? String(keepTokenHash) : '';
    let kicked = 0;
    for (const client of [...clients]) {
      if (client.staffId !== null && String(client.staffId) === targetId) {
        if (keep && client.tokenHash === keep) continue;
        if (payload) send(client, 'session:revoked', payload);
        closeClient(client, 4401, 'Session revoked');
        kicked++;
      }
    }
    return kicked;
  }

  function disconnectAllStaff({ keepTokenHash = '', payload = null } = {}) {
    const keep = keepTokenHash ? String(keepTokenHash) : '';
    let kicked = 0;
    for (const client of [...clients]) {
      if (!client.isStaff) continue;
      if (keep && client.tokenHash === keep) continue;
      if (payload) send(client, 'session:revoked', payload);
      closeClient(client, 4401, 'Session revoked');
      kicked++;
    }
    return kicked;
  }

  function disconnectGuestSessionByHash(sessionHash, reason = 'GUEST_SESSION_EXPIRED') {
    if (!sessionHash) return 0;
    const targetHash = String(sessionHash);
    let kicked = 0;
    for (const client of [...clients]) {
      if (client.guestSessionHash && client.guestSessionHash === targetHash) {
        if (expireGuestClient(client, reason, GUEST_EXPIRED_CLOSE_REASON)) {
          kicked++;
        }
      }
    }
    return kicked;
  }

  function disconnectGuestSessionsByTable(tableCode, reason = 'GUEST_SESSION_EXPIRED') {
    if (tableCode === null || tableCode === undefined || tableCode === '') return 0;
    const targetTable = String(tableCode).trim().toUpperCase();
    let kicked = 0;
    for (const client of [...clients]) {
      if (
        client.guestTableCode &&
        String(client.guestTableCode).trim().toUpperCase() === targetTable
      ) {
        if (expireGuestClient(client, reason, GUEST_EXPIRED_CLOSE_REASON)) {
          kicked++;
        }
      }
    }
    return kicked;
  }

  function close() {
    clearInterval(heartbeatInterval);
    clearInterval(guestSweepInterval);
    if (attachedServer) {
      try {
        attachedServer.off('upgrade', handleUpgrade);
      } catch (_) {}
      attachedServer = null;
    }
    for (const client of [...clients]) {
      closeClient(client, 1001, 'Server shutting down');
    }
    clients.clear();
  }

  return {
    attach,
    handleUpgrade,
    broadcast,
    send,
    disconnectByTokenHash,
    disconnectByStaffId,
    disconnectAllStaff,
    disconnectGuestSessionByHash,
    disconnectGuestSessionsByTable,
    sweepExpiredGuests,
    clients,
    getClientCount: () => clients.size,
    close,
  };
}

module.exports = {
  createWsHub,
  encodeFrame,
  GUEST_EXPIRED_CLOSE_CODE,
  STAFF_ONLY_PREFIXES,
  STRICT_STAFF_ONLY_PREFIXES,
  OPS_SCREEN_ALLOWED_PREFIXES,
  OPS_SCREEN_ALLOWED_EVENTS,
  isStaffOnlyEvent,
  isStrictStaffOnlyEvent,
  isOpsAllowedEvent,
};
