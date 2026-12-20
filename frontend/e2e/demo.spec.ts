import { expect, test, type Page } from '@playwright/test'
import { dbState, resetDatabase } from './support/db.ts'
import {
  clickOrderTenTimes,
  expectConfirmation,
  fillForm,
  openShop,
  orderButton,
  START_STOCK,
  watchOrderRequests,
} from './support/shop.ts'
import { DEMO_URL, PLAIN_URL } from './support/servers.ts'

// Phase 5: demo tools. The demo-off tests use the API with DEMO_MODE=false,
// the demo-on tests the one with DEMO_MODE=true. Both use the test database.

test.beforeEach(() => {
  resetDatabase(START_STOCK)
})

const panelOrders = (page: Page) => page.getByTestId('demo-order-count')
const panelStock = (page: Page) => page.getByTestId('demo-stock')

test.describe('DEMO_MODE=false', () => {
  test.use({ baseURL: PLAIN_URL })

  test('no panel and no demo code; a normal order works', async ({ page }) => {
    const statsAnswers: number[] = []
    let panelCodeLoaded = false
    page.on('response', (response) => {
      if (response.url().includes('/api/demo/stats')) statsAnswers.push(response.status())
    })
    page.on('request', (request) => {
      if (request.url().includes('DemoPanel')) panelCodeLoaded = true
    })

    await openShop(page)
    await page.waitForTimeout(5_000) // longer than two refresh periods

    await expect(page.getByText('Demo tools')).toHaveCount(0)
    expect(statsAnswers).toEqual([404]) // the single probe, nothing polled
    expect(panelCodeLoaded).toBe(false)

    await fillForm(page)
    await orderButton(page).click()
    const orderId = await expectConfirmation(page)

    expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 1, orderIds: [orderId] })
  })
})

test.describe('DEMO_MODE=true', () => {
  test.use({ baseURL: DEMO_URL })

  async function openWithPanel(page: Page) {
    await openShop(page)
    await expect(page.getByRole('heading', { name: 'Demo tools' })).toBeVisible()
  }

  test('panel shows live counts, and the "pairs left" badge matches', async ({ page }) => {
    await openWithPanel(page)
    await expect(panelOrders(page)).toHaveText('0')
    await expect(panelStock(page)).toHaveText(String(START_STOCK))
    await expect(page.getByText(`${START_STOCK} pairs left`)).toBeVisible()

    expect(dbState()).toMatchObject({ orders: 0, stock: START_STOCK })
  })

  test('slow network and 10 rapid clicks: 1 order, stock down once', async ({ page }) => {
    const requests = watchOrderRequests(page)
    await openWithPanel(page)
    await page.getByRole('switch', { name: 'Slow network' }).check()
    await fillForm(page)

    const started = Date.now()
    await clickOrderTenTimes(page)
    const orderId = await expectConfirmation(page)

    expect(Date.now() - started).toBeGreaterThanOrEqual(3_000)
    expect(requests.log.posts).toHaveLength(1)
    expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 1, orderIds: [orderId] })
  })

  test('drop response: 1 order, and the live count and badge in another tab show it', async ({ page, context }) => {
    // Another tab watches the live count while the customer orders.
    const watcher = await context.newPage()
    await openWithPanel(watcher)
    await expect(panelOrders(watcher)).toHaveText('0')

    const requests = watchOrderRequests(page)
    await openWithPanel(page)
    await page.getByRole('switch', { name: 'Drop response' }).check()
    await fillForm(page)
    await orderButton(page).click()
    const orderId = await expectConfirmation(page)

    expect(requests.log.posts).toHaveLength(2) // first reply dropped, retried with the same key
    expect(requests.keys().size).toBe(1)
    expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 1, orderIds: [orderId] })

    // Updated within one 2-second refresh; the badge follows the panel.
    await expect(panelOrders(watcher)).toHaveText('1', { timeout: 5_000 })
    await expect(panelStock(watcher)).toHaveText(String(START_STOCK - 1))
    await expect(watcher.getByText(`${START_STOCK - 1} pairs left`)).toBeVisible()
  })

  test('both switches on: 1 order, counted while the form is still retrying', async ({ page }) => {
    const requests = watchOrderRequests(page)
    await openWithPanel(page)
    await page.getByRole('switch', { name: 'Slow network' }).check()
    await page.getByRole('switch', { name: 'Drop response' }).check()
    await fillForm(page)
    await orderButton(page).click()

    // Right after the dropped reply, this page's panel and badge count the saved order.
    await expect(panelOrders(page)).toHaveText('1', { timeout: 10_000 })
    await expect(page.getByText(`${START_STOCK - 1} pairs left`)).toBeVisible()
    await expect(orderButton(page)).toBeDisabled()
    const orderId = await expectConfirmation(page)

    expect(requests.keys().size).toBe(1)
    expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 1, orderIds: [orderId] })
  })
})
