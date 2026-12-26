# Đối sánh Tính năng & Định vị (Feature Benchmark) — Hương Việt v2.1

Tài liệu đối sánh trung thực giữa **Hương Việt POS v2.1** với các nền tảng F&B thương mại, mã nguồn mở tham chiếu và hệ sinh thái Hugging Face — phân định rõ **đã triển khai** và **lộ trình phát triển**.

---

## 1. So sánh với nền tảng F&B thương mại & Mã nguồn mở

| Nhóm tính năng | **Hương Việt v2.1** | Toast / Square / Lightspeed | KiotViet F&B / MISA CukCuk | OrderRestro / POSR / OpenKitchen |
| :--- | :---: | :---: | :---: | :---: |
| **Gọi món QR đa điện thoại (đồng bộ WS)** | ✅ Đã có (clamp `source='qr'`) | ✅ | ✅ | 🟡 Một phần |
| **Kitchen KDS (SLA timer, gom món, phím tắt Bump Bar)** | ✅ `1`–`9`, `R`, `F`, `V`, `A`, `?` | ✅ Bump Bar | ✅ | ✅ (OpenKitchen) |
| **Hall / Food Runner tách riêng** | ✅ `/hall` | ✅ Expediter | 🟡 Tích hợp | 🟡 Hiếm có |
| **POS Thu ngân (chuyển/gộp/tách bill, `F2`/`F4`/`F8`)** | ✅ Đã có | ✅ | ✅ | ✅ (POSR) |
| **Đăng nhập PIN riêng (`scrypt`) & RBAC đa vai trò** | ✅ **Đã có (`NV01`–`NV08`, `HttpOnly`, lockout)** | ✅ | ✅ | ✅ |
| **Phê duyệt Quản lý (`Manager Override` PIN)** | ✅ **Hủy đơn / Hủy món / Giảm `>20%`, ghi kép audit** | ✅ (Toast / Square) | ✅ | 🟡 Một phần |
| **Chấm công nhân viên (`Time Clock` `/clock`)** | ✅ **PIN riêng, nghỉ/tăng ca, sửa có lý do, xuất CSV an toàn** | ✅ (kèm thẻ từ) | ✅ | ✅ (OrderRestro) |
| **Nhật ký kiểm toán bất biến (`append-only`)** | ✅ **SQLite triggers chặn `UPDATE`/`DELETE`** | ✅ | 🟡 | 🟡 |
| **Phát hiện bất thường bảo mật (`Security Anomalies`)** | ✅ **Luật xác định (PIN demo, lockout, hủy cao, lệch két `>50k`, ca `>12h`)** | ✅ | 🟡 | 🟡 |
| **BOM + Food Cost % + Tự trừ kho + 8 nhãn dị ứng** | ✅ 12 món BOM, 8 nhãn ATTP | ✅ | ✅ | ✅ |
| **Xuất Excel `.xlsx` 4 sheet (an toàn `CWE-1236`) & QR ngoại tuyến** | ✅ Zero-dependency | 🟡 CSV / PDF | ✅ | 🟡 Cần thư viện |
| **Cài đặt 0 dependency (`npm start` chạy ngay)** | ✅ **Node.js 22 gốc** | ❌ SaaS Cloud | ❌ SaaS Cloud | ❌ Cần DB/Build |
| **Chống chấm hộ phần cứng (NFC/RFID, webcam, WebAuthn)** | 🗺️ Lộ trình `v2.2` | ✅ (Swipe Card) | 🟡 Máy chấm công | 🟡 |
| **VietQR động Napas & in nhiệt ESC/POS LAN** | 🗺️ Lộ trình `v2.2` | 🟡 Cổng vùng | ✅ | 🟡 Một phần |
| **MFA / TOTP cho tài khoản quản lý qua Internet** | 🗺️ Lộ trình `v2.2` (khuyến nghị VPN/Access trước) | ✅ | ✅ | 🟡 |
| **Đa chi nhánh (Multi-store) & Đồng bộ Cloud** | 🗺️ Lộ trình `v3.0` | ✅ | ✅ | 🟡 |

---

## 2. Nguồn nghiên cứu & Bài học thực tiễn đã áp dụng

| Nguồn | Phát hiện thực tế | Cách Hương Việt `v2.1` áp dụng |
| :--- | :--- | :--- |
| **GitHub: `Raktim94/orderrestro`** | Tách biệt rõ màn hình, quản trị nhân sự/chấm công, tự host mạng LAN, session-based auth và kỷ luật làm tròn tiền tệ. | Cấu trúc `src/server/` + `src/web/<screen>/`, `/clock` chấm công riêng, lưu tiền nguyên `VNĐ`. |
| **GitHub: `ahmedali5530/restaurant-pos` (POSR)** | Auth gateway không lộ credential DB xuống browser, sửa XSS/auth/dependency alerts, audit trail & tính ổn định thời gian. | Cookie `HttpOnly` + `staff_sessions` băm SHA-256, loại bỏ `pin_hash`/`pin_salt`/`wifi_pass`, kiểm soát `Origin` CSRF/CSWSH, `append-only` triggers. |
| **Hacker News (POS Security & Insider Risk)** | Thảo luận thực chiến cảnh báo rủi ro nhìn trộm PIN tại quầy, phơi thiết bị LAN không xác thực ra Internet, lộ session ở `localStorage` và gian lận nội bộ. | `scryptSync` + `timingSafeEqual`, **không lưu danh tính ở `localStorage`**, khóa tạm 5 phút sau 5 lần sai PIN, ép quyền khách QR (`source='qr'`), cảnh báo đổi PIN demo. |
| **Toast & Square POS** | Personal Passcode tách biệt, Timeclock (vào/nghỉ/tan ca), Manager Override ghi nhận người duyệt, điều chỉnh công bắt buộc lý do, khuyến nghị swipe card chống chia sẻ PIN. | Màn hình `/clock` độc lập, `override_pin` ghi kép `actor` + `authorizer`, `PATCH /api/admin/attendance/:id` bắt buộc `note`, ghi rõ giới hạn còn lại (NFC/webcam). |

---

## 3. Hệ sinh thái Dữ liệu & AI (Hugging Face — Lộ trình `v2.3+`)

Hiện tại dự án giữ nguyên triết lý **0-dependency** (chưa nhúng mô hình ML nặng vào runtime Node.js LAN). Các tài nguyên mở dưới đây là cơ sở định hướng nâng cấp giai đoạn tới:

| Tài nguyên / Dataset / Model | Ứng dụng lộ trình (`v2.3+`) | Trạng thái |
| :--- | :--- | :---: |
| **`alirezaaminzadeh/attendance-anomaly-detector`** | Tham khảo kiến trúc lai *Isolation Forest + LSTM Autoencoder* để phát hiện chấm công bất thường (vào/ra lệch thói quen, tăng ca đột biến) | 🗺️ Lộ trình *(hiện dùng luật xác định)* |
| **`CiferAI/cifer-fraud-detection-k1-a`** & tabular fraud datasets | Huấn luyện phân loại bất thường cho hóa đơn hủy/hoàn, giảm giá sâu liên tiếp, chênh lệch két cuối ca | 🗺️ Lộ trình *(hiện dùng `/api/admin/security/anomalies`)* |
| **VinaFood21** | Nhận diện/kiểm tra ảnh món Việt tự động khi tải lên thực đơn | 🗺️ Lộ trình |
| **FoodExtract-135k / TASTEset** | Gợi ý định lượng công thức `dish_recipes` (BOM) từ văn bản tự do | 🗺️ Lộ trình |
| **food-safety** | Gợi ý tự động gắn nhãn dị ứng chéo (`peanut`, `shellfish`, `gluten`, ...) | 🗺️ Lộ trình *(hiện gắn chuẩn 8 nhãn)* |
