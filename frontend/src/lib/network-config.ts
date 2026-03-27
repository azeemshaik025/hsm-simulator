import { Network } from "./types";

export function getEvmRpc(network: Network): string {
  return network === "mainnet"
    ? process.env.NEXT_PUBLIC_EVM_MAINNET_RPC || "https://ethereum-rpc.publicnode.com"
    : process.env.NEXT_PUBLIC_EVM_TESTNET_RPC || "https://ethereum-sepolia-rpc.publicnode.com";
}

export function getEvmChainId(network: Network): number {
  return network === "mainnet"
    ? Number(process.env.NEXT_PUBLIC_EVM_MAINNET_CHAIN_ID || "1")
    : Number(process.env.NEXT_PUBLIC_EVM_TESTNET_CHAIN_ID || "11155111");
}

export function getBtcApi(network: Network): string {
  return network === "mainnet"
    ? process.env.NEXT_PUBLIC_BTC_MAINNET_API || "https://mempool.space/api"
    : process.env.NEXT_PUBLIC_BTC_TESTNET_API || "https://mempool.space/testnet4/api";
}
