# Kiến trúc Hệ thống — Hương Việt Full-Stack POS v2.4

## 1. Triết lý thiết kế (Zero-Dependency Native Node.js 22)

| Thành phần | Mô-đun / Chuẩn kỹ thuật | Tệp nguồn |
| :--- | :--- | :--- |
| HTTP, Dual-Port & Security Headers | `node:http`, stealth `404`, ETag, realpath, CSP/HSTS, `/robots.txt` | `server.js` |
| Owner Role & 32-Key RBAC Engine | `PERMISSIONS_CATALOG`, `DEFAULT_ROLE_PERMISSIONS`, `resolveEffectivePermissions`, `hasPermission` | `src/server/security.js` |
| Network Isolation & CIDR Guard | IPv4/IPv6 CIDR parser, `classifyPath`, `getNetworkPosture` | `src/server/network.js` |
| Voice Bump Matcher (UMD) | Wake-phrase, Vietnamese numerals, Levenshtein, anti-ambiguity | `src/server/voice.js` |
| Cash Drawer & ESC/POS RJ11/RJ12 | `VND_DENOMINATIONS`, `1B 70 00 19 FA`, SSRF-safe TCP `9100` | `src/server/drawer.js` |
| REST API Router | RBAC, Override, Stations, Voice Bump, Group QR, VietQR Split, Permissions | `src/server/api.js` |
| Persistence Engine | `node:sqlite` (WAL, **27 bảng**, append-only triggers) + **JSON Fallback** | `src/server/db.js` |
| Real-time WebSocket | **RFC 6455**, CSWSH guard, kênh `staffOnly` | `src/server/ws.js` |
| QR & Excel `.xlsx` | ISO/IEC 18004 UMD (VietQR EMVCo) · ECMA-376 OpenXML (`CWE-1236`) | `src/server/qr.js`, `xlsx.js` |

---

## 2. Cơ chế Phân quyền 3 Lớp (`Role` → `role_permissions` → `custom_permissions`)

```mermaid
flowchart TD
  REQ["Request từ Staff Session\n(GET /api/auth/me · API · UI)"] --> ISOWN{"role === 'owner'?"}
  ISOWN -- "Có (NV00 Chủ quán)" --> ALL32["Toàn quyền bất biến 32/32\n(Không thể ghi đè / hạ quyền)"]
  ISOWN -- "Không" --> ROLE["Lấy role_permissions[role]\n(hoặc DEFAULT_ROLE_PERMISSIONS[role])"]
  ROLE --> OVER["Áp custom_permissions_json\n'allow' → thêm | 'deny' → gỡ | 'inherit' → giữ"]
  OVER --> EFF["effective_permissions[]\n(Cập nhật live qua WS permissions:updated)"]
  EFF --> UI["UI: HV.auth.can(perm)\nẨn/hiện nav & sidebar Admin"]
  EFF --> API["Backend: enforceRbacGate\n& requirePermission / requireOwner"]
```

- **Quyền mặc định 5 vai trò cấu hình (`CONFIGURABLE_ROLES`):**
  - `manager`: 31/32 (loại trừ `action:permissions_manage`).
  - `cashier`: `view:pos`, `view:clock`, `action:pos_order`, `action:pos_checkout`, `action:pos_qr_verify`, `action:qr_approve`, `action:shift_open_close`.
  - `chef`: `view:kitchen`, `view:hall`, `view:clock`, `action:kitchen_bump`, `action:hall_serve`.
  - `kitchen`: `view:kitchen`, `view:clock`, `action:kitchen_bump`.
  - `hall`: `view:hall`, `view:clock`, `action:hall_serve`, `action:qr_approve`.

---

## 3. Cơ sở dữ liệu (27 bảng — SQLite WAL & JSON Parity)

1. **Cấu hình & Mặt bằng (2):** `settings`, `tables` (`qr_token_version`).
2. **Thực đơn, Khu bếp & ATTP (4):** `menu_items` (`allergens`, `station_id`), `modifier_overrides`, `dish_recipes`, `kitchen_stations`.
3. **Vận hành & Nhóm QR (5):** `reservations`, `orders`, `order_items` (`source`, `allergens`, `status`, `guest_session_id`, `guest_label`), `service_alerts`, `table_guest_sessions` *(ephemeral)*.
4. **Tài chính, Ca làm, Két tiền & VietQR (7):** `invoices`, `invoice_items`, `invoice_adjustments`, `shifts`, `cash_movements`, `drawer_events`, `qr_payments`.
5. **Kho nguyên liệu (2):** `ingredients`, `inventory_logs`.
6. **Nhân sự, Phân quyền, CRM & KM (4):** `staff` (`owner` CHECK + `custom_permissions_json`), **`role_permissions`** (`role` PK, `permissions_json`, `updated_at`, `updated_by_name`), `customers`, `promotions`.
7. **Bảo mật, Phiên & Chấm công (3):** `staff_sessions`, `attendance_logs`, `audit_logs` *(append-only SQLite triggers)*.
