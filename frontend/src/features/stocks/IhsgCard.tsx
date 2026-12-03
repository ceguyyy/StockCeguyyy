import { useQuery } from "@tanstack/react-query"
import { ArrowRight } from "lucide-react"
import { Link } from "react-router-dom"
import { useState } from "react"

import { Delta } from "@/components/common/market"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { api } from "@/lib/api"
import { compact, dateLabel, num, polarity } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { IndexSnapshot } from "@/lib/types"

const SPARK_W = 240
const SPARK_H = 56
const POLARITY_STROKE = { gain: "text-gain", loss: "text-loss", flat: "text-muted-foreground" } as const

/** 3-month close line; hover shows the date and close under the pointer. */
function Sparkline({ history, trend }: { history: IndexSnapshot["history"]; trend: number | null }) {
  const [hover, setHover] = useState<number | null>(null)
  const series = history.slice(-63)
  if (series.length < 2) return null
  const closes = series.map((h) => h.close)
  const min = Math.min(...closes)
  const max = Math.max(...closes)
  const x = (i: number) => (i / (history.length - 1)) * SPARK_W
  const y = (v: number) => SPARK_H - 2 - ((v - min) / (max - min || 1)) * (SPARK_H - 4)
  const line = closes.map((c, i) => `${x(i).toFixed(1)},${y(c).toFixed(1)}`).join(" ")
  const point = hover === null ? null : series[hover]

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    setHover(Math.round(ratio * (history.length - 1)))
  }

  return (
    <div className="w-full sm:w-60">
      <svg
        viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
        className={cn("h-14 w-full overflow-visible", POLARITY_STROKE[polarity(trend)])}
        preserveAspectRatio="none"
        role="img"
        aria-label={`IHSG 3 bulan: dari ${num(closes[0])} ke ${num(closes.at(-1))}`}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
      >
        <polyline points={line} fill="none" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        {hover !== null && (
          <>
            <line x1={x(hover)} x2={x(hover)} y1={0} y2={SPARK_H} className="stroke-border" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            <circle cx={x(hover)} cy={y(closes[hover])} r={3} fill="currentColor" className="stroke-card" strokeWidth={2} vectorEffect="non-scaling-stroke" />
          </>
        )}
      </svg>
      <div className="num flex justify-between text-xs text-muted-foreground">
        {point ? (
          <span>{dateLabel(point.date)} · <span className="text-foreground">{num(point.close, 2)}</span></span>
        ) : (
          <>
            <span>3 bulan</span>
            <Delta value={trend} className="text-xs" />
          </>
        )}
      </div>
    </div>
  )
}

/** IHSG summary shown under the Stocks page title. */
export function IhsgCard() {
  const { data, error, isLoading } = useQuery({
    queryKey: ["market", "ihsg"],
    queryFn: () => api.get<IndexSnapshot>("/api/market/ihsg"),
    staleTime: 5 * 60_000,
  })

  if (error) {
    return <p className="mb-4 text-sm text-muted-foreground">IHSG belum bisa dimuat ({error.message}). Coba muat ulang sebentar lagi.</p>
  }
  return (
    <Link to="/market/ihsg" aria-label="Buka detail IHSG" className="group block rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring">
    <Card className="mb-4 py-4 transition-colors group-hover:bg-muted/30">
      <CardContent className="flex flex-wrap items-center gap-x-8 gap-y-4">
        <div className="min-w-44">
          <div className="text-xs font-medium tracking-widest text-muted-foreground uppercase">IHSG</div>
          {isLoading || !data ? (
            <Skeleton className="mt-1 h-8 w-40" />
          ) : (
            <>
              <div className="num text-3xl font-semibold tracking-tight">{num(data.price, 2)}</div>
              <div className="flex items-center gap-2 text-sm">
                <Delta value={data.change_percent} />
                <span className={cn("num", POLARITY_STROKE[polarity(data.change)])}>
                  {data.change === null ? "" : `${data.change > 0 ? "+" : ""}${num(data.change, 2)}`}
                </span>
              </div>
            </>
          )}
        </div>
        {data && (
          <>
            <dl className="num grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 text-sm">
              <dt className="text-muted-foreground">Buka</dt><dd className="text-right">{num(data.open, 2)}</dd>
              <dt className="text-muted-foreground">Tertinggi</dt><dd className="text-right">{num(data.high, 2)}</dd>
              <dt className="text-muted-foreground">Terendah</dt><dd className="text-right">{num(data.low, 2)}</dd>
            </dl>
            <dl className="num grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 text-sm">
              <dt className="text-muted-foreground">Tutup kemarin</dt><dd className="text-right">{num(data.previous_close, 2)}</dd>
              <dt className="text-muted-foreground">Volume</dt><dd className="text-right">{compact(data.volume)}</dd>
              <dt className="text-muted-foreground">Data per</dt><dd className="text-right">{dateLabel(data.date)}</dd>
            </dl>
            <div className="ml-auto w-full sm:w-auto">
              <Sparkline history={data.history} trend={data.period_change_percent} />
            </div>
            <span className="ml-auto inline-flex items-center gap-1 text-sm text-muted-foreground group-hover:text-foreground">
              Detail IHSG <ArrowRight className="size-4" />
            </span>
          </>
        )}
      </CardContent>
    </Card>
    </Link>
  )
}
