import { useEffect, useEffectEvent, useId, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { getProduct, type Product } from '../lib/api.ts'
import { formatPairs, formatTaka } from '../lib/format.ts'
import {
  checkByKey,
  clearAttempt,
  confirmDuplicate,
  confirmNewTotal,
  loadAttempt,
  newAttempt,
  RESEND_WINDOW_MS,
  saveAttempt,
  sendWithRetries,
  type Attempt,
  type OrderResult,
} from '../lib/orderClient.ts'

const MAX_QUANTITY = 10
const FIELD_NAMES = ['name', 'phone', 'quantity'] as const
type FieldName = (typeof FIELD_NAMES)[number]

/**
 * idle → sending → retrying → success (navigates away) / failed ("Check my order").
 * Also: checking (looking up a saved attempt by key, or reloading a changed
 * price), confirm-duplicate, confirm-price (the price changed: order at the
 * new total?) and stale (a saved attempt older than 10 minutes: finish or
 * discard it).
 */
type Phase = 'idle' | 'checking' | 'sending' | 'retrying' | 'failed' | 'confirm-duplicate' | 'confirm-price' | 'stale'

type Message = { tone: 'info' | 'warn' | 'error'; text: string } | null

const messageClass = {
  info: 'rounded-lg border border-stone-200 bg-white p-3 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-200',
  warn: 'rounded-lg border border-amber-300 bg-amber-50 p-3 font-semibold text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100',
  error: 'rounded-lg border border-red-300 bg-red-50 p-3 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200',
}

const secondaryButton =
  'h-12 rounded-lg border border-stone-300 px-4 font-semibold hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500 dark:border-stone-700 dark:hover:bg-stone-800'
const primaryButton =
  'h-12 rounded-lg bg-orange-600 px-4 font-semibold text-white hover:bg-orange-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500'

type Props = {
  product: Product
  /** Called when the server says the stock changed, so the page can reload it. */
  onStockChanged: () => void
  /** Called with the product reloaded after a price change, so the page shows it. */
  onProductLoaded: (product: Product) => void
}

export default function OrderForm({ product, onStockChanged, onProductLoaded }: Props) {
  const navigate = useNavigate()
  const id = useId()

  // An attempt saved before a refresh (or in another tab), read once.
  const [saved] = useState(loadAttempt)

  const [name, setName] = useState(saved?.body.name ?? '')
  const [phone, setPhone] = useState(saved?.body.phone ?? '')
  const [quantity, setQuantity] = useState(saved?.body.quantity ?? 1)
  const [phase, setPhase] = useState<Phase>(saved ? 'checking' : 'idle')
  /** The new total the customer is asked to confirm after a price change. */
  const [newTotal, setNewTotal] = useState<number | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldName, string>>>({})
  const [message, setMessage] = useState<Message>(
    saved ? { tone: 'info', text: 'Checking your earlier order…' } : null,
  )

  // Synchronous locks: state updates are not visible until the next render,
  // so rapid clicks could slip through a state-only check.
  const lockRef = useRef(saved !== null) // an attempt is in progress
  const busyRef = useRef(false) // a send or check is running
  const attemptRef = useRef<Attempt | null>(saved)
  const mountedRef = useRef(false)
  const recoveryStartedRef = useRef(false)

  const nameRef = useRef<HTMLInputElement>(null)
  const phoneRef = useRef<HTMLInputElement>(null)
  const firstActionRef = useRef<HTMLButtonElement>(null)

  const soldOut = product.stock <= 0
  const maxQuantity = Math.max(1, Math.min(MAX_QUANTITY, product.stock))
  const pairs = Math.min(quantity, maxQuantity)
  const total = product.price * pairs
  const locked = phase !== 'idle' || soldOut

  /** Forgets the attempt and unlocks the form. */
  function releaseAttempt() {
    if (attemptRef.current) clearAttempt(attemptRef.current.key)
    attemptRef.current = null
    lockRef.current = false
    setPhase('idle')
  }

  /** Forgets the attempt and shows the order. The form stays locked. */
  function showOrder(orderId: string) {
    if (attemptRef.current) clearAttempt(attemptRef.current.key)
    attemptRef.current = null
    navigate(`/orders/${orderId}`, { replace: true })
  }

  function focusFirstAction() {
    requestAnimationFrame(() => firstActionRef.current?.focus())
  }

  async function send(attempt: Attempt) {
    if (busyRef.current) return
    busyRef.current = true
    attemptRef.current = attempt
    saveAttempt(attempt) // saved before sending, so a refresh can recover it
    setPhase('sending')
    setFieldErrors({})
    setMessage({ tone: 'info', text: 'Placing your order…' })

    const result = await sendWithRetries(attempt, {
      onRetrying: () => {
        if (!mountedRef.current) return
        setPhase('retrying')
        setMessage({ tone: 'info', text: 'Connection problem. Retrying…' })
      },
      // Stop if the customer left the page; the attempt stays saved.
      shouldStop: () => !mountedRef.current,
    })
    busyRef.current = false
    if (!mountedRef.current || result.kind === 'stopped') return
    handleResult(result)
  }

  function handleResult(result: OrderResult) {
    switch (result.kind) {
      case 'success':
      case 'key-reused':
        showOrder(result.orderId)
        return
      case 'invalid': {
        releaseAttempt()
        const fields: Partial<Record<FieldName, string>> = {}
        for (const field of FIELD_NAMES) {
          if (result.fields[field]) fields[field] = result.fields[field]
        }
        const other = Object.entries(result.fields)
          .filter(([field]) => !(FIELD_NAMES as readonly string[]).includes(field))
          .map(([, text]) => text)
        setFieldErrors(fields)
        setMessage({ tone: 'error', text: [result.message, ...other].join(' ') })
        if (fields.name) nameRef.current?.focus()
        else if (fields.phone) phoneRef.current?.focus()
        return
      }
      case 'not-found':
        releaseAttempt()
        setMessage({ tone: 'error', text: result.message })
        return
      case 'out-of-stock':
        releaseAttempt()
        setMessage({ tone: 'error', text: result.message })
        onStockChanged()
        return
      case 'rate-limited':
        // Never retried: nothing was saved for this attempt.
        releaseAttempt()
        setMessage({ tone: 'error', text: result.message })
        return
      case 'price-changed':
        void reloadPrice()
        return
      case 'possible-duplicate':
        // Keep the attempt and its key: "yes" resends the same attempt.
        setPhase('confirm-duplicate')
        setMessage({ tone: 'warn', text: result.message })
        focusFirstAction()
        return
      case 'failed':
        // All retries failed. Keep the attempt and its key.
        setPhase('failed')
        setMessage({
          tone: 'error',
          text: "We couldn't confirm your order yet. Your order details are saved, so checking again won't create a second order.",
        })
        focusFirstAction()
        return
    }
  }

  /** After PRICE_CHANGED: loads the new price and asks the customer to confirm the new total. */
  async function reloadPrice() {
    const attempt = attemptRef.current
    if (!attempt || busyRef.current) return
    busyRef.current = true
    setPhase('checking')
    setMessage({ tone: 'info', text: 'The price has changed. Loading the new price…' })
    let fresh: Product
    try {
      fresh = await getProduct(attempt.body.productId)
    } catch {
      busyRef.current = false
      if (!mountedRef.current) return
      releaseAttempt()
      setMessage({
        tone: 'error',
        text: "The price has changed, but we couldn't load the new price. No order was placed. Please reload the page.",
      })
      return
    }
    busyRef.current = false
    if (!mountedRef.current) return

    onProductLoaded(fresh)
    const total = fresh.price * attempt.body.quantity
    setNewTotal(total)
    setPhase('confirm-price')
    setMessage({
      tone: 'warn',
      text: `The price has changed to ${formatTaka(fresh.price)} a pair. Your new total is ${formatTaka(total)} for ${formatPairs(attempt.body.quantity)}. Order at the new price?`,
    })
    focusFirstAction()
  }

  /** Looks up the saved attempt by key, then shows the order, resends it or asks. */
  async function recover() {
    const attempt = attemptRef.current
    if (!attempt || busyRef.current) return
    busyRef.current = true
    const check = await checkByKey(attempt.key)
    busyRef.current = false
    if (!mountedRef.current) return

    if (check.kind === 'found') {
      showOrder(check.orderId)
    } else if (check.kind === 'failed') {
      setPhase('failed')
      setMessage({
        tone: 'error',
        text: "We couldn't check your order. Your order details are saved, so checking again won't create a second order.",
      })
      focusFirstAction()
    } else if (Date.now() - attempt.createdAt < RESEND_WINDOW_MS) {
      await send(attempt)
    } else {
      setPhase('stale')
      setMessage({
        tone: 'warn',
        text: "You started this order more than 10 minutes ago, but it didn't go through. Finish it or discard it?",
      })
      focusFirstAction()
    }
  }

  // On page load with a saved attempt: keep the form locked and check by key.
  const startRecovery = useEffectEvent(() => {
    if (recoveryStartedRef.current || !attemptRef.current) return
    recoveryStartedRef.current = true
    void recover()
  })

  useEffect(() => {
    mountedRef.current = true
    startRecovery()
    return () => {
      mountedRef.current = false
    }
  }, [])

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (lockRef.current || soldOut) return
    lockRef.current = true
    void send(newAttempt({ productId: product.id, quantity: pairs, name, phone, total }))
  }

  function handleConfirmPrice() {
    if (phase !== 'confirm-price' || !attemptRef.current || newTotal === null) return
    void send(confirmNewTotal(attemptRef.current, newTotal))
  }

  function handleDeclinePrice() {
    if (phase !== 'confirm-price') return
    releaseAttempt()
    setMessage({ tone: 'info', text: 'No order was placed. The new price is shown above.' })
  }

  function handleOrderAgain() {
    if (phase !== 'confirm-duplicate' || !attemptRef.current) return
    void send(confirmDuplicate(attemptRef.current))
  }

  function handleDontOrderAgain() {
    if (phase !== 'confirm-duplicate') return
    releaseAttempt()
    setMessage({ tone: 'info', text: 'No new order was placed.' })
  }

  function handleCheckMyOrder() {
    if (phase !== 'failed' || busyRef.current) return
    setPhase('checking')
    setMessage({ tone: 'info', text: 'Checking your order…' })
    void recover()
  }

  function handleFinish() {
    if (phase !== 'stale' || !attemptRef.current) return
    // Same key and details; the new time lets a later refresh resend it.
    void send({ ...attemptRef.current, createdAt: Date.now() })
  }

  function handleDiscard() {
    if (phase !== 'stale') return
    releaseAttempt()
    setMessage({ tone: 'info', text: 'Your earlier order was discarded. No order was placed.' })
  }

  function clearFieldError(field: FieldName) {
    if (!fieldErrors[field]) return
    setFieldErrors((current) => {
      const next = { ...current }
      delete next[field]
      return next
    })
  }

  const buttonLabel =
    phase === 'checking'
      ? 'Checking your order…'
      : phase === 'sending'
        ? 'Placing order…'
        : phase === 'retrying'
          ? 'Retrying…'
          : soldOut
            ? 'Sold out'
            : `Order ${formatPairs(pairs)} · ${formatTaka(total)}`

  const inputClass =
    'block h-12 w-full rounded-lg border bg-white px-3 text-base text-stone-900 placeholder:text-stone-400 ' +
    'focus:outline-2 focus:outline-offset-1 focus:outline-orange-500 disabled:opacity-60 ' +
    'dark:bg-stone-900 dark:text-stone-100 dark:placeholder:text-stone-500'
  const borderFor = (field: FieldName) =>
    fieldErrors[field]
      ? 'border-red-600 dark:border-red-400'
      : 'border-stone-300 dark:border-stone-700'
  const errorClass = 'mt-1 text-sm text-red-700 dark:text-red-300'

  return (
    <form onSubmit={handleSubmit} noValidate aria-busy={phase === 'sending' || phase === 'retrying' || phase === 'checking'} className="space-y-5">
      <fieldset disabled={locked} className="space-y-5">
        <legend className="sr-only">Your details</legend>

        <div>
          <label htmlFor={`${id}-name`} className="mb-1 block font-medium">
            Name
          </label>
          <input
            ref={nameRef}
            id={`${id}-name`}
            name="name"
            autoComplete="name"
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              clearFieldError('name')
            }}
            aria-invalid={fieldErrors.name ? true : undefined}
            aria-describedby={fieldErrors.name ? `${id}-name-error` : undefined}
            className={`${inputClass} ${borderFor('name')}`}
          />
          {fieldErrors.name && (
            <p id={`${id}-name-error`} className={errorClass}>
              {fieldErrors.name}
            </p>
          )}
        </div>

        <div>
          <label htmlFor={`${id}-phone`} className="mb-1 block font-medium">
            Phone
          </label>
          <input
            ref={phoneRef}
            id={`${id}-phone`}
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="01XXXXXXXXX"
            value={phone}
            onChange={(e) => {
              setPhone(e.target.value)
              clearFieldError('phone')
            }}
            aria-invalid={fieldErrors.phone ? true : undefined}
            aria-describedby={`${id}-phone-hint${fieldErrors.phone ? ` ${id}-phone-error` : ''}`}
            className={`${inputClass} ${borderFor('phone')}`}
          />
          <p id={`${id}-phone-hint`} className="mt-1 text-sm text-stone-600 dark:text-stone-400">
            Bangladeshi mobile number.
          </p>
          {fieldErrors.phone && (
            <p id={`${id}-phone-error`} className={errorClass}>
              {fieldErrors.phone}
            </p>
          )}
        </div>

        <div>
          <label htmlFor={`${id}-quantity`} className="mb-1 block font-medium">
            Quantity (pairs)
          </label>
          <div className="flex items-center gap-3">
            <button
              type="button"
              aria-label="Fewer pairs"
              onClick={() => {
                setQuantity(Math.max(1, pairs - 1))
                clearFieldError('quantity')
              }}
              disabled={pairs <= 1}
              className="grid size-12 place-items-center rounded-lg border border-stone-300 text-2xl font-bold hover:bg-stone-100 disabled:opacity-40 dark:border-stone-700 dark:hover:bg-stone-800"
            >
              −
            </button>
            <select
              id={`${id}-quantity`}
              name="quantity"
              value={pairs}
              onChange={(e) => {
                setQuantity(Number(e.target.value))
                clearFieldError('quantity')
              }}
              aria-invalid={fieldErrors.quantity ? true : undefined}
              aria-describedby={fieldErrors.quantity ? `${id}-quantity-error` : undefined}
              className={`${inputClass} ${borderFor('quantity')} w-24 text-center`}
            >
              {Array.from({ length: maxQuantity }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label="More pairs"
              onClick={() => {
                setQuantity(Math.min(maxQuantity, pairs + 1))
                clearFieldError('quantity')
              }}
              disabled={pairs >= maxQuantity}
              className="grid size-12 place-items-center rounded-lg border border-stone-300 text-2xl font-bold hover:bg-stone-100 disabled:opacity-40 dark:border-stone-700 dark:hover:bg-stone-800"
            >
              +
            </button>
          </div>
          {fieldErrors.quantity && (
            <p id={`${id}-quantity-error`} className={errorClass}>
              {fieldErrors.quantity}
            </p>
          )}
        </div>

        <button
          type="submit"
          className="h-14 w-full rounded-xl bg-orange-600 px-4 text-lg font-bold text-white shadow-sm hover:bg-orange-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500 disabled:cursor-not-allowed disabled:bg-stone-400 dark:disabled:bg-stone-700"
        >
          {buttonLabel}
        </button>
      </fieldset>

      {/* Text only, and always in the page, so screen readers announce every change. */}
      <div role="status" aria-live="polite" aria-atomic="true">
        {message && <p className={messageClass[message.tone]}>{message.text}</p>}
      </div>

      {phase === 'confirm-duplicate' && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <button ref={firstActionRef} type="button" onClick={handleOrderAgain} className={primaryButton}>
            Yes, order again
          </button>
          <button type="button" onClick={handleDontOrderAgain} className={secondaryButton}>
            No, don't order
          </button>
        </div>
      )}
      {phase === 'confirm-price' && newTotal !== null && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <button ref={firstActionRef} type="button" onClick={handleConfirmPrice} className={primaryButton}>
            Yes, order for {formatTaka(newTotal)}
          </button>
          <button type="button" onClick={handleDeclinePrice} className={secondaryButton}>
            No, don't order
          </button>
        </div>
      )}
      {phase === 'stale' && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <button ref={firstActionRef} type="button" onClick={handleFinish} className={primaryButton}>
            Finish my order
          </button>
          <button type="button" onClick={handleDiscard} className={secondaryButton}>
            Discard it
          </button>
        </div>
      )}
      {phase === 'failed' && (
        <button ref={firstActionRef} type="button" onClick={handleCheckMyOrder} className={`${primaryButton} w-full`}>
          Check my order
        </button>
      )}
    </form>
  )
}
