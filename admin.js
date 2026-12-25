/* ==========================================================================
   Hương Việt — Admin Dashboard Controller (/admin, /quan-tri)
   Tabs: Bàn & Mã QR · Thực đơn & Tồn kho · Doanh thu & Báo cáo (.xlsx)
   ========================================================================== */
(function () {
  'use strict';

  const HV = window.HVClient;
  const QR = window.HVQR;
  const esc = HV.escapeHtml;

  const DEFAULT_IMAGE_OPTIONS = [
    ['pho_bo', 'Phở bò tái (pho_bo)'],
    ['menu/pho-chin', 'Phở bò chín (menu/pho-chin)'],
    ['menu/pho-ga', 'Phở gà ta (menu/pho-ga)'],
    ['menu/pho-cuon', 'Phở cuốn (menu/pho-cuon)'],
    ['menu/pho-xao', 'Phở xào bò (menu/pho-xao)'],
    ['bun_cha', 'Bún chả Hà Nội (bun_cha)'],
    ['menu/bun-bo-hue', 'Bún bò Huế (menu/bun-bo-hue)'],
    ['menu/bun-rieu', 'Bún riêu cua (menu/bun-rieu)'],
    ['menu/bun-thit-nuong', 'Bún thịt nướng (menu/bun-thit-nuong)'],
    ['menu/bun-dau', 'Bún đậu mắm tôm (menu/bun-dau)'],
    ['com_tam', 'Cơm tấm sườn bì trứng (com_tam)'],
    ['menu/com-ga', 'Cơm gà Hội An (menu/com-ga)'],
    ['menu/com-nieu', 'Cơm niêu cá kho tộ (menu/com-nieu)'],
    ['menu/com-chien', 'Cơm chiên Dương Châu (menu/com-chien)'],
    ['banh_mi', 'Bánh mì thịt nướng (banh_mi)'],
    ['menu/banh-mi-chao', 'Bánh mì chảo (menu/banh-mi-chao)'],
    ['menu/banh-xeo', 'Bánh xèo miền Tây (menu/banh-xeo)'],
    ['menu/banh-cuon', 'Bánh cuốn Thanh Trì (menu/banh-cuon)'],
    ['goi_cuon', 'Gỏi cuốn tôm thịt (goi_cuon)'],
    ['menu/cha-gio', 'Chả giò (menu/cha-gio)'],
    ['menu/goi-ngo-sen', 'Gỏi ngó sen tôm thịt (menu/goi-ngo-sen)'],
    ['menu/nem-lui', 'Nem lụi Huế (menu/nem-lui)'],
    ['menu/bo-la-lot', 'Bò lá lốt (menu/bo-la-lot)'],
    ['menu/cha-ca', 'Chả cá Lã Vọng (menu/cha-ca)'],
    ['menu/muc-nuong', 'Mực nướng sa tế (menu/muc-nuong)'],
    ['menu/oc-len', 'Ốc len xào dừa (menu/oc-len)'],
    ['menu/cf-sua-da', 'Cà phê sữa đá (menu/cf-sua-da)'],
    ['menu/cf-trung', 'Cà phê trứng (menu/cf-trung)'],
    ['menu/tra-chanh', 'Trà chanh (menu/tra-chanh)'],
    ['menu/nuoc-mia', 'Nước mía tắc (menu/nuoc-mia)'],
    ['menu/che-ba-mau', 'Chè ba màu (menu/che-ba-mau)'],
    ['menu/che-khuc-bach', 'Chè khúc bạch (menu/che-khuc-bach)'],
    ['menu/banh-flan', 'Bánh flan caramel (menu/banh-flan)'],
    ['menu/sua-chua-nep', 'Sữa chua nếp cẩm (menu/sua-chua-nep)'],
  ];

  const state = {
    activeTab: 'revenue',
    businessDate: '',
    settings: {},
    network: {
      port: 8080,
      detectedLanIps: [],
      effectiveQrBaseUrl: window.location.origin,
    },
    tables: [],
    tableZone: 'all',
    tableSearch: '',
    menu: [],
    menuTab: 'all',
    stockFilter: 'all',
    menuSearch: '',
    revPeriod: 'day',
    revDate: '',
    revMonth: '',
    revYear: '',
    revFrom: '',
    revTo: '',
    invoiceSearch: '',
    revenueReport: null,
    activeInvoiceDetail: null,
    confirmAction: null,
    lastPrintJob: 'batch_qr',
  };

  function $(id) {
    return document.getElementById(id);
  }

  function isAvail(val) {
    return val === true || val === 1 || val === '1';
  }

  function openDialog(dlg) {
    if (!dlg) return;
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute('open', '');
    }
  }

  function closeDialog(dlg) {
    if (!dlg) return;
    if (typeof dlg.close === 'function') {
      if (dlg.open) dlg.close();
    } else {
      dlg.removeAttribute('open');
    }
  }

  /* ========================================================================
     1. TOP-LEVEL ARIA TABS
     ======================================================================== */
  function switchTab(tabName) {
    const valid = ['tables', 'menu', 'revenue'];
    const target = valid.includes(tabName) ? tabName : 'tables';
    state.activeTab = target;

    const btns = document.querySelectorAll('.admin-tab[role="tab"]');
    for (const btn of btns) {
      const isMatch = btn.dataset.tab === target;
      btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
      btn.classList.toggle('is-active', isMatch);
    }

    const panelMap = {
      tables: $('panel-tables'),
      menu: $('panel-menu'),
      revenue: $('panel-revenue'),
    };
    for (const [key, panel] of Object.entries(panelMap)) {
      if (panel) panel.hidden = key !== target;
    }

    const activePanel = panelMap[target];
    if (activePanel && HV.animateEnter) {
      HV.animateEnter(
        target === 'tables'
          ? '.adm-qr-card'
          : target === 'revenue'
          ? '.adm-kpi-card'
          : '.adm-mini-stat',
        { root: activePanel, stagger: 28, duration: 290, max: 18 }
      );
    }

    if (target === 'revenue') {
      loadRevenueReport({ silent: true });
    }
  }

  /* ========================================================================
     2. NETWORK / BASE URL & OFFLINE ISO QR SYSTEM (TAB 1)
     ======================================================================== */
  function getEffectiveBaseUrl() {
    const configured = String(state.settings?.qr_base_url || '').trim().replace(/\/+$/, '');
    if (configured) return configured;
    const fromNet = String(state.network?.effectiveQrBaseUrl || '').trim().replace(/\/+$/, '');
    if (fromNet) return fromNet;
    return String(window.location.origin || 'http://localhost:8080').replace(/\/+$/, '');
  }

  function isLocalhostOrigin(urlStr) {
    const s = String(urlStr || '').trim();
    return /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(s);
  }

  function buildTableQrUrl(tableCode) {
    return `${getEffectiveBaseUrl()}/order?ban=${encodeURIComponent(String(tableCode))}`;
  }

  function renderNetworkConfig() {
    const effective = getEffectiveBaseUrl();
    const input = $('qr-base-url');
    if (input && document.activeElement !== input) {
      input.value = state.settings?.qr_base_url || effective;
    }

    const warnEl = $('localhost-warning');
    if (warnEl) {
      const rawConfigured = String(state.settings?.qr_base_url || '').trim();
      const showWarn = isLocalhostOrigin(rawConfigured || effective);
      warnEl.hidden = !showWarn;
    }

    const chipsWrap = $('lan-ip-chips');
    if (chipsWrap) {
      const port = Number(state.network?.port) || Number(window.location.port) || 8080;
      const ips = Array.isArray(state.network?.detectedLanIps) ? state.network.detectedLanIps : [];
      const candidates = [];
      const seen = new Set();

      for (const ip of ips) {
        const u = `http://${ip}:${port}`;
        if (!seen.has(u)) {
          seen.add(u);
          candidates.push({ url: u, label: `Wi-Fi LAN: ${u}` });
        }
      }

      const curOrigin = String(window.location.origin || '').replace(/\/+$/, '');
      if (curOrigin && /^https?:\/\//i.test(curOrigin) && !seen.has(curOrigin)) {
        seen.add(curOrigin);
        candidates.push({ url: curOrigin, label: `Trình duyệt hiện tại: ${curOrigin}` });
      }

      if (candidates.length === 0) {
        chipsWrap.innerHTML = `<span class="adm-muted-sm">Nhập địa chỉ IPv4 LAN của máy chủ (ví dụ http://192.168.1.10:${port})</span>`;
      } else {
        chipsWrap.innerHTML = candidates
          .map((c) => {
            const active = c.url === effective;
            return `<button type="button" class="hv-chip ${active ? 'is-active' : ''}" data-lan-url="${esc(c.url)}">${esc(c.label)}</button>`;
          })
          .join('');
      }
    }
  }

  async function saveBaseUrl(rawUrl) {
    const cleaned = String(rawUrl ?? '').trim().replace(/\/+$/, '');
    try {
      const res = await HV.put('/api/settings', { qr_base_url: cleaned });
      if (res.settings) state.settings = res.settings;
      if (res.network) state.network = res.network;
      renderNetworkConfig();
      renderTablesGrid();
      if (state.lastPrintJob === 'batch_qr') {
        populatePrintQrSheet(state.tables, false);
      }
      HV.toast('Đã lưu địa chỉ máy chủ Base URL cho mã QR', 'success');
    } catch (err) {
      HV.toast(err.message || 'Không thể lưu cấu hình Base URL', 'error');
    }
  }

  function compareTables(a, b) {
    const sa = Number(a.sort_order) || 0;
    const sb = Number(b.sort_order) || 0;
    if (sa !== sb) return sa - sb;
    return String(a.code).localeCompare(String(b.code), 'vi', { numeric: true });
  }

  function renderTablesGrid() {
    const grid = $('adm-qr-grid');
    if (!grid) return;

    const sorted = [...state.tables].sort(compareTables);
    const occupiedCount = sorted.filter(
      (t) => t.status === 'occupied' || t.status === 'payment_requested' || t.active_order_id != null
    ).length;

    if ($('adm-tbl-total')) $('adm-tbl-total').textContent = String(sorted.length);
    if ($('adm-tbl-occupied')) $('adm-tbl-occupied').textContent = String(occupiedCount);

    const qFold = HV.fold(state.tableSearch);
    const filtered = sorted.filter((t) => {
      if (state.tableZone !== 'all' && t.zone !== state.tableZone) return false;
      if (qFold) {
        const hay = HV.fold(`${t.code} ${t.name || ''} ${t.zone || ''} ban ${t.code}`);
        if (!hay.includes(qFold)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="hv-card hv-empty" style="grid-column:1/-1;padding:32px;text-align:center;">Không tìm thấy bàn phù hợp bộ lọc.</div>`;
      return;
    }

    grid.innerHTML = filtered
      .map((t) => {
        const codeStr = String(t.code);
        const defaultName = `Bàn ${codeStr}`;
        const customName =
          t.name && t.name.trim() && t.name.trim() !== defaultName ? t.name.trim() : '';
        const statusKey = t.status || 'empty';
        const statusLabel = HV.TABLE_STATUS_LABELS[statusKey] || 'Trống';
        const qrUrl = buildTableQrUrl(codeStr);
        const svgMarkup = QR.toSVG(qrUrl, {
          ecc: 'Q',
          margin: 4,
          size: 196,
          dark: '#000000',
          light: '#ffffff',
        });

        return `
          <article class="adm-qr-card hv-card" data-code="${esc(codeStr)}" data-table-id="${t.id}">
            <div class="adm-qr-card-top">
              <div class="adm-qr-title-group">
                <span class="adm-qr-code-tag">Bàn ${esc(codeStr)}</span>
                ${customName ? `<strong class="adm-qr-custom-name">${esc(customName)}</strong>` : ''}
              </div>
              <span class="adm-status-pill st-${esc(statusKey)}">${esc(statusLabel)}</span>
            </div>
            <div class="adm-qr-meta">${esc(t.zone)} · <span class="hv-num">${Number(t.seats) || 4}</span> ghế</div>
            <div class="adm-qr-svg-box">${svgMarkup}</div>
            <code class="adm-qr-url">${esc(qrUrl)}</code>
            <div class="adm-qr-actions">
              <button type="button" class="hv-btn hv-btn-sm hv-btn-gold" data-act="download-png" data-id="${t.id}">Tải ảnh QR</button>
              <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="print-one" data-id="${t.id}">In QR</button>
              <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="edit-table" data-id="${t.id}">Sửa</button>
              <button type="button" class="adm-more-btn" data-act="more-table" data-id="${t.id}" aria-label="Tuỳ chọn khác cho Bàn ${esc(codeStr)}">${HV.morphIcon ? HV.morphIcon('more', { size: 16 }) : '⋯'}</button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function populatePrintQrSheet(tablesList, isSingle) {
    const printArea = $('admin-print-area');
    if (!printArea) return;

    const list = [...tablesList].sort(compareTables);
    const restName = state.settings?.restaurant_name || 'NHÀ HÀNG HƯƠNG VIỆT';
    const baseUrl = getEffectiveBaseUrl();
    const svgPx = isSingle ? 240 : 168;

    const cardsHtml = list
      .map((t) => {
        const codeStr = String(t.code);
        const defaultName = `Bàn ${codeStr}`;
        const customName =
          t.name && t.name.trim() && t.name.trim() !== defaultName ? ` · ${t.name.trim()}` : '';
        const qrUrl = buildTableQrUrl(codeStr);
        const svgMarkup = QR.toSVG(qrUrl, {
          ecc: 'Q',
          margin: 4,
          size: svgPx,
          dark: '#000000',
          light: '#ffffff',
        });

        return `
          <article class="print-qr-card" data-code="${esc(codeStr)}">
            <div class="print-qr-brand">${esc(restName)}</div>
            <div class="print-qr-table">Bàn ${esc(codeStr)}${esc(customName)}</div>
            <div class="print-qr-meta">${esc(t.zone)} · ${Number(t.seats) || 4} ghế</div>
            <div class="print-qr-svg">${svgMarkup}</div>
            <div class="print-qr-hint">Quét mã QR để xem thực đơn &amp; gọi món</div>
            <div class="print-qr-url">${esc(qrUrl)}</div>
          </article>
        `;
      })
      .join('');

    printArea.innerHTML = `
      <div class="print-sheet-header">
        <h1>${esc(restName)} — BẢNG MÃ QR GỌI MÓN TẠI BÀN</h1>
        <p>Máy chủ: ${esc(baseUrl)} · Tổng cộng: ${list.length} bàn</p>
      </div>
      <div class="print-qr-grid ${isSingle ? 'is-single' : ''}">${cardsHtml}</div>
    `;
  }

  function downloadTableQrPng(table) {
    if (!table) return;
    const codeStr = String(table.code);
    const qrUrl = buildTableQrUrl(codeStr);
    const matrixObj = QR.encode(qrUrl, { ecc: 'Q' });
    const restName = (state.settings?.restaurant_name || 'NHÀ HÀNG HƯƠNG VIỆT').toUpperCase();

    const W = 600;
    const H = 720;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    // Crisp pure white background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    // Outer & inner decorative frame
    ctx.strokeStyle = '#171110';
    ctx.lineWidth = 6;
    ctx.strokeRect(18, 18, W - 36, H - 36);

    ctx.strokeStyle = '#c8963e';
    ctx.lineWidth = 2;
    ctx.strokeRect(28, 28, W - 56, H - 56);

    // Brand header
    ctx.fillStyle = '#8b2f23';
    ctx.textAlign = 'center';
    ctx.font = '700 22px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.fillText(restName, W / 2, 74);

    // Table title
    const defaultName = `Bàn ${codeStr}`;
    const displayTitle =
      table.name && table.name.trim() && table.name.trim() !== defaultName
        ? `BÀN ${codeStr} — ${table.name.trim()}`
        : `BÀN ${codeStr}`;
    ctx.fillStyle = '#111111';
    ctx.font = '800 34px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.fillText(displayTitle, W / 2, 118);

    ctx.fillStyle = '#444444';
    ctx.font = '500 19px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.fillText(`${table.zone} · ${Number(table.seats) || 4} ghế`, W / 2, 148);

    // Crisp integer-scaled QR matrix with >= 4-module white quiet zone
    const quiet = 4;
    const totalMods = matrixObj.size + quiet * 2;
    const modPx = Math.max(6, Math.floor(420 / totalMods));
    const qrBoxPx = modPx * totalMods;
    const ox = Math.floor((W - qrBoxPx) / 2);
    const oy = 172;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ox, oy, qrBoxPx, qrBoxPx);

    ctx.fillStyle = '#000000';
    for (let r = 0; r < matrixObj.size; r++) {
      const row = matrixObj.modules[r];
      const py = oy + (r + quiet) * modPx;
      for (let c = 0; c < matrixObj.size; c++) {
        if (row[c]) {
          const px = ox + (c + quiet) * modPx;
          ctx.fillRect(px, py, modPx, modPx);
        }
      }
    }

    // Scan CTA & URL footer
    const footerY = Math.max(oy + qrBoxPx + 34, 624);
    ctx.fillStyle = '#111111';
    ctx.font = '700 20px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.fillText('Quét mã QR để xem thực đơn & gọi món tại bàn', W / 2, footerY);

    ctx.fillStyle = '#555555';
    ctx.font = '400 14px monospace';
    const shownUrl = qrUrl.length > 58 ? qrUrl.slice(0, 55) + '...' : qrUrl;
    ctx.fillText(shownUrl, W / 2, footerY + 28);

    const safeFileCode = codeStr.replace(/[^a-zA-Z0-9_-]+/g, '-');
    const filename = `QR-Ban-${safeFileCode}.png`;

    cv.toBlob((blob) => {
      if (!blob) return;
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
    }, 'image/png');
  }

  function openTableDialog(table = null) {
    const dlg = $('dlg-table');
    if (!dlg) return;
    state.editingTable = table || null;
    $('dlg-table-title').textContent = table ? `Chỉnh sửa Bàn ${table.code}` : 'Thêm bàn mới';
    $('tbl-edit-id').value = table ? String(table.id) : '';
    $('tbl-code').value = table ? String(table.code) : '';
    $('tbl-name').value = table ? String(table.name || '') : '';
    $('tbl-zone').value = table && table.zone ? table.zone : 'Sân vườn';
    $('tbl-seats').value = table ? String(Number(table.seats) || 4) : '4';
    const dz = $('tbl-danger-zone');
    if (dz) dz.hidden = !table;
    openDialog(dlg);
    setTimeout(() => $('tbl-code')?.focus(), 30);
  }

  async function submitTableForm(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    const editId = $('tbl-edit-id').value.trim();
    const code = $('tbl-code').value.trim();
    const name = $('tbl-name').value.trim();
    const zone = $('tbl-zone').value;
    const seats = Number($('tbl-seats').value);

    const payload = { code, zone, seats };
    if (name) payload.name = name;

    try {
      if (editId) {
        await HV.patch(`/api/admin/tables/${encodeURIComponent(editId)}`, payload);
        HV.toast(`Đã cập nhật Bàn ${code}`, 'success');
      } else {
        await HV.post('/api/admin/tables', payload);
        HV.toast(`Đã thêm Bàn ${code} mới`, 'success');
      }
      closeDialog($('dlg-table'));
      await refreshTables();
    } catch (err) {
      HV.toast(err.message || 'Không thể lưu thông tin bàn', 'error');
    }
  }

  function promptDeleteTable(table) {
    if (!table) return;
    openConfirmDialog({
      title: 'Xác nhận xoá bàn',
      entityName: `Bàn ${table.code} (${table.zone})`,
      message: 'Bàn sẽ bị xoá khỏi sơ đồ nhà hàng và mã QR của bàn sẽ ngừng hoạt động. Bàn đang có khách chưa thanh toán sẽ được bảo vệ không cho xoá.',
      onConfirm: async () => {
        try {
          await HV.del(`/api/admin/tables/${encodeURIComponent(table.id)}`);
          HV.toast(`Đã xoá Bàn ${table.code}`, 'success');
          await refreshTables();
        } catch (err) {
          HV.toast(err.message || `Không thể xoá Bàn ${table.code}`, 'error');
        }
      },
    });
  }

  async function refreshTables() {
    const res = await HV.get('/api/tables');
    if (Array.isArray(res.tables)) {
      state.tables = res.tables;
      renderTablesGrid();
      if (state.lastPrintJob === 'batch_qr') {
        populatePrintQrSheet(state.tables, false);
      }
    }
  }

  /* ========================================================================
     3. MENU STOCK SWITCHES & DISH CRUD (TAB 2)
     ======================================================================== */
  function syncDishImageStudioPreview() {
    const customUrl = ($('dish-image-url')?.value || '').trim();
    const key = $('dish-image-key')?.value || 'pho_bo';
    const preview = $('dish-img-preview');
    const badge = $('dish-img-source-badge');
    const thumbs = $('dish-image-thumbs');
    if (preview) {
      preview.src = customUrl && HV.isSafeImageUrl(customUrl) ? customUrl : HV.imgSrc(key);
    }
    if (badge) {
      if (customUrl && customUrl.startsWith('data:')) badge.textContent = 'Ảnh tải lên';
      else if (customUrl) badge.textContent = 'Ảnh từ URL';
      else badge.textContent = 'Ảnh thư viện';
    }
    if (thumbs) {
      for (const btn of thumbs.querySelectorAll('.adm-thumb-pick')) {
        btn.classList.toggle('is-selected', !customUrl && btn.dataset.key === key);
      }
    }
  }

  function resizeImageFileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type || !file.type.startsWith('image/')) {
        reject(new Error('Vui lòng chọn tệp hình ảnh hợp lệ (JPG, PNG, WebP)'));
        return;
      }
      if (/svg/i.test(file.type)) {
        reject(new Error('Không hỗ trợ định dạng SVG vì lý do bảo mật'));
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Không thể đọc tệp ảnh'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Không thể giải mã hình ảnh'));
        img.onload = () => {
          const maxDim = 800;
          let w = img.naturalWidth || img.width;
          let h = img.naturalHeight || img.height;
          if (w > maxDim || h > maxDim) {
            const ratio = Math.min(maxDim / w, maxDim / h);
            w = Math.max(1, Math.round(w * ratio));
            h = Math.max(1, Math.round(h * ratio));
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);

          let out = '';
          try {
            out = canvas.toDataURL('image/webp', 0.8);
            if (!out.startsWith('data:image/webp')) {
              out = canvas.toDataURL('image/jpeg', 0.82);
            }
          } catch (_) {
            out = canvas.toDataURL('image/jpeg', 0.82);
          }
          if (out.length > 480000) {
            out = canvas.toDataURL('image/jpeg', 0.68);
          }
          if (out.length > 1200000) {
            reject(new Error('Ảnh sau khi nén vẫn quá lớn, vui lòng chọn ảnh nhỏ hơn'));
            return;
          }
          resolve(out);
        };
        img.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
  }

  function populateImageKeySelect(selectedKey = 'pho_bo') {
    const sel = $('dish-image-key');
    if (!sel) return;

    const map = new Map(DEFAULT_IMAGE_OPTIONS);
    for (const d of state.menu) {
      if (d.image_key && !map.has(d.image_key)) {
        map.set(d.image_key, `${d.name} (${d.image_key})`);
      }
    }

    sel.innerHTML = Array.from(map.entries())
      .map(([k, label]) => `<option value="${esc(k)}">${esc(label)}</option>`)
      .join('');
    sel.value = map.has(selectedKey) ? selectedKey : 'pho_bo';

    const thumbs = $('dish-image-thumbs');
    if (thumbs) {
      thumbs.innerHTML = Array.from(map.entries())
        .map(([k, label]) => `<button type="button" class="adm-thumb-pick" data-key="${esc(k)}" title="${esc(label)}"><img src="${esc(HV.imgSrc(k))}" alt="${esc(label)}" loading="lazy"></button>`)
        .join('');
    }
  }

  function notifyCatalogChanged() {
    try {
      window.dispatchEvent(new CustomEvent('hv:menu-updated'));
    } catch (_) {}
  }

  function renderMenuTable() {
    const tbody = $('adm-menu-tbody');
    if (!tbody) return;

    const activeItems = state.menu.filter((d) => d.active === undefined || Boolean(d.active));
    const availCount = activeItems.filter((d) => isAvail(d.available)).length;
    const soldOutCount = activeItems.length - availCount;

    if ($('adm-menu-total')) $('adm-menu-total').textContent = String(activeItems.length);
    if ($('adm-menu-avail')) $('adm-menu-avail').textContent = String(availCount);
    if ($('adm-menu-soldout')) $('adm-menu-soldout').textContent = String(soldOutCount);

    const qFold = HV.fold(state.menuSearch);
    const filtered = activeItems.filter((d) => {
      if (state.menuTab !== 'all' && d.tab !== state.menuTab) return false;
      const avail = isAvail(d.available);
      if (state.stockFilter === 'avail' && !avail) return false;
      if (state.stockFilter === 'soldout' && avail) return false;
      if (qFold) {
        const hay = HV.fold(`${d.name} ${d.cat || ''} ${d.tab || ''} ${d.id || ''}`);
        if (!hay.includes(qFold)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:28px;" class="hv-muted">Không có món ăn nào khớp bộ lọc tìm kiếm.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((d) => {
        const avail = isAvail(d.available);
        const imgUrl = HV.dishImageSrc ? HV.dishImageSrc(d) : HV.imgSrc(d.image_key);
        return `
          <tr data-id="${esc(d.id)}" data-available="${avail ? '1' : '0'}" class="${avail ? '' : 'is-sold-out'}">
            <td>
              <div class="adm-dish-cell">
                <img class="adm-dish-thumb" src="${esc(imgUrl)}" alt="${esc(d.name)}" width="46" height="46" loading="lazy">
                <div class="adm-dish-info">
                  <strong>${esc(d.name)}</strong>
                  ${d.description ? `<small>${esc(d.description)}</small>` : ''}
                </div>
              </div>
            </td>
            <td>
              <div>${esc(d.tab)}</div>
              <small class="adm-muted-sm">${esc(d.cat)}</small>
            </td>
            <td>${esc(d.portion || '1 phần')}</td>
            <td class="is-num"><strong class="hv-num">${esc(HV.vnd(d.price))}</strong></td>
            <td>
              <button
                type="button"
                role="switch"
                aria-checked="${avail ? 'true' : 'false'}"
                data-available="${avail ? '1' : '0'}"
                data-act="toggle-stock"
                data-id="${esc(d.id)}"
                class="adm-stock-switch"
              >${avail ? 'Còn hàng' : 'Hết món'}</button>
            </td>
            <td class="is-end">
              <div class="adm-row-actions">
                <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="edit-dish" data-id="${esc(d.id)}">Sửa / Ảnh</button>
                <button type="button" class="adm-more-btn" data-act="more-dish" data-id="${esc(d.id)}" aria-label="Tuỳ chọn khác cho ${esc(d.name)}">${HV.morphIcon ? HV.morphIcon('more', { size: 16 }) : '⋯'}</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  async function toggleDishStock(dishId) {
    const dish = state.menu.find((d) => d.id === dishId);
    if (!dish) return;
    const nextAvail = isAvail(dish.available) ? 0 : 1;
    try {
      const res = await HV.patch(`/api/admin/menu/${encodeURIComponent(dish.id)}`, {
        available: nextAvail,
      });
      if (Array.isArray(res.items)) {
        state.menu = res.items;
      } else if (res.item) {
        dish.available = res.item.available;
      } else {
        dish.available = nextAvail;
      }
      renderMenuTable();
      notifyCatalogChanged();
      HV.toast(
        nextAvail
          ? `Đã mở bán lại "${dish.name}" (Còn hàng)`
          : `Đã báo hết "${dish.name}" (Hết món)`,
        'info'
      );
    } catch (err) {
      HV.toast(err.message || 'Không thể cập nhật trạng thái món', 'error');
    }
  }

  async function resetAllStock() {
    try {
      const res = await HV.post('/api/admin/menu/reset-stock', { available: 1 });
      if (Array.isArray(res.items)) {
        state.menu = res.items;
      } else {
        await refreshMenu();
      }
      renderMenuTable();
      notifyCatalogChanged();
      HV.toast('Đã đặt lại tất cả món sang trạng thái Còn hàng', 'success');
    } catch (err) {
      HV.toast(err.message || 'Không thể đặt lại tồn kho', 'error');
    }
  }

  function openDishDialog(dish = null) {
    const dlg = $('dlg-dish');
    if (!dlg) return;
    state.editingDish = dish || null;
    populateImageKeySelect(dish ? dish.image_key : 'menu/che-khuc-bach');
    $('dlg-dish-title').textContent = dish ? `Chỉnh sửa món: ${dish.name}` : 'Thêm món mới';
    $('dish-edit-id').value = dish ? String(dish.id) : '';
    $('dish-name').value = dish ? String(dish.name) : '';
    $('dish-tab').value = dish && dish.tab ? dish.tab : 'Phở & Bún';
    $('dish-cat').value = dish && dish.cat ? dish.cat : 'Đặc sản';
    $('dish-portion').value = dish && dish.portion ? dish.portion : '1 phần';
    $('dish-price').value = dish ? String(Number(dish.price) || '') : '';
    $('dish-description').value = dish ? String(dish.description || '') : '';
    const existingUrl = dish && dish.image_url ? String(dish.image_url).trim() : '';
    $('dish-image-url').value = existingUrl;
    if ($('dish-image-url-input')) {
      $('dish-image-url-input').value = existingUrl && !existingUrl.startsWith('data:') ? existingUrl : '';
    }
    if ($('dish-image-file')) $('dish-image-file').value = '';
    if ($('dish-img-hint')) {
      $('dish-img-hint').textContent = existingUrl.startsWith('data:')
        ? `Đang dùng ảnh tải lên (${Math.round(existingUrl.length / 1024)} KB). Chọn ảnh mới để thay thế.`
        : 'Tự động nén về ≤ 800px (WebP/JPEG) khi tải ảnh lên.';
    }
    const dz = $('dish-danger-zone');
    if (dz) dz.hidden = !dish;
    syncDishImageStudioPreview();
    openDialog(dlg);
    setTimeout(() => $('dish-name')?.focus(), 30);
  }

  async function submitDishForm(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    const editId = $('dish-edit-id').value.trim();
    const rawCustomUrl = ($('dish-image-url')?.value || '').trim();
    const typedUrl = ($('dish-image-url-input')?.value || '').trim();
    let finalImageUrl = null;
    if (typedUrl) {
      if (!HV.isSafeImageUrl(typedUrl)) {
        HV.toast('URL ảnh không hợp lệ (chỉ hỗ trợ https://, http:// hoặc /images/...)', 'error');
        return;
      }
      finalImageUrl = typedUrl;
    } else if (rawCustomUrl) {
      finalImageUrl = rawCustomUrl;
    }

    const payload = {
      name: $('dish-name').value.trim(),
      tab: $('dish-tab').value,
      cat: $('dish-cat').value.trim() || 'Đặc sản',
      portion: $('dish-portion').value.trim() || '1 phần',
      price: Number($('dish-price').value),
      image_key: $('dish-image-key').value || 'pho_bo',
      image_url: finalImageUrl,
      description: $('dish-description').value.trim(),
    };

    try {
      if (editId) {
        await HV.patch(`/api/admin/menu/${encodeURIComponent(editId)}`, payload);
        HV.toast(`Đã cập nhật món "${payload.name}"`, 'success');
      } else {
        await HV.post('/api/admin/menu', payload);
        HV.toast(`Đã thêm món mới "${payload.name}"`, 'success');
      }
      closeDialog($('dlg-dish'));
      await refreshMenu();
      notifyCatalogChanged();
    } catch (err) {
      HV.toast(err.message || 'Không thể lưu món ăn', 'error');
    }
  }

  async function restoreDish(dishId, dishName) {
    try {
      await HV.patch(`/api/admin/menu/${encodeURIComponent(dishId)}`, { active: 1 });
      await refreshMenu();
      notifyCatalogChanged();
      HV.toast(`Đã khôi phục món "${dishName}"`, 'success');
    } catch (err) {
      HV.toast(err.message || 'Không thể khôi phục món', 'error');
    }
  }

  function promptDeleteDish(dish) {
    if (!dish) return;
    openConfirmDialog({
      title: 'Xác nhận xoá món ăn',
      entityName: dish.name,
      message: `Món "${dish.name}" sẽ bị gỡ khỏi thực đơn bán hàng. Lịch sử các hoá đơn cũ vẫn được giữ nguyên. Nếu chỉ tạm hết nguyên liệu, hãy chọn "Tạm ẩn (Hết hàng)".`,
      onHideInstead: async () => {
        try {
          await HV.patch(`/api/admin/menu/${encodeURIComponent(dish.id)}`, { available: 0 });
          await refreshMenu();
          notifyCatalogChanged();
          HV.toast(`Đã tạm ẩn "${dish.name}" (Hết món)`, 'info');
        } catch (err) {
          HV.toast(err.message || 'Không thể tạm ẩn món', 'error');
        }
      },
      onConfirm: async () => {
        try {
          await HV.del(`/api/admin/menu/${encodeURIComponent(dish.id)}`);
          await refreshMenu();
          notifyCatalogChanged();
          HV.toast(`Đã xoá món "${dish.name}" khỏi thực đơn`, {
            type: 'warn',
            duration: 8000,
            action: {
              label: 'Hoàn tác',
              onClick: () => restoreDish(dish.id, dish.name),
            },
          });
        } catch (err) {
          HV.toast(err.message || 'Không thể xoá món ăn', 'error');
        }
      },
    });
  }

  async function refreshMenu() {
    const res = await HV.get('/api/menu');
    if (Array.isArray(res.items)) {
      state.menu = res.items;
      renderMenuTable();
    }
  }

  /* ========================================================================
     4. REVENUE ANALYTICS, SVG CHART, INVOICES & .XLSX EXPORT (TAB 3)
     ======================================================================== */
  function initRevenuePickers(bDate) {
    const today = bDate || new Date().toISOString().slice(0, 10);
    state.businessDate = today;
    state.revDate = today;
    state.revMonth = today.slice(0, 7);
    state.revYear = today.slice(0, 4);
    state.revFrom = `${today.slice(0, 7)}-01`;
    state.revTo = today;

    if ($('adm-business-date')) $('adm-business-date').textContent = `Ngày KD: ${today}`;
    if ($('rev-date-input')) $('rev-date-input').value = state.revDate;
    if ($('rev-month-input')) $('rev-month-input').value = state.revMonth;
    if ($('rev-year-input')) $('rev-year-input').value = state.revYear;
    if ($('rev-from-input')) $('rev-from-input').value = state.revFrom;
    if ($('rev-to-input')) $('rev-to-input').value = state.revTo;
    syncRevenuePeriodPickerVisibility();
  }

  function syncRevenuePeriodPickerVisibility() {
    const p = state.revPeriod;
    if ($('wrap-rev-day')) $('wrap-rev-day').hidden = p !== 'day';
    if ($('wrap-rev-month')) $('wrap-rev-month').hidden = p !== 'month';
    if ($('wrap-rev-year')) $('wrap-rev-year').hidden = p !== 'year';
    if ($('wrap-rev-custom')) $('wrap-rev-custom').hidden = p !== 'custom';

    const chips = document.querySelectorAll('#rev-period-chips [data-period]');
    for (const c of chips) {
      const active = c.dataset.period === p;
      c.classList.toggle('is-active', active);
      c.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  function buildRevenueQueryParams() {
    const p = state.revPeriod;
    const params = { period: p };
    if (p === 'day' && state.revDate) params.date = state.revDate;
    else if (p === 'month' && state.revMonth) params.month = state.revMonth;
    else if (p === 'year' && state.revYear) params.year = state.revYear;
    else if (p === 'custom') {
      if (state.revFrom) params.from = state.revFrom;
      if (state.revTo) params.to = state.revTo;
    }
    return params;
  }

  let revReqSeq = 0;

  async function loadRevenueReport(opts = {}) {
    const seq = ++revReqSeq;
    try {
      const params = buildRevenueQueryParams();
      const rep = await HV.get('/api/admin/revenue', params);
      if (seq !== revReqSeq) return;
      state.revenueReport = rep;
      renderRevenueReport();
    } catch (err) {
      if (seq !== revReqSeq) return;
      if (!opts.silent) {
        HV.toast(err.message || 'Không thể tải báo cáo doanh thu', 'error');
      }
    }
  }

  function formatCompactVnd(val) {
    const n = Number(val) || 0;
    if (n >= 1000000) return `${(n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 1)}tr`;
    if (n >= 1000) return `${Math.round(n / 1000)}k`;
    return String(n);
  }

  function renderRevenueSvgChart(series) {
    const svg = $('rev-svg-chart');
    if (!svg) return;

    const pts = Array.isArray(series) ? series : [];
    const W = 880;
    const H = 260;
    const padL = 64;
    const padR = 20;
    const padT = 26;
    const padB = 42;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const maxRev = Math.max(100000, ...pts.map((p) => Number(p.revenue) || 0));

    // Horizontal grid lines (4 steps)
    const gridLines = [];
    for (let i = 0; i <= 4; i++) {
      const ratio = i / 4;
      const y = Math.round(padT + plotH * (1 - ratio));
      const val = Math.round(maxRev * ratio);
      gridLines.push(
        `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${i === 0 ? '#cbd5e1' : '#e2e8f0'}" stroke-dasharray="${i === 0 ? '' : '4 4'}"/>` +
          `<text x="${padL - 8}" y="${y + 4}" text-anchor="end" fill="#64748b" font-size="11">${esc(formatCompactVnd(val))}</text>`
      );
    }

    if (pts.length === 0) {
      svg.innerHTML =
        gridLines.join('') +
        `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="#64748b" font-size="13">Chưa có dữ liệu doanh thu trong kỳ này</text>`;
      return;
    }

    const slotW = plotW / pts.length;
    const barW = Math.max(6, Math.min(38, Math.floor(slotW * 0.62)));
    const labelStep = pts.length > 20 ? 2 : 1;
    const lastIdx = pts.length - 1;

    const bars = pts.map((pt, idx) => {
      const rev = Number(pt.revenue) || 0;
      const h = rev > 0 ? Math.max(4, Math.round((rev / maxRev) * plotH)) : 2;
      const x = Math.round(padL + idx * slotW + (slotW - barW) / 2);
      const y = padT + plotH - h;
      const cx = Math.round(padL + idx * slotW + slotW / 2);
      const fill = rev > 0 ? 'url(#hvRevGrad)' : '#e2e8f0';
      const tooCloseToEnd = labelStep > 1 && idx !== lastIdx && lastIdx - idx < labelStep;
      const showLabel = (idx % labelStep === 0 && !tooCloseToEnd) || idx === lastIdx;
      const valTag =
        rev > 0 && pts.length <= 16
          ? `<text x="${cx}" y="${Math.max(14, y - 6)}" text-anchor="middle" fill="#0f766e" font-size="10.5" font-weight="700">${esc(formatCompactVnd(rev))}</text>`
          : '';
      const xLabel = showLabel
        ? `<text x="${cx}" y="${H - 14}" text-anchor="middle" fill="#475569" font-size="10.5">${esc(pt.label || '')}</text>`
        : '';
      return (
        `<g>` +
        `<title>${esc(`${pt.label}: ${HV.vnd(rev)} (${pt.orders || 0} đơn)`)}</title>` +
        `<rect class="adm-chart-bar" data-bar-label="${esc(pt.label || '')}" data-bar-rev="${rev}" data-bar-orders="${pt.orders || 0}" x="${x}" y="${y}" width="${barW}" height="${h}" rx="4" fill="${fill}"/>` +
        valTag +
        xLabel +
        `</g>`
      );
    });

    svg.innerHTML = `
      <defs>
        <linearGradient id="hvRevGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#0f766e"/>
          <stop offset="100%" stop-color="#14b8a6"/>
        </linearGradient>
      </defs>
      ${gridLines.join('')}
      ${bars.join('')}
    `;
  }

  function renderRevenueReport() {
    const rep = state.revenueReport;
    if (!rep) return;

    const kpis = rep.kpis || {};
    if ($('rev-range-label')) {
      $('rev-range-label').textContent = rep.range?.label
        ? `Kỳ báo cáo: ${rep.range.label} (${rep.range.from} → ${rep.range.to})`
        : `Từ ${rep.range?.from || ''} đến ${rep.range?.to || ''}`;
    }

    if ($('kpi-revenue')) $('kpi-revenue').textContent = HV.vnd(kpis.revenue || 0);
    if ($('kpi-invoices')) $('kpi-invoices').textContent = HV.vndNumber(kpis.invoiceCount || 0);
    if ($('kpi-aov')) $('kpi-aov').textContent = HV.vnd(kpis.avgOrderValue || 0);
    if ($('kpi-items')) $('kpi-items').textContent = HV.vndNumber(kpis.itemsSold || 0);
    if ($('kpi-discount')) $('kpi-discount').textContent = HV.vnd(kpis.discountTotal || 0);
    if ($('kpi-tax-service')) {
      $('kpi-tax-service').textContent = HV.vnd(kpis.taxAndServiceTotal || 0);
    }

    renderRevenueSvgChart(rep.series || []);

    // Top Dishes
    const topBody = $('rev-top-dishes-tbody');
    if (topBody) {
      const top = (rep.topDishes || []).slice(0, 15);
      if (top.length === 0) {
        topBody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:20px;" class="hv-muted">Chưa có món bán ra trong kỳ.</td></tr>`;
      } else {
        topBody.innerHTML = top
          .map(
            (d, idx) => `
            <tr>
              <td class="hv-num">${idx + 1}</td>
              <td>
                <strong>${esc(d.dish_name)}</strong>
                ${d.cat ? `<div class="adm-muted-sm">${esc(d.cat)}</div>` : ''}
              </td>
              <td class="is-num hv-num">${HV.vndNumber(d.qty)}</td>
              <td class="is-num hv-num"><strong>${esc(HV.vnd(d.revenue))}</strong></td>
              <td class="is-num hv-num">${Number(d.sharePercent || 0).toFixed(1)}%</td>
            </tr>
          `
          )
          .join('');
      }
    }

    // Payment Breakdown
    const pmList = $('rev-payment-list');
    if (pmList) {
      const pms = Array.isArray(rep.paymentBreakdown) ? rep.paymentBreakdown : [];
      pmList.innerHTML = pms
        .map((pm) => {
          const pct = Math.max(0, Math.min(100, Number(pm.sharePercent) || 0));
          const label = pm.label || HV.PAYMENT_LABELS[pm.method] || pm.method;
          return `
            <div class="adm-pm-row" data-method="${esc(pm.method)}">
              <div class="adm-pm-top">
                <span class="adm-pm-name">${esc(label)}</span>
                <strong class="hv-num">${esc(HV.vnd(pm.revenue || 0))}</strong>
              </div>
              <div class="adm-pm-top">
                <span class="adm-pm-meta"><span class="hv-num">${Number(pm.count) || 0}</span> hoá đơn</span>
                <span class="adm-pm-meta hv-num">${pct.toFixed(1)}%</span>
              </div>
              <div class="adm-pm-bar"><i style="width:${pct}%"></i></div>
            </div>
          `;
        })
        .join('');
    }

    renderInvoicesTable();
  }

  function renderInvoicesTable() {
    const tbody = $('rev-invoices-tbody');
    if (!tbody) return;
    const allInvoices = Array.isArray(state.revenueReport?.invoices)
      ? state.revenueReport.invoices
      : [];

    const qFold = HV.fold(state.invoiceSearch);
    const filtered = qFold
      ? allInvoices.filter((inv) => {
          const pmLabel = HV.PAYMENT_LABELS[inv.payment_method] || inv.payment_method || '';
          const tblLabel = inv.table_code ? `Bàn ${inv.table_code} ${inv.table_name || ''}` : 'Mang về';
          const hay = HV.fold(
            `${inv.invoice_code} ${tblLabel} ${inv.zone || ''} ${inv.cashier_name || ''} ${pmLabel}`
          );
          return hay.includes(qFold);
        })
      : allInvoices;

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;" class="hv-muted">Không có hoá đơn nào khớp điều kiện lọc.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((inv) => {
        const tableDisplay = inv.table_code
          ? `Bàn ${inv.table_code}${inv.zone ? ` · ${inv.zone}` : ''}`
          : 'Đơn mang về';
        const pmLabel = HV.PAYMENT_LABELS[inv.payment_method] || inv.payment_method || 'Tiền mặt';
        return `
          <tr data-invoice-code="${esc(inv.invoice_code)}" data-invoice-id="${inv.id}">
            <td><strong class="hv-num">${esc(inv.invoice_code)}</strong></td>
            <td class="hv-num">${esc(HV.formatDateTime(inv.paid_at))}</td>
            <td>${esc(tableDisplay)}</td>
            <td class="is-num hv-num">${Number(inv.item_count) || 0}</td>
            <td>${esc(pmLabel)}</td>
            <td class="is-num hv-num"><strong>${esc(HV.vnd(inv.grand_total))}</strong></td>
            <td class="is-end">
              <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="view-invoice" data-id="${inv.id}">
                Xem / In lại
              </button>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function exportRevenueXlsx() {
    const params = buildRevenueQueryParams();
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') sp.append(k, String(v));
    }
    const url = `/api/admin/revenue/export.xlsx?${sp.toString()}`;
    const a = document.createElement('a');
    a.href = url;
    a.setAttribute('download', '');
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function buildReceiptPaperHtml(inv) {
    const restName = state.settings?.restaurant_name || 'NHÀ HÀNG HƯƠNG VIỆT';
    const restAddr = state.settings?.restaurant_address || 'Phố Cổ, Hoàn Kiếm, Hà Nội';
    const restPhone = state.settings?.restaurant_phone || '024 3825 8888';
    const tblText = inv.table_code
      ? `Bàn ${inv.table_code}${inv.zone ? ` (${inv.zone})` : ''}`
      : 'Khách mua mang về';
    const pmLabel = HV.PAYMENT_LABELS[inv.payment_method] || inv.payment_method || 'Tiền mặt';
    const items = Array.isArray(inv.items) ? inv.items : [];

    const rowsHtml = items
      .map(
        (it) => `
        <tr>
          <td>${esc(it.dish_name)}</td>
          <td class="r-num">${Number(it.qty) || 1}</td>
          <td class="r-num">${esc(HV.vnd(it.unit_price))}</td>
          <td class="r-num">${esc(HV.vnd(it.line_total ?? Number(it.unit_price) * Number(it.qty)))}</td>
        </tr>
      `
      )
      .join('');

    return `
      <article class="adm-receipt-paper" data-print="receipt">
        <h3>${esc(restName)}</h3>
        <div class="adm-receipt-sub">
          ${esc(restAddr)} · ĐT: ${esc(restPhone)}<br>
          <strong>PHIẾU THANH TOÁN (BẢN LƯU)</strong>
        </div>
        <div class="adm-receipt-meta">
          <div><span>Mã HĐ:</span><strong>${esc(inv.invoice_code)}</strong></div>
          <div><span>Thời gian:</span><span>${esc(HV.formatDateTime(inv.paid_at))}</span></div>
          <div><span>Phục vụ tại:</span><span>${esc(tblText)}</span></div>
          <div><span>Hình thức TT:</span><span>${esc(pmLabel)}</span></div>
          ${inv.cashier_name ? `<div><span>Thu ngân:</span><span>${esc(inv.cashier_name)}</span></div>` : ''}
        </div>
        <table class="adm-receipt-items">
          <thead>
            <tr>
              <th>Món</th>
              <th class="r-num">SL</th>
              <th class="r-num">Đ.Giá</th>
              <th class="r-num">T.Tiền</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div class="adm-receipt-totals">
          <div><span>Tạm tính:</span><span>${esc(HV.vnd(inv.subtotal))}</span></div>
          ${
            Number(inv.discount_amount) > 0
              ? `<div><span>Giảm giá:</span><span>-${esc(HV.vnd(inv.discount_amount))}</span></div>`
              : ''
          }
          ${
            Number(inv.service_amount) > 0
              ? `<div><span>Phí phục vụ (${Number(inv.service_rate || 0)}%):</span><span>+${esc(HV.vnd(inv.service_amount))}</span></div>`
              : ''
          }
          ${
            Number(inv.vat_amount) > 0
              ? `<div><span>Thuế VAT (${Number(inv.vat_rate || 0)}%):</span><span>+${esc(HV.vnd(inv.vat_amount))}</span></div>`
              : ''
          }
          <div class="adm-receipt-grand">
            <span>TỔNG THANH TOÁN:</span>
            <span>${esc(HV.vnd(inv.grand_total))}</span>
          </div>
          ${
            inv.payment_method === 'cash' && Number(inv.cash_tendered) > 0
              ? `<div><span>Khách đưa:</span><span>${esc(HV.vnd(inv.cash_tendered))}</span></div>
                 <div><span>Tiền thừa:</span><span>${esc(HV.vnd(inv.change_due || 0))}</span></div>`
              : ''
          }
        </div>
      </article>
    `;
  }

  async function openInvoiceDetail(invoiceId) {
    try {
      const res = await HV.get(`/api/invoices/${encodeURIComponent(invoiceId)}`);
      const inv = res.invoice || res;
      state.activeInvoiceDetail = inv;
      const html = buildReceiptPaperHtml(inv);
      if ($('dlg-adm-receipt-title')) {
        $('dlg-adm-receipt-title').textContent = `Chi tiết hoá đơn ${inv.invoice_code}`;
      }
      if ($('adm-receipt-preview')) $('adm-receipt-preview').innerHTML = html;
      if ($('admin-print-area')) {
        $('admin-print-area').innerHTML = `<div class="print-receipt-wrap">${html}</div>`;
        state.lastPrintJob = 'receipt';
      }
      openDialog($('dlg-adm-receipt'));
    } catch (err) {
      HV.toast(err.message || 'Không thể tải chi tiết hoá đơn', 'error');
    }
  }

  /* ========================================================================
     5. CONFIRMATION DIALOG HELPER
     ======================================================================== */
  function openConfirmDialog({ title, entityName, message, onConfirm, onHideInstead }) {
    const dlg = $('dlg-confirm');
    if (!dlg) return;
    const titleSpan = $('dlg-confirm-title')?.querySelector('span') || $('dlg-confirm-title');
    if (titleSpan) titleSpan.textContent = title || 'Xác nhận xoá';
    if ($('dlg-confirm-entity')) {
      $('dlg-confirm-entity').textContent = entityName || '';
      $('dlg-confirm-entity').hidden = !entityName;
    }
    $('dlg-confirm-msg').textContent = message || 'Bạn có chắc chắn muốn tiếp tục?';

    const chk = $('confirm-safety-chk');
    const okBtn = $('btn-confirm-ok');
    if (chk) chk.checked = false;
    if (okBtn) okBtn.disabled = true;

    const hideBtn = $('btn-confirm-hide');
    state.confirmHideAction = typeof onHideInstead === 'function' ? onHideInstead : null;
    if (hideBtn) hideBtn.hidden = !state.confirmHideAction;

    state.confirmAction = onConfirm;
    openDialog(dlg);
  }

  function closeMoreMenu() {
    const menu = $('adm-more-menu');
    if (menu) {
      menu.hidden = true;
      menu.innerHTML = '';
    }
  }

  function openMoreMenu(anchorBtn, items) {
    const menu = $('adm-more-menu');
    if (!menu || !anchorBtn) return;
    menu.innerHTML = items
      .map(
        (it, idx) =>
          `<button type="button" class="adm-more-item${it.danger ? ' is-danger' : ''}" data-more-idx="${idx}">${it.icon || ''}<span>${esc(it.label)}</span></button>`
      )
      .join('');
    menu.hidden = false;

    const rect = anchorBtn.getBoundingClientRect();
    const mw = menu.offsetWidth || 196;
    const mh = menu.offsetHeight || 110;
    const left = Math.max(8, Math.min(window.innerWidth - mw - 8, rect.right - mw));
    const top =
      rect.bottom + mh + 8 > window.innerHeight ? Math.max(8, rect.top - mh - 6) : rect.bottom + 4;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    menu.onclick = (ev) => {
      const btn = ev.target.closest('[data-more-idx]');
      if (!btn) return;
      const hit = items[Number(btn.getAttribute('data-more-idx'))];
      closeMoreMenu();
      if (hit && typeof hit.onClick === 'function') hit.onClick();
    };
  }

  /* ========================================================================
     6. EVENT WIRING & LIVE WEBSOCKET SYNC
     ======================================================================== */
  function bindEvents() {
    // Top-level ARIA tabs + Left/Right keyboard support
    const tabList = document.querySelector('.adm-tabs[role="tablist"]');
    if (tabList) {
      tabList.addEventListener('click', (e) => {
        const btn = e.target.closest('.admin-tab[data-tab]');
        if (btn) switchTab(btn.dataset.tab);
      });
      tabList.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        const tabs = [...tabList.querySelectorAll('.admin-tab[role="tab"]')];
        const idx = tabs.indexOf(document.activeElement);
        if (idx < 0) return;
        e.preventDefault();
        const nextIdx =
          e.key === 'ArrowRight' ? (idx + 1) % tabs.length : (idx - 1 + tabs.length) % tabs.length;
        tabs[nextIdx].focus();
        switchTab(tabs[nextIdx].dataset.tab);
      });
    }

    const admScopeRoot =
      ($('panel-tables') && ($('panel-tables').closest('.hv-scr-admin') || $('panel-tables').closest('.adm-page'))) ||
      document;

    // Close dialog buttons
    admScopeRoot.addEventListener('click', (e) => {
      const closeBtn = e.target.closest('[data-close-dialog]');
      if (closeBtn) {
        const dlgId = closeBtn.getAttribute('data-close-dialog');
        closeDialog($(dlgId) || closeBtn.closest('dialog'));
      }
    });

    // Interactive hover/tap tooltip on Revenue SVG Chart
    const chartSvg = $('rev-svg-chart');
    const chartTip = $('rev-chart-tooltip');
    if (chartSvg && chartTip) {
      const showTip = (target) => {
        const bar = target && target.closest && target.closest('.adm-chart-bar');
        if (!bar) {
          chartTip.hidden = true;
          return;
        }
        const lbl = bar.getAttribute('data-bar-label') || '';
        const rev = Number(bar.getAttribute('data-bar-rev')) || 0;
        const orders = Number(bar.getAttribute('data-bar-orders')) || 0;
        chartTip.innerHTML = `<strong>${esc(HV.vnd(rev))}</strong> · ${esc(lbl)} (${orders} đơn)`;
        chartTip.hidden = false;
      };
      chartSvg.addEventListener('pointerover', (e) => showTip(e.target));
      chartSvg.addEventListener('click', (e) => showTip(e.target));
      chartSvg.addEventListener('pointerleave', () => {
        chartTip.hidden = true;
      });
    }

    // Dismiss overflow menu on outside click
    admScopeRoot.addEventListener('click', (e) => {
      if (!e.target.closest('#adm-more-menu') && !e.target.closest('.adm-more-btn')) {
        closeMoreMenu();
      }
    });

    // 2-step delete confirmation safety checkbox & safe alternative
    $('confirm-safety-chk')?.addEventListener('change', (e) => {
      if ($('btn-confirm-ok')) $('btn-confirm-ok').disabled = !e.target.checked;
    });

    $('btn-confirm-hide')?.addEventListener('click', async () => {
      const fn = state.confirmHideAction;
      state.confirmHideAction = null;
      state.confirmAction = null;
      closeDialog($('dlg-confirm'));
      if (typeof fn === 'function') await fn();
    });

    // Confirm modal OK (gated behind checkbox)
    $('btn-confirm-ok')?.addEventListener('click', async () => {
      if ($('confirm-safety-chk') && !$('confirm-safety-chk').checked) return;
      const fn = state.confirmAction;
      state.confirmAction = null;
      state.confirmHideAction = null;
      closeDialog($('dlg-confirm'));
      if (typeof fn === 'function') await fn();
    });

    // Danger zone buttons inside Edit modals
    $('btn-tbl-delete-inside')?.addEventListener('click', () => {
      const t = state.editingTable;
      closeDialog($('dlg-table'));
      if (t) promptDeleteTable(t);
    });

    $('btn-dish-delete-inside')?.addEventListener('click', () => {
      const d = state.editingDish;
      closeDialog($('dlg-dish'));
      if (d) promptDeleteDish(d);
    });

    // Dish Photo Studio interactions
    $('dish-image-file')?.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        if ($('dish-img-hint')) $('dish-img-hint').textContent = 'Đang nén ảnh…';
        const dataUrl = await resizeImageFileToDataUrl(file);
        if ($('dish-image-url')) $('dish-image-url').value = dataUrl;
        if ($('dish-image-url-input')) $('dish-image-url-input').value = '';
        if ($('dish-img-hint')) {
          $('dish-img-hint').textContent = `Đã sẵn sàng tải lên (${Math.round(dataUrl.length / 1024)} KB). Nhấn "Lưu món" để áp dụng.`;
        }
        syncDishImageStudioPreview();
      } catch (err) {
        if ($('dish-img-hint')) $('dish-img-hint').textContent = err.message || 'Không thể xử lý ảnh';
        HV.toast(err.message || 'Không thể xử lý tệp ảnh', 'error');
      }
    });

    $('dish-image-url-input')?.addEventListener('input', (e) => {
      const val = (e.target.value || '').trim();
      if ($('dish-image-url')) {
        $('dish-image-url').value = val && HV.isSafeImageUrl(val) ? val : '';
      }
      syncDishImageStudioPreview();
    });

    $('dish-image-key')?.addEventListener('change', () => {
      if ($('dish-image-url')) $('dish-image-url').value = '';
      if ($('dish-image-url-input')) $('dish-image-url-input').value = '';
      syncDishImageStudioPreview();
    });

    $('dish-image-thumbs')?.addEventListener('click', (e) => {
      const pick = e.target.closest('.adm-thumb-pick[data-key]');
      if (!pick) return;
      const key = pick.getAttribute('data-key');
      if ($('dish-image-key')) $('dish-image-key').value = key;
      if ($('dish-image-url')) $('dish-image-url').value = '';
      if ($('dish-image-url-input')) $('dish-image-url-input').value = '';
      if ($('dish-image-file')) $('dish-image-file').value = '';
      syncDishImageStudioPreview();
    });

    $('btn-dish-img-reset')?.addEventListener('click', () => {
      if ($('dish-image-url')) $('dish-image-url').value = '';
      if ($('dish-image-url-input')) $('dish-image-url-input').value = '';
      if ($('dish-image-file')) $('dish-image-file').value = '';
      if ($('dish-img-hint')) $('dish-img-hint').textContent = 'Đã đặt lại về ảnh thư viện mặc định.';
      syncDishImageStudioPreview();
    });

    // Tab: Base URL save & LAN chips
    $('form-base-url')?.addEventListener('submit', (e) => {
      e.preventDefault();
      saveBaseUrl($('qr-base-url')?.value || '');
    });
    $('btn-save-base-url')?.addEventListener('click', () => {
      saveBaseUrl($('qr-base-url')?.value || '');
    });

    $('lan-ip-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-lan-url]');
      if (!chip) return;
      const url = chip.getAttribute('data-lan-url');
      if ($('qr-base-url')) $('qr-base-url').value = url;
      saveBaseUrl(url);
    });

    $('btn-add-table')?.addEventListener('click', () => openTableDialog(null));
    $('form-table')?.addEventListener('submit', submitTableForm);
    $('btn-submit-table')?.addEventListener('click', () => {
      const form = $('form-table');
      if (form && typeof form.reportValidity === 'function' && !form.reportValidity()) return;
      submitTableForm(null);
    });

    $('btn-print-all-qr')?.addEventListener('click', () => {
      state.lastPrintJob = 'batch_qr';
      populatePrintQrSheet(state.tables, false);
      window.print();
    });

    $('adm-table-zone-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-zone]');
      if (!chip) return;
      state.tableZone = chip.dataset.zone;
      for (const b of document.querySelectorAll('#adm-table-zone-chips [data-zone]')) {
        const on = b === chip;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      renderTablesGrid();
    });

    $('adm-table-search')?.addEventListener('input', (e) => {
      state.tableSearch = e.target.value;
      renderTablesGrid();
    });

    $('adm-qr-grid')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const id = Number(btn.dataset.id);
      const table = state.tables.find((t) => Number(t.id) === id);
      if (!table) return;

      const act = btn.dataset.act;
      if (act === 'download-png') {
        downloadTableQrPng(table);
      } else if (act === 'print-one') {
        state.lastPrintJob = 'single_qr';
        populatePrintQrSheet([table], true);
        window.print();
      } else if (act === 'edit-table') {
        openTableDialog(table);
      } else if (act === 'delete-table') {
        promptDeleteTable(table);
      } else if (act === 'more-table') {
        openMoreMenu(btn, [
          { label: 'Sửa thông tin bàn', icon: HV.morphIcon ? HV.morphIcon('edit', { size: 14 }) : '', onClick: () => openTableDialog(table) },
          { label: 'In mã QR bàn này', icon: HV.morphIcon ? HV.morphIcon('printer', { size: 14 }) : '', onClick: () => { state.lastPrintJob = 'single_qr'; populatePrintQrSheet([table], true); window.print(); } },
          { label: 'Xoá bàn…', danger: true, icon: HV.morphIcon ? HV.morphIcon('trash', { size: 14 }) : '', onClick: () => promptDeleteTable(table) },
        ]);
      }
    });

    // Tab: Menu filters, stock toggles & Dish CRUD
    $('btn-reset-stock')?.addEventListener('click', resetAllStock);
    $('btn-add-dish')?.addEventListener('click', () => openDishDialog(null));
    $('form-dish')?.addEventListener('submit', submitDishForm);
    $('btn-submit-dish')?.addEventListener('click', () => {
      const form = $('form-dish');
      if (form && typeof form.reportValidity === 'function' && !form.reportValidity()) return;
      submitDishForm(null);
    });

    $('adm-menu-search')?.addEventListener('input', (e) => {
      state.menuSearch = e.target.value;
      renderMenuTable();
    });

    $('adm-menu-tab-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-menu-tab]');
      if (!chip) return;
      state.menuTab = chip.getAttribute('data-menu-tab');
      for (const b of document.querySelectorAll('#adm-menu-tab-chips [data-menu-tab]')) {
        const on = b === chip;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      renderMenuTable();
    });

    $('adm-stock-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-stock]');
      if (!chip) return;
      state.stockFilter = chip.getAttribute('data-stock');
      for (const b of document.querySelectorAll('#adm-stock-chips [data-stock]')) {
        const on = b === chip;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      renderMenuTable();
    });

    $('adm-menu-tbody')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const dishId = btn.getAttribute('data-id');
      const dish = state.menu.find((d) => d.id === dishId);
      if (!dish) return;

      const act = btn.getAttribute('data-act');
      if (act === 'toggle-stock') {
        toggleDishStock(dishId);
      } else if (act === 'edit-dish') {
        openDishDialog(dish);
      } else if (act === 'delete-dish') {
        promptDeleteDish(dish);
      } else if (act === 'more-dish') {
        const avail = isAvail(dish.available);
        openMoreMenu(btn, [
          { label: 'Sửa / Đổi ảnh món', icon: HV.morphIcon ? HV.morphIcon('image', { size: 14 }) : '', onClick: () => openDishDialog(dish) },
          { label: avail ? 'Tạm ẩn (Hết hàng)' : 'Mở bán lại (Còn hàng)', icon: HV.morphIcon ? HV.morphIcon('eyeOff', { size: 14 }) : '', onClick: () => toggleDishStock(dishId) },
          { label: 'Xoá món khỏi menu…', danger: true, icon: HV.morphIcon ? HV.morphIcon('trash', { size: 14 }) : '', onClick: () => promptDeleteDish(dish) },
        ]);
      }
    });

    // Tab 3: Revenue controls, Excel export & Invoice reprint
    $('rev-period-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-period]');
      if (!chip) return;
      state.revPeriod = chip.dataset.period;
      syncRevenuePeriodPickerVisibility();
      loadRevenueReport();
    });

    $('rev-date-input')?.addEventListener('change', (e) => {
      state.revDate = e.target.value;
      loadRevenueReport();
    });
    $('rev-month-input')?.addEventListener('change', (e) => {
      state.revMonth = e.target.value;
      loadRevenueReport();
    });
    $('rev-year-input')?.addEventListener('change', (e) => {
      state.revYear = e.target.value;
      loadRevenueReport();
    });
    $('rev-from-input')?.addEventListener('change', (e) => {
      state.revFrom = e.target.value;
      loadRevenueReport();
    });
    $('rev-to-input')?.addEventListener('change', (e) => {
      state.revTo = e.target.value;
      loadRevenueReport();
    });

    $('btn-export-xlsx')?.addEventListener('click', exportRevenueXlsx);

    $('adm-inv-search')?.addEventListener('input', (e) => {
      state.invoiceSearch = e.target.value;
      renderInvoicesTable();
    });

    $('rev-invoices-tbody')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act="view-invoice"]');
      if (btn) {
        openInvoiceDetail(btn.getAttribute('data-id'));
        return;
      }
      const tr = e.target.closest('tr[data-invoice-id]');
      if (tr) {
        openInvoiceDetail(tr.getAttribute('data-invoice-id'));
      }
    });

    $('btn-reprint-invoice')?.addEventListener('click', () => {
      if (state.activeInvoiceDetail && $('admin-print-area')) {
        $('admin-print-area').innerHTML = `<div class="print-receipt-wrap">${buildReceiptPaperHtml(state.activeInvoiceDetail)}</div>`;
        state.lastPrintJob = 'receipt';
      }
      window.print();
    });
  }

  function setupWebSocket() {
    const ws = HV.connectWS();

    ws.on('tables:updated', (payload) => {
      if (payload && Array.isArray(payload.tables)) {
        state.tables = payload.tables;
        renderTablesGrid();
        if (state.lastPrintJob === 'batch_qr') {
          populatePrintQrSheet(state.tables, false);
        }
      } else {
        refreshTables().catch(() => {});
      }
    });

    ws.on('order:created', () => refreshTables().catch(() => {}));
    ws.on('order:updated', () => refreshTables().catch(() => {}));

    ws.on('menu:updated', (payload) => {
      if (payload && Array.isArray(payload.items)) {
        state.menu = payload.items;
        renderMenuTable();
      } else {
        refreshMenu().catch(() => {});
      }
    });

    ws.on('settings:updated', (payload) => {
      if (payload?.settings) state.settings = payload.settings;
      if (payload?.network) state.network = payload.network;
      renderNetworkConfig();
      renderTablesGrid();
      if (state.lastPrintJob === 'batch_qr') {
        populatePrintQrSheet(state.tables, false);
      }
    });

    ws.on('invoice:paid', () => {
      refreshTables().catch(() => {});
      loadRevenueReport({ silent: true });
    });
  }

  async function init() {
    bindEvents();

    // Check URL hash or query param for initial tab (?tab=menu | ?tab=revenue)
    try {
      const sp = new URLSearchParams(window.location.search);
      const qTab = sp.get('tab');
      if (qTab && ['tables', 'menu', 'revenue'].includes(qTab)) {
        switchTab(qTab);
      }
    } catch (_) {}

    try {
      const boot = await HV.get('/api/bootstrap');
      state.settings = boot.settings || {};
      state.network = boot.network || state.network;
      state.tables = Array.isArray(boot.tables) ? boot.tables : [];
      state.menu = Array.isArray(boot.menu) ? boot.menu : [];

      initRevenuePickers(boot.businessDate);
      renderNetworkConfig();
      renderTablesGrid();
      populatePrintQrSheet(state.tables, false);
      renderMenuTable();

      await loadRevenueReport({ silent: true });
    } catch (err) {
      HV.toast(err.message || 'Không thể kết nối máy chủ Quản trị', 'error');
    }

    setupWebSocket();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
