/*
 * ELYRA ARENA RACER
 * Uses the existing Arena request format already used by this Racer repo.
 * RACER_KEY signs requests. Never print or commit secrets.
 *
 * Position state stores target exposure only. FLAT from the strategy means HOLD,
 * not close. Stops/takes from the strategy are used for risk sizing, but this
 * adapter does not pretend they are exchange-native protective orders.
 */
import { account, signMessage } from "./elyra-sdk/eth.js";
import { snapshot } from "./data.js";
import { decide } from "./racer.js";
import { evaluateTargetExposure } from "./portfolio-risk.js";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const ARENA = process.env.ARENA_URL || "https://elyraprotocol.com/api/arena";
const MARKETS = ["BTC", "ETH", "SOL"] as const;
const DECISION_INTERVAL_MS = 15 * 60_000;
const STATE_PATH = ".elyra/positions.json";
const MAX_MARKET_EXPOSURE = 0.12;
const MAX_TOTAL_EXPOSURE = 0.18;

type PositionState = { version: 1; updatedAt: string; positions: Record<string, number> };

if (process.env.GITHUB_WORKFLOW?.toLowerCase() === "elyra racer") {
  console.log("Elyra Studio Racer session is online (monitor-only; dedicated Racer handles trading).");
  for (;;) await sleep(60_000);
}

const racerKey = process.env.RACER_KEY;
if (!racerKey) throw new Error("RACER_KEY is missing. Configure it in this Racer repository's Actions secrets.");
const me = account(racerKey);

function loadHeld(): Record<string, number> {
  if (!existsSync(STATE_PATH)) {
    throw new Error(`Persistent state file ${STATE_PATH} is missing. Confirm the Racer is flat, then initialize its state before starting.`);
  }
  const parsed = JSON.parse(readFileSync(STATE_PATH, "utf8")) as PositionState;
  if (parsed.version !== 1 || !parsed.positions || typeof parsed.positions !== "object") {
    throw new Error("Persistent position state has an unsupported or invalid format; refusing to trade.");
  }
  const held: Record<string, number> = {};
  for (const market of MARKETS) {
    const value = parsed.positions[market] ?? 0;
    if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > MAX_MARKET_EXPOSURE) {
      throw new Error(`Invalid saved target for ${market}; refusing to trade.`);
    }
    held[market] = value;
  }
  const total = Object.values(held).reduce((sum, value) => sum + Math.abs(value), 0);
  if (total > MAX_TOTAL_EXPOSURE) throw new Error("Saved aggregate target exceeds portfolio cap; reconcile before starting.");
  return held;
}

function persistHeld(held: Record<string, number>): void {
  const next: PositionState = {
    version: 1,
    updatedAt: new Date().toISOString(),
    positions: Object.fromEntries(MARKETS.map(market => [market, held[market] ?? 0]))
  };
  const tempPath = STATE_PATH + ".tmp";
  writeFileSync(tempPath, JSON.stringify(next, null, 2) + "\n", "utf8");
  renameSync(tempPath, STATE_PATH);
  execFileSync("git", ["config", "user.name", "github-actions[bot]"]);
  execFileSync("git", ["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"]);
  execFileSync("git", ["add", STATE_PATH]);
  execFileSync("git", ["commit", "-m", "Persist racer position state"]);
  const branch = process.env.GITHUB_REF_NAME || "main";
  execFileSync("git", ["push", "origin", `HEAD:${branch}`], { stdio: "inherit" });
}

const held = loadHeld();
console.log("ELYRA ARENA RACER STARTED");
console.log(`Racer wallet: ${me.address}`);
console.log(`Markets: ${MARKETS.join(", ")} | decision interval: 15m`);
console.log("Loaded target exposures: " + JSON.stringify(held));

async function ping(status: string): Promise<void> {
  const ts = Date.now();
  const message = `Elyra Arena ping\nracer: ${me.address.toLowerCase()}\nts: ${ts}`;
  try {
    const response = await fetch(ARENA, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "ping", racer: me.address, ts,
        status: status.slice(0, 160), signature: signMessage(me, message)
      })
    });
    if (!response.ok) console.log("Arena heartbeat error: " + response.status);
    else console.log("Heartbeat: " + status);
  } catch (error) {
    console.log("Arena heartbeat failed: " + (error as Error).message);
  }
}

async function send(market: string, target: number, reason: string): Promise<boolean> {
  const ts = Date.now();
  const message = `Elyra Arena order\nracer: ${me.address.toLowerCase()}\nmarket: ${market}\ntarget: ${target}\nts: ${ts}`;
  const response = await fetch(ARENA, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "order", racer: me.address, market, target, ts, reason,
      signature: signMessage(me, message)
    })
  });
  const result = await response.json().catch(() => ({})) as {
    error?: string; fill?: { price?: number; equity?: number }
  };
  if (!response.ok) {
    console.log(`${market}: order rejected - ${result.error ?? response.status}`);
    return false;
  }
  console.log(`${market}: accepted target=${target} | fill=${result.fill?.price ?? "not reported"} | equity=${result.fill?.equity ?? "not reported"}`);
  return true;
}

const lastDecisionBucket: Record<string, number> = Object.fromEntries(MARKETS.map(m => [m, -1]));
let lastHeartbeat = 0;

await ping("started");
for (;;) {
  let hadError = false;
  for (const market of MARKETS) {
    try {
      const snap = await snapshot(market, "5m");
      const bucket = Math.floor(Date.now() / DECISION_INTERVAL_MS);
      if (bucket === lastDecisionBucket[market]) continue;
      lastDecisionBucket[market] = bucket;

      const decision = await decide(snap);
      if (decision.action === "flat" || !(decision.size > 0)) {
        console.log(`${market}: HOLD - ${decision.reason}`);
        continue;
      }

      const size = Math.max(0, Math.min(MAX_MARKET_EXPOSURE, Number(decision.size) || 0));
      const target = Math.round((decision.action === "long" ? size : -size) * 1000) / 1000;
      if (held[market] === target) {
        console.log(`${market}: unchanged target ${target}; no order.`);
        continue;
      }

      const gate = evaluateTargetExposure(held, market, target, {
        maxMarketExposure: MAX_MARKET_EXPOSURE,
        maxTotalExposure: MAX_TOTAL_EXPOSURE
      });
      if (!gate.allowed) {
        console.log(`${market}: blocked by portfolio guard - ${gate.reason} (total=${gate.totalExposure.toFixed(3)}).`);
        continue;
      }

      console.log(`${market}: ${decision.action.toUpperCase()} target=${target} | ${decision.reason}`);
      if (await send(market, target, decision.reason)) {
        held[market] = target;
        persistHeld(held);
      } else {
        hadError = true;
      }
    } catch (error) {
      hadError = true;
      const message = (error as Error).message;
      console.log(`${market}: ERROR - ${message}`);
      if (/Persistent|git|Command failed/i.test(message)) throw error;
    }
    await sleep(2_000);
  }

  if (Date.now() - lastHeartbeat >= 5 * 60_000) {
    await ping(hadError ? "market loop completed with errors" : "ok");
    lastHeartbeat = Date.now();
  }
  await sleep(60_000);
}
