/* ==========================================================================
   Hương Việt — Authentic Vietnamese Dish Preferences & Toppings Catalog
   Universal CommonJS (Node.js) + Browser Global (window.HVModifiers)
   ========================================================================== */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (typeof window === 'object' && window) {
    window.HVModifiers = api;
  }
  if (root) {
    root.HVModifiers = api;
  }
})(
  typeof globalThis !== 'undefined'
    ? globalThis
    : typeof self !== 'undefined'
    ? self
    : this,
  function () {
    'use strict';

    // Canonical modifier definitions (server-validated prices; 0 = Miễn phí)
    const ALL_MODIFIERS = [
      // --- Preferences (Khẩu vị · Miễn phí) ---
      { id: 'no-hanh', label: 'Không hành', price: 0, kind: 'pref', excl: ['nhieu-hanh'] },
      { id: 'no-hanh-tay', label: 'Không hành tây', price: 0, kind: 'pref' },
      { id: 'nhieu-hanh', label: 'Thêm nhiều hành', price: 0, kind: 'pref', excl: ['no-hanh'] },
      { id: 'no-rau-thom', label: 'Không rau thơm / ngò', price: 0, kind: 'pref' },
      { id: 'no-tuong-ot', label: 'Không tương ớt / không cay', price: 0, kind: 'pref', excl: ['them-cay'] },
      { id: 'them-cay', label: 'Thêm ớt cay', price: 0, kind: 'pref', excl: ['no-tuong-ot'] },
      { id: 'no-gia', label: 'Không giá trụng', price: 0, kind: 'pref' },
      { id: 'it-banh', label: 'Ít bánh phở / ít bún', price: 0, kind: 'pref' },
      { id: 'nuoc-trong', label: 'Nước trong (ít béo)', price: 0, kind: 'pref', excl: ['nuoc-beo'] },
      { id: 'nuoc-beo', label: 'Nước béo ngậy', price: 0, kind: 'pref', excl: ['nuoc-trong'] },
      { id: 'no-do-chua', label: 'Không đồ chua / dưa góp', price: 0, kind: 'pref' },
      { id: 'doi-nuoc-mam', label: 'Đổi mắm tôm sang nước mắm', price: 0, kind: 'pref' },
      { id: 'nuoc-cham-rieng', label: 'Nước chấm để riêng', price: 0, kind: 'pref' },
      { id: 'no-mo-hanh', label: 'Không mỡ hành', price: 0, kind: 'pref', excl: ['them-mo-hanh'] },
      { id: 'them-mo-hanh', label: 'Thêm nhiều mỡ hành', price: 0, kind: 'pref', excl: ['no-mo-hanh'] },
      { id: 'it-com', label: 'Ít cơm', price: 0, kind: 'pref' },
      { id: 'trung-chin-ky', label: 'Trứng chín kỹ', price: 0, kind: 'pref' },
      { id: 'no-pate-bo', label: 'Không pate / sốt bơ', price: 0, kind: 'pref' },
      { id: 'no-dau-phong', label: 'Không đậu phộng (lạc)', price: 0, kind: 'pref' },
      { id: 'it-da', label: 'Ít đá', price: 0, kind: 'pref', excl: ['khong-da', 'da-rieng'] },
      { id: 'da-rieng', label: 'Đá để riêng', price: 0, kind: 'pref', excl: ['it-da', 'khong-da'] },
      { id: 'khong-da', label: 'Không đá', price: 0, kind: 'pref', excl: ['it-da', 'da-rieng'] },
      { id: 'it-ngot', label: 'Ít ngọt', price: 0, kind: 'pref', excl: ['khong-duong'] },
      { id: 'khong-duong', label: 'Không đường', price: 0, kind: 'pref', excl: ['it-ngot'] },

      // --- Free & Paid Toppings (Topping & Món ăn kèm) ---
      { id: 'top-rau-gia-free', label: 'Thêm rau sống & giá trụng', price: 0, kind: 'topping' },
      { id: 'top-chanh-ot-free', label: 'Thêm chanh tươi & ớt cắt', price: 0, kind: 'topping' },
      { id: 'top-quay-gion', label: 'Quẩy giòn nóng (3 chiếc)', price: 10000, kind: 'topping' },
      { id: 'top-trung-chan', label: 'Trứng gà ta chần', price: 10000, kind: 'topping' },
      { id: 'top-them-pho-bun', label: 'Thêm bánh phở / bún tươi', price: 10000, kind: 'topping' },
      { id: 'top-tiet-hot-ga', label: 'Chén tiết hột gà', price: 12000, kind: 'topping' },
      { id: 'top-them-thit-bo', label: 'Thêm thịt bò (tái / nạm)', price: 25000, kind: 'topping' },

      { id: 'top-rau-song-free', label: 'Thêm rổ rau sống tươi', price: 0, kind: 'topping' },
      { id: 'top-dau-mo-ran', label: 'Thêm đậu mơ rán giòn', price: 12000, kind: 'topping' },
      { id: 'top-nem-ran', label: 'Nem cua bể rán (1 chiếc)', price: 18000, kind: 'topping' },
      { id: 'top-them-cha-thit', label: 'Thêm phần chả / thịt nướng', price: 25000, kind: 'topping' },

      { id: 'top-canh-free', label: 'Thêm chén canh nóng', price: 0, kind: 'topping' },
      { id: 'top-trung-opla', label: 'Trứng ốp la lòng đào', price: 10000, kind: 'topping' },
      { id: 'top-com-them', label: 'Thêm chén cơm nóng', price: 10000, kind: 'topping' },
      { id: 'top-bi-thinh', label: 'Bì thính trộn', price: 12000, kind: 'topping' },
      { id: 'top-cha-trung', label: 'Chả trứng hấp', price: 15000, kind: 'topping' },
      { id: 'top-suon-nuong', label: 'Sườn nướng mật ong thêm', price: 30000, kind: 'topping' },

      { id: 'top-do-chua-free', label: 'Thêm rau cuốn & đồ chua', price: 0, kind: 'topping' },
      { id: 'top-banh-mi-gion', label: 'Thêm ổ bánh mì giòn', price: 8000, kind: 'topping' },
      { id: 'top-pate-gan', label: 'Thêm pate gan nhà làm', price: 12000, kind: 'topping' },
      { id: 'top-cha-lua', label: 'Thêm chả lụa / giò lụa', price: 15000, kind: 'topping' },

      { id: 'top-rau-cuon-free', label: 'Thêm rau thơm & dưa leo', price: 0, kind: 'topping' },
      { id: 'top-banh-trang', label: 'Thêm bánh tráng cuốn & bún', price: 8000, kind: 'topping' },
      { id: 'top-banh-da-vung', label: 'Bánh đa vừng nướng giòn', price: 12000, kind: 'topping' },

      { id: 'top-tac-chanh-free', label: 'Thêm lát chanh / tắc tươi', price: 0, kind: 'topping' },
      { id: 'top-tran-chau-dua', label: 'Trân châu dừa giòn', price: 8000, kind: 'topping' },
      { id: 'top-hanh-nhan', label: 'Hạnh nhân lát rang bơ', price: 8000, kind: 'topping' },
      { id: 'top-thach-khuc-bach', label: 'Thêm thạch / khúc bạch', price: 10000, kind: 'topping' },
      { id: 'top-kem-cot-dua', label: 'Thêm kem cốt dừa béo', price: 10000, kind: 'topping' },

      // --- Beer & Liquor (Bia & Rượu · Đồ nhậu kèm) ---
      { id: 'uop-lanh-sau', label: 'Ướp lạnh sâu', price: 0, kind: 'pref', excl: ['khong-da'] },
      { id: 'them-ly-da', label: 'Thêm ly đá riêng', price: 0, kind: 'pref', excl: ['khong-da'] },
      { id: 'top-lac-rang-free', label: 'Lạc (đậu phộng) rang muối', price: 0, kind: 'topping' },
      { id: 'top-xo-da', label: 'Thêm xô đá ướp chai', price: 10000, kind: 'topping' },
      { id: 'top-coc-xoai-dam', label: 'Cóc non / xoài dầm chua cay', price: 25000, kind: 'topping' },
      { id: 'top-cut-lon-me', label: 'Trứng cút lộn xào me', price: 35000, kind: 'topping' },
      { id: 'top-kho-muc', label: 'Khô mực xé nướng than', price: 55000, kind: 'topping' },
    ];

    const BY_ID = new Map(ALL_MODIFIERS.map((m) => [m.id, m]));

    function pick(ids) {
      return ids.map((id) => BY_ID.get(id)).filter(Boolean);
    }

    function getDishProfile(dish) {
      const id = String(dish?.id || '').toLowerCase();
      const cat = String(dish?.cat || '').toLowerCase();
      const tab = String(dish?.tab || '').toLowerCase();

      // Beer & Traditional Liquor (Bia & Rượu)
      if (
        tab.includes('bia') ||
        tab.includes('rượu') ||
        cat.includes('bia') ||
        cat.includes('rượu') ||
        id.startsWith('bia-') ||
        id.startsWith('ruou-')
      ) {
        return {
          prefTitle: 'Tùy chọn phục vụ (Miễn phí)',
          toppingTitle: 'Mồi nhắm & Đồ kèm (Miễn phí / Có tính phí)',
          prefs: pick(['uop-lanh-sau', 'them-ly-da', 'da-rieng', 'khong-da']),
          toppings: pick([
            'top-lac-rang-free',
            'top-tac-chanh-free',
            'top-xo-da',
            'top-coc-xoai-dam',
            'top-cut-lon-me',
            'top-kho-muc',
          ]),
        };
      }

      // Drink & Dessert
      if (tab.includes('uống') || tab.includes('tráng miệng') || cat.includes('cà phê') || cat.includes('chè')) {
        const isDessert =
          cat.includes('chè') ||
          cat.includes('ngọt') ||
          id.includes('che-') ||
          id.includes('flan') ||
          id.includes('sua-chua');
        return {
          prefTitle: isDessert ? 'Tùy chọn khẩu vị (Miễn phí)' : 'Tùy chọn đá & độ ngọt (Miễn phí)',
          toppingTitle: 'Thêm Topping (Miễn phí / Có tính phí)',
          prefs: pick(
            isDessert
              ? ['it-da', 'khong-da', 'it-ngot']
              : ['it-da', 'da-rieng', 'khong-da', 'it-ngot', 'khong-duong']
          ),
          toppings: pick(
            isDessert
              ? ['top-tran-chau-dua', 'top-hanh-nhan', 'top-thach-khuc-bach', 'top-kem-cot-dua']
              : ['top-tac-chanh-free', 'top-tran-chau-dua', 'top-thach-khuc-bach', 'top-kem-cot-dua']
          ),
        };
      }

      // Phở cuốn / Phở xào (dry phở dishes)
      if (id === 'pho-cuon' || id === 'pho-xao') {
        return {
          prefTitle: 'Tùy chọn khẩu vị (Miễn phí)',
          toppingTitle: 'Thêm Topping & Ăn kèm',
          prefs: pick(['no-hanh', 'nhieu-hanh', 'no-rau-thom', 'no-tuong-ot', 'them-cay', 'nuoc-cham-rieng']),
          toppings: pick(['top-rau-song-free', 'top-nem-ran', 'top-them-thit-bo']),
        };
      }

      // Phở nước
      if (cat.includes('phở') || id.startsWith('pho-')) {
        return {
          prefTitle: 'Tùy chọn khẩu vị (Miễn phí)',
          toppingTitle: 'Thêm Topping & Ăn kèm',
          prefs: pick([
            'no-hanh',
            'no-hanh-tay',
            'nhieu-hanh',
            'no-rau-thom',
            'no-gia',
            'no-tuong-ot',
            'them-cay',
            'it-banh',
            'nuoc-trong',
            'nuoc-beo',
          ]),
          toppings: pick([
            'top-rau-gia-free',
            'top-chanh-ot-free',
            'top-quay-gion',
            'top-trung-chan',
            'top-them-pho-bun',
            'top-tiet-hot-ga',
            'top-them-thit-bo',
          ]),
        };
      }

      // Bún (Bún bò Huế, Bún riêu, Bún chả, Bún đậu, Bún thịt nướng)
      if (cat.includes('bún') || id.startsWith('bun-') || tab.includes('phở & bún')) {
        const isSoupBun = id === 'bun-bo-hue' || id === 'bun-rieu';
        const isBunDau = id === 'bun-dau';
        const prefs = isSoupBun
          ? ['no-hanh', 'nhieu-hanh', 'no-rau-thom', 'no-gia', 'no-tuong-ot', 'them-cay', 'it-banh', 'nuoc-trong']
          : [
              'no-hanh',
              'nhieu-hanh',
              'no-rau-thom',
              'no-tuong-ot',
              'them-cay',
              'no-do-chua',
              ...(isBunDau ? ['doi-nuoc-mam'] : []),
              'nuoc-cham-rieng',
            ];
        const toppings = isSoupBun
          ? [
              'top-rau-gia-free',
              'top-chanh-ot-free',
              'top-quay-gion',
              'top-trung-chan',
              'top-them-pho-bun',
              'top-them-thit-bo',
            ]
          : [
              'top-rau-song-free',
              'top-them-pho-bun',
              'top-dau-mo-ran',
              'top-nem-ran',
              'top-them-cha-thit',
            ];
        return {
          prefTitle: 'Tùy chọn khẩu vị (Miễn phí)',
          toppingTitle: 'Thêm Topping & Ăn kèm',
          prefs: pick(prefs),
          toppings: pick(toppings),
        };
      }

      // Cơm
      if (cat.includes('cơm') || id.startsWith('com-')) {
        return {
          prefTitle: 'Tùy chọn khẩu vị (Miễn phí)',
          toppingTitle: 'Thêm Topping & Ăn kèm',
          prefs: pick([
            'no-mo-hanh',
            'them-mo-hanh',
            'no-tuong-ot',
            'them-cay',
            'no-do-chua',
            'it-com',
            'trung-chin-ky',
            'nuoc-cham-rieng',
          ]),
          toppings: pick([
            'top-canh-free',
            'top-trung-opla',
            'top-com-them',
            'top-bi-thinh',
            'top-cha-trung',
            'top-suon-nuong',
          ]),
        };
      }

      // Bánh Việt (Bánh mì, Bánh xèo, Bánh cuốn, Bánh mì chảo)
      if (cat.includes('bánh') || id.startsWith('banh-') || tab.includes('cơm & bánh')) {
        return {
          prefTitle: 'Tùy chọn khẩu vị (Miễn phí)',
          toppingTitle: 'Thêm Topping & Ăn kèm',
          prefs: pick([
            'no-hanh',
            'nhieu-hanh',
            'no-rau-thom',
            'no-tuong-ot',
            'them-cay',
            'no-do-chua',
            'no-pate-bo',
            'nuoc-cham-rieng',
          ]),
          toppings: pick([
            'top-do-chua-free',
            'top-banh-mi-gion',
            'top-trung-opla',
            'top-pate-gan',
            'top-cha-lua',
          ]),
        };
      }

      // Khai vị & Món nhậu (default savory)
      return {
        prefTitle: 'Tùy chọn khẩu vị (Miễn phí)',
        toppingTitle: 'Thêm Topping & Ăn kèm',
        prefs: pick([
          'no-hanh',
          'nhieu-hanh',
          'no-rau-thom',
          'no-tuong-ot',
          'them-cay',
          'no-dau-phong',
          'nuoc-cham-rieng',
        ]),
        toppings: pick(['top-rau-cuon-free', 'top-chanh-ot-free', 'top-banh-trang', 'top-banh-da-vung']),
      };
    }

    /**
     * Resolves an array of modifier IDs or modifier objects against canonical server definitions.
     * Prevents price tampering while preserving clean structured badges.
     */
    function normalizeModifiers(rawList) {
      if (!Array.isArray(rawList) || rawList.length === 0) return [];
      const seen = new Set();
      const out = [];
      for (let i = 0; i < rawList.length && out.length < 20; i++) {
        const entry = rawList[i];
        const rawId = typeof entry === 'string' ? entry.trim() : String(entry?.id || '').trim();
        if (!rawId || seen.has(rawId)) continue;
        const canonical = BY_ID.get(rawId);
        if (canonical) {
          seen.add(canonical.id);
          out.push({
            id: canonical.id,
            label: canonical.label,
            price: canonical.price,
            kind: canonical.kind,
          });
        }
      }
      return out;
    }

    function calcExtraPrice(modifiers) {
      const list = normalizeModifiers(modifiers);
      let extra = 0;
      for (let i = 0; i < list.length; i++) {
        extra += Number(list[i].price) || 0;
      }
      return extra;
    }

    function formatVndShort(n) {
      const val = Math.round(Number(n) || 0);
      if (val <= 0) return 'Miễn phí';
      return '+' + val.toLocaleString('vi-VN') + 'đ';
    }

    /**
     * Builds a readable summary string combining preferences, toppings, and custom chef note
     * (used as fallback in plain-text receipts/exports while UI screens render structured badges).
     */
    function formatNoteWithModifiers(modifiers, customNote) {
      const list = normalizeModifiers(modifiers);
      const prefs = list.filter((m) => m.kind === 'pref').map((m) => m.label);
      const tops = list
        .filter((m) => m.kind === 'topping')
        .map((m) => (m.price > 0 ? `+ ${m.label} (+${Math.round(m.price / 1000)}k)` : `+ ${m.label}`));
      const cleanCustom = String(customNote || '').trim();
      const parts = [];
      if (prefs.length) parts.push(prefs.join(', '));
      if (tops.length) parts.push(tops.join(', '));
      if (cleanCustom) parts.push(cleanCustom);
      return parts.join(' | ');
    }

    function parseModifiersJson(raw) {
      if (Array.isArray(raw)) return normalizeModifiers(raw);
      if (typeof raw === 'string' && raw.trim().startsWith('[')) {
        try {
          return normalizeModifiers(JSON.parse(raw));
        } catch (_) {}
      }
      return [];
    }

    const ALLERGENS = [
      { id: 'spicy', label: 'Cay', short: 'Cay', icon: 'flame', severity: 'warn' },
      { id: 'peanut', label: 'Đậu phộng', short: 'Đậu phộng', icon: 'nut', severity: 'danger' },
      { id: 'shellfish', label: 'Hải sản / Tôm', short: 'Hải sản', icon: 'shrimp', severity: 'danger' },
      { id: 'fish_sauce', label: 'Nước mắm / Cá', short: 'Nước mắm', icon: 'fish', severity: 'info' },
      { id: 'gluten', label: 'Gluten', short: 'Gluten', icon: 'wheat', severity: 'warn' },
      { id: 'dairy', label: 'Sữa', short: 'Sữa', icon: 'milk', severity: 'info' },
      { id: 'egg', label: 'Trứng', short: 'Trứng', icon: 'egg', severity: 'warn' },
      { id: 'vegetarian', label: 'Món chay', short: 'Chay', icon: 'leaf', severity: 'ok' },
    ];

    const ALLERGEN_BY_ID = new Map(ALLERGENS.map((a) => [a.id, a]));
    const ALLERGEN_ORDER = ALLERGENS.map((a) => a.id);

    function normalizeAllergens(raw) {
      let arr = [];
      if (Array.isArray(raw)) {
        arr = raw;
      } else if (typeof raw === 'string') {
        const t = raw.trim();
        if (t.startsWith('[')) {
          try {
            const parsed = JSON.parse(t);
            if (Array.isArray(parsed)) arr = parsed;
          } catch (_) {}
        } else if (t) {
          arr = t.split(',');
        }
      }
      const set = new Set();
      for (let i = 0; i < arr.length; i++) {
        const id = String(arr[i] && typeof arr[i] === 'object' ? arr[i].id : arr[i] || '').trim().toLowerCase();
        if (id && ALLERGEN_BY_ID.has(id)) set.add(id);
      }
      return ALLERGEN_ORDER.filter((id) => set.has(id));
    }

    return {
      ALL_MODIFIERS,
      ALLERGENS,
      getAllergenById: (id) => ALLERGEN_BY_ID.get(String(id || '').trim().toLowerCase()) || null,
      normalizeAllergens,
      getModifierById: (id) => BY_ID.get(String(id || '').trim()) || null,
      getDishProfile,
      normalizeModifiers,
      calcExtraPrice,
      formatVndShort,
      formatNoteWithModifiers,
      parseModifiersJson,
    };
  }
);
