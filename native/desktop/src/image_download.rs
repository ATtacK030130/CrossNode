//! Observe image downloads in the main WebView without changing the save destination,
//! handling the request, or exposing any filename, URL or bytes to the page.
use webview2_com::{
    DownloadStartingEventHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_DOWNLOAD_STATE, COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED,
        COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS, ICoreWebView2_4,
    },
    StateChangedEventHandler, take_pwstr,
};
use windows::core::{Interface, PWSTR};

pub fn install(window: &tauri::WebviewWindow) {
    let main = window.clone();
    let _ = window.with_webview(move |native| unsafe {
        let Ok(core) = native
            .controller()
            .CoreWebView2()
            .and_then(|c| c.cast::<ICoreWebView2_4>())
        else {
            return;
        };
        let started = DownloadStartingEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let operation = args.DownloadOperation()?;
            let mut mime = PWSTR::null();
            operation.MimeType(&mut mime)?;
            if !take_pwstr(mime).to_ascii_lowercase().starts_with("image/") {
                return Ok(());
            }
            let view = main.clone();
            let changed = StateChangedEventHandler::create(Box::new(move |download, _| {
                let Some(download) = download else {
                    return Ok(());
                };
                let mut state = COREWEBVIEW2_DOWNLOAD_STATE::default();
                download.State(&mut state)?;
                if state != COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
                    let _ = view.eval(if state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED {
                        "window.dispatchEvent(new Event('crossnode:image-saved'))"
                    } else {
                        "window.dispatchEvent(new Event('crossnode:image-interrupted'))"
                    });
                }
                Ok(())
            }));
            operation.add_StateChanged(&changed, &mut 0)?;
            Ok(())
        }));
        let _ = core.add_DownloadStarting(&started, &mut 0);
    });
}
