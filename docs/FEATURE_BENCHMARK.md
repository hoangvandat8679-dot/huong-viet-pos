# Đối sánh Tính năng & Nghiên cứu Ngành (Feature Benchmark) — Hương Việt v2.2

Tài liệu đối sánh trung thực giữa **Hương Việt POS v2.2** với nền tảng F&B thương mại, nguồn nghiên cứu bảo mật và hệ sinh thái Hugging Face.

---

## 1. Bảng so sánh tính năng

| Nhóm tính năng | **Hương Việt v2.2** | Toast / Square / Final POS | KiotViet / MISA CukCuk | OSS (OrderRestro / POSR / OpenKitchen) |
| :--- | :---: | :---: | :---: | :---: |
| **Gọi món QR đa điện thoại + Chống đơn ảo** | ✅ **HMAC `signTableQrToken`, `rotate-qr`, honeypot, qty cap, `approval_queue`** | ✅ | 🟡 Một phần | 🟡 Ít ký HMAC |
| **Két tiền thương mại & ESC/POS RJ11/RJ12** | ✅ **9 mệnh giá VNĐ, `cash_in/out/safe_drop`, `No-Sale` Override, `1B 70 00 19 FA`, SSRF-safe TCP** | ✅ | ✅ | 🟡 Một phần |
| **Điều chỉnh hoá đơn sau thanh toán (Bất biến)** | ✅ **`discount_adjust`, `method_change`, `partial/full_refund`, `void_paid`, `invoice_adjustments`** | ✅ (Toast/Square/Final) | ✅ | 🟡 |
| **Đăng nhập PIN `scrypt` + RBAC + Manager Override** | ✅ **8 tài khoản mẫu, `HttpOnly`, lockout 5 lần, ghi kép audit** | ✅ | ✅ | ✅ |
| **Chấm công (`/clock`) + Append-only `audit_logs`** | ✅ **PIN riêng, nghỉ/tăng ca, sửa có lý do, SQLite triggers** | ✅ (kèm thẻ từ) | ✅ | ✅ (OrderRestro) |
| **Cách ly mạng Dual-Port + Stealth `404` + `deploy/`** | ✅ **`SPLIT_INTERNAL_SERVER=1`, CIDR allowlist, Nginx/Caddy/Docker** | ☁️ SaaS | ☁️ SaaS | 🟡 |
| **Âm báo & Thông báo đa kênh cục bộ** | ✅ **7 chuông Web Audio, iOS banner, Browser Notif, Vibration, `vi-VN` TTS** *(Zalo/SMS cần API key ngoài)* | ✅ | 🟡 | 🟡 |
| **BOM + Food Cost % + 8 nhãn dị ứng + `.xlsx` `CWE-1236` safe** | ✅ Zero-dependency | ✅ | ✅ | 🟡 |
| **Cài đặt 0 dependency (`npm start` chạy ngay)** | ✅ **Node.js 22 gốc** | ❌ SaaS | ❌ SaaS | ❌ Cần DB/Build |
| **Phần cứng chống chấm hộ (NFC/RFID, webcam, WebAuthn)** | 🗺️ Lộ trình `v2.3` | ✅ | 🟡 | 🟡 |
| **VietQR động Napas & Hoá đơn điện tử VN** | 🗺️ Lộ trình `v2.3` | 🟡 | ✅ | ❌ |

---

## 2. Phát hiện từ nghiên cứu ngành đã áp dụng (`v2.1` → `v2.2`)

| Nguồn | Bài học / Vấn đề thực tế | Cách Hương Việt áp dụng |
| :--- | :--- | :--- |
| **GitHub Advisory: `GHSA-828g-2rq8-f3hv` (`CVE-2025-68044`)** | Vượt quyền qua khoá do người dùng kiểm soát (*Authorization Bypass Through User-Controlled Key*) trên hệ thống đặt bàn nhà hàng. | Không bao giờ tin `cashier_name`, `role`, `source`, hoặc `table_code` trần từ client; ép ký HMAC `qr_token` và suy danh tính từ session server. |
| **GitHub OSS (`OrderRestro`, `POSR`)** | Auth gateway không lộ DB creds xuống browser, tách màn hình chấm công, audit trail đầy đủ, sửa XSS/auth alerts. | Cookie `HttpOnly` + `staff_sessions` băm SHA-256, `/clock` độc lập, `append-only` triggers, `staffOnly` WS. |
| **Final POS (`finalpos.com`), Toast & Square** | Quản lý két tiền chuẩn thương mại (*opening float, cash drops, blind count, end-of-day variance*); hoàn tiền tạo bản ghi liên kết chứ không sửa/xoá đơn gốc. | `cash_movements` + `drawer_events` + công thức két chuẩn; bảng `invoice_adjustments` bất biến + phiếu điều chỉnh 80mm. |
| **Rủi ro QR công khai & chống spam đơn (cộng đồng bảo mật / Schneier on Security)** | Mã QR tĩnh dễ đoán/bị chụp lại có thể bị lạm dụng spam đơn ảo hàng loạt vào bếp. | `qr_security_mode` (`signed` / `approval_queue`), nút **xoay mã QR**, bẫy honeypot `_hp`, giới hạn dòng/số lượng, hàng đợi duyệt POS/Hall. |
| **Hacker News (Zero-Trust Self-Hosting)** | Khuyến nghị không mở port router; tách public web và màn hình quản trị qua **Cloudflare Tunnel + Tailscale / WireGuard**. | `SPLIT_INTERNAL_SERVER=1`, stealth `404` trên Public Port, `/robots.txt` sạch, cấu hình mẫu `deploy/{docker-compose.yml,nginx.conf,Caddyfile}`. |
| **Hugging Face (Anomaly & Fraud Detection)** | Các mô hình như [`alirezaaminzadeh/attendance-anomaly-detector`](https://huggingface.co/alirezaaminzadeh/attendance-anomaly-detector) và tập dữ liệu gian lận giao dịch (`CiferAI/cifer-fraud-detection-k1-a`). | Hiện dùng luật xác định (`/api/admin/security/anomalies`: `FREQUENT_NO_SALE`, `HIGH_INVOICE_ADJUSTMENTS`, `QR_BLOCKED_BURST`, `OPEN_QR_MODE_WARNING`); ML là lộ trình `v2.4`. |
