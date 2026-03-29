use hsm_simulator::service::hsm_service::HsmAccountService;
use hsm_simulator::sessions::SessionStore;
use hsm_simulator::settings::Settings;
use std::sync::Arc;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let settings = Settings::load("Settings")?;
    let recovery_settings = settings.clone();
    let service = Arc::new(HsmAccountService::new(settings.chains.clone())?);
    let store = Arc::new(SessionStore::new());

    // Write session for this startup
    if let Ok(info) = service.btc_key_info() {
        let session = store.create_session(
            info.public_key.clone(),
            info.internal_key.clone(),
            info.control_block.clone(),
            info.script_hex.clone(),
            false,
            None,
        )?;
        if session.id == 1 {
            tracing::info!("Session #1 created");
        } else {
            tracing::info!(
                "Session #{} created (previous session marked recoverable)",
                session.id
            );
        }
    } else if let Ok(evm) = service.evm_key_info() {
        let session = store.create_session(
            String::new(),
            String::new(),
            String::new(),
            String::new(),
            true,
            Some(evm.address.clone()),
        )?;
        if session.id == 1 {
            tracing::info!("Session #1 created (EVM-only)");
        } else {
            tracing::info!(
                "Session #{} created (previous session marked recoverable, EVM-only)",
                session.id
            );
        }
    }


    // Warn if a recoverable session is waiting
    if let Ok(Some(session)) = store.get_recoverable_session() {
        if session.evm_only {
            tracing::warn!(
                "Unrecovered session #{} detected (EVM address: {}). \
                 HSM signing is paused until recovery is complete.",
                session.id,
                session.evm_address.as_deref().unwrap_or("")
            );
        } else {
            tracing::warn!(
                "Unrecovered session #{} detected (public key: {}). \
                 HSM signing is paused until recovery is complete.",
                session.id,
                session.public_key
            );
        }
    }

    tokio::select! {
        result = hsm_simulator::adapters::http::server::run(settings, service, store.clone()) => {
            result.map_err(|e| format!("HSM signing server error: {e}"))?;
        }
        result = hsm_simulator::adapters::recovery::server::run(recovery_settings, store) => {
            result.map_err(|e| format!("Recovery server error: {e}"))?;
        }
    }

    Ok(())
}
