import type { Snapshot } from "./racer.js";
import type { Signal } from "./signal.js";
import type { Regime } from "./regime.js";

function atr(candles: Snapshot["candles"], period = 20): number {
  if (candles.length < period + 1) return 0;
  let sum = 0;
  for (let i = candles.length - period; i < candles.length; i++) {
    const x = candles[i], p = candles[i - 1];
    sum += Math.max(x.h - x.l, Math.abs(x.h - p.c), Math.abs(x.l - p.c));
  }
  return sum / period;
}

const MIN_TARGET_SIZE = 0.1;
const MAX_TARGET_SIZE = 1.0;
// Risk budget remains 0.25% of equity at planned stop, before gaps/slippage.
const MAX_STOP_RISK_PER_TRADE = 0.0025;

export function sizeAndStops(
  snap: Snapshot, sig: Signal, regime: Regime
): { size: number; stop: number; take: number } {
  const c = snap.candles;
  if (c.length < 21 || regime === "unknown" || !["long", "short"].includes(sig.bias))
    return { size: 0, stop: 0, take: 0 };
  const price = c[c.length - 1].c, a = atr(c);
  if (!(price > 0) || !(a > 0) || !Number.isFinite(a) ||
      !Number.isFinite(sig.strength) || sig.strength < 0.5)
    return { size: 0, stop: 0, take: 0 };
  const atrPct = a / price;
  if (atrPct >= 0.012) return { size: 0, stop: 0, take: 0 };

  const direction = sig.bias === "long" ? 1 : -1;
  const stopMultiple = regime === "volatile" ? 1.25 : regime === "ranging" ? 1.35 : 1.6;
  const takeMultiple = regime === "ranging" ? 1.5 : 2.1;
  const stopDistance = a * stopMultiple;
  const stop = price - direction * stopDistance;
  const take = price + direction * a * takeMultiple;
  if (!(stop > 0) || !(take > 0) ||
      (direction > 0 && !(stop < price && take > price)) ||
      (direction < 0 && !(stop > price && take < price)))
    return { size: 0, stop: 0, take: 0 };

  const strengthFactor = Math.max(0.55, Math.min(1, (sig.strength - 0.45) / 0.35));
  const volatilityFactor = atrPct >= 0.008 ? 0.35 : atrPct >= 0.005 ? 0.55 : atrPct >= 0.003 ? 0.75 : 1;
  const regimeFactor = regime === "volatile" ? 0.40 : regime === "ranging" ? 0.60 : 1;
  const signalSize = (MIN_TARGET_SIZE + strengthFactor * (MAX_TARGET_SIZE - MIN_TARGET_SIZE))
    * volatilityFactor * regimeFactor;
  const riskLimitedSize = MAX_STOP_RISK_PER_TRADE / (stopDistance / price);

  // Never force the 0.1x floor if the stop-risk budget cannot support it.
  // In that case, skip the entry rather than silently opening a smaller trade.
  if (!Number.isFinite(riskLimitedSize) || riskLimitedSize < MIN_TARGET_SIZE)
    return { size: 0, stop: 0, take: 0 };

  const size = Math.max(MIN_TARGET_SIZE, Math.min(MAX_TARGET_SIZE, signalSize, riskLimitedSize));
  return { size: Math.round(size * 1000) / 1000, stop, take };
}
