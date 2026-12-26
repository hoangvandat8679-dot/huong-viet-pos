/* ==========================================================================
   Hương Việt — Kitchen Display System Logic (kitchen.js)
   ========================================================================== */
(function () {
  'use strict';

  const HV = window.HVClient;
  const esc = HV.escapeHtml;
  const fold = HV.fold;

  const state = {
    ordersById: new Map(),
    viewMode: 'ticket', // 'ticket' | 'dish'
    catFilter: 'Tất cả',
    searchQuery: '',
    page: 0,
    pageSize: 3,
    newTicketKeys: new Map(), // `${orderId}:${roundNo}` -> expireTimestamp
    busyKeys: new Set(),
  };

  const dom = {
    grid: document.getElementById('kds-grid'),
    empty: document.getElementById('kds-empty'),
    statPending: document.getElementById('stat-pending'),
    statCooking: document.getElementById('stat-cooking'),
    statReady: document.getElementById('stat-ready'),
    viewTicket: document.getElementById('view-ticket'),
    viewDish: document.getElementById('view-dish'),
    search: document.getElementById('kds-search'),
    cats: document.getElementById('kds-cats'),
    soundBtn: document.getElementById('kds-sound-btn'),
    refreshBtn: document.getElementById('kds-refresh-btn'),
    readyWrap: document.getElementById('kds-ready-wrap'),
    readyCount: document.getElementById('ready-count'),
    readyList: document.getElementById('kds-ready-list'),
    pager: document.getElementById('kds-pager'),
    prevPage: document.getElementById('kds-prev-page'),
    nextPage: document.getElementById('kds-next-page'),
    pageLabel: document.getElementById('kds-page-label'),
  };

  function syncSoundButton() {
    const on = HV.isSoundEnabled();
    dom.soundBtn.setAttribute('aria-pressed', String(on));
    const icon = HV.morphIcon ? HV.morphIcon(on ? 'bell' : 'bell-off', { size: 14 }) : '';
    dom.soundBtn.innerHTML = `${icon}<span>${on ? 'Âm báo: Bật' : 'Âm báo: Tắt'}</span>`;
  }

  function upsertOrder(order) {
    if (!order || !order.id) return;
    if (order.status !== 'open') {
      state.ordersById.delete(Number(order.id));
      return;
    }
    state.ordersById.set(Number(order.id), order);
  }

  function formatTableHeading(order) {
    if (!order) return 'Bàn —';
    if (order.order_type === 'takeaway' || String(order.table_code || '').toUpperCase() === 'MV') {
      return `Mang về · ${order.order_code || 'MV'}`;
    }
    return `Bàn ${order.table_code}`;
  }

  function matchesFilters(item, order) {
    if (state.catFilter !== 'Tất cả') {
      const tab = String(item.tab || '').trim();
      if (tab !== state.catFilter) return false;
    }
    const q = fold(state.searchQuery);
    if (!q) return true;
    const hay = fold(
      [
        order.table_code,
        order.table_name,
        order.order_code,
        order.zone,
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

  function getItemNote(item, order) {
    const n1 = String(item.note || '').trim();
    const n2 = String(item.round_note || order.note || '').trim();
    if (n1 && n2 && n1 !== n2) return `${n1} (${n2})`;
    return n1 || n2 || '';
  }

  function buildSlaBadgeHtml(isoStr) {
    const secs = HV.elapsedSeconds(isoStr);
    const lvl = HV.slaLevel(secs, 300, 600);
    const dur = HV.formatDuration(secs);
    const suffix = lvl === 'late' ? ' · Trễ' : '';
    return `<span class="hv-sla hv-sla-${lvl}" data-sla-since="${esc(isoStr || '')}">${dur}${suffix}</span>`;
  }

  function collectCountersAndQueues() {
    let pendingQty = 0;
    let cookingQty = 0;
    let readyQty = 0;

    const ticketMap = new Map();
    const dishMap = new Map();
    const readyItems = [];

    for (const order of state.ordersById.values()) {
      if (!order || order.status !== 'open') continue;
      const items = Array.isArray(order.items) ? order.items : [];
      for (const item of items) {
        if (!item || item.status === 'cancelled') continue;
        const qty = Math.max(1, Number(item.qty) || 1);

        if (item.status === 'pending') pendingQty += qty;
        else if (item.status === 'cooking') cookingQty += qty;
        else if (item.status === 'ready_for_hall') {
          readyQty += qty;
          readyItems.push({ item, order });
        }

        if (item.status !== 'pending' && item.status !== 'cooking') continue;
        if (!matchesFilters(item, order)) continue;

        const roundNo = Number(item.round_no) || 1;
        const tKey = `${order.id}:${roundNo}`;
        let ticket = ticketMap.get(tKey);
        if (!ticket) {
          ticket = {
            key: tKey,
            order,
            roundNo,
            earliestOrderedAt: item.ordered_at || order.opened_at,
            roundNote: String(item.round_note || order.note || '').trim(),
            items: [],
          };
          ticketMap.set(tKey, ticket);
        } else if (
          item.ordered_at &&
          (!ticket.earliestOrderedAt || Date.parse(item.ordered_at) < Date.parse(ticket.earliestOrderedAt))
        ) {
          ticket.earliestOrderedAt = item.ordered_at;
        }
        ticket.items.push(item);

        const dKey = item.item_id || item.dish_name;
        let agg = dishMap.get(dKey);
        if (!agg) {
          agg = {
            key: dKey,
            dish_name: item.dish_name,
            portion: item.portion || '1 phần',
            image_key: item.image_key,
            is_cutout: Boolean(Number(item.is_cutout)),
            tab: item.tab || '',
            totalQty: 0,
            earliestOrderedAt: item.ordered_at || order.opened_at,
            entries: [],
          };
          dishMap.set(dKey, agg);
        }
        agg.totalQty += qty;
        if (
          item.ordered_at &&
          (!agg.earliestOrderedAt || Date.parse(item.ordered_at) < Date.parse(agg.earliestOrderedAt))
        ) {
          agg.earliestOrderedAt = item.ordered_at;
        }
        agg.entries.push({ item, order, roundNo });
      }
    }

    const tickets = Array.from(ticketMap.values()).sort(
      (a, b) => Date.parse(a.earliestOrderedAt || 0) - Date.parse(b.earliestOrderedAt || 0)
    );
    const dishes = Array.from(dishMap.values()).sort(
      (a, b) =>
        b.totalQty - a.totalQty ||
        Date.parse(a.earliestOrderedAt || 0) - Date.parse(b.earliestOrderedAt || 0)
    );
    readyItems.sort(
      (a, b) => Date.parse(b.item.ready_at || b.item.ordered_at || 0) - Date.parse(a.item.ready_at || a.item.ordered_at || 0)
    );

    return { pendingQty, cookingQty, readyQty, tickets, dishes, readyItems };
  }

  function renderTicketCard(ticket, ticketIdx = -1) {
    const { order, roundNo, earliestOrderedAt, items } = ticket;
    const secs = HV.elapsedSeconds(earliestOrderedAt);
    const slaLvl = HV.slaLevel(secs, 300, 600);
    const now = Date.now();
    const newExp = state.newTicketKeys.get(ticket.key) || 0;
    const isNew = newExp > now;
    if (newExp && newExp <= now) state.newTicketKeys.delete(ticket.key);

    const hasPending = items.some((i) => i.status === 'pending');
    const tableAttr = order.order_type === 'takeaway' ? 'MV' : String(order.table_code || '');
    const zoneLabel = order.zone || (order.order_type === 'takeaway' ? 'Mang về' : 'Sân vườn');
    const bumpNum = ticketIdx >= 0 && ticketIdx < 9 ? ticketIdx + 1 : 0;
    const bumpKeyHtml = bumpNum ? `<kbd class="hv-kbd hv-kbd-hint" title="Nhấn phím ${bumpNum} để xử lý phiếu">${bumpNum}</kbd>` : '';

    const itemsHtml = items
      .map((item) => {
        const custHtml = HV.renderItemCustomizationHtml
          ? HV.renderItemCustomizationHtml(item, order, { excludeOrderNote: true })
          : '';
        const algHtml = HV.renderAllergenBadgesHtml
          ? HV.renderAllergenBadgesHtml(item.allergens, { compact: true })
          : '';
        const isCut = Boolean(Number(item.is_cutout)) && !item.image_url;
        const stBadge =
          item.status === 'cooking'
            ? '<span class="hv-badge hv-badge-cooking">Đang nấu</span>'
            : '<span class="hv-badge hv-badge-pending">Chờ nấu</span>';
        const flameSvg = HV.morphIcon ? HV.morphIcon('flame', { size: 15 }) : '';
        const checkSvg = HV.morphIcon ? HV.morphIcon('check', { size: 15 }) : '';
        const cookBtn =
          item.status === 'pending'
            ? `<button type="button" class="hv-btn hv-btn-outline" data-item-act="cook" data-item-id="${item.id}">${flameSvg}Bắt đầu nấu</button>`
            : '';

        return `
          <li class="kds-item is-${esc(item.status)}" data-item-id="${item.id}">
            <div class="kds-item-main">
              <div class="hv-thumb${isCut ? ' is-cutout' : ''}">
                <img src="${esc(HV.dishImageSrc ? HV.dishImageSrc(item) : HV.imgSrc(item.image_key))}" alt="${esc(item.dish_name)}">
              </div>
              <div class="kds-item-info">
                <div class="kds-item-top">
                  <strong class="kds-qty">×${Number(item.qty) || 1}</strong>
                  <span class="kds-dish-name">${esc(item.dish_name)}</span>
                  ${stBadge}
                </div>
                <span class="kds-portion">${esc(item.portion || '1 phần')} · SL: ${Number(item.qty) || 1}</span>
                ${algHtml}
              </div>
            </div>
            ${custHtml}
            <div class="kds-item-actions">
              ${cookBtn}
              <button type="button" class="hv-btn hv-btn-green" data-item-act="ready" data-item-id="${item.id}">${checkSvg}Ra món</button>
            </div>
          </li>
        `;
      })
      .join('');

    const hasCooking = items.some((i) => i.status === 'cooking');
    const slaCardCls =
      slaLvl === 'late'
        ? ' is-late'
        : slaLvl === 'warn'
        ? ' is-warn'
        : hasCooking
        ? ' is-cooking'
        : '';
    const batchCookSvg = HV.morphIcon ? HV.morphIcon('flame', { size: 15 }) : '';
    const batchOutSvg = HV.morphIcon ? HV.morphIcon('arrowRight', { size: 15 }) : '';
    const ticketNoteText = String(ticket.roundNote || '').trim();
    const ticketNoteHtml = ticketNoteText
      ? `<div class="hv-note-callout kds-ticket-note">${HV.morphIcon ? HV.morphIcon('note', { size: 14 }) : ''}<span><strong>Ghi chú bàn:</strong> ${esc(ticketNoteText)}</span></div>`
      : '';

    return `
      <article class="kds-ticket hv-card${slaCardCls}${isNew ? ' is-new' : ''}" data-code="${esc(tableAttr)}" data-order-id="${order.id}" data-round="${roundNo}">
        <header class="kds-ticket-head">
          <div class="kds-table-meta">
            <div class="kds-table-title">
              ${bumpKeyHtml}
              <span class="kds-table-badge">${esc(formatTableHeading(order))}</span>
              <span class="kds-round-pill">Lượt ${roundNo}</span>
            </div>
            <div class="kds-submeta">
              <span>${esc(zoneLabel)}</span>
              <span>·</span>
              <span>Gọi lúc ${esc(HV.formatTime(earliestOrderedAt))}</span>
            </div>
          </div>
          ${buildSlaBadgeHtml(earliestOrderedAt)}
        </header>
        ${ticketNoteHtml}
        <ul class="kds-items">${itemsHtml}</ul>
        <footer class="kds-ticket-foot">
          ${
            hasPending
              ? `<button type="button" class="hv-btn hv-btn-outline" data-batch-act="start_cooking" data-order-id="${order.id}" data-round="${roundNo}">${batchCookSvg}Nấu tất cả</button>`
              : ''
          }
          <button type="button" class="hv-btn hv-btn-gold" data-batch-act="transfer_to_hall" data-order-id="${order.id}" data-round="${roundNo}">${batchOutSvg}Ra hết phiếu</button>
        </footer>
      </article>
    `;
  }

  function renderAggDishCard(agg) {
    const isCut = agg.is_cutout;
    const allIds = agg.entries.map((e) => e.item.id);
    const hasPending = agg.entries.some((e) => e.item.status === 'pending');

    const rowsHtml = agg.entries
      .map(({ item, order, roundNo }) => {
        const custHtml = HV.renderItemCustomizationHtml
          ? HV.renderItemCustomizationHtml(item, order)
          : '';
        const stBadge =
          item.status === 'cooking'
            ? '<span class="hv-badge hv-badge-cooking">Đang nấu</span>'
            : '<span class="hv-badge hv-badge-pending">Chờ nấu</span>';
        return `
          <li class="kds-agg-row" data-item-id="${item.id}">
            <div class="kds-agg-row-top">
              <div>
                <strong>${esc(formatTableHeading(order))}</strong>
                <span class="hv-muted"> · Lượt ${roundNo} · </span>
                <strong class="kds-qty">×${Number(item.qty) || 1}</strong>
              </div>
              ${stBadge}
            </div>
            ${custHtml}
            <div class="kds-item-actions">
              ${
                item.status === 'pending'
                  ? `<button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-item-act="cook" data-item-id="${item.id}">Bắt đầu nấu</button>`
                  : ''
              }
              <button type="button" class="hv-btn hv-btn-sm hv-btn-green" data-item-act="ready" data-item-id="${item.id}">Ra món</button>
            </div>
          </li>
        `;
      })
      .join('');

    return `
      <article class="kds-ticket kds-agg-card hv-card" data-dish-key="${esc(agg.key)}">
        <header class="kds-agg-head">
          <div class="hv-thumb${isCut ? ' is-cutout' : ''}">
            <img src="${esc(HV.imgSrc(agg.image_key))}" alt="${esc(agg.dish_name)}">
          </div>
          <div class="kds-item-info">
            <strong class="kds-dish-name">${esc(agg.dish_name)}</strong>
            <span class="kds-portion">${esc(agg.portion)}</span>
          </div>
          <span class="kds-agg-total">Tổng ${agg.totalQty}</span>
        </header>
        <ul class="kds-agg-rows">${rowsHtml}</ul>
        <footer class="kds-ticket-foot">
          ${
            hasPending
              ? `<button type="button" class="hv-btn hv-btn-outline" data-agg-act="start_cooking" data-item-ids="${allIds.join(',')}">Nấu tất cả</button>`
              : ''
          }
          <button type="button" class="hv-btn hv-btn-gold" data-agg-act="transfer_to_hall" data-item-ids="${allIds.join(',')}">Chuyển qua Hall</button>
        </footer>
      </article>
    `;
  }

  function renderReadyUndoList(readyItems) {
    dom.readyCount.textContent = String(readyItems.length);
    if (readyItems.length === 0) {
      dom.readyWrap.hidden = true;
      dom.readyList.innerHTML = '';
      return;
    }
    dom.readyWrap.hidden = false;
    const undoSvg = HV.morphIcon ? HV.morphIcon('undo', { size: 13 }) : '';
    dom.readyList.innerHTML = readyItems
      .slice(0, 18)
      .map(({ item, order }) => {
        const tableLabel = formatTableHeading(order);
        return `
          <div class="kds-ready-card" data-ready-item-id="${item.id}">
            <div class="kds-ready-meta">
              <strong>${esc(item.dish_name)} ×${Number(item.qty) || 1}</strong>
              <span>${esc(tableLabel)} · Lượt ${Number(item.round_no) || 1} · Ra lúc ${esc(HV.formatTime(item.ready_at))}</span>
            </div>
            <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-item-act="undo" data-item-id="${item.id}">${undoSvg}Hoàn tác</button>
          </div>
        `;
      })
      .join('');
  }

  let hasAnimatedInitial = false;

  function calcKdsLayout() {
    const isDesktop = window.innerWidth >= 900;
    if (!isDesktop) {
      if (dom.grid) dom.grid.style.removeProperty('--kds-cols');
      return { cols: 1, pageSize: 20 };
    }
    const w = (dom.grid && dom.grid.clientWidth) || window.innerWidth - 28;
    const h = (dom.grid && dom.grid.clientHeight) || window.innerHeight - 170;
    const cols = Math.max(2, Math.min(4, Math.floor((w + 10) / 315)));
    const rows = h >= 680 ? 2 : 1;
    if (dom.grid) dom.grid.style.setProperty('--kds-cols', String(cols));
    return { cols, pageSize: cols * rows };
  }

  function render(opts = {}) {
    const { pendingQty, cookingQty, readyQty, tickets, dishes, readyItems } = collectCountersAndQueues();
    dom.statPending.textContent = String(pendingQty);
    dom.statCooking.textContent = String(cookingQty);
    dom.statReady.textContent = String(readyQty);

    const layout = calcKdsLayout();
    state.pageSize = layout.pageSize;

    const list = state.viewMode === 'dish' ? dishes : tickets;
    const totalPages = Math.max(1, Math.ceil(list.length / state.pageSize));
    if (state.page >= totalPages) state.page = totalPages - 1;
    if (state.page < 0) state.page = 0;

    if (dom.pageLabel) dom.pageLabel.textContent = `Trang ${state.page + 1} / ${totalPages}`;
    if (dom.prevPage) dom.prevPage.disabled = state.page <= 0;
    if (dom.nextPage) dom.nextPage.disabled = state.page >= totalPages - 1;
    if (dom.pager) dom.pager.hidden = list.length <= state.pageSize && window.innerWidth < 900;

    if (list.length === 0) {
      dom.grid.innerHTML = '';
      dom.empty.hidden = false;
    } else {
      dom.empty.hidden = true;
      const start = state.page * state.pageSize;
      const visible = list.slice(start, start + state.pageSize);
      dom.grid.innerHTML =
        state.viewMode === 'dish'
          ? visible.map(renderAggDishCard).join('')
          : visible.map((t, idx) => renderTicketCard(t, idx)).join('');
      if ((!hasAnimatedInitial || opts.animate) && HV.animateEnter) {
        hasAnimatedInitial = true;
        HV.animateEnter('.kds-ticket', { root: dom.grid, stagger: 36, duration: 280 });
      }
    }

    renderReadyUndoList(readyItems);
  }

  function updateLiveSlaTimers() {
    const nodes = (dom.grid || document).querySelectorAll('[data-sla-since]');
    for (const el of nodes) {
      const iso = el.getAttribute('data-sla-since');
      if (!iso) continue;
      const secs = HV.elapsedSeconds(iso);
      const lvl = HV.slaLevel(secs, 300, 600);
      el.classList.remove('hv-sla-ok', 'hv-sla-warn', 'hv-sla-late');
      el.classList.add(`hv-sla-${lvl}`);
      el.textContent = HV.formatDuration(secs) + (lvl === 'late' ? ' · Trễ' : '');
      const card = el.closest('.kds-ticket');
      if (card) {
        card.classList.toggle('is-late', lvl === 'late');
        card.classList.toggle('is-warn', lvl === 'warn');
      }
    }
  }

  async function loadOpenOrders() {
    try {
      const [boot, ordData] = await Promise.all([
        HV.get('/api/bootstrap').catch(() => null),
        HV.get('/api/orders', { status: 'open' }),
      ]);
      if (boot && boot.serverTime) HV.syncServerTime(boot.serverTime);
      state.ordersById.clear();
      const orders = (ordData && ordData.orders) || [];
      for (const ord of orders) upsertOrder(ord);
      render();
    } catch (err) {
      HV.toast(err.message || 'Không thể tải danh sách phiếu bếp', 'error');
    }
  }

  async function handleSingleItemAction(itemId, act) {
    const key = `item:${itemId}`;
    if (state.busyKeys.has(key)) return;
    state.busyKeys.add(key);
    try {
      let body;
      if (act === 'cook') body = { status: 'cooking' };
      else if (act === 'ready') body = { status: 'ready_for_hall' };
      else if (act === 'undo') body = { undo: true };
      else return;

      const res = await HV.patch(`/api/order-items/${encodeURIComponent(itemId)}`, body);
      if (res && res.order) {
        upsertOrder(res.order);
      } else {
        await loadOpenOrders();
      }
      render();
      if (act === 'ready') {
        HV.toast('Đã chuyển món qua màn hình Hall', 'success');
      } else if (act === 'undo') {
        HV.toast('Đã hoàn tác món về trạng thái Đang nấu', 'info');
      }
    } catch (err) {
      HV.toast(err.message || 'Không thể cập nhật trạng thái món', 'error');
      await loadOpenOrders();
    } finally {
      state.busyKeys.delete(key);
    }
  }

  async function handleBatchAction(action, payload) {
    const key = `batch:${JSON.stringify(payload)}`;
    if (state.busyKeys.has(key)) return;
    state.busyKeys.add(key);
    try {
      const res = await HV.post('/api/kitchen/batch', Object.assign({ action }, payload));
      if (res && Array.isArray(res.orders)) {
        for (const o of res.orders) upsertOrder(o);
      } else if (res && res.order) {
        upsertOrder(res.order);
      } else {
        await loadOpenOrders();
      }
      render();
      if (action === 'transfer_to_hall') {
        HV.toast('Đã chuyển toàn bộ món qua màn hình Hall', 'success');
      }
    } catch (err) {
      HV.toast(err.message || 'Không thể thực hiện thao tác hàng loạt', 'error');
      await loadOpenOrders();
    } finally {
      state.busyKeys.delete(key);
    }
  }

  function setViewMode(mode) {
    state.viewMode = mode === 'dish' ? 'dish' : 'ticket';
    const isTicket = state.viewMode === 'ticket';
    dom.viewTicket.classList.toggle('is-active', isTicket);
    dom.viewTicket.setAttribute('aria-pressed', String(isTicket));
    dom.viewDish.classList.toggle('is-active', !isTicket);
    dom.viewDish.setAttribute('aria-pressed', String(!isTicket));
    render({ animate: true });
  }

  /* ---------------- Event Listeners ---------------- */
  const scopeRoot =
    (dom.grid && (dom.grid.closest('.hv-scr-kitchen') || dom.grid.closest('.kds-page') || dom.grid.closest('.kds-main'))) ||
    document;

  dom.viewTicket.addEventListener('click', () => { state.page = 0; setViewMode('ticket'); });
  dom.viewDish.addEventListener('click', () => { state.page = 0; setViewMode('dish'); });

  if (dom.prevPage) {
    dom.prevPage.addEventListener('click', () => {
      if (state.page > 0) {
        state.page--;
        render({ animate: true });
      }
    });
  }
  if (dom.nextPage) {
    dom.nextPage.addEventListener('click', () => {
      state.page++;
      render({ animate: true });
    });
  }

  let kdsResizeTimer = null;
  const onKdsResize = () => {
    clearTimeout(kdsResizeTimer);
    kdsResizeTimer = setTimeout(() => render(), 120);
  };
  window.addEventListener('resize', onKdsResize);
  if (typeof window.__HV_REGISTER_DISPOSE__ === 'function') {
    window.__HV_REGISTER_DISPOSE__(() => {
      clearTimeout(kdsResizeTimer);
      window.removeEventListener('resize', onKdsResize);
    });
  }

  dom.search.addEventListener('input', (e) => {
    state.searchQuery = e.target.value || '';
    state.page = 0;
    render();
  });

  dom.cats.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cat]');
    if (!btn) return;
    state.catFilter = btn.getAttribute('data-cat') || 'Tất cả';
    state.page = 0;
    for (const chip of dom.cats.querySelectorAll('[data-cat]')) {
      const active = chip === btn;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', String(active));
    }
    render({ animate: true });
  });

  dom.soundBtn.addEventListener('click', () => {
    const next = !HV.isSoundEnabled();
    HV.setSoundEnabled(next);
    syncSoundButton();
    if (next) HV.playChime('ready');
  });

  dom.refreshBtn.addEventListener('click', () => {
    loadOpenOrders();
  });

  const toggleKdsShortcuts = (forceOpen) => {
    const dlg = document.getElementById('dlg-kds-shortcuts');
    if (!dlg) return;
    const shouldOpen = forceOpen !== undefined ? forceOpen : !dlg.open;
    if (shouldOpen) {
      if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal(); }
      else dlg.setAttribute('open', '');
    } else {
      if (typeof dlg.close === 'function') { if (dlg.open) dlg.close(); }
      else dlg.removeAttribute('open');
    }
  };

  document.getElementById('kds-shortcuts-btn')?.addEventListener('click', () => toggleKdsShortcuts(true));

  const onKdsKeydown = (e) => {
    if (HV.auth && HV.auth.isAuthModalOpen()) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable)) return;

    const k = e.key;
    if (k === '?') {
      e.preventDefault();
      toggleKdsShortcuts();
      return;
    }
    if (k === 'r' || k === 'R') {
      e.preventDefault();
      loadOpenOrders();
      return;
    }
    if (k === 'f' || k === 'F') {
      e.preventDefault();
      dom.search?.focus();
      return;
    }
    if (k === 'v' || k === 'V') {
      e.preventDefault();
      state.page = 0;
      setViewMode(state.viewMode === 'ticket' ? 'dish' : 'ticket');
      return;
    }
    if (k === 'a' || k === 'A') {
      e.preventDefault();
      const next = !HV.isSoundEnabled();
      HV.setSoundEnabled(next);
      syncSoundButton();
      if (next) HV.playChime('ready');
      return;
    }
    if (/^[1-9]$/.test(k) && state.viewMode === 'ticket') {
      const idx = Number(k) - 1;
      const cards = dom.grid ? dom.grid.querySelectorAll('.kds-ticket') : [];
      const card = cards[idx];
      if (!card) return;
      e.preventDefault();
      const cookAllBtn = card.querySelector('[data-batch-act="start_cooking"]');
      const outBtn = card.querySelector('[data-batch-act="transfer_to_hall"]');
      const btn = cookAllBtn || outBtn;
      if (btn) btn.click();
    }
  };

  window.addEventListener('keydown', onKdsKeydown);
  if (typeof window.__HV_REGISTER_DISPOSE__ === 'function') {
    window.__HV_REGISTER_DISPOSE__(() => window.removeEventListener('keydown', onKdsKeydown));
  }

  scopeRoot.addEventListener('click', (e) => {
    const closeSc = e.target.closest('[data-close-kds-dlg]');
    if (closeSc) {
      const dlg = document.getElementById(closeSc.getAttribute('data-close-kds-dlg'));
      if (dlg) {
        if (typeof dlg.close === 'function') { if (dlg.open) dlg.close(); }
        else dlg.removeAttribute('open');
      }
      return;
    }

    const itemBtn = e.target.closest('[data-item-act]');
    if (itemBtn) {
      const act = itemBtn.getAttribute('data-item-act');
      const itemId = itemBtn.getAttribute('data-item-id');
      if (act === 'ready') {
        const li = itemBtn.closest('.kds-item');
        if (li) li.classList.add('is-completing');
      }
      if (act && itemId) handleSingleItemAction(itemId, act);
      return;
    }

    const batchBtn = e.target.closest('[data-batch-act]');
    if (batchBtn) {
      const action = batchBtn.getAttribute('data-batch-act');
      const orderId = Number(batchBtn.getAttribute('data-order-id'));
      const roundNo = Number(batchBtn.getAttribute('data-round'));
      if (action && orderId) {
        handleBatchAction(action, { order_id: orderId, round_no: roundNo || undefined });
      }
      return;
    }

    const aggBtn = e.target.closest('[data-agg-act]');
    if (aggBtn) {
      const action = aggBtn.getAttribute('data-agg-act');
      const rawIds = aggBtn.getAttribute('data-item-ids') || '';
      const itemIds = rawIds
        .split(',')
        .map((x) => Number(x))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (action && itemIds.length > 0) {
        handleBatchAction(action, { item_ids: itemIds });
      }
    }
  });

  /* ---------------- Real-Time WebSocket Sync (Auth-Gated) ---------------- */
  syncSoundButton();
  if (HV.notifications && typeof HV.notifications.mountAudioControls === 'function') {
    HV.notifications.mountAudioControls(dom.soundBtn, { sampleKind: 'order' });
  }
  (async function bootKitchen() {
    if (HV.auth && typeof HV.auth.requireRole === 'function') {
      await HV.auth.requireRole(['kitchen', 'chef', 'manager']);
    }
    loadOpenOrders();
    HV.startTicker(updateLiveSlaTimers, 1000);

    HV.connectWS({
      onReconnect() {
        loadOpenOrders();
      },
      handlers: {
        'order:created'(payload) {
          if (payload && payload.order) {
            upsertOrder(payload.order);
            const rNo = Number(payload.round_no || payload.order.current_round || 1);
            state.newTicketKeys.set(`${payload.order.id}:${rNo}`, Date.now() + 8000);
            if (payload.order.status === 'open') {
              if (HV.notifications && typeof HV.notifications.notify === 'function') {
                HV.notifications.notify({
                  kind: 'order',
                  title: 'Đơn mới vào Bếp',
                  body: `${formatTableHeading(payload.order)} · Lượt ${rNo}`,
                  toast: false,
                });
              } else {
                HV.playChime('order');
              }
            }
            render();
          } else {
            loadOpenOrders();
          }
        },
        'order:updated'(payload) {
          if (payload && payload.order) {
            upsertOrder(payload.order);
            render();
          } else {
            loadOpenOrders();
          }
        },
        'order:item_status'(payload) {
          if (payload && payload.order) {
            upsertOrder(payload.order);
            render();
          } else {
            loadOpenOrders();
          }
        },
        'invoice:paid'(payload) {
          if (payload && payload.orderId) {
            if (payload.remainingOrder && payload.remainingOrder.status === 'open') {
              upsertOrder(payload.remainingOrder);
            } else {
              state.ordersById.delete(Number(payload.orderId));
            }
            render();
          } else {
            loadOpenOrders();
          }
        },
        'tables:updated'() {
          loadOpenOrders();
        },
      },
    });
  })();
})();
