use crate::core::chains::evm::recovery::{compute_eip712_hash, encode_propose_admin_execution};
use crate::core::error::HsmError;
use ethers::abi::{encode, Token};
use ethers::types::{H160, U256};
use ethers::utils::keccak256;
use serde::{Deserialize, Serialize};
use std::str::FromStr;

#[derive(Debug, Deserialize)]
pub struct EvmRecoveryRequest {
    /// Contract address (EVMAccount deployed address)
    pub contract_address: String,
    /// Target address for the recovery transaction (e.g. recipient)
    pub to: String,
    /// ABI-encoded calldata (hex, without 0x prefix), empty string for ETH transfer
    pub calldata: String,
    /// Value in wei (as decimal string)
    pub value_wei: String,
    /// Admin signatures (ECDSA, hex without 0x prefix)
    pub admin_signatures: Vec<String>,
    /// EVM chain ID
    pub chain_id: u64,
}

#[derive(Debug, Serialize)]
pub struct EvmRecoveryPrepareResult {
    /// EIP-712 hash the admins should sign (hex, no 0x)
    pub eip712_hash: String,
    /// ABI-encoded proposeAdminExecution calldata (hex, no 0x)
    pub propose_calldata: String,
    /// ABI-encoded executeAdminProposal calldata (hex, no 0x)
    pub execute_calldata: String,
}

pub fn prepare_evm_recovery(
    req: &EvmRecoveryRequest,
) -> Result<EvmRecoveryPrepareResult, HsmError> {
    let contract_address = H160::from_str(&req.contract_address)
        .map_err(|e| HsmError::Config(format!("Invalid contract address: {}", e)))?;
    let to = H160::from_str(&req.to)
        .map_err(|e| HsmError::Config(format!("Invalid to address: {}", e)))?;
    let calldata = hex::decode(&req.calldata)
        .map_err(|e| HsmError::Config(format!("Invalid calldata hex: {}", e)))?;
    let value = U256::from_dec_str(&req.value_wei)
        .map_err(|e| HsmError::Config(format!("Invalid value: {}", e)))?;

    let eip712_hash = compute_eip712_hash(req.chain_id, contract_address, to, &calldata, value)?;

    let sig_bytes: Vec<Vec<u8>> = req
        .admin_signatures
        .iter()
        .map(|s| decode_and_normalize_eth_sig(s))
        .collect::<Result<Vec<_>, _>>()?;

    let propose_calldata = if sig_bytes.is_empty() {
        vec![]
    } else {
        encode_propose_admin_execution(to, &calldata, value, &sig_bytes)?
    };

    // ABI-encode executeAdminProposal(address,bytes,uint256)
    let execute_calldata = encode_execute_admin_proposal(to, &calldata, value)?;

    Ok(EvmRecoveryPrepareResult {
        eip712_hash: hex::encode(&eip712_hash),
        propose_calldata: hex::encode(&propose_calldata),
        execute_calldata: hex::encode(&execute_calldata),
    })
}

/// Decode an Ethereum `r||s||v` signature.
///
/// Accepts hex with or without `0x`, enforces 65 bytes, and normalizes `v` to 27/28.
fn decode_and_normalize_eth_sig(sig_hex: &str) -> Result<Vec<u8>, HsmError> {
    let s = sig_hex.strip_prefix("0x").unwrap_or(sig_hex);
    let mut bytes =
        hex::decode(s).map_err(|e| HsmError::Config(format!("Invalid signature hex: {}", e)))?;

    if bytes.len() != 65 {
        return Err(HsmError::Config(format!(
            "Invalid signature length: expected 65 bytes, got {}",
            bytes.len()
        )));
    }

    // Normalize v: accept {0,1} (yParity) and convert to {27,28}.
    match bytes[64] {
        0 | 1 => bytes[64] += 27,
        27 | 28 => {}
        v => {
            return Err(HsmError::Config(format!(
                "Invalid signature v: expected 0/1/27/28, got {}",
                v
            )))
        }
    }

    Ok(bytes)
}

fn encode_execute_admin_proposal(
    to: H160,
    calldata: &[u8],
    value: U256,
) -> Result<Vec<u8>, HsmError> {
    let selector_hash = keccak256(b"executeAdminProposal(address,bytes,uint256)");
    let selector = &selector_hash[..4];

    let encoded = encode(&[
        Token::Address(to),
        Token::Bytes(calldata.to_vec()),
        Token::Uint(value),
    ]);

    let mut result = Vec::with_capacity(4 + encoded.len());
    result.extend_from_slice(selector);
    result.extend_from_slice(&encoded);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_req(sigs: Vec<String>) -> EvmRecoveryRequest {
        EvmRecoveryRequest {
            contract_address: "0x1111111111111111111111111111111111111111".to_string(),
            to: "0x2222222222222222222222222222222222222222".to_string(),
            calldata: "".to_string(),
            value_wei: "0".to_string(),
            admin_signatures: sigs,
            chain_id: 1,
        }
    }

    #[test]
    fn test_prepare_returns_hash() {
        let req = test_req(vec![]);
        let result = prepare_evm_recovery(&req);
        assert!(result.is_ok());
        let r = result.unwrap();
        assert_eq!(r.eip712_hash.len(), 64); // 32 bytes hex
    }

    #[test]
    fn test_prepare_with_signatures() {
        // 65 bytes each: 64 bytes of filler + v=27 (0x1b)
        let sig1 = format!("{}1b", "aa".repeat(64));
        let sig2 = format!("{}1c", "bb".repeat(64));
        let req = test_req(vec![sig1, sig2]);
        let result = prepare_evm_recovery(&req);
        assert!(result.is_ok());
        let r = result.unwrap();
        assert!(!r.propose_calldata.is_empty());
        assert!(!r.execute_calldata.is_empty());
    }

    #[test]
    fn test_invalid_contract_address() {
        let mut req = test_req(vec![]);
        req.contract_address = "not-an-address".to_string();
        assert!(prepare_evm_recovery(&req).is_err());
    }

    #[test]
    fn test_invalid_signature_len() {
        let req = test_req(vec!["aa".repeat(10)]);
        assert!(prepare_evm_recovery(&req).is_err());
    }

    #[test]
    fn test_signature_v_normalized() {
        // v=0 should be normalized to 27 and accepted.
        let sig = format!("{}00", "aa".repeat(64));
        let req = test_req(vec![sig]);
        let r = prepare_evm_recovery(&req).unwrap();
        assert_eq!(r.eip712_hash.len(), 64);
        assert!(!r.propose_calldata.is_empty());
    }
}
