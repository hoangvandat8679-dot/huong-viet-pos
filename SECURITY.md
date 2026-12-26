# Chính sách & Kiến trúc Bảo mật (Security Policy) — Hương Việt v2.5

## Phiên bản được hỗ trợ

| Phiên bản | Trạng thái hỗ trợ |
| :--- | :--- |
| `2.5.x` (`main`) | Được hỗ trợ tích cực (Red-Team Hardening + Emergency Recovery + Idempotency + Owner 32-Key RBAC) |
| `<= 2.4.x` | Khuyến nghị nâng cấp lên `2.5` |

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

## 3. Gia cố Bảo mật Red-Team & Phục hồi Khẩn cấp (`v2.5`)

- **Phòng vệ đầu vào & Giao thức:** `findUnsafeJsonKey` chặn `__proto__`/`constructor.prototype` (`400`), siết chặt `FORMULA_TRIGGER_RE` cho `.xlsx`/CSV (`CWE-1236`), `readJsonBody` xả stream & trả `413 PAYLOAD_TOO_LARGE` sạch, timeout chống Slowloris, giới hạn bộ nhớ LRU rate limiter, đọc `X-Forwarded-For` từ phải sang trái (`TRUSTED_PROXY_HOPS`), `Permissions-Policy: microphone=(self)` giới hạn riêng cho `/kitchen` & `/bep`, ẩn bí mật/dữ liệu riêng khỏi WS/API không xác thực.
- **Toàn vẹn Webhook & `Idempotency-Key`:** xác thực HMAC-SHA256 trên `${tsHeader}.${req.rawBody}` trước khi xử lý; từ chối replay `event_id` khác hash (`409 IDEMPOTENCY_KEY_REUSED`); namespace `client_idem:${method}:${path}:${key}` chặn client giả mạo `webhook_evt:` (`400 INVALID_IDEMPOTENCY_KEY`).
- **Sao lưu v2, Khôi phục an toàn & Cách ly JSON hỏng:** validate cấu trúc chặt & bắt buộc tồn tại `owner` đang hoạt động **trước** khi tạo `pre-restore-*.json` hoặc thu hồi phiên; `VACUUM INTO` cho snapshot SQLite nhất quán; JSON hỏng được cách ly sang `.corrupt-*` thay vì ghi đè.
- **Ứng cứu sự cố trực tiếp:** `GET /api/admin/sessions` (`session_ref` ẩn token gốc), revoke từng phiên/toàn bộ (ngắt WS `4401`), `POST /api/admin/security/lockdown` (`503 SERVICE_LOCKDOWN` cho mutation công khai, vẫn mở POS/Bếp/Hall), và CLI cục bộ `scripts/unlock-staff.js`.
- **Chính xác đối soát tiền mặt & Voice Bump:** tính `expected_cash` theo `gross_cash` tránh trừ đúp hoàn tiền cùng ca; chặn transcript `voice-bump` vượt quá `240` ký tự (`TRANSCRIPT_TOO_LONG`); tách riêng `hv-ops-outbox` và `hv-qr-outbox`.

---

## 4. Checklist trước khi chạy thật (Đặc biệt cảnh báo PIN `NV00`!)

> [!CAUTION]
> **KHÔNG** giữ nguyên mã PIN mẫu **`NV00` (`999999`)**, `NV01` (`123456`) và `NV02`–`NV08` khi chạy thật!

- [ ] **Đổi ngay mã PIN của `NV00` (`Chủ quán`) và toàn bộ `NV01`–`NV08`** ngay lần đăng nhập đầu tiên.
- [ ] Đặt **`HV_DEMO_HINTS=0`** (tắt hoàn toàn gợi ý đăng nhập).
- [ ] Cố định **`HV_QR_SECRET`** (64 hex chars) và **`HV_VIETQR_WEBHOOK_SECRET`** (nếu bật webhook SePay/Casso/PayOS).
- [ ] Bật **`SPLIT_INTERNAL_SERVER=1`**, **`INTERNAL_HOST=127.0.0.1`** (hoặc IP Tailscale), **`TRUST_PROXY=1`** và **`TRUSTED_PROXY_HOPS`** đúng số proxy tin cậy.
- [ ] Kiểm chứng từ mạng 4G bên ngoài: `/admin`, `/pos`, `/kitchen`, `/api/admin/permissions`, `/api/admin/backup/sqlite`, `/api/admin/sessions`, `/api/pos/qr-payments` đều trả **`404 Not Found`**.
- [ ] Kiểm thử khôi phục định kỳ từ bản sao lưu `GET /api/admin/backup/sqlite` trên DB tạm & lưu giữ tài liệu `scripts/unlock-staff.js` cho quản trị viên máy chủ.
