/* ==========================================================================
   Hương Việt — Cashier POS & Printable Invoice Logic (pos.js)
   ========================================================================== */
(function () {
  'use strict';

  const HV = window.HVClient;
  const esc = HV.escapeHtml;
  const fold = HV.fold;

  function triggerPrint() {
    if (typeof window.print === 'function') {
      window.print();
    }
  }

  /* ---------------- M5 Deferred Ops Auth & Payment Takeover Helpers ---------------- */
  function getCurrentStaff() {
    if (!HV.auth) return null;
    if (typeof HV.auth.current === 'function') return HV.auth.current();
    if (typeof HV.auth.getStaff === 'function') return HV.auth.getStaff();
    return null;
  }

  function staffHasAnyPerm(staff, permOrList) {
    if (!staff) return false;
    if (HV.auth && typeof HV.auth.isOwner === 'function' && HV.auth.isOwner(staff)) return true;
    if (!permOrList) return true;
    const list = Array.isArray(permOrList) ? permOrList : [permOrList];
    return list.some((p) => HV.auth && typeof HV.auth.can === 'function' && HV.auth.can(p, staff));
  }

  function formatCashierLabel(staff) {
    if (!staff) return '';
    return `${staff.staff_code || 'NV'} · ${staff.name || ''}`.trim();
  }

  function renderTakeoverCashierBanners() {
    const st = getCurrentStaff();
    const labelText = st
      ? `Thu ngân tiếp quản: ${formatCashierLabel(st)}`
      : 'Thu ngân tiếp quản: Chưa đăng nhập';
    const pairs = [
      ['checkout-cashier-bar', 'checkout-cashier-label', 'btn-checkout-switch-cashier'],
      ['split-cashier-bar', 'split-cashier-label', 'btn-split-switch-cashier'],
      ['qrpay-cashier-bar', 'qrpay-cashier-label', 'btn-qrpay-switch-cashier'],
    ];
    for (const [barId, lblId, btnId] of pairs) {
      const bar = document.getElementById(barId);
      const lbl = document.getElementById(lblId);
      const btn = document.getElementById(btnId);
      if (bar) bar.classList.toggle('is-unauth', !st);
      if (lbl) lbl.textContent = labelText;
      if (btn) btn.textContent = st ? 'Đổi thu ngân' : 'Quét thẻ thu ngân';
    }
  }

  async function ensurePosStepUp({
    permission = null,
    anyPermission = null,
    isPaymentTakeover = false,
    allowSwitch = false,
    title = 'Xác thực nhân viên để tiếp tục',
    subtitle = 'Quét thẻ QR nhân viên (RSA + AES-256) để thực hiện thao tác bảo mật.',
  } = {}) {
    const permSpec = anyPermission || permission;
    const cur = getCurrentStaff();
    if (!allowSwitch && cur && staffHasAnyPerm(cur, permSpec)) {
      return cur;
    }
    if (!HV.auth || typeof HV.auth.requireStepUp !== 'function') {
      HV.toast('Vui lòng đăng nhập nhân viên để thực hiện thao tác này.', 'warn');
      return null;
    }
    const staff = await HV.auth.requireStepUp({
      permission: typeof permission === 'string' ? permission : undefined,
      anyPermission: Array.isArray(anyPermission) ? anyPermission : undefined,
      isPaymentTakeover,
      allowSwitch: allowSwitch || Boolean(cur),
      title,
      reason: subtitle,
      subtitle,
    });
    if (!staff) return null;
    renderTakeoverCashierBanners();
    return staff;
  }

  async function handleSwitchCashier(mode) {
    const isQr = mode === 'qrpay';
    const perm = isQr ? 'action:pos_qr_verify' : 'action:pos_checkout';
    const staff = await ensurePosStepUp({
      permission: perm,
      isPaymentTakeover: true,
      allowSwitch: true,
      title: 'Đổi thu ngân tiếp quản thanh toán',
      subtitle: 'Quét thẻ QR của thu ngân mới để tiếp quản phiên thanh toán này.',
    });
    if (staff) {
      renderTakeoverCashierBanners();
      HV.toast(`Thu ngân ${formatCashierLabel(staff)} đã tiếp quản thanh toán.`, 'success');
    }
  }

  function attachOverrideAuth(payload, ovAuth) {
    if (!ovAuth) return payload;
    if (typeof ovAuth === 'string') {
      payload.override_pin = ovAuth;
    } else if (typeof ovAuth === 'object') {
      if (ovAuth.pin) payload.override_pin = ovAuth.pin;
      if (ovAuth.qr_token) payload.override_qr_token = ovAuth.qr_token;
      else if (ovAuth.override_qr_token) payload.override_qr_token = ovAuth.override_qr_token;
    }
    return payload;
  }

  const state = {
    settings: {
      restaurant_name: 'NHÀ HÀNG HƯƠNG VIỆT',
      restaurant_address: '38 Hàng Hành, Hoàn Kiếm, Hà Nội',
      restaurant_phone: '024 3825 8899',
      default_vat_rate: 8,
      default_service_rate: 0,
    },
    tables: [],
    menu: [],
    openOrders: [],
    alerts: [],
    reservations: [],
    promotions: [],
    storeSettings: null,
    stagedItems: [], // [{ dishId, name, price, portion, qty, note }]
    zoneFilter: 'Tất cả',
    statusFilter: 'all',
    menuCat: 'Tất cả',
    menuSearch: '',
    floorPage: 0,
    menuPage: 0,
    // Active selection: { kind: 'table', tableCode: '05' } | { kind: 'takeaway', orderId: 12 } | { kind: 'takeaway_draft' } | null
    selection: null,
    activeOrder: null,
    voidTargetItem: null,
    payMethod: 'cash',
    splitMethod: 'cash',
    lastInvoice: null,
    pendingApprovals: [],
    currentShift: null,
    currentShiftLive: null,
    cmovKind: 'cash_in',
    adjInvoice: null,
    adjMode: 'discount_adjust',
    qrPayments: [],
    qrPayPendingCount: 0,
    payAtTableTtsEnabled: true,
    busy: false,
    busyKeys: new Set(),
    idemKeys: new Map(),
  };

  function getPosIdemKey(bucket, sig) {
    const prev = state.idemKeys.get(bucket);
    if (prev && prev.sig === sig && prev.key) return prev.key;
    const key = HV.newIdempotencyKey ? HV.newIdempotencyKey(`pos-${bucket}`) : `pos-${bucket}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
    state.idemKeys.set(bucket, { sig, key });
    return key;
  }

  function clearPosIdemKey(bucket) {
    state.idemKeys.delete(bucket);
  }

  const dom = {
    alertsStrip: document.getElementById('pos-alerts-strip'),
    rsvCount: document.getElementById('pos-rsv-count'),
    takeawayWrap: document.getElementById('pos-takeaway-wrap'),
    takeawayList: document.getElementById('pos-takeaway-list'),
    zoneChips: document.getElementById('pos-zone-chips'),
    statusChips: document.getElementById('pos-status-chips'),
    floorGrid: document.getElementById('pos-floor-grid'),
    menuSearch: document.getElementById('pos-menu-search'),
    menuCats: document.getElementById('pos-menu-cats'),
    menuGrid: document.getElementById('pos-menu-grid'),
    instantServe: document.getElementById('pos-instant-serve'),
    dlgAddItem: document.getElementById('dlg-pos-add-item'),
    addTargetLabel: document.getElementById('pos-add-target-label'),
    stagedCount: document.getElementById('pos-staged-count'),
    stagedList: document.getElementById('pos-staged-list'),
    stagedEmpty: document.getElementById('pos-staged-empty'),
    stagedSubtotal: document.getElementById('pos-staged-subtotal'),
    btnClearStaged: document.getElementById('btn-clear-staged'),
    btnConfirmStaged: document.getElementById('btn-confirm-add-staged'),
    dlgShift: document.getElementById('dlg-pos-shift'),
    shiftBody: document.getElementById('pos-shift-body'),
    billEmpty: document.getElementById('pos-bill-empty'),
    billActive: document.getElementById('pos-bill-active'),
    billTitle: document.getElementById('bill-title'),
    billStatusBadge: document.getElementById('bill-status-badge'),
    billSubmeta: document.getElementById('bill-submeta'),
    tableRsvBox: document.getElementById('pos-table-rsv-box'),
    orderOps: document.getElementById('pos-order-ops'),
    billLines: document.getElementById('pos-bill-lines'),
    linesEmpty: document.getElementById('pos-lines-empty'),
    pricingBox: document.getElementById('pos-pricing-box'),
    billItemCount: document.getElementById('bill-item-count'),
    billSubtotal: document.getElementById('bill-subtotal'),
    billDiscountAmt: document.getElementById('bill-discount-amt'),
    discountType: document.getElementById('discount-type'),
    discountValue: document.getElementById('discount-value'),
    serviceRate: document.getElementById('service-rate'),
    billServiceAmt: document.getElementById('bill-service-amt'),
    vatRate: document.getElementById('vat-rate'),
    billVatAmt: document.getElementById('bill-vat-amt'),
    billGrandTotal: document.getElementById('bill-grand-total'),
    // Dialogs
    dlgVoid: document.getElementById('dlg-void'),
    voidItemLabel: document.getElementById('void-item-label'),
    voidReason: document.getElementById('void-reason'),
    dlgMove: document.getElementById('dlg-move'),
    moveSelect: document.getElementById('move-target-select'),
    moveChips: document.getElementById('move-target-chips'),
    dlgMerge: document.getElementById('dlg-merge'),
    mergeSelect: document.getElementById('merge-target-select'),
    mergeChips: document.getElementById('merge-target-chips'),
    dlgCancelOrder: document.getElementById('dlg-cancel-order'),
    cancelOrderReason: document.getElementById('cancel-order-reason'),
    dlgSplit: document.getElementById('dlg-split'),
    splitTbody: document.getElementById('split-items-tbody'),
    splitMethodChips: document.getElementById('split-method-chips'),
    splitPreviewTotal: document.getElementById('split-preview-total'),
    dlgCheckout: document.getElementById('dlg-checkout'),
    checkoutGrandTotal: document.getElementById('checkout-grand-total'),
    checkoutMethodChips: document.getElementById('checkout-method-chips'),
    checkoutCashBox: document.getElementById('checkout-cash-box'),
    cashTendered: document.getElementById('cash-tendered'),
    checkoutChangeDue: document.getElementById('checkout-change-due'),
    checkoutTransferBox: document.getElementById('checkout-transfer-box'),
    checkoutQrSvg: document.getElementById('checkout-qr-svg'),
    checkoutBankInfo: document.getElementById('checkout-bank-info'),
    checkoutUnservedBox: document.getElementById('checkout-unserved-box'),
    dlgReservations: document.getElementById('dlg-reservations'),
    rsvList: document.getElementById('pos-rsv-list'),
    dlgHistory: document.getElementById('dlg-history'),
    historyList: document.getElementById('pos-history-list'),
    dlgReceipt: document.getElementById('dlg-receipt'),
    receiptPreview: document.getElementById('receipt-screen-preview'),
    printArea: document.getElementById('invoice-print-area'),
    soundBtn: document.getElementById('pos-sound-btn'),
  };

  function openDialog(dlg) {
    if (!dlg) return;
    if (!dlg.open) {
      try {
        dlg.showModal();
      } catch (_) {
        dlg.setAttribute('open', '');
      }
    }
  }

  function closeDialog(dlg) {
    if (!dlg) return;
    if (dlg.open) {
      try {
        dlg.close();
      } catch (_) {
        dlg.removeAttribute('open');
      }
    }
  }

  function getTotals(order) {
    if (!order) {
      return {
        subtotal: 0,
        discount_type: 'amount',
        discount_value: 0,
        discount_amount: 0,
        service_rate: 0,
        service_amount: 0,
        vat_rate: 0,
        vat_amount: 0,
        grand_total: 0,
        active_item_count: 0,
      };
    }
    const t = order.totals || {};
    return {
      subtotal: Number(t.subtotal ?? order.subtotal ?? 0),
      discount_type: order.discount_type || t.discount_type || 'amount',
      discount_value: Number(order.discount_value ?? t.discount_value ?? 0),
      discount_amount: Number(t.discount_amount ?? order.discount_amount ?? 0),
      service_rate: Number(order.service_rate ?? t.service_rate ?? 0),
      service_amount: Number(t.service_amount ?? order.service_amount ?? 0),
      vat_rate: Number(order.vat_rate ?? t.vat_rate ?? 0),
      vat_amount: Number(t.vat_amount ?? order.vat_amount ?? 0),
      grand_total: Number(t.grand_total ?? order.grand_total ?? 0),
      active_item_count: Number(t.active_item_count ?? t.item_count ?? 0),
    };
  }

  function upsertOpenOrder(order) {
    if (!order || !order.id) return;
    const idx = state.openOrders.findIndex((o) => Number(o.id) === Number(order.id));
    if (order.status !== 'open') {
      if (idx >= 0) state.openOrders.splice(idx, 1);
      if (state.activeOrder && Number(state.activeOrder.id) === Number(order.id)) {
        state.activeOrder = null;
      }
      return;
    }
    if (idx >= 0) state.openOrders[idx] = order;
    else state.openOrders.push(order);

    if (state.activeOrder && Number(state.activeOrder.id) === Number(order.id)) {
      state.activeOrder = order;
    } else if (
      state.selection &&
      state.selection.kind === 'table' &&
      String(order.table_code) === String(state.selection.tableCode)
    ) {
      state.activeOrder = order;
    }
  }

  function reconcileActiveOrderFromState() {
    if (!state.selection) {
      state.activeOrder = null;
      return;
    }
    if (state.selection.kind === 'takeaway_draft') {
      state.activeOrder = null;
      return;
    }
    if (state.selection.kind === 'takeaway') {
      const hit = state.openOrders.find(
        (o) => Number(o.id) === Number(state.selection.orderId) && o.status === 'open'
      );
      state.activeOrder = hit || null;
      if (!hit) state.selection = null;
      return;
    }
    if (state.selection.kind === 'table') {
      const code = String(state.selection.tableCode);
      const tRow = state.tables.find((t) => String(t.code) === code);
      if (!tRow) {
        state.selection = null;
        state.activeOrder = null;
        return;
      }
      const hit = state.openOrders.find(
        (o) => o.status === 'open' && String(o.table_code) === code
      );
      state.activeOrder = hit || null;
    }
  }

  /* ---------------- Rendering: Alerts, QR Approvals, Takeaway, Floor & Menu ---------------- */
  function orderNeedsQrApproval(order) {
    if (!order) return false;
    if (order.status === 'pending_approval') return true;
    return Array.isArray(order.items) && order.items.some((i) => i && i.status === 'pending_approval');
  }

  function upsertPendingApproval(order) {
    if (!order || !order.id) return;
    const idx = state.pendingApprovals.findIndex((o) => Number(o.id) === Number(order.id));
    if (orderNeedsQrApproval(order)) {
      if (idx >= 0) state.pendingApprovals[idx] = order;
      else state.pendingApprovals.push(order);
    } else if (idx >= 0) {
      state.pendingApprovals.splice(idx, 1);
    }
  }

  function renderAlertsStrip() {
    const pending = state.alerts.filter((a) => a && a.status === 'pending');
    const approvals = state.pendingApprovals.filter(orderNeedsQrApproval);
    if (pending.length === 0 && approvals.length === 0) {
      dom.alertsStrip.hidden = true;
      dom.alertsStrip.innerHTML = '';
      return;
    }
    dom.alertsStrip.hidden = false;

    const approvalHtml = approvals
      .map((ord) => {
        const items = (ord.items || []).filter((i) => i && i.status !== 'cancelled');
        const qtySum = items.reduce((s, i) => s + (Number(i.qty) || 1), 0);
        const est = Number(ord.totals?.grand_total ?? ord.totals?.subtotal ?? ord.subtotal ?? 0);
        return `
          <div class="hv-approval-banner pos-alert-row" data-code="${esc(ord.table_code)}" data-approval-order-id="${ord.id}">
            <div>
              <span class="hv-approval-badge">Duyệt đơn QR</span>
              <strong>Bàn ${esc(ord.table_code)}</strong> · <span>${qtySum} phần${est > 0 ? ` · ${HV.vnd(est)}` : ''}</span>
            </div>
            <div class="hv-chips">
              <button type="button" class="hv-btn hv-btn-sm hv-btn-green" data-approve-qr="${ord.id}">Duyệt vào bếp</button>
              <button type="button" class="hv-btn hv-btn-sm hv-btn-danger" data-reject-qr="${ord.id}">Từ chối spam</button>
            </div>
          </div>
        `;
      })
      .join('');

    const alertHtml = pending
      .map((al) => {
        const isBill = al.type === 'request_bill';
        const labelText = isBill ? 'Yêu cầu thanh toán' : 'Gọi nhân viên';
        const labelIcon = HV.morphIcon ? HV.morphIcon(isBill ? 'receipt' : 'bell', { size: 14 }) : '';
        const rawMsg = String(al.message || '').trim();
        const showMsg = rawMsg && fold(rawMsg) !== fold(labelText);
        return `
          <div class="hv-alert-banner pos-alert-row" data-code="${esc(al.table_code)}">
            <div>
              <strong>Bàn ${esc(al.table_code)}</strong> · <span>${labelIcon}${labelText}</span>
              ${showMsg ? ` — <span>${esc(rawMsg)}</span>` : ''}
            </div>
            <div class="hv-chips">
              <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-jump-table="${esc(al.table_code)}">Mở bàn</button>
              <button type="button" class="hv-btn hv-btn-sm hv-btn-gold" data-resolve-alert="${al.id}">Đã hỗ trợ</button>
            </div>
          </div>
        `;
      })
      .join('');

    dom.alertsStrip.innerHTML = approvalHtml + alertHtml;
  }

  function renderTakeawayStrip() {
    const takeaways = state.openOrders.filter(
      (o) => o.status === 'open' && o.order_type === 'takeaway'
    );
    const isDraft = state.selection && state.selection.kind === 'takeaway_draft';
    if (takeaways.length === 0 && !isDraft) {
      dom.takeawayWrap.hidden = true;
      dom.takeawayList.innerHTML = '';
      return;
    }
    dom.takeawayWrap.hidden = false;
    const pills = [];
    if (isDraft) {
      pills.push(
        `<button type="button" class="hv-chip is-active" data-select-draft="1">Đơn mang về mới (0đ)</button>`
      );
    }
    for (const ord of takeaways) {
      const active =
        state.selection &&
        state.selection.kind === 'takeaway' &&
        Number(state.selection.orderId) === Number(ord.id);
      const tot = getTotals(ord);
      pills.push(
        `<button type="button" class="hv-chip${active ? ' is-active' : ''}" data-select-takeaway="${ord.id}">
          Mang về ${esc(ord.order_code)} · ${HV.vnd(tot.grand_total)}
        </button>`
      );
    }
    dom.takeawayList.innerHTML = pills.join('');
  }

  function updateFloorKpis() {
    let emptyC = 0, occC = 0, payC = 0, rsvC = 0, openRev = 0;
    for (const t of state.tables) {
      if (t.status === 'occupied') occC++;
      else if (t.status === 'payment_requested') payC++;
      else if (t.status === 'reserved') rsvC++;
      else emptyC++;
    }
    for (const o of state.openOrders) {
      if (o && o.status === 'open') {
        openRev += getTotals(o).grand_total || getTotals(o).subtotal || 0;
      }
    }
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('kpi-t-empty', String(emptyC));
    set('kpi-t-occ', String(occC));
    set('kpi-t-pay', String(payC));
    set('kpi-t-rsv', String(rsvC));
    set('kpi-t-revenue', HV.vnd(openRev));
  }

  function renderFloorGrid() {
    updateFloorKpis();
    const filtered = state.tables.filter((t) => {
      if (state.zoneFilter !== 'Tất cả' && t.zone !== state.zoneFilter) return false;
      if (state.statusFilter !== 'all' && t.status !== state.statusFilter) return false;
      return true;
    });

    const isDesktop = window.innerWidth >= 900;
    let tPageSize = filtered.length || 1;
    if (isDesktop) {
      const gw = (dom.floorGrid && dom.floorGrid.clientWidth) || 640;
      const gh = (dom.floorGrid && dom.floorGrid.clientHeight) || 460;
      const cols = gw >= 680 ? 4 : 3;
      const rows = gh >= 560 ? 4 : 3;
      tPageSize = cols * rows;
      if (dom.floorGrid) dom.floorGrid.style.setProperty('--pos-t-cols', String(cols));
    } else if (dom.floorGrid) {
      dom.floorGrid.style.setProperty('--pos-t-cols', window.innerWidth <= 520 ? '2' : '3');
    }
    const tTotalPages = Math.max(1, Math.ceil(filtered.length / Math.max(1, tPageSize)));
    if (state.floorPage >= tTotalPages) state.floorPage = tTotalPages - 1;
    if (state.floorPage < 0) state.floorPage = 0;
    const fLabel = document.getElementById('pos-floor-page-label');
    const fPrev = document.getElementById('pos-floor-prev');
    const fNext = document.getElementById('pos-floor-next');
    if (fLabel) fLabel.textContent = `Trang ${state.floorPage + 1} / ${tTotalPages}`;
    if (fPrev) fPrev.disabled = state.floorPage <= 0;
    if (fNext) fNext.disabled = state.floorPage >= tTotalPages - 1;
    const fPager = document.getElementById('pos-floor-pager');
    if (fPager) fPager.hidden = !isDesktop && filtered.length <= 12;

    const visibleTables = isDesktop
      ? filtered.slice(state.floorPage * tPageSize, state.floorPage * tPageSize + tPageSize)
      : filtered;

    dom.floorGrid.innerHTML = visibleTables
      .map((t) => {
        const isSelected =
          state.selection &&
          state.selection.kind === 'table' &&
          String(state.selection.tableCode) === String(t.code);
        const openOrd = state.openOrders.find(
          (o) => o.status === 'open' && String(o.table_code) === String(t.code)
        );
        const summaryOrd = t.active_order || null;
        const runningSubtotal = openOrd
          ? getTotals(openOrd).subtotal
          : summaryOrd
          ? Number(summaryOrd.subtotal ?? summaryOrd.grand_total ?? 0)
          : 0;
        const statusLabel =
          t.status === 'payment_requested'
            ? 'Chờ TT'
            : HV.TABLE_STATUS_LABELS[t.status] || 'Trống';
        const badgeClass =
          t.status === 'occupied'
            ? 'hv-badge-occupied'
            : t.status === 'payment_requested'
            ? 'hv-badge-payment'
            : t.status === 'reserved'
            ? 'hv-badge-reserved'
            : 'hv-badge-empty';

        const customTitle =
          t.name && fold(t.name) !== fold(`Bàn ${t.code}`)
            ? `${t.name} (${t.code})`
            : `Bàn ${t.code}`;

        const hasPendingAlert = state.alerts.some(
          (a) => a && a.status === 'pending' && String(a.table_code) === String(t.code)
        );
        const bellDot = hasPendingAlert
          ? `<span class="pos-t-alert-dot" title="Có yêu cầu từ bàn">${HV.morphIcon ? HV.morphIcon('bell', { size: 11, cls: 'hv-mi-ring' }) : '!'}</span>`
          : '';

        let durHtml = '';
        if (openOrd && openOrd.opened_at) {
          const mins = Math.max(1, Math.floor(HV.elapsedSeconds(openOrd.opened_at) / 60));
          durHtml = `<span class="pos-t-dur">${mins}p</span>`;
        }

        let servedInfo = `${t.seats || 4} ghế`;
        let progressPct = -1;
        if (openOrd && Array.isArray(openOrd.items)) {
          const activeItems = openOrd.items.filter((i) => i.status !== 'cancelled');
          const servedItems = activeItems.filter((i) => i.status === 'served');
          servedInfo = `${servedItems.length}/${activeItems.length} món đã ra`;
          if (activeItems.length > 0) {
            progressPct = Math.round((servedItems.length / activeItems.length) * 100);
          }
        } else if (summaryOrd && summaryOrd.item_count) {
          servedInfo = `${summaryOrd.served_count || 0}/${summaryOrd.item_count} món đã ra`;
          progressPct = Math.round(((summaryOrd.served_count || 0) / summaryOrd.item_count) * 100);
        }

        const progressHtml = progressPct >= 0
          ? `<div class="pos-t-progress" aria-hidden="true"><i style="width:${progressPct}%"></i></div>`
          : '';

        return `
          <button type="button" class="pos-table-card is-${esc(t.status)}${isSelected ? ' is-selected' : ''}" data-table="${esc(t.code)}" data-code="${esc(t.code)}" data-select-table="${esc(t.code)}">
            <div class="pos-t-top">
              <span class="pos-t-code">${esc(customTitle)}</span>
              ${bellDot}
            </div>
            <div class="pos-t-meta-row">
              <span class="hv-badge ${badgeClass}">${esc(statusLabel)}</span>
              ${durHtml}
            </div>
            <span class="pos-t-zone">${esc(t.zone)} · ${esc(servedInfo)}</span>
            ${progressHtml}
            ${runningSubtotal > 0 ? `<span class="pos-t-total">${HV.vnd(runningSubtotal)}</span>` : ''}
          </button>
        `;
      })
      .join('');
  }

  function renderMenuCatalog() {
    if (!dom.menuGrid) return;
    const q = fold(state.menuSearch);
    const items = state.menu.filter((m) => {
      if (!m || Number(m.active) === 0 || m.active === false) return false;
      if (state.menuCat !== 'Tất cả' && m.tab !== state.menuCat) return false;
      if (q && !fold(`${m.name} ${m.cat || ''} ${m.id}`).includes(q)) return false;
      return true;
    });

    dom.menuGrid.innerHTML = items
      .map((dish) => {
        const avail = dish.available !== 0 && dish.available !== false;
        const isCut = Boolean(Number(dish.is_cutout)) && !dish.image_url;
        const src = HV.dishImageSrc ? HV.dishImageSrc(dish) : HV.imgSrc(dish.image_key);
        const staged = state.stagedItems.find((s) => s.dishId === dish.id);
        const stagedQty = staged ? staged.qty : 0;
        return `
          <article class="pos-dish-card${avail ? '' : ' is-soldout'}${stagedQty > 0 ? ' is-staged' : ''}" data-id="${esc(dish.id)}">
            ${stagedQty > 0 ? `<span class="pos-staged-pill">×${stagedQty}</span>` : ''}
            <div class="pos-dish-head">
              <div class="hv-thumb${isCut ? ' is-cutout' : ''}">
                <img src="${esc(src)}" alt="${esc(dish.name)}" loading="lazy">
              </div>
              <div class="pos-dish-info">
                <strong class="pos-dish-name">${esc(dish.name)}</strong>
                <span class="pos-dish-price">${HV.vnd(dish.price)}</span>
              </div>
            </div>
            <div class="pos-dish-foot">
              <span class="pos-dish-portion">${esc(dish.portion || '1 phần')}</span>
              ${
                avail
                  ? `<button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-stage-dish="${esc(dish.id)}">+ Chọn</button>`
                  : `<span class="hv-badge hv-badge-soldout">Hết món</span>`
              }
            </div>
          </article>
        `;
      })
      .join('');
  }

  function renderActiveBill() {
    reconcileActiveOrderFromState();
    const sel = state.selection;
    if (!sel) {
      dom.billEmpty.hidden = false;
      dom.billActive.hidden = true;
      return;
    }

    dom.billEmpty.hidden = true;
    dom.billActive.hidden = false;

    const ord = state.activeOrder;
    let heading = 'Đơn mang về mới';
    let submeta = 'Khách lẻ / Mang về · Chưa gắn bàn';
    let statusText = 'Đang mở';
    let statusBadgeCls = 'hv-badge-occupied';
    let tableObj = null;

    if (sel.kind === 'table') {
      tableObj = state.tables.find((t) => String(t.code) === String(sel.tableCode)) || null;
      heading = tableObj
        ? tableObj.name && fold(tableObj.name) !== fold(`Bàn ${tableObj.code}`)
          ? `${tableObj.name} (${tableObj.code})`
          : `Bàn ${tableObj.code}`
        : `Bàn ${sel.tableCode}`;
      const st = tableObj ? tableObj.status : ord ? 'occupied' : 'empty';
      statusText = HV.TABLE_STATUS_LABELS[st] || 'Trống';
      statusBadgeCls =
        st === 'occupied'
          ? 'hv-badge-occupied'
          : st === 'payment_requested'
          ? 'hv-badge-payment'
          : st === 'reserved'
          ? 'hv-badge-reserved'
          : 'hv-badge-empty';
      submeta = tableObj
        ? `${tableObj.zone} · ${tableObj.seats} ghế${ord ? ' · Mã đơn ' + ord.order_code : ''}`
        : '';
    } else if (sel.kind === 'takeaway' && ord) {
      heading = `Mang về · ${ord.order_code}`;
      submeta = `Khách lẻ mang về · Mở lúc ${HV.formatTime(ord.opened_at)}`;
    }

    dom.billTitle.textContent = heading;
    dom.billStatusBadge.className = `hv-badge ${statusBadgeCls}`;
    dom.billStatusBadge.textContent = statusText;
    dom.billSubmeta.textContent = submeta;
    const partyBtn = document.getElementById('btn-edit-party-size');
    if (partyBtn) {
      partyBtn.hidden = !(sel.kind === 'table' && tableObj);
    }

    // Confirmed reservation check-in banner on reserved table
    const linkedRsv =
      tableObj &&
      state.reservations.find(
        (r) =>
          r.status === 'confirmed' &&
          (Number(r.id) === Number(tableObj.active_reservation_id) ||
            Number(r.table_id) === Number(tableObj.id))
      );
    if (linkedRsv && !ord) {
      dom.tableRsvBox.hidden = false;
      dom.tableRsvBox.innerHTML = `
        <div>
          <strong>Đặt trước: ${esc(linkedRsv.customer_name)}</strong> (${esc(linkedRsv.phone)}) · ${Number(linkedRsv.guest_count) || 2} khách · ${esc(linkedRsv.booking_time)}
        </div>
        <div>
          <button type="button" class="hv-btn hv-btn-sm hv-btn-gold" data-checkin-rsv="${linkedRsv.id}" data-checkin-table="${esc(tableObj.code)}">
            Nhận bàn (Check-in)
          </button>
        </div>
      `;
    } else {
      dom.tableRsvBox.hidden = true;
      dom.tableRsvBox.innerHTML = '';
    }

    if (!ord) {
      dom.orderOps.hidden = true;
      dom.billLines.innerHTML = '';
      dom.linesEmpty.hidden = false;
      dom.pricingBox.hidden = true;
      return;
    }

    const isDineIn = ord.order_type !== 'takeaway';
    dom.orderOps.hidden = false;
    document.getElementById('btn-move-table').hidden = !isDineIn;
    document.getElementById('btn-merge-table').hidden = !isDineIn;

    const activeItems = (ord.items || []).filter((i) => i && i.status !== 'cancelled');
    dom.linesEmpty.hidden = activeItems.length > 0;
    document.getElementById('btn-split-bill').hidden = activeItems.length === 0;

    dom.billLines.innerHTML = activeItems
      .map((item) => {
        const qty = Math.max(1, Number(item.qty) || 1);
        const lineTotal = Math.round(Number(item.unit_price || 0) * qty);
        const stLabel = HV.STATUS_LABELS[item.status] || item.status;
        const stCls =
          item.status === 'served'
            ? 'hv-badge-served'
            : item.status === 'ready_for_hall'
            ? 'hv-badge-ready'
            : item.status === 'cooking'
            ? 'hv-badge-cooking'
            : 'hv-badge-pending';

        const custHtml = HV.renderItemCustomizationHtml
          ? HV.renderItemCustomizationHtml(item, ord)
          : (item.note ? `<span class="hv-muted">Ghi chú: ${esc(item.note)}</span>` : '');

        return `
          <li class="pos-line" data-line-id="${item.id}">
            <div class="pos-line-top">
              <div class="pos-line-title">
                <strong>${esc(item.dish_name)}</strong>
                <div class="pos-line-sub">
                  <span class="hv-badge ${stCls}">${esc(stLabel)}</span>
                  <span>${HV.vnd(item.unit_price)} × ${qty}</span>
                  <span>· Lượt ${Number(item.round_no) || 1}</span>
                </div>
                ${custHtml}
              </div>
              <span class="pos-line-total">${HV.vnd(lineTotal)}</span>
            </div>
            <div class="pos-line-controls">
              <div class="hv-stepper">
                <button type="button" class="hv-round-btn" data-act="-" data-line-delta="-1" data-line-id="${item.id}" aria-label="Bớt ${esc(item.dish_name)}">−</button>
                <output class="hv-num">${qty}</output>
                <button type="button" class="hv-round-btn" data-act="+" data-line-delta="1" data-line-id="${item.id}" aria-label="Thêm ${esc(item.dish_name)}">+</button>
              </div>
              <button type="button" class="hv-btn hv-btn-sm hv-btn-danger" data-void-item="${item.id}">Huỷ món</button>
            </div>
          </li>
        `;
      })
      .join('');

    const tot = getTotals(ord);
    dom.pricingBox.hidden = activeItems.length === 0;
    const totalPortions = activeItems.reduce((acc, i) => acc + (Number(i.qty) || 0), 0);
    dom.billItemCount.textContent = String(totalPortions);
    dom.billSubtotal.textContent = HV.vnd(tot.subtotal);
    dom.billDiscountAmt.textContent = `-${HV.vnd(tot.discount_amount)}`;

    if (document.activeElement !== dom.discountType) {
      dom.discountType.value = tot.discount_type === 'percent' ? 'percent' : 'amount';
    }
    if (document.activeElement !== dom.discountValue) {
      dom.discountValue.value = String(tot.discount_value || 0);
    }
    if (document.activeElement !== dom.serviceRate) {
      dom.serviceRate.value = String(tot.service_rate);
    }
    if (document.activeElement !== dom.vatRate) {
      dom.vatRate.value = String(tot.vat_rate);
    }

    dom.billServiceAmt.textContent = HV.vnd(tot.service_amount);
    dom.billVatAmt.textContent = HV.vnd(tot.vat_amount);
    dom.billGrandTotal.textContent = HV.vnd(tot.grand_total);

    // Sync quick discount preset highlight
    const qdWrap = document.getElementById('pos-quick-discounts');
    if (qdWrap) {
      for (const chip of qdWrap.querySelectorAll('.pos-qd-chip')) {
        const ct = chip.getAttribute('data-qd-type');
        const cv = Number(chip.getAttribute('data-qd-val')) || 0;
        const match =
          (cv === 0 && Number(tot.discount_value || 0) === 0) ||
          (tot.discount_type === ct && Number(tot.discount_value) === cv && cv > 0);
        chip.classList.toggle('is-active', match);
      }
    }

    renderLiveReceiptPreview(ord, tot, activeItems);
  }

  function renderLiveReceiptPreview(ord, tot, activeItems) {
    const box = document.getElementById('pos-live-rcp-preview');
    if (!box) return;
    if (!ord || activeItems.length === 0) {
      box.innerHTML = '';
      return;
    }
    const tbl = ord.order_type === 'takeaway' ? 'Mang về' : `Bàn ${ord.table_code}`;
    const linesHtml = activeItems
      .map((it) => {
        const q = Math.max(1, Number(it.qty) || 1);
        const amt = Math.round(Number(it.unit_price || 0) * q);
        return `<div style="display:flex;justify-content:space-between;gap:8px;"><span>${q}× ${esc(it.dish_name)}</span><span>${esc(HV.vnd(amt))}</span></div>`;
      })
      .join('');
    box.innerHTML = `
      <div style="text-align:center;font-weight:700;letter-spacing:0.06em;">${esc(state.settings.restaurant_name || 'NHÀ HÀNG HƯƠNG VIỆT')}</div>
      <div style="text-align:center;font-size:0.66rem;opacity:0.75;margin-bottom:6px;">PHIẾU TẠM TÍNH · ${esc(tbl)}</div>
      <div style="border-top:1px dashed #666;border-bottom:1px dashed #666;padding:6px 0;margin:6px 0;display:flex;flex-direction:column;gap:3px;">${linesHtml}</div>
      <div style="display:flex;justify-content:space-between;"><span>Tạm tính</span><span>${esc(HV.vnd(tot.subtotal))}</span></div>
      ${tot.discount_amount > 0 ? `<div style="display:flex;justify-content:space-between;"><span>Giảm giá</span><span>-${esc(HV.vnd(tot.discount_amount))}</span></div>` : ''}
      ${tot.service_amount > 0 ? `<div style="display:flex;justify-content:space-between;"><span>Phí PV (${tot.service_rate}%)</span><span>${esc(HV.vnd(tot.service_amount))}</span></div>` : ''}
      ${tot.vat_amount > 0 ? `<div style="display:flex;justify-content:space-between;"><span>VAT (${tot.vat_rate}%)</span><span>${esc(HV.vnd(tot.vat_amount))}</span></div>` : ''}
      <div style="display:flex;justify-content:space-between;font-weight:800;font-size:0.82rem;border-top:1px solid #222;padding-top:5px;margin-top:5px;"><span>TỔNG CỘNG</span><span>${esc(HV.vnd(tot.grand_total))}</span></div>
      <div style="text-align:center;font-size:0.64rem;opacity:0.7;margin-top:7px;">Cảm ơn quý khách · Hẹn gặp lại!</div>
    `;
  }

  function syncMobileTabs() {
    const occEl = document.getElementById('pos-tab-occ-count');
    if (occEl) {
      const occ = state.tables.filter(
        (t) => t.status === 'occupied' || t.status === 'payment_requested' || t.active_order_id != null
      ).length;
      occEl.textContent = String(occ);
    }
    const badgeEl = document.getElementById('pos-tab-bill-badge');
    if (badgeEl) {
      const ord = state.activeOrder;
      const tot = ord ? getTotals(ord).grand_total : 0;
      if (tot > 0) {
        badgeEl.hidden = false;
        badgeEl.textContent = `${Math.round(tot / 1000)}k`;
      } else {
        badgeEl.hidden = true;
      }
    }
  }

  function setPosMobilePane(pane) {
    const layout = document.querySelector('.pos-layout');
    if (!layout) return;
    const valid = ['floor', 'menu', 'bill'].includes(pane) ? pane : 'floor';
    layout.setAttribute('data-active-pane', valid);
    const tabs = document.getElementById('pos-mobile-tabs');
    if (tabs) {
      for (const b of tabs.querySelectorAll('[data-pos-tab]')) {
        const on = b.getAttribute('data-pos-tab') === valid;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', String(on));
      }
    }
  }

  function renderReservationsBadge() {
    const confirmed = state.reservations.filter((r) => r && r.status === 'confirmed');
    dom.rsvCount.textContent = String(confirmed.length);
  }

  function renderVoucherChips() {
    const wrap = document.getElementById('pos-voucher-chips');
    if (!wrap) return;
    const list = Array.isArray(state.promotions)
      ? state.promotions.filter((p) => p && (p.active === undefined || Boolean(Number(p.active))))
      : [];
    if (list.length === 0) {
      wrap.hidden = true;
      wrap.innerHTML = '';
      return;
    }
    wrap.hidden = false;
    wrap.innerHTML = list
      .slice(0, 5)
      .map((p) => {
        const label = p.type === 'percent' ? `-${Number(p.value)}%` : `-${Math.round(Number(p.value) / 1000)}k`;
        return `<button type="button" class="pos-voucher-chip" data-voucher-code="${esc(p.code)}" title="${esc(p.name || p.code)}">${esc(p.code)} ${label}</button>`;
      })
      .join('');
  }

  function renderAll() {
    renderAlertsStrip();
    renderTakeawayStrip();
    renderFloorGrid();
    renderMenuCatalog();
    renderActiveBill();
    renderReservationsBadge();
    renderVoucherChips();
    syncMobileTabs();
  }

  /* ---------------- Data Loading & Selection ---------------- */
  let didAutoSelectTable = false;

  async function loadPosBootstrap() {
    try {
      const [boot, ordRes, pendingAppRes, alertRes, rsvRes, promoRes, setRes, qrPayRes] = await Promise.all([
        HV.get('/api/bootstrap'),
        HV.get('/api/orders', { status: 'open' }),
        HV.get('/api/orders', { status: 'pending_approval' }).catch(() => ({ orders: [] })),
        HV.get('/api/alerts', { status: 'pending' }),
        HV.get('/api/reservations').catch(() => ({ reservations: [] })),
        HV.get('/api/promotions').catch(() => ({ promotions: [] })),
        HV.get('/api/settings').catch(() => null),
        HV.get('/api/pos/qr-payments').catch(() => null),
      ]);
      if (boot.settings) Object.assign(state.settings, boot.settings);
      if (setRes && (setRes.settings || setRes.store_name || setRes.bank_account)) {
        state.storeSettings = setRes.settings || setRes;
      }
      const effSet = state.storeSettings || state.settings || {};
      if (effSet.pay_at_table_tts_enabled !== undefined) {
        state.payAtTableTtsEnabled = Number(effSet.pay_at_table_tts_enabled) !== 0;
      }
      if (qrPayRes) {
        applyQrPaymentsPayload(qrPayRes);
      }
      state.tables = Array.isArray(boot.tables) ? boot.tables : [];
      state.menu = Array.isArray(boot.menu) ? boot.menu : [];
      state.openOrders = Array.isArray(ordRes.orders) ? ordRes.orders : [];
      state.pendingApprovals = Array.isArray(pendingAppRes?.orders) ? pendingAppRes.orders : [];
      for (const o of state.openOrders) {
        if (orderNeedsQrApproval(o)) upsertPendingApproval(o);
      }
      state.alerts = Array.isArray(alertRes.alerts) ? alertRes.alerts : [];
      state.reservations = Array.isArray(rsvRes.reservations) ? rsvRes.reservations : [];
      state.promotions = Array.isArray(promoRes?.promotions)
        ? promoRes.promotions
        : Array.isArray(promoRes?.items)
        ? promoRes.items
        : [];

      if (!didAutoSelectTable && !state.selection) {
        didAutoSelectTable = true;
        const payTable = state.tables.find((t) => t.status === 'payment_requested');
        const occTable =
          payTable ||
          state.tables.find(
            (t) => t.status === 'occupied' || state.openOrders.some((o) => String(o.table_code) === String(t.code))
          );
        if (occTable) {
          state.selection = { kind: 'table', tableCode: String(occTable.code) };
          reconcileActiveOrderFromState();
        }
      }

      renderAll();
    } catch (err) {
      HV.toast(err.message || 'Không thể tải dữ liệu POS', 'error');
    }
  }

  async function selectTable(code) {
    state.selection = { kind: 'table', tableCode: String(code) };
    reconcileActiveOrderFromState();
    renderFloorGrid();
    renderTakeawayStrip();
    renderActiveBill();
    syncMobileTabs();
    if (window.innerWidth <= 760) {
      setPosMobilePane('bill');
    }

    const targetCode = String(code);
    try {
      if (getCurrentStaff()) {
        const sess = await HV.get(`/api/tables/${encodeURIComponent(targetCode)}/session`);
        if (sess && sess.order && sess.order.status === 'open') {
          upsertOpenOrder(sess.order);
        } else if (state.activeOrder && String(state.activeOrder.table_code) === targetCode) {
          state.activeOrder = null;
        }
      } else {
        const ordRes = await HV.get('/api/orders', { status: 'open' });
        if (ordRes && Array.isArray(ordRes.orders)) {
          state.openOrders = ordRes.orders;
          for (const o of state.openOrders) {
            if (orderNeedsQrApproval(o)) upsertPendingApproval(o);
          }
          reconcileActiveOrderFromState();
        }
      }
      renderAll();
    } catch (_) {}
  }

  function startNewTakeawayDraft() {
    state.selection = { kind: 'takeaway_draft' };
    state.activeOrder = null;
    renderAll();
    if (window.innerWidth <= 760) setPosMobilePane('bill');
    openAddItemModal();
  }

  /* ---------------- Safe Add-Item Staging Cart Modal ---------------- */
  function getSelectionTargetLabel() {
    if (!state.selection) return 'MANG VỀ MỚI';
    if (state.selection.kind === 'takeaway_draft') return 'ĐƠN MANG VỀ MỚI';
    if (state.selection.kind === 'takeaway' && state.activeOrder) {
      return `MANG VỀ ${state.activeOrder.order_code || ''}`.trim();
    }
    if (state.selection.kind === 'table') {
      const t = state.tables.find((x) => String(x.code) === String(state.selection.tableCode));
      return t && t.name && fold(t.name) !== fold(`Bàn ${t.code}`)
        ? `${t.name.toUpperCase()} (${t.code})`
        : `BÀN ${state.selection.tableCode}`;
    }
    return 'ĐƠN HIỆN TẠI';
  }

  function openAddItemModal() {
    if (!state.selection) {
      HV.toast('Vui lòng chọn bàn trước khi thêm món', 'warn');
      return;
    }
    state.stagedItems = [];
    if (dom.addTargetLabel) dom.addTargetLabel.textContent = getSelectionTargetLabel();
    if (dom.instantServe) dom.instantServe.checked = false;
    if (dom.menuSearch) dom.menuSearch.value = '';
    state.menuSearch = '';
    state.menuCat = 'Tất cả';
    if (dom.menuCats) {
      for (const c of dom.menuCats.querySelectorAll('[data-mcat]')) {
        const on = c.getAttribute('data-mcat') === 'Tất cả';
        c.classList.toggle('is-active', on);
        c.setAttribute('aria-pressed', String(on));
      }
    }
    renderMenuCatalog();
    renderStagedCart();
    openDialog(dom.dlgAddItem);
    setTimeout(() => dom.menuSearch?.focus(), 40);
  }

  function stageDish(dishId) {
    const dish = state.menu.find((m) => m && m.id === dishId);
    if (!dish) return;
    if (dish.available === 0 || dish.available === false) {
      HV.toast(`Món "${dish.name}" hiện đang hết`, 'warn');
      return;
    }
    const existing = state.stagedItems.find((s) => s.dishId === dishId);
    if (existing) existing.qty += 1;
    else {
      state.stagedItems.push({
        dishId: dish.id,
        name: dish.name,
        price: Number(dish.price) || 0,
        portion: dish.portion || '1 phần',
        qty: 1,
        note: '',
      });
    }
    renderMenuCatalog();
    renderStagedCart();
  }

  function renderStagedCart() {
    const totalQty = state.stagedItems.reduce((acc, s) => acc + s.qty, 0);
    const totalAmt = state.stagedItems.reduce((acc, s) => acc + s.price * s.qty, 0);
    if (dom.stagedCount) dom.stagedCount.textContent = String(totalQty);
    if (dom.stagedSubtotal) dom.stagedSubtotal.textContent = HV.vnd(totalAmt);
    if (dom.btnClearStaged) dom.btnClearStaged.hidden = state.stagedItems.length === 0;
    if (dom.stagedEmpty) dom.stagedEmpty.hidden = state.stagedItems.length > 0;

    if (dom.stagedList) {
      dom.stagedList.innerHTML = state.stagedItems
        .map(
          (s, idx) => `
          <li class="pos-staged-row" data-staged-idx="${idx}">
            <div class="pos-staged-top">
              <div>
                <strong>${esc(s.name)}</strong>
                <div class="hv-muted" style="font-size:0.72rem;">${HV.vnd(s.price)} · ${esc(s.portion)}</div>
              </div>
              <button type="button" class="hv-round-btn" data-staged-remove="${idx}" aria-label="Xoá ${esc(s.name)} khỏi khay">✕</button>
            </div>
            <div class="pos-line-controls">
              <div class="hv-stepper">
                <button type="button" class="hv-round-btn" data-staged-delta="-1" data-staged-idx="${idx}" aria-label="Giảm">−</button>
                <output>${s.qty}</output>
                <button type="button" class="hv-round-btn" data-staged-delta="1" data-staged-idx="${idx}" aria-label="Tăng">+</button>
              </div>
              <strong class="pos-line-total">${HV.vnd(s.price * s.qty)}</strong>
            </div>
            <input type="text" class="hv-input pos-staged-note" data-staged-note="${idx}" value="${esc(s.note)}" placeholder="Ghi chú món (không hành, ít đá…)" autocomplete="off">
          </li>
        `
        )
        .join('');
    }

    if (dom.btnConfirmStaged) {
      dom.btnConfirmStaged.disabled = totalQty === 0;
      const target = getSelectionTargetLabel();
      dom.btnConfirmStaged.textContent =
        totalQty > 0
          ? `Xác nhận thêm ${totalQty} món vào ${target} (+${HV.vnd(totalAmt)})`
          : 'Xác nhận thêm 0 món';
    }
  }

  async function commitStagedItems() {
    if (state.stagedItems.length === 0 || state.busy) return;
    if (!state.selection) state.selection = { kind: 'takeaway_draft' };
    const instant = Boolean(dom.instantServe && dom.instantServe.checked);
    const itemsPayload = state.stagedItems.map((s) => ({
      item_id: s.dishId,
      qty: s.qty,
      note: String(s.note || '').trim(),
      instant_serve: instant,
    }));

    state.busy = true;
    if (dom.btnConfirmStaged) dom.btnConfirmStaged.disabled = true;
    let endpoint = '/api/orders';
    let payload;
    if (state.activeOrder && state.activeOrder.status === 'open') {
      endpoint = `/api/orders/${state.activeOrder.id}/items`;
      payload = { source: 'pos', items: itemsPayload };
    } else if (state.selection.kind === 'table') {
      payload = {
        table_code: state.selection.tableCode,
        source: 'pos',
        items: itemsPayload,
      };
    } else {
      payload = {
        order_type: 'takeaway',
        source: 'pos',
        items: itemsPayload,
      };
    }
    const idemKey = getPosIdemKey('stage', JSON.stringify({ endpoint, payload }));
    try {
      const res = await HV.post(endpoint, payload, { headers: { 'Idempotency-Key': idemKey } });
      clearPosIdemKey('stage');
      if (state.selection.kind !== 'table' && !(state.activeOrder && state.activeOrder.status === 'open') && res && res.order) {
        state.selection = { kind: 'takeaway', orderId: res.order.id };
      }
      if (res && res.order) upsertOpenOrder(res.order);
      const countAdded = state.stagedItems.reduce((a, s) => a + s.qty, 0);
      const targetLabel = getSelectionTargetLabel();
      state.stagedItems = [];
      await loadPosBootstrap();
      state.busy = false;
      closeDialog(dom.dlgAddItem);
      HV.toast(`Đã thêm ${countAdded} món vào ${targetLabel}`, 'success');
    } catch (err) {
      if (err && err.status === 0 && HV.outbox) {
        HV.outbox.add({
          idempotencyKey: idemKey,
          endpoint,
          method: 'POST',
          body: payload,
          label: `Thêm ${state.stagedItems.length} món`,
        });
        HV.toast('Mất mạng — đơn thêm món đã lưu chờ gửi lại (chống trùng).', 'warn', 5000);
      } else {
        clearPosIdemKey('stage');
        HV.toast(err.message || 'Không thể thêm món vào đơn', 'error');
      }
    } finally {
      state.busy = false;
      if (dom.btnConfirmStaged) dom.btnConfirmStaged.disabled = state.stagedItems.length === 0;
    }
  }

  /* ---------------- Wave-6 Cash Register, VND Counter & Z-Report ---------------- */
  const VND_DENOMS = [500000, 200000, 100000, 50000, 20000, 10000, 5000, 2000, 1000];

  const DRAWER_KIND_LABELS = Object.freeze({
    open_shift: 'Mở ca',
    close_shift: 'Chốt ca',
    cash_sale: 'Thu tiền mặt',
    cash_refund: 'Hoàn tiền mặt',
    cash_in: 'Thu bổ sung',
    cash_out: 'Chi vặt',
    safe_drop: 'Nộp két',
    no_sale: 'Mở két (No-Sale)',
    test_pulse: 'Thử xung két',
  });

  function formatDenomLabel(d) {
    return d >= 1000 ? `${d / 1000}k` : String(d);
  }

  function renderDenomGrid(containerId, prefix) {
    const el = document.getElementById(containerId);
    if (!el) return;
    el.innerHTML = VND_DENOMS.map(
      (d) => `
      <label class="pos-denom-cell" title="${HV.vnd(d)}">
        <span>${formatDenomLabel(d)}</span>
        <input type="number" min="0" step="1" value="0" inputmode="numeric" data-denom-prefix="${esc(prefix)}" data-denom-val="${d}" aria-label="Số tờ ${HV.vnd(d)}">
      </label>`
    ).join('');
  }

  function readDenomCounts(containerId) {
    const el = document.getElementById(containerId);
    const counts = {};
    let total = 0;
    if (!el) return { counts, total };
    el.querySelectorAll('input[data-denom-val]').forEach((inp) => {
      const denom = Number(inp.getAttribute('data-denom-val')) || 0;
      const qty = Math.max(0, Math.floor(Number(inp.value) || 0));
      if (qty > 0) counts[String(denom)] = qty;
      total += denom * qty;
    });
    return { counts, total };
  }

  function buildFormulaHtml(live, cur) {
    const opening = Number(cur?.opening_cash ?? live?.opening_cash ?? 0);
    const cashSales = Number(live?.cash_sales ?? live?.total_cash ?? cur?.total_cash ?? 0);
    const cashIn = Number(live?.cash_in ?? 0);
    const cashOut = Number(live?.cash_out ?? 0);
    const safeDrop = Number(live?.safe_drop ?? 0);
    const cashRefunds = Number(live?.cash_refunds ?? 0);
    const expected = Number(
      live?.expected_cash ?? (opening + cashSales + cashIn - cashOut - safeDrop - cashRefunds)
    );
    return `
      <div class="pos-shift-formula-title">Công thức đối soát két tiền mặt</div>
      <div class="pos-formula-rows">
        <div class="pos-formula-row"><span>(+) Tiền đầu ca</span><strong>${esc(HV.vnd(opening))}</strong></div>
        <div class="pos-formula-row is-plus"><span>(+) Thu tiền mặt</span><strong>+${esc(HV.vnd(cashSales))}</strong></div>
        <div class="pos-formula-row is-plus"><span>(+) Thu bổ sung két</span><strong>+${esc(HV.vnd(cashIn))}</strong></div>
        <div class="pos-formula-row is-minus"><span>(−) Chi vặt</span><strong>−${esc(HV.vnd(cashOut))}</strong></div>
        <div class="pos-formula-row is-minus"><span>(−) Nộp két an toàn</span><strong>−${esc(HV.vnd(safeDrop))}</strong></div>
        <div class="pos-formula-row is-minus"><span>(−) Hoàn tiền mặt</span><strong>−${esc(HV.vnd(cashRefunds))}</strong></div>
        <div class="pos-formula-row is-total"><span>(=) Dự kiến tiền trong két</span><strong>${esc(HV.vnd(expected))}</strong></div>
      </div>
    `;
  }

  async function openShiftModal() {
    if (!dom.dlgShift || !dom.shiftBody) return;
    const staff = await ensurePosStepUp({
      anyPermission: ['action:shift_open_close', 'admin:invoices', 'admin:reports'],
      title: 'Xác thực xem ca thu ngân',
      subtitle: 'Quét thẻ QR thu ngân hoặc quản lý để xem chi tiết ca và két tiền.',
    });
    if (!staff) return;
    dom.shiftBody.innerHTML = `<p class="hv-muted">Đang tải thông tin ca thu ngân…</p>`;
    openDialog(dom.dlgShift);
    try {
      const res = await HV.get('/api/admin/shifts');
      const cur = res && (res.current || res.activeShift);
      const live = (res && res.liveSummary) || {};
      state.currentShift = cur || null;
      state.currentShiftLive = live || null;

      if (!cur) {
        dom.shiftBody.innerHTML = `
          <div class="hv-empty" style="padding:20px;">
            <strong>Chưa có ca thu ngân đang mở</strong>
            <p>Mở ca trực tiếp tại quầy POS để bắt đầu theo dõi dòng tiền mặt, thu/chi két và chốt Z-Report.</p>
            <button type="button" class="hv-btn hv-btn-primary" id="btn-pos-open-shift-dlg" style="margin-top:8px;">Mở ca / Mở két tiền</button>
          </div>
        `;
        document.getElementById('btn-pos-open-shift-dlg')?.addEventListener('click', openShiftOpenModal);
        return;
      }

      const transfer = Number(live.total_transfer ?? cur.total_transfer ?? 0);
      const card = Number(live.total_card ?? cur.total_card ?? 0);
      const opening = Number(cur.opening_cash ?? 0);
      const cashSales = Number(live.cash_sales ?? live.total_cash ?? cur.total_cash ?? 0);
      const cashIn = Number(live.cash_in ?? 0);
      const cashOut = Number(live.cash_out ?? 0);
      const safeDrop = Number(live.safe_drop ?? 0);
      const cashRefunds = Number(live.cash_refunds ?? 0);
      const expected = Number(
        live.expected_cash ?? (opening + cashSales + cashIn - cashOut - safeDrop - cashRefunds)
      );
      const invCount = Number(live.invoice_count ?? cur.invoice_count ?? 0);
      const movements = Array.isArray(live.movements) ? live.movements : [];
      const drawerEvents = Array.isArray(live.drawer_events) ? live.drawer_events : [];

      const logRows = [
        ...movements.map((m) => ({
          ts: m.created_at,
          kind: DRAWER_KIND_LABELS[m.kind] || m.kind,
          detail: `${HV.vnd(m.amount)}${m.reason ? ' · ' + m.reason : ''}`,
          who: m.staff_name || m.staff_code || '—',
        })),
        ...drawerEvents
          .filter((ev) => !['cash_in', 'cash_out', 'safe_drop'].includes(ev.kind))
          .map((ev) => ({
            ts: ev.created_at,
            kind: DRAWER_KIND_LABELS[ev.kind] || ev.kind,
            detail: ev.reason || ev.escpos_hex || '—',
            who: ev.staff_name || ev.staff_code || '—',
          })),
      ]
        .sort((a, b) => Date.parse(b.ts || 0) - Date.parse(a.ts || 0))
        .slice(0, 12);

      dom.shiftBody.innerHTML = `
        <div class="pos-shift-head-row">
          <div>
            <strong>${esc(cur.shift_label || 'Ca hiện tại')}</strong>
            <div class="hv-muted" style="font-size:0.76rem;">Thu ngân: ${esc(cur.cashier_name || '—')} · Mở lúc ${esc(HV.formatDateTime(cur.opened_at))}</div>
          </div>
          <span class="hv-badge hv-badge-occupied">Đang mở</span>
        </div>

        <div class="pos-shift-grid-2x2">
          <div class="pos-shift-kpi is-primary"><span>Dự kiến trong két</span><strong>${esc(HV.vnd(expected))}</strong></div>
          <div class="pos-shift-kpi"><span>Số hoá đơn đã thu</span><strong>${invCount}</strong></div>
          <div class="pos-shift-kpi"><span>Chuyển khoản / VietQR</span><strong>${esc(HV.vnd(transfer))}</strong></div>
          <div class="pos-shift-kpi"><span>Thẻ ngân hàng</span><strong>${esc(HV.vnd(card))}</strong></div>
        </div>

        <div class="pos-shift-formula">
          ${buildFormulaHtml(live, cur)}
        </div>

        <div class="pos-shift-actions">
          <button type="button" class="hv-btn hv-btn-outline" id="btn-pos-movement-dlg">Thu / Chi két</button>
          <button type="button" class="hv-btn hv-btn-outline" id="btn-pos-drawer-dlg">Mở két (F9)</button>
          <button type="button" class="hv-btn hv-btn-primary" id="btn-pos-close-shift-dlg">Đóng ca Z-Report</button>
        </div>

        <div class="pos-shift-mini-log">
          <span class="hv-label">Lịch sử mở két &amp; thu chi trong ca</span>
          ${
            logRows.length === 0
              ? '<div class="hv-muted" style="font-size:0.78rem;padding:8px 0;">Chưa có giao dịch két nào phát sinh trong ca.</div>'
              : `<div class="hv-table-wrap pos-shift-mini-table">
                  <table class="hv-table" style="font-size:0.74rem;">
                    <thead><tr><th>Giờ</th><th>Loại</th><th>Chi tiết</th><th>NV</th></tr></thead>
                    <tbody>
                      ${logRows
                        .map(
                          (r) => `<tr>
                            <td class="hv-num">${esc(HV.formatTime(r.ts))}</td>
                            <td><strong>${esc(r.kind)}</strong></td>
                            <td>${esc(r.detail)}</td>
                            <td>${esc(r.who)}</td>
                          </tr>`
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>`
          }
        </div>
      `;

      document.getElementById('btn-pos-movement-dlg')?.addEventListener('click', openCashMovementModal);
      document.getElementById('btn-pos-drawer-dlg')?.addEventListener('click', openNoSaleDrawerModal);
      document.getElementById('btn-pos-close-shift-dlg')?.addEventListener('click', openShiftCloseModal);
    } catch (err) {
      if (err && err.status === 403) {
        dom.shiftBody.innerHTML = `<div class="hv-empty" style="padding:20px;"><strong>Chức năng yêu cầu quyền Quản lý</strong><p>Tài khoản thu ngân hiện tại không có quyền xem báo cáo két tổng hợp. Liên hệ Quản lý để xem/chốt ca Z-Report.</p><button type="button" class="hv-btn hv-btn-outline" id="btn-pos-drawer-dlg-403" style="margin-top:8px;">Mở két No-Sale (cần PIN Quản lý)</button></div>`;
        document.getElementById('btn-pos-drawer-dlg-403')?.addEventListener('click', openNoSaleDrawerModal);
        return;
      }
      dom.shiftBody.innerHTML = `<div class="hv-empty" style="padding:20px;"><strong>Chưa có dữ liệu ca thu ngân</strong><p>${esc(err.message || 'Vui lòng mở lại từ màn Quản trị.')}</p></div>`;
    }
  }

  async function openShiftOpenModal() {
    const staff = await ensurePosStepUp({
      permission: 'action:shift_open_close',
      title: 'Xác thực mở ca thu ngân',
      subtitle: 'Quét thẻ QR nhân viên có quyền mở/chốt ca thu ngân.',
    });
    if (!staff) return;
    closeDialog(dom.dlgShift);
    const dlg = document.getElementById('dlg-shift-open');
    if (!dlg) return;
    renderDenomGrid('shopen-denom-grid', 'shopen');
    document.getElementById('shopen-denom-total').textContent = '0đ';
    document.getElementById('shopen-cash').value = '0';
    document.getElementById('shopen-note').value = '';
    openDialog(dlg);
  }

  async function submitShiftOpen() {
    const staff = await ensurePosStepUp({
      permission: 'action:shift_open_close',
      title: 'Xác thực mở ca thu ngân',
      subtitle: 'Quét thẻ QR nhân viên có quyền mở/chốt ca thu ngân.',
    });
    if (!staff) return;
    const label = (document.getElementById('shopen-label')?.value || '').trim() || 'Ca thu ngân';
    const note = (document.getElementById('shopen-note')?.value || '').trim();
    const { counts, total } = readDenomCounts('shopen-denom-grid');
    const rawManual = String(document.getElementById('shopen-cash')?.value ?? '').trim();
    const opening_cash =
      rawManual !== '' && Number.isFinite(Number(rawManual))
        ? Math.max(0, Math.round(Number(rawManual)))
        : total;
    const btn = document.getElementById('btn-confirm-shift-open');
    if (btn) btn.disabled = true;
    try {
      await HV.post('/api/admin/shifts/open', {
        shift_label: label,
        opening_cash,
        denominations: Object.keys(counts).length ? counts : undefined,
        note,
      });
      closeDialog(document.getElementById('dlg-shift-open'));
      HV.toast(`Đã mở ${label} (đầu ca ${HV.vnd(opening_cash)})`, 'success');
      openShiftModal();
    } catch (err) {
      HV.toast(err.message || 'Không thể mở ca thu ngân', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function openCashMovementModal() {
    const staff = await ensurePosStepUp({
      anyPermission: ['action:shift_open_close', 'action:cash_movement_high'],
      title: 'Xác thực thu / chi két tiền',
      subtitle: 'Quét thẻ QR nhân viên để thực hiện thu / chi hoặc nộp két.',
    });
    if (!staff) return;
    const dlg = document.getElementById('dlg-cash-movement');
    if (!dlg) return;
    state.cmovKind = 'cash_in';
    document.querySelectorAll('#cmov-kind-seg [data-cmov-kind]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-cmov-kind') === 'cash_in');
    });
    document.getElementById('cmov-amount').value = '';
    document.getElementById('cmov-reason').value = '';
    openDialog(dlg);
  }

  async function submitCashMovement() {
    const staff = await ensurePosStepUp({
      anyPermission: ['action:shift_open_close', 'action:cash_movement_high'],
      title: 'Xác thực thu / chi két tiền',
      subtitle: 'Quét thẻ QR nhân viên để ghi nhận giao dịch két tiền.',
    });
    if (!staff) return;
    const kind = state.cmovKind || 'cash_in';
    const amount = Math.round(Number(document.getElementById('cmov-amount')?.value) || 0);
    const reason = (document.getElementById('cmov-reason')?.value || '').trim();
    if (amount <= 0) {
      HV.toast('Vui lòng nhập số tiền lớn hơn 0', 'warn');
      return;
    }
    if (reason.length < 2) {
      HV.toast('Vui lòng nhập lý do thu/chi két', 'warn');
      return;
    }
    const needsOverride = kind === 'safe_drop' || (kind === 'cash_out' && amount > 200000);
    const overrideLabel = `${DRAWER_KIND_LABELS[kind] || kind}: ${HV.vnd(amount)} — ${reason}`;
    let overrideAuth = null;
    if (needsOverride) {
      overrideAuth = await ensureOverrideIfNeeded(overrideLabel, null, 'action:cash_movement_high');
      if (overrideAuth === false) return;
    }

    const sendMov = async (ovToUse) => {
      const payload = attachOverrideAuth({ kind, amount, reason }, ovToUse);
      return HV.post('/api/admin/shifts/movement', payload);
    };

    const btn = document.getElementById('btn-confirm-cmov');
    if (btn) btn.disabled = true;
    try {
      try {
        await sendMov(overrideAuth);
      } catch (err) {
        if (err && err.status === 403 && err.code === 'MANAGER_OVERRIDE_REQUIRED' && !overrideAuth && HV.requestManagerOverride) {
          const ov = await HV.requestManagerOverride(overrideLabel);
          if (!ov || !ov.ok) return;
          await sendMov({ pin: ov.pin, qr_token: ov.qr_token || ov.override_qr_token });
        } else {
          throw err;
        }
      }
      closeDialog(document.getElementById('dlg-cash-movement'));
      HV.toast(`Đã ghi nhận ${DRAWER_KIND_LABELS[kind] || kind} ${HV.vnd(amount)}`, 'success');
      openShiftModal();
    } catch (err) {
      HV.toast(err.message || 'Không thể ghi nhận giao dịch két', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function openNoSaleDrawerModal() {
    const staff = await ensurePosStepUp({
      anyPermission: ['action:shift_open_close', 'action:drawer_no_sale'],
      title: 'Xác thực mở két không bán hàng (F9)',
      subtitle: 'Quét thẻ QR nhân viên trước khi mở két No-Sale.',
    });
    if (!staff) return;
    const dlg = document.getElementById('dlg-open-drawer');
    if (!dlg) return;
    document.getElementById('drw-reason').value = '';
    const box = document.getElementById('drw-result-box');
    if (box) { box.hidden = true; box.innerHTML = ''; }
    openDialog(dlg);
  }

  async function submitNoSaleDrawer() {
    const staff = await ensurePosStepUp({
      anyPermission: ['action:shift_open_close', 'action:drawer_no_sale'],
      title: 'Xác thực mở két không bán hàng (F9)',
      subtitle: 'Quét thẻ QR nhân viên trước khi gửi lệnh mở két No-Sale.',
    });
    if (!staff) return;
    const reason = (document.getElementById('drw-reason')?.value || '').trim();
    if (reason.length < 2) {
      HV.toast('Vui lòng nhập lý do mở két (bắt buộc)', 'warn');
      return;
    }
    const overrideLabel = `Mở két không bán hàng (No-Sale) — ${reason}`;
    const overrideAuth = await ensureOverrideIfNeeded(overrideLabel, null, 'action:drawer_no_sale');
    if (overrideAuth === false) return;

    const sendPulse = async (ovToUse) => {
      const payload = attachOverrideAuth({ kind: 'no_sale', reason }, ovToUse);
      return HV.post('/api/admin/shifts/open-drawer', payload);
    };

    const btn = document.getElementById('btn-confirm-open-drawer');
    if (btn) btn.disabled = true;
    try {
      let res;
      try {
        res = await sendPulse(overrideAuth);
      } catch (err) {
        if (err && err.status === 403 && err.code === 'MANAGER_OVERRIDE_REQUIRED' && !overrideAuth && HV.requestManagerOverride) {
          const ov = await HV.requestManagerOverride(overrideLabel);
          if (!ov || !ov.ok) return;
          res = await sendPulse({ pin: ov.pin, qr_token: ov.qr_token || ov.override_qr_token });
        } else {
          throw err;
        }
      }
      const box = document.getElementById('drw-result-box');
      const hwMode = res && res.hardware_mode === 'escpos_lan'
        ? 'Máy in ESC/POS LAN (RJ11/RJ12)'
        : 'Hộp tiền thủ công (chưa nối máy in LAN)';
      const hex = (res && res.escpos_hex) || '1B 70 00 19 FA';
      if (box) {
        box.hidden = false;
        box.innerHTML = `
          <div><strong>Trạng thái:</strong> ${res && res.dispatched ? 'Đã gửi xung TCP mở két' : 'Chế độ mô phỏng / thủ công'}</div>
          <div><strong>Phần cứng:</strong> ${esc(hwMode)}</div>
          <div><strong>Mã xung ESC/POS:</strong> <code>${esc(hex)}</code></div>
          ${res && res.message ? `<div>${esc(res.message)}</div>` : ''}
        `;
      }
      HV.toast('Đã ghi nhận mở két No-Sale!', 'success');
      if (dom.dlgShift && dom.dlgShift.open) openShiftModal();
    } catch (err) {
      HV.toast(err.message || 'Không thể mở két', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function updateCloseVarianceUi() {
    const live = state.currentShiftLive || {};
    const cur = state.currentShift || {};
    const opening = Number(cur.opening_cash ?? 0);
    const cashSales = Number(live.cash_sales ?? live.total_cash ?? cur.total_cash ?? 0);
    const expected = Number(
      live.expected_cash ?? (opening + cashSales + (Number(live.cash_in) || 0) - (Number(live.cash_out) || 0) - (Number(live.safe_drop) || 0) - (Number(live.cash_refunds) || 0))
    );
    const counted = Math.max(0, Math.round(Number(document.getElementById('shclose-cash')?.value) || 0));
    const diff = counted - expected;
    const abs = Math.abs(diff);
    const box = document.getElementById('shclose-variance-box');
    const val = document.getElementById('shclose-variance-val');
    if (!box || !val) return;
    box.classList.remove('is-ok', 'is-warn', 'is-bad');
    if (diff === 0) {
      box.classList.add('is-ok');
      val.textContent = '0đ · Khớp két 100%';
    } else if (abs <= 50000) {
      box.classList.add('is-warn');
      val.textContent = `${diff > 0 ? '+' : '−'}${HV.vnd(abs)} · Lệch nhẹ`;
    } else {
      box.classList.add('is-bad');
      val.textContent = `${diff > 0 ? '+' : '−'}${HV.vnd(abs)} · Lệch lớn!`;
    }
  }

  async function openShiftCloseModal() {
    const staff = await ensurePosStepUp({
      permission: 'action:shift_open_close',
      title: 'Xác thực chốt ca thu ngân',
      subtitle: 'Quét thẻ QR nhân viên có quyền chốt ca Z-Report.',
    });
    if (!staff) return;
    if (!state.currentShift) {
      HV.toast('Chưa có ca thu ngân nào đang mở', 'warn');
      return;
    }
    const dlg = document.getElementById('dlg-shift-close');
    if (!dlg) return;
    const expBox = document.getElementById('shclose-expected-box');
    if (expBox) expBox.innerHTML = buildFormulaHtml(state.currentShiftLive, state.currentShift);
    renderDenomGrid('shclose-denom-grid', 'shclose');
    const exp = Number(state.currentShiftLive?.expected_cash ?? state.currentShift?.opening_cash ?? 0);
    document.getElementById('shclose-denom-total').textContent = '0đ';
    document.getElementById('shclose-cash').value = String(exp);
    document.getElementById('shclose-note').value = '';
    updateCloseVarianceUi();
    openDialog(dlg);
  }

  function printZReport80mm(shiftObj, liveObj, countedCash, variance) {
    const rName = state.settings.restaurant_name || 'NHÀ HÀNG HƯƠNG VIỆT';
    const html = `
      <div class="rcp-header">
        <div class="rcp-brand">${esc(rName)}</div>
        <div class="rcp-title">BÁO CÁO CHỐT CA (Z-REPORT)</div>
        <div>${esc(shiftObj?.shift_label || 'Ca thu ngân')}</div>
      </div>
      <div class="rcp-meta">
        <div>NV: ${esc(shiftObj?.cashier_name || '—')}</div>
        <div>Đóng: ${esc(HV.formatDateTime(shiftObj?.closed_at || new Date().toISOString()))}</div>
      </div>
      <div class="rcp-totals">
        <div class="rcp-row"><span>Tiền đầu ca:</span><span>${HV.vnd(shiftObj?.opening_cash || 0)}</span></div>
        <div class="rcp-row"><span>Thu tiền mặt:</span><span>+${HV.vnd(liveObj?.cash_sales ?? liveObj?.total_cash ?? 0)}</span></div>
        <div class="rcp-row"><span>Thu bổ sung:</span><span>+${HV.vnd(liveObj?.cash_in || 0)}</span></div>
        <div class="rcp-row"><span>Chi vặt:</span><span>−${HV.vnd(liveObj?.cash_out || 0)}</span></div>
        <div class="rcp-row"><span>Nộp két:</span><span>−${HV.vnd(liveObj?.safe_drop || 0)}</span></div>
        <div class="rcp-row"><span>Hoàn mặt:</span><span>−${HV.vnd(liveObj?.cash_refunds || 0)}</span></div>
        <div class="rcp-row is-grand"><span>Dự kiến két:</span><span>${HV.vnd(liveObj?.expected_cash || 0)}</span></div>
        <div class="rcp-row"><span>Thực đếm:</span><span>${HV.vnd(countedCash)}</span></div>
        <div class="rcp-row"><span>Chênh lệch:</span><span>${variance >= 0 ? '+' : '−'}${HV.vnd(Math.abs(variance))}</span></div>
      </div>
      <div class="rcp-footer">Chuyển khoản: ${HV.vnd(liveObj?.total_transfer || 0)} · Thẻ: ${HV.vnd(liveObj?.total_card || 0)}</div>
    `;
    if (dom.receiptPreview) dom.receiptPreview.innerHTML = html;
    if (dom.printArea) dom.printArea.innerHTML = html;
    openDialog(dom.dlgReceipt);
  }

  async function submitShiftClose() {
    const staff = await ensurePosStepUp({
      permission: 'action:shift_open_close',
      title: 'Xác thực chốt ca thu ngân',
      subtitle: 'Quét thẻ QR nhân viên có quyền mở/đóng ca thu ngân.',
    });
    if (!staff) return;
    const { counts } = readDenomCounts('shclose-denom-grid');
    const counted_cash = Math.max(0, Math.round(Number(document.getElementById('shclose-cash')?.value) || 0));
    const note = (document.getElementById('shclose-note')?.value || '').trim();
    const prevLive = state.currentShiftLive || {};
    const prevExpected = Number(prevLive.expected_cash ?? 0);
    const btn = document.getElementById('btn-confirm-shift-close');
    if (btn) btn.disabled = true;
    try {
      const res = await HV.post('/api/admin/shifts/close', {
        counted_cash,
        denominations: Object.keys(counts).length ? counts : undefined,
        note,
      });
      closeDialog(document.getElementById('dlg-shift-close'));
      closeDialog(dom.dlgShift);
      const closedShift = (res && res.shift) || state.currentShift;
      const variance = Number(res?.variance ?? (counted_cash - prevExpected));
      printZReport80mm(closedShift, prevLive, counted_cash, variance);
      state.currentShift = null;
      state.currentShiftLive = null;
      HV.toast('Đã chốt ca & tạo báo cáo Z-Report!', 'success');
    } catch (err) {
      HV.toast(err.message || 'Không thể chốt ca thu ngân', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /* ---------------- POS Actions ---------------- */
  async function handleAddDish(dishId) {
    if (!state.selection) {
      state.selection = { kind: 'takeaway_draft' };
    }
    const lockKey = `add:${dishId}:${state.activeOrder ? state.activeOrder.id : state.selection.kind}`;
    if (state.busyKeys.has(lockKey)) return;
    state.busyKeys.add(lockKey);
    const instant = Boolean(dom.instantServe && dom.instantServe.checked);
    const idemKey = HV.newIdempotencyKey ? HV.newIdempotencyKey('pos-add') : `pos-add-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
    try {
      if (state.activeOrder && state.activeOrder.status === 'open') {
        const res = await HV.post(
          `/api/orders/${state.activeOrder.id}/items`,
          { source: 'pos', items: [{ item_id: dishId, qty: 1, instant_serve: instant }] },
          { headers: { 'Idempotency-Key': idemKey } }
        );
        if (res && res.order) upsertOpenOrder(res.order);
      } else if (state.selection.kind === 'table') {
        const res = await HV.post(
          '/api/orders',
          {
            table_code: state.selection.tableCode,
            source: 'pos',
            items: [{ item_id: dishId, qty: 1, instant_serve: instant }],
          },
          { headers: { 'Idempotency-Key': idemKey } }
        );
        if (res && res.order) {
          upsertOpenOrder(res.order);
          const t = state.tables.find((x) => String(x.code) === String(state.selection.tableCode));
          if (t && t.status === 'empty') t.status = 'occupied';
        }
      } else {
        const res = await HV.post(
          '/api/orders',
          {
            order_type: 'takeaway',
            source: 'pos',
            items: [{ item_id: dishId, qty: 1, instant_serve: instant }],
          },
          { headers: { 'Idempotency-Key': idemKey } }
        );
        if (res && res.order) {
          state.selection = { kind: 'takeaway', orderId: res.order.id };
          upsertOpenOrder(res.order);
        }
      }
      renderAll();
    } catch (err) {
      HV.toast(err.message || 'Không thể thêm món vào đơn', 'error');
    } finally {
      state.busyKeys.delete(lockKey);
    }
  }

  async function handleLineDelta(itemId, delta) {
    if (!state.activeOrder) return;
    const lockKey = `delta:${itemId}`;
    if (state.busyKeys.has(lockKey)) return;
    const line = (state.activeOrder.items || []).find((i) => Number(i.id) === Number(itemId));
    if (!line) return;
    const nextQty = Number(line.qty || 1) + delta;
    if (nextQty <= 0) {
      openVoidModal(itemId);
      return;
    }
    let overrideAuth = null;
    const overrideReason = `Giảm số lượng món: ${line.dish_name} (${line.qty} → ${nextQty})`;
    if (delta < 0) {
      const staff = await ensurePosStepUp({
        anyPermission: ['action:pos_void_cancel', 'action:pos_order'],
        title: 'Xác thực giảm số lượng món',
        subtitle: 'Giảm số lượng món trên đơn được ghi nhật ký kiểm toán — vui lòng quét thẻ QR nhân viên.',
      });
      if (!staff) return;
      overrideAuth = await ensureOverrideIfNeeded(overrideReason, null, 'action:pos_void_cancel');
      if (overrideAuth === false) return;
    }
    const sendDelta = async (ovToUse) => {
      const payload = attachOverrideAuth({ qty: nextQty }, ovToUse);
      return HV.patch(`/api/order-items/${encodeURIComponent(itemId)}`, payload);
    };
    state.busyKeys.add(lockKey);
    try {
      let res;
      try {
        res = await sendDelta(overrideAuth);
      } catch (err) {
        if (err && err.status === 403 && err.code === 'MANAGER_OVERRIDE_REQUIRED' && !overrideAuth && HV.requestManagerOverride) {
          const ov = await HV.requestManagerOverride(overrideReason);
          if (!ov || !ov.ok) return;
          res = await sendDelta({ pin: ov.pin, qr_token: ov.qr_token || ov.override_qr_token });
        } else {
          throw err;
        }
      }
      if (res && res.order) upsertOpenOrder(res.order);
      renderAll();
    } catch (err) {
      HV.toast(err.message || 'Không thể cập nhật số lượng món', 'error');
    } finally {
      state.busyKeys.delete(lockKey);
    }
  }

  async function openVoidModal(itemId) {
    if (!state.activeOrder) return;
    const line = (state.activeOrder.items || []).find((i) => Number(i.id) === Number(itemId));
    if (!line) return;
    const staff = await ensurePosStepUp({
      anyPermission: ['action:pos_void_cancel', 'action:pos_order'],
      title: 'Xác thực huỷ món',
      subtitle: 'Huỷ món trên hoá đơn yêu cầu quét thẻ QR nhân viên để ghi nhật ký kiểm toán.',
    });
    if (!staff) return;
    state.voidTargetItem = line;
    dom.voidItemLabel.textContent = `Món: ${line.dish_name} (×${line.qty})`;
    dom.voidReason.value = '';
    openDialog(dom.dlgVoid);
  }

  async function ensureOverrideIfNeeded(reason, explicitAuth, permKey) {
    if (explicitAuth) {
      return typeof explicitAuth === 'string' ? { pin: explicitAuth } : explicitAuth;
    }
    if (HV.auth && typeof HV.auth.isOwner === 'function' && HV.auth.isOwner()) return null;
    if (permKey && HV.auth && typeof HV.auth.can === 'function') {
      if (HV.auth.can(permKey)) return null;
    } else if (HV.auth && HV.auth.isManager && HV.auth.isManager()) {
      return null;
    }
    if (!HV.requestManagerOverride) return null;
    const ov = await HV.requestManagerOverride(reason);
    if (!ov || !ov.ok) return false;
    return { pin: ov.pin || '', qr_token: ov.qr_token || ov.override_qr_token || '' };
  }

  async function submitVoidItem(e) {
    e.preventDefault();
    if (!state.voidTargetItem) return;
    const staff = await ensurePosStepUp({
      anyPermission: ['action:pos_void_cancel', 'action:pos_order'],
      title: 'Xác thực huỷ món',
      subtitle: 'Quét thẻ QR nhân viên trước khi huỷ món khỏi hoá đơn.',
    });
    if (!staff) return;
    const item = state.voidTargetItem;
    const itemId = item.id;
    const reason = dom.voidReason.value.trim() || 'Thu ngân huỷ món';
    const overrideReason = `Huỷ món: ${item.dish_name} (×${item.qty}) — ${reason}`;

    const overrideAuth = await ensureOverrideIfNeeded(overrideReason, null, 'action:pos_void_cancel');
    if (overrideAuth === false) return;

    const sendVoid = async (ovToUse) => {
      const payload = attachOverrideAuth({ status: 'cancelled', cancel_reason: reason }, ovToUse);
      return HV.patch(`/api/order-items/${encodeURIComponent(itemId)}`, payload);
    };

    try {
      let res;
      try {
        res = await sendVoid(overrideAuth);
      } catch (err) {
        if (err && err.status === 403 && err.code === 'MANAGER_OVERRIDE_REQUIRED' && !overrideAuth && HV.requestManagerOverride) {
          const ov = await HV.requestManagerOverride(overrideReason);
          if (!ov || !ov.ok) return;
          res = await sendVoid({ pin: ov.pin, qr_token: ov.qr_token || ov.override_qr_token });
        } else {
          throw err;
        }
      }
      closeDialog(dom.dlgVoid);
      state.voidTargetItem = null;
      if (res && res.order) upsertOpenOrder(res.order);
      else await loadPosBootstrap();
      renderAll();
      HV.toast('Đã huỷ món khỏi hoá đơn', 'info');
    } catch (err) {
      HV.toast(err.message || 'Không thể huỷ món', 'error');
    }
  }

  async function updatePricing() {
    if (!state.activeOrder) return false;
    const discount_type = dom.discountType.value === 'percent' ? 'percent' : 'amount';
    const rawVal = Number(dom.discountValue.value);
    const discount_value =
      Number.isFinite(rawVal) && rawVal >= 0
        ? discount_type === 'percent'
          ? Math.min(100, rawVal)
          : Math.round(rawVal)
        : 0;
    const rawSvc = Number(dom.serviceRate.value);
    const service_rate = Number.isFinite(rawSvc) ? Math.min(100, Math.max(0, rawSvc)) : 0;
    const rawVat = Number(dom.vatRate.value);
    const vat_rate = Number.isFinite(rawVat) ? Math.min(100, Math.max(0, rawVat)) : 0;

    const curTot = getTotals(state.activeOrder);
    const effPct =
      discount_type === 'percent'
        ? discount_value
        : curTot.subtotal > 0
        ? (discount_value / curTot.subtotal) * 100
        : 0;
    const needsOverride = effPct > 20;
    const overrideReason = `Giảm giá ${Math.round(effPct)}% (> 20%) cho ${state.activeOrder.order_code || 'đơn hiện tại'}`;

    const revertInputs = () => {
      dom.discountType.value = curTot.discount_type === 'percent' ? 'percent' : 'amount';
      dom.discountValue.value = String(curTot.discount_value || 0);
      dom.serviceRate.value = String(curTot.service_rate || 0);
      dom.vatRate.value = String(curTot.vat_rate || 0);
    };

    const staff = await ensurePosStepUp({
      anyPermission: ['action:pos_order', 'action:pos_checkout', 'action:pos_void_cancel'],
      title: 'Xác thực chỉnh giảm giá / thuế',
      subtitle: 'Điều chỉnh giảm giá, phí dịch vụ hoặc VAT được ghi nhật ký kiểm toán — vui lòng quét thẻ QR nhân viên.',
    });
    if (!staff) {
      revertInputs();
      return false;
    }

    let overrideAuth = null;
    if (needsOverride) {
      overrideAuth = await ensureOverrideIfNeeded(overrideReason, null, 'action:pos_discount_high');
      if (overrideAuth === false) {
        revertInputs();
        return false;
      }
    }

    const sendPricing = async (ovToUse) => {
      const payload = attachOverrideAuth({ discount_type, discount_value, service_rate, vat_rate }, ovToUse);
      return HV.patch(`/api/orders/${state.activeOrder.id}/pricing`, payload);
    };

    try {
      let res;
      try {
        res = await sendPricing(overrideAuth);
      } catch (err) {
        if (err && err.status === 403 && err.code === 'MANAGER_OVERRIDE_REQUIRED' && !overrideAuth && HV.requestManagerOverride) {
          const ov = await HV.requestManagerOverride(overrideReason);
          if (!ov || !ov.ok) {
            revertInputs();
            return false;
          }
          res = await sendPricing({ pin: ov.pin, qr_token: ov.qr_token || ov.override_qr_token });
        } else {
          throw err;
        }
      }
      if (res && res.order) upsertOpenOrder(res.order);
      renderAll();
      return true;
    } catch (err) {
      revertInputs();
      HV.toast(err.message || 'Không thể cập nhật giảm giá / thuế', 'error');
      return false;
    }
  }

  /* ---------------- Move, Merge, Cancel & Split ---------------- */
  function openMoveModal() {
    if (!state.activeOrder) return;
    const emptyTables = state.tables.filter(
      (t) =>
        t.status === 'empty' &&
        String(t.code) !== String(state.activeOrder.table_code)
    );
    if (emptyTables.length === 0) {
      HV.toast('Hiện không có bàn trống nào để chuyển', 'warn');
      return;
    }
    dom.moveSelect.innerHTML = emptyTables
      .map((t) => `<option value="${esc(t.code)}">Bàn ${esc(t.code)} · ${esc(t.zone)} (${t.seats} ghế)</option>`)
      .join('');
    dom.moveChips.innerHTML = emptyTables
      .map(
        (t) =>
          `<button type="button" class="hv-chip" data-pick-move="${esc(t.code)}" data-code="${esc(t.code)}">Bàn ${esc(t.code)}</button>`
      )
      .join('');
    openDialog(dom.dlgMove);
  }

  async function submitMoveTable(e) {
    e.preventDefault();
    if (!state.activeOrder || state.busyKeys.has('move')) return;
    const target = dom.moveSelect.value;
    if (!target) return;
    state.busyKeys.add('move');
    const submitBtn = e.submitter || dom.dlgMove?.querySelector('button[type="button"].hv-btn-primary');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await HV.post(`/api/orders/${state.activeOrder.id}/move-table`, {
        target_table_code: target,
      });
      closeDialog(dom.dlgMove);
      if (res && res.order) upsertOpenOrder(res.order);
      await loadPosBootstrap();
      state.selection = { kind: 'table', tableCode: String(target) };
      renderAll();
      HV.toast(`Đã chuyển đơn sang Bàn ${target}`, 'success');
    } catch (err) {
      HV.toast(err.message || 'Không thể chuyển bàn', 'error');
    } finally {
      state.busyKeys.delete('move');
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  function openMergeModal() {
    if (!state.activeOrder) return;
    const occupiedTables = state.tables.filter(
      (t) =>
        (t.status === 'occupied' || t.status === 'payment_requested') &&
        String(t.code) !== String(state.activeOrder.table_code)
    );
    if (occupiedTables.length === 0) {
      HV.toast('Không có bàn đang mở nào khác để gộp', 'warn');
      return;
    }
    dom.mergeSelect.innerHTML = occupiedTables
      .map((t) => `<option value="${esc(t.code)}">Bàn ${esc(t.code)} · ${esc(t.zone)}</option>`)
      .join('');
    dom.mergeChips.innerHTML = occupiedTables
      .map(
        (t) =>
          `<button type="button" class="hv-chip" data-pick-merge="${esc(t.code)}" data-code="${esc(t.code)}">Bàn ${esc(t.code)}</button>`
      )
      .join('');
    openDialog(dom.dlgMerge);
  }

  async function submitMergeTable(e) {
    e.preventDefault();
    if (!state.activeOrder || state.busyKeys.has('merge')) return;
    const target = dom.mergeSelect.value;
    if (!target) return;
    state.busyKeys.add('merge');
    const submitBtn = e.submitter || dom.dlgMerge?.querySelector('button[type="button"].hv-btn-primary');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await HV.post(`/api/orders/${state.activeOrder.id}/merge-table`, {
        target_table_code: target,
      });
      closeDialog(dom.dlgMerge);
      if (res && res.order) upsertOpenOrder(res.order);
      await loadPosBootstrap();
      state.selection = { kind: 'table', tableCode: String(target) };
      renderAll();
      HV.toast(`Đã gộp đơn vào Bàn ${target}`, 'success');
    } catch (err) {
      HV.toast(err.message || 'Không thể gộp bàn', 'error');
    } finally {
      state.busyKeys.delete('merge');
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  async function submitCancelOrder(e) {
    e.preventDefault();
    if (!state.activeOrder || state.busyKeys.has('cancel-order')) return;
    const staff = await ensurePosStepUp({
      anyPermission: ['action:pos_void_cancel', 'action:pos_order', 'action:pos_checkout'],
      title: 'Xác thực huỷ đơn hàng',
      subtitle: 'Huỷ toàn bộ đơn hàng yêu cầu quét thẻ QR nhân viên và ghi nhật ký kiểm toán.',
    });
    if (!staff) return;
    const reason = dom.cancelOrderReason.value.trim() || 'Thu ngân huỷ đơn';
    const overrideReason = `Huỷ toàn bộ đơn ${state.activeOrder.order_code || ''} — ${reason}`;

    const overrideAuth = await ensureOverrideIfNeeded(overrideReason, null, 'action:pos_void_cancel');
    if (overrideAuth === false) return;

    const sendCancel = async (ovToUse) => {
      const payload = attachOverrideAuth({ reason }, ovToUse);
      return HV.post(`/api/orders/${state.activeOrder.id}/cancel`, payload);
    };

    state.busyKeys.add('cancel-order');
    const submitBtn = e.submitter || dom.dlgCancelOrder?.querySelector('.hv-btn-danger');
    if (submitBtn) submitBtn.disabled = true;
    try {
      try {
        await sendCancel(overrideAuth);
      } catch (err) {
        if (err && err.status === 403 && err.code === 'MANAGER_OVERRIDE_REQUIRED' && !overrideAuth && HV.requestManagerOverride) {
          const ov = await HV.requestManagerOverride(overrideReason);
          if (!ov || !ov.ok) return;
          await sendCancel({ pin: ov.pin, qr_token: ov.qr_token || ov.override_qr_token });
        } else {
          throw err;
        }
      }
      closeDialog(dom.dlgCancelOrder);
      await loadPosBootstrap();
      HV.toast('Đã huỷ đơn hàng và giải phóng bàn', 'info');
    } catch (err) {
      HV.toast(err.message || 'Không thể huỷ đơn', 'error');
    } finally {
      state.busyKeys.delete('cancel-order');
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  async function openSplitModal() {
    if (!state.activeOrder) return;
    const activeItems = (state.activeOrder.items || []).filter((i) => i && i.status !== 'cancelled');
    if (activeItems.length === 0) return;

    const staff = await ensurePosStepUp({
      permission: 'action:pos_checkout',
      isPaymentTakeover: true,
      title: 'Đăng nhập tiếp quản tách hoá đơn',
      subtitle: 'Quét thẻ QR thu ngân để tiếp quản thanh toán tách đơn cho khách.',
    });
    if (!staff) return;
    renderTakeoverCashierBanners();

    state.splitMethod = 'cash';
    syncSplitMethodChips();

    dom.splitTbody.innerHTML = activeItems
      .map(
        (item) => `
        <tr data-item-id="${item.id}">
          <td>
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
              <input type="checkbox" class="split-cb" data-item-id="${item.id}" data-price="${item.unit_price}">
              <span>${esc(item.dish_name)}</span>
            </label>
          </td>
          <td class="hv-num">${item.qty}</td>
          <td>
            <input type="number" class="hv-input split-qty" data-item-id="${item.id}" min="1" max="${item.qty}" value="1" aria-label="Số lượng tách ${esc(item.dish_name)}">
          </td>
          <td class="is-right">${HV.vnd(item.unit_price)}</td>
        </tr>
      `
      )
      .join('');

    updateSplitPreview();
    openDialog(dom.dlgSplit);
  }

  function syncSplitMethodChips() {
    for (const btn of dom.splitMethodChips.querySelectorAll('[data-split-method]')) {
      const m = btn.getAttribute('data-split-method');
      btn.classList.toggle('is-active', m === state.splitMethod);
    }
  }

  function updateSplitPreview() {
    if (!state.activeOrder) return;
    let sub = 0;
    for (const row of dom.splitTbody.querySelectorAll('tr[data-item-id]')) {
      const cb = row.querySelector('.split-cb');
      const qtyInp = row.querySelector('.split-qty');
      if (!cb || !cb.checked) continue;
      const price = Number(cb.getAttribute('data-price')) || 0;
      const maxQ = Number(qtyInp.max) || 1;
      const q = Math.min(maxQ, Math.max(1, Math.round(Number(qtyInp.value) || 1)));
      sub += price * q;
    }
    const tot = getTotals(state.activeOrder);
    const fullSub = Math.max(0, Number(tot.subtotal) || 0);
    const fullDisc = Math.max(0, Number(tot.discount_amount) || 0);
    const discShare = fullSub > 0 && fullDisc > 0 ? Math.min(sub, Math.round((fullDisc * sub) / fullSub)) : 0;
    const afterDisc = Math.max(0, sub - discShare);
    const svc = Math.round(afterDisc * (tot.service_rate / 100));
    const vat = Math.round((afterDisc + svc) * (tot.vat_rate / 100));
    dom.splitPreviewTotal.textContent = HV.vnd(afterDisc + svc + vat);
  }

  async function submitSplitBill(e) {
    e.preventDefault();
    if (!state.activeOrder || state.busyKeys.has('split')) return;
    const staff = await ensurePosStepUp({
      permission: 'action:pos_checkout',
      isPaymentTakeover: true,
      title: 'Đăng nhập tiếp quản tách hoá đơn',
      subtitle: 'Quét thẻ QR thu ngân để xác nhận thanh toán phần tách.',
    });
    if (!staff) return;
    const picked = [];
    for (const row of dom.splitTbody.querySelectorAll('tr[data-item-id]')) {
      const cb = row.querySelector('.split-cb');
      const qtyInp = row.querySelector('.split-qty');
      if (!cb || !cb.checked) continue;
      const itemId = Number(row.getAttribute('data-item-id'));
      const maxQ = Number(qtyInp.max) || 1;
      const q = Math.min(maxQ, Math.max(1, Math.round(Number(qtyInp.value) || 1)));
      picked.push({ order_item_id: itemId, qty: q });
    }
    if (picked.length === 0) {
      HV.toast('Vui lòng chọn ít nhất 1 món để tách hoá đơn', 'warn');
      return;
    }
    const tot = getTotals(state.activeOrder);
    const splitPayload = {
      items: picked,
      vat_rate: tot.vat_rate,
      service_rate: tot.service_rate,
      payment_method: state.splitMethod,
    };
    const idemKey = getPosIdemKey('split', JSON.stringify({ id: state.activeOrder.id, splitPayload }));
    state.busyKeys.add('split');
    const submitBtn = e.submitter || dom.dlgSplit?.querySelector('.hv-btn-primary');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await HV.post(`/api/orders/${state.activeOrder.id}/split-checkout`, splitPayload, {
        headers: { 'Idempotency-Key': idemKey },
      });
      clearPosIdemKey('split');
      closeDialog(dom.dlgSplit);
      await loadPosBootstrap();
      if (res && res.invoice) {
        showReceiptModal(res.invoice);
      }
      HV.toast('Đã thanh toán phần tách hoá đơn', 'success');
    } catch (err) {
      if (!err || err.status !== 0) clearPosIdemKey('split');
      HV.toast(err.message || 'Không thể tách hoá đơn', 'error');
    } finally {
      state.busyKeys.delete('split');
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  /* ---------------- Checkout & Printable Receipt ---------------- */
  function orderHasUnservedItems(order) {
    if (!order || !Array.isArray(order.items)) return false;
    return order.items.some((i) => i && i.status !== 'cancelled' && i.status !== 'served');
  }

  async function openCheckoutModal() {
    if (!state.activeOrder) return;
    const staff = await ensurePosStepUp({
      permission: 'action:pos_checkout',
      isPaymentTakeover: true,
      title: 'Đăng nhập tiếp quản thanh toán',
      subtitle: 'Quét thẻ QR nhân viên thu ngân để tiếp quản và chốt hoá đơn cho khách.',
    });
    if (!staff) return;
    renderTakeoverCashierBanners();
    clearPosIdemKey('checkout');
    const tot = getTotals(state.activeOrder);
    const hasUnserved = orderHasUnservedItems(state.activeOrder);
    state.payMethod = 'cash';
    dom.checkoutGrandTotal.textContent = HV.vnd(tot.grand_total);
    dom.cashTendered.value = String(tot.grand_total);
    dom.checkoutUnservedBox.hidden = !hasUnserved;
    document.getElementById('btn-confirm-checkout').hidden = hasUnserved;
    syncCheckoutMethodUi();
    updateCashChangePreview();

    if (window.HVQR && typeof window.HVQR.toSVG === 'function') {
      const bank = state.storeSettings || state.settings || {};
      const bankName = bank.bank_name || '';
      const bankAcc = bank.bank_account_no || bank.bank_account || '';
      const bankBin = bank.bank_bin || '970436';
      const bankHolder = bank.bank_holder || '';
      const qrText = bankAcc
        ? HV.buildVietQrPayload(bankBin, bankAcc, tot.grand_total, state.activeOrder.order_code)
        : `HUONGVIET|ORDER:${state.activeOrder.order_code}|VND:${tot.grand_total}`;
      dom.checkoutQrSvg.innerHTML = window.HVQR.toSVG(qrText, { ecc: 'M', margin: 4, size: 176 });
      if (dom.checkoutBankInfo) {
        if (bankAcc || bankName) {
          dom.checkoutBankInfo.hidden = false;
          dom.checkoutBankInfo.innerHTML = `
            <div><strong>Ngân hàng:</strong> ${esc(bankName || 'Ngân hàng quán')}</div>
            ${bankAcc ? `<div><strong>Số TK:</strong> <code>${esc(bankAcc)}</code></div>` : ''}
            ${bankHolder ? `<div><strong>Chủ TK:</strong> ${esc(bankHolder)}</div>` : ''}
            <div><strong>Nội dung CK:</strong> <code>${esc(state.activeOrder.order_code)}</code></div>
          `;
        } else {
          dom.checkoutBankInfo.hidden = true;
          dom.checkoutBankInfo.innerHTML = '';
        }
      }
    } else if (dom.checkoutQrSvg) {
      dom.checkoutQrSvg.innerHTML = '<span class="hv-muted" style="font-size:0.78rem;">Không tải được bộ tạo mã QR</span>';
    }
    openDialog(dom.dlgCheckout);
  }

  function syncCheckoutMethodUi() {
    for (const btn of dom.checkoutMethodChips.querySelectorAll('[data-pay-method]')) {
      const m = btn.getAttribute('data-pay-method');
      btn.classList.toggle('is-active', m === state.payMethod);
    }
    dom.checkoutCashBox.hidden = state.payMethod !== 'cash';
    dom.checkoutTransferBox.hidden = state.payMethod !== 'transfer';
  }

  function updateCashChangePreview() {
    if (!state.activeOrder) return;
    const tot = getTotals(state.activeOrder);
    const tendered = Math.round(Number(dom.cashTendered.value) || 0);
    const diff = tendered - tot.grand_total;
    dom.checkoutChangeDue.textContent = diff >= 0 ? HV.vnd(diff) : `Thiếu ${HV.vnd(Math.abs(diff))}`;
  }

  async function executeCheckout(unservedAction = null, reconcileQrPayments = false) {
    if (!state.activeOrder || state.busy) return;
    const staff = await ensurePosStepUp({
      permission: 'action:pos_checkout',
      isPaymentTakeover: true,
      title: 'Đăng nhập tiếp quản thanh toán',
      subtitle: 'Quét thẻ QR thu ngân để xác nhận chốt hoá đơn thanh toán.',
    });
    if (!staff) return;
    const orderToPay = state.activeOrder;
    const tot = getTotals(orderToPay);

    if (!unservedAction && orderHasUnservedItems(orderToPay)) {
      dom.checkoutUnservedBox.hidden = false;
      document.getElementById('btn-confirm-checkout').hidden = true;
      return;
    }

    const body = {
      payment_method: state.payMethod,
      discount_type: tot.discount_type,
      discount_value: tot.discount_value,
      service_rate: tot.service_rate,
      vat_rate: tot.vat_rate,
    };
    if (reconcileQrPayments === true) {
      body.reconcile_qr_payments = true;
    }
    if (state.payMethod === 'cash') {
      const rawStr = String(dom.cashTendered.value ?? '').trim();
      const rawCash = rawStr === '' ? NaN : Number(rawStr);
      if (!Number.isFinite(rawCash) || rawCash < 0) {
        HV.toast('Vui lòng nhập số tiền khách đưa hợp lệ', 'error');
        dom.cashTendered.focus();
        return;
      }
      body.cash_tendered = Math.round(rawCash);
      if (body.cash_tendered < tot.grand_total && unservedAction !== 'cancel_unserved') {
        HV.toast('Số tiền khách đưa nhỏ hơn tổng cần thanh toán', 'error');
        dom.cashTendered.focus();
        return;
      }
    }
    if (unservedAction) {
      body.unserved_action = unservedAction;
    }

    const idemKey = getPosIdemKey('checkout', JSON.stringify({ id: orderToPay.id, body }));
    const btnConfirm = document.getElementById('btn-confirm-checkout');
    const btnServeAll = document.getElementById('btn-unserved-serve-all');
    const btnCancelUn = document.getElementById('btn-unserved-cancel');
    let retryReconcile = false;
    state.busy = true;
    if (btnConfirm) btnConfirm.disabled = true;
    if (btnServeAll) btnServeAll.disabled = true;
    if (btnCancelUn) btnCancelUn.disabled = true;
    try {
      const res = await HV.post(`/api/orders/${orderToPay.id}/checkout`, body, {
        headers: { 'Idempotency-Key': idemKey },
      });
      clearPosIdemKey('checkout');
      closeDialog(dom.dlgCheckout);
      const inv = (res && res.invoice) || res;
      if (state.selection && state.selection.kind === 'takeaway') {
        state.selection = null;
      }
      state.openOrders = state.openOrders.filter((o) => Number(o.id) !== Number(orderToPay.id));
      state.activeOrder = null;
      if (inv && inv.invoice_code) {
        showReceiptModal(inv);
      }
      renderAll();
      loadPosBootstrap();
      if (res && res.drawer && res.drawer.kick_recommended) {
        HV.toast(`Thanh toán tiền mặt thành công! Mở két · ESC/POS ${res.drawer.escpos_hex || '1B 70 00 19 FA'}`, 'success', 4200);
      } else {
        HV.toast('Thanh toán thành công!', 'success');
      }
    } catch (err) {
      if (err && err.code === 'UNSERVED_ITEMS') {
        dom.checkoutUnservedBox.hidden = false;
        if (btnConfirm) btnConfirm.hidden = true;
      } else if (err && err.code === 'QR_PAYMENT_EXISTS' && !reconcileQrPayments) {
        clearPosIdemKey('checkout');
        const details =
          (err.details && typeof err.details === 'object' ? err.details : null) ||
          (err.data && err.data.details && typeof err.data.details === 'object' ? err.data.details : null) ||
          (err.data && err.data.error && err.data.error.details && typeof err.data.error.details === 'object'
            ? err.data.error.details
            : null);
        const verifiedTotal = Number(details && details.verifiedTotal);
        const verifiedCount = Number(details && details.verifiedCount);
        const summaryLine =
          Number.isFinite(verifiedTotal) && verifiedTotal > 0
            ? `Đơn hàng này đã có ${verifiedCount > 0 ? `${verifiedCount} giao dịch ` : ''}VietQR đã xác nhận với tổng ${HV.vnd(verifiedTotal)}.`
            : (err.message || 'Đơn hàng này đã có thanh toán VietQR đã xác nhận tại bàn.');
        const confirmed = window.confirm(
          `${summaryLine}\n\n` +
          `Để tránh thu trùng tiền của khách, vui lòng kiểm tra lại các khoản VietQR đã nhận trước khi chốt hoá đơn.\n\n` +
          `Bạn đã đối soát và muốn tiếp tục xác nhận thanh toán đơn này?`
        );
        if (confirmed) {
          retryReconcile = true;
        } else {
          HV.toast('Đã giữ lại đơn hàng để bạn đối soát thanh toán VietQR.', 'info');
        }
      } else {
        if (!err || err.status !== 0) clearPosIdemKey('checkout');
        HV.toast(err.message || 'Không thể hoàn tất thanh toán', 'error');
      }
    } finally {
      state.busy = false;
      if (btnConfirm) btnConfirm.disabled = false;
      if (btnServeAll) btnServeAll.disabled = false;
      if (btnCancelUn) btnCancelUn.disabled = false;
    }
    if (retryReconcile) {
      return executeCheckout(unservedAction, true);
    }
  }

  function buildReceiptInnerHtml(inv) {
    const rName = state.settings.restaurant_name || 'NHÀ HÀNG HƯƠNG VIỆT';
    const rAddr = state.settings.restaurant_address || '38 Hàng Hành, Hoàn Kiếm, Hà Nội';
    const rPhone = state.settings.restaurant_phone || '024 3825 8899';
    const payLabel = HV.PAYMENT_LABELS[inv.payment_method] || inv.payment_method;
    const tableDesc =
      inv.order_type === 'takeaway' || String(inv.table_code).toUpperCase() === 'MV'
        ? 'Mang về'
        : `Bàn ${inv.table_code} · ${inv.zone || ''}`;

    const rowsHtml = (inv.items || [])
      .map((it) => {
        const lineTot = Number(it.line_total ?? Number(it.unit_price) * Number(it.qty));
        return `
          <tr>
            <td>${esc(it.dish_name)}</td>
            <td class="is-right">${Number(it.qty) || 1}</td>
            <td class="is-right">${HV.vnd(it.unit_price)}</td>
            <td class="is-right">${HV.vnd(lineTot)}</td>
          </tr>
        `;
      })
      .join('');

    return `
      <div class="rcp-header">
        <div class="rcp-brand">${esc(rName)}</div>
        <div>${esc(rAddr)} · ĐT: ${esc(rPhone)}</div>
        <div class="rcp-title">HOÁ ĐƠN THANH TOÁN${inv.is_split ? ' (TÁCH ĐƠN)' : ''}</div>
      </div>
      <div class="rcp-meta">
        <div>Mã HĐ: <strong>${esc(inv.invoice_code)}</strong></div>
        <div> Phục vụ: <strong>${esc(tableDesc)}</strong></div>
        <div>Giờ vào: ${esc(HV.formatTime(inv.opened_at))}</div>
        <div>Thanh toán: ${esc(HV.formatDateTime(inv.paid_at))}</div>
        <div>Thu ngân: ${esc(inv.cashier_name || 'Thu ngân')}</div>
        <div>PTTT: <strong>${esc(payLabel)}</strong></div>
      </div>
      <table class="rcp-table">
        <thead>
          <tr>
            <th>Tên món</th>
            <th class="is-right">SL</th>
            <th class="is-right">Đơn giá</th>
            <th class="is-right">T.Tiền</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div class="rcp-totals">
        <div class="rcp-row"><span>Tạm tính:</span><span>${HV.vnd(inv.subtotal)}</span></div>
        ${
          Number(inv.discount_amount) > 0
            ? `<div class="rcp-row"><span>Giảm giá:</span><span>-${HV.vnd(inv.discount_amount)}</span></div>`
            : ''
        }
        ${
          Number(inv.service_amount) > 0
            ? `<div class="rcp-row"><span>Phí phục vụ (${inv.service_rate}%):</span><span>${HV.vnd(inv.service_amount)}</span></div>`
            : ''
        }
        ${
          Number(inv.vat_amount) > 0
            ? `<div class="rcp-row"><span>Thuế VAT (${inv.vat_rate}%):</span><span>${HV.vnd(inv.vat_amount)}</span></div>`
            : ''
        }
        <div class="rcp-row is-grand"><span>TỔNG CỘNG:</span><span>${HV.vnd(inv.grand_total)}</span></div>
        ${
          inv.payment_method === 'cash'
            ? `<div class="rcp-row"><span>Tiền khách đưa:</span><span>${HV.vnd(inv.cash_tendered)}</span></div>
               <div class="rcp-row"><span>Tiền thừa trả khách:</span><span>${HV.vnd(inv.change_due)}</span></div>`
            : ''
        }
      </div>
      <div class="rcp-footer">
        <strong>Cảm ơn Quý khách &amp; Hẹn gặp lại!</strong>
        <div>Hương Việt — Tinh hoa ẩm thực ba miền</div>
      </div>
    `;
  }

  function showReceiptModal(inv) {
    state.lastInvoice = inv;
    const html = buildReceiptInnerHtml(inv);
    dom.receiptPreview.innerHTML = html;
    dom.printArea.innerHTML = html;
    openDialog(dom.dlgReceipt);
  }

  function downloadCurrentReceipt() {
    if (!state.lastInvoice) return;
    const inv = state.lastInvoice;
    const docHtml = `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><title>Hoa don ${esc(
      inv.invoice_code
    )}</title><style>body{font-family:system-ui,sans-serif;max-width:360px;margin:20px auto;color:#000}table{width:100%;border-collapse:collapse}th,td{padding:5px 3px;border-bottom:1px dotted #bbb;text-align:left}.is-right{text-align:right}.rcp-header,.rcp-footer{text-align:center;margin:10px 0}.rcp-row{display:flex;justify-content:space-between;margin:3px 0}.is-grand{font-weight:700;font-size:1.1em;border-top:1px dashed #000;padding-top:6px}</style></head><body>${buildReceiptInnerHtml(
      inv
    )}</body></html>`;
    const blob = new Blob([docHtml], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `HoaDon-${inv.invoice_code}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  /* ---------------- Reservations & Paid Invoice History ---------------- */
  function openReservationsDialog() {
    const list = state.reservations.filter((r) => r && r.status === 'confirmed');
    if (list.length === 0) {
      dom.rsvList.innerHTML = '<div class="hv-empty">Chưa có đặt bàn nào đang chờ nhận bàn.</div>';
    } else {
      const emptyTables = state.tables.filter((t) => t.status === 'empty' || t.status === 'reserved');
      dom.rsvList.innerHTML = list
        .map((r) => {
          const opts = emptyTables
            .map((t) => {
              const sel = Number(t.id) === Number(r.table_id) ? ' selected' : '';
              return `<option value="${esc(t.code)}"${sel}>Bàn ${esc(t.code)} (${esc(t.zone)})</option>`;
            })
            .join('');
          return `
            <div class="pos-rsv-card" data-rsv-id="${r.id}">
              <div>
                <strong>${esc(r.customer_name)}</strong> · ${esc(r.phone)}<br>
                <span class="hv-muted">${esc(r.booking_date)} lúc ${esc(r.booking_time)} · ${r.guest_count} khách · ${esc(r.zone)}</span>
              </div>
              <div class="hv-chips">
                <select class="hv-select pos-mini-select rsv-table-pick" aria-label="Chọn bàn nhận khách">${opts}</select>
                <button type="button" class="hv-btn hv-btn-sm hv-btn-gold" data-modal-checkin="${r.id}">Nhận bàn</button>
                <button type="button" class="hv-btn hv-btn-sm hv-btn-danger" data-modal-cancel-rsv="${r.id}">Huỷ</button>
              </div>
            </div>
          `;
        })
        .join('');
    }
    openDialog(dom.dlgReservations);
  }

  async function checkInReservation(rsvId, tableCode) {
    if (!tableCode) {
      HV.toast('Vui lòng chọn bàn trống để nhận khách', 'warn');
      return;
    }
    try {
      await HV.post(`/api/reservations/${encodeURIComponent(rsvId)}/check-in`, {
        table_code: tableCode,
        send_preordered: true,
      });
      closeDialog(dom.dlgReservations);
      await loadPosBootstrap();
      await selectTable(tableCode);
      HV.toast(`Đã nhận bàn ${tableCode} cho khách đặt trước`, 'success');
    } catch (err) {
      HV.toast(err.message || 'Không thể nhận bàn đặt trước', 'error');
    }
  }

  const INV_STATUS_META = Object.freeze({
    paid: { label: 'Đã TT', cls: 'is-paid' },
    adjusted: { label: 'Đã điều chỉnh', cls: 'is-adjusted' },
    refunded: { label: 'Hoàn tiền', cls: 'is-refunded' },
    voided: { label: 'Đã huỷ', cls: 'is-voided' },
  });

  const ADJ_KIND_LABELS = Object.freeze({
    discount_adjust: 'Giảm giá bù / Sửa tổng',
    method_change: 'Đổi PT thanh toán',
    partial_refund: 'Hoàn tiền một phần',
    full_refund: 'Hoàn tiền toàn bộ',
    void_paid: 'Huỷ HĐ đã TT',
  });

  async function openHistoryDialog() {
    if (!getCurrentStaff()) {
      const staff = await ensurePosStepUp({
        anyPermission: ['admin:reports', 'admin:invoices', 'action:pos_checkout'],
        title: 'Xác thực xem lịch sử hoá đơn',
        subtitle: 'Quét thẻ QR thu ngân hoặc quản lý để xem và in lại hoá đơn trong ngày.',
      });
      if (!staff) return;
    }
    openDialog(dom.dlgHistory);
    dom.historyList.innerHTML = '<div class="hv-empty">Đang tải danh sách hoá đơn…</div>';
    try {
      const rep = await HV.get('/api/admin/revenue', { period: 'day' });
      const invoices = (rep && rep.invoices) || [];
      if (invoices.length === 0) {
        dom.historyList.innerHTML = '<div class="hv-empty">Chưa có hoá đơn nào trong ngày hôm nay.</div>';
        return;
      }
      dom.historyList.innerHTML = `
        <table class="hv-table">
          <thead>
            <tr>
              <th>Mã HĐ</th>
              <th>Giờ</th>
              <th>Bàn</th>
              <th>PTTT / TT</th>
              <th class="is-right">Tổng thu</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${invoices
              .slice(0, 30)
              .map((inv) => {
                const stKey = String(inv.status || 'paid').toLowerCase();
                const stMeta = INV_STATUS_META[stKey] || INV_STATUS_META.paid;
                const displayTotal = Number(inv.adjusted_total ?? inv.grand_total ?? 0);
                const refunded = Number(inv.refunded_total || 0);
                return `
              <tr>
                <td><strong>${esc(inv.invoice_code)}</strong></td>
                <td class="hv-num">${esc(HV.formatTime(inv.paid_at))}</td>
                <td>${esc(inv.table_code === 'MV' ? 'Mang về' : 'Bàn ' + inv.table_code)}</td>
                <td>
                  <div>${esc(HV.PAYMENT_LABELS[inv.payment_method] || inv.payment_method)}</div>
                  <span class="pos-inv-status-pill ${stMeta.cls}">${esc(stMeta.label)}</span>
                </td>
                <td class="is-right">
                  <strong>${HV.vnd(displayTotal)}</strong>
                  ${refunded > 0 ? `<div class="hv-muted" style="font-size:0.7rem;">Hoàn: ${HV.vnd(refunded)}</div>` : ''}
                </td>
                <td class="is-right">
                  <div class="pos-hist-actions">
                    <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-reprint-inv="${inv.id}">Xem / In</button>
                    <button type="button" class="hv-btn hv-btn-sm hv-btn-danger" data-adjust-inv="${inv.id}">Điều chỉnh / Hoàn</button>
                  </div>
                </td>
              </tr>
            `;
              })
              .join('')}
          </tbody>
        </table>
      `;
    } catch (err) {
      if (err && err.status === 403) {
        dom.historyList.innerHTML = '<div class="hv-empty"><strong>Chức năng yêu cầu quyền Quản lý</strong><p>Liên hệ Quản lý để xem lịch sử hoá đơn tổng hợp trong ngày.</p></div>';
        return;
      }
      dom.historyList.innerHTML = `<div class="hv-empty">${esc(err.message)}</div>`;
    }
  }

  function syncAdjModeUi() {
    const mode = state.adjMode || 'discount_adjust';
    document.querySelectorAll('#invadj-mode-btns [data-adj-kind]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-adj-kind') === mode);
    });
    const pDisc = document.getElementById('invadj-pane-discount');
    const pMeth = document.getElementById('invadj-pane-method');
    const pRef = document.getElementById('invadj-pane-refund');
    const pVoid = document.getElementById('invadj-pane-void');
    if (pDisc) pDisc.hidden = mode !== 'discount_adjust';
    if (pMeth) pMeth.hidden = mode !== 'method_change';
    if (pRef) pRef.hidden = mode !== 'partial_refund' && mode !== 'full_refund';
    if (pVoid) pVoid.hidden = mode !== 'void_paid';
  }

  async function openInvoiceAdjustModal(invId) {
    const staff = await ensurePosStepUp({
      anyPermission: ['action:pos_invoice_adjust', 'action:pos_checkout', 'admin:invoices'],
      isPaymentTakeover: true,
      title: 'Xác thực điều chỉnh / hoàn tiền hoá đơn',
      subtitle: 'Điều chỉnh hoá đơn đã thu hoặc hoàn tiền yêu cầu quét thẻ QR nhân viên.',
    });
    if (!staff) return;
    const dlg = document.getElementById('dlg-invoice-adjust');
    if (!dlg) return;
    try {
      const [invRes, adjRes] = await Promise.all([
        HV.get(`/api/invoices/${encodeURIComponent(invId)}`),
        HV.get(`/api/admin/invoices/${encodeURIComponent(invId)}/adjustments`).catch(() => ({ adjustments: [] })),
      ]);
      const inv = (invRes && invRes.invoice) || invRes;
      if (!inv || !inv.id) {
        HV.toast('Không tìm thấy thông tin hoá đơn', 'error');
        return;
      }
      state.adjInvoice = inv;
      state.adjMode = 'discount_adjust';
      const origTotal = Number(inv.grand_total || 0);
      const curTotal = Number(inv.adjusted_total ?? origTotal);
      const refunded = Number(inv.refunded_total || 0);
      const refundable = Math.max(0, origTotal - refunded);

      document.getElementById('invadj-summary').innerHTML = `
        <div class="pos-shift-formula-title">Hoá đơn ${esc(inv.invoice_code)} · ${esc(inv.table_code === 'MV' ? 'Mang về' : 'Bàn ' + inv.table_code)}</div>
        <div class="pos-formula-rows">
          <div class="pos-formula-row"><span>Tổng gốc:</span><strong>${HV.vnd(origTotal)}</strong></div>
          <div class="pos-formula-row"><span>Tổng sau điều chỉnh:</span><strong>${HV.vnd(curTotal)}</strong></div>
          <div class="pos-formula-row"><span>Đã hoàn / Còn hoàn được:</span><strong>${HV.vnd(refunded)} / ${HV.vnd(refundable)}</strong></div>
          <div class="pos-formula-row"><span>Phương thức hiện tại:</span><strong>${esc(HV.PAYMENT_LABELS[inv.payment_method] || inv.payment_method)}</strong></div>
        </div>
      `;
      document.getElementById('invadj-new-method').value = inv.payment_method || 'cash';
      document.getElementById('invadj-refund-amt').value = String(refundable);
      document.getElementById('invadj-reason').value = '';
      syncAdjModeUi();

      const histEl = document.getElementById('invadj-history');
      const adjList = Array.isArray(adjRes?.adjustments) ? adjRes.adjustments : Array.isArray(adjRes?.items) ? adjRes.items : [];
      if (histEl) {
        if (adjList.length === 0) {
          histEl.hidden = true;
          histEl.innerHTML = '';
        } else {
          histEl.hidden = false;
          histEl.innerHTML = `
            <span class="hv-label">Lịch sử điều chỉnh (${adjList.length})</span>
            ${adjList
              .map(
                (a) => `<div class="pos-adj-hist-item">
                  <strong>${esc(ADJ_KIND_LABELS[a.kind] || a.kind)}</strong> · ${esc(HV.formatDateTime(a.created_at))}
                  <div>${HV.vnd(a.before_total)} → <strong>${HV.vnd(a.after_total)}</strong>${Number(a.refund_amount) > 0 ? ` · Hoàn ${HV.vnd(a.refund_amount)}` : ''}</div>
                  <div class="hv-muted">Lý do: ${esc(a.reason || '—')} · NV: ${esc(a.actor_name || a.actor_code || '—')}${a.authorizer_name ? ' · Duyệt: ' + esc(a.authorizer_name) : ''}</div>
                </div>`
              )
              .join('')}
          `;
        }
      }
      openDialog(dlg);
    } catch (err) {
      HV.toast(err.message || 'Không thể tải dữ liệu điều chỉnh hoá đơn', 'error');
    }
  }

  function printCreditNote80mm(inv, adj) {
    const rName = state.settings.restaurant_name || 'NHÀ HÀNG HƯƠNG VIỆT';
    const html = `
      <div class="rcp-header">
        <div class="rcp-brand">${esc(rName)}</div>
        <div class="rcp-title">PHIẾU ĐIỀU CHỈNH / CREDIT NOTE</div>
        <div>HĐ gốc: ${esc(inv?.invoice_code || '')}</div>
      </div>
      <div class="rcp-meta">
        <div>Loại: ${esc(ADJ_KIND_LABELS[adj?.kind] || adj?.kind || '')}</div>
        <div>Lúc: ${esc(HV.formatDateTime(adj?.created_at || new Date().toISOString()))}</div>
        <div>Người lập: ${esc(adj?.actor_name || '—')}</div>
        <div>Duyệt: ${esc(adj?.authorizer_name || adj?.actor_name || '—')}</div>
      </div>
      <div class="rcp-totals">
        <div class="rcp-row"><span>Tổng trước sửa:</span><span>${HV.vnd(adj?.before_total ?? inv?.grand_total ?? 0)}</span></div>
        <div class="rcp-row is-grand"><span>Tổng sau sửa:</span><span>${HV.vnd(adj?.after_total ?? 0)}</span></div>
        ${Number(adj?.refund_amount) > 0 ? `<div class="rcp-row"><span>Số tiền hoàn (${esc(HV.PAYMENT_LABELS[adj.refund_method] || adj.refund_method || '')}):</span><span>${HV.vnd(adj.refund_amount)}</span></div>` : ''}
        ${adj?.before_method && adj?.after_method && adj.before_method !== adj.after_method ? `<div class="rcp-row"><span>Đổi PTTT:</span><span>${esc(HV.PAYMENT_LABELS[adj.before_method] || adj.before_method)} → ${esc(HV.PAYMENT_LABELS[adj.after_method] || adj.after_method)}</span></div>` : ''}
      </div>
      <div class="rcp-footer">Lý do: ${esc(adj?.reason || '—')}</div>
    `;
    if (dom.receiptPreview) dom.receiptPreview.innerHTML = html;
    if (dom.printArea) dom.printArea.innerHTML = html;
    openDialog(dom.dlgReceipt);
  }

  async function submitInvoiceAdjust() {
    const staff = await ensurePosStepUp({
      anyPermission: ['action:pos_invoice_adjust', 'action:pos_checkout', 'admin:invoices'],
      isPaymentTakeover: true,
      title: 'Xác thực điều chỉnh / hoàn tiền hoá đơn',
      subtitle: 'Quét thẻ QR nhân viên trước khi lập Credit Note / hoàn tiền.',
    });
    if (!staff) return;
    const inv = state.adjInvoice;
    if (!inv) return;
    const kind = state.adjMode || 'discount_adjust';
    const reason = (document.getElementById('invadj-reason')?.value || '').trim();
    if (reason.length < 3) {
      HV.toast('Lý do điều chỉnh phải có ít nhất 3 ký tự', 'warn');
      return;
    }

    const basePayload = { kind, reason };
    if (kind === 'discount_adjust') {
      basePayload.discount_type = document.getElementById('invadj-disc-type')?.value || 'percent';
      basePayload.discount_value = Number(document.getElementById('invadj-disc-val')?.value) || 0;
    } else if (kind === 'method_change') {
      basePayload.new_method = document.getElementById('invadj-new-method')?.value || 'cash';
    } else if (kind === 'partial_refund' || kind === 'full_refund') {
      const amt = Math.round(Number(document.getElementById('invadj-refund-amt')?.value) || 0);
      if (kind === 'partial_refund' && amt <= 0) {
        HV.toast('Số tiền hoàn phải lớn hơn 0', 'warn');
        return;
      }
      basePayload.refund_amount = amt;
      basePayload.refund_method = document.getElementById('invadj-refund-method')?.value || 'cash';
    }

    const overrideReason = `${ADJ_KIND_LABELS[kind] || kind} HĐ ${inv.invoice_code} — ${reason}`;
    const overrideAuth = await ensureOverrideIfNeeded(overrideReason, null, 'action:pos_invoice_adjust');
    if (overrideAuth === false) return;

    const sendAdj = async (ovToUse) => {
      const payload = attachOverrideAuth(Object.assign({}, basePayload), ovToUse);
      return HV.post(`/api/admin/invoices/${encodeURIComponent(inv.id)}/adjust`, payload);
    };

    const btn = document.getElementById('btn-confirm-invadj');
    if (btn) btn.disabled = true;
    try {
      let res;
      try {
        res = await sendAdj(overrideAuth);
      } catch (err) {
        if (err && err.status === 403 && err.code === 'MANAGER_OVERRIDE_REQUIRED' && !overrideAuth && HV.requestManagerOverride) {
          const ov = await HV.requestManagerOverride(overrideReason);
          if (!ov || !ov.ok) return;
          res = await sendAdj({ pin: ov.pin, qr_token: ov.qr_token || ov.override_qr_token });
        } else {
          throw err;
        }
      }
      closeDialog(document.getElementById('dlg-invoice-adjust'));
      closeDialog(dom.dlgHistory);
      printCreditNote80mm(res?.invoice || inv, res?.adjustment || basePayload);
      HV.toast('Đã điều chỉnh hoá đơn & lập Credit Note!', 'success');
    } catch (err) {
      HV.toast(err.message || 'Không thể điều chỉnh hoá đơn', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handlePosQrApproval(orderId, action) {
    const staff = await ensurePosStepUp({
      permission: 'action:qr_approve',
      title: action === 'approve' ? 'Xác thực duyệt đơn QR' : 'Xác thực từ chối đơn QR',
      subtitle: 'Duyệt hoặc từ chối đơn QR yêu cầu quét thẻ QR nhân viên có quyền (action:qr_approve).',
    });
    if (!staff) return;
    const lockKey = `qrappr:${orderId}`;
    if (state.busyKeys.has(lockKey)) return;
    state.busyKeys.add(lockKey);
    try {
      const endpoint = action === 'approve'
        ? `/api/orders/${encodeURIComponent(orderId)}/approve-qr`
        : `/api/orders/${encodeURIComponent(orderId)}/reject-qr`;
      const res = await HV.post(endpoint, {});
      state.pendingApprovals = state.pendingApprovals.filter((o) => Number(o.id) !== Number(orderId));
      if (res && res.order && res.order.status === 'open') {
        upsertOpenOrder(res.order);
      }
      renderAll();
      HV.toast(
        action === 'approve' ? 'Đã duyệt đơn QR chuyển vào Bếp!' : 'Đã từ chối đơn QR nghi spam.',
        action === 'approve' ? 'success' : 'info'
      );
    } catch (err) {
      HV.toast(err.message || 'Không thể xử lý duyệt đơn QR', 'error');
      await loadPosBootstrap();
    } finally {
      state.busyKeys.delete(lockKey);
    }
  }

  /* ---------------- Event Wiring ---------------- */
  document.getElementById('btn-new-takeaway').addEventListener('click', startNewTakeawayDraft);
  document.getElementById('btn-open-reservations').addEventListener('click', openReservationsDialog);
  document.getElementById('btn-open-history').addEventListener('click', openHistoryDialog);

  dom.zoneChips.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-zone]');
    if (!btn) return;
    state.zoneFilter = btn.getAttribute('data-zone') || 'Tất cả';
    state.floorPage = 0;
    for (const c of dom.zoneChips.querySelectorAll('[data-zone]')) {
      const on = c === btn;
      c.classList.toggle('is-active', on);
      c.setAttribute('aria-pressed', String(on));
    }
    renderFloorGrid();
  });

  dom.statusChips.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-status]');
    if (!btn) return;
    state.statusFilter = btn.getAttribute('data-status') || 'all';
    state.floorPage = 0;
    for (const c of dom.statusChips.querySelectorAll('[data-status]')) {
      const on = c === btn;
      c.classList.toggle('is-active', on);
      c.setAttribute('aria-pressed', String(on));
    }
    renderFloorGrid();
  });

  dom.menuSearch.addEventListener('input', (e) => {
    state.menuSearch = e.target.value || '';
    state.menuPage = 0;
    renderMenuCatalog();
  });

  dom.menuCats.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mcat]');
    if (!btn) return;
    state.menuCat = btn.getAttribute('data-mcat') || 'Tất cả';
    state.menuPage = 0;
    for (const c of dom.menuCats.querySelectorAll('[data-mcat]')) {
      const on = c === btn;
      c.classList.toggle('is-active', on);
      c.setAttribute('aria-pressed', String(on));
    }
    renderMenuCatalog();
  });

  document.getElementById('pos-floor-prev')?.addEventListener('click', () => {
    if (state.floorPage > 0) { state.floorPage--; renderFloorGrid(); }
  });
  document.getElementById('pos-floor-next')?.addEventListener('click', () => {
    state.floorPage++; renderFloorGrid();
  });
  document.getElementById('pos-menu-prev')?.addEventListener('click', () => {
    if (state.menuPage > 0) { state.menuPage--; renderMenuCatalog(); }
  });
  document.getElementById('pos-menu-next')?.addEventListener('click', () => {
    state.menuPage++; renderMenuCatalog();
  });

  let posResizeTimer = null;
  const onPosResize = () => {
    clearTimeout(posResizeTimer);
    posResizeTimer = setTimeout(() => {
      renderFloorGrid();
      renderMenuCatalog();
    }, 120);
  };
  window.addEventListener('resize', onPosResize);
  if (typeof window.__HV_REGISTER_DISPOSE__ === 'function') {
    window.__HV_REGISTER_DISPOSE__(() => {
      clearTimeout(posResizeTimer);
      window.removeEventListener('resize', onPosResize);
    });
  }

  dom.discountType.addEventListener('change', updatePricing);
  dom.discountValue.addEventListener('change', updatePricing);
  document.getElementById('btn-apply-discount').addEventListener('click', updatePricing);
  dom.serviceRate.addEventListener('change', updatePricing);
  dom.vatRate.addEventListener('change', updatePricing);

  document.getElementById('btn-move-table').addEventListener('click', openMoveModal);
  document.getElementById('btn-merge-table').addEventListener('click', openMergeModal);
  document.getElementById('btn-split-bill').addEventListener('click', openSplitModal);
  document.getElementById('btn-cancel-order').addEventListener('click', async () => {
    const staff = await ensurePosStepUp({
      anyPermission: ['action:pos_void_cancel', 'action:pos_order', 'action:pos_checkout'],
      title: 'Xác thực huỷ đơn hàng',
      subtitle: 'Huỷ toàn bộ đơn hàng yêu cầu quét thẻ QR nhân viên và ghi nhật ký.',
    });
    if (!staff) return;
    dom.cancelOrderReason.value = '';
    openDialog(dom.dlgCancelOrder);
  });
  document.getElementById('btn-open-checkout').addEventListener('click', openCheckoutModal);

  const fakeEv = { preventDefault() {} };
  document.getElementById('form-void').addEventListener('submit', submitVoidItem);
  document.getElementById('btn-confirm-void')?.addEventListener('click', () => submitVoidItem(fakeEv));
  document.getElementById('form-move').addEventListener('submit', submitMoveTable);
  document.getElementById('btn-confirm-move')?.addEventListener('click', () => submitMoveTable(fakeEv));
  document.getElementById('form-merge').addEventListener('submit', submitMergeTable);
  document.getElementById('btn-confirm-merge')?.addEventListener('click', () => submitMergeTable(fakeEv));
  document.getElementById('form-cancel-order').addEventListener('submit', submitCancelOrder);
  document.getElementById('btn-confirm-cancel-order')?.addEventListener('click', () => submitCancelOrder(fakeEv));
  document.getElementById('form-split').addEventListener('submit', submitSplitBill);
  document.getElementById('btn-confirm-split')?.addEventListener('click', () => submitSplitBill(fakeEv));

  dom.splitTbody.addEventListener('input', updateSplitPreview);
  dom.splitTbody.addEventListener('change', updateSplitPreview);
  dom.splitMethodChips.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-split-method]');
    if (!btn) return;
    state.splitMethod = btn.getAttribute('data-split-method') || 'cash';
    syncSplitMethodChips();
  });

  dom.checkoutMethodChips.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pay-method]');
    if (!btn) return;
    state.payMethod = btn.getAttribute('data-pay-method') || 'cash';
    syncCheckoutMethodUi();
  });

  dom.cashTendered.addEventListener('input', updateCashChangePreview);
  document.getElementById('cash-denom-chips').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-denom]');
    if (!btn || !state.activeOrder) return;
    const d = btn.getAttribute('data-denom');
    const tot = getTotals(state.activeOrder);
    dom.cashTendered.value = d === 'exact' ? String(tot.grand_total) : String(Number(d) || tot.grand_total);
    updateCashChangePreview();
  });

  document.getElementById('form-checkout').addEventListener('submit', (e) => {
    e.preventDefault();
    executeCheckout(null);
  });
  document.getElementById('btn-confirm-checkout')?.addEventListener('click', () => {
    executeCheckout(null);
  });
  document.getElementById('btn-unserved-serve-all').addEventListener('click', () => {
    executeCheckout('serve_all');
  });
  document.getElementById('btn-unserved-cancel').addEventListener('click', () => {
    executeCheckout('cancel_unserved');
  });

  document.getElementById('btn-print-receipt').addEventListener('click', triggerPrint);
  document.getElementById('btn-download-receipt').addEventListener('click', downloadCurrentReceipt);
  const closeReceipt = () => closeDialog(dom.dlgReceipt);
  document.getElementById('btn-close-receipt').addEventListener('click', closeReceipt);
  document.getElementById('btn-close-receipt-x').addEventListener('click', closeReceipt);

  const posMobileTabs = document.getElementById('pos-mobile-tabs');
  if (posMobileTabs) {
    posMobileTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pos-tab]');
      if (!btn) return;
      setPosMobilePane(btn.getAttribute('data-pos-tab'));
    });
  }

  const posQuickDiscounts = document.getElementById('pos-quick-discounts');
  if (posQuickDiscounts) {
    posQuickDiscounts.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-qd-val]');
      if (!chip || !state.activeOrder) return;
      dom.discountType.value = chip.getAttribute('data-qd-type') || 'percent';
      dom.discountValue.value = chip.getAttribute('data-qd-val') || '0';
      updatePricing();
    });
  }

  dom.soundBtn.addEventListener('click', () => {
    const next = !HV.isSoundEnabled();
    HV.setSoundEnabled(next);
    dom.soundBtn.setAttribute('aria-pressed', String(next));
    const icon = HV.morphIcon ? HV.morphIcon(next ? 'bell' : 'bell-off', { size: 14 }) : '';
    dom.soundBtn.innerHTML = `${icon}<span>${next ? 'Âm báo' : 'Tắt âm'}</span>`;
    if (next) HV.playChime('ready');
  });

  document.getElementById('btn-open-add-item')?.addEventListener('click', openAddItemModal);
  document.getElementById('btn-open-shift')?.addEventListener('click', openShiftModal);

  const togglePosShortcuts = (forceOpen) => {
    const dlg = document.getElementById('dlg-pos-shortcuts');
    if (!dlg) return;
    const shouldOpen = forceOpen !== undefined ? forceOpen : !dlg.open;
    if (shouldOpen) openDialog(dlg);
    else closeDialog(dlg);
  };
  document.getElementById('btn-pos-shortcuts')?.addEventListener('click', () => togglePosShortcuts(true));

  const onPosKeydown = (e) => {
    if (HV.auth && HV.auth.isAuthModalOpen()) return;
    const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
    const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable);
    if (e.key === 'F2') {
      e.preventDefault();
      openAddItemModal();
      return;
    }
    if (e.key === 'F4') {
      e.preventDefault();
      openShiftModal();
      return;
    }
    if (e.key === 'F8') {
      e.preventDefault();
      if (state.activeOrder) openCheckoutModal();
      else HV.toast('Vui lòng chọn bàn có đơn mở để thanh toán', 'warn');
      return;
    }
    if (e.key === 'F9') {
      e.preventDefault();
      openNoSaleDrawerModal();
      return;
    }
    if (!isTyping && !e.metaKey && !e.ctrlKey && !e.altKey && e.key === '?') {
      e.preventDefault();
      togglePosShortcuts();
    }
  };
  window.addEventListener('keydown', onPosKeydown);
  if (typeof window.__HV_REGISTER_DISPOSE__ === 'function') {
    window.__HV_REGISTER_DISPOSE__(() => window.removeEventListener('keydown', onPosKeydown));
  }
  dom.btnClearStaged?.addEventListener('click', () => {
    state.stagedItems = [];
    renderMenuCatalog();
    renderStagedCart();
  });
  dom.btnConfirmStaged?.addEventListener('click', commitStagedItems);

  dom.stagedList?.addEventListener('click', (e) => {
    const rem = e.target.closest('[data-staged-remove]');
    if (rem) {
      const idx = Number(rem.getAttribute('data-staged-remove'));
      state.stagedItems.splice(idx, 1);
      renderMenuCatalog();
      renderStagedCart();
      return;
    }
    const delta = e.target.closest('[data-staged-delta]');
    if (delta) {
      const idx = Number(delta.getAttribute('data-staged-idx'));
      const d = Number(delta.getAttribute('data-staged-delta'));
      const item = state.stagedItems[idx];
      if (!item) return;
      item.qty += d;
      if (item.qty <= 0) state.stagedItems.splice(idx, 1);
      renderMenuCatalog();
      renderStagedCart();
    }
  });

  dom.stagedList?.addEventListener('input', (e) => {
    const inp = e.target.closest('[data-staged-note]');
    if (!inp) return;
    const idx = Number(inp.getAttribute('data-staged-note'));
    if (state.stagedItems[idx]) state.stagedItems[idx].note = inp.value;
  });

  document.getElementById('pos-voucher-chips')?.addEventListener('click', async (e) => {
    const chip = e.target.closest('[data-voucher-code]');
    if (!chip || !state.activeOrder) return;
    const code = chip.getAttribute('data-voucher-code');
    const promo = state.promotions.find((p) => p && p.code === code);
    if (!promo) return;
    const sub = getTotals(state.activeOrder).subtotal;
    if (promo.min_order && sub < Number(promo.min_order)) {
      HV.toast(`Voucher ${promo.code} áp dụng cho đơn từ ${HV.vnd(promo.min_order)}`, 'warn');
      return;
    }
    dom.discountType.value = promo.type === 'percent' ? 'percent' : 'amount';
    dom.discountValue.value = String(Number(promo.value) || 0);
    const ok = await updatePricing();
    if (ok) {
      HV.toast(`Đã áp dụng voucher ${promo.code}`, 'success');
    }
  });

  const posScopeRoot =
    (dom.floorGrid && (dom.floorGrid.closest('.hv-scr-pos') || dom.floorGrid.closest('.pos-page'))) ||
    document;

  posScopeRoot.addEventListener('click', async (e) => {
    const switchCashierBtn = e.target.closest('[data-switch-cashier]');
    if (switchCashierBtn) {
      handleSwitchCashier(switchCashierBtn.getAttribute('data-switch-cashier'));
      return;
    }

    const closeBtn = e.target.closest('[data-close-dlg]');
    if (closeBtn) {
      closeDialog(document.getElementById(closeBtn.getAttribute('data-close-dlg')));
      return;
    }

    const trigAdd = e.target.closest('[data-trigger-add-item]');
    if (trigAdd) {
      openAddItemModal();
      return;
    }

    const stageBtn = e.target.closest('[data-stage-dish]');
    if (stageBtn) {
      stageDish(stageBtn.getAttribute('data-stage-dish'));
      return;
    }

    const dishCard = e.target.closest('#pos-menu-grid .pos-dish-card[data-id]:not(.is-soldout)');
    if (dishCard) {
      stageDish(dishCard.getAttribute('data-id'));
      return;
    }

    const tblBtn = e.target.closest('[data-select-table]');
    if (tblBtn) {
      selectTable(tblBtn.getAttribute('data-select-table'));
      return;
    }

    const jumpBtn = e.target.closest('[data-jump-table]');
    if (jumpBtn) {
      selectTable(jumpBtn.getAttribute('data-jump-table'));
      return;
    }

    const tkBtn = e.target.closest('[data-select-takeaway]');
    if (tkBtn) {
      state.selection = { kind: 'takeaway', orderId: Number(tkBtn.getAttribute('data-select-takeaway')) };
      renderAll();
      return;
    }

    const addBtn = e.target.closest('[data-add-dish]');
    if (addBtn) {
      handleAddDish(addBtn.getAttribute('data-add-dish'));
      return;
    }

    const deltaBtn = e.target.closest('[data-line-delta]');
    if (deltaBtn) {
      handleLineDelta(
        deltaBtn.getAttribute('data-line-id'),
        Number(deltaBtn.getAttribute('data-line-delta'))
      );
      return;
    }

    const voidBtn = e.target.closest('[data-void-item]');
    if (voidBtn) {
      openVoidModal(voidBtn.getAttribute('data-void-item'));
      return;
    }

    const pickMove = e.target.closest('[data-pick-move]');
    if (pickMove) {
      dom.moveSelect.value = pickMove.getAttribute('data-pick-move');
      for (const c of dom.moveChips.querySelectorAll('[data-pick-move]')) {
        c.classList.toggle('is-active', c === pickMove);
      }
      return;
    }

    const pickMerge = e.target.closest('[data-pick-merge]');
    if (pickMerge) {
      dom.mergeSelect.value = pickMerge.getAttribute('data-pick-merge');
      for (const c of dom.mergeChips.querySelectorAll('[data-pick-merge]')) {
        c.classList.toggle('is-active', c === pickMerge);
      }
      return;
    }

    const resolveBtn = e.target.closest('[data-resolve-alert]');
    if (resolveBtn) {
      const id = resolveBtn.getAttribute('data-resolve-alert');
      try {
        await HV.patch(`/api/alerts/${encodeURIComponent(id)}/resolve`);
        state.alerts = state.alerts.filter((a) => Number(a.id) !== Number(id));
        renderAlertsStrip();
      } catch (err) {
        HV.toast(err.message || 'Không thể xoá thông báo', 'error');
      }
      return;
    }

    const bannerCheckin = e.target.closest('[data-checkin-rsv]');
    if (bannerCheckin) {
      checkInReservation(
        bannerCheckin.getAttribute('data-checkin-rsv'),
        bannerCheckin.getAttribute('data-checkin-table')
      );
      return;
    }

    const modalCheckin = e.target.closest('[data-modal-checkin]');
    if (modalCheckin) {
      const card = modalCheckin.closest('[data-rsv-id]');
      const sel = card && card.querySelector('.rsv-table-pick');
      checkInReservation(modalCheckin.getAttribute('data-modal-checkin'), sel ? sel.value : '');
      return;
    }

    const cancelRsv = e.target.closest('[data-modal-cancel-rsv]');
    if (cancelRsv) {
      const staff = await ensurePosStepUp({
        anyPermission: ['action:pos_order', 'action:hall_serve', 'view:pos'],
        title: 'Xác thực huỷ phiếu đặt bàn',
        subtitle: 'Huỷ đặt bàn yêu cầu quét thẻ QR nhân viên để lưu nhật ký.',
      });
      if (!staff) return;
      const id = cancelRsv.getAttribute('data-modal-cancel-rsv');
      try {
        await HV.patch(`/api/reservations/${encodeURIComponent(id)}`, { status: 'cancelled' });
        await loadPosBootstrap();
        openReservationsDialog();
      } catch (err) {
        HV.toast(err.message || 'Không thể huỷ đặt bàn', 'error');
      }
      return;
    }

    const reprintBtn = e.target.closest('[data-reprint-inv]');
    if (reprintBtn) {
      const staff = await ensurePosStepUp({
        anyPermission: ['action:pos_order', 'action:pos_checkout', 'action:pos_void_cancel'],
        title: 'Xác thực xem / in lại hoá đơn',
        subtitle: 'Quét thẻ QR nhân viên để xem và in lại hoá đơn.',
      });
      if (!staff) return;
      const id = reprintBtn.getAttribute('data-reprint-inv');
      try {
        const res = await HV.get(`/api/invoices/${encodeURIComponent(id)}`);
        if (res && res.invoice) {
          closeDialog(dom.dlgHistory);
          showReceiptModal(res.invoice);
        }
      } catch (err) {
        HV.toast(err.message || 'Không thể tải hoá đơn', 'error');
      }
      return;
    }

    const adjBtn = e.target.closest('[data-adjust-inv]');
    if (adjBtn) {
      openInvoiceAdjustModal(adjBtn.getAttribute('data-adjust-inv'));
      return;
    }

    const appQrBtn = e.target.closest('[data-approve-qr]');
    if (appQrBtn) {
      handlePosQrApproval(appQrBtn.getAttribute('data-approve-qr'), 'approve');
      return;
    }

    const rejQrBtn = e.target.closest('[data-reject-qr]');
    if (rejQrBtn) {
      handlePosQrApproval(rejQrBtn.getAttribute('data-reject-qr'), 'reject');
    }
  });

  /* ---------------- Wave-6 Cash Register & Invoice Adjust Listeners ---------------- */
  document.getElementById('shopen-label-chips')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-shopen-lbl]');
    if (b) document.getElementById('shopen-label').value = b.getAttribute('data-shopen-lbl') || '';
  });
  document.getElementById('shopen-denom-grid')?.addEventListener('input', () => {
    const { total } = readDenomCounts('shopen-denom-grid');
    document.getElementById('shopen-denom-total').textContent = HV.vnd(total);
    document.getElementById('shopen-cash').value = String(total);
  });
  document.getElementById('btn-confirm-shift-open')?.addEventListener('click', submitShiftOpen);

  document.getElementById('cmov-kind-seg')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cmov-kind]');
    if (!b) return;
    state.cmovKind = b.getAttribute('data-cmov-kind') || 'cash_in';
    document.querySelectorAll('#cmov-kind-seg [data-cmov-kind]').forEach((el) => {
      el.classList.toggle('is-active', el === b);
    });
  });
  document.getElementById('cmov-quick-chips')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cmov-amt]');
    if (b) document.getElementById('cmov-amount').value = b.getAttribute('data-cmov-amt') || '';
  });
  document.getElementById('btn-confirm-cmov')?.addEventListener('click', submitCashMovement);

  document.getElementById('drw-reason-chips')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-drw-lbl]');
    if (b) document.getElementById('drw-reason').value = b.getAttribute('data-drw-lbl') || '';
  });
  document.getElementById('btn-confirm-open-drawer')?.addEventListener('click', submitNoSaleDrawer);

  document.getElementById('shclose-denom-grid')?.addEventListener('input', () => {
    const { total } = readDenomCounts('shclose-denom-grid');
    document.getElementById('shclose-denom-total').textContent = HV.vnd(total);
    document.getElementById('shclose-cash').value = String(total);
    updateCloseVarianceUi();
  });
  document.getElementById('shclose-cash')?.addEventListener('input', updateCloseVarianceUi);
  document.getElementById('btn-confirm-shift-close')?.addEventListener('click', submitShiftClose);

  document.getElementById('invadj-mode-btns')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-adj-kind]');
    if (!b) return;
    state.adjMode = b.getAttribute('data-adj-kind') || 'discount_adjust';
    syncAdjModeUi();
  });
  document.getElementById('btn-invadj-full-refund')?.addEventListener('click', () => {
    if (!state.adjInvoice) return;
    const orig = Number(state.adjInvoice.grand_total || 0);
    const refunded = Number(state.adjInvoice.refunded_total || 0);
    document.getElementById('invadj-refund-amt').value = String(Math.max(0, orig - refunded));
  });
  document.getElementById('btn-confirm-invadj')?.addEventListener('click', submitInvoiceAdjust);

  function posNotify(kind, title, body) {
    if (HV.notifications && typeof HV.notifications.notify === 'function') {
      HV.notifications.notify({ kind, title, body, toast: false });
    } else {
      HV.playChime(kind);
    }
  }

  /* ---------------- Wave-7 QR Payments Verification & Party Size ---------------- */
  const QR_SPLIT_LABELS = Object.freeze({
    full: 'Toàn bộ',
    equal: 'Chia đều',
    by_item: 'Theo món',
  });

  const QR_PAY_STATUS_LABELS = Object.freeze({
    pending_verify: 'Chờ xác nhận',
    verified: 'Đã xác nhận',
    rejected: 'Đã từ chối',
  });

  function applyQrPaymentsPayload(res) {
    const list = Array.isArray(res?.items)
      ? res.items
      : Array.isArray(res?.payments)
      ? res.payments
      : [];
    state.qrPayments = list;
    const stats = res?.summary || res?.stats || {};
    const pendingCnt =
      stats.pending !== undefined
        ? Number(stats.pending)
        : list.filter((p) => p && p.status === 'pending_verify').length;
    const verifiedCnt =
      stats.verified !== undefined
        ? Number(stats.verified)
        : list.filter((p) => p && p.status === 'verified').length;
    const rejectedCnt =
      stats.rejected !== undefined
        ? Number(stats.rejected)
        : list.filter((p) => p && p.status === 'rejected').length;
    state.qrPayPendingCount = pendingCnt;

    const badge = document.getElementById('pos-qr-pay-badge');
    if (badge) {
      badge.textContent = String(pendingCnt);
      badge.hidden = pendingCnt <= 0;
    }
    const kP = document.getElementById('qrpay-kpi-pending');
    const kV = document.getElementById('qrpay-kpi-verified');
    const kR = document.getElementById('qrpay-kpi-rejected');
    if (kP) kP.textContent = String(pendingCnt);
    if (kV) kV.textContent = String(verifiedCnt);
    if (kR) kR.textContent = String(rejectedCnt);
  }

  function renderQrPaymentsTable() {
    const wrap = document.getElementById('qrpay-list-wrap');
    if (!wrap) return;
    if (!state.qrPayments || state.qrPayments.length === 0) {
      wrap.innerHTML = '<div class="hv-empty">Chưa có lệnh chuyển khoản VietQR tại bàn nào.</div>';
      return;
    }
    wrap.innerHTML = `
      <table class="hv-table">
        <thead>
          <tr>
            <th>Giờ</th>
            <th>Bàn</th>
            <th>Loại</th>
            <th class="is-right">Số tiền</th>
            <th>Mã CK</th>
            <th>Trạng thái</th>
            <th class="is-right">Còn thiếu</th>
            <th>Thao tác</th>
          </tr>
        </thead>
        <tbody>
          ${state.qrPayments
            .map((p) => {
              const st = String(p.status || 'pending_verify');
              const isPending = st === 'pending_verify';
              const splitLbl = QR_SPLIT_LABELS[p.split_mode] || p.split_mode || 'Toàn bộ';
              const rem = Number(p.remaining ?? p.order_remaining ?? 0);
              return `
                <tr>
                  <td class="hv-num">${esc(HV.formatTime(p.created_at))}</td>
                  <td><strong>Bàn ${esc(p.table_code || '—')}</strong></td>
                  <td>${esc(splitLbl)}${p.part_label ? `<div class="hv-muted" style="font-size:0.7rem;">${esc(p.part_label)}</div>` : ''}</td>
                  <td class="is-right"><strong>${HV.vnd(p.amount)}</strong></td>
                  <td><code style="font-family:var(--hv-mono);font-size:0.74rem;font-weight:700;">${esc(p.transfer_ref || '—')}</code></td>
                  <td><span class="pos-qrpay-status is-${esc(st)}">${esc(QR_PAY_STATUS_LABELS[st] || st)}</span></td>
                  <td class="is-right hv-num">${rem > 0 ? HV.vnd(rem) : '0đ'}</td>
                  <td>
                    ${
                      isPending
                        ? `<div class="pos-hist-actions">
                            <button type="button" class="hv-btn hv-btn-sm hv-btn-green" data-verify-qrpay="${p.id}">Xác nhận đã nhận</button>
                            <button type="button" class="hv-btn hv-btn-sm hv-btn-danger" data-reject-qrpay="${p.id}">Từ chối</button>
                          </div>`
                        : `<span class="hv-muted" style="font-size:0.72rem;">${esc(p.verified_by_name || '—')}</span>`
                    }
                  </td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    `;
  }

  async function loadQrPayments() {
    try {
      const res = await HV.get('/api/pos/qr-payments');
      applyQrPaymentsPayload(res);
      renderQrPaymentsTable();
    } catch (err) {
      const wrap = document.getElementById('qrpay-list-wrap');
      if (wrap) {
        wrap.innerHTML = `<div class="hv-empty">${esc((err && err.message) || 'Không thể tải danh sách thanh toán QR')}</div>`;
      }
    }
  }

  async function openQrPaymentsModal() {
    const dlg = document.getElementById('dlg-qr-payments');
    if (!dlg) return;
    renderTakeoverCashierBanners();
    openDialog(dlg);
    await loadQrPayments();
  }

  async function handleQrPaymentAction(id, action) {
    const staff = await ensurePosStepUp({
      permission: 'action:pos_qr_verify',
      isPaymentTakeover: true,
      title: 'Đăng nhập tiếp quản xác nhận VietQR',
      subtitle: 'Quét thẻ QR thu ngân để xác nhận hoặc từ chối giao dịch chuyển khoản tại bàn.',
    });
    if (!staff) return;
    renderTakeoverCashierBanners();
    const lockKey = `qrpay:${id}`;
    if (state.busyKeys.has(lockKey)) return;
    state.busyKeys.add(lockKey);
    try {
      if (action === 'verify') {
        const res = await HV.post(`/api/pos/qr-payments/${encodeURIComponent(id)}/verify`, {});
        HV.toast(
          res && res.speak_text ? res.speak_text : 'Đã xác nhận thanh toán chuyển khoản QR!',
          'success',
          4200
        );
      } else {
        await HV.post(`/api/pos/qr-payments/${encodeURIComponent(id)}/reject`, {
          reason: 'Thu ngân chưa nhận được chuyển khoản',
        });
        HV.toast('Đã từ chối xác nhận chuyển khoản QR.', 'info');
      }
      await Promise.all([loadQrPayments(), loadPosBootstrap()]);
    } catch (err) {
      HV.toast((err && err.message) || 'Không thể xử lý xác nhận QR', 'error');
    } finally {
      state.busyKeys.delete(lockKey);
    }
  }

  function openPartySizeModal() {
    if (!state.selection || state.selection.kind !== 'table') return;
    const code = state.selection.tableCode;
    const tbl = state.tables.find((t) => String(t.code) === String(code));
    const dlg = document.getElementById('dlg-party-size');
    if (!dlg) return;
    document.getElementById('party-size-desc').textContent = `Cập nhật số khách tối đa cho Bàn ${code} (nhóm quét QR chung).`;
    document.getElementById('party-size-input').value = String(Number(tbl?.party_size ?? state.activeOrder?.guest_count ?? tbl?.seats ?? 4) || 4);
    openDialog(dlg);
  }

  async function submitPartySize() {
    if (!state.selection || state.selection.kind !== 'table') return;
    const code = state.selection.tableCode;
    const raw = Math.floor(Number(document.getElementById('party-size-input')?.value) || 0);
    if (raw < 1 || raw > 30) {
      HV.toast('Số khách phải từ 1 đến 30 người.', 'warn');
      return;
    }
    const btn = document.getElementById('btn-confirm-party-size');
    if (btn) btn.disabled = true;
    try {
      await HV.patch(`/api/pos/tables/${encodeURIComponent(code)}/party-size`, { party_size: raw });
      closeDialog(document.getElementById('dlg-party-size'));
      HV.toast(`Đã cập nhật số khách Bàn ${code}: ${raw} người`, 'success');
      await loadPosBootstrap();
    } catch (err) {
      HV.toast((err && err.message) || 'Không thể cập nhật số khách', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  document.getElementById('btn-open-qr-payments')?.addEventListener('click', openQrPaymentsModal);
  document.getElementById('btn-refresh-qr-payments')?.addEventListener('click', loadQrPayments);
  document.getElementById('btn-edit-party-size')?.addEventListener('click', openPartySizeModal);
  document.getElementById('btn-confirm-party-size')?.addEventListener('click', submitPartySize);
  document.getElementById('qrpay-list-wrap')?.addEventListener('click', (e) => {
    const vBtn = e.target.closest('[data-verify-qrpay]');
    if (vBtn) {
      handleQrPaymentAction(vBtn.getAttribute('data-verify-qrpay'), 'verify');
      return;
    }
    const rBtn = e.target.closest('[data-reject-qrpay]');
    if (rBtn) {
      handleQrPaymentAction(rBtn.getAttribute('data-reject-qrpay'), 'reject');
    }
  });

  /* ---------------- WebSocket Sync (Deferred Auth) ---------------- */
  if (HV.notifications && typeof HV.notifications.mountAudioControls === 'function') {
    HV.notifications.mountAudioControls(dom.soundBtn, { sampleKind: 'payment' });
  }
  const onPosPermUpdated = () => {
    if (HV.auth && typeof HV.auth.applyNavVisibility === 'function') HV.auth.applyNavVisibility();
    const qrBtn = document.getElementById('btn-open-qr-payments');
    const st = getCurrentStaff();
    if (qrBtn && HV.auth && typeof HV.auth.can === 'function') {
      qrBtn.hidden = Boolean(st) && !HV.auth.can('action:pos_qr_verify') && !HV.auth.can('action:pos_checkout');
    }
    renderTakeoverCashierBanners();
    renderAll();
  };
  window.addEventListener('hv:permissions-updated', onPosPermUpdated);
  const unsubPosAuth = HV.auth && typeof HV.auth.onChange === 'function' ? HV.auth.onChange(onPosPermUpdated) : null;
  if (typeof window.__HV_REGISTER_DISPOSE__ === 'function') {
    window.__HV_REGISTER_DISPOSE__(() => {
      window.removeEventListener('hv:permissions-updated', onPosPermUpdated);
      if (typeof unsubPosAuth === 'function') unsubPosAuth();
    });
  }
  (async function bootPos() {
    if (window.HVI18n && typeof window.HVI18n.init === 'function') {
      await window.HVI18n.init({ screen: 'pos' }).catch(() => {});
    }
    if (HV.auth && typeof HV.auth.initDeferredOps === 'function') {
      await HV.auth.initDeferredOps({ screen: 'pos' }).catch(() => null);
    } else if (HV.auth && typeof HV.auth.me === 'function') {
      await HV.auth.me(true).catch(() => null);
      if (typeof HV.auth.applyNavVisibility === 'function') HV.auth.applyNavVisibility();
    }
    renderTakeoverCashierBanners();
    loadPosBootstrap();

    HV.connectWS({
      screen: 'pos',
      onReconnect() {
        loadPosBootstrap();
      },
      handlers: {
        'tables:updated'(payload) {
          if (payload && Array.isArray(payload.tables)) {
            state.tables = payload.tables;
            renderAll();
          } else {
            loadPosBootstrap();
          }
        },
        'menu:updated'(payload) {
          if (payload && Array.isArray(payload.items)) {
            state.menu = payload.items;
            renderMenuCatalog();
          } else {
            HV.get('/api/menu')
              .then((d) => {
                if (d && Array.isArray(d.items)) {
                  state.menu = d.items;
                  renderMenuCatalog();
                }
              })
              .catch(() => {});
          }
        },
        'qr:approval_needed'(payload) {
          const ord = (payload && payload.order) || payload;
          if (ord && ord.id) {
            upsertPendingApproval(ord);
            posNotify('approval', 'Cần duyệt đơn QR', `Bàn ${ord.table_code || '—'} đang chờ xác nhận`);
            renderAlertsStrip();
          } else {
            loadPosBootstrap();
          }
        },
        'payment:claimed'(payload) {
          const p = (payload && payload.payment) || payload || {};
          const msg = `Bàn ${p.table_code || '—'} báo đã chuyển khoản ${HV.vnd(p.amount || 0)}${p.transfer_ref ? ' (' + p.transfer_ref + ')' : ''}`;
          posNotify('payment', 'Khách báo chuyển khoản QR', msg);
          HV.toast(msg, 'warn', 5500);
          loadQrPayments();
        },
        'payment:verified'(payload) {
          const speakText = (payload && payload.speak_text) || `Bàn ${(payload && payload.table_code) || ''} đã xác nhận thanh toán QR`;
          const useTts = state.payAtTableTtsEnabled;
          if (HV.notifications && typeof HV.notifications.notify === 'function') {
            HV.notifications.notify({
              kind: 'payment',
              title: 'Đã xác nhận chuyển khoản QR',
              body: speakText,
              speak: useTts,
              speakText,
              toast: true,
            });
          } else {
            HV.playChime('payment');
            HV.toast(speakText, 'success', 4500);
          }
          loadQrPayments();
          loadPosBootstrap();
        },
        'group:updated'() {
          loadPosBootstrap();
        },
        'order:created'(payload) {
          if (payload && payload.order) {
            if (orderNeedsQrApproval(payload.order)) {
              upsertPendingApproval(payload.order);
              posNotify('approval', 'Cần duyệt đơn QR', `Bàn ${payload.order.table_code || '—'} đang chờ xác nhận`);
            } else {
              upsertOpenOrder(payload.order);
            }
            renderAll();
          } else {
            loadPosBootstrap();
          }
        },
        'order:updated'(payload) {
          if (payload && payload.order) {
            upsertPendingApproval(payload.order);
            upsertOpenOrder(payload.order);
            renderAll();
          } else {
            loadPosBootstrap();
          }
        },
        'order:item_status'(payload) {
          if (payload && payload.order) {
            upsertOpenOrder(payload.order);
            renderAll();
          } else {
            loadPosBootstrap();
          }
        },
        'alert:created'(payload) {
          const al = (payload && payload.alert) || payload;
          if (al && al.id) {
            const idx = state.alerts.findIndex((x) => Number(x.id) === Number(al.id));
            if (idx >= 0) state.alerts[idx] = al;
            else state.alerts.push(al);
            const isBill = al.type === 'request_bill';
            posNotify(
              isBill ? 'payment' : 'alert',
              isBill ? 'Khách gọi thanh toán' : 'Khách gọi nhân viên',
              `Bàn ${al.table_code || '—'}${al.message ? ' · ' + al.message : ''}`
            );
            renderAlertsStrip();
          }
        },
        'alert:resolved'(payload) {
          const al = (payload && payload.alert) || payload;
          if (al && al.id) {
            state.alerts = state.alerts.filter((x) => Number(x.id) !== Number(al.id));
            renderAlertsStrip();
          } else if (payload && Array.isArray(payload.resolvedAlertIds)) {
            const set = new Set(payload.resolvedAlertIds.map(Number));
            state.alerts = state.alerts.filter((x) => !set.has(Number(x.id)));
            renderAlertsStrip();
          }
        },
        'reservation:created'(payload) {
          const r = (payload && payload.reservation) || payload;
          if (r && r.id) {
            const idx = state.reservations.findIndex((x) => Number(x.id) === Number(r.id));
            if (idx >= 0) state.reservations[idx] = r;
            else state.reservations.push(r);
            renderAll();
          }
        },
        'reservation:updated'(payload) {
          const r = (payload && payload.reservation) || payload;
          if (r && r.id) {
            const idx = state.reservations.findIndex((x) => Number(x.id) === Number(r.id));
            if (idx >= 0) state.reservations[idx] = r;
            else state.reservations.push(r);
            renderAll();
          }
        },
        'invoice:paid'(payload) {
          if (payload && payload.orderId) {
            state.pendingApprovals = state.pendingApprovals.filter(
              (o) => Number(o.id) !== Number(payload.orderId)
            );
            if (payload.remainingOrder && payload.remainingOrder.status === 'open') {
              upsertOpenOrder(payload.remainingOrder);
            } else {
              state.openOrders = state.openOrders.filter(
                (o) => Number(o.id) !== Number(payload.orderId)
              );
            }
            renderAll();
          } else {
            loadPosBootstrap();
          }
        },
        'shifts:updated'() {
          if (dom.dlgShift && dom.dlgShift.open && getCurrentStaff()) {
            openShiftModal();
          }
        },
        'invoices:updated'() {
          if (dom.dlgHistory && dom.dlgHistory.open && getCurrentStaff()) {
            openHistoryDialog();
          }
        },
        'settings:language_updated'(payload) {
          if (window.HVI18n && typeof window.HVI18n.applyRemoteConfig === 'function') {
            window.HVI18n.applyRemoteConfig((payload && payload.config) || payload || {})
              .then(() => {
                window.HVI18n.applyDom();
                renderTakeoverCashierBanners();
                renderAll();
              })
              .catch(() => {});
          }
        },
        'i18n:updated'() {
          if (window.HVI18n && typeof window.HVI18n.loadBundle === 'function') {
            window.HVI18n.loadBundle(window.HVI18n.getLang(), { fetchRemote: true, force: true })
              .then(() => {
                window.HVI18n.applyDom();
                renderTakeoverCashierBanners();
                renderAll();
              })
              .catch(() => {});
          }
        },
        'settings:updated'(payload) {
          if (payload && payload.settings) {
            Object.assign(state.settings, payload.settings);
            if (payload.settings.pay_at_table_tts_enabled !== undefined) {
              state.payAtTableTtsEnabled = Number(payload.settings.pay_at_table_tts_enabled) !== 0;
            }
          }
        },
      },
    });
  })();
})();
