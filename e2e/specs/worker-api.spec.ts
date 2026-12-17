// Live-path backend: Cloudflare Worker + D1.
// test.fail() marks a confirmed bug: the test describes correct behaviour and is
// expected to fail today. Once fixed, Playwright reports it, and you delete the line.
import { test, expect, APIRequestContext } from '@playwright/test';
import { query } from '../d1.mjs';

const ID = 'sqd-hd-blk-350';
const stock = () => query(`SELECT inventory_count AS n FROM products WHERE id='${ID}'`)[0].n as number;
const orderCount = () => query('SELECT COUNT(*) AS n FROM orders')[0].n as number;
const order = (request: APIRequestContext, over: Record<string, unknown> = {}) =>
  request.post('/api/orders/checkout', { data: {
    customerEmail: 'qa@example.test', customerName: 'QA Buyer',
    shippingAddress: { line1: '1 Test Street', city: 'Sialkot', phone: '03000000000' },
    items: [{ productId: ID, name: 'Squad Black Hoodie', quantity: 1, price: 2800 }],
    totalAmount: 2800, paymentMethod: 'cod', ...over,
  } });

// Order tests use up stock; restore it so later suites can still buy this product.
test.afterAll(() => { query(`UPDATE products SET inventory_count=50 WHERE id='${ID}'`); });

test('health check', async ({ request }) => {
  expect((await (await request.get('/api/health')).json()).status).toBe('ok');
});

test('catalog returns well-formed published products', async ({ request }) => {
  const list = await (await request.get('/api/products')).json();
  expect(list).toHaveLength(query('SELECT COUNT(*) AS n FROM products WHERE is_published=1')[0].n);
  for (const p of list) {
    expect(p.price).toBeGreaterThan(0);
    expect(p.name && p.image && p.sizes.length).toBeTruthy();
    expect(p.isPublished).toBe(true);
  }
});

test('COD order is stored with its items, event and stock change', async ({ request }) => {
  const before = stock();
  const res = await order(request);
  expect(res.status()).toBe(201);
  const { orderId } = await res.json();
  expect(query(`SELECT status, payment_method, total_amount FROM orders WHERE id='${orderId}'`)[0])
    .toEqual({ status: 'pending', payment_method: 'cod', total_amount: 2800 });
  expect(query(`SELECT quantity FROM order_items WHERE order_id='${orderId}'`)).toEqual([{ quantity: 1 }]);
  expect(query(`SELECT event_status FROM order_events WHERE order_id='${orderId}'`)).toEqual([{ event_status: 'order_placed' }]);
  expect(stock()).toBe(before - 1);
});

test('empty cart is rejected', async ({ request }) => {
  expect((await order(request, { items: [] })).status()).toBe(400);
});

test('SQL in input is stored as text, not executed', async ({ request }) => {
  const name = "x'); DROP TABLE orders;--";
  const { orderId } = await (await order(request, { customerName: name })).json();
  expect(query(`SELECT customer_name FROM orders WHERE id='${orderId}'`)[0].customer_name).toBe(name);
});

test('server must compute the total, not trust the browser', async ({ request }) => {
  const res = await order(request, { totalAmount: 1, items: [{ productId: ID, quantity: 1, price: 1 }] });
  const { orderId } = await res.json();
  expect(query(`SELECT total_amount FROM orders WHERE id='${orderId}'`)[0].total_amount).toBe(2800);
});

for (const quantity of [-5, 1.5]) {
  test(`quantity ${quantity} must be rejected`, async ({ request }) => {
    expect((await order(request, { items: [{ productId: ID, quantity, price: 2800 }] })).status()).toBe(400);
  });
}

test('cannot order more than is in stock', async ({ request }) => {
  const res = await order(request, { items: [{ productId: ID, quantity: stock() + 1, price: 2800 }] });
  expect(res.status()).toBeGreaterThanOrEqual(400);
});

test('a failed order must leave nothing behind', async ({ request }) => {
  const before = orderCount();
  await order(request, { items: [{ productId: 'does-not-exist', quantity: 1, price: 1 }] });
  expect(orderCount()).toBe(before);
});

test('COD order needs a name and delivery address', async ({ request }) => {
  expect((await order(request, { customerName: '', customerEmail: '', shippingAddress: {} })).status()).toBe(400);
});

test('draft products must not be public', async ({ request }) => {
  query(`UPDATE products SET is_published=0 WHERE id='sqd-tr-mrnst-350'`);
  try {
    expect((await request.get('/api/products/preview')).status()).toBe(401);
    const list = await (await request.get('/api/products')).json();
    expect(list.map((p: any) => p.id)).not.toContain('sqd-tr-mrnst-350');
  } finally {
    query(`UPDATE products SET is_published=1 WHERE id='sqd-tr-mrnst-350'`);
  }
});

// ---- Accounts, one-time codes and admin routes ----
const EMAIL = 'buyer@example.test';
const PASSWORD = 'Test-pass-1';
const otpOf = (email: string) => query(`SELECT otp_code AS c FROM users WHERE email='${email}'`)[0].c as string;

test.beforeEach(() => { query('DELETE FROM rate_limits'); });

async function register(request: APIRequestContext, email = EMAIL) {
  return request.post('/api/auth/register', { data: { email, password: PASSWORD, first_name: 'QA' } });
}
async function login(request: APIRequestContext, email = EMAIL, password = PASSWORD) {
  return request.post('/api/auth/login', { form: { username: email, password } });
}
async function signIn(request: APIRequestContext, email = EMAIL) {
  await register(request, email);
  await login(request, email);
  const res = await request.post('/api/auth/verify-otp', { data: { email, otp_code: otpOf(email) } });
  return { Authorization: `Bearer ${(await res.json()).access_token}` };
}
const adminHeaders = async (request: APIRequestContext) => {
  const email = 'qa-admin@example.test';
  const headers = await signIn(request, email);
  query(`UPDATE users SET account_type='internal_admin' WHERE email='${email}'`);
  return headers;
};

test.describe('accounts', () => {
  test.afterEach(() => {
    const mine = "SELECT id FROM orders WHERE id LIKE 'qa-%' OR user_id IN (SELECT id FROM users WHERE email LIKE '%@example.test')";
    for (const table of ['order_events', 'order_items']) query(`DELETE FROM ${table} WHERE order_id IN (${mine})`);
    query(`DELETE FROM orders WHERE id IN (${mine})`);
    query("DELETE FROM users WHERE email LIKE '%@example.test'");
  });

  test('register stores a hash, never the password, and always a customer', async ({ request }) => {
    const res = await request.post('/api/auth/register', { data: { email: EMAIL, password: PASSWORD, first_name: 'QA', account_type: 'internal_admin' } });
    expect((await res.json()).account_type).toBe('customer');
    const row = query(`SELECT password_hash, account_type FROM users WHERE email='${EMAIL}'`)[0];
    expect(row.password_hash).toMatch(/^pbkdf2\$/);
    expect(row.password_hash).not.toContain(PASSWORD);
    expect(row.account_type).toBe('customer');
  });

  test('duplicate email and weak password are rejected', async ({ request }) => {
    await register(request);
    expect((await register(request)).status()).toBe(400);
    expect((await request.post('/api/auth/register', { data: { email: 'b@example.test', password: 'short', first_name: 'B' } })).status()).toBe(400);
  });

  test('wrong password is 401 and no code is issued', async ({ request }) => {
    await register(request);
    expect((await login(request, EMAIL, 'nope')).status()).toBe(401);
    expect((await login(request, 'nobody@example.test')).status()).toBe(401);
    expect(query(`SELECT COUNT(*) AS n FROM users WHERE email='${EMAIL}' AND otp_code IS NOT NULL`)[0].n).toBe(0);
  });

  test('the code works once', async ({ request }) => {
    await register(request);
    await login(request);
    const data = { email: EMAIL, otp_code: otpOf(EMAIL) };
    expect((await request.post('/api/auth/verify-otp', { data })).status()).toBe(200);
    expect((await request.post('/api/auth/verify-otp', { data })).status()).toBe(400);
  });

  test('an expired code is rejected', async ({ request }) => {
    await register(request);
    await login(request);
    const data = { email: EMAIL, otp_code: otpOf(EMAIL) };
    query(`UPDATE users SET otp_expires_at='2000-01-01T00:00:00.000Z' WHERE email='${EMAIL}'`);
    expect((await request.post('/api/auth/verify-otp', { data })).status()).toBe(400);
  });

  test('guessing the code is blocked: the code dies after 5 misses', async ({ request }) => {
    await register(request);
    await login(request);
    const real = otpOf(EMAIL);
    const wrong = real === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i++) {
      expect((await request.post('/api/auth/verify-otp', { data: { email: EMAIL, otp_code: wrong } })).status()).toBe(400);
    }
    expect((await request.post('/api/auth/verify-otp', { data: { email: EMAIL, otp_code: real } })).status()).toBe(400);
  });

  test('login and code checks are rate limited per IP', async ({ request }) => {
    await register(request);
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await login(request, EMAIL, 'nope')).status());
    expect(codes).toContain(429);
  });

  test('/me needs a token and returns the signed-in user', async ({ request }) => {
    expect((await request.get('/api/auth/me')).status()).toBe(401);
    expect((await request.get('/api/auth/me', { headers: { Authorization: 'Bearer garbage' } })).status()).toBe(401);
    const headers = await signIn(request);
    expect((await (await request.get('/api/auth/me', { headers })).json()).email).toBe(EMAIL);
  });

  test('customers only see their own orders', async ({ request }) => {
    const a = await signIn(request, 'a@example.test');
    const b = await signIn(request, 'b@example.test');
    const res = await request.post('/api/orders/checkout', { headers: a, data: {
      customerName: 'A', shippingAddress: { line1: '1 St', phone: '0300' }, paymentMethod: 'cod',
      items: [{ productId: ID, quantity: 1 }] } });
    const { orderId } = await res.json();
    expect((await (await request.get('/api/orders/me', { headers: a })).json()).map((o: any) => o.id)).toEqual([orderId]);
    expect(await (await request.get('/api/orders/me', { headers: b })).json()).toEqual([]);
  });

  test('admin routes are closed to visitors and customers', async ({ request }) => {
    const customer = await signIn(request);
    for (const [method, path] of [
      ['get', '/api/orders'], ['get', '/api/admin/products'], ['post', '/api/admin/publish-catalog'],
      ['post', '/api/admin/products/upload'], ['put', '/api/orders/x/status?status=paid'],
      ['get', '/api/admin/sales/weekly'], ['get', '/api/admin/sales/monthly'], ['get', '/api/products/preview'],
    ] as const) {
      expect((await request[method](path)).status(), `${path} anonymous`).toBe(401);
      expect((await request[method](path, { headers: customer })).status(), `${path} customer`).toBe(403);
    }
  });

  test('admin: status changes are validated, missing orders are 404, cancelling restores stock', async ({ request }) => {
    const admin = await adminHeaders(request);
    const placed = await request.post('/api/orders/checkout', { data: {
      customerName: 'Q', shippingAddress: { line1: '1 St', phone: '0300' }, paymentMethod: 'cod',
      items: [{ productId: ID, quantity: 2 }] } });
    const { orderId } = await placed.json();
    const before = stock();
    expect((await request.put(`/api/orders/${orderId}/status?status=banana`, { headers: admin })).status()).toBe(400);
    expect((await request.put('/api/orders/nope/status?status=paid', { headers: admin })).status()).toBe(404);
    expect((await request.put(`/api/orders/${orderId}/status?status=cancelled`, { headers: admin })).status()).toBe(200);
    expect(stock()).toBe(before + 2);
    expect((await request.put(`/api/orders/${orderId}/status?status=paid`, { headers: admin })).status()).toBe(400);
    const listed = await (await request.get('/api/orders', { headers: admin })).json();
    expect(listed.find((o: any) => o.id === orderId)).toMatchObject({ status: 'cancelled', items: [{ quantity: 2 }] });
  });

  test('admin: sales reports ignore cancelled orders; drafts upload then publish', async ({ request }) => {
    const admin = await adminHeaders(request);
    const weeklyTotal = async () => (await (await request.get('/api/admin/sales/weekly', { headers: admin })).json())
      .reduce((sum: number, r: any) => sum + r.total, 0);
    const baseline = await weeklyTotal();
    query(`INSERT INTO orders (id, customer_email, customer_name, shipping_address_json, total_amount, status, payment_method)
           VALUES ('qa-live','x@example.test','X','{}',1000,'paid','cod'), ('qa-void','x@example.test','X','{}',500,'cancelled','cod')`);
    expect(await weeklyTotal()).toBe(baseline + 1000);
    expect((await request.get('/api/admin/sales/monthly', { headers: admin })).status()).toBe(200);

    const draft = { id: 'qa-draft', sku: 'QA-DRAFT', name: 'QA Draft', price: 1234, image: '/x.jpg', category: 'Hoodies' };
    try {
      const up = await request.post('/api/admin/products/upload', { headers: admin, data: [draft] });
      expect((await up.json()).created).toBe(1);
      const ids = async () => (await (await request.get('/api/products')).json()).map((p: any) => p.id);
      expect(await ids()).not.toContain('qa-draft');
      expect((await (await request.get('/api/products/preview', { headers: admin })).json()).map((p: any) => p.id)).toContain('qa-draft');
      await request.post('/api/admin/publish-catalog', { headers: admin });
      expect(await ids()).toContain('qa-draft');
    } finally {
      query("DELETE FROM products WHERE id='qa-draft'");
    }
  });
});
