import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react"
import { memo, useCallback, useDeferredValue, useMemo, useRef, useState } from "react"
import { Area, Bar, BarChart, Brush, CartesianGrid, ComposedChart, ErrorBar, Line, LineChart, ReferenceDot, ReferenceLine, XAxis, YAxis } from "recharts"

import { Button } from "@/components/ui/button"
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart"
import { dateLabel, num } from "@/lib/format"
import type { ForecastPoint } from "@/lib/types"
import { cn } from "@/lib/utils"

export interface PricePoint {
  date: string
  close?: number
  volume?: number
  ma20?: number | null
  ma50?: number | null
  ma200?: number | null
  bollingerUpper?: number | null
  bollingerMiddle?: number | null
  bollingerLower?: number | null
  rsi?: number | null
  macd?: number | null
  macdSignal?: number | null
  macdHistogram?: number | null
}

/** Extend the latest MA slope for 20 weekdays as a visual reference, not a price forecast. */
export function projectMovingAverages(data: PricePoint[], horizon = 20): PricePoint[] {
  const periods = ["ma20", "ma50", "ma200"] as const
  const last = data.at(-1)
  if (!last) return data
  const samples = periods.map((key) => data.filter((row) => row[key] != null).slice(-20))
  const dates: string[] = []
  const cursor = new Date(`${last.date}T12:00:00`)
  while (dates.length < horizon) {
    cursor.setDate(cursor.getDate() + 1)
    if (cursor.getDay() !== 0 && cursor.getDay() !== 6) dates.push(cursor.toISOString().slice(0, 10))
  }
  return [...data, ...dates.map((date, step) => {
    const point: PricePoint = { date }
    periods.forEach((key, index) => {
      const values = samples[index]
      if (!values.length) return
      const slope = values.length < 2 ? 0 : (values.at(-1)![key]! - values[0][key]!) / (values.length - 1)
      point[key] = values.at(-1)![key]! + slope * (step + 1)
    })
    return point
  })]
}

export interface ChartEvent {
  id: string
  date: string
  type: "dividend" | "news" | "corporate" | "technical"
  title: string
  detail?: string
  url?: string
}

/** Trading-day windows for the timeframe buttons. */
export const TIMEFRAMES = [
  { id: "1d", label: "Hari ini", shortLabel: "1H", bars: 1 },
  { id: "1w", label: "1 minggu", shortLabel: "1Mgg", bars: 5 },
  { id: "1m", label: "1 bulan", shortLabel: "1Bln", bars: 21 },
  { id: "3m", label: "3 bulan", shortLabel: "3Bln", bars: 63 },
  { id: "6m", label: "6 bulan", shortLabel: "6Bln", bars: 126 },
  { id: "1y", label: "1 tahun", shortLabel: "1T", bars: 252 },
  { id: "2y", label: "2 tahun", shortLabel: "2T", bars: 504 },
  { id: "3y", label: "3 tahun", shortLabel: "3T", bars: 756 },
  { id: "5y", label: "5 tahun", shortLabel: "5T", bars: 1260 },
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
  /** News and corporate events mapped to the nearest trading session. */
  events?: ChartEvent[]
  /** Moving averages are calculated from the daily close series. */
  movingAverages?: { ma20?: boolean; ma50?: boolean; ma200?: boolean }
  onMovingAverageToggle?: (key: "ma20" | "ma50" | "ma200") => void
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
  volume?: number
  ma20?: number | null
  ma50?: number | null
  ma200?: number | null
  bollingerUpper?: number | null
  bollingerMiddle?: number | null
  bollingerLower?: number | null
  rsi?: number | null
  macd?: number | null
  macdSignal?: number | null
  macdHistogram?: number | null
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
  events?: ChartEvent[]
}

const config = {
  close: { label: "Penutupan", color: "var(--chart-1)" },
  forecast: { label: "Prediksi", color: "var(--chart-1)" },
  band: { label: "Rentang 80%", color: "var(--chart-1)" },
  past: { label: "Prediksi backdate", color: "var(--chart-4)" },
  pastBand: { label: "Rentang backdate", color: "var(--chart-4)" },
  aiTarget: { label: "Target AI", color: "var(--chart-5)" },
  aiLine: { label: "Arah AI", color: "var(--chart-5)" },
  ma20: { label: "MA 20", color: "var(--chart-2)" },
  ma50: { label: "MA 50", color: "var(--chart-4)" },
  ma200: { label: "MA 200", color: "var(--chart-3)" },
  bollingerUpper: { label: "Bollinger atas", color: "var(--chart-5)" },
  bollingerMiddle: { label: "Bollinger tengah", color: "var(--chart-4)" },
  bollingerLower: { label: "Bollinger bawah", color: "var(--chart-5)" },
  rsi: { label: "RSI 14", color: "var(--chart-2)" },
  macd: { label: "MACD", color: "var(--chart-1)" },
  macdSignal: { label: "MACD Signal", color: "var(--chart-4)" },
  macdHistogram: { label: "MACD Histogram", color: "var(--chart-2)" },
  volume: { label: "Volume", color: "var(--chart-3)" },
} satisfies ChartConfig

const shortDate = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString("id-ID", { day: "numeric", month: "short" })

/**
 * One row per date: real closes, plus the live forecast after the last close and
 * an optional past forecast laid over the closes it predicted. A forecast date that
 * falls inside the price data but has no close (an exchange holiday) is skipped;
 * dates after the data are appended.
 */
function buildRows(data: PricePoint[], forecast?: ForecastPoint[], past?: PastForecast | null, ai?: AiTarget | null, events: ChartEvent[] = []): Row[] {
  const byDate = new Map<string, Row>(data.map((d) => [d.date, { ...d }]))
  const lastDate = data.at(-1)?.date
  if (!lastDate) return []
  const tradingDates = data.map((row) => row.date)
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
  for (const event of events) {
    if (!event.date || event.date < (tradingDates[0] ?? "")) continue
    if (event.date > lastDate && (Date.parse(`${event.date}T00:00:00`) - Date.parse(`${lastDate}T00:00:00`)) / 86_400_000 > 3) continue
    const exact = byDate.get(event.date)
    let target = event.date
    if (!exact) {
      target = tradingDates.reduce((best, current) => Math.abs(Date.parse(`${current}T00:00:00`) - Date.parse(`${event.date}T00:00:00`)) < Math.abs(Date.parse(`${best}T00:00:00`) - Date.parse(`${event.date}T00:00:00`)) ? current : best, tradingDates[0])
      const distance = Math.abs(Date.parse(`${target}T00:00:00`) - Date.parse(`${event.date}T00:00:00`)) / 86_400_000
      if (distance > 3) continue
    }
    const row = byDate.get(target)
    if (row) row.events = [...(row.events ?? []), event]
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

function yDomain(rows: Row[], movingAverages?: { ma20?: boolean; ma50?: boolean; ma200?: boolean }, showBollinger = false): [number, number] {
  const values = rows
    .flatMap((r) => [r.close, r.forecast, ...(r.band ?? []), r.past, ...(r.pastBand ?? []), r.aiTarget, r.aiLow, r.aiHigh, ...(movingAverages?.ma20 ? [r.ma20] : []), ...(movingAverages?.ma50 ? [r.ma50] : []), ...(movingAverages?.ma200 ? [r.ma200] : []), ...(showBollinger ? [r.bollingerUpper, r.bollingerMiddle, r.bollingerLower] : [])])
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
  movingAverages?: { ma20?: boolean; ma50?: boolean; ma200?: boolean }
  showBollinger?: boolean
}

/**
 * The big chart. It only gets the visible rows and is memoized, so while the
 * navigator is dragged it re-renders at low priority (useDeferredValue below)
 * and never blocks the drag itself.
 */
const MainChart = memo(function MainChart({ rows, hasForecast, hasPast, hasAi, markerDate, markerLabel, height, movingAverages, showBollinger }: MainChartProps) {
  const curve = rows.length > SMOOTH_CURVE_MAX_POINTS ? "linear" : "monotone"
  const showMarker = markerDate && rows.some((r) => r.date === markerDate)
  const chartRootRef = useRef<HTMLDivElement>(null)
  const pointerPositionRef = useRef<{ x: number; y: number } | null>(null)
  const hideEventTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [hoveredEvent, setHoveredEvent] = useState<{ row: Row; x: number; y: number } | null>(null)
  const chartHeight = height ?? 360
  const cancelEventHide = () => {
    if (hideEventTimer.current) clearTimeout(hideEventTimer.current)
    hideEventTimer.current = null
  }
  const scheduleEventHide = () => {
    cancelEventHide()
    hideEventTimer.current = setTimeout(() => setHoveredEvent(null), 450)
  }
  const showRowEvents = (row: Row) => {
    cancelEventHide()
    const bounds = chartRootRef.current?.getBoundingClientRect()
    const pointer = pointerPositionRef.current
    setHoveredEvent({
      row,
      x: pointer?.x ?? (bounds?.width ?? 0) / 2,
      y: pointer?.y ?? (bounds?.height ?? 0) / 2,
    })
  }
  return (
    <div ref={chartRootRef} className="relative w-full" style={{ height: chartHeight }} onMouseMove={(event) => { const bounds = event.currentTarget.getBoundingClientRect(); pointerPositionRef.current = { x: event.clientX - bounds.left, y: event.clientY - bounds.top } }} onMouseLeave={scheduleEventHide}>
    <ChartContainer config={config} className="h-full w-full" style={{ height: "100%" }}>
      <ComposedChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id="fillClose" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="var(--color-close)" stopOpacity={0.25} />
            <stop offset="95%" stopColor="var(--color-close)" stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={48} tickFormatter={shortDate} />
        <YAxis width={64} tickLine={false} axisLine={false} domain={yDomain(rows, movingAverages, showBollinger)} allowDataOverflow tickFormatter={(v: number) => num(v)} />
        <ChartTooltip
          cursor={{ strokeDasharray: "3 3" }}
          isAnimationActive={false}
          wrapperStyle={{ pointerEvents: "auto" }}
          content={
            <ChartTooltipContent
              labelFormatter={(_, payload) => {
                const row = payload?.[0]?.payload as Row | undefined
                return dateLabel(String(row?.date ?? ""))
              }}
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
        {rows.filter((row) => row.events?.length && row.close != null).map((row) => {
          const kinds = new Set(row.events!.map((event) => event.type))
          const fill = kinds.has("dividend") ? "var(--chart-4)" : kinds.has("news") ? "var(--chart-5)" : kinds.has("technical") ? "var(--chart-1)" : "var(--chart-2)"
          const label = row.events!.length > 1 ? String(row.events!.length) : kinds.has("dividend") ? "D" : kinds.has("news") ? "B" : kinds.has("technical") ? "T" : "A"
          return <ReferenceDot key={`event-${row.date}`} x={row.date} y={row.close} r={5} fill={fill} stroke="var(--background)" strokeWidth={2} label={{ value: label, position: "top", fill, fontSize: 10, fontWeight: 700 }} onMouseEnter={() => showRowEvents(row)} onMouseLeave={scheduleEventHide} onClick={() => showRowEvents(row)} />
        })}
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
        {movingAverages?.ma20 && <Line dataKey="ma20" type="monotone" stroke="var(--color-ma20)" strokeWidth={1.5} dot={false} activeDot={{ r: 3 }} isAnimationActive={false} connectNulls />}
        {movingAverages?.ma50 && <Line dataKey="ma50" type="monotone" stroke="var(--color-ma50)" strokeWidth={1.5} dot={false} activeDot={{ r: 3 }} isAnimationActive={false} connectNulls />}
        {movingAverages?.ma200 && <Line dataKey="ma200" type="monotone" stroke="var(--color-ma200)" strokeWidth={1.5} dot={false} activeDot={{ r: 3 }} isAnimationActive={false} connectNulls />}
        {showBollinger && <>
          <Line dataKey="bollingerUpper" type="monotone" stroke="var(--color-bollingerUpper)" strokeWidth={1} strokeDasharray="3 3" dot={false} activeDot={false} isAnimationActive={false} connectNulls />
          <Line dataKey="bollingerMiddle" type="monotone" stroke="var(--color-bollingerMiddle)" strokeWidth={1} dot={false} activeDot={false} isAnimationActive={false} connectNulls />
          <Line dataKey="bollingerLower" type="monotone" stroke="var(--color-bollingerLower)" strokeWidth={1} strokeDasharray="3 3" dot={false} activeDot={false} isAnimationActive={false} connectNulls />
        </>}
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
    {hoveredEvent && <div
      className="absolute z-30 w-[min(20rem,calc(100%-1rem))] rounded-lg border bg-popover p-3 text-popover-foreground shadow-xl"
      style={{
        left: Math.max(8, Math.min(hoveredEvent.x + 12, chartRootRef.current ? chartRootRef.current.clientWidth - 328 : 8)),
        top: Math.max(8, Math.min(hoveredEvent.y - 24, chartHeight - 172)),
      }}
      onMouseEnter={cancelEventHide}
      onMouseLeave={scheduleEventHide}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="mb-2 flex items-center justify-between gap-2"><span className="text-xs text-muted-foreground">{dateLabel(hoveredEvent.row.date)} · {hoveredEvent.row.events?.length ?? 0} peristiwa</span><button type="button" aria-label="Tutup peristiwa" className="rounded px-1 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => setHoveredEvent(null)}>×</button></div>
      <div className="max-h-44 space-y-2 overflow-y-auto">{hoveredEvent.row.events?.map((event) => <div key={event.id} className="min-w-0 border-t pt-2 first:border-t-0 first:pt-0"><p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{event.type === "dividend" ? "Dividen" : event.type === "news" ? "Berita" : event.type === "technical" ? "Teknikal" : "Aksi emiten"}</p>{event.url ? <a href={event.url} target="_blank" rel="noopener noreferrer" className="mt-0.5 block break-words text-sm font-medium underline underline-offset-2 hover:text-primary">{event.title}</a> : <p className="mt-0.5 break-words text-sm font-medium">{event.title}</p>}{event.detail && <p className="mt-1 break-words text-xs text-muted-foreground">{event.detail}</p>}</div>)}</div>
    </div>}
    </div>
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
  events,
  movingAverages,
  onMovingAverageToggle,
  forecast,
  pastForecast,
  aiTarget,
  markerDate,
  markerLabel,
  height = 300,
  defaultTimeframe = "all",
  onTimeframeChange,
}: PriceChartProps) {
  const rows = useMemo(() => buildRows(data, forecast, pastForecast, aiTarget, events), [data, forecast, pastForecast, aiTarget, events])
  const [localMovingAverages, setLocalMovingAverages] = useState({ ma20: true, ma50: true, ma200: true })
  const [showBollinger, setShowBollinger] = useState(true)
  const [showRsi, setShowRsi] = useState(false)
  const [showMacd, setShowMacd] = useState(false)
  const [showVolume, setShowVolume] = useState(false)
  const hasBollinger = data.some((point) => point.bollingerUpper != null)
  const hasRsi = data.some((point) => point.rsi != null)
  const hasMacd = data.some((point) => point.macd != null)
  const hasVolume = data.some((point) => point.volume != null)
  const latestIndicators = data.at(-1)
  const activeMovingAverages = movingAverages ?? localMovingAverages
  const toggleMovingAverage = (key: "ma20" | "ma50" | "ma200") => {
    if (movingAverages) onMovingAverageToggle?.(key)
    else setLocalMovingAverages((current) => ({ ...current, [key]: !current[key] }))
  }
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
  const eventKinds = new Set(visible.flatMap((row) => row.events?.map((event) => event.type) ?? []))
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
          {TIMEFRAMES.map((t) => (
            <Button
              key={t.id}
              size="sm"
              variant={timeframe === t.id ? "secondary" : "ghost"}
              className={cn("h-7 px-2.5 text-xs", timeframe === t.id && "font-semibold")}
              aria-pressed={timeframe === t.id}
              title={t.label}
              onClick={() => pickTimeframe(t.id, t.bars)}
            >
              {"shortLabel" in t ? t.shortLabel : t.label}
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

      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Rata-rata bergerak">
        {([ ["ma20", "MA 20", "bg-chart-2"], ["ma50", "MA 50", "bg-chart-4"], ["ma200", "MA 200", "bg-chart-3"] ] as const).map(([key, label, dotClass]) => (
          <Button key={key} size="sm" variant={activeMovingAverages[key] ? "secondary" : "ghost"} className="h-7 px-2 text-xs" aria-pressed={activeMovingAverages[key]} onClick={() => toggleMovingAverage(key)}>
            <span className={cn("size-2 rounded-full", dotClass)} />{label}
          </Button>
        ))}
      </div>
      {(hasBollinger || hasRsi || hasMacd || hasVolume) && <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Indikator teknikal">
        {hasBollinger && <Button size="sm" variant={showBollinger ? "secondary" : "ghost"} className="h-7 px-2 text-xs" aria-pressed={showBollinger} onClick={() => setShowBollinger((value) => !value)}>Bollinger Bands (20, 2)</Button>}
        {hasRsi && <Button size="sm" variant={showRsi ? "secondary" : "ghost"} className="h-7 px-2 text-xs" aria-pressed={showRsi} onClick={() => setShowRsi((value) => !value)}>RSI 14</Button>}
        {hasMacd && <Button size="sm" variant={showMacd ? "secondary" : "ghost"} className="h-7 px-2 text-xs" aria-pressed={showMacd} onClick={() => setShowMacd((value) => !value)}>MACD</Button>}
        {hasVolume && <Button size="sm" variant={showVolume ? "secondary" : "ghost"} className="h-7 px-2 text-xs" aria-pressed={showVolume} onClick={() => setShowVolume((value) => !value)}>Volume</Button>}
      </div>}
      <MainChart rows={visible} hasForecast={!!forecast?.length} hasPast={!!pastForecast?.points.length} hasAi={!!aiTarget} markerDate={markerDate} markerLabel={markerLabel} height={height} movingAverages={activeMovingAverages} showBollinger={showBollinger && hasBollinger} />
      {showRsi && hasRsi && <div className="space-y-1"><p className="text-xs text-muted-foreground">RSI 14 · terakhir <span className="num font-medium text-foreground">{num(latestIndicators?.rsi, 1)}</span> · garis panduan 30 / 70</p><ChartContainer config={config} className="w-full" style={{ height: 150 }}>
        <LineChart data={visible} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} strokeDasharray="3 3" />
          <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={48} tickFormatter={shortDate} />
          <YAxis width={64} domain={[0, 100]} ticks={[0, 30, 50, 70, 100]} tickLine={false} axisLine={false} />
          <ReferenceLine y={70} stroke="var(--chart-5)" strokeDasharray="4 4" />
          <ReferenceLine y={30} stroke="var(--chart-2)" strokeDasharray="4 4" />
          <ChartTooltip content={<ChartTooltipContent labelFormatter={(_, payload) => dateLabel(String((payload?.[0]?.payload as Row | undefined)?.date ?? ""))} />} />
          <Line dataKey="rsi" type="monotone" stroke="var(--color-rsi)" strokeWidth={1.6} dot={false} isAnimationActive={false} connectNulls />
        </LineChart>
      </ChartContainer></div>}
      {showMacd && hasMacd && <div className="space-y-1"><p className="text-xs text-muted-foreground">MACD (12, 26, 9) · terakhir <span className="num font-medium text-foreground">{num(latestIndicators?.macd, 2)}</span> · signal <span className="num font-medium text-foreground">{num(latestIndicators?.macdSignal, 2)}</span></p><ChartContainer config={config} className="w-full" style={{ height: 150 }}>
        <ComposedChart data={visible} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} strokeDasharray="3 3" />
          <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={48} tickFormatter={shortDate} />
          <YAxis width={64} tickLine={false} axisLine={false} tickFormatter={(value: number) => num(value, 2)} />
          <ReferenceLine y={0} stroke="var(--border)" />
          <ChartTooltip content={<ChartTooltipContent labelFormatter={(_, payload) => dateLabel(String((payload?.[0]?.payload as Row | undefined)?.date ?? ""))} />} />
          <Bar dataKey="macdHistogram" fill="var(--color-macdHistogram)" opacity={0.5} isAnimationActive={false} />
          <Line dataKey="macd" type="monotone" stroke="var(--color-macd)" strokeWidth={1.5} dot={false} isAnimationActive={false} connectNulls />
          <Line dataKey="macdSignal" type="monotone" stroke="var(--color-macdSignal)" strokeWidth={1.5} dot={false} isAnimationActive={false} connectNulls />
        </ComposedChart>
      </ChartContainer></div>}
      {showVolume && hasVolume && <div className="space-y-1"><p className="text-xs text-muted-foreground">Volume transaksi harian · terakhir <span className="num font-medium text-foreground">{num(latestIndicators?.volume)}</span></p><ChartContainer config={config} className="w-full" style={{ height: 140 }}>
        <BarChart data={visible} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} strokeDasharray="3 3" />
          <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={48} tickFormatter={shortDate} />
          <YAxis width={64} tickLine={false} axisLine={false} tickFormatter={(value: number) => num(value)} />
          <ChartTooltip content={<ChartTooltipContent labelFormatter={(_, payload) => dateLabel(String((payload?.[0]?.payload as Row | undefined)?.date ?? ""))} />} />
          <Bar dataKey="volume" fill="var(--color-volume)" opacity={0.7} isAnimationActive={false} />
        </BarChart>
      </ChartContainer></div>}
      {eventKinds.size > 0 && <div className="flex flex-wrap gap-x-4 gap-y-1 px-1 text-xs text-muted-foreground" aria-label="Legenda peristiwa grafik">
        {eventKinds.has("dividend") && <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-chart-4" /> D · Dividen</span>}
        {eventKinds.has("news") && <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-chart-5" /> B · Berita</span>}
        {eventKinds.has("corporate") && <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-chart-2" /> A · Aksi emiten</span>}
        {eventKinds.has("technical") && <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-chart-1" /> T · Sinyal teknikal</span>}
      </div>}
      <Navigator rows={rows} start={start} end={end} onChange={onBrush} />
    </div>
  )
}
