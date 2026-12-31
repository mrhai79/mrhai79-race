import type { Snapshot } from "./racer.js";
import type { Regime } from "./regime.js";

export type Signal = { bias: "long" | "short" | "flat"; strength: number; reason: string };

function ema(values: number[], period: number): number {
  if (values.length < period) return 0;
  const k = 2 / (period + 1);
  let value = values[0];
  for (let i = 1; i < values.length; i++) value = values[i] * k + value * (1 - k);
  return value;
}

function rsi(values: number[], period = 14): number {
  if (values.length <= period) return 50;
  let up = 0, down = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    if (d > 0) up += d; else down -= d;
  }
  if (down === 0) return up > 0 ? 100 : 50;
  const rs = up / Math.max(down, Number.EPSILON);
  return 100 - 100 / (1 + rs);
}

export function signal(snap: Snapshot, regime: Regime): Signal {
  const c = snap.candles;
  const flat = (reason: string): Signal => ({ bias: "flat", strength: 0, reason });
  if (snap.interval !== "4h" || c.length < 55) return flat("Need 55 closed 4h candles.");
  const closes = c.map(x => x.c);
  const price = closes[closes.length - 1], previous = closes[closes.length - 4];
  if (!(price > 0) || !(previous > 0)) return flat("Invalid price data.");
  const recent = closes.slice(-55);
  const e9 = ema(recent, 9), e21 = ema(recent, 21), e50 = ema(recent, 50);
  const momentum = (price - previous) / previous;
  const gap = Math.abs(e9 - e21) / price;
  const strengthFor = (value: number) => Math.max(0.50, Math.min(0.86, 0.50 + value * 18 + Math.abs(momentum) * 8));
  const r = rsi(closes);
  const funding = snap.funding;
  const crowdedLong = Number.isFinite(funding) && (funding as number) > 0.0006;
  const crowdedShort = Number.isFinite(funding) && (funding as number) < -0.0006;

  if (regime === "trending") {
    if (Math.abs(price - e21) / price > 0.018) return flat("4h trend extended; wait for pullback.");
    if (e9 > e21 && e21 > e50 && price > e9 && momentum > 0.002 && r >= 51 && r <= 72 && !crowdedLong)
      return { bias: "long", strength: strengthFor(gap), reason: "4h trend LONG: EMA alignment, 12h momentum and RSI=" + r.toFixed(1) };
    if (e9 < e21 && e21 < e50 && price < e9 && momentum < -0.002 && r >= 28 && r <= 49 && !crowdedShort)
      return { bias: "short", strength: strengthFor(gap), reason: "4h trend SHORT: EMA alignment, 12h momentum and RSI=" + r.toFixed(1) };
    return flat("4h trend detected but entry confirmation is absent.");
  }

  if (regime === "ranging") {
    const sample = closes.slice(-20);
    const mean = sample.reduce((a, b) => a + b, 0) / sample.length;
    const variance = sample.reduce((a, b) => a + (b - mean) ** 2, 0) / sample.length;
    const sd = Math.sqrt(variance);
    if (!(sd > 0)) return flat("Range volatility too small.");
    const z = (price - mean) / sd;
    if (z <= -1.45 && r <= 38 && !crowdedLong)
      return { bias: "long", strength: Math.min(0.70, 0.52 + Math.abs(z) * 0.06), reason: "4h range reversal LONG: lower-band stretch, RSI=" + r.toFixed(1) };
    if (z >= 1.45 && r >= 62 && !crowdedShort)
      return { bias: "short", strength: Math.min(0.70, 0.52 + Math.abs(z) * 0.06), reason: "4h range reversal SHORT: upper-band stretch, RSI=" + r.toFixed(1) };
    return flat("4h range; waiting for price to reach an extreme.");
  }

  if (regime === "volatile") {
    const prior = c.slice(-13, -1);
    const high = Math.max(...prior.map(x => x.h)), low = Math.min(...prior.map(x => x.l));
    const breakoutUp = price > high && momentum > 0.006 && r >= 56 && r <= 78 && !crowdedLong;
    const breakoutDown = price < low && momentum < -0.006 && r >= 22 && r <= 44 && !crowdedShort;
    if (breakoutUp) return { bias: "long", strength: 0.56, reason: "4h volatility breakout LONG confirmed." };
    if (breakoutDown) return { bias: "short", strength: 0.56, reason: "4h volatility breakout SHORT confirmed." };
    return flat("4h volatile market; waiting for confirmed breakout.");
  }
  return flat("Market regime unknown; no entry.");
}
