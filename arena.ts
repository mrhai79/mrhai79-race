/*
 * ELYRA ARENA RACER
 * Racer and Agent use separate wallets. RACER_KEY signs Arena requests.
 */
import { account, signMessage } from "./elyra-sdk/eth.js";
import { snapshot } from "./data.js";
import { decide } from "./racer.js";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const ARENA = process.env.ARENA_URL || "https://elyraprotocol.com/api/arena";
const MARKETS = ["BTC", "ETH", "SOL"] as const;
const TIMEFRAME = "4h";
const EVERY_MINUTES = 15;
const STATE_PATH = ".elyra/positions.json";

type PositionState = { version: 1; updatedAt: string; positions: Record<string, number> };

if (process.env.GITHUB_WORKFLOW?.toLowerCase() === "elyra racer") {
  console.log("Elyra Studio Racer session is online (monitor-only; dedicated Racer handles trading).");
  for (;;) await sleep(60_000);
}

const racerKey = process.env.RACER_KEY || process.env.AGENT_KEY;
if (!racerKey) throw new Error("RACER_KEY/AGENT_KEY is missing. Configure the Racer wallet secret.");
const me = account(racerKey);

function loadHeld(): Record<string, number> {
  if (!existsSync(STATE_PATH)) throw new Error(`Persistent state file ${STATE_PATH} is missing; refusing to trade with unknown position state.`);
  const parsed = JSON.parse(readFileSync(STATE_PATH, "utf8")) as PositionState;
  if (parsed.version !== 1 || !parsed.positions || typeof parsed.positions !== "object") throw new Error("Persistent position state has an unsupported or invalid format; refusing to trade.");
  const held: Record<string, number> = {};
  for (const market of MARKETS) {
    const value = parsed.positions[market] ?? 0;
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Invalid saved position for ${market}; refusing to trade.`);
    held[market] = value;
  }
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

  // Avoid an empty commit when the state did not change.
  const staged = execFileSync("git", ["diff", "--cached", "--quiet"], { stdio: "ignore" });
  void staged;
  try {
    execFileSync("git", ["commit", "-m", "Persist racer position state"]);
  } catch (error) {
    // A clean index means another step already committed the same state.
    const status = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim();
    if (status) throw error;
    console.log("Position state already committed; continuing.");
  }

  const branch = process.env.GITHUB_REF_NAME || "main";
  let lastError: unknown;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      execFileSync("git", ["fetch", "origin", branch], { stdio: "inherit" });
      try {
        execFileSync("git", ["rebase", "origin/" + branch], { stdio: "inherit" });
      } catch (rebaseError) {
        try { execFileSync("git", ["rebase", "--abort"], { stdio: "ignore" }); } catch {}
        throw new Error("Position-state rebase conflict. Stopped safely to avoid overwriting another run's position state.");
      }
      execFileSync("git", ["push", "origin", "HEAD:" + branch], { stdio: "inherit" });
      console.log("Position state synchronized to GitHub.");
      return;
    } catch (error) {
      lastError = error;
      console.log("Git sync attempt " + attempt + "/4 failed; will retry after fetching latest main.");
    }
  }
  throw new Error("Could not synchronize position state after 4 attempts: " + String(lastError));
}

const held = loadHeld();
console.log("ELYRA ARENA RACER STARTED");
console.log(`Racer wallet: ${me.address}`);
console.log(`Markets: ${MARKETS.join(", ")} | strategy timeframe: ${TIMEFRAME} | check interval: ${EVERY_MINUTES}m`);
console.log("Loaded persistent targets: " + JSON.stringify(held));

async function ping(status: string) {
  const ts = Date.now();
  const message = `Elyra Arena ping\nracer: ${me.address.toLowerCase()}\nts: ${ts}`;
  try {
    const response = await fetch(ARENA, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "ping", racer: me.address, ts, status: status.slice(0, 160), signature: signMessage(me, message) }) });
    if (!response.ok) {
      const result = await response.json().catch(() => ({})) as { error?: string };
      console.log("Arena heartbeat error: " + (result.error ?? response.status));
    } else console.log("Heartbeat: " + status);
  } catch (error) { console.log("Arena heartbeat failed: " + (error as Error).message); }
}

async function send(market: string, target: number, reason: string): Promise<boolean> {
  const ts = Date.now();
  const message = `Elyra Arena order\nracer: ${me.address.toLowerCase()}\nmarket: ${market}\ntarget: ${target}\nts: ${ts}`;
  const response = await fetch(ARENA, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "order", racer: me.address, market, target, ts, reason, signature: signMessage(me, message) }) });
  const result = await response.json().catch(() => ({})) as { error?: string; fill?: { price: number; equity: number } };
  if (!response.ok) { console.log(`${market}: order not executed - ${result.error ?? response.status}`); return false; }
  console.log(`${market}: ${target > 0 ? "LONG" : target < 0 ? "SHORT" : "FLAT"} ${Math.abs(target)} | Price: ${result.fill?.price} | Equity: ${result.fill?.equity}`);
  return true;
}

await ping("started");
for (;;) {
  let problem = "";
  for (const market of MARKETS) {
    try {
      console.log("Checking " + market + "...");
      const marketSnapshot = await snapshot(market, TIMEFRAME);
      const decision = await decide(marketSnapshot);
      if (decision.action === "flat" || !(decision.size > 0)) {
        console.log(`${market}: HOLD - ${decision.reason}`);
        continue;
      }
      const size = Math.max(0, Math.min(1.0, Number(decision.size) || 0));
      const target = Math.round((decision.action === "long" ? size : -size) * 100) / 100;
      console.log(`${market}: signal=${decision.action}, size=${size}, target=${target}, reason=${decision.reason}`);
      if (held[market] === target) { console.log(market + ": unchanged, no order needed."); continue; }
      if (await send(market, target, decision.reason)) {
        held[market] = target;
        persistHeld(held);
      }
      await sleep(61_000);
    } catch (error) {
      const message = (error as Error).message;
      console.log(`${market}: ERROR - ${message}`);
      problem ||= `${market}: ${message}`;
      if (message.includes("Persistent") || message.includes("git") || message.includes("Command failed")) throw error;
    }
  }
  await ping(problem ? "error: " + problem : "ok");
  console.log(`Next market check in ${EVERY_MINUTES} minutes.`);
  await sleep(EVERY_MINUTES * 60_000);
}
