import { loadFixture, time } from "@nomicfoundation/hardhat-toolbox-viem/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
import { getAddress, keccak256, parseUnits, toHex, zeroAddress } from "viem";

const usd = (n: string) => parseUnits(n, 6);
const inv = (s: string) => keccak256(toHex(s));
const DAY = 24n * 60n * 60n;

async function deploy() {
  const [owner, agent, merchant, otherMerchant, stranger] = await hre.viem.getWalletClients();
  const token = await hre.viem.deployContract("MockUSD");
  const identity = await hre.viem.deployContract("IdentityRegistry");
  const reputation = await hre.viem.deployContract("ReputationRegistry", [identity.address]);
  const vault = await hre.viem.deployContract("AllowanceVault", [token.address, identity.address]);

  await token.write.mint([owner.account.address, usd("1000")]);
  await token.write.approve([vault.address, usd("1000")]);
  await vault.write.deposit([usd("500")]);

  const now = BigInt(await time.latest());
  await vault.write.grantSession([agent.account.address, usd("10"), usd("25"), now + 7n * DAY, [merchant.account.address]]);

  const asAgent = await hre.viem.getContractAt("AllowanceVault", vault.address, { client: { wallet: agent } });
  const asStranger = await hre.viem.getContractAt("AllowanceVault", vault.address, { client: { wallet: stranger } });
  return { owner, agent, merchant, otherMerchant, stranger, token, vault, asAgent, asStranger, identity, reputation };
}

describe("AllowanceVault", () => {
  describe("deposits & withdrawals", () => {
    it("tracks owner balance", async () => {
      const { vault, owner } = await loadFixture(deploy);
      expect(await vault.read.balanceOf([owner.account.address])).to.equal(usd("500"));
    });

    it("withdraws and rejects overdraw", async () => {
      const { vault, owner, token } = await loadFixture(deploy);
      await vault.write.withdraw([usd("100")]);
      expect(await vault.read.balanceOf([owner.account.address])).to.equal(usd("400"));
      expect(await token.read.balanceOf([owner.account.address])).to.equal(usd("600"));
      await expect(vault.write.withdraw([usd("401")])).to.be.rejectedWith("InsufficientBalance");
    });

    it("rejects zero amounts", async () => {
      const { vault } = await loadFixture(deploy);
      await expect(vault.write.deposit([0n])).to.be.rejectedWith("ZeroAmount");
      await expect(vault.write.withdraw([0n])).to.be.rejectedWith("ZeroAmount");
    });
  });

  describe("session grants", () => {
    it("validates parameters", async () => {
      const { vault, agent, merchant, owner } = await loadFixture(deploy);
      const now = BigInt(await time.latest());
      const a = agent.account.address, m = [merchant.account.address];
      await expect(vault.write.grantSession([a, 0n, usd("1"), now + DAY, m])).to.be.rejectedWith("InvalidSessionParams");
      await expect(vault.write.grantSession([a, usd("5"), usd("4"), now + DAY, m])).to.be.rejectedWith("InvalidSessionParams");
      await expect(vault.write.grantSession([a, usd("1"), usd("1"), now - 1n, m])).to.be.rejectedWith("InvalidSessionParams");
      await expect(vault.write.grantSession([a, usd("1"), usd("1"), now + 31n * DAY, m])).to.be.rejectedWith("InvalidSessionParams");
      await expect(vault.write.grantSession([a, usd("1"), usd("1"), now + DAY, []])).to.be.rejectedWith("InvalidSessionParams");
      await expect(vault.write.grantSession([zeroAddress, usd("1"), usd("1"), now + DAY, m])).to.be.rejectedWith("ZeroAddress");
      await expect(vault.write.grantSession([owner.account.address, usd("1"), usd("1"), now + DAY, m])).to.be.rejectedWith("ZeroAddress");
    });

    it("emits SessionGranted", async () => {
      const { vault, agent, merchant, owner } = await loadFixture(deploy);
      const now = BigInt(await time.latest());
      await vault.write.grantSession([agent.account.address, usd("2"), usd("3"), now + DAY, [merchant.account.address]]);
      const ev = await vault.getEvents.SessionGranted();
      expect(ev).to.have.length(1);
      expect(ev[0].args.owner).to.equal(getAddress(owner.account.address));
    });
  });

  describe("autonomous payments", () => {
    it("pays an allowlisted merchant within caps", async () => {
      const { asAgent, vault, owner, merchant, token } = await loadFixture(deploy);
      await asAgent.write.pay([owner.account.address, merchant.account.address, usd("10"), inv("INV-1")]);
      expect(await token.read.balanceOf([merchant.account.address])).to.equal(usd("10"));
      expect(await vault.read.balanceOf([owner.account.address])).to.equal(usd("490"));
      expect(await vault.read.invoicePaid([owner.account.address, inv("INV-1")])).to.equal(true);
      const ev = await vault.getEvents.PaymentExecuted();
      expect(ev[0].args.amount).to.equal(usd("10"));
    });

    it("blocks amounts over the per-payment cap", async () => {
      const { asAgent, owner, merchant } = await loadFixture(deploy);
      await expect(asAgent.write.pay([owner.account.address, merchant.account.address, usd("10.01"), inv("X")]))
        .to.be.rejectedWith("ExceedsPerTxCap");
    });

    it("enforces the rolling daily cap and resets after 24h", async () => {
      const { asAgent, vault, owner, agent, merchant } = await loadFixture(deploy);
      const o = owner.account.address, m = merchant.account.address;
      await asAgent.write.pay([o, m, usd("10"), inv("A")]);
      await asAgent.write.pay([o, m, usd("10"), inv("B")]);
      expect(await vault.read.remainingToday([o, agent.account.address])).to.equal(usd("5"));
      await expect(asAgent.write.pay([o, m, usd("6"), inv("C")])).to.be.rejectedWith("ExceedsDailyCap");
      await asAgent.write.pay([o, m, usd("5"), inv("C")]);
      await time.increase(DAY);
      expect(await vault.read.remainingToday([o, agent.account.address])).to.equal(usd("25"));
      await asAgent.write.pay([o, m, usd("10"), inv("D")]);
    });

    it("blocks non-allowlisted merchants", async () => {
      const { asAgent, owner, otherMerchant } = await loadFixture(deploy);
      await expect(asAgent.write.pay([owner.account.address, otherMerchant.account.address, usd("1"), inv("X")]))
        .to.be.rejectedWith("MerchantNotAllowed");
    });

    it("blocks duplicate invoices (replay protection)", async () => {
      const { asAgent, owner, merchant } = await loadFixture(deploy);
      await asAgent.write.pay([owner.account.address, merchant.account.address, usd("1"), inv("DUP")]);
      await expect(asAgent.write.pay([owner.account.address, merchant.account.address, usd("1"), inv("DUP")]))
        .to.be.rejectedWith("InvoiceAlreadyPaid");
    });

    it("blocks addresses with no session", async () => {
      const { asStranger, owner, merchant } = await loadFixture(deploy);
      await expect(asStranger.write.pay([owner.account.address, merchant.account.address, usd("1"), inv("X")]))
        .to.be.rejectedWith("NoActiveSession");
    });

    it("blocks after expiry", async () => {
      const { asAgent, owner, merchant } = await loadFixture(deploy);
      await time.increase(7n * DAY);
      await expect(asAgent.write.pay([owner.account.address, merchant.account.address, usd("1"), inv("X")]))
        .to.be.rejectedWith("SessionExpired");
    });

    it("blocks when vault balance is too low", async () => {
      const { asAgent, vault, owner, merchant } = await loadFixture(deploy);
      await vault.write.withdraw([usd("495")]);
      await expect(asAgent.write.pay([owner.account.address, merchant.account.address, usd("6"), inv("X")]))
        .to.be.rejectedWith("InsufficientBalance");
    });
  });

  describe("kill switches", () => {
    it("revoke stops the agent instantly and wipes its allowlist", async () => {
      const { asAgent, vault, owner, agent, merchant, otherMerchant } = await loadFixture(deploy);
      await vault.write.revokeSession([agent.account.address]);
      await expect(asAgent.write.pay([owner.account.address, merchant.account.address, usd("1"), inv("X")]))
        .to.be.rejectedWith("NoActiveSession");
      // Re-grant with a different merchant: the old one must not carry over.
      const now = BigInt(await time.latest());
      await vault.write.grantSession([agent.account.address, usd("5"), usd("5"), now + DAY, [otherMerchant.account.address]]);
      expect(await vault.read.isMerchantAllowed([owner.account.address, agent.account.address, merchant.account.address])).to.equal(false);
      expect(await vault.read.isMerchantAllowed([owner.account.address, agent.account.address, otherMerchant.account.address])).to.equal(true);
    });

    it("revoking twice fails clearly", async () => {
      const { vault, agent } = await loadFixture(deploy);
      await vault.write.revokeSession([agent.account.address]);
      await expect(vault.write.revokeSession([agent.account.address])).to.be.rejectedWith("NoActiveSession");
    });

    it("freeze blocks all agent payments and requests; unfreeze restores", async () => {
      const { asAgent, vault, owner, merchant } = await loadFixture(deploy);
      await vault.write.setFrozen([true]);
      await expect(asAgent.write.pay([owner.account.address, merchant.account.address, usd("1"), inv("X")]))
        .to.be.rejectedWith("VaultFrozen");
      await expect(asAgent.write.requestPayment([owner.account.address, merchant.account.address, usd("50"), inv("Y")]))
        .to.be.rejectedWith("VaultFrozen");
      await vault.write.setFrozen([false]);
      await asAgent.write.pay([owner.account.address, merchant.account.address, usd("1"), inv("X")]);
    });

    it("an agent cannot use another owner's funds", async () => {
      const { asAgent, stranger, merchant } = await loadFixture(deploy);
      await expect(asAgent.write.pay([stranger.account.address, merchant.account.address, usd("1"), inv("X")]))
        .to.be.rejectedWith("NoActiveSession");
    });
  });

  describe("approval queue", () => {
    it("over-cap payments need owner approval", async () => {
      const { asAgent, vault, owner, merchant, token } = await loadFixture(deploy);
      await asAgent.write.requestPayment([owner.account.address, merchant.account.address, usd("120"), inv("BIG")]);
      expect(await vault.read.requestCount()).to.equal(1n);
      expect(await token.read.balanceOf([merchant.account.address])).to.equal(0n);
      await vault.write.approveRequest([0n]);
      expect(await token.read.balanceOf([merchant.account.address])).to.equal(usd("120"));
      await expect(vault.write.approveRequest([0n])).to.be.rejectedWith("RequestNotPending");
    });

    it("within-cap amounts must use pay()", async () => {
      const { asAgent, owner, merchant } = await loadFixture(deploy);
      await expect(asAgent.write.requestPayment([owner.account.address, merchant.account.address, usd("5"), inv("S")]))
        .to.be.rejectedWith("WithinCapUsePay");
    });

    it("only the owner can approve/reject; only the agent can cancel", async () => {
      const { asAgent, asStranger, vault, owner, merchant } = await loadFixture(deploy);
      await asAgent.write.requestPayment([owner.account.address, merchant.account.address, usd("50"), inv("R")]);
      await expect(asStranger.write.approveRequest([0n])).to.be.rejectedWith("NotRequestOwner");
      await expect(asStranger.write.rejectRequest([0n])).to.be.rejectedWith("NotRequestOwner");
      await expect(asStranger.write.cancelRequest([0n])).to.be.rejectedWith("NotRequestAgent");
      await vault.write.rejectRequest([0n]);
      await expect(vault.write.approveRequest([0n])).to.be.rejectedWith("RequestNotPending");
    });

    it("agent can cancel its pending request", async () => {
      const { asAgent, owner, merchant, vault } = await loadFixture(deploy);
      await asAgent.write.requestPayment([owner.account.address, merchant.account.address, usd("50"), inv("C")]);
      await asAgent.write.cancelRequest([0n]);
      await expect(vault.write.approveRequest([0n])).to.be.rejectedWith("RequestNotPending");
    });

    it("approval cannot double-pay an invoice already paid", async () => {
      const { asAgent, vault, owner, merchant } = await loadFixture(deploy);
      await asAgent.write.requestPayment([owner.account.address, merchant.account.address, usd("50"), inv("I")]);
      await asAgent.write.pay([owner.account.address, merchant.account.address, usd("5"), inv("I")]);
      await expect(vault.write.approveRequest([0n])).to.be.rejectedWith("InvoiceAlreadyPaid");
    });

    it("blocks duplicate open requests; allows a new one after rejection", async () => {
      const { asAgent, vault, owner, merchant } = await loadFixture(deploy);
      const args = [owner.account.address, merchant.account.address, usd("50"), inv("D")] as const;
      await asAgent.write.requestPayment([...args]);
      await expect(asAgent.write.requestPayment([...args])).to.be.rejectedWith("RequestAlreadyOpen");
      await vault.write.rejectRequest([0n]);
      await asAgent.write.requestPayment([...args]);
      expect(await vault.read.requestCount()).to.equal(2n);
    });

    it("requests can be queued before the owner tops up", async () => {
      const { asAgent, vault, owner, merchant, token } = await loadFixture(deploy);
      await asAgent.write.requestPayment([owner.account.address, merchant.account.address, usd("800"), inv("T")]);
      await expect(vault.write.approveRequest([0n])).to.be.rejectedWith("InsufficientBalance");
      await token.write.mint([owner.account.address, usd("500")]);
      await token.write.approve([vault.address, usd("500")]);
      await vault.write.deposit([usd("500")]);
      await vault.write.approveRequest([0n]);
      expect(await token.read.balanceOf([merchant.account.address])).to.equal(usd("800"));
    });
  });

  describe("gasless signed payments (EIP-712)", () => {
    const types = {
      PayIntent: [
        { name: "owner", type: "address" },
        { name: "merchant", type: "address" },
        { name: "amount", type: "uint256" },
        { name: "invoiceId", type: "bytes32" },
        { name: "deadline", type: "uint256" },
      ],
    } as const;

    async function sign(signer: any, vault: `0x${string}`, msg: any) {
      const chainId = await (await hre.viem.getPublicClient()).getChainId();
      return signer.signTypedData({
        domain: { name: "AllowanceVault", version: "1", chainId, verifyingContract: vault },
        types, primaryType: "PayIntent", message: msg,
      });
    }

    async function intent(f: Awaited<ReturnType<typeof deploy>>, over: Partial<any> = {}) {
      const deadline = BigInt(await time.latest()) + 600n;
      return { owner: f.owner.account.address, merchant: f.merchant.account.address, amount: usd("7"), invoiceId: inv("SIG-1"), deadline, ...over };
    }

    const args = (m: any, sig: `0x${string}`) => [m.owner, m.merchant, m.amount, m.invoiceId, m.deadline, sig] as const;

    it("merchant relays an agent-signed payment and pays the gas", async () => {
      const f = await loadFixture(deploy);
      const m = await intent(f);
      const sig = await sign(f.agent, f.vault.address, m);
      const asMerchant = await hre.viem.getContractAt("AllowanceVault", f.vault.address, { client: { wallet: f.merchant } });
      await asMerchant.write.payWithSig([...args(m, sig)]);
      expect(await f.token.read.balanceOf([f.merchant.account.address])).to.equal(usd("7"));
      const ev = await f.vault.getEvents.PaymentRelayed();
      expect(ev[0].args.agent).to.equal(getAddress(f.agent.account.address));
      expect(ev[0].args.relayer).to.equal(getAddress(f.merchant.account.address));
      expect(await f.vault.read.remainingToday([f.owner.account.address, f.agent.account.address])).to.equal(usd("18"));
    });

    it("rejects replay of the same signed intent", async () => {
      const f = await loadFixture(deploy);
      const m = await intent(f);
      const sig = await sign(f.agent, f.vault.address, m);
      await f.asStranger.write.payWithSig([...args(m, sig)]);
      await expect(f.asStranger.write.payWithSig([...args(m, sig)])).to.be.rejectedWith("InvoiceAlreadyPaid");
    });

    it("rejects expired intents", async () => {
      const f = await loadFixture(deploy);
      const m = await intent(f);
      const sig = await sign(f.agent, f.vault.address, m);
      await time.increase(601);
      await expect(f.asStranger.write.payWithSig([...args(m, sig)])).to.be.rejectedWith("IntentExpired");
    });

    it("tampering with the amount or merchant invalidates the signer", async () => {
      const f = await loadFixture(deploy);
      const m = await intent(f);
      const sig = await sign(f.agent, f.vault.address, m);
      // Recovered signer becomes a random address with no session.
      await expect(f.asStranger.write.payWithSig([...args({ ...m, amount: usd("9") }, sig)])).to.be.rejectedWith("NoActiveSession");
      await expect(f.asStranger.write.payWithSig([...args({ ...m, merchant: f.otherMerchant.account.address }, sig)])).to.be.rejectedWith("NoActiveSession");
    });

    it("signatures from non-agents or garbage are rejected", async () => {
      const f = await loadFixture(deploy);
      const m = await intent(f);
      const sig = await sign(f.stranger, f.vault.address, m);
      await expect(f.asStranger.write.payWithSig([...args(m, sig)])).to.be.rejectedWith("NoActiveSession");
      await expect(f.asStranger.write.payWithSig([...args(m, "0x1234")])).to.be.rejectedWith("InvalidSignature");
    });

    it("session caps, allowlist and freeze still apply", async () => {
      const f = await loadFixture(deploy);
      const big = await intent(f, { amount: usd("11"), invoiceId: inv("BIG") });
      await expect(f.asStranger.write.payWithSig([...args(big, await sign(f.agent, f.vault.address, big))])).to.be.rejectedWith("ExceedsPerTxCap");
      const bad = await intent(f, { merchant: f.otherMerchant.account.address, invoiceId: inv("BAD") });
      await expect(f.asStranger.write.payWithSig([...args(bad, await sign(f.agent, f.vault.address, bad))])).to.be.rejectedWith("MerchantNotAllowed");
      await f.vault.write.setFrozen([true]);
      const ok = await intent(f, { invoiceId: inv("OK") });
      await expect(f.asStranger.write.payWithSig([...args(ok, await sign(f.agent, f.vault.address, ok))])).to.be.rejectedWith("VaultFrozen");
    });

    it("a signature for one vault cannot be used on another (domain separation)", async () => {
      const f = await loadFixture(deploy);
      const other = await hre.viem.deployContract("AllowanceVault", [f.token.address, f.identity.address]);
      const m = await intent(f);
      const sig = await sign(f.agent, other.address, m); // signed for a different vault
      await expect(f.asStranger.write.payWithSig([...args(m, sig)])).to.be.rejectedWith("NoActiveSession");
    });
  });

  describe("ERC-8004 identity-bound sessions", () => {
    async function registered() {
      const f = await loadFixture(deploy);
      const [, , , , , newWallet] = await hre.viem.getWalletClients();
      // A second agent registers its own identity (owner of the NFT = its key).
      const idAsAgent = await hre.viem.getContractAt("IdentityRegistry", f.identity.address, { client: { wallet: f.stranger } });
      await idAsAgent.write.register(["data:application/json;base64,e30="]);
      const now = BigInt(await time.latest());
      await f.vault.write.grantSessionToAgent([1n, usd("10"), usd("25"), now + DAY, [f.merchant.account.address]]);
      return { ...f, idAsAgent, newWallet };
    }

    it("grants to the agent's ERC-8004 agentWallet and records the binding", async () => {
      const f = await registered();
      expect(await f.identity.read.getAgentWallet([1n])).to.equal(getAddress(f.stranger.account.address));
      expect(await f.vault.read.sessionAgentId([f.owner.account.address, f.stranger.account.address])).to.equal(1n);
      await f.asStranger.write.pay([f.owner.account.address, f.merchant.account.address, usd("3"), inv("ID-1")]);
      const ev = await f.vault.getEvents.SessionBoundToAgent({}, { fromBlock: 0n });
      expect(ev[0].args.agentId).to.equal(1n);
    });

    it("rejects unknown or wallet-less agents", async () => {
      const f = await registered();
      const now = BigInt(await time.latest());
      await expect(f.vault.write.grantSessionToAgent([99n, usd("1"), usd("1"), now + DAY, [f.merchant.account.address]])).to.be.rejectedWith("AgentHasNoWallet");
    });

    it("session dies if the identity is transferred (agentWallet cleared)", async () => {
      const f = await registered();
      await f.idAsAgent.write.transferFrom([f.stranger.account.address, f.newWallet.account.address, 1n]);
      expect(await f.identity.read.getAgentWallet([1n])).to.equal(zeroAddress);
      await expect(f.asStranger.write.pay([f.owner.account.address, f.merchant.account.address, usd("1"), inv("X")])).to.be.rejectedWith("AgentIdentityMismatch");
    });

    it("session dies if the agent unsets its wallet", async () => {
      const f = await registered();
      await f.idAsAgent.write.unsetAgentWallet([1n]);
      await expect(f.asStranger.write.pay([f.owner.account.address, f.merchant.account.address, usd("1"), inv("X")])).to.be.rejectedWith("AgentIdentityMismatch");
    });

    it("agentWallet rotation needs the new wallet's EIP-712 signature", async () => {
      const f = await registered();
      const pc = await hre.viem.getPublicClient();
      const deadline = BigInt(await time.latest()) + 600n;
      const domain = { name: "ERC8004IdentityRegistry", version: "1", chainId: await pc.getChainId(), verifyingContract: f.identity.address };
      const types = { SetAgentWallet: [{ name: "agentId", type: "uint256" }, { name: "newWallet", type: "address" }, { name: "owner", type: "address" }, { name: "deadline", type: "uint256" }] } as const;
      const message = { agentId: 1n, newWallet: f.newWallet.account.address, owner: f.stranger.account.address, deadline };
      const badSig = await f.stranger.signTypedData({ domain, types, primaryType: "SetAgentWallet", message });
      await expect(f.idAsAgent.write.setAgentWallet([1n, f.newWallet.account.address, deadline, badSig])).to.be.rejectedWith("InvalidWalletSignature");
      const sig = await f.newWallet.signTypedData({ domain, types, primaryType: "SetAgentWallet", message });
      await f.idAsAgent.write.setAgentWallet([1n, f.newWallet.account.address, deadline, sig]);
      expect(await f.identity.read.getAgentWallet([1n])).to.equal(getAddress(f.newWallet.account.address));
      // Old key no longer works for the identity-bound session.
      await expect(f.asStranger.write.pay([f.owner.account.address, f.merchant.account.address, usd("1"), inv("X")])).to.be.rejectedWith("AgentIdentityMismatch");
    });

    it("agentWallet is reserved in setMetadata; other metadata works", async () => {
      const f = await registered();
      await expect(f.idAsAgent.write.setMetadata([1n, "agentWallet", "0x01"])).to.be.rejectedWith("ReservedKey");
      await f.idAsAgent.write.setMetadata([1n, "category", toHex("procurement")]);
      expect(await f.identity.read.getMetadata([1n, "category"])).to.equal(toHex("procurement"));
      const idAsOther = await hre.viem.getContractAt("IdentityRegistry", f.identity.address, { client: { wallet: f.agent } });
      await expect(idAsOther.write.setMetadata([1n, "category", "0x00"])).to.be.rejectedWith("NotAuthorized");
    });

    it("re-granting with a plain address removes the identity binding", async () => {
      const f = await registered();
      const now = BigInt(await time.latest());
      await f.vault.write.grantSession([f.stranger.account.address, usd("5"), usd("5"), now + DAY, [f.merchant.account.address]]);
      expect(await f.vault.read.sessionAgentId([f.owner.account.address, f.stranger.account.address])).to.equal(0n);
    });
  });

  describe("ERC-8004 reputation", () => {
    async function withAgent() {
      const f = await loadFixture(deploy);
      const idAsAgent = await hre.viem.getContractAt("IdentityRegistry", f.identity.address, { client: { wallet: f.agent } });
      await idAsAgent.write.register(["ipfs://agent"]);
      const repAs = async (w: any) => hre.viem.getContractAt("ReputationRegistry", f.reputation.address, { client: { wallet: w } });
      return { ...f, repAs };
    }

    it("merchants rate agents; summary averages and filters by tag", async () => {
      const f = await withAgent();
      const m1 = await f.repAs(f.merchant), m2 = await f.repAs(f.otherMerchant);
      await m1.write.giveFeedback([1n, 100n, 0, "payment", "x402", "/api/a", "", "0x" + "00".repeat(32) as `0x${string}`]);
      await m2.write.giveFeedback([1n, 80n, 0, "payment", "x402", "", "", "0x" + "00".repeat(32) as `0x${string}`]);
      await m2.write.giveFeedback([1n, 10n, 0, "other", "", "", "", "0x" + "00".repeat(32) as `0x${string}`]);
      const clients = await f.reputation.read.getClients([1n]);
      expect(clients).to.have.length(2);
      const [count, value, dec] = await f.reputation.read.getSummary([1n, clients, "payment", ""]);
      expect(count).to.equal(2n);
      expect(value).to.equal(90n * 10n ** 18n);
      expect(dec).to.equal(18);
      await m2.write.revokeFeedback([1n, 1n]);
      const [c2, v2] = await f.reputation.read.getSummary([1n, clients, "payment", ""]);
      expect(c2).to.equal(1n);
      expect(v2).to.equal(100n * 10n ** 18n);
    });

    it("NewFeedback log decodes exactly per the ERC-8004 event ABI", async () => {
      const f = await withAgent();
      const m1 = await f.repAs(f.merchant);
      const hash = keccak256(toHex("receipt"));
      await m1.write.giveFeedback([1n, -25n, 1, "payment", "x402", "/api/market-report", "ipfs://fb", hash]);
      const [ev] = await f.reputation.getEvents.NewFeedback({}, { fromBlock: 0n });
      expect(ev.args.agentId).to.equal(1n);
      expect(ev.args.clientAddress).to.equal(getAddress(f.merchant.account.address));
      expect(ev.args.feedbackIndex).to.equal(1n);
      expect(ev.args.value).to.equal(-25n);
      expect(ev.args.valueDecimals).to.equal(1);
      expect(ev.args.indexedTag1).to.equal(keccak256(toHex("payment")));
      expect(ev.args.tag1).to.equal("payment");
      expect(ev.args.tag2).to.equal("x402");
      expect(ev.args.endpoint).to.equal("/api/market-report");
      expect(ev.args.feedbackURI).to.equal("ipfs://fb");
      expect(ev.args.feedbackHash).to.equal(hash);
      const [v, d, t1, t2, revoked] = await f.reputation.read.readFeedback([1n, f.merchant.account.address, 1n]);
      expect([v, d, t1, t2, revoked]).to.deep.equal([-25n, 1, "payment", "x402", false]);
    });

    it("agents cannot rate themselves; unknown agents rejected", async () => {
      const f = await withAgent();
      const self = await f.repAs(f.agent);
      const z = ("0x" + "00".repeat(32)) as `0x${string}`;
      await expect(self.write.giveFeedback([1n, 100n, 0, "", "", "", "", z])).to.be.rejectedWith("SelfFeedback");
      const m = await f.repAs(f.merchant);
      await expect(m.write.giveFeedback([7n, 100n, 0, "", "", "", "", z])).to.be.rejectedWith("UnknownAgent");
      await expect(m.write.giveFeedback([1n, 100n, 19, "", "", "", "", z])).to.be.rejectedWith("BadDecimals");
      await expect(f.reputation.read.getSummary([1n, [], "", ""])).to.be.rejectedWith("EmptyClientList");
    });
  });
});
