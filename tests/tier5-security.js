'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const helpers = require('./helpers.js');

const {
  loginAs,
  assert2xxOk,
  assertError,
  sleep,
  waitForText,
} = helpers;

function asHeaders(auth, extra = {}) {
  return { Cookie: auth.cookieHeader, ...extra };
}

function makeOrderPayload(tableCode = '01', extra = {}) {
  return {
    table_code: tableCode,
    items: [{ item_id: 'pho-bo', qty: 1 }],
    ...extra,
  };
}

const tests = [
  {
    id: 'T5-01',
    tier: 5,
    feature: 'F12',
    features: ['F11', 'F12'],
    name: 'Unauthenticated requests to admin, backup, attendance, audit logs, and checkout return 401',
    async fn(ctx) {
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      const qrToken = await helpers.getTableQrToken(ctx.baseUrl, mgr.cookieHeader, '01', { fresh: true });
      const created = assert2xxOk(
        await ctx.request('POST', '/api/orders', makeOrderPayload('01', { qr_token: qrToken })),
        'seed guest order'
      );
      const orderId = created.order ? created.order.id : created.id;
      assert.ok(orderId, 'Expected created order id');

      const protectedCases = [
        ['GET', '/api/admin/revenue'],
        ['GET', '/api/admin/menu'],
        ['GET', '/api/admin/staff'],
        ['GET', '/api/admin/settings'],
        ['GET', '/api/admin/backup'],
        ['GET', '/api/admin/attendance'],
        ['GET', '/api/admin/audit-logs'],
        ['GET', '/api/admin/security/anomalies'],
        ['GET', '/api/admin/revenue/export.xlsx'],
        ['POST', `/api/orders/${orderId}/checkout`, { payment_method: 'cash', amount_received: 100000 }],
      ];

      for (const [method, url, body] of protectedCases) {
        const res = await ctx.request(method, url, body);
        assertError(res, 401, 'AUTH_REQUIRED', `${method} ${url}`);
      }

      const pubHealth = assert2xxOk(await ctx.request('GET', '/api/health'), 'public /api/health');
      assert.strictEqual(pubHealth.status, 'healthy');
      assert.strictEqual(pubHealth.counts, undefined, 'Public /api/health must not leak internal counts');

      const pubSettings = assert2xxOk(await ctx.request('GET', '/api/settings'), 'public /api/settings');
      const sObj = pubSettings.settings || pubSettings;
      assert.ok(sObj.wifi_pass === undefined || sObj.wifi_pass === '', `Public /api/settings must redact wifi_pass, got '${sObj.wifi_pass}'`);
    },
  },
  {
    id: 'T5-02',
    tier: 5,
    feature: 'F12',
    features: ['F6', 'F7', 'F12'],
    name: 'RBAC forbids kitchen/hall from checkout & admin and forbids cashier from staff/settings/backup',
    async fn(ctx) {
      const kitchenAuth = await loginAs(ctx.baseUrl, 'NV04', '456789');
      const hallAuth = await loginAs(ctx.baseUrl, 'NV05', '567890');
      const cashierAuth = await loginAs(ctx.baseUrl, 'NV02', '234567');

      const created = assert2xxOk(
        await ctx.request('POST', '/api/orders', makeOrderPayload('02'), asHeaders(cashierAuth)),
        'cashier create order'
      );
      const orderId = created.order ? created.order.id : created.id;

      for (const [label, auth] of [['kitchen', kitchenAuth], ['hall', hallAuth]]) {
        const co = await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
          payment_method: 'cash',
          amount_received: 100000,
        }, asHeaders(auth));
        assertError(co, 403, 'FORBIDDEN', `${label} checkout`);

        for (const ep of ['/api/admin/revenue', '/api/admin/staff', '/api/admin/settings', '/api/admin/backup', '/api/admin/audit-logs']) {
          const r = await ctx.request('GET', ep, undefined, asHeaders(auth));
          assertError(r, 403, 'FORBIDDEN', `${label} GET ${ep}`);
        }
      }

      for (const ep of ['/api/admin/staff', '/api/admin/settings', '/api/admin/backup', '/api/admin/attendance', '/api/admin/audit-logs', '/api/admin/security/anomalies']) {
        const r = await ctx.request('GET', ep, undefined, asHeaders(cashierAuth));
        assertError(r, 403, 'FORBIDDEN', `cashier GET ${ep}`);
      }

      const okCheckout = await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
        payment_method: 'cash',
        amount_received: 100000,
        unserved_action: 'serve_all',
      }, asHeaders(cashierAuth));
      assert2xxOk(okCheckout, 'cashier allowed checkout');
    },
  },
  {
    id: 'T5-03',
    tier: 5,
    feature: 'F12',
    features: ['F10', 'F12'],
    name: 'Brute-force PIN lockout: 5 wrong attempts return 401 with decreasing attemptsLeft, 6th locks out and logs auth.lockout',
    async fn(ctx) {
      const seenLeft = [];

      for (let i = 1; i <= 5; i++) {
        const res = await ctx.request('POST', '/api/auth/login', {
          staff_code: 'NV05',
          pin: '999999',
        });
        if (i < 5) {
          assert.strictEqual(res.status, 401, `Attempt ${i} should return 401, got ${res.status}`);
          assert.strictEqual(res.json.ok, false);
          assert.strictEqual(typeof res.json.attemptsLeft, 'number', `Attempt ${i} missing attemptsLeft`);
          seenLeft.push(res.json.attemptsLeft);
        } else {
          assert.ok(
            res.status === 401 || res.status === 423 || res.status === 429,
            `Attempt 5 unexpected status ${res.status}`
          );
          if (res.status === 401) seenLeft.push(res.json.attemptsLeft);
        }
      }

      for (let i = 1; i < seenLeft.length; i++) {
        assert.ok(
          seenLeft[i] < seenLeft[i - 1],
          `Expected strictly decreasing attemptsLeft, got ${JSON.stringify(seenLeft)}`
        );
      }

      const sixth = await ctx.request('POST', '/api/auth/login', {
        staff_code: 'NV05',
        pin: '567890',
      });
      assert.ok(
        sixth.status === 423 || sixth.status === 429,
        `Attempt 6 should return 423/429 lockout, got ${sixth.status} (${sixth.text})`
      );
      assert.ok(
        Number(sixth.json.retryAfterSec) > 0 || Number(sixth.headers['retry-after']) > 0,
        'Lockout response must include retryAfterSec / Retry-After'
      );

      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      const audit = assert2xxOk(
        await ctx.request('GET', '/api/admin/audit-logs?action=auth.lockout&limit=20', undefined, asHeaders(mgr)),
        'query auth.lockout audit logs'
      );
      const hit = (audit.items || []).find(
        (l) =>
          l.action === 'auth.lockout' &&
          l.entity_type === 'staff' &&
          (l.actor_code === 'NV05' || String(l.actor || '').includes('NV05'))
      );
      assert.ok(hit, `Expected auth.lockout audit log entry for NV05, got ${JSON.stringify(audit.items)}`);
    },
  },
  {
    id: 'T5-04',
    tier: 5,
    feature: 'F12',
    features: ['F10', 'F12'],
    name: 'Anti-impersonation ignores spoofed cashier_name/actor and records real session staff in shifts and audit_logs',
    async fn(ctx) {
      const cashierAuth = await loginAs(ctx.baseUrl, 'NV02', '234567');
      const mgrAuth = await loginAs(ctx.baseUrl, 'NV01', '123456');

      const shiftState = assert2xxOk(
        await ctx.request('GET', '/api/admin/shifts', undefined, asHeaders(mgrAuth)),
        'read current shift'
      );
      if (shiftState.current) {
        assert2xxOk(
          await ctx.request('POST', '/api/admin/shifts/close', {
            shift_id: shiftState.current.id,
            counted_cash: shiftState.liveSummary ? shiftState.liveSummary.expected_cash : 0,
            note: 'Reset shift before T5-04',
          }, asHeaders(mgrAuth)),
          'close existing shift'
        );
      }

      const opened = assert2xxOk(
        await ctx.request('POST', '/api/admin/shifts/open', {
          cashier_name: 'Fake Boss',
          actor: 'Fake Boss',
          actor_code: 'NV99',
          opening_cash: 500000,
          shift_label: 'Ca kiểm thử chống mạo danh',
        }, asHeaders(cashierAuth)),
        'open shift with spoofed body'
      );
      assert.strictEqual(opened.shift.staff_code, 'NV02', 'Shift staff_code must come from session');
      assert.strictEqual(opened.shift.cashier_name, 'Trần Thu Hà', 'Shift cashier_name must come from session');
      assert.notStrictEqual(opened.shift.cashier_name, 'Fake Boss');

      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', makeOrderPayload('03'), asHeaders(mgrAuth)),
        'create order for cancel spoof test'
      );
      const orderId = ord.order ? ord.order.id : ord.id;
      assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/cancel`, {
          reason: 'Kiểm thử chống mạo danh',
          cashier_name: 'Fake Boss',
          actor: 'Fake Boss',
          actor_name: 'Fake Boss',
        }, asHeaders(mgrAuth)),
        'cancel order with spoofed actor'
      );

      const audit = assert2xxOk(
        await ctx.request('GET', '/api/admin/audit-logs?limit=20', undefined, asHeaders(mgrAuth)),
        'fetch audit logs'
      );
      const shiftLog = audit.items.find((l) => l.action === 'shift.open' && String(l.entity_id) === String(opened.shift.id));
      assert.ok(shiftLog, 'Expected shift.open audit log');
      assert.strictEqual(shiftLog.actor_code, 'NV02');
      assert.strictEqual(shiftLog.actor_name, 'Trần Thu Hà');
      assert.ok(!String(shiftLog.actor || '').includes('Fake Boss'));

      const cancelLog = audit.items.find((l) => l.action === 'order.cancel' && String(l.entity_id) === String(orderId));
      assert.ok(cancelLog, 'Expected order.cancel audit log');
      assert.strictEqual(cancelLog.actor_code, 'NV01');
      assert.strictEqual(cancelLog.actor_name, 'Nguyễn Minh Anh');
      assert.ok(!String(cancelLog.actor || '').includes('Fake Boss'));
    },
  },
  {
    id: 'T5-05',
    tier: 5,
    feature: 'F12',
    features: ['F7', 'F12'],
    name: 'Manager Override PIN required for cashier order cancel and logs both cashier actor and manager authorizer',
    async fn(ctx) {
      const cashierAuth = await loginAs(ctx.baseUrl, 'NV02', '234567');
      const mgrAuth = await loginAs(ctx.baseUrl, 'NV01', '123456');

      const created = assert2xxOk(
        await ctx.request('POST', '/api/orders', makeOrderPayload('04'), asHeaders(cashierAuth)),
        'cashier create order'
      );
      const orderId = created.order ? created.order.id : created.id;

      const denied = await ctx.request('POST', `/api/orders/${orderId}/cancel`, {
        reason: 'Khách đổi ý',
      }, asHeaders(cashierAuth));
      assertError(denied, 403, 'MANAGER_OVERRIDE_REQUIRED', 'cancel without override_pin');

      const badPin = await ctx.request('POST', `/api/orders/${orderId}/cancel`, {
        reason: 'Khách đổi ý',
        override_pin: '000999',
      }, asHeaders(cashierAuth));
      assert.strictEqual(badPin.status, 403, `Wrong override_pin should fail 403, got ${badPin.status}`);

      const approved = assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/cancel`, {
          reason: 'Khách đổi ý (đã duyệt)',
          override_pin: '123456',
        }, asHeaders(cashierAuth)),
        'cancel with valid manager override_pin'
      );
      assert.ok(approved.order || approved.ok);

      const audit = assert2xxOk(
        await ctx.request('GET', '/api/admin/audit-logs?action=order.cancel&limit=20', undefined, asHeaders(mgrAuth)),
        'fetch order.cancel audit logs'
      );
      const log = audit.items.find((l) => String(l.entity_id) === String(orderId));
      assert.ok(log, 'Expected order.cancel log for override');
      assert.strictEqual(log.actor_code, 'NV02');
      assert.strictEqual(log.actor_name, 'Trần Thu Hà');
      assert.ok(
        String(log.authorizer_name || '').includes('NV01') &&
          String(log.authorizer_name || '').includes('Nguyễn Minh Anh'),
        `Expected authorizer_name to include NV01 · Nguyễn Minh Anh, got '${log.authorizer_name}'`
      );
    },
  },
  {
    id: 'T5-06',
    tier: 5,
    feature: 'F12',
    features: ['F3', 'F12'],
    name: 'Guest privilege escalation clamped strictly to source=qr, instant_serve=0, order_type=dine_in',
    async fn(ctx) {
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      const qrToken = await helpers.getTableQrToken(ctx.baseUrl, mgr.cookieHeader, '05', { fresh: true });
      const res = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '05',
          qr_token: qrToken,
          source: 'pos',
          order_type: 'takeaway',
          instant_serve: true,
          items: [{ item_id: 'pho-bo', qty: 1, instant_serve: true }],
        }),
        'unauthenticated order with escalated flags'
      );

      const order = res.order || res;
      assert.strictEqual(order.order_type, 'dine_in', `Guest order_type must be clamped to 'dine_in', got '${order.order_type}'`);
      assert.ok(
        order.instant_serve === 0 || order.instant_serve === false || order.instant_serve === undefined,
        `Guest instant_serve must be clamped off, got ${order.instant_serve}`
      );
      const items = helpers.extractOrderItems(order);
      assert.ok(items.length >= 1, 'Expected at least 1 order item');
      assert.strictEqual(items[0].source, 'qr', `Guest item source must be clamped to 'qr', got '${items[0].source}'`);
      assert.strictEqual(items[0].status, 'pending', `Guest item must start 'pending', got '${items[0].status}'`);
    },
  },
  {
    id: 'T5-07',
    tier: 5,
    feature: 'F12',
    features: ['F10', 'F12'],
    name: 'Employee Time Clock rejects wrong PIN (401), double clock_in (409), and computes worked_minutes across break & clock_out',
    async fn(ctx) {
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      const status = assert2xxOk(
        await ctx.request('GET', '/api/clock/status', undefined, asHeaders(mgr)),
        'check clock status'
      );
      const workingCodes = new Set((status.activeStaff || []).map((s) => s.staff_code));
      const testAccount = !workingCodes.has('NV06')
        ? { code: 'NV06', pin: '678901' }
        : !workingCodes.has('NV07')
          ? { code: 'NV07', pin: '789012' }
          : { code: 'NV08', pin: '890123' };

      const wrongPin = await ctx.request('POST', '/api/clock/punch', {
        staff_code: testAccount.code,
        pin: '111222',
        action: 'clock_in',
      });
      assert.strictEqual(wrongPin.status, 401, `Wrong PIN punch must return 401, got ${wrongPin.status}`);

      const cIn = assert2xxOk(
        await ctx.request('POST', '/api/clock/punch', {
          staff_code: testAccount.code,
          pin: testAccount.pin,
          action: 'clock_in',
          note: 'Vào ca E2E',
        }),
        'clock_in'
      );
      assert.strictEqual(cIn.record.status, 'working');

      const dupIn = await ctx.request('POST', '/api/clock/punch', {
        staff_code: testAccount.code,
        pin: testAccount.pin,
        action: 'clock_in',
      });
      assert.strictEqual(dupIn.status, 409, `Double clock_in must return 409, got ${dupIn.status}`);

      await sleep(150);
      const bStart = assert2xxOk(
        await ctx.request('POST', '/api/clock/punch', {
          staff_code: testAccount.code,
          pin: testAccount.pin,
          action: 'break_start',
        }),
        'break_start'
      );
      assert.strictEqual(bStart.record.status, 'on_break');

      const bEnd = assert2xxOk(
        await ctx.request('POST', '/api/clock/punch', {
          staff_code: testAccount.code,
          pin: testAccount.pin,
          action: 'break_end',
        }),
        'break_end'
      );
      assert.strictEqual(bEnd.record.status, 'working');

      const cOut = assert2xxOk(
        await ctx.request('POST', '/api/clock/punch', {
          staff_code: testAccount.code,
          pin: testAccount.pin,
          action: 'clock_out',
        }),
        'clock_out'
      );
      assert.strictEqual(cOut.record.status, 'done');
      assert.ok(Number.isFinite(cOut.record.worked_minutes) && cOut.record.worked_minutes >= 0);

      const twoHoursAgo = new Date(Date.now() - 125 * 60000).toISOString();
      const missingReason = await ctx.request('PATCH', `/api/admin/attendance/${cOut.record.id}`, {
        clock_in: twoHoursAgo,
        note: '',
      }, asHeaders(mgr));
      assert.strictEqual(missingReason.status, 400, 'Attendance adjust without reason must return 400');

      const adjusted = assert2xxOk(
        await ctx.request('PATCH', `/api/admin/attendance/${cOut.record.id}`, {
          clock_in: twoHoursAgo,
          note: 'Quên chấm công đầu giờ E2E',
        }, asHeaders(mgr)),
        'manager adjust attendance'
      );
      const adjItem = adjusted.item || adjusted.record;
      assert.ok(
        adjItem.worked_minutes >= 120 && adjItem.worked_minutes <= 130,
        `Expected ~125 worked_minutes after adjust, got ${adjItem.worked_minutes}`
      );
      assert.ok(String(adjItem.adjusted_by_name || '').includes('Nguyễn Minh Anh'));
    },
  },
  {
    id: 'T5-08',
    tier: 5,
    feature: 'F12',
    features: ['F11', 'F12'],
    name: 'Append-only audit_logs triggers block direct SQL UPDATE and DELETE',
    async fn(ctx) {
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      assert2xxOk(
        await ctx.request('GET', '/api/admin/audit-logs?limit=5', undefined, asHeaders(mgr)),
        'ensure audit rows exist'
      );

      if (!fs.existsSync(ctx.dbPath)) {
        throw new Error(`Expected SQLite database at ${ctx.dbPath}`);
      }

      const rawDb = new DatabaseSync(ctx.dbPath);
      try {
        const row = rawDb.prepare('SELECT id FROM audit_logs ORDER BY id DESC LIMIT 1').get();
        assert.ok(row && row.id, 'Expected at least 1 row in audit_logs');

        let updateErr = null;
        try {
          rawDb.prepare("UPDATE audit_logs SET detail = 'tampered' WHERE id = ?").run(row.id);
        } catch (err) {
          updateErr = err;
        }
        assert.ok(updateErr, 'Direct SQL UPDATE on audit_logs MUST throw');
        assert.ok(
          String(updateErr.message).includes('append-only'),
          `Expected append-only abort error on UPDATE, got: ${updateErr.message}`
        );

        let deleteErr = null;
        try {
          rawDb.prepare('DELETE FROM audit_logs WHERE id = ?').run(row.id);
        } catch (err) {
          deleteErr = err;
        }
        assert.ok(deleteErr, 'Direct SQL DELETE on audit_logs MUST throw');
        assert.ok(
          String(deleteErr.message).includes('append-only'),
          `Expected append-only abort error on DELETE, got: ${deleteErr.message}`
        );
      } finally {
        rawDb.close();
      }
    },
  },
  {
    id: 'T5-09',
    tier: 5,
    feature: 'F12',
    features: ['F10', 'F12'],
    name: 'Security headers, CSRF Origin check, backup redaction (no pin_hash/pin_salt), and XLSX formula injection neutralization',
    async fn(ctx) {
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');

      const adminPageRes = await ctx.request('GET', '/admin');
      assert.strictEqual(adminPageRes.status, 200);
      assert.strictEqual(adminPageRes.headers['x-content-type-options'], 'nosniff');
      assert.strictEqual(adminPageRes.headers['x-frame-options'], 'SAMEORIGIN');
      assert.ok(String(adminPageRes.headers['referrer-policy'] || '').includes('strict-origin-when-cross-origin'));
      // F10/F12: /admin enables same-origin camera for Employee QR Badge scanner while keeping mic/geo & API routes locked
      const adminPp = String(adminPageRes.headers['permissions-policy'] || '');
      assert.ok(adminPp.includes('camera=(self)'), `Expected camera=(self) on /admin, got '${adminPp}'`);
      assert.ok(adminPp.includes('microphone=()'), `Expected microphone=() on /admin, got '${adminPp}'`);
      assert.ok(adminPp.includes('geolocation=()'), `Expected geolocation=() on /admin, got '${adminPp}'`);
      const apiHealthRes = await ctx.request('GET', '/api/health');
      assert.ok(
        String(apiHealthRes.headers['permissions-policy'] || '').includes('camera=()'),
        'Expected camera=() on non-scanner API routes'
      );
      assert.ok(String(adminPageRes.headers['content-security-policy'] || '').includes("default-src 'self'"));
      assert.ok(String(adminPageRes.headers['x-robots-tag'] || '').includes('noindex'));

      const csrfRes = await ctx.request('PATCH', '/api/admin/settings', { store_name: 'Hacked' }, asHeaders(mgr, {
        Origin: 'https://evil.example.com',
      }));
      assertError(csrfRes, 403, 'CSRF_REJECTED', 'cross-origin mutation');

      const backupRes = await ctx.request('GET', '/api/admin/backup', undefined, asHeaders(mgr));
      assert.strictEqual(backupRes.status, 200);
      const rawBackupText = backupRes.text || backupRes.rawBuffer.toString('utf8');
      assert.ok(!rawBackupText.includes('pin_hash'), 'Backup JSON must NEVER contain pin_hash');
      assert.ok(!rawBackupText.includes('pin_salt'), 'Backup JSON must NEVER contain pin_salt');
      assert.ok(!rawBackupText.includes('staff_sessions'), 'Backup JSON must NEVER dump staff_sessions');

      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '06',
          note: '=1+1',
          items: [{ item_id: 'pho-bo', qty: 1, note: '=SUM(A1:A2)' }],
        }, asHeaders(mgr)),
        'create formula injection order'
      );
      const orderId = ord.order ? ord.order.id : ord.id;
      assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
          payment_method: 'cash',
          amount_received: 100000,
          unserved_action: 'serve_all',
        }, asHeaders(mgr)),
        'checkout formula injection order'
      );

      const xlsxRes = await ctx.request('GET', '/api/admin/revenue/export.xlsx?period=month', undefined, asHeaders(mgr));
      assert.strictEqual(xlsxRes.status, 200);
      const xlsxReport = helpers.verifyXlsxBuffer(xlsxRes.rawBuffer, ctx.downloadDir, 'sec-formula-check.xlsx');
      assert.ok(
        xlsxReport.allStrings.includes("'=1+1"),
        'Expected formula injection payload =1+1 to be neutralized to \'=1+1 in parsed XLSX workbook'
      );
      const xlsxPath = path.join(ctx.downloadDir, 'sec-formula-check.xlsx');
      const sheetXml = execFileSync('unzip', ['-p', xlsxPath, 'xl/worksheets/sheet2.xml'], {
        encoding: 'utf8',
      });
      assert.ok(
        sheetXml.includes('&apos;=1+1') || sheetXml.includes("'=1+1"),
        'Expected neutralized apostrophe prefix in sheet2.xml'
      );
      assert.ok(
        !sheetXml.includes('>=1+1<'),
        'Raw unescaped formula cell >=1+1< must NOT appear in XLSX XML'
      );
    },
  },
  {
    id: 'T5-10',
    tier: 5,
    feature: 'F12',
    features: ['F10', 'F12'],
    name: '/clock renders cleanly on 390x844 & 1440x900; unauthenticated /admin shows auth gate and unlocks with NV01 + PIN',
    async fn(ctx) {
      for (const [w, h, isMobile] of [[390, 844, true], [1440, 900, false]]) {
        const { page, monitor } = await ctx.newPage({ width: w, height: h, isMobile, anonymous: true });
        await page.goto(`${ctx.baseUrl}/clock`, { waitUntil: 'networkidle0', timeout: 15000 });
        await page.waitForSelector('#clock-live-time', { timeout: 5000 });
        const layout = await page.evaluate(() => ({
          scrollW: document.documentElement.scrollWidth,
          clientW: document.documentElement.clientWidth,
          timeText: document.getElementById('clock-live-time')?.textContent?.trim() || '',
          punchBtns: document.querySelectorAll('[data-punch]').length,
        }));
        assert.ok(
          layout.scrollW <= layout.clientW + 1,
          `/clock overflowed horizontally at ${w}x${h}: scrollW=${layout.scrollW} > clientW=${layout.clientW}`
        );
        assert.strictEqual(layout.punchBtns, 4, 'Expected 4 punch action buttons on /clock');
        assert.ok(/^\d{2}:\d{2}:\d{2}$/.test(layout.timeText), `Expected live clock HH:MM:SS, got '${layout.timeText}'`);
        monitor.assertClean(`/clock ${w}x${h}`);
        await page.close();
      }

      const { page: admPage, monitor: admMon } = await ctx.newPage({
        width: 1440,
        height: 900,
        anonymous: true,
      });
      await admMon.allowStatuses([401], async () => {
        await admPage.goto(`${ctx.baseUrl}/admin`, { waitUntil: 'networkidle0', timeout: 15000 });
        await admPage.waitForSelector('#hv-auth-gate', { timeout: 6000 });
        await waitForText(admPage, ['PIN', 'Đăng nhập'], { selector: '#hv-auth-gate', timeout: 5000 });

        await admPage.evaluate(() => {
          const codeInput = document.getElementById('hv-login-code');
          if (codeInput) {
            codeInput.value = 'NV01';
            codeInput.dispatchEvent(new Event('input', { bubbles: true }));
          }
        });
        for (const d of ['1', '2', '3', '4', '5', '6']) {
          await admPage.click(`#hv-auth-gate .hv-key[data-key="${d}"]`);
        }
        await sleep(120);
        const submitBtn = await admPage.$('#hv-auth-submit, #hv-login-submit, #hv-auth-gate .hv-btn-primary');
        if (submitBtn) {
          await submitBtn.click().catch(() => {});
        }
        await admPage.waitForFunction(
          () => !document.getElementById('hv-auth-gate'),
          { timeout: 8000 }
        );
      });

      await admPage.waitForSelector('#hv-staff-pill-btn', { timeout: 6000 });
      await waitForText(admPage, ['NV01'], { selector: '#hv-staff-pill-btn', timeout: 6000 });
      admMon.assertClean('/admin unlock via NV01 PIN');
    },
  },
];

module.exports = {
  tier: 5,
  name: 'Security, Auth/RBAC & Employee Time Clock Invariants',
  tests,
};
