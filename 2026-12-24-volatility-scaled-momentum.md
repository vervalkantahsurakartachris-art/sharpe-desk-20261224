# Change: volatility-scaled cross-sectional momentum (2026-12-24)

Replaces the shared strategy in `strategy/index.js` with a deterministic,
risk-controlled momentum desk.

## What changed

- Signal: 24h vs 96h log-return momentum, z-scored across the eight symbols,
  gated by slow-trend agreement (same sign, or |z| > 1.5).
- Sizing: inverse 48h realised volatility per symbol; a volatility-spike
  brake halves a symbol when its current vol exceeds 2x its 96h median vol.
- Portfolio: gross exposure capped at 1.0, per-symbol weight capped at 0.35,
  ex-ante volatility targeted at ~12% annualised (scale clamped to [0.25, 1]).
- Turnover: targets exponentially smoothed (0.35 new / 0.65 previous);
  changes under 0.02 ignored. Warm-up flat for the first 48 bars.
- No look-ahead (closed bars only), no dates, no hardcoded symbol bets,
  no cross-path state, no randomness, no external data.

## What was tried and rejected (local synthetic paths only)

- Faster horizons (12h/48h, 24h vol window, 20% vol target): mean Sharpe
  −1.16 vs +0.07 for this version on the same 256 paths — rejected.
- Mean-reversion (flipped sign): mean Sharpe −0.82 — rejected.
- EWMA drift + top-3 concentration: better median (0.25) but worse mean
  (−0.47) — rejected.
- Signal-strength shrinkage of gross exposure: helped one seed set
  (mean +0.17) but badly hurt a held-out seed set (mean −0.79) — rejected
  as overfitting to one sample.

## Local verification

`node tools/backtest.mjs` — 256 synthetic regime-switching paths,
336 hourly bars, 5 bps fee + 3 bps slippage/impact per unit turnover.
See README.md for the full honest numbers, including the held-out seed set
where this strategy's mean Sharpe is negative. These are local smoke-test
numbers only; the desk regenerates 256 fresh paths per PR and judges with
a paired test against the current head.
