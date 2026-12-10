// Drop-in x402 paywall for Node (Express/Connect-compatible or plain http).
// Settles through AllowanceVault.payWithSig on QDay Aevum, so paying agents need
// no gas and every payment respects the owner's on-chain limits.
//
//   import { createPaywall } from "./x402-middleware.mjs";
//   const paywall = createPaywall({
//     deployment, signer,                          // deployments/aevum.json + viem wallet client
//     routes: { "/api/report": { price: 250_000n, description: "Daily report" } },
//   });
//   app.use(paywall);                                // Express
//   app.get("/api/report", (req, res) => res.json({ data: "…", paidTx: req.x402.txHash }));
import crypto from "node:crypto";
import { decodeEventLog, getAddress, isAddress, isHex } from "viem";
import { aevum, artifact, b64, confirm, explain, fmt, publicClient, txUrl, unb64, vaultAbi } from "../scripts/lib.mjs";

export function createPaywall({ deployment: d, signer, routes, invoiceTtlSeconds = 300, rateAgents = true, log = console.log }) {
  const abi = vaultAbi();
  const identityAbi = artifact("erc8004/IdentityRegistry").abi;
  const reputationAbi = artifact("erc8004/ReputationRegistry").abi;
  const payTo = signer.account.address;
  const invoices = new Map(); // invoiceId -> { path, amount, expires, status }

  // One queue for all signer transactions so nonces never collide.
  let queue = Promise.resolve();
  const serial = (fn) => (queue = queue.then(fn, fn));

  setInterval(() => {
    const now = Math.floor(Date.now() / 1000);
    for (const [k, v] of invoices) if (v.expires + 3600 < now) invoices.delete(k);
  }, 60_000).unref();

  const send = (res, code, obj, headers = {}) => {
    if (typeof res.status === "function" && typeof res.json === "function") {
      for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
      return res.status(code).json(obj);
    }
    res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-expose-headers": "X-PAYMENT-RESPONSE", ...headers });
    res.end(JSON.stringify(obj, null, 2));
  };

  function challenge(res, path, route, reason) {
    const invoiceId = `0x${crypto.randomBytes(32).toString("hex")}`;
    const expires = Math.floor(Date.now() / 1000) + invoiceTtlSeconds;
    invoices.set(invoiceId, { path, amount: route.price, expires, status: "open" });
    send(res, 402, {
      x402Version: 1,
      error: reason ?? "Payment required",
      accepts: [{
        scheme: "allowance-vault-eip712",
        network: "qday-aevum-testnet",
        chainId: aevum.id,
        asset: d.token,
        assetSymbol: "tUSD8",
        decimals: 6,
        maxAmountRequired: route.price.toString(),
        payTo,
        vault: d.vault,
        invoiceId,
        expiresAt: expires,
        resource: path,
        description: route.description,
        extra: d.reputationRegistry ? {
          erc8004: {
            identityRegistry: d.identityRegistry,
            reputationRegistry: d.reputationRegistry,
            note: "Include agentId in X-PAYMENT; the merchant posts on-chain feedback for the paying agent after settlement.",
          },
        } : undefined,
      }],
    });
  }

  async function rateAgent(agentId, payer, path, txHash) {
    if (!rateAgents || !d.reputationRegistry) return;
    try {
      const w = await publicClient.readContract({ address: d.identityRegistry, abi: identityAbi, functionName: "getAgentWallet", args: [agentId] });
      if (w.toLowerCase() !== payer.toLowerCase()) return log(`   ⚠️  agent claimed ERC-8004 #${agentId} but its wallet is ${w}; no feedback posted`);
      const { request } = await publicClient.simulateContract({
        account: signer.account, address: d.reputationRegistry, abi: reputationAbi, functionName: "giveFeedback",
        args: [agentId, 100n, 0, "payment", "x402", path, "", txHash],
      });
      const h = await serial(() => signer.writeContract(request));
      await confirm(h);
      log(`   ⭐ rated ERC-8004 agent #${agentId} 100/100 ("payment","x402") ${txUrl(h)}`);
    } catch (e) {
      log(`   ⚠️  feedback for agent #${agentId} failed: ${explain(e).message}`);
    }
  }

  async function settle(req, res, next, path, route, header) {
    let p;
    try { p = unb64(header); } catch { return challenge(res, path, route, "X-PAYMENT header is not valid base64 JSON"); }
    const inv = invoices.get(p.invoiceId);
    const now = Math.floor(Date.now() / 1000);
    if (!inv || inv.path !== path) return challenge(res, path, route, "Unknown invoice for this resource");
    if (inv.status === "paid") return send(res, 409, { error: "Invoice already paid" });
    if (inv.status === "settling") return send(res, 409, { error: "Payment for this invoice is already being settled" });
    if (inv.expires < now) return challenge(res, path, route, "Invoice expired; here is a new one");
    if (!isAddress(p.owner ?? "") || !isHex(p.signature ?? "")) return challenge(res, path, route, "Payment is missing owner or signature");
    let amount;
    try { amount = BigInt(p.amount); } catch { return challenge(res, path, route, "Amount is not an integer"); }
    if (amount !== inv.amount) return challenge(res, path, route, `Amount must be exactly ${inv.amount}`);
    if (!isAddress(p.merchant ?? "") || getAddress(p.merchant) !== payTo) return challenge(res, path, route, "Payment is addressed to a different merchant");

    inv.status = "settling";
    try {
      const args = [getAddress(p.owner), payTo, inv.amount, p.invoiceId, BigInt(p.deadline), p.signature];
      // Retry once on a transient RPC error before a hash exists (never re-send a broadcast tx;
      // contract reverts are not retried).
      let agent, hash;
      for (let attempt = 1; ; attempt++) {
        try {
          const sim = await publicClient.simulateContract({ account: signer.account, address: d.vault, abi, functionName: "payWithSig", args });
          agent = sim.result;
          hash = await serial(() => signer.writeContract(sim.request));
          break;
        } catch (e) {
          if (attempt >= 2 || explain(e).name !== "RpcError") throw e;
          log(`   ↻ transient RPC error, retrying once: ${explain(e).message.split("\n")[0]}`);
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
      const receipt = await confirm(hash);
      // Prove settlement from the receipt, not from our own bookkeeping.
      const paid = receipt.logs
        .filter((l) => l.address.toLowerCase() === d.vault.toLowerCase())
        .map((l) => { try { return decodeEventLog({ abi, ...l }); } catch { return null; } })
        .find((e) => e?.eventName === "PaymentExecuted" && e.args.invoiceId === p.invoiceId && e.args.merchant === payTo && e.args.amount === inv.amount);
      if (!paid) throw new Error("Settlement event not found in receipt");
      inv.status = "paid";
      log(`💰 ${fmt(inv.amount)} for ${path} from agent ${agent} (owner ${p.owner}) ${txUrl(hash)}`);
      if (p.agentId != null) rateAgent(BigInt(p.agentId), agent, path, hash);
      req.x402 = { txHash: hash, explorer: txUrl(hash), block: Number(receipt.blockNumber), agent, owner: getAddress(p.owner), amount: inv.amount, invoiceId: p.invoiceId };
      res.setHeader("X-PAYMENT-RESPONSE", b64({ success: true, ...req.x402, amount: inv.amount.toString() }));
      res.setHeader("Access-Control-Expose-Headers", "X-PAYMENT-RESPONSE");
      return next();
    } catch (e) {
      inv.status = "open"; // allow a corrected retry
      const x = explain(e);
      log(`🛡️  rejected payment for ${path}: ${x.message}`);
      return send(res, 402, { error: x.message, code: x.name, invoiceId: p.invoiceId });
    }
  }

  return async function paywall(req, res, next) {
    const path = new URL(req.url, "http://x").pathname;
    const route = routes[path];
    if (!route) return next();
    const header = req.headers["x-payment"];
    if (!header) return challenge(res, path, route);
    return settle(req, res, next, path, route, header);
  };
}
