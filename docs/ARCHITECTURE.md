# Kiến trúc Hệ thống — Hương Việt Full-Stack POS v2.0

## 1. Triết lý thiết kế (Zero-Dependency Native Node.js 22)

Hương Việt được xây dựng trên **100% API gốc của Node.js 22** — không `express`, không `socket.io`, không `sqlite3` native bindings, không `xlsx` hay `qrcode` từ npm:

| Thành phần | Mô-đun / Chuẩn kỹ thuật | Tệp nguồn |
| :--- | :--- | :--- |
| HTTP & Static Router | `node:http`, `node:fs/promises`, ETag, realpath containment | `server.js` |
| REST API Router | Giao dịch nguyên tử, tính toán tiền nguyên `VNĐ`, hậu kiểm commit | `src/server/api.js` |
| Persistence Engine | `node:sqlite` (WAL mode) + cơ chế **JSON Fallback** tự động | `src/server/db.js` |
| Real-time WebSocket | Giao thức **RFC 6455** nguyên bản (upgrade, frame mask, ping/pong, broadcast) | `src/server/ws.js` |
| QR Matrix & PNG/SVG | **ISO/IEC 18004** UMD (chạy cả Node & trình duyệt `window.HVQR`) | `src/server/qr.js` |
| Excel Exporter | **ECMA-376 OpenXML `.xlsx`** 4 trang tính tiếng Việt (`node:zlib`) | `src/server/xlsx.js` |
| Modifiers & Allergens | Danh mục topping/tuỳ chọn & **8 nhãn dị ứng/khẩu phần** UMD | `src/server/modifiers.js` |

---

## 2. Sơ đồ kiến trúc tổng thể

```mermaid
flowchart LR
  subgraph Clients["5 Màn hình đồng bộ thời gian thực (Zero CDN)"]
    G["Thực khách<br/>/ & /order?ban=XX"]
    K["Bếp (KDS)<br/>/kitchen · /bep"]
    H["Phục vụ (Hall)<br/>/hall"]
    P["Thu ngân (POS)<br/>/pos · /thanh-toan"]
    A["Quản trị (Admin)<br/>/admin · /quan-tri"]
  end

  subgraph Server["server.js (Node.js 22 · 0.0.0.0:8080)"]
    R["Static & Clean-Route Map<br/>src/web/* · public/images/*"]
    API["REST API Router<br/>src/server/api.js"]
    WS["WebSocket Hub (/ws)<br/>RFC 6455 · src/server/ws.js"]
    QR["QR Generator<br/>ISO/IEC 18004"]
    XLSX["Excel .xlsx<br/>ECMA-376 OpenXML"]
  end

  subgraph Storage["Persistence Layer (src/server/db.js)"]
    DB[("SQLite WAL<br/>data/huong-viet.db<br/>18 bảng")]
    JF[("JSON Fallback<br/>data/*.json")]
  end

  G & K & H & P & A <-->|"HTTP JSON + ETag"| R
  G & K & H & P & A <-->|"/api/*"| API
  G & K & H & P & A <-->|"ws://.../ws"| WS
  API --> QR
  API --> XLSX
  API -->|"Atomic TX"| DB
  DB -.->|"Tự động dự phòng"| JF
  API -.->|"Post-commit broadcast"| WS
```

---

## 3. Cấu trúc cơ sở dữ liệu (18 bảng — SQLite WAL & JSON Parity)

Tất cả bảng được định nghĩa trong `src/server/db.js` với migration an toàn (`PRAGMA table_info` + `ALTER TABLE`):

| Nhóm | Bảng | Vai trò chính |
| :--- | :--- | :--- |
| **Cấu hình & Mặt bằng** | `settings` | Thông tin quán, `qr_base_url`, thuế VAT, phí phục vụ, tiền tố hóa đơn |
| | `tables` | Danh sách bàn ăn (`code`, `name`, `zone`, `seats`, `status`) — mặc định 24 bàn |
| **Thực đơn & An toàn thực phẩm** | `menu_items` | 34 món ăn Việt Nam đồng bộ `.webp`, `price`, `cost_price`, `available`, `active`, **`allergens` (JSON array)** |
| | `modifier_overrides` | Ghi đè trạng thái/giá của tuỳ chọn & topping món ăn |
| | `dish_recipes` | **Định lượng công thức (BOM)**: `(dish_id, ingredient_id, qty_per_portion)` (12 món chủ lực seed sẵn) |
| **Vận hành & Gọi món** | `reservations` | Đặt bàn trước, gán bàn, đặt món trước & check-in sang đơn mở |
| | `orders` | Đơn tại bàn (`dine_in`) & mang về (`takeaway`), tổng tiền nguyên `VNĐ`, giảm giá, VAT, phí PV |
| | `order_items` | Từng dòng món theo lượt (`round_no`), trạng thái KDS (`pending → cooking → ready_for_hall → served / cancelled`), snapshot `unit_price`, `allergens` |
| | `service_alerts` | Yêu cầu gọi nhân viên (`call_staff`) & yêu cầu tính tiền (`request_bill`) |
| **Tài chính & Hóa đơn** | `invoices` | Hóa đơn đã thanh toán (`cash` / `transfer` / `card`), tiền khách đưa, tiền thối, `business_date` (UTC+7) |
| | `invoice_items` | Snapshot bất biến từng dòng món trên hóa đơn đã chốt |
| | `shifts` | Ca làm việc & báo cáo chốt két (Z-Report): tiền đầu ca, doanh thu theo PTTT, tiền thực kiểm |
| **Kho nguyên liệu** | `ingredients` | Danh mục nguyên liệu (`stock_qty`, `min_stock`, `unit`, `unit_cost`) |
| | `inventory_logs` | Lịch sử nhập/xuất/hao hụt kho — tự động ghi `reason: 'usage'` khi thanh toán món có công thức BOM |
| **Nhân sự, CRM & KM** | `staff` | Hồ sơ nhân viên, vai trò, ca trực |
| | `customers` | Khách hàng thân thiết, số điện thoại, điểm tích lũy, hạng thành viên |
| | `promotions` | Mã khuyến mãi (`percent` / `amount`), giá trị đơn tối thiểu, thời hạn, giới hạn lượt |
| **Giám sát & Bảo mật** | `audit_logs` | **Nhật ký kiểm toán** các thao tác nhạy cảm (`dish.*`, `table.delete`, `order.cancel`, `order.void_item`, `inventory.adjust`, `recipe.update`, `shift.*`, `settings.update`) |

---

## 4. Vòng đời dữ liệu thời gian thực (Order-to-Cash & BOM Deduction)

1. Khách quét QR `/order?ban=05` → gửi `POST /api/orders` → DB tạo `orders` + `order_items` (`pending`) và snapshot `unit_price` + `allergens`.
2. **Post-commit broadcast**: `wsHub` phát `order:created` và `tables:updated` đồng thời đến `/kitchen`, `/hall`, `/pos`, `/admin`.
3. Đầu bếp trên `/kitchen` (chuột hoặc phím tắt Bump Bar `1`–`9`) chuyển `pending → cooking → ready_for_hall` → phát `order:item_status`.
4. Phục vụ trên `/hall` xác nhận đã mang ra (`served`) và xử lý cảnh báo `service_alerts`.
5. Thu ngân trên `/pos` (hoặc phím tắt `F2` / `F4` / `F8`) áp dụng KM/giảm giá/VAT, chọn phương thức thanh toán và chốt `POST /api/orders/:id/checkout`:
   - Tạo `invoices` + `invoice_items`.
   - **Tự động trừ kho theo `dish_recipes` (BOM)** (giới hạn `>= 0`) và ghi `inventory_logs` (`reason: 'usage'`, `Xuất tự động HĐ #...`).
   - Giải phóng bàn về `empty` và phát `invoice:paid`, `inventory:updated`, `tables:updated`.
6. Báo cáo `/admin` (Doanh thu SVG, Top món, Xuất `.xlsx` 4 sheet) và Nhật ký `audit_logs` cập nhật ngay lập tức.

---

## 5. Mô hình bảo toàn tuyến URL & Tách lớp thư mục (`v2.0`)

Mã nguồn được tổ chức theo mô-đun (`src/server/`, `src/web/<screen>/`, `public/images/`) nhưng `server.js` ánh xạ đầy đủ đường dẫn công khai cũ thông qua `CLEAN_HTML_ROUTES`, `CLEAN_ASSET_ROUTES`, và `SHARED_SERVER_MODULES`:
- `/`, `/order` → `src/web/storefront/index.html`
- `/kitchen`, `/bep` → `src/web/kitchen/kitchen.html`
- `/hall` → `src/web/hall/hall.html`
- `/pos`, `/thanh-toan` → `src/web/pos/pos.html`
- `/admin`, `/quan-tri` → `src/web/admin/admin.html`
- `/images/*` → `public/images/*` (giới hạn `realpath` chặt chẽ)

## 6. Đóng gói ngoại tuyến (`build.py` & Artifact Parity)

- `python3 build.py [output.html]` (lệnh `npm run build:landing`) gom `src/web/storefront/{index.html,style.css,app.js}` và toàn bộ **38 ảnh `.webp`** trong `public/images/` thành một tệp HTML độc lập (~3.67 MB) để xem trước/trình diễn ngoại tuyến không cần server.
- Nguyên tắc bất biến của storefront: **chỉ 1 thẻ `<script src="app.js">`** và **0 thẻ `<button type="submit">`** trên toàn bộ 5 màn hình HTML (kiểm tra tự động bởi `npm run check`).
