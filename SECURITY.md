# Chính sách Bảo mật (Security Policy)

## Phiên bản được hỗ trợ

| Phiên bản | Trạng thái hỗ trợ |
| :--- | :--- |
| `2.x` (`main`) | Được hỗ trợ cập nhật bảo mật tích cực |
| `1.x` | Đã ngừng hỗ trợ (khuyến nghị nâng cấp lên `2.0.0`) |

## Các biện pháp bảo vệ tích hợp sẵn

1. **Chống tấn công duyệt thư mục (Path Traversal & Symlink Containment)**:
   - `server.js` kiểm tra URL thô trước khi chuẩn hóa để chặn mọi biến thể `..`, ký tự null (`\0`), hoặc dấu `\`.
   - `GET /images/*` chỉ phục vụ tệp nằm bên trong `public/images/` sau khi giải `fs.realpath()`.
   - Các thư mục nội bộ (`src/`, `data/`, `docs/`, `public/` trực tiếp, `scripts/`, `tests/`, `.github/`, `node_modules/`) và tệp cấu hình (`server.js`, `package.json`, `build.py`, `*.db`, `*.md`, `*.yml`) bị chặn trả về `403 Forbidden`.
2. **Chống XSS & SQL Injection**:
   - Toàn bộ câu truy vấn SQLite trong `src/server/db.js` sử dụng prepared statements tham số hóa.
   - Ghi chú khách hàng, tên món, tên bàn và mã khuyến mãi đều được mã hóa HTML khi hiển thị trên mọi màn hình (KDS, Hall, POS, Admin, QR Order).
3. **Header bảo mật HTTP**:
   - Phản hồi tĩnh và API luôn kèm `X-Content-Type-Options: nosniff`.
   - Các tuyến API và fallback HTML đặt `Cache-Control: no-store`.
4. **Kiểm soát tác vụ phá hủy (Anti-Delete Guards)**:
   - Chặn xóa bàn đang có đơn mở (`409 Conflict`).
   - Toàn bộ thao tác xóa dữ liệu trong trang Quản trị yêu cầu xác nhận hai bước (`#confirm-safety-chk`).
   - Mọi thao tác nhạy cảm (hủy món, hủy đơn, sửa công thức BOM, điều chỉnh kho, đóng ca, đổi cài đặt) đều ghi vào `audit_logs`.

## Lưu ý khi triển khai thực tế (Production Notice)

- Bản `v2.0.0` được thiết kế tối ưu cho **mạng LAN nội bộ nhà hàng** (không yêu cầu tài khoản đăng nhập cho màn hình KDS/Hall/POS để thao tác nhanh giờ cao điểm).
- **KHÔNG** mở trực tiếp cổng `8080` ra Internet công cộng khi chưa đặt lớp bảo vệ ở Reverse Proxy (Nginx/Caddy/Cloudflare Access/VPN) với HTTPS/TLS, xác thực người dùng cho `/admin` và `/api/admin/*`, cùng giới hạn tốc độ truy cập (rate limiting).
- Sao lưu định kỳ dữ liệu qua `GET /api/admin/backup` hoặc sao chép tệp SQLite (dùng SQLite backup API hoặc khi server dừng để đảm bảo đồng bộ WAL).

## Báo cáo lỗ hổng bảo mật

Vui lòng không mở Issue công khai cho lỗ hổng bảo mật nghiêm trọng. Hãy gửi báo cáo trực tiếp qua GitHub Security Advisories của kho lưu trữ riêng tư kèm theo:
- Mô tả ngắn gọn và các bước tái hiện (PoC).
- Ảnh hưởng dự kiến và phiên bản Node.js / commit đang chạy.
