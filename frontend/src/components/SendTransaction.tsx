"use client";

import { detectChain } from "@/lib/chain-utils";
import { EvmChain, EvmToken, getEvmChains } from "@/lib/evm-chains";
import { signBtc, signEvm } from "@/lib/hsm-client";
import { EVMAccountABI } from "@/lib/evm-account-artifact";
import { Chain, Network } from "@/lib/types";
import {
  ArrowUpRight,
  Bitcoin,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Cpu,
  ExternalLink,
  Loader2,
  Wallet,
  XCircle,
} from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { useAccount, useChainId, useWriteContract } from "wagmi";

interface SendTransactionProps {
  apiKey: string;
  network: Network;
  /** Active EVMAccount contract address from ContractManager (auto-detected). */
  activeContractAddress?: string | null;
}

type TxState = "idle" | "building" | "signing" | "broadcasting" | "success" | "error";

// ERC-20 transfer(address,uint256) function selector
const ERC20_TRANSFER_SELECTOR = "0xa9059cbb";

function encodeErc20Transfer(to: string, amount: bigint): string {
  const addressPadded = to.slice(2).toLowerCase().padStart(64, "0");
  const amountHex = amount.toString(16).padStart(64, "0");
  return ERC20_TRANSFER_SELECTOR + addressPadded + amountHex;
}

function parseTokenAmount(amount: string, decimals: number): bigint {
  const [whole = "0", frac = ""] = amount.split(".");
  const fracPadded = frac.padEnd(decimals, "0").slice(0, decimals);
  const base = 10n ** BigInt(decimals);
  return BigInt(whole) * base + BigInt(fracPadded || "0");
}

export default function SendTransaction({ apiKey, network, activeContractAddress }: SendTransactionProps) {
  const [address, setAddress] = useState("");
  const [amount, setAmount] = useState("");
  const [chain, setChain] = useState<Chain>(null);
  const [selectedEvmChain, setSelectedEvmChain] = useState<EvmChain | null>(null);
  const [selectedToken, setSelectedToken] = useState<EvmToken | null>(null);
  const [showChainDropdown, setShowChainDropdown] = useState(false);
  const [showTokenDropdown, setShowTokenDropdown] = useState(false);
  const [txState, setTxState] = useState<TxState>("idle");
  const [signature, setSignature] = useState<string | null>(null);
  const [txId, setTxId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedSig, setCopiedSig] = useState(false);
  const [contractAddress, setContractAddress] = useState("");
  const [broadcasterKey, setBroadcasterKey] = useState("");

  const { isConnected } = useAccount();
  const walletChainId = useChainId();
  const { writeContractAsync } = useWriteContract();
  const evmChains = getEvmChains(network);

  // Effective contract address: auto-detected takes priority, manual input is fallback
  const effectiveContractAddress = activeContractAddress || contractAddress;
  // Use connected wallet as broadcaster when wallet is connected and contract is active
  const useWalletAsBroadcaster =
    isConnected &&
    !!effectiveContractAddress &&
    !!selectedEvmChain &&
    walletChainId === selectedEvmChain.chainId;

  const handleAddressChange = (value: string) => {
    setAddress(value);
    const detected = detectChain(value);
    setChain(detected);
    if (detected === "evm" && !selectedEvmChain) {
      setSelectedEvmChain(evmChains[0]);
      setSelectedToken(evmChains[0].tokens[0]);
    }
    if (detected !== "evm") {
      setSelectedEvmChain(null);
      setSelectedToken(null);
    }
    reset();
  };

  const handleChainSelect = (evmChain: EvmChain) => {
    setSelectedEvmChain(evmChain);
    setSelectedToken(evmChain.tokens[0]);
    setShowChainDropdown(false);
    reset();
  };

  const handleTokenSelect = (token: EvmToken) => {
    setSelectedToken(token);
    setShowTokenDropdown(false);
    reset();
  };

  const reset = () => {
    setTxState("idle");
    setSignature(null);
    setTxId(null);
    setError(null);
  };

  const isProcessing = txState === "building" || txState === "signing" || txState === "broadcasting";

  const handleSend = async () => {
    if (!apiKey || !chain || !address || !amount) return;
    reset();

    try {
      if (chain === "evm" && selectedEvmChain && selectedToken) {
        await handleEvmSend();
      } else if (chain === "btc") {
        await handleBtcSend();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Transaction failed");
      setTxState("error");
    }
  };

  const handleEvmSend = async () => {
    if (!selectedEvmChain || !selectedToken) return;
    if (effectiveContractAddress) {
      return handleEvmContractSend();
    }

    setTxState("building");
    const { ethers } = await import("ethers");
    const provider = new ethers.JsonRpcProvider(selectedEvmChain.rpcUrl);
    const evmKeyRes = await import("@/lib/hsm-client").then((m) => m.getEvmKeyInfo(apiKey));
    if (!evmKeyRes.success || !evmKeyRes.data) throw new Error("Failed to get EVM key info");

    const fromAddress = evmKeyRes.data.address;
    const nonce = await provider.getTransactionCount(fromAddress);
    const feeData = await provider.getFeeData();

    const isNative = !selectedToken.contractAddress;
    const parsedAmount = parseTokenAmount(amount, selectedToken.decimals);

    const tx: Record<string, unknown> = {
      nonce,
      maxFeePerGas: feeData.maxFeePerGas,
      maxPriorityFeePerGas: feeData.maxPriorityFeePerGas,
      chainId: BigInt(selectedEvmChain.chainId),
      type: 2,
    };

    if (isNative) {
      tx.to = address;
      tx.value = parsedAmount;
      tx.gasLimit = 21000n;
    } else {
      tx.to = selectedToken.contractAddress;
      tx.value = 0n;
      tx.data = encodeErc20Transfer(address, parsedAmount);
      // Estimate gas for ERC-20 transfer
      const gasEstimate = await provider.estimateGas({
        from: fromAddress,
        to: selectedToken.contractAddress,
        data: tx.data as string,
      });
      tx.gasLimit = gasEstimate;
    }

    const unsignedTx = ethers.Transaction.from(tx);
    const txHash = ethers.keccak256(unsignedTx.unsignedSerialized);

    setTxState("signing");
    const signRes = await signEvm(apiKey, txHash.slice(2));
    if (!signRes.success || !signRes.data) throw new Error(signRes.error || "Signing failed");

    // Attach signature to transaction and broadcast
    const sigBytes = signRes.data.signature.startsWith("0x")
      ? signRes.data.signature
      : `0x${signRes.data.signature}`;
    unsignedTx.signature = ethers.Signature.from(sigBytes);
    const signedTxHex = unsignedTx.serialized;

    setTxState("broadcasting");
    const txResponse = await provider.broadcastTransaction(signedTxHex);

    setSignature(signRes.data.signature);
    setTxId(txResponse.hash);
    setTxState("success");
  };

  const handleEvmContractSend = async () => {
    if (!selectedEvmChain || !selectedToken || !effectiveContractAddress) return;
    if (!useWalletAsBroadcaster && !broadcasterKey) {
      throw new Error("Broadcaster private key is required (or connect your wallet)");
    }

    setTxState("building");
    const { computeEvmEip712Hash, broadcastExecuteWithHsm } = await import("@/lib/evm-contract-client");
    const { ethers } = await import("ethers");
    const chainId = selectedEvmChain.chainId;
    const isNative = !selectedToken.contractAddress;
    const parsedAmount = parseTokenAmount(amount, selectedToken.decimals);

    let to: string;
    let calldataHex: string;
    let valueWei: bigint;

    if (isNative) {
      to = address;
      calldataHex = "";
      valueWei = parsedAmount;
    } else {
      to = selectedToken.contractAddress!;
      calldataHex = encodeErc20Transfer(address, parsedAmount).slice(2); // strip 0x
      valueWei = 0n;
    }

    // Preflight: for native ETH sends, the contract itself must have enough ETH balance
    // (the broadcaster pays gas; the contract pays `value`).
    if (isNative && valueWei > 0n) {
      const provider = new ethers.JsonRpcProvider(selectedEvmChain.rpcUrl);
      const bal = await provider.getBalance(effectiveContractAddress);
      if (bal < valueWei) {
        throw new Error(
          `EVMAccount contract has insufficient ETH balance. Fund ${effectiveContractAddress} with testnet ETH first. ` +
          `Balance=${ethers.formatEther(bal)} ETH, required=${ethers.formatEther(valueWei)} ETH.`
        );
      }
    }

    const digestHex = await computeEvmEip712Hash(chainId, effectiveContractAddress, to, calldataHex, valueWei);

    setTxState("signing");
    const signRes = await signEvm(apiKey, digestHex);
    if (!signRes.success || !signRes.data) throw new Error(signRes.error || "Signing failed");

    setTxState("broadcasting");
    let txHash: string;

    if (useWalletAsBroadcaster) {
      // Use the connected wallet to broadcast via wagmi writeContractAsync
      const sig = signRes.data.signature.startsWith("0x")
        ? signRes.data.signature as `0x${string}`
        : `0x${signRes.data.signature}` as `0x${string}`;
      const calldataBytes = calldataHex.length > 0
        ? (`0x${calldataHex}` as `0x${string}`)
        : "0x" as `0x${string}`;
      txHash = await writeContractAsync({
        address: effectiveContractAddress as `0x${string}`,
        abi: EVMAccountABI,
        functionName: "executeWithHSM",
        args: [to as `0x${string}`, calldataBytes, valueWei, sig],
        // Avoid viem's fallback gasLimit (often 21,000,000) which can exceed L2 per-tx caps.
        gas: 500_000n,
      });
    } else {
      txHash = await broadcastExecuteWithHsm(
        selectedEvmChain.rpcUrl,
        effectiveContractAddress,
        to,
        calldataHex,
        valueWei,
        signRes.data.signature,
        broadcasterKey
      );
    }

    setSignature(signRes.data.signature);
    setTxId(txHash);
    setTxState("success");
  };

  const handleBtcSend = async () => {
    setTxState("building");
    const { buildBtcTransaction, broadcastTransaction } = await import("@/lib/btc-tx-builder");
    const btcKeyRes = await import("@/lib/hsm-client").then((m) => m.getBtcKeyInfo(apiKey));
    if (!btcKeyRes.success || !btcKeyRes.data) throw new Error("Failed to get BTC key info");

    const { internal_key } = btcKeyRes.data;
    const { deriveBtcAddress } = await import("@/lib/chain-utils");
    const fromAddress = deriveBtcAddress(btcKeyRes.data.public_key, network);

    const { psbtHex } = await buildBtcTransaction(
      fromAddress, address, amount, internal_key, network
    );

    setTxState("signing");
    const signRes = await signBtc(apiKey, psbtHex);
    if (!signRes.success || !signRes.data) throw new Error(signRes.error || "Signing failed");

    const signedTxHex = signRes.data.signature;

    setTxState("broadcasting");
    const broadcastTxId = await broadcastTransaction(signedTxHex, network);

    setSignature(signedTxHex);
    setTxId(broadcastTxId);
    setTxState("success");
  };

  const copySig = async () => {
    if (!signature) return;
    await navigator.clipboard.writeText(signature);
    setCopiedSig(true);
    setTimeout(() => setCopiedSig(false), 2000);
  };

  const getExplorerTxUrl = (): string | null => {
    if (!txId) return null;
    if (chain === "btc") {
      if (txId.includes("...")) return null;
      return `https://mempool.space/${network === "testnet" ? "testnet4/" : ""}tx/${txId}`;
    }
    if (chain === "evm" && selectedEvmChain) {
      return `${selectedEvmChain.explorerUrl}/tx/${txId}`;
    }
    return null;
  };

  if (!apiKey) return null;

  const statusLabel =
    txState === "building" ? "Constructing transaction..."
    : txState === "signing" ? "Requesting signature..."
    : txState === "broadcasting" ? "Broadcasting..."
    : null;

  const explorerUrl = getExplorerTxUrl();

  return (
    <div className="space-y-3">
      <h2 className="text-xs font-medium text-fg-muted uppercase tracking-wider">
        Send
      </h2>

      <div className="rounded-xl border border-border bg-card p-5 space-y-4">
        {/* Address */}
        <div>
          <label className="text-xs text-fg-muted mb-1.5 block">To</label>
          <input
            type="text"
            value={address}
            onChange={(e) => handleAddressChange(e.target.value)}
            placeholder="Enter address"
            className="w-full bg-bg-subtle border border-border rounded-lg text-sm font-mono text-fg py-2.5 px-3 placeholder:text-fg-muted/40"
          />
          {chain === "btc" && (
            <div className="flex items-center gap-1.5 mt-2">
              <Bitcoin className="w-3 h-3 text-btc" />
              <span className="text-xs text-btc">Bitcoin</span>
            </div>
          )}
          {chain === "evm" && effectiveContractAddress && (
            <div className="flex items-center gap-1.5 mt-2">
              <Cpu className="w-3 h-3 text-purple-400" />
              <span className="text-xs text-purple-400 font-mono truncate">via {effectiveContractAddress}</span>
            </div>
          )}
          {address && !chain && (
            <p className="text-xs text-error mt-1.5">Unrecognized address format</p>
          )}
        </div>

        {/* EVM Chain Selector */}
        {chain === "evm" && selectedEvmChain && (
          <div>
            <label className="text-xs text-fg-muted mb-1.5 block">Chain</label>
            <div className="relative">
              <button
                onClick={() => setShowChainDropdown(!showChainDropdown)}
                className="w-full flex items-center justify-between bg-bg-subtle border border-border rounded-lg text-sm text-fg py-2.5 px-3 cursor-pointer hover:border-fg-muted/40 transition-colors"
              >
                <div className="flex items-center gap-2">
                  <Image src={selectedEvmChain.icon} alt={selectedEvmChain.name} width={18} height={18} className="rounded-full w-[18px] h-[18px]" />
                  <span>{selectedEvmChain.name}</span>
                </div>
                <ChevronDown className="w-4 h-4 text-fg-muted" />
              </button>
              {showChainDropdown && (
                <div className="absolute z-10 mt-1 w-full bg-card border border-border rounded-lg shadow-lg overflow-hidden">
                  {evmChains.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => handleChainSelect(c)}
                      className={`w-full flex items-center gap-2 px-3 py-2.5 text-sm text-left cursor-pointer hover:bg-bg-subtle transition-colors ${
                        c.id === selectedEvmChain.id ? "bg-bg-subtle" : ""
                      }`}
                    >
                      <Image src={c.icon} alt={c.name} width={18} height={18} className="rounded-full w-[18px] h-[18px]" />
                      <span>{c.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* EVM Token Selector */}
        {chain === "evm" && selectedEvmChain && selectedToken && (
          <div>
            <label className="text-xs text-fg-muted mb-1.5 block">Token</label>
            <div className="relative">
              <button
                onClick={() => setShowTokenDropdown(!showTokenDropdown)}
                className="w-full flex items-center justify-between bg-bg-subtle border border-border rounded-lg text-sm text-fg py-2.5 px-3 cursor-pointer hover:border-fg-muted/40 transition-colors"
              >
                <div className="flex items-center gap-2">
                  <Image src={selectedToken.icon} alt={selectedToken.symbol} width={18} height={18} className="rounded-full w-[18px] h-[18px]" />
                  <span>{selectedToken.symbol}</span>
                  <span className="text-fg-muted text-xs">{selectedToken.name}</span>
                </div>
                <ChevronDown className="w-4 h-4 text-fg-muted" />
              </button>
              {showTokenDropdown && (
                <div className="absolute z-10 mt-1 w-full bg-card border border-border rounded-lg shadow-lg overflow-hidden">
                  {selectedEvmChain.tokens.map((t) => (
                    <button
                      key={t.symbol}
                      onClick={() => handleTokenSelect(t)}
                      className={`w-full flex items-center gap-2 px-3 py-2.5 text-sm text-left cursor-pointer hover:bg-bg-subtle transition-colors ${
                        t.symbol === selectedToken.symbol ? "bg-bg-subtle" : ""
                      }`}
                    >
                      <Image src={t.icon} alt={t.symbol} width={18} height={18} className="rounded-full w-[18px] h-[18px]" />
                      <span>{t.symbol}</span>
                      <span className="text-fg-muted text-xs">{t.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* EVMAccount contract address — only shown when not auto-detected */}
        {chain === "evm" && !activeContractAddress && (
          <div>
            <label className="text-xs text-fg-muted mb-1.5 block">
              EVMAccount contract address{" "}
              <span className="text-fg-muted/60">(optional — leave empty to send directly from HSM key)</span>
            </label>
            <input
              type="text"
              value={contractAddress}
              onChange={(e) => { setContractAddress(e.target.value); reset(); }}
              placeholder="0x... (paste your deployed EVMAccount address)"
              className="w-full bg-bg-subtle border border-border rounded-lg text-sm font-mono text-fg py-2.5 px-3 placeholder:text-fg-muted/40"
            />
          </div>
        )}

        {/* Broadcaster — wallet (auto) or private key (fallback) */}
        {chain === "evm" && effectiveContractAddress && (
          useWalletAsBroadcaster ? (
            <div className="flex items-center gap-2 bg-bg-subtle rounded-lg px-3 py-2.5 border border-border">
              <Wallet className="w-3.5 h-3.5 text-success shrink-0" />
              <span className="text-xs text-fg-muted">
                Broadcasting via connected wallet
              </span>
            </div>
          ) : (
            <div>
              <label className="text-xs text-fg-muted mb-1.5 block">Broadcaster private key</label>
              <input
                type="password"
                value={broadcasterKey}
                onChange={(e) => setBroadcasterKey(e.target.value)}
                placeholder="0x... (pays gas for the contract call)"
                className="w-full bg-bg-subtle border border-border rounded-lg text-sm font-mono text-fg py-2.5 px-3 placeholder:text-fg-muted/40"
              />
              <p className="text-[10px] text-fg-muted mt-1">
                Connect your wallet (top-right) to broadcast automatically, or paste a private key here.
              </p>
            </div>
          )
        )}

        {/* Amount */}
        {chain && (
          <div>
            <label className="text-xs text-fg-muted mb-1.5 block">Amount</label>
            <div className="relative">
              <input
                type="text"
                value={amount}
                onChange={(e) => { setAmount(e.target.value); reset(); }}
                placeholder="0.00"
                className="w-full bg-bg-subtle border border-border rounded-lg text-sm font-mono text-fg py-2.5 px-3 pr-14 placeholder:text-fg-muted/40"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-fg-muted">
                {chain === "btc" ? "BTC" : selectedToken?.symbol || "ETH"}
              </span>
            </div>
          </div>
        )}

        {/* Send Button */}
        {chain && amount && (
          <button
            onClick={handleSend}
            disabled={isProcessing || (chain === "evm" && !!effectiveContractAddress && !useWalletAsBroadcaster && !broadcasterKey)}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg bg-accent text-white text-sm font-medium hover:bg-accent-hover transition-colors disabled:opacity-50 cursor-pointer"
          >
            {isProcessing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                {statusLabel}
              </>
            ) : (
              <>
                <ArrowUpRight className="w-4 h-4" />
                Send
              </>
            )}
          </button>
        )}

        {/* Result */}
        {txState === "success" && (
          <div className="rounded-lg bg-success-subtle border border-success/20 p-4 space-y-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-success" />
              <span className="text-sm font-medium text-success">Transaction sent</span>
            </div>

            {txId && (
              <div>
                <span className="text-xs text-fg-muted block mb-1">Transaction ID</span>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-mono text-fg-secondary break-all">{txId}</span>
                  {explorerUrl && (
                    <a
                      href={explorerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shrink-0 text-accent hover:text-accent-hover"
                    >
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              </div>
            )}

            {signature && (
              <div>
                <span className="text-xs text-fg-muted block mb-1">Signature</span>
                <button
                  onClick={copySig}
                  className="flex items-start gap-2 group cursor-pointer text-left"
                >
                  <span className="text-[11px] font-mono text-fg-muted break-all leading-relaxed line-clamp-2">
                    {signature}
                  </span>
                  {copiedSig ? (
                    <Check className="w-3 h-3 text-success shrink-0 mt-0.5" />
                  ) : (
                    <Copy className="w-3 h-3 text-fg-muted group-hover:text-fg shrink-0 mt-0.5 transition-colors" />
                  )}
                </button>
              </div>
            )}
          </div>
        )}

        {txState === "error" && error && (
          <div className="rounded-lg bg-error-subtle border border-error/20 p-4">
            <div className="flex items-start gap-2">
              <XCircle className="w-4 h-4 text-error shrink-0 mt-0.5" />
              <span className="text-sm text-error">{error}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
