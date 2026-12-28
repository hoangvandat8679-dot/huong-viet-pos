/* ==========================================================================
   Hương Việt — Admin Back-Office Console Controller (/admin, /quan-tri)
   9 Modules · 4 Sidebar Groups · Daylight Slate · Offline VietQR + Excel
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

  const BANK_BINS = {
    VCB: { name: 'Vietcombank', bin: '970436' },
    MB: { name: 'MB Bank', bin: '970422' },
    TCB: { name: 'Techcombank', bin: '970407' },
    ACB: { name: 'ACB', bin: '970416' },
    BIDV: { name: 'BIDV', bin: '970418' },
    CTG: { name: 'VietinBank', bin: '970415' },
    VPB: { name: 'VPBank', bin: '970432' },
    TPB: { name: 'TPBank', bin: '970423' },
  };

  const ROLE_LABELS = {
    owner: 'Chủ quán',
    manager: 'Quản lý',
    cashier: 'Thu ngân',
    chef: 'Bếp trưởng',
    kitchen: 'Bếp',
    hall: 'Phục vụ',
  };

  const ADMIN_TAB_PERM_MAP = Object.freeze({
    revenue: 'admin:reports',
    invoices: 'admin:invoices',
    menu: 'admin:menu',
    inventory: 'admin:inventory',
    crm: 'admin:crm',
    staff: 'admin:staff',
    promos: 'admin:promos',
    features: 'admin:features',
    tables: 'admin:tables',
    settings: 'admin:settings',
  });

  const SHIFT_LABELS = {
    morning: 'Ca sáng',
    afternoon: 'Ca chiều',
    evening: 'Ca tối',
    full: 'Ca full',
  };

  const TIER_LABELS = {
    regular: 'Thường',
    silver: 'Bạc',
    gold: 'Vàng',
    vip: 'VIP',
  };

  const RESV_STATUS_LABELS = {
    confirmed: 'Chờ nhận bàn',
    checked_in: 'Đã xếp bàn',
    completed: 'Hoàn tất',
    cancelled: 'Đã hủy',
  };

  const INV_LOG_LABELS = {
    import: 'Nhập kho',
    usage: 'Xuất bếp',
    waste: 'Hủy hao hụt',
    adjust: 'Kiểm kê',
  };

  const ALL_TABS = [
    'revenue',
    'invoices',
    'menu',
    'inventory',
    'crm',
    'staff',
    'promos',
    'features',
    'tables',
    'settings',
  ];

  const state = {
    activeTab: 'revenue',
    invSubtab: 'ledger',
    menuSubtab: 'dishes',
    crmSubtab: 'reservations',

    businessDate: '',
    settings: {},
    storeSettings: {},
    network: {
      port: 8080,
      detectedLanIps: [],
      effectiveQrBaseUrl: window.location.origin,
    },

    // Tables & Menu
    tables: [],
    tableZone: 'all',
    tableSearch: '',
    menu: [],
    menuTab: 'all',
    stockFilter: 'all',
    menuSearch: '',
    modifiers: [],
    modSearch: '',
    modKind: 'all',

    // Revenue & Invoices & Shifts
    revPeriod: 'day',
    revDate: '',
    revMonth: '',
    revYear: '',
    revFrom: '',
    revTo: '',
    invoiceSearch: '',
    revenueReport: null,
    activeInvoiceDetail: null,
    ledgerInvoices: [],
    ledgerSearch: '',
    ledgerStatus: 'all',
    ledgerMethod: 'all',
    shiftsData: { current: null, history: [], liveSummary: null },
    auditLogs: [],
    auditFilter: 'all',
    auditSearch: '',

    // BOM Recipes
    recipesByDish: {},
    bomDishId: '',
    bomDishSearch: '',
    bomDraftLines: [],

    // Inventory & Health
    inventory: [],
    inventoryLogs: [],
    invSearch: '',
    invFilter: 'all',
    invCategory: 'all',
    invLogsVisible: true,
    health: null,

    // CRM (Reservations & Customers)
    reservations: [],
    resvSearch: '',
    resvStatus: 'all',
    customers: [],
    custSearch: '',
    custTier: 'all',

    // Staff, Attendance & Promotions
    staffSubtab: 'list',
    staff: [],
    staffSearch: '',
    staffRole: 'all',
    attendance: [],
    attendanceLive: [],
    attendanceSummary: {},
    attDate: '',
    attStaffId: 'all',
    anomalies: [],
    promotions: [],
    featSubtab: 'toggles',
    stations: [],
    editingStation: null,
    thankYouTpl: 'truyen_thong',
    permsData: null,
    rolePermsDraft: {},
    dirtyRoles: new Set(),
    spermTarget: null,
    spermDraft: {},

    // M5: Owner-Only Employee QR Badges, System Language, Local AI & RSA QR Ring
    staffBadges: [],
    staffBadgesFilter: 'all',
    staffBadgesSearch: '',
    langConfig: null,
    aiStatus: null,
    qrStatus: null,

    // Dialog / Guard state
    editingTable: null,
    editingDish: null,
    editingIngredient: null,
    editingCustomer: null,
    editingStaff: null,
    editingPromo: null,
    confirmAction: null,
    confirmHideAction: null,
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

  function icon(name, size = 14) {
    return HV.morphIcon ? HV.morphIcon(name, { size }) : '';
  }

  function initials(fullName) {
    const parts = String(fullName || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function num(v, fallback = 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  /* ========================================================================
     1. TOP-LEVEL ARIA TABS & SUB-TABS
     ======================================================================== */
  function switchTab(tabName) {
    const target = ALL_TABS.includes(tabName) ? tabName : 'revenue';
    state.activeTab = target;

    for (const btn of document.querySelectorAll('.admin-tab[role="tab"]')) {
      const isMatch = btn.dataset.tab === target;
      btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
      btn.classList.toggle('is-active', isMatch);
      if (isMatch && window.innerWidth <= 960 && typeof btn.scrollIntoView === 'function') {
        try {
          btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        } catch (_) {}
      }
    }

    for (const key of ALL_TABS) {
      const panel = $(`panel-${key}`);
      if (panel) panel.hidden = key !== target;
    }

    const activePanel = $(`panel-${target}`);
    if (activePanel && HV.animateEnter) {
      HV.animateEnter('.adm-kpi-card, .adm-mini-stat, .adm-promo-card, .adm-qr-card', {
        root: activePanel,
        stagger: 22,
        duration: 260,
        max: 16,
      });
    }

    if (target === 'revenue') {
      if (userHasPerm('admin:reports')) loadRevenueReport({ silent: true });
    } else if (target === 'invoices') {
      if (userHasPerm('admin:invoices')) {
        loadLedgerInvoices({ silent: true });
        loadShifts({ silent: true });
      }
      if (state.invSubtab === 'audit' && userHasPerm('admin:audit')) {
        loadAuditLogs({ silent: true });
        loadActiveSessions({ silent: true });
      }
    } else if (target === 'menu') {
      if (userHasPerm('admin:menu')) {
        loadModifiers({ silent: true });
        if (state.menuSubtab === 'bom') loadRecipes({ silent: true });
      }
    } else if (target === 'inventory') {
      if (userHasPerm('admin:inventory')) loadInventory({ silent: true });
    } else if (target === 'crm') {
      if (userHasPerm('admin:crm')) {
        loadReservations({ silent: true });
        loadCustomers({ silent: true });
      }
    } else if (target === 'staff') {
      if (userHasPerm('admin:staff')) {
        loadStaff({ silent: true });
        loadAttendance({ silent: true });
        if (state.staffSubtab === 'qr-cards' && isCurrentUserOwner()) {
          loadStaffBadges({ silent: true });
        }
      }
    } else if (target === 'promos') {
      if (userHasPerm('admin:promos')) loadPromotions({ silent: true });
    } else if (target === 'tables') {
      if (userHasPerm('admin:tables')) {
        loadQrStatus({ silent: true });
      }
    } else if (target === 'features') {
      if (userHasPerm('admin:features')) {
        loadStoreSettings({ silent: true });
        loadStations({ silent: true });
      }
    } else if (target === 'settings') {
      if (userHasPerm('admin:settings')) {
        loadStoreSettings({ silent: true });
        loadHealth({ silent: true });
        loadLanguageConfig({ silent: true });
        loadAiStatus({ silent: true });
        loadQrStatus({ silent: true });
      }
    }
  }

  function switchInvSubtab(sub) {
    state.invSubtab = ['shifts', 'audit'].includes(sub) ? sub : 'ledger';
    $('subtab-inv-ledger')?.classList.toggle('is-active', state.invSubtab === 'ledger');
    $('subtab-inv-ledger')?.setAttribute('aria-selected', state.invSubtab === 'ledger' ? 'true' : 'false');
    $('subtab-inv-shifts')?.classList.toggle('is-active', state.invSubtab === 'shifts');
    $('subtab-inv-shifts')?.setAttribute('aria-selected', state.invSubtab === 'shifts' ? 'true' : 'false');
    $('subtab-inv-audit')?.classList.toggle('is-active', state.invSubtab === 'audit');
    $('subtab-inv-audit')?.setAttribute('aria-selected', state.invSubtab === 'audit' ? 'true' : 'false');
    if ($('inv-pane-ledger')) $('inv-pane-ledger').hidden = state.invSubtab !== 'ledger';
    if ($('inv-pane-shifts')) $('inv-pane-shifts').hidden = state.invSubtab !== 'shifts';
    if ($('inv-pane-audit')) $('inv-pane-audit').hidden = state.invSubtab !== 'audit';
    if (state.invSubtab === 'shifts') loadDrawerEvents({ silent: true });
    if (state.invSubtab === 'audit') {
      loadAuditLogs({ silent: true });
      loadAnomalies({ silent: true });
      loadActiveSessions({ silent: true });
      loadSecurityPosture({ silent: true });
    }
  }

  function switchMenuSubtab(sub) {
    state.menuSubtab = ['modifiers', 'bom'].includes(sub) ? sub : 'dishes';
    $('subtab-menu-dishes')?.classList.toggle('is-active', state.menuSubtab === 'dishes');
    $('subtab-menu-dishes')?.setAttribute('aria-selected', state.menuSubtab === 'dishes' ? 'true' : 'false');
    $('subtab-menu-modifiers')?.classList.toggle('is-active', state.menuSubtab === 'modifiers');
    $('subtab-menu-modifiers')?.setAttribute('aria-selected', state.menuSubtab === 'modifiers' ? 'true' : 'false');
    $('subtab-menu-bom')?.classList.toggle('is-active', state.menuSubtab === 'bom');
    $('subtab-menu-bom')?.setAttribute('aria-selected', state.menuSubtab === 'bom' ? 'true' : 'false');
    if ($('menu-pane-dishes')) $('menu-pane-dishes').hidden = state.menuSubtab !== 'dishes';
    if ($('menu-pane-modifiers')) $('menu-pane-modifiers').hidden = state.menuSubtab !== 'modifiers';
    if ($('menu-pane-bom')) $('menu-pane-bom').hidden = state.menuSubtab !== 'bom';
    if (state.menuSubtab === 'modifiers') loadModifiers({ silent: true });
    if (state.menuSubtab === 'bom') loadRecipes({ silent: true });
  }

  function switchCrmSubtab(sub) {
    state.crmSubtab = sub === 'customers' ? 'customers' : 'reservations';
    $('subtab-crm-resv')?.classList.toggle('is-active', state.crmSubtab === 'reservations');
    $('subtab-crm-resv')?.setAttribute('aria-selected', state.crmSubtab === 'reservations' ? 'true' : 'false');
    $('subtab-crm-cust')?.classList.toggle('is-active', state.crmSubtab === 'customers');
    $('subtab-crm-cust')?.setAttribute('aria-selected', state.crmSubtab === 'customers' ? 'true' : 'false');
    if ($('crm-pane-resv')) $('crm-pane-resv').hidden = state.crmSubtab !== 'reservations';
    if ($('crm-pane-cust')) $('crm-pane-cust').hidden = state.crmSubtab !== 'customers';
    if ($('btn-add-reservation')) $('btn-add-reservation').hidden = state.crmSubtab !== 'reservations';
    if ($('btn-add-customer')) $('btn-add-customer').hidden = state.crmSubtab !== 'customers';
  }

  function getCurrentStaff() {
    return (HV.auth && typeof HV.auth.getStaff === 'function' ? HV.auth.getStaff() : null) || null;
  }

  function isCurrentUserOwner() {
    if (HV.auth && typeof HV.auth.isOwner === 'function') return Boolean(HV.auth.isOwner());
    const me = getCurrentStaff();
    return Boolean(me && (me.role === 'owner' || me.is_owner));
  }

  function userHasPerm(permKey) {
    if (isCurrentUserOwner()) return true;
    if (HV.auth && typeof HV.auth.can === 'function') return Boolean(HV.auth.can(permKey));
    const me = getCurrentStaff();
    if (!me) return false;
    if (Array.isArray(me.permissions)) return me.permissions.includes(permKey);
    return me.role === 'manager' && permKey !== 'action:permissions_manage';
  }

  function canManagePermissions() {
    return isCurrentUserOwner() || userHasPerm('action:permissions_manage');
  }

  function applyAdminTabPermissions() {
    if (HV.auth && typeof HV.auth.applyNavVisibility === 'function') {
      try { HV.auth.applyNavVisibility(); } catch (_) {}
    }

    const allowedTabs = [];
    for (const key of ALL_TABS) {
      const perm = ADMIN_TAB_PERM_MAP[key];
      const ok = !perm || userHasPerm(perm);
      const btn = $(`tab-btn-${key}`);
      if (btn) btn.hidden = !ok;
      if (ok) allowedTabs.push(key);
    }

    // Hide empty sidebar group labels & divider
    const tabsContainer = document.querySelector('.adm-tabs');
    if (tabsContainer) {
      let currentLabel = null;
      let groupVisible = 0;
      const flush = () => {
        if (currentLabel) currentLabel.hidden = groupVisible === 0;
      };
      for (const el of tabsContainer.children) {
        if (el.classList.contains('adm-nav-group-label')) {
          flush();
          currentLabel = el;
          groupVisible = 0;
        } else if (el.classList.contains('adm-nav-divider')) {
          flush();
          currentLabel = null;
          groupVisible = 0;
        } else if (el.classList.contains('admin-tab') && !el.hidden) {
          groupVisible++;
        }
      }
      flush();
      const divEl = tabsContainer.querySelector('.adm-nav-divider');
      if (divEl) {
        const anySecondary = ['features', 'tables', 'settings'].some((t) => allowedTabs.includes(t));
        const anyPrimary = ALL_TABS.filter((t) => !['features', 'tables', 'settings'].includes(t)).some((t) => allowedTabs.includes(t));
        divEl.hidden = !anySecondary || !anyPrimary;
      }
    }

    // Audit subtab visibility
    const auditBtn = $('subtab-inv-audit');
    if (auditBtn) auditBtn.hidden = !userHasPerm('admin:audit');

    // Permissions subtab visibility (Owner / permissions_manage only)
    const permSubBtn = $('subtab-staff-perms');
    if (permSubBtn) permSubBtn.hidden = !canManagePermissions();
    if (!canManagePermissions() && state.staffSubtab === 'perms') {
      switchStaffSubtab('list');
    }

    // M5 Employee QR Card Studio: STRICTLY Owner-only (NEVER visible to Manager NV01!)
    const qrCardSubBtn = $('subtab-staff-qr-cards');
    const amOwner = isCurrentUserOwner();
    if (qrCardSubBtn) qrCardSubBtn.hidden = !amOwner;
    if (!amOwner && state.staffSubtab === 'qr-cards') {
      switchStaffSubtab('list');
    }

    // Show polite card when 0 admin:* tabs are allowed
    const noPermsCard = $('adm-no-perms-card');
    if (allowedTabs.length === 0) {
      if (noPermsCard) noPermsCard.hidden = false;
      for (const key of ALL_TABS) {
        const panel = $(`panel-${key}`);
        if (panel) panel.hidden = true;
      }
      return false;
    }
    if (noPermsCard) noPermsCard.hidden = true;

    if (!allowedTabs.includes(state.activeTab)) {
      switchTab(allowedTabs[0]);
    }
    return true;
  }

  function switchStaffSubtab(sub) {
    const allowed = ['live', 'attendance', 'perms', 'qr-cards'];
    let next = allowed.includes(sub) ? sub : 'list';
    if (next === 'perms' && !canManagePermissions()) next = 'list';
    if (next === 'qr-cards' && !isCurrentUserOwner()) next = 'list';
    state.staffSubtab = next;
    $('subtab-staff-list')?.classList.toggle('is-active', state.staffSubtab === 'list');
    $('subtab-staff-list')?.setAttribute('aria-selected', state.staffSubtab === 'list' ? 'true' : 'false');
    $('subtab-staff-live')?.classList.toggle('is-active', state.staffSubtab === 'live');
    $('subtab-staff-live')?.setAttribute('aria-selected', state.staffSubtab === 'live' ? 'true' : 'false');
    $('subtab-staff-attendance')?.classList.toggle('is-active', state.staffSubtab === 'attendance');
    $('subtab-staff-attendance')?.setAttribute('aria-selected', state.staffSubtab === 'attendance' ? 'true' : 'false');
    $('subtab-staff-perms')?.classList.toggle('is-active', state.staffSubtab === 'perms');
    $('subtab-staff-perms')?.setAttribute('aria-selected', state.staffSubtab === 'perms' ? 'true' : 'false');
    $('subtab-staff-qr-cards')?.classList.toggle('is-active', state.staffSubtab === 'qr-cards');
    $('subtab-staff-qr-cards')?.setAttribute('aria-selected', state.staffSubtab === 'qr-cards' ? 'true' : 'false');
    if ($('staff-pane-list')) $('staff-pane-list').hidden = state.staffSubtab !== 'list';
    if ($('staff-pane-live')) $('staff-pane-live').hidden = state.staffSubtab !== 'live';
    if ($('staff-pane-attendance')) $('staff-pane-attendance').hidden = state.staffSubtab !== 'attendance';
    if ($('staff-pane-perms')) $('staff-pane-perms').hidden = state.staffSubtab !== 'perms';
    if ($('staff-pane-qr-cards')) $('staff-pane-qr-cards').hidden = state.staffSubtab !== 'qr-cards';
    if ($('btn-export-payroll-csv')) $('btn-export-payroll-csv').hidden = state.staffSubtab !== 'attendance';
    if (state.staffSubtab === 'live' || state.staffSubtab === 'attendance') {
      loadAttendance({ silent: true });
    } else if (state.staffSubtab === 'perms') {
      loadPermissions({ silent: true });
    } else if (state.staffSubtab === 'qr-cards' && isCurrentUserOwner()) {
      loadStaffBadges({ silent: true });
    }
  }

  function updateSidebarBadges() {
    const lowCount = state.inventory.filter((it) => num(it.stock_qty) <= num(it.min_qty)).length;
    const lowBadge = $('nav-badge-lowstock');
    if (lowBadge) {
      lowBadge.textContent = String(lowCount);
      lowBadge.hidden = lowCount === 0;
    }

    const pendingResv = state.reservations.filter((r) => r.status === 'confirmed').length;
    const resvBadge = $('nav-badge-resv');
    if (resvBadge) {
      resvBadge.textContent = String(pendingResv);
      resvBadge.hidden = pendingResv === 0;
    }

    // Also update ops health KPI on revenue dashboard
    if ($('kpi-ops-health')) {
      const shiftOpen = Boolean(state.shiftsData?.current);
      $('kpi-ops-health').textContent = lowCount > 0 ? `${lowCount} sắp hết` : 'Kho ổn định';
      if ($('kpi-ops-sub')) {
        $('kpi-ops-sub').textContent = shiftOpen
          ? `Ca đang mở: ${state.shiftsData.current.cashier_name || 'Thu ngân'}`
          : 'Chưa mở ca thu ngân';
      }
    }
  }

  /* ========================================================================
     2. MODULE 1: REVENUE ANALYTICS, COGS, CHART, .XLSX EXPORT
     ======================================================================== */
  function initRevenuePickers(bDate) {
    const today = bDate || (HV.localIsoDate ? HV.localIsoDate() : new Date().toISOString().slice(0, 10));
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
    if ($('resv-date')) $('resv-date').value = today;
    syncRevenuePeriodPickerVisibility();
  }

  function syncRevenuePeriodPickerVisibility() {
    const p = state.revPeriod;
    if ($('wrap-rev-day')) $('wrap-rev-day').hidden = p !== 'day';
    if ($('wrap-rev-month')) $('wrap-rev-month').hidden = p !== 'month';
    if ($('wrap-rev-year')) $('wrap-rev-year').hidden = p !== 'year';
    if ($('wrap-rev-custom')) $('wrap-rev-custom').hidden = p !== 'custom';

    for (const c of document.querySelectorAll('#rev-period-chips [data-period]')) {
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
      const rep = await HV.get('/api/admin/revenue', buildRevenueQueryParams());
      if (seq !== revReqSeq) return;
      state.revenueReport = rep;
      renderRevenueReport();
    } catch (err) {
      if (seq !== revReqSeq) return;
      if (!opts.silent) HV.toast(err.message || 'Không thể tải báo cáo doanh thu', 'error');
    }
  }

  function estimateCogsFromReport(rep) {
    const kpis = rep?.kpis || {};
    const rawCogs = kpis.cogsTotal !== undefined ? kpis.cogsTotal : kpis.cogs;
    if (rawCogs !== undefined && rawCogs !== null) {
      const cogs = num(rawCogs);
      const rev = num(kpis.revenue);
      const gp = kpis.grossProfit !== undefined ? num(kpis.grossProfit) : Math.max(0, rev - cogs);
      const margin = kpis.grossMarginPercent !== undefined ? num(kpis.grossMarginPercent) : (rev > 0 ? (gp / rev) * 100 : 0);
      return { cogs, grossProfit: gp, marginPct: margin };
    }
    // Estimate from topDishes using menu.cost_price (fallback 36% food cost ratio)
    const menuByName = new Map();
    const menuById = new Map();
    for (const m of state.menu) {
      if (m.id) menuById.set(m.id, m);
      if (m.name) menuByName.set(HV.fold(m.name), m);
    }
    const top = Array.isArray(rep?.topDishes) ? rep.topDishes : [];
    let cogs = 0;
    let accountedRev = 0;
    for (const d of top) {
      const dish = menuById.get(d.item_id) || menuByName.get(HV.fold(d.dish_name || ''));
      const qty = num(d.qty);
      const dRev = num(d.revenue);
      accountedRev += dRev;
      if (dish && dish.cost_price != null && num(dish.cost_price) > 0) {
        cogs += num(dish.cost_price) * qty;
      } else {
        cogs += Math.round(dRev * 0.36);
      }
    }
    const rev = num(kpis.revenue);
    if (rev > accountedRev) {
      cogs += Math.round((rev - accountedRev) * 0.36);
    }
    const grossProfit = Math.max(0, rev - cogs);
    const marginPct = rev > 0 ? (grossProfit / rev) * 100 : 0;
    return { cogs, grossProfit, marginPct };
  }

  function formatCompactVnd(val) {
    const n = num(val);
    if (n >= 1000000) return `${(n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 1)}tr`;
    if (n >= 1000) return `${Math.round(n / 1000)}k`;
    return String(n);
  }

  function renderRevenueSvgChart(series) {
    const svg = $('rev-svg-chart');
    if (!svg) return;

    const pts = Array.isArray(series) ? series : [];
    const W = 880, H = 260, padL = 64, padR = 20, padT = 26, padB = 42;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxRev = Math.max(100000, ...pts.map((p) => num(p.revenue)));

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
      const rev = num(pt.revenue);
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

    const { cogs, grossProfit, marginPct } = estimateCogsFromReport(rep);
    if ($('kpi-revenue')) $('kpi-revenue').textContent = HV.vnd(kpis.revenue || 0);
    if ($('kpi-cogs')) $('kpi-cogs').textContent = HV.vnd(cogs);
    if ($('kpi-gross-profit')) $('kpi-gross-profit').textContent = HV.vnd(grossProfit);
    if ($('kpi-gross-margin')) {
      $('kpi-gross-margin').textContent = num(kpis.revenue) > 0 ? `Biên LN: ${marginPct.toFixed(1)}%` : 'Biên LN: —';
    }
    if ($('kpi-invoices')) $('kpi-invoices').textContent = HV.vndNumber(kpis.invoiceCount || 0);
    if ($('kpi-aov')) $('kpi-aov').textContent = HV.vnd(kpis.avgOrderValue || 0);
    if ($('kpi-items')) $('kpi-items').textContent = HV.vndNumber(kpis.itemsSold || 0);
    if ($('kpi-discount')) $('kpi-discount').textContent = HV.vnd(kpis.discountTotal || 0);
    if ($('kpi-tax-service')) $('kpi-tax-service').textContent = HV.vnd(kpis.taxAndServiceTotal || 0);
    updateSidebarBadges();

    renderRevenueSvgChart(rep.series || []);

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
              <td class="is-num hv-num">${num(d.sharePercent).toFixed(1)}%</td>
            </tr>
          `
          )
          .join('');
      }
    }

    const pmList = $('rev-payment-list');
    if (pmList) {
      const pms = Array.isArray(rep.paymentBreakdown) ? rep.paymentBreakdown : [];
      pmList.innerHTML = pms
        .map((pm) => {
          const pct = Math.max(0, Math.min(100, num(pm.sharePercent)));
          const label = pm.label || HV.PAYMENT_LABELS[pm.method] || pm.method;
          return `
            <div class="adm-pm-row" data-method="${esc(pm.method)}">
              <div class="adm-pm-top">
                <span class="adm-pm-name">${esc(label)}</span>
                <strong class="hv-num">${esc(HV.vnd(pm.revenue || 0))}</strong>
              </div>
              <div class="adm-pm-top">
                <span class="adm-pm-meta"><span class="hv-num">${num(pm.count)}</span> hoá đơn</span>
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
          return HV.fold(`${inv.invoice_code} ${tblLabel} ${inv.zone || ''} ${inv.cashier_name || ''} ${pmLabel}`).includes(qFold);
        })
      : allInvoices;

    const preview = filtered.slice(0, 8);
    if (preview.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;" class="hv-muted">Không có hoá đơn nào khớp điều kiện lọc.</td></tr>`;
      return;
    }

    tbody.innerHTML = preview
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
            <td class="is-num hv-num">${num(inv.item_count)}</td>
            <td>${esc(pmLabel)}</td>
            <td class="is-num hv-num"><strong>${esc(HV.vnd(inv.grand_total))}</strong></td>
            <td class="is-end">
              <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="view-invoice" data-id="${inv.id}">Xem / In</button>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function exportRevenueXlsx() {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(buildRevenueQueryParams())) {
      if (v !== undefined && v !== null && v !== '') sp.append(k, String(v));
    }
    const a = document.createElement('a');
    a.href = `/api/admin/revenue/export.xlsx?${sp.toString()}`;
    a.setAttribute('download', '');
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  /* ========================================================================
     3. MODULE 2: HÓA ĐƠN & CA LÀM (Z-REPORT)
     ======================================================================== */
  async function loadLedgerInvoices(opts = {}) {
    try {
      const params = { limit: 200 };
      if (state.ledgerSearch.trim()) params.q = state.ledgerSearch.trim();
      if (state.ledgerMethod !== 'all') params.method = state.ledgerMethod;
      if (state.ledgerStatus !== 'all') params.status = state.ledgerStatus;
      const res = await HV.get('/api/admin/invoices', params);
      state.ledgerInvoices = Array.isArray(res.invoices) ? res.invoices : [];
    } catch (err) {
      if (err && (err.status === 401 || err.status === 403)) {
        state.ledgerInvoices = [];
        renderLedgerInvoices();
        if (!opts.silent) HV.toast(err.message || 'Không có quyền xem sổ hoá đơn', 'error');
        return;
      }
      state.ledgerInvoices = Array.isArray(state.revenueReport?.invoices)
        ? state.revenueReport.invoices
        : [];
      if (!opts.silent) {
        HV.toast((err && err.message) || 'Không thể tải danh sách hoá đơn', 'error');
      }
    }
    renderLedgerInvoices();
  }

  const INV_STATUS_META = {
    paid: { label: 'Đã TT', cls: 'st-paid' },
    adjusted: { label: 'Đã điều chỉnh', cls: 'st-warn' },
    refunded: { label: 'Hoàn tiền', cls: 'st-info' },
    voided: { label: 'Đã huỷ', cls: 'st-cancelled' },
    cancelled: { label: 'Đã huỷ', cls: 'st-cancelled' },
  };

  const INV_ADJ_KIND_LABELS = {
    discount_adjust: 'Giảm giá bù',
    method_change: 'Đổi PT thanh toán',
    partial_refund: 'Hoàn một phần',
    full_refund: 'Hoàn toàn bộ',
    void_paid: 'Huỷ HĐ đã TT',
  };

  const DRAWER_KIND_LABELS = {
    open_shift: 'Mở ca',
    close_shift: 'Chốt ca',
    cash_sale: 'Thu tiền mặt',
    cash_refund: 'Hoàn tiền mặt',
    cash_in: 'Thu bổ sung',
    cash_out: 'Chi vặt',
    safe_drop: 'Nộp két an toàn',
    no_sale: 'Mở két (No-Sale)',
    test_pulse: 'Test xung ESC/POS',
  };

  function renderLedgerInvoices() {
    const tbody = $('ledger-tbody');
    if (!tbody) return;
    const qFold = HV.fold(state.ledgerSearch);
    const list = state.ledgerInvoices.filter((inv) => {
      const rawStatus = String(inv.status || 'paid').toLowerCase();
      const status = rawStatus === 'cancelled' ? 'voided' : rawStatus;
      if (state.ledgerStatus !== 'all' && status !== state.ledgerStatus) return false;
      if (state.ledgerMethod !== 'all' && String(inv.payment_method || '') !== state.ledgerMethod) return false;
      if (qFold) {
        const pmLabel = HV.PAYMENT_LABELS[inv.payment_method] || inv.payment_method || '';
        const hay = HV.fold(`${inv.invoice_code} ${inv.table_code ? 'ban ' + inv.table_code : 'mang ve'} ${inv.cashier_name || ''} ${pmLabel}`);
        if (!hay.includes(qFold)) return false;
      }
      return true;
    });

    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:28px;" class="hv-muted">Không có hoá đơn nào phù hợp.</td></tr>`;
      return;
    }

    tbody.innerHTML = list
      .map((inv) => {
        const status = String(inv.status || 'paid').toLowerCase();
        const stMeta = INV_STATUS_META[status] || INV_STATUS_META.paid;
        const tbl = inv.table_code ? `Bàn ${inv.table_code}${inv.zone ? ` · ${inv.zone}` : ''}` : 'Mang về';
        const pmLabel = HV.PAYMENT_LABELS[inv.payment_method] || inv.payment_method || 'Tiền mặt';
        const orig = num(inv.grand_total);
        const adj = inv.adjusted_total !== null && inv.adjusted_total !== undefined ? num(inv.adjusted_total) : orig;
        const refunded = num(inv.refunded_total);
        const totalHtml =
          adj !== orig || refunded > 0
            ? `<strong>${esc(HV.vnd(adj))}</strong><div class="adm-muted-sm">Gốc: ${esc(HV.vnd(orig))}${refunded > 0 ? ` · Hoàn: ${esc(HV.vnd(refunded))}` : ''}</div>`
            : `<strong>${esc(HV.vnd(orig))}</strong>`;
        return `
          <tr data-invoice-id="${inv.id}">
            <td><strong class="hv-num">${esc(inv.invoice_code)}</strong></td>
            <td class="hv-num">${esc(HV.formatDateTime(inv.paid_at || inv.created_at))}</td>
            <td>${esc(tbl)}</td>
            <td>${esc(inv.cashier_name || 'Thu ngân')}</td>
            <td>${esc(pmLabel)}</td>
            <td><span class="adm-status-pill ${stMeta.cls}">${esc(stMeta.label)}</span></td>
            <td class="is-num hv-num">${totalHtml}</td>
            <td class="is-end">
              <div class="adm-row-actions">
                <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="adjust-invoice" data-id="${inv.id}">Điều chỉnh</button>
                <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="view-invoice" data-id="${inv.id}">Xem / In</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function syncAdminInvoiceAdjustFields() {
    const kind = $('adm-inv-adj-kind')?.value || 'discount_adjust';
    if ($('adm-inv-adj-discount-wrap')) $('adm-inv-adj-discount-wrap').hidden = kind !== 'discount_adjust';
    if ($('adm-inv-adj-method-wrap')) $('adm-inv-adj-method-wrap').hidden = kind !== 'method_change';
    if ($('adm-inv-adj-refund-wrap')) $('adm-inv-adj-refund-wrap').hidden = !['partial_refund', 'full_refund', 'void_paid'].includes(kind);
    if ($('adm-inv-adj-refund-amt')) $('adm-inv-adj-refund-amt').disabled = kind === 'full_refund' || kind === 'void_paid';
  }

  async function openAdminInvoiceAdjustDialog(invoiceId) {
    const inv = state.ledgerInvoices.find((x) => String(x.id) === String(invoiceId));
    if (!inv) return;
    $('adm-inv-adj-id').value = String(inv.id);
    const curTotal = inv.adjusted_total !== null && inv.adjusted_total !== undefined ? num(inv.adjusted_total) : num(inv.grand_total);
    const refunded = num(inv.refunded_total);
    const remaining = Math.max(0, num(inv.grand_total) - refunded);
    if ($('adm-inv-adj-summary')) {
      $('adm-inv-adj-summary').innerHTML =
        `<strong>${esc(inv.invoice_code)}</strong> · Hình thức: <b>${esc(HV.PAYMENT_LABELS[inv.payment_method] || inv.payment_method)}</b><br>` +
        `Tổng gốc: <b class="hv-num">${esc(HV.vnd(inv.grand_total))}</b> · Hiện hành: <b class="hv-num">${esc(HV.vnd(curTotal))}</b> · Có thể hoàn: <b class="hv-num">${esc(HV.vnd(remaining))}</b>`;
    }
    if ($('adm-inv-adj-kind')) $('adm-inv-adj-kind').value = 'discount_adjust';
    if ($('adm-inv-adj-disc-val')) $('adm-inv-adj-disc-val').value = '0';
    if ($('adm-inv-adj-new-method')) $('adm-inv-adj-new-method').value = inv.payment_method || 'cash';
    if ($('adm-inv-adj-refund-amt')) $('adm-inv-adj-refund-amt').value = String(remaining);
    if ($('adm-inv-adj-refund-method')) $('adm-inv-adj-refund-method').value = inv.payment_method || 'cash';
    if ($('adm-inv-adj-reason')) $('adm-inv-adj-reason').value = '';
    syncAdminInvoiceAdjustFields();

    const histEl = $('adm-inv-adj-history');
    if (histEl) histEl.innerHTML = 'Đang tải lịch sử điều chỉnh…';
    openDialog($('dlg-admin-invoice-adjust'));

    try {
      const res = await HV.get(`/api/admin/invoices/${encodeURIComponent(inv.id)}/adjustments`);
      const items = Array.isArray(res.adjustments) ? res.adjustments : Array.isArray(res.items) ? res.items : [];
      if (!histEl) return;
      if (!items.length) {
        histEl.innerHTML = 'Chưa có điều chỉnh nào cho hoá đơn này.';
      } else {
        histEl.innerHTML = items
          .map(
            (a) => `
            <div class="adm-adj-hist-row">
              <div><strong>${esc(INV_ADJ_KIND_LABELS[a.kind] || a.kind)}</strong> · <span class="hv-num">${esc(HV.formatDateTime(a.created_at))}</span></div>
              <div class="hv-num">${esc(HV.vnd(a.before_total))} → <strong>${esc(HV.vnd(a.after_total))}</strong>${num(a.refund_amount) > 0 ? ` · Hoàn: ${esc(HV.vnd(a.refund_amount))}` : ''}${a.before_method && a.after_method && a.before_method !== a.after_method ? ` · ${esc(a.before_method)}→${esc(a.after_method)}` : ''}</div>
              <div>Lý do: ${esc(a.reason || '—')} · Bởi: ${esc(a.actor_name || a.actor_code || '—')}${a.authorizer_name ? ` (Duyệt: ${esc(a.authorizer_name)})` : ''}</div>
            </div>
          `
          )
          .join('');
      }
    } catch (_) {
      if (histEl) histEl.innerHTML = 'Không thể tải lịch sử điều chỉnh.';
    }
  }

  async function submitAdminInvoiceAdjust() {
    const id = $('adm-inv-adj-id')?.value.trim();
    const kind = $('adm-inv-adj-kind')?.value || 'discount_adjust';
    const reason = ($('adm-inv-adj-reason')?.value || '').trim();
    if (!id) return;
    if (reason.length < 3) {
      HV.toast('Vui lòng nhập lý do điều chỉnh (tối thiểu 3 ký tự)', 'error');
      return;
    }
    const payload = { kind, reason };
    if (kind === 'discount_adjust') {
      payload.discount_type = $('adm-inv-adj-disc-type')?.value || 'amount';
      payload.discount_value = Math.max(0, num($('adm-inv-adj-disc-val')?.value));
    } else if (kind === 'method_change') {
      payload.new_method = $('adm-inv-adj-new-method')?.value || 'cash';
    } else if (kind === 'partial_refund') {
      payload.refund_amount = Math.max(0, num($('adm-inv-adj-refund-amt')?.value));
      payload.refund_method = $('adm-inv-adj-refund-method')?.value || 'cash';
    } else {
      payload.refund_method = $('adm-inv-adj-refund-method')?.value || 'cash';
    }
    try {
      await HV.post(`/api/admin/invoices/${encodeURIComponent(id)}/adjust`, payload);
      closeDialog($('dlg-admin-invoice-adjust'));
      HV.toast('Đã ghi nhận điều chỉnh hoá đơn và lưu vết kiểm toán', 'success');
      await Promise.all([
        loadLedgerInvoices({ silent: true }),
        loadShifts({ silent: true }),
        loadDrawerEvents({ silent: true }),
        loadAuditLogs({ silent: true }),
      ]);
    } catch (err) {
      HV.toast(err.message || 'Không thể điều chỉnh hoá đơn', 'error');
    }
  }

  async function loadShifts(opts = {}) {
    try {
      const res = await HV.get('/api/admin/shifts');
      state.shiftsData = {
        current: res.current || null,
        history: Array.isArray(res.history) ? res.history : [],
        liveSummary: res.liveSummary || null,
      };
      renderShifts();
      loadDrawerEvents({ silent: true });
      updateSidebarBadges();
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải dữ liệu ca thu ngân', 'error');
    }
  }

  async function loadDrawerEvents(opts = {}) {
    const tbody = $('drawer-events-tbody');
    if (!tbody) return;
    try {
      const res = await HV.get('/api/admin/drawer/events');
      const items = Array.isArray(res.events) ? res.events : Array.isArray(res.items) ? res.items : [];
      if (!items.length) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:18px;" class="hv-muted">Chưa có sự kiện mở két tiền nào.</td></tr>`;
        return;
      }
      tbody.innerHTML = items
        .slice(0, 40)
        .map((ev) => {
          const isWarn = ev.kind === 'no_sale' || ev.kind === 'cash_refund';
          return `
            <tr>
              <td class="hv-num" style="font-size:0.78rem;white-space:nowrap">${esc(HV.formatDateTime(ev.created_at))}</td>
              <td><span class="adm-status-pill ${isWarn ? 'st-warn' : 'st-info'}">${esc(DRAWER_KIND_LABELS[ev.kind] || ev.kind)}</span></td>
              <td>${esc(ev.staff_code ? `${ev.staff_code} · ${ev.staff_name || ''}` : ev.staff_name || '—')}</td>
              <td>${ev.authorizer_name ? esc(ev.authorizer_name) : '<span class="adm-muted-sm">—</span>'}</td>
              <td class="hv-num" style="font-size:0.75rem">${esc(ev.hardware_mode || 'manual_box')}${ev.escpos_hex ? `<div class="adm-muted-sm"><code>${esc(ev.escpos_hex)}</code></div>` : ''}</td>
              <td style="font-size:0.8rem">${esc(ev.reason || '—')}</td>
            </tr>
          `;
        })
        .join('');
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải lịch sử mở két', 'error');
    }
  }

  function renderShifts() {
    const hero = $('shift-current-card');
    const tbody = $('shift-history-tbody');
    const cur = state.shiftsData?.current;
    const live = state.shiftsData?.liveSummary || {};

    if (hero) {
      if (cur) {
        const opening = num(cur.opening_cash);
        const cashSales = num(live.total_cash ?? cur.total_cash);
        const cashIn = num(live.cash_in ?? cur.cash_in);
        const cashOut = num(live.cash_out ?? cur.cash_out);
        const safeDrop = num(live.safe_drop ?? cur.safe_drop);
        const cashRefunds = num(live.cash_refunds ?? cur.cash_refunds);
        const transferSales = num(live.total_transfer ?? cur.total_transfer);
        const cardSales = num(live.total_card ?? cur.total_card);
        const invCount = num(live.invoice_count ?? cur.invoice_count);
        const expectedCash = num(live.expected_cash ?? (opening + cashSales + cashIn - cashOut - safeDrop - cashRefunds));
        hero.classList.remove('is-closed');
        hero.innerHTML = `
          <div class="adm-shift-hero-head">
            <div>
              <span class="adm-status-pill st-active">Đang mở ca</span>
              <h3 style="margin:6px 0 2px;font-size:1.1rem;color:var(--hv-ink)">${esc(cur.shift_label || 'Ca hiện tại')} — ${esc(cur.cashier_name || 'Thu ngân')}</h3>
              <span class="adm-muted-sm">Mở lúc: <b class="hv-num">${esc(HV.formatDateTime(cur.opened_at))}</b> · <b class="hv-num">${invCount}</b> hoá đơn trong ca</span>
            </div>
            <button type="button" id="btn-open-close-shift" class="hv-btn hv-btn-gold">Chốt ca &amp; Đối soát</button>
          </div>
          <div class="adm-shift-metrics">
            <div class="adm-shift-metric"><span>Đầu ca</span><strong class="hv-num">${esc(HV.vnd(opening))}</strong></div>
            <div class="adm-shift-metric"><span>Thu mặt</span><strong class="hv-num">${esc(HV.vnd(cashSales))}</strong></div>
            <div class="adm-shift-metric"><span>Thu thêm (+)</span><strong class="hv-num" style="color:var(--hv-green-text)">+${esc(HV.vnd(cashIn))}</strong></div>
            <div class="adm-shift-metric"><span>Chi vặt (−)</span><strong class="hv-num" style="color:var(--hv-danger-text)">−${esc(HV.vnd(cashOut))}</strong></div>
            <div class="adm-shift-metric"><span>Nộp két (−)</span><strong class="hv-num">−${esc(HV.vnd(safeDrop))}</strong></div>
            <div class="adm-shift-metric"><span>Hoàn mặt (−)</span><strong class="hv-num" style="color:var(--hv-danger-text)">−${esc(HV.vnd(cashRefunds))}</strong></div>
            <div class="adm-shift-metric"><span>CK / QR</span><strong class="hv-num">${esc(HV.vnd(transferSales))}</strong></div>
            <div class="adm-shift-metric"><span>Thẻ</span><strong class="hv-num">${esc(HV.vnd(cardSales))}</strong></div>
            <div class="adm-shift-metric is-total"><span>Dự kiến két</span><strong class="hv-num">${esc(HV.vnd(expectedCash))}</strong></div>
          </div>
        `;
      } else {
        hero.classList.add('is-closed');
        hero.innerHTML = `
          <div class="adm-shift-hero-head" style="margin-bottom:0">
            <div>
              <span class="adm-status-pill st-empty">Chưa mở ca</span>
              <h3 style="margin:6px 0 2px;font-size:1.06rem;color:var(--hv-ink)">Hiện không có ca thu ngân đang mở</h3>
              <span class="adm-muted-sm">Mở ca mới để bắt đầu theo dõi tiền mặt đầu ca và đối soát Z-Report cuối ngày.</span>
            </div>
            <button type="button" id="btn-open-new-shift" class="hv-btn hv-btn-gold">+ Mở ca mới</button>
          </div>
        `;
      }
    }

    if (tbody) {
      const hist = state.shiftsData?.history || [];
      if (hist.length === 0) {
        tbody.innerHTML = `<tr><td colspan="10" style="text-align:center;padding:24px;" class="hv-muted">Chưa có lịch sử ca thu ngân nào.</td></tr>`;
      } else {
        tbody.innerHTML = hist
          .map((s) => {
            const variance = num(s.variance);
            const vClass = variance === 0 ? 'st-ok' : variance > 0 ? 'st-info' : 'st-danger';
            const nonCash = num(s.total_transfer) + num(s.total_card);
            const moveParts = `+${formatCompactVnd(s.cash_in || 0)} / −${formatCompactVnd(num(s.cash_out) + num(s.safe_drop) + num(s.cash_refunds))}`;
            return `
              <tr>
                <td>
                  <strong>${esc(s.shift_label || 'Ca làm')}</strong>
                  <div class="adm-muted-sm">${esc(s.cashier_name || '')}</div>
                </td>
                <td class="hv-num" style="font-size:0.78rem">${esc(HV.formatDateTime(s.opened_at))}<br><span class="adm-muted-sm">→ ${esc(s.closed_at ? HV.formatDateTime(s.closed_at) : '—')}</span></td>
                <td class="is-num hv-num">${num(s.invoice_count)}</td>
                <td class="is-num hv-num">${esc(HV.vnd(s.opening_cash || 0))}</td>
                <td class="is-num hv-num">${esc(HV.vnd(s.total_cash || 0))}</td>
                <td class="is-num hv-num" style="font-size:0.76rem">${esc(moveParts)}</td>
                <td class="is-num hv-num">${esc(HV.vnd(nonCash))}</td>
                <td class="is-num hv-num"><strong>${esc(HV.vnd(s.expected_cash || 0))}</strong></td>
                <td class="is-num hv-num">${esc(HV.vnd(s.counted_cash || 0))}</td>
                <td class="is-num"><span class="adm-status-pill ${vClass} hv-num">${variance > 0 ? '+' : ''}${esc(HV.vnd(variance))}</span></td>
              </tr>
            `;
          })
          .join('');
      }
    }
  }

  function openCloseShiftDialog() {
    const cur = state.shiftsData?.current;
    if (!cur) return;
    const live = state.shiftsData?.liveSummary || {};
    const expected = num(live.expected_cash ?? (num(cur.opening_cash) + num(live.total_cash ?? cur.total_cash)));
    if ($('shift-close-summary')) {
      $('shift-close-summary').innerHTML = `
        <strong>${esc(cur.shift_label || 'Ca hiện tại')}</strong> · Thu ngân: <b>${esc(cur.cashier_name || 'Thu ngân')}</b><br>
        Tiền đầu ca: <b class="hv-num">${esc(HV.vnd(cur.opening_cash || 0))}</b> ·
        Thu tiền mặt: <b class="hv-num">${esc(HV.vnd(live.total_cash ?? cur.total_cash ?? 0))}</b><br>
        Tổng dự kiến trong két: <b class="hv-num" style="color:var(--hv-primary)">${esc(HV.vnd(expected))}</b>
      `;
    }
    if ($('shift-counted-cash')) $('shift-counted-cash').value = String(expected);
    if ($('shift-close-note')) $('shift-close-note').value = '';
    updateShiftVariancePreview();
    openDialog($('dlg-adm-shift-close'));
  }

  function updateShiftVariancePreview() {
    const cur = state.shiftsData?.current;
    const box = $('shift-variance-preview');
    if (!cur || !box) return;
    const live = state.shiftsData?.liveSummary || {};
    const expected = num(live.expected_cash ?? (num(cur.opening_cash) + num(live.total_cash ?? cur.total_cash)));
    const counted = num($('shift-counted-cash')?.value);
    const diff = counted - expected;
    box.className = `adm-variance-box hv-num ${diff === 0 ? 'is-exact' : 'is-diff'}`;
    box.textContent =
      diff === 0
        ? 'Chênh lệch: 0đ — Khớp chính xác két tiền'
        : `Chênh lệch: ${diff > 0 ? '+' : ''}${HV.vnd(diff)} (${diff > 0 ? 'Thừa tiền mặt' : 'Thiếu tiền mặt'})`;
  }

  async function submitCloseShift() {
    const cur = state.shiftsData?.current;
    const counted = num($('shift-counted-cash')?.value);
    const note = ($('shift-close-note')?.value || '').trim();
    try {
      await HV.post('/api/admin/shifts/close', {
        shift_id: cur ? cur.id : undefined,
        counted_cash: counted,
        note,
      });
      closeDialog($('dlg-adm-shift-close'));
      HV.toast('Đã chốt ca & lưu báo cáo đối soát Z-Report', 'success');
      await loadShifts();
    } catch (err) {
      HV.toast(err.message || 'Không thể chốt ca', 'error');
    }
  }

  async function submitOpenShift() {
    const cashier_name = ($('shift-open-cashier')?.value || '').trim();
    const shift_label = $('shift-open-label')?.value || 'Ca sáng';
    const opening_cash = num($('shift-open-cash')?.value);
    if (!cashier_name) {
      HV.toast('Vui lòng nhập tên thu ngân phụ trách', 'error');
      return;
    }
    try {
      await HV.post('/api/admin/shifts/open', { cashier_name, shift_label, opening_cash });
      closeDialog($('dlg-adm-shift-open'));
      HV.toast(`Đã mở ${shift_label} (${cashier_name})`, 'success');
      await loadShifts();
    } catch (err) {
      HV.toast(err.message || 'Không thể mở ca mới', 'error');
    }
  }

  /* ========================================================================
     4. MODULE 3: THỰC ĐƠN, GIÁ VỐN, PHOTO STUDIO & TOPPING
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

  function updateDishMarginPreview() {
    const box = $('dish-margin-preview');
    if (!box) return;
    const price = num($('dish-price')?.value);
    const costRaw = $('dish-cost-price')?.value;
    if (costRaw === '' || price <= 0) {
      box.hidden = true;
      return;
    }
    const cost = num(costRaw);
    const profit = price - cost;
    const pct = (profit / price) * 100;
    box.hidden = false;
    box.textContent = `Lãi gộp ước tính: ${HV.vnd(profit)} / phần · Biên lợi nhuận: ${pct.toFixed(1)}%`;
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
            if (!out.startsWith('data:image/webp')) out = canvas.toDataURL('image/jpeg', 0.82);
          } catch (_) {
            out = canvas.toDataURL('image/jpeg', 0.82);
          }
          if (out.length > 480000) out = canvas.toDataURL('image/jpeg', 0.68);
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
      if (d.image_key && !map.has(d.image_key)) map.set(d.image_key, `${d.name} (${d.image_key})`);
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

  const ALLERGEN_LABELS = {
    spicy: { label: 'Cay', cls: 'is-spicy' },
    peanut: { label: 'Đậu phộng', cls: '' },
    shellfish: { label: 'Hải sản', cls: '' },
    fish_sauce: { label: 'Nước mắm', cls: 'is-mild' },
    gluten: { label: 'Gluten', cls: '' },
    dairy: { label: 'Sữa', cls: 'is-mild' },
    egg: { label: 'Trứng', cls: 'is-mild' },
    vegetarian: { label: 'Chay', cls: 'is-veg' },
  };

  function parseDishAllergens(raw) {
    if (Array.isArray(raw)) return raw.map((x) => String(x || '').trim()).filter(Boolean);
    if (typeof raw === 'string' && raw.trim().startsWith('[')) {
      try {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) return arr.map((x) => String(x || '').trim()).filter(Boolean);
      } catch (_) {}
    }
    return [];
  }

  function renderAllergenPills(raw) {
    const list = parseDishAllergens(raw);
    if (!list.length) return '';
    return `<div class="adm-alg-pills">${list
      .map((k) => {
        const meta = ALLERGEN_LABELS[k] || { label: k, cls: 'is-mild' };
        return `<span class="adm-alg-pill ${meta.cls}">${esc(meta.label)}</span>`;
      })
      .join('')}</div>`;
  }

  function renderMenuTable() {
    const tbody = $('adm-menu-tbody');
    if (!tbody) return;
    const activeItems = state.menu.filter((d) => d.active === undefined || Boolean(d.active));
    const availCount = activeItems.filter((d) => isAvail(d.available)).length;
    if ($('adm-menu-total')) $('adm-menu-total').textContent = String(activeItems.length);
    if ($('adm-menu-avail')) $('adm-menu-avail').textContent = String(availCount);
    if ($('adm-menu-soldout')) $('adm-menu-soldout').textContent = String(activeItems.length - availCount);

    const qFold = HV.fold(state.menuSearch);
    const filtered = activeItems.filter((d) => {
      if (state.menuTab !== 'all' && d.tab !== state.menuTab) return false;
      const avail = isAvail(d.available);
      if (state.stockFilter === 'avail' && !avail) return false;
      if (state.stockFilter === 'soldout' && avail) return false;
      if (qFold && !HV.fold(`${d.name} ${d.cat || ''} ${d.tab || ''} ${d.id || ''}`).includes(qFold)) return false;
      return true;
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:28px;" class="hv-muted">Không có món ăn nào khớp bộ lọc tìm kiếm.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((d) => {

        const avail = isAvail(d.available);
        const imgUrl = HV.dishImageSrc ? HV.dishImageSrc(d) : HV.imgSrc(d.image_key);
        const price = num(d.price);
        const hasCost = d.cost_price !== null && d.cost_price !== undefined && num(d.cost_price) > 0;
        const cost = hasCost ? num(d.cost_price) : Math.round(price * 0.36);
        const marginPct = price > 0 ? ((price - cost) / price) * 100 : 0;
        const mCls = marginPct >= 60 ? 'is-high' : marginPct >= 45 ? 'is-mid' : 'is-low';
        return `
          <tr data-id="${esc(d.id)}" data-available="${avail ? '1' : '0'}" class="${avail ? '' : 'is-sold-out'}">
            <td>
              <div class="adm-dish-cell">
                <img class="adm-dish-thumb" src="${esc(imgUrl)}" alt="${esc(d.name)}" width="44" height="44" loading="lazy">
                <div class="adm-dish-info">
                  <strong>${esc(d.name)}</strong>
                  ${d.description ? `<small>${esc(d.description)}</small>` : ''}
                  ${renderAllergenPills(d.allergens)}
                </div>
              </div>
            </td>
            <td><div>${esc(d.tab)}</div><small class="adm-muted-sm">${esc(d.cat)}</small></td>
            <td>${esc(d.portion || '1 phần')}</td>
            <td class="is-num"><strong class="hv-num">${esc(HV.vnd(price))}</strong></td>
            <td class="is-num">
              <div class="hv-num" style="font-size:0.8rem">${hasCost ? '' : '~'}${esc(HV.vnd(cost))}</div>
              <span class="adm-margin-badge ${mCls} hv-num">LN ${marginPct.toFixed(0)}%</span>
            </td>
            <td>
              <button type="button" role="switch" aria-checked="${avail ? 'true' : 'false'}" data-available="${avail ? '1' : '0'}" data-act="toggle-stock" data-id="${esc(d.id)}" class="adm-stock-switch">${avail ? 'Còn hàng' : 'Hết món'}</button>
            </td>
            <td class="is-end">
              <div class="adm-row-actions">
                <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="open-bom" data-id="${esc(d.id)}" title="Xem / sửa công thức định lượng">BOM</button>
                <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="edit-dish" data-id="${esc(d.id)}">Sửa / Ảnh</button>
                <button type="button" class="adm-more-btn" data-act="more-dish" data-id="${esc(d.id)}" aria-label="Tuỳ chọn khác cho ${esc(d.name)}">${icon('more', 16) || '⋯'}</button>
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
      const res = await HV.patch(`/api/admin/menu/${encodeURIComponent(dish.id)}`, { available: nextAvail });
      if (Array.isArray(res.items)) state.menu = res.items;
      else if (res.item) dish.available = res.item.available;
      else dish.available = nextAvail;
      renderMenuTable();
      notifyCatalogChanged();
      HV.toast(nextAvail ? `Đã mở bán lại "${dish.name}"` : `Đã báo hết "${dish.name}"`, 'info');
    } catch (err) {
      HV.toast(err.message || 'Không thể cập nhật trạng thái món', 'error');
    }
  }

  async function resetAllStock() {
    try {
      const res = await HV.post('/api/admin/menu/reset-stock', { available: 1 });
      if (Array.isArray(res.items)) state.menu = res.items;
      else await refreshMenu();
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
    $('dish-price').value = dish ? String(num(dish.price) || '') : '';
    if ($('dish-cost-price')) {
      $('dish-cost-price').value = dish && dish.cost_price != null ? String(num(dish.cost_price)) : '';
    }
    $('dish-description').value = dish ? String(dish.description || '') : '';
    const dishAllergens = new Set(parseDishAllergens(dish?.allergens));
    for (const cb of document.querySelectorAll('#dish-allergens-grid input[name="allergen"]')) {
      cb.checked = dishAllergens.has(cb.value);
    }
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
    if ($('dish-danger-zone')) $('dish-danger-zone').hidden = !dish;
    syncDishImageStudioPreview();
    updateDishMarginPreview();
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
      if (!HV.isSafeImageUrl(rawCustomUrl)) {
        HV.toast('URL ảnh đã lưu không hợp lệ', 'error');
        return;
      }
      finalImageUrl = rawCustomUrl;
    }
    const costRaw = ($('dish-cost-price')?.value || '').trim();
    const allergens = Array.from(document.querySelectorAll('#dish-allergens-grid input[name="allergen"]:checked')).map(
      (cb) => cb.value
    );
    const payload = {
      name: $('dish-name').value.trim(),
      tab: $('dish-tab').value,
      cat: $('dish-cat').value.trim() || 'Đặc sản',
      portion: $('dish-portion').value.trim() || '1 phần',
      price: num($('dish-price').value),
      cost_price: costRaw === '' ? null : Math.max(0, Math.round(num(costRaw))),
      image_key: $('dish-image-key').value || 'pho_bo',
      image_url: finalImageUrl,
      description: $('dish-description').value.trim(),
      allergens,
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
            action: { label: 'Hoàn tác', onClick: () => restoreDish(dish.id, dish.name) },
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

  // Sub-tab: Khẩu vị & Topping
  async function loadModifiers(opts = {}) {
    try {
      const res = await HV.get('/api/admin/modifiers');
      state.modifiers = Array.isArray(res.modifiers)
        ? res.modifiers
        : Array.isArray(res.items)
        ? res.items
        : [];
      renderModifiersTable();
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải danh sách topping', 'error');
    }
  }

  function renderModifiersTable() {
    const tbody = $('adm-mod-tbody');
    if (!tbody) return;
    const qFold = HV.fold(state.modSearch);
    const list = state.modifiers.filter((m) => {
      if (state.modKind !== 'all' && m.kind !== state.modKind) return false;
      if (qFold && !HV.fold(`${m.label} ${m.id}`).includes(qFold)) return false;
      return true;
    });

    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:24px;" class="hv-muted">Không có topping / khẩu vị khớp bộ lọc.</td></tr>`;
      return;
    }

    tbody.innerHTML = list
      .map((m) => {
        const avail = m.available === undefined ? true : isAvail(m.available);
        const isTopping = m.kind === 'topping';
        return `
          <tr data-mod-id="${esc(m.id)}" class="${avail ? '' : 'is-sold-out'}">
            <td><strong>${esc(m.label)}</strong><div class="adm-muted-sm">${esc(m.id)}</div></td>
            <td><span class="adm-status-pill ${isTopping ? 'st-info' : 'st-empty'}">${isTopping ? 'Topping / Ăn kèm' : 'Khẩu vị'}</span></td>
            <td class="is-num">
              <input type="number" class="adm-inline-price hv-num" data-mod-price="${esc(m.id)}" min="0" step="1000" value="${num(m.price)}" aria-label="Giá ${esc(m.label)}">
            </td>
            <td>
              <button type="button" role="switch" aria-checked="${avail ? 'true' : 'false'}" data-act="toggle-mod" data-id="${esc(m.id)}" class="adm-stock-switch">${avail ? 'Đang bán' : 'Tạm hết'}</button>
            </td>
            <td class="is-end">
              <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="save-mod-price" data-id="${esc(m.id)}">Lưu giá</button>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  /* ========================================================================
     5. MODULE 4: KHO NGUYÊN LIỆU & LỊCH SỬ NHẬP/XUẤT
     ======================================================================== */
  async function loadInventory(opts = {}) {
    if (!userHasPerm('admin:inventory')) return;
    try {
      const res = await HV.get('/api/admin/inventory');
      state.inventory = Array.isArray(res.ingredients)
        ? res.ingredients
        : Array.isArray(res.items)
        ? res.items
        : [];
      state.inventoryLogs = Array.isArray(res.logs) ? res.logs : [];
      populateInventoryCategories();
      renderInventory();
      updateSidebarBadges();
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải dữ liệu kho nguyên liệu', 'error');
    }
  }

  function populateInventoryCategories() {
    const sel = $('inv-category-filter');
    if (!sel) return;
    const cats = Array.from(new Set(state.inventory.map((i) => i.category).filter(Boolean)));
    const prev = state.invCategory;
    sel.innerHTML =
      `<option value="all">Tất cả nhóm</option>` +
      cats.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    sel.value = cats.includes(prev) ? prev : 'all';
    state.invCategory = sel.value;
  }

  function renderInventory() {
    const tbody = $('inv-tbody');
    const logsBody = $('inv-logs-tbody');
    const total = state.inventory.length;
    const lowItems = state.inventory.filter((i) => num(i.stock_qty) <= num(i.min_qty));
    const totalValue = state.inventory.reduce((sum, i) => sum + num(i.stock_qty) * num(i.unit_cost), 0);

    if ($('inv-kpi-total')) $('inv-kpi-total').textContent = String(total);
    if ($('inv-kpi-low')) $('inv-kpi-low').textContent = String(lowItems.length);
    if ($('inv-kpi-value')) $('inv-kpi-value').textContent = HV.vnd(Math.round(totalValue));

    if (tbody) {
      const qFold = HV.fold(state.invSearch);
      const list = state.inventory.filter((i) => {
        const isLow = num(i.stock_qty) <= num(i.min_qty);
        if (state.invFilter === 'low' && !isLow) return false;
        if (state.invFilter === 'ok' && isLow) return false;
        if (state.invCategory !== 'all' && i.category !== state.invCategory) return false;
        if (qFold && !HV.fold(`${i.name} ${i.category || ''} ${i.supplier || ''}`).includes(qFold)) return false;
        return true;
      });

      if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:24px;" class="hv-muted">Không có nguyên liệu khớp bộ lọc.</td></tr>`;
      } else {
        tbody.innerHTML = list
          .map((i) => {
            const isLow = num(i.stock_qty) <= num(i.min_qty);
            const isCrit = num(i.stock_qty) <= num(i.min_qty) * 0.5;
            return `
              <tr class="${isLow ? 'is-low-stock' : ''}" data-ing-id="${i.id}">
                <td><strong>${esc(i.name)}</strong></td>
                <td>${esc(i.category || 'Chung')}</td>
                <td class="is-num hv-num"><strong style="color:${isCrit ? 'var(--hv-danger-text)' : isLow ? 'var(--hv-amber-text)' : 'var(--hv-ink)'}">${num(i.stock_qty)}</strong> ${esc(i.unit || 'kg')}</td>
                <td class="is-num hv-num">${num(i.min_qty)} ${esc(i.unit || 'kg')}</td>
                <td>${esc(i.supplier || '—')}</td>
                <td class="is-num hv-num">${esc(HV.vnd(i.unit_cost || 0))}</td>
                <td><span class="adm-status-pill ${isCrit ? 'st-danger' : isLow ? 'st-warn' : 'st-ok'}">${isCrit ? 'Cảnh báo gấp' : isLow ? 'Sắp hết' : 'Đủ dùng'}</span></td>
                <td class="is-end">
                  <div class="adm-row-actions">
                    <button type="button" class="hv-btn hv-btn-sm hv-btn-gold" data-act="adjust-ing" data-id="${i.id}">Nhập / Xuất</button>
                    <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="edit-ing" data-id="${i.id}">Sửa</button>
                    <button type="button" class="adm-more-btn" data-act="delete-ing" data-id="${i.id}" aria-label="Xoá ${esc(i.name)}">${icon('trash', 14) || '×'}</button>
                  </div>
                </td>
              </tr>
            `;
          })
          .join('');
      }
    }

    if (logsBody) {
      const ingMap = new Map(state.inventory.map((i) => [String(i.id), i]));
      if (state.inventoryLogs.length === 0) {
        logsBody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:18px;" class="hv-muted">Chưa có lịch sử nhập/xuất kho.</td></tr>`;
      } else {
        logsBody.innerHTML = state.inventoryLogs.slice(0, 30).map((lg) => {
          const ing = ingMap.get(String(lg.ingredient_id));
          const delta = num(lg.delta_qty);
          const lbl = INV_LOG_LABELS[lg.reason] || lg.reason || 'Điều chỉnh';
          const pillCls = lg.reason === 'import' ? 'st-ok' : lg.reason === 'waste' ? 'st-danger' : 'st-info';
          return `
            <tr>
              <td class="hv-num" style="font-size:0.78rem">${esc(HV.formatDateTime(lg.created_at))}</td>
              <td><strong>${esc(lg.ingredient_name || ing?.name || `#${lg.ingredient_id}`)}</strong></td>
              <td><span class="adm-status-pill ${pillCls}">${esc(lbl)}</span></td>
              <td class="is-num hv-num" style="font-weight:700;color:${delta >= 0 ? 'var(--hv-green-text)' : 'var(--hv-danger-text)'}">${delta > 0 ? '+' : ''}${delta} ${esc(ing?.unit || lg.unit || '')}</td>
              <td>${esc(lg.note || '—')}</td>
            </tr>
          `;
        }).join('');
      }
    }
  }

  function openIngredientDialog(ing = null) {
    state.editingIngredient = ing;
    $('dlg-ing-title').textContent = ing ? `Chỉnh sửa: ${ing.name}` : 'Thêm nguyên liệu mới';
    $('ing-edit-id').value = ing ? String(ing.id) : '';
    $('ing-name').value = ing ? String(ing.name || '') : '';
    $('ing-category').value = ing ? String(ing.category || '') : 'Thịt & Hải sản';
    $('ing-unit').value = ing && ing.unit ? ing.unit : 'kg';
    $('ing-stock').value = ing ? String(num(ing.stock_qty)) : '0';
    $('ing-min').value = ing ? String(num(ing.min_qty)) : '2';
    $('ing-cost').value = ing ? String(num(ing.unit_cost)) : '0';
    $('ing-supplier').value = ing ? String(ing.supplier || '') : '';
    openDialog($('dlg-adm-ingredient'));
  }

  async function submitIngredientForm() {
    const id = $('ing-edit-id').value.trim();
    const payload = {
      name: $('ing-name').value.trim(),
      category: $('ing-category').value.trim() || 'Nguyên liệu',
      unit: $('ing-unit').value || 'kg',
      stock_qty: num($('ing-stock').value),
      min_qty: num($('ing-min').value),
      unit_cost: Math.round(num($('ing-cost').value)),
      supplier: $('ing-supplier').value.trim(),
    };
    if (!payload.name) {
      HV.toast('Vui lòng nhập tên nguyên liệu', 'error');
      return;
    }
    try {
      if (id) {
        await HV.patch(`/api/admin/inventory/${encodeURIComponent(id)}`, payload);
        HV.toast(`Đã cập nhật "${payload.name}"`, 'success');
      } else {
        await HV.post('/api/admin/inventory', payload);
        HV.toast(`Đã thêm nguyên liệu "${payload.name}"`, 'success');
      }
      closeDialog($('dlg-adm-ingredient'));
      await loadInventory();
    } catch (err) {
      HV.toast(err.message || 'Không thể lưu nguyên liệu', 'error');
    }
  }

  function openInvAdjustDialog(ing) {
    if (!ing) return;
    $('inv-adj-id').value = String(ing.id);
    $('dlg-inv-adj-title').textContent = `Nhập / Xuất: ${ing.name}`;
    $('inv-adj-info').innerHTML = `Tồn hiện tại: <strong class="hv-num">${num(ing.stock_qty)} ${esc(ing.unit || 'kg')}</strong> · Mức tối thiểu: <span class="hv-num">${num(ing.min_qty)} ${esc(ing.unit || 'kg')}</span>`;
    $('inv-adj-reason').value = 'import';
    $('inv-adj-qty').value = '5';
    $('inv-adj-note').value = '';
    openDialog($('dlg-adm-inv-adjust'));
  }

  async function submitInvAdjustForm() {
    const id = $('inv-adj-id').value.trim();
    const ing = state.inventory.find((x) => String(x.id) === id);
    if (!ing) return;
    const reason = $('inv-adj-reason').value;
    const qty = Math.max(0, num($('inv-adj-qty').value));
    const note = ($('inv-adj-note')?.value || '').trim();
    let delta = qty;
    if (reason === 'usage' || reason === 'waste') delta = -qty;
    else if (reason === 'adjust') delta = Number((qty - num(ing.stock_qty)).toFixed(3));
    try {
      const payload = {
        delta_qty: delta,
        delta,
        reason,
        note,
      };
      if (reason === 'adjust') payload.new_stock_qty = qty;
      await HV.post(`/api/admin/inventory/${encodeURIComponent(id)}/adjust`, payload);
      closeDialog($('dlg-adm-inv-adjust'));
      HV.toast(`Đã cập nhật tồn kho "${ing.name}"`, 'success');
      await loadInventory();
    } catch (err) {
      HV.toast(err.message || 'Không thể điều chỉnh tồn kho', 'error');
    }
  }

  function promptDeleteIngredient(ing) {
    if (!ing) return;
    openConfirmDialog({
      title: 'Xác nhận xoá nguyên liệu',
      entityName: ing.name,
      message: `Nguyên liệu "${ing.name}" cùng lịch sử theo dõi tồn kho sẽ bị xoá khỏi danh mục quản lý.`,
      onConfirm: async () => {
        try {
          await HV.del(`/api/admin/inventory/${encodeURIComponent(ing.id)}`);
          HV.toast(`Đã xoá nguyên liệu "${ing.name}"`, 'success');
          await loadInventory();
        } catch (err) {
          HV.toast(err.message || 'Không thể xoá nguyên liệu', 'error');
        }
      },
    });
  }

  /* ========================================================================
     6. MODULE 5: ĐẶT BÀN & KHÁCH HÀNG (CRM)
     ======================================================================== */
  async function loadReservations(opts = {}) {
    try {
      const res = await HV.get('/api/reservations');
      state.reservations = Array.isArray(res.reservations) ? res.reservations : [];
      renderReservations();
      updateSidebarBadges();
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải lịch đặt bàn', 'error');
    }
  }

  function renderReservations() {
    const tbody = $('resv-tbody');
    if (!tbody) return;
    const qFold = HV.fold(state.resvSearch);
    const tblMap = new Map(state.tables.map((t) => [String(t.id), t]));
    const list = state.reservations.filter((r) => {
      if (state.resvStatus !== 'all' && r.status !== state.resvStatus) return false;
      if (qFold && !HV.fold(`${r.reservation_code || ''} ${r.customer_name || ''} ${r.phone || ''}`).includes(qFold)) return false;
      return true;
    });

    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;" class="hv-muted">Chưa có lịch đặt bàn phù hợp bộ lọc.</td></tr>`;
      return;
    }

    tbody.innerHTML = list
      .map((r) => {
        const assigned = r.table_id ? tblMap.get(String(r.table_id)) : null;
        const stLabel = RESV_STATUS_LABELS[r.status] || r.status;
        const stClass = `st-${r.status || 'confirmed'}`;
        return `
          <tr data-resv-id="${r.id}">
            <td>
              <strong class="hv-num">${esc(r.reservation_code || `#${r.id}`)}</strong>
              <div class="adm-muted-sm hv-num">${esc(r.booking_date || '')} · ${esc(r.booking_time || '')}</div>
            </td>
            <td><strong>${esc(r.customer_name)}</strong><div class="adm-muted-sm hv-num">${esc(r.phone || '')}</div></td>
            <td class="is-num hv-num">${num(r.guest_count)}</td>
            <td>${esc(r.zone || 'Trong nhà')}${assigned ? `<div><strong class="hv-num">Bàn ${esc(assigned.code)}</strong></div>` : ''}</td>
            <td>${esc(r.note || r.occasion || '—')}</td>
            <td><span class="adm-status-pill ${stClass}">${esc(stLabel)}</span></td>
            <td class="is-end">
              <div class="adm-row-actions">
                ${r.status === 'confirmed' ? `<button type="button" class="hv-btn hv-btn-sm hv-btn-gold" data-act="resv-checkin" data-id="${r.id}">Xếp bàn</button>` : ''}
                ${r.status === 'checked_in' ? `<button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="resv-complete" data-id="${r.id}">Hoàn tất</button>` : ''}
                ${r.status === 'confirmed' ? `<button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="resv-cancel" data-id="${r.id}">Hủy</button>` : ''}
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function openReservationDialog() {
    const sel = $('resv-table-code');
    if (sel) {
      const empties = state.tables.filter((t) => t.status === 'empty' && !t.active_order_id);
      sel.innerHTML =
        `<option value="">Chưa gán bàn (xếp sau)</option>` +
        empties.map((t) => `<option value="${esc(t.code)}">Bàn ${esc(t.code)} (${esc(t.zone)} · ${num(t.seats)} ghế)</option>`).join('');
    }
    if ($('resv-name')) $('resv-name').value = '';
    if ($('resv-phone')) $('resv-phone').value = '';
    if ($('resv-date')) $('resv-date').value = state.businessDate || (HV.localIsoDate ? HV.localIsoDate() : new Date().toISOString().slice(0, 10));
    if ($('resv-time')) $('resv-time').value = '19:00';
    if ($('resv-guests')) $('resv-guests').value = '4';
    if ($('resv-note')) $('resv-note').value = '';
    openDialog($('dlg-adm-reservation'));
  }

  async function submitReservationForm() {
    const payload = {
      customer_name: $('resv-name').value.trim(),
      phone: $('resv-phone').value.trim(),
      booking_date: $('resv-date').value,
      booking_time: $('resv-time').value,
      guest_count: num($('resv-guests').value, 2),
      zone: $('resv-zone').value,
      table_code: $('resv-table-code').value || undefined,
      note: $('resv-note').value.trim(),
    };
    try {
      await HV.post('/api/reservations', payload);
      closeDialog($('dlg-adm-reservation'));
      HV.toast(`Đã tạo lịch đặt bàn cho "${payload.customer_name}"`, 'success');
      await Promise.all([loadReservations(), refreshTables()]);
    } catch (err) {
      HV.toast(err.message || 'Không thể tạo lịch đặt bàn', 'error');
    }
  }

  async function loadCustomers(opts = {}) {
    try {
      const res = await HV.get('/api/admin/customers');
      state.customers = Array.isArray(res.customers) ? res.customers : Array.isArray(res.items) ? res.items : [];
      renderCustomers();
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải danh sách khách hàng', 'error');
    }
  }

  function renderCustomers() {
    const tbody = $('cust-tbody');
    if (!tbody) return;
    const qFold = HV.fold(state.custSearch);
    const list = state.customers.filter((c) => {
      if (state.custTier !== 'all' && c.tier !== state.custTier) return false;
      if (qFold && !HV.fold(`${c.name} ${c.phone || ''} ${c.favorite_dish || ''}`).includes(qFold)) return false;
      return true;
    });
    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;" class="hv-muted">Không tìm thấy khách hàng phù hợp.</td></tr>`;
      return;
    }
    tbody.innerHTML = list
      .map((c) => {
        const tier = String(c.tier || 'regular').toLowerCase();
        return `
          <tr data-cust-id="${c.id}">
            <td>
              <div class="adm-avatar-cell">
                <span class="adm-avatar-circle">${esc(initials(c.name))}</span>
                <div>
                  <strong>${esc(c.name)}</strong>
                  <div class="adm-muted-sm hv-num">${esc(c.phone || '')}</div>
                </div>
              </div>
            </td>
            <td><span class="adm-tier-pill tier-${esc(tier)}">${esc(TIER_LABELS[tier] || tier)}</span></td>
            <td class="is-num hv-num">${num(c.visits)}</td>
            <td class="is-num hv-num"><strong>${esc(HV.vnd(c.total_spent || 0))}</strong></td>
            <td class="is-num hv-num">${HV.vndNumber(c.points || 0)}</td>
            <td>${esc(c.favorite_dish || '—')}${c.notes ? `<div class="adm-muted-sm">${esc(c.notes)}</div>` : ''}</td>
            <td class="is-end">
              <div class="adm-row-actions">
                <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="edit-cust" data-id="${c.id}">Sửa</button>
                <button type="button" class="adm-more-btn" data-act="delete-cust" data-id="${c.id}" aria-label="Xoá ${esc(c.name)}">${icon('trash', 14) || '×'}</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function openCustomerDialog(c = null) {
    state.editingCustomer = c;
    $('dlg-cust-title').textContent = c ? `Hồ sơ: ${c.name}` : 'Thêm khách hàng hội viên';
    $('cust-edit-id').value = c ? String(c.id) : '';
    $('cust-name').value = c ? String(c.name || '') : '';
    $('cust-phone').value = c ? String(c.phone || '') : '';
    $('cust-tier').value = c && c.tier ? c.tier : 'regular';
    $('cust-visits').value = c ? String(num(c.visits)) : '1';
    $('cust-points').value = c ? String(num(c.points)) : '0';
    $('cust-favorite').value = c ? String(c.favorite_dish || '') : '';
    $('cust-notes').value = c ? String(c.notes || '') : '';
    openDialog($('dlg-adm-customer'));
  }

  async function submitCustomerForm() {
    const id = $('cust-edit-id').value.trim();
    const payload = {
      name: $('cust-name').value.trim(),
      phone: $('cust-phone').value.trim(),
      tier: $('cust-tier').value,
      visits: num($('cust-visits').value),
      points: num($('cust-points').value),
      favorite_dish: $('cust-favorite').value.trim(),
      notes: $('cust-notes').value.trim(),
    };
    if (!payload.name) {
      HV.toast('Vui lòng nhập tên khách hàng', 'error');
      return;
    }
    try {
      if (id) {
        await HV.patch(`/api/admin/customers/${encodeURIComponent(id)}`, payload);
        HV.toast(`Đã cập nhật khách "${payload.name}"`, 'success');
      } else {
        await HV.post('/api/admin/customers', payload);
        HV.toast(`Đã thêm khách hàng "${payload.name}"`, 'success');
      }
      closeDialog($('dlg-adm-customer'));
      await loadCustomers();
    } catch (err) {
      HV.toast(err.message || 'Không thể lưu khách hàng', 'error');
    }
  }

  function promptDeleteCustomer(c) {
    if (!c) return;
    openConfirmDialog({
      title: 'Xác nhận xoá khách hàng',
      entityName: `${c.name} (${c.phone || ''})`,
      message: 'Hồ sơ hội viên và điểm tích luỹ của khách hàng này sẽ bị gỡ khỏi danh sách CRM.',
      onConfirm: async () => {
        try {
          await HV.del(`/api/admin/customers/${encodeURIComponent(c.id)}`);
          HV.toast(`Đã xoá hồ sơ "${c.name}"`, 'success');
          await loadCustomers();
        } catch (err) {
          HV.toast(err.message || 'Không thể xoá khách hàng', 'error');
        }
      },
    });
  }

  /* ========================================================================
     7. MODULE 6: NHÂN VIÊN & CA TRỰC
     ======================================================================== */
  async function loadStaff(opts = {}) {
    try {
      const res = await HV.get('/api/admin/staff');
      state.staff = Array.isArray(res.staff) ? res.staff : Array.isArray(res.items) ? res.items : [];
      populateAttStaffFilter();
      renderStaff();
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải danh sách nhân viên', 'error');
    }
  }

  function populateAttStaffFilter() {
    const sel = $('att-staff-filter');
    if (!sel) return;
    const prev = state.attStaffId || 'all';
    sel.innerHTML =
      `<option value="all">Tất cả nhân viên</option>` +
      state.staff
        .map((s) => `<option value="${esc(s.id)}">${esc(s.staff_code ? `${s.staff_code} · ${s.name}` : s.name)}</option>`)
        .join('');
    sel.value = state.staff.some((s) => String(s.id) === String(prev)) ? String(prev) : 'all';
    state.attStaffId = sel.value;
  }

  function renderStaff() {
    const tbody = $('staff-tbody');
    const total = state.staff.length;
    const active = state.staff.filter((s) => isAvail(s.active)).length;
    const sc = { morning: 0, afternoon: 0, evening: 0, full: 0 };
    for (const s of state.staff) {
      if (sc[s.shift] !== undefined) sc[s.shift]++;
    }
    if ($('staff-kpi-total')) $('staff-kpi-total').textContent = String(total);
    if ($('staff-kpi-active')) $('staff-kpi-active').textContent = String(active);
    if ($('staff-kpi-shifts')) {
      $('staff-kpi-shifts').textContent = `${sc.morning} / ${sc.afternoon} / ${sc.evening} / ${sc.full}`;
    }

    if (!tbody) return;
    const qFold = HV.fold(state.staffSearch);
    const list = state.staff.filter((s) => {
      if (state.staffRole !== 'all') {
        if (state.staffRole === 'chef' && s.role !== 'chef' && s.role !== 'kitchen') return false;
        else if (state.staffRole !== 'chef' && s.role !== state.staffRole) return false;
      }
      if (qFold && !HV.fold(`${s.staff_code || ''} ${s.name} ${s.phone || ''} ${ROLE_LABELS[s.role] || ''}`).includes(qFold)) return false;
      return true;
    });

    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;" class="hv-muted">Không có nhân viên khớp bộ lọc.</td></tr>`;
      return;
    }

    const amOwner = isCurrentUserOwner();
    const canPerms = canManagePermissions();
    tbody.innerHTML = list
      .map((s) => {
        const on = isAvail(s.active);
        const role = s.role || 'hall';
        const isRowOwner = role === 'owner' || Boolean(s.is_owner);
        const code = s.staff_code || `NV${String(s.id).padStart(2, '0')}`;
        const defaultPin = isAvail(s.must_change_pin);
        const locked = s.locked_until && Date.parse(s.locked_until) > Date.now();
        const protectedFromMe = isRowOwner && !amOwner;
        const customCount = s.custom_permissions && typeof s.custom_permissions === 'object'
          ? Object.keys(s.custom_permissions).length
          : 0;
        const roleCell = isRowOwner
          ? `<span class="adm-owner-full-pill">Chủ quán (Toàn quyền)</span>`
          : `<span class="adm-role-badge role-${esc(role)}">${esc(ROLE_LABELS[role] || role)}</span>${customCount > 0 ? `<div class="adm-muted-sm hv-num">${customCount} tuỳ chỉnh</div>` : ''}`;
        const statusCell = protectedFromMe
          ? `<span class="adm-status-pill st-ok">${on ? 'Đang làm' : 'Tạm nghỉ'}</span>`
          : `<button type="button" role="switch" aria-checked="${on ? 'true' : 'false'}" data-act="toggle-staff" data-id="${s.id}" class="adm-stock-switch">${on ? 'Đang làm' : 'Tạm nghỉ'}</button>`;
        const actionsCell = protectedFromMe
          ? `<span class="adm-muted-sm">Được bảo vệ</span>`
          : `<div class="adm-row-actions">
               ${amOwner ? `<button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="staff-qr-card" data-id="${s.id}">Thẻ QR</button>` : ''}
               ${canPerms && !isRowOwner ? `<button type="button" class="hv-btn hv-btn-sm hv-btn-gold" data-act="staff-perms" data-id="${s.id}">Phân quyền</button>` : ''}
               <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="reset-pin" data-id="${s.id}">Đặt lại PIN</button>
               <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="edit-staff" data-id="${s.id}">Sửa</button>
               ${isRowOwner ? '' : `<button type="button" class="adm-more-btn" data-act="delete-staff" data-id="${s.id}" aria-label="Xoá ${esc(s.name)}">${icon('trash', 14) || '×'}</button>`}
             </div>`;
        return `
          <tr data-staff-id="${s.id}" class="${on ? '' : 'is-sold-out'}">
            <td><span class="adm-staff-code-pill">${esc(code)}</span></td>
            <td>
              <div class="adm-avatar-cell">
                <span class="adm-avatar-circle">${esc(initials(s.name))}</span>
                <div>
                  <strong>${esc(s.name)}</strong>
                  <div class="adm-muted-sm hv-num">${esc(s.phone || '—')}${s.salary_note ? ` · ${esc(s.salary_note)}` : ''}</div>
                </div>
              </div>
            </td>
            <td>${roleCell}</td>
            <td>${esc(SHIFT_LABELS[s.shift] || s.shift || '—')}</td>
            <td>
              ${
                locked
                  ? `<span class="adm-status-pill st-danger">Đang khoá PIN</span>`
                  : defaultPin
                  ? `<span class="adm-pin-warn-pill">PIN mặc định</span>`
                  : `<span class="adm-pin-ok-pill">Đã đổi PIN</span>`
              }
            </td>
            <td>${statusCell}</td>
            <td class="is-end">${actionsCell}</td>
          </tr>
        `;
      })
      .join('');
  }

  function openStaffDialog(s = null) {
    state.editingStaff = s;
    const me = getCurrentStaff();
    const amOwner = isCurrentUserOwner();
    const isSelf = Boolean(s && me && String(s.id) === String(me.id));
    $('dlg-staff-title').textContent = s ? `Chỉnh sửa: ${s.name}` : 'Thêm nhân viên mới';
    $('staff-edit-id').value = s ? String(s.id) : '';
    if ($('staff-code')) {
      $('staff-code').value = s ? String(s.staff_code || '') : '';
      $('staff-code').readOnly = Boolean(s);
    }
    if ($('staff-pin-wrap')) $('staff-pin-wrap').hidden = Boolean(s);
    if ($('staff-pin')) $('staff-pin').value = '';
    $('staff-name').value = s ? String(s.name || '') : '';
    const ownerOpt = $('staff-role-opt-owner');
    if (ownerOpt) ownerOpt.hidden = !amOwner;
    if ($('staff-role')) {
      $('staff-role').value = s && s.role ? s.role : 'hall';
      $('staff-role').disabled = isSelf || (Boolean(s && s.role === 'owner') && !amOwner);
    }
    $('staff-shift').value = s && s.shift ? s.shift : 'morning';
    $('staff-phone').value = s ? String(s.phone || '') : '';
    $('staff-salary-note').value = s ? String(s.salary_note || '') : '';
    openDialog($('dlg-adm-staff'));
  }

  async function submitStaffForm() {
    const id = $('staff-edit-id').value.trim();
    const code = ($('staff-code')?.value || '').trim().toUpperCase();
    const pin = ($('staff-pin')?.value || '').trim();
    const payload = {
      name: $('staff-name').value.trim(),
      role: $('staff-role').value,
      shift: $('staff-shift').value,
      phone: $('staff-phone').value.trim(),
      salary_note: $('staff-salary-note').value.trim(),
    };
    if (!payload.name) {
      HV.toast('Vui lòng nhập họ tên nhân viên', 'error');
      return;
    }
    if (!id) {
      if (!code) {
        HV.toast('Vui lòng nhập mã nhân viên (ví dụ NV09)', 'error');
        return;
      }
      if (!/^\d{4,8}$/.test(pin)) {
        HV.toast('Mã PIN khởi tạo phải gồm 4–8 chữ số', 'error');
        return;
      }
      payload.staff_code = code;
      payload.pin = pin;
    }
    try {
      if (id) {
        await HV.patch(`/api/admin/staff/${encodeURIComponent(id)}`, payload);
        HV.toast(`Đã cập nhật nhân viên "${payload.name}"`, 'success');
      } else {
        await HV.post('/api/admin/staff', payload);
        HV.toast(`Đã thêm nhân viên "${code} · ${payload.name}"`, 'success');
      }
      closeDialog($('dlg-adm-staff'));
      await loadStaff();
    } catch (err) {
      HV.toast(err.message || 'Không thể lưu thông tin nhân viên', 'error');
    }
  }

  function openResetPinDialog(s) {
    if (!s) return;
    $('reset-pin-staff-id').value = String(s.id);
    if ($('reset-pin-target')) {
      $('reset-pin-target').innerHTML = `Nhân viên: <strong>${esc(s.staff_code || `#${s.id}`)} · ${esc(s.name)}</strong> (${esc(ROLE_LABELS[s.role] || s.role)})`;
    }
    if ($('reset-pin-value')) $('reset-pin-value').value = '';
    openDialog($('dlg-adm-reset-pin'));
    setTimeout(() => $('reset-pin-value')?.focus(), 30);
  }

  async function submitResetPin() {
    const id = $('reset-pin-staff-id').value.trim();
    const pin = ($('reset-pin-value')?.value || '').trim();
    if (!/^\d{4,8}$/.test(pin)) {
      HV.toast('Mã PIN mới phải gồm 4–8 chữ số', 'error');
      return;
    }
    if (/^(\d)\1+$/.test(pin)) {
      HV.toast('Không dùng mã PIN lặp cùng một chữ số (VD: 111111)', 'error');
      return;
    }
    const btn = $('btn-submit-reset-pin');
    const run = async () => {
      try {
        await HV.patch(`/api/admin/staff/${encodeURIComponent(id)}`, { pin });
        closeDialog($('dlg-adm-reset-pin'));
        HV.toast('Đã đặt lại PIN & thu hồi các phiên đăng nhập cũ', 'success');
        await Promise.all([loadStaff({ silent: true }), loadAnomalies({ silent: true })]);
      } catch (err) {
        HV.toast(err.message || 'Không thể đặt lại PIN', 'error');
      }
    };
    return HV.withButtonLock ? HV.withButtonLock(btn, run, 'Đang lưu…') : run();
  }

  function fmtMinutes(mins) {
    const m = Math.max(0, Math.round(num(mins)));
    if (m === 0) return '0p';
    const h = Math.floor(m / 60);
    const rem = m % 60;
    if (h === 0) return `${rem}p`;
    return rem > 0 ? `${h}g ${rem}p` : `${h}g`;
  }

  function fmtHours(mins) {
    return `${(Math.max(0, num(mins)) / 60).toFixed(1)}g`;
  }

  function safeCsvCell(val) {
    let s = String(val ?? '');
    if (/^\s*[=+\-@\t\r]/.test(s) && !/^\s*-\d+(\.\d+)?\s*$/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  }

  async function loadAttendance(opts = {}) {
    try {
      const params = {};
      if (state.attDate) params.date = state.attDate;
      if (state.attStaffId && state.attStaffId !== 'all') params.staff_id = state.attStaffId;
      const res = await HV.get('/api/admin/attendance', params);
      state.attendance = Array.isArray(res.items) ? res.items : [];
      state.attendanceLive = Array.isArray(res.live) ? res.live : state.attendance.filter((r) => r.status === 'working' || r.status === 'on_break');
      state.attendanceSummary = res.summary || {};
      renderAttendanceLive();
      renderAttendanceTable();
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải dữ liệu chấm công', 'error');
    }
  }

  function renderAttendanceLive() {
    const grid = $('att-live-grid');
    if (!grid) return;
    const live = state.attendanceLive || [];
    if (!live.length) {
      grid.innerHTML = `<div class="hv-card hv-empty" style="grid-column:1/-1;padding:28px;text-align:center;">Hiện chưa có nhân viên nào chấm công vào ca.</div>`;
      return;
    }
    grid.innerHTML = live
      .map((r) => {
        const isBreak = r.status === 'on_break';
        const elapsedMin = r.clock_in ? Math.max(0, Math.floor((Date.now() - Date.parse(r.clock_in)) / 60000)) : 0;
        const longWarn = elapsedMin >= 720;
        return `
          <article class="adm-live-card ${isBreak ? 'is-break' : ''}">
            <div class="adm-live-head">
              <div class="adm-avatar-cell">
                <span class="adm-avatar-circle">${esc(initials(r.staff_name))}</span>
                <div>
                  <strong>${esc(r.staff_name)}</strong>
                  <div class="adm-muted-sm hv-num">${esc(r.staff_code || '')} · ${esc(ROLE_LABELS[r.role] || r.role || '')}</div>
                </div>
              </div>
              <span class="adm-status-pill ${isBreak ? 'st-warn' : 'st-ok'}">${isBreak ? 'Nghỉ giữa ca' : 'Đang làm'}</span>
            </div>
            <div class="adm-live-meta hv-num">
              <div>Vào ca: <strong>${esc(r.clock_in ? HV.formatDateTime(r.clock_in) : '—')}</strong></div>
              <div>Thời lượng: <strong style="color:${longWarn ? 'var(--hv-danger-text)' : 'var(--hv-ink)'}">${esc(fmtMinutes(elapsedMin))}</strong>${longWarn ? ' (quá 12g)' : ''}</div>
              <div>IP máy chấm: <code>${esc(r.ip_address || '—')}</code></div>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function renderAttendanceTable() {
    const tbody = $('att-tbody');
    const sum = state.attendanceSummary || {};
    const totalMins = sum.totalMinutes !== undefined
      ? num(sum.totalMinutes)
      : num(sum.totalHours) * 60 || state.attendance.reduce((a, r) => a + num(r.worked_minutes), 0);
    const otMins = sum.overtimeMinutes !== undefined
      ? num(sum.overtimeMinutes)
      : num(sum.overtimeHours) * 60 || state.attendance.reduce((a, r) => a + num(r.overtime_minutes), 0);

    if ($('att-kpi-working')) $('att-kpi-working').textContent = String(num(sum.workingCount ?? state.attendanceLive.filter((r) => r.status === 'working').length));
    if ($('att-kpi-break')) $('att-kpi-break').textContent = String(num(sum.onBreakCount ?? state.attendanceLive.filter((r) => r.status === 'on_break').length));
    if ($('att-kpi-hours')) $('att-kpi-hours').textContent = fmtHours(totalMins);
    if ($('att-kpi-ot')) $('att-kpi-ot').textContent = fmtHours(otMins);

    if (!tbody) return;
    if (!state.attendance.length) {
      tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;padding:24px;" class="hv-muted">Không có bản ghi chấm công khớp bộ lọc.</td></tr>`;
      return;
    }

    tbody.innerHTML = state.attendance
      .map((r) => {
        const stCls = r.status === 'working' ? 'st-ok' : r.status === 'on_break' ? 'st-warn' : 'st-empty';
        const stLbl = r.status === 'working' ? 'Đang làm' : r.status === 'on_break' ? 'Nghỉ giữa ca' : 'Đã tan ca';
        const brkText = r.break_start
          ? `${String(r.break_start).slice(11, 16)}${r.break_end ? `–${String(r.break_end).slice(11, 16)}` : '…'}`
          : '—';
        return `
          <tr data-att-id="${r.id}">
            <td>
              <strong>${esc(r.staff_name)}</strong>
              <div class="adm-muted-sm hv-num">${esc(r.staff_code || '')} · ${esc(ROLE_LABELS[r.role] || r.role || '')}</div>
            </td>
            <td class="hv-num" style="font-size:0.79rem">${esc(r.clock_in ? HV.formatDateTime(r.clock_in) : '—')}</td>
            <td class="hv-num" style="font-size:0.79rem">${esc(brkText)}</td>
            <td class="hv-num" style="font-size:0.79rem">${esc(r.clock_out ? HV.formatDateTime(r.clock_out) : '—')}</td>
            <td class="is-num hv-num"><strong>${esc(fmtMinutes(r.worked_minutes))}</strong></td>
            <td class="is-num hv-num">${num(r.overtime_minutes) > 0 ? `<span class="adm-status-pill st-warn">${esc(fmtMinutes(r.overtime_minutes))}</span>` : '—'}</td>
            <td><span class="adm-status-pill ${stCls}">${stLbl}</span></td>
            <td style="font-size:0.75rem">
              <div class="hv-num">${esc(r.ip_address || '—')}</div>
              ${r.adjusted_by_name ? `<div class="adm-muted-sm">Sửa bởi: ${esc(r.adjusted_by_name)}</div>` : ''}
            </td>
            <td class="is-end">
              <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="att-edit" data-id="${r.id}">Điều chỉnh</button>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function toDatetimeLocalValue(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function openAttEditDialog(r) {
    if (!r) return;
    $('att-edit-id').value = String(r.id);
    if ($('att-edit-info')) {
      $('att-edit-info').innerHTML = `<strong>${esc(r.staff_code || '')} · ${esc(r.staff_name)}</strong> (${esc(ROLE_LABELS[r.role] || r.role || '')})`;
    }
    if ($('att-edit-in')) $('att-edit-in').value = toDatetimeLocalValue(r.clock_in);
    if ($('att-edit-out')) $('att-edit-out').value = toDatetimeLocalValue(r.clock_out);
    if ($('att-edit-status')) $('att-edit-status').value = r.status || 'done';
    if ($('att-edit-note')) $('att-edit-note').value = '';
    openDialog($('dlg-adm-att-edit'));
  }

  async function submitAttEdit() {
    const id = $('att-edit-id').value.trim();
    const note = ($('att-edit-note')?.value || '').trim();
    if (!note) {
      HV.toast('Vui lòng nhập lý do điều chỉnh chấm công để lưu nhật ký kiểm toán', 'error');
      return;
    }
    const clockInRaw = $('att-edit-in')?.value || '';
    const clockOutRaw = $('att-edit-out')?.value || '';
    const payload = {
      status: $('att-edit-status')?.value || 'done',
      note,
    };
    if (clockInRaw) payload.clock_in = new Date(clockInRaw).toISOString();
    if (clockOutRaw) payload.clock_out = new Date(clockOutRaw).toISOString();
    try {
      await HV.patch(`/api/admin/attendance/${encodeURIComponent(id)}`, payload);
      closeDialog($('dlg-adm-att-edit'));
      HV.toast('Đã điều chỉnh chấm công và ghi nhật ký kiểm toán', 'success');
      await Promise.all([loadAttendance({ silent: true }), loadAuditLogs({ silent: true })]);
    } catch (err) {
      HV.toast(err.message || 'Không thể điều chỉnh bản ghi chấm công', 'error');
    }
  }

  function exportPayrollCsv() {
    const rows = [
      ['Mã NV', 'Họ tên', 'Vai trò', 'Giờ vào ca', 'Bắt đầu nghỉ', 'Kết thúc nghỉ', 'Giờ tan ca', 'Phút công', 'Phút tăng ca', 'Trạng thái', 'IP', 'Người sửa', 'Ghi chú'],
      ...state.attendance.map((r) => [
        r.staff_code || '',
        r.staff_name || '',
        ROLE_LABELS[r.role] || r.role || '',
        r.clock_in || '',
        r.break_start || '',
        r.break_end || '',
        r.clock_out || '',
        num(r.worked_minutes),
        num(r.overtime_minutes),
        r.status || '',
        r.ip_address || '',
        r.adjusted_by_name || '',
        r.note || '',
      ]),
    ];
    const csv = '\uFEFF' + rows.map((row) => row.map(safeCsvCell).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `huong-viet-bang-cong-${state.attDate || state.businessDate || 'all'}.csv`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    HV.toast('Đã xuất bảng công CSV (an toàn công thức Excel)', 'success');
  }

  function promptDeleteStaff(s) {
    if (!s) return;
    openConfirmDialog({
      title: 'Xác nhận xoá nhân viên',
      entityName: `${s.name} — ${ROLE_LABELS[s.role] || s.role}`,
      message: 'Nhân viên sẽ bị gỡ khỏi danh sách nhân sự. Nếu chỉ nghỉ tạm thời, khuyến nghị chuyển trạng thái sang "Tạm nghỉ".',
      onConfirm: async () => {
        try {
          await HV.del(`/api/admin/staff/${encodeURIComponent(s.id)}`);
          HV.toast(`Đã xoá nhân viên "${s.name}"`, 'success');
          await loadStaff();
        } catch (err) {
          HV.toast(err.message || 'Không thể xoá nhân viên', 'error');
        }
      },
    });
  }

  /* ========================================================================
     8. MODULE 7: KHUYẾN MÃI & VOUCHER
     ======================================================================== */
  async function loadPromotions(opts = {}) {
    try {
      const res = await HV.get('/api/admin/promotions');
      state.promotions = Array.isArray(res.promotions) ? res.promotions : Array.isArray(res.items) ? res.items : [];
      renderPromotions();
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải danh sách voucher', 'error');
    }
  }

  function formatPromoValue(p) {
    return p.type === 'percent' ? `Giảm ${num(p.value)}%` : `Giảm ${HV.vnd(num(p.value))}`;
  }

  function renderPromotions() {
    const grid = $('promos-grid');
    const tbody = $('promos-tbody');

    if (grid) {
      grid.innerHTML = state.promotions
        .map((p) => {
          const on = isAvail(p.active);
          return `
            <article class="adm-promo-card ${on ? '' : 'is-inactive'}">
              <div class="adm-promo-top">
                <span class="adm-promo-code">${esc(p.code)}</span>
                <span class="adm-status-pill ${on ? 'st-ok' : 'st-inactive'}">${on ? 'Đang chạy' : 'Đã tắt'}</span>
              </div>
              <div class="adm-promo-val hv-num">${esc(formatPromoValue(p))}</div>
              <div style="font-weight:600;font-size:0.86rem;color:var(--hv-ink)">${esc(p.name)}</div>
              <div class="adm-promo-meta hv-num">Đơn tối thiểu: ${esc(HV.vnd(p.min_order || 0))} · Đã dùng: ${num(p.used_count)}</div>
              ${p.expires_at ? `<div class="adm-promo-meta hv-num">HSD: ${esc(String(p.expires_at).slice(0, 10))}</div>` : ''}
            </article>
          `;
        })
        .join('');
    }

    if (tbody) {
      if (state.promotions.length === 0) {
        tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:24px;" class="hv-muted">Chưa có voucher khuyến mãi nào.</td></tr>`;
      } else {
        tbody.innerHTML = state.promotions
          .map((p) => {
            const on = isAvail(p.active);
            return `
              <tr data-promo-id="${p.id}" class="${on ? '' : 'is-sold-out'}">
                <td><span class="adm-promo-code">${esc(p.code)}</span></td>
                <td><strong>${esc(p.name)}</strong></td>
                <td class="hv-num"><strong>${esc(formatPromoValue(p))}</strong>${p.max_discount ? `<div class="adm-muted-sm">Tối đa ${esc(HV.vnd(p.max_discount))}</div>` : ''}</td>
                <td class="is-num hv-num">${esc(HV.vnd(p.min_order || 0))}</td>
                <td class="is-num hv-num">${num(p.used_count)}</td>
                <td class="hv-num">${esc(p.expires_at ? String(p.expires_at).slice(0, 10) : 'Không GH')}</td>
                <td>
                  <button type="button" role="switch" aria-checked="${on ? 'true' : 'false'}" data-act="toggle-promo" data-id="${p.id}" class="adm-stock-switch">${on ? 'Đang bật' : 'Đã tắt'}</button>
                </td>
                <td class="is-end">
                  <div class="adm-row-actions">
                    <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="edit-promo" data-id="${p.id}">Sửa</button>
                    <button type="button" class="adm-more-btn" data-act="delete-promo" data-id="${p.id}" aria-label="Xoá ${esc(p.code)}">${icon('trash', 14) || '×'}</button>
                  </div>
                </td>
              </tr>
            `;
          })
          .join('');
      }
    }
  }

  function openPromoDialog(p = null) {
    state.editingPromo = p;
    $('dlg-promo-title').textContent = p ? `Chỉnh sửa voucher: ${p.code}` : 'Tạo voucher mới';
    $('promo-edit-id').value = p ? String(p.id) : '';
    $('promo-code').value = p ? String(p.code || '') : '';
    $('promo-name').value = p ? String(p.name || '') : '';
    $('promo-type').value = p && p.type === 'fixed' ? 'fixed' : 'percent';
    $('promo-value').value = p ? String(num(p.value)) : '';
    $('promo-min-order').value = p ? String(num(p.min_order)) : '0';
    $('promo-max-discount').value = p && p.max_discount ? String(num(p.max_discount)) : '';
    $('promo-expires').value = p && p.expires_at ? String(p.expires_at).slice(0, 10) : '';
    openDialog($('dlg-adm-promo'));
  }

  async function submitPromoForm() {
    const id = $('promo-edit-id').value.trim();
    const maxRaw = ($('promo-max-discount')?.value || '').trim();
    const payload = {
      code: $('promo-code').value.trim().toUpperCase(),
      name: $('promo-name').value.trim(),
      type: $('promo-type').value,
      value: num($('promo-value').value),
      min_order: num($('promo-min-order').value),
      max_discount: maxRaw === '' ? null : num(maxRaw),
      expires_at: $('promo-expires').value || null,
    };
    if (!payload.code || !payload.name || payload.value <= 0) {
      HV.toast('Vui lòng nhập đầy đủ mã, tên và giá trị giảm', 'error');
      return;
    }
    try {
      if (id) {
        await HV.patch(`/api/admin/promotions/${encodeURIComponent(id)}`, payload);
        HV.toast(`Đã cập nhật voucher "${payload.code}"`, 'success');
      } else {
        await HV.post('/api/admin/promotions', payload);
        HV.toast(`Đã tạo voucher "${payload.code}"`, 'success');
      }
      closeDialog($('dlg-adm-promo'));
      await loadPromotions();
    } catch (err) {
      HV.toast(err.message || 'Không thể lưu voucher', 'error');
    }
  }

  function promptDeletePromo(p) {
    if (!p) return;
    openConfirmDialog({
      title: 'Xác nhận xoá voucher',
      entityName: `${p.code} — ${p.name}`,
      message: 'Mã khuyến mãi sẽ bị xoá vĩnh viễn và không còn áp dụng được tại màn hình POS.',
      onConfirm: async () => {
        try {
          await HV.del(`/api/admin/promotions/${encodeURIComponent(p.id)}`);
          HV.toast(`Đã xoá voucher "${p.code}"`, 'success');
          await loadPromotions();
        } catch (err) {
          HV.toast(err.message || 'Không thể xoá voucher', 'error');
        }
      },
    });
  }

  /* ========================================================================
     9. MODULE 8 (SECONDARY): BÀN & MÃ QR (PRESERVED + ORIGIN GUARD)
     ======================================================================== */
  function getEffectiveBaseUrl() {
    const configured = String(state.settings?.qr_base_url || '').trim().replace(/\/+$/, '');
    if (configured) return configured;
    const fromNet = String(state.network?.effectiveQrBaseUrl || '').trim().replace(/\/+$/, '');
    if (fromNet) return fromNet;
    return String(window.location.origin || 'http://localhost:8080').replace(/\/+$/, '');
  }

  function isLocalhostOrigin(urlStr) {
    return /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(String(urlStr || '').trim());
  }

  function safeQrEncode(text, preferredEcc = 'M') {
    if (!QR || typeof QR.encode !== 'function') return null;
    const order = preferredEcc === 'L' ? ['L'] : [preferredEcc, 'M', 'L'].filter((v, i, a) => a.indexOf(v) === i);
    for (const ecc of order) {
      try {
        return QR.encode(text, { ecc });
      } catch (err) {
        if (err && err.code !== 'QR_PAYLOAD_TOO_LARGE') throw err;
      }
    }
    return null;
  }

  function safeQrToSvg(text, opts = {}) {
    if (!QR || typeof QR.toSVG !== 'function') {
      return '<span class="hv-muted" style="font-size:0.75rem">QR chưa sẵn sàng</span>';
    }
    const matrix = safeQrEncode(text, opts.ecc || 'M');
    if (!matrix) {
      return '<span class="hv-muted" style="font-size:0.75rem">Mã QR quá dài</span>';
    }
    return QR.toSVG(matrix, Object.assign({ margin: 4, size: 196, dark: '#000000', light: '#ffffff' }, opts));
  }

  function buildTableQrUrl(tableOrCode) {
    if (tableOrCode && typeof tableOrCode === 'object') {
      if (tableOrCode.qr_url && /^https?:\/\//i.test(String(tableOrCode.qr_url))) {
        return String(tableOrCode.qr_url);
      }
      const base = `${getEffectiveBaseUrl()}/order?ban=${encodeURIComponent(String(tableOrCode.code))}`;
      if (!tableOrCode.qr_token) return base;
      const isRsa = tableOrCode.qr_mode === 'rsa_aes256' || String(tableOrCode.qr_token).length > 200;
      return `${base}&${isRsa ? 'e' : 't'}=${encodeURIComponent(String(tableOrCode.qr_token))}`;
    }
    return `${getEffectiveBaseUrl()}/order?ban=${encodeURIComponent(String(tableOrCode))}`;
  }

  async function rotateTableQr(table) {
    if (!table) return;
    try {
      const res = await HV.post(`/api/admin/tables/${encodeURIComponent(table.id)}/rotate-qr`, {});
      if (res.table) {
        const idx = state.tables.findIndex((t) => Number(t.id) === Number(table.id));
        if (idx >= 0) state.tables[idx] = res.table;
      } else {
        await refreshTables();
      }
      renderTablesGrid();
      if (state.lastPrintJob === 'batch_qr') populatePrintQrSheet(state.tables, false);
      HV.toast(`Đã xoay mã QR mới cho Bàn ${table.code} — mã cũ đã vô hiệu`, 'success');
    } catch (err) {
      HV.toast(err.message || `Không thể xoay QR cho Bàn ${table.code}`, 'error');
    }
  }

  function promptRotateAllQr() {
    openConfirmDialog({
      title: 'Xoay tất cả mã QR bàn?',
      entityName: `Toàn bộ ${state.tables.length} bàn`,
      message: 'Tất cả mã QR cũ đã in hoặc bị chụp lộ lên mạng sẽ NGỪNG hoạt động ngay lập tức. Sau khi xoay, bạn cần in lại bảng mã QR mới cho từng bàn.',
      onConfirm: async () => {
        try {
          const res = await HV.post('/api/admin/tables/rotate-all-qr', {});
          if (Array.isArray(res.tables)) state.tables = res.tables;
          else await refreshTables();
          renderTablesGrid();
          populatePrintQrSheet(state.tables, false);
          HV.toast('Đã xoay mới toàn bộ mã QR bàn', 'success');
        } catch (err) {
          HV.toast(err.message || 'Không thể xoay tất cả mã QR', 'error');
        }
      },
    });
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
      warnEl.hidden = !isLocalhostOrigin(rawConfigured || effective);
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
          .map((c) => `<button type="button" class="hv-chip ${c.url === effective ? 'is-active' : ''}" data-lan-url="${esc(c.url)}">${esc(c.label)}</button>`)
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
      if (state.lastPrintJob === 'batch_qr') populatePrintQrSheet(state.tables, false);
      HV.toast('Đã lưu địa chỉ máy chủ Base URL cho mã QR', 'success');
    } catch (err) {
      HV.toast(err.message || 'Không thể lưu cấu hình Base URL', 'error');
    }
  }

  function compareTables(a, b) {
    const sa = num(a.sort_order), sb = num(b.sort_order);
    if (sa !== sb) return sa - sb;
    return String(a.code).localeCompare(String(b.code), 'vi', { numeric: true });
  }

  function renderTablesGrid() {
    const grid = $('adm-qr-grid');
    if (!grid) return;
    const sorted = [...state.tables].sort(compareTables);
    const occupiedCount = sorted.filter((t) => t.status === 'occupied' || t.status === 'payment_requested' || t.active_order_id != null).length;
    if ($('adm-tbl-total')) $('adm-tbl-total').textContent = String(sorted.length);
    if ($('adm-tbl-occupied')) $('adm-tbl-occupied').textContent = String(occupiedCount);

    const qFold = HV.fold(state.tableSearch);
    const filtered = sorted.filter((t) => {
      if (state.tableZone !== 'all' && t.zone !== state.tableZone) return false;
      if (qFold && !HV.fold(`${t.code} ${t.name || ''} ${t.zone || ''} ban ${t.code}`).includes(qFold)) return false;
      return true;
    });
    if (filtered.length === 0) {
      grid.innerHTML = `<div class="hv-card hv-empty" style="grid-column:1/-1;padding:32px;text-align:center;">Không tìm thấy bàn phù hợp bộ lọc.</div>`;
      return;
    }

    grid.innerHTML = filtered
      .map((t) => {
        const codeStr = String(t.code);
        const customName = t.name && t.name.trim() && t.name.trim() !== `Bàn ${codeStr}` ? t.name.trim() : '';
        const statusKey = t.status || 'empty';
        const statusLabel = HV.TABLE_STATUS_LABELS[statusKey] || 'Trống';
        const qrVer = Math.max(1, num(t.qr_token_version, 1));
        const qrUrl = buildTableQrUrl(t);
        const isRsa = t.qr_mode === 'rsa_aes256' || (t.qr_token && String(t.qr_token).length > 200);
        const svgMarkup = safeQrToSvg(qrUrl, { ecc: 'M', margin: 4, size: 196, dark: '#000000', light: '#ffffff' });
        const modeBadge = isRsa
          ? ` · <b>RSA+AES-256</b>${t.qr_kid ? ` · KID #${num(t.qr_kid)}` : ''}`
          : t.qr_token
          ? ' · <b>HMAC</b>'
          : '';
        const shortUrl = qrUrl.length > 96 ? `${qrUrl.slice(0, 56)}…${qrUrl.slice(-16)}` : qrUrl;
        return `
          <article class="adm-qr-card hv-card" data-code="${esc(codeStr)}" data-table-id="${t.id}">
            <div class="adm-qr-card-top">
              <div class="adm-qr-title-group">
                <span class="adm-qr-code-tag">Bàn ${esc(codeStr)}<span class="adm-qr-ver-badge">v${qrVer}</span></span>
                ${customName ? `<strong class="adm-qr-custom-name">${esc(customName)}</strong>` : ''}
              </div>
              <span class="adm-status-pill st-${esc(statusKey)}">${esc(statusLabel)}</span>
            </div>
            <div class="adm-qr-meta">${esc(t.zone)} · <span class="hv-num">${num(t.seats, 4)}</span> ghế${modeBadge}</div>
            <div class="adm-qr-svg-box">${svgMarkup}</div>
            <code class="adm-qr-url" title="${esc(qrUrl)}">${esc(shortUrl)}</code>
            <div class="adm-qr-actions">
              <button type="button" class="hv-btn hv-btn-sm hv-btn-gold" data-act="download-png" data-id="${t.id}">Tải ảnh QR</button>
              <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="rotate-qr" data-id="${t.id}">Xoay QR</button>
              <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="edit-table" data-id="${t.id}">Sửa</button>
              <button type="button" class="adm-more-btn" data-act="more-table" data-id="${t.id}" aria-label="Tuỳ chọn khác cho Bàn ${esc(codeStr)}">${icon('more', 16) || '⋯'}</button>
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
    const restName = state.storeSettings?.store_name || state.settings?.restaurant_name || 'NHÀ HÀNG HƯƠNG VIỆT';
    const baseUrl = getEffectiveBaseUrl();
    const svgPx = isSingle ? 240 : 168;
    const cardsHtml = list
      .map((t) => {
        const codeStr = String(t.code);
        const customName = t.name && t.name.trim() && t.name.trim() !== `Bàn ${codeStr}` ? ` · ${t.name.trim()}` : '';
        const qrUrl = buildTableQrUrl(t);
        const isRsa = t.qr_mode === 'rsa_aes256' || (t.qr_token && String(t.qr_token).length > 200);
        const svgMarkup = safeQrToSvg(qrUrl, { ecc: 'M', margin: 4, size: svgPx, dark: '#000000', light: '#ffffff' });
        const displayUrl = isRsa
          ? `${baseUrl}/order?ban=${codeStr} (RSA KID #${num(t.qr_kid, state.qrStatus?.tableActiveKid || 1)})`
          : qrUrl;
        return `
          <article class="print-qr-card" data-code="${esc(codeStr)}">
            <div class="print-qr-brand">${esc(restName)}</div>
            <div class="print-qr-table">Bàn ${esc(codeStr)}${esc(customName)}</div>
            <div class="print-qr-meta">${esc(t.zone)} · ${num(t.seats, 4)} ghế</div>
            <div class="print-qr-svg">${svgMarkup}</div>
            <div class="print-qr-hint">Quét mã QR để xem thực đơn &amp; gọi món</div>
            <div class="print-qr-url">${esc(displayUrl)}</div>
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
    if (!QR || typeof QR.encode !== 'function') {
      HV.toast('Bộ tạo mã QR chưa sẵn sàng', 'error');
      return;
    }
    const codeStr = String(table.code);
    const qrUrl = buildTableQrUrl(table);
    const matrixObj = safeQrEncode(qrUrl, 'M');
    if (!matrixObj) {
      HV.toast('Mã QR quá dài — không thể xuất ảnh PNG', 'error');
      return;
    }
    const restName = (state.storeSettings?.store_name || state.settings?.restaurant_name || 'NHÀ HÀNG HƯƠNG VIỆT').toUpperCase();
    const quiet = 4;
    const totalMods = matrixObj.size + quiet * 2;
    const W = 680;
    const modPx = Math.max(4, Math.floor(460 / totalMods));
    const qrBoxPx = modPx * totalMods;
    const ox = Math.floor((W - qrBoxPx) / 2);
    const oy = 172;
    const footerY = oy + qrBoxPx + 42;
    const H = Math.max(760, footerY + 64);

    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 6; ctx.strokeRect(18, 18, W - 36, H - 36);
    ctx.strokeStyle = '#0f766e'; ctx.lineWidth = 2; ctx.strokeRect(28, 28, W - 56, H - 56);
    ctx.fillStyle = '#0f766e'; ctx.textAlign = 'center'; ctx.font = '700 22px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.fillText(restName, W / 2, 74);
    const displayTitle = table.name && table.name.trim() && table.name.trim() !== `Bàn ${codeStr}` ? `BÀN ${codeStr} — ${table.name.trim()}` : `BÀN ${codeStr}`;
    ctx.fillStyle = '#0f172a'; ctx.font = '800 34px "Be Vietnam Pro", system-ui, sans-serif'; ctx.fillText(displayTitle, W / 2, 118);
    ctx.fillStyle = '#475569'; ctx.font = '500 19px "Be Vietnam Pro", system-ui, sans-serif'; ctx.fillText(`${table.zone} · ${num(table.seats, 4)} ghế`, W / 2, 148);
    ctx.fillStyle = '#ffffff'; ctx.fillRect(ox, oy, qrBoxPx, qrBoxPx);
    ctx.fillStyle = '#000000';
    for (let r = 0; r < matrixObj.size; r++) {
      for (let c = 0; c < matrixObj.size; c++) {
        if (matrixObj.modules[r][c]) ctx.fillRect(ox + (c + quiet) * modPx, oy + (r + quiet) * modPx, modPx, modPx);
      }
    }
    ctx.fillStyle = '#0f172a'; ctx.font = '700 20px "Be Vietnam Pro", system-ui, sans-serif'; ctx.fillText('Quét mã QR để xem thực đơn & gọi món tại bàn', W / 2, footerY);
    const isRsa = table.qr_mode === 'rsa_aes256' || (table.qr_token && String(table.qr_token).length > 200);
    const subLine = isRsa
      ? `RSA-2048 + AES-256 · KID #${num(table.qr_kid, state.qrStatus?.tableActiveKid || 1)} · Bàn ${codeStr}`
      : (qrUrl.length > 58 ? qrUrl.slice(0, 55) + '...' : qrUrl);
    ctx.fillStyle = '#475569'; ctx.font = '400 14px monospace'; ctx.fillText(subLine, W / 2, footerY + 28);
    cv.toBlob((blob) => {
      if (!blob) return;
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl; a.download = `QR-Ban-${codeStr.replace(/[^a-zA-Z0-9_-]+/g, '-')}.png`;
      a.style.display = 'none'; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
    }, 'image/png');
  }

  function openTableDialog(table = null) {
    state.editingTable = table || null;
    $('dlg-table-title').textContent = table ? `Chỉnh sửa Bàn ${table.code}` : 'Thêm bàn mới';
    $('tbl-edit-id').value = table ? String(table.id) : '';
    $('tbl-code').value = table ? String(table.code) : '';
    $('tbl-name').value = table ? String(table.name || '') : '';
    $('tbl-zone').value = table && table.zone ? table.zone : 'Sân vườn';
    $('tbl-seats').value = table ? String(num(table.seats, 4)) : '4';
    if ($('tbl-danger-zone')) $('tbl-danger-zone').hidden = !table;
    openDialog($('dlg-table'));
    setTimeout(() => $('tbl-code')?.focus(), 30);
  }

  async function submitTableForm(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    const editId = $('tbl-edit-id').value.trim();
    const code = $('tbl-code').value.trim();
    const name = $('tbl-name').value.trim();
    const payload = { code, zone: $('tbl-zone').value, seats: num($('tbl-seats').value, 4) };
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
      if (state.lastPrintJob === 'batch_qr') populatePrintQrSheet(state.tables, false);
    }
  }

  /* ========================================================================
     10. MODULE 9 (SECONDARY): CÀI ĐẶT QUÁN & OFFLINE VIETQR PREVIEW
     ======================================================================== */
  function emvTag(id, value) {
    const v = String(value || '');
    return id + String(v.length).padStart(2, '0') + v;
  }

  function crc16Ccitt(str) {
    let crc = 0xffff;
    for (let i = 0; i < str.length; i++) {
      crc ^= str.charCodeAt(i) << 8;
      for (let j = 0; j < 8; j++) {
        crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
      }
    }
    return crc.toString(16).toUpperCase().padStart(4, '0');
  }

  function buildVietQrPayload(bankBin, accountNo, amount, addInfo) {
    const bin = String(bankBin || '970436').replace(/\D/g, '') || '970436';
    const acct = String(accountNo || '0123456789').trim() || '0123456789';
    const consumer = emvTag('00', bin) + emvTag('01', acct);
    const merchant = emvTag('00', 'A000000727') + emvTag('01', consumer) + emvTag('02', 'QRIBFTTA');
    let payload =
      emvTag('00', '01') +
      emvTag('01', '12') +
      emvTag('38', merchant) +
      emvTag('53', '704') +
      (amount > 0 ? emvTag('54', String(Math.round(amount))) : '') +
      emvTag('58', 'VN') +
      (addInfo ? emvTag('62', emvTag('08', String(addInfo).slice(0, 25))) : '') +
      '6304';
    return payload + crc16Ccitt(payload);
  }

  function renderVietQrPreview() {
    const bankCode = $('set-bank-name')?.value || state.storeSettings?.bank_name || 'VCB';
    const bin = ($('set-bank-bin')?.value || BANK_BINS[bankCode]?.bin || '970436').trim();
    const acct = ($('set-bank-account')?.value || state.storeSettings?.bank_account || '0123456789').trim();
    const holder = ($('set-bank-holder')?.value || state.storeSettings?.bank_holder || 'NHA HANG HUONG VIET').trim();
    const wifi = ($('set-wifi-name')?.value || state.storeSettings?.wifi_name || 'HuongViet_Guest').trim();
    const wifiPass = ($('set-wifi-pass')?.value || state.storeSettings?.wifi_pass || '').trim();

    if ($('vqr-prev-bank')) $('vqr-prev-bank').textContent = `${BANK_BINS[bankCode]?.name || bankCode} · BIN ${bin}`;
    if ($('vqr-prev-acct')) $('vqr-prev-acct').textContent = acct || '—';
    if ($('vqr-prev-holder')) $('vqr-prev-holder').textContent = holder || '—';
    if ($('vqr-prev-wifi')) $('vqr-prev-wifi').textContent = wifiPass ? `${wifi} / ${wifiPass}` : wifi || '—';

    const box = $('vqr-prev-svg');
    if (box && QR && typeof QR.toSVG === 'function') {
      const payload = buildVietQrPayload(bin, acct, 250000, 'HV BAN 08 250000');
      box.innerHTML = QR.toSVG(payload, { ecc: 'M', margin: 3, size: 190, dark: '#0f172a', light: '#ffffff' });
    }
  }

  async function loadStoreSettings(opts = {}) {
    try {
      const res = await HV.get('/api/admin/settings');
      const s = res.settings || res || {};
      state.storeSettings = s;
      fillStoreSettingsForm(s);
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải cài đặt quán', 'error');
      fillStoreSettingsForm(state.storeSettings);
    }
  }

  function fillStoreSettingsForm(s = {}) {
    if ($('set-store-name')) $('set-store-name').value = s.store_name || state.settings?.restaurant_name || 'Nhà Hàng Hương Việt';
    if ($('set-phone')) $('set-phone').value = s.phone || state.settings?.restaurant_phone || '024 3825 8888';
    if ($('set-address')) $('set-address').value = s.address || state.settings?.restaurant_address || '28 Hàng Bông, Hoàn Kiếm, Hà Nội';
    if ($('set-wifi-name')) $('set-wifi-name').value = s.wifi_name || 'HuongViet_Guest';
    if ($('set-wifi-pass')) $('set-wifi-pass').value = s.wifi_pass || 'huongviet2026';
    if ($('set-vat-pct')) $('set-vat-pct').value = String(s.vat_percent ?? state.settings?.default_vat_rate ?? 8);
    if ($('set-svc-pct')) $('set-svc-pct').value = String(s.service_charge_percent ?? state.settings?.default_service_rate ?? 0);
    if ($('set-receipt-footer')) $('set-receipt-footer').value = s.receipt_footer || 'Cảm ơn Quý khách đã dùng bữa tại Hương Việt!';
    if ($('set-bank-name')) $('set-bank-name').value = s.bank_name && BANK_BINS[s.bank_name] ? s.bank_name : 'VCB';
    if ($('set-bank-bin')) $('set-bank-bin').value = s.bank_bin || BANK_BINS[$('set-bank-name')?.value || 'VCB']?.bin || '970436';
    if ($('set-bank-account')) $('set-bank-account').value = s.bank_account || '0123456789';
    if ($('set-bank-holder')) $('set-bank-holder').value = s.bank_holder || 'NHA HANG HUONG VIET';
    // Wave-6: Drawer & QR Security settings
    if ($('set-drawer-mode')) $('set-drawer-mode').value = s.drawer_mode === 'escpos_lan' ? 'escpos_lan' : 'manual_box';
    if ($('set-drawer-pin')) $('set-drawer-pin').value = String(Number(s.drawer_pin) === 1 ? 1 : 0);
    if ($('set-drawer-host')) $('set-drawer-host').value = s.drawer_printer_host || '';
    if ($('set-drawer-port')) $('set-drawer-port').value = String(num(s.drawer_printer_port, 9100));
    if ($('set-qr-mode')) {
      $('set-qr-mode').value = ['rsa_aes256', 'signed', 'approval_queue', 'open_demo'].includes(s.qr_security_mode)
        ? s.qr_security_mode
        : 'rsa_aes256';
    }
    if ($('set-qr-rot-interval')) $('set-qr-rot-interval').value = String(num(s.qr_rotation_interval_sec, 900));
    if ($('set-qr-rot-grace')) $('set-qr-rot-grace').value = String(num(s.qr_rotation_grace_sec, 180));
    if ($('set-qr-guest-ttl')) $('set-qr-guest-ttl').value = String(num(s.qr_guest_session_ttl_sec, 10800));
    if ($('set-qr-threshold')) $('set-qr-threshold').value = String(num(s.qr_approval_threshold, 1500000));
    if ($('set-qr-max-items')) $('set-qr-max-items').value = String(num(s.qr_max_items, 20));
    if ($('set-qr-max-qty')) $('set-qr-max-qty').value = String(num(s.qr_max_qty_per_line, 10));
    renderVietQrPreview();
    fillFeaturesForm(s);
  }

  async function saveStoreSettings() {
    const btn = $('btn-save-settings');
    const payload = {
      store_name: $('set-store-name')?.value.trim() || 'Nhà Hàng Hương Việt',
      phone: $('set-phone')?.value.trim() || '',
      address: $('set-address')?.value.trim() || '',
      wifi_name: $('set-wifi-name')?.value.trim() || '',
      wifi_pass: $('set-wifi-pass')?.value.trim() || '',
      vat_percent: Math.min(100, Math.max(0, num($('set-vat-pct')?.value, 8))),
      service_charge_percent: Math.min(100, Math.max(0, num($('set-svc-pct')?.value, 0))),
      receipt_footer: $('set-receipt-footer')?.value.trim() || '',
      bank_name: $('set-bank-name')?.value || 'VCB',
      bank_bin: $('set-bank-bin')?.value.trim() || '970436',
      bank_account: $('set-bank-account')?.value.trim() || '',
      bank_holder: $('set-bank-holder')?.value.trim().toUpperCase() || '',
      drawer_mode: $('set-drawer-mode')?.value || 'manual_box',
      drawer_pin: Number($('set-drawer-pin')?.value) === 1 ? 1 : 0,
      drawer_printer_host: $('set-drawer-host')?.value.trim() || '',
      drawer_printer_port: Math.min(65535, Math.max(1, Math.round(num($('set-drawer-port')?.value, 9100)))),
      qr_security_mode: $('set-qr-mode')?.value || 'rsa_aes256',
      qr_rotation_interval_sec: Math.min(3600, Math.max(60, Math.round(num($('set-qr-rot-interval')?.value, 900)))),
      qr_rotation_grace_sec: Math.min(1800, Math.max(0, Math.round(num($('set-qr-rot-grace')?.value, 180)))),
      qr_guest_session_ttl_sec: Math.min(86400, Math.max(60, Math.round(num($('set-qr-guest-ttl')?.value, 10800)))),
      qr_approval_threshold: Math.max(0, Math.round(num($('set-qr-threshold')?.value, 1500000))),
      qr_max_items: Math.min(200, Math.max(1, Math.round(num($('set-qr-max-items')?.value, 20)))),
      qr_max_qty_per_line: Math.min(100, Math.max(1, Math.round(num($('set-qr-max-qty')?.value, 10)))),
    };
    const run = async () => {
      try {
        const res = await HV.patch('/api/admin/settings', payload);
        state.storeSettings = Object.assign({}, state.storeSettings, res.settings || payload);
        renderVietQrPreview();
        HV.toast('Đã lưu cài đặt quán, két tiền & bảo mật QR', 'success');
        loadSecurityPosture({ silent: true });
        loadQrStatus({ silent: true });
        refreshTables().catch(() => {});
      } catch (err) {
        HV.toast(err.message || 'Không thể lưu cài đặt quán', 'error');
      }
    };
    return HV.withButtonLock ? HV.withButtonLock(btn, run, 'Đang lưu…') : run();
  }

  async function testDrawerPulse() {
    const out = $('drawer-test-result');
    try {
      const res = await HV.post('/api/admin/shifts/open-drawer', {
        kind: 'test_pulse',
        reason: 'Kiểm tra xung mở két từ Cài đặt Quán',
      });
      const hex = res.escpos_hex || '1B 70 00 19 FA';
      if (out) {
        out.hidden = false;
        out.textContent = res.dispatched
          ? `Đã gửi xung ESC/POS (${hex}) tới máy in LAN.`
          : `Chế độ ${res.hardware_mode === 'escpos_lan' ? 'ESC/POS LAN' : 'Hộp tiền thủ công'} — Mã xung: ${hex} (${res.message || 'chưa gửi ra phần cứng'})`;
      }
      HV.toast(res.dispatched ? 'Đã phát xung mở két' : `Đã tạo lệnh test ESC/POS (${hex})`, 'info');
      loadDrawerEvents({ silent: true });
    } catch (err) {
      if (out) {
        out.hidden = false;
        out.textContent = err.message || 'Không thể gửi lệnh kiểm tra két tiền';
      }
      HV.toast(err.message || 'Không thể kiểm tra xung mở két', 'error');
    }
  }

  /* ========================================================================
     11. RECEIPT PREVIEW, CONFIRM GUARD & OVERFLOW MENU
     ======================================================================== */
  function buildReceiptPaperHtml(inv) {
    const restName = state.storeSettings?.store_name || state.settings?.restaurant_name || 'NHÀ HÀNG HƯƠNG VIỆT';
    const restAddr = state.storeSettings?.address || state.settings?.restaurant_address || 'Phố Cổ, Hoàn Kiếm, Hà Nội';
    const restPhone = state.storeSettings?.phone || state.settings?.restaurant_phone || '024 3825 8888';
    const footer = state.storeSettings?.receipt_footer || 'Cảm ơn Quý khách đã dùng bữa!';
    const tblText = inv.table_code ? `Bàn ${inv.table_code}${inv.zone ? ` (${inv.zone})` : ''}` : 'Khách mua mang về';
    const pmLabel = HV.PAYMENT_LABELS[inv.payment_method] || inv.payment_method || 'Tiền mặt';
    const items = Array.isArray(inv.items) ? inv.items : [];
    const rowsHtml = items
      .map(
        (it) => `
        <tr>
          <td>${esc(it.dish_name)}</td>
          <td class="r-num">${num(it.qty, 1)}</td>
          <td class="r-num">${esc(HV.vnd(it.unit_price))}</td>
          <td class="r-num">${esc(HV.vnd(it.line_total ?? num(it.unit_price) * num(it.qty)))}</td>
        </tr>
      `
      )
      .join('');
    return `
      <article class="adm-receipt-paper" data-print="receipt">
        <h3>${esc(restName)}</h3>
        <div class="adm-receipt-sub">${esc(restAddr)} · ĐT: ${esc(restPhone)}<br><strong>PHIẾU THANH TOÁN (BẢN LƯU)</strong></div>
        <div class="adm-receipt-meta">
          <div><span>Mã HĐ:</span><strong>${esc(inv.invoice_code)}</strong></div>
          <div><span>Thời gian:</span><span>${esc(HV.formatDateTime(inv.paid_at))}</span></div>
          <div><span>Phục vụ tại:</span><span>${esc(tblText)}</span></div>
          <div><span>Hình thức TT:</span><span>${esc(pmLabel)}</span></div>
          ${inv.cashier_name ? `<div><span>Thu ngân:</span><span>${esc(inv.cashier_name)}</span></div>` : ''}
        </div>
        <table class="adm-receipt-items">
          <thead><tr><th>Món</th><th class="r-num">SL</th><th class="r-num">Đ.Giá</th><th class="r-num">T.Tiền</th></tr></thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div class="adm-receipt-totals">
          <div><span>Tạm tính:</span><span>${esc(HV.vnd(inv.subtotal))}</span></div>
          ${num(inv.discount_amount) > 0 ? `<div><span>Giảm giá:</span><span>-${esc(HV.vnd(inv.discount_amount))}</span></div>` : ''}
          ${num(inv.service_amount) > 0 ? `<div><span>Phí phục vụ (${num(inv.service_rate)}%):</span><span>+${esc(HV.vnd(inv.service_amount))}</span></div>` : ''}
          ${num(inv.vat_amount) > 0 ? `<div><span>Thuế VAT (${num(inv.vat_rate)}%):</span><span>+${esc(HV.vnd(inv.vat_amount))}</span></div>` : ''}
          <div class="adm-receipt-grand"><span>TỔNG THANH TOÁN:</span><span>${esc(HV.vnd(inv.grand_total))}</span></div>
          ${inv.payment_method === 'cash' && num(inv.cash_tendered) > 0 ? `<div><span>Khách đưa:</span><span>${esc(HV.vnd(inv.cash_tendered))}</span></div><div><span>Tiền thừa:</span><span>${esc(HV.vnd(inv.change_due || 0))}</span></div>` : ''}
        </div>
        <div class="adm-receipt-sub" style="margin:10px 0 0;border-top:1px dashed #aaa;padding-top:7px">${esc(footer)}</div>
      </article>
    `;
  }

  async function openInvoiceDetail(invoiceId) {
    try {
      const res = await HV.get(`/api/invoices/${encodeURIComponent(invoiceId)}`);
      const inv = res.invoice || res;
      state.activeInvoiceDetail = inv;
      const html = buildReceiptPaperHtml(inv);
      if ($('dlg-adm-receipt-title')) $('dlg-adm-receipt-title').textContent = `Chi tiết hoá đơn ${inv.invoice_code}`;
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
    if ($('confirm-safety-chk')) $('confirm-safety-chk').checked = false;
    if ($('btn-confirm-ok')) $('btn-confirm-ok').disabled = true;
    state.confirmHideAction = typeof onHideInstead === 'function' ? onHideInstead : null;
    if ($('btn-confirm-hide')) $('btn-confirm-hide').hidden = !state.confirmHideAction;
    state.confirmAction = onConfirm;
    openDialog(dlg);
  }

  function closeMoreMenu() {
    const menu = $('adm-more-menu');
    if (menu) { menu.hidden = true; menu.innerHTML = ''; }
  }

  function openMoreMenu(anchorBtn, items) {
    const menu = $('adm-more-menu');
    if (!menu || !anchorBtn) return;
    menu.innerHTML = items
      .map((it, idx) => `<button type="button" class="adm-more-item${it.danger ? ' is-danger' : ''}" data-more-idx="${idx}">${it.icon || ''}<span>${esc(it.label)}</span></button>`)
      .join('');
    menu.hidden = false;
    const rect = anchorBtn.getBoundingClientRect();
    const mw = menu.offsetWidth || 196, mh = menu.offsetHeight || 110;
    menu.style.left = `${Math.max(8, Math.min(window.innerWidth - mw - 8, rect.right - mw))}px`;
    menu.style.top = `${rect.bottom + mh + 8 > window.innerHeight ? Math.max(8, rect.top - mh - 6) : rect.bottom + 4}px`;
    menu.onclick = (ev) => {
      const btn = ev.target.closest('[data-more-idx]');
      if (!btn) return;
      const hit = items[Number(btn.getAttribute('data-more-idx'))];
      closeMoreMenu();
      if (hit && typeof hit.onClick === 'function') hit.onClick();
    };
  }

  /* ========================================================================
     12. EVENT WIRING
     ======================================================================== */
  function bindEvents() {
    // Sidebar tabs
    const tabList = document.querySelector('.adm-tabs[role="tablist"]');
    if (tabList) {
      tabList.addEventListener('click', (e) => {
        const btn = e.target.closest('.admin-tab[data-tab]');
        if (btn) switchTab(btn.dataset.tab);
      });
    }

    // Sub-tabs
    document.addEventListener('click', (e) => {
      const invSub = e.target.closest('[data-inv-subtab]');
      if (invSub) switchInvSubtab(invSub.dataset.invSubtab);
      const menuSub = e.target.closest('[data-menu-subtab]');
      if (menuSub) switchMenuSubtab(menuSub.dataset.menuSubtab);
      const crmSub = e.target.closest('[data-crm-subtab]');
      if (crmSub) switchCrmSubtab(crmSub.dataset.crmSubtab);
      const staffSub = e.target.closest('[data-staff-subtab]');
      if (staffSub) switchStaffSubtab(staffSub.dataset.staffSubtab);
      const featSub = e.target.closest('[data-feat-subtab]');
      if (featSub) switchFeatSubtab(featSub.dataset.featSubtab);

      const closeBtn = e.target.closest('[data-close-dialog]');
      if (closeBtn) closeDialog($(closeBtn.getAttribute('data-close-dialog')) || closeBtn.closest('dialog'));

      if (!e.target.closest('#adm-more-menu') && !e.target.closest('.adm-more-btn')) closeMoreMenu();
    });

    // Global form submit blocker (sandbox safety; Enter key support)
    for (const f of document.querySelectorAll('form')) {
      f.addEventListener('submit', (e) => e.preventDefault());
    }

    // Confirm modal guard
    $('confirm-safety-chk')?.addEventListener('change', (e) => {
      if ($('btn-confirm-ok')) $('btn-confirm-ok').disabled = !e.target.checked;
    });
    $('btn-confirm-hide')?.addEventListener('click', async () => {
      const fn = state.confirmHideAction; state.confirmHideAction = null; state.confirmAction = null;
      closeDialog($('dlg-confirm'));
      if (fn) await fn();
    });
    $('btn-confirm-ok')?.addEventListener('click', async () => {
      if ($('confirm-safety-chk') && !$('confirm-safety-chk').checked) return;
      const fn = state.confirmAction; state.confirmAction = null; state.confirmHideAction = null;
      closeDialog($('dlg-confirm'));
      if (fn) await fn();
    });

    // Revenue chart tooltip & filters
    const chartSvg = $('rev-svg-chart'), chartTip = $('rev-chart-tooltip');
    if (chartSvg && chartTip) {
      const showTip = (target) => {
        const bar = target && target.closest && target.closest('.adm-chart-bar');
        if (!bar) { chartTip.hidden = true; return; }
        chartTip.innerHTML = `<strong>${esc(HV.vnd(bar.getAttribute('data-bar-rev')))}</strong> · ${esc(bar.getAttribute('data-bar-label'))} (${bar.getAttribute('data-bar-orders')} đơn)`;
        chartTip.hidden = false;
      };
      chartSvg.addEventListener('pointerover', (e) => showTip(e.target));
      chartSvg.addEventListener('click', (e) => showTip(e.target));
      chartSvg.addEventListener('pointerleave', () => { chartTip.hidden = true; });
    }
    $('rev-period-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-period]');
      if (!chip) return;
      state.revPeriod = chip.dataset.period;
      syncRevenuePeriodPickerVisibility();
      loadRevenueReport();
    });
    $('rev-date-input')?.addEventListener('change', (e) => { state.revDate = e.target.value; loadRevenueReport(); });
    $('rev-month-input')?.addEventListener('change', (e) => { state.revMonth = e.target.value; loadRevenueReport(); });
    $('rev-year-input')?.addEventListener('change', (e) => { state.revYear = e.target.value; loadRevenueReport(); });
    $('rev-from-input')?.addEventListener('change', (e) => { state.revFrom = e.target.value; loadRevenueReport(); });
    $('rev-to-input')?.addEventListener('change', (e) => { state.revTo = e.target.value; loadRevenueReport(); });
    $('btn-export-xlsx')?.addEventListener('click', exportRevenueXlsx);
    $('adm-inv-search')?.addEventListener('input', (e) => { state.invoiceSearch = e.target.value; renderInvoicesTable(); });
    $('btn-goto-invoices')?.addEventListener('click', () => switchTab('invoices'));
    $('rev-invoices-tbody')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act="view-invoice"]');
      const tr = e.target.closest('tr[data-invoice-id]');
      const id = btn?.getAttribute('data-id') || tr?.getAttribute('data-invoice-id');
      if (id) openInvoiceDetail(id);
    });
    $('btn-reprint-invoice')?.addEventListener('click', () => {
      if (state.activeInvoiceDetail && $('admin-print-area')) {
        $('admin-print-area').innerHTML = `<div class="print-receipt-wrap">${buildReceiptPaperHtml(state.activeInvoiceDetail)}</div>`;
        state.lastPrintJob = 'receipt';
      }
      window.print();
    });

    // Module 2: Invoices Ledger & Shifts
    $('btn-refresh-invoices-shifts')?.addEventListener('click', () => {
      loadLedgerInvoices();
      loadShifts();
    });
    $('ledger-search')?.addEventListener('input', (e) => { state.ledgerSearch = e.target.value; renderLedgerInvoices(); });
    $('ledger-status-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-inv-status]');
      if (!chip) return;
      state.ledgerStatus = chip.dataset.invStatus;
      for (const b of document.querySelectorAll('#ledger-status-chips [data-inv-status]')) {
        const on = b === chip; b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      renderLedgerInvoices();
    });
    $('ledger-method-filter')?.addEventListener('change', (e) => { state.ledgerMethod = e.target.value; renderLedgerInvoices(); });
    $('ledger-tbody')?.addEventListener('click', (e) => {
      const adjBtn = e.target.closest('button[data-act="adjust-invoice"]');
      if (adjBtn) {
        openAdminInvoiceAdjustDialog(adjBtn.getAttribute('data-id'));
        return;
      }
      const btn = e.target.closest('button[data-act="view-invoice"]');
      const tr = e.target.closest('tr[data-invoice-id]');
      const id = btn?.getAttribute('data-id') || tr?.getAttribute('data-invoice-id');
      if (id) openInvoiceDetail(id);
    });
    $('shift-current-card')?.addEventListener('click', (e) => {
      if (e.target.closest('#btn-open-close-shift')) openCloseShiftDialog();
      if (e.target.closest('#btn-open-new-shift')) openDialog($('dlg-adm-shift-open'));
    });
    $('shift-counted-cash')?.addEventListener('input', updateShiftVariancePreview);
    const lockAdminBtn = (id, fn) => {
      const btn = $(id);
      if (!btn) return;
      btn.addEventListener('click', (ev) => {
        if (HV.withButtonLock) HV.withButtonLock(btn, () => fn(ev));
        else fn(ev);
      });
    };
    lockAdminBtn('btn-submit-shift-close', submitCloseShift);
    lockAdminBtn('btn-submit-shift-open', submitOpenShift);

    // Module 3: Menu & Modifiers
    $('btn-reset-stock')?.addEventListener('click', resetAllStock);
    $('btn-add-dish')?.addEventListener('click', () => openDishDialog(null));
    lockAdminBtn('btn-submit-dish', () => {
      const form = $('form-dish');
      if (form && typeof form.reportValidity === 'function' && !form.reportValidity()) return;
      return submitDishForm(null);
    });
    $('btn-dish-delete-inside')?.addEventListener('click', () => {
      const d = state.editingDish; closeDialog($('dlg-dish')); if (d) promptDeleteDish(d);
    });
    $('dish-price')?.addEventListener('input', updateDishMarginPreview);
    $('dish-cost-price')?.addEventListener('input', updateDishMarginPreview);
    $('dish-image-file')?.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        if ($('dish-img-hint')) $('dish-img-hint').textContent = 'Đang nén ảnh…';
        const dataUrl = await resizeImageFileToDataUrl(file);
        if ($('dish-image-url')) $('dish-image-url').value = dataUrl;
        if ($('dish-image-url-input')) $('dish-image-url-input').value = '';
        if ($('dish-img-hint')) $('dish-img-hint').textContent = `Đã sẵn sàng tải lên (${Math.round(dataUrl.length / 1024)} KB).`;
        syncDishImageStudioPreview();
      } catch (err) {
        if ($('dish-img-hint')) $('dish-img-hint').textContent = err.message || 'Không thể xử lý ảnh';
        HV.toast(err.message || 'Không thể xử lý tệp ảnh', 'error');
      }
    });
    $('dish-image-url-input')?.addEventListener('input', (e) => {
      const val = (e.target.value || '').trim();
      if ($('dish-image-url')) $('dish-image-url').value = val && HV.isSafeImageUrl(val) ? val : '';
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
      if ($('dish-image-key')) $('dish-image-key').value = pick.getAttribute('data-key');
      if ($('dish-image-url')) $('dish-image-url').value = '';
      if ($('dish-image-url-input')) $('dish-image-url-input').value = '';
      if ($('dish-image-file')) $('dish-image-file').value = '';
      syncDishImageStudioPreview();
    });
    $('btn-dish-img-reset')?.addEventListener('click', () => {
      if ($('dish-image-url')) $('dish-image-url').value = '';
      if ($('dish-image-url-input')) $('dish-image-url-input').value = '';
      if ($('dish-image-file')) $('dish-image-file').value = '';
      syncDishImageStudioPreview();
    });
    $('adm-menu-search')?.addEventListener('input', (e) => { state.menuSearch = e.target.value; renderMenuTable(); });
    $('adm-menu-tab-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-menu-tab]');
      if (!chip) return;
      state.menuTab = chip.getAttribute('data-menu-tab');
      for (const b of document.querySelectorAll('#adm-menu-tab-chips [data-menu-tab]')) {
        const on = b === chip; b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      renderMenuTable();
    });
    $('adm-stock-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-stock]');
      if (!chip) return;
      state.stockFilter = chip.getAttribute('data-stock');
      for (const b of document.querySelectorAll('#adm-stock-chips [data-stock]')) {
        const on = b === chip; b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      renderMenuTable();
    });
    $('adm-menu-tbody')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const dish = state.menu.find((d) => d.id === btn.getAttribute('data-id'));
      if (!dish) return;
      const act = btn.getAttribute('data-act');
      if (act === 'toggle-stock') toggleDishStock(dish.id);
      else if (act === 'open-bom') {
        switchMenuSubtab('bom');
        selectBomDish(dish.id);
      }
      else if (act === 'edit-dish') openDishDialog(dish);
      else if (act === 'more-dish') {
        const avail = isAvail(dish.available);
        openMoreMenu(btn, [
          { label: 'Sửa / Đổi ảnh món', icon: icon('image'), onClick: () => openDishDialog(dish) },
          { label: avail ? 'Tạm ẩn (Hết hàng)' : 'Mở bán lại (Còn hàng)', icon: icon('eyeOff'), onClick: () => toggleDishStock(dish.id) },
          { label: 'Xoá món khỏi menu…', danger: true, icon: icon('trash'), onClick: () => promptDeleteDish(dish) },
        ]);
      }
    });
    $('mod-search')?.addEventListener('input', (e) => { state.modSearch = e.target.value; renderModifiersTable(); });
    $('mod-kind-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-mod-kind]');
      if (!chip) return;
      state.modKind = chip.dataset.modKind;
      for (const b of document.querySelectorAll('#mod-kind-chips [data-mod-kind]')) {
        const on = b === chip; b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      renderModifiersTable();
    });
    $('adm-mod-tbody')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const id = btn.dataset.id;
      const mod = state.modifiers.find((m) => m.id === id);
      if (!mod) return;
      try {
        if (btn.dataset.act === 'toggle-mod') {
          const next = !(mod.available === undefined || isAvail(mod.available));
          await HV.patch(`/api/admin/modifiers/${encodeURIComponent(id)}`, { available: next });
          mod.available = next ? 1 : 0;
          renderModifiersTable();
          HV.toast(next ? `Đã mở lại "${mod.label}"` : `Đã tạm hết "${mod.label}"`, 'info');
        } else if (btn.dataset.act === 'save-mod-price') {
          const input = document.querySelector(`[data-mod-price="${CSS.escape ? CSS.escape(id) : id}"]`);
          const price = Math.max(0, Math.round(num(input?.value)));
          await HV.patch(`/api/admin/modifiers/${encodeURIComponent(id)}`, { price });
          mod.price = price;
          HV.toast(`Đã lưu giá "${mod.label}": ${HV.vnd(price)}`, 'success');
        }
      } catch (err) {
        HV.toast(err.message || 'Không thể cập nhật topping', 'error');
      }
    });

    // Module 4: Inventory
    $('btn-toggle-inv-logs')?.addEventListener('click', () => {
      state.invLogsVisible = !state.invLogsVisible;
      if ($('inv-logs-section')) $('inv-logs-section').hidden = !state.invLogsVisible;
    });
    $('btn-add-ingredient')?.addEventListener('click', () => openIngredientDialog(null));
    lockAdminBtn('btn-submit-ingredient', submitIngredientForm);
    lockAdminBtn('btn-submit-inv-adjust', submitInvAdjustForm);
    $('inv-search')?.addEventListener('input', (e) => { state.invSearch = e.target.value; renderInventory(); });
    $('inv-status-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-inv-filter]');
      if (!chip) return;
      state.invFilter = chip.dataset.invFilter;
      for (const b of document.querySelectorAll('#inv-status-chips [data-inv-filter]')) {
        const on = b === chip; b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      renderInventory();
    });
    $('inv-category-filter')?.addEventListener('change', (e) => { state.invCategory = e.target.value; renderInventory(); });
    $('inv-tbody')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const ing = state.inventory.find((i) => String(i.id) === btn.dataset.id);
      if (!ing) return;
      if (btn.dataset.act === 'adjust-ing') openInvAdjustDialog(ing);
      else if (btn.dataset.act === 'edit-ing') openIngredientDialog(ing);
      else if (btn.dataset.act === 'delete-ing') promptDeleteIngredient(ing);
    });

    // Module 5: CRM (Reservations & Customers)
    $('btn-add-reservation')?.addEventListener('click', openReservationDialog);
    lockAdminBtn('btn-submit-reservation', submitReservationForm);
    $('resv-search')?.addEventListener('input', (e) => { state.resvSearch = e.target.value; renderReservations(); });
    $('resv-status-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-resv-status]');
      if (!chip) return;
      state.resvStatus = chip.dataset.resvStatus;
      for (const b of document.querySelectorAll('#resv-status-chips [data-resv-status]')) {
        const on = b === chip; b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      renderReservations();
    });
    $('resv-tbody')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const r = state.reservations.find((x) => String(x.id) === btn.dataset.id);
      if (!r) return;
      const act = btn.dataset.act;
      if (act === 'resv-checkin') {
        const emptyTbl = r.table_id
          ? state.tables.find((t) => String(t.id) === String(r.table_id))
          : state.tables.find((t) => t.status === 'empty' && !t.active_order_id);
        if (!emptyTbl) {
          HV.toast('Không còn bàn trống để xếp khách', 'error');
          return;
        }
        try {
          await HV.post(`/api/reservations/${encodeURIComponent(r.id)}/check-in`, { table_code: emptyTbl.code });
          HV.toast(`Đã xếp ${r.customer_name} vào Bàn ${emptyTbl.code}`, 'success');
          await Promise.all([loadReservations(), refreshTables()]);
        } catch (err) {
          HV.toast(err.message || 'Không thể xếp bàn', 'error');
        }
      } else if (act === 'resv-complete') {
        try {
          await HV.patch(`/api/reservations/${encodeURIComponent(r.id)}`, { status: 'completed' });
          HV.toast(`Đã hoàn tất phiếu đặt bàn ${r.customer_name}`, 'success');
          await loadReservations();
        } catch (err) {
          HV.toast(err.message || 'Không thể hoàn tất', 'error');
        }
      } else if (act === 'resv-cancel') {
        openConfirmDialog({
          title: 'Xác nhận hủy đặt bàn',
          entityName: `${r.customer_name} (${r.booking_date} ${r.booking_time})`,
          message: 'Phiếu đặt bàn sẽ chuyển sang trạng thái Đã hủy và giải phóng bàn đã giữ (nếu có).',
          onConfirm: async () => {
            try {
              await HV.patch(`/api/reservations/${encodeURIComponent(r.id)}`, { status: 'cancelled' });
              HV.toast(`Đã hủy đặt bàn của ${r.customer_name}`, 'info');
              await Promise.all([loadReservations(), refreshTables()]);
            } catch (err) {
              HV.toast(err.message || 'Không thể hủy đặt bàn', 'error');
            }
          },
        });
      }
    });

    $('btn-add-customer')?.addEventListener('click', () => openCustomerDialog(null));
    lockAdminBtn('btn-submit-customer', submitCustomerForm);
    $('cust-search')?.addEventListener('input', (e) => { state.custSearch = e.target.value; renderCustomers(); });
    $('cust-tier-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-tier]');
      if (!chip) return;
      state.custTier = chip.dataset.tier;
      for (const b of document.querySelectorAll('#cust-tier-chips [data-tier]')) {
        const on = b === chip; b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      renderCustomers();
    });
    $('cust-tbody')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const c = state.customers.find((x) => String(x.id) === btn.dataset.id);
      if (!c) return;
      if (btn.dataset.act === 'edit-cust') openCustomerDialog(c);
      else if (btn.dataset.act === 'delete-cust') promptDeleteCustomer(c);
    });

    // Module 6: Staff
    $('btn-add-staff')?.addEventListener('click', () => openStaffDialog(null));
    lockAdminBtn('btn-submit-staff', submitStaffForm);
    $('staff-search')?.addEventListener('input', (e) => { state.staffSearch = e.target.value; renderStaff(); });
    $('staff-role-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-role]');
      if (!chip) return;
      state.staffRole = chip.dataset.role;
      for (const b of document.querySelectorAll('#staff-role-chips [data-role]')) {
        const on = b === chip; b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      renderStaff();
    });
    $('staff-tbody')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const s = state.staff.find((x) => String(x.id) === btn.dataset.id);
      if (!s) return;
      if (btn.dataset.act === 'toggle-staff') {
        const next = isAvail(s.active) ? 0 : 1;
        try {
          await HV.patch(`/api/admin/staff/${encodeURIComponent(s.id)}`, { active: next });
          s.active = next;
          renderStaff();
          HV.toast(`${s.name}: ${next ? 'Đang làm việc' : 'Tạm nghỉ'}`, 'info');
        } catch (err) {
          HV.toast(err.message || 'Không thể cập nhật trạng thái nhân viên', 'error');
        }
      } else if (btn.dataset.act === 'staff-qr-card' && isCurrentUserOwner()) {
        state.staffBadgesSearch = s.staff_code || s.name || '';
        if ($('badges-search')) $('badges-search').value = state.staffBadgesSearch;
        switchStaffSubtab('qr-cards');
      } else if (btn.dataset.act === 'staff-perms') openStaffPermsDialog(s);
      else if (btn.dataset.act === 'reset-pin') openResetPinDialog(s);
      else if (btn.dataset.act === 'edit-staff') openStaffDialog(s);
      else if (btn.dataset.act === 'delete-staff') promptDeleteStaff(s);
    });
    $('role-perms-tbody')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-rmat-role][data-rmat-key]');
      if (!btn || btn.disabled || !isCurrentUserOwner()) return;
      const role = btn.dataset.rmatRole;
      const key = btn.dataset.rmatKey;
      const list = Array.isArray(state.rolePermsDraft[role]) ? state.rolePermsDraft[role] : [];
      const idx = list.indexOf(key);
      if (idx >= 0) list.splice(idx, 1);
      else list.push(key);
      state.rolePermsDraft[role] = list;
      state.dirtyRoles.add(role);
      const next = idx < 0;
      btn.setAttribute('aria-pressed', next ? 'true' : 'false');
      btn.textContent = next ? '✓' : '—';
      updateDirtyPermsHint();
    });
    lockAdminBtn('btn-perms-save-roles', saveRolePermissions);
    $('btn-perms-reset-default')?.addEventListener('click', resetRolePermsToDefault);
    $('sperm-groups-wrap')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-sperm-key][data-state]');
      if (!btn) return;
      const key = btn.dataset.spermKey;
      const st = btn.dataset.state;
      if (st === 'inherit') delete state.spermDraft[key];
      else state.spermDraft[key] = st;
      renderStaffPermsDialog();
    });
    $('btn-sperm-reset-role')?.addEventListener('click', () => {
      state.spermDraft = {};
      renderStaffPermsDialog();
    });
    lockAdminBtn('btn-sperm-save', saveStaffPerms);
    $('btn-submit-reset-pin')?.addEventListener('click', submitResetPin);
    $('btn-refresh-att-live')?.addEventListener('click', () => loadAttendance({ silent: false }));
    $('btn-refresh-attendance')?.addEventListener('click', () => loadAttendance({ silent: false }));
    $('att-date-filter')?.addEventListener('change', (e) => { state.attDate = e.target.value; loadAttendance({ silent: true }); });
    $('btn-att-clear-date')?.addEventListener('click', () => {
      state.attDate = '';
      if ($('att-date-filter')) $('att-date-filter').value = '';
      loadAttendance({ silent: true });
    });
    $('att-staff-filter')?.addEventListener('change', (e) => { state.attStaffId = e.target.value; loadAttendance({ silent: true }); });
    $('att-tbody')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act="att-edit"]');
      if (!btn) return;
      const r = state.attendance.find((x) => String(x.id) === btn.dataset.id);
      if (r) openAttEditDialog(r);
    });
    lockAdminBtn('btn-submit-att-edit', submitAttEdit);
    $('btn-export-payroll-csv')?.addEventListener('click', exportPayrollCsv);

    // Module 7: Promotions
    $('btn-add-promo')?.addEventListener('click', () => openPromoDialog(null));
    lockAdminBtn('btn-submit-promo', submitPromoForm);
    $('promos-tbody')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const p = state.promotions.find((x) => String(x.id) === btn.dataset.id);
      if (!p) return;
      if (btn.dataset.act === 'toggle-promo') {
        const next = isAvail(p.active) ? 0 : 1;
        try {
          await HV.patch(`/api/admin/promotions/${encodeURIComponent(p.id)}`, { active: next });
          p.active = next;
          renderPromotions();
          HV.toast(`Voucher ${p.code}: ${next ? 'Đã bật' : 'Đã tắt'}`, 'info');
        } catch (err) {
          HV.toast(err.message || 'Không thể cập nhật trạng thái voucher', 'error');
        }
      } else if (btn.dataset.act === 'edit-promo') openPromoDialog(p);
      else if (btn.dataset.act === 'delete-promo') promptDeletePromo(p);
    });

    // Module 8: Tables & QR
    lockAdminBtn('btn-save-base-url', () => saveBaseUrl($('qr-base-url')?.value || ''));
    $('lan-ip-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-lan-url]');
      if (!chip) return;
      const url = chip.getAttribute('data-lan-url');
      if ($('qr-base-url')) $('qr-base-url').value = url;
      saveBaseUrl(url);
    });
    $('btn-add-table')?.addEventListener('click', () => openTableDialog(null));
    lockAdminBtn('btn-submit-table', () => {
      const form = $('form-table');
      if (form && typeof form.reportValidity === 'function' && !form.reportValidity()) return;
      return submitTableForm(null);
    });
    $('btn-tbl-delete-inside')?.addEventListener('click', () => {
      const t = state.editingTable; closeDialog($('dlg-table')); if (t) promptDeleteTable(t);
    });
    $('btn-rotate-all-qr')?.addEventListener('click', promptRotateAllQr);
    $('btn-print-all-qr')?.addEventListener('click', () => {
      state.lastPrintJob = 'batch_qr'; populatePrintQrSheet(state.tables, false); window.print();
    });
    $('adm-table-zone-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-zone]');
      if (!chip) return;
      state.tableZone = chip.dataset.zone;
      for (const b of document.querySelectorAll('#adm-table-zone-chips [data-zone]')) {
        const on = b === chip; b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      renderTablesGrid();
    });
    $('adm-table-search')?.addEventListener('input', (e) => { state.tableSearch = e.target.value; renderTablesGrid(); });
    $('adm-qr-grid')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const table = state.tables.find((t) => Number(t.id) === Number(btn.dataset.id));
      if (!table) return;
      const act = btn.dataset.act;
      if (act === 'download-png') downloadTableQrPng(table);
      else if (act === 'print-one') { state.lastPrintJob = 'single_qr'; populatePrintQrSheet([table], true); window.print(); }
      else if (act === 'rotate-qr') rotateTableQr(table);
      else if (act === 'edit-table') openTableDialog(table);
      else if (act === 'more-table') {
        openMoreMenu(btn, [
          { label: 'Xoay mã QR bàn này', icon: icon('refresh'), onClick: () => rotateTableQr(table) },
          { label: 'Sửa thông tin bàn', icon: icon('edit'), onClick: () => openTableDialog(table) },
          { label: 'In mã QR bàn này', icon: icon('printer'), onClick: () => { state.lastPrintJob = 'single_qr'; populatePrintQrSheet([table], true); window.print(); } },
          { label: 'Xoá bàn…', danger: true, icon: icon('trash'), onClick: () => promptDeleteTable(table) },
        ]);
      }
    });

    // Module 9: Store Settings & Live VietQR Preview
    $('set-bank-name')?.addEventListener('change', (e) => {
      const info = BANK_BINS[e.target.value];
      if (info && $('set-bank-bin')) $('set-bank-bin').value = info.bin;
      renderVietQrPreview();
    });
    for (const id of ['set-bank-bin', 'set-bank-account', 'set-bank-holder', 'set-wifi-name', 'set-wifi-pass']) {
      $(id)?.addEventListener('input', renderVietQrPreview);
    }
    $('btn-save-settings')?.addEventListener('click', saveStoreSettings);
    $('btn-save-language')?.addEventListener('click', saveLanguageSettings);
    $('btn-ai-probe')?.addEventListener('click', () => loadAiStatus({ silent: false, probe: true }));
    $('btn-i18n-translate-all')?.addEventListener('click', runTranslateAllMenu);
    $('btn-i18n-test-run')?.addEventListener('click', runTestTranslate);
    $('i18n-test-text')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runTestTranslate();
      }
    });
    $('btn-rotate-rsa-keys')?.addEventListener('click', () =>
      rotateRsaKeysNow({ revokeGrace: false, triggerBtn: $('btn-rotate-rsa-keys') })
    );
    $('btn-tables-rotate-rsa')?.addEventListener('click', () =>
      rotateRsaKeysNow({ revokeGrace: false, triggerBtn: $('btn-tables-rotate-rsa') })
    );

    // M5 Owner-Only Employee QR Card Studio listeners
    $('btn-badges-refresh')?.addEventListener('click', () => loadStaffBadges({ silent: false }));
    $('btn-badges-issue-missing')?.addEventListener('click', issueMissingStaffBadges);
    $('btn-badges-print-all')?.addEventListener('click', () => {
      if (!isCurrentUserOwner()) return;
      const issued = state.staffBadges.filter((b) => b.has_badge && (b.qr_svg || b.svg || b.base45Token));
      if (!issued.length) {
        HV.toast('Chưa có thẻ QR hoạt động nào để in', 'warn');
        return;
      }
      state.lastPrintJob = 'staff_badges';
      populatePrintStaffBadgesSheet(issued, false);
      window.print();
    });
    $('badges-search')?.addEventListener('input', (e) => {
      state.staffBadgesSearch = e.target.value || '';
      renderStaffBadges();
    });
    $('badges-status-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-badge-filter]');
      if (!chip) return;
      state.staffBadgesFilter = chip.dataset.badgeFilter || 'all';
      for (const b of document.querySelectorAll('#badges-status-chips [data-badge-filter]')) {
        const on = b === chip;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      renderStaffBadges();
    });
    $('staff-badges-grid')?.addEventListener('click', handleStaffBadgeGridClick);

    $('btn-test-drawer-pulse')?.addEventListener('click', testDrawerPulse);
    $('btn-refresh-health')?.addEventListener('click', () => loadHealth({ silent: false }));
    $('btn-db-integrity')?.addEventListener('click', runDbIntegrityCheck);
    $('btn-download-backup')?.addEventListener('click', downloadBackupJson);
    $('btn-download-sqlite-backup')?.addEventListener('click', downloadSqliteBackup);
    $('btn-open-restore')?.addEventListener('click', () => $('restore-file-input')?.click());
    $('restore-file-input')?.addEventListener('change', handleRestoreFileSelected);
    $('restore-confirm-chk')?.addEventListener('change', syncRestoreConfirmBtn);
    $('restore-override-pin')?.addEventListener('input', syncRestoreConfirmBtn);
    $('btn-confirm-restore')?.addEventListener('click', submitRestoreBackup);
    $('btn-refresh-sessions')?.addEventListener('click', () => loadActiveSessions({ silent: false }));
    $('btn-revoke-all-sessions')?.addEventListener('click', promptRevokeAllSessions);
    $('sessions-tbody')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act="revoke-session"]');
      if (!btn) return;
      const ref = btn.getAttribute('data-session-ref');
      const label = btn.getAttribute('data-staff-label') || ref;
      if (ref) promptRevokeSession(ref, label);
    });
    $('tog-panic-lockdown')?.addEventListener('click', () => {
      const btn = $('tog-panic-lockdown');
      if (!btn) return;
      const next = btn.getAttribute('aria-checked') !== 'true';
      setSwitchState(btn, next);
    });
    $('btn-save-lockdown')?.addEventListener('click', handleSaveLockdown);

    // Wave-4/5/6: Audit Logs, Security Posture & Anomalies listeners
    $('btn-refresh-audit')?.addEventListener('click', () => {
      loadAuditLogs({ silent: false });
      loadAnomalies({ silent: true });
      loadSecurityPosture({ silent: true });
    });
    $('btn-refresh-anomalies')?.addEventListener('click', () => loadAnomalies({ silent: false }));
    $('btn-refresh-posture')?.addEventListener('click', () => loadSecurityPosture({ silent: false }));
    $('btn-refresh-drawer-events')?.addEventListener('click', () => loadDrawerEvents({ silent: false }));
    $('adm-inv-adj-kind')?.addEventListener('change', syncAdminInvoiceAdjustFields);
    lockAdminBtn('btn-submit-adm-inv-adjust', submitAdminInvoiceAdjust);

    // Wave-7: Feature Toggles, Kitchen Stations & Thank-You Designer listeners
    for (const id of [
      'tog-station-split',
      'tog-kds-voice',
      'tog-qr-group',
      'tog-pay-table',
      'tog-pay-equal',
      'tog-pay-item',
      'tog-pay-tts',
      'tog-ty-show-voucher',
    ]) {
      $(id)?.addEventListener('click', () => {
        const el = $(id);
        const next = el.getAttribute('aria-checked') !== 'true';
        setSwitchState(el, next);
        if (id === 'tog-ty-show-voucher') renderThankYouPreview();
      });
    }
    $('btn-save-features')?.addEventListener('click', saveFeatures);
    lockAdminBtn('btn-save-thankyou', saveThankYou);
    for (const b of document.querySelectorAll('[data-ty-tpl]')) {
      b.addEventListener('click', () => {
        state.thankYouTpl = b.dataset.tyTpl;
        for (const x of document.querySelectorAll('[data-ty-tpl]')) {
          const on = x === b;
          x.classList.toggle('is-active', on);
          x.setAttribute('aria-checked', on ? 'true' : 'false');
        }
        renderThankYouPreview();
      });
    }
    for (const id of ['ty-title-input', 'ty-message-input', 'ty-note-input', 'ty-voucher-input']) {
      $(id)?.addEventListener('input', renderThankYouPreview);
    }
    $('btn-add-station')?.addEventListener('click', () => openStationDialog(null));
    lockAdminBtn('btn-submit-station', submitStationForm);
    lockAdminBtn('btn-assign-station-cat', assignCategoryToStation);
    $('stations-tbody')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const st = state.stations.find((x) => x.id === btn.dataset.id);
      if (!st) return;
      if (btn.dataset.act === 'edit-station') openStationDialog(st);
      else if (btn.dataset.act === 'delete-station') promptDeleteStation(st);
      else if (btn.dataset.act === 'toggle-station') {
        const next = isAvail(st.active ?? 1) ? 0 : 1;
        try {
          await HV.patch(`/api/admin/stations/${encodeURIComponent(st.id)}`, { active: next });
          st.active = next;
          renderStations();
          HV.toast(`${st.name}: ${next ? 'Đang bật' : 'Tạm tắt'}`, 'info');
        } catch (err) {
          HV.toast(err.message || 'Không thể cập nhật khu bếp', 'error');
        }
      }
    });
    $('audit-search')?.addEventListener('input', (e) => { state.auditSearch = e.target.value; renderAuditLogs(); });
    $('audit-action-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-audit-cat]');
      if (!chip) return;
      state.auditFilter = chip.dataset.auditCat;
      for (const b of document.querySelectorAll('#audit-action-chips [data-audit-cat]')) {
        const on = b === chip; b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      renderAuditLogs();
    });

    // Wave-4: BOM Recipe Costing listeners
    $('bom-dish-search')?.addEventListener('input', (e) => { state.bomDishSearch = e.target.value; renderBomDishList(); });
    $('bom-dish-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-bom-dish-id]');
      if (btn) selectBomDish(btn.getAttribute('data-bom-dish-id'));
    });
    $('btn-bom-add-line')?.addEventListener('click', () => {
      if (!state.bomDishId) {
        HV.toast('Vui lòng chọn một món ăn trước', 'warn');
        return;
      }
      if (!state.inventory.length) {
        HV.toast('Chưa có nguyên liệu trong kho để thêm định lượng', 'warn');
        return;
      }
      const existing = new Set(state.bomDraftLines.map((l) => String(l.ingredient_id)));
      const pick = state.inventory.find((i) => !existing.has(String(i.id))) || state.inventory[0];
      state.bomDraftLines.push({ ingredient_id: pick.id, qty_per_portion: 0.1 });
      renderBomEditor();
    });
    $('bom-lines-tbody')?.addEventListener('change', (e) => {
      const sel = e.target.closest('[data-bom-ing-idx]');
      if (sel) {
        const idx = Number(sel.dataset.bomIngIdx);
        if (state.bomDraftLines[idx]) {
          state.bomDraftLines[idx].ingredient_id = sel.value;
          renderBomEditor();
        }
      }
    });
    $('bom-lines-tbody')?.addEventListener('input', (e) => {
      const inp = e.target.closest('[data-bom-qty-idx]');
      if (inp) {
        const idx = Number(inp.dataset.bomQtyIdx);
        if (state.bomDraftLines[idx]) {
          state.bomDraftLines[idx].qty_per_portion = Math.max(0, num(inp.value));
          updateBomTotalsOnly();
        }
      }
    });
    $('bom-lines-tbody')?.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-bom-rm-idx]');
      if (!rm) return;
      const idx = Number(rm.dataset.bomRmIdx);
      state.bomDraftLines.splice(idx, 1);
      renderBomEditor();
    });
    $('btn-bom-save')?.addEventListener('click', saveBomRecipe);
  }

  /* ========================================================================
     13. WAVE-4: AUDIT LOGS, BOM RECIPES & SYSTEM HEALTH / BACKUP
     ======================================================================== */
  const AUDIT_ACTION_META = {
    'auth.login_ok': { label: 'Đăng nhập', cat: 'auth', cls: 'st-ok' },
    'auth.login_fail': { label: 'Sai PIN', cat: 'auth', cls: 'st-warn' },
    'auth.lockout': { label: 'Khoá PIN', cat: 'auth', cls: 'st-danger' },
    'auth.logout': { label: 'Đăng xuất', cat: 'auth', cls: 'st-empty' },
    'auth.pin_change': { label: 'Đổi PIN', cat: 'auth', cls: 'st-info' },
    'auth.pin_reset': { label: 'Đặt lại PIN', cat: 'auth', cls: 'st-warn' },
    'auth.override': { label: 'Duyệt Override', cat: 'auth', cls: 'st-info' },
    'attendance.clock_in': { label: 'Vào ca', cat: 'attendance', cls: 'st-ok' },
    'attendance.break_start': { label: 'Nghỉ giữa ca', cat: 'attendance', cls: 'st-warn' },
    'attendance.break_end': { label: 'Quay lại ca', cat: 'attendance', cls: 'st-info' },
    'attendance.clock_out': { label: 'Tan ca', cat: 'attendance', cls: 'st-empty' },
    'attendance.adjust': { label: 'Sửa chấm công', cat: 'attendance', cls: 'st-warn' },
    'dish.create': { label: 'Thêm món', cat: 'menu', cls: 'st-ok' },
    'dish.update': { label: 'Sửa món', cat: 'menu', cls: 'st-info' },
    'dish.delete': { label: 'Xoá món', cat: 'menu', cls: 'st-danger' },
    'dish.restore': { label: 'Khôi phục món', cat: 'menu', cls: 'st-ok' },
    'table.delete': { label: 'Xoá bàn', cat: 'order', cls: 'st-danger' },
    'order.cancel': { label: 'Huỷ đơn', cat: 'order', cls: 'st-danger' },
    'order.void_item': { label: 'Huỷ món', cat: 'order', cls: 'st-warn' },
    'inventory.adjust': { label: 'Điều chỉnh kho', cat: 'stock', cls: 'st-info' },
    'recipe.update': { label: 'Cập nhật BOM', cat: 'stock', cls: 'st-ok' },
    'shift.open': { label: 'Mở ca', cat: 'shift', cls: 'st-ok' },
    'shift.close': { label: 'Chốt ca', cat: 'shift', cls: 'st-warn' },
    'shift.movement': { label: 'Thu/Chi két', cat: 'shift', cls: 'st-info' },
    'drawer.open': { label: 'Mở két', cat: 'shift', cls: 'st-warn' },
    'drawer.no_sale': { label: 'No-Sale két', cat: 'shift', cls: 'st-danger' },
    'invoice.adjust': { label: 'Điều chỉnh HĐ', cat: 'order', cls: 'st-warn' },
    'table.rotate_qr': { label: 'Xoay QR bàn', cat: 'settings', cls: 'st-info' },
    'table.rotate_all_qr': { label: 'Xoay tất cả QR', cat: 'settings', cls: 'st-warn' },
    'qr.blocked': { label: 'Chặn QR sai', cat: 'auth', cls: 'st-danger' },
    'qr.approve': { label: 'Duyệt đơn QR', cat: 'order', cls: 'st-ok' },
    'qr.reject': { label: 'Từ chối QR', cat: 'order', cls: 'st-warn' },
    'auth.login_qr_ok': { label: 'Đăng nhập thẻ QR', cat: 'auth', cls: 'st-ok' },
    'auth.login_qr_failed': { label: 'Thẻ QR sai / thu hồi', cat: 'auth', cls: 'st-danger' },
    'staff.badge_issued': { label: 'Cấp thẻ QR NV', cat: 'auth', cls: 'st-ok' },
    'staff.badge_revoked': { label: 'Thu hồi thẻ QR NV', cat: 'auth', cls: 'st-danger' },
    'qr.keys_rotated': { label: 'Xoay khóa RSA bàn', cat: 'settings', cls: 'st-info' },
    'settings.language_updated': { label: 'Đổi ngôn ngữ HT', cat: 'settings', cls: 'st-info' },
    'i18n.translate_all': { label: 'Dịch AI thực đơn', cat: 'settings', cls: 'st-ok' },
    'settings.update': { label: 'Đổi cài đặt', cat: 'settings', cls: 'st-info' },
  };

  async function loadSecurityPosture(opts = {}) {
    try {
      const res = await HV.get('/api/admin/security/posture');
      renderSecurityPosture(res.posture || res);
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải cấu hình bảo mật mạng', 'error');
    }
  }

  function renderSecurityPosture(p = {}) {
    const grid = $('audit-posture-grid');
    const badge = $('posture-mode-badge');
    const split = Boolean(p.split_enabled ?? p.network?.split_enabled);
    const net = p.network || p;
    const qrMode = p.qr_security_mode || p.qr?.mode || state.storeSettings?.qr_security_mode || 'signed';
    const drawerMode = p.drawer_mode || p.drawer?.mode || state.storeSettings?.drawer_mode || 'manual_box';
    const cidrs = Array.isArray(net.internal_allowed_cidrs) ? net.internal_allowed_cidrs : [];
    const trustProxy = Boolean(net.trust_proxy);
    const demoHints = Boolean(net.demo_hints_enabled ?? p.demo_hints_enabled);
    const defaultPinCount = num(p.default_pin_count ?? p.defaultPinCount ?? p.default_pins_count);
    const anomalyCount = num(p.anomaly_count ?? p.anomalyCount ?? state.anomalies.length);

    if (badge) {
      badge.className = `adm-status-pill ${split ? 'st-ok' : 'st-info'}`;
      badge.textContent = split ? 'Dual-Port Isolated (Public/Internal)' : 'Single-Port Mode';
    }
    if (!grid) return;
    const qrLabels = {
      rsa_aes256: 'RSA-2048 + AES-256-GCM (Tự xoay)',
      signed: 'Ký HMAC-SHA256',
      approval_queue: 'Hàng đợi duyệt đơn',
      open_demo: 'Mở demo LAN (Rủi ro)',
    };
    const drawerLabels = { manual_box: 'Hộp tiền thủ công', escpos_lan: 'ESC/POS LAN TCP 9100' };
    grid.innerHTML = `
      <div class="adm-health-item">
        <span>Chế độ cách ly mạng</span>
        <strong>${split ? `Dual-Port (:${num(net.public_port, 8080)} / :${num(net.internal_port, 8081)})` : 'Single-Port'}</strong>
      </div>
      <div class="adm-health-item">
        <span>Bảo mật QR bàn</span>
        <strong><span class="adm-status-pill ${qrMode === 'open_demo' ? 'st-danger' : 'st-ok'}">${esc(qrLabels[qrMode] || qrMode)}</span></strong>
      </div>
      <div class="adm-health-item">
        <span>Internal CIDR Guard</span>
        <strong class="hv-num">${cidrs.length ? `${cidrs.length} dải (${esc(cidrs.slice(0, 2).join(', '))}${cidrs.length > 2 ? '…' : ''})` : 'Không giới hạn'}</strong>
      </div>
      <div class="adm-health-item">
        <span>TRUST_PROXY</span>
        <strong><span class="adm-status-pill ${trustProxy ? 'st-warn' : 'st-empty'}">${trustProxy ? 'Bật (Reverse Proxy)' : 'Tắt (Direct IP)'}</span></strong>
      </div>
      <div class="adm-health-item">
        <span>Demo PIN Hints</span>
        <strong><span class="adm-status-pill ${demoHints ? 'st-warn' : 'st-ok'}">${demoHints ? `Bật (${defaultPinCount} PIN mặc định)` : 'Đã tắt'}</span></strong>
      </div>
      <div class="adm-health-item">
        <span>Két tiền / Cảnh báo</span>
        <strong>${esc(drawerLabels[drawerMode] || drawerMode)} · ${anomalyCount} cảnh báo</strong>
      </div>
    `;
  }

  async function loadAnomalies(opts = {}) {
    try {
      const res = await HV.get('/api/admin/security/anomalies');
      state.anomalies = Array.isArray(res.anomalies)
        ? res.anomalies
        : Array.isArray(res.items)
        ? res.items
        : [];
      renderAnomalies();
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể quét cảnh báo bảo mật', 'error');
    }
  }

  function renderAnomalies() {
    const listEl = $('audit-anomalies-list');
    const badge = $('anomaly-count-badge');
    const items = state.anomalies || [];
    if (badge) {
      if (!items.length) {
        badge.className = 'adm-status-pill st-ok hv-num';
        badge.textContent = '0 cảnh báo — An toàn';
      } else {
        const high = items.filter((a) => a.severity === 'high').length;
        badge.className = `adm-status-pill ${high > 0 ? 'st-danger' : 'st-warn'} hv-num`;
        badge.textContent = `${items.length} cảnh báo${high > 0 ? ` (${high} mức Cao)` : ''}`;
      }
    }
    if (!listEl) return;
    if (!items.length) {
      listEl.innerHTML = `<div class="adm-muted-sm" style="padding:6px 2px">Hệ thống không phát hiện bất thường (PIN mặc định, khoá brute-force, huỷ đơn cao hoặc lệch két).</div>`;
      return;
    }
    const sevLabel = { high: 'Cao', medium: 'Trung bình', low: 'Thấp' };
    const sevCls = { high: 'st-danger', medium: 'st-warn', low: 'st-info' };
    listEl.innerHTML = items
      .map((a) => {
        const sev = a.severity === 'high' || a.severity === 'low' ? a.severity : 'medium';
        return `
          <div class="adm-anomaly-row is-${sev}">
            <div style="min-width:0;flex:1 1 260px">
              <strong style="color:var(--hv-ink);font-size:0.86rem">${esc(a.title || a.type || 'Cảnh báo bảo mật')}</strong>
              <div class="adm-muted-sm" style="margin-top:2px">${esc(a.detail || a.message || '')}</div>
            </div>
            <span class="adm-status-pill ${sevCls[sev]}">${esc(sevLabel[sev])}</span>
          </div>
        `;
      })
      .join('');
  }

  async function loadAuditLogs(opts = {}) {
    try {
      const res = await HV.get('/api/admin/audit-logs', { limit: 150 });
      state.auditLogs = Array.isArray(res.items) ? res.items : [];
      renderAuditLogs();
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải nhật ký hoạt động', 'error');
    }
  }

  function renderAuditLogs() {
    const tbody = $('audit-tbody');
    if (!tbody) return;
    const qFold = HV.fold(state.auditSearch);
    const list = state.auditLogs.filter((lg) => {
      const meta = AUDIT_ACTION_META[lg.action] || { label: lg.action, cat: 'other', cls: 'st-empty' };
      if (state.auditFilter !== 'all' && meta.cat !== state.auditFilter) return false;
      if (
        qFold &&
        !HV.fold(
          `${lg.actor || ''} ${lg.actor_code || ''} ${lg.actor_name || ''} ${lg.authorizer_name || ''} ${lg.ip_address || ''} ${lg.action || ''} ${meta.label} ${lg.entity_type || ''} ${lg.entity_id || ''} ${lg.detail || ''}`
        ).includes(qFold)
      ) {
        return false;
      }
      return true;
    });
    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;" class="hv-muted">Chưa có nhật ký hoạt động khớp bộ lọc.</td></tr>`;
      return;
    }
    tbody.innerHTML = list
      .map((lg) => {
        const meta = AUDIT_ACTION_META[lg.action] || { label: lg.action || 'Thao tác', cls: 'st-empty' };
        const ent = [lg.entity_type, lg.entity_id].filter(Boolean).join(' #');
        const actorDisplay = lg.actor_code
          ? `${lg.actor_code} · ${lg.actor_name || lg.actor || ''}`
          : lg.actor_name || lg.actor || 'Hệ thống';
        const authDisplay = lg.authorizer_name
          ? `<span class="adm-status-pill st-info">${esc(lg.authorizer_name)}</span>`
          : '<span class="adm-muted-sm">—</span>';
        return `
          <tr>
            <td class="hv-num" style="font-size:0.78rem;white-space:nowrap">${esc(HV.formatDateTime(lg.created_at))}</td>
            <td><strong>${esc(actorDisplay)}</strong>${lg.actor_role ? `<div class="adm-muted-sm">${esc(ROLE_LABELS[lg.actor_role] || lg.actor_role)}</div>` : ''}</td>
            <td>${authDisplay}</td>
            <td class="hv-num" style="font-size:0.76rem"><code>${esc(lg.ip_address || '—')}</code></td>
            <td><span class="adm-status-pill ${meta.cls}">${esc(meta.label)}</span></td>
            <td class="hv-num" style="font-size:0.78rem">${esc(ent || '—')}</td>
            <td style="font-size:0.82rem">${esc(lg.detail || '—')}</td>
          </tr>
        `;
      })
      .join('');
  }

  async function loadRecipes(opts = {}) {
    try {
      const [recRes] = await Promise.all([
        HV.get('/api/admin/recipes'),
        state.inventory.length || !userHasPerm('admin:inventory') ? Promise.resolve() : loadInventory({ silent: true }),
      ]);
      const map = {};
      if (recRes && recRes.recipesByDish && typeof recRes.recipesByDish === 'object') {
        Object.assign(map, recRes.recipesByDish);
      }
      if (Array.isArray(recRes?.dishes)) {
        for (const d of recRes.dishes) {
          if (d && d.id && Array.isArray(d.lines)) map[d.id] = d.lines;
        }
      }
      state.recipesByDish = map;
      if (!state.bomDishId) {
        const firstWithRecipe = state.menu.find((d) => Array.isArray(map[d.id]) && map[d.id].length > 0);
        state.bomDishId = firstWithRecipe ? firstWithRecipe.id : (state.menu[0]?.id || '');
      }
      selectBomDish(state.bomDishId, { keepDraft: false });
      renderBomDishList();
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải công thức định lượng (BOM)', 'error');
    }
  }

  function selectBomDish(dishId, opts = {}) {
    state.bomDishId = String(dishId || '');
    const rawLines = state.recipesByDish[state.bomDishId];
    if (!opts.keepDraft) {
      state.bomDraftLines = Array.isArray(rawLines)
        ? rawLines.map((l) => ({
            ingredient_id: l.ingredient_id,
            qty_per_portion: num(l.qty_per_portion),
          }))
        : [];
    }
    renderBomDishList();
    renderBomEditor();
  }

  function renderBomDishList() {
    const listEl = $('bom-dish-list');
    if (!listEl) return;
    const withRecipeCount = state.menu.filter((d) => Array.isArray(state.recipesByDish[d.id]) && state.recipesByDish[d.id].length > 0).length;
    if ($('bom-recipe-count')) $('bom-recipe-count').textContent = `${withRecipeCount} món có CT`;

    const qFold = HV.fold(state.bomDishSearch);
    const items = state.menu.filter((d) => {
      if (d.active === 0 || d.active === false) return false;
      if (qFold && !HV.fold(`${d.name} ${d.cat || ''} ${d.tab || ''}`).includes(qFold)) return false;
      return true;
    });

    listEl.innerHTML = items
      .map((d) => {
        const cnt = Array.isArray(state.recipesByDish[d.id]) ? state.recipesByDish[d.id].length : 0;
        const active = d.id === state.bomDishId;
        return `
          <button type="button" class="adm-bom-dish-btn ${active ? 'is-active' : ''}" data-bom-dish-id="${esc(d.id)}" role="option" aria-selected="${active ? 'true' : 'false'}">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(d.name)}</span>
            <span class="adm-bom-dish-meta ${cnt > 0 ? 'has-recipe' : ''} hv-num">${cnt > 0 ? `${cnt} NL` : 'Trống'}</span>
          </button>
        `;
      })
      .join('');
  }

  function computeBomCost() {
    const ingMap = new Map(state.inventory.map((i) => [String(i.id), i]));
    let total = 0;
    for (const line of state.bomDraftLines) {
      const ing = ingMap.get(String(line.ingredient_id));
      if (ing) total += num(line.qty_per_portion) * num(ing.unit_cost);
    }
    return Math.round(total);
  }

  function updateBomTotalsOnly() {
    const dish = state.menu.find((d) => d.id === state.bomDishId);
    const price = num(dish?.price);
    const cost = computeBomCost();
    const fcPct = price > 0 ? (cost / price) * 100 : 0;
    if ($('bom-kpi-price')) $('bom-kpi-price').textContent = HV.vnd(price);
    if ($('bom-kpi-cost')) $('bom-kpi-cost').textContent = HV.vnd(cost);
    if ($('bom-kpi-fc')) $('bom-kpi-fc').textContent = price > 0 && cost > 0 ? `${fcPct.toFixed(1)}%` : '—';
    const card = $('bom-kpi-fc-card');
    if (card) {
      card.classList.remove('is-ok', 'is-danger');
      if (cost > 0 && price > 0) {
        if (fcPct < 35) card.classList.add('is-ok');
        else if (fcPct > 40) card.classList.add('is-danger');
      }
    }
    const ingMap = new Map(state.inventory.map((i) => [String(i.id), i]));
    for (const td of document.querySelectorAll('#bom-lines-tbody [data-bom-line-total]')) {
      const idx = Number(td.getAttribute('data-bom-line-total'));
      const line = state.bomDraftLines[idx];
      const ing = line ? ingMap.get(String(line.ingredient_id)) : null;
      td.textContent = HV.vnd(Math.round(num(line?.qty_per_portion) * num(ing?.unit_cost)));
    }
  }

  function renderBomEditor() {
    const dish = state.menu.find((d) => d.id === state.bomDishId);
    if ($('bom-active-dish-title')) {
      $('bom-active-dish-title').textContent = dish ? `${dish.name} (${HV.vnd(dish.price)})` : 'Chọn một món bên trái';
    }
    const tbody = $('bom-lines-tbody');
    if (!tbody) return;
    if (!dish) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:20px;" class="hv-muted">Chọn một món ăn bên trái để xem hoặc chỉnh sửa định lượng.</td></tr>`;
      updateBomTotalsOnly();
      return;
    }
    if (!state.bomDraftLines.length) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:22px;" class="hv-muted">Chưa có nguyên liệu nào trong công thức. Nhấn <strong>+ Thêm nguyên liệu</strong> để thiết lập BOM.</td></tr>`;
      updateBomTotalsOnly();
      return;
    }
    const ingMap = new Map(state.inventory.map((i) => [String(i.id), i]));
    const optionsHtml = (selectedId) =>
      state.inventory
        .map((i) => `<option value="${esc(i.id)}" ${String(i.id) === String(selectedId) ? 'selected' : ''}>${esc(i.name)} (${esc(i.unit)})</option>`)
        .join('');

    tbody.innerHTML = state.bomDraftLines
      .map((line, idx) => {
        const ing = ingMap.get(String(line.ingredient_id));
        const unit = ing?.unit || '—';
        const unitCost = num(ing?.unit_cost);
        const lineTotal = Math.round(num(line.qty_per_portion) * unitCost);
        return `
          <tr>
            <td><select class="hv-select hv-input-sm adm-bom-ing-select" data-bom-ing-idx="${idx}" aria-label="Nguyên liệu dòng ${idx + 1}">${optionsHtml(line.ingredient_id)}</select></td>
            <td class="is-num"><input type="number" class="adm-bom-qty-input hv-num" data-bom-qty-idx="${idx}" min="0" step="0.01" value="${num(line.qty_per_portion)}" aria-label="Định lượng dòng ${idx + 1}"></td>
            <td>${esc(unit)}</td>
            <td class="is-num hv-num">${esc(HV.vnd(unitCost))}</td>
            <td class="is-num hv-num" data-bom-line-total="${idx}">${esc(HV.vnd(lineTotal))}</td>
            <td class="is-end"><button type="button" class="adm-more-btn" data-bom-rm-idx="${idx}" aria-label="Xoá dòng">${icon('trash', 14) || '×'}</button></td>
          </tr>
        `;
      })
      .join('');
    updateBomTotalsOnly();
  }

  async function saveBomRecipe() {
    if (!state.bomDishId) return;
    const sync_cost_price = Boolean($('bom-sync-cost-chk')?.checked);
    const lines = state.bomDraftLines
      .filter((l) => l.ingredient_id && num(l.qty_per_portion) > 0)
      .map((l) => ({ ingredient_id: l.ingredient_id, qty_per_portion: num(l.qty_per_portion) }));
    try {
      const res = await HV.put(`/api/admin/recipes/${encodeURIComponent(state.bomDishId)}`, {
        lines,
        sync_cost_price,
      });
      state.recipesByDish[state.bomDishId] = Array.isArray(res.lines) ? res.lines : lines;
      if (sync_cost_price) {
        await refreshMenu();
      }
      renderBomDishList();
      renderBomEditor();
      HV.toast(
        sync_cost_price
          ? `Đã lưu công thức & đồng bộ giá vốn (${HV.vnd(res.bom_cost ?? computeBomCost())})`
          : 'Đã lưu công thức định lượng (BOM)',
        'success'
      );
    } catch (err) {
      HV.toast(err.message || 'Không thể lưu công thức BOM', 'error');
    }
  }

  function formatUptime(sec) {
    const s = Math.max(0, Math.floor(num(sec)));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}p ${s % 60}s`;
    const h = Math.floor(m / 60);
    return `${h}g ${m % 60}p`;
  }

  async function loadHealth(opts = {}) {
    try {
      const h = await HV.get('/api/health');
      state.health = h;
      const c = h.counts || {};
      if ($('health-status')) {
        $('health-status').innerHTML = `<span class="adm-status-pill st-ok">${h.status === 'healthy' ? 'Hoạt động tốt' : esc(h.status || 'OK')}</span>`;
      }
      if ($('health-storage')) {
        $('health-storage').textContent = `${String(h.storage || 'sqlite').toUpperCase()} · v${h.version || '2.0.0'}`;
      }
      if ($('health-uptime')) $('health-uptime').textContent = formatUptime(h.uptimeSec || 0);
      if ($('health-catalog')) $('health-catalog').textContent = `${num(c.dishes)} món / ${num(c.tables)} bàn`;
      if ($('health-ops')) $('health-ops').textContent = `${num(c.openOrders)} đơn mở / ${num(c.lowStock)} sắp hết`;
    } catch (err) {
      if ($('health-status')) {
        $('health-status').innerHTML = `<span class="adm-status-pill st-danger">Không phản hồi</span>`;
      }
      if (!opts.silent) HV.toast(err.message || 'Không thể kiểm tra sức khoẻ hệ thống', 'error');
    }
  }

  async function downloadBackupJson() {
    try {
      const res = await fetch('/api/admin/backup', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const d = state.businessDate || (HV.localIsoDate ? HV.localIsoDate() : new Date().toISOString().slice(0, 10));
      a.href = url;
      a.download = `huong-viet-backup-${d}.json`;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      HV.toast('Đã tải xuống bản sao lưu hệ thống (.json)', 'success');
    } catch (err) {
      HV.toast(err.message || 'Không thể tải bản sao lưu', 'error');
    }
  }

  /* -------- Red-Team Wave: DB Integrity, SQLite Snapshot, Restore, Sessions & Lockdown -------- */
  let pendingRestorePayload = null;

  function isOwnerSession() {
    return Boolean(HV.auth && typeof HV.auth.isOwner === 'function' && HV.auth.isOwner());
  }

  function applyOwnerEmergencyControls() {
    const owner = isOwnerSession();
    if ($('btn-download-sqlite-backup')) $('btn-download-sqlite-backup').hidden = !owner;
    if ($('btn-open-restore')) $('btn-open-restore').hidden = !owner;
    if ($('btn-revoke-all-sessions')) $('btn-revoke-all-sessions').hidden = !owner;
    if ($('wrap-lockdown-revoke-sessions')) $('wrap-lockdown-revoke-sessions').hidden = !owner;
    if ($('wrap-lockdown-rotate-qr')) $('wrap-lockdown-rotate-qr').hidden = !owner;
  }

  async function runDbIntegrityCheck() {
    const btn = $('btn-db-integrity');
    const el = $('health-integrity');
    const run = async () => {
      if (el) el.innerHTML = `<span class="adm-status-pill st-info">Đang kiểm tra…</span>`;
      try {
        const res = await HV.post('/api/admin/db/integrity-check', {});
        const ok = Boolean(res && res.ok && String(res.integrity || 'ok').toLowerCase() === 'ok');
        const fkCount = Array.isArray(res?.foreign_key_issues) ? res.foreign_key_issues.length : 0;
        const sizeKb = res?.db_size_bytes ? `${Math.round(res.db_size_bytes / 1024)} KB` : '';
        if (el) {
          el.innerHTML = ok && fkCount === 0
            ? `<span class="adm-status-pill st-ok">OK${sizeKb ? ` · ${esc(sizeKb)}` : ''}</span>`
            : `<span class="adm-status-pill st-danger">Lỗi (${fkCount} FK)</span>`;
        }
        HV.toast(
          ok && fkCount === 0
            ? `Toàn vẹn DB tốt (${res.storage || 'sqlite'}${sizeKb ? `, ${sizeKb}` : ''})`
            : `Phát hiện vấn đề toàn vẹn DB: ${res.integrity || 'error'} (${fkCount} lỗi khoá ngoại)`,
          ok && fkCount === 0 ? 'success' : 'error',
          5000
        );
      } catch (err) {
        if (el) el.innerHTML = `<span class="adm-status-pill st-danger">Lỗi kiểm tra</span>`;
        HV.toast((err && err.message) || 'Không thể kiểm tra toàn vẹn DB', 'error');
      }
    };
    return HV.withButtonLock ? HV.withButtonLock(btn, run, 'Đang kiểm tra…') : run();
  }

  async function downloadSqliteBackup() {
    const btn = $('btn-download-sqlite-backup');
    const run = async () => {
      try {
        const res = await fetch('/api/admin/backup/sqlite', { cache: 'no-store' });
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          const msg = (data && data.error && (data.error.message || data.error)) || `HTTP ${res.status}`;
          throw new Error(msg);
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const d = state.businessDate || (HV.localIsoDate ? HV.localIsoDate() : new Date().toISOString().slice(0, 10));
        a.href = url;
        a.download = `huong-viet-snapshot-${d}.db`;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        HV.toast('Đã tải xuống bản snapshot SQLite (.db)', 'success');
      } catch (err) {
        HV.toast((err && err.message) || 'Không thể tải snapshot SQLite', 'error');
      }
    };
    return HV.withButtonLock ? HV.withButtonLock(btn, run, 'Đang tạo…') : run();
  }

  function syncRestoreConfirmBtn() {
    const btn = $('btn-confirm-restore');
    if (!btn) return;
    const checked = Boolean($('restore-confirm-chk')?.checked);
    const pin = String($('restore-override-pin')?.value || '').trim();
    btn.disabled = !pendingRestorePayload || !checked || !/^\d{4,8}$/.test(pin);
  }

  async function handleRestoreFileSelected(e) {
    const file = e.target && e.target.files && e.target.files[0];
    if (e.target) e.target.value = '';
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) {
      HV.toast('Tệp sao lưu vượt quá giới hạn 15 MB', 'error');
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || !parsed.data || typeof parsed.data !== 'object') {
        throw new Error('Cấu trúc tệp sao lưu không hợp lệ (thiếu trường data)');
      }
      pendingRestorePayload = parsed;
      const tblCount = Object.keys(parsed.data).length;
      const invCnt = Array.isArray(parsed.data.invoices) ? parsed.data.invoices.length : 0;
      const ordCnt = Array.isArray(parsed.data.orders) ? parsed.data.orders.length : 0;
      const menuCnt = Array.isArray(parsed.data.menu_items) ? parsed.data.menu_items.length : 0;
      const tCnt = Array.isArray(parsed.data.tables) ? parsed.data.tables.length : 0;
      if ($('restore-preview-box')) {
        $('restore-preview-box').innerHTML = `
          <div><strong>Tệp:</strong> ${esc(file.name)} (${Math.round(file.size / 1024)} KB)</div>
          <div><strong>Schema:</strong> v${esc(parsed.schema_version || '?')} · <strong>Xuất lúc:</strong> ${esc(parsed.exported_at ? HV.formatDateTime(parsed.exported_at) : '—')}</div>
          <div><strong>Bảng dữ liệu:</strong> ${tblCount} bảng (${menuCnt} món · ${tCnt} bàn · ${ordCnt} đơn · ${invCnt} hoá đơn)</div>
          ${parsed.checksum_sha256 ? `<div><strong>Checksum SHA-256:</strong> <code>${esc(String(parsed.checksum_sha256).slice(0, 20))}…</code></div>` : ''}
        `;
      }
      if ($('restore-confirm-chk')) $('restore-confirm-chk').checked = false;
      if ($('restore-override-pin')) $('restore-override-pin').value = '';
      syncRestoreConfirmBtn();
      openDialog($('dlg-adm-restore'));
    } catch (err) {
      pendingRestorePayload = null;
      HV.toast((err && err.message) || 'Không thể đọc tệp JSON sao lưu', 'error');
    }
  }

  async function submitRestoreBackup() {
    if (!pendingRestorePayload) return;
    const pin = String($('restore-override-pin')?.value || '').trim();
    if (!/^\d{4,8}$/.test(pin) || !$('restore-confirm-chk')?.checked) return;
    const btn = $('btn-confirm-restore');
    const run = async () => {
      try {
        const res = await HV.post('/api/admin/restore', {
          schema_version: pendingRestorePayload.schema_version || 2,
          checksum_sha256: pendingRestorePayload.checksum_sha256,
          data: pendingRestorePayload.data,
          confirm: true,
          override_pin: pin,
        });
        pendingRestorePayload = null;
        closeDialog($('dlg-adm-restore'));
        HV.toast(
          `Đã khôi phục thành công! Đã tạo snapshot an toàn (${res.pre_restore_backup || 'pre-restore'}) & thu hồi ${num(res.revoked_sessions)} phiên khác.`,
          'success',
          6000
        );
        await Promise.allSettled([
          refreshTables(),
          refreshMenu(),
          loadStoreSettings({ silent: true }),
          loadRevenueReport({ silent: true }),
          loadHealth({ silent: true }),
          loadActiveSessions({ silent: true }),
        ]);
      } catch (err) {
        HV.toast((err && err.message) || 'Khôi phục sao lưu thất bại', 'error', 6000);
      }
    };
    return HV.withButtonLock ? HV.withButtonLock(btn, run, 'Đang khôi phục…') : run();
  }

  async function loadActiveSessions(opts = {}) {
    const tbody = $('sessions-tbody');
    const badge = $('sessions-count-badge');
    applyOwnerEmergencyControls();
    if (!tbody) return;
    try {
      const res = await HV.get('/api/admin/sessions');
      const list = Array.isArray(res?.sessions) ? res.sessions : [];
      if (badge) {
        badge.textContent = `${list.length} phiên`;
        badge.className = `adm-status-pill ${list.length > 0 ? 'st-ok' : 'st-info'} hv-num`;
      }
      if (!list.length) {
        tbody.innerHTML = `<tr><td colspan="6" class="hv-muted" style="text-align:center;padding:18px;">Chưa có phiên đăng nhập nào.</td></tr>`;
        return;
      }
      const owner = isOwnerSession();
      tbody.innerHTML = list
        .map((s) => {
          const ref = s.session_ref || s.id;
          const isCur = Boolean(s.is_current);
          const isTargetOwner = String(s.role || '').toLowerCase() === 'owner';
          const canRevoke = !isCur && (owner || !isTargetOwner);
          const staffLabel = `${s.staff_code || ''} · ${s.staff_name || ''}`.trim();
          const ua = String(s.user_agent || '').slice(0, 42);
          return `
            <tr>
              <td>
                <strong>${esc(staffLabel)}</strong>
                ${isCur ? ' <span class="adm-status-pill st-ok">Phiên này</span>' : ''}
                <div class="adm-muted-sm"><code>${esc(String(ref).slice(0, 12))}</code></div>
              </td>
              <td>${esc(ROLE_LABELS[s.role] || s.role || '—')}</td>
              <td>
                <div class="hv-num">${esc(s.ip_address || '—')}</div>
                <div class="adm-muted-sm" title="${esc(s.user_agent || '')}">${esc(ua || '—')}</div>
              </td>
              <td class="hv-num">${esc(HV.formatDateTime(s.created_at))}</td>
              <td class="hv-num">
                <div>${esc(HV.formatDateTime(s.last_seen_at || s.created_at))}</div>
                <div class="adm-muted-sm">HH: ${esc(HV.formatDateTime(s.expires_at))}</div>
              </td>
              <td class="is-end">
                ${
                  canRevoke
                    ? `<button type="button" class="hv-btn hv-btn-sm hv-btn-danger" data-act="revoke-session" data-session-ref="${esc(ref)}" data-staff-label="${esc(staffLabel)}">Thu hồi</button>`
                    : `<span class="adm-muted-sm">${isCur ? 'Đang dùng' : 'Chủ quán'}</span>`
                }
              </td>
            </tr>
          `;
        })
        .join('');
    } catch (err) {
      if (badge) {
        badge.textContent = 'Lỗi';
        badge.className = 'adm-status-pill st-danger';
      }
      if (!opts.silent) HV.toast((err && err.message) || 'Không thể tải danh sách phiên đăng nhập', 'error');
    }
  }

  function promptRevokeSession(sessionRef, staffLabel) {
    openConfirmDialog({
      title: 'Thu hồi phiên đăng nhập?',
      entityName: staffLabel,
      message: 'Thiết bị đang dùng phiên này sẽ bị đăng xuất và khoá ngay lập tức.',
      onConfirm: async () => {
        try {
          await HV.del(`/api/admin/sessions/${encodeURIComponent(sessionRef)}`);
          HV.toast(`Đã thu hồi phiên của ${staffLabel}`, 'success');
          await loadActiveSessions({ silent: true });
        } catch (err) {
          HV.toast((err && err.message) || 'Không thể thu hồi phiên', 'error');
        }
      },
    });
  }

  function promptRevokeAllSessions() {
    openConfirmDialog({
      title: 'Thu hồi TẤT CẢ phiên đăng nhập khác?',
      entityName: 'Toàn bộ nhân viên & thiết bị khác',
      message: 'Mọi tài khoản khác sẽ bị đăng xuất ngay lập tức (giữ lại phiên hiện tại của bạn).',
      onConfirm: async () => {
        try {
          const res = await HV.post('/api/admin/sessions/revoke-all', { keep_current: true });
          HV.toast(`Đã thu hồi ${num(res.revoked)} phiên đăng nhập khác`, 'success');
          await loadActiveSessions({ silent: true });
        } catch (err) {
          HV.toast((err && err.message) || 'Không thể thu hồi hàng loạt phiên', 'error');
        }
      },
    });
  }

  async function handleSaveLockdown() {
    const enabled = $('tog-panic-lockdown')?.getAttribute('aria-checked') === 'true';
    const message = ($('lockdown-message-input')?.value || '').trim();
    const revoke_sessions = Boolean(isOwnerSession() && $('chk-lockdown-revoke-sessions')?.checked);
    const rotate_qr_secrets = Boolean(isOwnerSession() && $('chk-lockdown-rotate-qr')?.checked);

    const exec = async () => {
      const btn = $('btn-save-lockdown');
      const run = async () => {
        try {
          const res = await HV.post('/api/admin/security/lockdown', {
            enabled,
            message: message || undefined,
            revoke_sessions,
            rotate_qr_secrets,
          });
          state.storeSettings = Object.assign({}, state.storeSettings, {
            panic_lockdown_enabled: res.enabled ? 1 : 0,
            panic_lockdown_message: res.message || message,
          });
          if ($('chk-lockdown-revoke-sessions')) $('chk-lockdown-revoke-sessions').checked = false;
          if ($('chk-lockdown-rotate-qr')) $('chk-lockdown-rotate-qr').checked = false;
          HV.toast(
            res.enabled
              ? `ĐÃ KÍCH HOẠT KHÓA KHẨN CẤP QR!${res.revoked_sessions ? ` Thu hồi ${res.revoked_sessions} phiên.` : ''}${res.rotated_tables ? ` Xoay ${res.rotated_tables} QR.` : ''}`
              : 'Đã mở lại dịch vụ gọi món QR công khai.',
            res.enabled ? 'warn' : 'success',
            5000
          );
          if (res.rotated_tables) refreshTables().catch(() => {});
          if (res.revoked_sessions) loadActiveSessions({ silent: true });
        } catch (err) {
          HV.toast((err && err.message) || 'Không thể cập nhật trạng thái khóa khẩn cấp', 'error');
        }
      };
      return HV.withButtonLock ? HV.withButtonLock(btn, run, 'Đang áp dụng…') : run();
    };

    if (enabled || revoke_sessions || rotate_qr_secrets) {
      openConfirmDialog({
        title: enabled ? 'Kích hoạt Khóa khẩn cấp QR?' : 'Thực hiện thao tác bảo mật?',
        entityName: 'Toàn bộ cổng QR công khai',
        message: [
          enabled ? '• Ngưng mọi đơn/thanh toán/cảnh báo QR từ khách (HTTP 503).' : '',
          revoke_sessions ? '• Thu hồi tất cả phiên đăng nhập khác.' : '',
          rotate_qr_secrets ? '• Xoay mới toàn bộ secret QR bàn (mã QR in cũ sẽ vô hiệu).' : '',
        ].filter(Boolean).join('\n'),
        onConfirm: exec,
      });
    } else {
      await exec();
    }
  }

  /* ========================================================================
     14. WAVE-7: FEATURE TOGGLES, KITCHEN STATIONS & THANK-YOU DESIGNER
     ======================================================================== */
  const TY_DEFAULTS = {
    truyen_thong: {
      title: 'Cảm ơn Quý khách đã dùng bữa!',
      message: 'Hương Việt trân trọng cảm ơn sự đồng hành của Quý khách. Chúc Quý khách một buổi tối ấm áp.',
      note: 'Hẹn gặp lại Quý khách lần tới tại Hương Việt.',
    },
    hien_dai: {
      title: 'Thanh toán hoàn tất',
      message: 'Cảm ơn Quý khách đã lựa chọn Hương Việt. Hoá đơn đã được ghi nhận thành công.',
      note: 'Rất hân hạnh được phục vụ Quý khách.',
    },
    tri_an_voucher: {
      title: 'Tri ân Quý khách thân thiết!',
      message: 'Hương Việt gửi tặng Quý khách mã ưu đãi cho lần ghé thăm tiếp theo.',
      note: 'Áp dụng tại quầy hoặc gọi món trực tiếp tại bàn.',
    },
  };

  function switchFeatSubtab(sub) {
    state.featSubtab = ['stations', 'thankyou'].includes(sub) ? sub : 'toggles';
    $('subtab-feat-toggles')?.classList.toggle('is-active', state.featSubtab === 'toggles');
    $('subtab-feat-toggles')?.setAttribute('aria-selected', state.featSubtab === 'toggles' ? 'true' : 'false');
    $('subtab-feat-stations')?.classList.toggle('is-active', state.featSubtab === 'stations');
    $('subtab-feat-stations')?.setAttribute('aria-selected', state.featSubtab === 'stations' ? 'true' : 'false');
    $('subtab-feat-thankyou')?.classList.toggle('is-active', state.featSubtab === 'thankyou');
    $('subtab-feat-thankyou')?.setAttribute('aria-selected', state.featSubtab === 'thankyou' ? 'true' : 'false');
    if ($('feat-pane-toggles')) $('feat-pane-toggles').hidden = state.featSubtab !== 'toggles';
    if ($('feat-pane-stations')) $('feat-pane-stations').hidden = state.featSubtab !== 'stations';
    if ($('feat-pane-thankyou')) $('feat-pane-thankyou').hidden = state.featSubtab !== 'thankyou';
    if (state.featSubtab === 'stations') loadStations({ silent: true });
    if (state.featSubtab === 'thankyou') renderThankYouPreview();
  }

  function setSwitchState(btn, on) {
    if (!btn) return;
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
    if (btn.id === 'tog-ty-show-voucher') {
      btn.textContent = on ? 'Hiện mã voucher' : 'Ẩn mã voucher';
    } else if (btn.id === 'tog-panic-lockdown') {
      btn.textContent = on ? 'Đang khóa' : 'Đang tắt';
    } else {
      btn.textContent = on ? 'Đang bật' : 'Đang tắt';
    }
  }

  function fillFeaturesForm(s = {}) {
    applyOwnerEmergencyControls();
    const flagMap = {
      'tog-station-split': s.station_split_enabled ?? 1,
      'tog-kds-voice': s.kds_voice_enabled ?? 1,
      'tog-qr-group': s.qr_group_session_enabled ?? 1,
      'tog-pay-table': s.pay_at_table_enabled ?? 1,
      'tog-pay-equal': s.pay_split_equal_enabled ?? 1,
      'tog-pay-item': s.pay_split_by_item_enabled ?? 1,
      'tog-pay-tts': s.pay_at_table_tts_enabled ?? 1,
      'tog-ty-show-voucher': s.thank_you_show_voucher ?? 1,
      'tog-panic-lockdown': s.panic_lockdown_enabled ?? 0,
    };
    for (const [id, val] of Object.entries(flagMap)) {
      setSwitchState($(id), isAvail(val));
    }
    if ($('lockdown-message-input') && s.panic_lockdown_message) {
      $('lockdown-message-input').value = s.panic_lockdown_message;
    }
    if ($('feat-wake-phrases')) $('feat-wake-phrases').value = s.kds_voice_wake_phrases || 'ra đồ,đáp đồ,lên món,xong món';
    if ($('feat-voice-conf')) $('feat-voice-conf').value = String(num(s.kds_voice_min_confidence, 0.65));
    if ($('feat-max-party')) $('feat-max-party').value = String(Math.max(1, Math.min(30, num(s.qr_max_party_size, 20))));

    const tpl = ['truyen_thong', 'hien_dai', 'tri_an_voucher'].includes(s.thank_you_template)
      ? s.thank_you_template
      : 'truyen_thong';
    state.thankYouTpl = tpl;
    for (const b of document.querySelectorAll('[data-ty-tpl]')) {
      const on = b.dataset.tyTpl === tpl;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    if ($('ty-title-input')) $('ty-title-input').value = s.thank_you_title || '';
    if ($('ty-message-input')) $('ty-message-input').value = s.thank_you_message || '';
    if ($('ty-note-input')) $('ty-note-input').value = s.thank_you_note || '';
    if ($('ty-voucher-input')) $('ty-voucher-input').value = s.thank_you_voucher_code || 'CAMON10';
    renderThankYouPreview();
  }

  async function saveFeatures() {
    const btn = $('btn-save-features');
    const payload = {
      station_split_enabled: $('tog-station-split')?.getAttribute('aria-checked') === 'true' ? 1 : 0,
      kds_voice_enabled: $('tog-kds-voice')?.getAttribute('aria-checked') === 'true' ? 1 : 0,
      qr_group_session_enabled: $('tog-qr-group')?.getAttribute('aria-checked') === 'true' ? 1 : 0,
      pay_at_table_enabled: $('tog-pay-table')?.getAttribute('aria-checked') === 'true' ? 1 : 0,
      pay_split_equal_enabled: $('tog-pay-equal')?.getAttribute('aria-checked') === 'true' ? 1 : 0,
      pay_split_by_item_enabled: $('tog-pay-item')?.getAttribute('aria-checked') === 'true' ? 1 : 0,
      pay_at_table_tts_enabled: $('tog-pay-tts')?.getAttribute('aria-checked') === 'true' ? 1 : 0,
      kds_voice_wake_phrases: ($('feat-wake-phrases')?.value || 'ra đồ,đáp đồ,lên món,xong món').trim(),
      kds_voice_min_confidence: Math.max(0.3, Math.min(0.99, num($('feat-voice-conf')?.value, 0.65))),
      qr_max_party_size: Math.max(1, Math.min(30, Math.round(num($('feat-max-party')?.value, 20)))),
    };
    const run = async () => {
      try {
        const res = await HV.patch('/api/admin/settings', payload);
        state.storeSettings = Object.assign({}, state.storeSettings, res.settings || payload);
        HV.toast('Đã lưu công tắc tính năng vận hành', 'success');
      } catch (err) {
        HV.toast(err.message || 'Không thể lưu cấu hình tính năng', 'error');
      }
    };
    return HV.withButtonLock ? HV.withButtonLock(btn, run, 'Đang lưu…') : run();
  }

  function renderThankYouPreview() {
    const box = $('ty-live-preview');
    if (!box) return;
    const tpl = state.thankYouTpl || 'truyen_thong';
    const def = TY_DEFAULTS[tpl] || TY_DEFAULTS.truyen_thong;
    const title = ($('ty-title-input')?.value || '').trim() || def.title;
    const msg = ($('ty-message-input')?.value || '').trim() || def.message;
    const note = ($('ty-note-input')?.value || '').trim() || def.note;
    const voucher = ($('ty-voucher-input')?.value || 'CAMON10').trim().toUpperCase();
    const showVoucher = $('tog-ty-show-voucher')?.getAttribute('aria-checked') !== 'false' && Boolean(voucher);
    box.className = `adm-ty-phone tpl-${tpl}`;
    box.innerHTML = `
      <div style="font-size:0.68rem;letter-spacing:0.14em;text-transform:uppercase;opacity:0.78">HƯƠNG VIỆT</div>
      <div style="width:48px;height:48px;border-radius:50%;border:2px solid currentColor;display:grid;place-items:center;opacity:0.95">${icon('check', 24) || '✓'}</div>
      <h3 style="margin:0;font-size:1.12rem;line-height:1.3">${esc(title)}</h3>
      <p style="margin:0;font-size:0.83rem;line-height:1.5;opacity:0.9">${esc(msg)}</p>
      ${showVoucher ? `<div class="adm-ty-prev-voucher">${esc(voucher)}</div>` : ''}
      <small style="opacity:0.78;font-size:0.74rem;margin-top:4px">${esc(note)}</small>
    `;
  }

  async function saveThankYou() {
    const payload = {
      thank_you_template: state.thankYouTpl || 'truyen_thong',
      thank_you_title: ($('ty-title-input')?.value || '').trim(),
      thank_you_message: ($('ty-message-input')?.value || '').trim(),
      thank_you_note: ($('ty-note-input')?.value || '').trim(),
      thank_you_voucher_code: ($('ty-voucher-input')?.value || 'CAMON10').trim().toUpperCase(),
      thank_you_show_voucher: $('tog-ty-show-voucher')?.getAttribute('aria-checked') === 'true' ? 1 : 0,
    };
    try {
      const res = await HV.patch('/api/admin/settings', payload);
      state.storeSettings = Object.assign({}, state.storeSettings, res.settings || payload);
      renderThankYouPreview();
      HV.toast('Đã lưu mẫu Màn hình Cảm ơn sau thanh toán', 'success');
    } catch (err) {
      HV.toast(err.message || 'Không thể lưu mẫu Màn hình Cảm ơn', 'error');
    }
  }

  async function loadStations(opts = {}) {
    try {
      const res = await HV.get('/api/stations');
      state.stations = Array.isArray(res.stations) ? res.stations : Array.isArray(res.items) ? res.items : [];
      renderStations();
      populateStationAssignSelects();
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải danh sách khu bếp', 'error');
    }
  }

  function populateStationAssignSelects() {
    const catSel = $('assign-station-cat');
    const stSel = $('assign-station-target');
    if (catSel) {
      const cats = Array.from(new Set(state.menu.map((m) => m.cat || m.tab).filter(Boolean)));
      catSel.innerHTML = cats.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    }
    if (stSel) {
      stSel.innerHTML = state.stations
        .map((st) => `<option value="${esc(st.id)}">${esc(st.name)} (${esc(st.short_name || st.id)})</option>`)
        .join('');
    }
  }

  function renderStations() {
    const tbody = $('stations-tbody');
    if (!tbody) return;
    if (!state.stations.length) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:24px;" class="hv-muted">Chưa có khu bếp nào.</td></tr>`;
      return;
    }
    tbody.innerHTML = state.stations
      .map((st) => {
        const on = isAvail(st.active ?? 1);
        const rawColor = String(st.color || '').trim();
        const color = /^#[0-9a-fA-F]{3,8}$/.test(rawColor) ? rawColor : '#0f766e';
        const isDefaultHot = st.id === 'hot';
        return `
          <tr data-station-id="${esc(st.id)}">
            <td><code class="hv-num">${esc(st.id)}</code></td>
            <td>
              <span class="adm-station-dot" style="background:${color}"></span>
              <strong>${esc(st.name)}</strong>
              <div class="adm-muted-sm">Nhãn ngắn: ${esc(st.short_name || st.name)}</div>
            </td>
            <td class="is-num hv-num">${num(st.sort_order)}</td>
            <td><a href="/kitchen?station=${encodeURIComponent(st.id)}" class="hv-btn hv-btn-sm hv-btn-outline">/kitchen?station=${esc(st.id)}</a></td>
            <td><button type="button" role="switch" aria-checked="${on ? 'true' : 'false'}" data-act="toggle-station" data-id="${esc(st.id)}" class="adm-stock-switch">${on ? 'Đang bật' : 'Tạm tắt'}</button></td>
            <td class="is-end">
              <div class="adm-row-actions">
                <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-act="edit-station" data-id="${esc(st.id)}">Sửa</button>
                ${isDefaultHot ? '' : `<button type="button" class="adm-more-btn" data-act="delete-station" data-id="${esc(st.id)}" aria-label="Xoá khu ${esc(st.name)}">${icon('trash', 14) || '×'}</button>`}
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function openStationDialog(st = null) {
    state.editingStation = st;
    $('dlg-station-title').textContent = st ? `Sửa khu bếp: ${st.name}` : 'Thêm khu bếp mới';
    $('station-edit-id').value = st ? String(st.id) : '';
    if ($('station-id-input')) {
      $('station-id-input').value = st ? String(st.id) : '';
      $('station-id-input').readOnly = Boolean(st);
    }
    if ($('station-name-input')) $('station-name-input').value = st ? String(st.name || '') : '';
    if ($('station-short-input')) $('station-short-input').value = st ? String(st.short_name || '') : '';
    if ($('station-color-input')) $('station-color-input').value = st && /^#[0-9a-f]{6}$/i.test(st.color) ? st.color : '#0f766e';
    if ($('station-sort-input')) $('station-sort-input').value = st ? String(num(st.sort_order, 10)) : '10';
    openDialog($('dlg-adm-station'));
  }

  async function submitStationForm() {
    const editId = $('station-edit-id')?.value.trim();
    const id = ($('station-id-input')?.value || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '');
    const payload = {
      name: ($('station-name-input')?.value || '').trim(),
      short_name: ($('station-short-input')?.value || '').trim(),
      color: $('station-color-input')?.value || '#0f766e',
      sort_order: num($('station-sort-input')?.value, 10),
    };
    if (!payload.name || (!editId && !id)) {
      HV.toast('Vui lòng nhập đầy đủ mã và tên khu bếp', 'error');
      return;
    }
    try {
      if (editId) {
        await HV.patch(`/api/admin/stations/${encodeURIComponent(editId)}`, payload);
        HV.toast(`Đã cập nhật khu "${payload.name}"`, 'success');
      } else {
        await HV.post('/api/admin/stations', Object.assign({ id }, payload));
        HV.toast(`Đã thêm khu bếp "${payload.name}"`, 'success');
      }
      closeDialog($('dlg-adm-station'));
      await loadStations();
    } catch (err) {
      HV.toast(err.message || 'Không thể lưu khu bếp', 'error');
    }
  }

  function promptDeleteStation(st) {
    if (!st || st.id === 'hot') return;
    openConfirmDialog({
      title: 'Xoá khu bếp?',
      entityName: `${st.name} (${st.id})`,
      message: 'Tất cả món ăn đang gắn với khu bếp này sẽ được tự động chuyển về khu "Bếp nóng" (hot).',
      onConfirm: async () => {
        try {
          await HV.del(`/api/admin/stations/${encodeURIComponent(st.id)}`);
          HV.toast(`Đã xoá khu "${st.name}"`, 'success');
          await loadStations();
        } catch (err) {
          HV.toast(err.message || 'Không thể xoá khu bếp', 'error');
        }
      },
    });
  }

  async function assignCategoryToStation() {
    const category = $('assign-station-cat')?.value;
    const station_id = $('assign-station-target')?.value;
    if (!category || !station_id) return;
    try {
      await HV.post('/api/admin/stations/assign', { category, station_id });
      HV.toast(`Đã gán nhóm "${category}" sang khu ${station_id}`, 'success');
      await refreshMenu();
    } catch (err) {
      HV.toast(err.message || 'Không thể gán nhóm món sang khu bếp', 'error');
    }
  }

  function setupWebSocket() {
    const ws = HV.connectWS({
      onReconnect() {
        applyOwnerEmergencyControls();
        if (userHasPerm('admin:tables')) refreshTables().catch(() => {});
        if (userHasPerm('admin:menu')) refreshMenu().catch(() => {});
        if (userHasPerm('admin:reports')) loadRevenueReport({ silent: true });
        if (userHasPerm('admin:invoices')) {
          loadShifts({ silent: true });
          if (state.activeTab === 'invoices') loadLedgerInvoices({ silent: true });
        }
        if (userHasPerm('admin:inventory')) loadInventory({ silent: true });
        if (userHasPerm('admin:settings')) loadHealth({ silent: true });
        if (userHasPerm('admin:audit') && state.activeTab === 'invoices' && state.invSubtab === 'audit') {
          loadActiveSessions({ silent: true });
          loadAnomalies({ silent: true });
        }
      },
    });
    ws.on('tables:updated', (payload) => {
      if (payload && Array.isArray(payload.tables)) {
        state.tables = payload.tables;
        renderTablesGrid();
        if (state.lastPrintJob === 'batch_qr') populatePrintQrSheet(state.tables, false);
      } else refreshTables().catch(() => {});
    });
    ws.on('order:created', () => refreshTables().catch(() => {}));
    ws.on('order:updated', () => refreshTables().catch(() => {}));
    ws.on('menu:updated', (payload) => {
      if (payload && Array.isArray(payload.items)) { state.menu = payload.items; renderMenuTable(); }
      else refreshMenu().catch(() => {});
    });
    ws.on('security:lockdown', (payload) => {
      const enabled = payload && payload.enabled ? 1 : 0;
      state.storeSettings = Object.assign({}, state.storeSettings, {
        panic_lockdown_enabled: enabled,
        panic_lockdown_message: payload?.message || state.storeSettings?.panic_lockdown_message,
      });
      setSwitchState($('tog-panic-lockdown'), Boolean(enabled));
      if ($('lockdown-message-input') && payload?.message) {
        $('lockdown-message-input').value = payload.message;
      }
    });
    ws.on('qr:keys_rotated', (payload) => {
      if (payload && payload.status) {
        state.qrStatus = Object.assign({}, state.qrStatus, payload.status);
        renderQrStatus();
      } else {
        loadQrStatus({ silent: true });
      }
      if (userHasPerm('admin:tables')) refreshTables().catch(() => {});
    });
    ws.on('settings:language_updated', (payload) => {
      if (payload) {
        state.langConfig = payload;
        fillLanguageForm(payload);
        if (window.HVI18n && typeof window.HVI18n.applyRemoteConfig === 'function') {
          window.HVI18n.applyRemoteConfig(payload).catch(() => {});
        }
      }
    });
    ws.on('i18n:updated', () => {
      loadAiStatus({ silent: true });
    });
    ws.on('staff:updated', () => {
      if (state.activeTab === 'staff') {
        loadStaff({ silent: true });
        if (state.staffSubtab === 'qr-cards' && isCurrentUserOwner()) {
          loadStaffBadges({ silent: true });
        }
      }
    });
    ws.on('settings:updated', (payload) => {
      if (payload?.settings) {
        state.settings = payload.settings;
        state.storeSettings = Object.assign({}, state.storeSettings, payload.settings);
        fillFeaturesForm(state.storeSettings);
      }
      if (payload?.network) state.network = payload.network;
      renderNetworkConfig();
      renderTablesGrid();
      if (state.lastPrintJob === 'batch_qr') populatePrintQrSheet(state.tables, false);
    });
    ws.on('stations:updated', () => loadStations({ silent: true }));
    ws.on('permissions:updated', async () => {
      if (HV.auth && typeof HV.auth.me === 'function') {
        try { await HV.auth.me(true); } catch (_) {}
      }
      applyAdminTabPermissions();
      applyOwnerEmergencyControls();
      if (state.staffSubtab === 'perms' && canManagePermissions()) loadPermissions({ silent: true });
      if (state.staffSubtab === 'qr-cards' && isCurrentUserOwner()) loadStaffBadges({ silent: true });
      if (state.activeTab === 'staff') loadStaff({ silent: true });
    });
    ws.on('payment:claimed', (p) => {
      HV.toast(`Bàn ${p?.table_code || '?'} vừa báo chuyển khoản ${HV.vnd(p?.amount || 0)} (${p?.transfer_ref || ''})`, 'info');
    });
    ws.on('payment:verified', (p) => {
      HV.toast(p?.speak_text || `Đã xác nhận chuyển khoản Bàn ${p?.table_code || '?'}`, 'success');
      loadRevenueReport({ silent: true });
      loadShifts({ silent: true });
    });
    ws.on('reservation:created', () => loadReservations({ silent: true }));
    ws.on('reservation:updated', () => loadReservations({ silent: true }));
    ws.on('invoice:paid', () => {
      refreshTables().catch(() => {});
      loadRevenueReport({ silent: true });
      loadShifts({ silent: true });
      if (state.activeTab === 'invoices') loadLedgerInvoices({ silent: true });
    });
    ws.on('shifts:updated', () => {
      loadShifts({ silent: true });
      if (state.activeTab === 'invoices' && state.invSubtab === 'shifts') loadDrawerEvents({ silent: true });
    });
    ws.on('invoices:updated', () => {
      loadRevenueReport({ silent: true });
      loadShifts({ silent: true });
      if (state.activeTab === 'invoices') loadLedgerInvoices({ silent: true });
    });
  }

  /* ========================================================================
     15. WAVE-8: OWNER ROLE PERMISSION MATRIX & PER-STAFF OVERRIDES
     ======================================================================== */
  const PERM_GROUP_LABELS = {
    view: 'Hiển thị màn hình',
    admin: 'Mục trong Quản trị',
    action: 'Thao tác vận hành & nhạy cảm',
  };
  const MATRIX_ROLES = ['manager', 'cashier', 'chef', 'kitchen', 'hall'];

  function cloneRolePermsMap(src = {}) {
    const out = {};
    for (const role of MATRIX_ROLES) {
      out[role] = Array.isArray(src[role]) ? [...src[role]] : [];
    }
    return out;
  }

  async function loadPermissions(opts = {}) {
    try {
      const res = await HV.get('/api/admin/permissions');
      state.permsData = res;
      state.rolePermsDraft = cloneRolePermsMap(res.role_permissions || res.default_role_permissions || {});
      state.dirtyRoles = new Set();
      if (Array.isArray(res.staff)) state.staff = res.staff;
      updateDirtyPermsHint();
      renderRolePermsMatrix();
      renderStaff();
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải cấu hình phân quyền', 'error');
    }
  }

  function updateDirtyPermsHint() {
    const hint = $('role-perms-dirty-hint');
    if (hint) hint.hidden = !state.dirtyRoles || state.dirtyRoles.size === 0;
  }

  function renderRolePermsMatrix() {
    const tbody = $('role-perms-tbody');
    if (!tbody || !state.permsData) return;
    const catalog = Array.isArray(state.permsData.catalog) ? state.permsData.catalog : [];
    const amOwner = isCurrentUserOwner();
    const groups = ['view', 'admin', 'action'];
    const rows = [];

    for (const g of groups) {
      const items = catalog.filter((c) => c.group === g);
      if (!items.length) continue;
      rows.push(`<tr class="adm-perms-group-row"><td colspan="7">${esc(PERM_GROUP_LABELS[g] || g)} (${items.length})</td></tr>`);
      for (const perm of items) {
        const roleCells = MATRIX_ROLES.map((role) => {
          const on = Array.isArray(state.rolePermsDraft[role]) && state.rolePermsDraft[role].includes(perm.key);
          const locked = !amOwner;
          return `<td><button type="button" class="adm-perm-cell-btn${locked ? ' is-locked' : ''}" data-rmat-role="${esc(role)}" data-rmat-key="${esc(perm.key)}" aria-pressed="${on ? 'true' : 'false'}" ${locked ? 'disabled' : ''} aria-label="${esc(perm.label)} cho ${esc(ROLE_LABELS[role] || role)}">${on ? '✓' : '—'}</button></td>`;
        }).join('');
        rows.push(`
          <tr>
            <td class="adm-perms-sticky-col">
              <strong style="font-size:0.82rem;color:var(--hv-ink)">${esc(perm.label)}</strong>
              ${perm.desc ? `<div class="adm-muted-sm" style="white-space:normal">${esc(perm.desc)}</div>` : ''}
            </td>
            <td class="adm-col-owner"><span class="adm-perm-cell-btn is-locked" title="Chủ quán luôn có toàn quyền">✓</span></td>
            ${roleCells}
          </tr>
        `);
      }
    }
    tbody.innerHTML = rows.join('');
  }

  async function saveRolePermissions() {
    if (!isCurrentUserOwner()) {
      HV.toast('Chỉ Chủ quán mới có quyền thay đổi ma trận phân quyền vai trò', 'error');
      return;
    }
    const rolesToSave = Array.from(state.dirtyRoles || []);
    if (!rolesToSave.length) {
      HV.toast('Chưa có thay đổi nào cần lưu', 'info');
      return;
    }
    try {
      for (const role of rolesToSave) {
        await HV.put(`/api/admin/permissions/roles/${encodeURIComponent(role)}`, {
          permissions: state.rolePermsDraft[role] || [],
        });
      }
      state.dirtyRoles.clear();
      updateDirtyPermsHint();
      HV.toast(`Đã lưu phân quyền cho ${rolesToSave.length} vai trò`, 'success');
      await loadPermissions({ silent: true });
    } catch (err) {
      HV.toast(err.message || 'Không thể lưu phân quyền vai trò', 'error');
    }
  }

  function resetRolePermsToDefault() {
    if (!state.permsData?.default_role_permissions) return;
    state.rolePermsDraft = cloneRolePermsMap(state.permsData.default_role_permissions);
    state.dirtyRoles = new Set(MATRIX_ROLES);
    updateDirtyPermsHint();
    renderRolePermsMatrix();
    HV.toast('Đã đưa bản nháp về mặc định — nhấn "Lưu phân quyền vai trò" để áp dụng', 'info');
  }

  async function openStaffPermsDialog(staffObj) {
    if (!staffObj) return;
    if (!state.permsData) {
      await loadPermissions({ silent: true });
    }
    if (!state.permsData) {
      HV.toast('Không thể tải danh mục 32 quyền', 'error');
      return;
    }
    state.spermTarget = staffObj;
    state.spermDraft = Object.assign({}, staffObj.custom_permissions || {});
    $('sperm-staff-id').value = String(staffObj.id);
    if ($('dlg-staff-perms-title')) {
      $('dlg-staff-perms-title').textContent = `Phân quyền riêng: ${staffObj.staff_code || ''} · ${staffObj.name}`;
    }
    if ($('dlg-staff-perms-sub')) {
      $('dlg-staff-perms-sub').textContent = `Vai trò gốc: ${ROLE_LABELS[staffObj.role] || staffObj.role}. Chọn "Cho phép" hoặc "Chặn" để ghi đè quyền mặc định của vai trò.`;
    }
    renderStaffPermsDialog();
    openDialog($('dlg-staff-perms'));
  }

  function computeEffectiveDraft(role, customDraft) {
    const base = new Set(
      state.permsData?.role_permissions?.[role] ||
      state.permsData?.default_role_permissions?.[role] ||
      []
    );
    for (const [k, v] of Object.entries(customDraft || {})) {
      if (v === 'allow') base.add(k);
      else if (v === 'deny') base.delete(k);
    }
    return base;
  }

  function renderStaffPermsDialog() {
    const wrap = $('sperm-groups-wrap');
    const summary = $('sperm-summary-strip');
    const target = state.spermTarget;
    if (!wrap || !target || !state.permsData) return;
    const catalog = Array.isArray(state.permsData.catalog) ? state.permsData.catalog : [];
    const baseSet = new Set(
      state.permsData.role_permissions?.[target.role] ||
      state.permsData.default_role_permissions?.[target.role] ||
      []
    );
    const eff = computeEffectiveDraft(target.role, state.spermDraft);
    const counts = { view: [0, 0], admin: [0, 0], action: [0, 0] };
    for (const c of catalog) {
      if (counts[c.group]) {
        counts[c.group][1]++;
        if (eff.has(c.key)) counts[c.group][0]++;
      }
    }
    if (summary) {
      summary.textContent = `Được xem ${counts.view[0]}/${counts.view[1]} màn · ${counts.admin[0]}/${counts.admin[1]} mục Admin · ${counts.action[0]}/${counts.action[1]} thao tác`;
    }

    const html = ['view', 'admin', 'action']
      .map((g) => {
        const items = catalog.filter((c) => c.group === g);
        if (!items.length) return '';
        const rows = items
          .map((perm) => {
            const curVal = state.spermDraft[perm.key] || 'inherit';
            const defOn = baseSet.has(perm.key);
            return `
              <div class="adm-sperm-row">
                <div class="adm-sperm-info">
                  <strong>${esc(perm.label)}</strong>
                  <small>${esc(perm.desc || perm.key)} · <em>Mặc định vai trò: ${defOn ? 'Có' : 'Không'}</em></small>
                </div>
                <div class="adm-tri-seg" role="group" aria-label="${esc(perm.label)}">
                  <button type="button" class="adm-tri-btn${curVal === 'inherit' ? ' is-active' : ''}" data-sperm-key="${esc(perm.key)}" data-state="inherit">Mặc định</button>
                  <button type="button" class="adm-tri-btn${curVal === 'allow' ? ' is-active' : ''}" data-sperm-key="${esc(perm.key)}" data-state="allow">Cho phép</button>
                  <button type="button" class="adm-tri-btn${curVal === 'deny' ? ' is-active' : ''}" data-sperm-key="${esc(perm.key)}" data-state="deny">Chặn</button>
                </div>
              </div>
            `;
          })
          .join('');
        return `<div class="adm-sperm-group"><div class="adm-sperm-group-head">${esc(PERM_GROUP_LABELS[g] || g)} (${items.length})</div>${rows}</div>`;
      })
      .join('');
    wrap.innerHTML = html;
  }

  async function saveStaffPerms() {
    const id = $('sperm-staff-id')?.value.trim();
    if (!id || !state.spermTarget) return;
    if (!isCurrentUserOwner()) {
      HV.toast('Chỉ Chủ quán mới có thể chỉnh sửa phân quyền riêng nhân viên', 'error');
      return;
    }
    const clean = {};
    for (const [k, v] of Object.entries(state.spermDraft || {})) {
      if (v === 'allow' || v === 'deny') clean[k] = v;
    }
    try {
      await HV.put(`/api/admin/permissions/staff/${encodeURIComponent(id)}`, {
        custom_permissions: clean,
      });
      closeDialog($('dlg-staff-perms'));
      HV.toast(
        `Đã lưu phân quyền riêng cho ${state.spermTarget.name} — có hiệu lực ngay, không cần cấp lại thẻ QR`,
        'success'
      );
      await Promise.all([
        loadStaff({ silent: true }),
        loadPermissions({ silent: true }),
        isCurrentUserOwner() ? loadStaffBadges({ silent: true }) : Promise.resolve(),
      ]);
    } catch (err) {
      HV.toast(err.message || 'Không thể lưu phân quyền riêng', 'error');
    }
  }

  /* ========================================================================
     16. M5: OWNER-ONLY EMPLOYEE QR CARD STUDIO, SYSTEM LANGUAGE, LOCAL AI & RSA
     ======================================================================== */
  async function loadStaffBadges(opts = {}) {
    if (!isCurrentUserOwner()) return;
    try {
      const res = await HV.get('/api/admin/staff-badges');
      state.staffBadges = Array.isArray(res?.items)
        ? res.items
        : Array.isArray(res?.badges)
        ? res.badges
        : [];
      if (res?.qr_status) {
        state.qrStatus = Object.assign({}, state.qrStatus, res.qr_status);
        renderQrStatus();
      }
      renderStaffBadges();
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải danh sách thẻ QR nhân viên', 'error');
    }
  }

  function renderStaffBadges() {
    const grid = $('staff-badges-grid');
    if (!grid) return;
    if (!isCurrentUserOwner()) {
      grid.innerHTML = '';
      return;
    }
    const all = Array.isArray(state.staffBadges) ? state.staffBadges : [];
    const activeCount = all.filter((b) => b.has_badge && !b.badge_revoked_at).length;
    const missingCount = Math.max(0, all.length - activeCount);
    if ($('badges-kpi-total')) $('badges-kpi-total').textContent = String(all.length);
    if ($('badges-kpi-active')) $('badges-kpi-active').textContent = String(activeCount);
    if ($('badges-kpi-revoked')) $('badges-kpi-revoked').textContent = String(missingCount);

    const qFold = HV.fold(state.staffBadgesSearch || '');
    const filtered = all.filter((b) => {
      const isAct = Boolean(b.has_badge && !b.badge_revoked_at);
      if (state.staffBadgesFilter === 'active' && !isAct) return false;
      if (state.staffBadgesFilter === 'missing' && isAct) return false;
      if (qFold && !HV.fold(`${b.staff_code || ''} ${b.name || ''} ${b.role || ''}`).includes(qFold)) return false;
      return true;
    });

    if (filtered.length === 0) {
      grid.innerHTML = '<div class="hv-card hv-empty" style="grid-column:1/-1;padding:28px;text-align:center;">Không có nhân viên phù hợp bộ lọc thẻ QR.</div>';
      return;
    }

    grid.innerHTML = filtered
      .map((b) => {
        const isAct = Boolean(b.has_badge && !b.badge_revoked_at);
        const isRevoked = Boolean(b.badge_revoked_at && !b.has_badge);
        const statusCls = isAct ? 'st-ok' : isRevoked ? 'st-danger' : 'st-empty';
        const statusLabel = isAct ? 'Đang hoạt động' : isRevoked ? 'Đã thu hồi' : 'Chưa cấp thẻ';
        const serial = b.badge_id ? String(b.badge_id).slice(0, 8).toUpperCase() : '—';
        const ver = Math.max(1, num(b.badge_version, 1));
        const permCount = num(b.permissions_count, Array.isArray(b.permissions) ? b.permissions.length : 0);
        const isRowOwner = b.role === 'owner' || Boolean(b.is_owner);
        const roleHtml = isRowOwner
          ? '<span class="adm-owner-full-pill">Chủ quán</span>'
          : `<span class="adm-role-badge role-${esc(b.role || 'hall')}">${esc(ROLE_LABELS[b.role] || b.role || 'Nhân viên')}</span>`;
        const bToken = b.base45Token || b.base45_token || b.badge?.base45Token || '';
        const svgHtml = isAct
          ? (b.qr_svg || b.svg || b.badge?.qr_svg || (bToken ? safeQrToSvg(bToken, { ecc: 'M', size: 192, margin: 4 }) : ''))
          : '';
        const qrContent = svgHtml || `
          <div class="adm-badge-placeholder">
            <strong>Chưa có thẻ QR hoạt động</strong>
            <span>Nhấn “Cấp thẻ QR” để tạo mã RSA-2048 + AES-256 riêng cho nhân viên này.</span>
          </div>`;
        const footMeta = isAct
          ? `Cấp lúc: ${esc(b.badge_issued_at ? HV.formatDateTime(b.badge_issued_at) : '—')}${b.badge_issued_by ? ` · Bởi ${esc(b.badge_issued_by)}` : ''}`
          : isRevoked
          ? `Thu hồi lúc: ${esc(HV.formatDateTime(b.badge_revoked_at))}`
          : 'Chưa cấp thẻ QR nhân viên';
        return `
          <article class="adm-badge-card hv-card${isRevoked ? ' is-revoked' : ''}" data-staff-id="${b.id}" data-staff-code="${esc(b.staff_code || '')}">
            <div class="adm-badge-card-head">
              <div class="adm-badge-identity">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                  <span class="adm-staff-code-pill">${esc(b.staff_code || '')}</span>
                  ${roleHtml}
                </div>
                <strong style="font-size:0.95rem;color:var(--hv-ink)">${esc(b.name || '')}</strong>
              </div>
              <span class="adm-status-pill ${statusCls}">${esc(statusLabel)}</span>
            </div>
            <div class="adm-badge-meta-strip">
              <span class="hv-num">Serial: <strong>#${esc(serial)}</strong> · v${ver}</span>
              <span class="hv-num"><strong>${permCount}/32 quyền</strong> · tức thì</span>
            </div>
            <div class="adm-badge-svg-box">${qrContent}</div>
            <div class="adm-badge-foot-meta">${footMeta}</div>
            <div class="adm-badge-actions">
              ${
                !isAct
                  ? `<button type="button" class="hv-btn hv-btn-sm hv-btn-gold" data-bact="issue" data-id="${b.id}">Cấp thẻ QR</button>`
                  : `<button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-bact="reissue" data-id="${b.id}">Cấp lại / Xoay</button>
                     <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-bact="download-png" data-id="${b.id}">Tải PNG</button>
                     <button type="button" class="hv-btn hv-btn-sm hv-btn-outline" data-bact="print-one" data-id="${b.id}">In thẻ</button>
                     <button type="button" class="hv-btn hv-btn-sm hv-btn-danger" data-bact="revoke" data-id="${b.id}">Thu hồi</button>`
              }
              ${!isRowOwner ? `<button type="button" class="hv-btn hv-btn-sm hv-btn-gold" data-bact="edit-perms" data-id="${b.id}">Sửa quyền ngay</button>` : ''}
            </div>
          </article>
        `;
      })
      .join('');
  }

  async function issueStaffBadge(staffId, rotate = false) {
    if (!isCurrentUserOwner()) return;
    try {
      const res = await HV.post(`/api/admin/staff/${encodeURIComponent(staffId)}/badge/issue`, { rotate: Boolean(rotate) });
      HV.toast(
        rotate
          ? `Đã cấp lại thẻ QR mới cho ${res?.staff?.staff_code || 'NV'} (thẻ cũ đã vô hiệu)`
          : `Đã cấp thẻ QR RSA+AES-256 cho ${res?.staff?.staff_code || 'NV'}`,
        'success'
      );
      await loadStaffBadges({ silent: true });
    } catch (err) {
      HV.toast(err.message || 'Không thể cấp thẻ QR nhân viên', 'error');
    }
  }

  async function issueMissingStaffBadges() {
    if (!isCurrentUserOwner()) return;
    const missing = state.staffBadges.filter((b) => !b.has_badge || b.badge_revoked_at);
    if (!missing.length) {
      HV.toast('Tất cả nhân viên đã có thẻ QR đang hoạt động.', 'info');
      return;
    }
    const btn = $('btn-badges-issue-missing');
    const run = async () => {
      let okCount = 0;
      for (const b of missing) {
        try {
          await HV.post(`/api/admin/staff/${encodeURIComponent(b.id)}/badge/issue`, { rotate: false });
          okCount++;
        } catch (_) {}
      }
      HV.toast(`Đã cấp mới ${okCount}/${missing.length} thẻ QR nhân viên.`, 'success');
      await loadStaffBadges({ silent: true });
    };
    return HV.withButtonLock ? HV.withButtonLock(btn, run, 'Đang cấp…') : run();
  }

  function downloadStaffBadgePng(b) {
    const token = b.base45Token || b.base45_token || b.badge?.base45Token || '';
    if (!token) {
      HV.toast('Nhân viên chưa có thẻ QR hoạt động', 'warn');
      return;
    }
    const matrixObj = safeQrEncode(token, 'M');
    if (!matrixObj) {
      HV.toast('Không thể tạo ảnh PNG cho thẻ QR này', 'error');
      return;
    }
    const restName = (state.storeSettings?.store_name || state.settings?.restaurant_name || 'NHÀ HÀNG HƯƠNG VIỆT').toUpperCase();
    const quiet = 4;
    const totalMods = matrixObj.size + quiet * 2;
    const W = 640;
    const modPx = Math.max(4, Math.floor(420 / totalMods));
    const qrBoxPx = modPx * totalMods;
    const ox = Math.floor((W - qrBoxPx) / 2);
    const oy = 250;
    const footerY = oy + qrBoxPx + 44;
    const H = Math.max(900, footerY + 76);

    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    // Header band
    ctx.fillStyle = '#0f766e';
    ctx.fillRect(0, 0, W, 128);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = '800 24px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.fillText(restName, W / 2, 56);
    ctx.font = '600 16px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.fillText('THẺ QR NHÂN VIÊN · RSA-2048 + AES-256', W / 2, 94);

    // Staff identity
    ctx.fillStyle = '#0f172a';
    ctx.font = '800 32px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.fillText(`${b.staff_code || ''} · ${b.name || ''}`, W / 2, 182);
    ctx.fillStyle = '#475569';
    ctx.font = '600 20px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.fillText(ROLE_LABELS[b.role] || b.role || 'Nhân viên', W / 2, 218);

    // QR Code
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ox, oy, qrBoxPx, qrBoxPx);
    ctx.fillStyle = '#000000';
    for (let r = 0; r < matrixObj.size; r++) {
      for (let c = 0; c < matrixObj.size; c++) {
        if (matrixObj.modules[r][c]) {
          ctx.fillRect(ox + (c + quiet) * modPx, oy + (r + quiet) * modPx, modPx, modPx);
        }
      }
    }

    // Footer
    const serial = b.badge_id ? String(b.badge_id).slice(0, 8).toUpperCase() : '—';
    const ver = Math.max(1, num(b.badge_version, 1));
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 18px monospace';
    ctx.fillText(`v${ver} · #${serial}`, W / 2, footerY);
    ctx.fillStyle = '#475569';
    ctx.font = '500 16px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.fillText('Quét tại Kiosk Chấm công / POS / Bếp / Hall / Quản trị', W / 2, footerY + 32);

    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 6;
    ctx.strokeRect(12, 12, W - 24, H - 24);

    cv.toBlob((blob) => {
      if (!blob) return;
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `The-QR-${String(b.staff_code || b.id).replace(/[^a-zA-Z0-9_-]+/g, '-')}-v${ver}.png`;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
    }, 'image/png');
  }

  function populatePrintStaffBadgesSheet(list, isSingle) {
    const printArea = $('admin-print-area');
    if (!printArea) return;
    const restName = state.storeSettings?.store_name || state.settings?.restaurant_name || 'NHÀ HÀNG HƯƠNG VIỆT';
    const cardsHtml = list
      .map((b) => {
        const bToken = b.base45Token || b.base45_token || b.badge?.base45Token || '';
        const svgMarkup = b.qr_svg || b.svg || b.badge?.qr_svg || (bToken ? safeQrToSvg(bToken, { ecc: 'M', size: 190, margin: 4 }) : '');
        const serial = b.badge_id ? String(b.badge_id).slice(0, 8).toUpperCase() : '—';
        const ver = Math.max(1, num(b.badge_version, 1));
        return `
          <article class="print-badge-card">
            <div class="print-badge-brand">${esc(restName)} · THẺ NHÂN VIÊN</div>
            <div class="print-badge-name">${esc(b.staff_code || '')} · ${esc(b.name || '')}</div>
            <div class="print-badge-role">${esc(ROLE_LABELS[b.role] || b.role || 'Nhân viên')}</div>
            <div class="print-badge-svg">${svgMarkup}</div>
            <div class="print-badge-serial">RSA+AES-256 · v${ver} · #${esc(serial)}</div>
          </article>
        `;
      })
      .join('');
    printArea.innerHTML = `
      <div class="print-sheet-header">
        <h1>${esc(restName)} — THẺ QR NHÂN VIÊN (RSA + AES-256)</h1>
        <p>Tổng cộng: ${list.length} thẻ · Quyền cập nhật trực tiếp trên hệ thống không cần in lại thẻ</p>
      </div>
      <div class="print-badge-grid ${isSingle ? 'is-single' : ''}">${cardsHtml}</div>
    `;
  }

  function handleStaffBadgeGridClick(e) {
    if (!isCurrentUserOwner()) return;
    const btn = e.target.closest('button[data-bact]');
    if (!btn) return;
    const id = btn.dataset.id;
    const b = state.staffBadges.find((x) => String(x.id) === String(id));
    if (!b) return;
    const act = btn.dataset.bact;
    if (act === 'issue') {
      issueStaffBadge(b.id, false);
    } else if (act === 'reissue') {
      openConfirmDialog({
        title: 'Cấp lại / Xoay thẻ QR nhân viên?',
        entityName: `${b.staff_code} · ${b.name}`,
        message: 'Thẻ QR cũ và các phiên đăng nhập đang hoạt động của nhân viên này sẽ bị vô hiệu ngay lập tức.',
        onConfirm: () => issueStaffBadge(b.id, true),
      });
    } else if (act === 'revoke') {
      openConfirmDialog({
        title: 'Thu hồi thẻ QR nhân viên?',
        entityName: `${b.staff_code} · ${b.name}`,
        message: 'Thẻ QR nhân viên và toàn bộ phiên đăng nhập / WebSocket của tài khoản này sẽ bị thu hồi ngay lập tức.',
        onConfirm: async () => {
          try {
            await HV.post(`/api/admin/staff/${encodeURIComponent(b.id)}/badge/revoke`, {});
            HV.toast(`Đã thu hồi thẻ QR của ${b.staff_code} · ${b.name}`, 'warn');
            await loadStaffBadges({ silent: true });
          } catch (err) {
            HV.toast(err.message || 'Không thể thu hồi thẻ QR', 'error');
          }
        },
      });
    } else if (act === 'download-png') {
      downloadStaffBadgePng(b);
    } else if (act === 'print-one') {
      state.lastPrintJob = 'staff_badges';
      populatePrintStaffBadgesSheet([b], true);
      window.print();
    } else if (act === 'edit-perms') {
      const staffObj = state.staff.find((s) => String(s.id) === String(b.id)) || b;
      openStaffPermsDialog(staffObj);
    }
  }

  /* ---------------- System Language & Local AI Translation ---------------- */
  const LANG_SCREENS = ['storefront', 'order', 'clock', 'kitchen', 'hall', 'pos', 'admin'];

  async function loadLanguageConfig(opts = {}) {
    try {
      const res = await HV.get('/api/i18n/config');
      state.langConfig = res || null;
      fillLanguageForm(res || {});
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải cấu hình ngôn ngữ', 'error');
    }
  }

  function fillLanguageForm(cfg = {}) {
    const g = cfg.global_lang || cfg.lang_global || 'vi';
    if ($('set-lang-global')) $('set-lang-global').value = g;
    const screens = cfg.screens || {};
    for (const sc of LANG_SCREENS) {
      const el = $(`set-lang-${sc}`);
      if (el) {
        el.value = screens[sc] || cfg[`lang_screen_${sc}`] || 'inherit';
      }
    }
  }

  async function saveLanguageSettings() {
    const btn = $('btn-save-language');
    const langGlobal = $('set-lang-global')?.value || 'vi';
    const screens = {};
    for (const sc of LANG_SCREENS) {
      screens[sc] = $(`set-lang-${sc}`)?.value || 'inherit';
    }
    const payload = {
      lang_global: langGlobal,
      global_lang: langGlobal,
      screens,
    };
    const run = async () => {
      try {
        const res = await HV.put('/api/admin/settings/language', payload);
        state.langConfig = res;
        fillLanguageForm(res);
        if (window.HVI18n && typeof window.HVI18n.applyRemoteConfig === 'function') {
          await window.HVI18n.applyRemoteConfig(res).catch(() => {});
        }
        HV.toast('Đã lưu cài đặt ngôn ngữ hệ thống và đồng bộ các màn hình', 'success');
      } catch (err) {
        HV.toast(err.message || 'Không thể lưu cài đặt ngôn ngữ', 'error');
      }
    };
    return HV.withButtonLock ? HV.withButtonLock(btn, run, 'Đang lưu…') : run();
  }

  async function loadAiStatus(opts = {}) {
    try {
      const params = opts.probe ? { probe: 1 } : undefined;
      const res = await HV.get('/api/admin/i18n/status', params);
      state.aiStatus = res || null;
      renderAiStatus();
      if (opts.probe && !opts.silent) {
        HV.toast(
          res?.localLlmReachable
            ? `Local LLM đang hoạt động (${res.localLlmModel || 'local-llm'})`
            : 'Local LLM chưa bật — đang chạy chế độ từ điển ẩm thực nội bộ (<5ms, 0 Cloud)',
          'info'
        );
      }
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể kiểm tra trạng thái AI nội bộ', 'error');
    }
  }

  function renderAiStatus() {
    const st = state.aiStatus || {};
    const badge = $('ai-engine-badge');
    const llmOn = Boolean(st.localLlmReachable);
    if (badge) {
      badge.className = `adm-status-pill ${llmOn ? 'st-ok' : 'st-info'}`;
      badge.textContent = llmOn ? 'Local LLM Online' : 'Local Lexicon Ready';
    }
    if ($('ai-stat-engine')) $('ai-stat-engine').textContent = st.activeEngine || 'local-lexicon';
    if ($('ai-stat-llm')) {
      $('ai-stat-llm').textContent = llmOn
        ? `Đang kết nối (${st.localLlmModel || st.localLlmUrl || '127.0.0.1'})`
        : `Dự phòng từ điển nội bộ (${st.localLlmUrl || '127.0.0.1:8090'})`;
    }
    const cacheNum = num(st.cacheCount ?? st.stats?.total, 0);
    if ($('ai-stat-cache')) $('ai-stat-cache').textContent = `${cacheNum} bản dịch`;
    if ($('ai-stat-privacy')) {
      $('ai-stat-privacy').textContent = st.zeroExternalApi !== false ? '100% Nội bộ · 0 Cloud/Google' : 'Nội bộ';
    }
  }

  async function runTranslateAllMenu() {
    const btn = $('btn-i18n-translate-all');
    const out = $('i18n-translate-all-result');
    const run = async () => {
      try {
        const res = await HV.post('/api/admin/i18n/translate-all', {
          langs: ['en', 'zh', 'ja', 'ko'],
        });
        const msg = `Đã dịch ${num(res?.translatedCount)} mục mới / ${num(res?.cachedCount)} từ cache (${res?.engine || 'local-lexicon'})`;
        if (out) out.textContent = msg;
        HV.toast(msg, 'success');
        await loadAiStatus({ silent: true });
      } catch (err) {
        HV.toast(err.message || 'Không thể dịch tự động toàn bộ thực đơn', 'error');
      }
    };
    return HV.withButtonLock ? HV.withButtonLock(btn, run, 'Đang dịch…') : run();
  }

  async function runTestTranslate() {
    const text = ($('i18n-test-text')?.value || '').trim();
    const tgt = $('i18n-test-tgt')?.value || 'en';
    const out = $('i18n-test-result');
    if (!text) {
      HV.toast('Vui lòng nhập cụm từ cần dịch thử', 'warn');
      return;
    }
    const btn = $('btn-i18n-test-run');
    const run = async () => {
      try {
        const res = await HV.post('/api/i18n/translate', {
          text,
          src: 'vi',
          tgt,
          context: 'menu',
        });
        if (out) {
          out.hidden = false;
          out.textContent = `${res.translated || ''} [${res.engine || 'local-lexicon'} · ${num(res.latencyMs)}ms${res.cached ? ' · cache' : ''}]`;
        }
      } catch (err) {
        HV.toast(err.message || 'Không thể dịch thử', 'error');
      }
    };
    return HV.withButtonLock ? HV.withButtonLock(btn, run, 'Đang dịch…') : run();
  }

  /* ---------------- RSA+AES-256 Table QR Status & Manual Rotation ---------------- */
  async function loadQrStatus(opts = {}) {
    try {
      const res = await HV.get('/api/qr/status');
      state.qrStatus = res || null;
      renderQrStatus();
    } catch (err) {
      if (!opts.silent) HV.toast(err.message || 'Không thể tải trạng thái khóa RSA bàn', 'error');
    }
  }

  function renderQrStatus() {
    const st = state.qrStatus || {};
    const activeKid = st.tableActiveKid != null ? `#${st.tableActiveKid}` : '—';
    const graceKids = Array.isArray(st.tableGraceKids) && st.tableGraceKids.length
      ? st.tableGraceKids.map((k) => `#${k}`).join(', ')
      : 'Không có';
    const revokedCount = num(st.tableRevokedCount, 0);
    const lastStr = st.lastRotatedAt ? HV.formatTime(st.lastRotatedAt) : '—';
    const nextStr = st.nextRotationAt ? HV.formatTime(st.nextRotationAt) : '—';

    if ($('qr-stat-active-kid')) $('qr-stat-active-kid').textContent = activeKid;
    if ($('qr-stat-grace-kids')) $('qr-stat-grace-kids').textContent = graceKids;
    if ($('qr-stat-revoked-count')) $('qr-stat-revoked-count').textContent = String(revokedCount);
    if ($('qr-stat-rot-times')) $('qr-stat-rot-times').textContent = `${lastStr} / ${nextStr}`;

    const pill = $('tables-rsa-status-pill');
    if (pill) {
      const mode = st.mode || state.storeSettings?.qr_security_mode || 'rsa_aes256';
      pill.textContent = mode === 'rsa_aes256'
        ? `RSA+AES-256 · KID ${activeKid}`
        : `Chế độ QR: ${mode}`;
    }
  }

  async function rotateRsaKeysNow({ revokeGrace = false, triggerBtn = null } = {}) {
    const btn = triggerBtn || $('btn-rotate-rsa-keys') || $('btn-tables-rotate-rsa');
    const run = async () => {
      try {
        const res = await HV.post('/api/admin/qr-keys/rotate', { revoke_grace: Boolean(revokeGrace) });
        if (res?.status) state.qrStatus = Object.assign({}, state.qrStatus, res.status);
        renderQrStatus();
        await refreshTables().catch(() => {});
        HV.toast(
          `Đã xoay khóa RSA bàn sang KID #${res?.activeKid || '?'} — khách đang ngồi không bị gián đoạn`,
          'success'
        );
      } catch (err) {
        HV.toast(err.message || 'Không thể xoay khóa RSA bàn', 'error');
      }
    };
    return HV.withButtonLock ? HV.withButtonLock(btn, run, 'Đang xoay…') : run();
  }

  async function init() {
    bindEvents();
    if (window.HVI18n && typeof window.HVI18n.init === 'function') {
      window.HVI18n.init({ screen: 'admin' }).catch(() => {});
    }
    window.addEventListener('hv:permissions-updated', () => {
      applyAdminTabPermissions();
      applyOwnerEmergencyControls();
      if (state.activeTab === 'staff') {
        renderStaff();
        if (state.staffSubtab === 'qr-cards' && isCurrentUserOwner()) loadStaffBadges({ silent: true });
      }
    });
    let qTab = null;
    try {
      qTab = new URLSearchParams(window.location.search).get('tab');
    } catch (_) {}

    // Enforce RBAC Owner / Manager / view:admin QR + PIN gate BEFORE fetching /api/admin/*
    if (HV.auth && typeof HV.auth.requireRole === 'function') {
      try {
        const staff = await HV.auth.requireRole(['owner', 'manager'], { permission: 'view:admin' });
        if (!staff) return;
      } catch (err) {
        HV.toast(err.message || 'Cần đăng nhập tài khoản có quyền Quản trị để truy cập', 'error');
        return;
      }
    }

    const hasAnyTab = applyAdminTabPermissions();
    applyOwnerEmergencyControls();
    if (!hasAnyTab) {
      setupWebSocket();
      return;
    }
    if (qTab && ALL_TABS.includes(qTab)) {
      const reqPerm = ADMIN_TAB_PERM_MAP[qTab];
      if (!reqPerm || userHasPerm(reqPerm)) switchTab(qTab);
    }

    try {
      const boot = await HV.get('/api/bootstrap');
      state.settings = boot.settings || {};
      state.network = boot.network || state.network;
      state.tables = Array.isArray(boot.tables) ? boot.tables : [];
      state.menu = Array.isArray(boot.menu) ? boot.menu : [];
      if (boot.i18n) {
        state.langConfig = boot.i18n;
        fillLanguageForm(boot.i18n);
      }

      initRevenuePickers(boot.businessDate);
      renderNetworkConfig();
      renderTablesGrid();
      populatePrintQrSheet(state.tables, false);
      renderMenuTable();

      // Load initial back-office datasets in parallel (only permitted modules fail softly)
      const tasks = [
        userHasPerm('admin:reports') ? loadRevenueReport({ silent: true }) : Promise.resolve(),
        userHasPerm('admin:inventory') ? loadInventory({ silent: true }) : Promise.resolve(),
        userHasPerm('admin:invoices') ? loadShifts({ silent: true }) : Promise.resolve(),
        userHasPerm('admin:crm') ? loadReservations({ silent: true }) : Promise.resolve(),
        userHasPerm('admin:settings') || userHasPerm('admin:features') ? loadStoreSettings({ silent: true }) : Promise.resolve(),
        userHasPerm('admin:menu') ? loadRecipes({ silent: true }) : Promise.resolve(),
        userHasPerm('admin:settings') ? loadHealth({ silent: true }) : Promise.resolve(),
        userHasPerm('admin:settings') ? loadLanguageConfig({ silent: true }) : Promise.resolve(),
        userHasPerm('admin:settings') || userHasPerm('view:admin') ? loadAiStatus({ silent: true }) : Promise.resolve(),
        userHasPerm('admin:tables') || userHasPerm('admin:settings') ? loadQrStatus({ silent: true }) : Promise.resolve(),
        userHasPerm('admin:audit') ? loadAnomalies({ silent: true }) : Promise.resolve(),
      ];
      await Promise.allSettled(tasks);
      updateSidebarBadges();
    } catch (err) {
      HV.toast(err.message || 'Không thể kết nối máy chủ Quản trị', 'error');
    }

    setupWebSocket();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
