use super::handlers;
use super::middleware::{api_key_auth, ApiKey};
use crate::service::hsm_service::HsmAccountService;
use crate::settings::Settings;
use axum::{
    middleware,
    routing::{get, post},
    Extension, Router,
};
use std::sync::Arc;
use tokio::net::TcpListener;
use tower_http::cors::CorsLayer;
use tower_http::trace::TraceLayer;

pub async fn run(
    settings: Settings,
    service: Arc<HsmAccountService>,
) -> Result<(), Box<dyn std::error::Error>> {
    let port = settings.server.port;
    let api_key = settings.server.api_key;

    let protected_routes = Router::new()
        .route("/btc/sign", post(handlers::sign_btc_request))
        .route("/evm/sign", post(handlers::sign_evm_request))
        .route("/btc/key-info", get(handlers::btc_key_info))
        .route("/evm/key-info", get(handlers::evm_key_info))
        .layer(middleware::from_fn(api_key_auth));

    let app = Router::new()
        .route("/health", get(handlers::health))
        .merge(protected_routes)
        .layer(Extension(ApiKey(api_key)))
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http())
        .with_state(service);

    let addr = format!("0.0.0.0:{}", port);
    let listener = TcpListener::bind(&addr).await?;
    tracing::info!("HSM Simulator listening on {}", addr);

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;

    Ok(())
}

pub async fn shutdown_signal() {
    if let Err(e) = tokio::signal::ctrl_c().await {
        tracing::error!("Failed to install Ctrl+C handler: {}", e);
        return;
    }
    tracing::info!("Shutdown signal received");
}
