use super::server::RecoveryState;
use crate::adapters::http::responses::HsmApiResponse;
use crate::service::evm_recovery_service::{self as evm_recovery_service, EvmRecoveryRequest};
use crate::service::recovery_service::{self, UtxoInput};
use crate::settings::ChainConfig;
use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;

pub async fn health() -> impl IntoResponse {
    Json(ok_response(()))
}

pub async fn list_sessions(State(state): State<RecoveryState>) -> Response {
    match state.store.load_all() {
        Ok(sessions) => (StatusCode::OK, Json(ok_response(sessions))).into_response(),
        Err(e) => {
            tracing::error!("Failed to load sessions: {}", e);
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(error_response("Failed to load sessions")),
            )
                .into_response()
        }
    }
}

pub async fn get_session(State(state): State<RecoveryState>, Path(id): Path<u64>) -> Response {
    match state.store.get_session(id) {
        Ok(Some(session)) => (StatusCode::OK, Json(ok_response(session))).into_response(),
        Ok(None) => (
            StatusCode::NOT_FOUND,
            Json(error_response("Session not found")),
        )
            .into_response(),
        Err(e) => {
            tracing::error!("Failed to load session: {}", e);
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(error_response("Failed to load session")),
            )
                .into_response()
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct PrepareRequest {
    pub session_id: u64,
    pub destination_address: String,
    pub network: String,
    pub utxos: Vec<UtxoInput>,
}

pub async fn prepare_recovery(
    State(state): State<RecoveryState>,
    Json(payload): Json<PrepareRequest>,
) -> Response {
    let session = match state.store.get_session(payload.session_id) {
        Ok(Some(s)) => s,
        Ok(None) => {
            return (
                StatusCode::NOT_FOUND,
                Json(error_response("Session not found")),
            )
                .into_response();
        }
        Err(e) => {
            tracing::error!("Failed to load session: {}", e);
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(error_response("Failed to load session")),
            )
                .into_response();
        }
    };

    if session.evm_only {
        return (
            StatusCode::BAD_REQUEST,
            Json(error_response(
                "This session has no Bitcoin Taproot data; use EVM contract recovery instead.",
            )),
        )
            .into_response();
    }

    let (admin_public_keys, required_keys) = match get_btc_config(&state.chains) {
        Some(config) => config,
        None => {
            return (
                StatusCode::BAD_REQUEST,
                Json(error_response("Bitcoin chain not configured")),
            )
                .into_response();
        }
    };

    match recovery_service::prepare_recovery(
        &session,
        &payload.destination_address,
        &payload.utxos,
        &payload.network,
        &admin_public_keys,
        required_keys,
    ) {
        Ok(result) => {
            tracing::info!("Recovery prepared for session {}", payload.session_id);
            (StatusCode::OK, Json(ok_response(result))).into_response()
        }
        Err(e) => {
            tracing::error!("Recovery prepare failed: {}", e);
            (
                StatusCode::BAD_REQUEST,
                Json(error_response(&e.to_string())),
            )
                .into_response()
        }
    }
}

pub async fn mark_recovered(State(state): State<RecoveryState>, Path(id): Path<u64>) -> Response {
    match state.store.mark_recovered(id) {
        Ok(true) => {
            tracing::info!("Session {} marked as recovered", id);
            (StatusCode::OK, Json(ok_response(()))).into_response()
        }
        Ok(false) => (
            StatusCode::NOT_FOUND,
            Json(error_response(
                "Session not found or not in recoverable state",
            )),
        )
            .into_response(),
        Err(e) => {
            tracing::error!("Failed to mark session as recovered: {}", e);
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(error_response("Failed to update session")),
            )
                .into_response()
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct EvmPrepareRequest {
    pub contract_address: String,
    pub to: String,
    pub calldata: String,
    pub value_wei: String,
    pub admin_signatures: Vec<String>,
    pub chain_id: u64,
}

pub async fn prepare_evm_recovery(
    State(_state): State<RecoveryState>,
    Json(payload): Json<EvmPrepareRequest>,
) -> Response {
    let req = EvmRecoveryRequest {
        contract_address: payload.contract_address,
        to: payload.to,
        calldata: payload.calldata,
        value_wei: payload.value_wei,
        admin_signatures: payload.admin_signatures,
        chain_id: payload.chain_id,
    };

    match evm_recovery_service::prepare_evm_recovery(&req) {
        Ok(result) => (StatusCode::OK, Json(ok_response(result))).into_response(),
        Err(e) => {
            tracing::error!("EVM recovery prepare failed: {}", e);
            (
                StatusCode::BAD_REQUEST,
                Json(error_response(&e.to_string())),
            )
                .into_response()
        }
    }
}

fn get_btc_config(chains: &[ChainConfig]) -> Option<(Vec<String>, usize)> {
    for chain in chains {
        if let ChainConfig::Bitcoin {
            recovery_public_keys,
            required_keys,
        } = chain
        {
            return Some((recovery_public_keys.clone(), *required_keys));
        }
    }
    None
}

fn ok_response<T: serde::Serialize>(data: T) -> HsmApiResponse<T> {
    HsmApiResponse {
        success: true,
        data: Some(data),
        error: None,
    }
}

fn error_response(message: &str) -> HsmApiResponse<()> {
    HsmApiResponse {
        success: false,
        data: None,
        error: Some(message.to_string()),
    }
}
