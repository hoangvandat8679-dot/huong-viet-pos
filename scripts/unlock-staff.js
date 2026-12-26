#!/usr/bin/env node
'use strict';

/* ==========================================================================
   Hương Việt — Emergency Localhost CLI Staff Unlock Utility (BE-030)
   Usage: node scripts/unlock-staff.js <STAFF_CODE> [--db path/to/db] [--reset-pin 123456]
   Resets failed_attempts=0, locked_until=NULL and logs an append-only audit entry.
   ========================================================================== */

const path = require('node:path');
const os = require('node:os');
const { createDatabase, resolveDbPath } = require('../src/server/db');
const { hashPin, isValidPin } = require('../src/server/security');

function parseArgs(argv) {
  const args = argv.slice(2);
  let staffCode = '';
  let dbPath = process.env.HV_DB_PATH || path.join(__dirname, '..', 'data', 'huong-viet.db');
  let resetPin = '';

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--db' && args[i + 1]) {
      dbPath = args[++i];
    } else if (a === '--reset-pin' && args[i + 1]) {
      resetPin = String(args[++i]).trim();
    } else if (!a.startsWith('-') && !staffCode) {
      staffCode = a.trim().toUpperCase();
    }
  }
  return { staffCode, dbPath: resolveDbPath(dbPath), resetPin };
}

function main() {
  const { staffCode, dbPath, resetPin } = parseArgs(process.argv);
  if (!staffCode || !/^[A-Z0-9_-]{2,16}$/.test(staffCode)) {
    console.error('Cách dùng: node scripts/unlock-staff.js <MÃ_NHÂN_VIÊN> [--db <đường_dẫn_db>] [--reset-pin <PIN_4-8_SỐ>]');
    console.error('Ví dụ:     node scripts/unlock-staff.js NV00');
    process.exit(1);
  }
  if (resetPin && !isValidPin(resetPin)) {
    console.error('[unlock-staff] Lỗi: --reset-pin phải gồm 4 đến 8 chữ số ASCII.');
    process.exit(1);
  }

  const db = createDatabase({ dbPath });
  try {
    const target = db.getStaffAuthByCode(staffCode);
    if (!target) {
      console.error(`[unlock-staff] Không tìm thấy tài khoản "${staffCode}" trong ${dbPath}.`);
      process.exit(1);
    }
    const nowIso = new Date().toISOString();
    db.tx(() => {
      db.resetStaffLoginFailures(target.id, nowIso);
      if (resetPin) {
        const { hash, salt } = hashPin(resetPin);
        db.updateStaffPin(target.id, { pin_hash: hash, pin_salt: salt, must_change_pin: 1 }, nowIso);
        db.revokeAllSessionsForStaff(target.id, nowIso);
      }
      db.insertAuditLog(
        {
          actor: `CLI@${os.hostname()}`,
          actor_id: null,
          actor_code: 'CLI',
          actor_name: `Local CLI (${os.hostname()})`,
          actor_role: 'system',
          ip_address: '127.0.0.1',
          action: resetPin ? 'staff.cli_unlock_reset_pin' : 'staff.cli_unlock',
          entity_type: 'staff',
          entity_id: String(target.id),
          detail: resetPin
            ? `Mở khóa & đặt lại PIN khẩn cấp cho ${target.staff_code} · ${target.name} (buộc đổi PIN & thu hồi phiên)`
            : `Mở khóa tạm khẩn cấp cho ${target.staff_code} · ${target.name}`,
        },
        nowIso
      );
    });
    console.log(
      `[unlock-staff] Đã mở khóa thành công ${target.staff_code} · ${target.name}` +
        (resetPin ? ' (đã đặt lại PIN và thu hồi phiên đăng nhập cũ)' : '') +
        ` [${db.engine}: ${dbPath}]`
    );
  } finally {
    db.close();
  }
}

main();
