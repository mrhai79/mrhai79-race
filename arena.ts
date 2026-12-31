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
const EVERY_MINUTES = 15;
const STATE_PATH = ".elyra/positions.json";

type PositionState = {
  version: 1;
  updatedAt: string;
  positions: Record<string, number>;
};

if (process.env.GITHUB_WORKFLOW?.toLowerCase() === "elyra racer") {
  console.log("Elyra Studio Racer session is online (monitor-only; dedicated Racer handles trading).");
  for (;;) await sleep(60_000);
}

const racerKey = process.env.RACER_KEY;
if (!racerKey) throw new Error("RACER_KEY is missing. Configure the Racer wallet secret.");
const me = account(racerKey);

function loadHeld(): Record<string, number> {
  if (!existsSync(STATE_PATH)) {
    throw new Error(`Persistent state file ${STATE_PATH} is missing; refusing to trade with unknown position state.`);
  }
  const parsed = JSON.parse(readFileSync(STATE_PATH, "utf8")) as PositionState;
  if (parsed.version !== 1 || !parsed.positions || typeof parsed.positions !== "object") {
    throw new Error("Persistent position state has an unsupported or invalid format; refusing to trade.");
  }
  const held: Record<string, number> = {};
  for (const market of MARKETS) {
    const value = parsed.positions[market] ?? 0;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`Invalid saved position for ${market}; refusing to trade.`);
    }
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

  // The workflow token has contents:write permission. Persist after every accepted order
  // so a later GitHub Actions run does not forget the bot's last submitted target.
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
console.log(`Markets: ${MARKETS.join(", ")} | check interval: ${EVERY_MINUTES}m`);
console.log("Loaded persistent targets: " + JSON.stringify(held));

async function ping(status: string) {
  const ts = Date.now();
  const message = `Elyra Arena ping\nracer: ${me.address.toLowerCase()}\nts: ${ts}`;
  try {
    const response = await fetch(ARENA, {
      method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({action:"ping",racer:me.address,ts,status:status.slice(0,160),signature:signMessage(me,message)})
    });
    if (!response.ok) {
      const result = await response.json().catch(()=>({})) as {error?:string};
      console.log("Arena heartbeat error: " + (result.error ?? response.status));
    } else console.log("Heartbeat: " + status);
  } catch (error) { console.log("Arena heartbeat failed: " + (error as Error).message); }
}

async function send(market: string, target: number, reason: string): Promise<boolean> {
  const ts = Date.now();
  const message = `Elyra Arena order\nracer: ${me.address.toLowerCase()}\nmarket: ${market}\ntarget: ${target}\nts: ${ts}`;
  const response = await fetch(ARENA, {
    method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({action:"order",racer:me.address,market,target,ts,reason,signature:signMessage(me,message)})
  });
  const result = await response.json().catch(()=>({})) as {error?:string;fill?:{price:number;equity:number}};
  if (!response.ok) {
    console.log(`${market}: order not executed - ${result.error ?? response.status}`);
    return false;
  }
  console.log(`${market}: ${target>0?"LONG":target<0?"SHORT":"FLAT"} ${Math.abs(target)} | Price: ${result.fill?.price} | Equity: ${result.fill?.equity}`);
  return true;
}

await ping("started");
for (;;) {
  let problem = "";
  for (const market of MARKETS) {
    try {
      console.log("Checking " + market + "...");
      const marketSnapshot = await snapshot(market,"5m");
      const decision = await decide(marketSnapshot);

      // A flat decision means "no new entry", NOT "close the existing position".
      // Do not submit target=0 unless a separately verified exit rule requests it.
      if (decision.action === "flat" || !(decision.size > 0)) {
        console.log(`${market}: HOLD - ${decision.reason}`);
        continue;
      }

      const size = Math.max(0,Math.min(0.12,Number(decision.size)||0));
      const target = Math.round((decision.action === "long" ? size : -size)*100)/100;
      console.log(`${market}: signal=${decision.action}, size=${size}, target=${target}, reason=${decision.reason}`);

      if (held[market] === target) {
        console.log(market + ": unchanged, no order needed.");
        continue;
      }
      if (await send(market,target,decision.reason)) {
        held[market] = target;
        // If persistence fails, stop this process rather than continue trading with
        // a state that the next GitHub Actions run will not know about.
        persistHeld(held);
      }
      await sleep(61_000);
    } catch(error) {
      const message = (error as Error).message;
      console.log(`${market}: ERROR - ${message}`);
      problem ||= `${market}: ${message}`;
      if (message.includes("Persistent") || message.includes("git") || message.includes("Command failed")) {
        throw error;
      }
    }
  }
  await ping(problem ? "error: " + problem : "ok");
  console.log(`Next market check in ${EVERY_MINUTES} minutes.`);
  await sleep(EVERY_MINUTES*60_000);
}
