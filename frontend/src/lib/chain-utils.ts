import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "tiny-secp256k1";
import { Chain, Network } from "./types";

bitcoin.initEccLib(ecc);

export function detectChain(address: string): Chain {
  if (!address) return null;
  if (/^0x[0-9a-fA-F]{40}$/.test(address)) return "evm";
  if (/^(bc1|tb1|bcrt1|[13])[a-zA-HJ-NP-Z0-9]/.test(address)) return "btc";
  return null;
}

export function shortenAddress(address: string, chars = 8): string {
  if (address.length <= chars * 2 + 3) return address;
  return `${address.slice(0, chars)}...${address.slice(-chars)}`;
}

export function formatChainName(chain: Chain): string {
  if (chain === "btc") return "Bitcoin";
  if (chain === "evm") return "Ethereum";
  return "Unknown";
}

/**
 * Derive a P2TR (Taproot) address from a tweaked x-only public key hex string.
 * The public key from the HSM is already tweaked — we just need to encode it
 * as a bech32m address for the chosen network.
 */
export function deriveBtcAddress(publicKeyHex: string, network: Network): string {
  const pubkeyBuf = Buffer.from(publicKeyHex, "hex");
  const btcNetwork = network === "mainnet"
    ? bitcoin.networks.bitcoin
    : bitcoin.networks.testnet;

  const payment = bitcoin.payments.p2tr({
    pubkey: pubkeyBuf,
    network: btcNetwork,
  });

  return payment.address!;
}
