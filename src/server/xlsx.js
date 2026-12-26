'use strict';

/* ==========================================================================
   Hương Việt — ECMA-376 4-Sheet OpenXML (.xlsx) Revenue Exporter
   Zero external dependencies · Powered by node:zlib (deflateRawSync + crc32)
   Sheets: Tổng hợp Doanh thu | Chi tiết Hóa đơn | Doanh số theo Món | Theo Ngày Tháng Năm
   ========================================================================== */

const zlib = require('node:zlib');
const { sanitizeSpreadsheetCell } = require('./security');

// Pure-JS IEEE 802.3 CRC-32 fallback ONLY if run on an older Node < 22.2 without zlib.crc32
let CRC_TABLE = null;
function crc32Fallback(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      CRC_TABLE[i] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const computeCrc32 =
  typeof zlib.crc32 === 'function'
    ? function (buf) {
        return zlib.crc32(buf) >>> 0;
      }
    : crc32Fallback;

// Strip illegal XML 1.0 control chars [\x00-\x08\x0B\x0C\x0E-\x1F], \uFFFE, \uFFFF, and lone UTF-16 surrogates
const ILLEGAL_XML_CHARS_RE =
  /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

function sanitizeXmlString(val) {
  if (val === null || val === undefined) return '';
  return String(val).replace(ILLEGAL_XML_CHARS_RE, '');
}

function escapeXml(val) {
  return sanitizeXmlString(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeSheetName(name, fallbackIndex) {
  let clean = sanitizeXmlString(name)
    .replace(/[:\\/?*[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^'+|'+$/g, '');
  if (!clean) clean = `Sheet${fallbackIndex}`;
  if (clean.length > 31) clean = clean.slice(0, 31).trim();
  return clean;
}

function colIndexToLetter(colIdx) {
  let n = colIdx + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function toSafeNumber(val) {
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

const STYLES = Object.freeze({
  TEXT: 0,
  TITLE: 1,
  HEADER: 2,
  NUM: 3,
  NUM_HIGHLIGHT: 4,
  PERCENT: 5,
  SUBTITLE: 6,
  LABEL_HIGHLIGHT: 7,
});

function strCell(value, style = STYLES.TEXT) {
  return { type: 's', value: sanitizeXmlString(value), style };
}

function numCell(value, style = STYLES.NUM) {
  return { type: 'n', value: toSafeNumber(value), style };
}

function pctCell(ratioValue, style = STYLES.PERCENT) {
  return { type: 'n', value: toSafeNumber(ratioValue), style };
}

function buildStylesXml() {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<numFmts count="2">' +
    '<numFmt numFmtId="164" formatCode="#,##0"/>' +
    '<numFmt numFmtId="165" formatCode="0.0%"/>' +
    '</numFmts>' +
    '<fonts count="4">' +
    '<font><sz val="11"/><color rgb="FF1F1A16"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="14"/><color rgb="FF1F1A16"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FF2A1A06"/><name val="Calibri"/></font>' +
    '<font><i/><sz val="10"/><color rgb="FF5C534B"/><name val="Calibri"/></font>' +
    '</fonts>' +
    '<fills count="4">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFF0B443"/><bgColor indexed="64"/></patternFill></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFF7F3EB"/><bgColor indexed="64"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="3">' +
    '<border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border>' +
    '<left style="thin"><color rgb="FFD8CFC2"/></left>' +
    '<right style="thin"><color rgb="FFD8CFC2"/></right>' +
    '<top style="thin"><color rgb="FFD8CFC2"/></top>' +
    '<bottom style="thin"><color rgb="FFD8CFC2"/></bottom>' +
    '<diagonal/>' +
    '</border>' +
    '<border>' +
    '<left style="thin"><color rgb="FFD8CFC2"/></left>' +
    '<right style="thin"><color rgb="FFD8CFC2"/></right>' +
    '<top style="thin"><color rgb="FF2A1A06"/></top>' +
    '<bottom style="double"><color rgb="FF2A1A06"/></bottom>' +
    '<diagonal/>' +
    '</border>' +
    '</borders>' +
    '<cellStyleXfs count="1">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>' +
    '</cellStyleXfs>' +
    '<cellXfs count="8">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"><alignment vertical="center"/></xf>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment vertical="center"/></xf>' +
    '<xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>' +
    '<xf numFmtId="164" fontId="2" fillId="3" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>' +
    '<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>' +
    '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment vertical="center"/></xf>' +
    '<xf numFmtId="0" fontId="2" fillId="3" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1"><alignment vertical="center"/></xf>' +
    '</cellXfs>' +
    '<cellStyles count="1">' +
    '<cellStyle name="Normal" xfId="0" builtinId="0"/>' +
    '</cellStyles>' +
    '</styleSheet>'
  );
}

function buildWorksheetXml(sheet) {
  const colWidths = Array.isArray(sheet.columns) ? sheet.columns : [];
  const rows = Array.isArray(sheet.rows) ? sheet.rows : [];

  let colsXml = '';
  if (colWidths.length > 0) {
    colsXml = '<cols>';
    for (let i = 0; i < colWidths.length; i++) {
      const w = Number(colWidths[i]) > 0 ? Number(colWidths[i]) : 14;
      colsXml += `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`;
    }
    colsXml += '</cols>';
  }

  let maxColIdx = Math.max(0, colWidths.length - 1);
  const rowParts = [];

  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const rowNum = rIdx + 1;
    const cells = rows[rIdx];
    if (!Array.isArray(cells) || cells.length === 0) {
      rowParts.push(`<row r="${rowNum}"/>`);
      continue;
    }
    if (cells.length - 1 > maxColIdx) maxColIdx = cells.length - 1;

    const cellParts = [];
    for (let cIdx = 0; cIdx < cells.length; cIdx++) {
      const raw = cells[cIdx];
      if (raw === null || raw === undefined) continue;

      const cell =
        typeof raw === 'object' && ('type' in raw || 'value' in raw)
          ? raw
          : typeof raw === 'number'
          ? numCell(raw)
          : strCell(raw);

      const ref = `${colIndexToLetter(cIdx)}${rowNum}`;
      const sAttr = Number.isInteger(cell.style) ? ` s="${cell.style}"` : ' s="0"';

      if (cell.type === 'n') {
        cellParts.push(`<c r="${ref}"${sAttr} t="n"><v>${toSafeNumber(cell.value)}</v></c>`);
      } else {
        cellParts.push(
          `<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${escapeXml(
            sanitizeSpreadsheetCell(cell.value)
          )}</t></is></c>`
        );
      }
    }

    const htAttr = rIdx === 0 ? ' ht="24" customHeight="1"' : '';
    rowParts.push(`<row r="${rowNum}"${htAttr}>${cellParts.join('')}</row>`);
  }

  const maxRow = Math.max(1, rows.length);
  const dimRef = `A1:${colIndexToLetter(maxColIdx)}${maxRow}`;
  const tabSel = sheet.selected ? ' tabSelected="1"' : '';

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<dimension ref="${dimRef}"/>` +
    `<sheetViews><sheetView${tabSel} workbookViewId="0"/></sheetViews>` +
    '<sheetFormatPr defaultRowHeight="19"/>' +
    colsXml +
    `<sheetData>${rowParts.join('')}</sheetData>` +
    '</worksheet>'
  );
}

function buildContentTypesXml(sheetCount) {
  let overrides =
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>';
  for (let i = 1; i <= sheetCount; i++) {
    overrides += `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`;
  }
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    overrides +
    '</Types>'
  );
}

function buildRootRelsXml() {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>'
  );
}

function buildWorkbookXml(sheetNames) {
  const sheetsXml = sheetNames
    .map(
      (name, idx) =>
        `<sheet name="${escapeXml(name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`
    )
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="14000"/></bookViews>' +
    `<sheets>${sheetsXml}</sheets>` +
    '</workbook>'
  );
}

function buildWorkbookRelsXml(sheetCount) {
  let rels = '';
  for (let i = 1; i <= sheetCount; i++) {
    rels += `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i}.xml"/>`;
  }
  rels += `<Relationship Id="rId${sheetCount + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`;
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    rels +
    '</Relationships>'
  );
}

function getDosDateTime(dateObj) {
  const d = dateObj instanceof Date && !Number.isNaN(dateObj.getTime()) ? dateObj : new Date();
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const mins = d.getMinutes();
  const secs = Math.floor(d.getSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((mins & 0x3f) << 5) | (secs & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function buildZipBuffer(files, mtime) {
  const { dosTime, dosDate } = getDosDateTime(mtime);
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (let i = 0; i < files.length; i++) {
    const entryPath = String(files[i].path).replace(/^\/+/, '');
    const nameBuf = Buffer.from(entryPath, 'utf8');
    const rawBuf = Buffer.isBuffer(files[i].content)
      ? files[i].content
      : Buffer.from(String(files[i].content), 'utf8');

    const crc = computeCrc32(rawBuf);
    const compBuf = zlib.deflateRawSync(rawBuf, { level: 6 });

    // 30-byte Local File Header (0x04034b50)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    const localHeaderOffset = offset;
    localChunks.push(lfh, nameBuf, compBuf);
    offset += lfh.length + nameBuf.length + compBuf.length;

    // 46-byte Central Directory File Header (0x02014b50)
    const cdfh = Buffer.alloc(46);
    cdfh.writeUInt32LE(0x02014b50, 0);
    cdfh.writeUInt16LE(20, 4);
    cdfh.writeUInt16LE(20, 6);
    cdfh.writeUInt16LE(0x0800, 8);
    cdfh.writeUInt16LE(8, 10);
    cdfh.writeUInt16LE(dosTime, 12);
    cdfh.writeUInt16LE(dosDate, 14);
    cdfh.writeUInt32LE(crc, 16);
    cdfh.writeUInt32LE(compBuf.length, 20);
    cdfh.writeUInt32LE(rawBuf.length, 24);
    cdfh.writeUInt16LE(nameBuf.length, 28);
    cdfh.writeUInt16LE(0, 30);
    cdfh.writeUInt16LE(0, 32);
    cdfh.writeUInt16LE(0, 34);
    cdfh.writeUInt16LE(0, 36);
    cdfh.writeUInt32LE(0, 38);
    cdfh.writeUInt32LE(localHeaderOffset, 42);

    centralChunks.push(cdfh, nameBuf);
  }

  const cdOffset = offset;
  let cdSize = 0;
  for (let i = 0; i < centralChunks.length; i++) {
    cdSize += centralChunks[i].length;
  }

  // 22-byte End of Central Directory Record (0x06054b50)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, ...centralChunks, eocd]);
}

function buildWorkbookBuffer(sheets, options) {
  if (!Array.isArray(sheets) || sheets.length === 0) {
    throw new Error('At least one worksheet is required to build an .xlsx workbook');
  }
  const usedNames = new Set();
  const safeNames = sheets.map((s, idx) => {
    const base = sanitizeSheetName(s.name, idx + 1);
    let candidate = base;
    let suffix = 2;
    while (usedNames.has(candidate.toLowerCase())) {
      const tag = ` (${suffix++})`;
      candidate = base.slice(0, Math.max(1, 31 - tag.length)) + tag;
    }
    usedNames.add(candidate.toLowerCase());
    return candidate;
  });

  const zipEntries = [
    { path: '[Content_Types].xml', content: buildContentTypesXml(sheets.length) },
    { path: '_rels/.rels', content: buildRootRelsXml() },
    { path: 'xl/workbook.xml', content: buildWorkbookXml(safeNames) },
    { path: 'xl/_rels/workbook.xml.rels', content: buildWorkbookRelsXml(sheets.length) },
    { path: 'xl/styles.xml', content: buildStylesXml() },
  ];

  for (let i = 0; i < sheets.length; i++) {
    zipEntries.push({
      path: `xl/worksheets/sheet${i + 1}.xml`,
      content: buildWorksheetXml({ ...sheets[i], selected: i === 0 }),
    });
  }

  return buildZipBuffer(zipEntries, options && options.mtime);
}

const PAYMENT_LABELS = {
  cash: 'Tiền mặt',
  transfer: 'Chuyển khoản / QR',
  card: 'Thẻ ngân hàng',
};

const PERIOD_LABELS = {
  day: 'Theo Ngày',
  month: 'Theo Tháng',
  year: 'Theo Năm',
  custom: 'Khoảng ngày tùy chọn',
};

function normalizeRatio(sharePercentOrRatio, numerator, denominator) {
  if (toSafeNumber(denominator) > 0 && numerator !== undefined) {
    return toSafeNumber(numerator) / toSafeNumber(denominator);
  }
  const raw = toSafeNumber(sharePercentOrRatio);
  if (raw <= 0) return 0;
  return raw > 1 ? raw / 100 : raw;
}

function aggregateInvoicesByKey(invoices, keyFn) {
  const map = new Map();
  for (let i = 0; i < invoices.length; i++) {
    const inv = invoices[i];
    const key = keyFn(inv);
    if (!key) continue;
    let bucket = map.get(key);
    if (!bucket) {
      bucket = {
        key,
        invoiceCount: 0,
        itemsSold: 0,
        subtotal: 0,
        discountAmount: 0,
        taxAndService: 0,
        revenue: 0,
      };
      map.set(key, bucket);
    }
    bucket.invoiceCount += 1;
    bucket.itemsSold += toSafeNumber(inv.item_count);
    bucket.subtotal += toSafeNumber(inv.subtotal);
    bucket.discountAmount += toSafeNumber(inv.discount_amount);
    bucket.taxAndService += toSafeNumber(inv.vat_amount) + toSafeNumber(inv.service_amount);
    bucket.revenue += toSafeNumber(inv.grand_total);
  }
  return Array.from(map.values()).sort((a, b) => a.key.localeCompare(b.key));
}

function aggregateDishSalesFromItems(invoiceItems) {
  const map = new Map();
  for (let i = 0; i < invoiceItems.length; i++) {
    const it = invoiceItems[i];
    const key = it.item_id || it.dish_name || `dish-${i}`;
    let row = map.get(key);
    if (!row) {
      row = {
        item_id: it.item_id || '',
        dish_name: it.dish_name || '',
        tab: it.tab || it.cat || '',
        qty: 0,
        revenue: 0,
      };
      map.set(key, row);
    }
    const qty = toSafeNumber(it.qty);
    const lineRev =
      it.line_total !== undefined ? toSafeNumber(it.line_total) : toSafeNumber(it.unit_price) * qty;
    row.qty += qty;
    row.revenue += lineRev;
  }
  return Array.from(map.values()).sort((a, b) => b.revenue - a.revenue || b.qty - a.qty);
}

function getSuggestedFilename(report = {}) {
  const safePeriod = String(report.period || 'all').replace(/[^a-zA-Z0-9_-]/g, '') || 'all';
  const rawTag =
    report.range && report.range.from && report.range.to && report.range.from !== report.range.to
      ? `${report.range.from}_${report.range.to}`
      : (report.range && report.range.from) ||
        report.businessDate ||
        new Date().toISOString().slice(0, 10);
  const safeDate = String(rawTag).replace(/[^a-zA-Z0-9_-]/g, '') || 'report';
  return `Doanh-thu-Huong-Viet-${safePeriod}-${safeDate}.xlsx`;
}

function buildRevenueReportXlsx(report = {}) {
  const restaurantName =
    report.restaurantName ||
    (report.settings && report.settings.restaurant_name) ||
    'NHÀ HÀNG HƯƠNG VIỆT';
  const period = report.period || 'month';
  const periodLabel = PERIOD_LABELS[period] || String(period);
  const businessDate = report.businessDate || new Date().toISOString().slice(0, 10);
  const rangeFrom = (report.range && report.range.from) || businessDate;
  const rangeTo = (report.range && report.range.to) || businessDate;
  const generatedAt = report.generatedAt || new Date().toISOString().replace('T', ' ').slice(0, 19);

  const invoices = Array.isArray(report.invoices) ? report.invoices : [];
  const historyInvoices =
    Array.isArray(report.allInvoices) && report.allInvoices.length > 0
      ? report.allInvoices
      : invoices;

  let sumSubtotal = 0;
  let sumDiscount = 0;
  let sumTaxService = 0;
  let sumRevenue = 0;
  let sumItems = 0;

  for (let i = 0; i < invoices.length; i++) {
    const inv = invoices[i];
    sumSubtotal += toSafeNumber(inv.subtotal);
    sumDiscount += toSafeNumber(inv.discount_amount);
    sumTaxService += toSafeNumber(inv.vat_amount) + toSafeNumber(inv.service_amount);
    sumRevenue += toSafeNumber(inv.grand_total);
    sumItems += toSafeNumber(inv.item_count);
  }

  const kpis = report.kpis || {};
  const totalRevenue = kpis.revenue !== undefined ? toSafeNumber(kpis.revenue) : sumRevenue;
  const invoiceCount = kpis.invoiceCount !== undefined ? toSafeNumber(kpis.invoiceCount) : invoices.length;
  const avgOrderValue =
    kpis.avgOrderValue !== undefined
      ? toSafeNumber(kpis.avgOrderValue)
      : invoiceCount > 0
      ? Math.round(totalRevenue / invoiceCount)
      : 0;
  const subtotalTotal =
    kpis.subtotalTotal !== undefined
      ? toSafeNumber(kpis.subtotalTotal)
      : kpis.subtotal !== undefined
      ? toSafeNumber(kpis.subtotal)
      : sumSubtotal;
  const discountTotal = kpis.discountTotal !== undefined ? toSafeNumber(kpis.discountTotal) : sumDiscount;
  const taxAndServiceTotal =
    kpis.taxAndServiceTotal !== undefined ? toSafeNumber(kpis.taxAndServiceTotal) : sumTaxService;
  const itemsSold = kpis.itemsSold !== undefined ? toSafeNumber(kpis.itemsSold) : sumItems;

  let paymentRows = Array.isArray(report.paymentBreakdown) ? report.paymentBreakdown : null;
  if (!paymentRows || paymentRows.length === 0) {
    const pmCounts = {
      cash: { count: 0, revenue: 0 },
      transfer: { count: 0, revenue: 0 },
      card: { count: 0, revenue: 0 },
    };
    for (let i = 0; i < invoices.length; i++) {
      const m = invoices[i].payment_method;
      if (!pmCounts[m]) pmCounts[m] = { count: 0, revenue: 0 };
      pmCounts[m].count += 1;
      pmCounts[m].revenue += toSafeNumber(invoices[i].grand_total);
    }
    paymentRows = Object.keys(pmCounts).map((method) => ({
      method,
      count: pmCounts[method].count,
      revenue: pmCounts[method].revenue,
    }));
  }

  const series = Array.isArray(report.series) ? report.series : [];

  // --- SHEET 1: Tổng hợp Doanh thu ---
  const sheet1Rows = [
    [strCell(`BÁO CÁO DOANH THU — ${restaurantName}`, STYLES.TITLE)],
    [
      strCell(
        `Kỳ báo cáo: ${periodLabel} (${rangeFrom} đến ${rangeTo}) · Ngày nghiệp vụ: ${businessDate} · Xuất lúc: ${generatedAt}`,
        STYLES.SUBTITLE
      ),
    ],
    [],
    [
      strCell('Chỉ tiêu Tổng hợp (KPI)', STYLES.HEADER),
      strCell('Giá trị', STYLES.HEADER),
      strCell('Đơn vị', STYLES.HEADER),
      strCell('Diễn giải', STYLES.HEADER),
    ],
    [
      strCell('Tổng doanh thu thực thu', STYLES.LABEL_HIGHLIGHT),
      numCell(totalRevenue, STYLES.NUM_HIGHLIGHT),
      strCell('VNĐ'),
      strCell('Tổng tiền thực thu từ các hóa đơn đã thanh toán'),
    ],
    [
      strCell('Số hóa đơn đã thanh toán'),
      numCell(invoiceCount),
      strCell('Hóa đơn'),
      strCell('Tổng số hóa đơn hoàn tất trong kỳ'),
    ],
    [
      strCell('Giá trị trung bình / hóa đơn'),
      numCell(avgOrderValue),
      strCell('VNĐ'),
      strCell('Doanh thu thực thu chia cho số hóa đơn'),
    ],
    [
      strCell('Tổng tiền hàng tạm tính'),
      numCell(subtotalTotal),
      strCell('VNĐ'),
      strCell('Tổng tiền món trước giảm giá, thuế VAT và phí phục vụ'),
    ],
    [
      strCell('Tổng giảm giá / khuyến mãi'),
      numCell(discountTotal),
      strCell('VNĐ'),
      strCell('Tổng chiết khấu % và giảm trực tiếp VNĐ'),
    ],
    [
      strCell('Tổng thuế VAT & phí phục vụ'),
      numCell(taxAndServiceTotal),
      strCell('VNĐ'),
      strCell('Thuế GTGT (VAT) cộng phí phục vụ'),
    ],
    [
      strCell('Tổng số lượng món đã bán'),
      numCell(itemsSold),
      strCell('Món'),
      strCell('Tổng số phần / tô / đĩa / ly đã phục vụ'),
    ],
    [],
    [
      strCell('Phương thức Thanh toán', STYLES.HEADER),
      strCell('Số hóa đơn', STYLES.HEADER),
      strCell('Doanh thu (VNĐ)', STYLES.HEADER),
      strCell('Tỷ trọng', STYLES.HEADER),
    ],
  ];

  for (let i = 0; i < paymentRows.length; i++) {
    const pm = paymentRows[i];
    const label = pm.label || PAYMENT_LABELS[pm.method] || String(pm.method || 'Khác');
    const rev = toSafeNumber(pm.revenue);
    sheet1Rows.push([
      strCell(label),
      numCell(pm.count),
      numCell(rev),
      pctCell(normalizeRatio(pm.sharePercent, rev, totalRevenue)),
    ]);
  }

  if (series.length > 0) {
    sheet1Rows.push(
      [],
      [
        strCell('Mốc thời gian trong kỳ', STYLES.HEADER),
        strCell('Mã mốc', STYLES.HEADER),
        strCell('Số hóa đơn', STYLES.HEADER),
        strCell('Doanh thu (VNĐ)', STYLES.HEADER),
      ]
    );
    for (let i = 0; i < series.length; i++) {
      const pt = series[i];
      sheet1Rows.push([
        strCell(pt.label || pt.key || ''),
        strCell(pt.key || pt.label || ''),
        numCell(pt.orders !== undefined ? pt.orders : pt.invoiceCount),
        numCell(pt.revenue),
      ]);
    }
  }

  // --- SHEET 2: Chi tiết Hóa đơn ---
  const sheet2Rows = [
    [
      strCell('Mã hóa đơn', STYLES.HEADER),
      strCell('Ngày nghiệp vụ', STYLES.HEADER),
      strCell('Thời gian thanh toán', STYLES.HEADER),
      strCell('Bàn', STYLES.HEADER),
      strCell('Khu vực', STYLES.HEADER),
      strCell('Số khách', STYLES.HEADER),
      strCell('Số món', STYLES.HEADER),
      strCell('Tạm tính (VNĐ)', STYLES.HEADER),
      strCell('Giảm giá (VNĐ)', STYLES.HEADER),
      strCell('Thuế & Phí (VNĐ)', STYLES.HEADER),
      strCell('Thực thu (VNĐ)', STYLES.HEADER),
      strCell('Phương thức TT', STYLES.HEADER),
      strCell('Thu ngân', STYLES.HEADER),
      strCell('Ghi chú', STYLES.HEADER),
    ],
  ];

  for (let i = 0; i < invoices.length; i++) {
    const inv = invoices[i];
    const taxAndSvc = toSafeNumber(inv.vat_amount) + toSafeNumber(inv.service_amount);
    const pmLabel = PAYMENT_LABELS[inv.payment_method] || String(inv.payment_method || '');
    const bDate = inv.business_date || (inv.paid_at ? String(inv.paid_at).slice(0, 10) : '');
    const tableDisplay = inv.table_name || (inv.table_code ? `Bàn ${inv.table_code}` : 'Mang về');

    sheet2Rows.push([
      strCell(inv.invoice_code || `#${inv.id || i + 1}`),
      strCell(bDate),
      strCell(inv.paid_at || ''),
      strCell(tableDisplay),
      strCell(inv.zone || 'Mang về'),
      numCell(inv.guest_count !== undefined ? inv.guest_count : 1),
      numCell(inv.item_count),
      numCell(inv.subtotal),
      numCell(inv.discount_amount),
      numCell(taxAndSvc),
      numCell(inv.grand_total),
      strCell(pmLabel),
      strCell(inv.cashier_name || 'Thu ngân'),
      strCell(inv.note || ''),
    ]);
  }

  // --- SHEET 3: Doanh số theo Món ---
  const dishRowsSource = Array.isArray(report.dishSales)
    ? report.dishSales
    : Array.isArray(report.allDishSales)
    ? report.allDishSales
    : Array.isArray(report.topDishes)
    ? report.topDishes
    : Array.isArray(report.invoiceItems)
    ? aggregateDishSalesFromItems(report.invoiceItems)
    : [];

  let totalDishRevenue = 0;
  for (let i = 0; i < dishRowsSource.length; i++) {
    totalDishRevenue += toSafeNumber(dishRowsSource[i].revenue);
  }

  const sheet3Rows = [
    [
      strCell('Hạng', STYLES.HEADER),
      strCell('Mã món', STYLES.HEADER),
      strCell('Tên món', STYLES.HEADER),
      strCell('Danh mục', STYLES.HEADER),
      strCell('Số lượng bán', STYLES.HEADER),
      strCell('Đơn giá TB (VNĐ)', STYLES.HEADER),
      strCell('Doanh thu (VNĐ)', STYLES.HEADER),
      strCell('Tỷ trọng', STYLES.HEADER),
    ],
  ];

  for (let i = 0; i < dishRowsSource.length; i++) {
    const d = dishRowsSource[i];
    const qty = toSafeNumber(d.qty);
    const rev = toSafeNumber(d.revenue);
    const unitPrice =
      d.unit_price !== undefined
        ? toSafeNumber(d.unit_price)
        : qty > 0
        ? Math.round(rev / qty)
        : 0;

    sheet3Rows.push([
      numCell(i + 1),
      strCell(d.item_id || ''),
      strCell(d.dish_name || d.name || ''),
      strCell(d.tab || d.cat || ''),
      numCell(qty),
      numCell(unitPrice),
      numCell(rev),
      pctCell(normalizeRatio(d.sharePercent, rev, totalDishRevenue || totalRevenue)),
    ]);
  }

  // --- SHEET 4: Theo Ngày Tháng Năm ---
  const mp = report.multiPeriod || {};
  const byYear = Array.isArray(report.byYear)
    ? report.byYear
    : Array.isArray(mp.byYear)
    ? mp.byYear
    : aggregateInvoicesByKey(historyInvoices, (inv) =>
        inv.business_year ||
        (inv.business_date ? String(inv.business_date).slice(0, 4) : String(inv.paid_at || '').slice(0, 4))
      );
  const byMonth = Array.isArray(report.byMonth)
    ? report.byMonth
    : Array.isArray(mp.byMonth)
    ? mp.byMonth
    : aggregateInvoicesByKey(historyInvoices, (inv) =>
        inv.business_month ||
        (inv.business_date ? String(inv.business_date).slice(0, 7) : String(inv.paid_at || '').slice(0, 7))
      );
  const byDay = Array.isArray(report.byDay)
    ? report.byDay
    : Array.isArray(mp.byDay)
    ? mp.byDay
    : aggregateInvoicesByKey(historyInvoices, (inv) =>
        inv.business_date || String(inv.paid_at || '').slice(0, 10)
      );

  const sheet4Rows = [
    [
      strCell('Cấp tổng hợp', STYLES.HEADER),
      strCell('Kỳ (Ngày / Tháng / Năm)', STYLES.HEADER),
      strCell('Số hóa đơn', STYLES.HEADER),
      strCell('Số món bán', STYLES.HEADER),
      strCell('Tạm tính (VNĐ)', STYLES.HEADER),
      strCell('Giảm giá (VNĐ)', STYLES.HEADER),
      strCell('Thuế & Phí (VNĐ)', STYLES.HEADER),
      strCell('Thực thu (VNĐ)', STYLES.HEADER),
      strCell('Giá trị TB / đơn (VNĐ)', STYLES.HEADER),
    ],
  ];

  function pushTimeBuckets(levelLabel, buckets) {
    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      const cnt = toSafeNumber(b.invoiceCount !== undefined ? b.invoiceCount : b.orders);
      const rev = toSafeNumber(b.revenue);
      const avg =
        b.avgOrderValue !== undefined ? toSafeNumber(b.avgOrderValue) : cnt > 0 ? Math.round(rev / cnt) : 0;
      sheet4Rows.push([
        strCell(levelLabel),
        strCell(b.key || b.label || ''),
        numCell(cnt),
        numCell(b.itemsSold !== undefined ? b.itemsSold : 0),
        numCell(b.subtotal !== undefined ? b.subtotal : rev),
        numCell(b.discountAmount !== undefined ? b.discountAmount : 0),
        numCell(b.taxAndService !== undefined ? b.taxAndService : 0),
        numCell(rev),
        numCell(avg),
      ]);
    }
  }

  pushTimeBuckets('Theo Năm', byYear);
  pushTimeBuckets('Theo Tháng', byMonth);
  pushTimeBuckets('Theo Ngày', byDay);

  return buildWorkbookBuffer(
    [
      { name: 'Tổng hợp Doanh thu', columns: [34, 22, 16, 46], rows: sheet1Rows },
      {
        name: 'Chi tiết Hóa đơn',
        columns: [20, 15, 22, 14, 16, 11, 11, 16, 15, 16, 18, 18, 16, 28],
        rows: sheet2Rows,
      },
      {
        name: 'Doanh số theo Món',
        columns: [8, 16, 28, 22, 14, 18, 18, 13],
        rows: sheet3Rows,
      },
      {
        name: 'Theo Ngày Tháng Năm',
        columns: [16, 22, 14, 14, 18, 16, 16, 18, 20],
        rows: sheet4Rows,
      },
    ],
    { mtime: report.mtime }
  );
}

module.exports = {
  STYLES,
  sanitizeXmlString,
  escapeXml,
  sanitizeSheetName,
  colIndexToLetter,
  strCell,
  numCell,
  pctCell,
  getSuggestedFilename,
  buildZipBuffer,
  buildWorkbookBuffer,
  buildRevenueReportXlsx,
  generateRevenueXlsx: buildRevenueReportXlsx,
  exportRevenueXlsx: buildRevenueReportXlsx,
};
