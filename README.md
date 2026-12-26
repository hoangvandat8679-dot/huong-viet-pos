# Hương Việt — Hệ Thống Vận Hành Nhà Hàng Full-Stack v2.5

<p>
  <strong>Node.js 22 · Zero External Dependencies · Red-Team Hardened &amp; Emergency Recovery · Owner Role &amp; 32-Key Granular RBAC · Multi-Station KDS &amp; Voice Bump · Group QR Privacy · VietQR Split · Dual-Port Stealth 404 · ESC/POS Drawer · SQLite WAL (28 bảng)</strong>
</p>

Hệ thống quản lý nhà hàng Việt Nam **thời gian thực (Real-time)** trọn gói với **6 màn hình đồng bộ**, chạy ngay chỉ bằng `npm start` — **không cần `npm install`**, **không cần cài database rời**, **không phụ thuộc CDN ngoài**.

---

## 1. Vai trò Tối cao `owner` (`Chủ quán`) & Ma trận 32 Quyền Chi tiết (`v2.4`)

Hương Việt `v2.4` bổ sung tầng quản trị tối cao **`owner` (`Chủ quán`)** đứng trên `manager`/`admin`, cùng hệ thống **32 quyền chi tiết** chia thành 3 nhóm có thể bật/tắt theo từng **vai trò** (`role_permissions`) hoặc ghi đè **`Mặc định` / `Cho phép` / `Chặn`** riêng cho từng **nhân viên** (`custom_permissions`):

- **Tài khoản mẫu (`must_change_pin = 1`):**
  - **`NV00` (`owner`, PIN `999999`) — Chủ quán Hương Việt** *(Toàn quyền bất biến `32/32`, không thể bị `manager` chỉnh sửa/xoá/đặt lại PIN, cũng không thể tự hạ quyền/xoá chính mình!)*
  - `NV01` (`manager`, PIN `123456`), `NV02` (`cashier`, `234567`), `NV03` (`chef`, `345678`), `NV04` (`kitchen`, `456789`), `NV05` (`hall`, `567890`), `NV06`–`NV08` (`678901`–`890123`).
- **3 nhóm 32 quyền (`src/server/security.js`):**
  - **`view` (5 màn hình):** `view:kitchen`, `view:hall`, `view:pos`, `view:admin`, `view:clock`.
  - **`admin` (11 mục Quản trị):** `admin:reports`, `admin:invoices`, `admin:menu`, `admin:inventory`, `admin:crm`, `admin:staff`, `admin:promos`, `admin:features`, `admin:tables`, `admin:settings`, `admin:audit`.
  - **`action` (16 thao tác vận hành & nhạy cảm):** `action:kitchen_bump`, `action:hall_serve`, `action:qr_approve`, `action:pos_order`, `action:pos_checkout`, `action:pos_qr_verify`, `action:pos_discount_high`, `action:pos_void_cancel`, `action:pos_invoice_adjust`, `action:shift_open_close`, `action:cash_movement_high`, `action:drawer_no_sale`, `action:staff_reset_pin`, `action:attendance_adjust`, `action:backup_export`, `action:permissions_manage`.
- **Chống leo thang đặc quyền:** `manager` bị chặn **`403 OWNER_PROTECTED`** khi sửa/xoá/đặt lại PIN `NV00`, và **`403 OWNER_ONLY`** khi tạo/gán `role: 'owner'` hoặc chỉnh sửa ma trận quyền. `checkout` & `split-checkout` kiểm tra nghiêm ngặt riêng `action:pos_checkout`.
- **Cập nhật tức thì (Real-time):** khi Chủ quán thay đổi quyền, WebSocket phát `permissions:updated` → mọi màn hình đang mở tự gọi `/api/auth/me` để ẩn/hiện menu điều hướng và tab sidebar Admin mà **không cần đăng xuất**.

> [!CAUTION]
> **Cảnh báo Production:** Đổi toàn bộ mã PIN mặc định (**đặc biệt `NV00` / `999999` của Chủ quán!**), đặt **`HV_DEMO_HINTS=0`**, cố định **`HV_QR_SECRET`**, đặt **`HV_VIETQR_WEBHOOK_SECRET`** nếu nối webhook ngân hàng, và bật **`SPLIT_INTERNAL_SERVER=1`**. Chi tiết tại [`SECURITY.md`](./SECURITY.md) & [`deploy/README.md`](./deploy/README.md).

---

## 2. Kiến trúc Cách ly 2 Mặt phẳng mạng & 6 Màn hình

```mermaid
flowchart LR
  subgraph Public["Public Storefront Plane (:8080)"]
    Guest["Thực khách / Nhóm cùng bàn\n/order?ban=XX&t=..."] --> CF["Cloudflare Tunnel / HTTPS"]
    CF --> PubS["Public Listener :8080\nStorefront · /api/qr/* · /api/webhooks/vietqr\n(Route nội bộ → Stealth 404)"]
  end

  subgraph Internal["Internal Ops Plane (:8081)"]
    KHot["Bếp nóng (?station=hot)\n+ Voice Bump"] & KDrk["Khu nước (?station=drink)\n+ Collapsed Strip"] & Hall["Hall + Duyệt QR"] & Pos["POS + Két tiền + Thanh toán QR"] & Adm["Admin (NV00 32×6 Matrix + 7 Toggles)"] & Clk["Chấm công (/clock)"]
    KHot & KDrk & Hall & Pos & Adm & Clk --> VPN["LAN / Tailscale / WireGuard"] --> IntS["Internal Listener :8081\nCIDR Allowlist + scrypt PIN + 32-Key RBAC"]
  end

  PubS & IntS --> Core["Node.js 22 Core\nsecurity · voice · network · drawer · api · ws"]
  Core --> DB[("SQLite WAL (27 bảng)\n+ data/.qr_secret (0600)")]
  Core -. "TCP 9100 (IP nội bộ, chống SSRF)" .-> Prn["Máy in nhiệt"]
  Prn -- "RJ11/RJ12 DK · 1B 70 00 19 FA" --> Box["Két tiền tự bật"]
```

| Màn hình | Đường dẫn | Điểm nhấn chính |
| :--- | :--- | :--- |
| **1. Trang chủ & Gọi món QR** | `/` · `/order?ban=01&t=...` | 38 ảnh `.webp`, 8 nhãn dị ứng, HMAC `qr_token`, honeypot `_hp`, **Group QR ẩn danh** (chặn `0`/âm/`99`/`999`/`9999`, `409 PARTY_FULL`, tự xoá tên sau TT), **VietQR tại bàn** (Toàn bộ / Chia đều / Theo món, `pending_verify`), **3 mẫu Màn hình Cảm ơn**. |
| **2. Chấm công nhân viên** | `/clock` · `/cham-cong` | Kiosk `100dvh`, bắt buộc `staff_code` + PIN riêng, 4 nút `Vào ca / Nghỉ / Quay lại / Tan ca`, tăng ca `>8g`. |
| **3. Màn hình Bếp (KDS)** | `/kitchen?station=drink` | **Chia khu bếp**, dải tiến độ chéo toàn đơn, **thẻ thu gọn tối giản chỉ chữ (`#kds-collapsed-strip`)**, **lưới dày 2 cột `.is-dense`**, **Voice Bump `vi-VN`** (wake phrase, ngưỡng tin cậy, chặn `AMBIGUOUS`, hoàn tác 5.5s). |
| **4. Màn hình Phục vụ (Hall)** | `/hall` | Huy hiệu khu bếp trên từng món, hàng đợi duyệt QR (`pending_approval`), cảnh báo bàn, nút **Thử âm báo**. |
| **5. Màn hình Thu ngân (POS)** | `/pos` · `/thanh-toan` | Lưới 2×2 gọn trên iPhone `390×844` trong *Ca thu ngân*; **9 mệnh giá VNĐ**, thu/chi/nộp két, **`No-Sale` (`F9`)**, **Điều chỉnh hoá đơn bất biến (Credit Note 80mm)**, **tab `Thanh toán QR`** (loa đọc tiếng Việt), nút **`Sửa số khách`**. |
| **6. Trang Quản trị (Admin)** | `/admin` · `/quan-tri` | Sidebar tự động ẩn/hiện theo quyền `admin:*`; **`Nhân viên & Chấm công → Phân quyền (Chủ quán)`** (ma trận `32×6` + modal 3 trạng thái riêng cho từng nhân viên); **`Tính năng & Khu bếp`** (7 công tắc Bật/Tắt + CRUD khu + 3 mẫu Cảm ơn + live preview); Doanh thu `.xlsx` `CWE-1236`, BOM, Kho, Bảo mật & Backup. |

---

## 3. Kiểm thử Red-Team Phòng vệ & Phục hồi Khẩn cấp (`v2.5`)

Bản `v2.5` hoàn tất đợt rà soát bảo mật phòng vệ (**`BE-001`–`BE-031`**, **`FE-001`–`FE-029`**, **`RT-001`–`RT-005`** và 8 lỗi tích hợp Wave 4) cùng bộ công cụ ứng cứu sự cố:

- **Kiểm tra toàn vẹn DB & Readiness thực:** `GET /api/ready` (chạy `SELECT 1` thực, không lộ secret), `GET /api/admin/health/integrity` / `POST /api/admin/db/integrity-check` (`PRAGMA integrity_check`), tự động cách ly file JSON hỏng sang `.corrupt-*` thay vì ghi đè.
- **Sao lưu v2 & Khôi phục an toàn (`owner`-only):** `GET /api/admin/backup` (JSON v2 kèm `checksum_sha256`, không xuất `pin_hash`/`staff_sessions`), `GET /api/admin/backup/sqlite` (snapshot SQLite nhất quán qua `VACUUM INTO`), `POST /api/admin/restore` (kiểm tra chặt cấu trúc & bắt buộc tồn tại `owner` hoạt động **trước** khi ghi `pre-restore-*.json`, giao dịch rollback an toàn, thu hồi phiên cũ).
- **Quản lý & Thu hồi phiên đăng nhập trực tiếp:** `GET /api/admin/sessions` (dùng `session_ref` ẩn token gốc), thu hồi từng phiên hoặc toàn bộ (`owner`-only) → ngắt REST `401` & WebSocket mã đóng **`4401`** (`session:revoked`).
- **Nút Khoá khẩn cấp (`Panic Lockdown`):** `POST /api/admin/security/lockdown` — phát `security:lockdown`, trả **`503 SERVICE_LOCKDOWN`** cho mọi mutation công khai của khách QR/đặt bàn trong khi **POS/Bếp/Hall/Ready vẫn vận hành bình thường**.
- **`Idempotency-Key` & Xác thực Webhook thô (`rawBody`):** replay an toàn (`X-Idempotent-Replay: 1`), namespace `client_idem:...` chặn giả mạo `webhook_evt:` (`400`), phát hiện dùng lại khoá khác nội dung (`409 IDEMPOTENCY_KEY_REUSED`), và kiểm HMAC-SHA256 trên `${tsHeader}.${req.rawBody}`.
- **Công cụ CLI mở khoá khẩn cấp:** `node scripts/unlock-staff.js NV00 [--reset-pin <PIN>]` (xoá lockout cục bộ, tuỳ chọn đặt lại PIN + thu hồi phiên + ghi `audit_logs`).
- **Khắc phục đối soát két tiền & UI:** dùng `gross_cash` tính `expected_cash` (hết trừ trùng hoàn tiền cùng ca), giữ đúng `transfer_ref` từ trang khách, giới hạn độ dài `voice-bump` (`>240` ký tự), tách riêng 2 hàng đợi offline `hv-ops-outbox` và `hv-qr-outbox`, phạm vi `microphone=(self)` chỉ mở cho `/kitchen` & `/bep`, và chống Slowloris / payload quá lớn (`413`).

> **Lưu ý giới hạn bản demo/offline:** Bản xem trước 1 file HTML (`huong-viet-v9.html`) dùng mock `virtual_backend.js` trên trình duyệt (xuất JSON backup offline không chứa đủ `order_items`/`invoice_items` và `checksum_sha256: ''`). Khi triển khai thật bắt buộc chạy `server.js` (SQLite WAL), đổi toàn bộ PIN mẫu (`NV00`/`999999`, `NV01`–`NV08`), đặt `HV_DEMO_HINTS=0`, `HV_QR_SECRET` và `HV_VIETQR_WEBHOOK_SECRET`.

---

## 4. Cấu trúc thư mục & Khởi chạy nhanh

```text
.
├── server.js                      # HTTP entrypoint, Dual-Port isolation, stealth 404, /robots.txt, Slowloris timeouts, WS
├── deploy/                        # Mẫu Zero-Trust: docker-compose.yml, nginx.conf, Caddyfile, README.md
├── SECURITY.md · README.md
├── src/server/                    # security.js (owner + 32 perms + async scrypt + XFF), voice.js, network.js, drawer.js, api.js, db.js (28 bảng), ws.js, qr.js, xlsx.js, modifiers.js
├── src/web/                       # storefront, clock, kitchen, hall, pos, admin, shared
├── public/images/                 # 38 ảnh .webp
├── scripts/                       # check-syntax.js, unlock-staff.js (CLI cứu hộ tài khoản)
├── docs/                          # ARCHITECTURE, API_REFERENCE, FEATURE_BENCHMARK, DEPLOYMENT
└── tests/                         # 197 kịch bản E2E (9 tầng: tier1–tier9)
```

```bash
# Kiểm tra cú pháp, an toàn HTML (0 submit) & cân bằng CSS
npm run check

# Chạy máy chủ Production Dual-Port
export HV_QR_SECRET="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
SPLIT_INTERNAL_SERVER=1 PORT=8080 INTERNAL_PORT=8081 INTERNAL_HOST=127.0.0.1 \
  HV_DEMO_HINTS=0 HV_QR_SECRET="$HV_QR_SECRET" npm start

# Cứu hộ khẩn cấp nếu tài khoản bị khoá PIN cục bộ
node scripts/unlock-staff.js NV00

# Chạy toàn bộ kiểm thử tự động (9 tầng — 197 kịch bản E2E)
node --no-warnings tests/run-e2e.js
node --no-warnings tests/run-e2e.js --tier=5,6,7,8,9
node --no-warnings tests/run-e2e.js --audit-suite
```

---

## 5. Tài liệu kỹ thuật

- [Chính sách & Kiến trúc Bảo mật (`SECURITY.md`)](./SECURITY.md)
- [Triển khai Zero-Trust & `deploy/` (`deploy/README.md`)](./deploy/README.md) · [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md)
- [Kiến trúc hệ thống (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md)
- [Tham chiếu API & WebSocket (`docs/API_REFERENCE.md`)](./docs/API_REFERENCE.md)
- [Đối sánh tính năng & Nghiên cứu ngành (`docs/FEATURE_BENCHMARK.md`)](./docs/FEATURE_BENCHMARK.md)
