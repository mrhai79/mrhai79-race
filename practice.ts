/* Current closed 4h market snapshot; no wallet or Arena orders. */
import { snapshot } from "./data.js";
import { decide, targetForDecision } from "./racer.js";

const snap = await snapshot(process.argv[2] ?? "BTC", "4h");
const decision = await decide(snap);
console.log(JSON.stringify({ source: "Hyperliquid", asset: snap.asset, interval: snap.interval,
  observedAt: new Date().toISOString(), lastCandle: new Date(snap.candles.at(-1)!.t).toISOString(),
  candles: snap.candles.length, funding: snap.funding, decision, target: targetForDecision(decision) }, null, 2));
