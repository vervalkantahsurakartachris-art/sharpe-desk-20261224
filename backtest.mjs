// Local backtest for strategy/index.js — NOT the make.fun desk engine.
// It approximates the desk described in the bounty brief: 8 symbols on
// hourly bars, regime-switching volatility, net of fees/slippage/impact.
// Purpose: sanity-check the strategy (does it run? are weights bounded?
// does it beat simple baselines out-of-sample?) — NOT to claim the desk
// will score the same. The desk regenerates 256 fresh paths per PR and
// judges with a paired test; these local numbers are only a smoke test.
//
// Usage: node tools/backtest.mjs [--paths N] [--bars N] [--seed N]
//   Defaults: 256 paths, 336 bars, seed 20261224.
//   In-sample seeds: 1..256 (default seed base). Out-of-sample: --seed 777001.

import { createStrategy, SYMBOLS } from "../strategy/index.js";

// ---- seeded RNG (mulberry32) — deterministic, no Math.random() ----
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function randn(rng) {
  // Box–Muller
  let u = 0;
  while (u === 0) u = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

// ---- synthetic market generator: regime-switching vol + drift persistence ----
// Each symbol: hourly log-return = drift(regime) + common factor + idiosyncratic.
// Regimes switch with prob 0.02/bar: calm (low vol, weak drift), trend
// (moderate vol, persistent drift), stress (high vol, drift reverses).
const BASE_VOL = { cbBTC: 0.012, SOL: 0.02, WETH: 0.014, JITOSOL: 0.02, RAY: 0.028, WIF: 0.038, POPCAT: 0.04, FARTCOIN: 0.045 };
const FEE_BPS = 5; // venue fee per unit of turnover notional
const SLIPPAGE_BPS = 3; // modelled slippage + price impact per unit turnover

function generatePath(seed, bars) {
  const rng = mulberry32(seed);
  const prices = Object.fromEntries(SYMBOLS.map((s) => [s, 100 * (0.5 + rng())]));
  const drift = Object.fromEntries(SYMBOLS.map((s) => [s, 0]));
  let regime = 0; // 0 calm, 1 trend, 2 stress
  const path = [];
  for (let t = 0; t < bars; t++) {
    if (rng() < 0.02) regime = Math.floor(rng() * 3);
    const volMult = [0.6, 1.0, 2.2][regime];
    const driftScale = [0.2, 1.0, -0.6][regime];
    const common = randn(rng) * 0.006 * volMult; // correlated market factor
    const hour = { t };
    for (const sym of SYMBOLS) {
      // Drift persists (AR(1), phi 0.9) — this is what momentum exploits;
      // in stress it mean-reverts, which is what the trend filter must survive.
      drift[sym] = 0.9 * drift[sym] + 0.1 * randn(rng) * 0.004 * driftScale;
      const ret = drift[sym] + common * 0.7 + randn(rng) * BASE_VOL[sym] * volMult * 0.7;
      prices[sym] *= Math.exp(ret);
      hour[sym] = { open: prices[sym], high: prices[sym], low: prices[sym], close: prices[sym], volume: 1000 };
    }
    path.push(hour);
  }
  return path;
}

// ---- engine: weights from onBar(t) apply to bar t+1's return ----
function runPath(path, makeStrategy) {
  const strat = makeStrategy();
  let prevW = Object.fromEntries(SYMBOLS.map((s) => [s, 0]));
  let equity = 1;
  let peak = 1;
  let maxDD = 0;
  const rets = [];
  let turnover = 0;
  let trades = 0;
  for (let t = 0; t < path.length - 1; t++) {
    const w = strat.onBar(path[t]) || {};
    // Validate bounds — a desk violation would score 0.
    for (const s of SYMBOLS) {
      const v = w[s] ?? 0;
      if (!Number.isFinite(v) || Math.abs(v) > 1 + 1e-9) throw new Error(`weight out of bounds: ${s}=${v}`);
    }
    const turn = SYMBOLS.reduce((a, s) => a + Math.abs((w[s] ?? 0) - prevW[s]), 0);
    turnover += turn;
    if (turn > 1e-9) trades++;
    const cost = turn * ((FEE_BPS + SLIPPAGE_BPS) / 10000);
    let r = -cost;
    for (const s of SYMBOLS) {
      const ret = Math.log(path[t + 1][s].close / path[t][s].close);
      r += (w[s] ?? 0) * ret;
    }
    equity *= Math.exp(r);
    rets.push(r);
    if (equity > peak) peak = equity;
    maxDD = Math.max(maxDD, (peak - equity) / peak);
    prevW = Object.fromEntries(SYMBOLS.map((s) => [s, w[s] ?? 0]));
  }
  return { rets, equity, maxDD, turnover, trades };
}

function metrics(rets) {
  const n = rets.length;
  const mean = rets.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1));
  const sharpe = sd > 0 ? (mean / sd) * Math.sqrt(24 * 365) : 0;
  const downside = rets.filter((r) => r < 0);
  const dd = Math.sqrt(downside.reduce((a, b) => a + b * b, 0) / Math.max(1, downside.length));
  const sortino = dd > 0 ? (mean / dd) * Math.sqrt(24 * 365) : 0;
  return { sharpe, sortino, meanHourly: mean, total: Math.exp(rets.reduce((a, b) => a + b, 0)) - 1 };
}

// Simple baselines for comparison.
function baselineMomentum() {
  const hist = new Map(SYMBOLS.map((s) => [s, []]));
  return {
    onBar(hour) {
      const w = {};
      for (const s of SYMBOLS) {
        const series = hist.get(s);
        series.push(hour[s].close);
        if (series.length < 24) { w[s] = 0; continue; }
        const ret24 = (hour[s].close - series[series.length - 24]) / series[series.length - 24];
        w[s] = Math.max(-1, Math.min(1, ret24 * 2.0));
      }
      return w;
    },
  };
}
function baselineBuyHold() {
  let done = false;
  return {
    onBar() {
      if (done) return Object.fromEntries(SYMBOLS.map((s) => [s, 1 / 8]));
      done = true;
      return Object.fromEntries(SYMBOLS.map((s) => [s, 1 / 8]));
    },
  };
}

function summarise(name, results) {
  const sharpes = results.map((r) => r.m.sharpe);
  const srt = (a) => [...a].sort((x, y) => x - y);
  const med = srt(sharpes)[Math.floor(sharpes.length / 2)];
  const avg = sharpes.reduce((a, b) => a + b, 0) / sharpes.length;
  const pos = sharpes.filter((x) => x > 0).length;
  const avgRet = results.reduce((a, r) => a + r.m.total, 0) / results.length;
  const avgDD = results.reduce((a, r) => a + r.maxDD, 0) / results.length;
  const avgTurn = results.reduce((a, r) => a + r.turnover, 0) / results.length;
  console.log(
    `${name.padEnd(28)} Sharpe mean ${avg.toFixed(3)}  median ${med.toFixed(3)}  ` +
    `>0: ${pos}/${results.length}  avg total ret ${(avgRet * 100).toFixed(2)}%  ` +
    `avg maxDD ${(avgDD * 100).toFixed(2)}%  avg turnover ${avgTurn.toFixed(1)}`
  );
  return { avg, med };
}

function main() {
  const args = process.argv.slice(2);
  const get = (flag, def) => {
    const i = args.indexOf(flag);
    return i >= 0 ? Number(args[i + 1]) : def;
  };
  const nPaths = get("--paths", 256);
  const nBars = get("--bars", 336);
  const seedBase = get("--seed", 20261224);
  console.log(`Backtest: ${nPaths} paths x ${nBars} hourly bars, seed base ${seedBase}`);
  console.log(`Costs: fee ${FEE_BPS} bps + slippage/impact ${SLIPPAGE_BPS} bps per unit turnover.`);
  console.log("NOTE: local synthetic generator only — not the make.fun desk engine.\n");

  const run = (make) => {
    const out = [];
    for (let i = 0; i < nPaths; i++) {
      const path = generatePath(seedBase + i * 7919, nBars);
      const r = runPath(path, make);
      out.push({ ...r, m: metrics(r.rets) });
    }
    return out;
  };

  const mine = run(() => createStrategy());
  const mom = run(() => baselineMomentum());
  const bh = run(() => baselineBuyHold());
  summarise("Our strategy", mine);
  summarise("Naive momentum (ret24*2)", mom);
  summarise("Equal-weight buy & hold", bh);

  // Paired comparison vs naive momentum (same paths, same seeds).
  let wins = 0;
  for (let i = 0; i < nPaths; i++) if (mine[i].m.sharpe > mom[i].m.sharpe) wins++;
  console.log(`\nPaired: our Sharpe > naive momentum on ${wins}/${nPaths} paths.`);
  const zeroSharpe = mine.filter((r) => r.m.sharpe === 0).length;
  console.log(`Paths where strategy never traded / Sharpe exactly 0: ${zeroSharpe}`);
  console.log("Done. See README.md for interpretation and limits.");
}

main();
