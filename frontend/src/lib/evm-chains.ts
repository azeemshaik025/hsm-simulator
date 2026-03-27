import { Network } from "./types";

export interface EvmChain {
  id: string;
  name: string;
  chainId: number;
  rpcUrl: string;
  explorerUrl: string;
  icon: string;
  tokens: EvmToken[];
}

export interface EvmToken {
  symbol: string;
  name: string;
  decimals: number;
  icon: string;
  /** undefined = native token (ETH), otherwise ERC-20 contract address */
  contractAddress?: string;
}

const ETH_MAINNET: EvmToken = {
  symbol: "ETH",
  name: "Ether",
  decimals: 18,
  icon: "/chains/etheruem-icon.svg",
};

const ETH_TESTNET: EvmToken = {
  symbol: "ETH",
  name: "Ether",
  decimals: 18,
  icon: "/chains/ethereum-sepolia-icon.svg",
};

const USDC_ICON = "/assets/usdc-icon.svg";

const MAINNET_CHAINS: EvmChain[] = [
  {
    id: "ethereum",
    name: "Ethereum",
    chainId: 1,
    rpcUrl: "https://ethereum-rpc.publicnode.com",
    explorerUrl: "https://etherscan.io",
    icon: "/chains/etheruem-icon.svg",
    tokens: [
      ETH_MAINNET,
      {
        symbol: "USDC",
        name: "USD Coin",
        decimals: 6,
        icon: USDC_ICON,
        contractAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      },
    ],
  },
  {
    id: "base",
    name: "Base",
    chainId: 8453,
    rpcUrl: "https://base-rpc.publicnode.com",
    explorerUrl: "https://basescan.org",
    icon: "/chains/base-icon.svg",
    tokens: [
      { ...ETH_MAINNET, icon: "/chains/base-icon.svg" },
      {
        symbol: "USDC",
        name: "USD Coin",
        decimals: 6,
        icon: USDC_ICON,
        contractAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      },
    ],
  },
  {
    id: "arbitrum",
    name: "Arbitrum",
    chainId: 42161,
    rpcUrl: "https://arbitrum-one-rpc.publicnode.com",
    explorerUrl: "https://arbiscan.io",
    icon: "/chains/arbitrum-icon.svg",
    tokens: [
      { ...ETH_MAINNET, icon: "/chains/arbitrum-icon.svg" },
      {
        symbol: "USDC",
        name: "USD Coin",
        decimals: 6,
        icon: USDC_ICON,
        contractAddress: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
      },
    ],
  },
];

const TESTNET_CHAINS: EvmChain[] = [
  {
    id: "ethereum-sepolia",
    name: "Ethereum Sepolia",
    chainId: 11155111,
    rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
    explorerUrl: "https://sepolia.etherscan.io",
    icon: "/chains/ethereum-sepolia-icon.svg",
    tokens: [
      ETH_TESTNET,
      {
        symbol: "USDC",
        name: "USD Coin",
        decimals: 6,
        icon: USDC_ICON,
        contractAddress: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
      },
    ],
  },
  {
    id: "base-sepolia",
    name: "Base Sepolia",
    chainId: 84532,
    rpcUrl: "https://base-sepolia-rpc.publicnode.com",
    explorerUrl: "https://sepolia.basescan.org",
    icon: "/chains/base-icon.svg",
    tokens: [
      { ...ETH_TESTNET, icon: "/chains/base-icon.svg" },
      {
        symbol: "USDC",
        name: "USD Coin",
        decimals: 6,
        icon: USDC_ICON,
        contractAddress: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      },
    ],
  },
  {
    id: "arbitrum-sepolia",
    name: "Arbitrum Sepolia",
    chainId: 421614,
    rpcUrl: "https://arbitrum-sepolia-rpc.publicnode.com",
    explorerUrl: "https://sepolia.arbiscan.io",
    icon: "/chains/arbitrum-sepolia-icon.svg",
    tokens: [
      { ...ETH_TESTNET, icon: "/chains/arbitrum-sepolia-icon.svg" },
      {
        symbol: "USDC",
        name: "USD Coin",
        decimals: 6,
        icon: USDC_ICON,
        contractAddress: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
      },
    ],
  },
];

export function getEvmChains(network: Network): EvmChain[] {
  return network === "mainnet" ? MAINNET_CHAINS : TESTNET_CHAINS;
}

export function getEvmChainById(id: string, network: Network): EvmChain | undefined {
  return getEvmChains(network).find((c) => c.id === id);
}
