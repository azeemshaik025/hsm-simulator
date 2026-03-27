import { ApiResponse, BtcKeyInfo, EvmKeyInfo, SignResponse } from "./types";

const HSM_URL = process.env.NEXT_PUBLIC_HSM_URL || "http://localhost:5050";

async function request<T>(
  method: string,
  path: string,
  apiKey?: string,
  body?: unknown
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  const res = await fetch(`${HSM_URL}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  return res.json();
}

export async function checkHealth(): Promise<boolean> {
  try {
    const res = await request<null>("GET", "/health");
    return res.success;
  } catch {
    return false;
  }
}

export async function getBtcKeyInfo(apiKey: string): Promise<ApiResponse<BtcKeyInfo>> {
  return request<BtcKeyInfo>("GET", "/btc/key-info", apiKey);
}

export async function getEvmKeyInfo(apiKey: string): Promise<ApiResponse<EvmKeyInfo>> {
  return request<EvmKeyInfo>("GET", "/evm/key-info", apiKey);
}

export async function signBtc(
  apiKey: string,
  psbt: string
): Promise<ApiResponse<SignResponse>> {
  return request<SignResponse>("POST", "/btc/sign", apiKey, { psbt });
}

export async function signEvm(
  apiKey: string,
  messageHash: string
): Promise<ApiResponse<SignResponse>> {
  return request<SignResponse>("POST", "/evm/sign", apiKey, {
    message_hash: messageHash,
  });
}
