import type { Snapshot } from "./racer.js";
import type { Regime } from "./regime.js";

export type Signal = { bias: "long" | "short" | "flat"; strength: number; reason: string };

function ema(values: number[], period: number): number {
  if (values.length < period) return 0;
  const seed = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  const k = 2 / (period + 1);
  let value = seed;
  for (let i = period; i < values.length; i++) value = values[i] * k + value * (1 - k);
  return value;
}

// Wilder RSI is less jumpy than a simple average of the last 14 changes.
function rsi(values: number[], period = 14): number {
  if (values.length <= period) return 50;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const change = values[i] - values[i - 1];
    if (change > 0) gain += change;
    else loss -= change;
  }
  let avgGain = gain / period, avgLoss = loss / period;
  for (let i = period + 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(0, change)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(0, -change)) / period;
  }
  if (avgLoss === 0) return avgGain > 0 ? 100 : 50;
  if (avgGain === 0) return 0;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export function signal(snap: Snapshot, regime: Regime): Signal {
  const c = snap.candles;
  const flat = (reason: string): Signal => ({ bias: "flat", strength: 0, reason });
  if (c.length < 55) return flat("Need at least 55 closed 5m candles.");

  const closes = c.map(x => x.c);
  const price = closes[closes.length - 1], previous = closes[closes.length - 4];
  if (!(price > 0) || !(previous > 0)) return flat("Invalid price data.");

  const recent = closes.slice(-55);
  const e9 = ema(recent, 9), e21 = ema(recent, 21), e50 = ema(recent, 50);
  const momentum = (price - previous) / previous;
  const r = rsi(closes);
  const funding = snap.funding;
  const crowdedLong = Number.isFinite(funding) && (funding as number) > 0.0006;
  const crowdedShort = Number.isFinite(funding) && (funding as number) < -0.0006;

  if (regime === "trending") {
    const gap = Math.abs(e9 - e21) / price;
    const extension = Math.abs(price - e21) / price;
    if (extension > 0.0055) return flat("Trend extended; wait for a pullback.");
    const strength = Math.max(0.50, Math.min(0.86, 0.50 + gap * 25 + Math.abs(momentum) * 4));
    if (e9 > e21 && e21 > e50 && price > e9 && momentum > 0.00012 && r >= 50 && r <= 72 && !crowdedLong)
      return { bias: "long", strength, reason: "Trend LONG: EMA alignment, pullback location, momentum and RSI=" + r.toFixed(1) };
    if (e9 < e21 && e21 < e50 && price < e9 && momentum < -0.00012 && r >= 28 && r <= 50 && !crowdedShort)
      return { bias: "short", strength, reason: "Trend SHORT: EMA alignment, pullback location, momentum and RSI=" + r.toFixed(1) };
    return flat("Trend detected but entry confirmation is absent.");
  }

  if (regime === "ranging") {
    const sample = closes.slice(-20);
    const mean = sample.reduce((a, b) => a + b, 0) / sample.length;
    const variance = sample.reduce((a, b) => a + (b - mean) ** 2, 0) / sample.length;
    const sd = Math.sqrt(variance);
    if (!(sd > 0)) return flat("Range volatility too small.");
    const z = (price - mean) / sd;
    // Require price to turn back toward the range rather than fading a still-accelerating move.
    const turningUp = momentum > -0.00015;
    const turningDown = momentum < 0.00015;
    if (z <= -1.25 && r <= 42 && turningUp && !crowdedLong)
      return { bias: "long", strength: Math.min(0.72, 0.52 + Math.abs(z) * 0.06), reason: "Range LONG: lower-band stretch with momentum stabilizing, RSI=" + r.toFixed(1) };
    if (z >= 1.25 && r >= 58 && turningDown && !crowdedShort)
      return { bias: "short", strength: Math.min(0.72, 0.52 + Math.abs(z) * 0.06), reason: "Range SHORT: upper-band stretch with momentum stabilizing, RSI=" + r.toFixed(1) };
    return flat("Range market; waiting for a confirmed move back from an extreme.");
  }

  if (regime === "volatile") {
    const prior = c.slice(-13, -1);
    const high = Math.max(...prior.map(x => x.h)), low = Math.min(...prior.map(x => x.l));
    const recentVolume = c.slice(-3).reduce((sum, candle) => sum + candle.v, 0) / 3;
    const baseVolume = c.slice(-23, -3).reduce((sum, candle) => sum + candle.v, 0) / 20;
    const volumeConfirmed = baseVolume <= 0 || recentVolume >= baseVolume * 1.1;
    const breakoutUp = price > high && momentum > 0.0010 && r >= 55 && r <= 79 && volumeConfirmed && !crowdedLong;
    const breakoutDown = price < low && momentum < -0.0010 && r >= 21 && r <= 45 && volumeConfirmed && !crowdedShort;
    if (breakoutUp) return { bias: "long", strength: 0.58, reason: "Volatility breakout LONG with momentum and volume confirmation." };
    if (breakoutDown) return { bias: "short", strength: 0.58, reason: "Volatility breakout SHORT with momentum and volume confirmation." };
    return flat("Volatile market; waiting for confirmed breakout.");
  }

  return flat("Market regime unknown; no entry.");
}
