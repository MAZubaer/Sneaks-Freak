import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { dbDetails, dbState, resetDatabase, setPrice } from './support/db.ts'
import {
  ATTEMPT_STORAGE_KEY,
  expectConfirmation,
  fillForm,
  holdFirstOrderRequest,
  openShop,
  orderButton,
  START_STOCK,
} from './support/shop.ts'
import { API_PORT } from './support/servers.ts'

// The rate limit (429 RATE_LIMITED) and the price check (409 PRICE_CHANGED),
// PLAN.md sections 5 to 8. Every test checks the test database.

const RATE_LIMIT = 5
const LOCALHOST = '127.0.0.1'
const RATE_LIMITED_TEXT = 'Too many orders have come from your network'

test.beforeEach(() => {
  resetDatabase(START_STOCK)
})

/** Records the Idempotency-Key and total of every order POST. */
function watchOrderPosts(page: Page) {
  const posts: { key: string; total: unknown }[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/orders')) {
      const body = request.postDataJSON() as { total?: unknown } | null
      posts.push({ key: request.headers()['idempotency-key'] ?? '', total: body?.total })
    }
  })
  return posts
}

/** Orders placed straight to the API from this machine, so from the same IP address as the browser. */
async function placeOrdersThroughApi(request: APIRequestContext, count: number) {
  for (let i = 0; i < count; i++) {
    const response = await request.post(`http://127.0.0.1:${API_PORT.plain}/api/orders`, {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { productId: 1, quantity: 1, name: 'Earlier Customer', phone: `0181000000${i}`, total: 1850 },
    })
    expect(response.status()).toBe(201)
  }
}

function savedAttempt(page: Page) {
  return page.evaluate((key) => localStorage.getItem(key), ATTEMPT_STORAGE_KEY)
}

test.describe('rate limit: 5 new orders per IP address per 10 minutes', () => {
  test('429 shows a clear message, is not retried and creates no order', async ({ page, request }) => {
    await placeOrdersThroughApi(request, RATE_LIMIT)
    const posts = watchOrderPosts(page)
    await openShop(page)
    await expect(page.getByText(`${START_STOCK - RATE_LIMIT} pairs left`)).toBeVisible()
    await fillForm(page)

    await orderButton(page).click()

    await expect(page.getByRole('status')).toContainText(RATE_LIMITED_TEXT)
    await expect(page.getByRole('status')).toContainText('No order was placed')
    await expect(page.getByLabel('Name')).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Check my order' })).toHaveCount(0)
    // Longer than the 1 + 2 + 4 second retry schedule: still one request.
    await page.waitForTimeout(8_000)
    expect(posts).toHaveLength(1)
    expect(await savedAttempt(page)).toBeNull()
    await expect(page.getByRole('status')).toContainText(RATE_LIMITED_TEXT)

    expect(dbState()).toMatchObject({ orders: RATE_LIMIT, stock: START_STOCK - RATE_LIMIT })
    expect(dbDetails().rateLimitRows).toEqual({ [LOCALHOST]: RATE_LIMIT })
  })

  test('429 while resending a saved attempt after a refresh: message, attempt cleared', async ({ page, request }) => {
    // 5 orders already came from the same network. (Placed first: placing them
    // while the request is held would take longer than the 10-second timeout,
    // and the browser's retry would get through first.)
    await placeOrdersThroughApi(request, RATE_LIMIT)
    const posts = watchOrderPosts(page)
    const firstRequest = await holdFirstOrderRequest(page)
    await openShop(page)
    await fillForm(page)
    await orderButton(page).click()
    await firstRequest.waitUntilHeld()

    // Refresh before the request reaches the server: the page resends the saved attempt.
    await page.reload()
    firstRequest.release()

    await expect(page.getByRole('status')).toContainText(RATE_LIMITED_TEXT)
    await expect(page.getByLabel('Name')).toBeEnabled()
    expect(await savedAttempt(page)).toBeNull()
    expect(new Set(posts.map((post) => post.key)).size).toBe(1)
    expect(posts).toHaveLength(2) // the held one, then one resend: no retries

    expect(dbState()).toMatchObject({ orders: RATE_LIMIT, stock: START_STOCK - RATE_LIMIT })
    expect(dbDetails().rateLimitRows).toEqual({ [LOCALHOST]: RATE_LIMIT })
  })
})

test.describe('price check: the total shown must match the database price', () => {
  async function orderAfterPriceChange(page: Page) {
    await openShop(page)
    await fillForm(page, { quantity: 2 })
    await expect(orderButton(page)).toHaveText('Order 2 pairs · ৳3,700')

    setPrice(1900) // changes while the page shows ৳1,850
    await orderButton(page).click()

    await expect(page.getByRole('status')).toContainText(
      'The price has changed to ৳1,900 a pair. Your new total is ৳3,800 for 2 pairs. Order at the new price?',
    )
    await expect(page.getByText('৳1,900 per pair', { exact: true })).toBeVisible()
    await expect(page.getByLabel('Name')).toBeDisabled()
    expect(dbState()).toEqual({ orders: 0, stock: START_STOCK, orderIds: [] })
  }

  test('the customer confirms: 1 order at the new price, same key', async ({ page }) => {
    const posts = watchOrderPosts(page)
    await orderAfterPriceChange(page)

    await page.getByRole('button', { name: 'Yes, order for ৳3,800' }).click()

    const orderId = await expectConfirmation(page)
    await expect(page.getByText('৳3,800')).toBeVisible()
    expect(posts.map((post) => post.total)).toEqual([3700, 3800])
    expect(new Set(posts.map((post) => post.key)).size).toBe(1)
    expect(await savedAttempt(page)).toBeNull()

    expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 2, orderIds: [orderId] })
    expect(dbDetails().orders).toEqual([{ id: orderId, quantity: 2, total: 3800 }])
  })

  test('the customer declines: no order, the form shows the new price', async ({ page }) => {
    const posts = watchOrderPosts(page)
    await orderAfterPriceChange(page)

    await page.getByRole('button', { name: "No, don't order" }).click()

    await expect(page.getByRole('status')).toContainText('No order was placed.')
    await expect(page.getByLabel('Name')).toBeEnabled()
    await expect(orderButton(page)).toHaveText('Order 2 pairs · ৳3,800')
    expect(await savedAttempt(page)).toBeNull()
    expect(posts).toHaveLength(1)

    expect(dbState()).toEqual({ orders: 0, stock: START_STOCK, orderIds: [] })
    expect(dbDetails()).toMatchObject({ orders: [], price: 1900, rateLimitRows: {} })
  })
})
