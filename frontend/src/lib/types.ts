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
