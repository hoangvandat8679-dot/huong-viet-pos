# Hương Việt — Hệ Thống Vận Hành Nhà Hàng Full-Stack v2.2

<p>
  <strong>Node.js 22 · Zero External Dependencies · Dual-Port Stealth 404 · QR HMAC-SHA256 · ESC/POS Cash Drawer · scrypt PIN + RBAC · Time Clock · SQLite WAL (23 bảng) · WebSocket RFC 6455 · Excel .xlsx (CWE-1236 Safe)</strong>
</p>

Hệ thống quản lý nhà hàng Việt Nam **thời gian thực (Real-time)** trọn gói với **6 màn hình đồng bộ**, bảo mật cấp sản xuất (**Dual-Port Public/Internal isolation**, **mã QR bàn ký HMAC-SHA256 + hàng đợi duyệt**, **két tiền thương mại & điều chỉnh hoá đơn bất biến**, **đăng nhập PIN `scrypt` + RBAC + Manager Override**, **chấm công nhân viên** và **âm báo đa kênh**).

Chạy ngay chỉ với `npm start` — **không cần `npm install`**, **không cần cài database rời**, **không phụ thuộc CDN ngoài**.

---

## 1. Kiến trúc Cách ly 2 Mặt phẳng mạng & Luồng Két tiền ESC/POS

```mermaid
flowchart LR
  subgraph Public["Public Storefront Plane (:8080)"]
    QR["Thực khách (4G / Internet)"] --> CF["Cloudflare Tunnel / HTTPS"]
    CF --> PubS["Public Listener :8080\n/ · /order · /api/menu · POST /api/orders\n(HMAC QR · Honeypot · Stealth 404)"]
  end

  subgraph Internal["Internal Ops Plane (:8081)"]
    Staff["POS / KDS / Hall / Admin / Clock"] --> VPN["Wi-Fi LAN / Tailscale / WireGuard"]
    VPN --> IntS["Internal Listener :8081\n(CIDR Allowlist + scrypt PIN + RBAC)"]
  end

  PubS & IntS --> Core["Node.js 22 Core\nsecurity.js · network.js · drawer.js · api.js"]
  Core --> WS["WebSocket Hub (/ws)\nCSWSH Guard · staffOnly"]
  Core --> DB[("SQLite WAL (23 bảng)\nAppend-Only audit_logs")]
  Core -. "TCP 9100 (IP nội bộ, chống SSRF)" .-> Prn["Máy in nhiệt LAN"]
  Prn -- "Cáp RJ11/RJ12 (DK port)\nESC/POS: 1B 70 00 19 FA" --> Box["Két tiền tự bật"]
```

- **Chế độ Dual-Port (`SPLIT_INTERNAL_SERVER=1`):** Cổng Public (`8080`) chỉ phục vụ trang khách & gọi món QR; mọi đường dẫn nội bộ (`/admin`, `/pos`, `/kitchen`, `/hall`, `/clock`, `/api/admin/*`, `/api/auth/*`, `/api/shifts/*`, `/api/drawer/*`) trả **stealth `404 Not Found`** giống URL không tồn tại. `/robots.txt` chỉ có `User-agent: *` và `Allow: /`.
- **Két tiền hai chế độ:**
  - **`escpos_lan`:** gửi xung **ESC/POS `1B 70 00 19 FA`** (`ESC p m t1 t2`) qua TCP `9100` (chỉ chấp nhận IP literal RFC1918/loopback để chống SSRF) → cổng **DK RJ11/RJ12** máy in nhiệt bật két *(chỉ khi thanh toán tiền mặt `cash` hoặc `No-Sale` đã duyệt Override — KHÔNG kick két với Thẻ/Chuyển khoản!)*.
  - **`manual_box`:** phản hồi trung thực `{ dispatched: false, hardware_mode: 'manual_box', escpos_hex: '1B 70 00 19 FA' }`, quản lý bằng **bộ đếm 9 mệnh giá VNĐ** (`500k`..`1k`).

---

## 2. Điểm nổi bật v2.2: 6 Màn hình & 9 Mô-đun Quản trị

| Màn hình | Đường dẫn | Điểm nhấn v2.2 |
| :--- | :--- | :--- |
| **1. Trang chủ & Gọi món QR** | `/` · `/order?ban=01&t=...` | 38 ảnh `.webp`, gọi theo lượt, 8 nhãn dị ứng; đọc & đính kèm **`qr_token` (HMAC)**, bẫy **honeypot `_hp`**, thông báo rõ khi `INVALID_QR_TOKEN` / `pending_approval`. |
| **2. Chấm công nhân viên** | `/clock` · `/cham-cong` | Kiosk *Daylight Slate* tối ưu `100dvh` (`390×844` → desktop); **bắt buộc `staff_code` + PIN riêng**, 4 nút `Vào ca` / `Nghỉ giữa ca` / `Quay lại ca` / `Tan ca`, tính giờ công & tăng ca `>8g`. |
| **3. Màn hình Bếp (KDS)** | `/kitchen` · `/bep` | Chuông báo đa kênh, SLA timer, gom theo món, nhãn dị ứng, phím tắt Bump Bar (`1`–`9`, `R`, `F`, `V`, `A`, `?`). |
| **4. Màn hình Phục vụ (Hall)** | `/hall` | Hàng đợi **Duyệt/Từ chối đơn QR (`pending_approval`)**, món sẵn sàng ra bàn, cảnh báo gọi phục vụ/thanh toán, nút **Thử âm báo**. |
| **5. Màn hình Thu ngân (POS)** | `/pos` · `/thanh-toan` | Lưới **2×2 gọn trên iPhone `390×844`** trong *Ca thu ngân*; **Mở ca / Đóng ca đếm 9 mệnh giá VNĐ**, **Thu/Chi két & Nộp két**, **Mở két `No-Sale` (`F9`)** cần Override PIN, **Điều chỉnh / Hoàn hoá đơn sau TT (Credit Note 80mm)**, **Hàng đợi duyệt QR**, phím tắt `F2`/`F4`/`F8`/`F9`/`?`. |
| **6. Trang Quản trị (Admin)** | `/admin` · `/quan-tri` | Bảo vệ bởi **PIN Login Gate** (`manager`), 9 mô-đun Back-Office: Doanh thu & `.xlsx` `CWE-1236` safe, **Bàn & Xoay mã QR HMAC (`v1`, `v2`…)**, Thực đơn & 8 nhãn dị ứng, **BOM + Food Cost % + tự trừ kho**, Kho, **Sổ hoá đơn bất biến (`invoice_adjustments`) + Lịch sử mở két (`drawer_events`)**, **Nhân sự & Chấm công**, CRM, KM & **Cài đặt ESC/POS + Bảo mật QR + Card Tình trạng Cách ly mạng**. |

**Công thức két tiền thương mại:**
```text
Dự kiến két = Đầu ca + Thu tiền mặt + Thu thêm − Chi vặt − Nộp két − Hoàn tiền mặt
Chênh lệch  = Thực đếm − Dự kiến két
```

---

## 3. Âm báo & Thông báo Đa kênh (`HV.notifications`)

- **7 mẫu âm Web Audio riêng biệt:** `order`, `alert`, `ready`, `payment` (*ting-ting* thu ngân), `approval` (duyệt đơn QR), `warn`, `security`.
- **iOS/Safari Auto-Unlock Banner:** thanh chạm 1 lần bật âm thanh khi `AudioContext.state === 'suspended'`.
- **Đa kênh cục bộ:** nhấp nháy `document.title` khi tab ẩn, Browser `Notification`, rung di động (`navigator.vibrate`), giọng đọc tiếng Việt tuỳ chọn (`speechSynthesis` `vi-VN`), kèm nút **`Thử`** âm báo trên KDS/Hall/POS.
- **Lưu ý trung thực:** gửi cảnh báo ra ngoài trình duyệt qua **Zalo OA / Telegram / SMS** yêu cầu API key của dịch vụ bên thứ ba (không nằm trong lõi zero-dependency).

---

## 4. Ma trận Bảo mật, RBAC & Chống đơn ảo QR

- **RBAC:** `manager` (toàn quyền) > `cashier` (POS, két, duyệt QR; cần **Manager Override PIN** khi hủy đơn/món, giảm `>20%`, `safe_drop`, `cash_out > 200k`, `no_sale`, và **điều chỉnh hoá đơn**) / `chef` / `kitchen` / `hall` (phục vụ + duyệt đơn QR) > `guest` (chỉ QR đã ký).
- **Chống đơn ảo QR (`qr_security_mode`):** `signed` (mặc định — HMAC-SHA256 + `timingSafeEqual`), `approval_queue` (giữ `pending_approval` chờ nhân viên duyệt), `open_demo` (cảnh báo trong `anomalies`), kết hợp **xoay mã QR**, **honeypot `_hp`**, rate limit IP/bàn và giới hạn số dòng/số lượng.
- **Lưu trữ bất biến:** `audit_logs` (triggers chặn `UPDATE`/`DELETE`), `invoice_adjustments` (không ghi đè im lặng hoá đơn đã thu), `staff_sessions` (chỉ lưu băm SHA-256).
- **Phòng vệ chuẩn:** `scryptSync` + `timingSafeEqual`, `HttpOnly; SameSite=Lax`, khóa 5 phút sau 5 lần sai PIN, CSRF/CSWSH, `CSP`/`nosniff`/`SAMEORIGIN`/`noindex`/`HSTS`, `CWE-1236` (`.xlsx` & CSV), chống SSRF trên TCP `9100`, backup JSON loại bỏ `pin_hash`/`pin_salt`/`staff_sessions`.

> [!CAUTION]
> **Trước khi vận hành thực tế:** đổi toàn bộ PIN demo (`NV01`–`NV08`), đặt **`HV_DEMO_HINTS=0`**, cố định **`HV_QR_SECRET`**, bật **`SPLIT_INTERNAL_SERVER=1`**, dùng `qr_security_mode = signed` hoặc `approval_queue` và xem checklist đầy đủ tại [`SECURITY.md`](./SECURITY.md) & [`deploy/README.md`](./deploy/README.md).

---

## 5. Nghiên cứu ngành & Cơ sở tham chiếu

- **GitHub Advisory [`GHSA-828g-2rq8-f3hv`](https://github.com/advisories/GHSA-828g-2rq8-f3hv) (`CVE-2025-68044`):** lỗ hổng vượt quyền qua khoá do client kiểm soát trên phần mềm đặt bàn nhà hàng → triệt để kiểm chứng HMAC `qr_token` và suy danh tính từ session phía máy chủ.
- **GitHub OSS (`OrderRestro`, `POSR`):** mô hình *Auth Session Gateway*, tách màn hình chấm công, audit trail đầy đủ, sửa XSS/auth alerts.
- **Final POS (`finalpos.com`), Toast & Square:** két tiền thương mại (*opening float, cash drop, blind/denomination count, variance*), hoàn tiền/điều chỉnh bất biến không xoá đơn gốc, Override PIN & cảnh báo rủi ro chia sẻ PIN.
- **Rủi ro QR công khai (Schneier on Security — tag QR codes):** phòng chống chụp lại/spam QR bằng token HMAC có phiên bản, xoay QR, honeypot và hàng đợi duyệt.
- **Hacker News (Zero-Trust Self-Hosting):** không mở port router; tách Public Storefront qua **Cloudflare Tunnel** và Internal Ops qua **Tailscale / WireGuard** (cung cấp mẫu tại `deploy/`).
- **Hugging Face:** tham chiếu [`alirezaaminzadeh/attendance-anomaly-detector`](https://huggingface.co/alirezaaminzadeh/attendance-anomaly-detector) và `CiferAI/cifer-fraud-detection-k1-a` làm lộ trình ML nâng cấp cho `/api/admin/security/anomalies`.

---

## 6. Cấu trúc thư mục dự án

```text
.
├── server.js                      # HTTP entrypoint, Dual-Port isolation, stealth 404, /robots.txt, WS
├── package.json · build.py        # Scripts (start, check, build:landing) & đóng gói HTML ngoại tuyến
├── deploy/                        # Mẫu Zero-Trust: docker-compose.yml, nginx.conf, Caddyfile, README.md
├── SECURITY.md                    # Chính sách bảo mật, RBAC matrix & checklist Go-Live
├── src/
│   ├── server/                    # Backend zero-dependency (Node.js 22 gốc)
│   │   ├── network.js             # IPv4/IPv6 CIDR parser, classifyPath, getNetworkPosture
│   │   ├── drawer.js              # 9 mệnh giá VNĐ, ESC/POS 1B 70 00 19 FA, SSRF-safe TCP 9100
│   │   ├── security.js            # scrypt, HMAC QR token, cookies, rate limit, CSRF, CSP, CWE-1236
│   │   ├── api.js                 # REST API, Drawer Ledger, Invoice Adjust, QR Approval, Anomalies
│   │   ├── db.js                  # SQLite WAL (23 bảng + append-only triggers) + JSON fallback
│   │   ├── ws.js                  # WebSocket RFC 6455 (CSWSH guard + staffOnly)
│   │   └── qr.js · xlsx.js · modifiers.js
│   └── web/                       # 6 màn hình (storefront, clock, kitchen, hall, pos, admin) + shared
├── public/images/                 # 38 ảnh món ăn & không gian (.webp)
├── scripts/check-syntax.js        # Kiểm tra cú pháp JS, 0 submit button, 1 app.js, cân bằng CSS
├── docs/                          # ARCHITECTURE, API_REFERENCE, FEATURE_BENCHMARK, DEPLOYMENT
└── tests/                         # 165 kịch bản E2E (6 tầng: tier1–tier4, tier5-security, tier6-pos-netsec)
```

---

## 7. Khởi chạy nhanh & Kiểm thử tự động (6 tầng E2E)

```bash
# Kiểm tra cú pháp, an toàn HTML & cân bằng CSS
npm run check

# Chạy máy chủ (mặc định đơn cổng http://0.0.0.0:8080)
npm start

# Chạy chế độ tách 2 mặt phẳng mạng (Khuyến nghị Production)
export HV_QR_SECRET="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
SPLIT_INTERNAL_SERVER=1 PORT=8080 INTERNAL_PORT=8081 INTERNAL_HOST=127.0.0.1 \
  HV_DEMO_HINTS=0 HV_QR_SECRET="$HV_QR_SECRET" npm start

# Chạy kiểm thử tự động (Tiers 1–6: 165 kịch bản)
node --no-warnings tests/run-e2e.js
node --no-warnings tests/run-e2e.js --tier=5,6
node --no-warnings tests/run-e2e.js --audit-suite
```

---

## 8. Tài liệu kỹ thuật

- [Chính sách & Kiến trúc Bảo mật (`SECURITY.md`)](./SECURITY.md)
- [Triển khai Zero-Trust & `deploy/` (`deploy/README.md`)](./deploy/README.md) · [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md)
- [Kiến trúc hệ thống (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md)
- [Tham chiếu API & WebSocket (`docs/API_REFERENCE.md`)](./docs/API_REFERENCE.md)
- [Đối sánh tính năng & Nghiên cứu ngành (`docs/FEATURE_BENCHMARK.md`)](./docs/FEATURE_BENCHMARK.md)
