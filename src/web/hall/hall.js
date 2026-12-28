/* ==========================================================================
   Hương Việt — Hall / Runner Delivery & Alert Screen Logic (hall.js)
   ========================================================================== */
(function () {
  'use strict';

  const HV = window.HVClient;
  const esc = HV.escapeHtml;
  const fold = HV.fold;

  const state = {
    ordersById: new Map(),
    approvalsById: new Map(),
    tablesByCode: new Map(),
    alertsById: new Map(),
    zoneFilter: 'Tất cả',
    searchQuery: '',
    page: 0,
    pageSize: 3,
    busyKeys: new Set(),
  };

  const dom = {
    alertsWrap: document.getElementById('hall-alerts-wrap'),
    alertCount: document.getElementById('alert-count'),
    alertsList: document.getElementById('hall-alerts'),
    statReady: document.getElementById('hall-stat-ready'),
    statAlerts: document.getElementById('hall-stat-alerts'),
    statServed: document.getElementById('hall-stat-served'),
    zones: document.getElementById('hall-zones'),
    search: document.getElementById('hall-search'),
    queue: document.getElementById('hall-queue'),
    empty: document.getElementById('hall-empty'),
    recentWrap: document.getElementById('hall-recent-wrap'),
    recentCount: document.getElementById('recent-served-count'),
    recentList: document.getElementById('hall-recent-list'),
    soundBtn: document.getElementById('hall-sound-btn'),
    refreshBtn: document.getElementById('hall-refresh-btn'),
    pager: document.getElementById('hall-pager'),
    prevPage: document.getElementById('hall-prev-page'),
    nextPage: document.getElementById('hall-next-page'),
    pageLabel: document.getElementById('hall-page-label'),
  };

  function syncSoundButton() {
    const on = HV.isSoundEnabled();
    dom.soundBtn.setAttribute('aria-pressed', String(on));
    const icon = HV.morphIcon ? HV.morphIcon(on ? 'bell' : 'bell-off', { size: 14 }) : '';
    dom.soundBtn.innerHTML = `${icon}<span>${on ? 'Âm báo: Bật' : 'Âm báo: Tắt'}</span>`;
  }

  function applyTables(tables) {
    if (!Array.isArray(tables)) return;
    state.tablesByCode.clear();
    for (const t of tables) {
      if (t && t.code !== undefined) {
        state.tablesByCode.set(String(t.code), t);
      }
    }
  }

  function hasPendingApproval(order) {
    if (!order) return false;
    if (order.status === 'pending_approval') return true;
    return Array.isArray(order.items) && order.items.some((i) => i && i.status === 'pending_approval');
  }

  function upsertOrder(order) {
    if (!order || !order.id) return;
    const id = Number(order.id);
    if (hasPendingApproval(order)) {
      state.approvalsById.set(id, order);
    } else {
      state.approvalsById.delete(id);
    }
    if (order.status !== 'open') {
      state.ordersById.delete(id);
      return;
    }
    state.ordersById.set(id, order);
  }

  function upsertAlert(alert) {
    if (!alert || !alert.id) return;
    if (alert.status !== 'pending') {
      state.alertsById.delete(Number(alert.id));
      return;
    }
    state.alertsById.set(Number(alert.id), alert);
  }

  function formatTableHeading(order) {
    if (!order) return 'Bàn —';
    if (order.order_type === 'takeaway' || String(order.table_code || '').toUpperCase() === 'MV') {
      return `Mang về · ${order.order_code || 'MV'}`;
    }
    return `Bàn ${order.table_code}`;
  }

  function getOrderZone(order) {
    if (!order) return 'Sân vườn';
    if (order.order_type === 'takeaway' || String(order.table_code || '').toUpperCase() === 'MV') {
      return 'Mang về';
    }
    const t = state.tablesByCode.get(String(order.table_code || ''));
    return order.zone || (t && t.zone) || 'Sân vườn';
  }

  function getItemNote(item, order) {
    const n1 = String(item.note || '').trim();
    const n2 = String(item.round_note || order.note || '').trim();
    if (n1 && n2 && n1 !== n2) return `${n1} (${n2})`;
    return n1 || n2 || '';
  }

  function matchesFilters(item, order, zone) {
    if (state.zoneFilter !== 'Tất cả' && zone !== state.zoneFilter) {
      return false;
    }
    const q = fold(state.searchQuery);
    if (!q) return true;
    const hay = fold(
      [
        order.table_code,
        order.table_name,
        order.order_code,
        zone,
        item.dish_name,
        item.note,
        item.round_note,
        order.note,
      ]
        .filter(Boolean)
        .join(' ')
    );
    return hay.includes(q);
  }

  function renderAlerts() {
    const pendingAlerts = Array.from(state.alertsById.values()).sort(
      (a, b) => Date.parse(a.created_at || 0) - Date.parse(b.created_at || 0)
    );
    const pendingApprovals = Array.from(state.approvalsById.values()).sort(
      (a, b) => Date.parse(a.opened_at || a.created_at || 0) - Date.parse(b.opened_at || b.created_at || 0)
    );
    const totalCount = pendingAlerts.length + pendingApprovals.length;
    dom.statAlerts.textContent = String(totalCount);
    dom.alertCount.textContent = String(totalCount);

    if (totalCount === 0) {
      dom.alertsWrap.hidden = true;
      dom.alertsList.innerHTML = '';
      return;
    }

    const checkSvg = HV.morphIcon ? HV.morphIcon('check', { size: 13 }) : '';
    const approvalsHtml = pendingApprovals
      .map((ord) => {
        const items = (ord.items || []).filter((i) => i && i.status !== 'cancelled');
        const qtySum = items.reduce((s, i) => s + (Number(i.qty) || 1), 0);
        const estTotal = Number(ord.totals?.grand_total ?? ord.totals?.subtotal ?? ord.subtotal ?? 0);
        return `
          <article class="hall-alert hv-approval-banner" data-code="${esc(ord.table_code)}" data-approval-order-id="${ord.id}">
            <span class="hall-alert-table">Bàn ${esc(ord.table_code)}</span>
            <span class="hv-approval-badge">Duyệt đơn QR</span>
            <span class="hall-alert-msg">${qtySum} phần${estTotal > 0 ? ` · ${HV.vnd(estTotal)}` : ''}</span>
            <button type="button" class="hv-btn hv-btn-sm hv-btn-green" data-approve-qr="${ord.id}">${checkSvg}Duyệt vào bếp</button>
            <button type="button" class="hv-btn hv-btn-sm hv-btn-danger" data-reject-qr="${ord.id}">Từ chối spam</button>
          </article>
        `;
      })
      .join('');

    dom.alertsWrap.hidden = false;
    dom.alertsList.innerHTML = approvalsHtml + pendingAlerts
      .map((alert) => {
        const isBill = alert.type === 'request_bill';
        const typeLabel = isBill ? 'Thanh toán' : 'Hỗ trợ';
        const rawMsg = String(alert.message || '').trim();
        const isDup =
          !rawMsg ||
          fold(rawMsg) === fold(typeLabel) ||
          fold(rawMsg) === fold(isBill ? 'Yêu cầu thanh toán' : 'Gọi nhân viên');
        const waitSecs = HV.elapsedSeconds(alert.created_at);
        const slaLvl = HV.slaLevel(waitSecs, 120, 300);

        return `
          <article class="hall-alert is-${esc(alert.type)}" data-code="${esc(alert.table_code)}" data-alert-id="${alert.id}">
            <span class="hall-alert-table">Bàn ${esc(alert.table_code)}</span>
            <span class="hv-badge ${isBill ? 'hv-badge-payment' : 'hv-badge-pending'}">${typeLabel}</span>
            ${isDup ? '' : `<span class="hall-alert-msg" title="${esc(rawMsg)}">${esc(rawMsg)}</span>`}
            <span class="hv-sla hv-sla-${slaLvl}" data-wait-since="${esc(alert.created_at || '')}">${HV.formatDuration(waitSecs)}</span>
            <button type="button" class="hv-btn hv-btn-gold" data-resolve-alert="${alert.id}">${checkSvg}Đã hỗ trợ</button>
          </article>
        `;
      })
      .join('');
  }

  function renderQueue() {
    let totalReadyQty = 0;
    let totalServedQty = 0;
    const trays = [];
    const recentServed = [];

    for (const order of state.ordersById.values()) {
      if (!order || order.status !== 'open') continue;
      const zone = getOrderZone(order);
      const tInfo = state.tablesByCode.get(String(order.table_code || ''));
      const seats = tInfo && tInfo.seats ? Number(tInfo.seats) : null;
      const items = Array.isArray(order.items) ? order.items : [];

      const readyForTray = [];
      let earliestReady = null;

      for (const item of items) {
        if (!item || item.status === 'cancelled') continue;
        const qty = Math.max(1, Number(item.qty) || 1);

        if (item.status === 'served') {
          totalServedQty += qty;
          recentServed.push({ item, order, zone });
        } else if (item.status === 'ready_for_hall') {
          totalReadyQty += qty;
          if (!matchesFilters(item, order, zone)) continue;
          const refIso = item.ready_at || item.ordered_at || order.opened_at;
          if (!earliestReady || (refIso && Date.parse(refIso) < Date.parse(earliestReady))) {
            earliestReady = refIso;
          }
          readyForTray.push(item);
        }
      }

      if (readyForTray.length > 0) {
        trays.push({
          order,
          zone,
          seats,
          earliestReady,
          items: readyForTray,
        });
      }
    }

    dom.statReady.textContent = String(totalReadyQty);
    dom.statServed.textContent = String(totalServedQty);

    trays.sort(
      (a, b) => Date.parse(a.earliestReady || 0) - Date.parse(b.earliestReady || 0)
    );

    const isDesktop = window.innerWidth >= 900;
    let cols = 1;
    let pageSize = 20;
    if (isDesktop) {
      const w = (dom.queue && dom.queue.clientWidth) || window.innerWidth - 28;
      const h = (dom.queue && dom.queue.clientHeight) || window.innerHeight - 220;
      cols = Math.max(2, Math.min(4, Math.floor((w + 10) / 315)));
      const rows = h >= 680 ? 2 : 1;
      pageSize = cols * rows;
      if (dom.queue) dom.queue.style.setProperty('--hall-cols', String(cols));
    } else if (dom.queue) {
      dom.queue.style.removeProperty('--hall-cols');
    }
    state.pageSize = pageSize;
    const totalPages = Math.max(1, Math.ceil(trays.length / pageSize));
    if (state.page >= totalPages) state.page = totalPages - 1;
    if (state.page < 0) state.page = 0;
    if (dom.pageLabel) dom.pageLabel.textContent = `Trang ${state.page + 1} / ${totalPages}`;
    if (dom.prevPage) dom.prevPage.disabled = state.page <= 0;
    if (dom.nextPage) dom.nextPage.disabled = state.page >= totalPages - 1;

    if (trays.length === 0) {
      dom.queue.innerHTML = '';
      dom.empty.hidden = false;
    } else {
      dom.empty.hidden = true;
      const visibleTrays = trays.slice(state.page * pageSize, state.page * pageSize + pageSize);
      dom.queue.innerHTML = visibleTrays
        .map(({ order, zone, seats, items }) => {
          const isTakeaway =
            order.order_type === 'takeaway' || String(order.table_code || '').toUpperCase() === 'MV';
          const tableAttr = isTakeaway ? 'MV' : String(order.table_code || '');
          const seatMeta = !isTakeaway && seats ? `${seats} ghế · ` : '';
          const guestMeta = `${Number(order.guest_count) || 1} khách`;

          const itemsHtml = items
            .map((item) => {
              const qty = Math.max(1, Number(item.qty) || 1);
              const isCut = Boolean(Number(item.is_cutout));
              const custHtml = HV.renderItemCustomizationHtml
                ? HV.renderItemCustomizationHtml(item, order, { excludeOrderNote: true })
                : '';
              const waitIso = item.ready_at || item.ordered_at;
              const waitSecs = HV.elapsedSeconds(waitIso);
              const slaLvl = HV.slaLevel(waitSecs, 180, 420);

              const stationLabel =
                item.station_short_name ||
                item.station_name ||
                ({ hot: 'Bếp nóng', drink: 'Khu nước', cold: 'Khai vị', dessert: 'Tráng miệng' }[item.station_id] || '');
              const stationBadge = stationLabel
                ? `<span class="hv-badge" style="background:#f1f5f9;border:1px solid #cbd5e1;color:#334155;padding:1px 6px;font-size:0.64rem;">${esc(stationLabel)}</span>`
                : '';

              return `
                <article class="hall-item" data-item-id="${item.id}">
                  <div class="hall-item-top">
                    <div class="hv-thumb hall-thumb${isCut ? ' is-cutout' : ''}">
                      <img src="${esc(HV.dishImageSrc ? HV.dishImageSrc(item) : HV.imgSrc(item.image_key))}" alt="${esc(item.dish_name)}">
                    </div>
                    <div class="hall-item-body">
                      <div class="hall-item-title">
                        <strong class="hall-qty">×${qty}</strong>
                        <span class="hall-dish-name">${esc(item.dish_name)}</span>
                      </div>
                      <div class="hall-item-meta">
                        <span>${esc(item.portion || '1 phần')}</span>
                        <span>·</span>
                        <span>Lượt ${Number(item.round_no) || 1}</span>
                        ${stationBadge}
                      </div>
                      <div class="hall-item-times">
                        <span>Bếp ra ${esc(HV.formatTime(item.ready_at))}</span>
                        <span class="hv-sla hv-sla-${slaLvl}" data-wait-since="${esc(waitIso || '')}">
                          ${HV.formatDuration(waitSecs)}
                        </span>
                      </div>
                    </div>
                  </div>
                  ${custHtml}
                  <button type="button" class="hv-btn hv-btn-green hall-serve-btn" data-serve-item="${item.id}">
                    ${HV.morphIcon ? HV.morphIcon('check', { size: 14 }) : ''}Xác nhận đã đáp món cho khách
                  </button>
                </article>
              `;
            })
            .join('');

          return `
            <section class="hall-tray hv-card" data-code="${esc(tableAttr)}" data-order-id="${order.id}">
              <header class="hall-tray-head">
                <div class="hall-tray-info">
                  <div class="hall-tray-title">
                    <span class="hall-table-badge">${esc(formatTableHeading(order))}</span>
                    <span class="hall-zone-badge">${esc(zone)}</span>
                  </div>
                  <div class="hall-tray-sub">
                    <span>${esc(seatMeta + guestMeta)}</span>
                    <span>·</span>
                    <span>${items.length} món chờ</span>
                  </div>
                </div>
                <button type="button" class="hv-btn hv-btn-gold" data-serve-tray="${order.id}" data-tray-table="${esc(isTakeaway ? '' : order.table_code)}">
                  ${HV.morphIcon ? HV.morphIcon('check', { size: 14 }) : ''}Đáp tất cả
                </button>
              </header>
              <div class="hall-items">${itemsHtml}</div>
            </section>
          `;
        })
        .join('');
      if (!hasAnimatedHall && HV.animateEnter) {
        hasAnimatedHall = true;
        HV.animateEnter('.hall-tray', { root: dom.queue, stagger: 36, duration: 280 });
      }
    }

    recentServed.sort(
      (a, b) =>
        Date.parse(b.item.served_at || b.item.ready_at || 0) -
        Date.parse(a.item.served_at || a.item.ready_at || 0)
    );
    dom.recentCount.textContent = String(recentServed.length);
    if (recentServed.length === 0) {
      dom.recentWrap.hidden = true;
      dom.recentList.innerHTML = '';
    } else {
      dom.recentWrap.hidden = false;
      dom.recentList.innerHTML = recentServed
        .slice(0, 12)
        .map(({ item, order, zone }) => {
          const isCut = Boolean(Number(item.is_cutout));
          return `
            <div class="hall-recent-card">
              <div class="hv-thumb${isCut ? ' is-cutout' : ''}">
                <img src="${esc(HV.dishImageSrc ? HV.dishImageSrc(item) : HV.imgSrc(item.image_key))}" alt="${esc(item.dish_name)}" loading="lazy">
              </div>
              <div class="hall-recent-info">
                <strong>${esc(item.dish_name)} ×${Number(item.qty) || 1}</strong>
                <span>${esc(formatTableHeading(order))} · ${esc(zone)} · ${esc(HV.formatTime(item.served_at))}</span>
              </div>
            </div>
          `;
        })
        .join('');
    }
  }

  let hasAnimatedHall = false;

  function render() {
    renderAlerts();
    renderQueue();
  }

  function updateLiveWaitTimers() {
    const root =
      (dom.queue && (dom.queue.closest('.hv-scr-hall') || dom.queue.closest('.hall-main'))) ||
      document;
    const nodes = root.querySelectorAll('[data-wait-since]');
    for (const el of nodes) {
      const iso = el.getAttribute('data-wait-since');
      if (!iso) continue;
      const secs = HV.elapsedSeconds(iso);
      const isAlert = Boolean(el.closest('.hall-alert'));
      const lvl = isAlert ? HV.slaLevel(secs, 120, 300) : HV.slaLevel(secs, 180, 420);
      el.classList.remove('hv-sla-ok', 'hv-sla-warn', 'hv-sla-late');
      el.classList.add(`hv-sla-${lvl}`);
      el.textContent = HV.formatDuration(secs);
    }
  }

  async function loadHallState() {
    try {
      const [boot, ordData, pendingAppData, alertData] = await Promise.all([
        HV.get('/api/bootstrap').catch(() => null),
        HV.get('/api/orders', { status: 'open' }),
        HV.get('/api/orders', { status: 'pending_approval' }).catch(() => null),
        HV.get('/api/alerts', { status: 'pending' }),
      ]);
      if (boot) {
        if (boot.serverTime) HV.syncServerTime(boot.serverTime);
        if (Array.isArray(boot.tables)) applyTables(boot.tables);
      }
      state.ordersById.clear();
      state.approvalsById.clear();
      for (const ord of (ordData && ordData.orders) || []) upsertOrder(ord);
      for (const ord of (pendingAppData && pendingAppData.orders) || []) upsertOrder(ord);

      state.alertsById.clear();
      for (const al of (alertData && alertData.alerts) || []) upsertAlert(al);

      render();
    } catch (err) {
      HV.toast(err.message || 'Không thể tải dữ liệu màn hình Hall', 'error');
    }
  }

  async function handleServeItem(itemId) {
    const curStaff = HV.auth && typeof HV.auth.getStaff === 'function' ? HV.auth.getStaff() : null;
    if (curStaff && typeof HV.auth.can === 'function' && !HV.auth.can('action:hall_serve')) {
      HV.toast('Tài khoản của bạn chưa được cấp quyền xác nhận đáp món Hall.', 'warn');
      return;
    }
    const key = `serve:${itemId}`;
    if (state.busyKeys.has(key)) return;
    state.busyKeys.add(key);
    const cardEl = scopeRoot.querySelector(`.hall-item [data-serve-item="${String(itemId).replace(/"/g, '')}"]`)?.closest('.hall-item');
    if (cardEl) cardEl.classList.add('is-completing');
    try {
      const res = await HV.patch(`/api/order-items/${encodeURIComponent(itemId)}`, {
        status: 'served',
      });
      if (res && res.order) {
        upsertOrder(res.order);
      } else {
        await loadHallState();
      }
      render();
      HV.toast('Đã xác nhận đáp món cho khách', 'success');
    } catch (err) {
      if (cardEl) cardEl.classList.remove('is-completing');
      HV.toast(err.message || 'Không thể xác nhận đáp món', 'error');
      await loadHallState();
    } finally {
      state.busyKeys.delete(key);
    }
  }

  async function handleServeTray(orderId, tableCode) {
    const curStaff = HV.auth && typeof HV.auth.getStaff === 'function' ? HV.auth.getStaff() : null;
    if (curStaff && typeof HV.auth.can === 'function' && !HV.auth.can('action:hall_serve')) {
      HV.toast('Tài khoản của bạn chưa được cấp quyền xác nhận đáp món Hall.', 'warn');
      return;
    }
    const key = `tray:${orderId}`;
    if (state.busyKeys.has(key)) return;
    state.busyKeys.add(key);
    try {
      const body = tableCode ? { table_code: tableCode } : { order_id: Number(orderId) };
      const res = await HV.post('/api/hall/serve-batch', body);
      if (res && Array.isArray(res.orders)) {
        for (const o of res.orders) upsertOrder(o);
      } else if (res && res.order) {
        upsertOrder(res.order);
      } else {
        await loadHallState();
      }
      render();
      HV.toast('Đã xác nhận đáp tất cả món cho bàn', 'success');
    } catch (err) {
      HV.toast(err.message || 'Không thể đáp loạt món', 'error');
      await loadHallState();
    } finally {
      state.busyKeys.delete(key);
    }
  }

  async function handleResolveAlert(alertId) {
    const key = `alert:${alertId}`;
    if (state.busyKeys.has(key)) return;
    state.busyKeys.add(key);
    try {
      await HV.patch(`/api/alerts/${encodeURIComponent(alertId)}/resolve`);
      state.alertsById.delete(Number(alertId));
      render();
      HV.toast('Đã xác nhận hỗ trợ khách', 'success');
    } catch (err) {
      HV.toast(err.message || 'Không thể cập nhật yêu cầu hỗ trợ', 'error');
      await loadHallState();
    } finally {
      state.busyKeys.delete(key);
    }
  }

  /* ---------------- Event Listeners ---------------- */
  const scopeRoot =
    (dom.queue && (dom.queue.closest('.hv-scr-hall') || dom.queue.closest('.hall-page') || dom.queue.closest('.hall-main'))) ||
    document;

  if (dom.prevPage) {
    dom.prevPage.addEventListener('click', () => {
      if (state.page > 0) {
        state.page--;
        hasAnimatedHall = false;
        renderQueue();
      }
    });
  }
  if (dom.nextPage) {
    dom.nextPage.addEventListener('click', () => {
      state.page++;
      hasAnimatedHall = false;
      renderQueue();
    });
  }

  let hallResizeTimer = null;
  const onHallResize = () => {
    clearTimeout(hallResizeTimer);
    hallResizeTimer = setTimeout(() => renderQueue(), 120);
  };
  window.addEventListener('resize', onHallResize);
  if (typeof window.__HV_REGISTER_DISPOSE__ === 'function') {
    window.__HV_REGISTER_DISPOSE__(() => {
      clearTimeout(hallResizeTimer);
      window.removeEventListener('resize', onHallResize);
    });
  }

  dom.zones.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-zone]');
    if (!btn) return;
    state.zoneFilter = btn.getAttribute('data-zone') || 'Tất cả';
    state.page = 0;
    for (const chip of dom.zones.querySelectorAll('[data-zone]')) {
      const active = chip === btn;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', String(active));
    }
    hasAnimatedHall = false;
    renderQueue();
  });

  dom.search.addEventListener('input', (e) => {
    state.searchQuery = e.target.value || '';
    state.page = 0;
    renderQueue();
  });

  dom.soundBtn.addEventListener('click', () => {
    const next = !HV.isSoundEnabled();
    HV.setSoundEnabled(next);
    syncSoundButton();
    if (next) HV.playChime('ready');
  });

  dom.refreshBtn.addEventListener('click', () => {
    loadHallState();
  });

  scopeRoot.addEventListener('click', (e) => {
    const serveBtn = e.target.closest('[data-serve-item]');
    if (serveBtn) {
      handleServeItem(serveBtn.getAttribute('data-serve-item'));
      return;
    }

    const trayBtn = e.target.closest('[data-serve-tray]');
    if (trayBtn) {
      handleServeTray(
        trayBtn.getAttribute('data-serve-tray'),
        trayBtn.getAttribute('data-tray-table')
      );
      return;
    }

    const alertBtn = e.target.closest('[data-resolve-alert]');
    if (alertBtn) {
      handleResolveAlert(alertBtn.getAttribute('data-resolve-alert'));
      return;
    }

    const approveBtn = e.target.closest('[data-approve-qr]');
    if (approveBtn) {
      handleQrApproval(approveBtn.getAttribute('data-approve-qr'), 'approve');
      return;
    }

    const rejectBtn = e.target.closest('[data-reject-qr]');
    if (rejectBtn) {
      handleQrApproval(rejectBtn.getAttribute('data-reject-qr'), 'reject');
    }
  });

  async function handleQrApproval(orderId, action, _retried = false) {
    if (HV.auth && typeof HV.auth.requireStepUp === 'function') {
      const staff = await HV.auth.requireStepUp({
        title: action === 'approve' ? 'Xác thực duyệt đơn QR' : 'Xác thực từ chối đơn QR',
        reason:
          action === 'approve'
            ? 'Duyệt đơn QR từ bàn chuyển vào Bếp yêu cầu quét thẻ QR nhân viên có quyền duyệt (action:qr_approve).'
            : 'Từ chối/huỷ đơn QR yêu cầu quét thẻ QR nhân viên có quyền duyệt (action:qr_approve).',
        permission: 'action:qr_approve',
      });
      if (!staff) return;
    }
    const key = `qr-${action}:${orderId}`;
    if (state.busyKeys.has(key)) return;
    state.busyKeys.add(key);
    let retryAfterStepUp = false;
    try {
      const endpoint = action === 'approve'
        ? `/api/orders/${encodeURIComponent(orderId)}/approve-qr`
        : `/api/orders/${encodeURIComponent(orderId)}/reject-qr`;
      const res = await HV.post(endpoint, {});
      state.approvalsById.delete(Number(orderId));
      if (res && res.order) upsertOrder(res.order);
      else await loadHallState();
      render();
      HV.toast(
        action === 'approve' ? 'Đã duyệt đơn QR chuyển vào Bếp!' : 'Đã từ chối đơn QR nghi spam.',
        action === 'approve' ? 'success' : 'info'
      );
    } catch (err) {
      if (!_retried && err && err.status === 401 && err.code === 'AUTH_REQUIRED' && HV.auth && typeof HV.auth.requireStepUp === 'function') {
        const staff = await HV.auth.requireStepUp({
          permission: 'action:qr_approve',
          reason: err.message || 'Cần quét thẻ QR nhân viên có quyền duyệt đơn QR.',
        });
        if (staff) retryAfterStepUp = true;
      } else {
        HV.toast(err.message || 'Không thể xử lý duyệt đơn QR', 'error');
        await loadHallState();
      }
    } finally {
      state.busyKeys.delete(key);
    }
    if (retryAfterStepUp) {
      return handleQrApproval(orderId, action, true);
    }
  }

  function hallNotify(kind, title, body) {
    if (HV.notifications && typeof HV.notifications.notify === 'function') {
      HV.notifications.notify({ kind, title, body, toast: false });
    } else {
      HV.playChime(kind);
    }
  }

  /* ---------------- Real-Time WebSocket Sync (Deferred Auth) ---------------- */
  syncSoundButton();
  if (HV.notifications && typeof HV.notifications.mountAudioControls === 'function') {
    HV.notifications.mountAudioControls(dom.soundBtn, { sampleKind: 'ready' });
  }
  const onHallPermUpdated = () => {
    if (HV.auth && typeof HV.auth.applyNavVisibility === 'function') HV.auth.applyNavVisibility();
    render();
  };
  window.addEventListener('hv:permissions-updated', onHallPermUpdated);
  if (typeof window.__HV_REGISTER_DISPOSE__ === 'function') {
    window.__HV_REGISTER_DISPOSE__(() => window.removeEventListener('hv:permissions-updated', onHallPermUpdated));
  }
  (async function bootHall() {
    if (HV.auth && typeof HV.auth.initDeferredOps === 'function') {
      await HV.auth.initDeferredOps({ screen: 'hall' }).catch(() => null);
    } else if (HV.auth && typeof HV.auth.me === 'function') {
      await HV.auth.me(true).catch(() => null);
      if (typeof HV.auth.applyNavVisibility === 'function') HV.auth.applyNavVisibility();
    }
    loadHallState();
    HV.startTicker(updateLiveWaitTimers, 1000);

    HV.connectWS({
      screen: 'hall',
      onReconnect() {
        loadHallState();
      },
      handlers: {
        'qr:approval_needed'(payload) {
          const ord = (payload && payload.order) || payload;
          if (ord && ord.id) {
            upsertOrder(ord);
            hallNotify('approval', 'Cần duyệt đơn QR', `Bàn ${ord.table_code || '—'} gửi đơn chờ xác nhận`);
            renderAlerts();
          } else {
            loadHallState();
          }
        },
        'order:created'(payload) {
          if (payload && payload.order) {
            upsertOrder(payload.order);
            if (hasPendingApproval(payload.order)) {
              hallNotify('approval', 'Cần duyệt đơn QR', `Bàn ${payload.order.table_code || '—'} gửi đơn chờ xác nhận`);
            }
            render();
          } else {
            loadHallState();
          }
        },
        'order:updated'(payload) {
          if (payload && payload.order) {
            upsertOrder(payload.order);
            render();
          } else {
            loadHallState();
          }
        },
        'order:item_status'(payload) {
          if (payload && payload.order) {
            upsertOrder(payload.order);
            const changed = payload.item || payload.orderItem;
            if (
              (changed && changed.status === 'ready_for_hall') ||
              (Array.isArray(payload.items) && payload.items.some((i) => i.status === 'ready_for_hall'))
            ) {
              hallNotify('ready', 'Món đã xong chờ bưng', `${formatTableHeading(payload.order)} có món mới ra`);
            }
            renderQueue();
          } else {
            loadHallState();
          }
        },
        'alert:created'(payload) {
          const al = (payload && payload.alert) || payload;
          if (al && al.id) {
            upsertAlert(al);
            const isBill = al.type === 'request_bill';
            hallNotify(
              isBill ? 'payment' : 'alert',
              isBill ? 'Khách gọi thanh toán' : 'Khách gọi hỗ trợ',
              `Bàn ${al.table_code || '—'}${al.message ? ' · ' + al.message : ''}`
            );
            renderAlerts();
          } else {
            loadHallState();
          }
        },
        'alert:resolved'(payload) {
          const al = (payload && payload.alert) || payload;
          if (al && al.id) {
            state.alertsById.delete(Number(al.id));
            renderAlerts();
          } else if (payload && Array.isArray(payload.resolvedAlertIds)) {
            for (const id of payload.resolvedAlertIds) state.alertsById.delete(Number(id));
            renderAlerts();
          } else {
            loadHallState();
          }
        },
        'tables:updated'(payload) {
          if (payload && Array.isArray(payload.tables)) {
            applyTables(payload.tables);
            render();
          }
        },
        'invoice:paid'(payload) {
          if (payload && payload.orderId) {
            state.approvalsById.delete(Number(payload.orderId));
            if (payload.remainingOrder && payload.remainingOrder.status === 'open') {
              upsertOrder(payload.remainingOrder);
            } else {
              state.ordersById.delete(Number(payload.orderId));
            }
          }
          if (payload && payload.table && payload.table.code) {
            for (const [id, al] of state.alertsById.entries()) {
              if (String(al.table_code) === String(payload.table.code)) {
                state.alertsById.delete(id);
              }
            }
          }
          render();
        },
      },
    });
  })();
})();
