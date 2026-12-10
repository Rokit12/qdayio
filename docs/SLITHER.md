# Static analysis (Slither)

```bash
pip install slither-analyzer
npx hardhat clean && npx hardhat compile
slither . --hardhat-ignore-compile --filter-paths "node_modules|contracts/test" --exclude-dependencies
```

**First run:** 102 detectors, 12 results. **After fixes:** 8 results, all triaged below as accepted by design. **0 high/medium issues.**

## Fixed

| Detector | Where | Fix |
|---|---|---|
| `uninitialized-local` | `ReputationRegistry._requireExternalClient` | Owner lookup moved into `_ownerOf()`, which returns or reverts `UnknownAgent` |
| `missing-zero-check` | `ReputationRegistry` constructor | Reverts `ZeroRegistry()` on `address(0)` |
| `missing-inheritance` | `IdentityRegistry` | Now implements the shared `IAgentIdentity` interface used by the vault |
| `unused-return` | `AllowanceVault.payWithSig` → `ECDSA.tryRecover` | Only the diagnostic third value is ignored; `err` and `signer` are both checked. Annotated with `slither-disable-next-line` |

## Accepted (by design)

| Detector | Count | Why it's safe |
|---|---|---|
| `timestamp` | 6 | Expiry, rolling 24h window and signature deadlines are inherently time-based. Validators can skew `block.timestamp` by seconds, which is irrelevant at the hour/day granularity used here |
| `reentrancy-benign` | 1 | `deposit()` writes the balance after `transferFrom` to measure the amount actually received (fee-on-transfer safe). The function is `nonReentrant`, and the token is the immutable tUSD8 address |
| `assembly` | 1 | `ReputationRegistry._emitFeedback` emits the 11-field ERC-8004 `NewFeedback` event with `log4`, to stay within the legacy compiler's stack limit. A unit test decodes it with the standard ABI and checks every field |

## PQTreasury (added later)

| Detector | Resolution |
|---|---|
| `arbitrary-send-eth`, `low-level-calls` (execute) | By design: a wallet calls the target/value/data that the owner signed with a Lamport signature. Annotated |
| `reentrancy-events` | Fixed: events are emitted before external calls; the nonce and key rotate before the call |
| `missing-zero-check` (guardian) | By design: `address(0)` disables the classical emergency path. Annotated |
| `missing-zero-check` (execute target) | Accepted: calling `address(0)` is harmless and still needs a valid signature |
| `unindexed-event-address` | Fixed: `GuardianSet` and `FreezableVaultSet` index their addresses |

The CI gate (`--fail-medium`) passes.
