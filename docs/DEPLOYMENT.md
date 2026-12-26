# Hướng dẫn Triển khai & Thiết bị (Deployment Guide) — Hương Việt v2.5

## 1. Cấu hình tách mạng Zero-Open-Ports (`deploy/`)

| Tệp | Vai trò |
| :--- | :--- |
| `deploy/docker-compose.yml` | Dual-Port loopback (`:8080` Public, `:8081` Internal) + tuỳ chọn `cloudflared` profile, `HV_DEMO_HINTS=0`, `read_only` rootfs, healthcheck `/api/ready` |
| `deploy/nginx.conf` · `deploy/Caddyfile` | Stealth `404` cho route nội bộ trên domain công khai, WebSocket `/ws`, `X-Forwarded-For`/`Proto`, chặn lộ `/.env*`, `/deploy/*`, `/scripts/*` |
| `deploy/README.md` | Hướng dẫn chi tiết tiếng Việt cho Cloudflare Tunnel + Tailscale/WireGuard + ESC/POS |

### Biến môi trường đầy đủ

| Biến | Production khuyến nghị | Ý nghĩa |
| :--- | :--- | :--- |
| `SPLIT_INTERNAL_SERVER` | `1` | Tách Public (`PORT=8080`) và Internal (`INTERNAL_PORT=8081`) |
| `INTERNAL_HOST` | `127.0.0.1` *(hoặc IP Tailscale)* | Giới hạn interface mặt phẳng nội bộ |
| `INTERNAL_ALLOWED_CIDRS` | loopback + RFC1918 + `100.64.0.0/10` + `fc00::/7` | IP ngoài dải trả stealth `404` |
| `TRUST_PROXY` / `TRUSTED_PROXY_HOPS` | `1` / `1` *(đúng số hop proxy tin cậy)* | Đọc `x-forwarded-for` từ phải sang trái để chống giả mạo IP |
| `HV_DEMO_HINTS` | **`0`** | Ẩn hoàn toàn gợi ý mã PIN demo |
| `HV_QR_SECRET` | **64 hex chars ngẫu nhiên** | Khoá HMAC-SHA256 ký mã QR bàn |
| `HV_VIETQR_WEBHOOK_SECRET` | **64 hex chars ngẫu nhiên** *(tuỳ chọn)* | Bắt buộc nếu nối webhook **SePay / Casso / PayOS** (`503` nếu bỏ trống!) |

---

## 2. Triển khai Màn hình Bếp chia khu & Giọng nói rảnh tay

- **Bếp nóng:** mở `http://<internal>:8081/kitchen?station=hot` (hoặc chọn tab *Bếp nóng*).
- **Khu nước / Pha chế:** mở `http://<internal>:8081/kitchen?station=drink`.
- **Khai vị / Tráng miệng:** `?station=cold` / `?station=dessert` (hoặc khu custom tạo trong **Admin → Tính năng & Khu bếp**).
- `Permissions-Policy: microphone=(self)` chỉ được bật trên `/kitchen` và `/bep`; các trang khác mặc định tắt mic (`microphone=()`).
- **Khuyến nghị thiết bị Mic chống nhiễu bếp:**
  - Dùng **Chrome / Edge** (hỗ trợ `SpeechRecognition` `vi-VN`); khi trình duyệt không hỗ trợ, dùng ô kiểm tra trực tiếp hoặc kết nối gateway ngoại tuyến **PhoWhisper (`vinai/PhoWhisper-small`, 244M, BSD-3-Clause) + Silero VAD**.
  - Trong bếp nhiều tiếng chảo/máy hút mùi, ưu tiên **tai nghe mic dẫn truyền xương (bone-conduction) / shotgun mic định hướng** và **bàn đạp chân USB Push-To-Talk (PTT)** thay vì mic đa hướng trên tablet.

---

## 3. Khởi chạy, Cứu hộ & Checklist Go-Live (`v2.5`)

```bash
export HV_QR_SECRET="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
SPLIT_INTERNAL_SERVER=1 PORT=8080 INTERNAL_PORT=8081 INTERNAL_HOST=127.0.0.1 \
  HV_DEMO_HINTS=0 HV_QR_SECRET="$HV_QR_SECRET" npm start

# Mở khoá khẩn cấp cục bộ trên máy chủ (tuỳ chọn --reset-pin <PIN> --db <path>)
node scripts/unlock-staff.js NV00
```

- [ ] Đổi toàn bộ PIN demo (`NV00` `999999`, `NV01`–`NV08`) và đặt `HV_DEMO_HINTS=0`.
- [ ] Cố định `HV_QR_SECRET`; nếu nối **SePay/Casso/PayOS** thì đặt thêm `HV_VIETQR_WEBHOOK_SECRET`.
- [ ] Kiểm thử `/api/ready` và `Admin → Bảo mật & Sao lưu → Kiểm tra toàn vẹn DB` + sao lưu SQLite `VACUUM INTO`.
- [ ] Bật/tắt 7 công tắc trong **Admin → Tính năng & Khu bếp** đúng quy trình quán.
- [ ] Cấu hình IP máy in ESC/POS LAN (RFC1918, cổng `9100`, DK RJ11/RJ12) và thử xung `1B 70 00 19 FA`.
- [ ] Chọn mẫu **Màn hình Cảm ơn** (`truyen_thong` / `hien_dai` / `tri_an_voucher`).
- [ ] Xác minh từ 4G: `/admin`, `/pos`, `/kitchen`, `/api/stations`, `/api/pos/qr-payments`, `/api/admin/sessions`, `/api/admin/backup/sqlite` trả **`404 Not Found`**.
