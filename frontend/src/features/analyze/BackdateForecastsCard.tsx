import { useQuery } from "@tanstack/react-query"
import { Check, DatabaseZap, Minus, X } from "lucide-react"
import { Link } from "react-router-dom"

import { AiVerdictBadge } from "@/components/common/ai-verdict"
import { SignalBadge } from "@/components/common/market"
import { ErrorState, LoadingRows } from "@/components/common/page"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { api, qs } from "@/lib/api"
import { type AiEvaluation, type ForecastEvaluation, aiTrackRecord, evaluateAi, evaluateForecast, trackRecord } from "@/lib/forecast-eval"
import { dateLabel, num } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { BackdateForecast } from "@/lib/types"

export const backdateForecastsKey = (symbol: string) => ["backdate-forecasts", symbol] as const

export function useBackdateForecasts(symbol: string) {
  return useQuery({
    queryKey: backdateForecastsKey(symbol),
    queryFn: () => api.get<BackdateForecast[]>(`/api/backdate/forecasts${qs({ symbol })}`),
    staleTime: 60_000,
  })
}

function Verdict({ value, label }: { value: boolean | null; label: string }) {
  if (value === null) return <Minus className="ml-auto size-4 text-muted-foreground" aria-label={`${label}: belum bisa dinilai`} />
  return value ? (
    <Check className="ml-auto size-4 text-gain" aria-label={`${label}: ya`} />
  ) : (
    <X className="ml-auto size-4 text-loss" aria-label={`${label}: tidak`} />
  )
}

const pctText = (v: number | null, digits = 0) => (v === null ? "–" : `${num(v, digits)}%`)

function SummaryRow({ label, dotClass, stats }: { label: string; dotClass: string; stats: { label: string; value: string }[] }) {
  return (
    <div className="grid items-center gap-3 sm:grid-cols-[7rem_repeat(4,minmax(0,1fr))]">
      <div className="flex items-center gap-2 text-sm font-medium">
        <span className={cn("size-2.5 rounded-full", dotClass)} aria-hidden /> {label}
      </div>
      {stats.map((s) => (
        <div key={s.label} className="rounded-md bg-muted/60 px-3 py-2">
          <dt className="text-xs text-muted-foreground">{s.label}</dt>
          <dd className="num text-lg font-semibold">{s.value}</dd>
        </div>
      ))}
    </div>
  )
}

/** Accuracy so far, statistics and AI side by side (only calls whose horizon has passed count). */
function Summary({ evaluations, aiEvaluations }: { evaluations: ForecastEvaluation[]; aiEvaluations: (AiEvaluation | null)[] }) {
  const t = trackRecord(evaluations)
  const ai = aiTrackRecord(aiEvaluations)
  if (!t.evaluated && !ai.evaluated) {
    return <p className="text-sm text-muted-foreground">Belum ada prediksi yang jangka waktunya sudah lewat, jadi akurasinya belum bisa dinilai.</p>
  }
  return (
    <dl className="space-y-2">
      <SummaryRow
        label="Statistik"
        dotClass="bg-chart-1"
        stats={[
          { label: "Dinilai", value: num(t.evaluated) },
          { label: "Rata-rata meleset", value: pctText(t.avgErrorPct, 1) },
          { label: "Arah benar", value: pctText(t.directionHitPct) },
          { label: "Masuk rentang", value: pctText(t.inBandPct) },
        ]}
      />
      {ai.evaluated > 0 && (
        <SummaryRow
          label="AI"
          dotClass="bg-chart-5"
          stats={[
            { label: "Dinilai", value: ai.targetEvaluated === ai.evaluated ? num(ai.evaluated) : `${num(ai.evaluated)} (${num(ai.targetEvaluated)} bertarget)` },
            { label: "Rata-rata meleset", value: pctText(ai.avgErrorPct, 1) },
            { label: "Arah benar", value: pctText(ai.directionHitPct) },
            { label: "Masuk rentang", value: pctText(ai.inBandPct) },
          ]}
        />
      )}
    </dl>
  )
}

interface BackdateForecastsCardProps {
  symbol: string
  items: BackdateForecast[] | undefined
  isLoading: boolean
  error: unknown
  /** Real closes by date, to check the forecasts against. */
  closeByDate: Map<string, number>
  selectedId: number | null
  onSelect: (id: number | null) => void
}

/** Forecasts saved by backdate runs, scored against what happened; a row click draws it on the chart. */
export function BackdateForecastsCard({ symbol, items, isLoading, error, closeByDate, selectedId, onSelect }: BackdateForecastsCardProps) {
  const dates = [...closeByDate.keys()].sort()
  const rows = (items ?? []).map((item) => ({
    item,
    ev: evaluateForecast(item, closeByDate),
    ai: evaluateAi(item, closeByDate, dates),
  }))
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>Riwayat prediksi vs harga asli</CardTitle>
        <CardDescription>
          Prediksi yang dibuat di tanggal-tanggal lampau (hanya dengan data sampai tanggal itu), dicocokkan dengan harga yang
          benar-benar terjadi. Klik baris untuk melihatnya di grafik sebagai garis kuning.
        </CardDescription>
        <CardAction>
          <Button variant="outline" size="sm" asChild>
            <Link to={`/backdate?symbol=${symbol}&tab=isi`}><DatabaseZap /> Isi riwayat</Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-4">
        {error ? (
          <ErrorState error={error} />
        ) : isLoading ? (
          <LoadingRows rows={4} />
        ) : !rows.length ? (
          <p className="text-sm text-muted-foreground">
            Belum ada riwayat prediksi untuk {symbol}. Tekan <span className="font-medium">Isi riwayat</span> untuk menguji banyak
            tanggal sekaligus, misalnya setiap minggu sejak awal tahun.
          </p>
        ) : (
          <>
            <Summary evaluations={rows.map((r) => r.ev)} aiEvaluations={rows.map((r) => r.ai)} />
            <div className="max-h-96 overflow-y-auto rounded-md border">
              <Table>
                <TableHeader className="sticky top-0 bg-card">
                  <TableRow>
                    <TableHead>Dibuat per</TableHead>
                    <TableHead>Sinyal</TableHead>
                    <TableHead className="text-right">Prediksi</TableHead>
                    <TableHead className="text-right">Harga asli</TableHead>
                    <TableHead className="text-right">Meleset</TableHead>
                    <TableHead className="text-right">Arah</TableHead>
                    <TableHead className="text-right">Rentang</TableHead>
                    <TableHead>Pendapat AI</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map(({ item, ev, ai }) => {
                    const selected = item.id === selectedId
                    return (
                      <TableRow
                        key={item.id}
                        data-state={selected ? "selected" : undefined}
                        className={cn("cursor-pointer", selected && "bg-chart-4/10")}
                        onClick={() => onSelect(selected ? null : item.id)}
                        aria-selected={selected}
                      >
                        <TableCell>
                          <div className="font-medium">{dateLabel(item.trading_date)}</div>
                          <div className="num text-xs text-muted-foreground">
                            Rp {num(item.forecast.last_close)} · {item.forecast.horizon} hari bursa
                          </div>
                        </TableCell>
                        <TableCell><SignalBadge signal={item.signal} /></TableCell>
                        <TableCell className="num text-right">
                          {ev.point ? (
                            <>
                              {num(ev.point.price)}
                              <div className="text-xs text-muted-foreground">H+{ev.point.h} · {dateLabel(ev.point.date)}</div>
                            </>
                          ) : (
                            <span className="text-muted-foreground">berjalan</span>
                          )}
                        </TableCell>
                        <TableCell className="num text-right">
                          {ev.actual === null ? "–" : num(ev.actual)}
                          {ev.point && !ev.complete && <div className="text-xs text-muted-foreground">belum selesai</div>}
                        </TableCell>
                        <TableCell className="num text-right">{ev.errorPct === null ? "–" : `${num(ev.errorPct, 1)}%`}</TableCell>
                        <TableCell><Verdict value={ev.directionHit} label="Arah benar" /></TableCell>
                        <TableCell><Verdict value={ev.inBand} label="Masuk rentang 80%" /></TableCell>
                        <TableCell>
                          {item.ai_verdict ? (
                            <div className="grid gap-0.5">
                              <span className="inline-flex items-center gap-1.5">
                                <AiVerdictBadge verdict={item.ai_verdict} compact />
                                {ai?.complete && ai.directionHit !== null && (ai.directionHit ? <Check className="size-4 text-gain" aria-label="Arah AI benar" /> : <X className="size-4 text-loss" aria-label="Arah AI salah" />)}
                              </span>
                              {item.ai_verdict.target != null && (
                                <span className="num text-xs text-muted-foreground">
                                  target {num(item.ai_verdict.target)}
                                  {ai?.errorPct != null && <> · meleset {num(ai.errorPct, 1)}%</>}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">–</span>
                          )}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}
