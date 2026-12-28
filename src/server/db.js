'use strict';

/* ==========================================================================
   Hương Việt — Persistence Engine (lib/db.js)
   Primary: node:sqlite DatabaseSync (WAL, FK=ON, SQLITE_DQS=0 compliant)
   Fallback: Atomic pure-JS relational JSON store (${dbPath}.json)
   ========================================================================== */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { normalizeAllergens } = require('./modifiers');
const security = require('./security');
const { hashPin } = security;

const DEFAULT_SETTINGS = Object.freeze({
  qr_base_url: '',
  restaurant_name: 'NHÀ HÀNG HƯƠNG VIỆT',
  restaurant_address: 'Phố cổ, Hoàn Kiếm, Hà Nội',
  restaurant_phone: '0900 000 000',
  default_vat_rate: '8',
  default_service_rate: '0',
  timezone: 'Asia/Ho_Chi_Minh',
  wifi_name: 'HuongViet_Guest',
  wifi_pass: 'huongviet88',
  receipt_footer: 'Cảm ơn quý khách! Hẹn gặp lại tại Hương Việt.',
  bank_bin: '970436',
  bank_name: 'Vietcombank',
  bank_account: '0011004567890',
  bank_holder: 'NHA HANG HUONG VIET',
  qr_security_mode: 'rsa_aes256',
  qr_max_items: '20',
  qr_max_qty_per_line: '10',
  qr_approval_threshold: '1500000',
  drawer_mode: 'manual_box',
  drawer_printer_host: '',
  drawer_printer_port: '9100',
  drawer_pin: '0',
  // Wave-7 feature toggles, KDS voice, group QR, pay-at-table & thank-you screen
  station_split_enabled: '1',
  kds_voice_enabled: '1',
  kds_voice_wake_phrases: 'ra đồ,đáp đồ,lên món,xong món,bếp xong',
  kds_voice_min_confidence: '0.65',
  qr_group_session_enabled: '1',
  qr_max_party_size: '20',
  pay_at_table_enabled: '1',
  pay_split_equal_enabled: '1',
  pay_split_by_item_enabled: '1',
  pay_at_table_tts_enabled: '1',
  thank_you_template: 'truyen_thong',
  thank_you_title: '',
  thank_you_message: '',
  thank_you_note: '',
  thank_you_voucher_code: 'CAMON10',
  thank_you_show_voucher: '1',
  // Emergency panic lockdown (Contract #5)
  panic_lockdown_enabled: '0',
  panic_lockdown_message: 'Nhà hàng tạm ngưng nhận đơn QR trực tuyến. Quý khách vui lòng gọi nhân viên tại bàn để được hỗ trợ ngay.',
  // Multi-language system defaults & per-screen overrides (vi|en|zh|ja|ko; screens also support 'inherit')
  lang_global: 'vi',
  lang_screen_storefront: 'inherit',
  lang_screen_order: 'inherit',
  lang_screen_clock: 'inherit',
  lang_screen_kitchen: 'inherit',
  lang_screen_hall: 'inherit',
  lang_screen_pos: 'inherit',
  lang_screen_admin: 'inherit',
  // RSA+AES-256 rotating Table QR & hard 3-hour guest session TTL
  qr_rotation_interval_sec: '900',
  qr_rotation_grace_sec: '180',
  qr_guest_session_ttl_sec: '10800',
});

const SEED_KITCHEN_STATIONS = Object.freeze([
  { id: 'hot', name: 'Bếp nóng / Nấu chính', short_name: 'Bếp nóng', color: '#c2410c', sort_order: 1, active: 1 },
  { id: 'drink', name: 'Khu nước / Pha chế', short_name: 'Khu nước', color: '#0284c7', sort_order: 2, active: 1 },
  { id: 'cold', name: 'Khai vị / Gỏi & Cuốn', short_name: 'Khai vị', color: '#15803d', sort_order: 3, active: 1 },
  { id: 'dessert', name: 'Tráng miệng', short_name: 'Tráng miệng', color: '#a21caf', sort_order: 4, active: 1 },
]);

function inferDishStationId(dish = {}) {
  const hay = foldVi(`${dish.tab || ''} ${dish.cat || ''} ${dish.name || ''}`);
  if (/(ca phe|tra |nuoc |do uong|sinh to|nuoc mia|nuoc ep|soda|bia |ruou |thap bia|lager|tiger|saigon)/.test(` ${hay} `)) {
    return 'drink';
  }
  if (/(che |flan|sua chua|trang mieng|kem |bingsu)/.test(` ${hay} `)) {
    return 'dessert';
  }
  if (/(goi |nem |cha gio|cuon |khai vi|banh cuon|salad|nộm|nom )/.test(` ${hay} `)) {
    return 'cold';
  }
  return 'hot';
}

function normalizeIsoTimestamp(value, fallbackIso = null) {
  if (value === null || value === undefined || value === '') {
    return fallbackIso;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? new Date(ms).toISOString() : fallbackIso;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? new Date(value).toISOString() : fallbackIso;
  }
  const str = String(value).trim();
  if (!str) return fallbackIso;
  const ms = Date.parse(str);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : fallbackIso;
}

const DEFAULT_GUEST_SESSION_TTL_SEC = 10800;

function computeFallbackGuestExpiresAt(createdAt, fallbackNowMs = Date.now()) {
  const cMs = createdAt ? Date.parse(createdAt) : NaN;
  const baseMs = Number.isFinite(cMs) ? cMs : fallbackNowMs;
  return new Date(baseMs + DEFAULT_GUEST_SESSION_TTL_SEC * 1000).toISOString();
}

function isGuestRowActiveAt(row, nowMs) {
  if (!row || row.revoked_at || !row.expires_at) return false;
  const expMs = Date.parse(row.expires_at);
  return Number.isFinite(expMs) && expMs > nowMs;
}

function isGuestRowExpiredAt(row, nowMs) {
  if (!row || row.revoked_at) return false;
  const expMs = row.expires_at ? Date.parse(row.expires_at) : NaN;
  return !Number.isFinite(expMs) || expMs <= nowMs;
}

const SEED_TABLES = Object.freeze([
  // '01'..'10' — Sân vườn (seats: 2, 4, 4, 4, 6, 6, 4, 4, 8, 8)
  { code: '01', name: 'Bàn 01', zone: 'Sân vườn', seats: 2, sort_order: 1 },
  { code: '02', name: 'Bàn 02', zone: 'Sân vườn', seats: 4, sort_order: 2 },
  { code: '03', name: 'Bàn 03', zone: 'Sân vườn', seats: 4, sort_order: 3 },
  { code: '04', name: 'Bàn 04', zone: 'Sân vườn', seats: 4, sort_order: 4 },
  { code: '05', name: 'Bàn 05', zone: 'Sân vườn', seats: 6, sort_order: 5 },
  { code: '06', name: 'Bàn 06', zone: 'Sân vườn', seats: 6, sort_order: 6 },
  { code: '07', name: 'Bàn 07', zone: 'Sân vườn', seats: 4, sort_order: 7 },
  { code: '08', name: 'Bàn 08', zone: 'Sân vườn', seats: 4, sort_order: 8 },
  { code: '09', name: 'Bàn 09', zone: 'Sân vườn', seats: 8, sort_order: 9 },
  { code: '10', name: 'Bàn 10', zone: 'Sân vườn', seats: 8, sort_order: 10 },
  // '11'..'20' — Trong nhà (seats: 2, 2, 4, 4, 4, 4, 6, 6, 8, 8)
  { code: '11', name: 'Bàn 11', zone: 'Trong nhà', seats: 2, sort_order: 11 },
  { code: '12', name: 'Bàn 12', zone: 'Trong nhà', seats: 2, sort_order: 12 },
  { code: '13', name: 'Bàn 13', zone: 'Trong nhà', seats: 4, sort_order: 13 },
  { code: '14', name: 'Bàn 14', zone: 'Trong nhà', seats: 4, sort_order: 14 },
  { code: '15', name: 'Bàn 15', zone: 'Trong nhà', seats: 4, sort_order: 15 },
  { code: '16', name: 'Bàn 16', zone: 'Trong nhà', seats: 4, sort_order: 16 },
  { code: '17', name: 'Bàn 17', zone: 'Trong nhà', seats: 6, sort_order: 17 },
  { code: '18', name: 'Bàn 18', zone: 'Trong nhà', seats: 6, sort_order: 18 },
  { code: '19', name: 'Bàn 19', zone: 'Trong nhà', seats: 8, sort_order: 19 },
  { code: '20', name: 'Bàn 20', zone: 'Trong nhà', seats: 8, sort_order: 20 },
  // '21'..'24' — Phòng riêng (seats: 8, 10, 12, 16)
  { code: '21', name: 'Bàn 21', zone: 'Phòng riêng', seats: 8, sort_order: 21 },
  { code: '22', name: 'Bàn 22', zone: 'Phòng riêng', seats: 10, sort_order: 22 },
  { code: '23', name: 'Bàn 23', zone: 'Phòng riêng', seats: 12, sort_order: 23 },
  { code: '24', name: 'Bàn 24', zone: 'Phòng riêng', seats: 16, sort_order: 24 },
]);

const SEED_MENU_ITEMS = Object.freeze([
  // Tab 1: Phở & Bún — Phở (1..5)
  { id: 'pho-bo', name: 'Phở bò tái', tab: 'Phở & Bún', cat: 'Phở', portion: '1 tô', price: 65000, description: 'Nước dùng xương bò ninh 12 tiếng, bò tái hồng, bánh phở mềm, hành lá và rau thơm.', image_key: 'pho_bo', is_cutout: 1, available: 1, active: 1, sort_order: 1 },
  { id: 'pho-chin', name: 'Phở bò chín', tab: 'Phở & Bún', cat: 'Phở', portion: '1 tô', price: 65000, description: 'Bắp bò, nạm chín mềm thái mỏng, nước dùng trong và ngọt thanh.', image_key: 'menu/pho-chin', is_cutout: 0, available: 1, active: 1, sort_order: 2 },
  { id: 'pho-ga', name: 'Phở gà ta', tab: 'Phở & Bún', cat: 'Phở', portion: '1 tô', price: 60000, description: 'Gà ta luộc xé, nước dùng gà vàng trong, lá chanh thái chỉ.', image_key: 'menu/pho-ga', is_cutout: 0, available: 1, active: 1, sort_order: 3 },
  { id: 'pho-cuon', name: 'Phở cuốn', tab: 'Phở & Bún', cat: 'Phở', portion: '5 cuốn', price: 70000, description: 'Bánh phở cuộn bò xào và rau thơm, chấm nước mắm chua ngọt.', image_key: 'menu/pho-cuon', is_cutout: 0, available: 1, active: 1, sort_order: 4 },
  { id: 'pho-xao', name: 'Phở xào bò', tab: 'Phở & Bún', cat: 'Phở', portion: '1 đĩa', price: 75000, description: 'Phở xào bò với cải ngọt, hành tây, thơm mùi chảo gang.', image_key: 'menu/pho-xao', is_cutout: 0, available: 1, active: 1, sort_order: 5 },
  // Tab 1: Phở & Bún — Bún (6..10)
  { id: 'bun-cha', name: 'Bún chả Hà Nội', tab: 'Phở & Bún', cat: 'Bún', portion: '1 phần', price: 55000, description: 'Chả viên và ba chỉ nướng than hoa, nước mắm đu đủ, bún rối, rau sống.', image_key: 'bun_cha', is_cutout: 1, available: 1, active: 1, sort_order: 6 },
  { id: 'bun-bo-hue', name: 'Bún bò Huế', tab: 'Phở & Bún', cat: 'Bún', portion: '1 tô', price: 65000, description: 'Nước dùng sả ớt cay nồng, bắp bò, giò heo, chả Huế, sợi bún to.', image_key: 'menu/bun-bo-hue', is_cutout: 0, available: 1, active: 1, sort_order: 7 },
  { id: 'bun-rieu', name: 'Bún riêu cua', tab: 'Phở & Bún', cat: 'Bún', portion: '1 tô', price: 55000, description: 'Riêu cua đồng, cà chua, đậu phụ rán, bún tươi, thêm chút mắm tôm.', image_key: 'menu/bun-rieu', is_cutout: 0, available: 1, active: 1, sort_order: 8 },
  { id: 'bun-thit-nuong', name: 'Bún thịt nướng', tab: 'Phở & Bún', cat: 'Bún', portion: '1 tô', price: 55000, description: 'Thịt nướng mật ong, chả giò, rau thơm, đậu phộng, mỡ hành.', image_key: 'menu/bun-thit-nuong', is_cutout: 0, available: 1, active: 1, sort_order: 9 },
  { id: 'bun-dau', name: 'Bún đậu mắm tôm', tab: 'Phở & Bún', cat: 'Bún', portion: '1 mẹt', price: 60000, description: 'Bún lá, đậu rán giòn, thịt luộc, chả cốm, rau kinh giới, mắm tôm.', image_key: 'menu/bun-dau', is_cutout: 0, available: 1, active: 1, sort_order: 10 },
  // Tab 2: Cơm & Bánh — Cơm (11..14)
  { id: 'com-tam', name: 'Cơm tấm sườn bì trứng', tab: 'Cơm & Bánh', cat: 'Cơm', portion: '1 đĩa', price: 60000, description: 'Sườn nướng mật ong, bì, trứng ốp la, mỡ hành và nước mắm kẹo.', image_key: 'com_tam', is_cutout: 1, available: 1, active: 1, sort_order: 11 },
  { id: 'com-ga', name: 'Cơm gà Hội An', tab: 'Cơm & Bánh', cat: 'Cơm', portion: '1 đĩa', price: 65000, description: 'Cơm nghệ vàng, gà xé, gỏi đu đủ hành tây và rau răm.', image_key: 'menu/com-ga', is_cutout: 0, available: 1, active: 1, sort_order: 12 },
  { id: 'com-chien', name: 'Cơm chiên Dương Châu', tab: 'Cơm & Bánh', cat: 'Cơm', portion: '1 đĩa', price: 60000, description: 'Cơm chiên tôm, lạp xưởng, trứng, đậu Hà Lan, cà rốt.', image_key: 'menu/com-chien', is_cutout: 0, available: 1, active: 1, sort_order: 13 },
  { id: 'com-nieu', name: 'Cơm niêu cá kho tộ', tab: 'Cơm & Bánh', cat: 'Cơm', portion: '2 người', price: 120000, description: 'Nồi cơm niêu cháy giòn, cá kho tộ tiêu, canh chua. Phần cho 2 người.', image_key: 'menu/com-nieu', is_cutout: 0, available: 1, active: 1, sort_order: 14 },
  // Tab 2: Cơm & Bánh — Bánh (15..18)
  { id: 'banh-mi', name: 'Bánh mì thịt nướng', tab: 'Cơm & Bánh', cat: 'Bánh', portion: '1 ổ', price: 30000, description: 'Vỏ giòn, ruột xốp, pa-tê, thịt nướng, đồ chua, dưa leo và ngò.', image_key: 'banh_mi', is_cutout: 1, available: 1, active: 1, sort_order: 15 },
  { id: 'banh-mi-chao', name: 'Bánh mì chảo', tab: 'Cơm & Bánh', cat: 'Bánh', portion: '1 chảo', price: 55000, description: 'Chảo gang trứng ốp la, pa-tê, xíu mại, xúc xích, kèm bánh mì nóng.', image_key: 'menu/banh-mi-chao', is_cutout: 0, available: 1, active: 1, sort_order: 16 },
  { id: 'banh-xeo', name: 'Bánh xèo miền Tây', tab: 'Cơm & Bánh', cat: 'Bánh', portion: '2 cái', price: 70000, description: 'Vỏ giòn vàng nghệ, nhân tôm thịt giá, cuốn cải bẹ xanh và rau rừng.', image_key: 'menu/banh-xeo', is_cutout: 0, available: 1, active: 1, sort_order: 17 },
  { id: 'banh-cuon', name: 'Bánh cuốn Thanh Trì', tab: 'Cơm & Bánh', cat: 'Bánh', portion: '1 đĩa', price: 45000, description: 'Bánh mỏng nhân thịt mộc nhĩ, hành phi, chả lụa, nước chấm.', image_key: 'menu/banh-cuon', is_cutout: 0, available: 1, active: 1, sort_order: 18 },
  // Tab 3: Khai vị & Món nhậu — Cuốn & Gỏi (19..22)
  { id: 'goi-cuon', name: 'Gỏi cuốn tôm thịt', tab: 'Khai vị & Món nhậu', cat: 'Cuốn & Gỏi', portion: '4 cuốn', price: 45000, description: 'Tôm, thịt luộc, bún, rau thơm cuốn bánh tráng, chấm tương đậu phộng.', image_key: 'goi_cuon', is_cutout: 1, available: 1, active: 1, sort_order: 19 },
  { id: 'cha-gio', name: 'Chả giò', tab: 'Khai vị & Món nhậu', cat: 'Cuốn & Gỏi', portion: '6 cuốn', price: 50000, description: 'Chả giò vỏ giòn rụm, nhân thịt tôm mộc nhĩ, kèm rau sống.', image_key: 'menu/cha-gio', is_cutout: 0, available: 1, active: 1, sort_order: 20 },
  { id: 'goi-ngo-sen', name: 'Gỏi ngó sen tôm thịt', tab: 'Khai vị & Món nhậu', cat: 'Cuốn & Gỏi', portion: '1 đĩa', price: 75000, description: 'Ngó sen giòn, tôm, thịt ba chỉ, rau thơm, đậu phộng, bánh phồng tôm.', image_key: 'menu/goi-ngo-sen', is_cutout: 0, available: 1, active: 1, sort_order: 21 },
  { id: 'nem-lui', name: 'Nem lụi Huế', tab: 'Khai vị & Món nhậu', cat: 'Cuốn & Gỏi', portion: '6 xiên', price: 65000, description: 'Thịt nướng xiên que sả, cuốn bánh tráng, chấm tương gan đậu phộng.', image_key: 'menu/nem-lui', is_cutout: 0, available: 1, active: 1, sort_order: 22 },
  // Tab 3: Khai vị & Món nhậu — Món nhậu (23..26)
  { id: 'cha-ca', name: 'Chả cá Lã Vọng', tab: 'Khai vị & Món nhậu', cat: 'Món nhậu', portion: '1 chảo', price: 145000, description: 'Cá ướp nghệ đảo cùng thì là, hành lá trên chảo nóng, ăn với bún và mắm tôm.', image_key: 'menu/cha-ca', is_cutout: 0, available: 1, active: 1, sort_order: 23 },
  { id: 'oc-len', name: 'Ốc len xào dừa', tab: 'Khai vị & Món nhậu', cat: 'Món nhậu', portion: '1 đĩa', price: 85000, description: 'Ốc len xào nước cốt dừa béo ngậy, rau răm và ớt.', image_key: 'menu/oc-len', is_cutout: 0, available: 1, active: 1, sort_order: 24 },
  { id: 'muc-nuong', name: 'Mực nướng sa tế', tab: 'Khai vị & Món nhậu', cat: 'Món nhậu', portion: '1 con', price: 120000, description: 'Mực nguyên con nướng sa tế, chấm muối ớt xanh.', image_key: 'menu/muc-nuong', is_cutout: 0, available: 1, active: 1, sort_order: 25 },
  { id: 'bo-la-lot', name: 'Bò lá lốt', tab: 'Khai vị & Món nhậu', cat: 'Món nhậu', portion: '8 cuốn', price: 70000, description: 'Bò băm cuốn lá lốt nướng than, mỡ hành, đậu phộng, mắm nêm.', image_key: 'menu/bo-la-lot', is_cutout: 0, available: 1, active: 1, sort_order: 26 },
  // Tab 4: Đồ uống & Tráng miệng — Đồ uống (27..30)
  { id: 'cf-sua-da', name: 'Cà phê sữa đá', tab: 'Đồ uống & Tráng miệng', cat: 'Đồ uống', portion: '1 ly', price: 30000, description: 'Phin cà phê Robusta đậm, sữa đặc và đá.', image_key: 'menu/cf-sua-da', is_cutout: 0, available: 1, active: 1, sort_order: 27 },
  { id: 'cf-trung', name: 'Cà phê trứng', tab: 'Đồ uống & Tráng miệng', cat: 'Đồ uống', portion: '1 ly', price: 45000, description: 'Cà phê nóng phủ kem trứng đánh bông béo mịn kiểu Hà Nội.', image_key: 'menu/cf-trung', is_cutout: 0, available: 1, active: 1, sort_order: 28 },
  { id: 'tra-chanh', name: 'Trà chanh', tab: 'Đồ uống & Tráng miệng', cat: 'Đồ uống', portion: '1 ly', price: 20000, description: 'Trà xanh, chanh tươi, đá mát lạnh.', image_key: 'menu/tra-chanh', is_cutout: 0, available: 1, active: 1, sort_order: 29 },
  { id: 'nuoc-mia', name: 'Nước mía tắc', tab: 'Đồ uống & Tráng miệng', cat: 'Đồ uống', portion: '1 ly', price: 25000, description: 'Mía ép tươi, tắc và đá.', image_key: 'menu/nuoc-mia', is_cutout: 0, available: 1, active: 1, sort_order: 30 },
  // Tab 4: Đồ uống & Tráng miệng — Tráng miệng (31..34)
  { id: 'che-ba-mau', name: 'Chè ba màu', tab: 'Đồ uống & Tráng miệng', cat: 'Tráng miệng', portion: '1 ly', price: 30000, description: 'Đậu đỏ, đậu xanh, thạch lá dứa, nước cốt dừa, đá bào.', image_key: 'menu/che-ba-mau', is_cutout: 0, available: 1, active: 1, sort_order: 31 },
  { id: 'banh-flan', name: 'Bánh flan caramel', tab: 'Đồ uống & Tráng miệng', cat: 'Tráng miệng', portion: '1 hũ', price: 25000, description: 'Flan trứng mềm mịn, caramel đắng nhẹ, thêm chút cà phê.', image_key: 'menu/banh-flan', is_cutout: 0, available: 1, active: 1, sort_order: 32 },
  { id: 'che-khuc-bach', name: 'Chè khúc bạch', tab: 'Đồ uống & Tráng miệng', cat: 'Tráng miệng', portion: '1 chén', price: 40000, description: 'Khúc bạch ba màu, vải, hạnh nhân rang, nước đường phèn.', image_key: 'menu/che-khuc-bach', is_cutout: 0, available: 1, active: 1, sort_order: 33 },
  { id: 'sua-chua-nep', name: 'Sữa chua nếp cẩm', tab: 'Đồ uống & Tráng miệng', cat: 'Tráng miệng', portion: '1 hũ', price: 30000, description: 'Sữa chua nhà làm, nếp cẩm dẻo thơm, nước cốt dừa.', image_key: 'menu/sua-chua-nep', is_cutout: 0, available: 1, active: 1, sort_order: 34 },
  // Tab 5: Bia & Rượu — Bia lạnh (35..39)
  { id: 'bia-hoi-ha-noi', name: 'Bia hơi Hà Nội', tab: 'Bia & Rượu', cat: 'Bia lạnh', portion: '1 cốc 330ml', price: 20000, description: 'Bia hơi tươi rót cốc thuỷ tinh bọt dày chuẩn phố cổ Hà Nội, mát sảng khoái kèm lạc luộc.', image_key: 'menu/bia-hoi-ha-noi', is_cutout: 0, available: 1, active: 1, sort_order: 35 },
  { id: 'bia-saigon-xanh', name: 'Bia Sài Gòn Special', tab: 'Bia & Rượu', cat: 'Bia lạnh', portion: '1 chai 330ml', price: 30000, description: 'Bia Sài Gòn Special chai xanh lùn ướp lạnh sâu, thơm hoa bia dịu êm, phục vụ kèm ly đá.', image_key: 'menu/bia-saigon-xanh', is_cutout: 0, available: 1, active: 1, sort_order: 36 },
  { id: 'bia-tiger-bac', name: 'Bia Tiger Crystal (Bạc)', tab: 'Bia & Rượu', cat: 'Bia lạnh', portion: '1 lon 330ml', price: 35000, description: 'Bia Tiger Crystal lon bạc ướp lạnh -1°C sảng khoái, hậu vị sạch, rất hợp đồ nướng hải sản.', image_key: 'menu/bia-tiger-bac', is_cutout: 0, available: 1, active: 1, sort_order: 37 },
  { id: 'bia-333', name: 'Bia 333', tab: 'Bia & Rượu', cat: 'Bia lạnh', portion: '1 lon 330ml', price: 28000, description: 'Bia 333 lon trắng đỏ quen thuộc, vị lager đậm đà đặc trưng miền Nam.', image_key: 'menu/bia-333', is_cutout: 0, available: 1, active: 1, sort_order: 38 },
  { id: 'bia-thap-tuoi', name: 'Tháp bia tươi 3 lít', tab: 'Bia & Rượu', cat: 'Bia lạnh', portion: '1 tháp 3L', price: 280000, description: 'Tháp bia tươi kèm lõi đá giữ lạnh cho bàn nhóm 4–6 người, tặng kèm lạc rang.', image_key: 'menu/bia-thap-tuoi', is_cutout: 0, available: 1, active: 1, sort_order: 39 },
  // Tab 5: Bia & Rượu — Rượu truyền thống (40..44)
  { id: 'ruou-nep-cai', name: 'Rượu nếp cái hoa vàng', tab: 'Bia & Rượu', cat: 'Rượu truyền thống', portion: '1 nậm 500ml', price: 110000, description: 'Rượu nếp cái hoa vàng ủ men thuốc bắc thủ công trong nậm sành Bát Tràng, thơm êm dịu.', image_key: 'menu/ruou-nep-cai', is_cutout: 0, available: 1, active: 1, sort_order: 40 },
  { id: 'ruou-tao-meo', name: 'Rượu táo mèo Tây Bắc', tab: 'Bia & Rượu', cat: 'Rượu truyền thống', portion: '1 bình 500ml', price: 120000, description: 'Rượu ngâm táo mèo rừng Tây Bắc trong bình thuỷ tinh, chua chát dịu, hậu ngọt thanh.', image_key: 'menu/ruou-tao-meo', is_cutout: 0, available: 1, active: 1, sort_order: 41 },
  { id: 'ruou-mo-yen-tu', name: 'Rượu mơ vàng Yên Tử', tab: 'Bia & Rượu', cat: 'Rượu truyền thống', portion: '1 bình 500ml', price: 125000, description: 'Rượu mơ vàng Yên Tử ủ chum màu hổ phách, vị chua ngọt thơm nồng, hợp cả nam và nữ.', image_key: 'menu/ruou-mo-yen-tu', is_cutout: 0, available: 1, active: 1, sort_order: 42 },
  { id: 'ruou-chuoi-hot', name: 'Rượu chuối hột rừng', tab: 'Bia & Rượu', cat: 'Rượu truyền thống', portion: '1 bình 500ml', price: 115000, description: 'Rượu chuối hột rừng thái lát ngâm lâu năm, màu nâu cánh gián đậm đà chuẩn vị nhậu Việt.', image_key: 'menu/ruou-chuoi-hot', is_cutout: 0, available: 1, active: 1, sort_order: 43 },
  { id: 'ruou-ba-kich', name: 'Rượu ba kích tím', tab: 'Bia & Rượu', cat: 'Rượu truyền thống', portion: '1 bình 500ml', price: 135000, description: 'Rượu ba kích tím Quảng Ninh ngâm rễ tươi, sắc tím đặc trưng, thơm nồng và êm hậu.', image_key: 'menu/ruou-ba-kich', is_cutout: 0, available: 1, active: 1, sort_order: 44 },
]);

function resolveDbPath(customPath) {
  const raw = customPath || process.env.HV_DB_PATH;
  if (raw === ':memory:') return ':memory:';
  const resolved = raw
    ? path.resolve(raw)
    : path.join(__dirname, '..', '..', 'data', 'huong-viet.db');
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  return resolved;
}

/**
 * Computes business date/month/year/hour in Asia/Ho_Chi_Minh (fixed UTC+7, no DST).
 */
function getBusinessClock(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const vn = new Date(d.getTime() + 7 * 3600 * 1000);
  const y = String(vn.getUTCFullYear());
  const m = String(vn.getUTCMonth() + 1).padStart(2, '0');
  const day = String(vn.getUTCDate()).padStart(2, '0');
  const hr = vn.getUTCHours();
  const min = String(vn.getUTCMinutes()).padStart(2, '0');
  return {
    iso: d.toISOString(),
    business_date: `${y}-${m}-${day}`,
    business_month: `${y}-${m}`,
    business_year: y,
    business_hour: hr,
    hm: `${String(hr).padStart(2, '0')}:${min}`,
    compactDate: `${y}${m}${day}`,
  };
}

function foldVi(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase();
}

const MAX_VND = 1_000_000_000_000;
const MAX_ORDER_VND = 2_500_000_000_000;
const MAX_CASH_VND = 5_000_000_000_000;
const MAX_ITEMS_PER_REQUEST = 500;
const MAX_LINES_PER_ORDER = 1000;
const MIN_SORT_ORDER = -1_000_000;
const MAX_SORT_ORDER = 1_000_000;

function chunkedInQuery(ids, chunkSize = 500, runChunkFn) {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const size = Math.max(1, Math.min(900, Math.floor(Number(chunkSize) || 500)));
  const uniqueIds = Array.from(new Set(ids));
  if (uniqueIds.length <= size) {
    const ph = uniqueIds.map(() => '?').join(',');
    return runChunkFn(uniqueIds, ph);
  }
  const out = [];
  for (let offset = 0; offset < uniqueIds.length; offset += size) {
    const chunk = uniqueIds.slice(offset, offset + size);
    const ph = chunk.map(() => '?').join(',');
    const rows = runChunkFn(chunk, ph);
    for (let i = 0; i < rows.length; i++) {
      out.push(rows[i]);
    }
  }
  return out;
}

function normalizeTableCode(raw, { padSingleDigit = false } = {}) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (/^\d+$/.test(s)) {
    const stripped = s.replace(/^0+(?=\d)/, '');
    if (padSingleDigit) return stripped.length === 1 ? `0${stripped}` : stripped;
    return s;
  }
  return s;
}

function matchTableFromList(tables, rawCode) {
  const s = String(rawCode ?? '').trim();
  if (!s) return null;
  const lower = s.toLowerCase();
  for (let i = 0; i < tables.length; i++) {
    if (String(tables[i].code).toLowerCase() === lower) {
      return tables[i];
    }
  }
  if (/^\d+$/.test(s)) {
    const canon = s.replace(/^0+(?=\d)/, '');
    for (let i = 0; i < tables.length; i++) {
      const code = String(tables[i].code);
      if (/^\d+$/.test(code) && code.replace(/^0+(?=\d)/, '') === canon) {
        return tables[i];
      }
    }
  }
  return null;
}

function clampNum(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function clampSortOrder(v, fallback = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_SORT_ORDER, Math.max(MIN_SORT_ORDER, Math.round(n)));
}

function calcOrderTotals({
  items = [],
  discount_type = 'amount',
  discount_value = 0,
  vat_rate = 0,
  service_rate = 0,
} = {}) {
  const activeItems = items.filter((it) => it && it.status !== 'cancelled');
  let subtotalBig = 0n;
  let hasUnsafeOperand = false;
  let item_count = 0;
  let served_count = 0;
  let served_line_count = 0;

  for (let i = 0; i < activeItems.length; i++) {
    const it = activeItems[i];
    const rawPrice = Number(it.unit_price);
    const rawQty = Number(it.qty);
    const price = Number.isFinite(rawPrice) ? Math.max(0, Math.round(rawPrice)) : rawPrice > 0 ? Infinity : 0;
    const qty = Number.isFinite(rawQty) ? Math.max(0, Math.round(rawQty)) : rawQty > 0 ? Infinity : 0;
    if (!Number.isSafeInteger(price) || !Number.isSafeInteger(qty)) {
      hasUnsafeOperand = true;
    } else {
      subtotalBig += BigInt(price) * BigInt(qty);
    }
    item_count += Number.isFinite(qty) ? qty : 0;
    if (it.status === 'served') {
      served_count += Number.isFinite(qty) ? qty : 0;
      served_line_count += 1;
    }
  }

  const subtotal = hasUnsafeOperand ? Number.MAX_SAFE_INTEGER + 2 : Number(subtotalBig);

  const dType = discount_type === 'percent' ? 'percent' : 'amount';
  const normDiscountVal =
    dType === 'percent'
      ? Math.round(clampNum(discount_value, 0, 100))
      : Math.min(MAX_VND, Math.max(0, Math.round(clampNum(discount_value, 0, MAX_VND))));

  const discount_amount =
    dType === 'percent'
      ? Math.round((subtotal * normDiscountVal) / 100)
      : Math.min(subtotal, normDiscountVal);

  const after_discount = Math.max(0, subtotal - discount_amount);
  const normServiceRate = clampNum(service_rate, 0, 100);
  const normVatRate = clampNum(vat_rate, 0, 100);

  const service_amount = Math.round(after_discount * (normServiceRate / 100));
  const vat_amount = Math.round((after_discount + service_amount) * (normVatRate / 100));
  const grand_total = after_discount + service_amount + vat_amount;

  return {
    subtotal,
    discount_type: dType,
    discount_value: normDiscountVal,
    discount_amount,
    after_discount,
    service_rate: normServiceRate,
    service_amount,
    vat_rate: normVatRate,
    vat_amount,
    grand_total,
    item_count,
    served_count,
    unserved_count: Math.max(0, item_count - served_count),
    line_count: activeItems.length,
    served_line_count,
  };
}

function enrichOrderItemRow(it) {
  if (!it) return it;
  if (Array.isArray(it.modifiers)) {
    const out = Object.prototype.hasOwnProperty.call(it, 'image_url')
      ? it
      : { ...it, image_url: null };
    return Array.isArray(out.allergens)
      ? out
      : { ...out, allergens: normalizeAllergens(out.allergens) };
  }
  let modifiers = [];
  if (typeof it.modifiers_json === 'string' && it.modifiers_json.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(it.modifiers_json);
      if (Array.isArray(parsed)) modifiers = parsed;
    } catch (_) {}
  }
  return {
    ...it,
    image_url: typeof it.image_url === 'string' && it.image_url.length > 0 ? it.image_url : null,
    allergens: normalizeAllergens(it.allergens),
    custom_note: typeof it.custom_note === 'string' ? it.custom_note : '',
    modifiers,
  };
}

function hydrateOrderRow(orderRow, rawItemRows) {
  if (!orderRow) return null;
  const itemRows = (rawItemRows || []).map(enrichOrderItemRow);
  const totals = calcOrderTotals({
    items: itemRows,
    discount_type: orderRow.discount_type,
    discount_value: orderRow.discount_value,
    vat_rate: orderRow.vat_rate,
    service_rate: orderRow.service_rate,
  });

  const roundMap = new Map();
  for (let i = 0; i < itemRows.length; i++) {
    const it = itemRows[i];
    if (!roundMap.has(it.round_no)) {
      roundMap.set(it.round_no, {
        round_no: it.round_no,
        round_note: it.round_note || '',
        ordered_at: it.ordered_at,
        items: [],
      });
    }
    roundMap.get(it.round_no).items.push(it);
  }

  const STAGE = { pending: 0, cooking: 1, ready_for_hall: 2, served: 3 };
  const rounds = Array.from(roundMap.values())
    .sort((a, b) => a.round_no - b.round_no)
    .map((r) => {
      const active = r.items.filter((x) => x.status !== 'cancelled');
      let status_stage = -1;
      if (active.length > 0) {
        status_stage = active.every((x) => x.status === 'served')
          ? 3
          : Math.min(...active.map((x) => (STAGE[x.status] !== undefined ? STAGE[x.status] : 0)));
      }
      return { ...r, status_stage };
    });

  return {
    ...orderRow,
    ...totals,
    totals,
    items: itemRows,
    rounds,
  };
}

function enrichReservationRow(row) {
  if (!row) return null;
  let preordered_items = [];
  try {
    const parsed = JSON.parse(row.preordered_json || '[]');
    if (Array.isArray(parsed)) preordered_items = parsed;
  } catch (_) {}
  return {
    ...row,
    preordered_items,
  };
}

function nextSequentialCode(existingCodes, prefix) {
  let maxSeq = 0;
  for (let i = 0; i < existingCodes.length; i++) {
    const code = String(existingCodes[i] || '');
    if (code.startsWith(prefix)) {
      const tail = code.slice(prefix.length);
      const m = /^(\d+)/.exec(tail);
      if (m) {
        const n = parseInt(m[1], 10);
        if (n > maxSeq) maxSeq = n;
      }
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(3, '0')}`;
}

/* ---------------- Deterministic Multi-Period Historical Invoice Seed ---------------- */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function vnLocalToUtcMs(y, m, d, hr = 12, min = 0, sec = 0) {
  return Date.UTC(y, m - 1, d, hr, min, sec) - 7 * 3600 * 1000;
}

function daysInMonth(year, month1Based) {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function buildHistoricalSeed(seedNow = new Date()) {
  const rand = mulberry32(0x48563236); // 'HV26'
  const nowDate = seedNow instanceof Date ? seedNow : new Date(seedNow);
  const nowMs = nowDate.getTime();
  const nowClk = getBusinessClock(nowDate);
  const curY = parseInt(nowClk.business_year, 10);
  const curM = parseInt(nowClk.business_month.slice(5, 7), 10);
  const curD = parseInt(nowClk.business_date.slice(8, 10), 10);

  const todayStartMs = vnLocalToUtcMs(curY, curM, curD, 0, 0, 0);
  const tenAmMs = vnLocalToUtcMs(curY, curM, curD, 10, 0, 0);
  const upperTodayMs = Math.max(todayStartMs, nowMs - 60 * 1000);
  const lowerTodayMs = upperTodayMs > tenAmMs + 15 * 60 * 1000 ? tenAmMs : todayStartMs;
  const todaySpan = Math.max(0, upperTodayMs - lowerTodayMs);

  const slots = [];

  // (a) Earlier today: 6 invoices (guaranteed todayStartMs <= paidMs <= nowMs)
  for (let i = 0; i < 6; i++) {
    const frac = (i + 0.15 + rand() * 0.7) / 6;
    const paidMs = Math.min(nowMs, Math.max(todayStartMs, Math.round(lowerTodayMs + todaySpan * frac)));
    const durMs = (25 + Math.floor(rand() * 30)) * 60 * 1000;
    const openedMs = Math.max(todayStartMs, paidMs - durMs);
    slots.push({ openedMs, paidMs });
  }

  // (b) Past 29 days: 38 invoices across hours 10..21 VN time
  for (let i = 0; i < 38; i++) {
    const dayOffset = 1 + (i % 29);
    const dayStartMs = todayStartMs - dayOffset * 86400 * 1000;
    const hr = 10 + Math.floor(rand() * 12);
    const min = Math.floor(rand() * 60);
    const sec = Math.floor(rand() * 60);
    const paidMs = dayStartMs + (hr * 3600 + min * 60 + sec) * 1000;
    const openedMs = paidMs - (30 + Math.floor(rand() * 36)) * 60 * 1000;
    slots.push({ openedMs, paidMs });
  }

  // (c) Earlier months of current calendar year (1..curM-1): 40 invoices
  if (curM > 1) {
    for (let i = 0; i < 40; i++) {
      const m = 1 + (i % (curM - 1));
      const maxD = daysInMonth(curY, m);
      const d = 1 + Math.floor(rand() * maxD);
      const hr = 10 + Math.floor(rand() * 12);
      const min = Math.floor(rand() * 60);
      const sec = Math.floor(rand() * 60);
      const paidMs = vnLocalToUtcMs(curY, m, d, hr, min, sec);
      const openedMs = paidMs - (30 + Math.floor(rand() * 40)) * 60 * 1000;
      slots.push({ openedMs, paidMs });
    }
  }

  // (d) Previous calendar year (curY - 1): 24 invoices (or 64 if curM === 1 to keep ~108 total)
  const prevYearCount = curM > 1 ? 24 : 64;
  for (let i = 0; i < prevYearCount; i++) {
    const m = 1 + (i % 12);
    const maxD = daysInMonth(curY - 1, m);
    const d = 1 + Math.floor(rand() * maxD);
    const hr = 11 + Math.floor(rand() * 11);
    const min = Math.floor(rand() * 60);
    const sec = Math.floor(rand() * 60);
    const paidMs = vnLocalToUtcMs(curY - 1, m, d, hr, min, sec);
    const openedMs = paidMs - (30 + Math.floor(rand() * 40)) * 60 * 1000;
    slots.push({ openedMs, paidMs });
  }

  slots.sort((a, b) => a.paidMs - b.paidMs);

  const CASHIERS = ['Thu ngân Lan', 'Thu ngân Minh', 'Thu ngân Hương'];
  const dateSeqMap = new Map();
  const seeded = [];

  for (let sIdx = 0; sIdx < slots.length; sIdx++) {
    const slot = slots[sIdx];
    const clk = getBusinessClock(new Date(slot.paidMs));
    const seq = (dateSeqMap.get(clk.compactDate) || 0) + 1;
    dateSeqMap.set(clk.compactDate, seq);
    const invoice_code = `HD-${clk.compactDate}-${String(seq).padStart(3, '0')}`;

    const isTakeaway = rand() >= 0.9;
    let order_type = 'dine_in';
    let table_code = 'MV';
    let table_name = 'Mang về';
    let zone = 'Mang về';
    let guest_count = 1;

    if (!isTakeaway) {
      const tbl = SEED_TABLES[Math.floor(rand() * SEED_TABLES.length)];
      table_code = tbl.code;
      table_name = tbl.name;
      zone = tbl.zone;
      guest_count = Math.min(tbl.seats, 1 + Math.floor(rand() * 5));
    } else {
      order_type = 'takeaway';
    }

    const lineCount = 2 + Math.floor(rand() * 4); // 2..5 distinct dishes
    const pickedIndices = new Set();
    // First dish: signature mains (0..25)
    pickedIndices.add(Math.floor(rand() * 26));
    // Last dish: drinks/desserts (26..33)
    pickedIndices.add(26 + Math.floor(rand() * 8));
    while (pickedIndices.size < lineCount) {
      pickedIndices.add(Math.floor(rand() * SEED_MENU_ITEMS.length));
    }

    const items = [];
    for (const dishIdx of pickedIndices) {
      const dish = SEED_MENU_ITEMS[dishIdx];
      const qty = 1 + Math.floor(rand() * 3);
      items.push({
        item_id: dish.id,
        dish_name: dish.name,
        tab: dish.tab,
        cat: dish.cat,
        portion: dish.portion,
        unit_price: dish.price,
        qty,
        line_total: dish.price * qty,
        note: '',
        status: 'served',
      });
    }

    const discRoll = rand();
    let discount_type = 'amount';
    let discount_value = 0;
    if (discRoll >= 0.8 && discRoll < 0.92) {
      discount_type = 'percent';
      discount_value = rand() < 0.5 ? 5 : 10;
    } else if (discRoll >= 0.92) {
      discount_type = 'amount';
      discount_value = rand() < 0.5 ? 10000 : 20000;
    }

    const vat_rate = 8;
    const service_rate = 0;
    const totals = calcOrderTotals({
      items,
      discount_type,
      discount_value,
      vat_rate,
      service_rate,
    });

    const pmRoll = rand();
    const payment_method = pmRoll < 0.45 ? 'cash' : pmRoll < 0.83 ? 'transfer' : 'card';
    let cash_tendered = totals.grand_total;
    let change_due = 0;
    if (payment_method === 'cash' && rand() >= 0.25) {
      cash_tendered = Math.ceil(totals.grand_total / 50000) * 50000;
      change_due = cash_tendered - totals.grand_total;
    }

    const cashier_name = CASHIERS[Math.floor(rand() * CASHIERS.length)];

    seeded.push({
      invoice: {
        invoice_code,
        order_id: null,
        order_type,
        is_split: 0,
        table_code,
        table_name,
        zone,
        guest_count,
        item_count: totals.item_count,
        subtotal: totals.subtotal,
        discount_type: totals.discount_type,
        discount_value: totals.discount_value,
        discount_amount: totals.discount_amount,
        vat_rate: totals.vat_rate,
        vat_amount: totals.vat_amount,
        service_rate: totals.service_rate,
        service_amount: totals.service_amount,
        grand_total: totals.grand_total,
        payment_method,
        cash_tendered,
        change_due,
        cashier_name,
        note: '',
        opened_at: new Date(slot.openedMs).toISOString(),
        paid_at: clk.iso,
        business_date: clk.business_date,
        business_month: clk.business_month,
        business_year: clk.business_year,
        business_hour: clk.business_hour,
      },
      items: items.map(({ status: _st, ...rest }) => rest),
    });
  }

  return seeded;
}

function defaultDishCostPrice(price) {
  const p = Math.max(0, Math.round(Number(price) || 0));
  return Math.max(1000, Math.round((p * 0.36) / 1000) * 1000);
}

const SEED_INGREDIENTS = Object.freeze([
  { name: 'Thịt bò tái', category: 'Thịt & Hải sản', unit: 'kg', stock_qty: 2.5, min_qty: 5, unit_cost: 240000, supplier: 'Thực phẩm Sạch Hà Nội' },
  { name: 'Bánh phở tươi', category: 'Bún & Gạo', unit: 'kg', stock_qty: 4, min_qty: 8, unit_cost: 22000, supplier: 'Lò Bánh phở Gia truyền' },
  { name: 'Sườn cốt lết', category: 'Thịt & Hải sản', unit: 'kg', stock_qty: 12, min_qty: 6, unit_cost: 145000, supplier: 'Thực phẩm Sạch Hà Nội' },
  { name: 'Gạo tấm', category: 'Bún & Gạo', unit: 'kg', stock_qty: 35, min_qty: 15, unit_cost: 19000, supplier: 'Kho Gạo Miền Tây' },
  { name: 'Tôm tươi', category: 'Thịt & Hải sản', unit: 'kg', stock_qty: 6.5, min_qty: 4, unit_cost: 260000, supplier: 'Hải sản Hạ Long' },
  { name: 'Cà phê Robusta', category: 'Đồ uống', unit: 'kg', stock_qty: 8, min_qty: 3, unit_cost: 195000, supplier: 'Cà phê Buôn Ma Thuột' },
  { name: 'Sữa đặc', category: 'Đồ uống', unit: 'lon', stock_qty: 24, min_qty: 12, unit_cost: 24000, supplier: 'Nhà phân phối Minh An' },
  { name: 'Nước mắm cốt', category: 'Gia vị', unit: 'lít', stock_qty: 14, min_qty: 5, unit_cost: 85000, supplier: 'Nước mắm Phú Quốc' },
  { name: 'Chanh tươi', category: 'Rau củ', unit: 'kg', stock_qty: 1.5, min_qty: 3, unit_cost: 32000, supplier: 'Nông trại Đà Lạt' },
  { name: 'Rau thơm hỗn hợp', category: 'Rau củ', unit: 'kg', stock_qty: 6, min_qty: 3, unit_cost: 45000, supplier: 'Nông trại Đà Lạt' },
  { name: 'Đậu phộng rang', category: 'Gia vị', unit: 'kg', stock_qty: 5, min_qty: 2, unit_cost: 68000, supplier: 'Kho Nông sản Kinh Bắc' },
  { name: 'Bánh tráng', category: 'Bún & Gạo', unit: 'gói', stock_qty: 28, min_qty: 10, unit_cost: 16000, supplier: 'Cơ sở Bánh tráng Tây Ninh' },
]);

const SEED_STAFF = Object.freeze([
  { staff_code: 'NV00', demo_pin: '999999', name: 'Chủ quán Hương Việt', role: 'owner', phone: '0900 000 001', shift: 'full', salary_note: 'Chủ sở hữu', active: 1 },
  { staff_code: 'NV01', demo_pin: '123456', name: 'Nguyễn Minh Anh', role: 'manager', phone: '0901 234 501', shift: 'full', salary_note: '18.000.000đ/tháng', active: 1 },
  { staff_code: 'NV02', demo_pin: '234567', name: 'Trần Thu Hà', role: 'cashier', phone: '0902 345 602', shift: 'morning', salary_note: '9.500.000đ/tháng', active: 1 },
  { staff_code: 'NV03', demo_pin: '345678', name: 'Lê Hoàng Nam', role: 'chef', phone: '0904 567 804', shift: 'full', salary_note: '22.000.000đ/tháng', active: 1 },
  { staff_code: 'NV04', demo_pin: '456789', name: 'Phạm Gia Huy', role: 'kitchen', phone: '0905 678 905', shift: 'morning', salary_note: '11.000.000đ/tháng', active: 1 },
  { staff_code: 'NV05', demo_pin: '567890', name: 'Vũ Ngọc Lan', role: 'hall', phone: '0907 890 107', shift: 'morning', salary_note: '8.500.000đ/tháng', active: 1 },
  { staff_code: 'NV06', demo_pin: '678901', name: 'Lê Minh Quân', role: 'cashier', phone: '0903 456 703', shift: 'evening', salary_note: '9.500.000đ/tháng', active: 1 },
  { staff_code: 'NV07', demo_pin: '789012', name: 'Hoàng Thị Mai', role: 'kitchen', phone: '0906 789 006', shift: 'afternoon', salary_note: '10.500.000đ/tháng', active: 1 },
  { staff_code: 'NV08', demo_pin: '890123', name: 'Bùi Tuấn Kiệt', role: 'hall', phone: '0908 901 208', shift: 'evening', salary_note: '8.500.000đ/tháng', active: 1 },
]);

const DEMO_STAFF_PINS = Object.freeze(
  SEED_STAFF.reduce((acc, s) => {
    acc[s.staff_code] = s.demo_pin;
    return acc;
  }, {})
);

function parseCustomPermissionsJson(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return typeof security.sanitizeCustomPermissions === 'function'
      ? security.sanitizeCustomPermissions(raw)
      : Object.assign({}, raw);
  }
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return typeof security.sanitizeCustomPermissions === 'function'
      ? security.sanitizeCustomPermissions(parsed)
      : (parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {});
  } catch (_) {
    return {};
  }
}

function sanitizeStaff(row, rolePermsMap = null) {
  if (!row) return null;
  const { pin_hash: _ph, pin_salt: _ps, ...safe } = row;
  const custom_permissions = parseCustomPermissionsJson(safe.custom_permissions_json ?? safe.custom_permissions);
  const role = String(safe.role || 'hall').toLowerCase();
  const is_owner = role === 'owner';
  const effective_permissions =
    typeof security.resolveEffectivePermissions === 'function'
      ? security.resolveEffectivePermissions(role, rolePermsMap || undefined, custom_permissions)
      : [];
  return {
    ...safe,
    role,
    is_owner,
    staff_code: String(safe.staff_code || `NV${String(safe.id || 0).padStart(2, '0')}`).toUpperCase(),
    must_change_pin: Number(safe.must_change_pin) ? 1 : 0,
    failed_attempts: Math.max(0, Math.round(Number(safe.failed_attempts) || 0)),
    locked_until: safe.locked_until || null,
    active: Number(safe.active) ? 1 : 0,
    badge_id: safe.badge_id || null,
    badge_version: Math.max(1, Math.round(Number(safe.badge_version) || 1)),
    badge_issued_at: safe.badge_issued_at || null,
    badge_revoked_at: safe.badge_revoked_at || null,
    badge_issued_by: safe.badge_issued_by || null,
    has_badge: Boolean(safe.badge_id && !safe.badge_revoked_at),
    custom_permissions,
    effective_permissions,
    permissions: effective_permissions,
  };
}

function calcAttendanceMinutes({ clock_in, break_start = null, break_end = null, clock_out = null } = {}) {
  const startMs = Date.parse(clock_in || '');
  const endMs = clock_out ? Date.parse(clock_out) : Date.now();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return { worked_minutes: 0, overtime_minutes: 0 };
  }
  let grossMin = (endMs - startMs) / 60000;
  if (break_start) {
    const bStart = Date.parse(break_start);
    const bEnd = break_end ? Date.parse(break_end) : endMs;
    if (Number.isFinite(bStart) && Number.isFinite(bEnd) && bEnd > bStart) {
      grossMin -= (Math.min(bEnd, endMs) - Math.max(bStart, startMs)) / 60000;
    }
  }
  const worked_minutes = Math.max(0, Math.round(grossMin));
  const overtime_minutes = Math.max(0, worked_minutes - 480);
  return { worked_minutes, overtime_minutes };
}

function buildInitialAttendance(staffRows = [], seedNow = new Date()) {
  const nowDate = seedNow instanceof Date ? seedNow : new Date(seedNow);
  const nowMs = nowDate.getTime();
  const clk = getBusinessClock(nowDate);
  const curY = parseInt(clk.business_year, 10);
  const curM = parseInt(clk.business_month.slice(5, 7), 10);
  const curD = parseInt(clk.business_date.slice(8, 10), 10);
  const todayStartMs = vnLocalToUtcMs(curY, curM, curD, 0, 0, 0);
  const ydayStartMs = todayStartMs - 86400 * 1000;
  const byCode = new Map(staffRows.map((s) => [String(s.staff_code).toUpperCase(), s]));
  const pick = (code) => byCode.get(code) || null;
  const out = [];
  const defs = [
    // 3 yesterday completed shifts
    { code: 'NV01', shift_label: 'Full', inMs: ydayStartMs + 8 * 3600000, bsMs: ydayStartMs + 13 * 3600000, beMs: ydayStartMs + 13.5 * 3600000, outMs: ydayStartMs + 17 * 3600000, status: 'done', note: 'Hoàn tất ca ngày hôm qua', ip: '192.168.1.10' },
    { code: 'NV02', shift_label: 'Ca sáng', inMs: ydayStartMs + 7 * 3600000, bsMs: null, beMs: null, outMs: ydayStartMs + 15 * 3600000, status: 'done', note: '', ip: '192.168.1.12' },
    { code: 'NV06', shift_label: 'Ca tối', inMs: ydayStartMs + 14 * 3600000, bsMs: null, beMs: null, outMs: ydayStartMs + 22.75 * 3600000, status: 'done', note: 'Tăng ca dọn quầy cuối ngày', ip: '192.168.1.12' },
    // 3 today active working shifts
    { code: 'NV01', shift_label: 'Full', inMs: Math.min(nowMs - 4 * 3600000, todayStartMs + 8 * 3600000), bsMs: null, beMs: null, outMs: null, status: 'working', note: '', ip: '192.168.1.10' },
    { code: 'NV02', shift_label: 'Ca sáng', inMs: Math.min(nowMs - 3 * 3600000, todayStartMs + 7.5 * 3600000), bsMs: null, beMs: null, outMs: null, status: 'working', note: '', ip: '192.168.1.12' },
    { code: 'NV04', shift_label: 'Ca sáng', inMs: Math.min(nowMs - 2.5 * 3600000, todayStartMs + 8.25 * 3600000), bsMs: null, beMs: null, outMs: null, status: 'working', note: 'Chuẩn bị nước dùng phở', ip: '192.168.1.15' },
  ];
  for (const d of defs) {
    const s = pick(d.code);
    if (!s) continue;
    const clock_in = new Date(d.inMs).toISOString();
    const break_start = d.bsMs ? new Date(d.bsMs).toISOString() : null;
    const break_end = d.beMs ? new Date(d.beMs).toISOString() : null;
    const clock_out = d.outMs ? new Date(d.outMs).toISOString() : null;
    const mins = d.status === 'done'
      ? calcAttendanceMinutes({ clock_in, break_start, break_end, clock_out })
      : { worked_minutes: 0, overtime_minutes: 0 };
    out.push({
      staff_id: s.id,
      staff_code: s.staff_code,
      staff_name: s.name,
      role: s.role,
      shift_label: d.shift_label,
      clock_in,
      break_start,
      break_end,
      clock_out,
      worked_minutes: mins.worked_minutes,
      overtime_minutes: mins.overtime_minutes,
      ip_address: d.ip,
      status: d.status,
      note: d.note,
      adjusted_by_id: null,
      adjusted_by_name: null,
      created_at: clock_in,
      updated_at: clock_out || clock_in,
    });
  }
  return out;
}

const SEED_CUSTOMERS = Object.freeze([
  { name: 'Nguyễn Minh Châu', phone: '0912 101 201', visits: 18, total_spent: 5420000, points: 542, tier: 'vip', favorite_dish: 'Phở bò tái', notes: 'Ưa bàn sân vườn yên tĩnh' },
  { name: 'Trần Quang Huy', phone: '0913 202 302', visits: 14, total_spent: 4180000, points: 418, tier: 'vip', favorite_dish: 'Chả cá Lã Vọng', notes: 'Hay đặt phòng riêng cuối tuần' },
  { name: 'Lê Thu Hà', phone: '0914 303 403', visits: 10, total_spent: 2650000, points: 265, tier: 'gold', favorite_dish: 'Bún chả Hà Nội', notes: 'Không ăn cay' },
  { name: 'Phạm Gia Bảo', phone: '0915 404 504', visits: 8, total_spent: 2120000, points: 212, tier: 'gold', favorite_dish: 'Cơm tấm sườn bì trứng', notes: 'Thêm chén canh' },
  { name: 'Đỗ Ngọc Ánh', phone: '0916 505 605', visits: 6, total_spent: 1480000, points: 148, tier: 'silver', favorite_dish: 'Gỏi cuốn tôm thịt', notes: '' },
  { name: 'Võ Thành Đạt', phone: '0917 606 706', visits: 5, total_spent: 1290000, points: 129, tier: 'silver', favorite_dish: 'Bún bò Huế', notes: 'Ít hành lá' },
  { name: 'Ngô Phương Linh', phone: '0918 707 807', visits: 4, total_spent: 940000, points: 94, tier: 'silver', favorite_dish: 'Cà phê trứng', notes: '' },
  { name: 'Huỳnh Tấn Phát', phone: '0919 808 908', visits: 2, total_spent: 520000, points: 52, tier: 'regular', favorite_dish: 'Phở gà ta', notes: '' },
  { name: 'Dương Khánh Ly', phone: '0932 909 009', visits: 2, total_spent: 410000, points: 41, tier: 'regular', favorite_dish: 'Bánh xèo miền Tây', notes: 'Khách mới giới thiệu' },
  { name: 'Phan Hoàng Long', phone: '0933 111 210', visits: 1, total_spent: 265000, points: 26, tier: 'regular', favorite_dish: 'Bánh mì thịt nướng', notes: '' },
]);

const SEED_PROMOTIONS = Object.freeze([
  { code: 'HUONGVIET10', name: 'Khách quen giảm 10%', type: 'percent', value: 10, min_order: 0, max_discount: 100000, expires_at: '2027-12-31', used_count: 28, active: 1 },
  { code: 'TRUA15', name: 'Ưu đãi bữa trưa 15%', type: 'percent', value: 15, min_order: 200000, max_discount: 120000, expires_at: '2027-06-30', used_count: 14, active: 1 },
  { code: 'GIAM30K', name: 'Giảm ngay 30.000đ', type: 'fixed', value: 30000, min_order: 250000, max_discount: null, expires_at: '2027-06-30', used_count: 19, active: 1 },
  { code: 'BANMOI50', name: 'Tri ân bàn tiệc 50k', type: 'fixed', value: 50000, min_order: 500000, max_discount: null, expires_at: '2027-12-31', used_count: 6, active: 1 },
]);

function buildInitialShifts(seedNow = new Date()) {
  const nowDate = seedNow instanceof Date ? seedNow : new Date(seedNow);
  const clk = getBusinessClock(nowDate);
  const curY = parseInt(clk.business_year, 10);
  const curM = parseInt(clk.business_month.slice(5, 7), 10);
  const curD = parseInt(clk.business_date.slice(8, 10), 10);
  const todayStartMs = vnLocalToUtcMs(curY, curM, curD, 0, 0, 0);
  const ydayStartMs = todayStartMs - 86400 * 1000;
  const twoDaysStartMs = todayStartMs - 2 * 86400 * 1000;
  return [
    {
      cashier_name: 'Trần Thị Lan',
      shift_label: 'Ca sáng',
      opening_cash: 2000000,
      expected_cash: 3420000,
      counted_cash: 3420000,
      variance: 0,
      total_cash: 1420000,
      total_transfer: 1180000,
      total_card: 640000,
      invoice_count: 11,
      status: 'closed',
      note: 'Khớp két đủ 100%',
      opened_at: new Date(twoDaysStartMs + 7 * 3600 * 1000).toISOString(),
      closed_at: new Date(twoDaysStartMs + 15 * 3600 * 1000).toISOString(),
    },
    {
      cashier_name: 'Lê Minh Quân',
      shift_label: 'Ca tối',
      opening_cash: 2000000,
      expected_cash: 3980000,
      counted_cash: 3960000,
      variance: -20000,
      total_cash: 1980000,
      total_transfer: 1520000,
      total_card: 890000,
      invoice_count: 14,
      status: 'closed',
      note: 'Lệch nhẹ 20k tiền lẻ',
      opened_at: new Date(ydayStartMs + 15 * 3600 * 1000).toISOString(),
      closed_at: new Date(ydayStartMs + 22 * 3600 * 1000).toISOString(),
    },
    {
      cashier_name: 'Trần Thị Lan',
      shift_label: 'Ca hiện tại',
      opening_cash: 2000000,
      expected_cash: 2000000,
      counted_cash: null,
      variance: null,
      total_cash: 0,
      total_transfer: 0,
      total_card: 0,
      invoice_count: 0,
      status: 'open',
      note: 'Tiền đầu ca sẵn sàng',
      opened_at: new Date(todayStartMs).toISOString(),
      closed_at: null,
    },
  ];
}

const SEED_DISH_ALLERGENS = Object.freeze({
  'pho-bo': ['fish_sauce'],
  'pho-chin': ['fish_sauce'],
  'pho-ga': ['fish_sauce'],
  'pho-cuon': ['fish_sauce'],
  'pho-xao': ['fish_sauce', 'gluten'],
  'bun-cha': ['fish_sauce'],
  'bun-bo-hue': ['spicy', 'shellfish', 'fish_sauce'],
  'bun-rieu': ['shellfish', 'fish_sauce'],
  'bun-thit-nuong': ['peanut', 'fish_sauce'],
  'bun-dau': ['shellfish', 'fish_sauce'],
  'com-tam': ['egg', 'fish_sauce'],
  'com-ga': ['fish_sauce'],
  'com-chien': ['shellfish', 'egg'],
  'com-nieu': ['fish_sauce'],
  'banh-mi': ['gluten', 'egg'],
  'banh-mi-chao': ['gluten', 'egg', 'dairy'],
  'banh-xeo': ['shellfish', 'fish_sauce'],
  'banh-cuon': ['fish_sauce'],
  'goi-cuon': ['shellfish', 'peanut'],
  'cha-gio': ['shellfish', 'gluten', 'egg', 'fish_sauce'],
  'goi-ngo-sen': ['shellfish', 'peanut', 'fish_sauce'],
  'nem-lui': ['peanut', 'fish_sauce'],
  'cha-ca': ['shellfish', 'peanut', 'fish_sauce'],
  'oc-len': ['spicy', 'shellfish', 'fish_sauce'],
  'muc-nuong': ['spicy', 'shellfish'],
  'bo-la-lot': ['peanut', 'fish_sauce'],
  'cf-sua-da': ['dairy', 'vegetarian'],
  'cf-trung': ['egg', 'dairy', 'vegetarian'],
  'tra-chanh': ['vegetarian'],
  'nuoc-mia': ['vegetarian'],
  'che-ba-mau': ['vegetarian'],
  'banh-flan': ['egg', 'dairy', 'vegetarian'],
  'che-khuc-bach': ['dairy', 'vegetarian'],
  'sua-chua-nep': ['dairy', 'vegetarian'],
  'bia-hoi-ha-noi': ['gluten', 'vegetarian'],
  'bia-saigon-xanh': ['gluten', 'vegetarian'],
  'bia-tiger-bac': ['gluten', 'vegetarian'],
  'bia-333': ['gluten', 'vegetarian'],
  'bia-thap-tuoi': ['gluten', 'vegetarian'],
  'ruou-nep-cai': ['vegetarian'],
  'ruou-tao-meo': ['vegetarian'],
  'ruou-mo-yen-tu': ['vegetarian'],
  'ruou-chuoi-hot': ['vegetarian'],
  'ruou-ba-kich': ['vegetarian'],
});

const SEED_RECIPES = Object.freeze({
  'pho-bo': [
    { ingredient: 'Thịt bò tái', qty: 0.1 },
    { ingredient: 'Bánh phở tươi', qty: 0.18 },
    { ingredient: 'Rau thơm hỗn hợp', qty: 0.03 },
    { ingredient: 'Nước mắm cốt', qty: 0.015 },
  ],
  'pho-chin': [
    { ingredient: 'Thịt bò tái', qty: 0.09 },
    { ingredient: 'Bánh phở tươi', qty: 0.18 },
    { ingredient: 'Rau thơm hỗn hợp', qty: 0.03 },
    { ingredient: 'Nước mắm cốt', qty: 0.015 },
  ],
  'bun-cha': [
    { ingredient: 'Sườn cốt lết', qty: 0.12 },
    { ingredient: 'Bánh phở tươi', qty: 0.15 },
    { ingredient: 'Rau thơm hỗn hợp', qty: 0.04 },
    { ingredient: 'Nước mắm cốt', qty: 0.02 },
  ],
  'bun-bo-hue': [
    { ingredient: 'Thịt bò tái', qty: 0.11 },
    { ingredient: 'Bánh phở tươi', qty: 0.18 },
    { ingredient: 'Rau thơm hỗn hợp', qty: 0.03 },
    { ingredient: 'Chanh tươi', qty: 0.02 },
  ],
  'com-tam': [
    { ingredient: 'Sườn cốt lết', qty: 0.14 },
    { ingredient: 'Gạo tấm', qty: 0.2 },
    { ingredient: 'Nước mắm cốt', qty: 0.02 },
  ],
  'banh-mi': [
    { ingredient: 'Sườn cốt lết', qty: 0.09 },
    { ingredient: 'Rau thơm hỗn hợp', qty: 0.02 },
    { ingredient: 'Chanh tươi', qty: 0.01 },
  ],
  'goi-cuon': [
    { ingredient: 'Tôm tươi', qty: 0.06 },
    { ingredient: 'Bánh tráng', qty: 0.2 },
    { ingredient: 'Rau thơm hỗn hợp', qty: 0.03 },
    { ingredient: 'Đậu phộng rang', qty: 0.015 },
  ],
  'cf-sua-da': [
    { ingredient: 'Cà phê Robusta', qty: 0.025 },
    { ingredient: 'Sữa đặc', qty: 0.12 },
  ],
  'tra-chanh': [
    { ingredient: 'Chanh tươi', qty: 0.04 },
  ],
  'banh-xeo': [
    { ingredient: 'Tôm tươi', qty: 0.05 },
    { ingredient: 'Gạo tấm', qty: 0.08 },
    { ingredient: 'Rau thơm hỗn hợp', qty: 0.04 },
    { ingredient: 'Nước mắm cốt', qty: 0.02 },
  ],
  'com-ga': [
    { ingredient: 'Gạo tấm', qty: 0.2 },
    { ingredient: 'Rau thơm hỗn hợp', qty: 0.03 },
    { ingredient: 'Nước mắm cốt', qty: 0.015 },
  ],
  'cha-gio': [
    { ingredient: 'Tôm tươi', qty: 0.05 },
    { ingredient: 'Bánh tráng', qty: 0.25 },
    { ingredient: 'Rau thơm hỗn hợp', qty: 0.03 },
    { ingredient: 'Nước mắm cốt', qty: 0.015 },
  ],
});

function buildInitialAuditLogs(seedNow = new Date()) {
  const nowMs = (seedNow instanceof Date ? seedNow : new Date(seedNow)).getTime();
  return [
    { actor: 'Quản lý Nam', action: 'shift.open', entity_type: 'shift', entity_id: '3', detail: 'Mở ca hiện tại — Tiền đầu ca 2.000.000đ', created_at: new Date(nowMs - 5 * 3600000).toISOString() },
    { actor: 'Quản lý Nam', action: 'inventory.adjust', entity_type: 'ingredient', entity_id: '1', detail: 'Nhập kho Thị bò tái (+6 kg)', created_at: new Date(nowMs - 4 * 3600000).toISOString() },
    { actor: 'Bếp trưởng Hùng', action: 'recipe.update', entity_type: 'recipe', entity_id: 'pho-bo', detail: 'Cập nhật định lượng công thức Phở bò tái (4 nguyên liệu)', created_at: new Date(nowMs - 3 * 3600000).toISOString() },
    { actor: 'Quản lý Nam', action: 'dish.update', entity_type: 'menu_item', entity_id: 'bun-bo-hue', detail: 'Gắn nhãn dị ứng: Cay, Hải sản / Tôm, Nước mắm / Cá', created_at: new Date(nowMs - 2 * 3600000).toISOString() },
    { actor: 'Thu ngân Lan', action: 'settings.update', entity_type: 'settings', entity_id: 'store', detail: 'Cập nhật cấu hình VietQR Vietcombank & thông tin Wi-Fi', created_at: new Date(nowMs - 90 * 60000).toISOString() },
    { actor: 'Thu ngân Quân', action: 'shift.close', entity_type: 'shift', entity_id: '2', detail: 'Chốt Ca tối hôm qua — Lệch -20.000đ (tiền lẻ)', created_at: new Date(nowMs - 14 * 3600000).toISOString() },
  ];
}

/* ---------------- SQLite DDL (SQLITE_DQS=0 Single-Quote Compliant) ---------------- */
const SQLITE_DDL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA journal_size_limit = 67108864;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS tables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE CHECK (length(trim(code)) > 0),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  zone TEXT NOT NULL DEFAULT 'Sân vườn',
  seats INTEGER NOT NULL DEFAULT 4 CHECK (seats >= 1 AND seats <= 60),
  status TEXT NOT NULL DEFAULT 'empty' CHECK (status IN ('empty', 'occupied', 'payment_requested', 'reserved')),
  guest_count INTEGER NOT NULL DEFAULT 0 CHECK (guest_count >= 0),
  active_order_id INTEGER DEFAULT NULL,
  active_reservation_id INTEGER DEFAULT NULL,
  qr_token_version INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS menu_items (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  tab TEXT NOT NULL,
  cat TEXT NOT NULL,
  portion TEXT NOT NULL DEFAULT '1 phần',
  price INTEGER NOT NULL CHECK (price >= 0),
  cost_price INTEGER DEFAULT NULL,
  description TEXT NOT NULL DEFAULT '',
  image_key TEXT NOT NULL DEFAULT 'pho_bo',
  image_url TEXT DEFAULT NULL,
  allergens TEXT NOT NULL DEFAULT '[]',
  station_id TEXT NOT NULL DEFAULT 'hot',
  is_cutout INTEGER NOT NULL DEFAULT 0 CHECK (is_cutout IN (0, 1)),
  available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reservation_code TEXT NOT NULL UNIQUE,
  customer_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  guest_count INTEGER NOT NULL DEFAULT 2 CHECK (guest_count >= 1 AND guest_count <= 60),
  zone TEXT NOT NULL DEFAULT 'Sân vườn',
  seating_key TEXT NOT NULL DEFAULT 'garden' CHECK (seating_key IN ('garden', 'indoor')),
  booking_date TEXT NOT NULL,
  booking_time TEXT NOT NULL,
  occasion TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  preordered_json TEXT NOT NULL DEFAULT '[]',
  table_id INTEGER DEFAULT NULL REFERENCES tables(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'checked_in', 'cancelled', 'completed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  checked_in_at TEXT DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL UNIQUE,
  order_type TEXT NOT NULL DEFAULT 'dine_in' CHECK (order_type IN ('dine_in', 'takeaway')),
  table_id INTEGER DEFAULT NULL REFERENCES tables(id) ON DELETE SET NULL,
  table_code TEXT DEFAULT NULL,
  table_name TEXT DEFAULT NULL,
  zone TEXT NOT NULL DEFAULT 'Mang về',
  guest_count INTEGER NOT NULL DEFAULT 1 CHECK (guest_count >= 0),
  reservation_id INTEGER DEFAULT NULL REFERENCES reservations(id) ON DELETE SET NULL,
  parent_order_id INTEGER DEFAULT NULL REFERENCES orders(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'cancelled')),
  current_round INTEGER NOT NULL DEFAULT 0,
  discount_type TEXT NOT NULL DEFAULT 'amount' CHECK (discount_type IN ('amount', 'percent')),
  discount_value INTEGER NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  vat_rate REAL NOT NULL DEFAULT 0 CHECK (vat_rate >= 0 AND vat_rate <= 100),
  service_rate REAL NOT NULL DEFAULT 0 CHECK (service_rate >= 0 AND service_rate <= 100),
  note TEXT NOT NULL DEFAULT '',
  opened_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  closed_at TEXT DEFAULT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_one_open_per_table
  ON orders(table_id) WHERE status = 'open' AND table_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  round_no INTEGER NOT NULL DEFAULT 1 CHECK (round_no >= 1),
  item_id TEXT DEFAULT NULL REFERENCES menu_items(id) ON DELETE SET NULL,
  dish_name TEXT NOT NULL,
  portion TEXT NOT NULL DEFAULT '1 phần',
  image_key TEXT NOT NULL DEFAULT 'pho_bo',
  image_url TEXT DEFAULT NULL,
  allergens TEXT NOT NULL DEFAULT '[]',
  is_cutout INTEGER NOT NULL DEFAULT 0 CHECK (is_cutout IN (0, 1)),
  tab TEXT NOT NULL DEFAULT '',
  cat TEXT NOT NULL DEFAULT '',
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
  qty INTEGER NOT NULL CHECK (qty >= 1),
  note TEXT NOT NULL DEFAULT '',
  custom_note TEXT NOT NULL DEFAULT '',
  modifiers_json TEXT NOT NULL DEFAULT '[]',
  round_note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'qr' CHECK (source IN ('qr', 'pos', 'reservation')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending_approval', 'pending', 'cooking', 'ready_for_hall', 'served', 'cancelled')),
  cancel_reason TEXT NOT NULL DEFAULT '',
  guest_session_id INTEGER DEFAULT NULL,
  guest_label TEXT DEFAULT NULL,
  ordered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  cooking_at TEXT DEFAULT NULL,
  ready_at TEXT DEFAULT NULL,
  served_at TEXT DEFAULT NULL,
  cancelled_at TEXT DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS service_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  table_id INTEGER DEFAULT NULL REFERENCES tables(id) ON DELETE CASCADE,
  table_code TEXT NOT NULL,
  table_name TEXT NOT NULL,
  zone TEXT NOT NULL DEFAULT '',
  order_id INTEGER DEFAULT NULL REFERENCES orders(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN ('call_waiter', 'request_bill')),
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resolved')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  resolved_at TEXT DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_code TEXT NOT NULL UNIQUE,
  order_id INTEGER DEFAULT NULL REFERENCES orders(id) ON DELETE SET NULL,
  order_type TEXT NOT NULL DEFAULT 'dine_in' CHECK (order_type IN ('dine_in', 'takeaway')),
  is_split INTEGER NOT NULL DEFAULT 0 CHECK (is_split IN (0, 1)),
  table_code TEXT NOT NULL DEFAULT 'MV',
  table_name TEXT NOT NULL DEFAULT 'Mang về',
  zone TEXT NOT NULL DEFAULT 'Mang về',
  guest_count INTEGER NOT NULL DEFAULT 1,
  item_count INTEGER NOT NULL DEFAULT 0,
  subtotal INTEGER NOT NULL CHECK (subtotal >= 0),
  discount_type TEXT NOT NULL DEFAULT 'amount' CHECK (discount_type IN ('amount', 'percent')),
  discount_value INTEGER NOT NULL DEFAULT 0,
  discount_amount INTEGER NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  vat_rate REAL NOT NULL DEFAULT 0,
  vat_amount INTEGER NOT NULL DEFAULT 0 CHECK (vat_amount >= 0),
  service_rate REAL NOT NULL DEFAULT 0,
  service_amount INTEGER NOT NULL DEFAULT 0 CHECK (service_amount >= 0),
  grand_total INTEGER NOT NULL CHECK (grand_total >= 0),
  status TEXT NOT NULL DEFAULT 'paid',
  adjusted_total INTEGER DEFAULT NULL,
  refunded_total INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'transfer', 'card')),
  cash_tendered INTEGER NOT NULL DEFAULT 0 CHECK (cash_tendered >= 0),
  change_due INTEGER NOT NULL DEFAULT 0 CHECK (change_due >= 0),
  cashier_name TEXT NOT NULL DEFAULT 'Thu ngân',
  note TEXT NOT NULL DEFAULT '',
  opened_at TEXT NOT NULL,
  paid_at TEXT NOT NULL,
  business_date TEXT NOT NULL,
  business_month TEXT NOT NULL,
  business_year TEXT NOT NULL,
  business_hour INTEGER NOT NULL CHECK (business_hour >= 0 AND business_hour <= 23)
);

CREATE TABLE IF NOT EXISTS invoice_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  item_id TEXT DEFAULT NULL,
  dish_name TEXT NOT NULL,
  tab TEXT NOT NULL DEFAULT '',
  cat TEXT NOT NULL DEFAULT '',
  portion TEXT NOT NULL DEFAULT '1 phần',
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
  qty INTEGER NOT NULL CHECK (qty >= 1),
  line_total INTEGER NOT NULL CHECK (line_total >= 0),
  note TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_tables_sort ON tables(sort_order, code);
CREATE INDEX IF NOT EXISTS idx_menu_active_sort ON menu_items(active, sort_order);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, opened_at);
CREATE INDEX IF NOT EXISTS idx_orders_resv_status ON orders(reservation_id, status);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id, round_no, id);
CREATE INDEX IF NOT EXISTS idx_order_items_status ON order_items(status, ordered_at);
CREATE INDEX IF NOT EXISTS idx_alerts_status ON service_alerts(status, created_at);
CREATE INDEX IF NOT EXISTS idx_reservations_date ON reservations(booking_date, booking_time, status);
CREATE INDEX IF NOT EXISTS idx_invoices_bdate ON invoices(business_date, business_hour);
CREATE INDEX IF NOT EXISTS idx_invoices_bmonth ON invoices(business_month);
CREATE INDEX IF NOT EXISTS idx_invoices_byear ON invoices(business_year);
CREATE INDEX IF NOT EXISTS idx_invoices_paid_at ON invoices(paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoice_items_inv ON invoice_items(invoice_id);
CREATE INDEX IF NOT EXISTS idx_invoice_items_dish ON invoice_items(item_id, dish_name);

CREATE TABLE IF NOT EXISTS ingredients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  category TEXT NOT NULL DEFAULT 'Nguyên liệu chính',
  unit TEXT NOT NULL DEFAULT 'kg',
  stock_qty REAL NOT NULL DEFAULT 0,
  min_qty REAL NOT NULL DEFAULT 0,
  unit_cost INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  supplier TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS inventory_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  delta_qty REAL NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('import', 'usage', 'waste', 'adjust')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_code TEXT UNIQUE,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  role TEXT NOT NULL DEFAULT 'hall' CHECK (role IN ('owner', 'manager', 'cashier', 'chef', 'kitchen', 'hall')),
  phone TEXT NOT NULL DEFAULT '',
  shift TEXT NOT NULL DEFAULT 'morning' CHECK (shift IN ('morning', 'afternoon', 'evening', 'full')),
  salary_note TEXT NOT NULL DEFAULT '',
  pin_hash TEXT DEFAULT NULL,
  pin_salt TEXT DEFAULT NULL,
  must_change_pin INTEGER NOT NULL DEFAULT 1 CHECK (must_change_pin IN (0, 1)),
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until TEXT DEFAULT NULL,
  custom_permissions_json TEXT NOT NULL DEFAULT '{}',
  badge_id TEXT DEFAULT NULL,
  badge_version INTEGER NOT NULL DEFAULT 1 CHECK (badge_version >= 1),
  badge_issued_at TEXT DEFAULT NULL,
  badge_revoked_at TEXT DEFAULT NULL,
  badge_issued_by TEXT DEFAULT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role TEXT PRIMARY KEY,
  permissions_json TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_by_name TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS staff_sessions (
  token_hash TEXT PRIMARY KEY,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  staff_code TEXT NOT NULL,
  role TEXT NOT NULL,
  ip_address TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS attendance_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  staff_code TEXT NOT NULL,
  staff_name TEXT NOT NULL,
  role TEXT NOT NULL,
  shift_label TEXT NOT NULL DEFAULT '',
  clock_in TEXT NOT NULL,
  break_start TEXT DEFAULT NULL,
  break_end TEXT DEFAULT NULL,
  clock_out TEXT DEFAULT NULL,
  worked_minutes INTEGER NOT NULL DEFAULT 0,
  overtime_minutes INTEGER NOT NULL DEFAULT 0,
  ip_address TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'working' CHECK (status IN ('working', 'on_break', 'done')),
  note TEXT NOT NULL DEFAULT '',
  adjusted_by_id INTEGER DEFAULT NULL,
  adjusted_by_name TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  phone TEXT NOT NULL DEFAULT '',
  visits INTEGER NOT NULL DEFAULT 0 CHECK (visits >= 0),
  total_spent INTEGER NOT NULL DEFAULT 0 CHECK (total_spent >= 0),
  points INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0),
  tier TEXT NOT NULL DEFAULT 'regular' CHECK (tier IN ('regular', 'silver', 'gold', 'vip')),
  favorite_dish TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS promotions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE CHECK (length(trim(code)) > 0),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  type TEXT NOT NULL DEFAULT 'percent' CHECK (type IN ('percent', 'fixed')),
  value INTEGER NOT NULL CHECK (value >= 0),
  min_order INTEGER NOT NULL DEFAULT 0 CHECK (min_order >= 0),
  max_discount INTEGER DEFAULT NULL,
  expires_at TEXT DEFAULT NULL,
  used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id INTEGER DEFAULT NULL,
  staff_code TEXT DEFAULT NULL,
  cashier_name TEXT NOT NULL DEFAULT 'Thu ngân',
  shift_label TEXT NOT NULL DEFAULT 'Ca sáng',
  opening_cash INTEGER NOT NULL DEFAULT 0 CHECK (opening_cash >= 0),
  opening_denominations_json TEXT NOT NULL DEFAULT '{}',
  expected_cash INTEGER NOT NULL DEFAULT 0,
  counted_cash INTEGER DEFAULT NULL,
  closing_denominations_json TEXT NOT NULL DEFAULT '{}',
  variance INTEGER DEFAULT NULL,
  total_cash INTEGER NOT NULL DEFAULT 0,
  total_transfer INTEGER NOT NULL DEFAULT 0,
  total_card INTEGER NOT NULL DEFAULT 0,
  invoice_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  note TEXT NOT NULL DEFAULT '',
  opened_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  closed_at TEXT DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS cash_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_id INTEGER DEFAULT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('cash_in', 'cash_out', 'safe_drop')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  staff_id INTEGER DEFAULT NULL,
  staff_code TEXT NOT NULL DEFAULT '',
  staff_name TEXT NOT NULL DEFAULT '',
  authorizer_id INTEGER DEFAULT NULL,
  authorizer_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS drawer_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_id INTEGER DEFAULT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('open_shift', 'close_shift', 'cash_sale', 'cash_refund', 'cash_in', 'cash_out', 'safe_drop', 'no_sale', 'test_pulse')),
  reason TEXT NOT NULL DEFAULT '',
  staff_id INTEGER DEFAULT NULL,
  staff_code TEXT NOT NULL DEFAULT '',
  staff_name TEXT NOT NULL DEFAULT '',
  authorizer_id INTEGER DEFAULT NULL,
  authorizer_name TEXT NOT NULL DEFAULT '',
  hardware_mode TEXT NOT NULL DEFAULT 'manual_box',
  escpos_hex TEXT NOT NULL DEFAULT '',
  dispatched INTEGER NOT NULL DEFAULT 0 CHECK (dispatched IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS invoice_adjustments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  order_id INTEGER DEFAULT NULL,
  order_code TEXT NOT NULL DEFAULT '',
  shift_id INTEGER DEFAULT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('discount_adjust', 'method_change', 'partial_refund', 'full_refund', 'void_paid')),
  before_total INTEGER NOT NULL DEFAULT 0,
  after_total INTEGER NOT NULL DEFAULT 0,
  delta_amount INTEGER NOT NULL DEFAULT 0,
  before_method TEXT NOT NULL DEFAULT '',
  after_method TEXT NOT NULL DEFAULT '',
  refund_amount INTEGER NOT NULL DEFAULT 0,
  refund_method TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  actor_id INTEGER DEFAULT NULL,
  actor_code TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL DEFAULT '',
  authorizer_id INTEGER DEFAULT NULL,
  authorizer_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS modifier_overrides (
  id TEXT PRIMARY KEY,
  price INTEGER DEFAULT NULL,
  available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_ingredients_active ON ingredients(active, category, name);
CREATE INDEX IF NOT EXISTS idx_inv_logs_ing ON inventory_logs(ingredient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_staff_role ON staff(active, role);
CREATE INDEX IF NOT EXISTS idx_sessions_staff ON staff_sessions(staff_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_att_staff ON attendance_logs(staff_id, clock_in DESC);
CREATE INDEX IF NOT EXISTS idx_att_status ON attendance_logs(status, clock_in DESC);
CREATE INDEX IF NOT EXISTS idx_customers_tier ON customers(tier, total_spent DESC);
CREATE INDEX IF NOT EXISTS idx_promotions_active ON promotions(active, code);
CREATE INDEX IF NOT EXISTS idx_shifts_status ON shifts(status, opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_cash_mov_shift ON cash_movements(shift_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_drawer_ev_shift ON drawer_events(shift_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inv_adj_inv ON invoice_adjustments(invoice_id, created_at DESC);

CREATE TABLE IF NOT EXISTS dish_recipes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dish_id TEXT NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  qty_per_portion REAL NOT NULL CHECK (qty_per_portion > 0),
  UNIQUE(dish_id, ingredient_id)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL DEFAULT 'Hệ thống',
  actor_id INTEGER DEFAULT NULL,
  actor_code TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT '',
  authorizer_id INTEGER DEFAULT NULL,
  authorizer_name TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_recipes_dish ON dish_recipes(dish_id);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action);

CREATE TRIGGER IF NOT EXISTS trg_audit_no_update
BEFORE UPDATE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete
BEFORE DELETE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only');
END;

CREATE TABLE IF NOT EXISTS kitchen_stations (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  short_name TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#c2410c',
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS table_guest_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  table_code TEXT NOT NULL,
  order_id INTEGER DEFAULT NULL,
  party_size INTEGER NOT NULL DEFAULT 1 CHECK (party_size >= 1 AND party_size <= 30),
  guest_token_hash TEXT NOT NULL UNIQUE,
  guest_name TEXT NOT NULL CHECK (length(trim(guest_name)) > 0),
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('host', 'member')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at TEXT DEFAULT NULL,
  revoked_at TEXT DEFAULT NULL,
  qr_kid INTEGER DEFAULT NULL,
  last_seen_at TEXT DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS qr_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  order_code TEXT NOT NULL DEFAULT '',
  table_code TEXT NOT NULL DEFAULT '',
  split_mode TEXT NOT NULL DEFAULT 'full' CHECK (split_mode IN ('full', 'equal', 'by_item')),
  part_label TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL CHECK (amount > 0),
  transfer_ref TEXT NOT NULL UNIQUE,
  item_ids_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending_verify' CHECK (status IN ('pending_verify', 'verified', 'rejected')),
  source TEXT NOT NULL DEFAULT 'guest_claim' CHECK (source IN ('guest_claim', 'webhook')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  verified_at TEXT DEFAULT NULL,
  verified_by_id INTEGER DEFAULT NULL,
  verified_by_name TEXT DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT PRIMARY KEY,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS i18n_translations (
  cache_key TEXT PRIMARY KEY,
  src_lang TEXT NOT NULL,
  tgt_lang TEXT NOT NULL,
  source_text TEXT NOT NULL,
  translated_text TEXT NOT NULL,
  context TEXT NOT NULL DEFAULT 'general',
  engine TEXT NOT NULL,
  glossary_ver TEXT NOT NULL DEFAULT 'v1',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS qr_key_ring (
  kid INTEGER PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('table_qr', 'employee_badge')),
  status TEXT NOT NULL CHECK (status IN ('active', 'grace', 'revoked')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  grace_until TEXT DEFAULT NULL,
  revoked_at TEXT DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_guest_sess_table ON table_guest_sessions(table_code, id ASC);
CREATE INDEX IF NOT EXISTS idx_guest_sess_order ON table_guest_sessions(order_id);
CREATE INDEX IF NOT EXISTS idx_qr_pay_order ON qr_payments(order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_qr_pay_status ON qr_payments(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_idempotency_expires ON idempotency_keys(expires_at);
CREATE INDEX IF NOT EXISTS idx_i18n_tgt_ctx ON i18n_translations(tgt_lang, context, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_qr_key_ring_purpose ON qr_key_ring(purpose, status, kid DESC);
`;

function sqlVal(v) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

function normRow(r) {
  return r ? Object.assign({}, r) : null;
}

function normRows(rows) {
  return rows.map((r) => Object.assign({}, r));
}

function normMenuRow(r) {
  if (!r) return null;
  const rawCost = r.cost_price;
  const costVal =
    rawCost === null || rawCost === undefined || rawCost === ''
      ? null
      : Number.isFinite(Number(rawCost)) && Number(rawCost) >= 0
      ? Math.round(Number(rawCost))
      : null;
  return {
    ...r,
    cost_price: costVal,
    image_url: typeof r.image_url === 'string' && r.image_url.length > 0 ? r.image_url : null,
    allergens: normalizeAllergens(r.allergens),
    station_id: typeof r.station_id === 'string' && r.station_id.trim().length > 0 ? r.station_id.trim() : inferDishStationId(r),
  };
}

function buildTableSummaryObject(table, openOrderRow, openOrderItems, pendingAlerts, activeReservationRow) {
  let active_order = null;
  if (openOrderRow) {
    const totals = calcOrderTotals({
      items: openOrderItems,
      discount_type: openOrderRow.discount_type,
      discount_value: openOrderRow.discount_value,
      vat_rate: openOrderRow.vat_rate,
      service_rate: openOrderRow.service_rate,
    });
    active_order = {
      id: openOrderRow.id,
      order_code: openOrderRow.order_code,
      status: openOrderRow.status,
      current_round: openOrderRow.current_round,
      guest_count: openOrderRow.guest_count,
      subtotal: totals.subtotal,
      discount_type: totals.discount_type,
      discount_value: totals.discount_value,
      discount_amount: totals.discount_amount,
      vat_rate: totals.vat_rate,
      vat_amount: totals.vat_amount,
      service_rate: totals.service_rate,
      service_amount: totals.service_amount,
      grand_total: totals.grand_total,
      item_count: totals.item_count,
      served_count: totals.served_count,
      unserved_count: totals.unserved_count,
      line_count: totals.line_count,
      served_line_count: totals.served_line_count,
      opened_at: openOrderRow.opened_at,
      updated_at: openOrderRow.updated_at,
      note: openOrderRow.note,
    };
  }

  let active_reservation = null;
  if (activeReservationRow) {
    const enriched = enrichReservationRow(activeReservationRow);
    active_reservation = {
      id: enriched.id,
      reservation_code: enriched.reservation_code,
      customer_name: enriched.customer_name,
      phone: enriched.phone,
      guest_count: enriched.guest_count,
      booking_date: enriched.booking_date,
      booking_time: enriched.booking_time,
      occasion: enriched.occasion,
      note: enriched.note,
      status: enriched.status,
      preordered_items: enriched.preordered_items,
    };
  }

  return {
    ...table,
    active_order,
    pending_alerts: pendingAlerts || [],
    active_reservation,
  };
}

/* ==========================================================================
   Engine 1: SqliteStore (node:sqlite DatabaseSync)
   ========================================================================== */
function createSqliteStore(DatabaseSync, dbPath, seedNow) {
  const rawDb = new DatabaseSync(dbPath);
  rawDb.exec(SQLITE_DDL);
  try {
    const menuCols = rawDb.prepare("PRAGMA table_info('menu_items')").all().map((c) => c.name);
    if (!menuCols.includes('image_url')) {
      rawDb.exec('ALTER TABLE menu_items ADD COLUMN image_url TEXT DEFAULT NULL');
    }
    if (!menuCols.includes('cost_price')) {
      rawDb.exec('ALTER TABLE menu_items ADD COLUMN cost_price INTEGER DEFAULT NULL');
      rawDb.exec('UPDATE menu_items SET cost_price = MAX(1000, CAST(ROUND((price * 0.36) / 1000.0) * 1000 AS INTEGER)) WHERE cost_price IS NULL');
    }
    if (!menuCols.includes('allergens')) {
      rawDb.exec("ALTER TABLE menu_items ADD COLUMN allergens TEXT NOT NULL DEFAULT '[]'");
      const updAlg = rawDb.prepare('UPDATE menu_items SET allergens = ? WHERE id = ?');
      for (const [dId, algs] of Object.entries(SEED_DISH_ALLERGENS)) {
        updAlg.run(JSON.stringify(algs), dId);
      }
    }
    if (!menuCols.includes('station_id')) {
      rawDb.exec("ALTER TABLE menu_items ADD COLUMN station_id TEXT NOT NULL DEFAULT 'hot'");
      const allMenu = rawDb.prepare('SELECT id, name, tab, cat FROM menu_items').all();
      const updSt = rawDb.prepare('UPDATE menu_items SET station_id = ? WHERE id = ?');
      for (const m of allMenu) {
        updSt.run(inferDishStationId(m), m.id);
      }
    }
  } catch (_) {}
  try {
    const cols = rawDb.prepare("PRAGMA table_info('order_items')").all().map((c) => c.name);
    if (!cols.includes('custom_note')) {
      rawDb.exec("ALTER TABLE order_items ADD COLUMN custom_note TEXT NOT NULL DEFAULT ''");
    }
    if (!cols.includes('modifiers_json')) {
      rawDb.exec("ALTER TABLE order_items ADD COLUMN modifiers_json TEXT NOT NULL DEFAULT '[]'");
    }
    if (!cols.includes('image_url')) {
      rawDb.exec('ALTER TABLE order_items ADD COLUMN image_url TEXT DEFAULT NULL');
    }
    if (!cols.includes('allergens')) {
      rawDb.exec("ALTER TABLE order_items ADD COLUMN allergens TEXT NOT NULL DEFAULT '[]'");
    }
    if (!cols.includes('guest_session_id')) {
      rawDb.exec('ALTER TABLE order_items ADD COLUMN guest_session_id INTEGER DEFAULT NULL');
    }
    if (!cols.includes('guest_label')) {
      rawDb.exec('ALTER TABLE order_items ADD COLUMN guest_label TEXT DEFAULT NULL');
    }
  } catch (_) {}
  try {
    const sCols = rawDb.prepare("PRAGMA table_info('staff')").all().map((c) => c.name);
    if (!sCols.includes('staff_code')) rawDb.exec('ALTER TABLE staff ADD COLUMN staff_code TEXT');
    if (!sCols.includes('pin_hash')) rawDb.exec('ALTER TABLE staff ADD COLUMN pin_hash TEXT DEFAULT NULL');
    if (!sCols.includes('pin_salt')) rawDb.exec('ALTER TABLE staff ADD COLUMN pin_salt TEXT DEFAULT NULL');
    if (!sCols.includes('must_change_pin')) rawDb.exec('ALTER TABLE staff ADD COLUMN must_change_pin INTEGER NOT NULL DEFAULT 1');
    if (!sCols.includes('failed_attempts')) rawDb.exec('ALTER TABLE staff ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0');
    if (!sCols.includes('locked_until')) rawDb.exec('ALTER TABLE staff ADD COLUMN locked_until TEXT DEFAULT NULL');
    if (!sCols.includes('custom_permissions_json')) rawDb.exec("ALTER TABLE staff ADD COLUMN custom_permissions_json TEXT NOT NULL DEFAULT '{}'");
    const stSqlRow = rawDb.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'staff'").get();
    if (stSqlRow && typeof stSqlRow.sql === 'string' && !stSqlRow.sql.includes("'owner'")) {
      rawDb.exec('PRAGMA foreign_keys = OFF;');
      rawDb.exec('BEGIN;');
      try {
        rawDb.exec(`
          CREATE TABLE staff_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            staff_code TEXT UNIQUE,
            name TEXT NOT NULL CHECK (length(trim(name)) > 0),
            role TEXT NOT NULL DEFAULT 'hall' CHECK (role IN ('owner', 'manager', 'cashier', 'chef', 'kitchen', 'hall')),
            phone TEXT NOT NULL DEFAULT '',
            shift TEXT NOT NULL DEFAULT 'morning' CHECK (shift IN ('morning', 'afternoon', 'evening', 'full')),
            salary_note TEXT NOT NULL DEFAULT '',
            pin_hash TEXT DEFAULT NULL,
            pin_salt TEXT DEFAULT NULL,
            must_change_pin INTEGER NOT NULL DEFAULT 1 CHECK (must_change_pin IN (0, 1)),
            failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
            locked_until TEXT DEFAULT NULL,
            custom_permissions_json TEXT NOT NULL DEFAULT '{}',
            badge_id TEXT DEFAULT NULL,
            badge_version INTEGER NOT NULL DEFAULT 1 CHECK (badge_version >= 1),
            badge_issued_at TEXT DEFAULT NULL,
            badge_revoked_at TEXT DEFAULT NULL,
            badge_issued_by TEXT DEFAULT NULL,
            active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
          );
          INSERT INTO staff_new (id, staff_code, name, role, phone, shift, salary_note, pin_hash, pin_salt, must_change_pin, failed_attempts, locked_until, custom_permissions_json, badge_id, badge_version, badge_issued_at, badge_revoked_at, badge_issued_by, active, created_at, updated_at)
            SELECT id, staff_code, name, role, phone, shift, salary_note, pin_hash, pin_salt, must_change_pin, failed_attempts, locked_until, COALESCE(custom_permissions_json, '{}'), NULL, 1, NULL, NULL, NULL, active, created_at, updated_at FROM staff;
          DROP TABLE staff;
          ALTER TABLE staff_new RENAME TO staff;
          CREATE INDEX IF NOT EXISTS idx_staff_role ON staff(active, role);
        `);
        rawDb.exec('COMMIT;');
      } catch (migErr) {
        try { rawDb.exec('ROLLBACK;'); } catch (_) {}
        throw migErr;
      } finally {
        rawDb.exec('PRAGMA foreign_keys = ON;');
      }
    }
    const sColsAfter = rawDb.prepare("PRAGMA table_info('staff')").all().map((c) => c.name);
    if (!sColsAfter.includes('badge_id')) rawDb.exec('ALTER TABLE staff ADD COLUMN badge_id TEXT DEFAULT NULL');
    if (!sColsAfter.includes('badge_version')) rawDb.exec('ALTER TABLE staff ADD COLUMN badge_version INTEGER NOT NULL DEFAULT 1');
    if (!sColsAfter.includes('badge_issued_at')) rawDb.exec('ALTER TABLE staff ADD COLUMN badge_issued_at TEXT DEFAULT NULL');
    if (!sColsAfter.includes('badge_revoked_at')) rawDb.exec('ALTER TABLE staff ADD COLUMN badge_revoked_at TEXT DEFAULT NULL');
    if (!sColsAfter.includes('badge_issued_by')) rawDb.exec('ALTER TABLE staff ADD COLUMN badge_issued_by TEXT DEFAULT NULL');
    rawDb.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_badge_id ON staff(badge_id) WHERE badge_id IS NOT NULL');
    const existingStaff = rawDb.prepare('SELECT id, staff_code, pin_hash FROM staff ORDER BY id ASC').all();
    const usedCodes = new Set(existingStaff.map((x) => String(x.staff_code || '').toUpperCase()).filter(Boolean));
    const updStaffAuth = rawDb.prepare(
      'UPDATE staff SET staff_code = ?, pin_hash = ?, pin_salt = ?, must_change_pin = 1 WHERE id = ?'
    );
    const updStaffPin = rawDb.prepare(
      'UPDATE staff SET pin_hash = ?, pin_salt = ?, must_change_pin = 1 WHERE id = ?'
    );
    for (let i = 0; i < existingStaff.length; i++) {
      const row = existingStaff[i];
      let code = row.staff_code ? String(row.staff_code).toUpperCase() : '';
      if (!code) {
        let seq = i + 1;
        while (usedCodes.has(`NV${String(seq).padStart(2, '0')}`)) seq++;
        code = `NV${String(seq).padStart(2, '0')}`;
        usedCodes.add(code);
      }
      if (!row.pin_hash || !row.staff_code) {
        const demoPin = DEMO_STAFF_PINS[code] || String(100000 + ((row.id * 7919) % 899999));
        const { hash, salt } = hashPin(demoPin);
        if (!row.staff_code) {
          updStaffAuth.run(code, hash, salt, row.id);
        } else {
          updStaffPin.run(hash, salt, row.id);
        }
      }
    }
    rawDb.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_code ON staff(staff_code)');
  } catch (_) {}
  try {
    const shCols = rawDb.prepare("PRAGMA table_info('shifts')").all().map((c) => c.name);
    if (!shCols.includes('staff_id')) rawDb.exec('ALTER TABLE shifts ADD COLUMN staff_id INTEGER DEFAULT NULL');
    if (!shCols.includes('staff_code')) rawDb.exec('ALTER TABLE shifts ADD COLUMN staff_code TEXT DEFAULT NULL');
  } catch (_) {}
  try {
    const aCols = rawDb.prepare("PRAGMA table_info('audit_logs')").all().map((c) => c.name);
    if (!aCols.includes('actor_id')) rawDb.exec('ALTER TABLE audit_logs ADD COLUMN actor_id INTEGER DEFAULT NULL');
    if (!aCols.includes('actor_code')) rawDb.exec("ALTER TABLE audit_logs ADD COLUMN actor_code TEXT NOT NULL DEFAULT ''");
    if (!aCols.includes('actor_name')) rawDb.exec("ALTER TABLE audit_logs ADD COLUMN actor_name TEXT NOT NULL DEFAULT ''");
    if (!aCols.includes('actor_role')) rawDb.exec("ALTER TABLE audit_logs ADD COLUMN actor_role TEXT NOT NULL DEFAULT ''");
    if (!aCols.includes('authorizer_id')) rawDb.exec('ALTER TABLE audit_logs ADD COLUMN authorizer_id INTEGER DEFAULT NULL');
    if (!aCols.includes('authorizer_name')) rawDb.exec("ALTER TABLE audit_logs ADD COLUMN authorizer_name TEXT NOT NULL DEFAULT ''");
    if (!aCols.includes('ip_address')) rawDb.exec("ALTER TABLE audit_logs ADD COLUMN ip_address TEXT NOT NULL DEFAULT ''");
    rawDb.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_audit_no_update BEFORE UPDATE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete BEFORE DELETE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;
    `);
  } catch (_) {}
  try {
    const tCols = rawDb.prepare("PRAGMA table_info('tables')").all().map((c) => c.name);
    if (!tCols.includes('qr_token_version')) {
      rawDb.exec('ALTER TABLE tables ADD COLUMN qr_token_version INTEGER NOT NULL DEFAULT 1');
    }
  } catch (_) {}
  try {
    const invCols = rawDb.prepare("PRAGMA table_info('invoices')").all().map((c) => c.name);
    if (!invCols.includes('status')) rawDb.exec("ALTER TABLE invoices ADD COLUMN status TEXT NOT NULL DEFAULT 'paid'");
    if (!invCols.includes('adjusted_total')) rawDb.exec('ALTER TABLE invoices ADD COLUMN adjusted_total INTEGER DEFAULT NULL');
    if (!invCols.includes('refunded_total')) rawDb.exec('ALTER TABLE invoices ADD COLUMN refunded_total INTEGER NOT NULL DEFAULT 0');
  } catch (_) {}
  try {
    const shCols2 = rawDb.prepare("PRAGMA table_info('shifts')").all().map((c) => c.name);
    if (!shCols2.includes('opening_denominations_json')) rawDb.exec("ALTER TABLE shifts ADD COLUMN opening_denominations_json TEXT NOT NULL DEFAULT '{}'");
    if (!shCols2.includes('closing_denominations_json')) rawDb.exec("ALTER TABLE shifts ADD COLUMN closing_denominations_json TEXT NOT NULL DEFAULT '{}'");
  } catch (_) {}
  const oiSqlRow = rawDb.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'order_items'").get();
  if (oiSqlRow && typeof oiSqlRow.sql === 'string' && !oiSqlRow.sql.includes('pending_approval')) {
    const existingCols = rawDb.prepare("PRAGMA table_info('order_items')").all().map((c) => c.name);
    const targetCols = [
      'id', 'order_id', 'round_no', 'item_id', 'dish_name', 'portion', 'image_key',
      'image_url', 'allergens', 'is_cutout', 'tab', 'cat', 'unit_price', 'qty',
      'note', 'custom_note', 'modifiers_json', 'round_note', 'source', 'status',
      'cancel_reason', 'guest_session_id', 'guest_label',
      'ordered_at', 'cooking_at', 'ready_at', 'served_at', 'cancelled_at',
    ];
    const copyCols = targetCols.filter((c) => existingCols.includes(c));
    const colList = copyCols.join(', ');
    rawDb.exec('PRAGMA foreign_keys = OFF;');
    rawDb.exec('BEGIN;');
    try {
      rawDb.exec(`
        CREATE TABLE order_items_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
          round_no INTEGER NOT NULL DEFAULT 1 CHECK (round_no >= 1),
          item_id TEXT DEFAULT NULL REFERENCES menu_items(id) ON DELETE SET NULL,
          dish_name TEXT NOT NULL,
          portion TEXT NOT NULL DEFAULT '1 phần',
          image_key TEXT NOT NULL DEFAULT 'pho_bo',
          image_url TEXT DEFAULT NULL,
          allergens TEXT NOT NULL DEFAULT '[]',
          is_cutout INTEGER NOT NULL DEFAULT 0 CHECK (is_cutout IN (0, 1)),
          tab TEXT NOT NULL DEFAULT '',
          cat TEXT NOT NULL DEFAULT '',
          unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
          qty INTEGER NOT NULL CHECK (qty >= 1),
          note TEXT NOT NULL DEFAULT '',
          custom_note TEXT NOT NULL DEFAULT '',
          modifiers_json TEXT NOT NULL DEFAULT '[]',
          round_note TEXT NOT NULL DEFAULT '',
          source TEXT NOT NULL DEFAULT 'qr' CHECK (source IN ('qr', 'pos', 'reservation')),
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending_approval', 'pending', 'cooking', 'ready_for_hall', 'served', 'cancelled')),
          cancel_reason TEXT NOT NULL DEFAULT '',
          guest_session_id INTEGER DEFAULT NULL,
          guest_label TEXT DEFAULT NULL,
          ordered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          cooking_at TEXT DEFAULT NULL,
          ready_at TEXT DEFAULT NULL,
          served_at TEXT DEFAULT NULL,
          cancelled_at TEXT DEFAULT NULL
        );
        INSERT INTO order_items_new (${colList})
          SELECT ${colList} FROM order_items;
        DROP TABLE order_items;
        ALTER TABLE order_items_new RENAME TO order_items;
        CREATE INDEX IF NOT EXISTS idx_order_items_order_round ON order_items(order_id, round_no);
        CREATE INDEX IF NOT EXISTS idx_order_items_status ON order_items(status);
      `);
      rawDb.exec('COMMIT;');
    } catch (migErr) {
      try { rawDb.exec('ROLLBACK;'); } catch (_) {}
      console.error('[Hương Việt][DB] Lỗi migration order_items:', migErr && migErr.message ? migErr.message : migErr);
      throw migErr;
    } finally {
      rawDb.exec('PRAGMA foreign_keys = ON;');
    }
  }
  // Defensive post-migration ensure for DBs previously damaged by older order_items_new rebuild
  {
    const finalOiCols = rawDb.prepare("PRAGMA table_info('order_items')").all().map((c) => c.name);
    if (!finalOiCols.includes('guest_session_id')) {
      rawDb.exec('ALTER TABLE order_items ADD COLUMN guest_session_id INTEGER DEFAULT NULL');
    }
    if (!finalOiCols.includes('guest_label')) {
      rawDb.exec('ALTER TABLE order_items ADD COLUMN guest_label TEXT DEFAULT NULL');
    }
  }
  try {
    const gsCols = rawDb.prepare("PRAGMA table_info('table_guest_sessions')").all().map((c) => c.name);
    if (!gsCols.includes('expires_at')) rawDb.exec('ALTER TABLE table_guest_sessions ADD COLUMN expires_at TEXT DEFAULT NULL');
    if (!gsCols.includes('revoked_at')) rawDb.exec('ALTER TABLE table_guest_sessions ADD COLUMN revoked_at TEXT DEFAULT NULL');
    if (!gsCols.includes('qr_kid')) rawDb.exec('ALTER TABLE table_guest_sessions ADD COLUMN qr_kid INTEGER DEFAULT NULL');
    if (!gsCols.includes('last_seen_at')) rawDb.exec('ALTER TABLE table_guest_sessions ADD COLUMN last_seen_at TEXT DEFAULT NULL');
    rawDb.exec(`
      UPDATE table_guest_sessions
         SET expires_at = COALESCE(
               strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+10800 seconds'),
               strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+10800 seconds')
             )
       WHERE expires_at IS NULL OR TRIM(expires_at) = ''
    `);
    rawDb.exec('UPDATE table_guest_sessions SET last_seen_at = created_at WHERE last_seen_at IS NULL');
    const existingGsRows = rawDb
      .prepare('SELECT id, created_at, expires_at, last_seen_at, revoked_at FROM table_guest_sessions')
      .all();
    if (existingGsRows.length > 0) {
      const updGs = rawDb.prepare(
        'UPDATE table_guest_sessions SET created_at = ?, expires_at = ?, last_seen_at = ?, revoked_at = ? WHERE id = ?'
      );
      for (const r of existingGsRows) {
        const normCreated = normalizeIsoTimestamp(r.created_at, r.created_at);
        const normExp = normalizeIsoTimestamp(r.expires_at, null);
        const normExpires = normExp || computeFallbackGuestExpiresAt(normCreated);
        const normLastSeen = normalizeIsoTimestamp(r.last_seen_at, normCreated);
        const normRevoked = normalizeIsoTimestamp(r.revoked_at, null);
        if (
          normCreated !== r.created_at ||
          normExpires !== r.expires_at ||
          normLastSeen !== r.last_seen_at ||
          normRevoked !== r.revoked_at
        ) {
          updGs.run(normCreated, normExpires, normLastSeen, normRevoked, r.id);
        }
      }
    }
    rawDb.exec('CREATE INDEX IF NOT EXISTS idx_guest_sess_expires ON table_guest_sessions(expires_at, revoked_at)');
  } catch (_) {}

  let txDepth = 0;

  function tx(fn) {
    if (txDepth > 0) {
      const sp = `sp_${txDepth}`;
      rawDb.exec(`SAVEPOINT ${sp}`);
      txDepth++;
      try {
        const res = fn();
        txDepth--;
        rawDb.exec(`RELEASE SAVEPOINT ${sp}`);
        return res;
      } catch (err) {
        txDepth--;
        try {
          rawDb.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
          rawDb.exec(`RELEASE SAVEPOINT ${sp}`);
        } catch (_) {}
        throw err;
      }
    }
    rawDb.exec('BEGIN IMMEDIATE');
    txDepth = 1;
    try {
      const res = fn();
      txDepth = 0;
      rawDb.exec('COMMIT');
      return res;
    } catch (err) {
      txDepth = 0;
      try {
        rawDb.exec('ROLLBACK');
      } catch (_) {}
      throw err;
    }
  }

  function runStmt(sql, ...params) {
    return rawDb.prepare(sql).run(...params.map(sqlVal));
  }

  function getStmt(sql, ...params) {
    return normRow(rawDb.prepare(sql).get(...params.map(sqlVal)));
  }

  function allStmt(sql, ...params) {
    return normRows(rawDb.prepare(sql).all(...params.map(sqlVal)));
  }

  // --- Settings ---
  function getSettings() {
    const rows = allStmt('SELECT key, value FROM settings');
    const out = Object.assign({}, DEFAULT_SETTINGS);
    for (let i = 0; i < rows.length; i++) {
      out[rows[i].key] = rows[i].value;
    }
    return out;
  }

  function updateSettings(patchObj, nowIso = new Date().toISOString()) {
    const stmt = rawDb.prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    );
    for (const [k, v] of Object.entries(patchObj || {})) {
      if (v !== undefined) {
        stmt.run(String(k), String(v), nowIso);
      }
    }
    return getSettings();
  }

  // --- Tables ---
  function listTablesRaw() {
    return allStmt('SELECT * FROM tables ORDER BY sort_order ASC, code ASC');
  }

  function getTableById(id) {
    return getStmt('SELECT * FROM tables WHERE id = ?', Number(id));
  }

  function findTableByCode(rawCode) {
    return matchTableFromList(listTablesRaw(), rawCode);
  }

  function getTablesWithSummary() {
    const tables = listTablesRaw();
    if (tables.length === 0) return [];

    const openOrders = allStmt("SELECT * FROM orders WHERE status = 'open' AND table_id IS NOT NULL");
    const openOrderByTable = new Map();
    const openOrderIds = [];
    for (let i = 0; i < openOrders.length; i++) {
      openOrderByTable.set(openOrders[i].table_id, openOrders[i]);
      openOrderIds.push(openOrders[i].id);
    }

    const itemsByOrder = new Map();
    if (openOrderIds.length > 0) {
      const allItems = chunkedInQuery(openOrderIds, 500, (chunk, ph) =>
        allStmt(
          `SELECT * FROM order_items WHERE order_id IN (${ph}) ORDER BY round_no ASC, id ASC`,
          ...chunk
        )
      );
      for (let i = 0; i < allItems.length; i++) {
        const list = itemsByOrder.get(allItems[i].order_id) || [];
        list.push(allItems[i]);
        itemsByOrder.set(allItems[i].order_id, list);
      }
    }

    const pendingAlerts = allStmt(
      "SELECT * FROM service_alerts WHERE status = 'pending' AND table_id IS NOT NULL ORDER BY created_at ASC, id ASC"
    );
    const alertsByTable = new Map();
    for (let i = 0; i < pendingAlerts.length; i++) {
      const list = alertsByTable.get(pendingAlerts[i].table_id) || [];
      list.push(pendingAlerts[i]);
      alertsByTable.set(pendingAlerts[i].table_id, list);
    }

    const resvIds = tables
      .map((t) => t.active_reservation_id)
      .filter((v) => v != null);
    const resvById = new Map();
    if (resvIds.length > 0) {
      const resvs = chunkedInQuery(resvIds, 500, (chunk, ph) =>
        allStmt(`SELECT * FROM reservations WHERE id IN (${ph})`, ...chunk)
      );
      for (let i = 0; i < resvs.length; i++) {
        resvById.set(resvs[i].id, resvs[i]);
      }
    }

    return tables.map((t) => {
      const openOrd = openOrderByTable.get(t.id) || (t.active_order_id ? getOrderRaw(t.active_order_id) : null);
      const ordRow = openOrd && openOrd.status === 'open' ? openOrd : null;
      const ordItems = ordRow ? itemsByOrder.get(ordRow.id) || listOrderItems(ordRow.id) : [];
      const resvRow = t.active_reservation_id ? resvById.get(t.active_reservation_id) || null : null;
      return buildTableSummaryObject(
        t,
        ordRow,
        ordItems,
        alertsByTable.get(t.id) || [],
        resvRow
      );
    });
  }

  function getTableSummaryById(id) {
    const t = getTableById(id);
    if (!t) return null;
    let ordRow = getOpenOrderByTableId(t.id);
    if (!ordRow && t.active_order_id) {
      const cand = getOrderRaw(t.active_order_id);
      if (cand && cand.status === 'open') ordRow = cand;
    }
    const ordItems = ordRow ? listOrderItems(ordRow.id) : [];
    const alerts = allStmt(
      "SELECT * FROM service_alerts WHERE table_id = ? AND status = 'pending' ORDER BY created_at ASC, id ASC",
      t.id
    );
    const resvRow = t.active_reservation_id
      ? getStmt('SELECT * FROM reservations WHERE id = ?', t.active_reservation_id)
      : null;
    return buildTableSummaryObject(t, ordRow, ordItems, alerts, resvRow);
  }

  function insertTable({ code, name, zone, seats, sort_order, nowIso = new Date().toISOString() }) {
    let sortVal;
    if (sort_order === undefined || sort_order === null) {
      const row = getStmt('SELECT COALESCE(MAX(sort_order), 0) AS m FROM tables');
      sortVal = clampSortOrder((row ? Number(row.m) : 0) + 1, 1);
    } else {
      sortVal = clampSortOrder(sort_order, 0);
    }
    const info = runStmt(
      "INSERT INTO tables (code, name, zone, seats, status, guest_count, active_order_id, active_reservation_id, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 'empty', 0, NULL, NULL, ?, ?, ?)",
      code,
      name,
      zone,
      seats,
      sortVal,
      nowIso,
      nowIso
    );
    return getTableById(Number(info.lastInsertRowid));
  }

  function updateTable(id, patch, nowIso = new Date().toISOString()) {
    const existing = getTableById(id);
    if (!existing) return null;

    const allowed = [
      'code',
      'name',
      'zone',
      'seats',
      'status',
      'guest_count',
      'active_order_id',
      'active_reservation_id',
      'qr_token_version',
      'sort_order',
    ];
    const sets = [];
    const vals = [];
    for (let i = 0; i < allowed.length; i++) {
      const col = allowed[i];
      if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
        sets.push(`${col} = ?`);
        vals.push(col === 'sort_order' ? clampSortOrder(patch[col], existing.sort_order) : col === 'qr_token_version' ? Math.max(1, Math.round(Number(patch[col]) || 1)) : patch[col]);
      }
    }
    sets.push('updated_at = ?');
    vals.push(nowIso, Number(id));
    runStmt(`UPDATE tables SET ${sets.join(', ')} WHERE id = ?`, ...vals);

    const updated = getTableById(id);
    if (
      updated &&
      (updated.code !== existing.code ||
        updated.name !== existing.name ||
        updated.zone !== existing.zone)
    ) {
      runStmt(
        "UPDATE orders SET table_code = ?, table_name = ?, zone = ?, updated_at = ? WHERE table_id = ? AND status = 'open'",
        updated.code,
        updated.name,
        updated.zone,
        nowIso,
        updated.id
      );
      runStmt(
        "UPDATE service_alerts SET table_code = ?, table_name = ?, zone = ? WHERE table_id = ? AND status = 'pending'",
        updated.code,
        updated.name,
        updated.zone,
        updated.id
      );
      if (updated.zone !== existing.zone) {
        runStmt(
          "UPDATE reservations SET zone = ? WHERE table_id = ? AND status IN ('confirmed', 'checked_in')",
          updated.zone,
          updated.id
        );
      }
    }
    return updated;
  }

  function deleteTable(id) {
    const info = runStmt('DELETE FROM tables WHERE id = ?', Number(id));
    return Number(info.changes) > 0;
  }

  // --- Menu ---
  function listMenuItems({ includeInactive = false } = {}) {
    if (includeInactive) {
      return allStmt('SELECT * FROM menu_items ORDER BY sort_order ASC, created_at ASC, id ASC').map(normMenuRow);
    }
    return allStmt('SELECT * FROM menu_items WHERE active = 1 ORDER BY sort_order ASC, created_at ASC, id ASC').map(normMenuRow);
  }

  function getMenuItemById(id) {
    return normMenuRow(getStmt('SELECT * FROM menu_items WHERE id = ?', String(id)));
  }

  function insertMenuItem(item, nowIso = new Date().toISOString()) {
    let sortVal;
    if (item.sort_order === undefined || item.sort_order === null) {
      const row = getStmt('SELECT COALESCE(MAX(sort_order), 0) AS m FROM menu_items');
      sortVal = clampSortOrder((row ? Number(row.m) : 0) + 1, 1);
    } else {
      sortVal = clampSortOrder(item.sort_order, 0);
    }
    const safePrice = Math.min(MAX_VND, Math.max(0, Math.round(clampNum(item.price, 0, MAX_VND))));
    const normCostPrice =
      item.cost_price === null || item.cost_price === undefined || item.cost_price === ''
        ? null
        : Math.min(MAX_VND, Math.max(0, Math.round(clampNum(item.cost_price, 0, MAX_VND))));
    const normImageUrl =
      typeof item.image_url === 'string' && item.image_url.trim().length > 0
        ? item.image_url.trim()
        : null;
    const normAllergensJson = JSON.stringify(normalizeAllergens(item.allergens));
    const normStationId = typeof item.station_id === 'string' && item.station_id.trim()
      ? item.station_id.trim()
      : inferDishStationId(item);
    runStmt(
      'INSERT INTO menu_items (id, name, tab, cat, portion, price, cost_price, description, image_key, image_url, allergens, station_id, is_cutout, available, active, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      item.id,
      item.name,
      item.tab,
      item.cat,
      item.portion || '1 phần',
      safePrice,
      normCostPrice,
      item.description || '',
      item.image_key || 'pho_bo',
      normImageUrl,
      normAllergensJson,
      normStationId,
      item.is_cutout ? 1 : 0,
      item.available === undefined ? 1 : item.available ? 1 : 0,
      item.active === undefined ? 1 : item.active ? 1 : 0,
      sortVal,
      nowIso,
      nowIso
    );
    return getMenuItemById(item.id);
  }

  function updateMenuItem(id, patch, nowIso = new Date().toISOString()) {
    const existing = getMenuItemById(id);
    if (!existing) return null;
    const allowed = [
      'name',
      'tab',
      'cat',
      'portion',
      'price',
      'cost_price',
      'description',
      'image_key',
      'image_url',
      'allergens',
      'station_id',
      'is_cutout',
      'available',
      'active',
      'sort_order',
    ];
    const sets = [];
    const vals = [];
    for (let i = 0; i < allowed.length; i++) {
      const col = allowed[i];
      if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
        sets.push(`${col} = ?`);
        if (col === 'is_cutout' || col === 'available' || col === 'active') {
          vals.push(patch[col] ? 1 : 0);
        } else if (col === 'image_url') {
          vals.push(
            typeof patch[col] === 'string' && patch[col].trim().length > 0
              ? patch[col].trim()
              : null
          );
        } else if (col === 'allergens') {
          vals.push(JSON.stringify(normalizeAllergens(patch[col])));
        } else if (col === 'cost_price') {
          vals.push(
            patch[col] === null || patch[col] === ''
              ? null
              : Math.min(MAX_VND, Math.max(0, Math.round(clampNum(patch[col], 0, MAX_VND))))
          );
        } else if (col === 'price') {
          vals.push(Math.min(MAX_VND, Math.max(0, Math.round(clampNum(patch[col], 0, MAX_VND)))));
        } else if (col === 'sort_order') {
          vals.push(clampSortOrder(patch[col], existing.sort_order));
        } else {
          vals.push(patch[col]);
        }
      }
    }
    sets.push('updated_at = ?');
    vals.push(nowIso, String(id));
    runStmt(`UPDATE menu_items SET ${sets.join(', ')} WHERE id = ?`, ...vals);
    return getMenuItemById(id);
  }

  function resetAllMenuStock(available = 1, nowIso = new Date().toISOString()) {
    const info = runStmt(
      'UPDATE menu_items SET available = ?, updated_at = ? WHERE active = 1',
      available ? 1 : 0,
      nowIso
    );
    return Number(info.changes);
  }

  function softDeleteMenuItem(id, nowIso = new Date().toISOString()) {
    const existing = getMenuItemById(id);
    if (!existing) return null;
    runStmt(
      'UPDATE menu_items SET active = 0, available = 0, updated_at = ? WHERE id = ?',
      nowIso,
      String(id)
    );
    return getMenuItemById(id);
  }

  // --- Sequential Codes ---
  function nextOrderCode(compactDate) {
    const prefix = `OD-${compactDate}-`;
    const rows = allStmt('SELECT order_code FROM orders WHERE order_code LIKE ?', `${prefix}%`);
    return nextSequentialCode(rows.map((r) => r.order_code), prefix);
  }

  function nextInvoiceCode(compactDate) {
    const prefix = `HD-${compactDate}-`;
    const rows = allStmt('SELECT invoice_code FROM invoices WHERE invoice_code LIKE ?', `${prefix}%`);
    return nextSequentialCode(rows.map((r) => r.invoice_code), prefix);
  }

  function nextReservationCode(compactDate) {
    const prefix = `DB-${compactDate}-`;
    const rows = allStmt(
      'SELECT reservation_code FROM reservations WHERE reservation_code LIKE ?',
      `${prefix}%`
    );
    return nextSequentialCode(rows.map((r) => r.reservation_code), prefix);
  }

  // --- Orders & Items ---
  function getOpenOrderByTableId(tableId) {
    if (tableId == null) return null;
    return getStmt("SELECT * FROM orders WHERE table_id = ? AND status = 'open'", Number(tableId));
  }

  function getOpenOrderByReservationId(reservationId) {
    if (reservationId == null) return null;
    return getStmt(
      "SELECT * FROM orders WHERE reservation_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1",
      Number(reservationId)
    );
  }

  function getOrderRaw(id) {
    return getStmt('SELECT * FROM orders WHERE id = ?', Number(id));
  }

  function attachStationMeta(items) {
    if (!Array.isArray(items) || items.length === 0) return items || [];
    const stations = allStmt('SELECT id, name, short_name, color FROM kitchen_stations');
    const stMap = new Map(stations.map((s) => [s.id, s]));
    const defaultSt = stMap.get('hot') || { id: 'hot', name: 'Bếp nóng / Nấu chính', short_name: 'Bếp nóng', color: '#c2410c' };
    const menuRows = allStmt('SELECT id, station_id, tab, cat, name FROM menu_items');
    const menuStMap = new Map(menuRows.map((m) => [m.id, m.station_id || inferDishStationId(m)]));
    return items.map((it) => {
      const sid = (it.item_id && menuStMap.get(it.item_id)) || inferDishStationId({ tab: it.tab, cat: it.cat, name: it.dish_name });
      const st = stMap.get(sid) || defaultSt;
      return Object.assign({}, it, {
        station_id: st.id,
        station_name: st.name,
        station_short_name: st.short_name || st.name,
        station_color: st.color || '#c2410c',
      });
    });
  }

  function listOrderItems(orderId) {
    return attachStationMeta(
      allStmt(
        'SELECT * FROM order_items WHERE order_id = ? ORDER BY round_no ASC, id ASC',
        Number(orderId)
      )
    );
  }

  function getHydratedOrder(id) {
    const order = getOrderRaw(id);
    if (!order) return null;
    return hydrateOrderRow(order, listOrderItems(order.id));
  }

  function listHydratedOrders({ status = 'open' } = {}) {
    let orders;
    if (status && status !== 'all') {
      orders = allStmt('SELECT * FROM orders WHERE status = ? ORDER BY opened_at ASC, id ASC', status);
    } else {
      orders = allStmt('SELECT * FROM orders ORDER BY opened_at ASC, id ASC');
    }
    if (orders.length === 0) return [];
    const ids = orders.map((o) => o.id);
    const allItems = attachStationMeta(
      chunkedInQuery(ids, 500, (chunk, ph) =>
        allStmt(
          `SELECT * FROM order_items WHERE order_id IN (${ph}) ORDER BY round_no ASC, id ASC`,
          ...chunk
        )
      )
    );
    const byOrder = new Map();
    for (let i = 0; i < allItems.length; i++) {
      const list = byOrder.get(allItems[i].order_id) || [];
      list.push(allItems[i]);
      byOrder.set(allItems[i].order_id, list);
    }
    return orders.map((o) => hydrateOrderRow(o, byOrder.get(o.id) || []));
  }

  function insertOrder(row) {
    const nowIso = row.opened_at || new Date().toISOString();
    const info = runStmt(
      'INSERT INTO orders (order_code, order_type, table_id, table_code, table_name, zone, guest_count, reservation_id, parent_order_id, status, current_round, discount_type, discount_value, vat_rate, service_rate, note, opened_at, updated_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.order_code,
      row.order_type || 'dine_in',
      row.table_id ?? null,
      row.table_code ?? null,
      row.table_name ?? null,
      row.zone || 'Mang về',
      row.guest_count ?? 1,
      row.reservation_id ?? null,
      row.parent_order_id ?? null,
      row.status || 'open',
      row.current_round ?? 0,
      row.discount_type || 'amount',
      row.discount_value ?? 0,
      row.vat_rate ?? 0,
      row.service_rate ?? 0,
      row.note || '',
      nowIso,
      row.updated_at || nowIso,
      row.closed_at ?? null
    );
    return getOrderRaw(Number(info.lastInsertRowid));
  }

  function updateOrder(id, patch) {
    const existing = getOrderRaw(id);
    if (!existing) return null;
    const allowed = [
      'order_type',
      'table_id',
      'table_code',
      'table_name',
      'zone',
      'guest_count',
      'reservation_id',
      'parent_order_id',
      'status',
      'current_round',
      'discount_type',
      'discount_value',
      'vat_rate',
      'service_rate',
      'note',
      'updated_at',
      'closed_at',
    ];
    const sets = [];
    const vals = [];
    for (let i = 0; i < allowed.length; i++) {
      const col = allowed[i];
      if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
        sets.push(`${col} = ?`);
        vals.push(patch[col]);
      }
    }
    if (sets.length === 0) return existing;
    vals.push(Number(id));
    runStmt(`UPDATE orders SET ${sets.join(', ')} WHERE id = ?`, ...vals);
    return getOrderRaw(id);
  }

  function getOrderItemById(id) {
    return enrichOrderItemRow(getStmt('SELECT * FROM order_items WHERE id = ?', Number(id)));
  }

  function insertOrderItem(row) {
    const nowIso = row.ordered_at || new Date().toISOString();
    const modsJson =
      typeof row.modifiers_json === 'string'
        ? row.modifiers_json
        : Array.isArray(row.modifiers)
        ? JSON.stringify(row.modifiers)
        : '[]';
    const normImageUrl =
      typeof row.image_url === 'string' && row.image_url.trim().length > 0
        ? row.image_url.trim()
        : null;
    const normAllergensJson = JSON.stringify(normalizeAllergens(row.allergens));
    const info = runStmt(
      'INSERT INTO order_items (order_id, round_no, item_id, dish_name, portion, image_key, image_url, allergens, is_cutout, tab, cat, unit_price, qty, note, custom_note, modifiers_json, round_note, source, status, cancel_reason, guest_session_id, guest_label, ordered_at, cooking_at, ready_at, served_at, cancelled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.order_id,
      row.round_no ?? 1,
      row.item_id ?? null,
      row.dish_name,
      row.portion || '1 phần',
      row.image_key || 'pho_bo',
      normImageUrl,
      normAllergensJson,
      row.is_cutout ? 1 : 0,
      row.tab || '',
      row.cat || '',
      Math.round(Number(row.unit_price) || 0),
      Math.round(Number(row.qty) || 1),
      row.note || '',
      row.custom_note || '',
      modsJson,
      row.round_note || '',
      row.source || 'qr',
      row.status || 'pending',
      row.cancel_reason || '',
      row.guest_session_id ?? null,
      row.guest_label ?? null,
      nowIso,
      row.cooking_at ?? null,
      row.ready_at ?? null,
      row.served_at ?? null,
      row.cancelled_at ?? null
    );
    return getOrderItemById(Number(info.lastInsertRowid));
  }

  function updateOrderItem(id, patch) {
    const existing = getOrderItemById(id);
    if (!existing) return null;
    const allowed = [
      'order_id',
      'round_no',
      'qty',
      'note',
      'round_note',
      'status',
      'cancel_reason',
      'guest_session_id',
      'guest_label',
      'cooking_at',
      'ready_at',
      'served_at',
      'cancelled_at',
    ];
    const sets = [];
    const vals = [];
    for (let i = 0; i < allowed.length; i++) {
      const col = allowed[i];
      if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
        sets.push(`${col} = ?`);
        vals.push(patch[col]);
      }
    }
    if (sets.length === 0) return existing;
    vals.push(Number(id));
    runStmt(`UPDATE order_items SET ${sets.join(', ')} WHERE id = ?`, ...vals);
    return getOrderItemById(id);
  }

  function queryOpenOrderItemsForBatch({ order_id, round_no, table_id, item_ids, statuses } = {}) {
    const baseConds = ["o.status = 'open'"];
    const baseParams = [];
    if (order_id != null) {
      baseConds.push('oi.order_id = ?');
      baseParams.push(Number(order_id));
    }
    if (round_no != null) {
      baseConds.push('oi.round_no = ?');
      baseParams.push(Number(round_no));
    }
    if (table_id != null) {
      baseConds.push('o.table_id = ?');
      baseParams.push(Number(table_id));
    }
    if (Array.isArray(statuses) && statuses.length > 0) {
      const uniqueStatuses = Array.from(new Set(statuses.map(String))).slice(0, 500);
      const ph = uniqueStatuses.map(() => '?').join(',');
      baseConds.push(`oi.status IN (${ph})`);
      for (let i = 0; i < uniqueStatuses.length; i++) baseParams.push(uniqueStatuses[i]);
    }
    if (Array.isArray(item_ids) && item_ids.length > 0) {
      const numericIds = item_ids.map(Number);
      const rows = chunkedInQuery(numericIds, 500, (chunk, ph) => {
        const conds = baseConds.concat([`oi.id IN (${ph})`]);
        return allStmt(
          `SELECT oi.* FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE ${conds.join(' AND ')} ORDER BY oi.id ASC`,
          ...baseParams,
          ...chunk
        );
      });
      return rows.sort((a, b) => a.id - b.id);
    }
    return allStmt(
      `SELECT oi.* FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE ${baseConds.join(' AND ')} ORDER BY oi.id ASC`,
      ...baseParams
    );
  }

  // --- Service Alerts ---
  function listAlerts({ status, table_id } = {}) {
    const conds = [];
    const params = [];
    if (status && status !== 'all') {
      conds.push('status = ?');
      params.push(status);
    }
    if (table_id != null) {
      conds.push('table_id = ?');
      params.push(Number(table_id));
    }
    const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
    const orderDir = status === 'pending' ? 'ASC' : 'DESC';
    return allStmt(
      `SELECT * FROM service_alerts ${where} ORDER BY created_at ${orderDir}, id ${orderDir}`,
      ...params
    );
  }

  function getAlertById(id) {
    return getStmt('SELECT * FROM service_alerts WHERE id = ?', Number(id));
  }

  function findPendingAlert(tableId, type) {
    return getStmt(
      "SELECT * FROM service_alerts WHERE table_id = ? AND type = ? AND status = 'pending' ORDER BY id DESC LIMIT 1",
      Number(tableId),
      String(type)
    );
  }

  function insertAlert(row) {
    const nowIso = row.created_at || new Date().toISOString();
    const info = runStmt(
      'INSERT INTO service_alerts (table_id, table_code, table_name, zone, order_id, type, message, status, created_at, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.table_id ?? null,
      row.table_code,
      row.table_name,
      row.zone || '',
      row.order_id ?? null,
      row.type,
      row.message || '',
      row.status || 'pending',
      nowIso,
      row.resolved_at ?? null
    );
    return getAlertById(Number(info.lastInsertRowid));
  }

  function updateAlert(id, patch) {
    const existing = getAlertById(id);
    if (!existing) return null;
    const allowed = [
      'table_id',
      'table_code',
      'table_name',
      'zone',
      'order_id',
      'message',
      'status',
      'resolved_at',
    ];
    const sets = [];
    const vals = [];
    for (let i = 0; i < allowed.length; i++) {
      const col = allowed[i];
      if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
        sets.push(`${col} = ?`);
        vals.push(patch[col]);
      }
    }
    if (sets.length === 0) return existing;
    vals.push(Number(id));
    runStmt(`UPDATE service_alerts SET ${sets.join(', ')} WHERE id = ?`, ...vals);
    return getAlertById(id);
  }

  function resolveAlertsForTable(tableId, nowIso = new Date().toISOString()) {
    if (tableId == null) return [];
    const pending = allStmt(
      "SELECT id FROM service_alerts WHERE table_id = ? AND status = 'pending'",
      Number(tableId)
    );
    if (pending.length === 0) return [];
    runStmt(
      "UPDATE service_alerts SET status = 'resolved', resolved_at = ? WHERE table_id = ? AND status = 'pending'",
      nowIso,
      Number(tableId)
    );
    return pending.map((r) => r.id);
  }

  // --- Reservations ---
  function listReservations({ date, status } = {}) {
    const conds = [];
    const params = [];
    if (date) {
      conds.push('booking_date = ?');
      params.push(String(date));
    }
    if (status && status !== 'all') {
      conds.push('status = ?');
      params.push(String(status));
    }
    const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
    const rows = allStmt(
      `SELECT * FROM reservations ${where} ORDER BY booking_date ASC, booking_time ASC, id DESC`,
      ...params
    );
    return rows.map(enrichReservationRow);
  }

  function getReservationById(id) {
    return enrichReservationRow(getStmt('SELECT * FROM reservations WHERE id = ?', Number(id)));
  }

  function insertReservation(row) {
    const nowIso = row.created_at || new Date().toISOString();
    const preJson =
      typeof row.preordered_json === 'string'
        ? row.preordered_json
        : JSON.stringify(row.preordered_items || []);
    const info = runStmt(
      'INSERT INTO reservations (reservation_code, customer_name, phone, guest_count, zone, seating_key, booking_date, booking_time, occasion, note, preordered_json, table_id, status, created_at, checked_in_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.reservation_code,
      row.customer_name,
      row.phone,
      row.guest_count ?? 2,
      row.zone || 'Sân vườn',
      row.seating_key || 'garden',
      row.booking_date,
      row.booking_time,
      row.occasion || '',
      row.note || '',
      preJson,
      row.table_id ?? null,
      row.status || 'confirmed',
      nowIso,
      row.checked_in_at ?? null
    );
    return getReservationById(Number(info.lastInsertRowid));
  }

  function updateReservation(id, patch) {
    const existing = getStmt('SELECT * FROM reservations WHERE id = ?', Number(id));
    if (!existing) return null;
    const allowed = [
      'customer_name',
      'phone',
      'guest_count',
      'zone',
      'seating_key',
      'booking_date',
      'booking_time',
      'occasion',
      'note',
      'preordered_json',
      'table_id',
      'status',
      'checked_in_at',
    ];
    const sets = [];
    const vals = [];
    for (let i = 0; i < allowed.length; i++) {
      const col = allowed[i];
      if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
        sets.push(`${col} = ?`);
        vals.push(patch[col]);
      }
    }
    if (sets.length > 0) {
      vals.push(Number(id));
      runStmt(`UPDATE reservations SET ${sets.join(', ')} WHERE id = ?`, ...vals);
    }
    return getReservationById(id);
  }

  // --- Invoices & Revenue ---
  function insertInvoiceWithItems(inv, items = []) {
    const info = runStmt(
      'INSERT INTO invoices (invoice_code, order_id, order_type, is_split, table_code, table_name, zone, guest_count, item_count, subtotal, discount_type, discount_value, discount_amount, vat_rate, vat_amount, service_rate, service_amount, grand_total, payment_method, cash_tendered, change_due, cashier_name, note, opened_at, paid_at, business_date, business_month, business_year, business_hour) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      inv.invoice_code,
      inv.order_id ?? null,
      inv.order_type || 'dine_in',
      inv.is_split ? 1 : 0,
      inv.table_code || 'MV',
      inv.table_name || 'Mang về',
      inv.zone || 'Mang về',
      inv.guest_count ?? 1,
      inv.item_count ?? 0,
      inv.subtotal ?? 0,
      inv.discount_type || 'amount',
      inv.discount_value ?? 0,
      inv.discount_amount ?? 0,
      inv.vat_rate ?? 0,
      inv.vat_amount ?? 0,
      inv.service_rate ?? 0,
      inv.service_amount ?? 0,
      inv.grand_total ?? 0,
      inv.payment_method,
      inv.cash_tendered ?? 0,
      inv.change_due ?? 0,
      inv.cashier_name || 'Thu ngân',
      inv.note || '',
      inv.opened_at,
      inv.paid_at,
      inv.business_date,
      inv.business_month,
      inv.business_year,
      inv.business_hour
    );
    const invoiceId = Number(info.lastInsertRowid);
    const itemStmt = rawDb.prepare(
      'INSERT INTO invoice_items (invoice_id, item_id, dish_name, tab, cat, portion, unit_price, qty, line_total, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const price = Math.round(Number(it.unit_price) || 0);
      const qty = Math.round(Number(it.qty) || 1);
      itemStmt.run(
        invoiceId,
        sqlVal(it.item_id ?? null),
        String(it.dish_name),
        String(it.tab || ''),
        String(it.cat || ''),
        String(it.portion || '1 phần'),
        price,
        qty,
        it.line_total !== undefined ? Math.round(Number(it.line_total)) : price * qty,
        String(it.note || '')
      );
    }
    return getHydratedInvoice(invoiceId);
  }

  function getHydratedInvoice(idOrCode) {
    let inv = null;
    const numId =
      typeof idOrCode === 'number'
        ? idOrCode
        : /^\d+$/.test(String(idOrCode))
        ? Number(idOrCode)
        : NaN;
    if (Number.isSafeInteger(numId) && numId >= 1) {
      inv = getStmt('SELECT * FROM invoices WHERE id = ?', numId);
    }
    if (!inv && idOrCode) {
      inv = getStmt('SELECT * FROM invoices WHERE invoice_code = ?', String(idOrCode));
    }
    if (!inv) return null;
    const items = allStmt('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC', inv.id);
    return { ...inv, items };
  }

  function queryInvoicesForPeriod({ period, date, month, year, from, to } = {}) {
    let invoices;
    if (period === 'day') {
      invoices = allStmt(
        'SELECT * FROM invoices WHERE business_date = ? ORDER BY paid_at DESC, id DESC',
        String(date)
      );
    } else if (period === 'month') {
      invoices = allStmt(
        'SELECT * FROM invoices WHERE business_month = ? ORDER BY paid_at DESC, id DESC',
        String(month)
      );
    } else if (period === 'year') {
      invoices = allStmt(
        'SELECT * FROM invoices WHERE business_year = ? ORDER BY paid_at DESC, id DESC',
        String(year)
      );
    } else {
      invoices = allStmt(
        'SELECT * FROM invoices WHERE business_date >= ? AND business_date <= ? ORDER BY paid_at DESC, id DESC',
        String(from),
        String(to)
      );
    }

    const itemsByInvoiceId = new Map();
    let items = [];
    if (invoices.length > 0) {
      const ids = invoices.map((x) => x.id);
      items = chunkedInQuery(ids, 500, (chunk, ph) =>
        allStmt(
          `SELECT * FROM invoice_items WHERE invoice_id IN (${ph}) ORDER BY id ASC`,
          ...chunk
        )
      );
      items.sort((a, b) => a.id - b.id);
      for (let i = 0; i < items.length; i++) {
        const list = itemsByInvoiceId.get(items[i].invoice_id) || [];
        list.push(items[i]);
        itemsByInvoiceId.set(items[i].invoice_id, list);
      }
    }
    return { invoices, items, itemsByInvoiceId };
  }

  function queryAllInvoicesSummary() {
    return allStmt(
      'SELECT id, invoice_code, business_date, business_month, business_year, business_hour, subtotal, discount_amount, vat_amount, service_amount, grand_total, item_count, payment_method, paid_at FROM invoices ORDER BY paid_at ASC, id ASC'
    );
  }

  function listInvoicesFiltered({ q = '', method = '', status = '', limit = 200 } = {}) {
    const safeLimit = Math.min(1000, Math.max(1, Math.round(Number(limit) || 200)));
    const all = allStmt('SELECT * FROM invoices ORDER BY paid_at DESC, id DESC');
    const qFold = String(q || '').trim() ? foldVi(String(q).trim()) : '';
    const mFilter = String(method || '').trim().toLowerCase();
    const sFilter = String(status || '').trim().toLowerCase();
    const filtered = all
      .map((inv) => ({ ...inv, status: inv.status || 'paid' }))
      .filter((inv) => {
        if (sFilter && sFilter !== 'all' && inv.status !== sFilter) return false;
        if (mFilter && mFilter !== 'all' && inv.payment_method !== mFilter) return false;
        if (qFold) {
          const hay = foldVi(`${inv.invoice_code} ${inv.table_code} ${inv.table_name} ${inv.zone} ${inv.cashier_name} ${inv.payment_method} ${inv.note}`);
          if (!hay.includes(qFold)) return false;
        }
        return true;
      });
    return {
      items: filtered.slice(0, safeLimit),
      total: filtered.length,
    };
  }

  // --- Inventory & Logs ---
  function listIngredients({ includeInactive = false, lowStockOnly = false, category = '', q = '' } = {}) {
    let rows = includeInactive
      ? allStmt('SELECT * FROM ingredients ORDER BY category ASC, name ASC, id ASC')
      : allStmt('SELECT * FROM ingredients WHERE active = 1 ORDER BY category ASC, name ASC, id ASC');
    const catTrim = String(category || '').trim().toLowerCase();
    const qFold = String(q || '').trim() ? foldVi(String(q).trim()) : '';
    rows = rows.map((r) => ({
      ...r,
      stock_qty: Math.round(Number(r.stock_qty || 0) * 100) / 100,
      min_qty: Math.round(Number(r.min_qty || 0) * 100) / 100,
      unit_cost: Math.round(Number(r.unit_cost || 0)),
      low_stock: Number(r.stock_qty || 0) <= Number(r.min_qty || 0),
    }));
    const activeAll = includeInactive ? rows.filter((r) => r.active === 1) : rows;
    const summary = {
      totalCount: activeAll.length,
      lowStockCount: activeAll.filter((r) => r.low_stock).length,
      totalValue: activeAll.reduce((acc, r) => acc + Math.round(r.stock_qty * r.unit_cost), 0),
    };
    const filtered = rows.filter((r) => {
      if (lowStockOnly && !r.low_stock) return false;
      if (catTrim && catTrim !== 'all' && String(r.category || '').toLowerCase() !== catTrim) return false;
      if (qFold) {
        const hay = foldVi(`${r.name} ${r.category} ${r.supplier} ${r.unit}`);
        if (!hay.includes(qFold)) return false;
      }
      return true;
    });
    return { items: filtered, summary };
  }

  function getIngredientById(id) {
    const r = getStmt('SELECT * FROM ingredients WHERE id = ?', Number(id));
    if (!r) return null;
    return {
      ...r,
      stock_qty: Math.round(Number(r.stock_qty || 0) * 100) / 100,
      min_qty: Math.round(Number(r.min_qty || 0) * 100) / 100,
      unit_cost: Math.round(Number(r.unit_cost || 0)),
      low_stock: Number(r.stock_qty || 0) <= Number(r.min_qty || 0),
    };
  }

  function insertIngredient(data, nowIso = new Date().toISOString()) {
    const info = runStmt(
      'INSERT INTO ingredients (name, category, unit, stock_qty, min_qty, unit_cost, supplier, active, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      String(data.name).trim(),
      String(data.category || 'Nguyên liệu chính').trim() || 'Nguyên liệu chính',
      String(data.unit || 'kg').trim() || 'kg',
      Math.max(0, Math.round(Number(data.stock_qty || 0) * 100) / 100),
      Math.max(0, Math.round(Number(data.min_qty || 0) * 100) / 100),
      Math.min(MAX_VND, Math.max(0, Math.round(Number(data.unit_cost || 0)))),
      String(data.supplier || '').trim(),
      data.active === undefined ? 1 : data.active ? 1 : 0,
      nowIso
    );
    return getIngredientById(Number(info.lastInsertRowid));
  }

  function updateIngredient(id, patch, nowIso = new Date().toISOString()) {
    const existing = getIngredientById(id);
    if (!existing) return null;
    const allowed = ['name', 'category', 'unit', 'stock_qty', 'min_qty', 'unit_cost', 'supplier', 'active'];
    const sets = [];
    const vals = [];
    for (const col of allowed) {
      if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
        sets.push(`${col} = ?`);
        if (col === 'active') vals.push(patch[col] ? 1 : 0);
        else if (col === 'stock_qty' || col === 'min_qty') vals.push(Math.max(0, Math.round(Number(patch[col] || 0) * 100) / 100));
        else if (col === 'unit_cost') vals.push(Math.min(MAX_VND, Math.max(0, Math.round(Number(patch[col] || 0)))));
        else vals.push(String(patch[col] ?? '').trim());
      }
    }
    sets.push('updated_at = ?');
    vals.push(nowIso, Number(id));
    runStmt(`UPDATE ingredients SET ${sets.join(', ')} WHERE id = ?`, ...vals);
    return getIngredientById(id);
  }

  function insertInventoryLog(log, nowIso = new Date().toISOString()) {
    const info = runStmt(
      'INSERT INTO inventory_logs (ingredient_id, delta_qty, reason, note, created_at) VALUES (?, ?, ?, ?, ?)',
      Number(log.ingredient_id),
      Math.round(Number(log.delta_qty || 0) * 100) / 100,
      String(log.reason || 'adjust'),
      String(log.note || '').trim(),
      log.created_at || nowIso
    );
    const created = getStmt(
      'SELECT l.*, i.name AS ingredient_name, i.unit AS unit FROM inventory_logs l LEFT JOIN ingredients i ON i.id = l.ingredient_id WHERE l.id = ?',
      Number(info.lastInsertRowid)
    );
    return created ? Object.assign({}, created) : null;
  }

  function listInventoryLogs(limit = 50) {
    const safeLimit = Math.min(200, Math.max(1, Math.round(Number(limit) || 50)));
    return allStmt(
      'SELECT l.*, i.name AS ingredient_name, i.unit AS unit FROM inventory_logs l LEFT JOIN ingredients i ON i.id = l.ingredient_id ORDER BY l.created_at DESC, l.id DESC LIMIT ?',
      safeLimit
    );
  }

  // --- Role Permissions & Staff Overrides ---
  function getRolePermissionsMap() {
    const out = {};
    const defaults = security.DEFAULT_ROLE_PERMISSIONS || {};
    const roles = security.CONFIGURABLE_ROLES || ['manager', 'cashier', 'chef', 'kitchen', 'hall'];
    for (const r of roles) {
      out[r] = Array.isArray(defaults[r]) ? defaults[r].slice() : [];
    }
    const rows = allStmt('SELECT role, permissions_json FROM role_permissions');
    for (const row of rows) {
      if (!row || !row.role || row.role === 'owner') continue;
      if (!roles.includes(row.role)) continue;
      try {
        const parsed = JSON.parse(row.permissions_json || '[]');
        if (Array.isArray(parsed)) {
          const valid = new Set(security.ALL_PERMISSION_KEYS || []);
          out[row.role] = Array.from(new Set(parsed.filter((k) => valid.has(k)))).sort();
        }
      } catch (_) {}
    }
    return out;
  }

  function setRolePermissions(role, permsArray, { updated_by_name = '', nowIso = new Date().toISOString() } = {}) {
    const r = String(role || '').trim().toLowerCase();
    const valid = new Set(security.ALL_PERMISSION_KEYS || []);
    const clean = Array.from(new Set((Array.isArray(permsArray) ? permsArray : []).filter((k) => valid.has(k)))).sort();
    runStmt(
      'INSERT INTO role_permissions (role, permissions_json, updated_at, updated_by_name) VALUES (?, ?, ?, ?) ON CONFLICT(role) DO UPDATE SET permissions_json = excluded.permissions_json, updated_at = excluded.updated_at, updated_by_name = excluded.updated_by_name',
      r,
      JSON.stringify(clean),
      nowIso,
      String(updated_by_name || '').trim()
    );
    return getRolePermissionsMap();
  }

  function updateStaffCustomPermissions(id, customPermsObj, nowIso = new Date().toISOString()) {
    const existing = getStaffAuthById(id);
    if (!existing) return null;
    const clean = typeof security.sanitizeCustomPermissions === 'function'
      ? security.sanitizeCustomPermissions(customPermsObj)
      : {};
    runStmt(
      'UPDATE staff SET custom_permissions_json = ?, updated_at = ? WHERE id = ?',
      JSON.stringify(clean),
      nowIso,
      Number(id)
    );
    return getStaffById(id);
  }

  // --- Staff ---
  function listStaff({ role = '', active = '', q = '' } = {}) {
    const rolePermsMap = getRolePermissionsMap();
    const all = allStmt("SELECT * FROM staff ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END ASC, active DESC, id ASC").map((r) =>
      sanitizeStaff(r, rolePermsMap)
    );
    const byShift = { morning: 0, afternoon: 0, evening: 0, full: 0 };
    let activeCount = 0;
    for (const s of all) {
      if (s.active === 1) {
        activeCount++;
        if (byShift[s.shift] !== undefined) byShift[s.shift]++;
      }
    }
    const rFilter = String(role || '').trim().toLowerCase();
    const qFold = String(q || '').trim() ? foldVi(String(q).trim()) : '';
    const items = all.filter((s) => {
      if (rFilter && rFilter !== 'all' && s.role !== rFilter) return false;
      if (active === '1' && s.active !== 1) return false;
      if (active === '0' && s.active !== 0) return false;
      if (qFold && !foldVi(`${s.staff_code} ${s.name} ${s.phone} ${s.role}`).includes(qFold)) return false;
      return true;
    });
    return { items, summary: { totalCount: all.length, activeCount, byShift } };
  }

  function getStaffAuthById(id) {
    return normRow(getStmt('SELECT * FROM staff WHERE id = ?', Number(id)));
  }

  function getStaffAuthByCode(staffCode) {
    const code = String(staffCode || '').trim().toUpperCase();
    if (!code) return null;
    return normRow(getStmt('SELECT * FROM staff WHERE upper(staff_code) = ?', code));
  }

  function listManagerAuthRows() {
    return allStmt("SELECT * FROM staff WHERE active = 1 AND role IN ('owner', 'manager', 'admin') ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END ASC, id ASC");
  }

  function getStaffById(id) {
    return sanitizeStaff(getStaffAuthById(id), getRolePermissionsMap());
  }

  function nextStaffCode() {
    const rows = allStmt('SELECT staff_code FROM staff');
    const used = new Set(rows.map((r) => String(r.staff_code || '').toUpperCase()));
    let n = 1;
    while (used.has(`NV${String(n).padStart(2, '0')}`)) n++;
    return `NV${String(n).padStart(2, '0')}`;
  }

  function insertStaff(data, nowIso = new Date().toISOString()) {
    const staff_code = String(data.staff_code || nextStaffCode()).trim().toUpperCase();
    let hashed;
    let generated_pin = null;
    if (data.pin_hash && data.pin_salt) {
      hashed = { hash: data.pin_hash, salt: data.pin_salt };
    } else if (data.pin !== undefined && data.pin !== null && String(data.pin).trim() !== '') {
      hashed = hashPin(String(data.pin).trim());
    } else if (data.demo_pin) {
      hashed = hashPin(String(data.demo_pin).trim());
    } else if (data.auto_pin) {
      generated_pin = String(crypto.randomInt(100000, 1000000));
      hashed = hashPin(generated_pin);
    } else {
      throw new Error('Staff PIN is required (provide pin or set auto_pin: true)');
    }
    const customJson = typeof data.custom_permissions_json === 'string'
      ? data.custom_permissions_json
      : JSON.stringify(parseCustomPermissionsJson(data.custom_permissions));
    const normBadgeId = data.badge_id != null ? (String(data.badge_id).trim() || null) : null;
    const normBadgeIssuedBy = data.badge_issued_by != null ? (String(data.badge_issued_by).trim() || null) : null;
    const info = runStmt(
      'INSERT INTO staff (staff_code, name, role, phone, shift, salary_note, pin_hash, pin_salt, must_change_pin, failed_attempts, locked_until, custom_permissions_json, badge_id, badge_version, badge_issued_at, badge_revoked_at, badge_issued_by, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      staff_code,
      String(data.name).trim(),
      String(data.role || 'hall').toLowerCase(),
      String(data.phone || '').trim(),
      String(data.shift || 'morning'),
      String(data.salary_note || '').trim(),
      hashed.hash,
      hashed.salt,
      data.must_change_pin === undefined ? 1 : data.must_change_pin ? 1 : 0,
      customJson,
      normBadgeId,
      Math.max(1, Math.round(Number(data.badge_version) || 1)),
      data.badge_issued_at || null,
      data.badge_revoked_at || null,
      normBadgeIssuedBy,
      data.active === undefined ? 1 : data.active ? 1 : 0,
      nowIso,
      nowIso
    );
    return getStaffById(Number(info.lastInsertRowid));
  }

  function updateStaff(id, patch, nowIso = new Date().toISOString()) {
    const existing = getStaffAuthById(id);
    if (!existing) return null;
    const allowed = ['staff_code', 'name', 'role', 'phone', 'shift', 'salary_note', 'active', 'must_change_pin', 'failed_attempts', 'locked_until', 'custom_permissions_json'];
    const sets = [];
    const vals = [];
    for (const col of allowed) {
      if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
        sets.push(`${col} = ?`);
        if (col === 'active' || col === 'must_change_pin') vals.push(patch[col] ? 1 : 0);
        else if (col === 'failed_attempts') vals.push(Math.max(0, Math.round(Number(patch[col]) || 0)));
        else if (col === 'locked_until') vals.push(patch[col] ? String(patch[col]) : null);
        else if (col === 'staff_code') vals.push(String(patch[col]).trim().toUpperCase());
        else if (col === 'role') vals.push(String(patch[col]).trim().toLowerCase());
        else vals.push(String(patch[col] ?? '').trim());
      }
    }
    sets.push('updated_at = ?');
    vals.push(nowIso, Number(id));
    runStmt(`UPDATE staff SET ${sets.join(', ')} WHERE id = ?`, ...vals);
    return getStaffById(id);
  }

  function recordStaffLoginFailure(id, { maxAttempts = 5, lockMs = 5 * 60 * 1000, nowIso = new Date().toISOString() } = {}) {
    const existing = getStaffAuthById(id);
    if (!existing) return null;
    const attempts = (Number(existing.failed_attempts) || 0) + 1;
    const locked = attempts >= maxAttempts;
    const locked_until = locked ? new Date(Date.parse(nowIso) + lockMs).toISOString() : null;
    runStmt(
      'UPDATE staff SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?',
      attempts,
      locked_until,
      nowIso,
      Number(id)
    );
    return { failed_attempts: attempts, locked_until, locked };
  }

  function resetStaffLoginFailures(id, nowIso = new Date().toISOString()) {
    runStmt(
      'UPDATE staff SET failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?',
      nowIso,
      Number(id)
    );
    return getStaffById(id);
  }

  function updateStaffPin(id, { pin_hash, pin_salt, must_change_pin = 0 }, nowIso = new Date().toISOString()) {
    runStmt(
      'UPDATE staff SET pin_hash = ?, pin_salt = ?, must_change_pin = ?, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?',
      String(pin_hash),
      String(pin_salt),
      must_change_pin ? 1 : 0,
      nowIso,
      Number(id)
    );
    return getStaffById(id);
  }

  function deleteStaff(id) {
    const info = runStmt('DELETE FROM staff WHERE id = ?', Number(id));
    return Number(info.changes) > 0;
  }

  function issueStaffBadge(
    staffId,
    { badgeId = null, issuedBy = '', rotate = false, revokeSessions = Boolean(rotate), nowIso = new Date().toISOString() } = {}
  ) {
    return tx(() => {
      const existing = getStaffAuthById(staffId);
      if (!existing) return null;
      const curVer = Math.max(1, Math.round(Number(existing.badge_version) || 1));
      const shouldBump = Boolean(rotate || existing.badge_id || existing.badge_revoked_at);
      const nextVersion = shouldBump ? curVer + 1 : curVer;
      const trimmedBadgeId = badgeId != null ? String(badgeId).trim() : '';
      const nextBadgeId = trimmedBadgeId || crypto.randomBytes(16).toString('hex');
      runStmt(
        'UPDATE staff SET badge_id = ?, badge_version = ?, badge_issued_at = ?, badge_revoked_at = NULL, badge_issued_by = ?, updated_at = ? WHERE id = ?',
        nextBadgeId,
        nextVersion,
        nowIso,
        String(issuedBy || '').trim() || null,
        nowIso,
        Number(staffId)
      );
      if (revokeSessions) {
        revokeAllSessionsForStaff(staffId, nowIso);
      }
      return getStaffById(staffId);
    });
  }

  function revokeStaffBadge(
    staffId,
    { revokedBy = '', revokeSessions = true, nowIso = new Date().toISOString() } = {}
  ) {
    return tx(() => {
      const existing = getStaffAuthById(staffId);
      if (!existing) return null;
      const nextVersion = Math.max(1, Math.round(Number(existing.badge_version) || 1)) + 1;
      runStmt(
        'UPDATE staff SET badge_id = NULL, badge_version = ?, badge_revoked_at = ?, updated_at = ? WHERE id = ?',
        nextVersion,
        nowIso,
        nowIso,
        Number(staffId)
      );
      const revoked_sessions = revokeSessions ? revokeAllSessionsForStaff(staffId, nowIso) : 0;
      const staff = getStaffById(staffId);
      return staff ? { ...staff, revoked_sessions, revoked_by: String(revokedBy || '').trim() || null } : null;
    });
  }

  function getStaffBadgeMeta(staffId) {
    const row = getStaffAuthById(staffId);
    if (!row) return null;
    return {
      staff_id: row.id,
      staff_code: String(row.staff_code || '').toUpperCase(),
      name: row.name,
      role: String(row.role || 'hall').toLowerCase(),
      active: Number(row.active) ? 1 : 0,
      badge_id: row.badge_id || null,
      badge_version: Math.max(1, Math.round(Number(row.badge_version) || 1)),
      badge_issued_at: row.badge_issued_at || null,
      badge_revoked_at: row.badge_revoked_at || null,
      badge_issued_by: row.badge_issued_by || null,
      has_badge: Boolean(row.badge_id && !row.badge_revoked_at),
    };
  }

  // --- Sessions ---
  function createSession({ token_hash, staff_id, staff_code, role, ip_address = '', user_agent = '', expires_at }, nowIso = new Date().toISOString()) {
    runStmt(
      'INSERT INTO staff_sessions (token_hash, staff_id, staff_code, role, ip_address, user_agent, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)',
      String(token_hash),
      Number(staff_id),
      String(staff_code).toUpperCase(),
      String(role),
      String(ip_address || '').slice(0, 128),
      String(user_agent || '').slice(0, 256),
      nowIso,
      String(expires_at)
    );
    return normRow(getStmt('SELECT * FROM staff_sessions WHERE token_hash = ?', String(token_hash)));
  }

  function getSessionByTokenHash(token_hash) {
    if (!token_hash) return null;
    const row = getStmt(
      'SELECT * FROM staff_sessions WHERE token_hash = ? AND revoked_at IS NULL',
      String(token_hash)
    );
    if (!row) return null;
    if (Date.parse(row.expires_at) <= Date.now()) return null;
    const staff = getStaffById(row.staff_id);
    if (!staff || staff.active !== 1) return null;
    return {
      ...normRow(row),
      staff,
    };
  }

  function revokeSession(token_hash, nowIso = new Date().toISOString()) {
    if (!token_hash) return false;
    const info = runStmt(
      'UPDATE staff_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL',
      nowIso,
      String(token_hash)
    );
    return Number(info.changes) > 0;
  }

  function revokeOtherSessionsForStaff(staffId, keepTokenHash, nowIso = new Date().toISOString()) {
    const info = runStmt(
      'UPDATE staff_sessions SET revoked_at = ? WHERE staff_id = ? AND token_hash != ? AND revoked_at IS NULL',
      nowIso,
      Number(staffId),
      String(keepTokenHash || '')
    );
    return Number(info.changes);
  }

  function revokeAllSessionsForStaff(staffId, nowIso = new Date().toISOString()) {
    const info = runStmt(
      'UPDATE staff_sessions SET revoked_at = ? WHERE staff_id = ? AND revoked_at IS NULL',
      nowIso,
      Number(staffId)
    );
    return Number(info.changes);
  }

  function listActiveSessions(callerTokenHash = '') {
    const nowIso = new Date().toISOString();
    const rows = allStmt(
      `SELECT ss.token_hash, ss.staff_id, ss.staff_code, ss.role, ss.ip_address, ss.user_agent, ss.created_at, ss.expires_at,
              s.name AS staff_name, s.active AS staff_active
         FROM staff_sessions ss
         LEFT JOIN staff s ON s.id = ss.staff_id
        WHERE ss.revoked_at IS NULL AND ss.expires_at > ?
        ORDER BY ss.created_at DESC`,
      nowIso
    );
    return rows.map((r) => {
      const ref = String(r.token_hash || '').slice(0, 12);
      return {
        id: ref,
        session_ref: ref,
        staff_id: r.staff_id,
        staff_code: r.staff_code || '',
        staff_name: r.staff_name || r.staff_code || '',
        role: r.role || 'hall',
        ip_address: r.ip_address || '',
        user_agent: r.user_agent || '',
        created_at: r.created_at,
        last_seen_at: r.created_at,
        expires_at: r.expires_at,
        is_current: Boolean(callerTokenHash && r.token_hash === callerTokenHash),
        _token_hash: r.token_hash,
      };
    });
  }

  function getSessionByRef(sessionRef) {
    const ref = String(sessionRef || '').trim().toLowerCase();
    if (!/^[0-9a-f]{8,64}$/.test(ref)) return null;
    const row = getStmt(
      'SELECT * FROM staff_sessions WHERE substr(token_hash, 1, ?) = ? AND revoked_at IS NULL LIMIT 1',
      ref.length,
      ref
    );
    return normRow(row);
  }

  function revokeSessionByRef(sessionRef, nowIso = new Date().toISOString()) {
    const sess = getSessionByRef(sessionRef);
    if (!sess) return null;
    const ok = revokeSession(sess.token_hash, nowIso);
    return ok ? sess : null;
  }

  function revokeAllSessions({ keepTokenHash = '', nowIso = new Date().toISOString() } = {}) {
    const keep = String(keepTokenHash || '');
    const info = keep
      ? runStmt(
          'UPDATE staff_sessions SET revoked_at = ? WHERE token_hash != ? AND revoked_at IS NULL',
          nowIso,
          keep
        )
      : runStmt(
          'UPDATE staff_sessions SET revoked_at = ? WHERE revoked_at IS NULL',
          nowIso
        );
    return Number(info.changes);
  }

  // --- Attendance Logs (Time Clock) ---
  function listLiveAttendance() {
    return allStmt(
      "SELECT * FROM attendance_logs WHERE status IN ('working', 'on_break') ORDER BY clock_in ASC, id ASC"
    ).map((r) => {
      const mins = calcAttendanceMinutes(r);
      return { ...r, elapsed_minutes: mins.worked_minutes };
    });
  }

  function getOpenAttendanceForStaff(staffId) {
    return normRow(
      getStmt(
        "SELECT * FROM attendance_logs WHERE staff_id = ? AND status IN ('working', 'on_break') ORDER BY id DESC LIMIT 1",
        Number(staffId)
      )
    );
  }

  function getAttendanceById(id) {
    return normRow(getStmt('SELECT * FROM attendance_logs WHERE id = ?', Number(id)));
  }

  function listAttendance({ date = '', staff_id = null, limit = 200 } = {}) {
    const safeLimit = Math.min(500, Math.max(1, Math.round(Number(limit) || 200)));
    let rows = allStmt('SELECT * FROM attendance_logs ORDER BY clock_in DESC, id DESC LIMIT ?', safeLimit);
    if (date) {
      rows = rows.filter((r) => {
        const clk = getBusinessClock(new Date(r.clock_in));
        return clk.business_date === String(date).trim();
      });
    }
    if (staff_id !== null && staff_id !== undefined && staff_id !== '') {
      rows = rows.filter((r) => Number(r.staff_id) === Number(staff_id));
    }
    return rows.map((r) => {
      if (r.status === 'done') return normRow(r);
      const mins = calcAttendanceMinutes(r);
      return { ...r, worked_minutes: mins.worked_minutes, overtime_minutes: mins.overtime_minutes };
    });
  }

  function insertAttendance(data, nowIso = new Date().toISOString()) {
    const info = runStmt(
      'INSERT INTO attendance_logs (staff_id, staff_code, staff_name, role, shift_label, clock_in, break_start, break_end, clock_out, worked_minutes, overtime_minutes, ip_address, status, note, adjusted_by_id, adjusted_by_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      Number(data.staff_id),
      String(data.staff_code).toUpperCase(),
      String(data.staff_name),
      String(data.role),
      String(data.shift_label || ''),
      data.clock_in || nowIso,
      data.break_start ?? null,
      data.break_end ?? null,
      data.clock_out ?? null,
      Math.max(0, Math.round(Number(data.worked_minutes) || 0)),
      Math.max(0, Math.round(Number(data.overtime_minutes) || 0)),
      String(data.ip_address || ''),
      String(data.status || 'working'),
      String(data.note || '').trim(),
      data.adjusted_by_id ?? null,
      data.adjusted_by_name ?? null,
      data.created_at || nowIso,
      data.updated_at || nowIso
    );
    return getAttendanceById(Number(info.lastInsertRowid));
  }

  function updateAttendance(id, patch, nowIso = new Date().toISOString()) {
    const existing = getAttendanceById(id);
    if (!existing) return null;
    const allowed = [
      'shift_label', 'clock_in', 'break_start', 'break_end', 'clock_out',
      'worked_minutes', 'overtime_minutes', 'ip_address', 'status', 'note',
      'adjusted_by_id', 'adjusted_by_name',
    ];
    const sets = [];
    const vals = [];
    for (const col of allowed) {
      if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
        sets.push(`${col} = ?`);
        vals.push(patch[col] === null ? null : patch[col]);
      }
    }
    sets.push('updated_at = ?');
    vals.push(nowIso, Number(id));
    runStmt(`UPDATE attendance_logs SET ${sets.join(', ')} WHERE id = ?`, ...vals);
    return getAttendanceById(id);
  }

  // --- Customers ---
  function listCustomers({ tier = '', q = '' } = {}) {
    const all = allStmt('SELECT * FROM customers ORDER BY total_spent DESC, visits DESC, id ASC');
    const summary = {
      totalCount: all.length,
      vipCount: all.filter((c) => c.tier === 'vip').length,
      totalSpent: all.reduce((acc, c) => acc + (Number(c.total_spent) || 0), 0),
    };
    const tFilter = String(tier || '').trim().toLowerCase();
    const qFold = String(q || '').trim() ? foldVi(String(q).trim()) : '';
    const items = all.filter((c) => {
      if (tFilter && tFilter !== 'all' && c.tier !== tFilter) return false;
      if (qFold && !foldVi(`${c.name} ${c.phone} ${c.favorite_dish} ${c.notes}`).includes(qFold)) return false;
      return true;
    });
    return { items, summary };
  }

  function getCustomerById(id) {
    return normRow(getStmt('SELECT * FROM customers WHERE id = ?', Number(id)));
  }

  function insertCustomer(data, nowIso = new Date().toISOString()) {
    const info = runStmt(
      'INSERT INTO customers (name, phone, visits, total_spent, points, tier, favorite_dish, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      String(data.name).trim(),
      String(data.phone || '').trim(),
      Math.max(0, Math.round(Number(data.visits || 0))),
      Math.min(MAX_VND, Math.max(0, Math.round(Number(data.total_spent || 0)))),
      Math.max(0, Math.round(Number(data.points || 0))),
      String(data.tier || 'regular'),
      String(data.favorite_dish || '').trim(),
      String(data.notes || '').trim(),
      nowIso,
      nowIso
    );
    return getCustomerById(Number(info.lastInsertRowid));
  }

  function updateCustomer(id, patch, nowIso = new Date().toISOString()) {
    const existing = getCustomerById(id);
    if (!existing) return null;
    const allowed = ['name', 'phone', 'visits', 'total_spent', 'points', 'tier', 'favorite_dish', 'notes'];
    const sets = [];
    const vals = [];
    for (const col of allowed) {
      if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
        sets.push(`${col} = ?`);
        if (col === 'visits' || col === 'points') vals.push(Math.max(0, Math.round(Number(patch[col] || 0))));
        else if (col === 'total_spent') vals.push(Math.min(MAX_VND, Math.max(0, Math.round(Number(patch[col] || 0)))));
        else vals.push(String(patch[col] ?? '').trim());
      }
    }
    sets.push('updated_at = ?');
    vals.push(nowIso, Number(id));
    runStmt(`UPDATE customers SET ${sets.join(', ')} WHERE id = ?`, ...vals);
    return getCustomerById(id);
  }

  function deleteCustomer(id) {
    const info = runStmt('DELETE FROM customers WHERE id = ?', Number(id));
    return Number(info.changes) > 0;
  }

  // --- Promotions ---
  function listPromotions({ activeOnly = false, todayDate = '' } = {}) {
    const rows = allStmt('SELECT * FROM promotions ORDER BY active DESC, id DESC');
    if (!activeOnly) return rows;
    return rows.filter((p) => {
      if (p.active !== 1) return false;
      if (todayDate && p.expires_at && String(p.expires_at) < todayDate) return false;
      return true;
    });
  }

  function getPromotionById(id) {
    return normRow(getStmt('SELECT * FROM promotions WHERE id = ?', Number(id)));
  }

  function findPromotionByCode(code) {
    return normRow(getStmt('SELECT * FROM promotions WHERE upper(code) = upper(?)', String(code || '').trim()));
  }

  function insertPromotion(data, nowIso = new Date().toISOString()) {
    const info = runStmt(
      'INSERT INTO promotions (code, name, type, value, min_order, max_discount, expires_at, used_count, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      String(data.code).trim().toUpperCase(),
      String(data.name).trim(),
      data.type === 'fixed' ? 'fixed' : 'percent',
      Math.max(0, Math.round(Number(data.value || 0))),
      Math.min(MAX_VND, Math.max(0, Math.round(Number(data.min_order || 0)))),
      data.max_discount === null || data.max_discount === undefined || data.max_discount === ''
        ? null
        : Math.min(MAX_VND, Math.max(0, Math.round(Number(data.max_discount)))),
      data.expires_at ? String(data.expires_at).trim() : null,
      Math.max(0, Math.round(Number(data.used_count || 0))),
      data.active === undefined ? 1 : data.active ? 1 : 0,
      nowIso,
      nowIso
    );
    return getPromotionById(Number(info.lastInsertRowid));
  }

  function updatePromotion(id, patch, nowIso = new Date().toISOString()) {
    const existing = getPromotionById(id);
    if (!existing) return null;
    const allowed = ['code', 'name', 'type', 'value', 'min_order', 'max_discount', 'expires_at', 'used_count', 'active'];
    const sets = [];
    const vals = [];
    for (const col of allowed) {
      if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
        sets.push(`${col} = ?`);
        if (col === 'code') vals.push(String(patch[col]).trim().toUpperCase());
        else if (col === 'active') vals.push(patch[col] ? 1 : 0);
        else if (col === 'type') vals.push(patch[col] === 'fixed' ? 'fixed' : 'percent');
        else if (col === 'value' || col === 'min_order' || col === 'used_count') {
          vals.push(Math.min(MAX_VND, Math.max(0, Math.round(Number(patch[col] || 0)))));
        } else if (col === 'max_discount') {
          vals.push(
            patch[col] === null || patch[col] === ''
              ? null
              : Math.min(MAX_VND, Math.max(0, Math.round(Number(patch[col]))))
          );
        } else if (col === 'expires_at') {
          vals.push(patch[col] ? String(patch[col]).trim() : null);
        } else {
          vals.push(String(patch[col] ?? '').trim());
        }
      }
    }
    sets.push('updated_at = ?');
    vals.push(nowIso, Number(id));
    runStmt(`UPDATE promotions SET ${sets.join(', ')} WHERE id = ?`, ...vals);
    return getPromotionById(id);
  }

  function deletePromotion(id) {
    const info = runStmt('DELETE FROM promotions WHERE id = ?', Number(id));
    return Number(info.changes) > 0;
  }

  // --- Shifts (Z-Report) ---
  function listShifts() {
    const rows = allStmt('SELECT * FROM shifts ORDER BY opened_at DESC, id DESC');
    const current = rows.find((s) => s.status === 'open') || null;
    const history = rows.filter((s) => s.status === 'closed');
    return { current, history, all: rows };
  }

  function getShiftById(id) {
    return normRow(getStmt('SELECT * FROM shifts WHERE id = ?', Number(id)));
  }

  // --- Cash Movements & Drawer Events ---
  function insertCashMovement(data, nowIso = new Date().toISOString()) {
    const info = runStmt(
      'INSERT INTO cash_movements (shift_id, kind, amount, reason, staff_id, staff_code, staff_name, authorizer_id, authorizer_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      data.shift_id ?? null,
      String(data.kind),
      Math.max(1, Math.round(Number(data.amount) || 0)),
      String(data.reason || '').trim(),
      data.staff_id ?? null,
      String(data.staff_code || '').trim().toUpperCase(),
      String(data.staff_name || '').trim(),
      data.authorizer_id ?? null,
      String(data.authorizer_name || '').trim(),
      data.created_at || nowIso
    );
    return normRow(getStmt('SELECT * FROM cash_movements WHERE id = ?', Number(info.lastInsertRowid)));
  }

  function listCashMovements({ shift_id = null, limit = 100 } = {}) {
    const safeLimit = Math.min(500, Math.max(1, Math.round(Number(limit) || 100)));
    if (shift_id !== null && shift_id !== undefined) {
      return allStmt('SELECT * FROM cash_movements WHERE shift_id = ? ORDER BY created_at DESC, id DESC LIMIT ?', Number(shift_id), safeLimit);
    }
    return allStmt('SELECT * FROM cash_movements ORDER BY created_at DESC, id DESC LIMIT ?', safeLimit);
  }

  function insertDrawerEvent(data, nowIso = new Date().toISOString()) {
    const info = runStmt(
      'INSERT INTO drawer_events (shift_id, kind, reason, staff_id, staff_code, staff_name, authorizer_id, authorizer_name, hardware_mode, escpos_hex, dispatched, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      data.shift_id ?? null,
      String(data.kind),
      String(data.reason || '').trim(),
      data.staff_id ?? null,
      String(data.staff_code || '').trim().toUpperCase(),
      String(data.staff_name || '').trim(),
      data.authorizer_id ?? null,
      String(data.authorizer_name || '').trim(),
      String(data.hardware_mode || 'manual_box').trim(),
      String(data.escpos_hex || '').trim(),
      data.dispatched ? 1 : 0,
      data.created_at || nowIso
    );
    return normRow(getStmt('SELECT * FROM drawer_events WHERE id = ?', Number(info.lastInsertRowid)));
  }

  function listDrawerEvents({ shift_id = null, limit = 100 } = {}) {
    const safeLimit = Math.min(500, Math.max(1, Math.round(Number(limit) || 100)));
    if (shift_id !== null && shift_id !== undefined) {
      return allStmt('SELECT * FROM drawer_events WHERE shift_id = ? ORDER BY created_at DESC, id DESC LIMIT ?', Number(shift_id), safeLimit);
    }
    return allStmt('SELECT * FROM drawer_events ORDER BY created_at DESC, id DESC LIMIT ?', safeLimit);
  }

  // --- Post-Payment Invoice Adjustments ---
  function insertInvoiceAdjustment(data, nowIso = new Date().toISOString()) {
    const info = runStmt(
      'INSERT INTO invoice_adjustments (invoice_id, order_id, order_code, shift_id, kind, before_total, after_total, delta_amount, before_method, after_method, refund_amount, refund_method, reason, actor_id, actor_code, actor_name, authorizer_id, authorizer_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      Number(data.invoice_id),
      data.order_id ?? null,
      String(data.order_code || '').trim(),
      data.shift_id ?? null,
      String(data.kind),
      Math.round(Number(data.before_total) || 0),
      Math.round(Number(data.after_total) || 0),
      Math.round(Number(data.delta_amount) || 0),
      String(data.before_method || '').trim(),
      String(data.after_method || '').trim(),
      Math.max(0, Math.round(Number(data.refund_amount) || 0)),
      String(data.refund_method || '').trim(),
      String(data.reason || '').trim(),
      data.actor_id ?? null,
      String(data.actor_code || '').trim().toUpperCase(),
      String(data.actor_name || '').trim(),
      data.authorizer_id ?? null,
      String(data.authorizer_name || '').trim(),
      data.created_at || nowIso
    );
    return normRow(getStmt('SELECT * FROM invoice_adjustments WHERE id = ?', Number(info.lastInsertRowid)));
  }

  function listInvoiceAdjustments({ invoice_id = null, limit = 100 } = {}) {
    const safeLimit = Math.min(500, Math.max(1, Math.round(Number(limit) || 100)));
    if (invoice_id !== null && invoice_id !== undefined) {
      return allStmt('SELECT * FROM invoice_adjustments WHERE invoice_id = ? ORDER BY created_at DESC, id DESC LIMIT ?', Number(invoice_id), safeLimit);
    }
    return allStmt('SELECT * FROM invoice_adjustments ORDER BY created_at DESC, id DESC LIMIT ?', safeLimit);
  }

  function updateInvoiceAdjustmentFields(id, patch) {
    const allowed = ['status', 'payment_method', 'adjusted_total', 'refunded_total'];
    const sets = [];
    const vals = [];
    for (const col of allowed) {
      if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
        sets.push(`${col} = ?`);
        vals.push(patch[col]);
      }
    }
    if (!sets.length) return getHydratedInvoice(id);
    vals.push(Number(id));
    runStmt(`UPDATE invoices SET ${sets.join(', ')} WHERE id = ?`, ...vals);
    return getHydratedInvoice(id);
  }

  // --- QR Version Rotation ---
  function rotateTableQrVersion(id, nowIso = new Date().toISOString()) {
    const existing = getTableById(id);
    if (!existing) return null;
    const nextVer = (Number(existing.qr_token_version) || 1) + 1;
    runStmt('UPDATE tables SET qr_token_version = ?, updated_at = ? WHERE id = ?', nextVer, nowIso, Number(id));
    return getTableById(id);
  }

  function rotateAllTablesQrVersion(nowIso = new Date().toISOString()) {
    const info = runStmt('UPDATE tables SET qr_token_version = COALESCE(qr_token_version, 1) + 1, updated_at = ?', nowIso);
    return { updatedCount: Number(info.changes) || 0, tables: getTablesWithSummary() };
  }

  function computeShiftLiveSummary(shift) {
    if (!shift) {
      return {
        opening_cash: 0,
        total_cash: 0,
        total_transfer: 0,
        total_card: 0,
        cash_in: 0,
        cash_out: 0,
        safe_drop: 0,
        cash_refunds: 0,
        grand_total: 0,
        invoice_count: 0,
        expected_cash: 0,
        movements: [],
        drawer_events: [],
      };
    }
    const endBound = shift.closed_at || null;
    const rows = endBound
      ? allStmt('SELECT payment_method, grand_total, status, adjusted_total, refunded_total FROM invoices WHERE paid_at >= ? AND paid_at <= ?', shift.opened_at, endBound)
      : allStmt('SELECT payment_method, grand_total, status, adjusted_total, refunded_total FROM invoices WHERE paid_at >= ?', shift.opened_at);
    let total_cash = 0;
    let gross_cash = 0;
    let total_transfer = 0;
    let total_card = 0;
    let invoice_count = 0;
    for (const r of rows) {
      const orig = Number(r.grand_total) || 0;
      if (r.payment_method === 'cash') gross_cash += orig;
      if (r.status === 'voided') continue;
      const net =
        r.adjusted_total !== null && r.adjusted_total !== undefined
          ? Math.max(0, Number(r.adjusted_total) || 0)
          : Math.max(0, orig - (Number(r.refunded_total) || 0));
      invoice_count++;
      if (r.payment_method === 'cash') total_cash += net;
      else if (r.payment_method === 'transfer') total_transfer += net;
      else if (r.payment_method === 'card') total_card += net;
    }
    const mvSums = allStmt(
      'SELECT kind, COALESCE(SUM(amount), 0) AS total FROM cash_movements WHERE shift_id = ? GROUP BY kind',
      Number(shift.id)
    );
    let cash_in = 0;
    let cash_out = 0;
    let safe_drop = 0;
    for (const s of mvSums) {
      const amt = Number(s.total) || 0;
      if (s.kind === 'cash_in') cash_in += amt;
      else if (s.kind === 'cash_out') cash_out += amt;
      else if (s.kind === 'safe_drop') safe_drop += amt;
    }
    const movements = listCashMovements({ shift_id: shift.id, limit: 100 });
    const adjRows = allStmt(
      "SELECT refund_amount, refund_method FROM invoice_adjustments WHERE shift_id = ? AND refund_method = 'cash'",
      Number(shift.id)
    );
    let cash_refunds = 0;
    for (const a of adjRows) {
      cash_refunds += Number(a.refund_amount) || 0;
    }
    const opening_cash = Number(shift.opening_cash) || 0;
    const expected_cash = opening_cash + gross_cash + cash_in - cash_out - safe_drop - cash_refunds;
    const drawer_events = listDrawerEvents({ shift_id: shift.id, limit: 50 });
    return {
      opening_cash,
      total_cash,
      total_transfer,
      total_card,
      cash_in,
      cash_out,
      safe_drop,
      cash_refunds,
      grand_total: total_cash + total_transfer + total_card,
      invoice_count,
      expected_cash,
      movements,
      drawer_events,
    };
  }

  function insertShift(data) {
    const openDenomJson = typeof data.opening_denominations_json === 'string'
      ? data.opening_denominations_json
      : JSON.stringify(data.opening_denominations || {});
    const closeDenomJson = typeof data.closing_denominations_json === 'string'
      ? data.closing_denominations_json
      : JSON.stringify(data.closing_denominations || {});
    const info = runStmt(
      'INSERT INTO shifts (staff_id, staff_code, cashier_name, shift_label, opening_cash, opening_denominations_json, expected_cash, counted_cash, closing_denominations_json, variance, total_cash, total_transfer, total_card, invoice_count, status, note, opened_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      data.staff_id ?? null,
      data.staff_code ? String(data.staff_code).trim().toUpperCase() : null,
      String(data.cashier_name || 'Thu ngân').trim(),
      String(data.shift_label || 'Ca hiện tại').trim(),
      Math.min(MAX_CASH_VND, Math.max(0, Math.round(Number(data.opening_cash || 0)))),
      openDenomJson,
      Math.min(MAX_CASH_VND, Math.max(0, Math.round(Number(data.expected_cash ?? data.opening_cash ?? 0)))),
      data.counted_cash === null || data.counted_cash === undefined ? null : Math.round(Number(data.counted_cash)),
      closeDenomJson,
      data.variance === null || data.variance === undefined ? null : Math.round(Number(data.variance)),
      Math.max(0, Math.round(Number(data.total_cash || 0))),
      Math.max(0, Math.round(Number(data.total_transfer || 0))),
      Math.max(0, Math.round(Number(data.total_card || 0))),
      Math.max(0, Math.round(Number(data.invoice_count || 0))),
      data.status === 'closed' ? 'closed' : 'open',
      String(data.note || '').trim(),
      data.opened_at || new Date().toISOString(),
      data.closed_at ?? null
    );
    return getShiftById(Number(info.lastInsertRowid));
  }

  function closeShift(id, { counted_cash, closing_denominations = null, note = '', closed_at = new Date().toISOString() } = {}) {
    const existing = getShiftById(id);
    if (!existing) return null;
    const summary = computeShiftLiveSummary(existing);
    const counted = Math.max(0, Math.round(Number(counted_cash ?? summary.expected_cash)));
    const variance = counted - summary.expected_cash;
    const finalNote = String(note || existing.note || '').trim();
    const closeDenomJson = closing_denominations ? JSON.stringify(closing_denominations) : (existing.closing_denominations_json || '{}');
    runStmt(
      "UPDATE shifts SET expected_cash = ?, counted_cash = ?, closing_denominations_json = ?, variance = ?, total_cash = ?, total_transfer = ?, total_card = ?, invoice_count = ?, status = 'closed', note = ?, closed_at = ? WHERE id = ?",
      summary.expected_cash,
      counted,
      closeDenomJson,
      variance,
      summary.total_cash,
      summary.total_transfer,
      summary.total_card,
      summary.invoice_count,
      finalNote,
      closed_at,
      Number(id)
    );
    return getShiftById(id);
  }

  // --- Modifier Overrides ---
  function listModifierOverrides() {
    return allStmt('SELECT * FROM modifier_overrides');
  }

  function upsertModifierOverride(id, patch, nowIso = new Date().toISOString()) {
    const existing = getStmt('SELECT * FROM modifier_overrides WHERE id = ?', String(id));
    const price =
      patch.price !== undefined
        ? patch.price === null || patch.price === ''
          ? null
          : Math.min(MAX_VND, Math.max(0, Math.round(Number(patch.price))))
        : existing
        ? existing.price
        : null;
    const available =
      patch.available !== undefined
        ? patch.available
          ? 1
          : 0
        : existing
        ? existing.available
        : 1;
    if (existing) {
      runStmt(
        'UPDATE modifier_overrides SET price = ?, available = ?, updated_at = ? WHERE id = ?',
        price,
        available,
        nowIso,
        String(id)
      );
    } else {
      runStmt(
        'INSERT INTO modifier_overrides (id, price, available, updated_at) VALUES (?, ?, ?, ?)',
        String(id),
        price,
        available,
        nowIso
      );
    }
    return normRow(getStmt('SELECT * FROM modifier_overrides WHERE id = ?', String(id)));
  }

  // --- Dish Recipes (BOM) ---
  function listAllRecipeRows() {
    return allStmt('SELECT * FROM dish_recipes ORDER BY dish_id ASC, id ASC');
  }

  function listRecipesForDish(dishId) {
    return allStmt(
      'SELECT r.id, r.dish_id, r.ingredient_id, r.qty_per_portion, i.name AS ingredient_name, i.unit, i.unit_cost, i.stock_qty FROM dish_recipes r LEFT JOIN ingredients i ON i.id = r.ingredient_id WHERE r.dish_id = ? ORDER BY r.id ASC',
      String(dishId)
    );
  }

  function replaceDishRecipe(dishId, lines = []) {
    runStmt('DELETE FROM dish_recipes WHERE dish_id = ?', String(dishId));
    const ins = rawDb.prepare(
      'INSERT INTO dish_recipes (dish_id, ingredient_id, qty_per_portion) VALUES (?, ?, ?)'
    );
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      const qty = Math.round(Number(ln.qty_per_portion) * 10000) / 10000;
      if (qty > 0) {
        ins.run(String(dishId), Number(ln.ingredient_id), qty);
      }
    }
    return listRecipesForDish(dishId);
  }

  // --- Audit Logs ---
  function insertAuditLog(entry, nowIso = new Date().toISOString()) {
    const actorName = String(entry.actor_name || entry.actor || 'Hệ thống').trim() || 'Hệ thống';
    const actorCode = String(entry.actor_code || '').trim().toUpperCase();
    const actorDisplay = actorCode && !actorName.includes(actorCode) ? `${actorCode} · ${actorName}` : actorName;
    const info = runStmt(
      'INSERT INTO audit_logs (actor, actor_id, actor_code, actor_name, actor_role, authorizer_id, authorizer_name, ip_address, action, entity_type, entity_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      actorDisplay,
      entry.actor_id ?? null,
      actorCode,
      actorName,
      String(entry.actor_role || '').trim(),
      entry.authorizer_id ?? null,
      String(entry.authorizer_name || '').trim(),
      String(entry.ip_address || '').trim(),
      String(entry.action || 'system').trim(),
      String(entry.entity_type || '').trim(),
      String(entry.entity_id ?? '').trim(),
      String(entry.detail || '').trim(),
      entry.created_at || nowIso
    );
    return normRow(getStmt('SELECT * FROM audit_logs WHERE id = ?', Number(info.lastInsertRowid)));
  }

  function listAuditLogs({ limit = 100, action = '' } = {}) {
    const safeLimit = Math.min(500, Math.max(1, Math.round(Number(limit) || 100)));
    const aTrim = String(action || '').trim();
    if (aTrim && aTrim !== 'all') {
      return allStmt(
        'SELECT * FROM audit_logs WHERE action = ? ORDER BY created_at DESC, id DESC LIMIT ?',
        aTrim,
        safeLimit
      );
    }
    return allStmt('SELECT * FROM audit_logs ORDER BY created_at DESC, id DESC LIMIT ?', safeLimit);
  }

  // --- Kitchen Stations ---
  function listKitchenStations({ activeOnly = false } = {}) {
    if (activeOnly) {
      return allStmt('SELECT * FROM kitchen_stations WHERE active = 1 ORDER BY sort_order ASC, id ASC');
    }
    return allStmt('SELECT * FROM kitchen_stations ORDER BY sort_order ASC, id ASC');
  }

  function getKitchenStationById(id) {
    return normRow(getStmt('SELECT * FROM kitchen_stations WHERE id = ?', String(id || '').trim()));
  }

  function insertKitchenStation(data) {
    const id = String(data.id || '').trim().toLowerCase();
    runStmt(
      'INSERT INTO kitchen_stations (id, name, short_name, color, sort_order, active) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      String(data.name || id).trim(),
      String(data.short_name || data.name || id).trim(),
      String(data.color || '#c2410c').trim(),
      Math.round(Number(data.sort_order) || 0),
      data.active === undefined ? 1 : data.active ? 1 : 0
    );
    return getKitchenStationById(id);
  }

  function updateKitchenStation(id, patch) {
    const existing = getKitchenStationById(id);
    if (!existing) return null;
    const allowed = ['name', 'short_name', 'color', 'sort_order', 'active'];
    const sets = [];
    const vals = [];
    for (const col of allowed) {
      if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
        sets.push(`${col} = ?`);
        if (col === 'active') vals.push(patch[col] ? 1 : 0);
        else if (col === 'sort_order') vals.push(Math.round(Number(patch[col]) || 0));
        else vals.push(String(patch[col]).trim());
      }
    }
    if (sets.length) {
      vals.push(String(id));
      runStmt(`UPDATE kitchen_stations SET ${sets.join(', ')} WHERE id = ?`, ...vals);
    }
    return getKitchenStationById(id);
  }

  function deleteKitchenStation(id) {
    const sid = String(id || '').trim();
    runStmt("UPDATE menu_items SET station_id = 'hot' WHERE station_id = ?", sid);
    const info = runStmt('DELETE FROM kitchen_stations WHERE id = ?', sid);
    return Number(info.changes) > 0;
  }

  function assignDishesToStation({ item_ids = [], category = '', tab = '', station_id = 'hot' }) {
    const sid = String(station_id || 'hot').trim();
    let updatedCount = 0;
    if (Array.isArray(item_ids) && item_ids.length > 0) {
      const upd = rawDb.prepare('UPDATE menu_items SET station_id = ? WHERE id = ?');
      for (const dishId of item_ids) {
        const res = upd.run(sid, String(dishId));
        updatedCount += Number(res.changes) || 0;
      }
    } else if (category) {
      const res = runStmt('UPDATE menu_items SET station_id = ? WHERE cat = ?', sid, String(category));
      updatedCount = Number(res.changes) || 0;
    } else if (tab) {
      const res = runStmt('UPDATE menu_items SET station_id = ? WHERE tab = ?', sid, String(tab));
      updatedCount = Number(res.changes) || 0;
    }
    return { updatedCount, station_id: sid };
  }

  // --- Group QR Table Sessions (Ephemeral Privacy & 3h Hard TTL) ---
  function getGuestSessionTtlSec() {
    const raw = Number(getSettings().qr_guest_session_ttl_sec);
    if (Number.isFinite(raw) && raw >= 1) return Math.round(raw);
    return 10800;
  }

  function listGuestSessionsByTable(
    tableCode,
    { includeExpired = false, nowIso = new Date().toISOString() } = {}
  ) {
    const code = String(tableCode || '').trim();
    if (includeExpired) {
      return allStmt(
        'SELECT * FROM table_guest_sessions WHERE table_code = ? ORDER BY id ASC',
        code
      );
    }
    const normNow = normalizeIsoTimestamp(nowIso, new Date().toISOString());
    const nowMs = Date.parse(normNow);
    return allStmt(
      'SELECT * FROM table_guest_sessions WHERE table_code = ? AND revoked_at IS NULL ORDER BY id ASC',
      code
    ).filter((r) => isGuestRowActiveAt(r, nowMs));
  }

  function listActiveGuestSessions(nowIso = new Date().toISOString()) {
    const normNow = normalizeIsoTimestamp(nowIso, new Date().toISOString());
    const nowMs = Date.parse(normNow);
    return allStmt(
      'SELECT * FROM table_guest_sessions WHERE revoked_at IS NULL ORDER BY id ASC'
    ).filter((r) => isGuestRowActiveAt(r, nowMs));
  }

  function getGuestSessionByTokenHash(
    tokenHash,
    { includeExpired = false, nowIso = new Date().toISOString() } = {}
  ) {
    if (!tokenHash) return null;
    const row = normRow(
      getStmt('SELECT * FROM table_guest_sessions WHERE guest_token_hash = ?', String(tokenHash))
    );
    if (!row) return null;
    if (!includeExpired) {
      const normNow = normalizeIsoTimestamp(nowIso, new Date().toISOString());
      const nowMs = Date.parse(normNow);
      if (!isGuestRowActiveAt(row, nowMs)) return null;
    }
    return row;
  }

  function insertGuestSession(data, nowIso = new Date().toISOString()) {
    const normNow = normalizeIsoTimestamp(nowIso, new Date().toISOString());
    const createdAt = normalizeIsoTimestamp(data.created_at, normNow);
    const ttlSec =
      Number.isFinite(Number(data.ttl_sec)) && Number(data.ttl_sec) > 0
        ? Math.round(Number(data.ttl_sec))
        : getGuestSessionTtlSec();
    const createdMs = Date.parse(createdAt);
    const defaultExpiresAt = new Date(
      (Number.isFinite(createdMs) ? createdMs : Date.now()) + ttlSec * 1000
    ).toISOString();
    const expiresAt = normalizeIsoTimestamp(data.expires_at, defaultExpiresAt);
    const qrKid = data.qr_kid !== undefined && data.qr_kid !== null ? Number(data.qr_kid) : null;
    const lastSeenAt = normalizeIsoTimestamp(data.last_seen_at, createdAt);
    const revokedAt = normalizeIsoTimestamp(data.revoked_at, null);
    const info = runStmt(
      'INSERT INTO table_guest_sessions (table_code, order_id, party_size, guest_token_hash, guest_name, role, created_at, expires_at, revoked_at, qr_kid, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      String(data.table_code || '').trim(),
      data.order_id ?? null,
      Math.max(1, Math.min(30, Math.round(Number(data.party_size) || 1))),
      String(data.guest_token_hash),
      String(data.guest_name || 'Khách').trim().slice(0, 32),
      data.role === 'host' ? 'host' : 'member',
      createdAt,
      expiresAt,
      revokedAt,
      qrKid,
      lastSeenAt
    );
    return normRow(getStmt('SELECT * FROM table_guest_sessions WHERE id = ?', Number(info.lastInsertRowid)));
  }

  function revokeGuestSession(idOrTokenHash, nowIso = new Date().toISOString()) {
    if (idOrTokenHash === null || idOrTokenHash === undefined || idOrTokenHash === '') return false;
    const normNow = normalizeIsoTimestamp(nowIso, new Date().toISOString());
    const isNumericId =
      typeof idOrTokenHash === 'number' || /^\d+$/.test(String(idOrTokenHash).trim());
    const info = isNumericId
      ? runStmt(
          'UPDATE table_guest_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL',
          normNow,
          Number(idOrTokenHash)
        )
      : runStmt(
          'UPDATE table_guest_sessions SET revoked_at = ? WHERE guest_token_hash = ? AND revoked_at IS NULL',
          normNow,
          String(idOrTokenHash)
        );
    return Number(info.changes) > 0;
  }

  function revokeExpiredGuestSessions(nowIso = new Date().toISOString()) {
    return tx(() => {
      const normNow = normalizeIsoTimestamp(nowIso, new Date().toISOString());
      const nowMs = Date.parse(normNow);
      const candidates = allStmt(
        'SELECT * FROM table_guest_sessions WHERE revoked_at IS NULL ORDER BY id ASC'
      );
      const expired = candidates.filter((r) => isGuestRowExpiredAt(r, nowMs));
      if (expired.length === 0) {
        return { count: 0, sessions: [] };
      }
      for (const r of expired) {
        runStmt(
          'UPDATE table_guest_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL',
          normNow,
          Number(r.id)
        );
      }
      return {
        count: expired.length,
        sessions: expired.map((r) => ({ ...r, revoked_at: normNow })),
      };
    });
  }

  function touchGuestSession(idOrTokenHash, nowIso = new Date().toISOString()) {
    if (idOrTokenHash === null || idOrTokenHash === undefined || idOrTokenHash === '') return null;
    const normNow = normalizeIsoTimestamp(nowIso, new Date().toISOString());
    const nowMs = Date.parse(normNow);
    const isNumericId =
      typeof idOrTokenHash === 'number' || /^\d+$/.test(String(idOrTokenHash).trim());
    const row = isNumericId
      ? normRow(getStmt('SELECT * FROM table_guest_sessions WHERE id = ?', Number(idOrTokenHash)))
      : normRow(getStmt('SELECT * FROM table_guest_sessions WHERE guest_token_hash = ?', String(idOrTokenHash)));
    if (!row || !isGuestRowActiveAt(row, nowMs)) {
      return null;
    }
    // SECURITY INVARIANT: updates last_seen_at ONLY — NEVER extends expires_at (3h hard cap)!
    runStmt(
      'UPDATE table_guest_sessions SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL',
      normNow,
      Number(row.id)
    );
    return normRow(getStmt('SELECT * FROM table_guest_sessions WHERE id = ?', Number(row.id)));
  }

  function verifyGuestSession(tokenHash, { nowIso = new Date().toISOString(), touch = false } = {}) {
    const normNow = normalizeIsoTimestamp(nowIso, new Date().toISOString());
    const row = getGuestSessionByTokenHash(tokenHash, { includeExpired: true, nowIso: normNow });
    if (!row) {
      return { ok: false, code: 'GUEST_SESSION_NOT_FOUND', session: null, remaining_sec: 0 };
    }
    if (row.revoked_at) {
      return { ok: false, code: 'GUEST_SESSION_REVOKED', session: row, remaining_sec: 0 };
    }
    const nowMs = Date.parse(normNow);
    const expMs = row.expires_at ? Date.parse(row.expires_at) : NaN;
    if (!Number.isFinite(expMs) || expMs <= nowMs) {
      return { ok: false, code: 'GUEST_SESSION_EXPIRED', session: row, remaining_sec: 0 };
    }
    let session = row;
    if (touch) {
      const touched = touchGuestSession(row.id, normNow);
      if (touched) session = touched;
    }
    const remaining_sec =
      Number.isFinite(expMs) && Number.isFinite(nowMs)
        ? Math.max(0, Math.floor((expMs - nowMs) / 1000))
        : 0;
    return { ok: true, code: 'OK', session, remaining_sec };
  }

  const extendOrVerifyGuestSession = verifyGuestSession;

  function updateGroupPartySize(tableCode, partySize) {
    const n = Math.max(1, Math.min(30, Math.round(Number(partySize) || 1)));
    runStmt('UPDATE table_guest_sessions SET party_size = ? WHERE table_code = ?', n, String(tableCode || '').trim());
    return listGuestSessionsByTable(tableCode);
  }

  function linkGuestSessionsToOrder(tableCode, orderId) {
    runStmt(
      'UPDATE table_guest_sessions SET order_id = ? WHERE table_code = ? AND order_id IS NULL',
      Number(orderId),
      String(tableCode || '').trim()
    );
  }

  function purgeGroupSessionsForOrder(orderId, tableCode = null) {
    if (orderId !== null && orderId !== undefined) {
      runStmt('UPDATE order_items SET guest_session_id = NULL, guest_label = NULL WHERE order_id = ?', Number(orderId));
      runStmt('DELETE FROM table_guest_sessions WHERE order_id = ?', Number(orderId));
    }
    if (tableCode) {
      runStmt('DELETE FROM table_guest_sessions WHERE table_code = ?', String(tableCode).trim());
    }
  }

  // --- Multi-Language Local AI Translation Cache (i18n_translations) ---
  function getTranslation(cacheKey) {
    if (!cacheKey) return null;
    return normRow(getStmt('SELECT * FROM i18n_translations WHERE cache_key = ?', String(cacheKey)));
  }

  function getTranslationsBulk(cacheKeys = []) {
    const out = {};
    if (!Array.isArray(cacheKeys) || cacheKeys.length === 0) return out;
    const keys = cacheKeys.map((k) => String(k || '')).filter(Boolean);
    if (keys.length === 0) return out;
    const rows = chunkedInQuery(keys, 500, (chunk, ph) =>
      allStmt(`SELECT * FROM i18n_translations WHERE cache_key IN (${ph})`, ...chunk)
    );
    for (const r of rows) {
      out[r.cache_key] = r;
    }
    return out;
  }

  function upsertTranslation(entry, nowIso = new Date().toISOString()) {
    if (!entry || !entry.cache_key || String(entry.cache_key).trim() === '') {
      throw new Error('i18n_translations entry requires non-empty cache_key');
    }
    const cacheKey = String(entry.cache_key).trim();
    const srcLang = String(entry.src_lang || 'vi').trim().toLowerCase();
    const tgtLang = String(entry.tgt_lang || 'en').trim().toLowerCase();
    const sourceText = String(entry.source_text ?? '');
    const translatedText = String(entry.translated_text ?? '');
    const context = String(entry.context || 'general').trim() || 'general';
    const engine = String(entry.engine || 'local-lexicon').trim() || 'local-lexicon';
    const glossaryVer = String(entry.glossary_ver || 'v1').trim() || 'v1';
    const updatedAt = entry.updated_at || nowIso;

    runStmt(
      `INSERT INTO i18n_translations (cache_key, src_lang, tgt_lang, source_text, translated_text, context, engine, glossary_ver, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         src_lang = excluded.src_lang,
         tgt_lang = excluded.tgt_lang,
         source_text = excluded.source_text,
         translated_text = excluded.translated_text,
         context = excluded.context,
         engine = excluded.engine,
         glossary_ver = excluded.glossary_ver,
         updated_at = excluded.updated_at`,
      cacheKey,
      srcLang,
      tgtLang,
      sourceText,
      translatedText,
      context,
      engine,
      glossaryVer,
      updatedAt
    );
    return getTranslation(cacheKey);
  }

  function listTranslations({ tgtLang = '', srcLang = '', context = '', engine = '', limit = 500 } = {}) {
    const safeLimit = Math.min(2000, Math.max(1, Math.round(Number(limit) || 500)));
    const where = [];
    const params = [];
    if (tgtLang) {
      where.push('tgt_lang = ?');
      params.push(String(tgtLang).trim().toLowerCase());
    }
    if (srcLang) {
      where.push('src_lang = ?');
      params.push(String(srcLang).trim().toLowerCase());
    }
    if (context) {
      where.push('context = ?');
      params.push(String(context).trim());
    }
    if (engine) {
      where.push('engine = ?');
      params.push(String(engine).trim());
    }
    const sql =
      'SELECT * FROM i18n_translations' +
      (where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '') +
      ' ORDER BY updated_at DESC, cache_key ASC LIMIT ?';
    params.push(safeLimit);
    return allStmt(sql, ...params);
  }

  function getTranslationStats() {
    const totalRow = getStmt('SELECT COUNT(*) AS total, MAX(updated_at) AS last_updated_at FROM i18n_translations');
    const byLangRows = allStmt('SELECT tgt_lang, COUNT(*) AS c FROM i18n_translations GROUP BY tgt_lang');
    const byEngineRows = allStmt('SELECT engine, COUNT(*) AS c FROM i18n_translations GROUP BY engine');
    const byContextRows = allStmt('SELECT context, COUNT(*) AS c FROM i18n_translations GROUP BY context');
    const byLang = {};
    const byEngine = {};
    const byContext = {};
    for (const r of byLangRows) byLang[r.tgt_lang] = Number(r.c) || 0;
    for (const r of byEngineRows) byEngine[r.engine] = Number(r.c) || 0;
    for (const r of byContextRows) byContext[r.context] = Number(r.c) || 0;
    return {
      total: Number(totalRow?.total) || 0,
      byLang,
      byEngine,
      byContext,
      lastUpdatedAt: totalRow?.last_updated_at || null,
    };
  }

  // --- QR Key Ring Metadata (STRICTLY NON-SECRET — ZERO private keys / server_pepper!) ---
  function normalizeQrKeyMetaInput(entry, nowIso) {
    const kid = Math.floor(Number(entry?.kid));
    if (!Number.isFinite(kid) || kid < 1) {
      throw new RangeError('qr_key_ring entry requires positive integer kid');
    }
    const purpose = String(entry?.purpose || '').trim();
    if (purpose !== 'table_qr' && purpose !== 'employee_badge') {
      throw new RangeError(`Invalid qr_key_ring purpose: "${purpose}"`);
    }
    const status = String(entry?.status || '').trim();
    if (status !== 'active' && status !== 'grace' && status !== 'revoked') {
      throw new RangeError(`Invalid qr_key_ring status: "${status}"`);
    }
    return {
      kid,
      purpose,
      status,
      created_at: entry.created_at ? String(entry.created_at) : nowIso,
      grace_until: entry.grace_until ? String(entry.grace_until) : null,
      revoked_at: entry.revoked_at ? String(entry.revoked_at) : null,
    };
  }

  function upsertQrKeyMeta(entry, nowIso = new Date().toISOString()) {
    const clean = normalizeQrKeyMetaInput(entry, nowIso);
    runStmt(
      `INSERT INTO qr_key_ring (kid, purpose, status, created_at, grace_until, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(kid) DO UPDATE SET
         purpose = excluded.purpose,
         status = excluded.status,
         created_at = excluded.created_at,
         grace_until = excluded.grace_until,
         revoked_at = excluded.revoked_at`,
      clean.kid,
      clean.purpose,
      clean.status,
      clean.created_at,
      clean.grace_until,
      clean.revoked_at
    );
    return getQrKeyMeta(clean.kid);
  }

  function getQrKeyMeta(kid) {
    const id = Math.floor(Number(kid));
    if (!Number.isFinite(id) || id < 1) return null;
    return normRow(getStmt('SELECT kid, purpose, status, created_at, grace_until, revoked_at FROM qr_key_ring WHERE kid = ?', id));
  }

  function listQrKeyMeta({ purpose = '', status = '' } = {}) {
    const where = [];
    const params = [];
    if (purpose) {
      where.push('purpose = ?');
      params.push(String(purpose).trim());
    }
    if (status) {
      where.push('status = ?');
      params.push(String(status).trim());
    }
    const sql =
      'SELECT kid, purpose, status, created_at, grace_until, revoked_at FROM qr_key_ring' +
      (where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '') +
      ' ORDER BY kid DESC';
    return allStmt(sql, ...params);
  }

  function syncQrKeyRing(entries = [], { replace = true, nowIso = new Date().toISOString() } = {}) {
    return tx(() => {
      const normalized = (Array.isArray(entries) ? entries : []).map((e) => normalizeQrKeyMetaInput(e, nowIso));
      if (replace) {
        if (normalized.length === 0) {
          runStmt('DELETE FROM qr_key_ring');
        } else {
          const keepKids = new Set(normalized.map((e) => e.kid));
          const existing = allStmt('SELECT kid FROM qr_key_ring');
          for (const row of existing) {
            if (!keepKids.has(Number(row.kid))) {
              runStmt('DELETE FROM qr_key_ring WHERE kid = ?', Number(row.kid));
            }
          }
        }
      }
      for (const item of normalized) {
        upsertQrKeyMeta(item, nowIso);
      }
      return listQrKeyMeta();
    });
  }

  // --- Pay-at-Table QR Payments ---
  function listQrPayments({ order_id = null, status = '', limit = 200 } = {}) {
    const safeLimit = Math.min(500, Math.max(1, Math.round(Number(limit) || 200)));
    if (order_id !== null && order_id !== undefined) {
      return allStmt(
        'SELECT * FROM qr_payments WHERE order_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
        Number(order_id),
        safeLimit
      );
    }
    if (status && status !== 'all') {
      return allStmt(
        'SELECT * FROM qr_payments WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT ?',
        String(status),
        safeLimit
      );
    }
    return allStmt('SELECT * FROM qr_payments ORDER BY created_at DESC, id DESC LIMIT ?', safeLimit);
  }

  function getQrPaymentById(id) {
    return normRow(getStmt('SELECT * FROM qr_payments WHERE id = ?', Number(id)));
  }

  function getQrPaymentByRef(ref) {
    const r = String(ref || '').trim().toUpperCase();
    if (!r) return null;
    return normRow(getStmt('SELECT * FROM qr_payments WHERE upper(transfer_ref) = ?', r));
  }

  function insertQrPayment(data, nowIso = new Date().toISOString()) {
    const itemIdsJson = typeof data.item_ids_json === 'string'
      ? data.item_ids_json
      : JSON.stringify(Array.isArray(data.item_ids) ? data.item_ids : []);
    const info = runStmt(
      'INSERT INTO qr_payments (order_id, order_code, table_code, split_mode, part_label, amount, transfer_ref, item_ids_json, status, source, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      Number(data.order_id),
      String(data.order_code || ''),
      String(data.table_code || ''),
      String(data.split_mode || 'full'),
      String(data.part_label || ''),
      Math.max(1, Math.round(Number(data.amount) || 0)),
      String(data.transfer_ref).trim().toUpperCase(),
      itemIdsJson,
      String(data.status || 'pending_verify'),
      String(data.source || 'guest_claim'),
      String(data.note || '').trim(),
      data.created_at || nowIso
    );
    return getQrPaymentById(Number(info.lastInsertRowid));
  }

  function updateQrPayment(id, patch) {
    const existing = getQrPaymentById(id);
    if (!existing) return null;
    const allowed = ['status', 'note', 'verified_at', 'verified_by_id', 'verified_by_name', 'source'];
    const sets = [];
    const vals = [];
    for (const col of allowed) {
      if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
        sets.push(`${col} = ?`);
        vals.push(patch[col]);
      }
    }
    if (!sets.length) return existing;
    vals.push(Number(id));
    runStmt(`UPDATE qr_payments SET ${sets.join(', ')} WHERE id = ?`, ...vals);
    return getQrPaymentById(id);
  }

  // --- Initial Seeding ---
  tx(() => {
    const nowIso = (seedNow instanceof Date ? seedNow : new Date(seedNow || Date.now())).toISOString();
    const settingStmt = rawDb.prepare(
      'INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)'
    );
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
      settingStmt.run(k, v, nowIso);
    }

    const stCount = getStmt('SELECT COUNT(*) AS c FROM kitchen_stations');
    if (!stCount || Number(stCount.c) === 0) {
      for (const st of SEED_KITCHEN_STATIONS) {
        insertKitchenStation(st);
      }
    }

    const tblCount = getStmt('SELECT COUNT(*) AS c FROM tables');
    if (!tblCount || Number(tblCount.c) === 0) {
      const tStmt = rawDb.prepare(
        "INSERT INTO tables (code, name, zone, seats, status, guest_count, active_order_id, active_reservation_id, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 'empty', 0, NULL, NULL, ?, ?, ?)"
      );
      for (let i = 0; i < SEED_TABLES.length; i++) {
        const t = SEED_TABLES[i];
        tStmt.run(t.code, t.name, t.zone, t.seats, t.sort_order, nowIso, nowIso);
      }
    }

    const menuCount = getStmt('SELECT COUNT(*) AS c FROM menu_items');
    if (!menuCount || Number(menuCount.c) === 0) {
      const mStmt = rawDb.prepare(
        'INSERT INTO menu_items (id, name, tab, cat, portion, price, cost_price, description, image_key, image_url, allergens, station_id, is_cutout, available, active, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      for (let i = 0; i < SEED_MENU_ITEMS.length; i++) {
        const m = SEED_MENU_ITEMS[i];
        mStmt.run(
          m.id,
          m.name,
          m.tab,
          m.cat,
          m.portion,
          m.price,
          m.cost_price ?? defaultDishCostPrice(m.price),
          m.description,
          m.image_key,
          m.image_url ?? null,
          JSON.stringify(normalizeAllergens(m.allergens || SEED_DISH_ALLERGENS[m.id] || [])),
          m.station_id || inferDishStationId(m),
          m.is_cutout,
          m.available,
          m.active,
          m.sort_order,
          nowIso,
          nowIso
        );
      }
    } else {
      const migratedRow = getStmt("SELECT value FROM settings WHERE key = 'menu_seed_bia_ruou_v1'");
      if (!migratedRow || migratedRow.value !== '1') {
        const mIns = rawDb.prepare(
          'INSERT OR IGNORE INTO menu_items (id, name, tab, cat, portion, price, cost_price, description, image_key, image_url, allergens, station_id, is_cutout, available, active, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        for (let i = 0; i < SEED_MENU_ITEMS.length; i++) {
          const m = SEED_MENU_ITEMS[i];
          if (m.tab !== 'Bia & Rượu') continue;
          mIns.run(
            m.id,
            m.name,
            m.tab,
            m.cat,
            m.portion,
            m.price,
            m.cost_price ?? defaultDishCostPrice(m.price),
            m.description,
            m.image_key,
            m.image_url ?? null,
            JSON.stringify(normalizeAllergens(m.allergens || SEED_DISH_ALLERGENS[m.id] || [])),
            m.station_id || inferDishStationId(m),
            m.is_cutout,
            m.available,
            m.active,
            m.sort_order,
            nowIso,
            nowIso
          );
        }
        rawDb.prepare(
          "INSERT INTO settings (key, value, updated_at) VALUES ('menu_seed_bia_ruou_v1', '1', ?) ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at"
        ).run(nowIso);
      }
    }

    const invCount = getStmt('SELECT COUNT(*) AS c FROM invoices');
    if (!invCount || Number(invCount.c) === 0) {
      const historical = buildHistoricalSeed(seedNow || new Date());
      for (let i = 0; i < historical.length; i++) {
        insertInvoiceWithItems(historical[i].invoice, historical[i].items);
      }
    }

    const ingCount = getStmt('SELECT COUNT(*) AS c FROM ingredients');
    if (!ingCount || Number(ingCount.c) === 0) {
      const seededIds = [];
      for (let i = 0; i < SEED_INGREDIENTS.length; i++) {
        const created = insertIngredient(SEED_INGREDIENTS[i], nowIso);
        seededIds.push(created.id);
      }
      const nowMs = Date.parse(nowIso);
      const seedLogs = [
        { ingredient_id: seededIds[0], delta_qty: 6, reason: 'import', note: 'Nhập hàng đầu ngày', created_at: new Date(nowMs - 6 * 3600000).toISOString() },
        { ingredient_id: seededIds[0], delta_qty: -3.5, reason: 'usage', note: 'Xuất bếp ca trưa', created_at: new Date(nowMs - 2 * 3600000).toISOString() },
        { ingredient_id: seededIds[1], delta_qty: -4, reason: 'usage', note: 'Xuất bếp quầy phở', created_at: new Date(nowMs - 3 * 3600000).toISOString() },
        { ingredient_id: seededIds[8], delta_qty: -0.5, reason: 'waste', note: 'Hao hụt phân loại', created_at: new Date(nowMs - 1 * 3600000).toISOString() },
      ];
      for (const lg of seedLogs) {
        if (lg.ingredient_id) insertInventoryLog(lg, lg.created_at);
      }
    }

    const recCount = getStmt('SELECT COUNT(*) AS c FROM dish_recipes');
    if (!recCount || Number(recCount.c) === 0) {
      const ingByName = new Map(allStmt('SELECT id, name FROM ingredients').map((x) => [x.name, x.id]));
      const dishIds = new Set(allStmt('SELECT id FROM menu_items').map((x) => x.id));
      const rIns = rawDb.prepare(
        'INSERT OR IGNORE INTO dish_recipes (dish_id, ingredient_id, qty_per_portion) VALUES (?, ?, ?)'
      );
      for (const [dId, lines] of Object.entries(SEED_RECIPES)) {
        if (!dishIds.has(dId)) continue;
        for (const ln of lines) {
          const iId = ingByName.get(ln.ingredient);
          if (iId) rIns.run(dId, iId, ln.qty);
        }
      }
    }

    const staffCount = getStmt('SELECT COUNT(*) AS c FROM staff');
    if (!staffCount || Number(staffCount.c) === 0) {
      for (const s of SEED_STAFF) insertStaff(s, nowIso);
    } else {
      const ownerRow = getStmt("SELECT id FROM staff WHERE role = 'owner' LIMIT 1");
      if (!ownerRow) {
        const nv00Seed = SEED_STAFF.find((s) => s.role === 'owner');
        if (nv00Seed) {
          const codeTaken = getStmt('SELECT id FROM staff WHERE upper(staff_code) = ?', nv00Seed.staff_code);
          insertStaff(
            {
              ...nv00Seed,
              staff_code: codeTaken ? nextStaffCode() : nv00Seed.staff_code,
            },
            nowIso
          );
        }
      }
    }

    const rpCount = getStmt('SELECT COUNT(*) AS c FROM role_permissions');
    if (!rpCount || Number(rpCount.c) === 0) {
      const defaults = security.DEFAULT_ROLE_PERMISSIONS || {};
      const roles = security.CONFIGURABLE_ROLES || ['manager', 'cashier', 'chef', 'kitchen', 'hall'];
      for (const r of roles) {
        setRolePermissions(r, defaults[r] || [], { updated_by_name: 'system', nowIso });
      }
    }

    const custCount = getStmt('SELECT COUNT(*) AS c FROM customers');
    if (!custCount || Number(custCount.c) === 0) {
      for (const c of SEED_CUSTOMERS) insertCustomer(c, nowIso);
    }

    const promoCount = getStmt('SELECT COUNT(*) AS c FROM promotions');
    if (!promoCount || Number(promoCount.c) === 0) {
      for (const p of SEED_PROMOTIONS) insertPromotion(p, nowIso);
    }

    const shiftCount = getStmt('SELECT COUNT(*) AS c FROM shifts');
    if (!shiftCount || Number(shiftCount.c) === 0) {
      const initShifts = buildInitialShifts(seedNow || new Date());
      for (const sh of initShifts) insertShift(sh);
    }

    const auditCount = getStmt('SELECT COUNT(*) AS c FROM audit_logs');
    if (!auditCount || Number(auditCount.c) === 0) {
      const initLogs = buildInitialAuditLogs(seedNow || new Date());
      for (const al of initLogs) insertAuditLog(al, al.created_at);
    }

    const attCount = getStmt('SELECT COUNT(*) AS c FROM attendance_logs');
    if (!attCount || Number(attCount.c) === 0) {
      const allStaff = listStaff().items;
      const initAtt = buildInitialAttendance(allStaff, seedNow || new Date());
      for (const a of initAtt) insertAttendance(a, a.created_at);
    }
  });

  function ping() {
    const r = getStmt('SELECT 1 AS ok');
    return Boolean(r && Number(r.ok) === 1);
  }

  function runIntegrityCheck() {
    const checked_at = new Date().toISOString();
    const verRow = getStmt('SELECT sqlite_version() AS v');
    const sqlite_version = verRow ? String(verRow.v) : 'unknown';
    const icRows = allStmt('PRAGMA integrity_check');
    const integrity_messages = icRows.map((r) => String(r.integrity_check ?? Object.values(r)[0] ?? ''));
    const integrity = integrity_messages.length === 1 && integrity_messages[0].toLowerCase() === 'ok'
      ? 'ok'
      : integrity_messages[0] || 'error';
    const fkRows = allStmt('PRAGMA foreign_key_check');
    const foreign_key_issues = fkRows.map((r) => ({
      table: r.table,
      rowid: r.rowid,
      parent: r.parent,
      fkid: r.fkid,
    }));
    let db_size_bytes = 0;
    let wal_size_bytes = 0;
    if (dbPath && dbPath !== ':memory:') {
      try {
        if (fs.existsSync(dbPath)) db_size_bytes = fs.statSync(dbPath).size;
      } catch (_) {}
      try {
        const walPath = `${dbPath}-wal`;
        if (fs.existsSync(walPath)) wal_size_bytes = fs.statSync(walPath).size;
      } catch (_) {}
    }
    return {
      ok: integrity === 'ok' && foreign_key_issues.length === 0,
      storage: 'sqlite',
      sqlite_version,
      integrity,
      integrity_messages,
      foreign_key_issues,
      db_size_bytes,
      wal_size_bytes,
      checked_at,
    };
  }

  function pruneExpiredIdempotencyKeys(nowIso = new Date().toISOString()) {
    try {
      const info = runStmt('DELETE FROM idempotency_keys WHERE expires_at <= ?', String(nowIso));
      return Number(info.changes) || 0;
    } catch (_) {
      return 0;
    }
  }

  function getIdempotencyKey(key) {
    if (!key) return null;
    const nowIso = new Date().toISOString();
    const row = getStmt(
      'SELECT * FROM idempotency_keys WHERE key = ? AND expires_at > ?',
      String(key),
      nowIso
    );
    return normRow(row);
  }

  function saveIdempotencyKey({ key, method, path: reqPath, request_hash, status_code, response_json, created_at, expires_at }) {
    const nowIso = created_at || new Date().toISOString();
    const expIso = expires_at || new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    runStmt(
      'INSERT OR REPLACE INTO idempotency_keys (key, method, path, request_hash, status_code, response_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      String(key),
      String(method).toUpperCase(),
      String(reqPath),
      String(request_hash),
      Math.round(Number(status_code) || 200),
      typeof response_json === 'string' ? response_json : JSON.stringify(response_json),
      nowIso,
      expIso
    );
  }

  const BACKUP_TABLE_MAP = [
    ['tables', 'tables'],
    ['kitchen_stations', 'kitchen_stations'],
    ['menu_items', 'menu_items'],
    ['ingredients', 'ingredients'],
    ['dish_recipes', 'dish_recipes'],
    ['inventory_logs', 'inventory_logs'],
    ['staff', 'staff'],
    ['role_permissions', 'role_permissions'],
    ['attendance_logs', 'attendance_logs'],
    ['customers', 'customers'],
    ['promotions', 'promotions'],
    ['shifts', 'shifts'],
    ['cash_movements', 'cash_movements'],
    ['drawer_events', 'drawer_events'],
    ['reservations', 'reservations'],
    ['orders', 'orders'],
    ['order_items', 'order_items'],
    ['invoices', 'invoices'],
    ['invoice_items', 'invoice_items'],
    ['invoice_adjustments', 'invoice_adjustments'],
    ['qr_payments', 'qr_payments'],
    ['alerts', 'service_alerts'],
    ['modifier_overrides', 'modifier_overrides'],
    ['table_guest_sessions', 'table_guest_sessions'],
    ['i18n_translations', 'i18n_translations'],
    ['audit_logs', 'audit_logs'],
  ];

  function exportFullBackup({ includeAuth = false } = {}) {
    const data = {
      settings: getSettings(),
    };
    for (const [exportKey, sqlTable] of BACKUP_TABLE_MAP) {
      const rows = allStmt(`SELECT * FROM ${sqlTable}`);
      if (exportKey === 'staff' && !includeAuth) {
        data[exportKey] = rows.map(({ pin_hash: _ph, pin_salt: _ps, ...rest }) => rest);
      } else if (exportKey === 'table_guest_sessions' && !includeAuth) {
        data[exportKey] = rows.map(({ guest_token_hash: _gth, ...rest }) => rest);
      } else {
        data[exportKey] = rows;
      }
    }
    return data;
  }

  function createSqliteSnapshot(destPath) {
    const safeDest = String(destPath || '').trim();
    if (!safeDest) throw new Error('Snapshot destination path is required');
    fs.mkdirSync(path.dirname(safeDest), { recursive: true });
    if (fs.existsSync(safeDest)) fs.unlinkSync(safeDest);
    const escaped = safeDest.replace(/'/g, "''");
    rawDb.exec(`VACUUM INTO '${escaped}';`);
    return safeDest;
  }

  function restoreFullBackup(data, { nowIso = new Date().toISOString() } = {}) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      const err = new Error('Dữ liệu khôi phục (data) phải là một object hợp lệ');
      err.code = 'INVALID_BACKUP_DATA';
      err.status = 400;
      throw err;
    }
    if (data.settings !== undefined && (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings))) {
      const err = new Error('Trường settings trong bản sao lưu phải là một object hợp lệ');
      err.code = 'INVALID_BACKUP_DATA';
      err.status = 400;
      throw err;
    }
    for (const [exportKey] of BACKUP_TABLE_MAP) {
      if (data[exportKey] === undefined) continue;
      if (!Array.isArray(data[exportKey])) {
        const err = new Error(`Bảng "${exportKey}" trong bản sao lưu phải là một mảng hợp lệ`);
        err.code = 'INVALID_BACKUP_DATA';
        err.status = 400;
        throw err;
      }
      for (let i = 0; i < data[exportKey].length; i++) {
        const rawRow = data[exportKey][i];
        if (!rawRow || typeof rawRow !== 'object' || Array.isArray(rawRow)) {
          const err = new Error(`Dòng ${i} của bảng "${exportKey}" không phải là object hợp lệ`);
          err.code = 'INVALID_BACKUP_DATA';
          err.status = 400;
          throw err;
        }
      }
    }
    if (Array.isArray(data.staff)) {
      const hasActiveOwner = data.staff.some(
        (s) => s && String(s.role || '').toLowerCase() === 'owner' && Number(s.active ?? 1) !== 0
      );
      if (!hasActiveOwner) {
        const err = new Error('Bản sao lưu phải có ít nhất 1 tài khoản Chủ quán (owner) đang hoạt động');
        err.code = 'INVALID_BACKUP_DATA';
        err.status = 400;
        throw err;
      }
    }
    const counts = {};
    // Preserve existing staff auth hashes/salts when backup omits them
    const existingStaffRows = allStmt('SELECT id, staff_code, pin_hash, pin_salt FROM staff');
    const authById = new Map();
    const authByCode = new Map();
    for (const r of existingStaffRows) {
      authById.set(Number(r.id), r);
      if (r.staff_code) authByCode.set(String(r.staff_code).toUpperCase(), r);
    }

    rawDb.exec('PRAGMA foreign_keys = OFF;');
    rawDb.exec('BEGIN IMMEDIATE;');
    try {
      // Allow restoring audit_logs inside this owner-authorized restore transaction only
      rawDb.exec('DROP TRIGGER IF EXISTS trg_audit_no_update;');
      rawDb.exec('DROP TRIGGER IF EXISTS trg_audit_no_delete;');

      if (data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)) {
        runStmt('DELETE FROM settings');
        const mergedSettings = Object.assign({}, DEFAULT_SETTINGS, data.settings);
        const insSet = rawDb.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
        let sCount = 0;
        for (const [k, v] of Object.entries(mergedSettings)) {
          if (v === undefined) continue;
          insSet.run(String(k), String(v ?? ''), nowIso);
          sCount++;
        }
        counts.settings = sCount;
      }

      for (const [exportKey, sqlTable] of BACKUP_TABLE_MAP) {
        if (!Array.isArray(data[exportKey])) continue;
        const tblCols = rawDb.prepare(`PRAGMA table_info('${sqlTable}')`).all().map((c) => c.name);
        if (tblCols.length === 0) continue;
        runStmt(`DELETE FROM ${sqlTable}`);
        const rows = data[exportKey];
        let inserted = 0;
        if (rows.length > 0) {
          const placeholders = tblCols.map(() => '?').join(', ');
          const ins = rawDb.prepare(
            `INSERT INTO ${sqlTable} (${tblCols.join(', ')}) VALUES (${placeholders})`
          );
          for (let i = 0; i < rows.length; i++) {
            const rawRow = rows[i];
            const row = Object.assign({}, rawRow);
            if (exportKey === 'staff') {
              if (!row.pin_hash || !row.pin_salt) {
                const prev =
                  (row.id !== undefined && authById.get(Number(row.id))) ||
                  (row.staff_code && authByCode.get(String(row.staff_code).toUpperCase())) ||
                  null;
                if (prev && prev.pin_hash && prev.pin_salt) {
                  row.pin_hash = prev.pin_hash;
                  row.pin_salt = prev.pin_salt;
                } else {
                  const { hash, salt } = hashPin(String(crypto.randomInt(100000, 1000000)));
                  row.pin_hash = hash;
                  row.pin_salt = salt;
                  row.must_change_pin = 1;
                }
              }
              if (row.badge_version == null) row.badge_version = 1;
              if (row.badge_id !== undefined) {
                row.badge_id = row.badge_id != null ? (String(row.badge_id).trim() || null) : null;
              }
            } else if (exportKey === 'table_guest_sessions') {
              if (!row.guest_token_hash) {
                row.guest_token_hash = crypto.randomBytes(32).toString('hex');
                row.revoked_at = normalizeIsoTimestamp(row.revoked_at, null) || nowIso;
              }
              if (row.created_at) {
                row.created_at = normalizeIsoTimestamp(row.created_at, row.created_at);
              }
              const normExp = normalizeIsoTimestamp(row.expires_at, null);
              row.expires_at = normExp || computeFallbackGuestExpiresAt(row.created_at);
              row.revoked_at = normalizeIsoTimestamp(row.revoked_at, null);
              row.last_seen_at = normalizeIsoTimestamp(row.last_seen_at, row.created_at || null);
            } else if (exportKey === 'i18n_translations') {
              if (row.context == null || row.context === '') row.context = 'general';
              if (row.glossary_ver == null || row.glossary_ver === '') row.glossary_ver = 'v1';
              if (row.updated_at == null || row.updated_at === '') row.updated_at = nowIso;
            }
            const vals = tblCols.map((col) => {
              const v = row[col];
              if (v === undefined) return null;
              if (typeof v === 'boolean') return v ? 1 : 0;
              if (v !== null && typeof v === 'object') return JSON.stringify(v);
              return v;
            });
            ins.run(...vals);
            inserted++;
          }
        }
        counts[exportKey] = inserted;
      }

      rawDb.exec(`
        CREATE TRIGGER IF NOT EXISTS trg_audit_no_update BEFORE UPDATE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;
        CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete BEFORE DELETE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;
      `);
      rawDb.exec('COMMIT;');
    } catch (err) {
      try { rawDb.exec('ROLLBACK;'); } catch (_) {}
      try {
        rawDb.exec(`
          CREATE TRIGGER IF NOT EXISTS trg_audit_no_update BEFORE UPDATE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;
          CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete BEFORE DELETE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;
        `);
      } catch (_) {}
      throw err;
    } finally {
      rawDb.exec('PRAGMA foreign_keys = ON;');
    }
    return counts;
  }

  function close() {
    try {
      rawDb.exec('PRAGMA wal_checkpoint(PASSIVE);');
    } catch (_) {}
    try {
      rawDb.close();
    } catch (_) {}
  }

  return {
    engine: 'sqlite',
    dbPath,
    rawDb,
    tx,
    close,
    getSettings,
    updateSettings,
    listTablesRaw,
    getTableById,
    findTableByCode,
    getTablesWithSummary,
    getTableSummaryById,
    insertTable,
    updateTable,
    deleteTable,
    listMenuItems,
    getMenuItemById,
    insertMenuItem,
    updateMenuItem,
    resetAllMenuStock,
    softDeleteMenuItem,
    nextOrderCode,
    nextInvoiceCode,
    nextReservationCode,
    getOpenOrderByTableId,
    getOpenOrderByReservationId,
    getOrderRaw,
    listOrderItems,
    getHydratedOrder,
    listHydratedOrders,
    insertOrder,
    updateOrder,
    getOrderItemById,
    insertOrderItem,
    updateOrderItem,
    queryOpenOrderItemsForBatch,
    listAlerts,
    getAlertById,
    findPendingAlert,
    insertAlert,
    updateAlert,
    resolveAlertsForTable,
    listReservations,
    getReservationById,
    insertReservation,
    updateReservation,
    insertInvoiceWithItems,
    getHydratedInvoice,
    queryInvoicesForPeriod,
    queryAllInvoicesSummary,
    listInvoicesFiltered,
    listIngredients,
    getIngredientById,
    insertIngredient,
    updateIngredient,
    insertInventoryLog,
    listInventoryLogs,
    listStaff,
    getStaffById,
    getStaffAuthById,
    getStaffAuthByCode,
    listManagerAuthRows,
    nextStaffCode,
    insertStaff,
    updateStaff,
    getRolePermissionsMap,
    setRolePermissions,
    updateStaffCustomPermissions,
    recordStaffLoginFailure,
    resetStaffLoginFailures,
    updateStaffPin,
    deleteStaff,
    issueStaffBadge,
    revokeStaffBadge,
    getStaffBadgeMeta,
    createSession,
    getSessionByTokenHash,
    revokeSession,
    revokeOtherSessionsForStaff,
    revokeAllSessionsForStaff,
    listActiveSessions,
    getSessionByRef,
    revokeSessionByRef,
    revokeAllSessions,
    ping,
    runIntegrityCheck,
    getIdempotencyKey,
    saveIdempotencyKey,
    pruneExpiredIdempotencyKeys,
    exportFullBackup,
    createSqliteSnapshot,
    restoreFullBackup,
    listLiveAttendance,
    getOpenAttendanceForStaff,
    getAttendanceById,
    listAttendance,
    insertAttendance,
    updateAttendance,
    listCustomers,
    getCustomerById,
    insertCustomer,
    updateCustomer,
    deleteCustomer,
    listPromotions,
    getPromotionById,
    findPromotionByCode,
    insertPromotion,
    updatePromotion,
    deletePromotion,
    listShifts,
    getShiftById,
    computeShiftLiveSummary,
    insertShift,
    closeShift,
    insertCashMovement,
    listCashMovements,
    insertDrawerEvent,
    listDrawerEvents,
    insertInvoiceAdjustment,
    listInvoiceAdjustments,
    updateInvoiceAdjustmentFields,
    rotateTableQrVersion,
    rotateAllTablesQrVersion,
    listModifierOverrides,
    upsertModifierOverride,
    listAllRecipeRows,
    listRecipesForDish,
    replaceDishRecipe,
    insertAuditLog,
    listAuditLogs,
    listKitchenStations,
    getKitchenStationById,
    insertKitchenStation,
    updateKitchenStation,
    deleteKitchenStation,
    assignDishesToStation,
    listGuestSessionsByTable,
    listActiveGuestSessions,
    getGuestSessionByTokenHash,
    insertGuestSession,
    revokeGuestSession,
    revokeExpiredGuestSessions,
    touchGuestSession,
    verifyGuestSession,
    extendOrVerifyGuestSession,
    updateGroupPartySize,
    linkGuestSessionsToOrder,
    purgeGroupSessionsForOrder,
    getTranslation,
    getTranslationsBulk,
    upsertTranslation,
    listTranslations,
    getTranslationStats,
    upsertQrKeyMeta,
    getQrKeyMeta,
    listQrKeyMeta,
    syncQrKeyRing,
    listQrPayments,
    getQrPaymentById,
    getQrPaymentByRef,
    insertQrPayment,
    updateQrPayment,
  };
}

/* ==========================================================================
   Engine 2: JsonFallbackStore (Pure-JS Atomic Relational Store)
   ========================================================================== */
function createJsonFallbackStore(dbPath, seedNow) {
  const jsonPath = dbPath === ':memory:' ? null : `${dbPath}.json`;

  function emptyState() {
    return {
      seq: {
        tables: 0,
        reservations: 0,
        orders: 0,
        order_items: 0,
        service_alerts: 0,
        invoices: 0,
        invoice_items: 0,
        ingredients: 0,
        inventory_logs: 0,
        staff: 0,
        customers: 0,
        promotions: 0,
        shifts: 0,
        dish_recipes: 0,
        audit_logs: 0,
        attendance_logs: 0,
        cash_movements: 0,
        drawer_events: 0,
        invoice_adjustments: 0,
        table_guest_sessions: 0,
        qr_payments: 0,
      },
      settings: {},
      tables: [],
      menu_items: [],
      reservations: [],
      orders: [],
      order_items: [],
      service_alerts: [],
      invoices: [],
      invoice_items: [],
      ingredients: [],
      inventory_logs: [],
      staff: [],
      staff_sessions: [],
      attendance_logs: [],
      customers: [],
      promotions: [],
      shifts: [],
      cash_movements: [],
      drawer_events: [],
      invoice_adjustments: [],
      kitchen_stations: [],
      table_guest_sessions: [],
      qr_payments: [],
      role_permissions: [],
      modifier_overrides: [],
      dish_recipes: [],
      audit_logs: [],
      idempotency_keys: [],
      i18n_translations: [],
      qr_key_ring: [],
    };
  }

  let state = emptyState();
  if (jsonPath && fs.existsSync(jsonPath)) {
    let parsed;
    try {
      const rawText = fs.readFileSync(jsonPath, 'utf8');
      parsed = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('JSON database root must be an object');
      }
    } catch (parseErr) {
      const backupPath = `${jsonPath}.corrupt-${Date.now()}`;
      try {
        fs.copyFileSync(jsonPath, backupPath);
      } catch (_) {}
      const msg = `[Hương Việt][DB] File JSON DB bị hỏng (${jsonPath}), đã sao lưu tới ${backupPath} và từ chối ghi đè tự động: ${parseErr && parseErr.message ? parseErr.message : parseErr}`;
      console.error(msg);
      throw new Error(msg);
    }
    const base = emptyState();
    state = Object.assign(base, parsed);
    state.seq = Object.assign(emptyState().seq, parsed.seq || {});
    if (Array.isArray(state.tables)) {
      state.tables = state.tables.map((t) =>
        t ? Object.assign({}, t, { qr_token_version: t.qr_token_version || 1 }) : t
      );
    }
    if (Array.isArray(state.invoices)) {
      state.invoices = state.invoices.map((inv) =>
        inv
          ? Object.assign({}, inv, {
              status: inv.status || 'paid',
              adjusted_total: inv.adjusted_total ?? null,
              refunded_total: inv.refunded_total ?? 0,
            })
          : inv
      );
    }
    if (Array.isArray(state.shifts)) {
      state.shifts = state.shifts.map((sh) =>
        sh
          ? Object.assign({}, sh, {
              opening_denominations_json: sh.opening_denominations_json || '{}',
              closing_denominations_json: sh.closing_denominations_json || '{}',
            })
          : sh
      );
    }
    if (Array.isArray(state.menu_items)) {
      state.menu_items = state.menu_items.map((m) =>
        m
          ? Object.assign({}, m, {
              image_url: m.image_url ?? null,
              allergens: normalizeAllergens(
                m.allergens !== undefined ? m.allergens : SEED_DISH_ALLERGENS[m.id] || []
              ),
              station_id: m.station_id || inferDishStationId(m),
              cost_price:
                m.cost_price !== undefined
                  ? m.cost_price
                  : defaultDishCostPrice(m.price),
            })
          : m
      );
    }
    if (Array.isArray(state.order_items)) {
      state.order_items = state.order_items.map((it) =>
        it
          ? Object.assign({}, it, {
              image_url: it.image_url ?? null,
              allergens: normalizeAllergens(it.allergens),
            })
          : it
      );
    }
    for (const key of ['ingredients', 'inventory_logs', 'staff', 'staff_sessions', 'attendance_logs', 'customers', 'promotions', 'shifts', 'cash_movements', 'drawer_events', 'invoice_adjustments', 'kitchen_stations', 'table_guest_sessions', 'qr_payments', 'role_permissions', 'modifier_overrides', 'dish_recipes', 'audit_logs', 'idempotency_keys', 'i18n_translations', 'qr_key_ring']) {
      if (!Array.isArray(state[key])) state[key] = [];
    }
    state.table_guest_sessions = state.table_guest_sessions.map((gs) => {
      if (!gs) return gs;
      const normCreated = normalizeIsoTimestamp(gs.created_at, gs.created_at || null);
      const normExp = normalizeIsoTimestamp(gs.expires_at, null);
      const normExpires = normExp || computeFallbackGuestExpiresAt(normCreated);
      return Object.assign({}, gs, {
        created_at: normCreated ?? gs.created_at,
        expires_at: normExpires,
        revoked_at: normalizeIsoTimestamp(gs.revoked_at, null),
        qr_kid: gs.qr_kid ?? null,
        last_seen_at: normalizeIsoTimestamp(gs.last_seen_at, normCreated),
      });
    });
    const usedCodes = new Set(state.staff.map((s) => String(s?.staff_code || '').toUpperCase()).filter(Boolean));
    state.staff = state.staff.map((s, idx) => {
      if (!s) return s;
      let code = s.staff_code ? String(s.staff_code).toUpperCase() : '';
      if (!code) {
        let seq = idx + 1;
        while (usedCodes.has(`NV${String(seq).padStart(2, '0')}`)) seq++;
        code = `NV${String(seq).padStart(2, '0')}`;
        usedCodes.add(code);
      }
      const badgeFields = {
        badge_id: s.badge_id != null ? (String(s.badge_id).trim() || null) : null,
        badge_version: Math.max(1, Math.round(Number(s.badge_version) || 1)),
        badge_issued_at: s.badge_issued_at ?? null,
        badge_revoked_at: s.badge_revoked_at ?? null,
        badge_issued_by: s.badge_issued_by ?? null,
      };
      if (!s.pin_hash || !s.pin_salt) {
        const { hash, salt } = hashPin(DEMO_STAFF_PINS[code] || String(100000 + ((Number(s.id || idx + 1) * 7919) % 899999)));
        return Object.assign({}, s, badgeFields, { staff_code: code, pin_hash: hash, pin_salt: salt, must_change_pin: 1, failed_attempts: 0, locked_until: null });
      }
      return Object.assign({}, s, badgeFields, { staff_code: code, must_change_pin: s.must_change_pin ?? 0, failed_attempts: s.failed_attempts ?? 0, locked_until: s.locked_until ?? null });
    });
  }

  let txDepth = 0;

  function persistNow() {
    if (!jsonPath) return;
    fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
    const tmp = `${jsonPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    let fd = null;
    try {
      fd = fs.openSync(tmp, 'w', 0o600);
      fs.writeFileSync(fd, JSON.stringify(state, null, 2), 'utf8');
      try { fs.fsyncSync(fd); } catch (_) {}
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmp, jsonPath);
    } catch (err) {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch (_) {}
      }
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch (_) {}
      throw err;
    }
  }

  function tx(fn) {
    const snap = structuredClone(state);
    txDepth++;
    try {
      const res = fn();
      txDepth--;
      if (txDepth === 0) {
        persistNow();
      }
      return res;
    } catch (err) {
      txDepth--;
      state = snap;
      throw err;
    }
  }

  function autoPersist(mutatorFn) {
    if (txDepth > 0) return mutatorFn();
    return tx(mutatorFn);
  }

  // --- Settings ---
  function getSettings() {
    return Object.assign({}, DEFAULT_SETTINGS, state.settings);
  }

  function updateSettings(patchObj) {
    return autoPersist(() => {
      for (const [k, v] of Object.entries(patchObj || {})) {
        if (v !== undefined) state.settings[String(k)] = String(v);
      }
      return getSettings();
    });
  }

  // --- Tables ---
  function listTablesRaw() {
    return state.tables
      .slice()
      .sort((a, b) => a.sort_order - b.sort_order || String(a.code).localeCompare(String(b.code)))
      .map(normRow);
  }

  function getTableById(id) {
    const num = Number(id);
    return normRow(state.tables.find((t) => t.id === num) || null);
  }

  function findTableByCode(rawCode) {
    return matchTableFromList(listTablesRaw(), rawCode);
  }

  function getOpenOrderByTableId(tableId) {
    if (tableId == null) return null;
    const num = Number(tableId);
    return normRow(state.orders.find((o) => o.table_id === num && o.status === 'open') || null);
  }

  function getOpenOrderByReservationId(reservationId) {
    if (reservationId == null) return null;
    const num = Number(reservationId);
    const matches = state.orders
      .filter((o) => o.reservation_id === num && o.status === 'open')
      .sort((a, b) => b.id - a.id);
    return normRow(matches[0] || null);
  }

  function getTablesWithSummary() {
    const tables = listTablesRaw();
    return tables.map((t) => getTableSummaryById(t.id));
  }

  function getTableSummaryById(id) {
    const t = getTableById(id);
    if (!t) return null;
    let ordRow = getOpenOrderByTableId(t.id);
    if (!ordRow && t.active_order_id) {
      const cand = getOrderRaw(t.active_order_id);
      if (cand && cand.status === 'open') ordRow = cand;
    }
    const ordItems = ordRow ? listOrderItems(ordRow.id) : [];
    const alerts = state.service_alerts
      .filter((a) => a.table_id === t.id && a.status === 'pending')
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id - b.id)
      .map(normRow);
    const resvRow = t.active_reservation_id
      ? state.reservations.find((r) => r.id === t.active_reservation_id) || null
      : null;
    return buildTableSummaryObject(t, ordRow, ordItems, alerts, resvRow);
  }

  function insertTable({ code, name, zone, seats, sort_order, nowIso = new Date().toISOString() }) {
    return autoPersist(() => {
      if (state.tables.some((t) => t.code === code)) {
        throw new Error(`UNIQUE constraint failed: tables.code (${code})`);
      }
      const maxSort = state.tables.reduce((m, t) => Math.max(m, t.sort_order || 0), 0);
      const row = {
        id: ++state.seq.tables,
        code,
        name,
        zone: zone || 'Sân vườn',
        seats: Number(seats) || 4,
        status: 'empty',
        guest_count: 0,
        active_order_id: null,
        active_reservation_id: null,
        qr_token_version: 1,
        sort_order:
          sort_order !== undefined && sort_order !== null
            ? clampSortOrder(sort_order, 0)
            : clampSortOrder(maxSort + 1, 1),
        created_at: nowIso,
        updated_at: nowIso,
      };
      state.tables.push(row);
      return normRow(row);
    });
  }

  function updateTable(id, patch, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const idx = state.tables.findIndex((t) => t.id === Number(id));
      if (idx === -1) return null;
      const existing = Object.assign({}, state.tables[idx]);
      if (
        patch.code !== undefined &&
        state.tables.some((t) => t.id !== existing.id && t.code === patch.code)
      ) {
        throw new Error('UNIQUE constraint failed: tables.code');
      }
      const allowed = [
        'code',
        'name',
        'zone',
        'seats',
        'status',
        'guest_count',
        'active_order_id',
        'active_reservation_id',
        'qr_token_version',
        'sort_order',
      ];
      for (let i = 0; i < allowed.length; i++) {
        const col = allowed[i];
        if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
          state.tables[idx][col] =
            col === 'sort_order' ? clampSortOrder(patch[col], existing.sort_order) : col === 'qr_token_version' ? Math.max(1, Math.round(Number(patch[col]) || 1)) : patch[col];
        }
      }
      state.tables[idx].updated_at = nowIso;
      const updated = state.tables[idx];

      if (
        updated.code !== existing.code ||
        updated.name !== existing.name ||
        updated.zone !== existing.zone
      ) {
        for (const o of state.orders) {
          if (o.table_id === updated.id && o.status === 'open') {
            o.table_code = updated.code;
            o.table_name = updated.name;
            o.zone = updated.zone;
            o.updated_at = nowIso;
          }
        }
        for (const a of state.service_alerts) {
          if (a.table_id === updated.id && a.status === 'pending') {
            a.table_code = updated.code;
            a.table_name = updated.name;
            a.zone = updated.zone;
          }
        }
        if (updated.zone !== existing.zone) {
          for (const r of state.reservations) {
            if (r.table_id === updated.id && (r.status === 'confirmed' || r.status === 'checked_in')) {
              r.zone = updated.zone;
            }
          }
        }
      }
      return normRow(updated);
    });
  }

  function deleteTable(id) {
    return autoPersist(() => {
      const num = Number(id);
      const idx = state.tables.findIndex((t) => t.id === num);
      if (idx === -1) return false;
      state.tables.splice(idx, 1);
      // FK cascades
      state.service_alerts = state.service_alerts.filter((a) => a.table_id !== num);
      for (const r of state.reservations) {
        if (r.table_id === num) r.table_id = null;
      }
      for (const o of state.orders) {
        if (o.table_id === num) o.table_id = null;
      }
      return true;
    });
  }

  // --- Menu ---
  function listMenuItems({ includeInactive = false } = {}) {
    return state.menu_items
      .filter((m) => includeInactive || m.active === 1)
      .sort(
        (a, b) =>
          a.sort_order - b.sort_order ||
          String(a.created_at).localeCompare(String(b.created_at)) ||
          String(a.id).localeCompare(String(b.id))
      )
      .map(normMenuRow);
  }

  function getMenuItemById(id) {
    return normMenuRow(state.menu_items.find((m) => m.id === String(id)) || null);
  }

  function insertMenuItem(item, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      if (state.menu_items.some((m) => m.id === item.id)) {
        throw new Error('UNIQUE constraint failed: menu_items.id');
      }
      const maxSort = state.menu_items.reduce((mx, m) => Math.max(mx, m.sort_order || 0), 0);
      const normCostPrice =
        item.cost_price === null || item.cost_price === undefined || item.cost_price === ''
          ? null
          : Math.min(MAX_VND, Math.max(0, Math.round(clampNum(item.cost_price, 0, MAX_VND))));
      const normImageUrl =
        typeof item.image_url === 'string' && item.image_url.trim().length > 0
          ? item.image_url.trim()
          : null;
      const row = {
        id: String(item.id),
        name: String(item.name),
        tab: String(item.tab),
        cat: String(item.cat),
        portion: String(item.portion || '1 phần'),
        price: Math.min(MAX_VND, Math.max(0, Math.round(clampNum(item.price, 0, MAX_VND)))),
        cost_price: normCostPrice,
        description: String(item.description || ''),
        image_key: String(item.image_key || 'pho_bo'),
        image_url: normImageUrl,
        allergens: normalizeAllergens(item.allergens),
        station_id: typeof item.station_id === 'string' && item.station_id.trim()
          ? item.station_id.trim()
          : inferDishStationId(item),
        is_cutout: item.is_cutout ? 1 : 0,
        available: item.available === undefined ? 1 : item.available ? 1 : 0,
        active: item.active === undefined ? 1 : item.active ? 1 : 0,
        sort_order:
          item.sort_order !== undefined && item.sort_order !== null
            ? clampSortOrder(item.sort_order, 0)
            : clampSortOrder(maxSort + 1, 1),
        created_at: nowIso,
        updated_at: nowIso,
      };
      state.menu_items.push(row);
      return normMenuRow(row);
    });
  }

  function updateMenuItem(id, patch, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = state.menu_items.find((m) => m.id === String(id));
      if (!row) return null;
      const allowed = [
        'name',
        'tab',
        'cat',
        'portion',
        'price',
        'cost_price',
        'description',
        'image_key',
        'image_url',
        'allergens',
        'station_id',
        'is_cutout',
        'available',
        'active',
        'sort_order',
      ];
      for (let i = 0; i < allowed.length; i++) {
        const col = allowed[i];
        if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
          if (col === 'is_cutout' || col === 'available' || col === 'active') {
            row[col] = patch[col] ? 1 : 0;
          } else if (col === 'image_url') {
            row[col] =
              typeof patch[col] === 'string' && patch[col].trim().length > 0
                ? patch[col].trim()
                : null;
          } else if (col === 'allergens') {
            row[col] = normalizeAllergens(patch[col]);
          } else if (col === 'cost_price') {
            row[col] =
              patch[col] === null || patch[col] === ''
                ? null
                : Math.min(MAX_VND, Math.max(0, Math.round(clampNum(patch[col], 0, MAX_VND))));
          } else if (col === 'price') {
            row[col] = Math.min(MAX_VND, Math.max(0, Math.round(clampNum(patch[col], 0, MAX_VND))));
          } else if (col === 'sort_order') {
            row[col] = clampSortOrder(patch[col], row.sort_order);
          } else {
            row[col] = patch[col];
          }
        }
      }
      row.updated_at = nowIso;
      return normMenuRow(row);
    });
  }

  function resetAllMenuStock(available = 1, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const val = available ? 1 : 0;
      let count = 0;
      for (const m of state.menu_items) {
        if (m.active === 1) {
          m.available = val;
          m.updated_at = nowIso;
          count++;
        }
      }
      return count;
    });
  }

  function softDeleteMenuItem(id, nowIso = new Date().toISOString()) {
    return updateMenuItem(id, { active: 0, available: 0 }, nowIso);
  }

  // --- Sequential Codes ---
  function nextOrderCode(compactDate) {
    const prefix = `OD-${compactDate}-`;
    return nextSequentialCode(state.orders.map((o) => o.order_code), prefix);
  }

  function nextInvoiceCode(compactDate) {
    const prefix = `HD-${compactDate}-`;
    return nextSequentialCode(state.invoices.map((i) => i.invoice_code), prefix);
  }

  function nextReservationCode(compactDate) {
    const prefix = `DB-${compactDate}-`;
    return nextSequentialCode(state.reservations.map((r) => r.reservation_code), prefix);
  }

  // --- Orders & Items ---
  function getOrderRaw(id) {
    return normRow(state.orders.find((o) => o.id === Number(id)) || null);
  }

  function attachStationMeta(items) {
    if (!Array.isArray(items) || items.length === 0) return items || [];
    const stMap = new Map(state.kitchen_stations.map((s) => [s.id, s]));
    const defaultSt = stMap.get('hot') || { id: 'hot', name: 'Bếp nóng / Nấu chính', short_name: 'Bếp nóng', color: '#c2410c' };
    const menuStMap = new Map(state.menu_items.map((m) => [m.id, m.station_id || inferDishStationId(m)]));
    return items.map((it) => {
      const sid = (it.item_id && menuStMap.get(it.item_id)) || inferDishStationId({ tab: it.tab, cat: it.cat, name: it.dish_name });
      const st = stMap.get(sid) || defaultSt;
      return Object.assign({}, it, {
        station_id: st.id,
        station_name: st.name,
        station_short_name: st.short_name || st.name,
        station_color: st.color || '#c2410c',
      });
    });
  }

  function listOrderItems(orderId) {
    const num = Number(orderId);
    return attachStationMeta(
      state.order_items
        .filter((it) => it.order_id === num)
        .sort((a, b) => a.round_no - b.round_no || a.id - b.id)
        .map(normRow)
    );
  }

  function getHydratedOrder(id) {
    const o = getOrderRaw(id);
    if (!o) return null;
    return hydrateOrderRow(o, listOrderItems(o.id));
  }

  function listHydratedOrders({ status = 'open' } = {}) {
    return state.orders
      .filter((o) => !status || status === 'all' || o.status === status)
      .sort((a, b) => String(a.opened_at).localeCompare(String(b.opened_at)) || a.id - b.id)
      .map((o) => hydrateOrderRow(normRow(o), listOrderItems(o.id)));
  }

  function insertOrder(row) {
    return autoPersist(() => {
      const status = row.status || 'open';
      const tableId = row.table_id ?? null;
      if (
        status === 'open' &&
        tableId != null &&
        state.orders.some((o) => o.table_id === tableId && o.status === 'open')
      ) {
        throw new Error('UNIQUE constraint failed: orders.table_id (open)');
      }
      if (state.orders.some((o) => o.order_code === row.order_code)) {
        throw new Error('UNIQUE constraint failed: orders.order_code');
      }
      const nowIso = row.opened_at || new Date().toISOString();
      const created = {
        id: ++state.seq.orders,
        order_code: row.order_code,
        order_type: row.order_type || 'dine_in',
        table_id: tableId,
        table_code: row.table_code ?? null,
        table_name: row.table_name ?? null,
        zone: row.zone || 'Mang về',
        guest_count: row.guest_count ?? 1,
        reservation_id: row.reservation_id ?? null,
        parent_order_id: row.parent_order_id ?? null,
        status,
        current_round: row.current_round ?? 0,
        discount_type: row.discount_type || 'amount',
        discount_value: row.discount_value ?? 0,
        vat_rate: row.vat_rate ?? 0,
        service_rate: row.service_rate ?? 0,
        note: row.note || '',
        opened_at: nowIso,
        updated_at: row.updated_at || nowIso,
        closed_at: row.closed_at ?? null,
      };
      state.orders.push(created);
      return normRow(created);
    });
  }

  function updateOrder(id, patch) {
    return autoPersist(() => {
      const row = state.orders.find((o) => o.id === Number(id));
      if (!row) return null;
      const nextStatus = patch.status !== undefined ? patch.status : row.status;
      const nextTableId = patch.table_id !== undefined ? patch.table_id : row.table_id;
      if (
        nextStatus === 'open' &&
        nextTableId != null &&
        state.orders.some((o) => o.id !== row.id && o.table_id === nextTableId && o.status === 'open')
      ) {
        throw new Error('UNIQUE constraint failed: orders.table_id (open)');
      }
      const allowed = [
        'order_type',
        'table_id',
        'table_code',
        'table_name',
        'zone',
        'guest_count',
        'reservation_id',
        'parent_order_id',
        'status',
        'current_round',
        'discount_type',
        'discount_value',
        'vat_rate',
        'service_rate',
        'note',
        'updated_at',
        'closed_at',
      ];
      for (let i = 0; i < allowed.length; i++) {
        const col = allowed[i];
        if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
          row[col] = patch[col];
        }
      }
      return normRow(row);
    });
  }

  function getOrderItemById(id) {
    return enrichOrderItemRow(normRow(state.order_items.find((it) => it.id === Number(id)) || null));
  }

  function insertOrderItem(row) {
    return autoPersist(() => {
      const qty = Math.round(Number(row.qty) || 1);
      if (qty < 1) throw new Error('CHECK constraint failed: qty >= 1');
      const nowIso = row.ordered_at || new Date().toISOString();
      const modsJson =
        typeof row.modifiers_json === 'string'
          ? row.modifiers_json
          : Array.isArray(row.modifiers)
          ? JSON.stringify(row.modifiers)
          : '[]';
      const normImageUrl =
        typeof row.image_url === 'string' && row.image_url.trim().length > 0
          ? row.image_url.trim()
          : null;
      const created = {
        id: ++state.seq.order_items,
        order_id: Number(row.order_id),
        round_no: row.round_no ?? 1,
        item_id: row.item_id ?? null,
        dish_name: String(row.dish_name),
        portion: String(row.portion || '1 phần'),
        image_key: String(row.image_key || 'pho_bo'),
        image_url: normImageUrl,
        allergens: normalizeAllergens(row.allergens),
        is_cutout: row.is_cutout ? 1 : 0,
        tab: String(row.tab || ''),
        cat: String(row.cat || ''),
        unit_price: Math.round(Number(row.unit_price) || 0),
        qty,
        note: String(row.note || ''),
        custom_note: String(row.custom_note || ''),
        modifiers_json: modsJson,
        round_note: String(row.round_note || ''),
        source: String(row.source || 'qr'),
        status: String(row.status || 'pending'),
        cancel_reason: String(row.cancel_reason || ''),
        guest_session_id: row.guest_session_id ?? null,
        guest_label: row.guest_label ?? null,
        ordered_at: nowIso,
        cooking_at: row.cooking_at ?? null,
        ready_at: row.ready_at ?? null,
        served_at: row.served_at ?? null,
        cancelled_at: row.cancelled_at ?? null,
      };
      state.order_items.push(created);
      return enrichOrderItemRow(normRow(created));
    });
  }

  function updateOrderItem(id, patch) {
    return autoPersist(() => {
      const row = state.order_items.find((it) => it.id === Number(id));
      if (!row) return null;
      if (patch.qty !== undefined && Number(patch.qty) < 1) {
        throw new Error('CHECK constraint failed: qty >= 1');
      }
      const allowed = [
        'order_id',
        'round_no',
        'qty',
        'note',
        'round_note',
        'status',
        'cancel_reason',
        'guest_session_id',
        'guest_label',
        'cooking_at',
        'ready_at',
        'served_at',
        'cancelled_at',
      ];
      for (let i = 0; i < allowed.length; i++) {
        const col = allowed[i];
        if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
          row[col] = patch[col];
        }
      }
      return normRow(row);
    });
  }

  function queryOpenOrderItemsForBatch({ order_id, round_no, table_id, item_ids, statuses } = {}) {
    const openById = new Map();
    for (const o of state.orders) {
      if (o.status === 'open') openById.set(o.id, o);
    }
    const idSet = Array.isArray(item_ids) && item_ids.length > 0 ? new Set(item_ids.map(Number)) : null;
    const stSet = Array.isArray(statuses) && statuses.length > 0 ? new Set(statuses.map(String)) : null;

    return state.order_items
      .filter((oi) => {
        const ord = openById.get(oi.order_id);
        if (!ord) return false;
        if (order_id != null && oi.order_id !== Number(order_id)) return false;
        if (round_no != null && oi.round_no !== Number(round_no)) return false;
        if (table_id != null && ord.table_id !== Number(table_id)) return false;
        if (idSet && !idSet.has(oi.id)) return false;
        if (stSet && !stSet.has(oi.status)) return false;
        return true;
      })
      .sort((a, b) => a.id - b.id)
      .map(normRow);
  }

  // --- Service Alerts ---
  function listAlerts({ status, table_id } = {}) {
    const asc = status === 'pending';
    return state.service_alerts
      .filter((a) => {
        if (status && status !== 'all' && a.status !== status) return false;
        if (table_id != null && a.table_id !== Number(table_id)) return false;
        return true;
      })
      .sort((a, b) => {
        const cmp = String(a.created_at).localeCompare(String(b.created_at)) || a.id - b.id;
        return asc ? cmp : -cmp;
      })
      .map(normRow);
  }

  function getAlertById(id) {
    return normRow(state.service_alerts.find((a) => a.id === Number(id)) || null);
  }

  function findPendingAlert(tableId, type) {
    const matches = state.service_alerts
      .filter((a) => a.table_id === Number(tableId) && a.type === String(type) && a.status === 'pending')
      .sort((a, b) => b.id - a.id);
    return normRow(matches[0] || null);
  }

  function insertAlert(row) {
    return autoPersist(() => {
      const created = {
        id: ++state.seq.service_alerts,
        table_id: row.table_id ?? null,
        table_code: row.table_code,
        table_name: row.table_name,
        zone: row.zone || '',
        order_id: row.order_id ?? null,
        type: row.type,
        message: row.message || '',
        status: row.status || 'pending',
        created_at: row.created_at || new Date().toISOString(),
        resolved_at: row.resolved_at ?? null,
      };
      state.service_alerts.push(created);
      return normRow(created);
    });
  }

  function updateAlert(id, patch) {
    return autoPersist(() => {
      const row = state.service_alerts.find((a) => a.id === Number(id));
      if (!row) return null;
      const allowed = [
        'table_id',
        'table_code',
        'table_name',
        'zone',
        'order_id',
        'message',
        'status',
        'resolved_at',
      ];
      for (let i = 0; i < allowed.length; i++) {
        const col = allowed[i];
        if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
          row[col] = patch[col];
        }
      }
      return normRow(row);
    });
  }

  function resolveAlertsForTable(tableId, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      if (tableId == null) return [];
      const ids = [];
      for (const a of state.service_alerts) {
        if (a.table_id === Number(tableId) && a.status === 'pending') {
          a.status = 'resolved';
          a.resolved_at = nowIso;
          ids.push(a.id);
        }
      }
      return ids;
    });
  }

  // --- Reservations ---
  function listReservations({ date, status } = {}) {
    return state.reservations
      .filter((r) => {
        if (date && r.booking_date !== String(date)) return false;
        if (status && status !== 'all' && r.status !== String(status)) return false;
        return true;
      })
      .sort(
        (a, b) =>
          String(a.booking_date).localeCompare(String(b.booking_date)) ||
          String(a.booking_time).localeCompare(String(b.booking_time)) ||
          b.id - a.id
      )
      .map((r) => enrichReservationRow(normRow(r)));
  }

  function getReservationById(id) {
    const r = state.reservations.find((x) => x.id === Number(id));
    return r ? enrichReservationRow(normRow(r)) : null;
  }

  function insertReservation(row) {
    return autoPersist(() => {
      const preJson =
        typeof row.preordered_json === 'string'
          ? row.preordered_json
          : JSON.stringify(row.preordered_items || []);
      const created = {
        id: ++state.seq.reservations,
        reservation_code: row.reservation_code,
        customer_name: row.customer_name,
        phone: row.phone,
        guest_count: row.guest_count ?? 2,
        zone: row.zone || 'Sân vườn',
        seating_key: row.seating_key || 'garden',
        booking_date: row.booking_date,
        booking_time: row.booking_time,
        occasion: row.occasion || '',
        note: row.note || '',
        preordered_json: preJson,
        table_id: row.table_id ?? null,
        status: row.status || 'confirmed',
        created_at: row.created_at || new Date().toISOString(),
        checked_in_at: row.checked_in_at ?? null,
      };
      state.reservations.push(created);
      return enrichReservationRow(normRow(created));
    });
  }

  function updateReservation(id, patch) {
    return autoPersist(() => {
      const row = state.reservations.find((x) => x.id === Number(id));
      if (!row) return null;
      const allowed = [
        'customer_name',
        'phone',
        'guest_count',
        'zone',
        'seating_key',
        'booking_date',
        'booking_time',
        'occasion',
        'note',
        'preordered_json',
        'table_id',
        'status',
        'checked_in_at',
      ];
      for (let i = 0; i < allowed.length; i++) {
        const col = allowed[i];
        if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
          row[col] = patch[col];
        }
      }
      return enrichReservationRow(normRow(row));
    });
  }

  // --- Invoices & Revenue ---
  function insertInvoiceWithItems(inv, items = []) {
    return autoPersist(() => {
      if (state.invoices.some((x) => x.invoice_code === inv.invoice_code)) {
        throw new Error('UNIQUE constraint failed: invoices.invoice_code');
      }
      const createdInv = {
        id: ++state.seq.invoices,
        invoice_code: inv.invoice_code,
        order_id: inv.order_id ?? null,
        order_type: inv.order_type || 'dine_in',
        is_split: inv.is_split ? 1 : 0,
        table_code: inv.table_code || 'MV',
        table_name: inv.table_name || 'Mang về',
        zone: inv.zone || 'Mang về',
        guest_count: inv.guest_count ?? 1,
        item_count: inv.item_count ?? 0,
        subtotal: inv.subtotal ?? 0,
        discount_type: inv.discount_type || 'amount',
        discount_value: inv.discount_value ?? 0,
        discount_amount: inv.discount_amount ?? 0,
        vat_rate: inv.vat_rate ?? 0,
        vat_amount: inv.vat_amount ?? 0,
        service_rate: inv.service_rate ?? 0,
        service_amount: inv.service_amount ?? 0,
        grand_total: inv.grand_total ?? 0,
        payment_method: inv.payment_method,
        cash_tendered: inv.cash_tendered ?? 0,
        change_due: inv.change_due ?? 0,
        cashier_name: inv.cashier_name || 'Thu ngân',
        note: inv.note || '',
        opened_at: inv.opened_at,
        paid_at: inv.paid_at,
        business_date: inv.business_date,
        business_month: inv.business_month,
        business_year: inv.business_year,
        business_hour: inv.business_hour,
      };
      state.invoices.push(createdInv);

      const createdItems = [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const price = Math.round(Number(it.unit_price) || 0);
        const qty = Math.round(Number(it.qty) || 1);
        const line = {
          id: ++state.seq.invoice_items,
          invoice_id: createdInv.id,
          item_id: it.item_id ?? null,
          dish_name: String(it.dish_name),
          tab: String(it.tab || ''),
          cat: String(it.cat || ''),
          portion: String(it.portion || '1 phần'),
          unit_price: price,
          qty,
          line_total: it.line_total !== undefined ? Math.round(Number(it.line_total)) : price * qty,
          note: String(it.note || ''),
        };
        state.invoice_items.push(line);
        createdItems.push(normRow(line));
      }
      return { ...normRow(createdInv), items: createdItems };
    });
  }

  function getHydratedInvoice(idOrCode) {
    let inv = null;
    const numId =
      typeof idOrCode === 'number'
        ? idOrCode
        : /^\d+$/.test(String(idOrCode))
        ? Number(idOrCode)
        : NaN;
    if (Number.isSafeInteger(numId) && numId >= 1) {
      inv = state.invoices.find((x) => x.id === numId) || null;
    }
    if (!inv && idOrCode) {
      inv = state.invoices.find((x) => x.invoice_code === String(idOrCode)) || null;
    }
    if (!inv) return null;
    const items = state.invoice_items
      .filter((it) => it.invoice_id === inv.id)
      .sort((a, b) => a.id - b.id)
      .map(normRow);
    return { ...normRow(inv), items };
  }

  function queryInvoicesForPeriod({ period, date, month, year, from, to } = {}) {
    const invoices = state.invoices
      .filter((inv) => {
        if (period === 'day') return inv.business_date === String(date);
        if (period === 'month') return inv.business_month === String(month);
        if (period === 'year') return inv.business_year === String(year);
        return inv.business_date >= String(from) && inv.business_date <= String(to);
      })
      .sort((a, b) => String(b.paid_at).localeCompare(String(a.paid_at)) || b.id - a.id)
      .map(normRow);

    const invIds = new Set(invoices.map((x) => x.id));
    const items = state.invoice_items
      .filter((it) => invIds.has(it.invoice_id))
      .sort((a, b) => a.id - b.id)
      .map(normRow);
    const itemsByInvoiceId = new Map();
    for (let i = 0; i < items.length; i++) {
      const list = itemsByInvoiceId.get(items[i].invoice_id) || [];
      list.push(items[i]);
      itemsByInvoiceId.set(items[i].invoice_id, list);
    }
    return { invoices, items, itemsByInvoiceId };
  }

  function queryAllInvoicesSummary() {
    return state.invoices
      .slice()
      .sort((a, b) => String(a.paid_at).localeCompare(String(b.paid_at)) || a.id - b.id)
      .map((inv) => ({
        id: inv.id,
        invoice_code: inv.invoice_code,
        business_date: inv.business_date,
        business_month: inv.business_month,
        business_year: inv.business_year,
        business_hour: inv.business_hour,
        subtotal: inv.subtotal,
        discount_amount: inv.discount_amount,
        vat_amount: inv.vat_amount,
        service_amount: inv.service_amount,
        grand_total: inv.grand_total,
        item_count: inv.item_count,
        payment_method: inv.payment_method,
        paid_at: inv.paid_at,
      }));
  }

  function listInvoicesFiltered({ q = '', method = '', status = '', limit = 200 } = {}) {
    const safeLimit = Math.min(1000, Math.max(1, Math.round(Number(limit) || 200)));
    const qFold = String(q || '').trim() ? foldVi(String(q).trim()) : '';
    const mFilter = String(method || '').trim().toLowerCase();
    const sFilter = String(status || '').trim().toLowerCase();
    const filtered = state.invoices
      .slice()
      .sort((a, b) => String(b.paid_at).localeCompare(String(a.paid_at)) || b.id - a.id)
      .map((inv) => Object.assign({}, inv, { status: inv.status || 'paid' }))
      .filter((inv) => {
        if (sFilter && sFilter !== 'all' && inv.status !== sFilter) return false;
        if (mFilter && mFilter !== 'all' && inv.payment_method !== mFilter) return false;
        if (qFold) {
          const hay = foldVi(`${inv.invoice_code} ${inv.table_code} ${inv.table_name} ${inv.zone} ${inv.cashier_name} ${inv.payment_method} ${inv.note}`);
          if (!hay.includes(qFold)) return false;
        }
        return true;
      });
    return {
      items: filtered.slice(0, safeLimit),
      total: filtered.length,
    };
  }

  // --- Inventory & Logs ---
  function hydrateIng(r) {
    if (!r) return null;
    const stock_qty = Math.round(Number(r.stock_qty || 0) * 100) / 100;
    const min_qty = Math.round(Number(r.min_qty || 0) * 100) / 100;
    const unit_cost = Math.round(Number(r.unit_cost || 0));
    return { ...r, stock_qty, min_qty, unit_cost, low_stock: stock_qty <= min_qty };
  }

  function listIngredients({ includeInactive = false, lowStockOnly = false, category = '', q = '' } = {}) {
    const catTrim = String(category || '').trim().toLowerCase();
    const qFold = String(q || '').trim() ? foldVi(String(q).trim()) : '';
    const rows = state.ingredients
      .filter((r) => includeInactive || r.active === 1)
      .sort((a, b) => String(a.category).localeCompare(String(b.category)) || String(a.name).localeCompare(String(b.name)) || a.id - b.id)
      .map(hydrateIng);
    const activeAll = includeInactive ? rows.filter((r) => r.active === 1) : rows;
    const summary = {
      totalCount: activeAll.length,
      lowStockCount: activeAll.filter((r) => r.low_stock).length,
      totalValue: activeAll.reduce((acc, r) => acc + Math.round(r.stock_qty * r.unit_cost), 0),
    };
    const items = rows.filter((r) => {
      if (lowStockOnly && !r.low_stock) return false;
      if (catTrim && catTrim !== 'all' && String(r.category || '').toLowerCase() !== catTrim) return false;
      if (qFold && !foldVi(`${r.name} ${r.category} ${r.supplier} ${r.unit}`).includes(qFold)) return false;
      return true;
    });
    return { items, summary };
  }

  function getIngredientById(id) {
    return hydrateIng(state.ingredients.find((r) => r.id === Number(id)) || null);
  }

  function insertIngredient(data, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = {
        id: ++state.seq.ingredients,
        name: String(data.name).trim(),
        category: String(data.category || 'Nguyên liệu chính').trim() || 'Nguyên liệu chính',
        unit: String(data.unit || 'kg').trim() || 'kg',
        stock_qty: Math.max(0, Math.round(Number(data.stock_qty || 0) * 100) / 100),
        min_qty: Math.max(0, Math.round(Number(data.min_qty || 0) * 100) / 100),
        unit_cost: Math.min(MAX_VND, Math.max(0, Math.round(Number(data.unit_cost || 0)))),
        supplier: String(data.supplier || '').trim(),
        active: data.active === undefined ? 1 : data.active ? 1 : 0,
        updated_at: nowIso,
      };
      state.ingredients.push(row);
      return hydrateIng(row);
    });
  }

  function updateIngredient(id, patch, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = state.ingredients.find((r) => r.id === Number(id));
      if (!row) return null;
      const allowed = ['name', 'category', 'unit', 'stock_qty', 'min_qty', 'unit_cost', 'supplier', 'active'];
      for (const col of allowed) {
        if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
          if (col === 'active') row[col] = patch[col] ? 1 : 0;
          else if (col === 'stock_qty' || col === 'min_qty') row[col] = Math.max(0, Math.round(Number(patch[col] || 0) * 100) / 100);
          else if (col === 'unit_cost') row[col] = Math.min(MAX_VND, Math.max(0, Math.round(Number(patch[col] || 0))));
          else row[col] = String(patch[col] ?? '').trim();
        }
      }
      row.updated_at = nowIso;
      return hydrateIng(row);
    });
  }

  function insertInventoryLog(log, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const created = {
        id: ++state.seq.inventory_logs,
        ingredient_id: Number(log.ingredient_id),
        delta_qty: Math.round(Number(log.delta_qty || 0) * 100) / 100,
        reason: String(log.reason || 'adjust'),
        note: String(log.note || '').trim(),
        created_at: log.created_at || nowIso,
      };
      state.inventory_logs.push(created);
      const ing = state.ingredients.find((x) => x.id === created.ingredient_id);
      return { ...created, ingredient_name: ing ? ing.name : '', unit: ing ? ing.unit : '' };
    });
  }

  function listInventoryLogs(limit = 50) {
    const safeLimit = Math.min(200, Math.max(1, Math.round(Number(limit) || 50)));
    const ingMap = new Map(state.ingredients.map((x) => [x.id, x]));
    return state.inventory_logs
      .slice()
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id)
      .slice(0, safeLimit)
      .map((l) => {
        const ing = ingMap.get(l.ingredient_id);
        return { ...l, ingredient_name: ing ? ing.name : '', unit: ing ? ing.unit : '' };
      });
  }

  // --- Role Permissions & Staff Overrides ---
  function getRolePermissionsMap() {
    const out = {};
    const defaults = security.DEFAULT_ROLE_PERMISSIONS || {};
    const roles = security.CONFIGURABLE_ROLES || ['manager', 'cashier', 'chef', 'kitchen', 'hall'];
    for (const r of roles) {
      out[r] = Array.isArray(defaults[r]) ? defaults[r].slice() : [];
    }
    const valid = new Set(security.ALL_PERMISSION_KEYS || []);
    for (const row of state.role_permissions) {
      if (!row || !row.role || row.role === 'owner' || !roles.includes(row.role)) continue;
      try {
        const parsed = JSON.parse(row.permissions_json || '[]');
        if (Array.isArray(parsed)) {
          out[row.role] = Array.from(new Set(parsed.filter((k) => valid.has(k)))).sort();
        }
      } catch (_) {}
    }
    return out;
  }

  function setRolePermissions(role, permsArray, { updated_by_name = '', nowIso = new Date().toISOString() } = {}) {
    return autoPersist(() => {
      const r = String(role || '').trim().toLowerCase();
      const valid = new Set(security.ALL_PERMISSION_KEYS || []);
      const clean = Array.from(new Set((Array.isArray(permsArray) ? permsArray : []).filter((k) => valid.has(k)))).sort();
      let row = state.role_permissions.find((x) => x.role === r);
      if (!row) {
        row = { role: r, permissions_json: '[]', updated_at: nowIso, updated_by_name: '' };
        state.role_permissions.push(row);
      }
      row.permissions_json = JSON.stringify(clean);
      row.updated_at = nowIso;
      row.updated_by_name = String(updated_by_name || '').trim();
      return getRolePermissionsMap();
    });
  }

  function updateStaffCustomPermissions(id, customPermsObj, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = state.staff.find((s) => s.id === Number(id));
      if (!row) return null;
      const clean = typeof security.sanitizeCustomPermissions === 'function'
        ? security.sanitizeCustomPermissions(customPermsObj)
        : {};
      row.custom_permissions_json = JSON.stringify(clean);
      row.updated_at = nowIso;
      return sanitizeStaff(row, getRolePermissionsMap());
    });
  }

  // --- Staff ---
  function listStaff({ role = '', active = '', q = '' } = {}) {
    const rolePermsMap = getRolePermissionsMap();
    const all = state.staff
      .slice()
      .sort((a, b) => (a.role === 'owner' ? 0 : 1) - (b.role === 'owner' ? 0 : 1) || b.active - a.active || a.id - b.id)
      .map((r) => sanitizeStaff(r, rolePermsMap));
    const byShift = { morning: 0, afternoon: 0, evening: 0, full: 0 };
    let activeCount = 0;
    for (const s of all) {
      if (s.active === 1) {
        activeCount++;
        if (byShift[s.shift] !== undefined) byShift[s.shift]++;
      }
    }
    const rFilter = String(role || '').trim().toLowerCase();
    const qFold = String(q || '').trim() ? foldVi(String(q).trim()) : '';
    const items = all.filter((s) => {
      if (rFilter && rFilter !== 'all' && s.role !== rFilter) return false;
      if (active === '1' && s.active !== 1) return false;
      if (active === '0' && s.active !== 0) return false;
      if (qFold && !foldVi(`${s.staff_code} ${s.name} ${s.phone} ${s.role}`).includes(qFold)) return false;
      return true;
    });
    return { items, summary: { totalCount: all.length, activeCount, byShift } };
  }

  function getStaffAuthById(id) {
    return normRow(state.staff.find((s) => s.id === Number(id)) || null);
  }

  function getStaffAuthByCode(staffCode) {
    const code = String(staffCode || '').trim().toUpperCase();
    if (!code) return null;
    return normRow(state.staff.find((s) => String(s.staff_code || '').toUpperCase() === code) || null);
  }

  function listManagerAuthRows() {
    return state.staff
      .filter((s) => Number(s.active) === 1 && (s.role === 'owner' || s.role === 'manager' || s.role === 'admin'))
      .sort((a, b) => (a.role === 'owner' ? 0 : 1) - (b.role === 'owner' ? 0 : 1) || a.id - b.id)
      .map(normRow);
  }

  function getStaffById(id) {
    return sanitizeStaff(getStaffAuthById(id), getRolePermissionsMap());
  }

  function nextStaffCode() {
    const used = new Set(state.staff.map((r) => String(r.staff_code || '').toUpperCase()));
    let n = 1;
    while (used.has(`NV${String(n).padStart(2, '0')}`)) n++;
    return `NV${String(n).padStart(2, '0')}`;
  }

  function insertStaff(data, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const staff_code = String(data.staff_code || nextStaffCode()).trim().toUpperCase();
      if (state.staff.some((s) => String(s.staff_code || '').toUpperCase() === staff_code)) {
        throw new Error('UNIQUE constraint failed: staff.staff_code');
      }
      let hashed;
      if (data.pin_hash && data.pin_salt) {
        hashed = { hash: data.pin_hash, salt: data.pin_salt };
      } else if (data.pin !== undefined && data.pin !== null && String(data.pin).trim() !== '') {
        hashed = hashPin(String(data.pin).trim());
      } else if (data.demo_pin) {
        hashed = hashPin(String(data.demo_pin).trim());
      } else if (data.auto_pin) {
        hashed = hashPin(String(crypto.randomInt(100000, 1000000)));
      } else {
        throw new Error('Staff PIN is required (provide pin or set auto_pin: true)');
      }
      const normBadgeId = data.badge_id != null ? (String(data.badge_id).trim() || null) : null;
      if (normBadgeId && state.staff.some((s) => s.badge_id && s.badge_id === normBadgeId)) {
        throw new Error('UNIQUE constraint failed: staff.badge_id');
      }
      const normBadgeIssuedBy = data.badge_issued_by != null ? (String(data.badge_issued_by).trim() || null) : null;
      const customJson = typeof data.custom_permissions_json === 'string'
        ? data.custom_permissions_json
        : JSON.stringify(parseCustomPermissionsJson(data.custom_permissions));
      const row = {
        id: ++state.seq.staff,
        staff_code,
        name: String(data.name).trim(),
        role: String(data.role || 'hall').toLowerCase(),
        phone: String(data.phone || '').trim(),
        shift: String(data.shift || 'morning'),
        salary_note: String(data.salary_note || '').trim(),
        pin_hash: hashed.hash,
        pin_salt: hashed.salt,
        must_change_pin: data.must_change_pin === undefined ? 1 : data.must_change_pin ? 1 : 0,
        failed_attempts: 0,
        locked_until: null,
        custom_permissions_json: customJson,
        badge_id: normBadgeId,
        badge_version: Math.max(1, Math.round(Number(data.badge_version) || 1)),
        badge_issued_at: data.badge_issued_at || null,
        badge_revoked_at: data.badge_revoked_at || null,
        badge_issued_by: normBadgeIssuedBy,
        active: data.active === undefined ? 1 : data.active ? 1 : 0,
        created_at: nowIso,
        updated_at: nowIso,
      };
      state.staff.push(row);
      return sanitizeStaff(row, getRolePermissionsMap());
    });
  }

  function updateStaff(id, patch, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = state.staff.find((s) => s.id === Number(id));
      if (!row) return null;
      const allowed = ['staff_code', 'name', 'role', 'phone', 'shift', 'salary_note', 'active', 'must_change_pin', 'failed_attempts', 'locked_until', 'custom_permissions_json'];
      for (const col of allowed) {
        if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
          if (col === 'active' || col === 'must_change_pin') row[col] = patch[col] ? 1 : 0;
          else if (col === 'failed_attempts') row[col] = Math.max(0, Math.round(Number(patch[col]) || 0));
          else if (col === 'locked_until') row[col] = patch[col] ? String(patch[col]) : null;
          else if (col === 'staff_code') row[col] = String(patch[col]).trim().toUpperCase();
          else if (col === 'role') row[col] = String(patch[col]).trim().toLowerCase();
          else row[col] = String(patch[col] ?? '').trim();
        }
      }
      row.updated_at = nowIso;
      return sanitizeStaff(row);
    });
  }

  function recordStaffLoginFailure(id, { maxAttempts = 5, lockMs = 5 * 60 * 1000, nowIso = new Date().toISOString() } = {}) {
    return autoPersist(() => {
      const row = state.staff.find((s) => s.id === Number(id));
      if (!row) return null;
      const attempts = (Number(row.failed_attempts) || 0) + 1;
      const locked = attempts >= maxAttempts;
      const locked_until = locked ? new Date(Date.parse(nowIso) + lockMs).toISOString() : null;
      row.failed_attempts = attempts;
      row.locked_until = locked_until;
      row.updated_at = nowIso;
      return { failed_attempts: attempts, locked_until, locked };
    });
  }

  function resetStaffLoginFailures(id, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = state.staff.find((s) => s.id === Number(id));
      if (!row) return null;
      row.failed_attempts = 0;
      row.locked_until = null;
      row.updated_at = nowIso;
      return sanitizeStaff(row);
    });
  }

  function updateStaffPin(id, { pin_hash, pin_salt, must_change_pin = 0 }, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = state.staff.find((s) => s.id === Number(id));
      if (!row) return null;
      row.pin_hash = String(pin_hash);
      row.pin_salt = String(pin_salt);
      row.must_change_pin = must_change_pin ? 1 : 0;
      row.failed_attempts = 0;
      row.locked_until = null;
      row.updated_at = nowIso;
      return sanitizeStaff(row);
    });
  }

  function deleteStaff(id) {
    return autoPersist(() => {
      const idx = state.staff.findIndex((s) => s.id === Number(id));
      if (idx === -1) return false;
      state.staff.splice(idx, 1);
      state.staff_sessions = state.staff_sessions.filter((se) => se.staff_id !== Number(id));
      return true;
    });
  }

  function issueStaffBadge(
    staffId,
    { badgeId = null, issuedBy = '', rotate = false, revokeSessions = Boolean(rotate), nowIso = new Date().toISOString() } = {}
  ) {
    return tx(() => {
      const row = state.staff.find((s) => s.id === Number(staffId));
      if (!row) return null;
      const curVer = Math.max(1, Math.round(Number(row.badge_version) || 1));
      const shouldBump = Boolean(rotate || row.badge_id || row.badge_revoked_at);
      const nextVersion = shouldBump ? curVer + 1 : curVer;
      const trimmedBadgeId = badgeId != null ? String(badgeId).trim() : '';
      const nextBadgeId = trimmedBadgeId || crypto.randomBytes(16).toString('hex');
      if (state.staff.some((s) => s.id !== row.id && s.badge_id && s.badge_id === nextBadgeId)) {
        throw new Error('UNIQUE constraint failed: staff.badge_id');
      }
      row.badge_id = nextBadgeId;
      row.badge_version = nextVersion;
      row.badge_issued_at = nowIso;
      row.badge_revoked_at = null;
      row.badge_issued_by = String(issuedBy || '').trim() || null;
      row.updated_at = nowIso;
      if (revokeSessions) {
        revokeAllSessionsForStaff(staffId, nowIso);
      }
      return sanitizeStaff(row, getRolePermissionsMap());
    });
  }

  function revokeStaffBadge(
    staffId,
    { revokedBy = '', revokeSessions = true, nowIso = new Date().toISOString() } = {}
  ) {
    return tx(() => {
      const row = state.staff.find((s) => s.id === Number(staffId));
      if (!row) return null;
      row.badge_id = null;
      row.badge_version = Math.max(1, Math.round(Number(row.badge_version) || 1)) + 1;
      row.badge_revoked_at = nowIso;
      row.updated_at = nowIso;
      const revoked_sessions = revokeSessions ? revokeAllSessionsForStaff(staffId, nowIso) : 0;
      return {
        ...sanitizeStaff(row, getRolePermissionsMap()),
        revoked_sessions,
        revoked_by: String(revokedBy || '').trim() || null,
      };
    });
  }

  function getStaffBadgeMeta(staffId) {
    const row = state.staff.find((s) => s.id === Number(staffId));
    if (!row) return null;
    return {
      staff_id: row.id,
      staff_code: String(row.staff_code || '').toUpperCase(),
      name: row.name,
      role: String(row.role || 'hall').toLowerCase(),
      active: Number(row.active) ? 1 : 0,
      badge_id: row.badge_id || null,
      badge_version: Math.max(1, Math.round(Number(row.badge_version) || 1)),
      badge_issued_at: row.badge_issued_at || null,
      badge_revoked_at: row.badge_revoked_at || null,
      badge_issued_by: row.badge_issued_by || null,
      has_badge: Boolean(row.badge_id && !row.badge_revoked_at),
    };
  }

  // --- Sessions ---
  function createSession({ token_hash, staff_id, staff_code, role, ip_address = '', user_agent = '', expires_at }, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = {
        token_hash: String(token_hash),
        staff_id: Number(staff_id),
        staff_code: String(staff_code).toUpperCase(),
        role: String(role),
        ip_address: String(ip_address || '').slice(0, 128),
        user_agent: String(user_agent || '').slice(0, 256),
        created_at: nowIso,
        expires_at: String(expires_at),
        revoked_at: null,
      };
      state.staff_sessions.push(row);
      return normRow(row);
    });
  }

  function getSessionByTokenHash(token_hash) {
    if (!token_hash) return null;
    const row = state.staff_sessions.find((se) => se.token_hash === String(token_hash) && !se.revoked_at);
    if (!row) return null;
    if (Date.parse(row.expires_at) <= Date.now()) return null;
    const staff = getStaffById(row.staff_id);
    if (!staff || staff.active !== 1) return null;
    return { ...normRow(row), staff };
  }

  function revokeSession(token_hash, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = state.staff_sessions.find((se) => se.token_hash === String(token_hash) && !se.revoked_at);
      if (!row) return false;
      row.revoked_at = nowIso;
      return true;
    });
  }

  function revokeOtherSessionsForStaff(staffId, keepTokenHash, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      let count = 0;
      for (const se of state.staff_sessions) {
        if (se.staff_id === Number(staffId) && se.token_hash !== String(keepTokenHash || '') && !se.revoked_at) {
          se.revoked_at = nowIso;
          count++;
        }
      }
      return count;
    });
  }

  function revokeAllSessionsForStaff(staffId, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      let count = 0;
      for (const se of state.staff_sessions) {
        if (se.staff_id === Number(staffId) && !se.revoked_at) {
          se.revoked_at = nowIso;
          count++;
        }
      }
      return count;
    });
  }

  function listActiveSessions(callerTokenHash = '') {
    const nowMs = Date.now();
    const staffById = new Map(state.staff.map((s) => [Number(s.id), s]));
    return state.staff_sessions
      .filter((ss) => !ss.revoked_at && Date.parse(ss.expires_at) > nowMs)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .map((ss) => {
        const ref = String(ss.token_hash || '').slice(0, 12);
        const st = staffById.get(Number(ss.staff_id));
        return {
          id: ref,
          session_ref: ref,
          staff_id: ss.staff_id,
          staff_code: ss.staff_code || (st ? st.staff_code : ''),
          staff_name: (st && st.name) || ss.staff_code || '',
          role: ss.role || (st ? st.role : 'hall'),
          ip_address: ss.ip_address || '',
          user_agent: ss.user_agent || '',
          created_at: ss.created_at,
          last_seen_at: ss.created_at,
          expires_at: ss.expires_at,
          is_current: Boolean(callerTokenHash && ss.token_hash === callerTokenHash),
          _token_hash: ss.token_hash,
        };
      });
  }

  function getSessionByRef(sessionRef) {
    const ref = String(sessionRef || '').trim().toLowerCase();
    if (!/^[0-9a-f]{8,64}$/.test(ref)) return null;
    const hit = state.staff_sessions.find(
      (ss) => !ss.revoked_at && String(ss.token_hash || '').toLowerCase().startsWith(ref)
    );
    return hit ? structuredClone(hit) : null;
  }

  function revokeSessionByRef(sessionRef, nowIso = new Date().toISOString()) {
    const sess = getSessionByRef(sessionRef);
    if (!sess) return null;
    const ok = revokeSession(sess.token_hash, nowIso);
    return ok ? sess : null;
  }

  function revokeAllSessions({ keepTokenHash = '', nowIso = new Date().toISOString() } = {}) {
    return autoPersist(() => {
      const keep = String(keepTokenHash || '');
      let count = 0;
      for (const se of state.staff_sessions) {
        if (se.revoked_at) continue;
        if (keep && se.token_hash === keep) continue;
        se.revoked_at = nowIso;
        count++;
      }
      return count;
    });
  }

  // --- Attendance Logs (Time Clock) ---
  function listLiveAttendance() {
    return state.attendance_logs
      .filter((r) => r.status === 'working' || r.status === 'on_break')
      .sort((a, b) => String(a.clock_in).localeCompare(String(b.clock_in)) || a.id - b.id)
      .map((r) => {
        const mins = calcAttendanceMinutes(r);
        return { ...normRow(r), elapsed_minutes: mins.worked_minutes };
      });
  }

  function getOpenAttendanceForStaff(staffId) {
    const found = state.attendance_logs
      .filter((r) => r.staff_id === Number(staffId) && (r.status === 'working' || r.status === 'on_break'))
      .sort((a, b) => b.id - a.id)[0];
    return normRow(found || null);
  }

  function getAttendanceById(id) {
    return normRow(state.attendance_logs.find((r) => r.id === Number(id)) || null);
  }

  function listAttendance({ date = '', staff_id = null, limit = 200 } = {}) {
    const safeLimit = Math.min(500, Math.max(1, Math.round(Number(limit) || 200)));
    let rows = state.attendance_logs
      .slice()
      .sort((a, b) => String(b.clock_in).localeCompare(String(a.clock_in)) || b.id - a.id)
      .slice(0, safeLimit);
    if (date) {
      rows = rows.filter((r) => getBusinessClock(new Date(r.clock_in)).business_date === String(date).trim());
    }
    if (staff_id !== null && staff_id !== undefined && staff_id !== '') {
      rows = rows.filter((r) => Number(r.staff_id) === Number(staff_id));
    }
    return rows.map((r) => {
      if (r.status === 'done') return normRow(r);
      const mins = calcAttendanceMinutes(r);
      return { ...normRow(r), worked_minutes: mins.worked_minutes, overtime_minutes: mins.overtime_minutes };
    });
  }

  function insertAttendance(data, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = {
        id: ++state.seq.attendance_logs,
        staff_id: Number(data.staff_id),
        staff_code: String(data.staff_code).toUpperCase(),
        staff_name: String(data.staff_name),
        role: String(data.role),
        shift_label: String(data.shift_label || ''),
        clock_in: data.clock_in || nowIso,
        break_start: data.break_start ?? null,
        break_end: data.break_end ?? null,
        clock_out: data.clock_out ?? null,
        worked_minutes: Math.max(0, Math.round(Number(data.worked_minutes) || 0)),
        overtime_minutes: Math.max(0, Math.round(Number(data.overtime_minutes) || 0)),
        ip_address: String(data.ip_address || ''),
        status: String(data.status || 'working'),
        note: String(data.note || '').trim(),
        adjusted_by_id: data.adjusted_by_id ?? null,
        adjusted_by_name: data.adjusted_by_name ?? null,
        created_at: data.created_at || nowIso,
        updated_at: data.updated_at || nowIso,
      };
      state.attendance_logs.push(row);
      return normRow(row);
    });
  }

  function updateAttendance(id, patch, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = state.attendance_logs.find((r) => r.id === Number(id));
      if (!row) return null;
      const allowed = [
        'shift_label', 'clock_in', 'break_start', 'break_end', 'clock_out',
        'worked_minutes', 'overtime_minutes', 'ip_address', 'status', 'note',
        'adjusted_by_id', 'adjusted_by_name',
      ];
      for (const col of allowed) {
        if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
          row[col] = patch[col] === null ? null : patch[col];
        }
      }
      row.updated_at = nowIso;
      return normRow(row);
    });
  }

  // --- Customers ---
  function listCustomers({ tier = '', q = '' } = {}) {
    const all = state.customers
      .slice()
      .sort((a, b) => (b.total_spent || 0) - (a.total_spent || 0) || (b.visits || 0) - (a.visits || 0) || a.id - b.id)
      .map(normRow);
    const summary = {
      totalCount: all.length,
      vipCount: all.filter((c) => c.tier === 'vip').length,
      totalSpent: all.reduce((acc, c) => acc + (Number(c.total_spent) || 0), 0),
    };
    const tFilter = String(tier || '').trim().toLowerCase();
    const qFold = String(q || '').trim() ? foldVi(String(q).trim()) : '';
    const items = all.filter((c) => {
      if (tFilter && tFilter !== 'all' && c.tier !== tFilter) return false;
      if (qFold && !foldVi(`${c.name} ${c.phone} ${c.favorite_dish} ${c.notes}`).includes(qFold)) return false;
      return true;
    });
    return { items, summary };
  }

  function getCustomerById(id) {
    return normRow(state.customers.find((c) => c.id === Number(id)) || null);
  }

  function insertCustomer(data, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = {
        id: ++state.seq.customers,
        name: String(data.name).trim(),
        phone: String(data.phone || '').trim(),
        visits: Math.max(0, Math.round(Number(data.visits || 0))),
        total_spent: Math.min(MAX_VND, Math.max(0, Math.round(Number(data.total_spent || 0)))),
        points: Math.max(0, Math.round(Number(data.points || 0))),
        tier: String(data.tier || 'regular'),
        favorite_dish: String(data.favorite_dish || '').trim(),
        notes: String(data.notes || '').trim(),
        created_at: nowIso,
        updated_at: nowIso,
      };
      state.customers.push(row);
      return normRow(row);
    });
  }

  function updateCustomer(id, patch, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = state.customers.find((c) => c.id === Number(id));
      if (!row) return null;
      const allowed = ['name', 'phone', 'visits', 'total_spent', 'points', 'tier', 'favorite_dish', 'notes'];
      for (const col of allowed) {
        if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
          if (col === 'visits' || col === 'points') row[col] = Math.max(0, Math.round(Number(patch[col] || 0)));
          else if (col === 'total_spent') row[col] = Math.min(MAX_VND, Math.max(0, Math.round(Number(patch[col] || 0))));
          else row[col] = String(patch[col] ?? '').trim();
        }
      }
      row.updated_at = nowIso;
      return normRow(row);
    });
  }

  function deleteCustomer(id) {
    return autoPersist(() => {
      const idx = state.customers.findIndex((c) => c.id === Number(id));
      if (idx === -1) return false;
      state.customers.splice(idx, 1);
      return true;
    });
  }

  // --- Promotions ---
  function listPromotions({ activeOnly = false, todayDate = '' } = {}) {
    const rows = state.promotions.slice().sort((a, b) => b.active - a.active || b.id - a.id).map(normRow);
    if (!activeOnly) return rows;
    return rows.filter((p) => {
      if (p.active !== 1) return false;
      if (todayDate && p.expires_at && String(p.expires_at) < todayDate) return false;
      return true;
    });
  }

  function getPromotionById(id) {
    return normRow(state.promotions.find((p) => p.id === Number(id)) || null);
  }

  function findPromotionByCode(code) {
    const upper = String(code || '').trim().toUpperCase();
    return normRow(state.promotions.find((p) => String(p.code).toUpperCase() === upper) || null);
  }

  function insertPromotion(data, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const code = String(data.code).trim().toUpperCase();
      if (state.promotions.some((p) => String(p.code).toUpperCase() === code)) {
        throw new Error('UNIQUE constraint failed: promotions.code');
      }
      const row = {
        id: ++state.seq.promotions,
        code,
        name: String(data.name).trim(),
        type: data.type === 'fixed' ? 'fixed' : 'percent',
        value: Math.max(0, Math.round(Number(data.value || 0))),
        min_order: Math.min(MAX_VND, Math.max(0, Math.round(Number(data.min_order || 0)))),
        max_discount:
          data.max_discount === null || data.max_discount === undefined || data.max_discount === ''
            ? null
            : Math.min(MAX_VND, Math.max(0, Math.round(Number(data.max_discount)))),
        expires_at: data.expires_at ? String(data.expires_at).trim() : null,
        used_count: Math.max(0, Math.round(Number(data.used_count || 0))),
        active: data.active === undefined ? 1 : data.active ? 1 : 0,
        created_at: nowIso,
        updated_at: nowIso,
      };
      state.promotions.push(row);
      return normRow(row);
    });
  }

  function updatePromotion(id, patch, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = state.promotions.find((p) => p.id === Number(id));
      if (!row) return null;
      const allowed = ['code', 'name', 'type', 'value', 'min_order', 'max_discount', 'expires_at', 'used_count', 'active'];
      for (const col of allowed) {
        if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
          if (col === 'code') row[col] = String(patch[col]).trim().toUpperCase();
          else if (col === 'active') row[col] = patch[col] ? 1 : 0;
          else if (col === 'type') row[col] = patch[col] === 'fixed' ? 'fixed' : 'percent';
          else if (col === 'value' || col === 'min_order' || col === 'used_count') {
            row[col] = Math.min(MAX_VND, Math.max(0, Math.round(Number(patch[col] || 0))));
          } else if (col === 'max_discount') {
            row[col] =
              patch[col] === null || patch[col] === ''
                ? null
                : Math.min(MAX_VND, Math.max(0, Math.round(Number(patch[col]))));
          } else if (col === 'expires_at') {
            row[col] = patch[col] ? String(patch[col]).trim() : null;
          } else {
            row[col] = String(patch[col] ?? '').trim();
          }
        }
      }
      row.updated_at = nowIso;
      return normRow(row);
    });
  }

  function deletePromotion(id) {
    return autoPersist(() => {
      const idx = state.promotions.findIndex((p) => p.id === Number(id));
      if (idx === -1) return false;
      state.promotions.splice(idx, 1);
      return true;
    });
  }

  // --- Shifts (Z-Report) ---
  function listShifts() {
    const rows = state.shifts
      .slice()
      .sort((a, b) => String(b.opened_at).localeCompare(String(a.opened_at)) || b.id - a.id)
      .map(normRow);
    return {
      current: rows.find((s) => s.status === 'open') || null,
      history: rows.filter((s) => s.status === 'closed'),
      all: rows,
    };
  }

  function getShiftById(id) {
    return normRow(state.shifts.find((s) => s.id === Number(id)) || null);
  }

  // --- Cash Movements & Drawer Events ---
  function insertCashMovement(data, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = {
        id: ++state.seq.cash_movements,
        shift_id: data.shift_id ?? null,
        kind: String(data.kind),
        amount: Math.max(1, Math.round(Number(data.amount) || 0)),
        reason: String(data.reason || '').trim(),
        staff_id: data.staff_id ?? null,
        staff_code: String(data.staff_code || '').trim().toUpperCase(),
        staff_name: String(data.staff_name || '').trim(),
        authorizer_id: data.authorizer_id ?? null,
        authorizer_name: String(data.authorizer_name || '').trim(),
        created_at: data.created_at || nowIso,
      };
      state.cash_movements.push(row);
      return normRow(row);
    });
  }

  function listCashMovements({ shift_id = null, limit = 100 } = {}) {
    const safeLimit = Math.min(500, Math.max(1, Math.round(Number(limit) || 100)));
    return state.cash_movements
      .filter((r) => shift_id === null || shift_id === undefined || Number(r.shift_id) === Number(shift_id))
      .slice()
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id)
      .slice(0, safeLimit)
      .map(normRow);
  }

  function insertDrawerEvent(data, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = {
        id: ++state.seq.drawer_events,
        shift_id: data.shift_id ?? null,
        kind: String(data.kind),
        reason: String(data.reason || '').trim(),
        staff_id: data.staff_id ?? null,
        staff_code: String(data.staff_code || '').trim().toUpperCase(),
        staff_name: String(data.staff_name || '').trim(),
        authorizer_id: data.authorizer_id ?? null,
        authorizer_name: String(data.authorizer_name || '').trim(),
        hardware_mode: String(data.hardware_mode || 'manual_box').trim(),
        escpos_hex: String(data.escpos_hex || '').trim(),
        dispatched: data.dispatched ? 1 : 0,
        created_at: data.created_at || nowIso,
      };
      state.drawer_events.push(row);
      return normRow(row);
    });
  }

  function listDrawerEvents({ shift_id = null, limit = 100 } = {}) {
    const safeLimit = Math.min(500, Math.max(1, Math.round(Number(limit) || 100)));
    return state.drawer_events
      .filter((r) => shift_id === null || shift_id === undefined || Number(r.shift_id) === Number(shift_id))
      .slice()
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id)
      .slice(0, safeLimit)
      .map(normRow);
  }

  // --- Post-Payment Invoice Adjustments ---
  function insertInvoiceAdjustment(data, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = {
        id: ++state.seq.invoice_adjustments,
        invoice_id: Number(data.invoice_id),
        order_id: data.order_id ?? null,
        order_code: String(data.order_code || '').trim(),
        shift_id: data.shift_id ?? null,
        kind: String(data.kind),
        before_total: Math.round(Number(data.before_total) || 0),
        after_total: Math.round(Number(data.after_total) || 0),
        delta_amount: Math.round(Number(data.delta_amount) || 0),
        before_method: String(data.before_method || '').trim(),
        after_method: String(data.after_method || '').trim(),
        refund_amount: Math.max(0, Math.round(Number(data.refund_amount) || 0)),
        refund_method: String(data.refund_method || '').trim(),
        reason: String(data.reason || '').trim(),
        actor_id: data.actor_id ?? null,
        actor_code: String(data.actor_code || '').trim().toUpperCase(),
        actor_name: String(data.actor_name || '').trim(),
        authorizer_id: data.authorizer_id ?? null,
        authorizer_name: String(data.authorizer_name || '').trim(),
        created_at: data.created_at || nowIso,
      };
      state.invoice_adjustments.push(row);
      return normRow(row);
    });
  }

  function listInvoiceAdjustments({ invoice_id = null, limit = 100 } = {}) {
    const safeLimit = Math.min(500, Math.max(1, Math.round(Number(limit) || 100)));
    return state.invoice_adjustments
      .filter((r) => invoice_id === null || invoice_id === undefined || Number(r.invoice_id) === Number(invoice_id))
      .slice()
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id)
      .slice(0, safeLimit)
      .map(normRow);
  }

  function updateInvoiceAdjustmentFields(id, patch) {
    return autoPersist(() => {
      const row = state.invoices.find((inv) => inv.id === Number(id));
      if (!row) return null;
      const allowed = ['status', 'payment_method', 'adjusted_total', 'refunded_total'];
      for (const col of allowed) {
        if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
          row[col] = patch[col];
        }
      }
      return getHydratedInvoice(id);
    });
  }

  // --- QR Version Rotation ---
  function rotateTableQrVersion(id, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const row = state.tables.find((t) => t.id === Number(id));
      if (!row) return null;
      row.qr_token_version = (Number(row.qr_token_version) || 1) + 1;
      row.updated_at = nowIso;
      return normRow(row);
    });
  }

  function rotateAllTablesQrVersion(nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      for (const t of state.tables) {
        t.qr_token_version = (Number(t.qr_token_version) || 1) + 1;
        t.updated_at = nowIso;
      }
      return { updatedCount: state.tables.length, tables: getTablesWithSummary() };
    });
  }

  function computeShiftLiveSummary(shift) {
    if (!shift) {
      return {
        opening_cash: 0,
        total_cash: 0,
        total_transfer: 0,
        total_card: 0,
        cash_in: 0,
        cash_out: 0,
        safe_drop: 0,
        cash_refunds: 0,
        grand_total: 0,
        invoice_count: 0,
        expected_cash: 0,
        movements: [],
        drawer_events: [],
      };
    }
    const endBound = shift.closed_at || null;
    const rows = state.invoices.filter((inv) => {
      if (String(inv.paid_at) < String(shift.opened_at)) return false;
      if (endBound && String(inv.paid_at) > String(endBound)) return false;
      return true;
    });
    let total_cash = 0;
    let gross_cash = 0;
    let total_transfer = 0;
    let total_card = 0;
    let invoice_count = 0;
    for (const r of rows) {
      const orig = Number(r.grand_total) || 0;
      if (r.payment_method === 'cash') gross_cash += orig;
      if (r.status === 'voided') continue;
      invoice_count++;
      const net =
        r.adjusted_total !== null && r.adjusted_total !== undefined
          ? Math.max(0, Number(r.adjusted_total) || 0)
          : Math.max(0, orig - (Number(r.refunded_total) || 0));
      if (r.payment_method === 'cash') total_cash += net;
      else if (r.payment_method === 'transfer') total_transfer += net;
      else if (r.payment_method === 'card') total_card += net;
    }
    const allShiftMovements = state.cash_movements.filter((mv) => Number(mv.shift_id) === Number(shift.id));
    let cash_in = 0;
    let cash_out = 0;
    let safe_drop = 0;
    for (const mv of allShiftMovements) {
      const amt = Number(mv.amount) || 0;
      if (mv.kind === 'cash_in') cash_in += amt;
      else if (mv.kind === 'cash_out') cash_out += amt;
      else if (mv.kind === 'safe_drop') safe_drop += amt;
    }
    const movements = listCashMovements({ shift_id: shift.id, limit: 100 });
    let cash_refunds = 0;
    for (const a of state.invoice_adjustments) {
      if (Number(a.shift_id) === Number(shift.id) && a.refund_method === 'cash') {
        cash_refunds += Number(a.refund_amount) || 0;
      }
    }
    const opening_cash = Number(shift.opening_cash) || 0;
    const expected_cash = opening_cash + gross_cash + cash_in - cash_out - safe_drop - cash_refunds;
    const drawer_events = listDrawerEvents({ shift_id: shift.id, limit: 50 });
    return {
      opening_cash,
      total_cash,
      total_transfer,
      total_card,
      cash_in,
      cash_out,
      safe_drop,
      cash_refunds,
      grand_total: total_cash + total_transfer + total_card,
      invoice_count,
      expected_cash,
      movements,
      drawer_events,
    };
  }

  function insertShift(data) {
    return autoPersist(() => {
      const openDenomJson = typeof data.opening_denominations_json === 'string'
        ? data.opening_denominations_json
        : JSON.stringify(data.opening_denominations || {});
      const closeDenomJson = typeof data.closing_denominations_json === 'string'
        ? data.closing_denominations_json
        : JSON.stringify(data.closing_denominations || {});
      const row = {
        id: ++state.seq.shifts,
        staff_id: data.staff_id ?? null,
        staff_code: data.staff_code ? String(data.staff_code).trim().toUpperCase() : null,
        cashier_name: String(data.cashier_name || 'Thu ngân').trim(),
        shift_label: String(data.shift_label || 'Ca hiện tại').trim(),
        opening_cash: Math.min(MAX_CASH_VND, Math.max(0, Math.round(Number(data.opening_cash || 0)))),
        opening_denominations_json: openDenomJson,
        expected_cash: Math.min(MAX_CASH_VND, Math.max(0, Math.round(Number(data.expected_cash ?? data.opening_cash ?? 0)))),
        counted_cash: data.counted_cash === null || data.counted_cash === undefined ? null : Math.round(Number(data.counted_cash)),
        closing_denominations_json: closeDenomJson,
        variance: data.variance === null || data.variance === undefined ? null : Math.round(Number(data.variance)),
        total_cash: Math.max(0, Math.round(Number(data.total_cash || 0))),
        total_transfer: Math.max(0, Math.round(Number(data.total_transfer || 0))),
        total_card: Math.max(0, Math.round(Number(data.total_card || 0))),
        invoice_count: Math.max(0, Math.round(Number(data.invoice_count || 0))),
        status: data.status === 'closed' ? 'closed' : 'open',
        note: String(data.note || '').trim(),
        opened_at: data.opened_at || new Date().toISOString(),
        closed_at: data.closed_at ?? null,
      };
      state.shifts.push(row);
      return normRow(row);
    });
  }

  function closeShift(id, { counted_cash, closing_denominations = null, note = '', closed_at = new Date().toISOString() } = {}) {
    return autoPersist(() => {
      const row = state.shifts.find((s) => s.id === Number(id));
      if (!row) return null;
      const summary = computeShiftLiveSummary(row);
      const counted = Math.max(0, Math.round(Number(counted_cash ?? summary.expected_cash)));
      row.expected_cash = summary.expected_cash;
      row.counted_cash = counted;
      row.closing_denominations_json = closing_denominations ? JSON.stringify(closing_denominations) : (row.closing_denominations_json || '{}');
      row.variance = counted - summary.expected_cash;
      row.total_cash = summary.total_cash;
      row.total_transfer = summary.total_transfer;
      row.total_card = summary.total_card;
      row.invoice_count = summary.invoice_count;
      row.status = 'closed';
      row.note = String(note || row.note || '').trim();
      row.closed_at = closed_at;
      return normRow(row);
    });
  }

  // --- Modifier Overrides ---
  function listModifierOverrides() {
    return state.modifier_overrides.map(normRow);
  }

  function upsertModifierOverride(id, patch, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      let row = state.modifier_overrides.find((m) => m.id === String(id));
      if (!row) {
        row = { id: String(id), price: null, available: 1, updated_at: nowIso };
        state.modifier_overrides.push(row);
      }
      if (patch.price !== undefined) {
        row.price =
          patch.price === null || patch.price === ''
            ? null
            : Math.min(MAX_VND, Math.max(0, Math.round(Number(patch.price))));
      }
      if (patch.available !== undefined) {
        row.available = patch.available ? 1 : 0;
      }
      row.updated_at = nowIso;
      return normRow(row);
    });
  }

  // --- Dish Recipes (BOM) ---
  function listAllRecipeRows() {
    return state.dish_recipes
      .slice()
      .sort((a, b) => String(a.dish_id).localeCompare(String(b.dish_id)) || a.id - b.id)
      .map(normRow);
  }

  function listRecipesForDish(dishId) {
    const ingMap = new Map(state.ingredients.map((i) => [i.id, i]));
    return state.dish_recipes
      .filter((r) => r.dish_id === String(dishId))
      .sort((a, b) => a.id - b.id)
      .map((r) => {
        const ing = ingMap.get(r.ingredient_id);
        return {
          id: r.id,
          dish_id: r.dish_id,
          ingredient_id: r.ingredient_id,
          qty_per_portion: r.qty_per_portion,
          ingredient_name: ing ? ing.name : '',
          unit: ing ? ing.unit : '',
          unit_cost: ing ? Math.round(Number(ing.unit_cost || 0)) : 0,
          stock_qty: ing ? Math.round(Number(ing.stock_qty || 0) * 100) / 100 : 0,
        };
      });
  }

  function replaceDishRecipe(dishId, lines = []) {
    return autoPersist(() => {
      const targetId = String(dishId);
      state.dish_recipes = state.dish_recipes.filter((r) => r.dish_id !== targetId);
      for (let i = 0; i < lines.length; i++) {
        const ln = lines[i];
        const qty = Math.round(Number(ln.qty_per_portion) * 10000) / 10000;
        if (qty > 0) {
          state.dish_recipes.push({
            id: ++state.seq.dish_recipes,
            dish_id: targetId,
            ingredient_id: Number(ln.ingredient_id),
            qty_per_portion: qty,
          });
        }
      }
      return listRecipesForDish(targetId);
    });
  }

  // --- Audit Logs ---
  function insertAuditLog(entry, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const actorName = String(entry.actor_name || entry.actor || 'Hệ thống').trim() || 'Hệ thống';
      const actorCode = String(entry.actor_code || '').trim().toUpperCase();
      const actorDisplay = actorCode && !actorName.includes(actorCode) ? `${actorCode} · ${actorName}` : actorName;
      const row = {
        id: ++state.seq.audit_logs,
        actor: actorDisplay,
        actor_id: entry.actor_id ?? null,
        actor_code: actorCode,
        actor_name: actorName,
        actor_role: String(entry.actor_role || '').trim(),
        authorizer_id: entry.authorizer_id ?? null,
        authorizer_name: String(entry.authorizer_name || '').trim(),
        ip_address: String(entry.ip_address || '').trim(),
        action: String(entry.action || 'system').trim(),
        entity_type: String(entry.entity_type || '').trim(),
        entity_id: String(entry.entity_id ?? '').trim(),
        detail: String(entry.detail || '').trim(),
        created_at: entry.created_at || nowIso,
      };
      state.audit_logs.push(row);
      return normRow(row);
    });
  }

  function listAuditLogs({ limit = 100, action = '' } = {}) {
    const safeLimit = Math.min(500, Math.max(1, Math.round(Number(limit) || 100)));
    const aTrim = String(action || '').trim();
    return state.audit_logs
      .filter((l) => !aTrim || aTrim === 'all' || l.action === aTrim)
      .slice()
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id)
      .slice(0, safeLimit)
      .map(normRow);
  }

  // --- Kitchen Stations ---
  function listKitchenStations({ activeOnly = false } = {}) {
    return state.kitchen_stations
      .filter((s) => !activeOnly || Number(s.active) === 1)
      .slice()
      .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0) || String(a.id).localeCompare(String(b.id)))
      .map(normRow);
  }

  function getKitchenStationById(id) {
    return normRow(state.kitchen_stations.find((s) => s.id === String(id || '').trim()) || null);
  }

  function insertKitchenStation(data) {
    return autoPersist(() => {
      const id = String(data.id || '').trim().toLowerCase();
      if (state.kitchen_stations.some((s) => s.id === id)) {
        throw new Error('UNIQUE constraint failed: kitchen_stations.id');
      }
      const row = {
        id,
        name: String(data.name || id).trim(),
        short_name: String(data.short_name || data.name || id).trim(),
        color: String(data.color || '#c2410c').trim(),
        sort_order: Math.round(Number(data.sort_order) || 0),
        active: data.active === undefined ? 1 : data.active ? 1 : 0,
      };
      state.kitchen_stations.push(row);
      return normRow(row);
    });
  }

  function updateKitchenStation(id, patch) {
    return autoPersist(() => {
      const row = state.kitchen_stations.find((s) => s.id === String(id || '').trim());
      if (!row) return null;
      const allowed = ['name', 'short_name', 'color', 'sort_order', 'active'];
      for (const col of allowed) {
        if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
          if (col === 'active') row[col] = patch[col] ? 1 : 0;
          else if (col === 'sort_order') row[col] = Math.round(Number(patch[col]) || 0);
          else row[col] = String(patch[col]).trim();
        }
      }
      return normRow(row);
    });
  }

  function deleteKitchenStation(id) {
    return autoPersist(() => {
      const sid = String(id || '').trim();
      for (const m of state.menu_items) {
        if (m.station_id === sid) m.station_id = 'hot';
      }
      const idx = state.kitchen_stations.findIndex((s) => s.id === sid);
      if (idx === -1) return false;
      state.kitchen_stations.splice(idx, 1);
      return true;
    });
  }

  function assignDishesToStation({ item_ids = [], category = '', tab = '', station_id = 'hot' }) {
    return autoPersist(() => {
      const sid = String(station_id || 'hot').trim();
      let updatedCount = 0;
      if (Array.isArray(item_ids) && item_ids.length > 0) {
        const set = new Set(item_ids.map(String));
        for (const m of state.menu_items) {
          if (set.has(String(m.id))) {
            m.station_id = sid;
            updatedCount++;
          }
        }
      } else if (category) {
        for (const m of state.menu_items) {
          if (m.cat === String(category)) {
            m.station_id = sid;
            updatedCount++;
          }
        }
      } else if (tab) {
        for (const m of state.menu_items) {
          if (m.tab === String(tab)) {
            m.station_id = sid;
            updatedCount++;
          }
        }
      }
      return { updatedCount, station_id: sid };
    });
  }

  // --- Group QR Table Sessions (Ephemeral Privacy & 3h Hard TTL) ---
  function getGuestSessionTtlSec() {
    const raw = Number(getSettings().qr_guest_session_ttl_sec);
    if (Number.isFinite(raw) && raw >= 1) return Math.round(raw);
    return 10800;
  }

  function isGuestSessionActiveRow(row, nowIso) {
    const normNow = normalizeIsoTimestamp(nowIso, new Date().toISOString());
    return isGuestRowActiveAt(row, Date.parse(normNow));
  }

  function listGuestSessionsByTable(
    tableCode,
    { includeExpired = false, nowIso = new Date().toISOString() } = {}
  ) {
    const code = String(tableCode || '').trim();
    const normNow = normalizeIsoTimestamp(nowIso, new Date().toISOString());
    const nowMs = Date.parse(normNow);
    return state.table_guest_sessions
      .filter((s) => s.table_code === code && (includeExpired || isGuestRowActiveAt(s, nowMs)))
      .sort((a, b) => a.id - b.id)
      .map(normRow);
  }

  function listActiveGuestSessions(nowIso = new Date().toISOString()) {
    const normNow = normalizeIsoTimestamp(nowIso, new Date().toISOString());
    const nowMs = Date.parse(normNow);
    return state.table_guest_sessions
      .filter((s) => isGuestRowActiveAt(s, nowMs))
      .sort((a, b) => a.id - b.id)
      .map(normRow);
  }

  function getGuestSessionByTokenHash(
    tokenHash,
    { includeExpired = false, nowIso = new Date().toISOString() } = {}
  ) {
    if (!tokenHash) return null;
    const found = state.table_guest_sessions.find((s) => s.guest_token_hash === String(tokenHash)) || null;
    if (!found) return null;
    if (!includeExpired && !isGuestSessionActiveRow(found, nowIso)) return null;
    return normRow(found);
  }

  function insertGuestSession(data, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const tokenHash = String(data.guest_token_hash);
      if (state.table_guest_sessions.some((s) => s.guest_token_hash === tokenHash)) {
        throw new Error('UNIQUE constraint failed: table_guest_sessions.guest_token_hash');
      }
      const normNow = normalizeIsoTimestamp(nowIso, new Date().toISOString());
      const createdAt = normalizeIsoTimestamp(data.created_at, normNow);
      const ttlSec =
        Number.isFinite(Number(data.ttl_sec)) && Number(data.ttl_sec) > 0
          ? Math.round(Number(data.ttl_sec))
          : getGuestSessionTtlSec();
      const createdMs = Date.parse(createdAt);
      const defaultExpiresAt = new Date(
        (Number.isFinite(createdMs) ? createdMs : Date.now()) + ttlSec * 1000
      ).toISOString();
      const expiresAt = normalizeIsoTimestamp(data.expires_at, defaultExpiresAt);
      const qrKid = data.qr_kid !== undefined && data.qr_kid !== null ? Number(data.qr_kid) : null;
      const row = {
        id: ++state.seq.table_guest_sessions,
        table_code: String(data.table_code || '').trim(),
        order_id: data.order_id ?? null,
        party_size: Math.max(1, Math.min(30, Math.round(Number(data.party_size) || 1))),
        guest_token_hash: tokenHash,
        guest_name: String(data.guest_name || 'Khách').trim().slice(0, 32),
        role: data.role === 'host' ? 'host' : 'member',
        created_at: createdAt,
        expires_at: expiresAt,
        revoked_at: normalizeIsoTimestamp(data.revoked_at, null),
        qr_kid: qrKid,
        last_seen_at: normalizeIsoTimestamp(data.last_seen_at, createdAt),
      };
      state.table_guest_sessions.push(row);
      return normRow(row);
    });
  }

  function revokeGuestSession(idOrTokenHash, nowIso = new Date().toISOString()) {
    if (idOrTokenHash === null || idOrTokenHash === undefined || idOrTokenHash === '') return false;
    return autoPersist(() => {
      const normNow = normalizeIsoTimestamp(nowIso, new Date().toISOString());
      const isNumericId =
        typeof idOrTokenHash === 'number' || /^\d+$/.test(String(idOrTokenHash).trim());
      const row = isNumericId
        ? state.table_guest_sessions.find((s) => s.id === Number(idOrTokenHash))
        : state.table_guest_sessions.find((s) => s.guest_token_hash === String(idOrTokenHash));
      if (!row || row.revoked_at) return false;
      row.revoked_at = normNow;
      return true;
    });
  }

  function revokeExpiredGuestSessions(nowIso = new Date().toISOString()) {
    return tx(() => {
      const normNow = normalizeIsoTimestamp(nowIso, new Date().toISOString());
      const nowMs = Date.parse(normNow);
      const expired = [];
      for (const s of state.table_guest_sessions) {
        if (isGuestRowExpiredAt(s, nowMs)) {
          s.revoked_at = normNow;
          expired.push(normRow(s));
        }
      }
      expired.sort((a, b) => a.id - b.id);
      return { count: expired.length, sessions: expired };
    });
  }

  function touchGuestSession(idOrTokenHash, nowIso = new Date().toISOString()) {
    if (idOrTokenHash === null || idOrTokenHash === undefined || idOrTokenHash === '') return null;
    return autoPersist(() => {
      const normNow = normalizeIsoTimestamp(nowIso, new Date().toISOString());
      const isNumericId =
        typeof idOrTokenHash === 'number' || /^\d+$/.test(String(idOrTokenHash).trim());
      const row = isNumericId
        ? state.table_guest_sessions.find((s) => s.id === Number(idOrTokenHash))
        : state.table_guest_sessions.find((s) => s.guest_token_hash === String(idOrTokenHash));
      if (!row || !isGuestSessionActiveRow(row, normNow)) return null;
      // SECURITY INVARIANT: updates last_seen_at ONLY — NEVER extends expires_at (3h hard cap)!
      row.last_seen_at = normNow;
      return normRow(row);
    });
  }

  function verifyGuestSession(tokenHash, { nowIso = new Date().toISOString(), touch = false } = {}) {
    const normNow = normalizeIsoTimestamp(nowIso, new Date().toISOString());
    const row = getGuestSessionByTokenHash(tokenHash, { includeExpired: true, nowIso: normNow });
    if (!row) {
      return { ok: false, code: 'GUEST_SESSION_NOT_FOUND', session: null, remaining_sec: 0 };
    }
    if (row.revoked_at) {
      return { ok: false, code: 'GUEST_SESSION_REVOKED', session: row, remaining_sec: 0 };
    }
    const nowMs = Date.parse(normNow);
    const expMs = row.expires_at ? Date.parse(row.expires_at) : NaN;
    if (!Number.isFinite(expMs) || expMs <= nowMs) {
      return { ok: false, code: 'GUEST_SESSION_EXPIRED', session: row, remaining_sec: 0 };
    }
    let session = row;
    if (touch) {
      const touched = touchGuestSession(row.id, normNow);
      if (touched) session = touched;
    }
    const remaining_sec =
      Number.isFinite(expMs) && Number.isFinite(nowMs)
        ? Math.max(0, Math.floor((expMs - nowMs) / 1000))
        : 0;
    return { ok: true, code: 'OK', session, remaining_sec };
  }

  const extendOrVerifyGuestSession = verifyGuestSession;

  function updateGroupPartySize(tableCode, partySize) {
    return autoPersist(() => {
      const code = String(tableCode || '').trim();
      const n = Math.max(1, Math.min(30, Math.round(Number(partySize) || 1)));
      for (const s of state.table_guest_sessions) {
        if (s.table_code === code) s.party_size = n;
      }
      return listGuestSessionsByTable(code);
    });
  }

  function linkGuestSessionsToOrder(tableCode, orderId) {
    return autoPersist(() => {
      const code = String(tableCode || '').trim();
      for (const s of state.table_guest_sessions) {
        if (s.table_code === code && s.order_id == null) s.order_id = Number(orderId);
      }
    });
  }

  function purgeGroupSessionsForOrder(orderId, tableCode = null) {
    return autoPersist(() => {
      if (orderId !== null && orderId !== undefined) {
        for (const it of state.order_items) {
          if (Number(it.order_id) === Number(orderId)) {
            it.guest_session_id = null;
            it.guest_label = null;
          }
        }
        state.table_guest_sessions = state.table_guest_sessions.filter((s) => Number(s.order_id) !== Number(orderId));
      }
      if (tableCode) {
        state.table_guest_sessions = state.table_guest_sessions.filter((s) => s.table_code !== String(tableCode).trim());
      }
    });
  }

  // --- Multi-Language Local AI Translation Cache (i18n_translations) ---
  function getTranslation(cacheKey) {
    if (!cacheKey || !Array.isArray(state.i18n_translations)) return null;
    const hit = state.i18n_translations.find((r) => r && r.cache_key === String(cacheKey));
    return hit ? normRow(hit) : null;
  }

  function getTranslationsBulk(cacheKeys = []) {
    const out = {};
    if (!Array.isArray(cacheKeys) || cacheKeys.length === 0 || !Array.isArray(state.i18n_translations)) return out;
    const wanted = new Set(cacheKeys.map((k) => String(k || '')).filter(Boolean));
    for (const r of state.i18n_translations) {
      if (r && wanted.has(r.cache_key)) {
        out[r.cache_key] = normRow(r);
      }
    }
    return out;
  }

  function upsertTranslation(entry, nowIso = new Date().toISOString()) {
    if (!entry || !entry.cache_key || String(entry.cache_key).trim() === '') {
      throw new Error('i18n_translations entry requires non-empty cache_key');
    }
    return autoPersist(() => {
      if (!Array.isArray(state.i18n_translations)) state.i18n_translations = [];
      const rec = {
        cache_key: String(entry.cache_key).trim(),
        src_lang: String(entry.src_lang || 'vi').trim().toLowerCase(),
        tgt_lang: String(entry.tgt_lang || 'en').trim().toLowerCase(),
        source_text: String(entry.source_text ?? ''),
        translated_text: String(entry.translated_text ?? ''),
        context: String(entry.context || 'general').trim() || 'general',
        engine: String(entry.engine || 'local-lexicon').trim() || 'local-lexicon',
        glossary_ver: String(entry.glossary_ver || 'v1').trim() || 'v1',
        updated_at: entry.updated_at || nowIso,
      };
      const idx = state.i18n_translations.findIndex((r) => r && r.cache_key === rec.cache_key);
      if (idx >= 0) state.i18n_translations[idx] = rec;
      else state.i18n_translations.push(rec);
      return normRow(rec);
    });
  }

  function listTranslations({ tgtLang = '', srcLang = '', context = '', engine = '', limit = 500 } = {}) {
    if (!Array.isArray(state.i18n_translations)) return [];
    const safeLimit = Math.min(2000, Math.max(1, Math.round(Number(limit) || 500)));
    const tl = tgtLang ? String(tgtLang).trim().toLowerCase() : '';
    const sl = srcLang ? String(srcLang).trim().toLowerCase() : '';
    const ctx = context ? String(context).trim() : '';
    const eng = engine ? String(engine).trim() : '';
    return state.i18n_translations
      .filter((r) => {
        if (!r) return false;
        if (tl && r.tgt_lang !== tl) return false;
        if (sl && r.src_lang !== sl) return false;
        if (ctx && r.context !== ctx) return false;
        if (eng && r.engine !== eng) return false;
        return true;
      })
      .sort((a, b) => {
        const cmp = String(b.updated_at || '').localeCompare(String(a.updated_at || ''));
        return cmp !== 0 ? cmp : String(a.cache_key || '').localeCompare(String(b.cache_key || ''));
      })
      .slice(0, safeLimit)
      .map(normRow);
  }

  function getTranslationStats() {
    const rows = Array.isArray(state.i18n_translations) ? state.i18n_translations : [];
    const byLang = {};
    const byEngine = {};
    const byContext = {};
    let lastUpdatedAt = null;
    for (const r of rows) {
      if (!r) continue;
      byLang[r.tgt_lang] = (byLang[r.tgt_lang] || 0) + 1;
      byEngine[r.engine] = (byEngine[r.engine] || 0) + 1;
      byContext[r.context] = (byContext[r.context] || 0) + 1;
      if (r.updated_at && (!lastUpdatedAt || String(r.updated_at) > String(lastUpdatedAt))) {
        lastUpdatedAt = r.updated_at;
      }
    }
    return {
      total: rows.length,
      byLang,
      byEngine,
      byContext,
      lastUpdatedAt,
    };
  }

  // --- QR Key Ring Metadata (STRICTLY NON-SECRET — ZERO private keys / server_pepper!) ---
  function normalizeQrKeyMetaInput(entry, nowIso) {
    const kid = Math.floor(Number(entry?.kid));
    if (!Number.isFinite(kid) || kid < 1) {
      throw new RangeError('qr_key_ring entry requires positive integer kid');
    }
    const purpose = String(entry?.purpose || '').trim();
    if (purpose !== 'table_qr' && purpose !== 'employee_badge') {
      throw new RangeError(`Invalid qr_key_ring purpose: "${purpose}"`);
    }
    const status = String(entry?.status || '').trim();
    if (status !== 'active' && status !== 'grace' && status !== 'revoked') {
      throw new RangeError(`Invalid qr_key_ring status: "${status}"`);
    }
    return {
      kid,
      purpose,
      status,
      created_at: entry.created_at ? String(entry.created_at) : nowIso,
      grace_until: entry.grace_until ? String(entry.grace_until) : null,
      revoked_at: entry.revoked_at ? String(entry.revoked_at) : null,
    };
  }

  function upsertQrKeyMeta(entry, nowIso = new Date().toISOString()) {
    const clean = normalizeQrKeyMetaInput(entry, nowIso);
    return autoPersist(() => {
      if (!Array.isArray(state.qr_key_ring)) state.qr_key_ring = [];
      const idx = state.qr_key_ring.findIndex((r) => r && Number(r.kid) === clean.kid);
      if (idx >= 0) state.qr_key_ring[idx] = clean;
      else state.qr_key_ring.push(clean);
      return normRow(clean);
    });
  }

  function getQrKeyMeta(kid) {
    const id = Math.floor(Number(kid));
    if (!Number.isFinite(id) || id < 1 || !Array.isArray(state.qr_key_ring)) return null;
    const hit = state.qr_key_ring.find((r) => r && Number(r.kid) === id);
    return hit ? normRow(hit) : null;
  }

  function listQrKeyMeta({ purpose = '', status = '' } = {}) {
    if (!Array.isArray(state.qr_key_ring)) return [];
    const p = purpose ? String(purpose).trim() : '';
    const st = status ? String(status).trim() : '';
    return state.qr_key_ring
      .filter((r) => {
        if (!r) return false;
        if (p && r.purpose !== p) return false;
        if (st && r.status !== st) return false;
        return true;
      })
      .sort((a, b) => Number(b.kid) - Number(a.kid))
      .map(normRow);
  }

  function syncQrKeyRing(entries = [], { replace = true, nowIso = new Date().toISOString() } = {}) {
    return tx(() => {
      if (!Array.isArray(state.qr_key_ring)) state.qr_key_ring = [];
      const normalized = (Array.isArray(entries) ? entries : []).map((e) => normalizeQrKeyMetaInput(e, nowIso));
      if (replace) {
        const byKid = new Map();
        for (const item of normalized) {
          byKid.set(item.kid, item);
        }
        state.qr_key_ring = Array.from(byKid.values());
      } else {
        for (const item of normalized) {
          const idx = state.qr_key_ring.findIndex((r) => r && Number(r.kid) === item.kid);
          if (idx >= 0) state.qr_key_ring[idx] = item;
          else state.qr_key_ring.push(item);
        }
      }
      return listQrKeyMeta();
    });
  }

  // --- Pay-at-Table QR Payments ---
  function listQrPayments({ order_id = null, status = '', limit = 200 } = {}) {
    const safeLimit = Math.min(500, Math.max(1, Math.round(Number(limit) || 200)));
    return state.qr_payments
      .filter((p) => {
        if (order_id !== null && order_id !== undefined && Number(p.order_id) !== Number(order_id)) return false;
        if (status && status !== 'all' && p.status !== String(status)) return false;
        return true;
      })
      .slice()
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id)
      .slice(0, safeLimit)
      .map(normRow);
  }

  function getQrPaymentById(id) {
    return normRow(state.qr_payments.find((p) => p.id === Number(id)) || null);
  }

  function getQrPaymentByRef(ref) {
    const r = String(ref || '').trim().toUpperCase();
    if (!r) return null;
    return normRow(state.qr_payments.find((p) => String(p.transfer_ref || '').toUpperCase() === r) || null);
  }

  function insertQrPayment(data, nowIso = new Date().toISOString()) {
    return autoPersist(() => {
      const ref = String(data.transfer_ref).trim().toUpperCase();
      if (state.qr_payments.some((p) => String(p.transfer_ref || '').toUpperCase() === ref)) {
        throw new Error('UNIQUE constraint failed: qr_payments.transfer_ref');
      }
      const itemIdsJson = typeof data.item_ids_json === 'string'
        ? data.item_ids_json
        : JSON.stringify(Array.isArray(data.item_ids) ? data.item_ids : []);
      const row = {
        id: ++state.seq.qr_payments,
        order_id: Number(data.order_id),
        order_code: String(data.order_code || ''),
        table_code: String(data.table_code || ''),
        split_mode: String(data.split_mode || 'full'),
        part_label: String(data.part_label || ''),
        amount: Math.max(1, Math.round(Number(data.amount) || 0)),
        transfer_ref: ref,
        item_ids_json: itemIdsJson,
        status: String(data.status || 'pending_verify'),
        source: String(data.source || 'guest_claim'),
        note: String(data.note || '').trim(),
        created_at: data.created_at || nowIso,
        verified_at: null,
        verified_by_id: null,
        verified_by_name: null,
      };
      state.qr_payments.push(row);
      return normRow(row);
    });
  }

  function updateQrPayment(id, patch) {
    return autoPersist(() => {
      const row = state.qr_payments.find((p) => p.id === Number(id));
      if (!row) return null;
      const allowed = ['status', 'note', 'verified_at', 'verified_by_id', 'verified_by_name', 'source'];
      for (const col of allowed) {
        if (Object.prototype.hasOwnProperty.call(patch, col) && patch[col] !== undefined) {
          row[col] = patch[col];
        }
      }
      return normRow(row);
    });
  }

  // --- Initial Seeding ---
  tx(() => {
    const nowIso = (seedNow instanceof Date ? seedNow : new Date(seedNow || Date.now())).toISOString();
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
      if (!Object.prototype.hasOwnProperty.call(state.settings, k)) {
        state.settings[k] = v;
      }
    }
    if (state.kitchen_stations.length === 0) {
      for (const st of SEED_KITCHEN_STATIONS) {
        insertKitchenStation(st);
      }
    }
    if (state.tables.length === 0) {
      for (let i = 0; i < SEED_TABLES.length; i++) {
        insertTable({ ...SEED_TABLES[i], nowIso });
      }
    }
    if (state.menu_items.length === 0) {
      for (let i = 0; i < SEED_MENU_ITEMS.length; i++) {
        const m = SEED_MENU_ITEMS[i];
        insertMenuItem(
          {
            ...m,
            cost_price: m.cost_price ?? defaultDishCostPrice(m.price),
            allergens: m.allergens || SEED_DISH_ALLERGENS[m.id] || [],
            station_id: m.station_id || inferDishStationId(m),
          },
          nowIso
        );
      }
    } else if (state.settings.menu_seed_bia_ruou_v1 !== '1') {
      const existingIds = new Set(state.menu_items.map((x) => x.id));
      for (let i = 0; i < SEED_MENU_ITEMS.length; i++) {
        const m = SEED_MENU_ITEMS[i];
        if (m.tab !== 'Bia & Rượu' || existingIds.has(m.id)) continue;
        insertMenuItem(
          {
            ...m,
            cost_price: m.cost_price ?? defaultDishCostPrice(m.price),
            allergens: m.allergens || SEED_DISH_ALLERGENS[m.id] || [],
            station_id: m.station_id || inferDishStationId(m),
          },
          nowIso
        );
      }
      state.settings.menu_seed_bia_ruou_v1 = '1';
    }
    if (state.invoices.length === 0) {
      const historical = buildHistoricalSeed(seedNow || new Date());
      for (let i = 0; i < historical.length; i++) {
        insertInvoiceWithItems(historical[i].invoice, historical[i].items);
      }
    }
    if (state.ingredients.length === 0) {
      const seededIds = [];
      for (let i = 0; i < SEED_INGREDIENTS.length; i++) {
        const created = insertIngredient(SEED_INGREDIENTS[i], nowIso);
        seededIds.push(created.id);
      }
      const nowMs = Date.parse(nowIso);
      const seedLogs = [
        { ingredient_id: seededIds[0], delta_qty: 6, reason: 'import', note: 'Nhập hàng đầu ngày', created_at: new Date(nowMs - 6 * 3600000).toISOString() },
        { ingredient_id: seededIds[0], delta_qty: -3.5, reason: 'usage', note: 'Xuất bếp ca trưa', created_at: new Date(nowMs - 2 * 3600000).toISOString() },
        { ingredient_id: seededIds[1], delta_qty: -4, reason: 'usage', note: 'Xuất bếp quầy phở', created_at: new Date(nowMs - 3 * 3600000).toISOString() },
        { ingredient_id: seededIds[8], delta_qty: -0.5, reason: 'waste', note: 'Hao hụt phân loại', created_at: new Date(nowMs - 1 * 3600000).toISOString() },
      ];
      for (const lg of seedLogs) {
        if (lg.ingredient_id) insertInventoryLog(lg, lg.created_at);
      }
    }
    if (state.dish_recipes.length === 0) {
      const ingByName = new Map(state.ingredients.map((x) => [x.name, x.id]));
      const dishIds = new Set(state.menu_items.map((x) => x.id));
      for (const [dId, lines] of Object.entries(SEED_RECIPES)) {
        if (!dishIds.has(dId)) continue;
        const resolved = [];
        for (const ln of lines) {
          const iId = ingByName.get(ln.ingredient);
          if (iId) resolved.push({ ingredient_id: iId, qty_per_portion: ln.qty });
        }
        if (resolved.length) replaceDishRecipe(dId, resolved);
      }
    }
    if (state.staff.length === 0) {
      for (const s of SEED_STAFF) insertStaff(s, nowIso);
    } else if (!state.staff.some((s) => s.role === 'owner')) {
      const nv00Seed = SEED_STAFF.find((s) => s.role === 'owner');
      if (nv00Seed) {
        const codeTaken = state.staff.some((s) => String(s.staff_code || '').toUpperCase() === nv00Seed.staff_code);
        insertStaff(
          {
            ...nv00Seed,
            staff_code: codeTaken ? nextStaffCode() : nv00Seed.staff_code,
          },
          nowIso
        );
      }
    }
    if (state.role_permissions.length === 0) {
      const defaults = security.DEFAULT_ROLE_PERMISSIONS || {};
      const roles = security.CONFIGURABLE_ROLES || ['manager', 'cashier', 'chef', 'kitchen', 'hall'];
      for (const r of roles) {
        setRolePermissions(r, defaults[r] || [], { updated_by_name: 'system', nowIso });
      }
    }
    if (state.customers.length === 0) {
      for (const c of SEED_CUSTOMERS) insertCustomer(c, nowIso);
    }
    if (state.promotions.length === 0) {
      for (const p of SEED_PROMOTIONS) insertPromotion(p, nowIso);
    }
    if (state.shifts.length === 0) {
      const initShifts = buildInitialShifts(seedNow || new Date());
      for (const sh of initShifts) insertShift(sh);
    }
    if (state.audit_logs.length === 0) {
      const initLogs = buildInitialAuditLogs(seedNow || new Date());
      for (const al of initLogs) insertAuditLog(al, al.created_at);
    }
    if (state.attendance_logs.length === 0) {
      const initAtt = buildInitialAttendance(listStaff().items, seedNow || new Date());
      for (const a of initAtt) insertAttendance(a, a.created_at);
    }
  });

  function ping() {
    return Boolean(state && typeof state === 'object');
  }

  function runIntegrityCheck() {
    const checked_at = new Date().toISOString();
    const issues = [];
    const expectedArrays = [
      'tables', 'kitchen_stations', 'menu_items', 'ingredients', 'dish_recipes',
      'inventory_logs', 'staff', 'role_permissions', 'attendance_logs', 'customers',
      'promotions', 'shifts', 'cash_movements', 'drawer_events', 'reservations',
      'orders', 'order_items', 'invoices', 'invoice_items', 'invoice_adjustments',
      'qr_payments', 'alerts', 'modifier_overrides', 'table_guest_sessions', 'i18n_translations', 'qr_key_ring', 'audit_logs',
    ];
    for (const key of expectedArrays) {
      if (!Array.isArray(state[key])) {
        issues.push(`Collection "${key}" is missing or not an array`);
      }
    }
    let db_size_bytes = 0;
    if (jsonPath) {
      try {
        if (fs.existsSync(jsonPath)) db_size_bytes = fs.statSync(jsonPath).size;
      } catch (_) {}
    }
    return {
      ok: issues.length === 0,
      storage: 'json',
      sqlite_version: null,
      integrity: issues.length === 0 ? 'ok' : 'error',
      integrity_messages: issues.length === 0 ? ['ok'] : issues,
      foreign_key_issues: [],
      db_size_bytes,
      wal_size_bytes: 0,
      checked_at,
    };
  }

  function pruneExpiredIdempotencyKeys(nowIso = new Date().toISOString()) {
    if (!Array.isArray(state.idempotency_keys)) return 0;
    const before = state.idempotency_keys.length;
    state.idempotency_keys = state.idempotency_keys.filter((r) => r && String(r.expires_at) > String(nowIso));
    const removed = before - state.idempotency_keys.length;
    if (removed > 0 && txDepth === 0) persistNow();
    return removed;
  }

  function getIdempotencyKey(key) {
    if (!key || !Array.isArray(state.idempotency_keys)) return null;
    const nowIso = new Date().toISOString();
    const hit = state.idempotency_keys.find((r) => r && r.key === String(key) && String(r.expires_at) > nowIso);
    return hit ? structuredClone(hit) : null;
  }

  function saveIdempotencyKey({ key, method, path: reqPath, request_hash, status_code, response_json, created_at, expires_at }) {
    return autoPersist(() => {
      if (!Array.isArray(state.idempotency_keys)) state.idempotency_keys = [];
      const nowIso = created_at || new Date().toISOString();
      const expIso = expires_at || new Date(Date.now() + 24 * 3600 * 1000).toISOString();
      const idx = state.idempotency_keys.findIndex((r) => r && r.key === String(key));
      const rec = {
        key: String(key),
        method: String(method).toUpperCase(),
        path: String(reqPath),
        request_hash: String(request_hash),
        status_code: Math.round(Number(status_code) || 200),
        response_json: typeof response_json === 'string' ? response_json : JSON.stringify(response_json),
        created_at: nowIso,
        expires_at: expIso,
      };
      if (idx >= 0) state.idempotency_keys[idx] = rec;
      else state.idempotency_keys.push(rec);
    });
  }

  const JSON_BACKUP_KEYS = [
    'tables', 'kitchen_stations', 'menu_items', 'ingredients', 'dish_recipes',
    'inventory_logs', 'staff', 'role_permissions', 'attendance_logs', 'customers',
    'promotions', 'shifts', 'cash_movements', 'drawer_events', 'reservations',
    'orders', 'order_items', 'invoices', 'invoice_items', 'invoice_adjustments',
    'qr_payments', 'alerts', 'modifier_overrides', 'table_guest_sessions', 'i18n_translations', 'audit_logs',
  ];

  function exportFullBackup({ includeAuth = false } = {}) {
    const data = {
      settings: getSettings(),
    };
    for (const key of JSON_BACKUP_KEYS) {
      const rows = Array.isArray(state[key]) ? state[key] : [];
      if (key === 'staff' && !includeAuth) {
        data[key] = rows.map(({ pin_hash: _ph, pin_salt: _ps, ...rest }) => structuredClone(rest));
      } else if (key === 'table_guest_sessions' && !includeAuth) {
        data[key] = rows.map(({ guest_token_hash: _gth, ...rest }) => structuredClone(rest));
      } else {
        data[key] = structuredClone(rows);
      }
    }
    return data;
  }

  function createSqliteSnapshot() {
    const err = new Error('SQLite binary snapshot is unavailable in JSON fallback mode');
    err.code = 'JSON_FALLBACK_UNSUPPORTED';
    throw err;
  }

  function restoreFullBackup(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      const err = new Error('Dữ liệu khôi phục (data) phải là một object hợp lệ');
      err.code = 'INVALID_BACKUP_DATA';
      err.status = 400;
      throw err;
    }
    if (data.settings !== undefined && (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings))) {
      const err = new Error('Trường settings trong bản sao lưu phải là một object hợp lệ');
      err.code = 'INVALID_BACKUP_DATA';
      err.status = 400;
      throw err;
    }
    for (const key of JSON_BACKUP_KEYS) {
      if (data[key] === undefined) continue;
      if (!Array.isArray(data[key])) {
        const err = new Error(`Bảng "${key}" trong bản sao lưu phải là một mảng hợp lệ`);
        err.code = 'INVALID_BACKUP_DATA';
        err.status = 400;
        throw err;
      }
      for (let i = 0; i < data[key].length; i++) {
        const rawRow = data[key][i];
        if (!rawRow || typeof rawRow !== 'object' || Array.isArray(rawRow)) {
          const err = new Error(`Dòng ${i} của bảng "${key}" không phải là object hợp lệ`);
          err.code = 'INVALID_BACKUP_DATA';
          err.status = 400;
          throw err;
        }
      }
    }
    if (Array.isArray(data.staff)) {
      const hasActiveOwner = data.staff.some(
        (s) => s && String(s.role || '').toLowerCase() === 'owner' && Number(s.active ?? 1) !== 0
      );
      if (!hasActiveOwner) {
        const err = new Error('Bản sao lưu phải có ít nhất 1 tài khoản Chủ quán (owner) đang hoạt động');
        err.code = 'INVALID_BACKUP_DATA';
        err.status = 400;
        throw err;
      }
    }
    return tx(() => {
      const counts = {};
      const authById = new Map();
      const authByCode = new Map();
      for (const s of state.staff || []) {
        if (!s) continue;
        authById.set(Number(s.id), s);
        if (s.staff_code) authByCode.set(String(s.staff_code).toUpperCase(), s);
      }
      if (data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)) {
        state.settings = Object.assign({}, DEFAULT_SETTINGS, data.settings);
        counts.settings = Object.keys(data.settings).length;
      }
      for (const key of JSON_BACKUP_KEYS) {
        if (!Array.isArray(data[key])) continue;
        let rows = structuredClone(data[key]);
        if (key === 'staff') {
          rows = rows.map((row) => {
            if (!row) return row;
            const next = Object.assign({}, row);
            if (!next.pin_hash || !next.pin_salt) {
              const prev =
                (next.id !== undefined && authById.get(Number(next.id))) ||
                (next.staff_code && authByCode.get(String(next.staff_code).toUpperCase())) ||
                null;
              if (prev && prev.pin_hash && prev.pin_salt) {
                next.pin_hash = prev.pin_hash;
                next.pin_salt = prev.pin_salt;
              } else {
                const { hash, salt } = hashPin(String(crypto.randomInt(100000, 1000000)));
                next.pin_hash = hash;
                next.pin_salt = salt;
                next.must_change_pin = 1;
              }
            }
            if (next.badge_version == null) next.badge_version = 1;
            next.badge_id = next.badge_id != null ? (String(next.badge_id).trim() || null) : null;
            if (next.badge_issued_at === undefined) next.badge_issued_at = null;
            if (next.badge_revoked_at === undefined) next.badge_revoked_at = null;
            if (next.badge_issued_by === undefined) next.badge_issued_by = null;
            return next;
          });
        } else if (key === 'table_guest_sessions') {
          const fallbackNow = new Date().toISOString();
          rows = rows.map((row) => {
            if (!row) return row;
            const next = Object.assign({}, row);
            if (!next.guest_token_hash) {
              next.guest_token_hash = crypto.randomBytes(32).toString('hex');
              next.revoked_at = normalizeIsoTimestamp(next.revoked_at, null) || fallbackNow;
            }
            if (next.created_at) {
              next.created_at = normalizeIsoTimestamp(next.created_at, next.created_at);
            }
            const normExp = normalizeIsoTimestamp(next.expires_at, null);
            next.expires_at = normExp || computeFallbackGuestExpiresAt(next.created_at);
            next.revoked_at = normalizeIsoTimestamp(next.revoked_at, null);
            if (next.qr_kid === undefined) next.qr_kid = null;
            next.last_seen_at = normalizeIsoTimestamp(next.last_seen_at, next.created_at || null);
            return next;
          });
        } else if (key === 'i18n_translations') {
          const fallbackNow = new Date().toISOString();
          rows = rows.map((row) => {
            if (!row) return row;
            const next = Object.assign({}, row);
            if (next.context == null || next.context === '') next.context = 'general';
            if (next.glossary_ver == null || next.glossary_ver === '') next.glossary_ver = 'v1';
            if (next.updated_at == null || next.updated_at === '') next.updated_at = fallbackNow;
            return next;
          });
        }
        state[key] = rows;
        counts[key] = rows.length;
        if (key !== 'menu_items' && key !== 'kitchen_stations' && key !== 'role_permissions' && key !== 'modifier_overrides' && key !== 'i18n_translations') {
          let maxId = 0;
          for (const r of rows) {
            const nid = Number(r && r.id);
            if (Number.isFinite(nid) && nid > maxId) maxId = nid;
          }
          if (maxId > 0) state.seq[key] = Math.max(Number(state.seq[key]) || 0, maxId);
        }
      }
      return counts;
    });
  }

  function close() {}

  return {
    engine: 'json',
    dbPath,
    jsonPath,
    rawDb: null,
    tx,
    close,
    getSettings,
    updateSettings,
    listTablesRaw,
    getTableById,
    findTableByCode,
    getTablesWithSummary,
    getTableSummaryById,
    insertTable,
    updateTable,
    deleteTable,
    listMenuItems,
    getMenuItemById,
    insertMenuItem,
    updateMenuItem,
    resetAllMenuStock,
    softDeleteMenuItem,
    nextOrderCode,
    nextInvoiceCode,
    nextReservationCode,
    getOpenOrderByTableId,
    getOpenOrderByReservationId,
    getOrderRaw,
    listOrderItems,
    getHydratedOrder,
    listHydratedOrders,
    insertOrder,
    updateOrder,
    getOrderItemById,
    insertOrderItem,
    updateOrderItem,
    queryOpenOrderItemsForBatch,
    listAlerts,
    getAlertById,
    findPendingAlert,
    insertAlert,
    updateAlert,
    resolveAlertsForTable,
    listReservations,
    getReservationById,
    insertReservation,
    updateReservation,
    insertInvoiceWithItems,
    getHydratedInvoice,
    queryInvoicesForPeriod,
    queryAllInvoicesSummary,
    listInvoicesFiltered,
    listIngredients,
    getIngredientById,
    insertIngredient,
    updateIngredient,
    insertInventoryLog,
    listInventoryLogs,
    listStaff,
    getStaffById,
    getStaffAuthById,
    getStaffAuthByCode,
    listManagerAuthRows,
    nextStaffCode,
    insertStaff,
    updateStaff,
    getRolePermissionsMap,
    setRolePermissions,
    updateStaffCustomPermissions,
    recordStaffLoginFailure,
    resetStaffLoginFailures,
    updateStaffPin,
    deleteStaff,
    issueStaffBadge,
    revokeStaffBadge,
    getStaffBadgeMeta,
    createSession,
    getSessionByTokenHash,
    revokeSession,
    revokeOtherSessionsForStaff,
    revokeAllSessionsForStaff,
    listActiveSessions,
    getSessionByRef,
    revokeSessionByRef,
    revokeAllSessions,
    ping,
    runIntegrityCheck,
    getIdempotencyKey,
    saveIdempotencyKey,
    pruneExpiredIdempotencyKeys,
    exportFullBackup,
    createSqliteSnapshot,
    restoreFullBackup,
    listLiveAttendance,
    getOpenAttendanceForStaff,
    getAttendanceById,
    listAttendance,
    insertAttendance,
    updateAttendance,
    listCustomers,
    getCustomerById,
    insertCustomer,
    updateCustomer,
    deleteCustomer,
    listPromotions,
    getPromotionById,
    findPromotionByCode,
    insertPromotion,
    updatePromotion,
    deletePromotion,
    listShifts,
    getShiftById,
    computeShiftLiveSummary,
    insertShift,
    closeShift,
    insertCashMovement,
    listCashMovements,
    insertDrawerEvent,
    listDrawerEvents,
    insertInvoiceAdjustment,
    listInvoiceAdjustments,
    updateInvoiceAdjustmentFields,
    rotateTableQrVersion,
    rotateAllTablesQrVersion,
    listModifierOverrides,
    upsertModifierOverride,
    listAllRecipeRows,
    listRecipesForDish,
    replaceDishRecipe,
    insertAuditLog,
    listAuditLogs,
    listKitchenStations,
    getKitchenStationById,
    insertKitchenStation,
    updateKitchenStation,
    deleteKitchenStation,
    assignDishesToStation,
    listGuestSessionsByTable,
    listActiveGuestSessions,
    getGuestSessionByTokenHash,
    insertGuestSession,
    revokeGuestSession,
    revokeExpiredGuestSessions,
    touchGuestSession,
    verifyGuestSession,
    extendOrVerifyGuestSession,
    updateGroupPartySize,
    linkGuestSessionsToOrder,
    purgeGroupSessionsForOrder,
    getTranslation,
    getTranslationsBulk,
    upsertTranslation,
    listTranslations,
    getTranslationStats,
    upsertQrKeyMeta,
    getQrKeyMeta,
    listQrKeyMeta,
    syncQrKeyRing,
    listQrPayments,
    getQrPaymentById,
    getQrPaymentByRef,
    insertQrPayment,
    updateQrPayment,
  };
}

function createDatabase(options = {}) {
  const opts =
    typeof options === 'string'
      ? { dbPath: options }
      : options && typeof options === 'object'
      ? options
      : {};
  const dbPath = resolveDbPath(opts.dbPath);
  if (!opts.forceJsonFallback) {
    let DatabaseSync;
    try {
      ({ DatabaseSync } = require('node:sqlite'));
    } catch (err) {
      const isMissingSqlite =
        err &&
        (err.code === 'MODULE_NOT_FOUND' || err.code === 'ERR_UNKNOWN_BUILTIN_MODULE') &&
        /node:sqlite/i.test(String(err.message || ''));
      if (!isMissingSqlite) {
        throw err;
      }
      console.warn(
        '[Hương Việt] node:sqlite không khả dụng trên phiên bản Node này — chuyển sang chế độ lưu trữ JSON nguyên tử:',
        err.message
      );
      return createJsonFallbackStore(dbPath, opts.seedNow);
    }
    // Never silently fall back to an empty JSON DB on SQLite corruption/lock/migration errors!
    return createSqliteStore(DatabaseSync, dbPath, opts.seedNow);
  }
  return createJsonFallbackStore(dbPath, opts.seedNow);
}

module.exports = {
  createDatabase,
  createDb: createDatabase,
  initDb: createDatabase,
  resolveDbPath,
  getBusinessClock,
  calcOrderTotals,
  calcAttendanceMinutes,
  sanitizeStaff,
  DEMO_STAFF_PINS,
  SEED_KITCHEN_STATIONS,
  inferDishStationId,
  chunkedInQuery,
  normalizeTableCode,
  foldVi,
  MAX_VND,
  MAX_ORDER_VND,
  MAX_CASH_VND,
  MAX_ITEMS_PER_REQUEST,
  MAX_LINES_PER_ORDER,
  MIN_SORT_ORDER,
  MAX_SORT_ORDER,
  DEFAULT_SETTINGS,
  SEED_TABLES,
  SEED_MENU_ITEMS,
  buildHistoricalSeed,
};
