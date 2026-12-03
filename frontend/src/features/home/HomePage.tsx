import { useQueries, useQuery } from "@tanstack/react-query"
import { ArrowRight, CalendarClock, Newspaper, Radar } from "lucide-react"
import { Link } from "react-router-dom"
import { useMemo } from "react"

import { Delta, SignalBadge } from "@/components/common/market"
import { EmptyState, ErrorState, LoadingRows, PageHeader, Stat } from "@/components/common/page"
import { LLM_CONFIG_KEY } from "@/components/layout/AppShell"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { api, qs } from "@/lib/api"
import { dateLabel, num } from "@/lib/format"
import type { IndexSnapshot, IndexStock, IndexStocksResponse, LLMConfig, SavedBackdate, Sector, SectorsResponse, SentimentResponse } from "@/lib/types"

import { IhsgCard } from "@/features/stocks/IhsgCard"
import { Idx30Heatmap } from "./Idx30Heatmap"

const MOVERS = 5

interface ScreenerStock {
  symbol: string
  name: string
  price: number | null
  change_percent: number | null
  volume: number | null
  avg_volume_20d: number | null
  rsi_14: number | null
  ma20: number | null
  ma50: number | null
  ma200: number | null
  price_date: string | null
}
interface ScreenerResponse { count: number; stocks: ScreenerStock[] }
interface CalendarItem { id: string; date: string; code: string; description: string; category: string; source_url: string }
interface CalendarResponse { events: CalendarItem[]; reports: CalendarItem[] }
interface ForecastQualityHorizon {
  horizon: number
  forecast_runs: number
  samples: number
  comparison_samples: number
  model_mape_pct: number | null
  baseline_mape_pct: number | null
  model_better_pct: number | null
  direction_hit_pct: number | null
  band_coverage_pct: number | null
}
interface ForecastQualityResponse { source_runs: number; horizons: ForecastQualityHorizon[] }

function currentMonthJakarta(offset = 0) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit" }).formatToParts(new Date())
  const year = Number(parts.find((part) => part.type === "year")?.value)
  const month = Number(parts.find((part) => part.type === "month")?.value)
  const date = new Date(Date.UTC(year, month - 1 + offset, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`
}

function todayJakarta() {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date())
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "00"
  return `${part("year")}-${part("month")}-${part("day")}`
}

function movingAverage(values: number[], period: number) {
  if (values.length < period) return null
  return values.slice(-period).reduce((sum, value) => sum + value, 0) / period
}

function MoverList({ title, stocks }: { title: string; stocks: IndexStock[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {stocks.map((s) => (
            <li key={s.symbol}>
              <Link
                to={`/analyze/${s.symbol}`}
                className="flex items-center justify-between gap-3 py-2 hover:bg-muted/50 -mx-2 px-2 rounded-md"
              >
                <span className="num font-semibold">{s.symbol}</span>
                <span className="num ml-auto text-muted-foreground">{num(s.price)}</span>
                <Delta value={s.change_percent} className="w-20 justify-end" />
              </Link>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

function MarketConditions({ index, sectors }: { index?: IndexSnapshot; sectors?: Sector[] }) {
  const history = index?.history.map((row) => row.close).filter(Number.isFinite) ?? []
  const close = index?.price ?? history.at(-1) ?? null
  const ma50 = movingAverage(history, 50)
  const ma200 = movingAverage(history, 200)
  const all = sectors?.flatMap((sector) => sector.stocks) ?? []
  const changes = all.map((stock) => stock.change_percent).filter((value): value is number => value != null && Number.isFinite(value))
  const up = changes.filter((value) => value > 0).length
  const down = changes.filter((value) => value < 0).length
  const flat = changes.filter((value) => value === 0).length
  const position = (average: number | null) => close == null || average == null ? "Belum cukup data" : close >= average ? "Di atas" : "Di bawah"
  return <Card>
    <CardHeader><CardTitle>Kondisi pasar</CardTitle><CardDescription>IHSG terhadap rata-rata bergerak dan breadth dari seluruh saham BEI yang memiliki perubahan harian.</CardDescription></CardHeader>
    <CardContent className="grid gap-3 sm:grid-cols-2">
      <div className="rounded-lg border p-3">
        <p className="text-xs font-medium text-muted-foreground">IHSG · MA50 / MA200</p>
        <p className="num mt-1 text-lg font-semibold">{close == null ? "–" : num(close, 2)}</p>
        <p className="mt-1 text-sm">MA50 <b>{position(ma50)}</b><span className="num ml-1 text-xs text-muted-foreground">{ma50 == null ? "" : num(ma50, 2)}</span></p>
        <p className="text-sm">MA200 <b>{position(ma200)}</b><span className="num ml-1 text-xs text-muted-foreground">{ma200 == null ? "" : num(ma200, 2)}</span></p>
      </div>
      <div className="rounded-lg border p-3">
        <p className="text-xs font-medium text-muted-foreground">Breadth BEI · {changes.length} saham terdata</p>
        <div className="mt-2 grid grid-cols-3 gap-2 text-center">
          <div className="rounded-md bg-gain/10 p-2"><p className="num text-lg font-semibold text-gain">{up}</p><p className="text-[11px] text-muted-foreground">Naik</p></div>
          <div className="rounded-md bg-loss/10 p-2"><p className="num text-lg font-semibold text-loss">{down}</p><p className="text-[11px] text-muted-foreground">Turun</p></div>
          <div className="rounded-md bg-muted p-2"><p className="num text-lg font-semibold">{flat}</p><p className="text-[11px] text-muted-foreground">Stagnan</p></div>
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground">{all.length - changes.length} saham tanpa perubahan valid tidak dihitung.</p>
      </div>
    </CardContent>
  </Card>
}

function SectorRotation({ sectors, isLoading, error }: { sectors?: Sector[]; isLoading: boolean; error: unknown }) {
  const ranked = (sectors ?? []).filter((sector) => sector.avg_change_percent != null)
  const winners = ranked.slice(0, 3)
  const laggards = [...ranked].sort((a, b) => (a.avg_change_percent ?? 0) - (b.avg_change_percent ?? 0)).slice(0, 3)
  const list = (title: string, rows: Sector[]) => <div className="space-y-2">
    <p className="text-xs font-semibold text-muted-foreground">{title}</p>
    {rows.map((sector) => <div key={`${title}-${sector.sector}`} className="flex items-center justify-between gap-3 rounded-md bg-muted/40 px-3 py-2">
      <span className="min-w-0 truncate text-sm font-medium">{sector.label}</span>
      <Delta value={sector.avg_change_percent} className="shrink-0 text-xs" />
    </div>)}
    {!rows.length && <p className="text-xs text-muted-foreground">Belum tersedia</p>}
  </div>
  return <Card>
    <CardHeader><CardTitle>Rotasi sektor</CardTitle><CardDescription>Rata-rata perubahan harga harian seluruh saham per sektor.</CardDescription></CardHeader>
    <CardContent>
      {isLoading ? <LoadingRows rows={4} /> : error ? <p className="text-sm text-muted-foreground">Data rotasi sektor belum tersedia.</p> : <div className="grid gap-4 sm:grid-cols-2">{list("Terkuat", winners)}{list("Terlemah", laggards)}</div>}
      {sectors?.[0]?.price_date && <p className="mt-3 text-[11px] text-muted-foreground">Tanggal harga: {dateLabel(sectors[0].price_date)}</p>}
    </CardContent>
  </Card>
}

function radarReasons(stock: ScreenerStock) {
  const reasons: string[] = []
  const volumeRatio = stock.volume != null && stock.avg_volume_20d != null && stock.avg_volume_20d > 0 ? stock.volume / stock.avg_volume_20d : null
  if (volumeRatio != null && volumeRatio >= 1.8) reasons.push(`Volume ${num(volumeRatio, 1)}× rata-rata`)
  if (stock.rsi_14 != null && stock.rsi_14 <= 30) reasons.push(`RSI rendah ${num(stock.rsi_14, 0)}`)
  else if (stock.rsi_14 != null && stock.rsi_14 >= 70) reasons.push(`RSI tinggi ${num(stock.rsi_14, 0)}`)
  if (stock.price != null && stock.ma20 != null && stock.ma50 != null && stock.price > stock.ma20 && stock.ma20 > stock.ma50) reasons.push("Tren naik: harga > MA20 > MA50")
  else if (stock.price != null && stock.ma20 != null && stock.ma50 != null && stock.price < stock.ma20 && stock.ma20 < stock.ma50) reasons.push("Tren turun: harga < MA20 < MA50")
  return { reasons, volumeRatio, score: reasons.reduce((score, reason) => score + (reason.startsWith("Volume") ? 3 : reason.startsWith("RSI") ? 2 : 1), 0) }
}

function AttentionRadar({ stocks, loading, error, events, sentiment }: {
  stocks: ScreenerStock[]
  loading: boolean
  error: unknown
  events: CalendarItem[]
  sentiment: { symbol: string; data?: SentimentResponse; loading: boolean }[]
}) {
  const candidates = stocks.map((stock) => ({ stock, ...radarReasons(stock) })).filter((item) => item.score > 0).sort((a, b) => b.score - a.score || (b.volumeRatio ?? 0) - (a.volumeRatio ?? 0)).slice(0, 5)
  const today = todayJakarta()
  const soon = events.filter((event) => event.date >= today && event.code && candidates.some((candidate) => candidate.stock.symbol === event.code)).slice(0, 30)
  return <Card>
    <CardHeader><CardTitle className="flex items-center gap-2"><Radar className="size-4" />Saham yang perlu diperhatikan</CardTitle><CardDescription>Radar kondisi, bukan rekomendasi transaksi: volume, RSI, tren, berita, dan agenda emiten.</CardDescription></CardHeader>
    <CardContent>
      {loading ? <LoadingRows rows={4} /> : error ? <p className="text-sm text-muted-foreground">Screener seluruh BEI belum tersedia. Coba muat ulang setelah API screener aktif.</p> : !candidates.length ? <p className="rounded-lg border p-3 text-sm text-muted-foreground">Belum ada kondisi teknikal menonjol dari data screener saat ini.</p> : <ul className="divide-y">
        {candidates.map(({ stock, reasons }) => {
          const news = sentiment.find((item) => item.symbol === stock.symbol)
          const event = soon.find((item) => item.code === stock.symbol)
          return <li key={stock.symbol} className="py-3 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Link to={`/analyze/${stock.symbol}`} className="font-semibold hover:underline">{stock.symbol}<span className="ml-2 text-xs font-normal text-muted-foreground">{stock.name}</span></Link>
              <Delta value={stock.change_percent} className="text-xs" />
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">{reasons.map((reason) => <Badge key={reason} variant="outline" className="text-[10px]">{reason}</Badge>)}
              {event && <Badge variant="secondary" className="text-[10px]">Agenda {dateLabel(event.date)} · {event.category}</Badge>}
              {news?.data?.dominant_label && <Badge variant="outline" className="inline-flex items-center gap-1 text-[10px]"><Newspaper className="size-3" />Berita {news.data.dominant_label.toLowerCase()}</Badge>}
            </div>
            {news?.data?.articles?.[0]?.title && <p className="mt-1 line-clamp-1 text-xs text-muted-foreground">{news.data.articles[0].title}</p>}
            {news?.loading && <p className="mt-1 text-[10px] text-muted-foreground">Memuat berita…</p>}
          </li>
        })}
      </ul>}
      {events.length > 0 && <p className="mt-3 text-[11px] text-muted-foreground">Menampilkan agenda bulan ini dan bulan berikutnya yang cocok dengan kandidat radar.</p>}
      <div className="mt-3"><Link to="/screener" className="inline-flex items-center gap-1 text-xs font-medium underline underline-offset-4">Buka screener seluruh BEI <ArrowRight className="size-3" /></Link></div>
    </CardContent>
  </Card>
}

function ForecastQualityPanel({ data, isLoading, error }: { data?: ForecastQualityResponse; isLoading: boolean; error: unknown }) {
  return <Card>
    <CardHeader><CardTitle>Kualitas prediksi</CardTitle><CardDescription>Evaluasi out-of-sample tersimpan, per horizon, dibanding baseline harga tetap. Error lebih rendah lebih baik.</CardDescription></CardHeader>
    <CardContent>
      {isLoading ? <LoadingRows rows={3} /> : error ? <p className="text-sm text-muted-foreground">Ringkasan kualitas prediksi belum tersedia.</p> : !data?.horizons.length ? <div className="rounded-lg border p-3 text-sm text-muted-foreground">Belum ada backtest out-of-sample tersimpan. Jalankan Uji strategi untuk mulai membangun rekam jejak.</div> : <div className="space-y-2">
        {data.horizons.map((row) => <div key={row.horizon} className="grid grid-cols-[3.5rem_1fr_1fr] items-center gap-x-3 gap-y-1 rounded-lg border p-3 sm:grid-cols-[4rem_1fr_1fr_1fr]">
          <span className="font-semibold">H+{row.horizon}</span>
          <span className="text-xs text-muted-foreground"><b className="num text-foreground">{num(row.samples)}</b> sampel · {row.forecast_runs} run</span>
          <span className="num text-right text-xs">Model {row.model_mape_pct == null ? "–" : `${num(row.model_mape_pct, 2)}%`}</span>
          <span className="num col-span-3 text-right text-xs text-muted-foreground sm:col-span-1">Baseline {row.baseline_mape_pct == null ? "belum cukup data" : `${num(row.baseline_mape_pct, 2)}%`}{row.model_better_pct != null && <span className={row.model_better_pct >= 0 ? "ml-1 text-gain" : "ml-1 text-loss"}>· {row.model_better_pct >= 0 ? "lebih baik" : "lebih buruk"} {num(Math.abs(row.model_better_pct), 1)}%</span>}</span>
        </div>)}
        <p className="text-[11px] text-muted-foreground">{data.source_runs} analisis tersimpan · {num(data.horizons.reduce((sum, row) => sum + row.comparison_samples, 0))} sampel dipakai dalam perbandingan baseline.</p>
      </div>}
      <div className="mt-3"><Link to="/backdate" className="inline-flex items-center gap-1 text-xs font-medium underline underline-offset-4">Lihat / jalankan uji strategi <ArrowRight className="size-3" /></Link></div>
    </CardContent>
  </Card>
}

export function HomePage() {
  const stocks = useQuery({
    queryKey: ["stocks", "IDX30"],
    queryFn: () => api.get<IndexStocksResponse>(`/api/stocks${qs({ index: "IDX30", include_prices: true })}`),
  })
  const llm = useQuery({ queryKey: LLM_CONFIG_KEY, queryFn: () => api.get<LLMConfig>("/api/llm/config") })
  const history = useQuery({
    queryKey: ["backdate-history", "", 5],
    queryFn: () => api.get<SavedBackdate[]>(`/api/backdate/history${qs({ limit: 5 })}`),
  })
  const market = useQuery({
    queryKey: ["market", "ihsg"],
    queryFn: () => api.get<IndexSnapshot>("/api/market/ihsg"),
    staleTime: 5 * 60_000,
  })
  const sectors = useQuery({
    queryKey: ["sectors", true],
    queryFn: () => api.get<SectorsResponse>("/api/sectors?prices=true"),
    staleTime: 5 * 60_000,
  })
  const screener = useQuery({
    queryKey: ["screener", "ALL"],
    queryFn: () => api.get<ScreenerResponse>("/api/screener?index=ALL"),
    staleTime: 10 * 60_000,
  })
  const quality = useQuery({
    queryKey: ["forecast-quality"],
    queryFn: () => api.get<ForecastQualityResponse>("/api/backdate/forecast-quality"),
    staleTime: 5 * 60_000,
  })
  const calendarMonths = [currentMonthJakarta(), currentMonthJakarta(1)]
  const calendarQueries = useQueries({
    queries: calendarMonths.map((month) => ({
      queryKey: ["calendar", month],
      queryFn: () => api.get<CalendarResponse>(`/api/calendar?month=${month}`),
      staleTime: 10 * 60_000,
    })),
  })
  const calendarEvents = useMemo(() => {
    const byId = new Map<string, CalendarItem>()
    calendarQueries.forEach((query) => {
      for (const event of [...(query.data?.events ?? []), ...(query.data?.reports ?? [])]) byId.set(event.id, event)
    })
    return [...byId.values()].sort((a, b) => a.date.localeCompare(b.date))
  }, [calendarQueries])
  const radarCandidates = useMemo(() => (screener.data?.stocks ?? [])
    .map((stock) => ({ stock, ...radarReasons(stock) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || (b.volumeRatio ?? 0) - (a.volumeRatio ?? 0))
    .slice(0, 3), [screener.data])
  const sentimentQueries = useQueries({
    queries: radarCandidates.map(({ stock }) => ({
      queryKey: ["sentiment", stock.symbol, 7],
      queryFn: () => api.get<SentimentResponse>(`/api/sentiment/${stock.symbol}?days=7`),
      staleTime: 10 * 60_000,
      enabled: Boolean(stock.symbol),
    })),
  })
  const radarSentiment = radarCandidates.map(({ stock }, index) => ({
    symbol: stock.symbol,
    data: sentimentQueries[index]?.data,
    loading: sentimentQueries[index]?.isLoading ?? false,
  }))

  const priced = (stocks.data?.stocks ?? []).filter((s) => typeof s.change_percent === "number")
  const sorted = [...priced].sort((a, b) => (b.change_percent ?? 0) - (a.change_percent ?? 0))
  const gainers = sorted.filter((s) => (s.change_percent ?? 0) > 0).length
  const losers = sorted.filter((s) => (s.change_percent ?? 0) < 0).length
  const avg = priced.length ? priced.reduce((sum, s) => sum + (s.change_percent ?? 0), 0) / priced.length : null

  return (
    <>
      <PageHeader
        eyebrow="Ringkasan"
        title="Pasar hari ini"
        description="Pantau IHSG, pergerakan saham IDX30, dan analisis terbarumu."
        actions={
          <Button asChild>
            <Link to="/backdate">
              <CalendarClock /> Analisis historis
            </Link>
          </Button>
        }
      />

      {stocks.error ? (
        <ErrorState error={stocks.error} />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Rata-rata perubahan IDX30" value={stocks.isLoading ? "…" : <Delta value={avg} />} hint="perubahan harian" />
          <Stat label="Menguat" value={stocks.isLoading ? "…" : <span className="text-gain">▲ {gainers}</span>} hint={`dari ${priced.length} saham`} />
          <Stat label="Melemah" value={stocks.isLoading ? "…" : <span className="text-loss">▼ {losers}</span>} hint={`dari ${priced.length} saham`} />
          <Stat
            label="Status model AI"
            value={<span className="text-base">{llm.data?.ready ? "Siap digunakan" : llm.isLoading ? "…" : "Belum siap"}</span>}
            hint={llm.data ? `${llm.data.provider} · ${llm.data.model || "model belum dipilih"}` : "Atur model di Pengaturan"}
          />
        </div>
      )}

      <div className="mt-6">
        <IhsgCard />
      </div>

      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        <MarketConditions index={market.data} sectors={sectors.data?.sectors} />
        <SectorRotation sectors={sectors.data?.sectors} isLoading={sectors.isLoading} error={sectors.error} />
      </div>

      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        <AttentionRadar stocks={screener.data?.stocks ?? []} loading={screener.isLoading} error={screener.error} events={calendarEvents} sentiment={radarSentiment} />
        <ForecastQualityPanel data={quality.data} isLoading={quality.isLoading} error={quality.error} />
      </div>

      <Idx30Heatmap stocks={priced} isLoading={stocks.isLoading} error={stocks.error} />

      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        {stocks.isLoading ? (
          <Card className="lg:col-span-2"><CardContent><LoadingRows rows={6} /></CardContent></Card>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:col-span-2">
            <MoverList title="Kenaikan terbesar" stocks={sorted.slice(0, MOVERS)} />
            <MoverList title="Penurunan terbesar" stocks={sorted.slice(-MOVERS).reverse()} />
          </div>
        )}

        <Card>
          <CardHeader>
            <CardTitle>Riwayat analisis</CardTitle>
            <CardDescription>Simulasi historis yang tersimpan</CardDescription>
            <CardAction>
              <Button variant="ghost" size="sm" asChild>
                <Link to="/backdate">Lihat semua <ArrowRight /></Link>
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent>
            {history.error ? (
              <ErrorState error={history.error} />
            ) : history.isLoading ? (
              <LoadingRows rows={4} />
            ) : !history.data?.length ? (
              <EmptyState>Belum ada simulasi tersimpan. Jalankan analisis historis pada saham pilihanmu untuk mulai mengisi riwayat.</EmptyState>
            ) : (
              <ul className="divide-y">
                {history.data.map((h) => (
                  <li key={h.id}>
                    <Link
                      to={`/backdate?id=${h.id}`}
                      className="-mx-2 flex items-center gap-3 rounded-md px-2 py-2 hover:bg-muted/50"
                    >
                      <span className="num font-semibold">{h.symbol}</span>
                      <span className="text-xs text-muted-foreground">{dateLabel(h.as_of_date)}</span>
                      <span className="ml-auto"><SignalBadge signal={h.signal} /></span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

    </>
  )
}
