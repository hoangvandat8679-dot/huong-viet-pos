/* =========================================================
   Hương Việt — scroll story, live menu stock, booking & QR table ordering
   ========================================================= */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
const vnd = (n) => Math.round(Number(n) || 0).toLocaleString("vi-VN") + "đ";
const pad2 = (n) => String(n).padStart(2, "0");
const fmtTime = (mins) => `${pad2(Math.floor(mins / 60))}:${pad2(mins % 60)}`;
const isoDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const isMobile = () => matchMedia("(max-width: 820px)").matches;
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const isBackendMode = location.protocol === "http:" || location.protocol === "https:";

const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC_MAP[c]);
const fold = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "d").toLowerCase();

/* ---------------- seed fallback data (also powers offline build.py) ---------------- */
const CANONICAL_TABS = ["Phở & Bún", "Cơm & Bánh", "Khai vị & Món nhậu", "Đồ uống & Tráng miệng", "Bia & Rượu"];
let MENU = [
  { tab: "Phở & Bún", cols: [
    { title: "Phở", items: [
      ["pho-bo", "Phở bò tái", "1 tô", 65000],
      ["pho-chin", "Phở bò chín", "1 tô", 65000],
      ["pho-ga", "Phở gà ta", "1 tô", 60000],
      ["pho-cuon", "Phở cuốn", "5 cuốn", 70000],
      ["pho-xao", "Phở xào bò", "1 đĩa", 75000],
    ]},
    { title: "Bún", items: [
      ["bun-cha", "Bún chả Hà Nội", "1 phần", 55000],
      ["bun-bo-hue", "Bún bò Huế", "1 tô", 65000],
      ["bun-rieu", "Bún riêu cua", "1 tô", 55000],
      ["bun-thit-nuong", "Bún thịt nướng", "1 tô", 55000],
      ["bun-dau", "Bún đậu mắm tôm", "1 mẹt", 60000],
    ]},
  ]},
  { tab: "Cơm & Bánh", cols: [
    { title: "Cơm", items: [
      ["com-tam", "Cơm tấm sườn bì trứng", "1 đĩa", 60000],
      ["com-ga", "Cơm gà Hội An", "1 đĩa", 65000],
      ["com-chien", "Cơm chiên Dương Châu", "1 đĩa", 60000],
      ["com-nieu", "Cơm niêu cá kho tộ", "2 người", 120000],
    ]},
    { title: "Bánh", items: [
      ["banh-mi", "Bánh mì thịt nướng", "1 ổ", 30000],
      ["banh-mi-chao", "Bánh mì chảo", "1 chảo", 55000],
      ["banh-xeo", "Bánh xèo miền Tây", "2 cái", 70000],
      ["banh-cuon", "Bánh cuốn Thanh Trì", "1 đĩa", 45000],
    ]},
  ]},
  { tab: "Khai vị & Món nhậu", cols: [
    { title: "Cuốn & Gỏi", items: [
      ["goi-cuon", "Gỏi cuốn tôm thịt", "4 cuốn", 45000],
      ["cha-gio", "Chả giò", "6 cuốn", 50000],
      ["goi-ngo-sen", "Gỏi ngó sen tôm thịt", "1 đĩa", 75000],
      ["nem-lui", "Nem lụi Huế", "6 xiên", 65000],
    ]},
    { title: "Món nhậu", items: [
      ["cha-ca", "Chả cá Lã Vọng", "1 chảo", 145000],
      ["oc-len", "Ốc len xào dừa", "1 đĩa", 85000],
      ["muc-nuong", "Mực nướng sa tế", "1 con", 120000],
      ["bo-la-lot", "Bò lá lốt", "8 cuốn", 70000],
    ]},
  ]},
  { tab: "Đồ uống & Tráng miệng", cols: [
    { title: "Đồ uống", items: [
      ["cf-sua-da", "Cà phê sữa đá", "1 ly", 30000],
      ["cf-trung", "Cà phê trứng", "1 ly", 45000],
      ["tra-chanh", "Trà chanh", "1 ly", 20000],
      ["nuoc-mia", "Nước mía tắc", "1 ly", 25000],
    ]},
    { title: "Tráng miệng", items: [
      ["che-ba-mau", "Chè ba màu", "1 ly", 30000],
      ["banh-flan", "Bánh flan caramel", "1 hũ", 25000],
      ["che-khuc-bach", "Chè khúc bạch", "1 chén", 40000],
      ["sua-chua-nep", "Sữa chua nếp cẩm", "1 hũ", 30000],
    ]},
  ]},
  { tab: "Bia & Rượu", cols: [
    { title: "Bia lạnh", items: [
      ["bia-hoi-ha-noi", "Bia hơi Hà Nội", "1 cốc 330ml", 20000],
      ["bia-saigon-xanh", "Bia Sài Gòn Special", "1 chai 330ml", 30000],
      ["bia-tiger-bac", "Bia Tiger Crystal (Bạc)", "1 lon 330ml", 35000],
      ["bia-333", "Bia 333", "1 lon 330ml", 28000],
      ["bia-thap-tuoi", "Tháp bia tươi 3 lít", "1 tháp 3L", 280000],
    ]},
    { title: "Rượu truyền thống", items: [
      ["ruou-nep-cai", "Rượu nếp cái hoa vàng", "1 nậm 500ml", 110000],
      ["ruou-tao-meo", "Rượu táo mèo Tây Bắc", "1 bình 500ml", 120000],
      ["ruou-mo-yen-tu", "Rượu mơ vàng Yên Tử", "1 bình 500ml", 125000],
      ["ruou-chuoi-hot", "Rượu chuối hột rừng", "1 bình 500ml", 115000],
      ["ruou-ba-kich", "Rượu ba kích tím", "1 bình 500ml", 135000],
    ]},
  ]},
];

const ITEMS = {};
const KNOWN_ITEMS = {};
const DESC = {
  "pho-bo": "Nước dùng xương bò ninh 12 tiếng, bò tái hồng, bánh phở mềm, hành lá và rau thơm.",
  "pho-chin": "Bắp bò, nạm chín mềm thái mỏng, nước dùng trong và ngọt thanh.",
  "pho-ga": "Gà ta luộc xé, nước dùng gà vàng trong, lá chanh thái chỉ.",
  "pho-cuon": "Bánh phở cuộn bò xào và rau thơm, chấm nước mắm chua ngọt.",
  "pho-xao": "Phở xào bò với cải ngọt, hành tây, thơm mùi chảo gang.",
  "bun-cha": "Chả viên và ba chỉ nướng than hoa, nước mắm đu đủ, bún rối, rau sống.",
  "bun-bo-hue": "Nước dùng sả ớt cay nồng, bắp bò, giò heo, chả Huế, sợi bún to.",
  "bun-rieu": "Riêu cua đồng, cà chua, đậu phụ rán, bún tươi, thêm chút mắm tôm.",
  "bun-thit-nuong": "Thịt nướng mật ong, chả giò, rau thơm, đậu phộng, mỡ hành.",
  "bun-dau": "Bún lá, đậu rán giòn, thịt luộc, chả cốm, rau kinh giới, mắm tôm.",
  "com-tam": "Sườn nướng mật ong, bì, trứng ốp la, mỡ hành và nước mắm kẹo.",
  "com-ga": "Cơm nghệ vàng, gà xé, gỏi đu đủ hành tây và rau răm.",
  "com-chien": "Cơm chiên tôm, lạp xưởng, trứng, đậu Hà Lan, cà rốt.",
  "com-nieu": "Nồi cơm niêu cháy giòn, cá kho tộ tiêu, canh chua. Phần cho 2 người.",
  "banh-mi": "Vỏ giòn, ruột xốp, pa-tê, thịt nướng, đồ chua, dưa leo và ngò.",
  "banh-mi-chao": "Chảo gang trứng ốp la, pa-tê, xíu mại, xúc xích, kèm bánh mì nóng.",
  "banh-xeo": "Vỏ giòn vàng nghệ, nhân tôm thịt giá, cuốn cải bẹ xanh và rau rừng.",
  "banh-cuon": "Bánh mỏng nhân thịt mộc nhĩ, hành phi, chả lụa, nước chấm.",
  "goi-cuon": "Tôm, thịt luộc, bún, rau thơm cuốn bánh tráng, chấm tương đậu phộng.",
  "cha-gio": "Chả giò vỏ giòn rụm, nhân thịt tôm mộc nhĩ, kèm rau sống.",
  "goi-ngo-sen": "Ngó sen giòn, tôm, thịt ba chỉ, rau thơm, đậu phộng, bánh phồng tôm.",
  "nem-lui": "Thịt nướng xiên que sả, cuốn bánh tráng, chấm tương gan đậu phộng.",
  "cha-ca": "Cá ướp nghệ đảo cùng thì là, hành lá trên chảo nóng, ăn với bún và mắm tôm.",
  "oc-len": "Ốc len xào nước cốt dừa béo ngậy, rau răm và ớt.",
  "muc-nuong": "Mực nguyên con nướng sa tế, chấm muối ớt xanh.",
  "bo-la-lot": "Bò băm cuốn lá lốt nướng than, mỡ hành, đậu phộng, mắm nêm.",
  "cf-sua-da": "Phin cà phê Robusta đậm, sữa đặc và đá.",
  "cf-trung": "Cà phê nóng phủ kem trứng đánh bông béo mịn kiểu Hà Nội.",
  "tra-chanh": "Trà xanh, chanh tươi, đá mát lạnh.",
  "nuoc-mia": "Mía ép tươi, tắc và đá.",
  "che-ba-mau": "Đậu đỏ, đậu xanh, thạch lá dứa, nước cốt dừa, đá bào.",
  "banh-flan": "Flan trứng mềm mịn, caramel đắng nhẹ, thêm chút cà phê.",
  "che-khuc-bach": "Khúc bạch ba màu, vải, hạnh nhân rang, nước đường phèn.",
  "sua-chua-nep": "Sữa chua nhà làm, nếp cẩm dẻo thơm, nước cốt dừa.",
  "bia-hoi-ha-noi": "Bia hơi tươi rót cốc thuỷ tinh bọt dày chuẩn phố cổ Hà Nội, mát sảng khoái kèm lạc luộc.",
  "bia-saigon-xanh": "Bia Sài Gòn Special chai xanh lùn ướp lạnh sâu, thơm hoa bia dịu êm, phục vụ kèm ly đá.",
  "bia-tiger-bac": "Bia Tiger Crystal lon bạc ướp lạnh -1°C sảng khoái, hậu vị sạch, rất hợp đồ nướng hải sản.",
  "bia-333": "Bia 333 lon trắng đỏ quen thuộc, vị lager đậm đà đặc trưng miền Nam.",
  "bia-thap-tuoi": "Tháp bia tươi kèm lõi đá giữ lạnh cho bàn nhóm 4–6 người, tặng kèm lạc rang.",
  "ruou-nep-cai": "Rượu nếp cái hoa vàng ủ men thuốc bắc thủ công trong nậm sành Bát Tràng, thơm êm dịu.",
  "ruou-tao-meo": "Rượu ngâm táo mèo rừng Tây Bắc trong bình thuỷ tinh, chua chát dịu, hậu ngọt thanh.",
  "ruou-mo-yen-tu": "Rượu mơ vàng Yên Tử ủ chum màu hổ phách, vị chua ngọt thơm nồng, hợp cả nam và nữ.",
  "ruou-chuoi-hot": "Rượu chuối hột rừng thái lát ngâm lâu năm, màu nâu cánh gián đậm đà chuẩn vị nhậu Việt.",
  "ruou-ba-kich": "Rượu ba kích tím Quảng Ninh ngâm rễ tươi, sắc tím đặc trưng, thơm nồng và êm hậu.",
};

// the five signature dishes have cut-out plates; every other item has its own photo
const CUTOUT = { "pho-bo": "pho_bo", "bun-cha": "bun_cha", "banh-mi": "banh_mi", "goi-cuon": "goi_cuon", "com-tam": "com_tam" };
const SAFE_IMG_URL_RE = /^(?:data:image\/(?:webp|png|jpeg|jpg);base64,[a-z0-9+/=\s]+|https?:\/\/[^\s<>"']+|\/images\/[^\s<>"']+)$/i;
const isSafeImgUrl = (url) => {
  if (!url || typeof url !== "string") return false;
  const s = url.trim();
  if (!s || s.includes("..") || s.includes("\\")) return false;
  return SAFE_IMG_URL_RE.test(s);
};
const imgSrc = (key) => {
  if (!key) return (window.IMG && window.IMG.pho_bo) || "images/pho_bo.webp";
  const s = String(key).trim();
  if (window.IMG && window.IMG[s]) return window.IMG[s];
  if (/^(https?:|data:|\/)/i.test(s)) {
    return isSafeImgUrl(s) ? s : ((window.IMG && window.IMG.pho_bo) || "images/pho_bo.webp");
  }
  if (s.includes("..") || s.includes("\\")) return (window.IMG && window.IMG.pho_bo) || "images/pho_bo.webp";
  if (s.startsWith("images/")) return s;
  if (/\.(webp|png|jpe?g|gif)$/i.test(s)) return `images/${s}`;
  return `images/${s.replace(/[^A-Za-z0-9_/-]/g, "") || "pho_bo"}.webp`;
};

const dishImgSrc = (it) => {
  if (!it) return imgSrc("");
  const custom = typeof it.image_url === "string" ? it.image_url.trim() : "";
  if (custom && isSafeImgUrl(custom)) return custom;
  return imgSrc(it.key || it.image_key);
};

MENU.forEach((t) => t.cols.forEach((c) => c.items.forEach(([id, name, portion, price]) => {
  const entry = {
    id, name, portion, price, tab: t.tab, cat: c.title, desc: DESC[id] || "",
    key: CUTOUT[id] || `menu/${id}`, image_url: null, cut: !!CUTOUT[id], available: true, active: true,
  };
  ITEMS[id] = entry;
  KNOWN_ITEMS[id] = entry;
})));
// static images in the page (hero tray layers, evening scene, seating) use the same image keys
$$("img[data-img]").forEach((im) => { im.src = imgSrc(im.dataset.img); });

const DISHES = [
  { id: "pho-bo", name: "Phở Bò", region: "Hà Nội · Miền Bắc", portion: "1 tô lớn", img: "pho_bo",
    desc: "Nước dùng ninh xương bò 12 tiếng với quế, hồi, thảo quả và gừng nướng. Bánh phở mềm, bò tái hồng, hành lá, rau thơm." },
  { id: "bun-cha", name: "Bún Chả", region: "Hà Nội · Miền Bắc", portion: "1 phần", img: "bun_cha",
    desc: "Chả viên và ba chỉ nướng than hoa, ngâm nước mắm chua ngọt với đu đủ xanh. Ăn kèm bún rối và rổ rau sống." },
  { id: "banh-mi", name: "Bánh Mì", region: "Sài Gòn · Miền Nam", portion: "1 ổ", img: "banh_mi",
    desc: "Vỏ giòn rụm, ruột xốp nhẹ, kẹp pa-tê, thịt nướng, đồ chua, dưa leo, ngò và ớt. Món đường phố vang danh thế giới." },
  { id: "goi-cuon", name: "Gỏi Cuốn", region: "Nam Bộ · Miền Nam", portion: "4 cuốn", img: "goi_cuon",
    desc: "Tôm tươi, thịt luộc, bún và rau thơm cuộn trong bánh tráng mỏng, chấm tương đậu phộng béo bùi. Thanh và mát." },
  { id: "com-tam", name: "Cơm Tấm", region: "Sài Gòn · Miền Nam", portion: "1 đĩa", img: "com_tam",
    desc: "Hạt tấm dẻo thơm, sườn nướng mật ong cháy cạnh, bì, trứng ốp la, mỡ hành và chén nước mắm kẹo đậm đà." },
];

const getItem = (id) => ITEMS[id] || KNOWN_ITEMS[id];
const isAvail = (it) => Boolean(it && it.available !== false && it.available !== 0 && it.active !== false && it.active !== 0);

/* ---------------- booking basket: dish id -> number of portions ---------------- */
const picked = new Map();
const basketTotal = (cart) => [...cart].reduce((s, [id, q]) => s + (getItem(id)?.price || 0) * q, 0);
const basketCount = (cart) => [...cart.values()].reduce((s, q) => s + q, 0);
function setQty(cart, id, q) {
  if (q > 0) cart.set(id, q); else cart.delete(id);
}
function renderPicked() {
  const n = basketCount(picked);
  $("#header-count").textContent = n || "";
  $("#mb-count").textContent = n || "";
  $$(".item").forEach((b) => {
    const id = b.dataset.id;
    const it = getItem(id);
    const avail = isAvail(it);
    const q = picked.get(id) || 0;
    b.classList.toggle("added", q > 0);
    b.classList.toggle("sold-out", !avail);
    if (!avail) b.setAttribute("aria-disabled", "true");
    else b.removeAttribute("aria-disabled");
    b.querySelector(".pl").textContent = q ? `×${q}` : avail ? "+" : "Hết";
  });
  updateDishAdd();
  const ul = $("#picked-list");
  ul.innerHTML = "";
  picked.forEach((q, id) => {
    const it = getItem(id);
    if (!it) return;
    const li = document.createElement("li");
    li.innerHTML = `<span class="pk-name">${esc(it.name)} <b>×${q}</b></span><button type="button" aria-label="Bỏ ${esc(it.name)}">✕</button>`;
    li.querySelector(".pk-name").onclick = () => openSheet(id, "book");
    li.querySelector("button").onclick = () => { setQty(picked, id, 0); toast(`Đã bỏ ${it.name}`); renderPicked(); };
    ul.appendChild(li);
  });
  $("#picked-empty").hidden = n > 0;
  $("#total").textContent = vnd(basketTotal(picked));
}

/* ---------------- toast ---------------- */
let toastT;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove("show"), 2400);
}

/* ---------------- dish slides ---------------- */
const platesEl = $("#plates");
const plateEls = DISHES.map((d, i) => {
  const f = document.createElement("figure");
  f.className = "plate";
  f.innerHTML = `<img src="${imgSrc(d.img)}" alt="${esc(d.name)}" ${i ? 'loading="lazy"' : ""} draggable="false">`;
  platesEl.appendChild(f);
  const b = document.createElement("button");
  b.setAttribute("aria-label", d.name);
  b.id = `dish-dot-${i}`;
  b.onclick = () => scrollToDish(i);
  $("#dish-index").appendChild(b);
  return f;
});
let activeDish = -1;
function setDish(i) {
  if (i === activeDish) return;
  const first = activeDish === -1;
  activeDish = i;
  const copy = $("#dish-copy");
  const apply = () => {
    const d = DISHES[i];
    const it = getItem(d.id);
    $("#dish-region").textContent = d.region;
    $("#dish-name").textContent = d.name;
    $("#dish-portion").textContent = d.portion;
    $("#dish-price").textContent = vnd(it ? it.price : 60000);
    $("#dish-desc").textContent = d.desc;
    updateDishAdd();
    copy.classList.remove("swap");
  };
  $$("#dish-index button").forEach((b, k) => b.classList.toggle("on", k === i));
  if (first) return apply();
  copy.classList.add("swap");
  clearTimeout(setDish.t);
  setDish.t = setTimeout(apply, 280);
}
function updateDishAdd() {
  if (activeDish < 0) return;
  const id = DISHES[activeDish].id;
  const it = getItem(id);
  const avail = isAvail(it);
  const q = picked.get(id) || 0;
  const b = $("#dish-add");
  b.classList.toggle("added", q > 0);
  b.classList.toggle("sold-out", !avail);
  b.querySelector(".plus").textContent = !avail && !q ? "✕" : q ? `×${q}` : "+";
  b.querySelector(".label").textContent = !avail && !q ? "Tạm hết món" : q ? `Đã chọn ${q} suất — sửa` : "Thêm vào đặt bàn";
}
$("#dish-add").onclick = () => {
  const id = DISHES[activeDish].id;
  if (!isAvail(getItem(id)) && !picked.has(id)) {
    toast("Món này tạm hết — vui lòng chọn món khác");
    return;
  }
  openSheet(id, "book");
};

const N = DISHES.length;
const DISH_END = 0.9; // the last plate settles at 90% of the section and rests there until it scrolls away
// plate 0 is already resting when the section docks, so the hand-off from the hero never shows an empty stage
const dishSpan = (p) => (p / DISH_END) * (N - 1);
function scrollToDish(i) {
  const g = geo.dishes;
  const y = g.top + (g.h - geo.stickyH) * clamp((i / (N - 1)) * DISH_END);
  scrollTo({ top: Math.round(y), behavior: reduced ? "auto" : "smooth" });
}

/* ---------------- scroll engine ----------------
   Native browser scrolling handles all wheel/trackpad/touch input on the compositor thread.
   Section offsets are cached on resize, and scroll-driven transforms are
   only recomputed in one requestAnimationFrame after a scroll/resize — never in an endless loop, and
   without reading layout (getBoundingClientRect) while writing styles. */
const sec = { hero: $("#hero"), dishes: $("#dishes"), evening: $("#evening") };
const heroWord = $("#hero-word"), heroTray = $("#hero-tray");
const eveMedia = $("#evening-media"), eveImg = $("#evening-media img");
const storyTime = $("#story-time"), miniHour = $("#mini-hour"), miniMin = $("#mini-min");
const scrollBarEl = $("#scroll-bar"), headerEl = $("#header"), pillEl = $("#scroll-pill");
const themeMeta = $('meta[name="theme-color"]');
const stageEls = { "hero-a": $("#hero-a"), "hero-b": $("#hero-b"), "eve-a": $("#eve-a"), "eve-b": $("#eve-b") };
const geo = { vh: innerHeight, vw: innerWidth, mob: isMobile(), docMax: 1, stickyH: innerHeight,
  hero: { top: 0, h: 1 }, dishes: { top: 0, h: 1 }, evening: { top: 0, h: 1 } };
const last = { "hero-a": true };

// progress 0..1 through a pinned section, from cached geometry and the current scroll position
const prog = (g, y) => clamp((y - g.top) / Math.max(1, g.h - geo.stickyH));
// is any part of the section on screen?
const near = (g, y) => y + geo.vh > g.top && y < g.top + g.h;
function show(id, on) {
  if (last[id] === on) return;
  last[id] = on;
  stageEls[id].classList.toggle("show", on);
}

/* Lay out the parts of the pinned scenes whose size depends on the text above/below them
   (only on resize — the per-frame code never reads layout). */
const rootStyle = document.documentElement.style;
function layoutScenes() {
  const hh = headerEl.offsetHeight;
  rootStyle.setProperty("--hh", `${hh}px`);
  const stickyH = geo.stickyH;
  const bar = $(".mobile-bar");
  // (a fixed element has no offsetParent, so check its computed display instead)
  const barH = bar && getComputedStyle(bar).display !== "none" ? bar.offsetHeight + 24 : 0;
  rootStyle.setProperty("--bar-h", `${barH}px`);
  if (geo.mob && geo.vh > geo.vw * 0.9) {
    // portrait phone/tablet: leave breathing room above dish text and account for rotated tray bounds
    const copyEl = $("#dish-copy");
    const copyTop = copyEl.offsetTop;
    const safeTop = Math.min(copyTop, stickyH - barH - 46 - Math.max(copyEl.offsetHeight, geo.vh < 700 ? 170 : 196));
    rootStyle.setProperty("--plate-zone", `${Math.max(120, safeTop - hh - 20)}px`);
    // hero tray sits under the headline, shrunk to fit (including ~7deg rotation padding) without rising into buttons
    const copy = $(".hero-copy");
    const copyBottom = copy.offsetTop + Math.max(stageEls["hero-a"].offsetHeight, stageEls["hero-b"].offsetHeight);
    const rotPad = Math.round(geo.vw * 0.045);
    const free = Math.max(96, stickyH - barH - copyBottom - 16 - rotPad);
    const w = Math.min(free / 0.5625, Math.min(geo.vw * 1.0, 760));
    rootStyle.setProperty("--tray-w", `${Math.round(w)}px`);
    const top = copyBottom + 10 + rotPad + (free - w * 0.5625) / 2;
    rootStyle.setProperty("--tray-top", `${Math.round(top)}px`);
  }
}

function measure() {
  geo.vh = innerHeight; geo.vw = innerWidth; geo.mob = isMobile();
  geo.stickyH = sec.hero.firstElementChild.offsetHeight || geo.vh; // 100svh on phones
  layoutScenes();
  for (const k in sec) geo[k] = { top: sec[k].offsetTop, h: sec[k].offsetHeight };
  geo.docMax = Math.max(1, document.documentElement.scrollHeight - geo.vh);
}

let ticking = false;
function requestFrame() {
  if (ticking) return;
  ticking = true;
  requestAnimationFrame(frame);
}

function frame() {
  ticking = false;
  const y = scrollY, vh = geo.vh, mob = geo.mob;

  /* global: story clock + scroll bar + theme */
  const t = clamp(y / geo.docMax);
  const mins = Math.round((600 + t * 780) / 5) * 5; // 10:00 → 23:00
  if (mins !== last.mins) {
    last.mins = mins;
    storyTime.textContent = fmtTime(mins);
    const h = Math.floor(mins / 60), m = mins % 60;
    miniHour.setAttribute("transform", `rotate(${((h % 12) + m / 60) * 30} 12 12)`);
    miniMin.setAttribute("transform", `rotate(${m * 6} 12 12)`);
  }
  scrollBarEl.style.transform = `scaleY(${t.toFixed(4)})`;
  // night falls when the evening scene has (almost) docked — not while the last day plate is still on screen
  const night = geo.evening.top - y < vh * 0.15;
  if (last.night !== night) {
    last.night = night;
    document.body.classList.toggle("night", night);
    themeMeta.setAttribute("content", night ? "#171110" : "#e9e4da");
  }
  const scrolled = y > 30;
  if (last.scrolled !== scrolled) { last.scrolled = scrolled; headerEl.classList.toggle("scrolled", scrolled); }

  /* 1. hero */
  if (near(geo.hero, y)) {
    const hp = prog(geo.hero, y);
    heroWord.style.transform = `translate3d(${(-hp * 6).toFixed(3)}vw, ${(-hp * 8).toFixed(3)}vh, 0)`;
    heroWord.style.opacity = (1 - 0.6 * smooth(0.3, 0.9, hp)).toFixed(3); // stays as a faint backdrop
    const tx = mob ? -hp * 4 : hp * 2, ty = mob ? -hp * 3 : -hp * 9;
    heroTray.style.transform = `translate3d(${tx.toFixed(3)}vw, ${ty.toFixed(3)}vh, 0) rotate(${(-7 + hp * 7).toFixed(3)}deg) scale(${(1 + hp * 0.08).toFixed(4)})`;
    show("hero-a", hp < 0.42);
    show("hero-b", hp >= 0.42);
    const pill = hp < 0.08 ? "1" : "0";
    if (last.pill !== pill) { last.pill = pill; pillEl.style.opacity = pill; }
  }

  /* 2. dish slides — eased with plateaus so each plate rests (driven directly by the scroll position) */
  if (near(geo.dishes, y)) {
    const dp = prog(geo.dishes, y);
    const raw = clamp(dishSpan(dp), 0, N - 1);
    const base = Math.floor(raw), frac = raw - base;
    const cur = raw >= N - 1 ? N - 1 : base + smooth(0.2, 0.8, frac);
    plateEls.forEach((el, i) => {
      const d = cur - i; // <0 upcoming, 0 resting, >0 gone
      let x = 0, yy = 0, r = 0, s = 1, o = 1;
      if (d < 0) { // enters from the right, spinning
        const k = clamp(-d, 0, 1.2);
        x = k * (mob ? 100 : 62); yy = k * (mob ? 4 : 14); r = k * 110; s = 1 - k * 0.12;
        o = d < -1.15 ? 0 : 1;
      } else if (d > 0) { // leaves up and to the left
        const k = clamp(d, 0, 1.2);
        x = -k * (mob ? 100 : 36); yy = -k * (mob ? 6 : 78); r = -k * 70; s = 1 - k * 0.25;
        o = 1 - smooth(0.5, 1, k);
      }
      el.style.transform = `translate3d(${x.toFixed(3)}vw, ${yy.toFixed(3)}vh, 0) rotate(${r.toFixed(2)}deg) scale(${s.toFixed(4)})`;
      el.style.opacity = o.toFixed(3);
      el.style.zIndex = 10 - Math.round(Math.abs(d) * 2);
    });
    setDish(clamp(Math.round(cur), 0, N - 1));
  }

  /* 3. evening — card opens into a full-bleed night scene (transform only, stays on the compositor) */
  if (near(geo.evening, y)) {
    const ep = prog(geo.evening, y);
    const open = smooth(0, 0.42, ep);
    const s = lerp(mob ? 0.86 : 0.9, 1, open);
    eveMedia.style.transform = `scale(${s.toFixed(4)})`;
    const rad = Math.round(lerp(28, 0, open) / s);
    if (last.rad !== rad) { last.rad = rad; eveMedia.style.borderRadius = `${rad}px`; }
    eveImg.style.transform = `scale(${lerp(1.12, 1.02, ep).toFixed(4)})`;
    // copy is already there while the scene slides in, so the hand-off is never a picture-only frame
    show("eve-a", geo.evening.top - y < vh * 0.55 && ep < 0.58);
    show("eve-b", ep >= 0.58);
  }
}

function relayout() { measure(); requestFrame(); }
addEventListener("scroll", requestFrame, { passive: true });
addEventListener("resize", relayout);
addEventListener("load", relayout);
if ("ResizeObserver" in window) new ResizeObserver(relayout).observe(document.body);
if (document.fonts && document.fonts.ready) document.fonts.ready.then(relayout);
measure();
frame();

/* ---------------- menu ---------------- */
const tabsEl = $("#menu-tabs"), gridEl = $("#menu-grid");
let currentTabIdx = 0;

function renderMenuTabs() {
  tabsEl.innerHTML = "";
  MENU.forEach((t, i) => {
    const b = document.createElement("button");
    b.className = "tab"; b.role = "tab"; b.id = `tab-${i}`; b.textContent = t.tab;
    b.setAttribute("aria-selected", i === currentTabIdx);
    b.onclick = () => {
      renderTab(i, true);
      tabsEl.scrollTo({ left: Math.max(0, b.offsetLeft - tabsEl.offsetLeft - 24), behavior: reduced ? "auto" : "smooth" });
    };
    tabsEl.appendChild(b);
  });
}

function renderTab(ti, animate = true) {
  currentTabIdx = clamp(ti, 0, Math.max(0, MENU.length - 1));
  $$(".tab", tabsEl).forEach((b, k) => b.setAttribute("aria-selected", k === currentTabIdx));
  const tabObj = MENU[currentTabIdx];
  if (!tabObj) { gridEl.innerHTML = ""; return; }
  gridEl.innerHTML = tabObj.cols.map((colBuckets) => `
    <div class="menu-col">
      ${colBuckets.map((c) => `
        <h3>${esc(c.title)}</h3>
        ${c.items.map(([id]) => {
          const it = ITEMS[id];
          if (!it) return "";
          const avail = isAvail(it);
          return `<button class="item${avail ? "" : " sold-out"}" id="item-${esc(id)}" data-id="${esc(id)}" aria-haspopup="dialog"${avail ? "" : ' aria-disabled="true"'}>
            <span class="nm">${esc(it.name)}${avail ? "" : '<em class="so-tag">Hết món</em>'}<small>${esc(it.portion)}</small></span>
            <span class="pr">${vnd(it.price)}</span>
            <span class="pl" aria-hidden="true">${avail ? "+" : "Hết"}</span>
          </button>`;
        }).join("")}
      `).join("")}
    </div>`).join("");
  if (animate) {
    gridEl.classList.remove("fade"); void gridEl.offsetWidth; gridEl.classList.add("fade");
  }
  $$(".item", gridEl).forEach((b) => {
    b.onclick = () => {
      const id = b.dataset.id;
      const it = getItem(id);
      if (!isAvail(it) && !picked.has(id)) {
        toast("Món này tạm hết — vui lòng chọn món khác");
        return;
      }
      popFollower();
      openSheet(id, "book");
    };
    b.onpointerenter = () => setFollower(b.dataset.id);
  });
  renderPicked();
}

// Normalize initial MENU cols into 2-column bucket structure
MENU = MENU.map((t) => ({ tab: t.tab, cols: t.cols.map((c) => [c]) }));
renderMenuTabs();
renderTab(0, false);

/* image that follows the cursor across the menu.
   It floats over the *other* column at the pointer's height, so it never covers the dish being pointed at. */
const follower = $("#follower"), followerImg = $("img", follower);
const fpos = { x: 0, y: 0, tx: 0, ty: 0, rot: 0, raf: 0, fresh: true };
function setFollower(id) {
  const it = ITEMS[id];
  if (!it) { follower.classList.remove("on"); return; }
  const src = dishImgSrc(it);
  if (followerImg.getAttribute("src") !== src) followerImg.setAttribute("src", src);
  follower.classList.toggle("photo", !it.cut);
  follower.classList.add("on");
}
function hideFollower() { follower.classList.remove("on"); fpos.fresh = true; }
function popFollower() {
  follower.classList.add("pop");
  setTimeout(() => follower.classList.remove("pop"), 260);
}
function followLoop() {
  fpos.raf = 0;
  const dx = fpos.tx - fpos.x, dy = fpos.ty - fpos.y;
  fpos.x += dx * 0.2; fpos.y += dy * 0.2;
  fpos.rot = lerp(fpos.rot, clamp(dx * 0.04, -12, 12), 0.2);
  follower.style.transform = `translate3d(${fpos.x.toFixed(1)}px, ${fpos.y.toFixed(1)}px, 0) rotate(${fpos.rot.toFixed(2)}deg)`;
  if (Math.abs(dx) + Math.abs(dy) > 0.5 || Math.abs(fpos.rot) > 0.05) fpos.raf = requestAnimationFrame(followLoop);
}
$("#menu").addEventListener("pointermove", (e) => {
  const row = e.target.closest(".item");
  if (!row || e.pointerType === "touch") { hideFollower(); return; }
  const col = row.closest(".menu-col");
  const cols = $$(".menu-col", gridEl);
  const other = cols.length > 1 ? cols[cols.indexOf(col) === 0 ? 1 : 0] : null;
  const fw = follower.offsetWidth, fh = follower.offsetHeight;
  const ref = (other || col).getBoundingClientRect();
  fpos.tx = ref.left + ref.width / 2 - fw / 2;
  fpos.ty = clamp(e.clientY - fh / 2, 8, innerHeight - fh - 8);
  if (fpos.fresh) { fpos.x = fpos.tx; fpos.y = fpos.ty; fpos.fresh = false; }
  if (!fpos.raf) fpos.raf = requestAnimationFrame(followLoop);
});
$("#menu").addEventListener("pointerleave", hideFollower);

/* ---------------- seating (space + booking stay in sync) ---------------- */
const SPACE = {
  garden: { title: "Hay ngồi dưới<br>gốc đa.", desc: "Sân vườn lát gạch đỏ, mái ngói rêu phong và cây đa trăm tuổi treo đầy đèn lồng. Nhận nhóm đến 40 khách.", cap: "Sân vườn · 40 chỗ" },
  indoor: { title: "Hoặc trong<br>gian nhà gỗ.", desc: "Gạch bông, bình phong gỗ chạm và đèn mây ấm áp kiểu Đông Dương. Có phòng riêng cho 12 khách.", cap: "Trong nhà · 60 chỗ" },
};
let where = "garden";
function setWhere(w) {
  where = w;
  $$("#space-seg button").forEach((b) => b.setAttribute("aria-checked", b.dataset.where === w));
  $$(".space-media img").forEach((im) => im.classList.toggle("on", im.dataset.where === w));
  $$("#where-chips .chip").forEach((c) => c.classList.toggle("on", c.dataset.where === w));
  $("#space-title").innerHTML = SPACE[w].title;
  $("#space-desc").textContent = SPACE[w].desc;
  $("#space-caption").textContent = SPACE[w].cap;
}
$$("#space-seg button, #where-chips .chip").forEach((b) => (b.onclick = () => setWhere(b.dataset.where)));

/* ---------------- booking: draggable clock ---------------- */
const OPEN = 600, LAST = 1350; // 10:00 – 22:30 last seating
let bookMins = 19 * 60, handAngle = null;
const dial = $("#dial"), hand = $("#hand");

(function buildDial() {
  const NS = "http://www.w3.org/2000/svg";
  const ticks = $("#ticks"), nums = $("#numerals");
  for (let i = 0; i < 60; i++) {
    const a = (i * 6 * Math.PI) / 180, big = i % 5 === 0;
    const r1 = big ? 112 : 120, r2 = 129;
    const l = document.createElementNS(NS, "line");
    l.setAttribute("x1", 200 + r1 * Math.sin(a)); l.setAttribute("y1", 200 - r1 * Math.cos(a));
    l.setAttribute("x2", 200 + r2 * Math.sin(a)); l.setAttribute("y2", 200 - r2 * Math.cos(a));
    l.setAttribute("stroke", big ? "rgba(60,32,16,.75)" : "rgba(60,32,16,.35)");
    l.setAttribute("stroke-width", big ? 2.4 : 1.2);
    ticks.appendChild(l);
  }
  for (let n = 1; n <= 12; n++) {
    const a = (n * 30 * Math.PI) / 180;
    const tx = document.createElementNS(NS, "text");
    tx.setAttribute("x", 200 + 161 * Math.sin(a)); tx.setAttribute("y", 200 - 161 * Math.cos(a) + 9);
    tx.setAttribute("text-anchor", "middle"); tx.setAttribute("class", "dial-num");
    tx.textContent = n;
    nums.appendChild(tx);
  }
  $("#open-arc").remove();
})();

function setTime(mins) {
  bookMins = clamp(Math.round(mins / 15) * 15, OPEN, LAST);
  const txt = fmtTime(bookMins);
  $("#time-out").textContent = txt;
  $("#submit-time").textContent = txt;
  dial.setAttribute("aria-valuenow", bookMins);
  dial.setAttribute("aria-valuetext", txt);
  const a = ((bookMins % 720) / 720) * 360;
  if (handAngle === null) handAngle = a;
  else { let d = a - (((handAngle % 360) + 360) % 360); if (d > 180) d -= 360; if (d < -180) d += 360; handAngle += d; }
  hand.style.transform = `rotate(${handAngle}deg)`;
}
function angleToMins(e) {
  const r = dial.getBoundingClientRect();
  const x = e.clientX - (r.left + r.width / 2), y = e.clientY - (r.top + r.height / 2);
  let deg = (Math.atan2(x, -y) * 180) / Math.PI; if (deg < 0) deg += 360;
  const m12 = Math.round((deg * 2) / 15) * 15 % 720;
  const options = [m12, m12 + 720].filter((v) => v >= OPEN && v <= LAST);
  return options.sort((a, b) => Math.abs(a - bookMins) - Math.abs(b - bookMins))[0] ?? bookMins;
}
dial.addEventListener("pointerdown", (e) => {
  dial.setPointerCapture(e.pointerId);
  dial.classList.add("dragging");
  setTime(angleToMins(e));
});
dial.addEventListener("pointermove", (e) => { if (dial.classList.contains("dragging")) setTime(angleToMins(e)); });
const endDrag = () => dial.classList.remove("dragging");
dial.addEventListener("pointerup", endDrag);
dial.addEventListener("pointercancel", endDrag);
dial.addEventListener("keydown", (e) => {
  if (["ArrowRight", "ArrowUp"].includes(e.key)) { setTime(bookMins + 15); e.preventDefault(); }
  if (["ArrowLeft", "ArrowDown"].includes(e.key)) { setTime(bookMins - 15); e.preventDefault(); }
});
$("#time-minus").onclick = () => setTime(bookMins - 15);
$("#time-plus").onclick = () => setTime(bookMins + 15);
setTime(bookMins);

/* day chips */
const WD = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
let today = new Date();
const addDays = (n) => { const d = new Date(today); d.setDate(d.getDate() + n); return d; };
const dm = (d) => `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`;
let bookDay = { label: "Ngày mai", date: addDays(1) };
function buildDays() {
  const wrap = $("#day-chips");
  wrap.innerHTML = "";
  const opts = [["Hôm nay", addDays(0)], ["Ngày mai", addDays(1)], [`${WD[addDays(2).getDay()]} ${dm(addDays(2))}`, addDays(2)]];
  opts.forEach(([label, date], i) => {
    const c = document.createElement("button");
    c.type = "button"; c.className = "chip" + (i === 1 ? " on" : ""); c.id = `day-${i}`; c.textContent = label;
    c.onclick = () => { $$(".chip", wrap).forEach((x) => x.classList.remove("on")); c.classList.add("on"); bookDay = { label, date }; };
    wrap.appendChild(c);
  });
  const dc = document.createElement("label");
  dc.className = "chip"; dc.id = "day-custom";
  dc.innerHTML = `<input type="date" id="f-date" min="${isoDate(today)}" value="${isoDate(addDays(3))}" aria-label="Chọn ngày khác">`;
  dc.querySelector("input").onchange = (e) => {
    $$(".chip", wrap).forEach((x) => x.classList.remove("on")); dc.classList.add("on");
    const d = new Date(e.target.value + "T12:00");
    if (!Number.isNaN(d.getTime())) bookDay = { label: `${WD[d.getDay()]} ${dm(d)}`, date: d };
  };
  wrap.appendChild(dc);
}
buildDays();

/* guests */
let guests = 2;
const setGuests = (g) => { guests = clamp(g, 1, 20); $("#guest-out").textContent = guests; };
$("#guest-minus").onclick = () => setGuests(guests - 1);
$("#guest-plus").onclick = () => setGuests(guests + 1);

/* occasion (single choice, can be cleared) */
$$("#occasion-chips .chip").forEach((c) => (c.onclick = () => {
  const was = c.classList.contains("on");
  $$("#occasion-chips .chip").forEach((x) => x.classList.remove("on"));
  if (!was) c.classList.add("on");
}));

/* Resilience helpers: Idempotency-Key, Offline Outbox, Net Banner */
const SF_OUTBOX_KEY = "hv-qr-outbox";
let sfNetStatus = "online";
let sfOutboxBusy = false;
let sfActiveOrderIdem = { sig: "", key: "" };
let sfPayClaimIdem = { sig: "", key: "" };
let sfWsRetryFn = null;

/* Wave-7 config & state (declared up front to prevent TDZ before initBackend/route) */
const W7_TY_DEFAULTS = {
  truyen_thong: {
    title: "Cảm ơn Quý khách đã dùng bữa!",
    message: "Hương Việt trân trọng cảm ơn sự đồng hành của Quý khách. Chúc Quý khách một buổi tối ấm áp.",
    note: "Hẹn gặp lại Quý khách lần tới tại Hương Việt.",
  },
  hien_dai: {
    title: "Thanh toán hoàn tất",
    message: "Cảm ơn Quý khách đã lựa chọn Hương Việt. Hoá đơn đã được ghi nhận thành công.",
    note: "Rất hân hạnh được phục vụ Quý khách.",
  },
  tri_an_voucher: {
    title: "Tri ân Quý khách thân thiết!",
    message: "Hương Việt gửi tặng Quý khách mã ưu đãi cho lần ghé thăm tiếp theo.",
    note: "Áp dụng tại quầy hoặc gọi món trực tiếp tại bàn.",
  },
};

let publicSettings = {
  qr_group_session_enabled: 1,
  qr_max_party_size: 20,
  pay_at_table_enabled: 1,
  pay_split_equal_enabled: 1,
  pay_split_by_item_enabled: 1,
  thank_you_template: "truyen_thong",
  thank_you_title: "",
  thank_you_message: "",
  thank_you_note: "",
  thank_you_voucher_code: "CAMON10",
  thank_you_show_voucher: 1,
};
let groupSession = null;
let groupSkippedForTable = new Set();
let billData = null;
let payMode = "full";
let payEqualCount = 2;
let selectedPayItemIds = new Set();
let payPollTimer = null;
let groupJoinBusy = false;
let sfStablePayRef = "";
let sfStablePayRefTable = "";
let payClaimBusy = false;
const sharedQtyLocks = new Set();

function sfNewIdemKey(prefix = "qr") {
  try {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return `${prefix}-${window.crypto.randomUUID()}`;
    }
  } catch {}
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function sfReadOutbox() {
  try {
    const raw = localStorage.getItem(SF_OUTBOX_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function sfWriteOutbox(items) {
  try {
    if (!items.length) localStorage.removeItem(SF_OUTBOX_KEY);
    else localStorage.setItem(SF_OUTBOX_KEY, JSON.stringify(items.slice(-20)));
  } catch {}
  sfRenderNetBanner();
}

function sfAddOutbox(entry) {
  const items = sfReadOutbox().filter((x) => x && x.idempotencyKey !== entry.idempotencyKey);
  items.push(Object.assign({ createdAt: new Date().toISOString() }, entry));
  sfWriteOutbox(items);
}

function sfRenderNetBanner() {
  const el = $("#ov-net-banner");
  if (!el) return;
  const isBrowserOff = typeof navigator !== "undefined" && navigator.onLine === false;
  const eff = isBrowserOff ? "offline" : sfNetStatus;
  const cnt = sfReadOutbox().length;
  const show = eff === "offline" || eff === "reconnecting" || cnt > 0;
  el.hidden = !show;
  if (!show) return;
  el.classList.toggle("is-offline", eff === "offline");
  const txt = $("#ov-net-text");
  const badge = $("#ov-net-outbox");
  const btn = $("#ov-net-retry");
  if (txt) {
    if (eff === "offline") txt.textContent = "Mất kết nối mạng — đơn gửi lỗi sẽ được lưu để gửi lại";
    else if (eff === "reconnecting") txt.textContent = "Đang kết nối lại máy chủ…";
    else txt.textContent = sfOutboxBusy ? "Đang gửi lại đơn chờ…" : "Đã kết nối lại — có đơn đang chờ gửi";
  }
  if (badge) {
    badge.hidden = cnt <= 0;
    badge.textContent = `${cnt} chờ gửi lại`;
  }
  if (btn) {
    btn.textContent = eff === "online" && cnt > 0 ? "Gửi lại" : "Thử lại";
    btn.disabled = sfOutboxBusy;
  }
}

function sfSetNetStatus(next) {
  sfNetStatus = next || "online";
  sfRenderNetBanner();
}

async function sfFlushOutbox() {
  if (sfOutboxBusy) return;
  const queue = sfReadOutbox();
  if (!queue.length) return;
  sfOutboxBusy = true;
  sfRenderNetBanner();
  let sent = 0;
  try {
    for (const item of queue) {
      try {
        const res = await apiJson(item.endpoint, {
          method: item.method || "POST",
          body: item.body,
          headers: { "Idempotency-Key": item.idempotencyKey },
        });
        sfWriteOutbox(sfReadOutbox().filter((x) => x && x.idempotencyKey !== item.idempotencyKey));
        if (item.endpoint === "/api/orders" && res && res.order) {
          activeOrder = res.order;
          renderOrder();
          renderRounds();
        }
        sent++;
      } catch (err) {
        if (err && err.status === 0) break;
        if (err && err.status === 503 && err.code === "SERVICE_LOCKDOWN") {
          toast(err.message || "Nhà hàng tạm ngưng nhận đơn QR trực tuyến.");
          break;
        }
        if (err && err.status >= 400 && err.status < 500) {
          sfWriteOutbox(sfReadOutbox().filter((x) => x && x.idempotencyKey !== item.idempotencyKey));
          toast(`Đơn chờ gửi lại bị từ chối: ${err.message}`);
        } else {
          break;
        }
      }
    }
    if (sent > 0) toast(`Đã gửi lại thành công ${sent} yêu cầu chờ!`);
  } finally {
    sfOutboxBusy = false;
    sfRenderNetBanner();
  }
}

/* API helper */
async function apiJson(url, opts = {}) {
  const headers = Object.assign({ Accept: "application/json" }, opts.headers || {});
  let body = opts.body;
  if (body !== undefined && typeof body !== "string") {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 15000;
  const controller = !opts.signal && typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  let res;
  try {
    res = await fetch(url, {
      method: opts.method || "GET",
      headers,
      body,
      cache: "no-store",
      signal: opts.signal || (controller ? controller.signal : undefined),
    });
  } catch (netErr) {
    if (timer) clearTimeout(timer);
    sfSetNetStatus("offline");
    const isTimeout = netErr && netErr.name === "AbortError";
    const err = new Error(isTimeout ? "Kết nối quá chậm (hết thời gian chờ) — vui lòng thử lại." : "Mất kết nối tới máy chủ nhà hàng.");
    err.status = 0;
    err.code = isTimeout ? "TIMEOUT" : "NETWORK_ERROR";
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (sfNetStatus === "offline") sfSetNetStatus("online");
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok || (data && data.ok === false)) {
    const errObj = data && typeof data.error === "object" ? data.error : null;
    const msg = (errObj && errObj.message) || (typeof data?.error === "string" ? data.error : "") || `Yêu cầu thất bại (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    err.code = (errObj && errObj.code) || (data && data.code);
    err.details = data && data.details;
    throw err;
  }
  return data;
}

/* submit reservation */
let bookingBusy = false;
async function handleBookingSubmit(e) {
  if (e && typeof e.preventDefault === "function") e.preventDefault();
  if (bookingBusy) return;
  const name = $("#f-name"), phone = $("#f-phone");
  const cleanName = name.value.trim();
  const cleanPhone = phone.value.trim();
  const okName = cleanName.length > 1;
  const okPhone = /^[0-9 +]{9,13}$/.test(cleanPhone);
  name.classList.toggle("invalid", !okName);
  phone.classList.toggle("invalid", !okPhone);
  if (!okName || !okPhone) {
    toast(!okName ? "Cho chúng tôi biết tên của bạn nhé" : "Số điện thoại chưa đúng");
    (!okName ? name : phone).focus();
    return;
  }
  const occ = $("#occasion-chips .chip.on")?.textContent || "";
  const noteVal = $("#f-note").value.trim();
  let rsvCode = "";

  if (isBackendMode) {
    bookingBusy = true;
    try {
      const resp = await apiJson("/api/reservations", {
        method: "POST",
        body: {
          customer_name: cleanName,
          phone: cleanPhone,
          guest_count: guests,
          seating_key: where,
          zone: where === "indoor" ? "Trong nhà" : "Sân vườn",
          booking_date: isoDate(bookDay.date),
          booking_time: fmtTime(bookMins),
          occasion: occ,
          note: noteVal,
          preordered_items: [...picked].map(([item_id, qty]) => ({ item_id, qty })),
        },
      });
      rsvCode = resp?.reservation?.reservation_code || "";
    } catch (err) {
      toast(err.message || "Không thể gửi đặt bàn, vui lòng thử lại");
      bookingBusy = false;
      return;
    }
    bookingBusy = false;
  }

  const dishes = [...picked].map(([id, q]) => `${esc(getItem(id)?.name || id)} ×${q}`);
  $("#confirm-title").textContent = `Hẹn gặp ${cleanName.split(" ").pop()}!`;
  $("#confirm-body").innerHTML =
    (rsvCode ? `Mã đặt bàn: <b>${esc(rsvCode)}</b><br>` : "") +
    `Bàn cho <b>${guests} khách</b> · ${where === "garden" ? "Sân vườn" : "Trong nhà"}<br>` +
    `<b>${fmtTime(bookMins)}</b>, ${bookDay.label.toLowerCase().startsWith("t") || bookDay.label.startsWith("CN") ? esc(bookDay.label) : `${esc(bookDay.label)} (${dm(bookDay.date)})`}` +
    (occ ? ` · ${esc(occ)}` : "") +
    (dishes.length ? `<br>Món đặt trước: ${dishes.join(", ")}` : "") +
    `<br><br>Chúng tôi sẽ gọi xác nhận tới số ${esc(cleanPhone)}.`;
  $("#confirm").showModal();
}
$("#booking-form")?.addEventListener("submit", handleBookingSubmit);
$("#submit-book")?.addEventListener("click", handleBookingSubmit);
$("#confirm-close")?.addEventListener("click", () => $("#confirm")?.close());

$$("#eve-grab").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); toast("Liên kết GrabFood (minh hoạ)"); }));

renderPicked();

/* =========================================================
   Dish detail & customization sheet — photo, preferences, paid/free toppings, −/+, confirm
   (shared by the booking menu and the in-restaurant QR table ordering page)
   ========================================================= */
const sheet = $("#dish-sheet");
const serviceSheet = $("#service-sheet");
let sheetCtx = null;

// Composite cart line model for in-restaurant ordering (orderCart):
// Map<lineKey, { lineKey, itemId, qty, modifiers: [{id,label,price,kind}], customNote }>
const orderCart = new Map();
const pickedMeta = new Map();

if (!window.HVModifiers) {
  const ALL_MODIFIERS = [
    { id: "no-hanh", label: "Không hành", price: 0, kind: "pref", excl: ["nhieu-hanh"] },
    { id: "no-hanh-tay", label: "Không hành tây", price: 0, kind: "pref" },
    { id: "nhieu-hanh", label: "Thêm nhiều hành", price: 0, kind: "pref", excl: ["no-hanh"] },
    { id: "no-rau-thom", label: "Không rau thơm / ngò", price: 0, kind: "pref" },
    { id: "no-tuong-ot", label: "Không tương ớt / không cay", price: 0, kind: "pref", excl: ["them-cay"] },
    { id: "them-cay", label: "Thêm ớt cay", price: 0, kind: "pref", excl: ["no-tuong-ot"] },
    { id: "no-gia", label: "Không giá trụng", price: 0, kind: "pref" },
    { id: "it-banh", label: "Ít bánh phở / ít bún", price: 0, kind: "pref" },
    { id: "nuoc-trong", label: "Nước trong (ít béo)", price: 0, kind: "pref", excl: ["nuoc-beo"] },
    { id: "nuoc-beo", label: "Nước béo ngậy", price: 0, kind: "pref", excl: ["nuoc-trong"] },
    { id: "no-do-chua", label: "Không đồ chua / dưa góp", price: 0, kind: "pref" },
    { id: "doi-nuoc-mam", label: "Đổi mắm tôm sang nước mắm", price: 0, kind: "pref" },
    { id: "nuoc-cham-rieng", label: "Nước chấm để riêng", price: 0, kind: "pref" },
    { id: "no-mo-hanh", label: "Không mỡ hành", price: 0, kind: "pref", excl: ["them-mo-hanh"] },
    { id: "them-mo-hanh", label: "Thêm nhiều mỡ hành", price: 0, kind: "pref", excl: ["no-mo-hanh"] },
    { id: "it-com", label: "Ít cơm", price: 0, kind: "pref" },
    { id: "trung-chin-ky", label: "Trứng chín kỹ", price: 0, kind: "pref" },
    { id: "no-pate-bo", label: "Không pate / sốt bơ", price: 0, kind: "pref" },
    { id: "no-dau-phong", label: "Không đậu phộng (lạc)", price: 0, kind: "pref" },
    { id: "it-da", label: "Ít đá", price: 0, kind: "pref", excl: ["khong-da", "da-rieng"] },
    { id: "da-rieng", label: "Đá để riêng", price: 0, kind: "pref", excl: ["it-da", "khong-da"] },
    { id: "khong-da", label: "Không đá", price: 0, kind: "pref", excl: ["it-da", "da-rieng"] },
    { id: "it-ngot", label: "Ít ngọt", price: 0, kind: "pref", excl: ["khong-duong"] },
    { id: "khong-duong", label: "Không đường", price: 0, kind: "pref", excl: ["it-ngot"] },
    { id: "top-rau-gia-free", label: "Thêm rau sống & giá trụng", price: 0, kind: "topping" },
    { id: "top-chanh-ot-free", label: "Thêm chanh tươi & ớt cắt", price: 0, kind: "topping" },
    { id: "top-quay-gion", label: "Quẩy giòn nóng (3 chiếc)", price: 10000, kind: "topping" },
    { id: "top-trung-chan", label: "Trứng gà ta chần", price: 10000, kind: "topping" },
    { id: "top-them-pho-bun", label: "Thêm bánh phở / bún tươi", price: 10000, kind: "topping" },
    { id: "top-tiet-hot-ga", label: "Chén tiết hột gà", price: 12000, kind: "topping" },
    { id: "top-them-thit-bo", label: "Thêm thịt bò (tái / nạm)", price: 25000, kind: "topping" },
    { id: "top-rau-song-free", label: "Thêm rổ rau sống tươi", price: 0, kind: "topping" },
    { id: "top-dau-mo-ran", label: "Thêm đậu mơ rán giòn", price: 12000, kind: "topping" },
    { id: "top-nem-ran", label: "Nem cua bể rán (1 chiếc)", price: 18000, kind: "topping" },
    { id: "top-them-cha-thit", label: "Thêm phần chả / thịt nướng", price: 25000, kind: "topping" },
    { id: "top-canh-free", label: "Thêm chén canh nóng", price: 0, kind: "topping" },
    { id: "top-trung-opla", label: "Trứng ốp la lòng đào", price: 10000, kind: "topping" },
    { id: "top-com-them", label: "Thêm chén cơm nóng", price: 10000, kind: "topping" },
    { id: "top-bi-thinh", label: "Bì thính trộn", price: 12000, kind: "topping" },
    { id: "top-cha-trung", label: "Chả trứng hấp", price: 15000, kind: "topping" },
    { id: "top-suon-nuong", label: "Sườn nướng mật ong thêm", price: 30000, kind: "topping" },
    { id: "top-do-chua-free", label: "Thêm rau cuốn & đồ chua", price: 0, kind: "topping" },
    { id: "top-banh-mi-gion", label: "Thêm ổ bánh mì giòn", price: 8000, kind: "topping" },
    { id: "top-pate-gan", label: "Thêm pate gan nhà làm", price: 12000, kind: "topping" },
    { id: "top-cha-lua", label: "Thêm chả lụa / giò lụa", price: 15000, kind: "topping" },
    { id: "top-rau-cuon-free", label: "Thêm rau thơm & dưa leo", price: 0, kind: "topping" },
    { id: "top-banh-trang", label: "Thêm bánh tráng cuốn & bún", price: 8000, kind: "topping" },
    { id: "top-banh-da-vung", label: "Bánh đa vừng nướng giòn", price: 12000, kind: "topping" },
    { id: "top-tac-chanh-free", label: "Thêm lát chanh / tắc tươi", price: 0, kind: "topping" },
    { id: "top-tran-chau-dua", label: "Trân châu dừa giòn", price: 8000, kind: "topping" },
    { id: "top-hanh-nhan", label: "Hạnh nhân lát rang bơ", price: 8000, kind: "topping" },
    { id: "top-thach-khuc-bach", label: "Thêm thạch / khúc bạch", price: 10000, kind: "topping" },
    { id: "top-kem-cot-dua", label: "Thêm kem cốt dừa béo", price: 10000, kind: "topping" },
  ];
  const BY_ID = new Map(ALL_MODIFIERS.map((m) => [m.id, m]));
  const pick = (ids) => ids.map((id) => BY_ID.get(id)).filter(Boolean);
  const normalizeModifiers = (rawList) => {
    if (!Array.isArray(rawList) || !rawList.length) return [];
    const seen = new Set(), out = [];
    for (const entry of rawList) {
      const rawId = typeof entry === "string" ? entry.trim() : String(entry?.id || "").trim();
      if (!rawId || seen.has(rawId)) continue;
      const c = BY_ID.get(rawId);
      if (c) { seen.add(c.id); out.push({ id: c.id, label: c.label, price: c.price, kind: c.kind }); }
    }
    return out;
  };
  window.HVModifiers = {
    ALL_MODIFIERS,
    getModifierById: (id) => BY_ID.get(String(id || "").trim()) || null,
    normalizeModifiers,
    calcExtraPrice: (mods) => normalizeModifiers(mods).reduce((s, m) => s + (Number(m.price) || 0), 0),
    formatVndShort: (n) => (Math.round(Number(n) || 0) <= 0 ? "Miễn phí" : "+" + Math.round(Number(n)).toLocaleString("vi-VN") + "đ"),
    formatNoteWithModifiers: (mods, customNote) => {
      const list = normalizeModifiers(mods);
      const prefs = list.filter((m) => m.kind === "pref").map((m) => m.label);
      const tops = list.filter((m) => m.kind === "topping").map((m) => (m.price > 0 ? `+ ${m.label} (+${Math.round(m.price / 1000)}k)` : `+ ${m.label}`));
      const cn = String(customNote || "").trim();
      return [prefs.join(", "), tops.join(", "), cn].filter(Boolean).join(" | ");
    },
    getDishProfile: (dish) => {
      const id = String(dish?.id || "").toLowerCase();
      const cat = String(dish?.cat || "").toLowerCase();
      const tab = String(dish?.tab || "").toLowerCase();
      if (tab.includes("uống") || tab.includes("tráng miệng") || cat.includes("cà phê") || cat.includes("chè")) {
        const isDes = cat.includes("chè") || cat.includes("ngọt") || id.includes("che-") || id.includes("flan") || id.includes("sua-chua");
        return {
          prefTitle: isDes ? "Tùy chọn khẩu vị" : "Tùy chọn đá & độ ngọt",
          toppingTitle: "Thêm Topping (Miễn phí / Tính phí)",
          prefs: pick(isDes ? ["it-da", "khong-da", "it-ngot"] : ["it-da", "da-rieng", "khong-da", "it-ngot", "khong-duong"]),
          toppings: pick(isDes ? ["top-tran-chau-dua", "top-hanh-nhan", "top-thach-khuc-bach", "top-kem-cot-dua"] : ["top-tac-chanh-free", "top-tran-chau-dua", "top-thach-khuc-bach", "top-kem-cot-dua"]),
        };
      }
      if (id === "pho-cuon" || id === "pho-xao") {
        return {
          prefTitle: "Tùy chọn khẩu vị",
          toppingTitle: "Thêm Topping & Ăn kèm",
          prefs: pick(["no-hanh", "nhieu-hanh", "no-rau-thom", "no-tuong-ot", "them-cay", "nuoc-cham-rieng"]),
          toppings: pick(["top-rau-song-free", "top-nem-ran", "top-them-thit-bo"]),
        };
      }
      if (cat.includes("phở") || id.startsWith("pho-")) {
        return {
          prefTitle: "Tùy chọn khẩu vị",
          toppingTitle: "Thêm Topping & Ăn kèm",
          prefs: pick(["no-hanh", "no-hanh-tay", "nhieu-hanh", "no-rau-thom", "no-gia", "no-tuong-ot", "them-cay", "it-banh", "nuoc-trong", "nuoc-beo"]),
          toppings: pick(["top-rau-gia-free", "top-chanh-ot-free", "top-quay-gion", "top-trung-chan", "top-them-pho-bun", "top-tiet-hot-ga", "top-them-thit-bo"]),
        };
      }
      if (cat.includes("bún") || id.startsWith("bun-") || tab.includes("phở & bún")) {
        const isSoup = id === "bun-bo-hue" || id === "bun-rieu";
        return {
          prefTitle: "Tùy chọn khẩu vị",
          toppingTitle: "Thêm Topping & Ăn kèm",
          prefs: pick(isSoup ? ["no-hanh", "nhieu-hanh", "no-rau-thom", "no-gia", "no-tuong-ot", "them-cay", "it-banh", "nuoc-trong"] : ["no-hanh", "nhieu-hanh", "no-rau-thom", "no-tuong-ot", "them-cay", "no-do-chua", ...(id === "bun-dau" ? ["doi-nuoc-mam"] : []), "nuoc-cham-rieng"]),
          toppings: pick(isSoup ? ["top-rau-gia-free", "top-chanh-ot-free", "top-quay-gion", "top-trung-chan", "top-them-pho-bun", "top-them-thit-bo"] : ["top-rau-song-free", "top-them-pho-bun", "top-dau-mo-ran", "top-nem-ran", "top-them-cha-thit"]),
        };
      }
      if (cat.includes("cơm") || id.startsWith("com-")) {
        return {
          prefTitle: "Tùy chọn khẩu vị",
          toppingTitle: "Thêm Topping & Ăn kèm",
          prefs: pick(["no-mo-hanh", "them-mo-hanh", "no-tuong-ot", "them-cay", "no-do-chua", "it-com", "trung-chin-ky", "nuoc-cham-rieng"]),
          toppings: pick(["top-canh-free", "top-trung-opla", "top-com-them", "top-bi-thinh", "top-cha-trung", "top-suon-nuong"]),
        };
      }
      if (cat.includes("bánh") || id.startsWith("banh-") || tab.includes("cơm & bánh")) {
        return {
          prefTitle: "Tùy chọn khẩu vị",
          toppingTitle: "Thêm Topping & Ăn kèm",
          prefs: pick(["no-hanh", "nhieu-hanh", "no-rau-thom", "no-tuong-ot", "them-cay", "no-do-chua", "no-pate-bo", "nuoc-cham-rieng"]),
          toppings: pick(["top-do-chua-free", "top-banh-mi-gion", "top-trung-opla", "top-pate-gan", "top-cha-lua"]),
        };
      }
      return {
        prefTitle: "Tùy chọn khẩu vị",
        toppingTitle: "Thêm Topping & Ăn kèm",
        prefs: pick(["no-hanh", "nhieu-hanh", "no-rau-thom", "no-tuong-ot", "them-cay", "no-dau-phong", "nuoc-cham-rieng"]),
        toppings: pick(["top-rau-cuon-free", "top-chanh-ot-free", "top-banh-trang", "top-banh-da-vung"]),
      };
    },
  };
}

function getModsApi() {
  return window.HVModifiers || {
    getDishProfile: () => ({ prefTitle: "Tùy chọn khẩu vị", toppingTitle: "Topping", prefs: [], toppings: [] }),
    normalizeModifiers: () => [],
    calcExtraPrice: () => 0,
    formatVndShort: (n) => (n > 0 ? `+${vnd(n)}` : "Miễn phí"),
    formatNoteWithModifiers: (_m, c) => String(c || "").trim(),
    getModifierById: () => null,
  };
}

function makeLineKey(itemId, modIds, customNote) {
  const sortedMods = [...(modIds || [])].map(String).filter(Boolean).sort();
  const cleanNote = String(customNote || "").trim();
  if (!sortedMods.length && !cleanNote) return String(itemId);
  return `${itemId}::${sortedMods.join(",")}::${cleanNote}`;
}

function dishOrderQty(itemId) {
  let sum = 0;
  for (const entry of orderCart.values()) {
    if (entry.itemId === itemId) sum += entry.qty;
  }
  return sum;
}

function dishOrderModsHint(itemId) {
  const parts = [];
  for (const entry of orderCart.values()) {
    if (entry.itemId !== itemId) continue;
    const summary = getModsApi().formatNoteWithModifiers(entry.modifiers, entry.customNote);
    if (summary) parts.push(entry.qty > 1 ? `${entry.qty}× (${summary})` : summary);
  }
  return parts.join(" • ");
}

function orderCartCount() {
  let sum = 0;
  for (const entry of orderCart.values()) sum += entry.qty;
  return sum;
}

function orderCartTotal() {
  const M = getModsApi();
  let sum = 0;
  for (const entry of orderCart.values()) {
    const it = getItem(entry.itemId);
    if (!it) continue;
    const unit = (Number(it.price) || 0) + M.calcExtraPrice(entry.modifiers);
    sum += unit * entry.qty;
  }
  return sum;
}

function openSheet(id, mode, editLineKey = null) {
  const it = getItem(id);
  if (!it) return;
  const avail = isAvail(it);
  const M = getModsApi();
  const profile = M.getDishProfile(it);

  let initQty = 1;
  let had = 0;
  let initModIds = new Set();
  let initNote = "";
  let targetKey = editLineKey;

  if (mode === "order") {
    if (targetKey && orderCart.has(targetKey)) {
      const existing = orderCart.get(targetKey);
      had = existing.qty;
      initQty = existing.qty;
      initModIds = new Set((existing.modifiers || []).map((m) => m.id));
      initNote = existing.customNote || "";
    } else {
      // If there's exactly 1 line for this dish in orderCart and user tapped dish to edit
      const matching = [...orderCart.values()].filter((e) => e.itemId === id);
      if (!targetKey && matching.length === 1 && !matching[0].modifiers.length && !matching[0].customNote) {
        targetKey = matching[0].lineKey;
        had = matching[0].qty;
        initQty = matching[0].qty;
      }
    }
  } else {
    had = picked.get(id) || 0;
    initQty = had || 1;
    const meta = pickedMeta.get(id);
    if (meta) {
      initModIds = new Set((meta.modifiers || []).map((m) => m.id));
      initNote = meta.customNote || "";
    }
  }

  if (!avail && !had) {
    toast("Món này tạm hết — vui lòng chọn món khác");
    return;
  }

  sheetCtx = {
    id,
    mode,
    qty: initQty,
    had,
    editLineKey: targetKey,
    selectedMods: initModIds,
    customNote: initNote,
    profile,
    dish: it,
    lastFlash: [],
  };

  const img = $("#ds-img");
  img.src = dishImgSrc(it);
  img.alt = it.name;
  $("#ds-media").classList.toggle("cut", Boolean(it.cut));
  $("#ds-cat").textContent = `${it.tab} · ${it.cat}`;
  $("#ds-name").textContent = it.name;
  $("#ds-portion").textContent = it.portion;
  $("#ds-price").textContent = vnd(it.price);
  $("#ds-desc").textContent = it.desc;
  renderSheetAllergens(it);
  $("#ds-remove").hidden = !had;
  if ($("#ds-remove-row")) $("#ds-remove-row").hidden = !had;
  if ($("#ds-item-note")) $("#ds-item-note").value = initNote;

  renderQuickNoteChips(it);
  renderSheetOptions();
  updateSheet();
  setDsJumpActive("prefs", false);
  follower.classList.remove("on");
  if (!sheet.open) sheet.showModal();
  const bodyEl = $("#ds-body");
  if (bodyEl) bodyEl.scrollTop = 0;
  sheet.scrollTop = 0;
  animateDsOpen();
}

const ALLERGEN_META = {
  spicy: { label: "Cay", tone: "is-spicy", icon: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>' },
  peanut: { label: "Đậu phộng", tone: "is-warn", icon: '<circle cx="9.5" cy="9.5" r="4"/><circle cx="14.5" cy="14.5" r="4"/>' },
  shellfish: { label: "Hải sản", tone: "is-warn", icon: '<path d="M12 3c4.5 0 8 3 8 7.5 0 3-2 6-5 8.5H9c-3-2.5-5-5.5-5-8.5C4 6 7.5 3 12 3Z"/><path d="M12 19V3M8 18.5 6 7.5M16 18.5l2-11"/>' },
  fish_sauce: { label: "Nước mắm", tone: "is-info", icon: '<path d="M12 2.7l5.66 5.66a8 8 0 1 1-11.31 0z"/>' },
  gluten: { label: "Gluten", tone: "is-warn", icon: '<path d="M12 22V6"/><path d="M12 13c-3 0-5-2-5-5 3 0 5 2 5 5Z"/><path d="M12 13c3 0 5-2 5-5-3 0-5 2-5 5Z"/><path d="M12 18c-3 0-5-2-5-5 3 0 5 2 5 5Z"/><path d="M12 18c3 0 5-2 5-5-3 0-5 2-5 5Z"/>' },
  dairy: { label: "Sữa", tone: "is-warn", icon: '<path d="M8 2h8l1 5v13a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V7l1-5Z"/><path d="M7 11h10"/>' },
  egg: { label: "Trứng", tone: "is-warn", icon: '<path d="M12 2C8 2 5 8 5 13a7 7 0 0 0 14 0c0-5-3-11-7-11Z"/>' },
  vegetarian: { label: "Chay", tone: "is-veg", icon: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>' },
};

function normalizeAllergens(raw) {
  if (!Array.isArray(raw) || !raw.length) return [];
  const seen = new Set(), out = [];
  for (const entry of raw) {
    const k = String(typeof entry === "string" ? entry : entry?.id || entry?.key || "").trim().toLowerCase();
    if (!k || seen.has(k) || !ALLERGEN_META[k]) continue;
    seen.add(k);
    out.push(k);
  }
  return out;
}

function renderSheetAllergens(it) {
  const wrap = $("#ds-allergens");
  if (!wrap) return;
  const list = normalizeAllergens(it?.allergens);
  wrap.hidden = list.length === 0;
  wrap.innerHTML = list.map((key) => {
    const m = ALLERGEN_META[key];
    return `<span class="ds-alg-pill ${m.tone}" role="listitem" title="${esc(m.label)}"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${m.icon}</svg>${esc(m.label)}</span>`;
  }).join("");
}

const DS_ICONS = {
  ban: '<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>',
  flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  sparkle: '<path d="M12 3v3m0 12v3M3 12h3m12 0h3m-3.6-6.4-2.1 2.1M7.7 16.3l-2.1 2.1m0-12.8 2.1 2.1m8.6 8.6 2.1 2.1"/>',
  minus: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
  drop: '<path d="M12 2.7l5.66 5.66a8 8 0 1 1-11.31 0z"/>',
  swap: '<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  sliders: '<line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="18" y2="18"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="18" r="2"/>',
};

function dsSvg(name, size = 14, cls = "") {
  const path = DS_ICONS[name] || DS_ICONS.sparkle;
  return `<svg class="ds-svg${cls ? " " + cls : ""}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

function prefIconName(id = "") {
  const k = String(id).toLowerCase();
  if (k === "them-cay") return "flame";
  if (k.startsWith("no-") || k.startsWith("khong-")) return "ban";
  if (k.startsWith("it-")) return "minus";
  if (k.startsWith("nuoc-trong") || k.startsWith("nuoc-beo") || k === "da-rieng") return "drop";
  if (k.startsWith("them-") || k.startsWith("nhieu-")) return "sparkle";
  return "swap";
}

function getQuickNotesForDish(dish) {
  const tab = String(dish?.tab || "").toLowerCase();
  const cat = String(dish?.cat || "").toLowerCase();
  if (tab.includes("uống") || tab.includes("tráng miệng") || cat.includes("cà phê") || cat.includes("chè")) {
    return ["Mang ra trước", "Ít ngọt hơn", "Không ống hút", "Tách đá riêng"];
  }
  return ["Để riêng nước chấm", "Mang lên trước", "Nước thật nóng", "Không mì chính"];
}

function renderQuickNoteChips(dish) {
  const wrap = $("#ds-quick-notes");
  if (!wrap) return;
  const val = ($("#ds-item-note")?.value || sheetCtx?.customNote || "").toLowerCase();
  wrap.innerHTML = getQuickNotesForDish(dish)
    .map((label) => {
      const on = val.includes(label.toLowerCase());
      return `<button type="button" class="ds-qnote-chip${on ? " on" : ""}" data-qnote="${esc(label)}" aria-pressed="${on}">${on ? "✓ " : ""}${esc(label)}</button>`;
    })
    .join("");
}

function pulseEl(el, keyframes, duration = 260) {
  if (reduced || !el || typeof el.animate !== "function") return;
  try { el.animate(keyframes, { duration, easing: "cubic-bezier(.22,1,.36,1)" }); } catch {}
}

function animateDsOpen() {
  if (reduced) return;
  const items = $$("#ds-prefs .ds-pref-chip, #ds-toppings .ds-top-btn").slice(0, 14);
  items.forEach((el, idx) => {
    if (typeof el.animate !== "function") return;
    try {
      el.animate(
        [{ opacity: 0.01, transform: "translateY(8px) scale(.98)" }, { opacity: 1, transform: "translateY(0) scale(1)" }],
        { duration: 240, delay: Math.min(idx * 20, 180), easing: "cubic-bezier(.22,1,.36,1)", fill: "backwards" }
      );
    } catch {}
  });
}

function setDsJumpActive(key, doScroll = true) {
  const nav = $("#ds-jump");
  if (!nav) return;
  const keys = ["prefs", "toppings", "note"];
  const idx = Math.max(0, keys.indexOf(key));
  nav.dataset.active = keys[idx];
  $$(".ds-jump-btn", nav).forEach((b) => {
    const isOn = b.dataset.jump === keys[idx];
    b.classList.toggle("on", isOn);
    b.setAttribute("aria-current", isOn ? "true" : "false");
  });
  if (doScroll) {
    const target = key === "prefs" ? $("#ds-prefs-sec") : key === "toppings" ? $("#ds-toppings-sec") : $("#ds-note-sec");
    if (target) target.scrollIntoView({ behavior: reduced ? "instant" : "smooth", block: "start" });
  }
}

$("#ds-jump")?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-jump]");
  if (btn) setDsJumpActive(btn.dataset.jump, true);
});

function renderSheetOptions() {
  if (!sheetCtx) return;
  const { profile, selectedMods, lastFlash } = sheetCtx;
  const flashSet = new Set(lastFlash || []);
  sheetCtx.lastFlash = [];
  const M = getModsApi();

  const prefsSec = $("#ds-prefs-sec");
  const prefsWrap = $("#ds-prefs");
  if (prefsSec && prefsWrap) {
    const prefs = profile.prefs || [];
    prefsSec.hidden = prefs.length === 0;
    const rawTitle = (profile.prefTitle || "Tùy chọn khẩu vị").replace(/\s*\(miễn phí\)\s*/i, "");
    if ($("#ds-prefs-title")) $("#ds-prefs-title").textContent = rawTitle;
    if ($("#ds-jump-prefs")) $("#ds-jump-prefs").hidden = prefs.length === 0;
    prefsWrap.innerHTML = prefs
      .map((p) => {
        const on = selectedMods.has(p.id);
        const flashed = flashSet.has(p.id);
        const ic = prefIconName(p.id);
        return `<button type="button" class="ds-pref-chip${on ? " on" : ""}${flashed ? " is-cleared" : ""}" data-mod-id="${esc(p.id)}" aria-pressed="${on}">
          <span class="ds-pref-ic" aria-hidden="true">${on ? dsSvg("check", 14, "ic-check") : dsSvg(ic, 14)}</span>
          <span class="ds-pref-lbl">${esc(p.label)}</span>
        </button>`;
      })
      .join("");
  }

  const topSec = $("#ds-toppings-sec");
  const topWrap = $("#ds-toppings");
  if (topSec && topWrap) {
    const tops = profile.toppings || [];
    topSec.hidden = tops.length === 0;
    const rawTopTitle = (profile.toppingTitle || "Topping & Ăn kèm").replace(/^Thêm\s+/i, "").replace(/\s*\(Miễn phí\s*\/\s*Tính phí\)\s*/i, "");
    if ($("#ds-toppings-title")) $("#ds-toppings-title").textContent = rawTopTitle || "Topping & Ăn kèm";
    if ($("#ds-jump-toppings")) $("#ds-jump-toppings").hidden = tops.length === 0;

    const freeTops = tops.filter((t) => (Number(t.price) || 0) <= 0);
    const paidTops = tops.filter((t) => (Number(t.price) || 0) > 0);
    const renderRow = (t) => {
      const on = selectedMods.has(t.id);
      const free = (Number(t.price) || 0) <= 0;
      return `<button type="button" class="ds-top-btn${on ? " on" : ""}${free ? " is-free-item" : " is-paid-item"}" data-mod-id="${esc(t.id)}" aria-pressed="${on}">
        <span class="ds-top-left">
          <i class="ds-top-check" aria-hidden="true">${on ? dsSvg("check", 13, "ic-check") : dsSvg("plus", 13, "ic-plus")}</i>
          <span class="ds-top-lbl">${esc(t.label)}</span>
        </span>
        <span class="ds-top-price${free ? " is-free" : ""}">${esc(M.formatVndShort(t.price))}</span>
      </button>`;
    };

    const chunks = [];
    if (freeTops.length) {
      chunks.push(`<div class="ds-top-group"><p class="ds-top-sub"><span class="ds-sub-dot is-free" aria-hidden="true"></span>Kèm thêm miễn phí</p><div class="ds-top-grid">${freeTops.map(renderRow).join("")}</div></div>`);
    }
    if (paidTops.length) {
      chunks.push(`<div class="ds-top-group"><p class="ds-top-sub"><span class="ds-sub-dot is-paid" aria-hidden="true"></span>Gọi thêm (Tính phí)</p><div class="ds-top-grid">${paidTops.map(renderRow).join("")}</div></div>`);
    }
    topWrap.innerHTML = chunks.join("");
  }
}

function toggleSheetModifier(modId) {
  if (!sheetCtx || !modId) return;
  const M = getModsApi();
  const def = M.getModifierById(modId);
  if (!def) return;
  const cleared = [];
  if (sheetCtx.selectedMods.has(modId)) {
    sheetCtx.selectedMods.delete(modId);
  } else {
    if (Array.isArray(def.excl)) {
      for (const ex of def.excl) {
        if (sheetCtx.selectedMods.delete(ex)) cleared.push(ex);
      }
    }
    sheetCtx.selectedMods.add(modId);
  }
  sheetCtx.lastFlash = cleared;
  renderSheetOptions();
  updateSheet();
  const activeBtn = sheet.querySelector(`[data-mod-id="${CSS.escape ? CSS.escape(modId) : modId}"]`);
  if (activeBtn && sheetCtx.selectedMods.has(modId)) {
    pulseEl(activeBtn, [{ transform: "scale(.95)" }, { transform: "scale(1.03)" }, { transform: "scale(1)" }], 220);
  }
}

$("#ds-prefs")?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-mod-id]");
  if (btn) toggleSheetModifier(btn.getAttribute("data-mod-id"));
});
$("#ds-toppings")?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-mod-id]");
  if (btn) toggleSheetModifier(btn.getAttribute("data-mod-id"));
});
$("#ds-quick-notes")?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-qnote]");
  if (!btn || !sheetCtx) return;
  const phrase = btn.getAttribute("data-qnote") || "";
  const inp = $("#ds-item-note");
  if (!inp || !phrase) return;
  const parts = inp.value.split(",").map((s) => s.trim()).filter(Boolean);
  const idx = parts.findIndex((p) => p.toLowerCase() === phrase.toLowerCase());
  if (idx >= 0) parts.splice(idx, 1);
  else parts.push(phrase);
  inp.value = parts.join(", ").slice(0, 140);
  sheetCtx.customNote = inp.value;
  renderQuickNoteChips(sheetCtx.dish);
  updateSheet();
  pulseEl(btn, [{ transform: "scale(.94)" }, { transform: "scale(1.04)" }, { transform: "scale(1)" }], 200);
});
$("#ds-item-note")?.addEventListener("input", (e) => {
  if (!sheetCtx) return;
  sheetCtx.customNote = e.target.value;
  renderQuickNoteChips(sheetCtx.dish);
  updateSheet();
});
$("#ds-note-clear")?.addEventListener("click", () => {
  const inp = $("#ds-item-note");
  if (!inp || !sheetCtx) return;
  inp.value = "";
  sheetCtx.customNote = "";
  renderQuickNoteChips(sheetCtx.dish);
  updateSheet();
  inp.focus();
});
$("#ds-summary-reset")?.addEventListener("click", () => {
  if (!sheetCtx) return;
  sheetCtx.selectedMods.clear();
  sheetCtx.customNote = "";
  if ($("#ds-item-note")) $("#ds-item-note").value = "";
  renderQuickNoteChips(sheetCtx.dish);
  renderSheetOptions();
  updateSheet();
});

function updateSheet() {
  if (!sheetCtx) return;
  const { id, qty, had, mode, selectedMods, profile } = sheetCtx;
  const it = getItem(id);
  const avail = isAvail(it);
  const M = getModsApi();
  const extra = M.calcExtraPrice([...selectedMods]);
  const unitPrice = (it?.price || 0) + extra;

  const prefCnt = (profile?.prefs || []).filter((p) => selectedMods.has(p.id)).length;
  const topCnt = (profile?.toppings || []).filter((t) => selectedMods.has(t.id)).length;
  const noteText = ($("#ds-item-note") ? $("#ds-item-note").value : sheetCtx.customNote || "").trim();
  const noteCnt = noteText ? 1 : 0;

  if ($("#ds-cnt-prefs")) { $("#ds-cnt-prefs").textContent = String(prefCnt); $("#ds-cnt-prefs").hidden = prefCnt === 0; }
  if ($("#ds-cnt-toppings")) { $("#ds-cnt-toppings").textContent = String(topCnt); $("#ds-cnt-toppings").hidden = topCnt === 0; }
  if ($("#ds-cnt-note")) { $("#ds-cnt-note").textContent = "1"; $("#ds-cnt-note").hidden = noteCnt === 0; }
  if ($("#ds-note-clear")) $("#ds-note-clear").hidden = !noteText;

  const sumBar = $("#ds-summary-bar");
  const sumTxt = $("#ds-summary-text");
  const totalSelected = prefCnt + topCnt;
  if (sumBar && sumTxt) {
    const showSum = totalSelected > 0 || noteCnt > 0;
    sumBar.hidden = !showSum;
    if (showSum) {
      const segs = [];
      if (totalSelected > 0) segs.push(`Đã chọn ${totalSelected} tùy chọn`);
      if (noteCnt > 0) segs.push("Có ghi chú");
      const deltaStr = extra > 0 ? ` · +${Math.round(extra * qty).toLocaleString("vi-VN")}đ` : " · Miễn phí";
      sumTxt.textContent = segs.join(" · ") + (totalSelected > 0 ? deltaStr : "");
    }
  }

  $("#ds-qty").textContent = qty;
  $("#ds-total").textContent = vnd(unitPrice * qty);
  $("#ds-minus").disabled = qty <= 1;
  $("#ds-plus").disabled = !avail || qty >= 30;
  $("#ds-confirm").disabled = !avail;
  $("#ds-confirm").firstChild.textContent = !avail
    ? "Tạm hết · "
    : had
    ? "Cập nhật · "
    : mode === "order"
    ? "Thêm · "
    : "Xác nhận · ";
}

function afterCartChange(mode) {
  mode === "order" ? renderOrder() : renderPicked();
}

$("#ds-minus").onclick = () => {
  if (!sheetCtx) return;
  sheetCtx.qty = Math.max(1, sheetCtx.qty - 1);
  updateSheet();
  pulseEl($("#ds-qty"), [{ transform: "scale(.84)" }, { transform: "scale(1.12)" }, { transform: "scale(1)" }], 220);
};
$("#ds-plus").onclick = () => {
  if (!sheetCtx || !isAvail(getItem(sheetCtx.id))) return;
  sheetCtx.qty = Math.min(30, sheetCtx.qty + 1);
  updateSheet();
  pulseEl($("#ds-qty"), [{ transform: "scale(.84)" }, { transform: "scale(1.14)" }, { transform: "scale(1)" }], 220);
};
$("#ds-confirm").onclick = () => {
  if (!sheetCtx) return;
  const { id, qty, mode, had, editLineKey, selectedMods } = sheetCtx;
  const customNote = ($("#ds-item-note") ? $("#ds-item-note").value : sheetCtx.customNote || "").trim();
  const it = getItem(id);
  if (!isAvail(it)) {
    toast("Món này vừa hết hàng");
    return;
  }
  const M = getModsApi();
  const modifiers = M.normalizeModifiers([...selectedMods]);

  if (mode === "order") {
    const newKey = makeLineKey(id, modifiers.map((m) => m.id), customNote);
    if (editLineKey && editLineKey !== newKey) {
      orderCart.delete(editLineKey);
    }
    const prevSameKey = orderCart.get(newKey);
    const nextQty = prevSameKey && editLineKey !== newKey ? Math.min(30, prevSameKey.qty + qty) : qty;
    orderCart.set(newKey, {
      lineKey: newKey,
      itemId: id,
      qty: nextQty,
      modifiers,
      customNote,
    });
  } else {
    setQty(picked, id, qty);
    if (modifiers.length || customNote) {
      pickedMeta.set(id, { modifiers, customNote });
    } else {
      pickedMeta.delete(id);
    }
  }

  sheet.close();
  const modSummary = M.formatNoteWithModifiers(modifiers, customNote);
  toast(
    had
      ? `Đã cập nhật ${it.name}: ${qty} suất${modSummary ? ` (${modSummary})` : ""}`
      : `Đã thêm ${qty} suất ${it.name}${modSummary ? ` (${modSummary})` : ""}`
  );
  afterCartChange(mode);
};

$("#ds-remove").onclick = () => {
  if (!sheetCtx) return;
  const { id, mode, editLineKey } = sheetCtx;
  const it = getItem(id);
  if (mode === "order") {
    if (editLineKey) orderCart.delete(editLineKey);
    else {
      for (const k of [...orderCart.keys()]) {
        if (orderCart.get(k)?.itemId === id) orderCart.delete(k);
      }
    }
  } else {
    setQty(picked, id, 0);
    pickedMeta.delete(id);
  }
  sheet.close();
  toast(`Đã bỏ ${it ? it.name : id}`);
  afterCartChange(mode);
};
$("#ds-close").onclick = () => sheet.close();
$("#sv-close")?.addEventListener("click", () => serviceSheet?.close());

if (!("closedBy" in HTMLDialogElement.prototype)) {
  [sheet, $("#confirm"), serviceSheet].forEach((dlg) => {
    if (!dlg) return;
    dlg.addEventListener("click", (e) => {
      if (e.target !== dlg) return;
      const r = dlg.getBoundingClientRect();
      const inside = r.top <= e.clientY && e.clientY <= r.bottom && r.left <= e.clientX && e.clientX <= r.right;
      if (!inside) dlg.close();
    });
  });
}

/* =========================================================
   In-restaurant ordering ("Gọi món tại bàn") — #goi-mon & /order?ban=
   ========================================================= */
const offlineRounds = [];
let activeOrder = null;
let activeCartTab = "cart"; // "cart" | "history"
let liveTables = Array.from({ length: 24 }, (_, i) => ({
  id: i + 1,
  code: pad2(i + 1),
  name: `Bàn ${pad2(i + 1)}`,
  zone: i < 10 ? "Sân vườn" : i < 20 ? "Trong nhà" : "Phòng riêng",
  seats: 4,
  status: "empty",
}));

const STATUS = ["Chờ bếp", "Đang chế biến", "Chờ mang ra", "Đã phục vụ"];
const ITEM_STAGE_LABEL = {
  pending: "Chờ bếp",
  cooking: "Đang chế biến",
  ready_for_hall: "Chờ mang ra",
  served: "Đã phục vụ",
  cancelled: "Đã huỷ",
};

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k) {},
};
store.set = function (k, v) {
  try {
    if (v === null || v === undefined || v === "") localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {}
};
let table = store.get("hv-table");
let ovCat = "Tất cả", ovQuery = "";
const view = $("#order-view"), grid = $("#ov-grid");

function stepHTML(q, it, forCard = true) {
  const avail = isAvail(it);
  const safeName = esc(it ? it.name : "");
  if (!avail) {
    if (q > 0) {
      return `<button class="round sm" data-act="-" aria-label="Bớt ${safeName}">−</button><output>${q}</output><button class="round sm" data-act="+" disabled aria-label="Hết món">+</button>`;
    }
    return forCard
      ? `<button class="round sm sold-btn" data-act="+" disabled aria-label="Hết món">Hết món</button>`
      : `<button class="round sm" data-act="+" disabled aria-label="Hết món">+</button>`;
  }
  return q
    ? `<button class="round sm" data-act="-" aria-label="Bớt ${safeName}">−</button><output>${q}</output><button class="round sm" data-act="+" aria-label="Thêm ${safeName}">+</button>`
    : `<button class="round sm add" data-act="+" aria-label="Thêm ${safeName}">+</button>`;
}

function renderOrderCategories() {
  const wrap = $("#ov-cats");
  const cats = ["Tất cả", ...MENU.map((t) => t.tab)];
  if (!cats.includes(ovCat)) ovCat = "Tất cả";
  wrap.innerHTML = "";
  cats.forEach((c, i) => {
    const b = document.createElement("button");
    b.className = "chip" + (c === ovCat ? " on" : "");
    b.id = `ov-cat-${i}`;
    b.textContent = c;
    b.role = "tab";
    b.onclick = () => {
      ovCat = c;
      $$("#ov-cats .chip").forEach((x) => x.classList.toggle("on", x === b));
      renderGrid();
    };
    wrap.appendChild(b);
  });
}
renderOrderCategories();
$("#ov-search").addEventListener("input", (e) => { ovQuery = e.target.value; renderGrid(); });

function renderGrid() {
  const q = fold(ovQuery.trim());
  const list = Object.values(ITEMS).filter(
    (it) => (ovCat === "Tất cả" || it.tab === ovCat) && (!q || fold(it.name).includes(q))
  );
  grid.innerHTML = list.map((it) => {
    const avail = isAvail(it);
    const totalQ = dishOrderQty(it.id);
    const modsHint = dishOrderModsHint(it.id);
    return `
    <article class="ov-card${avail ? "" : " sold-out"}${totalQ > 0 ? " in" : ""}" data-id="${esc(it.id)}">
      <button class="ov-photo${it.cut ? " cut" : ""}" aria-label="Xem &amp; tùy chọn ${esc(it.name)}">
        ${avail ? "" : '<span class="ov-sold-badge">Hết món</span>'}
        <img src="${esc(dishImgSrc(it))}" alt="${esc(it.name)}" loading="lazy">
      </button>
      <div class="ov-info">
        <h4>${esc(it.name)}</h4>
        <p>${esc(it.portion)}</p>
        ${avail ? `<button type="button" class="ov-cust-btn" data-customize="${esc(it.id)}">${dsSvg("sliders", 11)}<span>Tùy chọn</span></button>` : ""}
        ${modsHint ? `<div class="ov-card-mods">${esc(modsHint)}</div>` : ""}
        <div class="ov-row"><strong>${vnd(it.price)}</strong><div class="ov-step">${stepHTML(totalQ, it, true)}</div></div>
      </div>
    </article>`;
  }).join("");
  $("#ov-none").hidden = list.length > 0;
  if (!reduced) {
    $$(".ov-card", grid).slice(0, 12).forEach((card, i) => {
      if (typeof card.animate !== "function") return;
      try {
        card.animate(
          [{ opacity: 0.01, transform: "translateY(10px) scale(.985)" }, { opacity: 1, transform: "translateY(0) scale(1)" }],
          { duration: 260, delay: Math.min(i * 22, 200), easing: "cubic-bezier(.22,1,.36,1)", fill: "backwards" }
        );
      } catch {}
    });
  }
}

function bumpCardDish(itemId, delta) {
  const it = getItem(itemId);
  if (delta > 0 && !isAvail(it)) {
    toast("Món này tạm hết hàng");
    return;
  }
  const plainKey = String(itemId);
  if (delta > 0) {
    const cur = orderCart.get(plainKey);
    const nextQ = Math.min(30, (cur ? cur.qty : 0) + delta);
    orderCart.set(plainKey, {
      lineKey: plainKey,
      itemId,
      qty: nextQ,
      modifiers: cur ? cur.modifiers : [],
      customNote: cur ? cur.customNote : "",
    });
  } else {
    if (orderCart.has(plainKey)) {
      const cur = orderCart.get(plainKey);
      if (cur.qty + delta > 0) {
        cur.qty += delta;
      } else {
        orderCart.delete(plainKey);
      }
    } else {
      const matching = [...orderCart.values()].filter((e) => e.itemId === itemId);
      if (matching.length > 0) {
        const lastLine = matching[matching.length - 1];
        if (lastLine.qty + delta > 0) lastLine.qty += delta;
        else orderCart.delete(lastLine.lineKey);
      }
    }
  }
  renderOrder();
  const cardEl = grid.querySelector(`.ov-card[data-id="${CSS.escape ? CSS.escape(itemId) : itemId}"]`);
  if (cardEl) pulseEl(cardEl, [{ transform: "scale(.975)" }, { transform: "scale(1.015)" }, { transform: "scale(1)" }], 220);
  if ($("#ov-cart-badge")) pulseEl($("#ov-cart-badge"), [{ transform: "scale(1)" }, { transform: "scale(1.32)" }, { transform: "scale(1)" }], 260);
}

function bumpCartLine(lineKey, delta) {
  const entry = orderCart.get(lineKey);
  if (!entry) return;
  const it = getItem(entry.itemId);
  if (delta > 0 && !isAvail(it)) {
    toast("Món này tạm hết hàng");
    return;
  }
  const next = Math.min(30, entry.qty + delta);
  if (next > 0) entry.qty = next;
  else orderCart.delete(lineKey);
  renderOrder();
}

grid.addEventListener("click", (e) => {
  const card = e.target.closest(".ov-card");
  if (!card) return;
  const act = e.target.closest("[data-act]");
  if (act) {
    if (act.disabled) return;
    bumpCardDish(card.dataset.id, act.dataset.act === "+" ? 1 : -1);
  } else if (e.target.closest(".ov-photo, h4, [data-customize]")) {
    openSheet(card.dataset.id, "order");
  }
});

$("#ov-lines").addEventListener("click", (e) => {
  const li = e.target.closest("li");
  if (!li) return;
  const lKey = li.dataset.lineKey;
  const itemId = li.dataset.id;
  const act = e.target.closest("[data-act]");
  if (act) {
    if (act.disabled) return;
    bumpCartLine(lKey, act.dataset.act === "+" ? 1 : -1);
  } else if (e.target.closest("img, b, .ln-mods, .ln-edit")) {
    openSheet(itemId, "order", lKey);
  }
});

const currentRoundsCount = () =>
  isBackendMode ? (activeOrder?.rounds?.length || 0) : offlineRounds.length;

const currentSentItemsCount = () => {
  if (isBackendMode) {
    return (activeOrder?.items || [])
      .filter((i) => i.status !== "cancelled")
      .reduce((s, i) => s + (Number(i.qty) || 0), 0);
  }
  return offlineRounds.reduce((s, r) => s + r.items.reduce((a, it) => a + it.qty, 0), 0);
};

const billTotal = () => {
  if (isBackendMode) {
    if (!activeOrder) return 0;
    if (typeof activeOrder.subtotal === "number") return activeOrder.subtotal;
    if (activeOrder.totals && typeof activeOrder.totals.subtotal === "number") return activeOrder.totals.subtotal;
    return (activeOrder.items || [])
      .filter((i) => i.status !== "cancelled")
      .reduce((s, i) => s + Number(i.unit_price || 0) * Number(i.qty || 0), 0);
  }
  return offlineRounds.reduce((s, r) => s + r.items.reduce((a, it) => a + it.unitPrice * it.qty, 0), 0);
};

function setCartDrawerTab(tabName) {
  activeCartTab = tabName === "history" ? "history" : "cart";
  const isHist = activeCartTab === "history";
  const tabsWrap = $("#ov-cart-tabs");
  if (tabsWrap) tabsWrap.dataset.active = activeCartTab;
  const tabCart = $("#ov-tab-cart"), tabHist = $("#ov-tab-hist");
  if (tabCart) { tabCart.classList.toggle("on", !isHist); tabCart.setAttribute("aria-selected", String(!isHist)); }
  if (tabHist) { tabHist.classList.toggle("on", isHist); tabHist.setAttribute("aria-selected", String(isHist)); }
  if ($("#ov-pane-cart")) $("#ov-pane-cart").hidden = isHist;
  if ($("#ov-rounds")) {
    if (isHist) {
      $("#ov-rounds").hidden = false;
      requestAnimationFrame(() => {
        $("#ov-rounds")?.scrollIntoView({ block: "nearest", behavior: "instant" });
      });
    } else {
      // In cart tab, also show rounds summary underneath on desktop or if rounds exist
      $("#ov-rounds").hidden = currentRoundsCount() === 0;
    }
  }
}

$("#ov-tab-cart")?.addEventListener("click", () => setCartDrawerTab("cart"));
$("#ov-tab-hist")?.addEventListener("click", () => setCartDrawerTab("history"));

function openCartDrawer(tabName = "cart") {
  setCartDrawerTab(tabName);
  $("#ov-cart").classList.add("open");
}

function renderOrder() {
  const M = getModsApi();
  $$(".ov-card", grid).forEach((c) => {
    const id = c.dataset.id;
    const it = getItem(id);
    const avail = isAvail(it);
    const q = dishOrderQty(id);
    const hint = dishOrderModsHint(id);
    c.classList.toggle("sold-out", !avail);
    c.classList.toggle("in", q > 0);
    c.querySelector(".ov-step").innerHTML = stepHTML(q, it, true);
    let hintEl = c.querySelector(".ov-card-mods");
    if (hint) {
      if (!hintEl) {
        hintEl = document.createElement("div");
        hintEl.className = "ov-card-mods";
        c.querySelector(".ov-info").insertBefore(hintEl, c.querySelector(".ov-row"));
      }
      hintEl.textContent = hint;
    } else if (hintEl) {
      hintEl.remove();
    }
  });

  const n = orderCartCount();
  const total = orderCartTotal();
  const rCount = currentRoundsCount();
  const sentDishes = currentSentItemsCount();
  const sentBill = billTotal();

  $("#ov-lines").innerHTML = [...orderCart.values()].map((entry) => {
    const it = getItem(entry.itemId);
    if (!it) return "";
    const avail = isAvail(it);
    const unit = (Number(it.price) || 0) + M.calcExtraPrice(entry.modifiers);
    const modSummary = M.formatNoteWithModifiers(entry.modifiers, entry.customNote);
    return `<li data-id="${esc(entry.itemId)}" data-line-key="${esc(entry.lineKey)}" class="${avail ? "" : "sold-out-line"}">
      <img src="${esc(dishImgSrc(it))}" alt="" class="${it.cut ? "cut" : ""}">
      <div class="ln">
        <b>${esc(it.name)}${avail ? "" : '<em class="so-inline">Hết món</em>'}</b>
        ${modSummary ? `<div class="ln-mods">${esc(modSummary)}</div>` : ""}
        <span>${vnd(unit * entry.qty)}${entry.qty > 1 ? ` (${vnd(unit)}/suất)` : ""}</span>
        <button type="button" class="ln-edit">Tùy chọn / Topping</button>
      </div>
      <div class="ov-step">${stepHTML(entry.qty, it, false)}</div>
    </li>`;
  }).join("");

  $("#ov-empty").hidden = n > 0;
  $("#ov-total").textContent = vnd(total);
  const lockedDown = typeof isPanicLockdownActive === "function" && isPanicLockdownActive();
  $("#ov-send").disabled = n === 0 || sendingOrder || lockedDown;
  $("#ov-send").textContent = lockedDown ? "Tạm ngưng nhận đơn QR" : sendingOrder ? "Đang gửi bếp…" : n ? `Gửi bếp · ${n} món` : "Gửi bếp";

  // Update top quick-action badges & drawer tab counters
  if ($("#ov-cart-badge")) $("#ov-cart-badge").textContent = String(n);
  if ($("#ov-hist-badge")) $("#ov-hist-badge").textContent = rCount ? `${rCount} lượt` : "0";
  if ($("#ov-tab-cart-cnt")) $("#ov-tab-cart-cnt").textContent = String(n);
  if ($("#ov-tab-hist-cnt")) $("#ov-tab-hist-cnt").textContent = String(sentDishes || rCount);

  // Always-visible mobile bottom summary bar (concise text so 320px never truncates)
  if (n > 0) {
    $("#ov-bar-count").textContent = `${n} món`;
    $("#ov-bar-total").textContent = vnd(total);
    $("#ov-bar-open").textContent = "Xem giỏ";
  } else if (rCount > 0) {
    $("#ov-bar-count").textContent = `Đã gọi ${rCount} lượt`;
    $("#ov-bar-total").textContent = vnd(sentBill);
    $("#ov-bar-open").textContent = "Tổng đơn";
  } else {
    $("#ov-bar-count").textContent = "0 món";
    $("#ov-bar-total").textContent = "0đ";
    $("#ov-bar-open").textContent = "Giỏ món";
  }
  $("#ov-bar").classList.add("show");
}

function fmtIsoClock(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function renderRounds() {
  const M = getModsApi();
  if (!isBackendMode) {
    const hasOffline = offlineRounds.length > 0;
    $("#ov-rounds").hidden = activeCartTab !== "history" && !hasOffline;
    if ($("#ov-rounds-empty")) $("#ov-rounds-empty").hidden = hasOffline;
    $("#ov-round-list").innerHTML = offlineRounds.slice().reverse().map((r) => `
      <div class="round-card">
        <div class="rc-head"><b>Lượt ${r.no}</b><span>${esc(r.time)}</span><em class="st st-${r.status}">${STATUS[r.status]}</em></div>
        <div class="rc-steps">${STATUS.map((_, i) => `<i class="${i <= r.status ? "on" : ""}"></i>`).join("")}</div>
        <ul class="rc-items">${r.items.map((it) => `<li class="rc-item"><div class="rc-item-row"><span>${it.qty}× ${esc(it.name)}</span><small>${vnd(it.unitPrice * it.qty)}</small></div>${it.modSummary ? `<div class="rc-item-mods">${esc(it.modSummary)}</div>` : ""}</li>`).join("")}</ul>
        ${r.note ? `<p class="rc-note">Ghi chú chung: ${esc(r.note)}</p>` : ""}
      </div>`).join("");
    $("#ov-bill").textContent = vnd(billTotal());
    return;
  }

  const rList = activeOrder?.rounds || [];
  const hasRounds = rList.length > 0;
  $("#ov-rounds").hidden = activeCartTab !== "history" && !hasRounds;
  if ($("#ov-rounds-empty")) $("#ov-rounds-empty").hidden = hasRounds;

  $("#ov-round-list").innerHTML = rList.slice().reverse().map((r) => {
    const stage = typeof r.status_stage === "number" ? r.status_stage : 0;
    const allCancelled = stage < 0;
    const stageText = allCancelled ? "Đã huỷ" : STATUS[clamp(stage, 0, 3)];
    const stageCls = allCancelled ? "st-cancel" : `st-${clamp(stage, 0, 3)}`;
    const canEditShared = Boolean(
      typeof groupSession !== "undefined" && groupSession?.is_member && w7Flag(publicSettings?.qr_group_session_enabled, true)
    );
    const linesHtml = (r.items || []).map((it) => {
      const itemLabel = ITEM_STAGE_LABEL[it.status] || (it.status === "pending_approval" ? "Chờ xác nhận" : it.status);
      const editable = canEditShared && (it.status === "pending" || it.status === "pending_approval");
      const guestTag = it.guest_label ? `<em class="ov-w7-guest-tag">${esc(it.guest_label)}</em>` : "";
      const qtyCtrl = editable
        ? `<span class="ov-w7-qty-btns"><button type="button" data-shared-qty-id="${esc(it.id)}" data-shared-delta="-1" aria-label="Bớt 1">−</button><button type="button" data-shared-qty-id="${esc(it.id)}" data-shared-delta="1" aria-label="Thêm 1">+</button></span>`
        : "";
      const mods = Array.isArray(it.modifiers) && it.modifiers.length
        ? M.formatNoteWithModifiers(it.modifiers, it.custom_note)
        : (it.note && it.note !== r.round_note ? it.note : "");
      return `<li class="rc-item${it.status === "cancelled" ? " is-cancelled" : ""}">
        <div class="rc-item-row">
          <span>${Number(it.qty)}× ${esc(it.dish_name)}${guestTag}${qtyCtrl}</span>
          <small>${esc(itemLabel)}</small>
        </div>
        ${mods ? `<div class="rc-item-mods">↳ ${esc(mods)}</div>` : ""}
      </li>`;
    }).join("");
    const noteStr = r.round_note || "";
    return `
      <div class="round-card" data-round="${r.round_no}">
        <div class="rc-head"><b>Lượt ${r.round_no}</b><span>${esc(fmtIsoClock(r.ordered_at))}</span><em class="st ${stageCls}">${esc(stageText)}</em></div>
        <div class="rc-steps">${STATUS.map((_, i) => `<i class="${!allCancelled && i <= stage ? "on" : ""}"></i>`).join("")}</div>
        <ul class="rc-items">${linesHtml}</ul>
        ${noteStr ? `<p class="rc-note">Ghi chú lượt: ${esc(noteStr)}</p>` : ""}
      </div>`;
  }).join("");
  $("#ov-bill").textContent = vnd(billTotal());
}

let sendingOrder = false;
$("#ov-send").onclick = async () => {
  if (!table) { showPicker(); return; }
  if (!orderCart.size || sendingOrder) return;
  if (typeof isPanicLockdownActive === "function" && isPanicLockdownActive()) {
    toast(publicSettings.panic_lockdown_message || "Nhà hàng tạm ngưng nhận đơn QR trực tuyến.");
    return;
  }

  const noteVal = $("#ov-note").value.trim();
  const M = getModsApi();

  if (!isBackendMode) {
    const now = new Date();
    const itemsSnap = [...orderCart.values()].map((e) => {
      const it = getItem(e.itemId);
      return {
        itemId: e.itemId,
        name: it?.name || e.itemId,
        qty: e.qty,
        unitPrice: (it?.price || 0) + M.calcExtraPrice(e.modifiers),
        modSummary: M.formatNoteWithModifiers(e.modifiers, e.customNote),
      };
    });
    const r = { no: offlineRounds.length + 1, items: itemsSnap, note: noteVal, time: `${pad2(now.getHours())}:${pad2(now.getMinutes())}`, status: 0 };
    offlineRounds.push(r);
    orderCart.clear();
    $("#ov-note").value = "";
    renderOrder();
    renderRounds();
    toast(`Đã gửi bếp lượt ${r.no} cho bàn ${table}`);
    return;
  }

  sendingOrder = true;
  const sendBtn = $("#ov-send");
  if (sendBtn) sendBtn.disabled = true;
  renderOrder();
  const payloadItems = [...orderCart.values()].map((entry) => {
    const modIds = (entry.modifiers || []).map((m) => m.id);
    const itemNote = M.formatNoteWithModifiers(entry.modifiers, entry.customNote);
    return {
      item_id: entry.itemId,
      qty: entry.qty,
      modifiers: modIds,
      custom_note: entry.customNote || "",
      note: itemNote || noteVal,
    };
  });
  const qrTok = getActiveQrToken(table);
  const orderBody = {
    table_code: table,
    source: "qr",
    round_note: noteVal,
    items: payloadItems,
    _hp: "",
  };
  if (qrTok) orderBody.qr_token = qrTok;
  const gTok = typeof getGuestToken === "function" ? getGuestToken(table) : "";
  if (gTok) orderBody.guest_token = gTok;

  const cartSig = JSON.stringify({ table, noteVal, items: payloadItems });
  if (sfActiveOrderIdem.sig !== cartSig || !sfActiveOrderIdem.key) {
    sfActiveOrderIdem = { sig: cartSig, key: sfNewIdemKey("ord") };
  }
  const idemKey = sfActiveOrderIdem.key;

  try {
    const resp = await apiJson("/api/orders", {
      method: "POST",
      body: orderBody,
      headers: { "Idempotency-Key": idemKey },
    });
    sfActiveOrderIdem = { sig: "", key: "" };
    activeOrder = resp.order || activeOrder;
    const roundNo = resp.roundNo || resp.round_no || activeOrder?.current_round || 1;
    const isPendingApproval =
      resp.status === "pending_approval" ||
      resp.needs_approval === true ||
      activeOrder?.status === "pending_approval" ||
      (Array.isArray(resp.added_items) && resp.added_items.some((x) => x.status === "pending_approval"));
    orderCart.clear();
    $("#ov-note").value = "";
    sendingOrder = false;
    setCartDrawerTab("history");
    renderOrder();
    renderRounds();
    toast(
      isPendingApproval
        ? "Đơn đã gửi — nhân viên đang xác nhận cho bàn của bạn"
        : `Đã gửi bếp lượt ${roundNo} cho bàn ${table}`
    );
  } catch (err) {
    sendingOrder = false;
    if (err.status === 0) {
      sfAddOutbox({
        idempotencyKey: idemKey,
        endpoint: "/api/orders",
        method: "POST",
        body: orderBody,
      });
    } else if (err.status === 503 && err.code === "SERVICE_LOCKDOWN") {
      if (typeof applyPublicFeatureSettings === "function") {
        applyPublicFeatureSettings({ panic_lockdown_enabled: 1, panic_lockdown_message: err.message });
      }
    } else if (err.status === 409 || err.code === "SOLD_OUT") {
      sfActiveOrderIdem = { sig: "", key: "" };
      await refreshMenuFromServer();
    } else if (err.status === 404 && err.code === "TABLE_NOT_FOUND") {
      sfActiveOrderIdem = { sig: "", key: "" };
      clearBoundTable();
      showPicker();
    }
    renderOrder();
    let msg = err.message || "Không thể gửi đơn tới bếp";
    if (err.status === 0) {
      msg = "Mất mạng — đơn đã được lưu chờ gửi lại (giữ nguyên mã chống trùng).";
    } else if (err.code === "SERVICE_LOCKDOWN") {
      msg = err.message || "Nhà hàng tạm ngưng nhận đơn QR trực tuyến — quý khách vui lòng gọi nhân viên.";
    } else if (err.code === "INVALID_QR_TOKEN") {
      msg = "Mã QR bàn không hợp lệ hoặc đã được cấp mới — vui lòng quét lại mã QR tại bàn.";
    } else if (err.status === 429) {
      msg = "Bạn thao tác quá nhanh — vui lòng đợi ít giây rồi thử lại.";
    } else if (err.code === "ORDER_LIMIT_EXCEEDED") {
      msg = err.message || "Đơn vượt quá giới hạn số món cho mỗi lượt gọi QR — vui lòng liên hệ nhân viên.";
    }
    toast(msg);
  }
};

let alertCooldown = 0;
async function sendTableAlert(type, customMessage = "") {
  if (!table) { showPicker(); return; }
  const cleanMsg = String(customMessage || "").trim();
  if (!isBackendMode) {
    if (type === "call_waiter") {
      toast(cleanMsg ? `Đã gửi yêu cầu bàn ${table}: ${cleanMsg}` : `Đã báo nhân viên tới bàn ${table}`);
    } else {
      toast(offlineRounds.length ? `Yêu cầu thanh toán ${vnd(billTotal())} — nhân viên sẽ mang hoá đơn tới` : "Bàn chưa gọi món nào");
    }
    return;
  }
  const now = Date.now();
  if (now < alertCooldown) return;
  alertCooldown = now + 200;
  try {
    const qrTok = getActiveQrToken(table);
    const alertBody = { table_code: table, type, message: cleanMsg, _hp: "" };
    if (qrTok) alertBody.qr_token = qrTok;
    await apiJson("/api/alerts", {
      method: "POST",
      body: alertBody,
    });
    if (type === "call_waiter") {
      toast(cleanMsg ? `Đã báo phục vụ (Bàn ${table}): ${cleanMsg}` : `Đã báo nhân viên tới bàn ${table}`);
    } else {
      toast(`Yêu cầu thanh toán ${vnd(billTotal())} — nhân viên sẽ mang hoá đơn tới`);
    }
  } catch (err) {
    let msg = err.message || "Không thể gửi yêu cầu lúc này";
    if (err.code === "INVALID_QR_TOKEN") {
      msg = "Mã QR bàn không hợp lệ hoặc đã được cấp mới — vui lòng quét lại mã QR tại bàn.";
    } else if (err.status === 429) {
      msg = "Bạn gửi yêu cầu quá nhanh — vui lòng đợi ít giây.";
    }
    toast(msg);
  }
}

function openServiceDialog() {
  if (!table) { showPicker(); return; }
  if (!serviceSheet) {
    sendTableAlert("call_waiter");
    return;
  }
  if ($("#sv-table-label")) $("#sv-table-label").textContent = `· Bàn ${table}`;
  if ($("#sv-custom-input")) $("#sv-custom-input").value = "";
  if (!serviceSheet.open) serviceSheet.showModal();
  if (!reduced) {
    const emb = serviceSheet.querySelector(".sv-emblem");
    if (emb) pulseEl(emb, [{ transform: "rotate(0)" }, { transform: "rotate(-16deg)" }, { transform: "rotate(14deg)" }, { transform: "rotate(-8deg)" }, { transform: "rotate(0)" }], 480);
    $$(".sv-preset-btn", serviceSheet).forEach((btn, i) => {
      if (typeof btn.animate !== "function") return;
      try {
        btn.animate(
          [{ opacity: 0.01, transform: "translateY(8px)" }, { opacity: 1, transform: "translateY(0)" }],
          { duration: 220, delay: i * 32, easing: "cubic-bezier(.22,1,.36,1)", fill: "backwards" }
        );
      } catch {}
    });
  }
}

$("#sv-presets")?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-sv-type]");
  if (!btn) return;
  const tp = btn.getAttribute("data-sv-type") || "call_waiter";
  const msg = btn.getAttribute("data-sv-msg") || "";
  serviceSheet?.close();
  sendTableAlert(tp, msg);
});

function handleServiceCustomSubmit(e) {
  if (e && typeof e.preventDefault === "function") e.preventDefault();
  const msg = ($("#sv-custom-input")?.value || "").trim() || "Khách gọi nhân viên hỗ trợ tại bàn";
  serviceSheet?.close();
  sendTableAlert("call_waiter", msg);
}
$("#sv-custom-form")?.addEventListener("submit", handleServiceCustomSubmit);
$("#sv-custom-send")?.addEventListener("click", handleServiceCustomSubmit);
$("#sv-custom-input")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") handleServiceCustomSubmit(e);
});

$("#ov-call").onclick = () => sendTableAlert("call_waiter");
$("#ov-pay").onclick = () => sendTableAlert("request_bill");
$("#ov-quick-call")?.addEventListener("click", openServiceDialog);
$("#ov-quick-history")?.addEventListener("click", () => openCartDrawer("history"));
$("#ov-quick-cart")?.addEventListener("click", () => openCartDrawer("cart"));
$("#ov-bar-hist")?.addEventListener("click", () => openCartDrawer("history"));

// mobile cart sheet
$("#ov-bar-open").onclick = () => openCartDrawer(orderCartCount() === 0 && currentRoundsCount() > 0 ? "history" : "cart");
$("#ov-cart-close").onclick = () => $("#ov-cart").classList.remove("open");

// table picker (#table-1..#table-24 for numeric codes, #table-VIP-1 for custom codes)
function tableBtnId(code) {
  const s = String(code).trim();
  return /^\d+$/.test(s) ? `table-${parseInt(s, 10)}` : `table-${s}`;
}

function buildTables() {
  const wrap = $("#ov-tables");
  wrap.innerHTML = "";
  liveTables.forEach((t) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip" + (table && String(t.code) === String(table) ? " on" : "");
    b.id = tableBtnId(t.code);
    b.dataset.code = t.code;
    b.textContent = t.code;
    b.onclick = () => selectTable(t.code, { announce: true });
    wrap.appendChild(b);
  });
}
buildTables();

function resolveTableCode(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const exact = liveTables.find((t) => String(t.code).toLowerCase() === s.toLowerCase());
  if (exact) return exact.code;
  if (/^\d+$/.test(s)) {
    const n = parseInt(s, 10);
    const hit = liveTables.find((t) => /^\d+$/.test(String(t.code)) && parseInt(t.code, 10) === n);
    if (hit) return hit.code;
  }
  return null;
}

function clearBoundTable() {
  table = null;
  activeOrder = null;
  store.set("hv-table", "");
  $("#ov-table-no").textContent = "—";
  $$("#ov-tables .chip").forEach((c) => c.classList.remove("on"));
  renderOrder();
  renderRounds();
}

let sessionReqSeq = 0;
async function loadTableSession(code) {
  if (!isBackendMode || !code) return;
  const seq = ++sessionReqSeq;
  try {
    const qrTok = typeof getActiveQrToken === "function" ? getActiveQrToken(code) : "";
    const qs = qrTok ? `?t=${encodeURIComponent(qrTok)}` : "";
    const sess = await apiJson(`/api/tables/${encodeURIComponent(code)}/session${qs}`);
    if (seq !== sessionReqSeq) return;
    table = sess.table.code;
    store.set("hv-table", table);
    $("#ov-table-no").textContent = table;
    $$("#ov-tables .chip").forEach((c) => c.classList.toggle("on", c.dataset.code === table));
    $("#ov-picker").hidden = true;
    activeOrder = sess.order && sess.order.status === "open" ? sess.order : null;
    renderOrder();
    renderRounds();
  } catch (err) {
    if (seq !== sessionReqSeq) return;
    if (err.status === 404) {
      clearBoundTable();
      showPicker();
    }
  }
}

async function selectTable(code, { announce = false } = {}) {
  const resolved = resolveTableCode(code);
  if (!resolved) {
    clearBoundTable();
    showPicker();
    return;
  }
  table = resolved;
  store.set("hv-table", resolved);
  $("#ov-table-no").textContent = resolved;
  $$("#ov-tables .chip").forEach((c) => c.classList.toggle("on", c.dataset.code === resolved));
  $("#ov-picker").hidden = true;
  if (announce) toast(`Bàn ${resolved} — chúc bạn ngon miệng!`);
  if (isBackendMode) {
    await loadTableSession(resolved);
    if (bootstrapDone && typeof loadGroupSession === "function") {
      loadGroupSession(resolved, { promptJoin: true });
    }
  }
}

function showPicker() { $("#ov-picker").hidden = false; }
$("#ov-table").onclick = showPicker;
$("#ov-picker").addEventListener("click", (e) => { if (e.target.id === "ov-picker" && table) $("#ov-picker").hidden = true; });

function readUrlBan() {
  if (location.hash.startsWith("#goi-mon")) {
    const qIdx = location.hash.indexOf("?");
    if (qIdx >= 0) {
      const hb = new URLSearchParams(location.hash.slice(qIdx)).get("ban");
      if (hb !== null && hb.trim() !== "") return hb.trim();
    }
  }
  if (location.search) {
    const sp = new URLSearchParams(location.search);
    const sb = sp.get("ban") || sp.get("table");
    if (sb !== null && sb.trim() !== "") return sb.trim();
  }
  return null;
}

function readUrlQrToken() {
  if (location.hash && location.hash.includes("?")) {
    const qIdx = location.hash.indexOf("?");
    const hp = new URLSearchParams(location.hash.slice(qIdx));
    const ht = hp.get("t") || hp.get("token");
    if (ht && ht.trim()) return ht.trim();
  }
  if (location.search) {
    const sp = new URLSearchParams(location.search);
    const st = sp.get("t") || sp.get("token");
    if (st && st.trim()) return st.trim();
  }
  return "";
}

function stripUrlQrToken() {
  try {
    let changed = false;
    let newSearch = location.search;
    if (location.search) {
      const sp = new URLSearchParams(location.search);
      if (sp.has("t") || sp.has("token")) {
        sp.delete("t");
        sp.delete("token");
        const qs = sp.toString();
        newSearch = qs ? `?${qs}` : "";
        changed = true;
      }
    }
    let newHash = location.hash;
    if (location.hash && location.hash.includes("?")) {
      const qIdx = location.hash.indexOf("?");
      const base = location.hash.slice(0, qIdx);
      const hp = new URLSearchParams(location.hash.slice(qIdx));
      if (hp.has("t") || hp.has("token")) {
        hp.delete("t");
        hp.delete("token");
        const hqs = hp.toString();
        newHash = hqs ? `${base}?${hqs}` : base;
        changed = true;
      }
    }
    if (changed && typeof history !== "undefined" && typeof history.replaceState === "function") {
      history.replaceState(null, "", `${location.pathname}${newSearch}${newHash}`);
    }
  } catch {}
}

function saveQrToken(code, tok) {
  if (!code || !tok) return;
  try { sessionStorage.setItem(`hv_qr_tok_${code}`, tok); } catch {}
}

function getActiveQrToken(code) {
  const fromUrl = readUrlQrToken();
  if (fromUrl) {
    if (code) saveQrToken(code, fromUrl);
    return fromUrl;
  }
  if (!code) return "";
  try { return sessionStorage.getItem(`hv_qr_tok_${code}`) || ""; } catch { return ""; }
}

function isOrderRoute() {
  const p = location.pathname.replace(/\/+$/, "") || "/";
  return p === "/order" || location.hash.startsWith("#goi-mon") || location.hash.startsWith("#order");
}

let returnY = 0;
let bootstrapDone = !isBackendMode;

async function route() {
  const on = isOrderRoute();
  const wasOn = document.body.classList.contains("ov-open");
  if (on && !wasOn) returnY = scrollY;
  view.hidden = !on;
  document.body.classList.toggle("ov-open", on);
  if (on) {
    renderGrid();
    renderOrder();
    renderRounds();
    const ovTopEl = $(".ov-top", view);
    if (ovTopEl) view.style.setProperty("--ov-top-h", `${ovTopEl.offsetHeight}px`);
    if (!wasOn) view.scrollTop = 0;
    if (!bootstrapDone) return; // initBackend() will reconcile table binding immediately after bootstrap
    if (!wasOn && isBackendMode) {
      refreshMenuFromServer();
    }

    const urlBan = readUrlBan();
    const urlTok = readUrlQrToken();
    if (urlBan !== null) {
      const resolved = resolveTableCode(urlBan);
      if (resolved) {
        if (urlTok) {
          saveQrToken(resolved, urlTok);
          stripUrlQrToken();
        }
        await selectTable(resolved, { announce: !wasOn });
      } else {
        // Explicit invalid/deleted ?ban= in QR URL -> try backend once (surfaces 404 cleanly) or open picker
        clearBoundTable();
        showPicker();
      }
    } else if (table) {
      const resolvedStored = resolveTableCode(table);
      if (resolvedStored) {
        await selectTable(resolvedStored, { announce: false });
      } else {
        clearBoundTable();
        showPicker();
      }
    } else {
      $("#ov-table-no").textContent = "—";
      showPicker();
    }
  } else if (wasOn) {
    $("#ov-cart").classList.remove("open");
    requestAnimationFrame(() => scrollTo({ top: returnY, behavior: "instant" }));
  }
}

$("#ov-back").onclick = () => {
  try {
    const p = location.pathname.replace(/\/+$/, "") || "/";
    const nextUrl = p === "/order" ? "/" : location.pathname;
    history.replaceState(null, "", nextUrl);
  } catch {
    location.hash = "";
  }
  route();
};
$("#confirm-order").addEventListener("click", () => $("#confirm").close());

const ovTop = $(".ov-top");
const syncOvTop = () => view.style.setProperty("--ov-top-h", `${ovTop.offsetHeight}px`);
if ("ResizeObserver" in window) new ResizeObserver(syncOvTop).observe(ovTop);
addEventListener("resize", syncOvTop);
addEventListener("hashchange", () => route());
addEventListener("popstate", () => route());

/* =========================================================
   Live Backend Hydration & Real-Time WebSocket Sync (M2)
   ========================================================= */
function applyServerCatalog(rawMenu) {
  if (!Array.isArray(rawMenu) || rawMenu.length === 0) return;

  const activeRows = [];
  for (const m of rawMenu) {
    if (!m || !m.id) continue;
    const key = m.image_key || CUTOUT[m.id] || `menu/${m.id}`;
    const rawCustomUrl = typeof m.image_url === "string" ? m.image_url.trim() : "";
    const imageUrl = rawCustomUrl && SAFE_IMG_URL_RE.test(rawCustomUrl) ? rawCustomUrl : null;
    const cut = imageUrl ? false : (m.is_cutout !== undefined ? Boolean(Number(m.is_cutout)) : Boolean(CUTOUT[m.id]));
    const avail = m.available === undefined ? true : Boolean(Number(m.available));
    const act = m.active === undefined ? true : Boolean(Number(m.active));
    const entry = {
      id: m.id,
      name: m.name,
      portion: m.portion || "1 phần",
      price: Number(m.price) || 0,
      tab: m.tab || "Phở & Bún",
      cat: m.cat || "Món Việt",
      desc: m.description ?? DESC[m.id] ?? "",
      key,
      image_url: imageUrl,
      allergens: normalizeAllergens(typeof m.allergens === "string" ? (() => { try { return JSON.parse(m.allergens); } catch { return []; } })() : m.allergens),
      cut,
      available: avail,
      active: act,
      sort_order: Number(m.sort_order) || 999,
    };
    KNOWN_ITEMS[m.id] = entry;
    if (act) activeRows.push(entry);
  }

  activeRows.sort((a, b) => a.sort_order - b.sort_order);
  for (const k of Object.keys(ITEMS)) delete ITEMS[k];
  for (const it of activeRows) ITEMS[it.id] = it;

  // Group into tabs -> 2 balanced columns of category groups so desktop hover follower stays 2-col
  const tabNames = [...CANONICAL_TABS];
  for (const it of activeRows) {
    if (!tabNames.includes(it.tab)) tabNames.push(it.tab);
  }
  const builtTabs = [];
  for (const tabName of tabNames) {
    const tabItems = activeRows.filter((it) => it.tab === tabName);
    if (!tabItems.length) continue;
    const catMap = new Map();
    for (const it of tabItems) {
      if (!catMap.has(it.cat)) catMap.set(it.cat, []);
      catMap.get(it.cat).push([it.id, it.name, it.portion, it.price]);
    }
    const catGroups = [...catMap.entries()].map(([title, items]) => ({ title, items }));
    let cols;
    if (catGroups.length <= 1) {
      cols = [catGroups];
    } else if (catGroups.length === 2) {
      cols = [[catGroups[0]], [catGroups[1]]];
    } else {
      const mid = Math.ceil(catGroups.length / 2);
      cols = [catGroups.slice(0, mid), catGroups.slice(mid)];
    }
    builtTabs.push({ tab: tabName, cols });
  }
  if (builtTabs.length) MENU = builtTabs;

  renderMenuTabs();
  renderTab(currentTabIdx, false);
  if (activeDish >= 0 && DISHES[activeDish]) {
    const dItem = getItem(DISHES[activeDish].id);
    if (dItem) $("#dish-price").textContent = vnd(dItem.price);
    updateDishAdd();
  }
  renderOrderCategories();
  renderGrid();
  renderOrder();
  if (sheet.open && sheetCtx) {
    const curItem = getItem(sheetCtx.id);
    if (curItem) {
      const dsImg = $("#ds-img");
      const nextSrc = dishImgSrc(curItem);
      if (dsImg && dsImg.getAttribute("src") !== nextSrc) dsImg.src = nextSrc;
      $("#ds-media")?.classList.toggle("cut", Boolean(curItem.cut));
      if ($("#ds-name")) $("#ds-name").textContent = curItem.name;
      if ($("#ds-portion")) $("#ds-portion").textContent = curItem.portion;
      if ($("#ds-price")) $("#ds-price").textContent = vnd(curItem.price);
      if ($("#ds-desc")) $("#ds-desc").textContent = curItem.desc;
      renderSheetAllergens(curItem);
    }
    updateSheet();
  }
}

function applyServerTables(rawTables) {
  if (!Array.isArray(rawTables)) return;
  liveTables = rawTables;
  buildTables();
  if (table && !resolveTableCode(table)) {
    clearBoundTable();
    if (isOrderRoute()) showPicker();
  }
}

async function refreshMenuFromServer() {
  if (!isBackendMode) return;
  try {
    const data = await apiJson("/api/menu");
    if (data && Array.isArray(data.items)) applyServerCatalog(data.items);
  } catch {}
}
addEventListener("hv:menu-updated", () => { refreshMenuFromServer(); });

function connectLiveWs() {
  if (!isBackendMode || typeof WebSocket === "undefined") return;
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${proto}//${location.host}/ws`;
  let ws = null;
  let attempt = 0;
  let everConnected = false;
  let retryTimer = null;

  const schedule = () => {
    if (retryTimer) return;
    const delays = [500, 1000, 2000, 5000, 10000, 15000];
    const base = delays[Math.min(attempt++, delays.length - 1)];
    const jittered = Math.min(15000, Math.round(base * (0.7 + Math.random() * 0.6)));
    sfSetNetStatus(everConnected ? "reconnecting" : "connecting");
    retryTimer = setTimeout(() => {
      retryTimer = null;
      open();
    }, jittered);
  };

  const open = () => {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      schedule();
      return;
    }
    ws.onopen = async () => {
      const isReconnect = everConnected;
      everConnected = true;
      attempt = 0;
      sfSetNetStatus("online");
      if (isReconnect) {
        try {
          const boot = await apiJson("/api/bootstrap");
          if (boot.menu) applyServerCatalog(boot.menu);
          if (boot.tables) applyServerTables(boot.tables);
          if (boot.settings && typeof applyPublicFeatureSettings === "function") applyPublicFeatureSettings(boot.settings);
          if (table && isOrderRoute()) await loadTableSession(table);
        } catch {}
      }
      if (sfReadOutbox().length > 0) sfFlushOutbox();
    };
    ws.onmessage = (ev) => {
      if (!ev || typeof ev.data !== "string") return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (!msg || !msg.type) return;
      const p = msg.payload || {};

      if (msg.type === "menu:updated") {
        if (Array.isArray(p.items)) applyServerCatalog(p.items);
        else refreshMenuFromServer();
        return;
      }
      if (msg.type === "tables:updated") {
        if (Array.isArray(p.tables)) applyServerTables(p.tables);
        if (table) {
          const tRow = (p.tables || liveTables).find((t) => String(t.code) === String(table));
          if (!tRow) {
            clearBoundTable();
            if (isOrderRoute()) showPicker();
          } else if (!tRow.active_order_id && activeOrder) {
            activeOrder = null;
            renderOrder();
            renderRounds();
          }
        }
        return;
      }
      if (msg.type === "order:created" || msg.type === "order:updated" || msg.type === "order:item_status") {
        const ord = p.order;
        if (ord && table) {
          if (String(ord.table_code) === String(table)) {
            activeOrder = ord.status === "open" ? ord : null;
            renderOrder();
            renderRounds();
          } else if (activeOrder && ord.id === activeOrder.id) {
            // Order was moved to a different table
            activeOrder = null;
            renderOrder();
            renderRounds();
          }
        } else if (table && isOrderRoute() && (!p.tableCode || String(p.tableCode) === String(table))) {
          loadTableSession(table);
        }
        return;
      }
      if (msg.type === "invoice:paid") {
        if (table && (String(p.table?.code) === String(table) || (activeOrder && p.orderId === activeOrder.id))) {
          activeOrder = p.remainingOrder && p.remainingOrder.status === "open" ? p.remainingOrder : null;
          renderOrder();
          renderRounds();
          if (!activeOrder && typeof onOrderPaidFully === "function") onOrderPaidFully(p.thank_you || null);
        }
        return;
      }
      if (msg.type === "security:lockdown") {
        if (typeof applyPublicFeatureSettings === "function") {
          applyPublicFeatureSettings({
            panic_lockdown_enabled: p.enabled ? 1 : 0,
            panic_lockdown_message: p.message || publicSettings.panic_lockdown_message,
          });
        }
        if (p.enabled) {
          toast(p.message || "Nhà hàng tạm ngưng nhận đơn QR trực tuyến.");
        }
        return;
      }
      if (msg.type === "settings:updated") {
        if (p.settings && typeof applyPublicFeatureSettings === "function") applyPublicFeatureSettings(p.settings);
        return;
      }
      if (msg.type === "group:updated") {
        if (table && String(p.table_code || p.tableCode || "") === String(table)) {
          if (p.message) toast(p.message);
          if (typeof loadGroupSession === "function") loadGroupSession(table, { promptJoin: false });
          if (isOrderRoute()) loadTableSession(table);
        }
        return;
      }
      if (msg.type === "payment:verified") {
        if (table && String(p.table_code || p.tableCode || "") === String(table)) {
          if (p.speak_text) toast(p.speak_text);
          const rem = Number(p.remaining ?? -1);
          if (rem === 0 || p.fully_paid) {
            if (typeof onOrderPaidFully === "function") onOrderPaidFully(p.thank_you || null);
          } else if (typeof loadQrBill === "function" && $("#pay-sheet")?.open) {
            loadQrBill();
          }
        }
      }
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      ws = null;
      schedule();
    };
  };

  const wake = () => {
    if (!ws || ws.readyState === WebSocket.CLOSED) {
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      attempt = 0;
      open();
    }
  };
  sfWsRetryFn = () => {
    if (ws) { try { ws.close(); } catch {} ws = null; }
    wake();
  };
  addEventListener("online", () => {
    wake();
    if (sfReadOutbox().length > 0) sfFlushOutbox();
  });
  addEventListener("offline", () => sfSetNetStatus("offline"));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") wake();
  });
  open();
}

async function initBackend() {
  if (!isBackendMode) {
    route();
    return;
  }
  route(); // apply immediate visibility of #order-view so there is zero flash
  try {
    const boot = await apiJson("/api/bootstrap");
    if (boot.businessDate) {
      const bd = new Date(boot.businessDate + "T12:00:00");
      if (!Number.isNaN(bd.getTime())) {
        today = bd;
        bookDay = { label: "Ngày mai", date: addDays(1) };
        buildDays();
      }
    }
    if (Array.isArray(boot.menu)) applyServerCatalog(boot.menu);
    if (Array.isArray(boot.tables)) applyServerTables(boot.tables);
    if (boot.settings && typeof applyPublicFeatureSettings === "function") {
      applyPublicFeatureSettings(boot.settings);
    }
  } catch (err) {
    if (err && err.status === 0) sfSetNetStatus("offline");
  }
  bootstrapDone = true;
  await route();
  sfRenderNetBanner();
  connectLiveWs();
}

initBackend();


/* ==========================================================================
   Wave-7: Group QR Table Session, Pay-at-Table VietQR Split & Thank-You
   ========================================================================== */
/* Wave-7 config & state declarations moved near top of file to prevent TDZ */

function w7Flag(val, fallback = true) {
  if (val === undefined || val === null) return fallback;
  return val === true || val === 1 || val === "1";
}

function getGuestToken(code) {
  if (!code) return "";
  try { return sessionStorage.getItem(`hv_guest_tok_${code}`) || ""; } catch { return ""; }
}
function saveGuestToken(code, tok) {
  if (!code || !tok) return;
  try { sessionStorage.setItem(`hv_guest_tok_${code}`, tok); } catch {}
}
function clearGuestToken(code) {
  if (!code) return;
  try { sessionStorage.removeItem(`hv_guest_tok_${code}`); } catch {}
}

function isPanicLockdownActive() {
  return w7Flag(publicSettings.panic_lockdown_enabled, false);
}

function applyPublicFeatureSettings(s = {}) {
  publicSettings = Object.assign({}, publicSettings, s);
  const paused = isPanicLockdownActive();
  const pauseMsg = String(
    publicSettings.panic_lockdown_message ||
      "Nhà hàng tạm ngưng nhận đơn QR trực tuyến. Quý khách vui lòng gọi nhân viên tại bàn để được hỗ trợ ngay."
  );
  const lockBanner = $("#ov-lockdown-banner");
  if (lockBanner) lockBanner.hidden = !paused;
  const lockMsg = $("#ov-lockdown-msg");
  if (lockMsg) lockMsg.textContent = pauseMsg;

  const payOn = w7Flag(publicSettings.pay_at_table_enabled, true);
  if ($("#ov-bar-pay")) {
    $("#ov-bar-pay").hidden = !payOn;
    $("#ov-bar-pay").disabled = paused;
  }
  if ($("#ov-pay-qr-open")) {
    $("#ov-pay-qr-open").hidden = !payOn;
    $("#ov-pay-qr-open").disabled = paused;
  }
  if ($("#ov-send") && paused) {
    $("#ov-send").disabled = true;
  }
  const groupOn = w7Flag(publicSettings.qr_group_session_enabled, true);
  if (!groupOn && $("#ov-group-strip")) $("#ov-group-strip").hidden = true;
}

async function loadPublicFeatureSettings() {
  if (!isBackendMode) return;
  try {
    const res = await apiJson("/api/settings/public");
    if (res && res.settings) applyPublicFeatureSettings(res.settings);
    else if (res) applyPublicFeatureSettings(res);
  } catch {}
}

function validatePartySize(raw) {
  const maxAllowed = Math.min(30, Math.max(1, Number(publicSettings.qr_max_party_size) || 20));
  const str = String(raw ?? "").trim();
  if (!/^\d+$/.test(str)) {
    return { ok: false, error: `Số người phải là số nguyên từ 1 đến ${maxAllowed}.` };
  }
  const n = Number(str);
  if (!Number.isSafeInteger(n) || n < 1 || n > maxAllowed) {
    return { ok: false, error: `Số người hợp lệ từ 1 đến ${maxAllowed} (không nhập 0 hoặc quá giới hạn).` };
  }
  return { ok: true, value: n };
}

function renderGroupStrip() {
  const strip = $("#ov-group-strip");
  if (!strip) return;
  if (!w7Flag(publicSettings.qr_group_session_enabled, true) || !table || !isOrderRoute()) {
    strip.hidden = true;
    return;
  }
  const gs = groupSession;
  if (!gs || !gs.enabled) {
    strip.hidden = true;
    return;
  }
  strip.hidden = false;
  const joined = Number(gs.joined_count || (Array.isArray(gs.members) ? gs.members.length : 0));
  const total = Number(gs.party_size || 0);
  const isMember = Boolean(gs.is_member);
  const title = $("#ov-gs-title");
  if (title) {
    title.textContent = gs.active && total > 0
      ? `Nhóm bàn ${table} · ${joined}/${total} người`
      : `Nhóm bàn ${table} · Chưa lập nhóm`;
  }
  const btn = $("#ov-gs-join-btn");
  if (btn) {
    btn.textContent = isMember ? (gs.you?.guest_name || "Đã vào") : (gs.is_full ? "Đã đủ" : "Tham gia");
    btn.disabled = Boolean(gs.is_full && !isMember);
  }
  const listEl = $("#ov-gs-members");
  if (listEl) {
    const members = Array.isArray(gs.members) ? gs.members : [];
    const youId = gs.you?.id;
    listEl.innerHTML = members.length
      ? members.map((m) => `<span class="ov-gs-chip${youId && m.id === youId ? " is-you" : ""}">${esc(m.guest_name)}${m.role === "host" ? " ★" : ""}</span>`).join("")
      : `<span class="ov-gs-chip">Chạm “Tham gia” để ghi tên tạm khi gọi chung</span>`;
  }
}

function openGroupJoinSheet() {
  const dlg = $("#group-join-sheet");
  if (!dlg || !table) return;
  const gs = groupSession;
  const maxAllowed = Math.min(30, Math.max(1, Number(publicSettings.qr_max_party_size) || Number(gs?.max_party_size) || 20));
  const hasActive = Boolean(gs && gs.active && Number(gs.party_size) > 0);
  const isFull = Boolean(gs && gs.is_full && !gs.is_member);

  if ($("#gj-party-input")) {
    $("#gj-party-input").max = String(maxAllowed);
    if (!hasActive) $("#gj-party-input").value = String(Math.min(2, maxAllowed));
  }
  if ($("#gj-party-wrap")) $("#gj-party-wrap").hidden = hasActive;
  if ($("#gj-party-err")) $("#gj-party-err").hidden = true;
  if ($("#gj-title")) {
    $("#gj-title").textContent = hasActive
      ? `Đã vào ${gs.joined_count}/${gs.party_size} người`
      : "Bàn bạn có mấy người?";
  }
  if ($("#gj-sub")) {
    $("#gj-sub").textContent = hasActive
      ? `Nhập tên của bạn để tham gia gọi món chung tại Bàn ${table}.`
      : `Chọn số người (1–${maxAllowed}) và nhập tên tạm để cùng gọi món trên 1 giỏ bàn.`;
  }
  if ($("#gj-full-notice")) {
    $("#gj-full-notice").hidden = !isFull;
    $("#gj-full-notice").textContent = isFull
      ? `Bàn đã đủ ${gs.joined_count}/${gs.party_size} khách — liên hệ nhân viên nếu đi thêm người.`
      : "";
  }
  if ($("#gj-form-fields")) $("#gj-form-fields").hidden = isFull;
  if ($("#gj-name-input")) $("#gj-name-input").value = gs?.you?.guest_name || "";
  if (!dlg.open) dlg.showModal();
}

async function loadGroupSession(code, { promptJoin = false } = {}) {
  if (!isBackendMode || !code || !w7Flag(publicSettings.qr_group_session_enabled, true)) return;
  const qrTok = getActiveQrToken(code);
  if (!qrTok && publicSettings.qr_security_mode !== "open_demo") return;
  try {
    const gTok = getGuestToken(code);
    const qs = new URLSearchParams({ ban: String(code) });
    if (qrTok) qs.set("t", qrTok);
    if (gTok) qs.set("gt", gTok);
    const res = await apiJson(`/api/qr/session?${qs.toString()}`);
    groupSession = res;
    if (res.settings) applyPublicFeatureSettings(res.settings);
    renderGroupStrip();
    if (promptJoin && isOrderRoute() && res.enabled && !res.is_member && !groupSkippedForTable.has(String(code))) {
      openGroupJoinSheet();
    }
  } catch {}
}

async function submitGroupJoin() {
  if (!table || groupJoinBusy) return;
  const gs = groupSession;
  const hasActive = Boolean(gs && gs.active && Number(gs.party_size) > 0);
  const name = ($("#gj-name-input")?.value || "").trim();
  const errEl = $("#gj-party-err");
  let partySize;

  if (!hasActive) {
    const check = validatePartySize($("#gj-party-input")?.value);
    if (!check.ok) {
      if (errEl) { errEl.textContent = check.error; errEl.hidden = false; }
      toast(check.error);
      return;
    }
    partySize = check.value;
  }
  if (errEl) errEl.hidden = true;
  if (name.length < 1 || name.length > 32) {
    toast("Vui lòng nhập tên tạm của bạn (1–32 ký tự)");
    $("#gj-name-input")?.focus();
    return;
  }

  groupJoinBusy = true;
  const joinBtn = $("#gj-submit");
  if (joinBtn) joinBtn.disabled = true;
  try {
    const body = { table_code: table, guest_name: name, _hp: "" };
    if (!hasActive) body.party_size = partySize;
    const qrTok = getActiveQrToken(table);
    if (qrTok) body.qr_token = qrTok;
    const res = await apiJson("/api/qr/session/join", { method: "POST", body });
    if (res.guest_token) saveGuestToken(table, res.guest_token);
    if ($("#group-join-sheet")?.open) $("#group-join-sheet").close();
    await loadGroupSession(table, { promptJoin: false });
    toast(`Xin chào ${name}! Bạn đã tham gia gọi món chung tại Bàn ${table}.`);
  } catch (err) {
    if (err.status === 409 || err.code === "PARTY_FULL") {
      if ($("#gj-full-notice")) {
        $("#gj-full-notice").textContent = err.message || "Bàn đã đủ số khách — liên hệ nhân viên nếu đi thêm người.";
        $("#gj-full-notice").hidden = false;
      }
      if ($("#gj-form-fields")) $("#gj-form-fields").hidden = true;
      toast(err.message || "Bàn đã đủ số người");
    } else {
      toast(err.message || "Không thể tham gia nhóm bàn");
    }
  } finally {
    groupJoinBusy = false;
    if (joinBtn) joinBtn.disabled = false;
  }
}

async function ensureQrLib() {
  if (window.HVQR && typeof window.HVQR.toSVG === "function") return window.HVQR;
  return new Promise((resolve) => {
    const existing = document.querySelector('script[data-hv-lazy-qr]');
    if (existing) {
      existing.addEventListener("load", () => resolve(window.HVQR || null), { once: true });
      existing.addEventListener("error", () => resolve(null), { once: true });
      return;
    }
    const sc = document.createElement("script");
    sc.src = "/shared/qr.js";
    sc.dataset.hvLazyQr = "1";
    sc.onload = () => resolve(window.HVQR || null);
    sc.onerror = () => resolve(null);
    document.head.appendChild(sc);
  });
}

function w7EmvTag(id, value) {
  const v = String(value || "");
  return id + String(v.length).padStart(2, "0") + v;
}
function w7Crc16(str) {
  let crc = 0xffff;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}
function w7BuildVietQr(bin, acct, amount, ref) {
  const b = String(bin || "970436").replace(/\D/g, "") || "970436";
  const a = String(acct || "0123456789").trim() || "0123456789";
  const consumer = w7EmvTag("00", b) + w7EmvTag("01", a);
  const merchant = w7EmvTag("00", "A000000727") + w7EmvTag("01", consumer) + w7EmvTag("02", "QRIBFTTA");
  const payload =
    w7EmvTag("00", "01") +
    w7EmvTag("01", "12") +
    w7EmvTag("38", merchant) +
    w7EmvTag("53", "704") +
    (amount > 0 ? w7EmvTag("54", String(Math.round(amount))) : "") +
    w7EmvTag("58", "VN") +
    (ref ? w7EmvTag("62", w7EmvTag("08", String(ref).slice(0, 25))) : "") +
    "6304";
  return payload + w7Crc16(payload);
}

function computeDesiredPayAmount() {
  const remaining = Math.max(0, Number(billData?.remaining || 0));
  if (payMode === "full") return remaining;
  if (payMode === "equal") {
    const div = Math.max(2, Number(payEqualCount) || 2);
    return Math.min(remaining, Math.ceil(remaining / div / 1000) * 1000);
  }
  const items = Array.isArray(billData?.order?.items) ? billData.order.items : [];
  let sum = 0;
  for (const it of items) {
    if (it.status !== "cancelled" && selectedPayItemIds.has(String(it.id))) {
      sum += Number(it.line_total ?? Number(it.unit_price) * Number(it.qty));
    }
  }
  return Math.min(remaining, Math.max(0, Math.round(sum)));
}

async function renderPaySheet() {
  const bd = billData;
  if (!bd) return;
  if (bd.settings) applyPublicFeatureSettings(bd.settings);
  const s = bd.settings || publicSettings;
  const remaining = Math.max(0, Number(bd.remaining || 0));
  const grand = Number(bd.grand_total || 0);
  const verified = Number(bd.verified_total || 0);
  const pending = Number(bd.pending_total || 0);

  if ($("#ps-status-strip")) {
    $("#ps-status-strip").textContent =
      `Tổng bàn: ${vnd(grand)} · Đã xác nhận: ${vnd(verified)}` +
      (pending > 0 ? ` · Chờ duyệt: ${vnd(pending)}` : "") +
      ` · Còn thiếu: ${vnd(remaining)}`;
  }

  const eqBtn = document.querySelector('[data-pay-mode="equal"]');
  const itBtn = document.querySelector('[data-pay-mode="by_item"]');
  if (eqBtn) eqBtn.hidden = !w7Flag(s.pay_split_equal_enabled, true);
  if (itBtn) itBtn.hidden = !w7Flag(s.pay_split_by_item_enabled, true);
  if ((payMode === "equal" && eqBtn?.hidden) || (payMode === "by_item" && itBtn?.hidden)) {
    payMode = "full";
  }

  for (const b of document.querySelectorAll("[data-pay-mode]")) {
    const on = b.dataset.payMode === payMode;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  }
  if ($("#ps-equal-wrap")) $("#ps-equal-wrap").hidden = payMode !== "equal";
  if ($("#ps-items-wrap")) $("#ps-items-wrap").hidden = payMode !== "by_item";

  if (payMode === "by_item" && $("#ps-items-wrap")) {
    const items = (bd.order?.items || []).filter((it) => it.status !== "cancelled");
    $("#ps-items-wrap").innerHTML = items.length
      ? items.map((it) => {
          const chk = selectedPayItemIds.has(String(it.id));
          const lt = Number(it.line_total ?? Number(it.unit_price) * Number(it.qty));
          return `
            <label class="ov-pay-item-row">
              <span style="display:flex;align-items:center;gap:7px">
                <input type="checkbox" data-pay-item-id="${esc(it.id)}" ${chk ? "checked" : ""}>
                <span>${esc(it.dish_name)} ×${it.qty}${it.guest_label ? ` <em class="ov-w7-guest-tag">${esc(it.guest_label)}</em>` : ""}</span>
              </span>
              <strong>${esc(vnd(lt))}</strong>
            </label>
          `;
        }).join("")
      : `<div style="padding:8px;font-size:0.78rem;color:#cbbba2">Chưa có món nào trên hoá đơn.</div>`;
  }

  const amount = computeDesiredPayAmount();
  if (!sfStablePayRef || sfStablePayRefTable !== String(table || "")) {
    const cleanT = String(table || "0").replace(/[^A-Za-z0-9]/g, "");
    const rand = Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6).padEnd(6, "X");
    sfStablePayRef = `HVB${cleanT}${rand}`;
    sfStablePayRefTable = String(table || "");
  }
  const ref = sfStablePayRef;
  const bankName = s.bank_name || "VCB";
  const bankBin = s.bank_bin || "970436";
  const bankAcct = s.bank_account_no || s.bank_account || "0123456789";

  if ($("#ps-amount")) $("#ps-amount").textContent = vnd(amount);
  if ($("#ps-bank")) $("#ps-bank").textContent = bankName;
  if ($("#ps-acct")) $("#ps-acct").textContent = bankAcct;
  if ($("#ps-ref")) $("#ps-ref").textContent = ref;
  if ($("#ps-claim-btn")) $("#ps-claim-btn").disabled = payClaimBusy || amount <= 0 || remaining <= 0;

  const qrLib = await ensureQrLib();
  const svgBox = $("#ps-qr-svg");
  if (svgBox) {
    if (qrLib && typeof qrLib.toSVG === "function" && amount > 0) {
      svgBox.innerHTML = qrLib.toSVG(w7BuildVietQr(bankBin, bankAcct, amount, ref), {
        ecc: "M", margin: 3, size: 152, dark: "#0f172a", light: "#ffffff",
      });
    } else {
      svgBox.innerHTML = `<span style="color:#64748b;font-size:0.75rem">${amount > 0 ? "Không tải được mã QR" : "Đã thanh toán đủ"}</span>`;
    }
  }

  const pendBox = $("#ps-pending-box");
  if (pendBox) {
    const pClaims = (bd.qr_payments || []).filter((q) => q.status === "pending_verify");
    pendBox.hidden = pClaims.length === 0;
    if (pClaims.length > 0) {
      pendBox.innerHTML = `<strong>Đang chờ thu ngân xác nhận ngân hàng</strong><br>` +
        pClaims.map((q) => `• ${esc(vnd(q.amount))} (${esc(q.transfer_ref)}) — còn thiếu ${esc(vnd(remaining))}`).join("<br>");
    }
  }
}

async function loadQrBill() {
  if (!isBackendMode || !table) return;
  const qrTok = getActiveQrToken(table);
  if (!qrTok && publicSettings.qr_security_mode !== "open_demo") return;
  try {
    const qs = new URLSearchParams({ ban: String(table) });
    const gTok = getGuestToken(table);
    if (qrTok) qs.set("t", qrTok);
    if (gTok) qs.set("gt", gTok);
    const res = await apiJson(`/api/qr/bill?${qs.toString()}`);
    billData = res;
    if (Number(res.remaining) === 0 && Number(res.grand_total) > 0 && res.order?.status === "paid") {
      onOrderPaidFully(res.thank_you || null);
      return;
    }
    if (!selectedPayItemIds.size && res.order?.items) {
      const myName = groupSession?.you?.guest_name || "";
      for (const it of res.order.items) {
        if (it.status !== "cancelled" && myName && it.guest_label === myName) {
          selectedPayItemIds.add(String(it.id));
        }
      }
    }
    await renderPaySheet();
  } catch (err) {
    toast(err.message || "Không thể tải phiếu thanh toán QR");
  }
}

async function openPaySheet() {
  if (!table) { showPicker(); return; }
  if (isPanicLockdownActive()) {
    toast(publicSettings.panic_lockdown_message || "Nhà hàng tạm ngưng nhận thanh toán QR trực tuyến.");
    return;
  }
  const qrTok = getActiveQrToken(table);
  if (!qrTok && publicSettings.qr_security_mode !== "open_demo") {
    toast("Vui lòng quét mã QR tại bàn để mở thanh toán VietQR.");
    return;
  }
  const dlg = $("#pay-sheet");
  if (!dlg) return;
  sfStablePayRef = ""; // generate fresh stable ref once per newly opened sheet
  sfPayClaimIdem = { sig: "", key: "" };
  if (groupSession?.party_size >= 2) payEqualCount = Math.min(20, Number(groupSession.party_size));
  if ($("#ps-eq-input")) $("#ps-eq-input").value = String(payEqualCount);
  if (!dlg.open) dlg.showModal();
  await loadQrBill();
  if (payPollTimer) clearInterval(payPollTimer);
  payPollTimer = setInterval(() => {
    if ($("#pay-sheet")?.open) loadQrBill();
    else { clearInterval(payPollTimer); payPollTimer = null; }
  }, 6000);
}

async function submitPayClaim() {
  if (!table || !billData || payClaimBusy) return;
  const amount = computeDesiredPayAmount();
  if (amount <= 0) {
    toast("Vui lòng chọn ít nhất một món hoặc số tiền hợp lệ");
    return;
  }
  const body = {
    table_code: table,
    split_mode: payMode,
    amount,
    item_ids: payMode === "by_item" ? Array.from(selectedPayItemIds) : undefined,
    part_label: payMode === "equal" ? `1/${payEqualCount} người` : (payMode === "by_item" ? "Theo món" : "Toàn bộ"),
    transfer_ref: sfStablePayRef || undefined,
    _hp: "",
  };
  const qrTok = getActiveQrToken(table);
  const gTok = getGuestToken(table);
  if (qrTok) body.qr_token = qrTok;
  if (gTok) body.guest_token = gTok;

  const claimSig = JSON.stringify({ table, payMode, amount, items: body.item_ids || [], ref: sfStablePayRef });
  if (sfPayClaimIdem.sig !== claimSig || !sfPayClaimIdem.key) {
    sfPayClaimIdem = { sig: claimSig, key: sfNewIdemKey("pay") };
  }

  payClaimBusy = true;
  const claimBtn = $("#ps-claim-btn");
  if (claimBtn) claimBtn.disabled = true;
  try {
    const res = await apiJson("/api/qr/pay-claim", {
      method: "POST",
      body,
      headers: { "Idempotency-Key": sfPayClaimIdem.key },
    });
    sfPayClaimIdem = { sig: "", key: "" };
    sfStablePayRef = ""; // rotate ref after successful claim
    toast(`Đã gửi báo chuyển khoản ${vnd(res.payment?.amount || amount)} — chờ thu ngân xác nhận`);
    await loadQrBill();
  } catch (err) {
    if (err && err.status === 503 && err.code === "SERVICE_LOCKDOWN") {
      applyPublicFeatureSettings({ panic_lockdown_enabled: 1, panic_lockdown_message: err.message });
    }
    toast(err.message || "Không thể gửi yêu cầu xác nhận chuyển khoản");
  } finally {
    payClaimBusy = false;
    if (claimBtn) claimBtn.disabled = amount <= 0 || Number(billData?.remaining || 0) <= 0;
  }
}

function showThankYouSheet(ty) {
  const dlg = $("#thank-you-sheet");
  if (!dlg) return;
  const cfg = ty || billData?.thank_you || publicSettings || {};
  const tpl = ["truyen_thong", "hien_dai", "tri_an_voucher"].includes(cfg.template || cfg.thank_you_template)
    ? (cfg.template || cfg.thank_you_template)
    : "truyen_thong";
  const def = W7_TY_DEFAULTS[tpl] || W7_TY_DEFAULTS.truyen_thong;
  const card = $("#ty-modal-card");
  if (card) card.className = `ov-ty-card tpl-${tpl}`;
  if ($("#ty-modal-title")) $("#ty-modal-title").textContent = cfg.title || cfg.thank_you_title || def.title;
  if ($("#ty-modal-msg")) $("#ty-modal-msg").textContent = cfg.message || cfg.thank_you_message || def.message;
  if ($("#ty-modal-note")) $("#ty-modal-note").textContent = cfg.note || cfg.thank_you_note || def.note;
  const voucher = String(cfg.voucher_code || cfg.thank_you_voucher_code || "").trim();
  const showV = w7Flag(cfg.show_voucher ?? cfg.thank_you_show_voucher, true) && Boolean(voucher);
  if ($("#ty-modal-voucher")) {
    $("#ty-modal-voucher").hidden = !showV;
    $("#ty-modal-voucher").textContent = voucher;
  }
  if (!dlg.open) dlg.showModal();
}

function onOrderPaidFully(ty) {
  if (payPollTimer) { clearInterval(payPollTimer); payPollTimer = null; }
  if ($("#pay-sheet")?.open) $("#pay-sheet").close();
  if (table) clearGuestToken(table);
  sfStablePayRef = "";
  sfPayClaimIdem = { sig: "", key: "" };
  groupSession = null;
  selectedPayItemIds.clear();
  renderGroupStrip();
  showThankYouSheet(ty);
}

// Wire Wave-7 Storefront Event Listeners
(function wireWave7Storefront() {
  $("#ov-lockdown-call")?.addEventListener("click", () => {
    toast("Hệ thống QR đang tạm khoá khẩn cấp — vui lòng vẫy tay gọi trực tiếp nhân viên tại bàn để được phục vụ ngay.");
  });
  $("#ov-net-retry")?.addEventListener("click", () => {
    if (typeof sfWsRetryFn === "function") sfWsRetryFn();
    if (sfReadOutbox().length > 0) sfFlushOutbox();
    else refreshMenuFromServer();
  });
  $("#ov-gs-join-btn")?.addEventListener("click", openGroupJoinSheet);
  $("#gj-close")?.addEventListener("click", () => $("#group-join-sheet")?.close());
  $("#gj-skip")?.addEventListener("click", () => {
    if (table) groupSkippedForTable.add(String(table));
    $("#group-join-sheet")?.close();
  });
  $("#gj-party-minus")?.addEventListener("click", () => {
    const inp = $("#gj-party-input");
    if (inp) inp.value = String(Math.max(1, Number(inp.value || 2) - 1));
  });
  $("#gj-party-plus")?.addEventListener("click", () => {
    const maxAllowed = Math.min(30, Number(publicSettings.qr_max_party_size) || 20);
    const inp = $("#gj-party-input");
    if (inp) inp.value = String(Math.min(maxAllowed, Number(inp.value || 1) + 1));
  });
  $("#gj-submit")?.addEventListener("click", submitGroupJoin);

  $("#ov-bar-pay")?.addEventListener("click", openPaySheet);
  $("#ov-pay-qr-open")?.addEventListener("click", openPaySheet);
  $("#ps-close")?.addEventListener("click", () => {
    if (payPollTimer) { clearInterval(payPollTimer); payPollTimer = null; }
    $("#pay-sheet")?.close();
  });
  $("#ps-modes")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-pay-mode]");
    if (!b) return;
    payMode = b.dataset.payMode;
    renderPaySheet();
  });
  $("#ps-eq-minus")?.addEventListener("click", () => {
    payEqualCount = Math.max(2, payEqualCount - 1);
    if ($("#ps-eq-input")) $("#ps-eq-input").value = String(payEqualCount);
    renderPaySheet();
  });
  $("#ps-eq-plus")?.addEventListener("click", () => {
    payEqualCount = Math.min(20, payEqualCount + 1);
    if ($("#ps-eq-input")) $("#ps-eq-input").value = String(payEqualCount);
    renderPaySheet();
  });
  $("#ps-eq-input")?.addEventListener("input", (e) => {
    payEqualCount = Math.max(2, Math.min(20, Number(e.target.value) || 2));
    renderPaySheet();
  });
  $("#ps-items-wrap")?.addEventListener("change", (e) => {
    const cb = e.target.closest("[data-pay-item-id]");
    if (!cb) return;
    const id = cb.getAttribute("data-pay-item-id");
    if (cb.checked) selectedPayItemIds.add(id);
    else selectedPayItemIds.delete(id);
    renderPaySheet();
  });
  $("#ps-refresh")?.addEventListener("click", loadQrBill);
  $("#ps-claim-btn")?.addEventListener("click", submitPayClaim);
  $("#ty-modal-close")?.addEventListener("click", () => {
    $("#thank-you-sheet")?.close();
    try { history.replaceState(null, "", "/"); } catch { location.hash = ""; }
    route();
  });

  $("#ov-round-list")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-shared-qty-id]");
    if (!btn || !table) return;
    const itemId = Number(btn.getAttribute("data-shared-qty-id"));
    const delta = Number(btn.getAttribute("data-shared-delta"));
    const gTok = getGuestToken(table);
    const qrTok = getActiveQrToken(table);
    if (!gTok || !Number.isFinite(itemId) || !delta) return;
    const lockKey = String(itemId);
    if (sharedQtyLocks.has(lockKey)) return;
    sharedQtyLocks.add(lockKey);
    btn.disabled = true;
    try {
      const res = await apiJson("/api/qr/session/update-qty", {
        method: "POST",
        body: { table_code: table, qr_token: qrTok || undefined, guest_token: gTok, item_id: itemId, delta },
      });
      if (res.order) {
        activeOrder = res.order;
        renderOrder();
        renderRounds();
      } else {
        await loadTableSession(table);
      }
      if (res.message) toast(res.message);
    } catch (err) {
      toast(err.message || "Không thể cập nhật số lượng món chung");
    } finally {
      sharedQtyLocks.delete(lockKey);
      btn.disabled = false;
    }
  });

  // Trigger feature flags + group session prompt once /order route opens
  loadPublicFeatureSettings();
  const checkAndSyncGroup = () => {
    if (isOrderRoute() && table && bootstrapDone) {
      loadGroupSession(table, { promptJoin: true });
    }
  };
  addEventListener("hashchange", () => setTimeout(checkAndSyncGroup, 350));
  addEventListener("popstate", () => setTimeout(checkAndSyncGroup, 150));
  setTimeout(checkAndSyncGroup, 650);
})();
