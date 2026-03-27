use super::responses::HsmApiResponse;
use axum::{
    body::Body,
    extract::Request,
    http::StatusCode,
    middleware::Next,
    response::{IntoResponse, Response},
    Extension, Json,
};

#[derive(Clone)]
pub struct ApiKey(pub String);

pub async fn api_key_auth(
    Extension(api_key): Extension<ApiKey>,
    request: Request<Body>,
    next: Next,
) -> Response {
    let auth_header = request
        .headers()
        .get("Authorization")
        .and_then(|value| value.to_str().ok());

    let provided_key = match auth_header {
        Some(header) if header.starts_with("Bearer ") => &header[7..],
        _ => {
            return (
                StatusCode::UNAUTHORIZED,
                Json(error_response("Missing or invalid Authorization header")),
            )
                .into_response();
        }
    };

    if provided_key != api_key.0 {
        tracing::warn!("API key authentication failed");
        return (
            StatusCode::UNAUTHORIZED,
            Json(error_response("Invalid API key")),
        )
            .into_response();
    }

    next.run(request).await
}

fn error_response(message: &str) -> HsmApiResponse<()> {
    HsmApiResponse {
        success: false,
        data: None,
        error: Some(message.to_string()),
    }
}
