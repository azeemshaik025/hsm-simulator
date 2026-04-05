use thiserror::Error;

#[derive(Debug, Error)]
#[allow(dead_code)]
pub enum HsmError {
    #[error("Account error: {0}")]
    Account(#[from] AccountError),

    #[error("Parsing error: {0}")]
    Parsing(String),

    #[error("Serialization error: {0}")]
    Serialization(String),

    #[error("Deserialization error: {0}")]
    Deserialization(String),

    #[error("Config error: {0}")]
    Config(String),

    #[error("Auth error: {0}")]
    Auth(String),

    #[error("Internal error: {0}")]
    Internal(String),

    #[error("Recovery error: {0}")]
    Recovery(String),

    #[error("RPC error: {0}")]
    Rpc(String),
}

#[derive(Debug, Error)]
pub enum AccountError {
    #[error("Invalid config: {0}")]
    InvalidConfig(String),

    #[error("Taproot construction error: {0}")]
    TaprootConstructionError(String),

    #[error("Signing error: {0}")]
    SigningError(String),

    #[error("Witness error at input index: {0}")]
    WitnessError(usize),

    #[error("Deserialization error: {0}")]
    DeserializationError(String),

    #[error("Invalid sign payload")]
    InvalidSignPayload,

    #[error("Internal error: {0}")]
    Internal(String),
}

impl From<serde_json::Error> for HsmError {
    fn from(e: serde_json::Error) -> Self {
        HsmError::Serialization(e.to_string())
    }
}
