use crate::core::error::AccountError;
use crate::core::primitives::TxHash;
use ethers::signers::{LocalWallet, Signer};
use ethers::types::H256;

pub struct EvmKeyInfo {
    pub address: String,
}

pub struct EvmAccount {
    wallet: LocalWallet,
}

impl EvmAccount {
    pub fn new(private_key_bytes: &[u8]) -> Result<Self, AccountError> {
        let wallet = LocalWallet::from_bytes(private_key_bytes)
            .map_err(|e| AccountError::Internal(format!("Failed to create EVM wallet: {}", e)))?;
        Ok(EvmAccount { wallet })
    }

    pub fn key_info(&self) -> EvmKeyInfo {
        EvmKeyInfo {
            address: format!("{:#x}", self.wallet.address()),
        }
    }

    pub fn sign(&self, message_hash: Vec<u8>) -> Result<TxHash, AccountError> {
        if message_hash.len() != 32 {
            return Err(AccountError::InvalidSignPayload);
        }

        let hash = H256::from_slice(&message_hash);
        let signature = self
            .wallet
            .sign_hash(hash)
            .map_err(|e| AccountError::SigningError(format!("EVM signing failed: {}", e)))?;

        Ok(TxHash(format!("0x{}", hex::encode(signature.to_vec()))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ethers::types::{Signature, H256};
    use std::str::FromStr;

    fn generate_test_key() -> Vec<u8> {
        let secp = secp256k1::Secp256k1::new();
        let keypair = secp256k1::Keypair::new(&secp, &mut secp256k1::rand::rngs::OsRng);
        keypair.secret_bytes().to_vec()
    }

    #[test]
    fn test_new_evm_account() {
        let key = generate_test_key();
        let account = EvmAccount::new(&key);
        assert!(account.is_ok());
    }

    #[test]
    fn test_evm_key_info() {
        let key = generate_test_key();
        let account = EvmAccount::new(&key).unwrap();
        let info = account.key_info();
        assert!(info.address.starts_with("0x"));
    }

    #[test]
    fn test_evm_sign_valid_hash() {
        let key = generate_test_key();
        let account = EvmAccount::new(&key).unwrap();
        let result = account.sign(vec![0u8; 32]);
        assert!(result.is_ok());
        assert!(result.unwrap().as_str().starts_with("0x"));
    }

    #[test]
    fn test_evm_sign_invalid_hash() {
        let key = generate_test_key();
        let account = EvmAccount::new(&key).unwrap();
        let result = account.sign(vec![0u8; 16]);
        assert!(result.is_err());
    }

    #[test]
    fn test_evm_sign_recovers_signer() {
        let key = generate_test_key();
        let account = EvmAccount::new(&key).unwrap();
        let expected = account.key_info().address;

        let msg_hash = H256::from_slice(&[0x11u8; 32]);
        let signed = account.sign(msg_hash.as_bytes().to_vec()).unwrap();

        let sig = Signature::from_str(signed.as_str()).unwrap();
        let recovered = sig.recover(msg_hash).unwrap();
        assert_eq!(format!("{:#x}", recovered), expected);
    }
}
