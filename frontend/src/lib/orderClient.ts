// One purchase attempt = one idempotency key = at most one order.
// Phase 3: the key and the request. Timeouts, retries and localStorage
// recovery are added in Phase 4.

import { readApiError } from './api.ts'

export type OrderBody = {
  productId: number
  quantity: number
  name: string
  phone: string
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
  /** Network error, 5xx or an unexpected answer: keep the key and try again. */
  | { kind: 'failed'; message: string }

const FAILED_MESSAGE =
  "We couldn't confirm your order. Try again: it won't create a second order."

export function newAttempt(body: OrderBody): Attempt {
  return { key: newKey(), body, createdAt: Date.now() }
}

/** Same attempt and key, with the customer's "order again" answer. */
export function confirmDuplicate(attempt: Attempt): Attempt {
  return { ...attempt, body: { ...attempt.body, confirmDuplicate: true } }
}

export async function sendAttempt(attempt: Attempt): Promise<OrderResult> {
  let response: Response
  try {
    response = await fetch('/api/orders', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Idempotency-Key': attempt.key,
      },
      body: JSON.stringify(attempt.body),
    })
  } catch {
    return { kind: 'failed', message: FAILED_MESSAGE }
  }

  const data: unknown = await response.json().catch(() => null)
  const error = readApiError(data)

  if (response.status === 200 || response.status === 201) {
    const orderId = (data as { orderId?: unknown } | null)?.orderId
    if (typeof orderId === 'string') return { kind: 'success', orderId }
  }
  if (response.status === 400) {
    return {
      kind: 'invalid',
      message: error?.message ?? 'Please check the highlighted fields.',
      fields: error?.fields ?? {},
    }
  }
  if (response.status === 404) {
    return { kind: 'not-found', message: 'Sorry, this product is no longer available.' }
  }
  if (response.status === 409) {
    switch (error?.code) {
      case 'KEY_REUSED':
        if (error.orderId) {
          return { kind: 'key-reused', orderId: error.orderId, message: error.message }
        }
        break
      case 'OUT_OF_STOCK':
        return { kind: 'out-of-stock', message: 'Sorry, there are not enough pairs left for this order.' }
      case 'POSSIBLE_DUPLICATE':
        return { kind: 'possible-duplicate', message: 'You just ordered this. Order again?' }
    }
  }
  return { kind: 'failed', message: FAILED_MESSAGE }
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
