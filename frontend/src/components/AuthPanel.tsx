"use client";

import { useState } from "react";
import { getBtcKeyInfo } from "@/lib/hsm-client";
import { Loader2, LogOut, KeyRound } from "lucide-react";

interface AuthPanelProps {
  apiKey: string;
  onApiKeyChange: (apiKey: string) => void;
}

export default function AuthPanel({ apiKey, onApiKeyChange }: AuthPanelProps) {
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConnect = async () => {
    if (!input.trim()) return;
    setLoading(true);
    setError(null);
    try {
      // Validate the API key by making a test request
      const res = await getBtcKeyInfo(input.trim());
      if (res.success) {
        onApiKeyChange(input.trim());
      } else {
        setError(res.error || "Invalid API key");
      }
    } catch {
      setError("Cannot reach HSM server");
    } finally {
      setLoading(false);
    }
  };

  if (apiKey) {
    return (
      <div className="flex items-center justify-between py-3 px-4 rounded-lg bg-success-subtle border border-success/20">
        <div className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full bg-success" />
          <span className="text-sm text-success">Connected</span>
        </div>
        <button
          onClick={() => onApiKeyChange("")}
          className="flex items-center gap-1.5 text-xs text-fg-muted hover:text-fg transition-colors cursor-pointer"
        >
          <LogOut className="w-3 h-3" />
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-card p-5">
      <div className="flex items-center gap-2 mb-4">
        <KeyRound className="w-4 h-4 text-fg-muted" />
        <span className="text-sm font-medium">Connect to HSM</span>
      </div>

      <div className="flex gap-2">
        <input
          type="password"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && handleConnect()}
          placeholder="Enter API key"
          className="flex-1 bg-bg-subtle border border-border rounded-lg text-sm font-mono text-fg py-2.5 px-3 placeholder:text-fg-muted/40"
        />
        <button
          onClick={handleConnect}
          disabled={loading || !input.trim()}
          className="px-4 py-2.5 rounded-lg bg-accent text-white text-sm font-medium hover:bg-accent-hover transition-colors disabled:opacity-50 cursor-pointer"
        >
          {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : "Connect"}
        </button>
      </div>

      {error && (
        <p className="text-xs text-error mt-2">{error}</p>
      )}
    </div>
  );
}
