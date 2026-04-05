// SPDX-License-Identifier: MIT
pragma solidity ^0.8.17;

import "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @title EVMAccount
/// @dev Smart contract wallet with dual execution paths:
///      - Key path: HSM signs directly via executeWithHSM (normal day-to-day use)
///      - Script path: Admin multisig with timelock via proposeAdminExecution /
///                     executeAdminProposal (recovery when HSM is lost).
///      Mirrors the dual-spending-path design of the Bitcoin Taproot account.
contract EVMAccount is EIP712 {
    using ECDSA for bytes32;

    address public immutable hsmKey;
    mapping(address => bool) public adminKeys;
    uint256 public immutable requiredAdminSignatures;
    uint256 public immutable timelockPeriod;

    mapping(bytes32 => bool) public executedRequests;
    mapping(bytes32 => uint256) public proposedAt;

    bytes32 private constant _TRANSACTION_TYPEHASH =
        keccak256("Transaction(uint256 chainId, address contractAddress, address to, bytes32 dataHash, uint256 value)");

    bytes32 private constant _CANCEL_TYPEHASH =
        keccak256("CancelProposal(bytes32 requestId)");

    event TransactionExecuted(address indexed to, uint256 value, bytes data);
    event ExecutionFailed(address indexed to, uint256 value, bytes data);
    event ProposalCreated(bytes32 indexed requestId, address indexed to, uint256 value);
    event ProposalCancelled(bytes32 indexed requestId);

    error InvalidHSMSignature(address expectedSigner, address observedSigner);
    error TransactionFailed();
    error RequestAlreadyExecuted(bytes32 requestID);
    error InsufficientAdminSignatures(uint256 required, uint256 provided);
    error AlreadyProposed(bytes32 requestId);
    error NotProposed(bytes32 requestId);
    error TimelockNotExpired(uint256 proposedAt, uint256 readyAt, uint256 currentTime);

    /// @param _hsmKey Ethereum address of the HSM key (used for normal execution)
    /// @param _adminKeys Array of admin Ethereum addresses (used for recovery)
    /// @param _requiredAdminSignatures Minimum admin signatures required for recovery
    /// @param _timelockPeriod Seconds to wait between proposal and execution (120 for demo)
    constructor(
        address _hsmKey,
        address[] memory _adminKeys,
        uint256 _requiredAdminSignatures,
        uint256 _timelockPeriod
    ) EIP712("EVMAccount", "1") {
        require(_hsmKey != address(0), "HSM key cannot be zero address");
        require(_adminKeys.length >= _requiredAdminSignatures, "Invalid admin key setup");
        require(_requiredAdminSignatures > 0, "At least one admin signature required");

        hsmKey = _hsmKey;
        requiredAdminSignatures = _requiredAdminSignatures;
        timelockPeriod = _timelockPeriod;
        for (uint256 i = 0; i < _adminKeys.length; i++) {
            adminKeys[_adminKeys[i]] = true;
        }
    }

    /// @notice Execute a transaction signed by the HSM (normal key-path operation).
    function executeWithHSM(
        address to,
        bytes calldata data,
        uint256 value,
        bytes calldata signature
    ) external {
        bytes32 requestID = _requestId(to, data, value);
        if (executedRequests[requestID]) revert RequestAlreadyExecuted(requestID);

        address signer = _getMessageHash(to, data, value).recover(signature);
        if (signer != hsmKey) revert InvalidHSMSignature(hsmKey, signer);

        _executeTransaction(to, data, value, requestID);
    }

    /// @notice Propose an admin recovery execution (script-path step 1).
    ///         Admins sign the EIP-712 hash off-chain; anyone submits those signatures here.
    function proposeAdminExecution(
        address to,
        bytes calldata data,
        uint256 value,
        bytes[] calldata signatures
    ) external {
        require(signatures.length >= requiredAdminSignatures, "Not enough admin signatures");

        bytes32 messageHash = _getMessageHash(to, data, value);
        uint256 validSignatures = 0;
        address[] memory usedSigners = new address[](signatures.length);

        for (uint256 i = 0; i < signatures.length; i++) {
            address signer = messageHash.recover(signatures[i]);
            if (!adminKeys[signer]) continue;
            if (_isDuplicate(usedSigners, signer)) continue;
            usedSigners[validSignatures] = signer;
            validSignatures++;
        }

        if (validSignatures < requiredAdminSignatures) {
            revert InsufficientAdminSignatures(requiredAdminSignatures, validSignatures);
        }

        bytes32 requestID = _requestId(to, data, value);
        if (executedRequests[requestID]) revert RequestAlreadyExecuted(requestID);
        if (proposedAt[requestID] != 0) revert AlreadyProposed(requestID);

        proposedAt[requestID] = block.timestamp;
        emit ProposalCreated(requestID, to, value);
    }

    /// @notice Execute an admin proposal after the timelock expires (script-path step 2).
    function executeAdminProposal(address to, bytes calldata data, uint256 value) external {
        bytes32 requestID = _requestId(to, data, value);
        uint256 proposed = proposedAt[requestID];
        if (proposed == 0) revert NotProposed(requestID);
        if (executedRequests[requestID]) revert RequestAlreadyExecuted(requestID);

        uint256 readyAt = proposed + timelockPeriod;
        if (block.timestamp < readyAt) {
            revert TimelockNotExpired(proposed, readyAt, block.timestamp);
        }

        delete proposedAt[requestID];
        _executeTransaction(to, data, value, requestID);
    }

    /// @notice Cancel an admin proposal before execution. HSM authorizes cancellation.
    function cancelAdminProposal(
        address to,
        bytes calldata data,
        uint256 value,
        bytes calldata hsmSignature
    ) external {
        bytes32 requestID = _requestId(to, data, value);
        if (proposedAt[requestID] == 0) revert NotProposed(requestID);

        bytes32 cancelHash = _hashTypedDataV4(
            keccak256(abi.encode(_CANCEL_TYPEHASH, requestID))
        );
        address signer = cancelHash.recover(hsmSignature);
        if (signer != hsmKey) revert InvalidHSMSignature(hsmKey, signer);

        delete proposedAt[requestID];
        emit ProposalCancelled(requestID);
    }

    function _isDuplicate(address[] memory usedSigners, address signer) private pure returns (bool) {
        for (uint256 i = 0; i < usedSigners.length; i++) {
            if (usedSigners[i] == signer) return true;
        }
        return false;
    }

    function _requestId(address to, bytes memory data, uint256 value) private view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), to, keccak256(data), value));
    }

    function _getMessageHash(address to, bytes memory data, uint256 value) private view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(_TRANSACTION_TYPEHASH, block.chainid, address(this), to, keccak256(data), value)
            )
        );
    }

    function _executeTransaction(address to, bytes memory data, uint256 value, bytes32 requestID) private {
        require(to != address(0), "To address cannot be zero");
        (bool success, ) = to.call{value: value}(data);
        if (!success) {
            emit ExecutionFailed(to, value, data);
            revert TransactionFailed();
        }
        executedRequests[requestID] = true;
        emit TransactionExecuted(to, value, data);
    }

    receive() external payable {}
}
