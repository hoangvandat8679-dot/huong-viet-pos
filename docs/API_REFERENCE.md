# Tài liệu API & WebSocket (API Reference) — Hương Việt v2.3

Trong chế độ **Dual-Port (`SPLIT_INTERNAL_SERVER=1`)**, mọi endpoint **Internal** gọi trên cổng Public (`8080`) trả về **stealth `404 Not Found`**.

---

## 1. Khu bếp / Chia màn hình (`kitchen_stations` — *Internal*)

| Phương thức | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/stations` | `kitchen` / `hall` / `cashier` / `manager` | Danh sách khu bếp (`hot`, `drink`, `cold`, `dessert`, custom) |
| `POST` | `/api/admin/stations` | `manager` | Tạo khu bếp mới (`id`, `name`, `short_name`, `color`, `sort_order`) |
| `PATCH` | `/api/admin/stations/:id` | `manager` | Sửa / bật-tắt khu bếp |
| `DELETE` | `/api/admin/stations/:id` | `manager` | Xoá khu custom (bảo vệ `hot`; tự chuyển mọi món về `hot`) |
| `POST` | `/api/admin/stations/assign` | `manager` | Gán hàng loạt `item_ids` hoặc `category` sang `station_id` |

## 2. Điều khiển Giọng nói Bếp (`Voice Bump` — *Internal*)

| Phương thức | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :---: | :--- |
| `POST` | `/api/kitchen/voice-bump` | `kitchen` / `chef` / `hall` / `manager` | `{ transcript, confidence?, station_id? }`. Kiểm tra `kds_voice_enabled` (`403 FEATURE_DISABLED`), chạy `voice.matchVoiceCommand()`. Không khớp trả `200 { matched: false, reason, candidates }` (`NO_WAKE_PHRASE`, `LOW_CONFIDENCE`, `NO_TABLE`, `NO_DISH_MATCH`, `AMBIGUOUS`). Khớp duy nhất → chuyển `'ready_for_hall'`, audit `kitchen.voice_bump`, broadcast `order:item_status` + `item:ready` |

## 3. Group QR Session (Ẩn danh tạm thời — *Public token-gated*)

| Phương thức | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/qr/session?ban=XX&t=...&gt=...` | Public (HMAC) | Trạng thái nhóm bàn (`party_size`, `joined_count`, `is_full`, `members`, `order`, `shared_items`) |
| `POST` | `/api/qr/session/join` | Public (HMAC) | `{ table_code, qr_token, guest_name, party_size? }`. Chặn `party_size` không hợp lệ (`400 INVALID_PARTY_SIZE`), chặn vượt sĩ số (`409 PARTY_FULL`), cấp `guest_token` (chỉ lưu băm SHA-256) |
| `POST` | `/api/qr/session/update-qty` | Public (HMAC) | `{ table_code, qr_token, guest_token, order_item_id, delta\|qty }` cho món còn `pending`/`pending_approval`; broadcast `group:updated` |
| `PATCH` | `/api/pos/tables/:code/party-size` | `hall` / `cashier` / `manager` *(Internal)* | Đổi giới hạn sĩ số của bàn đang mở |

## 4. Thanh toán VietQR tại bàn & Webhook (`qr_payments`)

| Phương thức | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/qr/bill?ban=XX&t=...&gt=...` | Public (HMAC) | Hoá đơn, `grand_total`, `verified_total`, `pending_total`, `remaining`, `by_guest`, `qr_payments`, `thank_you` template & cờ thanh toán |
| `POST` | `/api/qr/pay-claim` | Public (HMAC) | `{ table_code, qr_token, split_mode: 'full'\|'equal'\|'by_item', amount?, parts?, item_ids?, part_label? }`. Luôn tạo `pending_verify` + mã `HVB...`, broadcast `payment:claimed` (`403 FEATURE_DISABLED` khi tắt) |
| `GET` | `/api/pos/qr-payments` | `cashier` / `manager` *(Internal)* | Danh sách giao dịch + `summary` (`pendingCount`, `verifiedCount`, `rejectedCount`) + `remaining` |
| `POST` | `/api/pos/qr-payments/:id/verify` | `cashier` / `manager` *(Internal)* | Xác nhận tiền vào; trả `speak_text` tiếng Việt; nếu `remaining <= 0` tự chốt đơn, tạo invoice, trừ BOM & **xoá sạch `table_guest_sessions` / `guest_label`** |
| `POST` | `/api/pos/qr-payments/:id/reject` | `cashier` / `manager` *(Internal)* | Từ chối claim sai/chưa nhận tiền |
| `POST` | `/api/webhooks/vietqr` | Public (Secret-gated) | Fail-closed **`503 WEBHOOK_NOT_CONFIGURED`** nếu thiếu `HV_VIETQR_WEBHOOK_SECRET`; `timingSafeEqual` trên `x-webhook-secret` / `Bearer`; khớp `transfer_ref` + số tiền → tự verify |

## 5. Các nhóm endpoint khác (`v2.1` + `v2.2`)

- **Auth (`/api/auth/*`):** `me`, `demo-hints`, `login`, `logout`, `change-pin`, `verify-override`.
- **Két tiền & Hoá đơn (`/api/admin/shifts/*`, `/api/admin/drawer/events`, `/api/admin/invoices/:id/adjust*`):** `open`, `close`, `movement`, `open-drawer` (`no_sale` / `test_pulse`), `discount_adjust` / `method_change` / `partial_refund` / `full_refund` / `void_paid`.
- **QR Anti-Abuse (`/api/tables/public`, `/api/admin/tables/:id/rotate-qr`, `/api/admin/tables/rotate-all-qr`, `/api/orders/:id/{approve-qr,reject-qr}`):** ký HMAC, xoay mã, honeypot, hàng đợi duyệt.
- **Chấm công, Bảo mật & Báo cáo:** `/api/clock/*`, `/api/admin/attendance*`, `/api/admin/security/{posture,anomalies}`, `/api/admin/audit-logs`, `/api/admin/recipes*`, `/api/admin/inventory*`, `/api/admin/backup`, `/api/admin/revenue/export.xlsx`, `/api/settings/public` (trả 16 cờ Wave-7 không lộ bí mật), `/api/health`, `/robots.txt`, `/shared/voice.js`.

## 6. Sự kiện WebSocket (`/ws`)

- **Công khai:** `menu:updated`, `tables:updated`, `modifiers:updated`, `promotions:updated`, `settings:updated`, **`group:updated`**.
- **Nội bộ (`staffOnly`):** `order:*`, `item:ready`, **`stations:updated`**, `qr:approval_needed`, **`payment:claimed`**, **`payment:verified`**, **`payment:rejected`**, `invoice:paid`, `invoices:updated`, `alert:*`, `reservation:*`, `recipes:updated`, `inventory:updated`, `shifts:updated`, `attendance:updated`, `staff:updated`, `audit:updated`, `security:alert`.
