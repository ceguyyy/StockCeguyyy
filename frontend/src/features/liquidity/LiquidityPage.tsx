import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { ArrowDownWideNarrow, ArrowUpWideNarrow, Search, Waves } from "lucide-react"
import { Link } from "react-router-dom"

import { ErrorState, LoadingRows, PageHeader, Stat } from "@/components/common/page"
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { api } from "@/lib/api"
import { compact, dateTimeLabel, num } from "@/lib/format"
import type { SectorStock, SectorsResponse } from "@/lib/types"

function heatClass(rank: number) {
  if (rank >= 0.8) return "bg-gain/20 hover:bg-gain/25"
  if (rank >= 0.6) return "bg-gain/10 hover:bg-gain/15"
  if (rank >= 0.4) return "bg-muted hover:bg-muted/80"
  if (rank >= 0.2) return "bg-amber-500/10 hover:bg-amber-500/15"
  return "bg-loss/10 hover:bg-loss/15"
}

export function LiquidityPage() {
  const [query, setQuery] = useState("")
  const [sector, setSector] = useState("ALL")
  const [order, setOrder] = useState<"desc" | "asc">("desc")
  const { data, isLoading, error } = useQuery({
    queryKey: ["sectors", "liquidity"],
    queryFn: () => api.get<SectorsResponse>("/api/sectors?prices=true"),
    staleTime: 5 * 60_000,
  })

  const allStocks = useMemo(() => (data?.sectors ?? []).flatMap((group) => group.stocks
    .filter((stock): stock is SectorStock & { price: number; volume: number } => stock.price != null && stock.volume != null && stock.volume > 0)
    .map((stock) => ({ ...stock, sector: group.label, tradedValue: stock.price * stock.volume }))), [data])
  const filtered = useMemo(() => {
    const term = query.trim().toLocaleUpperCase("id-ID")
    return allStocks
      .filter((stock) => sector === "ALL" || stock.sector === sector)
      .filter((stock) => !term || stock.symbol.includes(term) || stock.name.toLocaleUpperCase("id-ID").includes(term))
      .sort((a, b) => order === "desc" ? b.tradedValue - a.tradedValue : a.tradedValue - b.tradedValue)
  }, [allStocks, query, sector, order])

  const sectors = data?.sectors.map((item) => item.label).sort((a, b) => a.localeCompare(b, "id")) ?? []
  const medianValue = allStocks.length ? [...allStocks].sort((a, b) => a.tradedValue - b.tradedValue)[Math.floor(allStocks.length / 2)]?.tradedValue : null
  const averageTurnover = allStocks.length ? allStocks.reduce((sum, stock) => sum + stock.tradedValue, 0) / allStocks.length : null
  const topValue = allStocks.length ? Math.max(...allStocks.map((stock) => stock.tradedValue)) : 0

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Aktivitas pasar"
        title="Heatmap likuiditas"
        description="Temukan saham dengan nilai transaksi harian yang ramai atau relatif tipis. Pilih kotak saham untuk membuka analisisnya."
      />

      {error ? <ErrorState error={error} /> : isLoading || !data ? <LoadingRows rows={8} /> : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat label="Saham dengan data" value={`${allStocks.length} / ${data.total}`} hint="Cakupan saham yang memiliki harga dan volume" />
            <Stat label="Rata-rata nilai transaksi" value={averageTurnover == null ? "–" : `Rp ${compact(averageTurnover)}`} hint="Perkiraan harga terakhir × volume harian" />
            <Stat label="Median nilai transaksi" value={medianValue == null ? "–" : `Rp ${compact(medianValue)}`} hint="Separuh saham berada di bawah nilai ini" />
          </div>

          <Card>
            <CardContent className="space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" aria-label="Skala warna likuiditas">
                  <span>Nilai transaksi relatif:</span>
                  <span className="rounded px-2 py-1 bg-loss/10">Tipis</span>
                  <span className="rounded px-2 py-1 bg-muted">Menengah</span>
                  <span className="rounded px-2 py-1 bg-gain/20">Ramai</span>
                </div>
                <span className="text-xs text-muted-foreground">Pembaruan: {dateTimeLabel(data.prices_fetched_at)}</span>
              </div>

              <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_12rem_auto]">
                <label className="relative min-w-0">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                  <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Cari kode atau nama saham" className="pl-8" aria-label="Cari kode atau nama saham" />
                </label>
                <Select value={sector} onValueChange={setSector}>
                  <SelectTrigger aria-label="Filter sektor"><SelectValue placeholder="Semua sektor" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">Semua sektor</SelectItem>
                    {sectors.map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}
                  </SelectContent>
                </Select>
                <button type="button" onClick={() => setOrder(order === "desc" ? "asc" : "desc")} className="inline-flex h-8 items-center justify-center gap-2 rounded-lg border px-3 text-sm hover:bg-muted" aria-label={order === "desc" ? "Urutkan dari likuiditas terendah" : "Urutkan dari likuiditas tertinggi"}>
                  {order === "desc" ? <ArrowDownWideNarrow className="size-4" /> : <ArrowUpWideNarrow className="size-4" />}
                  {order === "desc" ? "Paling ramai" : "Paling tipis"}
                </button>
              </div>

              {filtered.length ? <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                {filtered.map((stock) => {
                  const rank = topValue ? stock.tradedValue / topValue : 0
                  return <Link key={stock.symbol} to={`/analyze/${stock.symbol}`} className={`group min-w-0 rounded-xl p-3 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${heatClass(rank)}`} title={`${stock.name} · ${stock.sector}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="num truncate font-semibold">{stock.symbol}</div>
                        <div className="truncate text-xs text-muted-foreground">{stock.name}</div>
                      </div>
                      <Waves className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" aria-hidden />
                    </div>
                    <div className="mt-3 space-y-1 border-t border-foreground/10 pt-2">
                      <div className="flex justify-between gap-2 text-xs"><span className="text-muted-foreground">Nilai transaksi*</span><span className="num font-medium">Rp {compact(stock.tradedValue)}</span></div>
                      <div className="flex justify-between gap-2 text-xs"><span className="text-muted-foreground">Volume</span><span className="num">{compact(stock.volume)}</span></div>
                      <div className="truncate text-[11px] text-muted-foreground">{stock.sector} · harga {num(stock.price)}</div>
                    </div>
                  </Link>
                })}
              </div> : <div className="rounded-lg border border-dashed py-12 text-center text-sm text-muted-foreground">Tidak ada saham cocok dengan filter ini.</div>}

              <p className="text-xs leading-relaxed text-muted-foreground">* Nilai transaksi adalah perkiraan dari harga terakhir dikali volume harian, bukan data turnover resmi BEI. Warna membandingkan saham yang datanya tersedia pada tampilan ini. Data harga dan volume bersumber dari Yahoo Finance dan dapat tertunda.</p>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  )
}
