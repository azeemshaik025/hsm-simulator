use super::multisig_script::create_multisig_script;
use crate::core::error::AccountError;
use crate::core::primitives::TxHash;
use bitcoin::consensus::encode::serialize_hex;
use bitcoin::hashes::Hash;
use bitcoin::hex::{Case, DisplayHex};
use bitcoin::key::{Keypair, TapTweak, TweakedKeypair};
use bitcoin::secp256k1::{All, Message, Secp256k1};
use bitcoin::sighash::{Prevouts, SighashCache, TapSighashType};
use bitcoin::taproot::{ControlBlock, LeafVersion, TaprootBuilder};
use bitcoin::{Psbt, ScriptBuf, TxOut, XOnlyPublicKey};

pub struct AdminConfig {
    pub admin_public_keys: Vec<XOnlyPublicKey>,
    pub required_keys: usize,
}

pub struct BtcKeyInfo {
    /// Tweaked public key (hex). Clients use this to derive addresses for any network.
    pub public_key: String,
    /// Untweaked internal key (hex). Needed for PSBT construction.
    pub internal_key: String,
    pub control_block: String,
    pub script_hex: String,
}

pub struct BtcAccount {
    key_pair: TweakedKeypair,
    secp: Secp256k1<All>,
    control_block: ControlBlock,
    script: ScriptBuf,
    internal_key: XOnlyPublicKey,
}

impl BtcAccount {
    pub fn new(keypair: Keypair, admin_config: AdminConfig) -> Result<Self, AccountError> {
        Self::validate_admin_config(&admin_config)?;

        let secp = Secp256k1::new();
        let internal_key = keypair.x_only_public_key().0;

        let (script, control_block, merkle_root) =
            Self::build_taproot_tree(&secp, internal_key, &admin_config)?;

        let tweaked_keypair = keypair.tap_tweak(&secp, merkle_root);

        Ok(BtcAccount {
            key_pair: tweaked_keypair,
            secp,
            control_block,
            script,
            internal_key,
        })
    }

    fn validate_admin_config(config: &AdminConfig) -> Result<(), AccountError> {
        let total_keys = config.admin_public_keys.len();

        let mut unique_keys = config.admin_public_keys.clone();
        unique_keys.sort();
        unique_keys.dedup();

        if config.admin_public_keys.is_empty()
            || config.required_keys == 0
            || config.required_keys > total_keys
            || unique_keys.len() != total_keys
        {
            return Err(AccountError::InvalidConfig(
                "Invalid config for admin keys".to_string(),
            ));
        }

        Ok(())
    }

    fn build_taproot_tree(
        secp: &Secp256k1<All>,
        internal_key: XOnlyPublicKey,
        config: &AdminConfig,
    ) -> Result<
        (
            ScriptBuf,
            ControlBlock,
            Option<bitcoin::taproot::TapNodeHash>,
        ),
        AccountError,
    > {
        let script = create_multisig_script(&config.admin_public_keys, config.required_keys);

        let builder = TaprootBuilder::new()
            .add_leaf(0, script.clone())
            .map_err(|_| {
                AccountError::TaprootConstructionError(
                    "Failed to add leaf to taproot builder".to_string(),
                )
            })?;

        let taproot_spend_info = builder.finalize(secp, internal_key).map_err(|_| {
            AccountError::TaprootConstructionError(
                "Failed to finalize taproot spend info".to_string(),
            )
        })?;

        let control_block = taproot_spend_info
            .control_block(&(script.clone(), LeafVersion::TapScript))
            .ok_or_else(|| {
                AccountError::TaprootConstructionError(
                    "Failed to construct control block".to_string(),
                )
            })?;

        Ok((script, control_block, taproot_spend_info.merkle_root()))
    }

    pub fn sign(&self, psbt_bytes: Vec<u8>) -> Result<TxHash, AccountError> {
        let psbt = Psbt::deserialize(&psbt_bytes).map_err(|e| {
            AccountError::DeserializationError(format!("Failed to deserialize PSBT: {}", e))
        })?;

        let previous_outputs: Vec<TxOut> = psbt
            .inputs
            .iter()
            .enumerate()
            .map(|(i, input)| {
                input.witness_utxo.clone().ok_or_else(|| {
                    AccountError::DeserializationError(format!(
                        "Missing witness_utxo on PSBT input {}",
                        i
                    ))
                })
            })
            .collect::<Result<Vec<_>, _>>()?;

        // Collect tap_internal_key per input before psbt is partially moved into unsigned_tx.
        // Used below to skip inputs that don't belong to this HSM key.
        let tap_internal_keys: Vec<Option<XOnlyPublicKey>> = psbt
            .inputs
            .iter()
            .map(|input| input.tap_internal_key)
            .collect();

        let mut tx = psbt.unsigned_tx;

        // SIGHASH_DEFAULT (0x00) omits the sighash type byte from the signature (BIP341 §default-sighash-type),
        // yielding a 64-byte Schnorr signature instead of 65. bitcoin::taproot::Signature serialises
        // this correctly when sighash_type == TapSighashType::Default.
        const SIGHASH_TYPE: TapSighashType = TapSighashType::Default;
        let prevouts = Prevouts::All(&previous_outputs);
        let input_len = tx.input.len();

        let mut sighasher = SighashCache::new(&mut tx);

        for (input_index, tap_internal_key) in tap_internal_keys.iter().enumerate().take(input_len)
        {
            // Only sign inputs whose tap_internal_key matches this HSM key.
            // In a multi-party PSBT the same transaction may contain inputs owned by other keys.
            if *tap_internal_key != Some(self.internal_key) {
                continue;
            }

            let sighash = sighasher
                .taproot_key_spend_signature_hash(input_index, &prevouts, SIGHASH_TYPE)
                .map_err(|_| {
                    AccountError::SigningError("Failed to construct sighash".to_string())
                })?;

            let msg = Message::from_digest(sighash.to_byte_array());
            let signature = self.secp.sign_schnorr(&msg, &self.key_pair.to_inner());

            let signature = bitcoin::taproot::Signature {
                signature,
                sighash_type: SIGHASH_TYPE,
            };

            match sighasher.witness_mut(input_index) {
                Some(witness) => {
                    witness.push(signature.to_vec());
                }
                None => {
                    return Err(AccountError::WitnessError(input_index));
                }
            };
        }

        let tx = sighasher.into_transaction();
        let raw_tx_hex = serialize_hex(&tx);

        Ok(TxHash(raw_tx_hex))
    }

    pub fn key_info(&self) -> BtcKeyInfo {
        let public_key = self.key_pair.to_inner().x_only_public_key().0.to_string();
        let control_block = self.control_block.serialize().to_hex_string(Case::Lower);
        let script_hex = self.script.to_hex_string();

        BtcKeyInfo {
            public_key,
            internal_key: self.internal_key.to_string(),
            control_block,
            script_hex,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bitcoin::key::Keypair;
    use bitcoin::secp256k1::Secp256k1;
    use secp256k1::rand::rngs::OsRng;

    fn test_keypair() -> Keypair {
        let secp = Secp256k1::new();
        Keypair::new(&secp, &mut OsRng)
    }

    fn test_admin_config() -> AdminConfig {
        let secp = Secp256k1::new();
        let key1 = Keypair::new(&secp, &mut OsRng).x_only_public_key().0;
        let key2 = Keypair::new(&secp, &mut OsRng).x_only_public_key().0;

        AdminConfig {
            admin_public_keys: vec![key1, key2],
            required_keys: 2,
        }
    }

    #[test]
    fn test_new_btc_account() {
        let keypair = test_keypair();
        let admin_config = test_admin_config();
        let account = BtcAccount::new(keypair, admin_config);
        assert!(account.is_ok());
    }

    #[test]
    fn test_key_info() {
        let keypair = test_keypair();
        let admin_config = test_admin_config();
        let account = BtcAccount::new(keypair, admin_config).unwrap();
        let info = account.key_info();

        assert!(!info.public_key.is_empty());
        assert!(!info.internal_key.is_empty());
        assert!(!info.control_block.is_empty());
        assert!(!info.script_hex.is_empty());
    }

    #[test]
    fn test_sign_with_empty_psbt_fails() {
        let keypair = test_keypair();
        let admin_config = test_admin_config();
        let account = BtcAccount::new(keypair, admin_config).unwrap();
        let result = account.sign(vec![]);

        assert!(result.is_err());
        assert!(matches!(
            result.err().unwrap(),
            AccountError::DeserializationError(_)
        ));
    }

    #[test]
    fn test_duplicate_admin_keys_rejected() {
        let secp = Secp256k1::new();
        let key = Keypair::new(&secp, &mut OsRng).x_only_public_key().0;

        let config = AdminConfig {
            admin_public_keys: vec![key, key],
            required_keys: 2,
        };

        let result = BtcAccount::new(test_keypair(), config);
        assert!(result.is_err());
    }
}
