# Chính sách & Kiến trúc Bảo mật (Security Policy) — Hương Việt v2.3

## Phiên bản được hỗ trợ

| Phiên bản | Trạng thái hỗ trợ |
| :--- | :--- |
| `2.3.x` (`main`) | Được hỗ trợ tích cực (Stations, Voice Bump, Group QR Privacy, VietQR Split + Webhook Fail-Closed) |
| `2.2.x` | Khuyến nghị nâng cấp lên `2.3` |
| `<= 2.1.x` | Ngừng hỗ trợ |

---

## 1. Các lớp bảo vệ tích hợp (`v2.1` → `v2.3`)

1. **Cách ly mạng Dual-Port & Stealth `404` (`src/server/network.js`, `server.js`, `deploy/`)**:
   - `SPLIT_INTERNAL_SERVER=1` tách **Public Storefront (`PORT=8080`)** (chỉ `/`, `/order`, `/shared/voice.js`, `GET /api/menu`, `POST /api/orders|alerts|reservations`, `/api/qr/*` token-gated, `POST /api/webhooks/vietqr` secret-gated, `/robots.txt`) và **Internal Ops (`INTERNAL_PORT=8081`, mặc định `127.0.0.1`)**.
   - Các tuyến nội bộ (`/admin`, `/pos`, `/kitchen`, `/hall`, `/clock`, `/api/stations*`, `/api/admin/*`, `/api/kitchen/*`, `/api/pos/*`, `/api/auth/*`, `/api/shifts/*`, `/api/drawer/*`) trả **stealth `404 Not Found`** trên cổng Public và chặn IP ngoài `INTERNAL_ALLOWED_CIDRS`.
2. **Bảo mật Thanh toán VietQR tại bàn & Webhook (`qr_payments`, `POST /api/webhooks/vietqr`)**:
   - **`POST /api/qr/pay-claim` tuyệt đối KHÔNG tự đánh dấu đơn là `paid`** — luôn tạo trạng thái **`pending_verify`** kèm mã `transfer_ref` duy nhất (`HVB...`), tính số tiền `full` / `by_item` **authoritative ở phía server** và kiểm tra `0 < amount <= remaining`.
   - **`POST /api/webhooks/vietqr` fail-closed tuyệt đối**: nếu thiếu biến môi trường `HV_VIETQR_WEBHOOK_SECRET` trả ngay **`503 WEBHOOK_NOT_CONFIGURED`** (phòng ngừa `GHSA-xff3-5c9p-2mr4`: bypass chữ ký khi secret rỗng!); so sánh secret bằng **`crypto.timingSafeEqual`** trước khi xử lý payload (phòng ngừa **`GHSA-v828-m3pf-vq9q` / `CVE-2026-64868`**: giới hạn body & kiểm tra xác thực webhook trước khi log/xử lý tốn tài nguyên!).
3. **Bảo vệ Quyền riêng tư Phiên Nhóm QR (`table_guest_sessions` — Ephemeral Privacy)**:
   - Token thành viên (`guest_token`) chỉ lưu băm **SHA-256** (`guest_token_hash`).
   - Validation nghiêm ngặt `party_size`: số nguyên `1..Math.min(30, qr_max_party_size)` — chặn `0`, âm, `99`, `999`, `9999`, số lẻ, chuỗi lạ (`400 INVALID_PARTY_SIZE`); vượt sĩ số trả **`409 PARTY_FULL`**.
   - **Tự động xoá sạch dữ liệu danh tính tạm** (`DELETE table_guest_sessions` + đặt `order_items.guest_label = NULL, guest_session_id = NULL`) ngay khi đơn hoàn tất thanh toán (`checkout` / VietQR verify đủ) hoặc bị huỷ (`cancel`).
4. **An toàn Điều khiển Giọng nói Bếp (`src/server/voice.js`, `POST /api/kitchen/voice-bump`)**:
   - Bắt buộc **wake phrase** (`ra đồ`, `đáp đồ`, `lên món`, `xong món`, `bếp xong`), **ngưỡng tin cậy** (`kds_voice_min_confidence`, mặc định `0.65`), **đúng số bàn đang mở**, lọc theo khu vực bếp (`station_id`), và **chặn `AMBIGUOUS`** khi `top1 - top2 < 0.08` giữa hai món khác tên — tuyệt đối không tự tiện đáp nhầm! Kèm nút **Hoàn tác 5.5s** và audit `kitchen.voice_bump`.
5. **PIN `scrypt`, RBAC, Manager Override, Két tiền SSRF-safe & Audit bất biến**:
   - PIN băm **`scryptSync`** (`N=16384, r=8, p=1` + salt 16B), **`timingSafeEqual`**, cookie `HttpOnly; SameSite=Lax`, khóa 5 phút sau 5 lần sai (`423` + `auth.lockout`).
   - Override PIN Quản lý bắt buộc cho hủy đơn/món, giảm `>20%`, `safe_drop`, `cash_out > 200k`, `no_sale`, và điều chỉnh hoá đơn sau thanh toán (`invoice_adjustments`).
   - `audit_logs` có SQLite **append-only triggers** (`BEFORE UPDATE` / `BEFORE DELETE`).
   - `drawer.js` chặn SSRF (chỉ chấp nhận IP literal private/loopback TCP `9100`); `xlsx.js` & CSV chấm công chống formula injection **`CWE-1236`**; backup JSON loại bỏ `pin_hash`/`pin_salt`/`staff_sessions`; Security Headers (`CSP`, `nosniff`, `SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy`, `noindex`, `HSTS`).
6. **Chống đơn ảo QR (`qr_security_mode`)**:
   - HMAC-SHA256 `signTableQrToken(code, version)` (`data/.qr_secret` `0o600` hoặc `HV_QR_SECRET`), `rotate-qr` / `rotate-all-qr`, honeypot `_hp`, rate limit IP/bàn, giới hạn dòng/số lượng, hàng đợi duyệt `approval_queue`.

---

## 2. Cơ sở Tham chiếu Bảo mật (`v2.3`)

- **[`GHSA-v828-m3pf-vq9q`](https://github.com/advisories/GHSA-v828-m3pf-vq9q) (`CVE-2026-64868`)**: Webhook thanh toán đọc và ghi log toàn bộ body trước khi xác thực chữ ký gây DoS bộ nhớ/ổ đĩa → phòng vệ bằng fail-closed secret check, giới hạn kích thước request body và không log thô payload chưa xác thực.
- **[`GHSA-xff3-5c9p-2mr4`](https://github.com/QuantumNous/new-api/security/advisories)**: Bypass xác thực webhook khi biến môi trường secret rỗng → `POST /api/webhooks/vietqr` trả **`503 WEBHOOK_NOT_CONFIGURED`** nếu `HV_VIETQR_WEBHOOK_SECRET` chưa được đặt!
- **[`GHSA-828g-2rq8-f3hv`](https://github.com/advisories/GHSA-828g-2rq8-f3hv) (`CVE-2025-68044`)**: Vượt quyền qua khoá do người dùng kiểm soát trên phần mềm đặt bàn nhà hàng → bắt buộc xác thực HMAC `qr_token`, `guest_token` SHA-256 và danh tính từ session server.
- **Kinh nghiệm VietQR (SePay / Casso / PayOS) & OSS (`ahmedali5530/restaurant-pos`)**: Phân biệt rõ **khách bấm "Tôi đã chuyển khoản" (`pending_verify`)** vs **biến động số dư ngân hàng đã xác thực (POS hoặc webhook có chữ ký)**.
- **Speech/Voice Security & Privacy**: Web Speech API (`vi-VN`) chạy qua trình duyệt có thể gửi audio tới dịch vụ đám mây của nhà cung cấp trình duyệt; môi trường yêu cầu ngoại tuyến tuyệt đối nên triển khai gateway cục bộ **PhoWhisper + Silero VAD** (xem `docs/FEATURE_BENCHMARK.md`).

---

## 3. Rủi ro còn lại (Honest Limits) & Checklist Production

- **Chia sẻ PIN / Nhìn trộm:** cân nhắc bổ sung thẻ từ NFC/RFID, webcam chấm công, WebAuthn/Passkeys và TOTP MFA.
- **Zalo OA / Telegram / SMS:** cần API key ngoài (bản gốc chạy Web Audio + iOS unlock banner + Browser Notification + Vibration + `vi-VN` TTS cục bộ).
- **Checklist trước khi Go-Live:**
  - [ ] Đổi toàn bộ PIN demo (`NV01`–`NV08`), đặt **`HV_DEMO_HINTS=0`**.
  - [ ] Đặt **`HV_QR_SECRET`** (64 hex chars) và **`HV_VIETQR_WEBHOOK_SECRET`** (nếu bật webhook ngân hàng SePay/Casso/PayOS).
  - [ ] Bật **`SPLIT_INTERNAL_SERVER=1`**, **`INTERNAL_HOST=127.0.0.1`** (hoặc IP Tailscale), **`TRUST_PROXY=1`** chỉ sau Reverse Proxy tin cậy.
  - [ ] Đặt `qr_security_mode = signed` hoặc `approval_queue` (không để `open_demo` ngoài Internet).
  - [ ] Kiểm tra từ 4G: `/admin`, `/pos`, `/kitchen`, `/api/stations`, `/api/pos/qr-payments` trả **`404 Not Found`**.
