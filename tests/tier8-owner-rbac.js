'use strict';

const assert = require('node:assert/strict');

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

const tests = [
  {
    id: 'T8-01',
    tier: 8,
    feature: 'F12',
    features: ['F10', 'F12'],
    name: 'NV00 Owner role supremacy: is_owner=true, all 32/32 permissions, valid Override PIN & /api/admin/permissions catalog',
    async fn(ctx) {
      const owner = await loginAs(ctx.baseUrl, 'NV00', '999999');
      assert.strictEqual(owner.staff.role, 'owner');
      assert.strictEqual(owner.staff.is_owner, true);
      const perms = owner.res.json.permissions || owner.staff.permissions || [];
      assert.strictEqual(perms.length, 32, `Owner must hold all 32 permissions, got ${perms.length}`);
      assert.ok(perms.includes('action:permissions_manage'), 'Owner must include action:permissions_manage');

      // Owner PIN works as Manager Override PIN for cashier cancel
      const cashier = await loginAs(ctx.baseUrl, 'NV02', '234567');
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '01',
          items: [{ item_id: 'pho-bo', qty: 1 }],
        }, asHeaders(cashier)),
        'cashier create order for owner override'
      );
      const orderId = (ord.order || ord).id;
      assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/cancel`, {
          reason: 'Chủ quán duyệt huỷ',
          override_pin: '999999',
        }, asHeaders(cashier)),
        'owner PIN accepted as override_pin'
      );

      // GET /api/admin/permissions returns 32 catalog entries & 5 configurable roles
      const permRes = assert2xxOk(
        await ctx.request('GET', '/api/admin/permissions', undefined, asHeaders(owner)),
        'owner GET /api/admin/permissions'
      );
      assert.strictEqual((permRes.catalog || []).length, 32, 'Expected 32 catalog permissions');
      assert.deepStrictEqual(
        permRes.configurable_roles,
        ['manager', 'cashier', 'chef', 'kitchen', 'hall']
      );

      // Demo hints list NV00 first
      const hints = assert2xxOk(await ctx.request('GET', '/api/auth/demo-hints'), 'demo hints');
      assert.ok(hints.accounts && hints.accounts[0] && hints.accounts[0].staff_code === 'NV00', 'Expected NV00 first in demo hints');
    },
  },
  {
    id: 'T8-02',
    tier: 8,
    feature: 'F12',
    features: ['F10', 'F12'],
    name: 'Anti-privilege-escalation: manager blocked from editing/deleting/resetting NV00, assigning owner role, or editing permissions; owner cannot self-demote',
    async fn(ctx) {
      const owner = await loginAs(ctx.baseUrl, 'NV00', '999999');
      const mgr = await loginAs(ctx.baseUrl, 'NV01', '123456');
      const ownerId = owner.staff.id;
      const mgrId = mgr.staff.id;

      // 1. Manager cannot create staff with role='owner'
      const createOwner = await ctx.request('POST', '/api/admin/staff', {
        staff_code: 'NV98',
        name: 'Fake Owner',
        role: 'owner',
        pin: '135790',
      }, asHeaders(mgr));
      assertError(createOwner, 403, 'OWNER_ONLY', 'manager cannot create owner');

      // 2. Manager cannot edit, deactivate, reset PIN, or delete NV00
      const editOwner = await ctx.request('PATCH', `/api/admin/staff/${ownerId}`, { name: 'Hacked' }, asHeaders(mgr));
      assertError(editOwner, 403, 'OWNER_PROTECTED', 'manager cannot edit owner');

      const resetOwnerPin = await ctx.request('PATCH', `/api/admin/staff/${ownerId}`, { pin: '246810' }, asHeaders(mgr));
      assertError(resetOwnerPin, 403, 'OWNER_PROTECTED', 'manager cannot reset owner PIN');

      const delOwner = await ctx.request('DELETE', `/api/admin/staff/${ownerId}`, undefined, asHeaders(mgr));
      assertError(delOwner, 403, 'OWNER_PROTECTED', 'manager cannot delete owner');

      // 3. Manager cannot promote self to owner
      const selfPromote = await ctx.request('PATCH', `/api/admin/staff/${mgrId}`, { role: 'owner' }, asHeaders(mgr));
      assertError(selfPromote, 403, 'OWNER_ONLY', 'manager cannot promote self to owner');

      // 4. Manager cannot view/modify role_permissions or staff custom_permissions
      const getPerms = await ctx.request('GET', '/api/admin/permissions', undefined, asHeaders(mgr));
      assert.strictEqual(getPerms.status, 403, 'manager must not read /api/admin/permissions by default');

      const putRole = await ctx.request('PUT', '/api/admin/permissions/roles/cashier', {
        permissions: ['view:admin'],
      }, asHeaders(mgr));
      assertError(putRole, 403, 'OWNER_ONLY', 'manager cannot edit role permissions');

      const putStaff = await ctx.request('PUT', `/api/admin/permissions/staff/${mgrId}`, {
        custom_permissions: { 'action:permissions_manage': 'allow' },
      }, asHeaders(mgr));
      assertError(putStaff, 403, 'OWNER_ONLY', 'manager cannot edit custom permissions');

      // 5. Owner cannot self-demote or self-delete
      const selfDemote = await ctx.request('PATCH', `/api/admin/staff/${ownerId}`, { role: 'manager' }, asHeaders(owner));
      assertError(selfDemote, 403, 'OWNER_PROTECTED', 'owner cannot self-demote');

      const selfDelete = await ctx.request('DELETE', `/api/admin/staff/${ownerId}`, undefined, asHeaders(owner));
      assertError(selfDelete, 403, 'OWNER_PROTECTED', 'owner cannot self-delete');
    },
  },
  {
    id: 'T8-03',
    tier: 8,
    feature: 'F12',
    features: ['F10', 'F12'],
    name: 'Custom per-staff grants & denies: NV02 granted view:admin+admin:menu, denied action:pos_checkout, then restored via inherit + audit',
    async fn(ctx) {
      const owner = await loginAs(ctx.baseUrl, 'NV00', '999999');
      const cashier = await loginAs(ctx.baseUrl, 'NV02', '234567');
      const cashierId = cashier.staff.id;

      // 1. Before grant: cashier cannot GET /api/admin/menu
      const preMenu = await ctx.request('GET', '/api/admin/menu', undefined, asHeaders(cashier));
      assert.strictEqual(preMenu.status, 403, 'cashier must be denied /api/admin/menu before grant');

      // 2. Owner grants view:admin + admin:menu AND denies action:pos_checkout
      assert2xxOk(
        await ctx.request('PUT', `/api/admin/permissions/staff/${cashierId}`, {
          custom_permissions: {
            'view:admin': 'allow',
            'admin:menu': 'allow',
            'action:pos_checkout': 'deny',
          },
        }, asHeaders(owner)),
        'owner sets custom permissions for NV02'
      );

      // 3. Cashier CAN now access /api/admin/menu, STILL CANNOT access staff/reports/settings
      assert2xxOk(await ctx.request('GET', '/api/admin/menu', undefined, asHeaders(cashier)), 'NV02 granted admin:menu');
      for (const blockedEp of ['/api/admin/staff', '/api/admin/revenue', '/api/admin/settings']) {
        const r = await ctx.request('GET', blockedEp, undefined, asHeaders(cashier));
        assert.strictEqual(r.status, 403, `NV02 must remain blocked from ${blockedEp}`);
      }

      // 4. Cashier is NOW denied action:pos_checkout
      const ord = assert2xxOk(
        await ctx.request('POST', '/api/orders', {
          table_code: '02',
          items: [{ item_id: 'tra-chanh', qty: 1 }],
        }, asHeaders(cashier)),
        'create order for checkout deny test'
      );
      const orderId = (ord.order || ord).id;
      const deniedCo = await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
        payment_method: 'cash',
        amount_received: 50000,
        unserved_action: 'serve_all',
      }, asHeaders(cashier));
      assert.strictEqual(deniedCo.status, 403, `NV02 denied action:pos_checkout should return 403, got ${deniedCo.status}`);

      // 5. Restore to inherit -> checkout works again
      assert2xxOk(
        await ctx.request('PUT', `/api/admin/permissions/staff/${cashierId}`, {
          custom_permissions: { 'action:pos_checkout': 'inherit' },
        }, asHeaders(owner)),
        'restore NV02 custom permissions'
      );
      assert2xxOk(
        await ctx.request('POST', `/api/orders/${orderId}/checkout`, {
          payment_method: 'cash',
          amount_received: 50000,
          unserved_action: 'serve_all',
        }, asHeaders(cashier)),
        'NV02 checkout works again after inherit restore'
      );

      // 6. Audit log recorded permissions.staff_update
      const audit = assert2xxOk(
        await ctx.request('GET', '/api/admin/audit-logs?action=permissions.staff_update&limit=10', undefined, asHeaders(owner)),
        'check permissions.staff_update audit log'
      );
      assert.ok((audit.items || []).some((l) => l.action === 'permissions.staff_update' && l.actor_code === 'NV00'));
    },
  },
  {
    id: 'T8-04',
    tier: 8,
    feature: 'F12',
    features: ['F10', 'F12'],
    name: 'Role matrix customization: owner grants admin:promos to cashier role, blocks editing owner role, restores defaults + audit',
    async fn(ctx) {
      const owner = await loginAs(ctx.baseUrl, 'NV00', '999999');
      const cashier = await loginAs(ctx.baseUrl, 'NV02', '234567');

      const permState = assert2xxOk(
        await ctx.request('GET', '/api/admin/permissions', undefined, asHeaders(owner)),
        'get role permission defaults'
      );
      const defaultCashier = permState.default_role_permissions.cashier.slice();

      // 1. Blocked editing 'owner' role
      const blockOwnerRole = await ctx.request('PUT', '/api/admin/permissions/roles/owner', {
        permissions: ['view:clock'],
      }, asHeaders(owner));
      assertError(blockOwnerRole, 403, 'OWNER_PROTECTED', 'cannot modify owner role permissions');

      // 2. Grant admin:promos to cashier role
      const updatedCashier = Array.from(new Set([...defaultCashier, 'admin:promos']));
      assert2xxOk(
        await ctx.request('PUT', '/api/admin/permissions/roles/cashier', {
          permissions: updatedCashier,
        }, asHeaders(owner)),
        'grant admin:promos to cashier role'
      );

      // 3. Cashier can now call GET /api/admin/promotions
      assert2xxOk(
        await ctx.request('GET', '/api/admin/promotions', undefined, asHeaders(cashier)),
        'cashier accesses /api/admin/promotions after role grant'
      );

      // 4. Restore default cashier role permissions -> blocked again
      assert2xxOk(
        await ctx.request('PUT', '/api/admin/permissions/roles/cashier', {
          permissions: defaultCashier,
        }, asHeaders(owner)),
        'restore default cashier role permissions'
      );
      const afterRestore = await ctx.request('GET', '/api/admin/promotions', undefined, asHeaders(cashier));
      assert.strictEqual(afterRestore.status, 403, 'cashier must lose /api/admin/promotions after restore');

      // 5. Audit log recorded permissions.role_update
      const audit = assert2xxOk(
        await ctx.request('GET', '/api/admin/audit-logs?action=permissions.role_update&limit=10', undefined, asHeaders(owner)),
        'check permissions.role_update audit log'
      );
      assert.ok((audit.items || []).some((l) => l.action === 'permissions.role_update' && l.actor_code === 'NV00'));
    },
  },
  {
    id: 'T8-05',
    tier: 8,
    feature: 'F12',
    features: ['F10', 'F12'],
    name: 'UI verification: NV00 Owner login & gold badge, 32x6 matrix & #dlg-staff-perms, NV02 limited to only Thực đơn tab on /admin sidebar',
    async fn(ctx) {
      const owner = await loginAs(ctx.baseUrl, 'NV00', '999999');
      const cashier = await loginAs(ctx.baseUrl, 'NV02', '234567');

      // 1. Unauthenticated /admin shows NV00 demo chip -> login with NV00 / 999999
      const { page: oPage, monitor: oMon } = await ctx.newPage({ width: 1440, height: 900, anonymous: true });
      await oMon.allowStatuses([401], async () => {
        await oPage.goto(`${ctx.baseUrl}/admin`, { waitUntil: 'networkidle0', timeout: 15000 });
        await oPage.waitForSelector('#hv-auth-gate', { timeout: 6000 });
        await waitForText(oPage, ['NV00'], { selector: '#hv-auth-gate', timeout: 5000 });
        await oPage.evaluate(() => {
          const code = document.getElementById('hv-login-code');
          if (code) { code.value = 'NV00'; code.dispatchEvent(new Event('input', { bubbles: true })); }
        });
        for (const d of ['9', '9', '9', '9', '9', '9']) {
          await oPage.click(`#hv-auth-gate .hv-key[data-key="${d}"]`);
        }
        await sleep(120);
        const submitBtn = await oPage.$('#hv-auth-submit, #hv-login-submit, #hv-auth-gate .hv-btn-primary');
        if (submitBtn) await submitBtn.click().catch(() => {});
        await oPage.waitForFunction(() => !document.getElementById('hv-auth-gate'), { timeout: 8000 });
      });

      // Verify Owner gold badge & #subtab-staff-perms matrix
      await oPage.waitForSelector('#hv-staff-pill-btn', { timeout: 6000 });
      const ownerBadge = await oPage.evaluate(() => {
        const wrap = document.getElementById('hv-staff-wrap');
        const txt = document.getElementById('hv-staff-pill-btn')?.textContent || '';
        return { isOwnerCls: Boolean(wrap && wrap.querySelector('.is-owner')), txt };
      });
      assert.ok(ownerBadge.txt.includes('NV00'), `Expected NV00 in owner pill, got '${ownerBadge.txt}'`);
      assert.strictEqual(ownerBadge.isOwnerCls, true, 'Expected gold .is-owner badge on NV00');

      await oPage.waitForSelector('#tab-btn-staff', { visible: true, timeout: 6000 });
      await oPage.click('#tab-btn-staff');
      await oPage.waitForSelector('#subtab-staff-perms', { visible: true, timeout: 6000 });
      await oPage.click('#subtab-staff-perms');
      await sleep(300);
      const matrixInfo = await oPage.evaluate(() => {
        const pane = document.getElementById('staff-pane-perms');
        return {
          visible: Boolean(pane && !pane.hidden),
          hasOwnerCol: Boolean(pane && (pane.textContent || '').includes('Chủ quán')),
          rows: pane ? pane.querySelectorAll('tbody tr').length : 0,
        };
      });
      assert.strictEqual(matrixInfo.visible, true, 'Expected #staff-pane-perms visible');
      assert.strictEqual(matrixInfo.hasOwnerCol, true, 'Expected Chủ quán column in matrix');
      assert.ok(matrixInfo.rows >= 32, `Expected >= 32 permission rows in matrix, got ${matrixInfo.rows}`);

      // Open #dlg-staff-perms on NV02 row
      await oPage.click('#subtab-staff-list');
      await sleep(200);
      await oPage.evaluate(() => {
        const btns = [...document.querySelectorAll('#staff-pane-list button')];
        const b = btns.find((el) => (el.textContent || '').trim() === 'Phân quyền');
        if (b) b.click();
      });
      await oPage.waitForFunction(() => Boolean(document.getElementById('dlg-staff-perms')?.open), { timeout: 5000 });
      const dlgText = await oPage.evaluate(() => document.getElementById('dlg-staff-perms')?.textContent || '');
      assert.ok(dlgText.includes('Mặc định') && dlgText.includes('Cho phép') && dlgText.includes('Chặn'), 'Expected 3-state controls inside #dlg-staff-perms');
      oMon.assertClean('/admin NV00 owner matrix');
      await oPage.close();

      // 2. Grant NV02 ONLY view:admin + admin:menu -> verify sidebar shows ONLY Thực đơn tab!
      assert2xxOk(
        await ctx.request('PUT', `/api/admin/permissions/staff/${cashier.staff.id}`, {
          custom_permissions: { 'view:admin': 'allow', 'admin:menu': 'allow' },
        }, asHeaders(owner)),
        'grant NV02 view:admin + admin:menu'
      );

      const { page: cPage, monitor: cMon } = await ctx.newPage({ width: 1440, height: 900, anonymous: true });
      await cPage.setCookie({ name: cashier.cookieName, value: cashier.token, url: ctx.baseUrl, httpOnly: true, sameSite: 'Lax' });
      await cPage.goto(`${ctx.baseUrl}/admin`, { waitUntil: 'networkidle0', timeout: 15000 });
      await cPage.waitForSelector('.adm-sidebar', { timeout: 6000 });
      await sleep(300);
      const visibleTabs = await cPage.evaluate(() => {
        return [...document.querySelectorAll('.adm-sidebar [data-tab]')]
          .filter((el) => !el.hidden && getComputedStyle(el).display !== 'none')
          .map((el) => el.getAttribute('data-tab'));
      });
      assert.deepStrictEqual(visibleTabs, ['menu'], `Expected NV02 sidebar to show ONLY ['menu'], got ${JSON.stringify(visibleTabs)}`);
      cMon.assertClean('/admin NV02 single-tab sidebar');
      await cPage.close();
    },
  },
];

module.exports = {
  tier: 8,
  name: 'Owner Role Supremacy, 32-Key Granular Permissions & Anti-Privilege-Escalation',
  tests,
};
