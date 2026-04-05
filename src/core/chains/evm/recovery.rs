use crate::core::error::HsmError;
use ethers::abi::{encode, Token};
use ethers::types::{H160, U256};
use ethers::utils::keccak256;

const EVM_ACCOUNT_NAME: &str = "EVMAccount";
const VERSION: &str = "1";
const TRANSACTION_TYPE: &str = "Transaction";

/// Computes the EIP-712 typed data hash for `executeWithHSM()`.
///
/// Returns a 32-byte digest that admins sign to authorize recovery transactions.
pub fn compute_eip712_hash(
    chain_id: u64,
    contract_address: H160,
    to: H160,
    calldata: &[u8],
    value: U256,
) -> Result<Vec<u8>, HsmError> {
    // 1. Compute transaction typehash
    let type_string = format!(
        "{}(uint256 chainId, address contractAddress, address to, bytes32 dataHash, uint256 value)",
        TRANSACTION_TYPE
    );
    let typehash = keccak256(type_string.as_bytes());

    // 2. Compute data_hash
    let data_hash = keccak256(calldata);

    // 3. ABI-encode: [typehash, chain_id, contract_address, to, data_hash, value]
    let encoded = encode(&[
        Token::FixedBytes(typehash.to_vec()),
        Token::Uint(U256::from(chain_id)),
        Token::Address(contract_address),
        Token::Address(to),
        Token::FixedBytes(data_hash.to_vec()),
        Token::Uint(value),
    ]);

    // 4. struct_hash = keccak256(encoded)
    let struct_hash = keccak256(&encoded);

    // 5. Compute domain_separator
    let domain_separator = {
        let domain_type_str =
            "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)";
        let domain_typehash = keccak256(domain_type_str.as_bytes());
        let name_hash = keccak256(EVM_ACCOUNT_NAME.as_bytes());
        let version_hash = keccak256(VERSION.as_bytes());

        let domain_encoded = encode(&[
            Token::FixedBytes(domain_typehash.to_vec()),
            Token::FixedBytes(name_hash.to_vec()),
            Token::FixedBytes(version_hash.to_vec()),
            Token::Uint(U256::from(chain_id)),
            Token::Address(contract_address),
        ]);
        keccak256(&domain_encoded)
    };

    // 6. Final digest: keccak256(0x19 || 0x01 || domain_separator || struct_hash)
    let mut digest_input = Vec::with_capacity(2 + 32 + 32);
    digest_input.push(0x19);
    digest_input.push(0x01);
    digest_input.extend_from_slice(&domain_separator);
    digest_input.extend_from_slice(&struct_hash);

    let final_hash = keccak256(&digest_input);
    Ok(final_hash.to_vec())
}

/// ABI-encodes the `executeWithHSM(address,bytes,uint256,bytes)` function call.
pub fn encode_execute_with_hsm(
    to: H160,
    calldata: &[u8],
    value: U256,
    signature: &[u8],
) -> Result<Vec<u8>, HsmError> {
    let selector_hash = keccak256(b"executeWithHSM(address,bytes,uint256,bytes)");
    let selector = &selector_hash[..4];

    let encoded = encode(&[
        Token::Address(to),
        Token::Bytes(calldata.to_vec()),
        Token::Uint(value),
        Token::Bytes(signature.to_vec()),
    ]);

    let mut result = Vec::with_capacity(4 + encoded.len());
    result.extend_from_slice(selector);
    result.extend_from_slice(&encoded);

    Ok(result)
}

/// ABI-encodes the `proposeAdminExecution(address,bytes,uint256,bytes[])` function call.
pub fn encode_propose_admin_execution(
    to: H160,
    calldata: &[u8],
    value: U256,
    signatures: &[Vec<u8>],
) -> Result<Vec<u8>, HsmError> {
    if signatures.is_empty() {
        return Err(HsmError::Recovery(
            "At least one signature is required".to_string(),
        ));
    }

    let selector_hash = keccak256(b"proposeAdminExecution(address,bytes,uint256,bytes[])");
    let selector = &selector_hash[..4];

    let sig_tokens: Vec<Token> = signatures.iter().map(|s| Token::Bytes(s.clone())).collect();

    let encoded = encode(&[
        Token::Address(to),
        Token::Bytes(calldata.to_vec()),
        Token::Uint(value),
        Token::Array(sig_tokens),
    ]);

    let mut result = Vec::with_capacity(4 + encoded.len());
    result.extend_from_slice(selector);
    result.extend_from_slice(&encoded);

    Ok(result)
}

/// Broadcasts a raw transaction to an EVM JSON-RPC endpoint.
///
/// Sends `eth_sendRawTransaction` and returns the transaction hash on success.
/// The frontend currently handles broadcasting directly via ethers.js; this
/// function is retained for potential server-side use.
#[allow(dead_code)]
pub async fn broadcast_transaction(rpc_url: &str, raw_tx_hex: &str) -> Result<String, HsmError> {
    let client = reqwest::Client::new();

    let body = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "eth_sendRawTransaction",
        "params": [raw_tx_hex]
    });

    let response = client
        .post(rpc_url)
        .json(&body)
        .send()
        .await
        .map_err(|e| HsmError::Rpc(format!("Failed to send request: {}", e)))?;

    let response_body: serde_json::Value = response
        .json()
        .await
        .map_err(|e| HsmError::Rpc(format!("Failed to parse response: {}", e)))?;

    if let Some(error) = response_body.get("error") {
        let message = error
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or("Unknown RPC error");
        return Err(HsmError::Rpc(format!("RPC error: {}", message)));
    }

    let txid = response_body
        .get("result")
        .and_then(|r| r.as_str())
        .ok_or_else(|| HsmError::Rpc("Missing result in RPC response".to_string()))?;

    Ok(txid.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_address() -> H160 {
        H160::from_slice(&[0x11; 20])
    }

    fn test_calldata() -> Vec<u8> {
        vec![0xde, 0xad, 0xbe, 0xef]
    }

    #[test]
    fn test_compute_eip712_hash_success() {
        let result = compute_eip712_hash(
            1,
            test_address(),
            test_address(),
            &test_calldata(),
            U256::zero(),
        );
        assert!(result.is_ok());
        let hash = result.unwrap();
        assert_eq!(hash.len(), 32);
        assert_ne!(hash, vec![0u8; 32]);
    }

    #[test]
    fn test_compute_eip712_hash_consistency() {
        let hash1 = compute_eip712_hash(
            1,
            test_address(),
            test_address(),
            &test_calldata(),
            U256::zero(),
        )
        .unwrap();
        let hash2 = compute_eip712_hash(
            1,
            test_address(),
            test_address(),
            &test_calldata(),
            U256::zero(),
        )
        .unwrap();
        assert_eq!(hash1, hash2);
    }

    #[test]
    fn test_compute_eip712_hash_different_chain_ids() {
        let hash1 = compute_eip712_hash(
            1,
            test_address(),
            test_address(),
            &test_calldata(),
            U256::zero(),
        )
        .unwrap();
        let hash2 = compute_eip712_hash(
            42,
            test_address(),
            test_address(),
            &test_calldata(),
            U256::zero(),
        )
        .unwrap();
        assert_ne!(hash1, hash2);
    }

    #[test]
    fn test_encode_execute_with_hsm_success() {
        let sig = vec![0xaa; 65];
        let result = encode_execute_with_hsm(test_address(), &test_calldata(), U256::zero(), &sig);
        assert!(result.is_ok());
        let encoded = result.unwrap();
        assert!(encoded.len() > 4);
        let expected_selector = &keccak256(b"executeWithHSM(address,bytes,uint256,bytes)")[..4];
        assert_eq!(&encoded[..4], expected_selector);
    }

    #[test]
    fn test_encode_propose_admin_execution_success() {
        let sig1 = vec![0xaa; 65];
        let sig2 = vec![0xbb; 65];
        let result = encode_propose_admin_execution(
            test_address(),
            &test_calldata(),
            U256::zero(),
            &[sig1, sig2],
        );
        assert!(result.is_ok());
        let encoded = result.unwrap();
        assert!(encoded.len() > 4);
        let expected_selector =
            &keccak256(b"proposeAdminExecution(address,bytes,uint256,bytes[])")[..4];
        assert_eq!(&encoded[..4], expected_selector);
    }
}
