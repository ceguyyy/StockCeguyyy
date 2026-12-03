/** Shapes returned by the StockAI API. Optional fields reflect real gaps in the data. */

export type SignalType = "STRONG_BUY" | "BUY" | "HOLD" | "SELL" | "STRONG_SELL"

// ---------- stocks ----------
export interface IndexStock {
  symbol: string
  name?: string
  index?: string
  logo_url?: string | null
  sector?: string | null
  industry?: string | null
  listing_date?: string | null
  indices?: string[]
  price?: number | null
  change?: number | null
  change_percent?: number | null
  volume?: number | null
}

export interface IndexStocksResponse {
  index: string
  count: number
  stocks: IndexStock[]
}

export interface StockInfo {
  symbol: string
  name: string
  sector?: string | null
  industry?: string | null
  market_cap?: number | null
  current_price?: number | null
  previous_close?: number | null
  open?: number | null
  day_high?: number | null
  day_low?: number | null
  volume?: number | null
  avg_volume?: number | null
  fifty_two_week_high?: number | null
  fifty_two_week_low?: number | null
  pe_ratio?: number | null
  pb_ratio?: number | null
  dividend_yield?: number | null
  eps?: number | null
  total_revenue?: number | null
  profit_margin?: number | null
  return_on_assets?: number | null
  return_on_equity?: number | null
  debt_to_equity?: number | null
  beta?: number | null
  website?: string | null
  description?: string | null
  is_idx30?: boolean
  is_lq45?: boolean
}

export interface PriceBar {
  date: string
  open: number
  high: number
  low: number
  close: number
  volume: number
}

export interface HistoryResponse {
  symbol: string
  period: string
  count: number
  history: PriceBar[]
}

// ---------- sentiment ----------
export interface SentimentArticle {
  title: string
  content?: string
  source?: string
  url?: string
  published_at?: string | null
  sentiment?: { label: string; sentiment_score: number } | null
}

export interface SentimentResponse {
  symbol: string
  article_count: number
  avg_sentiment_score?: number
  bullish_count?: number
  bearish_count?: number
  neutral_count?: number
  confidence?: number
  dominant_label?: string
  signal_strength?: string
  analyzed_at?: string
  articles?: SentimentArticle[]
  message?: string
}

// ---------- prediction ----------
export interface PredictionResponse {
  symbol: string
  prediction: {
    direction?: string
    confidence?: number
    confidence_level?: string
    probability?: number
    model_weights?: Record<string, number>
  } | null
  message?: string
  historical_accuracy: {
    total_predictions: number
    correct_predictions: number
    accuracy_rate: number
  } | null
}

// ---------- portfolio ----------
export interface Position {
  symbol: string
  name?: string
  shares: number
  avg_cost?: number
  current_price?: number | null
  cost_basis?: number
  market_value?: number | null
  unrealized_pnl?: number | null
  pnl_percent?: number
  is_profit?: boolean
  allocation_percent?: number
  error?: string
}

/** /api/portfolio — PnLCalculator.get_portfolio_summary(). */
export interface PortfolioResponse {
  summary: {
    position_count: number
    total_cost_basis: number
    total_market_value: number
    total_unrealized_pnl: number
    total_pnl_percent: number
    total_realized_pnl: number
    is_profit?: boolean
  }
  positions: Position[]
  winners_count: number
  losers_count: number
  errors?: string[] | null
}

/** /api/portfolio/positions — positions as entered. */
export interface StoredPosition {
  id: number
  symbol: string
  name: string
  shares: number
  avg_price: number
  cost_basis: number
  purchase_date: string | null
  notes: string | null
}

export interface PortfolioTransaction {
  id: number
  symbol: string
  type: "BUY" | "SELL"
  shares: number
  price: number
  total: number
  date: string
  notes: string | null
}

export interface SectorSlice {
  value: number
  percent: number
  stocks: string[]
}

export interface PortfolioAnalytics {
  overall_score: number
  health_status: string
  sector_allocation: { sectors: Record<string, SectorSlice>; diversification_score?: number; recommendations?: string[] }
  concentration: { concentration_score: number; risk_level: string; recommendations?: string[] }
  volatility: { portfolio_volatility: number; risk_level: string; error?: string }
  recommendations: string[]
  insights: string[] | string
}

// ---------- outlook (signal + forecast) ----------
export interface SignalScores {
  momentum: number
  trend: number
  volatility: number
  composite: number
  composite_month_before: number | null
}

export interface ForecastPoint {
  h: number
  date: string
  price: number
  low: number
  high: number
  change_pct: number
}

export interface Forecast {
  last_date: string
  last_close: number
  horizon: number
  drift_daily_pct: number
  vol_daily_pct: number
  band_level_pct: number
  points: ForecastPoint[]
  backtest: {
    samples: number
    mape_h1_pct: number | null
    mape_last_pct: number | null
    direction_hit_h1_pct: number | null
    direction_hit_last_pct: number | null
    band_coverage_pct: number | null
    /** True when history was too short to test on days the weights never saw. */
    in_sample?: boolean
  }
  method: string
  /** Ensemble members and their weights for this stock (newer forecasts only). */
  models?: { id: string; label: string; weight_pct: number; rmse_pct: number | null }[]
  band_scale?: number
}

/** The AI's own call, parsed from the last line of its reply. */
export interface AiVerdict {
  sinyal: SignalType
  keyakinan: number
  arah: "NAIK" | "TURUN" | "DATAR"
  jangka: number
  /** AI's own price for the close at the end of `jangka` (newer analyses only). */
  target?: number | null
  /** Range the AI expects to hold that close 80% of the time. */
  low?: number | null
  high?: number | null
}

export interface OutlookResponse {
  symbol: string
  signal: {
    signal: SignalType
    confidence: number
    reasons: string[]
    stop_loss: number | null
    target: number | null
    trading_date: string
    scores: SignalScores
    rsi_14: number | null
  }
  profile?: ProfileSummary | null
  forecast: Forecast
}

// ---------- backdate ----------
export interface Snapshot {
  close: number
  change_1d_pct: number | null
  returns_pct: Record<"1w" | "1m" | "3m" | "6m" | "1y", number | null>
  rsi_14: number | null
  macd: number | null
  macd_signal: number | null
  macd_hist: number | null
  sma_20: number | null
  sma_50: number | null
  sma_200: number | null
  bb_percent_b: number | null
  atr_14_pct: number | null
  volatility_3m_pct: number | null
  max_drawdown_6m_pct: number | null
  high_52w: number | null
  low_52w: number | null
  from_52w_high_pct: number | null
  volume: number
  volume_vs_20d: number | null
  bars_used: number
}

export interface Outcome {
  horizon: string
  trading_days: number
  date: string | null
  close: number | null
  return_pct: number | null
  signal_correct: boolean | null
}

export interface BackdateResult {
  symbol: string
  as_of_date: string
  trading_date: string
  snapshot: Snapshot
  scores: { momentum: number; trend: number; volatility: number; composite: number; composite_month_before: number | null }
  signal: SignalType
  signal_confidence: number
  signal_reasons: string[]
  stop_loss: number | null
  target: number | null
  outcomes: Outcome[]
  latest_date: string
  latest_close: number
  return_to_latest_pct: number
  max_gain_1m_pct: number | null
  max_drawdown_1m_pct: number | null
  notes: string[]
  until_date?: string | null
  profile?: ProfileSummary | null
  /** 7-day forecast made from prices up to the analysis date (newer analyses only). */
  forecast?: Forecast | null
  track_record?: Record<string, unknown> | null
  news?: { jumlah_artikel: number; skor_rata2: number | null; dominan: string | null } | null
  ai_verdict?: AiVerdict | null
}

export interface SavedBackdate {
  id: number
  symbol: string
  as_of_date: string
  trading_date: string
  close: number
  signal: SignalType
  ai_summary: string | null
  ai_model: string | null
  created_at: string
  result?: BackdateResult | null
  ai_error?: string | null
  return_to_latest_pct?: number | null
  ai_verdict?: AiVerdict | null
  /** What the AI got besides the technicals (history items only). */
  ai_inputs?: { forecast_days: number | null; track_record: number; news: number; breadth?: boolean } | null
}

export interface StoredPrices {
  symbol: string
  start_date: string
  end_date: string
  rows: number
}

// ---------- LLM settings ----------
export type Provider = "9router" | "gemini"

export interface LLMConfig {
  provider: Provider
  model: string
  ready: boolean
  ninerouter_base_url: string
  ninerouter_api_key_set: boolean
  ninerouter_api_key_hint: string
  google_api_key_set: boolean
  gemini_suggested_models: string[]
}

export interface RouterModel {
  id: string
  owned_by: string
  supports_tools: boolean | null
  context_window: number | null
}

export interface LLMTestResult {
  ok: boolean
  provider: string
  model: string
  error: string | null
}

// ---------- data source usage ----------
export interface UsageCounts {
  ok: number
  error: number
  rate_limited: number
  cache: number
}

export interface SourceUsage {
  source: string
  label: string
  last_hour: UsageCounts
  last_24h: UsageCounts
  total: UsageCounts
  success_pct_24h: number | null
  cache_pct_24h: number | null
  last_ok_at: string | null
  last_error: { at: string; message: string; rate_limited: boolean } | null
  status: "idle" | "ok" | "throttled" | "error"
}

export interface UsageResponse {
  started_at: string
  generated_at: string
  sources: SourceUsage[]
}

// ---------- sectors ----------
export interface SectorStock {
  symbol: string
  name: string
  indices: string[]
  logo_url?: string | null
  industry?: string | null
  listing_date?: string | null
  price: number | null
  change: number | null
  change_percent: number | null
  volume: number | null
  date: string | null
}

export interface Sector {
  sector: string
  label: string
  count: number
  avg_change_percent: number | null
  up: number
  down: number
  price_date: string | null
  stocks: SectorStock[]
}

export interface SectorsResponse {
  total: number
  priced: number
  prices_fetched_at: string | null
  sectors: Sector[]
}

// ---------- judgment profiles ----------
export type RiskAppetite = "rendah" | "sedang" | "tinggi"
export type Horizon = "harian" | "swing" | "menengah" | "panjang"

export interface JudgmentParams {
  weights: { momentum: number; trend: number; volatility: number }
  thresholds: { strong_buy: number; buy: number; hold: number }
  rules: { score_swing: number; momentum_strong: number; momentum_weak: number; rsi_overbought: number; rsi_oversold: number }
  risk: { stop_loss_pct: number; target_pct: number }
  ai: { risk_appetite: RiskAppetite; horizon: Horizon; instructions: string }
}

/** The profile as recorded with an analysis (no description/builtin). */
export interface ProfileSummary extends JudgmentParams {
  id: string
  name: string
}

export interface JudgmentProfile extends ProfileSummary {
  description: string
  builtin: boolean
  /** A built-in whose values were changed; deleting it resets them. */
  modified: boolean
}

export interface JudgmentProfiles {
  active_id: string
  profiles: JudgmentProfile[]
  options: { risk_appetites: RiskAppetite[]; horizons: Horizon[] }
}

// ---------- market index ----------
export interface IndexSnapshot {
  ticker: string
  price: number
  previous_close: number | null
  change: number | null
  change_percent: number | null
  open: number | null
  high: number | null
  low: number | null
  volume: number | null
  date: string
  period_change_percent: number | null
  history: { date: string; open?: number | null; high?: number | null; low?: number | null; close: number; volume?: number | null }[]
}

// ---------- backdate forecasts & batch ----------
export interface BackdateForecast {
  id: number
  ai_verdict?: AiVerdict | null
  as_of_date: string
  trading_date: string
  close: number
  signal: SignalType
  created_at: string
  forecast: { last_date: string; last_close: number; horizon: number; points: ForecastPoint[] }
}

export type BatchStep = "daily" | "weekly" | "monthly"

export interface BatchResult {
  symbol: string
  requested: number
  created: number
  created_ids: number[]
  skipped_existing: string[]
  failed: { date: string; error: string }[]
  ai_errors: number
}
