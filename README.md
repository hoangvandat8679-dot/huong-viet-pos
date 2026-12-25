# Hương Việt — Hệ Thống Vận Hành Nhà Hàng Full-Stack v2.0

<p>
  <strong>Node.js 22 · Zero External Dependencies · SQLite WAL + JSON Fallback · WebSocket RFC 6455 · Offline QR ISO/IEC 18004 · Excel .xlsx ECMA-376</strong>
</p>

Hệ thống quản lý nhà hàng Việt Nam **thời gian thực (Real-time)** trọn gói từ **Trang chủ kể chuyện ẩm thực**, **Gọi món QR tại bàn**, **Màn hình Bếp (KDS)**, **Màn hình Phục vụ (Hall Runner)**, **Thu ngân (POS)** cho đến **Quản trị Back-Office (9 mô-đun + Định lượng BOM & Nhật ký kiểm toán)**.

Chạy ngay chỉ với `npm start` — **không cần `npm install`**, **không cần cài database rời**, **không phụ thuộc CDN ngoài**.

---

## 1. Kiến trúc & Luồng vận hành thời gian thực

```mermaid
flowchart LR
  QR["Thực khách<br/>/ · /order?ban=XX"] -->|"Gọi món theo lượt"| API["server.js<br/>REST + WebSocket (/ws)"]
  API -->|"Phiếu mới + Nhãn dị ứng"| KDS["Bếp (KDS)<br/>/kitchen · /bep"]
  KDS -->|"Ra món (1-9)"| HALL["Phục vụ (Hall)<br/>/hall"]
  HALL -->|"Đã mang ra"| POS["Thu ngân (POS)<br/>/pos · /thanh-toan"]
  POS -->|"Checkout + Tự trừ kho BOM"| DB[("SQLite WAL<br/>data/huong-viet.db")]
  ADMIN["Quản trị (Admin)<br/>/admin · /quan-tri"] <-->|"BOM · QR · Excel · Audit"| API
  API <--> DB
```

Toàn bộ 5 màn hình kết nối đồng bộ qua **WebSocket (`/ws`)** — mọi thay đổi trạng thái món, *Hết món*, cảnh báo gọi phục vụ, chuyển/gộp bàn và doanh thu đều cập nhật tức thì mà không cần tải lại trang.

---

## 2. Tính năng nổi bật: 5 Màn hình & 9 Mô-đun Quản trị

### 5 Màn hình vận hành đồng bộ

| Màn hình | Đường dẫn | Điểm nhấn v2.0 |
| :--- | :--- | :--- |
| **1. Trang chủ & Gọi món QR** | `/` · `/order?ban=01` | Trải nghiệm cuộn kể chuyện ẩm thực Việt với 38 ảnh `.webp` đồng bộ; nhiều điện thoại cùng bàn gọi nhiều lượt; theo dõi tiến trình 4 bước của từng món; **hiển thị nhãn cảnh báo dị ứng/khẩu phần** ngay trong chi tiết món; nút *Gọi nhân viên* & *Yêu cầu thanh toán*. |
| **2. Màn hình Bếp (KDS)** | `/kitchen` · `/bep` | Chuông báo phiếu mới, đồng hồ SLA (`<5p` chuẩn, `5–10p` chú ý, `≥10p` trễ), xem *Theo phiếu / Gộp theo món*, **huy hiệu dị ứng màu nổi bật** trên từng món, **phím tắt Bump Bar** (`1`–`9`, `R`, `F`, `V`, `A`, `?`). |
| **3. Màn hình Phục vụ (Hall)** | `/hall` | Danh sách món bếp vừa ra đầy đủ ảnh, bàn, khu vực, số ghế, lượt gọi, khẩu phần, ghi chú khách; ưu tiên cảnh báo *Gọi nhân viên / Yêu cầu thanh toán*; xác nhận 1 chạm đã phục vụ. |
| **4. Màn hình Thu ngân (POS)** | `/pos` · `/thanh-toan` | Sơ đồ bàn trực quan theo khu vực & phân trang; nhận khách đặt bàn; tạo *Đơn mang về*; **hộp thoại thêm món an toàn** (`#dlg-pos-add-item`); tăng/giảm, huỷ món có lý do, *Chuyển / Gộp / Tách hoá đơn*; giảm giá `%`/`VNĐ`, VAT, phí PV; thanh toán *Tiền mặt / Chuyển khoản / Thẻ*; in hoá đơn nhiệt **80mm**; **phím tắt** `F2`, `F4`, `F8`, `?`. |
| **5. Trang Quản trị (Admin)** | `/admin` · `/quan-tri` | Giao diện sáng *Daylight Slate*, **chống xoá nhầm hai bước** (`#confirm-safety-chk`), **0 `<button type="submit">`** và **9 mô-đun Back-Office** bên dưới. |

### 9 Mô-đun Quản trị (`/admin`)

1. **Tổng quan & Doanh thu**: Biểu đồ SVG theo *Ngày / Tháng / Năm / Tuỳ chọn*, KPI doanh thu, Top món bán chạy, cơ cấu thanh toán & xuất **Excel `.xlsx` 4 trang tính**.
2. **Bàn & Mã QR**: Tự động dò IP Wi-Fi LAN, cảnh báo khi dùng `localhost`, thêm/sửa/xoá bàn (chặn xoá bàn đang có khách), tải thẻ QR `.png` (`600×720px`) & in lưới 3 cột chuẩn khổ A4.
3. **Thực đơn & Topping**: Bật/tắt 1 chạm *Còn hàng ⇄ Hết món* đồng bộ trực tiếp tới thực khách, CRUD món, quản lý **8 nhãn dị ứng/khẩu phần** (`Cay`, `Đậu phộng`, `Hải sản`, `Nước mắm`, `Gluten`, `Sữa`, `Trứng`, `Chay`).
4. **Công thức định lượng (BOM)**: Gắn nguyên liệu theo khẩu phần (12 món Việt chủ lực seed sẵn), tính **Giá vốn BOM** & **Food Cost %** (`<35%` xanh, `35–40%` vàng, `>40%` đỏ), tuỳ chọn đồng bộ giá vốn, **tự động trừ kho khi thanh toán**.
5. **Kho nguyên liệu**: Theo dõi tồn kho, ngưỡng cảnh báo sắp hết, nhập/xuất/kiểm kê và lịch sử biến động (`inventory_logs`).
6. **Hoá đơn, Ca làm & Nhật ký**: Tra cứu/in lại hoá đơn, mở/đóng ca chốt két (**Z-Report**), **Nhật ký hoạt động (`audit_logs`)** ghi nhận mọi thao tác nhạy cảm.
7. **Nhân sự**: Quản lý hồ sơ, vai trò và trạng thái làm việc của đội ngũ.
8. **Khách hàng (CRM)**: Lưu trữ thông tin liên hệ, lịch sử chi tiêu và tích điểm thành viên.
9. **Khuyến mãi & Cài đặt Hệ thống**: Quản trị mã giảm giá (`%`/`VNĐ`), cấu hình VAT/phí phục vụ, thẻ **Sao lưu & Hệ thống** hiển thị `/api/health` trực tiếp và nút tải bản chụp **`huong-viet-backup-YYYY-MM-DD.json`**.

---

## 3. Cấu trúc thư mục dự án

```text
.
├── server.js                      # Entrypoint HTTP, bảo mật đường dẫn, định tuyến URL sạch & WS
├── package.json                   # Cấu hình v2.0.0 & scripts (start, check, test, build:landing)
├── build.py                       # Đóng gói bản Landing HTML độc lập (nhúng base64 38 ảnh .webp)
├── .env.example                   # Mẫu biến môi trường (HOST, PORT, HV_DB_PATH)
├── .editorconfig                  # Chuẩn định dạng mã nguồn thống nhất
├── SECURITY.md                    # Chính sách bảo mật & lưu ý triển khai LAN / Internet
├── .github/workflows/ci.yml       # GitHub Actions CI (Node 22: check + smoke + build)
├── src/
│   ├── server/                    # Tầng Backend (100% Node.js 22 gốc, zero-dependency)
│   │   ├── api.js                 # REST API router & post-commit WebSocket broadcast
│   │   ├── db.js                  # SQLite WAL (18 bảng) + JSON fallback tự động + BOM deduction
│   │   ├── ws.js                  # WebSocket hub RFC 6455 (heartbeat 25s)
│   │   ├── qr.js                  # Bộ sinh mã QR ISO/IEC 18004 (UMD: Node & window.HVQR)
│   │   ├── xlsx.js                # Bộ xuất báo cáo Excel .xlsx ECMA-376 OpenXML (4 sheets)
│   │   └── modifiers.js           # Danh mục tuỳ chọn/topping & 8 nhãn dị ứng/khẩu phần
│   └── web/                       # Tầng Giao diện (5 màn hình + thư viện dùng chung)
│       ├── storefront/            # index.html, style.css, app.js (Trang chủ & QR Order)
│       ├── kitchen/               # kitchen.html, kitchen.css, kitchen.js (Bếp KDS)
│       ├── hall/                  # hall.html, hall.css, hall.js (Phục vụ Hall)
│       ├── pos/                   # pos.html, pos.css, pos.js (Thu ngân POS)
│       ├── admin/                 # admin.html, admin.css, admin.js (Quản trị Back-Office)
│       └── shared/                # ops.css, client.js (SDK, WS reconnect, Web Audio, allergen chips)
├── public/
│   └── images/                    # 38 ảnh món ăn & không gian nhà hàng (.webp)
├── scripts/
│   ├── check-syntax.js            # Kiểm tra cú pháp JS, 0 submit button, 1 app.js, cân bằng CSS
│   └── make_comnieu.py            # Công cụ cắt ảnh món cơm niêu đồng bộ từ cảnh đèn lồng
├── docs/
│   ├── ARCHITECTURE.md            # Sơ đồ kiến trúc, 18 bảng DB, WS hub & offline parity
│   ├── API_REFERENCE.md           # Bảng đầy đủ mọi REST endpoint & sự kiện WebSocket
│   ├── FEATURE_BENCHMARK.md       # Đối sánh Toast/Square/KiotViet/CukCuk/OSS & lộ trình AI
│   └── DEPLOYMENT.md              # Triển khai Wi-Fi LAN, systemd, Docker/Cloud Run, backup
└── tests/                         # Bộ kiểm thử tự động E2E (149 kịch bản, 4 tầng)
```

---

## 4. Khởi chạy nhanh

**Yêu cầu:** Node.js **`>= 22.5.0`** (khuyến nghị Node 22 LTS). Không cần `npm install`.

```bash
# 1. Tải mã nguồn
git clone https://github.com/hoangvandat8679-dot/huong-viet-pos.git
cd huong-viet-pos

# 2. Chạy kiểm tra nhanh cú pháp & cấu trúc an toàn
npm run check

# 3. Khởi động máy chủ (mặc định http://0.0.0.0:8080)
npm start

# Tuỳ chọn: đổi cổng hoặc đường dẫn database
PORT=3000 HV_DB_PATH=./data/quan-chinh.db node --no-warnings server.js

# Tuỳ chọn: đóng gói bản trang chủ HTML ngoại tuyến (~3.67 MB)
npm run build:landing
```

Lần chạy đầu tiên tự động khởi tạo **24 bàn tiêu chuẩn**, **34 món ăn**, **12 công thức định lượng BOM**, **6 nhật ký kiểm toán mẫu** và dữ liệu hoá đơn đối soát tại `data/huong-viet.db`.

---

## 5. Phím tắt thao tác nhanh (KDS & POS)

*(Tự động bỏ qua khi đang gõ trong ô nhập liệu / tìm kiếm.)*

| Màn hình | Phím | Chức năng |
| :--- | :---: | :--- |
| **Bếp (KDS)** | `1` – `9` | Bắt đầu nấu / Ra món cho phiếu hiển thị thứ *N* |
| | `R` | Làm mới bảng phiếu bếp |
| | `F` | Đặt con trỏ vào ô tìm kiếm |
| | `V` | Chuyển đổi chế độ *Theo phiếu ⇄ Gộp theo món* |
| | `A` | Bật/tắt âm báo chuông |
| | `?` | Mở bảng hướng dẫn phím tắt |
| **Thu ngân (POS)** | `F2` | Mở hộp thoại thêm món an toàn (`#dlg-pos-add-item`) |
| | `F4` | Mở báo cáo chốt ca làm việc (**Z-Report**) |
| | `F8` | Mở hộp thoại thanh toán đơn đang chọn |
| | `?` | Mở bảng hướng dẫn phím tắt |

---

## 6. Kiểm thử tự động (149/149 E2E)

```bash
# Kiểm tra nhanh cú pháp, an toàn HTML (0 submit) & cân bằng CSS
npm run check

# Chạy toàn bộ 149 kịch bản kiểm thử E2E (API, WebSocket, giải mã QR jsQR, kiểm định .xlsx & Chrome 5 màn hình)
npm test
```

---

## 7. Giám sát sức khoẻ, Sao lưu & Bảo mật

- **Kiểm tra trạng thái máy chủ:** `GET /api/health` → trả về `status: "healthy"`, `storage` (`sqlite` / `json`), `version: "2.0.0"`, `uptimeSec` và bộ đếm `dishes`, `tables`, `openOrders`, `lowStock`.
- **Sao lưu nhanh:** Vào `/admin` → **Cài đặt Quán → Sao lưu & Hệ thống → Tải bản sao lưu (.json)** (gọi `GET /api/admin/backup`).
- **Bảo mật:** Chặn duyệt thư mục (`realpath` containment cho `/images/*`), chặn truy cập trực tiếp `src/`, `data/`, `public/`, `docs/`, `scripts/`, tệp cấu hình và `*.db`; prepared statements toàn bộ SQL; escape HTML chống XSS; cảnh báo hai bước trước mọi thao tác xoá dữ liệu. Chi tiết tại [`SECURITY.md`](./SECURITY.md) và [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md).

---

## 8. Tài liệu kỹ thuật & Lộ trình

- [Kiến trúc hệ thống (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md)
- [Tham chiếu API & WebSocket (`docs/API_REFERENCE.md`)](./docs/API_REFERENCE.md)
- [Triển khai, Docker & Sao lưu (`docs/DEPLOYMENT.md`)](./docs/DEPLOYMENT.md)
- [Đối sánh tính năng & Lộ trình (`docs/FEATURE_BENCHMARK.md`)](./docs/FEATURE_BENCHMARK.md)
- [Chính sách bảo mật (`SECURITY.md`)](./SECURITY.md)

**Lộ trình tiếp theo:** Đăng nhập phân quyền PIN/JWT (`v2.1`) → VietQR động Napas & in nhiệt ESC/POS LAN (`v2.2`) → Gợi ý định lượng BOM & nhãn dị ứng bán tự động (`v2.3`).
