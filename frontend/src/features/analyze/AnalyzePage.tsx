import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { type ReactNode, useMemo, useState } from "react"
import { CalendarClock, ChevronDown, Download, Newspaper, RefreshCw } from "lucide-react"
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts"
import { Link, useParams, useSearchParams } from "react-router-dom"
import { toast } from "sonner"

import { Expandable } from "@/components/common/expandable"
import { Delta } from "@/components/common/market"
import { EmptyState, ErrorState, LoadingRows, PageHeader, Stat } from "@/components/common/page"
import { type AiTarget, type PastForecast, PriceChart, TIMEFRAMES, type TimeframeId } from "@/components/common/price-chart"
import { SignalWithReason } from "@/components/common/signal-explain"
import { AiAnalysisCard } from "@/features/analyze/AiAnalysisCard"
import { BackdateForecastsCard, useBackdateForecasts } from "@/features/analyze/BackdateForecastsCard"
import { ForecastVersus } from "@/features/analyze/ForecastVersus"
import { aiTargetDate } from "@/lib/forecast-eval"
import { ForecastHorizon, parseForecastDays } from "@/components/common/forecast-horizon"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { api, qs } from "@/lib/api"
import { compact, dateLabel, idr, num } from "@/lib/format"
import type { HistoryResponse, OutlookResponse, SentimentResponse, StockInfo } from "@/lib/types"

/** All history is loaded once; the chart's timeframe buttons zoom within it. */
const HISTORY_PERIOD = "5y"
const DEFAULT_TIMEFRAME: TimeframeId = "3m"
const SENTIMENT_DAYS = 7
const sentimentUrl = (symbol: string, refresh = false) =>
  `/api/sentiment/${symbol}${qs({ days: SENTIMENT_DAYS, refresh: refresh || undefined })}`
const isTimeframe = (v: string | null): v is TimeframeId => TIMEFRAMES.some((t) => t.id === v)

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
        ...[["stock", symbol], ["history", symbol], ["outlook", symbol]].map((queryKey) =>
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
  const periodChange = first && last ? ((last - first) / first) * 100 : null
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
  const dayChange =
    info.data?.current_price && info.data.previous_close
      ? ((info.data.current_price - info.data.previous_close) / info.data.previous_close) * 100
      : null

  if (info.error) {
    return (
      <>
        <PageHeader eyebrow="Analisa" title={symbol} />
        <ErrorState error={info.error} title={`Tidak bisa memuat ${symbol}`} />
      </>
    )
  }

  return (
    <>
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
        <Stat label={`Perubahan ${TIMEFRAMES.find((t) => t.id === timeframe)?.label ?? ""}`} value={<Delta value={periodChange} />} />
        <Stat label="Kapitalisasi" value={info.data ? compact(info.data.market_cap) : "…"} />
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <SentimentCard symbol={symbol} />
        <SignalCard outlook={outlook.data} />
      </div>

      <AiAnalysisCard symbol={symbol} forecastDays={forecastDays} />

      <Card className="mt-4">
        <CardHeader>
          <CardTitle>Harga penutupan</CardTitle>
          <CardDescription>
            Data harian Yahoo Finance · garis putus-putus = prediksi statistik {forecastDays} hari bursa{aiTarget && <> · titik merah muda = target AI untuk {dateLabel(aiTarget.date)}</>}{pastForecast && <> · kuning = prediksi backdate per {dateLabel(pastForecast.from)}</>} · tarik bilah bawah untuk geser/zoom
          </CardDescription>
        </CardHeader>
        <CardContent>
          {history.error ? (
            <ErrorState error={history.error} />
          ) : history.isLoading ? (
            <Skeleton className="h-[340px] w-full" />
          ) : (
            <PriceChart
              key={`${symbol}-${bars.length}-${outlook.data?.forecast.points.length ?? 0}-${selectedPast?.id ?? 0}-${aiItem?.id ?? 0}`}
              data={bars.map((b) => ({ date: b.date.slice(0, 10), close: b.close }))}
              forecast={outlook.data?.forecast.points}
              pastForecast={pastForecast}
              aiTarget={aiTarget}
              markerDate={pastForecast?.from}
              markerLabel="backdate"
              defaultTimeframe={chartTimeframe}
              onTimeframeChange={setTimeframe}
            />
          )}
        </CardContent>
      </Card>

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
          <CardTitle>Fundamental</CardTitle>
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
      <IDXDataCard symbol={symbol} />
    </>
  )
}
