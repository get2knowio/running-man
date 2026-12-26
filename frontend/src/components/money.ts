import type { Basis } from '../../../shared/spend'

/** Micro-dollars as dollars. Small amounts keep the places that make them more than "$0.00". */
export function formatMoney(micros: number): string {
  const dollars = micros / 1_000_000
  const places = micros !== 0 && Math.abs(dollars) < 0.01 ? 4 : 2
  const text = Math.abs(dollars).toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })
  return `${dollars < 0 ? '-' : ''}$${text}`
}

/** A rate per minute: up to six places, without trailing zeros beyond the third. */
export function formatRate(micros: number): string {
  const text = (micros / 1_000_000).toFixed(6).replace(/0{1,3}$/, '')
  return `$${text} a minute`
}

export const formatMinutes = (minutes: number) => `${minutes.toLocaleString('en-US')} ${minutes === 1 ? 'minute' : 'minutes'}`

/** "3 minutes", "2 hours 5 minutes", "4 days 1 hour". */
export function formatDuration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  const unit = (count: number, name: string) => `${count} ${name}${count === 1 ? '' : 's'}`
  if (minutes < 1) return 'less than a minute'
  if (minutes < 60) return unit(minutes, 'minute')
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return minutes % 60 ? `${unit(hours, 'hour')} ${unit(minutes % 60, 'minute')}` : unit(hours, 'hour')
  const days = Math.floor(hours / 24)
  return hours % 24 ? `${unit(days, 'day')} ${unit(hours % 24, 'hour')}` : unit(days, 'day')
}

export const BASIS: Record<Basis, string> = {
  reported: 'reported',
  entered: 'entered by hand',
  estimate: 'estimate',
  unknown: 'unknown',
}

/** Dollars typed by the operator, as whole micro-dollars; null when it is not an amount. */
export function microsFromInput(text: string): number | null {
  const trimmed = text.trim().replace(/^\$/, '')
  if (!/^\d+(\.\d{1,6})?$/.test(trimmed)) return null
  const [whole, fraction = ''] = trimmed.split('.')
  const micros = Number(whole) * 1_000_000 + Number(fraction.padEnd(6, '0'))
  return Number.isSafeInteger(micros) ? micros : null
}

export const inputFromMicros = (micros: number | null) => (micros === null ? '' : (micros / 1_000_000).toFixed(6).replace(/\.?0+$/, ''))

export const ARCH: Record<string, string> = { arm64: 'arm64', x64: 'x64', unstated: 'not stated' }
