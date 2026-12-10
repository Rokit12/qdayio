// Shared agent capabilities used by the CLI agents, the MCP server and the LLM agent.
// Every action goes through local pre-flight checks AND the vault contract.
import { getAddress, isAddress, keccak256, parseAbiItem, parseUnits, toHex } from "viem";
import {
  addr, aevum, artifact, b64, confirm, explain, fmt, getLogsChunked, loadAgentId, loadDeployment,
  payIntentDomain, PAY_INTENT_TYPES, publicClient, txUrl, unb64, vaultAbi, wallet,
} from "../scripts/lib.mjs";

export function createAgentContext() {
  const d = loadDeployment();
  const abi = vaultAbi();
  const agent = wallet("AGENT_PRIVATE_KEY");
  const owner = addr(process.env.VAULT_OWNER ?? d.owner);
  const agentId = loadAgentId();
  const read = (functionName, args) => publicClient.readContract({ address: d.vault, abi, functionName, args });
  return { d, abi, agent, owner, agentId, read };
}

export const invoiceKey = (id) => (/^0x[0-9a-fA-F]{64}$/.test(id) ? id : keccak256(toHex(String(id))));

/** Current limits and budget for this agent's session. */
export async function spendingStatus(ctx) {
  const { d, read, owner, agent, agentId } = ctx;
  const [perTxCap, dailyCap, , , expiry, , active] = await read("sessions", [owner, agent.account.address]);
  const [remaining, frozen, balance] = await Promise.all([
    read("remainingToday", [owner, agent.account.address]),
    read("frozen", [owner]),
    read("balanceOf", [owner]),
  ]);
  // Latest grant for this agent: search backwards from the newest block.
  const grants = active ? await getLogsChunked({
    address: d.vault,
    event: parseAbiItem("event SessionGranted(address indexed owner, address indexed agent, uint256 perTxCap, uint256 dailyCap, uint64 expiry, address[] merchants)"),
    args: { owner, agent: agent.account.address },
    fromBlock: BigInt(d.deployBlock ?? 0),
    newestFirst: true,
    stopWhen: (found) => found.length > 0,
  }) : [];
  const merchants = grants.length ? grants[0].args.merchants : [];
  return {
    agent: agent.account.address,
    erc8004AgentId: agentId?.toString() ?? null,
    owner,
    sessionActive: active && Number(expiry) * 1000 > Date.now(),
    vaultFrozen: frozen,
    perPaymentCap: fmt(perTxCap),
    dailyCap: fmt(dailyCap),
    remainingToday: fmt(remaining),
    ownerVaultBalance: fmt(balance),
    expiresAt: new Date(Number(expiry) * 1000).toISOString(),
    allowedMerchants: merchants,
    _raw: { perTxCap, dailyCap, remaining, expiry, active, frozen, merchants },
  };
}

async function send(ctx, functionName, args) {
  const { d, abi, agent } = ctx;
  try {
    const { request } = await publicClient.simulateContract({ account: agent.account, address: d.vault, abi, functionName, args });
    const hash = await agent.writeContract(request);
    const r = await confirm(hash);
    return { ok: true, tx: hash, explorer: txUrl(hash), block: Number(r.blockNumber) };
  } catch (e) {
    const x = explain(e);
    return { ok: false, error: x.name, reason: x.message };
  }
}

/**
 * Pay an invoice: pays directly within caps, escalates to the owner above the
 * per-payment cap, defers when today's budget is exhausted, refuses otherwise.
 */
export async function payInvoice(ctx, { merchant, amount, invoiceId }) {
  const { read, owner, agent } = ctx;
  if (!isAddress(String(merchant ?? ""))) return { status: "refused", reason: `"${merchant}" is not a valid address` };
  let value;
  try { value = parseUnits(String(amount), 6); } catch { return { status: "refused", reason: `"${amount}" is not a valid tUSD8 amount` }; }
  if (value <= 0n) return { status: "refused", reason: "amount must be positive" };
  const to = getAddress(merchant);
  const key = invoiceKey(invoiceId);

  if (await read("invoicePaid", [owner, key])) return { status: "already_paid", invoiceId };
  const s = await spendingStatus(ctx);
  if (!s._raw.active) return { status: "refused", reason: "no active session key" };
  if (s._raw.frozen) return { status: "refused", reason: "vault is frozen by the owner" };
  if (!(await read("isMerchantAllowed", [owner, agent.account.address, to]))) {
    return { status: "refused", reason: `merchant ${to} is not on the owner's allowlist; the vault would reject it` };
  }
  if (value > s._raw.perTxCap) {
    if (await read("requestOpen", [owner, key])) return { status: "awaiting_approval", reason: "approval already requested" };
    const r = await send(ctx, "requestPayment", [owner, to, value, key]);
    return r.ok
      ? { status: "approval_requested", amount: fmt(value), reason: `above per-payment cap ${s.perPaymentCap}; owner must approve in the dashboard`, ...r }
      : { status: "blocked_by_vault", ...r };
  }
  if (value > s._raw.remaining) {
    return { status: "deferred", reason: `only ${s.remainingToday} left in today's budget; retry after the window resets` };
  }
  const r = await send(ctx, "pay", [owner, to, value, key]);
  return r.ok ? { status: "paid", amount: fmt(value), merchant: to, ...r } : { status: "blocked_by_vault", ...r };
}

/** Direct contract call that skips local checks (used to demonstrate on-chain enforcement). */
export async function payUnchecked(ctx, { merchant, amount, invoiceId }) {
  if (!isAddress(String(merchant ?? ""))) return { status: "refused", reason: `"${merchant}" is not a valid address` };
  let value;
  try { value = parseUnits(String(amount), 6); } catch { return { status: "refused", reason: `"${amount}" is not a valid amount` }; }
  const r = await send(ctx, "pay", [ctx.owner, getAddress(merchant), value, invoiceKey(invoiceId)]);
  return r.ok ? { status: "paid", ...r } : { status: "blocked_by_vault", ...r };
}

/** x402 policy: refuse anything the vault would refuse. Returns null if OK. */
async function x402Policy(ctx, req, maxPrice) {
  const { d, read, owner, agent } = ctx;
  if (req.chainId !== aevum.id) return `wrong network (${req.chainId})`;
  if (getAddress(req.vault) !== getAddress(d.vault)) return "merchant asked to be paid through an unknown vault";
  if (getAddress(req.asset) !== getAddress(d.token)) return "merchant asked for an asset other than tUSD8";
  const amount = BigInt(req.maxAmountRequired);
  if (maxPrice != null && amount > parseUnits(String(maxPrice), 6)) return `price ${fmt(amount)} exceeds the max price you set (${maxPrice} tUSD8)`;
  const s = await spendingStatus(ctx);
  if (!s.sessionActive) return "no active (unexpired) session key";
  if (s._raw.frozen) return "owner has frozen the vault";
  if (!(await read("isMerchantAllowed", [owner, agent.account.address, getAddress(req.payTo)]))) return `merchant ${req.payTo} is not on my allowlist`;
  if (amount > s._raw.perTxCap) return `price ${fmt(amount)} is above my per-payment cap of ${s.perPaymentCap}; this needs the owner's approval`;
  if (amount > s._raw.remaining) return `price ${fmt(amount)} is more than my remaining daily budget (${s.remainingToday})`;
  return null;
}

/**
 * Fetch a resource; if the server answers 402, check policy, sign a gasless
 * PayIntent, retry with X-PAYMENT. Returns a structured result (never throws for policy).
 */
export async function fetchWithPayment(ctx, url, { maxPrice, log = () => {} } = {}) {
  const { d, agent, owner, agentId } = ctx;
  const first = await fetch(url);
  if (first.status !== 402) {
    const body = await first.text();
    let data; try { data = JSON.parse(body); } catch { data = body; }
    return { status: first.ok ? "free" : "http_error", httpStatus: first.status, data };
  }
  const { accepts } = await first.json();
  const req = accepts?.find((a) => a.scheme === "allowance-vault-eip712");
  if (!req) return { status: "refused", reason: "merchant offers no payment scheme this agent supports" };
  const price = fmt(BigInt(req.maxAmountRequired));
  log("💳", `402 Payment Required: ${price} to ${req.payTo} for "${req.description}"`);

  const refusal = await x402Policy(ctx, req, maxPrice);
  if (refusal) return { status: "refused", price, reason: refusal };

  const message = {
    owner,
    merchant: getAddress(req.payTo),
    amount: BigInt(req.maxAmountRequired),
    invoiceId: req.invoiceId,
    deadline: BigInt(Math.min(req.expiresAt, Math.floor(Date.now() / 1000) + 120)),
  };
  const signature = await agent.signTypedData({ domain: payIntentDomain(d.vault), types: PAY_INTENT_TYPES, primaryType: "PayIntent", message });
  log("✍️ ", "signed gasless PayIntent with session key; retrying with X-PAYMENT");

  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = await fetch(url, { headers: { "X-PAYMENT": b64({ ...message, signature, agentId }) } });
    if (r.ok) {
      const receipt = unb64(r.headers.get("x-payment-response"));
      const body = await r.json();
      return { status: "paid", price, tx: receipt.txHash, explorer: receipt.explorer, block: receipt.block, data: body?.data ?? body };
    }
    const err = await r.json().catch(() => ({}));
    if (r.status === 409 && attempt < 3) { await new Promise((s) => setTimeout(s, 2000 * attempt)); continue; }
    return { status: "blocked", price, reason: err.error ?? `HTTP ${r.status}` };
  }
}

/** ERC-8004 reputation summary for this agent ("payment" tag), if available. */
export async function reputation(ctx) {
  const { d, agentId } = ctx;
  if (!agentId || !d.reputationRegistry) return { erc8004AgentId: agentId?.toString() ?? null, reviews: 0, score: null };
  const rep = artifact("erc8004/ReputationRegistry").abi;
  const clients = await publicClient.readContract({ address: d.reputationRegistry, abi: rep, functionName: "getClients", args: [agentId] });
  if (!clients.length) return { erc8004AgentId: agentId.toString(), reviews: 0, score: null };
  const [count, value] = await publicClient.readContract({ address: d.reputationRegistry, abi: rep, functionName: "getSummary", args: [agentId, clients, "payment", ""] });
  return { erc8004AgentId: agentId.toString(), reviews: Number(count), merchants: clients.length, score: Number(value / 10n ** 16n) / 100 };
}

export { fmt, explain };
