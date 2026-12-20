import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import Layout from '../components/Layout.tsx'
import { getOrder, HttpError, type OrderSummary } from '../lib/api.ts'
import { formatDhakaTime, formatPairs, formatTaka } from '../lib/format.ts'

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; order: OrderSummary }
  | { status: 'missing' }
  | { status: 'error' }

export default function OrderPage() {
  const { id = '' } = useParams()
  // Results are stored with the id they belong to, so a new id shows "loading".
  const [result, setResult] = useState<{ id: string; state: LoadState } | null>(null)
  const [reloads, setReloads] = useState(0)
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    getOrder(id, controller.signal)
      .then((order) => setResult({ id, state: { status: 'ready', order } }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        const missing = error instanceof HttpError && error.status === 404
        setResult({ id, state: { status: missing ? 'missing' : 'error' } })
      })
    return () => controller.abort()
  }, [id, reloads])

  const state: LoadState = result?.id === id ? result.state : { status: 'loading' }

  // Move focus to the heading, so screen readers start at the confirmation.
  useEffect(() => {
    if (state.status === 'ready') headingRef.current?.focus()
  }, [state.status])

  const orderAgain = (
    <Link
      to="/"
      className="inline-flex h-12 items-center justify-center rounded-xl bg-orange-600 px-6 font-bold text-white hover:bg-orange-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500"
    >
      Order again
    </Link>
  )

  return (
    <Layout>
      <div className="mx-auto max-w-lg">
        {state.status === 'loading' && (
          <p role="status" className="text-stone-600 dark:text-stone-400">
            Loading your order…
          </p>
        )}

        {state.status === 'missing' && (
          <div role="alert" className="space-y-4">
            <h1 className="text-2xl font-bold">We couldn't find this order</h1>
            {orderAgain}
          </div>
        )}

        {state.status === 'error' && (
          <div role="alert" className="space-y-4">
            <h1 className="text-2xl font-bold">We couldn't load your order</h1>
            <p className="text-stone-700 dark:text-stone-300">Your order is saved. Please try again.</p>
            <button
              type="button"
              onClick={() => {
                setResult(null)
                setReloads((n) => n + 1)
              }}
              className="h-12 rounded-lg border border-stone-300 px-4 font-semibold hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800"
            >
              Try again
            </button>
          </div>
        )}

        {state.status === 'ready' && (
          <section aria-labelledby="order-heading" className="rounded-3xl border border-stone-200 bg-white p-6 shadow-sm sm:p-8 dark:border-stone-800 dark:bg-stone-900">
            <p className="mb-2 text-4xl" aria-hidden="true">
              ✓
            </p>
            <h1 id="order-heading" ref={headingRef} tabIndex={-1} className="text-3xl font-black tracking-tight focus:outline-none">
              Order confirmed
            </h1>
            <p className="mt-2 text-stone-700 dark:text-stone-300">Thank you! We've saved your order.</p>

            <dl className="mt-6 divide-y divide-stone-200 dark:divide-stone-800">
              <Row label="Product" value={state.order.productName} />
              <Row label="Quantity" value={formatPairs(state.order.quantity)} />
              <Row label="Total" value={formatTaka(state.order.total)} />
              <Row label="Ordered" value={`${formatDhakaTime(state.order.createdAt)} (Bangladesh time)`} />
              <Row label="Order number" value={state.order.orderId} mono />
            </dl>

            <div className="mt-8">{orderAgain}</div>
          </section>
        )}
      </div>
    </Layout>
  )
}

function Row({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5 py-3 sm:flex-row sm:justify-between sm:gap-4">
      <dt className="text-sm text-stone-600 dark:text-stone-400">{label}</dt>
      <dd className={`font-semibold sm:text-right ${mono ? 'font-mono text-sm break-all' : ''}`}>{value}</dd>
    </div>
  )
}
