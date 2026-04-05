use crate::core::chains::bitcoin::multisig_script::create_multisig_script;
use crate::core::error::HsmError;
use crate::sessions::{Session, SessionStatus};
use bitcoin::consensus::encode::serialize_hex;
use bitcoin::hashes::Hash;
use bitcoin::hex::DisplayHex;
use bitcoin::key::{TapTweak, TweakedPublicKey};
use bitcoin::secp256k1::Secp256k1;
use bitcoin::sighash::{Prevouts, SighashCache, TapSighashType};
use bitcoin::taproot::{ControlBlock, LeafVersion, TaprootBuilder};
use bitcoin::{
    Address, Amount, Network, OutPoint, ScriptBuf, Sequence, Transaction, TxIn, TxOut, Txid,
    Witness, XOnlyPublicKey,
};
use serde::{Deserialize, Serialize};
use std::str::FromStr;

#[derive(Debug, Deserialize)]
pub struct UtxoInput {
    pub txid: String,
    pub vout: u32,
    pub value: u64,
}

#[derive(Debug, Serialize)]
pub struct PrepareResult {
    pub unsigned_tx_hex: String,
    pub sighashes: Vec<String>,
    pub script_hex: String,
    pub control_block_hex: String,
}

pub fn prepare_recovery(
    session: &Session,
    destination_address: &str,
    utxos: &[UtxoInput],
    network_str: &str,
    admin_public_keys: &[String],
    required_keys: usize,
) -> Result<PrepareResult, HsmError> {
    validate_inputs(session, utxos)?;

    let network = parse_network(network_str)?;
    let admin_keys = parse_admin_keys(admin_public_keys)?;
    let internal_key = parse_xonly_key(&session.internal_key, "internal key")?;

    let (script, control_block, taproot_script_pubkey) =
        rebuild_taproot(&admin_keys, required_keys, internal_key)?;

    // Cross-check: the reconstructed scriptPubKey must match the address the session
    // was funded to. If admin keys or the internal key have changed since setup, the
    // leaf hash and Merkle root will differ, making the UTXOs unspendable with the
    // reconstructed witness. Abort early rather than returning sighashes the user
    // cannot turn into a valid transaction.
    let session_xonly = parse_xonly_key(&session.public_key, "session public key")?;
    let expected_script_pubkey =
        ScriptBuf::new_p2tr_tweaked(TweakedPublicKey::dangerous_assume_tweaked(session_xonly));
    if taproot_script_pubkey != expected_script_pubkey {
        return Err(HsmError::Config(
            "Reconstructed scriptPubKey does not match the session address. \
             The admin keys or internal key may have changed since setup. \
             Ensure Settings.toml matches the configuration used when this session was created."
                .into(),
        ));
    }

    let dest_address = parse_address(destination_address, network)?;
    let (mut tx, previous_outputs) = build_unsigned_tx(
        utxos,
        &dest_address,
        &taproot_script_pubkey,
        &script,
        admin_keys.len(),
    )?;

    let sighashes = compute_script_path_sighashes(&mut tx, &previous_outputs, &script)?;
    let unsigned_tx_hex = serialize_hex(&tx);

    Ok(PrepareResult {
        unsigned_tx_hex,
        sighashes,
        script_hex: script.to_hex_string(),
        control_block_hex: control_block
            .serialize()
            .to_hex_string(bitcoin::hex::Case::Lower),
    })
}

fn validate_inputs(session: &Session, utxos: &[UtxoInput]) -> Result<(), HsmError> {
    if session.status != SessionStatus::Recoverable {
        return Err(HsmError::Config(
            "Session is not in recoverable state".into(),
        ));
    }
    if utxos.is_empty() {
        return Err(HsmError::Config("No UTXOs provided".into()));
    }
    Ok(())
}

fn parse_network(network_str: &str) -> Result<Network, HsmError> {
    match network_str {
        "mainnet" => Ok(Network::Bitcoin),
        "testnet" => Ok(Network::Testnet),
        "signet" => Ok(Network::Signet),
        "regtest" => Ok(Network::Regtest),
        _ => Err(HsmError::Config(format!(
            "Unknown network: {}",
            network_str
        ))),
    }
}

fn parse_admin_keys(keys: &[String]) -> Result<Vec<XOnlyPublicKey>, HsmError> {
    keys.iter()
        .map(|k| parse_xonly_key(k, "admin public key"))
        .collect()
}

fn parse_xonly_key(hex_str: &str, label: &str) -> Result<XOnlyPublicKey, HsmError> {
    let bytes = hex::decode(hex_str)
        .map_err(|e| HsmError::Config(format!("Invalid {} hex: {}", label, e)))?;
    XOnlyPublicKey::from_slice(&bytes)
        .map_err(|e| HsmError::Config(format!("Invalid {}: {}", label, e)))
}

fn parse_address(address: &str, network: Network) -> Result<Address, HsmError> {
    Address::from_str(address)
        .map_err(|e| HsmError::Config(format!("Invalid destination address: {}", e)))?
        .require_network(network)
        .map_err(|e| HsmError::Config(format!("Address network mismatch: {}", e)))
}

fn rebuild_taproot(
    admin_keys: &[XOnlyPublicKey],
    required_keys: usize,
    internal_key: XOnlyPublicKey,
) -> Result<(ScriptBuf, ControlBlock, ScriptBuf), HsmError> {
    if admin_keys.is_empty() || required_keys == 0 || required_keys > admin_keys.len() {
        return Err(HsmError::Config(format!(
            "Invalid threshold: {} of {} keys",
            required_keys,
            admin_keys.len()
        )));
    }

    let secp = Secp256k1::new();
    let script = create_multisig_script(admin_keys, required_keys);

    let builder = TaprootBuilder::new()
        .add_leaf(0, script.clone())
        .map_err(|_| HsmError::Internal("Failed to add leaf to taproot builder".into()))?;

    let taproot_spend_info = builder
        .finalize(&secp, internal_key)
        .map_err(|_| HsmError::Internal("Failed to finalize taproot spend info".into()))?;

    let control_block = taproot_spend_info
        .control_block(&(script.clone(), LeafVersion::TapScript))
        .ok_or_else(|| HsmError::Internal("Failed to construct control block".into()))?;

    let tweaked_key = internal_key
        .tap_tweak(&secp, taproot_spend_info.merkle_root())
        .0;
    let taproot_script_pubkey = ScriptBuf::new_p2tr_tweaked(tweaked_key);

    Ok((script, control_block, taproot_script_pubkey))
}

/// Sat/vbyte fee rate used for recovery transactions.
/// Recovery is time-sensitive so we use a conservative rate that clears quickly on testnet.
const RECOVERY_FEE_RATE_SATS_PER_VBYTE: u64 = 2;

fn build_unsigned_tx(
    utxos: &[UtxoInput],
    dest_address: &Address,
    taproot_script_pubkey: &ScriptBuf,
    script: &ScriptBuf,
    n_keys: usize,
) -> Result<(Transaction, Vec<TxOut>), HsmError> {
    let previous_outputs: Vec<TxOut> = utxos
        .iter()
        .map(|u| TxOut {
            value: Amount::from_sat(u.value),
            script_pubkey: taproot_script_pubkey.clone(),
        })
        .collect();

    let total_value: u64 = utxos.iter().map(|u| u.value).sum();

    // Taproot script-path vsize estimate (BIP341 witness discount applies):
    //   Base (version + counts + locktime + one P2TR output): ~53 non-witness vbytes
    //   Per input non-witness: outpoint(36) + sequence(4) + empty scriptsig_len(1) = 41 bytes
    //   Per input witness: item_count(1) + n_keys×sig_with_len(65) + script_with_len(1+script_len)
    //                      + control_block_with_len(1+33)  — all ×0.25 vbytes (witness discount)
    //   Control block for a single-leaf depth-0 tree: leaf_version(1) + internal_key(32) = 33 bytes
    const CONTROL_BLOCK_LEN: usize = 33;
    let witness_bytes_per_input = 1 + n_keys * 65 + 1 + script.len() + 1 + CONTROL_BLOCK_LEN;
    let per_input_vbytes = 41 + witness_bytes_per_input.div_ceil(4);
    let base_vbytes: usize = 53;
    let estimated_vsize = base_vbytes + utxos.len() * per_input_vbytes;
    let fee = estimated_vsize as u64 * RECOVERY_FEE_RATE_SATS_PER_VBYTE;
    if total_value <= fee {
        return Err(HsmError::Config("Insufficient funds after fee".into()));
    }

    let inputs: Vec<TxIn> = utxos
        .iter()
        .map(|u| {
            Txid::from_str(&u.txid)
                .map_err(|e| HsmError::Config(format!("Invalid txid: {}", e)))
                .map(|t| TxIn {
                    previous_output: OutPoint::new(t, u.vout),
                    script_sig: ScriptBuf::new(),
                    sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                    witness: Witness::default(),
                })
        })
        .collect::<Result<Vec<_>, _>>()?;

    let tx = Transaction {
        version: bitcoin::transaction::Version(2),
        lock_time: bitcoin::absolute::LockTime::ZERO,
        input: inputs,
        output: vec![TxOut {
            value: Amount::from_sat(total_value - fee),
            script_pubkey: dest_address.script_pubkey(),
        }],
    };

    Ok((tx, previous_outputs))
}

fn compute_script_path_sighashes(
    tx: &mut Transaction,
    previous_outputs: &[TxOut],
    script: &ScriptBuf,
) -> Result<Vec<String>, HsmError> {
    let sighash_type = TapSighashType::Default;
    let prevouts = Prevouts::All(previous_outputs);
    let leaf_hash = bitcoin::taproot::TapLeafHash::from_script(script, LeafVersion::TapScript);
    let input_len = tx.input.len();

    // SighashCache holds a mutable reference to avoid cloning the transaction for each input.
    // Pass it as `&mut Transaction` so we can call `into_transaction()` when done.
    let mut sighasher = SighashCache::new(tx);
    let mut sighashes = Vec::new();

    for input_index in 0..input_len {
        let sighash = sighasher
            .taproot_script_spend_signature_hash(input_index, &prevouts, leaf_hash, sighash_type)
            .map_err(|_| HsmError::Internal("Failed to construct script-path sighash".into()))?;

        sighashes.push(hex::encode(sighash.to_byte_array()));
    }

    Ok(sighashes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::chains::bitcoin::account::{AdminConfig, BtcAccount};
    use crate::sessions::{Session, SessionStatus};
    use bitcoin::key::Keypair;
    use bitcoin::secp256k1::Secp256k1;
    use bitcoin::{Address, CompressedPublicKey, Network, PublicKey};
    use secp256k1::rand::rngs::OsRng;

    fn mk_session_from_account(account: &BtcAccount) -> Session {
        let info = account.key_info();
        Session {
            id: 1,
            status: SessionStatus::Recoverable,
            public_key: info.public_key,
            internal_key: info.internal_key,
            control_block: info.control_block,
            script_hex: info.script_hex,
            created_at: "2026-01-01T00:00:00Z".to_string(),
            evm_only: false,
            evm_address: None,
        }
    }

    fn admin_config_2_of_2() -> AdminConfig {
        let secp = Secp256k1::new();
        let key1 = Keypair::new(&secp, &mut OsRng).x_only_public_key().0;
        let key2 = Keypair::new(&secp, &mut OsRng).x_only_public_key().0;
        AdminConfig {
            admin_public_keys: vec![key1, key2],
            required_keys: 2,
        }
    }

    fn random_testnet_p2wpkh() -> Address {
        let secp = Secp256k1::new();
        let keypair = Keypair::new(&secp, &mut OsRng);
        let pubkey = PublicKey::new(keypair.public_key());
        let compressed = CompressedPublicKey::try_from(pubkey).unwrap();
        Address::p2wpkh(&compressed, Network::Testnet)
    }

    #[test]
    fn test_parse_network() {
        assert!(matches!(parse_network("mainnet"), Ok(Network::Bitcoin)));
        assert!(matches!(parse_network("testnet"), Ok(Network::Testnet)));
        assert!(matches!(parse_network("signet"), Ok(Network::Signet)));
        assert!(matches!(parse_network("regtest"), Ok(Network::Regtest)));
        assert!(parse_network("invalid").is_err());
    }

    #[test]
    fn test_parse_xonly_key_valid() {
        // secp256k1 generator point G (x-only)
        let key = parse_xonly_key(
            "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
            "test",
        );
        assert!(key.is_ok());
    }

    #[test]
    fn test_parse_xonly_key_invalid_hex() {
        assert!(parse_xonly_key("not-hex", "test").is_err());
    }

    #[test]
    fn test_parse_xonly_key_wrong_length() {
        assert!(parse_xonly_key("aabb", "test").is_err());
    }

    #[test]
    fn test_parse_admin_keys() {
        let keys = vec![
            "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798".to_string(),
            "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5".to_string(),
        ];
        let result = parse_admin_keys(&keys);
        assert!(result.is_ok());
        assert_eq!(result.unwrap().len(), 2);
    }

    #[test]
    fn test_prepare_recovery_happy_path() {
        let secp = Secp256k1::new();
        let hsm_keypair = Keypair::new(&secp, &mut OsRng);
        let admin = admin_config_2_of_2();
        let session_admin_keys: Vec<String> = admin
            .admin_public_keys
            .iter()
            .map(|k| k.to_string())
            .collect();

        let account = BtcAccount::new(hsm_keypair, admin).unwrap();
        let session = mk_session_from_account(&account);

        let dest = random_testnet_p2wpkh();

        let utxos = vec![UtxoInput {
            txid: "00".repeat(32),
            vout: 0,
            value: 10_000,
        }];

        let res = prepare_recovery(
            &session,
            &dest.to_string(),
            &utxos,
            "testnet",
            &session_admin_keys,
            2,
        )
        .unwrap();

        assert!(!res.unsigned_tx_hex.is_empty());
        assert_eq!(res.sighashes.len(), 1);
        assert!(!res.script_hex.is_empty());
        assert!(!res.control_block_hex.is_empty());
    }

    #[test]
    fn test_prepare_recovery_rejects_mismatched_admin_keys() {
        let secp = Secp256k1::new();
        let hsm_keypair = Keypair::new(&secp, &mut OsRng);
        let admin = admin_config_2_of_2();
        let account = BtcAccount::new(hsm_keypair, admin).unwrap();
        let session = mk_session_from_account(&account);

        // Different admin keys than the session was created with.
        let wrong_admin = admin_config_2_of_2();
        let wrong_admin_keys: Vec<String> = wrong_admin
            .admin_public_keys
            .iter()
            .map(|k| k.to_string())
            .collect();

        let dest = random_testnet_p2wpkh();
        let utxos = vec![UtxoInput {
            txid: "11".repeat(32),
            vout: 1,
            value: 10_000,
        }];

        let err = prepare_recovery(
            &session,
            &dest.to_string(),
            &utxos,
            "testnet",
            &wrong_admin_keys,
            2,
        )
        .unwrap_err();

        // Config mismatch is the safety check we rely on.
        let msg = err.to_string();
        assert!(
            msg.contains("Reconstructed scriptPubKey does not match"),
            "unexpected error: {}",
            msg
        );
    }

    #[test]
    fn test_validate_inputs_not_recoverable() {
        let session = Session {
            id: 1,
            status: SessionStatus::Active,
            public_key: String::new(),
            internal_key: String::new(),
            control_block: String::new(),
            script_hex: String::new(),
            created_at: String::new(),
            evm_only: false,
            evm_address: None,
        };
        let utxos = vec![UtxoInput {
            txid: "aa".repeat(32),
            vout: 0,
            value: 10000,
        }];
        assert!(validate_inputs(&session, &utxos).is_err());
    }

    #[test]
    fn test_validate_inputs_empty_utxos() {
        let session = Session {
            id: 1,
            status: SessionStatus::Recoverable,
            public_key: String::new(),
            internal_key: String::new(),
            control_block: String::new(),
            script_hex: String::new(),
            created_at: String::new(),
            evm_only: false,
            evm_address: None,
        };
        assert!(validate_inputs(&session, &[]).is_err());
    }

    #[test]
    fn test_validate_inputs_ok() {
        let session = Session {
            id: 1,
            status: SessionStatus::Recoverable,
            public_key: String::new(),
            internal_key: String::new(),
            control_block: String::new(),
            script_hex: String::new(),
            created_at: String::new(),
            evm_only: false,
            evm_address: None,
        };
        let utxos = vec![UtxoInput {
            txid: "aa".repeat(32),
            vout: 0,
            value: 10000,
        }];
        assert!(validate_inputs(&session, &utxos).is_ok());
    }

    #[test]
    fn test_rebuild_taproot() {
        let keys = parse_admin_keys(&[
            "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798".to_string(),
            "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5".to_string(),
        ])
        .unwrap();

        let internal_key = parse_xonly_key(
            "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9",
            "internal",
        )
        .unwrap();

        let result = rebuild_taproot(&keys, 2, internal_key);
        assert!(result.is_ok());

        let (script, control_block, script_pubkey) = result.unwrap();
        assert!(!script.is_empty());
        assert!(!control_block.serialize().is_empty());
        assert!(!script_pubkey.is_empty());
    }

    #[test]
    fn test_build_unsigned_tx_insufficient_funds() {
        let internal_key = parse_xonly_key(
            "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
            "test",
        )
        .unwrap();

        let keys = parse_admin_keys(&[
            "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798".to_string(),
            "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5".to_string(),
        ])
        .unwrap();

        let (script, _, script_pubkey) = rebuild_taproot(&keys, 2, internal_key).unwrap();

        let dest = parse_address(
            "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx",
            Network::Testnet,
        )
        .unwrap();

        // 10 sats is too low to cover fees
        let utxos = vec![UtxoInput {
            txid: "a".repeat(64),
            vout: 0,
            value: 10,
        }];

        let result = build_unsigned_tx(&utxos, &dest, &script_pubkey, &script, keys.len());
        assert!(result.is_err());
    }
}
