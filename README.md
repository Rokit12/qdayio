# 🔐 Allowance Vault: spending controls for AI agents on QDay Aevum

> Let AI agents pay invoices and x402 paywalls in **tUSD8** without handing them your wallet.
> Every limit is enforced **on-chain**, so a buggy, compromised or prompt-injected agent cannot overspend.

Built for **Aevum Builder Challenge #1** on the QDay Aevum testnet (chain `44005`).

| | |
|---|---|
| **Network** | QDay Aevum testnet · chain ID `44005` (`0xABE5`) |
| **RPC** | `https://rpc-test.qday.info` |
| **Explorer** | `https://explorer-test.qday.info` |
| **Settlement token** | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals) |
| **AllowanceVault** | [`0x79af8e1901452ad96ff8b7556ea5255b5aca170b`](https://explorer-test.qday.info/address/0x79af8e1901452ad96ff8b7556ea5255b5aca170b#code) ✅ verified |
| **ERC-8004 Identity Registry** | [`0x8dc046c9270b83b8cdc907e50ddd03092e06be55`](https://explorer-test.qday.info/address/0x8dc046c9270b83b8cdc907e50ddd03092e06be55#code) ✅ verified |
| **PQTreasury** (quantum-safe owner) | [`0x8d3db3befaa9ed8b04f202c331c9cb53cf1156a1`](https://explorer-test.qday.info/address/0x8d3db3befaa9ed8b04f202c331c9cb53cf1156a1#code) ✅ verified · [dashboard view](https://rokit12.github.io/qdayio/?owner=0x8d3db3befaa9ed8b04f202c331c9cb53cf1156a1) |
| **ERC-8004 Reputation Registry** | [`0x43cd77d0574fdfddd330af0df3cf71b68131380d`](https://explorer-test.qday.info/address/0x43cd77d0574fdfddd330af0df3cf71b68131380d#code) ✅ verified |
| **Demo agent** | ERC-8004 agent `#1` · wallet [`0xE302307F91bB86E47AA4052b23e3b10Ba62ae201`](https://explorer-test.qday.info/address/0xE302307F91bB86E47AA4052b23e3b10Ba62ae201) · [registration tx](https://explorer-test.qday.info/tx/0x69a67bca9e0ec3316503a6d44c997f93b8a154ab151ffb18ab6ad3b5e068903f) |
| **Demo video** | **[youtube.com/watch?v=FwX2NJB0q9g](https://www.youtube.com/watch?v=FwX2NJB0q9g)** (3:22, live Aevum testnet footage, incl. the quantum-safe treasury) |
| **Live dashboard** | **[rokit12.github.io/qdayio](https://rokit12.github.io/qdayio/)** (reads the live testnet; connect MetaMask as owner to act) |

## 📑 Table of contents

1. [On-chain proof (Aevum testnet)](#on-chain-proof-aevum-testnet)
2. [Why](#why)
3. [What's inside](#whats-inside)
4. [Architecture](#architecture)
   - [x402 gasless payment](#x402-gasless-payment)
   - [Payment decision flow](#payment-decision-flow)
5. [Quick start](#quick-start)
   - [Docker (judges)](#docker-judges)
   - [Rehearse offline](#rehearse-offline)
6. [Quantum-safe treasury](#quantum-safe-treasury)
7. [Using it from any AI assistant (MCP)](#using-it-from-any-ai-assistant-mcp)
8. [Accepting agent payments (merchant middleware)](#accepting-agent-payments-merchant-middleware)
9. [Platform integration](#platform-integration)
   - [Contract API](#contract-api)
   - [x402 wire format](#x402-wire-format)
10. [Security](#security)
11. [Known constraints](#known-constraints)
12. [Roadmap](#roadmap)
13. [Business model](#business-model)
14. [Tech stack](#tech-stack)
15. [License](#license)

**More docs:** [Post-quantum design](docs/POST_QUANTUM.md) · [Threat model](docs/SECURITY.md) · [Static analysis](docs/SLITHER.md)


### On-chain proof (Aevum testnet)

Demo amounts are scaled 100× down to fit the faucet's 1 tUSD8.

| Action | Transaction |
|---|---|
| 🏦 Owner deposits 1 tUSD8 into the vault | [`0x8f30ccf6…`](https://explorer-test.qday.info/tx/0x8f30ccf67b17ca83e9cff81398dbeba6a544dfcedc0c77e2d5a593074862aa50) |
| 🔑 Key granted to ERC-8004 agent #1 (≤0.10/payment, ≤0.25/day, 2 merchants, 48h) | [`0x6fab5181…`](https://explorer-test.qday.info/tx/0x6fab5181bb6aec1ac721617c37666896270a0546e69bfed6c5e3e8f788e31dbf) |
| 💸 Autonomous payment within limits (0.045 tUSD8) | [`0xb03e5ff0…`](https://explorer-test.qday.info/tx/0xb03e5ff0859b42dbf742b76bd06262f2bc75b144e9b81c8cd6e2cdee5d5f54e5) |
| 🙋 Over-cap invoice becomes an approval request (0.45 tUSD8) | [`0xa658f9ec…`](https://explorer-test.qday.info/tx/0xa658f9ec8dcf0692f27e1f28fac290a9b96fedb302531e32099adca61632f594) |
| 🛡️ Prompt-injected payment to 0x…dEaD **reverted by the vault** (merchant not allowlisted) | [`0xe3ee20b9…`](https://explorer-test.qday.info/tx/0xe3ee20b90b44b3e1f0db2b49c5642d4b80ec87aed888ede32887f98d7016d1ee) |
| ⚡ Gasless x402 payment settled by the merchant (agent paid 0 gas) | [`0xb849a53f…`](https://explorer-test.qday.info/tx/0xb849a53f5114ad435661bc1846c91b9bbb9ff3cf5eedfe03e41e90b3fae097d8) |
| ⭐ Merchant rates agent #1 in the ERC-8004 Reputation Registry | [`0x781dd0b2…`](https://explorer-test.qday.info/tx/0x781dd0b248a2bab892fcd1744cf922d776431483e06784b2f3924a7e323ae2b2) |
| ✅ Owner approves the 0.45 tUSD8 request | [`0x69ee82fc…`](https://explorer-test.qday.info/tx/0x69ee82fcf3c3b736e45c89a444300f7f262c8a70ee00e4baae2c269eeb141fde) |
| 🔏 **Quantum-safe owner** approves a request (Lamport key #4) | [`0x54b8ca83…`](https://explorer-test.qday.info/tx/0x54b8ca83a7bff6590fd18efb1da84b66602041c1d45891076e79aeff775aab36) |
| 🛡️ **Forged quantum-safe owner action reverted** (`BadSignature`) | [`0xcc8b7275…`](https://explorer-test.qday.info/tx/0xcc8b7275da3843a865f12d631586b09f3be5d1db9c50afacbfc44803f77c2528) |
| ⛔ Owner freezes every agent | [`0xe9770ec1…`](https://explorer-test.qday.info/tx/0xe9770ec1fd68d4de5c5e26b47d7531e0317adecfef47310902a2cd76437c0c8e) |

---

## Why

AI agents are starting to buy things: API credits, hosting, data feeds. Today you either hand an agent a funded key (one prompt injection and it's drained) or you approve every payment by hand (and lose the point of an agent).

**Allowance Vault gives agents a spending key with hard limits, enforced by a contract.** The agent holds a capability, not funds.

## What's inside

| Layer | What it does |
|---|---|
| **Quantum-safe treasury (PQTreasury)** | The owner's powers are authorised by **Lamport hash-based signatures** that resist quantum attacks. Agents keep cheap capped keys; a classical guardian can only freeze. [Details](docs/POST_QUANTUM.md) |
| **AllowanceVault.sol** | Session keys with a per-payment cap, rolling 24h cap, merchant allowlist and expiry. An approval queue for over-cap payments. Instant revoke, emergency freeze, invoice replay protection |
| **Gasless payments (EIP-712)** | The agent signs a `PayIntent`; anyone (usually the merchant) relays `payWithSig`. The agent needs **zero gas** |
| **x402 paywall** | HTTP 402 → agent signs → merchant settles on Aevum → data. Shipped as a drop-in **Express/Node middleware** |
| **ERC-8004 identity & reputation** | Agents register on-chain. Sessions are **bound to the identity**: if the agent rotates its wallet or the identity changes hands, the key dies. Merchants post on-chain **payment reputation** after each x402 sale |
| **LLM procurement agent** | Any OpenAI-compatible LLM with tool calling reads a messy inbox (invoices, spam, a CEO-fraud injection) and pays the right things |
| **MCP server** | Any MCP-capable AI assistant (desktop apps, IDE assistants, agent frameworks) can spend safely through the vault |
| **Owner dashboard** | One static page: onboarding checklist, deposits, permission review, approvals, revoke, freeze, identity and reputation, on-chain activity |
| **Telegram alerts** | Approval requests, payments, low budget, freezes. The bot holds no keys |

---

## Architecture

```mermaid
flowchart LR
  subgraph Owner["👤 Owner"]
    D[Dashboard<br/>web/index.html]
    TG[Telegram alerts]
  end
  subgraph Agents["🤖 Agents (session key only)"]
    LLM[LLM agent<br/>tool calling]
    MCP[MCP server<br/>any assistant]
    CLI[Invoice agent<br/>x402 client]
  end
  subgraph Aevum["⛓️ QDay Aevum testnet · 44005"]
    V[AllowanceVault]
    T[tUSD8]
    ID[ERC-8004<br/>IdentityRegistry]
    REP[ERC-8004<br/>ReputationRegistry]
  end
  subgraph Merchant["🏪 Merchant API"]
    MW[x402 middleware]
  end
  D -- deposit / grant / approve / revoke / freeze --> V
  LLM & MCP & CLI -- "core.mjs: pre-flight checks" --> V
  LLM & MCP & CLI -- "GET → 402 → signed X-PAYMENT" --> MW
  MW -- "payWithSig (merchant pays gas)" --> V
  MW -- giveFeedback --> REP
  V -- "agentWallet check" --> ID
  V <--> T
  V -. events .-> D & TG
```

### x402 gasless payment

```mermaid
sequenceDiagram
  participant A as 🤖 Agent (0 gas)
  participant M as 🏪 Merchant (x402 middleware)
  participant V as AllowanceVault
  participant R as ERC-8004 Reputation
  A->>M: GET /api/market-report
  M-->>A: 402 {price, payTo, vault, invoiceId, expiresAt}
  A->>V: read caps / allowlist / budget (policy)
  A->>A: sign EIP-712 PayIntent
  A->>M: GET + X-PAYMENT (intent, signature, agentId)
  M->>V: payWithSig()  → PaymentExecuted
  M-->>A: 200 data + X-PAYMENT-RESPONSE {txHash}
  M->>R: giveFeedback(agentId, 100, "payment", "x402")
```

### Payment decision flow

```mermaid
flowchart TD
  I[Invoice / 402] --> A{Already paid?}
  A -- yes --> SKIP[Skip]
  A -- no --> B{Merchant allowlisted?}
  B -- no --> BLOCK[Refuse]
  B -- yes --> C{≤ per-payment cap?}
  C -- no --> REQ[Approval request → owner]
  C -- yes --> E{≤ today's budget?}
  E -- no --> DEFER[Defer]
  E -- yes --> PAY[Pay]
```

The agent runs these checks first so it fails gracefully; **the contract re-checks everything** so it fails safely.

---

## Quick start

### Prerequisites
- Node.js 18+ (tested on 22), a wallet with **tQDAY** ([faucet](https://faucet.qday.info/en): 5/day) and **tUSD8**, and MetaMask

### 1. Install and configure
```bash
npm install
cp .env.example .env
npm run keys          # prints AGENT_PRIVATE_KEY, MERCHANT_A_PRIVATE_KEY, MERCHANT_B → paste into .env
```
Fund the **owner**, **agent** and **merchant A** addresses with tQDAY.

| Variable | Required | Description |
|---|---|---|
| `OWNER_PRIVATE_KEY` | yes | Deploys, deposits, grants and approves |
| `AGENT_PRIVATE_KEY` | yes | The agent's session key |
| `MERCHANT_A_PRIVATE_KEY` | yes | Runs the x402 server and relays payments |
| `MERCHANT_B` | yes | A second allowlisted payee |
| `AEVUM_RPC_URL`, `TUSD8_ADDRESS` | no | Defaults to the Aevum testnet values above |
| `IDENTITY_REGISTRY`, `REPUTATION_REGISTRY` | no | Reuse existing ERC-8004 registries |
| `LLM_API_KEY` (+`LLM_BASE_URL`, `LLM_MODEL`) | LLM agent | Any OpenAI-compatible chat API |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | alerts | Dry-run (console) if unset |
| `MERCHANT_URL`, `MERCHANT_PORT`, `DASHBOARD_URL`, `VAULT_OWNER`, `AGENT_ID` | no | See `.env.example` |

### 2. Test, deploy, verify
```bash
npm test                 # 50 tests
npm run deploy           # registries (or reuses canonical ERC-8004) + vault → deployments/aevum.json
# then run the verify commands it prints
```

### 3. Register the agent and grant it a key
```bash
npm run register-agent           # ERC-8004 identity for the agent (idempotent)
npm run setup -- 50 10 25 48     # deposit 50 · ≤10/payment · ≤25/day · 48h · bound to the identity
```

### 4. Run the agents
```bash
npm run agent                # rule-based invoice agent
npm run agent:naive          # obeys injected invoice text; the vault blocks it

npm run merchant             # terminal 2: x402 API on :8402
npm run x402                 # gasless x402 purchases + ERC-8004 reputation

npm run llm-agent            # LLM reads agent/inbox.json and pays what's legitimate
npm run llm-agent:gullible   # LLM told to obey emails, local checks off: the contract stops the 400 tUSD8 wire
```

### 5. Owner tools
```bash
npm run dashboard            # http://localhost:5173 (connect MetaMask as owner)
npm run notify               # Telegram alerts (console dry-run without a token)
```

### Docker (judges)
```bash
docker compose run --rm test                     # 50 tests, no keys needed
docker compose run --rm cli npm run deploy       # with .env filled in
docker compose up -d merchant dashboard notify
docker compose run --rm cli npm run x402
```

### Rehearse offline
```bash
npm run local:node            # local chain pretending to be 44005
# with AEVUM_RPC_URL=http://127.0.0.1:8545 and Hardhat's default keys in .env:
npm run local:mock            # 6-decimal mock token → set TUSD8_ADDRESS
npm run deploy && npm run register-agent && npm run setup && npm run agent
```

---

## Quantum-safe treasury

Owner actions go through `PQTreasury`, authorised by **Lamport one-time signatures** (keccak256 only, quantum-resistant) on a key chain. Anyone can relay an action; the relayer gains nothing. A classical guardian can **only** freeze agents.

```bash
npm run pq -- deploy && npm run pq -- fund 0.30 && npm run pq -- deposit 0.30
npm run pq -- allow-freeze && npm run pq -- grant 1 0.05 0.12 48
VAULT_OWNER=<treasury> npm run agent
npm run pq -- approve <id>   ·   npm run pq -- panic   ·   npm run pq -- unfreeze
```
Design, costs (~0.5M gas ≈ 0.0005 tQDAY per action) and live proof: [docs/POST_QUANTUM.md](docs/POST_QUANTUM.md).

## Using it from any AI assistant (MCP)

Add to your MCP client's server configuration:

```json
{
  "mcpServers": {
    "allowance-vault": {
      "command": "node",
      "args": ["/absolute/path/to/aevum-allowance-vault/mcp/server.mjs"]
    }
  }
}
```

| Tool | Description |
|---|---|
| `get_spending_status` *(read-only)* | Caps, today's budget, expiry, freeze state, allowlisted merchants |
| `pay_invoice` | Pays within limits, escalates over-cap to the owner, defers over budget, refuses non-allowlisted merchants |
| `fetch_paid_resource` | GETs a URL; pays an x402 paywall gaslessly if the price fits the limits and `max_price` |
| `get_agent_reputation` *(read-only)* | The agent's ERC-8004 payment score |

The server reads `.env` from the repo root and logs only to stderr. Then just ask: *"What's my agent budget today?"* or *"Buy the market report at http://localhost:8402/api/market-report, max 1 tUSD8."*

## Accepting agent payments (merchant middleware)

```js
import express from "express";
import { createPaywall } from "./merchant/x402-middleware.mjs";

const app = express();
app.use(createPaywall({
  deployment,                 // deployments/aevum.json
  signer,                     // viem wallet client: receives tUSD8, relays, pays gas
  routes: { "/api/report": { price: 250_000n, description: "Daily report" } },  // 0.25 tUSD8
}));
app.get("/api/report", (req, res) => res.json({ report: "…", paidTx: req.x402.txHash }));
```

The middleware issues single-use invoices, verifies amount and payee, relays `payWithSig`, confirms the `PaymentExecuted` event **in the receipt**, posts ERC-8004 feedback, and sets `X-PAYMENT-RESPONSE`. It works with Express or plain `node:http`.

---

## Platform integration

| QDay / Aevum piece | How it's used |
|---|---|
| **Aevum testnet (EVM, 44005)** | Vault and ERC-8004 registries deployed and verified; all state on-chain |
| **tUSD8** | The only settlement asset; 6-decimal math throughout |
| **x402 (agent payments)** | HTTP 402 with the `allowance-vault-eip712` scheme; gasless for agents |
| **ERC-8004** | Identity Registry (ERC-721, `register`, `getAgentWallet`, EIP-712 `setAgentWallet`) and Reputation Registry (`giveFeedback`, `getSummary`, `revokeFeedback`…). Deploy uses canonical registries if present on 44005, otherwise deploys spec-following ones |
| **Session keys & spending limits** | Contract-level sessions, bound to ERC-8004 identities |
| **Explorer (Blockscout)** | Source verification; every CLI, dashboard and Telegram action links to its tx |

### Contract API

```solidity
// Owner
deposit(uint256) · withdraw(uint256) · setFrozen(bool)
grantSession(address agent, uint128 perTxCap, uint128 dailyCap, uint64 expiry, address[] merchants)
grantSessionToAgent(uint256 erc8004AgentId, uint128 perTxCap, uint128 dailyCap, uint64 expiry, address[] merchants)
revokeSession(address agent) · approveRequest(uint256) · rejectRequest(uint256)

// Agent
pay(address owner, address merchant, uint256 amount, bytes32 invoiceId)
requestPayment(address owner, address merchant, uint256 amount, bytes32 invoiceId) · cancelRequest(uint256)

// Anyone, with the agent's EIP-712 signature
payWithSig(address owner, address merchant, uint256 amount, bytes32 invoiceId, uint256 deadline, bytes signature)

// Views
remainingToday · isMerchantAllowed · sessions · sessionAgentId · invoicePaid · requestOpen · requests · domainSeparator
```

EIP-712: `PayIntent(address owner,address merchant,uint256 amount,bytes32 invoiceId,uint256 deadline)`, domain `{name: "AllowanceVault", version: "1", chainId: 44005, verifyingContract: vault}`.

**Events:** `Deposited`, `Withdrawn`, `SessionGranted`, `SessionBoundToAgent`, `SessionRevoked`, `FrozenSet`, `PaymentExecuted` (`requestId = 2²⁵⁶-1` means autonomous), `PaymentRelayed`, `PaymentRequested`, `PaymentRequestResolved`.

### x402 wire format
402 body: `{x402Version: 1, accepts: [{scheme: "allowance-vault-eip712", network: "qday-aevum-testnet", chainId: 44005, asset, maxAmountRequired, payTo, vault, invoiceId, expiresAt, resource, description, extra: {erc8004: {...}}}]}`
`X-PAYMENT` = base64 JSON `{owner, merchant, amount, invoiceId, deadline, signature, agentId}`
`X-PAYMENT-RESPONSE` = base64 JSON `{success, txHash, explorer, block, agent, owner, amount, invoiceId}`

---

## Security

- Full threat model (22 threats): [docs/SECURITY.md](docs/SECURITY.md)
- Static analysis: [docs/SLITHER.md](docs/SLITHER.md). **0 medium/high**; CI fails on any medium or high finding
- **50 tests** (incl. 9 for the quantum-safe treasury: forgery, tampering, replay, key rotation, guardian scope, end-to-end with the vault): caps, window reset, allowlist, expiry, replay, revoke and allowlist wipe, freeze, cross-owner isolation, the approval queue, signed payments (relay, replay, expiry, tampering, forged signers, domain separation), identity-bound sessions (transfer, unset, wallet rotation), reputation (averaging, tags, revocation, self-feedback, exact event decoding)
- **Prompt-injection demo is real:** `llm-agent:gullible` turns off the agent's own checks; the contract alone stops the wire

## Known constraints
- QDay's native smart-account and paymaster addresses and its SDK weren't published at build time, so session keys live in the vault contract.
- OpenZeppelin is pinned to 5.0.2 with the `paris` EVM target (newer OpenZeppelin uses the Cancun-only `mcopy`).
- Aevum's RPC caps `eth_getLogs` at 1,000 blocks; all history reads are chunked (`getLogsChunked`).
- If canonical ERC-8004 registries aren't on Aevum, ours follow the spec's Identity and Reputation interfaces; the Validation Registry (still in revision upstream) is not included.
- The invoice agent's inbox is a JSON file standing in for email or an accounts-payable feed.

## Roadmap
1. **QDay smart accounts and the stablecoin paymaster:** move the session logic into an ERC-4337 module once the addresses are published.
2. **QDay's official x402 facilitator** and mapping onto the standard `exact` scheme.
3. **Reputation-aware policies:** merchants require a minimum ERC-8004 score; owners auto-allowlist highly rated merchants.
4. **Validation Registry** hooks for high-value purchases.
5. Category budgets, subscriptions, a multi-approver owner.
6. **Mainnet (Q1 2027):** audit, then launch as hosted "agent wallets" for teams.

## Business model
"Corporate cards for AI agents":
- Free on testnet and at low volume
- 0.1–0.3% on agent-settled volume, or a team SaaS tier (policy templates, multi-approver, exports, alerts)
- **Distribution on two sides:** the MCP server and SDK for agent builders, and the x402 middleware for API sellers. Every merchant that accepts it brings agents, and the reverse

## Tech stack
Solidity 0.8.24 · OpenZeppelin 5.0.2 · Lamport hash-based signatures · ERC-8004 · EIP-712 · x402 · MCP · Hardhat · viem · Node.js · LLM tool calling · vanilla HTML/JS · Telegram Bot API · Slither · Docker · GitHub Actions

## License
MIT
