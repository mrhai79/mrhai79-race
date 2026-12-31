/*
 * ELYRA ARENA RACER
 * Software-managed protective exits. Stops are polled, not exchange-native.
 * RACER_KEY signs Arena requests; never print or commit the key.
 */
import { account, signMessage } from "./elyra-sdk/eth.js";
import { candles, snapshot } from "./data.js";
import { decide } from "./racer.js";
import { evaluateTargetExposure } from "./portfolio-risk.js";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const ARENA = process.env.ARENA_URL || "https://elyraprotocol.com/api/arena";
const MARKETS = ["BTC", "ETH", "SOL"] as const;
const STATE_PATH = ".elyra/positions.json";
const POLL_MS = 60_000;
const DECISION_INTERVAL_MS = 15 * 60_000;
const MAX_TARGET_SIZE = 0.12;
const MAX_TOTAL_TARGET_EXPOSURE = 0.18;

type ManagedPosition = {
  target: number;
  entryPrice: number | null;
  stop: number | null;
  take: number | null;
  openedAt: string | null;
};
type PositionState = {
  version: 2;
  updatedAt: string;
  positions: Record<string, ManagedPosition>;
};
const emptyPosition = (): ManagedPosition => ({
  target: 0, entryPrice: null, stop: null, take: null, openedAt: null
});

if (process.env.GITHUB_WORKFLOW?.toLowerCase() === "elyra racer") {
  console.log("Elyra Studio Racer session is online (monitor-only; dedicated Racer handles trading).");
  for (;;) await sleep(60_000);
}

// RELEASE GATE: Arena's official public materials describe simulated capital,
// but the order/fill and live-position API contract is not documented in this
// repository or verified from an official API specification. Keep disabled.
// The monitor-only Studio runner above may start without wallet or trading access.
const ARENA_EXECUTION_CONTRACT_VERIFIED = false;
if (!ARENA_EXECUTION_CONTRACT_VERIFIED) {
  throw new Error("RACER NOT STARTED: Arena execution/fill and position-reconciliation contract is unverified. Do not add production secrets or launch this branch.");
}

const racerKey = process.env.RACER_KEY;
if (!racerKey) throw new Error("RACER_KEY is missing. Configure the Racer wallet secret.");
const me = account(racerKey);

function loadPositions(): Record<string, ManagedPosition> {
  if (!existsSync(STATE_PATH)) {
    throw new Error(`Persistent state file ${STATE_PATH} is missing; refusing to trade with unknown position state.`);
  }
  const parsed = JSON.parse(readFileSync(STATE_PATH, "utf8")) as {
    version?: number;
    positions?: Record<string, number | Partial<ManagedPosition>>;
  };
  if (!parsed.positions || typeof parsed.positions !== "object") {
    throw new Error("Persistent position state is invalid; refusing to trade.");
  }
  if (parsed.version !== 2) {
    const nonFlat = Object.entries(parsed.positions).filter(([, p]) =>
      typeof p === "number" && p !== 0
    );
    if (nonFlat.length) {
      throw new Error("Legacy non-flat position state has no verified entry/stop/take prices. Reconcile the live Arena exposure and initialize version 2 state before restarting.");
    }
  }
  const result: Record<string, ManagedPosition> = {};
  for (const market of MARKETS) {
    const raw = parsed.positions[market];
    if (parsed.version === 2) {
      if (!raw || typeof raw === "number") throw new Error(`Missing managed position for ${market}; refusing to trade.`);
      const p = raw as Partial<ManagedPosition>;
      if (typeof p.target !== "number" || !Number.isFinite(p.target) ||
          (p.entryPrice !== null && p.entryPrice !== undefined && !(Number.isFinite(p.entryPrice) && p.entryPrice > 0)) ||
          (p.stop !== null && p.stop !== undefined && !(Number.isFinite(p.stop) && p.stop > 0)) ||
          (p.take !== null && p.take !== undefined && !(Number.isFinite(p.take) && p.take > 0))) {
        throw new Error(`Invalid managed position for ${market}; refusing to trade.`);
      }
      if (p.target !== 0) {
        const validLevels = typeof p.entryPrice === "number" &&
          typeof p.stop === "number" && typeof p.take === "number" &&
          (p.target > 0 ? p.stop < p.entryPrice && p.take > p.entryPrice
                        : p.stop > p.entryPrice && p.take < p.entryPrice);
        if (!validLevels) throw new Error(`Non-flat ${market} position lacks valid directional entry/stop/take levels; refusing to trade.`);
      }
      result[market] = {
        target: p.target,
        entryPrice: p.entryPrice ?? null,
        stop: p.stop ?? null,
        take: p.take ?? null,
        openedAt: p.openedAt ?? null
      };
    } else {
      const n = typeof raw === "number" ? raw : 0;
      if (n !== 0) throw new Error(`Unprotected legacy exposure on ${market}; refusing to trade.`);
      result[market] = emptyPosition();
    }
  }
  return result;
}

function persistPositions(positions: Record<string, ManagedPosition>): void {
  const next: PositionState = {
    version: 2,
    updatedAt: new Date().toISOString(),
    positions: Object.fromEntries(MARKETS.map(market => [market, positions[market] ?? emptyPosition()]))
  };
  const tempPath = STATE_PATH + ".tmp";
  writeFileSync(tempPath, JSON.stringify(next, null, 2) + "\n", "utf8");
  renameSync(tempPath, STATE_PATH);
  execFileSync("git", ["config", "user.name", "github-actions[bot]"]);
  execFileSync("git", ["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"]);
  execFileSync("git", ["add", STATE_PATH]);
  execFileSync("git", ["commit", "-m", "Persist managed racer positions"]);
  const branch = process.env.GITHUB_REF_NAME || "main";
  execFileSync("git", ["push", "origin", `HEAD:${branch}`], { stdio: "inherit" });
}

const positions = loadPositions();

console.log("ELYRA ARENA RACER STARTED");
console.log(`Racer wallet: ${me.address}`);
console.log(`Markets: ${MARKETS.join(", ")} | protective poll: 1m | strategy: 15m`);
console.log("Loaded managed positions: " + JSON.stringify(positions));

async function ping(status: string) {
  const ts = Date.now();
  const message = `Elyra Arena ping\nracer: ${me.address.toLowerCase()}\nts: ${ts}`;
  try {
    const response = await fetch(ARENA, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "ping", racer: me.address, ts, status: status.slice(0, 160), signature: signMessage(me, message) })
    });
    if (!response.ok) console.log("Arena heartbeat error: " + response.status);
    else console.log("Heartbeat: " + status);
  } catch (error) { console.log("Arena heartbeat failed: " + (error as Error).message); }
}

// Defense in depth: startup gate above must be explicitly cleared only after
// the official execution and reconciliation contract has been verified.
async function send(market: string, target: number, reason: string): Promise<{ ok: boolean; fillPrice: number | null }> {
  if (!ARENA_EXECUTION_CONTRACT_VERIFIED) {
    throw new Error("LIVE ORDERS BLOCKED: Arena fill acknowledgement and live-position reconciliation are not verified. Do not enable trading.");
  }
  const ts = Date.now();
  const message = `Elyra Arena order\nracer: ${me.address.toLowerCase()}\nmarket: ${market}\ntarget: ${target}\nts: ${ts}`;
  const response = await fetch(ARENA, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "order", racer: me.address, market, target, ts, reason, signature: signMessage(me, message) })
  });
  const result = await response.json().catch(() => ({})) as { error?: string; fill?: { price?: number; equity?: number } };
  if (!response.ok) {
    console.log(`${market}: order rejected - ${result.error ?? response.status}`);
    return { ok: false, fillPrice: null };
  }
  const fillPrice = Number(result.fill?.price);
  console.log(`${market}: accepted target=${target} | fill=${Number.isFinite(fillPrice) && fillPrice > 0 ? fillPrice : "not reported"} | equity=${result.fill?.equity ?? "not reported"}`);
  return { ok: true, fillPrice: Number.isFinite(fillPrice) && fillPrice > 0 ? fillPrice : null };
}

function stopOrTakeHit(position: ManagedPosition, candle: { h: number; l: number }): string | null {
  if (position.target > 0) {
    if (position.stop !== null && candle.l <= position.stop) return "software stop-loss touched";
    if (position.take !== null && candle.h >= position.take) return "software take-profit touched";
  } else if (position.target < 0) {
    if (position.stop !== null && candle.h >= position.stop) return "software stop-loss touched";
    if (position.take !== null && candle.l <= position.take) return "software take-profit touched";
  }
  return null;
}

const lastDecisionBucket: Record<string, number> = Object.fromEntries(MARKETS.map(m => [m, -1]));
let lastHeartbeat = 0;
await ping("started");

for (;;) {
  let hadError = false;
  for (const market of MARKETS) {
    try {
      const [marketSnapshot, oneMinute] = await Promise.all([
        snapshot(market, "5m"),
        candles(market, "1m", 1)
      ]);
      const latest = oneMinute[oneMinute.length - 1];
      if (!latest || !(latest.c > 0)) throw new Error("No valid closed 1m candle for protective checks.");

      const held = positions[market];
      const exitReason = stopOrTakeHit(held, latest);
      if (exitReason) {
        console.log(`${market}: ${exitReason}; requesting FLAT.`);
        const result = await send(market, 0, exitReason);
        if (result.ok) {
          positions[market] = emptyPosition();
          persistPositions(positions);
        } else {
          hadError = true;
        }
        continue;
      }

      const bucket = Math.floor(Date.now() / DECISION_INTERVAL_MS);
      if (bucket === lastDecisionBucket[market]) continue;
      lastDecisionBucket[market] = bucket;

      const decision = await decide(marketSnapshot);
      if (decision.action === "flat" || !(decision.size > 0)) {
        console.log(`${market}: HOLD - ${decision.reason}`);
        continue;
      }
      const size = Math.max(0, Math.min(MAX_TARGET_SIZE, Number(decision.size) || 0));
      const target = Math.round((decision.action === "long" ? size : -size) * 100) / 100;
      if (held.target === target) {
        console.log(`${market}: unchanged target ${target}; keep original protective levels.`);
        continue;
      }

      // Cached targets are only an additional cap, never a substitute for
      // authoritative live-position/equity reconciliation.
      const exposureGate = evaluateTargetExposure(
        Object.fromEntries(MARKETS.map(m => [m, positions[m].target])),
        market,
        target,
        { maxMarketExposure: MAX_TARGET_SIZE, maxTotalExposure: MAX_TOTAL_TARGET_EXPOSURE }
      );
      if (!exposureGate.allowed) {
        console.log(`${market}: target blocked by portfolio exposure guard - ${exposureGate.reason} (aggregate=${exposureGate.totalExposure.toFixed(3)}).`);
        continue;
      }

      const result = await send(market, target, decision.reason);
      if (result.ok) {
        if (target === 0) {
          positions[market] = emptyPosition();
        } else {
          if (!result.fillPrice) {
            throw new Error(`${market}: order acknowledgement has no verified fill price; refusing to create managed position state.`);
          }
          positions[market] = {
            target,
            entryPrice: result.fillPrice,
            stop: decision.stop,
            take: decision.take,
            openedAt: new Date().toISOString()
          };
        }
        persistPositions(positions);
      } else {
        hadError = true;
      }
    } catch (error) {
      hadError = true;
      console.log(`${market}: ERROR - ${(error as Error).message}`);
      if (/Persistent|legacy|managed position|git|Command failed/i.test((error as Error).message)) throw error;
    }
    await sleep(2_000);
  }
  if (Date.now() - lastHeartbeat >= 5 * 60_000) {
    await ping(hadError ? "market loop completed with errors" : "ok");
    lastHeartbeat = Date.now();
  }
  await sleep(POLL_MS);
}
