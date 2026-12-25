# Đối sánh Tính năng & Định vị (Feature Benchmark) — Hương Việt v2.0

Tài liệu đối sánh trung thực giữa **Hương Việt POS v2.0** với các nền tảng F&B thương mại, các dự án mã nguồn mở tham chiếu và các tập dữ liệu ẩm thực/AI mở trên Hugging Face — phân định rõ **đã triển khai** và **lộ trình phát triển**.

---

## 1. So sánh với nền tảng F&B thương mại & Mã nguồn mở

| Nhóm tính năng | **Hương Việt v2.0** | Toast / Square / Lightspeed | KiotViet F&B / MISA CukCuk | OrderRestro / POSR / OpenKitchen / `satisfecho/pos` |
| :--- | :---: | :---: | :---: | :---: |
| **Gọi món QR đa điện thoại (cùng bàn, nhiều lượt)** | ✅ Đã có (đồng bộ WS) | ✅ | ✅ | 🟡 Một phần |
| **Kitchen KDS (SLA timer, gom món, phím tắt Bump Bar)** | ✅ `1`–`9`, `R`, `F`, `V`, `A`, `?` | ✅ Bump Bar phần cứng | ✅ | ✅ (OpenKitchen) |
| **Hall / Food Runner tách riêng** | ✅ Đã có (`/hall`) | ✅ Expediter / Runner | 🟡 Tích hợp chung | 🟡 Hiếm có |
| **POS Thu ngân (chuyển/gộp/tách bill, `F2`/`F4`/`F8`)** | ✅ Đã có | ✅ | ✅ | ✅ (POSR / satisfecho) |
| **Ca làm việc & Chốt két Z-Report** | ✅ Đã có | ✅ | ✅ | 🟡 Một phần |
| **Công thức định lượng (BOM) + Food Cost % + Tự trừ kho** | ✅ 12 món seed, cảnh báo `<35%` / `35–40%` / `>40%` | ✅ (Toast / Lightspeed) | ✅ | ✅ (OpenKitchen) |
| **Nhãn dị ứng & Khẩu phần (`allergens`) trên 5 màn hình** | ✅ 8 nhãn chuẩn xuyên suốt QR→KDS→Admin | ✅ | 🟡 Hạn chế | 🟡 Một phần |
| **Nhật ký kiểm toán (`audit_logs`)** | ✅ 12 hành động nhạy cảm | ✅ | ✅ | 🟡 |
| **Xuất báo cáo Excel `.xlsx` 4 sheet & QR Vector/PNG ngoại tuyến** | ✅ Zero-dependency | 🟡 CSV / PDF | ✅ | 🟡 Cần thư viện npm |
| **Cài đặt 0 dependency (`npm start` chạy ngay)** | ✅ **Node 22 gốc** | ❌ SaaS Cloud | ❌ SaaS Cloud | ❌ Cần DB/Redis/Build |
| **Đóng gói 1 tệp HTML ngoại tuyến** | ✅ `build.py` (3.67 MB) | ❌ | ❌ | ❌ |
| **Xác thực RBAC / Đăng nhập PIN đa vai trò** | 🗺️ Lộ trình `v2.1` | ✅ | ✅ | ✅ |
| **Hóa đơn điện tử (VNPT/Viettel/MISA) & VietQR động Napas** | 🗺️ Lộ trình `v2.2` | 🟡 (cổng khu vực) | ✅ | ❌ |
| **In trực tiếp ESC/POS qua TCP/USB/Bluetooth** | 🗺️ Lộ trình `v2.2` (hiện in qua `@media print` 80mm) | ✅ | ✅ | 🟡 Một phần |
| **Đa chi nhánh (Multi-store) & Đồng bộ Cloud** | 🗺️ Lộ trình `v3.0` | ✅ | ✅ | 🟡 |

**Ghi chú tham chiếu kiến trúc mã nguồn mở:**
- Cấu trúc `src/server/`, `src/web/<screen>/`, `public/`, `scripts/`, `docs/` được lấy cảm hứng từ cách tổ chức sạch sẽ của `Raktim94/orderrestro`, `ahmedali5530/restaurant-pos`, `clawnify/OpenKitchen` và `satisfecho/pos`.
- Toàn bộ giao diện vận hành **Daylight Slate**, phím tắt Bump Bar KDS, ngưỡng Food Cost % BOM (`<35%` xanh, `35–40%` vàng, `>40%` đỏ) và quy trình chốt ca Z-Report học hỏi trực tiếp từ trải nghiệm thực chiến của Toast, Square và KiotViet F&B.

---

## 2. Khả năng tích hợp Dữ liệu & AI Ẩm thực (Hugging Face Ecosystem — Lộ trình)

Hiện tại **chưa tích hợp mô hình AI chạy trực tuyến** nhằm giữ kiến trúc gọn nhẹ 0-dependency cho mạng LAN quán; các bộ dữ liệu mở dưới đây được đánh dấu làm tài nguyên định hướng cho giai đoạn **Smart Back-Office (`v2.3+`)**:

| Tài nguyên / Dataset | Định hướng ứng dụng tương lai (Roadmap) | Trạng thái |
| :--- | :--- | :---: |
| **VinaFood21** | Phân loại/kiểm tra ảnh món Việt tự động khi quản lý tải ảnh mới lên thực đơn Admin | 🗺️ Lộ trình |
| **FoodExtract-135k** | Gợi ý tự động tách nguyên liệu và định lượng sơ bộ cho bảng công thức `dish_recipes` (BOM) | 🗺️ Lộ trình |
| **TASTEset** | Chuẩn hoá cấu trúc định lượng, đơn vị đo lường và bước chế biến từ công thức văn bản tự do | 🗺️ Lộ trình |
| **food-safety** (nhãn dị ứng & ATTP) | Gợi ý tự động cảnh báo dị ứng chéo (`peanut`, `shellfish`, `gluten`, `dairy`, `egg`, `fish_sauce`) khi thêm món mới | 🗺️ Lộ trình *(hiện gắn nhãn thủ công chuẩn hoá 8 loại)* |

---

## 3. Lộ trình ưu tiên

- **v2.0 (Hiện tại)**: Cấu trúc repo chuẩn doanh nghiệp, 5 màn hình thời gian thực, 9 mô-đun Quản trị, BOM + Food Cost % + tự trừ kho, 8 nhãn dị ứng, `audit_logs`, `/api/health`, `/api/admin/backup`, phím tắt KDS/POS, CI GitHub Actions, **149/149 E2E pass**.
- **v2.1**: Đăng nhập PIN / JWT theo vai trò (Admin / Thu ngân / Bếp / Phục vụ) & bảo vệ `/api/admin/*`.
- **v2.2**: Sinh mã **VietQR động** (EMVCo Napas 247) trên hoá đơn & tích hợp in nhiệt ESC/POS trực tiếp qua mạng LAN.
- **v2.3**: Công cụ gợi ý BOM & cảnh báo dị ứng bán tự động ngoại tuyến từ dữ liệu ẩm thực chuẩn hoá.
