import { loadFixture, time } from "@nomicfoundation/hardhat-toolbox-viem/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
import { encodeFunctionData, getAddress, keccak256, parseUnits, toHex, zeroAddress } from "viem";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const L = require("../scripts/pq/lamport.cjs");

const usd = (n: string) => parseUnits(n, 6);
const SEED = keccak256(toHex("test seed — never use on a real network"));
const DAY = 86400n;

async function deploy() {
  const [relayer, guardian, agent, merchant, attacker] = await hre.viem.getWalletClients();
  const token = await hre.viem.deployContract("MockUSD");
  const identity = await hre.viem.deployContract("IdentityRegistry");
  const vault = await hre.viem.deployContract("AllowanceVault", [token.address, identity.address]);
  const pq = await hre.viem.deployContract("PQTreasury", [L.commitment(SEED, 0), guardian.account.address]);
  await token.write.mint([pq.address, usd("100")]);
  const asAttacker = await hre.viem.getContractAt("PQTreasury", pq.address, { client: { wallet: attacker } });
  const asGuardian = await hre.viem.getContractAt("PQTreasury", pq.address, { client: { wallet: guardian } });
  const asAgent = await hre.viem.getContractAt("AllowanceVault", vault.address, { client: { wallet: agent } });
  /** Sign with the next Lamport key (index = on-chain nonce) and execute via `via`. */
  const exec = async (target: `0x${string}`, data: `0x${string}`, via = pq) => {
    const key = Number(await pq.read.nonce());
    const next = L.commitment(SEED, key + 1);
    const digest = await pq.read.digestFor([target, 0n, data, next]);
    const { revealed, other } = L.sign(SEED, key, digest);
    return via.write.execute([target, 0n, data, next, revealed, other]);
  };
  const vcall = (functionName: any, args: any[]) => encodeFunctionData({ abi: vault.abi, functionName, args } as any);
  return { relayer, guardian, agent, merchant, attacker, token, identity, vault, pq, asAttacker, asGuardian, asAgent, exec, vcall };
}

describe("PQTreasury (Lamport, quantum-safe owner)", () => {
  it("executes a Lamport-signed owner action and rotates to the next key", async () => {
    const f = await loadFixture(deploy);
    await f.exec(f.token.address, encodeFunctionData({ abi: f.token.abi, functionName: "approve", args: [f.vault.address, usd("50")] }));
    expect(await f.pq.read.nonce()).to.equal(1n);
    expect(await f.pq.read.pkCommitment()).to.equal(L.commitment(SEED, 1));
    expect(await f.token.read.allowance([f.pq.address, f.vault.address])).to.equal(usd("50"));
  });

  it("anyone can relay: the relayer gains no power", async () => {
    const f = await loadFixture(deploy);
    await f.exec(f.token.address, encodeFunctionData({ abi: f.token.abi, functionName: "approve", args: [f.vault.address, 1n] }), f.asAttacker);
    expect(await f.pq.read.nonce()).to.equal(1n);
  });

  it("rejects a forged signature, a tampered action, and a replay", async () => {
    const f = await loadFixture(deploy);
    const data = encodeFunctionData({ abi: f.token.abi, functionName: "transfer", args: [f.attacker.account.address, usd("100")] });
    const next = L.commitment(SEED, 1);
    // Forged: attacker signs with their own seed.
    const evil = keccak256(toHex("attacker seed"));
    const d0 = await f.pq.read.digestFor([f.token.address, 0n, data, next]);
    const forged = L.sign(evil, 0, d0);
    await expect(f.asAttacker.simulate.execute([f.token.address, 0n, data, next, forged.revealed, forged.other])).to.be.rejectedWith("BadSignature");
    // Tampered: a real signature for an approve, replayed onto a transfer.
    const approve = encodeFunctionData({ abi: f.token.abi, functionName: "approve", args: [f.vault.address, 1n] });
    const sig = L.sign(SEED, 0, await f.pq.read.digestFor([f.token.address, 0n, approve, next]));
    await expect(f.asAttacker.simulate.execute([f.token.address, 0n, data, next, sig.revealed, sig.other])).to.be.rejectedWith("BadSignature");
    // Swapping in a different next key invalidates the signature too.
    const next2 = L.commitment(evil, 1);
    await expect(f.asAttacker.simulate.execute([f.token.address, 0n, approve, next2, sig.revealed, sig.other])).to.be.rejectedWith("BadSignature");
    // Valid once, then a replay fails (nonce + key moved on).
    await f.pq.write.execute([f.token.address, 0n, approve, next, sig.revealed, sig.other]);
    await expect(f.pq.simulate.execute([f.token.address, 0n, approve, next, sig.revealed, sig.other])).to.be.rejectedWith(/BadSignature|UnusedCommitment/);
  });

  it("refuses a zero or unchanged next key", async () => {
    const f = await loadFixture(deploy);
    const data = "0x" as `0x${string}`;
    const z = ("0x" + "00".repeat(32)) as `0x${string}`;
    const sig = L.sign(SEED, 0, await f.pq.read.digestFor([f.token.address, 0n, data, z]));
    await expect(f.pq.simulate.execute([f.token.address, 0n, data, z, sig.revealed, sig.other])).to.be.rejectedWith("UnusedCommitment");
    const same = L.commitment(SEED, 0);
    const sig2 = L.sign(SEED, 0, await f.pq.read.digestFor([f.token.address, 0n, data, same]));
    await expect(f.pq.simulate.execute([f.token.address, 0n, data, same, sig2.revealed, sig2.other])).to.be.rejectedWith("UnusedCommitment");
  });

  it("bubbles up inner-call failures without spending the key", async () => {
    const f = await loadFixture(deploy);
    // Deposit with no allowance fails inside the vault.
    const next = L.commitment(SEED, 1);
    const data = f.vcall("deposit", [usd("1")]);
    const sig = L.sign(SEED, 0, await f.pq.read.digestFor([f.vault.address, 0n, data, next]));
    await expect(f.pq.simulate.execute([f.vault.address, 0n, data, next, sig.revealed, sig.other])).to.be.rejectedWith("CallFailed");
    expect(await f.pq.read.nonce()).to.equal(0n);
  });

  it("end to end: PQ treasury funds a vault, grants an identity-bound key, approves a request", async () => {
    const f = await loadFixture(deploy);
    const idAsAgent = await hre.viem.getContractAt("IdentityRegistry", f.identity.address, { client: { wallet: f.agent } });
    await idAsAgent.write.register(["ipfs://agent"]);
    await f.exec(f.token.address, encodeFunctionData({ abi: f.token.abi, functionName: "approve", args: [f.vault.address, usd("60")] }));
    await f.exec(f.vault.address, f.vcall("deposit", [usd("60")]));
    expect(await f.vault.read.balanceOf([f.pq.address])).to.equal(usd("60"));
    const now = BigInt(await time.latest());
    await f.exec(f.vault.address, f.vcall("grantSessionToAgent", [1n, usd("10"), usd("25"), now + DAY, [f.merchant.account.address]]));
    // Agent pays on behalf of the PQ treasury, within limits.
    await f.asAgent.write.pay([f.pq.address, f.merchant.account.address, usd("5"), keccak256(toHex("INV-PQ-1"))]);
    expect(await f.token.read.balanceOf([f.merchant.account.address])).to.equal(usd("5"));
    // Over-cap request, approved with a quantum-safe signature.
    await f.asAgent.write.requestPayment([f.pq.address, f.merchant.account.address, usd("40"), keccak256(toHex("INV-PQ-2"))]);
    await f.exec(f.vault.address, f.vcall("approveRequest", [0n]));
    expect(await f.token.read.balanceOf([f.merchant.account.address])).to.equal(usd("45"));
    expect(await f.pq.read.nonce()).to.equal(4n);
  });

  it("guardian can only freeze (allowlisted vault); unfreeze needs a PQ signature", async () => {
    const f = await loadFixture(deploy);
    await expect(f.asGuardian.write.panicFreeze([f.vault.address])).to.be.rejectedWith("VaultNotFreezable");
    await f.exec(f.pq.address, encodeFunctionData({ abi: f.pq.abi, functionName: "setFreezableVault", args: [f.vault.address, true] }));
    await expect(f.asAttacker.write.panicFreeze([f.vault.address])).to.be.rejectedWith("NotGuardian");
    await f.asGuardian.write.panicFreeze([f.vault.address]);
    expect(await f.vault.read.frozen([f.pq.address])).to.equal(true);
    await f.exec(f.vault.address, f.vcall("setFrozen", [false]));
    expect(await f.vault.read.frozen([f.pq.address])).to.equal(false);
  });

  it("admin functions are only reachable through a PQ signature", async () => {
    const f = await loadFixture(deploy);
    await expect(f.asAttacker.write.setGuardian([f.attacker.account.address])).to.be.rejectedWith("NotSelf");
    await expect(f.asGuardian.write.setFreezableVault([f.vault.address, true])).to.be.rejectedWith("NotSelf");
    await f.exec(f.pq.address, encodeFunctionData({ abi: f.pq.abi, functionName: "setGuardian", args: [zeroAddress] }));
    expect(await f.pq.read.guardian()).to.equal(zeroAddress);
  });

  it("emits Executed with the relayer and selector", async () => {
    const f = await loadFixture(deploy);
    await f.exec(f.token.address, encodeFunctionData({ abi: f.token.abi, functionName: "approve", args: [f.vault.address, 1n] }));
    const [ev] = await f.pq.getEvents.Executed({}, { fromBlock: 0n });
    expect(ev.args.nonce).to.equal(0n);
    expect(ev.args.selector).to.equal("0x095ea7b3");
    expect(ev.args.relayer).to.equal(getAddress(f.relayer.account.address));
  });
});
