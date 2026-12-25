# Hướng dẫn Triển khai (Deployment Guide) — Hương Việt v2.0

## 1. Triển khai tại quán trên mạng LAN Wi-Fi (Khuyến nghị cho vận hành nội bộ)

### Yêu cầu tối thiểu
- 1 máy chủ mini PC / laptop chạy Linux, macOS hoặc Windows.
- **Node.js `>= 22.5.0`** (không cần cài `npm install`, không cần cài PostgreSQL/MySQL).
- Router Wi-Fi ổn định, gán **IP tĩnh (DHCP Reservation)** cho máy chủ (ví dụ `192.168.1.15`).

### Các bước chạy nhanh
```bash
git clone https://github.com/hoangvandat8679-dot/huong-viet-pos.git
cd huong-viet-pos
cp .env.example .env   # tuỳ chọn tham khảo biến môi trường
PORT=8080 HOST=0.0.0.0 npm start
```

Server sẽ in ra địa chỉ mạng LAN:
```text
[Hương Việt] Máy chủ đang chạy tại http://localhost:8080
[Hương Việt] Mạng LAN (QR Bàn):   http://192.168.1.15:8080
```

### Cấu hình mã QR & In ấn tại quán
1. Mở `http://192.168.1.15:8080/admin` → tab **Bàn & Mã QR**.
2. Chọn chip IP Wi-Fi LAN (`http://192.168.1.15:8080`) → nhấn **Lưu cấu hình**.
3. Nhấn **Tải ảnh QR** (`600×720px` `.png`) cho từng bàn để in decal/mica, hoặc **In tất cả mã QR** theo lưới 3 cột chuẩn khổ A4.
4. Trên máy tính bảng Bếp (`/kitchen`), Phục vụ (`/hall`), Thu ngân (`/pos`), mở trình duyệt và chọn **Thêm vào màn hình chính** (chế độ toàn màn hình) để thao tác như ứng dụng gốc.

---

## 2. Chạy nền bằng `systemd` (Linux)

```ini
# /etc/systemd/system/huong-viet.service
[Unit]
Description=Huong Viet Restaurant POS v2.0
After=network.target

[Service]
Type=simple
User=pos
WorkingDirectory=/opt/huong-viet-pos
Environment=NODE_ENV=production
Environment=HOST=0.0.0.0
Environment=PORT=8080
Environment=HV_DB_PATH=/opt/huong-viet-pos/data/huong-viet.db
ExecStart=/usr/bin/node --no-warnings server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now huong-viet
curl -s http://localhost:8080/api/health
```

---

## 3. Sẵn sàng cho Docker & Cloud Run

Vì ứng dụng **không có dependency ngoài**, Dockerfile rất gọn (Node 22 Alpine/Slim):

```dockerfile
FROM node:22-alpine
WORKDIR /app
COPY server.js package.json build.py ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
ENV HOST=0.0.0.0 PORT=8080 HV_DB_PATH=/app/data/huong-viet.db
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8080/api/health || exit 1
CMD ["node", "--no-warnings", "server.js"]
```

> **Lưu ý khi chạy Cloud Run / Container không trạng thái (Stateless):** Gắn volume bền vững (Persistent Disk / GCS Fuse) cho `/app/data` hoặc sao lưu định kỳ qua `/api/admin/backup` vì SQLite lưu trạng thái tại tệp `data/huong-viet.db`.

---

## 4. Sao lưu & Khôi phục (Backup & Restore)

- **Kiểm tra sức khoẻ hệ thống**: `GET /api/health` trả về trạng thái `healthy`, chế độ lưu trữ (`sqlite` hoặc `json`), thời gian hoạt động `uptimeSec`, số món/bàn/đơn mở/nguyên liệu sắp hết.
- **Tải bản sao lưu nhanh (JSON Snapshot)**: Vào **Quản trị → Cài đặt Quán → Sao lưu & Hệ thống → Tải bản sao lưu (.json)** (gọi `GET /api/admin/backup`, gồm `settings`, `tables`, `menu_items`, `ingredients`, `dish_recipes`, `staff`, `customers`, `promotions`, `shifts`, `audit_logs`, `invoices_count`).
- **Sao lưu nhị phân SQLite an toàn**:
  ```bash
  # Dùng khi dừng server hoặc sao chép cả bộ WAL
  cp data/huong-viet.db backups/huong-viet-$(date +%F).db
  ```
- **Khôi phục SQLite**: Dừng tiến trình server, chép tệp `.db` sao lưu vào `data/huong-viet.db` (xóa `-wal`/`-shm` cũ nếu khôi phục từ bản sạch), sau đó khởi động lại `npm start`.

---

## 5. Danh sách kiểm tra bảo mật trước khi mở ra Internet (Security Checklist)

- [ ] Đặt Reverse Proxy (Nginx / Caddy / Cloudflare Tunnel) bật **HTTPS/TLS** bắt buộc.
- [ ] Bật lớp xác thực (Basic Auth / SSO / Cloudflare Access / VPN) trước `/admin`, `/quan-tri`, `/api/admin/*`, `/pos`, `/kitchen`, `/hall`.
- [ ] Giữ nguyên cơ chế chặn tệp nhạy cảm trong `server.js` (không mount trực tiếp thư mục `data/` hoặc `src/` lên Nginx static).
- [ ] Chỉ mở cổng `443` trên tường lửa; giữ cổng `8080` lắng nghe nội bộ `127.0.0.1` nếu chạy sau proxy.
- [ ] Kiểm tra log `audit_logs` hằng tuần đối với các thao tác hủy món, hủy đơn, điều chỉnh kho và sửa giá vốn BOM.
- [ ] Thiết lập lịch sao lưu tự động hằng ngày bằng cron / `/api/admin/backup` và kiểm thử khôi phục ít nhất 1 lần/tháng.
