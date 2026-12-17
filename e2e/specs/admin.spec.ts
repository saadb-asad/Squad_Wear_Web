// Admin panel against the Worker + D1.
import { test, expect, Page } from '@playwright/test';
import { query } from '../d1.mjs';

const sql = (text: string) => text.replaceAll("'", "''");
const db = {
  otp: (email: string) => query(`SELECT otp_code FROM users WHERE email='${sql(email)}'`)[0].otp_code as string,
  status: (id: string) => query(`SELECT status FROM orders WHERE id='${sql(id)}'`)[0].status as string,
  order: (status: string) => {
    const id = `e2e-${Math.random().toString(36).slice(2, 10)}`;
    query(`INSERT INTO orders (id, customer_email, customer_name, shipping_address_json, total_amount, status, payment_method)
           VALUES ('${id}', 'buyer@example.test', 'QA Buyer', '{}', 2800, '${status}', 'cod')`);
    return id;
  },
};

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/portal/login');
  await page.getByLabel('Email Address').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page.getByLabel('6-Digit Code')).toBeVisible(); // the code is saved by now
  await page.getByLabel('6-Digit Code').fill(db.otp(email));
  await page.getByRole('button', { name: 'Verify Code' }).click();
}
// Created by start-worker.mjs with scripts/create-admin.mjs.
const ADMIN_PASSWORD = 'e2e-admin-password';
const asAdmin = (page: Page) => signIn(page, 'admin@squadattire.com', ADMIN_PASSWORD);

test('visitor is sent from /admin to login', async ({ page }) => {
  await page.goto('/admin');
  await expect(page).toHaveURL(/portal\/login/);
});

test('admin takes a paid order through processing to shipped', async ({ page }) => {
  const id = db.order('paid');
  await asAdmin(page);
  await expect(page).toHaveURL(/admin/);
  await page.getByRole('heading', { name: id }).click();
  await page.getByRole('button', { name: 'Mark as Processing' }).click();
  await page.getByRole('button', { name: 'Mark as Shipped' }).click();
  await expect.poll(() => db.status(id)).toBe('shipped');
});

test('admin can act on a pending cash-on-delivery order', async ({ page }) => {
  const id = db.order('pending');
  await asAdmin(page);
  await page.getByRole('heading', { name: id }).click();
  await expect(page.getByRole('button', { name: /confirm|processing|cancel/i }).first()).toBeVisible({ timeout: 3000 });
});

test('admin shows rupees, not dollars', async ({ page }) => {
  const id = db.order('paid');
  await asAdmin(page);
  await page.getByRole('heading', { name: id }).click();
  await expect(page.getByText(/\$\d/)).toHaveCount(0, { timeout: 3000 });
});
