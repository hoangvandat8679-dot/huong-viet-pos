#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const { performance } = require('node:perf_hooks');

const helpers = require('./helpers.js');

const os = require('node:os');
const TESTS_DIR = __dirname;
const MON_VIET_DIR = path.resolve(TESTS_DIR, '..');
const SERVER_ENTRY = path.join(MON_VIET_DIR, 'server.js');
const SCRATCH_BASE = process.env.HV_TEST_TMP || path.join(os.tmpdir(), 'huong-viet-e2e');
const RESERVED_LIVE_PORT = 8080;

/**
 * Regex-, template-${...}-, and string-literal-aware JavaScript comment stripper for AST/source auditing.
 * Preserves URLs ("http://..."), regex literals (including after control `)` and block `}`), dot-property
 * divisions (`stats.in / total`), and nested `${...}` template expressions while stripping // and /* ... *\/.
 */
function stripJsComments(code) {
  const src = String(code || '');
  let out = '';
  let i = 0;
  // States: 'code' | 'squote' | 'dquote' | 'template' | 'regex' | 'regex_class' | 'line_comment' | 'block_comment'
  let state = 'code';
  let prevToken = '';
  let prevPrevToken = '';
  let prevNonWs = '';
  let canStartRegexAfterClose = false;
  const templateBraceStack = [];
  const parenStack = [];
  const braceStack = [];

  const REGEX_PRECEDING_KEYWORDS = new Set([
    'return',
    'throw',
    'case',
    'typeof',
    'void',
    'delete',
    'in',
    'of',
    'instanceof',
    'await',
    'yield',
    'new',
    'else',
    'do',
  ]);
  const REGEX_PRECEDING_CHARS = new Set([
    '',
    '(',
    '[',
    '{',
    ',',
    ';',
    ':',
    '=',
    '!',
    '?',
    '&',
    '|',
    '^',
    '~',
    '+',
    '-',
    '*',
    '%',
    '<',
    '>',
  ]);
  const CONTROL_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with', 'catch']);
  const EXPR_BRACE_CHARS = new Set(['=', '(', '[', ',', ':', '?', '!']);
  const EXPR_BRACE_KEYWORDS = new Set([
    'return',
    'throw',
    'yield',
    'case',
    'in',
    'of',
    'typeof',
    'void',
    'delete',
    'await',
  ]);

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];

    if (state === 'code') {
      if (ch === '/' && next === '/') {
        state = 'line_comment';
        out += '  ';
        i += 2;
        continue;
      }
      if (ch === '/' && next === '*') {
        state = 'block_comment';
        out += '  ';
        i += 2;
        continue;
      }
      if (ch === '/') {
        const canStartRegex =
          canStartRegexAfterClose ||
          REGEX_PRECEDING_CHARS.has(prevNonWs) ||
          (prevToken && REGEX_PRECEDING_KEYWORDS.has(prevToken));
        if (canStartRegex) {
          state = 'regex';
          out += ch;
          prevNonWs = '/';
          prevPrevToken = '';
          prevToken = '';
          canStartRegexAfterClose = false;
          i += 1;
          continue;
        }
      }
      if (ch === "'") {
        state = 'squote';
        out += ch;
        prevNonWs = "'";
        prevPrevToken = '';
        prevToken = '';
        canStartRegexAfterClose = false;
        i += 1;
        continue;
      }
      if (ch === '"') {
        state = 'dquote';
        out += ch;
        prevNonWs = '"';
        prevPrevToken = '';
        prevToken = '';
        canStartRegexAfterClose = false;
        i += 1;
        continue;
      }
      if (ch === '`') {
        state = 'template';
        out += ch;
        prevNonWs = '`';
        prevPrevToken = '';
        prevToken = '';
        canStartRegexAfterClose = false;
        i += 1;
        continue;
      }
      if (ch === '(') {
        const isControl =
          CONTROL_PAREN_KEYWORDS.has(prevToken) ||
          (prevToken === 'await' && prevPrevToken === 'for');
        parenStack.push({ isControl });
        out += ch;
        prevNonWs = '(';
        prevPrevToken = '';
        prevToken = '';
        canStartRegexAfterClose = false;
        i += 1;
        continue;
      }
      if (ch === ')') {
        const top = parenStack.pop();
        out += ch;
        prevNonWs = ')';
        prevPrevToken = '';
        prevToken = '';
        canStartRegexAfterClose = Boolean(top && top.isControl);
        i += 1;
        continue;
      }
      if (ch === '{') {
        if (templateBraceStack.length > 0) {
          templateBraceStack[templateBraceStack.length - 1] += 1;
        }
        const isExprBrace =
          EXPR_BRACE_CHARS.has(prevNonWs) ||
          Boolean(prevToken && EXPR_BRACE_KEYWORDS.has(prevToken));
        braceStack.push({ isBlock: !isExprBrace });
        out += ch;
        prevNonWs = '{';
        prevPrevToken = '';
        prevToken = '';
        canStartRegexAfterClose = false;
        i += 1;
        continue;
      }
      if (ch === '}') {
        if (
          templateBraceStack.length > 0 &&
          templateBraceStack[templateBraceStack.length - 1] === 0
        ) {
          templateBraceStack.pop();
          state = 'template';
          out += ch;
          prevNonWs = '}';
          prevPrevToken = '';
          prevToken = '';
          canStartRegexAfterClose = false;
          i += 1;
          continue;
        }
        if (templateBraceStack.length > 0) {
          templateBraceStack[templateBraceStack.length - 1] -= 1;
        }
        const top = braceStack.pop();
        out += ch;
        prevNonWs = '}';
        prevPrevToken = '';
        prevToken = '';
        canStartRegexAfterClose = Boolean(top && top.isBlock);
        i += 1;
        continue;
      }
      if (/[A-Za-z0-9_$]/.test(ch)) {
        let j = i + 1;
        while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j += 1;
        const word = src.slice(i, j);
        out += word;
        const isPropAccess = prevNonWs === '.';
        prevPrevToken = isPropAccess ? '' : prevToken;
        prevToken = isPropAccess ? '' : word;
        prevNonWs = word[word.length - 1];
        canStartRegexAfterClose = false;
        i = j;
        continue;
      }
      if ((ch === '+' || ch === '-') && next === ch && /[A-Za-z0-9_$)\]]/.test(prevNonWs)) {
        out += ch + next;
        prevNonWs = '_postinc_';
        prevPrevToken = '';
        prevToken = '';
        canStartRegexAfterClose = false;
        i += 2;
        continue;
      }
      if (!/\s/.test(ch)) {
        prevNonWs = ch;
        prevPrevToken = '';
        prevToken = '';
        canStartRegexAfterClose = false;
      }
      out += ch;
      i += 1;
    } else if (state === 'regex') {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '[') {
        state = 'regex_class';
      } else if (ch === '/' || ch === '\n') {
        state = 'code';
        prevNonWs = '/';
        prevPrevToken = '';
        prevToken = '';
        canStartRegexAfterClose = false;
      }
      i += 1;
    } else if (state === 'regex_class') {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === ']') {
        state = 'regex';
      } else if (ch === '\n') {
        state = 'code';
      }
      i += 1;
    } else if (state === 'line_comment') {
      if (ch === '\n') {
        state = 'code';
        out += '\n';
      }
      i += 1;
    } else if (state === 'block_comment') {
      if (ch === '*' && next === '/') {
        state = 'code';
        out += '  ';
        i += 2;
      } else {
        if (ch === '\n') out += '\n';
        i += 1;
      }
    } else if (state === 'squote') {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === "'") {
        state = 'code';
        prevNonWs = "'";
      }
      i += 1;
    } else if (state === 'dquote') {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') {
        state = 'code';
        prevNonWs = '"';
      }
      i += 1;
    } else if (state === 'template') {
      if (ch === '\\' && next !== undefined) {
        out += ch + next;
        i += 2;
        continue;
      }
      if (ch === '$' && next === '{') {
        out += '${';
        templateBraceStack.push(0);
        state = 'code';
        prevNonWs = '{';
        prevPrevToken = '';
        prevToken = '';
        canStartRegexAfterClose = false;
        i += 2;
        continue;
      }
      out += ch;
      if (ch === '`') {
        state = 'code';
        prevNonWs = '`';
        prevPrevToken = '';
        prevToken = '';
        canStartRegexAfterClose = false;
      }
      i += 1;
    }
  }
  return out;
}

function parseCliArgs(argv) {
  let tierArg = 'all';
  let filter = null;
  let auditSuite = false;

  for (const arg of argv) {
    if (arg === '--audit-suite') {
      auditSuite = true;
    } else if (arg.startsWith('--tier=')) {
      tierArg = arg.slice('--tier='.length).trim();
    } else if (arg.startsWith('--filter=')) {
      filter = arg.slice('--filter='.length);
      if (!filter) {
        throw new Error('Invalid empty --filter= value');
      }
    } else {
      throw new Error(
        `Unknown CLI flag '${arg}'. Supported flags: --tier=1|2|3|4|5|6|7|8|9|all --filter=<substr> --audit-suite`
      );
    }
  }

  let selectedTiers;
  if (tierArg === 'all') {
    selectedTiers = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  } else {
    const parts = tierArg.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) {
      throw new Error(`Invalid --tier='${tierArg}'. Expected 1, 2, 3, 4, 5, 6, 7, 8, 9, or all.`);
    }
    selectedTiers = [];
    for (const p of parts) {
      if (!['1', '2', '3', '4', '5', '6', '7', '8', '9'].includes(p)) {
        throw new Error(`Invalid --tier='${tierArg}'. Expected 1, 2, 3, 4, 5, 6, 7, 8, 9, or all.`);
      }
      const num = Number(p);
      if (!selectedTiers.includes(num)) selectedTiers.push(num);
    }
  }

  return { selectedTiers, filter, auditSuite };
}

function loadTierModules() {
  const modules = [
    { tier: 1, file: 'tier1.js', mod: require('./tier1.js') },
    { tier: 2, file: 'tier2.js', mod: require('./tier2.js') },
    { tier: 3, file: 'tier3.js', mod: require('./tier3.js') },
    { tier: 4, file: 'tier4.js', mod: require('./tier4.js') },
    { tier: 5, file: 'tier5-security.js', mod: require('./tier5-security.js') },
    { tier: 6, file: 'tier6-pos-netsec.js', mod: require('./tier6-pos-netsec.js') },
    { tier: 7, file: 'tier7-stations-voice-pay.js', mod: require('./tier7-stations-voice-pay.js') },
    { tier: 8, file: 'tier8-owner-rbac.js', mod: require('./tier8-owner-rbac.js') },
    { tier: 9, file: 'tier9-redteam-resilience.js', mod: require('./tier9-redteam-resilience.js') },
  ];

  return modules.map(({ tier, file, mod }) => {
    const tests = Array.isArray(mod) ? mod : Array.isArray(mod?.tests) ? mod.tests : null;
    if (!tests) {
      throw new Error(`${file} must export { tier, name, tests: [...] } or an array of tests`);
    }
    const name = mod?.name || `Tier ${tier}`;
    return { tier, file, name, tests };
  });
}

async function runAuditSuite() {
  console.log('=== Hương Việt E2E Suite Self-Audit (--audit-suite) ===');

  // Gate 1: Syntax & Hygiene Check across all owned JS modules
  const jsFiles = [
    'run-e2e.js',
    'helpers.js',
    'tier1.js',
    'tier2.js',
    'tier3.js',
    'tier4.js',
    'tier5-security.js',
    'tier6-pos-netsec.js',
    'tier7-stations-voice-pay.js',
    'tier8-owner-rbac.js',
    'tier9-redteam-resilience.js',
    path.join('vendor', 'jsqr.js'),
  ];

  const forbiddenTmpPrefix = '/' + 'tmp/';
  const forbiddenTmpExact = "'" + '/' + 'tmp' + "'";
  const forbiddenTmpExactD = '"' + '/' + 'tmp' + '"';
  const forbiddenAgents = '.' + 'agents/';

  for (const rel of jsFiles) {
    const abs = path.join(TESTS_DIR, rel);
    assert.ok(fs.existsSync(abs), `Missing required test file: ${abs}`);
    const raw = fs.readFileSync(abs, 'utf8');
    new vm.Script(raw, { filename: abs });

    if (!rel.startsWith('vendor')) {
      const stripped = stripJsComments(raw);
      assert.ok(
        !stripped.includes(forbiddenTmpPrefix) &&
          !stripped.includes(forbiddenTmpExact) &&
          !stripped.includes(forbiddenTmpExactD),
        `Hygiene violation in ${rel}: contains forbidden system temp path reference`
      );
      assert.ok(
        !stripped.includes(forbiddenAgents),
        `Hygiene violation in ${rel}: contains forbidden agent metadata directory reference`
      );
    }
  }
  console.log(`[PASS] Gate 1 — Syntax & disk-hygiene check across ${jsFiles.length} JS modules`);

  // Gate 2: Thresholds & Feature Distribution (F1..F12)
  const tierMods = loadTierModules();
  const seenIds = new Set();
  const tierCounts = {};
  let totalTests = 0;

  for (const tm of tierMods) {
    tierCounts[tm.tier] = tm.tests.length;
    totalTests += tm.tests.length;

    for (const t of tm.tests) {
      assert.ok(
        typeof t.id === 'string' && /^T[1-9]-[A-Z0-9-]+$/.test(t.id),
        `Invalid test ID '${t.id}' in ${tm.file}`
      );
      assert.ok(!seenIds.has(t.id), `Duplicate test ID '${t.id}' across test suite`);
      seenIds.add(t.id);
      assert.strictEqual(t.tier, tm.tier, `Test ${t.id} tier mismatch: expected ${tm.tier}, got ${t.tier}`);
      const title = t.name || t.title;
      assert.ok(typeof title === 'string' && title.trim().length >= 8, `Test ${t.id} missing descriptive name`);
      assert.strictEqual(typeof t.fn, 'function', `Test ${t.id} missing async fn(ctx)`);
      assert.ok(
        helpers.ALL_FEATURES.includes(t.feature),
        `Test ${t.id} has invalid primary feature '${t.feature}'`
      );
      assert.ok(
        Array.isArray(t.features) && t.features.length >= 1,
        `Test ${t.id} must declare non-empty features array`
      );
      for (const f of t.features) {
        assert.ok(
          helpers.ALL_FEATURES.includes(f),
          `Test ${t.id} references unknown feature '${f}' in features array`
        );
      }
      if (tm.tier === 3 || tm.tier === 4) {
        assert.ok(
          new Set(t.features).size >= 2,
          `Tier ${tm.tier} test ${t.id} must cover >= 2 distinct features, got [${t.features.join(', ')}]`
        );
      }
    }
  }

  assert.ok(tierCounts[1] >= 60, `Tier 1 requires >= 60 tests, found ${tierCounts[1]}`);
  assert.ok(tierCounts[2] >= 60, `Tier 2 requires >= 60 tests, found ${tierCounts[2]}`);
  assert.ok(tierCounts[3] >= 12, `Tier 3 requires >= 12 tests, found ${tierCounts[3]}`);
  assert.ok(tierCounts[4] >= 6, `Tier 4 requires >= 6 scenarios, found ${tierCounts[4]}`);
  assert.ok(tierCounts[5] >= 10, `Tier 5 requires >= 10 security tests, found ${tierCounts[5]}`);
  assert.ok(tierCounts[6] >= 6, `Tier 6 requires >= 6 POS/netsec tests, found ${tierCounts[6]}`);
  assert.ok(tierCounts[7] >= 6, `Tier 7 requires >= 6 stations/voice/pay tests, found ${tierCounts[7]}`);
  assert.ok(tierCounts[8] >= 5, `Tier 8 requires >= 5 owner/RBAC tests, found ${tierCounts[8]}`);
  assert.ok(tierCounts[9] >= 20, `Tier 9 requires >= 20 red-team/resilience tests, found ${tierCounts[9]}`);
  assert.ok(totalTests >= 185, `Suite requires >= 185 total tests, found ${totalTests}`);

  const t1ByFeature = {};
  const t2ByFeature = {};
  for (const f of helpers.ALL_FEATURES) {
    t1ByFeature[f] = tierMods[0].tests.filter((t) => t.feature === f).length;
    t2ByFeature[f] = tierMods[1].tests.filter((t) => t.feature === f).length;
    assert.ok(
      t1ByFeature[f] >= 5,
      `Tier 1 feature ${f} requires >= 5 tests, found ${t1ByFeature[f]}`
    );
    assert.ok(
      t2ByFeature[f] >= 5,
      `Tier 2 feature ${f} requires >= 5 tests, found ${t2ByFeature[f]}`
    );
  }
  console.log(
    `[PASS] Gate 2 — Registry thresholds: T1=${tierCounts[1]}, T2=${tierCounts[2]}, T3=${tierCounts[3]}, T4=${tierCounts[4]}, T5=${tierCounts[5]}, T6=${tierCounts[6]}, T7=${tierCounts[7]}, T8=${tierCounts[8]}, T9=${tierCounts[9]}, Total=${totalTests} (>= 185)`
  );
  console.log(`       Tier 1 per-feature: ${JSON.stringify(t1ByFeature)}`);
  console.log(`       Tier 2 per-feature: ${JSON.stringify(t2ByFeature)}`);

  // Gate 3: Static Function Body / AST Anti-Placeholder Gate
  const ioPatterns = [
    'ctx.request',
    'apiRequest',
    'ctx.connectWs',
    'createWsClient',
    'ctx.newPage',
    'ctx.getBrowser',
    'openMonitoredPage',
    'page.goto',
    'ctx.restartServer',
    'ctx.resetServer',
    'net.createConnection',
    'http.request',
    'verifyXlsxFile',
    'verifyXlsxBuffer',
    'decodeQrFromMatrix',
    'decodeQrFromCard',
    'decodeQrFromPngFile',
    'decodeQrFromSvgString',
  ];
  const assertPatterns = [
    'assert.',
    'assert(',
    'assert2xxOk(',
    'assertJsonOk(',
    'assertError(',
    'assertClean(',
    'verifyXlsxFile(',
    'verifyXlsxBuffer(',
  ];
  const tautologyRegexes = [
    /\bassert(?:\.ok)?\s*\(\s*true\s*\)/,
    /\bassert\.(?:strictEqual|equal)\s*\(\s*(['"`]?)(\w+)\1\s*,\s*\1\2\1\s*\)/,
  ];

  for (const tm of tierMods) {
    for (const t of tm.tests) {
      const stripped = stripJsComments(t.fn.toString());
      const compact = stripped.replace(/\s+/g, '');
      assert.ok(
        compact.length >= 100,
        `Anti-placeholder failure on ${t.id}: function body too short (${compact.length} chars)`
      );
      for (const rx of tautologyRegexes) {
        assert.ok(!rx.test(stripped), `Anti-placeholder failure on ${t.id}: tautological assertion matched ${rx}`);
      }
      assert.ok(
        ioPatterns.some((p) => stripped.includes(p)),
        `Anti-placeholder failure on ${t.id}: no real I/O call detected`
      );
      assert.ok(
        assertPatterns.some((p) => stripped.includes(p)),
        `Anti-placeholder failure on ${t.id}: no real assertion call detected`
      );
      if (tm.tier === 4) {
        assert.ok(
          (stripped.includes('ctx.newPage') || stripped.includes('openMonitoredPage')) &&
            stripped.includes('.goto('),
          `Tier 4 browser requirement failure on ${t.id}: must open monitored Puppeteer page(s) and navigate with .goto()`
        );
      }
    }
  }
  console.log(`[PASS] Gate 3 — Comment-stripped anti-placeholder & real I/O/assertion check across ${totalTests} tests`);

  // Gate 4: Live vendored jsQR Self-Test
  assert.strictEqual(typeof helpers.jsQR, 'function', 'tests/vendor/jsqr.js must export a function');
  const v3FixtureB64 =
    '/gPL/Be1EG6/aLt1gOXbpwcuwQwhB/qqr+AZYACCsc51iy/llbPwYCgpBQYsQGC2+IteiOWYhAQnZY8gXCXpfZf4mlZDCHhlC2g0+4BJnGP4RGuQQWEQuj+fjdL8SG6PfrUE4kdf7O5GAA==';
  const v3Matrix = helpers.unpackBitMatrixBase64(v3FixtureB64, 29);
  const decodedQr = helpers.decodeQrFromMatrix(v3Matrix);
  assert.strictEqual(
    decodedQr.data,
    'http://192.168.0.2:8080/order?ban=25',
    `jsQR self-test decoded unexpected payload: ${decodedQr.data}`
  );
  assert.strictEqual(decodedQr.version, 3, 'Expected ISO/IEC 18004 Version 3');

  const blankRgba = new Uint8ClampedArray(80 * 80 * 4);
  blankRgba.fill(255);
  assert.strictEqual(helpers.jsQR(blankRgba, 80, 80), null, 'jsQR must return null on blank white buffer');
  console.log('[PASS] Gate 4 — Live vendored jsQR pixel decode & negative blank-buffer self-test');

  // Gate 5: Live .xlsx ECMA-376 Positive & Negative Verifier Self-Tests
  const auditScratch = path.join(
    SCRATCH_BASE,
    `e2e_audit_${process.pid}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
  );
  fs.mkdirSync(auditScratch, { recursive: true });
  try {
    const validBuf = helpers.buildMinimalValidXlsxBuffer({ includeFourthSheet: true });
    const report = helpers.verifyXlsxBuffer(validBuf, auditScratch, 'valid-self-test.xlsx');
    assert.deepStrictEqual(report.sheets, helpers.EXPECTED_XLSX_SHEETS);
    assert.strictEqual(report.invoiceRowCount, 2);
    assert.strictEqual(
      report.invoiceGrandSum,
      310000,
      `Expected footer-excluded sum 310000, got ${report.invoiceGrandSum}`
    );
    assert.ok(
      report.allStrings.includes('Khách <VIP> & "ít ớt"'),
      'Expected XML-escaped special characters to round-trip intact'
    );
    assert.ok(
      report.allStrings.includes('Phở bò tái'),
      'Expected UTF-8 Vietnamese diacritics to round-trip intact'
    );

    const missingSheetBuf = helpers.buildMinimalValidXlsxBuffer({ includeFourthSheet: false });
    let threwMissing = false;
    try {
      helpers.verifyXlsxBuffer(missingSheetBuf, auditScratch, 'missing-sheet.xlsx');
    } catch {
      threwMissing = true;
    }
    assert.ok(threwMissing, 'verifyXlsxFile must reject workbooks missing required 4th sheet');

    let threwCorrupt = false;
    try {
      helpers.verifyXlsxBuffer(Buffer.from('PK\x03\x04corrupt-truncated-bytes'), auditScratch, 'corrupt.xlsx');
    } catch {
      threwCorrupt = true;
    }
    assert.ok(threwCorrupt, 'verifyXlsxFile must reject corrupt/truncated ZIP archives');
  } finally {
    fs.rmSync(auditScratch, { recursive: true, force: true });
  }
  console.log('[PASS] Gate 5 — Live .xlsx ECMA-376 unzip -t + ElementTree positive & negative self-tests');
  console.log('=== AUDIT RESULT: PASS ===');
}

function allocateFreePort() {
  return new Promise((resolve, reject) => {
    const tryListen = () => {
      const srv = net.createServer();
      srv.unref();
      srv.on('error', reject);
      srv.listen(0, '0.0.0.0', () => {
        const { port } = srv.address();
        srv.close((err) => {
          if (err) return reject(err);
          if (port === RESERVED_LIVE_PORT) return tryListen();
          resolve(port);
        });
      });
    };
    tryListen();
  });
}

function removeDbFiles(dbFile) {
  for (const suffix of ['', '-wal', '-shm', '-journal', '.json']) {
    const p = dbFile + suffix;
    if (fs.existsSync(p)) {
      fs.rmSync(p, { force: true });
    }
  }
}

async function spawnIsolatedServer(port, dbPath) {
  if (Number(port) === RESERVED_LIVE_PORT) {
    throw new Error(`Refusing to bind reserved live port ${RESERVED_LIVE_PORT}`);
  }
  const child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: MON_VIET_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      HV_DB_PATH: dbPath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdoutTail = '';
  let stderrTail = '';
  child.stdout.on('data', (chunk) => {
    stdoutTail = (stdoutTail + chunk.toString('utf8')).slice(-8192);
  });
  child.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-8192);
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 10000;
  let lastErr = null;

  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `server.js exited prematurely (code=${child.exitCode}, signal=${child.signalCode}, PORT=${port}, HV_DB_PATH=${dbPath})\nSTDERR:\n${stderrTail}\nSTDOUT:\n${stdoutTail}`
      );
    }
    try {
      const res = await helpers.apiRequest(baseUrl, 'GET', '/api/bootstrap', undefined, {}, { timeoutMs: 1200 });
      if (res.status === 200 && res.json && res.json.ok === true) {
        return { child, port, baseUrl, wsUrl: `ws://127.0.0.1:${port}/ws`, getLogs: () => ({ stdoutTail, stderrTail }) };
      }
      lastErr = new Error(`Bootstrap returned HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await helpers.sleep(30);
  }

  try {
    child.kill('SIGKILL');
  } catch {}
  throw new Error(
    `Timed out waiting for isolated server.js on ${baseUrl} (${lastErr ? lastErr.message : 'unknown'})\nSTDERR:\n${stderrTail}\nSTDOUT:\n${stdoutTail}`
  );
}

async function stopServer(srvHandle) {
  if (!srvHandle || !srvHandle.child) return;
  const { child } = srvHandle;
  if (child.exitCode !== null || child.signalCode !== null) return;

  await new Promise((resolve) => {
    const killTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
    }, 1500);
    child.once('exit', () => {
      clearTimeout(killTimer);
      resolve();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(killTimer);
      resolve();
    }
  });
}

function runWithTimeout(promise, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Test ${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function runLiveSuite({ selectedTiers, filter }) {
  const tierMods = loadTierModules().filter((tm) => selectedTiers.includes(tm.tier));
  const runnableTiers = tierMods
    .map((tm) => ({
      ...tm,
      tests: filter
        ? tm.tests.filter(
            (t) =>
              t.id.toLowerCase().includes(filter.toLowerCase()) ||
              String(t.name || t.title || '').toLowerCase().includes(filter.toLowerCase())
          )
        : tm.tests,
    }))
    .filter((tm) => tm.tests.length > 0);

  const totalSelected = runnableTiers.reduce((acc, tm) => acc + tm.tests.length, 0);
  if (totalSelected === 0) {
    throw new Error(
      `Zero tests matched selection (tiers=[${selectedTiers.join(',')}], filter=${filter || 'none'})`
    );
  }

  if (!fs.existsSync(SERVER_ENTRY)) {
    throw new Error(
      `[FATAL] ${SERVER_ENTRY} not found (Milestone M1 backend server has not been deployed yet).`
    );
  }

  const runId = `e2e_${process.pid}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const scratchDir = path.join(SCRATCH_BASE, runId);
  const seedDbPath = path.join(scratchDir, 'seed.db');
  const goldenDbPath = path.join(scratchDir, 'golden.db');
  const activeDbPath = path.join(scratchDir, 'huong-viet.db');
  const downloadsRoot = path.join(scratchDir, 'downloads');

  fs.mkdirSync(downloadsRoot, { recursive: true });

  let activeServer = null;
  let sharedBrowserHandle = null;
  let cleanedUp = false;

  const emergencyCleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (activeServer && activeServer.child && activeServer.child.exitCode === null) {
      try {
        activeServer.child.kill('SIGKILL');
      } catch {}
    }
    if (sharedBrowserHandle && sharedBrowserHandle.browser) {
      try {
        const proc = sharedBrowserHandle.browser.process();
        if (proc) proc.kill('SIGKILL');
      } catch {}
    }
    try {
      fs.rmSync(scratchDir, { recursive: true, force: true });
    } catch {}
  };

  const onSigInt = () => {
    emergencyCleanup();
    process.exit(1);
  };
  const onSigTerm = () => {
    emergencyCleanup();
    process.exit(1);
  };

  process.once('SIGINT', onSigInt);
  process.once('SIGTERM', onSigTerm);

  const results = [];
  const suiteStarted = performance.now();

  try {
    // 1. Build checkpointed golden.db snapshot once for ultra-fast (~90ms) zero-pollution resets
    const seedPort = await allocateFreePort();
    const seedSrv = await spawnIsolatedServer(seedPort, seedDbPath);
    await stopServer(seedSrv);

    if (fs.existsSync(seedDbPath)) {
      const { DatabaseSync } = require('node:sqlite');
      const ckDb = new DatabaseSync(seedDbPath);
      ckDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      ckDb.close();
      fs.copyFileSync(seedDbPath, goldenDbPath);
    }
    if (fs.existsSync(seedDbPath + '.json')) {
      fs.copyFileSync(seedDbPath + '.json', goldenDbPath + '.json');
    }
    removeDbFiles(seedDbPath);

    let managerSession = null;

    async function refreshManagerSession(srv) {
      managerSession = await helpers.loginAs(srv.baseUrl, 'NV01', '123456');
      return managerSession;
    }

    async function resetToGoldenServer(preferredPort = null) {
      await stopServer(activeServer);
      activeServer = null;
      managerSession = null;
      removeDbFiles(activeDbPath);
      if (fs.existsSync(goldenDbPath)) {
        fs.copyFileSync(goldenDbPath, activeDbPath);
      }
      if (fs.existsSync(goldenDbPath + '.json')) {
        fs.copyFileSync(goldenDbPath + '.json', activeDbPath + '.json');
      }
      const nextPort = preferredPort || (await allocateFreePort());
      activeServer = await spawnIsolatedServer(nextPort, activeDbPath);
      await refreshManagerSession(activeServer);
      return activeServer;
    }

    async function getSharedBrowser() {
      if (!sharedBrowserHandle) {
        sharedBrowserHandle = await helpers.launchTestBrowser(downloadsRoot);
      }
      return sharedBrowserHandle.browser;
    }

    let serverDirty = true;

    for (const tm of runnableTiers) {
      console.log(`\n=== Tier ${tm.tier}: ${tm.name} (${tm.tests.length} tests) ===`);
      serverDirty = true;

      for (const t of tm.tests) {
        if (
          !activeServer ||
          activeServer.child.exitCode !== null ||
          activeServer.child.signalCode !== null ||
          serverDirty
        ) {
          await resetToGoldenServer();
          serverDirty = false;
        }

        const testDownloadDir = path.join(
          downloadsRoot,
          t.id.replace(/[^a-zA-Z0-9_-]/g, '_')
        );
        fs.mkdirSync(testDownloadDir, { recursive: true });

        const openedWs = [];
        const openedPages = [];
        const openedContexts = [];
        const autoAuth = ![5, 6, 7, 8, 9].includes(tm.tier);

        const hasHeader = (hdrs, name) =>
          hdrs && Object.keys(hdrs).some((k) => k.toLowerCase() === name.toLowerCase());

        const ctx = {
          get port() {
            return activeServer.port;
          },
          get baseUrl() {
            return activeServer.baseUrl;
          },
          get wsUrl() {
            return activeServer.wsUrl;
          },
          get managerSession() {
            return managerSession;
          },
          dbPath: activeDbPath,
          scratchDir,
          downloadDir: testDownloadDir,
          request(method, pathStr, body, headers = {}, opts = {}) {
            const reqHeaders = { ...(headers || {}) };
            if (autoAuth && !opts.anonymous && managerSession && !hasHeader(reqHeaders, 'cookie')) {
              reqHeaders.Cookie = managerSession.cookieHeader;
            }
            return helpers.apiRequest(activeServer.baseUrl, method, pathStr, body, reqHeaders, opts);
          },
          async connectWs(opts = {}) {
            const wsHeaders = { ...(opts.headers || {}) };
            if (autoAuth && !opts.anonymous && managerSession && !hasHeader(wsHeaders, 'cookie')) {
              wsHeaders.Cookie = managerSession.cookieHeader;
            }
            const ws = await helpers.createWsClient(activeServer.wsUrl, { ...opts, headers: wsHeaders });
            openedWs.push(ws);
            return ws;
          },
          async getBrowser() {
            return getSharedBrowser();
          },
          async createBrowserContext() {
            const browser = await getSharedBrowser();
            const bCtx = await browser.createBrowserContext();
            openedContexts.push(bCtx);
            return bCtx;
          },
          async newPage(opts = {}) {
            const target = opts.context || (await getSharedBrowser());
            const handle = await helpers.openMonitoredPage(target, {
              baseOrigin: activeServer.baseUrl,
              downloadDir: opts.downloadDir || testDownloadDir,
              ...opts,
            });
            if (autoAuth && !opts.anonymous && managerSession) {
              await handle.page.setCookie({
                name: managerSession.cookieName,
                value: managerSession.token,
                url: activeServer.baseUrl,
                httpOnly: true,
                sameSite: 'Lax',
              });
            }
            openedPages.push(handle.page);
            return handle;
          },
          async resetServer() {
            serverDirty = true;
            await resetToGoldenServer();
            serverDirty = false;
          },
          async restartServer({ preserveDb = true, samePort = true } = {}) {
            const prevPort = activeServer ? activeServer.port : null;
            await stopServer(activeServer);
            activeServer = null;
            managerSession = null;
            if (!preserveDb) {
              removeDbFiles(activeDbPath);
              if (fs.existsSync(goldenDbPath)) {
                fs.copyFileSync(goldenDbPath, activeDbPath);
              }
              if (fs.existsSync(goldenDbPath + '.json')) {
                fs.copyFileSync(goldenDbPath + '.json', activeDbPath + '.json');
              }
            }
            const nextPort = samePort && prevPort ? prevPort : await allocateFreePort();
            activeServer = await spawnIsolatedServer(nextPort, activeDbPath);
            if (autoAuth) {
              await refreshManagerSession(activeServer);
            }
            serverDirty = true;
          },
        };

        const defaultTimeout = tm.tier === 4 ? 120000 : tm.tier === 3 ? 35000 : 20000;
        const timeoutMs = t.timeoutMs || defaultTimeout;
        const testStart = performance.now();
        const title = t.name || t.title;

        try {
          await runWithTimeout(t.fn(ctx), timeoutMs, t.id);
          const elapsed = Math.round(performance.now() - testStart);
          console.log(`  [PASS] ${t.id} (${t.feature}) ${title} [${elapsed}ms]`);
          results.push({ id: t.id, tier: tm.tier, feature: t.feature, ok: true, elapsed });
          if (!t.readOnly) {
            serverDirty = true;
          }
        } catch (err) {
          const elapsed = Math.round(performance.now() - testStart);
          if (err && err.code === 'SKIP_NO_PUPPETEER') {
            const reason = err.message || 'puppeteer-core not installed';
            console.log(`  [SKIP] ${t.id} (${t.feature}) ${title} [${elapsed}ms] — ${reason}`);
            results.push({
              id: t.id,
              tier: tm.tier,
              feature: t.feature,
              ok: false,
              skipped: true,
              elapsed,
              reason,
            });
            if (!t.readOnly) {
              serverDirty = true;
            }
          } else {
            const msg = err && err.stack ? err.stack : String(err);
            console.error(`  [FAIL] ${t.id} (${t.feature}) ${title} [${elapsed}ms]\n    ${msg.split('\n').join('\n    ')}`);
            results.push({
              id: t.id,
              tier: tm.tier,
              feature: t.feature,
              ok: false,
              skipped: false,
              elapsed,
              error: err && err.message ? err.message : String(err),
            });
            serverDirty = true;
          }
        } finally {
          for (const ws of openedWs) {
            await ws.close().catch(() => {});
          }
          for (const pg of openedPages) {
            await pg.close().catch(() => {});
          }
          for (const bCtx of openedContexts) {
            await bCtx.close().catch(() => {});
          }
        }
      }
    }
  } finally {
    process.removeListener('SIGINT', onSigInt);
    process.removeListener('SIGTERM', onSigTerm);
    await stopServer(activeServer).catch(() => {});
    if (sharedBrowserHandle && sharedBrowserHandle.browser) {
      await sharedBrowserHandle.browser.close().catch(() => {});
    }
    cleanedUp = true;
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.ok && !r.skipped).length;
  const skipped = results.filter((r) => r.skipped).length;
  const failed = results.filter((r) => !r.ok && !r.skipped).length;
  const totalMs = Math.round(performance.now() - suiteStarted);

  console.log('\n============================================================');
  console.log(
    `E2E SUMMARY: ${passed}/${results.length} PASSED, ${failed} FAILED, ${skipped} SKIPPED (${totalMs}ms)`
  );
  if (failed > 0) {
    console.error('Failed tests:');
    for (const f of results.filter((r) => !r.ok && !r.skipped)) {
      console.error(`  - ${f.id}: ${f.error}`);
    }
  }
  if (skipped > 0) {
    console.log(`Skipped tests (${skipped}, missing puppeteer-core):`);
    for (const s of results.filter((r) => r.skipped)) {
      console.log(`  - ${s.id}: ${s.reason}`);
    }
  }
  console.log('============================================================');

  if (failed > 0 || results.length === 0) {
    process.exitCode = 1;
  }
}

async function main() {
  let parsed;
  try {
    parsed = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[CLI ERROR] ${err.message}`);
    process.exitCode = 1;
    return;
  }

  try {
    if (parsed.auditSuite) {
      await runAuditSuite();
    } else {
      await runLiveSuite(parsed);
    }
  } catch (err) {
    console.error(err && err.stack ? err.stack : String(err));
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
} else {
  module.exports = { stripJsComments, parseCliArgs };
}
