import { addTradingDays } from "@/components/common/forecast-horizon"
import type { BackdateForecast, ForecastPoint } from "@/lib/types"

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)
const pctTrue = (xs: (boolean | null)[]) => {
  const known = xs.filter((x): x is boolean => x !== null)
  return known.length ? (known.filter(Boolean).length / known.length) * 100 : null
}

/** How a saved forecast turned out against the real closes. */
export interface ForecastEvaluation {
  /** The last forecast point that already has a real close (null when none has happened yet). */
  point: ForecastPoint | null
  actual: number | null
  /** |predicted - actual| / actual, in %. */
  errorPct: number | null
  /** Did the price move the way the forecast leaned (up vs down from the start close)? null when it was flat. */
  directionHit: boolean | null
  inBand: boolean | null
  /** True when every forecast day has passed. */
  complete: boolean
}

export function evaluateForecast(item: BackdateForecast, closeByDate: Map<string, number>): ForecastEvaluation {
  const base = item.forecast.last_close
  const points = item.forecast.points
  let point: ForecastPoint | null = null
  for (const p of points) if (closeByDate.has(p.date)) point = p
  const complete = point !== null && point.h === points.at(-1)?.h
  if (!point) return { point: null, actual: null, errorPct: null, directionHit: null, inBand: null, complete: false }

  const actual = closeByDate.get(point.date)!
  const leaned = Math.sign(point.price - base)
  const moved = Math.sign(actual - base)
  return {
    point,
    actual,
    errorPct: (Math.abs(point.price - actual) / actual) * 100,
    directionHit: leaned === 0 || moved === 0 ? null : leaned === moved,
    inBand: actual >= point.low && actual <= point.high,
    complete,
  }
}

export interface ForecastTrackRecord {
  evaluated: number
  avgErrorPct: number | null
  directionHitPct: number | null
  inBandPct: number | null
}

/** Averages over the forecasts whose whole horizon has passed. */
export function trackRecord(evaluations: ForecastEvaluation[]): ForecastTrackRecord {
  const done = evaluations.filter((e) => e.complete)
  return {
    evaluated: done.length,
    avgErrorPct: mean(done.map((e) => e.errorPct!)),
    directionHitPct: pctTrue(done.map((e) => e.directionHit)),
    inBandPct: pctTrue(done.map((e) => e.inBand)),
  }
}

// ------------------------------------------------------------------ AI calls

/** Under this move (in %) the price counts as flat, the same as the backend. */
const FLAT_PCT = 0.5

export interface AiEvaluation {
  /** The close the AI aimed at; null until that trading day has happened. */
  actual: number | null
  directionHit: boolean | null
  /** |target - actual| / actual in %, when the AI gave a target. */
  errorPct: number | null
  inBand: boolean | null
  complete: boolean
}

/**
 * Date of the close the AI aimed at: `jangka` trading days after the analysis.
 * Uses the real trading days where they exist (so holidays are skipped), and
 * counts weekdays past the last known close.
 */
export function aiTargetDate(item: BackdateForecast, sortedDates: string[]): string | null {
  const v = item.ai_verdict
  if (!v) return null
  const i = sortedDates.indexOf(item.trading_date)
  if (i < 0) return addTradingDays(item.trading_date, v.jangka)
  const known = sortedDates[i + v.jangka]
  if (known) return known
  const last = sortedDates.length - 1
  return addTradingDays(sortedDates[last], v.jangka - (last - i))
}

/** How the AI's call turned out (null when this analysis had no AI verdict). */
export function evaluateAi(item: BackdateForecast, closeByDate: Map<string, number>, sortedDates: string[]): AiEvaluation | null {
  const v = item.ai_verdict
  if (!v) return null
  const date = aiTargetDate(item, sortedDates)
  const actual = date ? (closeByDate.get(date) ?? null) : null
  if (actual === null) return { actual: null, directionHit: null, errorPct: null, inBand: null, complete: false }
  const change = (actual / item.close - 1) * 100
  const moved = change > FLAT_PCT ? "NAIK" : change < -FLAT_PCT ? "TURUN" : "DATAR"
  return {
    actual,
    directionHit: moved === v.arah,
    errorPct: v.target != null ? (Math.abs(v.target - actual) / actual) * 100 : null,
    inBand: v.low != null && v.high != null ? actual >= v.low && actual <= v.high : null,
    complete: true,
  }
}

export interface AiTrackRecord {
  /** AI calls whose horizon has passed. */
  evaluated: number
  directionHitPct: number | null
  /** Of those, the ones that came with a target price. */
  targetEvaluated: number
  avgErrorPct: number | null
  inBandPct: number | null
}

export function aiTrackRecord(evaluations: (AiEvaluation | null)[]): AiTrackRecord {
  const done = evaluations.filter((e): e is AiEvaluation => !!e?.complete)
  const withTarget = done.filter((e) => e.errorPct !== null)
  return {
    evaluated: done.length,
    directionHitPct: pctTrue(done.map((e) => e.directionHit)),
    targetEvaluated: withTarget.length,
    avgErrorPct: mean(withTarget.map((e) => e.errorPct!)),
    inBandPct: pctTrue(withTarget.map((e) => e.inBand)),
  }
}
