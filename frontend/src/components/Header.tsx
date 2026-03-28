"use client";

import { checkHealth } from "@/lib/hsm-client";
import { Network } from "@/lib/types";
import { Shield } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

interface HeaderProps {
  network: Network;
  onNetworkChange: (network: Network) => void;
}

export default function Header({ network, onNetworkChange }: HeaderProps) {
  const [online, setOnline] = useState<boolean | null>(null);
  const pathname = usePathname();

  useEffect(() => {
    const check = async () => setOnline(await checkHealth());
    check();
    const i = setInterval(check, 30000);
    return () => clearInterval(i);
  }, []);

  return (
    <header className="border-b border-border">
      <div className="max-w-5xl mx-auto px-6 h-14 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <Shield className="w-4.5 h-4.5 text-accent" />
          <span className="text-sm font-semibold tracking-tight">
            HSM Simulator
          </span>
          <div className="flex items-center gap-1.5 ml-3">
            <div
              className={`w-1.5 h-1.5 rounded-full ${
                online === true
                  ? "bg-success"
                  : online === false
                  ? "bg-error"
                  : "bg-fg-muted"
              }`}
            />
            <span className="text-xs text-fg-muted">
              {online === true ? "Connected" : online === false ? "Offline" : "..."}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <nav className="flex items-center gap-1">
            <Link
              href="/"
              className={`text-xs px-2.5 py-1 rounded-md transition-colors ${
                pathname === "/"
                  ? "bg-bg-subtle text-fg font-medium"
                  : "text-fg-muted hover:text-fg"
              }`}
            >
              Signing
            </Link>
          </nav>

          <button
            onClick={() =>
              onNetworkChange(network === "testnet" ? "mainnet" : "testnet")
            }
            className="text-xs px-2.5 py-1 rounded-md border border-border text-fg-secondary hover:text-fg hover:border-border-hover transition-colors cursor-pointer"
          >
            {network === "testnet" ? "Testnet" : "Mainnet"}
          </button>
        </div>
      </div>
    </header>
  );
}
