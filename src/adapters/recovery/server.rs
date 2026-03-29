use super::handlers;
use crate::adapters::http::middleware::{api_key_auth, ApiKey};
use crate::sessions::SessionStore;
use crate::settings::{ChainConfig, Settings};
use axum::{
    middleware,
    routing::{get, patch, post},
    Extension, Router,
};
use std::sync::Arc;
use std::time::Instant;
use tokio::net::TcpListener;
use tower_http::cors::CorsLayer;

#[derive(Clone)]
pub struct RecoveryState {
    pub store: Arc<SessionStore>,
    pub chains: Vec<ChainConfig>,
}

pub async fn run(
    settings: Settings,
    store: Arc<SessionStore>,
) -> Result<(), Box<dyn std::error::Error>> {
    let port = settings.server.recovery_port;
    let api_key = settings.server.api_key;

    let state = RecoveryState {
        store,
        chains: settings.chains,
    };

    let protected_routes = Router::new()
        .route("/sessions", get(handlers::list_sessions))
        .route("/sessions/{id}", get(handlers::get_session))
        .route("/sessions/{id}/recovered", patch(handlers::mark_recovered))
        .route("/recovery/btc/prepare", post(handlers::prepare_recovery))
        .route(
            "/recovery/evm/prepare",
            post(handlers::prepare_evm_recovery),
        )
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
    tracing::info!("Recovery server listening on {}", addr);

    axum::serve(listener, app)
        .with_graceful_shutdown(crate::adapters::http::server::shutdown_signal())
        .await?;

    tracing::info!("Recovery server stopped");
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

    tracing::info!(
        "[recovery] {} {} {} {}ms",
        method,
        path,
        status,
        duration.as_millis()
    );

    response
}
