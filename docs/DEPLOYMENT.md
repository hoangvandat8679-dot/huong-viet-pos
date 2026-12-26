# Hướng dẫn Triển khai & Tách Mạng Bảo mật (Deployment Guide) — Hương Việt v2.2

Hướng dẫn triển khai theo mô hình **Zero Open Router Ports**: **không mở cổng port-forwarding** trên modem/router nhà hàng. Các tệp cấu hình mẫu đặt tại **`deploy/`** ([`deploy/README.md`](../deploy/README.md)).

---

## 1. Bảng cấu hình Tách Mạng Public / Internal (`deploy/`)

| Tệp cấu hình | Vai trò | Điểm chính |
| :--- | :--- | :--- |
| **`deploy/docker-compose.yml`** | Triển khai container + tuỳ chọn `cloudflared` profile | Bind loopback Dual-Port (`:8080` Public, `:8081` Internal), `read_only` rootfs, `HV_DEMO_HINTS=0`, volume bền vững `/app/data` |
| **`deploy/nginx.conf`** | Reverse Proxy Nginx | Chặn sẵn route nội bộ trên domain công khai bằng **stealth `404`**, proxy WebSocket `/ws`, truyền `X-Forwarded-For`/`X-Forwarded-Proto` |
| **`deploy/Caddyfile`** | Reverse Proxy Caddy v2 | Tự cấp HTTPS TLS, stealth `404` cho route nội bộ trên mặt phẳng Public |
| **`deploy/README.md`** | Hướng dẫn chi tiết tiếng Việt | Tách **Cloudflare Tunnel (`:8080`)** vs **Tailscale / WireGuard / LAN (`:8081`)**, tạo `HV_QR_SECRET`, kết nối máy in ESC/POS |

### Biến môi trường cốt lõi

| Biến | Mặc định | Production khuyến nghị |
| :--- | :---: | :--- |
| `SPLIT_INTERNAL_SERVER` | `0` | **`1`** (tách riêng cổng Public và Internal) |
| `PORT` | `8080` | `8080` (Public Storefront & QR — chỉ trỏ qua Cloudflare Tunnel/proxy) |
| `INTERNAL_PORT` | `8081` | `8081` (Internal Ops: POS, KDS, Hall, Admin, Clock) |
| `INTERNAL_HOST` | `127.0.0.1` | `127.0.0.1` (hoặc IP Tailscale/WireGuard) |
| `INTERNAL_ALLOWED_CIDRS` | loopback + RFC1918 + `100.64.0.0/10` + `fc00::/7` | Giữ mặc định hoặc siết chặt theo subnet LAN / Tailnet |
| `TRUST_PROXY` | `0` | **`1`** chỉ khi chạy sau Reverse Proxy tin cậy |
| `HV_DEMO_HINTS` | `1` | **`0`** (tắt hoàn toàn gợi ý mã PIN demo) |
| `HV_QR_SECRET` | tự sinh `data/.qr_secret` (`0600`) | 64 ký tự hex ngẫu nhiên cố định qua env |
| `HV_DB_PATH` | `./data/huong-viet.db` | Volume bền vững, quyền `chmod 600` |

---

## 2. Sơ đồ vận hành thực tế (Cloudflare Tunnel + Tailscale)

```text
Thực khách (4G / Internet)  --> Cloudflare Tunnel (HTTPS)     --> :8080 (Public Storefront + QR HMAC)
Nhân viên (POS/KDS/Admin)   --> Tailscale / WireGuard / LAN   --> :8081 (Internal Ops + CIDR + PIN/RBAC)
Máy chủ Hương Việt          --> TCP 9100 (IP nội bộ RFC1918)  --> Máy in nhiệt --> Cáp RJ11/RJ12 --> Két tiền
```

> Tuyệt đối **KHÔNG** tạo route Cloudflare Tunnel trỏ về cổng `8081`. Mọi yêu cầu `/admin`, `/pos`, `/kitchen`, `/hall`, `/clock`, `/api/admin/*`, `/api/auth/*` trên cổng `8080` đều trả **`404 Not Found`**.

---

## 3. Khởi chạy nhanh & Docker Compose

```bash
# Sinh HV_QR_SECRET (64 hex chars)
export HV_QR_SECRET="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"

# Chạy trực tiếp Node 22 (Dual-Port)
SPLIT_INTERNAL_SERVER=1 PORT=8080 INTERNAL_PORT=8081 INTERNAL_HOST=127.0.0.1 \
  HV_DEMO_HINTS=0 HV_QR_SECRET="$HV_QR_SECRET" npm start

# Hoặc chạy Docker Compose + Cloudflare Tunnel
cd deploy && CLOUDFLARE_TUNNEL_TOKEN="eyJ..." docker compose --profile tunnel up -d
```

---

## 4. Kết nối két tiền ESC/POS & Checklist Go-Live

1. Cấp IP tĩnh nội bộ (RFC1918, vd `192.168.1.200:9100`) cho máy in bill có cổng **DK RJ11/RJ12**.
2. Vào **Admin → Cài đặt → Két tiền**, chọn **`escpos_lan`**, nhập IP/cổng/chân DK (`Pin 2` / `Pin 5`), nhấn **Kiểm tra xung mở két** (`1B 70 00 19 FA`).
3. Checklist trước khi mở quán:
   - [ ] Đổi toàn bộ mã PIN demo (`NV01`–`NV08`).
   - [ ] Đặt `HV_DEMO_HINTS=0` và cố định `HV_QR_SECRET`.
   - [ ] Đặt `qr_security_mode = signed` (hoặc `approval_queue` nếu đông khách lạ); không để `open_demo` ngoài Internet.
   - [ ] Kiểm chứng từ mạng 4G: `/admin`, `/pos`, `/api/admin/staff` trả **`404 Not Found`**; `/robots.txt` chỉ có `Allow: /`.
   - [ ] Đặt lịch sao lưu định kỳ `GET /api/admin/backup` qua cổng nội bộ `8081` và test khôi phục hằng tháng.
