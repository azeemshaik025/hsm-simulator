import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "tiny-secp256k1";

bitcoin.initEccLib(ecc);

/**
 * Sign sighashes with admin private keys for script-path recovery.
 *
 * For each input sighash, each required admin key signs it with Schnorr.
 * Returns signatures grouped per input: [[sig1, sig2], [sig1, sig2], ...]
 */
export function signSighashes(
  sighashes: string[],
  adminPrivateKeys: string[],
): string[][] {
  return sighashes.map((sighashHex) => {
    const sighashBytes = Buffer.from(sighashHex, "hex");

    return adminPrivateKeys.map((privKeyHex) => {
      const privKeyBytes = Buffer.from(privKeyHex, "hex");
      if (!ecc.isPrivate(privKeyBytes)) {
        throw new Error("Invalid private key");
      }
      // BIP340: pass 32 bytes of auxiliary randomness to harden against nonce-reuse attacks.
      const aux = new Uint8Array(32);
      crypto.getRandomValues(aux);
      const sig = ecc.signSchnorr(sighashBytes, privKeyBytes, aux);
      return Buffer.from(sig).toString("hex");
    });
  });
}

/**
 * Sign all sighashes with a single admin key.
 * Returns one signature per input.
 */
export function signWithSingleKey(
  sighashes: string[],
  privateKeyHex: string,
): string[] {
  const privKeyBytes = Buffer.from(privateKeyHex, "hex");
  if (!ecc.isPrivate(privKeyBytes)) {
    throw new Error("Invalid private key");
  }
  return sighashes.map((sighashHex) => {
    const sighashBytes = Buffer.from(sighashHex, "hex");
    // BIP340: pass 32 bytes of auxiliary randomness to harden against nonce-reuse attacks.
    const aux = new Uint8Array(32);
    crypto.getRandomValues(aux);
    const sig = ecc.signSchnorr(sighashBytes, privKeyBytes, aux);
    return Buffer.from(sig).toString("hex");
  });
}

/**
 * Assemble a signed recovery transaction from the unsigned tx,
 * per-input signatures, script, and control block.
 *
 * The witness for each script-path input is:
 *   [sig_n, sig_n-1, ..., sig_1, script, control_block]
 *
 * Signatures are in reverse order of the keys in the script
 * (stack-based evaluation: last pushed = first checked).
 */
export function assembleRecoveryTx(
  unsignedTxHex: string,
  signaturesPerInput: string[][],
  scriptHex: string,
  controlBlockHex: string,
): string {
  const tx = bitcoin.Transaction.fromHex(unsignedTxHex);

  const script = Buffer.from(scriptHex, "hex");
  const controlBlock = Buffer.from(controlBlockHex, "hex");

  for (let i = 0; i < tx.ins.length; i++) {
    const sigs = signaturesPerInput[i];

    // Build witness: signatures in reverse key order, then script, then control block.
    // Reverse order because the witness stack is LIFO: the first key in the script
    // consumes the top stack item, so its sig must be pushed last.
    // Non-signing keys (m-of-n) must push an empty buffer (OP_0) as a placeholder;
    // an empty string or null in the sigs array signals a skipped key.
    const witnessStack: Buffer[] = [];
    for (let j = sigs.length - 1; j >= 0; j--) {
      const sig = sigs[j];
      witnessStack.push(sig ? Buffer.from(sig, "hex") : Buffer.alloc(0));
    }
    witnessStack.push(script);
    witnessStack.push(controlBlock);

    tx.ins[i].witness = witnessStack;
  }

  return tx.toHex();
}
