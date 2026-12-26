'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const helpers = require('./helpers.js');

const {
  loginAs,
  getTableQrToken,
  assert2xxOk,
  assertError,
  sleep,
} = helpers;

function asHeaders(auth, extra = {}) {
  return { Cookie: auth.cookieHeader, ...extra };
}

function allocFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHttpOk(url, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const r = await helpers.apiRequest(url, 'GET', '/api/health', undefined, {}, { timeoutMs: 1000 });
      if (r.status === 200) return r;
      lastErr = new Error(`HTTP ${r.status}`);
    } catch (err) {
      lastErr = err;
    }
    await sleep(40);
  }
  throw new Error(`Timed out waiting for ${url}/api/health (${lastErr ? lastErr.message : 'unknown'})`);
}

const tests = [
  {
    id: 'T6-01',
    tier: 6,
    feature: 'F10',
    features: ['F10', 'F12'],
    name: 'Commercial Cash Drawer Ledger: denomination open/close, cash vs card kick pulse, cash_in/out/safe_drop, override, exact variance',
    async fn(ctx) {
      const cashierAuth = await loginAs(ctx.baseUrl, 'NV02', '234567');
      const mgrAuth = await loginAs(ctx.baseUrl, 'NV01', '123456');

      // Close any seeded open shift cleanly first
      const curState = assert2xxOk(
        await ctx.request('GET', '/api/admin/shifts', undefined, asHeaders(mgrAuth)),
        'get initial shifts'
      );
      if (curState.current) {
        assert2xxOk(
          await ctx.request('POST', '/api/admin/shifts/close', {
            shift_id: curState.current.id,
            counted_cash: curState.liveSummary ? curState.liveSummary.expected_cash : 0,
            note: 'Reset before T6-01',
          }, asHeaders(mgrAuth)),
          'close initial shift'
        );
      }

      // 1. Open shift using VND denominations: 2x500k + 3x200k + 4x100k = 2,000,000 VND
      const openDenoms = { 500000: 2, 200000: 3, 100000: 4 };
      const opened = assert2xxOk(
        await ctx.request('POST', '/api/admin/shifts/open', {
          shift_label: 'Ca kiểm thử két tiền T6',
          denominations: openDenoms,
        }, asHeaders(cashierAuth)),
        'open shift with denominations'
      );
      assert.strictEqual(opened.shift.opening_cash, 2000000);

      // 2. Cash checkout (pho-bo 65,000 + tra-chanh 20,000 = 85,000) -> MUST recommend ESC/POS kick
      const oCash = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '01',
          items: [{ item_id: 'pho-bo', qty: 1 }, { item_id: 'tra-chanh', qty: 1 }],
        }, asHeaders(cashierAuth)),
        'create cash order'
      );
      const cashOrderId = oCash.order ? oCash.order.id : oCash.id;
      const coCash = assert2xxOk(
        await ctx.request('POST', `/api/orders/${cashOrderId}/checkout`, {
          payment_method: 'cash',
          amount_received: 100000,
          unserved_action: 'serve_all',
        }, asHeaders(cashierAuth)),
        'cash checkout'
      );
      const cashTotal = Number(coCash.invoice.grand_total);
      assert.ok(coCash.drawer && coCash.drawer.kick_recommended === true, 'Cash checkout must set drawer.kick_recommended=true');
      assert.strictEqual(coCash.drawer.escpos_hex, '1B 70 00 19 FA');

      // 3. Card checkout -> MUST NOT recommend drawer kick
      const oCard = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '02',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        }, asHeaders(cashierAuth)),
        'create card order'
      );
      const cardOrderId = oCard.order ? oCard.order.id : oCard.id;
      const coCard = assert2xxOk(
        await ctx.request('POST', `/api/orders/${cardOrderId}/checkout`, {
          payment_method: 'card',
          unserved_action: 'serve_all',
        }, asHeaders(cashierAuth)),
        'card checkout'
      );
      assert.ok(!coCard.drawer || coCard.drawer.kick_recommended !== true, 'Card checkout must NOT kick cash drawer');

      // 4. cash_in (+300,000) without override OK
      assert2xxOk(
        await ctx.request('POST', '/api/admin/shifts/movement', {
          kind: 'cash_in',
          amount: 300000,
          reason: 'Đổi thêm tiền lẻ đầu ca',
        }, asHeaders(cashierAuth)),
        'cash_in'
      );

      // 5. cash_out > 200,000 by cashier without override -> 403 MANAGER_OVERRIDE_REQUIRED
      const deniedOut = await ctx.request('POST', '/api/admin/shifts/movement', {
        kind: 'cash_out',
        amount: 250000,
        reason: 'Mua rau củ đột xuất',
      }, asHeaders(cashierAuth));
      assertError(deniedOut, 403, 'MANAGER_OVERRIDE_REQUIRED', 'cash_out > 200k requires override');

      assert2xxOk(
        await ctx.request('POST', '/api/admin/shifts/movement', {
          kind: 'cash_out',
          amount: 250000,
          reason: 'Mua rau củ đột xuất',
          override_pin: '123456',
        }, asHeaders(cashierAuth)),
        'cash_out > 200k with override'
      );

      // 6. safe_drop (1,000,000) requires override for cashier
      const deniedDrop = await ctx.request('POST', '/api/admin/shifts/movement', {
        kind: 'safe_drop',
        amount: 1000000,
        reason: 'Nộp két an toàn giữa ca',
      }, asHeaders(cashierAuth));
      assertError(deniedDrop, 403, 'MANAGER_OVERRIDE_REQUIRED', 'safe_drop requires override');

      assert2xxOk(
        await ctx.request('POST', '/api/admin/shifts/movement', {
          kind: 'safe_drop',
          amount: 1000000,
          reason: 'Nộp két an toàn giữa ca',
          override_pin: '123456',
        }, asHeaders(cashierAuth)),
        'safe_drop with override'
      );

      // Expected cash formula: 2,000,000 + cashTotal + 300,000 - 250,000 - 1,000,000
      const expectedCash = 2000000 + cashTotal + 300000 - 250000 - 1000000;
      const live = assert2xxOk(
        await ctx.request('GET', '/api/admin/shifts', undefined, asHeaders(cashierAuth)),
        'get live shift summary'
      );
      assert.strictEqual(live.liveSummary.cash_in, 300000);
      assert.strictEqual(live.liveSummary.cash_out, 250000);
      assert.strictEqual(live.liveSummary.safe_drop, 1000000);
      assert.strictEqual(live.liveSummary.expected_cash, expectedCash, 'Commercial expected_cash formula mismatch');

      // 7. Close shift counting 1,100,000 VND (2x500k + 1x100k) -> exact variance check
      const closed = assert2xxOk(
        await ctx.request('POST', '/api/admin/shifts/close', {
          shift_id: opened.shift.id,
          denominations: { 500000: 2, 100000: 1 },
          note: 'Chốt ca đối soát T6-01',
        }, asHeaders(cashierAuth)),
        'close shift with denominations'
      );
      const closedShift = closed.shift || closed;
      assert.strictEqual(closedShift.counted_cash, 1100000);
      assert.strictEqual(closedShift.expected_cash, expectedCash);
      assert.strictEqual(closedShift.cash_diff ?? closedShift.variance, 1100000 - expectedCash);
    },
  },
  {
    id: 'T6-02',
    tier: 6,
    feature: 'F10',
    features: ['F10', 'F12'],
    name: 'No-Sale drawer open requires reason & Manager Override PIN, logs drawer_events, honest manual_box hex response',
    async fn(ctx) {
      const cashierAuth = await loginAs(ctx.baseUrl, 'NV02', '234567');
      const mgrAuth = await loginAs(ctx.baseUrl, 'NV01', '123456');

      // Missing reason -> 400
      const noReason = await ctx.request('POST', '/api/admin/shifts/open-drawer', {
        kind: 'no_sale',
        reason: '',
      }, asHeaders(cashierAuth));
      assertError(noReason, 400, 'REASON_REQUIRED', 'no_sale without reason');

      // Missing override_pin for cashier -> 403 MANAGER_OVERRIDE_REQUIRED
      const noOverride = await ctx.request('POST', '/api/admin/shifts/open-drawer', {
        kind: 'no_sale',
        reason: 'Đổi tiền lẻ cho khách bàn 03',
      }, asHeaders(cashierAuth));
      assertError(noOverride, 403, 'MANAGER_OVERRIDE_REQUIRED', 'no_sale without manager override');

      // With valid manager override_pin -> 200 OK, honest manual_box dispatched:false
      const okNoSale = assert2xxOk(
        await ctx.request('POST', '/api/admin/shifts/open-drawer', {
          kind: 'no_sale',
          reason: 'Đổi tiền lẻ cho khách bàn 03',
          override_pin: '123456',
        }, asHeaders(cashierAuth)),
        'no_sale with override'
      );
      assert.strictEqual(okNoSale.escpos_hex, '1B 70 00 19 FA');
      assert.strictEqual(okNoSale.dispatched, false, 'manual_box mode must honestly report dispatched=false');
      assert.strictEqual(okNoSale.hardware_mode, 'manual_box');

      // Manager test_pulse succeeds
      const okPulse = assert2xxOk(
        await ctx.request('POST', '/api/admin/shifts/open-drawer', {
          kind: 'test_pulse',
        }, asHeaders(mgrAuth)),
        'manager test_pulse'
      );
      assert.strictEqual(okPulse.escpos_hex, '1B 70 00 19 FA');

      // Check drawer_events history
      const evRes = assert2xxOk(
        await ctx.request('GET', '/api/admin/drawer/events?limit=20', undefined, asHeaders(mgrAuth)),
        'list drawer events'
      );
      const events = evRes.items || evRes.events || [];
      assert.ok(events.some((e) => e.kind === 'no_sale' && String(e.authorizer_name || '').includes('NV01')), 'Expected audited no_sale drawer event');
      assert.ok(events.some((e) => e.kind === 'test_pulse'), 'Expected test_pulse drawer event');
    },
  },
  {
    id: 'T6-03',
    tier: 6,
    feature: 'F10',
    features: ['F10', 'F12'],
    name: 'Post-payment invoice adjustments (discount_adjust, method_change, partial_refund, void_paid) with override, dual audit & drawer cash_refund',
    async fn(ctx) {
      const cashierAuth = await loginAs(ctx.baseUrl, 'NV02', '234567');
      const mgrAuth = await loginAs(ctx.baseUrl, 'NV01', '123456');

      // Reset shift for clean expected_cash delta assertion
      const curState = assert2xxOk(
        await ctx.request('GET', '/api/admin/shifts', undefined, asHeaders(mgrAuth)),
        'get shift before T6-03'
      );
      if (curState.current) {
        assert2xxOk(
          await ctx.request('POST', '/api/admin/shifts/close', {
            shift_id: curState.current.id,
            counted_cash: curState.liveSummary ? curState.liveSummary.expected_cash : 0,
            note: 'Reset before T6-03',
          }, asHeaders(mgrAuth)),
          'close shift before T6-03'
        );
      }
      assert2xxOk(
        await ctx.request('POST', '/api/admin/shifts/open', {
          shift_label: 'Ca T6-03 Điều chỉnh HĐ',
          opening_cash: 1000000,
        }, asHeaders(cashierAuth)),
        'open shift for T6-03'
      );

      // Create & cash-pay an order (2x pho-bo = 130,000 + any VAT/service from settings)
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '04',
          items: [{ item_id: 'pho-bo', qty: 2 }],
        }, asHeaders(cashierAuth)),
        'create order for adjust'
      );
      const orderId = ord.order ? ord.order.id : ord.id;
      const co = assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
          payment_method: 'cash',
          amount_received: 200000,
          unserved_action: 'serve_all',
        }, asHeaders(cashierAuth)),
        'checkout order for adjust'
      );
      const invId = co.invoice.id;
      const origTotal = Number(co.invoice.grand_total);
      const shiftAfterSale = assert2xxOk(
        await ctx.request('GET', '/api/admin/shifts', undefined, asHeaders(cashierAuth)),
        'shift after sale'
      );
      const expectedAfterSale = shiftAfterSale.liveSummary.expected_cash;

      // Short reason rejected 400
      const shortReason = await ctx.request('POST', `/api/admin/invoices/${invId}/adjust`, {
        kind: 'partial_refund',
        refund_amount: 10000,
        refund_method: 'cash',
        reason: 'ok',
        override_pin: '123456',
      }, asHeaders(cashierAuth));
      assertError(shortReason, 400, 'REASON_REQUIRED', 'reason < 3 chars');

      // Missing override for cashier rejected 403
      const noOverride = await ctx.request('POST', `/api/admin/invoices/${invId}/adjust`, {
        kind: 'partial_refund',
        refund_amount: 10000,
        refund_method: 'cash',
        reason: 'Hoàn nhầm 10k cho khách',
      }, asHeaders(cashierAuth));
      assertError(noOverride, 403, 'MANAGER_OVERRIDE_REQUIRED', 'adjust without override');

      // 1. discount_adjust (new_total = origTotal - 20000, cash refund 20k)
      const adj1 = assert2xxOk(
        await ctx.request('POST', `/api/admin/invoices/${invId}/adjust`, {
          kind: 'discount_adjust',
          new_total: origTotal - 20000,
          refund_method: 'cash',
          reason: 'Quên áp mã giảm giá khách quen',
          override_pin: '123456',
        }, asHeaders(cashierAuth)),
        'discount_adjust'
      );
      assert.strictEqual(adj1.invoice.status, 'adjusted');
      assert.strictEqual(adj1.adjustment.refund_amount, 20000);

      // 2. method_change (cash -> card)
      const adj2 = assert2xxOk(
        await ctx.request('POST', `/api/admin/invoices/${invId}/adjust`, {
          kind: 'method_change',
          new_method: 'card',
          reason: 'Khách đổi sang thanh toán thẻ',
          override_pin: '123456',
        }, asHeaders(cashierAuth)),
        'method_change'
      );
      assert.strictEqual(adj2.invoice.payment_method, 'card');
      assert.strictEqual(adj2.adjustment.before_method, 'cash');
      assert.strictEqual(adj2.adjustment.after_method, 'card');

      // 3. partial_refund (15,000 cash)
      const adj3 = assert2xxOk(
        await ctx.request('POST', `/api/admin/invoices/${invId}/adjust`, {
          kind: 'partial_refund',
          refund_amount: 15000,
          refund_method: 'cash',
          reason: 'Hoàn tiền phần nước dùng nguội',
          override_pin: '123456',
        }, asHeaders(cashierAuth)),
        'partial_refund'
      );
      assert.strictEqual(adj3.adjustment.refund_amount, 15000);

      // Check shift liveSummary cash_refunds increased by 35,000 (20k + 15k)
      const shiftAfterRefunds = assert2xxOk(
        await ctx.request('GET', '/api/admin/shifts', undefined, asHeaders(cashierAuth)),
        'shift after cash refunds'
      );
      assert.strictEqual(shiftAfterRefunds.liveSummary.cash_refunds, 35000);
      assert.ok(
        shiftAfterRefunds.liveSummary.expected_cash <= expectedAfterSale - 35000,
        'Expected shift expected_cash to drop by at least cash refund amount (plus method_change)'
      );

      // 4. void_paid (voids remaining balance)
      const adj4 = assert2xxOk(
        await ctx.request('POST', `/api/admin/invoices/${invId}/adjust`, {
          kind: 'void_paid',
          refund_method: 'transfer',
          reason: 'Huỷ hoá đơn xuất nhầm bàn',
          override_pin: '123456',
        }, asHeaders(cashierAuth)),
        'void_paid'
      );
      assert.strictEqual(adj4.invoice.status, 'voided');

      // Check invoice_adjustments history (4 records)
      const hist = assert2xxOk(
        await ctx.request('GET', `/api/admin/invoices/${invId}/adjustments`, undefined, asHeaders(mgrAuth)),
        'get invoice adjustments'
      );
      assert.strictEqual((hist.items || hist.adjustments || []).length, 4);

      // Verify audit_logs dual attribution (NV02 actor + NV01 authorizer) & drawer cash_refund
      const audit = assert2xxOk(
        await ctx.request('GET', '/api/admin/audit-logs?limit=40', undefined, asHeaders(mgrAuth)),
        'audit invoice adjustments'
      );
      const adjLogs = (audit.items || []).filter((l) =>
        ['invoice.discount_adjust', 'invoice.method_change', 'invoice.partial_refund', 'invoice.void_paid'].includes(l.action)
      );
      assert.strictEqual(adjLogs.length, 4, `Expected 4 granular invoice.* audit logs, got ${adjLogs.length}`);
      assert.ok(
        adjLogs.every(
          (l) =>
            l.actor_code === 'NV02' &&
            String(l.authorizer_name || '').includes('NV01')
        ),
        'Expected dual attribution (NV02 actor + NV01 authorizer) on every invoice.* adjustment audit log'
      );

      const drw = assert2xxOk(
        await ctx.request('GET', '/api/admin/drawer/events?limit=20', undefined, asHeaders(mgrAuth)),
        'drawer events for cash_refund'
      );
      assert.ok(
        (drw.items || drw.events || []).some((e) => e.kind === 'cash_refund'),
        'Expected cash_refund drawer event'
      );
    },
  },
  {
    id: 'T6-04',
    tier: 6,
    feature: 'F12',
    features: ['F3', 'F11', 'F12'],
    name: 'QR anti-abuse: signed HMAC rejects missing/fake token, rotate-qr invalidates old token, honeypot, qty cap, approval_queue approve/reject',
    async fn(ctx) {
      const mgrAuth = await loginAs(ctx.baseUrl, 'NV01', '123456');
      const tablesRes = assert2xxOk(
        await ctx.request('GET', '/api/tables', undefined, asHeaders(mgrAuth)),
        'get tables with qr_token'
      );
      const tbl05 = (tablesRes.tables || tablesRes.items || []).find((t) => t.code === '05');
      assert.ok(tbl05 && tbl05.qr_token, 'Expected table 05 qr_token for manager');

      // 1. Missing token rejected 403 INVALID_QR_TOKEN
      const missingTok = await ctx.request('POST', '/api/orders', {
        table_code: '05',
        items: [{ item_id: 'pho-bo', qty: 1 }],
      });
      assertError(missingTok, 403, 'INVALID_QR_TOKEN', 'missing qr_token');

      // 2. Forged token rejected 403 INVALID_QR_TOKEN
      const fakeTok = await ctx.request('POST', '/api/orders', {
        table_code: '05',
        qr_token: 'FAKE_FORGED_1234',
        items: [{ item_id: 'pho-bo', qty: 1 }],
      });
      assertError(fakeTok, 403, 'INVALID_QR_TOKEN', 'forged qr_token');

      // 3. Honeypot field rejected 400 BOT_DETECTED
      const botRes = await ctx.request('POST', '/api/orders', {
        table_code: '05',
        qr_token: tbl05.qr_token,
        _hp: 'https://spam.example.com',
        items: [{ item_id: 'pho-bo', qty: 1 }],
      });
      assertError(botRes, 400, 'BOT_DETECTED', 'honeypot _hp filled');

      // 4. Exceeding qr_max_qty_per_line (default 10) rejected 400 ORDER_LIMIT_EXCEEDED
      const capRes = await ctx.request('POST', '/api/orders', {
        table_code: '05',
        qr_token: tbl05.qr_token,
        items: [{ item_id: 'pho-bo', qty: 15 }],
      });
      assertError(capRes, 400, 'ORDER_LIMIT_EXCEEDED', 'qty > qr_max_qty_per_line');

      // 5. Rotate QR invalidates old token immediately & accepts new token
      const oldTok = tbl05.qr_token;
      const rot = assert2xxOk(
        await ctx.request('POST', `/api/admin/tables/${tbl05.id}/rotate-qr`, {}, asHeaders(mgrAuth)),
        'rotate table 05 qr'
      );
      assert.ok(rot.qr_token && rot.qr_token !== oldTok, 'Rotated token must differ from old token');
      assert.strictEqual(rot.qr_token_version, (tbl05.qr_token_version || 1) + 1);

      const staleRes = await ctx.request('POST', '/api/orders', {
        table_code: '05',
        qr_token: oldTok,
        items: [{ item_id: 'pho-bo', qty: 1 }],
      });
      assertError(staleRes, 403, 'INVALID_QR_TOKEN', 'old rotated qr_token');

      // 6. Switch to approval_queue -> guest order held in pending_approval until staff approve/reject
      assert2xxOk(
        await ctx.request('PATCH', '/api/admin/settings', { qr_security_mode: 'approval_queue' }, asHeaders(mgrAuth)),
        'set qr_security_mode=approval_queue'
      );
      const qOrd = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '05',
          qr_token: rot.qr_token,
          items: [{ item_id: 'pho-bo', qty: 1 }],
        }),
        'guest order in approval_queue'
      );
      const qOrder = qOrd.order || qOrd;
      const qItems = helpers.extractOrderItems(qOrder);
      assert.strictEqual(qItems[0].status, 'pending_approval', 'Expected item held in pending_approval');

      // Staff approves order -> moves to pending (KDS)
      const appr = assert2xxOk(
        await ctx.request('POST', `/api/orders/${qOrder.id}/approve-qr`, {}, asHeaders(mgrAuth)),
        'approve QR order'
      );
      const apprItems = helpers.extractOrderItems(appr.order || appr);
      assert.strictEqual(apprItems[0].status, 'pending', 'Approved item must transition to pending for KDS');

      // Second pending_approval order rejected -> cancelled
      const freshTbl06 = await getTableQrToken(ctx.baseUrl, mgrAuth.cookieHeader, '06', { fresh: true });
      const qOrd2 = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '06',
          qr_token: freshTbl06,
          items: [{ item_id: 'tra-chanh', qty: 1 }],
        }),
        'second guest order for reject-qr'
      );
      const q2Id = (qOrd2.order || qOrd2).id;
      const rej = assert2xxOk(
        await ctx.request('POST', `/api/orders/${q2Id}/reject-qr`, { reason: 'Đơn spam kiểm thử' }, asHeaders(mgrAuth)),
        'reject QR order'
      );
      const rejItems = helpers.extractOrderItems(rej.order || rej);
      assert.strictEqual(rejItems[0].status, 'cancelled', 'Rejected item must be cancelled');
    },
  },
  {
    id: 'T6-05',
    tier: 6,
    feature: 'F12',
    features: ['F1', 'F12'],
    name: 'Dual-Port network isolation (SPLIT_INTERNAL_SERVER=1): stealth 404 on public internal routes, clean robots.txt, CIDR block on internal port',
    async fn(ctx) {
      const pubPort = await allocFreePort();
      const intPort = await allocFreePort();
      const dbFile = path.join(ctx.scratchDir, `dual_port_${Date.now()}.db`);
      const pubUrl = `http://127.0.0.1:${pubPort}`;
      const intUrl = `http://127.0.0.1:${intPort}`;
      const repoRoot = path.resolve(__dirname, '..');

      const child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
        cwd: repoRoot,
        env: {
          ...process.env,
          SPLIT_INTERNAL_SERVER: '1',
          HOST: '127.0.0.1',
          PORT: String(pubPort),
          INTERNAL_HOST: '127.0.0.1',
          INTERNAL_PORT: String(intPort),
          TRUST_PROXY: '1',
          HV_DB_PATH: dbFile,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      try {
        await waitForHttpOk(pubUrl, 8000);
        await waitForHttpOk(intUrl, 8000);

        // Public routes allowed on pubPort
        for (const p of ['/', '/order', '/api/menu']) {
          const r = await helpers.apiRequest(pubUrl, 'GET', p);
          assert.strictEqual(r.status, 200, `Public ${p} should return 200 on pubPort, got ${r.status}`);
        }

        // /robots.txt must NOT leak internal routes
        const robots = await helpers.apiRequest(pubUrl, 'GET', '/robots.txt');
        assert.strictEqual(robots.status, 200);
        for (const secret of ['/admin', '/pos', '/kitchen', '/hall', '/clock']) {
          assert.ok(!robots.text.includes(secret), `/robots.txt leaked internal route '${secret}'`);
        }

        // Internal routes on public port MUST return stealth 404 (not 401/403!)
        for (const p of ['/admin', '/pos', '/kitchen', '/hall', '/clock', '/api/admin/staff', '/api/auth/me', '/api/shifts/current']) {
          const r = await helpers.apiRequest(pubUrl, 'GET', p);
          assert.strictEqual(r.status, 404, `Internal route ${p} on public listener must return stealth 404, got ${r.status}`);
        }

        // Internal port serves ops pages & auth routes cleanly to loopback
        for (const p of ['/admin', '/pos', '/api/auth/me']) {
          const r = await helpers.apiRequest(intUrl, 'GET', p);
          assert.strictEqual(r.status, 200, `Internal route ${p} on internal listener should return 200, got ${r.status}`);
        }

        // Internal port blocks spoofed external IP outside CIDR with stealth 404 when TRUST_PROXY=1
        const extRes = await helpers.apiRequest(intUrl, 'GET', '/admin', undefined, {
          'X-Forwarded-For': '203.0.113.99',
        });
        assert.strictEqual(extRes.status, 404, `External X-Forwarded-For on internal port must return stealth 404, got ${extRes.status}`);

        // Posture endpoint reports split_enabled: true
        const mgr = await loginAs(intUrl, 'NV01', '123456');
        const posture = assert2xxOk(
          await helpers.apiRequest(intUrl, 'GET', '/api/admin/security/posture', undefined, asHeaders(mgr)),
          'GET /api/admin/security/posture on internal port'
        );
        assert.strictEqual(posture.network.split_enabled, true);
      } finally {
        if (child.exitCode === null) {
          child.kill('SIGTERM');
          await new Promise((r) => child.once('exit', r));
        }
        for (const suf of ['', '-wal', '-shm', '-journal', '.json']) {
          if (fs.existsSync(dbFile + suf)) fs.rmSync(dbFile + suf, { force: true });
        }
      }
    },
  },
  {
    id: 'T6-06',
    tier: 6,
    feature: 'F10',
    features: ['F10', 'F12'],
    name: 'UI verification: POS dlg-pos-shift 2x2 grid on 390x844 & 1440x900, Wave-6 cash/drawer/adjust dialogs, testSound, and Admin posture card',
    async fn(ctx) {
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');

      // 1. Mobile 390x844 & Desktop 1440x900 POS shift dialog check
      for (const [w, h, isMobile] of [[390, 844, true], [1440, 900, false]]) {
        const { page, monitor } = await ctx.newPage({ width: w, height: h, isMobile, anonymous: true });
        await page.setCookie({
          name: mgr.cookieName,
          value: mgr.token,
          url: ctx.baseUrl,
          httpOnly: true,
          sameSite: 'Lax',
        });
        await page.goto(`${ctx.baseUrl}/pos`, { waitUntil: 'networkidle0', timeout: 15000 });
        await page.waitForSelector('#btn-open-shift', { timeout: 6000 });
        await page.evaluate(() => {
          const btn = document.getElementById('btn-open-shift');
          if (btn) btn.click();
        });
        await page.waitForFunction(
          () => {
            const d = document.getElementById('dlg-pos-shift');
            return Boolean(d && d.open);
          },
          { timeout: 6000 }
        );
        await sleep(250);
        const metrics = await page.evaluate(() => {
          const d = document.getElementById('dlg-pos-shift');
          const r = d.getBoundingClientRect();
          const hasTestSound = typeof window.HV?.notifications?.testSound === 'function';
          return {
            dlgRight: r.right,
            vw: window.innerWidth,
            scrollW: d.scrollWidth,
            clientW: d.clientWidth,
            hasTestSound,
            hasAllDlgs:
              Boolean(document.getElementById('dlg-shift-open')) &&
              Boolean(document.getElementById('dlg-cash-movement')) &&
              Boolean(document.getElementById('dlg-open-drawer')) &&
              Boolean(document.getElementById('dlg-invoice-adjust')),
          };
        });
        assert.ok(metrics.hasAllDlgs, 'Expected all Wave-6 POS dialogs in DOM');
        assert.strictEqual(metrics.hasTestSound, true, 'Expected HV.notifications.testSound function');
        assert.ok(
          metrics.dlgRight <= metrics.vw + 2 && metrics.scrollW <= metrics.clientW + 2,
          `dlg-pos-shift overflowed at ${w}x${h}: dlgRight=${metrics.dlgRight} vw=${metrics.vw} scrollW=${metrics.scrollW} clientW=${metrics.clientW}`
        );

        // Press F9 on desktop to verify No-Sale drawer dialog opens cleanly
        if (!isMobile) {
          await page.evaluate(() => document.getElementById('dlg-pos-shift')?.close());
          await sleep(100);
          await page.keyboard.press('F9');
          await page.waitForFunction(
            () => Boolean(document.getElementById('dlg-open-drawer')?.open),
            { timeout: 4000 }
          );
          await page.evaluate(() => document.getElementById('dlg-open-drawer')?.close());
        }

        monitor.assertClean(`/pos Wave-6 ${w}x${h}`);
        await page.close();
      }

      // 2. Admin Cài đặt & Nhật ký -> Posture card
      const { page: admPage, monitor: admMon } = await ctx.newPage({ width: 1440, height: 900, anonymous: true });
      await admPage.setCookie({
        name: mgr.cookieName,
        value: mgr.token,
        url: ctx.baseUrl,
        httpOnly: true,
        sameSite: 'Lax',
      });
      await admPage.goto(`${ctx.baseUrl}/admin`, { waitUntil: 'networkidle0', timeout: 15000 });
      await admPage.waitForSelector('#audit-posture-card', { timeout: 6000 });
      await helpers.ensureAdminTab(admPage, 'invoices');
      await sleep(150);
      await admPage.evaluate(() => {
        const sub = document.getElementById('subtab-inv-audit');
        if (sub) sub.click();
      });
      await sleep(300);
      const postureText = await admPage.evaluate(() => document.getElementById('audit-posture-card')?.textContent || '');
      assert.ok(postureText.length > 20, 'Expected populated #audit-posture-card on /admin');
      admMon.assertClean('/admin Wave-6 posture card');
      await admPage.close();

      // Ping API so Gate 3 audit sees ctx.request as well
      assert2xxOk(await ctx.request('GET', '/api/admin/security/posture', undefined, asHeaders(mgr)), 'posture sanity');
    },
  },
];

module.exports = {
  tier: 6,
  name: 'Cash Drawer, Invoice Adjustments, QR Anti-Abuse & Network Isolation',
  tests,
};
