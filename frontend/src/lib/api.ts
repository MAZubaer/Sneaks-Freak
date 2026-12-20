// Read-only API calls. Ordering lives in orderClient.ts.

export type Product = {
  id: number
  name: string
  price: number
  stock: number
}

export type OrderSummary = {
  orderId: string
  productName: string
  quantity: number
  total: number
  createdAt: string
}

/** Only available when DEMO_MODE=true; 404 otherwise. */
export type DemoStats = {
  orderCount: number
  stock: number | null
}

export type ApiError = {
  code: string
  message: string
  fields?: Record<string, string>
  orderId?: string
}

export class HttpError extends Error {
  readonly status: number
  readonly error: ApiError | null

  constructor(status: number, error: ApiError | null) {
    super(error?.message ?? `Request failed with status ${status}`)
    this.name = 'HttpError'
    this.status = status
    this.error = error
  }
}

/** Reads `{ error: { code, message, ... } }` from a parsed body, if present. */
export function readApiError(data: unknown): ApiError | null {
  if (typeof data !== 'object' || data === null || !('error' in data)) return null
  const error = (data as { error: unknown }).error
  if (typeof error !== 'object' || error === null) return null
  const { code, message, fields, orderId } = error as Record<string, unknown>
  if (typeof code !== 'string' || typeof message !== 'string') return null
  return {
    code,
    message,
    fields: isStringRecord(fields) ? fields : undefined,
    orderId: typeof orderId === 'string' ? orderId : undefined,
  }
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).every((item) => typeof item === 'string')
  )
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { headers: { Accept: 'application/json' }, signal })
  const data: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new HttpError(response.status, readApiError(data))
  }
  return data as T
}

export function getProduct(id: number, signal?: AbortSignal): Promise<Product> {
  return getJson<Product>(`/api/products/${id}`, signal)
}

export function getOrder(id: string, signal?: AbortSignal): Promise<OrderSummary> {
  return getJson<OrderSummary>(`/api/orders/${encodeURIComponent(id)}`, signal)
}

export function getDemoStats(signal?: AbortSignal): Promise<DemoStats> {
  return getJson<DemoStats>('/api/demo/stats', signal)
}
