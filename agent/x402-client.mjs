// Agent side of the x402 flow: fetch a paid API, and if it answers 402, decide
// whether to pay, sign a gasless PayIntent with the session key, and retry.
// The agent never needs tQDAY for this: the merchant relays the payment.
//
// Usage: npm run x402 -- [path ...]   (default: /api/market-report /api/weather-risk /api/deep-research)
import { createAgentContext, explain, fetchWithPayment, reputation, spendingStatus } from "./core.mjs";

const BASE = process.env.MERCHANT_URL ?? "http://localhost:8402";
const paths = process.argv.slice(2).filter((a) => a.startsWith("/"));
const targets = paths.length ? paths : ["/api/market-report", "/api/weather-risk", "/api/deep-research"];
const say = (icon, msg) => console.log(`${icon} ${msg}`);
const ctx = createAgentContext();

say("🤖", `x402 agent ${ctx.agent.account.address}${ctx.agentId ? ` (ERC-8004 #${ctx.agentId})` : ""} · owner ${ctx.owner} · vault ${ctx.d.vault}`);
for (const p of targets) {
  say("🌐", `GET ${BASE}${p}`);
  try {
    const r = await fetchWithPayment(ctx, BASE + p, { log: (i, m) => say(`   ${i}`, m) });
    if (r.status === "paid") {
      say("   ✅", `paid ${r.price}, settled in block ${r.block}: ${r.explorer}`);
      say("   📦", JSON.stringify(r.data));
    } else if (r.status === "refused") say("   🙅", `not paying: ${r.reason}`);
    else if (r.status === "blocked") say("   🛡️ ", `merchant/vault rejected payment: ${r.reason}`);
    else say("   ", `HTTP ${r.httpStatus} (no payment needed)`);
  } catch (e) {
    say("   ❌", explain(e).message);
  }
  console.log("");
}
say("💰", `Remaining today: ${(await spendingStatus(ctx)).remainingToday}`);
if (ctx.agentId) {
  await new Promise((s) => setTimeout(s, Number(process.env.REPUTATION_WAIT_MS ?? 4000)));
  const r = await reputation(ctx);
  if (r.reviews) say("⭐", `ERC-8004 agent #${r.erc8004AgentId} payment reputation: ${r.score}/100 from ${r.reviews} review(s) by ${r.merchants} merchant(s)`);
}
