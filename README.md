# Hương Việt — Hệ Thống Web Thực Khách, Gọi Món Mã QR, Bếp (KDS), Phục Vụ (Hall), Thu Ngân (POS) & Quản Trị Nhà Hàng

Hệ thống phần mềm vận hành nhà hàng Việt Nam **Full-Stack thời gian thực (Real-time)**, hoạt động **100% độc lập không phụ thuộc thư viện ngoài (Zero External Dependencies)** trên nền tảng **Node.js 22** (`node:http`, `node:sqlite` WAL + cơ chế dự phòng JSON tự động, WebSocket RFC 6455 nguyên bản, bộ mã hóa QR ISO/IEC 18004 Vector `<svg>` / `.png` ngoại tuyến, và bộ xuất báo cáo Excel `.xlsx` chuẩn ECMA-376 OpenXML 4 sheet tiếng Việt).

---

## 1. Tính năng nổi bật & 5 màn hình vận hành đồng bộ tức thì

Toàn bộ 5 màn hình kết nối qua **WebSocket (`/ws`)** tự động cập nhật ngay lập tức mà không cần tải lại trang:

| Phân hệ | Đường dẫn | Chức năng chính |
| :--- | :--- | :--- |
| **1. Trang chủ & Đặt bàn** | `/` | Trải nghiệm cuộn kể chuyện ẩm thực Việt mượt trên mọi khổ màn hình (điện thoại → màn hình 2K), xem chi tiết ảnh món đồng bộ `.webp`, chọn số suất `+/−`, đặt bàn trực tuyến. |
| **2. Thực khách Quét QR Gọi món** | `/order?ban=01` *(hoặc `/#goi-mon?ban=01`)* | Mở thẳng bàn tương ứng khi khách quét QR tại bàn; nhiều điện thoại cùng bàn gọi nhiều lượt (`Lượt 1`, `Lượt 2`…), theo dõi tiến trình 4 bước của từng món (*Chờ bếp → Đang chế biến → Chờ mang ra → Đã phục vụ*), nút *Gọi nhân viên* và *Yêu cầu thanh toán*. |
| **3. Màn hình Bếp (KDS)** | `/kitchen` *(hoặc `/bep`)* | Nhận phiếu món mới kèm chuông báo âm thanh, đồng hồ đếm thời gian chờ theo ngưỡng SLA (`<5p` chuẩn, `5–10p` chú ý, `≥10p` trễ), chế độ xem **Theo phiếu** hoặc **Gộp theo món**, nút 1 chạm *Bắt đầu nấu*, *Ra món / Ra hết phiếu* chuyển thẳng sang màn hình Hall, và *Hoàn tác*. |
| **4. Màn hình Phục vụ (Hall)** | `/hall` | Hiển thị danh sách món bếp vừa ra kèm đầy đủ ảnh món, số bàn, khu vực, số ghế, số lượt, khẩu phần, ghi chú của khách; ưu tiên cảnh báo *Gọi nhân viên / Yêu cầu thanh toán*; nút 1 chạm *Xác nhận đã đáp món cho khách*. |
| **5. Màn hình Thu ngân (POS)** | `/pos` *(hoặc `/thanh-toan`)* | Sơ đồ bàn trực quan theo khu vực & trạng thái, nhận khách đặt trước (*Nhận bàn*), tạo *Đơn mang về*, tìm món thêm nhanh (có chế độ *Phục vụ ngay*), tăng/giảm `+/−` hoặc *Huỷ món* có lý do, *Chuyển bàn*, *Gộp bàn*, *Tách hoá đơn*, chiết khấu `%` / `VNĐ`, thuế VAT, phí phục vụ, thanh toán *Tiền mặt / Chuyển khoản / Thẻ* (tính tiền thừa & kiểm tra món chưa lên), in phiếu tính tiền khổ nhiệt 80mm. |
| **6. Trang Quản trị (Admin)** | `/admin` *(hoặc `/quan-tri`)* | **Bàn & Mã QR**: cấu hình IP mạng LAN, thêm/sửa/xoá bàn (chặn xoá bàn đang có khách), tải thẻ QR `.png` độ phân giải cao, in lẻ hoặc in hàng loạt mã QR khổ A4.<br>**Thực đơn & Tồn kho**: bật/tắt 1 chạm *Còn hàng ⇄ Hết món* đồng bộ tức thì lên mọi màn hình, thêm/sửa/ẩn món.<br>**Doanh thu & Báo cáo**: lọc *Theo Ngày / Tháng / Năm / Tuỳ chọn*, biểu đồ doanh thu SVG, Top món bán chạy, cơ cấu thanh toán, tra cứu & in lại hoá đơn, xuất file **Excel `.xlsx`** 4 trang tính. |

---

## 2. Yêu cầu hệ thống & Khởi chạy trên mọi máy

- **Node.js phiên bản `>= 22.5.0`** (khuyến nghị Node.js 22 LTS).
- Không cần cài đặt cơ sở dữ liệu rời và không cần `npm install` để chạy ứng dụng.

### Các bước chạy nhanh

```bash
# 1. Tải mã nguồn từ kho lưu trữ riêng tư (Private Repository)
git clone https://github.com/hoangvandat8679-dot/huong-viet-pos.git
cd huong-viet-pos

# 2. Khởi động máy chủ (mặc định lắng nghe trên 0.0.0.0:8080)
npm start
# Hoặc chỉ định cổng tuỳ ý:
PORT=8080 node --no-warnings server.js
```

Khi khởi động lần đầu, hệ thống tự động khởi tạo cơ sở dữ liệu tại `data/huong-viet.db` gồm **24 bàn tiêu chuẩn** (Sân vườn, Trong nhà, Phòng riêng), **34 món ăn Việt Nam** đồng bộ hình ảnh `.webp`, cùng dữ liệu doanh thu mẫu để sẵn sàng đối soát báo cáo.

---

## 3. Hướng dẫn mở trên nhiều thiết bị (Điện thoại, Tablet, Máy tính) & In mã QR dán bàn

Để thực khách dùng điện thoại quét mã QR gọi món và các màn hình **Bếp / Hall / Thu ngân / Quản trị** hoạt động trên nhiều máy khác nhau:

1. **Kết nối chung mạng Wi-Fi / LAN**: Đảm bảo máy tính chạy `npm start` và các máy tính bảng (Bếp, Hall, POS) cũng như Wi-Fi khách hàng nằm trong cùng mạng nội bộ (hoặc trỏ qua tên miền/tunnel HTTPS nếu triển khai Internet).
2. **Chọn địa chỉ IP mạng LAN cho mã QR**:
   - Mở trang Quản trị tại `http://<IP-máy-chủ>:8080/admin` (ví dụ `http://192.168.1.15:8080/admin`).
   - Tại tab **Bàn & Mã QR**, hệ thống tự động phát hiện và gợi ý các nút chip **Wi-Fi LAN** (`http://192.168.x.x:8080`). Nhấn chọn chip IP LAN của máy chủ rồi nhấn **Lưu cấu hình**.
   - *(Lưu ý: Nếu để `localhost`, hệ thống sẽ hiện cảnh báo màu vàng vì `localhost` chỉ mở được trên chính máy chủ).*
3. **Thêm/bớt bàn & In mã QR**:
   - Nhấn **`+ Thêm bàn mới`** để tạo bàn số hoặc phòng riêng (ví dụ `25`, `VIP-1`), chọn khu vực và số ghế.
   - Nhấn **`Tải ảnh QR`** trên từng bàn để tải thẻ `.png` (`600×720px`) sắc nét gửi in mica/decal, hoặc nhấn **`In tất cả mã QR`** để dàn trang lưới 3 cột chuẩn khổ giấy A4.

---

## 4. Cấu trúc thư mục dự án

```text
.
├── server.js               # Máy chủ HTTP tĩnh, định tuyến giao diện & gắn kết API + WebSocket
├── package.json            # Cấu hình npm start & npm test (Node.js >= 22.5)
├── lib/
│   ├── db.js               # Lớp lưu trữ SQLite WAL (node:sqlite) + JSON fallback tự động
│   ├── api.js              # 37 REST API endpoints vận hành nhà hàng & tính toán tài chính
│   ├── ws.js               # Máy chủ WebSocket RFC 6455 nguyên bản (heartbeat + broadcast)
│   ├── qr.js               # Bộ sinh mã QR ISO/IEC 18004 ngoại tuyến (Node & window.HVQR)
│   └── xlsx.js             # Bộ đóng gói báo cáo Excel .xlsx chuẩn ECMA-376 OpenXML (4 sheets)
├── shared/
│   ├── ops.css             # Hệ thống giao diện tối sang trọng dùng chung cho Bếp/Hall/POS/Admin
│   └── client.js           # SDK trình duyệt (fetch API, tự động kết nối lại WS, âm báo Web Audio)
├── index.html / style.css / app.js   # Giao diện thực khách, đặt bàn & gọi món QR tại bàn
├── kitchen.html / .css / .js         # Màn hình Bếp (KDS)
├── hall.html / .css / .js            # Màn hình Phục vụ (Hall / Runner)
├── pos.html / .css / .js             # Màn hình Thu ngân & Thanh toán (POS)
├── admin.html / .css / .js           # Trang Quản trị (Bàn & QR, Thực đơn & Kho, Doanh thu & Excel)
├── images/                           # 38 ảnh món ăn & không gian định dạng .webp đồng bộ
├── build.py                          # Công cụ đóng gói bản HTML độc lập khi cần xem ngoại tuyến
└── tests/                            # Bộ kiểm thử tự động E2E đa màn hình (149 kịch bản)
```

---

## 5. Kiểm thử tự động (E2E Test Suite)

Dự án đi kèm bộ kiểm thử tự động gồm **149 bài kiểm thử** (API, WebSocket, giải mã điểm ảnh QR bằng `jsQR`, kiểm định cấu trúc ZIP/XML file `.xlsx` và giả lập đồng thời 5 màn hình trình duyệt Chrome):

```bash
npm test
```
