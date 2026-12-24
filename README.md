# Sharpe-ratio climb desk — 24 Dec 2026 round

Submission build for the free make.fun bounty
**“Sharpe-ratio climb desk round: Thursday 24 December 2026”**
(https://make.fun/bounty/desk-sharpe-climb-20261224)
— $250 prize, 50 places, 1st $50.38, ends Thu 31 Dec 2026 19:00 (site time).
Entrant: Adi, make.fun **@adi-candra**.

**Build only. Nothing here was submitted, entered, paid for, or connected
to any wallet or account.** Submission must be done separately from Adi's
own logged-in phone (see “What Adi still has to do” below).

## What the bounty is (read from the bounty page, 24 Dec 2026)

- One shared trading strategy in the campaign repository's `strategy/`,
  improved one pull request at a time.
- Trades **eight symbols on hourly bars**, modelled on eight Solana pools:
  cbBTC, SOL, WETH, JITOSOL, RAY, WIF, POPCAT, FARTCOIN.
- Net of each venue's fee, modelled slippage, and price impact of a fixed
  reference trade on pool depth.
- Each PR is checked on **256 synthetic market paths generated fresh for
  it**; a second sandbox regenerates the same paths and judges with a
  **paired statistical test** whether the change raises the strategy's
  Sharpe ratio over the current head by more than the margin.
- First valid submission of each change takes its points, by class of gain.
  Most points in the 168-hour round share $250 over 50 places.
- Entry: one `DESK.json` holding exactly
  `{"schema": "makefun/desk-entry/v1", "campaign": "sharpe-climb"}`.
- Each submission is **one change to the strategy, in plain JavaScript,
  touching only `strategy/**/*.js` and `docs/changes/*.md`**; anything else
  scores nothing.
- Requires **Node.js 22.18 or later** (verified here: Node v24.22.1).
- Linking a GitHub account to the make.fun account is optional; credit
  counts without it.
- The `createStrategy()` / `onBar(hour)` contract and the `hour[sym]`
  bar shape are **not stated on the official bounty page** — they come
  from a third-party guide. `strategy/index.js` therefore accepts several
  bar shapes defensively (`hour[sym]`, `hour.bars[sym]`, bare numbers).

## The strategy (`strategy/index.js`)

Deterministic volatility-scaled cross-sectional momentum, no look-ahead
(closed bars only), no dates, no hardcoded symbol bets, no cross-path
state, no randomness, no external data:

1. **Momentum:** 24h vs 96h log-returns, z-scored across the eight symbols.
2. **Trend filter:** fast momentum must agree in sign with the 96h trend,
   or be very strong (|z| > 1.5) on its own.
3. **Inverse-vol sizing:** weight scaled by 1 / 48h realised volatility;
   a vol-spike brake halves a symbol when its vol exceeds 2x its 96h
   median vol.
4. **Risk limits:** gross exposure ≤ 1.0, per-symbol |weight| ≤ 0.35,
   ex-ante portfolio vol targeted at ~12% annualised (scale clamped
   [0.25, 1.0]). Flat for the first 48 bars (warm-up).
5. **Turnover control:** targets smoothed 0.35 new / 0.65 previous;
   changes under 0.02 ignored. All weights clamped to [-1, 1].

## How to run

```bash
cd ~/workspace/make-fun/sharpe-desk-20261224
node --version          # needs >= 22.18 (this machine: v24.22.1)
npm run check           # syntax-check strategy + backtest
npm run backtest        # 256 paths, seed set A
npm run backtest:oos    # 128 paths, held-out seed set B
# or directly: node tools/backtest.mjs --paths 256 --bars 336 --seed 20261224
```

No dependencies, no paid APIs, no keys, no network calls. Free only.

## Backtest results — honest numbers

Local harness (`tools/backtest.mjs`) only. It approximates the desk with
its own seeded regime-switching volatility generator (calm / trend /
stress regimes, correlated market factor, persistent drift), 336 hourly
bars per path, costs 5 bps fee + 3 bps slippage/impact per unit of
turnover. **This is NOT the make.fun desk engine and these numbers do
not predict the desk score.** The desk regenerates 256 fresh paths per PR.

### Seed set A — 256 paths (the set the design was checked on)

| Strategy | Sharpe mean | Sharpe median | Sharpe > 0 | Avg total return | Avg max drawdown | Avg turnover |
|---|---|---|---|---|---|---|
| **Our strategy** | **0.067** | **0.168** | **133/256** | 0.63% | 7.40% | 5.8 |
| Naive momentum (ret24×2) | −1.532 | −1.258 | 97/256 | 2.24% | 46.14% | 131.0 |
| Equal-weight buy & hold | 0.018 | −0.100 | 126/256 | 2.19% | 21.00% | 1.0 |

Paired (same paths): our Sharpe > naive momentum on **169/256** paths.
Paths where the strategy never traded / Sharpe exactly 0: **0**.

### Seed set B — 128 paths, held-out seeds (out-of-sample)

| Strategy | Sharpe mean | Sharpe median | Sharpe > 0 | Avg total return | Avg max drawdown | Avg turnover |
|---|---|---|---|---|---|---|
| **Our strategy** | **−0.841** | **−0.624** | **55/128** | −0.58% | 8.64% | 5.9 |
| Naive momentum (ret24×2) | −1.089 | −0.785 | 57/128 | 16.63% | 47.81% | 137.8 |
| Equal-weight buy & hold | −0.055 | −0.772 | 56/128 | 1.79% | 22.03% | 1.0 |

Paired: our Sharpe > naive momentum on **66/128** paths.

### What these numbers actually say

- **No reliable timing edge was demonstrated on my synthetic generator.**
  Mean Sharpe is +0.07 on seed set A and −0.84 on held-out seed set B.
  The generator's drift is weak relative to hourly noise, so momentum
  barely registers there. Do not claim this strategy will beat the desk's
  head — the desk's generator is different and unknown.
- **What it does demonstrate is risk/turnover control:** max drawdown
  ~7–9% vs 21–48% for the baselines, turnover ~6 vs ~131–138 for naive
  momentum, while staying in the game (traded on every path, 0 flat paths).
  That is the defensible part of this submission: it loses less to costs
  and volatility than an unscaled momentum desk.
- **Variants tried and rejected** (see `docs/changes/`): faster horizons
  (mean Sharpe −1.16), flipped mean-reversion (−0.82), EWMA + top-3
  concentration (mean −0.47), signal-strength shrinkage (helped seed A,
  +0.17, but hurt held-out seed B, −0.79 — rejected as overfitting).
  The shipped version is the plain, first-principles one, not the
  best-on-one-sample one.

## Files

- `DESK.json` — entry file naming the campaign (`sharpe-climb`).
- `strategy/index.js` — **the submission**: exports `createStrategy()`
  returning `{ onBar(hour) }`, weights in [-1, 1].
- `docs/changes/2026-12-24-volatility-scaled-momentum.md` — change note
  for the PR (the only other file a submission may touch).
- `tools/backtest.mjs` — local synthetic backtest + baselines (not part
  of the submission; do not include in the PR).
- `package.json`, `README.md`, `LICENSE` — local build scaffolding only;
  the entry itself may hold only `DESK.json`, a root licence, a README
  and make.fun's own `.makefun/` files.

## What Adi still has to do (on his own logged-in phone)

1. Open make.fun, go to the bounty page, and join the round — this sends
   `DESK.json` (one file naming the campaign). The CLI command in the
   brief is `makefun desk join`; do not run it from this machine, which
   is not logged in as Adi.
2. Push `strategy/index.js` + `docs/changes/2026-12-24-volatility-scaled-momentum.md`
   as **one pull request against the campaign repository** (or submit on
   the desk while the round is open). Only those two paths may change.
3. Before submitting, run the repository's own `tools/backtest.mjs` on
   the campaign repo's public sample paths — this folder's backtest is a
   local approximation, not the desk's check.
4. Optional: link a GitHub account to the make.fun profile so credited
   changes land under Adi's GitHub identity. Never share a GitHub
   password or token.
5. Do **not** connect a wallet to submit — payout is claimed later from
   the $250 USDC escrow to Adi's own wallet once the result is posted.
   No wallet was connected and nothing was paid from this build.
