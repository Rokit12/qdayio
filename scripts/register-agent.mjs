// The agent registers itself in the ERC-8004 Identity Registry.
// Its registration file is embedded as a data: URI (no hosting needed).
// Saves the agentId to deployments/agent.json. Idempotent.
import fs from "node:fs";
import path from "node:path";
import { decodeEventLog } from "viem";
import { ROOT, aevum, artifact, confirm, loadDeployment, publicClient, txUrl, wallet } from "./lib.mjs";

const d = loadDeployment();
const agent = wallet("AGENT_PRIVATE_KEY");
const { abi } = artifact("erc8004/IdentityRegistry");
const FILE = path.join(ROOT, "deployments", "agent.json");

if (fs.existsSync(FILE)) {
  const saved = JSON.parse(fs.readFileSync(FILE, "utf8"));
  if (saved.identityRegistry === d.identityRegistry) {
    const w = await publicClient.readContract({ address: d.identityRegistry, abi, functionName: "getAgentWallet", args: [BigInt(saved.agentId)] }).catch(() => null);
    if (w?.toLowerCase() === agent.account.address.toLowerCase()) {
      console.log(`Agent already registered as #${saved.agentId} (${saved.agentRegistry})`);
      process.exit(0);
    }
  }
}

const registration = {
  type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
  name: process.env.AGENT_NAME ?? "Allowance Vault Procurement Agent",
  description: "Pays invoices and x402 paywalls in tUSD8 using a scoped, revocable Allowance Vault session key.",
  image: "",
  services: [
    { name: "MCP", endpoint: "stdio://allowance-vault-mcp", version: "2025-06-18" },
    { name: "web", endpoint: process.env.DASHBOARD_URL ?? "http://localhost:5173" },
  ],
  x402Support: true,
  active: true,
  registrations: [],
  supportedTrust: ["reputation"],
};
const uri = `data:application/json;base64,${Buffer.from(JSON.stringify(registration)).toString("base64")}`;

const { request } = await publicClient.simulateContract({ account: agent.account, address: d.identityRegistry, abi, functionName: "register", args: [uri] });
const hash = await agent.writeContract(request);
console.log(`register tx: ${txUrl(hash)}`);
const receipt = await confirm(hash);
const ev = receipt.logs
  .map((l) => { try { return decodeEventLog({ abi, ...l }); } catch { return null; } })
  .find((e) => e?.eventName === "Registered");
if (!ev) throw new Error("Registered event not found");
const agentId = ev.args.agentId.toString();
const agentRegistry = `eip155:${aevum.id}:${d.identityRegistry}`;
fs.mkdirSync(path.dirname(FILE), { recursive: true });
fs.writeFileSync(FILE, JSON.stringify({ agentId, agentRegistry, identityRegistry: d.identityRegistry, wallet: agent.account.address, tx: hash }, null, 2));
console.log(`✅ Agent #${agentId} registered (${agentRegistry}), agentWallet = ${agent.account.address}`);
