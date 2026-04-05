"use client";

import { useState, useEffect } from "react";
import Header from "@/components/Header";
import AuthPanel from "@/components/AuthPanel";
import KeyInfo from "@/components/KeyInfo";
import SendTransaction from "@/components/SendTransaction";
import RecoveryPanel from "@/components/RecoveryPanel";
import ContractManager from "@/components/ContractManager";
import { getSessions } from "@/lib/recovery-client";
import { getEvmKeyInfo } from "@/lib/hsm-client";
import { ContractRecord } from "@/lib/contract-store";
import { Session } from "@/lib/types";

export default function Home() {
  const [apiKey, setApiKey] = useState(() => {
    if (typeof window === "undefined") return "";
    return localStorage.getItem("hsm_api_key") ?? "";
  });
  const [recoverableSession, setRecoverableSession] = useState<Session | null>(null);
  const [hsmEvmAddress, setHsmEvmAddress] = useState<string | null>(null);
  const [activeContract, setActiveContract] = useState<ContractRecord | null>(null);
  const [staleContracts, setStaleContracts] = useState<ContractRecord[]>([]);

  // Check for pending recoverable session whenever apiKey changes
  useEffect(() => {
    if (!apiKey) return;
    getSessions(apiKey).then((res) => {
      if (res.success && res.data) {
        const pending = res.data.find((s) => s.status === "recoverable") ?? null;
        setRecoverableSession(pending);
      }
    });
    getEvmKeyInfo(apiKey).then((res) => {
      if (res.success && res.data) setHsmEvmAddress(res.data.address);
    });
  }, [apiKey]);

  const handleApiKeyChange = (key: string) => {
    setApiKey(key);
    if (key) {
      localStorage.setItem("hsm_api_key", key);
      return;
    }

    // Signed out: clear derived UI state.
    localStorage.removeItem("hsm_api_key");
    setRecoverableSession(null);
    setHsmEvmAddress(null);
    setActiveContract(null);
    setStaleContracts([]);
  };

  const handleRecovered = () => {
    setRecoverableSession(null);
  };

  // Pick the most relevant stale contract to pre-fill in recovery:
  // prefer the one whose hsmAddress matches the recoverable session's evm_address
  const recoveryInitialContract =
    staleContracts.find(
      (c) =>
        recoverableSession?.evm_address &&
        c.hsmAddress.toLowerCase() === recoverableSession.evm_address.toLowerCase()
    ) ?? staleContracts[0] ?? null;

  return (
    <div className="min-h-screen bg-bg">
      <Header />

      <main className="max-w-xl mx-auto px-6 py-8 space-y-6">
        <AuthPanel apiKey={apiKey} onApiKeyChange={handleApiKeyChange} />

        {apiKey && recoverableSession ? (
          <RecoveryPanel
            session={recoverableSession}
            apiKey={apiKey}
            network="testnet"
            onRecovered={handleRecovered}
            initialEvmContractAddress={recoveryInitialContract?.contractAddress}
          />
        ) : (
          <>
            <KeyInfo
              apiKey={apiKey}
              network="testnet"
              activeEvmContractAddress={activeContract?.contractAddress ?? null}
            />

            {/* Contract manager — only shown when EVM key is available */}
            {apiKey && hsmEvmAddress && (
              <ContractManager
                hsmAddress={hsmEvmAddress}
                onActiveContractChange={setActiveContract}
                onStaleContractsChange={setStaleContracts}
              />
            )}

            <SendTransaction
              apiKey={apiKey}
              network="testnet"
              activeContractAddress={activeContract?.contractAddress ?? null}
            />
          </>
        )}
      </main>
    </div>
  );
}
