import assert from "node:assert/strict";
import { evaluatePortfolioRisk } from "./portfolio-risk.js";

const policy = {
  maxMarketExposure: 0.12,
  maxTotalExposure: 0.18,
  maxDailyLossPct: 0.03,
  maxDrawdownPct: 0.08,
  maxConsecutiveLosses: 4
};
const base = {
  equity: 10_000,
  peakEquity: 10_000,
  dayStartEquity: 10_000,
  consecutiveLosses: 0,
  exposures: { BTC: 0.05, ETH: 0.05, SOL: 0 }
};

assert.equal(evaluatePortfolioRisk(base, policy).allowed, true);
assert.equal(evaluatePortfolioRisk({ ...base, exposures: { BTC: 0.12, ETH: 0.08 } }, policy).allowed, false);
assert.equal(evaluatePortfolioRisk({ ...base, equity: 9_690 }, policy).reason, "Daily loss circuit breaker triggered.");
assert.equal(evaluatePortfolioRisk(
  { ...base, equity: 9_190 },
  { ...policy, maxDailyLossPct: 0.20 }
).reason, "Peak-to-current drawdown circuit breaker triggered.");
assert.equal(evaluatePortfolioRisk({ ...base, consecutiveLosses: 4 }, policy).reason, "Consecutive-loss circuit breaker triggered.");
assert.equal(evaluatePortfolioRisk({ ...base, equity: Number.NaN }, policy).allowed, false);
console.log("Portfolio risk tests passed.");
