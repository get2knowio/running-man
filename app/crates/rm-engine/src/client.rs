//! The client of `/worker/v1`. Outbound only; refuses plaintext except flagged loopback.

use std::rc::Rc;
use std::time::Duration;

use rm_protocol::constants::{REQUEST_TIMEOUT_MS, WORKER_VERSION_HEADER};
use rm_protocol::pairing::is_secure_server_url;
use rm_protocol::secret::{HostToken, PairingCode};
use rm_protocol::wire::{
    ChecksRequest, ClaimRequest, ClaimResponse, HostDescription, PairResponse, PollRequest, PollResponse, ReconcileRequest,
    ReconcileResponse, ReconcileResult, RunnerEvent,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

use crate::transport::HttpTransport;

#[derive(Debug, Clone, PartialEq)]
pub enum ApiError {
    /// The server answered, and not with success.
    Status { status: u16, body: Map<String, Value> },
    /// No answer that could be used.
    Other(String),
}

impl ApiError {
    pub fn status(&self) -> Option<u16> {
        match self {
            Self::Status { status, .. } => Some(*status),
            Self::Other(_) => None,
        }
    }

    /// A refusal is final: the same request would be refused again. Not 401, which is about the credential.
    pub fn is_refusal(&self) -> bool {
        self.status().is_some_and(|status| status < 500 && status != 401)
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Other(message) => f.write_str(message),
            Self::Status { status, body } => match body.get("message").and_then(Value::as_str) {
                Some(message) => f.write_str(message),
                None => {
                    f.write_str(format!("The server answered {status} {}", body.get("error").and_then(Value::as_str).unwrap_or("")).trim())
                }
            },
        }
    }
}

const NOT_RUNNING_MAN: &str = "Something other than Running Man answered. Check that the proxy exempts /worker/v1/ from sign-in.";

#[derive(Clone)]
pub struct WorkerClient {
    base: String,
    token: Option<HostToken>,
    transport: Rc<dyn HttpTransport>,
    version: String,
}

/// As JavaScript's `encodeURIComponent`.
fn segment(text: &str) -> String {
    let mut encoded = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

impl WorkerClient {
    pub fn new(
        url: &str,
        token: Option<HostToken>,
        allow_insecure_loopback: bool,
        transport: Rc<dyn HttpTransport>,
    ) -> Result<Self, String> {
        if !is_secure_server_url(url, allow_insecure_loopback) {
            return Err(format!(
                "Refusing to use {url}: the server URL must be https:// (loopback http:// needs --allow-insecure-loopback)."
            ));
        }
        Ok(Self { base: format!("{}/worker/v1", url.trim_end_matches('/')), token, transport, version: rm_protocol::VERSION.to_string() })
    }

    async fn send(&self, path: &str, body: String) -> Result<Option<Map<String, Value>>, ApiError> {
        let mut headers = vec![("Content-Type", "application/json".to_string()), (WORKER_VERSION_HEADER, self.version.clone())];
        if let Some(token) = &self.token {
            headers.push(("Authorization", format!("Bearer {}", token.expose())));
        }
        let url = format!("{}{path}", self.base);
        // Longer than the server holds a poll.
        let limit = Duration::from_millis(REQUEST_TIMEOUT_MS);
        let response = match tokio::time::timeout(limit, self.transport.post(&url, &headers, body)).await {
            Err(_) => return Err(ApiError::Other("The request timed out.".into())),
            Ok(Err(message)) => return Err(ApiError::Other(self.scrubbed(message))),
            Ok(Ok(response)) => response,
        };
        if response.status == 204 {
            return Ok(None);
        }
        if (300..400).contains(&response.status) {
            // Never followed: the next request would carry the credential somewhere else.
            return Err(ApiError::Other(format!("The server answered with a redirect ({}), which is never followed.", response.status)));
        }
        let object = match serde_json::from_slice::<Value>(&response.body) {
            Ok(Value::Object(object)) => Some(object),
            _ => None,
        };
        if !(200..300).contains(&response.status) {
            return Err(ApiError::Status { status: response.status, body: object.unwrap_or_default() });
        }
        // Typically a sign-in page: the proxy does not let the worker through.
        object.map(Some).ok_or_else(|| ApiError::Other(NOT_RUNNING_MAN.into()))
    }

    /// Whatever a transport says, the credential is not in it.
    fn scrubbed(&self, message: String) -> String {
        match &self.token {
            Some(token) => token.redact(&message),
            None => message,
        }
    }

    async fn post<T: DeserializeOwned>(&self, path: &str, body: &impl Serialize) -> Result<T, ApiError> {
        let body = serde_json::to_string(body).map_err(|error| ApiError::Other(error.to_string()))?;
        let answer = self.send(path, body).await?.ok_or_else(|| ApiError::Other(NOT_RUNNING_MAN.into()))?;
        serde_json::from_value(Value::Object(answer))
            .map_err(|error| ApiError::Other(format!("The server's answer was not understood: {error}")))
    }

    async fn post_only(&self, path: &str, body: &impl Serialize) -> Result<(), ApiError> {
        let body = serde_json::to_string(body).map_err(|error| ApiError::Other(error.to_string()))?;
        self.send(path, body).await.map(|_| ())
    }

    pub async fn pair(&self, code: &PairingCode, host: &HostDescription) -> Result<PairResponse, ApiError> {
        // The code is single-use and is the only place it is ever written out.
        self.post("/pair", &serde_json::json!({ "code": code.expose(), "host": host })).await
    }

    pub async fn poll(&self, request: &PollRequest) -> Result<PollResponse, ApiError> {
        let value: Value = self.post("/poll", request).await?;
        PollResponse::from_value(value).map_err(|error| ApiError::Other(format!("The server's answer was not understood: {error}")))
    }

    pub async fn reconcile(&self, request: &ReconcileRequest) -> Result<ReconcileResponse, ApiError> {
        self.post("/reconcile", request).await
    }

    pub async fn reconcile_result(&self, id: &str, result: &ReconcileResult) -> Result<(), ApiError> {
        self.post_only(&format!("/reconcile/{}/result", segment(id)), result).await
    }

    pub async fn checks(&self, request: &ChecksRequest) -> Result<(), ApiError> {
        self.post_only("/checks", request).await
    }

    pub async fn claim(&self, runner_id: &str, request: &ClaimRequest) -> Result<ClaimResponse, ApiError> {
        self.post(&format!("/runners/{}/claim", segment(runner_id)), request).await
    }

    pub async fn report(&self, runner_id: &str, event: &RunnerEvent) -> Result<(), ApiError> {
        self.post_only(&format!("/runners/{}/events", segment(runner_id)), event).await
    }
}
