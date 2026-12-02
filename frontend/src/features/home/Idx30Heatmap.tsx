import { ArrowRight } from "lucide-react"
import { Link } from "react-router-dom"

import { Delta } from "@/components/common/market"
import { ErrorState, LoadingRows } from "@/components/common/page"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { num } from "@/lib/format"
import type { IndexStock } from "@/lib/types"

function tileTone(change: number | null | undefined) {
  if (change == null || change === 0) return "bg-muted text-foreground ring-border"
  const strength = Math.abs(change)
  if (change > 0) {
    if (strength >= 3) return "bg-gain/30 text-gain ring-gain/40"
    if (strength >= 1) return "bg-gain/20 text-gain ring-gain/30"
    return "bg-gain/10 text-gain ring-gain/20"
  }
  if (strength >= 3) return "bg-loss/30 text-loss ring-loss/40"
  if (strength >= 1) return "bg-loss/20 text-loss ring-loss/30"
  return "bg-loss/10 text-loss ring-loss/20"
}

export function Idx30Heatmap({ stocks, isLoading, error }: {
  stocks: IndexStock[]
  isLoading: boolean
  error: unknown
}) {
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Pergerakan saham IDX30</CardTitle>
        <CardDescription>Perubahan harian tiap saham. Pilih saham untuk melihat detail dan sinyalnya.</CardDescription>
        <CardAction>
          <Button variant="ghost" size="sm" asChild>
            <Link to="/stocks">Semua saham <ArrowRight /></Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {error ? <ErrorState error={error} title="Pergerakan IDX30 belum tersedia" /> : isLoading ? (
          <LoadingRows rows={4} />
        ) : !stocks.length ? (
          <p className="text-sm text-muted-foreground">Belum ada data perubahan untuk saham IDX30.</p>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-2">
            {stocks
              .slice()
              .sort((a, b) => (b.change_percent ?? -Infinity) - (a.change_percent ?? -Infinity))
              .map((stock) => (
                <Link
                  key={stock.symbol}
                  to={`/analyze/${stock.symbol}`}
                  aria-label={`${stock.symbol}${stock.name ? `, ${stock.name}` : ""}, perubahan ${stock.change_percent == null ? "tidak tersedia" : `${num(stock.change_percent, 2)} persen`}. Buka analisis.`}
                  className={`flex min-h-20 flex-col justify-between rounded-lg p-3 ring-1 transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${tileTone(stock.change_percent)}`}
                  title={stock.name ? `${stock.symbol} · ${stock.name}` : stock.symbol}
                >
                  <span className="num font-semibold text-foreground">{stock.symbol}</span>
                  <Delta value={stock.change_percent} className="text-sm font-semibold" />
                </Link>
              ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
