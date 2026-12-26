# Triển khai Bảo mật Tách Mạng — Hương Việt POS (`deploy/`)

Thư mục này cung cấp cấu hình mẫu triển khai mô hình **Zero Open Router Ports** (không mở cổng port-forwarding trên modem/router nhà hàng), tách biệt hoàn toàn hai mặt phẳng mạng:

1. **Public Storefront Plane (`PORT=8080`)**: chỉ phục vụ trang chủ, thực đơn, đặt bàn và gọi món QR cho thực khách. Toàn bộ đường dẫn nội bộ (`/admin`, `/pos`, `/kitchen`, `/hall`, `/clock`, `/api/admin/*`, `/api/auth/*`...) trả **stealth `404 Not Found`** giống hệt URL không tồn tại.
2. **Internal Ops Plane (`INTERNAL_PORT=8081`)**: phục vụ đầy đủ KDS, Hall, POS, Admin, Chấm công và API quản trị. Chỉ cho phép truy cập từ `INTERNAL_ALLOWED_CIDRS` (mặc định: loopback, RFC1918 LAN, Tailscale CGNAT `100.64.0.0/10`, IPv6 ULA `fc00::/7`).

```mermaid
flowchart LR
  Guest["Thực khách (Internet / 4G)"] --> CF["Cloudflare Tunnel (HTTPS)"]
  CF --> Pub["Public Plane :8080\n(chỉ storefront + QR)"]
  Staff["Nhân viên (POS / KDS / Admin / Clock)"] --> VPN["LAN Wi-Fi / Tailscale / WireGuard"]
  VPN --> Int["Internal Plane :8081\n(CIDR allowlist + PIN/RBAC)"]
  Pub --> App["Node.js Hương Việt\n+ SQLite + .qr_secret (0600)"]
  Int --> App
  Int -. "ESC/POS TCP 9100 (private IP)" .-> Printer["Máy in hóa đơn / Két tiền RJ11"]
```

## Biến môi trường bắt buộc khi chạy Production

| Biến | Giá trị khuyến nghị | Ý nghĩa |
| --- | --- | --- |
| `SPLIT_INTERNAL_SERVER` | `1` | Bật chế độ Dual-Port tách Public (`PORT`) và Internal (`INTERNAL_PORT`) |
| `PORT` | `8080` | Cổng Public Storefront & QR (chỉ bind sau Cloudflare Tunnel/proxy) |
| `INTERNAL_PORT` | `8081` | Cổng Internal Ops Plane |
| `INTERNAL_HOST` | `127.0.0.1` *(hoặc IP Tailscale)* | Mặc định bind `127.0.0.1` để an toàn tuyệt đối nếu chưa cấu hình VPN |
| `INTERNAL_ALLOWED_CIDRS` | `127.0.0.0/8,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,100.64.0.0/10,fc00::/7` | Danh sách CIDR được phép truy cập mặt phẳng nội bộ |
| `TRUST_PROXY` | `1` | Chỉ bật khi đứng sau Nginx / Caddy / Cloudflare Tunnel tin cậy |
| `HV_DEMO_HINTS` | `0` | Ẩn hoàn toàn gợi ý mã PIN demo trên màn hình đăng nhập |
| `HV_QR_SECRET` | `64 hex chars` | Khoá bí mật HMAC-SHA256 ký token QR bàn (tạo ngẫu nhiên bên dưới) |

Tạo `HV_QR_SECRET` an toàn:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

> Lưu ý: nếu không set `HV_QR_SECRET`, máy chủ sẽ tự sinh và lưu khoá ngẫu nhiên vào `data/.qr_secret` với quyền `0600`. Không commit file này lên Git.

## 1. Chạy bằng Docker Compose + Cloudflare Tunnel

```bash
cd deploy
export HV_QR_SECRET="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
# Chỉ chạy nội bộ (truy cập qua Tailscale / LAN reverse proxy):
docker compose up -d

# Kèm Cloudflare Tunnel cho Public Storefront (cổng 8080):
export CLOUDFLARE_TUNNEL_TOKEN="eyJ..."
docker compose --profile tunnel up -d
```

> Trên Cloudflare Zero Trust Dashboard, **chỉ trỏ hostname công khai về `http://huong-viet:8080`**. Tuyệt đối **không** tạo route tunnel cho cổng `8081`.

## 2. Reverse Proxy (`nginx.conf` / `Caddyfile`)

- **Nginx**: copy `deploy/nginx.conf` vào `/etc/nginx/conf.d/huong-viet.conf`, sửa `server_name`, kiểm tra `sudo nginx -t && sudo systemctl reload nginx`.
- **Caddy v2**: copy `deploy/Caddyfile` vào `/etc/caddy/Caddyfile`, sửa tên miền, chạy `sudo systemctl reload caddy`.

Cả hai cấu hình đều:
- Chặn sẵn route nội bộ bằng **stealth `404`** ngay tại tầng proxy (defense-in-depth).
- Hỗ trợ nâng cấp WebSocket `/ws` kèm header `X-Forwarded-For` và `X-Forwarded-Proto`.

## 3. Kết nối két tiền (Cash Drawer) qua máy in bill LAN

1. Cấu hình IP tĩnh nội bộ (RFC1918, ví dụ `192.168.1.200`, cổng `9100`) cho máy in bill có cổng RJ11/RJ12 DK.
2. Trên **Admin → Cài đặt → Két tiền**, chọn chế độ `escpos_lan`, nhập IP máy in và nhấn **Thử xung mở két (`1B 70 00 19 FA`)**.
3. `src/server/drawer.js` chặn SSRF tuyệt đối: **chỉ gửi TCP tới IP literal nội bộ/loopback** (không phân giải DNS, không gửi ra Internet hoặc IP link-local cloud metadata `169.254.169.254`).

## 4. Checklist trước khi vận hành thật

- [ ] Đổi toàn bộ mã PIN mặc định của `NV01`–`NV08` trong **Admin → Nhân viên**.
- [ ] Đặt `HV_DEMO_HINTS=0` và `HV_QR_SECRET` cố định trong biến môi trường.
- [ ] Dùng `qr_security_mode = signed` (hoặc `approval_queue` nếu quán đông khách lạ); **không** để `open_demo` ngoài Internet.
- [ ] Xác minh từ mạng 4G bên ngoài: `/admin`, `/pos`, `/api/admin/staff` trả **`404 Not Found`**.
- [ ] Xác minh `/robots.txt` chỉ chứa `User-agent: *` và `Allow: /` (không tiết lộ route nội bộ).
- [ ] Thiết lập sao lưu định kỳ `GET /api/admin/backup` (tải qua mặt phẳng nội bộ `8081`).
