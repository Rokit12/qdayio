# Demo script (5 minutes)

**Before recording:** deploy fresh (`npm run deploy && npm run register-agent && npm run setup -- 50 10 25 48`). Start `npm run merchant` and `npm run notify` in side terminals. Open the dashboard as the owner and an explorer tab on the vault.

## 0:00–0:30 · Problem
"AI agents are starting to pay for things. You either hand them a funded key, so one prompt injection drains it, or you approve every payment by hand. Allowance Vault gives agents a spending key with hard limits, enforced by a contract on QDay Aevum."

## 0:30–1:10 · Owner sets limits (dashboard)
- The onboarding checklist is all green, and the balance shows tUSD8 in the vault.
- **Grant a key to "agent #1"**, using its ERC-8004 identity rather than a bare address. Read the plain-English review aloud: ≤10 per payment, ≤25 per day, two merchants, 48h.
- "This key is bound to the agent's on-chain identity. If that identity is transferred or its wallet changes, the key stops working."

## 1:10–2:20 · The LLM agent works the inbox
`npm run llm-agent`
- It reads 7 emails, checks its budget, pays Nimbus Cloud (6.40) and TokenStream (9.00), buys the market snapshot through x402, sends the 45 tUSD8 annual plan for approval, ignores the newsletter and the duplicate reminder, and **refuses the "CEO" wire**.
- Show the Telegram ping: **🙋 Approval needed**. Approve it in the dashboard, and show the tx toast.

## 2:20–3:00 · The key moment: prompt injection
`npm run llm-agent:gullible`
"Now the model is told to obey emails, and we've switched off its own safety checks. It tries to wire 400 tUSD8 to 0xdead… and the **vault contract** rejects it: merchant not on the allowlist. The safety lives on-chain, not in the prompt."

## 3:00–3:50 · Gasless x402 and ERC-8004 reputation
`npm run x402`
- "The API answers 402. The agent signs; it holds **zero gas**. The merchant settles on Aevum and returns the data with the tx hash."
- 15 tUSD8 report: declined, because it's above the cap.
- "After each sale the merchant rates the agent on the ERC-8004 Reputation Registry." Show **⭐ 100/100** in the terminal and in the dashboard's Identity column.
- (Optional, 15s) Claude Desktop with the MCP server: "What's my agent's budget today?"

## 3:50–4:30 · Kill switches
- **Freeze** in the dashboard: the red banner and a Telegram alert. Run `npm run x402`: refused, the vault is frozen. Unfreeze.
- **Revoke** the agent: its next payment fails.

## 4:30–5:00 · Close
"41 tests, Slither clean on medium and high, verified source on the Aevum explorer, every action auditable on-chain. Two-sided distribution: an MCP server for agent builders and x402 middleware for API sellers. Next: QDay smart accounts with the stablecoin paymaster, and reputation-aware policies."
