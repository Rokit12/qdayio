// Shared helpers: Aevum chain definition, clients, ABI loading, error decoding.
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  defineChain,
  formatUnits,
  getAddress,
  http,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, "..");
// Load .env from the repo root regardless of the working directory (MCP clients
// such as Claude Desktop launch servers from elsewhere). Existing env vars win.
dotenv.config({ path: path.join(ROOT, ".env"), quiet: true });

export const aevum = defineChain({
  id: 44005,
  name: "QDay Aevum Testnet",
  nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: [process.env.AEVUM_RPC_URL ?? "https://rpc-test.qday.info"] } },
  blockExplorers: { default: { name: "Aevum Explorer", url: process.env.AEVUM_EXPLORER_URL ?? "https://explorer-test.qday.info" } },
  testnet: true,
});

export const TUSD8 = process.env.TUSD8_ADDRESS ?? "0x456569838f1d43009A91ebA4263147Afd7233483";
export const DECIMALS = 6;
export const fmt = (v) => `${formatUnits(v, DECIMALS)} tUSD8`;
export const txUrl = (h) => `${aevum.blockExplorers.default.url}/tx/${h}`;
export const addrUrl = (a) => `${aevum.blockExplorers.default.url}/address/${a}`;

export const publicClient = createPublicClient({ chain: aevum, transport: http(undefined, { retryCount: 3, timeout: 20_000 }) });

export function wallet(envName) {
  const pk = process.env[envName];
  if (!pk) throw new Error(`Missing ${envName} in .env`);
  const account = privateKeyToAccount(pk.startsWith("0x") ? pk : `0x${pk}`);
  return createWalletClient({ account, chain: aevum, transport: http(undefined, { retryCount: 3, timeout: 20_000 }) });
}

export function artifact(name) {
  const base = path.basename(name);
  const p = path.join(ROOT, "artifacts", "contracts", `${name}.sol`, `${base}.json`);
  if (!fs.existsSync(p)) throw new Error(`Artifact not found: ${p}. Run "npx hardhat compile" first.`);
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

export const vaultAbi = () => artifact("AllowanceVault").abi;

export const erc20Abi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ name: "o", type: "address" }, { name: "s", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "s", type: "address" }, { name: "v", type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "v", type: "uint256" }], outputs: [{ type: "bool" }] },
];

const DEPLOY_FILE = path.join(ROOT, "deployments", "aevum.json");
export function loadDeployment() {
  if (!fs.existsSync(DEPLOY_FILE)) throw new Error("No deployment found. Run: npm run deploy");
  return JSON.parse(fs.readFileSync(DEPLOY_FILE, "utf8"));
}
export function saveDeployment(d) {
  fs.mkdirSync(path.dirname(DEPLOY_FILE), { recursive: true });
  fs.writeFileSync(DEPLOY_FILE, JSON.stringify(d, null, 2));
  // Also expose to the dashboard.
  fs.mkdirSync(path.join(ROOT, "web"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "web", "config.js"), `window.VAULT_CONFIG = ${JSON.stringify(d, null, 2)};\n`);
}

/** Plain-language explanations for every custom error the vault can raise. */
const FRIENDLY = {
  ZeroAmount: () => "Amount must be greater than zero.",
  ZeroAddress: () => "An address is empty or not allowed (agent cannot be the owner).",
  InsufficientBalance: ([a, n]) => `Vault balance too low: ${fmt(a)} available, ${fmt(n)} needed.`,
  VaultFrozen: () => "The owner has frozen this vault. All agent payments are paused.",
  NoActiveSession: () => "This agent has no active session key (never granted or revoked).",
  SessionExpired: ([e]) => `Session key expired at ${new Date(Number(e) * 1000).toISOString()}.`,
  MerchantNotAllowed: ([m]) => `Merchant ${m} is not on this session's allowlist.`,
  ExceedsPerTxCap: ([c, a]) => `${fmt(a)} is over the per-payment cap of ${fmt(c)}.`,
  ExceedsDailyCap: ([r, a]) => `${fmt(a)} would exceed the daily cap (${fmt(r)} left today).`,
  InvoiceAlreadyPaid: ([i]) => `Invoice ${i.slice(0, 10)}… was already paid.`,
  InvalidSessionParams: () => "Session limits are invalid (check caps, expiry ≤ 30 days, merchants).",
  TooManyMerchants: () => "Too many merchants (max 20).",
  NotRequestOwner: () => "Only the vault owner can approve or reject this request.",
  NotRequestAgent: () => "Only the requesting agent can cancel this request.",
  RequestNotPending: () => "This request is no longer pending.",
  RequestAlreadyOpen: () => "An approval request for this invoice is already waiting for the owner.",
  IntentExpired: () => "The signed payment intent has expired. Ask the agent to sign a new one.",
  InvalidSignature: () => "The payment signature is malformed.",
  IdentityRegistryNotSet: () => "This vault was deployed without an ERC-8004 Identity Registry.",
  AgentHasNoWallet: ([id]) => `ERC-8004 agent #${id} has no agentWallet set (unregistered or unset).`,
  AgentIdentityMismatch: ([id]) => `This key no longer controls ERC-8004 agent #${id} (wallet rotated or identity transferred).`,
  WithinCapUsePay: () => "Amount is within the per-payment cap; pay directly instead of requesting.",
};

export function explain(err) {
  if (err instanceof BaseError) {
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError && revert.data?.errorName) {
      const name = revert.data.errorName;
      const f = FRIENDLY[name];
      return { name, message: f ? f(revert.data.args ?? []) : name };
    }
    return { name: "RpcError", message: err.shortMessage ?? err.message };
  }
  return { name: "Error", message: String(err?.message ?? err) };
}

/** Wait for a receipt with a timeout and a couple of retries for flaky RPCs. */
export async function confirm(hash, { timeoutMs = 90_000, retries = 2 } = {}) {
  for (let i = 0; ; i++) {
    try {
      const r = await publicClient.waitForTransactionReceipt({ hash, timeout: timeoutMs, pollingInterval: 1_500 });
      if (r.status !== "success") throw new Error(`Transaction reverted on-chain: ${txUrl(hash)}`);
      return r;
    } catch (e) {
      if (i >= retries || String(e.message).includes("reverted")) throw e;
      console.log(`   … still waiting for ${hash.slice(0, 10)} (retry ${i + 1}/${retries})`);
    }
  }
}

/** Accept addresses in any letter case (checksums from copy/paste are often wrong). */
export const addr = (a) => (a ? getAddress(String(a).trim().toLowerCase()) : a);

/** EIP-712 typed data for gasless agent payments (must match AllowanceVault). */
export const PAY_INTENT_TYPES = {
  PayIntent: [
    { name: "owner", type: "address" },
    { name: "merchant", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "invoiceId", type: "bytes32" },
    { name: "deadline", type: "uint256" },
  ],
};
export const payIntentDomain = (vault, chainId = aevum.id) => ({
  name: "AllowanceVault", version: "1", chainId, verifyingContract: vault,
});
export const b64 = (o) => Buffer.from(JSON.stringify(o, (_, v) => (typeof v === "bigint" ? v.toString() : v))).toString("base64");
export const unb64 = (s) => JSON.parse(Buffer.from(s, "base64").toString("utf8"));

/** ERC-8004 agent id saved by scripts/register-agent.mjs (or AGENT_ID env), else null. */
export function loadAgentId() {
  if (process.env.AGENT_ID) return BigInt(process.env.AGENT_ID);
  const f = path.join(ROOT, "deployments", "agent.json");
  if (!fs.existsSync(f)) return null;
  try {
    const a = JSON.parse(fs.readFileSync(f, "utf8"));
    const d = loadDeployment();
    return a.identityRegistry === d.identityRegistry ? BigInt(a.agentId) : null;
  } catch { return null; }
}

/**
 * eth_getLogs in block chunks. Aevum's RPC caps a single request at 1,000 blocks.
 * newestFirst + stopWhen lets callers find the latest matching event quickly.
 */
export async function getLogsChunked({ address, event, args, fromBlock = 0n, toBlock, step = 1000n, newestFirst = false, stopWhen, concurrency = 4 }) {
  const latest = toBlock ?? (await publicClient.getBlockNumber());
  const ranges = [];
  for (let s = BigInt(fromBlock); s <= latest; s += step) ranges.push([s, s + step - 1n > latest ? latest : s + step - 1n]);
  if (newestFirst) ranges.reverse();
  const out = [];
  for (let i = 0; i < ranges.length; i += concurrency) {
    const batch = await Promise.all(ranges.slice(i, i + concurrency).map(([a, b]) =>
      publicClient.getLogs({ address, event, args, fromBlock: a, toBlock: b })));
    for (const logs of batch) {
      out.push(...(newestFirst ? [...logs].reverse() : logs));
    }
    if (stopWhen && stopWhen(out)) break;
  }
  return newestFirst ? out : out.sort((x, y) => Number(x.blockNumber - y.blockNumber) || x.logIndex - y.logIndex);
}
