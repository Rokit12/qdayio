// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

/// @title ERC-8004 Reputation Registry (minimal, spec-following implementation)
/// @notice Clients post compact feedback signals about agents. In Allowance Vault,
///         x402 merchants rate the agents that paid them ("payment"/"x402").
contract ReputationRegistry {
    struct Feedback {
        int128 value;
        uint8 valueDecimals;
        bool isRevoked;
        string tag1;
        string tag2;
    }

    address private immutable _identityRegistry;

    /// agentId => client => feedback list (feedbackIndex is 1-based)
    mapping(uint256 => mapping(address => Feedback[])) private _feedback;
    mapping(uint256 => address[]) private _clients;
    mapping(uint256 => mapping(address => bool)) private _isClient;
    /// agentId => client => feedbackIndex => responder => count
    mapping(uint256 => mapping(address => mapping(uint64 => mapping(address => uint64)))) private _responses;

    event NewFeedback(
        uint256 indexed agentId,
        address indexed clientAddress,
        uint64 feedbackIndex,
        int128 value,
        uint8 valueDecimals,
        string indexed indexedTag1,
        string tag1,
        string tag2,
        string endpoint,
        string feedbackURI,
        bytes32 feedbackHash
    );
    event FeedbackRevoked(uint256 indexed agentId, address indexed clientAddress, uint64 indexed feedbackIndex);
    event ResponseAppended(
        uint256 indexed agentId, address indexed clientAddress, uint64 feedbackIndex, address indexed responder, string responseURI, bytes32 responseHash
    );

    error UnknownAgent();
    error SelfFeedback();
    error BadDecimals();
    error BadIndex();
    error EmptyClientList();
    error ZeroRegistry();

    constructor(address identityRegistry_) {
        if (identityRegistry_ == address(0)) revert ZeroRegistry();
        _identityRegistry = identityRegistry_;
    }

    function getIdentityRegistry() external view returns (address) {
        return _identityRegistry;
    }

    function giveFeedback(
        uint256 agentId,
        int128 value,
        uint8 valueDecimals,
        string calldata tag1,
        string calldata tag2,
        string calldata endpoint,
        string calldata feedbackURI,
        bytes32 feedbackHash
    ) external {
        if (valueDecimals > 18) revert BadDecimals();
        _requireExternalClient(agentId);
        uint64 index = _store(agentId, value, valueDecimals, tag1, tag2);
        _emitFeedback(agentId, index, value, valueDecimals, tag1, tag2, endpoint, feedbackURI, feedbackHash);
    }

    function _store(uint256 agentId, int128 value, uint8 valueDecimals, string calldata tag1, string calldata tag2)
        private
        returns (uint64)
    {
        Feedback[] storage list = _feedback[agentId][msg.sender];
        list.push(Feedback(value, valueDecimals, false, tag1, tag2));
        if (!_isClient[agentId][msg.sender]) {
            _isClient[agentId][msg.sender] = true;
            _clients[agentId].push(msg.sender);
        }
        return uint64(list.length);
    }

    function _emitFeedback(
        uint256 agentId,
        uint64 index,
        int128 value,
        uint8 valueDecimals,
        string memory tag1,
        string memory tag2,
        string memory endpoint,
        string memory feedbackURI,
        bytes32 feedbackHash
    ) private {
        // Equivalent to `emit NewFeedback(...)`, encoded by hand to stay within
        // the legacy pipeline's stack limit. Topics/data match the event ABI.
        bytes memory data = abi.encode(index, value, valueDecimals, tag1, tag2, endpoint, feedbackURI, feedbackHash);
        bytes32 sig = NewFeedback.selector;
        bytes32 tagTopic = keccak256(bytes(tag1));
        assembly {
            log4(add(data, 32), mload(data), sig, agentId, caller(), tagTopic)
        }
    }

    /// @dev The agent's owner and approved operators may not rate their own agent.
    function _requireExternalClient(uint256 agentId) private view {
        IERC721 id = IERC721(_identityRegistry);
        address owner = _ownerOf(id, agentId);
        if (msg.sender == owner || id.isApprovedForAll(owner, msg.sender) || id.getApproved(agentId) == msg.sender) {
            revert SelfFeedback();
        }
    }

    function _ownerOf(IERC721 id, uint256 agentId) private view returns (address) {
        try id.ownerOf(agentId) returns (address o) {
            return o;
        } catch {
            revert UnknownAgent();
        }
    }

    function revokeFeedback(uint256 agentId, uint64 feedbackIndex) external {
        Feedback storage f = _at(agentId, msg.sender, feedbackIndex);
        f.isRevoked = true;
        emit FeedbackRevoked(agentId, msg.sender, feedbackIndex);
    }

    function appendResponse(
        uint256 agentId,
        address clientAddress,
        uint64 feedbackIndex,
        string calldata responseURI,
        bytes32 responseHash
    ) external {
        _at(agentId, clientAddress, feedbackIndex);
        _responses[agentId][clientAddress][feedbackIndex][msg.sender] += 1;
        emit ResponseAppended(agentId, clientAddress, feedbackIndex, msg.sender, responseURI, responseHash);
    }

    // ─────────────────────────────── Reads ───────────────────────────────

    /// @notice Average of non-revoked feedback from the given clients, optionally
    ///         filtered by tags (empty string = any). Returned with 18 decimals.
    function getSummary(uint256 agentId, address[] calldata clientAddresses, string calldata tag1, string calldata tag2)
        external
        view
        returns (uint64 count, int128 summaryValue, uint8 summaryValueDecimals)
    {
        if (clientAddresses.length == 0) revert EmptyClientList();
        // bytes32(0) = "match any tag"
        bytes32 t1 = bytes(tag1).length == 0 ? bytes32(0) : keccak256(bytes(tag1));
        bytes32 t2 = bytes(tag2).length == 0 ? bytes32(0) : keccak256(bytes(tag2));
        int256 sum;
        (sum, count) = _sumClients(agentId, clientAddresses, t1, t2);
        if (count == 0) return (0, 0, 18);
        return (count, int128(sum / int256(uint256(count))), 18);
    }

    function _sumClients(uint256 agentId, address[] calldata clients, bytes32 t1, bytes32 t2)
        private
        view
        returns (int256 sum, uint64 count)
    {
        for (uint256 c; c < clients.length; ++c) {
            (int256 s, uint64 n) = _sumClient(_feedback[agentId][clients[c]], t1, t2);
            sum += s;
            count += n;
        }
    }

    /// @dev Sum of one client's non-revoked feedback, normalized to 18 decimals.
    function _sumClient(Feedback[] storage list, bytes32 t1, bytes32 t2) private view returns (int256 sum, uint64 n) {
        for (uint256 i; i < list.length; ++i) {
            Feedback storage f = list[i];
            if (f.isRevoked) continue;
            if (t1 != bytes32(0) && keccak256(bytes(f.tag1)) != t1) continue;
            if (t2 != bytes32(0) && keccak256(bytes(f.tag2)) != t2) continue;
            sum += int256(f.value) * int256(10 ** uint256(18 - f.valueDecimals));
            ++n;
        }
    }

    function readFeedback(uint256 agentId, address clientAddress, uint64 feedbackIndex)
        external
        view
        returns (int128 value, uint8 valueDecimals, string memory tag1, string memory tag2, bool isRevoked)
    {
        Feedback storage f = _at(agentId, clientAddress, feedbackIndex);
        return (f.value, f.valueDecimals, f.tag1, f.tag2, f.isRevoked);
    }

    function getResponseCount(uint256 agentId, address clientAddress, uint64 feedbackIndex, address[] calldata responders)
        external
        view
        returns (uint64 count)
    {
        for (uint256 i; i < responders.length; ++i) count += _responses[agentId][clientAddress][feedbackIndex][responders[i]];
    }

    function getClients(uint256 agentId) external view returns (address[] memory) {
        return _clients[agentId];
    }

    function getLastIndex(uint256 agentId, address clientAddress) external view returns (uint64) {
        return uint64(_feedback[agentId][clientAddress].length);
    }

    function _at(uint256 agentId, address client, uint64 index) private view returns (Feedback storage) {
        Feedback[] storage list = _feedback[agentId][client];
        if (index == 0 || index > list.length) revert BadIndex();
        return list[index - 1];
    }
}
