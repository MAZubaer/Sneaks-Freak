// One purchase attempt = one idempotency key = at most one order.
// This file holds the key, the saved attempt, timeouts, retries and the
// check-by-key used for recovery (PLAN.md section 7).

import { readApiError } from './api.ts'

export type OrderBody = {
  productId: number
  quantity: number
  name: string
  phone: string
  /** The total the customer saw; the server only compares it with its price. */
  total: number
  confirmDuplicate?: boolean
}

export type Attempt = {
  key: string
  body: OrderBody
  createdAt: number
}

export type OrderResult =
  | { kind: 'success'; orderId: string }
  | { kind: 'invalid'; message: string; fields: Record<string, string> }
  | { kind: 'not-found'; message: string }
  | { kind: 'key-reused'; orderId: string; message: string }
  | { kind: 'out-of-stock'; message: string }
  | { kind: 'possible-duplicate'; message: string }
  | { kind: 'price-changed' }
  /** 429: never retried. */
  | { kind: 'rate-limited'; message: string }
  /** Timeout, network error, 5xx or an unexpected answer: keep the key. */
  | { kind: 'failed' }

export type CheckResult = { kind: 'found'; orderId: string } | { kind: 'missing' } | { kind: 'failed' }

export const REQUEST_TIMEOUT_MS = 10_000
export const RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const
/** A saved attempt younger than this is resent automatically after a refresh. */
export const RESEND_WINDOW_MS = 10 * 60_000

// ---------------------------------------------------------------------------
// Attempts
// ---------------------------------------------------------------------------

export function newAttempt(body: OrderBody): Attempt {
  return { key: newKey(), body, createdAt: Date.now() }
}

/** Same attempt and key, with the customer's "order again" answer. */
export function confirmDuplicate(attempt: Attempt): Attempt {
  return { ...attempt, body: { ...attempt.body, confirmDuplicate: true } }
}

/** Same attempt and key, with the new total the customer agreed to. */
export function confirmNewTotal(attempt: Attempt, total: number): Attempt {
  return { ...attempt, body: { ...attempt.body, total } }
}

// ---------------------------------------------------------------------------
// Saved attempt: localStorage, or memory when localStorage is unavailable
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'sneaks-freak:attempt'
let memoryAttempt: Attempt | null = null

export function saveAttempt(attempt: Attempt): void {
  memoryAttempt = attempt
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(attempt))
  } catch {
    // Private mode, blocked storage or a full quota: memory only.
  }
}

export function loadAttempt(): Attempt | null {
  if (memoryAttempt) return memoryAttempt
  let raw: string | null
  try {
    raw = window.localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
  if (raw === null) return null
  const attempt = parseAttempt(raw)
  if (attempt === null) {
    clearStored(null)
  }
  return attempt
}

/** Forgets the attempt with this key (and never another tab's newer one). */
export function clearAttempt(key: string): void {
  if (memoryAttempt?.key === key) memoryAttempt = null
  clearStored(key)
}

function clearStored(key: string | null): void {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === null) return
    const saved = parseAttempt(raw)
    if (key === null || saved === null || saved.key === key) {
      window.localStorage.removeItem(STORAGE_KEY)
    }
  } catch {
    // Storage unavailable: nothing saved there.
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function parseAttempt(raw: string): Attempt | null {
  try {
    const value: unknown = JSON.parse(raw)
    if (typeof value !== 'object' || value === null) return null
    const { key, body, createdAt } = value as Record<string, unknown>
    if (typeof key !== 'string' || !UUID.test(key)) return null
    if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null
    if (typeof body !== 'object' || body === null) return null
    const { productId, quantity, name, phone, total, confirmDuplicate } = body as Record<string, unknown>
    if (typeof productId !== 'number' || typeof quantity !== 'number') return null
    if (typeof total !== 'number') return null
    if (typeof name !== 'string' || typeof phone !== 'string') return null
    if (confirmDuplicate !== undefined && typeof confirmDuplicate !== 'boolean') return null
    return {
      key,
      createdAt,
      body: { productId, quantity, name, phone, total, ...(confirmDuplicate ? { confirmDuplicate } : {}) },
    }
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Demo tools hook (DEMO_MODE=true only)
// ---------------------------------------------------------------------------

/**
 * Called with each order reply's key before the reply is used. The demo
 * tools panel sets it (to delay or drop replies in the browser); it is null
 * otherwise, so no demo code runs when DEMO_MODE is off.
 */
export type ReplyInterceptor = (key: string) => Promise<'deliver' | 'drop'>

let replyInterceptor: ReplyInterceptor | null = null

export function setReplyInterceptor(interceptor: ReplyInterceptor | null): void {
  replyInterceptor = interceptor
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/** One POST with a 10-second timeout. */
export async function sendOnce(attempt: Attempt): Promise<OrderResult> {
  const reply = await fetchJson('/api/orders', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'Idempotency-Key': attempt.key,
    },
    body: JSON.stringify(attempt.body),
  })
  if (reply === null) return { kind: 'failed' }
  if (replyInterceptor && (await replyInterceptor(attempt.key)) === 'drop') {
    return { kind: 'failed' } // as if the connection failed after the server saved
  }

  const { status, data } = reply
  const error = readApiError(data)

  if (status === 200 || status === 201) {
    const orderId = (data as { orderId?: unknown } | null)?.orderId
    if (typeof orderId === 'string') return { kind: 'success', orderId }
  }
  if (status === 400) {
    return {
      kind: 'invalid',
      message: error?.message ?? 'Please check the highlighted fields.',
      fields: error?.fields ?? {},
    }
  }
  if (status === 404) {
    return { kind: 'not-found', message: 'Sorry, this product is no longer available.' }
  }
  if (status === 409) {
    switch (error?.code) {
      case 'KEY_REUSED':
        if (error.orderId) return { kind: 'key-reused', orderId: error.orderId, message: error.message }
        break
      case 'OUT_OF_STOCK':
        return { kind: 'out-of-stock', message: 'Sorry, there are not enough pairs left for this order.' }
      case 'POSSIBLE_DUPLICATE':
        return { kind: 'possible-duplicate', message: 'You just ordered this. Order again?' }
      case 'PRICE_CHANGED':
        return { kind: 'price-changed' }
    }
  }
  if (status === 429) {
    return {
      kind: 'rate-limited',
      message: 'Too many orders have come from your network in the last few minutes. No order was placed. Please try again in a few minutes.',
    }
  }
  return { kind: 'failed' }
}

type RetryHooks = {
  /** Called before each wait; retry is 1, 2 or 3. */
  onRetrying?: (retry: number) => void
  /** Return true to stop retrying (the attempt stays saved). */
  shouldStop?: () => boolean
}

/**
 * Sends the attempt, retrying after 1, 2 and 4 seconds with the same key and
 * body on a timeout, network error or 5xx (never on 429). A final `failed` means
 * "show Check my order and keep the attempt".
 */
export async function sendWithRetries(
  attempt: Attempt,
  hooks: RetryHooks = {},
): Promise<OrderResult | { kind: 'stopped' }> {
  let result = await sendOnce(attempt)
  for (let retry = 0; retry < RETRY_DELAYS_MS.length && result.kind === 'failed'; retry++) {
    if (hooks.shouldStop?.()) return { kind: 'stopped' }
    hooks.onRetrying?.(retry + 1)
    await sleep(RETRY_DELAYS_MS[retry])
    if (hooks.shouldStop?.()) return { kind: 'stopped' }
    result = await sendOnce(attempt)
  }
  return result
}

/** Asks whether an order exists for this key. */
export async function checkByKey(key: string): Promise<CheckResult> {
  const reply = await fetchJson(`/api/orders/by-key/${encodeURIComponent(key)}`, {
    headers: { Accept: 'application/json' },
  })
  if (reply === null) return { kind: 'failed' }
  if (reply.status === 404) return { kind: 'missing' }
  const orderId = (reply.data as { orderId?: unknown } | null)?.orderId
  if (reply.status === 200 && typeof orderId === 'string') return { kind: 'found', orderId }
  return { kind: 'failed' }
}

/** Fetch with a timeout covering the whole reply. Null on timeout or network error. */
async function fetchJson(url: string, init: RequestInit): Promise<{ status: number; data: unknown } | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch(url, { ...init, signal: controller.signal })
    const text = await response.text()
    let data: unknown = null
    try {
      data = text === '' ? null : JSON.parse(text)
    } catch {
      data = null
    }
    return { status: response.status, data }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function newKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // randomUUID needs a secure context; fall back for plain-http LAN testing.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
