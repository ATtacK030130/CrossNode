#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
#[cfg(windows)]
use std::{
    ffi::OsString,
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
#[cfg(windows)]
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
#[cfg(windows)]
mod browser_dock;
#[cfg(windows)]
mod native_browser;
#[cfg(windows)]
mod native_browser_pipe;
#[cfg(windows)]
mod updater;
#[cfg(windows)]
mod win_frame;
#[cfg(windows)]
mod folder_drop;
#[cfg(windows)]
mod image_download;
mod closing_handoff;
mod single_instance;
#[cfg(windows)]
mod startup;
#[cfg(windows)]
mod startup_look;
#[cfg(windows)]
mod splash;
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
mod external_links;
mod protected;
mod window_state;
#[cfg(target_os = "macos")]
mod macos_notifications;
#[cfg(any(target_os = "macos", target_os = "linux", test))]
mod macos_host;
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[path = "macos_main.rs"]
mod posix_main;
#[cfg(any(target_os = "macos", test))]
mod macos_platform;
#[cfg(any(target_os = "linux", test))]
mod linux_platform;

/// Bootstrap files live beside installed storage, never inside an uninitialized
/// storage root whose existence is meaningful to the Host adoption protocol.
#[cfg(windows)]
fn desktop_control_root(data_root: &std::path::Path, packaged: bool) -> PathBuf {
    if !packaged {
        return data_root.to_path_buf();
    }
    let mut sibling = data_root.as_os_str().to_os_string();
    sibling.push(".control");
    PathBuf::from(sibling)
}

#[cfg(windows)]
fn desktop_owner_webview_dir(
    control_root: &std::path::Path,
    explicit_config: Option<&std::path::Path>,
    isolated_test: bool,
) -> Result<PathBuf, &'static str> {
    if isolated_test {
        Ok(control_root
            .join(format!(
                "native-browser-test-{}",
                uuid::Uuid::new_v4().simple()
            ))
            .join("owner-webview"))
    } else if let Some(config) = explicit_config {
        Ok(config
            .parent()
            .ok_or("Invalid configuration directory")?
            .join("owner-webview"))
    } else {
        Ok(control_root.join("webview"))
    }
}

#[cfg(windows)]
fn should_show_startup_dialog(args: &[OsString], packaged: bool, no_dialog: bool) -> bool {
    if no_dialog || args.iter().any(|a| a == "--smoke" || a == "--native-browser-test") {
        return false;
    }
    packaged || !args.iter().any(|a| a == "--config")
}

#[cfg(windows)]
fn format_startup_error_for_display(raw: &str) -> String {
    raw.trim()
        .strip_prefix("error encountered during setup hook: ")
        .unwrap_or(raw.trim())
        .to_string()
}

#[cfg(windows)]
fn format_startup_dialog_message(error: &str, log: Option<&std::path::Path>) -> String {
    let clean = format_startup_error_for_display(error);
    let mut body = format!("Crossnode 无法启动：{clean}");
    if let Some(log_path) = log {
        let display = log_path.display().to_string();
        if !body.contains(&display) {
            body.push_str(&format!("\n\n日志文件：{display}"));
        }
    }
    body
}

#[cfg(windows)]
fn parse_host_launch_line(line: &str, log_hint: &str) -> Result<tauri::Url, String> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return Err(format!("Host exited before startup; inspect {log_hint}"));
    }
    let value: serde_json::Value = serde_json::from_str(trimmed)
        .map_err(|e| format!("Host returned invalid startup output ({e}); inspect {log_hint}"))?;
    let launch: tauri::Url = tauri::Url::parse(
        value["desktop_launch"]
            .as_str()
            .ok_or_else(|| format!("Host did not start; inspect {log_hint}"))?,
    )
    .map_err(|e| format!("Host returned invalid launch URL ({e}); inspect {log_hint}"))?;
    if launch.scheme() != "http" || launch.host_str() != Some("127.0.0.1") {
        return Err("Invalid local control origin".into());
    }
    Ok(launch)
}

#[cfg(windows)]
fn sanitize_error_line(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || (trimmed.starts_with('{') && trimmed.ends_with('}'))
        || trimmed.chars().all(|c| c == '^' || c == ' ')
        || trimmed.starts_with("Node.js v")
        || trimmed.starts_with("at ")
    {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("token")
        || lower.contains("cookie")
        || lower.contains("password")
        || lower.contains("desktop_launch")
        || lower.contains("authorization")
    {
        return None;
    }
    let normalized: String = trimmed
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let max_chars = 240;
    if normalized.chars().count() > max_chars {
        let mut out: String = normalized.chars().take(max_chars).collect();
        out.push('…');
        Some(out)
    } else {
        Some(normalized)
    }
}

#[cfg(windows)]
fn extract_host_error_summary(log: &std::path::Path, start_offset: u64) -> Option<String> {
    let mut file = std::fs::File::open(log).ok()?;
    let len = file.metadata().ok()?.len();
    if len <= start_offset {
        return None;
    }
    let available = len - start_offset;
    let max_read: u64 = 16 * 1024;
    let read_start = if available > max_read {
        len - max_read
    } else {
        start_offset
    };
    file.seek(SeekFrom::Start(read_start)).ok()?;
    let mut buf = Vec::with_capacity((len - read_start) as usize);
    file.take(max_read).read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf);
    if text.contains("Cannot acquire the exclusive Windows state handle")
        || text.contains("State directory is locked")
    {
        return Some(
            "已有另一个 Crossnode 实例正在运行（状态目录被锁定），请先切换回现有窗口或完全关闭后重试。"
                .to_string(),
        );
    }
    let mut fallback: Option<String> = None;
    for raw in text.lines() {
        let Some(clean) = sanitize_error_line(raw) else {
            continue;
        };
        let unindented = !raw.starts_with(' ') && !raw.starts_with('\t');
        let is_error_header = unindented
            && (clean.starts_with("Error:")
                || clean.starts_with("Error [")
                || clean.starts_with("CrossnodeError:")
                || clean.starts_with("CrossnodeError [")
                || clean.starts_with("ERR_")
                || clean
                    .split_once(": ")
                    .is_some_and(|(head, _)| head.ends_with("Error") && !head.contains(' ')));
        if is_error_header {
            return Some(clean);
        }
        if raw.len() <= 400
            && !clean.starts_with("file:///")
            && !clean.starts_with("node:")
            && !clean.ends_with('{')
            && clean != "}"
        {
            fallback = Some(clean);
        }
    }
    fallback
}

#[cfg(windows)]
fn append_startup_failure_log(log: &std::path::Path, error: &str) {
    if let Some(parent) = log.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log)
    {
        let _ = writeln!(
            file,
            "{}",
            serde_json::json!({
                "lifecycle": "desktop_startup_failed",
                "error": error,
            })
        );
    }
}

#[cfg(windows)]
fn window_geometry(
    window: &tauri::WebviewWindow,
) -> Result<serde_json::Value, Box<dyn std::error::Error>> {
    let position = window.outer_position()?;
    let size = window.outer_size()?;
    let monitor = window
        .current_monitor()?
        .ok_or("Window has no current monitor")?;
    let work = monitor.work_area();
    let dx = (i64::from(position.x) * 2 + i64::from(size.width)
        - (i64::from(work.position.x) * 2 + i64::from(work.size.width)))
    .abs();
    let dy = (i64::from(position.y) * 2 + i64::from(size.height)
        - (i64::from(work.position.y) * 2 + i64::from(work.size.height)))
    .abs();
    Ok(serde_json::json!({
        "position": {"x":position.x,"y":position.y},
        "size": {"width":size.width,"height":size.height},
        "work_area": {"x":work.position.x,"y":work.position.y,"width":work.size.width,"height":work.size.height},
        "scale_factor":window.scale_factor()?,
        "centered":dx<=2 && dy<=2,
        "within_work_area":position.x>=work.position.x && position.y>=work.position.y
            && i64::from(position.x)+i64::from(size.width)<=i64::from(work.position.x)+i64::from(work.size.width)
            && i64::from(position.y)+i64::from(size.height)<=i64::from(work.position.y)+i64::from(work.size.height)
    }))
}
#[cfg(windows)]
struct HostProcess {
    child: Mutex<Option<Child>>,
    input: updater::HostInput,
    result: Mutex<Option<i32>>,
    log: PathBuf,
}
#[cfg(windows)]
impl HostProcess {
    fn exited(&self) -> bool {
        let mut child = self.child.lock().unwrap();
        child
            .as_mut()
            .is_none_or(|c| c.try_wait().ok().flatten().is_some())
    }
    fn stop_for_update(&self) -> Result<(), String> {
        self.stop_for_update_with_timeout(Duration::from_secs(60))
    }
    fn stop_for_update_with_timeout(&self, timeout: Duration) -> Result<(), String> {
        let mut owned = self.child.lock().unwrap();
        let child = owned.as_mut().ok_or("UPDATE_HOST_MISSING")?;
        self.input.shutdown();
        let start = Instant::now();
        while start.elapsed() < timeout {
            if let Some(status) = child.try_wait().map_err(|_| "UPDATE_HOST_WAIT_FAILED")? {
                let code = status.code().unwrap_or(1);
                *self.result.lock().unwrap() = Some(code);
                owned.take();
                return if code == 0 {
                    Ok(())
                } else {
                    Err("UPDATE_HOST_EXIT_FAILED".into())
                };
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Err("UPDATE_HOST_EXIT_TIMEOUT".into())
    }
    fn stop(&self) -> i32 {
        // Keep the lock until the owned child has actually stopped. Repeated
        // close/exit callbacks must never report success while cleanup runs.
        let mut owned = self.child.lock().unwrap();
        if let Some(mut child) = owned.take() {
            self.input.shutdown();
            let start = Instant::now();
            // Closing now also releases application-bound bridges before the Host exits.
            while start.elapsed() < Duration::from_secs(20) {
                if let Ok(Some(status)) = child.try_wait() {
                    let code = status.code().unwrap_or(1);
                    *self.result.lock().unwrap() = Some(code);
                    return code;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            if let Ok(mut log) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.log)
            {
                let _ = writeln!(
                    log,
                    "Desktop shutdown exceeded 20 seconds; forcing the owned Host to stop. Cleanup may be incomplete."
                );
            }
            let _ = child.kill();
            let _ = child.wait();
            *self.result.lock().unwrap() = Some(1);
        }
        self.result.lock().unwrap().unwrap_or(0)
    }
}
#[cfg(windows)]
impl Drop for HostProcess {
    fn drop(&mut self) {
        self.stop();
    }
}
#[cfg(windows)]
fn main() {
    let mut log_path: Option<PathBuf> = None;
    if let Err(error) = run(&mut log_path) {
        report_startup_failure(&error.to_string(), log_path.as_deref());
        std::process::exit(1);
    }
}

#[cfg(windows)]
fn report_startup_failure(error: &str, log_path: Option<&std::path::Path>) {
    let args: Vec<_> = std::env::args_os().collect();
    let packaged = option_env!("CROSSNODE_PACKAGED") == Some("1");
    let display = format_startup_error_for_display(error);
    eprintln!("Crossnode desktop failed: {display}");
    if let Some(log) = log_path {
        append_startup_failure_log(log, &display);
    }
    let no_dialog = std::env::var_os("CROSSNODE_NO_ERROR_DIALOG")
        .is_some_and(|value| !value.is_empty() && value != "0");
    if should_show_startup_dialog(&args, packaged, no_dialog) {
        let message: Vec<u16> = format_startup_dialog_message(&display, log_path)
            .encode_utf16()
            .chain(Some(0))
            .collect();
        unsafe {
            let _ = windows::Win32::UI::WindowsAndMessaging::MessageBoxW(
                None,
                windows::core::PCWSTR(message.as_ptr()),
                windows::core::w!("Crossnode"),
                windows::Win32::UI::WindowsAndMessaging::MB_OK
                    | windows::Win32::UI::WindowsAndMessaging::MB_ICONERROR,
            );
        }
    }
}

#[cfg(windows)]
type HostLaunch = Result<(tauri::Url, BufReader<std::process::ChildStdout>, u64), String>;

#[cfg(windows)]
fn fail_pending_launch(
    app: tauri::AppHandle, state: Arc<HostProcess>, closing: Arc<AtomicBool>,
    offset: u64, error: String,
) {
    if closing.swap(true, Ordering::AcqRel) { return; }
    if let Some(window) = browser_dock::shell_window(&app, "main") {
        let _ = window.hide();
    }
    std::thread::spawn(move || {
        let message = match extract_host_error_summary(&state.log, offset) {
            Some(summary) => format!("{error}\n{summary}"),
            None => error,
        };
        report_startup_failure(&message, Some(&state.log));
        state.stop();
        app.exit(1);
    });
}
#[cfg(windows)]
fn run(log_path: &mut Option<PathBuf>) -> Result<(), Box<dyn std::error::Error>> {
    let launch_started = Instant::now();
    let args: Vec<_> = std::env::args_os().collect();
    let shortcut_ms = startup::shortcut_offset(&args);
    // Node's entrypoint resolver rejects extended-length \\?\ paths on this runtime.
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let packaged = option_env!("CROSSNODE_PACKAGED") == Some("1");
    let root = if packaged {
        std::env::current_exe()?
            .parent()
            .ok_or("Missing installed root")?
            .join("runtime")
    } else {
        manifest
            .parent()
            .and_then(|p| p.parent())
            .ok_or("Invalid source root")?
            .to_path_buf()
    };
    let data_root = if packaged {
        PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("LOCALAPPDATA missing")?)
            .join("CrossnodeWorkstation/installed/stable")
    } else {
        root.join(".crossnode")
    };
    let smoke = std::env::args().any(|a| a == "--smoke");
    let native_test = std::env::args().any(|a| a == "--native-browser-test");
    let explicit_config = args
        .iter()
        .position(|a| a == "--config")
        .and_then(|i| args.get(i + 1))
        .map(PathBuf::from);
    if protected::is_protected() {
        protected::check_beta_expiry()?;
    }
    let mut host_entry = if protected::is_protected() {
        root.join("dist/native/cn-boot.cjs")
    } else {
        root.join("dist/native/workbench-host.mjs")
    };
    if let Some(i) = args.iter().position(|a| a == "--host-entry") {
        if protected::is_protected() {
            return Err("Staged Host override is disabled in protected builds".into());
        }
        if !(smoke || native_test) || !args.iter().any(|a| a == "--config") {
            return Err(
                "A staged Host requires an isolated desktop test and fixture config".into(),
            );
        }
        let requested = PathBuf::from(args.get(i + 1).ok_or("--host-entry requires a path")?);
        if !requested.is_absolute() {
            return Err("Staged Host entry must be absolute".into());
        }
        let requested = requested.canonicalize()?;
        let allowed = root.join(".crossnode").canonicalize()?;
        if !requested.starts_with(&allowed) || requested.extension().is_none_or(|ext| ext != "mjs")
        {
            return Err("Staged Host entry must be a .crossnode JavaScript bundle".into());
        }
        // Node does not accept the Windows extended-length path prefix.
        host_entry = PathBuf::from(
            requested
                .to_string_lossy()
                .strip_prefix(r"\\?\")
                .unwrap_or(&requested.to_string_lossy())
                .to_string(),
        );
    }
    if native_test && !args.iter().any(|a| a == "--config") {
        return Err("Native browser testing requires an isolated fixture config".into());
    }
    let mut command = Command::new(if packaged {
        root.join("node.exe")
    } else {
        PathBuf::from(env!("CROSSNODE_NODE"))
    });
    if packaged {
        command
            .env("CROSSNODE_PACKAGED", "1")
            .env("CROSSNODE_INSTALLED_DATA", &data_root)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("NODE_INSPECT_RESUME_ON_START")
            .env_remove("V8_FLAGS");
    }
    // Node options must precede the script path. Defer starting the handoff
    // clock until this process actually owns the launch.
    if protected::is_protected() {
        command.arg("--no-flush-bytecode")
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("NODE_INSPECT_RESUME_ON_START")
            .env_remove("V8_FLAGS");
    }
    command
        .arg(host_entry)
        .arg("--desktop")
        // Only this Windows shell owns the private WebView2 transport.
        .env("CROSSNODE_NATIVE_BROWSER", "webview2-v1")
        .current_dir(&root)
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    if let Some(i) = args.iter().position(|a| a == "--config") {
        command
            .arg("--config")
            .arg(args.get(i + 1).ok_or("--config requires a path")?);
    }
    let control_root = desktop_control_root(&data_root, packaged);
    std::fs::create_dir_all(&control_root)?;
    let log = control_root.join("desktop-host.log");
    *log_path = Some(log.clone());
    if packaged && control_root.join(".installing").exists() {
        return Err(
            "安装尚未完成。请重新运行 Crossnode 安装程序完成或修复安装；现有会话数据尚未打开。"
                .into(),
        );
    }
    let wait_closing_started = Instant::now();
    let scope = explicit_config.clone().unwrap_or_else(|| control_root.clone());
    // Set once this process owns the scope, possibly only after the window is up.
    let owner: Arc<OnceLock<single_instance::SingleInstanceGuard>> = Arc::new(OnceLock::new());
    // Only a live closing instance in this scope delays the Host. The window does
    // not wait for it: showing nothing for seconds looks like a failed launch.
    let mut waiting = false;
    let mut waiting_guard = None;
    if !smoke && !native_test {
        match single_instance::acquire_or_activate(&scope) {
            single_instance::AcquireOutcome::Primary(guard) => {
                closing_handoff::discard_stale_marker(&control_root);
                let _ = owner.set(guard);
            }
            single_instance::AcquireOutcome::ActivatedExisting => return Ok(()),
            single_instance::AcquireOutcome::ExistingClosing => {
                waiting = true;
                // Further clicks focus the window that is already waiting.
                match single_instance::acquire_or_activate(&scope.join("relaunch")) {
                    single_instance::AcquireOutcome::ActivatedExisting => return Ok(()),
                    single_instance::AcquireOutcome::Primary(guard) => waiting_guard = Some(guard),
                    _ => (),
                }
            }
            // Where IPC is unavailable, the exclusive Host lock remains authoritative.
            single_instance::AcquireOutcome::LockUnavailable => (),
        }
    }
    // The closing marker still belongs to the previous process while waiting for it.
    let owns_launch = Arc::new(AtomicBool::new(!waiting));
    let wake_app: Arc<OnceLock<tauri::AppHandle>> = Arc::new(OnceLock::new());
    let wake_pending = Arc::new(AtomicBool::new(false));
    let wake = {
        let wake_app = wake_app.clone();
        let wake_pending = wake_pending.clone();
        move || {
            if let Some(handle) = wake_app.get() {
                let h = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    win_frame::restore_and_focus(&h, "main");
                });
            } else {
                wake_pending.store(true, Ordering::Release);
            }
        }
    };
    if let Some(guard) = owner.get().or(waiting_guard.as_ref()) {
        guard.start_listener(wake.clone());
    }
    let setup_owner = owner.clone();
    let exit_owner = owner;
    let setup_owns_launch = owns_launch.clone();
    let wait_closing_ms = Arc::new(AtomicU64::new(wait_closing_started.elapsed().as_millis() as u64));
    if !smoke
        && !native_test
        && !protected::is_protected()
        && std::env::var_os("NODE_COMPILE_CACHE").is_none()
    {
        command.env("NODE_COMPILE_CACHE", control_root.join("v8-compile-cache"));
    }
    let exit_control_root = control_root.clone();
    let log_end = {
        let log = log.clone();
        move || std::fs::metadata(&log).map(|m| m.len()).unwrap_or(0)
    };
    let host_log_offset = Arc::new(AtomicU64::new(log_end()));
    let log_hint = if packaged {
        log.display().to_string()
    } else {
        ".crossnode/desktop-host.log".to_string()
    };
    let host_log_hint = log_hint.clone();
    let (input, pending_input) = updater::HostInput::pending();
    let state = Arc::new(HostProcess {
        child: Mutex::new(None),
        input: input.clone(),
        result: Mutex::new(None),
        log,
    });
    let closing = Arc::new(AtomicBool::new(false));
    let host_spawn_ms = Arc::new(AtomicU64::new(0));
    let (host_tx, host_rx) = std::sync::mpsc::channel();
    // Runs at once on an ordinary launch, or after the previous process is gone.
    let start_host = {
        let state = state.clone();
        let closing = closing.clone();
        let host_log_offset = host_log_offset.clone();
        let host_spawn_ms = host_spawn_ms.clone();
        let log_end = log_end.clone();
        move || -> Result<(), String> {
            // stop() takes the same lock, so a window closed meanwhile either
            // prevents this spawn or finds and stops the child.
            let mut owned = state.child.lock().unwrap();
            if closing.load(Ordering::Acquire) { return Ok(()); }
            host_log_offset.store(log_end(), Ordering::Release);
            command.stderr(
                std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&state.log)
                    .map_err(|e| e.to_string())?,
            );
            if protected::is_protected() {
                // The handoff thread outlives this handle until its own deadline.
                let handoff = protected::start_host_handoff(&root)?;
                command
                    .env("CROSSNODE_BOOT_PORT", handoff.port.to_string())
                    .env("CROSSNODE_BOOT_NONCE", &handoff.nonce_hex);
            }
            let mut child = command.spawn().map_err(|e| e.to_string())?;
            host_spawn_ms.store(launch_started.elapsed().as_millis() as u64, Ordering::Release);
            let stdout = child.stdout.take().ok_or("Missing child stream")?;
            pending_input.connect(child.stdin.take().ok_or("Missing child input")?);
            *owned = Some(child);
            drop(owned);
            std::thread::spawn(move || {
                let outcome = (|| -> HostLaunch {
                    let mut line = String::new();
                    let mut host_output = BufReader::new(stdout);
                    host_output.read_line(&mut line).map_err(|e| e.to_string())?;
                    let host_ready_ms = launch_started.elapsed().as_millis() as u64;
                    let launch = parse_host_launch_line(&line, &host_log_hint)?;
                    Ok((launch, host_output, host_ready_ms))
                })();
                let _ = host_tx.send(outcome);
            });
            Ok(())
        }
    };
    let start_later = if waiting { Some(start_host) } else { start_host()?; None };
    let setup_state = state.clone();
    let smoke_path = control_root.join("desktop-smoke.json");
    let data_directory =
        desktop_owner_webview_dir(&control_root, explicit_config.as_deref(), native_test || smoke)?;
    let timing = startup::Startup::new(
        launch_started, shortcut_ms, smoke || native_test || explicit_config.is_some(), state.log.clone(),
    );
    let startup_id = timing.id.clone();
    let isolated = timing.isolated;
    let app = tauri::Builder::default()
        .manage(timing)
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![startup::startup_phase,startup_look::startup_look,updater::update_status,updater::update_check,updater::update_download,updater::update_install,updater::update_cancel,updater::update_restart,updater::update_reveal_checkpoint,updater::update_list_orphans,browser_dock::set_browser_dock, browser_dock::get_browser_dock, browser_dock::close_browser_viewer, browser_dock::ack_browser_dock_smoke,native_browser::set_browser_view,native_browser::release_browser_view,native_browser::focus_browser_view])
        .setup(move |app| {
        let _ = wake_app.set(app.handle().clone());
        let window_state_file = match &explicit_config {
            Some(config) => config.parent().ok_or("Invalid configuration directory")?.join("desktop-window-state.json"),
            None => app.path().app_local_data_dir()?.join("window-state.json"),
        };
        let saved_size = if smoke || native_test { None } else { window_state::load(&window_state_file) };
        let look_file = window_state_file.with_file_name(
            if explicit_config.is_some() { "desktop-startup-look.json" } else { "startup-look.json" },
        );
        let look = if smoke || native_test { None } else { startup_look::load(&look_file) };
        if !smoke && !native_test { app.manage(startup_look::LookStore::new(look_file, look)); }
        let initial_bg = startup_look::background(window_state::initial_background_color(saved_size), look);
        app.manage(browser_dock::ShellWindows::default());
        let monitor = app.cursor_position().ok()
            .and_then(|point| app.monitor_from_point(point.x, point.y).ok().flatten())
            .or_else(|| app.primary_monitor().ok().flatten());
        // Start initializing the hidden WebView2 controller in parallel with the
        // Node Host boot. Capabilities and Owner navigation stay locked until
        // the Host publishes its authenticated local launch URL.
        let allowed_origin: Arc<OnceLock<String>> = Arc::new(OnceLock::new());
        let nav_origin = allowed_origin.clone();
        let load_origin = allowed_origin.clone();
        let stop_state = setup_state.clone();
        let smoke_started = AtomicBool::new(false);
        let splash_origin = allowed_origin.clone();
        let (painted_tx, painted_rx) = std::sync::mpsc::channel::<()>();
        let page_size = window_state::initial_page_size(monitor.as_ref(), saved_size).unwrap_or((1360.0, 720.0));
        let starting_script = include_str!("../starting.js").replace(
            "__CROSSNODE_START__", &startup_look::splash_parameters(initial_bg == window_state::DARK_BG, look, waiting, page_size),
        );
        let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External("about:blank".parse()?))
            .title(if native_test {"Crossnode · 原生浏览器验收"}else if packaged{"Crossnode"}else{"Crossnode · 开发工作台"}).inner_size(page_size.0, page_size.1).min_inner_size(780.0, 640.0)
            .background_color(initial_bg)
            .data_directory(data_directory.clone()).visible(false)
            .initialization_script(&starting_script)
            .initialization_script(browser_dock::bridge_script("main"))
            // WebView2's native handler otherwise consumes OS file drops before the
            // composer can receive HTML5 DataTransfer files (Explorer, WeChat, etc.).
            .disable_drag_drop_handler()
            .initialization_script("window.__crossnodeCustomChrome = true;")
            .initialization_script(include_str!("../theme-bridge.js"))
            .initialization_script(include_str!("../update-bridge.js"))
            .initialization_script(include_str!("../resize-bridge.js"))
            .initialization_script(if protected::is_protected() {
                include_str!("../protected-bridge.js")
            } else {
                ""
            })
            .on_new_window(external_links::new_window_shared(allowed_origin.clone()))
            .on_navigation(move |url| match nav_origin.get() {
                Some(origin) => external_links::owner_navigation(url, origin),
                None => url.as_str() == "about:blank",
            })
            .on_page_load(move |webview, payload| {
                if smoke
                    && load_origin
                        .get()
                        .is_some_and(|origin| payload.url().origin().ascii_serialization() == *origin)
                    && payload.url().path() == "/"
                    && matches!(payload.event(), tauri::webview::PageLoadEvent::Finished)
                    && !smoke_started.swap(true, Ordering::AcqRel)
                {
                    let handle = webview.app_handle().clone(); let state = stop_state.clone();
                    let evidence = smoke_path.clone();
                    std::thread::spawn(move || {
                        let mut verified = Vec::new();
                        if let Some(window) = browser_dock::shell_window(&handle,"main") {
                            for (mode, theme) in [("dark", tauri::Theme::Dark), ("light", tauri::Theme::Light)] {
                                // The first React commit also applies the saved theme.
                                // Drive the isolated smoke document after that commit.
                                let _ = window.eval(r#"(() => {
                                    const apply = () => {
                                        if (!document.querySelector('#root .app:not(.boot-shell)')) return false;
                                        document.documentElement.dataset.theme = '__THEME__';
                                        return true;
                                    };
                                    if (apply()) return;
                                    const observer = new MutationObserver(() => {
                                        if (apply()) observer.disconnect();
                                    });
                                    observer.observe(document.body, {subtree: true, childList: true});
                                })()"#.replace("__THEME__", mode));
                                let start = Instant::now();
                                while start.elapsed() < Duration::from_secs(4) {
                                    if window.theme().ok() == Some(theme) { verified.push(mode); break; }
                                    std::thread::sleep(Duration::from_millis(50));
                                }
                            }
                        }
                        let geometry = browser_dock::shell_window(&handle,"main").and_then(|window| window_geometry(&window).ok());
                        let dock = browser_dock::smoke(&handle).unwrap_or_else(|error| serde_json::json!({"passed":false,"error":error}));
                        let passed = verified == vec!["dark", "light"]
                            && geometry.as_ref().is_some_and(|g| g["centered"]==true && g["within_work_area"]==true)
                            && dock["passed"]==true;
                        let report = serde_json::json!({"native_window_created":true,"webview_page_loaded":true,"native_theme_dark_verified":verified.contains(&"dark"),"native_theme_light_verified":verified.contains(&"light"),"geometry":geometry,"browser_dock":dock,"interactive_acceptance":false});
                        let _ = std::fs::write(evidence, report.to_string());
                        let code = state.stop(); handle.exit(if passed { code } else { 1 });
                    });
                }
            }).build()?;
        splash::install(&window, painted_tx);
        let webview_built_ms = launch_started.elapsed().as_millis() as u64;
        let ready = host_rx.try_recv().ok();
        let early = !smoke && ready.is_none();
        // One frame from the first pixel on. Dropping a system caption later moves the
        // page up while WebView2 still shows its previous frame. The splash and the
        // boot shell draw their own window buttons.
        if let Err(err) = win_frame::install(&window) {
            eprintln!("win_frame install skipped: {err}");
        }
        browser_dock::register_shell(app.handle(),&window);
        window_state::place(&window, monitor.as_ref(), saved_size)?;
        let handle = app.handle().clone(); let close_state = setup_state.clone();
        let close_control_root = control_root.clone();
        let close_owner = setup_owner.clone();
        let close_owns_launch = setup_owns_launch.clone();
        let launch_closing = closing.clone();
        let last_maximized = Arc::new(AtomicBool::new(saved_size.is_some_and(|size| size.maximized)));
        let last_state = Arc::new(Mutex::new((
            window.is_maximized().unwrap_or_else(|_| saved_size.is_some_and(|size| size.maximized)),
            window.is_fullscreen().unwrap_or(false),
            window.is_focused().unwrap_or(!smoke),
        )));
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Resized(_)) && splash_origin.get().is_none() {
                if let Some(window) = browser_dock::shell_window(&handle, "main") { splash::report_frame(&window); }
            }
            if matches!(event, tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(true)) {
                if let Some(window) = browser_dock::shell_window(&handle,"main") {
                    if matches!(window.is_minimized(), Ok(false)) {
                        if let Ok(maximized) = window.is_maximized() { last_maximized.store(maximized, Ordering::Release); }
                    }
                }
            }
            if matches!(
                event,
                tauri::WindowEvent::Resized(_)
                    | tauri::WindowEvent::Moved(_)
                    | tauri::WindowEvent::Focused(_)
            ) {
                if let Some(window) = browser_dock::shell_window(&handle, "main") {
                    if let Ok(mut prev) = last_state.lock() {
                        let minimized = matches!(window.is_minimized(), Ok(true));
                        let (maximized, fullscreen, focused) = if minimized {
                            (prev.0, prev.1, false)
                        } else {
                            let maximized = window.is_maximized().unwrap_or(prev.0);
                            let fullscreen = window.is_fullscreen().unwrap_or(prev.1);
                            let focused = match event {
                                tauri::WindowEvent::Focused(f) => *f,
                                _ => window.is_focused().unwrap_or(prev.2),
                            };
                            (maximized, fullscreen, focused)
                        };
                        let next = (maximized, fullscreen, focused);
                        if next != *prev {
                            *prev = next;
                            drop(prev);
                            let _ = window.eval(&format!(
                                "window.dispatchEvent(new CustomEvent('crossnode:window-state', {{ detail: {{ maximized: {}, fullscreen: {}, focused: {} }} }}));",
                                maximized, fullscreen, focused
                            ));
                        }
                    }
                }
            }
            if let tauri::WindowEvent::ThemeChanged(theme) = event {
                if let Some(window) = browser_dock::shell_window(&handle, "main") {
                    let _ = window.set_background_color(Some(
                        startup_look::background_for_theme(&handle, *theme),
                    ));
                }
            }
            if matches!(event, tauri::WindowEvent::Focused(true)) {
                win_frame::ensure_owner_focus(&handle, "main");
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if updater::blocks_close(&handle){return;}
                if closing.swap(true, Ordering::AcqRel) { return; }
                let owns_launch = !smoke && !native_test && close_owns_launch.load(Ordering::Acquire);
                if owns_launch {
                    if let Some(guard) = close_owner.get() {
                        guard.mark_closing();
                    }
                    closing_handoff::mark_closing(&close_control_root);
                }
                let captured_size = if !smoke && !native_test {
                    browser_dock::shell_window(&handle,"main").map(|window| {
                        window_state::capture(&window, last_maximized.load(Ordering::Acquire))
                            .map(|mut size| {
                                if let Some((width, height)) = browser_dock::size_before_expansion(&handle, size) { size.width = width; size.height = height; }
                                size
                            })
                            .map_err(|error| error.to_string())
                    })
                } else {
                    None
                };
                if let Some(viewer) = browser_dock::shell_window(&handle,"browser-dock") {
                    let _ = viewer.eval("window.__crossnodeClosing=true;window.dispatchEvent(new Event('crossnode:closing'));");
                    let _ = viewer.hide();
                }
                if let Some(window) = browser_dock::shell_window(&handle,"main") {
                    let _ = window.eval("window.__crossnodeClosing=true;window.dispatchEvent(new Event('crossnode:closing'));");
                    let _ = window.hide();
                }
                let state = close_state.clone(); let handle = handle.clone();
                let preference_file = window_state_file.clone();
                let control_root = close_control_root.clone();
                std::thread::spawn(move || {
                    if let Some(result) = captured_size {
                        if let Err(error) = result.and_then(|size| window_state::save(&preference_file, size).map_err(|e| e.to_string())) {
                            if let Ok(mut log) = std::fs::OpenOptions::new().create(true).append(true).open(&state.log) {
                                let _ = writeln!(log, "Window size could not be saved: {error}");
                            }
                        }
                    }
                    browser_dock::close_for_main(&handle);
                    native_browser::close_all(&handle);
                    let code = state.stop();
                    if owns_launch {
                        closing_handoff::clear_closing(&control_root);
                    }
                    updater::closed_without_installer(&handle);
                    handle.exit(code);
                });
            }
        });
        let show = {
            let window = window.clone();
            let handle = app.handle().clone();
            move || -> tauri::Result<u64> {
                // Showing the normal bounds first lets Windows retain the restored
                // size; maximizing a hidden window keeps its original builder size.
                window.show()?;
                if saved_size.is_some_and(|size| size.maximized) { window.maximize()?; }
                window.set_focus()?;
                win_frame::ensure_owner_focus(&handle, "main");
                if wake_pending.swap(false, Ordering::AcqRel) {
                    win_frame::restore_and_focus(&handle, "main");
                }
                Ok(launch_started.elapsed().as_millis() as u64)
            }
        };
        let host_wait_started = Instant::now();
        let shown_early_ms = if early {
            let _ = window.eval(starting_script);
            let shown = show()?;
            splash::report_frame(&window);
            Some(shown)
        } else {
            None
        };
        let handle = app.handle().clone();
        let fail_state = setup_state.clone();
        let cancel = launch_closing.clone();
        let relaunch_offset = host_log_offset.clone();
        let relaunch_wait_ms = wait_closing_ms.clone();
        let relaunch_control_root = control_root.clone();
        let complete = move |result: HostLaunch| {
            if launch_closing.load(Ordering::Acquire) { return; }
            let app = &handle;
            let attach = || -> Result<(), Box<dyn std::error::Error>> {
                let (launch, host_output, host_ready_ms) = result?;
                let host_wait_ms = host_wait_started.elapsed().as_millis() as u64;
                let origin = launch.origin().ascii_serialization();
                app.manage(browser_dock::BrowserDock::new(launch.clone(), data_directory.clone(), smoke));
                let profiles = data_directory.with_file_name("browser-pages");
                app.manage(native_browser::NativeBrowsers::new(&launch, profiles, input.clone()));
                app.manage(updater::Updates::new(origin.clone(),setup_state.clone(),input.clone(),control_root.clone()));
                app.add_capability(tauri::ipc::CapabilityBuilder::new("desktop-native-browser-view")
                    .local(false).webview("main").webview("browser-dock").remote(format!("{origin}/*"))
                    .permission("allow-set-browser-view").permission("allow-release-browser-view")
                    .permission("allow-focus-browser-view"))?;
                app.add_capability(tauri::ipc::CapabilityBuilder::new("desktop-updates").local(false).webview("main")
                    .remote(format!("{origin}/*")).permission("allow-update-status").permission("allow-update-check")
                    .permission("allow-update-download").permission("allow-update-install").permission("allow-update-cancel").permission("allow-update-restart")
                    .permission("core:event:allow-listen").permission("core:event:allow-unlisten"))?;
                // Only the generated local Owner origin and main window can use the shell's
                // theme and resize corner. No filesystem, process or shell access is granted.
                app.add_capability(tauri::ipc::CapabilityBuilder::new("desktop-theme")
                    .local(false).webview("main").webview("browser-dock")
                    .remote(format!("{origin}/*"))
                    .permission("core:window:allow-set-theme"))?;
                app.add_capability(tauri::ipc::CapabilityBuilder::new("desktop-notification")
                    .local(false).webview("main")
                    .remote(format!("{origin}/*"))
                    .permission("allow-startup-phase").permission("allow-startup-look")
                    .permission("notification:default")
                    .permission("core:window:allow-request-user-attention")
                    .permission("core:window:allow-set-title"))?;
                app.add_capability(tauri::ipc::CapabilityBuilder::new("desktop-resize")
                    .local(false).webview("main")
                    .remote(format!("{origin}/*"))
                    .permission("core:window:allow-is-maximized")
                    .permission("core:window:allow-is-fullscreen")
                    .permission("core:window:allow-is-resizable")
                    .permission("core:window:allow-start-resize-dragging")
                    .permission("core:window:allow-minimize")
                    .permission("core:window:allow-toggle-maximize")
                    .permission("core:window:allow-close")
                    .permission("core:window:allow-start-dragging"))?;
                app.add_capability(tauri::ipc::CapabilityBuilder::new("desktop-browser-dock")
                    .local(false).webview("main")
                    .remote(format!("{origin}/*"))
                    .permission("allow-set-browser-dock").permission("allow-get-browser-dock"))?;
                app.add_capability(tauri::ipc::CapabilityBuilder::new("desktop-browser-viewer")
                    .local(false).webview("browser-dock")
                    .remote(format!("{origin}/*"))
                    .permission("allow-close-browser-viewer"))?;
                if smoke {
                    app.add_capability(tauri::ipc::CapabilityBuilder::new("desktop-browser-smoke")
                        .local(false).webview("main")
                        .remote(format!("{origin}/*"))
                        .permission("allow-ack-browser-dock-smoke"))?;
                }
                // Dropped folders in the composer become path references; WebView2 knows their paths.
                folder_drop::install(&window, origin.clone());
                image_download::install(&window);
                let _ = allowed_origin.set(origin);
                browser_dock::watch_main(&window);
                if !smoke {
                    win_frame::install_process_failed_recovery(
                        &window,
                        launch.clone(),
                        setup_state.log.clone(),
                    );
                }
                // Queue the native capabilities before the first workbench request.
                native_browser_pipe::start(app.clone(), host_output, input, setup_state.log.clone());
                window.navigate(launch.clone())?;
                let navigation_ms = launch_started.elapsed().as_millis() as u64;
                let window_shown_ms = match shown_early_ms {
                    Some(ms) => ms, // Do not restore focus or size after user interaction.
                    None if !smoke => show()?,
                    None => navigation_ms,
                };
                let geometry = window_geometry(&window).ok().map(|g| g.to_string());
                let diag_control_root = control_root.clone();
                let diag_log = setup_state.log.clone();
                std::thread::spawn(move || {
                    if let Some(body) = geometry {
                        let _ = std::fs::write(diag_control_root.join("desktop-window.json"), body);
                    }
                    if !smoke {
                        if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(&diag_log) {
                            let _ = writeln!(
                                file,
                                "{}",
                                serde_json::json!({
                                    "lifecycle": "desktop_startup",
                                    "startup_id": startup_id,
                                    "isolated": isolated,
                                    "shortcut_offset_ms": shortcut_ms,
                                    "shortcut_to_window_ms": shortcut_ms.map(|offset| offset + window_shown_ms),
                                    "wait_closing_ms": wait_closing_ms.load(Ordering::Acquire),
                                    "host_spawn_ms": host_spawn_ms.load(Ordering::Acquire),
                                    "webview_built_ms": webview_built_ms,
                                    "host_ready_ms": host_ready_ms,
                                    "host_wait_ms": host_wait_ms,
                                    "window_shown_ms": window_shown_ms,
                                    "shown_before_host": early,
                                    "navigation_ms": navigation_ms,
                                })
                            );
                        }
                    }
                });
                Ok(())
            };
            if let Err(error) = attach() {
                let offset = host_log_offset.load(Ordering::Acquire);
                fail_pending_launch(handle, fail_state, launch_closing, offset, error.to_string());
            }
        };
        if let Some(result) = ready {
            complete(result);
        } else {
            // Returning from setup starts the UI message loop. Only the reader
            // thread waits for Host startup. The actual handoff is UI-thread only.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let mut started = Ok(());
                if let Some(start_host) = start_later {
                    let outcome = single_instance::acquire_for_launch(&scope, Duration::from_secs(25));
                    relaunch_wait_ms.store(wait_closing_started.elapsed().as_millis() as u64, Ordering::Release);
                    if matches!(outcome, single_instance::AcquireOutcome::ActivatedExisting) {
                        // Another launch took over in the meantime; its window is the one to keep.
                        if !cancel.swap(true, Ordering::AcqRel) { handle.exit(0); }
                        return;
                    }
                    if matches!(outcome, single_instance::AcquireOutcome::ExistingClosing) {
                        // The old process may have logged its own shutdown; that is not this error.
                        relaunch_offset.store(log_end(), Ordering::Release);
                        started = Err("上一个窗口仍在关闭，请稍后重新打开 Crossnode。".to_string());
                    } else {
                        if let single_instance::AcquireOutcome::Primary(guard) = outcome {
                            guard.start_listener(wake);
                            let _ = setup_owner.set(guard);
                        }
                        closing_handoff::discard_stale_marker(&relaunch_control_root);
                        setup_owns_launch.store(true, Ordering::Release);
                        // Closed just before this process took over: nobody should activate it.
                        if cancel.load(Ordering::Acquire) {
                            if let Some(guard) = setup_owner.get() { guard.mark_closing(); }
                        }
                        if let Some(window) = browser_dock::shell_window(&handle, "main") {
                            let _ = window.eval("window.__crossnodeStartPhase='starting';window.dispatchEvent(new Event('crossnode:start-phase'));");
                        }
                        started = start_host();
                    }
                    drop(waiting_guard);
                }
                let result = started.and_then(|_| host_rx.recv_timeout(Duration::from_secs(60))
                    .unwrap_or_else(|_| Err(format!("Host startup timed out; inspect {log_hint}"))));
                // Leaving the splash before its first frame keeps the window blank until
                // the workbench paints. That frame is due shortly after the window shows.
                if early && result.is_ok() {
                    let _ = painted_rx.recv_timeout(splash::PAINT_LIMIT.saturating_sub(host_wait_started.elapsed()));
                }
                if !cancel.load(Ordering::Acquire) {
                    let _ = handle.run_on_main_thread(move || complete(result));
                }
            });
        }
        Ok(())
    }).build(tauri::generate_context!())?;
    app.run(move |_, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            if let Some(guard) = exit_owner.get() {
                guard.mark_closing();
            }
            state.stop();
            if !smoke && !native_test && owns_launch.load(Ordering::Acquire) {
                closing_handoff::clear_closing(&exit_control_root);
            }
        }
    });
    Ok(())
}

#[cfg(all(windows, test))]
mod update_host_tests {
    use super::*;
    #[test]
    fn first_launch_keeps_installed_storage_absent() {
        let parent =
            std::env::temp_dir().join(format!("crossnode-bootstrap-{}", uuid::Uuid::new_v4()));
        let stable = parent.join("stable");
        let control = desktop_control_root(&stable, true);
        assert_eq!(control, parent.join("stable.control"));
        let webview = desktop_owner_webview_dir(&control, None, false).unwrap();
        let test_webview = desktop_owner_webview_dir(&control, None, true).unwrap();
        assert_eq!(webview, control.join("webview"));
        assert!(test_webview.starts_with(&control));
        std::fs::create_dir_all(&webview).unwrap();
        std::fs::create_dir_all(&test_webview).unwrap();
        std::fs::write(control.join("desktop-host.log"), b"bootstrap").unwrap();
        std::fs::write(control.join("desktop-smoke.json"), b"{}").unwrap();
        assert!(
            !stable.exists(),
            "native bootstrap must leave first-run storage creation to the Host"
        );
        let dev = parent.join(".crossnode");
        assert_eq!(desktop_control_root(&dev, false), dev);
        assert_eq!(
            desktop_owner_webview_dir(&dev, None, false).unwrap(),
            dev.join("webview")
        );
        assert_eq!(parent.parent(), Some(std::env::temp_dir().as_path()));
        std::fs::remove_dir_all(parent).unwrap();
    }
    fn owned(code: Option<i32>) -> HostProcess {
        let script = match code {
            Some(code) => format!("process.stdin.once('data',()=>process.exit({code}));"),
            None => {
                "process.stdin.resume();process.stdin.on('data',()=>{});setInterval(()=>{},1000);"
                    .into()
            }
        };
        let mut child = Command::new(env!("CROSSNODE_NODE"))
            .args(["-e", &script])
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let input = updater::HostInput::new(child.stdin.take().unwrap());
        HostProcess {
            child: Mutex::new(Some(child)),
            input,
            result: Mutex::new(None),
            log: std::env::temp_dir().join("crossnode-update-test.log"),
        }
    }
    #[test]
    fn update_requires_actual_zero_exit() {
        let success = owned(Some(0));
        assert!(
            success
                .stop_for_update_with_timeout(Duration::from_secs(5))
                .is_ok()
        );
        assert!(success.exited());
        let failed = owned(Some(7));
        assert_eq!(
            failed.stop_for_update_with_timeout(Duration::from_secs(5)),
            Err("UPDATE_HOST_EXIT_FAILED".into())
        );
        assert_eq!(*failed.result.lock().unwrap(), Some(7));
    }
    #[test]
    fn update_timeout_never_kills_host() {
        let host = owned(None);
        assert_eq!(
            host.stop_for_update_with_timeout(Duration::from_millis(100)),
            Err("UPDATE_HOST_EXIT_TIMEOUT".into())
        );
        let mut slot = host.child.lock().unwrap();
        let child = slot.as_mut().unwrap();
        assert!(child.try_wait().unwrap().is_none());
        child.kill().unwrap();
        child.wait().unwrap();
        slot.take();
        drop(slot);
    }
    #[test]
    fn startup_dialog_policy_blocks_non_interactive_runs_and_enables_interactive_dev_shell() {
        let os = |items: &[&str]| -> Vec<OsString> { items.iter().map(OsString::from).collect() };
        assert!(should_show_startup_dialog(&os(&["crossnode-desktop.exe"]), false, false));
        assert!(should_show_startup_dialog(&os(&["crossnode-desktop.exe"]), true, false));
        assert!(!should_show_startup_dialog(&os(&["crossnode-desktop.exe", "--smoke"]), false, false));
        assert!(!should_show_startup_dialog(&os(&["crossnode-desktop.exe", "--smoke"]), true, false));
        assert!(!should_show_startup_dialog(&os(&["crossnode-desktop.exe", "--native-browser-test"]), false, false));
        assert!(!should_show_startup_dialog(&os(&["crossnode-desktop.exe", "--config", "C:/tmp/host.json"]), false, false));
        assert!(!should_show_startup_dialog(&os(&["crossnode-desktop.exe"]), false, true));
    }
    #[test]
    fn parse_host_launch_line_reports_early_exit_clearly() {
        let eof = parse_host_launch_line("", ".crossnode/desktop-host.log").unwrap_err();
        assert_eq!(eof, "Host exited before startup; inspect .crossnode/desktop-host.log");
        let missing = parse_host_launch_line("{}", ".crossnode/desktop-host.log").unwrap_err();
        assert_eq!(missing, "Host did not start; inspect .crossnode/desktop-host.log");
        let bad_origin = parse_host_launch_line(r#"{"desktop_launch":"http://example.com/"}"#, ".crossnode/desktop-host.log").unwrap_err();
        assert_eq!(bad_origin, "Invalid local control origin");
        let ok = parse_host_launch_line(r#"{"desktop_launch":"http://127.0.0.1:53062/?launch=abc"}"#, ".crossnode/desktop-host.log").unwrap();
        assert_eq!(ok.host_str(), Some("127.0.0.1"));
    }
    #[test]
    fn extract_host_error_summary_reads_only_new_crash_bytes_and_skips_minified_context() {
        let file = std::env::temp_dir().join(format!("crossnode-host-err-{}.log", uuid::Uuid::new_v4()));
        let prior = "Error: old unrelated error from previous launch\n";
        std::fs::write(&file, prior).unwrap();
        let offset = prior.len() as u64;
        let minified = "    ".to_string() + &"x".repeat(600) + " Error: fake inside bundle\n";
        let crash = format!(
            "file:///D:/work/dist/native/workbench-host.mjs:138\n{minified}    ^\n\nError: cannot start a transaction within a transaction\n    at Store.transaction (file:///D:/work/dist/native/workbench-host.mjs:138:111)\nNode.js v24.19.0\n"
        );
        std::fs::OpenOptions::new().append(true).open(&file).unwrap().write_all(crash.as_bytes()).unwrap();
        assert_eq!(
            extract_host_error_summary(&file, offset).as_deref(),
            Some("Error: cannot start a transaction within a transaction")
        );
        let lock_offset = std::fs::metadata(&file).unwrap().len();
        std::fs::OpenOptions::new().append(true).open(&file).unwrap()
            .write_all(b"CrossnodeError [BUSY]: Cannot acquire the exclusive Windows state handle.\n")
            .unwrap();
        assert!(
            extract_host_error_summary(&file, lock_offset)
                .unwrap()
                .contains("已有另一个 Crossnode 实例正在运行")
        );
        std::fs::remove_file(&file).unwrap();
    }
    #[test]
    fn startup_failure_log_and_dialog_format_cleanly() {
        let dir = std::env::temp_dir().join(format!("crossnode-fail-log-{}", uuid::Uuid::new_v4()));
        let file = dir.join("desktop-host.log");
        let display = format_startup_error_for_display(
            "error encountered during setup hook: Host exited before startup; inspect .crossnode/desktop-host.log",
        );
        assert_eq!(display, "Host exited before startup; inspect .crossnode/desktop-host.log");
        append_startup_failure_log(&file, &display);
        let written = std::fs::read_to_string(&file).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(written.trim()).unwrap();
        assert_eq!(parsed["lifecycle"], "desktop_startup_failed");
        assert_eq!(parsed["error"], display);
        let dialog = format_startup_dialog_message(&display, Some(&file));
        assert!(dialog.starts_with("Crossnode 无法启动：Host exited before startup"));
        assert!(dialog.contains(&file.display().to_string()));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn main() {
    posix_main::main();
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn main() {
    eprintln!("Crossnode desktop currently supports Windows, macOS, and Linux.");
    std::process::exit(1);
}
