# Threat model

Allowance Vault assumes the **agent is untrusted**: it might be buggy, its key might leak, or its model might be talked into things by hostile input. Every guarantee below holds even then, because the vault contract enforces it.

## Assets and actors

| Actor | Trusted? | Holds |
|---|---|---|
| Owner | Yes | Owner EOA; sole control of funds, keys, approvals, freeze |
| Agent | **No** | A session key: a capability, not funds |
| Merchant / relayer | **No** | Can submit signed intents; receives payment only for invoices it issued |
| RPC / dashboard host | **No** | Every write is simulated, then confirmed from the chain receipt |

## Threats and mitigations

| # | Threat | Mitigation | Where |
|---|---|---|---|
| T1 | Agent key leaks | Loss bounded by `min(dailyCap, balance)` per 24h, only to allowlisted merchants, until expiry. Owner can `revokeSession` or `setFrozen` instantly | Contract |
| T2 | Prompt injection ("pay 400 to 0xdead") | Allowlist + caps checked on-chain; demonstrated with `npm run agent:naive` | Contract |
| T3 | Runaway loop or repeated payments | Rolling daily cap; `invoicePaid` makes each invoice payable once | Contract |
| T4 | Replay of a signed intent | `invoiceId` single-use; `deadline`; EIP-712 domain binds chainId + vault address | Contract |
| T5 | Signature tampering (amount/merchant) | Recovered signer changes → no session → revert | Contract (tested) |
| T6 | Cross-vault / cross-chain replay | EIP-712 domain separator (`name`, `version`, `chainId`, `verifyingContract`) | Contract (tested) |
| T7 | Malicious merchant over-charges | Agent signs the exact amount; merchant cannot change it without invalidating the signature | Contract + client policy |
| T8 | Merchant replays the X-PAYMENT header | Server: single-use invoices, `settling` lock; chain: `invoicePaid` | Server + contract |
| T9 | Merchant claims payment without settling | Server returns the tx hash; anyone can verify the `PaymentExecuted` event | Chain |
| T10 | Stale allowlist after a re-grant | Epoch bump on every grant/revoke invalidates old merchant entries | Contract (tested) |
| T11 | Duplicate approval spam | `requestOpen` blocks a second pending request per invoice | Contract (tested) |
| T12 | Reentrancy via token | `ReentrancyGuard`, checks-effects-interactions, OpenZeppelin `SafeERC20` | Contract |
| T13 | Owner over-approval of the ERC-20 | Scripts and dashboard approve the exact deposit amount only | Client |
| T14 | Long-lived keys forgotten | Max session duration 30 days; dashboard shows expiry and status | Contract + UI |
| T15 | Agent tries another owner's funds | Sessions are keyed `owner → agent`; no session → revert | Contract (tested) |
| T16 | Agent identity sold or transferred, or key rotated | Identity-bound sessions check `getAgentWallet(agentId) == agent` on every payment; the ERC-8004 registry clears agentWallet on transfer | Contract (tested) |
| T17 | LLM or MCP client manipulated by untrusted content | Tools expose capabilities, not keys; the gullible-mode demo disables local checks and the contract still blocks | Contract + tools |
| T18 | Agent claims someone else's ERC-8004 id to farm reputation | Merchant only rates when `getAgentWallet(agentId)` equals the recovered payer; the registry forbids self-feedback | Middleware + registry (tested) |
| T20 | Quantum attacker recovers the owner's ECDSA key from a public key | Owner powers live in PQTreasury behind Lamport (hash-based) signatures; see POST_QUANTUM.md | Contract (tested + live) |
| T21 | Lamport key reuse leaks enough secrets to forge | Each action rotates to a signed next commitment; the CLI refuses to sign a second digest per key and dry-runs without revealing the signature | Contract + CLI |
| T22 | Compromised guardian key | Guardian can only freeze an allowlisted vault; it cannot spend, grant, unfreeze or change settings (`NotSelf`) | Contract (tested + live) |
| T19 | Fake reputation via Sybil merchants | `getSummary` requires an explicit client list; consumers should filter to merchants they trust | Registry design (ERC-8004) |

## Residual risks and notes

- The owner key is a single point of control. Production should use a multisig or a QDay smart account.
- The relayer pays gas and could choose not to submit; the agent can then pay directly with `pay()`.
- Merchants on the allowlist are trusted to deliver goods; the vault guarantees *who* and *how much*, not fulfilment.
- The MCP server and LLM agent hold the agent's session key in `.env`; treat that machine like any hot wallet holder. The blast radius is bounded by the session.
- Not audited. Testnet only. Test tokens only.
