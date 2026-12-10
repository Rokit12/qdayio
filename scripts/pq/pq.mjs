// Quantum-safe treasury CLI (PQTreasury + AllowanceVault on Aevum).
//
//   node scripts/pq/pq.mjs deploy                       deploy PQTreasury (guardian = OWNER key)
//   node scripts/pq/pq.mjs fund <tUSD8>                 OWNER sends tUSD8 to the treasury (classical, setup only)
//   node scripts/pq/pq.mjs deposit <tUSD8>              PQ-signed: approve + deposit into the vault
//   node scripts/pq/pq.mjs allow-freeze                 PQ-signed: let the guardian freeze this vault
//   node scripts/pq/pq.mjs grant <agentId> <perTx> <daily> <hours>   PQ-signed: identity-bound agent key
//   node scripts/pq/pq.mjs approve <requestId>          PQ-signed: approve an over-cap request
//   node scripts/pq/pq.mjs panic                        guardian (classical): freeze only
//   node scripts/pq/pq.mjs unfreeze                     PQ-signed: unfreeze
//   node scripts/pq/pq.mjs status
//
// Needs PQ_SEED (32-byte hex, secret) in .env. The relayer (OWNER key) only pays gas.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { encodeFunctionData, keccak256, parseUnits, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ROOT, addr, artifact, confirm, erc20Abi, explain, fmt, loadAgentId, loadDeployment, publicClient, txUrl, vaultAbi, wallet } from "../lib.mjs";

const require = createRequire(import.meta.url);
const L = require("./lamport.cjs");
const STATE = path.join(ROOT, "deployments", "pq.json");
const d = loadDeployment();
const relayer = wallet("OWNER_PRIVATE_KEY");
const SEED = process.env.PQ_SEED;
if (!SEED || !/^0x[0-9a-fA-F]{64}$/.test(SEED)) throw new Error("Set PQ_SEED=0x<64 hex> in .env (generate: node -e \"console.log('0x'+require('crypto').randomBytes(32).toString('hex'))\")");
const pqAbi = artifact("PQTreasury").abi;
const vAbi = vaultAbi();

const load = () => (fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : null);
const save = (s) => fs.writeFileSync(STATE, JSON.stringify(s, null, 2));

/** Sign + relay one PQ action. Never signs two different digests with one key. */
async function pqExec(label, target, data, value = 0n) {
  const st = load();
  const onchainNonce = await publicClient.readContract({ address: st.treasury, abi: pqAbi, functionName: "nonce" });
  if (BigInt(st.keyIndex) !== onchainNonce) {
    // A previous action landed after we recorded it, or the state file is stale.
    if (BigInt(st.keyIndex) + 1n === onchainNonce && st.pending) { st.keyIndex = Number(onchainNonce); st.pending = null; save(st); }
    else throw new Error(`Key index ${st.keyIndex} != on-chain nonce ${onchainNonce}; refusing to sign.`);
  }
  const k = st.keyIndex;
  const next = L.commitment(SEED, k + 1);
  const digest = await publicClient.readContract({ address: st.treasury, abi: pqAbi, functionName: "digestFor", args: [target, value, data, next] });
  if (st.pending && st.pending.digest !== digest) {
    throw new Error(`Key #${k} already signed a different action (${st.pending.label}). Re-run that exact action; signing another would weaken the one-time key.`);
  }
  // Dry-run the inner call AS the treasury, without revealing the signature.
  try { await publicClient.call({ account: st.treasury, to: target, data, value }); }
  catch (e) { throw new Error(`${label} would fail: ${explain(e).message}`); }

  st.pending = { label, digest }; save(st);
  const { revealed, other } = L.sign(SEED, k, digest);
  const hash = await relayer.writeContract({ address: st.treasury, abi: pqAbi, functionName: "execute", args: [target, value, data, next, revealed, other], gas: 2_000_000n });
  const r = await confirm(hash);
  st.keyIndex = k + 1; st.pending = null; st.log = [...(st.log ?? []), { label, tx: hash, key: k, gasUsed: r.gasUsed.toString() }]; save(st);
  console.log(`🔏 ${label}  (Lamport key #${k}, ${r.gasUsed} gas)  ${txUrl(hash)}`);
  return hash;
}

const [cmd, ...a] = process.argv.slice(2);
const vaultCall = (functionName, args) => encodeFunctionData({ abi: vAbi, functionName, args });

if (cmd === "deploy") {
  if (load()?.treasury) throw new Error(`Already deployed: ${load().treasury}`);
  const { abi, bytecode } = artifact("PQTreasury");
  const c0 = L.commitment(SEED, 0);
  const hash = await relayer.deployContract({ abi, bytecode, args: [c0, relayer.account.address] });
  const r = await confirm(hash);
  save({ treasury: r.contractAddress, guardian: relayer.account.address, keyIndex: 0, pending: null, deployTx: hash, log: [] });
  console.log(`✅ PQTreasury ${r.contractAddress}  ${txUrl(hash)}\n   guardian (freeze-only): ${relayer.account.address}`);
  console.log(`   verify: npx hardhat verify --network aevum ${r.contractAddress} ${c0} ${relayer.account.address}`);
} else {
  const st = load(); if (!st?.treasury) throw new Error("Run deploy first");
  const T = st.treasury;
  if (cmd === "fund") {
    const h = await relayer.writeContract({ address: d.token, abi: erc20Abi, functionName: "transfer", args: [T, parseUnits(a[0], 6)] });
    await confirm(h); console.log(`💵 funded treasury with ${a[0]} tUSD8  ${txUrl(h)}`);
  } else if (cmd === "deposit") {
    const amt = parseUnits(a[0], 6);
    await pqExec(`approve vault for ${a[0]} tUSD8`, d.token, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [d.vault, amt] }));
    await pqExec(`deposit ${a[0]} tUSD8 into the vault`, d.vault, vaultCall("deposit", [amt]));
  } else if (cmd === "allow-freeze") {
    await pqExec("allow guardian to freeze this vault", T, encodeFunctionData({ abi: pqAbi, functionName: "setFreezableVault", args: [d.vault, true] }));
  } else if (cmd === "grant") {
    const [id, perTx, daily, hours] = a;
    const merchants = [privateKeyToAccount(process.env.MERCHANT_A_PRIVATE_KEY).address, addr(process.env.MERCHANT_B)];
    const now = (await publicClient.getBlock()).timestamp;
    await pqExec(`grant ERC-8004 agent #${id} (≤${perTx}/payment, ≤${daily}/day, ${hours}h)`, d.vault,
      vaultCall("grantSessionToAgent", [BigInt(id), parseUnits(perTx, 6), parseUnits(daily, 6), now + BigInt(Number(hours) * 3600), merchants]));
  } else if (cmd === "approve") {
    await pqExec(`approve payment request #${a[0]}`, d.vault, vaultCall("approveRequest", [BigInt(a[0])]));
  } else if (cmd === "unfreeze") {
    await pqExec("unfreeze agents", d.vault, vaultCall("setFrozen", [false]));
  } else if (cmd === "panic") {
    const h = await relayer.writeContract({ address: T, abi: pqAbi, functionName: "panicFreeze", args: [d.vault] });
    await confirm(h); console.log(`🚨 guardian panic-freeze (classical key, freeze-only)  ${txUrl(h)}`);
  } else if (cmd === "status") {
    const [bal, frozen, nonce, tok] = await Promise.all([
      publicClient.readContract({ address: d.vault, abi: vAbi, functionName: "balanceOf", args: [T] }),
      publicClient.readContract({ address: d.vault, abi: vAbi, functionName: "frozen", args: [T] }),
      publicClient.readContract({ address: T, abi: pqAbi, functionName: "nonce" }),
      publicClient.readContract({ address: d.token, abi: erc20Abi, functionName: "balanceOf", args: [T] }),
    ]);
    console.log(`🏛️  PQTreasury ${T}\n   vault balance ${fmt(bal)} · treasury wallet ${fmt(tok)} · frozen ${frozen} · Lamport keys used ${nonce}`);
  } else {
    console.log("unknown command; see header");
  }
}
