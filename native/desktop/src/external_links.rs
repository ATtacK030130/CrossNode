//! Web links the Owner UI opens in a new window go to the system default browser
//! instead of a bare WebView popup that would share the Owner profile.
use tauri::{
    Runtime, Url,
    webview::{NewWindowFeatures, NewWindowResponse},
};

/// Only ordinary web and mail links leave the app; URLs carrying credentials do not.
fn external(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https" | "mailto")
        && url.username().is_empty()
        && url.password().is_none()
}

/// Owner-origin popups (attachments, blob previews) keep the WebView default.
pub fn new_window<R: Runtime>(
    owner_origin: String,
) -> impl Fn(Url, NewWindowFeatures) -> NewWindowResponse<R> + Send + 'static {
    move |url, _| {
        if url.origin().ascii_serialization() == owner_origin || !external(&url) {
            return NewWindowResponse::Allow;
        }
        open(url);
        NewWindowResponse::Deny
    }
}

/// Same policy for a window initialized before the Host publishes its local Owner origin.
/// Denies all popups until the origin is set.
pub fn new_window_shared<R: Runtime>(
    owner_origin: std::sync::Arc<std::sync::OnceLock<String>>,
) -> impl Fn(Url, NewWindowFeatures) -> NewWindowResponse<R> + Send + 'static {
    move |url, _| {
        let Some(origin) = owner_origin.get() else {
            return NewWindowResponse::Deny;
        };
        if url.origin().ascii_serialization() == *origin || !external(&url) {
            return NewWindowResponse::Allow;
        }
        open(url);
        NewWindowResponse::Deny
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NavigationDecision {
    Allow,
    OpenExternal,
    Deny,
}

fn classify_navigation(owner_origin: Option<&str>, url: &Url) -> NavigationDecision {
    let Some(origin) = owner_origin else {
        return if url.as_str() == "about:blank" {
            NavigationDecision::Allow
        } else {
            NavigationDecision::Deny
        };
    };
    if url.origin().ascii_serialization() == origin {
        NavigationDecision::Allow
    } else if external(url) {
        NavigationDecision::OpenExternal
    } else {
        NavigationDecision::Deny
    }
}

/// Same-origin navigations stay in the Owner WebView; plain external web/mail links
/// (which WKWebView / WebKitGTK route through `on_navigation` before `on_new_window`
/// for `<a target="_blank">`) are handed to the default browser and cancelled here.
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub fn navigation_shared(
    owner_origin: std::sync::Arc<std::sync::OnceLock<String>>,
) -> impl Fn(&Url) -> bool + Send + 'static {
    move |url| match classify_navigation(owner_origin.get().map(String::as_str), url) {
        NavigationDecision::Allow => true,
        NavigationDecision::OpenExternal => {
            open(url.clone());
            false
        }
        NavigationDecision::Deny => false,
    }
}

#[cfg(windows)]
fn open(url: Url) {
    // ShellExecute may block on the browser's DDE handshake; keep it off the UI thread.
    std::thread::spawn(move || {
        use windows::{
            Win32::{
                System::Com::{COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx},
                UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
            },
            core::{HSTRING, PCWSTR, w},
        };
        let target = HSTRING::from(url.as_str());
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
            ShellExecuteW(None, w!("open"), &target, PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL);
        }
    });
}

#[cfg(target_os = "macos")]
fn open(url: Url) {
    std::thread::spawn(move || {
        let _ = std::process::Command::new("/usr/bin/open").arg(url.as_str()).status();
    });
}

#[cfg(target_os = "linux")]
fn open(url: Url) {
    std::thread::spawn(move || {
        let _ = std::process::Command::new("xdg-open").arg(url.as_str()).status();
    });
}

#[cfg(test)]
mod tests {
    use super::{NavigationDecision, classify_navigation, external};
    use tauri::Url;

    #[test]
    fn only_plain_web_and_mail_links_leave_the_app() {
        let parse = |value: &str| Url::parse(value).unwrap();
        assert!(external(&parse("https://example.com/a?b=1")));
        assert!(external(&parse("http://127.0.0.1:5173/")));
        assert!(external(&parse("mailto:someone@example.com")));
        assert!(!external(&parse("https://user:secret@example.com/")));
        assert!(!external(&parse("file:///C:/Windows/notepad.exe")));
        assert!(!external(&parse("javascript:alert(1)")));
    }

    #[test]
    fn navigation_policy_hands_external_links_to_default_browser() {
        let parse = |value: &str| Url::parse(value).unwrap();
        assert_eq!(classify_navigation(None, &parse("about:blank")), NavigationDecision::Allow);
        assert_eq!(classify_navigation(None, &parse("https://example.com/")), NavigationDecision::Deny);
        let owner = Some("http://127.0.0.1:52623");
        assert_eq!(classify_navigation(owner, &parse("http://127.0.0.1:52623/sessions")), NavigationDecision::Allow);
        assert_eq!(classify_navigation(owner, &parse("https://github.com/ATtacK030130/CrossNode")), NavigationDecision::OpenExternal);
        assert_eq!(classify_navigation(owner, &parse("mailto:test@example.com")), NavigationDecision::OpenExternal);
        assert_eq!(classify_navigation(owner, &parse("file:///etc/passwd")), NavigationDecision::Deny);
        assert_eq!(classify_navigation(owner, &parse("https://user:pass@example.com/")), NavigationDecision::Deny);
    }
}
