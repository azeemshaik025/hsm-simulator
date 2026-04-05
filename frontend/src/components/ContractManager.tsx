"use client";

import {
  EVMAccountABI,
  EVMAccountBytecode,
  DEMO_ADMIN_ADDRESSES,
  DEMO_REQUIRED_ADMIN_SIGNATURES,
  DEMO_TIMELOCK_PERIOD,
} from "@/lib/evm-account-artifact";
import {
  addContract,
  ContractRecord,
  getActiveContract,
  getStaleContracts,
} from "@/lib/contract-store";
import { CHAIN_EXPLORERS, CHAIN_NAMES } from "@/lib/wagmi-config";
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Loader2,
  PackagePlus,
  RefreshCw,
  Shield,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useAccount, useChainId, usePublicClient, useWalletClient } from "wagmi";

interface ContractManagerProps {
  /** Current HSM Ethereum address (from /evm/key-info) */
  hsmAddress: string | null;
  onActiveContractChange: (contract: ContractRecord | null) => void;
  onStaleContractsChange: (contracts: ContractRecord[]) => void;
}

export default function ContractManager({
  hsmAddress,
  onActiveContractChange,
  onStaleContractsChange,
}: ContractManagerProps) {
  const { isConnected, address: walletAddress } = useAccount();
  const chainId = useChainId();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient();

  const [activeContract, setActiveContract] = useState<ContractRecord | null>(null);
  const [staleContracts, setStaleContracts] = useState<ContractRecord[]>([]);
  const [deploying, setDeploying] = useState(false);
  const [deployError, setDeployError] = useState<string | null>(null);
  const [copiedAddress, setCopiedAddress] = useState<string | null>(null);
  const [showStale, setShowStale] = useState(false);

  const refreshContracts = useCallback(() => {
    if (!hsmAddress) return;
    const active = getActiveContract(hsmAddress, chainId);
    const stale = getStaleContracts(hsmAddress);
    setActiveContract(active);
    setStaleContracts(stale);
    onActiveContractChange(active);
    onStaleContractsChange(stale);
  }, [hsmAddress, chainId, onActiveContractChange, onStaleContractsChange]);

  useEffect(() => {
    refreshContracts();
  }, [refreshContracts]);

  const handleDeploy = async () => {
    if (!walletClient || !publicClient || !hsmAddress) return;
    setDeploying(true);
    setDeployError(null);
    try {
      const hash = await walletClient.deployContract({
        abi: EVMAccountABI,
        bytecode: EVMAccountBytecode,
        args: [
          hsmAddress as `0x${string}`,
          DEMO_ADMIN_ADDRESSES,
          DEMO_REQUIRED_ADMIN_SIGNATURES,
          DEMO_TIMELOCK_PERIOD,
        ],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (!receipt.contractAddress) throw new Error("No contract address in receipt");
      const record: ContractRecord = {
        hsmAddress,
        contractAddress: receipt.contractAddress,
        chainId,
        chainName: CHAIN_NAMES[chainId] ?? `Chain ${chainId}`,
        deployedAt: Date.now(),
      };
      addContract(record);
      refreshContracts();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setDeployError(msg.includes("User rejected") ? "Transaction rejected." : msg.slice(0, 120));
    } finally {
      setDeploying(false);
    }
  };

  const copyAddress = async (addr: string) => {
    await navigator.clipboard.writeText(addr);
    setCopiedAddress(addr);
    setTimeout(() => setCopiedAddress(null), 2000);
  };

  const explorerUrl = (addr: string) => {
    const base = CHAIN_EXPLORERS[chainId] ?? "https://etherscan.io";
    return `${base}/address/${addr}`;
  };

  if (!hsmAddress) return null;

  const chainName = CHAIN_NAMES[chainId] ?? `Chain ${chainId}`;
  const isSupportedChain = CHAIN_NAMES[chainId] != null;
  const supportedChainNames = Object.values(CHAIN_NAMES).join(", ");

  return (
    <div className="space-y-3">
      <h2 className="text-xs font-medium text-fg-muted uppercase tracking-wider">
        EVMAccount Contract
      </h2>

      <div className="rounded-xl border border-border bg-card p-4 space-y-3">
        {/* Unsupported chain guard (testnets-only project) */}
        {isConnected && !isSupportedChain && (
          <div className="flex items-start gap-2 rounded-lg bg-warning/10 border border-warning/20 px-3 py-2">
            <AlertTriangle className="w-3.5 h-3.5 text-warning shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="text-[11px] text-warning">
                Your wallet is on an unsupported network ({chainName}). This project is
                testnets-only to avoid accidental mainnet deployments.
              </p>
              <p className="text-[11px] text-warning/90">
                Switch your wallet to one of: {supportedChainNames}
              </p>
            </div>
          </div>
        )}

        {/* Active contract */}
        {activeContract ? (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <div className="w-1.5 h-1.5 rounded-full bg-success" />
              <span className="text-xs font-medium text-success">Active on {activeContract.chainName}</span>
              <button
                onClick={refreshContracts}
                className="ml-auto text-fg-muted hover:text-fg transition-colors cursor-pointer"
                title="Refresh"
              >
                <RefreshCw className="w-3 h-3" />
              </button>
            </div>

            <div className="flex items-center gap-2 bg-bg-subtle rounded-lg px-3 py-2">
              <span className="text-xs font-mono text-fg break-all flex-1">
                {activeContract.contractAddress}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={() => copyAddress(activeContract.contractAddress)}
                  className="text-fg-muted hover:text-fg transition-colors cursor-pointer"
                >
                  {copiedAddress === activeContract.contractAddress ? (
                    <Check className="w-3.5 h-3.5 text-success" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
                <a
                  href={explorerUrl(activeContract.contractAddress)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-fg-muted hover:text-fg transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>

            <p className="text-[10px] text-fg-muted">
              Deployed {new Date(activeContract.deployedAt).toLocaleString()} ·
              sends through this contract automatically
            </p>

            {/* Redeploy on different chain or refresh hint */}
            {isConnected && chainId !== activeContract.chainId && (
              <div className="flex items-start gap-2 rounded-lg bg-warning/10 border border-warning/20 px-3 py-2">
                <AlertTriangle className="w-3.5 h-3.5 text-warning shrink-0 mt-0.5" />
                <p className="text-[11px] text-warning">
                  Wallet is on {chainName}. Switch to {activeContract.chainName} to use
                  the active contract, or deploy a new one on {chainName}.
                </p>
              </div>
            )}

            {/* Deploy on current chain if different from active */}
            {isConnected && chainId !== activeContract.chainId && (
              <DeployButton
                deploying={deploying}
                label={`Deploy on ${chainName}`}
                onClick={handleDeploy}
              />
            )}
          </div>
        ) : (
          /* No contract for current HSM + chain */
          <div className="space-y-3">
            <div className="flex items-start gap-2">
              <Shield className="w-4 h-4 text-fg-muted shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-sm text-fg-muted">
                  No contract deployed for the current HSM key on {chainName}.
                </p>
                <p className="text-[11px] text-fg-muted/70">
                  Deploy an EVMAccount to enable contract wallet mode and admin recovery.
                  Uses the demo admin keys from <code className="font-mono">Settings.example.toml</code>.
                </p>
              </div>
            </div>

            {isConnected ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-[11px] text-fg-muted bg-bg-subtle rounded-lg px-3 py-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-success shrink-0" />
                  <span>
                    {walletAddress?.slice(0, 6)}...{walletAddress?.slice(-4)} on {chainName}
                  </span>
                </div>
                <DeployButton
                  deploying={deploying}
                  label={`Deploy on ${chainName}`}
                  onClick={handleDeploy}
                  disabled={!isSupportedChain}
                />
              </div>
            ) : (
              <p className="text-[11px] text-fg-muted/70 italic">
                Connect your wallet (top-right) to deploy.
              </p>
            )}
          </div>
        )}

        {/* Deploy error */}
        {deployError && (
          <div className="flex items-start gap-2 rounded-lg bg-error-subtle border border-error/20 px-3 py-2">
            <XCircle className="w-3.5 h-3.5 text-error shrink-0 mt-0.5" />
            <span className="text-[11px] text-error">{deployError}</span>
          </div>
        )}

        {/* Stale contracts */}
        {staleContracts.length > 0 && (
          <div className="border-t border-border pt-3 space-y-2">
            <button
              onClick={() => setShowStale((v) => !v)}
              className="flex items-center gap-1.5 text-xs text-fg-muted hover:text-fg transition-colors cursor-pointer w-full"
            >
              <AlertTriangle className="w-3 h-3 text-warning/70" />
              <span>
                {staleContracts.length} previous contract{staleContracts.length > 1 ? "s" : ""} —
                HSM key changed, key path broken
              </span>
              <span className="ml-auto text-[10px]">{showStale ? "hide" : "show"}</span>
            </button>

            {showStale && (
              <div className="space-y-2">
                {staleContracts.map((c) => (
                  <StaleContractRow
                    key={`${c.hsmAddress}-${c.chainId}`}
                    record={c}
                    copied={copiedAddress === c.contractAddress}
                    onCopy={() => copyAddress(c.contractAddress)}
                    explorerUrl={explorerUrl(c.contractAddress)}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function DeployButton({
  deploying,
  label,
  onClick,
  disabled = false,
}: {
  deploying: boolean;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={deploying || disabled}
      className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg bg-accent text-white text-sm font-medium hover:bg-accent-hover transition-colors disabled:opacity-50 cursor-pointer"
    >
      {deploying ? (
        <>
          <Loader2 className="w-4 h-4 animate-spin" />
          Deploying…
        </>
      ) : (
        <>
          <PackagePlus className="w-4 h-4" />
          {label}
        </>
      )}
    </button>
  );
}

function StaleContractRow({
  record,
  copied,
  onCopy,
  explorerUrl,
}: {
  record: ContractRecord;
  copied: boolean;
  onCopy: () => void;
  explorerUrl: string;
}) {
  return (
    <div className="rounded-lg border border-warning/20 bg-warning/5 px-3 py-2.5 space-y-1">
      <div className="flex items-center gap-2">
        <div className="w-1.5 h-1.5 rounded-full bg-warning/60 shrink-0" />
        <span className="text-[10px] text-warning/80 font-medium">
          Stale · {record.chainName}
        </span>
        <span className="ml-auto text-[10px] text-fg-muted">
          {new Date(record.deployedAt).toLocaleDateString()}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <span className="text-[11px] font-mono text-fg-muted break-all flex-1">
          {record.contractAddress}
        </span>
        <div className="flex items-center gap-1.5 shrink-0">
          <button onClick={onCopy} className="text-fg-muted hover:text-fg cursor-pointer transition-colors">
            {copied ? (
              <Check className="w-3 h-3 text-success" />
            ) : (
              <Copy className="w-3 h-3" />
            )}
          </button>
          <a
            href={explorerUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-fg-muted hover:text-fg transition-colors"
          >
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      </div>
      <p className="text-[10px] text-fg-muted/60">
        HSM {record.hsmAddress.slice(0, 10)}… — admin recovery still available
      </p>
    </div>
  );
}
