/* ==========================================================================
   Hương Việt — Kitchen Display System Logic (kitchen.js)
   ========================================================================== */
(function () {
  'use strict';

  const HV = window.HVClient;
  const esc = HV.escapeHtml;
  const fold = HV.fold;

  const urlParams = (() => {
    try { return new URLSearchParams(window.location.search || ''); } catch (_) { return new URLSearchParams(); }
  })();

  const state = {
    ordersById: new Map(),
    viewMode: 'ticket', // 'ticket' | 'dish'
    catFilter: 'Tất cả',
    stationFilter: urlParams.get('station') || 'all',
    stations: [],
    stationSplitEnabled: true,
    voiceEnabled: true,
    voiceWakePhrases: ['ra đồ', 'đáp đồ', 'lên món', 'xong món', 'bếp xong'],
    voiceMinConfidence: 0.65,
    voiceListening: false,
    voiceRecognition: null,
    voiceLastItemId: null,
    voiceUndoTimer: null,
    expandedCollapsedKeys: new Set(),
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
    stationsBar: document.getElementById('kds-stations'),
    cats: document.getElementById('kds-cats'),
    voiceBtn: document.getElementById('kds-voice-btn'),
    voiceBar: document.getElementById('kds-voice-bar'),
    voiceStatus: document.getElementById('kds-voice-status'),
    voiceTestInput: document.getElementById('kds-voice-test-input'),
    voiceTestBtn: document.getElementById('kds-voice-test-btn'),
    voiceUndoBtn: document.getElementById('kds-voice-undo-btn'),
    voiceCloseBtn: document.getElementById('kds-voice-close-btn'),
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

  function getStationById(stationId) {
    const id = String(stationId || 'hot').trim() || 'hot';
    return state.stations.find((s) => s && String(s.id) === id) || null;
  }

  function getStationShortName(item) {
    if (item && item.station_short_name) return item.station_short_name;
    const st = getStationById(item && item.station_id);
    if (st) return st.short_name || st.name || st.id;
    if (item && item.station_name) return item.station_name;
    const map = { hot: 'Bếp nóng', drink: 'Khu nước', cold: 'Khai vị', dessert: 'Tráng miệng' };
    return map[String((item && item.station_id) || 'hot')] || 'Bếp nóng';
  }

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

  function matchesFilters(item, order, ignoreStation = false) {
    if (!ignoreStation && state.stationSplitEnabled && state.stationFilter && state.stationFilter !== 'all') {
      const sid = String(item.station_id || 'hot').trim();
      if (sid !== String(state.stationFilter)) return false;
    }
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
    const allRoundMap = new Map();
    const stationCounts = new Map();
    const dishMap = new Map();
    const readyItems = [];

    for (const order of state.ordersById.values()) {
      if (!order || order.status !== 'open') continue;
      const items = Array.isArray(order.items) ? order.items : [];
      for (const item of items) {
        if (!item || item.status === 'cancelled' || item.status === 'pending_approval') continue;
        const qty = Math.max(1, Number(item.qty) || 1);
        const stId = String(item.station_id || 'hot').trim() || 'hot';

        if (item.status === 'pending' || item.status === 'cooking') {
          stationCounts.set(stId, (stationCounts.get(stId) || 0) + qty);
        }

        if (item.status === 'pending') pendingQty += qty;
        else if (item.status === 'cooking') cookingQty += qty;
        else if (item.status === 'ready_for_hall') {
          readyQty += qty;
          readyItems.push({ item, order });
        }

        // Track full round across ALL stations so tickets collapse cleanly instead of disappearing
        const roundNo = Number(item.round_no) || 1;
        const tKey = `${order.id}:${roundNo}`;
        let fullRec = allRoundMap.get(tKey);
        if (!fullRec) {
          fullRec = { key: tKey, order, roundNo, items: [] };
          allRoundMap.set(tKey, fullRec);
        }
        fullRec.items.push(item);

        if (item.status !== 'pending' && item.status !== 'cooking') continue;
        if (!matchesFilters(item, order, false)) continue;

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
            image_url: item.image_url || '',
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

    // Collapsed text-only tickets: station/filter has 0 pending/cooking items,
    // BUT the table round is NOT 100% served yet -> keep visible as compact text strip!
    const collapsedTickets = [];
    for (const [tKey, fullRec] of allRoundMap.entries()) {
      if (ticketMap.has(tKey)) continue;
      const unserved = fullRec.items.filter(
        (i) => i.status !== 'served' && i.status !== 'cancelled' && i.status !== 'pending_approval'
      );
      if (unserved.length === 0) continue;
      // Only show if there is at least one pushed/ready/other-station active item
      const q = fold(state.searchQuery);
      if (q) {
        const hay = fold([fullRec.order.table_code, fullRec.order.order_code, ...fullRec.items.map((i) => i.dish_name)].join(' '));
        if (!hay.includes(q)) continue;
      }
      collapsedTickets.push(fullRec);
    }

    const dishes = Array.from(dishMap.values()).sort(
      (a, b) =>
        b.totalQty - a.totalQty ||
        Date.parse(a.earliestOrderedAt || 0) - Date.parse(b.earliestOrderedAt || 0)
    );
    readyItems.sort(
      (a, b) => Date.parse(b.item.ready_at || b.item.ordered_at || 0) - Date.parse(a.item.ready_at || a.item.ordered_at || 0)
    );

    return { pendingQty, cookingQty, readyQty, tickets, collapsedTickets, stationCounts, dishes, readyItems };
  }

  function buildCrossStationHtml(order) {
    if (!order || !Array.isArray(order.items)) return '';
    const active = order.items.filter((i) => i && i.status !== 'cancelled' && i.status !== 'pending_approval');
    if (active.length === 0) return '';
    const byStation = new Map();
    let totalCount = 0;
    let servedCount = 0;
    for (const it of active) {
      const sid = String(it.station_id || 'hot').trim() || 'hot';
      const label = getStationShortName(it);
      if (!byStation.has(sid)) byStation.set(sid, { label, done: 0, total: 0, cooking: 0 });
      const rec = byStation.get(sid);
      rec.total += 1;
      totalCount += 1;
      if (it.status === 'ready_for_hall' || it.status === 'served') rec.done += 1;
      if (it.status === 'cooking') rec.cooking += 1;
      if (it.status === 'served') servedCount += 1;
    }
    const pills = [];
    for (const rec of byStation.values()) {
      const isDone = rec.done >= rec.total;
      const stTxt = isDone ? 'xong' : rec.cooking > 0 ? 'đang làm' : 'chờ';
      pills.push(`<span class="kds-cross-pill${isDone ? ' is-done' : ''}">${esc(rec.label)} ${rec.done}/${rec.total} ${stTxt}</span>`);
    }
    pills.push(`<span class="kds-cross-pill is-hall">Hall đáp ${servedCount}/${totalCount}</span>`);
    return `<div class="kds-cross-bar" aria-label="Tiến độ toàn bộ đơn">${pills.join('')}</div>`;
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
    const isDense = items.length >= 6;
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
        const stationTag = state.stationSplitEnabled && state.stationFilter === 'all'
          ? `<span class="kds-station-tag">${esc(getStationShortName(item))}</span>`
          : '';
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
                  ${stationTag}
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
      <article class="kds-ticket hv-card${slaCardCls}${isNew ? ' is-new' : ''}${isDense ? ' is-dense' : ''}" data-code="${esc(tableAttr)}" data-order-id="${order.id}" data-round="${roundNo}">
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
        ${buildCrossStationHtml(order)}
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
            <img src="${esc(HV.dishImageSrc ? HV.dishImageSrc(agg) : HV.imgSrc(agg.image_url || agg.image_key))}" alt="${esc(agg.dish_name)}">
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

  function renderStationBar(stationCounts) {
    if (!dom.stationsBar) return;
    if (!state.stationSplitEnabled || !Array.isArray(state.stations) || state.stations.length === 0) {
      dom.stationsBar.hidden = true;
      dom.stationsBar.innerHTML = '';
      return;
    }
    dom.stationsBar.hidden = false;
    let totalActive = 0;
    for (const v of stationCounts.values()) totalActive += v;
    const allChip = `<button type="button" class="hv-chip kds-station-chip${state.stationFilter === 'all' ? ' is-active' : ''}" data-station="all" aria-pressed="${state.stationFilter === 'all'}">
      <span>Tất cả khu</span>
      <span class="kds-station-count">${totalActive}</span>
    </button>`;
    const stChips = state.stations
      .filter((s) => s && s.active !== 0)
      .map((s) => {
        const sid = String(s.id);
        const active = String(state.stationFilter) === sid;
        const cnt = stationCounts.get(sid) || 0;
        const rawColor = String(s.color || '').trim();
        const dotColor = /^#[0-9a-fA-F]{3,8}$/.test(rawColor) ? rawColor : '#0f766e';
        return `<button type="button" class="hv-chip kds-station-chip${active ? ' is-active' : ''}" data-station="${esc(sid)}" aria-pressed="${active}">
          <span class="kds-station-dot" style="background:${dotColor}"></span>
          <span>${esc(s.name || s.short_name || sid)}</span>
          <span class="kds-station-count">${cnt}</span>
        </button>`;
      })
      .join('');
    dom.stationsBar.innerHTML = allChip + stChips;
  }

  function ensureCollapsedStripEl() {
    let strip = document.getElementById('kds-collapsed-strip');
    if (!strip && dom.grid && dom.grid.parentElement) {
      strip = document.createElement('div');
      strip.id = 'kds-collapsed-strip';
      strip.className = 'kds-collapsed-strip';
      strip.setAttribute('aria-label', 'Phiếu đã đẩy hết tại khu này nhưng bàn chưa đáp xong');
      strip.hidden = true;
      dom.grid.parentElement.appendChild(strip);
    }
    return strip;
  }

  function renderCollapsedTickets(collapsedTickets) {
    const strip = ensureCollapsedStripEl();
    if (!strip) return;
    if (!collapsedTickets || collapsedTickets.length === 0) {
      strip.hidden = true;
      strip.innerHTML = '';
      return;
    }
    strip.hidden = false;
    const rowsHtml = collapsedTickets
      .map((rec) => {
        const { key, order, roundNo, items } = rec;
        const total = items.length;
        const pushed = items.filter((i) => i.status === 'ready_for_hall' || i.status === 'served').length;
        const served = items.filter((i) => i.status === 'served').length;
        const waitingNames = items
          .filter((i) => i.status !== 'served')
          .slice(0, 3)
          .map((i) => i.dish_name)
          .join(', ');
        const expanded = state.expandedCollapsedKeys.has(key);
        const detailHtml = expanded
          ? `<div class="kds-collapsed-detail">${items
              .map((i) => {
                const stMap = {
                  pending: 'Chờ làm',
                  cooking: 'Đang nấu',
                  ready_for_hall: 'Chờ Hall',
                  served: 'Đã đáp',
                };
                return `<span class="kds-collapsed-item-pill is-${esc(i.status)}">${esc(i.dish_name)} ×${Number(i.qty) || 1} · ${esc(getStationShortName(i))} (${esc(stMap[i.status] || i.status)})</span>`;
              })
              .join('')}</div>`
          : '';
        return `
          <div class="kds-collapsed-row${expanded ? ' is-expanded' : ''}" data-collapsed-key="${esc(key)}">
            <div class="kds-collapsed-top">
              <span>
                <strong>${esc(formatTableHeading(order))}</strong> (Lượt ${roundNo})
                · Đã đẩy ${pushed}/${total}
                · Hall đáp ${served}/${total}
                ${waitingNames ? ` · Chờ: ${esc(waitingNames)}` : ''}
              </span>
              <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-toggle-collapsed="${esc(key)}" style="min-height:24px;padding:1px 8px;font-size:0.69rem;">
                ${expanded ? 'Thu gọn' : 'Mở rộng'}
              </button>
            </div>
            ${detailHtml}
          </div>
        `;
      })
      .join('');
    strip.innerHTML = `<div class="kds-collapsed-head">Phiếu đang theo dõi (chưa đáp hết 100%) — ${collapsedTickets.length}</div><div class="kds-collapsed-list">${rowsHtml}</div>`;
  }

  function render(opts = {}) {
    const { pendingQty, cookingQty, readyQty, tickets, collapsedTickets, stationCounts, dishes, readyItems } = collectCountersAndQueues();
    dom.statPending.textContent = String(pendingQty);
    dom.statCooking.textContent = String(cookingQty);
    dom.statReady.textContent = String(readyQty);

    renderStationBar(stationCounts);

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
      dom.empty.hidden = collapsedTickets.length > 0;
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

    renderCollapsedTickets(collapsedTickets);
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

  function applySettingsToKds(settings) {
    if (!settings || typeof settings !== 'object') return;
    if (settings.station_split_enabled !== undefined) {
      state.stationSplitEnabled = Number(settings.station_split_enabled) !== 0;
    }
    if (settings.kds_voice_enabled !== undefined) {
      state.voiceEnabled = Number(settings.kds_voice_enabled) !== 0;
    }
    if (typeof settings.kds_voice_wake_phrases === 'string' && settings.kds_voice_wake_phrases.trim()) {
      state.voiceWakePhrases = settings.kds_voice_wake_phrases
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
    if (settings.kds_voice_min_confidence !== undefined) {
      const mc = Number(settings.kds_voice_min_confidence);
      if (Number.isFinite(mc) && mc > 0 && mc <= 1) state.voiceMinConfidence = mc;
    }
    if (dom.voiceBtn) {
      dom.voiceBtn.hidden = !state.voiceEnabled;
    }
    if (!state.voiceEnabled && dom.voiceBar) {
      dom.voiceBar.hidden = true;
    }
  }

  async function loadStations() {
    try {
      const res = await HV.get('/api/stations');
      const list = Array.isArray(res?.stations) ? res.stations : Array.isArray(res?.items) ? res.items : [];
      if (list.length > 0) state.stations = list;
    } catch (_) {
      if (state.stations.length === 0) {
        state.stations = [
          { id: 'hot', name: 'Bếp nóng', short_name: 'Bếp nóng', color: '#dc2626', active: 1 },
          { id: 'drink', name: 'Khu nước (Drink)', short_name: 'Khu nước', color: '#2563eb', active: 1 },
          { id: 'cold', name: 'Khai vị', short_name: 'Khai vị', color: '#0f766e', active: 1 },
          { id: 'dessert', name: 'Tráng miệng', short_name: 'Tráng miệng', color: '#d97706', active: 1 },
        ];
      }
    }
  }

  async function loadOpenOrders() {
    try {
      const [boot, ordData, stData] = await Promise.all([
        HV.get('/api/bootstrap').catch(() => null),
        HV.get('/api/orders', { status: 'open' }),
        HV.get('/api/stations').catch(() => null),
      ]);
      if (boot && boot.serverTime) HV.syncServerTime(boot.serverTime);
      if (boot && boot.settings) applySettingsToKds(boot.settings);
      if (stData) {
        const list = Array.isArray(stData.stations) ? stData.stations : Array.isArray(stData.items) ? stData.items : [];
        if (list.length > 0) state.stations = list;
      } else if (state.stations.length === 0) {
        await loadStations();
      }
      state.ordersById.clear();
      const orders = (ordData && ordData.orders) || [];
      for (const ord of orders) upsertOrder(ord);
      if (dom.voiceBtn) dom.voiceBtn.hidden = !state.voiceEnabled;
      render();
    } catch (err) {
      HV.toast(err.message || 'Không thể tải danh sách phiếu bếp', 'error');
    }
  }

  async function handleSingleItemAction(itemId, act, _retried = false) {
    if (act === 'undo' || act === 'cancel') {
      if (HV.auth && typeof HV.auth.requireStepUp === 'function') {
        const staff = await HV.auth.requireStepUp({
          title: act === 'undo' ? 'Xác thực hoàn tác món Bếp' : 'Xác thực huỷ món',
          reason:
            act === 'undo'
              ? 'Hoàn tác món đã chuyển sang Hall yêu cầu quét thẻ QR nhân viên bếp để ghi nhật ký.'
              : 'Huỷ món yêu cầu quét thẻ QR nhân viên có quyền.',
          permission: act === 'undo' ? 'action:kitchen_bump' : 'action:pos_void_cancel',
        });
        if (!staff) return;
      }
    } else {
      const curStaff = HV.auth && typeof HV.auth.getStaff === 'function' ? HV.auth.getStaff() : null;
      if (curStaff && typeof HV.auth.can === 'function' && !HV.auth.can('action:kitchen_bump')) {
        HV.toast('Tài khoản của bạn chưa được cấp quyền thao tác ra món Bếp.', 'warn');
        return;
      }
    }
    const key = `item:${itemId}`;
    if (state.busyKeys.has(key)) return;
    state.busyKeys.add(key);
    const liEl =
      act === 'ready'
        ? document.querySelector(`.kds-item [data-item-id="${String(itemId).replace(/"/g, '')}"]`)?.closest('.kds-item')
        : null;
    if (liEl) liEl.classList.add('is-completing');
    let retryAfterStepUp = false;
    try {
      let body;
      if (act === 'cook') body = { status: 'cooking' };
      else if (act === 'ready') body = { status: 'ready_for_hall' };
      else if (act === 'undo') body = { undo: true };
      else if (act === 'cancel') body = { status: 'cancelled' };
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
      } else if (act === 'cancel') {
        HV.toast('Đã huỷ món', 'info');
      }
    } catch (err) {
      if (liEl) liEl.classList.remove('is-completing');
      if (!_retried && err && err.status === 401 && err.code === 'AUTH_REQUIRED' && HV.auth && typeof HV.auth.requireStepUp === 'function') {
        const staff = await HV.auth.requireStepUp({
          permission: act === 'cancel' ? 'action:pos_void_cancel' : 'action:kitchen_bump',
          reason: err.message || 'Thao tác này yêu cầu quét thẻ QR nhân viên bếp.',
        });
        if (staff) {
          retryAfterStepUp = true;
        }
      } else {
        HV.toast(err.message || 'Không thể cập nhật trạng thái món', 'error');
        await loadOpenOrders();
      }
    } finally {
      state.busyKeys.delete(key);
    }
    if (retryAfterStepUp) {
      return handleSingleItemAction(itemId, act, true);
    }
  }

  async function handleBatchAction(action, payload) {
    const curStaff = HV.auth && typeof HV.auth.getStaff === 'function' ? HV.auth.getStaff() : null;
    if (curStaff && typeof HV.auth.can === 'function' && !HV.auth.can('action:kitchen_bump')) {
      HV.toast('Tài khoản của bạn chưa được cấp quyền thao tác ra món Bếp.', 'warn');
      return;
    }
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
      return;
    }

    const stBtn = e.target.closest('[data-station]');
    if (stBtn) {
      state.stationFilter = stBtn.getAttribute('data-station') || 'all';
      state.page = 0;
      render({ animate: true });
      return;
    }

    const toggleCol = e.target.closest('[data-toggle-collapsed]');
    if (toggleCol) {
      const key = toggleCol.getAttribute('data-toggle-collapsed');
      if (key) {
        if (state.expandedCollapsedKeys.has(key)) state.expandedCollapsedKeys.delete(key);
        else state.expandedCollapsedKeys.add(key);
        render();
      }
    }
  });

  /* ---------------- Wave-7 Hands-Free Voice Bump Controller ---------------- */
  function setVoiceStatus(text, isListening = state.voiceListening) {
    if (dom.voiceStatus) dom.voiceStatus.textContent = text;
    if (dom.voiceBar) dom.voiceBar.classList.toggle('is-listening', Boolean(isListening));
    if (dom.voiceBtn) {
      dom.voiceBtn.classList.toggle('is-listening', Boolean(isListening));
      dom.voiceBtn.setAttribute('aria-pressed', String(Boolean(isListening)));
    }
  }

  function showVoiceUndo(itemId) {
    state.voiceLastItemId = itemId;
    if (state.voiceUndoTimer) clearTimeout(state.voiceUndoTimer);
    if (dom.voiceUndoBtn) dom.voiceUndoBtn.hidden = false;
    state.voiceUndoTimer = setTimeout(() => {
      state.voiceLastItemId = null;
      if (dom.voiceUndoBtn) dom.voiceUndoBtn.hidden = true;
    }, 5500);
  }

  async function processVoiceTranscript(transcript, confidence = 1) {
    if (HV.auth && typeof HV.auth.requireStepUp === 'function') {
      const staff = await HV.auth.requireStepUp({
        title: 'Xác thực Voice Bump Bếp',
        reason: 'Ra món bằng giọng nói được ghi nhật ký kiểm toán — vui lòng quét thẻ QR nhân viên bếp.',
        permission: 'action:kitchen_bump',
      });
      if (!staff) {
        setVoiceStatus('⚠ Cần quét thẻ nhân viên bếp (action:kitchen_bump) để gửi lệnh giọng nói.', false);
        return;
      }
    }
    const raw = String(transcript || '').trim();
    if (!raw) return;
    const parsedConf = Number(confidence);
    const safeConf = Number.isFinite(parsedConf) && parsedConf >= 0 ? Math.min(1, parsedConf) : 0;
    setVoiceStatus(`Đang xử lý: “${raw}”…`);
    try {
      const res = await HV.post('/api/kitchen/voice-bump', {
        transcript: raw,
        confidence: safeConf,
      });
      if (res && res.matched && res.item) {
        if (res.order) upsertOrder(res.order);
        else await loadOpenOrders();
        HV.playChime('ready');
        showVoiceUndo(res.item.id);
        setVoiceStatus(`✓ Đã ra món Bàn ${res.tableCode}: ${res.item.dish_name} (Độ khớp ${Math.round((res.score || 1) * 100)}%)`);
        HV.toast(`Voice Bump: Đã ra ${res.item.dish_name} (Bàn ${res.tableCode})`, 'success');
        render();
        return;
      }
      const reasonMap = {
        NO_WAKE_PHRASE: 'Chưa nghe câu mở đầu (VD: “đáp đồ bàn 5 phở bò”)',
        LOW_CONFIDENCE: 'Giọng nói chưa rõ (độ tin cậy thấp) — vui lòng nói lại',
        NO_TABLE: 'Chưa nhận diện được số bàn (VD: “bàn 5”)',
        NO_DISH_MATCH: `Không tìm thấy món khớp tại Bàn ${res?.tableCode || '—'}`,
        AMBIGUOUS: `Trùng nhiều món gần giống ở Bàn ${res?.tableCode || '—'} — vui lòng nói rõ hơn hoặc bấm tay`,
      };
      const reason = (res && res.reason) || 'NO_DISH_MATCH';
      setVoiceStatus(`⚠ ${reasonMap[reason] || reason}`);
      if (reason !== 'NO_WAKE_PHRASE') {
        HV.playChime('warn');
      }
    } catch (err) {
      // Strictly offline / network fallback only (never run on HTTP 4xx/401/403)
      if (err && err.status === 0 && window.HVVoice && typeof window.HVVoice.matchVoiceCommand === 'function') {
        const activeItems = [];
        for (const o of state.ordersById.values()) {
          if (!o || o.status !== 'open') continue;
          for (const it of o.items || []) {
            if (it && (it.status === 'pending' || it.status === 'cooking')) {
              activeItems.push(Object.assign({}, it, { table_code: o.table_code }));
            }
          }
        }
        const m = window.HVVoice.matchVoiceCommand(raw, {
          activeItems,
          wakePhrases: state.voiceWakePhrases,
          minConfidence: state.voiceMinConfidence,
          confidence: safeConf,
        });
        if (m && m.matched && m.item) {
          await handleSingleItemAction(m.item.id, 'ready');
          showVoiceUndo(m.item.id);
          setVoiceStatus(`✓ [Ngoại tuyến] Đã ra món Bàn ${m.tableCode}: ${m.item.dish_name}`);
          return;
        }
      }
      setVoiceStatus(`⚠ ${(err && err.message) || 'Không thể xử lý lệnh giọng nói'}`);
    }
  }

  let voiceRestartTimer = null;
  let voiceRapidRestarts = 0;
  let voiceLastStartAt = 0;

  function stopVoiceListening() {
    state.voiceListening = false;
    if (voiceRestartTimer) {
      clearTimeout(voiceRestartTimer);
      voiceRestartTimer = null;
    }
    voiceRapidRestarts = 0;
    if (state.voiceRecognition) {
      try { state.voiceRecognition.onend = null; state.voiceRecognition.stop(); } catch (_) {}
      state.voiceRecognition = null;
    }
    setVoiceStatus('Đã tạm dừng mic. Nhấn “Giọng nói” để nghe lại.', false);
  }

  function toggleVoiceListening() {
    if (state.voiceListening) {
      stopVoiceListening();
      if (dom.voiceBar) dom.voiceBar.hidden = true;
      return;
    }
    if (dom.voiceBar) dom.voiceBar.hidden = false;
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      setVoiceStatus(
        'Trình duyệt không hỗ trợ Web Speech — khuyên dùng Chrome/Edge hoặc gateway offline PhoWhisper + Silero VAD. Có thể nhập thử lệnh bên phải:',
        false
      );
      return;
    }
    try {
      const rec = new SpeechRec();
      rec.lang = 'vi-VN';
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (event) => {
        voiceRapidRestarts = 0;
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const r = event.results[i];
          const text = r && r[0] && r[0].transcript ? r[0].transcript : '';
          const rawConf = r && r[0] && typeof r[0].confidence === 'number' ? r[0].confidence : 0;
          const conf = Number.isFinite(rawConf) && rawConf >= 0 ? Math.min(1, rawConf) : 0;
          if (r.isFinal) {
            processVoiceTranscript(text, conf);
          } else if (text.trim()) {
            setVoiceStatus(`Đang nghe: “${text.trim()}”…`, true);
          }
        }
      };
      rec.onerror = (ev) => {
        if (ev && (ev.error === 'not-allowed' || ev.error === 'service-not-allowed')) {
          stopVoiceListening();
          setVoiceStatus('Micro bị từ chối quyền — hãy cho phép micro hoặc nhập thử lệnh bên phải.', false);
        }
      };
      rec.onend = () => {
        if (!state.voiceListening) return;
        const elapsed = Date.now() - voiceLastStartAt;
        if (elapsed < 500) voiceRapidRestarts += 1;
        else voiceRapidRestarts = 0;
        if (voiceRapidRestarts >= 5) {
          stopVoiceListening();
          setVoiceStatus('Micro ngắt liên tục — đã tự động tạm dừng để tránh quá tải. Kiểm tra micro hoặc nhập tay.', false);
          return;
        }
        const delay = Math.min(3000, 400 * Math.pow(1.5, voiceRapidRestarts));
        if (voiceRestartTimer) clearTimeout(voiceRestartTimer);
        voiceRestartTimer = setTimeout(() => {
          voiceRestartTimer = null;
          if (!state.voiceListening) return;
          try {
            voiceLastStartAt = Date.now();
            rec.start();
          } catch (_) {
            stopVoiceListening();
          }
        }, delay);
      };
      state.voiceRecognition = rec;
      state.voiceListening = true;
      voiceRapidRestarts = 0;
      voiceLastStartAt = Date.now();
      rec.start();
      setVoiceStatus('Đang nghe (vi-VN) — Nói: “Đáp đồ bàn 5 phở bò tái”', true);
    } catch (_) {
      setVoiceStatus('Không thể khởi động Micro. Có thể nhập thử lệnh bên phải.', false);
    }
  }

  dom.voiceBtn?.addEventListener('click', toggleVoiceListening);
  dom.voiceCloseBtn?.addEventListener('click', () => {
    stopVoiceListening();
    if (dom.voiceBar) dom.voiceBar.hidden = true;
  });
  dom.voiceTestBtn?.addEventListener('click', () => {
    const val = (dom.voiceTestInput && dom.voiceTestInput.value) || '';
    if (!val.trim()) return;
    processVoiceTranscript(val.trim(), 1);
    dom.voiceTestInput.value = '';
  });
  dom.voiceTestInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      dom.voiceTestBtn?.click();
    }
  });
  dom.voiceUndoBtn?.addEventListener('click', () => {
    const id = state.voiceLastItemId;
    if (!id) return;
    if (state.voiceUndoTimer) clearTimeout(state.voiceUndoTimer);
    state.voiceLastItemId = null;
    if (dom.voiceUndoBtn) dom.voiceUndoBtn.hidden = true;
    handleSingleItemAction(id, 'undo');
    setVoiceStatus('Đã hoàn tác món vừa ra bằng giọng nói.');
  });

  if (typeof window.__HV_REGISTER_DISPOSE__ === 'function') {
    window.__HV_REGISTER_DISPOSE__(() => {
      stopVoiceListening();
      if (state.voiceUndoTimer) clearTimeout(state.voiceUndoTimer);
    });
  }

  /* ---------------- Real-Time WebSocket Sync (Auth-Gated) ---------------- */
  syncSoundButton();
  if (HV.notifications && typeof HV.notifications.mountAudioControls === 'function') {
    HV.notifications.mountAudioControls(dom.soundBtn, { sampleKind: 'order' });
  }
  const onKdsPermUpdated = () => {
    if (HV.auth && typeof HV.auth.applyNavVisibility === 'function') HV.auth.applyNavVisibility();
    render();
  };
  window.addEventListener('hv:permissions-updated', onKdsPermUpdated);
  if (typeof window.__HV_REGISTER_DISPOSE__ === 'function') {
    window.__HV_REGISTER_DISPOSE__(() => window.removeEventListener('hv:permissions-updated', onKdsPermUpdated));
  }
  (async function bootKitchen() {
    if (HV.auth && typeof HV.auth.initDeferredOps === 'function') {
      await HV.auth.initDeferredOps({ screen: 'kitchen' }).catch(() => null);
    } else if (HV.auth && typeof HV.auth.me === 'function') {
      await HV.auth.me(true).catch(() => null);
      if (typeof HV.auth.applyNavVisibility === 'function') HV.auth.applyNavVisibility();
    }
    loadOpenOrders();
    HV.startTicker(updateLiveSlaTimers, 1000);

    HV.connectWS({
      screen: 'kitchen',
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
        'item:ready'(payload) {
          if (payload && payload.order) {
            upsertOrder(payload.order);
            render();
          } else {
            loadOpenOrders();
          }
        },
        'stations:updated'(payload) {
          if (payload && Array.isArray(payload.stations)) {
            state.stations = payload.stations;
            render();
          } else {
            loadStations().then(() => render());
          }
        },
        'settings:updated'(payload) {
          if (payload && payload.settings) {
            applySettingsToKds(payload.settings);
            render();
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
