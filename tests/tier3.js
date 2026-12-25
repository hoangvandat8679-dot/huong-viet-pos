'use strict';

const assert = require('node:assert/strict');

const {
  EXPECTED_XLSX_SHEETS,
  sleep,
  parseVndInt,
  asBool,
  assert2xxOk,
  assertJsonOk,
  assertError,
  extractOrderItems,
  extractOrderTotals,
  decodeQrFromSvgString,
  verifyXlsxBuffer,
  waitForText,
} = require('./helpers.js');

const tests = [
  {
    id: 'T3-01',
    tier: 3,
    feature: 'F9',
    features: ['F4', 'F6', 'F9', 'F10'],
    name: 'POS Void (Huỷ món) Mid-Cooking Syncs Across Kitchen/Customer & Excludes Cancelled Line From Checkout',
    async fn(ctx) {
      const wsKitchen = await ctx.connectWs();
      const wsPos = await ctx.connectWs();

      const created = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '01',
          items: [
            { item_id: 'pho-bo', qty: 1 },
            { item_id: 'oc-len', qty: 1 },
          ],
        })
      );
      const orderObj = created.order || created;
      const items = extractOrderItems(orderObj);
      const phoId = items.find((i) => i.item_id === 'pho-bo').id;
      const ocLenId = items.find((i) => i.item_id === 'oc-len').id;

      // Kitchen starts cooking both items
      assertJsonOk(await ctx.request('PATCH', `/api/order-items/${phoId}`, { status: 'cooking' }), 200);
      assertJsonOk(await ctx.request('PATCH', `/api/order-items/${ocLenId}`, { status: 'cooking' }), 200);

      // POS voids oc-len mid-cook
      const mK = wsKitchen.mark();
      const mP = wsPos.mark();
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${ocLenId}`, {
          status: 'cancelled',
          cancel_reason: 'Khách đổi ý',
        }),
        200
      );

      await wsKitchen.waitForEvent('order:item_status', null, 3000, { since: mK });
      await wsPos.waitForEvent('order:updated', null, 3000, { since: mP });

      const sessMid = assertJsonOk(await ctx.request('GET', '/api/tables/01/session'), 200);
      assert.strictEqual(extractOrderTotals(sessMid.order).subtotal, 65000);

      // Kitchen cannot transfer voided oc-len
      assertError(
        await ctx.request('PATCH', `/api/order-items/${ocLenId}`, { status: 'ready_for_hall' }),
        409
      );

      // Transfer & serve pho-bo, then checkout
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${phoId}`, { status: 'ready_for_hall' }),
        200
      );
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${phoId}`, { status: 'served' }),
        200
      );

      const out = assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderObj.id}/checkout`, {
          payment_method: 'cash',
          cash_tendered: 100000,
          vat_rate: 0,
          service_rate: 0,
        })
      );
      const inv = out.invoice || out;
      assert.strictEqual(Number(inv.grand_total), 65000);
      assert.strictEqual(Number(inv.change_due), 35000);

      const invDetail = assertJsonOk(await ctx.request('GET', `/api/invoices/${inv.id}`), 200).invoice;
      assert.strictEqual(invDetail.items.length, 1);
      assert.strictEqual(invDetail.items[0].item_id, 'pho-bo');

      const sessEnd = assertJsonOk(await ctx.request('GET', '/api/tables/01/session'), 200);
      assert.strictEqual(sessEnd.table.status, 'empty');
    },
  },
  {
    id: 'T3-02',
    tier: 3,
    feature: 'F9',
    features: ['F2', 'F4', 'F6', 'F9'],
    name: 'POS Quantity +/- & qty=0 Line Cancellation Synced Live to Open Customer Browser (/order?ban=02)',
    async fn(ctx) {
      const created = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '02',
          items: [
            { item_id: 'bun-cha', qty: 2 },
            { item_id: 'tra-chanh', qty: 1 },
          ],
        })
      );
      const orderObj = created.order || created;
      const items = extractOrderItems(orderObj);
      const bunChaId = items.find((i) => i.item_id === 'bun-cha').id;
      const traChanhId = items.find((i) => i.item_id === 'tra-chanh').id;

      const { page, monitor } = await ctx.newPage({ width: 1280, height: 800 });
      await page.goto(`${ctx.baseUrl}/order?ban=02`, { waitUntil: 'networkidle0', timeout: 12000 });
      await page.waitForFunction(
        () => document.getElementById('ov-bill')?.textContent?.includes('130'),
        { timeout: 6000 }
      );

      // POS increments bun-cha to qty=3 (165k) and zeroes tra-chanh (cancelled)
      assertJsonOk(await ctx.request('PATCH', `/api/order-items/${bunChaId}`, { qty: 3 }), 200);
      assertJsonOk(await ctx.request('PATCH', `/api/order-items/${traChanhId}`, { qty: 0 }), 200);

      await page.waitForFunction(
        () => {
          const txt = document.getElementById('ov-bill')?.textContent || '';
          const digits = txt.replace(/[^\d]/g, '');
          return Number(digits) === 165000;
        },
        { timeout: 6000 }
      );

      const billInt = parseVndInt(await page.$eval('#ov-bill', (el) => el.textContent));
      assert.strictEqual(billInt, 165000);

      const updated = assertJsonOk(await ctx.request('GET', `/api/orders/${orderObj.id}`), 200);
      const uTra = extractOrderItems(updated).find((i) => i.id === traChanhId);
      assert.strictEqual(uTra.status, 'cancelled');
      monitor.assertClean('/order?ban=02 live POS qty sync');
    },
  },
  {
    id: 'T3-03',
    tier: 3,
    feature: 'F9',
    features: ['F2', 'F4', 'F6', 'F9'],
    name: 'POS Move Table (Chuyển bàn 03 -> 11) While Kitchen Ticket Is Actively Cooking',
    async fn(ctx) {
      const ws = await ctx.connectWs();
      const created = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '03',
          items: [{ item_id: 'com-ga', qty: 2 }],
        })
      );
      const orderObj = created.order || created;
      const itemId = extractOrderItems(orderObj)[0].id;
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'cooking' }),
        200
      );

      const mark = ws.mark();
      assertJsonOk(
        await ctx.request('POST', `/api/orders/${orderObj.id}/move-table`, {
          target_table_code: '11',
        }),
        200
      );

      await ws.waitForEvent('order:updated', null, 3000, { since: mark });
      await ws.waitForEvent('tables:updated', null, 3000, { since: mark });

      const s03 = assertJsonOk(await ctx.request('GET', '/api/tables/03/session'), 200);
      const s11 = assertJsonOk(await ctx.request('GET', '/api/tables/11/session'), 200);
      assert.strictEqual(s03.table.status, 'empty');
      assert.strictEqual(s03.order, null);
      assert.strictEqual(s11.table.status, 'occupied');
      assert.strictEqual(s11.table.zone, 'Trong nhà');
      assert.strictEqual(s11.order.id, orderObj.id);
      assert.strictEqual(extractOrderItems(s11.order)[0].status, 'cooking');
      assert.strictEqual(extractOrderTotals(s11.order).subtotal, 130000);
    },
  },
  {
    id: 'T3-04',
    tier: 3,
    feature: 'F9',
    features: ['F4', 'F6', 'F7', 'F9', 'F10'],
    name: 'POS Merge Tables (Gộp bàn 05 -> 04) Combining Served + Cooking Rounds & Freeing Source Table',
    async fn(ctx) {
      // Bàn 04 orders pho-bo x1 (65k) -> served
      const ord4 = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '04',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        })
      );
      const item4Id = extractOrderItems(ord4.order || ord4)[0].id;
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${item4Id}`, { status: 'ready_for_hall' }),
        200
      );
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${item4Id}`, { status: 'served' }),
        200
      );

      // Bàn 05 orders com-tam x2 (120k) -> cooking
      const ord5 = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '05',
          items: [{ item_id: 'com-tam', qty: 2 }],
        })
      );
      const ord5Obj = ord5.order || ord5;
      const item5Id = extractOrderItems(ord5Obj)[0].id;
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${item5Id}`, { status: 'cooking' }),
        200
      );

      // Merge Bàn 05 into Bàn 04
      assertJsonOk(
        await ctx.request('POST', `/api/orders/${ord5Obj.id}/merge-table`, {
          target_table_code: '04',
        }),
        200
      );

      const s05 = assertJsonOk(await ctx.request('GET', '/api/tables/05/session'), 200);
      assert.strictEqual(s05.table.status, 'empty');
      assert.strictEqual(s05.order, null);

      const s04 = assertJsonOk(await ctx.request('GET', '/api/tables/04/session'), 200);
      assert.strictEqual(s04.table.status, 'occupied');
      assert.strictEqual(extractOrderTotals(s04.order).subtotal, 185000);

      // Serve remaining com-tam on merged Bàn 04 order & checkout
      const mergedComTam = extractOrderItems(s04.order).find((i) => i.item_id === 'com-tam');
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${mergedComTam.id}`, {
          status: 'ready_for_hall',
        }),
        200
      );
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${mergedComTam.id}`, { status: 'served' }),
        200
      );

      const out = assert2xxOk(
        await ctx.request('POST', `/api/orders/${s04.order.id}/checkout`, {
          payment_method: 'transfer',
          vat_rate: 0,
          service_rate: 0,
        })
      );
      assert.strictEqual(Number((out.invoice || out).grand_total), 185000);
      const s04After = assertJsonOk(await ctx.request('GET', '/api/tables/04/session'), 200);
      assert.strictEqual(s04After.table.status, 'empty');
    },
  },
  {
    id: 'T3-05',
    tier: 3,
    feature: 'F9',
    features: ['F9', 'F10', 'F12'],
    name: 'POS Split-Bill Partial Checkout + Remaining Checkout & Exact Revenue Ledger Reconciliation',
    async fn(ctx) {
      const revBefore = assertJsonOk(
        await ctx.request('GET', '/api/admin/revenue?period=day'),
        200
      ).kpis;

      // Bàn 09: pho-bo x2 (130k) + cha-ca x1 (145k) + cf-trung x2 (90k) = 365k
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '09',
          items: [
            { item_id: 'pho-bo', qty: 2 },
            { item_id: 'cha-ca', qty: 1 },
            { item_id: 'cf-trung', qty: 2 },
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
      assert2xxOk(await ctx.request('POST', '/api/hall/serve-batch', { table_code: '09' }));

      const fullOrd = assertJsonOk(await ctx.request('GET', `/api/orders/${orderId}`), 200);
      const items = extractOrderItems(fullOrd);
      const phoLine = items.find((i) => i.item_id === 'pho-bo');
      const cfLine = items.find((i) => i.item_id === 'cf-trung');

      // Split pho-bo x1 (65k) + cf-trung x1 (45k) = 110k, 10% disc -> 99k, 8% VAT -> 7,920 -> 106,920
      const splitOut = assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/split-checkout`, {
          items: [
            { order_item_id: phoLine.id, qty: 1 },
            { order_item_id: cfLine.id, qty: 1 },
          ],
          discount_type: 'percent',
          discount_value: 10,
          vat_rate: 8,
          service_rate: 0,
          payment_method: 'card',
        })
      );
      const splitInv = splitOut.invoice;
      assert.strictEqual(asBool(splitInv.is_split), true);
      assert.strictEqual(Number(splitInv.grand_total), 106920);

      // Verify remaining order on Bàn 09: 255k subtotal
      const midSess = assertJsonOk(await ctx.request('GET', '/api/tables/09/session'), 200);
      assert.strictEqual(midSess.table.status, 'occupied');
      assert.strictEqual(extractOrderTotals(midSess.order).subtotal, 255000);

      // Final checkout: 255k, 0 disc, 8% VAT (20,400) -> 275,400, cash 300,000 -> change 24,600
      const remOut = assert2xxOk(
        await ctx.request('POST', `/api/orders/${midSess.order.id}/checkout`, {
          discount_type: 'amount',
          discount_value: 0,
          vat_rate: 8,
          service_rate: 0,
          payment_method: 'cash',
          cash_tendered: 300000,
        })
      );
      const remInv = remOut.invoice || remOut;
      assert.strictEqual(Number(remInv.grand_total), 275400);
      assert.strictEqual(Number(remInv.change_due), 24600);

      const endSess = assertJsonOk(await ctx.request('GET', '/api/tables/09/session'), 200);
      assert.strictEqual(endSess.table.status, 'empty');

      const revAfter = assertJsonOk(
        await ctx.request('GET', '/api/admin/revenue?period=day'),
        200
      ).kpis;
      assert.strictEqual(Number(revAfter.invoiceCount), Number(revBefore.invoiceCount) + 2);
      assert.strictEqual(
        Number(revAfter.revenue),
        Number(revBefore.revenue) + 106920 + 275400
      );
    },
  },
  {
    id: 'T3-06',
    tier: 3,
    feature: 'F8',
    features: ['F3', 'F6', 'F7', 'F8', 'F10'],
    name: 'Reservation With Pre-Ordered Dishes -> POS Check-In (send_preordered: true) -> Kitchen -> Hall -> Checkout',
    async fn(ctx) {
      const boot = assertJsonOk(await ctx.request('GET', '/api/bootstrap'), 200);
      const rsvRes = assert2xxOk(
        await ctx.request('POST', '/api/reservations', {
          customer_name: 'Đặng Quốc Tuấn',
          phone: '0977 888 999',
          guest_count: 6,
          zone: 'Phòng riêng',
          booking_date: boot.businessDate,
          booking_time: '19:00',
          preordered_items: [
            { item_id: 'com-nieu', qty: 1 },
            { item_id: 'goi-cuon', qty: 2 },
          ],
        })
      );
      const resId = (rsvRes.reservation || rsvRes).id;

      const ws = await ctx.connectWs();
      const mark = ws.mark();

      const checkIn = assert2xxOk(
        await ctx.request('POST', `/api/reservations/${resId}/check-in`, {
          table_code: '23',
          send_preordered: true,
        })
      );

      await ws.waitForEvent('reservation:updated', null, 3000, { since: mark });
      await ws.waitForEvent('tables:updated', null, 3000, { since: mark });
      await ws.waitForEvent('order:created', null, 3000, { since: mark });

      const s23 = assertJsonOk(await ctx.request('GET', '/api/tables/23/session'), 200);
      assert.strictEqual(s23.table.status, 'occupied');
      const orderId = (checkIn.order || s23.order).id;
      assert.strictEqual(extractOrderTotals(s23.order).subtotal, 210000);

      assert2xxOk(
        await ctx.request('POST', '/api/kitchen/batch', {
          action: 'transfer_to_hall',
          order_id: orderId,
        })
      );
      assert2xxOk(await ctx.request('POST', '/api/hall/serve-batch', { table_code: '23' }));

      const out = assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
          payment_method: 'card',
          vat_rate: 0,
          service_rate: 0,
        })
      );
      assert.strictEqual(Number((out.invoice || out).grand_total), 210000);

      const s23End = assertJsonOk(await ctx.request('GET', '/api/tables/23/session'), 200);
      assert.strictEqual(s23End.table.status, 'empty');
    },
  },
  {
    id: 'T3-07',
    tier: 3,
    feature: 'F12',
    features: ['F2', 'F4', 'F9', 'F12'],
    name: 'Admin 1-Click Stock Toggle (Hết món <-> Còn hàng) & reset-stock Live Sync Across Customer & POS',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '06',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        })
      );
      const ban06OrderId = (ord.order || ord).id;

      const { page, monitor } = await ctx.newPage({ width: 1280, height: 800 });
      await page.goto(`${ctx.baseUrl}/order?ban=06`, { waitUntil: 'networkidle0', timeout: 12000 });
      await page.waitForSelector('article.ov-card[data-id="bun-bo-hue"]');

      // Admin marks bun-bo-hue sold out
      assertJsonOk(
        await ctx.request('PATCH', '/api/admin/menu/bun-bo-hue', { available: 0 }),
        200
      );

      await page.waitForFunction(
        () =>
          document
            .querySelector('article.ov-card[data-id="bun-bo-hue"]')
            ?.classList.contains('sold-out') === true,
        { timeout: 5000 }
      );

      // Both Customer and POS are blocked with 409 SOLD_OUT
      assertError(
        await ctx.request('POST', '/api/orders', {
          table_code: '06',
          items: [{ item_id: 'bun-bo-hue', qty: 1 }],
        }),
        409,
        'SOLD_OUT'
      );
      assertError(
        await ctx.request('POST', `/api/orders/${ban06OrderId}/items`, {
          items: [{ item_id: 'bun-bo-hue', qty: 1 }],
        }),
        409,
        'SOLD_OUT'
      );

      // Admin resets all stock
      assertJsonOk(
        await ctx.request('POST', '/api/admin/menu/reset-stock', { available: 1 }),
        200
      );

      await page.waitForFunction(
        () =>
          document
            .querySelector('article.ov-card[data-id="bun-bo-hue"]')
            ?.classList.contains('sold-out') === false,
        { timeout: 5000 }
      );

      // Customer immediately orders bun-bo-hue as Round 2
      const r2 = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '06',
          items: [{ item_id: 'bun-bo-hue', qty: 1 }],
        })
      );
      assert.strictEqual(extractOrderTotals(r2.order || r2).subtotal, 130000);
      monitor.assertClean('stock toggle & reset-stock live sync');
    },
  },
  {
    id: 'T3-08',
    tier: 3,
    feature: 'F11',
    features: ['F4', 'F11'],
    name: 'Admin Base URL Update + New Custom Table VIP-2 -> jsQR SVG Pixel Decode -> Customer Session Auto-Bind',
    async fn(ctx) {
      assert2xxOk(await ctx.request('PUT', '/api/settings', { qr_base_url: ctx.baseUrl }));
      assert2xxOk(
        await ctx.request('POST', '/api/admin/tables', {
          code: 'VIP-2',
          name: 'Phòng VIP 2',
          zone: 'Phòng riêng',
          seats: 12,
        })
      );

      const boot = assertJsonOk(await ctx.request('GET', '/api/bootstrap'), 200);
      assert.strictEqual(boot.network.effectiveQrBaseUrl, ctx.baseUrl);
      assert.ok(boot.tables.some((t) => t.code === 'VIP-2'));

      const targetQrUrl = `${ctx.baseUrl}/order?ban=VIP-2`;
      const svgRes = await ctx.request(
        'GET',
        `/api/qr?text=${encodeURIComponent(targetQrUrl)}&format=svg&ecc=Q`
      );
      assert.strictEqual(svgRes.status, 200);

      const browser = await ctx.getBrowser();
      const decoded = await decodeQrFromSvgString(svgRes.text, browser);
      assert.strictEqual(decoded.data, targetQrUrl);

      const { page, monitor } = await ctx.newPage({ width: 1280, height: 800 });
      await page.goto(decoded.data, { waitUntil: 'networkidle0', timeout: 12000 });

      await page.waitForFunction(
        () => document.getElementById('ov-table-no')?.textContent?.trim() === 'VIP-2',
        { timeout: 6000 }
      );
      const state = await page.evaluate(() => ({
        pickerHidden: document.getElementById('ov-picker').hidden,
        hasChip: Boolean(document.getElementById('table-VIP-2')),
      }));
      assert.strictEqual(state.pickerHidden, true);
      assert.strictEqual(state.hasChip, true);

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/VIP-2/session'), 200);
      assert.strictEqual(Number(sess.table.seats), 12);
      monitor.assertClean('VIP-2 QR scan session');
    },
  },
  {
    id: 'T3-09',
    tier: 3,
    feature: 'F12',
    features: ['F1', 'F4', 'F9', 'F10', 'F12'],
    name: 'Admin Mid-Meal Catalog Price Edit Preserves Round-1 Snapshot & Historical Invoices While Applying to Round 2',
    async fn(ctx) {
      const rMonth = assertJsonOk(await ctx.request('GET', '/api/admin/revenue?period=month'), 200);
      const histInv = rMonth.invoices[0];
      assert.ok(histInv, 'Expected seeded historical invoice');

      // Round 1 on Bàn 14: pho-ga x2 @ 60,000 = 120,000
      assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '14',
          items: [{ item_id: 'pho-ga', qty: 2 }],
        })
      );

      // Admin raises pho-ga catalog price from 60,000 to 75,000 mid-meal
      assertJsonOk(await ctx.request('PATCH', '/api/admin/menu/pho-ga', { price: 75000 }), 200);

      // Round 2 on Bàn 14: pho-ga x1 @ 75,000
      const r2 = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '14',
          items: [{ item_id: 'pho-ga', qty: 1 }],
        })
      );
      const orderObj = r2.order || r2;
      assert.strictEqual(extractOrderTotals(orderObj).subtotal, 195000);

      const out = assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderObj.id}/checkout`, {
          payment_method: 'cash',
          cash_tendered: 200000,
          vat_rate: 0,
          service_rate: 0,
          unserved_action: 'serve_all',
        })
      );
      const newInv = out.invoice || out;
      assert.strictEqual(Number(newInv.grand_total), 195000);
      assert.strictEqual(Number(newInv.change_due), 5000);

      const newDetail = assertJsonOk(
        await ctx.request('GET', `/api/invoices/${newInv.id}`),
        200
      ).invoice;
      const prices = newDetail.items.map((i) => Number(i.unit_price)).sort((a, b) => a - b);
      assert.ok(prices.includes(60000) && prices.includes(75000), `Expected both 60k & 75k snapshots, got ${prices}`);

      // Historical seeded invoice must remain 100% immutable
      const histDetail = assertJsonOk(
        await ctx.request('GET', `/api/invoices/${histInv.id}`),
        200
      ).invoice;
      assert.strictEqual(Number(histDetail.grand_total), Number(histInv.grand_total));
    },
  },
  {
    id: 'T3-10',
    tier: 3,
    feature: 'F12',
    features: ['F4', 'F10', 'F12'],
    name: 'Admin Dish Soft-Delete Hides From Active Menu While Preserving Invoice Reprint, Top Dishes & .xlsx Sheet 3',
    async fn(ctx) {
      const createdDish = assert2xxOk(
        await ctx.request('POST', '/api/admin/menu', {
          id: 'lau-cua-dong-test',
          name: 'Lẩu cua đồng bắp bò',
          tab: 'Khai vị & Món nhậu',
          cat: 'Món nhậu',
          portion: '1 nồi',
          price: 240000,
        })
      );
      const dishId = (createdDish.item || createdDish.dish || createdDish).id;

      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '15',
          items: [{ item_id: dishId, qty: 1 }],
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
      const invId = (out.invoice || out).id;

      // Soft-delete dish
      assertJsonOk(await ctx.request('DELETE', `/api/admin/menu/${dishId}`), 200);

      const boot = assertJsonOk(await ctx.request('GET', '/api/bootstrap'), 200);
      assert.ok(!boot.menu.some((m) => m.id === dishId));
      const activeMenu = assertJsonOk(await ctx.request('GET', '/api/menu'), 200).items;
      assert.ok(!activeMenu.some((m) => m.id === dishId));

      // New order attempt fails (404 or 409)
      assertError(
        await ctx.request('POST', '/api/orders', {
          table_code: '15',
          items: [{ item_id: dishId, qty: 1 }],
        }),
        [404, 409]
      );

      // Finalized invoice and exported .xlsx Sheet 3 preserve the soft-deleted dish
      const invDetail = assertJsonOk(await ctx.request('GET', `/api/invoices/${invId}`), 200).invoice;
      assert.ok(
        invDetail.items.some(
          (i) => (i.dish_name || i.item_name || i.name) === 'Lẩu cua đồng bắp bò'
        ),
        `Expected finalized invoice items to preserve 'Lẩu cua đồng bắp bò', got ${JSON.stringify(invDetail.items)}`
      );

      const xlsxRes = await ctx.request('GET', '/api/admin/revenue/export.xlsx?period=day');
      assert.strictEqual(xlsxRes.status, 200);
      const report = verifyXlsxBuffer(xlsxRes.rawBuffer, ctx.downloadDir, 'soft-delete-day.xlsx');
      assert.ok(
        report.sheetSummaries[2].strings.some((s) => s.includes('Lẩu cua đồng bắp bò')),
        'Sheet 3 (Doanh số theo Món) must retain soft-deleted sold dish'
      );
    },
  },
  {
    id: 'T3-11',
    tier: 3,
    feature: 'F4',
    features: ['F1', 'F2', 'F4', 'F6', 'F7'],
    name: 'Multi-Device Concurrent Customer Phones on Same Table (Bàn 07) Share One Real-Time Synchronized Session',
    async fn(ctx) {
      const ctxA = await ctx.createBrowserContext();
      const ctxB = await ctx.createBrowserContext();
      const { page: pageA, monitor: monA } = await ctx.newPage({
        context: ctxA,
        width: 1280,
        height: 800,
      });
      const { page: pageB, monitor: monB } = await ctx.newPage({
        context: ctxB,
        width: 1280,
        height: 800,
      });

      await Promise.all([
        pageA.goto(`${ctx.baseUrl}/order?ban=07`, { waitUntil: 'networkidle0', timeout: 12000 }),
        pageB.goto(`${ctx.baseUrl}/order?ban=07`, { waitUntil: 'networkidle0', timeout: 12000 }),
      ]);

      await pageA.waitForSelector('article.ov-card[data-id="pho-bo"] [data-act="+"]');
      await pageA.$eval('article.ov-card[data-id="pho-bo"] [data-act="+"]', (el) => el.click());
      await pageA.$eval('#ov-send', (el) => el.click());

      // Phone B receives Lượt 1 live without reload
      await waitForText(pageB, ['Phở bò tái'], { selector: '#ov-round-list' });

      // Phone B submits Lượt 2 (cf-sua-da x2 = 60k)
      await pageB.evaluate(() => {
        const g = document.getElementById('ov-grid');
        g.querySelector('[data-id="cf-sua-da"] [data-act="+"]').click();
        g.querySelector('[data-id="cf-sua-da"] [data-act="+"]').click();
      });
      await pageB.$eval('#ov-send', (el) => el.click());

      // Phone A receives Lượt 2 live without reload
      await waitForText(pageA, ['Cà phê sữa đá'], { selector: '#ov-round-list' });

      const openOrders = (assertJsonOk(await ctx.request('GET', '/api/orders?status=open'), 200).orders || []).filter(
        (o) => String(o.table_code) === '07'
      );
      assert.strictEqual(openOrders.length, 1);

      const sess = assertJsonOk(await ctx.request('GET', '/api/tables/07/session'), 200);
      assert.strictEqual(Number(sess.order.current_round), 2);
      assert.strictEqual(extractOrderTotals(sess.order).subtotal, 125000);

      const items = extractOrderItems(sess.order);
      const phoId = items.find((i) => i.item_id === 'pho-bo').id;
      const cfId = items.find((i) => i.item_id === 'cf-sua-da').id;

      // Serve Lượt 1, cook Lượt 2
      assertJsonOk(await ctx.request('PATCH', `/api/order-items/${phoId}`, { status: 'ready_for_hall' }), 200);
      assertJsonOk(await ctx.request('PATCH', `/api/order-items/${phoId}`, { status: 'served' }), 200);
      assertJsonOk(await ctx.request('PATCH', `/api/order-items/${cfId}`, { status: 'cooking' }), 200);

      for (const pg of [pageA, pageB]) {
        await waitForText(pg, ['Đã phục vụ'], { selector: '#ov-round-list' });
        const bill = parseVndInt(await pg.$eval('#ov-bill', (el) => el.textContent));
        assert.strictEqual(bill, 125000);
      }

      monA.assertClean('Phone A');
      monB.assertClean('Phone B');
    },
  },
  {
    id: 'T3-12',
    tier: 3,
    feature: 'F6',
    features: ['F2', 'F6', 'F7'],
    name: 'Kitchen Mistaken-Transfer Hoàn tác (undo: true) Race Before vs. After Hall Runner Delivery Confirmation',
    async fn(ctx) {
      const wsHall = await ctx.connectWs();
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '16',
          items: [{ item_id: 'banh-xeo', qty: 1 }],
        })
      );
      const itemId = extractOrderItems(ord.order || ord)[0].id;

      // Kitchen transfers to Hall
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'ready_for_hall' }),
        200
      );

      // Undo BEFORE Hall confirms served -> succeeds (200) and reverts to cooking
      const m1 = wsHall.mark();
      const undoOk = assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { undo: true }),
        200
      );
      const reverted = undoOk.item || undoOk.orderItem || extractOrderItems(undoOk.order)[0];
      assert.strictEqual(reverted.status, 'cooking');
      assert.ok(!reverted.ready_at);
      await wsHall.waitForEvent('order:item_status', null, 3000, { since: m1 });

      // Re-transfer & Hall serves
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'ready_for_hall' }),
        200
      );
      assertJsonOk(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { status: 'served' }),
        200
      );

      // Undo AFTER Hall served -> rejected 409
      assertError(
        await ctx.request('PATCH', `/api/order-items/${itemId}`, { undo: true }),
        409
      );
    },
  },
  {
    id: 'T3-13',
    tier: 3,
    feature: 'F5',
    features: ['F2', 'F5', 'F7', 'F8', 'F10'],
    name: 'Customer Waiter Call + Bill Request -> Hall Partial Resolve -> POS Checkout Atomically Auto-Resolves Remaining Alerts',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '17',
          items: [{ item_id: 'com-chien', qty: 1 }],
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

      const callRes = assert2xxOk(
        await ctx.request('POST', '/api/alerts', {
          table_code: '17',
          type: 'call_waiter',
        })
      );
      assert2xxOk(
        await ctx.request('POST', '/api/alerts', {
          table_code: '17',
          type: 'request_bill',
        })
      );

      // Hall manually resolves call_waiter; request_bill stays pending
      assertJsonOk(
        await ctx.request('PATCH', `/api/alerts/${(callRes.alert || callRes).id}/resolve`),
        200
      );
      const midSess = assertJsonOk(await ctx.request('GET', '/api/tables/17/session'), 200);
      assert.strictEqual(midSess.table.status, 'payment_requested');

      const ws = await ctx.connectWs();
      const mark = ws.mark();

      // POS checkout auto-resolves remaining table alerts and frees table
      assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderObj.id}/checkout`, {
          payment_method: 'cash',
          cash_tendered: 60000,
          vat_rate: 0,
          service_rate: 0,
        })
      );

      await ws.waitForEvent('alert:resolved', null, 3000, { since: mark });
      await ws.waitForEvent('invoice:paid', null, 3000, { since: mark });
      await ws.waitForEvent('tables:updated', null, 3000, { since: mark });

      const pending = assertJsonOk(await ctx.request('GET', '/api/alerts?status=pending'), 200);
      assert.ok(!(pending.alerts || []).some((a) => String(a.table_code) === '17'));

      const endSess = assertJsonOk(await ctx.request('GET', '/api/tables/17/session'), 200);
      assert.strictEqual(endSess.table.status, 'empty');
    },
  },
  {
    id: 'T3-14',
    tier: 3,
    feature: 'F10',
    features: ['F6', 'F7', 'F10'],
    name: 'POS Checkout Unserved-Items Guard (409 UNSERVED_ITEMS -> cancel_unserved) Purges Kitchen & Hall Queues',
    async fn(ctx) {
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '18',
          items: [
            { item_id: 'com-ga', qty: 1 },
            { item_id: 'muc-nuong', qty: 1 },
            { item_id: 'banh-flan', qty: 1 },
          ],
        })
      );
      const orderObj = ord.order || ord;
      const items = extractOrderItems(orderObj);
      const comGaId = items.find((i) => i.item_id === 'com-ga').id;
      const mucId = items.find((i) => i.item_id === 'muc-nuong').id;
      const flanId = items.find((i) => i.item_id === 'banh-flan').id;

      // com-ga -> served, muc-nuong -> cooking (Kitchen), banh-flan -> ready_for_hall (Hall)
      assertJsonOk(await ctx.request('PATCH', `/api/order-items/${comGaId}`, { status: 'ready_for_hall' }), 200);
      assertJsonOk(await ctx.request('PATCH', `/api/order-items/${comGaId}`, { status: 'served' }), 200);
      assertJsonOk(await ctx.request('PATCH', `/api/order-items/${mucId}`, { status: 'cooking' }), 200);
      assertJsonOk(await ctx.request('PATCH', `/api/order-items/${flanId}`, { status: 'ready_for_hall' }), 200);

      // First checkout without unserved_action -> 409 UNSERVED_ITEMS
      const blocked = await ctx.request('POST', `/api/orders/${orderObj.id}/checkout`, {
        payment_method: 'card',
        vat_rate: 0,
        service_rate: 0,
      });
      assertError(blocked, 409, 'UNSERVED_ITEMS');

      // Retry with cancel_unserved
      const out = assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderObj.id}/checkout`, {
          payment_method: 'card',
          vat_rate: 0,
          service_rate: 0,
          unserved_action: 'cancel_unserved',
        })
      );
      const inv = out.invoice || out;
      assert.strictEqual(Number(inv.grand_total), 65000);

      const openOrders = assertJsonOk(await ctx.request('GET', '/api/orders?status=open'), 200).orders || [];
      assert.ok(!openOrders.some((o) => o.id === orderObj.id), 'Zero orphaned open orders on Kitchen/Hall');

      const closedOrd = assertJsonOk(await ctx.request('GET', `/api/orders/${orderObj.id}`), 200);
      const closedItems = extractOrderItems(closedOrd);
      assert.strictEqual(closedItems.find((i) => i.id === mucId).status, 'cancelled');
      assert.strictEqual(closedItems.find((i) => i.id === flanId).status, 'cancelled');
    },
  },
  {
    id: 'T3-15',
    tier: 3,
    feature: 'F12',
    features: ['F8', 'F9', 'F10', 'F11', 'F12'],
    name: 'Admin Settings -> Walk-In Takeaway (instant_serve) -> Discount/Service/VAT Checkout -> Day/Month/Year & .xlsx Reconciliation',
    async fn(ctx) {
      const rev0 = assertJsonOk(await ctx.request('GET', '/api/admin/revenue?period=day'), 200).kpis.revenue;
      const mRev0 = assertJsonOk(await ctx.request('GET', '/api/admin/revenue?period=month'), 200).kpis.revenue;
      const yRev0 = assertJsonOk(await ctx.request('GET', '/api/admin/revenue?period=year'), 200).kpis.revenue;

      assert2xxOk(
        await ctx.request('PUT', '/api/settings', {
          restaurant_name: 'NHÀ HÀNG HƯƠNG VIỆT PHỐ CỔ',
          default_vat_rate: '10',
          default_service_rate: '5',
        })
      );

      // Walk-in takeaway: cha-ca x2 (290,000) + instant_serve tra-chanh x1 (20,000) = 310,000
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          order_type: 'takeaway',
          items: [{ item_id: 'cha-ca', qty: 2 }],
        })
      );
      const orderId = (ord.order || ord).id;
      assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/items`, {
          items: [{ item_id: 'tra-chanh', qty: 1, instant_serve: true }],
        })
      );

      // 10% disc (31,000) -> after = 279,000; 5% service (13,950) -> 292,950; 10% VAT (29,295) -> grand_total = 322,245
      assertJsonOk(
        await ctx.request('PATCH', `/api/orders/${orderId}/pricing`, {
          discount_type: 'percent',
          discount_value: 10,
          service_rate: 5,
          vat_rate: 10,
        }),
        200
      );

      const out = assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
          payment_method: 'transfer',
          discount_type: 'percent',
          discount_value: 10,
          service_rate: 5,
          vat_rate: 10,
          unserved_action: 'serve_all',
        })
      );
      assert.strictEqual(Number((out.invoice || out).grand_total), 322245);

      const rev1 = assertJsonOk(await ctx.request('GET', '/api/admin/revenue?period=day'), 200);
      const mRev1 = assertJsonOk(await ctx.request('GET', '/api/admin/revenue?period=month'), 200);
      const yRev1 = assertJsonOk(await ctx.request('GET', '/api/admin/revenue?period=year'), 200);

      assert.strictEqual(Number(rev1.kpis.revenue), Number(rev0) + 322245);
      assert.strictEqual(Number(mRev1.kpis.revenue), Number(mRev0) + 322245);
      assert.strictEqual(Number(yRev1.kpis.revenue), Number(yRev0) + 322245);

      const xlsxRes = await ctx.request('GET', '/api/admin/revenue/export.xlsx?period=day');
      assert.strictEqual(xlsxRes.status, 200);
      const report = verifyXlsxBuffer(xlsxRes.rawBuffer, ctx.downloadDir, 'takeaway-reconcile.xlsx');
      assert.deepStrictEqual(report.sheets, EXPECTED_XLSX_SHEETS);
      assert.strictEqual(report.invoiceGrandSum, Number(rev1.kpis.revenue));
    },
  },
];

module.exports = {
  tier: 3,
  name: 'Cross-Feature Multi-Actor Pairwise Combinations (Customer <-> Kitchen <-> Hall <-> POS <-> Admin)',
  tests,
};
