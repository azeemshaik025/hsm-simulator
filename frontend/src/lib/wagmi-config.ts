import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { sepolia, baseSepolia, arbitrumSepolia } from "viem/chains";

export const wagmiConfig = createConfig({
  // Testnets only (project safety rule): never offer mainnet chains in the wallet UI.
  chains: [sepolia, baseSepolia, arbitrumSepolia],
  connectors: [injected()],
  transports: {
    [sepolia.id]: http(),
    [baseSepolia.id]: http(),
    [arbitrumSepolia.id]: http(),
  },
  ssr: true,
});

export const CHAIN_NAMES: Record<number, string> = {
  11155111: "Sepolia",
  84532: "Base Sepolia",
  421614: "Arbitrum Sepolia",
};

export const CHAIN_EXPLORERS: Record<number, string> = {
  11155111: "https://sepolia.etherscan.io",
  84532: "https://sepolia.basescan.org",
  421614: "https://sepolia.arbiscan.io",
};
