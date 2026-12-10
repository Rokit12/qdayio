# Quantum-safe treasury (PQTreasury)

QDay is a post-quantum chain. Allowance Vault adds a **post-quantum owner account** on top: the treasury that owns a vault balance is controlled by **Lamport one-time signatures**, which rely only on keccak256 and resist attacks by quantum computers, unlike ECDSA.

## Split of powers

| Who | Key type | Can do |
|---|---|---|
| **Owner** (PQTreasury) | Lamport hash-based, one-time, key chain | Deposit, withdraw, grant/revoke agent keys, approve over-cap payments, unfreeze, change guardian |
| **Agent** | ECDSA session key (fast, cheap) | Pay within caps, allowlist and expiry; request approval |
| **Guardian** | ECDSA (optional) | **Only** freeze agents on an allowlisted vault: never spend, grant or unfreeze |
| **Relayer** | anything | Submit a Lamport-signed action and pay its gas; gains no power |

A broken agent key is bounded by its session (daily cap, allowlist, expiry, revocable). The **owner** powers (moving the treasury, granting keys) sit behind quantum-safe signatures.

## How it works

- Public key `k`: 256 pairs `pk[i][b] = keccak256(sk[i][b])`, derived from a secret seed and index `k`.
- On-chain the treasury stores one 32-byte **commitment** to the current key: `acc = keccak(acc ‖ pk[i][0] ‖ pk[i][1])` over all 256 pairs.
- The owner signs `digest = keccak(domain, chainId, treasury, nonce, target, value, keccak(data), nextCommitment)`: it reveals `sk[i][bit_i]` and supplies the other half's public hash.
- The contract rebuilds the commitment from the signature. On a match it **rotates to `nextCommitment`** (also signed), bumps the nonce, then performs the call.
- Each key is used once. The CLI keeps a lock file and **never signs two different digests with one key**. It dry-runs the inner call as the treasury (`eth_call`) *without* revealing the signature.

Security rests on the preimage resistance of keccak256 (about 128-bit against Grover's algorithm).

## Cost on Aevum

About 16 KB of calldata and 512 keccak hashes per action: **~470k–620k gas, about 0.0005 tQDAY** at Aevum's 1 gwei. That's affordable for owner actions, which are rare; agents keep cheap ECDSA payments.

## Live on Aevum testnet

PQTreasury [`0x8d3d…56a1`](https://explorer-test.qday.info/address/0x8d3db3befaa9ed8b04f202c331c9cb53cf1156a1#code) (verified) · dashboard view: `?owner=0x8d3db3befaa9ed8b04f202c331c9cb53cf1156a1`

| Action | Signed with | Tx |
|---|---|---|
| Approve vault for 0.30 tUSD8 | Lamport key #0 | [↗](https://explorer-test.qday.info/tx/0x794dd633cd3107f87e499a5c5c9bb5cb6f4821e8281b3efe4b4f8506ddb3f732) |
| Deposit 0.30 tUSD8 | Lamport key #1 | [↗](https://explorer-test.qday.info/tx/0xd7de393be3886b8d90a63307a7cb99ad44b447138b21a74b663194a5089449f1) |
| Allow guardian to freeze this vault | Lamport key #2 | [↗](https://explorer-test.qday.info/tx/0xf99bd344df3f869581094cf0624cf229eb564ce39048238851ec5470212a1850) |
| Grant ERC-8004 agent #1 (≤0.05/payment, ≤0.12/day) | Lamport key #3 | [↗](https://explorer-test.qday.info/tx/0xa397abed7738c7f1d059496e4684b4e36fc8d22587587b9c82ab99aa56bb1b11) |
| Agent pays for the treasury (0.02 tUSD8) | agent session key | [↗](https://explorer-test.qday.info/tx/0xae50574bd18ff9aacd7011ebb5ebbb494eae73f8c7758cdee0c8e09a0134ab5e) |
| Approve over-cap request #1 (0.09 tUSD8) | Lamport key #4 | [↗](https://explorer-test.qday.info/tx/0x54b8ca83a7bff6590fd18efb1da84b66602041c1d45891076e79aeff775aab36) |
| Guardian panic-freeze | ECDSA guardian (freeze-only) | [↗](https://explorer-test.qday.info/tx/0xbc27b3ffb9690083103868bea561ebe690da9d6bb2c925bc5c6994b8eb4b35ae) |
| Unfreeze | Lamport key #5 | [↗](https://explorer-test.qday.info/tx/0x004e6c1d0ef18f0424ab00367ced979a355ba4d3da1fc32f578e44dec74e602a) |
| **Forged owner action** (attacker grants itself a key) | wrong seed | [**reverted: BadSignature**](https://explorer-test.qday.info/tx/0xcc8b7275da3843a865f12d631586b09f3be5d1db9c50afacbfc44803f77c2528) |

## Run it

```bash
# .env: PQ_SEED=0x<32 random bytes>  (secret; back it up — it controls the treasury)
npm run pq -- deploy
npm run pq -- fund 0.30          # classical transfer into the treasury (setup)
npm run pq -- deposit 0.30       # Lamport-signed approve + deposit
npm run pq -- allow-freeze
npm run pq -- grant 1 0.05 0.12 48
VAULT_OWNER=<treasury> npm run agent
npm run pq -- approve <requestId>
npm run pq -- panic              # guardian (freeze-only)
npm run pq -- unfreeze
npm run pq -- status
```

## Limits and next steps

- Lamport keys are one-time; the chain of commitments handles rotation. WOTS+/XMSS would shrink signatures about 10×, and SPHINCS+ would remove the one-time constraint.
- The agent's own payments still use ECDSA (bounded by session limits). Next: accept ERC-1271 in `payWithSig`, so agents on QDay's post-quantum smart accounts can sign payments too.
- Not audited. Testnet only.
