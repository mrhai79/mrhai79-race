import { regimeOf, marketFeatures } from "./regime.js";
import { signal } from "./signal.js";
import { sizeAndStops } from "./risk.js";

export type Candle = { t: number; o: number; h: number; l: number; c: number; v: number };
export type Snapshot = { asset: string; interval: string; candles: Candle[]; funding?: number; openInterest?: number };
export type Decision = { action: "long" | "short" | "flat"; size: number; stop: number | null; take: number | null; reason: string; entryOnly?: boolean; retireLegacy?: boolean; exit?: boolean; exitSide?: "long" | "short" };

export function parseSnapshot(text: string): Snapshot {
  const start = text.indexOf("{");
  const s = JSON.parse(start >= 0 ? text.slice(start) : text) as Partial<Snapshot> & { closes?: number[] };
  const candles = s.candles ?? (s.closes ?? []).map((c, i) => ({ t: i, o: c, h: c, l: c, c, v: 0 }));
  return { asset: String(s.asset ?? "BTC"), interval: String(s.interval ?? "4h"), candles, funding: s.funding, openInterest: s.openInterest };
}

export async function decide(snap: Snapshot): Promise<Decision> {
  const flat = (reason: string, exit = false): Decision => ({ action: "flat", size: 0, stop: null, take: null, reason, exit });
  if (snap.interval !== "4h") return flat("Strategy requires 4-hour candles.");
  if (snap.candles.length < 55) return flat("Not enough closed 4-hour candles (need 55).");
  const valid = snap.candles.every(c => [c.t, c.o, c.h, c.l, c.c, c.v].every(Number.isFinite) && c.o > 0 && c.h > 0 && c.l > 0 && c.c > 0 && c.h >= Math.max(c.o, c.c) && c.l <= Math.min(c.o, c.c) && c.v >= 0);
  if (!valid || snap.candles.some((c, i) => i > 0 && c.t <= snap.candles[i - 1].t)) return flat("Invalid candle data; staying flat.");
  const regime = regimeOf(snap);
  const sig = signal(snap, regime);
  const f = marketFeatures(snap);
  const adverseSide = f && (snap.asset === "BTC" || snap.asset === "ETH") && f.efficiency >= 0.45 && Math.abs(f.impulse) >= 2.5 ? (f.impulse > 0 ? "short" : "long") : undefined;
  if (sig.bias === "flat") {
    if (!f || regime === "unknown") return flat(sig.reason);
    if (f.atrPct >= 0.035) return flat("Extreme true range: exit existing exposure.", true);
    // Only exit a held position whose direction is contradicted by efficient
    // adverse travel; modest or noisy movement does not force a rebalance.
    if (adverseSide) {
      return { ...flat(sig.reason + " | adverse path exit: " + adverseSide), exitSide: adverseSide, retireLegacy: true };
    }
    // Old sub-minimum targets are not carried indefinitely without confirmation.
    return { ...flat(sig.reason + " | legacy target review"), retireLegacy: true };
  }
  const risk = sizeAndStops(snap, sig, regime);
  if (risk.size <= 0) return flat("Risk filter blocked this entry.", true);
  return { action: sig.bias, ...risk, entryOnly: sig.entryOnly, exitSide: sig.entryOnly ? adverseSide : undefined, reason: sig.reason + " | regime=" + regime + " | strength=" + sig.strength.toFixed(2) };
}


// null means no action (missing/invalid data); zero is an intentional exit.
export function targetForDecision(decision: Decision, held = 0): number | null {
  const adverse = (decision.exitSide === "long" && held > 0) || (decision.exitSide === "short" && held < 0);
  const legacy = Math.abs(held) > 0 && Math.abs(held) < 0.10;
  if (decision.action === "flat") return decision.exit || adverse || (decision.retireLegacy && legacy) ? 0 : null;
  if (decision.entryOnly && Math.abs(held) >= 0.10 && ((decision.action === "long" && held > 0) || (decision.action === "short" && held < 0))) return adverse ? 0 : null;
  if (!(decision.size > 0) || !Number.isFinite(decision.size)) return null;
  return Math.round(Math.min(1, decision.size) * (decision.action === "long" ? 100 : -100)) / 100;
}
