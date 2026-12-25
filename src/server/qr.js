/* ==========================================================================
   Hương Việt — ISO/IEC 18004 QR Code Matrix & Crisp Vector SVG Engine
   Zero external dependencies · Universal CommonJS (Node) + Browser (window.HVQR)
   Supports 8-bit Byte Mode (UTF-8), Versions 1–10, ECC Levels L / M / Q / H
   ========================================================================== */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (typeof window === 'object' && window) {
    window.HVQR = api;
  }
  if (root) {
    root.HVQR = api;
  }
})(
  typeof globalThis !== 'undefined'
    ? globalThis
    : typeof self !== 'undefined'
    ? self
    : this,
  function () {
    'use strict';

    // ISO/IEC 18004 Total Codewords for Versions 1..10 (1-indexed)
    const TOTAL_CODEWORDS = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346];

    // ISO/IEC 18004 Annex E Table E.1 Alignment Pattern Center Coordinates (Versions 1..10)
    const ALIGNMENT_COORDS = [
      [],
      [],
      [6, 18],
      [6, 22],
      [6, 26],
      [6, 30],
      [6, 34],
      [6, 22, 38],
      [6, 24, 42],
      [6, 26, 46],
      [6, 28, 50],
    ];

    // ISO/IEC 18004 Table 9: [eccCodewordsPerBlock, totalBlocks] for Versions 1..10
    const ECC_TABLE = {
      L: [null, [7, 1], [10, 1], [15, 1], [20, 1], [26, 1], [18, 2], [20, 2], [24, 2], [30, 2], [18, 4]],
      M: [null, [10, 1], [16, 1], [26, 1], [18, 2], [24, 2], [16, 4], [18, 4], [22, 4], [22, 5], [26, 5]],
      Q: [null, [13, 1], [22, 1], [18, 2], [26, 2], [18, 4], [24, 4], [18, 6], [22, 6], [20, 8], [24, 8]],
      H: [null, [17, 1], [28, 1], [22, 2], [16, 4], [22, 4], [28, 4], [26, 5], [26, 6], [24, 8], [28, 8]],
    };

    // Format Information 2-bit ECC Level Indicators (ISO/IEC 18004 Table 12)
    const ECC_FORMAT_BITS = { L: 0b01, M: 0b00, Q: 0b11, H: 0b10 };

    // GF(256) Log / Antilog tables modulo 0x11D (x^8 + x^4 + x^3 + x^2 + 1)
    const GF_EXP = new Uint8Array(512);
    const GF_LOG = new Uint8Array(256);
    (function initGaloisField() {
      let x = 1;
      for (let i = 0; i < 255; i++) {
        GF_EXP[i] = x;
        GF_LOG[x] = i;
        x <<= 1;
        if (x & 0x100) x ^= 0x11d;
      }
      for (let i = 255; i < 512; i++) {
        GF_EXP[i] = GF_EXP[i - 255];
      }
    })();

    function gfMul(a, b) {
      return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
    }

    const RS_POLY_CACHE = Object.create(null);

    function getRsGeneratorPoly(degree) {
      if (RS_POLY_CACHE[degree]) return RS_POLY_CACHE[degree];
      let poly = new Uint8Array([1]);
      for (let i = 0; i < degree; i++) {
        const next = new Uint8Array(poly.length + 1);
        const root = GF_EXP[i];
        for (let j = 0; j < poly.length; j++) {
          next[j] ^= poly[j];
          next[j + 1] ^= gfMul(poly[j], root);
        }
        poly = next;
      }
      const tail = poly.subarray(1);
      RS_POLY_CACHE[degree] = tail;
      return tail;
    }

    function computeRsRemainder(data, degree) {
      const gen = getRsGeneratorPoly(degree);
      const rem = new Uint8Array(degree);
      for (let i = 0; i < data.length; i++) {
        const factor = data[i] ^ rem[0];
        rem.copyWithin(0, 1);
        rem[degree - 1] = 0;
        if (factor !== 0) {
          for (let j = 0; j < degree; j++) {
            rem[j] ^= gfMul(gen[j], factor);
          }
        }
      }
      return rem;
    }

    function utf8Encode(str) {
      if (typeof TextEncoder !== 'undefined') {
        return new TextEncoder().encode(str);
      }
      const out = [];
      for (let i = 0; i < str.length; i++) {
        let cp = str.charCodeAt(i);
        if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
          const lo = str.charCodeAt(i + 1);
          if (lo >= 0xdc00 && lo <= 0xdfff) {
            cp = ((cp - 0xd800) << 10) + (lo - 0xdc00) + 0x10000;
            i++;
          }
        }
        if (cp < 0x80) {
          out.push(cp);
        } else if (cp < 0x800) {
          out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
        } else if (cp < 0x10000) {
          out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
        } else {
          out.push(
            0xf0 | (cp >> 18),
            0x80 | ((cp >> 12) & 0x3f),
            0x80 | ((cp >> 6) & 0x3f),
            0x80 | (cp & 0x3f)
          );
        }
      }
      return new Uint8Array(out);
    }

    function getVersionSpec(version, ecc) {
      const level = String(ecc || 'M').toUpperCase();
      if (!ECC_TABLE[level] || !Number.isInteger(version) || version < 1 || version > 10) {
        throw new RangeError(`Thông số QR không hợp lệ: Version=${version}, ECC=${ecc}`);
      }
      const pair = ECC_TABLE[level][version];
      const eccCwPerBlock = pair[0];
      const totalBlocks = pair[1];
      const totalCw = TOTAL_CODEWORDS[version];
      const totalDataCw = totalCw - totalBlocks * eccCwPerBlock;
      const g1DataCw = Math.floor(totalDataCw / totalBlocks);
      const g2Blocks = totalDataCw % totalBlocks;
      const g1Blocks = totalBlocks - g2Blocks;
      const g2DataCw = g1DataCw + 1;
      const ccBits = version <= 9 ? 8 : 16;
      const maxBytes = Math.floor((totalDataCw * 8 - 4 - ccBits) / 8);
      return {
        version,
        ecc: level,
        size: 17 + 4 * version,
        totalCw,
        totalDataCw,
        eccCwPerBlock,
        totalBlocks,
        g1Blocks,
        g1DataCw,
        g2Blocks,
        g2DataCw,
        ccBits,
        maxBytes,
      };
    }

    function selectVersion(byteLength, ecc, minVersion, maxVersion) {
      const lo = Math.max(1, minVersion ? Math.floor(Number(minVersion)) : 1);
      const hi = Math.min(10, maxVersion ? Math.floor(Number(maxVersion)) : 10);
      if (lo > hi || lo > 10 || hi < 1) {
        const err = new RangeError('Giới hạn Version QR không hợp lệ (hỗ trợ 1..10)');
        err.code = 'QR_INVALID_VERSION';
        throw err;
      }
      for (let v = lo; v <= hi; v++) {
        const spec = getVersionSpec(v, ecc);
        if (byteLength <= spec.maxBytes) return spec;
      }
      const maxCap = getVersionSpec(hi, ecc).maxBytes;
      const err = new RangeError(
        `Nội dung mã QR (${byteLength} byte UTF-8) vượt quá dung lượng tối đa Version ${hi} mức ${ecc} (${maxCap} byte)`
      );
      err.code = 'QR_PAYLOAD_TOO_LARGE';
      throw err;
    }

    function buildDataCodewords(utf8Bytes, spec) {
      const bits = [];
      function pushBits(val, width) {
        for (let i = width - 1; i >= 0; i--) {
          bits.push((val >>> i) & 1);
        }
      }

      // 1. Mode indicator: 8-bit Byte mode = 0100 (4 bits)
      pushBits(0b0100, 4);
      // 2. Character count indicator: 8 bits (V1-9) or 16 bits (V10)
      pushBits(utf8Bytes.length, spec.ccBits);
      // 3. UTF-8 payload octets
      for (let i = 0; i < utf8Bytes.length; i++) {
        pushBits(utf8Bytes[i], 8);
      }

      const capacityBits = spec.totalDataCw * 8;
      // 4. Terminator (up to 4 zero bits)
      const termLen = Math.min(4, capacityBits - bits.length);
      pushBits(0, termLen);
      // 5. Byte-boundary zero padding
      if (bits.length % 8 !== 0) {
        pushBits(0, 8 - (bits.length % 8));
      }

      const dataCw = new Uint8Array(spec.totalDataCw);
      const filledBytes = bits.length >>> 3;
      for (let i = 0; i < filledBytes; i++) {
        let byteVal = 0;
        for (let b = 0; b < 8; b++) {
          byteVal = (byteVal << 1) | bits[i * 8 + b];
        }
        dataCw[i] = byteVal;
      }

      // 6. Alternating pad codewords 0xEC, 0x11
      for (let i = filledBytes, toggle = 0; i < spec.totalDataCw; i++, toggle ^= 1) {
        dataCw[i] = toggle === 0 ? 0xec : 0x11;
      }
      return dataCw;
    }

    function interleaveBlocks(dataCw, spec) {
      const dataBlocks = [];
      const eccBlocks = [];
      let offset = 0;

      for (let b = 0; b < spec.totalBlocks; b++) {
        const blockLen = b < spec.g1Blocks ? spec.g1DataCw : spec.g2DataCw;
        const block = dataCw.subarray(offset, offset + blockLen);
        offset += blockLen;
        dataBlocks.push(block);
        eccBlocks.push(computeRsRemainder(block, spec.eccCwPerBlock));
      }

      const out = new Uint8Array(spec.totalCw);
      let pos = 0;
      const maxDataLen = spec.g2Blocks > 0 ? spec.g2DataCw : spec.g1DataCw;

      for (let col = 0; col < maxDataLen; col++) {
        for (let b = 0; b < spec.totalBlocks; b++) {
          if (col < dataBlocks[b].length) {
            out[pos++] = dataBlocks[b][col];
          }
        }
      }

      for (let col = 0; col < spec.eccCwPerBlock; col++) {
        for (let b = 0; b < spec.totalBlocks; b++) {
          out[pos++] = eccBlocks[b][col];
        }
      }
      return out;
    }

    // 15-bit BCH(15,5) generator 0x537 XOR mask 0x5412
    function computeFormatBits(ecc, maskId) {
      const data5 = (ECC_FORMAT_BITS[ecc] << 3) | (maskId & 0x07);
      let rem = data5 << 10;
      for (let i = 14; i >= 10; i--) {
        if ((rem >>> i) & 1) {
          rem ^= 0x537 << (i - 10);
        }
      }
      return ((data5 << 10) | rem) ^ 0x5412;
    }

    // 18-bit BCH(18,6) generator 0x1F25 (for Version >= 7)
    function computeVersionBits(version) {
      let rem = version << 12;
      for (let i = 17; i >= 12; i--) {
        if ((rem >>> i) & 1) {
          rem ^= 0x1f25 << (i - 12);
        }
      }
      return (version << 12) | rem;
    }

    function writeFormatModules(grid, isFunc, N, formatBits) {
      // Copy 1: around top-left finder (skipping timing row 6 and col 6)
      const tlCoords = [
        [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
        [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
      ];
      for (let i = 0; i < 15; i++) {
        const bit = (formatBits >>> i) & 1;
        const r = tlCoords[i][0];
        const c = tlCoords[i][1];
        grid[r * N + c] = bit;
        if (isFunc) isFunc[r * N + c] = 1;
      }

      // Copy 2: bits 0..7 in top-right (row 8, cols N-1..N-8), bits 8..14 in bottom-left (col 8, rows N-7..N-1)
      for (let i = 0; i < 8; i++) {
        const bit = (formatBits >>> i) & 1;
        const idx = 8 * N + (N - 1 - i);
        grid[idx] = bit;
        if (isFunc) isFunc[idx] = 1;
      }
      for (let i = 8; i < 15; i++) {
        const bit = (formatBits >>> i) & 1;
        const idx = (N - 15 + i) * N + 8;
        grid[idx] = bit;
        if (isFunc) isFunc[idx] = 1;
      }
    }

    function buildFunctionTemplate(spec) {
      const N = spec.size;
      const grid = new Uint8Array(N * N);
      const isFunc = new Uint8Array(N * N);

      function setFunc(r, c, val) {
        grid[r * N + c] = val ? 1 : 0;
        isFunc[r * N + c] = 1;
      }

      function placeFinder(topR, leftC) {
        for (let dr = -1; dr <= 7; dr++) {
          for (let dc = -1; dc <= 7; dc++) {
            const r = topR + dr;
            const c = leftC + dc;
            if (r < 0 || r >= N || c < 0 || c >= N) continue;
            const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
            const onOuter = dr === 0 || dr === 6 || dc === 0 || dc === 6;
            const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
            setFunc(r, c, inBox && (onOuter || inCenter) ? 1 : 0);
          }
        }
      }

      // 1. Three 7x7 Finder Patterns + 1-module white separators
      placeFinder(0, 0);
      placeFinder(0, N - 7);
      placeFinder(N - 7, 0);

      // 2. Alignment Patterns (V2..V10, skipping 3 finder corners)
      const coords = ALIGNMENT_COORDS[spec.version];
      const k = coords.length;
      for (let ri = 0; ri < k; ri++) {
        for (let ci = 0; ci < k; ci++) {
          if (
            (ri === 0 && ci === 0) ||
            (ri === 0 && ci === k - 1) ||
            (ri === k - 1 && ci === 0)
          ) {
            continue;
          }
          const cy = coords[ri];
          const cx = coords[ci];
          for (let dr = -2; dr <= 2; dr++) {
            for (let dc = -2; dc <= 2; dc++) {
              const dist = Math.max(Math.abs(dr), Math.abs(dc));
              setFunc(cy + dr, cx + dc, dist !== 1 ? 1 : 0);
            }
          }
        }
      }

      // 3. Timing Patterns on row 6 and column 6
      for (let i = 8; i <= N - 9; i++) {
        const dark = i % 2 === 0 ? 1 : 0;
        if (!isFunc[6 * N + i]) setFunc(6, i, dark);
        if (!isFunc[i * N + 6]) setFunc(i, 6, dark);
      }

      // 4. Dark Module at (4 * V + 9, 8) === (N - 8, 8)
      setFunc(4 * spec.version + 9, 8, 1);

      // 5. Reserve 30 Format Info cells
      writeFormatModules(grid, isFunc, N, 0);

      // 6. Version Information (V7..V10): two 6x3 blocks
      if (spec.version >= 7) {
        const vBits = computeVersionBits(spec.version);
        for (let i = 0; i < 18; i++) {
          const bit = (vBits >>> i) & 1;
          const a = Math.floor(i / 3);
          const b = i % 3;
          setFunc(N - 11 + b, a, bit); // Bottom-left 3x6
          setFunc(a, N - 11 + b, bit); // Top-right 6x3
        }
      }

      return { grid, isFunc };
    }

    function placeDataZigZag(grid, isFunc, N, codewords) {
      const totalBits = codewords.length * 8;
      let bitIdx = 0;
      let upward = true;

      for (let rightCol = N - 1; rightCol >= 1; rightCol -= 2) {
        if (rightCol === 6) rightCol = 5; // Skip vertical timing pattern column 6
        for (let step = 0; step < N; step++) {
          const r = upward ? N - 1 - step : step;
          for (let dx = 0; dx < 2; dx++) {
            const c = rightCol - dx;
            const idx = r * N + c;
            if (!isFunc[idx]) {
              let bit = 0;
              if (bitIdx < totalBits) {
                bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
                bitIdx++;
              }
              grid[idx] = bit;
            }
          }
        }
        upward = !upward;
      }
    }

    const MASK_FNS = [
      function (r, c) { return (r + c) % 2 === 0; },
      function (r) { return r % 2 === 0; },
      function (_, c) { return c % 3 === 0; },
      function (r, c) { return (r + c) % 3 === 0; },
      function (r, c) { return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0; },
      function (r, c) { return ((r * c) % 2) + ((r * c) % 3) === 0; },
      function (r, c) { return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0; },
      function (r, c) { return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0; },
    ];

    function evaluatePenalty(grid, N) {
      let penalty = 0;

      // Rule 1 (N1=3): 5+ consecutive modules & Rule 3 (N3=40): 00001011101 (0x05D) or 10111010000 (0x5D0)
      for (let r = 0; r < N; r++) {
        let runColor = grid[r * N];
        let runLen = 1;
        let window11 = runColor;
        for (let c = 1; c < N; c++) {
          const bit = grid[r * N + c];
          if (bit === runColor) {
            runLen++;
          } else {
            if (runLen >= 5) penalty += 3 + (runLen - 5);
            runColor = bit;
            runLen = 1;
          }
          window11 = ((window11 << 1) & 0x7ff) | bit;
          if (c >= 10 && (window11 === 0x05d || window11 === 0x5d0)) {
            penalty += 40;
          }
        }
        if (runLen >= 5) penalty += 3 + (runLen - 5);
      }

      for (let c = 0; c < N; c++) {
        let runColor = grid[c];
        let runLen = 1;
        let window11 = runColor;
        for (let r = 1; r < N; r++) {
          const bit = grid[r * N + c];
          if (bit === runColor) {
            runLen++;
          } else {
            if (runLen >= 5) penalty += 3 + (runLen - 5);
            runColor = bit;
            runLen = 1;
          }
          window11 = ((window11 << 1) & 0x7ff) | bit;
          if (r >= 10 && (window11 === 0x05d || window11 === 0x5d0)) {
            penalty += 40;
          }
        }
        if (runLen >= 5) penalty += 3 + (runLen - 5);
      }

      // Rule 2 (N2=3): 2x2 identical-color blocks
      for (let r = 0; r < N - 1; r++) {
        const rowOff = r * N;
        const nextOff = (r + 1) * N;
        for (let c = 0; c < N - 1; c++) {
          const v = grid[rowOff + c];
          if (
            v === grid[rowOff + c + 1] &&
            v === grid[nextOff + c] &&
            v === grid[nextOff + c + 1]
          ) {
            penalty += 3;
          }
        }
      }

      // Rule 4 (N4=10): Dark-module proportion deviation from 50% in 5% steps
      let darkCount = 0;
      const total = N * N;
      for (let i = 0; i < total; i++) {
        darkCount += grid[i];
      }
      penalty += Math.floor(Math.abs(darkCount * 20 - total * 10) / total) * 10;

      return penalty;
    }

    function encode(text, options) {
      if (text === undefined || text === null) {
        const err = new TypeError('Nội dung mã QR không được để trống');
        err.code = 'QR_EMPTY_TEXT';
        throw err;
      }
      const str = String(text);
      if (str.length === 0) {
        const err = new Error('Nội dung mã QR không được để trống');
        err.code = 'QR_EMPTY_TEXT';
        throw err;
      }

      const opts = typeof options === 'string' ? { ecc: options } : options || {};
      const ecc = String(opts.ecc || 'M').toUpperCase();
      if (!ECC_TABLE[ecc]) {
        const err = new Error(`Mức sửa lỗi QR không hợp lệ: "${opts.ecc}" (chỉ hỗ trợ M, Q, L, H)`);
        err.code = 'QR_INVALID_ECC';
        throw err;
      }

      const minV = opts.version ? Number(opts.version) : opts.minVersion;
      const maxV = opts.version ? Number(opts.version) : opts.maxVersion;
      const utf8Bytes = utf8Encode(str);
      const spec = selectVersion(utf8Bytes.length, ecc, minV, maxV);
      const dataCw = buildDataCodewords(utf8Bytes, spec);
      const allCw = interleaveBlocks(dataCw, spec);

      const tpl = buildFunctionTemplate(spec);
      placeDataZigZag(tpl.grid, tpl.isFunc, spec.size, allCw);

      const N = spec.size;
      let bestGrid = null;
      let bestMask = 0;
      let bestScore = Infinity;

      for (let maskId = 0; maskId < 8; maskId++) {
        const candidate = new Uint8Array(tpl.grid);
        const maskFn = MASK_FNS[maskId];
        for (let r = 0; r < N; r++) {
          const rowOff = r * N;
          for (let c = 0; c < N; c++) {
            if (!tpl.isFunc[rowOff + c] && maskFn(r, c)) {
              candidate[rowOff + c] ^= 1;
            }
          }
        }
        writeFormatModules(candidate, null, N, computeFormatBits(ecc, maskId));
        const score = evaluatePenalty(candidate, N);
        if (score < bestScore) {
          bestScore = score;
          bestMask = maskId;
          bestGrid = candidate;
        }
      }

      const modules = new Array(N);
      for (let r = 0; r < N; r++) {
        const row = new Array(N);
        const rowOff = r * N;
        for (let c = 0; c < N; c++) {
          row[c] = bestGrid[rowOff + c];
        }
        modules[r] = row;
      }

      return {
        text: str,
        version: spec.version,
        ecc: spec.ecc,
        mask: bestMask,
        size: N,
        modules,
      };
    }

    function escapeXmlAttr(s) {
      return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
    }

    function toSVG(text, options) {
      const opts = options || {};
      const qr =
        text && typeof text === 'object' && Array.isArray(text.modules) && typeof text.size === 'number'
          ? text
          : encode(text, opts);

      const margin =
        opts.margin !== undefined && Number.isFinite(Number(opts.margin))
          ? Math.max(0, Math.floor(Number(opts.margin)))
          : 4;
      const dark = opts.dark || '#000000';
      const light = opts.light !== undefined ? opts.light : '#ffffff';
      const pixelSize =
        opts.size === null || opts.size === 0
          ? null
          : Number.isFinite(Number(opts.size)) && Number(opts.size) > 0
          ? Math.round(Number(opts.size))
          : 256;

      const total = qr.size + margin * 2;
      const paths = [];

      for (let r = 0; r < qr.size; r++) {
        const row = qr.modules[r];
        let c = 0;
        while (c < qr.size) {
          if (row[c]) {
            let run = 1;
            while (c + run < qr.size && row[c + run]) run++;
            paths.push(`M${c + margin},${r + margin}h${run}v1h-${run}z`);
            c += run;
          } else {
            c++;
          }
        }
      }

      const dimAttrs = pixelSize ? ` width="${pixelSize}" height="${pixelSize}"` : '';
      const bgRect =
        light && light !== 'transparent' && light !== 'none'
          ? `<rect width="${total}" height="${total}" fill="${escapeXmlAttr(light)}"/>`
          : '';

      return (
        `<svg xmlns="http://www.w3.org/2000/svg"${dimAttrs} viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="QR Code">` +
        bgRect +
        `<path fill="${escapeXmlAttr(dark)}" d="${paths.join('')}"/>` +
        `</svg>`
      );
    }

    return {
      encode,
      encodeQR: encode,
      toSVG,
      toSvg: toSVG,
      getVersionSpec,
    };
  }
);
