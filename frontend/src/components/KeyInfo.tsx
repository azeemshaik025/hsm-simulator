"use client";

import { useEffect, useState, useMemo } from "react";
import { getBtcKeyInfo, getEvmKeyInfo } from "@/lib/hsm-client";
import { deriveBtcAddress } from "@/lib/chain-utils";
import { BtcKeyInfo, EvmKeyInfo, Network } from "@/lib/types";
import { Copy, Check, Bitcoin, Cpu } from "lucide-react";

interface KeyInfoProps {
  apiKey: string;
  network: Network;
}

function AddressCard({
  icon: Icon,
  label,
  address,
  color,
}: {
  icon: React.ElementType;
  label: string;
  address: string | null;
  color: string;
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
    </div>
  );
}

export default function KeyInfo({ apiKey, network }: KeyInfoProps) {
  const [btcInfo, setBtcInfo] = useState<BtcKeyInfo | null>(null);
  const [evmInfo, setEvmInfo] = useState<EvmKeyInfo | null>(null);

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

  // Derive BTC address client-side from public key + selected network
  const btcAddress = useMemo(() => {
    if (!btcInfo?.public_key) return null;
    try {
      return deriveBtcAddress(btcInfo.public_key, network);
    } catch {
      return null;
    }
  }, [btcInfo?.public_key, network]);

  if (!apiKey) return null;

  return (
    <div className="space-y-3">
      <h2 className="text-xs font-medium text-fg-muted uppercase tracking-wider">
        Your Wallets
      </h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <AddressCard
          icon={Bitcoin}
          label="Bitcoin"
          address={btcAddress}
          color="#F7931A"
        />
        <AddressCard
          icon={Cpu}
          label="Ethereum"
          address={evmInfo?.address ?? null}
          color="#627EEA"
        />
      </div>
    </div>
  );
}
