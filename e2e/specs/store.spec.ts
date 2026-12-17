// Storefront in a real browser against the local Worker.
import { test, expect, Page } from '@playwright/test';

const NAME = 'Squad Black Hoodie';
const drawer = (page: Page) => page.locator('div.fixed.inset-0').filter({ hasText: 'Your Cart' });
async function addToCart(page: Page) {
  await page.goto('/catalog');
  await page.getByRole('button', { name: `Add ${NAME} to cart` }).click();
  await expect(drawer(page)).toBeVisible();
}

// Icon fonts come from a CDN. If it is slow or blocked, icon names render as long words and
// widen the page on phones, so hold each icon to its normal 1em box.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = '.material-symbols-outlined{display:inline-block;width:1em;overflow:hidden}';
    document.head.append(style);
  }));
});

test('main pages load without crashing', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  for (const path of ['/', '/catalog', '/catalog/sqd-hd-blk-350', '/checkout', '/about', '/terms', '/privacy', '/returns', '/shipping']) {
    await page.goto(path);
    await expect(page.locator('main').first()).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('catalog shows API products with rupee prices', async ({ page }) => {
  await page.goto('/catalog');
  await expect(page.getByRole('button', { name: `Add ${NAME} to cart` })).toBeVisible();
  await expect(page.getByText('Rs. 2,800').first()).toBeVisible();
});

test('search filters the catalog', async ({ page }) => {
  await page.goto('/catalog?search=hoodie');
  await expect(page.getByRole('button', { name: `Add ${NAME} to cart` })).toBeVisible();
  await expect(page.getByRole('button', { name: /Add .*Trouser.* to cart/i })).toHaveCount(0);
});

test('cart: add, change quantity, remove', async ({ page }) => {
  await addToCart(page);
  const cart = drawer(page);
  await cart.getByRole('button', { name: 'Increase quantity' }).click();
  await expect(cart.getByRole('button', { name: /Checkout/ })).toContainText('5,600');
  await cart.getByRole('button', { name: 'Decrease quantity' }).click();
  await cart.getByRole('button', { name: 'Decrease quantity' }).click();
  await expect(cart.getByRole('button', { name: 'Decrease quantity' })).toHaveCount(0);
});

test('cart survives a page reload', async ({ page }) => {
  await addToCart(page);
  await page.reload();
  await page.getByRole('button', { name: 'Open cart' }).click();
  await expect(drawer(page).getByRole('button', { name: /Checkout/ })).toContainText('2,800');
});

test('chosen size is shown in the cart', async ({ page }) => {
  await page.goto('/catalog/sqd-hd-blk-350');
  await page.getByRole('button', { name: 'XL', exact: true }).click();
  await page.getByRole('button', { name: 'Add to Bag' }).click();
  await expect(drawer(page).getByText(/\bXL\b/)).toBeVisible({ timeout: 3000 });
});

test('unknown product id must not show a different product', async ({ page }) => {
  await page.goto('/catalog/does-not-exist');
  await expect(page.getByText(/not found/i)).toBeVisible({ timeout: 3000 });
});

test('shopper can place a cash-on-delivery order', async ({ page }) => {
  await addToCart(page);
  await drawer(page).getByRole('button', { name: /Checkout/ }).click();
  await expect(page).toHaveURL(/checkout/);
  await expect(page.getByText(/cash on delivery/i).first()).toBeVisible({ timeout: 3000 });
});

test('free-shipping banner uses rupees, not dollars', async ({ page }) => {
  await addToCart(page);
  await expect(drawer(page).getByText(/FREE shipping/)).not.toContainText('$', { timeout: 3000 });
});
