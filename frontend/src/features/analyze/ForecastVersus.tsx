import type { ReactNode } from "react"
import { Link } from "react-router-dom"

import { AiVerdictBadge } from "@/components/common/ai-verdict"
import { Delta } from "@/components/common/market"
import { aiTrackRecord, evaluateAi, evaluateForecast, trackRecord } from "@/lib/forecast-eval"
import { dateLabel, idr, num } from "@/lib/format"
import type { AiVerdict, BackdateForecast, Forecast, SignalType } from "@/lib/types"
import { cn } from "@/lib/utils"

/** Pairs needed (both sources scored on the same dates) before calling one of them more accurate. */
const MIN_PAIRS = 5
/** Under this move (in %) a forecast counts as flat, the same as for the AI. */
const FLAT_PCT = 0.5

const directionOf = (changePct: number): AiVerdict["arah"] =>
  changePct > FLAT_PCT ? "NAIK" : changePct < -FLAT_PCT ? "TURUN" : "DATAR"

/** Signal, direction and confidence on one line, the same look for both sides. */
function CallLine({ verdict, label }: { verdict: AiVerdict; label: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <span className="text-xs text-muted-foreground">{label}</span>
      <AiVerdictBadge verdict={verdict} compact />
      <span className="num text-muted-foreground">keyakinan {num(verdict.keyakinan, 0)}%</span>
    </div>
  )
}

const pctText = (v: number | null, digits = 0) => (v === null ? "–" : `${num(v, digits)}%`)

interface Accuracy {
  evaluated: number
  avgErrorPct: number | null
  directionHitPct: number | null
  inBandPct: number | null
}

function AccuracyList({ a }: { a: Accuracy }) {
  if (!a.evaluated) {
    return <p className="text-xs text-muted-foreground">Belum bisa dinilai: belum ada perkiraan lama yang tanggal tujuannya sudah lewat.</p>
  }
  return (
    <dl className="grid grid-cols-4 gap-2 text-xs">
      {[
        ["Dinilai", num(a.evaluated)],
        ["Meleset rata-rata", pctText(a.avgErrorPct, 1)],
        ["Arah benar", pctText(a.directionHitPct)],
        ["Masuk rentang", pctText(a.inBandPct)],
      ].map(([label, value]) => (
        <div key={label}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="num text-sm font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

interface SideProps {
  title: string
  dotClass: string
  caption: ReactNode
  price: number | null
  changePct: number | null
  low: number | null
  high: number | null
  extra?: ReactNode
  accuracy: Accuracy
  isBetter: boolean
}

function Side({ title, dotClass, caption, price, changePct, low, high, extra, accuracy, isBetter }: SideProps) {
  return (
    <section className={cn("grid content-start gap-3 rounded-lg border p-4", isBetter && "border-foreground/30 bg-muted/30")}>
      <header className="flex items-center gap-2">
        <span className={cn("size-2.5 rounded-full", dotClass)} aria-hidden />
        <h3 className="text-sm font-semibold">{title}</h3>
        {isBetter && <span className="ml-auto rounded-full bg-foreground px-2 py-0.5 text-[11px] font-medium text-background">Lebih tepat di saham ini</span>}
      </header>
      <p className="text-xs text-muted-foreground">{caption}</p>
      {price === null ? null : (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="num text-2xl font-semibold">{idr(price)}</span>
          <Delta value={changePct} />
          {low !== null && high !== null && (
            <span className="num text-xs text-muted-foreground">rentang {num(low)} – {num(high)}</span>
          )}
        </div>
      )}
      {extra}
      <div className="border-t pt-3">
        <div className="mb-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Seberapa tepat selama ini</div>
        <AccuracyList a={accuracy} />
      </div>
    </section>
  )
}

interface ForecastVersusProps {
  symbol: string
  stat: Forecast
  /** Today's system signal (from scores), shown on the statistics side. */
  signal?: { signal: SignalType; confidence: number } | null
  /** Newest backdate analysis whose AI verdict carries a target price. */
  aiItem: BackdateForecast | null
  aiDate: string | null
  items: BackdateForecast[]
  closeByDate: Map<string, number>
  sortedDates: string[]
}

/** The statistical forecast and the AI's own target side by side, each with its record on this stock. */
export function ForecastVersus({ symbol, stat, signal, aiItem, aiDate, items, closeByDate, sortedDates }: ForecastVersusProps) {
  const end = stat.points.at(-1)
  const rows = items.map((item) => ({ ev: evaluateForecast(item, closeByDate), ai: evaluateAi(item, closeByDate, sortedDates) }))
  const statRecord = trackRecord(rows.map((r) => r.ev))
  const aiRecord = aiTrackRecord(rows.map((r) => r.ai))

  // Head to head: only dates where both made a call and both have been scored.
  const pairs = rows.filter((r) => r.ev.complete && r.ev.errorPct !== null && r.ai?.complete && r.ai.errorPct !== null)
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
  const statPairErr = pairs.length ? avg(pairs.map((r) => r.ev.errorPct!)) : null
  const aiPairErr = pairs.length ? avg(pairs.map((r) => r.ai!.errorPct!)) : null
  const enough = pairs.length >= MIN_PAIRS && statPairErr !== null && aiPairErr !== null
  const winner = enough ? (aiPairErr! < statPairErr! ? "ai" : statPairErr! < aiPairErr! ? "stat" : null) : null

  const v = aiItem?.ai_verdict
  return (
    <div className="mb-6 space-y-3">
      <div className="grid gap-3 md:grid-cols-2">
        <Side
          title="Hitungan statistik"
          dotClass="bg-chart-1"
          caption={end ? <>Untuk {dateLabel(end.date)} (H+{end.h}). Dihitung murni dari pola harga.</> : "Belum ada prediksi."}
          price={end?.price ?? null}
          changePct={end?.change_pct ?? null}
          low={end?.low ?? null}
          high={end?.high ?? null}
          extra={
            signal && end ? (
              <CallLine
                label="Sinyal sistem"
                verdict={{ sinyal: signal.signal, keyakinan: signal.confidence, arah: directionOf(end.change_pct), jangka: end.h }}
              />
            ) : undefined
          }
          accuracy={statRecord}
          isBetter={winner === "stat"}
        />
        <Side
          title="Pendapat AI"
          dotClass="bg-chart-5"
          caption={
            aiItem && v?.target != null ? (
              <>
                Untuk {aiDate ? dateLabel(aiDate) : "–"} (H+{v.jangka}), dibuat dari penutupan {dateLabel(aiItem.trading_date)}. AI menimbang
                teknikal, hitungan statistik, dan rekam jejak.
                {end && aiDate && aiDate !== end.date && <> Tanggal tujuannya beda dengan hitungan statistik di sebelah.</>}
              </>
            ) : (
              <>
                Belum ada target harga dari AI untuk {symbol}. Tekan <span className="font-medium">Perbarui pendapat AI</span> di kartu
                Pendapat AI di atas.
              </>
            )
          }
          price={v?.target ?? null}
          changePct={aiItem && v?.target != null ? (v.target / aiItem.close - 1) * 100 : null}
          low={v?.low ?? null}
          high={v?.high ?? null}
          extra={v ? <CallLine label="Kesimpulan AI" verdict={v} /> : undefined}
          accuracy={{ ...aiRecord, evaluated: aiRecord.targetEvaluated || aiRecord.evaluated }}
          isBetter={winner === "ai"}
        />
      </div>
      <p className="text-sm text-muted-foreground">
        {enough ? (
          winner ? (
            <>
              Untuk {symbol}, <span className="font-medium text-foreground">{winner === "ai" ? "pendapat AI" : "hitungan statistik"}</span> lebih
              tepat sejauh ini: rata-rata meleset {num(winner === "ai" ? aiPairErr : statPairErr, 1)}%, dibanding{" "}
              {num(winner === "ai" ? statPairErr : aiPairErr, 1)}% (diadu di {pairs.length} tanggal yang sama).
            </>
          ) : (
            <>Untuk {symbol}, keduanya sama tepatnya sejauh ini ({pairs.length} tanggal).</>
          )
        ) : (
          <>
            Mana yang lebih tepat belum bisa diadu: perlu minimal {MIN_PAIRS} tanggal lama yang punya keduanya dan tanggal tujuannya sudah
            lewat (sekarang {pairs.length}).{" "}
            <Link to={`/backdate?symbol=${symbol}&tab=isi`} className="underline underline-offset-2 hover:text-foreground">
              Isi riwayat dengan pendapat AI
            </Link>{" "}
            untuk menambahnya.
          </>
        )}
      </p>
    </div>
  )
}
