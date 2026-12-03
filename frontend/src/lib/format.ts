/** Number/date formatting in Indonesian conventions (1.234,56). */

const LOCALE = "id-ID"

export function num(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "–"
  return value.toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

export function pct(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "–"
  const sign = value > 0 ? "+" : value < 0 ? "−" : ""
  return `${sign}${num(Math.abs(value), digits)}%`
}

export function idr(value: number | null | undefined): string {
  if (value === null || value === undefined) return "–"
  return `Rp ${num(value)}`
}

/** 758.760.800.780.288 -> "758,8 T" */
export function compact(value: number | null | undefined): string {
  if (value === null || value === undefined) return "–"
  const units: [number, string][] = [[1e12, "T"], [1e9, "M"], [1e6, "jt"], [1e3, "rb"]]
  for (const [size, label] of units) {
    if (Math.abs(value) >= size) return `${num(value / size, 1)} ${label}`
  }
  return num(value)
}

export function polarity(value: number | null | undefined): "gain" | "loss" | "flat" {
  if (!value) return "flat"
  return value > 0 ? "gain" : "loss"
}

export function dateLabel(iso: string | null | undefined): string {
  if (!iso) return "–"
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso)
  return d.toLocaleDateString(LOCALE, { day: "numeric", month: "short", year: "numeric" })
}

export function dateTimeLabel(iso: string | null | undefined): string {
  if (!iso) return "–"
  return new Date(iso).toLocaleString(LOCALE, { dateStyle: "medium", timeStyle: "short" })
}

export function todayIso(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function shiftIso(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00`)
  d.setDate(d.getDate() + days)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
