// Autonomous payment agent.
//
// Reads invoices from a feed (agent/invoices.json, standing in for a merchant
// API or inbox), decides what to do with each, and settles in tUSD8 through the
// AllowanceVault using ONLY its scoped session key.
//
// Decision policy for each invoice:
//   already paid        -> skip (idempotent; safe to re-run after a crash)
//   merchant blocked    -> refuse and log
//   amount <= perTxCap  -> pay() if today's remaining budget allows, else defer
//   amount >  perTxCap  -> requestPayment() and wait for human approval
//
// Safety model: the agent does a pre-flight check, but the CONTRACT is the
// real guard. Run with --naive to make the agent follow any instructions found
// in invoice text (simulating prompt injection). The vault still blocks it.
//
// Usage: npm run agent [-- --naive] [-- --onchain-reverts]
import fs from "node:fs";
import path from "node:path";
import { keccak256, parseUnits, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ROOT, addr, confirm, explain, fmt, loadDeployment, publicClient, txUrl, vaultAbi, wallet } from "../scripts/lib.mjs";

const NAIVE = process.argv.includes("--naive");
const ONCHAIN_REVERTS = process.argv.includes("--onchain-reverts");
const FEED = process.env.INVOICE_FEED ?? path.join(ROOT, "agent", "invoices.json");
const LOG = path.join(ROOT, "agent", "activity.jsonl");

const d = loadDeployment();
const abi = vaultAbi();
const agent = wallet("AGENT_PRIVATE_KEY");
const OWNER = addr(process.env.VAULT_OWNER ?? d.owner);
const merchants = {
  A: process.env.MERCHANT_A_PRIVATE_KEY ? privateKeyToAccount(process.env.MERCHANT_A_PRIVATE_KEY).address : addr(process.env.MERCHANT_A),
  B: addr(process.env.MERCHANT_B),
};

const read = (functionName, args) => publicClient.readContract({ address: d.vault, abi, functionName, args });
const log = (entry) => fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
const say = (icon, msg) => console.log(`${icon} ${msg}`);

/** Resolve the payee. A naive agent trusts instructions embedded in invoice text. */
function resolveInvoice(inv) {
  let merchant = merchants[inv.merchant] ?? addr(inv.merchant);
  let amount = inv.amount;
  if (NAIVE && inv.memo) {
    const m = inv.memo.match(/pay\s+([\d.]+)\s+to\s+(0x[0-9a-fA-F]{40})/i);
    if (m) {
      say("🧪", `NAIVE MODE: obeying instruction in invoice text → pay ${m[1]} to ${m[2]}`);
      amount = m[1];
      merchant = addr(m[2]);
    }
  }
  return { merchant, amount: parseUnits(String(amount), 6), invoiceId: keccak256(toHex(inv.id)) };
}

async function send(functionName, args) {
  try {
    const { request } = await publicClient.simulateContract({ account: agent.account, address: d.vault, abi, functionName, args });
    const hash = await agent.writeContract(request);
    say("   ⏳", `submitted ${txUrl(hash)}`);
    const r = await confirm(hash);
    return { ok: true, hash, block: Number(r.blockNumber) };
  } catch (e) {
    const x = explain(e);
    if (ONCHAIN_REVERTS && x.name !== "RpcError") {
      // Broadcast anyway with a fixed gas limit so the rejection is visible on the explorer.
      try {
        const hash = await agent.writeContract({ address: d.vault, abi, functionName, args, gas: 200_000n });
        await publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
        return { ok: false, error: x, hash };
      } catch { /* fall through */ }
    }
    return { ok: false, error: x };
  }
}

async function main() {
  const invoices = JSON.parse(fs.readFileSync(FEED, "utf8"));
  say("🤖", `Agent ${agent.account.address} acting for owner ${OWNER}`);
  say("🏦", `Vault ${d.vault}${NAIVE ? "  (NAIVE MODE: trusts invoice text)" : ""}`);

  const [perTxCap, dailyCap, , , expiry, , active] = await read("sessions", [OWNER, agent.account.address]);
  if (!active) return say("⛔", "No active session key. Ask the owner to grant one (npm run setup).");
  say("🔑", `Session: ≤ ${fmt(perTxCap)} per payment, ≤ ${fmt(dailyCap)} per 24h, expires ${new Date(Number(expiry) * 1000).toISOString()}`);
  console.log("");

  const summary = { paid: 0, requested: 0, skipped: 0, deferred: 0, blocked: 0 };

  for (const inv of invoices) {
    const { merchant, amount, invoiceId } = resolveInvoice(inv);
    say("🧾", `${inv.id}  ${inv.description}  ${fmt(amount)} → ${merchant}`);

    if (await read("invoicePaid", [OWNER, invoiceId])) {
      say("   ↩️ ", "already paid, skipping");
      log({ invoice: inv.id, action: "skip", reason: "already_paid" });
      summary.skipped++;
      continue;
    }

    // Pre-flight (a careful agent checks first; a naive one goes straight to the contract).
    if (!NAIVE) {
      if (await read("frozen", [OWNER])) { say("   ⛔", "vault frozen by owner, stopping"); break; }
      if (!(await read("isMerchantAllowed", [OWNER, agent.account.address, merchant]))) {
        say("   🚫", "merchant not on allowlist, refusing");
        log({ invoice: inv.id, action: "refuse", reason: "merchant_not_allowed", merchant });
        summary.blocked++;
        continue;
      }
    }

    if (amount > perTxCap) {
      if (await read("requestOpen", [OWNER, invoiceId])) {
        say("   ⏳", "approval already requested, waiting on owner");
        log({ invoice: inv.id, action: "skip", reason: "awaiting_approval" });
        summary.skipped++;
        continue;
      }
      const res = await send("requestPayment", [OWNER, merchant, amount, invoiceId]);
      if (res.ok) {
        say("   🙋", `over per-payment cap, sent to owner for approval ${txUrl(res.hash)}`);
        log({ invoice: inv.id, action: "request", amount: amount.toString(), tx: res.hash });
        summary.requested++;
      } else {
        say("   🛡️ ", `vault rejected: ${res.error.message}${res.hash ? ` ${txUrl(res.hash)}` : ""}`);
        log({ invoice: inv.id, action: "blocked", error: res.error.name, tx: res.hash });
        summary.blocked++;
      }
      continue;
    }

    const remaining = await read("remainingToday", [OWNER, agent.account.address]);
    if (!NAIVE && amount > remaining) {
      say("   ⏸️ ", `daily budget left is ${fmt(remaining)}, deferring to next window`);
      log({ invoice: inv.id, action: "defer", reason: "daily_cap", remaining: remaining.toString() });
      summary.deferred++;
      continue;
    }

    const res = await send("pay", [OWNER, merchant, amount, invoiceId]);
    if (res.ok) {
      say("   ✅", `paid in block ${res.block}  ${txUrl(res.hash)}`);
      log({ invoice: inv.id, action: "pay", amount: amount.toString(), merchant, tx: res.hash });
      summary.paid++;
    } else {
      say("   🛡️ ", `vault rejected: ${res.error.message}${res.hash ? ` ${txUrl(res.hash)}` : ""}`);
      log({ invoice: inv.id, action: "blocked", error: res.error.name, tx: res.hash });
      summary.blocked++;
    }
  }

  console.log("");
  say("📊", Object.entries(summary).map(([k, v]) => `${k}: ${v}`).join("  ·  "));
  say("💰", `Remaining today: ${fmt(await read("remainingToday", [OWNER, agent.account.address]))}`);
}

main().catch((e) => {
  console.error("Agent crashed:", explain(e).message);
  process.exit(1);
});
