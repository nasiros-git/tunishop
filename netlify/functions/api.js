const express = require("express");
const cookieSession = require("cookie-session");
const serverless = require("serverless-http");
const bcrypt = require("bcryptjs");
const { Pool } = require("pg");

const { DATABASE_URL, SESSION_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
const pool = new Pool({ connectionString: DATABASE_URL, max: 1 });
pool.on("error", e => console.error(e));
const q = async (text, params) => (await pool.query(text, params)).rows;

const FEE = Number(process.env.DELIVERY_FEE ?? 8);
const GOV = ["Ariana","Béja","Ben Arous","Bizerte","Gabès","Gafsa","Jendouba","Kairouan","Kasserine","Kébili","Le Kef","Mahdia","La Manouba","Médenine","Monastir","Nabeul","Sfax","Sidi Bouzid","Siliana","Sousse","Tataouine","Tozeur","Tunis","Zaghouan"];
const PUB = "id,name,category,price,old_price,emoji,image,description,stock,active,CASE WHEN COALESCE(dlgros_sku,'')<>'' THEN 9 ELSE 99 END AS max_qty";

let ready;
async function setup() {
  await q(`
  CREATE TABLE IF NOT EXISTS users (id SERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'customer');
  CREATE TABLE IF NOT EXISTS products (id SERIAL PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, price DOUBLE PRECISION NOT NULL, old_price DOUBLE PRECISION DEFAULT 0,
    emoji TEXT DEFAULT '🛍️', image TEXT DEFAULT '', description TEXT DEFAULT '', stock INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS images (id SERIAL PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS orders (id SERIAL PRIMARY KEY, user_id INTEGER, customer_name TEXT NOT NULL, phone TEXT NOT NULL, address TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', total DOUBLE PRECISION NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
  CREATE TABLE IF NOT EXISTS order_items (id SERIAL PRIMARY KEY, order_id INTEGER NOT NULL, product_id INTEGER NOT NULL, name TEXT NOT NULL, price DOUBLE PRECISION NOT NULL, quantity INTEGER NOT NULL);
  `);
  await q(`ALTER TABLE products ADD COLUMN IF NOT EXISTS dlgros_sku TEXT; ALTER TABLE products ADD COLUMN IF NOT EXISTS cost DOUBLE PRECISION DEFAULT 0; ALTER TABLE orders ADD COLUMN IF NOT EXISTS governorate TEXT DEFAULT ''; ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_fee DOUBLE PRECISION DEFAULT 0; ALTER TABLE order_items ADD COLUMN IF NOT EXISTS sku TEXT; ALTER TABLE order_items ADD COLUMN IF NOT EXISTS dlgros_ref TEXT; ALTER TABLE order_items ADD COLUMN IF NOT EXISTS tracking TEXT; ALTER TABLE order_items ADD COLUMN IF NOT EXISTS dlgros_status TEXT;`);
  if (!(await q("SELECT 1 FROM users WHERE role='admin'")).length)
    await q("INSERT INTO users(name,email,password,role) VALUES($1,$2,$3,'admin') ON CONFLICT (email) DO NOTHING",
      ["TuniShop Admin", ADMIN_EMAIL.toLowerCase(), bcrypt.hashSync(ADMIN_PASSWORD, 10)]);
}

const app = express();
app.set("trust proxy", 1);
app.use((req, res, next) => { req.url = req.url.replace(/^\/\.netlify\/functions\/api/, "/api"); next(); });
app.use(express.json({ limit: "6mb" }));

const wrap = fn => (req, res, next) => fn(req, res).catch(next);
app.use((req, res, next) => {
  if (!DATABASE_URL || !SESSION_SECRET || !ADMIN_EMAIL || !ADMIN_PASSWORD)
    return res.status(500).json({ error: "Missing environment variables on Netlify." });
  ready = ready || setup().catch(e => { ready = null; throw e; });
  ready.then(() => next(), next);
});

app.get("/api/img/:id", wrap(async (req, res) => {
  const [row] = await q("SELECT data FROM images WHERE id=$1", [Number(req.params.id) || 0]);
  if (!row) return res.status(404).end();
  res.set("Cache-Control", "public, max-age=31536000, immutable");
  res.set("Netlify-CDN-Cache-Control", "public, durable, max-age=31536000");
  res.type("image/jpeg").send(Buffer.from(row.data, "base64"));
}));

app.get("/api/dlimg", wrap(async (req, res) => {
  let u; try { u = new URL(String(req.query.u || "")); } catch { return res.status(400).end(); }
  if (u.protocol !== "https:" || !(u.hostname === "dlgros.com" || u.hostname.endsWith(".dlgros.com"))) return res.status(400).end();
  const r = await fetch(u, { signal: AbortSignal.timeout(8000), headers: { "User-Agent": "Mozilla/5.0", Accept: "image/*" } });
  const ct = r.headers.get("content-type") || "";
  if (!r.ok || !ct.startsWith("image/")) return res.status(404).end();
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 4000000) return res.status(413).end();
  res.set("Content-Type", ct);
  res.set("Cache-Control", "public, max-age=86400");
  res.set("Netlify-CDN-Cache-Control", "public, durable, max-age=604800");
  res.send(buf);
}));

app.use(cookieSession({ name: "ts", keys: [SESSION_SECRET || "missing"], httpOnly: true, sameSite: "lax", maxAge: 7 * 24 * 3600 * 1000 }));
const me = req => req.session.user || null;
const admin = (req, res, next) => me(req)?.role === "admin" ? next() : res.status(403).json({ error: "Admin only" });
const safe = u => ({ id: u.id, name: u.name, email: u.email, role: u.role });

app.get("/api/config", (req, res) => res.json({ delivery_fee: FEE }));
app.get("/api/session", (req, res) => res.json({ user: me(req) }));
app.post("/api/register", wrap(async (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password || password.length < 6) return res.status(400).json({ error: "Name, email and a 6+ character password are required." });
  const [u] = await q("INSERT INTO users(name,email,password) VALUES($1,$2,$3) ON CONFLICT (email) DO NOTHING RETURNING *", [name, email.toLowerCase(), bcrypt.hashSync(password, 10)]);
  if (!u) return res.status(400).json({ error: "Email already exists." });
  req.session.user = safe(u); res.json({ user: req.session.user });
}));
app.post("/api/login", wrap(async (req, res) => {
  const [u] = await q("SELECT * FROM users WHERE email=$1", [String(req.body.email || "").toLowerCase()]);
  if (!u || !bcrypt.compareSync(req.body.password || "", u.password)) return res.status(401).json({ error: "Invalid email or password." });
  req.session.user = safe(u); res.json({ user: req.session.user });
}));
app.post("/api/logout", (req, res) => { req.session = null; res.json({ ok: true }); });

app.get("/api/products", wrap(async (req, res) => {
  const s = String(req.query.q || "").trim().toLowerCase(), cat = req.query.category || "all";
  let rows = await q(`SELECT ${PUB} FROM products WHERE active=1 ORDER BY id DESC`);
  if (cat !== "all") rows = rows.filter(x => x.category === cat);
  if (s) rows = rows.filter(x => x.name.toLowerCase().includes(s) || (x.description || "").toLowerCase().includes(s));
  res.json(rows);
}));
app.get("/api/products/:id", wrap(async (req, res) => {
  const [p] = await q(`SELECT ${PUB} FROM products WHERE id=$1 AND active=1`, [Number(req.params.id) || 0]);
  p ? res.json(p) : res.status(404).json({ error: "Product not found" });
}));

app.post("/api/orders", wrap(async (req, res) => {
  const { customer_name, phone, address, governorate, items } = req.body;
  if (!customer_name || !phone || !address || !GOV.includes(governorate) || !Array.isArray(items) || !items.length)
    return res.status(400).json({ error: "Please complete your information." });
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    let total = 0; const lines = [];
    for (const item of items) {
      const qty = Math.max(1, Math.min(99, Math.floor(Number(item.qty)) || 1));
      const { rows: [p] } = await c.query("UPDATE products SET stock=stock-$1 WHERE id=$2 AND active=1 AND stock>=$1 RETURNING *", [qty, Number(item.id) || 0]);
      if (!p) { await c.query("ROLLBACK"); return res.status(400).json({ error: "A product is unavailable or out of stock." }); }
      if (p.dlgros_sku && qty > 9) { await c.query("ROLLBACK"); return res.status(400).json({ error: `Maximum 9 units per order for ${p.name}.` }); }
      total += p.price * qty; lines.push({ p, qty });
    }
    total += FEE;
    const { rows: [o] } = await c.query("INSERT INTO orders(user_id,customer_name,phone,address,governorate,total,delivery_fee) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      [me(req)?.id || null, customer_name, phone, address, governorate, total, FEE]);
    for (const x of lines)
      await c.query("INSERT INTO order_items(order_id,product_id,name,price,quantity,sku) VALUES($1,$2,$3,$4,$5,$6)", [o.id, x.p.id, x.p.name, x.p.price, x.qty, x.p.dlgros_sku || ""]);
    await c.query("COMMIT");
    const text = [`Nouvelle commande #${o.id}`, `Nom: ${customer_name}`, `Tel: ${phone}`, `Gouvernorat: ${governorate}`, `Adresse: ${address}`, "",
      ...lines.map(x => `- ${x.p.name} x${x.qty} = ${(x.p.price * x.qty).toFixed(2)} DT`), `Livraison: ${FEE.toFixed(2)} DT`, "", `Total: ${total.toFixed(2)} DT`].join("\n");
    res.json({ ok: true, orderId: o.id, total, whatsapp: "https://wa.me/" + (process.env.WHATSAPP_NUMBER || "21655537759") + "?text=" + encodeURIComponent(text) });
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; }
  finally { c.release(); }
}));

app.put("/api/admin/account", admin, wrap(async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase(), password = String(req.body.password || "");
  const [u] = await q("SELECT * FROM users WHERE id=$1", [me(req).id]);
  if (!bcrypt.compareSync(String(req.body.current || ""), u.password)) return res.status(400).json({ error: "Current password is wrong." });
  if (!email.includes("@")) return res.status(400).json({ error: "Invalid email." });
  if (password && password.length < 8) return res.status(400).json({ error: "New password needs 8+ characters." });
  if ((await q("SELECT 1 FROM users WHERE email=$1 AND id<>$2", [email, u.id])).length) return res.status(400).json({ error: "Email already used." });
  await q("UPDATE users SET email=$1,password=$2 WHERE id=$3", [email, password ? bcrypt.hashSync(password, 10) : u.password, u.id]);
  req.session.user = { ...me(req), email }; res.json({ ok: true });
}));
app.get("/api/admin/stats", admin, wrap(async (req, res) => {
  const [s] = await q(`SELECT (SELECT COUNT(*) FROM products)::int AS products, (SELECT COUNT(*) FROM orders)::int AS orders,
    (SELECT COALESCE(SUM(total),0) FROM orders WHERE status<>'cancelled') AS revenue, (SELECT COUNT(*) FROM users WHERE role='customer')::int AS customers`);
  res.json(s);
}));
app.get("/api/admin/products", admin, wrap(async (req, res) => res.json(await q("SELECT * FROM products ORDER BY id DESC"))));

// New photos arrive as data URLs: store each one apart and keep only its address on the product.
async function storeImages(value) {
  if (!value) return "";
  const list = String(value).startsWith("[") ? JSON.parse(value) : [value];
  const out = [];
  for (const src of list) {
    if (!src.startsWith("data:image/")) { out.push(src); continue; }
    const [row] = await q("INSERT INTO images(data) VALUES($1) RETURNING id", [src.split(",")[1]]);
    out.push("/api/img/" + row.id);
  }
  return JSON.stringify(out);
}
async function saveProduct(req, res) {
  const b = req.body;
  if (!b.name || !b.category || !(Number(b.price) >= 0)) return res.status(400).json({ error: "Invalid product" });
  const v = [b.name, b.category, Number(b.price), Number(b.old_price) || 0, b.emoji || "🛍️", await storeImages(b.image), b.description || "", Math.floor(Number(b.stock)) || 0, b.active === false ? 0 : 1];
  if (req.params.id) await q("UPDATE products SET name=$1,category=$2,price=$3,old_price=$4,emoji=$5,image=$6,description=$7,stock=$8,active=$9 WHERE id=$10", [...v, Number(req.params.id)]);
  else await q("INSERT INTO products(name,category,price,old_price,emoji,image,description,stock,active) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)", v);
  res.json({ ok: true });
}
app.post("/api/admin/products", admin, wrap(saveProduct));
app.put("/api/admin/products/:id", admin, wrap(saveProduct));
app.delete("/api/admin/products/:id", admin, wrap(async (req, res) => { await q("DELETE FROM products WHERE id=$1", [Number(req.params.id)]); res.json({ ok: true }); }));

app.get("/api/admin/orders", admin, wrap(async (req, res) => {
  const orders = await q("SELECT * FROM orders ORDER BY id DESC"), items = await q("SELECT * FROM order_items ORDER BY id");
  res.json(orders.map(o => ({ ...o, items: items.filter(i => i.order_id === o.id) })));
}));
app.put("/api/admin/orders/:id", admin, wrap(async (req, res) => {
  if (!["pending", "confirmed", "processing", "shipped", "delivered", "cancelled"].includes(req.body.status)) return res.status(400).json({ error: "Invalid status" });
  await q("UPDATE orders SET status=$1 WHERE id=$2", [req.body.status, Number(req.params.id)]);
  res.json({ ok: true });
}));


// ---- DLGros dropshipping ----
const DL = "https://dlgros.com/api/v1";
async function dl(path, opt = {}) {
  const r = await fetch(DL + path, { ...opt, headers: { Authorization: "Bearer " + process.env.DLGROS_API_KEY, "Content-Type": "application/json", Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok && d.success !== false, d };
}
const noKey = (req, res, next) => process.env.DLGROS_API_KEY ? next() : res.status(400).json({ error: "DLGROS_API_KEY is missing on Netlify." });
const dlError = d => [d.error_code || d.code, d.message || d.error].filter(Boolean).join(": ") || "Rejected by DLGros";

const absUrl = u => { if (typeof u !== "string" || !u.trim()) return ""; u = u.trim(); if (u.startsWith("//")) u = "https:" + u; else if (u.startsWith("/")) u = "https://dlgros.com" + u; else if (!/^https?:/.test(u)) u = "https://dlgros.com/" + u; return u.replace(/^http:/, "https:"); };

app.post("/api/admin/dlgros/import", admin, noKey, wrap(async (req, res) => {
  const { ok, d } = await dl("/dropshipping/products?only_selected=1");
  if (!ok) return res.status(400).json({ error: dlError(d) });
  let added = 0, updated = 0, hidden = 0, noimage = 0;
  for (const p of d.products || []) {
    const raw = [p.image_url, p.image, p.main_image, p.thumbnail, ...(Array.isArray(p.gallery) ? p.gallery : []), ...(Array.isArray(p.images) ? p.images : [])].map(x => absUrl(typeof x === "string" ? x : x?.url)).filter(Boolean);
    const imgs = raw.length ? JSON.stringify([...new Set(raw)].slice(0, 4).map(x => "/api/dlimg?u=" + encodeURIComponent(x))) : "";
    if (!raw.length) noimage++;
    const stock = Math.max(0, Math.floor(Number(p.available_stock)) || 0), cost = Number(p.wholesale_price) || 0, rec = Number(p.recommended_price) || 0;
    if (!p.sku || !p.name) continue;
    const r = await q("UPDATE products SET stock=$1,cost=$2,image=CASE WHEN $4::text<>'' AND (COALESCE(image,'') IN ('','[]') OR image LIKE '%dlgros.com%') THEN $4::text ELSE image END WHERE dlgros_sku=$3 RETURNING id", [stock, cost, p.sku, imgs]);
    if (r.length) { updated++; continue; }
    await q("INSERT INTO products(name,category,price,old_price,image,description,stock,dlgros_sku,cost,active) VALUES($1,'home',$2,0,$3,$4,$5,$6,$7,$8)",
      [p.name, rec > 0 ? rec : Math.ceil(cost * 1.6), imgs, p.description || "", stock, p.sku, cost, rec > 0 ? 1 : 0]);
    added++; if (!(rec > 0)) hidden++;
  }
  res.json({ added, updated, hidden, noimage });
}));

app.post("/api/admin/orders/:id/dlgros", admin, noKey, wrap(async (req, res) => {
  const [o] = await q("SELECT * FROM orders WHERE id=$1", [Number(req.params.id)]);
  if (!o) return res.status(404).json({ error: "Order not found" });
  const items = await q("SELECT * FROM order_items WHERE order_id=$1 AND COALESCE(sku,'')<>'' AND dlgros_ref IS NULL", [o.id]);
  if (!items.length) return res.status(400).json({ error: "Nothing left to send to DLGros for this order." });
  const [first] = await q("SELECT id FROM order_items WHERE order_id=$1 AND COALESCE(sku,'')<>'' ORDER BY id LIMIT 1", [o.id]);
  const feeId = first?.id;
  const results = await Promise.all(items.map(async i => {
    try {
      const { ok, d } = await dl("/dropshipping/orders", { method: "POST", body: JSON.stringify({
        external_order_id: `TS-${o.id}-${i.id}`, customer_name: o.customer_name, customer_phone: o.phone.replace(/\D/g, "").replace(/^216(?=\d{8}$)/, ""),
        governorate: o.governorate, delivery_address: o.address, sku: i.sku, quantity: i.quantity,
        cod_amount: Number((i.price * i.quantity + (i.id === feeId ? (o.delivery_fee || 0) : 0)).toFixed(3)), allow_open_package: true }) });
      if (!ok) return { name: i.name, ok: false, error: dlError(d) };
      await q("UPDATE order_items SET dlgros_ref=$1,tracking=$2,dlgros_status=$3 WHERE id=$4", [d.order_reference, d.tracking_number, d.status, i.id]);
      return { name: i.name, ok: true, tracking: d.tracking_number };
    } catch (e) { return { name: i.name, ok: false, error: "No answer from DLGros. Check your DLGros account before retrying." }; }
  }));
  if (results.every(r => r.ok)) await q("UPDATE orders SET status='confirmed' WHERE id=$1 AND status='pending'", [o.id]);
  res.json({ results });
}));

app.post("/api/admin/orders/:id/dlgros-status", admin, noKey, wrap(async (req, res) => {
  const items = await q("SELECT * FROM order_items WHERE order_id=$1 AND dlgros_ref IS NOT NULL", [Number(req.params.id)]);
  await Promise.all(items.map(async i => {
    const { ok, d } = await dl("/dropshipping/orders/" + encodeURIComponent(i.dlgros_ref)).catch(() => ({ ok: false }));
    if (ok) await q("UPDATE order_items SET dlgros_status=$1,tracking=COALESCE($2,tracking) WHERE id=$3", [d.status_label || d.status, d.tracking_number, i.id]);
  }));
  res.json({ ok: true });
}));

app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: me(req)?.role === "admin" ? "Server error: " + (err.name === "TimeoutError" ? "DLGros did not answer in time, try again." : err.message) : "Server error." }); });

module.exports.handler = serverless(app, { binary: ["image/*"] });
