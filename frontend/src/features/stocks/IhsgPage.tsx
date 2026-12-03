import { useMemo, useState } from "react"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { ExternalLink, Newspaper } from "lucide-react"
import { Bar, BarChart, CartesianGrid, ComposedChart, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts"

import { Delta } from "@/components/common/market"
import { ErrorState, LoadingRows, PageHeader, Stat } from "@/components/common/page"
import { DEFAULT_FORECAST_DAYS } from "@/components/common/forecast-horizon"
import { PriceChart, projectMovingAverages } from "@/components/common/price-chart"
import { AiAnalysisCard } from "@/features/analyze/AiAnalysisCard"
import { ForecastCard, SignalCard } from "@/features/analyze/OutlookCards"
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { api } from "@/lib/api"
import { compact, dateLabel, num } from "@/lib/format"
import type { IndexSnapshot, OutlookResponse, SavedBackdate, SentimentArticle } from "@/lib/types"
import { Link } from "react-router-dom"

interface IhsgNewsResponse {
  symbol: string
  period_days: number
  article_count: number
  articles: SentimentArticle[]
  source: string
  updated_at: string
  message?: string
}

/** IHSG is in index points, not rupiah. */
const points = (value: number | null | undefined) => (value == null ? "–" : num(value, 2))
const runIhsgAi = (forecastDays: number) => api.post<SavedBackdate>("/api/market/ihsg/ai", { forecast_days: forecastDays })
const IHSG_AI_INTRO =
  "AI membaca teknikal IHSG, prediksi statistik, rekam jejak analisa IHSG sebelumnya, breadth pasar (saham naik/turun dan sektor), dan berita pasar, lalu memberi pendapatnya sendiri: sinyal, arah, dan target level IHSG."

type IhsgTechnicalBar = IndexSnapshot["history"][number] & {
  ma20: number | null; ma50: number | null; ma200: number | null
  macd: number | null; signal: number | null; histogram: number | null; rsi: number | null
}

const IHSG_TECHNICAL_CONFIG = {
  macd: { label: "MACD", color: "var(--chart-1)" },
  signal: { label: "Signal", color: "var(--chart-4)" },
  histogram: { label: "Histogram", color: "var(--chart-2)" },
  rsi: { label: "RSI 14", color: "var(--chart-1)" },
  volume: { label: "Volume", color: "var(--chart-3)" },
} satisfies ChartConfig

function deriveIhsgIndicators(history: IndexSnapshot["history"]): IhsgTechnicalBar[] {
  const closes = history.map((bar) => bar.close)
  const sma = (period: number) => closes.map((_, index) => index + 1 < period ? null : closes.slice(index + 1 - period, index + 1).reduce((sum, value) => sum + value, 0) / period)
  const ema = (period: number, values: (number | null)[]) => {
    const result: (number | null)[] = Array(values.length).fill(null)
    const first = values.findIndex((value) => value != null)
    if (first < 0) return result
    const seedEnd = first + period - 1
    if (seedEnd >= values.length || values.slice(first, seedEnd + 1).some((value) => value == null)) return result
    let previous = values.slice(first, seedEnd + 1).reduce<number>((sum, value) => sum + value!, 0) / period
    result[seedEnd] = previous
    const factor = 2 / (period + 1)
    for (let index = seedEnd + 1; index < values.length; index++) {
      if (values[index] == null) continue
      previous += (values[index]! - previous) * factor
      result[index] = previous
    }
    return result
  }
  const ema12 = ema(12, closes)
  const ema26 = ema(26, closes)
  const macd = closes.map((_, index) => ema12[index] != null && ema26[index] != null ? ema12[index]! - ema26[index]! : null)
  const signal = ema(9, macd)
  const rsi: (number | null)[] = Array(closes.length).fill(null)
  if (closes.length > 14) {
    let gain = 0
    let loss = 0
    for (let index = 1; index <= 14; index++) {
      const change = closes[index] - closes[index - 1]
      gain += Math.max(change, 0) / 14
      loss += Math.max(-change, 0) / 14
    }
    rsi[14] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss)
    for (let index = 15; index < closes.length; index++) {
      const change = closes[index] - closes[index - 1]
      gain = (gain * 13 + Math.max(change, 0)) / 14
      loss = (loss * 13 + Math.max(-change, 0)) / 14
      rsi[index] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss)
    }
  }
  const ma20 = sma(20)
  const ma50 = sma(50)
  const ma200 = sma(200)
  return history.map((bar, index) => ({
    ...bar,
    ma20: ma20[index], ma50: ma50[index], ma200: ma200[index],
    macd: macd[index], signal: signal[index],
    histogram: macd[index] == null || signal[index] == null ? null : macd[index]! - signal[index]!,
    rsi: rsi[index],
  }))
}

function IhsgTechnicalIndicators({ data }: { data: IhsgTechnicalBar[] }) {
  const latest = data.at(-1)
  const rsiLabel = latest?.rsi == null ? "Belum tersedia" : latest.rsi >= 70 ? "Di atas 70" : latest.rsi <= 30 ? "Di bawah 30" : "Di antara 30–70"
  const volumeData = data.some((bar) => (bar.volume ?? 0) > 0)
  return <Card className="mt-4">
    <CardHeader><CardTitle>Indikator teknikal IHSG</CardTitle><CardDescription>MA, MACD, RSI, dan volume dihitung dari seri historis harian. Indikator memberi konteks, bukan sinyal transaksi otomatis.</CardDescription></CardHeader>
    <CardContent>
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Posisi terhadap moving average</p><p className="mt-1 text-sm font-medium">{latest?.ma20 == null || latest.ma50 == null ? "Belum cukup data" : `IHSG ${latest.close >= latest.ma20 ? "di atas" : "di bawah"} MA 20 dan ${latest.close >= latest.ma50 ? "di atas" : "di bawah"} MA 50`}</p><p className="num mt-1 text-xs text-muted-foreground">MA20 {num(latest?.ma20)} · MA50 {num(latest?.ma50)} · MA200 {num(latest?.ma200)}</p></div>
        <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">RSI 14</p><p className="mt-1 text-sm font-medium">{rsiLabel}</p><p className="num mt-1 text-xs text-muted-foreground">{num(latest?.rsi, 1)}</p></div>
        <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">MACD (12, 26, 9)</p><p className="mt-1 text-sm font-medium">MACD {num(latest?.macd, 2)} · Signal {num(latest?.signal, 2)}</p><p className="mt-1 text-xs text-muted-foreground">EMA 12 dikurangi EMA 26</p></div>
      </div>
      <Tabs defaultValue="macd">
        <TabsList className="grid h-auto w-full grid-cols-3 sm:inline-grid sm:w-auto"><TabsTrigger value="macd">MACD</TabsTrigger><TabsTrigger value="rsi">RSI</TabsTrigger><TabsTrigger value="volume">Volume</TabsTrigger></TabsList>
        <TabsContent value="macd" className="mt-4">
          <ChartContainer config={IHSG_TECHNICAL_CONFIG} className="h-64 w-full">
            <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}><CartesianGrid vertical={false} strokeDasharray="3 3" /><XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={48} tickFormatter={(value: string) => dateLabel(value)} /><YAxis width={64} tickLine={false} axisLine={false} tickFormatter={(value: number) => num(value, 2)} /><ReferenceLine y={0} stroke="var(--border)" /><ChartTooltip content={<ChartTooltipContent labelFormatter={(_, payload) => payload?.[0]?.payload?.date ? dateLabel(String(payload[0].payload.date)) : ""} formatter={(value, name) => <span className="num">{String(name)}: {num(Number(value), 2)}</span>} />} /><Bar dataKey="histogram" fill="var(--color-histogram)" opacity={0.55} isAnimationActive={false} /><Line dataKey="macd" type="monotone" stroke="var(--color-macd)" strokeWidth={1.7} dot={false} isAnimationActive={false} connectNulls /><Line dataKey="signal" type="monotone" stroke="var(--color-signal)" strokeWidth={1.5} dot={false} isAnimationActive={false} connectNulls /></ComposedChart>
          </ChartContainer><p className="mt-2 text-xs text-muted-foreground">Garis signal adalah EMA 9 dari MACD.</p>
        </TabsContent>
        <TabsContent value="rsi" className="mt-4">
          <ChartContainer config={IHSG_TECHNICAL_CONFIG} className="h-64 w-full">
            <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}><CartesianGrid vertical={false} strokeDasharray="3 3" /><XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={48} tickFormatter={(value: string) => dateLabel(value)} /><YAxis width={64} domain={[0, 100]} ticks={[0, 30, 50, 70, 100]} tickLine={false} axisLine={false} /><ReferenceLine y={70} stroke="var(--chart-5)" strokeDasharray="4 4" /><ReferenceLine y={30} stroke="var(--chart-2)" strokeDasharray="4 4" /><ChartTooltip content={<ChartTooltipContent labelFormatter={(_, payload) => payload?.[0]?.payload?.date ? dateLabel(String(payload[0].payload.date)) : ""} formatter={(value) => <span className="num">RSI 14: {num(Number(value), 1)}</span>} />} /><Line dataKey="rsi" type="monotone" stroke="var(--color-rsi)" strokeWidth={1.8} dot={false} isAnimationActive={false} connectNulls /></LineChart>
          </ChartContainer><p className="mt-2 text-xs text-muted-foreground">Zona 30/70 membantu membaca momentum, bukan rekomendasi beli atau jual.</p>
        </TabsContent>
        <TabsContent value="volume" className="mt-4">
          {volumeData ? <ChartContainer config={IHSG_TECHNICAL_CONFIG} className="h-64 w-full"><BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}><CartesianGrid vertical={false} strokeDasharray="3 3" /><XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={48} tickFormatter={(value: string) => dateLabel(value)} /><YAxis width={64} tickLine={false} axisLine={false} tickFormatter={(value: number) => compact(value)} /><ChartTooltip content={<ChartTooltipContent labelFormatter={(_, payload) => payload?.[0]?.payload?.date ? dateLabel(String(payload[0].payload.date)) : ""} formatter={(value) => <span className="num">Volume: {compact(Number(value))}</span>} />} /><Bar dataKey="volume" fill="var(--color-volume)" opacity={0.75} isAnimationActive={false} /></BarChart></ChartContainer> : <p className="rounded-lg border p-4 text-sm text-muted-foreground">Volume tidak disediakan pada seri indeks dari sumber ini.</p>}
          <p className="mt-2 text-xs text-muted-foreground">Volume transaksi harian yang disediakan penyedia data indeks.</p>
        </TabsContent>
      </Tabs>
    </CardContent>
  </Card>
}

export function IhsgPage() {
  const [forecastDays, setForecastDays] = useState(DEFAULT_FORECAST_DAYS)
  const outlook = useQuery({
    queryKey: ["ihsg-outlook", forecastDays],
    queryFn: () => api.get<OutlookResponse>(`/api/market/ihsg/outlook?days=${forecastDays}`),
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
  })
  const { data, error, isLoading } = useQuery({
    queryKey: ["market", "ihsg"],
    queryFn: () => api.get<IndexSnapshot>("/api/market/ihsg"),
    staleTime: 5 * 60_000,
  })
  const { data: news, error: newsError, isLoading: newsLoading } = useQuery({
    queryKey: ["ihsg-market-news", 14],
    queryFn: () => api.get<IhsgNewsResponse>("/api/market/ihsg/news?days=14"),
    staleTime: 10 * 60_000,
  })
  const technicalBars = useMemo(() => deriveIhsgIndicators(data?.history ?? []), [data?.history])
  const newsEvents = useMemo(() => (news?.articles ?? []).flatMap((article, index) => {
    const published = article.published_at?.slice(0, 10)
    if (!published || !/^\d{4}-\d{2}-\d{2}$/.test(published)) return []
    return [{ id: `ihsg-news-${published}-${index}`, date: published, type: "news" as const, title: article.title, detail: article.source ?? "Berita pasar Indonesia", url: article.url }]
  }), [news?.articles])

  return (
    <>
      <PageHeader
        eyebrow="Indeks pasar"
        title="IHSG"
        description="Pergerakan Indeks Harga Saham Gabungan dan ringkasan perdagangan terbaru."
        actions={<Button variant="outline" asChild><Link to="/stocks">Lihat daftar saham</Link></Button>}
      />

      {error ? <ErrorState error={error} title="Data IHSG tidak tersedia" /> : isLoading || !data ? (
        <LoadingRows rows={6} />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="IHSG" value={num(data.price, 2)} hint={`Data per ${dateLabel(data.date)}`} />
            <Stat label="Perubahan harian" value={<Delta value={data.change_percent} />} hint={data.change == null ? undefined : `${data.change > 0 ? "+" : ""}${num(data.change, 2)} poin`} />
            <Stat label="Tertinggi / terendah" value={<span className="text-xl">{num(data.high, 2)} / {num(data.low, 2)}</span>} hint={`Buka ${num(data.open, 2)}`} />
            <Stat label="Volume" value={compact(data.volume)} hint={`Penutupan sebelumnya ${num(data.previous_close, 2)}`} />
          </div>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle>Grafik IHSG</CardTitle>
              <CardDescription>Harga penutupan harian dengan MA 20/50/200 · riwayat hingga lima tahun · titik B menandai berita pasar (hover atau klik untuk membuka).</CardDescription>
            </CardHeader>
            <CardContent>
              {technicalBars.length > 1 ? (
                <PriceChart data={projectMovingAverages(technicalBars.map(({ date, close, ma20, ma50, ma200 }) => ({ date, close, ma20, ma50, ma200 })))} forecast={outlook.data?.forecast.points} events={newsEvents} defaultTimeframe="1y" height={420} />
              ) : (
                <p className="py-12 text-center text-sm text-muted-foreground">Riwayat IHSG belum cukup untuk menampilkan grafik.</p>
              )}
            </CardContent>
          </Card>

          <div className="mt-4 grid gap-4 lg:grid-cols-[20rem_1fr]">
            <SignalCard outlook={outlook.data} formatValue={points} />
            <AiAnalysisCard symbol="IHSG" forecastDays={forecastDays} runAnalysis={runIhsgAi} intro={IHSG_AI_INTRO} className="min-w-0" />
          </div>

          <ForecastCard
            outlook={outlook.data}
            error={outlook.error}
            days={forecastDays}
            onDaysChange={setForecastDays}
            isUpdating={outlook.isPlaceholderData}
            formatValue={points}
            subject="level IHSG"
          />

          <Card className="mt-4" id="berita-ihsg">
            <CardHeader><CardTitle className="flex items-center gap-2"><Newspaper className="size-4" />Berita pasar terkait IHSG</CardTitle><CardDescription>Berita pasar Indonesia dalam 14 hari terakhir · klik untuk membuka sumber.</CardDescription></CardHeader>
            <CardContent>
              {newsError ? <div className="rounded-lg border p-3 text-sm text-muted-foreground">Berita pasar belum dapat dimuat. Coba muat ulang sebentar lagi.</div> : newsLoading ? <LoadingRows rows={3} /> : !news?.articles.length ? <div className="rounded-lg border p-3 text-sm text-muted-foreground">Belum ada berita pasar dalam 14 hari terakhir.</div> : <ul className="max-h-[32rem] divide-y overflow-y-auto rounded-lg border px-3">{news.articles.map((article, index) => <li key={`${article.url ?? article.title}-${index}`} className="min-w-0 py-3"><div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0 flex-1">{article.url ? <a href={article.url} target="_blank" rel="noopener noreferrer" className="break-words text-sm font-medium leading-snug underline-offset-2 hover:underline">{article.title} <ExternalLink className="inline size-3 opacity-60" /></a> : <p className="break-words text-sm font-medium">{article.title}</p>}<p className="mt-1 text-xs text-muted-foreground">{article.source ?? "Sumber berita"}{article.published_at ? ` · ${dateLabel(article.published_at.slice(0, 10))}` : ""}</p>{article.content && <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{article.content}</p>}</div></div></li>)}</ul>}
              {news?.updated_at && <p className="mt-3 text-xs text-muted-foreground">{news.source} · diperbarui {dateLabel(news.updated_at.slice(0, 10))}. {news.message}</p>}
            </CardContent>
          </Card>

          {technicalBars.length > 20 && <IhsgTechnicalIndicators data={technicalBars} />}

      <Card className="mt-4">
            <CardHeader><CardTitle>Data historis IHSG</CardTitle><CardDescription>OHLC dan volume harian terbaru · {data.history.length.toLocaleString("id-ID")} sesi tersedia</CardDescription></CardHeader>
            <CardContent><div className="max-h-96 overflow-auto rounded-lg border"><table className="w-full min-w-[620px] text-sm"><thead className="sticky top-0 bg-muted text-xs text-muted-foreground"><tr><th className="px-3 py-2 text-left font-medium">Tanggal</th><th className="px-3 py-2 text-right font-medium">Buka</th><th className="px-3 py-2 text-right font-medium">Tertinggi</th><th className="px-3 py-2 text-right font-medium">Terendah</th><th className="px-3 py-2 text-right font-medium">Tutup</th><th className="px-3 py-2 text-right font-medium">Volume</th></tr></thead><tbody className="divide-y">{[...data.history].slice(-40).reverse().map((bar) => <tr key={bar.date}><td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{dateLabel(bar.date)}</td><td className="num px-3 py-2 text-right">{bar.open == null ? "–" : num(bar.open, 2)}</td><td className="num px-3 py-2 text-right">{bar.high == null ? "–" : num(bar.high, 2)}</td><td className="num px-3 py-2 text-right">{bar.low == null ? "–" : num(bar.low, 2)}</td><td className="num px-3 py-2 text-right font-medium">{num(bar.close, 2)}</td><td className="num px-3 py-2 text-right">{bar.volume == null ? "–" : compact(bar.volume)}</td></tr>)}</tbody></table></div><p className="mt-2 text-xs text-muted-foreground">Sumber Yahoo Finance · OHLCV indeks historis dapat berbeda cakupan dari ringkasan perdagangan saham BEI.</p></CardContent>
          </Card>
        </>
      )}
    </>
  )
}
