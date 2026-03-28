"use client";

import { useState, useEffect } from "react";
import Header from "@/components/Header";
import AuthPanel from "@/components/AuthPanel";
import KeyInfo from "@/components/KeyInfo";
import SendTransaction from "@/components/SendTransaction";
import RecoveryPanel from "@/components/RecoveryPanel";
import { getSessions } from "@/lib/recovery-client";
import { Network, Session } from "@/lib/types";

export default function Home() {
  const [apiKey, setApiKey] = useState("");
  const [network, setNetwork] = useState<Network>("testnet");
  const [recoverableSession, setRecoverableSession] = useState<Session | null>(null);

  useEffect(() => {
    const stored = localStorage.getItem("hsm_api_key");
    if (stored) setApiKey(stored);
    const storedNetwork = localStorage.getItem("hsm_network");
    if (storedNetwork === "testnet" || storedNetwork === "mainnet") {
      setNetwork(storedNetwork);
    }
  }, []);

  // Check for pending recoverable session whenever apiKey changes
  useEffect(() => {
    if (!apiKey) {
      setRecoverableSession(null);
      return;
    }
    getSessions(apiKey).then((res) => {
      if (res.success && res.data) {
        const pending = res.data.find((s) => s.status === "recoverable") ?? null;
        setRecoverableSession(pending);
      }
    });
  }, [apiKey]);

  const handleApiKeyChange = (key: string) => {
    setApiKey(key);
    if (key) localStorage.setItem("hsm_api_key", key);
    else localStorage.removeItem("hsm_api_key");
  };

  const handleNetworkChange = (newNetwork: Network) => {
    setNetwork(newNetwork);
    localStorage.setItem("hsm_network", newNetwork);
  };

  // Called by RecoveryPanel after successful recovery
  const handleRecovered = () => {
    setRecoverableSession(null);
  };

  return (
    <div className="min-h-screen bg-bg">
      <Header network={network} onNetworkChange={handleNetworkChange} />

      <main className="max-w-xl mx-auto px-6 py-8 space-y-6">
        <AuthPanel apiKey={apiKey} onApiKeyChange={handleApiKeyChange} />

        {apiKey && recoverableSession ? (
          <RecoveryPanel
            session={recoverableSession}
            apiKey={apiKey}
            network={network}
            onRecovered={handleRecovered}
          />
        ) : (
          <>
            <KeyInfo apiKey={apiKey} network={network} />
            <SendTransaction apiKey={apiKey} network={network} />
          </>
        )}
      </main>
    </div>
  );
}
