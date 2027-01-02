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

#[cfg(windows)]
pub fn owner_navigation(url: &Url, owner: &str) -> bool {
    url.scheme() == "http" && url.host_str() == Some("127.0.0.1")
        && url.username().is_empty() && url.password().is_none()
        && url.origin().ascii_serialization() == owner
}

#[cfg(windows)]
fn safe_popup(url: &Url, origin: &str) -> bool {
    external(url) || (url.scheme() == "blob" && url.origin().ascii_serialization() == origin)
}

/// Owner-origin popups (attachments, blob previews) keep the WebView default.
pub fn new_window<R: Runtime>(
    owner_origin: String,
) -> impl Fn(Url, NewWindowFeatures) -> NewWindowResponse<R> + Send + 'static {
    move |url, _| {
        #[cfg(windows)]
        if !safe_popup(&url, &owner_origin) { return NewWindowResponse::Deny; }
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
        #[cfg(windows)]
        if !safe_popup(&url, origin) { return NewWindowResponse::Deny; }
        if url.origin().ascii_serialization() == *origin || !external(&url) {
            return NewWindowResponse::Allow;
        }
        open(url);
        NewWindowResponse::Deny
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
    use super::external;
    use tauri::Url;

    #[cfg(windows)]
    #[test]
    fn desktop_owner_boundary() {
        let owner = "http://127.0.0.1:8123";
        let parse = |raw| Url::parse(raw).unwrap();
        assert!(super::owner_navigation(&parse("http://127.0.0.1:8123/app"), owner));
        for raw in ["http://127.0.0.1:9123/", "blob:http://127.0.0.1:8123/id",
                    "http://user@127.0.0.1:8123/", "about:blank", "data:text/plain,hi"] {
            assert!(!super::owner_navigation(&parse(raw), owner));
        }
        for raw in ["data:text/plain,hi", "file:///C:/test", "https://user@example.org/",
                    "blob:https://example.org/id", "javascript:void(0)"] {
            assert!(!super::safe_popup(&parse(raw), owner));
        }
        assert!(super::safe_popup(&parse("blob:http://127.0.0.1:8123/id"), owner));
        assert!(super::safe_popup(&parse("https://example.org/"), owner));
    }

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
}
