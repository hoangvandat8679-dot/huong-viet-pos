'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');

const {
  SEEDED_DISHES,
  SEEDED_CUTOUT_IDS,
  EXPECTED_XLSX_SHEETS,
  sleep,
  fold,
  parseVndInt,
  asBool,
  assert2xxOk,
  assertJsonOk,
  extractOrderItems,
  extractOrderTotals,
  decodeQrFromMatrix,
  decodeQrFromCard,
  decodeQrFromSvgString,
  verifyXlsxBuffer,
  waitForText,
  clickByText,
  ensureAdminTab,
  checkoutInPosUi,
} = require('./helpers.js');

const tests = [
  // =========================================================================
  // FEATURE F1 — HTTP/REST Server, Port/Env Isolation & SQLite Seed (6 tests)
  // =========================================================================
  {
    id: 'T1-F1-01',
    tier: 1,
    feature: 'F1',
    features: ['F1'],
    name: 'HTML & Vietnamese Alias Route Serving (/, /order, /kitchen, /bep, /hall, /pos, /thanh-toan, /admin, /quan-tri)',
    readOnly: true,
    async fn(ctx) {
      const routes = [
        '/',
        '/order?ban=05',
        '/kitchen',
        '/bep',
        '/hall',
        '/pos',
        '/thanh-toan',
        '/admin',
        '/quan-tri',
      ];
      const bodies = {};
      for (const route of routes) {
        const res = await ctx.request('GET', route);
        assert.strictEqual(res.status, 200, `Expected 200 on ${route}, got ${res.status}`);
        const ct = String(res.headers['content-type'] || '');
        assert.match(ct, /text\/html/i, `Expected text/html Content-Type on ${route}, got ${ct}`);
        assert.match(res.text.trimStart(), /^<!DOCTYPE html>/i, `${route} must start with <!DOCTYPE html>`);
        assert.ok(
          /charset=utf-8/i.test(ct) || /<meta\s+charset=["']?utf-8["']?/i.test(res.text),
          `${route} must specify UTF-8 charset`
        );
        bodies[route] = res.text;
      }
      assert.strictEqual(bodies['/order?ban=05'], bodies['/'], '/order?ban=05 must serve index.html');
      assert.strictEqual(bodies['/bep'], bodies['/kitchen'], '/bep must alias /kitchen');
      assert.strictEqual(bodies['/thanh-toan'], bodies['/pos'], '/thanh-toan must alias /pos');
      assert.strictEqual(bodies['/quan-tri'], bodies['/admin'], '/quan-tri must alias /admin');
    },
  },
  {
    id: 'T1-F1-02',
    tier: 1,
    feature: 'F1',
    features: ['F1', 'F2'],
    name: 'Static CSS, JS, Shared SDK & WebP Asset Delivery With RIFF/WEBP Magic Header Verification',
    readOnly: true,
    async fn(ctx) {
      const textAssets = [
        ['/style.css', /text\/css/i],
        ['/app.js', /javascript/i],
        ['/shared/ops.css', /text\/css/i],
        ['/shared/client.js', /javascript/i],
        ['/shared/qr.js', /javascript/i],
      ];
      for (const [assetPath, mimeRx] of textAssets) {
        const res = await ctx.request('GET', assetPath);
        assert.strictEqual(res.status, 200, `Expected 200 on ${assetPath}`);
        assert.match(String(res.headers['content-type'] || ''), mimeRx, `MIME mismatch on ${assetPath}`);
        assert.ok(res.rawBuffer.length > 50, `Expected non-empty asset ${assetPath}`);
      }

      const webps = ['/images/pho_bo.webp', '/images/menu/pho-ga.webp', '/images/lantern_night.webp'];
      for (const wp of webps) {
        const res = await ctx.request('GET', wp);
        assert.strictEqual(res.status, 200, `Expected 200 on ${wp}`);
        assert.match(String(res.headers['content-type'] || ''), /image\/webp/i);
        assert.ok(res.rawBuffer.length > 100, `WebP buffer too small on ${wp}`);
        assert.strictEqual(res.rawBuffer.subarray(0, 4).toString('ascii'), 'RIFF');
        assert.strictEqual(res.rawBuffer.subarray(8, 12).toString('ascii'), 'WEBP');
      }
    },
  },
  {
    id: 'T1-F1-03',
    tier: 1,
    feature: 'F1',
    features: ['F1'],
    name: 'Bootstrap Endpoint & Ephemeral PORT / HV_DB_PATH Isolation Verification',
    readOnly: true,
    async fn(ctx) {
      assert.notStrictEqual(ctx.port, 8080, 'Isolated test server must never use live port 8080');
      const res = await ctx.request('GET', '/api/bootstrap');
      const body = assertJsonOk(res, 200, 'GET /api/bootstrap');

      assert.ok(!Number.isNaN(Date.parse(body.serverTime)), `Invalid ISO serverTime: ${body.serverTime}`);
      assert.match(String(body.businessDate || ''), /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(body.settings && typeof body.settings === 'object', 'Missing bootstrap.settings');
      assert.ok(
        fold(body.settings.restaurant_name).includes('huong viet'),
        `Expected restaurant_name to contain Hương Việt, got ${body.settings.restaurant_name}`
      );
      assert.ok(String(body.settings.restaurant_address || '').trim().length > 0);
      assert.ok(String(body.settings.restaurant_phone || '').trim().length > 0);

      assert.ok(body.network && typeof body.network === 'object', 'Missing bootstrap.network');
      assert.ok(Array.isArray(body.network.detectedLanIps));
      assert.strictEqual(Number(body.network.port), ctx.port, 'bootstrap.network.port must match process.env.PORT');
      assert.match(String(body.network.effectiveQrBaseUrl || ''), /^https?:\/\/.+/i);
    },
  },
  {
    id: 'T1-F1-04',
    tier: 1,
    feature: 'F1',
    features: ['F1'],
    name: 'Seeded 34-Dish Catalog Completeness, Exact VND Prices, Cutouts & Available Stock State',
    readOnly: true,
    async fn(ctx) {
      const res = await ctx.request('GET', '/api/menu');
      const body = assertJsonOk(res, 200, 'GET /api/menu');
      assert.ok(Array.isArray(body.items), 'Expected items array');
      assert.strictEqual(body.items.length, 34, `Expected 34 seeded dishes, got ${body.items.length}`);

      const byId = new Map(body.items.map((it) => [it.id, it]));
      for (const expected of SEEDED_DISHES) {
        const actual = byId.get(expected.id);
        assert.ok(actual, `Missing seeded dish '${expected.id}'`);
        assert.strictEqual(Number(actual.price), expected.price, `Price mismatch on ${expected.id}`);
        assert.strictEqual(asBool(actual.available), true, `${expected.id} must start available=1`);
        assert.strictEqual(asBool(actual.active ?? 1), true, `${expected.id} must start active=1`);
        assert.strictEqual(
          asBool(actual.is_cutout),
          expected.is_cutout,
          `is_cutout mismatch on ${expected.id}`
        );
      }

      const cutouts = body.items.filter((it) => asBool(it.is_cutout)).map((it) => it.id).sort();
      assert.deepStrictEqual(cutouts, [...SEEDED_CUTOUT_IDS].sort());
    },
  },
  {
    id: 'T1-F1-05',
    tier: 1,
    feature: 'F1',
    features: ['F1'],
    name: 'Seeded 24-Table Floor Completeness (01..24), Zones & Clean Empty State',
    readOnly: true,
    async fn(ctx) {
      const res = await ctx.request('GET', '/api/tables');
      const body = assertJsonOk(res, 200, 'GET /api/tables');
      assert.ok(Array.isArray(body.tables), 'Expected tables array');
      assert.strictEqual(body.tables.length, 24, `Expected 24 seeded tables, got ${body.tables.length}`);

      const codes = body.tables.map((t) => String(t.code)).sort();
      const expectedCodes = Array.from({ length: 24 }, (_, i) => String(i + 1).padStart(2, '0'));
      assert.deepStrictEqual(codes, expectedCodes);

      const zones = new Set(body.tables.map((t) => t.zone));
      for (const z of ['Sân vườn', 'Trong nhà', 'Phòng riêng']) {
        assert.ok(zones.has(z), `Missing seeded zone '${z}'`);
      }

      for (const tbl of body.tables) {
        assert.strictEqual(tbl.status, 'empty', `Table ${tbl.code} must start empty, got ${tbl.status}`);
        assert.ok(!tbl.active_order_id, `Table ${tbl.code} must have null active_order_id`);
        assert.strictEqual(Number(tbl.guest_count || 0), 0, `Table ${tbl.code} guest_count must start 0`);
        assert.ok(Number.isInteger(Number(tbl.seats)) && Number(tbl.seats) >= 1 && Number(tbl.seats) <= 60);
      }
    },
  },
  {
    id: 'T1-F1-06',
    tier: 1,
    feature: 'F1',
    features: ['F1', 'F12'],
    name: 'Multi-Period Deterministic Historical Invoice Seed With Zero Dirty Open Orders',
    readOnly: true,
    async fn(ctx) {
      const openOrdersRes = await ctx.request('GET', '/api/orders?status=open');
      const openBody = assertJsonOk(openOrdersRes, 200);
      assert.strictEqual(
        (openBody.orders || []).length,
        0,
        'Historical seed must not leave dirty open orders'
      );

      const boot = assertJsonOk(await ctx.request('GET', '/api/bootstrap'), 200);
      const businessYear = Number(String(boot.businessDate).slice(0, 4));

      const rDay = assertJsonOk(await ctx.request('GET', '/api/admin/revenue?period=day'), 200);
      const rMonth = assertJsonOk(await ctx.request('GET', '/api/admin/revenue?period=month'), 200);
      const rYear = assertJsonOk(
        await ctx.request('GET', `/api/admin/revenue?period=year&year=${businessYear}`),
        200
      );
      const rPrevYear = assertJsonOk(
        await ctx.request('GET', `/api/admin/revenue?period=year&year=${businessYear - 1}`),
        200
      );

      for (const [label, rep] of [
        ['day', rDay],
        ['month', rMonth],
        ['year', rYear],
        ['prevYear', rPrevYear],
      ]) {
        assert.ok(Number(rep.kpis?.invoiceCount) > 0, `Expected seeded invoices > 0 for ${label}`);
        assert.ok(Number(rep.kpis?.revenue) > 0, `Expected seeded revenue > 0 for ${label}`);
      }
      const totalSeeded =
        Number(rYear.kpis.invoiceCount) + Number(rPrevYear.kpis.invoiceCount);
      assert.ok(
        totalSeeded >= 50,
        `Expected >= 50 seeded multi-period historical invoices across ${businessYear - 1}..${businessYear}, got ${totalSeeded}`
      );
    },
  },

  // =========================================================================
  // FEATURE F2 — RFC 6455 WebSocket Hub (/ws) & Shared Ops Foundation (5 tests)
  // =========================================================================
  {
    id: 'T1-F2-01',
    tier: 1,
    feature: 'F2',
    features: ['F2'],
    name: 'RFC 6455 /ws Upgrade Handshake & Sec-WebSocket-Accept SHA-1 Digest Verification',
    readOnly: true,
    async fn(ctx) {
      const key = crypto.randomBytes(16).toString('base64');
      const expectedAccept = crypto
        .createHash('sha1')
        .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64');

      const headers = await new Promise((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port: ctx.port,
          method: 'GET',
          path: '/ws',
          headers: {
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            'Sec-WebSocket-Version': '13',
            'Sec-WebSocket-Key': key,
          },
          agent: false,
        });
        req.on('upgrade', (res, socket) => {
          assert.strictEqual(res.statusCode, 101);
          socket.destroy();
          resolve(res.headers);
        });
        req.on('response', (res) => {
          reject(new Error(`Expected 101 Upgrade, got HTTP ${res.statusCode}`));
        });
        req.on('error', reject);
        req.end();
      });

      assert.strictEqual(String(headers.upgrade || '').toLowerCase(), 'websocket');
      assert.strictEqual(headers['sec-websocket-accept'], expectedAccept);
    },
  },
  {
    id: 'T1-F2-02',
    tier: 1,
    feature: 'F2',
    features: ['F2'],
    name: 'Real-Time Broadcast Fan-Out Across Concurrent Clients & { type, payload, ts } Envelope',
    async fn(ctx) {
      const wsA = await ctx.connectWs();
      const wsB = await ctx.connectWs();
      const mA = wsA.mark();
      const mB = wsB.mark();

      const putRes = await ctx.request('PUT', '/api/settings', {
        restaurant_phone: '0900 111 222',
      });
      assert2xxOk(putRes, 'PUT /api/settings');

      const [evA, evB] = await Promise.all([
        wsA.waitForEvent('settings:updated', null, 3000, { since: mA }),
        wsB.waitForEvent('settings:updated', null, 3000, { since: mB }),
      ]);

      for (const ev of [evA, evB]) {
        assert.strictEqual(ev.type, 'settings:updated');
        assert.ok(ev.payload && typeof ev.payload === 'object');
        assert.ok(Number.isFinite(ev.ts) && ev.ts > 1700000000000);
      }
    },
  },
  {
    id: 'T1-F2-03',
    tier: 1,
    feature: 'F2',
    features: ['F2', 'F11'],
    name: 'Universal /shared/qr.js Browser window.HVQR Matrix & Offline SVG Contract',
    readOnly: true,
    async fn(ctx) {
      const { page } = await ctx.newPage();
      await page.setContent('<!DOCTYPE html><html><head></head><body></body></html>');
      await page.addScriptTag({ url: `${ctx.baseUrl}/shared/qr.js` });

      const sampleUrl = 'http://192.168.0.2:8080/order?ban=05';
      const probe = await page.evaluate((text) => {
        const hv = window.HVQR;
        if (!hv) return null;
        const encodeFn = hv.encodeMatrix || hv.matrix || hv.encode || hv.createMatrix;
        const svgFn = hv.toSvg || hv.renderSvg || hv.svg || hv.encodeSvg;
        let matrix = null;
        let svg = '';
        if (typeof encodeFn === 'function') {
          const out = encodeFn.call(hv, text, { ecc: 'M' });
          matrix = Array.isArray(out) ? out : out?.modules || null;
        }
        if (typeof svgFn === 'function') {
          svg = svgFn.call(hv, text, { ecc: 'M' });
        } else if (typeof hv === 'function') {
          const out = hv(text);
          svg = typeof out === 'string' ? out : out?.svg || '';
          matrix = out?.modules || matrix;
        }
        return {
          keys: Object.keys(hv),
          hasHv: Boolean(hv),
          matrixSize: Array.isArray(matrix) ? matrix.length : 0,
          matrix,
          svg: String(svg || ''),
        };
      }, sampleUrl);

      assert.ok(probe && probe.hasHv, 'window.HVQR must be exposed by /shared/qr.js');
      assert.ok(
        probe.matrixSize >= 21 && (probe.matrixSize - 17) % 4 === 0,
        `Expected valid ISO/IEC 18004 matrix size (4*V+17), got ${probe.matrixSize}`
      );
      const decoded = decodeQrFromMatrix(probe.matrix);
      assert.strictEqual(decoded.data, sampleUrl);
      if (probe.svg) {
        assert.match(probe.svg.trim(), /^<svg\b/i);
        assert.ok(!/https?:\/\/(?!www\.w3\.org\/2000\/svg)/i.test(probe.svg));
      }
    },
  },
  {
    id: 'T1-F2-04',
    tier: 1,
    feature: 'F2',
    features: ['F2', 'F6'],
    name: 'Shared Operational CSS & Client SDK Browser Load on /kitchen With networkidle0',
    readOnly: true,
    async fn(ctx) {
      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/kitchen`, { waitUntil: 'networkidle0', timeout: 12000 });
      const info = await page.evaluate(() => ({
        sheets: document.styleSheets.length,
        bg: getComputedStyle(document.body).backgroundColor,
        title: document.title,
      }));
      assert.ok(info.sheets >= 1, 'Expected >= 1 loaded stylesheet on /kitchen');
      assert.ok(info.bg && info.bg !== 'rgba(0, 0, 0, 0)', 'Expected styled body background on /kitchen');
      monitor.assertClean('/kitchen load');
    },
  },
  {
    id: 'T1-F2-05',
    tier: 1,
    feature: 'F2',
    features: ['F2', 'F11', 'F12'],
    name: 'Multi-Domain WS Event Subscription Verification (menu:updated & tables:updated)',
    async fn(ctx) {
      const ws = await ctx.connectWs();
      const mark1 = ws.mark();

      assert2xxOk(
        await ctx.request('PATCH', '/api/admin/menu/tra-chanh', { available: 0 }),
        'toggle tra-chanh 0'
      );
      const menuEv = await ws.waitForEvent('menu:updated', null, 3000, { since: mark1 });
      assert.strictEqual(menuEv.type, 'menu:updated');
      assert.ok(Number.isFinite(menuEv.ts));

      assert2xxOk(
        await ctx.request('PATCH', '/api/admin/menu/tra-chanh', { available: 1 }),
        'restore tra-chanh 1'
      );

      const mark2 = ws.mark();
      const createdTbl = assert2xxOk(
        await ctx.request('POST', '/api/admin/tables', {
          code: '90',
          name: 'Bàn 90',
          zone: 'Sân vườn',
          seats: 4,
        }),
        'create table 90'
      );
      const tblEv = await ws.waitForEvent('tables:updated', null, 3000, { since: mark2 });
      assert.strictEqual(tblEv.type, 'tables:updated');
      assert.ok(Number.isFinite(tblEv.ts));

      const tblId = createdTbl.table?.id ?? createdTbl.id;
      if (tblId) {
        assert2xxOk(await ctx.request('DELETE', `/api/admin/tables/${tblId}`), 'delete table 90');
      }
    },
  },

  // =========================================================================
  // FEATURE F3 — Customer Scroll-Story Preservation & Live Reservation (5 tests)
  // =========================================================================
  {
    id: 'T1-F3-01',
    tier: 1,
    feature: 'F3',
    features: ['F3', 'F1'],
    name: 'Landing Page / networkidle0 & Preserved Scroll-Story Structure (5 Cutouts, 5 Plates, Clock, Space)',
    readOnly: true,
    async fn(ctx) {
      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/`, { waitUntil: 'networkidle0', timeout: 12000 });

      const domCheck = await page.evaluate(async () => {
        const trayImgs = [...document.querySelectorAll('#hero-tray img')];
        const plates = [...document.querySelectorAll('#plates .plate')];
        const storyTime = document.getElementById('story-time')?.textContent?.trim() || '';
        document.getElementById('space-indoor')?.click();
        const indoorChecked = document.getElementById('space-indoor')?.getAttribute('aria-checked');
        const spaceCaption = document.getElementById('space-caption')?.textContent || '';
        const broken = [...document.images].filter(
          (img) => img.complete && img.naturalWidth === 0 && img.getAttribute('src')
        ).length;
        return {
          trayCount: trayImgs.length,
          plateCount: plates.length,
          storyTime,
          indoorChecked,
          spaceCaption,
          broken,
        };
      });

      assert.strictEqual(domCheck.trayCount, 5, 'Expected 5 hero-tray cutout images');
      assert.strictEqual(domCheck.plateCount, 5, 'Expected 5 sliding signature plates');
      assert.match(domCheck.storyTime, /^\d{2}:\d{2}$/);
      assert.strictEqual(domCheck.indoorChecked, 'true');
      assert.ok(fold(domCheck.spaceCaption).includes('trong nha'));
      assert.strictEqual(domCheck.broken, 0, 'Expected 0 broken images on landing page');
      monitor.assertClean('landing /');
    },
  },
  {
    id: 'T1-F3-02',
    tier: 1,
    feature: 'F3',
    features: ['F3'],
    name: 'Preserved #menu Tabs (#tab-0..3) & <dialog id="dish-sheet"> Pre-Order Basket Add/Remove Flow',
    readOnly: true,
    async fn(ctx) {
      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/`, { waitUntil: 'networkidle0', timeout: 12000 });

      const tabCount = await page.$$eval('#menu-tabs [role="tab"]', (els) => els.length);
      assert.strictEqual(tabCount, 4, 'Expected 4 menu category tabs (#tab-0..#tab-3)');

      await page.$eval('button.item#item-pho-ga[data-id="pho-ga"]', (el) => el.click());
      await sleep(250);

      const sheetOpen = await page.$eval('#dish-sheet', (d) => d.open);
      assert.strictEqual(sheetOpen, true, '#dish-sheet must open as <dialog>');

      await page.$eval('#ds-plus', (el) => el.click());
      const sheetState = await page.evaluate(() => {
        const btn = document.getElementById('ds-confirm').getBoundingClientRect();
        return {
          qty: document.getElementById('ds-qty').textContent.trim(),
          total: document.getElementById('ds-total').textContent.trim(),
          confirmVis: btn.top >= 0 && btn.bottom <= window.innerHeight + 1,
        };
      });
      assert.strictEqual(sheetState.qty, '2');
      assert.strictEqual(parseVndInt(sheetState.total), 120000);
      assert.strictEqual(sheetState.confirmVis, true, '#ds-confirm must be visible inside viewport');

      await page.$eval('#ds-confirm', (el) => el.click());
      await sleep(200);

      const afterAdd = await page.evaluate(() => ({
        headerCount: document.getElementById('header-count').textContent.trim(),
        mbCount: document.getElementById('mb-count').textContent.trim(),
        total: document.getElementById('total').textContent.trim(),
        pickedCount: document.querySelectorAll('#picked-list li').length,
      }));
      assert.strictEqual(afterAdd.headerCount, '2');
      assert.strictEqual(afterAdd.mbCount, '2');
      assert.strictEqual(parseVndInt(afterAdd.total), 120000);
      assert.strictEqual(afterAdd.pickedCount, 1);

      await page.$eval('button.item#item-pho-ga[data-id="pho-ga"]', (el) => el.click());
      await sleep(200);
      await page.$eval('#ds-remove', (el) => el.click());
      await sleep(200);

      const afterRemove = await page.evaluate(() => ({
        emptyHidden: document.getElementById('picked-empty').hidden,
        total: document.getElementById('total').textContent.trim(),
      }));
      assert.strictEqual(afterRemove.emptyHidden, false);
      assert.strictEqual(parseVndInt(afterRemove.total), 0);
      monitor.assertClean('dish-sheet flow');
    },
  },
  {
    id: 'T1-F3-03',
    tier: 1,
    feature: 'F3',
    features: ['F3'],
    name: 'Wooden Clock #dial, Time/Guest Steppers, Seating Sync & Occasion Chips',
    readOnly: true,
    async fn(ctx) {
      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/`, { waitUntil: 'networkidle0', timeout: 12000 });

      const state = await page.evaluate(() => {
        document.getElementById('time-plus').click();
        document.getElementById('time-plus').click();
        document.getElementById('guest-plus').click();
        document.getElementById('guest-plus').click();
        document.getElementById('where-indoor').click();
        document.getElementById('occ-birthday').click();
        return {
          timeOut: document.getElementById('time-out').textContent.trim(),
          submitTime: document.getElementById('submit-time').textContent.trim(),
          guestOut: document.getElementById('guest-out').textContent.trim(),
          whereIndoorOn: document.getElementById('where-indoor').classList.contains('on'),
          spaceIndoorChecked: document.getElementById('space-indoor').getAttribute('aria-checked'),
          occBirthdayOn: document.getElementById('occ-birthday').classList.contains('on'),
        };
      });

      assert.strictEqual(state.timeOut, '19:30');
      assert.strictEqual(state.submitTime, '19:30');
      assert.strictEqual(state.guestOut, '4');
      assert.strictEqual(state.whereIndoorOn, true);
      assert.strictEqual(state.spaceIndoorChecked, 'true');
      assert.strictEqual(state.occBirthdayOn, true);
      monitor.assertClean('booking controls');
    },
  },
  {
    id: 'T1-F3-04',
    tier: 1,
    feature: 'F3',
    features: ['F3', 'F2'],
    name: 'POST /api/reservations Contract & WS reservation:created Broadcast',
    async fn(ctx) {
      const boot = assertJsonOk(await ctx.request('GET', '/api/bootstrap'), 200);
      const ws = await ctx.connectWs();
      const mark = ws.mark();

      const createRes = await ctx.request('POST', '/api/reservations', {
        customer_name: 'Nguyễn Thu Hà',
        phone: '0909 123 456',
        guest_count: 4,
        zone: 'Sân vườn',
        seating_key: 'garden',
        booking_date: boot.businessDate,
        booking_time: '19:30',
        occasion: 'Gia đình',
        note: 'Gần gốc đa',
        preordered_items: [{ item_id: 'pho-bo', qty: 2 }],
      });
      const created = assert2xxOk(createRes, 'POST /api/reservations');
      const rsv = created.reservation || created;

      assert.strictEqual(rsv.status, 'confirmed');
      assert.strictEqual(Number(rsv.guest_count), 4);
      assert.ok(String(rsv.reservation_code || rsv.id || '').length > 0);

      const wsEv = await ws.waitForEvent('reservation:created', null, 3000, { since: mark });
      assert.strictEqual(wsEv.type, 'reservation:created');

      const listBody = assertJsonOk(await ctx.request('GET', '/api/reservations'), 200);
      const list = listBody.reservations || listBody.items || [];
      assert.ok(
        list.some((r) => r.id === rsv.id || r.customer_name === 'Nguyễn Thu Hà'),
        'Created reservation must be returned by GET /api/reservations'
      );
    },
  },
  {
    id: 'T1-F3-05',
    tier: 1,
    feature: 'F3',
    features: ['F3'],
    name: 'Browser #booking-form Live End-to-End Submission & <dialog id="confirm"> Persistence',
    async fn(ctx) {
      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/`, { waitUntil: 'networkidle0', timeout: 12000 });

      await page.$eval('button.item#item-pho-bo[data-id="pho-bo"]', (el) => el.click());
      await sleep(200);
      await page.$eval('#ds-confirm', (el) => el.click());
      await sleep(200);

      await page.evaluate(() => {
        const setInput = (id, val) => {
          const el = document.getElementById(id);
          el.value = val;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        setInput('f-name', 'Lê Hoàng Nam');
        setInput('f-phone', '0988 777 666');
      });

      await page.$eval('#submit-book', (el) => el.click());
      await page.waitForFunction(() => document.getElementById('confirm')?.open === true, {
        timeout: 6000,
      });

      const confirmText = await page.$eval(
        '#confirm',
        (d) => `${d.textContent || ''}`
      );
      assert.ok(fold(confirmText).includes('nam'), 'Confirm dialog must greet guest name');
      assert.ok(confirmText.replace(/\s+/g, '').includes('0988777666'));

      const listBody = assertJsonOk(await ctx.request('GET', '/api/reservations'), 200);
      const list = listBody.reservations || [];
      const saved = list.find((r) => fold(r.customer_name).includes('le hoang nam'));
      assert.ok(saved, 'Browser booking-form submission must persist reservation in SQLite');
      monitor.assertClean('browser #booking-form');
    },
  },

  // =========================================================================
  // FEATURE F4 — Customer Live Stock ("Hết món") & Table QR Ordering (6 tests)
  // =========================================================================
  {
    id: 'T1-F4-01',
    tier: 1,
    feature: 'F4',
    features: ['F4'],
    name: 'Hash Route /#goi-mon?ban=5 & Preserved #ov-tables (#table-1..24) / #ov-grid DOM Selectors',
    readOnly: true,
    async fn(ctx) {
      const { page, monitor } = await ctx.newPage({ width: 1280, height: 800 });
      await page.goto(`${ctx.baseUrl}/#goi-mon?ban=5`, { waitUntil: 'networkidle0', timeout: 12000 });

      await page.waitForFunction(
        () =>
          document.getElementById('order-view')?.hidden === false &&
          document.querySelectorAll('#ov-grid article.ov-card[data-id]').length === 34,
        { timeout: 6000 }
      );

      const state = await page.evaluate(() => ({
        ovHidden: document.getElementById('order-view').hidden,
        bodyOvOpen: document.body.classList.contains('ov-open'),
        tableNo: document.getElementById('ov-table-no').textContent.trim(),
        hasTable1To24: Array.from({ length: 24 }, (_, i) =>
          Boolean(document.getElementById(`table-${i + 1}`))
        ).every(Boolean),
        table5Label: document.getElementById('table-5')?.textContent?.trim(),
        cardCount: document.querySelectorAll('#ov-grid article.ov-card[data-id]').length,
        addBtnCount: document.querySelectorAll(
          '#ov-grid article.ov-card[data-id] button.round.sm.add[data-act="+"]'
        ).length,
      }));

      assert.strictEqual(state.ovHidden, false);
      assert.strictEqual(state.bodyOvOpen, true);
      assert.strictEqual(state.tableNo, '05');
      assert.strictEqual(state.hasTable1To24, true, 'Must preserve #table-1..#table-24 unpadded IDs');
      assert.ok(state.table5Label.includes('05'), `Expected #table-5 to display 05, got ${state.table5Label}`);
      assert.strictEqual(state.cardCount, 34);
      assert.strictEqual(state.addBtnCount, 34);
      monitor.assertClean('/#goi-mon?ban=5');
    },
  },
  {
    id: 'T1-F4-02',
    tier: 1,
    feature: 'F4',
    features: ['F4'],
    name: 'Clean QR Route /order?ban=02 Auto-Binding, Accent-Folded Search & Category Filter',
    readOnly: true,
    async fn(ctx) {
      const { page, monitor } = await ctx.newPage({ width: 1280, height: 800 });
      await page.goto(`${ctx.baseUrl}/order?ban=02`, { waitUntil: 'networkidle0', timeout: 12000 });

      await page.waitForFunction(
        () => document.getElementById('ov-table-no')?.textContent?.trim() === '02',
        { timeout: 6000 }
      );

      const pickerHidden = await page.$eval('#ov-picker', (el) => el.hidden);
      assert.strictEqual(pickerHidden, true, '/order?ban=02 must auto-bind table without showing picker');

      // Accent-folded search "ca phe"
      await page.evaluate(() => {
        const inp = document.getElementById('ov-search');
        inp.value = 'ca phe';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await sleep(200);

      const searchIds = await page.$$eval('#ov-grid article.ov-card[data-id]', (els) =>
        els.map((e) => e.getAttribute('data-id')).sort()
      );
      assert.deepStrictEqual(searchIds, ['cf-sua-da', 'cf-trung']);

      // Clear search and select Phở & Bún category (#ov-cat-1)
      await page.evaluate(() => {
        const inp = document.getElementById('ov-search');
        inp.value = '';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('ov-cat-1')?.click();
      });
      await sleep(200);

      const catCount = await page.$$eval('#ov-grid article.ov-card[data-id]', (els) => els.length);
      assert.strictEqual(catCount, 10, 'Phở & Bún category must display 10 dishes');
      monitor.assertClean('/order?ban=02');
    },
  },
  {
    id: 'T1-F4-03',
    tier: 1,
    feature: 'F4',
    features: ['F4', 'F2'],
    name: 'Real Round 1 Browser Submission (Bàn 01) & Removal of Legacy Fake 6s setTimeout Timer',
    timeoutMs: 25000,
    async fn(ctx) {
      const ws = await ctx.connectWs();
      const mark = ws.mark();

      const { page, monitor } = await ctx.newPage({ width: 1280, height: 800 });
      await page.goto(`${ctx.baseUrl}/order?ban=01`, { waitUntil: 'networkidle0', timeout: 12000 });
      await page.waitForSelector('#ov-grid article.ov-card[data-id="bun-cha"] [data-act="+"]');

      await page.evaluate(() => {
        const g = document.getElementById('ov-grid');
        g.querySelector('[data-id="bun-cha"] [data-act="+"]').click();
        g.querySelector('[data-id="bun-cha"] [data-act="+"]').click();
        g.querySelector('[data-id="cf-trung"] [data-act="+"]').click();
        const note = document.getElementById('ov-note');
        note.value = 'Ít bún, không hành';
        note.dispatchEvent(new Event('input', { bubbles: true }));
      });

      const cartTotal = parseVndInt(await page.$eval('#ov-total', (el) => el.textContent));
      assert.strictEqual(cartTotal, 155000);

      await page.$eval('#ov-send', (el) => el.click());

      const createdEv = await ws.waitForEvent('order:created', null, 5000, { since: mark });
      assert.strictEqual(createdEv.type, 'order:created');
      await ws.waitForEvent('tables:updated', null, 5000, { since: mark });

      // Wait 6500ms without Kitchen action to prove legacy simulated setTimeout auto-progress was removed
      await sleep(6500);

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/01/session'), 200);
      assert.strictEqual(sess.table.status, 'occupied');
      assert.strictEqual(Number(sess.order.current_round), 1);
      const totals = extractOrderTotals(sess.order);
      assert.strictEqual(totals.subtotal, 155000);
      const items = extractOrderItems(sess.order);
      assert.strictEqual(items.length, 2);
      for (const it of items) {
        assert.strictEqual(
          it.status,
          'pending',
          `Item ${it.item_id} must stay 'pending' after 6.5s without real Kitchen action, got '${it.status}'`
        );
      }
      monitor.assertClean('/order?ban=01 round 1');
    },
  },
  {
    id: 'T1-F4-04',
    tier: 1,
    feature: 'F4',
    features: ['F4', 'F1'],
    name: 'Multi-Round Shared Session Append (Lượt 1 + Lượt 2) & Normalized Unpadded Session Lookup ("1" vs "01")',
    async fn(ctx) {
      const r1 = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '01',
          items: [
            { item_id: 'bun-cha', qty: 2 },
            { item_id: 'cf-trung', qty: 1 },
          ],
        }),
        'Round 1 order'
      );
      const orderId1 = (r1.order || r1).id;

      const r2 = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '1',
          items: [{ item_id: 'banh-flan', qty: 2 }],
        }),
        'Round 2 order via unpadded code 1'
      );
      const orderId2 = (r2.order || r2).id;
      assert.strictEqual(orderId2, orderId1, 'Round 2 must append to the single open order on Bàn 01');

      const s01 = assertJsonOk(await ctx.request('GET', '/api/tables/01/session'), 200);
      const s1 = assertJsonOk(await ctx.request('GET', '/api/tables/1/session'), 200);

      assert.strictEqual(s01.order.id, s1.order.id);
      assert.strictEqual(Number(s01.order.current_round), 2);
      assert.strictEqual(extractOrderTotals(s01.order).subtotal, 205000);
      assert.strictEqual(extractOrderItems(s01.order).length, 3);
    },
  },
  {
    id: 'T1-F4-05',
    tier: 1,
    feature: 'F4',
    features: ['F4', 'F2', 'F6', 'F7'],
    name: 'Customer Live 4-Stage .rc-steps Real-Time WebSocket Progression Without Reload',
    async fn(ctx) {
      const created = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '01',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        }),
        'create order Bàn 01'
      );
      const itemId = extractOrderItems(created.order || created)[0].id;

      const { page, monitor } = await ctx.newPage({ width: 1280, height: 800 });
      await page.goto(`${ctx.baseUrl}/order?ban=01`, { waitUntil: 'networkidle0', timeout: 12000 });
      await page.waitForSelector('#ov-round-list .round-card', { timeout: 6000 });

      // Stage 1: cooking
      assert2xxOk(await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'cooking' }));
      await waitForText(page, ['Đang chế biến', 'Đang nấu'], {
        selector: '#ov-round-list',
        mode: 'any',
      });

      // Stage 2: ready_for_hall
      assert2xxOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'ready_for_hall' })
      );
      await waitForText(page, ['Chờ mang ra', 'Sẵn sàng'], {
        selector: '#ov-round-list',
        mode: 'any',
      });

      // Stage 3: served
      assert2xxOk(await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'served' }));
      await waitForText(page, ['Đã phục vụ'], { selector: '#ov-round-list' });

      const hasSt3 = await page.evaluate(() => {
        const list = document.getElementById('ov-round-list');
        return Boolean(list.querySelector('.st-3') || list.innerText.includes('Đã phục vụ'));
      });
      assert.strictEqual(hasSt3, true);
      monitor.assertClean('/order?ban=01 live stages');
    },
  },
  {
    id: 'T1-F4-06',
    tier: 1,
    feature: 'F4',
    features: ['F4', 'F2', 'F12'],
    name: 'Customer Live "Hết món" Stock Sync via WebSocket (.sold-out & Omitted .add)',
    async fn(ctx) {
      const { page, monitor } = await ctx.newPage({ width: 1280, height: 800 });
      await page.goto(`${ctx.baseUrl}/order?ban=02`, { waitUntil: 'networkidle0', timeout: 12000 });
      await page.waitForSelector('article.ov-card[data-id="oc-len"]');

      assert2xxOk(await ctx.request('PATCH', '/api/admin/menu/oc-len', { available: 0 }));

      await page.waitForFunction(
        () => {
          const card = document.querySelector('article.ov-card[data-id="oc-len"]');
          return card && card.classList.contains('sold-out');
        },
        { timeout: 5000 }
      );

      const cardInfo = await page.evaluate(() => {
        const card = document.querySelector('article.ov-card[data-id="oc-len"]');
        const plusBtn = card.querySelector('[data-act="+"]');
        return {
          text: card.innerText || card.textContent || '',
          hasAddClass: card.querySelector('.round.add') !== null,
          plusDisabled: plusBtn ? plusBtn.disabled : true,
        };
      });

      assert.ok(fold(cardInfo.text).includes('het mon'), 'Sold-out card must display Hết món badge');
      assert.strictEqual(
        cardInfo.hasAddClass,
        false,
        '.sold-out card must omit .add class per PROJECT.md Interface Contracts #2'
      );
      monitor.assertClean('/order?ban=02 live sold-out');
    },
  },

  // =========================================================================
  // FEATURE F5 — Customer Real-Time Waiter Call & Bill Request Alerts (5 tests)
  // =========================================================================
  {
    id: 'T1-F5-01',
    tier: 1,
    feature: 'F5',
    features: ['F5', 'F2'],
    name: 'POST /api/alerts (call_waiter) Creation & WS alert:created Broadcast',
    async fn(ctx) {
      const ws = await ctx.connectWs();
      const mark = ws.mark();

      const res = await ctx.request('POST', '/api/alerts', {
        table_code: '02',
        type: 'call_waiter',
        message: 'Cho thêm khăn giấy',
      });
      const body = assert2xxOk(res, 'POST /api/alerts call_waiter');
      const alert = body.alert || body;

      assert.strictEqual(alert.type, 'call_waiter');
      assert.strictEqual(alert.status, 'pending');
      assert.strictEqual(String(alert.table_code), '02');

      const ev = await ws.waitForEvent('alert:created', null, 3000, { since: mark });
      assert.strictEqual(ev.type, 'alert:created');

      const pendingBody = assertJsonOk(await ctx.request('GET', '/api/alerts?status=pending'), 200);
      const alerts = pendingBody.alerts || [];
      assert.ok(alerts.some((a) => a.id === alert.id));
    },
  },
  {
    id: 'T1-F5-02',
    tier: 1,
    feature: 'F5',
    features: ['F5', 'F2'],
    name: 'POST /api/alerts (request_bill) Transitions Occupied Table to payment_requested',
    async fn(ctx) {
      assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '01',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        })
      );

      const ws = await ctx.connectWs();
      const mark = ws.mark();

      const res = await ctx.request('POST', '/api/alerts', {
        table_code: '01',
        type: 'request_bill',
      });
      assert2xxOk(res, 'POST /api/alerts request_bill');

      await ws.waitForEvent('alert:created', null, 3000, { since: mark });
      await ws.waitForEvent('tables:updated', null, 3000, { since: mark });

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/01/session'), 200);
      assert.strictEqual(sess.table.status, 'payment_requested');
    },
  },
  {
    id: 'T1-F5-03',
    tier: 1,
    feature: 'F5',
    features: ['F5', 'F4'],
    name: 'Customer Browser #ov-call & #ov-pay Real Backend Alert Wiring',
    async fn(ctx) {
      assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '03',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        })
      );

      const { page, monitor } = await ctx.newPage({ width: 1280, height: 800 });
      await page.goto(`${ctx.baseUrl}/order?ban=03`, { waitUntil: 'networkidle0', timeout: 12000 });
      await page.waitForSelector('#ov-call');

      await page.$eval('#ov-call', (el) => el.click());
      await sleep(300);
      await page.$eval('#ov-pay', (el) => el.click());
      await sleep(300);

      const pendingBody = assertJsonOk(await ctx.request('GET', '/api/alerts?status=pending'), 200);
      const b3Alerts = (pendingBody.alerts || []).filter((a) => String(a.table_code) === '03');
      const types = new Set(b3Alerts.map((a) => a.type));
      assert.ok(types.has('call_waiter'), 'Expected pending call_waiter alert from #ov-call');
      assert.ok(types.has('request_bill'), 'Expected pending request_bill alert from #ov-pay');

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/03/session'), 200);
      assert.strictEqual(sess.table.status, 'payment_requested');
      monitor.assertClean('#ov-call & #ov-pay');
    },
  },
  {
    id: 'T1-F5-04',
    tier: 1,
    feature: 'F5',
    features: ['F5', 'F2'],
    name: 'PATCH /api/alerts/:id/resolve Lifecycle & WS alert:resolved Broadcast',
    async fn(ctx) {
      const created = assert2xxOk(
        await ctx.request('POST', '/api/alerts', {
          table_code: '02',
          type: 'call_waiter',
          message: 'Cần thêm đũa',
        })
      );
      const alertId = (created.alert || created).id;

      const ws = await ctx.connectWs();
      const mark = ws.mark();

      const resolved = assertJsonOk(
        await ctx.request('PATCH', `/api/alerts/${alertId}/resolve`),
        200
      );
      const alertObj = resolved.alert || resolved;
      assert.strictEqual(alertObj.status, 'resolved');
      assert.ok(alertObj.resolved_at, 'Expected non-null resolved_at timestamp');

      await ws.waitForEvent('alert:resolved', null, 3000, { since: mark });

      const pendingBody = assertJsonOk(await ctx.request('GET', '/api/alerts?status=pending'), 200);
      assert.ok(!(pendingBody.alerts || []).some((a) => a.id === alertId));
    },
  },
  {
    id: 'T1-F5-05',
    tier: 1,
    feature: 'F5',
    features: ['F5', 'F1'],
    name: 'Pending Alerts Surfaced & Cleared in GET /api/tables Floor Summary',
    async fn(ctx) {
      const created = assert2xxOk(
        await ctx.request('POST', '/api/alerts', {
          table_code: '03',
          type: 'call_waiter',
          message: 'Xin menu tráng miệng',
        })
      );
      const alertId = (created.alert || created).id;

      const beforeTables = assertJsonOk(await ctx.request('GET', '/api/tables'), 200).tables;
      const t3Before = beforeTables.find((t) => String(t.code) === '03');
      const hasPendingBefore =
        (Array.isArray(t3Before.pending_alerts) && t3Before.pending_alerts.length > 0) ||
        (Array.isArray(t3Before.pendingAlerts) && t3Before.pendingAlerts.length > 0) ||
        Number(t3Before.pending_alert_count || t3Before.alert_count || 0) > 0;
      assert.strictEqual(hasPendingBefore, true, 'GET /api/tables must surface pending alerts on Bàn 03');

      assertJsonOk(await ctx.request('PATCH', `/api/alerts/${alertId}/resolve`), 200);

      const afterTables = assertJsonOk(await ctx.request('GET', '/api/tables'), 200).tables;
      const t3After = afterTables.find((t) => String(t.code) === '03');
      const pendingCountAfter =
        (t3After.pending_alerts || t3After.pendingAlerts || []).length +
        Number(t3After.pending_alert_count || t3After.alert_count || 0);
      assert.strictEqual(pendingCountAfter, 0, 'Resolved alert must clear from GET /api/tables');
    },
  },

  // =========================================================================
  // FEATURE F6 — Kitchen KDS Screen (/kitchen, /bep) (5 tests)
  // =========================================================================
  {
    id: 'T1-F6-01',
    tier: 1,
    feature: 'F6',
    features: ['F6', 'F2'],
    name: 'Single-Item pending -> cooking -> ready_for_hall Transitions, Timestamps & WS Events',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '04',
          items: [
            { item_id: 'pho-xao', qty: 1 },
            { item_id: 'nem-lui', qty: 1 },
          ],
        })
      );
      const item1Id = extractOrderItems(ord.order || ord)[0].id;
      const ws = await ctx.connectWs();

      const m1 = ws.mark();
      const cookRes = assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${item1Id}`, { status: 'cooking' }),
        200
      );
      const itCook = cookRes.item || cookRes.orderItem || extractOrderItems(cookRes.order).find((i) => i.id === item1Id);
      assert.strictEqual(itCook.status, 'cooking');
      assert.ok(itCook.cooking_at, 'Expected cooking_at timestamp');
      assert.ok(!itCook.ready_at, 'ready_at must remain null while cooking');
      await ws.waitForEvent('order:item_status', null, 3000, { since: m1 });

      const m2 = ws.mark();
      const readyRes = assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${item1Id}`, { status: 'ready_for_hall' }),
        200
      );
      const itReady = readyRes.item || readyRes.orderItem || extractOrderItems(readyRes.order).find((i) => i.id === item1Id);
      assert.strictEqual(itReady.status, 'ready_for_hall');
      assert.ok(itReady.ready_at, 'Expected ready_at timestamp');
      await ws.waitForEvent('order:item_status', null, 3000, { since: m2 });
    },
  },
  {
    id: 'T1-F6-02',
    tier: 1,
    feature: 'F6',
    features: ['F6'],
    name: 'Direct 1-Tap Fast Transfer pending -> ready_for_hall Populates Both cooking_at & ready_at',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '04',
          items: [{ item_id: 'nem-lui', qty: 1 }],
        })
      );
      const itemId = extractOrderItems(ord.order || ord)[0].id;

      const res = assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'ready_for_hall' }),
        200
      );
      const item = res.item || res.orderItem || extractOrderItems(res.order)[0];
      assert.strictEqual(item.status, 'ready_for_hall');
      assert.ok(item.cooking_at, 'Direct pending->ready_for_hall must populate cooking_at');
      assert.ok(item.ready_at, 'Direct pending->ready_for_hall must populate ready_at');
    },
  },
  {
    id: 'T1-F6-03',
    tier: 1,
    feature: 'F6',
    features: ['F6', 'F2'],
    name: 'Whole-Ticket Batch Operations (POST /api/kitchen/batch start_cooking & transfer_to_hall)',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '05',
          items: [
            { item_id: 'com-ga', qty: 1 },
            { item_id: 'cha-gio', qty: 2 },
            { item_id: 'cf-sua-da', qty: 1 },
          ],
        })
      );
      const orderId = (ord.order || ord).id;
      const ws = await ctx.connectWs();

      assert2xxOk(
        await ctx.request('POST', '/api/kitchen/batch', {
          action: 'start_cooking',
          order_id: orderId,
        })
      );
      const afterCook = assertJsonOk(await ctx.request('GET', `/api/orders/${orderId}`), 200);
      for (const it of extractOrderItems(afterCook)) {
        assert.strictEqual(it.status, 'cooking');
      }

      const mark = ws.mark();
      assert2xxOk(
        await ctx.request('POST', '/api/kitchen/batch', {
          action: 'transfer_to_hall',
          order_id: orderId,
        })
      );
      await ws.waitForEvent('order:item_status', null, 3000, { since: mark });

      const afterTransfer = assertJsonOk(await ctx.request('GET', `/api/orders/${orderId}`), 200);
      for (const it of extractOrderItems(afterTransfer)) {
        assert.strictEqual(it.status, 'ready_for_hall');
      }
    },
  },
  {
    id: 'T1-F6-04',
    tier: 1,
    feature: 'F6',
    features: ['F6', 'F2'],
    name: 'Kitchen Hoàn tác (undo: true Before Served) Reverts Item to cooking & Clears ready_at',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '05',
          items: [{ item_id: 'com-ga', qty: 1 }],
        })
      );
      const itemId = extractOrderItems(ord.order || ord)[0].id;
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'ready_for_hall' }),
        200
      );

      const ws = await ctx.connectWs();
      const mark = ws.mark();

      const undoRes = assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { undo: true }),
        200
      );
      const item = undoRes.item || undoRes.orderItem || extractOrderItems(undoRes.order)[0];
      assert.strictEqual(item.status, 'cooking');
      assert.ok(!item.ready_at, 'undo: true must reset ready_at to null');
      await ws.waitForEvent('order:item_status', null, 3000, { since: mark });
    },
  },
  {
    id: 'T1-F6-05',
    tier: 1,
    feature: 'F6',
    features: ['F6'],
    name: 'Kitchen /kitchen Browser UI Live Queue, Aggregated Dish View Toggle & 1-Tap Transfer to Hall',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '06',
          items: [{ item_id: 'bun-bo-hue', qty: 2, note: 'Thêm ớt sa tế' }],
          round_note: 'Thêm ớt sa tế',
        })
      );
      const orderId = (ord.order || ord).id;

      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/kitchen`, { waitUntil: 'networkidle0', timeout: 12000 });

      await waitForText(page, ['06', 'Bún bò Huế', '2', 'Thêm ớt sa tế']);

      // Toggle aggregated dish batch view and back to ticket view
      await clickByText(page, ['Gộp theo món', 'Theo món', 'Gộp món']);
      await waitForText(page, ['Bún bò Huế', '2']);
      await clickByText(page, [
        'Theo phiếu',
        'Theo bàn',
        'Phiếu bếp',
        'Danh sách phiếu',
        'Đơn bếp',
        'Phiếu',
      ]);
      await waitForText(page, ['06', 'Bún bò Huế']);

      // Click 1-tap transfer to Hall
      await clickByText(
        page,
        ['Chuyển qua Hall', 'Chuyển Hall', 'Ra hết phiếu', 'Ra hết', 'Ra món'],
        { containerAnchors: ['06'] }
      );

      await sleep(400);
      const updated = assertJsonOk(await ctx.request('GET', `/api/orders/${orderId}`), 200);
      const item = extractOrderItems(updated)[0];
      assert.strictEqual(
        item.status,
        'ready_for_hall',
        `Expected /kitchen transfer button to set ready_for_hall, got ${item.status}`
      );
      monitor.assertClean('/kitchen UI');
    },
  },

  // =========================================================================
  // FEATURE F7 — Hall / Runner Screen (/hall) (5 tests)
  // =========================================================================
  {
    id: 'T1-F7-01',
    tier: 1,
    feature: 'F7',
    features: ['F7', 'F2'],
    name: 'Single-Item ready_for_hall -> served Confirmation, served_at Timestamp & WS Event',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '04',
          items: [{ item_id: 'pho-xao', qty: 1 }],
        })
      );
      const itemId = extractOrderItems(ord.order || ord)[0].id;
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'ready_for_hall' }),
        200
      );

      const ws = await ctx.connectWs();
      const mark = ws.mark();

      const res = assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'served' }),
        200
      );
      const item = res.item || res.orderItem || extractOrderItems(res.order)[0];
      assert.strictEqual(item.status, 'served');
      assert.ok(item.served_at, 'Expected non-null served_at timestamp');
      await ws.waitForEvent('order:item_status', null, 3000, { since: mark });
    },
  },
  {
    id: 'T1-F7-02',
    tier: 1,
    feature: 'F7',
    features: ['F7'],
    name: 'Table Tray Batch Serve (POST /api/hall/serve-batch { table_code })',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '05',
          items: [
            { item_id: 'com-ga', qty: 1 },
            { item_id: 'cha-gio', qty: 2 },
            { item_id: 'cf-sua-da', qty: 1 },
          ],
        })
      );
      const orderId = (ord.order || ord).id;
      assert2xxOk(
        await ctx.request('POST', '/api/kitchen/batch', {
          action: 'transfer_to_hall',
          order_id: orderId,
        })
      );

      assert2xxOk(await ctx.request('POST', '/api/hall/serve-batch', { table_code: '05' }));

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/05/session'), 200);
      const items = extractOrderItems(sess.order);
      assert.strictEqual(items.length, 3);
      for (const it of items) {
        assert.strictEqual(it.status, 'served');
        assert.ok(it.served_at);
      }
    },
  },
  {
    id: 'T1-F7-03',
    tier: 1,
    feature: 'F7',
    features: ['F7'],
    name: 'Hall /hall Browser UI Full Runner Context Display (Table, Zone, Dish Photo, Qty, Note)',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '06',
          items: [{ item_id: 'bun-bo-hue', qty: 2, note: 'Thêm ớt sa tế' }],
          round_note: 'Thêm ớt sa tế',
        })
      );
      const itemId = extractOrderItems(ord.order || ord)[0].id;
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'ready_for_hall' }),
        200
      );

      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/hall`, { waitUntil: 'networkidle0', timeout: 12000 });

      await waitForText(page, ['06', 'Sân vườn', 'Bún bò Huế', '2', 'Thêm ớt sa tế']);

      const hasLoadedDishImg = await page.evaluate(() =>
        [...document.images].some((img) => img.complete && img.naturalWidth > 0)
      );
      assert.strictEqual(hasLoadedDishImg, true, 'Expected loaded dish photo on /hall');
      monitor.assertClean('/hall context display');
    },
  },
  {
    id: 'T1-F7-04',
    tier: 1,
    feature: 'F7',
    features: ['F7'],
    name: 'Hall /hall Browser 1-Tap "Xác nhận đã đáp món" Action Removes Item & Marks served',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '06',
          items: [{ item_id: 'bun-bo-hue', qty: 1 }],
        })
      );
      const itemId = extractOrderItems(ord.order || ord)[0].id;
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'ready_for_hall' }),
        200
      );

      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/hall`, { waitUntil: 'networkidle0', timeout: 12000 });
      await waitForText(page, ['06', 'Bún bò Huế']);

      await clickByText(
        page,
        ['Xác nhận đã đáp món', 'Đáp tất cả', 'Đã đáp món', 'Đáp món', 'Đã phục vụ'],
        { containerAnchors: ['06'] }
      );

      await sleep(400);
      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/06/session'), 200);
      assert.strictEqual(extractOrderItems(sess.order)[0].status, 'served');
      monitor.assertClean('/hall 1-tap serve');
    },
  },
  {
    id: 'T1-F7-05',
    tier: 1,
    feature: 'F7',
    features: ['F7', 'F5', 'F2'],
    name: 'Hall /hall Live Customer Service Alert Banner Push & 1-Tap Resolution',
    async fn(ctx) {
      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/hall`, { waitUntil: 'networkidle0', timeout: 12000 });

      assert2xxOk(
        await ctx.request('POST', '/api/alerts', {
          table_code: '06',
          type: 'call_waiter',
          message: 'Xin thêm chanh tươi',
        })
      );

      await waitForText(page, ['06', 'Xin thêm chanh tươi']);

      await clickByText(
        page,
        ['Đã hỗ trợ', 'Xong', 'Đã xử lý', 'Giải quyết', 'Hoàn tất'],
        { containerAnchors: ['06'] }
      );

      await sleep(350);
      const pending = assertJsonOk(await ctx.request('GET', '/api/alerts?status=pending'), 200);
      assert.ok(
        !(pending.alerts || []).some((a) => String(a.table_code) === '06'),
        'Hall resolve button must clear pending alert on Bàn 06'
      );
      monitor.assertClean('/hall alert resolve');
    },
  },

  // =========================================================================
  // FEATURE F8 — Cashier POS Floor Plan, Check-In & Walk-In Bills (5 tests)
  // =========================================================================
  {
    id: 'T1-F8-01',
    tier: 1,
    feature: 'F8',
    features: ['F8'],
    name: 'POS /pos Browser Live Floor Plan, Zone Filters & Occupied Running Totals',
    async fn(ctx) {
      assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '05',
          items: [{ item_id: 'pho-bo', qty: 2 }],
        })
      );

      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/pos`, { waitUntil: 'networkidle0', timeout: 12000 });

      await waitForText(page, ['01', '05', '130']);

      // Desktop POS floor plan paginates cleanly — navigate forward until Bàn 24 is visible
      const pagerVisible = await page.$eval('#pos-floor-pager', (el) => !el.hidden);
      assert.strictEqual(pagerVisible, true, 'POS desktop pager #pos-floor-pager should be visible');
      for (let i = 0; i < 4; i++) {
        const has24 = await page.$eval('#pos-floor-grid', (el) => (el.innerText || '').includes('24'));
        if (has24) break;
        const canNext = await page.$eval('#pos-floor-next', (el) => !el.disabled);
        if (!canNext) break;
        await page.click('#pos-floor-next');
        await sleep(150);
      }
      await waitForText(page, ['24'], { selector: '#pos-floor-grid' });

      await clickByText(page, ['Phòng riêng']);
      await sleep(200);
      await waitForText(page, ['21', '22', '23', '24']);

      await clickByText(page, ['Tất cả']);
      await sleep(200);
      await waitForText(page, ['01', '05']);
      monitor.assertClean('/pos floor grid');
    },
  },
  {
    id: 'T1-F8-02',
    tier: 1,
    feature: 'F8',
    features: ['F8', 'F3', 'F2'],
    name: 'Assigning Reservation to Table (PATCH /api/reservations/:id) Marks Table reserved',
    async fn(ctx) {
      const boot = assertJsonOk(await ctx.request('GET', '/api/bootstrap'), 200);
      const created = assert2xxOk(
        await ctx.request('POST', '/api/reservations', {
          customer_name: 'Phạm Quốc Bảo',
          phone: '0911 222 333',
          guest_count: 8,
          zone: 'Phòng riêng',
          booking_date: boot.businessDate,
          booking_time: '20:00',
        })
      );
      const resId = (created.reservation || created).id;

      const ws = await ctx.connectWs();
      const mark = ws.mark();

      assertJsonOk(
        await ctx.request('PATCH', `/api/reservations/${resId}`, { table_code: '21' }),
        200
      );

      await ws.waitForEvent('reservation:updated', null, 3000, { since: mark });
      await ws.waitForEvent('tables:updated', null, 3000, { since: mark });

      const tables = assertJsonOk(await ctx.request('GET', '/api/tables'), 200).tables;
      const t21 = tables.find((t) => String(t.code) === '21');
      assert.strictEqual(t21.status, 'reserved');
    },
  },
  {
    id: 'T1-F8-03',
    tier: 1,
    feature: 'F8',
    features: ['F8', 'F3'],
    name: 'POS Reservation Check-In (POST /api/reservations/:id/check-in) With Pre-Ordered Items',
    async fn(ctx) {
      const boot = assertJsonOk(await ctx.request('GET', '/api/bootstrap'), 200);
      const created = assert2xxOk(
        await ctx.request('POST', '/api/reservations', {
          customer_name: 'Vũ Minh Châu',
          phone: '0933 444 555',
          guest_count: 4,
          zone: 'Phòng riêng',
          booking_date: boot.businessDate,
          booking_time: '18:30',
          preordered_items: [{ item_id: 'com-nieu', qty: 1 }],
        })
      );
      const resId = (created.reservation || created).id;

      const checkInBody = assert2xxOk(
        await ctx.request('POST', `/api/reservations/${resId}/check-in`, {
          table_code: '22',
          send_preordered: true,
        }),
        'check-in reservation'
      );

      const rsv = checkInBody.reservation || {};
      if (rsv.status) assert.strictEqual(rsv.status, 'checked_in');

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/22/session'), 200);
      assert.strictEqual(sess.table.status, 'occupied');
      assert.ok(sess.order, 'Expected open order on Bàn 22 after check-in');
      const items = extractOrderItems(sess.order);
      assert.ok(items.some((i) => i.item_id === 'com-nieu' && Number(i.qty) === 1));
      assert.strictEqual(extractOrderTotals(sess.order).subtotal, 120000);
    },
  },
  {
    id: 'T1-F8-04',
    tier: 1,
    feature: 'F8',
    features: ['F8'],
    name: 'Walk-In / Takeaway Bill Creation (order_type: takeaway) Leaves All 24 Tables Empty',
    async fn(ctx) {
      const created = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          order_type: 'takeaway',
          source: 'pos',
          items: [
            { item_id: 'banh-mi', qty: 3 },
            { item_id: 'cf-sua-da', qty: 2 },
          ],
        })
      );
      const order = created.order || created;
      assert.strictEqual(order.order_type, 'takeaway');
      assert.ok(!order.table_id, 'Takeaway order must have null table_id');
      assert.strictEqual(extractOrderTotals(order).subtotal, 150000);

      const tables = assertJsonOk(await ctx.request('GET', '/api/tables'), 200).tables;
      assert.ok(
        tables.every((t) => t.status === 'empty'),
        'Takeaway bill must not occupy any physical table'
      );
    },
  },
  {
    id: 'T1-F8-05',
    tier: 1,
    feature: 'F8',
    features: ['F8', 'F2'],
    name: 'Cancelling an Open Order (POST /api/orders/:id/cancel) Frees Table & Broadcasts WS',
    async fn(ctx) {
      const created = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '07',
          items: [{ item_id: 'tra-chanh', qty: 1 }],
        })
      );
      const orderId = (created.order || created).id;

      const ws = await ctx.connectWs();
      const mark = ws.mark();

      const cancelled = assertJsonOk(
        await ctx.request('POST', `/api/orders/${orderId}/cancel`, {
          reason: 'Khách có việc gấp',
        }),
        200
      );
      assert.strictEqual((cancelled.order || cancelled).status, 'cancelled');

      await ws.waitForEvent('order:updated', null, 3000, { since: mark });
      await ws.waitForEvent('tables:updated', null, 3000, { since: mark });

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/07/session'), 200);
      assert.strictEqual(sess.table.status, 'empty');
      assert.strictEqual(sess.order, null);
    },
  },

  // =========================================================================
  // FEATURE F9 — POS Bill Editing, Move/Merge, Split Bill & Pricing (6 tests)
  // =========================================================================
  {
    id: 'T1-F9-01',
    tier: 1,
    feature: 'F9',
    features: ['F9'],
    name: 'POS Add Items (POST /api/orders/:id/items) Including instant_serve: true',
    async fn(ctx) {
      const created = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '11',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        })
      );
      const orderId = (created.order || created).id;

      const added = assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/items`, {
          items: [
            { item_id: 'tra-chanh', qty: 2, instant_serve: true },
            { item_id: 'cha-gio', qty: 1, instant_serve: false },
          ],
        })
      );

      const ord = added.order || assertJsonOk(await ctx.request('GET', `/api/orders/${orderId}`), 200).order;
      assert.strictEqual(extractOrderTotals(ord).subtotal, 155000);

      const items = extractOrderItems(ord);
      const traChanh = items.find((i) => i.item_id === 'tra-chanh');
      const chaGio = items.find((i) => i.item_id === 'cha-gio');
      assert.strictEqual(traChanh.status, 'served', 'instant_serve: true must mark item served immediately');
      assert.strictEqual(chaGio.status, 'pending');
    },
  },
  {
    id: 'T1-F9-02',
    tier: 1,
    feature: 'F9',
    features: ['F9'],
    name: 'POS Quantity +/- Adjustment, Item Note Edit & Item Void With cancel_reason',
    async fn(ctx) {
      const created = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '11',
          items: [
            { item_id: 'pho-bo', qty: 1 },
            { item_id: 'tra-chanh', qty: 2 },
            { item_id: 'cha-gio', qty: 1 },
          ],
        })
      );
      const orderId = (created.order || created).id;
      const items = extractOrderItems(created.order || created);
      const phoLine = items.find((i) => i.item_id === 'pho-bo');
      const chaGioLine = items.find((i) => i.item_id === 'cha-gio');

      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${phoLine.id}`, {
          qty: 2,
          note: 'Thêm hành trần',
        }),
        200
      );
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${chaGioLine.id}`, {
          status: 'cancelled',
          cancel_reason: 'Khách huỷ món khai vị',
        }),
        200
      );

      const updated = assertJsonOk(await ctx.request('GET', `/api/orders/${orderId}`), 200);
      const uItems = extractOrderItems(updated);
      const uPho = uItems.find((i) => i.id === phoLine.id);
      const uChaGio = uItems.find((i) => i.id === chaGioLine.id);

      assert.strictEqual(Number(uPho.qty), 2);
      assert.strictEqual(uPho.note, 'Thêm hành trần');
      assert.strictEqual(uChaGio.status, 'cancelled');
      assert.strictEqual(uChaGio.cancel_reason, 'Khách huỷ món khai vị');
      assert.strictEqual(extractOrderTotals(updated).subtotal, 170000);
    },
  },
  {
    id: 'T1-F9-03',
    tier: 1,
    feature: 'F9',
    features: ['F9'],
    name: 'POS Move Table (POST /api/orders/:id/move-table) From Occupied Bàn 11 to Empty Bàn 12',
    async fn(ctx) {
      const created = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '11',
          items: [{ item_id: 'pho-bo', qty: 2 }],
        })
      );
      const orderId = (created.order || created).id;

      assertJsonOk(
        await ctx.request('POST', `/api/orders/${orderId}/move-table`, {
          target_table_code: '12',
        }),
        200
      );

      const s11 = assertJsonOk(await ctx.request('GET', '/api/tables/11/session'), 200);
      const s12 = assertJsonOk(await ctx.request('GET', '/api/tables/12/session'), 200);
      assert.strictEqual(s11.table.status, 'empty');
      assert.strictEqual(s11.order, null);
      assert.strictEqual(s12.table.status, 'occupied');
      assert.strictEqual(s12.order.id, orderId);
      assert.strictEqual(String(s12.order.table_code), '12');
    },
  },
  {
    id: 'T1-F9-04',
    tier: 1,
    feature: 'F9',
    features: ['F9'],
    name: 'POS Merge Tables (POST /api/orders/:id/merge-table) Combines Items & Frees Source Table',
    async fn(ctx) {
      assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '12',
          items: [
            { item_id: 'pho-bo', qty: 2 },
            { item_id: 'tra-chanh', qty: 2 },
          ],
        })
      );
      const ord13 = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '13',
          items: [{ item_id: 'goi-cuon', qty: 2 }],
        })
      );
      const ban13OrderId = (ord13.order || ord13).id;

      assertJsonOk(
        await ctx.request('POST', `/api/orders/${ban13OrderId}/merge-table`, {
          target_table_code: '12',
        }),
        200
      );

      const s13 = assertJsonOk(await ctx.request('GET', '/api/tables/13/session'), 200);
      const s12 = assertJsonOk(await ctx.request('GET', '/api/tables/12/session'), 200);

      assert.strictEqual(s13.table.status, 'empty');
      assert.strictEqual(s13.order, null);
      assert.strictEqual(s12.table.status, 'occupied');
      assert.strictEqual(extractOrderTotals(s12.order).subtotal, 260000);
    },
  },
  {
    id: 'T1-F9-05',
    tier: 1,
    feature: 'F9',
    features: ['F9', 'F10'],
    name: 'POS Split Bill Partial Checkout (POST /api/orders/:id/split-checkout) Creates Split Invoice & Keeps Remainder Open',
    async fn(ctx) {
      const created = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '12',
          items: [
            { item_id: 'pho-bo', qty: 2 },
            { item_id: 'tra-chanh', qty: 2 },
            { item_id: 'goi-cuon', qty: 2 },
          ],
        })
      );
      const orderId = (created.order || created).id;
      assert2xxOk(
        await ctx.request('POST', '/api/kitchen/batch', {
          action: 'transfer_to_hall',
          order_id: orderId,
        })
      );
      assert2xxOk(await ctx.request('POST', '/api/hall/serve-batch', { table_code: '12' }));

      const beforeOrd = assertJsonOk(await ctx.request('GET', `/api/orders/${orderId}`), 200);
      const goiCuonLine = extractOrderItems(beforeOrd).find((i) => i.item_id === 'goi-cuon');

      const splitRes = assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/split-checkout`, {
          items: [{ order_item_id: goiCuonLine.id, qty: 1 }],
          vat_rate: 0,
          service_rate: 0,
          payment_method: 'card',
        })
      );

      assert.strictEqual(Number(splitRes.invoice.grand_total), 45000);
      assert.strictEqual(asBool(splitRes.invoice.is_split), true);

      const s12 = assertJsonOk(await ctx.request('GET', '/api/tables/12/session'), 200);
      assert.strictEqual(s12.table.status, 'occupied');
      assert.strictEqual(extractOrderTotals(s12.order).subtotal, 215000);
    },
  },
  {
    id: 'T1-F9-06',
    tier: 1,
    feature: 'F9',
    features: ['F9'],
    name: 'POS Percentage & Fixed-VND Discount + VAT + Service Charge Integer Arithmetic (calcOrderTotals)',
    async fn(ctx) {
      const created = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '14',
          items: [
            { item_id: 'pho-bo', qty: 2 },
            { item_id: 'bun-cha', qty: 1 },
            { item_id: 'nuoc-mia', qty: 1 },
          ],
        })
      );
      const orderId = (created.order || created).id;

      const p1 = assertJsonOk(
        await ctx.request('PATCH', `/api/orders/${orderId}/pricing`, {
          discount_type: 'percent',
          discount_value: 10,
          service_rate: 5,
          vat_rate: 8,
        }),
        200
      );
      const t1 = extractOrderTotals(p1.order || p1);
      assert.strictEqual(t1.subtotal, 210000);
      assert.strictEqual(t1.discount_amount, 21000);
      assert.strictEqual(t1.service_amount, 9450);
      assert.strictEqual(t1.vat_amount, 15876);
      assert.strictEqual(t1.grand_total, 214326);

      const p2 = assertJsonOk(
        await ctx.request('PATCH', `/api/orders/${orderId}/pricing`, {
          discount_type: 'amount',
          discount_value: 30000,
          service_rate: 0,
          vat_rate: 10,
        }),
        200
      );
      const t2 = extractOrderTotals(p2.order || p2);
      assert.strictEqual(t2.subtotal, 210000);
      assert.strictEqual(t2.discount_amount, 30000);
      assert.strictEqual(t2.service_amount, 0);
      assert.strictEqual(t2.vat_amount, 18000);
      assert.strictEqual(t2.grand_total, 198000);
    },
  },

  // =========================================================================
  // FEATURE F10 — POS Multi-Method Checkout & Printable Invoice (5 tests)
  // =========================================================================
  {
    id: 'T1-F10-01',
    tier: 1,
    feature: 'F10',
    features: ['F10', 'F2'],
    name: 'Cash Checkout (payment_method: cash), Exact Change Calculation, Table Reset & WS invoice:paid',
    async fn(ctx) {
      const created = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '14',
          items: [
            { item_id: 'pho-bo', qty: 2 },
            { item_id: 'bun-cha', qty: 1 },
            { item_id: 'nuoc-mia', qty: 1 },
          ],
        })
      );
      const orderId = (created.order || created).id;
      assert2xxOk(
        await ctx.request('POST', '/api/kitchen/batch', {
          action: 'transfer_to_hall',
          order_id: orderId,
        })
      );
      assert2xxOk(await ctx.request('POST', '/api/hall/serve-batch', { table_code: '14' }));

      const ws = await ctx.connectWs();
      const mark = ws.mark();

      const out = assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
          payment_method: 'cash',
          cash_tendered: 250000,
          cashier_name: 'Thu ngân Mai',
          discount_type: 'amount',
          discount_value: 30000,
          service_rate: 0,
          vat_rate: 10,
        })
      );
      const inv = out.invoice || out;
      assert.strictEqual(Number(inv.grand_total), 198000);
      assert.strictEqual(Number(inv.cash_tendered), 250000);
      assert.strictEqual(Number(inv.change_due), 52000);
      assert.strictEqual(inv.payment_method, 'cash');
      assert.ok(String(inv.invoice_code || '').length > 0);

      await ws.waitForEvent('invoice:paid', null, 3000, { since: mark });
      await ws.waitForEvent('tables:updated', null, 3000, { since: mark });

      const s14 = assertJsonOk(await ctx.request('GET', '/api/tables/14/session'), 200);
      assert.strictEqual(s14.table.status, 'empty');
      assert.strictEqual(s14.order, null);
    },
  },
  {
    id: 'T1-F10-02',
    tier: 1,
    feature: 'F10',
    features: ['F10'],
    name: 'Bank Transfer (transfer) & Card (card) Checkout Methods Free Tables With change_due = 0',
    async fn(ctx) {
      for (const [code, method] of [
        ['05', 'transfer'],
        ['06', 'card'],
      ]) {
        const ord = assert2xxOk(
          await ctx.request('POST', '/api/orders', {
            table_code: code,
            items: [{ item_id: 'pho-bo', qty: 1 }],
          })
        );
        const orderId = (ord.order || ord).id;
        assert2xxOk(
          await ctx.request('POST', '/api/kitchen/batch', {
            action: 'transfer_to_hall',
            order_id: orderId,
          })
        );
        assert2xxOk(await ctx.request('POST', '/api/hall/serve-batch', { table_code: code }));

        const out = assert2xxOk(
          await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
            payment_method: method,
            vat_rate: 8,
            service_rate: 0,
          })
        );
        const inv = out.invoice || out;
        assert.strictEqual(inv.payment_method, method);
        assert.strictEqual(Number(inv.change_due || 0), 0);
        assert.strictEqual(Number(inv.grand_total), 70200);

        const sess = assertJsonOk(await ctx.request('GET', `/api/tables/${code}/session`), 200);
        assert.strictEqual(sess.table.status, 'empty');
      }
    },
  },
  {
    id: 'T1-F10-03',
    tier: 1,
    feature: 'F10',
    features: ['F10'],
    name: 'Checkout With unserved_action: serve_all Marks Items Served, Finalizes Invoice & Frees Table',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '15',
          items: [{ item_id: 'com-tam', qty: 2 }],
        })
      );
      const orderId = (ord.order || ord).id;

      const out = assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
          payment_method: 'transfer',
          vat_rate: 0,
          service_rate: 0,
          unserved_action: 'serve_all',
        })
      );
      const inv = out.invoice || out;
      assert.strictEqual(Number(inv.grand_total), 120000);

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/15/session'), 200);
      assert.strictEqual(sess.table.status, 'empty');
      const openOrders = assertJsonOk(await ctx.request('GET', '/api/orders?status=open'), 200).orders || [];
      assert.ok(!openOrders.some((o) => o.id === orderId));
    },
  },
  {
    id: 'T1-F10-04',
    tier: 1,
    feature: 'F10',
    features: ['F10'],
    name: 'Immutable Finalized Invoice Detail Retrieval (GET /api/invoices/:id) With Itemized Lines',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '14',
          items: [
            { item_id: 'pho-bo', qty: 2 },
            { item_id: 'bun-cha', qty: 1 },
            { item_id: 'nuoc-mia', qty: 1 },
          ],
        })
      );
      const orderId = (ord.order || ord).id;
      const out = assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
          payment_method: 'cash',
          cash_tendered: 250000,
          discount_type: 'amount',
          discount_value: 30000,
          service_rate: 0,
          vat_rate: 10,
          unserved_action: 'serve_all',
        })
      );
      const createdInv = out.invoice || out;

      const detailRes = assertJsonOk(
        await ctx.request('GET', `/api/invoices/${createdInv.id}`),
        200
      );
      const inv = detailRes.invoice || detailRes;
      assert.strictEqual(inv.invoice_code, createdInv.invoice_code);
      assert.strictEqual(Number(inv.grand_total), 198000);
      assert.ok(Array.isArray(inv.items) && inv.items.length === 3);
      const lineSum = inv.items.reduce(
        (acc, line) => acc + Number(line.line_total ?? Number(line.unit_price) * Number(line.qty)),
        0
      );
      assert.strictEqual(lineSum, 210000);
    },
  },
  {
    id: 'T1-F10-05',
    tier: 1,
    feature: 'F10',
    features: ['F10', 'F8'],
    name: 'POS /pos Browser Checkout & @media print Receipt Isolation',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '12',
          items: [
            { item_id: 'pho-bo', qty: 2 },
            { item_id: 'goi-cuon', qty: 1 },
          ],
        })
      );
      const orderId = (ord.order || ord).id;
      assert2xxOk(
        await ctx.request('POST', '/api/kitchen/batch', {
          action: 'transfer_to_hall',
          order_id: orderId,
        })
      );
      assert2xxOk(await ctx.request('POST', '/api/hall/serve-batch', { table_code: '12' }));

      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/pos`, { waitUntil: 'networkidle0', timeout: 12000 });

      await clickByText(page, ['Bàn 12', '12']);
      await waitForText(page, ['Phở bò tái', 'Gỏi cuốn tôm thịt']);

      // Select Bank Transfer and complete checkout (supports both inline & collapsed checkout modals)
      await checkoutInPosUi(page, monitor, { method: 'transfer' });

      await waitForText(page, ['HƯƠNG VIỆT', 'Phở bò tái']);

      try {
        await clickByText(page, ['In hoá đơn', 'In hóa đơn', 'Xuất / In'], { timeout: 1200 });
      } catch {}

      await page.emulateMediaType('print');
      const printCheck = await page.evaluate(() => {
        const f = (s) =>
          String(s || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[đĐ]/g, 'd')
            .toLowerCase();
        const isVis = (el) => {
          if (!el) return false;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') return false;
          const r = el.getBoundingClientRect();
          return r.width > 100 && r.height > 80;
        };
        const printCandidates = [
          document.getElementById('invoice-print-area'),
          ...document.querySelectorAll('.receipt, .invoice-print, [data-print="receipt"], article, section, dialog[open], div'),
        ].filter((el) => el && isVis(el) && f(el.innerText || el.textContent || '').includes('huong viet'));
        return {
          hasVisibleReceipt: printCandidates.length > 0,
        };
      });
      assert.strictEqual(printCheck.hasVisibleReceipt, true, 'Receipt must remain visible in @media print');
      await page.emulateMediaType('screen');
      monitor.assertClean('/pos checkout & @media print');
    },
  },

  // =========================================================================
  // FEATURE F11 — Admin Table CRUD, LAN Base URL & ISO QR System (5 tests)
  // =========================================================================
  {
    id: 'T1-F11-01',
    tier: 1,
    feature: 'F11',
    features: ['F11'],
    name: 'LAN IPv4 Discovery (GET /api/network-info) & Persistent QR Base URL Settings',
    async fn(ctx) {
      const netInfo = assertJsonOk(await ctx.request('GET', '/api/network-info'), 200);
      assert.ok(Array.isArray(netInfo.detectedLanIps));
      assert.strictEqual(Number(netInfo.port), ctx.port);

      assert2xxOk(
        await ctx.request('PUT', '/api/settings', {
          qr_base_url: 'http://192.168.50.10:8080',
        })
      );

      const boot = assertJsonOk(await ctx.request('GET', '/api/bootstrap'), 200);
      assert.strictEqual(boot.settings.qr_base_url, 'http://192.168.50.10:8080');
      assert.strictEqual(boot.network.effectiveQrBaseUrl, 'http://192.168.50.10:8080');
    },
  },
  {
    id: 'T1-F11-02',
    tier: 1,
    feature: 'F11',
    features: ['F11'],
    name: 'Admin Table CRUD Lifecycle (POST, PATCH, DELETE /api/admin/tables)',
    async fn(ctx) {
      const created = assert2xxOk(
        await ctx.request('POST', '/api/admin/tables', {
          code: '25',
          name: 'Bàn 25',
          zone: 'Sân vườn',
          seats: 6,
        })
      );
      const tbl = created.table || created;
      assert.strictEqual(String(tbl.code), '25');
      assert.strictEqual(Number(tbl.seats), 6);

      const patched = assertJsonOk(
        await ctx.request('PATCH', `/api/admin/tables/${tbl.id}`, {
          name: 'Bàn Sân Vườn 25',
          seats: 8,
          zone: 'Trong nhà',
        }),
        200
      );
      const uTbl = patched.table || patched;
      assert.strictEqual(uTbl.name, 'Bàn Sân Vườn 25');
      assert.strictEqual(Number(uTbl.seats), 8);
      assert.strictEqual(uTbl.zone, 'Trong nhà');

      assertJsonOk(await ctx.request('DELETE', `/api/admin/tables/${tbl.id}`), 200);
      const tables = assertJsonOk(await ctx.request('GET', '/api/tables'), 200).tables;
      assert.ok(!tables.some((t) => String(t.code) === '25'));
    },
  },
  {
    id: 'T1-F11-03',
    tier: 1,
    feature: 'F11',
    features: ['F11'],
    name: 'Offline ISO/IEC 18004 QR JSON & SVG Generation (/api/qr) Decoded Pixel-Accurately via jsQR',
    readOnly: true,
    async fn(ctx) {
      const targetUrl = `${ctx.baseUrl}/order?ban=08`;

      const jsonRes = assertJsonOk(
        await ctx.request(
          'GET',
          `/api/qr?text=${encodeURIComponent(targetUrl)}&format=json&ecc=M`
        ),
        200
      );
      assert.ok(Array.isArray(jsonRes.modules) && jsonRes.size >= 25);
      const fromMatrix = decodeQrFromMatrix(jsonRes.modules);
      assert.strictEqual(fromMatrix.data, targetUrl);

      const svgRes = await ctx.request(
        'GET',
        `/api/qr?text=${encodeURIComponent(targetUrl)}&format=svg&ecc=Q`
      );
      assert.strictEqual(svgRes.status, 200);
      assert.match(String(svgRes.headers['content-type'] || ''), /image\/svg\+xml/i);
      assert.match(svgRes.text.trim(), /^<svg\b/i);
      assert.ok(!/https?:\/\/(?!www\.w3\.org\/2000\/svg)/i.test(svgRes.text));

      const browser = await ctx.getBrowser();
      const fromSvg = await decodeQrFromSvgString(svgRes.text, browser);
      assert.strictEqual(fromSvg.data, targetUrl);
    },
  },
  {
    id: 'T1-F11-04',
    tier: 1,
    feature: 'F11',
    features: ['F11'],
    name: 'Admin /admin Browser Inline Offline QR Cards & In-Page jsQR Pixel Scannability',
    readOnly: true,
    async fn(ctx) {
      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/admin`, { waitUntil: 'networkidle0', timeout: 12000 });
      await ensureAdminTab(page, 'tables');

      await waitForText(page, ['01', '24']);
      const decodedUrl = await decodeQrFromCard(page, ['01']);
      assert.match(decodedUrl, /^https?:\/\/.+/i);
      assert.ok(
        /(?:\?|&)ban=0?1\b/.test(decodedUrl),
        `Expected decoded QR URL for Bàn 01 to contain ban=01 or ban=1, got ${decodedUrl}`
      );
      monitor.assertClean('/admin QR cards');
    },
  },
  {
    id: 'T1-F11-05',
    tier: 1,
    feature: 'F11',
    features: ['F11'],
    name: 'Admin /admin Batch All-Tables QR @media print A4 Sheet Layout',
    readOnly: true,
    async fn(ctx) {
      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/admin`, { waitUntil: 'networkidle0', timeout: 12000 });
      await ensureAdminTab(page, 'tables');

      await clickByText(page, ['In tất cả mã QR', 'In tất cả', 'In hàng loạt', 'In 24 bàn']);
      await sleep(250);

      await page.emulateMediaType('print');
      const printStats = await page.evaluate(() => {
        const isVis = (el) => {
          if (!el || el.hidden || el.closest('[hidden]')) return false;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') return false;
          const r = el.getBoundingClientRect();
          return r.width >= 48 && r.height >= 48;
        };
        const qrGraphics = [...document.querySelectorAll('svg, canvas, img')].filter(isVis);
        return { visibleQrGraphics: qrGraphics.length };
      });
      await page.emulateMediaType('screen');

      assert.ok(
        printStats.visibleQrGraphics >= 24,
        `Expected >= 24 visible QR codes in batch @media print layout, found ${printStats.visibleQrGraphics}`
      );
      monitor.assertClean('/admin batch @media print');
    },
  },

  // =========================================================================
  // FEATURE F12 — Admin Menu Stock, Dish CRUD, Revenue & .xlsx Export (6 tests)
  // =========================================================================
  {
    id: 'T1-F12-01',
    tier: 1,
    feature: 'F12',
    features: ['F12'],
    name: 'Admin 1-Click Stock Toggle (PATCH /api/admin/menu/:id) & POST /api/admin/menu/reset-stock',
    async fn(ctx) {
      assertJsonOk(await ctx.request('PATCH', '/api/admin/menu/pho-cuon', { available: 0 }), 200);
      assertJsonOk(await ctx.request('PATCH', '/api/admin/menu/che-ba-mau', { available: 0 }), 200);

      const midMenu = assertJsonOk(await ctx.request('GET', '/api/menu'), 200).items;
      assert.strictEqual(asBool(midMenu.find((i) => i.id === 'pho-cuon').available), false);
      assert.strictEqual(asBool(midMenu.find((i) => i.id === 'che-ba-mau').available), false);

      assertJsonOk(
        await ctx.request('POST', '/api/admin/menu/reset-stock', { available: 1 }),
        200
      );

      const afterMenu = assertJsonOk(await ctx.request('GET', '/api/menu'), 200).items;
      assert.strictEqual(afterMenu.length, 34);
      assert.ok(afterMenu.every((i) => asBool(i.available) === true));
    },
  },
  {
    id: 'T1-F12-02',
    tier: 1,
    feature: 'F12',
    features: ['F12'],
    name: 'Admin Dish CRUD (POST, PATCH, DELETE /api/admin/menu) Soft-Delete Lifecycle',
    async fn(ctx) {
      const created = assert2xxOk(
        await ctx.request('POST', '/api/admin/menu', {
          name: 'Bún mọc sườn non',
          tab: 'Phở & Bún',
          cat: 'Bún',
          portion: '1 tô',
          price: 65000,
          description: 'Nước dùng ngọt xương sườn non',
        })
      );
      const dish = created.item || created.dish || created;
      assert.ok(dish.id, 'Created dish must have auto-slug or assigned id');

      assertJsonOk(
        await ctx.request('PATCH', `/api/admin/menu/${dish.id}`, {
          price: 70000,
          portion: '1 tô đầy đủ',
        }),
        200
      );
      const activeList = assertJsonOk(await ctx.request('GET', '/api/menu'), 200).items;
      const updatedDish = activeList.find((i) => i.id === dish.id);
      assert.ok(updatedDish);
      assert.strictEqual(Number(updatedDish.price), 70000);

      assertJsonOk(await ctx.request('DELETE', `/api/admin/menu/${dish.id}`), 200);

      const publicList = assertJsonOk(await ctx.request('GET', '/api/menu'), 200).items;
      assert.ok(!publicList.some((i) => i.id === dish.id), 'Soft-deleted dish must hide from active menu');

      const allList = assertJsonOk(await ctx.request('GET', '/api/menu?all=1'), 200).items;
      const softDeleted = allList.find((i) => i.id === dish.id);
      assert.ok(softDeleted, 'Soft-deleted dish must remain in GET /api/menu?all=1');
      assert.strictEqual(asBool(softDeleted.active), false);
    },
  },
  {
    id: 'T1-F12-03',
    tier: 1,
    feature: 'F12',
    features: ['F12'],
    name: 'Multi-Period Revenue Analytics (day, month, year, custom) Monotonic KPI Invariants',
    readOnly: true,
    async fn(ctx) {
      const boot = assertJsonOk(await ctx.request('GET', '/api/bootstrap'), 200);
      const bDate = boot.businessDate;
      const bMonth = bDate.slice(0, 7);
      const bYear = bDate.slice(0, 4);

      const rDay = assertJsonOk(
        await ctx.request('GET', `/api/admin/revenue?period=day&date=${bDate}`),
        200
      );
      const rMonth = assertJsonOk(
        await ctx.request('GET', `/api/admin/revenue?period=month&month=${bMonth}`),
        200
      );
      const rYear = assertJsonOk(
        await ctx.request('GET', `/api/admin/revenue?period=year&year=${bYear}`),
        200
      );
      const rCustom = assertJsonOk(
        await ctx.request('GET', `/api/admin/revenue?period=custom&from=${bYear}-01-01&to=${bDate}`),
        200
      );

      for (const rep of [rDay, rMonth, rYear, rCustom]) {
        assert.ok(rep.kpis && Array.isArray(rep.series) && Array.isArray(rep.topDishes));
        assert.ok(Array.isArray(rep.invoices));
      }

      assert.ok(rDay.kpis.revenue > 0);
      assert.ok(rDay.kpis.revenue <= rMonth.kpis.revenue);
      assert.ok(rMonth.kpis.revenue <= rYear.kpis.revenue);
      assert.ok(rDay.kpis.invoiceCount <= rMonth.kpis.invoiceCount);
      assert.ok(rMonth.kpis.invoiceCount <= rYear.kpis.invoiceCount);
      assert.ok(rMonth.topDishes.length > 0);

      const pb = rMonth.paymentBreakdown;
      const pbSum = Array.isArray(pb)
        ? pb.reduce((acc, row) => acc + Number(row.revenue ?? row.total ?? row.amount ?? 0), 0)
        : Object.values(pb || {}).reduce(
            (acc, v) => acc + Number(typeof v === 'object' ? v.revenue ?? v.total ?? 0 : v),
            0
          );
      assert.strictEqual(pbSum, Number(rMonth.kpis.revenue));
    },
  },
  {
    id: 'T1-F12-04',
    tier: 1,
    feature: 'F12',
    features: ['F12'],
    name: 'Searchable Invoice Log (?q=) & Admin /admin Browser Tabs + Revenue SVG Chart',
    readOnly: true,
    async fn(ctx) {
      const rDay = assertJsonOk(await ctx.request('GET', '/api/admin/revenue?period=day'), 200);
      assert.ok(rDay.invoices.length > 0, 'Expected seeded day invoices');
      const targetCode = rDay.invoices[0].invoice_code;

      const filtered = assertJsonOk(
        await ctx.request('GET', `/api/admin/revenue?period=day&q=${encodeURIComponent(targetCode)}`),
        200
      );
      assert.ok(filtered.invoices.some((i) => i.invoice_code === targetCode));

      const { page, monitor } = await ctx.newPage({ width: 1440, height: 900 });
      await page.goto(`${ctx.baseUrl}/admin`, { waitUntil: 'networkidle0', timeout: 12000 });

      await ensureAdminTab(page, 'menu');
      await waitForText(page, ['Phở bò tái']);

      await ensureAdminTab(page, 'revenue');
      await waitForText(page, [targetCode]);

      const hasChartGraphic = await page.evaluate(
        () => document.querySelectorAll('svg, canvas').length >= 1
      );
      assert.strictEqual(hasChartGraphic, true, 'Expected visible revenue chart on /admin');
      monitor.assertClean('/admin tabs & revenue chart');
    },
  },
  {
    id: 'T1-F12-05',
    tier: 1,
    feature: 'F12',
    features: ['F12'],
    name: 'OpenXML .xlsx Export Container, PKZIP CRC-32 (unzip -t) & ECMA-376 Structure Audit',
    readOnly: true,
    async fn(ctx) {
      const res = await ctx.request('GET', '/api/admin/revenue/export.xlsx?period=month');
      assert.strictEqual(res.status, 200);
      assert.match(
        String(res.headers['content-type'] || ''),
        /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/i
      );
      assert.match(String(res.headers['content-disposition'] || ''), /\.xlsx/i);
      assert.strictEqual(res.rawBuffer.subarray(0, 4).toString('hex'), '504b0304');

      const report = verifyXlsxBuffer(res.rawBuffer, ctx.downloadDir, 'tier1-month-structure.xlsx');
      for (const reqPart of [
        '[Content_Types].xml',
        '_rels/.rels',
        'xl/workbook.xml',
        'xl/_rels/workbook.xml.rels',
        'xl/styles.xml',
        'xl/worksheets/sheet1.xml',
        'xl/worksheets/sheet2.xml',
        'xl/worksheets/sheet3.xml',
        'xl/worksheets/sheet4.xml',
      ]) {
        assert.ok(report.entries.includes(reqPart), `Missing OpenXML part: ${reqPart}`);
      }
    },
  },
  {
    id: 'T1-F12-06',
    tier: 1,
    feature: 'F12',
    features: ['F12'],
    name: 'OpenXML .xlsx 4 Vietnamese Sheets, UTF-8 inlineStr & Exact Sheet-2 Numeric Sum Audit',
    readOnly: true,
    async fn(ctx) {
      const rMonth = assertJsonOk(await ctx.request('GET', '/api/admin/revenue?period=month'), 200);
      const xlsxRes = await ctx.request('GET', '/api/admin/revenue/export.xlsx?period=month');
      assert.strictEqual(xlsxRes.status, 200);

      const report = verifyXlsxBuffer(xlsxRes.rawBuffer, ctx.downloadDir, 'tier1-month-sum.xlsx');
      assert.deepStrictEqual(report.sheets, EXPECTED_XLSX_SHEETS);
      assert.ok(report.totalInlineStrCount > 0, 'Expected UTF-8 inlineStr cells in .xlsx');
      assert.strictEqual(report.invoiceRowCount, Number(rMonth.kpis.invoiceCount));
      assert.strictEqual(
        report.invoiceGrandSum,
        Number(rMonth.kpis.revenue),
        `Sheet 2 numeric invoice sum (${report.invoiceGrandSum}) must equal kpis.revenue (${rMonth.kpis.revenue})`
      );
    },
  },
];

module.exports = {
  tier: 1,
  name: 'Feature Coverage (Happy-Path Opaque-Box Across F1..F12)',
  tests,
};
