//! Request middleware: request ID injection and auth session extraction.

use axum::{
    extract::Request,
    http::{HeaderMap, header, HeaderName},
};
use std::task::{Context, Poll};
use tower::{Layer, Service};
use tracing::warn;
use uuid::Uuid;

use crate::app::AppState;
use yl_core::session;

/// The authenticated actor type lives in the core crate. Re-exported here so
/// handlers can extract `Extension<AuthUser>` from request extensions.
pub use yl_core::session::AuthUser;

/// Layer that extracts the access token from the configured HttpOnly cookie,
/// validates the session, and injects `AuthUser` into request extensions.
/// Routes that don't need auth simply won't see an extension (handlers can
/// use `Option<Extension<AuthUser>>`).
#[derive(Clone, Debug)]
pub struct AuthLayer {
    state: AppState,
}

impl AuthLayer {
    pub fn new(state: AppState) -> Self {
        Self { state }
    }
}

impl<S> Layer<S> for AuthLayer {
    type Service = AuthMiddleware<S>;

    fn layer(&self, inner: S) -> Self::Service {
        AuthMiddleware {
            inner,
            state: self.state.clone(),
        }
    }
}

#[derive(Clone)]
pub struct AuthMiddleware<S> {
    inner: S,
    state: AppState,
}

impl<S, ReqBody> Service<Request<ReqBody>> for AuthMiddleware<S>
where
    S: Service<Request<ReqBody>> + Clone + Send + 'static,
    S::Future: Send + 'static,
    ReqBody: Send + 'static,
{
    type Response = S::Response;
    type Error = S::Error;
    type Future = std::pin::Pin<Box<dyn std::future::Future<Output = Result<Self::Response, Self::Error>> + Send>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, req: Request<ReqBody>) -> Self::Future {
        let state = self.state.clone();
        let mut inner = self.inner.clone();

        Box::pin(async move {
            // Extract session token from cookie.
            let token = extract_access_token(req.headers(), &state.config.session_cookie_name);

            let auth_user = if let Some(token) = token {
                match session::validate_session(&state.pool, &token).await {
                    Ok(Some((user, _session_id))) => Some(user),
                    Ok(None) => None,
                    Err(e) => {
                        warn!(error = %e, "session validation failed");
                        None
                    }
                }
            } else {
                None
            };

            let mut req = req;
            if let Some(user) = auth_user {
                req.extensions_mut().insert(user);
            }

            let res = inner.call(req).await;
            res
        })
    }
}

fn extract_access_token(headers: &HeaderMap, cookie_name: &str) -> Option<String> {
    let cookie = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in cookie.split(';') {
        let part = part.trim();
        if let Some(rest) = part.strip_prefix(&format!("{cookie_name}=")) {
            return Some(rest.to_string());
        }
    }
    None
}

/// Request ID layer: generates or propagates an `X-Request-Id` header.
#[derive(Clone, Debug, Default)]
pub struct RequestIdLayer;

impl<S> Layer<S> for RequestIdLayer {
    type Service = RequestIdMiddleware<S>;

    fn layer(&self, inner: S) -> Self::Service {
        RequestIdMiddleware { inner }
    }
}

#[derive(Clone)]
pub struct RequestIdMiddleware<S> {
    inner: S,
}
impl<S, ReqBody> Service<Request<ReqBody>> for RequestIdMiddleware<S>
where
    S: Service<Request<ReqBody>> + Clone + Send + 'static,
    S::Future: Send + 'static,
    ReqBody: Send + 'static,
{
    type Response = S::Response;
    type Error = S::Error;
    type Future = std::pin::Pin<Box<dyn std::future::Future<Output = Result<Self::Response, Self::Error>> + Send>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, mut req: Request<ReqBody>) -> Self::Future {
        let mut inner = self.inner.clone();
        let request_id = req
            .headers()
            .get(HeaderName::from_static("x-request-id"))
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string())
            .unwrap_or_else(|| Uuid::now_v7().to_string());

        req.headers_mut()
            .insert(HeaderName::from_static("x-request-id"), request_id.parse().unwrap());

        Box::pin(async move {
            let res = inner.call(req).await;
            res
        })
    }
}

/// Extract the optional AuthUser from extensions
pub fn auth_user_from_extensions(
    extensions: &http::Extensions,
) -> Option<AuthUser> {
    extensions.get::<AuthUser>().cloned()
}


#[cfg(test)]
mod access_cookie_tests {
    use super::extract_access_token;
    use axum::http::{HeaderMap, HeaderValue};

    #[test]
    fn extracts_the_configured_cookie_name() {
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::COOKIE,
            HeaderValue::from_static("other=value; custom_session=opaque-token; tail=value"),
        );

        assert_eq!(
            extract_access_token(&headers, "custom_session").as_deref(),
            Some("opaque-token")
        );
    }

    #[test]
    fn does_not_fall_back_to_the_default_cookie_when_custom_name_is_configured() {
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::COOKIE,
            HeaderValue::from_static("yl_at=legacy-token"),
        );

        assert_eq!(extract_access_token(&headers, "custom_session"), None);
    }

    #[test]
    fn rejects_cookie_name_prefix_lookalikes() {
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::COOKIE,
            HeaderValue::from_static("custom_session_extra=wrong"),
        );

        assert_eq!(extract_access_token(&headers, "custom_session"), None);
    }
}
