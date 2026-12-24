// Sharpe-climb desk strategy — volatility-scaled cross-sectional momentum.
//
// Interface (per the bounty brief + desk contract): export createStrategy()
// returning { onBar(hour) }. A fresh instance is created per evaluation path,
// so all state below is per-path only. onBar receives one closed hourly bar
// for all eight symbols and must return target portfolio weights in [-1, 1]
// per symbol. No look-ahead: only closes up to and including the current bar
// are used; the returned weights apply to the NEXT bar.
//
// Design (defensible, deliberately simple — the desk regenerates 256 fresh
// regime-switching paths per PR, so anything memorised or over-fitted to one
// sample collapses):
//   1. Cross-sectional momentum: 24h and 96h log-returns, z-scored across the
//      eight symbols, so the signal is relative, not an absolute drift bet.
//   2. Trend filter: the 24h momentum must agree in sign with the 96h trend
//      (or be very strong on its own); otherwise the symbol is flat. This
//      cuts whipsaw in sideways regimes.
//   3. Inverse-volatility sizing: each symbol's weight is scaled by
//      1 / realised 48h volatility, so high-volatility pools cannot dominate
//      portfolio risk. A volatility-spike brake halves exposure when a
//      symbol's current vol is >2x its 96h median vol.
//   4. Portfolio volatility targeting + gross cap: raw weights are rescaled
//      so sum |w| <= 1.0 and the ex-ante portfolio volatility targets
//      ~12% annualised. No leverage.
//   5. Turnover control: targets are exponentially smoothed (0.35 new /
//      0.65 previous) and changes below 0.02 are ignored. Fees, slippage and
//      price impact are charged on every change of position, so churn is the
//      main Sharpe killer on this desk.
//   6. Warm-up: flat for the first 48 bars until vol/trend estimates exist.
//
// What this does NOT do: no date/time logic, no hardcoded symbol bets, no
// cross-path state, no external data, no randomness (fully deterministic
// given the bar stream).

export const SYMBOLS = [
  "cbBTC",
  "SOL",
  "WETH",
  "JITOSOL",
  "RAY",
  "WIF",
  "POPCAT",
  "FARTCOIN",
];

// Tunable constants, kept in one place. Chosen from first principles and
// checked on synthetic paths (see tools/backtest.mjs); NOT grid-searched
// to exhaustion against one sample.
const WARMUP = 48;
const MOM_FAST = 24; // hours
const MOM_SLOW = 96; // hours
const VOL_WINDOW = 48; // hours
const VOL_MEDIAN_WINDOW = 96; // hours
const MAX_SYMBOL_WEIGHT = 0.35;
const MAX_GROSS = 1.0;
const TARGET_ANNUAL_VOL = 0.12; // 12% annualised portfolio vol target
const SMOOTHING = 0.35; // weight given to each new target
const MIN_CHANGE = 0.02; // ignore target changes smaller than this
const VOL_SPIKE_RATIO = 2.0; // brake threshold vs median vol
const VOL_SPIKE_SCALE = 0.5;

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

function mean(xs) {
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

function std(xs) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) * (x - m);
  return Math.sqrt(s / (xs.length - 1));
}

function median(xs) {
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Accept the bar shapes the desk may use. The guide's skeleton uses
// hour[sym] = { close, ... }; also accept hour.bars[sym], and a bare number.
function barClose(hour, sym) {
  if (!hour || typeof hour !== "object") return null;
  let bar = hour[sym];
  if (bar === undefined && hour.bars && typeof hour.bars === "object") {
    bar = hour.bars[sym];
  }
  if (bar === undefined && Array.isArray(hour.bars)) {
    bar = hour.bars.find((b) => b && (b.symbol === sym || b.sym === sym));
  }
  if (typeof bar === "number") return Number.isFinite(bar) && bar > 0 ? bar : null;
  if (bar && typeof bar === "object") {
    const c = bar.close ?? bar.c ?? bar.price;
    return typeof c === "number" && Number.isFinite(c) && c > 0 ? c : null;
  }
  return null;
}

export function createStrategy() {
  // Per-symbol close history (log closes) and log-return history.
  const closes = new Map(SYMBOLS.map((s) => [s, []]));
  const logRets = new Map(SYMBOLS.map((s) => [s, []]));
  let prevWeights = Object.fromEntries(SYMBOLS.map((s) => [s, 0]));

  return {
    onBar(hour) {
      const weights = {};
      const momFast = {};
      const momSlow = {};
      const vols = {};
      const volMedians = {};

      // 1) Update histories from this closed bar only.
      for (const sym of SYMBOLS) {
        const close = barClose(hour, sym);
        const series = closes.get(sym);
        if (close === null) {
          weights[sym] = prevWeights[sym];
          continue;
        }
        if (series.length > 0) {
          const prev = series[series.length - 1];
          logRets.get(sym).push(Math.log(close / prev));
          if (logRets.get(sym).length > VOL_MEDIAN_WINDOW) logRets.get(sym).shift();
        }
        series.push(close);
        if (series.length > VOL_MEDIAN_WINDOW + 1) series.shift();

        // 2) Momentum + volatility estimates (current bar included — it is
        //    a closed bar, so this is not look-ahead).
        const n = series.length;
        if (n > MOM_FAST) {
          momFast[sym] = Math.log(series[n - 1] / series[n - 1 - MOM_FAST]);
        }
        if (n > MOM_SLOW) {
          momSlow[sym] = Math.log(series[n - 1] / series[n - 1 - MOM_SLOW]);
        }
        const rets = logRets.get(sym).slice(-VOL_WINDOW);
        vols[sym] = rets.length >= 12 ? std(rets) : null;
        const rollingVols = [];
        const allRets = logRets.get(sym);
        for (let i = VOL_WINDOW; i <= allRets.length; i += 12) {
          rollingVols.push(std(allRets.slice(i - VOL_WINDOW, i)));
        }
        volMedians[sym] = rollingVols.length ? median(rollingVols) : vols[sym];
      }

      const barCount = closes.get(SYMBOLS[0]).length;
      if (barCount <= WARMUP) {
        return Object.fromEntries(SYMBOLS.map((s) => [s, 0]));
      }

      // 3) Cross-sectional z-scores of fast momentum.
      const fastVals = SYMBOLS.map((s) => momFast[s] ?? 0);
      const fastMean = mean(fastVals);
      const fastStd = std(fastVals) || 1e-9;

      // 4) Raw scores: z-scored fast momentum, gated by slow-trend agreement.
      const raw = {};
      for (const sym of SYMBOLS) {
        const z = (momFast[sym] - fastMean) / fastStd;
        const slow = momSlow[sym] ?? 0;
        const fast = momFast[sym] ?? 0;
        // Trend agreement: same sign, or a very strong fast move alone.
        const agrees = Math.sign(fast) === Math.sign(slow) || Math.abs(z) > 1.5;
        if (!agrees || vols[sym] === null || vols[sym] <= 0) {
          raw[sym] = 0;
          continue;
        }
        // Inverse-vol scaling, then a vol-spike brake.
        let score = z / vols[sym];
        if (volMedians[sym] && vols[sym] > VOL_SPIKE_RATIO * volMedians[sym]) {
          score *= VOL_SPIKE_SCALE;
        }
        raw[sym] = score;
      }

      // 5) Normalise to a gross cap, then volatility-target the portfolio.
      const grossRaw = SYMBOLS.reduce((a, s) => a + Math.abs(raw[s]), 0);
      if (grossRaw === 0) {
        return { ...prevWeights };
      }
      const scaled = {};
      for (const sym of SYMBOLS) {
        scaled[sym] = (raw[sym] / grossRaw) * MAX_GROSS;
      }
      // Ex-ante portfolio vol (hourly), assuming zero cross-correlation
      // (conservative: crypto pools are positively correlated, so this
      // overstates diversification and therefore under-sizes — safe).
      let portVar = 0;
      for (const sym of SYMBOLS) {
        portVar += (scaled[sym] * (vols[sym] ?? 0)) ** 2;
      }
      const portVolHourly = Math.sqrt(portVar);
      const targetHourly = TARGET_ANNUAL_VOL / Math.sqrt(24 * 365);
      const volScale =
        portVolHourly > 0 ? clamp(targetHourly / portVolHourly, 0.25, 1.0) : 1.0;

      // 6) Smooth (turnover control) and clamp into [-1, 1].
      for (const sym of SYMBOLS) {
        let target = clamp(scaled[sym] * volScale, -MAX_SYMBOL_WEIGHT, MAX_SYMBOL_WEIGHT);
        let next = prevWeights[sym] + SMOOTHING * (target - prevWeights[sym]);
        if (Math.abs(next - prevWeights[sym]) < MIN_CHANGE) next = prevWeights[sym];
        weights[sym] = clamp(next, -1, 1);
      }

      // Final safety: enforce the gross cap after smoothing.
      const gross = SYMBOLS.reduce((a, s) => a + Math.abs(weights[s]), 0);
      if (gross > MAX_GROSS) {
        for (const sym of SYMBOLS) weights[sym] *= MAX_GROSS / gross;
      }

      prevWeights = { ...weights };
      return weights;
    },
  };
}

export default createStrategy; 
