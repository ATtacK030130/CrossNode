//! What `starting.js` can ask of its window (Windows). That page has no Tauri IPC. It must
//! not ask through a navigation either: one that starts while the workbench is loading, even
//! a cancelled one, takes the place of that load and leaves the splash up for good.

use std::{sync::mpsc::Sender, time::Duration};
use webview2_com::{WebMessageReceivedEventHandler, take_pwstr};
use windows::core::PWSTR;

/// Longest time from showing the window that a ready Host waits for the first splash frame.
pub const PAINT_LIMIT: Duration = Duration::from_millis(500);

fn requested<'a>(source: &str, message: &'a str) -> Option<&'a str> {
    if source != "about:blank" { return None; }
    message.strip_prefix("crossnode-start:")
}

/// Serves the titlebar buttons and reports the first frame through `painted`.
pub fn install(window: &tauri::WebviewWindow, painted: Sender<()>) {
    let app = window.clone();
    let _ = window.with_webview(move |native| {
        let Ok(core) = (unsafe { native.controller().CoreWebView2() }) else { return; };
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let (mut source, mut message) = (PWSTR::null(), PWSTR::null());
            // Strings only: an object never gets past the Tauri handler that runs first.
            unsafe {
                args.Source(&mut source)?;
                if args.TryGetWebMessageAsString(&mut message).is_err() { return Ok(()); }
            }
            match requested(&take_pwstr(source), &take_pwstr(message)) {
                Some("painted") => { let _ = painted.send(()); }
                Some(action) => control(&app, action),
                None => {}
            }
            Ok(())
        }));
        let mut token: i64 = 0;
        let _ = unsafe { core.add_WebMessageReceived(&handler, &mut token) };
    });
}

fn control(window: &tauri::WebviewWindow, action: &str) {
    let (window, action) = (window.clone(), action.to_owned());
    // Leave the WebView2 callback before moving or closing its window.
    std::thread::spawn(move || {
        let target = window.clone();
        let _ = window.run_on_main_thread(move || {
            let _ = match action.as_str() {
                "minimize" => target.minimize(),
                "maximize" if target.is_maximized().unwrap_or(false) => target.unmaximize(),
                "maximize" => target.maximize(),
                "close" => target.close(),
                "drag" => target.start_dragging(),
                _ => Ok(()),
            };
        });
    });
}

/// The window is built at its expected page size, but a display with another scale
/// can still change it. Tell the splash the real size in physical pixels; an emblem
/// held back because of a mismatch appears once the page has that size.
pub fn report_frame(window: &tauri::WebviewWindow) {
    let Ok(size) = window.inner_size() else { return; };
    let _ = window.eval(format!(
        "window.__crossnodeFrame={{width:{},height:{},maximized:{}}};window.dispatchEvent(new Event('crossnode:frame'));",
        size.width, size.height, window.is_maximized().unwrap_or(false)
    ));
}

#[cfg(test)]
mod tests {
    use super::requested;

    #[test]
    fn only_the_splash_document_can_ask() {
        assert_eq!(requested("about:blank", "crossnode-start:close"), Some("close"));
        assert_eq!(requested("http://127.0.0.1:53062/", "crossnode-start:close"), None);
        assert_eq!(requested("about:blank", r#"{"cmd":"close"}"#), None);
    }
}
