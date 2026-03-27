mod adapters;
mod core;
mod ports;
mod service;
mod settings;

use clap::Parser;
use core::primitives::Mode;
use service::hsm_service::HsmAccountService;
use settings::Settings;
use std::sync::Arc;

#[derive(Parser)]
#[command(name = "hsm-simulator")]
#[command(about = "A Hardware Security Module simulator for Bitcoin and EVM")]
struct Cli {
    /// Path to settings file (without extension)
    #[arg(short, long, default_value = "Settings")]
    config: String,

    /// Run mode
    #[arg(long, value_enum, default_value_t = Mode::Normal)]
    mode: Mode,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt::init();

    let cli = Cli::parse();
    let settings = Settings::load(&cli.config)?;

    match cli.mode {
        Mode::Normal => start_hsm_simulator(settings).await,
        Mode::Recovery => {
            eprintln!("Recovery mode not yet implemented");
            std::process::exit(1);
        }
    }
}

async fn start_hsm_simulator(settings: Settings) -> Result<(), Box<dyn std::error::Error>> {
    let service = Arc::new(HsmAccountService::new(settings.chains.clone())?);
    adapters::http::server::run(settings, service).await
}
