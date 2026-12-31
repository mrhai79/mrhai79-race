/*
 * 15-minute walk-forward replay using closed 5-minute candles.
 * Neutral/flat signals preserve the existing position, matching live behavior.
 * This is still an approximation: it does not model intrabar stop execution,
 * exchange fills, funding, liquidation, variable fees, or slippage.
 */
import { candles } from "./data.js";
import { decide } from "./racer.js";

const asset = process.argv[2] ?? "BTC";
const all = await candles(asset, "5m", 14);
if (all.length < 100) throw new Error("Not enough 5m history for " + asset + ": " + all.length);

const split = Math.floor(all.length * 0.7);
const testCandles = all.slice(split);
const feeRate = Number(process.env.BACKTEST_FEE_RATE ?? "0.0001");
if (!Number.isFinite(feeRate) || feeRate < 0 || feeRate > 0.01) {
  throw new Error("BACKTEST_FEE_RATE must be between 0 and 0.01.");
}

let equity = 1, peak = 1, worstDrawdown = 0, position = 0;
let activePeriods = 0, profitablePeriods = 0, rebalances = 0, neutralHolds = 0;

function recordDrawdown() {
  peak = Math.max(peak, equity);
  worstDrawdown = Math.max(worstDrawdown, (peak - equity) / peak);
}

for (let i = 60; i < testCandles.length - 4; i += 3) {
  const history = testCandles.slice(i - 60, i + 1);
  const decision = await decide({ asset, interval: "5m", candles: history });

  // Live semantics: flat means no fresh entry; preserve an existing target.
  const requestedPosition = decision.action === "long" ? decision.size :
    decision.action === "short" ? -decision.size : position;
  const nextPosition = Math.max(-0.12, Math.min(0.12, requestedPosition));

  const turnover = Math.abs(nextPosition - position);
  const entryPrice = testCandles[i + 1].o;
  const exitPrice = testCandles[i + 4].o;
  if (!(entryPrice > 0) || !(exitPrice > 0)) throw new Error("Invalid execution price in replay.");

  const priceChange = (exitPrice - entryPrice) / entryPrice;
  const netReturn = position === 0 && nextPosition === 0
    ? 0
    : nextPosition * priceChange - feeRate * turnover;
  equity *= Math.max(0, 1 + netReturn);

  if (turnover > 0) rebalances++;
  else if (decision.action === "flat" && position !== 0) neutralHolds++;
  if (nextPosition !== 0) {
    activePeriods++;
    if (netReturn > 0) profitablePeriods++;
  }
  position = nextPosition;
  recordDrawdown();
}

const last = testCandles[testCandles.length - 1];
if (position !== 0 && last.o > 0 && last.c > 0) {
  const finalReturn = position * ((last.c - last.o) / last.o) - feeRate * Math.abs(position);
  equity *= Math.max(0, 1 + finalReturn);
  recordDrawdown();
}

const winRate = activePeriods ? (profitablePeriods / activePeriods * 100).toFixed(1) : "0.0";
console.log(
  asset + " | test candles: " + testCandles.length +
  " | rebalances: " + rebalances +
  " | neutral holds: " + neutralHolds +
  " | active periods: " + activePeriods +
  " | profitable periods: " + winRate + "%" +
  " | assumed one-way fee: " + (feeRate * 100).toFixed(3) + "%" +
  " | return: " + ((equity - 1) * 100).toFixed(2) + "%" +
  " | max drawdown: " + (worstDrawdown * 100).toFixed(2) + "%"
);
