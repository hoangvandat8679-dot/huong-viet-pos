# Tài liệu API & WebSocket (API Reference) — Hương Việt v2.4

Trong chế độ **Dual-Port (`SPLIT_INTERNAL_SERVER=1`)**, mọi endpoint **Internal** gọi trên cổng Public (`8080`) trả về **stealth `404 Not Found`**.

---

## 1. Phân quyền Chủ quán & Ma trận 32 Quyền (`/api/admin/permissions*` — *Internal*)

| Phương thức | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/admin/permissions` | `owner` hoặc `action:permissions_manage` | Trả `{ ok, catalog (32 keys), configurable_roles (5), role_permissions, default_role_permissions, staff }` |
| `PUT` / `PATCH` | `/api/admin/permissions/roles/:role` | **`owner` ONLY** (`403 OWNER_ONLY`) | `{ permissions: string[] }`. Chặn sửa `'owner'` (`403 OWNER_PROTECTED`). Ghi `audit_logs` `permissions.role_update`, phát WS `permissions:updated` |
| `PUT` / `PATCH` | `/api/admin/permissions/staff/:id` | **`owner` ONLY** (`403 OWNER_ONLY`) | `{ custom_permissions: { [key]: 'allow' \| 'deny' \| 'inherit' } }`. Chặn sửa tài khoản `role === 'owner'` (`403 OWNER_PROTECTED`). Ghi `permissions.staff_update`, phát `permissions:updated` + `staff:updated` |

## 2. Xác thực & Chống leo thang đặc quyền (`/api/auth/*`, `/api/admin/staff*`)

| Phương thức | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/auth/me` | Internal | Trả `authenticated`, `staff`, **`is_owner`**, **`permissions: string[]`** (tính live từ `role_permissions` + `custom_permissions`) |
| `POST` | `/api/auth/login` | Internal | `{ staff_code, pin }` (`NV00`/`999999` Chủ quán đầu tiên trong `demo-hints`). Trả cookie `HttpOnly` + `is_owner` + `permissions[]`; sai 5 lần → `423` + `auth.lockout` |
| `POST` | `/api/auth/verify-override` | Đã đăng nhập | Chấp nhận PIN của **`owner`** hoặc **`manager`** đang hoạt động |
| `POST` / `PATCH` / `DELETE` | `/api/admin/staff` · `/:id` | `admin:staff` | Người không phải `owner` nhận **`403 OWNER_ONLY`** nếu gán `role: 'owner'` và **`403 OWNER_PROTECTED`** nếu sửa/xoá/reset PIN tài khoản `owner`. `owner` không thể tự hạ quyền hoặc tự xoá chính mình (`403 OWNER_PROTECTED`) |

## 3. Các nhóm Endpoint Vận hành & Bảo mật (`v2.1` → `v2.4`)

- **Checkout & Split-Checkout (`POST /api/orders/:id/checkout`, `/split-checkout`):** kiểm tra riêng **`action:pos_checkout`** (nếu Chủ quán đặt `deny`, trả `403` ngay cả khi có `action:pos_order`).
- **Khu bếp (`GET /api/stations`, `/api/admin/stations*`, `/assign`):** `admin:features` cho CRUD/gán món.
- **Giọng nói KDS (`POST /api/kitchen/voice-bump`):** `action:kitchen_bump` + `kds_voice_enabled`.
- **Group QR (`GET /api/qr/session`, `POST /api/qr/session/join`, `/update-qty`, `PATCH /api/pos/tables/:code/party-size`):** ephemeral privacy wipe sau `paid`/`cancelled`.
- **VietQR tại bàn (`GET /api/qr/bill`, `POST /api/qr/pay-claim`, `GET /api/pos/qr-payments`, `POST /api/pos/qr-payments/:id/{verify,reject}`, `POST /api/webhooks/vietqr`):** webhook fail-closed `503` nếu thiếu `HV_VIETQR_WEBHOOK_SECRET`.
- **Két tiền & Điều chỉnh hoá đơn (`/api/admin/shifts/*`, `/api/admin/drawer/events`, `/api/admin/invoices/:id/adjust*`):** 9 mệnh giá VNĐ, `No-Sale` ESC/POS `1B 70 00 19 FA`, `invoice_adjustments` bất biến.
- **Chấm công, Báo cáo & Hệ thống:** `/api/clock/*`, `/api/admin/attendance*`, `/api/admin/security/{posture,anomalies}`, `/api/admin/audit-logs`, `/api/admin/backup`, `/api/admin/revenue/export.xlsx`, `/api/settings/public`, `/api/health`, `/robots.txt`, `/shared/voice.js`.

## 4. Sự kiện WebSocket (`/ws`)

- **Công khai:** `menu:updated`, `tables:updated`, `modifiers:updated`, `promotions:updated`, `settings:updated`, `group:updated`.
- **Nội bộ (`staffOnly`):** **`permissions:updated`**, `order:*`, `item:ready`, `stations:updated`, `qr:approval_needed`, `payment:claimed`, `payment:verified`, `payment:rejected`, `invoice:paid`, `invoices:updated`, `alert:*`, `reservation:*`, `recipes:updated`, `inventory:updated`, `shifts:updated`, `attendance:updated`, `staff:updated`, `audit:updated`, `security:alert`.
