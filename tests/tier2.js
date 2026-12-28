'use strict';

const assert = require('node:assert/strict');

const {
  EXPECTED_XLSX_SHEETS,
  sleep,
  fold,
  assert2xxOk,
  assertJsonOk,
  assertError,
  extractOrderItems,
  extractOrderTotals,
  encodeWsClientFrame,
  decodeQrFromMatrix,
  decodeQrFromSvgString,
  verifyXlsxBuffer,
  waitForText,
  ensureAdminTab,
} = require('./helpers.js');

const tests = [
  // =========================================================================
  // FEATURE F1 — Server Security, HTTP Protocol Boundaries & DB Durability (6)
  // =========================================================================
  {
    id: 'T2-F1-01',
    tier: 2,
    feature: 'F1',
    features: ['F1'],
    name: 'Static File Path-Traversal Protection (/../, %2e%2e%2f, Dotfile & Parent Escape Guards)',
    readOnly: true,
    async fn(ctx) {
      const traversalPaths = [
        '/../PROJECT.md',
        '/%2e%2e/%2e%2e/etc/passwd',
        '/images/../../server.js',
        '/..%2fpackage.json',
      ];
      for (const p of traversalPaths) {
        const res = await ctx.request('GET', p);
        assert.ok(
          [400, 403, 404].includes(res.status),
          `Path traversal ${p} must be rejected with 400/403/404, got ${res.status}`
        );
        assert.ok(!res.text.includes('root:x:'), `Path traversal ${p} leaked /etc/passwd`);
        assert.ok(!res.text.includes('DatabaseSync'), `Path traversal ${p} leaked server source`);
      }

      assertJsonOk(await ctx.request('GET', '/api/bootstrap'), 200, 'Server healthy after traversal attempts');
    },
  },
  {
    id: 'T2-F1-02',
    tier: 2,
    feature: 'F1',
    features: ['F1'],
    name: 'GET /favicon.ico Returns 204 No Content With Zero-Byte Body',
    readOnly: true,
    async fn(ctx) {
      const res = await ctx.request('GET', '/favicon.ico');
      assert.strictEqual(res.status, 204);
      assert.strictEqual(res.rawBuffer.length, 0);
    },
  },
  {
    id: 'T2-F1-03',
    tier: 2,
    feature: 'F1',
    features: ['F1'],
    name: 'Malformed JSON Payload Handling Across POST, PUT & PATCH Endpoints (400 Bad Request)',
    readOnly: true,
    async fn(ctx) {
      const jsonHdr = { 'Content-Type': 'application/json' };
      const r1 = await ctx.request('POST', '/api/orders', '{ "table_code": "05", items: [', jsonHdr);
      assertError(r1, 400, null, 'POST /api/orders malformed JSON');

      const r2 = await ctx.request('PUT', '/api/settings', 'not-valid-json', jsonHdr);
      assertError(r2, 400, null, 'PUT /api/settings malformed JSON');

      const r3 = await ctx.request('PATCH', '/api/admin/menu/pho-bo', '{"unclosed": "str', jsonHdr);
      assertError(r3, 400, null, 'PATCH /api/admin/menu malformed JSON');

      assertJsonOk(await ctx.request('GET', '/api/bootstrap'), 200);
    },
  },
  {
    id: 'T2-F1-04',
    tier: 2,
    feature: 'F1',
    features: ['F1'],
    name: 'Unknown API Routes & Unsupported HTTP Methods Return Structured JSON Error Envelopes',
    readOnly: true,
    async fn(ctx) {
      const r1 = await ctx.request('GET', '/api/does-not-exist');
      assertError(r1, 404, null, 'GET /api/does-not-exist');

      const r2 = await ctx.request('POST', '/api/unknown/endpoint', { foo: 'bar' });
      assertError(r2, 404, null, 'POST /api/unknown/endpoint');

      const r3 = await ctx.request('DELETE', '/api/bootstrap');
      assertError(r3, [404, 405], null, 'DELETE /api/bootstrap');
    },
  },
  {
    id: 'T2-F1-05',
    tier: 2,
    feature: 'F1',
    features: ['F1', 'F4'],
    name: 'SQL Single/Double-Quote Injection Resilience (SQLITE_DQS=0) & Cross-Restart HV_DB_PATH Durability',
    async fn(ctx) {
      const trickyNote = `Khách dặn: 'không hành', "ít cay" -- DROP TABLE orders;`;
      const created = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '01',
          items: [{ item_id: 'pho-bo', qty: 2, note: trickyNote }],
          round_note: trickyNote,
        }),
        'create order with SQL quotes'
      );
      const orderId = (created.order || created).id;

      // Restart server.js preserving the isolated scratch SQLite database
      await ctx.restartServer({ preserveDb: true, samePort: true });

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/01/session'), 200);
      assert.strictEqual(sess.table.status, 'occupied');
      assert.strictEqual(sess.order.id, orderId);
      assert.strictEqual(extractOrderTotals(sess.order).subtotal, 130000);
      const items = extractOrderItems(sess.order);
      assert.strictEqual(items.length, 1);
      const combinedNotes = `${sess.order.note || ''} ${items[0].note || ''} ${
        (sess.order.rounds || []).map((r) => r.note || '').join(' ')
      }`;
      assert.ok(
        combinedNotes.includes(`'không hành'`) && combinedNotes.includes('DROP TABLE orders'),
        `Expected SQL quotes to persist verbatim across restart, got: ${combinedNotes}`
      );
    },
  },
  {
    id: 'T2-F1-06',
    tier: 2,
    feature: 'F1',
    features: ['F1', 'F4'],
    name: 'Normalized Table Session Lookup ("5" vs "05" -> 200, Unknown "99" & "KHONG-CO" -> 404)',
    readOnly: true,
    async fn(ctx) {
      const s5 = assertJsonOk(await ctx.request('GET', '/api/tables/5/session'), 200);
      const s05 = assertJsonOk(await ctx.request('GET', '/api/tables/05/session'), 200);
      assert.strictEqual(String(s5.table.code), '05');
      assert.strictEqual(String(s05.table.code), '05');

      assertError(await ctx.request('GET', '/api/tables/99/session'), 404);
      assertError(await ctx.request('GET', '/api/tables/KHONG-CO/session'), 404);
    },
  },

  // =========================================================================
  // FEATURE F2 — RFC 6455 WS Framing Boundaries (16/64-bit), Ping & Resync (5)
  // =========================================================================
  {
    id: 'T2-F2-01',
    tier: 2,
    feature: 'F2',
    features: ['F2'],
    name: 'RFC 6455 16-Bit Extended Payload Framing (126..65535 Bytes) Inbound & Outbound',
    async fn(ctx) {
      const ws = await ctx.connectWs();

      // Send 4096-byte masked 16-bit client text frame
      const inboundJson = JSON.stringify({
        type: 'client:noop16',
        pad: 'V'.repeat(4050),
      });
      assert.ok(Buffer.byteLength(inboundJson) >= 4000);
      ws.send(inboundJson, { forceBitMode: 16 });

      // Verify socket remains healthy via Ping/Pong
      const pong = await ws.ping('after-16bit');
      assert.strictEqual(pong.text, 'after-16bit');

      // Trigger outbound >= 126-byte server broadcast
      const mark = ws.mark();
      const longNote = 'Ghi chú tiếng Việt dài để kiểm tra khung WebSocket 16-bit: '.repeat(6);
      assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '20',
          items: [
            { item_id: 'pho-bo', qty: 1, note: longNote },
            { item_id: 'bun-cha', qty: 1 },
            { item_id: 'com-tam', qty: 1 },
          ],
          round_note: longNote,
        })
      );

      const ev = await ws.waitForEvent('order:created', null, 4000, { since: mark });
      assert.ok(ev._byteLength >= 126, `Expected >= 126-byte frame, got ${ev._byteLength}`);
      assert.strictEqual(ev._lengthMode, 16, 'Expected 16-bit RFC 6455 length header on outbound frame');
    },
  },
  {
    id: 'T2-F2-02',
    tier: 2,
    feature: 'F2',
    features: ['F2'],
    name: 'RFC 6455 64-Bit Extended Payload Framing (>= 65536 Bytes) Inbound & Outbound Resilience',
    async fn(ctx) {
      const ws = await ctx.connectWs();

      // 1. Send 70,000-byte masked 64-bit client text frame (127 + 8-byte UInt64BE)
      const largeClientPayload = JSON.stringify({
        type: 'client:noop64',
        pad: 'A'.repeat(69960),
      });
      assert.ok(Buffer.byteLength(largeClientPayload) >= 69980);
      ws.send(largeClientPayload, { forceBitMode: 64 });

      // Prove server frame parser processed 70 KB 64-bit frame cleanly without dropping socket
      const pong = await ws.ping('survived-70kb');
      assert.strictEqual(pong.text, 'survived-70kb');

      // 2. Build > 65,536-byte OrderDetail broadcast on a takeaway order
      const itemNote = 'Khách đặt tiệc lớn ghi chú chi tiết từng phần ăn Hương Việt '.repeat(28);
      const batch20 = Array.from({ length: 20 }, (_, i) => ({
        item_id: i % 2 === 0 ? 'pho-bo' : 'bun-cha',
        qty: 1,
        note: itemNote,
      }));
      const ordRes = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          order_type: 'takeaway',
          items: batch20,
        })
      );
      const orderId = (ordRes.order || ordRes).id;

      // Append batches until outbound OrderDetail WS JSON frame exceeds 65,536 bytes unconditionally
      let outEv = null;
      for (let b = 0; b < 14; b++) {
        const mark = ws.mark();
        assert2xxOk(
          await ctx.request('POST', `/api/orders/${orderId}/items`, {
            items: Array.from({ length: 25 }, (_, i) => ({
              item_id: i % 2 === 0 ? 'com-tam' : 'goi-cuon',
              qty: 1,
              note: itemNote,
            })),
          })
        );
        outEv = await ws.waitForEvent(
          '*',
          (e) => e.type === 'order:updated' || e.type === 'order:created',
          5000,
          { since: mark }
        );
        if (outEv && outEv._byteLength >= 65536) break;
      }

      assert.ok(outEv && outEv.payload, 'Expected intact JSON broadcast after large multi-item append');
      assert.ok(
        outEv._byteLength >= 65536,
        `Expected outbound WS frame >= 65536 bytes to verify 64-bit length framing, got ${outEv._byteLength}`
      );
      assert.strictEqual(outEv._lengthMode, 64, 'Payloads >= 65536 bytes must use 64-bit WS length');
      const pong2 = await ws.ping('after-large-broadcast');
      assert.strictEqual(pong2.text, 'after-large-broadcast');
    },
  },
  {
    id: 'T2-F2-03',
    tier: 2,
    feature: 'F2',
    features: ['F2'],
    name: 'RFC 6455 Ping (0x9) -> Pong (0xA) Payload Echo & Invalid Non-Upgrade GET /ws Rejection',
    readOnly: true,
    async fn(ctx) {
      // Plain HTTP GET /ws without Upgrade header
      const badUpgrade = await ctx.request('GET', '/ws');
      assert.notStrictEqual(badUpgrade.status, 101);
      assert.ok([400, 404, 426].includes(badUpgrade.status), `Expected 400/426 on plain GET /ws, got ${badUpgrade.status}`);

      // Valid WS Ping/Pong payload echo
      const ws = await ctx.connectWs();
      const pong = await ws.ping('hv-heartbeat-42');
      assert.strictEqual(pong.text, 'hv-heartbeat-42');
    },
  },
  {
    id: 'T2-F2-04',
    tier: 2,
    feature: 'F2',
    features: ['F2', 'F6'],
    name: 'Browser WS Disconnect Across Server Restart, Auto-Reconnect & Full State Resync on /kitchen',
    timeoutMs: 25000,
    async fn(ctx) {
      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/kitchen`, { waitUntil: 'networkidle0', timeout: 12000 });

      // Restart server on the SAME port (genuinely severing active WS TCP socket), then submit order on Bàn 19
      await monitor.allowStatuses([502, 503, 504], async () => {
        await ctx.restartServer({ preserveDb: true, samePort: true });
      });

      assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '19',
          items: [{ item_id: 'cha-ca', qty: 1, note: 'Tự động kết nối lại WS' }],
          round_note: 'Tự động kết nối lại WS',
        })
      );

      // Without reloading /kitchen, HVClient must auto-reconnect and resync active tickets
      await waitForText(page, ['19', 'Chả cá Lã Vọng'], { timeout: 10000 });
      assert.strictEqual(monitor.pageErrors.length, 0, 'Zero uncaught page errors during WS reconnect');
    },
  },
  {
    id: 'T2-F2-05',
    tier: 2,
    feature: 'F2',
    features: ['F2'],
    name: 'Coalesced Back-to-Back TCP Frames & Clean Close (0x8) Socket Pruning Without Affecting Peers',
    async fn(ctx) {
      const ws1 = await ctx.connectWs();
      const ws2 = await ctx.connectWs();

      // Send 2 back-to-back masked Ping frames in a single coalesced TCP buffer
      const f1 = encodeWsClientFrame(0x9, Buffer.from('coalesced-1', 'utf8'));
      const f2 = encodeWsClientFrame(0x9, Buffer.from('coalesced-2', 'utf8'));
      ws1.sendRawFrame(Buffer.concat([f1, f2]));
      await sleep(150);

      // Close ws1 cleanly via 0x8 Close frame
      await ws1.close(1000);
      await sleep(100);

      // Trigger broadcast and verify peer ws2 receives it with zero EPIPE crash on server
      const mark2 = ws2.mark();
      assert2xxOk(
        await ctx.request('PUT', '/api/settings', { restaurant_phone: '0900 999 888' })
      );
      const ev = await ws2.waitForEvent('settings:updated', null, 3000, { since: mark2 });
      assert.strictEqual(ev.type, 'settings:updated');
    },
  },

  // =========================================================================
  // FEATURE F3 — Booking Validation Boundaries & Preserved v5 Invariants (5)
  // =========================================================================
  {
    id: 'T2-F3-01',
    tier: 2,
    feature: 'F3',
    features: ['F3'],
    name: 'Reservation Invalid customer_name Boundary ("", "A" -> 400 & Browser .invalid UI Guard)',
    async fn(ctx) {
      const boot = assertJsonOk(await ctx.request('GET', '/api/bootstrap'), 200);
      for (const badName of ['', '   ', 'A']) {
        const res = await ctx.request('POST', '/api/reservations', {
          customer_name: badName,
          phone: '0912345678',
          guest_count: 2,
          booking_date: boot.businessDate,
          booking_time: '19:00',
        });
        assertError(res, 400, null, `customer_name='${badName}'`);
      }

      const { page, monitor } = await ctx.newPage({ width: 1280, height: 800 });
      await page.goto(`${ctx.baseUrl}/`, { waitUntil: 'networkidle0', timeout: 12000 });
      await monitor.allowStatuses([400], async () => {
        await page.evaluate(() => {
          document.getElementById('f-name').value = 'H';
          document.getElementById('f-phone').value = '0912345678';
          document.getElementById('submit-book').click();
        });
        await sleep(300);
      });

      const uiCheck = await page.evaluate(() => ({
        confirmOpen: document.getElementById('confirm').open,
        nameInvalid:
          document.getElementById('f-name').classList.contains('invalid') ||
          !document.getElementById('confirm').open,
      }));
      assert.strictEqual(uiCheck.confirmOpen, false, 'Confirm dialog must not open for 1-char name');
      assert.strictEqual(uiCheck.nameInvalid, true);
      monitor.assertClean('invalid booking name');
    },
  },
  {
    id: 'T2-F3-02',
    tier: 2,
    feature: 'F3',
    features: ['F3'],
    name: 'Reservation Phone Boundaries (8 chars, 14 chars, Alpha -> 400; 9 & 13 chars -> 2xx)',
    async fn(ctx) {
      const boot = assertJsonOk(await ctx.request('GET', '/api/bootstrap'), 200);
      for (const badPhone of ['09012345', '09012345678901', '09012abcde']) {
        const res = await ctx.request('POST', '/api/reservations', {
          customer_name: 'Nguyễn Văn B',
          phone: badPhone,
          guest_count: 2,
          booking_date: boot.businessDate,
          booking_time: '19:00',
        });
        assertError(res, 400, null, `invalid phone '${badPhone}'`);
      }

      for (const validPhone of ['090123456', '+849012345678']) {
        const res = await ctx.request('POST', '/api/reservations', {
          customer_name: 'Nguyễn Văn B',
          phone: validPhone,
          guest_count: 2,
          booking_date: boot.businessDate,
          booking_time: '19:00',
        });
        assert2xxOk(res, `valid boundary phone '${validPhone}'`);
      }
    },
  },
  {
    id: 'T2-F3-03',
    tier: 2,
    feature: 'F3',
    features: ['F3'],
    name: 'Reservation guest_count Boundaries (0, -3, 61 -> 400; 1, 60 -> 2xx; UI Clamped 1..20)',
    async fn(ctx) {
      const boot = assertJsonOk(await ctx.request('GET', '/api/bootstrap'), 200);
      for (const badGuests of [0, -3, 61]) {
        const res = await ctx.request('POST', '/api/reservations', {
          customer_name: 'Trần Minh Quân',
          phone: '0912345678',
          guest_count: badGuests,
          booking_date: boot.businessDate,
          booking_time: '19:00',
        });
        assertError(res, 400, null, `guest_count=${badGuests}`);
      }

      for (const okGuests of [1, 60]) {
        const res = await ctx.request('POST', '/api/reservations', {
          customer_name: 'Trần Minh Quân',
          phone: '0912345678',
          guest_count: okGuests,
          booking_date: boot.businessDate,
          booking_time: '19:00',
        });
        assert2xxOk(res, `guest_count=${okGuests}`);
      }

      const { page, monitor } = await ctx.newPage({ width: 1280, height: 800 });
      await page.goto(`${ctx.baseUrl}/`, { waitUntil: 'networkidle0', timeout: 12000 });
      const clamped = await page.evaluate(() => {
        for (let i = 0; i < 6; i++) document.getElementById('guest-minus').click();
        const minOut = Number(document.getElementById('guest-out').textContent.trim());
        for (let i = 0; i < 30; i++) document.getElementById('guest-plus').click();
        const maxOut = Number(document.getElementById('guest-out').textContent.trim());
        return { minOut, maxOut };
      });
      assert.strictEqual(clamped.minOut, 1);
      assert.strictEqual(clamped.maxOut, 20);
      monitor.assertClean('guest stepper clamp');
    },
  },
  {
    id: 'T2-F3-04',
    tier: 2,
    feature: 'F3',
    features: ['F3'],
    name: 'Wooden Clock Time Clamping (10:00 Lower / 22:30 Upper Bound) & Missing Date/Time 400',
    async fn(ctx) {
      const { page, monitor } = await ctx.newPage({ width: 1280, height: 800 });
      await page.goto(`${ctx.baseUrl}/`, { waitUntil: 'networkidle0', timeout: 12000 });

      const bounds = await page.evaluate(() => {
        for (let i = 0; i < 45; i++) document.getElementById('time-minus').click();
        const lowTime = document.getElementById('time-out').textContent.trim();
        const lowVal = document.getElementById('dial').getAttribute('aria-valuenow');
        for (let i = 0; i < 65; i++) document.getElementById('time-plus').click();
        const highTime = document.getElementById('time-out').textContent.trim();
        const highVal = document.getElementById('dial').getAttribute('aria-valuenow');
        return { lowTime, lowVal, highTime, highVal };
      });

      assert.strictEqual(bounds.lowTime, '10:00');
      assert.strictEqual(bounds.lowVal, '600');
      assert.strictEqual(bounds.highTime, '22:30');
      assert.strictEqual(bounds.highVal, '1350');
      monitor.assertClean('wooden clock clamp');

      // Missing booking_date or booking_time rejected on REST
      assertError(
        await ctx.request('POST', '/api/reservations', {
          customer_name: 'Hoàng Lan',
          phone: '0912345678',
          guest_count: 2,
          booking_time: '19:00',
        }),
        400
      );
      assertError(
        await ctx.request('POST', '/api/reservations', {
          customer_name: 'Hoàng Lan',
          phone: '0912345678',
          guest_count: 2,
          booking_date: '2026-12-30',
        }),
        400
      );
    },
  },
  {
    id: 'T2-F3-05',
    tier: 2,
    feature: 'F3',
    features: ['F3', 'F1'],
    name: 'build.py Single Asset-Tag Contract & 320x568 .mobile-bar Non-Wrapping Invariant (<= 52px)',
    readOnly: true,
    async fn(ctx) {
      const htmlRes = await ctx.request('GET', '/');
      assert.strictEqual(htmlRes.status, 200);
      assert.match(htmlRes.text, /<link[^>]+href=["']style\.css["'][^>]*>/i);
      assert.match(htmlRes.text, /<script[^>]+src=["']app\.js["'][^>]*><\/script>/i);
      const externalScripts = [...htmlRes.text.matchAll(/<script[^>]+src=["']([^"']+)["'][^>]*>/gi)].map(
        (m) => m[1]
      );
      assert.deepStrictEqual(
        externalScripts,
        ['app.js'],
        `index.html must keep single external <script src="app.js"> for build.py compatibility, found ${JSON.stringify(externalScripts)}`
      );

      const { page, monitor } = await ctx.newPage({ width: 320, height: 568, isMobile: true });
      await page.goto(`${ctx.baseUrl}/`, { waitUntil: 'networkidle0', timeout: 12000 });
      await page.evaluate(() => document.fonts && document.fonts.ready);

      const mCheck = await page.evaluate(() => {
        const links = [...document.querySelectorAll('.mobile-bar a')];
        return {
          sw: document.documentElement.scrollWidth,
          linkIds: links.map((a) => a.id),
          maxHeight: Math.max(...links.map((a) => Math.round(a.getBoundingClientRect().height))),
        };
      });

      assert.ok(mCheck.sw <= 320, `Horizontal overflow at 320x568: scrollWidth=${mCheck.sw}`);
      assert.deepStrictEqual(mCheck.linkIds, ['mb-menu', 'mb-book', 'mb-order']);
      assert.ok(
        mCheck.maxHeight <= 52,
        `.mobile-bar wrapped at 320x568: max link height ${mCheck.maxHeight}px > 52px`
      );
      monitor.assertClean('320x568 mobile-bar');
    },
  },

  // =========================================================================
  // FEATURE F4 — Sold-Out 409 Races, Invalid Orders & Deleted-Table QR (6)
  // =========================================================================
  {
    id: 'T2-F4-01',
    tier: 2,
    feature: 'F4',
    features: ['F4', 'F12'],
    name: 'Sold-Out 409 SOLD_OUT Race on POST /api/orders Keeps Table Clean Empty',
    async fn(ctx) {
      assertJsonOk(await ctx.request('PATCH', '/api/admin/menu/bun-dau', { available: 0 }), 200);

      const res = await ctx.request('POST', '/api/orders', {
        table_code: '01',
        items: [{ item_id: 'bun-dau', qty: 1 }],
      });
      assertError(res, 409, 'SOLD_OUT');

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/01/session'), 200);
      assert.strictEqual(sess.table.status, 'empty');
      assert.strictEqual(sess.order, null);
    },
  },
  {
    id: 'T2-F4-02',
    tier: 2,
    feature: 'F4',
    features: ['F4'],
    name: 'Empty items: [] and Invalid qty (0, -2, Missing) on POST /api/orders Rejected With 400',
    async fn(ctx) {
      const payloads = [
        { table_code: '01', items: [] },
        { table_code: '01', items: [{ item_id: 'pho-bo', qty: 0 }] },
        { table_code: '01', items: [{ item_id: 'pho-bo', qty: -2 }] },
        { table_code: '01' },
      ];
      for (const p of payloads) {
        const res = await ctx.request('POST', '/api/orders', p);
        assertError(res, 400);
      }
      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/01/session'), 200);
      assert.strictEqual(sess.table.status, 'empty');
      assert.strictEqual(sess.order, null);
    },
  },
  {
    id: 'T2-F4-03',
    tier: 2,
    feature: 'F4',
    features: ['F4'],
    name: 'Unknown table_code ("99") or Unknown item_id on POST /api/orders Rejected With 404',
    async fn(ctx) {
      assertError(
        await ctx.request('POST', '/api/orders', {
          table_code: '99',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        }),
        404
      );
      assertError(
        await ctx.request('POST', '/api/orders', {
          table_code: '01',
          items: [{ item_id: 'pizza-hai-san', qty: 1 }],
        }),
        404
      );
    },
  },
  {
    id: 'T2-F4-04',
    tier: 2,
    feature: 'F4',
    features: ['F4'],
    name: 'Customer Scanning Deleted / Non-Existent Table QR (/order?ban=99) Opens #ov-picker',
    readOnly: true,
    async fn(ctx) {
      const { page, monitor } = await ctx.newPage({ width: 1280, height: 800 });
      await page.evaluateOnNewDocument(() => {
        try {
          localStorage.setItem('hv-table', '99');
        } catch {}
      });

      await monitor.allowStatuses([404], async () => {
        await page.goto(`${ctx.baseUrl}/order?ban=99`, {
          waitUntil: 'networkidle0',
          timeout: 12000,
        });
      });

      await page.waitForFunction(
        () => document.getElementById('ov-picker')?.hidden === false,
        { timeout: 6000 }
      );
      const tableNo = await page.$eval('#ov-table-no', (el) => el.textContent.trim());
      assert.notStrictEqual(tableNo, '99', 'Invalid table 99 must not remain bound');
      monitor.assertClean('/order?ban=99 fallback picker');
    },
  },
  {
    id: 'T2-F4-05',
    tier: 2,
    feature: 'F4',
    features: ['F4', 'F12'],
    name: 'Sold-Out Card Blocks Add Interaction & Unmatched Search Shows #ov-none Empty State',
    async fn(ctx) {
      assertJsonOk(await ctx.request('PATCH', '/api/admin/menu/muc-nuong', { available: 0 }), 200);

      const { page, monitor } = await ctx.newPage({ width: 1280, height: 800 });
      await page.goto(`${ctx.baseUrl}/order?ban=02`, { waitUntil: 'networkidle0', timeout: 12000 });
      await page.waitForSelector('article.ov-card[data-id="muc-nuong"].sold-out');

      await page.evaluate(() => {
        const card = document.querySelector('article.ov-card[data-id="muc-nuong"]');
        card.querySelector('[data-act="+"]')?.click();
      });
      await sleep(150);

      const sendDisabled = await page.$eval('#ov-send', (el) => el.disabled);
      assert.strictEqual(sendDisabled, true, 'Sold-out dish click must not add items to orderCart');

      await page.evaluate(() => {
        const inp = document.getElementById('ov-search');
        inp.value = 'sushi cá hồi';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await sleep(200);

      const emptyState = await page.evaluate(() => ({
        visibleCards: document.querySelectorAll('#ov-grid article.ov-card').length,
        noneHidden: document.getElementById('ov-none').hidden,
      }));
      assert.strictEqual(emptyState.visibleCards, 0);
      assert.strictEqual(emptyState.noneHidden, false);
      monitor.assertClean('sold-out & #ov-none');
    },
  },
  {
    id: 'T2-F4-06',
    tier: 2,
    feature: 'F4',
    features: ['F4', 'F1'],
    name: 'Multi-Item Mixed Availability Transaction Rollback Atomicity (409 SOLD_OUT)',
    async fn(ctx) {
      assertJsonOk(await ctx.request('PATCH', '/api/admin/menu/cha-ca', { available: 0 }), 200);

      const res = await ctx.request('POST', '/api/orders', {
        table_code: '02',
        items: [
          { item_id: 'pho-bo', qty: 1 },
          { item_id: 'cha-ca', qty: 1 },
        ],
      });
      assertError(res, 409, 'SOLD_OUT');

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/02/session'), 200);
      assert.strictEqual(sess.table.status, 'empty');
      assert.strictEqual(sess.order, null, 'Mixed sold-out cart must rollback atomically');
    },
  },

  // =========================================================================
  // FEATURE F5 — Service Alert Guards, Coalescing & Status Invariants (5)
  // =========================================================================
  {
    id: 'T2-F5-01',
    tier: 2,
    feature: 'F5',
    features: ['F5'],
    name: 'request_bill on Empty Table Rejected With 409 Conflict',
    async fn(ctx) {
      const res = await ctx.request('POST', '/api/alerts', {
        table_code: '03',
        type: 'request_bill',
      });
      assertError(res, 409);

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/03/session'), 200);
      assert.strictEqual(sess.table.status, 'empty');
      assert.strictEqual((sess.pendingAlerts || []).length, 0);
    },
  },
  {
    id: 'T2-F5-02',
    tier: 2,
    feature: 'F5',
    features: ['F5'],
    name: 'Duplicate Pending Alert Coalescing on Same Table & Type Prevents Alert Flood',
    async fn(ctx) {
      assert2xxOk(
        await ctx.request('POST', '/api/alerts', {
          table_code: '04',
          type: 'call_waiter',
          message: 'Lần 1',
        })
      );
      assert2xxOk(
        await ctx.request('POST', '/api/alerts', {
          table_code: '04',
          type: 'call_waiter',
          message: 'Lần 2',
        })
      );

      const pending = assertJsonOk(await ctx.request('GET', '/api/alerts?status=pending'), 200);
      const b4Waiter = (pending.alerts || []).filter(
        (a) => String(a.table_code) === '04' && a.type === 'call_waiter'
      );
      assert.strictEqual(
        b4Waiter.length,
        1,
        `Duplicate pending call_waiter on Bàn 04 must coalesce to 1, found ${b4Waiter.length}`
      );
    },
  },
  {
    id: 'T2-F5-03',
    tier: 2,
    feature: 'F5',
    features: ['F5'],
    name: 'Invalid Alert type (400) & Unknown table_code (404)',
    readOnly: true,
    async fn(ctx) {
      assertError(
        await ctx.request('POST', '/api/alerts', {
          table_code: '04',
          type: 'emergency',
        }),
        400
      );
      assertError(
        await ctx.request('POST', '/api/alerts', {
          table_code: '99',
          type: 'call_waiter',
        }),
        404
      );
    },
  },
  {
    id: 'T2-F5-04',
    tier: 2,
    feature: 'F5',
    features: ['F5'],
    name: 'Resolving Non-Existent Alert (404) & Double-Resolve Idempotency/Safety',
    async fn(ctx) {
      assertError(await ctx.request('PATCH', '/api/alerts/999999/resolve'), 404);

      const created = assert2xxOk(
        await ctx.request('POST', '/api/alerts', {
          table_code: '04',
          type: 'call_waiter',
        })
      );
      const alertId = (created.alert || created).id;

      assertJsonOk(await ctx.request('PATCH', `/api/alerts/${alertId}/resolve`), 200);
      const second = await ctx.request('PATCH', `/api/alerts/${alertId}/resolve`);
      assert.ok([200, 409].includes(second.status), `Expected 200 or 409 on double resolve, got ${second.status}`);
    },
  },
  {
    id: 'T2-F5-05',
    tier: 2,
    feature: 'F5',
    features: ['F5'],
    name: 'call_waiter Preserves occupied Table Status While Only request_bill Sets payment_requested',
    async fn(ctx) {
      assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '05',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        })
      );

      assert2xxOk(
        await ctx.request('POST', '/api/alerts', {
          table_code: '05',
          type: 'call_waiter',
        })
      );
      const afterCall = assertJsonOk(await ctx.request('GET', '/api/tables/05/session'), 200);
      assert.strictEqual(afterCall.table.status, 'occupied');

      assert2xxOk(
        await ctx.request('POST', '/api/alerts', {
          table_code: '05',
          type: 'request_bill',
        })
      );
      const afterBill = assertJsonOk(await ctx.request('GET', '/api/tables/05/session'), 200);
      assert.strictEqual(afterBill.table.status, 'payment_requested');
    },
  },

  // =========================================================================
  // FEATURE F6 — Kitchen KDS State-Machine Conflict & Batch Guards (5)
  // =========================================================================
  {
    id: 'T2-F6-01',
    tier: 2,
    feature: 'F6',
    features: ['F6', 'F7'],
    name: 'Kitchen undo: true Rejected (409) After Hall Already Confirmed Item served',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '06',
          items: [{ item_id: 'pho-ga', qty: 1 }],
        })
      );
      const itemId = extractOrderItems(ord.order || ord)[0].id;
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'ready_for_hall' }),
        200
      );
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'served' }),
        200
      );

      const undoRes = await ctx.request('PATCH', `/api/order-items/${itemId}`, { undo: true });
      assertError(undoRes, 409);

      const check = assertJsonOk(await ctx.request('GET', '/api/tables/06/session'), 200);
      const item = extractOrderItems(check.order)[0];
      assert.strictEqual(item.status, 'served');
      assert.ok(item.served_at);
    },
  },
  {
    id: 'T2-F6-02',
    tier: 2,
    feature: 'F6',
    features: ['F6', 'F9'],
    name: 'Kitchen Cannot Cook or Transfer a cancelled Item (409 Conflict)',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '06',
          items: [
            { item_id: 'pho-ga', qty: 1 },
            { item_id: 'bun-rieu', qty: 1 },
          ],
        })
      );
      const bunRieuId = extractOrderItems(ord.order || ord).find((i) => i.item_id === 'bun-rieu').id;
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${bunRieuId}`, { status: 'cancelled' }),
        200
      );

      assertError(
        await ctx.request('PATCH', `/api/order-items/${bunRieuId}`, { status: 'cooking' }),
        409
      );
      assertError(
        await ctx.request('PATCH', `/api/order-items/${bunRieuId}`, { status: 'ready_for_hall' }),
        409
      );
    },
  },
  {
    id: 'T2-F6-03',
    tier: 2,
    feature: 'F6',
    features: ['F6', 'F10'],
    name: 'Modifying Order Items on a Closed (paid) Order Rejected With 409',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '06',
          items: [{ item_id: 'pho-ga', qty: 1 }],
        })
      );
      const orderObj = ord.order || ord;
      const itemId = extractOrderItems(orderObj)[0].id;

      assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderObj.id}/checkout`, {
          payment_method: 'transfer',
          unserved_action: 'serve_all',
        })
      );

      assertError(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'cooking' }),
        409
      );
      assertError(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { qty: 5 }),
        409
      );
    },
  },
  {
    id: 'T2-F6-04',
    tier: 2,
    feature: 'F6',
    features: ['F6'],
    name: 'POST /api/kitchen/batch Validation (400 on Missing Target or Invalid action)',
    readOnly: true,
    async fn(ctx) {
      assertError(
        await ctx.request('POST', '/api/kitchen/batch', { action: 'start_cooking' }),
        400
      );
      assertError(
        await ctx.request('POST', '/api/kitchen/batch', { action: 'burn_food', order_id: 1 }),
        400
      );
    },
  },
  {
    id: 'T2-F6-05',
    tier: 2,
    feature: 'F6',
    features: ['F6'],
    name: 'PATCH /api/order-items/999999 & GET /api/orders/999999 Unknown IDs Return 404 Not Found',
    readOnly: true,
    async fn(ctx) {
      const rCook = await ctx.request('PATCH', '/api/order-items/999999', { status: 'cooking' });
      assertError(rCook, 404, null, 'PATCH unknown order item cooking');

      const rUndo = await ctx.request('PATCH', '/api/order-items/999999', { undo: true });
      assertError(rUndo, 404, null, 'PATCH unknown order item undo');

      const rOrd = await ctx.request('GET', '/api/orders/999999');
      assertError(rOrd, 404, null, 'GET unknown order 999999');
    },
  },

  // =========================================================================
  // FEATURE F7 — Hall Runner Idempotency, Mixed-Batch Safety & Empty Queue (5)
  // =========================================================================
  {
    id: 'T2-F7-01',
    tier: 2,
    feature: 'F7',
    features: ['F7'],
    name: 'Concurrent Duplicate Hall Runner served Taps Are Idempotent (200 OK)',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '07',
          items: [{ item_id: 'goi-cuon', qty: 1 }],
        })
      );
      const itemId = extractOrderItems(ord.order || ord)[0].id;
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'ready_for_hall' }),
        200
      );

      const [r1, r2] = await Promise.all([
        ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'served' }),
        ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'served' }),
      ]);
      assertJsonOk(r1, 200);
      assertJsonOk(r2, 200);

      const r3 = assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'served' }),
        200
      );
      const item = r3.item || r3.orderItem || extractOrderItems(r3.order)[0];
      assert.strictEqual(item.status, 'served');
      assert.ok(item.served_at);
    },
  },
  {
    id: 'T2-F7-02',
    tier: 2,
    feature: 'F7',
    features: ['F7'],
    name: 'POST /api/hall/serve-batch With Empty Target ({} or item_ids: []) Returns 400 Bad Request',
    readOnly: true,
    async fn(ctx) {
      const rEmptyObj = await ctx.request('POST', '/api/hall/serve-batch', {});
      assertError(rEmptyObj, 400, null, 'serve-batch empty object');

      const rEmptyList = await ctx.request('POST', '/api/hall/serve-batch', { item_ids: [] });
      assertError(rEmptyList, 400, null, 'serve-batch empty item_ids');
    },
  },
  {
    id: 'T2-F7-03',
    tier: 2,
    feature: 'F7',
    features: ['F7', 'F9'],
    name: 'POST /api/hall/serve-batch Never Resurrects cancelled Items',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '08',
          items: [
            { item_id: 'pho-bo', qty: 1 },
            { item_id: 'cha-gio', qty: 1 },
            { item_id: 'tra-chanh', qty: 1 },
          ],
        })
      );
      const items = extractOrderItems(ord.order || ord);
      const itemA = items.find((i) => i.item_id === 'pho-bo');
      const itemB = items.find((i) => i.item_id === 'cha-gio');

      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemA.id}`, { status: 'ready_for_hall' }),
        200
      );
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemB.id}`, { status: 'cancelled' }),
        200
      );

      assert2xxOk(await ctx.request('POST', '/api/hall/serve-batch', { table_code: '08' }));

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/08/session'), 200);
      const afterItems = extractOrderItems(sess.order);
      assert.strictEqual(afterItems.find((i) => i.id === itemA.id).status, 'served');
      assert.strictEqual(
        afterItems.find((i) => i.id === itemB.id).status,
        'cancelled',
        'serve-batch must NEVER resurrect cancelled items'
      );
    },
  },
  {
    id: 'T2-F7-04',
    tier: 2,
    feature: 'F7',
    features: ['F7'],
    name: 'Marking a cancelled Item served via PATCH /api/order-items/:id Returns 409',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '08',
          items: [
            { item_id: 'pho-bo', qty: 1 },
            { item_id: 'cha-gio', qty: 1 },
          ],
        })
      );
      const chaGioId = extractOrderItems(ord.order || ord).find((i) => i.item_id === 'cha-gio').id;
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${chaGioId}`, { status: 'cancelled' }),
        200
      );

      assertError(
        await ctx.request('PATCH', `/api/order-items/${chaGioId}`, { status: 'served' }),
        409
      );
    },
  },
  {
    id: 'T2-F7-05',
    tier: 2,
    feature: 'F7',
    features: ['F7'],
    name: 'Hall /hall Empty Queue & Zero Pending Alerts Browser Resilience',
    readOnly: true,
    async fn(ctx) {
      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/hall`, { waitUntil: 'networkidle0', timeout: 12000 });
      const bodyLen = await page.$eval('body', (b) => (b.innerText || '').trim().length);
      assert.ok(bodyLen > 10, 'Expected clean Vietnamese empty-queue state on /hall');
      monitor.assertClean('/hall empty queue');
    },
  },

  // =========================================================================
  // FEATURE F8 — POS Concurrency, Check-In Conflicts & Takeaway Isolation (5)
  // =========================================================================
  {
    id: 'T2-F8-01',
    tier: 2,
    feature: 'F8',
    features: ['F8', 'F3'],
    name: 'Reservation Check-In Onto Already occupied Table Rejected With 409',
    async fn(ctx) {
      const boot = assertJsonOk(await ctx.request('GET', '/api/bootstrap'), 200);
      assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '09',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        })
      );

      const rsv = assert2xxOk(
        await ctx.request('POST', '/api/reservations', {
          customer_name: 'Đỗ Hải Đăng',
          phone: '0911888999',
          guest_count: 4,
          booking_date: boot.businessDate,
          booking_time: '19:30',
        })
      );
      const resId = (rsv.reservation || rsv).id;

      assertError(
        await ctx.request('POST', `/api/reservations/${resId}/check-in`, {
          table_code: '09',
        }),
        409
      );
    },
  },
  {
    id: 'T2-F8-02',
    tier: 2,
    feature: 'F8',
    features: ['F8', 'F3'],
    name: 'Check-In on Unknown Reservation (404) & Cancelled Reservation (409)',
    async fn(ctx) {
      assertError(
        await ctx.request('POST', '/api/reservations/999999/check-in', { table_code: '10' }),
        404
      );

      const boot = assertJsonOk(await ctx.request('GET', '/api/bootstrap'), 200);
      const rsv = assert2xxOk(
        await ctx.request('POST', '/api/reservations', {
          customer_name: 'Lý Thuỳ Linh',
          phone: '0911777666',
          guest_count: 2,
          booking_date: boot.businessDate,
          booking_time: '20:00',
        })
      );
      const resId = (rsv.reservation || rsv).id;

      assertJsonOk(
        await ctx.request('PATCH', `/api/reservations/${resId}`, { status: 'cancelled' }),
        200
      );
      assertError(
        await ctx.request('POST', `/api/reservations/${resId}/check-in`, { table_code: '10' }),
        409
      );
      const s10 = assertJsonOk(await ctx.request('GET', '/api/tables/10/session'), 200);
      assert.strictEqual(s10.table.status, 'empty');
    },
  },
  {
    id: 'T2-F8-03',
    tier: 2,
    feature: 'F8',
    features: ['F8', 'F1'],
    name: 'Multiple Concurrent Walk-In takeaway Orders (table_id IS NULL) Do Not Collide',
    async fn(ctx) {
      const responses = await Promise.all([
        ctx.request('POST', '/api/orders', {
          order_type: 'takeaway',
          items: [{ item_id: 'banh-mi', qty: 1 }],
        }),
        ctx.request('POST', '/api/orders', {
          order_type: 'takeaway',
          items: [{ item_id: 'cf-sua-da', qty: 1 }],
        }),
        ctx.request('POST', '/api/orders', {
          order_type: 'takeaway',
          items: [{ item_id: 'tra-chanh', qty: 1 }],
        }),
      ]);

      const ids = new Set(responses.map((r) => (assert2xxOk(r).order || r.json).id));
      assert.strictEqual(ids.size, 3, 'Expected 3 distinct open takeaway order IDs');
    },
  },
  {
    id: 'T2-F8-04',
    tier: 2,
    feature: 'F8',
    features: ['F8', 'F4', 'F1'],
    name: 'Concurrent Dine-In POST /api/orders on Same Table Coalesce Into Single Open Order',
    async fn(ctx) {
      const [r1, r2] = await Promise.all([
        ctx.request('POST', '/api/orders', {
          table_code: '10',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        }),
        ctx.request('POST', '/api/orders', {
          table_code: '10',
          items: [{ item_id: 'cf-sua-da', qty: 1 }],
        }),
      ]);
      assert2xxOk(r1);
      assert2xxOk(r2);

      const openOrders = assertJsonOk(await ctx.request('GET', '/api/orders?status=open'), 200).orders || [];
      const b10Orders = openOrders.filter((o) => String(o.table_code) === '10');
      assert.strictEqual(b10Orders.length, 1, 'idx_orders_one_open_per_table must enforce 1 open order');

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/10/session'), 200);
      assert.strictEqual(Number(sess.order.current_round), 2);
      assert.strictEqual(extractOrderTotals(sess.order).subtotal, 95000);
    },
  },
  {
    id: 'T2-F8-05',
    tier: 2,
    feature: 'F8',
    features: ['F8', 'F10'],
    name: 'Cancelling an Already paid Order Rejected With 409',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '10',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        })
      );
      const orderId = (ord.order || ord).id;
      assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
          payment_method: 'cash',
          cash_tendered: 200000,
          unserved_action: 'serve_all',
        })
      );

      assertError(await ctx.request('POST', `/api/orders/${orderId}/cancel`), 409);
    },
  },

  // =========================================================================
  // FEATURE F9 — POS Bill Guards, Move/Merge/Split Conflicts & Clamping (6)
  // =========================================================================
  {
    id: 'T2-F9-01',
    tier: 2,
    feature: 'F9',
    features: ['F9', 'F12'],
    name: 'POS Add Item (POST /api/orders/:id/items) Rejects Sold-Out Dish With 409 SOLD_OUT',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '11',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        })
      );
      const orderId = (ord.order || ord).id;

      assertJsonOk(await ctx.request('PATCH', '/api/admin/menu/bo-la-lot', { available: 0 }), 200);

      const res = await ctx.request('POST', `/api/orders/${orderId}/items`, {
        items: [{ item_id: 'bo-la-lot', qty: 1 }],
      });
      assertError(res, 409, 'SOLD_OUT');

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/11/session'), 200);
      assert.strictEqual(extractOrderTotals(sess.order).subtotal, 65000);
    },
  },
  {
    id: 'T2-F9-02',
    tier: 2,
    feature: 'F9',
    features: ['F9'],
    name: 'PATCH /api/order-items/:id With qty <= 0 Cancels Line & Recalculates Subtotal',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '11',
          items: [
            { item_id: 'pho-bo', qty: 1 },
            { item_id: 'tra-chanh', qty: 2 },
          ],
        })
      );
      const orderId = (ord.order || ord).id;
      const traLine = extractOrderItems(ord.order || ord).find((i) => i.item_id === 'tra-chanh');

      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${traLine.id}`, { qty: 0 }),
        200
      );

      const updated = assertJsonOk(await ctx.request('GET', `/api/orders/${orderId}`), 200);
      const uTra = extractOrderItems(updated).find((i) => i.id === traLine.id);
      assert.strictEqual(uTra.status, 'cancelled');
      assert.strictEqual(extractOrderTotals(updated).subtotal, 65000);
    },
  },
  {
    id: 'T2-F9-03',
    tier: 2,
    feature: 'F9',
    features: ['F9'],
    name: 'Move-Table to Already occupied Table (409) & Unknown Table (404/400)',
    async fn(ctx) {
      assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '09',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        })
      );
      const ord11 = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '11',
          items: [{ item_id: 'bun-cha', qty: 1 }],
        })
      );
      const ban11OrderId = (ord11.order || ord11).id;

      assertError(
        await ctx.request('POST', `/api/orders/${ban11OrderId}/move-table`, {
          target_table_code: '09',
        }),
        409
      );
      assertError(
        await ctx.request('POST', `/api/orders/${ban11OrderId}/move-table`, {
          target_table_code: '99',
        }),
        [404, 400]
      );
    },
  },
  {
    id: 'T2-F9-04',
    tier: 2,
    feature: 'F9',
    features: ['F9'],
    name: 'Merge-Table to Same Table (400) & to empty Table (409/400)',
    async fn(ctx) {
      const ord11 = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '11',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        })
      );
      const ban11OrderId = (ord11.order || ord11).id;

      assertError(
        await ctx.request('POST', `/api/orders/${ban11OrderId}/merge-table`, {
          target_table_code: '11',
        }),
        400
      );
      assertError(
        await ctx.request('POST', `/api/orders/${ban11OrderId}/merge-table`, {
          target_table_code: '12',
        }),
        [409, 400]
      );
    },
  },
  {
    id: 'T2-F9-05',
    tier: 2,
    feature: 'F9',
    features: ['F9', 'F10'],
    name: 'Split-Checkout Invalid qty (0, > item.qty, Empty items) & Underpaid Cash Rejected (400)',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '11',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        })
      );
      const orderObj = ord.order || ord;
      const phoLine = extractOrderItems(orderObj)[0];
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${phoLine.id}`, { status: 'ready_for_hall' }),
        200
      );
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${phoLine.id}`, { status: 'served' }),
        200
      );

      for (const badPayload of [
        { items: [], payment_method: 'card' },
        { items: [{ order_item_id: phoLine.id, qty: 0 }], payment_method: 'card' },
        { items: [{ order_item_id: phoLine.id, qty: 5 }], payment_method: 'card' },
        {
          items: [{ order_item_id: phoLine.id, qty: 1 }],
          vat_rate: 0,
          service_rate: 0,
          payment_method: 'cash',
          cash_tendered: 10000,
        },
      ]) {
        assertError(
          await ctx.request('POST', `/api/orders/${orderObj.id}/split-checkout`, badPayload),
          400
        );
      }

      const s11 = assertJsonOk(await ctx.request('GET', '/api/tables/11/session'), 200);
      assert.strictEqual(extractOrderTotals(s11.order).subtotal, 65000);
    },
  },
  {
    id: 'T2-F9-06',
    tier: 2,
    feature: 'F9',
    features: ['F9'],
    name: 'Discount Clamping (amount > subtotal, percent > 100, Negative) & Math.round Integer Precision',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '12',
          items: [
            { item_id: 'pho-bo', qty: 1 },
            { item_id: 'cha-gio', qty: 1 },
          ],
        })
      );
      const orderId = (ord.order || ord).id;

      // 1. amount > subtotal clamped to subtotal (grand_total = 0, never negative)
      const p1 = assertJsonOk(
        await ctx.request('PATCH', `/api/orders/${orderId}/pricing`, {
          discount_type: 'amount',
          discount_value: 500000,
          vat_rate: 10,
          service_rate: 5,
        }),
        200
      );
      const t1 = extractOrderTotals(p1.order || p1);
      assert.strictEqual(t1.discount_amount, 115000);
      assert.strictEqual(t1.grand_total, 0);

      // 2. percent > 100 either clamped to 100% or rejected 400
      const r2 = await ctx.request('PATCH', `/api/orders/${orderId}/pricing`, {
        discount_type: 'percent',
        discount_value: 150,
        vat_rate: 10,
        service_rate: 5,
      });
      if (r2.status === 200) {
        const t2 = extractOrderTotals(r2.json.order || r2.json);
        assert.strictEqual(t2.discount_amount, 115000);
        assert.strictEqual(t2.grand_total, 0);
      } else {
        assertError(r2, 400);
      }

      // 3. negative discount either clamped to 0 or rejected 400
      const r3 = await ctx.request('PATCH', `/api/orders/${orderId}/pricing`, {
        discount_type: 'amount',
        discount_value: -5000,
        vat_rate: 0,
        service_rate: 0,
      });
      if (r3.status === 200) {
        const t3 = extractOrderTotals(r3.json.order || r3.json);
        assert.strictEqual(t3.discount_amount, 0);
        assert.strictEqual(t3.grand_total, 115000);
      } else {
        assertError(r3, 400);
      }

      // 4. Non-integer Dong rounding vector (115,000 with 7% disc, 5% service, 8% VAT)
      const p4 = assertJsonOk(
        await ctx.request('PATCH', `/api/orders/${orderId}/pricing`, {
          discount_type: 'percent',
          discount_value: 7,
          service_rate: 5,
          vat_rate: 8,
        }),
        200
      );
      const t4 = extractOrderTotals(p4.order || p4);
      assert.strictEqual(t4.discount_amount, 8050);
      assert.strictEqual(t4.after_discount, 106950);
      assert.strictEqual(t4.service_amount, 5348);
      assert.strictEqual(t4.vat_amount, 8984);
      assert.strictEqual(t4.grand_total, 121282);
      assert.strictEqual(Number.isInteger(t4.grand_total), true);
    },
  },

  // =========================================================================
  // FEATURE F10 — Checkout Unserved Guards, Underpayment & 0-Item Guards (5)
  // =========================================================================
  {
    id: 'T2-F10-01',
    tier: 2,
    feature: 'F10',
    features: ['F10'],
    name: 'Checkout With Unserved Items Omitting unserved_action Rejected With 409 UNSERVED_ITEMS',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '12',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        })
      );
      const orderId = (ord.order || ord).id;

      const res = await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
        payment_method: 'transfer',
      });
      assertError(res, 409, 'UNSERVED_ITEMS');

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/12/session'), 200);
      assert.strictEqual(sess.table.status, 'occupied');
      assert.strictEqual(sess.order.status, 'open');
    },
  },
  {
    id: 'T2-F10-02',
    tier: 2,
    feature: 'F10',
    features: ['F10'],
    name: 'Checkout With unserved_action: cancel_unserved Bills Strictly Served Items & Frees Table',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '12',
          items: [
            { item_id: 'pho-bo', qty: 1 },
            { item_id: 'cha-gio', qty: 1 },
          ],
        })
      );
      const orderObj = ord.order || ord;
      const phoLine = extractOrderItems(orderObj).find((i) => i.item_id === 'pho-bo');

      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${phoLine.id}`, { status: 'ready_for_hall' }),
        200
      );
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${phoLine.id}`, { status: 'served' }),
        200
      );

      const out = assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderObj.id}/checkout`, {
          payment_method: 'transfer',
          discount_value: 0,
          vat_rate: 0,
          service_rate: 0,
          unserved_action: 'cancel_unserved',
        })
      );
      const inv = out.invoice || out;
      assert.strictEqual(Number(inv.subtotal), 65000);
      assert.strictEqual(Number(inv.grand_total), 65000);

      const invDetail = assertJsonOk(await ctx.request('GET', `/api/invoices/${inv.id}`), 200).invoice;
      assert.strictEqual(invDetail.items.length, 1);
      assert.strictEqual(invDetail.items[0].item_id, 'pho-bo');

      const s12 = assertJsonOk(await ctx.request('GET', '/api/tables/12/session'), 200);
      assert.strictEqual(s12.table.status, 'empty');
    },
  },
  {
    id: 'T2-F10-03',
    tier: 2,
    feature: 'F10',
    features: ['F10'],
    name: 'Cash Checkout With cash_tendered < grand_total Rejected With 400',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '11',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        })
      );
      const orderObj = ord.order || ord;
      const itemId = extractOrderItems(orderObj)[0].id;
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'ready_for_hall' }),
        200
      );
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'served' }),
        200
      );

      const res = await ctx.request('POST', `/api/orders/${orderObj.id}/checkout`, {
        payment_method: 'cash',
        vat_rate: 0,
        service_rate: 0,
        cash_tendered: 64999,
      });
      assertError(res, 400);

      const s11 = assertJsonOk(await ctx.request('GET', '/api/tables/11/session'), 200);
      assert.strictEqual(s11.table.status, 'occupied');
    },
  },
  {
    id: 'T2-F10-04',
    tier: 2,
    feature: 'F10',
    features: ['F10'],
    name: 'Checkout With All Items Cancelled (0 Payable Items) Rejected With 400',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '13',
          items: [{ item_id: 'tra-chanh', qty: 1 }],
        })
      );
      const orderObj = ord.order || ord;
      const lineId = extractOrderItems(orderObj)[0].id;
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${lineId}`, { status: 'cancelled' }),
        200
      );

      assertError(
        await ctx.request('POST', `/api/orders/${orderObj.id}/checkout`, {
          payment_method: 'transfer',
        }),
        400
      );
    },
  },
  {
    id: 'T2-F10-05',
    tier: 2,
    feature: 'F10',
    features: ['F10'],
    name: 'Double Checkout on Already paid Order Rejected (409/404) & Unknown Invoice Returns 404',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '11',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        })
      );
      const orderId = (ord.order || ord).id;
      assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
          payment_method: 'cash',
          vat_rate: 0,
          service_rate: 0,
          cash_tendered: 65000,
          unserved_action: 'serve_all',
        })
      );

      const dup = await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
        payment_method: 'cash',
        vat_rate: 0,
        service_rate: 0,
        cash_tendered: 65000,
      });
      assertError(dup, [409, 404]);

      assertError(await ctx.request('GET', '/api/invoices/999999'), 404);
    },
  },

  // =========================================================================
  // FEATURE F11 — Settings URL Validation, QR Capacity & Table CRUD Guards (6)
  // =========================================================================
  {
    id: 'T2-F11-01',
    tier: 2,
    feature: 'F11',
    features: ['F11'],
    name: 'PUT /api/settings Rejects Invalid qr_base_url Schemes (400) & Accepts Empty or https://',
    async fn(ctx) {
      for (const badUrl of [
        'ftp://192.168.1.10:8080',
        '192.168.1.10:8080',
        'javascript:alert(1)',
      ]) {
        assertError(
          await ctx.request('PUT', '/api/settings', { qr_base_url: badUrl }),
          400,
          null,
          `bad qr_base_url '${badUrl}'`
        );
      }

      assert2xxOk(await ctx.request('PUT', '/api/settings', { qr_base_url: 'https://pos.huongviet.vn' }));
      assert2xxOk(await ctx.request('PUT', '/api/settings', { qr_base_url: '' }));
    },
  },
  {
    id: 'T2-F11-02',
    tier: 2,
    feature: 'F11',
    features: ['F11'],
    name: 'GET /api/qr Rejects Missing/Empty text & Oversized >1200-Byte Payload With 400 (Allows RSA-QR 480B V1–V20)',
    readOnly: true,
    async fn(ctx) {
      assertError(await ctx.request('GET', '/api/qr'), 400, 'QR_EMPTY_TEXT');
      assertError(await ctx.request('GET', '/api/qr?text='), 400, 'QR_EMPTY_TEXT');
      // F7: QR encoder upgraded to V1–V20 (1200B cap) to accommodate 320B RSA+AES-256 HVQR1 URLs & badges
      const rsaSized = 'https://huongviet.vn/order?ban=01&e=' + 'A'.repeat(427);
      const okRes = await ctx.request('GET', `/api/qr?text=${encodeURIComponent(rsaSized)}`);
      assert.strictEqual(okRes.status, 200, `Expected 200 for 463B RSA-QR payload, got ${okRes.status}`);
      assert.ok(String(okRes.text || '').includes('<svg'), 'Expected SVG QR output for RSA-QR payload');
      const huge = 'https://huongviet.vn/' + 'x'.repeat(1200);
      assertError(
        await ctx.request('GET', `/api/qr?text=${encodeURIComponent(huge)}`),
        400,
        'QR_PAYLOAD_TOO_LARGE'
      );
      const v20mOverflow = 'x'.repeat(700);
      assertError(
        await ctx.request('GET', `/api/qr?text=${encodeURIComponent(v20mOverflow)}&ecc=M`),
        400,
        'QR_PAYLOAD_TOO_LARGE'
      );
    },
  },
  {
    id: 'T2-F11-03',
    tier: 2,
    feature: 'F11',
    features: ['F11'],
    name: 'GET /api/qr Long Custom URL Auto-Version Scaling (103+ Bytes) & jsQR Byte-for-Byte Round-Trip',
    readOnly: true,
    async fn(ctx) {
      const shortUrl = 'http://10.0.0.1/order?ban=1';
      const longUrl =
        'https://huong-viet-flagship-hoan-kiem-hanoi.example.com/order?ban=VIP-SAN-VUON-01&utm_source=table_tent';

      const shortQr = assertJsonOk(
        await ctx.request('GET', `/api/qr?text=${encodeURIComponent(shortUrl)}&format=json&ecc=M`),
        200
      );
      const longQr = assertJsonOk(
        await ctx.request('GET', `/api/qr?text=${encodeURIComponent(longUrl)}&format=json&ecc=M`),
        200
      );

      assert.ok(
        longQr.size > shortQr.size,
        `Expected dynamic ISO QR Version scaling (${longQr.size} > ${shortQr.size})`
      );
      assert.strictEqual(decodeQrFromMatrix(longQr.modules).data, longUrl);

      const svgRes = await ctx.request(
        'GET',
        `/api/qr?text=${encodeURIComponent(longUrl)}&format=svg&ecc=M`
      );
      assert.strictEqual(svgRes.status, 200);
      const browser = await ctx.getBrowser();
      const decodedSvg = await decodeQrFromSvgString(svgRes.text, browser);
      assert.strictEqual(decodedSvg.data, longUrl);
    },
  },
  {
    id: 'T2-F11-04',
    tier: 2,
    feature: 'F11',
    features: ['F11'],
    name: 'Admin Table CRUD Duplicate code Conflict (409) on Create ("05" & "5") & Rename',
    async fn(ctx) {
      assertError(
        await ctx.request('POST', '/api/admin/tables', {
          code: '05',
          zone: 'Sân vườn',
          seats: 4,
        }),
        409
      );
      assertError(
        await ctx.request('POST', '/api/admin/tables', {
          code: '5',
          zone: 'Sân vườn',
          seats: 4,
        }),
        409
      );

      const t26 = assert2xxOk(
        await ctx.request('POST', '/api/admin/tables', {
          code: '26',
          zone: 'Sân vườn',
          seats: 4,
        })
      );
      const t26Id = (t26.table || t26).id;

      assertError(
        await ctx.request('PATCH', `/api/admin/tables/${t26Id}`, { code: '01' }),
        409
      );
      assertJsonOk(await ctx.request('DELETE', `/api/admin/tables/${t26Id}`), 200);
    },
  },
  {
    id: 'T2-F11-05',
    tier: 2,
    feature: 'F11',
    features: ['F11'],
    name: 'Deleting Table With Active Open Order Blocked With 409 Conflict',
    async fn(ctx) {
      assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '09',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        })
      );

      const tables = assertJsonOk(await ctx.request('GET', '/api/tables'), 200).tables;
      const t9 = tables.find((t) => String(t.code) === '09');
      assert.ok(t9 && t9.id);

      assertError(await ctx.request('DELETE', `/api/admin/tables/${t9.id}`), 409);

      const afterTables = assertJsonOk(await ctx.request('GET', '/api/tables'), 200).tables;
      assert.ok(afterTables.some((t) => String(t.code) === '09'));
    },
  },
  {
    id: 'T2-F11-06',
    tier: 2,
    feature: 'F11',
    features: ['F11'],
    name: 'Table seats Boundary Validation (0, -2, 61 -> 400; 1, 60 -> 2xx) & Empty code (400)',
    async fn(ctx) {
      for (const bad of [
        { code: '   ', zone: 'Sân vườn', seats: 4 },
        { code: '27', zone: 'Sân vườn', seats: 0 },
        { code: '27', zone: 'Sân vườn', seats: -2 },
        { code: '27', zone: 'Sân vườn', seats: 61 },
      ]) {
        assertError(await ctx.request('POST', '/api/admin/tables', bad), 400);
      }

      const created = assert2xxOk(
        await ctx.request('POST', '/api/admin/tables', {
          code: '27',
          name: 'Bàn 27',
          zone: 'Sân vườn',
          seats: 1,
        })
      );
      const t27Id = (created.table || created).id;

      const patched = assertJsonOk(
        await ctx.request('PATCH', `/api/admin/tables/${t27Id}`, { seats: 60 }),
        200
      );
      assert.strictEqual(Number((patched.table || patched).seats), 60);
      assertJsonOk(await ctx.request('DELETE', `/api/admin/tables/${t27Id}`), 200);
    },
  },

  // =========================================================================
  // FEATURE F12 — Dish Validation, Empty .xlsx, XML Escaping & localhost (5)
  // =========================================================================
  {
    id: 'T2-F12-01',
    tier: 2,
    feature: 'F12',
    features: ['F12'],
    name: 'Admin Dish CRUD Validation (Empty name, price <= 0 -> 400; Duplicate id -> 409; Unknown -> 404)',
    async fn(ctx) {
      for (const bad of [
        { name: '   ', tab: 'Phở & Bún', cat: 'Phở', price: 50000 },
        { name: 'Món giá 0', tab: 'Phở & Bún', cat: 'Phở', price: 0 },
        { name: 'Món giá âm', tab: 'Phở & Bún', cat: 'Phở', price: -10000 },
      ]) {
        assertError(await ctx.request('POST', '/api/admin/menu', bad), 400);
      }

      assertError(
        await ctx.request('POST', '/api/admin/menu', {
          id: 'pho-bo',
          name: 'Phở bò trùng',
          tab: 'Phở & Bún',
          cat: 'Phở',
          price: 65000,
        }),
        409
      );

      assertError(
        await ctx.request('PATCH', '/api/admin/menu/mon-ao-999', { available: 0 }),
        404
      );
      assertError(await ctx.request('DELETE', '/api/admin/menu/mon-ao-999'), 404);
    },
  },
  {
    id: 'T2-F12-02',
    tier: 2,
    feature: 'F12',
    features: ['F12'],
    name: 'Empty Future Date-Range .xlsx Export (0 Invoices) Produces Valid 4-Sheet Workbook With 0 Totals',
    readOnly: true,
    async fn(ctx) {
      const rev = assertJsonOk(
        await ctx.request(
          'GET',
          '/api/admin/revenue?period=custom&from=2099-01-01&to=2099-01-31'
        ),
        200
      );
      assert.strictEqual(Number(rev.kpis.revenue), 0);
      assert.strictEqual(Number(rev.kpis.invoiceCount), 0);
      assert.strictEqual(rev.invoices.length, 0);

      const xlsxRes = await ctx.request(
        'GET',
        '/api/admin/revenue/export.xlsx?period=custom&from=2099-01-01&to=2099-01-31'
      );
      assert.strictEqual(xlsxRes.status, 200);
      const report = verifyXlsxBuffer(xlsxRes.rawBuffer, ctx.downloadDir, 'empty-2099.xlsx');
      assert.deepStrictEqual(report.sheets, EXPECTED_XLSX_SHEETS);
      assert.strictEqual(report.invoiceRowCount, 0);
      assert.strictEqual(report.invoiceGrandSum, 0);
    },
  },
  {
    id: 'T2-F12-03',
    tier: 2,
    feature: 'F12',
    features: ['F12', 'F10'],
    name: 'XML Special Characters (& < > " \') + Vietnamese Diacritics Round-Trip Intact in .xlsx',
    async fn(ctx) {
      const specialDishName = `Phở Đặc Biệt & Bò <"Tái" 'Chín'>`;
      const specialCashier = `Thu ngân <Lan & "Mai">`;

      const dishRes = assert2xxOk(
        await ctx.request('POST', '/api/admin/menu', {
          name: specialDishName,
          tab: 'Phở & Bún',
          cat: 'Phở',
          portion: '1 tô & quẩy',
          price: 88000,
        })
      );
      const dish = dishRes.item || dishRes.dish || dishRes;

      const ordRes = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          order_type: 'takeaway',
          items: [{ item_id: dish.id, qty: 1, note: `Ghi chú <VIP & "Ớt" 'Cay'>` }],
          round_note: `Ghi chú <VIP & "Ớt" 'Cay'>`,
        })
      );
      const orderId = (ordRes.order || ordRes).id;

      assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
          payment_method: 'cash',
          cash_tendered: 100000,
          cashier_name: specialCashier,
          vat_rate: 0,
          service_rate: 0,
          unserved_action: 'serve_all',
        })
      );

      const xlsxRes = await ctx.request('GET', '/api/admin/revenue/export.xlsx?period=day');
      assert.strictEqual(xlsxRes.status, 200);

      // ElementTree.fromstring inside verifyXlsxBuffer will fail immediately if & < > " ' are unescaped
      const report = verifyXlsxBuffer(xlsxRes.rawBuffer, ctx.downloadDir, 'xml-escape-day.xlsx');
      assert.deepStrictEqual(report.sheets, EXPECTED_XLSX_SHEETS);
      assert.ok(
        report.allStrings.some((s) => s.includes(specialDishName)),
        `Expected exact unescaped dish name '${specialDishName}' in .xlsx cells`
      );
    },
  },
  {
    id: 'T2-F12-04',
    tier: 2,
    feature: 'F12',
    features: ['F12'],
    name: 'Invalid Revenue Query Period & Malformed Custom Date Parameters Return 400 Bad Request',
    readOnly: true,
    async fn(ctx) {
      assertError(await ctx.request('GET', '/api/admin/revenue?period=century'), 400);
      assertError(
        await ctx.request(
          'GET',
          '/api/admin/revenue?period=custom&from=not-a-date&to=2026-99-99'
        ),
        400
      );
    },
  },
  {
    id: 'T2-F12-05',
    tier: 2,
    feature: 'F12',
    features: ['F12', 'F11'],
    name: 'Admin /admin Displays Visible Vietnamese LAN/Wi-Fi Warning When qr_base_url Uses localhost',
    async fn(ctx) {
      assert2xxOk(
        await ctx.request('PUT', '/api/settings', {
          qr_base_url: 'http://localhost:8080',
        })
      );

      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/admin`, { waitUntil: 'networkidle0', timeout: 12000 });
      await ensureAdminTab(page, 'tables');

      await waitForText(page, ['localhost', 'lan', 'wi fi', '192 168', 'dien thoai'], {
        mode: 'any',
        timeout: 6000,
      });

      const bodyFolded = fold(await page.$eval('body', (b) => b.innerText || ''));
      assert.ok(
        bodyFolded.includes('localhost') ||
          bodyFolded.includes('lan') ||
          bodyFolded.includes('dien thoai'),
        'Admin UI must warn staff when QR Base URL uses localhost'
      );
      monitor.assertClean('/admin localhost warning');
    },
  },
];

module.exports = {
  tier: 2,
  name: 'Boundary, Negative, Race & Encoding Edge-Case Coverage (F1..F12)',
  tests,
};
