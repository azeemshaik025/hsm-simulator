"use client";

import { broadcastTransaction } from "@/lib/btc-tx-builder";
import { deriveBtcAddress } from "@/lib/chain-utils";
import { getBtcApi } from "@/lib/network-config";
import { markRecovered, prepareRecovery } from "@/lib/recovery-client";
import { assembleRecoveryTx, signWithSingleKey } from "@/lib/recovery-signer";
import { Network, PrepareResult, Session } from "@/lib/types";
import EvmRecoveryPanel from "@/components/EvmRecoveryPanel";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  KeyRound,
  Loader2,
  Lock,
  Shield,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";

type RecoveryPhase = "keys" | "signing" | "broadcasting" | "success" | "error";

interface RecoveryPanelProps {
  session: Session;
  apiKey: string;
  network: Network;
  onRecovered: () => void;
  /** Pre-fill EVMAccount contract address in the EVM recovery panel. */
  initialEvmContractAddress?: string;
}

export default function RecoveryPanel({
  session,
  apiKey,
  network,
  onRecovered,
  initialEvmContractAddress,
}: RecoveryPanelProps) {
  const isEvmOnlySession = session.evm_only === true;
  const [phase, setPhase] = useState<RecoveryPhase>("keys");
  const [destination, setDestination] = useState("");
  const [adminKeysJson, setAdminKeysJson] = useState("");
  const [adminKeys, setAdminKeys] = useState<string[]>([]);
  const [prepareData, setPrepareData] = useState<PrepareResult | null>(null);
  const [currentSignerIndex, setCurrentSignerIndex] = useState(0);
  const [signaturesPerKey, setSignaturesPerKey] = useState<string[][]>([]);
  const [signingInProgress, setSigningInProgress] = useState(false);
  const [preparingTx, setPreparingTx] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [txId, setTxId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [skipping, setSkipping] = useState(false);
  const [showEvmRecovery, setShowEvmRecovery] = useState(false);
  const [resolvedInitialEvmContractAddress, setResolvedInitialEvmContractAddress] =
    useState<string>(initialEvmContractAddress ?? "");

  useEffect(() => {
    if (typeof window === "undefined") return;

    try {
      const raw = localStorage.getItem("hsm_evm_contracts");
      if (!raw) {
        if (initialEvmContractAddress) {
          setResolvedInitialEvmContractAddress(initialEvmContractAddress);
        }
        return;
      }

      const contracts = JSON.parse(raw) as Array<{
        contractAddress?: string;
        deployedAt?: number;
      }>;

      const latest = contracts
        .filter((c) => typeof c.contractAddress === "string" && c.contractAddress.length > 0)
        .sort((a, b) => (b.deployedAt ?? 0) - (a.deployedAt ?? 0));

      if (latest[0]?.contractAddress) {
        setResolvedInitialEvmContractAddress(latest[0].contractAddress);
        return;
      }
      if (initialEvmContractAddress) {
        setResolvedInitialEvmContractAddress(initialEvmContractAddress);
      }
    } catch {
      if (initialEvmContractAddress) {
        setResolvedInitialEvmContractAddress(initialEvmContractAddress);
      }
    }
  }, [initialEvmContractAddress]);

  useEffect(() => {
    if (isEvmOnlySession) {
      setBalance(null);
      setShowEvmRecovery(true);
      return;
    }
    const fetchBalance = async () => {
      try {
        const address = deriveBtcAddress(session.public_key, network);
        const apiBase = getBtcApi(network);
        const res = await fetch(`${apiBase}/address/${address}/utxo`);
        const utxos: Array<{ value: number }> = await res.json();
        setBalance(utxos.reduce((sum, u) => sum + u.value, 0));
      } catch {
        setBalance(null);
      }
    };
    fetchBalance();
  }, [session, network, isEvmOnlySession]);

  const handleSkip = async () => {
    setSkipping(true);
    try {
      await markRecovered(apiKey, session.id);
      onRecovered();
    } catch {
      setSkipping(false);
    }
  };

  const handleProceedToSigning = async () => {
    if (!destination || !adminKeysJson) return;
    try {
      let keys: string[];
      try {
        keys = JSON.parse(adminKeysJson);
        if (!Array.isArray(keys) || keys.some((k) => typeof k !== "string" || k.length !== 64)) {
          throw new Error("Expected a JSON array of 64-character hex strings");
        }
      } catch (e) {
        throw new Error(`Invalid admin keys: ${e instanceof Error ? e.message : e}`);
      }

      setAdminKeys(keys);
      setPreparingTx(true);

      const address = deriveBtcAddress(session.public_key, network);
      const apiBase = getBtcApi(network);
      const utxoRes = await fetch(`${apiBase}/address/${address}/utxo`);
      const utxos: Array<{ txid: string; vout: number; value: number }> = await utxoRes.json();

      if (utxos.length === 0) throw new Error("No UTXOs found. Nothing to recover.");

      const res = await prepareRecovery(apiKey, {
        session_id: session.id,
        destination_address: destination,
        network,
        utxos,
      });

      if (!res.success || !res.data) throw new Error(res.error || "Failed to prepare recovery");

      setPrepareData(res.data);
      setCurrentSignerIndex(0);
      setSignaturesPerKey([]);
      setPhase("signing");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to prepare");
      setPhase("error");
    } finally {
      setPreparingTx(false);
    }
  };

  const handleSignWithKey = async (keyIndex: number) => {
    if (!prepareData) return;
    setSigningInProgress(true);
    try {
      await new Promise((r) => setTimeout(r, 500));
      const sigs = signWithSingleKey(prepareData.sighashes, adminKeys[keyIndex]);
      setSignaturesPerKey((prev) => {
        const updated = [...prev];
        updated[keyIndex] = sigs;
        return updated;
      });
      setCurrentSignerIndex(keyIndex + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Signing failed");
      setPhase("error");
    } finally {
      setSigningInProgress(false);
    }
  };

  const handleSubmitRecovery = async () => {
    if (!prepareData) return;
    try {
      setPhase("broadcasting");

      const numInputs = prepareData.sighashes.length;
      const signaturesPerInput: string[][] = [];
      for (let i = 0; i < numInputs; i++) {
        signaturesPerInput.push(adminKeys.map((_, keyIdx) => signaturesPerKey[keyIdx][i]));
      }

      const signedTxHex = assembleRecoveryTx(
        prepareData.unsigned_tx_hex,
        signaturesPerInput,
        prepareData.script_hex,
        prepareData.control_block_hex,
      );

      const broadcastedTxId = await broadcastTransaction(signedTxHex, network);
      setTxId(broadcastedTxId);

      await markRecovered(apiKey, session.id);
      setPhase("success");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Broadcast failed");
      setPhase("error");
    }
  };

  const allSigned = adminKeys.length > 0 && currentSignerIndex >= adminKeys.length;
  const explorerUrl = txId
    ? `https://mempool.space/${network === "testnet" ? "testnet4/" : ""}tx/${txId}`
    : null;

  const canSkipBtcRecovery = isEvmOnlySession || balance === 0;

  return (
    <div className="space-y-3">
      <h2 className="text-xs font-medium text-fg-muted uppercase tracking-wider">
        Recovery required
      </h2>

      {/* Session info card */}
      <div className="rounded-xl border border-warning/30 bg-warning/5 p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Shield className="w-4 h-4 text-warning" />
          <span className="text-sm font-medium text-warning">Session #{session.id} awaiting recovery</span>
        </div>
        <p className="text-xs text-fg-muted">
          {isEvmOnlySession
            ? "This recoverable session has no Bitcoin Taproot data (EVM-only configuration). Use EVM contract recovery below, or dismiss to continue."
            : balance === 0
              ? "This session has no funds. You can safely dismiss it and continue."
              : "A previous HSM session may have funds. Recover them before using the HSM again."}
        </p>
        {!isEvmOnlySession && balance !== null && (
          <div className="text-xs text-fg-muted">
            Balance:{" "}
            <span className="font-mono text-fg">{(balance / 1e8).toFixed(8)} BTC</span>
          </div>
        )}
        <div className="text-xs font-mono text-fg-muted truncate">
          {isEvmOnlySession ? session.evm_address ?? "" : session.public_key}
        </div>
        {canSkipBtcRecovery && (
          <button
            onClick={handleSkip}
            disabled={skipping}
            className="flex items-center gap-2 text-xs text-fg-muted hover:text-fg transition-colors disabled:opacity-50 cursor-pointer"
          >
            {skipping ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCircle2 className="w-3 h-3" />}
            {isEvmOnlySession
              ? "Dismiss — continue to HSM"
              : "Nothing to recover — continue to HSM"}
          </button>
        )}
      </div>

      {/* Recovery form */}
      {(phase === "keys" || phase === "error") && !isEvmOnlySession && (
        <div className="rounded-xl border border-border bg-card p-5 space-y-4">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-fg-muted" />
            <span className="text-sm font-medium">Recover Funds</span>
          </div>

          <div>
            <label className="text-xs text-fg-muted mb-1.5 block">Destination address</label>
            <input
              type="text"
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              placeholder="tb1q... or bc1q..."
              className="w-full bg-bg-subtle border border-border rounded-lg text-sm font-mono text-fg py-2.5 px-3 placeholder:text-fg-muted/40"
            />
          </div>

          <div>
            <label className="text-xs text-fg-muted mb-1.5 block">Admin private keys (JSON array)</label>
            <textarea
              value={adminKeysJson}
              onChange={(e) => setAdminKeysJson(e.target.value)}
              placeholder='["privkey1hex", "privkey2hex", ...]'
              rows={3}
              className="w-full bg-bg-subtle border border-border rounded-lg text-sm font-mono text-fg py-2.5 px-3 placeholder:text-fg-muted/40 resize-none"
            />
            <p className="text-[10px] text-fg-muted mt-1">
              Same JSON array as in Settings.example.toml (admin private keys for recovery signing).
            </p>
          </div>

          {destination && adminKeysJson && (
            <button
              onClick={handleProceedToSigning}
              disabled={preparingTx || balance === 0}
              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg bg-warning text-white text-sm font-medium hover:bg-warning/90 transition-colors disabled:opacity-50 cursor-pointer"
            >
              {preparingTx ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Preparing transaction...
                </>
              ) : (
                <>
                  <KeyRound className="w-4 h-4" />
                  Begin Recovery
                </>
              )}
            </button>
          )}

          {phase === "error" && error && (
            <div className="rounded-lg bg-error-subtle border border-error/20 p-4">
              <div className="flex items-start gap-2">
                <XCircle className="w-4 h-4 text-error shrink-0 mt-0.5" />
                <span className="text-sm text-error">{error}</span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Signing steps */}
      {phase === "signing" && !isEvmOnlySession && (
        <div className="rounded-xl border border-border bg-card p-5 space-y-4">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-warning" />
            <span className="text-sm font-medium">Admin Signatures Required</span>
          </div>
          <p className="text-xs text-fg-muted">
            {adminKeys.length} admin keys detected. Each admin must sign to authorize the recovery.
          </p>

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
                    <div className={`w-7 h-7 rounded-full flex items-center justify-center ${
                      isSigned ? "bg-success/10" : isCurrent ? "bg-warning/10" : "bg-fg-muted/10"
                    }`}>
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
                      {isSigned && <span className="text-[10px] text-success ml-2">Signed</span>}
                      {isLocked && <span className="text-[10px] text-fg-muted ml-2">Waiting</span>}
                    </div>
                  </div>
                  {isCurrent && (
                    <button
                      onClick={() => handleSignWithKey(index)}
                      disabled={signingInProgress}
                      className="px-3 py-1.5 rounded-md bg-warning text-white text-xs font-medium hover:bg-warning/90 transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      {signingInProgress ? <Loader2 className="w-3 h-3 animate-spin" /> : "Sign"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {allSigned && (
            <button
              onClick={handleSubmitRecovery}
              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg bg-success text-white text-sm font-medium hover:bg-success/90 transition-colors cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              Submit Recovery Transaction
            </button>
          )}

          {error && (
            <div className="rounded-lg bg-error-subtle border border-error/20 p-4">
              <div className="flex items-start gap-2">
                <XCircle className="w-4 h-4 text-error shrink-0 mt-0.5" />
                <span className="text-sm text-error">{error}</span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Broadcasting */}
      {phase === "broadcasting" && !isEvmOnlySession && (
        <div className="rounded-xl border border-border bg-card p-5">
          <div className="flex items-center justify-center gap-2 py-4">
            <Loader2 className="w-4 h-4 animate-spin text-fg-muted" />
            <span className="text-sm text-fg-muted">Broadcasting recovery transaction...</span>
          </div>
        </div>
      )}

      {/* Success */}
      {phase === "success" && txId && !isEvmOnlySession && (
        <div className="rounded-xl border border-success/20 bg-success-subtle p-5 space-y-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-5 h-5 text-success" />
            <span className="text-sm font-medium text-success">Funds Recovered</span>
          </div>
          <div>
            <span className="text-xs text-fg-muted block mb-1">Transaction ID</span>
            <div className="flex items-center gap-2">
              <span className="text-xs font-mono text-fg-secondary break-all">{txId}</span>
              {explorerUrl && (
                <a href={explorerUrl} target="_blank" rel="noopener noreferrer" className="shrink-0 text-accent hover:text-accent-hover">
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>
          <button
            onClick={onRecovered}
            className="text-xs text-fg-muted hover:text-fg transition-colors cursor-pointer"
          >
            Continue to HSM →
          </button>
        </div>
      )}

      {/* EVM Recovery — collapsible section */}
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        <button
          type="button"
          onClick={() => setShowEvmRecovery((v) => !v)}
          className="w-full flex items-center justify-between px-5 py-3.5 text-left hover:bg-bg-subtle transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-warning" />
            <span className="text-sm font-medium">EVM Contract Recovery</span>
          </div>
          {showEvmRecovery ? (
            <ChevronUp className="w-4 h-4 text-fg-muted" />
          ) : (
            <ChevronDown className="w-4 h-4 text-fg-muted" />
          )}
        </button>

        {showEvmRecovery && (
          <div className="px-5 pb-5 pt-1 border-t border-border">
            <p className="text-xs text-fg-muted mb-4">
              Recover funds held in an EVMAccount smart contract by gathering
              admin signatures and executing the timelock-protected proposal
              flow.
            </p>
            <EvmRecoveryPanel
              apiKey={apiKey}
              network={network}
              onCompleted={onRecovered}
              initialContractAddress={resolvedInitialEvmContractAddress}
            />
          </div>
        )}
      </div>
    </div>
  );
}
