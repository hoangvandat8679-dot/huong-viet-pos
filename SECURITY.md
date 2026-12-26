# Chính sách & Kiến trúc Bảo mật (Security Policy) — Hương Việt v2.1

## Phiên bản được hỗ trợ

| Phiên bản | Trạng thái hỗ trợ |
| :--- | :--- |
| `2.1.x` (`main`) | Được hỗ trợ cập nhật bảo mật tích cực (Auth PIN/RBAC + Time Clock + Hardening) |
| `2.0.x` | Ngừng hỗ trợ (không có xác thực nội bộ — vui lòng nâng cấp ngay) |
| `1.x` | Ngừng hỗ trợ |

---

## 1. Các lớp bảo vệ đã triển khai (`v2.1`)

1. **Xác thực PIN & Phiên làm việc (`src/server/security.js`, `src/server/db.js`)**:
   - Mã PIN (`4–8` chữ số ASCII) được băm bằng **`crypto.scryptSync`** (`N=16384, r=8, p=1`, salt ngẫu nhiên 16 byte/tài khoản) và kiểm tra thời gian hằng số qua **`crypto.timingSafeEqual`**.
   - Từ chối mã PIN lặp/tầm thường khi đổi PIN (`000000`, `111111`...); buộc cờ `must_change_pin = 1` trên toàn bộ tài khoản mẫu và khi quản lý đặt lại PIN.
   - Token phiên sinh từ **`crypto.randomBytes(32)`** (`base64url`); cơ sở dữ liệu (`staff_sessions`) **chỉ lưu băm SHA-256** (`token_hash`). Cookie `hv_session` đặt **`HttpOnly; SameSite=Lax; Path=/`** (tự động gắn `; Secure` trên HTTPS).
   - **Không bao giờ tin tưởng `localStorage` cho danh tính**: mọi màn hình vận hành đều xác thực từ máy chủ qua `GET /api/auth/me`.
2. **Chống Brute-Force & Khóa tài khoản tạm thời**:
   - Giới hạn tốc độ theo IP và theo tài khoản (`createRateLimiter` trượt theo cửa sổ) kết hợp đếm lỗi lưu DB (`failed_attempts`, `locked_until`).
   - Sau **5 lần nhập sai PIN liên tiếp**, tài khoản bị khóa **5 phút (`HTTP 423 Locked` + `Retry-After`)** và ghi sự kiện **`auth.lockout`** vào `audit_logs`.
3. **Phân quyền RBAC chặt chẽ & Phê duyệt Quản lý (Manager Override)**:
   - Khách vãng lai chỉ truy cập route công khai (`/api/menu`, `/api/tables`, `/api/qr`, `/api/health` rút gọn, `/api/clock/punch` có PIN cá nhân, `/api/orders` bị ép giới hạn `source='qr'`, `order_type='dine_in'`, `instant_serve=false`).
   - Nhân viên `kitchen`/`chef` không thể thanh toán hoặc truy cập `/api/admin/*`. `cashier` không thể truy cập `/api/admin/staff`, `/api/admin/settings`, `/api/admin/backup`, `/api/admin/attendance`, `/api/admin/audit-logs`, `/api/admin/security/anomalies`.
   - **`order.cancel`, `order.void_item`, và giảm giá `> 20%`** do `cashier` thực hiện bắt buộc phải kèm **`override_pin`** hợp lệ của `manager` (nếu thiếu trả về **`403 MANAGER_OVERRIDE_REQUIRED`**); `audit_logs` ghi đồng thời cả **người thao tác (`actor_code`, `actor_name`)** và **quản lý duyệt (`authorizer_id`, `authorizer_name`)**.
4. **Chống mạo danh (Anti-Impersonation) & Nhật ký bất biến (`audit_logs`)**:
   - Mọi bản ghi `shifts` và `audit_logs` đều lấy danh tính **trực tiếp từ phiên máy chủ `req.auth.staff`**; các trường `cashier_name`, `actor`, `actor_name` do trình duyệt gửi lên đều bị bỏ qua.
   - Bảng `audit_logs` trong SQLite có **trigger `BEFORE UPDATE` & `BEFORE DELETE`** gọi `RAISE(ABORT, 'audit_logs is append-only')` để ngăn chỉnh sửa/xóa dấu vết trực tiếp ở tầng dữ liệu.
5. **Chống CSRF, CSWSH (WebSocket) & Lộ lọt dữ liệu**:
   - Mọi thao tác ghi (`POST`/`PUT`/`PATCH`/`DELETE`) dùng cookie bắt buộc vượt qua `isSafeSameOrigin(req)` — sai `Origin` trả `403 CSRF_REJECTED`.
   - Bắt tay WebSocket (`/ws`) chặn kết nối khác nguồn gốc (CSWSH `403`), đồng thời phân loại `staffOnly` để chỉ phát sự kiện nhạy cảm (`order:*`, `alert:*`, `inventory:*`, `shift:*`, `audit:*`, `staff:*`, `attendance:*`, `security:*`) tới kết nối nhân viên đã xác thực.
   - `GET /api/admin/backup`, `GET /api/admin/staff` và mọi phản hồi API **loại bỏ hoàn toàn `pin_hash`, `pin_salt` và `staff_sessions`**. `GET /api/settings` và `/api/bootstrap` ẩn `wifi_pass` đối với khách chưa đăng nhập.
6. **Chống Formula Injection Excel (`CWE-1236`), XSS, SQLi & Path Traversal**:
   - `src/server/xlsx.js` bọc mọi ô chuỗi `inlineStr` qua `sanitizeSpreadsheetCell()` (tiền tố `'` trước `=`, `+`, `-`, `@`, `\t`, `\r`, giữ nguyên số âm hợp lệ) trước khi `escapeXml()`.
   - Xuất CSV bảng chấm công trên `/admin` cũng trung hòa tiền tố công thức tương tự.
   - Toàn bộ SQLite query dùng prepared statements tham số hóa; UI mã hóa HTML toàn diện chống XSS; `GET /images/*` kiểm tra `fs.realpath()` nằm bên trong `public/images/`; chặn truy cập trực tiếp `src/`, `data/`, `docs/`, `scripts/`, `tests/`, `*.db`.
7. **HTTP Security Headers**:
   - `X-Content-Type-Options: nosniff`
   - `X-Frame-Options: SAMEORIGIN`
   - `Referrer-Policy: strict-origin-when-cross-origin`
   - `Permissions-Policy: camera=(), microphone=(), geolocation=()`
   - `X-Robots-Tag: noindex, nofollow` & `Cache-Control: no-store` trên API và trang nội bộ (`/admin`, `/pos`, `/kitchen`, `/hall`, `/clock`)
   - `Content-Security-Policy`: `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self' ws: wss:; frame-ancestors 'self'; base-uri 'self'; form-action 'self'`
   - `Strict-Transport-Security` tự động bật trên HTTPS (hoặc sau proxy khi `TRUST_PROXY=1` và `x-forwarded-proto: https`).
8. **Chấm công chống chấm hộ (`Chấm công` — `/clock`) & Phát hiện bất thường (`GET /api/admin/security/anomalies`)**:
   - Mỗi lần `clock_in` / `break_start` / `break_end` / `clock_out` bắt buộc xác thực **`staff_code` + PIN riêng** trực tiếp tại máy chủ, dùng **giờ máy chủ UTC**, lưu IP nguồn, chặn double `clock_in` (`409`) và điều chỉnh công thủ công bắt buộc có lý do (`note`).
   - Bộ quét bất thường xác định (`deterministic`) tại `/api/admin/security/anomalies` cảnh báo: tài khoản còn dùng PIN demo (`must_change_pin`), sự kiện khóa PIN (`auth.lockout`), tỷ lệ hủy đơn/hủy món cao, chênh lệch két tiền `> 50.000đ`, và ca chấm công mở quá `12 giờ`.

---

## 2. Ma trận Phân quyền (Auth / RBAC Matrix)

| Vai trò | Phạm vi cho phép | Bị chặn / Yêu cầu bổ sung |
| :--- | :--- | :--- |
| **Khách (`guest`)** | `/`, `/order`, `/clock` (gửi công bằng PIN cá nhân), `GET /api/menu`, `/api/tables`, `/api/qr`, `/api/settings` (ẩn `wifi_pass`), `/api/health` (rút gọn), `POST /api/orders` (ép `source='qr'`, `dine_in`, `instant_serve=false`), `POST /api/alerts`, `POST /api/reservations` | Mọi API vận hành/admin → **`401 AUTH_REQUIRED`**; WS không nhận sự kiện nội bộ |
| **Phục vụ (`hall`)** | `/hall`, đọc `bootstrap`/`orders`/`alerts`, chuyển món `ready_for_hall → served`, xử lý cảnh báo, tự đổi PIN | Checkout & `/api/admin/*` → **`403 FORBIDDEN`** |
| **Bếp (`kitchen` / `chef`)** | `/kitchen`, đọc `bootstrap`/`orders`, chuyển món `pending → cooking → ready_for_hall`, `bump`, tự đổi PIN | Checkout & `/api/admin/*` → **`403 FORBIDDEN`** |
| **Thu ngân (`cashier`)** | `/pos`, `/hall`, tạo/sửa đơn tại bàn & mang về, chuyển/gộp/tách bill, thanh toán (`checkout`), quản lý đặt bàn, mở/đóng ca Z-Report, khuyến mãi | `order.cancel`, `order.void_item`, giảm giá `>20%` **cần `override_pin` Quản lý** (`403 MANAGER_OVERRIDE_REQUIRED`); `/api/admin/staff`, `settings`, `backup`, `attendance`, `audit-logs`, `security/anomalies` → **`403 FORBIDDEN`** |
| **Quản lý (`manager` / `admin`)** | Toàn quyền 9 mô-đun `/admin`, duyệt Override PIN, đặt lại PIN nhân viên, điều chỉnh bảng chấm công (bắt buộc lý do), xem `audit_logs` & `security/anomalies`, xuất `.xlsx` & tải backup JSON | Không được sửa/xóa trực tiếp `audit_logs` (trigger append-only) |

---

## 3. Rủi ro còn lại (Honest Residual Limits) & Định hướng nâng cấp

Hệ thống sử dụng PIN số để tối ưu tốc độ chạm trong giờ cao điểm nhà hàng; các giới hạn thực tế được công bố minh bạch:
- **Chia sẻ PIN / Nhìn trộm (Shoulder-Surfing & Voluntary Buddy-Punching)**: dù xác thực `staff_code + PIN` ngăn người không biết PIN chấm hộ, nhân viên vẫn có thể tự đưa PIN cho đồng nghiệp. *Lộ trình (`v2.2+`)*: chụp ảnh webcam ẩn danh khi chấm công, **thẻ từ NFC/RFID / Access Card** (mô hình Toast/Square), **WebAuthn/Passkeys** và **geofencing Wi-Fi/BSSID**.
- **Tài khoản `manager` chỉ dùng 1 lớp PIN**: khi mở qua Internet nên bổ sung **MFA / TOTP** hoặc cổng **Cloudflare Access / VPN / SSO** phía trước `/admin`.
- **Phát hiện gian lận hiện dùng luật xác định (deterministic rules)**: chưa chạy mô hình ML (Isolation Forest / LSTM Autoencoder) như các tham chiếu trên Hugging Face.
- **Lớp lưu trữ SQLite chưa mã hóa ổ đĩa ở tầng ứng dụng**: nên bật mã hóa đĩa (LUKS/FileVault/cloud disk encryption) và phân quyền tệp `chmod 600 data/huong-viet.db`.

---

## 4. Nguồn tham chiếu Bảo mật thực tiễn

- **GitHub (`Raktim94/orderrestro` & `ahmedali5530/restaurant-pos` / POSR)**: Học hỏi mô hình **Auth Session Gateway** (không gửi credential DB xuống trình duyệt), kỷ luật phân tách màn hình/quyền, vá XSS/auth alerts và giữ dấu vết kiểm toán (audit trail) khi sửa đơn hoặc ca làm.
- **Hacker News (thảo luận thực chiến về POS, PIN, session & insider risk)**: Lưu ý thực tế về rủi ro nhìn trộm mã PIN/mật khẩu tại quầy, nguy cơ thiết bị nội bộ phơi thẳng ra Internet không xác thực, yêu cầu **scrypt/salted hash**, cookie **`HttpOnly; SameSite`**, chống giả mạo nguồn và phòng vệ rủi ro nội bộ (*insider threat*).
- **Toast & Square POS**: Mô hình **Personal Passcode / Access Code** riêng cho từng nhân viên, nút **Timeclock** tách biệt (Vào ca / Nghỉ / Tan ca), **Manager Override** bắt buộc cho thao tác rủi ro (hủy đơn, giảm giá sâu), điều chỉnh công có lý do kiểm toán và định hướng **Access/Swipe Card** chống lộ PIN.
- **Hugging Face (Fraud & Anomaly Detection)**: Tham chiếu định hướng ML tương lai như [`alirezaaminzadeh/attendance-anomaly-detector`](https://huggingface.co/alirezaaminzadeh/attendance-anomaly-detector) (mô hình lai Isolation Forest + LSTM Autoencoder cho gian lận chấm công) và các tập dữ liệu phát hiện giao dịch bất thường (`CiferAI/cifer-fraud-detection-k1-a`) làm cơ sở nâng cấp bộ phát hiện bất thường hiện tại.

---

## 5. Checklist trước khi chạy Production (Cảnh báo Demo PIN)

> [!CAUTION]
> **KHÔNG** giữ nguyên mã PIN mẫu (`NV01`–`NV08`: `123456`..`890123`) khi vận hành thực tế hoặc mở ra mạng ngoài!

- [ ] **Đổi toàn bộ mã PIN demo** cho `NV01`–`NV08` (đảm bảo thẻ cảnh báo `PIN mặc định` trong `/admin → Nhân viên & Chấm công` biến mất hoàn toàn).
- [ ] Đặt biến môi trường **`HV_DEMO_HINTS=0`** để tắt hẳn endpoint `/api/auth/demo-hints` và ẩn chip gợi ý đăng nhập.
- [ ] Chỉ bật **`TRUST_PROXY=1`** khi server đứng sau Reverse Proxy tin cậy (Nginx / Caddy / Cloudflare Tunnel); không bật khi phơi thẳng cổng.
- [ ] Bật **HTTPS/TLS** bắt buộc để cookie `hv_session` gắn cờ `Secure` và kích hoạt `HSTS`.
- [ ] Giữ cổng `8080` sau tường lửa / chỉ lắng nghe `127.0.0.1` nếu dùng proxy.
- [ ] Rà soát **`/admin → Hóa đơn & Ca làm → Nhật ký & Bảo mật`** hằng tuần (khóa PIN, hủy đơn/món, chênh lệch két, ca quá 12h).
- [ ] Sao lưu định kỳ qua `GET /api/admin/backup` (dữ liệu đã tự động loại bỏ `pin_hash`, `pin_salt`, `staff_sessions`).

## Báo cáo lỗ hổng bảo mật

Vui lòng không mở Issue công khai cho lỗ hổng bảo mật nghiêm trọng. Hãy gửi báo cáo trực tiếp qua GitHub Security Advisories của kho lưu trữ riêng tư kèm theo mô tả, bước tái hiện (PoC) và commit đang chạy.
