//! Dropped-folder paths for the composer (Windows).
//!
//! The page keeps HTML5 drag-and-drop (the native drop handler is disabled so the composer gets
//! file bytes), but a web page can never learn where a dropped folder lives. For a folder the
//! composer calls `chrome.webview.postMessageWithAdditionalObjects` with the dropped File /
//! FileSystemHandle objects; this listener reads their paths from WebView2 and answers with
//! `PostWebMessageAsJson`. Only folders are reported, only objects the user dropped are visible
//! here, and only pages from the workbench origin get an answer.

use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_FILE_SYSTEM_HANDLE_KIND, COREWEBVIEW2_FILE_SYSTEM_HANDLE_KIND_DIRECTORY,
        ICoreWebView2File, ICoreWebView2FileSystemHandle, ICoreWebView2WebMessageReceivedEventArgs2,
    },
    WebMessageReceivedEventHandler, take_pwstr,
};
use windows::core::{Interface, PWSTR};

const MESSAGE_TYPE: &str = "crossnode.resolve-dropped-paths";
const MAX_OBJECTS: u32 = 64;

fn same_origin(source: &str, origin: &str) -> bool {
    let origin = origin.trim_end_matches('/');
    source == origin || source.strip_prefix(origin).is_some_and(|rest| rest.starts_with('/'))
}

fn object_path(object: &windows::core::IUnknown) -> Option<String> {
    unsafe {
        if let Ok(handle) = object.cast::<ICoreWebView2FileSystemHandle>() {
            let mut kind = COREWEBVIEW2_FILE_SYSTEM_HANDLE_KIND::default();
            if handle.Kind(&mut kind).is_ok() && kind != COREWEBVIEW2_FILE_SYSTEM_HANDLE_KIND_DIRECTORY {
                return None;
            }
            let mut path = PWSTR::null();
            if handle.Path(&mut path).is_ok() && !path.is_null() {
                return Some(take_pwstr(path));
            }
        }
        if let Ok(file) = object.cast::<ICoreWebView2File>() {
            let mut path = PWSTR::null();
            if file.Path(&mut path).is_ok() && !path.is_null() {
                return Some(take_pwstr(path));
            }
        }
    }
    None
}

pub fn install(window: &tauri::WebviewWindow, origin: String) {
    let _ = window.with_webview(move |native| {
        let Ok(core) = (unsafe { native.controller().CoreWebView2() }) else {
            return;
        };
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |sender, args| {
            let (Some(sender), Some(args)) = (sender, args) else { return Ok(()) };
            let mut text = PWSTR::null();
            // Non-string messages (Tauri IPC etc.) are not ours.
            if unsafe { args.TryGetWebMessageAsString(&mut text) }.is_err() || text.is_null() {
                return Ok(());
            }
            let text = take_pwstr(text);
            let Ok(message) = serde_json::from_str::<serde_json::Value>(&text) else { return Ok(()) };
            if message.get("type").and_then(|value| value.as_str()) != Some(MESSAGE_TYPE) {
                return Ok(());
            }
            let Some(id) = message.get("id").and_then(|value| value.as_str()).map(str::to_owned) else {
                return Ok(());
            };
            let mut source = PWSTR::null();
            let source = if unsafe { args.Source(&mut source) }.is_ok() && !source.is_null() {
                take_pwstr(source)
            } else {
                String::new()
            };
            if !same_origin(&source, &origin) {
                return Ok(());
            }
            let mut paths: Vec<String> = Vec::new();
            if let Ok(args2) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>() {
                if let Ok(objects) = unsafe { args2.AdditionalObjects() } {
                    let mut count = 0u32;
                    let _ = unsafe { objects.Count(&mut count) };
                    for index in 0..count.min(MAX_OBJECTS) {
                        let Ok(object) = (unsafe { objects.GetValueAtIndex(index) }) else { continue };
                        let Some(path) = object_path(&object) else { continue };
                        if !std::path::Path::new(&path).is_dir() {
                            continue;
                        }
                        let key = path.trim_end_matches(['\\', '/']).to_lowercase();
                        if !paths.iter().any(|known| known.trim_end_matches(['\\', '/']).to_lowercase() == key) {
                            paths.push(path);
                        }
                    }
                }
            }
            let reply = serde_json::json!({ "type": MESSAGE_TYPE, "id": id, "paths": paths }).to_string();
            let reply: Vec<u16> = reply.encode_utf16().chain(std::iter::once(0)).collect();
            let _ = unsafe { sender.PostWebMessageAsJson(windows::core::PCWSTR::from_raw(reply.as_ptr())) };
            Ok(())
        }));
        let mut token: i64 = 0;
        let _ = unsafe { core.add_WebMessageReceived(&handler, &mut token) };
    });
}

#[cfg(test)]
mod tests {
    use super::same_origin;

    #[test]
    fn only_the_workbench_origin_is_answered() {
        assert!(same_origin("http://127.0.0.1:53062/#/p/x", "http://127.0.0.1:53062"));
        assert!(same_origin("http://127.0.0.1:53062", "http://127.0.0.1:53062/"));
        assert!(!same_origin("http://127.0.0.1:530620/", "http://127.0.0.1:53062"));
        assert!(!same_origin("https://example.com/", "http://127.0.0.1:53062"));
    }
}
