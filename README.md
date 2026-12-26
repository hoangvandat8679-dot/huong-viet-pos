# Hương Việt — Hệ Thống Vận Hành Nhà Hàng Full-Stack v2.1

<p>
  <strong>Node.js 22 · Zero External Dependencies · scrypt PIN + RBAC · Time Clock · SQLite WAL (20 bảng) · WebSocket RFC 6455 · Offline QR · Excel .xlsx (CWE-1236 Safe)</strong>
</p>

Hệ thống quản lý nhà hàng Việt Nam **thời gian thực (Real-time)** trọn gói với **6 màn hình đồng bộ**: **Trang chủ & Gọi món QR**, **Kiosk Chấm công (`/clock`)**, **Màn hình Bếp (KDS)**, **Phục vụ (Hall)**, **Thu ngân (POS)** và **Quản trị Back-Office (9 mô-đun + BOM, Nhật ký bất biến & Phát hiện bất thường bảo mật)**.

Chạy ngay chỉ với `npm start` — **không cần `npm install`**, **không cần cài database rời**, **không phụ thuộc CDN ngoài**.

---

## 1. Kiến trúc & Luồng vận hành thời gian thực

```mermaid
flowchart LR
  QR["Thực khách<br/>/ · /order?ban=XX"] -->|"Clamp QR + Lượt gọi"| SEC["server.js + security.js<br/>scrypt PIN · HttpOnly · CSRF · CSP"]
  CLOCK["Chấm công Kiosk<br/>/clock · /cham-cong"] -->|"PIN riêng + giờ UTC"| SEC
  SEC --> API["REST API Router<br/>src/server/api.js"]
  API -->|"staffOnly WS"| KDS["Bếp (KDS)<br/>/kitchen · /bep"]
  KDS -->|"Ra món (1-9)"| HALL["Phục vụ (Hall)<br/>/hall"]
  HALL -->|"Đã mang ra"| POS["Thu ngân (POS)<br/>/pos · /thanh-toan"]
  POS -->|"Checkout + Trừ kho BOM<br/>Override PIN khi huỷ/giảm >20%"| DB[("SQLite WAL<br/>20 bảng + Append-Only Audit")]
  ADMIN["Quản trị (Admin)<br/>/admin · /quan-tri"] <-->|"RBAC manager · Chấm công · Anomalies"| API
  API <--> DB
```

Toàn bộ kết nối đồng bộ qua **WebSocket (`/ws`)** có **chặn CSWSH** và phân kênh **`staffOnly`** — khách vãng lai chỉ nhận cập nhật thực đơn/trạng thái bàn, trong khi nhân viên đã xác thực nhận tức thì phiếu bếp, cảnh báo phục vụ, ca làm, chấm công và sự kiện bảo mật.

---

## 2. Điểm nổi bật v2.1: 6 Màn hình & 9 Mô-đun Quản trị

### 6 Màn hình vận hành đồng bộ

| Màn hình | Đường dẫn | Tính năng chính |
| :--- | :--- | :--- |
| **1. Trang chủ & Gọi món QR** | `/` · `/order?ban=01` | Kể chuyện ẩm thực với 38 ảnh `.webp`; nhiều điện thoại gọi chung bàn theo lượt; nhãn dị ứng/khẩu phần; gọi nhân viên & yêu cầu thanh toán. Máy chủ ép chặt quyền khách (`source='qr'`, `dine_in`, `instant_serve=false`). |
| **2. Chấm công nhân viên** | `/clock` · `/cham-cong` | Giao diện kiosk *Daylight Slate* tối ưu `100dvh` (`390×844` đến desktop); đồng hồ máy chủ; **bắt buộc `staff_code` + PIN riêng** (chống chấm hộ thiếu PIN); 4 nút **`Vào ca` / `Nghỉ giữa ca` / `Quay lại ca` / `Tan ca`**; tự tính giờ làm & tăng ca `>8 giờ`; chặn chấm trùng (`409`); phiếu xác nhận tức thì. |
| **3. Màn hình Bếp (KDS)** | `/kitchen` · `/bep` | Chuông báo phiếu mới, đồng hồ SLA (`<5p` / `5–10p` / `≥10p`), gom theo món, huy hiệu dị ứng màu rõ ràng, **phím tắt Bump Bar** (`1`–`9`, `R`, `F`, `V`, `A`, `?`). |
| **4. Màn hình Phục vụ (Hall)** | `/hall` | Danh sách món bếp vừa ra đầy đủ ảnh, bàn, khu vực, lượt gọi, ghi chú khách; ưu tiên cảnh báo *Gọi nhân viên / Yêu cầu thanh toán*; xác nhận 1 chạm. |
| **5. Màn hình Thu ngân (POS)** | `/pos` · `/thanh-toan` | Sơ đồ bàn phân khu/phân trang, nhận đặt bàn, đơn mang về, `#dlg-pos-add-item`, chuyển/gộp/tách bill, thanh toán 3 PTTT, in nhiệt **80mm**, **phím tắt** `F2`/`F4`/`F8`/`?`. **Tự yêu cầu PIN Quản lý (`Manager Override`)** khi thu ngân hủy đơn, hủy món hoặc giảm giá `>20%`. |
| **6. Trang Quản trị (Admin)** | `/admin` · `/quan-tri` | Chặn truy cập bằng cổng **PIN Login Gate (`#hv-auth-gate`)** vai trò `manager`, giao diện sáng *Daylight Slate*, **chống xoá hai bước** (`#confirm-safety-chk`), **0 `<button type="submit">`**. |

### 9 Mô-đun Quản trị (`/admin`)

1. **Tổng quan & Doanh thu**: Biểu đồ SVG (*Ngày / Tháng / Năm / Tuỳ chọn*), Top món, cơ cấu thanh toán & xuất **Excel `.xlsx` 4 trang tính** (đã chống formula injection `CWE-1236`).
2. **Bàn & Mã QR**: Tự dò IP Wi-Fi LAN, cảnh báo `localhost`, chặn xoá bàn đang mở (`409`), tải PNG (`600×720px`) & in lưới A4.
3. **Thực đơn & Topping**: Bật/tắt *Còn hàng ⇄ Hết món* đồng bộ trực tiếp, CRUD món, **8 nhãn dị ứng/khẩu phần** (`Cay`, `Đậu phộng`, `Hải sản`, `Nước mắm`, `Gluten`, `Sữa`, `Trứng`, `Món chay`).
4. **Công thức định lượng (BOM)**: 12 món chủ lực seed sẵn, tính **Giá vốn BOM** & **Food Cost %** (`<35%` xanh, `35–40%` vàng, `>40%` đỏ), **tự động trừ kho khi checkout**.
5. **Kho nguyên liệu**: Tồn kho, cảnh báo sắp hết, nhập/xuất/kiểm kê (`inventory_logs`).
6. **Hoá đơn, Ca làm, Nhật ký & Bảo mật**: Tra cứu/in lại hoá đơn, chốt ca **Z-Report**, **thẻ Cảnh báo bất thường (`GET /api/admin/security/anomalies`)** và **Nhật ký kiểm toán bất biến (`append-only` triggers)** hiển thị `Người thao tác (NVxx)`, `Người duyệt (Override)` và `IP`.
7. **Nhân sự & Chấm công (3 tab con)**: *Danh sách & Phân quyền* (`staff_code`, cờ `PIN mặc định`, đặt lại PIN), *Đang trong ca (Live)*, *Bảng Chấm công & Giờ làm* (sửa công bắt buộc lý do, **xuất CSV payroll chống formula injection**).
8. **Khách hàng (CRM)**: Lịch sử chi tiêu & tích điểm thành viên.
9. **Khuyến mãi & Cài đặt Hệ thống**: Mã giảm giá, thuế VAT/phí PV, thẻ **Sao lưu & Hệ thống** (`/api/health` + tải `huong-viet-backup-YYYY-MM-DD.json` đã loại bỏ `pin_hash`/`pin_salt`/`staff_sessions`).

---

## 3. Bảo mật, Phân quyền RBAC & Chống chấm hộ

### Ma trận Phân quyền (Auth / RBAC Matrix)

| Vai trò | Tài khoản mẫu | Phạm vi chính | Giới hạn / Kiểm soát bổ sung |
| :--- | :---: | :--- | :--- |
| **Quản lý (`manager`)** | `NV01` | Toàn bộ 9 mô-đun `/admin`, POS, KDS, Hall, duyệt Override PIN, điều chỉnh công, xem audit/anomalies | Không sửa/xóa trực tiếp `audit_logs` (SQLite trigger chặn `UPDATE`/`DELETE`) |
| **Thu ngân (`cashier`)** | `NV02`, `NV06` | `/pos`, `/hall`, tạo/sửa đơn, chuyển/gộp/tách bill, checkout, đặt bàn, Z-Report | **Hủy đơn / Hủy món / Giảm `>20%` bắt buộc `override_pin` Quản lý**; chặn `/api/admin/{staff,settings,backup,attendance,audit-logs,security}` (`403`) |
| **Bếp trưởng / Bếp (`chef` / `kitchen`)** | `NV03`, `NV04`, `NV07` | `/kitchen`, xử lý phiếu nấu/ra món, tự đổi PIN | Chặn checkout & `/api/admin/*` (`403`) |
| **Phục vụ (`hall`)** | `NV05`, `NV08` | `/hall`, xác nhận mang ra & xử lý cảnh báo bàn | Chặn checkout & `/api/admin/*` (`403`) |
| **Khách (`guest`)** | — | `/`, `/order`, `/clock` (chấm công bằng PIN riêng) | Mọi API nội bộ → **`401 AUTH_REQUIRED`**; `POST /api/orders` bị ép `source='qr'`, `dine_in`, `instant_serve=false` |

### Phòng vệ tích hợp & Giới hạn còn lại (Honest Limits)

- **Chống tấn công:** `scryptSync` (`N=16384, r=8, p=1` + salt 16 byte), `timingSafeEqual`, token `randomBytes(32)` chỉ lưu **băm SHA-256**, cookie **`HttpOnly; SameSite=Lax`** (`Secure` trên HTTPS), **khóa 5 phút sau 5 lần sai PIN (`423` + `auth.lockout`)**, chống **CSRF/CSWSH** (`Origin` check), **chống mạo danh** (mọi hành động ghi từ phiên server), **CSP/X-Frame-Options/nosniff/noindex**, **chống Formula Injection `CWE-1236`** (`.xlsx` & CSV chấm công), **chặn Path Traversal**.
- **Giới hạn trung thực của Chấm công bằng PIN:** `staff_code + PIN` ngăn người không biết PIN chấm hộ, nhưng không chống được việc nhân viên *tự chia sẻ PIN* hoặc bị *nhìn trộm*. Lộ trình phần cứng tiếp theo: **chụp ảnh webcam khi chấm công, thẻ từ NFC/RFID (Access Card), WebAuthn/Passkeys, geofencing Wi-Fi và TOTP MFA**.

### Cảnh báo Tài khoản Demo trước khi chạy thật

> [!CAUTION]
> Các tài khoản seed sẵn (`NV01`..`NV08` với PIN mẫu `123456`..`890123`) **chỉ dùng cho môi trường Demo / kiểm thử** (`must_change_pin = 1`).
> Trước khi đưa vào vận hành thực tế: **đổi toàn bộ PIN**, đặt biến môi trường **`HV_DEMO_HINTS=0`**, bật **HTTPS/TLS** (và chỉ đặt `TRUST_PROXY=1` sau Reverse Proxy tin cậy). Xem đầy đủ checklist tại [`SECURITY.md`](./SECURITY.md) & [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md).

---

## 4. Phát hiện từ nghiên cứu ngành & đối sánh

- **GitHub (`OrderRestro` & `POSR`):** Mô hình *Auth Session Gateway* (không gửi credential DB xuống trình duyệt), tách màn hình chấm công/vận hành rõ ràng, vá XSS/auth alerts và kỷ luật dấu vết kiểm toán.
- **Hacker News (thảo luận thực chiến về POS & insider risk):** Cảnh báo rủi ro nhìn trộm PIN tại quầy, phơi thiết bị LAN không xác thực ra Internet, lưu danh tính trong `localStorage` → áp dụng `scrypt`, cookie `HttpOnly`, không tin `localStorage`, khóa brute-force và cảnh báo đổi PIN demo.
- **Toast & Square POS:** Tách riêng nút **Timeclock** với passcode cá nhân, **Manager Override** bắt buộc cho thao tác nhạy cảm (ghi kép `actor` + `authorizer`), sửa công phải có lý do kiểm toán và định hướng thẻ từ *Swipe/Access Card*.
- **Hugging Face (Fraud & Anomaly Detection):** Hiện tại `/api/admin/security/anomalies` chạy luật xác định (*PIN mặc định, khóa PIN, hủy cao, lệch két `>50k`, ca `>12h`*). Lộ trình `v2.3+` tham khảo [`alirezaaminzadeh/attendance-anomaly-detector`](https://huggingface.co/alirezaaminzadeh/attendance-anomaly-detector) (*Isolation Forest + LSTM Autoencoder*) và tập dữ liệu gian lận giao dịch (*`CiferAI/cifer-fraud-detection-k1-a`*).

---

## 5. Cấu trúc thư mục dự án

```text
.
├── server.js                      # Entrypoint HTTP, bảo mật headers/path, tuyến URL sạch & WS
├── package.json                   # Cấu hình scripts (start, check, test, build:landing)
├── build.py                       # Đóng gói Landing HTML ngoại tuyến (38 ảnh .webp)
├── .env.example · .editorconfig   # Mẫu biến môi trường (HV_DEMO_HINTS, TRUST_PROXY) & format
├── SECURITY.md                    # Chính sách bảo mật, RBAC matrix & checklist đổi PIN demo
├── .github/workflows/ci.yml       # GitHub Actions CI (Node 22)
├── src/
│   ├── server/                    # Backend zero-dependency (Node.js 22 gốc)
│   │   ├── security.js            # scrypt, timingSafeEqual, cookies, rate limit, CSRF, CSP, CWE-1236, RBAC
│   │   ├── api.js                 # REST API, Auth/Override, Time Clock, Anomaly Detection
│   │   ├── db.js                  # SQLite WAL (20 bảng + append-only triggers) + JSON fallback
│   │   ├── ws.js                  # WebSocket hub RFC 6455 (CSWSH guard + staffOnly)
│   │   ├── qr.js                  # QR ISO/IEC 18004 (Node & window.HVQR)
│   │   ├── xlsx.js                # Excel .xlsx ECMA-376 (4 sheets, chống CWE-1236)
│   │   └── modifiers.js           # Topping/tuỳ chọn & 8 nhãn dị ứng/khẩu phần
│   └── web/                       # Giao diện 6 màn hình + thư viện dùng chung
│       ├── storefront/            # index.html, style.css, app.js (Trang chủ & QR Order)
│       ├── clock/                 # clock.html, clock.css, clock.js (Kiosk Chấm công)
│       ├── kitchen/               # kitchen.html, kitchen.css, kitchen.js (Bếp KDS)
│       ├── hall/                  # hall.html, hall.css, hall.js (Phục vụ Hall)
│       ├── pos/                   # pos.html, pos.css, pos.js (Thu ngân POS + Override)
│       ├── admin/                 # admin.html, admin.css, admin.js (Quản trị 9 mô-đun)
│       └── shared/                # ops.css, client.js (HV.auth, PIN Gate, Override, WS)
├── public/images/                 # 38 ảnh món ăn & không gian nhà hàng (.webp)
├── scripts/check-syntax.js        # Kiểm tra cú pháp JS, 0 submit button, 1 app.js, cân bằng CSS
├── docs/                          # ARCHITECTURE, API_REFERENCE, FEATURE_BENCHMARK, DEPLOYMENT
└── tests/                         # 159 kịch bản E2E (5 tầng, gồm tier5-security.js)
```

---

## 6. Khởi chạy nhanh & Kiểm thử tự động (159/159 E2E)

**Yêu cầu:** Node.js **`>= 22.5.0`**. Không cần `npm install`.

```bash
# 1. Tải mã nguồn
git clone https://github.com/hoangvandat8679-dot/huong-viet-pos.git
cd huong-viet-pos

# 2. Kiểm tra cú pháp, an toàn HTML (0 submit) & cân bằng CSS
npm run check

# 3. Khởi động máy chủ (mặc định http://0.0.0.0:8080)
npm start

# Chế độ Production (tắt gợi ý PIN demo sau khi đã đổi PIN!)
HV_DEMO_HINTS=0 PORT=8080 node --no-warnings server.js

# 4. Kiểm thử tự động: 159/159 E2E (gồm Tier 5 Security, RBAC, Lockout, Time Clock, CWE-1236)
node --no-warnings tests/run-e2e.js
node --no-warnings tests/run-e2e.js --tier=5
node --no-warnings tests/run-e2e.js --audit-suite
```

> **Kết quả kiểm chứng mới nhất:** `npm run check` PASS (`15 JS, 6 HTML, 0 submit, 7 CSS cân bằng`) · `--audit-suite` PASS (5/5 cổng kiểm định) · **`159/159 PASSED, 0 FAILED`** (Tier 1: `64`, Tier 2: `64`, Tier 3: `15`, Tier 4: `6`, Tier 5 Security: `10`). Toàn bộ bài kiểm thử Tier 1–4 xác thực bằng phiên thực qua `POST /api/auth/login` (không có backdoor trong production).

---

## 7. Phím tắt thao tác nhanh (KDS & POS)

*(Tự động bỏ qua khi đang gõ trong ô nhập liệu hoặc mở hộp thoại đăng nhập / Override PIN.)*

| Màn hình | Phím | Chức năng |
| :--- | :---: | :--- |
| **Bếp (KDS)** | `1` – `9` | Bắt đầu nấu / Ra món cho phiếu thứ *N* |
| | `R` / `F` / `V` / `A` / `?` | Làm mới / Tìm kiếm / Đổi kiểu xem / Âm báo / Bảng phím tắt |
| **Thu ngân (POS)** | `F2` / `F4` / `F8` / `?` | Thêm món an toàn / Chốt ca Z-Report / Thanh toán / Bảng phím tắt |

---

## 8. Tài liệu kỹ thuật

- [Chính sách & Kiến trúc Bảo mật (`SECURITY.md`)](./SECURITY.md)
- [Kiến trúc hệ thống (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md)
- [Tham chiếu API & WebSocket (`docs/API_REFERENCE.md`)](./docs/API_REFERENCE.md)
- [Đối sánh tính năng & Nghiên cứu ngành (`docs/FEATURE_BENCHMARK.md`)](./docs/FEATURE_BENCHMARK.md)
- [Triển khai, Docker, Biến môi trường & Sao lưu (`docs/DEPLOYMENT.md`)](./docs/DEPLOYMENT.md)
