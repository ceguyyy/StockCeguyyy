import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Bot, History, Sparkles } from "lucide-react"
import Markdown from "react-markdown"
import { Link } from "react-router-dom"
import { toast } from "sonner"

import { AiVerdictBadge } from "@/components/common/ai-verdict"
import { Expandable } from "@/components/common/expandable"
import { SignalBadge } from "@/components/common/market"
import { ErrorState, LoadingRows } from "@/components/common/page"
import { LLM_CONFIG_KEY } from "@/components/layout/AppShell"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { api, qs } from "@/lib/api"
import { dateLabel, dateTimeLabel, todayIso } from "@/lib/format"
import type { LLMConfig, SavedBackdate } from "@/lib/types"

/** Shared with the Backdate page's history list, so a new analysis shows up there too. */
const HISTORY_KEY = ["backdate-history"] as const
const latestKey = (symbol: string) => [...HISTORY_KEY, symbol, 1] as const

/** What the AI read besides the technicals, from a history item or a fresh full result. */
function aiInputs(item: SavedBackdate): string[] {
  const inputs = item.ai_inputs ?? {
    forecast_days: item.result?.forecast?.horizon ?? null,
    track_record: Number((item.result?.track_record as { analisa_sebelumnya?: number } | null)?.analisa_sebelumnya ?? 0),
    news: item.result?.news?.jumlah_artikel ?? 0,
  }
  return [
    "teknikal",
    ...(inputs.forecast_days ? [`prediksi ${inputs.forecast_days} hari`] : []),
    ...(inputs.track_record ? [`rekam jejak ${inputs.track_record} analisa backdate`] : []),
    ...(inputs.news ? [`${inputs.news} berita`] : []),
    ...(inputs.breadth ? ["breadth pasar"] : []),
  ]
}

/**
 * AI commentary on the stock as of today. It reuses the backdate engine with
 * today's date, so the result is saved to the same local history.
 */
interface AiAnalysisCardProps {
  symbol: string
  /** How many trading days the forecast the AI reads should reach (same as the chart). */
  forecastDays: number
  /** Runs the AI analysis; default is the stock backdate engine with today's date. */
  runAnalysis?: (forecastDays: number) => Promise<SavedBackdate>
  /** Card description before the first analysis. */
  intro?: string
  /** Card classes; default keeps the stock page's top margin. */
  className?: string
}

const runStockAnalysis = (symbol: string, forecastDays: number) =>
  api.post<SavedBackdate>("/api/backdate", { symbol, date: todayIso(), ai: true, forecast_days: forecastDays })

export function AiAnalysisCard({ symbol, forecastDays, runAnalysis, intro, className = "mt-4" }: AiAnalysisCardProps) {
  const queryClient = useQueryClient()
  const llm = useQuery({ queryKey: LLM_CONFIG_KEY, queryFn: () => api.get<LLMConfig>("/api/llm/config") })
  const latest = useQuery({
    queryKey: latestKey(symbol),
    queryFn: () => api.get<SavedBackdate[]>(`/api/backdate/history${qs({ symbol, limit: 1 })}`),
    select: (rows) => rows[0] ?? null,
  })
  const run = useMutation({
    mutationFn: () => (runAnalysis ? runAnalysis(forecastDays) : runStockAnalysis(symbol, forecastDays)),
    onSuccess: (saved) => {
      queryClient.setQueryData(latestKey(symbol), [saved])
      queryClient.setQueryData(["backdate", saved.id], saved)
      queryClient.invalidateQueries({ queryKey: ["backdate-forecasts", symbol] })
      queryClient.invalidateQueries({ queryKey: HISTORY_KEY, predicate: (q) => q.queryKey[1] !== symbol })
      if (saved.ai_error) toast.warning(`Hitungan tersimpan, tapi AI gagal menjawab: ${saved.ai_error}`)
      else toast.success(`Pendapat AI untuk ${symbol} sudah diperbarui`)
    },
    onError: (e) => toast.error(e.message),
  })

  const item = latest.data
  const verdict = item?.ai_verdict ?? item?.result?.ai_verdict ?? null
  const isToday = item?.as_of_date === todayIso()
  const ready = llm.data?.ready ?? false
  const label = run.isPending ? "AI sedang membaca…" : item?.ai_summary ? "Perbarui pendapat AI" : "Minta pendapat AI"

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Bot className="size-4" /> Pendapat AI</CardTitle>
        <CardDescription>
          {item ? (
            <>
              Berdasarkan penutupan {dateLabel(item.trading_date)} · dibuat {dateTimeLabel(item.created_at)}
              {item.ai_model && <> · <span className="num">{item.ai_model}</span></>}
              {!isToday && " · sudah lewat, sebaiknya diperbarui"}
            </>
          ) : (
            intro ?? `AI membaca teknikal, prediksi ${forecastDays} hari bursa, rekam jejak backdate, dan berita terbaru, lalu memberi pendapatnya sendiri: sinyal, arah, dan target harga.`
          )}
        </CardDescription>
        <CardAction className="flex items-center gap-2">
          {item && (
            <Button variant="ghost" size="sm" asChild>
              <Link to={`/backdate?id=${item.id}`}><History /> Lihat detail</Link>
            </Button>
          )}
          <Button onClick={() => run.mutate()} disabled={!ready || run.isPending} title={ready ? undefined : "AI belum disiapkan"}>
            <Sparkles className={run.isPending ? "animate-pulse" : undefined} /> {label}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {!ready && !llm.isLoading && (
          <p className="mb-3 text-sm text-muted-foreground">
            AI belum disiapkan. Pilih modelnya dulu di <Link to="/settings" className="underline">Pengaturan AI</Link>.
          </p>
        )}
        {latest.error ? (
          <ErrorState error={latest.error} />
        ) : latest.isLoading || run.isPending ? (
          <LoadingRows rows={3} />
        ) : !item ? null : item.ai_summary ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-muted-foreground">
              <span className="flex items-center gap-2">Sinyal sistem <SignalBadge signal={item.signal} /></span>
              {verdict && <span className="flex items-center gap-2">Pendapat AI <AiVerdictBadge verdict={verdict} /></span>}
            </div>
            <p className="text-xs text-muted-foreground">AI membaca: {aiInputs(item).join(" · ")}</p>
            {(!verdict || verdict.target == null) && (
              <p className="rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                {verdict ? "AI tidak menyertakan target harga di jawaban ini" : "AI tidak menyertakan kesimpulan (sinyal, arah, target) di jawaban ini"}, jadi
                pendapatnya tidak bisa dinilai dan tidak muncul di kartu Prediksi. Tekan <span className="font-medium">Perbarui pendapat AI</span>.
                Kalau tetap kosong, tutup lalu buka lagi dashboard-nya (mis. lewat <span className="num">buka-dashboard.bat</span>) supaya
                server memakai versi terbaru.
              </p>
            )}
            <div className="max-w-none space-y-2 text-sm leading-relaxed [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_li]:ml-4 [&_ol]:list-decimal [&_strong]:font-semibold [&_ul]:list-disc">
              <Expandable collapsedHeight={260}>
                <Markdown skipHtml>{item.ai_summary}</Markdown>
              </Expandable>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Analisa terakhir belum punya pendapat AI{item.ai_error ? ` (${item.ai_error})` : ""}. Tekan <span className="font-medium">Perbarui pendapat AI</span> untuk membuatnya.
          </p>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          Tersimpan di riwayat Backdate. Selama bursa masih buka, harga hari ini belum final. Bukan saran investasi.
        </p>
      </CardContent>
    </Card>
  )
}
