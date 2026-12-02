import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react"
import { memo, useCallback, useDeferredValue, useMemo, useState } from "react"
import { Area, Brush, CartesianGrid, ComposedChart, ErrorBar, Line, ReferenceLine, XAxis, YAxis } from "recharts"

import { Button } from "@/components/ui/button"
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart"
import { dateLabel, num } from "@/lib/format"
import type { ForecastPoint } from "@/lib/types"
import { cn } from "@/lib/utils"

export interface PricePoint {
  date: string
  close: number
}

/** Trading-day windows for the timeframe buttons. */
export const TIMEFRAMES = [
  { id: "1m", label: "1B", bars: 21 },
  { id: "3m", label: "3B", bars: 63 },
  { id: "6m", label: "6B", bars: 126 },
  { id: "1y", label: "1T", bars: 252 },
  { id: "3y", label: "3T", bars: 756 },
  { id: "all", label: "Semua", bars: Infinity },
] as const
export type TimeframeId = (typeof TIMEFRAMES)[number]["id"]

const MIN_BARS = 10
const ZOOM_STEP = 2
/** Above this many visible points, draw straight segments: much cheaper than curves, and indistinguishable. */
const SMOOTH_CURVE_MAX_POINTS = 300
const NAVIGATOR_HEIGHT = 64

interface PriceChartProps {
  data: PricePoint[]
  /** H+1..H+N forecast drawn after the last close as a dashed line with its band. */
  forecast?: ForecastPoint[]
  /**
   * A forecast made earlier (from a backdate analysis), drawn from its start date
   * over the real prices so you can see how it turned out.
   */
  pastForecast?: PastForecast | null
  /** The AI's target price: a dot with its range at the target date, joined to the close it started from. */
  aiTarget?: AiTarget | null
  /** Optional vertical marker (e.g. the backdate analysis date). */
  markerDate?: string
  markerLabel?: string
  height?: number
  /** Initial timeframe; the user can then zoom, pan and switch. */
  defaultTimeframe?: TimeframeId
  /** Called when a timeframe button is pressed (e.g. to keep it in the URL). */
  onTimeframeChange?: (tf: TimeframeId) => void
}

export interface PastForecast {
  /** Date of the close the forecast started from. */
  from: string
  points: ForecastPoint[]
}

export interface AiTarget {
  /** Trading date of the AI analysis (the line starts at that close). */
  from: string
  /** Date of the close the target is for. */
  date: string
  price: number
  low?: number | null
  high?: number | null
}

interface Row {
  date: string
  close?: number
  forecast?: number
  band?: [number, number]
  past?: number
  pastBand?: [number, number]
  aiLine?: number
  aiTarget?: number
  /** Distance from the target down to the low and up to the high, for the error bar. */
  aiErr?: [number, number]
  aiLow?: number
  aiHigh?: number
}

const config = {
  close: { label: "Penutupan", color: "var(--chart-1)" },
  forecast: { label: "Prediksi", color: "var(--chart-1)" },
  band: { label: "Rentang 80%", color: "var(--chart-1)" },
  past: { label: "Prediksi backdate", color: "var(--chart-4)" },
  pastBand: { label: "Rentang backdate", color: "var(--chart-4)" },
  aiTarget: { label: "Target AI", color: "var(--chart-5)" },
  aiLine: { label: "Arah AI", color: "var(--chart-5)" },
} satisfies ChartConfig

const shortDate = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString("id-ID", { day: "numeric", month: "short" })

/**
 * One row per date: real closes, plus the live forecast after the last close and
 * an optional past forecast laid over the closes it predicted. A forecast date that
 * falls inside the price data but has no close (an exchange holiday) is skipped;
 * dates after the data are appended.
 */
function buildRows(data: PricePoint[], forecast?: ForecastPoint[], past?: PastForecast | null, ai?: AiTarget | null): Row[] {
  const byDate = new Map<string, Row>(data.map((d) => [d.date, { date: d.date, close: d.close }]))
  const lastDate = data.at(-1)?.date
  if (!lastDate) return []
  const put = (date: string, patch: Partial<Row>) => {
    const row = byDate.get(date)
    if (!row && date <= lastDate) return
    byDate.set(date, { ...(row ?? { date }), ...patch })
  }
  if (forecast?.length) {
    const close = byDate.get(lastDate)!.close!
    put(lastDate, { forecast: close, band: [close, close] })
    forecast.forEach((f) => put(f.date, { forecast: f.price, band: [f.low, f.high] }))
  }
  const anchor = past ? byDate.get(past.from)?.close : undefined
  if (past?.points.length && anchor != null) {
    put(past.from, { past: anchor, pastBand: [anchor, anchor] })
    past.points.forEach((p) => put(p.date, { past: p.price, pastBand: [p.low, p.high] }))
  }
  if (ai) {
    const start = byDate.get(ai.from)?.close
    if (start != null && ai.from !== ai.date) put(ai.from, { aiLine: start })
    const hasRange = ai.low != null && ai.high != null
    put(ai.date, {
      aiLine: ai.price,
      aiTarget: ai.price,
      ...(hasRange ? { aiErr: [ai.price - ai.low!, ai.high! - ai.price], aiLow: ai.low!, aiHigh: ai.high! } : {}),
    })
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
}

interface Range {
  start: number
  end: number
}

/** Window of the last `bars` history rows, always including any forecast rows after them. */
function rangeFor(bars: number, historyLen: number, total: number): Range {
  return { start: Math.max(0, historyLen - Math.min(bars, historyLen)), end: total - 1 }
}

function yDomain(rows: Row[]): [number, number] {
  const values = rows
    .flatMap((r) => [r.close, r.forecast, ...(r.band ?? []), r.past, ...(r.pastBand ?? []), r.aiTarget, r.aiLow, r.aiHigh])
    .filter((v): v is number => v != null)
  if (!values.length) return [0, 1]
  const min = Math.min(...values)
  const max = Math.max(...values)
  const pad = (max - min) * 0.08 || max * 0.02
  return [Math.max(0, min - pad), max + pad]
}

function TooltipValue({ name, value, row }: { name: string; value: unknown; row?: Row }) {
  const range = name === "aiTarget" && row?.aiLow != null && row.aiHigh != null ? ` (${num(row.aiLow)} – ${num(row.aiHigh)})` : ""
  const text = Array.isArray(value) ? `${num(Number(value[0]))} – ${num(Number(value[1]))}` : `${num(Number(value))}${range}`
  const label = config[name as keyof typeof config]?.label ?? name
  return (
    <div className="flex w-full justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span className="num font-medium">Rp {text}</span>
    </div>
  )
}

interface MainChartProps {
  rows: Row[]
  hasForecast: boolean
  hasPast: boolean
  hasAi: boolean
  markerDate?: string
  markerLabel?: string
  height: number
}

/**
 * The big chart. It only gets the visible rows and is memoized, so while the
 * navigator is dragged it re-renders at low priority (useDeferredValue below)
 * and never blocks the drag itself.
 */
const MainChart = memo(function MainChart({ rows, hasForecast, hasPast, hasAi, markerDate, markerLabel, height }: MainChartProps) {
  const curve = rows.length > SMOOTH_CURVE_MAX_POINTS ? "linear" : "monotone"
  const showMarker = markerDate && rows.some((r) => r.date === markerDate)
  return (
    <ChartContainer config={config} className="w-full" style={{ height }}>
      <ComposedChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id="fillClose" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="var(--color-close)" stopOpacity={0.25} />
            <stop offset="95%" stopColor="var(--color-close)" stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={48} tickFormatter={shortDate} />
        <YAxis width={64} tickLine={false} axisLine={false} domain={yDomain(rows)} allowDataOverflow tickFormatter={(v: number) => num(v)} />
        <ChartTooltip
          cursor={{ strokeDasharray: "3 3" }}
          isAnimationActive={false}
          content={
            <ChartTooltipContent
              labelFormatter={(_, payload) => dateLabel(String(payload?.[0]?.payload?.date ?? ""))}
              formatter={(value, name, item) => <TooltipValue name={String(name)} value={value} row={item?.payload as Row | undefined} />}
            />
          }
        />
        {showMarker && (
          <ReferenceLine
            x={markerDate}
            stroke="var(--foreground)"
            strokeDasharray="4 4"
            label={{ value: markerLabel ?? "", position: "insideTopLeft", fill: "var(--muted-foreground)", fontSize: 11 }}
          />
        )}
        <Area
          dataKey="close"
          type={curve}
          stroke="var(--color-close)"
          strokeWidth={2}
          fill="url(#fillClose)"
          dot={false}
          activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--background)" }}
          isAnimationActive={false}
          connectNulls={false}
        />
        {hasPast && (
          <>
            <Area dataKey="pastBand" type="monotone" stroke="none" fill="var(--color-past)" fillOpacity={0.12} isAnimationActive={false} activeDot={false} connectNulls />
            <Line
              dataKey="past"
              type="monotone"
              stroke="var(--color-past)"
              strokeWidth={2}
              strokeDasharray="2 3"
              dot={false}
              activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--background)" }}
              isAnimationActive={false}
              connectNulls
            />
          </>
        )}
        {hasForecast && (
          <>
            <Area dataKey="band" type="monotone" stroke="none" fill="var(--color-band)" fillOpacity={0.12} isAnimationActive={false} activeDot={false} />
            <Line
              dataKey="forecast"
              type="monotone"
              stroke="var(--color-forecast)"
              strokeWidth={2}
              strokeDasharray="5 4"
              dot={{ r: 2.5, strokeWidth: 0, fill: "var(--color-forecast)" }}
              activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--background)" }}
              isAnimationActive={false}
            />
          </>
        )}
        {hasAi && (
          <>
            <Line
              dataKey="aiLine"
              type="linear"
              stroke="var(--color-aiLine)"
              strokeWidth={1.5}
              strokeDasharray="1 4"
              strokeLinecap="round"
              dot={false}
              activeDot={false}
              tooltipType="none"
              isAnimationActive={false}
              connectNulls
            />
            <Line
              dataKey="aiTarget"
              stroke="none"
              dot={{ r: 5, strokeWidth: 2, stroke: "var(--background)", fill: "var(--color-aiTarget)" }}
              activeDot={{ r: 6, strokeWidth: 2, stroke: "var(--background)", fill: "var(--color-aiTarget)" }}
              isAnimationActive={false}
            >
              <ErrorBar dataKey="aiErr" width={10} strokeWidth={2} stroke="var(--color-aiTarget)" direction="y" />
            </Line>
          </>
        )}
      </ComposedChart>
    </ChartContainer>
  )
})

interface NavigatorProps {
  rows: Row[]
  start: number
  end: number
  onChange: (range: Range) => void
}

/** Whole history as a thin line with a draggable window; cheap, so dragging stays at full frame rate. */
const Navigator = memo(function Navigator({ rows, start, end, onChange }: NavigatorProps) {
  return (
    <ChartContainer config={config} className="w-full aspect-auto" style={{ height: NAVIGATOR_HEIGHT }}>
      <ComposedChart data={rows} margin={{ top: 0, right: 8, bottom: 0, left: 64 }}>
        <XAxis dataKey="date" hide />
        <YAxis hide domain={["dataMin", "dataMax"]} />
        <Area dataKey="close" type="linear" stroke="var(--muted-foreground)" strokeOpacity={0.6} strokeWidth={1} fill="var(--muted)" dot={false} activeDot={false} isAnimationActive={false} />
        <Line dataKey="forecast" type="linear" stroke="var(--muted-foreground)" strokeDasharray="3 3" strokeWidth={1} dot={false} activeDot={false} isAnimationActive={false} />
        <Brush
          dataKey="date"
          height={24}
          travellerWidth={10}
          startIndex={start}
          endIndex={end}
          tickFormatter={shortDate}
          stroke="var(--primary)"
          fill="var(--background)"
          onChange={(r) => {
            if (r.startIndex === undefined || r.endIndex === undefined) return
            onChange({ start: r.startIndex, end: r.endIndex })
          }}
        />
      </ComposedChart>
    </ChartContainer>
  )
})

/** Close-price chart with timeframe buttons, zoom in/out and a draggable range navigator. */
export function PriceChart({
  data,
  forecast,
  pastForecast,
  aiTarget,
  markerDate,
  markerLabel,
  height = 300,
  defaultTimeframe = "all",
  onTimeframeChange,
}: PriceChartProps) {
  const rows = useMemo(() => buildRows(data, forecast, pastForecast, aiTarget), [data, forecast, pastForecast, aiTarget])
  const total = rows.length
  const defaultBars = TIMEFRAMES.find((t) => t.id === defaultTimeframe)?.bars ?? Infinity
  const [timeframe, setTimeframe] = useState<TimeframeId | null>(defaultTimeframe)
  const [range, setRange] = useState<Range>(() => rangeFor(defaultBars, data.length, total))

  // Keep the window valid if the data changes length (e.g. a refetch).
  const start = Math.min(range.start, Math.max(0, total - 1))
  const end = Math.min(Math.max(range.end, start), total - 1)
  const span = end - start + 1
  // The navigator follows the pointer immediately; the big chart catches up when React has time.
  const deferredStart = useDeferredValue(start)
  const deferredEnd = useDeferredValue(end)
  const visible = useMemo(() => rows.slice(deferredStart, deferredEnd + 1), [rows, deferredStart, deferredEnd])
  const onBrush = useCallback((r: Range) => {
    setTimeframe(null)
    setRange(r)
  }, [])

  const pickTimeframe = (id: TimeframeId, bars: number) => {
    setTimeframe(id)
    setRange(rangeFor(bars, data.length, total))
    onTimeframeChange?.(id)
  }

  const zoom = (factor: number) => {
    const next = Math.round(span / factor)
    const size = Math.min(total, Math.max(MIN_BARS, next))
    const center = Math.round((start + end) / 2)
    let s = Math.max(0, center - Math.floor(size / 2))
    const e = Math.min(total - 1, s + size - 1)
    s = Math.max(0, e - size + 1)
    setTimeframe(null)
    setRange({ start: s, end: e })
  }

  if (!total) return null

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1" role="group" aria-label="Rentang waktu">
          {TIMEFRAMES.filter((t) => t.bars === Infinity || t.bars < data.length + t.bars / 2).map((t) => (
            <Button
              key={t.id}
              size="sm"
              variant={timeframe === t.id ? "secondary" : "ghost"}
              className={cn("h-7 px-2.5 text-xs", timeframe === t.id && "font-semibold")}
              aria-pressed={timeframe === t.id}
              onClick={() => pickTimeframe(t.id, t.bars)}
            >
              {t.label}
            </Button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <span className="num mr-1 text-xs text-muted-foreground">{span} hari bursa</span>
          <Button size="icon" variant="ghost" className="size-7" onClick={() => zoom(ZOOM_STEP)} disabled={span <= MIN_BARS} aria-label="Perbesar">
            <ZoomIn />
          </Button>
          <Button size="icon" variant="ghost" className="size-7" onClick={() => zoom(1 / ZOOM_STEP)} disabled={span >= total} aria-label="Perkecil">
            <ZoomOut />
          </Button>
          <Button size="icon" variant="ghost" className="size-7" onClick={() => pickTimeframe("all", Infinity)} aria-label="Tampilkan semua">
            <RotateCcw />
          </Button>
        </div>
      </div>

      <MainChart rows={visible} hasForecast={!!forecast?.length} hasPast={!!pastForecast?.points.length} hasAi={!!aiTarget} markerDate={markerDate} markerLabel={markerLabel} height={height} />
      <Navigator rows={rows} start={start} end={end} onChange={onBrush} />
    </div>
  )
}
