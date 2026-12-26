# Hướng dẫn Triển khai & Bảo mật (Deployment Guide) — Hương Việt v2.1

## 1. Triển khai tại quán trên mạng LAN Wi-Fi

### Yêu cầu tối thiểu
- Máy chủ mini PC / laptop chạy Linux, macOS hoặc Windows.
- **Node.js `>= 22.5.0`** (không cần `npm install`, không cần cài DB rời).
- Router Wi-Fi ổn định, gán IP tĩnh cho máy chủ (ví dụ `192.168.1.15`).

### Khởi chạy nhanh
```bash
git clone https://github.com/hoangvandat8679-dot/huong-viet-pos.git
cd huong-viet-pos
cp .env.example .env   # tham khảo biến môi trường
PORT=8080 HOST=0.0.0.0 npm start
```

- Trang khách / QR: `http://192.168.1.15:8080/` (`/order?ban=01`)
- Kiosk Chấm công: `http://192.168.1.15:8080/clock` (`/cham-cong`)
- Màn hình Bếp: `http://192.168.1.15:8080/kitchen` (`/bep`)
- Màn hình Phục vụ: `http://192.168.1.15:8080/hall`
- Thu ngân POS: `http://192.168.1.15:8080/pos` (`/thanh-toan`)
- Quản trị Admin: `http://192.168.1.15:8080/admin` (`/quan-tri`)

### Biến môi trường bảo mật quan trọng
| Biến | Mặc định | Khuyến nghị Production |
| :--- | :---: | :--- |
| `HOST` | `0.0.0.0` | `127.0.0.1` nếu đứng sau Reverse Proxy (Nginx/Caddy) |
| `PORT` | `8080` | `8080` |
| `HV_DB_PATH` | `./data/huong-viet.db` | Đường dẫn ổ đĩa bền vững, quyền `chmod 600` |
| `HV_DEMO_HINTS` | `1` (bật khi demo) | **`0`** (tắt hoàn toàn gợi ý tài khoản demo) |
| `TRUST_PROXY` | `0` | **`1`** chỉ khi chạy sau Reverse Proxy tin cậy để đọc `x-forwarded-for` và `x-forwarded-proto` |

---

## 2. Chạy nền bằng `systemd` (Linux)

```ini
# /etc/systemd/system/huong-viet.service
[Unit]
Description=Huong Viet Restaurant POS v2.1
After=network.target

[Service]
Type=simple
User=pos
WorkingDirectory=/opt/huong-viet-pos
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=8080
Environment=HV_DEMO_HINTS=0
Environment=TRUST_PROXY=1
Environment=HV_DB_PATH=/opt/huong-viet-pos/data/huong-viet.db
ExecStart=/usr/bin/node --no-warnings server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

---

## 3. Docker & Cloud Run

```dockerfile
FROM node:22-alpine
WORKDIR /app
COPY server.js package.json build.py ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
ENV HOST=0.0.0.0 PORT=8080 HV_DEMO_HINTS=0 HV_DB_PATH=/app/data/huong-viet.db
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8080/api/health || exit 1
CMD ["node", "--no-warnings", "server.js"]
```

> Gắn volume bền vững cho `/app/data` để giữ SQLite, lịch sử phiên và nhật ký `audit_logs`.

---

## 4. Sao lưu & Khôi phục

- **Health check công khai:** `GET /api/health` trả `{ ok: true, status: "healthy", service: "huong-viet-pos", version: "2.0.0" }` (không lộ số đơn/bàn/kho cho người chưa đăng nhập). Đăng nhập `manager` để xem thêm `storage`, `uptimeSec`, `counts`.
- **Sao lưu JSON an toàn:** Vào `/admin → Cài đặt Quán → Sao lưu & Hệ thống → Tải bản sao lưu (.json)` (`GET /api/admin/backup`, yêu cầu quyền `manager`; tự động loại bỏ `pin_hash`, `pin_salt`, `staff_sessions`).
- **Sao lưu nhị phân SQLite:** dừng tiến trình hoặc dùng SQLite backup API, lưu `data/huong-viet.db` vào nơi mã hóa ngoài máy chủ.

---

## 5. Checklist trước khi vận hành thực tế (Production & Demo-PIN Warning)

- [ ] **Đổi toàn bộ mã PIN demo (`NV01`–`NV08`: `123456`..`890123`)** ngay lần đăng nhập đầu tiên.
- [ ] Đặt **`HV_DEMO_HINTS=0`** để tắt endpoint `/api/auth/demo-hints` và ẩn chip gợi ý nhanh.
- [ ] Bật **HTTPS/TLS** (Nginx / Caddy / Cloudflare Tunnel) để trình duyệt gửi cookie `hv_session` với cờ **`Secure`** và nhận `HSTS`.
- [ ] Chỉ đặt **`TRUST_PROXY=1`** khi chắc chắn mọi lưu lượng đi qua proxy tin cậy (ngăn giả mạo `X-Forwarded-For`).
- [ ] Đặt thêm cổng **VPN / Cloudflare Access / MFA** trước `/admin` nếu quản lý từ xa qua Internet.
- [ ] Phân quyền tệp dữ liệu `chmod 600 data/huong-viet.db` và bật mã hóa ổ đĩa ở tầng hệ điều hành.
- [ ] Kiểm tra định kỳ `/admin → Hóa đơn & Ca làm → Nhật ký & Bảo mật` (cảnh báo bất thường `auth.lockout`, hủy đơn/món cao, chênh két `>50k`, ca mở `>12h`).
- [ ] Thử khôi phục bản sao lưu tối thiểu 1 lần/tháng.
