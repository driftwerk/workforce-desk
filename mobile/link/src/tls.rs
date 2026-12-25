//! TLS as every connection of the phone's has it: with the system's own
//! trust, as Safari has.

use std::sync::{Arc, OnceLock};

use rustls::ClientConfig;
use rustls_platform_verifier::ConfigVerifierExt as _;
use tokio_tungstenite::Connector;

/// Gives rustls its cryptography, which a client made before this has none of.
#[expect(
    deprecated,
    reason = "ring, as in Desk: the provider with post-quantum keys needs a C library built for iOS"
)]
pub fn install() {
    let _installed_before = rustls::crypto::ring::default_provider().install_default();
}

/// What a socket is opened with.
pub fn connector() -> Result<Connector, rustls::Error> {
    static CONFIG: OnceLock<Arc<ClientConfig>> = OnceLock::new();
    if let Some(config) = CONFIG.get() {
        return Ok(Connector::Rustls(Arc::clone(config)));
    }
    install();
    let config = ClientConfig::with_platform_verifier()
        .inspect_err(|why| tracing::error!(error = %why, "no TLS on this phone"))?;
    Ok(Connector::Rustls(Arc::clone(
        CONFIG.get_or_init(|| Arc::new(config)),
    )))
}
