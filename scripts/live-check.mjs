#!/usr/bin/env node
// Live check (PLAN.md Phase 7): sends 20 orders at the same moment with ONE
// idempotency key and passes only if every reply is the same order.
//
// Usage:  npm run live-check -- https://your-service.onrender.com
//
// It places ONE real order (1 pair, name "Live Check", a random phone number),
// so the stock goes down by 1. It also checks /, /orders/<id> and
// /api/orders/<id>. Exit code 0 = pass, 1 = fail.

import { randomInt, randomUUID } from 'node:crypto'

const PARALLEL = 20
// A sleeping Render free instance can take about a minute to wake up.
const WAKE_TIMEOUT_MS = 120_000
const REQUEST_TIMEOUT_MS = 60_000

const failures = []
const pass = (text) => console.log(`  PASS  ${text}`)
const fail = (text) => {
  failures.push(text)
  console.log(`  FAIL  ${text}`)
}

async function request(url, init = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' })
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    // Not JSON (a page, or an error page).
  }
  return { status: response.status, type: response.headers.get('content-type') ?? '', text, json }
}

function baseUrl(arg) {
  let url
  try {
    url = new URL(arg)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  return url.origin
}

async function main() {
  const base = baseUrl(process.argv[2] ?? '')
  if (!base) {
    console.error('Usage: npm run live-check -- https://your-service.onrender.com')
    process.exit(2)
  }
  console.log(`Live check: ${base}\n`)

  // 1. Health (also wakes a sleeping instance).
  const health = await request(`${base}/api/health`, {}, WAKE_TIMEOUT_MS)
  if (health.status === 200 && health.json?.ok === true) pass('GET /api/health → {"ok":true}')
  else return fail(`GET /api/health → ${health.status}, expected 200 {"ok":true}`)

  // 2. The product, for the total the browser would show.
  const product = await request(`${base}/api/products/1`)
  if (product.status !== 200 || typeof product.json?.price !== 'number') {
    return fail(`GET /api/products/1 → ${product.status}, expected the product`)
  }
  const { price, stock } = product.json
  if (stock < 1) return fail(`Product 1 is sold out (stock ${stock}); the check needs 1 pair.`)
  pass(`GET /api/products/1 → price ৳${price}, stock ${stock}`)

  // 3. 20 parallel requests, one key, one body.
  const key = randomUUID()
  const body = JSON.stringify({
    productId: 1,
    quantity: 1,
    name: 'Live Check',
    phone: `019${String(randomInt(0, 100_000_000)).padStart(8, '0')}`,
    total: price,
  })
  const init = {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body,
  }
  const replies = await Promise.all(
    Array.from({ length: PARALLEL }, () =>
      request(`${base}/api/orders`, init).catch((error) => ({ status: 0, json: null, text: String(error) })),
    ),
  )

  const statuses = {}
  for (const reply of replies) {
    const label = reply.json?.error?.code ? `${reply.status} ${reply.json.error.code}` : String(reply.status)
    statuses[label] = (statuses[label] ?? 0) + 1
  }
  const ids = new Set(replies.map((reply) => reply.json?.orderId ?? reply.json?.error?.orderId ?? null))
  const created = replies.filter((reply) => reply.status === 201).length
  console.log(`\n  ${PARALLEL} parallel POST /api/orders with key ${key}`)
  console.log(`  Replies: ${JSON.stringify(statuses)}`)
  console.log(`  Order IDs: ${[...ids].map(String).join(', ')}\n`)

  const allOk = replies.every((reply) => (reply.status === 200 || reply.status === 201) && typeof reply.json?.orderId === 'string')
  const orderId = [...ids][0]
  if (allOk && ids.size === 1 && created === 1) {
    pass(`All ${PARALLEL} replies have the same order ID (1 created, ${PARALLEL - 1} returned it again)`)
  } else {
    if (statuses['429 RATE_LIMITED']) console.log('  (429: this network placed 20 orders in the last 10 minutes. Wait and try again.)')
    return fail(`Expected ${PARALLEL} replies with one order ID and exactly one 201`)
  }

  // 4. The order and the pages.
  const order = await request(`${base}/api/orders/${orderId}`)
  if (order.status === 200 && order.json?.orderId === orderId && order.json?.quantity === 1 && order.json?.total === price) {
    pass(`GET /api/orders/${orderId} → 1 pair, ৳${price}`)
  } else {
    fail(`GET /api/orders/${orderId} → ${order.status}, expected the order`)
  }
  const byKey = await request(`${base}/api/orders/by-key/${key}`)
  if (byKey.status === 200 && byKey.json?.orderId === orderId) pass('GET /api/orders/by-key/<key> → the same order')
  else fail(`GET /api/orders/by-key/<key> → ${byKey.status}, expected the same order`)

  for (const path of ['/', `/orders/${orderId}`]) {
    const page = await request(`${base}${path}`)
    if (page.status === 200 && page.type.includes('text/html') && page.text.includes('<div id="root">')) {
      pass(`GET ${path} → the React app`)
    } else {
      fail(`GET ${path} → ${page.status} ${page.type}, expected the React app`)
    }
  }
}

try {
  await main()
} catch (error) {
  fail(`Request failed: ${error instanceof Error ? error.message : String(error)}`)
}
console.log(failures.length === 0 ? '\nLive check PASSED' : `\nLive check FAILED (${failures.length})`)
process.exit(failures.length === 0 ? 0 : 1)
