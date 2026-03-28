export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
}

export interface BtcKeyInfo {
  public_key: string;
  internal_key: string;
  control_block: string;
  script_hex: string;
}

export interface EvmKeyInfo {
  address: string;
}

export interface SignResponse {
  signature: string;
}

export type Chain = "btc" | "evm" | null;

export type Network = "testnet" | "mainnet";

export type SessionStatus = "active" | "recoverable" | "recovered";

export interface Session {
  id: number;
  status: SessionStatus;
  public_key: string;
  internal_key: string;
  control_block: string;
  script_hex: string;
  created_at: string;
}

export interface PrepareResult {
  unsigned_tx_hex: string;
  sighashes: string[];
  script_hex: string;
  control_block_hex: string;
}
