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

function run(...args: string[]): DbState {
  try {
    const output = execFileSync('php', [SCRIPT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return JSON.parse(output) as DbState
  } catch (error) {
    // The script's own message (already free of any URL part) explains why.
    const stderr = (error as { stderr?: string }).stderr?.trim()
    throw new Error(stderr || 'backend/tests/browser/db.php failed', { cause: error })
  }
}

export function applySchema(): void {
  run('schema')
}

/** No orders; product 1 with this stock. */
export function resetDatabase(stock = 50): DbState {
  return run('reset', String(stock))
}

export function setStock(stock: number): DbState {
  return run('stock', String(stock))
}

export function dbState(): DbState {
  return run('state')
}
