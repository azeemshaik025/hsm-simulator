const STORAGE_KEY = "hsm_evm_contracts";

export interface ContractRecord {
  hsmAddress: string;
  contractAddress: string;
  chainId: number;
  chainName: string;
  deployedAt: number;
}

export function getContracts(): ContractRecord[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function addContract(record: ContractRecord): void {
  const existing = getContracts();
  // Replace same (hsmAddress, chainId) pair — one contract per HSM key per chain
  const filtered = existing.filter(
    (c) =>
      !(
        c.hsmAddress.toLowerCase() === record.hsmAddress.toLowerCase() &&
        c.chainId === record.chainId
      )
  );
  localStorage.setItem(STORAGE_KEY, JSON.stringify([...filtered, record]));
}

/** Returns the contract deployed for this exact HSM address on this chain. */
export function getActiveContract(
  hsmAddress: string,
  chainId: number
): ContractRecord | null {
  return (
    getContracts().find(
      (c) =>
        c.hsmAddress.toLowerCase() === hsmAddress.toLowerCase() &&
        c.chainId === chainId
    ) ?? null
  );
}

/** Returns all contracts NOT belonging to the current HSM key (for recovery). */
export function getStaleContracts(hsmAddress: string): ContractRecord[] {
  return getContracts().filter(
    (c) => c.hsmAddress.toLowerCase() !== hsmAddress.toLowerCase()
  );
}
