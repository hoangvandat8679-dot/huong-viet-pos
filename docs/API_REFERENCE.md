# Tài liệu API & WebSocket (API Reference) — Hương Việt v2.0

Tất cả endpoint REST trả về JSON chuẩn `{ ok: true, ... }` (hoặc `{ ok: false, error, code }` khi lỗi) với mã HTTP phù hợp (`200`, `201`, `400`, `404`, `409`). Header mặc định: `Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.

---

## 1. Hệ thống, Khởi tạo & Cấu hình

| Phương thức | Đường dẫn | Mô tả |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Kiểm tra sức khoẻ: `status`, `service`, `version` (`2.0.0`), `storage` (`sqlite`/`json`), `uptimeSec`, `counts: { dishes, tables, openOrders, lowStock }` |
| `GET` | `/api/bootstrap` | Dữ liệu khởi tạo toàn hệ thống (`settings`, `tables`, `menu`, `orders`, `alerts`, `businessDate`, `allergens`, ...) |
| `GET` | `/api/network-info` | Tự động dò các địa chỉ IP Wi-Fi / LAN cục bộ để tạo URL mã QR |
| `GET` | `/api/settings` · `/api/admin/settings` | Đọc cấu hình nhà hàng |
| `PUT` | `/api/settings` | Cập nhật cấu hình (ví dụ `qr_base_url`) |
| `PATCH` | `/api/admin/settings` | Cập nhật từng phần cài đặt quán (ghi `audit_logs`: `settings.update`) |
| `GET` | `/api/qr` | Sinh mã QR Vector SVG / PNG thẻ bàn (ISO/IEC 18004) |
| `GET` | `/api/admin/backup` | Tải xuống bản chụp toàn hệ thống JSON (`huong-viet-backup-YYYY-MM-DD.json`) |

## 2. Bàn ăn & Phiên bàn

| Phương thức | Đường dẫn | Mô tả |
| :--- | :--- | :--- |
| `GET` | `/api/tables` | Danh sách bàn ăn kèm trạng thái & đơn mở hiện tại |
| `GET` | `/api/tables/:code/session` | Phiên bàn chi tiết (`table`, `order`, `items`, `alerts`) — trả `404` nếu bàn không tồn tại |
| `POST` | `/api/admin/tables` | Tạo bàn mới (`code`, `name`, `zone`, `seats`) |
| `PATCH` | `/api/admin/tables/:id` | Cập nhật thông tin bàn |
| `DELETE` | `/api/admin/tables/:id` | Xoá bàn (chặn `409 Conflict` nếu đang có khách/đơn mở; ghi `table.delete`) |

## 3. Thực đơn, Dị ứng & Tuỳ chọn (Modifiers)

| Phương thức | Đường dẫn | Mô tả |
| :--- | :--- | :--- |
| `GET` | `/api/menu` · `/api/admin/menu` | Danh sách món kèm `allergens: string[]`, `cost_price`, `available`, `active` |
| `POST` | `/api/admin/menu` | Thêm món mới (xác thực `allergens`; ghi `dish.create`) |
| `POST` | `/api/admin/menu/reset-stock` | Đặt lại toàn bộ món về *Còn hàng* |
| `PATCH` | `/api/admin/menu/:id` | Sửa món, bật/tắt *Còn hàng / Hết món*, cập nhật `allergens` (ghi `dish.update` / `dish.restore`) |
| `DELETE` | `/api/admin/menu/:id` | Ẩn/xoá mềm món (ghi `dish.delete`) |
| `GET` | `/api/admin/modifiers` | Danh mục tuỳ chọn/topping món ăn |
| `PATCH` | `/api/admin/modifiers/:id` | Ghi đè giá hoặc trạng thái bật/tắt của modifier |

## 4. Gọi món, Bếp (KDS), Phục vụ (Hall) & Thu ngân (POS)

| Phương thức | Đường dẫn | Mô tả |
| :--- | :--- | :--- |
| `GET` | `/api/orders` | Danh sách đơn mở (lọc theo trạng thái/bàn/loại) |
| `GET` | `/api/orders/:id` | Chi tiết đơn hàng |
| `POST` | `/api/orders` | Tạo đơn tại bàn (`dine_in`) hoặc mang về (`takeaway`), snapshot `unit_price` & `allergens` |
| `POST` | `/api/orders/:id/items` | Gọi thêm lượt món mới (`Lượt 2`, `Lượt 3`...) |
| `PATCH` | `/api/orders/:id/pricing` | Áp dụng giảm giá `%`/`VNĐ`, mã khuyến mãi, VAT, phí phục vụ |
| `POST` | `/api/orders/:id/move-table` | Chuyển đơn sang bàn trống khác |
| `POST` | `/api/orders/:id/merge-table` | Gộp đơn hai bàn |
| `POST` | `/api/orders/:id/split-checkout` | Tách hoá đơn và thanh toán một phần |
| `POST` | `/api/orders/:id/checkout` | Thanh toán (`cash`/`transfer`/`card`), hỗ trợ xử lý món chưa lên (`serve_all`/`cancel_unserved`), **tự động trừ kho BOM** |
| `POST` | `/api/orders/:id/cancel` | Huỷ toàn bộ đơn (ghi `order.cancel`) |
| `PATCH` | `/api/order-items/:id` | Cập nhật trạng thái món (`cooking`, `ready_for_hall`, `served`, `cancelled`) hoặc số lượng (ghi `order.void_item` khi huỷ) |
| `POST` | `/api/kitchen/batch` | Bếp thao tác hàng loạt theo bàn hoặc theo món |
| `POST` | `/api/hall/serve-batch` | Hall xác nhận đã mang ra hàng loạt |

## 5. Cảnh báo, Đặt bàn & Hoá đơn

| Phương thức | Đường dẫn | Mô tả |
| :--- | :--- | :--- |
| `GET` | `/api/alerts` | Danh sách cảnh báo phục vụ đang chờ |
| `POST` | `/api/alerts` | Khách gửi *Gọi nhân viên* hoặc *Yêu cầu thanh toán* |
| `PATCH` | `/api/alerts/:id/resolve` | Đánh dấu đã xử lý cảnh báo |
| `GET` | `/api/reservations` | Danh sách đặt bàn |
| `POST` | `/api/reservations` | Tạo yêu cầu đặt bàn mới (kèm món đặt trước nếu có) |
| `PATCH` | `/api/reservations/:id` | Cập nhật đặt bàn / gán bàn (`reserved`) |
| `POST` | `/api/reservations/:id/check-in` | Nhận bàn & chuyển món đặt trước thành đơn mở |
| `GET` | `/api/invoices/:id` | Chi tiết hoá đơn để hiển thị/in lại khổ 80mm |
| `GET` | `/api/admin/invoices` | Tra cứu danh sách hoá đơn đã thanh toán |

## 6. Doanh thu & Xuất Excel `.xlsx`

| Phương thức | Đường dẫn | Mô tả |
| :--- | :--- | :--- |
| `GET` | `/api/admin/revenue` | Thống kê doanh thu theo `period=day\|month\|year\|custom`, KPIs, Top món, cơ cấu thanh toán |
| `GET` | `/api/admin/revenue/export.xlsx` | Tải báo cáo **Excel `.xlsx` chuẩn ECMA-376** gồm 4 trang tính tiếng Việt |

## 7. Kho nguyên liệu, Công thức (BOM) & Nhật ký kiểm toán

| Phương thức | Đường dẫn | Mô tả |
| :--- | :--- | :--- |
| `GET` | `/api/admin/inventory` | Danh sách nguyên liệu, cảnh báo sắp hết & lịch sử kho |
| `POST` | `/api/admin/inventory` | Thêm nguyên liệu mới |
| `PATCH` | `/api/admin/inventory/:id` | Sửa thông tin nguyên liệu |
| `DELETE` | `/api/admin/inventory/:id` | Xoá nguyên liệu |
| `POST` | `/api/admin/inventory/:id/adjust` | Nhập/xuất/kiểm kê kho (ghi `inventory.adjust`) |
| `GET` | `/api/admin/recipes` | Toàn bộ công thức BOM theo món kèm `bom_cost`, `food_cost_pct`, `lines` |
| `GET` | `/api/admin/recipes/:dishId` | Chi tiết công thức BOM của một món |
| `PUT` | `/api/admin/recipes/:dishId` | Lưu công thức BOM (`lines`, tuỳ chọn `sync_cost_price`); ghi `recipe.update` |
| `GET` | `/api/admin/audit-logs?limit=100&action=` | Tra cứu nhật ký thao tác nhạy cảm |

## 8. Nhân sự, Khách hàng (CRM), Khuyến mãi & Ca làm việc

| Phương thức | Đường dẫn | Mô tả |
| :--- | :--- | :--- |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/admin/staff` · `/api/admin/staff/:id` | Quản lý hồ sơ & vai trò nhân viên |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/admin/customers` · `/api/admin/customers/:id` | Quản lý khách hàng & điểm tích lũy |
| `GET` | `/api/promotions` | Danh sách mã khuyến mãi khả dụng cho POS |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/admin/promotions` · `/api/admin/promotions/:id` | Quản trị chương trình khuyến mãi |
| `GET` | `/api/admin/shifts` | Lịch sử ca làm việc & chốt két (Z-Report) |
| `POST` | `/api/admin/shifts/open` | Mở ca mới (ghi `shift.open`) |
| `POST` | `/api/admin/shifts/close` | Đóng ca & đối soát tiền két (ghi `shift.close`) |

---

## 9. Sự kiện WebSocket Thời gian thực (`/ws`)

Kết nối tại `ws://<host>:<port>/ws` (RFC 6455, heartbeat 25 giây). Tin nhắn JSON dạng `{ type, payload, ts }`:

| Sự kiện (`type`) | Khi nào phát | Màn hình lắng nghe chính |
| :--- | :--- | :--- |
| `order:created` | Có đơn mới tại bàn hoặc mang về | Kitchen, POS, Hall, Admin |
| `order:updated` | Sửa giảm giá, chuyển/gộp bàn, thanh toán/huỷ đơn | POS, Kitchen, Hall, Storefront |
| `order:item_status` | Đổi trạng thái món (bắt đầu nấu, ra món, đã phục vụ, huỷ món) | Storefront, Kitchen, Hall, POS |
| `invoice:paid` | Chốt thanh toán hoá đơn | Admin, POS, Storefront |
| `tables:updated` | Thêm/sửa/xoá bàn hoặc đổi trạng thái bàn | POS, Admin, Storefront |
| `menu:updated` | Thêm/sửa/ẩn món, đổi tồn kho, sửa `allergens` | Storefront, POS, Admin, Kitchen |
| `modifiers:updated` | Đổi giá/trạng thái tuỳ chọn & topping | Storefront, POS, Admin |
| `recipes:updated` | Cập nhật công thức định lượng BOM | Admin |
| `inventory:updated` | Nhập/xuất kho thủ công hoặc trừ kho tự động sau checkout | Admin |
| `alert:created` / `alert:resolved` | Khách gọi phục vụ/thanh toán hoặc đã xử lý | Hall, POS |
| `reservation:created` / `reservation:updated` | Đặt bàn mới, gán bàn, check-in | POS, Admin |
| `promotions:updated` | Thay đổi mã khuyến mãi | POS, Admin |
| `shifts:updated` | Mở/đóng ca làm việc | POS, Admin |
| `settings:updated` | Đổi cấu hình quán hoặc `qr_base_url` | Tất cả |
