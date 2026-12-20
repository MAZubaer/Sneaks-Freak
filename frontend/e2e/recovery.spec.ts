import { expect, test, type Route } from '@playwright/test'
import { dbState, resetDatabase } from './support/db.ts'
import {
  ATTEMPT_STORAGE_KEY,
  clickOrderTenTimes,
  expectConfirmation,
  fillForm,
  holdFirstOrderRequest,
  openShop,
  orderButton,
  START_STOCK,
  watchOrderRequests,
} from './support/shop.ts'

// Phase 4: timeouts, retries and refresh handling (PLAN.md section 7).
// "Response dropped after saving" and "refresh after saving" are in order.spec.ts.
// Every test checks the test database.

test.beforeEach(() => {
  resetDatabase(START_STOCK)
})

const unavailable = (route: Route) =>
  route.fulfill({
    status: 503,
    contentType: 'application/json',
    body: JSON.stringify({ error: { code: 'SERVER_ERROR', message: 'Down' } }),
  })

test('slow reply after 10 seconds: times out, retries with the same key, 1 order', async ({ page }) => {
  const requests = watchOrderRequests(page)
  let first = true
  await page.route('**/api/orders', async (route) => {
    if (first) {
      first = false
      const response = await route.fetch() // saved on the server
      await new Promise((resolve) => setTimeout(resolve, 11_000))
      await route.fulfill({ response }).catch(() => {}) // the browser already gave up
      return
    }
    await route.continue()
  })
  await openShop(page)
  await fillForm(page)
  await orderButton(page).click()

  const orderId = await expectConfirmation(page)

  expect(requests.log.posts).toHaveLength(2)
  expect(requests.keys().size).toBe(1)
  const [first10s, retry] = requests.log.posts
  expect(retry.at - first10s.at).toBeGreaterThanOrEqual(10_000)
  expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 1, orderIds: [orderId] })
})

test('refresh before the request reaches the server: resent after the refresh, 1 order', async ({ page }) => {
  const requests = watchOrderRequests(page)
  const firstRequest = await holdFirstOrderRequest(page)
  await openShop(page)
  await fillForm(page)
  await orderButton(page).click()
  await firstRequest.waitUntilHeld()
  expect(dbState().orders).toBe(0)

  await page.reload()
  firstRequest.release()
  const orderId = await expectConfirmation(page)

  expect(requests.log.checks).toBe(1) // checked by key first: 404
  expect(requests.log.posts).toHaveLength(2)
  expect(requests.keys().size).toBe(1)
  expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 1, orderIds: [orderId] })
})

test('two tabs open with the saved attempt: both show the same single order', async ({ page, context }) => {
  const requests = watchOrderRequests(page)
  const firstRequest = await holdFirstOrderRequest(page)
  await openShop(page)
  await fillForm(page)
  await orderButton(page).click()
  await firstRequest.waitUntilHeld()

  const secondTab = await context.newPage()
  const secondRequests = watchOrderRequests(secondTab)
  await Promise.all([page.reload(), secondTab.goto('/')])
  firstRequest.release()
  const [firstId, secondId] = await Promise.all([expectConfirmation(page), expectConfirmation(secondTab)])

  expect(secondId).toBe(firstId)
  expect(new Set([...requests.keys(), ...secondRequests.keys()]).size).toBe(1)
  expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 1, orderIds: [firstId] })
})

test.describe('saved attempt older than 10 minutes', () => {
  async function makeOldAttempt(page: import('@playwright/test').Page) {
    const firstRequest = await holdFirstOrderRequest(page)
    await openShop(page)
    await fillForm(page)
    await orderButton(page).click()
    await firstRequest.waitUntilHeld()
    await page.evaluate((key) => {
      const attempt = JSON.parse(localStorage.getItem(key)!)
      attempt.createdAt -= 11 * 60 * 1000
      localStorage.setItem(key, JSON.stringify(attempt))
    }, ATTEMPT_STORAGE_KEY)
    await page.reload()
    firstRequest.release()
    await expect(page.getByText(/Finish it or discard it\?/)).toBeVisible()
    await expect(page.getByLabel('Name')).toBeDisabled()
  }

  test('"Discard it" clears the attempt: 0 orders', async ({ page }) => {
    await makeOldAttempt(page)

    await page.getByRole('button', { name: 'Discard it' }).click()

    await expect(page.getByText('Your earlier order was discarded.', { exact: false })).toBeVisible()
    await expect(page.getByLabel('Name')).toBeEnabled()
    expect(await page.evaluate((key) => localStorage.getItem(key), ATTEMPT_STORAGE_KEY)).toBeNull()
    expect(dbState()).toEqual({ orders: 0, stock: START_STOCK, orderIds: [] })
  })

  test('"Finish my order" sends it with the same key: 1 order', async ({ page }) => {
    const requests = watchOrderRequests(page)
    await makeOldAttempt(page)

    await page.getByRole('button', { name: 'Finish my order' }).click()
    const orderId = await expectConfirmation(page)

    expect(requests.keys().size).toBe(1)
    expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 1, orderIds: [orderId] })
  })
})

test('server down for all retries: "Check my order", then it works once the server is back', async ({ page }) => {
  const requests = watchOrderRequests(page)
  let down = true
  await page.route('**/api/orders', (route) => (down ? unavailable(route) : route.continue()))
  await page.route('**/api/orders/by-key/**', (route) => (down ? unavailable(route) : route.continue()))
  await openShop(page)
  await fillForm(page)
  await orderButton(page).click()

  await expect(orderButton(page)).toHaveText('Retrying…')
  await expect(page.getByRole('status')).toHaveText('Connection problem. Retrying…')
  const checkMyOrder = page.getByRole('button', { name: 'Check my order' })
  await expect(checkMyOrder).toBeVisible({ timeout: 20_000 })

  // 1 try + 3 retries, after about 1, 2 and 4 seconds, all with the same key.
  expect(requests.log.posts).toHaveLength(4)
  expect(requests.keys().size).toBe(1)
  const gaps = requests.log.posts.slice(1).map((post, i) => post.at - requests.log.posts[i].at)
  expect(gaps[0]).toBeGreaterThanOrEqual(1_000)
  expect(gaps[1]).toBeGreaterThanOrEqual(2_000)
  expect(gaps[2]).toBeGreaterThanOrEqual(4_000)
  expect(dbState().orders).toBe(0)
  expect(await page.evaluate((key) => localStorage.getItem(key), ATTEMPT_STORAGE_KEY)).not.toBeNull()

  // Still down: the check fails and the attempt is kept.
  await checkMyOrder.click()
  await expect.poll(() => requests.log.checks).toBe(1)
  await expect(checkMyOrder).toBeVisible()
  await expect(page.getByLabel('Name')).toBeDisabled()

  down = false
  await checkMyOrder.click()
  const orderId = await expectConfirmation(page)

  expect(requests.keys().size).toBe(1)
  expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 1, orderIds: [orderId] })
})

test('check fails on page load: keeps the attempt and shows "Check my order"', async ({ page }) => {
  const firstRequest = await holdFirstOrderRequest(page)
  await openShop(page)
  await fillForm(page)
  await orderButton(page).click()
  await firstRequest.waitUntilHeld()

  let down = true
  await page.route('**/api/orders/by-key/**', (route) => (down ? unavailable(route) : route.continue()))
  await page.reload()
  firstRequest.release()

  const checkMyOrder = page.getByRole('button', { name: 'Check my order' })
  await expect(checkMyOrder).toBeVisible()
  await expect(page.getByLabel('Name')).toBeDisabled()
  expect(await page.evaluate((key) => localStorage.getItem(key), ATTEMPT_STORAGE_KEY)).not.toBeNull()
  expect(dbState().orders).toBe(0)

  down = false
  await checkMyOrder.click()
  const orderId = await expectConfirmation(page)

  expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 1, orderIds: [orderId] })
})

test('localStorage unavailable: kept in memory, still 1 order', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('The operation is insecure.', 'SecurityError')
      },
    })
  })
  const requests = watchOrderRequests(page)
  let first = true
  await page.route('**/api/orders', async (route) => {
    if (first) {
      first = false
      await route.fetch()
      await route.abort('failed') // the retry needs the attempt kept in memory
      return
    }
    await route.continue()
  })
  await openShop(page)
  await fillForm(page)

  await clickOrderTenTimes(page)
  const orderId = await expectConfirmation(page)

  expect(requests.log.posts).toHaveLength(2)
  expect(requests.keys().size).toBe(1)
  expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 1, orderIds: [orderId] })
})
