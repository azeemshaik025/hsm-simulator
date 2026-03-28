import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "tiny-secp256k1";
import { getBtcApi } from "./network-config";
import { Network } from "./types";

// Initialize ECC library — required by bitcoinjs-lib for Taproot operations
bitcoin.initEccLib(ecc);

interface MempoolUtxo {
  txid: string;
  vout: number;
  value: number;
  status: {
    confirmed: boolean;
    block_height?: number;
  };
}

interface BtcTxBuildResult {
  psbtHex: string;
}

/**
 * Fetch UTXOs for an address from mempool.space API.
 * Includes both confirmed and unconfirmed UTXOs.
 */
async function fetchUtxos(
  address: string,
  network: Network
): Promise<MempoolUtxo[]> {
  const apiBase = getBtcApi(network);
  const res = await fetch(`${apiBase}/address/${address}/utxo`);
  if (!res.ok) {
    throw new Error(`Failed to fetch UTXOs: ${res.status} ${res.statusText}`);
  }
  return res.json();
}

/**
 * Fetch the raw transaction hex for a given txid.
 */
async function fetchRawTx(
  txid: string,
  network: Network
): Promise<string> {
  const apiBase = getBtcApi(network);
  const res = await fetch(`${apiBase}/tx/${txid}/hex`);
  if (!res.ok) {
    throw new Error(`Failed to fetch raw tx ${txid}: ${res.status}`);
  }
  return res.text();
}

/**
 * Get the bitcoin.js network object for our network type.
 */
function getBitcoinNetwork(network: Network): bitcoin.Network {
  return network === "mainnet" ? bitcoin.networks.bitcoin : bitcoin.networks.testnet;
}

/**
 * Build a PSBT for sending BTC from the HSM address to a destination.
 * The PSBT includes witness_utxo on each input, which the HSM uses
 * to compute sighashes for Taproot signing.
 */
export async function buildBtcTransaction(
  fromAddress: string,
  toAddress: string,
  amountBtc: string,
  internalKeyHex: string,
  network: Network
): Promise<BtcTxBuildResult> {
  const btcNetwork = getBitcoinNetwork(network);
  const amountSats = Math.round(parseFloat(amountBtc) * 1e8);

  if (amountSats <= 0 || isNaN(amountSats)) {
    throw new Error("Invalid amount");
  }

  // 1. Fetch UTXOs
  const utxos = await fetchUtxos(fromAddress, network);
  if (utxos.length === 0) {
    throw new Error("No UTXOs available. Fund the HSM address first.");
  }

  // 2. Select UTXOs (simple: use all available)
  const totalAvailable = utxos.reduce((sum, u) => sum + u.value, 0);

  // Fee rate constants (sat/vbyte). Key-path taproot spends are cheaper than script-path
  // (no script or control block in witness), so a lower rate is appropriate for normal sends.
  const KEY_PATH_FEE_RATE_MAINNET = 5;
  const KEY_PATH_FEE_RATE_TESTNET = 2;
  const feeRate = network === "mainnet" ? KEY_PATH_FEE_RATE_MAINNET : KEY_PATH_FEE_RATE_TESTNET;
  // Key-path vsize estimate: base(53) + per-input non-witness(41) + per-input witness(64+1)/4 ≈ 58 vbytes
  const estimatedVsize = 53 + utxos.length * 58;
  const fee = estimatedVsize * feeRate;

  if (totalAvailable < amountSats + fee) {
    throw new Error(
      `Insufficient funds. Available: ${totalAvailable} sats, Need: ${amountSats + fee} sats (${amountSats} + ${fee} fee)`
    );
  }

  const change = totalAvailable - amountSats - fee;

  // 3. Build PSBT
  const psbt = new bitcoin.Psbt({ network: btcNetwork });

  // Parse internal key (x-only, 32 bytes)
  const internalKeyBuf = Buffer.from(internalKeyHex, "hex");

  // For each UTXO, fetch the full previous transaction to get the output script
  for (const utxo of utxos) {
    const rawTxHex = await fetchRawTx(utxo.txid, network);
    const prevTx = bitcoin.Transaction.fromHex(rawTxHex);
    const prevOutput = prevTx.outs[utxo.vout];

    psbt.addInput({
      hash: utxo.txid,
      index: utxo.vout,
      witnessUtxo: {
        script: prevOutput.script,
        value: BigInt(utxo.value),
      },
      tapInternalKey: internalKeyBuf,
    });
  }

  // Add destination output
  psbt.addOutput({
    address: toAddress,
    value: BigInt(amountSats),
  });

  // Add change output if meaningful (> dust threshold of 546 sats)
  if (change > 546) {
    psbt.addOutput({
      address: fromAddress,
      value: BigInt(change),
    });
  }

  // 4. Serialize PSBT to hex
  // The PSBT already contains witness_utxo for each input,
  // so the HSM can extract previous outputs directly from it.
  const psbtBytes = psbt.toBuffer();
  const psbtHex = Buffer.from(psbtBytes).toString("hex");

  return { psbtHex };
}

/**
 * Broadcast a signed raw transaction via mempool.space API.
 */
export async function broadcastTransaction(
  rawTxHex: string,
  network: Network
): Promise<string> {
  const apiBase = getBtcApi(network);
  const res = await fetch(`${apiBase}/tx`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: rawTxHex,
  });

  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`Broadcast failed: ${errorText}`);
  }

  // Returns the txid
  return res.text();
}
