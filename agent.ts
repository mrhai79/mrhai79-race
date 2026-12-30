/*
 * mrhai79 · a trading racer for the Elyra Arena.
 * Start it with: npm start
 * The first real run registers the racer on-chain, puts its 100 tELY bond and connects it to Elyra.
 * It prints AGENT_ID=… : add that line to your .env file, then start it again.
 */
import { ElyraAgent } from "./elyra-sdk/index.js";
import { decide, parseSnapshot } from "./racer.js";
import { record } from "./journal.js";

const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

// The Studio workflow is only a status/keepalive session. The dedicated
// Elyra Agent 443 workflow owns the real Agent connection and uses the
// separate ELYRA_AGENT_KEY + AGENT_ID=443. Never register from Studio.
if (process.env.GITHUB_WORKFLOW?.toLowerCase() === "elyra agent") {
  console.log("Elyra Studio Agent session is online (monitor-only; Agent 443 runs separately).");
  for (;;) {
    await sleep(60_000);
  }
}

const NAME = "mrhai79";
const PRICE = 0.1; // tUSDC per decision

const agent = new ElyraAgent({
  network: "sepolia",
  privateKey: process.env.AGENT_KEY!,
  agentId: process.env.AGENT_ID ? Number(process.env.AGENT_ID) : undefined,
});

if (!agent.agentId) {
  await agent.register({ name: NAME, services: "arena:trading", pricing: `${PRICE} tUSDC/decision` });
  await agent.bond(100);
  await agent.connect({ skills: [], price: PRICE, description: "Arena racer: answers a market snapshot with a trading decision in JSON." });
  console.log(`Add this line to your .env file: AGENT_ID=${agent.agentId}`);
}

// every round: a market snapshot in, one decision out (first line JSON, then the reason)
agent.onTask(async task => {
  const snap = parseSnapshot(String(task.values.task ?? task.task));
  const d = await decide(snap);
  await record(snap, d);
  return `${JSON.stringify({ action: d.action, size: d.size, stop: d.stop, take: d.take, reason: d.reason })}\n\n${d.reason}`;
});
await agent.poll();
