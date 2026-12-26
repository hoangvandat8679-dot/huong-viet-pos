# Tài liệu API & WebSocket (API Reference) — Hương Việt v2.2

Tất cả endpoint REST trả về JSON chuẩn `{ ok: true, ... }` (hoặc `{ ok: false, error, code }` khi lỗi) kèm HTTP Security Headers (`nosniff`, `SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy`, `CSP`, `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`).
Trong chế độ **Dual-Port (`SPLIT_INTERNAL_SERVER=1`)**, mọi endpoint nội bộ gọi trên **Public Port (`8080`)** trả về **stealth `404 Not Found`**.

---

## 1. Xác thực & Phân quyền (`/api/auth/*` — *Internal*)

| Phương thức | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/auth/me` | Công khai (Internal) | `{ ok, authenticated, staff }` (không chứa `pin_hash`/`pin_salt`) |
| `GET` | `/api/auth/demo-hints` | Công khai (Internal) | Chỉ bật khi `HV_DEMO_HINTS !== '0'` & `must_change_pin === 1` |
| `POST` | `/api/auth/login` | Công khai (Internal) | `{ staff_code, pin }` → cookie `hv_session` (`HttpOnly; SameSite=Lax`, 12h); 5 lần sai → `423` + `auth.lockout` |
| `POST` | `/api/auth/logout` | Công khai (Internal) | Thu hồi phiên, xóa cookie |
| `POST` | `/api/auth/change-pin` | Đã đăng nhập | Đổi PIN (4–8 số, cấm số lặp), đặt `must_change_pin=0`, thu hồi phiên khác |
| `POST` | `/api/auth/verify-override` | Đã đăng nhập | Kiểm tra PIN `manager`/`admin` |

## 2. Két tiền, Ca thu ngân & ESC/POS Drawer (`/api/admin/shifts/*`, `/api/admin/drawer/*`)

| Phương thức | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/admin/shifts` | `cashier` / `manager` | `current`, `history`, `liveSummary` (`opening_cash`, `total_cash`, `cash_in`, `cash_out`, `safe_drop`, `cash_refunds`, `expected_cash`, `movements`, `drawer_events`) |
| `POST` | `/api/admin/shifts/open` | `cashier` / `manager` | Mở ca kèm `denominations` map VNĐ (`500000`..`1000`), ghi `drawer_events` (`open_shift`) |
| `POST` | `/api/admin/shifts/close` | `cashier` / `manager` | Chốt ca kèm `denominations`, tính `variance = counted_cash - expected_cash`, ghi `close_shift` |
| `POST` | `/api/admin/shifts/movement` | `cashier` / `manager` | `{ kind: 'cash_in'\|'cash_out'\|'safe_drop', amount, reason, override_pin? }` — **`safe_drop` hoặc `cash_out > 200.000đ` cần Manager Override PIN** |
| `POST` | `/api/admin/shifts/open-drawer` | `cashier` / `manager` | `{ kind: 'no_sale'\|'test_pulse', reason, override_pin? }` — `no_sale` cần lý do + Override PIN; trả `{ dispatched, hardware_mode, escpos_hex: '1B 70 00 19 FA' }`; chỉ gửi TCP khi `escpos_lan` + IP nội bộ |
| `GET` | `/api/admin/drawer/events` | `cashier` / `manager` | Lịch sử mở két / xung ESC/POS gần nhất |

## 3. Điều chỉnh hoá đơn sau thanh toán (`/api/admin/invoices/:id/*`)

| Phương thức | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/admin/invoices/:id/adjustments` | `cashier` / `manager` | Lịch sử các lần điều chỉnh/hoàn của hoá đơn |
| `POST` | `/api/admin/invoices/:id/adjust` | `cashier` (**+Override**) / `manager` | `kind`: `discount_adjust` \| `method_change` \| `partial_refund` \| `full_refund` \| `void_paid`. Bắt buộc `reason >= 3` ký tự + Manager Override PIN. Ghi `invoice_adjustments`, `audit_logs` (`invoice.<kind>` dual attribution), `drawer_events` (`cash_refund` nếu hoàn mặt) |

## 4. Chống đơn ảo QR, Bàn ăn & Duyệt đơn (`/api/tables/*`, `/api/orders/*`)

| Phương thức | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/tables/public` | Công khai | Danh sách bàn không lộ `qr_token` |
| `GET` | `/api/tables` | Công khai / Staff | Với `cashier`/`manager` trả kèm `qr_token`, `qr_token_version`, `qr_url` (`&t=<hmac>`) |
| `POST` | `/api/admin/tables/:id/rotate-qr` | `manager` | Tăng `qr_token_version`, vô hiệu tức thì QR cũ |
| `POST` | `/api/admin/tables/rotate-all-qr` | `manager` | Xoay mã QR toàn bộ bàn |
| `POST` | `/api/orders` | Công khai (QR) / Staff | Khách: kiểm tra honeypot (`_hp`/`website` → `400 BOT_DETECTED`), giới hạn `qr_max_items`/`qr_max_qty_per_line` (`400 ORDER_LIMIT_EXCEEDED`), HMAC `qr_token` (`403 INVALID_QR_TOKEN`), ép `source='qr'`, `dine_in`, `instant_serve=false`. Mode `approval_queue` hoặc `>= qr_approval_threshold` hoặc `>= 12 phần` → `pending_approval` |
| `POST` | `/api/orders/:id/approve-qr` | `hall` / `cashier` / `manager` | Duyệt đơn `pending_approval` → `pending` (đẩy vào Bếp KDS) |
| `POST` | `/api/orders/:id/reject-qr` | `hall` / `cashier` / `manager` | Từ chối đơn spam → `cancelled` |
| `POST` | `/api/orders/:id/checkout` · `split-checkout` | `cashier` / `manager` | Thanh toán tiền mặt trả thêm `drawer: { kick_recommended: true, escpos_hex: '1B 70 00 19 FA' }`; thẻ/chuyển khoản không kích két |
| `POST` | `/api/orders/:id/cancel` | `cashier` (**+Override**) / `manager` | Hủy đơn (`403 MANAGER_OVERRIDE_REQUIRED` nếu thiếu Override PIN) |

## 5. Chấm công, Bảo mật, Báo cáo & Hệ thống

| Phương thức | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :---: | :--- |
| `POST` | `/api/clock/punch` | Internal (PIN riêng) | `clock_in` / `break_start` / `break_end` / `clock_out` (`401` sai PIN, `409` trùng trạng thái) |
| `GET` | `/api/clock/status` | Internal / `manager` | Đếm nhân viên đang làm/nghỉ (`activeStaff` chỉ trả cho `manager`) |
| `GET` / `PATCH` | `/api/admin/attendance` · `/:id` | `manager` | Danh sách & điều chỉnh công (bắt buộc `note`) |
| `GET` | `/api/admin/security/posture` | `manager` | Tư thế cách ly mạng (`split_enabled`, `internal_allowed_cidrs`, `trust_proxy`, `qr_security_mode`, `drawer_mode`, `defaultPinCount`, `anomalyCount`) |
| `GET` | `/api/admin/security/anomalies` | `manager` | Cảnh báo bất thường (PIN demo, lockout, hủy cao, lệch két `>50k`, ca `>12h`, `FREQUENT_NO_SALE`, `HIGH_INVOICE_ADJUSTMENTS`, `QR_BLOCKED_BURST`, `OPEN_QR_MODE_WARNING`) |
| `GET` | `/api/admin/audit-logs` | `manager` | Nhật ký bất biến (`actor_code/name/role`, `authorizer_name`, `ip_address`) |
| `GET` | `/api/settings/public` | Công khai | Ẩn `wifi_pass`, `drawer_printer_host` |
| `GET` | `/api/health` | Công khai / `manager` | Rút gọn công khai; chi tiết cho `manager` |
| `GET` | `/api/admin/backup` | `manager` | Backup JSON (đã loại bỏ `pin_hash`, `pin_salt`, `staff_sessions`) |
| `GET` | `/api/admin/revenue/export.xlsx` | `manager` | Excel `.xlsx` 4 sheet (an toàn `CWE-1236`) |
| `GET` | `/robots.txt` | Công khai | `User-agent: *\nAllow: /\n` (không lộ đường dẫn nội bộ) |

---

## 6. Sự kiện WebSocket (`/ws`)

| Nhóm | Sự kiện | Phạm vi |
| :--- | :--- | :---: |
| **Công khai** | `menu:updated`, `tables:updated`, `modifiers:updated`, `promotions:updated`, `settings:updated` | Mọi kết nối |
| **Nội bộ (`staffOnly`)** | `order:created`, `order:updated`, `order:item_status`, **`qr:approval_needed`**, `invoice:paid`, **`invoices:updated`**, `alert:created`, `alert:resolved`, `reservation:*`, `recipes:updated`, `inventory:updated`, `shifts:updated`, `attendance:updated`, `staff:updated`, `audit:updated`, `security:alert` | Chỉ nhân viên đã xác thực (CSWSH `403` khác nguồn) |
