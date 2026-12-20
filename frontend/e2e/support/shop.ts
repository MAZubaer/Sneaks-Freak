import { expect, type Page, type Route } from '@playwright/test'

export const START_STOCK = 50
export const ATTEMPT_STORAGE_KEY = 'sneaks-freak:attempt'
const ORDER_URL = /\/orders\/([0-9a-f-]{36})$/

export async function openShop(page: Page, path = '/'): Promise<void> {
  await page.goto(path)
  await expect(page.getByRole('heading', { name: 'Cholo Sneakers' })).toBeVisible()
}

export async function fillForm(
  page: Page,
  { name = 'Test Customer', phone = '01712345678', quantity = 1 } = {},
): Promise<void> {
  await page.getByLabel('Name').fill(name)
  await page.getByLabel('Phone').fill(phone)
  await page.getByLabel('Quantity (pairs)').selectOption(String(quantity))
}

export function orderButton(page: Page) {
  return page.locator('button[type=submit]')
}

/** Ten clicks in one go, before React can re-render the disabled button. */
export async function clickOrderTenTimes(page: Page): Promise<void> {
  await page.evaluate(() => {
    const button = document.querySelector<HTMLButtonElement>('button[type=submit]')
    for (let i = 0; i < 10; i++) button?.click()
  })
}

/** Waits for the confirmation page and returns the order id from the URL. */
export async function expectConfirmation(page: Page): Promise<string> {
  await page.waitForURL(ORDER_URL, { timeout: 45_000 })
  await expect(page.getByRole('heading', { name: 'Order confirmed' })).toBeVisible()
  return ORDER_URL.exec(page.url())![1]
}

/** Records every order POST (its Idempotency-Key and time) and by-key check. */
export function watchOrderRequests(page: Page) {
  const log = { posts: [] as { key: string; at: number }[], checks: 0 }
  page.on('request', (request) => {
    const url = request.url()
    if (request.method() === 'POST' && url.endsWith('/api/orders')) {
      log.posts.push({ key: request.headers()['idempotency-key'] ?? '', at: Date.now() })
    } else if (url.includes('/api/orders/by-key/')) {
      log.checks++
    }
  })
  return {
    log,
    keys: () => new Set(log.posts.map((post) => post.key)),
  }
}

/**
 * Holds the first order POST in the browser, so it never reaches the server
 * (or, with `afterSaving`, reaches it but the reply never comes back).
 * Later POSTs pass through.
 */
export async function holdFirstOrderRequest(page: Page, { afterSaving = false } = {}) {
  let held: Route | null = null
  await page.route('**/api/orders', async (route) => {
    if (held === null) {
      if (afterSaving) await route.fetch() // the server saves the order
      held = route
      return
    }
    await route.continue()
  })
  return {
    waitUntilHeld: () => expect.poll(() => held !== null, { timeout: 20_000 }).toBe(true),
    release: () => {
      held?.abort().catch(() => {})
    },
  }
}
