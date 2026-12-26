# Chính sách & Kiến trúc Bảo mật (Security Policy) — Hương Việt v2.2

## Phiên bản được hỗ trợ

| Phiên bản | Trạng thái hỗ trợ |
| :--- | :--- |
| `2.2.x` (`main`) | Được hỗ trợ tích cực (Auth PIN/RBAC + Time Clock + Cash Drawer + QR HMAC + Dual-Port Isolation) |
| `2.1.x` | Khuyến nghị nâng cấp lên `2.2` để bật QR HMAC, Cash Drawer Ledger & tách mạng Public/Internal |
| `<= 2.0.x` | Ngừng hỗ trợ |

---

## 1. Các lớp bảo vệ đã triển khai (`v2.1` + `v2.2`)

1. **Cách ly mạng Dual-Port & Stealth `404` (`src/server/network.js`, `server.js`, `deploy/`)**:
   - Chế độ **`SPLIT_INTERNAL_SERVER=1`** tách riêng **Public Storefront Plane (`PORT=8080`)** (chỉ `/`, `/order`, `GET /api/menu`, `POST /api/orders|alerts|reservations`, `/robots.txt`, `/ws` public) và **Internal Ops Plane (`INTERNAL_PORT=8081`, mặc định bind `127.0.0.1`)**.
   - Mọi route nội bộ (`/admin`, `/pos`, `/kitchen`, `/hall`, `/clock`, `/api/admin/*`, `/api/auth/*`, `/api/shifts/*`, `/api/drawer/*`) truy cập qua cổng Public **trả về stealth `404 Not Found`** (không trả `401`/`403` để chống dò đường dẫn!).
   - **`/robots.txt`** chỉ trả `User-agent: *\nAllow: /\n` — tuyệt đối không liệt kê `Disallow: /admin`.
   - Mặt phẳng nội bộ áp allowlist **`INTERNAL_ALLOWED_CIDRS`** (mặc định: loopback, RFC1918 LAN, Tailscale CGNAT `100.64.0.0/10`, IPv6 ULA `fc00::/7`); IP ngoài dải cũng nhận **stealth `404`** (kể cả nâng cấp WebSocket).
2. **Xác thực PIN `scrypt` & Phiên làm việc (`src/server/security.js`, `src/server/db.js`)**:
   - PIN (`4–8` chữ số) băm bằng **`crypto.scryptSync`** (`N=16384, r=8, p=1`, salt 16 byte), kiểm tra **`crypto.timingSafeEqual`**, cấm số lặp khi đổi PIN, bắt buộc cờ `must_change_pin = 1` cho tài khoản demo/reset.
   - Token `randomBytes(32)` (`base64url`); DB (`staff_sessions`) chỉ lưu băm **SHA-256** (`token_hash`). Cookie `hv_session`: **`HttpOnly; SameSite=Lax; Path=/`** (tự bật `; Secure` trên HTTPS). Không lưu danh tính trong `localStorage`.
   - Khóa tạm **5 phút (`423` + `Retry-After` + `auth.lockout`)** sau **5 lần nhập sai PIN liên tiếp**.
3. **RBAC, Manager Override & Chống mạo danh**:
   - `order.cancel`, `order.void_item`, giảm giá `>20%`, **`safe_drop`**, **`cash_out > 200.000đ`**, **`no_sale` mở két**, và **điều chỉnh hoá đơn sau thanh toán (`POST /api/admin/invoices/:id/adjust`)** do `cashier` thực hiện đều bắt buộc **`override_pin` Quản lý** (`403 MANAGER_OVERRIDE_REQUIRED`), ghi kép `actor` + `authorizer` trong `audit_logs`.
   - Bảng `audit_logs` trong SQLite có **append-only triggers** (`BEFORE UPDATE` / `BEFORE DELETE` gọi `RAISE(ABORT, 'audit_logs is append-only')`).
4. **Chống đơn ảo QR & Ký HMAC-SHA256 (`qr_security_mode`)**:
   - Mỗi bàn mang `qr_token_version` và chữ ký **`signTableQrToken(code, version)`** (HMAC-SHA256 16 ký tự `base64url`, khoá `HV_QR_SECRET` hoặc `data/.qr_secret` mode `0o600`, so sánh **`timingSafeEqual`**).
   - **3 chế độ:** `signed` (mặc định — chặn thiếu/sai/token cũ bằng `403 INVALID_QR_TOKEN`), `approval_queue` (giữ đơn ở `pending_approval` chờ nhân viên `approve-qr`/`reject-qr`), `open_demo` (cảnh báo trong `security/anomalies`).
   - Hỗ trợ **xoay mã QR từng bàn (`rotate-qr`)** và **xoay toàn bộ (`rotate-all-qr`)** để vô hiệu hoá ngay lập tức ảnh QR bị lộ lên mạng.
   - Bẫy **honeypot** (`website` / `_hp` → `400 BOT_DETECTED`), rate limit theo IP & bàn, giới hạn số dòng/số lượng (`qr_max_items`, `qr_max_qty_per_line` → `400 ORDER_LIMIT_EXCEEDED`), và tự đưa đơn `>= qr_approval_threshold` hoặc `>= 12 phần` vào hàng đợi duyệt.
5. **Két tiền (`drawer.js`) chống SSRF & Điều chỉnh hoá đơn bất biến**:
   - `sendTcpKickPulse()` **chỉ cho phép IP literal private/loopback** (cấm tên miền DNS, IP public và `169.254.169.254`) để triệt tiêu nguy cơ SSRF.
   - Hoá đơn đã thanh toán **không bị ghi đè im lặng**: mọi sửa đổi (`discount_adjust`, `method_change`, `partial_refund`, `full_refund`, `void_paid`) bắt buộc lý do `>= 3` ký tự + Manager Override PIN, tạo bản ghi **`invoice_adjustments`** liên kết, ghi `drawer_events` (`cash_refund`) nếu hoàn mặt và cập nhật đúng công thức két tiền.
6. **Chống CSRF, CSWSH, Formula Injection (`CWE-1236`), XSS, SQLi & Path Traversal**:
   - Kiểm tra `Origin`/`Referer` cho cookie mutations (`403 CSRF_REJECTED`) và WebSocket upgrade (`403`); kênh WS **`staffOnly`** cô lập sự kiện vận hành.
   - `src/server/xlsx.js` và xuất CSV chấm công trung hòa tiền tố `=`, `+`, `-`, `@`, `\t`, `\r` (`CWE-1236`).
   - Backup JSON loại bỏ `pin_hash`, `pin_salt`, `staff_sessions`; `/api/settings/public` & `/api/tables/public` không lộ `wifi_pass`, `qr_token`, `drawer_printer_host`.
   - Security Headers đầy đủ: `nosniff`, `SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy`, `CSP`, `X-Robots-Tag: noindex, nofollow`, `HSTS` (trên HTTPS).
7. **Phát hiện bất thường bảo mật (`GET /api/admin/security/anomalies`) & Tư thế bảo mật (`GET /api/admin/security/posture`)**:
   - Cảnh báo: PIN mặc định chưa đổi, khóa PIN (`auth.lockout`), hủy đơn/món cao, chênh lệch két `>50.000đ`, ca mở `>12h`, **`FREQUENT_NO_SALE`** (`>=3`/24h), **`HIGH_INVOICE_ADJUSTMENTS`** (`>=2`/24h), **`QR_BLOCKED_BURST`**, **`OPEN_QR_MODE_WARNING`**.

---

## 2. Ma trận Phân quyền (Auth / RBAC Matrix)

| Vai trò | Phạm vi cho phép | Kiểm soát / Bị chặn |
| :--- | :--- | :--- |
| **Khách (`guest`)** | `/`, `/order`, `/clock` (PIN riêng), `GET /api/menu`, `tables/public`, `settings/public`, `qr/*`, `health` rút gọn, `POST /api/orders` (HMAC + honeypot + clamp QR), `alerts`, `reservations` | Toàn bộ API/màn hình nội bộ → **stealth `404`** (trên Public Dual-Port) hoặc **`401 AUTH_REQUIRED`** |
| **Phục vụ (`hall`)** | `/hall`, xác nhận mang món, xử lý cảnh báo, **duyệt/từ chối đơn QR (`approve-qr`/`reject-qr`)**, tự đổi PIN | Checkout & `/api/admin/*` → **`403 FORBIDDEN`** |
| **Bếp (`kitchen`/`chef`)** | `/kitchen`, nấu/ra món, tự đổi PIN | Checkout & `/api/admin/*` → **`403 FORBIDDEN`** |
| **Thu ngân (`cashier`)** | `/pos`, `/hall`, tạo/sửa/gộp/tách/checkout, mở/đóng ca đếm mệnh giá, `cash_in`, `cash_out <= 200k`, duyệt đơn QR | `order.cancel`, `order.void_item`, giảm `>20%`, `safe_drop`, `cash_out > 200k`, `no_sale`, **`invoice adjust`** cần **`override_pin` Quản lý** (`403 MANAGER_OVERRIDE_REQUIRED`); chặn `/api/admin/{staff,settings,backup,attendance,audit-logs,security}` |
| **Quản lý (`manager`/`admin`)** | Toàn quyền 9 mô-đun `/admin`, xoay QR, điều chỉnh công (bắt buộc lý do), `test_pulse` két ESC/POS, xem `audit_logs`, `anomalies`, `posture`, xuất `.xlsx` & backup JSON | Không thể sửa/xóa trực tiếp `audit_logs` (append-only triggers) |

---

## 3. Rủi ro còn lại (Honest Residual Limits)

- **Chia sẻ PIN / Nhìn trộm**: xác thực `staff_code + PIN` chặn chấm hộ/mở két trái phép từ người ngoài, nhưng không ngăn việc nhân viên tự đưa PIN cho nhau → lộ trình: webcam chụp nhanh, thẻ từ NFC/RFID (Toast/Square), WebAuthn/Passkeys, geofencing Wi-Fi.
- **MFA cho tài khoản Quản lý qua Internet**: cần kết hợp **Cloudflare Access / Tailscale / WireGuard** (đã có mẫu `deploy/`) hoặc bổ sung TOTP.
- **Cảnh báo đa kênh ngoài trình duyệt**: Web Audio, iOS unlock banner, Browser Notification, Vibration & `vi-VN` TTS chạy 100% cục bộ không cần API key; **gửi tin nhắn Zalo OA / Telegram / SMS đòi hỏi API key bên thứ 3** (ngoài phạm vi zero-dependency mặc định).
- **Phát hiện gian lận hiện dùng luật xác định** (ML *Isolation Forest / LSTM Autoencoder* là lộ trình).

---

## 4. Nghiên cứu ngành & Cơ sở tham chiếu (`v2.2`)

- **GitHub Advisory (`GHSA-828g-2rq8-f3hv` / `CVE-2025-68044`)**: Lỗ hổng vượt quyền qua khoá do người dùng kiểm soát (*Authorization Bypass Through User-Controlled Key*) trên phần mềm đặt bàn nhà hàng → bài học không bao giờ tin `table_code`, `cashier_name`, `role` hay `source` từ client nếu thiếu xác thực phía server / HMAC token.
- **Cash Drawer & Immutable Refunds (`finalpos.com`, Toast & Square POS)**: Mô hình mở ca (*opening float*), nộp két (*cash drops*), đếm mù/đếm mệnh giá đối soát cuối ca; hoàn tiền/điều chỉnh **tạo bản ghi liên kết riêng chứ không sửa/xoá đơn gốc**, gắn lý do và quản lý duyệt.
- **Kinh nghiệm QR giả / spam thực tế & cộng đồng bảo mật (Schneier on Security — tag QR codes / rủi ro QR công khai)**: Mã QR tĩnh dễ đoán URL có thể bị chụp lại hoặc spam đơn ảo hàng loạt từ xa → áp dụng **HMAC token ký theo phiên bản**, nút **xoay QR**, honeypot, giới hạn số lượng và hàng đợi duyệt đơn (`approval_queue`).
- **Hacker News (Zero-Trust self-hosting)**: Thực hành chuẩn cho hệ thống nội bộ nhà hàng là **không mở cổng router**, chạy **Public Storefront qua Cloudflare Tunnel** và **Internal Ops qua Tailscale / WireGuard / LAN** (cung cấp sẵn trong `deploy/docker-compose.yml`, `deploy/nginx.conf`, `deploy/Caddyfile`).
- **Hugging Face (Fraud & Anomaly Detection)**: Tham chiếu định hướng ML tương lai [`alirezaaminzadeh/attendance-anomaly-detector`](https://huggingface.co/alirezaaminzadeh/attendance-anomaly-detector) (*Isolation Forest + LSTM Autoencoder*) và bộ dữ liệu giao dịch bất thường (`CiferAI/cifer-fraud-detection-k1-a`).

---

## 5. Checklist Production (Cảnh báo Demo PIN)

- [ ] Đổi toàn bộ mã PIN demo (`NV01`–`NV08`).
- [ ] Đặt **`HV_DEMO_HINTS=0`** và cố định **`HV_QR_SECRET`** (64 hex chars).
- [ ] Bật **`SPLIT_INTERNAL_SERVER=1`**, **`INTERNAL_HOST=127.0.0.1`** (hoặc IP Tailscale), **`TRUST_PROXY=1`** chỉ sau proxy tin cậy.
- [ ] Dùng `qr_security_mode = signed` hoặc `approval_queue` (tuyệt đối không để `open_demo` trên Internet).
- [ ] Kiểm tra từ 4G bên ngoài: `/admin`, `/pos`, `/api/admin/staff` trả **`404 Not Found`**; `/robots.txt` không lộ đường dẫn nội bộ.
- [ ] Tải sao lưu định kỳ `GET /api/admin/backup` qua cổng nội bộ `8081`.
