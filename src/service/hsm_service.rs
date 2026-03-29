use crate::core::chains::bitcoin::account::{AdminConfig, BtcAccount, BtcKeyInfo};
use crate::core::chains::evm::account::{EvmAccount, EvmKeyInfo};
use crate::core::error::HsmError;
use crate::core::primitives::TxHash;
use crate::ports::{HsmAccountPort, HsmSignRequest};
use crate::settings::ChainConfig;
use bitcoin::key::Keypair;
use bitcoin::secp256k1::Secp256k1;
use bitcoin::XOnlyPublicKey;
use secp256k1::rand::rngs::OsRng;

pub struct HsmAccountService {
    btc_account: Option<BtcAccount>,
    evm_account: Option<EvmAccount>,
    evm_contract_address: Option<String>,
    evm_timelock_seconds: u64,
}

impl HsmAccountService {
    pub fn new(chains: Vec<ChainConfig>) -> Result<Self, HsmError> {
        // this creates the random keypair for the HSM.
        let secp = Secp256k1::new();
        let keypair = Keypair::new(&secp, &mut OsRng);
        let private_key_bytes = keypair.secret_bytes();

        let mut btc_account = None;
        let mut evm_account = None;
        let mut evm_contract_address: Option<String> = None;
        let mut evm_timelock_seconds: u64 = 120;

        for chain in chains {
            match chain {
                ChainConfig::Bitcoin { .. } => {
                    btc_account = Some(Self::build_btc_account(chain, keypair)?);
                }
                ChainConfig::Evm {
                    contract_address,
                    timelock_seconds,
                } => {
                    evm_account = Some(Self::build_evm_account(&private_key_bytes)?);
                    evm_contract_address = contract_address;
                    evm_timelock_seconds = timelock_seconds.unwrap_or(120);
                }
            }
        }

        if btc_account.is_some() {
            tracing::info!("Bitcoin account initialized (Taproot with admin recovery)");
        }
        if evm_account.is_some() {
            tracing::info!("EVM account initialized");
        }

        Ok(HsmAccountService {
            btc_account,
            evm_account,
            evm_contract_address,
            evm_timelock_seconds,
        })
    }

    fn build_btc_account(config: ChainConfig, keypair: Keypair) -> Result<BtcAccount, HsmError> {
        let ChainConfig::Bitcoin {
            recovery_public_keys,
            required_keys,
        } = config
        else {
            unreachable!()
        };

        let admin_keys: Vec<XOnlyPublicKey> = recovery_public_keys
            .iter()
            .map(|k| {
                let bytes = hex::decode(k)
                    .map_err(|e| HsmError::Config(format!("Invalid hex key: {}", e)))?;
                XOnlyPublicKey::from_slice(&bytes)
                    .map_err(|e| HsmError::Config(format!("Invalid public key: {}", e)))
            })
            .collect::<Result<Vec<_>, _>>()?;

        let admin_config = AdminConfig {
            admin_public_keys: admin_keys,
            required_keys,
        };

        BtcAccount::new(keypair, admin_config).map_err(HsmError::Account)
    }

    fn build_evm_account(private_key_bytes: &[u8]) -> Result<EvmAccount, HsmError> {
        EvmAccount::new(private_key_bytes).map_err(HsmError::Account)
    }

    pub fn btc_key_info(&self) -> Result<BtcKeyInfo, HsmError> {
        self.btc_account
            .as_ref()
            .map(|a| a.key_info())
            .ok_or_else(|| HsmError::Config("Bitcoin chain not configured".into()))
    }

    pub fn evm_key_info(&self) -> Result<EvmKeyInfo, HsmError> {
        self.evm_account
            .as_ref()
            .map(|a| a.key_info())
            .ok_or_else(|| HsmError::Config("EVM chain not configured".into()))
    }

    pub fn evm_contract_address(&self) -> Option<&str> {
        self.evm_contract_address.as_deref()
    }

    pub fn evm_timelock_seconds(&self) -> u64 {
        self.evm_timelock_seconds
    }
}

impl HsmAccountPort for HsmAccountService {
    fn sign(&self, request: HsmSignRequest) -> Result<TxHash, HsmError> {
        match request {
            HsmSignRequest::Bitcoin { psbt } => self
                .btc_account
                .as_ref()
                .ok_or_else(|| HsmError::Config("Bitcoin chain not configured".into()))?
                .sign(psbt)
                .map_err(HsmError::Account),
            HsmSignRequest::Evm { message_hash } => self
                .evm_account
                .as_ref()
                .ok_or_else(|| HsmError::Config("EVM chain not configured".into()))?
                .sign(message_hash)
                .map_err(HsmError::Account),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_pubkey_hex() -> String {
        let secp = Secp256k1::new();
        let keypair = Keypair::new(&secp, &mut OsRng);
        keypair.x_only_public_key().0.to_string()
    }

    fn create_test_service() -> HsmAccountService {
        HsmAccountService::new(vec![
            ChainConfig::Bitcoin {
                recovery_public_keys: vec![test_pubkey_hex(), test_pubkey_hex()],
                required_keys: 2,
            },
            ChainConfig::Evm {
                contract_address: None,
                timelock_seconds: None,
            },
        ])
        .unwrap()
    }

    #[test]
    fn test_btc_key_info() {
        let service = create_test_service();
        let result = service.btc_key_info();
        assert!(result.is_ok());
        let info = result.unwrap();
        assert!(!info.public_key.is_empty());
        assert!(!info.internal_key.is_empty());
    }

    #[test]
    fn test_evm_key_info() {
        let service = create_test_service();
        let result = service.evm_key_info();
        assert!(result.is_ok());
    }

    #[test]
    fn test_evm_sign() {
        let service = create_test_service();
        let result = service.sign(HsmSignRequest::Evm {
            message_hash: vec![0u8; 32],
        });
        assert!(result.is_ok());
    }

    #[test]
    fn test_btc_sign_invalid_psbt() {
        let service = create_test_service();
        let result = service.sign(HsmSignRequest::Bitcoin { psbt: vec![] });
        assert!(result.is_err());
    }
}
