import { expect, test } from '@playwright/test'
import { dbState, resetDatabase, setStock } from './support/db.ts'
import {
  clickOrderTenTimes,
  expectConfirmation,
  fillForm,
  openShop,
  orderButton,
  START_STOCK,
  watchOrderRequests,
} from './support/shop.ts'

// Product page, order form and confirmation (Phase 3), and the last four
// cases of PLAN.md section 8. Every test checks the test database.

test.beforeEach(() => {
  resetDatabase(START_STOCK)
})

test.describe('product page and order form', () => {
  test('shows the product and places a normal order', async ({ page }) => {
    await openShop(page)
    await expect(page).toHaveTitle('Sneaks Freak')
    await expect(page.getByText('Freaky about sneakers. Strict about orders.')).toBeVisible()
    await expect(page.getByText('Everyday white canvas sneakers, Size 42')).toBeVisible()
    await expect(page.getByText('৳1,850 per pair', { exact: true })).toBeVisible()
    await expect(page.getByText('50 pairs left')).toBeVisible()
    await expect(page.getByRole('img', { name: 'Drawing of a white canvas sneaker' })).toBeVisible()

    await fillForm(page, { quantity: 2 })
    await expect(orderButton(page)).toHaveText('Order 2 pairs · ৳3,700')
    await orderButton(page).click()

    const orderId = await expectConfirmation(page)
    await expect(page.getByText('Cholo Sneakers')).toBeVisible()
    await expect(page.getByText('2 pairs')).toBeVisible()
    await expect(page.getByText('৳3,700')).toBeVisible()
    await expect(page.getByText(/\(Bangladesh time\)$/)).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Order confirmed' })).toBeFocused()

    expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 2, orderIds: [orderId] })

    // "Order again" starts a fresh attempt.
    await page.getByRole('link', { name: 'Order again' }).click()
    await expect(page.getByLabel('Name')).toHaveValue('')
    await expect(page.getByLabel('Name')).toBeEnabled()
    await expect(page.getByText('48 pairs left')).toBeVisible()
  })

  test('shows the API field errors and creates no order', async ({ page }) => {
    await openShop(page)
    await orderButton(page).click()

    await expect(page.getByText('Enter your name.')).toBeVisible()
    await expect(page.getByText(/Enter a Bangladeshi mobile number/)).toBeVisible()
    await expect(page.getByLabel('Name')).toHaveAttribute('aria-invalid', 'true')
    await expect(page.getByRole('status')).toHaveText('Please check the highlighted fields.')
    await expect(page.getByLabel('Name')).toBeEnabled()

    expect(dbState()).toMatchObject({ orders: 0, stock: START_STOCK })
  })

  test('sold out disables ordering', async ({ page }) => {
    setStock(0)
    await openShop(page)

    await expect(page.getByText('Sold out').first()).toBeVisible()
    await expect(orderButton(page)).toHaveText('Sold out')
    await expect(orderButton(page)).toBeDisabled()
    await expect(page.getByLabel('Name')).toBeDisabled()

    expect(dbState()).toMatchObject({ orders: 0, stock: 0 })
  })
})

test.describe('PLAN.md section 8: browser cases', () => {
  test('10 rapid clicks create 1 order', async ({ page }) => {
    const requests = watchOrderRequests(page)
    await openShop(page)
    await fillForm(page)

    await clickOrderTenTimes(page)
    const orderId = await expectConfirmation(page)

    expect(requests.log.posts).toHaveLength(1)
    expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 1, orderIds: [orderId] })
  })

  test('response dropped after saving: the retry shows the original order', async ({ page }) => {
    const requests = watchOrderRequests(page)
    let first = true
    await page.route('**/api/orders', async (route) => {
      if (first) {
        first = false
        await route.fetch() // the server saves the order...
        await route.abort('failed') // ...but the browser never gets the reply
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
    expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 1, orderIds: [orderId] })
  })

  test('refresh while sending creates 1 order', async ({ page }) => {
    const requests = watchOrderRequests(page)
    // The server saves the order, but the reply is held back until the refresh.
    let held = false
    await page.route('**/api/orders', async (route) => {
      if (!held) {
        await route.fetch()
        held = true
        return // never answered
      }
      await route.continue()
    })
    await openShop(page)
    await fillForm(page)
    await orderButton(page).click()
    await expect.poll(() => held, { timeout: 20_000 }).toBe(true)
    expect(dbState().orders).toBe(1)

    await page.reload()
    const orderId = await expectConfirmation(page)

    expect(requests.log.posts).toHaveLength(1) // found by key: nothing resent
    expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 1, orderIds: [orderId] })
  })

  test('customer confirms a second order: 2 orders, as intended', async ({ page }) => {
    await openShop(page)
    await fillForm(page)
    await orderButton(page).click()
    const firstId = await expectConfirmation(page)

    await page.getByRole('link', { name: 'Order again' }).click()
    await fillForm(page)
    await orderButton(page).click()
    await expect(page.getByText('You just ordered this. Order again?')).toBeVisible()
    await expect(page.getByLabel('Name')).toBeDisabled()
    expect(dbState().orders).toBe(1)

    await page.getByRole('button', { name: 'Yes, order again' }).click()
    const secondId = await expectConfirmation(page)

    expect(secondId).not.toBe(firstId)
    expect(dbState()).toEqual({ orders: 2, stock: START_STOCK - 2, orderIds: [firstId, secondId] })
  })

  test('customer declines a second order: still 1 order', async ({ page }) => {
    await openShop(page)
    await fillForm(page)
    await orderButton(page).click()
    const firstId = await expectConfirmation(page)

    await page.getByRole('link', { name: 'Order again' }).click()
    await fillForm(page)
    await orderButton(page).click()
    await page.getByRole('button', { name: "No, don't order" }).click()

    await expect(page.getByText('No new order was placed.')).toBeVisible()
    await expect(page.getByLabel('Name')).toBeEnabled()
    expect(dbState()).toEqual({ orders: 1, stock: START_STOCK - 1, orderIds: [firstId] })
  })
})
