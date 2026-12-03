export interface TechnicalPoint {
  date: string
  close: number
  volume: number
  ma20: number | null
  ma50: number | null
  ma200: number | null
  bollingerUpper: number | null
  bollingerMiddle: number | null
  bollingerLower: number | null
  macd: number | null
  signal: number | null
  histogram: number | null
  rsi: number | null
}

/** Calculate the same daily indicators for every historical chart. */
export function calculateTechnicalIndicators(input: { date: string; close: number; volume: number }[]): TechnicalPoint[] {
  const closes = input.map((row) => row.close)
  const sma = (period: number) => closes.map((_, index) => index + 1 < period
    ? null
    : closes.slice(index + 1 - period, index + 1).reduce((sum, value) => sum + value, 0) / period)
  const ema = (period: number, values: (number | null)[]) => {
    const result: (number | null)[] = Array(values.length).fill(null)
    const first = values.findIndex((value) => value != null)
    if (first < 0) return result
    const seedEnd = first + period - 1
    if (seedEnd >= values.length || values.slice(first, seedEnd + 1).some((value) => value == null)) return result
    let previous = values.slice(first, seedEnd + 1).reduce<number>((sum, value) => sum + value!, 0) / period
    result[seedEnd] = previous
    const multiplier = 2 / (period + 1)
    for (let index = seedEnd + 1; index < values.length; index++) {
      if (values[index] == null) continue
      previous = (values[index]! - previous) * multiplier + previous
      result[index] = previous
    }
    return result
  }
  const ema12 = ema(12, closes)
  const ema26 = ema(26, closes)
  const macd = closes.map((_, index) => ema12[index] != null && ema26[index] != null ? ema12[index]! - ema26[index]! : null)
  const signal = ema(9, macd)
  let averageGain = 0
  let averageLoss = 0
  const rsi: (number | null)[] = Array(closes.length).fill(null)
  if (closes.length > 14) {
    for (let index = 1; index <= 14; index++) {
      const change = closes[index] - closes[index - 1]
      averageGain += Math.max(change, 0) / 14
      averageLoss += Math.max(-change, 0) / 14
    }
    rsi[14] = averageLoss === 0 ? 100 : 100 - 100 / (1 + averageGain / averageLoss)
    for (let index = 15; index < closes.length; index++) {
      const change = closes[index] - closes[index - 1]
      averageGain = (averageGain * 13 + Math.max(change, 0)) / 14
      averageLoss = (averageLoss * 13 + Math.max(-change, 0)) / 14
      rsi[index] = averageLoss === 0 ? 100 : 100 - 100 / (1 + averageGain / averageLoss)
    }
  }
  const ma20 = sma(20)
  const ma50 = sma(50)
  const ma200 = sma(200)
  const bollingerMiddle = sma(20)
  const bollingerUpper = closes.map((_, index) => index + 1 < 20
    ? null
    : (() => {
        const window = closes.slice(index + 1 - 20, index + 1)
        const mean = bollingerMiddle[index]!
        const deviation = Math.sqrt(window.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (window.length - 1))
        return mean + 2 * deviation
      })())
  const bollingerLower = closes.map((_, index) => {
    const upper = bollingerUpper[index]
    const middle = bollingerMiddle[index]
    return upper == null || middle == null ? null : middle - (upper - middle)
  })
  return input.map((row, index) => ({
    ...row,
    ma20: ma20[index], ma50: ma50[index], ma200: ma200[index],
    bollingerUpper: bollingerUpper[index], bollingerMiddle: bollingerMiddle[index], bollingerLower: bollingerLower[index],
    macd: macd[index], signal: signal[index],
    histogram: macd[index] != null && signal[index] != null ? macd[index]! - signal[index]! : null,
    rsi: rsi[index],
  }))
}
