//! The one seam HTTP goes through. The real implementation is `reqwest`; tests
//! script the server's side.

use std::time::Duration;

use async_trait::async_trait;
use rm_protocol::constants::REQUEST_TIMEOUT_MS;

pub struct HttpResponse {
    pub status: u16,
    pub body: Vec<u8>,
}

/// One POST of a JSON body. An implementation never follows a redirect: it
/// hands the 3xx answer back. Headers hold the credential, so an implementation
/// never logs them.
#[async_trait(?Send)]
pub trait HttpTransport {
    async fn post(&self, url: &str, headers: &[(&'static str, String)], body: String) -> Result<HttpResponse, String>;
}

pub struct ReqwestTransport {
    client: reqwest::Client,
}

impl ReqwestTransport {
    /// `ca`: the PEM of a private certificate authority, trusted beside the public ones.
    pub fn new(ca: Option<&str>) -> Result<Self, String> {
        let mut roots = rustls::RootCertStore::empty();
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        if let Some(pem) = ca {
            let mut added = 0;
            for certificate in rustls_pemfile::certs(&mut pem.as_bytes()) {
                let certificate = certificate.map_err(|error| format!("The CA certificate could not be read: {error}"))?;
                roots.add(certificate).map_err(|error| format!("The CA certificate could not be used: {error}"))?;
                added += 1;
            }
            if added == 0 {
                return Err("The CA certificate file holds no certificate.".into());
            }
        }
        // `ring`: builds for every target without a C toolchain beyond the compiler's own.
        #[allow(deprecated)]
        let provider = std::sync::Arc::new(rustls::crypto::ring::default_provider());
        let tls = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|error| error.to_string())?
            .with_root_certificates(roots)
            .with_no_client_auth();
        let client = reqwest::Client::builder()
            .use_preconfigured_tls(tls)
            // Never follow a redirect with the host token.
            .redirect(reqwest::redirect::Policy::none())
            // The request's own limit is the client's; this one only bounds connecting.
            .connect_timeout(Duration::from_millis(REQUEST_TIMEOUT_MS))
            .no_proxy()
            .build()
            .map_err(|error| error.to_string())?;
        Ok(Self { client })
    }
}

/// The chain of causes, which is where the useful part of a connection error is.
fn chain(error: &dyn std::error::Error) -> String {
    let mut said = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        let text = cause.to_string();
        if !said.contains(&text) {
            said = format!("{said}: {text}");
        }
        source = cause.source();
    }
    said
}

#[async_trait(?Send)]
impl HttpTransport for ReqwestTransport {
    async fn post(&self, url: &str, headers: &[(&'static str, String)], body: String) -> Result<HttpResponse, String> {
        let mut request = self.client.post(url).body(body);
        for (name, value) in headers {
            request = request.header(*name, value);
        }
        // `without_url`: the URL is the server's, and is said by whoever reports the failure.
        let response = request.send().await.map_err(|error| chain(&error.without_url()))?;
        let status = response.status().as_u16();
        let body = response.bytes().await.map_err(|error| chain(&error.without_url()))?.to_vec();
        Ok(HttpResponse { status, body })
    }
}
