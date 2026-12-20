import type { ReactNode } from 'react'
import { Link } from 'react-router'

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-stone-50 text-stone-900 dark:bg-stone-950 dark:text-stone-100">
      <header className="border-b border-stone-200 dark:border-stone-800">
        <div className="mx-auto flex max-w-5xl flex-col gap-0.5 px-4 py-4 sm:flex-row sm:items-baseline sm:justify-between">
          <Link
            to="/"
            className="text-2xl font-black tracking-tight text-orange-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500 dark:text-orange-400"
          >
            Sneaks Freak
          </Link>
          <p className="text-sm text-stone-600 dark:text-stone-400">
            Freaky about sneakers. Strict about orders.
          </p>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6 sm:py-10">{children}</main>
    </div>
  )
}
