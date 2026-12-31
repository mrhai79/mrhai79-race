/**
 * Pure shared portfolio risk gate. Inputs must come from verified live account
 * data; intended order targets and local cached position files are not evidence
 * of current exposure.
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
const finitePositive = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0;
const blocked = (reason: string): PortfolioRiskResult => ({
  allowed: false, totalExposure: 0, dailyLossPct: 0, drawdownPct: 0,
  reason: "RISK DATA INVALID: " + reason
});
export function evaluatePortfolioRisk(
  input: PortfolioRiskInput,
  policy: PortfolioRiskPolicy
): PortfolioRiskResult {
  if (!input || typeof input !== "object") return blocked("input must be an object.");
  if (!policy || typeof policy !== "object") return blocked("policy must be an object.");
  if (!finitePositive(input.equity) || !finitePositive(input.peakEquity) ||
      !finitePositive(input.dayStartEquity)) {
    return blocked("equity, peakEquity and dayStartEquity must be finite positive values.");
  }
  if (input.peakEquity < input.equity) return blocked("peakEquity cannot be below current equity.");
  if (!Number.isInteger(input.consecutiveLosses) || input.consecutiveLosses < 0)
    return blocked("consecutiveLosses must be a non-negative integer.");
  if (!input.exposures || typeof input.exposures !== "object" ||
      Array.isArray(input.exposures) ||
      Object.entries(input.exposures).some(([k,v]) => !k || typeof v !== "number" || !Number.isFinite(v)))
    return blocked("exposures must be a map of market names to finite numeric weights.");
  const limits = [policy.maxMarketExposure, policy.maxTotalExposure,
    policy.maxDailyLossPct, policy.maxDrawdownPct];
  if (limits.some(v => typeof v !== "number" || !Number.isFinite(v) || v <= 0) || policy.maxMarketExposure > 1 || policy.maxTotalExposure > 3 ||
      !Number.isInteger(policy.maxConsecutiveLosses) || policy.maxConsecutiveLosses < 1)
    return blocked("risk policy thresholds are invalid.");
  const values = Object.values(input.exposures);
  const totalExposure = values.reduce((sum, v) => sum + Math.abs(v), 0);
  if (!Number.isFinite(totalExposure)) return blocked("total exposure overflowed numeric range.");
  const dailyLossPct = Math.max(0, (input.dayStartEquity - input.equity) / input.dayStartEquity);
  const drawdownPct = Math.max(0, (input.peakEquity - input.equity) / input.peakEquity);
  const result = (reason: string): PortfolioRiskResult =>
    ({ allowed: false, totalExposure, dailyLossPct, drawdownPct, reason });
  if (values.some(v => Math.abs(v) > policy.maxMarketExposure))
    return result("Per-market exposure cap exceeded.");
  if (totalExposure > policy.maxTotalExposure)
    return result("Total portfolio exposure cap exceeded.");
  if (dailyLossPct >= policy.maxDailyLossPct)
    return result("Daily loss circuit breaker triggered.");
  if (drawdownPct >= policy.maxDrawdownPct)
    return result("Peak-to-current drawdown circuit breaker triggered.");
  if (input.consecutiveLosses >= policy.maxConsecutiveLosses)
    return result("Consecutive-loss circuit breaker triggered.");
  return { allowed: true, totalExposure, dailyLossPct, drawdownPct, reason: "Portfolio risk checks passed." };
}


/** Gate a proposed target using per-Racer target exposures. These are cached
 * targets, not exchange-reconciled positions; use only as an additional cap. */
export function evaluateTargetExposure(
  current: Record<string, number>,
  market: string,
  proposedTarget: number,
  limits: { maxMarketExposure: number; maxTotalExposure: number }
): { allowed: boolean; totalExposure: number; reason: string } {
  if (!current || typeof current !== "object" || Array.isArray(current) ||
      !market || typeof proposedTarget !== "number" || !Number.isFinite(proposedTarget) ||
      !limits || !Number.isFinite(limits.maxMarketExposure) ||
      !Number.isFinite(limits.maxTotalExposure) ||
      limits.maxMarketExposure <= 0 || limits.maxMarketExposure > 1 ||
      limits.maxTotalExposure <= 0 || limits.maxTotalExposure > 3 ||
      Object.values(current).some(v => typeof v !== "number" || !Number.isFinite(v))) {
    return { allowed: false, totalExposure: 0, reason: "Invalid target exposure data or limits." };
  }
  if (Math.abs(proposedTarget) > limits.maxMarketExposure) {
    return { allowed: false, totalExposure: 0, reason: "Per-market target exposure cap exceeded." };
  }
  const totalExposure = Object.entries(current).reduce(
    (sum, [key, value]) => sum + Math.abs(key === market ? proposedTarget : value), 0
  );
  if (!Number.isFinite(totalExposure) || totalExposure > limits.maxTotalExposure) {
    return { allowed: false, totalExposure, reason: "Total target exposure cap exceeded." };
  }
  return { allowed: true, totalExposure, reason: "Target exposure checks passed." };
}
