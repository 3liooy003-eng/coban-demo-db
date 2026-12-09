// الوافي للعود والطيب والبخور — Cloudflare Worker: المتجر + صفحة الأدمن + الـ API
import STORE from "./store.html";
import ADMIN from "./admin.html";

const RANK = { staff: 1, admin: 2, super: 3 };
const ROLE_AR = { staff: "موظف", admin: "مدير", super: "مشرف عام" };
const STATUSES = ["new", "confirmed", "preparing", "out", "delivered", "cancelled"];
const PAY_STATUSES = ["unpaid", "review", "paid"];
const SESSION_DAYS = 7;
const MAX_RECEIPT = 1_500_000; // حجم صورة الإيصال (data URL) بالحروف
const MAX_IMAGE = 600_000;

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
const err = (message, status = 400) => json({ error: message }, status);
const html = (body) =>
  new Response(body, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
      "x-frame-options": "DENY",
    },
  });

// ---------- أدوات ----------
const enc = new TextEncoder();
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const randHex = (n) => toHex(crypto.getRandomValues(new Uint8Array(n)));

async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
  return toHex(bits);
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
const str = (v, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const num = (v) => (Number.isFinite(+v) ? +v : NaN);
const round3 = (n) => Math.round(n * 1000) / 1000;

async function readJson(req) {
  if (!(req.headers.get("content-type") || "").includes("application/json")) throw new Error("ctype");
  return req.json();
}
async function getSettings(db) {
  const { results } = await db.prepare("SELECT key, value FROM settings").all();
  return Object.fromEntries(results.map((r) => [r.key, r.value]));
}
const parseProduct = (p) => ({
  ...p,
  style: JSON.parse(p.style || "{}"),
  sizes: JSON.parse(p.sizes || "[]"),
  active: !!p.active,
});

// ---------- الجلسات ----------
function getCookie(req, name) {
  const m = (req.headers.get("cookie") || "").match(new RegExp("(?:^|; )" + name + "=([^;]+)"));
  return m ? m[1] : null;
}
async function currentUser(req, db) {
  const token = getCookie(req, "sid");
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  return db
    .prepare("SELECT u.id, u.email, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?")
    .bind(token, Date.now())
    .first();
}
const sessionCookie = (token, maxAge) =>
  `sid=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

// ---------- المتجر (عام) ----------
async function catalog(db) {
  const [prods, areas, s] = await Promise.all([
    db.prepare("SELECT * FROM products WHERE active = 1 ORDER BY sort, name").all(),
    db.prepare("SELECT id, name, fee FROM areas WHERE active = 1 ORDER BY name").all(),
    getSettings(db),
  ]);
  return {
    products: prods.results.map(parseProduct).map(({ active, sort, ...p }) => p),
    areas: areas.results,
    settings: {
      store_name: s.store_name,
      whatsapp: s.whatsapp,
      bank_name: s.bank_name,
      account_name: s.account_name,
      iban: s.iban,
      benefit_number: s.benefit_number,
      free_over: +s.free_over || 0,
      iban_enabled: s.iban_enabled === "1",
      cod_enabled: s.cod_enabled === "1",
    },
  };
}

async function createOrder(req, db) {
  let b;
  try { b = await readJson(req); } catch { return err("طلب غير صالح"); }
  const name = str(b.name, 80), phone = str(b.phone, 20), address = str(b.address, 300), note = str(b.note, 500);
  const payment = b.payment === "cod" ? "cod" : b.payment === "iban" ? "iban" : "";
  const fields = {};
  if (!name) fields.name = "اكتب الاسم.";
  if (!/^\+?[0-9 ]{8,15}$/.test(phone)) fields.phone = "اكتب رقم جوال صحيح، ٨ أرقام على الأقل.";
  if (!address) fields.address = "اكتب العنوان: المجمع والطريق والمنزل.";
  if (!payment) fields.payment = "اختر طريقة الدفع.";
  const area = await db.prepare("SELECT id, name, fee FROM areas WHERE id = ? AND active = 1").bind(+b.area_id || 0).first();
  if (!area) fields.area = "اختر المنطقة.";

  const s = await getSettings(db);
  if (payment === "iban" && s.iban_enabled !== "1") fields.payment = "التحويل البنكي غير متاح حاليًا.";
  if (payment === "cod" && s.cod_enabled !== "1") fields.payment = "الدفع عند الاستلام غير متاح حاليًا.";
  let receipt = null;
  if (payment === "iban") {
    receipt = typeof b.receipt === "string" ? b.receipt : "";
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(receipt)) fields.receipt = "أرفق صورة إيصال التحويل.";
    else if (receipt.length > MAX_RECEIPT) fields.receipt = "صورة الإيصال كبيرة، جرّب صورة أصغر.";
  }

  const raw = Array.isArray(b.items) ? b.items.slice(0, 40) : [];
  if (!raw.length) fields.items = "السلة فاضية.";
  const items = [];
  let subtotal = 0;
  if (raw.length) {
    const ids = [...new Set(raw.map((i) => str(i.id, 40)))];
    const { results } = await db
      .prepare(`SELECT id, name, sizes FROM products WHERE active = 1 AND id IN (${ids.map(() => "?").join(",")})`)
      .bind(...ids)
      .all();
    const map = Object.fromEntries(results.map((p) => [p.id, { ...p, sizes: JSON.parse(p.sizes) }]));
    for (const i of raw) {
      const p = map[i.id];
      const q = Math.min(99, Math.max(1, Math.floor(+i.q || 0)));
      const sz = p?.sizes[+i.size];
      if (!p || !sz) { fields.items = "بعض المنتجات في السلة تغيّرت أو انتهت. حدّث الصفحة."; break; }
      items.push({ id: p.id, name: p.name, size: sz[0], price: +sz[1], q });
      subtotal += sz[1] * q;
    }
  }
  if (Object.keys(fields).length) return json({ error: "راجع الحقول المطلوبة.", fields }, 422);

  subtotal = round3(subtotal);
  const freeOver = +s.free_over || 0;
  const delivery = freeOver > 0 && subtotal >= freeOver ? 0 : round3(area.fee);
  const total = round3(subtotal + delivery);
  const res = await db
    .prepare(`INSERT INTO orders (customer_name, phone, area_id, area_name, address, note, items, subtotal, delivery, total, payment, payment_status, receipt)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
    .bind(name, phone, area.id, area.name, address, note, JSON.stringify(items), subtotal, delivery, total, payment, payment === "iban" ? "review" : "unpaid", receipt)
    .first();
  const code = "AW-" + (1000 + res.id);
  await db.prepare("UPDATE orders SET code = ? WHERE id = ?").bind(code, res.id).run();
  return json({ code, subtotal, delivery, total, payment, items, area: area.name }, 201);
}

// ---------- الأدمن ----------
async function adminApi(req, env, path, url) {
  const db = env.DB;
  const method = req.method;
  const ip = req.headers.get("cf-connecting-ip") || "0";

  if (path === "/api/admin/me" && method === "GET") {
    const n = await db.prepare("SELECT COUNT(*) AS n FROM users").first("n");
    if (!n) return json({ setup: true });
    const u = await currentUser(req, db);
    return u ? json({ user: u }) : err("سجّل دخولك.", 401);
  }

  if (path === "/api/admin/setup" && method === "POST") {
    const n = await db.prepare("SELECT COUNT(*) AS n FROM users").first("n");
    if (n) return err("تم إنشاء حساب المدير من قبل.", 403);
    let b; try { b = await readJson(req); } catch { return err("طلب غير صالح"); }
    const v = validateUser(b, true);
    if (v) return err(v);
    const salt = randHex(16);
    await db.prepare("INSERT INTO users (email, name, pass_hash, salt, role) VALUES (?,?,?,?, 'super')")
      .bind(normEmail(b.email), str(b.name, 60), await hashPassword(b.password, salt), salt).run();
    return json({ ok: true }, 201);
  }

  if (path === "/api/admin/login" && method === "POST") {
    const since = Date.now() - 15 * 60 * 1000;
    const fails = await db.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND at > ?").bind(ip, since).first("n");
    if (fails >= 8) return err("محاولات كثيرة. حاول بعد ١٥ دقيقة.", 429);
    let b; try { b = await readJson(req); } catch { return err("طلب غير صالح"); }
    const u = await db.prepare("SELECT * FROM users WHERE email = ?").bind(normEmail(b.email)).first();
    const ok = u && safeEqual(await hashPassword(String(b.password || ""), u.salt), u.pass_hash);
    if (!ok) {
      await db.prepare("INSERT INTO login_attempts (ip, at) VALUES (?, ?)").bind(ip, Date.now()).run();
      return err("الإيميل أو كلمة المرور غير صحيحة.", 401);
    }
    const token = randHex(32);
    await db.batch([
      db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(Date.now()),
      db.prepare("DELETE FROM login_attempts WHERE at < ?").bind(since),
      db.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)").bind(token, u.id, Date.now() + SESSION_DAYS * 864e5),
    ]);
    return json({ user: { id: u.id, email: u.email, name: u.name, role: u.role } }, 200, {
      "set-cookie": sessionCookie(token, SESSION_DAYS * 86400),
    });
  }

  const user = await currentUser(req, db);
  if (!user) return err("سجّل دخولك.", 401);
  // حماية إضافية: كل الطلبات اللي تغيّر بيانات لازم تكون JSON من نفس الموقع
  if (method !== "GET") {
    const origin = req.headers.get("origin");
    if (origin && origin !== url.origin) return err("طلب مرفوض.", 403);
  }
  const myRank = RANK[user.role] || 0;
  const isSuper = user.role === "super";
  const isAdmin = myRank >= RANK.admin;
  const needAdmin = () => (isAdmin ? null : err("هذا القسم للمدير فقط.", 403));
  let b = {};
  if (method === "POST" || method === "PUT" || method === "PATCH") {
    try { b = await readJson(req); } catch { return err("طلب غير صالح"); }
  }
  const seg = path.split("/").slice(3); // [resource, id?]
  const [res, id] = seg;

  if (res === "logout" && method === "POST") {
    await db.prepare("DELETE FROM sessions WHERE token = ?").bind(getCookie(req, "sid")).run();
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
  }

  if (res === "password" && method === "POST") {
    const u = await db.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first();
    if (!safeEqual(await hashPassword(String(b.current || ""), u.salt), u.pass_hash)) return err("كلمة المرور الحالية غير صحيحة.");
    if (String(b.next || "").length < 8) return err("كلمة المرور الجديدة لازم تكون ٨ أحرف أو أكثر.");
    const salt = randHex(16);
    await db.batch([
      db.prepare("UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?").bind(await hashPassword(b.next, salt), salt, user.id),
      db.prepare("DELETE FROM sessions WHERE user_id = ? AND token != ?").bind(user.id, getCookie(req, "sid")),
    ]);
    return json({ ok: true });
  }

  // ----- الطلبات (المدير والموظف) -----
  if (res === "orders") {
    if (method === "GET" && !id) {
      const status = url.searchParams.get("status");
      const q = str(url.searchParams.get("q") || "", 40);
      let sql = "SELECT id, code, created_at, customer_name, phone, area_name, address, note, items, subtotal, delivery, total, payment, payment_status, status, updated_by, updated_at, receipt IS NOT NULL AS has_receipt FROM orders";
      const where = [], args = [];
      if (STATUSES.includes(status)) { where.push("status = ?"); args.push(status); }
      if (q) { where.push("(code LIKE ? OR customer_name LIKE ? OR phone LIKE ?)"); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
      if (where.length) sql += " WHERE " + where.join(" AND ");
      sql += " ORDER BY id DESC LIMIT 200";
      const [list, counts, today] = await Promise.all([
        db.prepare(sql).bind(...args).all(),
        db.prepare("SELECT status, COUNT(*) AS n FROM orders GROUP BY status").all(),
        db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS total FROM orders WHERE status != 'cancelled' AND date(created_at) = date('now')").first(),
      ]);
      const review = await db.prepare("SELECT COUNT(*) AS n FROM orders WHERE payment_status = 'review' AND status != 'cancelled'").first("n");
      return json({
        orders: list.results.map((o) => ({ ...o, items: JSON.parse(o.items), has_receipt: !!o.has_receipt })),
        counts: Object.fromEntries(counts.results.map((c) => [c.status, c.n])),
        today, review,
      });
    }
    if (method === "GET" && id && seg[2] === "receipt") {
      const o = await db.prepare("SELECT receipt FROM orders WHERE id = ?").bind(+id).first();
      return o?.receipt ? json({ receipt: o.receipt }) : err("ما فيه إيصال.", 404);
    }
    if (method === "PATCH" && id) {
      const sets = [], args = [];
      if (b.status !== undefined) { if (!STATUSES.includes(b.status)) return err("حالة غير صحيحة."); sets.push("status = ?"); args.push(b.status); }
      if (b.payment_status !== undefined) { if (!PAY_STATUSES.includes(b.payment_status)) return err("حالة دفع غير صحيحة."); sets.push("payment_status = ?"); args.push(b.payment_status); }
      if (!sets.length) return err("ما فيه تغيير.");
      sets.push("updated_by = ?", "updated_at = datetime('now')");
      args.push(user.name, +id);
      await db.prepare(`UPDATE orders SET ${sets.join(", ")} WHERE id = ?`).bind(...args).run();
      return json({ ok: true });
    }
    if (method === "DELETE" && id) {
      const deny = needAdmin(); if (deny) return deny;
      await db.prepare("DELETE FROM orders WHERE id = ?").bind(+id).run();
      return json({ ok: true });
    }
  }

  // ----- المنتجات -----
  if (res === "products") {
    if (method === "GET") {
      const { results } = await db.prepare("SELECT * FROM products ORDER BY sort, name").all();
      return json({ products: results.map(parseProduct) });
    }
    const deny = needAdmin(); if (deny) return deny;
    if (method === "DELETE" && id) {
      await db.prepare("DELETE FROM products WHERE id = ?").bind(id).run();
      return json({ ok: true });
    }
    if (method === "POST" || (method === "PUT" && id)) {
      const name = str(b.name, 80), cat = str(b.cat, 40), sub = str(b.sub, 120);
      const sizes = Array.isArray(b.sizes) ? b.sizes.slice(0, 8).map((s) => [str(s[0], 30), round3(num(s[1]))]).filter((s) => s[0] && s[1] >= 0) : [];
      if (!name || !cat) return err("اكتب اسم المنتج واختر التصنيف.");
      if (!sizes.length) return err("أضف حجم واحد على الأقل مع سعره.");
      const art = ["bottle", "wood", "jar", "burner"].includes(b.art) ? b.art : "bottle";
      let image = b.image === null ? null : typeof b.image === "string" ? b.image : undefined;
      if (image && (!/^data:image\/(jpeg|png|webp);base64,/.test(image) || image.length > MAX_IMAGE)) return err("الصورة كبيرة أو صيغتها غير مدعومة.");
      const style = JSON.stringify(b.style && typeof b.style === "object" ? b.style : {});
      const active = b.active === false ? 0 : 1, sort = Math.floor(num(b.sort)) || 0;
      if (method === "POST") {
        const pid = "p" + randHex(4);
        await db.prepare("INSERT INTO products (id, cat, name, sub, art, style, sizes, image, active, sort) VALUES (?,?,?,?,?,?,?,?,?,?)")
          .bind(pid, cat, name, sub, art, style, JSON.stringify(sizes), image ?? null, active, sort).run();
        return json({ id: pid }, 201);
      }
      const cols = ["cat = ?", "name = ?", "sub = ?", "art = ?", "style = ?", "sizes = ?", "active = ?", "sort = ?"];
      const args = [cat, name, sub, art, style, JSON.stringify(sizes), active, sort];
      if (image !== undefined) { cols.push("image = ?"); args.push(image); }
      await db.prepare(`UPDATE products SET ${cols.join(", ")} WHERE id = ?`).bind(...args, id).run();
      return json({ ok: true });
    }
  }

  // ----- المناطق -----
  if (res === "areas") {
    if (method === "GET") return json({ areas: (await db.prepare("SELECT * FROM areas ORDER BY name").all()).results });
    const deny = needAdmin(); if (deny) return deny;
    if (method === "DELETE" && id) { await db.prepare("DELETE FROM areas WHERE id = ?").bind(+id).run(); return json({ ok: true }); }
    const name = str(b.name, 60), fee = round3(num(b.fee));
    if (!name || !(fee >= 0)) return err("اكتب اسم المنطقة وسعر توصيل صحيح.");
    const active = b.active === false ? 0 : 1;
    if (method === "POST") { await db.prepare("INSERT INTO areas (name, fee, active) VALUES (?,?,?)").bind(name, fee, active).run(); return json({ ok: true }, 201); }
    if (method === "PUT" && id) { await db.prepare("UPDATE areas SET name = ?, fee = ?, active = ? WHERE id = ?").bind(name, fee, active, +id).run(); return json({ ok: true }); }
  }

  // ----- الإعدادات -----
  if (res === "settings") {
    const deny = needAdmin(); if (deny) return deny;
    if (method === "GET") return json({ settings: await getSettings(db) });
    if (method === "PUT") {
      const keys = ["store_name", "whatsapp", "bank_name", "account_name", "iban", "benefit_number", "free_over", "iban_enabled", "cod_enabled"];
      const stmts = keys.filter((k) => b[k] !== undefined).map((k) =>
        db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, str(String(b[k]), 120)));
      if (stmts.length) await db.batch(stmts);
      return json({ ok: true });
    }
  }

  // ----- المستخدمين -----
  // المشرف العام: يتحكم بكل الحسابات. المدير: يضيف ويعدّل الموظفين فقط.
  if (res === "users") {
    const deny = needAdmin(); if (deny) return deny;
    const canAssign = (r) => RANK[r] && (isSuper || RANK[r] < myRank);
    const canManage = (t) => isSuper || RANK[t.role] < myRank;
    if (method === "GET") return json({ users: (await db.prepare("SELECT id, email, name, role, created_at FROM users ORDER BY id").all()).results, me: user.id, myRole: user.role });
    if (method === "POST") {
      const v = validateUser(b, true); if (v) return err(v);
      const role = RANK[b.role] ? b.role : "staff";
      if (!canAssign(role)) return err(`ما تقدر تضيف حساب بصلاحية ${ROLE_AR[role]}.`, 403);
      const exists = await db.prepare("SELECT 1 FROM users WHERE email = ?").bind(normEmail(b.email)).first();
      if (exists) return err("هذا الإيميل مسجّل من قبل.");
      const salt = randHex(16);
      await db.prepare("INSERT INTO users (email, name, pass_hash, salt, role) VALUES (?,?,?,?,?)")
        .bind(normEmail(b.email), str(b.name, 60), await hashPassword(b.password, salt), salt, role).run();
      return json({ ok: true }, 201);
    }
    if (method === "PUT" && id) {
      const target = await db.prepare("SELECT * FROM users WHERE id = ?").bind(+id).first();
      if (!target) return err("المستخدم غير موجود.", 404);
      const self = target.id === user.id;
      if (!self && !canManage(target)) return err("ما تقدر تعدّل حساب صلاحيته مثل صلاحيتك أو أعلى.", 403);
      const role = RANK[b.role] ? b.role : target.role;
      if (role !== target.role) {
        if (self && !isSuper) return err("ما تقدر تغيّر صلاحية حسابك.", 403);
        if (!canAssign(role)) return err(`ما تقدر تعطي صلاحية ${ROLE_AR[role]}.`, 403);
        if (target.role === "super") {
          const supers = await db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'super'").first("n");
          if (supers <= 1) return err("لازم يظل فيه مشرف عام واحد على الأقل.");
        }
      }
      const name = str(b.name, 60) || target.name;
      const email = b.email !== undefined ? normEmail(b.email) : target.email;
      if (!EMAIL_RE.test(email)) return err("اكتب إيميل صحيح.");
      if (email !== target.email && await db.prepare("SELECT 1 FROM users WHERE email = ? AND id != ?").bind(email, +id).first()) return err("هذا الإيميل مسجّل من قبل.");
      const stmts = [db.prepare("UPDATE users SET name = ?, email = ?, role = ? WHERE id = ?").bind(name, email, role, +id)];
      if (b.password) {
        if (String(b.password).length < 8) return err("كلمة المرور لازم تكون ٨ أحرف أو أكثر.");
        const salt = randHex(16);
        stmts.push(db.prepare("UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?").bind(await hashPassword(b.password, salt), salt, +id));
        stmts.push(db.prepare("DELETE FROM sessions WHERE user_id = ? AND token != ?").bind(+id, getCookie(req, "sid") || ""));
      }
      await db.batch(stmts);
      return json({ ok: true });
    }
    if (method === "DELETE" && id) {
      if (+id === user.id) return err("ما تقدر تحذف حسابك.");
      const target = await db.prepare("SELECT * FROM users WHERE id = ?").bind(+id).first();
      if (!target) return err("المستخدم غير موجود.", 404);
      if (!canManage(target)) return err("ما تقدر تحذف حساب صلاحيته مثل صلاحيتك أو أعلى.", 403);
      await db.batch([db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(+id), db.prepare("DELETE FROM users WHERE id = ?").bind(+id)]);
      return json({ ok: true });
    }
  }

  return err("غير موجود.", 404);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const normEmail = (v) => str(v, 120).toLowerCase();

function validateUser(b, needPassword) {
  if (!str(b.name, 60)) return "اكتب الاسم.";
  if (!EMAIL_RE.test(normEmail(b.email))) return "اكتب إيميل صحيح، مثل name@example.com.";
  if (needPassword && String(b.password || "").length < 8) return "كلمة المرور لازم تكون ٨ أحرف أو أكثر.";
  return null;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    try {
      if (path === "/" && req.method === "GET") return html(STORE);
      if ((path === "/admin") && req.method === "GET") return html(ADMIN);
      if (path === "/api/catalog" && req.method === "GET") return json(await catalog(env.DB));
      if (path === "/api/orders" && req.method === "POST") return createOrder(req, env.DB);
      if (path.startsWith("/api/admin/")) return adminApi(req, env, path, url);
      return new Response("غير موجود", { status: 404 });
    } catch (e) {
      console.error(e);
      return err("صار خطأ في السيرفر. حاول مرة ثانية.", 500);
    }
  },
};
