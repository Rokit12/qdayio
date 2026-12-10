// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal view of an ERC-8004 Identity Registry used by AllowanceVault.
interface IAgentIdentity {
    function getAgentWallet(uint256 agentId) external view returns (address);
}
