/**
 * Shared, account-agnostic portfolio risk gate.
 *
 * This module is deliberately pure: callers must supply verified equity,
 * peak/day-start equity and live exposures from the exchange/Arena adapter.
 * Never substitute intended targets for confirmed positions.
 */
export type PortfolioRiskInput = {
  equity: number;
  peakEquity: number;
  dayStartEquity: number;
  consecutiveLosses: number;
  exposures: Record<string, number>;
};

export type PortfolioRiskPolicy = {
  maxMarketExposure: number;
  maxTotalExposure: number;
  maxDailyLossPct: number;
  maxDrawdownPct: number;
  maxConsecutiveLosses: number;
};

export type PortfolioRiskResult = {
  allowed: boolean;
  totalExposure: number;
  dailyLossPct: number;
  drawdownPct: number;
  reason: string;
};

function finitePositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

export function evaluatePortfolioRisk(
  input: PortfolioRiskInput,
  policy: PortfolioRiskPolicy
): PortfolioRiskResult {
  const invalid = (reason: string): PortfolioRiskResult => ({
    allowed: false, totalExposure: 0, dailyLossPct: 0, drawdownPct: 0,
    reason: "RISK DATA INVALID: " + reason
  });

  if (!finitePositive(input.equity) ||
      !finitePositive(input.peakEquity) ||
      !finitePositive(input.dayStartEquity)) {
    return invalid("equity, peakEquity and dayStartEquity must be finite positive values.");
  }
  if (!Number.isInteger(input.consecutiveLosses) || input.consecutiveLosses < 0) {
    return invalid("consecutiveLosses must be a non-negative integer.");
  }
  if (!input.exposures || typeof input.exposures !== "object" ||
      Object.values(input.exposures).some(v => !Number.isFinite(v))) {
    return invalid("every live exposure must be a finite number.");
  }

  const policyValues = [
    policy.maxMarketExposure, policy.maxTotalExposure,
    policy.maxDailyLossPct, policy.maxDrawdownPct
  ];
  if (policyValues.some(v => !Number.isFinite(v) || v <= 0 || v > 1) ||
      !Number.isInteger(policy.maxConsecutiveLosses) ||
      policy.maxConsecutiveLosses < 1) {
    return invalid("risk policy thresholds are invalid.");
  }

  const exposures = Object.values(input.exposures);
  const totalExposure = exposures.reduce((sum, value) => sum + Math.abs(value), 0);
  const dailyLossPct = Math.max(0, (input.dayStartEquity - input.equity) / input.dayStartEquity);
  const drawdownPct = Math.max(0, (input.peakEquity - input.equity) / input.peakEquity);

  if (exposures.some(v => Math.abs(v) > policy.maxMarketExposure)) {
    return { allowed: false, totalExposure, dailyLossPct, drawdownPct, reason: "Per-market exposure cap exceeded." };
  }
  if (totalExposure > policy.maxTotalExposure) {
    return { allowed: false, totalExposure, dailyLossPct, drawdownPct, reason: "Total portfolio exposure cap exceeded." };
  }
  if (dailyLossPct >= policy.maxDailyLossPct) {
    return { allowed: false, totalExposure, dailyLossPct, drawdownPct, reason: "Daily loss circuit breaker triggered." };
  }
  if (drawdownPct >= policy.maxDrawdownPct) {
    return { allowed: false, totalExposure, dailyLossPct, drawdownPct, reason: "Peak-to-current drawdown circuit breaker triggered." };
  }
  if (input.consecutiveLosses >= policy.maxConsecutiveLosses) {
    return { allowed: false, totalExposure, dailyLossPct, drawdownPct, reason: "Consecutive-loss circuit breaker triggered." };
  }

  return { allowed: true, totalExposure, dailyLossPct, drawdownPct, reason: "Portfolio risk checks passed." };
}
