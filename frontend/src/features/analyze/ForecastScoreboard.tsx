import { useMemo } from "react"

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { num } from "@/lib/format"
import type { BackdateForecast } from "@/lib/types"

interface Score {
  horizon: number
  samples: number
  modelMae: number
  baselineMae: number
  baselineWins: number
  directionHits: number
  coverage: number
  avgWidth: number
  calibrationScale: number | null
  calibratedWidth: number | null
}

const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
const quantile = (values: number[], q: number) => {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]
}
const pct = (value: number | null) => value == null ? "Belum cukup data" : `${num(value, 1)}%`

/** Scores saved as-of forecasts only after their exact target close is known. */
export function ForecastScoreboard({ items, closeByDate }: { items: BackdateForecast[]; closeByDate: Map<string, number> }) {
  const scores = useMemo(() => {
    const byHorizon = new Map<number, { model: number[]; baseline: number[]; wins: number[]; directions: number[]; inside: number[]; widths: number[]; scales: number[] }>()
    for (const item of items) {
      const base = item.forecast.last_close
      for (const point of item.forecast.points) {
        const actual = closeByDate.get(point.date)
        if (actual == null || !Number.isFinite(actual) || actual <= 0 || base <= 0) continue
        const row = byHorizon.get(point.h) ?? { model: [], baseline: [], wins: [], directions: [], inside: [], widths: [], scales: [] }
        const modelError = Math.abs(point.price - actual) / actual * 100
        const baselineError = Math.abs(base - actual) / actual * 100
        const halfWidth = actual >= point.price ? point.high - point.price : point.price - point.low
        row.model.push(modelError)
        row.baseline.push(baselineError)
        row.wins.push(modelError < baselineError ? 1 : 0)
        if (point.price !== base && actual !== base) row.directions.push(Math.sign(point.price - base) === Math.sign(actual - base) ? 1 : 0)
        row.inside.push(actual >= point.low && actual <= point.high ? 1 : 0)
        row.widths.push((point.high - point.low) / point.price * 100)
        if (halfWidth > 0) row.scales.push(Math.abs(actual - point.price) / halfWidth)
        byHorizon.set(point.h, row)
      }
    }
    return [...byHorizon.entries()].sort(([a], [b]) => a - b).map(([horizon, row]): Score => {
      const scale = row.scales.length >= 20 ? quantile(row.scales, 0.8) : null
      return {
        horizon, samples: row.model.length,
        modelMae: mean(row.model) ?? 0,
        baselineMae: mean(row.baseline) ?? 0,
        baselineWins: mean(row.wins) ?? 0,
        directionHits: mean(row.directions) ?? 0,
        coverage: mean(row.inside) ?? 0,
        avgWidth: mean(row.widths) ?? 0,
        calibrationScale: scale,
        calibratedWidth: scale == null ? null : (mean(row.widths) ?? 0) * scale,
      }
    })
  }, [items, closeByDate])

  return <Card className="mt-4">
    <CardHeader>
      <CardTitle>Papan skor prediksi statistik</CardTitle>
      <CardDescription>Evaluasi forecast tersimpan pada tanggal target yang sudah memiliki harga aktual. Baseline adalah harga tetap dari penutupan saat forecast dibuat; error lebih rendah lebih baik.</CardDescription>
    </CardHeader>
    <CardContent className="space-y-4">
      {!scores.length ? <p className="rounded-lg border p-3 text-sm text-muted-foreground">Belum ada forecast historis yang targetnya sudah tercapai. Isi lebih banyak tanggal melalui Uji strategi untuk membangun rekam jejak.</p> : <>
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader><TableRow><TableHead>Horizon</TableHead><TableHead className="text-right">Sampel</TableHead><TableHead className="text-right">Error model</TableHead><TableHead className="text-right">Error baseline</TableHead><TableHead className="text-right">Model lebih baik</TableHead><TableHead className="text-right">Arah benar</TableHead><TableHead className="text-right">Cakupan rentang</TableHead></TableRow></TableHeader>
            <TableBody>{scores.map((score) => <TableRow key={score.horizon}>
              <TableCell className="whitespace-nowrap font-medium">H+{score.horizon}</TableCell>
              <TableCell className="num text-right">{num(score.samples)}</TableCell>
              <TableCell className="num text-right">{pct(score.modelMae)}</TableCell>
              <TableCell className="num text-right">{pct(score.baselineMae)}</TableCell>
              <TableCell className="num text-right">{pct(score.baselineWins * 100)}</TableCell>
              <TableCell className="num text-right">{pct(score.directionHits * 100)}</TableCell>
              <TableCell className="num text-right">{pct(score.coverage * 100)}</TableCell>
            </TableRow>)}</TableBody>
          </Table>
        </div>
        <section className="rounded-lg border p-3">
          <h3 className="text-sm font-medium">Kalibrasi rentang prediksi 80%</h3>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Skala dihitung dari rasio error terhadap lebar rentang pada forecast yang sudah selesai. Perlu minimal 20 sampel per horizon; hasil ini diagnostik historis dan belum mengubah forecast baru.</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{scores.map((score) => <div key={score.horizon} className="rounded-md bg-muted/50 px-3 py-2 text-sm"><span className="font-medium">H+{score.horizon}</span><span className="ml-2 text-muted-foreground">{score.calibrationScale == null ? `${score.samples}/20 sampel` : `skala ×${num(score.calibrationScale, 2)} · lebar rentang tersetel ${pct(score.calibratedWidth)}`}</span></div>)}</div>
        </section>
      </>}
    </CardContent>
  </Card>
}
