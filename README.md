# Hương Việt — Hệ Thống Vận Hành Nhà Hàng Full-Stack v2.3

<p>
  <strong>Node.js 22 · Zero External Dependencies · Multi-Station KDS & Voice Bump · Group QR Privacy · VietQR Split Pay-at-Table · Dual-Port Stealth 404 · ESC/POS Drawer · scrypt PIN + RBAC · SQLite WAL (26 bảng)</strong>
</p>

Hệ thống quản lý nhà hàng Việt Nam **thời gian thực (Real-time)** trọn gói với **6 màn hình đồng bộ**, chạy ngay chỉ bằng `npm start` — **không cần `npm install`**, **không cần cài database rời**, **không phụ thuộc CDN ngoài**.

---

## 1. Kiến trúc Cách ly 2 Mặt phẳng mạng & Luồng Vận hành (`v2.3`)

```mermaid
flowchart LR
  subgraph Public["Public Storefront Plane (:8080)"]
    Guest["Thực khách / Nhóm cùng bàn\n/order?ban=XX&t=..."] --> CF["Cloudflare Tunnel / HTTPS"]
    CF --> PubS["Public Listener :8080\nStorefront · /api/qr/* · /api/webhooks/vietqr\n(Route nội bộ → Stealth 404)"]
  end

  subgraph Internal["Internal Ops Plane (:8081)"]
    KHot["Bếp nóng (?station=hot)\n+ Voice Bump"] & KDrk["Khu nước (?station=drink)\n+ Collapsed Strip"] & Hall["Hall + Duyệt QR"] & Pos["POS + Két tiền + Thanh toán QR"] & Adm["Admin (7 Toggles + Stations + Thank-You)"] & Clk["Chấm công (/clock)"]
    KHot & KDrk & Hall & Pos & Adm & Clk --> VPN["LAN / Tailscale / WireGuard"] --> IntS["Internal Listener :8081\nCIDR Allowlist + scrypt PIN + RBAC"]
  end

  PubS & IntS --> Core["Node.js 22 Core\nsecurity · voice · network · drawer · api · ws"]
  Core --> DB[("SQLite WAL (26 bảng)\n+ data/.qr_secret (0600)")]
  Core -. "TCP 9100 (IP nội bộ, chống SSRF)" .-> Prn["Máy in nhiệt"]
  Prn -- "RJ11/RJ12 DK · 1B 70 00 19 FA" --> Box["Két tiền tự bật"]
```

---

## 2. Điểm mới v2.3 (và Toàn bộ 6 Màn hình)

| Màn hình | Đường dẫn | Điểm nhấn nổi bật |
| :--- | :--- | :--- |
| **1. Trang chủ & Gọi món QR** | `/` · `/order?ban=01&t=...` | 38 ảnh `.webp`, 8 nhãn dị ứng, HMAC `qr_token`, honeypot `_hp`; **Nhóm gọi món chung** (hỏi số người `1..max`, chặn `0`/âm/`99`/`999`/`9999` & `409 PARTY_FULL`, **tự xoá sạch tên tạm sau khi thanh toán/huỷ**); **Thanh toán VietQR tại bàn** (Toàn bộ / Chia đều / Theo món, sinh EMVCo SVG ngoại tuyến, luôn chờ xác nhận `pending_verify`); **3 mẫu Màn hình Cảm ơn**. |
| **2. Chấm công nhân viên** | `/clock` · `/cham-cong` | Kiosk `100dvh`, bắt buộc `staff_code` + PIN riêng, 4 nút `Vào ca / Nghỉ / Quay lại / Tan ca`, tăng ca `>8g`. |
| **3. Màn hình Bếp (KDS)** | `/kitchen?station=drink` | **Chia khu bếp** (`hot`, `drink`, `cold`, `dessert`, custom) + dải tiến độ chéo toàn đơn; **thẻ thu gọn tối giản chỉ còn chữ** (`#kds-collapsed-strip`) khi khu xong nhưng bàn chưa `served` 100%; **lưới dày 2 cột `.is-dense`** cho đơn `>= 6` món; **Điều khiển giọng nói rảnh tay (`vi-VN`)** có wake phrase, ngưỡng tin cậy, chặn mơ hồ `AMBIGUOUS` & hoàn tác 5.5s. |
| **4. Màn hình Phục vụ (Hall)** | `/hall` | Huy hiệu khu bếp trên từng món, hàng đợi duyệt đơn QR (`pending_approval`), xử lý cảnh báo bàn, nút **Thử âm báo**. |
| **5. Màn hình Thu ngân (POS)** | `/pos` · `/thanh-toan` | Lưới 2×2 gọn trên iPhone `390×844` trong *Ca thu ngân*; **đếm 9 mệnh giá VNĐ**, thu/chi/nộp két, **`No-Sale` (`F9`)**, **Điều chỉnh/Hoàn hoá đơn bất biến (Credit Note 80mm)**, **tab `Thanh toán QR`** (badge cam + **loa đọc tiếng Việt** khi xác nhận chuyển khoản đủ / còn thiếu!), nút **`Sửa số khách`**. |
| **6. Trang Quản trị (Admin)** | `/admin` · `/quan-tri` | Bảo vệ bởi **PIN Login Gate (`manager`)**; mục **`Tính năng & Khu bếp`** với **7 công tắc Bật/Tắt**, CRUD khu bếp + gán hàng loạt, **thiết kế 3 mẫu Màn hình Cảm ơn kèm xem trước trực tiếp**, hướng dẫn **mic chống nhiễu / USB foot pedal PTT / PhoWhisper + Silero VAD**; cùng Doanh thu `.xlsx` `CWE-1236` safe, BOM, Kho, Nhân sự & Chấm công, Bảo mật & Backup. |

### 7 Công tắc Bật/Tắt Tính năng trong Admin

| Công tắc (`settings`) | Mặc định | Mô tả |
| :--- | :---: | :--- |
| `station_split_enabled` | `1` | Chia màn hình Bếp nóng / Khu nước / Khai vị / Tráng miệng |
| `kds_voice_enabled` | `1` | Điều khiển giọng nói rảnh tay cho Bếp (`403 FEATURE_DISABLED` khi tắt) |
| `qr_group_session_enabled` | `1` | Hỏi số người & tên tạm ẩn danh khi quét QR `/order` |
| `pay_at_table_enabled` | `1` | Thanh toán VietQR tại bàn (`403` `pay-claim` khi tắt) |
| `pay_split_equal_enabled` | `1` | Cho phép chia đều theo đầu người |
| `pay_split_by_item_enabled` | `1` | Cho phép chia theo từng món khách gọi |
| `pay_at_table_tts_enabled` | `1` | Đọc loa tiếng Việt trên POS khi xác nhận chuyển khoản QR |

---

## 3. Quy trình Group QR Ẩn danh & 3 Mẫu Màn hình Cảm ơn

- **Group QR (Ephemeral Privacy):** Khách đầu tiên chọn số người (`1..max`, chặt `400 INVALID_PARTY_SIZE`) + tên tạm; khách sau chỉ nhập tên vào bàn (`409 PARTY_FULL` nếu đủ sĩ số). Token thành viên chỉ lưu **SHA-256**. Ngay khi đơn được thanh toán đủ hoặc bị huỷ, máy chủ **tự động `DELETE table_guest_sessions` và xoá `order_items.guest_label = NULL`**.
- **3 mẫu Màn hình Cảm ơn (`thank_you_template`):** **`truyen_thong`** (*Truyền thống Ấm áp*), **`hien_dai`** (*Hiện đại Tối giản*), và **`tri_an_voucher`** (*Tri ân Khách quen kèm mã ưu đãi `thank_you_voucher_code`*).
- **Âm báo đa kênh (`HV.notifications`):** 7 chuông Web Audio, thanh bật âm 1 chạm trên iOS/Safari, nhấp nháy `document.title`, Browser `Notification`, rung di động, và giọng đọc `vi-VN` cục bộ. *(Lưu ý: Zalo OA / Telegram / SMS đòi hỏi API key dịch vụ ngoài.)*

---

## 4. Nghiên cứu ngành & Bảo mật (`v2.3`)

- **GitHub:** `ahmedali5530/restaurant-pos` & `ishandutta2007/Awesome-Kitchen-Display-System` (KDS đa khu, chế độ expo theo dõi chéo), `ricky0123/vad` (Silero VAD chống nhiễu bếp), `stdevMac/payverge` & SePay/Casso/PayOS, **`OrderRestro` / `POSR`**.
- **GitHub Security Advisories:**
  - [`GHSA-v828-m3pf-vq9q`](https://github.com/advisories/GHSA-v828-m3pf-vq9q) (`CVE-2026-64868`): kiểm tra chữ ký/secret webhook & giới hạn body trước khi xử lý/log tránh DoS.
  - `GHSA-xff3-5c9p-2mr4`: chặn bypass chữ ký khi biến môi trường secret rỗng (`POST /api/webhooks/vietqr` trả **`503 WEBHOOK_NOT_CONFIGURED`** nếu chưa đặt `HV_VIETQR_WEBHOOK_SECRET`!).
  - [`GHSA-828g-2rq8-f3hv`](https://github.com/advisories/GHSA-828g-2rq8-f3hv) (`CVE-2025-68044`): chống vượt quyền qua khoá do client gửi (HMAC `qr_token`, `guest_token` SHA-256, danh tính từ session server).
- **Hugging Face (Vietnamese ASR Ecosystem):** trình duyệt dùng Web Speech `vi-VN` kết hợp `/shared/voice.js`; đề xuất [`vinai/PhoWhisper-small`](https://huggingface.co/vinai/PhoWhisper-small) (VinAI Research, ICLR 2024, 244M, 844 giờ tiếng Việt, `BSD-3-Clause`) hoặc các bản nhẹ/ONNX (`pdnhan/PhoWhisper-small-mobile`, `bichnhan2701/PhoWhisper-base-ONNX`, `doof-ferb/whisper-tiny-vi`, `Qualcomm-AI-Research/PhoASR-whisper-small`, `qbsmlabs/PhoWhisper-small`) cho gateway ASR ngoại tuyến.
- **Hacker News & Thực chiến F&B:** Silero VAD + mic định hướng/dẫn truyền xương + USB PTT foot pedal cho bếp ồn; Cloudflare Tunnel + Tailscale/WireGuard Zero-Trust (`deploy/`); `finalpos.com` / Toast / Square (két tiền & điều chỉnh hoá đơn bất biến); phòng chống rủi ro QR công khai (Schneier on Security).

> [!CAUTION]
> **Checklist Production:** Đổi toàn bộ PIN demo (`NV01`–`NV08`), đặt **`HV_DEMO_HINTS=0`**, cố định **`HV_QR_SECRET`**, đặt **`HV_VIETQR_WEBHOOK_SECRET`** nếu bật webhook ngân hàng, bật **`SPLIT_INTERNAL_SERVER=1`**, dùng `qr_security_mode = signed` / `approval_queue`. Xem [`SECURITY.md`](./SECURITY.md) & [`deploy/README.md`](./deploy/README.md).

---

## 5. Cấu trúc thư mục & Khởi chạy nhanh

```text
.
├── server.js                      # HTTP entrypoint, Dual-Port isolation, stealth 404, /robots.txt, WS
├── deploy/                        # Mẫu Zero-Trust: docker-compose.yml, nginx.conf, Caddyfile, README.md
├── SECURITY.md · README.md
├── src/
│   ├── server/                    # Zero-dependency Node.js 22 core
│   │   ├── voice.js               # UMD Vietnamese Voice Bump matcher (Node + window.HVVoice)
│   │   ├── network.js             # CIDR allowlist, classifyPath, getNetworkPosture
│   │   ├── drawer.js              # 9 mệnh giá VNĐ, ESC/POS 1B 70 00 19 FA, SSRF-safe TCP 9100
│   │   ├── security.js            # scrypt, HMAC QR token, cookies, rate limit, CSRF, CSP, CWE-1236
│   │   ├── api.js · db.js · ws.js · qr.js · xlsx.js · modifiers.js
│   └── web/                       # storefront, clock, kitchen, hall, pos, admin, shared
├── public/images/                 # 38 ảnh .webp
├── scripts/check-syntax.js
├── docs/                          # ARCHITECTURE, API_REFERENCE, FEATURE_BENCHMARK, DEPLOYMENT
└── tests/                         # 171 kịch bản E2E (7 tầng: tier1–tier4, tier5, tier6, tier7)
```

```bash
# Kiểm tra cú pháp, an toàn HTML & cân bằng CSS
npm run check

# Chạy máy chủ Production Dual-Port
export HV_QR_SECRET="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
SPLIT_INTERNAL_SERVER=1 PORT=8080 INTERNAL_PORT=8081 INTERNAL_HOST=127.0.0.1 \
  HV_DEMO_HINTS=0 HV_QR_SECRET="$HV_QR_SECRET" npm start

# Chạy kiểm thử tự động (7 tầng — 171 kịch bản E2E)
node --no-warnings tests/run-e2e.js
node --no-warnings tests/run-e2e.js --tier=5,6,7
node --no-warnings tests/run-e2e.js --audit-suite
```

---

## 6. Tài liệu kỹ thuật

- [Chính sách & Kiến trúc Bảo mật (`SECURITY.md`)](./SECURITY.md)
- [Triển khai Zero-Trust & `deploy/` (`deploy/README.md`)](./deploy/README.md) · [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md)
- [Kiến trúc hệ thống (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md)
- [Tham chiếu API & WebSocket (`docs/API_REFERENCE.md`)](./docs/API_REFERENCE.md)
- [Đối sánh tính năng & Nghiên cứu ngành (`docs/FEATURE_BENCHMARK.md`)](./docs/FEATURE_BENCHMARK.md)
