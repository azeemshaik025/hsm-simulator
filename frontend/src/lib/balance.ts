import { EvmChain, EvmToken, getEvmChains } from "./evm-chains";
import { getBtcApi } from "./network-config";
import { Network } from "./types";

export interface BtcBalance {
  chain: "btc";
  symbol: "BTC";
  balance: string;
  icon: string;
}

export interface EvmBalance {
  chain: string;
  chainName: string;
  chainIcon: string;
  symbol: string;
  balance: string;
  icon: string;
}

export type AssetBalance = BtcBalance | EvmBalance;

// ERC-20 balanceOf(address) selector
const BALANCE_OF_SELECTOR = "0x70a08231";

export async function fetchBtcBalance(
  address: string,
  network: Network,
): Promise<BtcBalance> {
  try {
    const apiBase = getBtcApi(network);
    const res = await fetch(`${apiBase}/address/${address}/utxo`);
    const utxos: Array<{ value: number }> = await res.json();
    const totalSats = utxos.reduce((sum, u) => sum + u.value, 0);
    const btc = (totalSats / 1e8).toFixed(8);
    return { chain: "btc", symbol: "BTC", balance: btc, icon: "" };
  } catch {
    return { chain: "btc", symbol: "BTC", balance: "0.00000000", icon: "" };
  }
}

async function fetchNativeBalance(
  rpcUrl: string,
  address: string,
  decimals: number,
): Promise<string> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "eth_getBalance",
      params: [address, "latest"],
      id: 1,
    }),
  });
  const data = await res.json();
  const wei = BigInt(data.result || "0x0");
  return formatUnits(wei, decimals);
}

async function fetchErc20Balance(
  rpcUrl: string,
  address: string,
  contractAddress: string,
  decimals: number,
): Promise<string> {
  const paddedAddress = address.slice(2).toLowerCase().padStart(64, "0");
  const callData = BALANCE_OF_SELECTOR + paddedAddress;

  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "eth_call",
      params: [{ to: contractAddress, data: callData }, "latest"],
      id: 1,
    }),
  });
  const data = await res.json();
  const raw = BigInt(data.result || "0x0");
  return formatUnits(raw, decimals);
}

function formatUnits(value: bigint, decimals: number): string {
  const str = value.toString().padStart(decimals + 1, "0");
  const whole = str.slice(0, str.length - decimals) || "0";
  const frac = str.slice(str.length - decimals).slice(0, 8);
  const trimmed = frac.replace(/0+$/, "").padEnd(2, "0");
  return `${whole}.${trimmed}`;
}

export async function fetchEvmBalances(
  address: string,
  network: Network,
): Promise<EvmBalance[]> {
  const chains = getEvmChains(network);
  const results: EvmBalance[] = [];

  const promises = chains.flatMap((chain: EvmChain) =>
    chain.tokens.map(async (token: EvmToken) => {
      try {
        const balance = token.contractAddress
          ? await fetchErc20Balance(
              chain.rpcUrl,
              address,
              token.contractAddress,
              token.decimals,
            )
          : await fetchNativeBalance(chain.rpcUrl, address, token.decimals);

        return {
          chain: chain.id,
          chainName: chain.name,
          chainIcon: chain.icon,
          symbol: token.symbol,
          balance,
          icon: token.icon,
        } as EvmBalance;
      } catch {
        return {
          chain: chain.id,
          chainName: chain.name,
          chainIcon: chain.icon,
          symbol: token.symbol,
          balance: "0.00",
          icon: token.icon,
        } as EvmBalance;
      }
    }),
  );

  const settled = await Promise.all(promises);
  results.push(...settled);

  return results;
}
