const takaNumber = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 })

/** Whole taka, such as "৳3,700". */
export function formatTaka(amount: number): string {
  return `৳${takaNumber.format(amount)}`
}

/** "1 pair", "2 pairs". */
export function formatPairs(quantity: number): string {
  return `${quantity} ${quantity === 1 ? 'pair' : 'pairs'}`
}

const dhakaTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Dhaka',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
})

/** An ISO time shown in Bangladesh time, such as "21 December 2026, 2:45 pm". */
export function formatDhakaTime(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : dhakaTime.format(date)
}
