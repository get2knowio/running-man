//! The pairing token and the rules for a server address (`shared/protocol.ts`).

use base64::Engine as _;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use serde_json::Value;
use url::Url;

use crate::secret::PairingCode;

pub const PAIRING_TOKEN_PREFIX: &str = "rmpair1.";
pub const INVALID_TOKEN: &str = "Not a valid Running Man pairing token.";

#[derive(Debug)]
pub struct PairingToken {
    pub url: String,
    pub code: PairingCode,
}

/// As lenient as the decoder the old worker used: no padding needed, stray bits ignored.
const LENIENT: GeneralPurpose = GeneralPurpose::new(
    &base64::alphabet::URL_SAFE,
    GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent).with_decode_allow_trailing_bits(true),
);

/// `rmpair1.` + base64url of `{url, code}`; anything else is not a token.
pub fn decode_pairing_token(token: &str) -> Result<PairingToken, &'static str> {
    let encoded = token.strip_prefix(PAIRING_TOKEN_PREFIX).ok_or(INVALID_TOKEN)?;
    if encoded.is_empty() || !encoded.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
        return Err(INVALID_TOKEN);
    }
    // A length no encoding gives: the last character carries nothing.
    let whole = if encoded.len() % 4 == 1 { &encoded[..encoded.len() - 1] } else { encoded };
    let bytes = LENIENT.decode(whole).map_err(|_| INVALID_TOKEN)?;
    let value: Value = serde_json::from_str(&String::from_utf8_lossy(&bytes)).map_err(|_| INVALID_TOKEN)?;
    let text = |key: &str| value.get(key).and_then(Value::as_str).filter(|text| !text.is_empty()).map(str::to_string);
    match (value.is_object(), text("url"), text("code")) {
        (true, Some(url), Some(code)) => Ok(PairingToken { url, code: PairingCode::new(code) }),
        _ => Err(INVALID_TOKEN),
    }
}

pub fn is_loopback_url(url: &str) -> bool {
    Url::parse(url).is_ok_and(|parsed| matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
}

/// `https://` always; `http://` only for loopback and only when explicitly allowed; never with a user or password.
pub fn is_secure_server_url(url: &str, allow_insecure_loopback: bool) -> bool {
    let Ok(parsed) = Url::parse(url) else { return false };
    if !parsed.username().is_empty() || parsed.password().is_some_and(|password| !password.is_empty()) {
        return false;
    }
    match parsed.scheme() {
        "https" => true,
        "http" => allow_insecure_loopback && is_loopback_url(url),
        _ => false,
    }
}
