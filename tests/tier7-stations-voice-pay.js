'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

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

const tests = [
  {
    id: 'T7-01',
    tier: 7,
    feature: 'F6',
    features: ['F6', 'F12'],
    name: 'Kitchen Stations CRUD, bulk assign, order.items station hydration & safe reset to hot on delete',
    async fn(ctx) {
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');

      // 1. Default 4 stations seeded
      const stRes = assert2xxOk(
        await ctx.request('GET', '/api/stations', undefined, asHeaders(mgr)),
        'list default stations'
      );
      const stIds = (stRes.items || stRes.stations || []).map((s) => s.id);
      for (const reqId of ['hot', 'drink', 'cold', 'dessert']) {
        assert.ok(stIds.includes(reqId), `Missing seeded station '${reqId}' in ${JSON.stringify(stIds)}`);
      }

      // 2. Create custom station 'grill'
      const createdSt = assert2xxOk(
        await ctx.request('POST', '/api/admin/stations', {
          id: 'grill',
          name: 'Khu Nướng Than',
          short_name: 'Nướng',
          color: '#dc2626',
          sort_order: 50,
        }, asHeaders(mgr)),
        'create custom station grill'
      );
      assert.strictEqual((createdSt.item || createdSt.station).id, 'grill');

      // 3. Assign dish 'pho-bo' -> 'grill' & 'cf-sua-da' -> 'drink'
      assert2xxOk(
        await ctx.request('POST', '/api/admin/stations/assign', {
          station_id: 'grill',
          item_ids: ['pho-bo'],
        }, asHeaders(mgr)),
        'assign pho-bo to grill'
      );
      assert2xxOk(
        await ctx.request('POST', '/api/admin/stations/assign', {
          station_id: 'drink',
          item_ids: ['cf-sua-da'],
        }, asHeaders(mgr)),
        'assign cf-sua-da to drink'
      );

      // 4. Create order and verify hydrated station_id / station_name / station_short_name
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '01',
          items: [{ item_id: 'pho-bo', qty: 1 }, { item_id: 'cf-sua-da', qty: 1 }],
        }, asHeaders(mgr)),
        'create multi-station order'
      );
      const items = helpers.extractOrderItems(ord.order || ord);
      const phoItem = items.find((i) => i.item_id === 'pho-bo');
      const cfItem = items.find((i) => i.item_id === 'cf-sua-da');
      assert.ok(phoItem && phoItem.station_id === 'grill', `Expected pho-bo station_id='grill', got ${phoItem?.station_id}`);
      assert.strictEqual(phoItem.station_short_name, 'Nướng');
      assert.ok(cfItem && cfItem.station_id === 'drink', `Expected cf-sua-da station_id='drink', got ${cfItem?.station_id}`);

      // 5. Delete custom station 'grill' -> pho-bo resets safely to 'hot'
      assert2xxOk(
        await ctx.request('DELETE', '/api/admin/stations/grill', undefined, asHeaders(mgr)),
        'delete custom station grill'
      );
      const menuRes = assert2xxOk(
        await ctx.request('GET', '/api/admin/menu', undefined, asHeaders(mgr)),
        'verify pho-bo reset to hot'
      );
      const phoDish = (menuRes.items || menuRes.menu || []).find((d) => d.id === 'pho-bo');
      assert.strictEqual(phoDish.station_id, 'hot', 'Deleting station must reset assigned dishes to hot');
    },
  },
  {
    id: 'T7-02',
    tier: 7,
    feature: 'F6',
    features: ['F6', 'F12'],
    name: 'Hands-free Voice Bump: wake-phrase/confidence/table guards, Vietnamese numeral match, AMBIGUOUS block & FEATURE_DISABLED toggle',
    async fn(ctx) {
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');

      // Seed table 05 with phở bò tái (distinct), and table 06 with TWO close phở dishes for ambiguity test
      assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '05',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        }, asHeaders(mgr)),
        'seed table 05 pho-bo'
      );
      assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '06',
          items: [{ item_id: 'pho-bo', qty: 1 }, { item_id: 'pho-chin', qty: 1 }],
        }, asHeaders(mgr)),
        'seed table 06 ambiguous pho pair'
      );

      // 1. Missing wake phrase -> matched:false NO_WAKE_PHRASE
      const noWake = assert2xxOk(
        await ctx.request('POST', '/api/kitchen/voice-bump', {
          transcript: 'bàn năm phở bò tái',
          confidence: 0.95,
        }, asHeaders(mgr)),
        'voice-bump no wake phrase'
      );
      assert.strictEqual(noWake.matched, false);
      assert.strictEqual(noWake.reason, 'NO_WAKE_PHRASE');

      // 2. Low confidence -> matched:false LOW_CONFIDENCE
      const lowConf = assert2xxOk(
        await ctx.request('POST', '/api/kitchen/voice-bump', {
          transcript: 'đáp đồ bàn năm phở bò tái',
          confidence: 0.3,
        }, asHeaders(mgr)),
        'voice-bump low confidence'
      );
      assert.strictEqual(lowConf.matched, false);
      assert.strictEqual(lowConf.reason, 'LOW_CONFIDENCE');

      // 3. Missing table number -> matched:false NO_TABLE
      const noTbl = assert2xxOk(
        await ctx.request('POST', '/api/kitchen/voice-bump', {
          transcript: 'đáp đồ phở bò tái',
          confidence: 0.95,
        }, asHeaders(mgr)),
        'voice-bump no table'
      );
      assert.strictEqual(noTbl.matched, false);
      assert.strictEqual(noTbl.reason, 'NO_TABLE');

      // 4. Ambiguous dish on table 06 ("phở bò") -> AMBIGUOUS (must NOT bump randomly!)
      const amb = assert2xxOk(
        await ctx.request('POST', '/api/kitchen/voice-bump', {
          transcript: 'đáp đồ bàn sáu phở bò',
          confidence: 0.95,
        }, asHeaders(mgr)),
        'voice-bump ambiguous'
      );
      assert.strictEqual(amb.matched, false);
      assert.strictEqual(amb.reason, 'AMBIGUOUS');
      assert.ok(Array.isArray(amb.candidates) && amb.candidates.length >= 2);

      // 5. Exact Vietnamese spoken numeral match: "Đáp đồ bàn năm phở bò tái" -> bumps table 05 to ready_for_hall
      const okBump = assert2xxOk(
        await ctx.request('POST', '/api/kitchen/voice-bump', {
          transcript: 'Đáp đồ bàn năm phở bò tái',
          confidence: 0.95,
        }, asHeaders(mgr)),
        'voice-bump valid spoken Vietnamese command'
      );
      assert.strictEqual(okBump.matched, true);
      assert.strictEqual(okBump.tableCode, '05');
      assert.strictEqual(okBump.item.status, 'ready_for_hall');

      const audit = assert2xxOk(
        await ctx.request('GET', '/api/admin/audit-logs?action=kitchen.voice_bump&limit=10', undefined, asHeaders(mgr)),
        'audit kitchen.voice_bump'
      );
      assert.ok((audit.items || []).some((l) => l.action === 'kitchen.voice_bump'));

      // 6. Toggle kds_voice_enabled = 0 -> 403 FEATURE_DISABLED
      assert2xxOk(
        await ctx.request('PATCH', '/api/admin/settings', { kds_voice_enabled: 0 }, asHeaders(mgr)),
        'disable kds_voice_enabled'
      );
      const disabledRes = await ctx.request('POST', '/api/kitchen/voice-bump', {
        transcript: 'đáp đồ bàn sáu phở bò tái',
        confidence: 0.95,
      }, asHeaders(mgr));
      assertError(disabledRes, 403, 'FEATURE_DISABLED', 'voice bump while disabled');
    },
  },
  {
    id: 'T7-03',
    tier: 7,
    feature: 'F4',
    features: ['F4', 'F12'],
    name: 'Group QR Session: strict party_size validation, 409 PARTY_FULL cap, shared update-qty, POS resize & ephemeral privacy wipe on payment',
    async fn(ctx) {
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      const qrToken = await getTableQrToken(ctx.baseUrl, mgr.cookieHeader, '03', { fresh: true });

      // 1. Strict party_size validation rejects 0, -1, 99, 999, 9999, 2.5, 'abc'
      for (const badSize of [0, -1, 99, 999, 9999, 2.5, 'abc']) {
        const res = await ctx.request('POST', '/api/qr/session/join', {
          table_code: '03',
          qr_token: qrToken,
          guest_name: 'Minh',
          party_size: badSize,
        });
        assertError(res, 400, 'INVALID_PARTY_SIZE', `reject party_size=${String(badSize)}`);
      }

      // 2. Guest 1 (Minh, party_size=2) & Guest 2 (Lan) join cleanly
      const g1 = assert2xxOk(
        await ctx.request('POST', '/api/qr/session/join', {
          table_code: '03',
          qr_token: qrToken,
          guest_name: 'Minh',
          party_size: 2,
        }),
        'guest 1 join'
      );
      assert.strictEqual(g1.joined_count, 1);
      assert.strictEqual(g1.party_size, 2);

      const g2 = assert2xxOk(
        await ctx.request('POST', '/api/qr/session/join', {
          table_code: '03',
          qr_token: qrToken,
          guest_name: 'Lan',
        }),
        'guest 2 join'
      );
      assert.strictEqual(g2.joined_count, 2);

      // 3. Guest 3 (Hùng) blocked with 409 PARTY_FULL
      const g3Denied = await ctx.request('POST', '/api/qr/session/join', {
        table_code: '03',
        qr_token: qrToken,
        guest_name: 'Hùng',
      });
      assertError(g3Denied, 409, 'PARTY_FULL', '3rd guest blocked when party_size=2');

      // 4. Guest 1 places order tagged with guest_label='Minh' & adjusts qty via /update-qty
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '03',
          qr_token: qrToken,
          guest_token: g1.guest_token,
          items: [{ item_id: 'pho-bo', qty: 1 }],
        }),
        'guest 1 order'
      );
      const orderId = (ord.order || ord).id;
      const items = helpers.extractOrderItems(ord.order || ord);
      assert.strictEqual(items[0].guest_label, 'Minh');

      const updQty = assert2xxOk(
        await ctx.request('POST', '/api/qr/session/update-qty', {
          table_code: '03',
          qr_token: qrToken,
          guest_token: g2.guest_token,
          order_item_id: items[0].id,
          delta: 1,
        }),
        'guest 2 bumps shared item qty'
      );
      assert.strictEqual((updQty.item || updQty.updatedItem).qty, 2);

      // 5. POS expands party_size to 3 -> Guest 3 joins cleanly
      assert2xxOk(
        await ctx.request('PATCH', '/api/pos/tables/03/party-size', { party_size: 3 }, asHeaders(mgr)),
        'POS resize party_size to 3'
      );
      const g3Ok = assert2xxOk(
        await ctx.request('POST', '/api/qr/session/join', {
          table_code: '03',
          qr_token: qrToken,
          guest_name: 'Hùng',
        }),
        'guest 3 join after resize'
      );
      assert.strictEqual(g3Ok.joined_count, 3);

      // 6. Checkout order -> verify ephemeral privacy wipe (table_guest_sessions = 0, guest_label = NULL)
      assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
          payment_method: 'cash',
          amount_received: 500000,
          unserved_action: 'serve_all',
        }, asHeaders(mgr)),
        'checkout group order'
      );

      if (fs.existsSync(ctx.dbPath)) {
        const rawDb = new DatabaseSync(ctx.dbPath);
        try {
          const sessCnt = rawDb.prepare("SELECT COUNT(*) AS c FROM table_guest_sessions WHERE table_code = '03'").get().c;
          const labelledCnt = rawDb.prepare('SELECT COUNT(*) AS c FROM order_items WHERE order_id = ? AND guest_label IS NOT NULL').get(orderId).c;
          assert.strictEqual(sessCnt, 0, 'Expected table_guest_sessions wiped to 0 after checkout');
          assert.strictEqual(labelledCnt, 0, 'Expected order_items.guest_label wiped to NULL after checkout');
        } finally {
          rawDb.close();
        }
      }
    },
  },
  {
    id: 'T7-04',
    tier: 7,
    feature: 'F10',
    features: ['F10', 'F12'],
    name: 'Pay-at-Table VietQR Split: pending_verify never auto-pays, webhook fails closed 503, partial/full verify TTS & guest wipe',
    async fn(ctx) {
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      const qrToken = await getTableQrToken(ctx.baseUrl, mgr.cookieHeader, '04', { fresh: true });

      // Join guest session to verify wipe on full VietQR verify too
      const g1 = assert2xxOk(
        await ctx.request('POST', '/api/qr/session/join', {
          table_code: '04',
          qr_token: qrToken,
          guest_name: 'An',
          party_size: 2,
        }),
        'guest join table 04'
      );

      // Order 2x pho-bo = 130,000 (+ any VAT/service)
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '04',
          qr_token: qrToken,
          guest_token: g1.guest_token,
          items: [{ item_id: 'pho-bo', qty: 2 }],
        }),
        'order table 04'
      );
      const orderObj = ord.order || ord;
      const grandTotal = Number(helpers.extractOrderTotals(orderObj).grand_total);
      const part1Amt = Math.floor(grandTotal / 2);
      const part2Amt = grandTotal - part1Amt;

      // 1. Guest claims equal split part 1 -> pending_verify (NOT paid!)
      const c1 = assert2xxOk(
        await ctx.request('POST', '/api/qr/pay-claim', {
          table_code: '04',
          qr_token: qrToken,
          split_mode: 'equal',
          amount: part1Amt,
          part_label: 'Phần 1/2',
        }),
        'guest claim part 1'
      );
      assert.strictEqual(c1.payment.status, 'pending_verify');
      assert.ok(/^HVB04[0-9A-F]{6}$/.test(c1.transfer_ref), `Expected HVB04<6HEX> transfer_ref, got '${c1.transfer_ref}'`);

      const billBefore = assert2xxOk(
        await ctx.request('GET', `/api/qr/bill?ban=04&t=${encodeURIComponent(qrToken)}`),
        'bill remains unpaid while pending_verify'
      );
      assert.strictEqual(billBefore.remaining, grandTotal, 'Pending claim MUST NOT mark order paid');

      // 2. Webhook without HV_VIETQR_WEBHOOK_SECRET fails closed 503 WEBHOOK_NOT_CONFIGURED
      const whRes = await ctx.request('POST', '/api/webhooks/vietqr', {
        transfer_ref: c1.transfer_ref,
        amount: part1Amt,
      });
      assertError(whRes, 503, 'WEBHOOK_NOT_CONFIGURED', 'webhook must fail closed without secret');

      // 3. POS verifies part 1 -> speak_text announces remaining amount ("Còn thiếu")
      const v1 = assert2xxOk(
        await ctx.request('POST', `/api/pos/qr-payments/${c1.payment.id}/verify`, {}, asHeaders(mgr)),
        'verify part 1'
      );
      assert.strictEqual(v1.remaining, part2Amt);
      assert.ok(String(v1.speak_text || '').includes('Còn thiếu'), `Expected partial speak_text to include 'Còn thiếu', got '${v1.speak_text}'`);

      // 4. Guest claims part 2 & POS verifies -> auto-closes order, creates invoice, wipes guest sessions
      const c2 = assert2xxOk(
        await ctx.request('POST', '/api/qr/pay-claim', {
          table_code: '04',
          qr_token: qrToken,
          split_mode: 'equal',
          amount: part2Amt,
          part_label: 'Phần 2/2',
        }),
        'guest claim part 2'
      );
      const v2 = assert2xxOk(
        await ctx.request('POST', `/api/pos/qr-payments/${c2.payment.id}/verify`, {}, asHeaders(mgr)),
        'verify part 2 (full)'
      );
      assert.strictEqual(v2.remaining, 0);
      assert.ok(v2.invoice && v2.invoice.id, 'Full VietQR verify must issue invoice');
      assert.ok(String(v2.speak_text || '').includes('đã thanh toán đủ'), `Expected full speak_text, got '${v2.speak_text}'`);

      if (fs.existsSync(ctx.dbPath)) {
        const rawDb = new DatabaseSync(ctx.dbPath);
        try {
          const sessCnt = rawDb.prepare("SELECT COUNT(*) AS c FROM table_guest_sessions WHERE table_code = '04'").get().c;
          assert.strictEqual(sessCnt, 0, 'Expected table_guest_sessions wiped after full QR payment verify');
        } finally {
          rawDb.close();
        }
      }
    },
  },
  {
    id: 'T7-05',
    tier: 7,
    feature: 'F12',
    features: ['F10', 'F12'],
    name: 'Admin feature toggles & Thank-You templates reflect on /api/settings/public and /api/qr/bill; disabling pay_at_table blocks pay-claim 403',
    async fn(ctx) {
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      const qrToken = await getTableQrToken(ctx.baseUrl, mgr.cookieHeader, '07', { fresh: true });

      assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '07',
          items: [{ item_id: 'tra-chanh', qty: 1 }],
        }, asHeaders(mgr)),
        'seed order table 07'
      );

      assert2xxOk(
        await ctx.request('PATCH', '/api/admin/settings', {
          thank_you_template: 'tri_an_voucher',
          thank_you_voucher_code: 'CAMON2026',
          thank_you_show_voucher: 1,
          pay_at_table_enabled: 0,
        }, asHeaders(mgr)),
        'update thank-you template & disable pay_at_table'
      );

      const pubCfg = assert2xxOk(await ctx.request('GET', '/api/settings/public'), 'public settings');
      const sObj = pubCfg.settings || pubCfg;
      assert.strictEqual(sObj.pay_at_table_enabled, 0);
      assert.strictEqual(sObj.thank_you_template, 'tri_an_voucher');

      const bill = assert2xxOk(
        await ctx.request('GET', `/api/qr/bill?ban=07&t=${encodeURIComponent(qrToken)}`),
        'qr bill reflects thank_you config'
      );
      assert.strictEqual(bill.thank_you.template, 'tri_an_voucher');
      assert.strictEqual(bill.thank_you.voucher_code, 'CAMON2026');

      const blockedClaim = await ctx.request('POST', '/api/qr/pay-claim', {
        table_code: '07',
        qr_token: qrToken,
        split_mode: 'full',
      });
      assertError(blockedClaim, 403, 'FEATURE_DISABLED', 'pay-claim blocked when pay_at_table_enabled=0');
    },
  },
  {
    id: 'T7-06',
    tier: 7,
    feature: 'F6',
    features: ['F4', 'F6', 'F10', 'F12'],
    name: 'UI verification: KDS stations/voice/collapsed/dense, POS dlg-qr-payments, Admin features tab & /order group-join-sheet on 390x844',
    async fn(ctx) {
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      const qrToken08 = await getTableQrToken(ctx.baseUrl, mgr.cookieHeader, '08', { fresh: true });

      // Seed table 09 with 6 distinct items (triggers .is-dense on KDS) + 1 ready drink (triggers #kds-collapsed-strip when filtering hot/drink)
      const denseOrd = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '09',
          items: [
            { item_id: 'pho-bo', qty: 1 },
            { item_id: 'pho-chin', qty: 1 },
            { item_id: 'bun-cha', qty: 1 },
            { item_id: 'com-tam', qty: 1 },
            { item_id: 'banh-mi', qty: 1 },
            { item_id: 'banh-xeo', qty: 1 },
            { item_id: 'tra-chanh', qty: 1 },
          ],
        }, asHeaders(mgr)),
        'seed dense 7-item order table 09'
      );
      const dItems = helpers.extractOrderItems(denseOrd.order || denseOrd);
      const drinkIt = dItems.find((i) => i.item_id === 'tra-chanh');
      if (drinkIt) {
        assert2xxOk(
          await ctx.request('PATCH', `/api/order-items/${drinkIt.id}`, { status: 'ready_for_hall' }, asHeaders(mgr)),
          'mark drink ready for collapsed strip check'
        );
      }

      // 1. /kitchen: #kds-stations, #kds-voice-btn, .is-dense, #kds-collapsed-strip on ?station=drink
      const { page: kPage, monitor: kMon } = await ctx.newPage({ width: 1440, height: 900, anonymous: true });
      await kPage.setCookie({ name: mgr.cookieName, value: mgr.token, url: ctx.baseUrl, httpOnly: true, sameSite: 'Lax' });
      await kPage.goto(`${ctx.baseUrl}/kitchen`, { waitUntil: 'networkidle0', timeout: 15000 });
      await kPage.waitForSelector('#kds-stations', { timeout: 6000 });
      await kPage.waitForSelector('#kds-voice-btn', { timeout: 6000 });
      await sleep(250);
      const kInfo = await kPage.evaluate(() => ({
        stationBtns: document.querySelectorAll('#kds-stations button').length,
        hasVoiceBtn: Boolean(document.getElementById('kds-voice-btn')),
        denseCount: document.querySelectorAll('.kds-ticket.is-dense').length,
      }));
      assert.ok(kInfo.stationBtns >= 4, `Expected >=4 station buttons, got ${kInfo.stationBtns}`);
      assert.strictEqual(kInfo.hasVoiceBtn, true);
      assert.ok(kInfo.denseCount >= 1, 'Expected at least 1 .is-dense ticket for 7-item table 09');

      // Switch to drink station -> table 09's drink is ready_for_hall while hot dishes remain pending -> #kds-collapsed-strip visible!
      await kPage.goto(`${ctx.baseUrl}/kitchen?station=drink`, { waitUntil: 'networkidle0', timeout: 15000 });
      await sleep(300);
      const collapsedOk = await kPage.evaluate(() => {
        const s = document.getElementById('kds-collapsed-strip');
        return Boolean(s && !s.hidden && (s.textContent || '').includes('09'));
      });
      assert.strictEqual(collapsedOk, true, 'Expected #kds-collapsed-strip showing table 09 on ?station=drink');
      kMon.assertClean('/kitchen Wave-7');
      await kPage.close();

      // 2. /pos: #btn-open-qr-payments & dlg-qr-payments at 1440x900 and 390x844
      for (const [w, h, isMobile] of [[1440, 900, false], [390, 844, true]]) {
        const { page: pPage, monitor: pMon } = await ctx.newPage({ width: w, height: h, isMobile, anonymous: true });
        await pPage.setCookie({ name: mgr.cookieName, value: mgr.token, url: ctx.baseUrl, httpOnly: true, sameSite: 'Lax' });
        await pPage.goto(`${ctx.baseUrl}/pos`, { waitUntil: 'networkidle0', timeout: 15000 });
        await pPage.waitForSelector('#btn-open-qr-payments', { timeout: 6000 });
        await pPage.evaluate(() => document.getElementById('btn-open-qr-payments')?.click());
        await pPage.waitForFunction(() => Boolean(document.getElementById('dlg-qr-payments')?.open), { timeout: 5000 });
        await sleep(200);
        const pMetrics = await pPage.evaluate(() => {
          const d = document.getElementById('dlg-qr-payments');
          const r = d.getBoundingClientRect();
          return { dlgRight: r.right, vw: window.innerWidth, scrollW: d.scrollWidth, clientW: d.clientWidth };
        });
        assert.ok(pMetrics.dlgRight <= pMetrics.vw + 2, `dlg-qr-payments overflowed at ${w}x${h}`);
        pMon.assertClean(`/pos qr-payments ${w}x${h}`);
        await pPage.close();
      }

      // 3. /admin: #tab-btn-features & #panel-features
      const { page: aPage, monitor: aMon } = await ctx.newPage({ width: 1440, height: 900, anonymous: true });
      await aPage.setCookie({ name: mgr.cookieName, value: mgr.token, url: ctx.baseUrl, httpOnly: true, sameSite: 'Lax' });
      await aPage.goto(`${ctx.baseUrl}/admin`, { waitUntil: 'networkidle0', timeout: 15000 });
      await aPage.waitForSelector('#tab-btn-features', { timeout: 6000 });
      await aPage.click('#tab-btn-features');
      await sleep(250);
      const featOk = await aPage.evaluate(() => {
        const panel = document.getElementById('panel-features');
        return Boolean(panel && !panel.hidden && (panel.textContent || '').includes('Bếp nóng'));
      });
      assert.strictEqual(featOk, true, 'Expected visible #panel-features with station list');
      aMon.assertClean('/admin features tab');
      await aPage.close();

      // 4. /order?ban=08&t=... on 390x844: #group-join-sheet renders cleanly zero overflow
      const { page: oPage, monitor: oMon } = await ctx.newPage({ width: 390, height: 844, isMobile: true, anonymous: true });
      await oPage.goto(`${ctx.baseUrl}/order?ban=08&t=${encodeURIComponent(qrToken08)}`, { waitUntil: 'networkidle0', timeout: 15000 });
      await oPage.waitForSelector('#group-join-sheet', { timeout: 6000 });
      await sleep(250);
      const oMetrics = await oPage.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
        hasSheet: Boolean(document.getElementById('group-join-sheet')),
      }));
      assert.strictEqual(oMetrics.hasSheet, true);
      assert.ok(oMetrics.scrollW <= oMetrics.clientW + 1, `/order overflowed at 390x844: ${oMetrics.scrollW} > ${oMetrics.clientW}`);
      oMon.assertClean('/order 390x844 group-join-sheet');
      await oPage.close();
    },
  },
];

module.exports = {
  tier: 7,
  name: 'Kitchen Stations, Voice Bump, Group QR & VietQR Split Pay-at-Table',
  tests,
};
