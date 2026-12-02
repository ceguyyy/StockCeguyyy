import { useMutation, useQueryClient } from "@tanstack/react-query"
import { DatabaseZap, LineChart, Square } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"

import { DEFAULT_FORECAST_DAYS, ForecastHorizon } from "@/components/common/forecast-horizon"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Progress } from "@/components/ui/progress"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { api } from "@/lib/api"
import { dateLabel, num, shiftIso, todayIso } from "@/lib/format"
import type { BatchResult, BatchStep } from "@/lib/types"

import { type DatePreset, DatePresets, Field, FormFooter, SYMBOL_RE, SymbolInput } from "./form-parts"

/** Per-request limits of core/backdate/batch.py: longer ranges are sent in chunks of this size. */
const CHUNK_RUNS = 120
const CHUNK_AI_RUNS = 20
/** Whole-run limits, only to catch mistakes such as "daily for ten years". */
const MAX_TOTAL_RUNS = 1000
const MAX_TOTAL_AI_RUNS = 100
const STEP_LABELS: Record<BatchStep, string> = { daily: "Setiap hari bursa", weekly: "Setiap minggu", monthly: "Setiap bulan" }
/** Rough seconds per date, for the "this will take about…" hint. */
const SECONDS_PER_RUN = { plain: 0.5, ai: 15 }

function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number)
  const index = m - 1 + months
  const year = y + Math.floor(index / 12)
  const month = (index % 12) + 1
  const lastDay = new Date(year, month, 0).getDate()
  return `${year}-${String(month).padStart(2, "0")}-${String(Math.min(d, lastDay)).padStart(2, "0")}`
}

/** The dates the backend will analyse (mirrors batch_dates in core/backdate/batch.py). */
function batchDates(start: string, end: string, step: BatchStep, cap: number): string[] {
  const days: string[] = []
  if (!start || !end || start > end) return days
  if (step === "monthly") {
    for (let k = 0, d = start; d <= end && days.length <= cap; d = addMonths(start, ++k)) days.push(d)
    return days
  }
  const stride = step === "weekly" ? 7 : 1
  for (let d = start; d <= end && days.length <= cap; d = shiftIso(d, stride)) {
    const weekday = new Date(`${d}T00:00:00`).getDay()
    if (step === "weekly" || (weekday !== 0 && weekday !== 6)) days.push(d)
  }
  return days
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

function mergeResults(a: BatchResult | null, b: BatchResult): BatchResult {
  if (!a) return b
  return {
    symbol: b.symbol,
    requested: a.requested + b.requested,
    created: a.created + b.created,
    created_ids: [...a.created_ids, ...b.created_ids],
    skipped_existing: [...a.skipped_existing, ...b.skipped_existing],
    failed: [...a.failed, ...b.failed],
    ai_errors: a.ai_errors + b.ai_errors,
  }
}

function durationLabel(seconds: number): string {
  return seconds < 90 ? `±${seconds} detik` : `±${Math.ceil(seconds / 60)} menit`
}

function rangePresets(today: string): DatePreset[] {
  return [
    { label: "Tahun ini", value: `${today.slice(0, 4)}-01-01` },
    { label: "3 bln", value: shiftIso(today, -91) },
    { label: "6 bln", value: shiftIso(today, -182) },
    { label: "1 thn", value: shiftIso(today, -365) },
    { label: "2 thn", value: shiftIso(today, -730) },
  ]
}

/** Run backdate for many dates at once, so every date gets a saved signal and forecast. */
export function BackdateBatch({ initialSymbol }: { initialSymbol: string }) {
  const queryClient = useQueryClient()
  const ref = useRef<HTMLDivElement>(null)
  const stopRef = useRef(false)
  const today = todayIso()
  const [symbol, setSymbol] = useState(initialSymbol)
  const [start, setStart] = useState(`${today.slice(0, 4)}-01-01`)
  const [end, setEnd] = useState(today)
  const [step, setStep] = useState<BatchStep>("weekly")
  const [forecastDays, setForecastDays] = useState(DEFAULT_FORECAST_DAYS)
  const [withAi, setWithAi] = useState(false)
  const [skipExisting, setSkipExisting] = useState(true)
  const [last, setLast] = useState<BatchResult | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)

  // Old links to #isi-data still scroll here.
  useEffect(() => {
    if (window.location.hash === "#isi-data") ref.current?.scrollIntoView({ behavior: "smooth", block: "start" })
  }, [])

  const totalLimit = withAi ? MAX_TOTAL_AI_RUNS : MAX_TOTAL_RUNS
  const dates = batchDates(start, end, step, totalLimit)
  const count = dates.length
  const tooMany = count > totalLimit
  const seconds = Math.ceil(count * (withAi ? SECONDS_PER_RUN.ai : SECONDS_PER_RUN.plain))

  const blocker = !symbol
    ? "Isi kode saham untuk mulai."
    : !SYMBOL_RE.test(symbol)
      ? "Kode saham 2–10 huruf/angka, mis. BBCA."
    : !start || !end || start > end
      ? "Tanggal awal harus sebelum tanggal akhir."
      : end > today
        ? "Tanggal akhir tidak boleh melewati hari ini."
        : !count
          ? "Rentang ini tidak berisi tanggal yang bisa diuji."
          : tooMany
            ? `Terlalu banyak: maks ${num(totalLimit)} tanggal${withAi ? " kalau pakai AI" : ""}. Persempit rentang atau pilih yang lebih jarang.`
            : null

  const run = useMutation({
    mutationFn: async () => {
      const parts = chunk(dates, withAi ? CHUNK_AI_RUNS : CHUNK_RUNS)
      stopRef.current = false
      setLast(null)
      setProgress({ done: 0, total: count })
      let merged: BatchResult | null = null
      for (const part of parts) {
        if (stopRef.current) break
        const result: BatchResult = await api.post<BatchResult>("/api/backdate/batch", {
          symbol,
          start: part[0],
          end: part[part.length - 1],
          step,
          forecast_days: forecastDays,
          ai: withAi,
          skip_existing: skipExisting,
        })
        merged = mergeResults(merged, result)
        setLast(merged)
        setProgress((p) => (p ? { ...p, done: p.done + part.length } : p))
      }
      return { result: merged, stopped: stopRef.current }
    },
    onSuccess: ({ result, stopped }) => {
      if (!result) return
      const parts = [`${result.created} tanggal baru terisi`]
      if (result.skipped_existing.length) parts.push(`${result.skipped_existing.length} sudah ada`)
      if (result.failed.length) parts.push(`${result.failed.length} gagal`)
      const message = `${result.symbol}: ${parts.join(", ")}${stopped ? " (dihentikan di tengah jalan)" : ""}`
      if (result.failed.length || result.ai_errors || stopped) toast.warning(message)
      else toast.success(message)
    },
    onError: (e) => toast.error(e.message),
    onSettled: (data) => {
      setProgress(null)
      queryClient.invalidateQueries({ queryKey: ["backdate-history"] })
      queryClient.invalidateQueries({ queryKey: ["backdate-forecasts", data?.result?.symbol ?? symbol] })
    },
  })

  const status = run.isPending
    ? "Sedang mengisi… jangan tutup halaman ini."
    : blocker ?? `${num(count)} tanggal, selesai dalam ${durationLabel(seconds)}.`

  return (
    <Card ref={ref} id="isi-data" className="scroll-mt-4">
      <CardHeader>
        <CardTitle>Isi riwayat untuk banyak tanggal</CardTitle>
        <CardDescription>
          Uji semua tanggal dalam rentang sekaligus. Hasilnya muncul di halaman Analisa saham itu sebagai riwayat prediksi vs harga
          asli, dan jadi bahan rekam jejak untuk AI. Makin banyak riwayatnya, makin tajam penilaian AI.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!blocker && !run.isPending) run.mutate()
          }}
        >
          <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2 xl:grid-cols-[9rem_minmax(0,1.4fr)_11rem_minmax(0,1fr)]">
            <Field label="Kode saham" htmlFor="batch-symbol">
              <SymbolInput id="batch-symbol" value={symbol} onChange={setSymbol} />
            </Field>
            <Field label="Rentang tanggal" htmlFor="batch-start" hint={<DatePresets presets={rangePresets(today)} value={start} onPick={(v) => { setStart(v); setEnd(today) }} />}>
              <div className="flex items-center gap-2">
                <Input id="batch-start" type="date" value={start} max={end || today} onChange={(e) => setStart(e.target.value)} className="num" aria-label="Dari" />
                <span className="text-muted-foreground">–</span>
                <Input id="batch-end" type="date" value={end} min={start} max={today} onChange={(e) => setEnd(e.target.value)} className="num" aria-label="Sampai" />
              </div>
            </Field>
            <Field label="Seberapa sering" htmlFor="batch-step" hint="Jatuh di hari libur? Dipakai harga penutupan sebelumnya.">
              <Select value={step} onValueChange={(v) => setStep(v as BatchStep)}>
                <SelectTrigger id="batch-step" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(STEP_LABELS) as BatchStep[]).map((s) => <SelectItem key={s} value={s}>{STEP_LABELS[s]}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Jangka prediksi" hint={`Dari tiap tanggal, ${forecastDays} hari bursa ke depan.`}>
              <ForecastHorizon lastDate={undefined} days={forecastDays} onChange={setForecastDays} showDate={false} />
            </Field>
          </div>

          {progress && (
            <div className="mt-5 grid gap-1.5">
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>Mengisi riwayat {symbol}…</span>
                <span className="num">{num(progress.done)} / {num(progress.total)} tanggal</span>
              </div>
              <Progress value={(progress.done / progress.total) * 100} />
            </div>
          )}

          <FormFooter
            isBlocked={!!blocker && !!symbol && !run.isPending}
            status={status}
            options={
              <>
                <div className="flex items-center gap-2">
                  <Checkbox id="batch-skip" checked={skipExisting} onCheckedChange={(v) => setSkipExisting(v === true)} />
                  <Label htmlFor="batch-skip" className="font-normal">Lewati tanggal yang sudah pernah diuji</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="batch-ai" checked={withAi} onCheckedChange={(v) => setWithAi(v === true)} />
                  <Label htmlFor="batch-ai" className="font-normal">
                    Minta pendapat AI di tiap tanggal <span className="text-muted-foreground">(±15 detik per tanggal, maks {MAX_TOTAL_AI_RUNS})</span>
                  </Label>
                </div>
              </>
            }
          >
            {run.isPending ? (
              <Button type="button" variant="outline" onClick={() => { stopRef.current = true }}>
                <Square /> Berhenti
              </Button>
            ) : (
              <Button type="submit" disabled={!!blocker}>
                <DatabaseZap /> {count && !tooMany ? `Isi ${num(count)} tanggal` : "Isi riwayat"}
              </Button>
            )}
          </FormFooter>
        </form>

        {last && !run.isPending && (
          <div className="mt-8 rounded-lg border p-4 text-sm">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="font-medium">{last.symbol}</span>
              <span className="text-gain">{last.created} tanggal baru</span>
              {last.skipped_existing.length > 0 && <span className="text-muted-foreground">{last.skipped_existing.length} sudah ada sebelumnya</span>}
              {last.failed.length > 0 && <span className="text-loss">{last.failed.length} gagal</span>}
              {last.ai_errors > 0 && <span className="text-loss">{last.ai_errors} tanpa pendapat AI</span>}
              <Button size="sm" className="ml-auto" asChild>
                <Link to={`/analyze/${last.symbol}`}><LineChart /> Lihat hasilnya di Analisa</Link>
              </Button>
            </div>
            {last.failed.length > 0 && (
              <ul className="mt-3 max-h-32 space-y-0.5 overflow-y-auto text-xs text-muted-foreground">
                {last.failed.map((f) => <li key={f.date}>{dateLabel(f.date)}: {f.error}</li>)}
              </ul>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
