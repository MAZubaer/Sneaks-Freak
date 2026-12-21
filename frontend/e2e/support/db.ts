// The TEST database, through a test-only PHP script (no reset endpoint in the API).
// The script reads TEST_DATABASE_URL itself; no database URL passes through Node.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('../../../backend/tests/browser/db.php', import.meta.url))

export type DbState = {
  orders: number
  stock: number
  orderIds: string[]
}

/** Every order's total, the product price and the rate limit rows per IP address. */
export type DbDetails = {
  orders: { id: string; quantity: number; total: number }[]
  price: number
  rateLimitRows: Record<string, number>
}

function run(...args: string[]): DbState {
  return runJson<DbState>(...args)
}

function runJson<T>(...args: string[]): T {
  try {
    const output = execFileSync('php', [SCRIPT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return JSON.parse(output) as T
  } catch (error) {
    // The script's own message (already free of any URL part) explains why.
    const stderr = (error as { stderr?: string }).stderr?.trim()
    throw new Error(stderr || 'backend/tests/browser/db.php failed', { cause: error })
  }
}

export function applySchema(): void {
  run('schema')
}

/** No orders and no rate limit rows; product 1 at ৳1,850 with this stock. */
export function resetDatabase(stock = 50): DbState {
  return run('reset', String(stock))
}

export function setStock(stock: number): DbState {
  return run('stock', String(stock))
}

export function dbState(): DbState {
  return run('state')
}

export function setPrice(price: number): DbState {
  return run('price', String(price))
}

export function dbDetails(): DbDetails {
  return runJson<DbDetails>('details')
}

/** n orders of 1 pair from 127.0.0.1, written as the API would (orders, rate limit rows, stock). */
export function seedOrdersFromLocalhost(count: number): DbState {
  return run('seed-orders', String(count))
}
