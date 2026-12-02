import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { shiftIso } from "@/lib/format"
import { cn } from "@/lib/utils"

/** Same limits as core/forecast.py (DEFAULT_HORIZON, MAX_HORIZON). */
export const DEFAULT_FORECAST_DAYS = 7
export const MAX_FORECAST_DAYS = 60

const PRESETS = [
  { days: 7, label: "7 hari" },
  { days: 10, label: "2 mgg" },
  { days: 21, label: "1 bln" },
  { days: 60, label: "3 bln" },
] as const

/** Forecast length from a URL value: whole trading days, 1..MAX, else the default. */
export function parseForecastDays(raw: string | null): number {
  const n = Number(raw)
  return Number.isInteger(n) && n >= 1 && n <= MAX_FORECAST_DAYS ? n : DEFAULT_FORECAST_DAYS
}

const isWeekday = (iso: string) => {
  const day = new Date(`${iso}T00:00:00`).getDay()
  return day !== 0 && day !== 6
}

/** The n-th weekday after `iso` (the backend skips weekends the same way; IDX holidays are not known). */
export function addTradingDays(iso: string, n: number): string {
  let d = iso
  for (let left = n; left > 0; ) {
    d = shiftIso(d, 1)
    if (isWeekday(d)) left--
  }
  return d
}

/** Weekdays after `from` up to and including `to`. */
export function tradingDaysBetween(from: string, to: string): number {
  let count = 0
  for (let d = shiftIso(from, 1); d <= to; d = shiftIso(d, 1)) if (isWeekday(d)) count++
  return count
}

interface ForecastHorizonProps {
  /** Date of the last close the forecast starts from. */
  lastDate: string | undefined
  days: number
  onChange: (days: number) => void
  /** Show the "until" date picker (off when there is no single start date, e.g. a batch). */
  showDate?: boolean
}

/** Pick how far the forecast reaches: a preset or any date up to MAX_FORECAST_DAYS trading days ahead. */
export function ForecastHorizon({ lastDate, days, onChange, showDate = true }: ForecastHorizonProps) {
  const target = lastDate ? addTradingDays(lastDate, days) : ""
  const min = lastDate ? addTradingDays(lastDate, 1) : undefined
  const max = lastDate ? addTradingDays(lastDate, MAX_FORECAST_DAYS) : undefined

  const pickDate = (value: string) => {
    if (!lastDate || !value) return
    const n = tradingDaysBetween(lastDate, value)
    onChange(Math.min(MAX_FORECAST_DAYS, Math.max(1, n)))
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label="Lama prediksi">
        {PRESETS.map((p) => (
          <Button
            key={p.days}
            type="button"
            size="sm"
            variant="ghost"
            className={cn(
              "h-8 px-2.5 text-xs text-muted-foreground hover:bg-background/60",
              days === p.days && "bg-background font-semibold text-foreground shadow-xs hover:bg-background",
            )}
            aria-pressed={days === p.days}
            title={`${p.days} hari bursa`}
            onClick={() => onChange(p.days)}
          >
            {p.label}
          </Button>
        ))}
      </div>
      {showDate && (
        <Input
          type="date"
          aria-label="Prediksi sampai tanggal"
          title="Prediksi sampai tanggal"
          className="num h-9 w-40"
          value={target}
          min={min}
          max={max}
          disabled={!lastDate}
          onChange={(e) => pickDate(e.target.value)}
        />
      )}
    </div>
  )
}
