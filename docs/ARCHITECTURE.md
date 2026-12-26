# Kiến trúc Hệ thống — Hương Việt Full-Stack POS v2.3

## 1. Triết lý thiết kế (Zero-Dependency Native Node.js 22)

| Thành phần | Mô-đun / Chuẩn kỹ thuật | Tệp nguồn |
| :--- | :--- | :--- |
| HTTP, Dual-Port & Security Headers | `node:http`, stealth `404`, ETag, realpath, CSP/HSTS, `/robots.txt` | `server.js` |
| Network Isolation & CIDR Guard | IPv4/IPv6 CIDR parser, `classifyPath`, `getNetworkPosture` | `src/server/network.js` |
| Voice Bump Matcher (UMD) | Wake-phrase, Vietnamese numerals, Levenshtein, anti-ambiguity | `src/server/voice.js` |
| Cash Drawer & ESC/POS RJ11/RJ12 | `VND_DENOMINATIONS`, `1B 70 00 19 FA`, SSRF-safe TCP `9100` | `src/server/drawer.js` |
| Auth, Crypto & Defenses | `scryptSync`, `timingSafeEqual`, HMAC QR token, CSRF, `CWE-1236` | `src/server/security.js` |
| REST API Router | RBAC, Override, Stations, Voice Bump, Group QR, VietQR Split | `src/server/api.js` |
| Persistence Engine | `node:sqlite` (WAL, **26 bảng**, append-only triggers) + **JSON Fallback** | `src/server/db.js` |
| Real-time WebSocket | **RFC 6455**, CSWSH guard, kênh `staffOnly` | `src/server/ws.js` |
| QR & Excel `.xlsx` | ISO/IEC 18004 UMD (VietQR EMVCo) · ECMA-376 OpenXML (`CWE-1236`) | `src/server/qr.js`, `xlsx.js` |

---

## 2. Sơ đồ tổng thể (`v2.3`)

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
  Core -. "TCP 9100 (IP nội bộ)" .-> Prn["Máy in nhiệt"] -- "RJ11/RJ12 DK\n1B 70 00 19 FA" --> Box["Két tiền"]
```

---

## 3. Cơ sở dữ liệu (26 bảng — SQLite WAL & JSON Parity)

- **Cấu hình & Mặt bằng (2):** `settings` (thêm 16 khoá Wave-7: `station_split_enabled`, `kds_voice_*`, `qr_group_session_enabled`, `qr_max_party_size`, `pay_at_table_*`, `thank_you_*`), `tables` (`qr_token_version`).
- **Thực đơn, Khu bếp & ATTP (4):** `menu_items` (`allergens`, **`station_id`**), `modifier_overrides`, `dish_recipes` (12 món BOM), **`kitchen_stations`** (`hot`, `drink`, `cold`, `dessert`).
- **Vận hành & Nhóm QR (5):** `reservations`, `orders`, `order_items` (`source`, `allergens`, `status` hỗ trợ `pending_approval`, **`guest_session_id`**, **`guest_label`** — xoá về `NULL` sau thanh toán/huỷ!), `service_alerts`, **`table_guest_sessions`** *(ephemeral — tự xoá khi paid/cancelled)*.
- **Tài chính, Ca làm, Két tiền & VietQR (7):** `invoices`, `invoice_items`, `invoice_adjustments`, `shifts`, `cash_movements`, `drawer_events`, **`qr_payments`** (`full`/`equal`/`by_item`, `transfer_ref` UNIQUE, `pending_verify`/`verified`/`rejected`).
- **Kho nguyên liệu (2):** `ingredients`, `inventory_logs`.
- **Nhân sự, CRM & KM (3):** `staff`, `customers`, `promotions`.
- **Bảo mật, Phiên & Chấm công (3):** `staff_sessions`, `attendance_logs`, `audit_logs` (triggers **`BEFORE UPDATE` / `BEFORE DELETE` append-only**).

---

## 4. Các luồng kỹ thuật mới (`v2.3`)

1. **Chia khu bếp & Collapsed Minimal Tickets:** `order.items[]` hydrate đầy đủ `station_id`, `station_name`, `station_short_name`, `station_color`. Trên `/kitchen?station=drink`, mọi ticket luôn có dải tiến độ chéo toàn đơn; khi khu hiện tại đẩy xong nhưng bàn chưa `served` 100%, thẻ chuyển thành **dòng chữ thu gọn (`#kds-collapsed-strip`)** có nút *Mở rộng*. Đơn `>= 6` món tự bật lưới dày 2 cột `.is-dense` không cần lướt.
2. **Voice Bump (`/shared/voice.js`):** UMD zero-dependency chuẩn hoá không dấu tiếng Việt, đọc số nói (`bàn năm` → `05`, `linh năm` → `5`, `mười hai` → `12`), bắt buộc wake phrase, kiểm tra ngưỡng `confidence`, chặn `AMBIGUOUS` (`top1 - top2 < 0.08`), hoàn tác 5.5s.
3. **Group QR Ephemeral Privacy:** `host` chọn sĩ số (`1..max`, chặn `0`, âm, `99`, `999`, `9999`), khách sau chỉ cần nhập tên tạm; vượt sĩ số → `409 PARTY_FULL`. Thanh toán/huỷ đơn → xoá sạch `table_guest_sessions` và `guest_label`.
4. **Pay-at-Table VietQR Split + Thank-You Screen:** Sinh mã **EMVCo VietQR SVG ngoại tuyến** (`CRC16-CCITT`), claim chuyển khoản tạo `pending_verify` (không tự chốt `paid`), xác nhận POS/webhook phát `payment:verified` kèm **`speak_text` tiếng Việt** (đọc loa trên POS), tự chốt hoá đơn & trừ kho BOM khi `remaining === 0`, và mở **Màn hình Cảm ơn** đúng 1 trong 3 mẫu (`truyen_thong`, `hien_dai`, `tri_an_voucher`).
