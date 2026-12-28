'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');

let puppeteer = null;
for (const modName of ['puppeteer-core', 'puppeteer', '/home/antigravity/shots/node_modules/puppeteer-core']) {
  try {
    puppeteer = require(modName);
    break;
  } catch {}
}
const jsQR = require('./vendor/jsqr.js');

const CHROME_PATH =
  process.env.CHROME_PATH ||
  [
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find((p) => fs.existsSync(p)) ||
  '/usr/bin/google-chrome';

const ALL_FEATURES = [
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6',
  'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
];

const FORBIDDEN_QR_HOSTS = [
  'chart.googleapis.com',
  'api.qrserver.com',
  'quickchart.io',
  'goqr.me',
  'qrcode.tec-it.com',
];

const EXPECTED_XLSX_SHEETS = [
  'Tổng hợp Doanh thu',
  'Chi tiết Hóa đơn',
  'Doanh số theo Món',
  'Theo Ngày Tháng Năm',
];

const CANONICAL_12_VIEWPORTS = [
  [320, 568, true],
  [360, 740, true],
  [390, 844, true],
  [768, 1024, true],
  [1024, 768, false],
  [1280, 800, false],
  [1366, 768, false],
  [1440, 900, false],
  [1920, 1080, false],
  [2560, 1440, false],
  [667, 375, true],
  [844, 390, true],
];

const SEEDED_DISHES = [
  { id: 'pho-bo', name: 'Phở bò tái', tab: 'Phở & Bún', cat: 'Phở', portion: '1 tô', price: 65000, image_key: 'pho_bo', is_cutout: true },
  { id: 'pho-chin', name: 'Phở bò chín', tab: 'Phở & Bún', cat: 'Phở', portion: '1 tô', price: 65000, image_key: 'menu/pho-chin', is_cutout: false },
  { id: 'pho-ga', name: 'Phở gà ta', tab: 'Phở & Bún', cat: 'Phở', portion: '1 tô', price: 60000, image_key: 'menu/pho-ga', is_cutout: false },
  { id: 'pho-cuon', name: 'Phở cuốn', tab: 'Phở & Bún', cat: 'Phở', portion: '5 cuốn', price: 70000, image_key: 'menu/pho-cuon', is_cutout: false },
  { id: 'pho-xao', name: 'Phở xào bò', tab: 'Phở & Bún', cat: 'Phở', portion: '1 đĩa', price: 75000, image_key: 'menu/pho-xao', is_cutout: false },
  { id: 'bun-cha', name: 'Bún chả Hà Nội', tab: 'Phở & Bún', cat: 'Bún', portion: '1 phần', price: 55000, image_key: 'bun_cha', is_cutout: true },
  { id: 'bun-bo-hue', name: 'Bún bò Huế', tab: 'Phở & Bún', cat: 'Bún', portion: '1 tô', price: 65000, image_key: 'menu/bun-bo-hue', is_cutout: false },
  { id: 'bun-rieu', name: 'Bún riêu cua', tab: 'Phở & Bún', cat: 'Bún', portion: '1 tô', price: 55000, image_key: 'menu/bun-rieu', is_cutout: false },
  { id: 'bun-thit-nuong', name: 'Bún thịt nướng', tab: 'Phở & Bún', cat: 'Bún', portion: '1 tô', price: 55000, image_key: 'menu/bun-thit-nuong', is_cutout: false },
  { id: 'bun-dau', name: 'Bún đậu mắm tôm', tab: 'Phở & Bún', cat: 'Bún', portion: '1 mẹt', price: 60000, image_key: 'menu/bun-dau', is_cutout: false },
  { id: 'com-tam', name: 'Cơm tấm sườn bì trứng', tab: 'Cơm & Bánh', cat: 'Cơm', portion: '1 đĩa', price: 60000, image_key: 'com_tam', is_cutout: true },
  { id: 'com-ga', name: 'Cơm gà Hội An', tab: 'Cơm & Bánh', cat: 'Cơm', portion: '1 đĩa', price: 65000, image_key: 'menu/com-ga', is_cutout: false },
  { id: 'com-chien', name: 'Cơm chiên Dương Châu', tab: 'Cơm & Bánh', cat: 'Cơm', portion: '1 đĩa', price: 60000, image_key: 'menu/com-chien', is_cutout: false },
  { id: 'com-nieu', name: 'Cơm niêu cá kho tộ', tab: 'Cơm & Bánh', cat: 'Cơm', portion: '2 người', price: 120000, image_key: 'menu/com-nieu', is_cutout: false },
  { id: 'banh-mi', name: 'Bánh mì thịt nướng', tab: 'Cơm & Bánh', cat: 'Bánh', portion: '1 ổ', price: 30000, image_key: 'banh_mi', is_cutout: true },
  { id: 'banh-mi-chao', name: 'Bánh mì chảo', tab: 'Cơm & Bánh', cat: 'Bánh', portion: '1 chảo', price: 55000, image_key: 'menu/banh-mi-chao', is_cutout: false },
  { id: 'banh-xeo', name: 'Bánh xèo miền Tây', tab: 'Cơm & Bánh', cat: 'Bánh', portion: '2 cái', price: 70000, image_key: 'menu/banh-xeo', is_cutout: false },
  { id: 'banh-cuon', name: 'Bánh cuốn Thanh Trì', tab: 'Cơm & Bánh', cat: 'Bánh', portion: '1 đĩa', price: 45000, image_key: 'menu/banh-cuon', is_cutout: false },
  { id: 'goi-cuon', name: 'Gỏi cuốn tôm thịt', tab: 'Khai vị & Món nhậu', cat: 'Cuốn & Gỏi', portion: '4 cuốn', price: 45000, image_key: 'goi_cuon', is_cutout: true },
  { id: 'cha-gio', name: 'Chả giò', tab: 'Khai vị & Món nhậu', cat: 'Cuốn & Gỏi', portion: '6 cuốn', price: 50000, image_key: 'menu/cha-gio', is_cutout: false },
  { id: 'goi-ngo-sen', name: 'Gỏi ngó sen tôm thịt', tab: 'Khai vị & Món nhậu', cat: 'Cuốn & Gỏi', portion: '1 đĩa', price: 75000, image_key: 'menu/goi-ngo-sen', is_cutout: false },
  { id: 'nem-lui', name: 'Nem lụi Huế', tab: 'Khai vị & Món nhậu', cat: 'Cuốn & Gỏi', portion: '6 xiên', price: 65000, image_key: 'menu/nem-lui', is_cutout: false },
  { id: 'cha-ca', name: 'Chả cá Lã Vọng', tab: 'Khai vị & Món nhậu', cat: 'Món nhậu', portion: '1 chảo', price: 145000, image_key: 'menu/cha-ca', is_cutout: false },
  { id: 'oc-len', name: 'Ốc len xào dừa', tab: 'Khai vị & Món nhậu', cat: 'Món nhậu', portion: '1 đĩa', price: 85000, image_key: 'menu/oc-len', is_cutout: false },
  { id: 'muc-nuong', name: 'Mực nướng sa tế', tab: 'Khai vị & Món nhậu', cat: 'Món nhậu', portion: '1 con', price: 120000, image_key: 'menu/muc-nuong', is_cutout: false },
  { id: 'bo-la-lot', name: 'Bò lá lốt', tab: 'Khai vị & Món nhậu', cat: 'Món nhậu', portion: '8 cuốn', price: 70000, image_key: 'menu/bo-la-lot', is_cutout: false },
  { id: 'cf-sua-da', name: 'Cà phê sữa đá', tab: 'Đồ uống & Tráng miệng', cat: 'Đồ uống', portion: '1 ly', price: 30000, image_key: 'menu/cf-sua-da', is_cutout: false },
  { id: 'cf-trung', name: 'Cà phê trứng', tab: 'Đồ uống & Tráng miệng', cat: 'Đồ uống', portion: '1 ly', price: 45000, image_key: 'menu/cf-trung', is_cutout: false },
  { id: 'tra-chanh', name: 'Trà chanh', tab: 'Đồ uống & Tráng miệng', cat: 'Đồ uống', portion: '1 ly', price: 20000, image_key: 'menu/tra-chanh', is_cutout: false },
  { id: 'nuoc-mia', name: 'Nước mía tắc', tab: 'Đồ uống & Tráng miệng', cat: 'Đồ uống', portion: '1 ly', price: 25000, image_key: 'menu/nuoc-mia', is_cutout: false },
  { id: 'che-ba-mau', name: 'Chè ba màu', tab: 'Đồ uống & Tráng miệng', cat: 'Tráng miệng', portion: '1 ly', price: 30000, image_key: 'menu/che-ba-mau', is_cutout: false },
  { id: 'banh-flan', name: 'Bánh flan caramel', tab: 'Đồ uống & Tráng miệng', cat: 'Tráng miệng', portion: '1 hũ', price: 25000, image_key: 'menu/banh-flan', is_cutout: false },
  { id: 'che-khuc-bach', name: 'Chè khúc bạch', tab: 'Đồ uống & Tráng miệng', cat: 'Tráng miệng', portion: '1 chén', price: 40000, image_key: 'menu/che-khuc-bach', is_cutout: false },
  { id: 'sua-chua-nep', name: 'Sữa chua nếp cẩm', tab: 'Đồ uống & Tráng miệng', cat: 'Tráng miệng', portion: '1 hũ', price: 30000, image_key: 'menu/sua-chua-nep', is_cutout: false },
  { id: 'bia-hoi-ha-noi', name: 'Bia hơi Hà Nội', tab: 'Bia & Rượu', cat: 'Bia lạnh', portion: '1 cốc 330ml', price: 20000, image_key: 'menu/bia-hoi-ha-noi', is_cutout: false },
  { id: 'bia-saigon-xanh', name: 'Bia Sài Gòn Special', tab: 'Bia & Rượu', cat: 'Bia lạnh', portion: '1 chai 330ml', price: 30000, image_key: 'menu/bia-saigon-xanh', is_cutout: false },
  { id: 'bia-tiger-bac', name: 'Bia Tiger Crystal (Bạc)', tab: 'Bia & Rượu', cat: 'Bia lạnh', portion: '1 lon 330ml', price: 35000, image_key: 'menu/bia-tiger-bac', is_cutout: false },
  { id: 'bia-333', name: 'Bia 333', tab: 'Bia & Rượu', cat: 'Bia lạnh', portion: '1 lon 330ml', price: 28000, image_key: 'menu/bia-333', is_cutout: false },
  { id: 'bia-thap-tuoi', name: 'Tháp bia tươi 3 lít', tab: 'Bia & Rượu', cat: 'Bia lạnh', portion: '1 tháp 3L', price: 280000, image_key: 'menu/bia-thap-tuoi', is_cutout: false },
  { id: 'ruou-nep-cai', name: 'Rượu nếp cái hoa vàng', tab: 'Bia & Rượu', cat: 'Rượu truyền thống', portion: '1 nậm 500ml', price: 110000, image_key: 'menu/ruou-nep-cai', is_cutout: false },
  { id: 'ruou-tao-meo', name: 'Rượu táo mèo Tây Bắc', tab: 'Bia & Rượu', cat: 'Rượu truyền thống', portion: '1 bình 500ml', price: 120000, image_key: 'menu/ruou-tao-meo', is_cutout: false },
  { id: 'ruou-mo-yen-tu', name: 'Rượu mơ vàng Yên Tử', tab: 'Bia & Rượu', cat: 'Rượu truyền thống', portion: '1 bình 500ml', price: 125000, image_key: 'menu/ruou-mo-yen-tu', is_cutout: false },
  { id: 'ruou-chuoi-hot', name: 'Rượu chuối hột rừng', tab: 'Bia & Rượu', cat: 'Rượu truyền thống', portion: '1 bình 500ml', price: 115000, image_key: 'menu/ruou-chuoi-hot', is_cutout: false },
  { id: 'ruou-ba-kich', name: 'Rượu ba kích tím', tab: 'Bia & Rượu', cat: 'Rượu truyền thống', portion: '1 bình 500ml', price: 135000, image_key: 'menu/ruou-ba-kich', is_cutout: false },
];

const SEEDED_CUTOUT_IDS = SEEDED_DISHES.filter((d) => d.is_cutout).map((d) => d.id);

const ALL_38_WEBPS = [
  ...SEEDED_DISHES.map((d) => `/images/${d.image_key}.webp`),
  '/images/lantern_night.webp',
  '/images/garden_seating.webp',
  '/images/indoor_seating.webp',
  '/images/leaf_shadow.webp',
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fold(input) {
  return String(input ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function foldAlnum(input) {
  return fold(input).replace(/[^a-z0-9]+/g, ' ').trim();
}

function parseVndInt(text) {
  const digits = String(text ?? '').replace(/[^\d-]/g, '');
  return digits ? parseInt(digits, 10) : 0;
}

function asBool(v) {
  return v === true || Number(v) === 1;
}

/**
 * Zero-dependency HTTP client preserving verbatim pathStr (no URL '..' stripping)
 * and using agent: false to prevent keepAlive socket races across server restarts.
 */
async function apiRequest(baseUrl, method, pathStr, body = undefined, headers = {}, opts = {}) {
  const u = new URL(baseUrl);
  const timeoutMs = opts.timeoutMs || 10000;
  const reqHeaders = { ...headers };
  let payloadBuf = null;

  if (body !== undefined && body !== null) {
    if (Buffer.isBuffer(body)) {
      payloadBuf = body;
    } else if (typeof body === 'string') {
      payloadBuf = Buffer.from(body, 'utf8');
    } else {
      payloadBuf = Buffer.from(JSON.stringify(body), 'utf8');
      if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-type')) {
        reqHeaders['Content-Type'] = 'application/json; charset=utf-8';
      }
    }
    reqHeaders['Content-Length'] = Buffer.byteLength(payloadBuf);
  }

  const started = performance.now();
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: u.hostname,
        port: Number(u.port || 80),
        method: String(method || 'GET').toUpperCase(),
        path: pathStr,
        headers: reqHeaders,
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const rawBuffer = Buffer.concat(chunks);
          const ct = String(res.headers['content-type'] || '').toLowerCase();
          const isBinary =
            ct.includes('spreadsheetml') ||
            ct.includes('octet-stream') ||
            ct.includes('image/webp') ||
            ct.includes('image/png');
          const text = isBinary ? '' : rawBuffer.toString('utf8');
          let json = null;
          if (
            !isBinary &&
            rawBuffer.length > 0 &&
            (ct.includes('application/json') || /^[\s]*[{[]/.test(text))
          ) {
            try {
              json = JSON.parse(text);
            } catch {
              json = null;
            }
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            json,
            rawBuffer,
            text,
            durationMs: Math.round(performance.now() - started),
          });
        });
      }
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`HTTP ${method} ${pathStr} timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    if (payloadBuf) req.write(payloadBuf);
    req.end();
  });
}

function assert2xxOk(res, contextMsg = '') {
  const prefix = contextMsg ? `${contextMsg}: ` : '';
  assert.ok(
    res && (res.status === 200 || res.status === 201),
    `${prefix}Expected HTTP 200 or 201, got ${res ? res.status : 'no response'} (body: ${res ? res.text.slice(0, 300) : ''})`
  );
  assert.ok(
    res.json && res.json.ok === true,
    `${prefix}Expected json.ok === true, got ${JSON.stringify(res.json)}`
  );
  return res.json;
}

function assertJsonOk(res, expectedStatus = 200, contextMsg = '') {
  const prefix = contextMsg ? `${contextMsg}: ` : '';
  const allowed = Array.isArray(expectedStatus) ? expectedStatus : [expectedStatus];
  assert.ok(
    res && allowed.includes(res.status),
    `${prefix}Expected HTTP ${allowed.join('/')}, got ${res ? res.status : 'no response'} (body: ${res ? res.text.slice(0, 300) : ''})`
  );
  assert.ok(
    res.json && res.json.ok === true,
    `${prefix}Expected json.ok === true, got ${JSON.stringify(res.json)}`
  );
  return res.json;
}

function assertError(res, expectedStatus, optionalCode = null, contextMsg = '') {
  const prefix = contextMsg ? `${contextMsg}: ` : '';
  const allowed = Array.isArray(expectedStatus) ? expectedStatus : [expectedStatus];
  assert.ok(
    res && allowed.includes(res.status),
    `${prefix}Expected HTTP error ${allowed.join('/')}, got ${res ? res.status : 'no response'} (body: ${res ? res.text.slice(0, 300) : ''})`
  );
  assert.ok(
    res.json && res.json.ok === false,
    `${prefix}Expected json.ok === false on error response, got ${JSON.stringify(res.json)}`
  );
  assert.ok(
    typeof res.json.error === 'string' && res.json.error.trim().length > 0,
    `${prefix}Expected non-empty json.error message, got ${JSON.stringify(res.json)}`
  );
  if (optionalCode !== null && optionalCode !== undefined) {
    assert.strictEqual(
      res.json.code,
      optionalCode,
      `${prefix}Expected json.code === '${optionalCode}', got '${res.json.code}'`
    );
  }
  return res.json;
}

function unwrapOrder(orderOrEnv) {
  if (!orderOrEnv || typeof orderOrEnv !== 'object') return null;
  if (orderOrEnv.order && typeof orderOrEnv.order === 'object') return orderOrEnv.order;
  return orderOrEnv;
}

function extractOrderItems(orderOrEnv) {
  const order = unwrapOrder(orderOrEnv);
  if (!order) return [];
  if (Array.isArray(order.items) && order.items.length > 0) return order.items;
  if (Array.isArray(order.rounds)) {
    const flat = order.rounds.flatMap((r) => (Array.isArray(r.items) ? r.items : []));
    if (flat.length > 0) return flat;
  }
  if (Array.isArray(order.items)) return order.items;
  return [];
}

function extractOrderTotals(orderOrEnv) {
  const order = unwrapOrder(orderOrEnv) || {};
  const t = order.totals && typeof order.totals === 'object' ? order.totals : {};
  const subtotal = Number(t.subtotal ?? order.subtotal ?? 0);
  const discount_type = String(
    t.discount_type ?? t.discountType ?? order.discount_type ?? order.discountType ?? 'amount'
  );
  const discount_value = Number(
    t.discount_value ?? t.discountValue ?? order.discount_value ?? order.discountValue ?? 0
  );
  const discount_amount = Number(
    t.discount_amount ?? t.discountAmount ?? order.discount_amount ?? order.discountAmount ?? 0
  );
  const after_discount = Number(
    t.after_discount ??
      t.afterDiscount ??
      order.after_discount ??
      order.afterDiscount ??
      Math.max(0, subtotal - discount_amount)
  );
  const service_rate = Number(
    t.service_rate ?? t.serviceRate ?? order.service_rate ?? order.serviceRate ?? 0
  );
  const service_amount = Number(
    t.service_amount ?? t.serviceAmount ?? order.service_amount ?? order.serviceAmount ?? 0
  );
  const vat_rate = Number(t.vat_rate ?? t.vatRate ?? order.vat_rate ?? order.vatRate ?? 0);
  const vat_amount = Number(
    t.vat_amount ?? t.vatAmount ?? order.vat_amount ?? order.vatAmount ?? 0
  );
  const grand_total = Number(
    t.grand_total ?? t.grandTotal ?? order.grand_total ?? order.grandTotal ?? 0
  );
  return {
    subtotal,
    discount_type,
    discount_value,
    discount_amount,
    after_discount,
    service_rate,
    service_amount,
    vat_rate,
    vat_amount,
    grand_total,
  };
}

function calcExpectedTotals(
  subtotal,
  { discountType = 'amount', discountValue = 0, vatRate = 0, serviceRate = 0 } = {}
) {
  const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const sub = Math.round(Number(subtotal) || 0);
  const dVal = Number(discountValue) || 0;
  const vRate = Number(vatRate) || 0;
  const sRate = Number(serviceRate) || 0;
  const discountAmount =
    discountType === 'percent'
      ? Math.round((sub * clampNum(dVal, 0, 100)) / 100)
      : Math.min(sub, Math.max(0, Math.round(dVal)));
  const afterDiscount = Math.max(0, sub - discountAmount);
  const serviceAmount = Math.round(afterDiscount * (sRate / 100));
  const vatAmount = Math.round((afterDiscount + serviceAmount) * (vRate / 100));
  const grandTotal = afterDiscount + serviceAmount + vatAmount;
  return {
    subtotal: sub,
    discountAmount,
    discount_amount: discountAmount,
    afterDiscount,
    after_discount: afterDiscount,
    serviceAmount,
    service_amount: serviceAmount,
    vatAmount,
    vat_amount: vatAmount,
    grandTotal,
    grand_total: grandTotal,
  };
}

/**
 * Encode an RFC 6455 masked client-to-server WebSocket frame.
 * Supports 7-bit (<126), 16-bit (126 + UInt16BE), and 64-bit (127 + BigUInt64BE) payload lengths.
 */
function encodeWsClientFrame(opcode, payload = Buffer.alloc(0), opts = {}) {
  const payloadBuf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = payloadBuf.length;
  const maskKey = opts.maskKey || crypto.randomBytes(4);
  const finBit = opts.fin === false ? 0x00 : 0x80;
  const firstByte = finBit | (opcode & 0x0f);

  let header;
  if (opts.forceBitMode === 64 || len >= 65536) {
    header = Buffer.alloc(10);
    header[0] = firstByte;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  } else if (opts.forceBitMode === 16 || len >= 126) {
    header = Buffer.alloc(4);
    header[0] = firstByte;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(2);
    header[0] = firstByte;
    header[1] = 0x80 | len;
  }

  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payloadBuf[i] ^ maskKey[i & 3];
  }
  return Buffer.concat([header, maskKey, masked]);
}

/**
 * Zero-dependency RFC 6455 WebSocket test client handling coalesced 101 + frame bytes,
 * 7/16/64-bit frame lengths, fragmented continuation frames, Ping/Pong, Close,
 * and non-racy _consumed event buffer + waitForEvent.
 */
function createWsClient(wsUrl, opts = {}) {
  const u = new URL(wsUrl);
  const host = u.hostname || '127.0.0.1';
  const port = Number(u.port || 80);
  const resourcePath = (u.pathname || '/ws') + (u.search || '');
  const connectTimeoutMs = opts.timeoutMs || 6000;

  const events = [];
  const frameMeta = [];
  const waiters = [];
  const pongWaiters = [];

  let socket = null;
  let upgraded = false;
  let closed = false;
  let closeSent = false;
  let seq = 0;
  let serverPings = 0;
  let rxBuf = Buffer.alloc(0);
  let fragOpcode = null;
  let fragChunks = [];

  function notifyWaiters() {
    // Forward FIFO iteration (0 -> waiters.length - 1) across 4 specificity passes:
    // Pass 0: specific event type (w.type && w.type !== '*') WITH predicate
    // Pass 1: specific event type (w.type && w.type !== '*') WITHOUT predicate
    // Pass 2: wildcard event type (!w.type || w.type === '*') WITH predicate
    // Pass 3: wildcard event type (!w.type || w.type === '*') WITHOUT predicate
    for (let pass = 0; pass < 4; pass++) {
      let i = 0;
      while (i < waiters.length) {
        const w = waiters[i];
        const isSpecificType = Boolean(w.type && w.type !== '*');
        const hasPred = typeof w.predicate === 'function';
        const waiterPass = isSpecificType ? (hasPred ? 0 : 1) : hasPred ? 2 : 3;
        if (waiterPass !== pass) {
          i += 1;
          continue;
        }
        const hit = findMatchingEvent(w.type, w.predicate, w.since);
        if (hit) {
          hit._consumed = true;
          clearTimeout(w.timer);
          waiters.splice(i, 1);
          w.resolve(hit);
        } else {
          i += 1;
        }
      }
    }
  }

  function findMatchingEvent(type, predicate, since = 0) {
    for (let i = Math.max(0, since); i < events.length; i++) {
      const ev = events[i];
      if (ev._consumed) continue;
      if (type && type !== '*' && ev.type !== type) continue;
      if (predicate && !predicate(ev)) continue;
      return ev;
    }
    return null;
  }

  function parseFrames() {
    while (rxBuf.length >= 2) {
      const b0 = rxBuf[0];
      const b1 = rxBuf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const isMasked = (b1 & 0x80) !== 0;
      const lenIndicator = b1 & 0x7f;

      let offset = 2;
      let payloadLen = lenIndicator;
      let lengthMode = 7;

      if (lenIndicator === 126) {
        if (rxBuf.length < 4) return;
        payloadLen = rxBuf.readUInt16BE(2);
        offset = 4;
        lengthMode = 16;
      } else if (lenIndicator === 127) {
        if (rxBuf.length < 10) return;
        const bigLen = rxBuf.readBigUInt64BE(2);
        payloadLen = Number(bigLen);
        offset = 10;
        lengthMode = 64;
      }

      let maskKey = null;
      if (isMasked) {
        if (rxBuf.length < offset + 4) return;
        maskKey = rxBuf.subarray(offset, offset + 4);
        offset += 4;
      }

      if (rxBuf.length < offset + payloadLen) return;

      let payload = Buffer.from(rxBuf.subarray(offset, offset + payloadLen));
      if (isMasked && maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i & 3];
        }
      }
      rxBuf = rxBuf.subarray(offset + payloadLen);

      frameMeta.push({ opcode, length: payloadLen, lengthMode, fin });

      if (opcode === 0x9) {
        // Ping -> auto Pong
        serverPings += 1;
        if (socket && !socket.destroyed && !closeSent) {
          socket.write(encodeWsClientFrame(0xa, payload));
        }
        continue;
      }

      if (opcode === 0xa) {
        // Pong
        const pongText = payload.toString('utf8');
        if (pongWaiters.length > 0) {
          const idx = pongWaiters.findIndex(
            (pw) => pw.expected === null || pw.expected === pongText
          );
          const hitIdx = idx >= 0 ? idx : 0;
          const pw = pongWaiters.splice(hitIdx, 1)[0];
          clearTimeout(pw.timer);
          pw.resolve({ payload, text: pongText });
        }
        continue;
      }

      if (opcode === 0x8) {
        // Close
        if (socket && !socket.destroyed && !closeSent) {
          closeSent = true;
          const echoCode = payload.length >= 2 ? payload.subarray(0, 2) : Buffer.from([0x03, 0xe8]);
          try {
            socket.write(encodeWsClientFrame(0x8, echoCode));
          } catch {}
        }
        closed = true;
        try {
          socket.end();
        } catch {}
        continue;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          handleCompleteDataFrame(opcode, payload, lengthMode);
        } else {
          fragOpcode = opcode;
          fragChunks = [payload];
        }
      } else if (opcode === 0x0 && fragOpcode !== null) {
        fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(fragChunks);
          const origOp = fragOpcode;
          fragOpcode = null;
          fragChunks = [];
          handleCompleteDataFrame(origOp, full, lengthMode);
        }
      }
    }
  }

  function handleCompleteDataFrame(opcode, payloadBuf, lengthMode) {
    if (opcode !== 0x1) return;
    const rawText = payloadBuf.toString('utf8');
    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = { type: 'raw:text', payload: rawText, ts: Date.now() };
    }
    const ev = {
      ...(parsed && typeof parsed === 'object' ? parsed : { type: 'raw:value', payload: parsed }),
      _raw: rawText,
      _byteLength: payloadBuf.length,
      _lengthMode: lengthMode,
      _seq: ++seq,
      _consumed: false,
    };
    events.push(ev);
    notifyWaiters();
  }

  const client = {
    events,
    frameMeta,
    get isClosed() {
      return closed;
    },
    get serverPings() {
      return serverPings;
    },
    mark() {
      return events.length;
    },
    clearEvents() {
      for (const e of events) e._consumed = true;
    },
    send(data, frameOpts = {}) {
      if (!socket || socket.destroyed || closed) {
        throw new Error('Cannot send on closed WebSocket client');
      }
      const str = typeof data === 'string' ? data : JSON.stringify(data);
      socket.write(encodeWsClientFrame(0x1, Buffer.from(str, 'utf8'), frameOpts));
    },
    sendRawFrame(buf) {
      if (!socket || socket.destroyed) {
        throw new Error('Cannot sendRawFrame on destroyed WebSocket socket');
      }
      socket.write(buf);
    },
    ping(payload = 'hv-ping', timeoutMs = 3000) {
      if (!socket || socket.destroyed || closed) {
        return Promise.reject(new Error('Cannot ping on closed WebSocket client'));
      }
      const expected = Buffer.isBuffer(payload) ? payload.toString('utf8') : String(payload);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const i = pongWaiters.findIndex((p) => p.timer === timer);
          if (i >= 0) pongWaiters.splice(i, 1);
          reject(new Error(`WS ping('${expected}') timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        pongWaiters.push({ expected, timer, resolve, reject });
        socket.write(encodeWsClientFrame(0x9, Buffer.from(expected, 'utf8')));
      });
    },
    waitForEvent(type = '*', predicate = null, timeoutMs = 5000, waitOpts = {}) {
      const since = waitOpts.since || 0;
      const immediate = findMatchingEvent(type, predicate, since);
      if (immediate) {
        immediate._consumed = true;
        return Promise.resolve(immediate);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.timer === timer);
          if (idx >= 0) waiters.splice(idx, 1);
          const seen = events.slice(since).map((e) => `${e.type}${e._consumed ? '(c)' : ''}`);
          reject(
            new Error(
              `WS waitForEvent('${type}') timed out after ${timeoutMs}ms (seen since ${since}: [${seen.join(', ')}])`
            )
          );
        }, timeoutMs);
        waiters.push({ type, predicate, since, timer, resolve, reject });
      });
    },
    close(code = 1000) {
      return new Promise((resolve) => {
        if (!socket || socket.destroyed || closed) {
          closed = true;
          return resolve();
        }
        closed = true;
        if (!closeSent) {
          closeSent = true;
          const codeBuf = Buffer.alloc(2);
          codeBuf.writeUInt16BE(code, 0);
          try {
            socket.write(encodeWsClientFrame(0x8, codeBuf));
          } catch {}
        }
        const done = () => {
          try {
            socket.destroy();
          } catch {}
          resolve();
        };
        const t = setTimeout(done, 300);
        socket.once('close', () => {
          clearTimeout(t);
          resolve();
        });
        try {
          socket.end();
        } catch {
          clearTimeout(t);
          done();
        }
      });
    },
  };

  return new Promise((resolve, reject) => {
    const wsKey = crypto.randomBytes(16).toString('base64');
    const expectedAccept = crypto
      .createHash('sha1')
      .update(wsKey + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');

    socket = net.createConnection({ host, port });
    let handshakeBuf = Buffer.alloc(0);

    const connTimer = setTimeout(() => {
      try {
        socket.destroy();
      } catch {}
      reject(new Error(`WS handshake to ${wsUrl} timed out after ${connectTimeoutMs}ms`));
    }, connectTimeoutMs);

    socket.on('connect', () => {
      const reqLines = [
        `GET ${resourcePath} HTTP/1.1`,
        `Host: ${host}:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${wsKey}`,
        'Sec-WebSocket-Version: 13',
      ];
      if (opts.headers && typeof opts.headers === 'object') {
        for (const [k, v] of Object.entries(opts.headers)) {
          if (v !== undefined && v !== null && String(v).length > 0) {
            reqLines.push(`${k}: ${v}`);
          }
        }
      }
      reqLines.push('\r\n');
      socket.write(reqLines.join('\r\n'));
    });

    socket.on('data', (chunk) => {
      if (!upgraded) {
        handshakeBuf = Buffer.concat([handshakeBuf, chunk]);
        const sepIdx = handshakeBuf.indexOf('\r\n\r\n');
        if (sepIdx === -1) return;

        clearTimeout(connTimer);
        const headerStr = handshakeBuf.subarray(0, sepIdx).toString('utf8');
        const leftover = handshakeBuf.subarray(sepIdx + 4);
        const lines = headerStr.split('\r\n');
        const statusLine = lines[0] || '';
        if (!/^HTTP\/1\.1\s+101\b/i.test(statusLine)) {
          try {
            socket.destroy();
          } catch {}
          return reject(new Error(`WS upgrade rejected: ${statusLine}`));
        }

        const hdrMap = {};
        for (let i = 1; i < lines.length; i++) {
          const colon = lines[i].indexOf(':');
          if (colon > 0) {
            hdrMap[lines[i].slice(0, colon).trim().toLowerCase()] = lines[i]
              .slice(colon + 1)
              .trim();
          }
        }
        if (hdrMap['sec-websocket-accept'] !== expectedAccept) {
          try {
            socket.destroy();
          } catch {}
          return reject(
            new Error(
              `Invalid Sec-WebSocket-Accept: expected ${expectedAccept}, got ${hdrMap['sec-websocket-accept']}`
            )
          );
        }

        upgraded = true;
        client.upgradeHeaders = hdrMap;
        if (leftover.length > 0) {
          rxBuf = Buffer.concat([rxBuf, leftover]);
          parseFrames();
        }
        resolve(client);
      } else {
        rxBuf = Buffer.concat([rxBuf, chunk]);
        parseFrames();
      }
    });

    socket.on('error', (err) => {
      clearTimeout(connTimer);
      if (!upgraded) {
        reject(err);
      }
    });

    socket.on('close', () => {
      clearTimeout(connTimer);
      closed = true;
      while (pongWaiters.length > 0) {
        const pw = pongWaiters.shift();
        clearTimeout(pw.timer);
        pw.reject(new Error('WS socket closed while awaiting Pong'));
      }
    });
  });
}

/**
 * Render a 2D QR module matrix (number[][] or boolean[][]) to an RGBA Uint8ClampedArray
 * and decode with vendored jsQR.
 */
function renderMatrixToRgba(modules, { quiet = 4, scale = 6 } = {}) {
  assert.ok(Array.isArray(modules) && modules.length >= 21, 'QR matrix must be >= 21x21');
  const size = modules.length;
  const dim = (size + quiet * 2) * scale;
  const rgba = new Uint8ClampedArray(dim * dim * 4);
  rgba.fill(255);

  for (let r = 0; r < size; r++) {
    const row = modules[r];
    assert.strictEqual(row.length, size, 'QR matrix must be square');
    for (let c = 0; c < size; c++) {
      if (row[c]) {
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const py = (r + quiet) * scale + dy;
            const px = (c + quiet) * scale + dx;
            const p = (py * dim + px) * 4;
            rgba[p] = 0;
            rgba[p + 1] = 0;
            rgba[p + 2] = 0;
            rgba[p + 3] = 255;
          }
        }
      }
    }
  }
  return { rgba, width: dim, height: dim };
}

function decodeQrFromMatrix(modules, opts = {}) {
  const { rgba, width, height } = renderMatrixToRgba(modules, opts);
  const decoded = jsQR(rgba, width, height, { inversionAttempts: 'attemptBoth' });
  if (!decoded && !opts.allowNull) {
    throw new Error(`jsQR failed to decode ${ modules.length }x${ modules.length } QR matrix`);
  }
  return decoded;
}

function unpackBitMatrixBase64(b64, size) {
  const raw = Buffer.from(b64, 'base64');
  const matrix = [];
  for (let r = 0; r < size; r++) {
    const row = [];
    for (let c = 0; c < size; c++) {
      const idx = r * size + c;
      const bit = (raw[idx >> 3] >> (7 - (idx & 7))) & 1;
      row.push(bit);
    }
    matrix.push(row);
  }
  return matrix;
}

/**
 * Decode a PNG QR image (from disk path or Buffer).
 * Supports both decodeQrFromPngFile(pngPathOrBuffer) and decodeQrFromPngFile(page, pngPathOrBuffer).
 */
async function decodeQrFromPngFile(arg1, arg2 = undefined) {
  const hasPage = arg1 && typeof arg1 === 'object' && typeof arg1.evaluate === 'function';
  const page = hasPage ? arg1 : null;
  const target = hasPage ? arg2 : arg1;

  const pngBuf = Buffer.isBuffer(target) ? target : fs.readFileSync(target);
  const sig = pngBuf.subarray(0, 8).toString('hex');
  if (sig !== '89504e470d0a1a0a') {
    throw new Error(`Invalid PNG signature: ${sig}`);
  }

  // Primary: Python PIL RGBA extraction with 32 MB maxBuffer
  const pyCode = [
    'import sys, struct',
    'from PIL import Image',
    'from io import BytesIO',
    'im = Image.open(BytesIO(sys.stdin.buffer.read())).convert("RGBA")',
    'w, h = im.size',
    'sys.stdout.buffer.write(struct.pack(">II", w, h) + im.tobytes())',
  ].join('\n');

  const out = execFileSync('python3', ['-c', pyCode], {
    input: pngBuf,
    maxBuffer: 32 * 1024 * 1024,
  });
  const width = out.readUInt32BE(0);
  const height = out.readUInt32BE(4);
  const pixelBytes = out.subarray(8);
  const clamped = new Uint8ClampedArray(
    pixelBytes.buffer,
    pixelBytes.byteOffset,
    pixelBytes.byteLength
  );
  let decoded = jsQR(clamped, width, height, { inversionAttempts: 'attemptBoth' });

  // Secondary fallback via browser <canvas> if a Puppeteer Page was passed
  if ((!decoded || !decoded.data) && page) {
    const dataUrl = 'data:image/png;base64,' + pngBuf.toString('base64');
    const rgba = await page.evaluate(async (src) => {
      const im = new Image();
      await new Promise((res, rej) => {
        im.onload = res;
        im.onerror = rej;
        im.src = src;
      });
      const W = im.naturalWidth;
      const H = im.naturalHeight;
      const cv = document.createElement('canvas');
      cv.width = W;
      cv.height = H;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(im, 0, 0, W, H);
      const bytes = ctx.getImageData(0, 0, W, H).data;
      let bin = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      return { width: W, height: H, rgbaBase64: btoa(bin) };
    }, dataUrl);
    const b = Buffer.from(rgba.rgbaBase64, 'base64');
    const cl2 = new Uint8ClampedArray(b.buffer, b.byteOffset, b.byteLength);
    decoded = jsQR(cl2, rgba.width, rgba.height, { inversionAttempts: 'attemptBoth' });
  }

  if (!decoded || !decoded.data) {
    throw new Error(`jsQR failed to decode PNG (${width}x${height})`);
  }
  return {
    data: decoded.data,
    width,
    height,
    version: decoded.version,
    location: decoded.location,
  };
}

/**
 * Rasterize a rendered QR graphic (<svg>, <canvas>, or <img> >= 48px) inside the deepest visible
 * card matching cardAnchors and decode its pixel RGBA data via vendored jsQR.
 */
async function decodeQrFromCard(page, cardAnchors = []) {
  const rawList = Array.isArray(cardAnchors) ? cardAnchors : [cardAnchors];
  const anchorSpecs = rawList
    .map((raw) => {
      const rawTrim = String(raw ?? '').trim();
      const folded = foldAlnum(rawTrim);
      if (!folded) return null;
      const isBareNum = /^\d{1,2}$/.test(rawTrim);
      const banMatch = folded.match(/^ban\s+([a-z0-9]+(?:\s+\d+)?)$/);
      const isTableLike = isBareNum || Boolean(banMatch) || /^vip\s*\d+$/.test(folded);
      const codeFold = isBareNum
        ? folded
        : banMatch
          ? banMatch[1]
          : isTableLike
            ? folded
            : null;
      const padCode =
        codeFold && /^\d+$/.test(codeFold) ? codeFold.padStart(2, '0') : codeFold;
      const rawCode =
        codeFold && /^\d+$/.test(codeFold) ? String(parseInt(codeFold, 10)) : codeFold;
      return { raw: rawTrim, folded, isBareNum, isTableLike, padCode, rawCode };
    })
    .filter(Boolean);

  const rgba = await page.evaluate(async (ancSpecs) => {
    const f = (s) =>
      String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[đĐ]/g, 'd')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
    const hasTok = (hay, needle) =>
      Boolean(needle) && (` ${hay} `).includes(` ${needle} `);
    const stripTableNoise = (raw) =>
      String(raw || '')
        .replace(/https?:\/\/\S+/gi, (u) => {
          const m = u.match(/[?&]ban=([a-z0-9_-]+)/i);
          return m ? ` ban ${m[1]} ` : ' ';
        })
        .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ')
        .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, ' ')
        .replace(/\b[a-z0-9.-]+:\d{2,5}\b/gi, ' ')
        .replace(/\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b/g, ' ')
        .replace(/\b\d{1,2}[-/]\d{1,2}[-/]\d{2,4}\b/g, ' ')
        .replace(/\b\d{1,3}(?:[.,]\d{3})+(?:[ \t\u00a0]*(?:đ|d|vnd|vnđ))?(?=$|[^\p{L}\p{N}])/giu, ' ')
        .replace(/\b\d{4,}(?:[ \t\u00a0]*(?:đ|d|vnd|vnđ))?(?=$|[^\p{L}\p{N}])/giu, ' ')
        .replace(/\b\d+[ \t\u00a0]*(?:đ|d|vnd|vnđ)(?=$|[^\p{L}\p{N}])/giu, ' ')
        .replace(/\b\d+(?:[.,]\d+)?\s*%/g, ' ');

    const isVis = (el) => {
      if (!el || el.hidden || el.closest('[hidden]')) return false;
      const dlg = el.closest('dialog');
      if (dlg && !dlg.open) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 8 && r.height > 8;
    };
    const isQrSvg = (svg) => {
      if (!isVis(svg)) return false;
      const r = svg.getBoundingClientRect();
      return r.width >= 48 && r.height >= 48;
    };
    const isQrMedia = (m) => isVis(m) && m.getBoundingClientRect().width >= 48;
    const countQrs = (el) =>
      [...el.querySelectorAll('svg')].filter(isQrSvg).length +
      [...el.querySelectorAll('canvas, img')].filter(isQrMedia).length;
    const getAttrCode = (el) =>
      f(
        el.getAttribute('data-code') ||
          el.getAttribute('data-table') ||
          el.getAttribute('data-table-code') ||
          ''
      );

    const scored = [];
    const nodes = document.querySelectorAll(
      'article, li, tr, section, [data-code], [data-table], [data-table-code], [data-id], dialog[open], div'
    );

    for (const el of nodes) {
      if (!isVis(el)) continue;
      const qrCount = countQrs(el);
      if (qrCount === 0) continue;

      const rawText = el.innerText || el.textContent || '';
      const tFull = f(rawText);
      const tClean = f(stripTableNoise(rawText));
      const ownDc = getAttrCode(el);
      const ownerCard = el.closest('[data-code], [data-table], [data-table-code]');
      const ownerDc = ownerCard && countQrs(ownerCard) === 1 ? getAttrCode(ownerCard) : '';
      const effDc = ownDc || ownerDc;

      let totalRank = 0;
      let matchedAll = true;

      for (const spec of ancSpecs) {
        if (spec.isTableLike && effDc) {
          if (effDc !== spec.padCode && effDc !== spec.rawCode) {
            matchedAll = false;
            break;
          }
        }

        let rank = -1;
        if (spec.isTableLike) {
          if (ownDc && (ownDc === spec.padCode || ownDc === spec.rawCode)) {
            rank = 0;
          } else if (
            hasTok(tClean, `ban ${spec.padCode}`) ||
            hasTok(tClean, `ban ${spec.rawCode}`) ||
            hasTok(tClean, `table ${spec.padCode}`) ||
            hasTok(tClean, `table ${spec.rawCode}`)
          ) {
            rank = 1;
          } else if (effDc && (effDc === spec.padCode || effDc === spec.rawCode)) {
            rank = 1;
          } else if (hasTok(tClean, spec.padCode)) {
            rank = 2;
          } else if (spec.rawCode !== spec.padCode && hasTok(tClean, spec.rawCode)) {
            rank = 3;
          }
        } else if (hasTok(tFull, spec.folded)) {
          rank = 1;
        } else if (tFull.includes(spec.folded)) {
          rank = 2;
        }

        if (rank < 0) {
          matchedAll = false;
          break;
        }
        totalRank += rank;
      }

      if (!matchedAll) continue;

      const isCardTag = el.matches(
        '[data-code], [data-table], [data-table-code], article, li, tr'
      )
        ? 0
        : 1;
      scored.push({
        el,
        singleQrRank: qrCount === 1 ? 0 : 1,
        qrCount,
        totalRank,
        isCardTag,
        textLen: rawText.length,
      });
    }

    scored.sort(
      (a, b) =>
        a.singleQrRank - b.singleQrRank ||
        a.totalRank - b.totalRank ||
        a.isCardTag - b.isCardTag ||
        a.qrCount - b.qrCount ||
        a.textLen - b.textLen
    );
    if (!scored.length) return null;

    const card = scored[0].el;
    const svgEl = [...card.querySelectorAll('svg')].find(isQrSvg);
    const canvasEl = [...card.querySelectorAll('canvas')].find(isQrMedia);
    const imgEl = [...card.querySelectorAll('img')].find(isQrMedia);

    const W = 480;
    const H = 480;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ctx.imageSmoothingEnabled = false;

    if (svgEl) {
      const clone = svgEl.cloneNode(true);
      if (!clone.getAttribute('xmlns')) {
        clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      }
      clone.setAttribute('width', '400');
      clone.setAttribute('height', '400');
      const xml = new XMLSerializer().serializeToString(clone);
      const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
      const im = new Image();
      await new Promise((res, rej) => {
        im.onload = res;
        im.onerror = rej;
        im.src = url;
      });
      ctx.drawImage(im, 40, 40, 400, 400);
    } else if (canvasEl) {
      ctx.drawImage(canvasEl, 24, 24, W - 48, H - 48);
    } else if (imgEl) {
      if (!imgEl.complete) {
        await new Promise((res, rej) => {
          imgEl.onload = res;
          imgEl.onerror = rej;
        });
      }
      ctx.drawImage(imgEl, 24, 24, W - 48, H - 48);
    }

    const bytes = ctx.getImageData(0, 0, W, H).data;
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return { width: W, height: H, rgbaBase64: btoa(bin) };
  }, anchorSpecs);

  const labelStr = anchorSpecs.map((a) => a.folded).join(', ');
  if (!rgba) {
    throw new Error(
      `decodeQrFromCard: could not find visible QR graphic (>=48px) for [${labelStr}]`
    );
  }
  const buf = Buffer.from(rgba.rgbaBase64, 'base64');
  const clamped = new Uint8ClampedArray(buf.buffer, buf.byteOffset, buf.byteLength);
  const decoded = jsQR(clamped, rgba.width, rgba.height, { inversionAttempts: 'attemptBoth' });
  if (!decoded || !decoded.data) {
    throw new Error(`jsQR failed to decode rendered QR pixels for [${labelStr}]`);
  }
  return decoded.data;
}

/**
 * Rasterize standalone SVG string markup (e.g. from GET /api/qr?format=svg) in headless Chrome
 * onto a 600x600 white-backed <canvas> and decode via vendored jsQR.
 */
async function decodeQrFromSvgString(svgMarkup, browser) {
  assert.ok(typeof svgMarkup === 'string' && svgMarkup.includes('<svg'), 'Expected valid <svg> markup');
  const page = await browser.newPage();
  try {
    await page.setContent('<!DOCTYPE html><html><body style="background:#fff;margin:0"></body></html>');
    const rgba = await page.evaluate(async (rawSvg) => {
      const wrap = document.createElement('div');
      wrap.innerHTML = rawSvg.trim();
      const svgEl = wrap.querySelector('svg');
      if (!svgEl) return null;
      if (!svgEl.getAttribute('xmlns')) {
        svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      }
      svgEl.setAttribute('width', '520');
      svgEl.setAttribute('height', '520');
      const xml = new XMLSerializer().serializeToString(svgEl);
      const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
      const im = new Image();
      await new Promise((res, rej) => {
        im.onload = res;
        im.onerror = rej;
        im.src = url;
      });
      const W = 600;
      const H = 600;
      const cv = document.createElement('canvas');
      cv.width = W;
      cv.height = H;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(im, 40, 40, 520, 520);
      const bytes = ctx.getImageData(0, 0, W, H).data;
      let bin = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      return { width: W, height: H, rgbaBase64: btoa(bin) };
    }, svgMarkup);

    assert.ok(rgba, 'Failed to mount <svg> markup onto canvas');
    const buf = Buffer.from(rgba.rgbaBase64, 'base64');
    const clamped = new Uint8ClampedArray(buf.buffer, buf.byteOffset, buf.byteLength);
    const decoded = jsQR(clamped, rgba.width, rgba.height, { inversionAttempts: 'attemptBoth' });
    if (!decoded || !decoded.data) {
      throw new Error('jsQR failed to decode standalone SVG string');
    }
    return decoded;
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * Validate ECMA-376 4-sheet OpenXML .xlsx via /usr/bin/unzip -t + Python 3 zipfile & ElementTree.
 * Checks all 9 mandatory OpenXML parts, all 4 Vietnamese sheet names, well-formed XML parsing,
 * inlineStr UTF-8 strings, and t="n" numeric invoice sum (excluding TỔNG CỘNG footer rows).
 */
function verifyXlsxFile(xlsxPath) {
  assert.ok(fs.existsSync(xlsxPath), `XLSX file does not exist: ${xlsxPath}`);
  const headerBytes = fs.readFileSync(xlsxPath);
  assert.ok(headerBytes.length > 100, `XLSX file too small (${headerBytes.length} bytes)`);
  assert.strictEqual(
    headerBytes.subarray(0, 4).toString('hex'),
    '504b0304',
    `Expected PKZIP magic bytes 504b0304, got ${headerBytes.subarray(0, 4).toString('hex')}`
  );

  let unzipOut;
  try {
    unzipOut = execFileSync('/usr/bin/unzip', ['-t', xlsxPath], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    throw new Error(`unzip -t failed on ${xlsxPath}: ${err.stderr || err.stdout || err.message}`);
  }
  assert.match(unzipOut, /No errors detected/i, 'unzip -t reported ZIP archive errors');

  const pyScript = `
import json, math, re, sys, unicodedata, zipfile, xml.etree.ElementTree as ET

path = sys.argv[1]
REQUIRED = [
  '[Content_Types].xml',
  '_rels/.rels',
  'xl/workbook.xml',
  'xl/_rels/workbook.xml.rels',
  'xl/styles.xml',
  'xl/worksheets/sheet1.xml',
  'xl/worksheets/sheet2.xml',
  'xl/worksheets/sheet3.xml',
  'xl/worksheets/sheet4.xml',
]
EXPECTED_SHEETS = [
  'Tổng hợp Doanh thu',
  'Chi tiết Hóa đơn',
  'Doanh số theo Món',
  'Theo Ngày Tháng Năm',
]

def fold_vi(s):
    s = unicodedata.normalize('NFD', str(s or ''))
    s = ''.join(ch for ch in s if unicodedata.category(ch) != 'Mn')
    s = s.replace('đ', 'd').replace('Đ', 'd').lower()
    return re.sub(r'\\s+', ' ', s).strip()

def col_letter(ref):
    m = re.match(r'^([A-Z]+)', str(ref or ''))
    return m.group(1) if m else ''

with zipfile.ZipFile(path, 'r') as zf:
    bad_crc = zf.testzip()
    if bad_crc is not None:
        raise SystemExit(f'Corrupt CRC on ZIP member: {bad_crc}')

    names = zf.namelist()
    missing = [r for r in REQUIRED if r not in names]
    if missing:
        raise SystemExit('Missing required OpenXML parts: ' + ', '.join(missing))

    trees = {}
    for name in names:
        if name.endswith('.xml') or name.endswith('.rels'):
            trees[name] = ET.fromstring(zf.read(name))

    wb = trees['xl/workbook.xml']
    rels = trees['xl/_rels/workbook.xml.rels']
    rid_to_target = {}
    for rel in rels.findall('.//{http://schemas.openxmlformats.org/package/2006/relationships}Relationship'):
        rid = rel.attrib.get('Id', '')
        tgt = rel.attrib.get('Target', '').lstrip('/')
        if not tgt.startswith('xl/'):
            tgt = 'xl/' + tgt
        rid_to_target[rid] = tgt

    sheet_defs = []
    for idx, sh in enumerate(wb.findall('.//{http://schemas.openxmlformats.org/spreadsheetml/2006/main}sheet')):
        sname = sh.attrib.get('name', '')
        rid = sh.attrib.get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id', '')
        target = rid_to_target.get(rid, f'xl/worksheets/sheet{idx + 1}.xml')
        sheet_defs.append({'name': sname, 'rid': rid, 'target': target})

    sheets = [d['name'] for d in sheet_defs]
    if sheets != EXPECTED_SHEETS:
        raise SystemExit(f'Expected 4 sheets {EXPECTED_SHEETS}, got {sheets}')
    for sname in sheets:
        if len(sname) > 31:
            raise SystemExit(f'Excel sheet name exceeds 31 chars: {sname}')

    shared = []
    if 'xl/sharedStrings.xml' in trees:
        for si in trees['xl/sharedStrings.xml'].findall('.//{http://schemas.openxmlformats.org/spreadsheetml/2006/main}si'):
            shared.append(''.join(t.text or '' for t in si.findall('.//{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t')))

    def parse_sheet(xml_name):
        root = trees[xml_name]
        rows = []
        inline_str_count = 0
        num_cell_count = 0
        for idx_r, r_el in enumerate(root.findall('.//{http://schemas.openxmlformats.org/spreadsheetml/2006/main}row')):
            row_cells = []
            for idx_c, c_el in enumerate(r_el.findall('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}c')):
                ref = c_el.attrib.get('r', '')
                col = col_letter(ref) or chr(65 + min(idx_c, 25))
                ctype = c_el.attrib.get('t', '')
                if ctype == 'inlineStr':
                    val = ''.join(t.text or '' for t in c_el.findall('.//{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t'))
                    inline_str_count += 1
                    row_cells.append({'ref': ref, 'col': col, 'type': 's', 'rawType': 'inlineStr', 'val': val})
                elif ctype == 's':
                    v_el = c_el.find('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}v')
                    sidx = int(v_el.text) if v_el is not None and v_el.text else 0
                    row_cells.append({'ref': ref, 'col': col, 'type': 's', 'rawType': 's', 'val': shared[sidx] if sidx < len(shared) else ''})
                elif ctype == 'str':
                    v_el = c_el.find('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}v')
                    row_cells.append({'ref': ref, 'col': col, 'type': 's', 'rawType': 'str', 'val': (v_el.text or '') if v_el is not None else ''})
                else:
                    v_el = c_el.find('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}v')
                    if v_el is not None and v_el.text not in (None, ''):
                        num = float(v_el.text)
                        if not math.isfinite(num):
                            raise SystemExit(f'Non-finite numeric cell {ref} in {xml_name}: {v_el.text}')
                        num_cell_count += 1
                        nval = int(round(num)) if abs(num - round(num)) < 1e-6 else num
                        row_cells.append({'ref': ref, 'col': col, 'type': 'n', 'rawType': ctype or 'n', 'val': nval})
                    else:
                        row_cells.append({'ref': ref, 'col': col, 'type': 'empty', 'rawType': ctype, 'val': None})
            rows.append(row_cells)
        return {'rows': rows, 'inlineStrCount': inline_str_count, 'numCellCount': num_cell_count}

    parsed_sheets = [parse_sheet(d['target']) for d in sheet_defs]
    s2_rows = parsed_sheets[1]['rows']

    # Locate table column header row in Sheet 2 (widest all-string row with >= 3 string cells and 0 numeric cells)
    header_row_idx = None
    best_str_count = 0
    for idx, row in enumerate(s2_rows):
        s_cells = [c for c in row if c['type'] == 's' and str(c['val'] or '').strip()]
        n_cells = [c for c in row if c['type'] == 'n']
        if len(s_cells) >= 3 and len(n_cells) == 0:
            folded_join = ' | '.join(fold_vi(c['val']) for c in s_cells)
            if any(k in folded_join for k in ['hoa don', 'ma hd', 'thuc thu', 'thanh toan', 'tong cong', 'thanh tien']):
                if len(s_cells) > best_str_count:
                    best_str_count = len(s_cells)
                    header_row_idx = idx

    grand_col = None
    headers_by_col = {}
    if header_row_idx is not None:
        for c in s2_rows[header_row_idx]:
            if c['type'] == 's' and c['val']:
                headers_by_col[c['col']] = c['val']
        # Priority match for grand total column
        for priority_kw in ['thuc thu', 'tong thanh toan', 'khach tra', 'tong cong', 'grand total', 'thanh tien']:
            for col_k, label in headers_by_col.items():
                if priority_kw in fold_vi(label) and 'giam' not in fold_vi(label) and 'tam tinh' not in fold_vi(label):
                    grand_col = col_k
                    break
            if grand_col:
                break

    invoice_rows = []
    data_sums_by_col = {}
    all_num_sums_by_col = {}

    start_idx = (header_row_idx + 1) if header_row_idx is not None else 0
    for row in s2_rows[start_idx:]:
        for c in row:
            if c['type'] == 'n':
                all_num_sums_by_col[c['col']] = all_num_sums_by_col.get(c['col'], 0) + c['val']

        str_vals = [str(c['val']).strip() for c in row if c['type'] == 's' and str(c['val'] or '').strip()]
        first_str = str_vals[0] if str_vals else ''
        f_first = fold_vi(first_str)
        # Skip footer summary rows (TỔNG CỘNG / Tổng / Total) and empty-state placeholder rows
        if f_first in ('tong cong', 'tong', 'tong hop', 'total') or f_first.startswith('tong cong ') or f_first.startswith('tong:'):
            continue
        if 'khong co' in f_first or 'chua co' in f_first:
            continue

        num_cells = [c for c in row if c['type'] == 'n']
        if not num_cells:
            continue

        for c in num_cells:
            data_sums_by_col[c['col']] = data_sums_by_col.get(c['col'], 0) + c['val']

        by_col = {c['col']: c for c in row}
        if grand_col and grand_col in by_col and by_col[grand_col]['type'] == 'n' and first_str:
            invoice_rows.append({'code': first_str, 'grand_total': by_col[grand_col]['val']})

    grand_sum = data_sums_by_col.get(grand_col, 0) if grand_col else 0

    all_strings = []
    sheet_summaries = []
    for idx_s, ps in enumerate(parsed_sheets):
        s_strs = [c['val'] for r in ps['rows'] for c in r if c['type'] == 's' and c['val'] is not None]
        all_strings.extend(s_strs)
        sheet_summaries.append({
            'name': sheets[idx_s],
            'rowCount': len(ps['rows']),
            'inlineStrCount': ps['inlineStrCount'],
            'numCellCount': ps['numCellCount'],
            'strings': s_strs,
        })

    print(json.dumps({
        'entries': names,
        'sheets': sheets,
        'grandCol': grand_col,
        'headersByCol': headers_by_col,
        'invoiceRowCount': len(invoice_rows),
        'invoiceGrandSum': grand_sum,
        'dataSumsByCol': data_sums_by_col,
        'allNumSumsByCol': all_num_sums_by_col,
        'sheetRowCounts': [len(ps['rows']) for ps in parsed_sheets],
        'totalInlineStrCount': sum(ps['inlineStrCount'] for ps in parsed_sheets),
        'sheetSummaries': sheet_summaries,
        'allStrings': all_strings,
    }, ensure_ascii=False))
`;

  let raw;
  try {
    raw = execFileSync('python3', ['-c', pyScript, xlsxPath], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    throw new Error(`OpenXML audit failed on ${xlsxPath}: ${err.stderr || err.message}`);
  }
  return JSON.parse(raw);
}

function verifyXlsxBuffer(buf, scratchDir, filename = 'export.xlsx') {
  assert.ok(Buffer.isBuffer(buf) && buf.length > 0, 'Expected non-empty .xlsx Buffer');
  fs.mkdirSync(scratchDir, { recursive: true });
  const targetPath = path.join(scratchDir, filename);
  fs.writeFileSync(targetPath, buf);
  return verifyXlsxFile(targetPath);
}

/**
 * Pure-Node minimal valid 4-sheet ECMA-376 .xlsx builder used strictly by --audit-suite
 * to self-test verifyXlsxFile on both valid Vietnamese/escaped-XML workbooks and corrupt archives.
 */
function buildMinimalValidXlsxBuffer({ includeFourthSheet = true } = {}) {
  const esc = (s) =>
    String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');

  const sheetNames = includeFourthSheet
    ? EXPECTED_XLSX_SHEETS
    : EXPECTED_XLSX_SHEETS.slice(0, 3);

  const mkWorksheet = (rowsXml) =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`;

  const s1 = mkWorksheet(
    `<row r="1"><c r="A1" t="inlineStr"><is><t>${esc('BÁO CÁO DOANH THU HƯƠNG VIỆT')}</t></is></c></row>` +
      `<row r="2"><c r="A2" t="inlineStr"><is><t>${esc('Tổng doanh thu')}</t></is></c><c r="B2" t="n"><v>310000</v></c></row>`
  );
  const s2 = mkWorksheet(
    `<row r="1"><c r="A1" t="inlineStr"><is><t>${esc('CHI TIẾT HÓA ĐƠN DOANH THU')}</t></is></c></row>` +
      `<row r="2">` +
      `<c r="A2" t="inlineStr"><is><t>${esc('Mã HĐ')}</t></is></c>` +
      `<c r="B2" t="inlineStr"><is><t>${esc('Bàn')}</t></is></c>` +
      `<c r="C2" t="inlineStr"><is><t>${esc('Ghi chú')}</t></is></c>` +
      `<c r="D2" t="inlineStr"><is><t>${esc('Thực thu')}</t></is></c>` +
      `</row>` +
      `<row r="3">` +
      `<c r="A3" t="inlineStr"><is><t>HD-001</t></is></c>` +
      `<c r="B3" t="inlineStr"><is><t>${esc('Bàn 01')}</t></is></c>` +
      `<c r="C3" t="inlineStr"><is><t>${esc('Khách <VIP> & "ít ớt"')}</t></is></c>` +
      `<c r="D3" t="n"><v>190000</v></c>` +
      `</row>` +
      `<row r="4">` +
      `<c r="A4" t="inlineStr"><is><t>HD-002</t></is></c>` +
      `<c r="B4" t="inlineStr"><is><t>${esc('Bàn 02')}</t></is></c>` +
      `<c r="C4" t="inlineStr"><is><t>${esc('Phở bò tái')}</t></is></c>` +
      `<c r="D4" t="n"><v>120000</v></c>` +
      `</row>` +
      `<row r="5">` +
      `<c r="A5" t="inlineStr"><is><t>${esc('TỔNG CỘNG')}</t></is></c>` +
      `<c r="B5" t="inlineStr"><is><t></t></is></c>` +
      `<c r="C5" t="inlineStr"><is><t></t></is></c>` +
      `<c r="D5" t="n"><v>310000</v></c>` +
      `</row>`
  );
  const s3 = mkWorksheet(
    `<row r="1"><c r="A1" t="inlineStr"><is><t>${esc('Món ăn')}</t></is></c><c r="B1" t="inlineStr"><is><t>${esc('Số lượng')}</t></is></c><c r="C1" t="inlineStr"><is><t>${esc('Doanh thu')}</t></is></c></row>` +
      `<row r="2"><c r="A2" t="inlineStr"><is><t>${esc('Phở bò tái')}</t></is></c><c r="B2" t="n"><v>2</v></c><c r="C2" t="n"><v>130000</v></c></row>`
  );
  const s4 = mkWorksheet(
    `<row r="1"><c r="A1" t="inlineStr"><is><t>${esc('Kỳ')}</t></is></c><c r="B1" t="inlineStr"><is><t>${esc('Số HĐ')}</t></is></c><c r="C1" t="inlineStr"><is><t>${esc('Doanh thu')}</t></is></c></row>` +
      `<row r="2"><c r="A2" t="inlineStr"><is><t>2026-12-25</t></is></c><c r="B2" t="n"><v>2</v></c><c r="C2" t="n"><v>310000</v></c></row>`
  );

  const files = [
    [
      '[Content_Types].xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
        `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
        sheetNames
          .map(
            (_, i) =>
              `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
          )
          .join('') +
        `</Types>`,
    ],
    [
      '_rels/.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
        `</Relationships>`,
    ],
    [
      'xl/workbook.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
        `<sheets>` +
        sheetNames
          .map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
          .join('') +
        `</sheets></workbook>`,
    ],
    [
      'xl/_rels/workbook.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        sheetNames
          .map(
            (_, i) =>
              `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
          )
          .join('') +
        `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        `</Relationships>`,
    ],
    [
      'xl/styles.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
        `<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>` +
        `<fills count="1"><fill><patternFill patternType="none"/></fill></fills>` +
        `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
        `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
        `<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>` +
        `</styleSheet>`,
    ],
    ['xl/worksheets/sheet1.xml', s1],
    ['xl/worksheets/sheet2.xml', s2],
    ['xl/worksheets/sheet3.xml', s3],
  ];
  if (includeFourthSheet) {
    files.push(['xl/worksheets/sheet4.xml', s4]);
  }

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const [name, content] of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.from(content, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);
    const crc = zlib.crc32(rawBuf) >>> 0;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0x5999, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    const localEntry = Buffer.concat([lh, nameBuf, compBuf]);
    localParts.push(localEntry);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0x5999, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(compBuf.length, 20);
    ch.writeUInt32LE(rawBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);

    centralParts.push(Buffer.concat([ch, nameBuf]));
    offset += localEntry.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

/**
 * Launch headless Chrome WITHOUT overriding TMPDIR or userDataDir (staying under UNIX_PATH_MAX=108),
 * directing all downloads strictly into scratch downloadDir.
 */
async function launchTestBrowser(downloadDir) {
  if (!puppeteer) {
    const err = new Error(
      'PUPPETEER_NOT_INSTALLED: puppeteer-core not found; browser UI verified via Tier 10 Sub-Tier 4 Python Playwright'
    );
    err.code = 'SKIP_NO_PUPPETEER';
    throw err;
  }
  fs.mkdirSync(downloadDir, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
    ],
  });
  const browserCdp = await browser.target().createCDPSession();
  await browserCdp.send('Browser.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: downloadDir,
    eventsEnabled: true,
  });
  return { browser, browserCdp, downloadDir };
}

/**
 * Open an instrumented Puppeteer page with console/pageerror/HTTP/external-QR monitoring,
 * non-blocking window.print() spy, native dialog handler, and CDP download routing.
 */
async function openMonitoredPage(browserOrContext, opts = {}) {
  const {
    width = 1440,
    height = 900,
    isMobile = false,
    baseOrigin = '',
    downloadDir = null,
  } = opts;

  const page = await browserOrContext.newPage();
  await page.setViewport({
    width,
    height,
    isMobile,
    hasTouch: isMobile,
    deviceScaleFactor: 1,
  });

  if (downloadDir) {
    fs.mkdirSync(downloadDir, { recursive: true });
    try {
      const pageCdp = await page.createCDPSession();
      await pageCdp.send('Page.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: downloadDir,
      });
    } catch {}
    try {
      if (browserOrContext && typeof browserOrContext.browser === 'function' && browserOrContext.id) {
        const bCdp = await browserOrContext.browser().target().createCDPSession();
        await bCdp.send('Browser.setDownloadBehavior', {
          behavior: 'allow',
          downloadPath: downloadDir,
          browserContextId: browserOrContext.id,
          eventsEnabled: true,
        });
      }
    } catch {}
  }

  await page.evaluateOnNewDocument(() => {
    window.__hvPrintCount = 0;
    window.print = () => {
      window.__hvPrintCount = (window.__hvPrintCount || 0) + 1;
      window.dispatchEvent(new CustomEvent('hv:print'));
    };
  });

  const monitor = {
    pageErrors: [],
    consoleErrors: [],
    httpErrors: [],
    externalQrUrls: [],
    dialogs: [],
    allowedStatuses: new Set(),
    dialogAction: 'accept',
    promptText: undefined,
    async allowStatuses(statuses, fn) {
      for (const s of statuses) this.allowedStatuses.add(s);
      try {
        return await fn();
      } finally {
        await sleep(180);
        for (const s of statuses) this.allowedStatuses.delete(s);
      }
    },
    assertClean(label = 'page') {
      if (this.externalQrUrls.length > 0) {
        throw new Error(
          `[${label}] Forbidden external QR request(s): ${this.externalQrUrls.join(', ')}`
        );
      }
      if (this.pageErrors.length > 0) {
        throw new Error(`[${label}] Uncaught pageerror(s): ${this.pageErrors.join(' | ')}`);
      }
      if (this.httpErrors.length > 0) {
        throw new Error(`[${label}] Unexpected HTTP error(s): ${this.httpErrors.join(' | ')}`);
      }
      if (this.consoleErrors.length > 0) {
        throw new Error(`[${label}] Console error(s): ${this.consoleErrors.join(' | ')}`);
      }
    },
  };

  page.on('dialog', async (dlg) => {
    monitor.dialogs.push({ type: dlg.type(), message: dlg.message() });
    try {
      if (monitor.dialogAction === 'dismiss') await dlg.dismiss();
      else await dlg.accept(monitor.promptText);
    } catch {}
  });

  page.on('pageerror', (err) => {
    monitor.pageErrors.push(err && err.message ? err.message : String(err));
  });

  page.on('request', (req) => {
    const url = req.url();
    if (FORBIDDEN_QR_HOSTS.some((h) => url.includes(h))) {
      monitor.externalQrUrls.push(url);
    }
  });

  page.on('response', (res) => {
    const url = res.url();
    const status = res.status();
    if (status >= 400 && (!baseOrigin || url.startsWith(baseOrigin))) {
      if (!monitor.allowedStatuses.has(status)) {
        monitor.httpErrors.push(`${status} ${res.request().method()} ${url}`);
      }
    }
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (monitor.allowedStatuses.size > 0) {
        const m = text.match(/responded with a status of (\d+)/);
        if (m && monitor.allowedStatuses.has(Number(m[1]))) return;
      }
      monitor.consoleErrors.push(text);
    }
  });

  return { page, monitor };
}

/**
 * Snapshot downloadDir before running triggerFn() and wait for a new complete file matching predicate.
 */
async function captureDownload(downloadDir, triggerFn, predicate = () => true, timeoutMs = 10000) {
  fs.mkdirSync(downloadDir, { recursive: true });
  const before = new Set(fs.readdirSync(downloadDir));
  await triggerFn();
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const files = fs
      .readdirSync(downloadDir)
      .filter(
        (f) =>
          !f.endsWith('.crdownload') &&
          !f.endsWith('.part') &&
          !before.has(f) &&
          predicate(f)
      );
    if (files.length > 0) {
      const fullPath = path.join(downloadDir, files[0]);
      try {
        const stat1 = fs.statSync(fullPath);
        if (stat1.size > 0) {
          await sleep(80);
          const stat2 = fs.statSync(fullPath);
          if (stat2.size === stat1.size) return fullPath;
        }
      } catch {}
    }
    await sleep(90);
  }
  throw new Error(`Timed out waiting for browser download in ${downloadDir}`);
}

/**
 * Wait until accent-folded visible text on page (or within selector) includes ALL (or ANY) target phrases.
 */
async function waitForText(page, phrases, opts = {}) {
  const { selector = 'body', mode = 'all', timeout = 8000 } = opts;
  const list = (Array.isArray(phrases) ? phrases : [phrases]).map(foldAlnum);
  await page.waitForFunction(
    (sel, targets, matchMode) => {
      const f = (s) =>
        String(s || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[đĐ]/g, 'd')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();
      const root = document.querySelector(sel);
      if (!root) return false;
      const txt = f(root.innerText || root.textContent || '');
      return matchMode === 'any'
        ? targets.some((t) => txt.includes(t))
        : targets.every((t) => txt.includes(t));
    },
    { timeout, polling: 100 },
    selector,
    list,
    mode
  );
}

/**
 * Build structured synonym or anchor metadata preserving table-code & symbol semantics.
 */
function buildLocatorSpec(rawInput) {
  const raw = String(rawInput ?? '').trim();
  if (!raw) return null;
  if (raw === '+' || raw === '＋') {
    return { raw, syn: '__plus__', isBareNum: false, isTableLike: false, padCode: null, rawCode: null };
  }
  if (raw === '-' || raw === '−' || raw === '–') {
    return { raw, syn: '__minus__', isBareNum: false, isTableLike: false, padCode: null, rawCode: null };
  }
  if (raw === '✕' || raw === '×' || raw === '✖') {
    return { raw, syn: '__close_x__', isBareNum: false, isTableLike: false, padCode: null, rawCode: null };
  }
  if (raw === '%' || raw === '％') {
    return { raw, syn: '__percent__', isBareNum: false, isTableLike: false, padCode: null, rawCode: null };
  }
  const syn = foldAlnum(raw);
  if (!syn) return null;
  const isBareNum = /^\d{1,2}$/.test(raw);
  const banMatch = syn.match(/^ban\s+([a-z0-9]+(?:\s+\d+)?)$/);
  const isTableLike = isBareNum || Boolean(banMatch) || /^vip\s*\d+$/.test(syn);
  const codeFold = isBareNum ? syn : banMatch ? banMatch[1] : isTableLike ? syn : null;
  const padCode = codeFold && /^\d+$/.test(codeFold) ? codeFold.padStart(2, '0') : codeFold;
  const rawCode = codeFold && /^\d+$/.test(codeFold) ? String(parseInt(codeFold, 10)) : codeFold;
  return { raw, syn, isBareNum, isTableLike, padCode, rawCode };
}

/**
 * Resiliently click a visible interactive control matching any synonym in labelSynonyms,
 * optionally scoped to the smallest visible container containing all containerAnchors.
 * Prioritizes synonym order strictly above exact-vs-substring & label length, matches on
 * word/token boundaries, strips URL/timer/date/price noise for numeric table codes, and
 * prioritizes open <dialog open> / [role="dialog"] modals unless containerAnchors are set.
 */
async function clickByText(page, labelSynonyms, opts = {}) {
  const {
    containerAnchors = [],
    selector = 'button, [role="button"], [role="tab"], [role="switch"], [role="radio"], a, summary, input[type="submit"], input[type="button"], label.chip, .chip',
    preferModal = containerAnchors.length === 0,
    timeout = 8000,
  } = opts;

  const synSpecs = (Array.isArray(labelSynonyms) ? labelSynonyms : [labelSynonyms])
    .map(buildLocatorSpec)
    .filter(Boolean);
  const ancSpecs = (Array.isArray(containerAnchors) ? containerAnchors : [containerAnchors])
    .map(buildLocatorSpec)
    .filter(Boolean);

  const start = Date.now();
  while (Date.now() - start < timeout) {
    const clicked = await page.evaluate(
      (sel, syns, ancs, modalFirst) => {
        const f = (s) =>
          String(s || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[đĐ]/g, 'd')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .trim();
        const hasTok = (hay, needle) =>
          Boolean(needle) && (` ${hay} `).includes(` ${needle} `);
        const stripTableNoise = (raw) =>
          String(raw || '')
            .replace(/https?:\/\/\S+/gi, (u) => {
              const m = u.match(/[?&]ban=([a-z0-9_-]+)/i);
              return m ? ` ban ${m[1]} ` : ' ';
            })
            .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ')
            .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, ' ')
            .replace(/\b[a-z0-9.-]+:\d{2,5}\b/gi, ' ')
            .replace(/\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b/g, ' ')
            .replace(/\b\d{1,2}[-/]\d{1,2}[-/]\d{2,4}\b/g, ' ')
            .replace(/\b\d{1,3}(?:[.,]\d{3})+(?:[ \t\u00a0]*(?:đ|d|vnd|vnđ))?(?=$|[^\p{L}\p{N}])/giu, ' ')
            .replace(/\b\d{4,}(?:[ \t\u00a0]*(?:đ|d|vnd|vnđ))?(?=$|[^\p{L}\p{N}])/giu, ' ')
            .replace(/\b\d+[ \t\u00a0]*(?:đ|d|vnd|vnđ)(?=$|[^\p{L}\p{N}])/giu, ' ')
            .replace(/\b\d+(?:[.,]\d+)?\s*%/g, ' ');

        const isVis = (el) => {
          if (!el || el.hidden || el.closest('[hidden]')) return false;
          const dlg = el.closest('dialog');
          if (dlg && !dlg.open) return false;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden' || cs.pointerEvents === 'none') {
            return false;
          }
          const r = el.getBoundingClientRect();
          return r.width > 1 && r.height > 1;
        };
        const getRawText = (el) =>
          el.innerText ||
          el.textContent ||
          el.value ||
          el.getAttribute('aria-label') ||
          el.getAttribute('title') ||
          '';
        const getLabelInfo = (el) => {
          const raw = String(getRawText(el)).trim();
          if (raw === '+' || raw === '＋' || el.getAttribute('data-act') === '+') {
            return { raw, full: '__plus__', clean: '__plus__' };
          }
          if (raw === '-' || raw === '−' || raw === '–' || el.getAttribute('data-act') === '-') {
            return { raw, full: '__minus__', clean: '__minus__' };
          }
          if (raw === '✕' || raw === '×' || raw === '✖') {
            return { raw, full: '__close_x__', clean: '__close_x__' };
          }
          if (raw === '%' || raw === '％') {
            return { raw, full: '__percent__', clean: '__percent__' };
          }
          return { raw, full: f(raw), clean: f(stripTableNoise(raw)) };
        };
        const getAttrCode = (el) =>
          f(
            el.getAttribute('data-code') ||
              el.getAttribute('data-table') ||
              el.getAttribute('data-table-code') ||
              ''
          );

        const scoreControl = (el) => {
          const info = getLabelInfo(el);
          const ownDc = getAttrCode(el);
          let bestElScore = Infinity;

          for (let i = 0; i < syns.length; i++) {
            const spec = syns[i];
            const s = spec.syn;
            if (!s) continue;

            // Symbolic controls (+, -, ✕, %)
            if (
              s === '__plus__' ||
              s === '__minus__' ||
              s === '__close_x__' ||
              s === '__percent__'
            ) {
              if (info.full === s) {
                const sc = i * 1000;
                if (sc < bestElScore) bestElScore = sc;
              }
              continue;
            }

            // If synonym targets a specific table code and element explicitly declares a different table code, skip
            if (spec.isTableLike && ownDc && ownDc !== spec.padCode && ownDc !== spec.rawCode) {
              continue;
            }

            const targetStr = spec.isBareNum ? info.clean : info.full;
            const attrExact =
              spec.isTableLike && ownDc && (ownDc === spec.padCode || ownDc === spec.rawCode);
            const banPhraseMatch =
              spec.isTableLike &&
              (hasTok(info.clean, `ban ${spec.padCode}`) ||
                hasTok(info.clean, `ban ${spec.rawCode}`));

            let matched = false;
            let exact = false;
            if (targetStr && targetStr === s) {
              matched = true;
              exact = true;
            } else if (targetStr && hasTok(targetStr, s)) {
              matched = true;
              exact = false;
            } else if (attrExact || banPhraseMatch) {
              matched = true;
              exact = attrExact && (info.clean === spec.padCode || info.clean === spec.rawCode);
            }

            if (!matched) continue;

            let boost = 0;
            if (attrExact) boost -= 60;
            else if (banPhraseMatch) boost -= 40;
            if (
              el.getAttribute('type') === 'submit' ||
              (el.tagName === 'BUTTON' && el.closest('form') && el.getAttribute('type') !== 'button')
            ) {
              boost -= 15;
            }

            const sc =
              i * 1000 +
              (exact ? 0 : 150) +
              Math.min(90, (info.full || '').length) +
              boost;
            if (sc < bestElScore) bestElScore = sc;
          }
          return bestElScore;
        };

        let searchRoots = [document.body];
        if (ancs.length > 0) {
          const scoredContainers = [];
          const containerNodes = document.querySelectorAll(
            'tr, li, article, section, [data-id], [data-code], [data-table], [data-table-code], [data-order-id], form, dialog[open], div'
          );

          for (const el of containerNodes) {
            if (!isVis(el)) continue;
            const rawText = el.innerText || el.textContent || '';
            const tFull = f(rawText);
            const tClean = f(stripTableNoise(rawText));
            const ownDc = getAttrCode(el);
            const ownerCard = el.closest('[data-code], [data-table], [data-table-code]');
            const ownerHasMultiCards =
              ownerCard &&
              ownerCard.querySelectorAll('[data-code], [data-table], [data-table-code]').length > 1;
            const ownerDc = ownerCard && !ownerHasMultiCards ? getAttrCode(ownerCard) : '';
            const effDc = ownDc || ownerDc;

            let totalRank = 0;
            let ok = true;
            for (const spec of ancs) {
              if (spec.isTableLike && effDc && effDc !== spec.padCode && effDc !== spec.rawCode) {
                ok = false;
                break;
              }
              let r = -1;
              if (spec.isTableLike) {
                if (ownDc && (ownDc === spec.padCode || ownDc === spec.rawCode)) {
                  r = 0;
                } else if (
                  hasTok(tClean, `ban ${spec.padCode}`) ||
                  hasTok(tClean, `ban ${spec.rawCode}`) ||
                  hasTok(tClean, `table ${spec.padCode}`) ||
                  hasTok(tClean, `table ${spec.rawCode}`)
                ) {
                  r = 1;
                } else if (effDc && (effDc === spec.padCode || effDc === spec.rawCode)) {
                  r = 1;
                } else if (hasTok(tClean, spec.padCode)) {
                  r = 2;
                } else if (spec.rawCode !== spec.padCode && hasTok(tClean, spec.rawCode)) {
                  r = 3;
                }
              } else if (hasTok(tFull, spec.syn)) {
                r = 1;
              } else if (tFull.includes(spec.syn)) {
                r = 2;
              }

              if (r < 0) {
                ok = false;
                break;
              }
              totalRank += r;
            }
            if (!ok) continue;

            const hasMatchingControl = [...el.querySelectorAll(sel)].some(
              (btn) => isVis(btn) && !btn.disabled && scoreControl(btn) < Infinity
            );
            if (!hasMatchingControl) continue;

            const isSemantic = el.matches(
              'tr, li, article, [data-code], [data-table], [data-table-code], [data-id], [data-order-id]'
            )
              ? 0
              : 1;
            scoredContainers.push({
              el,
              totalRank,
              isSemantic,
              textLen: rawText.length,
            });
          }

          scoredContainers.sort(
            (a, b) =>
              a.totalRank - b.totalRank ||
              a.textLen - b.textLen ||
              a.isSemantic - b.isSemantic
          );
          if (scoredContainers.length === 0) return null;
          searchRoots = [scoredContainers[0].el];
        } else if (modalFirst) {
          const openModals = [
            ...document.querySelectorAll(
              'dialog[open], [role="dialog"], [aria-modal="true"], .modal.open, .modal.show, .modal.active'
            ),
          ].filter(isVis);
          if (openModals.length > 0) {
            searchRoots = [openModals[openModals.length - 1], document.body];
          }
        }

        for (const root of searchRoots) {
          const candidates = [];
          if (root.matches && root.matches(sel) && isVis(root) && !root.disabled) {
            candidates.push(root);
          }
          for (const el of root.querySelectorAll(sel)) {
            if (isVis(el) && !el.disabled) candidates.push(el);
          }

          let best = null;
          let bestScore = Infinity;
          for (const el of candidates) {
            const sc = scoreControl(el);
            if (sc < bestScore) {
              bestScore = sc;
              best = el;
            }
          }
          if (best) {
            best.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            best.click();
            return (getRawText(best) || '').trim();
          }
        }
        return null;
      },
      selector,
      synSpecs,
      ancSpecs,
      preferModal
    );

    if (clicked !== null) return clicked;
    await sleep(120);
  }
  const synLabels = synSpecs.map((s) => s.syn).join(' | ');
  const ancLabels = ancSpecs.map((a) => a.syn).join(', ');
  throw new Error(
    `clickByText timeout: could not find visible enabled control matching [${synLabels}]` +
      (ancLabels ? ` inside container [${ancLabels}]` : '')
  );
}

/**
 * Confirm any custom HTML <dialog open> / modal prompt if one appeared after an action.
 */
async function confirmModalIfOpen(
  page,
  confirmSynonyms = ['Xác nhận', 'Đồng ý', 'Xoá', 'Huỷ đơn', 'Huỷ món', 'Tiếp tục', 'OK']
) {
  await sleep(150);
  const specs = (Array.isArray(confirmSynonyms) ? confirmSynonyms : [confirmSynonyms])
    .map(buildLocatorSpec)
    .filter(Boolean);
  if (specs.length === 0) return false;

  return page.evaluate((targets) => {
    const f = (s) =>
      String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[đĐ]/g, 'd')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
    const hasTok = (hay, needle) => Boolean(needle) && (` ${hay} `).includes(` ${needle} `);
    const isVis = (el) => {
      if (!el || el.hidden || el.closest('[hidden]')) return false;
      const dlg = el.closest('dialog');
      if (dlg && !dlg.open) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const getBtnSyn = (b) => {
      const raw = String(
        b.innerText || b.textContent || b.value || b.getAttribute('aria-label') || b.title || ''
      ).trim();
      if (raw === '✕' || raw === '×' || raw === '✖') return '__close_x__';
      if (raw === '%' || raw === '％') return '__percent__';
      return f(raw);
    };
    const modals = [
      ...document.querySelectorAll(
        'dialog[open], [role="dialog"], [aria-modal="true"], .modal.open, .modal.show, .modal.active'
      ),
    ].filter(isVis);
    if (!modals.length) return false;
    const modal = modals[modals.length - 1];
    const btns = [...modal.querySelectorAll('button, [role="button"], input[type="submit"]')].filter(
      (b) => isVis(b) && !b.disabled
    );
    let best = null;
    let bestScore = Infinity;
    for (const b of btns) {
      const lbl = getBtnSyn(b);
      if (!lbl) continue;
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i].syn;
        if (!t) continue;
        if (lbl === t) {
          const sc = i * 1000;
          if (sc < bestScore) {
            bestScore = sc;
            best = b;
          }
        } else if (t !== '__close_x__' && hasTok(lbl, t)) {
          const sc = i * 1000 + 150 + Math.min(90, lbl.length);
          if (sc < bestScore) {
            bestScore = sc;
            best = b;
          }
        }
      }
    }
    if (best) {
      best.click();
      return true;
    }
    return false;
  }, specs);
}

/**
 * Check whether an input matching fieldHints is already visible (inline form),
 * strictly excluding search/filter inputs unless fieldHints.isSearch === true;
 * if not visible yet, click triggerSynonyms to open the modal/drawer form first.
 */
async function openFormIfCollapsed(page, triggerSynonyms, fieldHints) {
  const {
    labels = [],
    names = [],
    isSearch = false,
  } = typeof fieldHints === 'string' || Array.isArray(fieldHints)
    ? { labels: Array.isArray(fieldHints) ? fieldHints : [fieldHints], names: [], isSearch: false }
    : fieldHints || {};
  const foldedLabels = labels.map(foldAlnum).filter(Boolean);
  const foldedNames = names.map((n) => String(n).toLowerCase().trim()).filter(Boolean);

  const alreadyVisible = await page.evaluate(
    (fLabels, fNames, wantSearch) => {
      const FORM_CTRL_SEL =
        'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]), textarea, select';
      const f = (s) =>
        String(s || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[đĐ]/g, 'd')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();
      const hasTok = (hay, needle) => Boolean(needle) && (` ${hay} `).includes(` ${needle} `);
      const isVis = (el) => {
        if (!el || el.hidden || el.closest('[hidden]')) return false;
        const dlg = el.closest('dialog');
        if (dlg && !dlg.open) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        return r.width > 1 && r.height > 1;
      };
      const isSearchField = (el) => {
        if (el.tagName !== 'INPUT') return false;
        const tp = (el.getAttribute('type') || '').toLowerCase();
        const rl = (el.getAttribute('role') || '').toLowerCase();
        if (tp === 'search' || rl === 'searchbox') return true;
        const nm = f(el.name || '');
        const id = f(el.id || '');
        const ph = f(el.getAttribute('placeholder') || '');
        const ar = f(el.getAttribute('aria-label') || '');
        const searchKeyRe = /^(?:q|search|filter|keyword|query|tim|tim kiem|loc)\b|\b(?:search|filter|tim kiem)$/;
        const searchTextRe = /^(?:tim\b|tim kiem\b|search\b|filter\b|loc\b)/;
        return (
          searchKeyRe.test(nm) ||
          searchKeyRe.test(id) ||
          searchTextRe.test(ph) ||
          searchTextRe.test(ar)
        );
      };
      const getFieldLabels = (el) => {
        const chunks = [
          el.getAttribute('aria-label'),
          el.getAttribute('placeholder'),
          el.getAttribute('title'),
        ];
        if (el.id) {
          try {
            const expLbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
            if (expLbl) chunks.push(expLbl.innerText || expLbl.textContent);
          } catch {}
        }
        if (el.labels && el.labels.length) {
          for (const l of el.labels) chunks.push(l.innerText || l.textContent);
        }
        const wrapLbl = el.closest('label');
        if (wrapLbl) {
          const cl = wrapLbl.cloneNode(true);
          for (const sub of cl.querySelectorAll('select, textarea, input')) sub.remove();
          chunks.push(cl.textContent);
        }
        const prev = el.previousElementSibling;
        if (prev && prev.matches('label, .label, .field-label, .legend, span, dt, th')) {
          chunks.push(prev.innerText || prev.textContent);
        }
        if (el.parentElement && el.parentElement.querySelectorAll(FORM_CTRL_SEL).length <= 1) {
          const pLbl = el.parentElement.querySelector('label, .label, .field-label, .legend, span');
          if (pLbl && !pLbl.contains(el)) chunks.push(pLbl.innerText || pLbl.textContent);
          const pPrev = el.parentElement.previousElementSibling;
          if (pPrev && pPrev.matches('label, .label, .field-label, .legend, dt, th')) {
            chunks.push(pPrev.innerText || pPrev.textContent);
          }
        }
        const td = el.closest('td');
        if (td && td.querySelectorAll(FORM_CTRL_SEL).length <= 1 && td.previousElementSibling) {
          chunks.push(td.previousElementSibling.innerText || td.previousElementSibling.textContent);
        }
        return chunks.map(f).filter(Boolean);
      };

      const fields = [...document.querySelectorAll(FORM_CTRL_SEL)].filter(
        (el) => isVis(el) && (wantSearch ? true : !isSearchField(el))
      );
      for (const nm of fNames) {
        if (
          fields.some(
            (el) =>
              (el.name && el.name.toLowerCase() === nm) ||
              (el.id && el.id.toLowerCase() === nm)
          )
        ) {
          return true;
        }
      }
      for (const lbl of fLabels) {
        if (
          fields.some((el) => {
            const chunks = getFieldLabels(el);
            return chunks.some((c) => c === lbl || hasTok(c, lbl));
          })
        ) {
          return true;
        }
      }
      return false;
    },
    foldedLabels,
    foldedNames,
    Boolean(isSearch)
  );

  if (!alreadyVisible) {
    await clickByText(page, triggerSynonyms, { preferModal: false });
    await sleep(180);
  }
}

/**
 * Resiliently fill an <input>, <textarea>, or <select> located by exact name/id first,
 * associated/sibling <label> text next, and >=4-char partial id/name fallback last.
 * Automatically isolates search bars from data form inputs.
 */
async function fillField(page, hints, value, opts = {}) {
  const parsedHints =
    typeof hints === 'string' || Array.isArray(hints)
      ? { labels: Array.isArray(hints) ? hints : [hints], names: [], scopeSelector: null, isSearch: false }
      : hints || {};
  const {
    labels = [],
    names = [],
    scopeSelector = null,
    isSearch: hintIsSearch = false,
  } = parsedHints;

  const foldedLabels = labels.map(foldAlnum).filter(Boolean);
  const foldedNames = names.map((n) => String(n).toLowerCase().trim()).filter(Boolean);
  const wantSearch = Boolean(
    opts.isSearch ||
      hintIsSearch ||
      foldedLabels.some((l) => /^tim\b/.test(l) || l.includes('tim kiem') || l.includes('search')) ||
      foldedNames.some((n) => n === 'q' || n.includes('search') || n.includes('filter'))
  );
  const timeout = opts.timeout || 5000;

  const start = Date.now();
  while (Date.now() - start < timeout) {
    const ok = await page.evaluate(
      (fLabels, fNames, val, scopeSel, isSearchMode) => {
        const FORM_CTRL_SEL =
          'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]), textarea, select';
        const f = (s) =>
          String(s || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[đĐ]/g, 'd')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .trim();
        const hasTok = (hay, needle) => Boolean(needle) && (` ${hay} `).includes(` ${needle} `);
        const isVis = (el) => {
          if (!el || el.hidden || el.closest('[hidden]')) return false;
          const dlg = el.closest('dialog');
          if (dlg && !dlg.open) return false;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') return false;
          const r = el.getBoundingClientRect();
          return r.width > 1 && r.height > 1;
        };
        const isSearchField = (el) => {
          if (el.tagName !== 'INPUT') return false;
          const tp = (el.getAttribute('type') || '').toLowerCase();
          const rl = (el.getAttribute('role') || '').toLowerCase();
          if (tp === 'search' || rl === 'searchbox') return true;
          const nm = f(el.name || '');
          const id = f(el.id || '');
          const ph = f(el.getAttribute('placeholder') || '');
          const ar = f(el.getAttribute('aria-label') || '');
          const searchKeyRe = /^(?:q|search|filter|keyword|query|tim|tim kiem|loc)\b|\b(?:search|filter|tim kiem)$/;
          const searchTextRe = /^(?:tim\b|tim kiem\b|search\b|filter\b|loc\b)/;
          return (
            searchKeyRe.test(nm) ||
            searchKeyRe.test(id) ||
            searchTextRe.test(ph) ||
            searchTextRe.test(ar)
          );
        };
        const getFieldLabels = (el) => {
          const chunks = [
            el.getAttribute('aria-label'),
            el.getAttribute('placeholder'),
            el.getAttribute('title'),
          ];
          if (el.id) {
            try {
              const expLbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
              if (expLbl) chunks.push(expLbl.innerText || expLbl.textContent);
            } catch {}
          }
          if (el.labels && el.labels.length) {
            for (const l of el.labels) chunks.push(l.innerText || l.textContent);
          }
          const wrapLbl = el.closest('label');
          if (wrapLbl) {
            const cl = wrapLbl.cloneNode(true);
            for (const sub of cl.querySelectorAll('select, textarea, input')) sub.remove();
            chunks.push(cl.textContent);
          }
          const prev = el.previousElementSibling;
          if (prev && prev.matches('label, .label, .field-label, .legend, span, dt, th')) {
            chunks.push(prev.innerText || prev.textContent);
          }
          if (el.parentElement && el.parentElement.querySelectorAll(FORM_CTRL_SEL).length <= 1) {
            const pLbl = el.parentElement.querySelector('label, .label, .field-label, .legend, span');
            if (pLbl && !pLbl.contains(el)) chunks.push(pLbl.innerText || pLbl.textContent);
            const pPrev = el.parentElement.previousElementSibling;
            if (pPrev && pPrev.matches('label, .label, .field-label, .legend, dt, th')) {
              chunks.push(pPrev.innerText || pPrev.textContent);
            }
          }
          const td = el.closest('td');
          if (td && td.querySelectorAll(FORM_CTRL_SEL).length <= 1 && td.previousElementSibling) {
            chunks.push(td.previousElementSibling.innerText || td.previousElementSibling.textContent);
          }
          return chunks.map(f).filter(Boolean);
        };
        const setVal = (el, v) => {
          el.focus();
          if (el.tagName === 'SELECT') {
            const targetFold = f(v);
            const opt = [...el.options].find(
              (o) =>
                o.value === String(v) ||
                f(o.textContent) === targetFold ||
                (targetFold && f(o.textContent).includes(targetFold))
            );
            if (opt) el.value = opt.value;
            else el.value = String(v);
          } else {
            const proto =
              el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const desc = Object.getOwnPropertyDescriptor(proto, 'value');
            if (desc && desc.set) desc.set.call(el, String(v));
            else el.value = String(v);
          }
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };

        const matchInPool = (pool) => {
          if (!pool.length) return null;
          // 1. Exact name / id match
          for (const nm of fNames) {
            const hit = pool.find(
              (el) =>
                (el.name && el.name.toLowerCase() === nm) ||
                (el.id && el.id.toLowerCase() === nm)
            );
            if (hit) return hit;
          }
          // 2a. Exact associated/sibling label, aria-label, or placeholder match
          for (const lbl of fLabels) {
            const hit = pool.find((el) => getFieldLabels(el).some((c) => c === lbl));
            if (hit) return hit;
          }
          // 2b. Token / phrase match in associated/sibling label, aria-label, or placeholder
          for (const lbl of fLabels) {
            const hit = pool.find((el) =>
              getFieldLabels(el).some((c) => hasTok(c, lbl) || c.includes(lbl))
            );
            if (hit) return hit;
          }
          // 3. Partial id / name match strictly restricted to >= 4 chars (never single-letter 'q'!)
          for (const nm of fNames) {
            if (nm.length < 4) continue;
            const hit = pool.find(
              (el) =>
                (el.id && el.id.toLowerCase().includes(nm)) ||
                (el.name && el.name.toLowerCase().includes(nm))
            );
            if (hit) return hit;
          }
          return null;
        };

        const roots = [];
        if (scopeSel) {
          const s = document.querySelector(scopeSel);
          if (s) roots.push(s);
        } else {
          const modals = [
            ...document.querySelectorAll(
              'dialog[open], [role="dialog"], [aria-modal="true"], .modal.open, .modal.show, .modal.active'
            ),
          ].filter(isVis);
          if (modals.length) roots.push(modals[modals.length - 1]);
          roots.push(document.body);
        }

        for (const root of roots) {
          const allVis = [...root.querySelectorAll(FORM_CTRL_SEL)].filter(
            (el) => isVis(el) && !el.disabled && !el.readOnly
          );
          if (isSearchMode) {
            const searchOnly = allVis.filter(isSearchField);
            const hit1 = matchInPool(searchOnly);
            if (hit1) {
              setVal(hit1, val);
              return true;
            }
            const nonUrlInputs = allVis.filter((el) => {
              const meta = `${el.id || ''} ${el.name || ''} ${el.getAttribute('type') || ''}`.toLowerCase();
              return el.tagName === 'INPUT' && !meta.includes('base_url') && !meta.includes('base-url') && !meta.includes('baseurl') && meta !== 'url';
            });
            const hit2 = matchInPool(nonUrlInputs);
            if (hit2) {
              setVal(hit2, val);
              return true;
            }
          } else {
            const nonSearch = allVis.filter((el) => !isSearchField(el));
            const hit = matchInPool(nonSearch);
            if (hit) {
              setVal(hit, val);
              return true;
            }
          }
        }
        return false;
      },
      foldedLabels,
      foldedNames,
      value,
      scopeSelector,
      wantSearch
    );
    if (ok) return true;
    await sleep(120);
  }
  throw new Error(
    `fillField could not find visible input matching labels=[${labels}] names=[${names}]`
  );
}

/**
 * Resiliently toggle a dish's stock status in Admin UI whether implemented as:
 * - a 1-click button / switch ([role="switch"], button showing Còn hàng / Hết món / Báo hết / Mở bán),
 * - an <input type="checkbox"> switch (checked or label-wrapped), or
 * - a <select> dropdown.
 */
async function toggleDishStockInAdmin(page, dishAnchors, targetAvailable = null) {
  const anchors = (Array.isArray(dishAnchors) ? dishAnchors : [dishAnchors])
    .map(foldAlnum)
    .filter(Boolean);
  const toggled = await page.evaluate(
    (ancs, desiredAvail) => {
      const f = (s) =>
        String(s || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[đĐ]/g, 'd')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();
      const hasTok = (hay, needle) => Boolean(needle) && (` ${hay} `).includes(` ${needle} `);
      const isVis = (el) => {
        if (!el || el.hidden || el.closest('[hidden]')) return false;
        const dlg = el.closest('dialog');
        if (dlg && !dlg.open) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        return r.width > 1 && r.height > 1;
      };

      const stockSyns = [
        'con hang',
        'het mon',
        'ban het',
        'het hang',
        'tam ngung',
        'dang ban',
        'bao het',
        'mo ban',
        'ton kho',
      ];

      const containers = [...document.querySelectorAll('tr, li, article, [data-id], div')].filter(
        (el) => {
          if (!isVis(el)) return false;
          const t = f(el.innerText || el.textContent || '');
          if (!ancs.every((a) => hasTok(t, a))) return false;
          const hasCheckbox = el.querySelector('input[type="checkbox"]') !== null;
          const hasSelect = [...el.querySelectorAll('select')].some(
            (sel) =>
              isVis(sel) &&
              [...sel.options].some((o) =>
                stockSyns.some((s) => hasTok(f(o.textContent || ''), s))
              )
          );
          const hasSwitch = [
            ...el.querySelectorAll('button, [role="switch"], [role="button"], label'),
          ].some(
            (b) =>
              isVis(b) &&
              (b.getAttribute('role') === 'switch' ||
                stockSyns.some((s) =>
                  hasTok(
                    f(b.innerText || b.textContent || b.getAttribute('aria-label') || b.title || ''),
                    s
                  )
                ))
          );
          return hasCheckbox || hasSwitch || hasSelect;
        }
      );
      containers.sort((a, b) => {
        const aCbs = a.querySelectorAll('input[type="checkbox"]').length;
        const bCbs = b.querySelectorAll('input[type="checkbox"]').length;
        const aSingle = aCbs <= 1 ? 0 : 1;
        const bSingle = bCbs <= 1 ? 0 : 1;
        return (
          aSingle - bSingle ||
          (a.innerText || '').length - (b.innerText || '').length
        );
      });
      if (!containers.length) return false;

      const row = containers[0];
      const hasDesired = desiredAvail === true || desiredAvail === false;

      const detectRowAttrAvail = (el) => {
        const rawAttr =
          el.getAttribute('data-available') ??
          el.getAttribute('data-in-stock') ??
          el.getAttribute('data-stock');
        if (rawAttr === '1' || rawAttr === 'true') return true;
        if (rawAttr === '0' || rawAttr === 'false') return false;
        if (
          el.classList.contains('sold-out') ||
          el.classList.contains('out-of-stock') ||
          el.classList.contains('is-sold-out')
        ) {
          return false;
        }
        return null;
      };

      // 1. Check button / [role="switch"] with explicit stock text or switch role
      const btns = [...row.querySelectorAll('button, [role="switch"], [role="button"]')].filter(
        (b) => isVis(b) && !b.disabled
      );
      const stockBtn = btns.find((b) => {
        if (b.getAttribute('role') === 'switch') return true;
        const lbl = f(
          b.innerText || b.textContent || b.getAttribute('aria-label') || b.title || ''
        );
        return stockSyns.some((s) => hasTok(lbl, s));
      });
      if (stockBtn) {
        if (hasDesired) {
          let currentAvail = detectRowAttrAvail(stockBtn);
          if (currentAvail === null) {
            const ariaChecked = stockBtn.getAttribute('aria-checked');
            if (ariaChecked === 'true') currentAvail = true;
            else if (ariaChecked === 'false') currentAvail = false;
          }
          if (currentAvail === null) {
            const btnLbl = f(
              stockBtn.innerText ||
                stockBtn.textContent ||
                stockBtn.getAttribute('aria-label') ||
                stockBtn.title ||
                ''
            );
            if (hasTok(btnLbl, 'bao het')) {
              currentAvail = true;
            } else if (hasTok(btnLbl, 'mo ban')) {
              currentAvail = false;
            } else if (hasTok(btnLbl, 'con hang') || hasTok(btnLbl, 'dang ban')) {
              currentAvail = true;
            } else if (
              hasTok(btnLbl, 'het mon') ||
              hasTok(btnLbl, 'ban het') ||
              hasTok(btnLbl, 'het hang') ||
              hasTok(btnLbl, 'tam ngung')
            ) {
              currentAvail = false;
            }
          }
          if (currentAvail === null && stockBtn.getAttribute('role') === 'switch') {
            const ariaPressed = stockBtn.getAttribute('aria-pressed');
            if (ariaPressed === 'true') currentAvail = true;
            else if (ariaPressed === 'false') currentAvail = false;
          }
          if (currentAvail === null) {
            currentAvail = detectRowAttrAvail(row);
          }
          if (currentAvail === desiredAvail) {
            return true;
          }
        }
        stockBtn.scrollIntoView({ block: 'center', behavior: 'instant' });
        stockBtn.click();
        return true;
      }

      // 2. Check checkbox / label-wrapped toggle switch
      const cb = row.querySelector('input[type="checkbox"]');
      if (cb) {
        if (hasDesired) {
          const rowAttr = detectRowAttrAvail(row);
          const currentAvail = rowAttr !== null ? rowAttr : Boolean(cb.checked);
          if (currentAvail === desiredAvail) {
            return true;
          }
        }
        const lbl =
          cb.closest('label') || (cb.id ? row.querySelector(`label[for="${cb.id}"]`) : null);
        if (lbl && isVis(lbl)) {
          lbl.click();
        } else {
          cb.click();
        }
        return true;
      }

      // 3. Check <select> stock dropdown if used
      const sel = [...row.querySelectorAll('select')].find(
        (s) =>
          isVis(s) &&
          !s.disabled &&
          [...s.options].some((o) => stockSyns.some((syn) => hasTok(f(o.textContent || ''), syn)))
      );
      if (sel) {
        const wantAvail = hasDesired
          ? desiredAvail
          : !['1', 'true', 'available'].includes(String(sel.value).toLowerCase()) &&
            !hasTok(f(sel.options[sel.selectedIndex]?.textContent || ''), 'con hang');
        const targetOpt = [...sel.options].find((o) => {
          const ov = String(o.value).toLowerCase();
          const ot = f(o.textContent || '');
          return wantAvail
            ? ov === '1' || ov === 'true' || hasTok(ot, 'con hang') || hasTok(ot, 'dang ban')
            : ov === '0' || ov === 'false' || hasTok(ot, 'het mon') || hasTok(ot, 'ban het');
        });
        if (targetOpt) {
          if (sel.value !== targetOpt.value) {
            sel.value = targetOpt.value;
            sel.dispatchEvent(new Event('input', { bubbles: true }));
            sel.dispatchEvent(new Event('change', { bubbles: true }));
          }
          return true;
        }
      }

      return false;
    },
    anchors,
    targetAvailable
  );

  if (!toggled) {
    throw new Error(`toggleDishStockInAdmin: could not find stock control for [${dishAnchors}]`);
  }
}

/**
 * Resiliently apply a discount (% or VND) in POS UI across chip, inline-input, select, or modal designs,
 * strictly excluding VAT / Tax (0/8/10%) and Service Charge (0/5%) controls.
 */
async function applyPosDiscountInUi(page, { type = 'percent', value = 10 } = {}) {
  const applied = await page.evaluate(
    (dType, dVal) => {
      const f = (s) =>
        String(s || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[đĐ]/g, 'd')
          .toLowerCase()
          .replace(/\s+/g, ' ')
          .trim();
      const fAlnum = (s) => f(s).replace(/[^a-z0-9]+/g, ' ').trim();
      const hasTok = (hay, needle) => Boolean(needle) && (` ${hay} `).includes(` ${needle} `);
      const isVis = (el) => {
        if (!el || el.hidden || el.closest('[hidden]')) return false;
        const dlg = el.closest('dialog');
        if (dlg && !dlg.open) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        return r.width > 1 && r.height > 1;
      };
      const setInput = (el, v) => {
        el.focus();
        const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        if (desc && desc.set) desc.set.call(el, String(v));
        else el.value = String(v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
      };

      const DISC_KWS = [
        'giam gia',
        'giam',
        'chiet khau',
        'khuyen mai',
        'uu dai',
        'discount',
        'voucher',
        'coupon',
      ];
      const TAX_SVC_KWS = [
        'vat',
        'thue',
        'tax',
        'phi phuc vu',
        'phuc vu',
        'dich vu',
        'service',
      ];
      const hasAnyKw = (txt, kws) => kws.some((k) => hasTok(txt, k));

      // Classify control's local pricing row/group as 'discount', 'tax_service', or 'unknown'
      const classifyPricingGroup = (el) => {
        const ownMeta = fAlnum(
          [
            el.name,
            el.id,
            el.className,
            el.getAttribute('aria-label'),
            el.getAttribute('placeholder'),
            el.getAttribute('data-role'),
            el.getAttribute('data-type'),
            el.getAttribute('data-field'),
          ].join(' ')
        );
        if (hasAnyKw(ownMeta, TAX_SVC_KWS) && !hasAnyKw(ownMeta, DISC_KWS)) {
          return { kind: 'tax_service', container: el.parentElement };
        }
        if (hasAnyKw(ownMeta, DISC_KWS) && !hasAnyKw(ownMeta, TAX_SVC_KWS)) {
          return { kind: 'discount', container: el.parentElement };
        }

        let cur = el.parentElement;
        for (let depth = 0; depth < 5 && cur && cur !== document.body; depth++) {
          const txt = fAlnum(
            `${cur.id || ''} ${cur.className || ''} ${cur.innerText || cur.textContent || ''}`
          );
          const hasDisc = hasAnyKw(txt, DISC_KWS);
          const hasTax = hasAnyKw(txt, TAX_SVC_KWS);
          if (hasDisc && hasTax) {
            // Reached outer bill summary wrapping multiple pricing rows — stop!
            break;
          }
          if (hasTax) return { kind: 'tax_service', container: cur };
          if (hasDisc) return { kind: 'discount', container: cur };
          cur = cur.parentElement;
        }
        return { kind: 'unknown', container: el.parentElement };
      };

      const clickApplyInside = (container) => {
        if (!container) return;
        const applyBtn = [...container.querySelectorAll('button, [role="button"]')].find((b) => {
          if (!isVis(b) || b.disabled) return false;
          const lbl = fAlnum(b.innerText || b.textContent || '');
          return lbl === 'ap dung' || lbl === 'cap nhat' || lbl === 'luu giam gia';
        });
        if (applyBtn) applyBtn.click();
      };

      // 1. Check if there is a quick chip like "10%" strictly scoped inside a discount group (NEVER VAT 10%!)
      if (dType === 'percent') {
        const scopedChip = [
          ...document.querySelectorAll('button, [role="button"], [role="radio"], .chip'),
        ].find((b) => {
          if (!isVis(b) || b.disabled) return false;
          const rawTxt = f(b.innerText || b.textContent || '');
          const isPctChip =
            rawTxt === `${dVal}%` ||
            rawTxt === `-${dVal}%` ||
            rawTxt === `giam ${dVal}%`;
          if (!isPctChip) return false;
          const grp = classifyPricingGroup(b);
          return grp.kind === 'discount';
        });
        if (scopedChip) {
          scopedChip.click();
          return 'chip';
        }
      }

      // 2. Select discount type via <select> or toggle button ('%' vs 'VNĐ'/'đ'), excluding VAT/service
      const selects = [...document.querySelectorAll('select')].filter(isVis);
      const discSelect = selects.find((sel) => {
        const grp = classifyPricingGroup(sel);
        if (grp.kind === 'tax_service') return false;
        if (grp.kind === 'discount') return true;
        const optTexts = [...sel.options].map((o) => f(o.textContent || '')).join(' | ');
        const hasPctOpt = [...sel.options].some(
          (o) => o.value === 'percent' || (o.textContent || '').trim() === '%'
        );
        const hasAmtOpt = [...sel.options].some(
          (o) => o.value === 'amount' || /vnd|vnđ|đ|tien/i.test(f(o.textContent || ''))
        );
        return hasPctOpt && hasAmtOpt && !optTexts.includes('8%');
      });

      if (discSelect) {
        const wantOpt = [...discSelect.options].find((o) =>
          dType === 'percent'
            ? o.value === 'percent' || (o.textContent || '').includes('%')
            : o.value === 'amount' || /vnd|đ|d|tien/i.test(f(o.textContent || ''))
        );
        if (wantOpt) {
          discSelect.value = wantOpt.value;
          discSelect.dispatchEvent(new Event('input', { bubbles: true }));
          discSelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } else {
        const modeBtns = [
          ...document.querySelectorAll('button, [role="button"], [role="radio"]'),
        ].filter((b) => {
          if (!isVis(b) || b.disabled) return false;
          const grp = classifyPricingGroup(b);
          return grp.kind !== 'tax_service';
        });
        // Prefer mode buttons explicitly inside a discount group first
        modeBtns.sort((a, b) => {
          const ga = classifyPricingGroup(a).kind === 'discount' ? 0 : 1;
          const gb = classifyPricingGroup(b).kind === 'discount' ? 0 : 1;
          return ga - gb;
        });
        const wantBtn = modeBtns.find((b) => {
          const txt = (b.innerText || b.textContent || '').trim();
          return dType === 'percent'
            ? txt === '%' || fAlnum(txt) === 'phan tram'
            : /^(vnd|vnđ|d|đ|tien mat|so tien)$/i.test(f(txt));
        });
        if (wantBtn) wantBtn.click();
      }

      // 3. Fill discount numeric input (strictly inside discount group, never VAT/service/cash_tendered)
      const inputs = [
        ...document.querySelectorAll('input[type="number"], input[type="text"], input:not([type])'),
      ].filter(isVis);
      const discInput = inputs.find((inp) => {
        const grp = classifyPricingGroup(inp);
        return grp.kind === 'discount';
      });
      if (discInput) {
        const grp = classifyPricingGroup(discInput);
        setInput(discInput, dVal);
        clickApplyInside(grp.container);
        return 'input';
      }
      return null;
    },
    type,
    value
  );

  if (!applied) {
    // Fallback when discount is behind a collapsed "Giảm giá" modal/popover button
    await clickByText(page, ['Giảm giá', 'Khuyến mãi', 'Chiết khấu']);
    await sleep(150);
    if (type === 'percent') {
      try {
        await clickByText(page, [`${value}%`, '%'], { timeout: 1200 });
      } catch {}
    } else {
      try {
        await clickByText(page, ['VNĐ', 'Số tiền', 'đ'], { timeout: 1200 });
      } catch {}
    }
    try {
      await fillField(
        page,
        { labels: ['Giảm giá', 'Mức giảm', 'Giá trị'], names: ['discount', 'discount_value'] },
        String(value),
        { timeout: 2000 }
      );
    } catch {}
    await confirmModalIfOpen(page, ['Áp dụng', 'Lưu', 'Xác nhận', 'Đồng ý']);
  }
}

/**
 * Resiliently click/add a dish inside POS add-item menu panel/drawer, requiring candidate cards
 * to either be an interactive control (<button>, [role="button"]), contain an interactive add
 * button, or carry [data-id]/[onclick] without child buttons — never clicking an inert leaf title <div>.
 */
async function addDishInPosUi(posPage, dishName) {
  const dishFold = foldAlnum(dishName);
  const visibleAlready = await posPage.evaluate((target) => {
    const f = (s) =>
      String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[đĐ]/g, 'd')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
    const hasTok = (hay, needle) => Boolean(needle) && (` ${hay} `).includes(` ${needle} `);
    const isVis = (el) => {
      if (!el || el.hidden || el.closest('[hidden]')) return false;
      const dlg = el.closest('dialog');
      if (dlg && !dlg.open) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    return [...document.querySelectorAll('button, article, li, [data-id], [role="button"], div')].some(
      (el) =>
        isVis(el) &&
        hasTok(f(el.innerText || el.textContent || ''), target) &&
        (el.matches('button, [role="button"]') ||
          el.hasAttribute('data-id') ||
          el.querySelector('button, [role="button"], [data-act="+"]') !== null)
    );
  }, dishFold);

  if (!visibleAlready) {
    try {
      await clickByText(posPage, ['Thêm món', '+ Thêm món', 'Thực đơn'], { timeout: 2500 });
      await sleep(180);
    } catch {}
  }

  const added = await posPage.evaluate((target) => {
    const f = (s) =>
      String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[đĐ]/g, 'd')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
    const hasTok = (hay, needle) => Boolean(needle) && (` ${hay} `).includes(` ${needle} `);
    const isVis = (el) => {
      if (!el || el.hidden || el.closest('[hidden]')) return false;
      const dlg = el.closest('dialog');
      if (dlg && !dlg.open) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };

    const findAddBtnIn = (el) =>
      [...el.querySelectorAll('button, [role="button"], [data-act="+"]')].find((b) => {
        if (!isVis(b) || b.disabled) return false;
        const raw = (b.innerText || b.textContent || b.getAttribute('aria-label') || '').trim();
        const fl = f(raw);
        return (
          raw === '+' ||
          raw === '＋' ||
          b.getAttribute('data-act') === '+' ||
          fl === 'them' ||
          hasTok(fl, 'them') ||
          hasTok(fl, 'add')
        );
      });

    const scored = [];
    const nodes = document.querySelectorAll(
      'button, article, li, [data-id], [data-item-id], [data-dish-id], [role="button"], div'
    );

    for (const el of nodes) {
      if (!isVis(el)) continue;
      const rawText = el.innerText || el.textContent || '';
      const txt = f(rawText);
      if (!hasTok(txt, target)) continue;

      const isSelfInteractive = el.matches('button, [role="button"], a') && !el.disabled;
      const innerAdd = isSelfInteractive ? null : findAddBtnIn(el);
      const allInnerBtns = isSelfInteractive
        ? []
        : [...el.querySelectorAll('button, [role="button"], [data-act="+"]')].filter(
            (b) => isVis(b) && !b.disabled
          );
      const hasCardActionAttr =
        el.hasAttribute('data-id') ||
        el.hasAttribute('data-item-id') ||
        el.hasAttribute('data-dish-id') ||
        el.hasAttribute('onclick');

      // Exclude inert leaf elements (like <div class="dish-title">Phở gà ta</div>)!
      if (!isSelfInteractive && !innerAdd && allInnerBtns.length === 0 && !hasCardActionAttr) {
        continue;
      }

      // Avoid matching existing bill line items (which have '-', 'Huỷ', 'Xoá') when a menu card exists
      const hasMinusOrVoid = [...el.querySelectorAll('button, [role="button"], [data-act="-"]')].some(
        (b) => {
          if (!isVis(b)) return false;
          const raw = (b.innerText || b.textContent || '').trim();
          const fl = f(raw);
          return (
            raw === '-' ||
            raw === '−' ||
            b.getAttribute('data-act') === '-' ||
            hasTok(fl, 'huy') ||
            hasTok(fl, 'xoa')
          );
        }
      );

      // Single-card tier: self-interactive button or card with 1..3 buttons and an innerAdd button
      let tier = 2;
      if (isSelfInteractive) {
        tier = 0;
      } else if (innerAdd && allInnerBtns.length <= 4 && !hasMinusOrVoid) {
        tier = 0;
      } else if (hasCardActionAttr && allInnerBtns.length <= 4 && !hasMinusOrVoid) {
        tier = 1;
      } else if (allInnerBtns.length <= 4 && !hasMinusOrVoid) {
        tier = 1;
      } else if (hasMinusOrVoid) {
        tier = 3;
      }

      scored.push({
        el,
        innerAdd,
        isSelfInteractive,
        tier,
        btnCount: allInnerBtns.length,
        textLen: rawText.length,
      });
    }

    scored.sort(
      (a, b) =>
        a.tier - b.tier ||
        a.textLen - b.textLen ||
        a.btnCount - b.btnCount
    );
    if (!scored.length) return false;

    const best = scored[0];
    if (best.innerAdd) {
      best.innerAdd.scrollIntoView({ block: 'center', behavior: 'instant' });
      best.innerAdd.click();
      return true;
    }
    best.el.scrollIntoView({ block: 'center', behavior: 'instant' });
    best.el.click();
    return true;
  }, dishFold);

  if (!added) {
    await clickByText(posPage, [dishName]);
  }
  await sleep(160);

  // Wave-2 safe staging modal (#dlg-pos-add-item): explicitly confirm staged tray!
  const confirmedStaged = await posPage.evaluate(() => {
    const dlg = document.getElementById('dlg-pos-add-item');
    if (!dlg || !dlg.open) return false;
    const btn = document.getElementById('btn-confirm-add-staged');
    if (btn && !btn.disabled) {
      btn.click();
      return true;
    }
    return false;
  });
  if (confirmedStaged) {
    await posPage.waitForFunction(
      () => {
        const dlg = document.getElementById('dlg-pos-add-item');
        return !dlg || !dlg.open;
      },
      { timeout: 5000, polling: 100 }
    );
  }
  await sleep(220);
}

/**
 * Ensure the requested Admin section ('tables' | 'menu' | 'revenue') is visible on /admin (/quan-tri).
 * Checks explicit tab/nav controls FIRST ([role="tab"], [data-tab], [data-section], nav/aside/tabs buttons)
 * so cross-tab header pills ("34 Còn hàng · 0 Hết món"), Top Dishes ("Phở bò tái" on Doanh thu), or
 * persistent header "Xuất Excel" links never short-circuit tab switching; falls back to tightened
 * content-presence detection ONLY on stacked single-page layouts without matching tab controls.
 */
async function ensureAdminTab(adminPage, section = 'tables') {
  const tabMap = {
    tables: ['Bàn & Mã QR', 'Bàn & QR', 'Quản lý bàn & QR', 'Quản lý bàn', 'Sơ đồ bàn', 'Mã QR', 'Bàn'],
    menu: ['Thực đơn & Tồn kho', 'Thực đơn', 'Quản lý món', 'Món ăn', 'Tồn kho'],
    revenue: ['Doanh thu & Báo cáo', 'Doanh thu', 'Báo cáo doanh thu', 'Báo cáo', 'Thống kê'],
  };
  const attrMap = {
    tables: ['tables', 'table', 'qr', 'tables-qr', 'ban', 'ban-qr'],
    menu: ['menu', 'dishes', 'inventory', 'stock', 'thuc-don', 'ton-kho'],
    revenue: ['revenue', 'analytics', 'reports', 'report', 'stats', 'doanh-thu', 'bao-cao'],
  };
  const syns = tabMap[section] || tabMap.tables;
  const synFolds = syns.map(foldAlnum).filter(Boolean);
  const attrTargets = attrMap[section] || attrMap.tables;

  const tabResult = await adminPage.evaluate(
    (sec, targetSyns, targetAttrs) => {
      const f = (s) =>
        String(s || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[đĐ]/g, 'd')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();
      const hasTok = (hay, needle) => Boolean(needle) && (` ${hay} `).includes(` ${needle} `);
      const isVis = (el) => {
        if (!el || el.hidden || el.closest('[hidden]')) return false;
        const dlg = el.closest('dialog');
        if (dlg && !dlg.open) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.pointerEvents === 'none') {
          return false;
        }
        const r = el.getBoundingClientRect();
        return r.width > 1 && r.height > 1;
      };

      const actionExclusions = [
        'xuat excel',
        'xuat file',
        'tai excel',
        'them ban',
        'tao ban',
        'xoa ban',
        'luu ban',
        'cap nhat ban',
        'them mon',
        'tao mon',
        'xoa mon',
        'in tat ca',
        'in hang loat',
        'in qr',
        'tai qr',
        'tai anh',
        'dat lai',
        'reset',
      ];

      // 1. TAB-CONTROL-FIRST: inspect visible tab/navigation controls before any content heuristic
      const tabSelector = [
        '[role="tab"]',
        '[data-tab]',
        '[data-section]',
        '[data-view]',
        '[data-panel]',
        '.tab',
        '.tab-btn',
        '.nav-tab',
        '.tabs button',
        '.tabs a',
        '[class*="tabs"] button',
        '[class*="tabs"] a',
        'nav button',
        'nav a',
        'aside button',
        'aside a',
        'header button',
        'header a',
      ].join(', ');

      const tabCandidates = [...document.querySelectorAll(tabSelector)].filter(
        (el) => isVis(el) && !el.disabled
      );

      let bestTab = null;
      let bestScore = Infinity;

      for (const el of tabCandidates) {
        const rawLbl =
          el.innerText ||
          el.textContent ||
          el.getAttribute('aria-label') ||
          el.getAttribute('title') ||
          '';
        const lbl = f(rawLbl);
        if (lbl === 'luu' || actionExclusions.some((ex) => hasTok(lbl, ex))) {
          continue;
        }

        const rawAttr = String(
          el.getAttribute('data-tab') ||
            el.getAttribute('data-section') ||
            el.getAttribute('data-view') ||
            el.getAttribute('data-panel') ||
            ''
        )
          .toLowerCase()
          .trim();

        const isDedicatedTabEl = el.matches(
          '[role="tab"], [data-tab], [data-section], [data-view], [data-panel], .tab, .tab-btn, .nav-tab, .tabs button, .tabs a, [class*="tabs"] button, [class*="tabs"] a, nav button, nav a, aside button, aside a'
        );

        let score = Infinity;
        if (rawAttr && targetAttrs.includes(rawAttr)) {
          score = 0;
        } else if (lbl) {
          for (let i = 0; i < targetSyns.length; i++) {
            const s = targetSyns[i];
            if (lbl === s || hasTok(lbl, s)) {
              const sc =
                100 +
                i * 1000 +
                (lbl === s ? 0 : 150) +
                (isDedicatedTabEl ? 0 : 200) +
                Math.min(90, lbl.length);
              if (sc < score) score = sc;
            }
          }
        }

        if (score < bestScore) {
          bestScore = score;
          bestTab = el;
        }
      }

      if (bestTab) {
        const isExplicitlyActive =
          bestTab.getAttribute('aria-selected') === 'true' ||
          bestTab.getAttribute('aria-current') === 'page' ||
          bestTab.getAttribute('aria-current') === 'true' ||
          bestTab.classList.contains('active') ||
          bestTab.classList.contains('is-active') ||
          bestTab.classList.contains('selected') ||
          bestTab.classList.contains('current') ||
          bestTab.classList.contains('on') ||
          bestTab.dataset.active === 'true' ||
          bestTab.dataset.active === '1';

        if (isExplicitlyActive) {
          return 'tab_already_active';
        }
        bestTab.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        bestTab.click();
        return 'tab_clicked';
      }

      // 2. FALLBACK (ONLY when NO matching tab control exists — stacked single-page layout):
      // Tighten content checks to inspect actual section controls (never global body text or header pills)
      if (sec === 'tables') {
        const qrGraphics = [...document.querySelectorAll('svg, canvas, img')].filter((el) => {
          if (!isVis(el)) return false;
          const r = el.getBoundingClientRect();
          return r.width >= 48 && r.height >= 48;
        });
        const hasBaseUrlInput = [...document.querySelectorAll('input')].some((inp) => {
          if (!isVis(inp)) return false;
          const meta = f(
            `${inp.name || ''} ${inp.id || ''} ${inp.placeholder || ''} ${inp.getAttribute('aria-label') || ''}`
          );
          return meta.includes('qr base url') || meta.includes('base url') || meta.includes('baseurl');
        });
        return qrGraphics.length >= 12 || (qrGraphics.length >= 1 && hasBaseUrlInput)
          ? 'content_visible'
          : 'need_fallback_click';
      }
      if (sec === 'menu') {
        const stockWords = ['con hang', 'het mon', 'ban het', 'het hang', 'dang ban', 'bao het', 'mo ban'];
        const hasDishStockRow = [...document.querySelectorAll('tr, li, article, [data-id], div')].some(
          (row) => {
            if (!isVis(row) || row.closest('header, nav')) return false;
            const rt = f(row.innerText || row.textContent || '');
            if (!hasTok(rt, 'pho bo tai')) return false;
            if ((row.innerText || '').length > 400) return false;
            if (row.querySelector('input[type="checkbox"]')) return true;
            return [...row.querySelectorAll('button, [role="switch"], [role="button"]')].some(
              (b) =>
                isVis(b) &&
                (b.getAttribute('role') === 'switch' ||
                  stockWords.some((sw) =>
                    hasTok(
                      f(b.innerText || b.textContent || b.getAttribute('aria-label') || ''),
                      sw
                    )
                  ))
            );
          }
        );
        return hasDishStockRow ? 'content_visible' : 'need_fallback_click';
      }
      if (sec === 'revenue') {
        const periodWords = ['theo ngay', 'theo thang', 'theo nam'];
        const hasPeriodCtrl = [
          ...document.querySelectorAll('button, [role="tab"], [role="button"], select, option, label'),
        ].some((el) => {
          if (el.closest('header, nav')) return false;
          if (el.tagName !== 'OPTION' && !isVis(el)) return false;
          if (el.tagName === 'OPTION' && el.parentElement && !isVis(el.parentElement)) return false;
          const t = f(el.innerText || el.textContent || '');
          return periodWords.some((pw) => hasTok(t, pw));
        });
        return hasPeriodCtrl ? 'content_visible' : 'need_fallback_click';
      }
      return 'need_fallback_click';
    },
    section,
    synFolds,
    attrTargets
  );

  if (tabResult === 'tab_clicked') {
    await sleep(180);
    return true;
  }
  if (tabResult === 'tab_already_active' || tabResult === 'content_visible') {
    return true;
  }

  try {
    await clickByText(adminPage, syns, { preferModal: false, timeout: 2000 });
    await sleep(180);
    return true;
  } catch {
    return false;
  }
}

/**
 * Unified POS Checkout UI helper handling both inline payment panels and collapsed Checkout <dialog>/modals,
 * wrapped inside monitor.allowStatuses([409]) so unserved-item 409 guards never leak unexpected HTTP errors.
 */
async function checkoutInPosUi(
  posPage,
  posMon = null,
  { method = 'cash', cashTendered = null, unservedAction = null } = {}
) {
  const normMethod = String(method || 'cash').toLowerCase();

  const findOrClickPaymentMethod = async (doClick) =>
    posPage.evaluate(
      (m, shouldClick) => {
        const f = (s) =>
          String(s || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[đĐ]/g, 'd')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .trim();
        const hasTok = (hay, needle) => Boolean(needle) && (` ${hay} `).includes(` ${needle} `);
        const isVis = (el) => {
          if (!el || el.hidden || el.closest('[hidden]')) return false;
          const dlg = el.closest('dialog');
          if (dlg && !dlg.open) return false;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden' || cs.pointerEvents === 'none') {
            return false;
          }
          const r = el.getBoundingClientRect();
          return r.width > 1 && r.height > 1;
        };

        const openModals = [
          ...document.querySelectorAll(
            'dialog[open], [role="dialog"], [aria-modal="true"], .modal.open, .modal.show, .modal.active'
          ),
        ].filter(isVis);
        const roots =
          openModals.length > 0 ? [openModals[openModals.length - 1], document.body] : [document.body];

        const matchesMethodText = (rawStr, el) => {
          const rawLower = String(rawStr || '').normalize('NFC').toLowerCase().trim();
          const folded = f(rawStr);
          const dataVal = String(
            el?.getAttribute?.('data-method') ||
              el?.getAttribute?.('data-payment') ||
              el?.getAttribute?.('data-pm') ||
              el?.getAttribute?.('data-pay') ||
              el?.getAttribute?.('data-type') ||
              el?.getAttribute?.('data-val') ||
              el?.value ||
              ''
          )
            .toLowerCase()
            .trim();

          if (m === 'cash') {
            return (
              dataVal === 'cash' ||
              hasTok(folded, 'tien mat') ||
              folded === 'cash'
            );
          }
          if (m === 'transfer') {
            return (
              dataVal === 'transfer' ||
              dataVal === 'bank' ||
              hasTok(folded, 'chuyen khoan') ||
              hasTok(folded, 'vietqr') ||
              hasTok(folded, 'qr ngan hang')
            );
          }
          if (m === 'card') {
            if (dataVal === 'card' || dataVal === 'pos_card' || dataVal === 'pos') return true;
            if (
              hasTok(folded, 'quet the') ||
              hasTok(folded, 'ca the') ||
              hasTok(folded, 'the ngan hang') ||
              hasTok(folded, 'the tin dung') ||
              hasTok(folded, 'the atm') ||
              hasTok(folded, 'thanh toan the')
            ) {
              return true;
            }
            // Distinguish Vietnamese "thẻ" (card, NFC U+1EBB) from "không thể" / "có thể" ("can/cannot")!
            // JS ASCII \b fails next to non-ASCII 'ẻ'; use Unicode letter/number boundaries instead.
            if (
              (/(?:^|[^\p{L}\p{N}])thẻ(?=$|[^\p{L}\p{N}])/iu.test(rawLower) ||
                folded === 'the' ||
                folded === 'card' ||
                hasTok(folded, 'card')) &&
              !hasTok(folded, 'khong the') &&
              !hasTok(folded, 'co the')
            ) {
              return true;
            }
          }
          return false;
        };

        for (const root of roots) {
          // 1. Check <select> payment method dropdown
          const selects = [...root.querySelectorAll('select')].filter((s) => isVis(s) && !s.disabled);
          for (const sel of selects) {
            const hasCashOpt = [...sel.options].some((o) =>
              matchesMethodText(o.textContent || '', o) || o.value === 'cash'
            );
            const hasOtherOpt = [...sel.options].some(
              (o) =>
                o.value === 'transfer' ||
                o.value === 'card' ||
                f(o.textContent || '').includes('chuyen khoan')
            );
            if (!hasCashOpt || !hasOtherOpt) continue;
            const opt = [...sel.options].find((o) => matchesMethodText(o.textContent || '', o));
            if (opt) {
              if (shouldClick) {
                sel.value = opt.value;
                sel.dispatchEvent(new Event('input', { bubbles: true }));
                sel.dispatchEvent(new Event('change', { bubbles: true }));
              }
              return 'select';
            }
          }

          // 2. Check radio inputs (including label-wrapped hidden radios)
          const radios = [...root.querySelectorAll('input[type="radio"]')].filter((r) => !r.disabled);
          for (const rad of radios) {
            const lbl =
              rad.closest('label') ||
              (rad.id ? root.querySelector(`label[for="${CSS.escape(rad.id)}"]`) : null);
            const rawLbl = lbl ? lbl.innerText || lbl.textContent || '' : rad.getAttribute('aria-label') || '';
            if (!matchesMethodText(rawLbl, rad)) continue;
            if (!isVis(rad) && !(lbl && isVis(lbl))) continue;
            if (shouldClick) {
              if (lbl && isVis(lbl)) lbl.click();
              else {
                rad.checked = true;
                rad.click();
              }
              rad.dispatchEvent(new Event('input', { bubbles: true }));
              rad.dispatchEvent(new Event('change', { bubbles: true }));
            }
            return 'radio';
          }

          // 3. Check buttons / tabs / switches / chips / labels
          const ctrls = [
            ...root.querySelectorAll(
              'button, [role="button"], [role="tab"], [role="radio"], .chip, label.chip'
            ),
          ].filter((el) => isVis(el) && !el.disabled);

          let best = null;
          let bestLen = Infinity;
          for (const el of ctrls) {
            const raw =
              el.innerText ||
              el.textContent ||
              el.value ||
              el.getAttribute('aria-label') ||
              el.title ||
              '';
            if (!matchesMethodText(raw, el)) continue;
            if (raw.length < bestLen) {
              bestLen = raw.length;
              best = el;
            }
          }
          if (best) {
            if (shouldClick) {
              best.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
              best.click();
            }
            return 'button';
          }
        }
        return null;
      },
      normMethod,
      doClick
    );

  const tryResolveUnservedPrompt = async () => {
    const cancelSyns = [
      'Huỷ món chưa phục vụ',
      'Huỷ các món chưa phục vụ',
      'Bỏ món chưa phục vụ',
      'Huỷ món chưa làm',
      'Huỷ chưa phục vụ',
      'Huỷ món chưa',
      'Bỏ món chưa',
    ];
    const serveSyns = [
      'Đánh dấu đã phục vụ',
      'Phục vụ tất cả',
      'Đã phục vụ tất cả',
      'Phục vụ hết',
      'Đã phục vụ hết',
      'Phục vụ & Thanh toán',
    ];
    const targetSyns = unservedAction === 'cancel_unserved' ? cancelSyns : serveSyns;
    try {
      await clickByText(posPage, targetSyns, {
        timeout: unservedAction ? 2200 : 600,
      });
      await sleep(300);
      return true;
    } catch {
      return false;
    }
  };

  const clickConfirmIfStillPending = async () =>
    posPage.evaluate(() => {
      const f = (s) =>
        String(s || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[đĐ]/g, 'd')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();
      const hasTok = (hay, needle) => Boolean(needle) && (` ${hay} `).includes(` ${needle} `);
      const isVis = (el) => {
        if (!el || el.hidden || el.closest('[hidden]')) return false;
        const dlg = el.closest('dialog');
        if (dlg && !dlg.open) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.pointerEvents === 'none') {
          return false;
        }
        const r = el.getBoundingClientRect();
        return r.width > 1 && r.height > 1;
      };

      // If an unserved-items prompt button is already on screen, let Step 5 handle it instead!
      const unservedKws = [
        'danh dau da phuc vu',
        'phuc vu tat ca',
        'da phuc vu tat ca',
        'phuc vu het',
        'huy mon chua',
        'huy cac mon chua',
        'bo mon chua',
      ];
      const allBtns = [...document.querySelectorAll('button, [role="button"], input[type="submit"]')].filter(
        (b) => isVis(b) && !b.disabled
      );
      if (
        allBtns.some((b) => {
          const lbl = f(b.innerText || b.textContent || b.value || '');
          return unservedKws.some((k) => lbl.includes(k));
        })
      ) {
        return 'unserved_prompt';
      }

      const explicitSubmitSyns = [
        'xac nhan thanh toan',
        'thanh toan in hoa don',
        'thanh toan va in hoa don',
        'thanh toan in',
        'hoan tat thanh toan',
        'xac nhan thu tien',
        'thu tien in hoa don',
        'thu tien va in hoa don',
        'hoan tat thu tien',
      ];
      const confirmSyns = [
        ...explicitSubmitSyns,
        'xac nhan',
        'thanh toan',
        'thu tien',
      ];
      const methodWords = ['tien mat', 'chuyen khoan', 'vietqr', 'quet the', 'ca the', 'the ngan hang', 'the atm'];

      // Never mistake a post-receipt "Đóng & Thanh toán đơn mới" / "Đơn mới" close button for a checkout submit!
      const isCloseOrNewBillBtn = (lbl) =>
        lbl.includes('don moi') ||
        lbl.includes('ban moi') ||
        (hasTok(lbl, 'dong') && !hasTok(lbl, 'dong y'));

      const hasPaymentInputsInScope = (scope) => {
        if (
          [...scope.querySelectorAll('input')].some((inp) => {
            if (!isVis(inp)) return false;
            const meta = f(
              `${inp.name || ''} ${inp.id || ''} ${inp.placeholder || ''} ${inp.getAttribute('aria-label') || ''}`
            );
            return (
              meta.includes('cash tendered') ||
              meta.includes('cashtendered') ||
              meta.includes('khach dua') ||
              meta.includes('tien nhan') ||
              meta.includes('khach tra')
            );
          })
        ) {
          return true;
        }
        if (
          [...scope.querySelectorAll('select')].some(
            (sel) =>
              isVis(sel) &&
              [...sel.options].some((o) => o.value === 'cash' || f(o.textContent || '').includes('tien mat')) &&
              [...sel.options].some(
                (o) =>
                  o.value === 'transfer' ||
                  o.value === 'card' ||
                  f(o.textContent || '').includes('chuyen khoan')
              )
          )
        ) {
          return true;
        }
        if (
          [...scope.querySelectorAll('input[type="radio"]')].some((r) => {
            const v = String(r.value || '').toLowerCase();
            return ['cash', 'transfer', 'card'].includes(v);
          })
        ) {
          return true;
        }
        const scopeCtrls = [
          ...scope.querySelectorAll('button, [role="button"], [role="tab"], [role="radio"], .chip, label.chip'),
        ].filter(isVis);
        const hasCashTab = scopeCtrls.some((c) => {
          const dv = String(
            c.getAttribute('data-method') ||
              c.getAttribute('data-payment') ||
              c.getAttribute('data-pm') ||
              c.getAttribute('data-pay') ||
              ''
          ).toLowerCase();
          return dv === 'cash' || hasTok(f(c.innerText || c.textContent || ''), 'tien mat');
        });
        const hasNonCashTab = scopeCtrls.some((c) => {
          const dv = String(
            c.getAttribute('data-method') ||
              c.getAttribute('data-payment') ||
              c.getAttribute('data-pm') ||
              c.getAttribute('data-pay') ||
              ''
          ).toLowerCase();
          const ft = f(c.innerText || c.textContent || '');
          return dv === 'transfer' || dv === 'card' || hasTok(ft, 'chuyen khoan') || hasTok(ft, 'vietqr');
        });
        return hasCashTab && hasNonCashTab;
      };

      const openModals = [
        ...document.querySelectorAll(
          'dialog[open], [role="dialog"], [aria-modal="true"], .modal.open, .modal.show, .modal.active'
        ),
      ].filter(isVis);

      // IMPORTANT: If a modal is open, search ONLY inside that modal so we never click a backdrop button behind a Receipt modal!
      if (openModals.length > 0) {
        const modal = openModals[openModals.length - 1];
        const mText = f(modal.innerText || modal.textContent || '');
        const modalBtns = [
          ...modal.querySelectorAll('button, [role="button"], input[type="submit"]'),
        ].filter((b) => isVis(b) && !b.disabled);

        const hasModalExplicitSubmit = modalBtns.some((b) => {
          const l = f(b.innerText || b.textContent || b.value || '');
          if (!l || isCloseOrNewBillBtn(l)) return false;
          return explicitSubmitSyns.some((s) => l === s || hasTok(l, s));
        });
        const isReceiptModal =
          (mText.includes('in hoa don') ||
            mText.includes('xuat in') ||
            mText.includes('cam on quy khach') ||
            mText.includes('hoa don thanh toan')) &&
          !hasPaymentInputsInScope(modal) &&
          !hasModalExplicitSubmit;
        if (isReceiptModal) return 'already_receipt';

        let best = null;
        let bestScore = Infinity;
        for (const b of modalBtns) {
          const lbl = f(b.innerText || b.textContent || b.value || '');
          if (!lbl || isCloseOrNewBillBtn(lbl)) continue;
          if (methodWords.some((mw) => lbl === mw)) continue;
          for (let i = 0; i < confirmSyns.length; i++) {
            const s = confirmSyns[i];
            if (lbl === s || hasTok(lbl, s)) {
              const sc = i * 1000 + (lbl === s ? 0 : 150) + Math.min(90, lbl.length);
              if (sc < bestScore) {
                bestScore = sc;
                best = b;
              }
            }
          }
        }
        if (best) {
          best.click();
          return 'clicked_modal_confirm';
        }
        return 'modal_no_confirm';
      }

      // No modal open (inline POS checkout panel): skip if finalized inline receipt is already rendered
      const hasInlineExplicitSubmit = allBtns.some((b) => {
        const l = f(b.innerText || b.textContent || b.value || '');
        if (!l || isCloseOrNewBillBtn(l)) return false;
        return explicitSubmitSyns.some((s) => l === s || hasTok(l, s));
      });
      if (!hasInlineExplicitSubmit) {
        const receiptRegions = [
          ...document.querySelectorAll(
            '#invoice-print-area, #receipt-print-area, .receipt, .invoice-print, .receipt-print, .receipt-view, .invoice-receipt, [data-print="receipt"]'
          ),
        ].filter(isVis);
        const hasFinalizedReceiptRegion = receiptRegions.some((el) => {
          if (hasPaymentInputsInScope(el)) return false;
          const rt = f(el.innerText || el.textContent || '');
          return (
            rt.includes('cam on quy khach') ||
            rt.includes('hoa don thanh toan') ||
            rt.includes('in hoa don') ||
            rt.includes('thanh toan thanh cong') ||
            (rt.includes('hoa don') && (rt.includes('huong viet') || rt.includes('tong cong')))
          );
        });
        const bodyFold = f(document.body.innerText || '');
        const replacedByInlineReceipt =
          hasFinalizedReceiptRegion ||
          (!hasPaymentInputsInScope(document.body) &&
            (bodyFold.includes('cam on quy khach') ||
              (bodyFold.includes('hoa don thanh toan') && bodyFold.includes('in hoa don'))));
        if (replacedByInlineReceipt) {
          return 'already_receipt';
        }
      }

      const inlineConfirmSyns = [
        ...explicitSubmitSyns,
        'thanh toan',
        'thu tien',
      ];
      let best = null;
      let bestScore = Infinity;
      for (const b of allBtns) {
        const lbl = f(b.innerText || b.textContent || b.value || '');
        if (!lbl || isCloseOrNewBillBtn(lbl)) continue;
        if (methodWords.some((mw) => hasTok(lbl, mw))) continue;
        if (
          lbl.includes('tach hoa don') ||
          lbl.includes('tach don') ||
          lbl.includes('yeu cau thanh toan') ||
          lbl.includes('cho thanh toan')
        ) {
          continue;
        }
        for (let i = 0; i < inlineConfirmSyns.length; i++) {
          const s = inlineConfirmSyns[i];
          if (lbl === s || hasTok(lbl, s)) {
            const sc = i * 1000 + (lbl === s ? 0 : 150) + Math.min(90, lbl.length);
            if (sc < bestScore) {
              bestScore = sc;
              best = b;
            }
          }
        }
      }
      if (best) {
        best.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        best.click();
        return 'clicked_inline_confirm';
      }
      return 'none';
    });

  const runFlow = async () => {
    // Step 1: Open collapsed Checkout modal if payment-method controls are not visible yet
    const visibleBefore = await findOrClickPaymentMethod(false);
    if (!visibleBefore) {
      await clickByText(posPage, ['Thanh toán', 'Thu tiền', 'Mở thanh toán', 'Tính tiền']);
      await sleep(180);
    }

    // Step 2: Explicitly select the requested payment method (cash / transfer / card)
    let selectedKind = null;
    const methodStart = Date.now();
    while (Date.now() - methodStart < 4000) {
      selectedKind = await findOrClickPaymentMethod(true);
      if (selectedKind) break;
      await sleep(120);
    }
    if (!selectedKind) {
      throw new Error(`checkoutInPosUi: could not find payment method control for '${normMethod}'`);
    }
    await sleep(180);

    // Step 3: If Cash and cashTendered specified, fill tendered input or click denomination chip
    if (normMethod === 'cash' && cashTendered !== null && cashTendered !== undefined) {
      const cashStr = String(cashTendered);
      try {
        await fillField(
          posPage,
          {
            labels: ['Tiền khách đưa', 'Khách đưa', 'Số tiền nhận', 'Tiền nhận', 'Khách trả'],
            names: ['cash_tendered', 'cashTendered', 'tendered', 'received'],
          },
          cashStr,
          { timeout: 1500 }
        );
      } catch {
        const num = Number(cashTendered);
        const chipSyns = [
          `${num.toLocaleString('vi-VN')}đ`,
          `${num.toLocaleString('vi-VN')} đ`,
          `${num.toLocaleString('vi-VN')}vnđ`,
          num.toLocaleString('vi-VN'),
          `${num.toLocaleString('en-US')}đ`,
          num.toLocaleString('en-US'),
          `${Math.round(num / 1000)}k`,
          'Đúng số tiền',
          'Vừa đủ',
        ];
        try {
          await clickByText(posPage, chipSyns, { timeout: 1500 });
        } catch {}
      }
      await sleep(150);
    }

    // Step 4: Click checkout confirm/submit button if Step 2 didn't already finalize or trigger unserved prompt
    const confirmState = await clickConfirmIfStillPending();
    await sleep(250);

    // Step 5: Handle unserved-items prompt if triggered (either from 1-tap Step 2 or confirm Step 4)
    if (unservedAction || confirmState === 'unserved_prompt') {
      const handled = await tryResolveUnservedPrompt();
      if (handled) {
        // In case resolving unserved items returns to the checkout modal requiring final confirm click
        const postPrompt = await clickConfirmIfStillPending();
        if (postPrompt.startsWith('clicked_')) {
          await sleep(250);
        }
      }
    } else {
      // Opportunistic quick check in case newly-added POS items triggered an unserved prompt
      await tryResolveUnservedPrompt();
    }
  };

  if (posMon && typeof posMon.allowStatuses === 'function') {
    return posMon.allowStatuses([409], runFlow);
  }
  return runFlow();
}

/**
 * Resiliently choose a target table code (e.g. '08') inside POS Move-Table or Merge-Table UI,
 * supporting <select> dropdowns, clickable modal table chips/buttons, or text <input> + confirm.
 */
async function selectTableTargetInUi(
  page,
  targetCode,
  confirmSynonyms = ['Xác nhận', 'Chuyển bàn', 'Gộp bàn', 'Đồng ý', 'Lưu']
) {
  await sleep(180);
  const padded = /^\d+$/.test(String(targetCode))
    ? String(targetCode).padStart(2, '0')
    : String(targetCode);
  const unpadded = /^\d+$/.test(String(targetCode))
    ? String(parseInt(targetCode, 10))
    : String(targetCode);

  const selectedInDom = await page.evaluate(
    (padCode, rawCode) => {
      const f = (s) =>
        String(s || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[đĐ]/g, 'd')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();
      const isVis = (el) => {
        if (!el || el.hidden || el.closest('[hidden]')) return false;
        const dlg = el.closest('dialog');
        if (dlg && !dlg.open) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        return r.width > 1 && r.height > 1;
      };

      const modals = [
        ...document.querySelectorAll(
          'dialog[open], [role="dialog"], [aria-modal="true"], .modal.open, .modal.show, .modal.active'
        ),
      ].filter(isVis);
      const root = modals.length > 0 ? modals[modals.length - 1] : document.body;

      // 1. Check <select> inside modal or form
      const selects = [...root.querySelectorAll('select')].filter(isVis);
      for (const sel of selects) {
        const opt = [...sel.options].find((o) => {
          const ov = String(o.value).trim();
          const ot = f(o.textContent);
          return (
            ov === padCode ||
            ov === rawCode ||
            ot === f(`ban ${padCode}`) ||
            ot === f(`ban ${rawCode}`) ||
            ot.startsWith(f(`ban ${padCode} `)) ||
            ot === f(padCode)
          );
        });
        if (opt) {
          sel.value = opt.value;
          sel.dispatchEvent(new Event('input', { bubbles: true }));
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          return 'select';
        }
      }

      // 2. Check clickable table chip / button inside modal
      if (modals.length > 0) {
        const btns = [
          ...root.querySelectorAll('button, [role="button"], [data-code], [data-table], .chip'),
        ].filter((b) => isVis(b) && !b.disabled);
        const hit = btns.find((b) => {
          const dc = String(b.getAttribute('data-code') || b.getAttribute('data-table') || '').trim();
          if (dc === padCode || dc === rawCode) return true;
          const lbl = f(b.innerText || b.textContent || '');
          return (
            lbl === f(padCode) ||
            lbl === f(`ban ${padCode}`) ||
            lbl === f(`ban ${rawCode}`) ||
            lbl.startsWith(f(`ban ${padCode} `))
          );
        });
        if (hit) {
          hit.click();
          return 'button';
        }
      }

      // 3. Check text input inside modal
      if (modals.length > 0) {
        const inp = [...root.querySelectorAll('input[type="text"], input:not([type])')].find(isVis);
        if (inp) {
          const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
          if (desc && desc.set) desc.set.call(inp, padCode);
          else inp.value = padCode;
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.dispatchEvent(new Event('change', { bubbles: true }));
          return 'input';
        }
      }
      return null;
    },
    padded,
    unpadded
  );

  if (!selectedInDom) {
    await clickByText(page, [`Bàn ${padded}`, padded, `Bàn ${unpadded}`]);
  }
  await confirmModalIfOpen(page, confirmSynonyms);
}

function extractCookiePair(res, cookieName = 'hv_session') {
  const raw = res && res.headers ? res.headers['set-cookie'] : null;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const entry of list) {
    const first = String(entry).split(';')[0].trim();
    if (first.startsWith(`${cookieName}=`)) {
      return {
        name: cookieName,
        value: first.slice(cookieName.length + 1),
        header: first,
      };
    }
  }
  return null;
}

async function loginAs(baseUrl, staffCode, pin) {
  const res = await apiRequest(baseUrl, 'POST', '/api/auth/login', {
    staff_code: staffCode,
    pin: String(pin),
  });
  if (res.status !== 200 || !res.json || res.json.ok !== true) {
    throw new Error(
      `loginAs(${staffCode}) failed: HTTP ${res.status} ${res.text.slice(0, 200)}`
    );
  }
  const cookie = extractCookiePair(res, 'hv_session');
  if (!cookie || !cookie.value) {
    throw new Error(`loginAs(${staffCode}) did not return hv_session cookie`);
  }
  return {
    staff: res.json.staff,
    cookieName: cookie.name,
    token: cookie.value,
    cookieHeader: cookie.header,
    res,
  };
}

const __qrTokenCache = new Map();

async function getTableQrToken(baseUrl, cookieHeader, tableCode, { fresh = false } = {}) {
  const normCode = String(tableCode || '').trim().toUpperCase();
  const padded = /^\d+$/.test(normCode) ? normCode.padStart(2, '0') : normCode;
  const cacheKey = `${baseUrl}|${padded}`;
  if (!fresh && __qrTokenCache.has(cacheKey)) {
    return __qrTokenCache.get(cacheKey);
  }
  const headers = cookieHeader ? { Cookie: cookieHeader } : {};
  const res = await apiRequest(baseUrl, 'GET', '/api/tables', undefined, headers);
  if (res.status !== 200 || !res.json || res.json.ok !== true) {
    throw new Error(
      `getTableQrToken(${tableCode}) failed: HTTP ${res.status} ${res.text.slice(0, 200)}`
    );
  }
  const tables = Array.isArray(res.json.tables) ? res.json.tables : Array.isArray(res.json.items) ? res.json.items : [];
  const hit = tables.find((t) => {
    const c = String(t.code || '').trim().toUpperCase();
    return c === normCode || c === padded || (/^\d+$/.test(c) && /^\d+$/.test(normCode) && Number(c) === Number(normCode));
  });
  if (!hit || !hit.qr_token) {
    throw new Error(`getTableQrToken(${tableCode}): table or qr_token not found`);
  }
  __qrTokenCache.set(cacheKey, hit.qr_token);
  return hit.qr_token;
}

module.exports = {
  CHROME_PATH,
  ALL_FEATURES,
  FORBIDDEN_QR_HOSTS,
  EXPECTED_XLSX_SHEETS,
  CANONICAL_12_VIEWPORTS,
  SEEDED_DISHES,
  SEEDED_CUTOUT_IDS,
  ALL_38_WEBPS,
  jsQR,
  puppeteer,
  sleep,
  fold,
  foldAlnum,
  parseVndInt,
  asBool,
  apiRequest,
  extractCookiePair,
  loginAs,
  getTableQrToken,
  assert2xxOk,
  assertJsonOk,
  assertError,
  extractOrderItems,
  extractOrderTotals,
  calcExpectedTotals,
  encodeWsClientFrame,
  createWsClient,
  renderMatrixToRgba,
  decodeQrFromMatrix,
  unpackBitMatrixBase64,
  decodeQrFromCard,
  decodeQrFromPngFile,
  decodeQrFromSvgString,
  verifyXlsxFile,
  verifyXlsxBuffer,
  buildMinimalValidXlsxBuffer,
  launchTestBrowser,
  openMonitoredPage,
  captureDownload,
  waitForText,
  clickByText,
  confirmModalIfOpen,
  openFormIfCollapsed,
  fillField,
  toggleDishStockInAdmin,
  applyPosDiscountInUi,
  addDishInPosUi,
  ensureAdminTab,
  checkoutInPosUi,
  selectTableTargetInUi,
};
