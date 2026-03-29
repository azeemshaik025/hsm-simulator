use crate::core::error::HsmError;
use config::{Config, File};
use serde::Deserialize;

#[derive(Debug, Deserialize, Clone)]
pub struct Settings {
    pub server: ServerConfig,
    pub chains: Vec<ChainConfig>,
}

#[derive(Debug, Deserialize, Clone)]
pub struct ServerConfig {
    pub port: u16,
    pub recovery_port: u16,
    pub api_key: String,
}

#[derive(Debug, Deserialize, Clone)]
#[serde(tag = "chain_type")]
pub enum ChainConfig {
    #[serde(rename = "btc")]
    Bitcoin {
        /// Admin recovery public keys (x-only, hex-encoded). Required for fund safety.
        recovery_public_keys: Vec<String>,
        /// Number of admin signatures required. Must be > half of total keys.
        required_keys: usize,
    },
    #[serde(rename = "evm")]
    Evm {
        /// Deployed EVMAccount contract address (optional; required for contract wallet mode)
        #[serde(default)]
        contract_address: Option<String>,
        /// Timelock period in seconds for admin recovery proposals (default 120)
        #[serde(default)]
        timelock_seconds: Option<u64>,
    },
}

impl Settings {
    pub fn load(path: &str) -> Result<Self, HsmError> {
        let settings = Config::builder()
            .add_source(File::with_name(path))
            .build()
            .map_err(|e| HsmError::Config(format!("Failed to read settings file: {}", e)))?;
        let settings: Settings = settings
            .try_deserialize()
            .map_err(|e| HsmError::Config(format!("Failed to parse settings: {}", e)))?;
        settings.validate()?;
        Ok(settings)
    }

    fn validate(&self) -> Result<(), HsmError> {
        if self.server.api_key.is_empty() {
            return Err(HsmError::Config("api_key must not be empty".into()));
        }
        if self.chains.is_empty() {
            return Err(HsmError::Config(
                "at least one chain must be configured".into(),
            ));
        }
        for chain in &self.chains {
            if let ChainConfig::Bitcoin {
                recovery_public_keys,
                required_keys,
                ..
            } = chain
            {
                if recovery_public_keys.is_empty() {
                    return Err(HsmError::Config(
                        "recovery_public_keys is required for BTC — ephemeral keys without recovery guarantees fund loss".into(),
                    ));
                }
                let total = recovery_public_keys.len();
                if *required_keys > total {
                    return Err(HsmError::Config(
                        "required_keys cannot exceed number of public_keys".into(),
                    ));
                }
                if *required_keys <= total / 2 {
                    return Err(HsmError::Config(
                        "required_keys must be more than half of total keys".into(),
                    ));
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::NamedTempFile;

    fn create_toml_tempfile(content: &str) -> NamedTempFile {
        let mut file = tempfile::Builder::new().suffix(".toml").tempfile().unwrap();
        write!(file, "{}", content).unwrap();
        file
    }

    fn path_without_extension(file: &NamedTempFile) -> String {
        let path = file.path().to_str().unwrap();
        path.strip_suffix(".toml").unwrap().to_string()
    }

    #[test]
    fn test_load_valid_settings() {
        let file = create_toml_tempfile(
            r#"
[server]
port = 3001
recovery_port = 3002
api_key = "test-api-key"

[[chains]]
chain_type = "btc"

recovery_public_keys = ["0000000000000000000000000000000000000000000000000000000000000001", "0000000000000000000000000000000000000000000000000000000000000002"]
required_keys = 2

[[chains]]
chain_type = "evm"
"#,
        );
        let settings = Settings::load(&path_without_extension(&file));
        assert!(settings.is_ok());
        let settings = settings.unwrap();
        assert_eq!(settings.server.port, 3001);
        assert_eq!(settings.chains.len(), 2);
    }

    #[test]
    fn test_load_missing_file() {
        let settings = Settings::load("nonexistent");
        assert!(settings.is_err());
    }

    #[test]
    fn test_empty_api_key() {
        let file = create_toml_tempfile(
            r#"
[server]
port = 3001
recovery_port = 3002
api_key = ""

[[chains]]
chain_type = "btc"

recovery_public_keys = ["0000000000000000000000000000000000000000000000000000000000000001", "0000000000000000000000000000000000000000000000000000000000000002"]
required_keys = 2
"#,
        );
        let settings = Settings::load(&path_without_extension(&file));
        assert!(settings.is_err());
    }

    #[test]
    fn test_empty_chains() {
        let file = create_toml_tempfile(
            r#"
[server]
port = 3001
recovery_port = 3002
api_key = "test-api-key"
chains = []
"#,
        );
        let settings = Settings::load(&path_without_extension(&file));
        assert!(settings.is_err());
    }

    #[test]
    fn test_btc_empty_public_keys() {
        let file = create_toml_tempfile(
            r#"
[server]
port = 3001
recovery_port = 3002
api_key = "test-api-key"

[[chains]]
chain_type = "btc"

recovery_public_keys = []
required_keys = 1
"#,
        );
        let settings = Settings::load(&path_without_extension(&file));
        assert!(settings.is_err());
    }

    #[test]
    fn test_btc_required_exceeds_total() {
        let file = create_toml_tempfile(
            r#"
[server]
port = 3001
recovery_port = 3002
api_key = "test-api-key"

[[chains]]
chain_type = "btc"

recovery_public_keys = ["0000000000000000000000000000000000000000000000000000000000000001"]
required_keys = 2
"#,
        );
        let settings = Settings::load(&path_without_extension(&file));
        assert!(settings.is_err());
    }

    #[test]
    fn test_btc_required_not_majority() {
        let file = create_toml_tempfile(
            r#"
[server]
port = 3001
recovery_port = 3002
api_key = "test-api-key"

[[chains]]
chain_type = "btc"

recovery_public_keys = ["0000000000000000000000000000000000000000000000000000000000000001", "0000000000000000000000000000000000000000000000000000000000000002"]
required_keys = 1
"#,
        );
        let settings = Settings::load(&path_without_extension(&file));
        assert!(settings.is_err());
    }
}
