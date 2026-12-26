# Tài liệu API & WebSocket (API Reference) — Hương Việt v2.5

Trong chế độ **Dual-Port (`SPLIT_INTERNAL_SERVER=1`)**, mọi endpoint **Internal** gọi trên cổng Public (`8080`) trả về **stealth `404 Not Found`**.

---

## 1. Phân quyền Chủ quán & Ma trận 32 Quyền (`/api/admin/permissions*` — *Internal*)

| Phương thức | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/admin/permissions` | `owner` hoặc `action:permissions_manage` | Trả `{ ok, catalog (32 keys), configurable_roles (5), role_permissions, default_role_permissions, staff }` |
| `PUT` / `PATCH` | `/api/admin/permissions/roles/:role` | **`owner` ONLY** (`403 OWNER_ONLY`) | `{ permissions: string[] }`. Chặn sửa `'owner'` (`403 OWNER_PROTECTED`). Ghi `audit_logs` `permissions.role_update`, phát WS `permissions:updated` |
| `PUT` / `PATCH` | `/api/admin/permissions/staff/:id` | **`owner` ONLY** (`403 OWNER_ONLY`) | `{ custom_permissions: { [key]: 'allow' \| 'deny' \| 'inherit' } }`. Chặn sửa tài khoản `role === 'owner'` (`403 OWNER_PROTECTED`). Ghi `permissions.staff_update`, phát `permissions:updated` + `staff:updated` |

## 2. Phục hồi Khẩn cấp, Toàn vẹn DB, Phiên & Lockdown (`v2.5` — *Internal*)

| Phương thức | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/ready` | Public / Internal | Probe DB thực (`SELECT 1`), trả `{ status: 'ready', panic_lockdown, time }`, không lộ secret |
| `GET` / `POST` | `/api/admin/health/integrity` · `/api/admin/db/integrity-check` | `admin:audit` / `owner` | Chạy `PRAGMA integrity_check` thực trên SQLite (hoặc kiểm tra JSON store) |
| `GET` | `/api/admin/backup` | `action:backup_export` | Xuất JSON v2 lossless kèm `checksum_sha256`, loại bỏ `pin_hash`/`pin_salt`/`staff_sessions` |
| `GET` | `/api/admin/backup/sqlite` | **`owner` ONLY** | Tải snapshot SQLite nhất quán qua `VACUUM INTO` |
| `POST` | `/api/admin/restore` | **`owner` ONLY** + PIN | Kiểm tra SHA-256, cấu trúc bảng & bắt buộc có `owner` hoạt động **trước** khi ghi `pre-restore-*.json`; khôi phục nguyên tử & thu hồi phiên khác |
| `GET` | `/api/admin/sessions` | `admin:staff` / `owner` | Liệt kê phiên đăng nhập hoạt động (chỉ lộ `session_ref` rút gọn, không lộ cookie token) |
| `DELETE` / `POST` | `/api/admin/sessions/:ref` · `/revoke-all` | `admin:staff` / **`owner` ONLY** (`revoke-all`) | Thu hồi phiên → ngắt REST `401` & WS mã **`4401`** (`session:revoked`) |
| `POST` | `/api/admin/security/lockdown` | `manager`/`owner` (bật), **`owner` ONLY** (tắt / xoay QR / thu hồi phiên) | Bật/tắt chế độ khẩn cấp (`503 SERVICE_LOCKDOWN` cho mutation công khai, giữ nguyên POS/Bếp/Hall/Ready) |

- **Header `Idempotency-Key`:** áp dụng cho tạo đơn / thêm món / checkout / split-checkout / pay-claim. Trả `X-Idempotent-Replay: 1` khi trùng payload, `409 IDEMPOTENCY_KEY_REUSED` khi đổi payload, `400 INVALID_IDEMPOTENCY_KEY` nếu bắt đầu bằng `webhook_evt:`.

## 3. Xác thực & Chống leo thang đặc quyền (`/api/auth/*`, `/api/admin/staff*`)

| Phương thức | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/auth/me` | Internal | Trả `authenticated`, `staff`, **`is_owner`**, **`permissions: string[]`** (tính live từ `role_permissions` + `custom_permissions`) |
| `POST` | `/api/auth/login` | Internal | `{ staff_code, pin }` (`NV00`/`999999` Chủ quán đầu tiên trong `demo-hints`). Trả cookie `HttpOnly` + `is_owner` + `permissions[]`; sai 5 lần → `423` + `auth.lockout` |
| `POST` | `/api/auth/verify-override` | Đã đăng nhập | Chấp nhận PIN của **`owner`** hoặc **`manager`** đang hoạt động |
| `POST` / `PATCH` / `DELETE` | `/api/admin/staff` · `/:id` | `admin:staff` | Người không phải `owner` nhận **`403 OWNER_ONLY`** nếu gán `role: 'owner'` và **`403 OWNER_PROTECTED`** nếu sửa/xoá/reset PIN tài khoản `owner`. `owner` không thể tự hạ quyền hoặc tự xoá chính mình (`403 OWNER_PROTECTED`) |

## 4. Các nhóm Endpoint Vận hành & Bảo mật (`v2.1` → `v2.5`)

- **Checkout & Split-Checkout (`POST /api/orders/:id/checkout`, `/split-checkout`):** kiểm tra riêng **`action:pos_checkout`** (nếu Chủ quán đặt `deny`, trả `403` ngay cả khi có `action:pos_order`).
- **Khu bếp (`GET /api/stations`, `/api/admin/stations*`, `/assign`):** `admin:features` cho CRUD/gán món.
- **Giọng nói KDS (`POST /api/kitchen/voice-bump`):** `action:kitchen_bump` + `kds_voice_enabled`; chặn `confidence` thiếu/`0` và `transcript.length > 240` (`TRANSCRIPT_TOO_LONG`).
- **Group QR (`GET /api/qr/session`, `POST /api/qr/session/join`, `/update-qty`, `PATCH /api/pos/tables/:code/party-size`):** ephemeral privacy wipe sau `paid`/`cancelled`.
- **VietQR tại bàn (`GET /api/qr/bill`, `POST /api/qr/pay-claim`, `GET /api/pos/qr-payments`, `POST /api/pos/qr-payments/:id/{verify,reject}`, `POST /api/webhooks/vietqr`):** giữ `transfer_ref` hợp lệ từ client (`HVB<BAN><6-8 hex>`), webhook kiểm HMAC-SHA256 trên `${tsHeader}.${req.rawBody}`, fail-closed `503` nếu thiếu secret, replay khác hash → `409`.
- **Két tiền & Điều chỉnh hoá đơn (`/api/admin/shifts/*`, `/api/admin/drawer/events`, `/api/admin/invoices/:id/adjust*`):** 9 mệnh giá VNĐ, đối soát chính xác theo `gross_cash`, `No-Sale` ESC/POS `1B 70 00 19 FA`, `invoice_adjustments` bất biến.
- **Chấm công, Báo cáo & Hệ thống:** `/api/clock/*` (khoá theo từng `staff_code` độc lập), `/api/admin/attendance*`, `/api/admin/security/{posture,anomalies}`, `/api/admin/audit-logs`, `/api/admin/revenue/export.xlsx`, `/api/settings/public`, `/api/health`, `/robots.txt`, `/shared/voice.js`.

## 5. Sự kiện WebSocket (`/ws`)

- **Công khai:** `menu:updated`, `tables:updated`, `modifiers:updated`, `promotions:updated`, `settings:updated`, `group:updated`, `security:lockdown`.
- **Nội bộ (`staffOnly`):** `permissions:updated`, **`session:revoked`**, `order:*`, `item:ready`, `stations:updated`, `qr:approval_needed`, `payment:claimed`, `payment:verified`, `payment:rejected`, `invoice:paid`, `invoices:updated`, `alert:*`, `reservation:*`, `recipes:updated`, `inventory:updated`, `shifts:updated`, `attendance:updated`, `staff:updated`, `audit:updated`, `security:alert`.
