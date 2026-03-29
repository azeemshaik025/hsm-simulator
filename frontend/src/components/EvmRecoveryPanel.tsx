"use client";

import { EvmChain, getEvmChains } from "@/lib/evm-chains";
import { getEvmKeyInfo } from "@/lib/hsm-client";
import { prepareEvmRecovery } from "@/lib/recovery-client";
import { broadcastContractCall, signAdminEip712 } from "@/lib/evm-recovery-signer";
import { Network } from "@/lib/types";
import {
  CheckCircle2,
  ChevronDown,
  Clock,
  KeyRound,
  Loader2,
  Lock,
  Check,
  Shield,
  XCircle,
} from "lucide-react";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";

// ────────────────────────────────────────────────────────────────────────────
// Types
// ────────────────────────────────────────────────────────────────────────────

type EvmPhase =
  | "setup"
  | "signing"
  | "proposing"
  | "waiting"
  | "ready"
  | "executing"
  | "success"
  | "setup_error"   // error that occurred during the setup form (stays on form)
  | "flow_error";   // error that occurred during signing / proposing / executing

interface EvmRecoveryPanelProps {
  apiKey: string;
  network: Network;
  onCompleted?: () => void;
}

// Fallback timelock used before the API response is available (seconds)
const DEFAULT_TIMELOCK_SECONDS = 120;

// ────────────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────────────

/** Convert an ETH amount string to a wei decimal string. */
function ethToWeiString(ethStr: string): string {
  if (!ethStr || ethStr === "0") return "0";
  const [whole = "0", frac = ""] = ethStr.split(".");
  const fracPadded = frac.padEnd(18, "0").slice(0, 18);
  const wei = BigInt(whole) * BigInt(10n ** 18n) + BigInt(fracPadded || "0");
  return wei.toString();
}

// ────────────────────────────────────────────────────────────────────────────
// Component
// ────────────────────────────────────────────────────────────────────────────

export default function EvmRecoveryPanel({
  apiKey,
  network,
  onCompleted,
}: EvmRecoveryPanelProps) {
  const evmChains = getEvmChains(network);

  // ── Setup form state ──────────────────────────────────────────────────────
  const [contractAddress, setContractAddress] = useState("");
  const [toAddress, setToAddress] = useState("");
  const [valueEth, setValueEth] = useState("");
  const [calldataHex, setCalldataHex] = useState("");
  const [adminKeysJson, setAdminKeysJson] = useState("");
  const [broadcasterKey, setBroadcasterKey] = useState("");
  const [selectedChain, setSelectedChain] = useState<EvmChain>(evmChains[0]);
  const [showChainDropdown, setShowChainDropdown] = useState(false);

  // ── Phase / flow state ────────────────────────────────────────────────────
  const [phase, setPhase] = useState<EvmPhase>("setup");
  const [error, setError] = useState<string | null>(null);
  const [timelockSeconds, setTimelockSeconds] = useState<number>(DEFAULT_TIMELOCK_SECONDS);

  // Signing phase
  const [adminKeys, setAdminKeys] = useState<string[]>([]);
  const [eip712Hash, setEip712Hash] = useState<string>("");
  const [collectedSigs, setCollectedSigs] = useState<string[]>([]);
  const [currentSignerIndex, setCurrentSignerIndex] = useState(0);
  const [signingInProgress, setSigningInProgress] = useState(false);

  // Proposing/waiting/executing
  const [proposeTxHash, setProposeTxHash] = useState<string | null>(null);
  const [executeTxHash, setExecuteTxHash] = useState<string | null>(null);
  const [executeCalldata, setExecuteCalldata] = useState<string>("");
  const [proposedAt, setProposedAt] = useState<number | null>(null);
  const [countdown, setCountdown] = useState(DEFAULT_TIMELOCK_SECONDS);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // ── Pre-populate contract address and timelock from HSM key info ──────────
  useEffect(() => {
    if (!apiKey) return;
    getEvmKeyInfo(apiKey).then((res) => {
      if (res.success && res.data) {
        if (res.data.contract_address) {
          setContractAddress(res.data.contract_address);
        }
        if (res.data.timelock_seconds) {
          setTimelockSeconds(res.data.timelock_seconds);
        }
      }
    });
  }, [apiKey]);

  // ── Countdown timer during waiting phase ──────────────────────────────────
  useEffect(() => {
    if (phase !== "waiting" || proposedAt === null) return;

    countdownRef.current = setInterval(() => {
      const elapsed = Math.floor((Date.now() - proposedAt) / 1000);
      const remaining = Math.max(0, timelockSeconds - elapsed);
      setCountdown(remaining);
      if (remaining === 0) {
        if (countdownRef.current) clearInterval(countdownRef.current);
        setPhase("ready");
      }
    }, 1000);

    return () => {
      if (countdownRef.current) clearInterval(countdownRef.current);
    };
  }, [phase, proposedAt, timelockSeconds]);

  // ── Step 1: Validate form and kick off signing ────────────────────────────
  const handleBeginRecovery = async () => {
    setError(null);
    try {
      // Parse admin keys
      let keys: string[];
      try {
        const parsed = JSON.parse(adminKeysJson);
        if (!Array.isArray(parsed)) {
          throw new Error(
            "Expected a JSON array of hex private key strings (64 chars without 0x)"
          );
        }
        keys = parsed.map((k: unknown, i: number) => {
          if (typeof k !== "string") {
            throw new Error(`Key at index ${i} is not a string`);
          }
          if (k.startsWith("0x") || k.startsWith("0X")) {
            throw new Error(
              `Key at index ${i} has a 0x prefix — remove the 0x prefix`
            );
          }
          if (k.length !== 64) {
            throw new Error(
              `Key at index ${i} must be exactly 64 hex characters (got ${k.length})`
            );
          }
          return k;
        });
      } catch (e) {
        throw new Error(
          `Invalid admin keys: ${e instanceof Error ? e.message : e}`
        );
      }

      if (!contractAddress) throw new Error("Contract address is required");
      if (!toAddress) throw new Error("Recipient address is required");
      if (!broadcasterKey) throw new Error("Broadcaster private key is required");

      const valueWei = ethToWeiString(valueEth || "0");
      const calldata = calldataHex.startsWith("0x")
        ? calldataHex.slice(2)
        : calldataHex;

      // Fetch eip712_hash with empty signatures first
      const res = await prepareEvmRecovery(apiKey, {
        contract_address: contractAddress,
        to: toAddress,
        calldata,
        value_wei: valueWei,
        admin_signatures: [],
        chain_id: selectedChain.chainId,
      });

      if (!res.success || !res.data) {
        throw new Error(res.error || "Failed to prepare EVM recovery");
      }

      setAdminKeys(keys);
      setEip712Hash(res.data.eip712_hash);
      setCollectedSigs([]);
      setCurrentSignerIndex(0);
      setPhase("signing");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Setup failed");
      setPhase("setup_error");
    }
  };

  // ── Step 2: Sign with current admin key ───────────────────────────────────
  const handleSignWithKey = async (keyIndex: number) => {
    setSigningInProgress(true);
    try {
      // Small delay to let the UI update before the synchronous crypto work
      await new Promise((r) => setTimeout(r, 50));
      const sig = signAdminEip712(eip712Hash, adminKeys[keyIndex]);
      setCollectedSigs((prev) => {
        const updated = [...prev];
        updated[keyIndex] = sig;
        return updated;
      });
      setCurrentSignerIndex(keyIndex + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Signing failed");
      setPhase("flow_error");
    } finally {
      setSigningInProgress(false);
    }
  };

  // ── Step 3: Propose after all admins have signed ─────────────────────────
  const handlePropose = async () => {
    setPhase("proposing");
    try {
      const valueWei = ethToWeiString(valueEth || "0");
      const calldata = calldataHex.startsWith("0x")
        ? calldataHex.slice(2)
        : calldataHex;

      // Re-call prepare with all collected signatures to get propose_calldata
      const res = await prepareEvmRecovery(apiKey, {
        contract_address: contractAddress,
        to: toAddress,
        calldata,
        value_wei: valueWei,
        admin_signatures: collectedSigs,
        chain_id: selectedChain.chainId,
      });

      if (!res.success || !res.data) {
        throw new Error(res.error || "Failed to get propose calldata");
      }

      const { propose_calldata, execute_calldata } = res.data;
      setExecuteCalldata(execute_calldata);

      const txHash = await broadcastContractCall(
        selectedChain.rpcUrl,
        contractAddress,
        propose_calldata,
        broadcasterKey,
      );

      setProposeTxHash(txHash);
      setProposedAt(Date.now());
      setCountdown(timelockSeconds);
      setPhase("waiting");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Proposal broadcast failed");
      setPhase("flow_error");
    }
  };

  // ── Step 4: Execute after timelock ───────────────────────────────────────
  const handleExecute = async () => {
    setPhase("executing");
    try {
      const txHash = await broadcastContractCall(
        selectedChain.rpcUrl,
        contractAddress,
        executeCalldata,
        broadcasterKey,
      );
      setExecuteTxHash(txHash);
      setPhase("success");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Execute broadcast failed");
      setPhase("flow_error");
    }
  };

  const allSigned =
    adminKeys.length > 0 && currentSignerIndex >= adminKeys.length;

  const explorerBase = selectedChain.explorerUrl;

  // ── Reset to setup ────────────────────────────────────────────────────────
  const handleReset = () => {
    setPhase("setup");
    setError(null);
    setShowChainDropdown(false);
    setAdminKeys([]);
    setEip712Hash("");
    setCollectedSigs([]);
    setCurrentSignerIndex(0);
    setProposeTxHash(null);
    setExecuteTxHash(null);
    setExecuteCalldata("");
    setProposedAt(null);
  };

  // ────────────────────────────────────────────────────────────────────────
  // Render
  // ────────────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-3">
      {/* Header */}
      <div className="flex items-center gap-2">
        <Shield className="w-4 h-4 text-warning" />
        <h3 className="text-sm font-medium text-warning">EVM Contract Recovery</h3>
      </div>

      {/* ── Setup / Setup-error form ── */}
      {(phase === "setup" || phase === "setup_error") && (
        <div className="rounded-xl border border-border bg-card p-5 space-y-4">
          {/* Chain selector */}
          <div>
            <label className="text-xs text-fg-muted mb-1.5 block">Chain</label>
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowChainDropdown(!showChainDropdown)}
                className="w-full flex items-center justify-between bg-bg-subtle border border-border rounded-lg text-sm text-fg py-2.5 px-3 cursor-pointer hover:border-fg-muted/40 transition-colors"
              >
                <div className="flex items-center gap-2">
                  <Image
                    src={selectedChain.icon}
                    alt={selectedChain.name}
                    width={18}
                    height={18}
                    className="rounded-full w-[18px] h-[18px]"
                  />
                  <span>{selectedChain.name}</span>
                </div>
                <ChevronDown className="w-4 h-4 text-fg-muted" />
              </button>
              {showChainDropdown && (
                <div className="absolute z-10 mt-1 w-full bg-card border border-border rounded-lg shadow-lg overflow-hidden">
                  {evmChains.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setSelectedChain(c);
                        setShowChainDropdown(false);
                      }}
                      className={`w-full flex items-center gap-2 px-3 py-2.5 text-sm text-left cursor-pointer hover:bg-bg-subtle transition-colors ${
                        c.id === selectedChain.id ? "bg-bg-subtle" : ""
                      }`}
                    >
                      <Image
                        src={c.icon}
                        alt={c.name}
                        width={18}
                        height={18}
                        className="rounded-full w-[18px] h-[18px]"
                      />
                      <span>{c.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Contract address */}
          <div>
            <label className="text-xs text-fg-muted mb-1.5 block">
              EVMAccount contract address
            </label>
            <input
              type="text"
              value={contractAddress}
              onChange={(e) => setContractAddress(e.target.value)}
              placeholder="0x..."
              className="w-full bg-bg-subtle border border-border rounded-lg text-sm font-mono text-fg py-2.5 px-3 placeholder:text-fg-muted/40"
            />
          </div>

          {/* Recipient */}
          <div>
            <label className="text-xs text-fg-muted mb-1.5 block">
              Recipient address (to)
            </label>
            <input
              type="text"
              value={toAddress}
              onChange={(e) => setToAddress(e.target.value)}
              placeholder="0x..."
              className="w-full bg-bg-subtle border border-border rounded-lg text-sm font-mono text-fg py-2.5 px-3 placeholder:text-fg-muted/40"
            />
          </div>

          {/* Value */}
          <div>
            <label className="text-xs text-fg-muted mb-1.5 block">Value (ETH)</label>
            <div className="relative">
              <input
                type="text"
                value={valueEth}
                onChange={(e) => setValueEth(e.target.value)}
                placeholder="0.0"
                className="w-full bg-bg-subtle border border-border rounded-lg text-sm font-mono text-fg py-2.5 px-3 pr-14 placeholder:text-fg-muted/40"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-fg-muted">
                ETH
              </span>
            </div>
          </div>

          {/* Calldata */}
          <div>
            <label className="text-xs text-fg-muted mb-1.5 block">
              Calldata hex{" "}
              <span className="text-fg-muted/60">(optional, empty for ETH transfer)</span>
            </label>
            <input
              type="text"
              value={calldataHex}
              onChange={(e) => setCalldataHex(e.target.value)}
              placeholder="0x... or leave empty"
              className="w-full bg-bg-subtle border border-border rounded-lg text-sm font-mono text-fg py-2.5 px-3 placeholder:text-fg-muted/40"
            />
          </div>

          {/* Admin keys */}
          <div>
            <label className="text-xs text-fg-muted mb-1.5 block">
              Admin private keys (JSON array)
            </label>
            <textarea
              value={adminKeysJson}
              onChange={(e) => setAdminKeysJson(e.target.value)}
              placeholder='["privkey1hex", "privkey2hex", ...]'
              rows={3}
              className="w-full bg-bg-subtle border border-border rounded-lg text-sm font-mono text-fg py-2.5 px-3 placeholder:text-fg-muted/40 resize-none"
            />
            <p className="text-[10px] text-fg-muted mt-1">
              Ethereum private keys as 64-character hex strings (no 0x prefix)
              for the admin signers of this EVMAccount contract.
            </p>
          </div>

          {/* Broadcaster key */}
          <div>
            <label className="text-xs text-fg-muted mb-1.5 block">
              Broadcaster private key{" "}
              <span className="text-fg-muted/60">(pays gas)</span>
            </label>
            <input
              type="password"
              value={broadcasterKey}
              onChange={(e) => setBroadcasterKey(e.target.value)}
              placeholder="hex private key (with or without 0x)"
              className="w-full bg-bg-subtle border border-border rounded-lg text-sm font-mono text-fg py-2.5 px-3 placeholder:text-fg-muted/40"
            />
          </div>

          {/* Error */}
          {phase === "setup_error" && error && (
            <div className="rounded-lg bg-error-subtle border border-error/20 p-4">
              <div className="flex items-start gap-2">
                <XCircle className="w-4 h-4 text-error shrink-0 mt-0.5" />
                <span className="text-sm text-error">{error}</span>
              </div>
            </div>
          )}

          {/* Begin button */}
          <button
            type="button"
            onClick={handleBeginRecovery}
            disabled={
              !contractAddress ||
              !toAddress ||
              !adminKeysJson ||
              !broadcasterKey
            }
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg bg-warning text-white text-sm font-medium hover:bg-warning/90 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <KeyRound className="w-4 h-4" />
            Begin EVM Recovery
          </button>
        </div>
      )}

      {/* ── Signing phase ── */}
      {phase === "signing" && (
        <div className="rounded-xl border border-border bg-card p-5 space-y-4">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-warning" />
            <span className="text-sm font-medium">Admin Signatures Required</span>
          </div>
          <p className="text-xs text-fg-muted">
            {adminKeys.length} admin key{adminKeys.length !== 1 ? "s" : ""}{" "}
            detected. Each admin must sign the EIP-712 hash to authorise the
            recovery proposal.
          </p>

          {eip712Hash && (
            <div className="rounded-lg bg-bg-subtle border border-border p-3">
              <span className="text-[10px] text-fg-muted block mb-1">
                EIP-712 hash (from backend)
              </span>
              <span className="text-[10px] font-mono text-fg break-all">
                {eip712Hash}
              </span>
            </div>
          )}

          <div className="space-y-2">
            {adminKeys.map((_, index) => {
              const isSigned = index < currentSignerIndex;
              const isCurrent = index === currentSignerIndex;
              const isLocked = index > currentSignerIndex;
              return (
                <div
                  key={index}
                  className={`flex items-center justify-between p-3 rounded-lg border transition-all ${
                    isSigned
                      ? "border-success/30 bg-success/5"
                      : isCurrent
                        ? "border-warning/50 bg-warning/5"
                        : "border-border bg-bg-subtle opacity-50"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-7 h-7 rounded-full flex items-center justify-center ${
                        isSigned
                          ? "bg-success/10"
                          : isCurrent
                            ? "bg-warning/10"
                            : "bg-fg-muted/10"
                      }`}
                    >
                      {isSigned ? (
                        <Check className="w-3.5 h-3.5 text-success" />
                      ) : isLocked ? (
                        <Lock className="w-3 h-3 text-fg-muted" />
                      ) : (
                        <KeyRound className="w-3.5 h-3.5 text-warning" />
                      )}
                    </div>
                    <div>
                      <span className="text-sm font-medium">Admin {index + 1}</span>
                      {isSigned && (
                        <span className="text-[10px] text-success ml-2">Signed</span>
                      )}
                      {isLocked && (
                        <span className="text-[10px] text-fg-muted ml-2">
                          Waiting
                        </span>
                      )}
                    </div>
                  </div>
                  {isCurrent && (
                    <button
                      type="button"
                      onClick={() => handleSignWithKey(index)}
                      disabled={signingInProgress}
                      className="px-3 py-1.5 rounded-md bg-warning text-white text-xs font-medium hover:bg-warning/90 transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      {signingInProgress ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        "Sign"
                      )}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {allSigned && (
            <button
              type="button"
              onClick={handlePropose}
              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg bg-warning text-white text-sm font-medium hover:bg-warning/90 transition-colors cursor-pointer"
            >
              <Shield className="w-4 h-4" />
              Broadcast Proposal
            </button>
          )}
        </div>
      )}

      {/* ── Proposing (broadcasting proposal tx) ── */}
      {phase === "proposing" && (
        <div className="rounded-xl border border-border bg-card p-5">
          <div className="flex items-center justify-center gap-2 py-4">
            <Loader2 className="w-4 h-4 animate-spin text-fg-muted" />
            <span className="text-sm text-fg-muted">
              Broadcasting proposal transaction...
            </span>
          </div>
        </div>
      )}

      {/* ── Waiting (timelock countdown) ── */}
      {phase === "waiting" && (
        <div className="rounded-xl border border-warning/30 bg-warning/5 p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-warning" />
            <span className="text-sm font-medium text-warning">
              Timelock in progress
            </span>
          </div>

          {proposeTxHash && (
            <div>
              <span className="text-[10px] text-fg-muted block mb-1">
                Proposal transaction
              </span>
              <a
                href={`${explorerBase}/tx/${proposeTxHash}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[11px] font-mono text-accent hover:underline break-all"
              >
                {proposeTxHash}
              </a>
            </div>
          )}

          <div className="flex flex-col items-center gap-1 py-2">
            <span className="text-3xl font-mono font-bold text-warning tabular-nums">
              {String(Math.floor(countdown / 60)).padStart(2, "0")}:
              {String(countdown % 60).padStart(2, "0")}
            </span>
            <span className="text-xs text-fg-muted">
              remaining — {timelockSeconds}s timelock
            </span>
          </div>

          <p className="text-xs text-fg-muted">
            After the timelock expires you can execute the recovery. Keep this
            page open or come back and click{" "}
            <span className="text-fg">Execute Recovery</span> once the timer
            reaches zero.
          </p>
        </div>
      )}

      {/* ── Ready to execute ── */}
      {phase === "ready" && (
        <div className="rounded-xl border border-success/20 bg-success/5 p-5 space-y-4">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-success" />
            <span className="text-sm font-medium text-success">
              Timelock expired — ready to execute
            </span>
          </div>

          {proposeTxHash && (
            <div>
              <span className="text-[10px] text-fg-muted block mb-1">
                Proposal transaction
              </span>
              <a
                href={`${explorerBase}/tx/${proposeTxHash}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[11px] font-mono text-accent hover:underline break-all"
              >
                {proposeTxHash}
              </a>
            </div>
          )}

          <button
            type="button"
            onClick={handleExecute}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg bg-success text-white text-sm font-medium hover:bg-success/90 transition-colors cursor-pointer"
          >
            <Shield className="w-4 h-4" />
            Execute Recovery
          </button>
        </div>
      )}

      {/* ── Executing ── */}
      {phase === "executing" && (
        <div className="rounded-xl border border-border bg-card p-5">
          <div className="flex items-center justify-center gap-2 py-4">
            <Loader2 className="w-4 h-4 animate-spin text-fg-muted" />
            <span className="text-sm text-fg-muted">
              Broadcasting execute transaction...
            </span>
          </div>
        </div>
      )}

      {/* ── Success ── */}
      {phase === "success" && executeTxHash && (
        <div className="rounded-xl border border-success/20 bg-success-subtle p-5 space-y-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-5 h-5 text-success" />
            <span className="text-sm font-medium text-success">
              EVM Recovery Executed
            </span>
          </div>

          {proposeTxHash && (
            <div>
              <span className="text-xs text-fg-muted block mb-1">
                Proposal transaction
              </span>
              <a
                href={`${explorerBase}/tx/${proposeTxHash}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-mono text-accent hover:underline break-all"
              >
                {proposeTxHash}
              </a>
            </div>
          )}

          <div>
            <span className="text-xs text-fg-muted block mb-1">
              Execute transaction
            </span>
            <a
              href={`${explorerBase}/tx/${executeTxHash}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-mono text-accent hover:underline break-all"
            >
              {executeTxHash}
            </a>
          </div>

          {onCompleted && (
            <button
              type="button"
              onClick={onCompleted}
              className="text-xs text-fg-muted hover:text-fg transition-colors cursor-pointer"
            >
              Continue to HSM →
            </button>
          )}
        </div>
      )}

      {/* ── Flow error (signing / proposing / executing) ── */}
      {phase === "flow_error" && error && (
        <div className="space-y-3">
          <div className="rounded-lg bg-error-subtle border border-error/20 p-4">
            <div className="flex items-start gap-2">
              <XCircle className="w-4 h-4 text-error shrink-0 mt-0.5" />
              <span className="text-sm text-error">{error}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={handleReset}
            className="text-xs text-fg-muted hover:text-fg transition-colors cursor-pointer"
          >
            ← Start over
          </button>
        </div>
      )}
    </div>
  );
}
