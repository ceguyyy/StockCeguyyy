import type { ReactNode } from "react"
import { Link } from "react-router-dom"

import { ForecastHorizon } from "@/components/common/forecast-horizon"
import { Delta } from "@/components/common/market"
import { ErrorState, LoadingRows } from "@/components/common/page"
import { SignalWithReason } from "@/components/common/signal-explain"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { dateLabel, idr, num } from "@/lib/format"
import type { OutlookResponse } from "@/lib/types"

/** Today's signal and the statistical forecast; shared by the stock page and the IHSG page. */

interface SignalCardProps {
  outlook: OutlookResponse | undefined
  /** Formats stop loss and target (default: rupiah). */
  formatValue?: (value: number | null | undefined) => string
}

export function SignalCard({ outlook, formatValue = idr }: SignalCardProps) {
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
              <div><dt className="text-xs text-muted-foreground">Stop loss</dt><dd className="font-medium">{formatValue(sig.stop_loss)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Target</dt><dd className="font-medium">{formatValue(sig.target)}</dd></div>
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
  /** Formats predicted values (default: rupiah). */
  formatValue?: (value: number | null | undefined) => string
  /** What is predicted, e.g. "harga" or "level IHSG". */
  subject?: string
}

export function ForecastCard({ outlook, error, days, onDaysChange, isUpdating, versus, formatValue = idr, subject = "harga" }: ForecastCardProps) {
  const f = outlook?.forecast
  const bt = f?.backtest
  const until = f?.points.at(-1)?.date
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>
          Prediksi {until ? <>sampai {dateLabel(until)}</> : subject}{" "}
          <span className="num font-normal text-muted-foreground">({days} hari bursa)</span>
        </CardTitle>
        <CardDescription>
          Dua perkiraan untuk tanggal yang sama: hitungan statistik dari pola harga, dan pendapat AI. Rentang = wilayah yang 80%
          kemungkinan memuat {subject} aslinya; makin jauh tanggalnya, makin lebar. Perkiraan, bukan kepastian.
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
                    <TableCell className="num text-right font-medium">{formatValue(p.price)}</TableCell>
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
                      Lebar rentang disesuaikan ×{num(f.band_scale, 2)} supaya memang sekitar 80% {subject} asli masuk ke dalamnya.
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
