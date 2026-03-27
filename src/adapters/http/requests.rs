use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub struct BtcSignRequest {
    pub psbt: String,
}

#[derive(Debug, Deserialize)]
pub struct EvmSignRequest {
    pub message_hash: String,
}
