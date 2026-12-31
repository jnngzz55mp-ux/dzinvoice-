/* DzInvoice — real app logic (vanilla JS, offline-first, no dependencies) */
(function () {
  "use strict";

  const I18N = window.DZ_APP_I18N;
  const APP_VERSION = "2.6.0";
  const DB_KEY = "dzinvoice_db_v2";
  const AB_KEY = "dzinvoice_autobackup_v1";
  const LANG_KEY = "dzinvoice_lang";
  const VOICE_KEY = "dzinvoice_voicelang";
  const SESSION_KEY = "dzinvoice_unlocked";
  const DAY = 86400000;
  const LOCK_AFTER_MS = 3 * 60 * 1000;

  const MONTHS = {
    ar: ["جانفي", "فيفري", "مارس", "أفريل", "ماي", "جوان", "جويلية", "أوت", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"],
    fr: ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."]
  };
  const WEEKDAYS = {
    ar: ["أحد", "إثنين", "ثلاثاء", "أربعاء", "خميس", "جمعة", "سبت"],
    fr: ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."]
  };
  const TONES = ["amber", "blue", "green", "violet"];

  let lang = "ar";
  let db = null;
  const ui = {
    view: "home",
    creditFilter: "all",
    reportPeriod: "day",
    sheet: null,
    saleMode: "amount",
    salePay: "cash",
    saleAmount: "",
    cart: {},
    saleCustomerId: "",
    saleCustName: "",
    saleCustPhone: "",
    dueDays: 14,
    firstPay: "",
    payAmount: "",
    resetArmed: false,
    deleteArmed: false,
    // v2 state
    gate: null,
    onbShop: "",
    onbPin: "",
    onbPin2: "",
    lockPin: "",
    lockError: false,
    lockForgot: false,
    lockResetArmed: false,
    creditQuery: "",
    stockQuery: "",
    armed: "",
    pendingImport: null,
    installEvent: null,
    hiddenAt: 0,
    // v2.1 state
    expLabel: "",
    expAmount: "",
    listening: false,
    // v2.2 state
    imei: "",
    warranty: 0,
    extraOpen: false,
    // v2.3 state
    stockImport: null,
    // v2.4 state
    voiceLang: "",
    // desktop QR inventory state
    qrSku: "",
    qrProductId: "",
    qrQty: 1,
    qrMode: "camera",
    qrCameraError: "",
    qrLast: "",
    qrLastAt: 0
  };

  // ---------- helpers ----------

  const $ = (sel, root) => (root || document).querySelector(sel);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const uid = (p) => p + Math.random().toString(36).slice(2, 9);
  const round = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const digits = (s) => String(s == null ? "" : s).replace(/\D/g, "");

  function randSalt() {
    return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  }

  // Local PIN hash (device-only protection, not server auth)
  function hashPin(pin, salt) {
    const s = salt + ":" + pin + ":dzinvoice";
    let h1 = 0xdeadbeef ^ s.length;
    let h2 = 0x41c6ce57 ^ s.length;
    for (let i = 0; i < s.length; i++) {
      const ch = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
  }

  function setUnlocked(v) {
    try {
      if (v) sessionStorage.setItem(SESSION_KEY, "1");
      else sessionStorage.removeItem(SESSION_KEY);
    } catch (e) {}
  }
  function isUnlocked() {
    try { return sessionStorage.getItem(SESSION_KEY) === "1"; } catch (e) { return false; }
  }

  function t(key, vars) {
    let s = (I18N[lang] && I18N[lang][key]) || I18N.ar[key] || key;
    if (vars) {
      Object.keys(vars).forEach((k) => {
        s = s.replace(new RegExp("\\{" + k + "\\}", "g"), vars[k]);
      });
    }
    return s;
  }

  function fmt(n) {
    const v = Math.round(Number(n) || 0);
    return new Intl.NumberFormat(lang === "fr" ? "fr-FR" : "en-US").format(v);
  }
  function da(n) { return fmt(n) + " " + (lang === "fr" ? "DA" : "دج"); }

  function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); }
  function endOfDay(d) { const x = new Date(d); x.setHours(23, 59, 59, 999); return x.getTime(); }
  function fmtDate(iso) { const d = new Date(iso); return d.getDate() + " " + MONTHS[lang][d.getMonth()]; }
  function fmtTime(iso) { const d = new Date(iso); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); }
  function fmtDateYear(iso) { const d = new Date(iso); return d.getDate() + " " + MONTHS[lang][d.getMonth()] + " " + d.getFullYear(); }
  function daysFromToday(iso) { return Math.round((startOfDay(iso) - startOfDay(Date.now())) / DAY); }

  // Warranty end date: createdAt + N months (clamped to the last day of the target month)
  function warrantyUntil(inv) {
    const m = inv ? Number(inv.warrantyMonths) || 0 : 0;
    if (m <= 0) return null;
    const d = new Date(inv.createdAt);
    const target = new Date(d.getFullYear(), d.getMonth() + m, 1);
    const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    target.setDate(Math.min(d.getDate(), last));
    return target.toISOString();
  }

  // Inline SVG QR code (offline, via vendored qrcode-generator); returns "" on any failure
  function qrSvg(text, size) {
    try {
      if (typeof qrcode !== "function" || !text) return "";
      if (qrcode.stringToBytesFuncs && qrcode.stringToBytesFuncs["UTF-8"]) qrcode.stringToBytes = qrcode.stringToBytesFuncs["UTF-8"];
      const qr = qrcode(0, "M");
      qr.addData(String(text));
      qr.make();
      const n = qr.getModuleCount();
      let d = "";
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (qr.isDark(r, c)) d += "M" + c + " " + r + "h1v1h-1z";
        }
      }
      return '<svg class="receipt-qr" viewBox="0 0 ' + n + " " + n + '" width="' + size + '" height="' + size + '" role="img" aria-label="QR" shape-rendering="crispEdges"><rect width="' + n + '" height="' + n + '" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
    } catch (e) {
      return "";
    }
  }

  function receiptQrText(inv) {
    const c = inv.customerId ? customerById(inv.customerId) : null;
    const paid = paidOf(inv.id);
    const rem = remainingOf(inv);
    const lines = [
      "DzInvoice",
      t("receipt.id") + ": " + inv.id,
      db.merchant.shopName,
      t("receipt.date") + ": " + fmtDateYear(inv.createdAt),
      t("receipt.time") + ": " + fmtTime(inv.createdAt),
      t("sale.customer") + ": " + (c ? c.name : t("common.cashCustomer"))
    ];
    (inv.items || []).forEach(function (item) {
      lines.push(t("receipt.itemLine", { name: item.name, qty: item.qty, price: da(item.price * item.qty) }));
    });
    lines.push(t("receipt.total") + ": " + da(inv.total));
    lines.push(t("receipt.paid") + ": " + da(paid));
    if (rem > 0.5) {
      lines.push(t("receipt.remaining") + ": " + da(rem));
      if (inv.dueDate) lines.push(t("receipt.due") + ": " + fmtDateYear(inv.dueDate));
    }
    if (inv.imei) lines.push(t("receipt.imei") + ": " + inv.imei);
    if (inv.warrantyMonths > 0) lines.push(t("receipt.warranty") + ": " + fmtDateYear(warrantyUntil(inv)));
    return lines.join("\n");
  }
  function toneOf(id) {
    let h = 0;
    const s = String(id || "x");
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return TONES[h % TONES.length];
  }

  function dueInfo(iso) {
    if (!iso) return null;
    const n = daysFromToday(iso);
    if (n < 0) return { tone: "late", text: n === -1 ? t("due.overdue1") : t("due.overdue", { n: -n }) };
    if (n === 0) return { tone: "soon", text: t("due.today") };
    if (n === 1) return { tone: "ok", text: t("due.inDays1") };
    return { tone: "ok", text: t("due.inDays", { n }) };
  }

  // ---------- demo data ----------

  function seed(shopName) {
    const now = new Date();
    const at = (daysAgo, h, m) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, h, m, 0, 0).toISOString();
    const inDays = (n) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n, 12, 0, 0, 0).toISOString();

    const products = [
      { id: "p1", name: "شاحن سريع 20W", cost: 900, price: 1500, qty: 14, alert: 4 },
      { id: "p2", name: "سماعة بلوتوث", cost: 2200, price: 3500, qty: 3, alert: 5 },
      { id: "p3", name: "حماية شاشة زجاج", cost: 120, price: 500, qty: 40, alert: 10 },
      { id: "p4", name: "كابل Type-C", cost: 180, price: 600, qty: 22, alert: 6 },
      { id: "p5", name: "بطارية iPhone 11", cost: 2800, price: 5000, qty: 2, alert: 3 },
      { id: "p6", name: "باور بانك 10000mAh", cost: 2600, price: 4200, qty: 8, alert: 3 }
    ];
    const customers = [
      { id: "c1", name: "كريم ب.", phone: "0555123456" },
      { id: "c2", name: "سفيان م.", phone: "0661987654" },
      { id: "c3", name: "محل النور", phone: "0770112233" },
      { id: "c4", name: "أمين ز.", phone: "" }
    ];
    const item = (pid, qty) => {
      const p = products.find((x) => x.id === pid);
      return { productId: p.id, name: p.name, qty: qty, price: p.price, cost: p.cost };
    };
    const custom = (name, price, cost) => ({ productId: null, name: name, qty: 1, price: price, cost: cost });

    const invoices = [
      { id: "i1", customerId: "c1", items: [item("p1", 1), item("p3", 1)], createdAt: at(20, 11, 20), dueDate: inDays(-5) },
      { id: "i2", customerId: "c2", items: [item("p5", 1), custom("إصلاح شاشة", 7000, 2500)], createdAt: at(10, 16, 5), dueDate: inDays(2), imei: "356789012345678", warrantyMonths: 6 },
      { id: "i3", customerId: "c3", items: [item("p6", 3), item("p2", 1), item("p1", 2), item("p4", 1), custom("تركيب حماية", 300, 0)], createdAt: at(15, 10, 40), dueDate: inDays(10) },
      { id: "i4", customerId: null, items: [item("p3", 1), item("p4", 1)], createdAt: at(0, 10, 30), dueDate: null },
      { id: "i5", customerId: null, items: [item("p6", 1), item("p1", 1)], createdAt: at(0, 9, 20), dueDate: null },
      { id: "i6", customerId: null, items: [custom("إصلاح شاشة سامسونج", 4500, 1800)], createdAt: at(1, 17, 0), dueDate: null }
    ];
    invoices.forEach((inv) => { inv.total = inv.items.reduce((s, it) => s + it.price * it.qty, 0); });

    const payments = [
      { id: "pay1", invoiceId: "i1", amount: 500, at: at(12, 12, 0) },
      { id: "pay2", invoiceId: "i3", amount: 5000, at: at(8, 14, 0) },
      { id: "pay3", invoiceId: "i4", amount: 1100, at: at(0, 10, 30) },
      { id: "pay4", invoiceId: "i5", amount: 5700, at: at(0, 9, 20) },
      { id: "pay5", invoiceId: "i6", amount: 4500, at: at(1, 17, 0) }
    ];

    const expenses = [
      { id: "e1", label: lang === "fr" ? "Loyer du local" : "كراء المحل", amount: 8000, at: at(2, 9, 0) },
      { id: "e2", label: lang === "fr" ? "Transport" : "نقل", amount: 300, at: at(0, 8, 30) }
    ];

    return {
      version: 2,
      merchant: {
        shopName: shopName || (lang === "fr" ? "Boutique Karim Télécom" : "محل كريم للهواتف"),
        pinHash: "",
        pinSalt: "",
        createdAt: new Date().toISOString()
      },
      products: products,
      customers: customers,
      invoices: invoices,
      payments: payments,
      expenses: expenses
    };
  }

  function emptyDB(shopName, pinHash, pinSalt) {
    return {
      version: 2,
      merchant: { shopName: shopName, pinHash: pinHash || "", pinSalt: pinSalt || "", createdAt: new Date().toISOString() },
      products: [],
      customers: [],
      invoices: [],
      payments: [],
      expenses: [],
      movements: []
    };
  }

  function generateSku() {
    const bytes = new Uint8Array(4);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return "DZ-" + Array.from(bytes, function (b) { return b.toString(16).padStart(2, "0"); }).join("").toUpperCase();
  }

  function ensureSku(p) {
    if (!p.sku) p.sku = generateSku();
    p.sku = String(p.sku).trim().toUpperCase().slice(0, 80);
    return p.sku;
  }

  function decodeInventoryScan(text) {
    let value = String(text || "").trim();
    if (!value) return { kind: "empty", sku: "" };
    if (/^DzInvoice/i.test(value)) return { kind: "receipt", sku: "" };
    if (value.toUpperCase().startsWith("DZINV:PROD:")) value = value.slice("DZINV:PROD:".length).trim();
    return { kind: "sku", sku: value.toUpperCase() };
  }

  // Accepts a raw DB or a wrapped export; returns a clean DB or null
  function normalizeDB(obj) {
    if (!obj || typeof obj !== "object") return null;
    const d = obj.data && typeof obj.data === "object" ? obj.data : obj;
    if (!d.merchant || typeof d.merchant !== "object") return null;
    if (!Array.isArray(d.products) || !Array.isArray(d.customers) || !Array.isArray(d.invoices) || !Array.isArray(d.payments)) return null;
    const clean = {
      version: 2,
      merchant: {
        shopName: String(d.merchant.shopName || "DzInvoice").slice(0, 80),
        pinHash: String(d.merchant.pinHash || ""),
        pinSalt: String(d.merchant.pinSalt || ""),
        createdAt: d.merchant.createdAt || new Date().toISOString()
      },
      products: [],
      customers: [],
      invoices: [],
      payments: [],
      expenses: [],
      movements: []
    };
    d.products.forEach((p) => {
      if (!p || typeof p !== "object") return;
      const product = {
        id: String(p.id || uid("p")),
        name: String(p.name || "").slice(0, 120),
        cost: Number(p.cost) || 0,
        price: Number(p.price) || 0,
        qty: Math.max(0, Math.round(Number(p.qty) || 0)),
        alert: Math.max(0, Math.round(Number(p.alert) || 0)),
        sku: String(p.sku || "").trim().toUpperCase().slice(0, 80)
      };
      ensureSku(product);
      clean.products.push(product);
    });
    d.customers.forEach((c) => {
      if (!c || typeof c !== "object") return;
      clean.customers.push({ id: String(c.id || uid("c")), name: String(c.name || "").slice(0, 80), phone: String(c.phone || "").slice(0, 30) });
    });
    d.invoices.forEach((inv) => {
      if (!inv || typeof inv !== "object" || !Array.isArray(inv.items)) return;
      const items = inv.items.filter((it) => it && typeof it === "object").map((it) => ({
        productId: it.productId || null,
        name: String(it.name || "").slice(0, 120),
        qty: Math.max(1, Math.round(Number(it.qty) || 1)),
        price: Number(it.price) || 0,
        cost: Number(it.cost) || 0
      }));
      const total = inv.total != null ? Number(inv.total) || 0 : items.reduce((s, it) => s + it.price * it.qty, 0);
      clean.invoices.push({
        id: String(inv.id || uid("i")),
        customerId: inv.customerId || null,
        items: items,
        total: round(total),
        createdAt: inv.createdAt || new Date().toISOString(),
        dueDate: inv.dueDate || null,
        imei: String(inv.imei || "").replace(/\D/g, "").slice(0, 15),
        warrantyMonths: Math.min(36, Math.max(0, Math.round(Number(inv.warrantyMonths) || 0)))
      });
    });
    d.payments.forEach((p) => {
      if (!p || typeof p !== "object") return;
      clean.payments.push({
        id: String(p.id || uid("pay")),
        invoiceId: String(p.invoiceId || ""),
        amount: Number(p.amount) || 0,
        at: p.at || new Date().toISOString()
      });
    });
    if (Array.isArray(d.expenses)) {
      d.expenses.forEach((e) => {
        if (!e || typeof e !== "object") return;
        clean.expenses.push({
          id: String(e.id || uid("e")),
          label: String(e.label || "").slice(0, 80),
          amount: Math.max(0, Number(e.amount) || 0),
          at: e.at || new Date().toISOString()
        });
      });
    }
    if (Array.isArray(d.movements)) {
      d.movements.forEach((m) => {
        if (!m || typeof m !== "object") return;
        clean.movements.push({
          id: String(m.id || uid("m")),
          productId: String(m.productId || ""),
          delta: Math.round(Number(m.delta) || 0),
          qtyAfter: Math.max(0, Math.round(Number(m.qtyAfter) || 0)),
          at: m.at || new Date().toISOString(),
          source: m.source === "manual" ? "manual" : "qr"
        });
      });
    }
    return clean;
  }

  function loadDB() {
    try {
      const raw = localStorage.getItem(DB_KEY);
      if (raw) {
        const parsed = normalizeDB(JSON.parse(raw));
        if (parsed) return parsed;
      }
    } catch (e) { /* corrupted storage -> onboarding */ }
    return null;
  }

  async function loadDesktopDB() {
    if (!window.dzDesktop) return loadDB();
    try {
      const result = await window.dzDesktop.storageRead();
      if (result && result.ok && result.data) return normalizeDB(result.data);
      if (result && result.ok && !result.data) {
        const raw = localStorage.getItem(DB_KEY);
        if (raw) {
          const migrated = normalizeDB(JSON.parse(raw));
          if (migrated) {
            await window.dzDesktop.storageWrite(migrated);
            await window.dzDesktop.storageBackup(migrated);
            return migrated;
          }
        }
      }
    } catch (_) {}
    return null;
  }

  function writeAutoBackup(data) {
    try { localStorage.setItem(AB_KEY, JSON.stringify({ at: new Date().toISOString(), data: data })); } catch (e) {}
  }
  function autoBackup() {
    try {
      const raw = localStorage.getItem(AB_KEY);
      let last = 0;
      if (raw) { const ab = JSON.parse(raw); last = ab && ab.at ? new Date(ab.at).getTime() : 0; }
      if (Date.now() - last > DAY) writeAutoBackup(db);
    } catch (e) {}
  }
  function readAutoBackup() {
    try {
      const raw = localStorage.getItem(AB_KEY);
      if (!raw) return null;
      const ab = JSON.parse(raw);
      const data = ab && ab.data ? normalizeDB(ab.data) : null;
      return data ? { at: ab.at, data: data } : null;
    } catch (e) { return null; }
  }

  function saveDB() {
    if (window.dzDesktop && window.dzDesktop.storageWrite) {
      window.dzDesktop.storageWrite(db).catch(function () {});
    } else {
      try { localStorage.setItem(DB_KEY, JSON.stringify(db)); } catch (e) {}
    }
    autoBackup();
  }
  function wipeStorage() {
    if (window.dzDesktop && window.dzDesktop.storageWipe) {
      window.dzDesktop.storageWipe().catch(function () {});
    }
    try {
      localStorage.removeItem(DB_KEY);
      localStorage.removeItem(AB_KEY);
    } catch (e) {}
    setUnlocked(false);
  }

  // ---------- derived data ----------

  function customerById(id) { return db.customers.find((c) => c.id === id) || null; }
  function productById(id) { return db.products.find((p) => p.id === id) || null; }
  function invoiceById(id) { return db.invoices.find((i) => i.id === id) || null; }
  function paidOf(invId) { return round(db.payments.filter((p) => p.invoiceId === invId).reduce((s, p) => s + p.amount, 0)); }
  function remainingOf(inv) { return round(inv.total - paidOf(inv.id)); }
  function profitOf(inv) { return round(inv.total - inv.items.reduce((s, it) => s + (Number(it.cost) || 0) * it.qty, 0)); }
  function customerName(id) { const c = customerById(id); return c ? c.name : t("common.cashCustomer"); }
  function creditInvoices() { return db.invoices.filter((inv) => remainingOf(inv) > 0.5); }

  function debtors() {
    const map = {};
    creditInvoices().forEach((inv) => {
      const key = inv.customerId || "__none";
      if (!map[key]) map[key] = { customer: customerById(key), invoices: [], total: 0, minDays: null };
      map[key].invoices.push(inv);
      map[key].total += remainingOf(inv);
      if (inv.dueDate) {
        const d = daysFromToday(inv.dueDate);
        if (map[key].minDays === null || d < map[key].minDays) map[key].minDays = d;
      }
    });
    return Object.values(map).sort((a, b) => {
      const aLate = a.minDays !== null && a.minDays < 0 ? 1 : 0;
      const bLate = b.minDays !== null && b.minDays < 0 ? 1 : 0;
      if (aLate !== bLate) return bLate - aLate;
      return b.total - a.total;
    });
  }

  function debtorStatus(d) {
    if (d.minDays !== null && d.minDays < 0) {
      return { tone: "late", text: d.minDays === -1 ? t("due.overdue1") : t("due.overdue", { n: -d.minDays }) };
    }
    const upcoming = d.invoices.filter((i) => i.dueDate).map((i) => daysFromToday(i.dueDate)).filter((n) => n >= 0).sort((a, b) => a - b)[0];
    if (upcoming === 0) return { tone: "soon", text: t("due.today") };
    if (upcoming === 1) return { tone: "ok", text: t("due.inDays1") };
    if (upcoming != null) return { tone: "ok", text: t("due.inDays", { n: upcoming }) };
    return { tone: "muted", text: t("due.none") };
  }

  function periodRange(period) {
    const now = Date.now();
    if (period === "day") return [startOfDay(now), endOfDay(now)];
    if (period === "week") return [startOfDay(now - 6 * DAY), endOfDay(now)];
    const d = new Date(now);
    return [new Date(d.getFullYear(), d.getMonth(), 1).getTime(), endOfDay(now)];
  }

  function statsFor(period) {
    const range = periodRange(period);
    const invs = db.invoices.filter((i) => { const x = new Date(i.createdAt).getTime(); return x >= range[0] && x <= range[1]; });
    const sales = invs.reduce((s, i) => s + i.total, 0);
    const profit = invs.reduce((s, i) => s + profitOf(i), 0);
    const newCredit = invs.reduce((s, i) => s + Math.max(0, remainingOf(i)), 0);
    const cash = db.payments.filter((p) => { const x = new Date(p.at).getTime(); return x >= range[0] && x <= range[1]; }).reduce((s, p) => s + p.amount, 0);
    const expenses = (db.expenses || []).filter((e) => { const x = new Date(e.at).getTime(); return x >= range[0] && x <= range[1]; }).reduce((s, e) => s + (Number(e.amount) || 0), 0);
    return { sales: round(sales), profit: round(profit), expenses: round(expenses), net: round(profit - expenses), newCredit: round(newCredit), cash: round(cash), count: invs.length };
  }

  function expensesIn(period) {
    const range = periodRange(period);
    return (db.expenses || [])
      .filter((e) => { const x = new Date(e.at).getTime(); return x >= range[0] && x <= range[1]; })
      .sort((a, b) => new Date(b.at) - new Date(a.at));
  }

  function topProducts(period) {
    const range = periodRange(period);
    const map = {};
    db.invoices.forEach((inv) => {
      const x = new Date(inv.createdAt).getTime();
      if (x < range[0] || x > range[1]) return;
      inv.items.forEach((it) => {
        const key = it.productId || "name:" + it.name;
        if (!map[key]) map[key] = { name: it.name, qty: 0, revenue: 0 };
        map[key].qty += it.qty;
        map[key].revenue += it.qty * it.price;
      });
    });
    return Object.values(map).sort((a, b) => b.revenue - a.revenue).slice(0, 4);
  }

  function last7Days() {
    const out = [];
    for (let i = 6; i >= 0; i--) {
      const dayStart = startOfDay(Date.now() - i * DAY);
      const dayEnd = endOfDay(dayStart);
      const total = db.invoices
        .filter((inv) => { const x = new Date(inv.createdAt).getTime(); return x >= dayStart && x <= dayEnd; })
        .reduce((s, inv) => s + inv.total, 0);
      out.push({ label: WEEKDAYS[lang][new Date(dayStart).getDay()], total: total, isToday: i === 0 });
    }
    return out;
  }

  function waNumber(phone) {
    let d = digits(phone);
    if (!d) return "";
    if (d.indexOf("213") === 0) return d;
    if (d.charAt(0) === "0") return "213" + d.slice(1);
    if (d.length === 9) return "213" + d;
    return d;
  }

  function waLink(customer, amount) {
    const shop = db.merchant.shopName || "DzInvoice";
    const msg = t("cust.reminderMsg", { name: customer ? customer.name : t("common.cashCustomer"), shop: shop, amount: da(amount) });
    const num = waNumber(customer && customer.phone);
    const base = num.length >= 11 ? "https://wa.me/" + num : "https://wa.me/";
    return base + "?text=" + encodeURIComponent(msg);
  }

  // ---------- rendering: shell ----------

  function renderHeader() {
    const el = $("#app-header");
    if (!el) return;
    el.innerHTML =
      '<div class="h-brand">' +
        '<span class="brand-mark" aria-hidden="true">Dz</span>' +
        '<div class="h-title"><strong>' + esc(db.merchant.shopName) + '</strong><small>' + esc(t("app.demo")) + '</small></div>' +
      '</div>' +
      '<div class="h-actions">' +
        '<div class="lang-switch" role="group" aria-label="Language">' +
          '<button type="button" data-action="lang" data-lang="ar" class="' + (lang === "ar" ? "is-active" : "") + '" aria-pressed="' + (lang === "ar") + '">AR</button>' +
          '<button type="button" data-action="lang" data-lang="fr" class="' + (lang === "fr" ? "is-active" : "") + '" aria-pressed="' + (lang === "fr") + '">FR</button>' +
        '</div>' +
        '<button type="button" class="icon-btn" data-action="open-settings" aria-label="' + esc(t("settings.title")) + '">⚙️</button>' +
      '</div>';
  }

  function renderNav() {
    const el = $("#app-nav");
    if (!el) return;
    const items = [
      { view: "home", icon: "🏠", label: t("nav.home") },
      { view: "credit", icon: "📒", label: t("nav.credit") },
      { view: "sale", fab: true, label: t("nav.sale") },
      { view: "stock", icon: "📦", label: t("nav.stock") },
      { view: "reports", icon: "📊", label: t("nav.reports") }
    ];
    el.innerHTML = items.map(function (it) {
      if (it.fab) {
        return '<div class="nav-fab-wrap"><button type="button" class="nav-fab" data-action="nav" data-view="sale" aria-label="' + esc(it.label) + '">+</button><span class="nav-fab-label">' + esc(it.label) + '</span></div>';
      }
      return '<button type="button" class="nav-item' + (ui.view === it.view ? " is-active" : "") + '" data-action="nav" data-view="' + it.view + '"><span class="ico" aria-hidden="true">' + it.icon + '</span><span>' + esc(it.label) + '</span></button>';
    }).join("");
  }

  function renderMain(keepScroll) {
    const el = $("#app-main");
    if (!el) return;
    const top = el.scrollTop;
    let html = "";
    if (ui.view === "home") html = viewHome();
    else if (ui.view === "credit") html = viewCredit();
    else if (ui.view === "sale") html = viewSale();
    else if (ui.view === "stock") html = viewStock();
    else if (ui.view === "reports") html = viewReports();
    el.innerHTML = html;
    el.scrollTop = keepScroll ? top : 0;
  }

  let qrCameraStream = null;
  let qrCameraTimer = null;

  function stopQrCamera() {
    if (qrCameraTimer) cancelAnimationFrame(qrCameraTimer);
    qrCameraTimer = null;
    if (qrCameraStream) {
      qrCameraStream.getTracks().forEach(function (track) { track.stop(); });
      qrCameraStream = null;
    }
  }

  async function startQrCamera() {
    stopQrCamera();
    ui.qrCameraError = "";
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error("camera unavailable");
      qrCameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      const video = $("#qr-video");
      if (!video) return;
      video.srcObject = qrCameraStream;
      await video.play();
      const canvas = $("#qr-canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      function scanFrame() {
        if (!video.videoWidth) { qrCameraTimer = requestAnimationFrame(scanFrame); return; }
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const result = typeof jsQR === "function" ? jsQR(image.data, image.width, image.height, { inversionAttempts: "dontInvert" }) : null;
        if (result && result.data) processInventoryScan(result.data);
        qrCameraTimer = requestAnimationFrame(scanFrame);
      }
      qrCameraTimer = requestAnimationFrame(scanFrame);
    } catch (error) {
      ui.qrCameraError = t("qr.cameraDenied");
      renderSheet();
    }
  }

  function processInventoryScan(rawText) {
    const now = Date.now();
    if (ui.qrLast === String(rawText).trim() && now - ui.qrLastAt < 1200) return;
    ui.qrLast = String(rawText).trim();
    ui.qrLastAt = now;
    const decoded = decodeInventoryScan(rawText);
    if (decoded.kind === "receipt") {
      toast(t("qr.receiptIgnored"));
      return;
    }
    if (!decoded.sku) return toast(t("qr.empty"));
    ui.qrSku = decoded.sku;
    const p = db.products.find(function (item) { return String(item.sku || "").toUpperCase() === decoded.sku; });
    ui.qrProductId = p ? p.id : "";
    ui.qrQty = 1;
    stopQrCamera();
    ui.sheet = { type: "qrResult" };
    renderSheet();
  }

  function renderSheet() {
    const root = $("#sheet-root");
    if (!root) return;
    if (!ui.sheet) {
      root.hidden = true;
      root.innerHTML = "";
      return;
    }
    let body = "";
    if (ui.sheet.type === "customer") body = sheetCustomer(ui.sheet.customerId);
    else if (ui.sheet.type === "customerEdit") body = sheetCustomerEdit(ui.sheet.customerId);
    else if (ui.sheet.type === "payment") body = sheetPayment(ui.sheet.invoiceId);
    else if (ui.sheet.type === "product") body = sheetProduct(ui.sheet.productId);
    else if (ui.sheet.type === "settings") body = sheetSettings();
    else if (ui.sheet.type === "pin") body = sheetPin(ui.sheet.mode);
    else if (ui.sheet.type === "receipt") body = sheetReceipt(ui.sheet.invoiceId);
    else if (ui.sheet.type === "importConfirm") body = sheetImportConfirm();
    else if (ui.sheet.type === "expense") body = sheetExpense();
    else if (ui.sheet.type === "customerNew") body = sheetCustomerNew();
    else if (ui.sheet.type === "stockImport") body = sheetStockImport();
    else if (ui.sheet.type === "voice") body = sheetVoice();
    else if (ui.sheet.type === "qrScan") body = sheetQrScan();
    else if (ui.sheet.type === "qrResult") body = sheetQrScanResult();
    root.hidden = false;
    root.innerHTML =
      '<div class="sheet-backdrop" data-action="close-sheet"></div>' +
      '<div class="sheet" role="dialog" aria-modal="true"><div class="sheet-handle"></div>' + body + '</div>';
  }

  function render() {
    if (db) {
      renderHeader();
      renderNav();
      renderMain(false);
      renderSheet();
    } else {
      const h = $("#app-header");
      const m = $("#app-main");
      const n = $("#app-nav");
      const s = $("#sheet-root");
      if (h) h.innerHTML = "";
      if (m) m.innerHTML = "";
      if (n) n.innerHTML = "";
      if (s) { s.hidden = true; s.innerHTML = ""; }
    }
    renderGate();
  }

  // ---------- rendering: gates (onboarding / lock) ----------

  function renderGate() {
    const root = $("#gate-root");
    if (!root) return;
    if (!ui.gate) {
      root.hidden = true;
      root.innerHTML = "";
      return;
    }
    root.hidden = false;
    root.innerHTML = ui.gate === "onboarding" ? gateOnboarding() : gateLock();
  }

  function gateOnboarding() {
    const pinValid = digits(ui.onbPin);
    const dots = function (v) {
      let s = "";
      for (let i = 0; i < 4; i++) s += '<span class="' + (i < v.length ? "on" : "") + '"></span>';
      return s;
    };
    return '<div class="gate onb">' +
      '<div class="onb-top">' +
        '<span class="brand-mark big" aria-hidden="true">Dz</span>' +
        '<h1>' + t("onb.welcome") + "</h1>" +
        "<p>" + t("onb.sub") + "</p>" +
      "</div>" +
      '<div class="onb-form">' +
        '<div class="field"><label>' + t("onb.lang") + "</label>" +
          '<div class="seg">' +
            '<button type="button" class="' + (lang === "ar" ? "is-active" : "") + '" data-action="lang" data-lang="ar">العربية</button>' +
            '<button type="button" class="' + (lang === "fr" ? "is-active" : "") + '" data-action="lang" data-lang="fr">Français</button>' +
          "</div></div>" +
        '<div class="field"><label for="onb-shop">' + t("onb.shop") + "</label>" +
          '<input id="onb-shop" type="text" data-model="onbShop" value="' + esc(ui.onbShop) + '" placeholder="' + esc(t("onb.shopPh")) + '" autocomplete="organization"></div>' +
        '<div class="field"><label for="onb-pin">' + t("onb.pin") + ' <small class="label-hint">' + t("onb.pinHint") + "</small></label>" +
          '<div class="pin-row">' +
            '<input id="onb-pin" class="pin-input" type="password" inputmode="numeric" maxlength="4" autocomplete="new-password" data-model="onbPin" value="' + esc(pinValid) + '" placeholder="' + esc(t("onb.pinPh")) + '" aria-label="' + esc(t("onb.pin")) + '">' +
            '<input id="onb-pin2" class="pin-input" type="password" inputmode="numeric" maxlength="4" autocomplete="new-password" data-model="onbPin2" value="' + esc(digits(ui.onbPin2)) + '" placeholder="' + esc(t("onb.pinPh")) + '" aria-label="' + esc(t("onb.pinConfirm")) + '">' +
          "</div></div>" +
        '<button type="button" class="btn btn-primary btn-block btn-save" data-action="onb-start">' + t("onb.start") + "</button>" +
        '<button type="button" class="btn btn-ghost btn-block" data-action="onb-demo">' + t("onb.demo") + "</button>" +
        '<p class="hint center">' + t("onb.demoHint") + "</p>" +
      "</div>" +
      '<p class="gate-foot">' + t("settings.note") + "</p>" +
      "</div>";
  }

  function gateLock() {
    const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "back"];
    const shop = db && db.merchant ? db.merchant.shopName : "";
    let dots = "";
    for (let i = 0; i < 4; i++) dots += '<span class="' + (i < ui.lockPin.length ? "on" : "") + '"></span>';
    let inner;
    if (ui.lockForgot) {
      inner = '<div class="lock-forgot">' +
        '<span class="big-emoji" aria-hidden="true">🔐</span>' +
        "<h2>" + t("lock.forgotTitle") + "</h2>" +
        "<p>" + t("lock.forgotText") + "</p>" +
        '<button type="button" class="btn ' + (ui.lockResetArmed ? "btn-danger" : "btn-danger-soft") + ' btn-block" data-action="lock-reset">' + (ui.lockResetArmed ? t("lock.resetConfirm") : t("lock.reset")) + "</button>" +
        '<button type="button" class="btn btn-ghost btn-block" data-action="lock-forgot-back">' + t("lock.back") + "</button>" +
        "</div>";
    } else {
      inner = '<div class="lock-head">' +
          '<span class="brand-mark big" aria-hidden="true">Dz</span>' +
          "<h2>" + t("lock.title") + "</h2>" +
          "<small>" + esc(shop) + "</small>" +
        "</div>" +
        '<div class="lock-dots' + (ui.lockError ? " is-error" : "") + '" aria-hidden="true">' + dots + "</div>" +
        '<p class="lock-err">' + (ui.lockError ? t("lock.wrong") : "") + "</p>" +
        '<div class="keypad lock-pad">' + keys.map(function (k) {
          if (k === "") return '<span class="key-spacer"></span>';
          if (k === "back") return '<button type="button" class="key fn" data-action="lock-key" data-key="back" aria-label="back">⌫</button>';
          return '<button type="button" class="key" data-action="lock-key" data-key="' + k + '">' + k + "</button>";
        }).join("") + "</div>" +
        '<button type="button" class="link-btn lock-forgot-link" data-action="lock-forgot">' + t("lock.forgot") + "</button>";
    }
    return '<div class="gate lock">' + inner + "</div>";
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 2600);
  }

  // ---------- rendering: home ----------

  function itemsSummary(inv) {
    if (inv.items.length === 1) {
      const it = inv.items[0];
      return esc(it.name) + (it.qty > 1 ? " ×" + it.qty : "");
    }
    return inv.items.length + " " + t("common.items");
  }

  function invoiceBadge(inv) {
    const rem = remainingOf(inv);
    if (rem <= 0.5) return inv.dueDate ? '<span class="badge ok">' + t("badge.paid") + "</span>" : '<span class="badge muted">' + t("badge.cash") + "</span>";
    return '<span class="badge warn">' + t("badge.credit") + "</span>";
  }

  function invoiceRow(inv) {
    const c = inv.customerId ? customerById(inv.customerId) : null;
    const name = c ? c.name : t("common.cashCustomer");
    const rem = remainingOf(inv);
    const clickable = !!(c && rem > 0.5);
    const inner =
      '<span class="avatar tone-' + toneOf(c ? c.id : "cash") + '">' + (c ? esc(name.slice(0, 1)) : "💵") + "</span>" +
      '<div class="row-main"><strong>' + esc(name) + "</strong><small>" + fmtDate(inv.createdAt) + " • " + itemsSummary(inv) + "</small></div>" +
      '<div class="row-end"><strong class="amt">' + da(inv.total) + "</strong>" + invoiceBadge(inv) + "</div>";
    if (clickable) {
      return '<button type="button" class="row row-btn" data-action="open-customer" data-id="' + c.id + '">' + inner + "</button>";
    }
    return '<div class="row">' + inner + "</div>";
  }

  function viewHome() {
    const s = statsFor("day");
    const ds = debtors();
    const totalDebt = ds.reduce(function (a, d) { return a + d.total; }, 0);
    const low = db.products.filter(function (p) { return p.qty <= p.alert; });
    const recent = db.invoices.slice().sort(function (a, b) { return new Date(b.createdAt) - new Date(a.createdAt); }).slice(0, 4);
    const arrow = lang === "ar" ? "←" : "→";

    let html = '<section class="view">';
    html += '<div class="stats">' +
      '<div class="stat stat-sales"><small>' + t("home.salesToday") + "</small><strong>" + da(s.sales) + "</strong></div>" +
      '<div class="stat stat-cash"><small>' + t("home.cashToday") + "</small><strong>" + da(s.cash) + "</strong></div>" +
      '<div class="stat stat-credit"><small>' + t("home.creditToday") + "</small><strong>" + da(s.newCredit) + "</strong></div>" +
      '<div class="stat stat-profit"><small>' + t("home.profitToday") + "</small><strong>" + da(s.net) + "</strong></div>" +
      "</div>";

    html += '<button type="button" class="debt-hero' + (totalDebt > 0 ? "" : " is-clear") + '" data-action="nav" data-view="credit">' +
      "<div>" +
        '<span class="debt-label">' + t("home.debtTitle") + "</span>" +
        "<strong>" + (totalDebt > 0 ? da(totalDebt) : t("home.debtNone")) + "</strong>" +
        (ds.length ? "<small>" + (ds.length === 1 ? t("home.debtCount1") : t("home.debtCount", { n: ds.length })) + "</small>" : "") +
      "</div>" +
      '<span class="debt-cta">' + t("home.openLedger") + " " + arrow + "</span>" +
      "</button>";

    if (low.length) {
      html += '<div class="section-title"><span>' + t("home.lowStock") + "</span></div>";
      html += '<div class="list">' + low.map(function (p) {
        return '<button type="button" class="row row-btn" data-action="open-product" data-id="' + p.id + '">' +
          '<span class="avatar tone-red" aria-hidden="true">📦</span>' +
          '<div class="row-main"><strong>' + esc(p.name) + "</strong><small>" + da(p.price) + "</small></div>" +
          '<div class="row-end"><span class="badge late">' + t("home.lowStockLeft", { n: p.qty }) + "</span></div>" +
          "</button>";
      }).join("") + "</div>";
    }

    html += '<div class="section-title"><span>' + t("home.recent") + "</span></div>";
    if (recent.length) {
      html += '<div class="list">' + recent.map(invoiceRow).join("") + "</div>";
    } else {
      html += '<div class="empty"><span class="big">🧾</span><p>' + t("home.noSales") + "</p></div>";
    }
    html += "</section>";
    return html;
  }

  // ---------- rendering: credit notebook ----------

  function debtorRow(d) {
    const c = d.customer;
    const name = c ? c.name : t("common.cashCustomer");
    const st = debtorStatus(d);
    const id = c ? c.id : "";
    const inner =
      '<span class="avatar tone-' + toneOf(c ? c.id : "x") + '">' + esc(name.slice(0, 1)) + "</span>" +
      '<div class="row-main"><strong>' + esc(name) + '</strong><span class="badge ' + st.tone + '">' + esc(st.text) + "</span></div>" +
      '<div class="row-end"><strong class="amt">' + da(d.total) + "</strong><small>" + t("common.invCount", { n: d.invoices.length }) + "</small></div>";
    if (!c) return '<div class="row">' + inner + "</div>";
    return '<button type="button" class="row row-btn" data-action="open-customer" data-id="' + id + '">' + inner + "</button>";
  }

  function filteredDebtors() {
    const all = debtors();
    const q = ui.creditQuery.trim().toLowerCase();
    const qd = digits(q);
    let list = ui.creditFilter === "late" ? all.filter(function (d) { return d.minDays !== null && d.minDays < 0; }) : all;
    if (q) {
      list = list.filter(function (d) {
        const c = d.customer;
        if (!c) return false;
        const nameMatch = c.name.toLowerCase().indexOf(q) !== -1;
        const phoneMatch = qd.length > 0 && digits(c.phone).indexOf(qd) !== -1;
        return nameMatch || phoneMatch;
      });
    }
    return list;
  }

  function creditListHtml() {
    const all = debtors();
    const list = filteredDebtors();
    if (all.length === 0) {
      return '<div class="empty"><span class="big">🎉</span><strong>' + t("credit.emptyTitle") + "</strong><p>" + t("credit.emptyDesc") + "</p></div>";
    }
    if (list.length === 0) {
      if (ui.creditQuery.trim()) return '<div class="empty"><span class="big">🔍</span><p>' + t("search.none") + "</p></div>";
      return '<div class="empty"><span class="big">👍</span><p>' + t("credit.noLate") + "</p></div>";
    }
    return '<div class="list">' + list.map(debtorRow).join("") + "</div>";
  }

  function viewCredit() {
    const all = debtors();
    const late = all.filter(function (d) { return d.minDays !== null && d.minDays < 0; });
    const total = all.reduce(function (s, d) { return s + d.total; }, 0);

    let html = '<section class="view">';
    html += '<div class="view-head"><h2>' + t("nav.credit") + '</h2><button type="button" class="btn btn-primary btn-sm" data-action="new-customer">' + t("cust.new") + "</button></div>";
    html += '<div class="debt-hero is-static">' +
      "<div>" +
        '<span class="debt-label">' + t("credit.total") + "</span>" +
        "<strong>" + da(total) + "</strong>" +
        "<small>" + (all.length === 1 ? t("credit.debtors1") : t("credit.debtors", { n: all.length })) + "</small>" +
      "</div>" +
      '<span class="debt-emoji" aria-hidden="true">📒</span>' +
      "</div>";

    html += '<div class="seg seg-spaced">' +
      '<button type="button" class="' + (ui.creditFilter === "all" ? "is-active" : "") + '" data-action="credit-filter" data-filter="all">' + t("credit.filterAll") + "</button>" +
      '<button type="button" class="' + (ui.creditFilter === "late" ? "is-active" : "") + '" data-action="credit-filter" data-filter="late">' + t("credit.filterLate") + (late.length ? " (" + late.length + ")" : "") + "</button>" +
      "</div>";

    if (all.length > 0) {
      html += '<div class="search-box"><span aria-hidden="true">🔍</span>' +
        '<input type="search" data-model="creditQuery" value="' + esc(ui.creditQuery) + '" placeholder="' + esc(t("search.credit")) + '" aria-label="' + esc(t("search.credit")) + '"></div>';
    }

    html += '<div id="credit-list">' + creditListHtml() + "</div>";
    html += "</section>";
    return html;
  }

  // ---------- rendering: sale ----------

  function saleTotal() {
    if (ui.saleMode === "amount") return Number(ui.saleAmount || 0) || 0;
    return Object.keys(ui.cart).reduce(function (s, pid) {
      const p = productById(pid);
      return p ? s + p.price * ui.cart[pid] : s;
    }, 0);
  }

  function keypad() {
    const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0", "back"];
    return '<div class="keypad">' + keys.map(function (k) {
      if (k === "back") return '<button type="button" class="key fn" data-action="key" data-key="back" aria-label="back">⌫</button>';
      return '<button type="button" class="key" data-action="key" data-key="' + k + '">' + k + "</button>";
    }).join("") + "</div>";
  }

  function productPicker() {
    const cartRows = Object.keys(ui.cart).map(function (pid) {
      const p = productById(pid);
      if (!p) return "";
      const qty = ui.cart[pid];
      return '<div class="row cart-row">' +
        '<div class="row-main"><strong>' + esc(p.name) + "</strong><small>" + da(p.price) + " × " + qty + " = " + da(p.price * qty) + "</small></div>" +
        '<div class="step">' +
          '<button type="button" data-action="cart-dec" data-id="' + p.id + '" aria-label="-">−</button>' +
          "<strong>" + qty + "</strong>" +
          '<button type="button" data-action="cart-inc" data-id="' + p.id + '" aria-label="+">+</button>' +
        "</div>" +
        "</div>";
    }).join("");

    const grid = db.products.map(function (p) {
      const left = p.qty - (ui.cart[p.id] || 0);
      return '<button type="button" class="prod-btn" data-action="prod-add" data-id="' + p.id + '"' + (left <= 0 ? " disabled" : "") + ">" +
        "<strong>" + esc(p.name) + "</strong>" +
        "<span>" + da(p.price) + "</span>" +
        "<small>" + (left <= 0 ? t("sale.outOfStock") : t("sale.inStock", { n: left })) + "</small>" +
        "</button>";
    }).join("");
    const cartIds = Object.keys(ui.cart);
    const cartUnits = cartIds.reduce(function (sum, pid) { return sum + (Number(ui.cart[pid]) || 0); }, 0);
    const summary = '<div class="sale-order-summary" aria-live="polite">' +
      '<div><small>' + t("sale.orderSummary") + "</small><strong>" + t("sale.orderCounts", { items: cartIds.length, units: cartUnits }) + "</strong></div>" +
      '<div class="sale-order-total"><small>' + t("sale.orderTotal") + "</small><strong>" + da(saleTotal()) + "</strong></div>" +
      '<p>' + t("sale.singleInvoice") + "</p></div>";

    return summary +
      '<div class="cart-list">' + (cartRows || '<p class="hint center">' + t("sale.cartEmpty") + "</p>") + "</div>" +
      '<p class="hint center">' + t("sale.tapProducts") + "</p>" +
      '<div class="prod-grid">' + grid + "</div>";
  }

  function saleCustomerFields(isCredit) {
    const options = db.customers.map(function (c) {
      return '<option value="' + c.id + '"' + (ui.saleCustomerId === c.id ? " selected" : "") + ">" + esc(c.name) + "</option>";
    }).join("");
    const isNew = ui.saleCustomerId === "__new";
    return '<div class="field sale-customer-field"><label for="sale-customer">' + t("sale.customer") + (isCredit ? ' <span class="required-mark">*</span>' : "") + "</label>" +
      '<select id="sale-customer" data-action="sale-customer">' +
        '<option value=""' + (ui.saleCustomerId === "" ? " selected" : "") + ">" + t("sale.pickCustomer") + "</option>" +
        options +
        '<option value="__new"' + (isNew ? " selected" : "") + ">" + t("sale.newCustomer") + "</option>" +
      "</select>" + (!isCredit ? '<small class="field-hint">' + t("sale.customerOptional") + "</small>" : "") + "</div>" +
      (isNew
        ? '<div class="field"><label for="sale-cname">' + t("sale.custName") + "</label>" +
            '<div class="input-mic"><input id="sale-cname" type="text" data-model="saleCustName" value="' + esc(ui.saleCustName) + '" placeholder="' + esc(t("sale.custNamePh")) + '">' + micBtn("#sale-cname") + "</div></div>" +
          '<div class="field"><label for="sale-cphone">' + t("sale.custPhone") + "</label>" +
            '<input id="sale-cphone" type="tel" inputmode="tel" data-model="saleCustPhone" value="' + esc(ui.saleCustPhone) + '" placeholder="' + esc(t("sale.custPhonePh")) + '"></div>'
        : "");
  }

  function creditFields() {
    function dueBtn(days, label) {
      return '<button type="button" class="chip' + (ui.dueDays === days ? " is-active" : "") + '" data-action="due" data-days="' + days + '">' + label + "</button>";
    }
    return '<div class="field"><label>' + t("sale.due") + "</label>" +
        '<div class="chips">' + dueBtn(7, t("sale.due7")) + dueBtn(14, t("sale.due14")) + dueBtn(30, t("sale.due30")) + dueBtn(0, t("sale.dueNone")) + "</div>" +
      "</div>" +
      '<div class="field"><label for="sale-firstpay">' + t("sale.firstPay") + "</label>" +
        '<input id="sale-firstpay" type="number" inputmode="numeric" min="0" data-model="firstPay" value="' + esc(ui.firstPay) + '" placeholder="0"></div>';
  }

  function saleExtraFields() {
    const open = ui.extraOpen;
    let html = '<div class="sale-extra' + (open ? " is-open" : "") + '">' +
      '<button type="button" class="extra-toggle" data-action="sale-extra" aria-expanded="' + (open ? "true" : "false") + '">' +
        '<span>🔖 ' + t("sale.extra") + "</span>" +
        '<small>' + (open ? t("sale.extraHide") : t("sale.extraShow")) + "</small>" +
      "</button>";
    if (open) {
      const chips = [[0, t("sale.wNone")], [3, t("sale.w3")], [6, t("sale.w6")], [12, t("sale.w12")]].map(function (c) {
        return '<button type="button" class="chip' + (ui.warranty === c[0] ? " is-active" : "") + '" data-action="warranty" data-months="' + c[0] + '">' + esc(c[1]) + "</button>";
      }).join("");
      html += '<div class="extra-body">' +
        '<div class="field"><label for="sale-imei">' + t("sale.imei") + ' <small class="label-hint">' + t("common.optional") + "</small></label>" +
          '<input id="sale-imei" type="text" inputmode="numeric" autocomplete="off" maxlength="15" data-model="imei" value="' + esc(ui.imei) + '" placeholder="' + esc(t("sale.imeiPh")) + '"></div>' +
        '<div class="field"><label>' + t("sale.warranty") + '</label><div class="chips">' + chips + "</div></div>" +
        "</div>";
    }
    return html + "</div>";
  }

  function viewSale() {
    const total = saleTotal();
    const isCredit = ui.salePay === "credit";
    return '<section class="view sale-view">' +
      '<div class="view-head sale-head">' +
        '<button type="button" class="icon-btn" data-action="nav" data-view="home" aria-label="' + esc(t("common.close")) + '">✕</button>' +
        "<h2>" + t("sale.title") + "</h2>" +
        '<button type="button" class="icon-btn mic-btn' + (ui.listening ? " is-listening" : "") + '" data-action="voice" aria-label="' + esc(t("voice.mic")) + '" title="' + esc(t("voice.mic")) + '">🎙️</button>' +
      "</div>" +
      '<div class="seg sale-mode">' +
        '<button type="button" class="' + (ui.saleMode === "amount" ? "is-active" : "") + '" data-action="sale-mode" data-mode="amount">' + t("sale.modeAmount") + "</button>" +
        '<button type="button" class="' + (ui.saleMode === "product" ? "is-active" : "") + '" data-action="sale-mode" data-mode="product">' + t("sale.modeProduct") + "</button>" +
      "</div>" +
      '<div class="amount-box sale-amount"><small>' + (ui.saleMode === "amount" ? t("sale.amountLabel") : t("sale.modeProduct")) + "</small><strong>" + da(total) + "</strong></div>" +
      '<div class="sale-catalog">' + (ui.saleMode === "amount" ? keypad() : productPicker()) + "</div>" +
      '<div class="sale-pay sale-checkout">' +
        '<div class="seg seg-pay">' +
          '<button type="button" class="' + (!isCredit ? "is-active" : "") + '" data-action="sale-pay" data-pay="cash">💵 ' + t("sale.payCash") + "</button>" +
          '<button type="button" class="' + (isCredit ? "is-active" : "") + '" data-action="sale-pay" data-pay="credit">📒 ' + t("sale.payCredit") + "</button>" +
        "</div>" +
        saleCustomerFields(isCredit) +
        (isCredit ? creditFields() : "") +
        saleExtraFields() +
        '<button type="button" class="btn btn-primary btn-block btn-save" data-action="save-sale">' + t("sale.save") + " • " + da(total) + "</button>" +
      "</div>" +
      "</section>";
  }

  // ---------- v2.3: stock import (Excel .xlsx / CSV) ----------

  const STOCK_IMPORT_MAX = 2000;
  const STOCK_COLS = {
    name: ["اسم", "منتج", "سلعه", "تسميه", "nom", "produit", "article", "designation", "libelle", "name", "product", "item", "description"],
    cost: ["شراء", "تكلفه", "achat", "cout", "cost", "buy", "revient"],
    price: ["بيع", "ثمن", "سعر", "vente", "prix", "price", "sell", "tarif"],
    qty: ["كميه", "عدد", "مخزون", "stock", "quantit", "qte", "qty", "nombre"],
    alert: ["تنبيه", "الحد", "alerte", "seuil", "alert", "minimum", "min"]
  };

  function cleanCell(v) {
    return String(v == null ? "" : v).replace(/[\u200b-\u200f\ufeff\u00a0]/g, " ").replace(/\s+/g, " ").trim();
  }

  // Normalised key for matching product names and column headers
  // (Arabic diacritics/tatweel removed, alef/ya/ta-marbuta unified, lowercase).
  function normKey(s) {
    return cleanCell(s)
      .replace(/[\u064b-\u0652\u0640]/g, "")
      .replace(/[أإآٱ]/g, "ا")
      .replace(/ى/g, "ي")
      .replace(/ة/g, "ه")
      .toLowerCase();
  }

  function toAsciiDigits(s) {
    return String(s == null ? "" : s)
      .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
      .replace(/[\u06f0-\u06f9]/g, function (d) { return String(d.charCodeAt(0) - 0x06f0); });
  }

  // Lenient number parser: "1 500", "1.500,50", "1,500", "1500 دج", Arabic-Indic digits…
  function parseNum(v) {
    if (typeof v === "number") return isFinite(v) ? v : null;
    let s = toAsciiDigits(cleanCell(v));
    if (!s) return null;
    s = s.replace(/(دج|د\.ج|DA|DZD|dinars?|دينار)/gi, "").replace(/[\s\u00a0\u202f'٬_]/g, "");
    const hasComma = s.indexOf(",") !== -1;
    const hasDot = s.indexOf(".") !== -1;
    if (hasComma && hasDot) {
      if (s.lastIndexOf(",") > s.lastIndexOf(".")) s = s.replace(/\./g, "").replace(",", ".");
      else s = s.replace(/,/g, "");
    } else if (hasComma) {
      if (/^[+-]?\d{1,3}(,\d{3})+$/.test(s)) s = s.replace(/,/g, "");
      else s = s.replace(",", ".");
    } else if (hasDot) {
      if (/^[+-]?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
    }
    if (!/^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(s)) return null;
    const n = Number(s);
    return isFinite(n) ? n : null;
  }

  function decodeText(buf) {
    const u8 = new Uint8Array(buf);
    if (u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder("utf-16le").decode(u8.subarray(2));
    if (u8.length >= 2 && u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder("utf-16be").decode(u8.subarray(2));
    let text = new TextDecoder("utf-8").decode(u8);
    if (text.indexOf("\ufffd") !== -1) {
      try { text = new TextDecoder("windows-1256").decode(u8); } catch (e) {}
    }
    return text.replace(/^\ufeff/, "");
  }

  function detectDelim(text) {
    const sample = text.slice(0, 4000).split(/\r?\n/).filter(function (l) { return l.trim(); }).slice(0, 5);
    const cands = [";", ",", "\t"];
    let best = ";", bestScore = 0;
    cands.forEach(function (d) {
      let score = 0;
      sample.forEach(function (line) {
        let q = false, c = 0;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (ch === '"') q = !q;
          else if (ch === d && !q) c++;
        }
        score += c;
      });
      if (score > bestScore) { bestScore = score; best = d; }
    });
    return best;
  }

  // RFC-4180-style CSV/TSV parser (quotes, escaped quotes, newlines inside quotes).
  function parseDelimited(text, delim) {
    const rows = [];
    let row = [], cell = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cell += '"'; i++; }
          else q = false;
        } else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === delim) { row.push(cell); cell = ""; }
      else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
      else if (ch !== "\r") cell += ch;
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  // ---- minimal XLSX reader (zip + OOXML), no external library ----

  function readZipEntries(buf) {
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    let eocd = -1;
    const min = Math.max(0, u8.length - 65557);
    for (let i = u8.length - 22; i >= min; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("zip");
    const count = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);
    const entries = {};
    const utf8 = new TextDecoder("utf-8");
    for (let n = 0; n < count; n++) {
      if (off + 46 > u8.length || dv.getUint32(off, true) !== 0x02014b50) throw new Error("zip");
      const method = dv.getUint16(off + 10, true);
      const compSize = dv.getUint32(off + 20, true);
      const nameLen = dv.getUint16(off + 28, true);
      const extraLen = dv.getUint16(off + 30, true);
      const commentLen = dv.getUint16(off + 32, true);
      const localOff = dv.getUint32(off + 42, true);
      const name = utf8.decode(u8.subarray(off + 46, off + 46 + nameLen));
      if (localOff + 30 <= u8.length && dv.getUint32(localOff, true) === 0x04034b50) {
        const dataStart = localOff + 30 + dv.getUint16(localOff + 26, true) + dv.getUint16(localOff + 28, true);
        entries[name] = { method: method, data: u8.subarray(dataStart, Math.min(u8.length, dataStart + compSize)) };
      }
      off += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  async function inflateZipEntry(entry) {
    if (!entry) return null;
    if (entry.method === 0) return entry.data.slice();
    if (entry.method !== 8) throw new Error("zip");
    if (typeof DecompressionStream === "undefined") throw new Error("old");
    const stream = new Blob([entry.data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function parseXml(text) {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (!doc || doc.getElementsByTagName("parsererror").length) throw new Error("xml");
    return doc;
  }

  function attrByLocal(el, local) {
    if (!el || !el.attributes) return "";
    for (let i = 0; i < el.attributes.length; i++) {
      const a = el.attributes[i];
      if (a.localName === local || a.name === local) return a.value;
    }
    return "";
  }

  function xlsxEls(el, local) {
    return Array.prototype.slice.call(el.getElementsByTagNameNS("*", local));
  }

  // Text of a shared-string item or inline string: direct <t> and rich-text runs
  // (<r><t>), skipping phonetic runs (<rPh>).
  function xlsxText(el) {
    let out = "";
    Array.prototype.forEach.call(el.children || [], function (ch) {
      const ln = ch.localName || "";
      if (ln === "t") out += ch.textContent || "";
      else if (ln === "r") {
        Array.prototype.forEach.call(ch.children || [], function (c2) {
          if ((c2.localName || "") === "t") out += c2.textContent || "";
        });
      }
    });
    return out;
  }

  async function parseXlsx(buf) {
    const entries = readZipEntries(buf);
    const dec = new TextDecoder("utf-8");
    // shared strings table (if present)
    let shared = [];
    if (entries["xl/sharedStrings.xml"]) {
      const ssDoc = parseXml(dec.decode(await inflateZipEntry(entries["xl/sharedStrings.xml"])));
      shared = xlsxEls(ssDoc, "si").map(xlsxText);
    }
    // locate the first worksheet via workbook.xml + its relationships
    let sheetPath = "xl/worksheets/sheet1.xml";
    try {
      if (entries["xl/workbook.xml"]) {
        const wbDoc = parseXml(dec.decode(await inflateZipEntry(entries["xl/workbook.xml"])));
        const sheet = xlsxEls(wbDoc, "sheet")[0];
        const rid = attrByLocal(sheet, "id");
        if (rid && entries["xl/_rels/workbook.xml.rels"]) {
          const relsDoc = parseXml(dec.decode(await inflateZipEntry(entries["xl/_rels/workbook.xml.rels"])));
          const rel = xlsxEls(relsDoc, "Relationship").find(function (r) { return attrByLocal(r, "Id") === rid; });
          if (rel) {
            const target = attrByLocal(rel, "Target");
            if (target) sheetPath = target.charAt(0) === "/" ? target.slice(1) : "xl/" + target.replace(/^\.\//, "");
          }
        }
      }
    } catch (e) { /* keep default sheet path */ }
    const sheetEntry = entries[sheetPath] || entries["xl/worksheets/sheet1.xml"];
    if (!sheetEntry) throw new Error("zip");
    const doc = parseXml(dec.decode(await inflateZipEntry(sheetEntry)));
    const rows = [];
    xlsxEls(doc, "row").forEach(function (rowEl) {
      const row = [];
      let autoCol = 0;
      xlsxEls(rowEl, "c").forEach(function (c) {
        const ref = attrByLocal(c, "r") || "";
        const m = /^([A-Z]+)/i.exec(ref);
        let col = autoCol;
        if (m) {
          col = 0;
          const letters = m[1].toUpperCase();
          for (let i = 0; i < letters.length; i++) col = col * 26 + (letters.charCodeAt(i) - 64);
          col -= 1;
        }
        autoCol = col + 1;
        const type = attrByLocal(c, "t");
        const v = xlsxEls(c, "v")[0];
        let val = "";
        if (type === "s") {
          const idx = v ? parseInt(v.textContent || "", 10) : -1;
          val = idx >= 0 && shared[idx] != null ? shared[idx] : "";
        } else if (type === "inlineStr") {
          const is = xlsxEls(c, "is")[0];
          val = is ? xlsxText(is) : "";
        } else {
          val = v ? (v.textContent || "") : "";
        }
        while (row.length < col) row.push("");
        row[col] = val;
      });
      if (row.some(function (x) { return cleanCell(x) !== ""; })) rows.push(row);
    });
    return rows;
  }

  function stockColKind(cell) {
    const h = normKey(cell);
    if (!h) return "";
    const order = ["alert", "cost", "price", "qty", "name"];
    for (let i = 0; i < order.length; i++) {
      const list = STOCK_COLS[order[i]];
      for (let j = 0; j < list.length; j++) {
        if (h.indexOf(normKey(list[j])) !== -1) return order[i];
      }
    }
    return "";
  }

  // Maps raw sheet rows to stock items: detects headers (AR/FR/EN) or falls back
  // to positional columns (name, cost, price, qty, alert), validates and merges duplicates.
  function mapStockRows(rows) {
    const cleanRows = rows.map(function (r) { return Array.isArray(r) ? r.map(cleanCell) : []; })
      .filter(function (r) { return r.some(function (c) { return c !== ""; }); });
    const out = { items: [], skipped: { name: 0, price: 0 }, dupes: 0 };
    if (!cleanRows.length) return out;

    // Look for a header row (AR/FR/EN names) within the first 5 non-empty rows.
    // A row only counts as a header when none of its non-name cells is a number.
    let headerIdx = -1, headerMap = {};
    for (let i = 0; i < Math.min(cleanRows.length, 5) && headerIdx < 0; i++) {
      const map = {};
      cleanRows[i].forEach(function (cell, ci) {
        const k = stockColKind(cell);
        if (k && map[k] == null) map[k] = ci;
      });
      if (map.name == null) continue;
      const hasNumber = cleanRows[i].some(function (cell, ci) { return ci !== map.name && parseNum(cell) != null; });
      if (!hasNumber) { headerIdx = i; headerMap = map; }
    }
    let idx, start = 0;
    if (headerIdx >= 0) {
      idx = { name: headerMap.name, cost: headerMap.cost, price: headerMap.price, qty: headerMap.qty, alert: headerMap.alert };
      start = headerIdx + 1;
    } else {
      const first = cleanRows[0];
      idx = { name: 0, cost: 1, price: 2, qty: 3, alert: 4 };
      const hasNumber = [1, 2, 3, 4].some(function (i) { return parseNum(first[i]) != null; });
      if (!hasNumber && first.length >= 2) start = 1; // unrecognised header row
    }

    const byKey = {};
    for (let r = start; r < cleanRows.length; r++) {
      const row = cleanRows[r];
      const get = function (i) { return i == null || i < 0 ? "" : (row[i] != null ? row[i] : ""); };
      const name = cleanCell(get(idx.name)).slice(0, 120);
      if (normKey(name).length < 2) { out.skipped.name++; continue; }
      const price = parseNum(get(idx.price));
      if (price == null || price <= 0) { out.skipped.price++; continue; }
      const costRaw = parseNum(get(idx.cost));
      const cost = costRaw != null && costRaw > 0 ? round(costRaw) : 0;
      const qtyRaw = parseNum(get(idx.qty));
      const qty = qtyRaw != null && qtyRaw > 0 ? Math.round(qtyRaw) : 0;
      const alertRaw = parseNum(get(idx.alert));
      const alertProvided = alertRaw != null;
      const alert = alertProvided ? Math.max(0, Math.round(alertRaw)) : 3;
      const key = normKey(name);
      const ex = byKey[key];
      if (ex) {
        ex.qty += qty;
        if (cost > 0) ex.cost = cost;
        ex.price = round(price);
        if (alertProvided) ex.alert = alert;
        out.dupes++;
      } else {
        const item = { key: key, name: name, cost: cost, price: round(price), qty: qty, alert: alert, alertProvided: alertProvided };
        byKey[key] = item;
        out.items.push(item);
        if (out.items.length >= STOCK_IMPORT_MAX) break;
      }
    }
    return out;
  }

  async function handleStockImportBuffer(name, buf) {
    const lower = name.toLowerCase();
    const fail = function (key) {
      ui.stockImport = { fileName: name, error: key, items: [], skipped: { name: 0, price: 0 }, dupes: 0, mode: "merge" };
      ui.armed = "";
      renderSheet();
    };
    if (buf.byteLength > 8 * 1024 * 1024) return fail("stockImport.errRead");
    try {
      let rows;
      if (lower.endsWith(".xlsx") || lower.endsWith(".xlsm")) rows = await parseXlsx(buf);
      else if (lower.endsWith(".xls")) return fail("stockImport.errRead");
      else {
        const text = decodeText(buf);
        rows = parseDelimited(text, detectDelim(text));
      }
      const mapped = mapStockRows(rows);
      if (!mapped.items.length) return fail("stockImport.errEmpty");
      ui.stockImport = { fileName: name, error: null, items: mapped.items, skipped: mapped.skipped, dupes: mapped.dupes, mode: "merge" };
      ui.armed = "";
      renderSheet();
    } catch (e) {
      fail(e && e.message === "old" ? "stockImport.errOld" : "stockImport.errRead");
    }
  }

  async function handleStockImportFile(file) {
    if (!file) return;
    const name = String(file.name || "");
    const lower = name.toLowerCase();
    const fail = function (key) {
      ui.stockImport = { fileName: name, error: key, items: [], skipped: { name: 0, price: 0 }, dupes: 0, mode: "merge" };
      ui.armed = "";
      renderSheet();
    };
    if (file.size > 8 * 1024 * 1024) return fail("stockImport.errRead");
    try {
      const buf = await file.arrayBuffer();
      let rows;
      if (lower.endsWith(".xlsx") || lower.endsWith(".xlsm")) {
        rows = await parseXlsx(buf);
      } else if (lower.endsWith(".xls")) {
        return fail("stockImport.errRead");
      } else if (lower.endsWith(".csv") || lower.endsWith(".tsv") || lower.endsWith(".txt")) {
        const text = decodeText(buf);
        rows = parseDelimited(text, detectDelim(text));
      } else {
        const u8 = new Uint8Array(buf.slice(0, 4));
        if (u8[0] === 0x50 && u8[1] === 0x4b) rows = await parseXlsx(buf);
        else { const text = decodeText(buf); rows = parseDelimited(text, detectDelim(text)); }
      }
      const mapped = mapStockRows(rows);
      if (!mapped.items.length) return fail("stockImport.errEmpty");
      ui.stockImport = { fileName: name, error: null, items: mapped.items, skipped: mapped.skipped, dupes: mapped.dupes, mode: "merge" };
      ui.armed = "";
      renderSheet();
    } catch (e) {
      fail(e && e.message === "old" ? "stockImport.errOld" : "stockImport.errRead");
    }
  }

  function applyStockImport() {
    const imp = ui.stockImport;
    if (!imp || imp.error || !imp.items.length) return;
    const items = imp.items;
    if (imp.mode === "replace") {
      if (ui.armed !== "stockReplace") {
        ui.armed = "stockReplace";
        renderSheet();
        return;
      }
      writeAutoBackup(db);
      db.products = items.map(function (it) {
        return { id: uid("p"), name: it.name, cost: it.cost, price: it.price, qty: it.qty, alert: it.alert, sku: generateSku() };
      });
      saveDB();
      ui.armed = "";
      ui.stockImport = null;
      ui.sheet = null;
      ui.view = "stock";
      ui.stockQuery = "";
      render();
      toast(t("stockImport.doneReplace", { n: items.length }));
      return;
    }
    // merge: new items are added; existing ones (same name) get quantity added and prices updated
    const map = {};
    db.products.forEach(function (p) {
      const k = normKey(p.name);
      if (k && !map[k]) map[k] = p;
    });
    let added = 0, updated = 0;
    items.forEach(function (it) {
      const ex = map[it.key];
      if (ex) {
        ex.qty = Math.max(0, Math.round((Number(ex.qty) || 0) + it.qty));
        if (it.cost > 0) ex.cost = it.cost;
        ex.price = it.price;
        if (it.alertProvided) ex.alert = it.alert;
        updated++;
      } else {
        const p = { id: uid("p"), name: it.name, cost: it.cost, price: it.price, qty: it.qty, alert: it.alert, sku: generateSku() };
        db.products.push(p);
        map[it.key] = p;
        added++;
      }
    });
    saveDB();
    ui.armed = "";
    ui.stockImport = null;
    ui.sheet = null;
    ui.view = "stock";
    ui.stockQuery = "";
    render();
    toast(updated ? t("stockImport.doneDetail", { a: added, u: updated }) : t("stockImport.done", { n: added }));
  }

  function downloadStockTemplate() {
    const rows = [
      [t("stock.name"), t("stock.cost"), t("stock.price"), t("stock.qty"), t("stock.alert")],
      [t("stockImport.tpl1"), 900, 1500, 10, 3],
      [t("stockImport.tpl2"), 2200, 3500, 5, 2]
    ];
    const csv = "\ufeff" + rows.map(function (r) { return r.map(csvCell).join(";"); }).join("\r\n") + "\r\n";
    downloadFile("dzinvoice-stock-template.csv", csv, "text/csv;charset=utf-8");
    toast(t("stockImport.tplDone"));
  }

  // ---------- rendering: stock ----------

  function stockListHtml() {
    const q = ui.stockQuery.trim().toLowerCase();
    const list = q ? db.products.filter(function (p) { return p.name.toLowerCase().indexOf(q) !== -1; }) : db.products;
    if (db.products.length === 0) {
      return '<div class="empty"><span class="big">📦</span><p>' + t("stock.empty") + "</p></div>";
    }
    if (list.length === 0) {
      return '<div class="empty"><span class="big">🔍</span><p>' + t("search.none") + "</p></div>";
    }
    return '<div class="list">' + list.map(function (p) {
      const isLow = p.qty <= p.alert;
      return '<div class="row stock-row">' +
        '<span class="avatar tone-' + (isLow ? "red" : "green") + '">' + esc(p.name.slice(0, 1)) + "</span>" +
        '<button type="button" class="row-main row-main-btn" data-action="open-product" data-id="' + p.id + '">' +
          "<strong>" + esc(p.name) + "</strong>" +
          "<small>" + t("stock.buyPrice", { amount: da(p.cost) }) + " • " + da(p.price) + "</small>" +
        "</button>" +
        '<div class="row-end">' +
          '<span class="badge ' + (isLow ? "late" : "ok") + '">' + t("stock.left", { n: p.qty }) + "</span>" +
          '<button type="button" class="link-btn" data-action="open-product" data-id="' + p.id + '">' + t("stock.restock") + "</button>" +
        "</div>" +
        "</div>";
    }).join("") + "</div>";
  }

  function viewStock() {
    const low = db.products.filter(function (p) { return p.qty <= p.alert; });
    let html = '<section class="view">' +
      '<div class="view-head"><h2>' + t("stock.title") + '</h2>' +
        '<div class="view-head-actions">' +
          '<button type="button" class="btn btn-ghost btn-sm" data-action="open-stock-import">' + t("stockImport.btn") + "</button>" +
          '<button type="button" class="btn btn-ghost btn-sm" data-action="scan-qr">' + t("stock.scanQr") + "</button>" +
          '<button type="button" class="btn btn-ghost btn-sm" data-action="print-stock-labels">' + t("stock.labelsQr") + "</button>" +
          '<button type="button" class="btn btn-primary btn-sm" data-action="new-product">' + t("stock.add") + "</button>" +
        "</div></div>";
    if (low.length) html += '<div class="banner warn">⚠️ ' + t("stock.lowBanner", { n: low.length }) + "</div>";
    if (db.products.length > 0) {
      html += '<div class="search-box"><span aria-hidden="true">🔍</span>' +
        '<input type="search" data-model="stockQuery" value="' + esc(ui.stockQuery) + '" placeholder="' + esc(t("search.stock")) + '" aria-label="' + esc(t("search.stock")) + '"></div>';
    }
    html += '<div id="stock-list">' + stockListHtml() + "</div>";
    html += "</section>";
    return html;
  }

  // ---------- rendering: reports ----------

  function viewReports() {
    const p = ui.reportPeriod;
    const s = statsFor(p);
    const days = last7Days();
    const max = Math.max.apply(null, [1].concat(days.map(function (d) { return d.total; })));
    const top = topProducts(p);
    const credit = creditInvoices();
    const outstanding = credit.reduce(function (a, i) { return a + remainingOf(i); }, 0);
    const overdue = credit.filter(function (i) { return i.dueDate && daysFromToday(i.dueDate) < 0; }).reduce(function (a, i) { return a + remainingOf(i); }, 0);
    function segBtn(key, label) {
      return '<button type="button" class="' + (p === key ? "is-active" : "") + '" data-action="report-period" data-period="' + key + '">' + label + "</button>";
    }

    let html = '<section class="view">' +
      '<div class="view-head"><h2>' + t("rep.title") + "</h2></div>" +
      '<div class="seg">' + segBtn("day", t("common.today")) + segBtn("week", t("common.week")) + segBtn("month", t("common.month")) + "</div>" +
      '<div class="stats stats-report">' +
        '<div class="stat stat-sales"><small>' + t("rep.sales") + "</small><strong>" + da(s.sales) + "</strong></div>" +
        '<div class="stat stat-profit"><small>' + t("rep.profit") + "</small><strong>" + da(s.profit) + "</strong></div>" +
        '<div class="stat stat-cash"><small>' + t("rep.cash") + "</small><strong>" + da(s.cash) + "</strong></div>" +
        '<div class="stat stat-credit"><small>' + t("rep.newCredit") + "</small><strong>" + da(s.newCredit) + "</strong></div>" +
        '<div class="stat stat-expenses"><small>' + t("rep.expenses") + '</small><strong class="' + (s.expenses > 0 ? "red" : "") + '">' + da(s.expenses) + "</strong></div>" +
        '<div class="stat stat-net"><small>' + t("rep.net") + '</small><strong class="' + (s.net < 0 ? "red" : "green") + '">' + da(s.net) + "</strong></div>" +
      "</div>" +
      '<div class="card chart-card"><h3>' + t("rep.chart") + "</h3>" +
        '<div class="chart">' + days.map(function (d) {
          const pct = d.total > 0 ? Math.max(6, Math.round(d.total / max * 100)) : 3;
          return '<div class="bar-wrap' + (d.isToday ? " is-today" : "") + '" title="' + da(d.total) + '">' +
            '<div class="bar-area"><div class="bar" style="height:' + pct + '%"></div></div>' +
            "<small>" + d.label + "</small></div>";
        }).join("") + "</div></div>" +
      '<div class="card credit-card">' +
        "<div><small>" + t("rep.outstanding") + "</small><strong>" + da(outstanding) + "</strong></div>" +
        '<div class="overdue"><small>' + t("rep.overdue") + '</small><strong class="' + (overdue > 0 ? "red" : "") + '">' + da(overdue) + "</strong></div>" +
      "</div>" +
      '<div class="section-title"><span>' + t("rep.top") + "</span></div>";

    if (top.length === 0) {
      html += '<div class="card"><p class="hint center">' + t("rep.noTop") + "</p></div>";
    } else {
      html += '<div class="list card-list">' + top.map(function (x, i) {
        return '<div class="row plain">' +
          '<span class="rank">' + (i + 1) + "</span>" +
          '<div class="row-main"><strong>' + esc(x.name) + "</strong><small>" + (x.qty === 1 ? t("rep.soldQty1") : t("rep.soldQty", { n: x.qty })) + "</small></div>" +
          '<div class="row-end"><strong class="amt">' + da(x.revenue) + "</strong></div>" +
          "</div>";
      }).join("") + "</div>";
    }

    const exps = expensesIn(p);
    html += '<div class="section-title"><span>' + t("rep.expensesList") + "</span>" +
      '<button type="button" class="link-btn add-link" data-action="new-expense">+ ' + t("exp.add") + "</button></div>";
    if (exps.length === 0) {
      html += '<div class="card"><p class="hint center">' + t("rep.noExpenses") + "</p></div>";
    } else {
      html += '<div class="list card-list">' + exps.map(function (e) {
        const armed = ui.armed === "exp:" + e.id;
        return '<div class="row plain">' +
          '<span class="avatar tone-amber" aria-hidden="true">🧾</span>' +
          '<div class="row-main"><strong>' + esc(e.label) + "</strong><small>" + fmtDate(e.at) + "</small></div>" +
          '<div class="row-end"><strong class="amt red">−' + da(e.amount) + "</strong>" +
            '<button type="button" class="link-btn' + (armed ? " danger" : "") + '" data-action="delete-expense" data-id="' + e.id + '">' + (armed ? t("cust.deleteInvoiceConfirm") : t("common.delete")) + "</button>" +
          "</div>" +
          "</div>";
      }).join("") + "</div>";
    }
    html += "</section>";
    return html;
  }

  // ---------- rendering: sheets ----------

  function sheetCustomer(customerId) {
    const c = customerById(customerId);
    if (!c) return "";
    const invs = creditInvoices().filter(function (i) { return i.customerId === customerId; });
    const total = invs.reduce(function (s, i) { return s + remainingOf(i); }, 0);
    const arrow = lang === "ar" ? "←" : "→";

    const cards = invs.map(function (inv) {
      const paid = paidOf(inv.id);
      const rem = round(inv.total - paid);
      const st = dueInfo(inv.dueDate);
      const pct = Math.min(100, Math.round(paid / inv.total * 100));
      const first = inv.items[0];
      const summary = inv.items.length === 1 ? esc(first.name) + (first.qty > 1 ? " ×" + first.qty : "") : inv.items.length + " " + t("common.items");
      const armed = ui.armed === "inv:" + inv.id;
      return '<div class="inv-card">' +
        '<div class="inv-top">' +
          "<div><strong>" + summary + "</strong><small>" + t("pay.invoice", { date: fmtDate(inv.createdAt) }) + "</small>" +
            (inv.imei ? '<small class="inv-imei">IMEI ' + esc(inv.imei) + "</small>" : "") + "</div>" +
          '<div class="inv-amt"><strong>' + da(rem) + "</strong>" + (st ? '<span class="badge ' + st.tone + '">' + esc(st.text) + "</span>" : "") + "</div>" +
        "</div>" +
        '<div class="progress"><span style="width:' + pct + '%"></span></div>' +
        '<div class="inv-bottom">' +
          "<small>" + t("cust.paidOf", { paid: da(paid), total: da(inv.total) }) + "</small>" +
          '<div class="inv-actions">' +
            '<button type="button" class="link-btn' + (armed ? " danger" : "") + '" data-action="delete-invoice" data-id="' + inv.id + '">' + (armed ? t("cust.deleteInvoiceConfirm") : t("cust.deleteInvoice")) + "</button>" +
            '<button type="button" class="btn btn-soft btn-sm" data-action="open-payment" data-id="' + inv.id + '">' + t("cust.pay") + " " + arrow + "</button>" +
          "</div>" +
        "</div>" +
        "</div>";
    }).join("");

    const waBtn = c.phone
      ? '<a class="btn btn-wa" href="' + esc(waLink(c, total)) + '" target="_blank" rel="noopener" data-action="remind">💬 ' + t("cust.remindWa") + "</a>"
      : '<button type="button" class="btn btn-wa" data-action="remind" data-id="' + c.id + '">💬 ' + t("cust.remindWa") + "</button>";

    return '<div class="sheet-head">' +
        '<span class="avatar big tone-' + toneOf(c.id) + '">' + esc(c.name.slice(0, 1)) + "</span>" +
        '<div class="sheet-head-main"><h3>' + esc(c.name) + "</h3><small>" + (c.phone ? esc(c.phone) : t("cust.noPhone")) + "</small></div>" +
        '<button type="button" class="icon-btn" data-action="edit-customer" data-id="' + c.id + '" aria-label="' + esc(t("cust.edit")) + '">✏️</button>' +
        '<button type="button" class="icon-btn" data-action="close-sheet" aria-label="' + esc(t("common.close")) + '">✕</button>' +
      "</div>" +
      '<div class="cust-total"><small>' + t("cust.remaining") + "</small><strong>" + da(total) + "</strong></div>" +
      '<div class="sheet-actions">' +
        waBtn +
        (c.phone ? '<a class="btn btn-ghost" href="tel:' + esc(c.phone) + '">📞 ' + t("cust.call") + "</a>" : "") +
      "</div>" +
      '<div class="section-title"><span>' + t("cust.invoices") + "</span></div>" +
      (cards || '<p class="hint center">' + t("home.debtNone") + "</p>");
  }

  function sheetCustomerEdit(customerId) {
    const c = customerById(customerId);
    if (!c) return "";
    return '<div class="sheet-head">' +
        '<div class="sheet-head-main"><h3>' + t("cust.editTitle") + "</h3></div>" +
        '<button type="button" class="icon-btn" data-action="open-customer" data-id="' + c.id + '" aria-label="' + esc(t("common.close")) + '">✕</button>' +
      "</div>" +
      '<div class="field"><label for="ce-name">' + t("cust.name") + "</label>" +
        '<input id="ce-name" type="text" value="' + esc(c.name) + '" placeholder="' + esc(t("sale.custNamePh")) + '"></div>' +
      '<div class="field"><label for="ce-phone">' + t("cust.phone") + ' <small class="label-hint">' + t("common.optional") + "</small></label>" +
        '<input id="ce-phone" type="tel" inputmode="tel" value="' + esc(c.phone) + '" placeholder="' + esc(t("sale.custPhonePh")) + '"></div>' +
      '<button type="button" class="btn btn-primary btn-block" data-action="save-customer" data-id="' + c.id + '">' + t("common.save") + "</button>";
  }

  function sheetCustomerNew() {
    return '<div class="sheet-head">' +
        '<div class="sheet-head-main"><h3>' + t("cust.newTitle") + "</h3></div>" +
        '<button type="button" class="icon-btn" data-action="close-sheet" aria-label="' + esc(t("common.close")) + '">✕</button>' +
      "</div>" +
      '<div class="field"><label for="ce-name">' + t("cust.name") + "</label>" +
        '<div class="input-mic"><input id="ce-name" type="text" placeholder="' + esc(t("sale.custNamePh")) + '">' + micBtn("#ce-name") + "</div></div>" +
      '<div class="field"><label for="ce-phone">' + t("cust.phone") + ' <small class="label-hint">' + t("common.optional") + "</small></label>" +
        '<input id="ce-phone" type="tel" inputmode="tel" placeholder="' + esc(t("sale.custPhonePh")) + '"></div>' +
      '<button type="button" class="btn btn-primary btn-block" data-action="save-customer">' + t("common.save") + "</button>";
  }

  function sheetExpense() {
    const label = ui.expLabel || "";
    const chips = ["exp.rent", "exp.bill", "exp.transport", "exp.pack", "exp.other"];
    return '<div class="sheet-head">' +
        '<div class="sheet-head-main"><h3>' + t("exp.title") + "</h3></div>" +
        '<button type="button" class="icon-btn" data-action="close-sheet" aria-label="' + esc(t("common.close")) + '">✕</button>' +
      "</div>" +
      '<div class="field"><label for="exp-label">' + t("exp.label") + "</label>" +
        '<div class="chips">' + chips.map(function (k) {
          const v = t(k);
          return '<button type="button" class="chip' + (label === v ? " is-active" : "") + '" data-action="exp-label" data-label="' + esc(v) + '">' + esc(v) + "</button>";
        }).join("") + "</div>" +
        '<div class="input-mic"><input id="exp-label" type="text" data-model="expLabel" value="' + esc(label) + '" placeholder="' + esc(t("exp.labelPh")) + '" maxlength="80">' + micBtn("#exp-label") + "</div></div>" +
      '<div class="field"><label for="exp-amount">' + t("exp.amount") + "</label>" +
        '<div class="input-mic"><input id="exp-amount" class="pay-input" type="number" inputmode="numeric" min="0" data-model="expAmount" value="' + esc(ui.expAmount) + '" placeholder="0">' + micBtn("#exp-amount", "amount") + "</div></div>" +
      '<button type="button" class="btn btn-primary btn-block" data-action="save-expense">' + t("common.save") + "</button>";
  }

  function sheetPayment(invoiceId) {
    const inv = invoiceById(invoiceId);
    if (!inv) return "";
    const rem = remainingOf(inv);
    const half = Math.round(rem / 2);
    return '<div class="sheet-head">' +
        '<div class="sheet-head-main"><h3>' + t("pay.title") + "</h3><small>" + esc(customerName(inv.customerId)) + " • " + t("pay.invoice", { date: fmtDate(inv.createdAt) }) + "</small></div>" +
        '<button type="button" class="icon-btn" data-action="close-sheet" aria-label="' + esc(t("common.close")) + '">✕</button>' +
      "</div>" +
      '<div class="pay-remaining"><span class="badge warn">' + t("pay.remaining", { amount: da(rem) }) + "</span></div>" +
      '<div class="field"><label for="pay-amount">' + t("pay.amount") + "</label>" +
        '<input id="pay-amount" class="pay-input" type="number" inputmode="numeric" min="0" data-model="payAmount" value="' + esc(ui.payAmount) + '" placeholder="0"></div>' +
      '<div class="chips">' +
        '<button type="button" class="chip" data-action="pay-fill" data-fill="full">' + t("pay.full") + " (" + da(rem) + ")</button>" +
        '<button type="button" class="chip" data-action="pay-fill" data-fill="half">' + t("pay.half") + " (" + da(half) + ")</button>" +
      "</div>" +
      '<button type="button" class="btn btn-primary btn-block" data-action="confirm-payment" data-id="' + inv.id + '">' + t("pay.confirm") + "</button>";
  }

  function sheetStockImport() {
    const imp = ui.stockImport;
    const accept = ".xlsx,.xlsm,.csv,.tsv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,text/plain";
    const picker = window.dzDesktop
      ? '<button type="button" class="btn btn-primary btn-block" data-action="stock-native-import">' + t("stockImport.pick") + "</button>"
      : '<input type="file" id="stock-file" accept="' + accept + '" hidden>' + '<label class="btn btn-primary btn-block" for="stock-file">' + t("stockImport.pick") + "</label>";
    const tplBtn = '<button type="button" class="btn btn-ghost btn-block" data-action="stock-template">' + t("stockImport.tpl") + "</button>";
    let html = '<div class="sheet-head">' +
        '<div class="sheet-head-main"><h3>' + t("stockImport.title") + "</h3></div>" +
        '<button type="button" class="icon-btn" data-action="close-sheet" aria-label="' + esc(t("common.close")) + '">✕</button>' +
      "</div>";

    if (!imp) {
      return html +
        '<p class="hint">' + t("stockImport.intro") + "</p>" +
        '<p class="hint">' + t("stockImport.cols") + "</p>" +
        picker + tplBtn;
    }

    if (imp.error) {
      return html +
        '<div class="banner warn">' + esc(t(imp.error)) + "</div>" +
        picker + tplBtn;
    }

    const n = imp.items.length;
    const skippedN = (imp.skipped.name || 0) + (imp.skipped.price || 0);
    html += '<div class="import-file"><span class="import-file-ico" aria-hidden="true">📄</span>' +
      '<div class="row-main"><strong>' + esc(imp.fileName) + "</strong><small>" + t("stockImport.found", { n: n }) + "</small></div></div>";
    if (skippedN) {
      const parts = [];
      if (imp.skipped.name) parts.push(t("stockImport.errNoName") + " ×" + imp.skipped.name);
      if (imp.skipped.price) parts.push(t("stockImport.errNoPrice") + " ×" + imp.skipped.price);
      html += '<div class="banner warn">' + esc(t("stockImport.skipped", { n: skippedN, why: parts.join("، ") })) + "</div>";
    }
    if (imp.dupes) html += '<p class="hint">' + esc(t("stockImport.merged", { n: imp.dupes })) + "</p>";

    const maxShow = 40;
    html += '<div class="sheet-sec">' + t("stockImport.preview") + "</div>" +
      '<div class="list import-preview">' + imp.items.slice(0, maxShow).map(function (it) {
        return '<div class="row"><div class="row-main"><strong>' + esc(it.name) + "</strong><small>" +
          t("stock.buyPrice", { amount: da(it.cost) }) + " • " + da(it.price) + "</small></div>" +
          '<div class="row-end"><span class="badge ok">' + t("stock.left", { n: it.qty }) + "</span></div></div>";
      }).join("") + "</div>";
    if (n > maxShow) html += '<p class="hint center">' + esc(t("stockImport.previewMore", { n: n - maxShow })) + "</p>";

    const armedReplace = imp.mode === "replace" && ui.armed === "stockReplace";
    html += '<div class="sheet-sec">' + t("stockImport.mode") + "</div>" +
      '<div class="seg">' +
        '<button type="button" class="' + (imp.mode === "merge" ? "is-active" : "") + '" data-action="stock-import-mode" data-mode="merge">' + t("stockImport.modeMerge") + "</button>" +
        '<button type="button" class="' + (imp.mode === "replace" ? "is-active" : "") + '" data-action="stock-import-mode" data-mode="replace">' + t("stockImport.modeReplace") + "</button>" +
      "</div>" +
      '<p class="hint">' + t(imp.mode === "merge" ? "stockImport.mergeHint" : "stockImport.replaceHint") + "</p>";
    if (armedReplace) html += '<div class="banner warn">' + esc(t("stockImport.replaceArmedHint", { n: db.products.length })) + "</div>";
    html += '<button type="button" class="btn ' + (armedReplace ? "btn-danger" : (imp.mode === "merge" ? "btn-primary" : "btn-ghost")) + ' btn-block" data-action="apply-stock-import">' +
      (armedReplace ? t("stockImport.confirmReplace") : t("stockImport.confirm", { n: n })) + "</button>" +
      '<button type="button" class="btn btn-ghost btn-block" data-action="stock-import-reset">' + t("stockImport.other") + "</button>";
    return html;
  }

  function sheetProduct(productId) {
    const p = productId ? productById(productId) : null;
    const v = p || { name: "", cost: "", price: "", qty: "", alert: 3, sku: ui.qrSku || generateSku() };
    return '<div class="sheet-head">' +
        '<div class="sheet-head-main"><h3>' + (p ? t("stock.editTitle") : t("stock.newTitle")) + "</h3></div>" +
        '<button type="button" class="icon-btn" data-action="close-sheet" aria-label="' + esc(t("common.close")) + '">✕</button>' +
      "</div>" +
      '<div class="field"><label for="pf-name">' + t("stock.name") + "</label>" +
        '<div class="input-mic"><input id="pf-name" type="text" value="' + esc(v.name) + '" placeholder="' + esc(t("stock.namePh")) + '">' + micBtn("#pf-name") + "</div></div>" +
      '<div class="field"><label for="pf-sku">' + t("stock.sku") + '</label><input id="pf-sku" type="text" value="' + esc(v.sku || generateSku()) + '"></div>' +
      '<div class="form-grid">' +
        '<div class="field"><label for="pf-cost">' + t("stock.cost") + '</label><input id="pf-cost" type="number" inputmode="numeric" min="0" value="' + v.cost + '"></div>'+
        '<div class="field"><label for="pf-price">' + t("stock.price") + '</label><input id="pf-price" type="number" inputmode="numeric" min="0" value="' + v.price + '"></div>' +
        '<div class="field"><label for="pf-qty">' + t("stock.qty") + '</label><input id="pf-qty" type="number" inputmode="numeric" min="0" value="' + v.qty + '"></div>' +
        '<div class="field"><label for="pf-alert">' + t("stock.alert") + '</label><input id="pf-alert" type="number" inputmode="numeric" min="0" value="' + v.alert + '"></div>' +
      "</div>" +
      '<button type="button" class="btn btn-primary btn-block" data-action="save-product" data-id="' + (p ? p.id : "") + '">' + t("common.save") + "</button>" +
      (p ? '<button type="button" class="btn ' + (ui.deleteArmed ? "btn-danger" : "btn-danger-soft") + ' btn-block" data-action="delete-product" data-id="' + p.id + '">' + (ui.deleteArmed ? t("stock.deleteConfirm") : t("common.delete")) + "</button>" : "") +
      (p ? stockMovementsHtml(p.id) : "");
  }

  function sheetSettings() {
    const hasPin = !!(db.merchant.pinHash && db.merchant.pinSalt);
    const ab = readAutoBackup();
    const standalone = (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || window.navigator.standalone === true;

    let installBlock;
    if (standalone) installBlock = '<div class="banner ok">✓ ' + t("settings.installed") + "</div>";
    else if (ui.installEvent) installBlock = '<button type="button" class="btn btn-ghost btn-block" data-action="install-app">⬇️ ' + t("settings.install") + "</button>";
    else installBlock = '<p class="hint">' + t("settings.installHint") + "</p>";

    const pinBlock = '<div class="pin-status">' +
        '<span class="avatar tone-' + (hasPin ? "green" : "amber") + '" aria-hidden="true">' + (hasPin ? "🔒" : "🔓") + "</span>" +
        '<div class="row-main"><strong>' + (hasPin ? t("settings.pinOn") : t("settings.pinOff")) + "</strong></div>" +
      "</div>" +
      '<div class="btn-row">' +
        (hasPin
          ? '<button type="button" class="btn btn-ghost btn-sm" data-action="open-pin" data-mode="change">' + t("pin.change") + "</button>" +
            '<button type="button" class="btn btn-danger-soft btn-sm" data-action="open-pin" data-mode="disable">' + t("pin.disable") + "</button>"
          : '<button type="button" class="btn btn-soft btn-sm" data-action="open-pin" data-mode="set">🔒 ' + t("pin.set") + "</button>") +
      "</div>";

    const abBlock = ab
      ? '<button type="button" class="btn ' + (ui.armed === "autoRestore" ? "btn-danger" : "btn-ghost") + ' btn-block" data-action="restore-auto">' +
          (ui.armed === "autoRestore" ? t("settings.autoRestoreConfirm") : "↩️ " + t("settings.autoRestore") + " — " + t("settings.autoRestoreAt", { date: fmtDate(ab.at) + " " + fmtTime(ab.at) })) +
        "</button>"
      : "";

    return '<div class="sheet-head">' +
        '<div class="sheet-head-main"><h3>' + t("settings.title") + "</h3></div>" +
        '<button type="button" class="icon-btn" data-action="close-sheet" aria-label="' + esc(t("common.close")) + '">✕</button>' +
      "</div>" +

      '<div class="sheet-sec">' + t("settings.secGeneral") + "</div>" +
      '<div class="field"><label for="set-shop">' + t("settings.shop") + "</label>" +
        '<input id="set-shop" type="text" value="' + esc(ui.setShopDraft != null ? ui.setShopDraft : db.merchant.shopName) + '" autocomplete="organization"></div>' +
      '<div class="field"><label>' + t("settings.lang") + "</label>" +
        '<div class="seg">' +
          '<button type="button" class="' + (lang === "ar" ? "is-active" : "") + '" data-action="lang" data-lang="ar">العربية</button>' +
          '<button type="button" class="' + (lang === "fr" ? "is-active" : "") + '" data-action="lang" data-lang="fr">Français</button>' +
        "</div></div>" +
      '<button type="button" class="btn btn-primary btn-block" data-action="save-settings">' + t("common.save") + "</button>" +

      '<div class="sheet-sec">' + t("settings.secSecurity") + "</div>" +
      pinBlock +

      '<div class="sheet-sec">' + t("settings.secData") + "</div>" +
      '<button type="button" class="btn btn-ghost btn-block" data-action="export-data">⬇️ ' + t("settings.export") + "</button>" +
      '<button type="button" class="btn btn-ghost btn-block" data-action="export-csv">📊 ' + t("settings.exportCsv") + "</button>" +
      (window.dzDesktop
        ? '<button type="button" class="btn btn-ghost btn-block" data-action="import-native-backup">⬆️ ' + t("settings.import") + "</button>"
        : '<input type="file" id="import-file" accept=".json,application/json" hidden>' + '<label class="btn btn-ghost btn-block" for="import-file">⬆️ ' + t("settings.import") + "</label>") +
      '<button type="button" class="btn btn-ghost btn-block" data-action="open-stock-import">📥 ' + t("stockImport.settingsBtn") + "</button>" +
      abBlock +
      '<button type="button" class="btn ' + (ui.armed === "demo" ? "btn-danger" : "btn-ghost") + ' btn-block" data-action="load-demo">' +
        (ui.armed === "demo" ? t("settings.demoConfirm") : "🧪 " + t("settings.demoLoad")) + "</button>" +
      '<button type="button" class="btn ' + (ui.armed === "wipe" ? "btn-danger" : "btn-danger-soft") + ' btn-block" data-action="wipe-data">' +
        (ui.armed === "wipe" ? t("settings.wipeConfirm") : t("settings.wipe")) + "</button>" +

      '<div class="sheet-sec">' + t("settings.install") + "</div>" +
      installBlock +
      '<p class="hint center">' + t("settings.note") + "</p>";
  }

  function sheetPin(mode) {
    const title = mode === "set" ? t("pin.titleSet") : (mode === "change" ? t("pin.titleChange") : t("pin.titleDisable"));
    const cur = mode !== "set"
      ? '<div class="field"><label for="pin-cur">' + t("pin.current") + '</label><input id="pin-cur" class="pin-input wide" type="password" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="' + esc(t("onb.pinPh")) + '"></div>'
      : "";
    const nw = mode !== "disable"
      ? '<div class="field"><label for="pin-new">' + t("pin.new") + '</label><input id="pin-new" class="pin-input wide" type="password" inputmode="numeric" maxlength="4" autocomplete="new-password" placeholder="' + esc(t("onb.pinPh")) + '"></div>' +
        '<div class="field"><label for="pin-new2">' + t("pin.confirm") + '</label><input id="pin-new2" class="pin-input wide" type="password" inputmode="numeric" maxlength="4" autocomplete="new-password" placeholder="' + esc(t("onb.pinPh")) + '"></div>'
      : "";
    return '<div class="sheet-head">' +
        '<div class="sheet-head-main"><h3>' + title + "</h3></div>" +
        '<button type="button" class="icon-btn" data-action="open-settings" aria-label="' + esc(t("common.close")) + '">✕</button>' +
      "</div>" +
      cur + nw +
      '<button type="button" class="btn btn-primary btn-block" data-action="pin-save" data-mode="' + mode + '">' + t("common.save") + "</button>";
  }

  function receiptText(inv) {
    const items = inv.items.map(function (it) {
      return t("receipt.itemLine", { name: it.name, qty: it.qty, price: da(it.price * it.qty) });
    }).join("\n");
    let msg = t("receipt.msg", {
      shop: db.merchant.shopName,
      items: items,
      total: da(inv.total),
      paid: da(paidOf(inv.id)),
      remaining: da(remainingOf(inv))
    });
    if (inv.imei) msg += "\n" + t("receipt.imei") + ": " + inv.imei;
    if (inv.warrantyMonths > 0) {
      msg += "\n" + t("receipt.warranty") + ": " + t("receipt.warrantyLine", { months: t("receipt.months", { n: inv.warrantyMonths }), date: fmtDateYear(warrantyUntil(inv)) });
    }
    return msg;
  }

  function sheetReceipt(invoiceId) {
    const inv = invoiceById(invoiceId);
    if (!inv) return "";
    const c = inv.customerId ? customerById(inv.customerId) : null;
    const paid = paidOf(inv.id);
    const rem = remainingOf(inv);
    const num = c ? waNumber(c.phone) : "";
    const rows = inv.items.map(function (it) {
      return '<div class="receipt-row"><span>' + esc(it.name) + (it.qty > 1 ? " ×" + it.qty : "") + "</span><strong>" + da(it.price * it.qty) + "</strong></div>";
    }).join("");
    const waHref = "https://wa.me/" + num + "?text=" + encodeURIComponent(receiptText(inv));
    const waBtn = num
      ? '<a class="btn btn-wa btn-block no-print" href="' + esc(waHref) + '" target="_blank" rel="noopener" data-action="remind-receipt">💬 ' + t("receipt.sendWa") + "</a>"
      : '<p class="hint center no-print">' + t("receipt.waNoPhone") + "</p>";

    const qr = qrSvg(receiptQrText(inv), 132);
    const warranty = inv.warrantyMonths > 0 ? warrantyUntil(inv) : null;

    return '<div class="receipt">' +
        '<div class="receipt-check" aria-hidden="true">✓</div>' +
        "<h3>" + t("receipt.title") + "</h3>" +
        '<div class="receipt-shop">' + esc(db.merchant.shopName) + " • " + fmtDate(inv.createdAt) + " " + fmtTime(inv.createdAt) + "</div>" +
        '<div class="receipt-meta">' + t("sale.customer") + ": <strong>" + esc(c ? c.name : t("common.cashCustomer")) + "</strong></div>" +
        (inv.imei ? '<div class="receipt-meta">' + t("receipt.imei") + ': <strong class="mono">' + esc(inv.imei) + "</strong></div>" : "") +
        (warranty ? '<div class="receipt-meta">' + t("receipt.warranty") + ": <strong>" + esc(t("receipt.warrantyLine", { months: t("receipt.months", { n: inv.warrantyMonths }), date: fmtDateYear(warranty) })) + "</strong></div>" : "") +
        '<div class="receipt-items">' + rows + "</div>" +
        '<div class="receipt-total"><span>' + t("receipt.total") + "</span><strong>" + da(inv.total) + "</strong></div>" +
        '<div class="receipt-row muted"><span>' + t("receipt.paid") + "</span><span>" + da(paid) + "</span></div>" +
        (rem > 0.5
          ? '<div class="receipt-row warn"><span>' + t("receipt.remaining") + "</span><strong>" + da(rem) + "</strong></div>" +
            (inv.dueDate ? '<div class="receipt-row muted"><span>' + t("receipt.due") + "</span><span>" + fmtDate(inv.dueDate) + "</span></div>" : "")
          : "") +
        '<p class="receipt-thanks">' + t("receipt.thanks") + "</p>" +
        (qr ? '<div class="receipt-qr-wrap">' + qr + "<small>" + t("receipt.qrCaption") + "</small></div>" : "") +
        waBtn +
        '<button type="button" class="btn btn-ghost btn-block no-print" data-action="print-receipt">🖨️ ' + t("receipt.print") + "</button>" +
        '<button type="button" class="btn btn-ghost btn-block no-print" data-action="close-sheet">' + t("receipt.done") + "</button>" +
      "</div>";
  }

  function sheetImportConfirm() {
    const d = ui.pendingImport;
    if (!d) return "";
    return '<div class="sheet-head">' +
        '<div class="sheet-head-main"><h3>' + t("settings.importTitle") + "</h3></div>" +
        '<button type="button" class="icon-btn" data-action="close-sheet" aria-label="' + esc(t("common.close")) + '">✕</button>' +
      "</div>" +
      '<div class="cust-total import-summary"><small>' + esc(d.merchant.shopName) + "</small><strong>" + t("settings.importSummary", { inv: d.invoices.length, cust: d.customers.length, prod: d.products.length }) + "</strong></div>" +
      '<p class="hint center">' + t("settings.importConfirm") + "</p>" +
      '<button type="button" class="btn btn-primary btn-block" data-action="confirm-import">' + t("settings.importReplace") + "</button>" +
      '<button type="button" class="btn btn-ghost btn-block" data-action="close-sheet">' + t("common.cancel") + "</button>";
  }

  // ---------- actions ----------

  function setLang(l) {
    if (!I18N[l]) return;
    lang = l;
    document.documentElement.lang = l;
    document.documentElement.dir = l === "ar" ? "rtl" : "ltr";
    try { localStorage.setItem(LANG_KEY, l); } catch (e) {}
    render();
  }

  function keyPress(key) {
    let a = ui.saleAmount || "";
    if (key === "back") a = a.slice(0, -1);
    else if (key === "00") { if (a && a.length <= 6) a += "00"; }
    else if (a.length < 8) a = (a === "0" ? "" : a) + key;
    ui.saleAmount = a;
    renderMain(true);
  }

  function addToCart(id) {
    const p = productById(id);
    if (!p) return;
    const inCart = ui.cart[id] || 0;
    if (inCart + 1 > p.qty) return toast(t("sale.outOfStock"));
    ui.cart[id] = inCart + 1;
    renderMain(true);
  }

  function incCart(id, delta) {
    const p = productById(id);
    if (!p) return;
    const qty = (ui.cart[id] || 0) + delta;
    if (qty <= 0) { delete ui.cart[id]; }
    else if (qty > p.qty) { return toast(t("sale.outOfStock")); }
    else { ui.cart[id] = qty; }
    renderMain(true);
  }

  function saveSale() {
    const total = saleTotal();
    if (total <= 0) return toast(t("sale.errAmount"));
    const isCredit = ui.salePay === "credit";
    let customerId = null;
    let newCustomer = null;

    if (isCredit && !ui.saleCustomerId) return toast(t("sale.errCustomer"));
    if (ui.saleCustomerId === "__new") {
      const name = ui.saleCustName.trim();
      if (name.length < 2) return toast(t("sale.errName"));
      newCustomer = { id: uid("c"), name: name, phone: ui.saleCustPhone.trim() };
      customerId = newCustomer.id;
    } else if (ui.saleCustomerId) {
      if (!customerById(ui.saleCustomerId)) return toast(t("sale.errCustomer"));
      customerId = ui.saleCustomerId;
    }

    let items;
    if (ui.saleMode === "amount") {
      items = [{ productId: null, name: t("sale.miscItem"), qty: 1, price: total, cost: 0 }];
    } else {
      items = [];
      const pids = Object.keys(ui.cart);
      for (let i = 0; i < pids.length; i++) {
        const p = productById(pids[i]);
        const qty = ui.cart[pids[i]];
        if (!p || qty <= 0) continue;
        if (qty > p.qty) return toast(t("sale.outOfStock") + " — " + p.name);
        items.push({ productId: p.id, name: p.name, qty: qty, price: p.price, cost: p.cost });
      }
      if (!items.length) return toast(t("sale.errAmount"));
    }

    let first = 0;
    if (isCredit) {
      first = Number(ui.firstPay || 0) || 0;
      if (first < 0 || first > total) return toast(t("sale.errFirstPay"));
    } else {
      first = total;
    }

    if (newCustomer) db.customers.push(newCustomer);
    const nowIso = new Date().toISOString();
    const inv = {
      id: uid("i"),
      customerId: customerId,
      items: items,
      total: round(total),
      createdAt: nowIso,
      dueDate: isCredit && ui.dueDays > 0 ? new Date(Date.now() + ui.dueDays * DAY).toISOString() : null,
      imei: digits(ui.imei).slice(0, 15),
      warrantyMonths: Number(ui.warranty) > 0 ? Number(ui.warranty) : 0
    };
    db.invoices.push(inv);
    if (first > 0) db.payments.push({ id: uid("pay"), invoiceId: inv.id, amount: round(first), at: nowIso });
    if (ui.saleMode === "product") {
      items.forEach(function (it) { const p = productById(it.productId); if (p) p.qty -= it.qty; });
    }
    saveDB();

    ui.saleAmount = "";
    ui.cart = {};
    ui.saleCustomerId = "";
    ui.saleCustName = "";
    ui.saleCustPhone = "";
    ui.firstPay = "";
    ui.dueDays = 14;
    ui.salePay = "cash";
    ui.saleMode = "amount";
    ui.imei = "";
    ui.warranty = 0;
    ui.extraOpen = false;
    ui.view = "home";
    ui.sheet = { type: "receipt", invoiceId: inv.id };
    ui.armed = "";
    render();
  }

  function confirmPayment(invoiceId) {
    const inv = invoiceById(invoiceId);
    if (!inv) return;
    const rem = remainingOf(inv);
    const amt = Number(ui.payAmount);
    if (!amt || amt <= 0) return toast(t("pay.errAmount"));
    if (amt > rem + 0.5) return toast(t("pay.errTooMuch"));

    db.payments.push({ id: uid("pay"), invoiceId: invoiceId, amount: round(amt), at: new Date().toISOString() });
    saveDB();
    ui.payAmount = "";

    const left = round(rem - amt);
    const cid = inv.customerId;
    if (left <= 0.5) {
      const more = creditInvoices().filter(function (i) { return i.customerId === cid; });
      ui.sheet = more.length && cid ? { type: "customer", customerId: cid } : null;
      renderSheet();
      renderMain(true);
      toast(t("pay.settled"));
    } else {
      ui.sheet = cid ? { type: "customer", customerId: cid } : null;
      renderSheet();
      renderMain(true);
      toast(t("pay.done"));
    }
  }

  function stockMovementsHtml(productId) {
    const movements = (db.movements || []).filter(function (m) { return m.productId === productId; }).slice().sort(function (a, b) { return new Date(b.at) - new Date(a.at); }).slice(0, 8);
    if (!movements.length) return '<div class="sheet-sec">' + t("stock.movements") + '</div><p class="hint">' + t("stock.noMovements") + '</p>';
    return '<div class="sheet-sec">' + t("stock.movements") + '</div><div class="list">' + movements.map(function (m) {
      const sign = m.delta > 0 ? "+" : "";
      return '<div class="row"><div class="row-main"><strong>' + sign + m.delta + '</strong><small>' + esc(fmtDateYear(m.at)) + ' • ' + t(m.source === "qr" ? "stock.sourceQr" : "stock.sourceManual") + '</small></div><span class="badge ok">' + t("stock.qtyAfter", { qty: m.qtyAfter }) + '</span></div>';
    }).join("") + '</div>';
  }

  function recordStockMovement(productId, delta) {
    if (!db.movements) db.movements = [];
    const p = productById(productId);
    db.movements.push({ id: uid("m"), productId: productId, delta: Math.round(delta), qtyAfter: p ? p.qty : 0, at: new Date().toISOString(), source: "qr" });
  }

  function applyQrStockDelta(productId, delta) {
    const p = productById(productId);
    if (!p) return;
    p.qty = Math.max(0, Math.round(p.qty + delta));
    recordStockMovement(productId, delta);
    saveDB();
    render();
    toast(t("stock.qtyUpdated", { qty: p.qty }));
  }

  function saveProduct(productId) {
    const nameEl = $("#pf-name");
    const name = nameEl ? nameEl.value : "";
    const cost = Number(($("#pf-cost") || {}).value || 0) || 0;
    const price = Number(($("#pf-price") || {}).value || 0) || 0;
    const qty = Math.max(0, Math.round(Number(($("#pf-qty") || {}).value || 0) || 0));
    const alert = Math.max(0, Math.round(Number(($("#pf-alert") || {}).value || 0) || 0));
    const skuEl = $("#pf-sku");
    const sku = String(skuEl ? skuEl.value : "").trim().toUpperCase() || generateSku();
    if (name.trim().length < 2) return toast(t("stock.errName"));
    if (price <= 0) return toast(t("stock.errPrice"));

    if (productId) {
      const p = productById(productId);
      if (p) { p.name = name.trim(); p.cost = cost; p.price = price; p.qty = qty; p.alert = alert; p.sku = sku.slice(0, 80); }
    } else {
      db.products.push({ id: uid("p"), name: name.trim(), cost: cost, price: price, qty: qty, alert: alert, sku: sku.slice(0, 80) });
    }
    ui.qrSku = "";
    saveDB();
    ui.sheet = null;
    render();
    toast(t("stock.saved"));
  }

  function deleteProduct(productId) {
    if (!ui.deleteArmed) {
      ui.deleteArmed = true;
      renderSheet();
      return;
    }
    db.products = db.products.filter(function (p) { return p.id !== productId; });
    ui.deleteArmed = false;
    saveDB();
    ui.sheet = null;
    render();
    toast(t("stock.deleted"));
  }

  function saveSettings() {
    const el = $("#set-shop");
    const name = el ? el.value.trim() : "";
    if (name.length >= 2) db.merchant.shopName = name;
    saveDB();
    ui.setShopDraft = null;
    ui.sheet = null;
    ui.resetArmed = false;
    ui.armed = "";
    render();
    toast(t("settings.saved"));
  }

  // ---------- v2 actions: onboarding, lock, pin ----------

  function onbStart(demo) {
    // Demo works in one tap: no shop name or PIN required (they can be set later).
    let shop = String(ui.onbShop || "").trim();
    if (demo && shop.length < 2) shop = t("onb.demoShop");
    if (shop.length < 2) return toast(t("onb.errShop"));
    const p1 = digits(ui.onbPin);
    const p2 = digits(ui.onbPin2);
    let pinHash = "";
    let pinSalt = "";
    if (demo) {
      // Demo never fails on the (optional) PIN fields: use them only when complete and equal.
      if (p1.length === 4 && p1 === p2) {
        pinSalt = randSalt();
        pinHash = hashPin(p1, pinSalt);
      }
    } else if (p1 || p2) {
      if (p1.length !== 4) return toast(t("onb.errPin"));
      if (p1 !== p2) return toast(t("onb.errPinMatch"));
      pinSalt = randSalt();
      pinHash = hashPin(p1, pinSalt);
    }
    if (demo) {
      db = seed(shop);
      db.merchant.pinHash = pinHash;
      db.merchant.pinSalt = pinSalt;
    } else {
      db = emptyDB(shop, pinHash, pinSalt);
    }
    saveDB();
    ui.onbShop = "";
    ui.onbPin = "";
    ui.onbPin2 = "";
    ui.gate = null;
    ui.view = "home";
    if (pinHash) setUnlocked(true);
    requestPersistence();
    render();
    toast(demo ? t("onb.demoToast") : t("onb.welcomeToast"));
  }

  function lockKey(key) {
    let p = ui.lockPin || "";
    if (key === "back") p = p.slice(0, -1);
    else if (p.length < 4) p += key;
    ui.lockPin = p;
    ui.lockError = false;
    if (p.length === 4) {
      if (db && db.merchant.pinHash && hashPin(p, db.merchant.pinSalt) === db.merchant.pinHash) {
        setUnlocked(true);
        ui.lockPin = "";
        ui.lockForgot = false;
        ui.gate = null;
        render();
        return;
      }
      ui.lockError = true;
      renderGate();
      setTimeout(function () {
        ui.lockPin = "";
        ui.lockError = false;
        if (ui.gate === "lock") renderGate();
      }, 700);
      return;
    }
    renderGate();
  }

  function resetFromLock() {
    if (!ui.lockResetArmed) {
      ui.lockResetArmed = true;
      renderGate();
      return;
    }
    wipeStorage();
    db = null;
    ui.lockResetArmed = false;
    ui.lockForgot = false;
    ui.lockPin = "";
    ui.lockError = false;
    ui.onbShop = "";
    ui.onbPin = "";
    ui.onbPin2 = "";
    ui.sheet = null;
    ui.view = "home";
    ui.gate = "onboarding";
    render();
  }

  function savePin(mode) {
    const m = db.merchant;
    const cur = digits(($("#pin-cur") || {}).value || "");
    const n1 = digits(($("#pin-new") || {}).value || "");
    const n2 = digits(($("#pin-new2") || {}).value || "");
    if (mode !== "set") {
      if (cur.length !== 4 || hashPin(cur, m.pinSalt) !== m.pinHash) return toast(t("pin.errCurrent"));
    }
    if (mode === "disable") {
      m.pinHash = "";
      m.pinSalt = "";
      saveDB();
      setUnlocked(true);
      ui.sheet = { type: "settings" };
      ui.armed = "";
      render();
      toast(t("pin.disabled"));
      return;
    }
    if (n1.length !== 4) return toast(t("pin.errNew"));
    if (n1 !== n2) return toast(t("pin.errMatch"));
    m.pinSalt = randSalt();
    m.pinHash = hashPin(n1, m.pinSalt);
    saveDB();
    setUnlocked(true);
    ui.sheet = { type: "settings" };
    ui.armed = "";
    render();
    toast(t("pin.enabled"));
  }

  // ---------- v2 actions: customers, invoices ----------

  function saveCustomer(customerId) {
    const name = String(($("#ce-name") || {}).value || "").trim();
    const phone = String(($("#ce-phone") || {}).value || "").trim();
    if (name.length < 2) return toast(t("cust.errName"));
    let c = customerId ? customerById(customerId) : null;
    if (!c) {
      c = { id: uid("c"), name: name.slice(0, 80), phone: phone.slice(0, 30) };
      db.customers.push(c);
      saveDB();
      ui.sheet = null;
      renderSheet();
      renderMain(true);
      toast(t("cust.added"));
      return;
    }
    c.name = name.slice(0, 80);
    c.phone = phone.slice(0, 30);
    saveDB();
    ui.sheet = { type: "customer", customerId: c.id };
    renderSheet();
    renderMain(true);
    toast(t("cust.saved"));
  }

  function saveExpense() {
    const label = String(ui.expLabel || "").trim().slice(0, 80);
    const amount = Number(ui.expAmount || 0) || 0;
    if (label.length < 1) return toast(t("exp.errLabel"));
    if (amount <= 0) return toast(t("exp.errAmount"));
    db.expenses = db.expenses || [];
    db.expenses.push({ id: uid("e"), label: label, amount: round(amount), at: new Date().toISOString() });
    saveDB();
    ui.expLabel = "";
    ui.expAmount = "";
    ui.sheet = null;
    ui.armed = "";
    render();
    toast(t("exp.saved"));
  }

  function deleteExpense(id) {
    if (!id) return;
    if (ui.armed !== "exp:" + id) {
      ui.armed = "exp:" + id;
      renderMain(true);
      return;
    }
    db.expenses = (db.expenses || []).filter(function (e) { return e.id !== id; });
    saveDB();
    ui.armed = "";
    renderMain(true);
    toast(t("exp.deleted"));
  }

  function deleteInvoice(invoiceId) {
    const inv = invoiceById(invoiceId);
    if (!inv) return;
    if (ui.armed !== "inv:" + invoiceId) {
      ui.armed = "inv:" + invoiceId;
      renderSheet();
      return;
    }
    // restore stock for product lines
    inv.items.forEach(function (it) {
      if (!it.productId) return;
      const p = productById(it.productId);
      if (p) p.qty += it.qty;
    });
    db.invoices = db.invoices.filter(function (i) { return i.id !== invoiceId; });
    db.payments = db.payments.filter(function (p) { return p.invoiceId !== invoiceId; });
    saveDB();
    ui.armed = "";
    const cid = inv.customerId;
    const more = creditInvoices().filter(function (i) { return i.customerId === cid; });
    ui.sheet = more.length && cid ? { type: "customer", customerId: cid } : null;
    renderSheet();
    renderMain(true);
    toast(t("cust.invoiceDeleted"));
  }

  // ---------- v2 actions: data / backup / install ----------

  function downloadFile(name, content, mime) {
    if (window.dzDesktop) {
      if (mime.indexOf("csv") !== -1) {
        window.dzDesktop.dialogExportCsv({ defaultName: name, content: content });
      }
      return;
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function exportData() {
    try {
      const payload = { app: "dzinvoice", version: 2, exportedAt: new Date().toISOString(), data: db };
      const content = JSON.stringify(payload, null, 2);
      if (window.dzDesktop) {
        window.dzDesktop.dialogExportBackup({ defaultName: "dzinvoice-backup-" + new Date().toISOString().slice(0, 10) + ".json", content: content }).then(function (r) { if (r && r.ok) toast(t("settings.exported")); });
        return;
      }
      downloadFile("dzinvoice-backup-" + new Date().toISOString().slice(0, 10) + ".json", content, "application/json");
      toast(t("settings.exported"));
    } catch (e) {
      toast(t("settings.note"));
    }
  }

  function csvCell(v) {
    return '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"';
  }

  function exportCsv() {
    try {
      if (!db.invoices.length) return toast(t("settings.csvEmpty"));
      const rows = [[t("csv.date"), t("sale.customer"), t("csv.items"), t("receipt.total"), t("receipt.paid"), t("receipt.remaining"), t("csv.status"), t("csv.imei"), t("csv.warranty")]];
      db.invoices.slice().sort(function (a, b) { return new Date(a.createdAt) - new Date(b.createdAt); }).forEach(function (inv) {
        const paid = paidOf(inv.id);
        const rem = remainingOf(inv);
        const status = rem <= 0.5 ? (inv.dueDate ? t("badge.paid") : t("badge.cash")) : t("badge.credit");
        const items = inv.items.map(function (it) { return it.name + (it.qty > 1 ? " x" + it.qty : ""); }).join(" + ");
        const warranty = inv.warrantyMonths > 0 ? fmtIsoDateTime(warrantyUntil(inv)).slice(0, 10) : "";
        rows.push([fmtIsoDateTime(inv.createdAt), customerName(inv.customerId), items, inv.total, paid, rem, status, inv.imei || "", warranty]);
      });
      const csv = "\uFEFF" + rows.map(function (r) { return r.map(csvCell).join(";"); }).join("\r\n");
      const name = "dzinvoice-ventes-" + new Date().toISOString().slice(0, 10) + ".csv";
      if (window.dzDesktop) {
        window.dzDesktop.dialogExportCsv({ defaultName: name, content: csv }).then(function (r) {
          if (r && r.ok) toast(t("settings.exportedCsv"));
        });
        return;
      }
      downloadFile(name, csv, "text/csv;charset=utf-8");
      toast(t("settings.exportedCsv"));
    } catch (e) {
      toast(t("settings.note"));
    }
  }

  function fmtIsoDateTime(iso) {
    const d = new Date(iso);
    const p = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  async function desktopImportJson() {
    if (!window.dzDesktop) return;
    const result = await window.dzDesktop.dialogImportJson();
    if (!result || !result.ok) return;
    let parsed = null;
    try { parsed = normalizeDB(JSON.parse(result.text)); } catch (_) { parsed = null; }
    if (!parsed) return toast(t("settings.importErr"));
    ui.pendingImport = parsed;
    ui.armed = "";
    ui.sheet = { type: "importConfirm" };
    renderSheet();
  }

  async function desktopImportStock() {
    if (!window.dzDesktop) return;
    const result = await window.dzDesktop.dialogImportStock();
    if (!result || !result.ok) return;
    const bytes = new Uint8Array(result.buffer);
    await handleStockImportBuffer(result.name, bytes.buffer);
  }

  function handleImportFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function () {
      let parsed = null;
      try { parsed = normalizeDB(JSON.parse(String(reader.result))); } catch (e) { parsed = null; }
      if (!parsed) {
        toast(t("settings.importErr"));
        return;
      }
      ui.pendingImport = parsed;
      ui.armed = "";
      ui.sheet = { type: "importConfirm" };
      renderSheet();
    };
    reader.onerror = function () { toast(t("settings.importErr")); };
    reader.readAsText(file);
  }

  function confirmImport() {
    const imported = ui.pendingImport;
    if (!imported) return;
    // keep the device PIN of the current app; snapshot current data before replacing
    if (db && db.merchant) {
      writeAutoBackup(db);
      imported.merchant.pinHash = db.merchant.pinHash || "";
      imported.merchant.pinSalt = db.merchant.pinSalt || "";
    }
    db = imported;
    saveDB();
    ui.pendingImport = null;
    ui.armed = "";
    ui.sheet = null;
    ui.view = "home";
    ui.creditQuery = "";
    ui.stockQuery = "";
    render();
    toast(t("settings.imported"));
  }

  function restoreAutoBackup() {
    const ab = readAutoBackup();
    if (!ab) return;
    if (ui.armed !== "autoRestore") {
      ui.armed = "autoRestore";
      renderSheet();
      return;
    }
    const cur = db ? db.merchant : null;
    const prev = db;
    db = ab.data;
    if (cur) {
      db.merchant.pinHash = cur.pinHash || "";
      db.merchant.pinSalt = cur.pinSalt || "";
      if (!db.merchant.shopName) db.merchant.shopName = cur.shopName || "DzInvoice";
    }
    if (prev) writeAutoBackup(prev);
    saveDB();
    ui.armed = "";
    ui.sheet = null;
    ui.view = "home";
    render();
    toast(t("settings.autoRestored"));
  }

  function loadDemo() {
    if (ui.armed !== "demo") {
      ui.armed = "demo";
      renderSheet();
      return;
    }
    const m = db.merchant;
    writeAutoBackup(db);
    db = seed(m.shopName);
    db.merchant.pinHash = m.pinHash || "";
    db.merchant.pinSalt = m.pinSalt || "";
    saveDB();
    ui.armed = "";
    ui.sheet = null;
    ui.view = "home";
    ui.saleAmount = "";
    ui.cart = {};
    render();
    toast(t("settings.demoLoaded"));
  }

  function wipeAll() {
    if (ui.armed !== "wipe") {
      ui.armed = "wipe";
      renderSheet();
      return;
    }
    wipeStorage();
    db = null;
    ui.armed = "";
    ui.sheet = null;
    ui.view = "home";
    ui.saleAmount = "";
    ui.cart = {};
    ui.creditQuery = "";
    ui.stockQuery = "";
    ui.onbShop = "";
    ui.onbPin = "";
    ui.onbPin2 = "";
    ui.gate = "onboarding";
    render();
    toast(t("settings.wipeDone"));
  }

  function installApp() {
    const ev = ui.installEvent;
    if (!ev) return;
    ui.installEvent = null;
    try {
      ev.prompt();
      if (ev.userChoice && ev.userChoice.then) {
        ev.userChoice.then(function () {
          if (ui.sheet && ui.sheet.type === "settings") renderSheet();
        });
      }
    } catch (e) {}
    renderSheet();
  }

  // ---------- voice input (Web Speech API; optional, degrades gracefully) ----------

  const AR_DIGITS = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9", "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9" };
  const NUM_WORDS = {
    "واحد": 1, "وحدة": 1, "واحده": 1, "اثنين": 2, "اثنان": 2, "زوج": 2, "جوج": 2,
    "ثلاث": 3, "ثلاثه": 3, "تلات": 3, "تلاته": 3, "اربع": 4, "اربعه": 4, "ربعه": 4,
    "خمس": 5, "خمسه": 5, "ست": 6, "سته": 6, "سبع": 7, "سبعه": 7,
    "ثمان": 8, "ثمانيه": 8, "تمانيه": 8, "تسع": 9, "تسعه": 9,
    "عشر": 10, "عشره": 10, "عشرين": 20, "ثلاثين": 30, "تلاتين": 30, "اربعين": 40, "خمسين": 50, "ستين": 60, "سبعين": 70, "ثمانين": 80, "تمنين": 80, "تسعين": 90,
    "ميه": 100, "مايه": 100, "مائة": 100, "مئة": 100, "ميتين": 200, "ميتان": 200,
    "الف": 1000, "الاف": 1000, "الآف": 1000, "الفين": 2000, "مليون": 1000000, "ملايين": 1000000, "مليونين": 2000000,
    // French numbers (accents already stripped by normalizeSpeech)
    "un": 1, "une": 1, "deux": 2, "trois": 3, "quatre": 4, "cinq": 5, "six": 6, "sept": 7, "huit": 8, "neuf": 9,
    "dix": 10, "onze": 11, "douze": 12, "treize": 13, "quatorze": 14, "quinze": 15, "seize": 16,
    "vingt": 20, "vingts": 20, "trente": 30, "quarante": 40, "cinquante": 50, "soixante": 60,
    "cent": 100, "cents": 100, "mille": 1000, "milles": 1000, "million": 1000000, "millions": 1000000,
    "quatrevingt": 80, "quatrevingts": 80, "quatrevingtdix": 90
  };

  function normalizeSpeech(s) {
    const str = String(s || "");
    let out = "";
    for (let i = 0; i < str.length; i++) out += AR_DIGITS[str.charAt(i)] || str.charAt(i);
    return out
      // Arabic diacritics incl. madda/hamza marks + tatweel, removed before NFD
      // (otherwise "آلاف" decomposes to ا + U+0653 and stops matching "الاف").
      .replace(/[\u064B-\u0655\u0670\u0640]/g, "")
      .replace(/[أإآٱ]/g, "ا")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[\u064B-\u0655\u0670]/g, "")
      .replace(/[أإآٱ]/g, "ا")
      .replace(/ؤ/g, "و")
      .replace(/ئ/g, "ي")
      .replace(/ى/g, "ي")
      .replace(/ة/g, "ه")
      .toLowerCase();
  }

  function parseNumberToken(tok) {
    let t = String(tok || "").replace(/\s/g, "");
    if (/^\d{1,3}([.,]\d{3})+$/.test(t)) t = t.replace(/[.,]/g, "");
    else t = t.replace(",", ".");
    return parseFloat(t);
  }

  function parseSpeechAmount(raw) {
    let s = normalizeSpeech(raw);
    // French compounds: "quatre-vingt(-dix)" must be read as 80/90, not 4+20.
    s = s.replace(/quatre[\s-]*vingt[\s-]*dix/g, " quatrevingtdix ")
      .replace(/quatre[\s-]*vingts?/g, " quatrevingt ");
    // 1) digits (optionally followed by a multiplier word): "3500", "3 500", "3 الاف", "1.5 مليون", "3 mille"
    const re = /(\d+(?:[ .,]\d{3})*(?:[.,]\d+)?)\s*(الف|الاف|مليون|ملايين|مليار|k|mille|millions?)?/g;
    let best = 0;
    let m;
    while ((m = re.exec(s)) !== null) {
      let n = parseNumberToken(m[1]);
      if (!isFinite(n)) continue;
      const mult = m[2];
      if (mult === "الف" || mult === "الاف" || mult === "k" || mult === "mille") n *= 1000;
      else if (mult === "مليون" || mult === "ملايين" || mult === "million" || mult === "millions") n *= 1000000;
      else if (mult === "مليار") n *= 1000000000;
      if (n > best) best = n;
    }
    if (best > 0) return best;
    // 2) number words: "خمسة الاف", "الفين وخمس ميه"
    const tokens = s.split(/[^a-z\u0600-\u06FF0-9]+/);
    let total = 0, cur = 0, found = false;
    tokens.forEach(function (tk) {
      let v = NUM_WORDS[tk];
      if (v == null && tk.charAt(0) === "و" && tk.length > 2) v = NUM_WORDS[tk.slice(1)];
      if (v == null) return;
      found = true;
      if (v >= 1000) { total += (cur || 1) * v; cur = 0; }
      else if (v === 100 && cur > 0 && cur < 10) cur *= 100;
      else cur += v;
    });
    return found ? total + cur : 0;
  }

  function voiceLangNow() {
    return ui.voiceLang === "fr" ? "fr" : "ar";
  }

  function setVoiceLang(l) {
    ui.voiceLang = l === "fr" ? "fr" : "ar";
    try { localStorage.setItem(VOICE_KEY, ui.voiceLang); } catch (e) {}
  }

  function recogLang() {
    return voiceLangNow() === "fr" ? "fr-FR" : "ar-DZ";
  }

  let recog = null;
  let recogFallback = false;

  function stopVoice() {
    if (recog) {
      try { recog.abort(); } catch (e) {}
      recog = null;
    }
    if (ui.listening) ui.listening = false;
  }

  // Starts one recognition pass. handlers.onText(text) is called once with the transcript.
  // If the browser rejects "ar-DZ", retry once with plain "ar".
  function beginVoice(onText) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { toast(t("voice.unsupported")); return false; }
    stopVoice();
    let r;
    try {
      r = new SR();
      r.lang = recogFallback ? (voiceLangNow() === "fr" ? "fr-FR" : "ar") : recogLang();
      r.interimResults = false;
      r.maxAlternatives = 1;
      r.onresult = function (ev) {
        let text = "";
        try { text = ev.results[0][0].transcript || ""; } catch (e) {}
        ui.listening = false;
        recog = null;
        recogFallback = false;
        onText(text);
      };
      r.onerror = function (ev) {
        const err = ev && ev.error ? String(ev.error) : "";
        ui.listening = false;
        recog = null;
        if (err === "language-not-supported" && !recogFallback && voiceLangNow() !== "fr") {
          recogFallback = true;
          beginVoice(onText);
          return;
        }
        recogFallback = false;
        if (err === "not-allowed" || err === "service-not-allowed") toast(t("voice.denied"));
        else if (err !== "aborted" && err !== "no-speech") toast(t("voice.err"));
        if (ui.sheet && ui.sheet.type === "voice") renderSheet();
      };
      r.onend = function () {
        if (ui.listening) {
          ui.listening = false;
          recog = null;
          if (ui.sheet && ui.sheet.type === "voice") renderSheet();
        }
        recog = null;
      };
      recog = r;
      ui.listening = true;
      r.start();
      return true;
    } catch (e) {
      recog = null;
      ui.listening = false;
      toast(t("voice.err"));
      return false;
    }
  }

  function openVoice() {
    ui.sheet = { type: "voice" };
    renderSheet();
    if (beginVoice(applyVoice)) renderSheet();
  }

  function toggleVoiceSheet() {
    if (ui.listening) {
      stopVoice();
      renderSheet();
      return;
    }
    if (beginVoice(applyVoice)) renderSheet();
  }

  function pickVoiceLang(l) {
    setVoiceLang(l);
    if (ui.listening) {
      // restart in the newly chosen language
      beginVoice(applyVoice);
    }
    renderSheet();
    toast(t("voice.langChanged", { lang: l === "fr" ? "Français" : "دارجة" }));
  }

  // Pulls a customer name out of "الزبون محمد", "client Mohamed", "nom : Ali"…
  function extractSpokenName(raw) {
    const tokens = String(raw || "").split(/\s+/).filter(Boolean);
    const markers = ["الزبون", "العميل", "client", "cliente", "nom"];
    for (let i = 0; i < tokens.length; i++) {
      const tk = normalizeSpeech(tokens[i]).replace(/[^a-z0-9\u0600-\u06FF]/g, "");
      if (markers.indexOf(tk) === -1) continue;
      let rest = tokens.slice(i + 1).join(" ").trim();
      rest = rest.replace(/^[:\-،,]+\s*/, "");
      rest = rest.replace(/^(اسمه|اسمها|هو|هي|s'?appelle|appele)\s+/i, "");
      rest = rest.replace(/[.!?،؛]+$/, "").trim();
      if (rest) return rest.slice(0, 60);
    }
    return "";
  }

  function applyVoice(transcript) {
    const text = String(transcript || "").trim();
    ui.listening = false;
    recog = null;
    const fromSheet = ui.sheet && ui.sheet.type === "voice";
    if (fromSheet) ui.sheet = null;
    if (!text) { render(); return toast(t("voice.err")); }
    const norm = normalizeSpeech(text);
    let pay = null;
    if (/كريدي|دين|credit/.test(norm)) pay = "credit";
    else if (/كاش|cash|comptant|especes|liquide|خلص/.test(norm)) pay = "cash";
    if (pay) { ui.salePay = pay; if (pay === "cash") ui.firstPay = ""; }
    const amount = Math.round(parseSpeechAmount(text));
    const spokenName = extractSpokenName(text);
    if (spokenName) {
      ui.saleCustName = spokenName;
      ui.saleCustomerId = "__new";
      if (!pay) ui.salePay = "credit";
    }
    if (amount > 0) {
      ui.saleMode = "amount";
      ui.saleAmount = String(Math.min(99999999, amount));
      render();
      toast(t("voice.heard", { text: text.slice(0, 50) }));
    } else if (spokenName) {
      render();
      toast(t("voice.heard", { text: spokenName.slice(0, 50) }));
    } else {
      render();
      toast(t("voice.noAmount"));
    }
  }

  // Dictation into a single input (customer name, product name, expense label/amount).
  function cleanDictation(raw, kind) {
    if (kind === "amount") {
      const n = Math.round(parseSpeechAmount(raw));
      return n > 0 ? String(Math.min(99999999, n)) : "";
    }
    let out = String(raw || "").trim();
    out = out.replace(/^(اكتب|سجل|الاسم|اسم|nom|ecris|ecrire)\s*[:\-]?\s*/i, "");
    out = out.replace(/^(الزبون|العميل|client)\s*[:\-]?\s*/i, "");
    out = out.replace(/[.!?،؛]+$/, "").trim();
    return out.slice(0, 80);
  }

  function startDictation(btn) {
    const sel = btn.getAttribute("data-target") || "";
    const kind = btn.getAttribute("data-parse") || "text";
    const input = sel ? document.querySelector(sel) : null;
    if (!input) return;
    if (ui.listening) { stopVoice(); btn.classList.remove("is-listening"); return; }
    const ok = beginVoice(function (text) {
      btn.classList.remove("is-listening");
      const val = cleanDictation(text, kind);
      if (!val) { toast(t("voice.err")); return; }
      input.value = val;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      try { input.focus(); } catch (e) {}
      toast(t("voice.heard", { text: text.slice(0, 50) }));
    });
    if (ok) {
      btn.classList.add("is-listening");
      toast(t("voice.listening"));
    }
  }

  function micBtn(sel, parse) {
    return '<button type="button" class="mic-inline" data-action="dictate" data-target="' + sel + '"' +
      (parse ? ' data-parse="' + parse + '"' : "") +
      ' aria-label="' + esc(t("voice.dictate")) + '" title="' + esc(t("voice.dictate")) + '">🎙️</button>';
  }

  function sheetQrScan() {
    return '<div class="sheet-head">' +
      '<div class="sheet-head-main"><h3>' + t("qr.title") + '</h3><small>' + t("qr.sub") + '</small></div>' +
      '<button type="button" class="icon-btn" data-action="close-sheet" aria-label="' + esc(t("common.close")) + '">✕</button>' +
    '</div>' +
    '<div class="segmented" style="grid-template-columns: repeat(3,1fr)">' +
      '<button type="button" class="' + (ui.qrMode === "camera" ? "is-active" : "") + '" data-action="qr-mode" data-mode="camera">' + t("qr.camera") + '</button>' +
      '<button type="button" class="' + (ui.qrMode === "usb" ? "is-active" : "") + '" data-action="qr-mode" data-mode="usb">' + t("qr.usb") + '</button>' +
      '<button type="button" class="' + (ui.qrMode === "image" ? "is-active" : "") + '" data-action="qr-mode" data-mode="image">' + t("qr.image") + '</button>' +
    '</div>' +
    (ui.qrMode === "camera" ? '<div class="qr-camera"><video id="qr-video" autoplay muted playsinline></video><canvas id="qr-canvas" hidden></canvas></div>' + (ui.qrCameraError ? '<div class="banner warn">' + esc(ui.qrCameraError) + '</div>' : '') : '') +
    (ui.qrMode === "usb" ? '<input id="qr-wedge" class="qr-wedge" type="text" autocomplete="off" placeholder="' + esc(t("qr.wedgeHint")) + '" data-model="qrWedge">' : '') +
    (ui.qrMode === "image" ? '<label class="btn btn-primary btn-block" for="qr-image-file">' + t("qr.chooseImage") + '</label><input id="qr-image-file" type="file" accept="image/png,image/jpeg,image/webp" hidden>' : '') +
    '<div class="field"><label for="qr-manual">' + t("qr.manual") + '</label><div class="row-actions"><input id="qr-manual" type="text" value="' + esc(ui.qrSku) + '" placeholder="DZ-XXXXXXXX"><button type="button" class="btn btn-primary" data-action="qr-process" data-source="manual">' + t("qr.apply") + '</button></div></div>';
  }

  function sheetQrScanResult() {
    const p = ui.qrProductId ? productById(ui.qrProductId) : null;
    if (!p) {
      return '<div class="sheet-head"><div class="sheet-head-main"><h3>' + t("qr.notFoundTitle") + '</h3><small>' + esc(ui.qrSku) + '</small></div><button type="button" class="icon-btn" data-action="close-sheet" aria-label="' + esc(t("common.close")) + '">✕</button></div>' +
        '<button type="button" class="btn btn-primary btn-block" data-action="new-product-sku" data-sku="' + esc(ui.qrSku) + '">' + t("qr.createProduct") + '</button>';
    }
    return '<div class="sheet-head"><div class="sheet-head-main"><h3>' + esc(p.name) + '</h3><small>SKU: ' + esc(p.sku) + '</small></div><button type="button" class="icon-btn" data-action="close-sheet" aria-label="' + esc(t("common.close")) + '">✕</button></div>' +
      '<div class="pay-remaining"><span class="badge ok">' + da(p.price) + '</span><span class="badge ' + (p.qty <= p.alert ? "late" : "ok") + '">' + t("stock.left", { n: p.qty }) + '</span></div>' +
      '<div class="field"><label for="qr-qty">' + t("qr.quantity") + '</label><input id="qr-qty" type="number" inputmode="numeric" min="1" value="' + ui.qrQty + '" data-model="qrQty"></div>' +
      '<div class="btn-row"><button type="button" class="btn btn-primary" data-action="qr-adjust" data-delta="1">' + t("qr.stockIn") + '</button><button type="button" class="btn btn-danger-soft" data-action="qr-adjust" data-delta="-1">' + t("qr.stockOut") + '</button></div>' +
      '<button type="button" class="btn btn-ghost btn-block" data-action="open-product" data-id="' + p.id + '">' + t("qr.editProduct") + '</button>';
  }

  function sheetVoice() {
    const vl = voiceLangNow();
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const listening = ui.listening;
    return '<div class="sheet-head">' +
        '<div class="sheet-head-main"><h3>' + t("voice.title") + "</h3><small>" + t("voice.sub") + "</small></div>" +
        '<button type="button" class="icon-btn" data-action="close-sheet" aria-label="' + esc(t("common.close")) + '">✕</button>' +
      "</div>" +
      '<div class="seg">' +
        '<button type="button" class="' + (vl === "ar" ? "is-active" : "") + '" data-action="voice-lang" data-lang="ar">' + t("voice.langAr") + "</button>" +
        '<button type="button" class="' + (vl === "fr" ? "is-active" : "") + '" data-action="voice-lang" data-lang="fr">' + t("voice.langFr") + "</button>" +
      "</div>" +
      '<div class="voice-zone">' +
        '<button type="button" class="voice-orb' + (listening ? " is-listening" : "") + '" data-action="voice-start"' + (SR ? "" : " disabled") + ' aria-label="' + esc(t("voice.mic")) + '">🎙️</button>' +
        '<p class="voice-state">' + esc(listening ? t(vl === "fr" ? "voice.listeningFr" : "voice.listening") : (SR ? t("voice.start") : t("voice.unsupported"))) + "</p>" +
      "</div>" +
      '<p class="hint center">' + t(vl === "fr" ? "voice.examplesFr" : "voice.examplesAr") + "</p>" +
      '<p class="hint">' + t("voice.hint") + "</p>";
  }

  // ---------- events ----------

  document.addEventListener("click", function (e) {
    const el = e.target.closest("[data-action]");
    if (!el) return;
    const action = el.getAttribute("data-action");
    const id = el.getAttribute("data-id") || "";

    switch (action) {
      case "nav":
        if (ui.listening) {
          try { if (recog) recog.abort(); } catch (e) {}
          ui.listening = false;
        }
        ui.view = el.getAttribute("data-view");
        ui.sheet = null;
        ui.armed = "";
        ui.pendingImport = null;
        ui.stockImport = null;
        render();
        break;
      case "lang":
        if (ui.sheet && ui.sheet.type === "settings") {
          const shopEl = $("#set-shop");
          if (shopEl) ui.setShopDraft = shopEl.value;
        }
        setLang(el.getAttribute("data-lang"));
        break;
      case "open-settings":
        ui.setShopDraft = null;
        ui.sheet = { type: "settings" };
        ui.resetArmed = false;
        ui.armed = "";
        renderSheet();
        break;
      case "close-sheet":
        stopVoice();
        ui.setShopDraft = null;
        ui.sheet = null;
        ui.resetArmed = false;
        ui.armed = "";
        ui.pendingImport = null;
        ui.stockImport = null;
        renderSheet();
        break;
      case "credit-filter":
        ui.creditFilter = el.getAttribute("data-filter");
        renderMain(true);
        break;
      case "open-customer":
        if (id) { ui.sheet = { type: "customer", customerId: id }; ui.armed = ""; renderSheet(); }
        break;
      case "edit-customer":
        if (id) { ui.sheet = { type: "customerEdit", customerId: id }; ui.armed = ""; renderSheet(); }
        break;
      case "save-customer":
        saveCustomer(id);
        break;
      case "new-customer":
        ui.sheet = { type: "customerNew" };
        ui.armed = "";
        renderSheet();
        break;
      case "new-expense":
        ui.expLabel = "";
        ui.expAmount = "";
        ui.sheet = { type: "expense" };
        ui.armed = "";
        renderSheet();
        break;
      case "exp-label":
        ui.expLabel = el.getAttribute("data-label") || "";
        renderSheet();
        break;
      case "save-expense":
        saveExpense();
        break;
      case "delete-expense":
        deleteExpense(id);
        break;
      case "delete-invoice":
        deleteInvoice(id);
        break;
      case "open-payment": {
        const inv = invoiceById(id);
        if (inv) {
          ui.payAmount = String(remainingOf(inv));
          ui.sheet = { type: "payment", invoiceId: id };
          renderSheet();
        }
        break;
      }
      case "pay-fill": {
        if (!ui.sheet || ui.sheet.type !== "payment") break;
        const inv = invoiceById(ui.sheet.invoiceId);
        if (!inv) break;
        const rem = remainingOf(inv);
        ui.payAmount = String(el.getAttribute("data-fill") === "half" ? Math.round(rem / 2) : rem);
        renderSheet();
        break;
      }
      case "confirm-payment":
        confirmPayment(id);
        break;
      case "remind":
        if (el.tagName === "BUTTON") toast(t("cust.waNoPhone"));
        else toast(t("cust.reminded"));
        break;
      case "remind-receipt":
        break;
      case "sale-mode":
        ui.saleMode = el.getAttribute("data-mode");
        renderMain(true);
        break;
      case "key":
        keyPress(el.getAttribute("data-key"));
        break;
      case "prod-add":
        addToCart(id);
        break;
      case "cart-inc":
        incCart(id, 1);
        break;
      case "cart-dec":
        incCart(id, -1);
        break;
      case "sale-pay":
        ui.salePay = el.getAttribute("data-pay");
        if (ui.salePay === "cash") ui.firstPay = "";
        renderMain(true);
        break;
      case "due":
        ui.dueDays = Number(el.getAttribute("data-days"));
        renderMain(true);
        break;
      case "sale-extra":
        ui.extraOpen = !ui.extraOpen;
        renderMain(true);
        break;
      case "warranty":
        ui.warranty = Number(el.getAttribute("data-months")) || 0;
        ui.extraOpen = true;
        renderMain(true);
        break;
      case "save-sale":
        saveSale();
        break;
      case "voice":
        openVoice();
        break;
      case "voice-lang":
        pickVoiceLang(el.getAttribute("data-lang"));
        break;
      case "voice-start":
        toggleVoiceSheet();
        break;
      case "dictate":
        startDictation(el);
        break;
      case "new-product":
        ui.sheet = { type: "product", productId: null };
        ui.deleteArmed = false;
        ui.armed = "";
        renderSheet();
        break;
      case "open-product":
        ui.sheet = { type: "product", productId: id };
        ui.deleteArmed = false;
        ui.armed = "";
        renderSheet();
        break;
      case "save-product":
        saveProduct(id);
        break;
      case "delete-product":
        deleteProduct(id);
        break;
      case "open-stock-import":
        ui.stockImport = null;
        ui.sheet = { type: "stockImport" };
        ui.armed = "";
        renderSheet();
        break;
      case "stock-template":
        if (window.dzDesktop) {
          const rows = [[t("stock.name"), t("stock.cost"), t("stock.price"), t("stock.qty"), t("stock.alert")], [t("stockImport.tpl1"), 900, 1500, 10, 3], [t("stockImport.tpl2"), 2200, 3500, 5, 2]];
          const csv = "\ufeff" + rows.map(function (r) { return r.map(csvCell).join(";"); }).join("\r\n") + "\r\n";
          window.dzDesktop.dialogSaveTemplate({ defaultName: "dzinvoice-stock-template.csv", content: csv });
        } else downloadStockTemplate();
        break;
      case "stock-native-import":
        desktopImportStock();
        break;
      case "import-native-backup":
        desktopImportJson();
        break;
      case "stock-import-mode":
        if (ui.stockImport) {
          ui.stockImport.mode = el.getAttribute("data-mode") === "replace" ? "replace" : "merge";
          ui.armed = "";
          renderSheet();
        }
        break;
      case "stock-import-reset":
        ui.stockImport = null;
        ui.armed = "";
        renderSheet();
        break;
      case "apply-stock-import":
        applyStockImport();
        break;
      case "report-period":
        ui.reportPeriod = el.getAttribute("data-period");
        renderMain(true);
        break;
      case "save-settings":
        saveSettings();
        break;
      case "export-data":
        exportData();
        break;
      case "export-csv":
        exportCsv();
        break;
      case "print-receipt":
        if (window.dzDesktop) window.dzDesktop.print();
        else try { window.print(); } catch (e) {}
        break;
      case "scan-qr":
        ui.qrMode = "camera";
        ui.qrCameraError = "";
        ui.sheet = { type: "qrScan" };
        renderSheet();
        setTimeout(startQrCamera, 80);
        break;
      case "qr-mode":
        stopQrCamera();
        ui.qrMode = el.getAttribute("data-mode") || "camera";
        ui.qrCameraError = "";
        renderSheet();
        if (ui.qrMode === "camera") setTimeout(startQrCamera, 80);
        if (ui.qrMode === "usb") setTimeout(function () { const x = $("#qr-wedge"); if (x) x.focus(); }, 80);
        break;
      case "qr-process":
        processInventoryScan($("#qr-manual") ? $("#qr-manual").value : ui.qrSku);
        break;
      case "new-product-sku":
        ui.qrSku = el.getAttribute("data-sku") || ui.qrSku;
        ui.sheet = { type: "product", productId: null };
        ui.deleteArmed = false;
        renderSheet();
        break;
      case "qr-adjust":
        if (ui.qrProductId) applyQrStockDelta(ui.qrProductId, (Number(el.getAttribute("data-delta")) || 0) * Math.max(1, Number(ui.qrQty) || 1));
        ui.sheet = null;
        renderSheet();
        break;
      case "print-stock-labels":
        printStockLabels();
        break;
      case "onb-start":
        onbStart(false);
        break;
      case "onb-demo":
        onbStart(true);
        break;
      case "lock-key":
        lockKey(el.getAttribute("data-key"));
        break;
      case "lock-forgot":
        ui.lockForgot = true;
        ui.lockResetArmed = false;
        renderGate();
        break;
      case "lock-forgot-back":
        ui.lockForgot = false;
        ui.lockResetArmed = false;
        renderGate();
        break;
      case "lock-reset":
        resetFromLock();
        break;
      case "open-pin":
        ui.sheet = { type: "pin", mode: el.getAttribute("data-mode") || "set" };
        ui.armed = "";
        renderSheet();
        break;
      case "pin-save":
        savePin(el.getAttribute("data-mode") || "set");
        break;
      case "restore-auto":
        restoreAutoBackup();
        break;
      case "load-demo":
        loadDemo();
        break;
      case "wipe-data":
        wipeAll();
        break;
      case "confirm-import":
        confirmImport();
        break;
      case "install-app":
        installApp();
        break;
    }
  });

  document.addEventListener("input", function (e) {
    const el = e.target.closest("[data-model]");
    if (!el) return;
    const model = el.getAttribute("data-model");
    let val = el.value;
    if (model === "onbPin" || model === "onbPin2") {
      val = digits(val).slice(0, 4);
      if (el.value !== val) el.value = val;
    } else if (model === "imei") {
      val = digits(val).slice(0, 15);
      if (el.value !== val) el.value = val;
    }
    ui[model] = val;
    if (model === "creditQuery") {
      const box = $("#credit-list");
      if (box) box.innerHTML = creditListHtml();
    } else if (model === "stockQuery") {
      const box = $("#stock-list");
      if (box) box.innerHTML = stockListHtml();
    }
  });

  async function decodeQrImage(file) {
    if (!file || !window.createImageBitmap) return toast(t("qr.imageDecodeFail"));
    try {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0);
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const result = typeof jsQR === "function" ? jsQR(image.data, image.width, image.height, { inversionAttempts: "attemptBoth" }) : null;
      if (result && result.data) processInventoryScan(result.data);
      else toast(t("qr.imageDecodeFail"));
    } catch (_) {
      toast(t("qr.imageDecodeFail"));
    }
  }

  function printStockLabels() {
    const q = ui.stockQuery.trim().toLowerCase();
    const visible = q ? db.products.filter(function (p) { return p.name.toLowerCase().indexOf(q) !== -1; }) : db.products;
    if (!visible.length) return toast(t("stock.empty"));
    const labels = visible.map(function (p) {
      ensureSku(p);
      const qr = qrSvg("DZINV:PROD:" + p.sku, 92);
      return '<article class="label"><div class="shop">' + esc(db.merchant.shopName) + '</div><strong>' + esc(p.name) + '</strong><div class="meta">' + da(p.price) + ' • ' + esc(p.sku) + '</div><div class="qr">' + qr + '</div></article>';
    }).join("");
    const html = '<!doctype html><html lang="' + lang + '" dir="' + (lang === "ar" ? "rtl" : "ltr") + '"><head><meta charset="utf-8"><title>DzInvoice QR</title><style>@page{size:A4;margin:10mm}body{margin:0;font-family:Arial,sans-serif}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6mm}.label{height:42mm;border:1px dashed #777;padding:4mm;box-sizing:border-box;text-align:center;page-break-inside:avoid}.shop{font-size:10pt;color:#0e7a54}.label strong{display:block;margin:2mm 0;font-size:13pt}.meta{font-size:9pt}.qr svg{width:92px;height:92px}@media print{body{-webkit-print-color-adjust:exact}}</style></head><body><div class="grid">' + labels + '</div></body></html>';
    if (window.dzDesktop) window.dzDesktop.printToPdf(html);
  }

  document.addEventListener("change", function (e) {
    const tgt = e.target;
    if (tgt && tgt.id === "import-file") {
      const f = tgt.files && tgt.files[0];
      tgt.value = "";
      handleImportFile(f);
      return;
    }
    if (tgt && tgt.id === "stock-file") {
      const sf = tgt.files && tgt.files[0];
      tgt.value = "";
      handleStockImportFile(sf);
      return;
    }
    if (tgt && tgt.id === "qr-image-file") {
      decodeQrImage(tgt.files && tgt.files[0]);
      return;
    }
    const el = tgt.closest ? tgt.closest("[data-action]") : null;
    if (!el) return;
    if (el.getAttribute("data-action") === "sale-customer") {
      ui.saleCustomerId = el.value;
      renderMain(true);
    }
  });

  document.addEventListener("keydown", function (e) {
    if (ui.sheet && ui.sheet.type === "qrScan" && ui.qrMode === "usb" && e.key === "Enter") {
      const wedge = $("#qr-wedge") || e.target;
      if (wedge && String(wedge.value || "").trim()) {
        processInventoryScan(wedge.value);
        wedge.value = "";
      }
    }
    if (e.key === "Escape" && ui.sheet) {
      ui.sheet = null;
      ui.resetArmed = false;
      ui.armed = "";
      ui.pendingImport = null;
      ui.stockImport = null;
      renderSheet();
    }
  });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      ui.hiddenAt = Date.now();
      return;
    }
    const hiddenFor = ui.hiddenAt ? Date.now() - ui.hiddenAt : 0;
    ui.hiddenAt = 0;
    if (hiddenFor > LOCK_AFTER_MS && db && db.merchant.pinHash && db.merchant.pinSalt && !ui.gate) {
      setUnlocked(false);
      ui.sheet = null;
      ui.lockPin = "";
      ui.lockError = false;
      ui.lockForgot = false;
      ui.lockResetArmed = false;
      ui.gate = "lock";
      render();
    }
  });

  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    ui.installEvent = e;
    if (ui.sheet && ui.sheet.type === "settings") renderSheet();
  });

  window.addEventListener("appinstalled", function () {
    ui.installEvent = null;
    if (ui.sheet && ui.sheet.type === "settings") renderSheet();
    toast(t("settings.installed"));
  });

  // ---------- service worker ----------

  function registerSW() {
    if (window.dzDesktop) return;
    if (!("serviceWorker" in navigator)) return;
    if (!/^https?:$/.test(location.protocol)) return;
    navigator.serviceWorker.register("./sw.js").then(function (reg) {
      reg.addEventListener("updatefound", function () {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener("statechange", function () {
          if (nw.state === "installed" && navigator.serviceWorker.controller) toast(t("settings.updated"));
        });
      });
    }).catch(function () {});
  }

  function requestPersistence() {
    try {
      if (navigator.storage && navigator.storage.persist) {
        const p = navigator.storage.persist();
        if (p && p.catch) p.catch(function () {});
      }
    } catch (e) {}
  }

  // ---------- init ----------

  let savedLang = null;
  try { savedLang = localStorage.getItem(LANG_KEY); } catch (e) {}
  lang = savedLang === "fr" || savedLang === "ar" ? savedLang : ((navigator.language || "ar").toLowerCase().indexOf("fr") === 0 ? "fr" : "ar");
  try {
    const savedVoice = localStorage.getItem(VOICE_KEY);
    ui.voiceLang = savedVoice === "fr" || savedVoice === "ar" ? savedVoice : lang;
  } catch (e) { ui.voiceLang = lang; }
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  async function initDesktop() {
    db = await loadDesktopDB();
    if (!db) ui.gate = "onboarding";
    else if (db.merchant.pinHash && db.merchant.pinSalt && !isUnlocked()) ui.gate = "lock";
    if (!ui.gate) {
      try {
        const act = new URLSearchParams(location.search).get("action");
        if (act === "sale" || act === "credit") ui.view = act;
      } catch (e) {}
    }
    render();
    if (!window.dzDesktop) window.addEventListener("load", registerSW);
  }
  initDesktop();
})();
