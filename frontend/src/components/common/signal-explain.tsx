import { Info } from "lucide-react"

import { SignalBadge } from "@/components/common/market"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { num } from "@/lib/format"
import type { JudgmentParams, ProfileSummary, SignalScores, SignalType } from "@/lib/types"

/*
 * Replays scoring/signals.py SignalGenerator.generate_signal step by step, so the
 * tooltip shows the actual rule path from score to signal. Keep in sync with it.
 * The numbers come from the judgment profile the analysis was made with; when an
 * analysis has none recorded (older ones), the built-in "Seimbang" values apply.
 */
export const DEFAULT_PARAMS: Pick<JudgmentParams, "weights" | "thresholds" | "rules"> = {
  weights: { momentum: 40, trend: 35, volatility: 25 },
  thresholds: { strong_buy: 80, buy: 70, hold: 50 },
  rules: { score_swing: 10, momentum_strong: 70, momentum_weak: 30, rsi_overbought: 70, rsi_oversold: 30 },
}
type Params = Pick<JudgmentParams, "weights" | "thresholds" | "rules">

/** Weights as whole percentages of their sum (profiles may not add up to 100). */
export function weightPct(w: Params["weights"]) {
  const total = w.momentum + w.trend + w.volatility || 1
  const pct = (v: number) => Math.round((v / total) * 100)
  return { momentum: pct(w.momentum), trend: pct(w.trend), volatility: pct(w.volatility) }
}

interface Step {
  title: string
  detail: string
  from?: SignalType
  to?: SignalType
}

function baseSignal(score: number, t: Params["thresholds"]): SignalType {
  if (score >= t.strong_buy) return "STRONG_BUY"
  if (score >= t.buy) return "BUY"
  if (score >= t.hold) return "HOLD"
  return "SELL"
}

const label = (s: SignalType) => s.replace("_", " ")

export function explainSignal(
  scores: SignalScores,
  rsi: number | null,
  params: Params = DEFAULT_PARAMS,
): { steps: Step[]; result: SignalType } {
  const THRESHOLDS = params.thresholds
  const WEIGHTS = weightPct(params.weights)
  const { score_swing: SCORE_SWING, momentum_strong: MOMENTUM_STRONG, momentum_weak: MOMENTUM_WEAK } = params.rules
  const { rsi_overbought: RSI_OVERBOUGHT, rsi_oversold: RSI_OVERSOLD } = params.rules
  const steps: Step[] = []
  let signal = baseSignal(scores.composite, THRESHOLDS)
  steps.push({
    title: `Skor gabungan ${num(scores.composite, 1)} → ${label(signal)}`,
    detail:
      `Momentum ${num(scores.momentum, 0)}×${WEIGHTS.momentum}% + tren ${num(scores.trend, 0)}×${WEIGHTS.trend}% + ` +
      `volatilitas ${num(scores.volatility, 0)}×${WEIGHTS.volatility}%. ` +
      `Batas: ≥${THRESHOLDS.strong_buy} STRONG BUY, ≥${THRESHOLDS.buy} BUY, ≥${THRESHOLDS.hold} HOLD, di bawahnya SELL.`,
  })

  const before = scores.composite_month_before
  if (before !== null) {
    const change = scores.composite - before
    const delta = `${change >= 0 ? "+" : ""}${num(change, 1)}`
    if (change >= SCORE_SWING && (signal === "HOLD" || signal === "BUY")) {
      steps.push({ title: `Skor naik ${delta} dalam sebulan`, detail: `Naik ≥${SCORE_SWING} poin mendorong ke BUY.`, from: signal, to: "BUY" })
      signal = "BUY"
    } else if (change <= -SCORE_SWING && (signal === "HOLD" || signal === "SELL")) {
      steps.push({ title: `Skor turun ${delta} dalam sebulan`, detail: `Turun ≥${SCORE_SWING} poin mendorong ke SELL.`, from: signal, to: "SELL" })
      signal = "SELL"
    } else {
      steps.push({
        title: `Perubahan skor sebulan ${delta}`,
        detail: Math.abs(change) >= SCORE_SWING ? "Tidak mengubah sinyal ini." : `Di bawah ±${SCORE_SWING} poin, tidak mengubah sinyal.`,
      })
    }
  }

  if (scores.momentum >= MOMENTUM_STRONG && (signal === "BUY" || signal === "STRONG_BUY")) {
    steps.push({ title: `Momentum kuat (${num(scores.momentum, 0)})`, detail: "Menguatkan sinyal beli: keyakinan +10." })
  } else if (scores.momentum <= MOMENTUM_WEAK) {
    steps.push({ title: `Momentum lemah (${num(scores.momentum, 0)})`, detail: "Keyakinan −10." })
  }

  if (rsi !== null) {
    if (rsi >= RSI_OVERBOUGHT) {
      const demote = signal === "BUY"
      steps.push({
        title: `RSI ${num(rsi, 0)}: jenuh beli`,
        detail: demote ? "Harga sudah naik tajam; BUY ditahan jadi HOLD." : `RSI ≥${RSI_OVERBOUGHT} dicatat sebagai peringatan.`,
        ...(demote ? { from: signal, to: "HOLD" as SignalType } : {}),
      })
      if (demote) signal = "HOLD"
    } else if (rsi <= RSI_OVERSOLD) {
      const lift = signal === "SELL"
      steps.push({
        title: `RSI ${num(rsi, 0)}: jenuh jual`,
        detail: lift ? "Harga sudah turun tajam; SELL ditahan jadi HOLD." : `RSI ≤${RSI_OVERSOLD} dicatat sebagai peringatan.`,
        ...(lift ? { from: signal, to: "HOLD" as SignalType } : {}),
      })
      if (lift) signal = "HOLD"
    } else {
      steps.push({ title: `RSI ${num(rsi, 0)}: netral`, detail: `Di antara ${RSI_OVERSOLD} dan ${RSI_OVERBOUGHT}, tidak mengubah sinyal.` })
    }
  }

  return { steps, result: signal }
}

interface SignalWithReasonProps {
  signal: SignalType
  scores: SignalScores
  rsi: number | null
  size?: "sm" | "lg"
  /** Profile the signal was computed with; older analyses have none. */
  profile?: ProfileSummary | null
}

/** Signal badge with an ⓘ that explains, rule by rule, how the score became this signal. */
export function SignalWithReason({ signal, scores, rsi, size = "sm", profile }: SignalWithReasonProps) {
  const { steps } = explainSignal(scores, rsi, profile ?? DEFAULT_PARAMS)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`Kenapa ${label(signal)}?`}
        >
          <SignalBadge signal={signal} size={size} />
          <Info className="size-4 text-muted-foreground" aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="block max-w-sm p-3 text-left">
        <p className="text-sm font-semibold">Kenapa {label(signal)}?</p>
        <p className="mb-2 opacity-60">Profil penilaian: {profile?.name ?? "Seimbang (bawaan)"}</p>
        <ol className="space-y-2">
          {steps.map((step, i) => (
            <li key={i} className="grid grid-cols-[1.25rem_1fr] gap-1">
              <span className="num opacity-60">{i + 1}.</span>
              <div>
                <div className="font-medium">
                  {step.title}
                  {step.from && step.to && (
                    <span className="ml-1 opacity-80">({label(step.from)} → {label(step.to)})</span>
                  )}
                </div>
                <div className="opacity-70">{step.detail}</div>
              </div>
            </li>
          ))}
        </ol>
        <p className="mt-2 border-t border-background/20 pt-2 opacity-60">
          Hanya dari harga (tren, momentum, volatilitas, RSI). Bukan saran investasi.
        </p>
      </TooltipContent>
    </Tooltip>
  )
}
