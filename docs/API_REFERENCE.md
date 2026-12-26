# Tài liệu API & WebSocket (API Reference) — Hương Việt v2.1

Tất cả endpoint REST trả về JSON chuẩn `{ ok: true, ... }` (hoặc `{ ok: false, error, code }` khi lỗi) kèm HTTP Security Headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy`, `CSP`, `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`).

**Xác thực:** Cookie `hv_session` (`HttpOnly; SameSite=Lax`, token băm SHA-256 trong `staff_sessions`). Mọi mutation dùng cookie đều kiểm tra `Origin`/`Referer` cùng nguồn gốc (`403 CSRF_REJECTED`).

---

## 1. Xác thực & Phân quyền (`/api/auth/*`)

| Phương thức | Đường dẫn | Quyền tối thiểu | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/auth/me` | Công khai | Trả `{ ok, authenticated, staff }` (kèm `must_change_pin`, trạng thái chấm công hiện tại; ẩn `pin_hash`/`pin_salt`) |
| `GET` | `/api/auth/demo-hints` | Công khai | Chỉ trả `{ enabled: true, accounts }` khi `HV_DEMO_HINTS !== '0'` **và** tài khoản còn `must_change_pin === 1` |
| `POST` | `/api/auth/login` | Công khai | `{ staff_code, pin }` → cấp cookie `hv_session` (12h). Sai 5 lần → khóa 5 phút (`423` + `Retry-After` + `auth.lockout`); trả `attemptsLeft` |
| `POST` | `/api/auth/logout` | Công khai | Thu hồi phiên hiện tại, xóa cookie, ghi `auth.logout` |
| `POST` | `/api/auth/change-pin` | Đã đăng nhập | `{ current_pin, new_pin }` (`4–8` chữ số, chặn số lặp), đặt `must_change_pin = 0`, thu hồi phiên khác |
| `POST` | `/api/auth/verify-override` | Đã đăng nhập | `{ pin }` → kiểm tra PIN của `manager`/`admin` đang hoạt động (rate-limited) |

## 2. Chấm công nhân viên (`Chấm công` — `/api/clock/*` & `/api/admin/attendance`)

| Phương thức | Đường dẫn | Quyền tối thiểu | Mô tả |
| :--- | :--- | :---: | :--- |
| `POST` | `/api/clock/punch` | Công khai (cần PIN riêng) | `{ staff_code, pin, action: 'clock_in'\|'break_start'\|'break_end'\|'clock_out', note? }` → xác thực PIN chống chấm hộ (`401`), chặn trạng thái trùng (`409`), tính `worked_minutes`/`overtime_minutes` (`>480p`) |
| `GET` | `/api/clock/status` | Công khai / `manager` | Công khai: `{ workingCount, onBreakCount }`. Quản lý: trả thêm danh sách `activeStaff` |
| `GET` | `/api/admin/attendance?date=&staff_id=` | `manager` | `{ ok, items, live, summary: { workingCount, onBreakCount, totalHours, overtimeHours } }` |
| `PATCH` | `/api/admin/attendance/:id` | `manager` | Điều chỉnh giờ công (bắt buộc `note` lý do, nếu thiếu trả `400`), tính lại giờ làm, lưu `adjusted_by_name`, ghi `attendance.adjust` |

## 3. Hệ thống, Khởi tạo & Cấu hình

| Phương thức | Đường dẫn | Quyền tối thiểu | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/health` | Công khai / `manager` | Công khai: `{ ok, status, service, version }`. Quản lý: thêm `storage`, `uptimeSec`, `counts` |
| `GET` | `/api/bootstrap` | `kitchen`/`hall`/`cashier`/`manager` | Dữ liệu khởi tạo vận hành (ẩn `wifi_pass` cho khách) |
| `GET` | `/api/network-info` | `manager` | Dò IP Wi-Fi/LAN cục bộ để tạo URL QR |
| `GET` | `/api/settings` | Công khai | Đọc cấu hình quán (`wifi_pass` bị ẩn với khách chưa đăng nhập) |
| `GET` | `/api/admin/settings` | `manager` | Đọc đầy đủ cấu hình nhà hàng |
| `PUT` / `PATCH` | `/api/settings` · `/api/admin/settings` | `manager` | Cập nhật cấu hình quán (ghi `settings.update`) |
| `GET` | `/api/qr` | Công khai | Sinh mã QR Vector SVG/PNG (ISO/IEC 18004) |
| `GET` | `/api/admin/backup` | `manager` | Tải xuống bản chụp JSON (`huong-viet-backup-YYYY-MM-DD.json`) — **đã loại bỏ `pin_hash`, `pin_salt`, `staff_sessions`** |

## 4. Bàn ăn, Thực đơn, Dị ứng & Tuỳ chọn

| Phương thức | Đường dẫn | Quyền tối thiểu | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/tables` · `/api/tables/:code/session` | Công khai | Danh sách bàn & phiên gọi món của bàn |
| `POST` / `PATCH` / `DELETE` | `/api/admin/tables` · `/api/admin/tables/:id` | `manager` | Thêm/sửa/xoá bàn (chặn `409` nếu còn đơn mở) |
| `GET` | `/api/menu` | Công khai | Thực đơn kèm `allergens: string[]`, `available` |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/admin/menu` · `/api/admin/menu/:id` | `manager` | Quản trị món, giá vốn, trạng thái hết món, 8 nhãn dị ứng |
| `POST` | `/api/admin/menu/reset-stock` | `manager` | Đặt lại toàn bộ món về *Còn hàng* |
| `GET` / `PATCH` | `/api/admin/modifiers` · `/api/admin/modifiers/:id` | `manager` | Ghi đè giá hoặc bật/tắt topping/tuỳ chọn |

## 5. Gọi món, Bếp (KDS), Phục vụ (Hall) & Thu ngân (POS)

| Phương thức | Đường dẫn | Quyền tối thiểu | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/orders` · `/api/orders/:id` | Nhân viên | Danh sách & chi tiết đơn mở |
| `POST` | `/api/orders` | Công khai (clamp) / `cashier`+ | Khách gửi bị **ép `source='qr'`, `order_type='dine_in'`, `instant_serve=false`** (`item_id` bắt buộc). `cashier`/`manager` tạo được đơn `pos`/`takeaway` |
| `POST` | `/api/orders/:id/items` | Công khai (clamp) / Nhân viên | Gọi thêm lượt món (`instant_serve` bị ép `false` với khách) |
| `PATCH` | `/api/orders/:id/pricing` | `cashier` / `manager` | Giảm giá `%`/`VNĐ`, KM, VAT, phí PV (**giảm `>20%` bởi `cashier` cần `override_pin` Quản lý**) |
| `POST` | `/api/orders/:id/move-table` · `merge-table` · `split-checkout` | `cashier` / `manager` | Chuyển bàn, gộp bàn, tách hoá đơn |
| `POST` | `/api/orders/:id/checkout` | `cashier` / `manager` | Thanh toán (`cash`/`transfer`/`card`), hỗ trợ `unserved_action: 'serve_all'\|'cancel_unserved'`, tự trừ kho BOM |
| `POST` | `/api/orders/:id/cancel` | `cashier` (**+Override**) / `manager` | Huỷ đơn; `cashier` thiếu `override_pin` trả **`403 MANAGER_OVERRIDE_REQUIRED`**, duyệt xong ghi cả `actor` & `authorizer` |
| `PATCH` | `/api/order-items/:id` | Theo vai trò | `kitchen`/`chef`: `pending→cooking→ready_for_hall`; `hall`: `ready_for_hall→served`; huỷ món (`cancelled`) bởi `cashier` **cần `override_pin` Quản lý** |
| `POST` | `/api/kitchen/batch` | `kitchen` / `chef` / `manager` | Bếp thao tác hàng loạt |
| `POST` | `/api/hall/serve-batch` | `hall` / `cashier` / `manager` | Phục vụ xác nhận mang ra hàng loạt |

## 6. Cảnh báo, Đặt bàn, Hoá đơn & Báo cáo

| Phương thức | Đường dẫn | Quyền tối thiểu | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` / `PATCH` | `/api/alerts` · `/api/alerts/:id/resolve` | `hall` / `cashier` / `manager` | Danh sách & xử lý cảnh báo phục vụ |
| `POST` | `/api/alerts` | Công khai (rate-limited) | Khách gửi *Gọi nhân viên / Yêu cầu tính tiền* |
| `GET` / `POST` / `PATCH` | `/api/reservations` · `/api/reservations/:id` | `POST` công khai; còn lại `cashier`+ | Quản trị đặt bàn |
| `POST` | `/api/reservations/:id/check-in` | `cashier` / `manager` | Nhận bàn & chuyển thành đơn mở |
| `GET` | `/api/invoices/:id` | `cashier` / `manager` | Xem/in lại hoá đơn 80mm |
| `GET` | `/api/admin/invoices` | `cashier` / `manager` | Tra cứu danh sách hoá đơn |
| `GET` | `/api/admin/revenue` | `cashier` / `manager` | Doanh thu theo `period=day\|month\|year\|custom` |
| `GET` | `/api/admin/revenue/export.xlsx` | `manager` | Xuất **Excel `.xlsx` ECMA-376** 4 sheet (đã trung hòa `CWE-1236`) |

## 7. Kho nguyên liệu, BOM, Nhật ký kiểm toán & Bảo mật

| Phương thức | Đường dẫn | Quyền tối thiểu | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/admin/inventory` · `/:id` · `/:id/adjust` | `manager` | Quản trị kho & nhập/xuất/kiểm kê |
| `GET` / `PUT` | `/api/admin/recipes` · `/api/admin/recipes/:dishId` | `manager` | Đọc/lưu định lượng BOM, `bom_cost`, `food_cost_pct`, tuỳ chọn `sync_cost_price` |
| `GET` | `/api/admin/audit-logs?limit=100&action=` | `manager` | Nhật ký bất biến kèm `actor_code`, `actor_name`, `actor_role`, `authorizer_name`, `ip_address` |
| `GET` | `/api/admin/security/anomalies` | `manager` | Quét cảnh báo bất thường (PIN demo, khóa PIN, hủy đơn/món cao, chênh két `>50k`, ca mở `>12h`) |

## 8. Nhân sự, CRM, Khuyến mãi & Ca làm việc

| Phương thức | Đường dẫn | Quyền tối thiểu | Mô tả |
| :--- | :--- | :---: | :--- |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/admin/staff` · `/api/admin/staff/:id` | `manager` | Quản lý hồ sơ, `staff_code`, vai trò, đặt lại `pin` (đặt `must_change_pin=1` & thu hồi phiên) |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/admin/customers` · `/api/admin/customers/:id` | `manager` | CRM & điểm tích lũy |
| `GET` | `/api/promotions` | `cashier` / `manager` | Mã KM khả dụng cho POS |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/admin/promotions` · `/api/admin/promotions/:id` | `manager` | Quản trị khuyến mãi |
| `GET` | `/api/admin/shifts` | `cashier` / `manager` | Lịch sử ca làm & Z-Report |
| `POST` | `/api/admin/shifts/open` · `/api/admin/shifts/close` | `cashier` / `manager` | Mở/đóng ca — danh tính thu ngân lấy **strict từ phiên** |

---

## 9. Sự kiện WebSocket (`/ws`) — CSWSH & `staffOnly`

Handshake kiểm tra `Origin` trùng `Host` (chặn CSWSH `403`). Kết nối kèm cookie `hv_session` hợp lệ nhận thêm nhóm `staffOnly`.

| Nhóm | Sự kiện (`type`) | Phạm vi phát |
| :--- | :--- | :---: |
| **Công khai** | `menu:updated`, `tables:updated`, `modifiers:updated`, `promotions:updated`, `settings:updated` | Mọi kết nối |
| **Nội bộ (`staffOnly`)** | `order:created`, `order:updated`, `order:item_status`, `invoice:paid`, `alert:created`, `alert:resolved`, `reservation:created`, `reservation:updated`, `recipes:updated`, `inventory:updated`, `shifts:updated`, `attendance:updated`, `staff:updated`, `audit:updated`, `security:alert` | Chỉ nhân viên đã đăng nhập |
