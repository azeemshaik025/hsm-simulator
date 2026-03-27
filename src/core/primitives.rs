use clap::ValueEnum;

#[derive(Clone, ValueEnum)]
pub enum Mode {
    Normal,
    Recovery,
}

#[derive(Debug, Clone, PartialEq)]
#[allow(dead_code)]
pub enum Chain {
    Bitcoin,
    Evm,
}

/// Type-safe wrapper for transaction hash / signed transaction hex.
#[derive(Debug, Clone)]
pub struct TxHash(pub String);

impl TxHash {
    #[allow(dead_code)]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Display for TxHash {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}
