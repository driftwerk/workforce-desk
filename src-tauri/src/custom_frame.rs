//! The page a Library widget's custom code is drawn in, on an origin of
//! its own: `deskframe://localhost/` (`http://deskframe.localhost/` on
//! Windows). A frame drawn from `srcdoc` would run under Desk's own policy,
//! which lets no inline script run; this page's policy lets inline script
//! and style run and nothing load. The page embedding it sandboxes the
//! frame (scripts, no origin), sends it the document to draw, and the page
//! writes that over itself.

use tauri::http::{self, HeaderValue, header};

pub const SCHEME: &str = "deskframe";

/// What the page lets the code it draws do: run its own script and style,
/// show `data:` images and fonts, and reach nothing.
pub const POLICY: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; \
                          img-src data:; font-src data:; base-uri 'none'; form-action 'none'";

/// Waits for its parent to send `{html}`, then writes it over itself.
const PAGE: &str = r#"<!doctype html><html><head><meta charset="utf-8"></head><body><script>
addEventListener("message", (e) => {
  if (e.source !== parent || !e.data || typeof e.data.html !== "string") return;
  document.open();
  document.write(e.data.html);
  document.close();
});
parent.postMessage({ ready: "page" }, "*");
</script></body></html>"#;

/// The page, whatever is asked of the scheme.
pub fn page() -> http::Response<Vec<u8>> {
    let mut response = http::Response::new(PAGE.as_bytes().to_vec());
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(POLICY),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    response
}

/// Answers the page's `deskframe:` requests.
pub fn protocol<R: tauri::Runtime>(
    _ctx: tauri::UriSchemeContext<'_, R>,
    _request: http::Request<Vec<u8>>,
) -> http::Response<Vec<u8>> {
    page()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_runs_inline_code_and_loads_nothing() {
        let response = page();
        let policy = response.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        assert!(policy.starts_with("default-src 'none';"));
        assert!(policy.contains("script-src 'unsafe-inline'"));
        assert!(!policy.contains("connect-src") && !policy.contains("http"));
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            "text/html; charset=utf-8"
        );
        let body = String::from_utf8(response.into_body()).unwrap();
        assert!(body.contains("e.source !== parent"));
        assert!(body.contains(r#"{ ready: "page" }"#));
    }
}
