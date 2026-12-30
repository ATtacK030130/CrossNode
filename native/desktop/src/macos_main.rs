//! WKWebView and WebKitGTK own only the local Owner UI. Task websites use the
//! Host's Chromium stream, never the Windows WebView2 bridge.
use std::{
    fs,
    io::{BufReader, Write},
    os::unix::process::CommandExt,
    path::PathBuf,
    process::{Command, Stdio},
    sync::{Arc, Mutex, OnceLock, atomic::{AtomicBool, Ordering}},
    time::{Duration, Instant},
};
use serde_json::{Value, json};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use crate::{macos_host::{HostProcess, read_frame}, window_state};
#[cfg(target_os = "macos")]
use crate::macos_platform as platform;
#[cfg(target_os = "linux")]
use crate::linux_platform as platform;

// PageLoadFinished can precede React's preference-restoring passive effect.
// Drive the real preference/bridge and reconcile late startup writes only in
// this isolated smoke document; each next theme disconnects the old observer.
#[cfg(target_os = "macos")]
const SMOKE_THEME_SCRIPT: &str = r#"
(() => {
    const mode = '__CROSSNODE_SMOKE_THEME__';
    window.__crossnodeThemeSmoke?.disconnect();
    const apply = () => {
        const saved = JSON.stringify(mode);
        localStorage.setItem('crossnode.theme', saved);
        window.dispatchEvent(new StorageEvent('storage', {
            key: 'crossnode.theme', newValue: saved, storageArea: localStorage,
        }));
        document.documentElement.dataset.theme = mode;
        void window.crossnodeDesktop.setTheme(mode).catch(() => {});
    };
    const observer = new MutationObserver(() => {
        if (document.documentElement.dataset.theme !== mode) apply();
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    window.__crossnodeThemeSmoke = observer;
    apply();
})();
"#;

struct OwnerOrigin(String);
fn owner(webview: &tauri::Webview, expected: &str) -> Result<(), Value> {
    if webview.label() != "main" || webview.window().label() != "main"
        || webview.url().ok().is_none_or(|url| url.origin().ascii_serialization() != expected) {
        return Err(json!({"code":"SCOPE_DENIED","message":"Only the Owner interface can inspect desktop updates."}));
    }
    Ok(())
}
#[tauri::command]
async fn macos_notify(
    webview: tauri::Webview,
    origin: tauri::State<'_, OwnerOrigin>,
    title: String,
    body: String,
) -> Result<&'static str, Value> {
    owner(&webview, &origin.inner().0)?;
    #[cfg(target_os = "macos")]
    {
        crate::macos_notifications::deliver_notification(&title, &body).await
            .map(crate::macos_notifications::Delivery::as_str)
            .map_err(|message| json!({"code":"NOTIFICATION_UNAVAILABLE","message":message}))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (title, body);
        Err(json!({"code":"UNSUPPORTED_PLATFORM","message":"macOS native notifications are only available on macOS."}))
    }
}
#[tauri::command]
fn update_status(webview: tauri::Webview, origin: tauri::State<OwnerOrigin>) -> Result<Value, Value> {
    owner(&webview, &origin.inner().0)?;
    Ok(json!({"phase":"disabled","configured":false,"reason":"UNSUPPORTED_PLATFORM",
        "current_version":env!("CARGO_PKG_VERSION"),"downloaded_bytes":0,"last_check_attempt_at":null}))
}
fn unsupported(webview: &tauri::Webview, origin: &OwnerOrigin) -> Result<Value, Value> {
    owner(webview, &origin.0)?;
    Err(json!({"code":"UPDATE_UNSUPPORTED_PLATFORM","message":"Signed in-app updates are not configured for this build."}))
}
#[tauri::command]
fn update_check(webview: tauri::Webview, origin: tauri::State<OwnerOrigin>) -> Result<Value, Value> { unsupported(&webview, &origin) }
#[tauri::command]
fn update_download(webview: tauri::Webview, origin: tauri::State<OwnerOrigin>) -> Result<Value, Value> { unsupported(&webview, &origin) }
#[tauri::command]
fn update_install(webview: tauri::Webview, origin: tauri::State<OwnerOrigin>) -> Result<Value, Value> { unsupported(&webview, &origin) }
#[tauri::command]
fn update_cancel(webview: tauri::Webview, origin: tauri::State<OwnerOrigin>) -> Result<Value, Value> { unsupported(&webview, &origin) }
#[tauri::command]
fn update_restart(webview: tauri::Webview, origin: tauri::State<OwnerOrigin>) -> Result<Value, Value> { unsupported(&webview, &origin) }
#[tauri::command]
fn update_reveal_checkpoint(webview: tauri::Webview, origin: tauri::State<OwnerOrigin>, _checkpoint_id: String) -> Result<Value, Value> { unsupported(&webview, &origin) }
#[tauri::command]
fn update_list_orphans(webview: tauri::Webview, origin: tauri::State<OwnerOrigin>) -> Result<Value, Value> {
    owner(&webview, &origin.inner().0)?;
    Ok(json!([]))
}

struct Shell {
    host: Arc<HostProcess>,
    closing: AtomicBool,
    preference: PathBuf,
    control: PathBuf,
    normal: Mutex<Option<window_state::SavedSize>>,
    last_maximized: AtomicBool,
    smoke: bool,
}
impl Shell {
    fn shutdown(self: &Arc<Self>, handle: tauri::AppHandle) {
        if self.closing.swap(true, Ordering::AcqRel) { return; }
        if !self.smoke { crate::closing_handoff::mark_closing(&self.control); }
        if let Some(window) = handle.get_webview_window("main") {
            let _ = window.eval("window.__crossnodeClosing=true;window.dispatchEvent(new Event('crossnode:closing'));");
            let _ = window.hide();
        }
        let state = self.clone();
        std::thread::spawn(move || {
            if !state.smoke {
                if let Some(size) = *state.normal.lock().unwrap() {
                    let _ = window_state::save(&state.preference, window_state::SavedSize {
                        maximized: state.last_maximized.load(Ordering::Acquire), ..size
                    });
                }
            }
            let code = state.host.stop();
            if !state.smoke { crate::closing_handoff::clear_closing(&state.control); }
            handle.exit(code);
        });
    }
}

pub fn main() {
    if let Err(error) = run() {
        eprintln!("Crossnode desktop failed: {error}");
        std::process::exit(1);
    }
}
fn run() -> Result<(), Box<dyn std::error::Error>> {
    let launch_started = Instant::now();
    let packaged = option_env!("CROSSNODE_PACKAGED") == Some("1");
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let source_root = manifest.parent().and_then(|parent| parent.parent()).ok_or("Invalid source root")?.to_path_buf();
    #[cfg(target_os = "macos")]
    let root = if packaged { platform::installed_runtime(&std::env::current_exe()?)? } else { source_root.clone() };
    #[cfg(target_os = "linux")]
    let root = platform::resolve_runtime_root(&std::env::current_exe()?, packaged,
        std::env::var_os("CROSSNODE_ROOT").as_deref(), &source_root)?;
    let home = PathBuf::from(std::env::var_os("HOME").ok_or("HOME is unavailable")?);
    if !home.is_absolute() { return Err("HOME must be absolute".into()); }
    #[cfg(target_os = "macos")]
    let (data_root, node) = if packaged {
        (platform::application_data(&home).join("installed/stable"), root.join("node"))
    } else {
        (root.join(".crossnode"), PathBuf::from(env!("CROSSNODE_NODE")))
    };
    #[cfg(target_os = "linux")]
    let (packaged, data_root, node) = platform::launch_paths(&root, &home, packaged)?;
    let args: Vec<_> = std::env::args_os().collect();
    let smoke = args.iter().any(|arg| arg == "--smoke");
    let explicit_config = args.iter().position(|arg| arg == "--config")
        .map(|index| args.get(index + 1).map(PathBuf::from).ok_or("--config requires a path")).transpose()?;
    if explicit_config.as_ref().is_some_and(|path| !path.is_absolute()) { return Err("Configuration path must be absolute".into()); }
    if smoke && explicit_config.is_none() { return Err("Desktop smoke requires an isolated fixture config".into()); }
    if crate::protected::is_protected() {
        crate::protected::check_beta_expiry()?;
    }
    let mut host_entry = if crate::protected::is_protected() {
        root.join("dist/native/cn-boot.cjs")
    } else {
        root.join("dist/native/workbench-host.mjs")
    };
    if let Some(index) = args.iter().position(|arg| arg == "--host-entry") {
        if crate::protected::is_protected() {
            return Err("Staged Host override is disabled in protected builds".into());
        }
        if !smoke || explicit_config.is_none() { return Err("A staged Host requires a smoke test and isolated fixture config".into()); }
        let requested = PathBuf::from(args.get(index + 1).ok_or("--host-entry requires a path")?);
        if !requested.is_absolute() { return Err("Staged Host entry must be absolute".into()); }
        let requested = requested.canonicalize()?;
        let allowed = source_root.join(".crossnode").canonicalize()?;
        if !requested.starts_with(allowed) || requested.extension().is_none_or(|extension| extension != "mjs") {
            return Err("Staged Host entry must be a .crossnode JavaScript bundle".into());
        }
        host_entry = requested;
    }
    let control = platform::control_root(&data_root, packaged);
    use std::os::unix::fs::DirBuilderExt;
    fs::DirBuilder::new().recursive(true).mode(0o700).create(&control)?;
    if packaged && control.join(".installing").exists() { return Err("The installation needs repair before opening existing application data".into()); }
    let wait_closing_started = Instant::now();
    if !smoke { crate::closing_handoff::wait_if_closing(&control); }
    let wait_closing_ms = wait_closing_started.elapsed().as_millis() as u64;
    let log = control.join("desktop-host.log");
    let mut command = Command::new(node);
    let _boot_handoff = if crate::protected::is_protected() {
        let handoff = crate::protected::start_host_handoff(&root)?;
        command
            .arg("--no-flush-bytecode")
            .env("CROSSNODE_BOOT_PORT", handoff.port.to_string())
            .env("CROSSNODE_BOOT_NONCE", &handoff.nonce_hex)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("NODE_INSPECT_RESUME_ON_START")
            .env_remove("V8_FLAGS");
        Some(handoff)
    } else {
        None
    };
    command.arg(&host_entry).arg("--desktop").current_dir(&root).process_group(0)
        .env_remove("CROSSNODE_NATIVE_BROWSER")
        .env("PATH", platform::command_path(&root, &home, std::env::var_os("PATH").as_deref()))
        .stdin(Stdio::piped()).stdout(Stdio::piped())
        .stderr(fs::OpenOptions::new().create(true).append(true).open(&log)?);
    if !smoke && !crate::protected::is_protected() && std::env::var_os("NODE_COMPILE_CACHE").is_none() {
        command.env("NODE_COMPILE_CACHE", control.join("v8-compile-cache"));
    }
    if packaged {
        command.env("CROSSNODE_PACKAGED", "1").env("CROSSNODE_INSTALLED_DATA", &data_root)
            .env_remove("NODE_OPTIONS").env_remove("NODE_PATH")
            .env_remove("NODE_INSPECT_RESUME_ON_START").env_remove("V8_FLAGS");
    }
    if let Some(config) = &explicit_config { command.arg("--config").arg(config); }
    let mut child = command.spawn()?;
    let host_spawn_ms = launch_started.elapsed().as_millis() as u64;
    let stdout = child.stdout.take().ok_or("Missing child output")?;
    let host = Arc::new(HostProcess::new(child, log));
    let mut output = BufReader::new(stdout);
    // Use a bounded bootstrap reader and deadline before the event loop exists.
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let first = read_frame(&mut output).and_then(|frame| frame.ok_or_else(|| std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "Host exited before startup")));
        let host_ready_ms = launch_started.elapsed().as_millis() as u64;
        let _ = tx.send((first, output, host_ready_ms));
    });
    let setup_host = host.clone();
    let smoke_file = control.join("desktop-smoke.json");
    let setup_control = control.clone();
    let exit_control = control;
    let shared: Arc<Mutex<Option<Arc<Shell>>>> = Arc::new(Mutex::new(None));
    let setup_shared = shared.clone();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![update_status,update_check,update_download,update_install,update_cancel,update_restart,update_reveal_checkpoint,update_list_orphans,macos_notify])
        .setup(move |app| {
            // Standard Edit menu provides Cocoa Cmd-C/V/A, undo and redo inside
            // WKWebView. Its Quit item takes the same coordinated exit path.
            #[cfg(target_os = "macos")]
            app.set_menu(tauri::menu::Menu::default(app.handle())?)?;
            let preference = explicit_config.as_ref().and_then(|file| file.parent())
                .map(|directory| directory.join("desktop-window-state.json"))
                .unwrap_or_else(|| setup_control.join("desktop-window-state.json"));
            let saved = if smoke { None } else { window_state::load(&preference) };
            let shell = Arc::new(Shell { host: setup_host.clone(), closing: AtomicBool::new(false),
                preference, control: setup_control, normal: Mutex::new(saved),
                last_maximized: AtomicBool::new(saved.is_some_and(|size| size.maximized)), smoke });
            *setup_shared.lock().unwrap() = Some(shell.clone());
            let load_once = AtomicBool::new(false);
            let stop_after_load = shell.clone();
            let load_report = smoke_file.clone();
            let allowed_origin: Arc<OnceLock<String>> = Arc::new(OnceLock::new());
            let nav_origin = allowed_origin.clone();
            let load_origin = allowed_origin.clone();
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External("about:blank".parse()?))
                .title(if packaged { "Crossnode" } else { "Crossnode · 开发工作台" })
                .inner_size(1360.0, 780.0).min_inner_size(780.0, 640.0).visible(false)
                .incognito(smoke)
                .disable_drag_drop_handler()
                .initialization_script(include_str!("../theme-bridge.js"))
                .initialization_script(include_str!("../update-bridge.js"))
                .initialization_script(if crate::protected::is_protected() {
                    include_str!("../protected-bridge.js")
                } else {
                    ""
                })
                // Only WKWebView refuses a clicked external link before on_new_window sees it.
                .initialization_script(if cfg!(target_os = "macos") {
                    include_str!("../external-link-bridge.js")
                } else {
                    ""
                })
                .on_new_window(crate::external_links::new_window_shared(allowed_origin.clone()))
                .on_navigation(move |url| match nav_origin.get() {
                    Some(origin) => url.origin().ascii_serialization() == *origin,
                    None => url.as_str() == "about:blank",
                })
                .on_page_load(move |webview, payload| {
                    if smoke
                        && load_origin.get().is_some_and(|origin| payload.url().origin().ascii_serialization() == *origin)
                        && payload.url().path() == "/"
                        && matches!(payload.event(), tauri::webview::PageLoadEvent::Finished)
                        && !load_once.swap(true, Ordering::AcqRel) {
                        let handle = webview.app_handle().clone();
                        let shell = stop_after_load.clone();
                        let evidence = load_report.clone();
                        std::thread::spawn(move || {
                            #[cfg(target_os = "macos")]
                            let (report, passed) = {
                            let mut verified = Vec::new();
                            if let Some(window) = handle.get_webview_window("main") {
                                for (mode, theme) in [("dark", tauri::Theme::Dark), ("light", tauri::Theme::Light)] {
                                    let _ = window.eval(SMOKE_THEME_SCRIPT.replace("__CROSSNODE_SMOKE_THEME__", mode));
                                    let start = Instant::now();
                                    while start.elapsed() < Duration::from_secs(5) {
                                        if window.theme().ok() == Some(theme) { verified.push(mode); break; }
                                        std::thread::sleep(Duration::from_millis(50));
                                    }
                                }
                            }
                            let report = json!({"platform":"darwin","native_window_created":true,"webview_page_loaded":true,
                                "native_theme_dark_verified":verified.contains(&"dark"),"native_theme_light_verified":verified.contains(&"light"),
                                "browser_presentation":"stream","native_browser_bridge":false,"interactive_acceptance":false});
                            (report, verified == vec!["dark", "light"])
                            };
                            #[cfg(target_os = "linux")]
                            let (report, passed) = (json!({"platform":"linux","native_window_created":true,"webview_page_loaded":true,
                                "browser_presentation":"stream","native_browser_bridge":false,"interactive_acceptance":false}), true);
                            let saved = fs::write(evidence, report.to_string()).is_ok();
                            // Failed theme observations fail the smoke, even when
                            // Host cleanup succeeds. No real-user fixture is used.
                            shell.closing.store(true, Ordering::Release);
                            let code = shell.host.stop();
                            handle.exit(if saved && passed { code } else { 1 });
                        });
                    }
                }).build()?;
            let webview_built_ms = launch_started.elapsed().as_millis() as u64;
            let monitor = app.primary_monitor().ok().flatten();
            window_state::place(&window, monitor.as_ref(), saved)?;
            *shell.normal.lock().unwrap() = window_state::capture(&window, false).ok().or(saved);
            let host_wait_started = Instant::now();
            let (first, mut output, host_ready_ms) = match rx.recv_timeout(Duration::from_secs(60)) {
                Ok(ready) => ready,
                Err(_) => {
                    setup_host.stop();
                    return Err("Host startup timed out; inspect desktop-host.log".into());
                }
            };
            let host_wait_ms = host_wait_started.elapsed().as_millis() as u64;
            let first = match first {
                Ok(frame) => frame,
                Err(error) => { setup_host.stop(); return Err(error.into()); }
            };
            let value: Value = serde_json::from_slice(&first)?;
            let launch: tauri::Url = value["desktop_launch"].as_str().ok_or("Host did not return an Owner launch URL")?.parse()?;
            if launch.scheme() != "http" || launch.host_str() != Some("127.0.0.1") { setup_host.stop(); return Err("Invalid local Owner origin".into()); }
            let origin = launch.origin().ascii_serialization();
            app.manage(OwnerOrigin(origin.clone()));
            app.add_capability(tauri::ipc::CapabilityBuilder::new(if cfg!(target_os = "linux") { "linux-owner" } else { "macos-owner" })
                .local(false).webview("main").remote(format!("{origin}/*"))
                .permission("core:window:allow-set-theme")
                .permission("core:window:allow-set-title")
                .permission("core:window:allow-request-user-attention")
                .permission("core:event:allow-listen").permission("core:event:allow-unlisten")
                .permission("notification:default")
                .permission("allow-macos-notify")
                .permission("allow-update-status").permission("allow-update-check")
                .permission("allow-update-download").permission("allow-update-install")
                .permission("allow-update-cancel").permission("allow-update-restart"))?;
            let _ = allowed_origin.set(origin);
            window.navigate(launch)?;
            let event_shell = shell.clone();
            let handle = app.handle().clone();
            window.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(true)) {
                    if let Some(window) = handle.get_webview_window("main") {
                        if let Ok(value) = window.is_maximized() { event_shell.last_maximized.store(value, Ordering::Release); }
                        if let Ok(size) = window_state::capture(&window, false) { *event_shell.normal.lock().unwrap() = Some(size); }
                    }
                }
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    event_shell.shutdown(handle.clone());
                }
            });
            if !smoke {
                #[cfg(target_os = "macos")]
                crate::macos_notifications::install_notification_delegate(
                    app.handle().clone(), shell.control.join("desktop-host.log"));
                window.show()?;
                if saved.is_some_and(|size| size.maximized) { window.maximize()?; }
                window.set_focus()?;
                let window_shown_ms = launch_started.elapsed().as_millis() as u64;
                let diag_log = shell.control.join("desktop-host.log");
                std::thread::spawn(move || {
                    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(diag_log) {
                        let _ = writeln!(file, "{}", json!({
                            "lifecycle": "desktop_startup",
                            "wait_closing_ms": wait_closing_ms,
                            "host_spawn_ms": host_spawn_ms,
                            "webview_built_ms": webview_built_ms,
                            "host_ready_ms": host_ready_ms,
                            "host_wait_ms": host_wait_ms,
                            "window_shown_ms": window_shown_ms,
                        }));
                    }
                });
            }
            // Always consume private Host frames. Task output goes through the
            // authenticated Owner API, not a new native command surface.
            let handle = app.handle().clone();
            let stream_shell = shell.clone();
            std::thread::spawn(move || {
                while matches!(read_frame(&mut output), Ok(Some(_))) {}
                if !stream_shell.closing.swap(true, Ordering::AcqRel) {
                    let code = stream_shell.host.stop();
                    handle.exit(if code == 0 { 1 } else { code });
                }
            });
            Ok(())
        }).build(tauri::generate_context!())?;
    app.run(move |handle, event| match event {
        tauri::RunEvent::ExitRequested { api, .. } => {
            if let Some(shell) = shared.lock().unwrap().as_ref() {
                if !shell.closing.load(Ordering::Acquire) { api.prevent_exit(); shell.shutdown(handle.clone()); }
            }
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => {
            let is_closing = shared.lock().unwrap().as_ref().is_some_and(|shell| shell.closing.load(Ordering::Acquire));
            if !is_closing {
                if let Some(window) = handle.get_webview_window("main") { let _ = window.show(); let _ = window.set_focus(); }
            }
        }
        tauri::RunEvent::Exit => { host.stop(); if !smoke { crate::closing_handoff::clear_closing(&exit_control); } }
        _ => {}
    });
    Ok(())
}
