// SPDX-License-Identifier: MIT
pragma solidity ^0.8.17;

import "forge-std/Test.sol";
import "../src/EVMAccount.sol";

contract Target {
    uint256 public value;
    function setValue(uint256 _value) external { value = _value; }
    receive() external payable {}
}

contract EVMAccountTest is Test {
    EVMAccount account;
    Target target;
    uint256 hsmPrivateKey = 0x1;
    address hsmAddress;
    uint256 admin1Key = 0x2;
    uint256 admin2Key = 0x3;
    address admin1;
    address admin2;
    uint256 constant TIMELOCK = 120;

    function setUp() public {
        hsmAddress = vm.addr(hsmPrivateKey);
        admin1 = vm.addr(admin1Key);
        admin2 = vm.addr(admin2Key);
        address[] memory admins = new address[](2);
        admins[0] = admin1;
        admins[1] = admin2;
        account = new EVMAccount(hsmAddress, admins, 2, TIMELOCK);
        target = new Target();
        vm.deal(address(account), 10 ether);
    }

    function _signForHSM(address to, bytes memory data, uint256 value) internal view returns (bytes memory) {
        bytes32 digest = _getDigest(to, data, value);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(hsmPrivateKey, digest);
        return abi.encodePacked(r, s, v);
    }

    function _signForAdmin(uint256 key, address to, bytes memory data, uint256 value) internal view returns (bytes memory) {
        bytes32 digest = _getDigest(to, data, value);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _signCancelForHSM(bytes32 requestId) internal view returns (bytes memory) {
        bytes32 CANCEL_TYPEHASH = keccak256("CancelProposal(bytes32 requestId)");
        bytes32 structHash = keccak256(abi.encode(CANCEL_TYPEHASH, requestId));
        bytes32 domainSeparator = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("EVMAccount"), keccak256("1"), block.chainid, address(account)
        ));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(hsmPrivateKey, digest);
        return abi.encodePacked(r, s, v);
    }

    function _getDigest(address to, bytes memory data, uint256 value) internal view returns (bytes32) {
        bytes32 TRANSACTION_TYPEHASH = keccak256("Transaction(uint256 chainId, address contractAddress, address to, bytes32 dataHash, uint256 value)");
        bytes32 structHash = keccak256(abi.encode(TRANSACTION_TYPEHASH, block.chainid, address(account), to, keccak256(data), value));
        bytes32 domainSeparator = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("EVMAccount"), keccak256("1"), block.chainid, address(account)
        ));
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
    }

    function _getRequestId(address to, bytes memory data, uint256 value) internal view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(account), to, keccak256(data), value));
    }

    // --- executeWithHSM ---

    function test_executeWithHSM() public {
        bytes memory data = abi.encodeCall(Target.setValue, (42));
        bytes memory signature = _signForHSM(address(target), data, 0);
        account.executeWithHSM(address(target), data, 0, signature);
        assertEq(target.value(), 42);
    }

    function test_executeWithHSM_withValue() public {
        uint256 balanceBefore = address(target).balance;
        bytes memory data = "";
        bytes memory signature = _signForHSM(address(target), data, 1 ether);
        account.executeWithHSM(address(target), data, 1 ether, signature);
        assertEq(address(target).balance, balanceBefore + 1 ether);
    }

    function test_executeWithHSM_replayProtection() public {
        bytes memory data = abi.encodeCall(Target.setValue, (42));
        bytes memory signature = _signForHSM(address(target), data, 0);
        account.executeWithHSM(address(target), data, 0, signature);
        vm.expectRevert();
        account.executeWithHSM(address(target), data, 0, signature);
    }

    function test_executeWithHSM_invalidSigner() public {
        bytes memory data = abi.encodeCall(Target.setValue, (42));
        bytes memory signature = _signForAdmin(admin1Key, address(target), data, 0);
        vm.expectRevert();
        account.executeWithHSM(address(target), data, 0, signature);
    }

    // --- proposeAdminExecution ---

    function test_proposeAdminExecution() public {
        bytes memory data = abi.encodeCall(Target.setValue, (99));
        bytes[] memory sigs = new bytes[](2);
        sigs[0] = _signForAdmin(admin1Key, address(target), data, 0);
        sigs[1] = _signForAdmin(admin2Key, address(target), data, 0);
        account.proposeAdminExecution(address(target), data, 0, sigs);

        bytes32 requestId = _getRequestId(address(target), data, 0);
        assertGt(account.proposedAt(requestId), 0);
    }

    function test_proposeAdminExecution_insufficientSignatures() public {
        bytes memory data = abi.encodeCall(Target.setValue, (99));
        bytes[] memory sigs = new bytes[](1);
        sigs[0] = _signForAdmin(admin1Key, address(target), data, 0);
        vm.expectRevert();
        account.proposeAdminExecution(address(target), data, 0, sigs);
    }

    function test_proposeAdminExecution_duplicateSigner() public {
        bytes memory data = abi.encodeCall(Target.setValue, (99));
        bytes[] memory sigs = new bytes[](2);
        sigs[0] = _signForAdmin(admin1Key, address(target), data, 0);
        sigs[1] = _signForAdmin(admin1Key, address(target), data, 0);
        vm.expectRevert();
        account.proposeAdminExecution(address(target), data, 0, sigs);
    }

    function test_proposeAdminExecution_alreadyProposed() public {
        bytes memory data = abi.encodeCall(Target.setValue, (99));
        bytes[] memory sigs = new bytes[](2);
        sigs[0] = _signForAdmin(admin1Key, address(target), data, 0);
        sigs[1] = _signForAdmin(admin2Key, address(target), data, 0);
        account.proposeAdminExecution(address(target), data, 0, sigs);
        vm.expectRevert();
        account.proposeAdminExecution(address(target), data, 0, sigs);
    }

    // --- executeAdminProposal ---

    function test_executeAdminProposal_afterTimelock() public {
        bytes memory data = abi.encodeCall(Target.setValue, (99));
        bytes[] memory sigs = new bytes[](2);
        sigs[0] = _signForAdmin(admin1Key, address(target), data, 0);
        sigs[1] = _signForAdmin(admin2Key, address(target), data, 0);
        account.proposeAdminExecution(address(target), data, 0, sigs);

        vm.warp(block.timestamp + TIMELOCK + 1);
        account.executeAdminProposal(address(target), data, 0);
        assertEq(target.value(), 99);
    }

    function test_executeAdminProposal_timelockNotExpired() public {
        bytes memory data = abi.encodeCall(Target.setValue, (99));
        bytes[] memory sigs = new bytes[](2);
        sigs[0] = _signForAdmin(admin1Key, address(target), data, 0);
        sigs[1] = _signForAdmin(admin2Key, address(target), data, 0);
        account.proposeAdminExecution(address(target), data, 0, sigs);
        vm.expectRevert();
        account.executeAdminProposal(address(target), data, 0);
    }

    function test_executeAdminProposal_notProposed() public {
        bytes memory data = abi.encodeCall(Target.setValue, (99));
        vm.expectRevert();
        account.executeAdminProposal(address(target), data, 0);
    }

    function test_executeAdminProposal_replayProtection() public {
        bytes memory data = abi.encodeCall(Target.setValue, (99));
        bytes[] memory sigs = new bytes[](2);
        sigs[0] = _signForAdmin(admin1Key, address(target), data, 0);
        sigs[1] = _signForAdmin(admin2Key, address(target), data, 0);
        account.proposeAdminExecution(address(target), data, 0, sigs);
        vm.warp(block.timestamp + TIMELOCK + 1);
        account.executeAdminProposal(address(target), data, 0);
        // requestID now in executedRequests — proposing again should revert
        bytes[] memory sigs2 = new bytes[](2);
        sigs2[0] = _signForAdmin(admin1Key, address(target), data, 0);
        sigs2[1] = _signForAdmin(admin2Key, address(target), data, 0);
        vm.expectRevert();
        account.proposeAdminExecution(address(target), data, 0, sigs2);
    }

    function test_executeAdminProposal_withValue() public {
        uint256 balanceBefore = address(target).balance;
        bytes memory data = "";
        bytes[] memory sigs = new bytes[](2);
        sigs[0] = _signForAdmin(admin1Key, address(target), data, 1 ether);
        sigs[1] = _signForAdmin(admin2Key, address(target), data, 1 ether);
        account.proposeAdminExecution(address(target), data, 1 ether, sigs);
        vm.warp(block.timestamp + TIMELOCK + 1);
        account.executeAdminProposal(address(target), data, 1 ether);
        assertEq(address(target).balance, balanceBefore + 1 ether);
    }

    // --- cancelAdminProposal ---

    function test_cancelAdminProposal() public {
        bytes memory data = abi.encodeCall(Target.setValue, (99));
        bytes[] memory sigs = new bytes[](2);
        sigs[0] = _signForAdmin(admin1Key, address(target), data, 0);
        sigs[1] = _signForAdmin(admin2Key, address(target), data, 0);
        account.proposeAdminExecution(address(target), data, 0, sigs);

        bytes32 requestId = _getRequestId(address(target), data, 0);
        bytes memory cancelSig = _signCancelForHSM(requestId);
        account.cancelAdminProposal(address(target), data, 0, cancelSig);

        assertEq(account.proposedAt(requestId), 0);
    }

    function test_cancelAdminProposal_notProposed() public {
        bytes memory data = abi.encodeCall(Target.setValue, (99));
        bytes32 requestId = _getRequestId(address(target), data, 0);
        bytes memory cancelSig = _signCancelForHSM(requestId);
        vm.expectRevert();
        account.cancelAdminProposal(address(target), data, 0, cancelSig);
    }

    function test_cancelAdminProposal_invalidSig() public {
        bytes memory data = abi.encodeCall(Target.setValue, (99));
        bytes[] memory sigs = new bytes[](2);
        sigs[0] = _signForAdmin(admin1Key, address(target), data, 0);
        sigs[1] = _signForAdmin(admin2Key, address(target), data, 0);
        account.proposeAdminExecution(address(target), data, 0, sigs);

        // admin1 tries to cancel — wrong key
        bytes32 requestId = _getRequestId(address(target), data, 0);
        bytes32 CANCEL_TYPEHASH = keccak256("CancelProposal(bytes32 requestId)");
        bytes32 structHash = keccak256(abi.encode(CANCEL_TYPEHASH, requestId));
        bytes32 domainSeparator = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("EVMAccount"), keccak256("1"), block.chainid, address(account)
        ));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(admin1Key, digest);
        bytes memory badSig = abi.encodePacked(r, s, v);
        vm.expectRevert();
        account.cancelAdminProposal(address(target), data, 0, badSig);
    }

    // --- constructor guards ---

    function test_constructor_zeroHsmKey() public {
        address[] memory admins = new address[](1);
        admins[0] = admin1;
        vm.expectRevert("HSM key cannot be zero address");
        new EVMAccount(address(0), admins, 1, TIMELOCK);
    }

    function test_constructor_insufficientAdminKeys() public {
        address[] memory admins = new address[](1);
        admins[0] = admin1;
        vm.expectRevert("Invalid admin key setup");
        new EVMAccount(hsmAddress, admins, 2, TIMELOCK);
    }
}
