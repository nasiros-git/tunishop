const express = require("express");
const cookieSession = require("cookie-session");
const serverless = require("serverless-http");
const bcrypt = require("bcryptjs");
const { Pool } = require("pg");

const { DATABASE_URL, SESSION_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
const pool = new Pool({ connectionString: DATABASE_URL, max: 1 });
pool.on("error", e => console.error(e));
const q = async (text, params) => (await pool.query(text, params)).rows;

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

app.use(cookieSession({ name: "ts", keys: [SESSION_SECRET || "missing"], httpOnly: true, sameSite: "lax", maxAge: 7 * 24 * 3600 * 1000 }));
const me = req => req.session.user || null;
const admin = (req, res, next) => me(req)?.role === "admin" ? next() : res.status(403).json({ error: "Admin only" });
const safe = u => ({ id: u.id, name: u.name, email: u.email, role: u.role });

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
  let rows = await q("SELECT * FROM products WHERE active=1 ORDER BY id DESC");
  if (cat !== "all") rows = rows.filter(x => x.category === cat);
  if (s) rows = rows.filter(x => x.name.toLowerCase().includes(s) || (x.description || "").toLowerCase().includes(s));
  res.json(rows);
}));
app.get("/api/products/:id", wrap(async (req, res) => {
  const [p] = await q("SELECT * FROM products WHERE id=$1 AND active=1", [Number(req.params.id) || 0]);
  p ? res.json(p) : res.status(404).json({ error: "Product not found" });
}));

app.post("/api/orders", wrap(async (req, res) => {
  const { customer_name, phone, address, items } = req.body;
  if (!customer_name || !phone || !address || !Array.isArray(items) || !items.length)
    return res.status(400).json({ error: "Please complete your information." });
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    let total = 0; const lines = [];
    for (const item of items) {
      const qty = Math.max(1, Math.min(99, Math.floor(Number(item.qty)) || 1));
      const { rows: [p] } = await c.query("UPDATE products SET stock=stock-$1 WHERE id=$2 AND active=1 AND stock>=$1 RETURNING *", [qty, Number(item.id) || 0]);
      if (!p) { await c.query("ROLLBACK"); return res.status(400).json({ error: "A product is unavailable or out of stock." }); }
      total += p.price * qty; lines.push({ p, qty });
    }
    const { rows: [o] } = await c.query("INSERT INTO orders(user_id,customer_name,phone,address,total) VALUES($1,$2,$3,$4,$5) RETURNING id",
      [me(req)?.id || null, customer_name, phone, address, total]);
    for (const x of lines)
      await c.query("INSERT INTO order_items(order_id,product_id,name,price,quantity) VALUES($1,$2,$3,$4,$5)", [o.id, x.p.id, x.p.name, x.p.price, x.qty]);
    await c.query("COMMIT");
    const text = [`Nouvelle commande #${o.id}`, `Nom: ${customer_name}`, `Tel: ${phone}`, `Adresse: ${address}`, "",
      ...lines.map(x => `- ${x.p.name} x${x.qty} = ${(x.p.price * x.qty).toFixed(2)} DT`), "", `Total: ${total.toFixed(2)} DT`].join("\n");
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

app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: "Server error. Check the Netlify function logs." }); });

module.exports.handler = serverless(app, { binary: ["image/*"] });
