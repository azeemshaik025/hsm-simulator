use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct HsmApiResponse<T: Serialize> {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct BtcKeyInfoResponse {
    pub public_key: String,
    pub internal_key: String,
    pub control_block: String,
    pub script_hex: String,
}

#[derive(Debug, Serialize)]
pub struct EvmKeyInfoResponse {
    pub address: String,
    pub contract_address: Option<String>,
    pub timelock_seconds: u64,
}

#[derive(Debug, Serialize)]
pub struct SignResponse {
    /// JSON field name is `signature` for compatibility. For Bitcoin this value is the hex-encoded
    /// **raw signed transaction**; for EVM it is the hex-encoded signature bytes.
    pub signature: String,
}
