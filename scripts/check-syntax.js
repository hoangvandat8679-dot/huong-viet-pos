#!/usr/bin/env node
'use strict';

/* ==========================================================================
   Hương Việt — Fast Syntax, Safety & Structural Integrity Check
   Runs: node scripts/check-syntax.js (npm run check)
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

function walk(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(abs, exts, out);
    } else if (exts.includes(path.extname(entry.name).toLowerCase())) {
      out.push(abs);
    }
  }
  return out;
}

const errors = [];

// 1. node --check on server.js and every JS file in src/server/ + src/shared/ + src/web/
const jsFiles = [
  path.join(ROOT, 'server.js'),
  ...walk(path.join(ROOT, 'src', 'server'), ['.js']),
  ...walk(path.join(ROOT, 'src', 'shared'), ['.js']),
  ...walk(path.join(ROOT, 'src', 'web'), ['.js']),
];
for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    errors.push(`JS syntax error in ${path.relative(ROOT, file)}: ${err.stderr?.toString() || err.message}`);
  }
}

// 2. Verify single <script src="app.js"> in storefront index.html
const storefrontHtmlPath = path.join(ROOT, 'src', 'web', 'storefront', 'index.html');
if (!fs.existsSync(storefrontHtmlPath)) {
  errors.push('Missing src/web/storefront/index.html');
} else {
  const html = fs.readFileSync(storefrontHtmlPath, 'utf8');
  const scriptSrcs = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)].map((m) => m[1]);
  if (scriptSrcs.length !== 1 || scriptSrcs[0] !== 'app.js') {
    errors.push(`Storefront index.html must have single <script src="app.js">, found: ${JSON.stringify(scriptSrcs)}`);
  }
}

// 3. Verify 0 <button type="submit"> / <input type="submit"> across all HTML files in src/web/
const htmlFiles = walk(path.join(ROOT, 'src', 'web'), ['.html']);
for (const file of htmlFiles) {
  const html = fs.readFileSync(file, 'utf8');
  const submits = html.match(/<(?:button|input)\b[^>]*\btype=["']submit["']/gi) || [];
  if (submits.length > 0) {
    errors.push(`Found ${submits.length} submit control(s) (<button|input type="submit">) in ${path.relative(ROOT, file)}`);
  }
}

// 4. Verify balanced braces in CSS files
const cssFiles = walk(path.join(ROOT, 'src', 'web'), ['.css']);
for (const file of cssFiles) {
  const css = fs.readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(["'])(?:\\.|(?!\1).)*\1/g, '');
  let open = 0;
  let close = 0;
  for (let i = 0; i < css.length; i++) {
    if (css[i] === '{') open++;
    else if (css[i] === '}') close++;
  }
  if (open !== close) {
    errors.push(`Unbalanced CSS braces in ${path.relative(ROOT, file)}: {=${open} vs }=${close}`);
  }
}

// 5. Verify key directories and required files exist
const requiredFiles = [
  'server.js',
  'package.json',
  'build.py',
  'src/server/api.js',
  'src/server/db.js',
  'src/server/ws.js',
  'src/server/qr.js',
  'src/server/qr-crypto.js',
  'src/server/ai-translator.js',
  'src/server/xlsx.js',
  'src/server/modifiers.js',
  'src/shared/i18n-pack.js',
  'src/web/shared/ops.css',
  'src/web/shared/client.js',
  'src/web/shared/i18n.js',
  'src/web/shared/qr-scanner.js',
  'src/web/storefront/index.html',
  'src/web/clock/clock.html',
  'src/web/kitchen/kitchen.html',
  'src/web/hall/hall.html',
  'src/web/pos/pos.html',
  'src/web/admin/admin.html',
  'tests/vendor/jsqr.js',
  'public/images/pho_bo.webp',
  'public/images/lantern_night.webp',
];
for (const rel of requiredFiles) {
  if (!fs.existsSync(path.join(ROOT, rel))) {
    errors.push(`Missing required file: ${rel}`);
  }
}

if (errors.length > 0) {
  console.error(`[check-syntax] FAILED (${errors.length} issue(s)):`);
  for (const e of errors) console.error('  -', e);
  process.exit(1);
}

console.log(
  `[check-syntax] PASS — ${jsFiles.length} JS checked, ${htmlFiles.length} HTML (0 submit buttons, single storefront app.js), ${cssFiles.length} CSS balanced, ${requiredFiles.length} required files present.`
);
