'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const helpers = require('./helpers.js');
const security = require('../src/server/security.js');
const dbMod = require('../src/server/db.js');

const {
  loginAs,
  getTableQrToken,
  assert2xxOk,
  assertError,
  sleep,
} = helpers;

const MON_VIET_DIR = path.resolve(__dirname, '..');
const LIVE_DB_SRC = path.join(MON_VIET_DIR, 'data', 'huong-viet.db');
const UNLOCK_SCRIPT = path.join(MON_VIET_DIR, 'scripts', 'unlock-staff.js');
const RESERVED_LIVE_PORT = 8080;

function asHeaders(auth, extra = {}) {
  return { Cookie: auth.cookieHeader, ...extra };
}

function allocateFreePort() {
  return new Promise((resolve, reject) => {
    const tryListen = () => {
      const srv = net.createServer();
      srv.unref();
      srv.on('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const { port } = srv.address();
        srv.close((err) => {
          if (err) return reject(err);
          if (port === RESERVED_LIVE_PORT) return tryListen();
          resolve(port);
        });
      });
    };
    tryListen();
  });
}

async function spawnCustomServer({ dbPath, env = {} }) {
  const port = await allocateFreePort();
  const child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: MON_VIET_DIR,
    env: {
      ...process.env,
      ...env,
      PORT: String(port),
      HV_DB_PATH: dbPath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderrTail = '';
  child.stderr.on('data', (c) => {
    stderrTail = (stderrTail + c.toString('utf8')).slice(-4096);
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 10000;
  let lastErr = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Custom server exited early (code=${child.exitCode})\n${stderrTail}`);
    }
    try {
      const res = await helpers.apiRequest(baseUrl, 'GET', '/api/ready', undefined, {}, { timeoutMs: 1200 });
      if (res.status === 200 && res.json && res.json.ok === true) {
        return {
          child,
          port,
          baseUrl,
          wsUrl: `ws://127.0.0.1:${port}/ws`,
          stop: () =>
            new Promise((resolve) => {
              if (child.exitCode !== null || child.signalCode !== null) return resolve();
              const t = setTimeout(() => {
                try { child.kill('SIGKILL'); } catch {}
              }, 1500);
              child.once('exit', () => { clearTimeout(t); resolve(); });
              try { child.kill('SIGTERM'); } catch { clearTimeout(t); resolve(); }
            }),
        };
      }
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await sleep(30);
  }
  try { child.kill('SIGKILL'); } catch {}
  throw new Error(`Timed out waiting for custom server: ${lastErr ? lastErr.message : 'unknown'}\n${stderrTail}`);
}

const tests = [
  {
    id: 'T9-01',
    tier: 9,
    feature: 'F12',
    features: ['F1', 'F12'],
    name: 'Existing-DB migration regression: copied data/huong-viet.db* migrates cleanly, POST /api/orders returns 201, integrity ok',
    async fn(ctx) {
      assert.ok(fs.existsSync(LIVE_DB_SRC), `Expected existing DB at ${LIVE_DB_SRC}`);
      const migDir = path.join(ctx.scratchDir, `t9_01_mig_${Date.now()}`);
      fs.mkdirSync(migDir, { recursive: true });
      const copyPath = path.join(migDir, 'huong-viet.db');
      for (const suffix of ['', '-wal', '-shm']) {
        if (fs.existsSync(LIVE_DB_SRC + suffix)) {
          fs.copyFileSync(LIVE_DB_SRC + suffix, copyPath + suffix);
        }
      }

      const srv = await spawnCustomServer({ dbPath: copyPath });
      try {
        const owner = await loginAs(srv.baseUrl, 'NV00', '999999');
        const ordRes = await helpers.apiRequest(
          srv.baseUrl,
          'POST',
          '/api/orders',
          { table_code: '01', items: [{ item_id: 'pho-bo', qty: 1 }] },
          asHeaders(owner)
        );
        assert.strictEqual(ordRes.status, 201, `Expected 201 on migrated existing DB, got ${ordRes.status}: ${ordRes.text.slice(0, 300)}`);
        assert.strictEqual(ordRes.json && ordRes.json.ok, true);

        const intRes = await helpers.apiRequest(
          srv.baseUrl,
          'GET',
          '/api/admin/health/integrity',
          undefined,
          asHeaders(owner)
        );
        assert.strictEqual(intRes.status, 200);
        assert.strictEqual(intRes.json.ok, true);
        assert.strictEqual(intRes.json.integrity, 'ok');
        assert.deepStrictEqual(intRes.json.foreign_key_issues, []);
      } finally {
        await srv.stop();
        fs.rmSync(migDir, { recursive: true, force: true });
      }
    },
  },
  {
    id: 'T9-02',
    tier: 9,
    feature: 'F10',
    features: ['F1', 'F10'],
    name: 'BE-001 & BE-006: signed mode blocks unauth/hall POST /orders/:id/items (403) and unauth GET /tables/:code/session without ?t=',
    async fn(ctx) {
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      const hall = await loginAs(ctx.baseUrl, 'NV07', '789012');

      // Ensure signed mode explicitly
      assert2xxOk(
        await ctx.request('PATCH', '/api/admin/settings', { qr_security_mode: 'signed' }, asHeaders(mgr)),
        'set signed mode'
      );
      const qrToken = await getTableQrToken(ctx.baseUrl, mgr.cookieHeader, '01', { fresh: true });
      const ordEnv = assert2xxOk(
        await ctx.request('POST', '/api/orders', { table_code: '01', items: [{ item_id: 'pho-bo', qty: 1 }] }, asHeaders(mgr)),
        'manager opens order on table 01'
      );
      const orderId = (ordEnv.order || ordEnv).id;

      // Unauth POST /api/orders/:id/items without QR token -> 403 INVALID_QR_TOKEN
      const unauthAdd = await ctx.request('POST', `/api/orders/${orderId}/items`, {
        items: [{ item_id: 'tra-chanh', qty: 1 }],
      });
      assertError(unauthAdd, 403, 'INVALID_QR_TOKEN', 'unauth add items without QR token');

      // Hall staff without action:pos_order -> 403 FORBIDDEN
      const hallAdd = await ctx.request('POST', `/api/orders/${orderId}/items`, {
        items: [{ item_id: 'tra-chanh', qty: 1 }],
      }, asHeaders(hall));
      assertError(hallAdd, 403, 'FORBIDDEN', 'hall staff cannot add order items');

      // Unauth GET /api/tables/01/session without ?t= -> 403 INVALID_QR_TOKEN
      const sessNoTok = await ctx.request('GET', '/api/tables/01/session');
      assertError(sessNoTok, 403, 'INVALID_QR_TOKEN', 'table session without ?t= must be 403');

      // Unauth GET /api/tables/01/session with valid ?t= -> 200
      const sessWithTok = await ctx.request('GET', `/api/tables/01/session?t=${encodeURIComponent(qrToken)}`);
      assert2xxOk(sessWithTok, 'table session with valid ?t=');
      assert.strictEqual(sessWithTok.json.table.qr_token_version, undefined, 'qr_token_version must be stripped for unauth caller');
    },
  },
  {
    id: 'T9-03',
    tier: 9,
    feature: 'F10',
    features: ['F7', 'F10'],
    name: 'BE-002: negative/fractional qty on PATCH /api/order-items/:id returns 400 INVALID_QTY; qty=0 by hall returns 403',
    async fn(ctx) {
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      const hall = await loginAs(ctx.baseUrl, 'NV07', '789012');

      const ordEnv = assert2xxOk(
        await ctx.request('POST', '/api/orders', { table_code: '02', items: [{ item_id: 'pho-bo', qty: 2 }] }, asHeaders(mgr)),
        'create order for BE-002'
      );
      const itemId = helpers.extractOrderItems(ordEnv)[0].id;

      const negRes = await ctx.request('PATCH', `/api/order-items/${itemId}`, { qty: -1 }, asHeaders(mgr));
      assertError(negRes, 400, 'INVALID_QTY', 'negative qty rejected');

      const fracRes = await ctx.request('PATCH', `/api/order-items/${itemId}`, { qty: 0.4 }, asHeaders(mgr));
      assertError(fracRes, 400, 'INVALID_QTY', 'fractional qty rejected');

      // Verify item is NOT cancelled and qty remains 2
      const checkOrd = assert2xxOk(
        await ctx.request('GET', `/api/orders/${(ordEnv.order || ordEnv).id}`, undefined, asHeaders(mgr)),
        'verify item unchanged'
      );
      const afterItem = helpers.extractOrderItems(checkOrd).find((i) => i.id === itemId);
      assert.strictEqual(afterItem.status, 'pending');
      assert.strictEqual(afterItem.qty, 2);

      // qty: 0 by unauthorized hall -> 403
      const hallZero = await ctx.request('PATCH', `/api/order-items/${itemId}`, { qty: 0 }, asHeaders(hall));
      assert.strictEqual(hallZero.status, 403, `Expected 403 for hall qty:0 void, got ${hallZero.status}`);
    },
  },
  {
    id: 'T9-04',
    tier: 9,
    feature: 'F10',
    features: ['F7', 'F10'],
    name: 'BE-003: VietQR webhook rejects missing/null/empty/abc/0/-500/underpaid amounts; valid HMAC-SHA256 succeeds; event_id replay dedupes',
    async fn(ctx) {
      const secret = 'rt-t9-vietqr-secret-987654';
      const whDir = path.join(ctx.scratchDir, `t9_04_wh_${Date.now()}`);
      fs.mkdirSync(whDir, { recursive: true });
      const whDb = path.join(whDir, 'wh.db');
      const srv = await spawnCustomServer({ dbPath: whDb, env: { HV_VIETQR_WEBHOOK_SECRET: secret } });
      try {
        const mgr = await loginAs(srv.baseUrl, 'NV01', '123456');
        const qrToken = await getTableQrToken(srv.baseUrl, mgr.cookieHeader, '03', { fresh: true });
        const ordEnv = assert2xxOk(
          await helpers.apiRequest(srv.baseUrl, 'POST', '/api/orders', { table_code: '03', items: [{ item_id: 'pho-bo', qty: 1 }] }, asHeaders(mgr)),
          'create order for webhook'
        );
        const grandTotal = Number(helpers.extractOrderTotals(ordEnv).grand_total);
        const claim = assert2xxOk(
          await helpers.apiRequest(srv.baseUrl, 'POST', '/api/qr/pay-claim', {
            table_code: '03',
            qr_token: qrToken,
            split_mode: 'full',
          }),
          'create pay-claim for webhook'
        );
        const ref = claim.transfer_ref;

        const signedPost = (payload, extraHeaders = {}) => {
          const ts = String(Date.now());
          const sig = crypto.createHmac('sha256', secret).update(`${ts}.${JSON.stringify(payload)}`, 'utf8').digest('hex');
          return helpers.apiRequest(srv.baseUrl, 'POST', '/api/webhooks/vietqr', payload, {
            'x-webhook-timestamp': ts,
            'x-webhook-signature': sig,
            ...extraHeaders,
          });
        };

        for (const badBody of [
          { transfer_ref: ref },
          { transfer_ref: ref, amount: null },
          { transfer_ref: ref, amount: '' },
          { transfer_ref: ref, amount: 'abc' },
          { transfer_ref: ref, amount: 0 },
          { transfer_ref: ref, amount: -500 },
          { transfer_ref: ref, amount: Math.max(1, grandTotal - 1) },
        ]) {
          const badRes = await signedPost(badBody);
          assertError(badRes, 400, 'AMOUNT_MISMATCH', `bad webhook amount ${JSON.stringify(badBody.amount)}`);
        }

        const eventId = `evt-t9-04-${Date.now()}`;
        const okRes = await signedPost({ transfer_ref: ref, amount: grandTotal, event_id: eventId });
        assert2xxOk(okRes, 'valid HMAC-SHA256 webhook');
        assert.ok(okRes.json.invoice && okRes.json.invoice.id, 'Expected invoice created on full webhook payment');

        // Replay exact same event_id -> 200 with X-Idempotent-Replay: 1 and NO duplicate invoice
        const replayRes = await signedPost({ transfer_ref: ref, amount: grandTotal, event_id: eventId });
        assert2xxOk(replayRes, 'replayed webhook event_id');
        assert.strictEqual(replayRes.headers['x-idempotent-replay'], '1');
        assert.strictEqual(replayRes.json.invoice.id, okRes.json.invoice.id);

        const invList = assert2xxOk(
          await helpers.apiRequest(srv.baseUrl, 'GET', '/api/admin/invoices?limit=50', undefined, asHeaders(mgr)),
          'check invoices count'
        );
        const matching = (invList.items || invList.invoices || []).filter((i) => i.order_id === (ordEnv.order || ordEnv).id);
        assert.strictEqual(matching.length, 1, `Expected exactly 1 invoice for order, got ${matching.length}`);
      } finally {
        await srv.stop();
        fs.rmSync(whDir, { recursive: true, force: true });
      }
    },
  },
  {
    id: 'T9-05',
    tier: 9,
    feature: 'F10',
    features: ['F10', 'F12'],
    name: 'BE-004: /api/clock/punch locks NV07 after 5 bad PINs (423); valid punch on NV08 does not clear NV07 lockout',
    async fn(ctx) {
      for (let i = 0; i < 5; i++) {
        const bad = await ctx.request('POST', '/api/clock/punch', {
          staff_code: 'NV07',
          pin: '000000',
          action: 'clock_in',
        });
        assert.ok([401, 423].includes(bad.status), `Attempt ${i + 1}: expected 401/423, got ${bad.status}`);
      }

      const locked1 = await ctx.request('POST', '/api/clock/punch', {
        staff_code: 'NV07',
        pin: '789012',
        action: 'clock_in',
      });
      assertError(locked1, 423, 'ACCOUNT_LOCKED', 'NV07 must be locked after 5 failed PIN punches');

      // Valid punch from different account NV08 succeeds
      const otherOk = await ctx.request('POST', '/api/clock/punch', {
        staff_code: 'NV08',
        pin: '890123',
        action: 'clock_in',
      });
      assert2xxOk(otherOk, 'NV08 valid punch should still succeed');

      // NV07 must STILL be locked (423) — NV08 success must NOT reset NV07 lockout
      const locked2 = await ctx.request('POST', '/api/clock/punch', {
        staff_code: 'NV07',
        pin: '789012',
        action: 'clock_in',
      });
      assertError(locked2, 423, 'ACCOUNT_LOCKED', 'NV07 must remain locked after NV08 valid punch');
    },
  },
  {
    id: 'T9-06',
    tier: 9,
    feature: 'F10',
    features: ['F1', 'F10'],
    name: 'BE-005 & BE-007: unauth WS redacts secrets & staff events; unauth /api/tables & /api/bootstrap strip private fields',
    async fn(ctx) {
      const owner = await loginAs(ctx.baseUrl, 'NV00', '999999');
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      assert2xxOk(
        await ctx.request('PATCH', '/api/admin/settings', {
          wifi_pass: 'TopSecretWifi99',
          drawer_printer_host: '10.99.99.55',
        }, asHeaders(owner)),
        'seed secret settings'
      );

      // Unauth GET /api/tables & GET /api/bootstrap
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', { table_code: '01', items: [{ item_id: 'pho-bo', qty: 1 }] }, asHeaders(mgr)),
        'open table 01'
      );
      const tblRes = assert2xxOk(await ctx.request('GET', '/api/tables'), 'unauth GET /api/tables');
      const t01 = (tblRes.tables || tblRes.items || []).find((t) => t.code === '01');
      assert.ok(t01, 'table 01 present');
      assert.strictEqual(t01.active_order_id, undefined, 'active_order_id must be stripped');
      assert.strictEqual(t01.current_total, undefined, 'current_total must be stripped');
      assert.strictEqual(t01.qr_token_version, undefined, 'qr_token_version must be stripped');

      const bootRes = assert2xxOk(await ctx.request('GET', '/api/bootstrap'), 'unauth GET /api/bootstrap');
      assert.ok(!bootRes.settings.wifi_pass, 'wifi_pass must be redacted from bootstrap');
      assert.ok(!bootRes.settings.drawer_printer_host, 'drawer_printer_host must be redacted from bootstrap');
      const bootRaw = JSON.stringify(bootRes);
      assert.ok(!bootRaw.includes('TopSecretWifi99'), 'bootstrap must not contain real wifi_pass');
      assert.ok(!bootRaw.includes('10.99.99.55'), 'bootstrap must not contain real drawer_printer_host');
      const bt01 = (bootRes.tables || []).find((t) => t.code === '01');
      assert.strictEqual(bt01.active_order_id, undefined, 'active_order_id stripped from bootstrap');
      assert.strictEqual(bt01.current_total, undefined, 'current_total stripped from bootstrap');
      assert.strictEqual(bt01.qr_token_version, undefined, 'qr_token_version stripped from bootstrap');

      // Anonymous WS client must NOT receive wifi_pass, drawer_printer_host, permissions:updated, invoices:updated, payment:claimed, group:updated
      const anonWs = await ctx.connectWs({ anonymous: true });
      const mark = anonWs.mark();

      // Trigger settings:updated
      await ctx.request('PATCH', '/api/admin/settings', { wifi_pass: 'NewSecretWifi88', drawer_printer_host: '10.99.99.77' }, asHeaders(owner));
      // Trigger permissions:updated
      const cashier = await loginAs(ctx.baseUrl, 'NV02', '234567');
      await ctx.request('PUT', `/api/admin/permissions/staff/${cashier.staff.id}`, { custom_permissions: { 'view:clock': 'allow' } }, asHeaders(owner));
      // Trigger group:updated & payment:claimed
      const qrTok = await getTableQrToken(ctx.baseUrl, mgr.cookieHeader, '01', { fresh: true });
      await ctx.request('POST', '/api/qr/session/join', { table_code: '01', qr_token: qrTok, guest_name: 'Tester', party_size: 2 });
      await ctx.request('POST', '/api/qr/pay-claim', { table_code: '01', qr_token: qrTok, split_mode: 'full' });
      // Trigger invoices:updated via checkout (reconcile_qr_payments not needed since claim is pending_verify)
      await ctx.request('POST', `/api/orders/${(ord.order || ord).id}/checkout`, { payment_method: 'cash', amount_received: 500000, unserved_action: 'serve_all' }, asHeaders(mgr));

      await sleep(350);
      const seen = anonWs.events.slice(mark);
      const staffOnlyTypes = new Set(['permissions:updated', 'invoices:updated', 'payment:claimed', 'group:updated']);
      for (const ev of seen) {
        assert.ok(!staffOnlyTypes.has(ev.type), `Anonymous WS leaked staff-only event '${ev.type}'`);
        assert.ok(!String(ev._raw || '').includes('NewSecretWifi88'), 'Anonymous WS leaked wifi_pass');
        assert.ok(!String(ev._raw || '').includes('10.99.99.77'), 'Anonymous WS leaked drawer_printer_host');
      }
    },
  },
  {
    id: 'T9-07',
    tier: 9,
    feature: 'F10',
    features: ['F10'],
    name: 'BE-008: static access to /deploy/*, /.env.example, and /scripts/unlock-staff.js is blocked (403/404)',
    async fn(ctx) {
      for (const p of [
        '/deploy/nginx.conf',
        '/deploy/Caddyfile',
        '/deploy/docker-compose.yml',
        '/.env.example',
        '/scripts/unlock-staff.js',
      ]) {
        const res = await ctx.request('GET', p);
        assert.ok([403, 404].includes(res.status), `Expected 403/404 for ${p}, got ${res.status}`);
      }
    },
  },
  {
    id: 'T9-08',
    tier: 9,
    feature: 'F10',
    features: ['F10'],
    name: 'BE-009: security.getClientIp() parses X-Forwarded-For right-to-left under TRUST_PROXY=1 TRUSTED_PROXY_HOPS=1',
    async fn(ctx) {
      // Also confirm live server answers /api/ready while unit-verifying getClientIp
      const ready = await ctx.request('GET', '/api/ready');
      assert.strictEqual(ready.status, 200);

      const prevTrust = process.env.TRUST_PROXY;
      const prevHops = process.env.TRUSTED_PROXY_HOPS;
      try {
        process.env.TRUST_PROXY = '1';
        process.env.TRUSTED_PROXY_HOPS = '1';
        const ip = security.getClientIp({
          headers: { 'x-forwarded-for': '127.0.0.1, 203.0.113.9' },
          socket: { remoteAddress: '10.0.0.2' },
        });
        assert.strictEqual(ip, '203.0.113.9', `Spoofed leftmost IP must be ignored; expected 203.0.113.9, got ${ip}`);

        process.env.TRUSTED_PROXY_HOPS = '2';
        const ip2 = security.getClientIp({
          headers: { 'x-forwarded-for': '198.51.100.4, 203.0.113.9, 10.0.0.5' },
          socket: { remoteAddress: '10.0.0.2' },
        });
        assert.strictEqual(ip2, '203.0.113.9', `2-hop right-to-left parse expected 203.0.113.9, got ${ip2}`);
      } finally {
        if (prevTrust === undefined) delete process.env.TRUST_PROXY;
        else process.env.TRUST_PROXY = prevTrust;
        if (prevHops === undefined) delete process.env.TRUSTED_PROXY_HOPS;
        else process.env.TRUSTED_PROXY_HOPS = prevHops;
      }
    },
  },
  {
    id: 'T9-09',
    tier: 9,
    feature: 'F11',
    features: ['F11', 'F12'],
    name: 'BE-012: voided invoice excluded from revenue KPIs/Excel/shift summary; >105 cash movements all accurately summed',
    async fn(ctx) {
      const owner = await loginAs(ctx.baseUrl, 'NV00', '999999');
      // Reuse current open shift (seeded by default) or open a fresh one
      const curShiftEnv = assert2xxOk(
        await ctx.request('GET', '/api/admin/shifts', undefined, asHeaders(owner)),
        'get current shift for BE-012'
      );
      let shiftId;
      let baseCashIn = 0;
      let baseTotalCash = 0;
      if (curShiftEnv.current && curShiftEnv.current.id) {
        shiftId = curShiftEnv.current.id;
        baseCashIn = Number(curShiftEnv.liveSummary.cash_in || 0);
        baseTotalCash = Number(curShiftEnv.liveSummary.total_cash || 0);
      } else {
        const shiftRes = assert2xxOk(
          await ctx.request('POST', '/api/admin/shifts/open', { opening_cash: 100000 }, asHeaders(owner)),
          'open shift for BE-012'
        );
        shiftId = shiftRes.shift.id;
      }

      // Baseline revenue before creating & voiding an invoice
      const today = new Date().toISOString().slice(0, 10);
      const revBefore = assert2xxOk(
        await ctx.request('GET', `/api/admin/revenue?mode=day&date=${today}`, undefined, asHeaders(owner)),
        'revenue before void'
      );

      // Create & pay cash invoice, then void_paid
      const ordEnv = assert2xxOk(
        await ctx.request('POST', '/api/orders', { table_code: '05', items: [{ item_id: 'cha-ca', qty: 1 }] }, asHeaders(owner)),
        'create order to void'
      );
      const co = assert2xxOk(
        await ctx.request('POST', `/api/orders/${(ordEnv.order || ordEnv).id}/checkout`, {
          payment_method: 'cash',
          amount_received: 500000,
          unserved_action: 'serve_all',
        }, asHeaders(owner)),
        'checkout order to void'
      );
      const invId = co.invoice.id;

      assert2xxOk(
        await ctx.request('POST', `/api/admin/invoices/${invId}/adjust`, {
          kind: 'void_paid',
          reason: 'Test BE-012 void exclusion',
          override_pin: '999999',
        }, asHeaders(owner)),
        'void paid invoice'
      );

      const revAfter = assert2xxOk(
        await ctx.request('GET', `/api/admin/revenue?mode=day&date=${today}`, undefined, asHeaders(owner)),
        'revenue after void'
      );
      assert.strictEqual(revAfter.kpis.revenue, revBefore.kpis.revenue, 'Voided invoice must be excluded from net revenue KPI');
      assert.strictEqual(revAfter.kpis.voidedCount, (revBefore.kpis.voidedCount || 0) + 1);

      // Excel export should also exclude voided invoice from active net sum
      const xlsxRes = await ctx.request('GET', `/api/admin/revenue/export.xlsx?mode=day&date=${today}`, undefined, asHeaders(owner));
      assert.strictEqual(xlsxRes.status, 200);
      const report = helpers.verifyXlsxBuffer(xlsxRes.rawBuffer, ctx.downloadDir, 't9-09.xlsx');
      assert.ok(Array.isArray(report.sheets) && report.sheets.length === 4);

      // Insert 106 cash_in movements of 1,000 VND directly into SQLite + 1 via API (total delta 107 * 1,000 = 107,000)
      const rawDb = new DatabaseSync(ctx.dbPath);
      try {
        const stmt = rawDb.prepare(
          'INSERT INTO cash_movements (shift_id, kind, amount, reason, staff_id, staff_code, staff_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        );
        const ts = new Date().toISOString();
        rawDb.exec('BEGIN');
        for (let i = 0; i < 106; i++) {
          stmt.run(shiftId, 'cash_in', 1000, `mv-${i}`, owner.staff.id, 'NV00', owner.staff.name, ts);
        }
        rawDb.exec('COMMIT');
      } finally {
        rawDb.close();
      }

      const lastMv = assert2xxOk(
        await ctx.request('POST', '/api/admin/shifts/movement', { kind: 'cash_in', amount: 1000, reason: 'mv-final' }, asHeaders(owner)),
        'add 107th cash movement'
      );
      assert.strictEqual(lastMv.liveSummary.cash_in - baseCashIn, 107000, `Expected all 107 movements summed (delta 107000), got ${lastMv.liveSummary.cash_in - baseCashIn}`);
      assert.strictEqual(lastMv.liveSummary.total_cash, baseTotalCash, 'Voided cash invoice must be excluded from shift total_cash');
      const expectedCashCheck =
        lastMv.liveSummary.opening_cash +
        baseTotalCash +
        lastMv.liveSummary.cash_in -
        lastMv.liveSummary.cash_out -
        lastMv.liveSummary.safe_drop;
      assert.strictEqual(
        lastMv.liveSummary.expected_cash,
        expectedCashCheck,
        `expected_cash must not double-subtract same-shift voided cash refund (got ${lastMv.liveSummary.expected_cash}, expected ${expectedCashCheck})`
      );
    },
  },
  {
    id: 'T9-10',
    tier: 9,
    feature: 'F6',
    features: ['F6', 'F10'],
    name: 'BE-013: Permissions-Policy allows microphone=(self) on /kitchen and /bep, denies microphone=() on / and /admin',
    async fn(ctx) {
      for (const p of ['/kitchen', '/bep']) {
        const res = await ctx.request('GET', p);
        assert.strictEqual(res.status, 200);
        const pp = String(res.headers['permissions-policy'] || '');
        assert.ok(pp.includes('microphone=(self)'), `Expected microphone=(self) on ${p}, got '${pp}'`);
      }
      for (const p of ['/', '/admin']) {
        const res = await ctx.request('GET', p);
        assert.strictEqual(res.status, 200);
        const pp = String(res.headers['permissions-policy'] || '');
        assert.ok(pp.includes('microphone=()'), `Expected microphone=() on ${p}, got '${pp}'`);
      }
    },
  },
  {
    id: 'T9-11',
    tier: 9,
    feature: 'F10',
    features: ['F7', 'F10', 'F12'],
    name: 'BE-014 rate limiter cap, BE-015 group QR toggle & guest_token guard, BE-016 pay-claim 6-hex ref/max pending/QR_PAYMENT_EXISTS',
    async fn(ctx) {
      // BE-014: rate limiter evicts oldest entries past maxEntries (minimum clamp is 100)
      const lim = security.createRateLimiter({ windowMs: 60000, max: 5, lockMs: 60000, maxEntries: 120 });
      for (let i = 0; i < 180; i++) {
        lim.recordFailure(`ip:${i}`);
      }
      assert.ok(lim.size() <= 120, `Expected limiter size <= 120, got ${lim.size()}`);

      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      const qrToken = await getTableQrToken(ctx.baseUrl, mgr.cookieHeader, '06', { fresh: true });
      const ordEnv = assert2xxOk(
        await ctx.request('POST', '/api/orders', { table_code: '06', items: [{ item_id: 'pho-bo', qty: 2 }] }, asHeaders(mgr)),
        'create order on table 06'
      );
      const orderObj = ordEnv.order || ordEnv;
      const itemId = helpers.extractOrderItems(ordEnv)[0].id;

      // BE-015: disabling qr_group_session_enabled blocks join & update-qty
      assert2xxOk(
        await ctx.request('PATCH', '/api/admin/settings', { qr_group_session_enabled: 0 }, asHeaders(mgr)),
        'disable group QR'
      );
      const joinBlocked = await ctx.request('POST', '/api/qr/session/join', {
        table_code: '06',
        qr_token: qrToken,
        guest_name: 'Minh',
        party_size: 2,
      });
      assertError(joinBlocked, 403, 'FEATURE_DISABLED', 'group join blocked when disabled');

      // Re-enable and verify update-qty rejects missing/invalid guest_token
      assert2xxOk(
        await ctx.request('PATCH', '/api/admin/settings', { qr_group_session_enabled: 1 }, asHeaders(mgr)),
        're-enable group QR'
      );
      const badGt = await ctx.request('POST', '/api/qr/session/update-qty', {
        table_code: '06',
        qr_token: qrToken,
        guest_token: 'invalid-guest-token',
        order_item_id: itemId,
        delta: 1,
      });
      assertError(badGt, 403, 'GUEST_TOKEN_REQUIRED', 'invalid guest_token rejected on update-qty');

      // BE-016: 6-hex unique transfer_ref + max 5 pending claims per order
      const refs = new Set();
      let firstClaim = null;
      for (let i = 0; i < 5; i++) {
        const c = assert2xxOk(
          await ctx.request('POST', '/api/qr/pay-claim', {
            table_code: '06',
            qr_token: qrToken,
            split_mode: 'equal',
            amount: 10000,
          }),
          `pay-claim #${i + 1}`
        );
        assert.match(c.transfer_ref, /^HVB06[0-9A-F]{6}$/);
        refs.add(c.transfer_ref);
        if (!firstClaim) firstClaim = c.payment;
      }
      assert.strictEqual(refs.size, 5, 'Expected 5 unique 6-hex transfer_refs');

      const sixth = await ctx.request('POST', '/api/qr/pay-claim', {
        table_code: '06',
        qr_token: qrToken,
        split_mode: 'equal',
        amount: 10000,
      });
      assertError(sixth, 429, 'TOO_MANY_PENDING_CLAIMS', '6th pending pay-claim blocked');

      // Verify first partial QR payment -> checkout without reconcile_qr_payments returns 409 QR_PAYMENT_EXISTS
      assert2xxOk(
        await ctx.request('POST', `/api/pos/qr-payments/${firstClaim.id}/verify`, {}, asHeaders(mgr)),
        'verify partial QR payment'
      );
      const dblCo = await ctx.request('POST', `/api/orders/${orderObj.id}/checkout`, {
        payment_method: 'cash',
        amount_received: 500000,
        unserved_action: 'serve_all',
      }, asHeaders(mgr));
      assertError(dblCo, 409, 'QR_PAYMENT_EXISTS', 'checkout must block double-collection');

      // With reconcile_qr_payments: true it succeeds
      assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderObj.id}/checkout`, {
          payment_method: 'cash',
          amount_received: 500000,
          unserved_action: 'serve_all',
          reconcile_qr_payments: true,
        }, asHeaders(mgr)),
        'checkout succeeds with reconcile_qr_payments: true'
      );
    },
  },
  {
    id: 'T9-12',
    tier: 9,
    feature: 'F6',
    features: ['F6', 'F11'],
    name: 'BE-020 voice bump safety (0/missing confidence rejected, 10KB transcript fast); BE-021 refunded invoice terminal',
    async fn(ctx) {
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      const ordEnv = assert2xxOk(
        await ctx.request('POST', '/api/orders', { table_code: '04', items: [{ item_id: 'pho-bo', qty: 1 }] }, asHeaders(mgr)),
        'create order for voice bump'
      );
      const orderId = (ordEnv.order || ordEnv).id;

      // Missing confidence -> does NOT bump
      const noConf = assert2xxOk(
        await ctx.request('POST', '/api/kitchen/voice-bump', { transcript: 'ra đồ bàn 4 phở bò' }, asHeaders(mgr)),
        'voice bump missing confidence'
      );
      assert.strictEqual(noConf.matched, false, 'Missing confidence must NOT bump item');

      // Zero confidence -> does NOT bump
      const zeroConf = assert2xxOk(
        await ctx.request('POST', '/api/kitchen/voice-bump', { transcript: 'ra đồ bàn 4 phở bò', confidence: 0 }, asHeaders(mgr)),
        'voice bump 0 confidence'
      );
      assert.strictEqual(zeroConf.matched, false, 'Zero confidence must NOT bump item');

      // 10KB transcript returns quickly without CPU stall
      const bigTxt = 'ra đồ bàn 4 phở bò ' + 'a'.repeat(10240);
      const t0 = Date.now();
      const bigRes = await ctx.request('POST', '/api/kitchen/voice-bump', { transcript: bigTxt, confidence: 0.99 }, asHeaders(mgr));
      const elapsed = Date.now() - t0;
      assert.strictEqual(bigRes.status, 200);
      assert.ok(elapsed < 1500, `10KB transcript took too long: ${elapsed}ms`);

      // BE-021: refunded invoice cannot revert to adjusted
      const co = assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
          payment_method: 'cash',
          amount_received: 500000,
          unserved_action: 'serve_all',
        }, asHeaders(mgr)),
        'checkout order for BE-021'
      );
      const invId = co.invoice.id;
      assert2xxOk(
        await ctx.request('POST', `/api/admin/invoices/${invId}/adjust`, {
          kind: 'full_refund',
          reason: 'Khách đổi ý hoàn toàn bộ',
          override_pin: '123456',
        }, asHeaders(mgr)),
        'full refund invoice'
      );
      const revert = await ctx.request('POST', `/api/admin/invoices/${invId}/adjust`, {
        kind: 'discount_adjust',
        new_total: 10000,
        reason: 'Thử sửa lại sau hoàn tiền',
        override_pin: '123456',
      }, asHeaders(mgr));
      assertError(revert, 409, 'INVOICE_ALREADY_REFUNDED', 'refunded invoice must stay terminal');
    },
  },
  {
    id: 'T9-13',
    tier: 9,
    feature: 'F10',
    features: ['F10', 'F11'],
    name: 'BE-026 cross-origin login CSRF (403); BE-029 __proto__/constructor.prototype JSON (400) & sanitizeSpreadsheetCell formula escaping',
    async fn(ctx) {
      // BE-026: cross-origin POST /api/auth/login -> 403
      const csrf = await ctx.request('POST', '/api/auth/login', { staff_code: 'NV01', pin: '123456' }, {
        Origin: 'https://evil.example.com',
      });
      assert.strictEqual(csrf.status, 403, `Expected 403 on cross-origin login, got ${csrf.status}`);

      // BE-029: raw JSON string containing __proto__ and constructor.prototype -> 400 UNSAFE_JSON_KEY
      const protoRes = await ctx.request('POST', '/api/auth/login', '{"staff_code":"NV01","__proto__":{"isAdmin":true}}', {
        'Content-Type': 'application/json',
      });
      assertError(protoRes, 400, 'UNSAFE_JSON_KEY', '__proto__ rejected');

      const ctorRes = await ctx.request('POST', '/api/auth/login', '{"staff_code":"NV01","constructor":{"prototype":{"polluted":true}}}', {
        'Content-Type': 'application/json',
      });
      assertError(ctorRes, 400, 'UNSAFE_JSON_KEY', 'constructor.prototype rejected');

      // sanitizeSpreadsheetCell escapes formula triggers while keeping pure negative number safe
      assert.strictEqual(security.sanitizeSpreadsheetCell(' =SUM(1,1)'), "' =SUM(1,1)");
      assert.strictEqual(security.sanitizeSpreadsheetCell('\n=1+1'), "'\n=1+1");
      assert.strictEqual(security.sanitizeSpreadsheetCell('\t@cmd'), "'\t@cmd");
      assert.strictEqual(security.sanitizeSpreadsheetCell('-1000'), '-1000');
    },
  },
  {
    id: 'T9-14',
    tier: 9,
    feature: 'F12',
    features: ['F10', 'F12'],
    name: 'Contracts #1 & #7: /api/health & /api/ready real probe w/ zero secret leaks; integrity-check endpoints return ok',
    async fn(ctx) {
      const h = await ctx.request('GET', '/api/health');
      assert.strictEqual(h.status, 200);
      assert.strictEqual(h.json.ok, true);
      assert.strictEqual(h.json.status, 'healthy');
      assert.strictEqual(h.json.counts, undefined, 'unauth /api/health must NOT leak DB counts');
      assert.strictEqual(h.json.storage, undefined, 'unauth /api/health must NOT leak storage engine');
      assert.ok(!h.text.includes('.db') && !h.text.includes('huong-viet.db'), 'unauth /api/health must NOT leak DB path');

      const r = await ctx.request('GET', '/api/ready');
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.ok, true);
      assert.strictEqual(typeof r.json.panic_lockdown, 'boolean');

      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      const gInt = await ctx.request('GET', '/api/admin/health/integrity', undefined, asHeaders(mgr));
      assert.strictEqual(gInt.status, 200);
      assert.strictEqual(gInt.json.ok, true);
      assert.strictEqual(gInt.json.integrity, 'ok');
      assert.deepStrictEqual(gInt.json.foreign_key_issues, []);

      const pInt = await ctx.request('POST', '/api/admin/db/integrity-check', {}, asHeaders(mgr));
      assert.strictEqual(pInt.status, 200);
      assert.strictEqual(pInt.json.ok, true);
      assert.strictEqual(pInt.json.integrity, 'ok');
      assert.deepStrictEqual(pInt.json.foreign_key_issues, []);
    },
  },
  {
    id: 'T9-15',
    tier: 9,
    feature: 'F12',
    features: ['F10', 'F12'],
    name: 'Contract #2: lossless JSON backup v2 w/ SHA-256 & no secrets; /api/admin/backup/sqlite owner-only valid SQLite stream',
    async fn(ctx) {
      const owner = await loginAs(ctx.baseUrl, 'NV00', '999999');
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');

      const bkRes = await ctx.request('GET', '/api/admin/backup', undefined, asHeaders(mgr));
      assert.strictEqual(bkRes.status, 200);
      assert.strictEqual(bkRes.json.schema_version, 2);
      assert.strictEqual(bkRes.json.includes_auth, false);
      const calcHash = crypto.createHash('sha256').update(JSON.stringify(bkRes.json.data), 'utf8').digest('hex');
      assert.strictEqual(bkRes.json.checksum_sha256, calcHash);
      assert.ok(Array.isArray(bkRes.json.data.invoices), 'backup v2 must include invoices');
      assert.ok(Array.isArray(bkRes.json.data.orders), 'backup v2 must include orders');
      assert.strictEqual(bkRes.json.data.staff_sessions, undefined, 'backup must NOT include staff_sessions');
      for (const s of bkRes.json.data.staff || []) {
        assert.strictEqual(s.pin_hash, undefined, 'default backup must strip pin_hash');
        assert.strictEqual(s.pin_salt, undefined, 'default backup must strip pin_salt');
      }

      // Manager blocked from SQLite binary snapshot
      const mgrSqlite = await ctx.request('GET', '/api/admin/backup/sqlite', undefined, asHeaders(mgr));
      assertError(mgrSqlite, 403, 'OWNER_ONLY', 'manager blocked from sqlite backup');

      // Owner downloads valid SQLite binary snapshot
      const ownSqlite = await ctx.request('GET', '/api/admin/backup/sqlite', undefined, asHeaders(owner));
      assert.strictEqual(ownSqlite.status, 200);
      assert.ok(ownSqlite.rawBuffer.length > 4096, 'expected non-empty sqlite snapshot');
      assert.strictEqual(ownSqlite.rawBuffer.subarray(0, 16).toString('utf8'), 'SQLite format 3\0');
    },
  },
  {
    id: 'T9-16',
    tier: 9,
    feature: 'F12',
    features: ['F10', 'F12'],
    name: 'Contract #3: validated restore rejects tampered checksum & bad PIN; valid owner restore creates pre-restore backup & revokes other sessions',
    async fn(ctx) {
      const owner = await loginAs(ctx.baseUrl, 'NV00', '999999');
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');

      const bkRes = await ctx.request('GET', '/api/admin/backup', undefined, asHeaders(owner));
      assert.strictEqual(bkRes.status, 200);
      const snapshot = bkRes.json;

      // Tampered checksum -> 400 CHECKSUM_MISMATCH
      const badCk = await ctx.request('POST', '/api/admin/restore', {
        schema_version: 2,
        checksum_sha256: '0'.repeat(64),
        data: snapshot.data,
        confirm: true,
        override_pin: '999999',
      }, asHeaders(owner));
      assertError(badCk, 400, 'CHECKSUM_MISMATCH', 'tampered checksum rejected');

      // Missing/wrong override_pin -> 400/403
      const badPin = await ctx.request('POST', '/api/admin/restore', {
        schema_version: 2,
        checksum_sha256: snapshot.checksum_sha256,
        data: snapshot.data,
        confirm: true,
        override_pin: '123456', // manager PIN must NOT satisfy ownerOnly override
      }, asHeaders(owner));
      assert.ok([400, 403].includes(badPin.status), `Expected 400/403 for non-owner override PIN, got ${badPin.status}`);

      // Mutate a setting after taking snapshot, then restore
      assert2xxOk(
        await ctx.request('PATCH', '/api/admin/settings', { receipt_footer: 'TEMP-AFTER-BACKUP' }, asHeaders(owner)),
        'mutate setting before restore'
      );

      const okRestore = assert2xxOk(
        await ctx.request('POST', '/api/admin/restore', {
          schema_version: 2,
          checksum_sha256: snapshot.checksum_sha256,
          data: snapshot.data,
          confirm: true,
          override_pin: '999999',
        }, asHeaders(owner)),
        'valid owner restore'
      );
      assert.ok(String(okRestore.pre_restore_backup || '').includes('pre-restore-'));
      const backupsDir = path.join(path.dirname(ctx.dbPath), 'backups');
      const bkFiles = fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir) : [];
      assert.ok(bkFiles.some((f) => f.startsWith('pre-restore-') && f.endsWith('.json')), 'pre-restore-*.json must exist in temp backups dir');

      // Restored setting reverted, owner still authenticated, manager session revoked (401)
      const afterSettings = assert2xxOk(await ctx.request('GET', '/api/admin/settings', undefined, asHeaders(owner)), 'owner stays logged in');
      assert.notStrictEqual(afterSettings.settings.receipt_footer, 'TEMP-AFTER-BACKUP');

      const mgrAfter = await ctx.request('GET', '/api/auth/me', undefined, asHeaders(mgr));
      assert.strictEqual(mgrAfter.json.authenticated, false, 'non-caller manager /api/auth/me must show unauthenticated');
      const mgrProtected = await ctx.request('GET', '/api/admin/settings', undefined, asHeaders(mgr));
      assert.strictEqual(mgrProtected.status, 401, 'non-caller manager protected endpoint must return 401 after restore');
    },
  },
  {
    id: 'T9-17',
    tier: 9,
    feature: 'F10',
    features: ['F10', 'F12'],
    name: 'Contract #4: active sessions list uses safe session_ref; single revoke & revoke-all kill REST (401) & WS (session:revoked)',
    async fn(ctx) {
      const owner = await loginAs(ctx.baseUrl, 'NV00', '999999');
      const cashier = await loginAs(ctx.baseUrl, 'NV02', '234567');
      const hall = await loginAs(ctx.baseUrl, 'NV07', '789012');

      const cashierWs = await ctx.connectWs({ headers: asHeaders(cashier) });
      const listRes = assert2xxOk(
        await ctx.request('GET', '/api/admin/sessions', undefined, asHeaders(owner)),
        'list active sessions'
      );
      const sessions = listRes.sessions || [];
      assert.ok(sessions.length >= 3);
      for (const s of sessions) {
        assert.ok(typeof s.session_ref === 'string' && s.session_ref.length >= 6 && s.session_ref.length <= 24);
        assert.strictEqual(s.token_hash, undefined, 'must never leak raw token_hash');
        assert.ok(!String(s.session_ref).includes(cashier.token), 'must never leak raw token');
      }

      const cashierEntry = sessions.find((s) => s.staff_code === 'NV02');
      assert.ok(cashierEntry, 'NV02 session present');

      // Single revoke kills cashier REST & WS
      const wsRevokePromise = cashierWs.waitForEvent('session:revoked', null, 4000);
      assert2xxOk(
        await ctx.request('DELETE', `/api/admin/sessions/${cashierEntry.session_ref}`, undefined, asHeaders(owner)),
        'single revoke NV02'
      );
      const revEv = await wsRevokePromise;
      assert.strictEqual(revEv.payload.scope, 'single');

      const cashierMe = await ctx.request('GET', '/api/auth/me', undefined, asHeaders(cashier));
      assert.strictEqual(cashierMe.json.authenticated, false, 'revoked NV02 /api/auth/me must show unauthenticated');
      const cashierProt = await ctx.request('GET', '/api/alerts', undefined, asHeaders(cashier));
      assert.strictEqual(cashierProt.status, 401, 'revoked NV02 REST must return 401');

      // revoke-all (keep_current: true) kills hall while keeping owner alive
      assert2xxOk(
        await ctx.request('POST', '/api/admin/sessions/revoke-all', { keep_current: true }, asHeaders(owner)),
        'revoke all sessions keeping owner'
      );
      const hallMe = await ctx.request('GET', '/api/auth/me', undefined, asHeaders(hall));
      assert.strictEqual(hallMe.json.authenticated, false, 'hall /api/auth/me must show unauthenticated after revoke-all');
      const hallProt = await ctx.request('GET', '/api/alerts', undefined, asHeaders(hall));
      assert.strictEqual(hallProt.status, 401, 'hall session revoked by revoke-all');
      const ownerMe = await ctx.request('GET', '/api/auth/me', undefined, asHeaders(owner));
      assert.strictEqual(ownerMe.status, 200);
      assert.strictEqual(ownerMe.json.authenticated, true, 'owner session kept alive');
    },
  },
  {
    id: 'T9-18',
    tier: 9,
    feature: 'F10',
    features: ['F1', 'F10', 'F12'],
    name: 'Contract #5: panic lockdown broadcasts security:lockdown, blocks public mutations 503 SERVICE_LOCKDOWN while POS/KDS/ready work',
    async fn(ctx) {
      const owner = await loginAs(ctx.baseUrl, 'NV00', '999999');
      const anonWs = await ctx.connectWs({ anonymous: true });
      const qrToken = await getTableQrToken(ctx.baseUrl, owner.cookieHeader, '01', { fresh: true });
      const preOrd = assert2xxOk(
        await ctx.request('POST', '/api/orders', { table_code: '01', items: [{ item_id: 'pho-bo', qty: 1 }] }, asHeaders(owner)),
        'open pre-lockdown order'
      );
      const preOrdId = (preOrd.order || preOrd).id;

      const lockEvP = anonWs.waitForEvent('security:lockdown', (e) => e.payload && e.payload.enabled === true, 4000);
      assert2xxOk(
        await ctx.request('POST', '/api/admin/security/lockdown', {
          enabled: true,
          message: 'Tạm khóa kiểm thử khẩn cấp',
        }, asHeaders(owner)),
        'enable panic lockdown'
      );
      const lockEv = await lockEvP;
      assert.strictEqual(lockEv.payload.message, 'Tạm khóa kiểm thử khẩn cấp');

      // All 5 public mutation endpoints -> 503 SERVICE_LOCKDOWN
      for (const [label, pathStr, body] of [
        ['orders', '/api/orders', { table_code: '02', qr_token: qrToken, items: [{ item_id: 'pho-bo', qty: 1 }] }],
        ['orders/:id/items', `/api/orders/${preOrdId}/items`, { qr_token: qrToken, items: [{ item_id: 'tra-chanh', qty: 1 }] }],
        ['pay-claim', '/api/qr/pay-claim', { table_code: '01', qr_token: qrToken, split_mode: 'full' }],
        ['alerts', '/api/alerts', { table_code: '01', type: 'call_waiter' }],
        ['reservations', '/api/reservations', { customer_name: 'Khách', phone: '0901234567', reserve_date: '2027-01-01', reserve_time: '18:00', guest_count: 2 }],
      ]) {
        const res = await ctx.request('POST', pathStr, body);
        assertError(res, 503, 'SERVICE_LOCKDOWN', `lockdown blocks public ${label}`);
      }

      // Internal POS & /api/ready remain functional
      assert2xxOk(
        await ctx.request('POST', `/api/orders/${preOrdId}/items`, { items: [{ item_id: 'tra-chanh', qty: 1 }] }, asHeaders(owner)),
        'internal POS still adds items during lockdown'
      );
      const ready = await ctx.request('GET', '/api/ready');
      assert.strictEqual(ready.status, 200);
      assert.strictEqual(ready.json.panic_lockdown, true);

      // Disabling restores public ordering
      assert2xxOk(
        await ctx.request('POST', '/api/admin/security/lockdown', { enabled: false }, asHeaders(owner)),
        'disable panic lockdown'
      );
      const qrToken02 = await getTableQrToken(ctx.baseUrl, owner.cookieHeader, '02', { fresh: true });
      assert2xxOk(
        await ctx.request('POST', '/api/orders', { table_code: '02', qr_token: qrToken02, items: [{ item_id: 'tra-chanh', qty: 1 }] }),
        'public ordering works again after disabling lockdown'
      );
    },
  },
  {
    id: 'T9-19',
    tier: 9,
    feature: 'F10',
    features: ['F1', 'F7', 'F10'],
    name: 'Contract #6: Idempotency-Key replays cached order/checkout (X-Idempotent-Replay: 1) & rejects reused key with different body (409)',
    async fn(ctx) {
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      const ordKey = `idem-ord-${Date.now()}`;
      const ordBody = { table_code: '03', items: [{ item_id: 'pho-bo', qty: 1 }] };

      const o1 = await ctx.request('POST', '/api/orders', ordBody, asHeaders(mgr, { 'Idempotency-Key': ordKey }));
      assert.strictEqual(o1.status, 201);
      const o2 = await ctx.request('POST', '/api/orders', ordBody, asHeaders(mgr, { 'Idempotency-Key': ordKey }));
      assert.strictEqual(o2.status, 201);
      assert.strictEqual(o2.headers['x-idempotent-replay'], '1');
      assert.strictEqual((o2.json.order || o2.json).id, (o1.json.order || o1.json).id);

      // Reuse key with different payload -> 409 IDEMPOTENCY_KEY_REUSED
      const conflict = await ctx.request('POST', '/api/orders', { table_code: '04', items: [{ item_id: 'tra-chanh', qty: 1 }] }, asHeaders(mgr, { 'Idempotency-Key': ordKey }));
      assertError(conflict, 409, 'IDEMPOTENCY_KEY_REUSED', 'reusing idempotency key with different body');

      // Checkout idempotency replay -> only 1 invoice
      const orderId = (o1.json.order || o1.json).id;
      const coKey = `idem-co-${Date.now()}`;
      const coBody = { payment_method: 'cash', amount_received: 500000, unserved_action: 'serve_all' };
      const c1 = await ctx.request('POST', `/api/orders/${orderId}/checkout`, coBody, asHeaders(mgr, { 'Idempotency-Key': coKey }));
      assert2xxOk(c1, 'first checkout');
      const c2 = await ctx.request('POST', `/api/orders/${orderId}/checkout`, coBody, asHeaders(mgr, { 'Idempotency-Key': coKey }));
      assert2xxOk(c2, 'replayed checkout');
      assert.strictEqual(c2.headers['x-idempotent-replay'], '1');
      assert.strictEqual(c2.json.invoice.id, c1.json.invoice.id);

      const invs = assert2xxOk(await ctx.request('GET', '/api/admin/invoices?limit=50', undefined, asHeaders(mgr)), 'check invoices');
      const matches = (invs.items || invs.invoices || []).filter((i) => i.order_id === orderId);
      assert.strictEqual(matches.length, 1, 'Expected exactly 1 invoice after idempotent replay');
    },
  },
  {
    id: 'T9-20',
    tier: 9,
    feature: 'F12',
    features: ['F10', 'F12'],
    name: 'BE-010 corrupt JSON quarantined to .corrupt-*; BE-030 scripts/unlock-staff.js unlocks locked account cleanly',
    async fn(ctx) {
      // Confirm live server responds before isolated file tests
      const ready = await ctx.request('GET', '/api/ready');
      assert.strictEqual(ready.status, 200);

      const isoDir = path.join(ctx.scratchDir, `t9_20_iso_${Date.now()}`);
      fs.mkdirSync(isoDir, { recursive: true });
      try {
        // BE-010: corrupt JSON store must be quarantined (.corrupt-*) and throw instead of silently wiping
        const jsonBase = path.join(isoDir, 'corrupt-store.db');
        fs.writeFileSync(jsonBase + '.json', '{BROKEN_JSON!!!', 'utf8');
        assert.throws(() => {
          dbMod.createDatabase({ dbPath: jsonBase, forceJsonFallback: true });
        });
        const files = fs.readdirSync(isoDir);
        assert.ok(files.some((f) => f.startsWith('corrupt-store.db.json.corrupt-')), `Expected .corrupt-* backup file, got ${JSON.stringify(files)}`);

        // BE-030: lock NV00 on a temp SQLite copy, then unlock via scripts/unlock-staff.js CLI
        const unlockDb = path.join(isoDir, 'unlock.db');
        fs.copyFileSync(ctx.dbPath, unlockDb);
        const rawDb = new DatabaseSync(unlockDb);
        try {
          rawDb.prepare("UPDATE staff SET failed_attempts = 5, locked_until = ? WHERE staff_code = 'NV00'").run(
            new Date(Date.now() + 600000).toISOString()
          );
        } finally {
          rawDb.close();
        }

        const out = execFileSync(process.execPath, [UNLOCK_SCRIPT, 'NV00', '--db', unlockDb], {
          cwd: MON_VIET_DIR,
          encoding: 'utf8',
        });
        assert.ok(out.includes('NV00'));

        const checkDb = new DatabaseSync(unlockDb);
        try {
          const row = checkDb.prepare("SELECT failed_attempts, locked_until FROM staff WHERE staff_code = 'NV00'").get();
          assert.strictEqual(row.failed_attempts, 0);
          assert.strictEqual(row.locked_until, null);
        } finally {
          checkDb.close();
        }
      } finally {
        fs.rmSync(isoDir, { recursive: true, force: true });
      }
    },
  },
  {
    id: 'T9-21',
    tier: 9,
    feature: 'F12',
    features: ['F1', 'F7', 'F10', 'F12'],
    timeoutMs: 60000,
    name: 'Live Browser Emergency UI: /pos 1440x900 no overflow & nav>200px, /admin emergency controls, /order lockdown banner toggle & zero TDZ',
    async fn(ctx) {
      const owner = await loginAs(ctx.baseUrl, 'NV00', '999999');
      const qrToken = await getTableQrToken(ctx.baseUrl, owner.cookieHeader, '01', { fresh: true });

      // 1. /pos @ 1440x900: no horizontal overflow and .hv-screen-nav > 200px
      const { page: pPage, monitor: pMon } = await ctx.newPage({ width: 1440, height: 900, anonymous: true });
      await pPage.setCookie({ name: owner.cookieName, value: owner.token, url: ctx.baseUrl, httpOnly: true, sameSite: 'Lax' });
      await pPage.goto(`${ctx.baseUrl}/pos`, { waitUntil: 'networkidle0', timeout: 15000 });
      await pPage.waitForSelector('.hv-screen-nav', { timeout: 6000 });
      const posLayout = await pPage.evaluate(() => {
        const nav = document.querySelector('.hv-screen-nav');
        return {
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          navWidth: nav ? Math.round(nav.getBoundingClientRect().width) : 0,
        };
      });
      assert.ok(posLayout.scrollWidth <= posLayout.clientWidth, `/pos overflowed horizontally: ${posLayout.scrollWidth} > ${posLayout.clientWidth}`);
      assert.ok(posLayout.navWidth > 200, `.hv-screen-nav collapsed to ${posLayout.navWidth}px`);
      pMon.assertClean('/pos 1440x900 layout');
      await pPage.close();

      // 2. Unauth /admin?tab=staff (isolated browser context) shows login gate with ZERO 401 console errors
      const anonCtx = await ctx.createBrowserContext();
      const { page: uPage, monitor: uMon } = await ctx.newPage({ context: anonCtx, width: 1440, height: 900, anonymous: true });
      await uPage.goto(`${ctx.baseUrl}/admin?tab=staff`, { waitUntil: 'networkidle0', timeout: 15000 });
      await uPage.waitForSelector('#hv-auth-gate', { timeout: 6000 });
      uMon.assertClean('unauth /admin?tab=staff zero 401 console errors');
      await uPage.close();

      // 3. Authenticated Owner /admin shows all emergency UI controls
      const { page: aPage, monitor: aMon } = await ctx.newPage({ width: 1440, height: 900, anonymous: true });
      await aPage.setCookie({ name: owner.cookieName, value: owner.token, url: ctx.baseUrl, httpOnly: true, sameSite: 'Lax' });
      await aPage.goto(`${ctx.baseUrl}/admin`, { waitUntil: 'networkidle0', timeout: 15000 });
      await aPage.waitForSelector('#tab-btn-settings', { timeout: 6000 });

      await aPage.click('#tab-btn-settings');
      await aPage.waitForSelector('#btn-db-integrity', { visible: true, timeout: 5000 });
      const dbBtns = await aPage.evaluate(() => ({
        integrity: Boolean(document.getElementById('btn-db-integrity')),
        sqlite: Boolean(document.getElementById('btn-download-sqlite-backup') && !document.getElementById('btn-download-sqlite-backup').hidden),
        restore: Boolean(document.getElementById('btn-open-restore') && !document.getElementById('btn-open-restore').hidden),
      }));
      assert.deepStrictEqual(dbBtns, { integrity: true, sqlite: true, restore: true });

      await aPage.click('#tab-btn-invoices');
      await aPage.waitForSelector('#subtab-inv-audit', { visible: true, timeout: 5000 });
      await aPage.click('#subtab-inv-audit');
      await aPage.waitForSelector('#audit-sessions-card', { visible: true, timeout: 5000 });

      await aPage.click('#tab-btn-features');
      await aPage.waitForSelector('#lockdown-control-card', { visible: true, timeout: 5000 });
      aMon.assertClean('/admin emergency UI controls');
      await aPage.close();

      // 4. /order?ban=01&t=... shows #ov-lockdown-banner when ON and hides when OFF, zero pageerrors
      assert2xxOk(
        await ctx.request('POST', '/api/admin/security/lockdown', { enabled: true, message: 'Khóa thử nghiệm UI' }, asHeaders(owner)),
        'turn lockdown ON for browser test'
      );
      const { page: oPage, monitor: oMon } = await ctx.newPage({ context: anonCtx, width: 390, height: 844, anonymous: true });
      await oPage.goto(`${ctx.baseUrl}/order?ban=01&t=${encodeURIComponent(qrToken)}`, { waitUntil: 'networkidle0', timeout: 15000 });
      await oPage.waitForSelector('#ov-lockdown-banner', { visible: true, timeout: 6000 });
      const bannerText = await oPage.evaluate(() => document.getElementById('ov-lockdown-banner')?.textContent || '');
      assert.ok(bannerText.includes('Khóa thử nghiệm UI'), `Expected lockdown message in banner, got '${bannerText}'`);

      assert2xxOk(
        await ctx.request('POST', '/api/admin/security/lockdown', { enabled: false }, asHeaders(owner)),
        'turn lockdown OFF for browser test'
      );
      await oPage.waitForFunction(() => {
        const el = document.getElementById('ov-lockdown-banner');
        return !el || el.hidden || getComputedStyle(el).display === 'none';
      }, { timeout: 6000 });
      oMon.assertClean('/order lockdown banner & zero TDZ/pageerrors');
      await oPage.close();
    },
  },
];

module.exports = {
  tier: 9,
  name: 'Defensive Red-Team Hardening & Emergency Resilience Regression Suite',
  tests,
};
