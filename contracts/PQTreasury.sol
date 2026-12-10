// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice The only vault call the guardian may trigger.
interface IFreezable {
    function setFrozen(bool value) external;
}

/// @title PQTreasury: a quantum-safe owner account for AllowanceVault
/// @notice Owner actions (deposit, grant/revoke agent keys, approve payments,
///         unfreeze, withdraw) are authorised by **Lamport one-time signatures**,
///         which rely only on the hash function (keccak256) and resist attacks by
///         quantum computers, unlike ECDSA.
///
///         Each signature reveals one key, so every action commits to the NEXT
///         public key (a key chain). Authorisation is the signature itself, so
///         any address can relay an action and pay its gas; the relayer gains no power.
///
///         A classical `guardian` key exists for emergencies but can ONLY freeze
///         agents (setFrozen(true)) on an allowlisted vault: never spend, grant or unfreeze.
/// @dev    Public key: pk[i][b] = keccak256(sk[i][b]) for i < 256, b in {0,1}.
///         Commitment: acc_0 = 0, acc_{i+1} = keccak256(acc_i ‖ pk[i][0] ‖ pk[i][1]).
///         Signature on digest m: revealed[i] = sk[i][bit_i(m)], other[i] = pk[i][1 - bit_i(m)].
contract PQTreasury {
    bytes32 public constant DOMAIN_TAG = keccak256("AllowanceVault.PQTreasury.Execute.v1");

    /// @notice Commitment to the current (unused) Lamport public key.
    bytes32 public pkCommitment;
    /// @notice Number of executed actions; part of every signed digest.
    uint256 public nonce;
    /// @notice Classical emergency key: can only freeze allowlisted vaults.
    address public guardian;
    /// @notice Vaults the guardian may freeze.
    mapping(address => bool) public freezableVault;

    event Executed(uint256 indexed nonce, address indexed target, bytes4 selector, uint256 value, bytes32 nextCommitment, address relayer);
    event GuardianSet(address indexed guardian);
    event FreezableVaultSet(address indexed vault, bool allowed);
    event PanicFreeze(address indexed vault, address indexed guardian);

    error BadSignature();
    error UnusedCommitment();
    error NotGuardian();
    error NotSelf();
    error VaultNotFreezable();
    error CallFailed(bytes returnData);

    /// @param guardian_ may be address(0) to disable the classical emergency path entirely.
    // slither-disable-next-line missing-zero-check
    constructor(bytes32 initialCommitment, address guardian_) {
        if (initialCommitment == bytes32(0)) revert UnusedCommitment();
        pkCommitment = initialCommitment;
        guardian = guardian_;
        emit GuardianSet(guardian_);
    }

    receive() external payable {}

    // ───────────────────────── Quantum-safe execution ─────────────────────────

    /// @notice The digest the owner signs for the next action.
    function digestFor(address target, uint256 value, bytes calldata data, bytes32 nextCommitment)
        public
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(DOMAIN_TAG, block.chainid, address(this), nonce, target, value, keccak256(data), nextCommitment));
    }

    /// @notice Execute one owner action authorised by a Lamport signature.
    /// @param nextCommitment commitment to the next public key in the chain (signed too).
    function execute(
        address target,
        uint256 value,
        bytes calldata data,
        bytes32 nextCommitment,
        bytes32[256] calldata revealed,
        bytes32[256] calldata other
    ) external returns (bytes memory) {
        if (nextCommitment == bytes32(0) || nextCommitment == pkCommitment) revert UnusedCommitment();
        bytes32 digest = digestFor(target, value, data, nextCommitment);
        if (_lamportCommitment(digest, revealed, other) != pkCommitment) revert BadSignature();

        // Effects before the call: the key is spent even if the call reenters.
        uint256 n = nonce;
        pkCommitment = nextCommitment;
        nonce = n + 1;

        emit Executed(n, target, data.length >= 4 ? bytes4(data[:4]) : bytes4(0), value, nextCommitment, msg.sender);

        // Arbitrary target/value is the point of a wallet: the call is authorised by the
        // owner's Lamport signature over (target, value, data), not by msg.sender.
        // slither-disable-next-line arbitrary-send-eth,low-level-calls
        (bool ok, bytes memory ret) = target.call{value: value}(data);
        if (!ok) revert CallFailed(ret);
        return ret;
    }

    /// @dev Rebuilds the public-key commitment from a signature over `digest`.
    function _lamportCommitment(bytes32 digest, bytes32[256] calldata revealed, bytes32[256] calldata other)
        private
        pure
        returns (bytes32 acc)
    {
        uint256 m = uint256(digest);
        for (uint256 i; i < 256; ++i) {
            bytes32 h = keccak256(abi.encodePacked(revealed[i]));
            bool bit = (m >> (255 - i)) & 1 == 1;
            acc = bit
                ? keccak256(abi.encodePacked(acc, other[i], h))
                : keccak256(abi.encodePacked(acc, h, other[i]));
        }
    }

    // ───────────────────────── Self-administration ─────────────────────────
    // Only reachable through execute(), i.e. with a quantum-safe signature.

    /// @dev address(0) disables the guardian on purpose.
    // slither-disable-next-line missing-zero-check
    function setGuardian(address guardian_) external {
        if (msg.sender != address(this)) revert NotSelf();
        guardian = guardian_;
        emit GuardianSet(guardian_);
    }

    function setFreezableVault(address vault, bool allowed) external {
        if (msg.sender != address(this)) revert NotSelf();
        freezableVault[vault] = allowed;
        emit FreezableVaultSet(vault, allowed);
    }

    // ───────────────────────── Emergency (classical, freeze-only) ─────────────────────────

    /// @notice Guardian may freeze every agent of this treasury on an allowlisted vault.
    ///         Unfreezing requires a quantum-safe signature.
    function panicFreeze(address vault) external {
        if (msg.sender != guardian) revert NotGuardian();
        if (!freezableVault[vault]) revert VaultNotFreezable();
        emit PanicFreeze(vault, msg.sender);
        IFreezable(vault).setFrozen(true);
    }
}
