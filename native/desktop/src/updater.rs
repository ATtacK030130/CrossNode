use crate::HostProcess;
use serde_json::{Value, json};
use std::{
    io::{self, BufRead, Write},
    process::ChildStdin,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::Duration,
};
use tauri::{Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};
const REPO: &str = "ATtacK030130/CrossNode";
const ENDPOINT: &str =
    "https://github.com/ATtacK030130/CrossNode/releases/latest/download/latest.json";
const MAX_FRAME: usize = 8 * 1024 * 1024;

/// The inherited pipe to the owned Host. It carries update control and `shutdown`.
#[derive(Clone)]
pub struct HostInput {
    queue: mpsc::Sender<Vec<u8>>,
}
impl HostInput {
    pub fn new(mut input: ChildStdin) -> Self {
        // A writer thread keeps a stalled Host from blocking window and command threads.
        let (queue, receiver) = mpsc::channel::<Vec<u8>>();
        std::thread::spawn(move || {
            while let Ok(bytes) = receiver.recv() {
                if input.write_all(&bytes).and_then(|_| input.flush()).is_err() {
                    break;
                }
            }
        });
        Self { queue }
    }
    fn send(&self, bytes: Vec<u8>) -> Result<(), String> {
        self.queue.send(bytes).map_err(|_| "HOST_PIPE_CLOSED".into())
    }
    pub fn write(&self, value: Value) -> Result<(), String> {
        let mut bytes = value.to_string().into_bytes();
        bytes.push(b'\n');
        self.send(bytes)
    }
    pub fn shutdown(&self) {
        let _ = self.send(b"shutdown\n".to_vec());
    }
}
fn read_frame(reader: &mut impl BufRead) -> io::Result<Option<Vec<u8>>> {
    let mut frame = Vec::new();
    loop {
        let bytes = reader.fill_buf()?;
        if bytes.is_empty() {
            return if frame.is_empty() {
                Ok(None)
            } else {
                Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "Host output ended inside a frame",
                ))
            };
        }
        let length = bytes
            .iter()
            .position(|byte| *byte == b'\n')
            .map(|i| i + 1)
            .unwrap_or(bytes.len());
        if frame.len() + length > MAX_FRAME {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Host output exceeds frame limit",
            ));
        }
        let finished = bytes[length - 1] == b'\n';
        frame.extend_from_slice(&bytes[..length]);
        reader.consume(length);
        if finished {
            return Ok(Some(frame));
        }
    }
}
/// Drains Host output for its whole life so the pipe never fills, and routes
/// update replies. When the output ends the Host is gone, so the shell exits.
pub fn watch_host_output(app: tauri::AppHandle, mut reader: impl BufRead + Send + 'static) {
    std::thread::spawn(move || {
        while let Ok(Some(frame)) = read_frame(&mut reader) {
            if let Ok(message) = serde_json::from_slice::<Value>(&frame) {
                if message["native_update"] == 1 && message["type"] == "response" {
                    response(&app, message);
                }
            }
        }
        if !suppress_exit(&app) {
            app.exit(0);
        }
    });
}
pub struct Updates {
    origin: String,
    host: Arc<HostProcess>,
    input: HostInput,
    control_root: std::path::PathBuf,
    marker: Mutex<Option<InstallMarker>>,
    state: Mutex<Inner>,
    pub installing: AtomicBool,
}
struct Inner {
    view: Value,
    update: Option<Update>,
    bytes: Option<Vec<u8>>,
    cancel: Option<tokio::sync::oneshot::Sender<()>>,
    cancel_requested: bool,
    reply: Option<(String, tokio::sync::oneshot::Sender<Value>)>,
}
struct InstallMarker {
    path: std::path::PathBuf,
    token: String,
}
fn remove_owned_marker(marker: &InstallMarker) -> bool {
    let contents = match std::fs::read(&marker.path) {
        Ok(bytes) => bytes,
        Err(e) => return e.kind() == std::io::ErrorKind::NotFound,
    };
    let Ok(value) = serde_json::from_slice::<Value>(&contents) else {
        return false;
    };
    if value["owner_token"].as_str() != Some(marker.token.as_str()) {
        return false;
    }
    std::fs::remove_file(&marker.path).is_ok()
}
impl Inner {
    fn finish_download(&mut self, result: Option<Result<Vec<u8>, ()>>) {
        self.cancel = None;
        self.bytes = None;
        self.view["error"] = Value::Null;
        if self.cancel_requested || result.is_none() {
            self.view["phase"] = json!("available");
            return;
        }
        match result.unwrap() {
            Ok(bytes) => {
                self.bytes = Some(bytes);
                self.view["phase"] = json!("ready");
            }
            Err(()) => {
                self.view["phase"] = json!("error");
                self.view["error"] = error("UPDATE_DOWNLOAD_FAILED");
            }
        }
    }
    fn cancel_download(&mut self) {
        self.cancel_requested = true;
        if let Some(tx) = self.cancel.take() {
            let _ = tx.send(());
        }
    }
    fn cancel_selected(&mut self) -> Result<(), Value> {
        match self.view["phase"].as_str() {
            Some("downloading") => self.cancel_download(),
            Some("ready" | "deferred") => {
                self.bytes = None;
                self.view["phase"] = json!("available");
            }
            _ => return Err(error("UPDATE_BUSY")),
        }
        Ok(())
    }
}
fn error(code: &str) -> Value {
    json!({"code":code,"message":code})
}
fn epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn previous_check(root: &std::path::Path, now: u64) -> Option<u64> {
    let filename = root.join("update-check.json");
    if std::fs::metadata(&filename).ok()?.len() > 256 {
        return None;
    }
    let value: Value = serde_json::from_slice(&std::fs::read(filename).ok()?).ok()?;
    value["last_check_attempt_at"]
        .as_u64()
        .filter(|at| *at > 0 && *at <= now)
}
fn save_check(root: &std::path::Path, at: u64) -> std::io::Result<()> {
    let target = root.join("update-check.json");
    let temporary = root.join(format!("update-check-{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&temporary, json!({"last_check_attempt_at":at}).to_string())?;
    let result = std::fs::rename(&temporary, target);
    if result.is_err() {
        let _ = std::fs::remove_file(temporary);
    }
    result
}
fn disabled() -> Option<&'static str> {
    disabled_reason(
        option_env!("CROSSNODE_PACKAGED") == Some("1"),
        cfg!(all(target_os = "windows", target_arch = "x86_64")),
        option_env!("CROSSNODE_UPDATE_PUBKEY"),
    )
}
fn disabled_reason(packaged: bool, supported: bool, key: Option<&str>) -> Option<&'static str> {
    if !packaged {
        Some("DEVELOPMENT_BUILD")
    } else if !supported {
        Some("UNSUPPORTED_PLATFORM")
    } else if key.is_none_or(|s| s.trim().is_empty()) {
        Some("UPDATE_KEY_MISSING")
    } else {
        None
    }
}
fn allowed_asset(url: &tauri::Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && url
            .path()
            .starts_with(&format!("/{REPO}/releases/download/"))
        && !url.path().contains("%")
}
fn transition_allowed(phase: &str, allowed: &[&str], host_stopping: bool) -> bool {
    !host_stopping && allowed.contains(&phase)
}
fn compatible_manifest(value: &Value) -> bool {
    value["schema_version"].as_u64() == Some(1) && value["min_reader_schema"].as_u64() == Some(1)
}
fn fresh_preparation(reply: &Value, now_ms: u128) -> bool {
    reply["result"]["expires_at"]
        .as_u64()
        .is_some_and(|expiry| u128::from(expiry) > now_ms + 5000)
}
impl Updates {
    pub fn new(
        origin: String,
        host: Arc<HostProcess>,
        input: HostInput,
        control_root: std::path::PathBuf,
    ) -> Self {
        let last_check = previous_check(&control_root, epoch_ms());
        Self {
            origin,
            host,
            input,
            control_root,
            marker: Mutex::new(None),
            installing: AtomicBool::new(false),
            state: Mutex::new(Inner {
                view: json!({"phase":if disabled().is_some(){"disabled"}else{"idle"},"configured":disabled().is_none(),"reason":disabled(),"current_version":env!("CARGO_PKG_VERSION"),"downloaded_bytes":0,"last_check_attempt_at":last_check}),
                update: None,
                bytes: None,
                cancel: None,
                cancel_requested: false,
                reply: None,
            }),
        }
    }
    fn mark_installing(&self, version: &str) -> Result<(), Value> {
        let path = self.control_root.join(".installing");
        let token = uuid::Uuid::new_v4().to_string();
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|_| error("UPDATE_INSTALL_MARKER_EXISTS"))?;
        *self.marker.lock().unwrap() = Some(InstallMarker {
            path,
            token: token.clone(),
        });
        file.write_all(
            json!({"target_version":version,"schema_version":1,"phase":"preparing_install","owner_token":token})
                .to_string()
                .as_bytes(),
        )
        .and_then(|_| file.sync_all())
        .map_err(|_| error("UPDATE_INSTALL_MARKER_FAILED"))
    }
    fn clear_marker(&self) -> bool {
        let owned = self.marker.lock().unwrap().take();
        if let Some(marker) = owned {
            if !remove_owned_marker(&marker) {
                *self.marker.lock().unwrap() = Some(marker);
                return false;
            }
        }
        true
    }
    fn owner(&self, w: &tauri::Webview) -> Result<(), Value> {
        if w.label() != "main"
            || w.url()
                .map_err(|_| error("OWNER_REQUIRED"))?
                .origin()
                .ascii_serialization()
                != self.origin
        {
            Err(error("OWNER_REQUIRED"))
        } else {
            Ok(())
        }
    }
    fn publish(&self, app: &tauri::AppHandle, phase: &str, err: Option<Value>) -> Value {
        let mut s = self.state.lock().unwrap();
        s.view["phase"] = json!(phase);
        s.view["error"] = json!(err);
        let v = s.view.clone();
        drop(s);
        let _ = app.emit_to("main", "crossnode:update", v.clone());
        v
    }
    fn publish_current(&self, app: &tauri::AppHandle) -> Value {
        let value = self.state.lock().unwrap().view.clone();
        let _ = app.emit_to("main", "crossnode:update", value.clone());
        value
    }
    fn begin(&self, app: &tauri::AppHandle, phase: &str, allowed: &[&str]) -> Result<(), Value> {
        if let Some(r) = disabled() {
            return Err(error(r));
        }
        let mut s = self.state.lock().unwrap();
        if !transition_allowed(
            s.view["phase"].as_str().unwrap_or(""),
            allowed,
            self.installing.load(Ordering::Acquire),
        ) {
            return Err(error("UPDATE_BUSY"));
        }
        s.view["phase"] = json!(phase);
        s.view["error"] = Value::Null;
        if phase == "downloading" {
            s.cancel_requested = false;
        }
        drop(s);
        self.publish_current(app);
        Ok(())
    }
    async fn host_request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, Value> {
        let id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.state.lock().unwrap().reply = Some((id.clone(), tx));
        let sent = self.input.write(
            json!({"native_update":1,"type":"request","id":id,"method":method,"params":params}),
        );
        let result = if sent.is_err() {
            Err(error("UPDATE_HOST_UNAVAILABLE"))
        } else {
            match tokio::time::timeout(timeout, rx).await {
                Ok(Ok(v)) => Ok(v),
                _ => Err(error("UPDATE_PREPARE_TIMEOUT")),
            }
        };
        self.state.lock().unwrap().reply = None;
        result
    }
    pub fn response(&self, message: Value) {
        let mut s = self.state.lock().unwrap();
        if s.reply
            .as_ref()
            .is_some_and(|(id, _)| message["id"].as_str() == Some(id))
        {
            if let Some((_, tx)) = s.reply.take() {
                let _ = tx.send(message);
            }
        }
    }
}
pub fn suppress_exit(app: &tauri::AppHandle) -> bool {
    app.try_state::<Updates>()
        .is_some_and(|s| s.installing.load(Ordering::Acquire))
}
pub fn blocks_close(app: &tauri::AppHandle) -> bool {
    app.try_state::<Updates>().is_some_and(|s| {
        matches!(
            s.state.lock().unwrap().view["phase"].as_str(),
            Some("preparing" | "installing")
        )
    })
}
pub fn response(app: &tauri::AppHandle, message: Value) {
    if let Some(s) = app.try_state::<Updates>() {
        s.response(message);
    }
}
pub fn closed_without_installer(app: &tauri::AppHandle) {
    if let Some(s) = app.try_state::<Updates>() {
        if s.state.lock().unwrap().view["phase"] == "error" && s.host.exited() {
            s.clear_marker();
        }
    }
}
#[tauri::command]
pub fn update_status(w: tauri::Webview, state: tauri::State<'_, Updates>) -> Result<Value, Value> {
    state.owner(&w)?;
    if state.installing.load(Ordering::Acquire)
        && state.state.lock().unwrap().view["phase"] == "error"
        && state.host.exited()
    {
        let cleared = state.clear_marker();
        state.state.lock().unwrap().view["can_restart"] = json!(cleared);
    }
    Ok(state.state.lock().unwrap().view.clone())
}
#[tauri::command]
pub async fn update_check(w: tauri::Webview, app: tauri::AppHandle) -> Result<Value, Value> {
    let s = app.state::<Updates>();
    s.owner(&w)?;
    s.begin(
        &app,
        "checking",
        &["idle", "available", "error", "deferred"],
    )?;
    let at = epoch_ms();
    let _ = save_check(&s.control_root, at);
    {
        let mut inner = s.state.lock().unwrap();
        inner.view["last_check_attempt_at"] = json!(at);
        inner.update = None;
        inner.bytes = None;
        for key in ["version", "notes", "total_bytes", "blockers"] {
            inner.view.as_object_mut().unwrap().remove(key);
        }
        inner.view["downloaded_bytes"] = json!(0);
    }
    let result = async {
        app.updater_builder()
            .pubkey(option_env!("CROSSNODE_UPDATE_PUBKEY").unwrap_or(""))
            .endpoints(vec![ENDPOINT.parse().unwrap()])
            .map_err(|_| error("UPDATE_CONFIG_INVALID"))?
            .configure_client(|client| client.https_only(true))
            // Tauri's default hook destroys the Owner webview BEFORE ShellExecute.
            // Keep recovery UI alive if installer launch fails. Our Host and task
            // browsers have already shut down; successful launch exits the process.
            .on_before_exit(|| {})
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|_| error("UPDATE_CONFIG_INVALID"))?
            .check()
            .await
            .map_err(|_| error("UPDATE_CHECK_FAILED"))
    }
    .await;
    match result {
        Ok(update) => {
            if update
                .as_ref()
                .is_some_and(|u| !compatible_manifest(&u.raw_json))
            {
                return Ok(s.publish(&app, "error", Some(error("UPDATE_SCHEMA_INCOMPATIBLE"))));
            }
            if update
                .as_ref()
                .is_some_and(|u| !allowed_asset(&u.download_url))
            {
                return Ok(s.publish(&app, "error", Some(error("UPDATE_URL_REJECTED"))));
            }
            let available = update.is_some();
            {
                let mut inner = s.state.lock().unwrap();
                inner.bytes = None;
                inner.view["version"] = json!(update.as_ref().map(|u| &u.version));
                inner.view["notes"] = json!(update.as_ref().and_then(|u| u.body.as_ref()));
                inner.update = update;
                inner.view["checked_at"] = json!(
                    std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_millis()
                );
            }
            Ok(s.publish(&app, if available { "available" } else { "idle" }, None))
        }
        Err(e) => Ok(s.publish(&app, "error", Some(e))),
    }
}
#[tauri::command]
pub async fn update_download(w: tauri::Webview, app: tauri::AppHandle) -> Result<Value, Value> {
    let s = app.state::<Updates>();
    s.owner(&w)?;
    s.begin(&app, "downloading", &["available"])?;
    let (update, rx) = {
        let mut inner = s.state.lock().unwrap();
        let mut update = inner
            .update
            .clone()
            .ok_or_else(|| error("UPDATE_NOT_CHECKED"))?;
        update.timeout = Some(Duration::from_secs(900));
        let (tx, rx) = tokio::sync::oneshot::channel();
        if inner.cancel_requested {
            let _ = tx.send(());
        } else {
            inner.cancel = Some(tx);
        }
        inner.bytes = None;
        inner.view["downloaded_bytes"] = json!(0);
        (update, rx)
    };
    let progress = app.clone();
    let download = update.download(
        move |count, total| {
            let s = progress.state::<Updates>();
            let mut inner = s.state.lock().unwrap();
            if inner.cancel_requested {
                return;
            }
            inner.view["downloaded_bytes"] =
                json!(inner.view["downloaded_bytes"].as_u64().unwrap_or(0) + count as u64);
            inner.view["total_bytes"] = json!(total);
            let v = inner.view.clone();
            drop(inner);
            let _ = progress.emit_to("main", "crossnode:update", v);
        },
        || {},
    );
    let result = tokio::select! {biased;_=rx=>None,v=download=>Some(v.map_err(|_|()))};
    s.state.lock().unwrap().finish_download(result);
    Ok(s.publish_current(&app))
}
#[tauri::command]
pub fn update_cancel(w: tauri::Webview, app: tauri::AppHandle) -> Result<Value, Value> {
    let s = app.state::<Updates>();
    s.owner(&w)?;
    let mut inner = s.state.lock().unwrap();
    inner.cancel_selected()?;
    drop(inner);
    Ok(s.publish_current(&app))
}
#[tauri::command]
pub async fn update_install(w: tauri::Webview, app: tauri::AppHandle) -> Result<Value, Value> {
    let s = app.state::<Updates>();
    s.owner(&w)?;
    s.begin(&app, "preparing", &["ready", "deferred"])?;
    let (version, schema_version) = {
        let mut inner = s.state.lock().unwrap();
        if inner.bytes.is_none() {
            drop(inner);
            return Ok(s.publish(&app, "error", Some(error("UPDATE_NOT_DOWNLOADED"))));
        }
        let selected = inner
            .update
            .as_ref()
            .ok_or_else(|| error("UPDATE_NOT_CHECKED"))?;
        if !compatible_manifest(&selected.raw_json) {
            drop(inner);
            return Ok(s.publish(&app, "error", Some(error("UPDATE_SCHEMA_INCOMPATIBLE"))));
        }
        let version = selected.version.clone();
        let schema_version = selected.raw_json["schema_version"].clone();
        inner.view["blockers"] = json!([]);
        (version, schema_version)
    };
    let reply = match s
        .host_request(
            "prepare",
            json!({"version":version,"schema_version":schema_version}),
            Duration::from_secs(30),
        )
        .await
    {
        Ok(v) => v,
        Err(e) => {
            // The Host also expires preparation leases. Await cancellation so a
            // late successful checkpoint cannot indefinitely block new tasks.
            let _ = s
                .host_request("cancel", json!({}), Duration::from_secs(10))
                .await;
            return Ok(s.publish(&app, "ready", Some(e)));
        }
    };
    if reply["ok"] != true || reply["result"]["ready"] != true {
        s.state.lock().unwrap().view["blockers"] = reply["result"]["blockers"].clone();
        return Ok(s.publish(
            &app,
            "deferred",
            Some(
                reply
                    .get("error")
                    .cloned()
                    .unwrap_or_else(|| error("UPDATE_HOST_BUSY")),
            ),
        ));
    }
    if let Err(e) = s.mark_installing(&version) {
        s.clear_marker();
        let _ = s
            .host_request("cancel", json!({}), Duration::from_secs(10))
            .await;
        return Ok(s.publish(&app, "ready", Some(e)));
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    if !fresh_preparation(&reply, now) {
        s.clear_marker();
        let _ = s
            .host_request("cancel", json!({}), Duration::from_secs(10))
            .await;
        return Ok(s.publish(&app, "ready", Some(error("UPDATE_PREPARE_EXPIRED"))));
    }
    s.installing.store(true, Ordering::Release);
    s.publish(&app, "installing", None);
    let host = s.host.clone();
    let stopped = tauri::async_runtime::spawn_blocking(move || host.stop_for_update()).await;
    if !matches!(stopped, Ok(Ok(()))) {
        let exited = s.host.exited();
        let cleared = exited && s.clear_marker();
        s.state.lock().unwrap().view["can_restart"] = json!(cleared);
        return Ok(s.publish(&app, "error", Some(error("UPDATE_HOST_SHUTDOWN_FAILED"))));
    }
    let (update, bytes) = {
        let mut inner = s.state.lock().unwrap();
        (inner.update.take().unwrap(), inner.bytes.take().unwrap())
    };
    let result = tauri::async_runtime::spawn_blocking(move || update.install(bytes)).await;
    let _ = version;
    match result {
        Ok(Ok(())) => Ok(s.publish(&app, "installing", None)),
        _ => {
            let cleared = s.clear_marker();
            s.state.lock().unwrap().view["can_restart"] = json!(cleared);
            Ok(s.publish(&app, "error", Some(error("UPDATE_INSTALL_FAILED"))))
        }
    }
}
#[tauri::command]
pub fn update_restart(w: tauri::Webview, app: tauri::AppHandle) -> Result<(), Value> {
    let s = app.state::<Updates>();
    s.owner(&w)?;
    let inner = s.state.lock().unwrap();
    if inner.view["phase"] != "error" || inner.view["can_restart"] != true || !s.host.exited() {
        return Err(error("UPDATE_RESTART_UNAVAILABLE"));
    }
    drop(inner);
    app.restart()
}
#[cfg(test)]
mod tests {
    use super::*;
    fn downloading() -> Inner {
        Inner {
            view: json!({"phase":"downloading"}),
            update: None,
            bytes: None,
            cancel: None,
            cancel_requested: false,
            reply: None,
        }
    }
    #[test]
    fn host_output_frames_are_whole_bounded_and_never_truncated() {
        let mut cursor = io::Cursor::new(b"one\ntwo\n".to_vec());
        assert_eq!(read_frame(&mut cursor).unwrap().unwrap(), b"one\n");
        assert_eq!(read_frame(&mut cursor).unwrap().unwrap(), b"two\n");
        assert!(read_frame(&mut cursor).unwrap().is_none());
        assert!(read_frame(&mut io::Cursor::new(vec![b'a'; MAX_FRAME + 1])).is_err());
        assert!(read_frame(&mut io::Cursor::new(b"partial".to_vec())).is_err());
    }
    #[test]
    fn host_input_sends_line_frames_and_reports_a_closed_pipe() {
        let (queue, receiver) = mpsc::channel();
        let input = HostInput { queue };
        input.write(json!({"native_update":1})).unwrap();
        input.shutdown();
        assert_eq!(receiver.recv().unwrap(), b"{\"native_update\":1}\n");
        assert_eq!(receiver.recv().unwrap(), b"shutdown\n");
        drop(receiver);
        assert!(input.write(json!({})).is_err());
    }
    #[test]
    fn cancellation_wins_at_both_download_boundaries() {
        // A UI listener may cancel immediately upon the 'downloading' event,
        // before the HTTP future/cancel channel have been registered.
        let mut early = downloading();
        early.cancel_selected().unwrap();
        early.finish_download(Some(Ok(vec![1, 2])));
        assert_eq!(early.view["phase"], "available");
        assert!(early.bytes.is_none());
        // The HTTP future can resolve on one runtime thread just before another
        // thread submits cancellation; commit consults the locked intent flag.
        let mut finishing = downloading();
        let (tx, rx) = tokio::sync::oneshot::channel();
        finishing.cancel = Some(tx);
        finishing.cancel_selected().unwrap();
        assert!(rx.blocking_recv().is_ok());
        finishing.finish_download(Some(Ok(vec![3])));
        assert!(finishing.bytes.is_none());
        assert_eq!(finishing.view["phase"], "available");
        let mut completed = downloading();
        completed.finish_download(Some(Ok(vec![4])));
        assert_eq!(completed.view["phase"], "ready");
        completed.cancel_selected().unwrap();
        assert!(completed.bytes.is_none());
        assert_eq!(completed.view["phase"], "available");
    }
    #[test]
    fn cancelling_download_never_cancels_preparation_or_installation() {
        for phase in ["preparing", "installing"] {
            let mut state = downloading();
            state.view["phase"] = json!(phase);
            assert!(state.cancel_selected().is_err());
            assert!(!state.cancel_requested);
        }
    }
    #[test]
    fn cleanup_cannot_delete_another_installers_marker() {
        let root = std::env::temp_dir().join(format!("crossnode-marker-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let path = root.join(".installing");
        let owned = InstallMarker {
            path: path.clone(),
            token: "this-attempt".into(),
        };
        std::fs::write(&path, json!({"owner_token":"another-attempt"}).to_string()).unwrap();
        assert!(!remove_owned_marker(&owned));
        assert!(path.exists());
        std::fs::write(&path, json!({"owner_token":"this-attempt"}).to_string()).unwrap();
        assert!(remove_owned_marker(&owned));
        assert!(!path.exists());
        assert!(remove_owned_marker(&owned));
        assert_eq!(root.parent(), Some(std::env::temp_dir().as_path()));
        std::fs::remove_dir(root).unwrap();
    }
    #[test]
    fn check_attempt_survives_origin_changes_without_claiming_success() {
        let root =
            std::env::temp_dir().join(format!("crossnode-update-check-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        assert_eq!(previous_check(&root, 1000), None);
        save_check(&root, 800).unwrap();
        assert_eq!(previous_check(&root, 1000), Some(800));
        save_check(&root, 900).unwrap();
        assert_eq!(previous_check(&root, 1000), Some(900));
        assert_eq!(previous_check(&root, 100), None);
        std::fs::write(root.join("update-check.json"), b"invalid").unwrap();
        assert_eq!(previous_check(&root, 1000), None);
        assert_eq!(root.parent(), Some(std::env::temp_dir().as_path()));
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn updater_requires_signed_version() {
        let value: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let config: tauri_plugin_updater::Config =
            serde_json::from_value(value["plugins"]["updater"].clone()).unwrap();
        assert!(config.require_signed_version);
        assert!(!config.allow_downgrades);
    }
    #[test]
    fn only_fixed_release_assets() {
        for url in [
            "http://github.com/ATtacK030130/CrossNode/releases/download/v1/a.exe",
            "https://github.com/other/repo/releases/download/v1/a.exe",
            "https://evil.test/a.exe",
            "https://u@github.com/ATtacK030130/CrossNode/releases/download/v1/a.exe",
        ] {
            assert!(!allowed_asset(&url.parse().unwrap()));
        }
        assert!(allowed_asset(
            &"https://github.com/ATtacK030130/CrossNode/releases/download/v1/a.exe"
                .parse()
                .unwrap()
        ));
    }
    #[test]
    fn transition_fences() {
        assert!(transition_allowed("ready", &["ready", "deferred"], false));
        assert!(!transition_allowed("downloading", &["ready"], false));
        assert!(!transition_allowed("error", &["error"], true));
    }
    #[test]
    fn schema_metadata_is_required() {
        assert!(compatible_manifest(
            &json!({"schema_version":1,"min_reader_schema":1})
        ));
        for value in [
            json!({}),
            json!({"schema_version":2,"min_reader_schema":1}),
            json!({"schema_version":1,"min_reader_schema":2}),
            json!({"schema_version":"1","min_reader_schema":1}),
        ] {
            assert!(!compatible_manifest(&value));
        }
    }
    #[test]
    fn disabled_installation_never_enables_updates() {
        assert_eq!(
            disabled_reason(false, true, Some("public-key")),
            Some("DEVELOPMENT_BUILD")
        );
        assert_eq!(
            disabled_reason(true, false, Some("public-key")),
            Some("UNSUPPORTED_PLATFORM")
        );
        assert_eq!(
            disabled_reason(true, true, None),
            Some("UPDATE_KEY_MISSING")
        );
        assert_eq!(
            disabled_reason(true, true, Some(" ")),
            Some("UPDATE_KEY_MISSING")
        );
        assert_eq!(disabled_reason(true, true, Some("public-key")), None);
    }
    #[test]
    fn expired_checkpoint_cannot_install() {
        assert!(fresh_preparation(
            &json!({"result":{"expires_at":120000}}),
            1000
        ));
        assert!(!fresh_preparation(
            &json!({"result":{"expires_at":120000}}),
            116000
        ));
        assert!(!fresh_preparation(&json!({"result":{"ready":true}}), 1000));
    }
}
