use super::requests::{BtcSignRequest, EvmSignRequest};
use super::responses::{BtcKeyInfoResponse, EvmKeyInfoResponse, HsmApiResponse, SignResponse};
use super::server::HsmState;
use crate::core::error::{AccountError, HsmError};
use crate::ports::{HsmAccountPort, HsmSignRequest};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};

pub async fn health() -> impl IntoResponse {
    Json(ok_response(()))
}

pub async fn sign_btc_request(
    State(state): State<HsmState>,
    Json(payload): Json<BtcSignRequest>,
) -> Response {
    match state.store.get_recoverable_session() {
        Ok(Some(_)) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(error_response(
                    "HSM paused — recover the previous session before signing new transactions.",
                )),
            )
                .into_response();
        }
        Ok(None) => {}
        Err(e) => {
            tracing::error!("Failed to read recovery state before BTC signing: {}", e);
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(error_response(
                    "Signing temporarily unavailable. Please retry shortly.",
                )),
            )
                .into_response();
        }
    }

    let psbt = match hex::decode(&payload.psbt) {
        Ok(bytes) => bytes,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(error_response(&format!("Invalid hex for psbt: {}", e))),
            )
                .into_response();
        }
    };

    match state.service.sign(HsmSignRequest::Bitcoin { psbt }) {
        Ok(tx_hash) => {
            tracing::info!("BTC transaction signed");
            (
                StatusCode::OK,
                Json(ok_response(SignResponse {
                    signature: tx_hash.to_string(),
                })),
            )
                .into_response()
        }
        Err(e) => {
            tracing::error!("BTC signing failed: {}", e);
            let status = match &e {
                HsmError::Account(AccountError::InvalidSignPayload)
                | HsmError::Account(AccountError::DeserializationError(_)) => {
                    StatusCode::BAD_REQUEST
                }
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            };
            (status, Json(error_response("Signing operation failed"))).into_response()
        }
    }
}

pub async fn sign_evm_request(
    State(state): State<HsmState>,
    Json(payload): Json<EvmSignRequest>,
) -> Response {
    match state.store.get_recoverable_session() {
        Ok(Some(_)) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(error_response(
                    "HSM paused — recover the previous session before signing new transactions.",
                )),
            )
                .into_response();
        }
        Ok(None) => {}
        Err(e) => {
            tracing::error!("Failed to read recovery state before EVM signing: {}", e);
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(error_response(
                    "Signing temporarily unavailable. Please retry shortly.",
                )),
            )
                .into_response();
        }
    }

    let message_hash = match hex::decode(&payload.message_hash) {
        Ok(bytes) => bytes,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(error_response(&format!(
                    "Invalid hex for message_hash: {}",
                    e
                ))),
            )
                .into_response();
        }
    };

    match state.service.sign(HsmSignRequest::Evm { message_hash }) {
        Ok(tx_hash) => {
            tracing::info!("EVM message signed");
            (
                StatusCode::OK,
                Json(ok_response(SignResponse {
                    signature: tx_hash.to_string(),
                })),
            )
                .into_response()
        }
        Err(e) => {
            tracing::error!("EVM signing failed: {}", e);
            let status = match &e {
                HsmError::Account(AccountError::InvalidSignPayload) => StatusCode::BAD_REQUEST,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            };
            (status, Json(error_response("Signing operation failed"))).into_response()
        }
    }
}

pub async fn btc_key_info(State(state): State<HsmState>) -> Response {
    match state.service.btc_key_info() {
        Ok(info) => (
            StatusCode::OK,
            Json(ok_response(BtcKeyInfoResponse {
                public_key: info.public_key,
                internal_key: info.internal_key,
                control_block: info.control_block,
                script_hex: info.script_hex,
            })),
        )
            .into_response(),
        Err(e) => {
            tracing::error!("BTC key info failed: {}", e);
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(error_response("Failed to retrieve key info")),
            )
                .into_response()
        }
    }
}

pub async fn evm_key_info(State(state): State<HsmState>) -> Response {
    match state.service.evm_key_info() {
        Ok(info) => (
            StatusCode::OK,
            Json(ok_response(EvmKeyInfoResponse {
                address: info.address,
            })),
        )
            .into_response(),
        Err(e) => {
            tracing::error!("EVM key info failed: {}", e);
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(error_response("Failed to retrieve key info")),
            )
                .into_response()
        }
    }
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
