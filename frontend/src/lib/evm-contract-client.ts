import { ethers } from "ethers";

// EIP-712 domain typehash — no spaces after commas (standard)
const DOMAIN_TYPEHASH = ethers.keccak256(
  ethers.toUtf8Bytes(
    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
  )
);

// Transaction struct typehash — note the spaces after commas in parameter types
// This MUST match the Solidity contract exactly.
const TRANSACTION_TYPEHASH = ethers.keccak256(
  ethers.toUtf8Bytes(
    "Transaction(uint256 chainId, address contractAddress, address to, bytes32 dataHash, uint256 value)"
  )
);

/**
 * Computes the EIP-712 digest for:
 *   Transaction(chainId, contractAddress, to, keccak256(data), value)
 *
 * Returns a 64-char hex string WITHOUT 0x prefix, ready to pass to
 * the HSM /evm/sign endpoint.
 */
export async function computeEvmEip712Hash(
  chainId: number,
  contractAddress: string,
  to: string,
  calldataHex: string, // hex without 0x, empty string means no calldata
  valueWei: bigint
): Promise<string> {
  // Encode the domain separator
  const domainSeparator = ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ["bytes32", "bytes32", "bytes32", "uint256", "address"],
      [
        DOMAIN_TYPEHASH,
        ethers.keccak256(ethers.toUtf8Bytes("EVMAccount")),
        ethers.keccak256(ethers.toUtf8Bytes("1")),
        BigInt(chainId),
        contractAddress,
      ]
    )
  );

  // Hash the calldata bytes
  const calldataBytes = calldataHex.length > 0 ? ethers.getBytes("0x" + calldataHex) : new Uint8Array(0);
  const dataHash = ethers.keccak256(calldataBytes);

  // Encode the struct hash
  const structHash = ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ["bytes32", "uint256", "address", "address", "bytes32", "uint256"],
      [
        TRANSACTION_TYPEHASH,
        BigInt(chainId),
        contractAddress,
        to,
        dataHash,
        valueWei,
      ]
    )
  );

  // EIP-712 \x19\x01 prefix encoding
  const digest = ethers.keccak256(
    `0x1901${domainSeparator.slice(2)}${structHash.slice(2)}`
  );

  return digest.slice(2); // strip 0x
}

/**
 * Broadcasts executeWithHSM(to, data, value, signature) via a broadcaster wallet.
 * The broadcaster pays gas; the contract holds the ETH.
 *
 * Returns the transaction hash.
 */
export async function broadcastExecuteWithHsm(
  rpcUrl: string,
  contractAddress: string,
  to: string,
  calldataHex: string, // hex without 0x
  valueWei: bigint,
  hsmSignature: string, // 65-byte hex, may have 0x prefix
  broadcasterPrivateKey: string // 64-char hex, may have 0x prefix
): Promise<string> {
  const provider = new ethers.JsonRpcProvider(rpcUrl);

  const privKey = broadcasterPrivateKey.startsWith("0x")
    ? broadcasterPrivateKey
    : "0x" + broadcasterPrivateKey;
  const broadcaster = new ethers.Wallet(privKey, provider);

  const sig = hsmSignature.startsWith("0x") ? hsmSignature : "0x" + hsmSignature;
  const calldataBytes = calldataHex.length > 0 ? ethers.getBytes("0x" + calldataHex) : new Uint8Array(0);

  const iface = new ethers.Interface([
    "function executeWithHSM(address,bytes,uint256,bytes)",
  ]);
  const txData = iface.encodeFunctionData("executeWithHSM", [
    to,
    calldataBytes,
    valueWei,
    sig,
  ]);

  const txResponse = await broadcaster.sendTransaction({
    to: contractAddress,
    data: txData,
    value: 0n,
  });

  return txResponse.hash;
}
