"use client";

import { useState, useEffect } from "react";
import Header from "@/components/Header";
import AuthPanel from "@/components/AuthPanel";
import KeyInfo from "@/components/KeyInfo";
import SendTransaction from "@/components/SendTransaction";
import { Network } from "@/lib/types";

export default function Home() {
  const [apiKey, setApiKey] = useState("");
  const [network, setNetwork] = useState<Network>("testnet");

  useEffect(() => {
    const stored = localStorage.getItem("hsm_api_key");
    if (stored) setApiKey(stored);
    const storedNetwork = localStorage.getItem("hsm_network");
    if (storedNetwork === "testnet" || storedNetwork === "mainnet") {
      setNetwork(storedNetwork);
    }
  }, []);

  const handleApiKeyChange = (key: string) => {
    setApiKey(key);
    if (key) {
      localStorage.setItem("hsm_api_key", key);
    } else {
      localStorage.removeItem("hsm_api_key");
    }
  };

  const handleNetworkChange = (newNetwork: Network) => {
    setNetwork(newNetwork);
    localStorage.setItem("hsm_network", newNetwork);
  };

  return (
    <div className="min-h-screen bg-bg">
      <Header network={network} onNetworkChange={handleNetworkChange} />

      <main className="max-w-xl mx-auto px-6 py-8 space-y-6">
        <AuthPanel apiKey={apiKey} onApiKeyChange={handleApiKeyChange} />
        <KeyInfo apiKey={apiKey} network={network} />
        <SendTransaction apiKey={apiKey} network={network} />
      </main>
    </div>
  );
}
