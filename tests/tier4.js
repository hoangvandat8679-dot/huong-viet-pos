'use strict';

const assert = require('node:assert/strict');

const {
  ALL_38_WEBPS,
  CANONICAL_12_VIEWPORTS,
  EXPECTED_XLSX_SHEETS,
  sleep,
  fold,
  foldAlnum,
  parseVndInt,
  asBool,
  assertJsonOk,
  extractOrderItems,
  extractOrderTotals,
  calcExpectedTotals,
  decodeQrFromCard,
  decodeQrFromPngFile,
  verifyXlsxFile,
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
} = require('./helpers.js');

/**
 * Helper to transfer all pending/cooking items for a table on /kitchen via UI clicks.
 */
async function transferTableItemsOnKitchenUi(kitchenPage, ctx, tableCode) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const sess = assertJsonOk(
      await ctx.request('GET', `/api/tables/${encodeURIComponent(tableCode)}/session`),
      200
    );
    const items = extractOrderItems(sess.order);
    const needKitchen = items.filter(
      (i) => i.status === 'pending' || i.status === 'cooking'
    );
    if (needKitchen.length === 0) return;

    await clickByText(
      kitchenPage,
      [
        'Chuyển qua Hall',
        'Ra hết phiếu',
        'Ra hết',
        'Chuyển Hall',
        'Ra món',
        'Hoàn tất món',
      ],
      { containerAnchors: [String(tableCode)] }
    );
    await sleep(300);
  }
  const finalSess = assertJsonOk(
    await ctx.request('GET', `/api/tables/${encodeURIComponent(tableCode)}/session`),
    200
  );
  const stuck = extractOrderItems(finalSess.order).filter(
    (i) => i.status === 'pending' || i.status === 'cooking'
  );
  assert.strictEqual(
    stuck.length,
    0,
    `Expected all items on table ${tableCode} to transfer to ready_for_hall via Kitchen UI`
  );
}

/**
 * Helper to confirm delivery of all ready_for_hall items for a table on /hall via UI clicks.
 */
async function serveTableItemsOnHallUi(hallPage, ctx, tableCode) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const sess = assertJsonOk(
      await ctx.request('GET', `/api/tables/${encodeURIComponent(tableCode)}/session`),
      200
    );
    const items = extractOrderItems(sess.order);
    const needHall = items.filter((i) => i.status === 'ready_for_hall');
    if (needHall.length === 0) return;

    await clickByText(
      hallPage,
      [
        'Đáp tất cả',
        'Xác nhận đã đáp món cho khách',
        'Xác nhận đã đáp món',
        'Đã đáp món',
        'Đáp món',
        'Đã phục vụ',
      ],
      { containerAnchors: [String(tableCode)] }
    );
    await sleep(300);
  }
  const finalSess = assertJsonOk(
    await ctx.request('GET', `/api/tables/${encodeURIComponent(tableCode)}/session`),
    200
  );
  const stuck = extractOrderItems(finalSess.order).filter(
    (i) => i.status === 'ready_for_hall'
  );
  assert.strictEqual(
    stuck.length,
    0,
    `Expected all items on table ${tableCode} to be marked served via Hall UI`
  );
}

const tests = [
  // =========================================================================
  // T4-01: Full 5-Screen Live Restaurant Lifecycle
  // =========================================================================
  {
    id: 'T4-01',
    tier: 4,
    feature: 'F1',
    features: ['F1', 'F2', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'],
    name: 'Complete 5-Screen Live Restaurant Lifecycle (Admin QR -> Customer QR Order/Alert -> Kitchen -> Hall -> POS Edit/Discount/Cash/Print -> Admin Live Revenue & .xlsx Audit)',
    timeoutMs: 120000,
    async fn(ctx) {
      const bCtx = await ctx.createBrowserContext();

      const { page: adminPage, monitor: adminMon } = await ctx.newPage({
        context: bCtx,
        width: 1440,
        height: 900,
      });
      const { page: kitchenPage, monitor: kitchenMon } = await ctx.newPage({
        context: bCtx,
        width: 1440,
        height: 900,
      });
      const { page: hallPage, monitor: hallMon } = await ctx.newPage({
        context: bCtx,
        width: 1440,
        height: 900,
      });
      const { page: posPage, monitor: posMon } = await ctx.newPage({
        context: bCtx,
        width: 1440,
        height: 900,
      });

      await Promise.all([
        adminPage.goto(`${ctx.baseUrl}/admin`, { waitUntil: 'networkidle0', timeout: 15000 }),
        kitchenPage.goto(`${ctx.baseUrl}/kitchen`, { waitUntil: 'networkidle0', timeout: 15000 }),
        hallPage.goto(`${ctx.baseUrl}/hall`, { waitUntil: 'networkidle0', timeout: 15000 }),
        posPage.goto(`${ctx.baseUrl}/pos`, { waitUntil: 'networkidle0', timeout: 15000 }),
      ]);

      // 1. Snapshot baseline today revenue & check Admin revenue tab
      const baseRevBody = assertJsonOk(
        await ctx.request('GET', '/api/admin/revenue?period=day'),
        200
      );
      const baselineRevenue = Number(baseRevBody.kpis.revenue);
      const baselineInvoices = Number(baseRevBody.kpis.invoiceCount);

      await ensureAdminTab(adminPage, 'revenue');
      await waitForText(adminPage, [
        baselineRevenue.toLocaleString('vi-VN'),
        String(baselineRevenue),
      ], { mode: 'any' });

      // 2. Admin: configure Base URL to isolated server & add Table 25
      await ensureAdminTab(adminPage, 'tables');
      await fillField(
        adminPage,
        {
          labels: ['Base URL', 'Địa chỉ máy chủ', 'URL gốc', 'Địa chỉ mạng', 'URL'],
          names: ['qr_base_url', 'baseUrl', 'base_url'],
        },
        ctx.baseUrl
      );
      await clickByText(adminPage, ['Lưu cấu hình', 'Lưu địa chỉ', 'Cập nhật URL', 'Lưu URL', 'Lưu']);
      await sleep(250);

      await openFormIfCollapsed(
        adminPage,
        ['Thêm bàn mới', '+ Thêm bàn', 'Thêm bàn'],
        { labels: ['Mã bàn', 'Số bàn'], names: ['code'] }
      );
      await fillField(adminPage, { labels: ['Mã bàn', 'Số bàn'], names: ['code'] }, '25');
      try {
        await fillField(
          adminPage,
          { labels: ['Tên bàn', 'Tên hiển thị'], names: ['name'] },
          'Bàn 25',
          { timeout: 1500 }
        );
      } catch {}
      await fillField(adminPage, { labels: ['Khu vực'], names: ['zone'] }, 'Sân vườn');
      await fillField(adminPage, { labels: ['Số ghế', 'Số chỗ'], names: ['seats'] }, '6');
      await clickByText(adminPage, ['Tạo bàn', 'Lưu bàn', 'Thêm bàn', 'Xác nhận', 'Lưu']);

      await waitForText(adminPage, ['25', 'Sân vườn']);
      // POS floor grid receives new Bàn 25 via WebSocket without reload!
      await waitForText(posPage, ['25']);

      // 3. Real pixel jsQR decode of rendered QR card for Table 25
      const qrUrl = await decodeQrFromCard(adminPage, ['25']);
      assert.ok(
        qrUrl.startsWith(ctx.baseUrl),
        `Expected QR URL to start with ${ctx.baseUrl}, got ${qrUrl}`
      );
      assert.ok(/(?:\?|&)ban=25\b/.test(qrUrl), `Expected ban=25 in QR URL, got ${qrUrl}`);

      // 4. Customer opens decoded QR URL, places multi-dish order with XML-special note & calls waiter
      const custCtx = await ctx.createBrowserContext();
      const { page: customerPage, monitor: custMon } = await ctx.newPage({
        context: custCtx,
        width: 1280,
        height: 800,
      });
      await customerPage.goto(qrUrl, { waitUntil: 'networkidle0', timeout: 15000 });

      await customerPage.waitForFunction(
        () =>
          document.getElementById('order-view')?.hidden === false &&
          document.getElementById('ov-table-no')?.textContent?.trim() === '25',
        { timeout: 6000 }
      );
      assert.strictEqual(await customerPage.$eval('#ov-picker', (el) => el.hidden), true);

      await customerPage.evaluate(() => {
        const g = document.getElementById('ov-grid');
        g.querySelector('article.ov-card[data-id="bun-cha"] [data-act="+"]').click();
        g.querySelector('article.ov-card[data-id="bun-cha"] [data-act="+"]').click();
        g.querySelector('article.ov-card[data-id="cf-trung"] [data-act="+"]').click();
        const note = document.getElementById('ov-note');
        note.value = 'Ít bún, không hành & ớt <VIP>';
        note.dispatchEvent(new Event('input', { bubbles: true }));
      });
      assert.strictEqual(
        parseVndInt(await customerPage.$eval('#ov-total', (el) => el.textContent)),
        155000
      );

      await customerPage.$eval('#ov-send', (el) => el.click());
      await customerPage.waitForSelector('#ov-round-list .round-card', { timeout: 6000 });
      assert.strictEqual(
        parseVndInt(await customerPage.$eval('#ov-bill', (el) => el.textContent)),
        155000
      );

      await customerPage.$eval('#ov-call', (el) => el.click());

      // 5. Kitchen KDS (/kitchen) receives live WS ticket & transfers to Hall
      await waitForText(kitchenPage, ['25', 'Bún chả Hà Nội', 'Cà phê trứng', 'không hành']);
      assert.strictEqual(await kitchenPage.$('vip'), null, 'Customer <VIP> note must be HTML-escaped');
      assert.strictEqual(await customerPage.$('vip'), null, 'Customer <VIP> note must be HTML-escaped');

      await transferTableItemsOnKitchenUi(kitchenPage, ctx, '25');

      // Customer sees Chờ mang ra live without reload
      await waitForText(customerPage, ['Chờ mang ra', 'Sẵn sàng'], {
        selector: '#ov-round-list',
        mode: 'any',
      });

      // 6. Hall (/hall) displays full context + waiter alert, resolves alert & confirms served
      await waitForText(hallPage, ['25', 'Sân vườn', 'Bún chả Hà Nội', 'Cà phê trứng', 'không hành']);
      await clickByText(
        hallPage,
        ['Đã hỗ trợ', 'Xong', 'Đã xử lý', 'Giải quyết'],
        { containerAnchors: ['25'] }
      );
      await serveTableItemsOnHallUi(hallPage, ctx, '25');

      // 7. Customer sees Đã phục vụ (.st-3) live & requests bill
      await waitForText(customerPage, ['Đã phục vụ'], { selector: '#ov-round-list' });
      const activeSteps = await customerPage.$$eval(
        '#ov-round-list .round-card .rc-steps i.on',
        (els) => els.length
      );
      assert.ok(activeSteps >= 4, `Expected all 4 .rc-steps progress bars active, got ${activeSteps}`);

      await customerPage.$eval('#ov-pay', (el) => el.click());
      // Use POS status chip "Chờ TT" so Bàn 25 is visible immediately even with floor pagination
      await posPage.click('#pos-status-chips [data-status="payment_requested"]');
      await sleep(200);
      await waitForText(posPage, ['25', 'Chờ TT'], { selector: '#pos-floor-grid' });

      // 8. POS (/pos) edits bill (+ Phở gà ta, Cà phê trứng +1, 10% discount), Cash checkout & @media print
      await clickByText(posPage, ['Bàn 25', '25'], { containerAnchors: ['pos-floor-grid'] }).catch(() =>
        clickByText(posPage, ['Bàn 25', '25'])
      );
      await waitForText(posPage, ['Bún chả Hà Nội', 'Cà phê trứng']);

      await addDishInPosUi(posPage, 'Phở gà ta');
      await waitForText(posPage, ['Phở gà ta']);

      await clickByText(posPage, ['+'], { containerAnchors: ['Cà phê trứng'] });
      await sleep(300);

      await applyPosDiscountInUi(posPage, { type: 'percent', value: 10 });
      await sleep(350);

      const sess25 = assertJsonOk(await ctx.request('GET', '/api/tables/25/session'), 200);
      const t25 = extractOrderTotals(sess25.order);
      assert.strictEqual(t25.subtotal, 260000, 'Expected subtotal = 110k + 90k + 60k = 260,000');

      const expected = calcExpectedTotals(260000, {
        discountType: t25.discount_value === 10 ? 'percent' : t25.discount_type,
        discountValue: t25.discount_value || 10,
        vatRate: t25.vat_rate,
        serviceRate: t25.service_rate,
      });

      // Cash payment (500,000 VND tendered) supporting both inline & collapsed checkout modals
      await checkoutInPosUi(posPage, posMon, {
        method: 'cash',
        cashTendered: 500000,
        unservedAction: 'serve_all',
      });

      await waitForText(posPage, ['HƯƠNG VIỆT', 'Bún chả Hà Nội', 'Cà phê trứng', 'Phở gà ta']);

      await clickByText(posPage, ['In hoá đơn', 'In hóa đơn', 'Xuất / In', 'In']);
      const printCalls = await posPage.evaluate(() => window.__hvPrintCount);
      assert.ok(printCalls >= 1, 'Expected window.print() to be invoked on invoice print');

      await posPage.emulateMediaType('print');
      const receiptVis = await posPage.evaluate(() => {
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
          return r.width > 120 && r.height > 80;
        };
        return [...document.querySelectorAll('#invoice-print-area, .receipt, .invoice-print, [data-print="receipt"], article, section, dialog[open], div')].some(
          (el) => isVis(el) && f(el.innerText || el.textContent || '').includes('huong viet')
        );
      });
      assert.strictEqual(receiptVis, true, 'Invoice receipt must be visible in @media print');
      await posPage.emulateMediaType('screen');

      await confirmModalIfOpen(posPage, ['Đóng', 'Hoàn tất', 'Xong', '✕']);
      const afterSess25 = assertJsonOk(await ctx.request('GET', '/api/tables/25/session'), 200);
      assert.strictEqual(afterSess25.table.status, 'empty');
      assert.strictEqual(afterSess25.order, null);

      // 9. Admin live revenue increment & 4-sheet .xlsx download verification
      const afterRevBody = assertJsonOk(
        await ctx.request('GET', '/api/admin/revenue?period=day'),
        200
      );
      const actualPaidGrand = Number(afterRevBody.kpis.revenue) - baselineRevenue;
      assert.strictEqual(
        actualPaidGrand,
        expected.grandTotal,
        `Revenue increment (${actualPaidGrand}) must match calcExpectedTotals (${expected.grandTotal})`
      );

      await ensureAdminTab(adminPage, 'revenue');
      try {
        await clickByText(adminPage, ['Theo Ngày', 'Hôm nay'], { timeout: 1500 });
      } catch {}

      const expectedNewRev = baselineRevenue + expected.grandTotal;
      await waitForText(
        adminPage,
        [expectedNewRev.toLocaleString('vi-VN'), String(expectedNewRev)],
        { mode: 'any' }
      );

      const xlsxPath = await captureDownload(
        ctx.downloadDir,
        () => clickByText(adminPage, ['Xuất file Excel', 'Xuất Excel', 'Tải Excel', '.xlsx']),
        (f) => f.toLowerCase().endsWith('.xlsx')
      );
      const report = verifyXlsxFile(xlsxPath);
      assert.deepStrictEqual(report.sheets, EXPECTED_XLSX_SHEETS);
      assert.strictEqual(report.invoiceRowCount, baselineInvoices + 1);
      assert.strictEqual(report.invoiceGrandSum, expectedNewRev);

      adminMon.assertClean('T4-01 adminPage');
      kitchenMon.assertClean('T4-01 kitchenPage');
      hallMon.assertClean('T4-01 hallPage');
      posMon.assertClean('T4-01 posPage');
      custMon.assertClean('T4-01 customerPage');
    },
  },

  // =========================================================================
  // T4-02: Responsive 12-Viewport v5 Regression & 38-WebP Asset Integrity
  // =========================================================================
  {
    id: 'T4-02',
    tier: 4,
    feature: 'F3',
    features: ['F1', 'F3', 'F4'],
    name: 'Responsive 12-Viewport (320x568..2560x1440) v5 Layout Regression, 38-WebP Asset Integrity, networkidle0 & Live Booking',
    timeoutMs: 120000,
    async fn(ctx) {
      // 1. Raw HTML build.py contract, favicon 204, and all 38 WebP assets check
      const rawHtml = await ctx.request('GET', '/');
      assert.strictEqual(rawHtml.status, 200);
      assert.match(rawHtml.text, /<link[^>]+href=["']style\.css["'][^>]*>/i);
      const extScripts = [...rawHtml.text.matchAll(/<script[^>]+src=["']([^"']+)["'][^>]*>/gi)].map(
        (m) => m[1]
      );
      assert.deepStrictEqual(extScripts, ['app.js']);

      const fav = await ctx.request('GET', '/favicon.ico');
      assert.strictEqual(fav.status, 204);

      for (const webpPath of ALL_38_WEBPS) {
        const res = await ctx.request('GET', webpPath);
        assert.strictEqual(res.status, 200, `Missing WebP asset ${webpPath}`);
        assert.match(String(res.headers['content-type'] || ''), /image\/webp/i);
        assert.strictEqual(res.rawBuffer.subarray(0, 4).toString('ascii'), 'RIFF');
        assert.strictEqual(res.rawBuffer.subarray(8, 12).toString('ascii'), 'WEBP');
      }

      // 2. Verify networkidle0 on /
      const { page: idlePage, monitor: idleMon } = await ctx.newPage({ width: 1440, height: 900 });
      await idlePage.goto(`${ctx.baseUrl}/`, { waitUntil: 'networkidle0', timeout: 12000 });
      idleMon.assertClean('networkidle0 /');
      await idlePage.close();

      // 3. Port 100% of audit_v5.js geometry invariants across all 12 canonical viewports
      const ov = (a, b) => {
        if (!a || !b) return 0;
        const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
        const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        return (
          Math.round(
            ((x * y) / Math.max(1, Math.min(a.width * a.height, b.width * b.height))) * 100
          ) / 100
        );
      };

      for (const [w, h, mob] of CANONICAL_12_VIEWPORTS) {
        const tag = `${w}x${h}`;
        const vCtx = await ctx.createBrowserContext();
        const { page, monitor } = await ctx.newPage({
          context: vCtx,
          width: w,
          height: h,
          isMobile: mob,
        });

        await page.goto(`${ctx.baseUrl}/`, { waitUntil: 'load', timeout: 15000 });
        await page.evaluate(() => document.fonts && document.fonts.ready);
        await sleep(220);

        const heroA = await page.evaluate(() => {
          const r = (el) => (el ? el.getBoundingClientRect().toJSON() : null);
          const bar = document.querySelector('.mobile-bar');
          const barVis = Boolean(bar && getComputedStyle(bar).display !== 'none');
          const nav = document.querySelector('.main-nav');
          const navVis = Boolean(nav && getComputedStyle(nav).display !== 'none');
          return {
            sw: document.documentElement.scrollWidth,
            vw: innerWidth,
            tray: r(document.getElementById('hero-tray')),
            ha: r(document.getElementById('hero-a')),
            barVis,
            navVis,
            barLinesMax: barVis
              ? Math.max(
                  0,
                  ...[...bar.querySelectorAll('a')].map((a) =>
                    Math.round(a.getBoundingClientRect().height)
                  )
                )
              : 0,
          };
        });

        assert.ok(heroA.sw <= heroA.vw, `[${tag}] Horizontal overflow: ${heroA.sw} > ${heroA.vw}`);
        assert.strictEqual(heroA.navVis || heroA.barVis, true, `[${tag}] Missing navigation`);
        assert.ok(heroA.barLinesMax <= 52, `[${tag}] .mobile-bar wrapped (${heroA.barLinesMax}px)`);
        assert.ok(ov(heroA.ha, heroA.tray) <= 0.02, `[${tag}] Hero A overlaps tray`);

        // Hero B (0.6 scroll)
        await page.evaluate(() => {
          const hero = document.getElementById('hero');
          scrollTo({ top: Math.round((hero.offsetHeight - innerHeight) * 0.6), behavior: 'instant' });
        });
        await sleep(180);
        const heroB = await page.evaluate(() => ({
          show: document.getElementById('hero-b').classList.contains('show'),
          hbText: document.querySelector('#hero-b h2')?.getBoundingClientRect().toJSON(),
          imgs: [...document.querySelectorAll('#hero-tray img')].map((i) =>
            i.getBoundingClientRect().toJSON()
          ),
        }));
        assert.strictEqual(heroB.show, true, `[${tag}] #hero-b.show expected at 0.6 scroll`);
        const maxHeroBOv = Math.max(0, ...heroB.imgs.map((i) => ov(heroB.hbText, i)));
        assert.ok(maxHeroBOv <= 0.02, `[${tag}] Hero B overlaps tray (${maxHeroBOv})`);

        // Dishes section
        await page.evaluate(() => {
          const d = document.getElementById('dishes');
          scrollTo({ top: d.offsetTop + 10, behavior: 'instant' });
        });
        await sleep(180);
        const dish0 = await page.evaluate(() => {
          const r = (el) => (el ? el.getBoundingClientRect().toJSON() : null);
          const bar = document.querySelector('.mobile-bar');
          const barR = bar && getComputedStyle(bar).display !== 'none' ? r(bar) : null;
          return {
            plate: r(document.querySelector('.plate img')),
            copy: r(document.getElementById('dish-copy')),
            hdr: r(document.getElementById('header')),
            barR,
          };
        });
        assert.ok(ov(dish0.copy, dish0.plate) <= 0.02, `[${tag}] Dish copy overlaps plate`);
        assert.ok(dish0.copy.top >= dish0.hdr.bottom - 1, `[${tag}] Dish copy under header`);
        if (dish0.barR) {
          assert.ok(dish0.copy.bottom <= dish0.barR.top + 1, `[${tag}] Dish copy over mobile-bar`);
        }

        // Evening night transition
        await page.evaluate(() => {
          const e = document.getElementById('evening');
          scrollTo({
            top: e.offsetTop + Math.round((e.offsetHeight - innerHeight) * 0.35),
            behavior: 'instant',
          });
        });
        await sleep(180);
        const eve = await page.evaluate(() => ({
          night: document.body.classList.contains('night'),
          h2: document.querySelector('#eve-a h2')?.getBoundingClientRect().toJSON(),
          hdr: document.getElementById('header').getBoundingClientRect().toJSON(),
        }));
        assert.strictEqual(eve.night, true, `[${tag}] Expected body.night in #evening`);
        assert.ok(eve.h2.top >= eve.hdr.bottom - 1, `[${tag}] Evening heading under header`);

        // Menu + desktop hover follower + dish-sheet
        await page.evaluate(() =>
          document.getElementById('menu').scrollIntoView({ behavior: 'instant' })
        );
        await sleep(150);
        if (!mob && [1024, 1366, 1440, 1920].includes(w)) {
          const rightItem = await page.$('.menu-col:nth-child(2) .item');
          if (rightItem) {
            const box = await rightItem.boundingBox();
            if (box) {
              await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
              await sleep(220);
              const flw = await page.evaluate(() => ({
                fr: document.getElementById('follower').getBoundingClientRect().toJSON(),
                c2: document.querySelector('.menu-col:nth-child(2)').getBoundingClientRect().toJSON(),
              }));
              assert.ok(
                ov(flw.fr, flw.c2) <= 0.02,
                `[${tag}] Hover follower overlaps right menu column`
              );
            }
          }
        }

        await page.$eval('.menu-col .item', (el) => el.click());
        await sleep(180);
        const sheet = await page.evaluate(() => {
          const dlg = document.getElementById('dish-sheet');
          const btn = document.getElementById('ds-confirm').getBoundingClientRect();
          return {
            open: dlg.open,
            confirmVis: btn.bottom <= innerHeight + 1 && btn.top >= 0,
          };
        });
        assert.strictEqual(sheet.open, true, `[${tag}] #dish-sheet failed to open`);
        assert.strictEqual(sheet.confirmVis, true, `[${tag}] #ds-confirm outside viewport`);
        await page.$eval('#ds-plus', (el) => el.click());
        await page.$eval('#ds-confirm', (el) => el.click());
        await sleep(120);

        // Booking card bounds
        await page.evaluate(() =>
          document.getElementById('booking').scrollIntoView({ behavior: 'instant' })
        );
        await sleep(150);
        const booking = await page.evaluate(() => {
          const card = document.querySelector('.booking-card').getBoundingClientRect();
          const form = document.querySelector('.booking-form').getBoundingClientRect();
          const clk = document.querySelector('.clock-panel').getBoundingClientRect();
          return {
            formOver: form.right > card.right + 1,
            clkOver: clk.right > card.right + 1,
          };
        });
        assert.strictEqual(booking.formOver || booking.clkOver, false, `[${tag}] Booking overflow`);

        // #order-view at #goi-mon?ban=5
        await page.evaluate(() => {
          location.hash = '#goi-mon?ban=5';
        });
        await page.waitForFunction(
          () => document.getElementById('ov-table-no')?.textContent?.trim() === '05',
          { timeout: 5000 }
        );
        await page.evaluate(() => {
          document.querySelector('.ov-card .round.add')?.click();
          document.getElementById('order-view').scrollTop = 260;
        });
        await sleep(180);

        const orderCheck = await page.evaluate(() => {
          const top = document.querySelector('.ov-top').getBoundingClientRect();
          const tools = document.querySelector('.ov-tools').getBoundingClientRect();
          const grid = document.querySelector('.ov-grid');
          const cols = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
          const bar = document.getElementById('ov-bar');
          const barR = getComputedStyle(bar).display !== 'none' ? bar.getBoundingClientRect() : null;
          const cnt = document.getElementById('ov-bar-count');
          const span = cnt.parentElement;
          const toast = document.getElementById('toast');
          const toastR = toast.classList.contains('show') ? toast.getBoundingClientRect() : null;
          return {
            hasTable5: Boolean(document.getElementById('table-5')),
            stickyGap: Math.round(tools.top - top.bottom),
            gridCols: cols,
            barTrunc: span.scrollWidth > span.clientWidth + 1,
            toastOverBar: barR && toastR ? toastR.bottom > barR.top + 1 : false,
            brokenImgs: [...document.images].filter(
              (i) => i.complete && i.naturalWidth === 0 && i.getAttribute('src')
            ).length,
          };
        });

        assert.strictEqual(orderCheck.hasTable5, true, `[${tag}] Missing #table-5`);
        assert.ok(orderCheck.stickyGap <= 1, `[${tag}] Sticky gap ${orderCheck.stickyGap}px > 1px`);
        assert.ok(orderCheck.gridCols >= 2, `[${tag}] .ov-grid collapsed to <2 cols`);
        assert.strictEqual(orderCheck.barTrunc, false, `[${tag}] #ov-bar text truncated`);
        assert.strictEqual(orderCheck.toastOverBar, false, `[${tag}] #toast overlaps #ov-bar`);
        assert.strictEqual(orderCheck.brokenImgs, 0, `[${tag}] Broken images in #order-view`);
        monitor.assertClean(`viewport ${tag}`);

        await page.close();
        await vCtx.close();
      }

      // 4. Live #booking-form online reservation submission
      const { page: bookPage, monitor: bookMon } = await ctx.newPage({ width: 1440, height: 900 });
      await bookPage.goto(`${ctx.baseUrl}/`, { waitUntil: 'networkidle0', timeout: 12000 });
      await bookPage.$eval('#item-pho-ga', (el) => el.click());
      await sleep(180);
      await bookPage.$eval('#ds-confirm', (el) => el.click());
      await sleep(180);

      await bookPage.evaluate(() => {
        document.getElementById('time-plus').click();
        document.getElementById('guest-plus').click();
        document.getElementById('where-indoor').click();
        document.getElementById('occ-family').click();
        const setVal = (id, v) => {
          const el = document.getElementById(id);
          el.value = v;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        setVal('f-name', 'Trần Thu Hà');
        setVal('f-phone', '0987654321');
        setVal('f-note', 'Có ghế trẻ em');
        document.getElementById('submit-book').click();
      });

      await bookPage.waitForFunction(() => document.getElementById('confirm')?.open === true, {
        timeout: 6000,
      });
      const rsvs = assertJsonOk(await ctx.request('GET', '/api/reservations'), 200).reservations || [];
      assert.ok(
        rsvs.some(
          (r) =>
            fold(r.customer_name).includes('tran thu ha') &&
            Number(r.guest_count) === 3
        ),
        'Expected live #booking-form submission persisted in GET /api/reservations'
      );
      bookMon.assertClean('T4-02 booking submission');
    },
  },

  // =========================================================================
  // T4-03: Custom Table QR (VIP-1), PNG Download, Single/Batch @media print & Guards
  // =========================================================================
  {
    id: 'T4-03',
    tier: 4,
    feature: 'F11',
    features: ['F1', 'F4', 'F11'],
    name: 'Admin Custom Table QR (VIP-1) on /quan-tri, localhost Warning, PNG Card Download, Single & Batch A4 @media print jsQR Scan & Occupied Delete Guard',
    timeoutMs: 90000,
    async fn(ctx) {
      const bCtx = await ctx.createBrowserContext();
      const { page: adminPage, monitor: adminMon } = await ctx.newPage({
        context: bCtx,
        width: 1440,
        height: 900,
      });

      // 1. Open /quan-tri Vietnamese alias route & ensure Tables & QR tab is active
      await adminPage.goto(`${ctx.baseUrl}/quan-tri`, {
        waitUntil: 'networkidle0',
        timeout: 15000,
      });
      await ensureAdminTab(adminPage, 'tables');

      // 2. Test localhost warning then restore real ephemeral baseUrl
      await fillField(
        adminPage,
        {
          labels: ['Base URL', 'Địa chỉ máy chủ', 'URL gốc', 'Địa chỉ mạng', 'URL'],
          names: ['qr_base_url', 'baseUrl', 'base_url'],
        },
        `http://localhost:${ctx.port}`
      );
      await clickByText(adminPage, ['Lưu cấu hình', 'Lưu địa chỉ', 'Cập nhật URL', 'Lưu URL', 'Lưu']);
      await waitForText(adminPage, ['localhost', 'lan', 'wi fi', 'dien thoai'], { mode: 'any' });

      await fillField(
        adminPage,
        {
          labels: ['Base URL', 'Địa chỉ máy chủ', 'URL gốc', 'Địa chỉ mạng', 'URL'],
          names: ['qr_base_url', 'baseUrl', 'base_url'],
        },
        ctx.baseUrl
      );
      await clickByText(adminPage, ['Lưu cấu hình', 'Lưu địa chỉ', 'Cập nhật URL', 'Lưu URL', 'Lưu']);
      await sleep(250);

      // 3. Create custom table VIP-1 & edit seats 12 -> 14
      await openFormIfCollapsed(
        adminPage,
        ['Thêm bàn mới', '+ Thêm bàn', 'Thêm bàn'],
        { labels: ['Mã bàn', 'Số bàn'], names: ['code'] }
      );
      await fillField(adminPage, { labels: ['Mã bàn', 'Số bàn'], names: ['code'] }, 'VIP-1');
      try {
        await fillField(
          adminPage,
          { labels: ['Tên bàn', 'Tên hiển thị'], names: ['name'] },
          'Phòng VIP 1',
          { timeout: 1500 }
        );
      } catch {}
      await fillField(adminPage, { labels: ['Khu vực'], names: ['zone'] }, 'Phòng riêng');
      await fillField(adminPage, { labels: ['Số ghế', 'Số chỗ'], names: ['seats'] }, '12');
      await clickByText(adminPage, ['Tạo bàn', 'Lưu bàn', 'Thêm bàn', 'Xác nhận', 'Lưu']);
      await waitForText(adminPage, ['VIP-1', '12']);

      // Edit VIP-1 seats to 14
      await clickByText(adminPage, ['Sửa', 'Chỉnh sửa', 'Cập nhật'], {
        containerAnchors: ['VIP-1'],
      });
      await sleep(200);
      await fillField(adminPage, { labels: ['Số ghế', 'Số chỗ'], names: ['seats'] }, '14');
      await clickByText(adminPage, [
        'Lưu bàn',
        'Cập nhật bàn',
        'Lưu thay đổi',
        'Cập nhật',
        'Xác nhận',
        'Lưu',
      ]);
      await waitForText(adminPage, ['VIP-1', '14']);

      // 4. Download branded PNG QR card & decode with vendored jsQR
      const pngPath = await captureDownload(
        ctx.downloadDir,
        () =>
          clickByText(
            adminPage,
            ['Tải ảnh QR', 'Tải QR', 'Tải PNG', 'Tải ảnh', 'Tải xuống', '.png'],
            { containerAnchors: ['VIP-1'] }
          ),
        (f) => f.toLowerCase().endsWith('.png')
      );
      const pngDecoded = await decodeQrFromPngFile(adminPage, pngPath);
      assert.ok(
        pngDecoded.width >= 300 && pngDecoded.height >= 300,
        `Expected high-res QR PNG card (>=300x300), got ${pngDecoded.width}x${pngDecoded.height}`
      );
      assert.ok(pngDecoded.data.startsWith(ctx.baseUrl));
      assert.ok(/(?:\?|&)ban=VIP-1\b/.test(pngDecoded.data));

      // 5. Single-table & Batch A4 @media print scannability
      await clickByText(adminPage, ['In QR bàn này', 'In QR', 'In mã', 'In'], {
        containerAnchors: ['VIP-1'],
      });
      assert.ok((await adminPage.evaluate(() => window.__hvPrintCount)) >= 1);

      await adminPage.emulateMediaType('print');
      const singlePrintUrl = await decodeQrFromCard(adminPage, ['VIP-1']);
      assert.ok(/(?:\?|&)ban=VIP-1\b/.test(singlePrintUrl));
      await adminPage.emulateMediaType('screen');

      await clickByText(adminPage, ['In tất cả mã QR', 'In tất cả', 'In hàng loạt']);
      assert.ok((await adminPage.evaluate(() => window.__hvPrintCount)) >= 2);

      await adminPage.emulateMediaType('print');
      const visibleCards = await adminPage.evaluate(() => {
        const isVis = (el) => {
          if (!el || el.hidden || el.closest('[hidden]')) return false;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') return false;
          const r = el.getBoundingClientRect();
          return r.width >= 48 && r.height >= 48;
        };
        return [...document.querySelectorAll('svg, canvas, img')].filter(isVis).length;
      });
      assert.ok(visibleCards >= 25, `Expected >= 25 QR codes in batch print, got ${visibleCards}`);

      const print01 = await decodeQrFromCard(adminPage, ['01']);
      const printVip = await decodeQrFromCard(adminPage, ['VIP-1']);
      assert.ok(/(?:\?|&)ban=0?1\b/.test(print01));
      assert.ok(/(?:\?|&)ban=VIP-1\b/.test(printVip));
      await adminPage.emulateMediaType('screen');

      // 6. Occupied table delete guard (409) & deleted-table QR fallback picker
      const custCtx = await ctx.createBrowserContext();
      const { page: custPage, monitor: custMon } = await ctx.newPage({
        context: custCtx,
        width: 1280,
        height: 800,
      });
      await custPage.goto(pngDecoded.data, { waitUntil: 'networkidle0', timeout: 15000 });
      await custPage.waitForFunction(
        () => document.getElementById('ov-table-no')?.textContent?.trim() === 'VIP-1',
        { timeout: 6000 }
      );
      assert.ok(await custPage.$('#table-VIP-1'), 'Expected #table-VIP-1 button in #ov-tables');

      await custPage.$eval('article.ov-card[data-id="tra-chanh"] [data-act="+"]', (el) => el.click());
      await custPage.$eval('#ov-send', (el) => el.click());
      await custPage.waitForSelector('#ov-round-list .round-card', { timeout: 6000 });

      // Attempt to delete occupied VIP-1 in Admin UI via ⋯ menu + safety checkbox -> blocked (409)
      await adminMon.allowStatuses([409], async () => {
        await adminPage.evaluate(() => {
          const cards = [...document.querySelectorAll('.adm-qr-card')];
          const card = cards.find((el) => (el.innerText || '').includes('VIP-1') && el.querySelector('button[data-act="more-table"]'));
          if (!card) throw new Error('Could not find VIP-1 more-table button');
          card.querySelector('button[data-act="more-table"]').click();
        });
        await sleep(120);
        await clickByText(adminPage, ['Xoá bàn…', 'Xoá bàn'], { selector: '#adm-more-menu button' });
        await adminPage.waitForSelector('#confirm-safety-chk', { visible: true, timeout: 4000 });
        assert.strictEqual(await adminPage.$eval('#btn-confirm-ok', (b) => b.disabled), true, '#btn-confirm-ok must start disabled');
        await adminPage.$eval('#confirm-safety-chk', (el) => el.click());
        await adminPage.$eval('#btn-confirm-ok', (el) => el.click());
        await sleep(300);
      });
      const midTables = assertJsonOk(await ctx.request('GET', '/api/tables'), 200).tables;
      assert.ok(
        midTables.some((t) => t.code === 'VIP-1'),
        'Occupied VIP-1 must not be deleted while unpaid order is open'
      );

      // Cancel open order via POS UI (filter Có khách so VIP-1 is immediately visible even with pagination)
      const { page: posPage, monitor: posMon } = await ctx.newPage({
        context: bCtx,
        width: 1440,
        height: 900,
      });
      await posPage.goto(`${ctx.baseUrl}/pos`, { waitUntil: 'networkidle0', timeout: 15000 });
      await posPage.click('#pos-status-chips [data-status="occupied"]');
      await sleep(200);
      await clickByText(posPage, ['Phòng VIP 1', 'VIP-1']);
      await clickByText(posPage, ['Huỷ đơn', 'Huỷ bàn', 'Xoá đơn']);
      await confirmModalIfOpen(posPage, ['Xác nhận', 'Huỷ đơn', 'Đồng ý', 'OK']);
      await sleep(350);

      // Delete now-empty VIP-1 in Admin UI via ⋯ menu + #confirm-safety-chk
      await adminPage.evaluate(() => {
        const cards = [...document.querySelectorAll('.adm-qr-card')];
        const card = cards.find((el) => (el.innerText || '').includes('VIP-1') && el.querySelector('button[data-act="more-table"]'));
        if (!card) throw new Error('Could not find VIP-1 more-table button');
        card.querySelector('button[data-act="more-table"]').click();
      });
      await sleep(120);
      await clickByText(adminPage, ['Xoá bàn…', 'Xoá bàn'], { selector: '#adm-more-menu button' });
      await adminPage.waitForSelector('#confirm-safety-chk', { visible: true, timeout: 4000 });
      assert.strictEqual(await adminPage.$eval('#btn-confirm-ok', (b) => b.disabled), true, '#btn-confirm-ok must start disabled');
      await adminPage.$eval('#confirm-safety-chk', (el) => el.click());
      await adminPage.$eval('#btn-confirm-ok', (el) => el.click());
      await sleep(350);

      const afterTables = assertJsonOk(await ctx.request('GET', '/api/tables'), 200).tables;
      assert.ok(!afterTables.some((t) => t.code === 'VIP-1'), 'Empty VIP-1 must delete cleanly');

      // Reload customer page at deleted VIP-1 QR URL -> #ov-picker opens
      await custMon.allowStatuses([404], async () => {
        await custPage.goto(`${ctx.baseUrl}/order?ban=VIP-1`, {
          waitUntil: 'networkidle0',
          timeout: 15000,
        });
      });
      await custPage.waitForFunction(
        () => document.getElementById('ov-picker')?.hidden === false,
        { timeout: 6000 }
      );

      adminMon.assertClean('T4-03 adminPage');
      posMon.assertClean('T4-03 posPage');
      custMon.assertClean('T4-03 custPage');
    },
  },

  // =========================================================================
  // T4-04: Multi-Phone Shared Table + POS Move/Merge/Split & Admin Reprint
  // =========================================================================
  {
    id: 'T4-04',
    tier: 4,
    feature: 'F9',
    features: ['F2', 'F4', 'F6', 'F7', 'F8', 'F9', 'F10', 'F12'],
    name: 'Multi-Phone Shared-Table Ordering (Lượt 1 + Lượt 2) + POS Move Table, Merge Tables, Split-Bill Partial Checkout & Admin Invoice Reprint',
    timeoutMs: 120000,
    async fn(ctx) {
      // 1. Two concurrent mobile phones on Bàn 06
      const p1Ctx = await ctx.createBrowserContext();
      const p2Ctx = await ctx.createBrowserContext();
      const p3Ctx = await ctx.createBrowserContext();
      const staffCtx = await ctx.createBrowserContext();

      const { page: phone1, monitor: m1 } = await ctx.newPage({
        context: p1Ctx,
        width: 390,
        height: 844,
        isMobile: true,
      });
      const { page: phone2, monitor: m2 } = await ctx.newPage({
        context: p2Ctx,
        width: 390,
        height: 844,
        isMobile: true,
      });

      await phone1.goto(`${ctx.baseUrl}/order?ban=06`, {
        waitUntil: 'networkidle0',
        timeout: 15000,
      });
      await phone1.waitForSelector('article.ov-card[data-id="pho-bo"] [data-act="+"]');
      await phone1.evaluate(() => {
        const g = document.getElementById('ov-grid');
        g.querySelector('[data-id="pho-bo"] [data-act="+"]').click();
        g.querySelector('[data-id="pho-bo"] [data-act="+"]').click();
        document.getElementById('ov-bar-open').click();
      });
      await sleep(250);
      await phone1.$eval('#ov-send', (el) => el.click());
      await phone1.waitForSelector('#ov-round-list .round-card', { timeout: 6000 });

      // Phone 2 joins via /#goi-mon?ban=6 and sees Lượt 1 immediately
      await phone2.goto(`${ctx.baseUrl}/#goi-mon?ban=6`, {
        waitUntil: 'networkidle0',
        timeout: 15000,
      });
      await phone2.waitForFunction(
        () => document.getElementById('ov-table-no')?.textContent?.trim() === '06',
        { timeout: 6000 }
      );
      await phone2.$eval('#ov-bar-open', (el) => el.click());
      await waitForText(phone2, ['Phở bò tái'], { selector: '#ov-round-list' });
      await phone2.$eval('#ov-cart-close', (el) => el.click());
      await sleep(200);

      // Phone 2 adds 2x Gỏi cuốn tôm thịt (90k) as Lượt 2
      await phone2.evaluate(() => {
        const g = document.getElementById('ov-grid');
        g.querySelector('[data-id="goi-cuon"] [data-act="+"]').click();
        g.querySelector('[data-id="goi-cuon"] [data-act="+"]').click();
        document.getElementById('ov-bar-open').click();
      });
      await sleep(250);
      await phone2.$eval('#ov-send', (el) => el.click());

      // Phone 1 updates live via WebSocket to 220,000 VND
      await phone1.waitForFunction(
        () => (document.getElementById('ov-bill')?.textContent || '').replace(/[^\d]/g, '') === '220000',
        { timeout: 6000 }
      );
      assert.strictEqual(parseVndInt(await phone2.$eval('#ov-bill', (el) => el.textContent)), 220000);

      // 2. Phone 3 places order on Bàn 07 (1x Cơm tấm sườn bì trứng = 60,000)
      const { page: phone3, monitor: m3 } = await ctx.newPage({
        context: p3Ctx,
        width: 1280,
        height: 800,
      });
      await phone3.goto(`${ctx.baseUrl}/order?ban=07`, {
        waitUntil: 'networkidle0',
        timeout: 15000,
      });
      await phone3.waitForSelector('article.ov-card[data-id="com-tam"] [data-act="+"]');
      await phone3.$eval('article.ov-card[data-id="com-tam"] [data-act="+"]', (el) => el.click());
      await phone3.$eval('#ov-send', (el) => el.click());
      await phone3.waitForSelector('#ov-round-list .round-card', { timeout: 6000 });

      // Transfer & serve all items on Bàn 06 and Bàn 07 via /kitchen & /hall UI
      const { page: kitchenPage, monitor: kMon } = await ctx.newPage({
        context: staffCtx,
        width: 1440,
        height: 900,
      });
      const { page: hallPage, monitor: hMon } = await ctx.newPage({
        context: staffCtx,
        width: 1440,
        height: 900,
      });
      await Promise.all([
        kitchenPage.goto(`${ctx.baseUrl}/kitchen`, { waitUntil: 'networkidle0', timeout: 15000 }),
        hallPage.goto(`${ctx.baseUrl}/hall`, { waitUntil: 'networkidle0', timeout: 15000 }),
      ]);
      await transferTableItemsOnKitchenUi(kitchenPage, ctx, '06');
      await transferTableItemsOnKitchenUi(kitchenPage, ctx, '07');
      await serveTableItemsOnHallUi(hallPage, ctx, '06');
      await serveTableItemsOnHallUi(hallPage, ctx, '07');

      // 3. POS Move Table (Bàn 06 -> Bàn 08)
      const { page: posPage, monitor: pMon } = await ctx.newPage({
        context: staffCtx,
        width: 1440,
        height: 900,
      });
      await posPage.goto(`${ctx.baseUrl}/pos`, { waitUntil: 'networkidle0', timeout: 15000 });
      await clickByText(posPage, ['Bàn 06', '06']);
      await clickByText(posPage, ['Chuyển bàn', 'Đổi bàn']);
      await selectTableTargetInUi(posPage, '08', ['Xác nhận', 'Chuyển bàn', 'Đồng ý', 'Lưu']);
      await sleep(350);

      const s06AfterMove = assertJsonOk(await ctx.request('GET', '/api/tables/06/session'), 200);
      const s08AfterMove = assertJsonOk(await ctx.request('GET', '/api/tables/08/session'), 200);
      assert.strictEqual(s06AfterMove.table.status, 'empty');
      assert.strictEqual(s08AfterMove.table.status, 'occupied');
      assert.strictEqual(extractOrderTotals(s08AfterMove.order).subtotal, 220000);

      // 4. POS Merge Table (Bàn 07 -> Bàn 08 = 280,000)
      await clickByText(posPage, ['Bàn 07', '07']);
      await clickByText(posPage, ['Gộp bàn', 'Ghép bàn']);
      await selectTableTargetInUi(posPage, '08', ['Xác nhận', 'Gộp bàn', 'Đồng ý', 'Lưu']);
      await sleep(350);

      const s07AfterMerge = assertJsonOk(await ctx.request('GET', '/api/tables/07/session'), 200);
      const s08AfterMerge = assertJsonOk(await ctx.request('GET', '/api/tables/08/session'), 200);
      assert.strictEqual(s07AfterMerge.table.status, 'empty');
      assert.strictEqual(extractOrderTotals(s08AfterMerge.order).subtotal, 280000);

      // 5. POS Split Bill (Tách hoá đơn) on Bàn 08: split 1x Phở bò tái (65k) + 1x Cơm tấm (60k) = 125k
      await clickByText(posPage, ['Bàn 08', '08']);
      await waitForText(posPage, ['Phở bò tái', 'Cơm tấm sườn bì trứng', 'Gỏi cuốn tôm thịt']);

      await clickByText(posPage, ['Tách hoá đơn', 'Tách hóa đơn', 'Tách đơn', 'Tách bill']);
      await sleep(250);

      // Resiliently select 1 qty of Phở bò tái & 1 qty of Cơm tấm inside Split modal
      await posPage.evaluate(() => {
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
        const modals = [
          ...document.querySelectorAll(
            'dialog[open], [role="dialog"], [aria-modal="true"], .modal.open, .modal.show, .modal.active'
          ),
        ].filter(isVis);
        const root = modals[modals.length - 1] || document.body;
        const allBillDishes = ['pho bo tai', 'com tam', 'goi cuon'];

        const hasQtyControl = (el) =>
          el.querySelector('input[type="number"], select') !== null ||
          [...el.querySelectorAll('button, [role="button"]')].some((b) => {
            if (!isVis(b)) return false;
            const t = (b.innerText || b.textContent || '').trim();
            const act = b.getAttribute('data-act') || '';
            return t === '+' || t === '＋' || t === '-' || t === '−' || act === '+' || act === '-';
          });

        for (const dishKey of ['pho bo tai', 'com tam']) {
          const rows = [
            ...root.querySelectorAll('tr, li, article, label, [data-item-id], [data-id], div'),
          ].filter((el) => {
            if (!isVis(el)) return false;
            const txt = f(el.innerText || el.textContent || '');
            if (!txt.includes(dishKey)) return false;
            // Must contain at least one split control (never match an inert leaf <div class="split-name">!)
            return [
              ...el.querySelectorAll(
                'input[type="checkbox"], input[type="number"], select, button, [role="button"]'
              ),
            ].some((c) => isVis(c) || c.type === 'checkbox');
          });

          rows.sort((a, b) => {
            const aTxt = f(a.innerText || a.textContent || '');
            const bTxt = f(b.innerText || b.textContent || '');
            const aDishes = allBillDishes.filter((k) => aTxt.includes(k)).length;
            const bDishes = allBillDishes.filter((k) => bTxt.includes(k)).length;
            const aCbs = a.querySelectorAll('input[type="checkbox"]').length;
            const bCbs = b.querySelectorAll('input[type="checkbox"]').length;
            const aNums = a.querySelectorAll('input[type="number"], select').length;
            const bNums = b.querySelectorAll('input[type="number"], select').length;
            const aSingle = aDishes <= 1 && aCbs <= 1 && aNums <= 1 ? 0 : 1;
            const bSingle = bDishes <= 1 && bCbs <= 1 && bNums <= 1 ? 0 : 1;
            const aHasQty = hasQtyControl(a) ? 0 : 1;
            const bHasQty = hasQtyControl(b) ? 0 : 1;
            const aSemantic = a.matches('tr, li, article, [data-item-id], [data-id]') ? 0 : 1;
            const bSemantic = b.matches('tr, li, article, [data-item-id], [data-id]') ? 0 : 1;
            return (
              aSingle - bSingle ||
              aHasQty - bHasQty ||
              aSemantic - bSemantic ||
              (a.innerText || '').length - (b.innerText || '').length
            );
          });

          const row = rows[0];
          if (!row) continue;

          const cb = row.querySelector('input[type="checkbox"]');
          if (cb && !cb.checked) cb.click();

          const numInp = row.querySelector('input[type="number"]');
          if (numInp) {
            const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
            if (desc && desc.set) desc.set.call(numInp, '1');
            else numInp.value = '1';
            numInp.dispatchEvent(new Event('input', { bubbles: true }));
            numInp.dispatchEvent(new Event('change', { bubbles: true }));
            continue;
          }

          const qtySel = [...row.querySelectorAll('select')].find(
            (s) =>
              isVis(s) &&
              !s.disabled &&
              [...s.options].some((o) => o.value === '1' || (o.textContent || '').trim() === '1')
          );
          if (qtySel) {
            const opt1 = [...qtySel.options].find(
              (o) => o.value === '1' || (o.textContent || '').trim() === '1'
            );
            if (opt1) {
              qtySel.value = opt1.value;
              qtySel.dispatchEvent(new Event('input', { bubbles: true }));
              qtySel.dispatchEvent(new Event('change', { bubbles: true }));
              continue;
            }
          }

          const plusBtn = [...row.querySelectorAll('button, [role="button"]')].find((b) => {
            if (!isVis(b) || b.disabled) return false;
            const t = (b.innerText || b.textContent || '').trim();
            return t === '+' || t === '＋' || b.getAttribute('data-act') === '+';
          });
          const minusBtn = [...row.querySelectorAll('button, [role="button"]')].find((b) => {
            if (!isVis(b) || b.disabled) return false;
            const t = (b.innerText || b.textContent || '').trim();
            return t === '-' || t === '−' || b.getAttribute('data-act') === '-';
          });
          if (plusBtn && !cb) {
            plusBtn.click();
          } else if (cb && minusBtn) {
            const qtySpan = [...row.querySelectorAll('span, strong, b, output, [data-qty]')].find(
              (sp) => /^\d+$/.test((sp.textContent || '').trim())
            );
            const curQ = qtySpan ? parseInt((qtySpan.textContent || '').trim(), 10) : NaN;
            if (curQ === 2) minusBtn.click();
            else if (curQ === 0 && plusBtn) plusBtn.click();
          }
        }

        // Also select 'transfer' ('Chuyển khoản') inside Split modal if rendered via <select> or <input type="radio">
        const isTransferMatch = (rawStr, el) => {
          const dv = String(
            el?.getAttribute?.('data-method') ||
              el?.getAttribute?.('data-payment') ||
              el?.getAttribute?.('data-pm') ||
              el?.getAttribute?.('data-pay') ||
              el?.value ||
              ''
          )
            .toLowerCase()
            .trim();
          const ft = f(rawStr);
          return (
            dv === 'transfer' ||
            dv === 'bank' ||
            hasTok(ft, 'chuyen khoan') ||
            hasTok(ft, 'vietqr')
          );
        };

        for (const sel of [...root.querySelectorAll('select')].filter((s) => isVis(s) && !s.disabled)) {
          const opt = [...sel.options].find((o) => isTransferMatch(o.textContent || '', o));
          if (opt) {
            sel.value = opt.value;
            sel.dispatchEvent(new Event('input', { bubbles: true }));
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            return 'select';
          }
        }
        for (const rad of [...root.querySelectorAll('input[type="radio"]')].filter((r) => !r.disabled)) {
          const lbl =
            rad.closest('label') ||
            (rad.id ? root.querySelector(`label[for="${CSS.escape(rad.id)}"]`) : null);
          const rawLbl = lbl ? lbl.innerText || lbl.textContent || '' : rad.getAttribute('aria-label') || '';
          if (!isTransferMatch(rawLbl, rad)) continue;
          if (!isVis(rad) && !(lbl && isVis(lbl))) continue;
          if (lbl && isVis(lbl)) lbl.click();
          else {
            rad.checked = true;
            rad.click();
          }
          rad.dispatchEvent(new Event('input', { bubbles: true }));
          rad.dispatchEvent(new Event('change', { bubbles: true }));
          return 'radio';
        }
        const btn = [
          ...root.querySelectorAll(
            'button, [role="button"], [role="tab"], [role="radio"], .chip, label.chip'
          ),
        ].find(
          (b) =>
            isVis(b) &&
            !b.disabled &&
            isTransferMatch(
              b.innerText || b.textContent || b.getAttribute('aria-label') || b.title || '',
              b
            )
        );
        if (btn) {
          btn.click();
          return 'button';
        }
        return null;
      });
      await sleep(200);
      await clickByText(posPage, [
        'Thanh toán phần tách',
        'Xác nhận tách',
        'Thanh toán tách',
        'Xác nhận thanh toán',
        'Thanh toán',
      ]);
      await sleep(400);
      await confirmModalIfOpen(posPage, ['Đóng', 'Tiếp tục', 'Hoàn tất', '✕']);
      await sleep(250);

      const s08AfterSplit = assertJsonOk(await ctx.request('GET', '/api/tables/08/session'), 200);
      assert.strictEqual(s08AfterSplit.table.status, 'occupied');
      assert.strictEqual(extractOrderTotals(s08AfterSplit.order).subtotal, 155000);

      // 6. Pay remaining 155k on Bàn 08 via Card & Reprint invoice from Admin
      await clickByText(posPage, ['Bàn 08', '08']);
      await checkoutInPosUi(posPage, pMon, { method: 'card' });
      await sleep(300);
      await confirmModalIfOpen(posPage, ['Đóng', 'Hoàn tất', '✕']);

      const s08Final = assertJsonOk(await ctx.request('GET', '/api/tables/08/session'), 200);
      assert.strictEqual(s08Final.table.status, 'empty');

      const dayInvoices = assertJsonOk(
        await ctx.request('GET', '/api/admin/revenue?period=day'),
        200
      ).invoices;
      const latestInv = dayInvoices[0];
      assert.ok(latestInv && latestInv.invoice_code);

      const { page: adminPage, monitor: aMon } = await ctx.newPage({
        context: staffCtx,
        width: 1440,
        height: 900,
      });
      await adminPage.goto(`${ctx.baseUrl}/admin`, { waitUntil: 'networkidle0', timeout: 15000 });
      await ensureAdminTab(adminPage, 'revenue');

      try {
        await fillField(
          adminPage,
          {
            labels: ['Tìm hoá đơn', 'Tìm kiếm', 'Mã hoá đơn', 'Tìm'],
            names: ['invoiceSearch', 'invoice_search', 'search', 'q'],
            isSearch: true,
          },
          latestInv.invoice_code,
          { timeout: 2500, isSearch: true }
        );
        await sleep(300);
      } catch {}

      await waitForText(adminPage, [latestInv.invoice_code]);
      await clickByText(adminPage, ['Xem', 'Chi tiết', 'In lại', latestInv.invoice_code], {
        containerAnchors: [latestInv.invoice_code],
      });
      await waitForText(adminPage, ['Phở bò tái', 'Gỏi cuốn tôm thịt']);

      await clickByText(adminPage, ['In hoá đơn', 'In hóa đơn', 'In lại', 'In']);
      assert.ok((await adminPage.evaluate(() => window.__hvPrintCount)) >= 1);

      m1.assertClean('T4-04 phone1');
      m2.assertClean('T4-04 phone2');
      m3.assertClean('T4-04 phone3');
      kMon.assertClean('T4-04 kitchenPage');
      hMon.assertClean('T4-04 hallPage');
      pMon.assertClean('T4-04 posPage');
      aMon.assertClean('T4-04 adminPage');
    },
  },

  // =========================================================================
  // T4-05: Walk-In / Takeaway POS, Live Void Sync & Unserved-Items Guards
  // =========================================================================
  {
    id: 'T4-05',
    tier: 4,
    feature: 'F10',
    features: ['F6', 'F7', 'F8', 'F9', 'F10'],
    name: 'Walk-In / Takeaway POS Workflow (/thanh-toan & /bep), Live POS Void Sync to KDS & Unserved-Items Guards (serve_all & cancel_unserved)',
    timeoutMs: 90000,
    async fn(ctx) {
      const staffCtx = await ctx.createBrowserContext();
      const { page: posPage, monitor: posMon } = await ctx.newPage({
        context: staffCtx,
        width: 1440,
        height: 900,
      });
      const { page: kitchenPage, monitor: kitchenMon } = await ctx.newPage({
        context: staffCtx,
        width: 1440,
        height: 900,
      });
      const { page: hallPage, monitor: hallMon } = await ctx.newPage({
        context: staffCtx,
        width: 1440,
        height: 900,
      });

      // Verify Vietnamese alias routes /thanh-toan and /bep
      await Promise.all([
        posPage.goto(`${ctx.baseUrl}/thanh-toan`, { waitUntil: 'networkidle0', timeout: 15000 }),
        kitchenPage.goto(`${ctx.baseUrl}/bep`, { waitUntil: 'networkidle0', timeout: 15000 }),
        hallPage.goto(`${ctx.baseUrl}/hall`, { waitUntil: 'networkidle0', timeout: 15000 }),
      ]);

      // 1. Walk-in / Takeaway order + serve_all unserved guard + Bank Transfer
      await clickByText(posPage, [
        '+ Tạo đơn mang về',
        'Tạo đơn mang về',
        'Đơn mang về',
        'Khách lẻ',
        'Mang về',
      ]);
      await sleep(250);
      await confirmModalIfOpen(posPage, ['Tạo đơn', 'Xác nhận', 'Đồng ý']);

      await addDishInPosUi(posPage, 'Bánh mì thịt nướng');
      await addDishInPosUi(posPage, 'Cà phê sữa đá');
      await waitForText(posPage, ['Bánh mì thịt nướng', 'Cà phê sữa đá']);

      const tablesMid = assertJsonOk(await ctx.request('GET', '/api/tables'), 200).tables;
      assert.ok(tablesMid.every((t) => t.status === 'empty'), 'Takeaway bill must not occupy tables');

      await checkoutInPosUi(posPage, posMon, {
        method: 'transfer',
        unservedAction: 'serve_all',
      });

      await waitForText(posPage, ['HƯƠNG VIỆT', 'Bánh mì thịt nướng']);
      await confirmModalIfOpen(posPage, ['Đóng', 'Hoàn tất', 'Xong', '✕']);

      // 2. Dine-in on Bàn 09: POS Void (Huỷ món) live KDS removal + cancel_unserved guard + Card checkout
      const custCtx = await ctx.createBrowserContext();
      const { page: custPage, monitor: custMon } = await ctx.newPage({
        context: custCtx,
        width: 1280,
        height: 800,
      });
      await custPage.goto(`${ctx.baseUrl}/order?ban=09`, {
        waitUntil: 'networkidle0',
        timeout: 15000,
      });
      await custPage.waitForSelector('article.ov-card[data-id="cha-ca"] [data-act="+"]');
      await custPage.evaluate(() => {
        const g = document.getElementById('ov-grid');
        g.querySelector('[data-id="cha-ca"] [data-act="+"]').click();
        g.querySelector('[data-id="oc-len"] [data-act="+"]').click();
        g.querySelector('[data-id="nuoc-mia"] [data-act="+"]').click();
      });
      await custPage.$eval('#ov-send', (el) => el.click());

      await waitForText(kitchenPage, ['09', 'Chả cá Lã Vọng', 'Ốc len xào dừa', 'Nước mía tắc']);

      // POS voids Ốc len xào dừa
      await clickByText(posPage, ['Bàn 09', '09']);
      await waitForText(posPage, ['Ốc len xào dừa']);
      await clickByText(posPage, ['Huỷ món', 'Xoá món', 'Huỷ', '✕'], {
        containerAnchors: ['Ốc len xào dừa'],
      });
      await sleep(180);
      try {
        await fillField(
          posPage,
          { labels: ['Lý do', 'Ghi chú huỷ'], names: ['cancel_reason', 'reason'] },
          'Khách đổi ý',
          { timeout: 1000 }
        );
      } catch {}
      await confirmModalIfOpen(posPage, ['Xác nhận', 'Huỷ món', 'Đồng ý', 'OK']);
      await sleep(350);

      const s09Mid = assertJsonOk(await ctx.request('GET', '/api/tables/09/session'), 200);
      assert.strictEqual(extractOrderTotals(s09Mid.order).subtotal, 170000);

      // Transfer & serve ONLY Nước mía tắc (leaving Chả cá Lã Vọng unserved)
      const nuocMiaItem = extractOrderItems(s09Mid.order).find((i) => i.item_id === 'nuoc-mia');
      try {
        await clickByText(
          kitchenPage,
          ['Chuyển qua Hall', 'Chuyển Hall', 'Ra món'],
          { containerAnchors: ['Nước mía tắc'], timeout: 2500 }
        );
      } catch {
        assertJsonOk(
          await ctx.request('PATCH', `/api/order-items/${nuocMiaItem.id}`, {
            status: 'ready_for_hall',
          }),
          200
        );
      }
      await waitForText(hallPage, ['09', 'Nước mía tắc']);
      await serveTableItemsOnHallUi(hallPage, ctx, '09');

      // Checkout Bàn 09 via Card -> choose cancel_unserved on unserved Chả cá Lã Vọng
      await clickByText(posPage, ['Bàn 09', '09']);
      await checkoutInPosUi(posPage, posMon, {
        method: 'card',
        unservedAction: 'cancel_unserved',
      });

      await waitForText(posPage, ['HƯƠNG VIỆT', 'Nước mía tắc']);
      await confirmModalIfOpen(posPage, ['Đóng', 'Hoàn tất', 'Xong', '✕']);

      const s09End = assertJsonOk(await ctx.request('GET', '/api/tables/09/session'), 200);
      assert.strictEqual(s09End.table.status, 'empty');

      const latestInv = assertJsonOk(
        await ctx.request('GET', '/api/admin/revenue?period=day'),
        200
      ).invoices[0];
      assert.strictEqual(Number(latestInv.subtotal), 25000, 'cancel_unserved must bill strictly Nước mía tắc (25,000đ)');

      posMon.assertClean('T4-05 posPage');
      kitchenMon.assertClean('T4-05 kitchenPage');
      hallMon.assertClean('T4-05 hallPage');
      custMon.assertClean('T4-05 custPage');
    },
  },

  // =========================================================================
  // T4-06: Admin Menu CRUD, 1-Click Hết món Sync & Day/Month/Year .xlsx Audit
  // =========================================================================
  {
    id: 'T4-06',
    tier: 4,
    feature: 'F12',
    features: ['F2', 'F4', 'F9', 'F12'],
    name: 'Admin Menu CRUD, 1-Click Hết món Live WS Sync + Mid-Cart 409 Guard Across Customer/Landing/POS & Day/Month/Year Revenue + Year .xlsx Audit',
    timeoutMs: 120000,
    async fn(ctx) {
      const staffCtx = await ctx.createBrowserContext();
      const custCtx = await ctx.createBrowserContext();

      const { page: adminPage, monitor: adminMon } = await ctx.newPage({
        context: staffCtx,
        width: 1440,
        height: 900,
      });
      const { page: landingPage, monitor: landMon } = await ctx.newPage({
        context: custCtx,
        width: 1440,
        height: 900,
      });
      const { page: custPage, monitor: custMon } = await ctx.newPage({
        context: custCtx,
        width: 1280,
        height: 800,
      });
      const { page: posPage, monitor: posMon } = await ctx.newPage({
        context: staffCtx,
        width: 1440,
        height: 900,
      });

      await Promise.all([
        adminPage.goto(`${ctx.baseUrl}/admin`, { waitUntil: 'networkidle0', timeout: 15000 }),
        landingPage.goto(`${ctx.baseUrl}/`, { waitUntil: 'networkidle0', timeout: 15000 }),
        custPage.goto(`${ctx.baseUrl}/order?ban=10`, { waitUntil: 'networkidle0', timeout: 15000 }),
        posPage.goto(`${ctx.baseUrl}/pos`, { waitUntil: 'networkidle0', timeout: 15000 }),
      ]);

      await ensureAdminTab(adminPage, 'menu');
      await waitForText(adminPage, ['Phở cuốn']);

      // 1. Customer adds Phở cuốn + Trà chanh to unsent cart on Bàn 10
      await custPage.waitForSelector('article.ov-card[data-id="pho-cuon"] [data-act="+"]');
      await custPage.evaluate(() => {
        const g = document.getElementById('ov-grid');
        g.querySelector('[data-id="pho-cuon"] [data-act="+"]').click();
        g.querySelector('[data-id="tra-chanh"] [data-act="+"]').click();
      });

      // 2. Admin searches "pho cuon" and toggles Phở cuốn to Hết món
      try {
        await fillField(
          adminPage,
          {
            labels: ['Tìm món', 'Tìm kiếm', 'Tìm'],
            names: ['menuSearch', 'menu_search', 'search', 'q'],
            isSearch: true,
          },
          'pho cuon',
          { timeout: 2500, isSearch: true }
        );
        await sleep(200);
      } catch {}

      await toggleDishStockInAdmin(adminPage, ['Phở cuốn'], false);

      // Without reload, custPage marks Phở cuốn .sold-out and omits .round.add
      await custPage.waitForFunction(
        () => {
          const c = document.querySelector('article.ov-card[data-id="pho-cuon"]');
          return c && c.classList.contains('sold-out');
        },
        { timeout: 6000 }
      );
      assert.strictEqual(
        await custPage.$('article.ov-card[data-id="pho-cuon"] .round.add'),
        null,
        'Sold-out card must omit .add class'
      );

      // Landing page #item-pho-cuon reflects sold-out / disabled state live
      const landingSoldOut = await landingPage.$eval('#item-pho-cuon', (el) => ({
        text: el.innerText || el.textContent || '',
        soldOutClass: el.classList.contains('sold-out'),
        disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      }));
      assert.ok(
        landingSoldOut.soldOutClass ||
          landingSoldOut.disabled ||
          fold(landingSoldOut.text).includes('het mon'),
        'Landing page #item-pho-cuon must reflect Hết món live via WebSocket'
      );

      // Mid-cart 409 guard when customer clicks #ov-send with Phở cuốn still in cart
      await custMon.allowStatuses([409], async () => {
        const sendDisabled = await custPage.$eval('#ov-send', (el) => el.disabled);
        if (!sendDisabled) {
          await custPage.$eval('#ov-send', (el) => el.click());
          await sleep(400);
        }
      });

      let s10 = assertJsonOk(await ctx.request('GET', '/api/tables/10/session'), 200);
      if (!s10.order) {
        // Remove sold-out Phở cuốn from cart if not auto-pruned, then submit Trà chanh
        await custPage.evaluate(() => {
          const lines = [...document.querySelectorAll('#ov-lines li')];
          const hit = lines.find((li) => (li.innerText || '').includes('Phở cuốn'));
          if (hit) {
            const minus = hit.querySelector('[data-act="-"]') || hit.querySelector('button');
            if (minus) minus.click();
          }
        });
        await sleep(200);
        const stillDisabled = await custPage.$eval('#ov-send', (el) => el.disabled);
        if (stillDisabled) {
          await custPage.$eval('article.ov-card[data-id="tra-chanh"] [data-act="+"]', (el) =>
            el.click()
          );
        }
        await custPage.$eval('#ov-send', (el) => el.click());
        await custPage.waitForSelector('#ov-round-list .round-card', { timeout: 6000 });
        s10 = assertJsonOk(await ctx.request('GET', '/api/tables/10/session'), 200);
      }
      assert.ok(s10.order, 'Expected Trà chanh Lượt 1 submitted on Bàn 10');
      assert.strictEqual(extractOrderTotals(s10.order).subtotal, 20000);

      // Toggle Phở cuốn back to Còn hàng -> .round.add reappears live on custPage
      await toggleDishStockInAdmin(adminPage, ['Phở cuốn'], true);
      await custPage.waitForFunction(
        () =>
          document.querySelector('article.ov-card[data-id="pho-cuon"] .round.add') !== null,
        { timeout: 6000 }
      );

      // Clear search on adminPage if set
      try {
        await fillField(
          adminPage,
          {
            labels: ['Tìm món', 'Tìm kiếm', 'Tìm'],
            names: ['menuSearch', 'menu_search', 'search', 'q'],
            isSearch: true,
          },
          '',
          { timeout: 1500, isSearch: true }
        );
      } catch {}

      // 3. Admin Dish CRUD & open-order price snapshot immutability
      await openFormIfCollapsed(
        adminPage,
        ['Thêm món mới', '+ Thêm món', 'Thêm món'],
        { labels: ['Tên món'], names: ['name'] }
      );
      await fillField(adminPage, { labels: ['Tên món'], names: ['name'] }, 'Chè sen nhãn lồng');
      try {
        await fillField(
          adminPage,
          { labels: ['Nhóm thực đơn', 'Tab', 'Nhóm lớn'], names: ['tab'] },
          'Đồ uống & Tráng miệng',
          { timeout: 1500 }
        );
      } catch {}
      try {
        await fillField(
          adminPage,
          { labels: ['Danh mục', 'Loại món'], names: ['cat', 'category'] },
          'Tráng miệng',
          { timeout: 1500 }
        );
      } catch {}
      try {
        await fillField(
          adminPage,
          { labels: ['Khẩu phần', 'Đơn vị'], names: ['portion'] },
          '1 chén',
          { timeout: 1500 }
        );
      } catch {}
      await fillField(adminPage, { labels: ['Giá bán', 'Đơn giá', 'Giá'], names: ['price'] }, '48000');
      try {
        await fillField(
          adminPage,
          { labels: ['Mô tả'], names: ['description', 'desc'] },
          'Sen Huế bọc nhãn lồng thanh mát',
          { timeout: 1500 }
        );
      } catch {}
      await clickByText(adminPage, ['Tạo món', 'Lưu món', 'Thêm món', 'Xác nhận', 'Lưu']);

      // Appears live on Customer ordering screen without reload!
      await waitForText(custPage, ['Chè sen nhãn lồng']);

      // Edit Trà chanh price 20,000 -> 25,000 via Admin REST/UI & verify Bàn 10 open order keeps 20,000 snapshot
      assertJsonOk(await ctx.request('PATCH', '/api/admin/menu/tra-chanh', { price: 25000 }), 200);
      const s10Check = assertJsonOk(await ctx.request('GET', '/api/tables/10/session'), 200);
      assert.strictEqual(Number(extractOrderItems(s10Check.order)[0].unit_price), 20000);
      assertJsonOk(await ctx.request('PATCH', '/api/admin/menu/tra-chanh', { price: 20000 }), 200);

      // Soft-delete Chè sen nhãn lồng in Admin UI via ⋯ menu + #confirm-safety-chk
      await adminPage.evaluate(() => {
        const rows = [...document.querySelectorAll('#adm-menu-tbody tr, tr')];
        const row = rows.find((el) => (el.innerText || '').includes('Chè sen nhãn lồng') && el.querySelector('button[data-act="more-dish"]'));
        if (!row) throw new Error('Could not find Chè sen nhãn lồng more-dish button');
        row.querySelector('button[data-act="more-dish"]').click();
      });
      await sleep(120);
      await clickByText(adminPage, ['Xoá món khỏi menu…', 'Xoá món'], { selector: '#adm-more-menu button' });
      await adminPage.waitForSelector('#confirm-safety-chk', { visible: true, timeout: 4000 });
      assert.strictEqual(await adminPage.$eval('#btn-confirm-ok', (b) => b.disabled), true, '#btn-confirm-ok must start disabled');
      await adminPage.$eval('#confirm-safety-chk', (el) => el.click());
      await adminPage.$eval('#btn-confirm-ok', (el) => el.click());
      await custPage.waitForFunction(
        () => !(document.getElementById('ov-grid')?.innerText || '').includes('Chè sen nhãn lồng'),
        { timeout: 6000 }
      );

      // 4. Multi-period (Theo Ngày, Theo Tháng, Theo Năm) analytics & Year .xlsx verification
      const revDay = assertJsonOk(await ctx.request('GET', '/api/admin/revenue?period=day'), 200);
      const revMonth = assertJsonOk(
        await ctx.request('GET', '/api/admin/revenue?period=month'),
        200
      );
      const revYear = assertJsonOk(await ctx.request('GET', '/api/admin/revenue?period=year'), 200);

      assert.ok(
        0 < revDay.kpis.revenue &&
          revDay.kpis.revenue <= revMonth.kpis.revenue &&
          revMonth.kpis.revenue <= revYear.kpis.revenue
      );

      await ensureAdminTab(adminPage, 'revenue');

      await clickByText(adminPage, ['Theo Ngày', 'Ngày']);
      await waitForText(
        adminPage,
        [revDay.kpis.revenue.toLocaleString('vi-VN'), String(revDay.kpis.revenue)],
        { mode: 'any' }
      );

      await clickByText(adminPage, ['Theo Tháng', 'Tháng']);
      await waitForText(
        adminPage,
        [revMonth.kpis.revenue.toLocaleString('vi-VN'), String(revMonth.kpis.revenue)],
        { mode: 'any' }
      );

      await clickByText(adminPage, ['Theo Năm', 'Năm']);
      await waitForText(
        adminPage,
        [revYear.kpis.revenue.toLocaleString('vi-VN'), String(revYear.kpis.revenue)],
        { mode: 'any' }
      );

      const yearXlsxPath = await captureDownload(
        ctx.downloadDir,
        () => clickByText(adminPage, ['Xuất file Excel', 'Xuất Excel', 'Tải Excel', '.xlsx']),
        (f) => f.toLowerCase().endsWith('.xlsx')
      );
      const yearReport = verifyXlsxFile(yearXlsxPath);
      assert.deepStrictEqual(yearReport.sheets, EXPECTED_XLSX_SHEETS);
      assert.strictEqual(yearReport.invoiceRowCount, Number(revYear.kpis.invoiceCount));
      assert.strictEqual(yearReport.invoiceGrandSum, Number(revYear.kpis.revenue));

      adminMon.assertClean('T4-06 adminPage');
      landMon.assertClean('T4-06 landingPage');
      custMon.assertClean('T4-06 custPage');
      posMon.assertClean('T4-06 posPage');
    },
  },
];

module.exports = {
  tier: 4,
  name: 'Real-World Multi-Screen Browser Application Scenarios (Puppeteer Headless Chrome)',
  tests,
  addDishInPosUi,
};
