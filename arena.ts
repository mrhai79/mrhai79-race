import { account, signMessage } from "./elyra-sdk/eth.js";
import { snapshot } from "./data.js";
import { decide } from "./racer.js";

const ARENA =
  process.env.ARENA_URL ||
  "https://elyraprotocol.com/api/arena";

const MARKETS = ["BTC", "ETH", "SOL"];
const EVERY_MINUTES = 15;
const ORDER_DELAY = 61_000;

const racerKey = process.env.AGENT_KEY;

if (!racerKey) {
  throw new Error(
    "AGENT_KEY is missing. Configure the Racer wallet secret."
  );
}

const me = account(racerKey);

const held: Record<string, number> = {};

const sleep = (ms: number) =>
  new Promise(resolve => setTimeout(resolve, ms));

console.log("==================================");
console.log("ELYRA ARENA RACER STARTED");
console.log(`Racer wallet: ${me.address}`);
console.log(`Markets: ${MARKETS.join(", ")}`);
console.log(`Check interval: ${EVERY_MINUTES} minutes`);
console.log("==================================");

async function ping(status: string) {
  const ts = Date.now();

  const message =
    `Elyra Arena ping\n` +
    `racer: ${me.address.toLowerCase()}\n` +
    `ts: ${ts}`;

  try {
    const response = await fetch(ARENA, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        action: "ping",
        racer: me.address,
        ts,
        status: status.slice(0, 160),
        signature: signMessage(me, message)
      })
    });

    if (!response.ok) {
      const result = await response.json()
        .catch(() => ({})) as { error?: string };

      console.log(
        `Heartbeat error: ${result.error ?? response.status}`
      );

      return;
    }

    console.log(`Heartbeat: ${status}`);

  } catch (error) {
    console.log(
      `Heartbeat failed: ${(error as Error).message}`
    );
  }
}

async function send(
  market: string,
  target: number,
  reason: string
): Promise<boolean> {

  const ts = Date.now();

  const message =
    `Elyra Arena order\n` +
    `racer: ${me.address.toLowerCase()}\n` +
    `market: ${market}\n` +
    `target: ${target}\n` +
    `ts: ${ts}`;

  const response = await fetch(ARENA, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      action: "order",
      racer: me.address,
      market,
      target,
      ts,
      reason,
      signature: signMessage(me, message)
    })
  });

  const result = await response.json()
    .catch(() => ({})) as {
      error?: string;
      fill?: {
        price: number;
        equity: number;
      };
    };

  if (!response.ok) {
    const error = String(result.error ?? "");

    if (
      error.toLowerCase().includes(
        "nothing to change: the racer already holds that position"
      )
    ) {
      console.log(
        `${market}: target already held on Arena.`
      );
      return true;
    }

    console.log(
      `${market}: order not executed - ${error || response.status}`
    );

    return false;
  }

  console.log(
    `${market}: ` +
    `${target > 0 ? "LONG" : target < 0 ? "SHORT" : "FLAT"} ` +
    `${Math.abs(target)}x | ` +
    `Price: ${result.fill?.price} | ` +
    `Equity: ${result.fill?.equity}`
  );

  return true;
}

await ping("started");

for (;;) {
  let problem = "";

  for (const market of MARKETS) {
    try {
      console.log(`Checking ${market}...`);

      const marketSnapshot = await snapshot(market);
      const decision = await decide(marketSnapshot);

      if ("hold" in decision && decision.hold === true) {
        console.log(
          `${market}: HOLD - ${decision.reason}`
        );
        continue;
      }

      if (!Number.isFinite(decision.size)) {
        console.log(`${market}: invalid position size.`);
        problem ||= `${market}: invalid size`;
        continue;
      }

      const size = Math.max(
        0,
        Math.min(1.00, decision.size)
      );

      const target = Math.round(
        (
          decision.action === "long"
            ? size
            : decision.action === "short"
              ? -size
              : 0
        ) * 100
      ) / 100;

      console.log(
        `${market}: ` +
        `interval=${marketSnapshot.interval}, ` +
        `signal=${decision.action}, ` +
        `size=${size.toFixed(2)}, ` +
        `target=${target}, ` +
        `reason=${decision.reason}`
      );

      if (held[market] === target) {
        console.log(
          `${market}: unchanged, no order needed.`
        );
        continue;
      }

      try {
        if (await send(market, target, decision.reason)) {
          held[market] = target;
        } else {
          problem ||= `${market}: order rejected`;
        }
      } finally {
        await sleep(ORDER_DELAY);
      }

    } catch (error) {
      const message = (error as Error).message;

      console.log(`${market}: ERROR - ${message}`);

      problem ||= `${market}: ${message}`;
    }
  }

  await ping(problem ? `error: ${problem}` : "ok");

  console.log(
    `Next market check in ${EVERY_MINUTES} minutes.`
  );

  await sleep(EVERY_MINUTES * 60_000);
}
