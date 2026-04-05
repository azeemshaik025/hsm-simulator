/**
 * Client-side EVM recovery helpers.
 *
 * Signs EIP-712 digests with admin Ethereum private keys and broadcasts
 * pre-encoded calldata transactions via a broadcaster wallet.
 *
 * All private-key operations happen entirely in the browser; nothing is
 * sent to the backend server.
 */

import { ethers } from "ethers";

/**
 * Signs a 32-byte EIP-712 digest with an Ethereum private key.
 *
 * Uses the raw signing key (wallet.signingKey.sign) rather than
 * wallet.signMessage() so that no Ethereum personal-sign prefix is added.
 *
 * @param digestHex  64-character hex string WITHOUT 0x prefix
 * @param privateKeyHex  hex string with or without 0x prefix
 * @returns  130-character hex string WITHOUT 0x prefix (r + s + v, v = 27|28)
 */
export function signAdminEip712(digestHex: string, privateKeyHex: string): string {
  const pk = privateKeyHex.startsWith("0x") ? privateKeyHex : `0x${privateKeyHex}`;
  const wallet = new ethers.Wallet(pk);
  const sigObj = wallet.signingKey.sign(`0x${digestHex}`);
  // sigObj.r and sigObj.s are 0x-prefixed 32-byte hex; sigObj.v is 27 or 28
  return sigObj.r.slice(2) + sigObj.s.slice(2) + sigObj.v.toString(16).padStart(2, "0");
}

/**
 * Broadcasts a pre-encoded calldata transaction to an EVM contract via a
 * broadcaster wallet that pays for gas.
 *
 * @param rpcUrl  JSON-RPC endpoint for the target chain
 * @param contractAddress  Address of the EVMAccount contract to call
 * @param calldataHex  ABI-encoded function calldata WITHOUT 0x prefix
 * @param broadcasterPrivateKey  Hex key (with or without 0x) that pays gas
 * @returns  Transaction hash
 */
export async function broadcastContractCall(
  rpcUrl: string,
  contractAddress: string,
  calldataHex: string,
  broadcasterPrivateKey: string,
): Promise<string> {
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const pk = broadcasterPrivateKey.startsWith("0x")
    ? broadcasterPrivateKey
    : `0x${broadcasterPrivateKey}`;
  const broadcaster = new ethers.Wallet(pk, provider);
  const tx = await broadcaster.sendTransaction({
    to: contractAddress,
    data: `0x${calldataHex}`,
  });
  return tx.hash;
}
