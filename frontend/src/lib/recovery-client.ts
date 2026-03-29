import { ApiResponse, PrepareResult, Session } from "./types";

const RECOVERY_URL =
  process.env.NEXT_PUBLIC_RECOVERY_URL || "http://localhost:5051";

async function request<T>(
  method: string,
  path: string,
  apiKey?: string,
  body?: unknown,
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  const res = await fetch(`${RECOVERY_URL}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  return res.json();
}

export async function getSessions(
  apiKey: string,
): Promise<ApiResponse<Session[]>> {
  return request<Session[]>("GET", "/sessions", apiKey);
}

export async function getSession(
  apiKey: string,
  id: number,
): Promise<ApiResponse<Session>> {
  return request<Session>("GET", `/sessions/${id}`, apiKey);
}

export interface PrepareRequest {
  session_id: number;
  destination_address: string;
  network: string;
  utxos: Array<{ txid: string; vout: number; value: number }>;
}

export async function prepareRecovery(
  apiKey: string,
  req: PrepareRequest,
): Promise<ApiResponse<PrepareResult>> {
  return request<PrepareResult>("POST", "/recovery/btc/prepare", apiKey, req);
}

export async function markRecovered(
  apiKey: string,
  id: number,
): Promise<ApiResponse<null>> {
  return request<null>("PATCH", `/sessions/${id}/recovered`, apiKey);
}

export interface EvmPrepareRequest {
  contract_address: string;
  to: string;
  calldata: string;       // hex without 0x prefix, empty string for plain ETH transfer
  value_wei: string;      // decimal string representation
  admin_signatures: string[]; // 65-byte hex without 0x prefix, one per admin key
  chain_id: number;
}

export interface EvmPrepareResult {
  eip712_hash: string;        // 64-char hex, no 0x
  propose_calldata: string;   // ABI-encoded hex, no 0x
  execute_calldata: string;   // ABI-encoded hex, no 0x
}

export async function prepareEvmRecovery(
  apiKey: string,
  req: EvmPrepareRequest,
): Promise<ApiResponse<EvmPrepareResult>> {
  return request<EvmPrepareResult>("POST", "/recovery/evm/prepare", apiKey, req);
}
