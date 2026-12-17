import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import { cors } from 'hono/cors';
import { sign, verify } from 'hono/jwt';
import { DUMMY_HASH, hashPassword, randomOtp, safeEqual, verifyPassword } from './security';

type Bindings = {
  DB: D1Database;
  JWT_SECRET?: string; // secret: signs login tokens
  RESEND_API_KEY?: string; // secret: sends one-time codes
  ENVIRONMENT?: string;
};

type UserRow = {
  id: string;
  email: string;
  password_hash: string;
  account_type: string;
  first_name: string | null;
  company_name: string | null;
  otp_code: string | null;
  otp_expires_at: string | null;
  otp_attempts: number;
};

type Env = { Bindings: Bindings; Variables: { user: UserRow } };

const app = new Hono<Env>();

// Enable CORS for frontend SPA
app.use('*', cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
}));

const TOKEN_TTL_SECONDS = 60 * 60 * 24;
const OTP_TTL_MS = 10 * 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;
const ORDER_STATUSES = ['pending', 'paid', 'processing', 'shipped', 'delivered', 'cancelled'];

const userResponse = (u: UserRow) => ({
  id: u.id,
  email: u.email,
  first_name: u.first_name ?? '',
  account_type: u.account_type,
  company_name: u.company_name,
});

// Returns false once `key` has been used more than `limit` times in the current window.
async function allow(c: Context<Env>, name: string, limit: number, windowSeconds: number): Promise<boolean> {
  const ip = c.req.header('CF-Connecting-IP') || 'local';
  const bucket = Math.floor(Date.now() / 1000 / windowSeconds);
  const row = await c.env.DB.prepare(
    `INSERT INTO rate_limits (key, bucket, count) VALUES (?, ?, 1)
     ON CONFLICT(key) DO UPDATE SET count = CASE WHEN bucket = excluded.bucket THEN count + 1 ELSE 1 END, bucket = excluded.bucket
     RETURNING count`
  ).bind(`${name}:${ip}`, bucket).first<{ count: number }>();
  return (row?.count ?? 1) <= limit;
}

async function userFromToken(c: Context<Env>): Promise<UserRow | null> {
  const header = c.req.header('Authorization');
  const secret = c.env.JWT_SECRET;
  if (!header?.startsWith('Bearer ') || !secret) return null;
  try {
    const payload = await verify(header.slice(7), secret, 'HS256');
    if (typeof payload.sub !== 'string') return null;
    return await c.env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(payload.sub).first<UserRow>();
  } catch {
    return null;
  }
}

const requireUser = async (c: Context<Env>, next: Next) => {
  const user = await userFromToken(c);
  if (!user) return c.json({ detail: 'Could not validate credentials' }, 401);
  c.set('user', user);
  await next();
};

const requireAdmin = async (c: Context<Env>, next: Next) => {
  const user = await userFromToken(c);
  if (!user) return c.json({ detail: 'Could not validate credentials' }, 401);
  if (user.account_type !== 'internal_admin') return c.json({ detail: 'Not enough permissions' }, 403);
  c.set('user', user);
  await next();
};

async function sendOtp(env: Bindings, email: string, otp: string) {
  if (env.RESEND_API_KEY) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: 'SquadWear Support <support@squadattire.com>',
          to: email,
          subject: 'Your SquadWear Login OTP',
          html: `<p>Your login code is: <strong>${otp}</strong></p><p>This code expires in 10 minutes.</p>`,
        }),
      });
      if (!res.ok) console.error(`Resend rejected OTP email: ${res.status}`);
    } catch (err) {
      console.error('Failed to send OTP email', err);
    }
  } else if (env.ENVIRONMENT !== 'production') {
    console.log(`OTP FOR ${email}: ${otp}`);
  }
}

const orderDate = (createdAt: string) => `${createdAt.replace(' ', 'T')}Z`;

// Health Check
app.get('/api/health', (c) => {
  return c.json({ status: 'ok', engine: 'Cloudflare Workers + D1', timestamp: new Date().toISOString() });
});

// GET /api/products — Fetch published products from D1 Database
app.get('/api/products', async (c) => {
  try {
    const { results } = await c.env.DB.prepare(
      "SELECT * FROM products WHERE is_published = 1 ORDER BY display_order ASC, name ASC"
    ).all();

    const formatted = (results || []).map((p: any) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      subtitle: p.subtitle,
      price: Number(p.price),
      originalPrice: p.original_price ? Number(p.original_price) : null,
      image: p.image,
      hoverImage: p.hover_image,
      badge: p.badge,
      soldOut: (p.inventory_count || 0) <= 0,
      description: p.description,
      sizes: p.sizes_json ? JSON.parse(p.sizes_json) : ["S", "M", "L", "XL"],
      colors: p.colors_json ? JSON.parse(p.colors_json) : [],
      category: p.category,
      isPublished: Boolean(p.is_published),
    }));

    // The catalog changes rarely, so let browsers reuse it briefly instead of re-querying D1 on every page view.
    c.header('Cache-Control', 'public, max-age=30, stale-while-revalidate=120');
    return c.json(formatted);
  } catch (err: any) {
    return c.json({ error: 'Failed to fetch products', details: err.message }, 500);
  }
});

// GET /api/products/preview — Fetch all products (including draft products)
app.get('/api/products/preview', requireAdmin, async (c) => {
  try {
    const { results } = await c.env.DB.prepare(
      "SELECT * FROM products ORDER BY display_order ASC, name ASC"
    ).all();

    const formatted = (results || []).map((p: any) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      subtitle: p.subtitle,
      price: Number(p.price),
      originalPrice: p.original_price ? Number(p.original_price) : null,
      image: p.image,
      hoverImage: p.hover_image,
      badge: p.badge,
      soldOut: (p.inventory_count || 0) <= 0,
      description: p.description,
      sizes: p.sizes_json ? JSON.parse(p.sizes_json) : ["S", "M", "L", "XL"],
      colors: p.colors_json ? JSON.parse(p.colors_json) : [],
      category: p.category,
      isPublished: Boolean(p.is_published),
    }));

    return c.json(formatted);
  } catch (err: any) {
    return c.json({ error: 'Failed to fetch products preview', details: err.message }, 500);
  }
});

// POST /api/orders/checkout — Create new order in D1 DB
// Prices, names and totals come from the products table, never from the browser.
app.post('/api/orders/checkout', async (c) => {
  try {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ error: 'Invalid request body' }, 400);
    }
    const { customerEmail, customerName, shippingAddress, items, paymentMethod = 'cod' } = body as any;

    if (!Array.isArray(items) || !items.length) {
      return c.json({ error: 'Cart is empty' }, 400);
    }
    const name = typeof customerName === 'string' ? customerName.trim() : '';
    const addr = shippingAddress && typeof shippingAddress === 'object' ? shippingAddress : {};
    const line1 = typeof addr.line1 === 'string' ? addr.line1.trim() : '';
    const phone = typeof addr.phone === 'string' ? addr.phone.trim() : '';
    if (!name || !line1 || !phone) {
      return c.json({ error: 'Name, delivery address and phone are required' }, 400);
    }
    if (paymentMethod !== 'cod') {
      return c.json({ error: 'Only cash on delivery is supported' }, 400);
    }

    // Validate quantities and merge repeated products.
    const wanted = new Map<string, number>();
    for (const item of items) {
      const quantity = item?.quantity;
      if (typeof item?.productId !== 'string' || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
        return c.json({ error: 'Each item needs a productId and a whole quantity between 1 and 99' }, 400);
      }
      wanted.set(item.productId, (wanted.get(item.productId) || 0) + quantity);
    }

    // Look up every product, check it is on sale and in stock, and total from DB prices.
    const ids = [...wanted.keys()];
    const { results } = await c.env.DB.prepare(
      `SELECT id, name, price, inventory_count FROM products WHERE is_published = 1 AND id IN (${ids.map(() => '?').join(',')})`
    ).bind(...ids).all<{ id: string; name: string; price: number; inventory_count: number }>();
    const products = new Map((results || []).map((p) => [p.id, p]));

    let total = 0;
    for (const [id, quantity] of wanted) {
      const product = products.get(id);
      if (!product) return c.json({ error: `Unknown product: ${id}` }, 400);
      if (quantity > (product.inventory_count || 0)) {
        return c.json({ error: `Not enough stock for ${product.name}` }, 409);
      }
      total += product.price * quantity;
    }

    const signedIn = await userFromToken(c);
    const orderId = `order_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const db = c.env.DB;
    const statements = [
      db.prepare(
        `INSERT INTO orders (id, user_id, customer_email, customer_name, shipping_address_json, total_amount, status, payment_method)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`
      ).bind(orderId, signedIn?.id ?? null, (typeof customerEmail === 'string' && customerEmail.trim()) || 'guest@squadgear.com', name, JSON.stringify(addr), total, paymentMethod),
    ];
    for (const [id, quantity] of wanted) {
      const product = products.get(id)!;
      statements.push(
        db.prepare(
          `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price_at_purchase)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).bind(crypto.randomUUID(), orderId, id, product.name, quantity, product.price),
        db.prepare(
          `UPDATE products SET inventory_count = inventory_count - ? WHERE id = ? AND inventory_count >= ?`
        ).bind(quantity, id, quantity),
      );
    }
    statements.push(
      db.prepare(`INSERT INTO order_events (id, order_id, event_status, notes) VALUES (?, ?, 'order_placed', ?)`)
        .bind(crypto.randomUUID(), orderId, `Order placed successfully via ${paymentMethod}`),
    );
    // batch() runs as one transaction: either the whole order is stored or nothing is.
    await db.batch(statements);

    return c.json({ success: true, orderId, status: 'pending', total, message: 'Order created successfully' }, 201);
  } catch (err: any) {
    return c.json({ error: 'Failed to process checkout', details: err.message }, 500);
  }
});

// ---------------------------------------------------------------------------
// Auth: register, login (password) -> one-time code by email -> token
// ---------------------------------------------------------------------------
app.post('/api/auth/register', async (c) => {
  if (!(await allow(c, 'register', 10, 60))) return c.json({ detail: 'Too many attempts. Try again soon.' }, 429);
  const body: any = await c.req.json().catch(() => null);
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  const firstName = typeof body?.first_name === 'string' ? body.first_name.trim() : '';
  const companyName = typeof body?.company_name === 'string' && body.company_name.trim() ? body.company_name.trim() : null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return c.json({ detail: 'A valid email is required' }, 400);
  if (password.length < 8) return c.json({ detail: 'Password must be at least 8 characters' }, 400);
  if (!firstName) return c.json({ detail: 'First name is required' }, 400);

  if (await c.env.DB.prepare('SELECT 1 AS x FROM users WHERE email = ?').bind(email).first()) {
    return c.json({ detail: 'Email already registered' }, 400);
  }
  // account_type is never read from the request: sign-ups are always customers.
  const user = { id: crypto.randomUUID(), email, account_type: 'customer', first_name: firstName, company_name: companyName };
  await c.env.DB.prepare(
    `INSERT INTO users (id, email, password_hash, account_type, first_name, company_name) VALUES (?, ?, ?, 'customer', ?, ?)`
  ).bind(user.id, email, await hashPassword(password), firstName, companyName).run();
  return c.json(user);
});

app.post('/api/auth/login', async (c) => {
  if (!c.env.JWT_SECRET) return c.json({ detail: 'Login is not configured' }, 500);
  if (!(await allow(c, 'login', 10, 60))) return c.json({ detail: 'Too many attempts. Try again soon.' }, 429);
  const form = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
  const email = typeof form.username === 'string' ? form.username.trim().toLowerCase() : '';
  const password = typeof form.password === 'string' ? form.password : '';

  const user = await c.env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<UserRow>();
  const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) return c.json({ detail: 'Incorrect email or password' }, 401);

  const otp = randomOtp();
  await c.env.DB.prepare('UPDATE users SET otp_code = ?, otp_expires_at = ?, otp_attempts = 0 WHERE id = ?')
    .bind(otp, new Date(Date.now() + OTP_TTL_MS).toISOString(), user.id).run();
  await sendOtp(c.env, user.email, otp);
  return c.json({ require_otp: true, email: user.email });
});

app.post('/api/auth/verify-otp', async (c) => {
  const secret = c.env.JWT_SECRET;
  if (!secret) return c.json({ detail: 'Login is not configured' }, 500);
  if (!(await allow(c, 'verify-otp', 10, 60))) return c.json({ detail: 'Too many attempts. Try again soon.' }, 429);
  const body: any = await c.req.json().catch(() => null);
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const code = typeof body?.otp_code === 'string' ? body.otp_code : '';

  const user = await c.env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<UserRow>();
  if (!user || !user.otp_code) return c.json({ detail: 'Invalid OTP or user' }, 400);

  if (!safeEqual(user.otp_code, code)) {
    // Too many wrong guesses burns the code, so the user has to log in again.
    const burn = user.otp_attempts + 1 >= MAX_OTP_ATTEMPTS;
    await c.env.DB.prepare('UPDATE users SET otp_attempts = ?, otp_code = ?, otp_expires_at = ? WHERE id = ?')
      .bind(burn ? 0 : user.otp_attempts + 1, burn ? null : user.otp_code, burn ? null : user.otp_expires_at, user.id).run();
    return c.json({ detail: 'Incorrect OTP' }, 400);
  }
  if (!user.otp_expires_at || Date.now() > Date.parse(user.otp_expires_at)) {
    return c.json({ detail: 'OTP has expired' }, 400);
  }
  await c.env.DB.prepare('UPDATE users SET otp_code = NULL, otp_expires_at = NULL, otp_attempts = 0 WHERE id = ?').bind(user.id).run();

  const token = await sign({ sub: user.email, exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS }, secret, 'HS256');
  return c.json({ access_token: token, token_type: 'bearer' });
});

app.get('/api/auth/me', requireUser, (c) => c.json(userResponse(c.get('user'))));

app.put('/api/auth/me', requireUser, async (c) => {
  const body: any = await c.req.json().catch(() => null);
  const firstName = typeof body?.first_name === 'string' ? body.first_name.trim() : '';
  if (!firstName) return c.json({ detail: 'First name is required' }, 400);
  const company = typeof body?.company_name === 'string' && body.company_name.trim() ? body.company_name.trim() : null;
  const user = c.get('user');
  await c.env.DB.prepare('UPDATE users SET first_name = ?, company_name = ? WHERE id = ?').bind(firstName, company, user.id).run();
  return c.json(userResponse({ ...user, first_name: firstName, company_name: company }));
});

app.delete('/api/auth/me', requireUser, async (c) => {
  const user = c.get('user');
  const owned = `(SELECT id FROM orders WHERE user_id = ?)`;
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM order_events WHERE order_id IN ${owned}`).bind(user.id),
    c.env.DB.prepare(`DELETE FROM order_items WHERE order_id IN ${owned}`).bind(user.id),
    c.env.DB.prepare('DELETE FROM orders WHERE user_id = ?').bind(user.id),
    c.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id),
  ]);
  return c.json({ message: 'User deleted successfully' });
});

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------
async function loadOrders(db: D1Database, where: string, ...args: unknown[]) {
  const { results: orders } = await db.prepare(
    `SELECT id, customer_name, total_amount, status, created_at FROM orders ${where} ORDER BY created_at DESC LIMIT 500`
  ).bind(...args).all<any>();
  if (!orders?.length) return [];
  const { results: items } = await db.prepare(
    `SELECT id, order_id, product_name, quantity, price_at_purchase FROM order_items
     WHERE order_id IN (SELECT id FROM orders ${where} ORDER BY created_at DESC LIMIT 500)`
  ).bind(...args).all<any>();
  const byOrder = new Map<string, any[]>();
  for (const item of items || []) {
    const list = byOrder.get(item.order_id) || [];
    list.push({ id: item.id, productName: item.product_name, quantity: item.quantity, price: item.price_at_purchase });
    byOrder.set(item.order_id, list);
  }
  return orders.map((o) => ({
    id: o.id,
    customerName: o.customer_name,
    totalAmount: o.total_amount,
    status: o.status,
    date: orderDate(o.created_at),
    items: byOrder.get(o.id) || [],
  }));
}

app.get('/api/orders', requireAdmin, async (c) => c.json(await loadOrders(c.env.DB, '')));

app.get('/api/orders/me', requireUser, async (c) => {
  const orders = await loadOrders(c.env.DB, 'WHERE user_id = ?', c.get('user').id);
  return c.json(orders.map(({ customerName, ...rest }) => rest));
});

app.put('/api/orders/:id/status', requireAdmin, async (c) => {
  if (!(await allow(c, 'order-status', 60, 60))) return c.json({ detail: 'Too many requests' }, 429);
  const status = c.req.query('status') || '';
  if (!ORDER_STATUSES.includes(status)) {
    return c.json({ detail: `Invalid status. Use one of: ${ORDER_STATUSES.join(', ')}` }, 400);
  }
  const id = c.req.param('id');
  const order = await c.env.DB.prepare('SELECT status FROM orders WHERE id = ?').bind(id).first<{ status: string }>();
  if (!order) return c.json({ detail: 'Order not found' }, 404);
  if (order.status === 'cancelled' && status !== 'cancelled') {
    return c.json({ detail: 'A cancelled order cannot be reopened' }, 400);
  }
  const statements = [
    c.env.DB.prepare('UPDATE orders SET status = ? WHERE id = ?').bind(status, id),
    c.env.DB.prepare(`INSERT INTO order_events (id, order_id, event_status, notes) VALUES (?, ?, ?, ?)`)
      .bind(crypto.randomUUID(), id, status, `Status changed from ${order.status} to ${status}`),
  ];
  if (status === 'cancelled' && order.status !== 'cancelled') {
    // Put the reserved stock back.
    statements.push(c.env.DB.prepare(
      `UPDATE products SET inventory_count = inventory_count + COALESCE(
         (SELECT SUM(quantity) FROM order_items WHERE order_id = ? AND product_id = products.id), 0)
       WHERE id IN (SELECT product_id FROM order_items WHERE order_id = ?)`
    ).bind(id, id));
  }
  await c.env.DB.batch(statements);
  return c.json({ id, status });
});

// ---------------------------------------------------------------------------
// Admin: sales reports and catalog management
// ---------------------------------------------------------------------------
app.get('/api/admin/sales/weekly', requireAdmin, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT date(created_at) AS day, SUM(total_amount) AS total FROM orders
     WHERE status != 'cancelled' AND created_at >= datetime('now', '-7 days') GROUP BY day ORDER BY day`
  ).all<{ day: string; total: number }>();
  return c.json((results || []).map((r) => ({ date: r.day, total: r.total })));
});

app.get('/api/admin/sales/monthly', requireAdmin, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT strftime('%Y-%m-01', created_at) AS month, SUM(total_amount) AS total FROM orders
     WHERE status != 'cancelled' AND created_at >= datetime('now', '-365 days') GROUP BY month ORDER BY month`
  ).all<{ month: string; total: number }>();
  return c.json((results || []).map((r) => ({ month: r.month, total: r.total })));
});

const productJson = (p: any) => ({
  id: p.id, sku: p.sku, name: p.name, subtitle: p.subtitle, price: Number(p.price),
  originalPrice: p.original_price ? Number(p.original_price) : null,
  image: p.image, hoverImage: p.hover_image, badge: p.badge, soldOut: (p.inventory_count || 0) <= 0,
  description: p.description, sizes: p.sizes_json ? JSON.parse(p.sizes_json) : [],
  colors: p.colors_json ? JSON.parse(p.colors_json) : [], category: p.category, isPublished: Boolean(p.is_published),
});

app.get('/api/admin/products', requireAdmin, async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM products ORDER BY display_order ASC, name ASC').all();
  return c.json((results || []).map(productJson));
});

app.post('/api/admin/products/upload', requireAdmin, async (c) => {
  const list: any = await c.req.json().catch(() => null);
  if (!Array.isArray(list)) return c.json({ detail: 'Expected a list of products' }, 400);
  const publish = c.req.query('publish_immediately') === 'true' ? 1 : 0;
  let created = 0;
  let updated = 0;
  const statements: D1PreparedStatement[] = [];
  for (const p of list) {
    const id = p?.id || crypto.randomUUID();
    const sku = p?.sku || `SQD-${String(id).toUpperCase().slice(0, 8)}`;
    const price = Number(p?.price);
    if (typeof p?.name !== 'string' || !p.name || !p?.image || !(price > 0)) {
      return c.json({ detail: 'Each product needs a name, image and positive price' }, 400);
    }
    const existing = await c.env.DB.prepare('SELECT id FROM products WHERE id = ? OR sku = ?').bind(id, sku).first<{ id: string }>();
    const values = [
      p.name, p.subtitle ?? null, price, p.originalPrice ?? p.original_price ?? null, p.image, p.hoverImage ?? p.hover_image ?? null,
      p.badge ?? null, p.description ?? '', JSON.stringify(p.sizes ?? []), JSON.stringify(p.colors ?? []),
      p.category ?? 'General', Number.isInteger(p.inventoryCount ?? p.inventory_count) ? (p.inventoryCount ?? p.inventory_count) : 10, publish,
    ];
    if (existing) {
      updated++;
      statements.push(c.env.DB.prepare(
        `UPDATE products SET name=?, subtitle=?, price=?, original_price=?, image=?, hover_image=?, badge=?, description=?,
           sizes_json=?, colors_json=?, category=?, inventory_count=?, is_published=? WHERE id=?`
      ).bind(...values, existing.id));
    } else {
      created++;
      statements.push(c.env.DB.prepare(
        `INSERT INTO products (name, subtitle, price, original_price, image, hover_image, badge, description,
           sizes_json, colors_json, category, inventory_count, is_published, id, sku) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).bind(...values, id, sku));
    }
  }
  if (statements.length) await c.env.DB.batch(statements);
  return c.json({ status: 'success', created, updated, is_published: Boolean(publish) });
});

app.post('/api/admin/publish-catalog', requireAdmin, async (c) => {
  const res = await c.env.DB.prepare('UPDATE products SET is_published = 1 WHERE is_published = 0').run();
  return c.json({ status: 'success', published_count: res.meta.changes ?? 0 });
});

export default app;
