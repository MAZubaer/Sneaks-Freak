import { useId, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import type { Product } from '../lib/api.ts'
import { formatPairs, formatTaka } from '../lib/format.ts'
import { confirmDuplicate, newAttempt, sendAttempt, type Attempt } from '../lib/orderClient.ts'

const MAX_QUANTITY = 10
const FIELD_NAMES = ['name', 'phone', 'quantity'] as const
type FieldName = (typeof FIELD_NAMES)[number]

/** idle → sending → success (navigates away) / failed; plus the duplicate question. */
type Phase = 'idle' | 'sending' | 'confirm-duplicate' | 'failed'

type Message = { tone: 'info' | 'warn' | 'error'; text: string } | null

const messageClass = {
  info: 'rounded-lg border border-stone-200 bg-white p-3 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-200',
  warn: 'rounded-lg border border-amber-300 bg-amber-50 p-3 font-semibold text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100',
  error: 'rounded-lg border border-red-300 bg-red-50 p-3 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200',
}

type Props = {
  product: Product
  /** Called when the server says the stock changed, so the page can reload it. */
  onStockChanged: () => void
}

export default function OrderForm({ product, onStockChanged }: Props) {
  const navigate = useNavigate()
  const id = useId()

  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [quantity, setQuantity] = useState(1)
  const [phase, setPhase] = useState<Phase>('idle')
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldName, string>>>({})
  const [message, setMessage] = useState<Message>(null)

  // Synchronous locks: state updates are not visible until the next render,
  // so rapid clicks could slip through a state-only check.
  const lockRef = useRef(false) // an attempt is in progress
  const inFlightRef = useRef(false) // a request is on the wire
  const attemptRef = useRef<Attempt | null>(null)

  const nameRef = useRef<HTMLInputElement>(null)
  const phoneRef = useRef<HTMLInputElement>(null)
  const yesRef = useRef<HTMLButtonElement>(null)

  const soldOut = product.stock <= 0
  const maxQuantity = Math.max(1, Math.min(MAX_QUANTITY, product.stock))
  const pairs = Math.min(quantity, maxQuantity)
  const total = product.price * pairs
  const locked = phase !== 'idle' || soldOut

  function releaseAttempt() {
    attemptRef.current = null
    lockRef.current = false
    setPhase('idle')
  }

  async function send(attempt: Attempt) {
    if (inFlightRef.current) return
    inFlightRef.current = true
    attemptRef.current = attempt
    setPhase('sending')
    setFieldErrors({})
    setMessage({ tone: 'info', text: 'Placing your order…' })

    const result = await sendAttempt(attempt)
    inFlightRef.current = false

    switch (result.kind) {
      case 'success':
        attemptRef.current = null
        setMessage({ tone: 'info', text: 'Order placed.' })
        // Keep the form locked: this page is being replaced.
        navigate(`/orders/${result.orderId}`, { replace: true })
        return
      case 'key-reused':
        attemptRef.current = null
        navigate(`/orders/${result.orderId}`, { replace: true })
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
      case 'possible-duplicate':
        // Keep the attempt and its key: "yes" resends the same attempt.
        setPhase('confirm-duplicate')
        setMessage({ tone: 'warn', text: result.message })
        requestAnimationFrame(() => yesRef.current?.focus())
        return
      case 'failed':
        // Keep the attempt and its key, so trying again cannot create a second order.
        setPhase('failed')
        setMessage({ tone: 'error', text: result.message })
        return
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (lockRef.current || soldOut) return
    lockRef.current = true
    void send(newAttempt({ productId: product.id, quantity: pairs, name, phone }))
  }

  function handleOrderAgain() {
    if (phase !== 'confirm-duplicate' || !attemptRef.current) return
    void send(confirmDuplicate(attemptRef.current))
  }

  function handleDontOrderAgain() {
    releaseAttempt()
    setMessage({ tone: 'info', text: 'No new order was placed.' })
  }

  function handleTryAgain() {
    if (phase !== 'failed' || !attemptRef.current) return
    void send(attemptRef.current)
  }

  function clearFieldError(field: FieldName) {
    if (!fieldErrors[field]) return
    setFieldErrors((current) => {
      const next = { ...current }
      delete next[field]
      return next
    })
  }

  const buttonLabel = soldOut
    ? 'Sold out'
    : phase === 'sending'
      ? 'Placing order…'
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
    <form onSubmit={handleSubmit} noValidate aria-busy={phase === 'sending'} className="space-y-5">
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
          <button
            ref={yesRef}
            type="button"
            onClick={handleOrderAgain}
            className="h-12 rounded-lg bg-orange-600 px-4 font-semibold text-white hover:bg-orange-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500"
          >
            Yes, order again
          </button>
          <button
            type="button"
            onClick={handleDontOrderAgain}
            className="h-12 rounded-lg border border-stone-300 px-4 font-semibold hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500 dark:border-stone-700 dark:hover:bg-stone-800"
          >
            No, don't order
          </button>
        </div>
      )}
      {phase === 'failed' && (
        <button
          type="button"
          onClick={handleTryAgain}
          className="h-12 w-full rounded-lg border border-stone-300 px-4 font-semibold hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500 dark:border-stone-700 dark:hover:bg-stone-800"
        >
          Try again
        </button>
      )}
    </form>
  )
}
