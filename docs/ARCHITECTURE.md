# Kiến trúc Hệ thống — Hương Việt Full-Stack POS v2.1

## 1. Triết lý thiết kế (Zero-Dependency Native Node.js 22)

Hương Việt được xây dựng trên **100% API gốc của Node.js 22** — không `express`, không `socket.io`, không `sqlite3` native bindings, không `xlsx`, `bcrypt` hay `qrcode` từ npm:

| Thành phần | Mô-đun / Chuẩn kỹ thuật | Tệp nguồn |
| :--- | :--- | :--- |
| HTTP, Static & Security Headers | `node:http`, `node:fs/promises`, ETag, realpath containment, CSP/HSTS | `server.js` |
| Auth, Crypto & Defenses | `node:crypto` (`scryptSync`, `timingSafeEqual`, SHA-256), CSRF, CWE-1236, RBAC | `src/server/security.js` |
| REST API Router | RBAC middleware, Override PIN, Time Clock, Anomaly Scan, post-commit WS | `src/server/api.js` |
| Persistence Engine | `node:sqlite` (WAL mode, **20 bảng**, append-only triggers) + **JSON Fallback** | `src/server/db.js` |
| Real-time WebSocket | **RFC 6455** nguyên bản + chặn CSWSH + kênh `staffOnly` | `src/server/ws.js` |
| QR Matrix & PNG/SVG | **ISO/IEC 18004** UMD (Node & `window.HVQR`) | `src/server/qr.js` |
| Excel Exporter | **ECMA-376 OpenXML `.xlsx`** 4 sheet tiếng Việt + chống formula injection | `src/server/xlsx.js` |
| Modifiers & Allergens | Danh mục topping/tuỳ chọn & **8 nhãn dị ứng/khẩu phần** UMD | `src/server/modifiers.js` |

---

## 2. Sơ đồ kiến trúc tổng thể

```mermaid
flowchart LR
  subgraph Clients["6 Màn hình đồng bộ thời gian thực (Zero CDN)"]
    G["Thực khách<br/>/ · /order?ban=XX"]
    C["Chấm công Kiosk<br/>/clock · /cham-cong"]
    K["Bếp (KDS)<br/>/kitchen · /bep"]
    H["Phục vụ (Hall)<br/>/hall"]
    P["Thu ngân (POS)<br/>/pos · /thanh-toan"]
    A["Quản trị (Admin)<br/>/admin · /quan-tri"]
  end

  subgraph Server["server.js (Node.js 22 · 0.0.0.0:8080)"]
    SEC["Security Layer<br/>security.js · scrypt · RBAC<br/>HttpOnly Cookie · CSRF · CSP"]
    API["REST API Router<br/>src/server/api.js"]
    WS["WebSocket Hub (/ws)<br/>CSWSH Guard · staffOnly"]
    QR["QR Generator<br/>ISO/IEC 18004"]
    XLSX["Excel .xlsx<br/>CWE-1236 Safe"]
  end

  subgraph Storage["Persistence Layer (src/server/db.js)"]
    DB[("SQLite WAL<br/>data/huong-viet.db<br/>20 bảng + Append-Only Triggers")]
    JF[("JSON Fallback<br/>data/*.json")]
  end

  G & C & K & H & P & A <-->|"HTTP + Security Headers"| SEC
  SEC --> API
  G & K & H & P & A <-->|"ws://.../ws"| WS
  API --> QR
  API --> XLSX
  API -->|"Atomic TX"| DB
  DB -.->|"Tự động dự phòng"| JF
  API -.->|"Post-commit broadcast"| WS
```

---

## 3. Cấu trúc cơ sở dữ liệu (20 bảng — SQLite WAL & JSON Parity)

Tất cả bảng được định nghĩa trong `src/server/db.js` kèm migration an toàn (`PRAGMA table_info` + `ALTER TABLE`):

| Nhóm | Bảng | Vai trò chính |
| :--- | :--- | :--- |
| **Cấu hình & Mặt bằng** | `settings` | Thông tin quán, `qr_base_url`, thuế VAT, phí phục vụ, `wifi_pass` (ẩn khỏi API công khai) |
| | `tables` | 24 bàn ăn mặc định (`code`, `name`, `zone`, `seats`, `status`) |
| **Thực đơn & ATTP** | `menu_items` | 34 món ăn Việt Nam `.webp`, `price`, `cost_price`, `available`, `active`, `allergens` |
| | `modifier_overrides` | Ghi đè trạng thái/giá tuỳ chọn & topping |
| | `dish_recipes` | **Công thức định lượng (BOM)**: `(dish_id, ingredient_id, qty_per_portion)` (12 món seed) |
| **Vận hành & Gọi món** | `reservations` | Đặt bàn trước, gán bàn, đặt món trước & check-in |
| | `orders` | Đơn tại bàn (`dine_in`) & mang về (`takeaway`), tổng tiền nguyên `VNĐ` |
| | `order_items` | Từng dòng món theo lượt (`round_no`), trạng thái KDS, `source` (`qr`/`pos`/`reservation`), `allergens` |
| | `service_alerts` | Yêu cầu gọi nhân viên & yêu cầu tính tiền |
| **Tài chính & Hóa đơn** | `invoices` | Hóa đơn đã thanh toán (`cash`/`transfer`/`card`), `business_date` (UTC+7) |
| | `invoice_items` | Snapshot bất biến từng dòng món đã chốt |
| | `shifts` | Ca thu ngân & Z-Report — gắn chặt `staff_id`, `staff_code`, `cashier_name` từ phiên |
| **Kho nguyên liệu** | `ingredients` | Tồn kho, ngưỡng cảnh báo sắp hết, đơn giá vốn |
| | `inventory_logs` | Lịch sử nhập/xuất/hao hụt — tự trừ `reason: 'usage'` theo BOM khi checkout |
| **Nhân sự, CRM & KM** | `staff` | Tài khoản `NV01`–`NV08`, `pin_hash`, `pin_salt` (`scryptSync`), `must_change_pin`, `failed_attempts`, `locked_until` |
| | `customers` | Khách hàng thân thiết, tích điểm thành viên |
| | `promotions` | Mã khuyến mãi (`percent`/`amount`) |
| **Xác thực, Chấm công & Kiểm toán** | **`staff_sessions`** | **Phiên đăng nhập**: chỉ lưu SHA-256 `token_hash`, TTL 12 giờ, thu hồi (`revoked_at`) |
| | **`attendance_logs`** | **Bảng chấm công (`Chấm công`)**: `clock_in`, `break_start`, `break_end`, `clock_out`, `worked_minutes`, `overtime_minutes` (`>480p`), `ip_address`, `adjusted_by_name`, `note` |
| | **`audit_logs`** | **Nhật ký kiểm toán bất biến**: `actor_id/code/name/role`, `authorizer_id/name` (Override), `ip_address`, **SQLite triggers chặn `UPDATE` & `DELETE`** |

---

## 4. Các luồng bảo mật & vận hành cốt lõi

1. **Đăng nhập PIN & Phiên làm việc (`HttpOnly` Cookie)**:
   - Màn hình `/kitchen`, `/hall`, `/pos`, `/admin` gọi `HV.auth.requireRole(...)` qua `GET /api/auth/me` (không dùng `localStorage` để giữ danh tính).
   - Nếu chưa đăng nhập → hiện màn che **Daylight Slate PIN Login Gate (`#hv-auth-gate`)**; đăng nhập sai 5 lần liên tiếp → khóa 5 phút (`423`) + `auth.lockout`.
2. **Order-to-Cash & Manager Override**:
   - Khách quét QR `/order?ban=05` → `POST /api/orders` bị máy chủ ép `source='qr'`, `order_type='dine_in'`, `instant_serve=false`.
   - `kitchen` xử lý nấu/ra món → `hall` phục vụ → `cashier` thu tiền (`checkout`) tự động trừ kho BOM.
   - Khi `cashier` hủy đơn, hủy món hoặc giảm giá `> 20%`, giao diện tự gọi `HV.requestManagerOverride()` để nhập PIN Quản lý; backend kiểm tra `override_pin` và ghi kép `actor` + `authorizer` vào `audit_logs`.
3. **Employee Time Clock (`/clock`)**:
   - Nhập `staff_code` + PIN riêng trực tiếp vào `POST /api/clock/punch` (chống chấm hộ người thiếu PIN), tính công bằng **giờ máy chủ UTC**, chặn trạng thái sai (`409`), tự trừ thời gian nghỉ giữa ca và tính tăng ca `> 8 giờ`.
   - Quản lý theo dõi nhân sự đang trong ca và điều chỉnh công (bắt buộc nhập lý do `note`) tại `/admin → Nhân viên & Chấm công`.
4. **Phân kênh WebSocket (`/ws`)**:
   - `verifyUpgrade(req)` đọc cookie `hv_session` và tra `db.getSessionByTokenHash(hashToken(token))`.
   - Sự kiện công khai (`menu:updated`, `tables:updated`, `modifiers:updated`, `promotions:updated`, `settings:updated`) gửi mọi kết nối; sự kiện vận hành/nhạy cảm (`order:*`, `alert:*`, `shift:*`, `inventory:*`, `audit:*`, `staff:*`, `attendance:*`, `security:*`) chỉ gửi cho `ws.isStaff === true`.

---

## 5. Bảo toàn tuyến URL sạch & Đóng gói ngoại tuyến

`server.js` ánh xạ các đường dẫn sạch sang cấu trúc `src/web/<screen>/`:
- `/`, `/order` → `src/web/storefront/index.html`
- `/clock`, `/cham-cong` → `src/web/clock/clock.html` *(private header `noindex`)*
- `/kitchen`, `/bep` → `src/web/kitchen/kitchen.html` *(private)*
- `/hall` → `src/web/hall/hall.html` *(private)*
- `/pos`, `/thanh-toan` → `src/web/pos/pos.html` *(private)*
- `/admin`, `/quan-tri` → `src/web/admin/admin.html` *(private)*
- `/images/*` → `public/images/*` *(kiểm soát `realpath`)*

`npm run build:landing` (`build.py`) vẫn đóng gói riêng storefront cùng 38 ảnh `.webp` thành một tệp HTML độc lập. Toàn bộ 6 tệp HTML trong `src/web/` tuân thủ **0 `<button type="submit">`** và cân bằng CSS (kiểm tra bởi `npm run check`).
