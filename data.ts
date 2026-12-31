/*
 * Hyperliquid public market data. Closed candles only, with bounded retries,
 * strict validation, sorted/deduplicated timestamps and a short metadata cache.
 */
import type { Candle, Snapshot } from "./racer.js";

const INTERVAL_MS: Record<string, number> = {
  "1m": 60_000, "3m": 180_000, "5m": 300_000,
  "15m": 900_000, "1h": 3_600_000
};
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function postInfo<T>(body: unknown): Promise<T> {
  let last: Error = new Error("Hyperliquid request failed");
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch("https://api.hyperliquid.xyz/info", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(12_000)
      });
      if (!response.ok) throw new Error("Hyperliquid answered " + response.status);
      return await response.json() as T;
    } catch (error) {
      last = error as Error;
      if (attempt < 2) await sleep(400 * (attempt + 1));
    }
  }
  throw last;
}

export async function candles(asset: string, interval = "5m", days = 14): Promise<Candle[]> {
  const duration = INTERVAL_MS[interval];
  if (!duration) throw new Error("Unsupported candle interval: " + interval);
  if (!asset || !Number.isFinite(days) || days <= 0 || days > 30)
    throw new Error("Invalid candle request.");
  const endTime = Date.now();
  const startTime = endTime - days * 864e5;
  const rows = await postInfo<{ t: number; o: string; h: string; l: string; c: string; v: string }[]>({
    type: "candleSnapshot", req: { coin: asset, interval, startTime, endTime }
  });
  if (!Array.isArray(rows)) throw new Error("Malformed candle response.");
  const byTime = new Map<number, Candle>();
  for (const row of rows) {
    const candle = { t: Number(row.t), o: Number(row.o), h: Number(row.h),
      l: Number(row.l), c: Number(row.c), v: Number(row.v) };
    if (![candle.t, candle.o, candle.h, candle.l, candle.c, candle.v].every(Number.isFinite) ||
        candle.t <= 0 || candle.o <= 0 || candle.h <= 0 || candle.l <= 0 ||
        candle.c <= 0 || candle.v < 0 || candle.h < Math.max(candle.o, candle.c, candle.l) ||
        candle.l > Math.min(candle.o, candle.c, candle.h)) continue;
    if (candle.t + duration <= Date.now()) byTime.set(candle.t, candle);
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

let metaCache: { at: number; value: [ { universe: { name: string }[] }, { funding: string; openInterest: string }[] ] } | null = null;
async function meta(asset: string): Promise<{ funding: number; openInterest: number }> {
  if (!metaCache || Date.now() - metaCache.at > 30_000) {
    const value = await postInfo<[ { universe: { name: string }[] }, { funding: string; openInterest: string }[] ]>({ type: "metaAndAssetCtxs" });
    if (!Array.isArray(value) || !Array.isArray(value[0]?.universe) || !Array.isArray(value[1]))
      throw new Error("Malformed Hyperliquid asset metadata.");
    metaCache = { at: Date.now(), value };
  }
  const idx = metaCache.value[0].universe.findIndex(u => u.name === asset);
  const ctx = metaCache.value[1][idx];
  if (idx < 0 || !ctx) throw new Error("asset " + asset + " not found in meta response");
  const funding = Number(ctx.funding), openInterest = Number(ctx.openInterest);
  if (!Number.isFinite(funding) || !Number.isFinite(openInterest) || openInterest < 0)
    throw new Error("Invalid funding/open-interest data for " + asset);
  return { funding, openInterest };
}

export async function snapshot(asset: string, interval = "5m"): Promise<Snapshot> {
  const [candlesArr, context] = await Promise.all([
    candles(asset, interval, 14), meta(asset)
  ]);
  return { asset, interval, candles: candlesArr.slice(-120), ...context };
}
