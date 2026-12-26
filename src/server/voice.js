/* ==========================================================================
   Hương Việt — Vietnamese Voice Bump Matcher (src/server/voice.js)
   Universal CommonJS (Node.js) + Browser Global (window.HVVoice)
   Zero external dependencies · Wake-phrase gating · Diacritic-insensitive ASR
   Vietnamese spoken numerals · Anti-ambiguity Levenshtein + token scoring
   ========================================================================== */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (typeof window === 'object' && window) {
    window.HVVoice = api;
  }
  if (root) {
    root.HVVoice = api;
  }
})(
  typeof globalThis !== 'undefined'
    ? globalThis
    : typeof self !== 'undefined'
    ? self
    : this,
  function () {
    'use strict';

    const DEFAULT_WAKE_PHRASES = Object.freeze([
      'ra đồ',
      'đáp đồ',
      'lên món',
      'xong món',
      'bếp xong',
    ]);

    const ACTIVE_STATUSES = new Set(['pending', 'cooking', 'preparing']);
    const MIN_DISH_SCORE = 0.45;
    const AMBIGUITY_DELTA = 0.08;

    const SINGLE_DIGITS = Object.freeze({
      khong: 0,
      mot: 1,
      hai: 2,
      ba: 3,
      bon: 4,
      tu: 4,
      nam: 5,
      lam: 5,
      sau: 6,
      bay: 7,
      tam: 8,
      chin: 9,
    });

    const TENS_WORDS = Object.freeze({
      hai: 20,
      ba: 30,
      bon: 40,
      tu: 40,
      nam: 50,
      sau: 60,
      bay: 70,
      tam: 80,
      chin: 90,
    });

    /**
     * Lowercases, strips Vietnamese diacritics (NFD + đ -> d), removes punctuation,
     * and collapses whitespace.
     */
    function normalizeVi(str) {
      if (str === null || str === undefined) return '';
      return String(str)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/[^a-z0-9\s]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    }

    /**
     * Parses a Vietnamese spoken number or ASCII digits (0..99) starting at startIdx.
     * Returns { value, consumed } or null.
     */
    function parseVietnameseNumberFromTokens(tokens, startIdx) {
      if (!Array.isArray(tokens) || startIdx >= tokens.length) return null;
      const t0 = tokens[startIdx];
      const t1 = startIdx + 1 < tokens.length ? tokens[startIdx + 1] : null;
      const t2 = startIdx + 2 < tokens.length ? tokens[startIdx + 2] : null;

      // Pure numeric token: "05", "5", "12", "99"
      if (/^\d{1,2}$/.test(t0)) {
        const n = parseInt(t0, 10);
        if (n >= 0 && n <= 99) {
          return { value: n, consumed: 1 };
        }
        return null;
      }

      // "linh năm" / "lẻ năm" / "không năm" -> 5
      if ((t0 === 'linh' || t0 === 'le' || t0 === 'khong') && t1 && Object.prototype.hasOwnProperty.call(SINGLE_DIGITS, t1)) {
        return { value: SINGLE_DIGITS[t1], consumed: 2 };
      }

      // "mười" / "mười một" .. "mười chín"
      if (t0 === 'muoi') {
        if (t1 && Object.prototype.hasOwnProperty.call(SINGLE_DIGITS, t1) && SINGLE_DIGITS[t1] > 0) {
          return { value: 10 + SINGLE_DIGITS[t1], consumed: 2 };
        }
        return { value: 10, consumed: 1 };
      }

      // "hai mươi" .. "chín mươi" (+ optional unit 1..9)
      if (Object.prototype.hasOwnProperty.call(TENS_WORDS, t0) && t1 === 'muoi') {
        const base = TENS_WORDS[t0];
        if (t2 && Object.prototype.hasOwnProperty.call(SINGLE_DIGITS, t2) && SINGLE_DIGITS[t2] > 0) {
          return { value: base + SINGLE_DIGITS[t2], consumed: 3 };
        }
        return { value: base, consumed: 2 };
      }

      // Colloquial shorthand: "hai lăm" -> 25, "ba tư" -> 34 (only when t1 is 'lam'/'tu' or non-zero unit? Wait: avoid eating dish name like "hai pho"!)
      if (
        Object.prototype.hasOwnProperty.call(TENS_WORDS, t0) &&
        t1 &&
        (t1 === 'lam' || t1 === 'mot')
      ) {
        return { value: TENS_WORDS[t0] + SINGLE_DIGITS[t1], consumed: 2 };
      }

      // Single digit word: "không" .. "chín"
      if (Object.prototype.hasOwnProperty.call(SINGLE_DIGITS, t0)) {
        return { value: SINGLE_DIGITS[t0], consumed: 1 };
      }

      return null;
    }

    /**
     * Converts a Vietnamese spoken number or digit string (0..99) to an integer, or null.
     */
    function parseVietnameseNumber(text) {
      const norm = normalizeVi(text);
      if (!norm) return null;
      const tokens = norm.split(' ');
      const parsed = parseVietnameseNumberFromTokens(tokens, 0);
      if (!parsed) return null;
      return parsed.value;
    }

    /**
     * Normalizes wake phrase list from array or comma-separated string.
     */
    function normalizeWakePhrases(wakePhrases) {
      const rawList = Array.isArray(wakePhrases)
        ? wakePhrases
        : typeof wakePhrases === 'string'
        ? wakePhrases.split(',')
        : DEFAULT_WAKE_PHRASES;
      const out = [];
      for (let i = 0; i < rawList.length; i++) {
        const norm = normalizeVi(rawList[i]);
        if (norm) out.push(norm);
      }
      // Longest first so more specific phrases match before shorter substrings
      out.sort((a, b) => b.length - a.length);
      return out.length > 0 ? out : DEFAULT_WAKE_PHRASES.map(normalizeVi);
    }

    /**
     * Finds the first matching wake phrase on word boundaries inside a normalized transcript.
     */
    function findWakePhrase(normTranscript, wakeList) {
      const padded = ` ${normTranscript} `;
      for (let i = 0; i < wakeList.length; i++) {
        const phrase = wakeList[i];
        const needle = ` ${phrase} `;
        const idx = padded.indexOf(needle);
        if (idx !== -1) {
          const tail = padded.slice(idx + needle.length).trim();
          return { wakePhrase: phrase, tail };
        }
      }
      return null;
    }

    /**
     * Extracts table number and remaining dish query from the command tail after wake phrase.
     */
    function extractTableAndDish(tail) {
      const tokens = tail ? tail.split(' ').filter(Boolean) : [];
      if (tokens.length === 0) return null;

      for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];

        // Attached forms: "ban05", "ban5", "so8", "b05", "b5"
        const attached = /^(?:ban|so|b)(\d{1,2})$/.exec(tok);
        if (attached) {
          const num = parseInt(attached[1], 10);
          if (num >= 1 && num <= 99) {
            const dishQuery = tokens.slice(i + 1).join(' ').trim();
            return { tableNumber: num, dishQuery };
          }
        }

        // Standard forms: "ban <number>" or "so <number>"
        if (tok === 'ban' || tok === 'so') {
          const parsed = parseVietnameseNumberFromTokens(tokens, i + 1);
          if (parsed && parsed.value >= 1 && parsed.value <= 99) {
            const dishStart = i + 1 + parsed.consumed;
            const dishQuery = tokens.slice(dishStart).join(' ').trim();
            return { tableNumber: parsed.value, dishQuery };
          }
        }
      }

      return null;
    }

    /**
     * Canonicalizes a table code for comparison (e.g. "B05", "05", "5" -> "5").
     */
    function canonicalTableNumber(code) {
      const norm = normalizeVi(code).replace(/\s+/g, '');
      const m = /(?:ban|b|so)?0*(\d{1,2})$/.exec(norm);
      if (m) return parseInt(m[1], 10);
      return null;
    }

    /**
     * Formats a table number into standard Hương Việt code (e.g. 5 -> "B05", 12 -> "B12").
     */
    function formatTableCode(num) {
      const n = Number(num);
      if (!Number.isInteger(n) || n <= 0) return '';
      return `B${String(n).padStart(2, '0')}`;
    }

    /**
     * Computes standard Levenshtein edit distance between two strings.
     */
    function levenshtein(a, b) {
      const sa = String(a || '').slice(0, 240);
      const sb = String(b || '').slice(0, 240);
      const la = sa.length;
      const lb = sb.length;
      if (la === 0) return lb;
      if (lb === 0) return la;

      let prev = new Array(lb + 1);
      let curr = new Array(lb + 1);
      for (let j = 0; j <= lb; j++) prev[j] = j;

      for (let i = 1; i <= la; i++) {
        curr[0] = i;
        const ca = sa.charCodeAt(i - 1);
        for (let j = 1; j <= lb; j++) {
          const cost = ca === sb.charCodeAt(j - 1) ? 0 : 1;
          const del = prev[j] + 1;
          const ins = curr[j - 1] + 1;
          const sub = prev[j - 1] + cost;
          curr[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
        }
        const tmp = prev;
        prev = curr;
        curr = tmp;
      }
      return prev[lb];
    }

    function levSimilarity(a, b) {
      const maxLen = Math.max(a.length, b.length);
      if (maxLen === 0) return 1;
      return 1 - levenshtein(a, b) / maxLen;
    }

    /**
     * Scores how well a normalized spoken dish query matches a normalized menu dish name.
     * Combines exact/substring containment, fuzzy token recall, token Jaccard, and Levenshtein similarity.
     * Returns score in [0..1].
     */
    function scoreDishMatch(queryNorm, nameNorm) {
      if (!queryNorm || !nameNorm) return 0;
      if (queryNorm === nameNorm) return 1;

      const qTokens = queryNorm.split(' ').filter(Boolean);
      const nTokens = nameNorm.split(' ').filter(Boolean);
      if (qTokens.length === 0 || nTokens.length === 0) return 0;

      // Fuzzy token recall (how many spoken query tokens match a dish token)
      let recallSum = 0;
      const matchedNameIdx = new Set();
      for (let i = 0; i < qTokens.length; i++) {
        const qt = qTokens[i];
        let bestTok = 0;
        let bestIdx = -1;
        for (let j = 0; j < nTokens.length; j++) {
          const nt = nTokens[j];
          const sim = qt === nt ? 1 : levSimilarity(qt, nt);
          if (sim > bestTok) {
            bestTok = sim;
            bestIdx = j;
          }
        }
        if (bestTok >= 0.72) {
          recallSum += bestTok;
          if (bestIdx >= 0) matchedNameIdx.add(bestIdx);
        }
      }
      const recall = recallSum / qTokens.length;
      const precision = matchedNameIdx.size / nTokens.length;
      const lev = levSimilarity(queryNorm, nameNorm);

      // Word-boundary substring containment bonus
      const paddedName = ` ${nameNorm} `;
      const paddedQuery = ` ${queryNorm} `;
      const isWholePhraseSub =
        paddedName.includes(paddedQuery) ||
        (queryNorm.length >= 4 && paddedQuery.includes(paddedName));
      const isRawSub = !isWholePhraseSub && (nameNorm.includes(queryNorm) || queryNorm.includes(nameNorm));

      let score = recall * 0.5 + precision * 0.2 + lev * 0.3;
      if (isWholePhraseSub) {
        score = Math.max(score, 0.55 + recall * 0.3 + Math.min(0.15, precision * 0.15));
      } else if (isRawSub) {
        score = Math.min(1, score + 0.08);
      }

      return Math.max(0, Math.min(1, Number(score.toFixed(4))));
    }

    /**
     * Strips leading filler words spoken between table number and dish name (e.g. "món", "xong", "đã").
     */
    function cleanDishQuery(rawQuery) {
      const tokens = normalizeVi(rawQuery).split(' ').filter(Boolean);
      const leadingFillers = new Set(['mon', 'cai', 'to', 'dia', 'ly', 'phan', 'xong', 'da', 'la', 'ra']);
      let idx = 0;
      while (idx < tokens.length - 1 && leadingFillers.has(tokens[idx])) {
        idx++;
      }
      return tokens.slice(idx).join(' ').trim();
    }

    /**
     * Matches a Vietnamese ASR transcript against active KDS items with strict
     * wake-phrase, confidence, table, and anti-ambiguity guards.
     */
    function matchVoiceCommand(
      transcript,
      {
        activeItems = [],
        wakePhrases = DEFAULT_WAKE_PHRASES,
        minConfidence = 0.65,
        confidence = 1,
      } = {}
    ) {
      const safeTranscript = String(transcript || '').slice(0, 240);
      const norm = normalizeVi(safeTranscript);
      if (!norm) {
        return { matched: false, reason: 'NO_WAKE_PHRASE' };
      }

      const wakeList = normalizeWakePhrases(wakePhrases);
      const wakeHit = findWakePhrase(norm, wakeList);
      if (!wakeHit) {
        return { matched: false, reason: 'NO_WAKE_PHRASE' };
      }

      const confNum = Number(confidence);
      const minConfNum = Number(minConfidence);
      if (Number.isFinite(confNum) && Number.isFinite(minConfNum) && confNum < minConfNum) {
        return {
          matched: false,
          reason: 'LOW_CONFIDENCE',
          wakePhrase: wakeHit.wakePhrase,
          confidence: confNum,
          minConfidence: minConfNum,
        };
      }

      const extracted = extractTableAndDish(wakeHit.tail);
      if (!extracted) {
        return {
          matched: false,
          reason: 'NO_TABLE',
          wakePhrase: wakeHit.wakePhrase,
        };
      }

      const tableNum = extracted.tableNumber;
      const defaultTableCode = formatTableCode(tableNum);
      const dishQuery = cleanDishQuery(extracted.dishQuery);

      // Filter strictly to active items belonging to this table
      const items = Array.isArray(activeItems) ? activeItems : [];
      const tableItems = [];
      let matchedTableCode = defaultTableCode;

      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!it || typeof it !== 'object') continue;
        const status = String(it.status || '').trim().toLowerCase();
        if (!ACTIVE_STATUSES.has(status)) continue;
        const itTableNum = canonicalTableNumber(it.table_code || it.tableCode || '');
        if (itTableNum === tableNum) {
          tableItems.push(it);
          if (it.table_code) matchedTableCode = String(it.table_code);
          else if (it.tableCode) matchedTableCode = String(it.tableCode);
        }
      }

      if (!dishQuery || tableItems.length === 0) {
        return {
          matched: false,
          reason: 'NO_DISH_MATCH',
          tableCode: matchedTableCode,
          dishQuery,
          wakePhrase: wakeHit.wakePhrase,
        };
      }

      const scored = [];
      for (let i = 0; i < tableItems.length; i++) {
        const item = tableItems[i];
        const rawName = item.dish_name || item.dishName || item.name || item.title || '';
        const nameNorm = normalizeVi(rawName);
        if (!nameNorm) continue;
        const score = scoreDishMatch(dishQuery, nameNorm);
        if (score >= MIN_DISH_SCORE) {
          scored.push({
            item,
            nameNorm,
            dishName: String(rawName),
            score,
          });
        }
      }

      if (scored.length === 0) {
        return {
          matched: false,
          reason: 'NO_DISH_MATCH',
          tableCode: matchedTableCode,
          dishQuery,
          wakePhrase: wakeHit.wakePhrase,
        };
      }

      scored.sort((a, b) => b.score - a.score);
      const best = scored[0];

      // Find highest-scoring candidate with a DIFFERENT normalized dish name
      let runnerUp = null;
      for (let i = 1; i < scored.length; i++) {
        if (scored[i].nameNorm !== best.nameNorm) {
          runnerUp = scored[i];
          break;
        }
      }

      if (runnerUp && best.score - runnerUp.score < AMBIGUITY_DELTA) {
        return {
          matched: false,
          reason: 'AMBIGUOUS',
          tableCode: matchedTableCode,
          dishQuery,
          wakePhrase: wakeHit.wakePhrase,
          candidates: [
            { item: best.item, dishName: best.dishName, score: best.score },
            { item: runnerUp.item, dishName: runnerUp.dishName, score: runnerUp.score },
          ],
        };
      }

      return {
        matched: true,
        tableCode: matchedTableCode,
        dishQuery,
        score: best.score,
        item: best.item,
        wakePhrase: wakeHit.wakePhrase,
      };
    }

    return {
      DEFAULT_WAKE_PHRASES,
      normalizeVi,
      parseVietnameseNumber,
      scoreDishMatch,
      matchVoiceCommand,
    };
  }
);
