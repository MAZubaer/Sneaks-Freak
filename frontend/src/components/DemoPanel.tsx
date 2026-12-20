// Demo tools. This file is loaded only when GET /api/demo/stats works
// (DEMO_MODE=true). Both switches act in the browser only: the backend has
// no special demo path for orders.

import { useEffect, useId, useState } from 'react'
import { getDemoStats, type DemoStats } from '../lib/api.ts'
import { setReplyInterceptor } from '../lib/orderClient.ts'

const SLOW_DELAY_MS = 3_000
const REFRESH_MS = 2_000

// Kept while moving between pages, so the switches stay as the customer left them.
const settings = { slow: false, drop: false }
// Attempts whose first reply was already dropped: the retry gets through.
const droppedKeys = new Set<string>()

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

type Props = {
  initial: DemoStats
  /** Called with every update, so the page's "pairs left" badge matches. */
  onStats: (stats: DemoStats) => void
}

export default function DemoPanel({ initial, onStats }: Props) {
  const id = useId()
  const [stats, setStats] = useState(initial)
  const [slow, setSlow] = useState(settings.slow)
  const [drop, setDrop] = useState(settings.drop)

  useEffect(() => {
    let active = true
    const refresh = () => {
      getDemoStats()
        .then((next) => {
          if (!active) return
          setStats(next)
          onStats(next)
        })
        .catch(() => {
          // Keep the last numbers; the next refresh tries again.
        })
    }

    const timer = setInterval(refresh, REFRESH_MS)

    setReplyInterceptor(async (key) => {
      if (slow) await sleep(SLOW_DELAY_MS)
      const dropIt = drop && !droppedKeys.has(key)
      if (dropIt) droppedKeys.add(key)
      refresh() // right after each order reply, kept or dropped
      return dropIt ? 'drop' : 'deliver'
    })

    return () => {
      active = false
      clearInterval(timer)
      setReplyInterceptor(null)
    }
  }, [slow, drop, onStats])

  return (
    <aside
      aria-labelledby={`${id}-title`}
      className="mt-10 rounded-2xl border-2 border-dashed border-violet-400 bg-violet-50 p-4 text-violet-950 sm:p-5 md:max-w-md dark:border-violet-600 dark:bg-violet-950 dark:text-violet-100"
    >
      <h2 id={`${id}-title`} className="text-lg font-bold">
        Demo tools
      </h2>
      <p className="mt-1 text-sm text-violet-800 dark:text-violet-300">
        For trying out the shop. Shown only because demo mode is on.
      </p>

      <dl className="mt-4 grid grid-cols-2 gap-3" aria-live="polite">
        <div className="rounded-xl bg-white p-3 dark:bg-violet-900">
          <dt className="text-sm text-violet-800 dark:text-violet-300">Orders</dt>
          <dd className="text-2xl font-black" data-testid="demo-order-count">
            {stats.orderCount}
          </dd>
        </div>
        <div className="rounded-xl bg-white p-3 dark:bg-violet-900">
          <dt className="text-sm text-violet-800 dark:text-violet-300">Stock</dt>
          <dd className="text-2xl font-black" data-testid="demo-stock">
            {stats.stock ?? '–'}
          </dd>
        </div>
      </dl>

      <div className="mt-4 space-y-3">
        <Switch
          id={`${id}-slow`}
          label="Slow network"
          hint="Each order reply arrives 3 seconds late."
          checked={slow}
          onChange={(value) => {
            settings.slow = value
            setSlow(value)
          }}
        />
        <Switch
          id={`${id}-drop`}
          label="Drop response"
          hint="The order is saved, but the browser throws away the first reply."
          checked={drop}
          onChange={(value) => {
            settings.drop = value
            setDrop(value)
          }}
        />
      </div>
    </aside>
  )
}

function Switch(props: {
  id: string
  label: string
  hint: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <div className="flex items-start gap-3">
      <input
        id={props.id}
        type="checkbox"
        role="switch"
        checked={props.checked}
        onChange={(event) => props.onChange(event.target.checked)}
        aria-describedby={`${props.id}-hint`}
        className="mt-1 size-5 shrink-0 accent-violet-600"
      />
      <div>
        <label htmlFor={props.id} className="font-semibold">
          {props.label}
        </label>
        <p id={`${props.id}-hint`} className="text-sm text-violet-800 dark:text-violet-300">
          {props.hint}
        </p>
      </div>
    </div>
  )
}
