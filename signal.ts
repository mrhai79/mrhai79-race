import type { Snapshot } from "./racer.js";
import { marketFeatures, type Regime } from "./regime.js";

export type Signal = { bias: "long" | "short" | "flat"; strength: number; entryOnly?: boolean; reason: string };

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
  const f = marketFeatures(snap);
  const atr = f ? f.atrPct * price : 0;
  const last = c.at(-1)!;
  const prev = c.at(-2)!;
  const location = last.h > last.l ? (last.c-last.l)/(last.h-last.l) : 0.5;
  const funding = snap.funding;
  const crowdedLong = Number.isFinite(funding) && (funding as number) > 0.0006;
  const crowdedShort = Number.isFinite(funding) && (funding as number) < -0.0006;

  if (regime === "trending") {
    if (Math.abs(price - e21) / price > 0.018) return flat("4h trend extended; wait for pullback.");
    if (e9 > e21 && e21 > e50 && price > e9 && momentum > 0.002 && r >= 51 && r <= 72 && !crowdedLong)
      return { bias: "long", strength: strengthFor(gap), reason: "4h trend LONG: EMA alignment, 12h momentum and RSI=" + r.toFixed(1) };
    if (e9 < e21 && e21 < e50 && price < e9 && momentum < -0.002 && r >= 28 && r <= 49 && !crowdedShort)
      return { bias: "short", strength: strengthFor(gap), reason: "4h trend SHORT: EMA alignment, 12h momentum and RSI=" + r.toFixed(1) };
    // A slower pullback continuation does not need the same 12h acceleration
    // as the primary entry: a confirmed directional close near EMA21 suffices.
    const nearValue = atr > 0 && Math.abs(price-e21) <= 1.6*atr;
    if (nearValue && e9 > e21 && e21 > e50 && price > e21 &&
        price > prev.c && location >= 0.55 && r >= 45 && r <= 74 && !crowdedLong)
      return { bias:"long", strength:0.54, entryOnly:true, reason:"4h pullback continuation LONG: aligned trend and renewed close" };
    if (nearValue && e9 < e21 && e21 < e50 && price < e21 &&
        price < prev.c && location <= 0.45 && r >= 26 && r <= 55 && !crowdedShort)
      return { bias:"short", strength:0.54, entryOnly:true, reason:"4h pullback continuation SHORT: aligned trend and renewed close" };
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
    // Catch the recovery bar after a stretch, not just the extreme bar itself.
    const priorSample = closes.slice(-21,-1);
    const priorMean = priorSample.reduce((a,b)=>a+b,0)/priorSample.length;
    const priorSd = Math.sqrt(priorSample.reduce((a,b)=>a+(b-priorMean)**2,0)/priorSample.length);
    const priorZ = priorSd>0 ? (prev.c-priorMean)/priorSd : 0;
    if (priorZ <= -1.15 && z < -0.35 && z > priorZ && price > prev.c &&
        location >= 0.55 && r <= 50 && !crowdedLong)
      return {bias:"long",strength:0.52, entryOnly:true,reason:"4h range recovery LONG after lower-band stretch"};
    if (priorZ >= 1.15 && z > 0.35 && z < priorZ && price < prev.c &&
        location <= 0.45 && r >= 50 && !crowdedShort)
      return {bias:"short",strength:0.52, entryOnly:true,reason:"4h range recovery SHORT after upper-band stretch"};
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

