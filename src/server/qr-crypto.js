'use strict';

/* ==========================================================================
   Hương Việt — Cryptographic QR Engine (HVQR1 320-Byte Authenticated Envelope)
   Zero external dependencies · Node.js built-ins (node:crypto, node:fs, node:path)
   RSA-2048 OAEP-SHA256 + HKDF-SHA256 (server pepper) + AES-256-GCM
   Supports Rotating Table QRs (purpose=0x01) & Employee QR Badges (purpose=0x02)
   ========================================================================== */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ENVELOPE_VERSION = 0x01;
const PURPOSE_TABLE_QR = 0x01;
const PURPOSE_EMPLOYEE_BADGE = 0x02;
const ENVELOPE_SIZE = 320;
const HEADER_SIZE = 4;
const WRAPPED_SEED_SIZE = 256;
const IV_SIZE = 12;
const TAG_SIZE = 16;
const PLAINTEXT_SIZE = 32;

const GUEST_SESSION_TTL_SEC = 10800; // 3 hours hard TTL
const DEFAULT_ROTATION_INTERVAL_SEC = 900; // 15 minutes
const DEFAULT_ROTATION_GRACE_SEC = 180; // 3 minutes
const MIN_ROTATION_INTERVAL_SEC = 60;
const MAX_ROTATION_INTERVAL_SEC = 3600;
const DEFAULT_CLOCK_SKEW_SEC = 60; // 60 seconds future iatSec skew tolerance

const AAD_PREFIX = Buffer.from('HVQR1:', 'ascii');
const B64URL_320_RE = /^[A-Za-z0-9_-]{427}$/;
const HEX_32_RE = /^[0-9a-f]{32}$/i;
const HEX_64_RE = /^[0-9a-f]{64}$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PURPOSE_NAME = Object.freeze({
  [PURPOSE_TABLE_QR]: 'table_qr',
  [PURPOSE_EMPLOYEE_BADGE]: 'employee_badge',
});

// RFC 9285 Base45 Alphabet (matches ISO/IEC 18004 QR Alphanumeric charset)
const BASE45_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
const BASE45_DECODE_MAP = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE45_ALPHABET.length; i++) {
  BASE45_DECODE_MAP[BASE45_ALPHABET.charCodeAt(i)] = i;
}

/**
 * RFC 9285 Base45 encoder.
 * Encodes 2-byte pairs into 3 base45 chars (little-endian), trailing 1 byte into 2 chars.
 */
function base45Encode(input) {
  let buf;
  if (Buffer.isBuffer(input)) {
    buf = input;
  } else if (input instanceof Uint8Array) {
    buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  } else if (typeof input === 'string') {
    buf = Buffer.from(input, 'utf8');
  } else {
    throw new TypeError('base45Encode expects a Buffer, Uint8Array, or string');
  }

  const out = [];
  for (let i = 0; i < buf.length; i += 2) {
    if (i + 1 < buf.length) {
      const v = (buf[i] << 8) | buf[i + 1];
      const c = v % 45;
      const d = ((v - c) / 45) % 45;
      const e = Math.floor(v / 2025);
      out.push(BASE45_ALPHABET[c], BASE45_ALPHABET[d], BASE45_ALPHABET[e]);
    } else {
      const v = buf[i];
      const c = v % 45;
      const d = (v - c) / 45;
      out.push(BASE45_ALPHABET[c], BASE45_ALPHABET[d]);
    }
  }
  return out.join('');
}

/**
 * RFC 9285 Base45 decoder with strict character, length, and overflow checks.
 * Rejects len % 3 === 1, non-alphabet chars, triplets > 65535, and pairs > 255.
 */
function base45Decode(str) {
  if (typeof str !== 'string') {
    const err = new RangeError('Base45 input must be a string');
    err.code = 'INVALID_BASE45';
    throw err;
  }
  const len = str.length;
  if (len % 3 === 1) {
    const err = new RangeError('Invalid Base45 length (mod 3 === 1)');
    err.code = 'INVALID_BASE45';
    throw err;
  }
  if (len === 0) return Buffer.alloc(0);

  const outLen = Math.floor(len / 3) * 2 + (len % 3 === 2 ? 1 : 0);
  const out = Buffer.allocUnsafe(outLen);
  let outPos = 0;

  for (let i = 0; i < len; ) {
    const remaining = len - i;
    if (remaining >= 3) {
      const c0 = str.charCodeAt(i);
      const c1 = str.charCodeAt(i + 1);
      const c2 = str.charCodeAt(i + 2);
      const d0 = c0 < 128 ? BASE45_DECODE_MAP[c0] : -1;
      const d1 = c1 < 128 ? BASE45_DECODE_MAP[c1] : -1;
      const d2 = c2 < 128 ? BASE45_DECODE_MAP[c2] : -1;
      if (d0 < 0 || d1 < 0 || d2 < 0) {
        const err = new RangeError('Invalid Base45 character');
        err.code = 'INVALID_BASE45';
        throw err;
      }
      const v = d0 + d1 * 45 + d2 * 2025;
      if (v > 0xffff) {
        const err = new RangeError('Base45 triplet overflow (> 65535)');
        err.code = 'INVALID_BASE45';
        throw err;
      }
      out[outPos++] = (v >>> 8) & 0xff;
      out[outPos++] = v & 0xff;
      i += 3;
    } else {
      const c0 = str.charCodeAt(i);
      const c1 = str.charCodeAt(i + 1);
      const d0 = c0 < 128 ? BASE45_DECODE_MAP[c0] : -1;
      const d1 = c1 < 128 ? BASE45_DECODE_MAP[c1] : -1;
      if (d0 < 0 || d1 < 0) {
        const err = new RangeError('Invalid Base45 character');
        err.code = 'INVALID_BASE45';
        throw err;
      }
      const v = d0 + d1 * 45;
      if (v > 0xff) {
        const err = new RangeError('Base45 pair overflow (> 255)');
        err.code = 'INVALID_BASE45';
        throw err;
      }
      out[outPos++] = v & 0xff;
      i += 2;
    }
  }
  return out;
}

function generateRsa2048KeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKeyPem: publicKey, privateKeyPem: privateKey };
}

function buildAad(header4B, wrappedSeed) {
  const wrappedHash = crypto.createHash('sha256').update(wrappedSeed).digest();
  return Buffer.concat([AAD_PREFIX, header4B, wrappedHash], AAD_PREFIX.length + HEADER_SIZE + 32);
}

function deriveDek(seed32B, serverPepper32B, aad) {
  return Buffer.from(crypto.hkdfSync('sha256', seed32B, serverPepper32B, aad, 32));
}

function decodeCanonicalBase64Url320(candidate) {
  if (typeof candidate !== 'string' || !B64URL_320_RE.test(candidate)) {
    return null;
  }
  const buf = Buffer.from(candidate, 'base64url');
  if (buf.length !== ENVELOPE_SIZE) return null;
  if (buf.toString('base64url') !== candidate) return null;
  return buf;
}

function parseFiniteNonNegNumber(val) {
  if (typeof val === 'number') {
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed === '') return null;
    const n = Number(trimmed);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  return null;
}

function parseStrictNowSec(val) {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return Math.floor(val);
  }
  return Math.floor(Date.now() / 1000);
}

function normalizeBadgeIdBytes(badgeId) {
  if (badgeId === undefined || badgeId === null || badgeId === '') {
    return crypto.randomBytes(16);
  }
  if (Buffer.isBuffer(badgeId)) {
    if (badgeId.length !== 16) {
      throw new RangeError('badgeId Buffer must be exactly 16 bytes');
    }
    return Buffer.from(badgeId);
  }
  if (badgeId instanceof Uint8Array) {
    if (badgeId.length !== 16) {
      throw new RangeError('badgeId Uint8Array must be exactly 16 bytes');
    }
    return Buffer.from(badgeId);
  }
  const s = String(badgeId).trim();
  if (HEX_32_RE.test(s)) {
    return Buffer.from(s.toLowerCase(), 'hex');
  }
  if (UUID_RE.test(s)) {
    return Buffer.from(s.replace(/-/g, '').toLowerCase(), 'hex');
  }
  throw new RangeError('badgeId must be a 32-char hex string, UUID, or 16-byte Buffer');
}

function encodeTablePlaintext({ tableCode, rotEpoch = 1, iatSec, expSec }) {
  const cleanCode = String(tableCode ?? '').trim().toUpperCase();
  const codeBytes = Buffer.from(cleanCode, 'utf8');
  if (codeBytes.length === 0 || codeBytes.length > 8 || codeBytes.includes(0x00)) {
    throw new RangeError('tableCode must be 1..8 UTF-8 bytes without NUL characters');
  }
  const epochNum = Math.floor(Number(rotEpoch));
  if (!Number.isFinite(epochNum) || epochNum < 0 || epochNum > 0xffffffff) {
    throw new RangeError('rotEpoch must be a valid uint32');
  }
  const iat = Math.floor(Number(iatSec));
  const exp = Math.floor(Number(expSec));
  if (!Number.isFinite(iat) || iat < 0 || iat > 0xffffffff) {
    throw new RangeError('iatSec must be a valid uint32');
  }
  if (!Number.isFinite(exp) || exp <= iat || exp > 0xffffffff) {
    throw new RangeError('expSec must be a valid uint32 greater than iatSec');
  }

  const pt = Buffer.alloc(PLAINTEXT_SIZE, 0);
  codeBytes.copy(pt, 0);
  pt.writeUInt32BE(epochNum >>> 0, 8);
  pt.writeUInt32BE(iat >>> 0, 12);
  pt.writeUInt32BE(exp >>> 0, 16);
  crypto.randomBytes(12).copy(pt, 20);
  return pt;
}

function decodeTablePlaintext(pt) {
  if (!Buffer.isBuffer(pt) || pt.length !== PLAINTEXT_SIZE) return null;
  const codeSlice = pt.subarray(0, 8);
  let endIdx = 8;
  for (let i = 0; i < 8; i++) {
    if (codeSlice[i] === 0x00) {
      endIdx = i;
      for (let j = i + 1; j < 8; j++) {
        if (codeSlice[j] !== 0x00) return null; // Reject interior NUL padding corruption
      }
      break;
    }
  }
  if (endIdx === 0) return null;
  const tableCode = codeSlice.subarray(0, endIdx).toString('utf8').trim();
  if (!tableCode) return null;

  const rotEpoch = pt.readUInt32BE(8);
  const iatSec = pt.readUInt32BE(12);
  const expSec = pt.readUInt32BE(16);
  if (expSec <= iatSec) return null;
  return { tableCode, rotEpoch, iatSec, expSec };
}

function encodeEmployeePlaintext({ staffId, badgeVersion = 1, issuedAt, flags = 0, badgeIdBytes }) {
  const sid = Math.floor(Number(staffId));
  if (!Number.isFinite(sid) || sid < 1 || sid > 0xffffffff) {
    throw new RangeError('staffId must be a uint32 >= 1');
  }
  const bVer = Math.floor(Number(badgeVersion));
  if (!Number.isFinite(bVer) || bVer < 1 || bVer > 0xffff) {
    throw new RangeError('badgeVersion must be a uint16 >= 1');
  }
  const iat = Math.floor(Number(issuedAt));
  if (!Number.isFinite(iat) || iat < 0 || iat > 0xffffffff) {
    throw new RangeError('issuedAt must be a valid uint32');
  }
  const fl = Math.floor(Number(flags) || 0);
  if (!Number.isFinite(fl) || fl < 0 || fl > 0xffff) {
    throw new RangeError('flags must be a valid uint16');
  }
  if (!Buffer.isBuffer(badgeIdBytes) || badgeIdBytes.length !== 16) {
    throw new RangeError('badgeIdBytes must be 16 bytes');
  }

  const pt = Buffer.alloc(PLAINTEXT_SIZE, 0);
  pt.writeUInt32BE(sid >>> 0, 0);
  pt.writeUInt16BE(bVer & 0xffff, 4);
  pt.writeUInt32BE(iat >>> 0, 6);
  pt.writeUInt16BE(fl & 0xffff, 10);
  badgeIdBytes.copy(pt, 12);
  // Bytes 28..31 remain 0x00000000 (reserved)
  return pt;
}

function decodeEmployeePlaintext(pt) {
  if (!Buffer.isBuffer(pt) || pt.length !== PLAINTEXT_SIZE) return null;
  // Reserved bytes 28..31 MUST be zero
  if (pt.readUInt32BE(28) !== 0) return null;
  const staffId = pt.readUInt32BE(0);
  const badgeVersion = pt.readUInt16BE(4);
  const issuedAt = pt.readUInt32BE(6);
  const flags = pt.readUInt16BE(10);
  if (staffId < 1 || badgeVersion < 1) return null;
  const badgeId = pt.subarray(12, 28).toString('hex');
  return { staffId, badgeVersion, issuedAt, flags, badgeId };
}

function deriveInitialPepper() {
  const envPepper = process.env.HV_QR_PEPPER;
  if (typeof envPepper === 'string' && envPepper.trim().length >= 32) {
    const trimmed = envPepper.trim();
    if (HEX_64_RE.test(trimmed)) {
      return Buffer.from(trimmed.toLowerCase(), 'hex');
    }
    return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
  }
  return crypto.randomBytes(32);
}

/**
 * Creates a persistent (mode 0o600) or in-memory HVQR1 RSA-2048 + HKDF + AES-256-GCM
 * key ring manager for rotating Table QRs and long-lived Employee QR Badges.
 *
 * @param {object} [options]
 * @param {string|null} [options.keyFilePath=null] Path to 0o600 JSON key file (null or ':memory:' for pure in-memory)
 * @param {object|null} [options.db=null] Optional DB store instance for non-secret metadata sync
 */
function createQrCryptoManager({ keyFilePath = null, db = null } = {}) {
  const persistPath =
    typeof keyFilePath === 'string' && keyFilePath.trim() && keyFilePath.trim() !== ':memory:'
      ? path.resolve(keyFilePath.trim())
      : null;

  let serverPepper = null;
  let nextKid = 1;
  let lastRotatedAt = null;
  let nextRotationAt = null;
  let rotationTimer = null;
  let graceSweepTimer = null;
  let autoRotateActive = false;

  // Map<number, keyEntry> (kid is globally unique across table_qr & employee_badge)
  const keysByKid = new Map();
  // Cached KeyObjects to avoid re-parsing PEM on every seal/unseal
  const pubKeyCache = new Map();
  const privKeyCache = new Map();

  function allocateKid() {
    let attempts = 0;
    while (attempts < 65535) {
      const candidate = nextKid;
      nextKid = nextKid >= 65535 ? 1 : nextKid + 1;
      if (!keysByKid.has(candidate)) {
        return candidate;
      }
      attempts++;
    }
    throw new Error('Exhausted all 65535 QR key IDs');
  }

  function createKeyEntry(purpose, nowIso = new Date().toISOString()) {
    const kid = allocateKid();
    const { publicKeyPem, privateKeyPem } = generateRsa2048KeyPair();
    const entry = {
      kid,
      purpose,
      status: 'active',
      publicKeyPem,
      privateKeyPem,
      created_at: nowIso,
      grace_until: null,
      revoked_at: null,
    };
    keysByKid.set(kid, entry);
    pubKeyCache.set(kid, crypto.createPublicKey(publicKeyPem));
    privKeyCache.set(kid, crypto.createPrivateKey(privateKeyPem));
    return entry;
  }

  function getCachedPublicKey(entry) {
    let obj = pubKeyCache.get(entry.kid);
    if (!obj && entry.publicKeyPem) {
      obj = crypto.createPublicKey(entry.publicKeyPem);
      pubKeyCache.set(entry.kid, obj);
    }
    return obj || null;
  }

  function getCachedPrivateKey(entry) {
    if (!entry || entry.status === 'revoked' || !entry.privateKeyPem) return null;
    let obj = privKeyCache.get(entry.kid);
    if (!obj) {
      obj = crypto.createPrivateKey(entry.privateKeyPem);
      privKeyCache.set(entry.kid, obj);
    }
    return obj;
  }

  function wipePrivateKey(entry) {
    if (!entry) return;
    entry.privateKeyPem = null;
    privKeyCache.delete(entry.kid);
  }

  function toDbMeta(entry) {
    // STRICT non-secret metadata only — NEVER includes privateKeyPem, publicKeyPem, or serverPepper!
    return {
      kid: entry.kid,
      purpose: entry.purpose,
      status: entry.status,
      created_at: entry.created_at,
      grace_until: entry.grace_until || null,
      revoked_at: entry.revoked_at || null,
    };
  }

  function syncMetadataToDb() {
    if (!db) return;
    const metas = [];
    for (const entry of keysByKid.values()) {
      metas.push(toDbMeta(entry));
    }
    try {
      if (typeof db.syncQrKeyRing === 'function') {
        db.syncQrKeyRing(metas, { replace: true });
      } else if (typeof db.upsertQrKeyMeta === 'function') {
        for (const m of metas) db.upsertQrKeyMeta(m);
      } else if (typeof db.upsertQrKeyRing === 'function') {
        for (const m of metas) db.upsertQrKeyRing(m);
      }
    } catch (err) {
      console.error('[Hương Việt][QR-Crypto] DB metadata sync error:', err && err.message ? err.message : err);
    }
  }

  function persistToDisk() {
    if (!persistPath) return;
    const serialized = JSON.stringify(
      {
        version: 1,
        nextKid,
        lastRotatedAt,
        serverPepperHex: serverPepper.toString('hex'),
        keys: Array.from(keysByKid.values()).map((k) => ({
          kid: k.kid,
          purpose: k.purpose,
          status: k.status,
          publicKeyPem: k.publicKeyPem || null,
          privateKeyPem: k.status === 'revoked' ? null : k.privateKeyPem || null,
          created_at: k.created_at,
          grace_until: k.grace_until || null,
          revoked_at: k.revoked_at || null,
        })),
      },
      null,
      2
    );
    const tmpPath = `${persistPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    let fd = null;
    try {
      fs.mkdirSync(path.dirname(persistPath), { recursive: true });
      fd = fs.openSync(tmpPath, 'w', 0o600);
      fs.writeFileSync(fd, serialized, 'utf8');
      try {
        fs.fsyncSync(fd);
      } catch (_) {}
      fs.closeSync(fd);
      fd = null;
      try {
        fs.chmodSync(tmpPath, 0o600);
      } catch (_) {}
      fs.renameSync(tmpPath, persistPath);
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch (_) {}
      }
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch (_) {}
      console.error('[Hương Việt][QR-Crypto] Failed to persist key file:', err && err.message ? err.message : err);
    }
  }

  function loadFromDisk() {
    if (!persistPath || !fs.existsSync(persistPath)) return false;
    try {
      const raw = fs.readFileSync(persistPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !HEX_64_RE.test(String(parsed.serverPepperHex || ''))) {
        return false;
      }
      if (!Array.isArray(parsed.keys)) return false;

      serverPepper = Buffer.from(String(parsed.serverPepperHex).toLowerCase(), 'hex');
      lastRotatedAt = typeof parsed.lastRotatedAt === 'string' ? parsed.lastRotatedAt : null;

      let maxKid = 0;
      for (const rawKey of parsed.keys) {
        if (!rawKey || typeof rawKey !== 'object') continue;
        const kid = Math.floor(Number(rawKey.kid));
        if (!Number.isFinite(kid) || kid < 1 || kid > 65535) continue;
        const purpose = rawKey.purpose === 'employee_badge' ? 'employee_badge' : rawKey.purpose === 'table_qr' ? 'table_qr' : null;
        if (!purpose) continue;
        const status =
          rawKey.status === 'active' || rawKey.status === 'grace' || rawKey.status === 'revoked'
            ? rawKey.status
            : 'revoked';
        const entry = {
          kid,
          purpose,
          status,
          publicKeyPem: typeof rawKey.publicKeyPem === 'string' ? rawKey.publicKeyPem : null,
          privateKeyPem: status === 'revoked' ? null : typeof rawKey.privateKeyPem === 'string' ? rawKey.privateKeyPem : null,
          created_at: typeof rawKey.created_at === 'string' ? rawKey.created_at : new Date().toISOString(),
          grace_until: typeof rawKey.grace_until === 'string' ? rawKey.grace_until : null,
          revoked_at: typeof rawKey.revoked_at === 'string' ? rawKey.revoked_at : null,
        };
        if (entry.status !== 'revoked' && (!entry.publicKeyPem || !entry.privateKeyPem)) {
          entry.status = 'revoked';
          entry.privateKeyPem = null;
          entry.revoked_at = entry.revoked_at || new Date().toISOString();
        }
        keysByKid.set(kid, entry);
        if (entry.publicKeyPem) {
          pubKeyCache.set(kid, crypto.createPublicKey(entry.publicKeyPem));
        }
        if (entry.privateKeyPem) {
          privKeyCache.set(kid, crypto.createPrivateKey(entry.privateKeyPem));
        }
        if (kid > maxKid) maxKid = kid;
      }

      const storedNext = Math.floor(Number(parsed.nextKid));
      nextKid =
        Number.isFinite(storedNext) && storedNext >= 1 && storedNext <= 65535
          ? storedNext
          : maxKid >= 65535
          ? 1
          : maxKid + 1;
      return true;
    } catch (err) {
      console.error('[Hương Việt][QR-Crypto] Failed to load key file, re-initializing:', err && err.message ? err.message : err);
      keysByKid.clear();
      pubKeyCache.clear();
      privKeyCache.clear();
      return false;
    }
  }

  function findActiveKey(purpose) {
    let best = null;
    for (const entry of keysByKid.values()) {
      if (entry.purpose === purpose && entry.status === 'active' && entry.privateKeyPem) {
        if (!best || entry.kid > best.kid) best = entry;
      }
    }
    return best;
  }

  function clearGraceTimer() {
    if (graceSweepTimer) {
      clearTimeout(graceSweepTimer);
      graceSweepTimer = null;
    }
  }

  function scheduleGraceSweepTimer(nowMs = Date.now()) {
    clearGraceTimer();
    let earliestMs = Infinity;
    for (const entry of keysByKid.values()) {
      if (entry.status === 'grace' && entry.grace_until) {
        const expMs = Date.parse(entry.grace_until);
        if (Number.isFinite(expMs) && expMs < earliestMs) {
          earliestMs = expMs;
        }
      }
    }
    if (!Number.isFinite(earliestMs)) return;
    const delayMs = Math.max(25, Math.min(24 * 3600 * 1000, earliestMs - nowMs + 25));
    graceSweepTimer = setTimeout(() => {
      graceSweepTimer = null;
      sweepExpiredGraceKeys(Date.now());
    }, delayMs);
    if (graceSweepTimer.unref) graceSweepTimer.unref();
  }

  function sweepExpiredGraceKeys(nowMs = Date.now()) {
    let changed = false;
    const nowIso = new Date(nowMs).toISOString();
    for (const entry of keysByKid.values()) {
      if (entry.status === 'grace') {
        const expMs = entry.grace_until ? Date.parse(entry.grace_until) : 0;
        if (!Number.isFinite(expMs) || expMs <= nowMs) {
          entry.status = 'revoked';
          entry.revoked_at = nowIso;
          wipePrivateKey(entry);
          changed = true;
        }
      }
    }
    if (changed) {
      persistToDisk();
      syncMetadataToDb();
    }
    scheduleGraceSweepTimer(nowMs);
    return changed;
  }

  // Initialize key ring
  const loaded = loadFromDisk();
  let dirty = !loaded;
  if (!serverPepper) {
    serverPepper = deriveInitialPepper();
    dirty = true;
  }
  const initNowIso = new Date().toISOString();
  if (!findActiveKey('table_qr')) {
    createKeyEntry('table_qr', initNowIso);
    if (!lastRotatedAt) lastRotatedAt = initNowIso;
    dirty = true;
  }
  if (!findActiveKey('employee_badge')) {
    createKeyEntry('employee_badge', initNowIso);
    dirty = true;
  }
  const sweptOnBoot = sweepExpiredGraceKeys(Date.now());
  if (dirty && !sweptOnBoot) {
    persistToDisk();
    syncMetadataToDb();
  } else if (!sweptOnBoot) {
    syncMetadataToDb();
  }

  function sealEnvelope(purposeCode, plaintext32B) {
    const purposeName = PURPOSE_NAME[purposeCode];
    if (!purposeName) {
      throw new RangeError(`Unsupported QR purpose: ${purposeCode}`);
    }
    const activeKey = findActiveKey(purposeName);
    if (!activeKey) {
      throw new Error(`No active RSA key available for purpose=${purposeName}`);
    }
    const pubKeyObj = getCachedPublicKey(activeKey);
    if (!pubKeyObj) {
      throw new Error(`Public key unavailable for kid=${activeKey.kid}`);
    }

    const header4B = Buffer.allocUnsafe(HEADER_SIZE);
    header4B[0] = ENVELOPE_VERSION;
    header4B[1] = purposeCode;
    header4B.writeUInt16BE(activeKey.kid, 2);

    const seed32B = crypto.randomBytes(32);
    let dek = null;
    try {
      const wrappedSeed = crypto.publicEncrypt(
        {
          key: pubKeyObj,
          padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
          oaepHash: 'sha256',
        },
        seed32B
      );
      if (wrappedSeed.length !== WRAPPED_SEED_SIZE) {
        throw new Error('Unexpected RSA-2048 wrapped seed length');
      }

      const iv = crypto.randomBytes(IV_SIZE);
      const aad = buildAad(header4B, wrappedSeed);
      dek = deriveDek(seed32B, serverPepper, aad);

      const cipher = crypto.createCipheriv('aes-256-gcm', dek, iv);
      cipher.setAAD(aad);
      const ciphertext = Buffer.concat([cipher.update(plaintext32B), cipher.final()]);
      const authTag = cipher.getAuthTag();

      const envelope = Buffer.concat(
        [header4B, wrappedSeed, iv, authTag, ciphertext],
        ENVELOPE_SIZE
      );
      return { envelope, kid: activeKey.kid };
    } finally {
      seed32B.fill(0);
      if (dek) dek.fill(0);
    }
  }

  function unsealEnvelope(envelopeBuf, expectedPurposeCode, effectiveNowMs) {
    if (!Buffer.isBuffer(envelopeBuf) || envelopeBuf.length !== ENVELOPE_SIZE) {
      return { ok: false, code: 'INVALID_QR_TOKEN' };
    }
    const ver = envelopeBuf[0];
    const purposeCode = envelopeBuf[1];
    if (ver !== ENVELOPE_VERSION || purposeCode !== expectedPurposeCode) {
      return { ok: false, code: 'INVALID_QR_TOKEN' };
    }
    const purposeName = PURPOSE_NAME[expectedPurposeCode];
    const kid = envelopeBuf.readUInt16BE(2);

    sweepExpiredGraceKeys(Date.now());

    const keyEntry = keysByKid.get(kid);
    if (!keyEntry || keyEntry.purpose !== purposeName) {
      return { ok: false, code: 'INVALID_QR_TOKEN' };
    }
    if (keyEntry.status === 'revoked') {
      return {
        ok: false,
        code: expectedPurposeCode === PURPOSE_TABLE_QR ? 'QR_TOKEN_EXPIRED' : 'INVALID_QR_TOKEN',
      };
    }
    if (keyEntry.status === 'grace' && keyEntry.grace_until) {
      const graceExpMs = Date.parse(keyEntry.grace_until);
      if (!Number.isFinite(graceExpMs) || graceExpMs <= effectiveNowMs) {
        return {
          ok: false,
          code: expectedPurposeCode === PURPOSE_TABLE_QR ? 'QR_TOKEN_EXPIRED' : 'INVALID_QR_TOKEN',
        };
      }
    }

    const privKeyObj = getCachedPrivateKey(keyEntry);
    if (!privKeyObj) {
      return {
        ok: false,
        code: expectedPurposeCode === PURPOSE_TABLE_QR ? 'QR_TOKEN_EXPIRED' : 'INVALID_QR_TOKEN',
      };
    }

    const header4B = envelopeBuf.subarray(0, 4);
    const wrappedSeed = envelopeBuf.subarray(4, 260);
    const iv = envelopeBuf.subarray(260, 272);
    const authTag = envelopeBuf.subarray(272, 288);
    const ciphertext = envelopeBuf.subarray(288, 320);

    let seed32B = null;
    let dek = null;
    try {
      seed32B = crypto.privateDecrypt(
        {
          key: privKeyObj,
          padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
          oaepHash: 'sha256',
        },
        wrappedSeed
      );
      if (seed32B.length !== 32) {
        return { ok: false, code: 'INVALID_QR_TOKEN' };
      }

      const aad = buildAad(header4B, wrappedSeed);
      dek = deriveDek(seed32B, serverPepper, aad);

      const decipher = crypto.createDecipheriv('aes-256-gcm', dek, iv);
      decipher.setAAD(aad);
      decipher.setAuthTag(authTag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      if (plaintext.length !== PLAINTEXT_SIZE) {
        return { ok: false, code: 'INVALID_QR_TOKEN' };
      }
      return { ok: true, kid, plaintext };
    } catch (_) {
      // Uniform error code — never expose RSA padding vs AES-GCM tag failure oracle!
      return { ok: false, code: 'INVALID_QR_TOKEN' };
    } finally {
      if (seed32B) seed32B.fill(0);
      if (dek) dek.fill(0);
    }
  }

  function sealTableQr({ tableCode, rotEpoch = 1, ttlSec, nowSec } = {}) {
    const iatSec = parseStrictNowSec(nowSec);
    const defaultTtl = DEFAULT_ROTATION_INTERVAL_SEC + DEFAULT_ROTATION_GRACE_SEC;
    const parsedTtl = parseFiniteNonNegNumber(ttlSec);
    const flooredTtl = parsedTtl !== null ? Math.floor(parsedTtl) : 0;
    const effectiveTtl = flooredTtl >= 1 ? flooredTtl : defaultTtl;
    const expSec = iatSec + effectiveTtl;

    const pt = encodeTablePlaintext({ tableCode, rotEpoch, iatSec, expSec });
    const { envelope, kid } = sealEnvelope(PURPOSE_TABLE_QR, pt);
    return {
      token: envelope.toString('base64url'),
      kid,
      iatSec,
      expSec,
      rawBytes: ENVELOPE_SIZE,
    };
  }

  function unsealTableQr(rawToken, { nowSec, clockSkewSec = DEFAULT_CLOCK_SKEW_SEC } = {}) {
    if (typeof rawToken !== 'string' || rawToken.length === 0 || rawToken.length > 1024) {
      return { ok: false, code: 'INVALID_QR_TOKEN' };
    }
    if (/[\x00-\x1f\x7f]/.test(rawToken)) {
      return { ok: false, code: 'INVALID_QR_TOKEN' };
    }
    const trimmed = rawToken.trim();
    if (trimmed.length === 0 || trimmed.length > 768) {
      return { ok: false, code: 'INVALID_QR_TOKEN' };
    }

    let candidate = trimmed;
    if (
      trimmed.startsWith('http://') ||
      trimmed.startsWith('https://') ||
      trimmed.startsWith('/') ||
      trimmed.includes('?e=') ||
      trimmed.includes('&e=') ||
      trimmed.includes('?q=') ||
      trimmed.includes('&q=')
    ) {
      try {
        const urlStr =
          trimmed.startsWith('http://') || trimmed.startsWith('https://')
            ? trimmed
            : trimmed.startsWith('/')
            ? `http://localhost${trimmed}`
            : trimmed.startsWith('?') || trimmed.includes('?')
            ? `http://localhost/${trimmed}`
            : `http://localhost/?${trimmed}`;
        const parsedUrl = new URL(urlStr);
        const extracted = parsedUrl.searchParams.get('e') || parsedUrl.searchParams.get('q');
        if (!extracted || /[\x00-\x1f\x7f]/.test(extracted)) {
          return { ok: false, code: 'INVALID_QR_TOKEN' };
        }
        candidate = extracted;
      } catch (_) {
        return { ok: false, code: 'INVALID_QR_TOKEN' };
      }
    }

    const envBuf = decodeCanonicalBase64Url320(candidate);
    if (!envBuf) {
      return { ok: false, code: 'INVALID_QR_TOKEN' };
    }

    const effectiveNowSec = parseStrictNowSec(nowSec);
    const parsedSkew = parseFiniteNonNegNumber(clockSkewSec);
    const skewSec = parsedSkew !== null ? Math.floor(parsedSkew) : DEFAULT_CLOCK_SKEW_SEC;

    const res = unsealEnvelope(envBuf, PURPOSE_TABLE_QR, effectiveNowSec * 1000);
    if (!res.ok) return res;

    const parsed = decodeTablePlaintext(res.plaintext);
    if (!parsed) {
      return { ok: false, code: 'INVALID_QR_TOKEN' };
    }
    if (effectiveNowSec < parsed.iatSec - skewSec) {
      return { ok: false, code: 'INVALID_QR_TOKEN' };
    }
    if (effectiveNowSec > parsed.expSec) {
      return { ok: false, code: 'QR_TOKEN_EXPIRED' };
    }

    return {
      ok: true,
      tableCode: parsed.tableCode,
      rotEpoch: parsed.rotEpoch,
      iatSec: parsed.iatSec,
      expSec: parsed.expSec,
      kid: res.kid,
    };
  }

  function sealEmployeeBadge({ staffId, badgeVersion = 1, badgeId, flags = 0, nowSec } = {}) {
    const issuedAt = parseStrictNowSec(nowSec);
    const badgeIdBytes = normalizeBadgeIdBytes(badgeId);
    const pt = encodeEmployeePlaintext({
      staffId,
      badgeVersion,
      issuedAt,
      flags,
      badgeIdBytes,
    });
    const { envelope, kid } = sealEnvelope(PURPOSE_EMPLOYEE_BADGE, pt);
    const b64url = envelope.toString('base64url');
    const b45 = base45Encode(envelope);
    return {
      token: `HVB1.${b64url}`,
      base45Token: `HV1:${b45}`,
      kid,
      badgeId: badgeIdBytes.toString('hex'),
      issuedAt,
      rawBytes: ENVELOPE_SIZE,
    };
  }

  function unsealEmployeeBadge(rawInput) {
    if (typeof rawInput !== 'string' || rawInput.length === 0 || rawInput.length > 768) {
      return { ok: false, code: 'INVALID_QR_TOKEN' };
    }
    if (/[\x00-\x1f\x7f]/.test(rawInput)) {
      return { ok: false, code: 'INVALID_QR_TOKEN' };
    }
    const trimmed = rawInput.trim();
    if (trimmed.length === 0 || trimmed.length > 600) {
      return { ok: false, code: 'INVALID_QR_TOKEN' };
    }

    let envBuf = null;
    if (trimmed.startsWith('HV1:')) {
      const b45Part = trimmed.slice(4);
      if (b45Part.length !== 480) {
        return { ok: false, code: 'INVALID_QR_TOKEN' };
      }
      try {
        const decoded = base45Decode(b45Part);
        if (decoded.length === ENVELOPE_SIZE) envBuf = decoded;
      } catch (_) {
        return { ok: false, code: 'INVALID_QR_TOKEN' };
      }
    } else if (trimmed.startsWith('HVB1.')) {
      envBuf = decodeCanonicalBase64Url320(trimmed.slice(5));
    } else {
      envBuf = decodeCanonicalBase64Url320(trimmed);
    }

    if (!envBuf) {
      return { ok: false, code: 'INVALID_QR_TOKEN' };
    }

    const res = unsealEnvelope(envBuf, PURPOSE_EMPLOYEE_BADGE, Date.now());
    if (!res.ok) {
      return { ok: false, code: 'INVALID_QR_TOKEN' };
    }

    const parsed = decodeEmployeePlaintext(res.plaintext);
    if (!parsed) {
      return { ok: false, code: 'INVALID_QR_TOKEN' };
    }

    return {
      ok: true,
      staffId: parsed.staffId,
      badgeVersion: parsed.badgeVersion,
      badgeId: parsed.badgeId,
      issuedAt: parsed.issuedAt,
      flags: parsed.flags,
      kid: res.kid,
    };
  }

  function rotateTableQrKeys({ graceSec = DEFAULT_ROTATION_GRACE_SEC, force = false } = {}) {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const parsedGrace = parseFiniteNonNegNumber(graceSec);
    const effectiveGraceSec =
      force && parsedGrace === 0
        ? 0
        : parsedGrace !== null
        ? Math.max(0, Math.floor(parsedGrace))
        : DEFAULT_ROTATION_GRACE_SEC;

    // 1. Revoke any existing expired or prior grace table_qr keys so at most 1 ACTIVE + 1 GRACE exist
    for (const entry of keysByKid.values()) {
      if (entry.purpose === 'table_qr' && entry.status === 'grace') {
        entry.status = 'revoked';
        entry.revoked_at = nowIso;
        wipePrivateKey(entry);
      }
    }

    // 2. Demote prior active table_qr key(s) to grace (or revoked when graceSec === 0)
    let previousKid = null;
    const graceUntil =
      effectiveGraceSec > 0 ? new Date(nowMs + effectiveGraceSec * 1000).toISOString() : null;
    for (const entry of keysByKid.values()) {
      if (entry.purpose === 'table_qr' && entry.status === 'active') {
        previousKid = entry.kid;
        if (effectiveGraceSec > 0) {
          entry.status = 'grace';
          entry.grace_until = graceUntil;
        } else {
          entry.status = 'revoked';
          entry.grace_until = null;
          entry.revoked_at = nowIso;
          wipePrivateKey(entry);
        }
      }
    }

    // 3. Mint new active RSA-2048 table_qr keypair
    const nextEntry = createKeyEntry('table_qr', nowIso);
    lastRotatedAt = nowIso;

    persistToDisk();
    syncMetadataToDb();
    scheduleGraceSweepTimer(nowMs);

    return {
      activeKid: nextEntry.kid,
      previousKid,
      graceUntil,
      rotatedAt: nowIso,
      status: getStatus(),
    };
  }

  function revokeGraceKeys() {
    const nowIso = new Date().toISOString();
    const revokedKids = [];
    for (const entry of keysByKid.values()) {
      if (entry.purpose === 'table_qr' && entry.status === 'grace') {
        entry.status = 'revoked';
        entry.revoked_at = nowIso;
        wipePrivateKey(entry);
        revokedKids.push(entry.kid);
      }
    }
    clearGraceTimer();
    if (revokedKids.length > 0) {
      persistToDisk();
      syncMetadataToDb();
    }
    return {
      revokedKids,
      count: revokedKids.length,
      status: getStatus(),
    };
  }

  function resolveIntervalSec(getIntervalSec) {
    let raw = DEFAULT_ROTATION_INTERVAL_SEC;
    if (typeof getIntervalSec === 'function') {
      try {
        const val = parseFiniteNonNegNumber(getIntervalSec());
        if (val !== null) raw = val;
      } catch (_) {}
    } else {
      const val = parseFiniteNonNegNumber(getIntervalSec);
      if (val !== null) raw = val;
    }
    return Math.max(MIN_ROTATION_INTERVAL_SEC, Math.min(MAX_ROTATION_INTERVAL_SEC, Math.floor(raw)));
  }

  function resolveGraceSec(getGraceSec) {
    let raw = DEFAULT_ROTATION_GRACE_SEC;
    if (typeof getGraceSec === 'function') {
      try {
        const val = parseFiniteNonNegNumber(getGraceSec());
        if (val !== null) raw = val;
      } catch (_) {}
    } else {
      const val = parseFiniteNonNegNumber(getGraceSec);
      if (val !== null) raw = val;
    }
    return Math.max(0, Math.min(3600, Math.floor(raw)));
  }

  function stopAutoRotation() {
    autoRotateActive = false;
    if (rotationTimer) {
      clearTimeout(rotationTimer);
      rotationTimer = null;
    }
    clearGraceTimer();
    nextRotationAt = null;
  }

  function startAutoRotation({ getIntervalSec, getGraceSec, onRotated } = {}) {
    stopAutoRotation();
    autoRotateActive = true;

    function scheduleNext() {
      if (!autoRotateActive) return;
      const intervalSec = resolveIntervalSec(getIntervalSec);
      const delayMs = intervalSec * 1000;
      nextRotationAt = new Date(Date.now() + delayMs).toISOString();
      rotationTimer = setTimeout(() => {
        rotationTimer = null;
        if (!autoRotateActive) return;
        try {
          const graceSec = resolveGraceSec(getGraceSec);
          const result = rotateTableQrKeys({ graceSec });
          if (typeof onRotated === 'function') {
            try {
              onRotated(result);
            } catch (_) {}
          }
        } catch (err) {
          console.error('[Hương Việt][QR-Crypto] Auto-rotation error:', err && err.message ? err.message : err);
        }
        scheduleNext();
      }, delayMs);
      if (rotationTimer.unref) rotationTimer.unref();
    }

    scheduleNext();
    scheduleGraceSweepTimer(Date.now());
  }

  function getStatus() {
    sweepExpiredGraceKeys(Date.now());
    let tableActiveKid = null;
    const tableGraceKids = [];
    let tableRevokedCount = 0;
    let employeeActiveKid = null;

    for (const entry of keysByKid.values()) {
      if (entry.purpose === 'table_qr') {
        if (entry.status === 'active') {
          if (tableActiveKid === null || entry.kid > tableActiveKid) tableActiveKid = entry.kid;
        } else if (entry.status === 'grace') {
          tableGraceKids.push(entry.kid);
        } else if (entry.status === 'revoked') {
          tableRevokedCount++;
        }
      } else if (entry.purpose === 'employee_badge') {
        if (entry.status === 'active') {
          if (employeeActiveKid === null || entry.kid > employeeActiveKid) employeeActiveKid = entry.kid;
        }
      }
    }
    tableGraceKids.sort((a, b) => b - a);
    return {
      tableActiveKid,
      tableGraceKids,
      tableRevokedCount,
      employeeActiveKid,
      lastRotatedAt,
      nextRotationAt,
    };
  }

  function getPublicKeyPem(kid) {
    const entry = keysByKid.get(Number(kid));
    return entry && entry.publicKeyPem ? entry.publicKeyPem : null;
  }

  return {
    sealTableQr,
    unsealTableQr,
    sealEmployeeBadge,
    unsealEmployeeBadge,
    rotateTableQrKeys,
    revokeGraceKeys,
    sweepExpiredGraceKeys,
    startAutoRotation,
    stopAutoRotation,
    getStatus,
    getPublicKeyPem,
  };
}

module.exports = {
  ENVELOPE_VERSION,
  PURPOSE_TABLE_QR,
  PURPOSE_EMPLOYEE_BADGE,
  ENVELOPE_SIZE,
  GUEST_SESSION_TTL_SEC,
  DEFAULT_ROTATION_INTERVAL_SEC,
  DEFAULT_ROTATION_GRACE_SEC,
  DEFAULT_CLOCK_SKEW_SEC,
  BASE45_ALPHABET,
  base45Encode,
  base45Decode,
  createQrCryptoManager,
};
