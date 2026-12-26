# Chính sách & Kiến trúc Bảo mật (Security Policy) — Hương Việt v2.4

## Phiên bản được hỗ trợ

| Phiên bản | Trạng thái hỗ trợ |
| :--- | :--- |
| `2.4.x` (`main`) | Được hỗ trợ tích cực (Owner Role + 32-Key Granular RBAC + Anti-Privilege-Escalation + full v2.3 defenses) |
| `<= 2.3.x` | Khuyến nghị nâng cấp lên `2.4` |

---

## 1. Phân quyền Tối cao `owner` (`Chủ quán`) & Ma trận 32 Quyền (`v2.4`)

- **Tài khoản tối cao `owner` (`NV00`, demo PIN `999999`):** đứng trên `manager`/`admin`, luôn sở hữu bất biến **`32/32` quyền** (`is_owner: true`), dùng PIN duyệt Override cho POS, **không thể bị bất kỳ `manager` nào sửa/xoá/tạm nghỉ/đặt lại PIN (`403 OWNER_PROTECTED`)** và **không thể tự hạ quyền hoặc tự xoá chính mình (`403 OWNER_PROTECTED`)**.
- **Chống leo thang đặc quyền (`OWNER_ONLY` / `OWNER_PROTECTED`):** người không phải `owner` (kể cả `manager`) bị chặn **`403 OWNER_ONLY`** khi tạo nhân viên `role: 'owner'`, tự thăng chức thành `owner`, sửa `role_permissions` (`PUT /api/admin/permissions/roles/:role`), hoặc sửa `custom_permissions` (`PUT /api/admin/permissions/staff/:id`).
- **Tách quyền nghiêm ngặt:** các tác vụ nhạy cảm như `action:pos_checkout` (`POST /api/orders/:id/checkout`, `/split-checkout`) kiểm tra đúng quyền tương ứng thay vì gom chung với `action:pos_order` — khi Chủ quán đặt **`deny`** cho nhân viên trên `action:pos_checkout`, nhân viên bị chặn `403` ngay lập tức.
- **32 quyền (`src/server/security.js`):**
  - `view` (5): `view:kitchen`, `view:hall`, `view:pos`, `view:admin`, `view:clock`.
  - `admin` (11): `admin:reports`, `admin:invoices`, `admin:menu`, `admin:inventory`, `admin:crm`, `admin:staff`, `admin:promos`, `admin:features`, `admin:tables`, `admin:settings`, `admin:audit`.
  - `action` (16): `action:kitchen_bump`, `action:hall_serve`, `action:qr_approve`, `action:pos_order`, `action:pos_checkout`, `action:pos_qr_verify`, `action:pos_discount_high`, `action:pos_void_cancel`, `action:pos_invoice_adjust`, `action:shift_open_close`, `action:cash_movement_high`, `action:drawer_no_sale`, `action:staff_reset_pin`, `action:attendance_adjust`, `action:backup_export`, `action:permissions_manage`.
- **Ghi đè 3 trạng thái (`sanitizeCustomPermissions`):** chỉ giữ `'allow'` / `'deny'` trên key hợp lệ (`'inherit'`/`null`/`unknown`/`__proto__` bị loại bỏ). Mọi thay đổi quyền ghi vào **`audit_logs` bất biến** (`permissions.role_update`, `permissions.staff_update`) và phát WS **`permissions:updated`**.

---

## 2. Các lớp phòng vệ kế thừa (`v2.1` → `v2.3`)

1. **Cách ly mạng Dual-Port & Stealth `404` (`src/server/network.js`, `deploy/`):** tách Public (`:8080`) và Internal (`:8081`, CIDR allowlist); `/robots.txt` không lộ đường dẫn nội bộ.
2. **Thanh toán VietQR & Webhook Fail-Closed:** `pay-claim` luôn tạo `pending_verify`; `POST /api/webhooks/vietqr` trả **`503 WEBHOOK_NOT_CONFIGURED`** khi thiếu `HV_VIETQR_WEBHOOK_SECRET` (phòng `GHSA-xff3-5c9p-2mr4` & `GHSA-v828-m3pf-vq9q` / `CVE-2026-64868`), so sánh `timingSafeEqual`.
3. **Group QR Ephemeral Privacy:** `guest_token` SHA-256, `party_size` chặt (`400 INVALID_PARTY_SIZE`, `409 PARTY_FULL`), tự xoá sạch `table_guest_sessions` & `guest_label = NULL` khi đơn `paid`/`cancelled`.
4. **QR HMAC Anti-Abuse (`GHSA-828g-2rq8-f3hv` / `CVE-2025-68044`):** `signTableQrToken(code, version)`, `rotate-qr`, honeypot `_hp`, giới hạn dòng/số lượng, `approval_queue`.
5. **PIN `scrypt`, Cookie `HttpOnly`, Két tiền SSRF-safe & `CWE-1236`:** `scryptSync` (`N=16384, r=8, p=1`), lockout 5 lần (`423` + `auth.lockout`), CSRF/CSWSH, `staffOnly` WS, `audit_logs` append-only triggers, `invoice_adjustments` bất biến, `drawer.js` TCP private IP literal only, `.xlsx`/CSV formula sanitization, backup JSON loại bỏ `pin_hash`/`pin_salt`/`staff_sessions`, CSP/nosniff/SAMEORIGIN/noindex/HSTS.
6. **Voice Bump An toàn:** wake phrase + ngưỡng `confidence` + chặn `AMBIGUOUS` + hoàn tác 5.5s.

---

## 3. Checklist trước khi chạy thật (Đặc biệt cảnh báo PIN `NV00`!)

> [!CAUTION]
> **KHÔNG** giữ nguyên mã PIN mẫu **`NV00` (`999999`)**, `NV01` (`123456`) và `NV02`–`NV08` khi chạy thật!

- [ ] **Đổi ngay mã PIN của `NV00` (`Chủ quán`) và toàn bộ `NV01`–`NV08`** ngay lần đăng nhập đầu tiên.
- [ ] Đặt **`HV_DEMO_HINTS=0`** (tắt hoàn toàn gợi ý đăng nhập).
- [ ] Cố định **`HV_QR_SECRET`** (64 hex chars) và **`HV_VIETQR_WEBHOOK_SECRET`** (nếu bật webhook SePay/Casso/PayOS).
- [ ] Bật **`SPLIT_INTERNAL_SERVER=1`**, **`INTERNAL_HOST=127.0.0.1`** (hoặc IP Tailscale), **`TRUST_PROXY=1`** chỉ sau Reverse Proxy tin cậy.
- [ ] Kiểm chứng từ mạng 4G bên ngoài: `/admin`, `/pos`, `/kitchen`, `/api/admin/permissions`, `/api/pos/qr-payments` đều trả **`404 Not Found`**.
