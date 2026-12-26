'use strict';

/* ==========================================================================
   Hương Việt — Cash Drawer & ESC/POS DK-Port Helper (src/server/drawer.js)
   Zero external dependencies · Node.js built-in node:net only
   VND denomination counting · Standard ESC p m t1 t2 pulse · SSRF-safe TCP
   ========================================================================== */

const net = require('node:net');
const { DEFAULT_INTERNAL_CIDRS, normalizeIp, isIpInCidrs } = require('./network');

const VND_DENOMINATIONS = Object.freeze([
  500000,
  200000,
  100000,
  50000,
  20000,
  10000,
  5000,
  2000,
  1000,
]);

/**
 * Sanitizes a denomination count map to only valid VND notes with non-negative integer counts.
 */
function normalizeDenominations(counts) {
  const clean = {};
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) {
    return clean;
  }
  for (let i = 0; i < VND_DENOMINATIONS.length; i++) {
    const denom = VND_DENOMINATIONS[i];
    if (!Object.prototype.hasOwnProperty.call(counts, String(denom))) continue;
    const raw = counts[denom];
    if (typeof raw === 'number') {
      if (Number.isSafeInteger(raw) && raw >= 0) {
        clean[denom] = raw;
      }
    } else if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
      const n = Number(raw.trim());
      if (Number.isSafeInteger(n) && n >= 0) {
        clean[denom] = n;
      }
    }
  }
  return clean;
}

/**
 * Sums a VND cash denomination count map into an exact integer VNĐ total.
 * Only accepts non-negative safe integers for standard VND denominations.
 */
function sumDenominations(counts) {
  const clean = normalizeDenominations(counts);
  let total = 0;
  for (let i = 0; i < VND_DENOMINATIONS.length; i++) {
    const denom = VND_DENOMINATIONS[i];
    const qty = clean[denom] || 0;
    total += denom * qty;
  }
  return total;
}

/**
 * Builds an ESC/POS RJ11/RJ12 cash-drawer kick pulse command (`ESC p m t1 t2`).
 * - pin=0 -> m=0 (DK pin 2); pin=1 -> m=1 (DK pin 5)
 * - t1: ON pulse duration in units of 2ms (default 25 = 50ms -> 0x19)
 * - t2: OFF cooldown duration in units of 2ms (default 250 = 500ms -> 0xFA)
 */
function buildEscPosKickPulse({ pin = 0, t1 = 25, t2 = 250 } = {}) {
  const m = Number(pin) === 1 ? 1 : 0;
  const safeT1 = Math.min(255, Math.max(1, Math.round(Number(t1) || 25)));
  const safeT2 = Math.min(255, Math.max(1, Math.round(Number(t2) || 250)));
  const bytes = [0x1b, 0x70, m, safeT1, safeT2];
  const buffer = Buffer.from(bytes);
  const hex = bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
  const base64 = buffer.toString('base64');
  return { bytes, buffer, hex, base64 };
}

/**
 * Sends a raw TCP ESC/POS drawer kick pulse to a LAN/loopback thermal printer.
 * Enforces strict SSRF protection: ONLY literal private or loopback IPs are allowed.
 */
function sendTcpKickPulse({
  host,
  port = 9100,
  pin = 0,
  t1 = 25,
  t2 = 250,
  timeoutMs = 1500,
} = {}) {
  const pulse = buildEscPosKickPulse({ pin, t1, t2 });
  const rawHost = typeof host === 'string' ? host.trim() : '';
  if (!rawHost) {
    return Promise.resolve({
      ok: false,
      dispatched: false,
      hex: pulse.hex,
      error: 'Thiếu địa chỉ IP máy in két tiền',
    });
  }

  const normalizedHost = normalizeIp(rawHost);
  if (!normalizedHost || !isIpInCidrs(normalizedHost, DEFAULT_INTERNAL_CIDRS)) {
    return Promise.resolve({
      ok: false,
      dispatched: false,
      hex: pulse.hex,
      error: 'Địa chỉ máy in không hợp lệ hoặc nằm ngoài dải mạng nội bộ/loopback cho phép',
    });
  }

  const safePort = Number(port);
  if (!Number.isInteger(safePort) || safePort < 1 || safePort > 65535) {
    return Promise.resolve({
      ok: false,
      dispatched: false,
      hex: pulse.hex,
      error: 'Cổng TCP máy in phải nằm trong khoảng 1–65535',
    });
  }

  const safeTimeout = Math.min(5000, Math.max(200, Math.round(Number(timeoutMs) || 1500)));

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const socket = net.createConnection({ host: normalizedHost, port: safePort });
    socket.setTimeout(safeTimeout);

    socket.on('connect', () => {
      socket.write(pulse.buffer, (err) => {
        socket.end();
        if (err) {
          finish({
            ok: false,
            dispatched: false,
            hex: pulse.hex,
            error: 'Không thể gửi lệnh mở két đến máy in',
          });
        } else {
          finish({
            ok: true,
            dispatched: true,
            hex: pulse.hex,
            error: null,
          });
        }
      });
    });

    socket.on('timeout', () => {
      socket.destroy();
      finish({
        ok: false,
        dispatched: false,
        hex: pulse.hex,
        error: `Kết nối máy in (${normalizedHost}:${safePort}) quá thời gian chờ (${safeTimeout}ms)`,
      });
    });

    socket.on('error', () => {
      socket.destroy();
      finish({
        ok: false,
        dispatched: false,
        hex: pulse.hex,
        error: `Không thể kết nối máy in két tiền (${normalizedHost}:${safePort})`,
      });
    });
  });
}

module.exports = {
  VND_DENOMINATIONS,
  normalizeDenominations,
  sumDenominations,
  buildEscPosKickPulse,
  sendTcpKickPulse,
};
