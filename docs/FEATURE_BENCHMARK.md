# Đối sánh Tính năng & Nghiên cứu Ngành (Feature Benchmark) — Hương Việt v2.3

## 1. Bảng so sánh tính năng

| Nhóm tính năng | **Hương Việt v2.3** | Toast / Square / Final POS | KiotViet / MISA CukCuk | OSS (`OrderRestro` / `POSR` / `Payverge`) |
| :--- | :---: | :---: | :---: | :---: |
| **Chia khu bếp (`hot`/`drink`/`cold`/`dessert`) + Cross-Station Strip** | ✅ **Dynamic CRUD + `?station=` + Collapsed Minimal Tickets + Dense 2-col** | ✅ Multi-station Expo | ✅ | ✅ (`ahmedali5530/restaurant-pos`) |
| **Điều khiển giọng nói KDS (`vi-VN`) rảnh tay** | ✅ **Wake-phrase + số nói + anti-ambiguity + hoàn tác 5.5s** | 🟡 Add-on hiếm | ❌ | 🗺️ Gateway PhoWhisper |
| **Group QR gọi món chung + Ephemeral Privacy** | ✅ **Chặt `party_size`, `409 PARTY_FULL`, tự xoá tên sau TT** | 🟡 | 🟡 | 🟡 |
| **Pay-at-Table VietQR Split (`full` / `equal` / `by_item`) + Webhook Fail-Closed** | ✅ **EMVCo SVG ngoại tuyến, `pending_verify`, loa TTS, 3 mẫu Cảm ơn** | ✅ | 🟡 | ✅ (`stdevMac/payverge` concept) |
| **Két tiền thương mại & ESC/POS RJ11/RJ12 (`1B 70 00 19 FA`)** | ✅ 9 mệnh giá VNĐ, `cash_in/out/safe_drop`, `No-Sale` Override, SSRF-safe | ✅ | ✅ | 🟡 |
| **Điều chỉnh hoá đơn bất biến (`invoice_adjustments`)** | ✅ 5 loại + Credit Note 80mm | ✅ | ✅ | 🟡 |
| **PIN `scrypt` + RBAC + Time Clock + Append-only `audit_logs`** | ✅ | ✅ | ✅ | ✅ |
| **Dual-Port Isolation + Stealth `404` + `deploy/`** | ✅ Zero-open-port | ☁️ SaaS | ☁️ SaaS | 🟡 |
| **7 Công tắc Bật/Tắt tính năng trong Admin** | ✅ **Mọi tính năng mới đều tắt/bật độc lập** | 🟡 | 🟡 | 🟡 |
| **0 dependency (`npm start` chạy ngay)** | ✅ **Node.js 22 gốc** | ❌ SaaS | ❌ SaaS | ❌ Cần DB/Build |

---

## 2. Nguồn nghiên cứu thực tế đã áp dụng (`v2.3`)

| Nguồn | Phát hiện thực tế | Ứng dụng trong Hương Việt `v2.3` |
| :--- | :--- | :--- |
| **GitHub: `ahmedali5530/restaurant-pos` & `ishandutta2007/Awesome-Kitchen-Display-System`** | Kiến trúc KDS đa khu vực (*station-based routing*, *multi-stage workflows*, *expo mode* xem tổng thể bàn so sánh Toast/Square/Lightspeed/URY Mosaic). | Bảng `kitchen_stations`, thanh lọc `?station=`, dải tiến độ chéo toàn đơn & thẻ thu gọn chữ `.kds-collapsed-strip`. |
| **GitHub: `ricky0123/vad` & Hacker News (Voice / Noise)** | Trong môi trường bếp ồn, VAD năng lượng đơn giản (WebRTC) dễ kích hoạt nhầm; khuyến nghị **Silero VAD** (mạng nơ-ron chống nhiễu tốt hơn hẳn) kết hợp **mic định hướng / dẫn truyền xương** và **bàn đạp chân USB PTT**. | Tích hợp hướng dẫn mic/PTT ngay trong Admin, khóa wake-phrase + ngưỡng `confidence` + chặn `AMBIGUOUS`; tài liệu hoá lộ trình gateway Silero VAD + PhoWhisper. |
| **Hugging Face (Vietnamese ASR Ecosystem)** | [`vinai/PhoWhisper-small`](https://huggingface.co/vinai/PhoWhisper-small) (VinAI Research, ICLR 2024, **244M**, fine-tuned **844 giờ** tiếng Việt đa vùng miền, `BSD-3-Clause`, WER Common Voice ~11.08), cùng các bản nhẹ/ONNX/CTranslate2 (`pdnhan/PhoWhisper-small-mobile`, `bichnhan2701/PhoWhisper-base-ONNX`, `doof-ferb/whisper-tiny-vi`, `Qualcomm-AI-Research/PhoASR-whisper-small`, `qbsmlabs/PhoWhisper-small`). | Trình duyệt dùng Web Speech `vi-VN` + matcher không dấu `/shared/voice.js`; đề xuất `PhoWhisper-small` (hoặc bản lượng tử hoá/ONNX) làm gateway ASR ngoại tuyến cho nhà hàng không muốn gửi âm thanh ra cloud. |
| **GitHub: `stdevMac/payverge`, SePay/Casso/PayOS & Advisories** | **[`GHSA-v828-m3pf-vq9q`](https://github.com/advisories/GHSA-v828-m3pf-vq9q) (`CVE-2026-64868`)**: webhook thanh toán đọc/log toàn bộ body trước khi xác thực chữ ký gây DoS; **`GHSA-xff3-5c9p-2mr4`**: bypass webhook khi secret rỗng! | Nút khách chỉ tạo **`pending_verify`**; `POST /api/webhooks/vietqr` **fail-closed `503`** khi thiếu `HV_VIETQR_WEBHOOK_SECRET`, xác thực **`timingSafeEqual`** trước khi đối soát. |

---

## 3. Bảng 7 Công tắc Bật/Tắt Tính năng trong Admin (`Tính năng & Khu bếp`)

| Cờ cài đặt (`settings`) | Mặc định | Tác dụng |
| :--- | :---: | :--- |
| `station_split_enabled` | `1` | Bật/tắt thanh chia khu vực màn hình Bếp / Khu nước |
| `kds_voice_enabled` | `1` | Bật/tắt điều khiển giọng nói rảnh tay (`403 FEATURE_DISABLED` khi tắt) |
| `qr_group_session_enabled` | `1` | Bật/tắt hỏi số người & tên tạm khi quét QR `/order` |
| `pay_at_table_enabled` | `1` | Bật/tắt thanh toán VietQR tại bàn (`403` `pay-claim` khi tắt) |
| `pay_split_equal_enabled` | `1` | Cho phép chia đều theo đầu người |
| `pay_split_by_item_enabled` | `1` | Cho phép chia theo từng món đã gọi |
| `pay_at_table_tts_enabled` | `1` | Đọc loa tiếng Việt trên POS khi xác nhận chuyển khoản QR |

**3 mẫu Màn hình Cảm ơn sau thanh toán (`thank_you_template`):**
1. **`truyen_thong`** — *Truyền thống Ấm áp* (đèn lồng & gốm)
2. **`hien_dai`** — *Hiện đại Tối giản* (sạch & tinh tế)
3. **`tri_an_voucher`** — *Tri ân Khách quen* (lời chúc & mã ưu đãi lần sau `thank_you_voucher_code`)
