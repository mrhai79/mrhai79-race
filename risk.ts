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

// Team-style independent per-market target ceiling.
// 1.0x is a hard target cap, not a promise that every signal will use 1.0x.
const BASE_TARGET = 0.20;
const MAX_TARGET_SIZE = 1.0;

export function sizeAndStops(
  snap: Snapshot,
  sig: Signal,
  regime: Regime
): { size: number; stop: number; take: number } {
  const c = snap.candles;
  if (snap.interval !== "4h" || c.length < 21 || regime === "unknown") {
    return { size: 0, stop: 0, take: 0 };
  }

  const price = c[c.length - 1].c;
  const a = atr(c);
  if (!(price > 0) || !(a > 0) || !Number.isFinite(a)) {
    return { size: 0, stop: 0, take: 0 };
  }

  const atrPct = a / price;
  // Avoid opening new exposure in extreme volatility.
  if (atrPct >= 0.035) return { size: 0, stop: 0, take: 0 };

  const direction = sig.bias === "long" ? 1 : -1;
  const stopMultiple = regime === "volatile" ? 1.5 : regime === "ranging" ? 1.4 : 1.8;
  const takeMultiple = regime === "ranging" ? 1.7 : 2.2;
  const stop = price - direction * a * stopMultiple;
  const take = price + direction * a * takeMultiple;

  // Start at 0.10x for a valid signal, scale with signal strength,
  // then reduce size for volatility and non-trending regimes.
  const strength = Math.max(0, Math.min(1, sig.strength));
  const convictionFactor = 1 + strength * 1.5;
  const volatilityFactor =
    atrPct >= 0.025 ? 0.35 :
    atrPct >= 0.018 ? 0.55 :
    atrPct >= 0.012 ? 0.75 : 1;
  const regimeFactor =
    regime === "volatile" ? 0.40 :
    regime === "ranging" ? 0.60 : 1;

  const rawSize = BASE_TARGET * convictionFactor * volatilityFactor * regimeFactor;
  // A confirmed signal starts at 0.10x; stronger, cleaner setups scale upward.
  const size = Math.max(0.10, Math.min(MAX_TARGET_SIZE, rawSize));

  return { size: Math.round(size * 100) / 100, stop, take };
}
