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

const MAX_TARGET_SIZE = 0.12;
const MAX_STOP_RISK_PER_TRADE = 0.0025; // 0.25% of equity at the planned stop, before gaps/slippage.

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

  // Size is an exposure target (not coin quantity). The stop-risk budget is
  // a second independent cap; portfolio exposure is checked by the arena loop.
  const strengthFactor = Math.max(0.55, Math.min(1, (sig.strength - 0.45) / 0.35));
  const volatilityFactor = atrPct >= 0.008 ? 0.35 : atrPct >= 0.005 ? 0.55 : atrPct >= 0.003 ? 0.75 : 1;
  const regimeFactor = regime === "volatile" ? 0.40 : regime === "ranging" ? 0.60 : 1;
  const signalSize = (0.035 + strengthFactor * 0.085) * volatilityFactor * regimeFactor;
  const riskLimitedSize = MAX_STOP_RISK_PER_TRADE / (stopDistance / price);
  const size = Math.max(0, Math.min(MAX_TARGET_SIZE, signalSize, riskLimitedSize));
  return { size: Math.round(size * 1000) / 1000, stop, take };
}
