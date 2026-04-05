"use client";

import { BtcBalance, EvmBalance, fetchBtcBalance, fetchEvmBalances } from "@/lib/balance";
import { deriveBtcAddress } from "@/lib/chain-utils";
import { getBtcKeyInfo, getEvmKeyInfo } from "@/lib/hsm-client";
import { BtcKeyInfo, EvmKeyInfo, Network } from "@/lib/types";
import { Bitcoin, Check, Copy, Cpu, ExternalLink, RefreshCw } from "lucide-react";
import Image from "next/image";
import { useCallback, useEffect, useMemo, useState } from "react";

interface KeyInfoProps {
  apiKey: string;
  network: Network;
  activeEvmContractAddress?: string | null;
}

function AddressCard({
  icon: Icon,
  label,
  address,
  color,
  faucetUrl,
  faucetLabel,
}: {
  icon: React.ElementType;
  label: string;
  address: string | null;
  color: string;
  faucetUrl?: string;
  faucetLabel?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!address) return;
    await navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="rounded-xl border border-border bg-card p-4 hover:bg-card-hover transition-colors">
      <div className="flex items-center gap-2 mb-3">
        <div className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ backgroundColor: `${color}15` }}>
          <Icon className="w-3.5 h-3.5" style={{ color }} />
        </div>
        <span className="text-sm font-medium">{label}</span>
      </div>

      {address ? (
        <button
          onClick={handleCopy}
          className="group w-full text-left cursor-pointer"
        >
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono text-fg-secondary break-all leading-relaxed">
              {address}
            </span>
            <div className="shrink-0">
              {copied ? (
                <Check className="w-3.5 h-3.5 text-success" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-fg-muted group-hover:text-fg transition-colors" />
              )}
            </div>
          </div>
        </button>
      ) : (
        <span className="text-xs text-fg-muted">Not configured</span>
      )}

      {faucetUrl && (
        <a
          href={faucetUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-3 flex items-center gap-1 text-xs text-fg-muted hover:text-fg transition-colors w-fit"
        >
          <ExternalLink className="w-3 h-3" />
          {faucetLabel ?? "Get testnet funds"}
        </a>
      )}
    </div>
  );
}

export default function KeyInfo({ apiKey, network, activeEvmContractAddress }: KeyInfoProps) {
  const [btcInfo, setBtcInfo] = useState<BtcKeyInfo | null>(null);
  const [evmInfo, setEvmInfo] = useState<EvmKeyInfo | null>(null);
  const [btcBalance, setBtcBalance] = useState<BtcBalance | null>(null);
  const [evmBalances, setEvmBalances] = useState<EvmBalance[]>([]);
  const [loadingBalances, setLoadingBalances] = useState(false);

  useEffect(() => {
    if (!apiKey) return;
    const fetchInfo = async () => {
      const [btcRes, evmRes] = await Promise.all([
        getBtcKeyInfo(apiKey),
        getEvmKeyInfo(apiKey),
      ]);
      if (btcRes.success && btcRes.data) setBtcInfo(btcRes.data);
      if (evmRes.success && evmRes.data) setEvmInfo(evmRes.data);
    };
    fetchInfo();
  }, [apiKey]);

  const btcAddress = useMemo(() => {
    if (!btcInfo?.public_key) return null;
    try {
      return deriveBtcAddress(btcInfo.public_key, network);
    } catch {
      return null;
    }
  }, [btcInfo?.public_key, network]);

  const evmBalanceAddress = activeEvmContractAddress ?? evmInfo?.address ?? null;

  const refreshBalances = useCallback(async () => {
    setLoadingBalances(true);
    try {
      const promises: Promise<void>[] = [];

      if (btcAddress) {
        promises.push(
          fetchBtcBalance(btcAddress, network).then(setBtcBalance)
        );
      }

      if (evmBalanceAddress) {
        promises.push(
          fetchEvmBalances(evmBalanceAddress, network).then(setEvmBalances)
        );
      }

      await Promise.all(promises);
    } finally {
      setLoadingBalances(false);
    }
  }, [btcAddress, evmBalanceAddress, network]);

  // Fetch balances when addresses are available, then every 5 seconds
  useEffect(() => {
    if (!btcAddress && !evmBalanceAddress) return;
    refreshBalances();
    const interval = setInterval(refreshBalances, 5000);
    return () => clearInterval(interval);
  }, [btcAddress, evmBalanceAddress, refreshBalances]);

  if (!apiKey) return null;

  const hasBalances = btcBalance || evmBalances.length > 0;

  return (
    <div className="space-y-3">
      <h2 className="text-xs font-medium text-fg-muted uppercase tracking-wider">
        Your Wallets
      </h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <AddressCard
          icon={Bitcoin}
          label="Bitcoin (Testnet4)"
          address={btcAddress}
          color="#F7931A"
          faucetUrl="https://mempool.space/testnet4/faucet"
          faucetLabel="Bitcoin Testnet4 faucet"
        />
        <AddressCard
          icon={Cpu}
          label={activeEvmContractAddress ? "EVMAccount (Sepolia)" : "Ethereum (Sepolia)"}
          address={evmBalanceAddress}
          color="#627EEA"
          faucetUrl="https://cloud.google.com/application/web3/faucet/ethereum/sepolia"
          faucetLabel="Sepolia faucet (Google Cloud)"
        />
      </div>

      {/* Balances */}
      {hasBalances && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-medium text-fg-muted uppercase tracking-wider">
              Balances
            </h3>
            <button
              onClick={refreshBalances}
              disabled={loadingBalances}
              className="text-fg-muted hover:text-fg transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${loadingBalances ? "animate-spin" : ""}`} />
            </button>
          </div>

          <div className="rounded-xl border border-border bg-card divide-y divide-border">
            {/* BTC balance */}
            {btcBalance && (
              <div className="flex items-center justify-between px-4 py-3">
                <div className="flex items-center gap-3">
                  <div className="w-6 h-6 rounded-full bg-[#F7931A]/10 flex items-center justify-center">
                    <Bitcoin className="w-3.5 h-3.5 text-[#F7931A]" />
                  </div>
                  <div>
                    <span className="text-sm font-medium">BTC</span>
                    <span className="text-xs text-fg-muted ml-2">Bitcoin</span>
                  </div>
                </div>
                <span className={`text-sm font-mono ${parseFloat(btcBalance.balance) === 0 ? "text-fg-muted" : "text-fg"}`}>
                  {btcBalance.balance}
                </span>
              </div>
            )}

            {/* EVM balances */}
            {evmBalances.map((b) => (
              <BalanceRow
                key={`${b.chain}-${b.symbol}`}
                icon={b.icon}
                symbol={b.symbol}
                chainName={b.chainName}
                balance={b.balance}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function BalanceRow({
  icon,
  symbol,
  chainName,
  balance,
}: {
  icon: string;
  symbol: string;
  chainName: string;
  balance: string;
}) {
  const isZero = parseFloat(balance) === 0;

  return (
    <div className="flex items-center justify-between px-4 py-3">
      <div className="flex items-center gap-3">
        <Image
          src={icon}
          alt={symbol}
          width={24}
          height={24}
          className="rounded-full w-6 h-6"
        />
        <div>
          <span className="text-sm font-medium">{symbol}</span>
          <span className="text-xs text-fg-muted ml-2">{chainName}</span>
        </div>
      </div>
      <span className={`text-sm font-mono ${isZero ? "text-fg-muted" : "text-fg"}`}>
        {balance}
      </span>
    </div>
  );
}
