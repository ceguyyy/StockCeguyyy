import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Bot, CalendarClock, CalendarSearch, DatabaseZap, Info, TriangleAlert } from "lucide-react"
import { useState } from "react"

import { BackdateBatch } from "./BackdateBatch"
import { type DatePreset, DatePresets, Field, FormFooter, SYMBOL_RE, SymbolInput } from "./form-parts"
import Markdown from "react-markdown"
import { Link, useSearchParams } from "react-router-dom"
import { toast } from "sonner"

import { Delta, SignalBadge, Verdict } from "@/components/common/market"
import { EmptyState, ErrorState, LoadingRows, PageHeader } from "@/components/common/page"
import { AiVerdictBadge } from "@/components/common/ai-verdict"
import { Expandable } from "@/components/common/expandable"
import { DEFAULT_FORECAST_DAYS, ForecastHorizon } from "@/components/common/forecast-horizon"
import { PriceChart } from "@/components/common/price-chart"
import { DEFAULT_PARAMS, explainSignal, SignalWithReason, weightPct } from "@/components/common/signal-explain"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { api, qs } from "@/lib/api"
import { dateLabel, dateTimeLabel, num, pct, shiftIso, todayIso } from "@/lib/format"
import type { BackdateResult, PriceBar, SavedBackdate, Snapshot } from "@/lib/types"

const HISTORY_LIMIT = 30
const CHART_DAYS_BEFORE = 180
const CHART_DAYS_AFTER = 190
const MAX_CHART_DAYS = 3650
const HISTORY_KEY = ["backdate-history"] as const

// ---------------------------------------------------------------- form

interface FormProps {
  initialSymbol: string
  initialDate: string
  initialUntil: string
  onDone: (saved: SavedBackdate) => void
}

function datePresets(today: string): DatePreset[] {
  return [
    { label: "1 bln lalu", value: shiftIso(today, -30) },
    { label: "3 bln", value: shiftIso(today, -91) },
    { label: "6 bln", value: shiftIso(today, -182) },
    { label: "1 thn", value: shiftIso(today, -365) },
  ]
}

function BackdateForm({ initialSymbol, initialDate, initialUntil, onDone }: FormProps) {
  const [symbol, setSymbol] = useState(initialSymbol)
  const [date, setDate] = useState(initialDate)
  const [until, setUntil] = useState(initialUntil)
  const [withAi, setWithAi] = useState(true)
  const [forecastDays, setForecastDays] = useState(DEFAULT_FORECAST_DAYS)
  const today = todayIso()

  const run = useMutation({
    mutationFn: () =>
      api.post<SavedBackdate>("/api/backdate", { symbol, date, until: until || null, ai: withAi, forecast_days: forecastDays }),
    onSuccess: (saved) => {
      if (saved.ai_error) toast.warning(`Hasil tersimpan, tapi pendapat AI gagal: ${saved.ai_error}`)
      else toast.success(`Uji ${saved.symbol} per ${dateLabel(saved.as_of_date)} selesai dan tersimpan`)
      onDone(saved)
    },
    onError: (e) => toast.error(e.message),
  })

  const blocker = !symbol
    ? "Isi kode saham untuk mulai."
    : !SYMBOL_RE.test(symbol)
      ? "Kode saham 2–10 huruf/angka, mis. BBCA."
    : !date || date > today
      ? "Pilih tanggal yang sudah lewat."
      : until && (until <= date || until > today)
        ? "Tanggal cek hasil harus sesudah tanggal uji dan tidak melewati hari ini."
        : null
  const status = run.isPending
    ? withAi ? "Sedang menguji, lalu menunggu pendapat AI (±15 detik)…" : "Sedang menguji…"
    : blocker ?? `Siap: ${symbol} per ${dateLabel(date)}, prediksi ${forecastDays} hari bursa ke depan.`

  return (
    <Card>
      <CardHeader>
        <CardTitle>Uji satu tanggal</CardTitle>
        <CardDescription>
          Sistem hanya melihat data sampai tanggal yang kamu pilih, seolah-olah hari itu adalah hari ini. Sinyalnya lalu dicocokkan
          dengan harga yang benar-benar terjadi sesudahnya.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!blocker && !run.isPending) run.mutate()
          }}
        >
          <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2 xl:grid-cols-[9rem_14rem_14rem_minmax(0,1fr)]">
            <Field label="Kode saham" htmlFor="bd-symbol">
              <SymbolInput id="bd-symbol" value={symbol} onChange={setSymbol} />
            </Field>
            <Field label="Mundur ke tanggal" htmlFor="bd-date" hint={<DatePresets presets={datePresets(today)} value={date} onPick={setDate} />}>
              <Input id="bd-date" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} className="num" />
            </Field>
            <Field
              label={<>Cek hasil sampai <span className="font-normal text-muted-foreground">(opsional)</span></>}
              htmlFor="bd-until"
              hint={until ? <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setUntil("")}>Pakai hari ini saja</button> : "Kosongkan untuk cek sampai hari ini."}
            >
              <Input
                id="bd-until"
                type="date"
                value={until}
                min={date ? shiftIso(date, 1) : undefined}
                max={today}
                onChange={(e) => setUntil(e.target.value)}
                className="num"
                aria-invalid={!!until && (until <= date || until > today)}
              />
            </Field>
            <Field label="Jangka prediksi" hint="Seberapa jauh harga diprediksi dari tanggal uji.">
              <ForecastHorizon lastDate={date || undefined} days={forecastDays} onChange={setForecastDays} />
            </Field>
          </div>

          <FormFooter
            isBlocked={!!blocker && !!symbol && !run.isPending}
            status={status}
            options={
              <div className="flex items-center gap-2">
                <Checkbox id="bd-ai" checked={withAi} onCheckedChange={(v) => setWithAi(v === true)} />
                <Label htmlFor="bd-ai" className="font-normal">
                  Minta pendapat AI <span className="text-muted-foreground">(membaca teknikal, prediksi, dan rekam jejak)</span>
                </Label>
              </div>
            }
          >
            <Button type="submit" disabled={!!blocker || run.isPending}>
              <CalendarClock className={run.isPending ? "animate-pulse" : undefined} /> {run.isPending ? "Menguji…" : "Mulai uji"}
            </Button>
          </FormFooter>
        </form>
      </CardContent>
    </Card>
  )
}

// ---------------------------------------------------------------- result

function ScoreTile({ label, value, weight }: { label: string; value: number; weight: string }) {
  return (
    <Card className="gap-2 py-4">
      <CardContent className="px-4">
        <div className="flex justify-between text-xs font-medium uppercase tracking-wide text-muted-foreground">
          <span>{label}</span>
          <span>{weight}</span>
        </div>
        <div className="num mt-1 text-2xl font-semibold">{num(value, 1)}</div>
        <Progress value={value} className="mt-2 h-1.5" aria-label={`${label} ${value} dari 100`} />
      </CardContent>
    </Card>
  )
}

function Indicators({ s }: { s: Snapshot }) {
  const rows: [string, string][] = [
    ["RSI 14", num(s.rsi_14, 1)],
    ["MACD hist", num(s.macd_hist, 2)],
    ["SMA 20", num(s.sma_20)],
    ["SMA 50", num(s.sma_50)],
    ["SMA 200", num(s.sma_200)],
    ["Bollinger %B", num(s.bb_percent_b, 2)],
    ["ATR 14", s.atr_14_pct == null ? "–" : `${num(s.atr_14_pct, 2)}%`],
    ["Volatilitas 3B", s.volatility_3m_pct == null ? "–" : `${num(s.volatility_3m_pct, 1)}%`],
    ["Drawdown 6B", pct(s.max_drawdown_6m_pct, 1)],
    ["Dari puncak 52 mgg", pct(s.from_52w_high_pct, 1)],
    ["Volume vs 20h", s.volume_vs_20d == null ? "–" : `${num(s.volume_vs_20d, 2)}×`],
    ["Return 1B / 3B / 6B", `${pct(s.returns_pct["1m"], 1)} / ${pct(s.returns_pct["3m"], 1)} / ${pct(s.returns_pct["6m"], 1)}`],
  ]
  return (
    <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between gap-3 border-b border-dashed pb-1.5">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="num text-right">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function defaultChartRange(r: BackdateResult): { start: string; end: string } {
  const today = todayIso()
  const after = shiftIso(r.trading_date, CHART_DAYS_AFTER)
  const end = r.until_date ?? (after < today ? after : today)
  return { start: shiftIso(r.trading_date, -CHART_DAYS_BEFORE), end }
}

function daysBetween(a: string, b: string): number {
  return (new Date(`${b}T00:00:00`).getTime() - new Date(`${a}T00:00:00`).getTime()) / 86_400_000
}

function ResultChart({ r }: { r: BackdateResult }) {
  const [range, setRange] = useState(() => defaultChartRange(r))
  const today = todayIso()
  const rangeOk = !!range.start && !!range.end && range.start < range.end && range.end <= today && daysBetween(range.start, range.end) <= MAX_CHART_DAYS
  const { data, isLoading, error } = useQuery({
    queryKey: ["daily", r.symbol, range.start, range.end],
    queryFn: () => api.get<PriceBar[]>(`/api/prices/${r.symbol}/daily${qs(range)}`),
    staleTime: Infinity,
    enabled: rangeOk,
    placeholderData: (prev) => prev,
  })
  const shift = (key: "start" | "end", value: string) => setRange((cur) => ({ ...cur, [key]: value }))

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1">
          <Label htmlFor="chart-start" className="text-xs">Grafik dari</Label>
          <Input id="chart-start" type="date" value={range.start} max={range.end} onChange={(e) => shift("start", e.target.value)} className="num h-8 w-40" />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="chart-end" className="text-xs">sampai</Label>
          <Input id="chart-end" type="date" value={range.end} min={range.start} max={today} onChange={(e) => shift("end", e.target.value)} className="num h-8 w-40" />
        </div>
        <Button variant="ghost" size="sm" onClick={() => setRange(defaultChartRange(r))}>Reset</Button>
        {!rangeOk && <span className="text-xs text-loss">Rentang tidak valid (maks ~10 tahun, tidak di masa depan).</span>}
      </div>
      {error ? (
        <ErrorState error={error} />
      ) : isLoading || !data ? (
        <Skeleton className="h-[340px] w-full" />
      ) : (
        <PriceChart
          key={`${range.start}|${range.end}|${data.length}`}
          data={data.map((b) => ({ date: b.date.slice(0, 10), close: b.close }))}
          markerDate={r.trading_date}
          markerLabel="tanggal analisa"
          pastForecast={r.forecast?.points.length ? { from: r.forecast.last_date, points: r.forecast.points } : null}
        />
      )}
    </div>
  )
}

function SignalSteps({ r }: { r: BackdateResult }) {
  const { steps } = explainSignal(r.scores, r.snapshot.rsi_14, r.profile ?? DEFAULT_PARAMS)
  return (
    <ol className="space-y-2 text-sm">
      {steps.map((step, i) => (
        <li key={i} className="grid grid-cols-[1.25rem_1fr] gap-1">
          <span className="num text-muted-foreground">{i + 1}.</span>
          <div>
            <div className="font-medium">
              {step.title}
              {step.from && step.to && (
                <span className="ml-1 font-normal text-muted-foreground">
                  ({step.from.replace("_", " ")} → {step.to.replace("_", " ")})
                </span>
              )}
            </div>
            <div className="text-muted-foreground">{step.detail}</div>
          </div>
        </li>
      ))}
    </ol>
  )
}

function ResultView({ saved }: { saved: SavedBackdate }) {
  const r = saved.result
  if (!r) return <EmptyState>Hasil lengkap tidak tersedia.</EmptyState>
  const s = r.scores
  const w = weightPct((r.profile ?? DEFAULT_PARAMS).weights)

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-x-8 gap-y-4">
          <div>
            <div className="text-xs uppercase tracking-wide text-muted-foreground">#{saved.id} · per {dateLabel(r.as_of_date)}</div>
            <div className="flex items-baseline gap-3">
              <Link to={`/analyze/${r.symbol}`} className="num text-3xl font-semibold hover:underline">{r.symbol}</Link>
              <span className="num text-xl">Rp {num(r.snapshot.close)}</span>
              <Delta value={r.snapshot.change_1d_pct} />
            </div>
            {r.trading_date !== r.as_of_date && (
              <div className="text-xs text-muted-foreground">hari bursa terakhir: {dateLabel(r.trading_date)}</div>
            )}
            <div className="text-xs text-muted-foreground">
              profil penilaian: <Link to="/judgment" className="hover:underline">{r.profile?.name ?? "Seimbang (bawaan)"}</Link>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <SignalWithReason signal={r.signal} scores={r.scores} rsi={r.snapshot.rsi_14} size="lg" profile={r.profile} />
            <span className="num text-sm text-muted-foreground">keyakinan {num(r.signal_confidence, 0)}%</span>
          </div>
          <div className="num ml-auto grid grid-cols-2 gap-x-6 text-sm">
            <span className="text-muted-foreground">Stop loss</span><span className="text-right">{num(r.stop_loss)}</span>
            <span className="text-muted-foreground">Target</span><span className="text-right">{num(r.target)}</span>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <ScoreTile label="Komposit" value={s.composite} weight="total" />
        <ScoreTile label="Momentum" value={s.momentum} weight={`${w.momentum}%`} />
        <ScoreTile label="Tren" value={s.trend} weight={`${w.trend}%`} />
        <ScoreTile label="Volatilitas" value={s.volatility} weight={`${w.volatility}%`} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Harga sebelum &amp; sesudah</CardTitle>
          <CardDescription>
            {r.until_date ? "Sampai tanggal akhir" : "Sampai hari ini"} <Delta value={r.return_to_latest_pct} /> (Rp {num(r.latest_close)} per{" "}
            {dateLabel(r.latest_date)}) · ubah rentang grafik di bawah, lalu zoom dengan tombol atau bilah bawah
          </CardDescription>
        </CardHeader>
        <CardContent><ResultChart key={saved.id} r={r} /></CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="py-0">
          <CardHeader className="pt-6">
            <CardTitle>Apa yang terjadi sesudahnya</CardTitle>
            <CardDescription>
              Sebulan pertama: naik maks <Delta value={r.max_gain_1m_pct} />, turun maks <Delta value={r.max_drawdown_1m_pct} />
            </CardDescription>
          </CardHeader>
          <CardContent className="px-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-6">Horizon</TableHead>
                  <TableHead>Tanggal</TableHead>
                  <TableHead className="text-right">Harga</TableHead>
                  <TableHead className="text-right">Return</TableHead>
                  <TableHead className="pr-6 text-center">Sinyal benar?</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {r.outcomes.map((o) => (
                  <TableRow key={o.horizon}>
                    <TableCell className="pl-6">{o.horizon}</TableCell>
                    <TableCell className="text-muted-foreground">{o.date ? dateLabel(o.date) : "belum ada"}</TableCell>
                    <TableCell className="num text-right">{num(o.close)}</TableCell>
                    <TableCell className="text-right"><Delta value={o.return_pct} /></TableCell>
                    <TableCell className="pr-6 text-center"><Verdict correct={o.signal_correct} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Kondisi indikator saat itu</CardTitle>
            <CardDescription>{r.snapshot.bars_used} hari bursa dipakai</CardDescription>
          </CardHeader>
          <CardContent><Indicators s={r.snapshot} /></CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Bot className="size-4" /> Pendapat AI</CardTitle>
            {saved.ai_model && <CardDescription className="num">{saved.ai_model}</CardDescription>}
          </CardHeader>
          <CardContent>
            {r.ai_verdict && (
              <div className="mb-3 flex items-center gap-2 text-sm text-muted-foreground">
                Kesimpulan AI <AiVerdictBadge verdict={r.ai_verdict} />
              </div>
            )}
            {saved.ai_summary ? (
              <div className="prose-sm max-w-none space-y-2 text-sm leading-relaxed [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_li]:ml-4 [&_ol]:list-decimal [&_strong]:font-semibold [&_ul]:list-disc">
                <Expandable collapsedHeight={320}>
                  <Markdown skipHtml>{saved.ai_summary}</Markdown>
                </Expandable>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {saved.ai_error ? `Gagal: ${saved.ai_error}` : "AI tidak diminta untuk uji ini."}{" "}
                <Link to="/settings" className="underline">Pengaturan AI</Link>
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Kenapa {r.signal.replace("_", " ")}?</CardTitle>
            <CardDescription>Langkah dari skor sampai keluar sinyal</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <SignalSteps r={r} />
            {r.notes.map((note) => (
              <Alert key={note}>
                <Info />
                <AlertDescription>{note}</AlertDescription>
              </Alert>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- history

function HistoryTable({ activeId, onOpen }: { activeId: number | null; onOpen: (id: number) => void }) {
  const { data, isLoading, error } = useQuery({
    queryKey: [...HISTORY_KEY, HISTORY_LIMIT],
    queryFn: () => api.get<SavedBackdate[]>(`/api/backdate/history${qs({ limit: HISTORY_LIMIT })}`),
  })
  return (
    <Card className="py-0">
      <CardHeader className="pt-6">
        <CardTitle>Riwayat uji</CardTitle>
        <CardDescription>{HISTORY_LIMIT} uji terakhir, tersimpan di komputer ini. Klik baris untuk membuka hasilnya.</CardDescription>
      </CardHeader>
      <CardContent className="px-0">
        {error ? (
          <div className="px-6 pb-6"><ErrorState error={error} /></div>
        ) : isLoading ? (
          <div className="px-6 pb-6"><LoadingRows rows={4} /></div>
        ) : !data?.length ? (
          <EmptyState>Belum ada uji. Mulai dari form di atas, atau isi banyak tanggal sekaligus di tab Isi riwayat.</EmptyState>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-6">#</TableHead>
                <TableHead>Saham</TableHead>
                <TableHead>Tanggal uji</TableHead>
                <TableHead>Sinyal</TableHead>
                <TableHead className="text-right">Hasil s.d. kini</TableHead>
                <TableHead className="pr-6 text-right">Dibuat</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.map((h) => (
                <TableRow
                  key={h.id}
                  data-state={h.id === activeId ? "selected" : undefined}
                  className="cursor-pointer"
                  onClick={() => onOpen(h.id)}
                >
                  <TableCell className="num pl-6 text-muted-foreground">{h.id}</TableCell>
                  <TableCell className="num font-semibold">{h.symbol}</TableCell>
                  <TableCell>{dateLabel(h.as_of_date)}</TableCell>
                  <TableCell><SignalBadge signal={h.signal} /></TableCell>
                  <TableCell className="text-right"><Delta value={h.return_to_latest_pct} /></TableCell>
                  <TableCell className="pr-6 text-right text-xs text-muted-foreground">
                    {dateTimeLabel(h.created_at)}{h.ai_summary ? " · AI" : ""}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}

// ---------------------------------------------------------------- page

export function BackdatePage() {
  const queryClient = useQueryClient()
  const [params, setParams] = useSearchParams()
  const idParam = Number(params.get("id"))
  const activeId = Number.isInteger(idParam) && idParam > 0 ? idParam : null
  const initialSymbol = (params.get("symbol") ?? "").toUpperCase()
  const initialDate = params.get("date") ?? shiftIso(todayIso(), -91)
  const initialUntil = params.get("until") ?? ""
  // "isi" opens the batch tab; the old #isi-data link still works.
  const tab = params.get("tab") === "isi" || window.location.hash === "#isi-data" ? "isi" : "analisa"
  const setTab = (value: string) => {
    setParams((p) => {
      const next = new URLSearchParams(p)
      if (value === "isi") next.set("tab", "isi")
      else next.delete("tab")
      return next
    }, { replace: true })
    if (window.location.hash) history.replaceState(null, "", window.location.pathname + window.location.search)
  }

  const detail = useQuery({
    queryKey: ["backdate", activeId],
    queryFn: () => api.get<SavedBackdate>(`/api/backdate/${activeId}`),
    enabled: activeId !== null,
    staleTime: Infinity,
  })

  const open = (id: number) => {
    setParams((p) => {
      const next = new URLSearchParams(p)
      next.set("id", String(id))
      next.delete("tab")
      return next
    })
    window.scrollTo({ top: 0, behavior: "smooth" })
  }

  const handleDone = (saved: SavedBackdate) => {
    queryClient.setQueryData(["backdate", saved.id], saved)
    queryClient.invalidateQueries({ queryKey: HISTORY_KEY })
    const until = saved.result?.until_date
    setParams({ symbol: saved.symbol, date: saved.as_of_date, ...(until ? { until } : {}), id: String(saved.id) })
  }

  return (
    <>
      <PageHeader
        eyebrow="Analisa"
        title="Backdate"
        description="Mundur ke tanggal mana pun di masa lalu, lihat sinyal yang muncul saat itu, lalu cek apakah terbukti benar."
      />
      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        <TabsList>
          <TabsTrigger value="analisa"><CalendarSearch /> Uji satu tanggal</TabsTrigger>
          <TabsTrigger value="isi"><DatabaseZap /> Isi riwayat (banyak tanggal)</TabsTrigger>
        </TabsList>

        <TabsContent value="isi">
          <BackdateBatch key={`batch-${initialSymbol}`} initialSymbol={initialSymbol} />
        </TabsContent>

        <TabsContent value="analisa">
      <BackdateForm
        key={`${initialSymbol}|${params.get("date") ?? ""}|${initialUntil}`}
        initialSymbol={initialSymbol}
        initialDate={initialDate}
        initialUntil={initialUntil}
        onDone={handleDone}
      />

      <div className="mt-6">
        {activeId === null ? null : detail.error ? (
          <ErrorState error={detail.error} />
        ) : detail.isLoading || !detail.data ? (
          <LoadingRows rows={6} />
        ) : (
          <>
            {detail.data.ai_error && (
              <Alert className="mb-4">
                <TriangleAlert />
                <AlertTitle>Pendapat AI gagal dibuat</AlertTitle>
                <AlertDescription>{detail.data.ai_error}</AlertDescription>
              </Alert>
            )}
            <ResultView saved={detail.data} />
          </>
        )}
      </div>

      <div className="mt-6">
        <HistoryTable activeId={activeId} onOpen={open} />
      </div>
        </TabsContent>
      </Tabs>
    </>
  )
}
