// Owner funds the vault and grants the agent a scoped session key.
// Usage: npm run setup -- [depositAmount=50] [perTxCap=10] [dailyCap=25] [hours=48]
import { parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { addr, confirm, loadAgentId, erc20Abi, explain, fmt, loadDeployment, publicClient, txUrl, vaultAbi, wallet } from "./lib.mjs";

const [dep = "50", perTx = "10", daily = "25", hours = "48"] = process.argv.slice(2);
const d = loadDeployment();
const owner = wallet("OWNER_PRIVATE_KEY");
const abi = vaultAbi();
const agentPk = process.env.AGENT_PRIVATE_KEY;
if (!agentPk) throw new Error("Missing AGENT_PRIVATE_KEY (run: npm run keys)");
const agent = privateKeyToAccount(agentPk).address;
// Merchant A runs the x402 server, so its address comes from its key when available.
const merchantAFromKey = process.env.MERCHANT_A_PRIVATE_KEY ? privateKeyToAccount(process.env.MERCHANT_A_PRIVATE_KEY).address : null;
if (merchantAFromKey && process.env.MERCHANT_A && addr(process.env.MERCHANT_A) !== merchantAFromKey) {
  console.warn(`⚠️  MERCHANT_A (${process.env.MERCHANT_A}) does not match MERCHANT_A_PRIVATE_KEY (${merchantAFromKey}); using the key's address.`);
}
const merchants = [merchantAFromKey ?? process.env.MERCHANT_A, process.env.MERCHANT_B].filter(Boolean).map(addr);
if (!merchants.length) throw new Error("Set MERCHANT_A / MERCHANT_B in .env");

const amount = parseUnits(dep, 6);
const send = async (label, req) => {
  try {
    const { request } = await publicClient.simulateContract({ account: owner.account, ...req });
    const hash = await owner.writeContract(request);
    console.log(`  ${label}: ${txUrl(hash)}`);
    await confirm(hash);
  } catch (e) {
    const x = explain(e);
    console.error(`❌ ${label} failed: ${x.message}`);
    process.exit(1);
  }
};

const bal = await publicClient.readContract({ address: d.token, abi: erc20Abi, functionName: "balanceOf", args: [owner.account.address] });
console.log(`Owner tUSD8 balance: ${fmt(bal)}`);
if (bal < amount) {
  console.error(`❌ Need ${fmt(amount)} to deposit. Get tUSD8 first (see README → Getting tUSD8).`);
  process.exit(1);
}

const allowance = await publicClient.readContract({ address: d.token, abi: erc20Abi, functionName: "allowance", args: [owner.account.address, d.vault] });
if (allowance < amount) {
  // Approve exactly what we deposit (least privilege, no infinite approvals).
  await send("approve", { address: d.token, abi: erc20Abi, functionName: "approve", args: [d.vault, amount] });
}
await send("deposit", { address: d.vault, abi, functionName: "deposit", args: [amount] });

const block = await publicClient.getBlock();
const expiry = block.timestamp + BigInt(Number(hours) * 3600);
const agentId = loadAgentId();
if (agentId) {
  // Bind the key to the agent's ERC-8004 identity: if it rotates its wallet or the
  // identity is transferred, the session stops working automatically.
  await send(`grantSessionToAgent(#${agentId})`, {
    address: d.vault,
    abi,
    functionName: "grantSessionToAgent",
    args: [agentId, parseUnits(perTx, 6), parseUnits(daily, 6), expiry, merchants],
  });
} else {
  console.log("ℹ️  No ERC-8004 agent registered (npm run register-agent); granting to the plain address.");
  await send("grantSession", {
    address: d.vault,
    abi,
    functionName: "grantSession",
    args: [agent, parseUnits(perTx, 6), parseUnits(daily, 6), expiry, merchants],
  });
}

console.log(`\n✅ Agent ${agent}${agentId ? ` (ERC-8004 #${agentId})` : ""} can now pay up to ${perTx} tUSD8 per payment, ${daily} tUSD8 per 24h,`);
console.log(`   only to ${merchants.join(", ")}, until ${new Date(Number(expiry) * 1000).toISOString()}.`);
