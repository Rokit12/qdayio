// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IAgentIdentity} from "./interfaces/IAgentIdentity.sol";

/// @title AllowanceVault — scoped spending keys for autonomous payment agents
/// @notice Owners deposit a stablecoin (tUSD8 on Aevum testnet) and grant agents
///         *session keys* with hard, on-chain limits: per-payment cap, rolling
///         daily cap, merchant allowlist and expiry. Agents can pay within limits
///         on their own; anything larger becomes a request the owner must approve.
///         Owners can revoke a single key or freeze every key instantly.
/// @dev    Limits are enforced by the contract, not by the agent. A compromised or
///         prompt-injected agent can never spend more than its session allows.
/// @dev    Agents can also pay *gaslessly*: they sign an EIP-712 PayIntent off-chain
///         and anyone (typically the merchant, x402-style) submits it via payWithSig.
///         The signature identifies the agent; every session limit still applies.
contract AllowanceVault is ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    // ─────────────────────────────── Types ────────────────────────────────

    struct Session {
        uint128 perTxCap;    // max amount for one autonomous payment
        uint128 dailyCap;    // max total per rolling window
        uint128 spentInWindow;
        uint64  windowStart;
        uint64  expiry;      // unix seconds; session invalid at/after this
        uint32  epoch;       // bumps on every grant/revoke, invalidating old allowlists
        bool    active;
    }

    enum RequestStatus { None, Pending, Approved, Rejected, Cancelled }

    struct PaymentRequest {
        address owner;
        address agent;
        address merchant;
        uint128 amount;
        uint64  createdAt;
        RequestStatus status;
        bytes32 invoiceId;
    }

    // ─────────────────────────────── Storage ──────────────────────────────

    uint256 public constant WINDOW = 1 days;
    uint256 public constant MAX_SESSION_DURATION = 30 days;
    uint256 public constant MAX_MERCHANTS = 20;
    bytes32 public constant PAY_INTENT_TYPEHASH =
        keccak256("PayIntent(address owner,address merchant,uint256 amount,bytes32 invoiceId,uint256 deadline)");

    IERC20 public immutable token;
    /// @notice ERC-8004 Identity Registry (address(0) disables identity-bound sessions).
    IAgentIdentity public immutable identityRegistry;

    mapping(address owner => uint256) public balanceOf;
    mapping(address owner => bool) public frozen;
    mapping(address owner => mapping(address agent => Session)) public sessions;
    /// owner => agent => epoch => merchant => allowed
    mapping(address => mapping(address => mapping(uint32 => mapping(address => bool)))) private _allowed;
    /// owner => invoiceId => paid (prevents duplicate/replayed payments)
    mapping(address => mapping(bytes32 => bool)) public invoicePaid;
    /// owner => invoiceId => a request for it is pending (prevents duplicate requests)
    mapping(address => mapping(bytes32 => bool)) public requestOpen;

    PaymentRequest[] public requests;
    /// owner => agent wallet => ERC-8004 agentId the session is bound to (0 = plain address)
    mapping(address => mapping(address => uint256)) public sessionAgentId;

    // ─────────────────────────────── Events ───────────────────────────────

    event Deposited(address indexed owner, uint256 amount);
    event Withdrawn(address indexed owner, uint256 amount);
    event SessionGranted(
        address indexed owner, address indexed agent, uint256 perTxCap, uint256 dailyCap, uint64 expiry, address[] merchants
    );
    event SessionRevoked(address indexed owner, address indexed agent);
    event FrozenSet(address indexed owner, bool frozen);
    event PaymentExecuted(
        address indexed owner, address indexed agent, address indexed merchant, uint256 amount, bytes32 invoiceId, uint256 requestId
    );
    event PaymentRequested(
        uint256 indexed requestId, address indexed owner, address indexed agent, address merchant, uint256 amount, bytes32 invoiceId
    );
    event PaymentRequestResolved(uint256 indexed requestId, RequestStatus status);
    event SessionBoundToAgent(address indexed owner, address indexed agent, uint256 indexed agentId);
    event PaymentRelayed(bytes32 indexed invoiceId, address indexed agent, address indexed relayer);

    // ─────────────────────────────── Errors ───────────────────────────────

    error ZeroAmount();
    error ZeroAddress();
    error InsufficientBalance(uint256 available, uint256 needed);
    error VaultFrozen();
    error NoActiveSession();
    error SessionExpired(uint64 expiry);
    error MerchantNotAllowed(address merchant);
    error ExceedsPerTxCap(uint256 cap, uint256 amount);
    error ExceedsDailyCap(uint256 remaining, uint256 amount);
    error InvoiceAlreadyPaid(bytes32 invoiceId);
    error InvalidSessionParams();
    error TooManyMerchants();
    error NotRequestOwner();
    error NotRequestAgent();
    error RequestNotPending();
    error WithinCapUsePay();
    error RequestAlreadyOpen(bytes32 invoiceId);
    error IntentExpired(uint256 deadline);
    error InvalidSignature();
    error IdentityRegistryNotSet();
    error AgentHasNoWallet(uint256 agentId);
    error AgentIdentityMismatch(uint256 agentId);

    constructor(IERC20 _token, IAgentIdentity _identityRegistry) EIP712("AllowanceVault", "1") {
        if (address(_token) == address(0)) revert ZeroAddress();
        token = _token;
        identityRegistry = _identityRegistry;
    }

    // ───────────────────────────── Owner: funds ───────────────────────────

    function deposit(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = token.balanceOf(address(this)) - before; // fee-on-transfer safe
        balanceOf[msg.sender] += received;
        emit Deposited(msg.sender, received);
    }

    function withdraw(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        uint256 bal = balanceOf[msg.sender];
        if (bal < amount) revert InsufficientBalance(bal, amount);
        balanceOf[msg.sender] = bal - amount;
        token.safeTransfer(msg.sender, amount);
        emit Withdrawn(msg.sender, amount);
    }

    // ─────────────────────────── Owner: controls ──────────────────────────

    /// @notice Grant (or replace) a session key for `agent`. Replacing resets the
    ///         spend window and wipes the previous merchant allowlist.
    function grantSession(
        address agent,
        uint128 perTxCap,
        uint128 dailyCap,
        uint64 expiry,
        address[] calldata merchants
    ) external {
        _grant(agent, perTxCap, dailyCap, expiry, merchants);
        delete sessionAgentId[msg.sender][agent];
    }

    /// @notice Grant a session to an ERC-8004 registered agent. The key is the
    ///         agent's current `agentWallet`. If the agent later rotates its wallet
    ///         or the identity NFT is transferred, the session stops working.
    function grantSessionToAgent(
        uint256 agentId,
        uint128 perTxCap,
        uint128 dailyCap,
        uint64 expiry,
        address[] calldata merchants
    ) external returns (address agent) {
        if (address(identityRegistry) == address(0)) revert IdentityRegistryNotSet();
        agent = identityRegistry.getAgentWallet(agentId);
        if (agent == address(0)) revert AgentHasNoWallet(agentId);
        _grant(agent, perTxCap, dailyCap, expiry, merchants);
        sessionAgentId[msg.sender][agent] = agentId;
        emit SessionBoundToAgent(msg.sender, agent, agentId);
    }

    function _grant(
        address agent,
        uint128 perTxCap,
        uint128 dailyCap,
        uint64 expiry,
        address[] calldata merchants
    ) private {
        if (agent == address(0) || agent == msg.sender) revert ZeroAddress();
        if (perTxCap == 0 || dailyCap < perTxCap) revert InvalidSessionParams();
        if (expiry <= block.timestamp || expiry > block.timestamp + MAX_SESSION_DURATION) revert InvalidSessionParams();
        if (merchants.length == 0) revert InvalidSessionParams();
        if (merchants.length > MAX_MERCHANTS) revert TooManyMerchants();

        Session storage s = sessions[msg.sender][agent];
        uint32 newEpoch = s.epoch + 1;
        for (uint256 i; i < merchants.length; ++i) {
            if (merchants[i] == address(0)) revert ZeroAddress();
            _allowed[msg.sender][agent][newEpoch][merchants[i]] = true;
        }
        sessions[msg.sender][agent] = Session({
            perTxCap: perTxCap,
            dailyCap: dailyCap,
            spentInWindow: 0,
            windowStart: uint64(block.timestamp),
            expiry: expiry,
            epoch: newEpoch,
            active: true
        });
        emit SessionGranted(msg.sender, agent, perTxCap, dailyCap, expiry, merchants);
    }

    /// @notice Instantly disable an agent's key. Its allowlist is invalidated too.
    function revokeSession(address agent) external {
        Session storage s = sessions[msg.sender][agent];
        if (!s.active) revert NoActiveSession();
        s.active = false;
        s.epoch += 1;
        emit SessionRevoked(msg.sender, agent);
    }

    /// @notice Emergency switch: blocks every agent payment for this owner.
    function setFrozen(bool value) external {
        frozen[msg.sender] = value;
        emit FrozenSet(msg.sender, value);
    }

    // ───────────────────────────── Agent: pay ─────────────────────────────

    /// @notice Autonomous payment within the session's limits (agent pays gas).
    function pay(address owner, address merchant, uint256 amount, bytes32 invoiceId) external nonReentrant {
        _pay(msg.sender, owner, merchant, amount, invoiceId);
    }

    /// @notice Gasless payment: the agent signs a PayIntent, anyone submits it.
    ///         Designed for x402-style flows where the merchant relays the payment
    ///         it is about to receive. Same limits as pay(); invoiceId prevents replay.
    function payWithSig(
        address owner,
        address merchant,
        uint256 amount,
        bytes32 invoiceId,
        uint256 deadline,
        bytes calldata signature
    ) external nonReentrant returns (address agent) {
        if (block.timestamp > deadline) revert IntentExpired(deadline);
        bytes32 digest = _hashTypedDataV4(
            keccak256(abi.encode(PAY_INTENT_TYPEHASH, owner, merchant, amount, invoiceId, deadline))
        );
        // The third return value (error argument) is only diagnostic; `err` is checked.
        // slither-disable-next-line unused-return
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signature);
        if (err != ECDSA.RecoverError.NoError || signer == address(0)) revert InvalidSignature();
        agent = signer;
        _pay(agent, owner, merchant, amount, invoiceId);
        emit PaymentRelayed(invoiceId, agent, msg.sender);
    }

    /// @notice EIP-712 domain separator, exposed for off-chain signers.
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @notice For amounts above the per-payment cap: queue a request for the owner.
    function requestPayment(address owner, address merchant, uint256 amount, bytes32 invoiceId)
        external
        returns (uint256 requestId)
    {
        _checkCommon(owner, msg.sender, merchant, amount, invoiceId);
        if (amount <= sessions[owner][msg.sender].perTxCap) revert WithinCapUsePay();
        if (amount > type(uint128).max) revert InvalidSessionParams();
        if (requestOpen[owner][invoiceId]) revert RequestAlreadyOpen(invoiceId);
        requestOpen[owner][invoiceId] = true;

        requestId = requests.length;
        requests.push(PaymentRequest({
            owner: owner,
            agent: msg.sender,
            merchant: merchant,
            amount: uint128(amount),
            createdAt: uint64(block.timestamp),
            status: RequestStatus.Pending,
            invoiceId: invoiceId
        }));
        emit PaymentRequested(requestId, owner, msg.sender, merchant, amount, invoiceId);
    }

    /// @notice Agent withdraws its own pending request (e.g. invoice cancelled).
    function cancelRequest(uint256 requestId) external {
        PaymentRequest storage r = requests[requestId];
        if (r.agent != msg.sender) revert NotRequestAgent();
        if (r.status != RequestStatus.Pending) revert RequestNotPending();
        r.status = RequestStatus.Cancelled;
        requestOpen[r.owner][r.invoiceId] = false;
        emit PaymentRequestResolved(requestId, RequestStatus.Cancelled);
    }

    // ─────────────────────── Owner: review requests ───────────────────────

    /// @notice Human approval. Does not consume the agent's daily cap: the owner
    ///         signed this payment explicitly.
    function approveRequest(uint256 requestId) external nonReentrant {
        PaymentRequest storage r = requests[requestId];
        if (r.owner != msg.sender) revert NotRequestOwner();
        if (r.status != RequestStatus.Pending) revert RequestNotPending();
        if (invoicePaid[r.owner][r.invoiceId]) revert InvoiceAlreadyPaid(r.invoiceId);
        r.status = RequestStatus.Approved;
        requestOpen[r.owner][r.invoiceId] = false;
        _transferOut(r.owner, r.merchant, r.amount, r.invoiceId);
        emit PaymentRequestResolved(requestId, RequestStatus.Approved);
        emit PaymentExecuted(r.owner, r.agent, r.merchant, r.amount, r.invoiceId, requestId);
    }

    function rejectRequest(uint256 requestId) external {
        PaymentRequest storage r = requests[requestId];
        if (r.owner != msg.sender) revert NotRequestOwner();
        if (r.status != RequestStatus.Pending) revert RequestNotPending();
        r.status = RequestStatus.Rejected;
        requestOpen[r.owner][r.invoiceId] = false;
        emit PaymentRequestResolved(requestId, RequestStatus.Rejected);
    }

    // ─────────────────────────────── Views ────────────────────────────────

    function isMerchantAllowed(address owner, address agent, address merchant) public view returns (bool) {
        Session storage s = sessions[owner][agent];
        return s.active && _allowed[owner][agent][s.epoch][merchant];
    }

    /// @notice What the agent can still spend right now without approval.
    function remainingToday(address owner, address agent) external view returns (uint256) {
        Session storage s = sessions[owner][agent];
        if (!s.active || block.timestamp >= s.expiry || frozen[owner]) return 0;
        if (block.timestamp >= uint256(s.windowStart) + WINDOW) return s.dailyCap;
        return s.dailyCap - s.spentInWindow;
    }

    function requestCount() external view returns (uint256) {
        return requests.length;
    }

    // ───────────────────────────── Internals ──────────────────────────────

    function _checkCommon(address owner, address agent, address merchant, uint256 amount, bytes32 invoiceId)
        private
        view
    {
        if (amount == 0) revert ZeroAmount();
        if (frozen[owner]) revert VaultFrozen();
        Session storage s = sessions[owner][agent];
        if (!s.active) revert NoActiveSession();
        if (block.timestamp >= s.expiry) revert SessionExpired(s.expiry);
        if (!_allowed[owner][agent][s.epoch][merchant]) revert MerchantNotAllowed(merchant);
        if (invoicePaid[owner][invoiceId]) revert InvoiceAlreadyPaid(invoiceId);
        _checkIdentity(owner, agent);
    }

    /// @dev Identity-bound sessions only work while the agent still controls its ERC-8004 identity.
    function _checkIdentity(address owner, address agent) private view {
        uint256 agentId = sessionAgentId[owner][agent];
        if (agentId == 0) return;
        try identityRegistry.getAgentWallet(agentId) returns (address w) {
            if (w != agent) revert AgentIdentityMismatch(agentId);
        } catch {
            revert AgentIdentityMismatch(agentId);
        }
    }

    function _pay(address agent, address owner, address merchant, uint256 amount, bytes32 invoiceId) private {
        _checkCommon(owner, agent, merchant, amount, invoiceId);
        uint256 bal = balanceOf[owner];
        if (bal < amount) revert InsufficientBalance(bal, amount);
        Session storage s = sessions[owner][agent];
        if (amount > s.perTxCap) revert ExceedsPerTxCap(s.perTxCap, amount);

        _rollWindow(s);
        uint256 remaining = s.dailyCap - s.spentInWindow;
        if (amount > remaining) revert ExceedsDailyCap(remaining, amount);
        s.spentInWindow += uint128(amount);

        _transferOut(owner, merchant, amount, invoiceId);
        emit PaymentExecuted(owner, agent, merchant, amount, invoiceId, type(uint256).max);
    }

    function _rollWindow(Session storage s) private {
        if (block.timestamp >= uint256(s.windowStart) + WINDOW) {
            s.windowStart = uint64(block.timestamp);
            s.spentInWindow = 0;
        }
    }

    function _transferOut(address owner, address merchant, uint256 amount, bytes32 invoiceId) private {
        uint256 bal = balanceOf[owner];
        if (bal < amount) revert InsufficientBalance(bal, amount);
        balanceOf[owner] = bal - amount;
        invoicePaid[owner][invoiceId] = true;
        token.safeTransfer(merchant, amount);
    }
}
