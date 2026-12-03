import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { type ReactNode, useMemo, useState } from "react"
import { CalendarClock, ChevronDown, Download, ExternalLink, Newspaper, RefreshCw } from "lucide-react"
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts"
import { Link, useParams, useSearchParams } from "react-router-dom"
import { toast } from "sonner"

import { Expandable } from "@/components/common/expandable"
import { Delta, SignalBadge } from "@/components/common/market"
import { EmptyState, ErrorState, LoadingRows, PageHeader, Stat } from "@/components/common/page"
import { type AiTarget, type ChartEvent, type PastForecast, PriceChart, projectMovingAverages, TIMEFRAMES, type TimeframeId } from "@/components/common/price-chart"
import { SignalWithReason } from "@/components/common/signal-explain"
import { AiAnalysisCard } from "@/features/analyze/AiAnalysisCard"
import { BackdateForecastsCard, useBackdateForecasts } from "@/features/analyze/BackdateForecastsCard"
import { ForecastVersus } from "@/features/analyze/ForecastVersus"
import { ForecastScoreboard } from "@/features/analyze/ForecastScoreboard"
import { aiTargetDate } from "@/lib/forecast-eval"
import { ForecastHorizon, parseForecastDays } from "@/components/common/forecast-horizon"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { api, qs } from "@/lib/api"
import { compact, dateLabel, dateTimeLabel, idr, num } from "@/lib/format"
import { calculateTechnicalIndicators, type TechnicalPoint } from "@/lib/technical-indicators"
import type { HistoryResponse, OutlookResponse, SentimentResponse, SignalType, StockInfo } from "@/lib/types"

/** All history is loaded once; the chart's timeframe buttons zoom within it. */
const HISTORY_PERIOD = "5y"
const DEFAULT_TIMEFRAME: TimeframeId = "1d"
const SENTIMENT_DAYS = 7
const sentimentUrl = (symbol: string, refresh = false) =>
  `/api/sentiment/${symbol}${qs({ days: SENTIMENT_DAYS, refresh: refresh || undefined })}`
interface DividendEventsResponse { events: { date: string; amount: number }[] }
interface CorporateCalendarResponse { events: { id: string; date: string; code: string; description: string; category: string; source_url: string }[] }
const isTimeframe = (v: string | null): v is TimeframeId => TIMEFRAMES.some((t) => t.id === v)

function recentTechnicalEvents(data: TechnicalPoint[]): ChartEvent[] {
  const start = Math.max(1, data.length - 20)
  const events: ChartEvent[] = []
  for (let index = start; index < data.length; index++) {
    const previous = data[index - 1]
    const current = data[index]
    if (previous.ma20 != null && previous.ma50 != null && current.ma20 != null && current.ma50 != null) {
      if (previous.ma20 <= previous.ma50 && current.ma20 > current.ma50) {
        events.push({ id: `technical-ma-up-${current.date}`, date: current.date, type: "technical", title: "MA 20 melintasi ke atas MA 50", detail: "Persilangan rata-rata bergerak; konfirmasi tren, bukan sinyal transaksi." })
      } else if (previous.ma20 >= previous.ma50 && current.ma20 < current.ma50) {
        events.push({ id: `technical-ma-down-${current.date}`, date: current.date, type: "technical", title: "MA 20 melintasi ke bawah MA 50", detail: "Persilangan rata-rata bergerak; konfirmasi tren, bukan sinyal transaksi." })
      }
    }
    if (previous.rsi != null && current.rsi != null) {
      if (previous.rsi < 70 && current.rsi >= 70) events.push({ id: `technical-rsi-high-${current.date}`, date: current.date, type: "technical", title: "RSI 14 memasuki zona di atas 70", detail: "Zona yang sering disebut jenuh beli; bukan sinyal jual otomatis." })
      if (previous.rsi > 30 && current.rsi <= 30) events.push({ id: `technical-rsi-low-${current.date}`, date: current.date, type: "technical", title: "RSI 14 memasuki zona di bawah 30", detail: "Zona yang sering disebut jenuh jual; bukan sinyal beli otomatis." })
    }
  }
  return events
}

function TechnicalSignalSummary({ data }: { data: TechnicalPoint[] }) {
  const latest = data.at(-1)
  const previous = data.at(-2)
  const events = recentTechnicalEvents(data)
  const lastCross = events.filter((event) => event.title.includes("MA 20")).at(-1)
  const rsiLabel = latest?.rsi == null ? "RSI belum tersedia" : latest.rsi >= 70 ? "RSI di atas 70" : latest.rsi <= 30 ? "RSI di bawah 30" : "RSI berada di antara 30–70"
  const maLabel = latest?.ma20 == null || latest.ma50 == null ? "MA belum tersedia" : `Harga ${latest.close >= latest.ma20 ? "di atas" : "di bawah"} MA 20 · ${latest.close >= latest.ma50 ? "di atas" : "di bawah"} MA 50`
  return (
    <div className="mb-4 grid gap-2 sm:grid-cols-3" aria-label="Ringkasan teknikal terbaru">
      <div className="rounded-lg border bg-muted/20 p-3"><p className="text-xs text-muted-foreground">RSI 14</p><p className="mt-1 font-medium">{rsiLabel}</p><p className="num text-xs text-muted-foreground">{num(latest?.rsi, 1)}</p></div>
      <div className="rounded-lg border bg-muted/20 p-3"><p className="text-xs text-muted-foreground">Posisi terhadap MA</p><p className="mt-1 font-medium">{maLabel}</p><p className="num text-xs text-muted-foreground">MA20 {num(latest?.ma20)} · MA50 {num(latest?.ma50)}</p></div>
      <div className="rounded-lg border bg-muted/20 p-3"><p className="text-xs text-muted-foreground">Persilangan MA 20 / 50</p><p className="mt-1 font-medium">{lastCross?.title ?? "Tidak ada persilangan baru"}</p><p className="text-xs text-muted-foreground">{lastCross ? dateLabel(lastCross.date) : "Dipantau pada 20 hari bursa terakhir"}{previous ? " · data harian" : ""}</p></div>
      {events.length > 0 && <p className="sm:col-span-3 text-xs text-muted-foreground">Penanda T pada chart menunjukkan persilangan MA atau RSI yang memasuki area 30/70 selama 20 hari bursa terakhir. Ini konteks teknikal, bukan rekomendasi transaksi.</p>}
    </div>
  )
}

function ChartEventTimeline({ events }: { events: ChartEvent[] }) {
  const recent = [...events].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8)
  if (!recent.length) return null
  const label = (type: ChartEvent["type"]) => type === "news" ? "Berita" : type === "dividend" ? "Dividen" : type === "technical" ? "Teknikal" : "Aksi emiten"
  return (
    <div className="mt-4 rounded-lg border p-3">
      <div className="mb-2 flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">Timeline berita & peristiwa</h3><span className="text-xs text-muted-foreground">Klik judul untuk membuka sumber</span></div>
      <ol className="divide-y">
        {recent.map((event) => <li key={event.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2 first:pt-0 last:pb-0">
          <time className="w-24 shrink-0 pt-0.5 text-xs text-muted-foreground">{dateLabel(event.date)}</time>
          <Badge variant="outline" className="shrink-0 text-[10px]">{label(event.type)}</Badge>
          <div className="min-w-0 flex-1 text-sm">
            {event.url ? <a href={event.url} target="_blank" rel="noopener noreferrer" className="font-medium underline-offset-2 hover:underline">{event.title}</a> : <p className="font-medium">{event.title}</p>}
            {event.detail && <p className="mt-0.5 text-xs text-muted-foreground">{event.detail}</p>}
          </div>
        </li>)}
      </ol>
    </div>
  )
}

function StockNewsSection({ symbol }: { symbol: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["sentiment", symbol, SENTIMENT_DAYS],
    queryFn: () => api.get<SentimentResponse>(sentimentUrl(symbol)),
    staleTime: 10 * 60_000,
  })
  const articles = data?.articles ?? []
  return (
    <Card className="mt-4" id="berita-saham">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Newspaper className="size-4" /> Berita terkait {symbol}</CardTitle>
        <CardDescription>Artikel yang terdeteksi dalam 7 hari terakhir.</CardDescription>
      </CardHeader>
      <CardContent>
        {error ? <ErrorState error={error} /> : isLoading ? <LoadingRows rows={3} /> : articles.length === 0 ? <EmptyState>{data?.message ?? "Belum ada berita terkait saham ini."}</EmptyState> : (
          <ul className="divide-y">
            {articles.map((article, index) => (
              <li key={`${article.url ?? article.title}-${index}`} className="py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"><span>{article.source ?? "Sumber berita"}</span>{article.published_at && <><span>·</span><time dateTime={article.published_at}>{dateLabel(article.published_at.slice(0, 10))}</time></>}</div>
                {article.url ? <a className="mt-1 inline-flex max-w-full items-start gap-1.5 font-medium leading-snug hover:underline" href={article.url} target="_blank" rel="noopener noreferrer">{article.title}<ExternalLink className="mt-0.5 size-3 shrink-0 text-muted-foreground" /></a> : <p className="mt-1 font-medium leading-snug">{article.title}</p>}
                {article.content && <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{article.content}</p>}
              </li>
            ))}
          </ul>
        )}
        <Button className="mt-4" variant="outline" size="sm" asChild><Link to={`/sentiment?symbol=${symbol}`}><Newspaper /> Semua berita & sentimen</Link></Button>
      </CardContent>
    </Card>
  )
}

/** The smallest timeframe that is at least `current` and still shows `barsNeeded` bars. */
function timeframeCovering(current: TimeframeId, barsNeeded: number): TimeframeId {
  const currentBars = TIMEFRAMES.find((t) => t.id === current)?.bars ?? Infinity
  if (currentBars >= barsNeeded) return current
  return TIMEFRAMES.find((t) => t.bars >= barsNeeded)?.id ?? "all"
}

function Fundamentals({ info }: { info: StockInfo }) {
  const rows: [string, string][] = [
    ["Kapitalisasi", compact(info.market_cap)],
    ["P/E", num(info.pe_ratio, 2)],
    ["P/B", num(info.pb_ratio, 2)],
    ["EPS", num(info.eps, 2)],
    ["Dividen", info.dividend_yield == null ? "–" : `${num(info.dividend_yield * (info.dividend_yield < 1 ? 100 : 1), 2)}%`],
    ["Beta", num(info.beta, 2)],
    ["Rentang hari", `${num(info.day_low)} – ${num(info.day_high)}`],
    ["Rentang 52 mgg", `${num(info.fifty_two_week_low)} – ${num(info.fifty_two_week_high)}`],
    ["Volume", compact(info.volume)],
  ]
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between gap-3 border-b border-dashed pb-2">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="num text-right font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

interface IDXIssuerDetails {
  symbol: string
  name: string
  idx_profile?: Record<string, unknown>
  idx_sections?: Record<string, unknown[]>
  source_url: string
  updated_at: string
}
interface IDXIssuerResponse { companies: IDXIssuerDetails[]; source: string; source_url: string; updated_at: string }
interface IDXTradeSummary {
  symbol: string
  date?: string | null
  previous?: unknown
  open?: unknown
  first_trade?: unknown
  high?: unknown
  low?: unknown
  close?: unknown
  change?: unknown
  volume?: unknown
  value?: unknown
  frequency?: unknown
  remarks?: unknown
  special_notations?: unknown
  board?: unknown
  margin_eligible?: unknown
  short_selling_eligible?: unknown
  listed_shares?: unknown
  tradable_shares?: unknown
  bid?: unknown
  bid_volume?: unknown
  offer?: unknown
  offer_volume?: unknown
  index_individual?: unknown
  foreign_buy?: unknown
  foreign_sell?: unknown
  non_regular_volume?: unknown
  non_regular_value?: unknown
  non_regular_frequency?: unknown
  source: string
  source_url: string
  updated_at: string
}
interface IDXBrokerSummaryRow { code: string; name: string; volume?: unknown; value?: unknown; frequency?: unknown }
interface IDXBrokerSummaryResponse { date?: string; brokers: IDXBrokerSummaryRow[]; scope: string; source_url: string; updated_at: string }
interface IDXFundamentals {
  symbol: string; company_name?: string | null; sector?: string | null; sub_sector?: string | null; industry?: string | null; sub_industry?: string | null
  indices?: string | null; market_cap?: unknown; revenue?: unknown; npm?: unknown; per?: unknown; pbv?: unknown; roa?: unknown; roe?: unknown; der?: unknown
  change_4w?: unknown; change_13w?: unknown; change_26w?: unknown; change_52w?: unknown; change_mtd?: unknown; change_ytd?: unknown
  uma_date?: unknown; notation?: unknown; trading_status?: unknown; corporate_action?: unknown; corporate_action_date?: unknown
  source: string; source_url: string; period_note: string; updated_at: string
  raw_fundamentals?: Record<string, unknown>
}
interface IDXDisclosure { id: string; date: string; title: string; category: string; documents: { name: string; url: string }[] }
interface IDXDisclosureResponse { symbol: string; disclosures: IDXDisclosure[]; source: string; source_url: string; updated_at: string }
interface IDXIssuerReportsResponse { symbol: string; reports: { id: string; date: string; code: string; description: string; company_name: string; period: string; attachments: { name: string; url: string }[] }[]; source_url: string; updated_at: string; note: string }

const IDX_FIELD_LABELS: Record<string, string> = {
  KodeEmiten: "Kode saham", NamaEmiten: "Nama emiten", Sektor: "Sektor", SubSektor: "Subsektor",
  Industri: "Industri", SubIndustri: "Subindustri", KegiatanUsahaUtama: "Kegiatan usaha utama",
  Alamat: "Alamat", Telp: "Telepon", Telepon: "Telepon", Fax: "Faks", Email: "Email",
  Website: "Situs web", NPWP: "NPWP", PapanPencatatan: "Papan pencatatan",
  TanggalPencatatan: "Tanggal pencatatan", Logo: "Logo BEI", Nama: "Nama", Persentase: "Persentase",
  Jumlah: "Jumlah saham", Kategori: "Kategori", Pengendali: "Pengendali", Jabatan: "Jabatan",
  Afiliasi: "Afiliasi", Independen: "Independen", BidangUsaha: "Bidang usaha",
  StatusOperasi: "Status operasi", Lokasi: "Lokasi", Kepemilikan: "Kepemilikan",
}

function idxFieldLabel(key: string) {
  return IDX_FIELD_LABELS[key] ?? key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").replace(/^./, (letter) => letter.toUpperCase())
}

function idxValue(value: unknown): string {
  if (value == null || value === "") return "–"
  if (typeof value === "boolean") return value ? "Ya" : "Tidak"
  if (typeof value === "object") return JSON.stringify(value)
  return String(value)
}

function officialNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value !== "string") return null
  const normalized = value.replace(/[^\d-]/g, "")
  if (!normalized || normalized === "-") return null
  const parsed = Number(normalized)
  return Number.isFinite(parsed) ? parsed : null
}

function statusLabel(value: unknown): "Ya" | "Tidak" | null {
  if (typeof value === "boolean") return value ? "Ya" : "Tidak"
  if (value == null || value === "") return null
  const normalized = String(value).trim().toLocaleLowerCase("id-ID")
  if (["1", "y", "yes", "true", "ya", "eligible", "available"].includes(normalized)) return "Ya"
  if (["0", "n", "no", "false", "tidak", "not eligible", "unavailable"].includes(normalized)) return "Tidak"
  return null
}

const SPECIAL_NOTATION_INFO: Record<string, string> = {
  B: "Permohonan pailit atau dalam kondisi pailit.",
  C: "Perkara hukum berdampak material.",
  F: "Sanksi OJK kategori ringan.",
  G: "Sanksi OJK kategori sedang.",
  I: "Tanpa saham hak suara multipel; tercatat di Papan Ekonomi Baru.",
  K: "Saham hak suara multipel; tercatat di Papan Ekonomi Baru.",
  L: "Belum menyampaikan laporan keuangan.",
  M: "Ada permohonan PKPU.",
  N: "Saham hak suara multipel; tidak tercatat di Papan Ekonomi Baru.",
  P: "Belum memenuhi minimum saham free float.",
  Q: "Pembatasan kegiatan usaha oleh regulator.",
  V: "Sanksi OJK kategori berat.",
  X: "Tercatat di Papan Pemantauan Khusus.",
  Y: "Belum menyelenggarakan RUPST sesuai batas waktu BEI.",
  A: "Notasi lama; tidak berlaku sejak 30 November 2026.",
  D: "Notasi lama; tidak berlaku sejak 30 November 2026.",
  E: "Notasi lama; tidak berlaku sejak 30 November 2026.",
  S: "Notasi lama; tidak berlaku sejak 30 November 2026.",
}

function notationCodes(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).map((item) => item.trim().toUpperCase()).filter((item) => /^[A-Z]$/.test(item))
  if (typeof value !== "string" || !/^[A-Za-z](?:[.,;\s]+[A-Za-z])*$/.test(value.trim())) return []
  return value.toUpperCase().split(/[^A-Z]+/).filter(Boolean)
}

function IDXBrokerSummary({ symbol }: { symbol: string }) {
  const { data, error, isLoading } = useQuery({
    queryKey: ["idx-broker-summary"],
    queryFn: () => api.get<IDXBrokerSummaryResponse>("/api/idx/broker-summary"),
    staleTime: 5 * 60_000,
  })
  return <div className="rounded-lg border p-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div><p className="font-medium">Ringkasan broker BEI</p><p className="mt-1 text-xs text-muted-foreground">Data agregat seluruh pasar, bukan rincian broker untuk {symbol}.</p></div>
      <a href="https://www.idx.co.id/id/data-pasar/ringkasan-perdagangan/ringkasan-broker/" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs underline underline-offset-4">Sumber BEI <ExternalLink className="size-3" /></a>
    </div>
    {isLoading ? <div className="mt-3"><LoadingRows rows={2} /></div> : error ? <p className="mt-3 text-xs text-muted-foreground">Data broker belum tersedia dari feed. Buka sumber resmi untuk melihat data terbaru.</p> : data?.brokers?.length ? <>
      {data.date && <p className="mt-3 text-xs text-muted-foreground">Tanggal perdagangan: {dateLabel(String(data.date).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3"))}</p>}
      <div className="mt-2 overflow-x-auto"><table className="w-full min-w-[480px] text-left text-xs"><thead className="text-muted-foreground"><tr><th className="py-2 pr-3 font-medium">Kode / sekuritas</th><th className="py-2 px-2 text-right font-medium">Nilai</th><th className="py-2 px-2 text-right font-medium">Volume</th><th className="py-2 pl-2 text-right font-medium">Frekuensi</th></tr></thead><tbody className="divide-y">{data.brokers.slice(0, 5).map((broker) => <tr key={`${broker.code}-${broker.name}`}><td className="py-2 pr-3"><span className="font-medium">{broker.code}</span><span className="ml-2 text-muted-foreground">{broker.name}</span></td><td className="num px-2 py-2 text-right">{officialNumber(broker.value) == null ? "–" : `Rp ${compact(officialNumber(broker.value)!)}`}</td><td className="num px-2 py-2 text-right">{officialNumber(broker.volume) == null ? "–" : compact(officialNumber(broker.volume)!)}</td><td className="num py-2 pl-2 text-right">{officialNumber(broker.frequency) == null ? "–" : compact(officialNumber(broker.frequency)!)}</td></tr>)}</tbody></table></div>
    </> : <p className="mt-3 text-xs text-muted-foreground">Belum ada data broker untuk tanggal ini.</p>}
  </div>
}

function IDXTradingCard({ symbol }: { symbol: string }) {
  const { data, error, isLoading } = useQuery({
    queryKey: ["idx-stock-summary", symbol],
    queryFn: () => api.get<IDXTradeSummary>(`/api/idx/stock-summary?symbol=${encodeURIComponent(symbol)}`),
    staleTime: 5 * 60_000,
  })
  const notationText = data?.special_notations
  const codes = notationCodes(data?.special_notations)
  const board = data?.board
  const margin = statusLabel(data?.margin_eligible)
  const shortSelling = statusLabel(data?.short_selling_eligible)
  const stats: [string, unknown, "price" | "number" | "value"][] = [
    ["Penutupan sebelumnya", data?.previous, "price"], ["Pembukaan", data?.open, "price"], ["Transaksi pertama", data?.first_trade, "price"], ["Tertinggi", data?.high, "price"], ["Terendah", data?.low, "price"],
    ["Penutupan", data?.close, "price"], ["Perubahan", data?.change, "price"], ["Volume", data?.volume, "number"],
    ["Nilai transaksi", data?.value, "value"], ["Frekuensi", data?.frequency, "number"],
    ["Saham tercatat", data?.listed_shares, "number"], ["Saham dapat diperdagangkan", data?.tradable_shares, "number"],
  ]
  const tradeDetails: [string, unknown, "number" | "value" | "price"][] = [
    ["Bid terakhir", data?.bid, "price"], ["Volume bid", data?.bid_volume, "number"],
    ["Offer terakhir", data?.offer, "price"], ["Volume offer", data?.offer_volume, "number"],
    ["Indeks individual", data?.index_individual, "number"], ["Beli asing", data?.foreign_buy, "number"], ["Jual asing", data?.foreign_sell, "number"],
    ["Volume non-reguler", data?.non_regular_volume, "number"], ["Nilai non-reguler", data?.non_regular_value, "value"], ["Frekuensi non-reguler", data?.non_regular_frequency, "number"],
  ]
  const stockSummaryUrl = "https://www.idx.co.id/id/data-pasar/ringkasan-perdagangan/ringkasan-saham"
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>Ringkasan perdagangan BEI</CardTitle>
        <CardDescription>Ringkasan harian resmi emiten, notasi/papan, nilai dan frekuensi transaksi jika tersedia dari BEI.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error ? <div className="rounded-lg border p-3 text-sm"><p className="font-medium">Ringkasan BEI belum tersedia dari feed aplikasi.</p><a href={stockSummaryUrl} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-muted-foreground underline underline-offset-4">Cek langsung di situs BEI <ExternalLink className="size-3" /></a></div> : isLoading ? <LoadingRows rows={3} /> : data ? <>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><Badge variant="secondary">Sumber BEI</Badge>{data.date && <span>Tanggal perdagangan: {dateLabel(String(data.date).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3"))}</span>}{data.updated_at && <span>· diterima {dateTimeLabel(data.updated_at)}</span>}</div>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {stats.map(([label, raw, kind]) => {
              const value = officialNumber(raw)
              const formatted = value == null ? "Belum tersedia" : kind === "price" ? `Rp ${num(value)}` : kind === "value" ? `Rp ${compact(value)}` : compact(value)
              return <div key={label} className="min-w-0 rounded-lg bg-muted/40 p-3"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="num mt-1 truncate text-sm font-medium">{formatted}</dd></div>
            })}
          </dl>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Papan pencatatan</p><p className="mt-1 font-medium">{board ? idxValue(board) : "Periksa profil BEI"}</p></div>
            <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Notasi / catatan BEI</p>{codes.length ? <ul className="mt-1 space-y-1 text-sm">{codes.map((code) => <li key={code}><Badge variant={code === "X" ? "destructive" : "outline"} className="mr-2">{code}</Badge>{SPECIAL_NOTATION_INFO[code] ?? "Lihat keterangan resmi BEI."}</li>)}</ul> : <p className="mt-1 break-words text-sm font-medium">{notationText ? idxValue(notationText) : "Notasi khusus tersedia di kartu Fundamental & klasifikasi BEI jika feed memuatnya."}</p>}</div>
          </div>
          <div className="rounded-lg border p-3"><p className="text-sm font-medium">Rincian transaksi & antrean terakhir</p><dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">{tradeDetails.map(([label, raw, kind]) => { const value = officialNumber(raw); return <div key={label} className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="num mt-1 break-words text-sm font-medium">{value == null ? "Belum tersedia" : kind === "price" ? `Rp ${num(value)}` : kind === "value" ? `Rp ${compact(value)}` : compact(value)}</dd></div> })}</dl><p className="mt-3 text-xs text-muted-foreground">Bid dan offer berasal dari ringkasan harian BEI, bukan order book real-time.</p></div>
          <div className="grid gap-3 sm:grid-cols-2">
            {([["Saham margin", margin], ["Short selling", shortSelling]] as const).map(([label, status]) => <div key={label} className="flex min-w-0 items-center justify-between gap-3 rounded-lg border p-3"><div><p className="text-xs text-muted-foreground">{label}</p><p className="mt-1 text-sm font-medium">{status ?? "Status per saham tidak tersedia dari feed ini"}</p></div><a href={stockSummaryUrl} target="_blank" rel="noopener noreferrer" className="shrink-0 text-xs underline underline-offset-4">Cek di BEI</a></div>)}
          </div>
        </> : null}
        <details className="rounded-lg border px-3 py-2">
          <summary className="cursor-pointer text-sm font-medium">Data BEI lainnya</summary>
          <div className="grid gap-3 py-3 sm:grid-cols-2">
            <IDXBrokerSummary symbol={symbol} />
            <div className="rounded-lg border p-3"><p className="font-medium">Daftar margin & short selling</p><p className="mt-1 text-xs text-muted-foreground">Status per emiten ditampilkan hanya jika tersedia dari feed. Periksa tab resmi BEI untuk daftar terbaru.</p><a href={stockSummaryUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs underline underline-offset-4">Buka ringkasan saham BEI <ExternalLink className="size-3" /></a></div>
            <div className="rounded-lg border p-3"><p className="font-medium">Notasi khusus & papan pemantauan</p><p className="mt-1 text-xs text-muted-foreground">Kode yang diterima dari ringkasan ditampilkan dengan keterangannya. Cek daftar resmi jika kode tidak tersedia di feed.</p><a href="https://www.idx.co.id/id/perusahaan-tercatat/notasi-khusus/" target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs underline underline-offset-4">Lihat notasi BEI <ExternalLink className="size-3" /></a><a href="https://www.idx.co.id/id/perusahaan-tercatat/daftar-efek-pemantauan-khusus/" target="_blank" rel="noopener noreferrer" className="ml-3 inline-flex items-center gap-1 text-xs underline underline-offset-4">Papan Pemantauan Khusus <ExternalLink className="size-3" /></a></div>
          </div>
        </details>
      </CardContent>
    </Card>
  )
}

function IDXDisclosureCard({ symbol }: { symbol: string }) {
  const { data, error, isLoading } = useQuery({
    queryKey: ["idx-disclosures", symbol],
    queryFn: () => api.get<IDXDisclosureResponse>(`/api/idx/disclosures?symbol=${encodeURIComponent(symbol)}`),
    staleTime: 30 * 60_000,
  })
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>Keterbukaan informasi BEI</CardTitle>
        <CardDescription>Pengumuman dan dokumen resmi emiten dalam 12 bulan terakhir.</CardDescription>
      </CardHeader>
      <CardContent>
        {error ? <div className="rounded-lg border p-3 text-sm"><p className="font-medium">Pengumuman BEI belum tersedia di aplikasi.</p><a href={`https://www.idx.co.id/id/perusahaan-tercatat/keterbukaan-informasi/?search=${encodeURIComponent(symbol)}`} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-muted-foreground underline underline-offset-4">Cari pengumuman {symbol} di BEI <ExternalLink className="size-3" /></a></div> : isLoading ? <LoadingRows rows={4} /> : !data?.disclosures.length ? <EmptyState>Belum ada pengumuman dalam periode ini.</EmptyState> : <div className="max-h-[34rem] divide-y overflow-y-auto rounded-lg border px-3">
          {data.disclosures.slice(0, 40).map((item) => <article key={item.id} className="py-3 first:pt-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><time>{dateLabel(item.date)}</time><Badge variant="outline" className="text-[10px]">{item.category}</Badge></div>
            <p className="mt-1 text-sm font-medium leading-snug">{item.title}</p>
            {item.documents.length > 0 && <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">{item.documents.map((document) => <a key={document.url} href={document.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs underline underline-offset-4">{document.name}<ExternalLink className="size-3" /></a>)}</div>}
          </article>)}
        </div>}
        {data?.updated_at && <p className="mt-3 text-xs text-muted-foreground">Sumber BEI · daftar diterima {dateTimeLabel(data.updated_at)} · <a href={data.source_url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">buka seluruh pengumuman</a>.</p>}
      </CardContent>
    </Card>
  )
}

function feedNumeric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value !== "string" || !value.trim()) return null
  let raw = value.trim().replace(/[^\d,.-]/g, "")
  if (raw.includes(",") && raw.includes(".")) raw = raw.replace(/\./g, "").replace(",", ".")
  else if (raw.includes(",")) raw = raw.replace(",", ".")
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : null
}

function FundamentalDirection({ roe, npm }: { roe: number | null; npm: number | null }) {
  const available = [roe, npm].filter((value): value is number => value != null)
  const positive = available.filter((value) => value > 0).length
  const negative = available.filter((value) => value < 0).length
  const complete = available.length === 2
  const title = !complete
    ? "Belum cukup data"
    : positive === 2
      ? "Fundamental condong positif"
      : negative === 2
        ? "Fundamental perlu perhatian"
        : "Arah fundamental campuran"
  const color = !complete || (positive > 0 && negative > 0)
    ? "text-amber-600 dark:text-amber-400"
    : positive === 2
      ? "text-emerald-600 dark:text-emerald-400"
      : "text-destructive"

  return <div className="rounded-lg border bg-muted/20 p-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="text-xs font-medium text-muted-foreground">Arah fundamental · ROE + NPM</p>
        <p className={`mt-1 text-sm font-semibold ${color}`}>{title}</p>
      </div>
      <Badge variant="outline">{complete ? `${positive}/2 rasio positif` : `${available.length}/2 rasio tersedia`}</Badge>
    </div>
    <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
      Mengikuti temuan jurnal bahwa ROE dan NPM berhubungan positif secara signifikan dengan harga saham pada sampel emiten industri 2020–2022. DER dan PER tidak dipakai untuk menentukan arah karena hasilnya tidak signifikan. Ini pembacaan kondisi rasio saat ini, bukan prediksi harga.
    </p>
  </div>
}

function IDXFundamentalsCard({ symbol, stock }: { symbol: string; stock?: StockInfo }) {
  const { data, error, isLoading } = useQuery({
    queryKey: ["idx-fundamentals", symbol],
    queryFn: () => api.get<IDXFundamentals>(`/api/idx/fundamentals?symbol=${encodeURIComponent(symbol)}`),
    staleTime: 60 * 60_000,
  })
  const indices = String(data?.indices ?? "").split(/[;,]/).map((item) => item.trim()).filter(Boolean)
  const special = notationCodes(data?.notation)
  const umaDate = data?.uma_date ? String(data.uma_date).slice(0, 10) : null
  const shariaIndices = indices.filter((item) => /^(ISSI|JII|JII70)$/i.test(item))
  const roeOfficial = feedNumeric(data?.roe)
  const npmOfficial = feedNumeric(data?.npm)
  const roeForDirection = roeOfficial ?? (stock?.return_on_equity == null ? null : stock.return_on_equity * 100)
  const npmForDirection = npmOfficial ?? (stock?.profit_margin == null ? null : stock.profit_margin * 100)
  const metrics: { label: string; key: keyof IDXFundamentals; unit?: string; fallback?: number | null; fallbackFraction?: boolean }[] = [
    { label: "Kapitalisasi pasar", key: "market_cap", unit: "rupiah", fallback: stock?.market_cap },
    { label: "Pendapatan", key: "revenue", unit: "revenue", fallback: stock?.total_revenue },
    { label: "PER", key: "per", unit: "kali", fallback: stock?.pe_ratio },
    { label: "PBV", key: "pbv", unit: "kali", fallback: stock?.pb_ratio },
    { label: "NPM", key: "npm", unit: "%", fallback: stock?.profit_margin, fallbackFraction: true },
    { label: "ROA", key: "roa", unit: "%", fallback: stock?.return_on_assets, fallbackFraction: true },
    { label: "ROE", key: "roe", unit: "%", fallback: stock?.return_on_equity, fallbackFraction: true },
    { label: "DER", key: "der", unit: "", fallback: stock?.debt_to_equity },
  ]
  const changes: [string, unknown][] = [["1 bulan", data?.change_4w], ["3 bulan", data?.change_13w], ["6 bulan", data?.change_26w], ["12 bulan", data?.change_52w], ["Bulan berjalan", data?.change_mtd], ["Tahun berjalan", data?.change_ytd]]
  return <Card className="mt-4">
    <CardHeader>
      <CardTitle>Fundamental & klasifikasi BEI</CardTitle>
      <CardDescription>Rasio, kategori emiten, status perdagangan, dan perubahan harga menurut Stock Screener BEI.</CardDescription>
    </CardHeader>
    <CardContent className="space-y-4">
      {error ? <div className="rounded-lg border p-3 text-sm"><p className="font-medium">Data screener BEI belum tersedia.</p><a href="https://www.idx.co.id/id/investhub/stock-screener/" target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-muted-foreground underline underline-offset-4">Buka Stock Screener BEI <ExternalLink className="size-3" /></a></div> : isLoading || !data ? <LoadingRows rows={4} /> : <>
        <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-4">
          {metrics.map(({ label, key, unit, fallback, fallbackFraction }) => {
            const raw = data[key]
            const official = feedNumeric(raw)
            const value = official ?? (fallback == null ? null : fallbackFraction && unit === "%" ? fallback * 100 : fallback)
            const fromYahoo = official == null && fallback != null
            let formatted = "Belum tersedia"
            if (value != null) {
              if (unit === "rupiah") formatted = `Rp ${compact(value)}`
              else if (unit === "revenue") formatted = `Rp ${compact(fromYahoo ? value : value * 1_000_000)}`
              else formatted = `${num(value, 2)}${unit === "%" ? "%" : unit ? ` ${unit}` : ""}`
            }
            return <div key={label} className="min-w-0 rounded-lg bg-muted/40 p-3"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 break-words text-sm font-semibold">{formatted}</dd><p className="mt-1 text-[11px] text-muted-foreground">{fromYahoo ? "Yahoo Finance" : official != null ? "Sumber BEI" : "Belum ada nilai pada feed"}</p></div>
          })}
        </div>
        <FundamentalDirection roe={roeForDirection} npm={npmForDirection} />
        <div className="grid gap-3 md:grid-cols-2">
          <div className="min-w-0 rounded-lg border p-3"><p className="text-xs font-medium text-muted-foreground">Klasifikasi</p><p className="mt-1 break-words text-sm font-medium">{[data.sector, data.sub_sector, data.industry, data.sub_industry].filter(Boolean).join(" · ") || "Belum tersedia"}</p><p className="mt-2 text-xs text-muted-foreground">Daftar indeks BEI</p><div className="mt-1 flex flex-wrap gap-1">{indices.length ? indices.map((index) => <Badge key={index} variant="secondary">{index}</Badge>) : <span className="text-sm text-muted-foreground">Belum tersedia di feed untuk {symbol}</span>}</div><p className="mt-2 text-xs text-muted-foreground">Keanggotaan indeks syariah</p><p className="mt-1 text-sm">{shariaIndices.length ? <span className="font-medium">Tercatat di {shariaIndices.join(", ")}</span> : "Tidak dicantumkan pada data indeks BEI yang diterima"}</p></div>
          <div className="min-w-0 rounded-lg border p-3"><p className="text-xs font-medium text-muted-foreground">Status & aksi emiten</p><div className="mt-2 flex flex-wrap gap-2">{typeof data.trading_status === "string" && data.trading_status ? <Badge variant="outline">Status: {data.trading_status}</Badge> : <span className="text-sm text-muted-foreground">Status perdagangan belum tersedia</span>}{umaDate && <Badge variant="destructive">UMA · {dateLabel(umaDate)}</Badge>}</div>{special.length > 0 && <ul className="mt-2 space-y-1.5">{special.map((code) => <li key={code} className="flex min-w-0 items-start gap-2 text-xs"><Badge variant={code === "X" ? "destructive" : "outline"} className="shrink-0">{code}</Badge><span className="min-w-0 break-words text-muted-foreground">{SPECIAL_NOTATION_INFO[code] ?? "Lihat keterangan resmi BEI."}</span></li>)}</ul>}{data.corporate_action != null && String(data.corporate_action) && <p className="mt-2 break-words text-sm">Aksi terakhir: <span className="font-medium">{idxValue(data.corporate_action)}</span>{data.corporate_action_date != null && String(data.corporate_action_date) ? ` · ${dateLabel(String(data.corporate_action_date).slice(0, 10))}` : ""}</p>}</div>
        </div>
        <div className="rounded-lg border p-3"><p className="text-xs font-medium text-muted-foreground">Perubahan harga</p><div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3">{changes.map(([label, raw]) => { const value = feedNumeric(raw); return <div key={label}><p className="text-xs text-muted-foreground">{label}</p><p className={`num mt-1 text-sm font-medium ${value == null ? "" : value > 0 ? "text-emerald-500" : value < 0 ? "text-destructive" : ""}`}>{value == null ? "–" : `${value > 0 ? "+" : ""}${num(value, 2)}%`}</p></div> })}</div></div>
        <details className="rounded-lg border px-3 py-2"><summary className="cursor-pointer text-sm font-medium">Arti rasio</summary><dl className="mt-3 grid gap-3 border-t pt-3 sm:grid-cols-2 lg:grid-cols-4">{[["PER", "Harga saham dibanding laba per saham."], ["PBV", "Harga saham dibanding nilai buku per saham."], ["NPM", "Porsi laba bersih dari pendapatan."], ["ROA", "Laba bersih dibanding total aset."], ["ROE", "Laba bersih dibanding ekuitas."], ["DER", "Perbandingan utang dengan ekuitas."]].map(([name, description]) => <div key={name}><dt className="text-xs font-medium">{name}</dt><dd className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</dd></div>)}</dl></details>
        <details className="rounded-lg border px-3 py-2"><summary className="cursor-pointer text-sm font-medium">Seluruh field screener BEI ({Object.keys(data.raw_fundamentals ?? {}).length})</summary><dl className="mt-3 grid gap-3 border-t pt-3 sm:grid-cols-2 lg:grid-cols-4">{Object.entries(data.raw_fundamentals ?? {}).map(([key, value]) => <div key={key} className="min-w-0"><dt className="break-words text-xs text-muted-foreground">{idxFieldLabel(key)}</dt><dd className="mt-1 break-words text-sm font-medium">{idxValue(value)}</dd></div>)}</dl></details>
        <p className="text-xs leading-relaxed text-muted-foreground">{data.period_note} Kapitalisasi dan perubahan harga memakai acuan akhir bulan; rasio memakai laporan terakhir yang dilaporkan. Rasio tanpa nilai di feed ditandai belum tersedia.</p>
        <div className="text-xs text-muted-foreground">Sumber: <a href={data.source_url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">Stock Screener BEI <ExternalLink className="inline size-3" /></a> · diperbarui {dateTimeLabel(data.updated_at)}</div>
      </>}
    </CardContent>
  </Card>
}

const SIGNAL_TICKER_LABEL: Record<SignalType, string> = {
  STRONG_BUY: "BELI KUAT",
  BUY: "BELI",
  HOLD: "TAHAN",
  SELL: "JUAL",
  STRONG_SELL: "JUAL KUAT",
}

function StockSignalTicker({ symbol, stock, outlook }: { symbol: string; stock?: StockInfo; outlook?: OutlookResponse }) {
  const { data: fundamentals } = useQuery({
    queryKey: ["idx-fundamentals", symbol],
    queryFn: () => api.get<IDXFundamentals>(`/api/idx/fundamentals?symbol=${encodeURIComponent(symbol)}`),
    staleTime: 60 * 60_000,
  })
  const roe = feedNumeric(fundamentals?.roe) ?? (stock?.return_on_equity == null ? null : stock.return_on_equity * 100)
  const npm = feedNumeric(fundamentals?.npm) ?? (stock?.profit_margin == null ? null : stock.profit_margin * 100)
  const fundamentalLabel = roe == null || npm == null
    ? "Belum cukup data"
    : roe > 0 && npm > 0
      ? "Positif · ROE + NPM"
      : roe < 0 && npm < 0
        ? "Perlu perhatian · ROE + NPM negatif"
        : "Campuran · ROE / NPM berbeda arah"
  const sig = outlook?.signal
  const summary = `${symbol}. Arah ${sig ? SIGNAL_TICKER_LABEL[sig.signal] : "belum tersedia"}. Stop loss ${sig?.stop_loss == null ? "belum tersedia" : idr(sig.stop_loss)}. Target ${sig?.target == null ? "belum tersedia" : idr(sig.target)}. Fundamental ${fundamentalLabel}.`
  const fundamentalTone = roe == null || npm == null
    ? "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800/70 dark:bg-amber-950/45 dark:text-amber-100"
    : roe > 0 && npm > 0
      ? "border-emerald-300 bg-emerald-50 text-emerald-950 dark:border-emerald-800/70 dark:bg-emerald-950/45 dark:text-emerald-100"
      : roe < 0 && npm < 0
        ? "border-red-300 bg-red-50 text-red-950 dark:border-red-900/70 dark:bg-red-950/45 dark:text-red-100"
        : "border-orange-300 bg-orange-50 text-orange-950 dark:border-orange-900/70 dark:bg-orange-950/45 dark:text-orange-100"
  const metrics = <>
    <div className="flex min-w-28 shrink-0 flex-col justify-center rounded-md border border-amber-300/80 bg-amber-50/80 px-3 py-1.5 dark:border-amber-800/60 dark:bg-zinc-950/35">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-900/70 dark:text-amber-100/65">Arah sinyal</span>
      <span className="mt-0.5">{sig ? <SignalBadge signal={sig.signal} /> : <span className="text-xs font-semibold">Belum tersedia</span>}</span>
    </div>
    <div className="flex min-w-24 shrink-0 flex-col justify-center rounded-md border border-amber-300/80 bg-amber-50/80 px-3 py-1.5 dark:border-amber-800/60 dark:bg-zinc-950/35">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-900/70 dark:text-amber-100/65">Keyakinan</span>
      <span className="num mt-0.5 text-sm font-bold">{sig ? `${num(sig.confidence, 0)}%` : "–"}</span>
    </div>
    <div className="flex min-w-32 shrink-0 flex-col justify-center rounded-md border border-amber-300/80 bg-amber-50/80 px-3 py-1.5 dark:border-amber-800/60 dark:bg-zinc-950/35">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-900/70 dark:text-amber-100/65">Stop loss</span>
      <span className="num mt-0.5 text-sm font-bold text-red-800 dark:text-red-300">{sig?.stop_loss == null ? "Belum tersedia" : idr(sig.stop_loss)}</span>
    </div>
    <div className="flex min-w-32 shrink-0 flex-col justify-center rounded-md border border-amber-300/80 bg-amber-50/80 px-3 py-1.5 dark:border-amber-800/60 dark:bg-zinc-950/35">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-900/70 dark:text-amber-100/65">Target</span>
      <span className="num mt-0.5 text-sm font-bold text-emerald-800 dark:text-emerald-300">{sig?.target == null ? "Belum tersedia" : idr(sig.target)}</span>
    </div>
    <div className={`flex min-w-44 shrink-0 flex-col justify-center rounded-md border px-3 py-1.5 ${fundamentalTone}`}>
      <span className="text-[10px] font-semibold uppercase tracking-wider opacity-75">Fundamental · ROE + NPM</span>
      <span className="mt-0.5 text-xs font-bold">{fundamentalLabel}</span>
    </div>
  </>
  return <section className="mb-4 overflow-hidden rounded-lg border border-amber-300 bg-amber-100/90 text-amber-950 shadow-sm dark:border-amber-800/70 dark:bg-[#241d10] dark:text-amber-50" aria-label={`Ringkasan sinyal ${symbol}`}>
    <div className="flex items-center justify-between gap-3 border-b border-amber-300/80 px-3 py-1.5 dark:border-amber-800/60 sm:px-4">
      <p className="text-[10px] font-bold uppercase tracking-[0.14em] sm:text-xs">Ringkasan sinyal · {symbol}</p>
      <p className="text-[10px] text-amber-950/70 dark:text-amber-100/65 sm:text-xs">{sig?.trading_date ? `Data per ${dateLabel(sig.trading_date)}` : "Menunggu data sinyal"} · arah analisis, bukan kepastian</p>
    </div>
    <div className="stock-signal-marquee" role="status" aria-label={summary}>
      <div className="stock-signal-marquee-track gap-2 px-2 py-2" aria-hidden="true">
        <div className="flex shrink-0 items-stretch gap-2">{metrics}</div>
        <div className="flex shrink-0 items-stretch gap-2">{metrics}</div>
      </div>
    </div>
  </section>
}

function IDXFinancialReportsCard({ symbol }: { symbol: string }) {
  const { data, error, isLoading } = useQuery({
    queryKey: ["idx-financial-reports", symbol],
    queryFn: () => api.get<IDXIssuerReportsResponse>(`/api/idx/financial-reports?symbol=${encodeURIComponent(symbol)}`),
    staleTime: 60 * 60_000,
  })
  return <Card className="mt-4">
    <CardHeader><CardTitle>Laporan keuangan resmi BEI</CardTitle><CardDescription>Dokumen yang disampaikan emiten, dengan tautan langsung ke lampiran resmi.</CardDescription></CardHeader>
    <CardContent>
      {isLoading ? <LoadingRows rows={3} /> : error ? <div className="rounded-lg border p-3 text-sm"><p className="font-medium">Dokumen belum berhasil dimuat.</p><a href={`https://www.idx.co.id/id/perusahaan-tercatat/laporan-keuangan-dan-tahunan/?kodeEmiten=${encodeURIComponent(symbol)}`} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-muted-foreground underline underline-offset-4">Cari laporan {symbol} di BEI <ExternalLink className="size-3" /></a></div> : !data?.reports.length ? <div className="rounded-lg border p-3 text-sm text-muted-foreground">Belum ada dokumen pada feed laporan. <a href={`https://www.idx.co.id/id/perusahaan-tercatat/laporan-keuangan-dan-tahunan/?kodeEmiten=${encodeURIComponent(symbol)}`} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">Buka arsip BEI</a>.</div> : <div className="max-h-80 min-w-0 overflow-x-hidden overflow-y-auto rounded-lg border px-3">{data.reports.map((report) => <article key={report.id} className="min-w-0 space-y-2 border-b py-3 last:border-b-0">
        <div className="min-w-0">
          <p className="break-words text-sm font-medium">{report.description}</p>
          <p className="mt-1 break-words text-xs text-muted-foreground">{dateLabel(report.date)}{report.company_name ? ` · ${report.company_name}` : ""}</p>
        </div>
        <div className="flex min-w-0 flex-wrap gap-2">
          {report.attachments.length ? report.attachments.map((file) => <a key={file.url} href={file.url} target="_blank" rel="noopener noreferrer" title={file.name} className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs underline-offset-4 hover:underline"><span className="min-w-0 truncate">{file.name}</span><ExternalLink className="size-3 shrink-0" /></a>) : <a href={data.source_url} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1 text-xs underline underline-offset-4">Lihat di BEI <ExternalLink className="size-3 shrink-0" /></a>}
        </div>
      </article>)}</div>}
      {data?.updated_at && <p className="mt-3 text-xs text-muted-foreground">Sumber BEI · dokumen resmi, diterima {dateTimeLabel(data.updated_at)}.</p>}
    </CardContent>
  </Card>
}

function IDXCorporateActionsCard({ symbol }: { symbol: string }) {
  const { data: profile } = useQuery({
    queryKey: ["idx-company-profile", symbol],
    queryFn: () => api.get<IDXIssuerResponse>(`/api/ownership?symbols=${encodeURIComponent(symbol)}`),
    staleTime: 12 * 60 * 60_000,
  })
  const { data: notices, isLoading, error } = useQuery({
    queryKey: ["idx-disclosures", symbol],
    queryFn: () => api.get<IDXDisclosureResponse>(`/api/idx/disclosures?symbol=${encodeURIComponent(symbol)}`),
    staleTime: 30 * 60_000,
  })
  const dividends = profile?.companies[0]?.idx_sections?.Dividen ?? []
  const actions = (notices?.disclosures ?? []).filter((item) => ["Aksi korporasi", "RUPS"].includes(item.category)).slice(0, 12)
  const tradingNotices = (notices?.disclosures ?? []).filter((item) => item.category === "Perdagangan").slice(0, 6)
  return <Card className="mt-4">
    <CardHeader><CardTitle>Aksi korporasi & jadwal penting</CardTitle><CardDescription>Jadwal dividen terstruktur dari profil BEI dan pengumuman aksi emiten terbaru.</CardDescription></CardHeader>
    <CardContent className="space-y-4">
      {dividends.length > 0 && <section><h3 className="mb-2 text-sm font-medium">Dividen</h3><div className="grid gap-3 sm:grid-cols-2">{dividends.slice(0, 6).map((entry, index) => { const row = entry as Record<string, unknown>; const dates: [string, string][] = [["Cum date", "TanggalCum"], ["Ex date", "TanggalExRegulerDanNegosiasi"], ["Recording", "TanggalDPS"], ["Pembayaran", "TanggalPembayaran"]]; return <div key={`${String(row.TahunBuku ?? "dividen")}-${index}`} className="min-w-0 rounded-lg border p-3"><div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">Tahun buku {idxValue(row.TahunBuku)}</span><span className="num text-sm">{feedNumeric(row.CashDividenPerSaham) == null ? "Nilai per saham –" : `Rp ${num(feedNumeric(row.CashDividenPerSaham)!, 2)} / saham`}</span></div><dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2">{dates.map(([label, key]) => <div key={key}><dt className="text-[11px] text-muted-foreground">{label}</dt><dd className="mt-0.5 text-xs font-medium">{row[key] ? dateLabel(String(row[key]).slice(0, 10)) : "Belum diumumkan"}</dd></div>)}</dl></div> })}</div></section>}
      <section><h3 className="mb-2 text-sm font-medium">Catatan perdagangan</h3>{tradingNotices.length ? <div className="space-y-2">{tradingNotices.map((item) => <a key={item.id} href={item.documents[0]?.url ?? notices?.source_url} target="_blank" rel="noopener noreferrer" className="flex min-w-0 items-start justify-between gap-3 rounded-lg border p-3 hover:bg-muted/30"><span className="min-w-0"><span className="flex flex-wrap items-center gap-2"><Badge variant="outline">Perdagangan</Badge><time className="text-xs text-muted-foreground">{dateLabel(item.date)}</time></span><span className="mt-1 block break-words text-sm font-medium">{item.title}</span></span><ExternalLink className="mt-1 size-4 shrink-0 text-muted-foreground" /></a>)}</div> : <p className="rounded-lg border p-3 text-sm text-muted-foreground">Tidak ada pengumuman UMA atau suspensi yang terdeteksi di hasil BEI yang dimuat.</p>}</section>
      <section><div className="mb-2 flex items-center justify-between gap-3"><h3 className="text-sm font-medium">Pengumuman aksi & RUPS</h3><a href={`https://www.idx.co.id/id/perusahaan-tercatat/keterbukaan-informasi/?search=${encodeURIComponent(symbol)}`} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 text-xs underline underline-offset-4">Arsip BEI <ExternalLink className="size-3" /></a></div>{isLoading ? <LoadingRows rows={2} /> : error ? <p className="rounded-lg border p-3 text-sm text-muted-foreground">Pengumuman belum dapat dimuat. Coba arsip resmi BEI.</p> : actions.length ? <div className="max-h-72 divide-y overflow-y-auto rounded-lg border px-3">{actions.map((item) => <article key={item.id} className="flex min-w-0 flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><Badge variant="outline">{item.category}</Badge><time className="text-xs text-muted-foreground">{dateLabel(item.date)}</time></div><p className="mt-1 break-words text-sm font-medium">{item.title}</p></div>{item.documents[0] && <a href={item.documents[0].url} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 text-xs underline underline-offset-4">Detail <ExternalLink className="size-3" /></a>}</article>)}</div> : <p className="rounded-lg border p-3 text-sm text-muted-foreground">Belum ada pengumuman aksi atau RUPS pada periode yang dimuat.</p>}</section>
      <p className="text-xs leading-relaxed text-muted-foreground">Tanggal dividen berasal dari profil emiten BEI. Tanggal aksi lain mengikuti isi pengumuman; periksa dokumennya untuk jadwal rinci.</p>
    </CardContent>
  </Card>
}

function recordTitle(record: Record<string, unknown>, fallback: string) {
  const titleKey = Object.keys(record).find((key) => ["nama", "name", "namaemiten", "namapemegang", "jabatan"].includes(key.toLocaleLowerCase("id-ID")))
  return titleKey ? idxValue(record[titleKey]) : fallback
}

function sectionGroup(key: string) {
  const normalized = key.toLocaleLowerCase("id-ID")
  if (["pemegang", "shareholder", "saham"].some((term) => normalized.includes(term))) return "holders"
  if (["direktur", "komisaris", "audit", "sekretaris", "board", "management"].some((term) => normalized.includes(term))) return "governance"
  if (["anakperusahaan", "subsidiar", "affiliat"].some((term) => normalized.includes(term))) return "subsidiaries"
  if (["obligasi", "bond", "dividen", "dividend", "waran"].some((term) => normalized.includes(term))) return "corporate"
  return "other"
}

function IDXDataCard({ symbol }: { symbol: string }) {
  const { data, error, isLoading } = useQuery({
    queryKey: ["idx-company-profile", symbol],
    queryFn: () => api.get<IDXIssuerResponse>(`/api/ownership?symbols=${encodeURIComponent(symbol)}`),
    staleTime: 12 * 60 * 60_000,
  })
  const company = data?.companies[0]
  const fields = Object.entries(company?.idx_profile ?? {}).filter(([, value]) => value != null && value !== "")
  const sections = Object.entries(company?.idx_sections ?? {}).filter(([, rows]) => Array.isArray(rows) && rows.length > 0)
  const profile = company?.idx_profile ?? {}
  const findProfileField = (matcher: RegExp) => fields.find(([key]) => matcher.test(key.toLocaleLowerCase("id-ID")))
  const featuredFields = [
    ["Klasifikasi", findProfileField(/^sektor$/i), findProfileField(/^subsektor$|^subsektorusaha$/i), findProfileField(/^industri$|^subindustri$/i)],
    ["Pencatatan", findProfileField(/papanpencatatan|listingboard/i), findProfileField(/tanggalpencatatan|tanggallisting|listingdate/i)],
    ["Kegiatan usaha", findProfileField(/kegiatanusahautama|kegiatanusaha|mainbusiness/i)],
    ["Alamat", findProfileField(/^alamat$|alamatkantor|address/i)],
    ["Kontak", findProfileField(/^(telp|telepon|phone|email|fax)$/i), findProfileField(/website|situs/i)],
  ] as const
  const featuredKeys = new Set(featuredFields.flatMap(([, ...items]) => items.flatMap((item) => item ? [item[0]] : [])))
  const extraProfileFields = fields.filter(([key]) => !featuredKeys.has(key) && !["logo", "kodeemiten", "namaemiten"].includes(key.toLocaleLowerCase("id-ID")))
  const sectionGroups = [
    ["governance", "Pengurus & tata kelola"],
    ["holders", "Pemegang saham"],
    ["subsidiaries", "Anak perusahaan & afiliasi"],
    ["corporate", "Aksi korporasi & efek lain"],
    ["other", "Data BEI lainnya"],
  ] as const

  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>Data emiten BEI</CardTitle>
        <CardDescription>Profil resmi dan seluruh bagian data yang tersedia dari BEI untuk {symbol}.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {error ? <ErrorState error={error} title="Data profil BEI tidak tersedia" /> : isLoading || !company ? <LoadingRows rows={5} /> : <>
          {featuredFields.some(([, ...items]) => items.some(Boolean)) && <dl className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {featuredFields.map(([group, ...items]) => {
              const available = items.filter((item): item is [string, unknown] => Boolean(item))
              if (!available.length) return null
              return <div key={group} className="min-w-0 rounded-lg bg-muted/50 p-3">
                <dt className="text-xs font-medium text-muted-foreground">{group}</dt>
                <dd className="mt-1 space-y-1 break-words text-sm font-medium">{available.map(([key, value]) => <div key={key}>{idxValue(value)}</div>)}</dd>
              </div>
            })}
          </dl>}

          {extraProfileFields.length > 0 && <details className="group rounded-lg border">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              Rincian profil lainnya <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
            </summary>
            <dl className="grid min-w-0 gap-3 border-t p-4 sm:grid-cols-2">
              {extraProfileFields.map(([key, value]) => <div key={key} className="min-w-0"><dt className="text-xs text-muted-foreground">{idxFieldLabel(key)}</dt><dd className="mt-1 break-words text-sm font-medium">{idxValue(value)}</dd></div>)}
              {typeof profile.Logo === "string" && <div><dt className="text-xs text-muted-foreground">Logo resmi</dt><dd className="mt-1 text-sm"><a href={profile.Logo.startsWith("http") ? profile.Logo : `https://www.idx.co.id${profile.Logo}`} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">Buka logo BEI</a></dd></div>}
            </dl>
          </details>}

          {sections.length > 0 && <div className="space-y-2 border-t pt-4">
            <h3 className="text-sm font-semibold">Data lain dari BEI</h3>
            <div className="space-y-2">
              {sectionGroups.map(([groupId, title]) => {
                const groupSections = sections.filter(([key]) => sectionGroup(key) === groupId)
                if (!groupSections.length) return null
                const count = groupSections.reduce((sum, [, rows]) => sum + rows.length, 0)
                return <details key={groupId} className="group rounded-lg border">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <span>{title}<span className="ml-2 text-xs font-normal text-muted-foreground">{count} data</span></span>
                    <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
                  </summary>
                  <div className="space-y-4 border-t p-4">
                    {groupSections.map(([key, rows]) => <section key={key} className="min-w-0">
                      {groupSections.length > 1 && <h4 className="mb-2 text-xs font-medium text-muted-foreground">{idxFieldLabel(key)}</h4>}
                      <div className="max-h-96 divide-y overflow-y-auto rounded-md border">
                        {rows.map((row, index) => {
                          const record = row && typeof row === "object" && !Array.isArray(row) ? row as Record<string, unknown> : { Data: row }
                          const entries = Object.entries(record).filter(([, value]) => value != null && value !== "")
                          return <article key={`${key}-${index}`} className="min-w-0 px-3 py-3">
                            <h5 className="mb-2 break-words text-sm font-medium">{recordTitle(record, `${idxFieldLabel(key)} ${index + 1}`)}</h5>
                            <dl className="grid min-w-0 gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
                              {entries.filter(([field]) => field.toLocaleLowerCase("id-ID") !== "nama" && field.toLocaleLowerCase("id-ID") !== "name").map(([field, value]) => <div key={field} className="min-w-0"><dt className="text-[11px] text-muted-foreground">{idxFieldLabel(field)}</dt><dd className="break-words text-xs font-medium">{idxValue(value)}</dd></div>)}
                            </dl>
                          </article>
                        })}
                      </div>
                    </section>)}
                  </div>
                </details>
              })}
            </div>
          </div>}
          {fields.length === 0 && sections.length === 0 && <EmptyState>BEI belum menyediakan rincian profil untuk emiten ini.</EmptyState>}
          <div className="border-t pt-3 text-xs text-muted-foreground">
            Sumber: <a href={company.source_url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-foreground">Profil perusahaan BEI</a> · diperbarui {dateLabel(company.updated_at)}
          </div>
        </>}
      </CardContent>
    </Card>
  )
}

interface QuarterlyFinancial {
  period: string
  revenue: number | null
  net_income: number | null
  operating_cash_flow: number | null
  free_cash_flow: number | null
}
interface QuarterlyFinancialResponse { symbol: string; quarters: QuarterlyFinancial[]; source: string; updated_at: string }
type FinancialMetric = "revenue" | "net_income" | "operating_cash_flow"

const FINANCIAL_CHART_CONFIG = { amount: { label: "Nilai", color: "var(--chart-1)" } } satisfies ChartConfig
const financialMoney = (value: number | null) => value == null ? "–" : `Rp ${compact(value)}`

function quarterLabel(period: string) {
  const [year, month] = period.split("-").map(Number)
  return `Q${Math.ceil(month / 3)} ${year}`
}

function yoyChange(rows: QuarterlyFinancial[], metric: keyof Omit<QuarterlyFinancial, "period">) {
  if (rows.length < 5) return null
  const current = rows.at(-1)?.[metric]
  const previous = rows.at(-5)?.[metric]
  if (current == null || previous == null || previous === 0) return null
  return ((current - previous) / Math.abs(previous)) * 100
}

function QuarterlyFinancialCard({ symbol }: { symbol: string }) {
  const [metric, setMetric] = useState<FinancialMetric>("revenue")
  const { data, isLoading, error } = useQuery({
    queryKey: ["quarterly-financials", symbol],
    queryFn: () => api.get<QuarterlyFinancialResponse>(`/api/stocks/${symbol}/financials/quarterly`),
    staleTime: 6 * 60 * 60_000,
  })
  const quarters = data?.quarters ?? []
  const latest = quarters.at(-1)
  const chartRows = quarters.map((row) => ({ ...row, label: quarterLabel(row.period), amount: row[metric] }))
  const hasAnyValues = quarters.some((row) => row.revenue != null || row.net_income != null || row.operating_cash_flow != null)

  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>Pembanding laporan keuangan kuartalan</CardTitle>
        <CardDescription>Bandingkan pendapatan, laba bersih, dan arus kas operasi antar kuartal.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {error ? <ErrorState error={error} title="Laporan kuartalan tidak tersedia" /> : isLoading || !data ? <LoadingRows rows={5} /> : !hasAnyValues ? <EmptyState>Data laporan kuartalan belum tersedia untuk {symbol}. Coba lagi setelah Yahoo Finance memuat laporan emiten ini.</EmptyState> : <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Periode terbaru" value={latest ? quarterLabel(latest.period) : "–"} hint={latest ? dateLabel(latest.period) : undefined} />
            <Stat label="Pendapatan terbaru" value={financialMoney(latest?.revenue ?? null)} hint={yoyChange(quarters, "revenue") == null ? "Perbandingan tahunan belum cukup data" : `${num(yoyChange(quarters, "revenue"), 1)}% dari tahun lalu`} />
            <Stat label="Laba bersih terbaru" value={financialMoney(latest?.net_income ?? null)} hint={yoyChange(quarters, "net_income") == null ? "Perbandingan tahunan belum cukup data" : `${num(yoyChange(quarters, "net_income"), 1)}% dari tahun lalu`} />
            <Stat label="Arus kas operasi terbaru" value={financialMoney(latest?.operating_cash_flow ?? null)} hint="Satuan mengikuti laporan sumber" />
          </div>

          <Tabs value={metric} onValueChange={(value) => setMetric(value as FinancialMetric)}>
            <TabsList className="grid h-auto w-full grid-cols-3">
              <TabsTrigger value="revenue" className="whitespace-normal">Pendapatan</TabsTrigger>
              <TabsTrigger value="net_income" className="whitespace-normal">Laba bersih</TabsTrigger>
              <TabsTrigger value="operating_cash_flow" className="whitespace-normal">Arus kas operasi</TabsTrigger>
            </TabsList>
            <TabsContent value={metric} className="mt-4">
              <ChartContainer config={FINANCIAL_CHART_CONFIG} className="h-64 w-full">
                <BarChart accessibilityLayer data={chartRows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={16} />
                  <YAxis tickLine={false} axisLine={false} width={62} tickFormatter={(value: number) => compact(value)} />
                  <ChartTooltip cursor={false} content={<ChartTooltipContent labelFormatter={(_, payload) => payload?.[0]?.payload?.period ? quarterLabel(String(payload[0].payload.period)) : "Kuartal"} formatter={(value) => <span className="font-medium">Rp {num(Number(value))}</span>} />} />
                  <Bar dataKey="amount" fill="var(--color-amount)" radius={[4, 4, 0, 0]} maxBarSize={48} />
                </BarChart>
              </ChartContainer>
            </TabsContent>
          </Tabs>

          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader><TableRow><TableHead>Periode</TableHead><TableHead className="text-right">Pendapatan</TableHead><TableHead className="text-right">Laba bersih</TableHead><TableHead className="text-right">Arus kas operasi</TableHead><TableHead className="text-right">Arus kas bebas</TableHead></TableRow></TableHeader>
              <TableBody>{[...quarters].reverse().map((row) => <TableRow key={row.period}>
                <TableCell className="whitespace-nowrap"><span className="font-medium">{quarterLabel(row.period)}</span><span className="ml-2 text-xs text-muted-foreground">{dateLabel(row.period)}</span></TableCell>
                <TableCell className="num text-right">{financialMoney(row.revenue)}</TableCell>
                <TableCell className="num text-right">{financialMoney(row.net_income)}</TableCell>
                <TableCell className="num text-right">{financialMoney(row.operating_cash_flow)}</TableCell>
                <TableCell className="num text-right">{financialMoney(row.free_cash_flow)}</TableCell>
              </TableRow>)}</TableBody>
            </Table>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">Sumber: Yahoo Finance. Ketersediaan dan rincian pos laporan berbeda antar emiten. Nilai mengikuti satuan yang disediakan sumber; angka ini bukan laporan resmi pengganti dokumen BEI.</p>
        </>}
      </CardContent>
    </Card>
  )
}

function SentimentCard({ symbol }: { symbol: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["sentiment", symbol, SENTIMENT_DAYS],
    queryFn: () => api.get<SentimentResponse>(sentimentUrl(symbol)),
    staleTime: 10 * 60_000,
  })
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sentimen berita</CardTitle>
        <CardDescription>7 hari terakhir</CardDescription>
      </CardHeader>
      <CardContent>
        {error ? (
          <ErrorState error={error} />
        ) : isLoading ? (
          <LoadingRows rows={3} />
        ) : !data || data.article_count === 0 ? (
          <EmptyState>{data?.message ?? "Tidak ada berita terbaru."}</EmptyState>
        ) : (
          <div className="space-y-3">
            <div className="flex items-baseline gap-3">
              <span className="text-2xl font-semibold capitalize">{data.dominant_label ?? "–"}</span>
              <span className="num text-sm text-muted-foreground">skor {num(data.avg_sentiment_score, 2)}</span>
            </div>
            <div className="num flex gap-4 text-sm">
              <span className="text-gain">▲ {data.bullish_count ?? 0} bullish</span>
              <span className="text-muted-foreground">● {data.neutral_count ?? 0} netral</span>
              <span className="text-loss">▼ {data.bearish_count ?? 0} bearish</span>
            </div>
            <Button variant="outline" size="sm" asChild>
              <Link to={`/sentiment?symbol=${symbol}`}>
                <Newspaper /> {data.article_count} artikel
              </Link>
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function SignalCard({ outlook }: { outlook: OutlookResponse | undefined; }) {
  const sig = outlook?.signal
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sinyal hari ini</CardTitle>
        <CardDescription>
          {sig ? (
            <>
              Per penutupan {dateLabel(sig.trading_date)} · profil{" "}
              <Link to="/judgment" className="underline-offset-2 hover:underline">{outlook?.profile?.name ?? "Seimbang"}</Link>
              {" "}· arahkan ke ⓘ untuk alasannya
            </>
          ) : "Dari tren, momentum, volatilitas, RSI"}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!sig ? (
          <LoadingRows rows={2} />
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <SignalWithReason signal={sig.signal} scores={sig.scores} rsi={sig.rsi_14} size="lg" profile={outlook?.profile} />
              <span className="num text-sm text-muted-foreground">keyakinan {num(sig.confidence, 0)}%</span>
            </div>
            <dl className="num grid grid-cols-3 gap-2 text-sm">
              <div><dt className="text-xs text-muted-foreground">Skor</dt><dd className="font-medium">{num(sig.scores.composite, 1)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Stop loss</dt><dd className="font-medium">{idr(sig.stop_loss)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Target</dt><dd className="font-medium">{idr(sig.target)}</dd></div>
            </dl>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

interface ForecastCardProps {
  outlook: OutlookResponse | undefined
  error: unknown
  days: number
  onDaysChange: (days: number) => void
  isUpdating: boolean
  /** Statistics vs AI comparison, shown above the day-by-day table. */
  versus?: ReactNode
}

function ForecastCard({ outlook, error, days, onDaysChange, isUpdating, versus }: ForecastCardProps) {
  const f = outlook?.forecast
  const bt = f?.backtest
  const until = f?.points.at(-1)?.date
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>
          Prediksi {until ? <>sampai {dateLabel(until)}</> : "harga"}{" "}
          <span className="num font-normal text-muted-foreground">({days} hari bursa)</span>
        </CardTitle>
        <CardDescription>
          Dua perkiraan untuk tanggal yang sama: hitungan statistik dari pola harga, dan pendapat AI. Rentang = wilayah yang 80%
          kemungkinan memuat harga aslinya; makin jauh tanggalnya, makin lebar. Perkiraan, bukan kepastian.
        </CardDescription>
        <CardAction>
          <ForecastHorizon lastDate={f?.last_date} days={days} onChange={onDaysChange} />
        </CardAction>
      </CardHeader>
      <CardContent>
        {error ? (
          <ErrorState error={error} title="Prediksi tidak tersedia" />
        ) : !f ? (
          <LoadingRows rows={4} />
        ) : (
          <>
          {versus}
          <div className={`grid gap-6 lg:grid-cols-[1fr_16rem] ${isUpdating ? "opacity-60 transition-opacity" : ""}`}>
            {/* Long horizons scroll inside the card instead of stretching the page. */}
            <div className="max-h-96 overflow-y-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Hari</TableHead>
                  <TableHead>Tanggal</TableHead>
                  <TableHead className="text-right">Prediksi</TableHead>
                  <TableHead className="text-right">vs hari ini</TableHead>
                  <TableHead className="text-right">Rentang 80%</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {f.points.map((p) => (
                  <TableRow key={p.h}>
                    <TableCell className="num font-medium">H+{p.h}</TableCell>
                    <TableCell>{dateLabel(p.date)}</TableCell>
                    <TableCell className="num text-right font-medium">{idr(p.price)}</TableCell>
                    <TableCell className="text-right"><Delta value={p.change_pct} /></TableCell>
                    <TableCell className="num text-right text-muted-foreground">{num(p.low)} – {num(p.high)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            </div>
            <div className="space-y-3 text-sm">
              <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Uji model statistik ({bt?.samples ?? 0} hari terakhir)
              </div>
              <dl className="space-y-2">
                <div className="flex justify-between"><dt>Meleset rata-rata H+1</dt><dd className="num font-medium">{num(bt?.mape_h1_pct, 1)}%</dd></div>
                <div className="flex justify-between"><dt>Meleset rata-rata H+{f.horizon}</dt><dd className="num font-medium">{num(bt?.mape_last_pct, 1)}%</dd></div>
                <div className="flex justify-between"><dt>Arah benar H+{f.horizon}</dt><dd className="num font-medium">{num(bt?.direction_hit_last_pct, 0)}%</dd></div>
                <div className="flex justify-between"><dt>Harga asli masuk rentang</dt><dd className="num font-medium">{num(bt?.band_coverage_pct, 0)}%</dd></div>
              </dl>
              <p className="text-xs text-muted-foreground">
                {bt?.in_sample
                  ? "Datanya masih sedikit, jadi model diuji dengan data yang sama dengan yang dipakai untuk menyetelnya. Angka di atas bisa terlihat lebih bagus dari aslinya."
                  : "Diuji secara jujur: model disetel dengan data lama, lalu dinilai di hari-hari terbaru yang belum pernah ia lihat."}
              </p>
              {!!f.models?.length && (
                <>
                  <div className="pt-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Model yang paling dipercaya</div>
                  <dl className="space-y-2">
                    {f.models.map((m) => (
                      <div key={m.id}>
                        <div className="flex justify-between"><dt>{m.label}</dt><dd className="num font-medium">{num(m.weight_pct, 0)}%</dd></div>
                        <div className="mt-1 h-1.5 rounded-full bg-muted">
                          <div className="h-full rounded-full bg-chart-1" style={{ width: `${Math.max(0, Math.min(100, m.weight_pct))}%` }} />
                        </div>
                      </div>
                    ))}
                  </dl>
                  {f.band_scale != null && (
                    <p className="text-xs text-muted-foreground">
                      Lebar rentang disesuaikan ×{num(f.band_scale, 2)} supaya memang sekitar 80% harga asli masuk ke dalamnya untuk saham ini.
                    </p>
                  )}
                </>
              )}
              <p className="text-xs text-muted-foreground">
                Kalau "arah benar" sekitar 50% atau kurang, arahnya tidak lebih baik dari lempar koin: pegang rentangnya, bukan garis
                tengahnya. Tanggal bisa bergeser karena hari libur bursa tidak dihitung.
              </p>
            </div>
          </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}

function downloadJson(name: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

export function AnalyzePage() {
  const { symbol: raw = "" } = useParams()
  const symbol = raw.toUpperCase()
  const [params, setParams] = useSearchParams()
  const tfParam = params.get("tf")
  const timeframe = isTimeframe(tfParam) ? tfParam : DEFAULT_TIMEFRAME
  const forecastDays = parseForecastDays(params.get("fd"))

  const info = useQuery({
    queryKey: ["stock", symbol],
    queryFn: () => api.get<StockInfo>(`/api/stocks/${symbol}`),
  })
  const history = useQuery({
    queryKey: ["history", symbol, HISTORY_PERIOD],
    queryFn: () => api.get<HistoryResponse>(`/api/stocks/${symbol}/history${qs({ period: HISTORY_PERIOD })}`),
    staleTime: 10 * 60_000,
  })
  const dividendEvents = useQuery({
    queryKey: ["dividends", symbol],
    queryFn: () => api.get<DividendEventsResponse>(`/api/dividends/${symbol}`),
    staleTime: 6 * 60 * 60_000,
  })
  const chartNews = useQuery({
    queryKey: ["sentiment", symbol, SENTIMENT_DAYS],
    queryFn: () => api.get<SentimentResponse>(sentimentUrl(symbol)),
    staleTime: 10 * 60_000,
  })
  const currentMonth = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" }).slice(0, 7)
  const chartCalendar = useQuery({
    queryKey: ["calendar", currentMonth],
    queryFn: () => api.get<CorporateCalendarResponse>(`/api/calendar?month=${currentMonth}`),
    staleTime: 10 * 60_000,
  })
  const outlook = useQuery({
    queryKey: ["outlook", symbol, forecastDays],
    queryFn: () => api.get<OutlookResponse>(`/api/stocks/${symbol}/outlook${qs({ days: forecastDays })}`),
    staleTime: 10 * 60_000,
    // Keep the current forecast on screen while a different length loads.
    placeholderData: keepPreviousData,
  })
  const queryClient = useQueryClient()
  const reload = useMutation({
    mutationFn: async () => {
      const [sentiment] = await Promise.all([
        api.get<SentimentResponse>(sentimentUrl(symbol, true)),
        ...[["stock", symbol], ["history", symbol], ["outlook", symbol], ["dividends", symbol], ["calendar", currentMonth]].map((queryKey) =>
          queryClient.refetchQueries({ queryKey, type: "all" }),
        ),
      ])
      queryClient.setQueryData(["sentiment", symbol, SENTIMENT_DAYS], sentiment)
    },
    onSuccess: () => toast.success(`Data ${symbol} dimuat ulang`),
    onError: (e) => toast.error(`Gagal memuat ulang: ${e.message}`),
  })
  const exportReport = useMutation({
    mutationFn: () => api.get<unknown>(`/api/export/${symbol}`),
    onSuccess: (data) => downloadJson(`stockai-${symbol}.json`, data),
    onError: (e) => toast.error(`Ekspor gagal: ${e.message}`),
  })

  const bars = history.data?.history ?? []
  const technicalRows = useMemo(
    () => calculateTechnicalIndicators(bars.map((bar) => ({ date: bar.date.slice(0, 10), close: bar.close, volume: bar.volume }))),
    [bars],
  )
  const latestPriceDate = bars.at(-1)?.date.slice(0, 10)
  const todayJakarta = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" })
  const priceDateAge = latestPriceDate ? Math.floor((Date.parse(`${todayJakarta}T00:00:00Z`) - Date.parse(`${latestPriceDate}T00:00:00Z`)) / 86_400_000) : null
  const possiblyDelayed = priceDateAge != null && priceDateAge > 4
  const chartEvents = useMemo<ChartEvent[]>(() => {
    const events: ChartEvent[] = [
      ...(dividendEvents.data?.events ?? []).map((event) => ({ id: `dividend-${event.date}-${event.amount}`, date: event.date, type: "dividend" as const, title: `Ex-dividen Rp ${num(event.amount, 4)} per saham`, detail: "Tanggal ex-dividen" })),
      ...(chartNews.data?.articles ?? []).flatMap((article) => article.published_at ? [{ id: `news-${article.url ?? article.title}`, date: article.published_at.slice(0, 10), type: "news" as const, title: article.title, detail: article.source, url: article.url }] : []),
      ...(chartCalendar.data?.events ?? []).filter((event) => event.code.toUpperCase() === symbol).map((event) => ({ id: event.id, date: event.date, type: event.category === "dividend" ? "dividend" as const : "corporate" as const, title: event.description, detail: event.category, url: event.source_url })),
      ...recentTechnicalEvents(technicalRows),
    ]
    const seen = new Set<string>()
    return events.filter((event) => {
      const key = `${event.type}-${event.date}-${event.title}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }, [dividendEvents.data, chartNews.data, chartCalendar.data, symbol, technicalRows])
  const closeByDate = useMemo(
    () => new Map((history.data?.history ?? []).map((b) => [b.date.slice(0, 10), b.close] as const)),
    [history.data],
  )

  // Backdate forecasts: the newest is shown on the chart by default; ?bp=<id> picks another, ?bp=0 hides it.
  const pastForecasts = useBackdateForecasts(symbol)
  const bpParam = params.get("bp")
  const selectedPastId = bpParam === "0" ? null : bpParam ? Number(bpParam) : (pastForecasts.data?.[0]?.id ?? null)
  const selectedPast = pastForecasts.data?.find((p) => p.id === selectedPastId) ?? null
  const pastForecast = useMemo<PastForecast | null>(
    () => (selectedPast ? { from: selectedPast.forecast.last_date, points: selectedPast.forecast.points } : null),
    [selectedPast],
  )
  // The AI's own target: from the newest analysis whose verdict carries one.
  const sortedDates = useMemo(() => [...closeByDate.keys()].sort(), [closeByDate])
  const aiItem = useMemo(() => pastForecasts.data?.find((p) => p.ai_verdict?.target != null) ?? null, [pastForecasts.data])
  const aiDate = useMemo(() => (aiItem ? aiTargetDate(aiItem, sortedDates) : null), [aiItem, sortedDates])
  const aiTarget = useMemo<AiTarget | null>(() => {
    const v = aiItem?.ai_verdict
    if (!aiItem || !aiDate || v?.target == null) return null
    return { from: aiItem.trading_date, date: aiDate, price: v.target, low: v.low, high: v.high }
  }, [aiItem, aiDate])
  const selectPast = (id: number | null) => {
    const next = new URLSearchParams(params)
    next.set("bp", String(id ?? 0))
    setParams(next, { replace: true })
  }
  // Widen the chart's starting window so the selected past forecast is in view.
  const barsSincePast = pastForecast ? bars.filter((b) => b.date.slice(0, 10) >= pastForecast.from).length + 10 : 0
  const chartTimeframe = pastForecast ? timeframeCovering(timeframe, barsSincePast) : timeframe
  const tfBars = TIMEFRAMES.find((t) => t.id === timeframe)?.bars ?? Infinity
  const first = bars.at(-Math.min(tfBars, bars.length))?.close
  const last = bars.at(-1)?.close
  const dayChange =
    info.data?.current_price && info.data.previous_close
      ? ((info.data.current_price - info.data.previous_close) / info.data.previous_close) * 100
      : null
  const dailyGradientColor = dayChange == null || dayChange === 0
    ? null
    : dayChange < 0
      ? "rgb(239 68 68 / 0.16)"
      : "rgb(34 197 94 / 0.16)"
  const periodChange = timeframe === "1d" ? dayChange : first && last ? ((last - first) / first) * 100 : null
  const periodChangeHint = timeframe === "1d"
    ? "Dibandingkan dengan penutupan sebelumnya"
    : tfBars !== Infinity && bars.length < tfBars
      ? `Menggunakan ${bars.length} hari bursa histori yang tersedia`
      : `Berdasarkan ${Math.min(tfBars, bars.length)} hari bursa`
  const setForecastDays = (days: number) => {
    const next = new URLSearchParams(params)
    if (days === parseForecastDays(null)) next.delete("fd")
    else next.set("fd", String(days))
    setParams(next, { replace: true })
  }
  const setTimeframe = (tf: TimeframeId) => {
    const next = new URLSearchParams(params)
    next.set("tf", tf)
    setParams(next, { replace: true })
  }
  if (info.error) {
    return (
      <>
        <PageHeader eyebrow="Analisa" title={symbol} />
        <ErrorState error={info.error} title={`Tidak bisa memuat ${symbol}`} />
      </>
    )
  }

  return (
    <div className="relative isolate">
      {dailyGradientColor && <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0"
        style={{ backgroundImage: `linear-gradient(to top, ${dailyGradientColor} 0%, transparent 72%)` }}
      />}
      <div className="relative z-10">
      <StockSignalTicker symbol={symbol} stock={info.data} outlook={outlook.data} />
      <PageHeader
        eyebrow={
          <span className="flex items-center gap-2">
            Analisa
            {info.data?.is_idx30 && <Badge variant="secondary">IDX30</Badge>}
            {info.data?.sector && <span className="normal-case tracking-normal">· {info.data.sector}</span>}
          </span>
        }
        title={
          <span className="flex flex-wrap items-baseline gap-x-3">
            <span className="num">{symbol}</span>
            {info.data ? (
              <span className="text-lg font-normal text-muted-foreground">{info.data.name}</span>
            ) : (
              <Skeleton className="h-6 w-48" />
            )}
          </span>
        }
        actions={
          <>
            <Button variant="outline" onClick={() => reload.mutate()} disabled={reload.isPending}>
              <RefreshCw className={reload.isPending ? "animate-spin" : undefined} />
              {reload.isPending ? "Memuat ulang…" : "Muat ulang data"}
            </Button>
            <Button variant="outline" asChild>
              <Link to={`/backdate?symbol=${symbol}`}>
                <CalendarClock /> Backdate
              </Link>
            </Button>
            <Button variant="outline" onClick={() => exportReport.mutate()} disabled={exportReport.isPending}>
              <Download /> {exportReport.isPending ? "Menyiapkan…" : "Ekspor JSON"}
            </Button>
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <Stat
          label="Harga"
          value={info.data ? `Rp ${num(info.data.current_price)}` : "…"}
          hint={<>hari ini <Delta value={dayChange} /></>}
        />
        <Stat
          label={<div className="flex min-w-0 items-center justify-between gap-2"><span>Perubahan</span><Select value={timeframe} onValueChange={(value) => isTimeframe(value) && setTimeframe(value)}><SelectTrigger aria-label="Pilih periode perubahan harga" className="h-7 w-[6.5rem] shrink-0 px-2 text-xs normal-case tracking-normal"><SelectValue /></SelectTrigger><SelectContent>{TIMEFRAMES.filter((period) => period.id !== "all").map((period) => <SelectItem key={period.id} value={period.id}>{period.label}</SelectItem>)}</SelectContent></Select></div>}
          value={<Delta value={periodChange} />}
          hint={periodChangeHint}
        />
        <Stat label="Kapitalisasi" value={info.data ? compact(info.data.market_cap) : "…"} />
      </div>

      <IDXFundamentalsCard symbol={symbol} stock={info.data} />

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <SentimentCard symbol={symbol} />
        <SignalCard outlook={outlook.data} />
      </div>

      <AiAnalysisCard symbol={symbol} forecastDays={forecastDays} />

      <Card className="mt-4">
        <CardHeader>
          <CardTitle>Harga penutupan</CardTitle>
          <CardDescription>
            Garis putus-putus = prediksi statistik {forecastDays} hari bursa{aiTarget && <> · titik merah muda = target AI untuk {dateLabel(aiTarget.date)}</>}{pastForecast && <> · kuning = prediksi backdate per {dateLabel(pastForecast.from)}</>} · tarik bilah bawah untuk geser/zoom
          </CardDescription>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <Badge variant={possiblyDelayed ? "destructive" : "secondary"}>{history.isLoading ? "Memuat tanggal data" : possiblyDelayed ? "Periksa tanggal data" : "Tanggal data terbaru"}</Badge>
            <span>Sumber Yahoo Finance · sesi harga {latestPriceDate ? dateLabel(latestPriceDate) : "belum tersedia"}{history.dataUpdatedAt ? ` · diterima ${dateTimeLabel(new Date(history.dataUpdatedAt).toISOString())}` : ""}</span>
            {possiblyDelayed && <span>· Kemungkinan tertunda; cek hari libur bursa atau tanggal transaksi terakhir.</span>}
          </div>
        </CardHeader>
        <CardContent>
          <TechnicalSignalSummary data={technicalRows} />
          {history.error ? (
            <ErrorState error={history.error} />
          ) : history.isLoading ? (
            <Skeleton className="h-[340px] w-full" />
          ) : (
            <PriceChart
              key={`${symbol}-${bars.length}-${outlook.data?.forecast.points.length ?? 0}-${selectedPast?.id ?? 0}-${aiItem?.id ?? 0}`}
              data={projectMovingAverages(technicalRows.map(({ signal, histogram, ...point }) => ({ ...point, macdSignal: signal, macdHistogram: histogram })))}
              events={chartEvents}
              forecast={outlook.data?.forecast.points}
              pastForecast={pastForecast}
              aiTarget={aiTarget}
              markerDate={pastForecast?.from}
              markerLabel="backdate"
              defaultTimeframe={chartTimeframe}
              onTimeframeChange={setTimeframe}
            />
          )}
          {!history.error && !history.isLoading && <ChartEventTimeline events={chartEvents} />}
        </CardContent>
      </Card>

      <ForecastScoreboard items={pastForecasts.data ?? []} closeByDate={closeByDate} />
      <StockNewsSection symbol={symbol} />
      <IDXDisclosureCard symbol={symbol} />
      <IDXTradingCard symbol={symbol} />

      <ForecastCard
        outlook={outlook.data}
        error={outlook.error}
        days={forecastDays}
        onDaysChange={setForecastDays}
        isUpdating={outlook.isPlaceholderData}
        versus={
          outlook.data && (
            <ForecastVersus
              symbol={symbol}
              stat={outlook.data.forecast}
              signal={outlook.data.signal}
              aiItem={aiItem}
              aiDate={aiDate}
              items={pastForecasts.data ?? []}
              closeByDate={closeByDate}
              sortedDates={sortedDates}
            />
          )
        }
      />

      <BackdateForecastsCard
        symbol={symbol}
        items={pastForecasts.data}
        isLoading={pastForecasts.isLoading}
        error={pastForecasts.error}
        closeByDate={closeByDate}
        selectedId={selectedPastId}
        onSelect={selectPast}
      />

      <Card className="mt-4">
        <CardHeader>
          <CardTitle>Fundamental · Yahoo Finance</CardTitle>
        </CardHeader>
        <CardContent>
          {info.isLoading || !info.data ? <LoadingRows rows={4} /> : <Fundamentals info={info.data} />}
          {info.data?.description && (
            <Expandable collapsedHeight={84} className="mt-4">
              <p className="text-sm text-muted-foreground">{info.data.description}</p>
            </Expandable>
          )}
        </CardContent>
      </Card>

      <QuarterlyFinancialCard symbol={symbol} />
      <IDXFinancialReportsCard symbol={symbol} />
      <IDXCorporateActionsCard symbol={symbol} />
      <IDXDataCard symbol={symbol} />
      </div>
    </div>
  )
}
