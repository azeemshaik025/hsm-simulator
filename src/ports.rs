use crate::core::error::HsmError;
use crate::core::primitives::TxHash;

pub enum HsmSignRequest {
    Bitcoin { psbt: Vec<u8> },
    Evm {
        message_hash: Vec<u8>,
    },
}

pub trait HsmAccountPort {
    fn sign(&self, request: HsmSignRequest) -> Result<TxHash, HsmError>;
}
