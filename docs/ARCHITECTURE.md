# Kiến trúc Hệ thống — Hương Việt Full-Stack POS v2.2

## 1. Triết lý thiết kế (Zero-Dependency Native Node.js 22)

Hương Việt chạy **100% trên API gốc của Node.js 22** — không `express`, không `socket.io`, không `sqlite3` bindings, không `xlsx`, `bcrypt` hay `qrcode` từ npm:

| Thành phần | Mô-đun / Chuẩn kỹ thuật | Tệp nguồn |
| :--- | :--- | :--- |
| HTTP, Dual-Port & Security Headers | `node:http`, stealth `404`, ETag, realpath, CSP/HSTS, `/robots.txt` | `server.js` |
| Network Isolation & CIDR Guard | IPv4/IPv6 CIDR parser, `classifyPath`, `getNetworkPosture` | `src/server/network.js` |
| Cash Drawer & ESC/POS RJ11/RJ12 | `VND_DENOMINATIONS`, `sumDenominations`, `1B 70 00 19 FA`, SSRF-safe TCP | `src/server/drawer.js` |
| Auth, Crypto & Defenses | `scryptSync`, `timingSafeEqual`, HMAC QR token, CSRF, `CWE-1236`, RBAC | `src/server/security.js` |
| REST API Router | RBAC, Override PIN, Drawer Ledger, Invoice Adjust, QR Approval, Anomalies | `src/server/api.js` |
| Persistence Engine | `node:sqlite` (WAL, **23 bảng**, append-only triggers) + **JSON Fallback** | `src/server/db.js` |
| Real-time WebSocket | **RFC 6455**, chặn CSWSH, kênh `staffOnly` | `src/server/ws.js` |
| QR & Excel `.xlsx` | ISO/IEC 18004 UMD (`&t=<hmac>`) · ECMA-376 OpenXML (chống `CWE-1236`) | `src/server/qr.js`, `xlsx.js` |

---

## 2. Sơ đồ Cách ly 2 Mặt phẳng mạng & Luồng Két tiền ESC/POS

```mermaid
flowchart LR
  subgraph Public["Public Storefront Plane (PORT=8080)"]
    Guest["Thực khách (4G / Internet)"] --> CF["Cloudflare Tunnel / HTTPS Proxy"]
    CF --> PubS["Public Listener :8080\n/ · /order · /api/menu · POST /api/orders\n(Route nội bộ → Stealth 404)"]
  end

  subgraph Internal["Internal Ops Plane (INTERNAL_PORT=8081)"]
    Staff["POS / KDS / Hall / Admin / Clock"] --> VPN["Wi-Fi LAN / Tailscale / WireGuard"]
    VPN --> IntS["Internal Listener :8081\n(CIDR allowlist + PIN/scrypt + RBAC)"]
  end

  PubS & IntS --> Core["Node.js 22 Core\nsecurity.js · api.js · ws.js (staffOnly)"]
  Core --> DB[("SQLite WAL (23 bảng)\ndata/huong-viet.db\n+ data/.qr_secret (0600)")]
  Core -. "TCP 9100 (IP nội bộ, chống SSRF)" .-> Prn["Máy in nhiệt LAN"]
  Prn -- "Cáp RJ11 / RJ12 (DK port)\nESC/POS: 1B 70 00 19 FA" --> Box["Két tiền tự bật"]
```

**Sơ đồ phần cứng két tiền:**
- **Chế độ `escpos_lan`**: POS gửi lệnh `POST /api/admin/shifts/open-drawer` (hoặc thanh toán `cash`) → `drawer.js` tạo xung **ESC/POS `1B 70 00 19 FA`** (`ESC p m t1 t2`, `m=0` Pin 2 / `m=1` Pin 5, `t1*2ms` = 50ms bật, `t2*2ms` = 500ms nghỉ) → TCP `9100` (chỉ IP literal RFC1918/loopback) tới **máy in nhiệt** → cổng **DK RJ11/RJ12** kích mở két. *(Thanh toán `card`/`transfer` KHÔNG kích mở két!)*
- **Chế độ `manual_box`**: Trả trung thực `{ dispatched: false, hardware_mode: 'manual_box', escpos_hex: '1B 70 00 19 FA' }`, ghi log `drawer_events` và dùng bộ đếm **9 mệnh giá VNĐ** (`500k`..`1k`) khi mở/đóng ca.

---

## 3. Cơ sở dữ liệu (23 bảng — SQLite WAL & JSON Parity)

Các nhóm bảng (`src/server/db.js`, tự migration an toàn `PRAGMA table_info` + `ALTER TABLE`):
- **Cấu hình & Mặt bằng (2):** `settings` (thêm `qr_security_mode`, `qr_max_items`, `qr_max_qty_per_line`, `qr_approval_threshold`, `drawer_mode`, `drawer_printer_host`, `drawer_printer_port`, `drawer_pin`), `tables` (thêm **`qr_token_version`**).
- **Thực đơn & ATTP (3):** `menu_items` (`allergens`), `modifier_overrides`, `dish_recipes` (12 món BOM).
- **Vận hành & Gọi món (4):** `reservations`, `orders`, `order_items` (`source`, `allergens`, status thêm **`pending_approval`**), `service_alerts`.
- **Tài chính, Ca làm & Két tiền (6):** `invoices` (thêm `status`, `adjusted_total`, `refunded_total`), `invoice_items`, **`invoice_adjustments`** (`discount_adjust`, `method_change`, `partial_refund`, `full_refund`, `void_paid`), `shifts` (thêm `opening_denominations_json`, `closing_denominations_json`), **`cash_movements`** (`cash_in`, `cash_out`, `safe_drop`), **`drawer_events`** (`open_shift`, `close_shift`, `cash_sale`, `cash_refund`, `cash_in`, `cash_out`, `safe_drop`, `no_sale`, `test_pulse`).
- **Kho nguyên liệu (2):** `ingredients`, `inventory_logs`.
- **Nhân sự, CRM & KM (3):** `staff` (`staff_code`, `pin_hash`, `pin_salt`, `must_change_pin`, `failed_attempts`, `locked_until`), `customers`, `promotions`.
- **Bảo mật, Phiên & Chấm công (3):** `staff_sessions` (SHA-256 `token_hash`), `attendance_logs` (`clock_in/break/clock_out`, `worked_minutes`, `overtime_minutes`), `audit_logs` (triggers **`BEFORE UPDATE`/`BEFORE DELETE` append-only**).

**Công thức két tiền thương mại (`computeShiftLiveSummary`):**
```text
expected_cash = opening_cash + total_cash + cash_in - cash_out - safe_drop - cash_refunds
variance      = counted_cash - expected_cash
```

---

## 4. Âm báo & Thông báo Đa kênh (`src/web/shared/client.js`)

`HV.notifications` tích hợp 100% cục bộ (không cần dịch vụ ngoài):
- **7 mẫu âm Web Audio riêng biệt** (`order`, `alert`, `ready`, `payment`, `approval`, `warn`, `security`).
- **iOS/Safari Auto-Unlock Banner** (`#hv-audio-unlock-banner`) xuất hiện tự động khi `AudioContext.state === 'suspended'`.
- **Browser `Notification`** + **nhấp nháy `document.title`** khi tab bị ẩn (`document.hidden`).
- **Rung di động** (`navigator.vibrate`) & **Giọng đọc tiếng Việt tùy chọn** (`speechSynthesis`, `lang: 'vi-VN'`).
- **Lưu ý trung thực:** gửi cảnh báo ra ngoài trình duyệt qua **Zalo OA / Telegram / SMS** cần API key bên thứ ba và không nằm trong lõi zero-dependency này.
