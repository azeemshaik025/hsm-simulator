// SPDX-License-Identifier: MIT
pragma solidity ^0.8.17;

import "forge-std/Script.sol";
import "../src/EVMAccount.sol";

/// @notice Deploy EVMAccount for the HSM simulator demo.
///
/// Admin keys are the Ethereum addresses derived from the same test private keys
/// documented in Settings.example.toml for Bitcoin recovery:
///   key 0x1 → 0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf
///   key 0x2 → 0x2B5AD5c4795c026514f8317c7a215E218DcCD6cF
///   key 0x3 → 0x6813Eb9362372EEF6200f3b1dbC3f819671cBA69
///
/// The HSM key must be provided via HSM_KEY env var (the Ethereum address shown
/// by GET /evm/key-info after starting the HSM). Deploy once per HSM session.
/// After deployment, note the contract address and paste it directly into the UI
/// (Send panel or Recovery panel) — no Settings.toml change or restart needed.
///
/// Usage:
///   export HSM_KEY=0x<address from /evm/key-info>
///   forge script script/Deploy.s.sol \
///     --rpc-url https://eth-sepolia.g.alchemy.com/v2/<YOUR_API_KEY> \
///     --private-key <deployer-key-with-eth> \
///     --broadcast \
///     --verify \
///     -vvvv
contract Deploy is Script {
    // Ethereum addresses for test private keys 0x1, 0x2, 0x3
    address constant ADMIN_1 = 0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf;
    address constant ADMIN_2 = 0x2B5AD5c4795c026514f8317c7a215E218DcCD6cF;
    address constant ADMIN_3 = 0x6813Eb9362372EEF6200f3b1dbC3f819671cBA69;

    uint256 constant REQUIRED_ADMIN_SIGNATURES = 2;
    uint256 constant TIMELOCK_PERIOD = 120; // seconds (2 minutes for demo)

    function run() external {
        address hsmKey = vm.envAddress("HSM_KEY");
        require(hsmKey != address(0), "HSM_KEY env var not set");

        address[] memory adminKeys = new address[](3);
        adminKeys[0] = ADMIN_1;
        adminKeys[1] = ADMIN_2;
        adminKeys[2] = ADMIN_3;

        vm.startBroadcast();

        EVMAccount account = new EVMAccount(
            hsmKey,
            adminKeys,
            REQUIRED_ADMIN_SIGNATURES,
            TIMELOCK_PERIOD
        );

        vm.stopBroadcast();

        console.log("EVMAccount deployed at:", address(account));
        console.log("HSM key:               ", hsmKey);
        console.log("Admin 1:               ", ADMIN_1);
        console.log("Admin 2:               ", ADMIN_2);
        console.log("Admin 3:               ", ADMIN_3);
        console.log("Required signatures:   ", REQUIRED_ADMIN_SIGNATURES);
        console.log("Timelock period:       ", TIMELOCK_PERIOD, "seconds");
        console.log("");
        console.log("Paste the contract address into the UI (Send or Recovery) when prompted.");
        console.log("No changes to Settings.toml or server restart needed.");
    }
}
