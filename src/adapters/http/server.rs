use super::handlers;
use super::middleware::{api_key_auth, ApiKey};
use crate::service::hsm_service::HsmAccountService;
use crate::sessions::SessionStore;
use crate::settings::Settings;
use axum::{
    middleware,
    routing::{get, post},
    Extension, Router,
};
use std::sync::Arc;
use std::time::Instant;
use tokio::net::TcpListener;
use tower_http::cors::CorsLayer;

#[derive(Clone)]
pub struct HsmState {
    pub service: Arc<HsmAccountService>,
    pub store: Arc<SessionStore>,
}

pub async fn run(
    settings: Settings,
    service: Arc<HsmAccountService>,
    store: Arc<SessionStore>,
) -> Result<(), Box<dyn std::error::Error>> {
    let port = settings.server.port;
    let api_key = settings.server.api_key;

    let state = HsmState { service, store };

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
        .layer(axum::middleware::from_fn(request_logger))
        .with_state(state);

    let addr = format!("0.0.0.0:{}", port);
    let listener = TcpListener::bind(&addr).await?;
    tracing::info!("Listening on {}", addr);

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;

    tracing::info!("Server stopped");
    Ok(())
}

async fn request_logger(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let method = request.method().clone();
    let path = request.uri().path().to_string();
    let start = Instant::now();

    let response = next.run(request).await;

    let duration = start.elapsed();
    let status = response.status().as_u16();

    tracing::info!("{} {} {} {}ms", method, path, status, duration.as_millis());

    response
}

pub async fn shutdown_signal() {
    if let Err(e) = tokio::signal::ctrl_c().await {
        tracing::error!("Failed to install Ctrl+C handler: {}", e);
        return;
    }
    tracing::info!("Shutdown signal received");
}
