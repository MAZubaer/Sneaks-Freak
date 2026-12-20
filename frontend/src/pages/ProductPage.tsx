import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import Layout from '../components/Layout.tsx'
import OrderForm from '../components/OrderForm.tsx'
import SneakerArt from '../components/SneakerArt.tsx'
import { getDemoStats, getProduct, HttpError, type DemoStats, type Product } from '../lib/api.ts'
import { formatTaka } from '../lib/format.ts'

const PRODUCT_ID = 1

// Loaded only when demo mode is on, so its code never runs otherwise.
const DemoPanel = lazy(() => import('../components/DemoPanel.tsx'))

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; product: Product }
  | { status: 'missing' }
  | { status: 'error' }

export default function ProductPage() {
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [reloads, setReloads] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    getProduct(PRODUCT_ID, controller.signal)
      .then((product) => setState({ status: 'ready', product }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setState(error instanceof HttpError && error.status === 404 ? { status: 'missing' } : { status: 'error' })
      })
    return () => controller.abort()
  }, [reloads])

  // Demo tools appear only when the stats endpoint works (DEMO_MODE=true).
  // One request; when it is a 404, nothing else demo-related runs.
  const [demoStats, setDemoStats] = useState<DemoStats | null>(null)

  // Demo mode only: keep the "pairs left" badge in step with the panel's live stock.
  const applyDemoStock = useCallback((stats: DemoStats) => {
    const stock = stats.stock
    if (stock === null) return
    setState((current) =>
      current.status === 'ready' && current.product.stock !== stock
        ? { status: 'ready', product: { ...current.product, stock } }
        : current,
    )
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    getDemoStats(controller.signal)
      .then((stats) => {
        setDemoStats(stats)
        applyDemoStock(stats)
      })
      .catch(() => {
        // 404 (demo mode off) or unavailable: no demo tools.
      })
    return () => controller.abort()
  }, [applyDemoStock])

  // Reload quietly: keep showing the product (and the form) while it loads.
  const reload = () => setReloads((n) => n + 1)
  const showProduct = (product: Product) => setState({ status: 'ready', product })

  return (
    <Layout>
      <div className="grid gap-8 md:grid-cols-2 md:gap-12">
        <div className="rounded-3xl bg-orange-100 p-6 sm:p-10 md:self-start dark:bg-stone-500">
          <SneakerArt className="h-auto w-full" />
        </div>

        <section aria-labelledby="product-name">
          {state.status === 'loading' && (
            <p role="status" className="text-stone-600 dark:text-stone-400">
              Loading sneakers…
            </p>
          )}

          {state.status === 'missing' && (
            <p role="alert" className="text-red-700 dark:text-red-300">
              Sorry, this product is no longer available.
            </p>
          )}

          {state.status === 'error' && (
            <div role="alert" className="space-y-3">
              <p className="text-red-700 dark:text-red-300">We couldn't load the product.</p>
              <button
                type="button"
                onClick={() => {
                  setState({ status: 'loading' })
                  reload()
                }}
                className="h-12 rounded-lg border border-stone-300 px-4 font-semibold hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800"
              >
                Try again
              </button>
            </div>
          )}

          {state.status === 'ready' && (
            <>
              <h1 id="product-name" className="text-3xl font-black tracking-tight sm:text-4xl">
                {state.product.name}
              </h1>
              <p className="mt-2 text-lg text-stone-700 dark:text-stone-300">
                Everyday white canvas sneakers, Size 42
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <p className="text-3xl font-bold">
                  {formatTaka(state.product.price)}
                  <span className="sr-only"> per pair</span>
                </p>
                {state.product.stock > 0 ? (
                  <p className="rounded-full bg-emerald-100 px-3 py-1 text-sm font-semibold text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">
                    {state.product.stock} {state.product.stock === 1 ? 'pair' : 'pairs'} left
                  </p>
                ) : (
                  <p className="rounded-full bg-red-100 px-3 py-1 text-sm font-semibold text-red-900 dark:bg-red-950 dark:text-red-200">
                    Sold out
                  </p>
                )}
              </div>

              <div className="mt-8">
                <OrderForm product={state.product} onStockChanged={reload} onProductLoaded={showProduct} />
              </div>
            </>
          )}
        </section>
      </div>

      {demoStats && (
        <Suspense fallback={null}>
          <DemoPanel initial={demoStats} onStats={applyDemoStock} />
        </Suspense>
      )}
    </Layout>
  )
}
