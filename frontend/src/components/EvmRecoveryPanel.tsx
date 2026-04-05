"use client";

import { EvmChain, getEvmChains } from "@/lib/evm-chains";
import { EvmBalance, fetchEvmBalances } from "@/lib/balance";
import { prepareEvmRecovery } from "@/lib/recovery-client";
import { broadcastContractCall, signAdminEip712 } from "@/lib/evm-recovery-signer";
import { EVMAccountABI } from "@/lib/evm-account-artifact";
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
import { ethers } from "ethers";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { useAccount, useChainId, useWriteContract } from "wagmi";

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
  /** Pre-fill the contract address field (e.g. from a stale contract in localStorage). */
  initialContractAddress?: string;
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

/** Mirrors EVMAccount._requestId in Solidity. Returns 0x-prefixed bytes32 hex. */
function computeRequestId(
  chainId: number,
  contractAddress: string,
  to: string,
  calldataHexNo0x: string,
  valueWeiDec: string,
): string {
  const calldataBytes =
    calldataHexNo0x.length > 0
      ? ethers.getBytes("0x" + calldataHexNo0x)
      : new Uint8Array(0);
  const dataHash = ethers.keccak256(calldataBytes);
  const encoded = ethers.AbiCoder.defaultAbiCoder().encode(
    ["uint256", "address", "address", "bytes32", "uint256"],
    [BigInt(chainId), contractAddress, to, dataHash, BigInt(valueWeiDec)],
  );
  return ethers.keccak256(encoded);
}

// ────────────────────────────────────────────────────────────────────────────
// Component
// ────────────────────────────────────────────────────────────────────────────

export default function EvmRecoveryPanel({
  apiKey,
  network,
  onCompleted,
  initialContractAddress,
}: EvmRecoveryPanelProps) {
  const { isConnected } = useAccount();
  const walletChainId = useChainId();
  const { writeContractAsync } = useWriteContract();

  const evmChains = getEvmChains(network);

  // ── Setup form state ──────────────────────────────────────────────────────
  const [contractAddress, setContractAddress] = useState(initialContractAddress ?? "");
  const [toAddress, setToAddress] = useState("");
  const [valueEth, setValueEth] = useState("");
  const [calldataHex, setCalldataHex] = useState("");
  const [adminKeysJson, setAdminKeysJson] = useState("");
  const [broadcasterKey, setBroadcasterKey] = useState("");
  const [selectedChain, setSelectedChain] = useState<EvmChain>(evmChains[0]);
  const [showChainDropdown, setShowChainDropdown] = useState(false);
  const [contractBalances, setContractBalances] = useState<EvmBalance[]>([]);
  const [loadingContractBalances, setLoadingContractBalances] = useState(false);

  // ── Phase / flow state ────────────────────────────────────────────────────
  const [phase, setPhase] = useState<EvmPhase>("setup");
  const [error, setError] = useState<string | null>(null);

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
  const [proposedAtSec, setProposedAtSec] = useState<number | null>(null);
  const [timelockSeconds, setTimelockSeconds] = useState(DEFAULT_TIMELOCK_SECONDS);
  // Used to approximate chain time without polling: chainNow ~= floor(Date.now()/1000) + offset.
  const [chainTimeOffsetSec, setChainTimeOffsetSec] = useState(0);
  const [countdown, setCountdown] = useState(DEFAULT_TIMELOCK_SECONDS);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Use the connected wallet as broadcaster when it's on the same chain.
  const useWalletAsBroadcaster = isConnected && walletChainId === selectedChain.chainId;

  useEffect(() => {
    if (initialContractAddress && !contractAddress) {
      setContractAddress(initialContractAddress);
    }
  }, [initialContractAddress, contractAddress]);

  useEffect(() => {
    if (!ethers.isAddress(contractAddress)) {
      setContractBalances([]);
      return;
    }
    let cancelled = false;
    setLoadingContractBalances(true);
    fetchEvmBalances(contractAddress, network)
      .then((balances) => {
        if (cancelled) return;
        setContractBalances(
          balances.filter((b) => b.chain === selectedChain.id)
        );
      })
      .catch(() => {
        if (cancelled) return;
        setContractBalances([]);
      })
      .finally(() => {
        if (cancelled) return;
        setLoadingContractBalances(false);
      });
    return () => {
      cancelled = true;
    };
  }, [contractAddress, network, selectedChain.id]);

  // ── Countdown timer during waiting phase ──────────────────────────────────
  useEffect(() => {
    if (phase !== "waiting" || proposedAtSec === null) return;

    countdownRef.current = setInterval(() => {
      const approxChainNow = Math.floor(Date.now() / 1000) + chainTimeOffsetSec;
      const readyAt = proposedAtSec + timelockSeconds;
      const remaining = Math.max(0, readyAt - approxChainNow);
      setCountdown(remaining);
      if (remaining === 0) {
        if (countdownRef.current) clearInterval(countdownRef.current);
        setPhase("ready");
      }
    }, 1000);

    return () => {
      if (countdownRef.current) clearInterval(countdownRef.current);
    };
  }, [phase, proposedAtSec, timelockSeconds, chainTimeOffsetSec]);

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
      if (!useWalletAsBroadcaster && !broadcasterKey) {
        throw new Error(
          "Broadcaster private key is required (or connect your wallet on the selected chain)"
        );
      }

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
      setProposedAtSec(null);
      setTimelockSeconds(DEFAULT_TIMELOCK_SECONDS);
      setChainTimeOffsetSec(0);
      setCountdown(DEFAULT_TIMELOCK_SECONDS);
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

      const requestId = computeRequestId(
        selectedChain.chainId,
        contractAddress,
        toAddress,
        calldata,
        valueWei,
      );

      let txHash: string;
      if (useWalletAsBroadcaster) {
        const calldataBytes =
          calldata.length > 0
            ? (`0x${calldata}` as `0x${string}`)
            : ("0x" as `0x${string}`);
        const sigs = collectedSigs.map((s) => `0x${s}` as `0x${string}`);

        txHash = await writeContractAsync({
          address: contractAddress as `0x${string}`,
          abi: EVMAccountABI,
          functionName: "proposeAdminExecution",
          args: [
            toAddress as `0x${string}`,
            calldataBytes,
            BigInt(valueWei),
            sigs,
          ],
          gas: 800_000n,
        });
      } else {
        txHash = await broadcastContractCall(
          selectedChain.rpcUrl,
          contractAddress,
          propose_calldata,
          broadcasterKey,
        );
      }

      setProposeTxHash(txHash);

      // Make the timelock countdown deterministic by anchoring it to on-chain timestamps.
      // We wait for the propose transaction to be mined, then read:
      // - proposedAt(requestId)
      // - timelockPeriod()
      // and compute a chain-time offset relative to local time.
      const provider = new ethers.JsonRpcProvider(selectedChain.rpcUrl);
      const receipt = await provider.waitForTransaction(txHash, 1);
      if (!receipt) throw new Error("Proposal transaction not found");
      if (receipt.status === 0) throw new Error("Proposal transaction reverted");

      const block = await provider.getBlock(receipt.blockNumber);
      if (!block) throw new Error("Failed to fetch proposal block");
      const localNowSec = Math.floor(Date.now() / 1000);
      setChainTimeOffsetSec(block.timestamp - localNowSec);

      const contract = new ethers.Contract(contractAddress, EVMAccountABI, provider);
      const onchainProposedAt = await contract.proposedAt(requestId);
      const onchainTimelock = await contract.timelockPeriod();

      const proposedAtNum = Number(onchainProposedAt);
      const timelockNum = Number(onchainTimelock);
      if (!Number.isFinite(proposedAtNum) || proposedAtNum <= 0) {
        throw new Error("Contract did not record the proposal (bad requestId or wrong contract)");
      }
      if (!Number.isFinite(timelockNum) || timelockNum <= 0) {
        throw new Error("Invalid timelockPeriod() returned by contract");
      }

      setProposedAtSec(proposedAtNum);
      setTimelockSeconds(timelockNum);
      setCountdown(Math.max(0, proposedAtNum + timelockNum - (block.timestamp)));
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
      const valueWei = ethToWeiString(valueEth || "0");
      const calldata = calldataHex.startsWith("0x")
        ? calldataHex.slice(2)
        : calldataHex;

      let txHash: string;
      if (useWalletAsBroadcaster) {
        const calldataBytes =
          calldata.length > 0
            ? (`0x${calldata}` as `0x${string}`)
            : ("0x" as `0x${string}`);
        txHash = await writeContractAsync({
          address: contractAddress as `0x${string}`,
          abi: EVMAccountABI,
          functionName: "executeAdminProposal",
          args: [toAddress as `0x${string}`, calldataBytes, BigInt(valueWei)],
          gas: 800_000n,
        });
      } else {
        txHash = await broadcastContractCall(
          selectedChain.rpcUrl,
          contractAddress,
          executeCalldata,
          broadcasterKey,
        );
      }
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
    setProposedAtSec(null);
    setTimelockSeconds(DEFAULT_TIMELOCK_SECONDS);
    setChainTimeOffsetSec(0);
    setCountdown(DEFAULT_TIMELOCK_SECONDS);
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

          {ethers.isAddress(contractAddress) && (
            <div className="rounded-lg border border-border bg-bg-subtle p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs text-fg-muted">
                  Contract balances ({selectedChain.name})
                </span>
                {loadingContractBalances && (
                  <Loader2 className="w-3 h-3 animate-spin text-fg-muted" />
                )}
              </div>
              <div className="space-y-1">
                {contractBalances.map((b) => (
                  <div key={`${b.chain}-${b.symbol}`} className="flex items-center justify-between text-xs">
                    <span className="text-fg-muted">{b.symbol}</span>
                    <span className="font-mono text-fg">{b.balance}</span>
                  </div>
                ))}
                {!loadingContractBalances && contractBalances.length === 0 && (
                  <div className="text-xs text-fg-muted">No balances found for this chain.</div>
                )}
              </div>
            </div>
          )}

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
            {useWalletAsBroadcaster ? (
              <div className="w-full bg-bg-subtle border border-border rounded-lg text-xs text-fg-muted py-2.5 px-3">
                Wallet connected on this chain. Broadcasting will use your wallet
                (no broadcaster key needed).
              </div>
            ) : (
              <input
                type="password"
                value={broadcasterKey}
                onChange={(e) => setBroadcasterKey(e.target.value)}
                placeholder="hex private key (with or without 0x)"
                className="w-full bg-bg-subtle border border-border rounded-lg text-sm font-mono text-fg py-2.5 px-3 placeholder:text-fg-muted/40"
              />
            )}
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
              (!useWalletAsBroadcaster && !broadcasterKey)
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
