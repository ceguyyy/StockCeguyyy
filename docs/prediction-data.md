# Data used by predictions

## Data handling

- Yahoo daily history is requested with adjusted OHLC and action data enabled.
  Pre-split volumes are converted to post-split share units before liquidity
  ratios are calculated, so a split is not treated as a sudden volume shock.
- Feature engineering includes turnover relative to its 20-session average,
  zero-volume frequency, and an Amihud-style illiquidity measure.
- When callers supply dated IHSG and sector-index series, features align each
  stock session to the latest reference observation on or before that date.
  Relative returns, rolling market beta/correlation, market regime, and sector
  relative strength are then calculated without forward-filling from the future.
- The statistical ensemble can add an optional beta-adjusted IHSG/sector trend
  candidate; its weight is learned only from the older walk-forward window and
  scored on the later holdout. Low or stale volume widens its forecast range.
- Sector features require historical sector-index observations. The pipeline
  does not substitute today's sector constituents for historical membership.
- Missing feature values are forward-filled only; they are never backfilled
  from future rows. Optional z-score normalization uses expanding statistics
  from prior sessions only.
- XGBoost validation purges training rows whose forward-label horizon overlaps
  the validation period. Old model artifacts with prior feature definitions are
  rejected and need to be retrained before inference.

## Fundamental and universe limits

The BEI screener endpoint provides a current snapshot and retrieval timestamp,
not a complete archive of when each fundamental value first became public.
Those current values are therefore excluded from historical backdate forecasts;
the analysis already uses price information only through its as-of date. To add
fundamentals safely, the source must provide filing/publication timestamps and
the app must preserve each point-in-time version.

The current per-symbol backdate forecast does not rank a historical cross-stock
universe, so it does not select only today's surviving index members. A future
cross-sectional BEI forecast or strategy backtest must first store historical
listing status and index membership by date; current listings alone are not a
safe historical universe.

## Reference data inputs

Predictor APIs accept optional `ihsg_df` and `sector_df` frames. Each frame needs
`date` and `close` columns and must contain observations with their original
availability dates. The feature pipeline uses as-of joins and ignores reference
observations later than the stock session being scored.
