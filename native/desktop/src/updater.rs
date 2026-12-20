use crate::HostProcess;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::Write,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};
const REPO: &str = "ATtacK030130/CrossNode";
const ENDPOINT: &str =
    "https://github.com/ATtacK030130/CrossNode/releases/latest/download/latest.json";
pub use crate::native_browser_pipe::HostInput;
#[cfg(test)]
use crate::native_browser_pipe::{read_frame, MAX_FRAME};
#[cfg(test)]
use std::io;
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
    replies: HashMap<String, tokio::sync::oneshot::Sender<Value>>,
    prepare_attempt_id: Option<String>,
    prepare_progress: Option<tokio::sync::mpsc::UnboundedSender<Value>>,
    prepare_cancel_requested: bool,
    capabilities_synced: bool,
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
    fn begin_prepare(&mut self) {
        self.prepare_cancel_requested = false;
        self.view["phase"] = json!("preparing");
        self.view["error"] = Value::Null;
        self.view["blockers"] = json!([]);
        self.view["cancelling"] = json!(false);
        self.view["preparation_progress"] = Value::Null;
    }
    fn request_prepare_cancel(&mut self) -> Option<String> {
        self.prepare_cancel_requested = true;
        self.view["cancelling"] = json!(true);
        self.prepare_attempt_id.clone()
    }
    // The same mutex protects cancellation and the irreversible installer transition.
    fn commit_install(&mut self, installing: &AtomicBool) -> bool {
        if self.prepare_cancel_requested {
            return false;
        }
        installing.store(true, Ordering::Release);
        self.view["phase"] = json!("installing");
        true
    }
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
                self.view["has_downloaded_package"] = json!(true);
                self.view["phase"] = json!("ready");
            }
            Err(()) => {
                self.view["has_downloaded_package"] = json!(false);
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
                self.view["has_downloaded_package"] = json!(false);
                self.view["error"] = Value::Null;
                self.view["blockers"] = json!([]);
                self.view["phase"] = json!("available");
            }
            Some("error") if self.bytes.is_some() => {
                self.bytes = None;
                self.view["has_downloaded_package"] = json!(false);
                self.view["error"] = Value::Null;
                self.view["blockers"] = json!([]);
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
fn valid_checkpoint_id(id: &str) -> bool {
    let Some(rest) = id.strip_prefix("update_") else {
        return false;
    };
    let core = rest.strip_suffix(".partial").unwrap_or(rest);
    !core.is_empty()
        && core.len() <= 120
        && core
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}
fn classify_prepare_outcome(
    reply: &Value,
    cancel_requested: bool,
) -> (&'static str, Value, Option<Value>) {
    if reply["ok"] == true && reply["result"]["ready"] == false {
        let blockers = reply["result"]
            .get("blockers")
            .cloned()
            .unwrap_or_else(|| json!([]));
        return ("deferred", blockers, Some(error("UPDATE_HOST_BUSY")));
    }
    let err = reply
        .get("error")
        .cloned()
        .unwrap_or_else(|| error("UPDATE_PREPARE_FAILED"));
    let cleanup_failed = err["details"]["cleanup"]["status"].as_str() == Some("failed");
    if cancel_requested && !cleanup_failed && matches!(
        err["code"].as_str(), Some("UPDATE_CANCELLED" | "UPDATE_PREPARATION_EXPIRED")
    ) {
        return ("ready", json!([]), None);
    }
    ("error", json!([]), Some(err))
}
fn cancel_release_error(reply: Option<&Value>) -> Option<Value> {
    let cleanup = reply.map(|v| &v["result"]["last_cleanup"]);
    if reply.is_some_and(|v| v["ok"] == true && v["result"]["phase"] == "idle")
        && !cleanup.is_some_and(|c| c["status"] == "failed")
    {
        return None;
    }
    Some(json!({
        "code": "UPDATE_CHECKPOINT_CLEANUP_FAILED",
        "message": "Update cancellation could not confirm cleanup and release.",
        "details": {
            "stage": "release", "retryable": false, "retry_hint": "report",
            "cleanup": cleanup.filter(|c| c["status"] == "failed").cloned().unwrap_or_else(|| json!({"status":"pending"}))
        }
    }))
}
fn timeout_error_with_cancel_reply(cancel_reply: Option<&Value>) -> Value {
    let cleanup = cancel_reply
        .and_then(|v| v.get("result"))
        .and_then(|r| r.get("last_cleanup"))
        .cloned()
        .unwrap_or_else(|| json!({"status": "pending"}));
    let retryable = cleanup["status"].as_str() == Some("removed")
        || cleanup["status"].as_str() == Some("not_needed");
    json!({
        "code": "UPDATE_PREPARE_TIMEOUT",
        "message": "Update checkpoint preparation timed out without progress.",
        "details": {
            "stage": "backup",
            "cause_code": "UPDATE_PREPARE_TIMEOUT",
            "retryable": retryable,
            "retry_hint": if retryable { "retry_now" } else { "report" },
            "cleanup": cleanup
        }
    })
}
const PREPARE_IDLE_TIMEOUT: Duration = Duration::from_secs(45);
const PREPARE_MAX_TIMEOUT: Duration = Duration::from_secs(900);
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
                view: json!({
                    "phase": if disabled().is_some() { "disabled" } else { "idle" },
                    "configured": disabled().is_none(),
                    "reason": disabled(),
                    "current_version": env!("CARGO_PKG_VERSION"),
                    "downloaded_bytes": 0,
                    "last_check_attempt_at": last_check,
                    "has_downloaded_package": false,
                    "cancelling": false,
                    "preparation_progress": null,
                    "capabilities": {
                        "cancel_prepare": false,
                        "reveal_checkpoint": false,
                        "list_orphans": false
                    }
                }),
                update: None,
                bytes: None,
                cancel: None,
                cancel_requested: false,
                replies: HashMap::new(),
                prepare_attempt_id: None,
                prepare_progress: None,
                prepare_cancel_requested: false,
                capabilities_synced: false,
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
        s.view["cancelling"] = json!(false);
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
        self.state.lock().unwrap().replies.insert(id.clone(), tx);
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
        self.state.lock().unwrap().replies.remove(&id);
        result
    }
    async fn finish_cancel(&self, app: &tauri::AppHandle, attempt_id: &str) -> Value {
        // Keep phase=preparing until the Host has released this attempt's gate.
        // The earlier user request may still be waiting for SQLite to finish.
        let reply = self
            .host_request("cancel", json!({"attempt_id":attempt_id}), Duration::from_secs(15))
            .await;
        if let Some(err) = cancel_release_error(reply.as_ref().ok()) {
            return self.publish(app, "error", Some(err));
        }
        self.publish(app, "ready", None)
    }
    async fn host_prepare_with_progress(
        &self,
        app: &tauri::AppHandle,
        id: String,
        params: Value,
    ) -> Result<Value, Value> {
        let (tx, mut rx) = tokio::sync::oneshot::channel();
        let (progress_tx, mut progress_rx) = tokio::sync::mpsc::unbounded_channel();
        let sent = {
            let mut s = self.state.lock().unwrap();
            if s.prepare_cancel_requested {
                return Err(error("UPDATE_CANCELLED"));
            }
            s.replies.insert(id.clone(), tx);
            s.prepare_attempt_id = Some(id.clone());
            s.prepare_progress = Some(progress_tx);
            // Queue the request before a concurrent cancel can observe its id.
            self.input.write(
                json!({"native_update":1,"type":"request","id":id,"method":"prepare","params":params}),
            )
        };
        let result = if sent.is_err() {
            Err(error("UPDATE_HOST_UNAVAILABLE"))
        } else {
            let started = Instant::now();
            let mut last_activity = started;
            loop {
                let remaining_total = PREPARE_MAX_TIMEOUT.saturating_sub(started.elapsed());
                let remaining_idle = PREPARE_IDLE_TIMEOUT.saturating_sub(last_activity.elapsed());
                let wait = remaining_total.min(remaining_idle);
                if wait.is_zero() {
                    break Err(error("UPDATE_PREPARE_TIMEOUT"));
                }
                tokio::select! {
                    biased;
                    reply = &mut rx => {
                        break match reply {
                            Ok(v) => Ok(v),
                            Err(_) => Err(error("UPDATE_HOST_UNAVAILABLE")),
                        };
                    }
                    Some(prog) = progress_rx.recv() => {
                        last_activity = Instant::now();
                        let snapshot = {
                            let mut s = self.state.lock().unwrap();
                            if s.prepare_attempt_id.as_deref() == Some(id.as_str()) {
                                s.view["preparation_progress"] = prog;
                                Some(s.view.clone())
                            } else {
                                None
                            }
                        };
                        if let Some(v) = snapshot {
                            let _ = app.emit_to("main", "crossnode:update", v);
                        }
                    }
                    _ = tokio::time::sleep(wait) => {
                        break Err(error("UPDATE_PREPARE_TIMEOUT"));
                    }
                }
            }
        };
        {
            let mut s = self.state.lock().unwrap();
            s.replies.remove(&id);
            if s.prepare_attempt_id.as_deref() == Some(id.as_str()) {
                s.prepare_attempt_id = None;
                s.prepare_progress = None;
                s.view["preparation_progress"] = Value::Null;
            }
        }
        result
    }
    pub fn response(&self, message: Value) {
        let Some(id) = message["id"].as_str() else {
            return;
        };
        let tx = self.state.lock().unwrap().replies.remove(id);
        if let Some(tx) = tx {
            let _ = tx.send(message);
        }
    }
    pub fn progress(&self, message: Value) {
        let Some(id) = message["id"].as_str() else {
            return;
        };
        let Some(progress) = message.get("progress").cloned() else {
            return;
        };
        let tx = {
            let s = self.state.lock().unwrap();
            if s.prepare_attempt_id.as_deref() == Some(id) {
                s.prepare_progress.clone()
            } else {
                None
            }
        };
        if let Some(tx) = tx {
            let _ = tx.send(progress);
        }
    }
    async fn sync_capabilities(&self) {
        let already = self.state.lock().unwrap().capabilities_synced;
        if already {
            return;
        }
        if let Ok(reply) = self
            .host_request("status", json!({}), Duration::from_secs(3))
            .await
        {
            if reply["ok"] == true {
                let caps = &reply["result"]["capabilities"];
                let mut s = self.state.lock().unwrap();
                s.view["capabilities"] = json!({
                    "cancel_prepare": caps["cancel_prepare"] == true,
                    "reveal_checkpoint": caps["reveal_checkpoint"] == true,
                    "list_orphans": caps["list_orphans"] == true,
                });
                s.capabilities_synced = true;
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
pub fn progress(app: &tauri::AppHandle, message: Value) {
    if let Some(s) = app.try_state::<Updates>() {
        s.progress(message);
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
pub async fn update_status(
    w: tauri::Webview,
    state: tauri::State<'_, Updates>,
) -> Result<Value, Value> {
    state.owner(&w)?;
    state.sync_capabilities().await;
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
        inner.view["has_downloaded_package"] = json!(false);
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
                inner.view["has_downloaded_package"] = json!(false);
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
pub async fn update_cancel(w: tauri::Webview, app: tauri::AppHandle) -> Result<Value, Value> {
    let s = app.state::<Updates>();
    s.owner(&w)?;
    let attempt_id = {
        let mut inner = s.state.lock().unwrap();
        if inner.view["phase"] == "preparing" {
            inner.request_prepare_cancel()
        } else {
            inner.cancel_selected()?;
            None
        }
    };
    let snapshot = s.publish_current(&app);
    if let Some(id) = attempt_id {
        let _ = s
            .host_request("cancel", json!({"attempt_id":id}), Duration::from_secs(15))
            .await;
        return Ok(s.publish_current(&app));
    }
    Ok(snapshot)
}
#[tauri::command]
pub async fn update_install(w: tauri::Webview, app: tauri::AppHandle) -> Result<Value, Value> {
    let s = app.state::<Updates>();
    s.owner(&w)?;
    s.sync_capabilities().await;
    {
        if let Some(r) = disabled() {
            return Err(error(r));
        }
        let mut inner = s.state.lock().unwrap();
        let phase = inner.view["phase"].as_str().unwrap_or("");
        let can_retry_error = phase == "error" && inner.bytes.is_some();
        if !can_retry_error
            && !transition_allowed(
                phase,
                &["ready", "deferred"],
                s.installing.load(Ordering::Acquire),
            )
        {
            return Err(error("UPDATE_BUSY"));
        }
        if s.installing.load(Ordering::Acquire) {
            return Err(error("UPDATE_BUSY"));
        }
        inner.begin_prepare();
    }
    s.publish_current(&app);
    let (version, schema_version) = {
        let inner = s.state.lock().unwrap();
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
        (version, schema_version)
    };
    let attempt_id = uuid::Uuid::new_v4().to_string();
    let reply = match s
        .host_prepare_with_progress(
            &app,
            attempt_id.clone(),
            json!({"version":version,"schema_version":schema_version}),
        )
        .await
    {
        Ok(v) => v,
        // Cancelled before queueing prepare: there is no Host lease to release.
        Err(e) if e["code"] == "UPDATE_CANCELLED" => return Ok(s.publish(&app, "ready", None)),
        Err(e) => {
            let cancel_reply = s
                .host_request("cancel", json!({}), Duration::from_secs(15))
                .await
                .ok();
            let err_payload = if e["code"].as_str() == Some("UPDATE_PREPARE_TIMEOUT") {
                timeout_error_with_cancel_reply(cancel_reply.as_ref())
            } else {
                e
            };
            return Ok(s.publish(&app, "error", Some(err_payload)));
        }
    };
    if reply["ok"] != true || reply["result"]["ready"] != true {
        let cancel_requested = s.state.lock().unwrap().prepare_cancel_requested;
        let (next_phase, blockers, err_val) = classify_prepare_outcome(&reply, cancel_requested);
        if next_phase == "ready" {
            return Ok(s.finish_cancel(&app, &attempt_id).await);
        }
        s.state.lock().unwrap().view["blockers"] = blockers;
        return Ok(s.publish(&app, next_phase, err_val));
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
    if !s.state.lock().unwrap().commit_install(&s.installing) {
        s.clear_marker();
        return Ok(s.finish_cancel(&app, &attempt_id).await);
    }
    s.publish_current(&app);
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
        inner.view["has_downloaded_package"] = json!(false);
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
#[tauri::command]
pub async fn update_reveal_checkpoint(
    w: tauri::Webview,
    state: tauri::State<'_, Updates>,
    checkpoint_id: String,
) -> Result<Value, Value> {
    state.owner(&w)?;
    if !valid_checkpoint_id(&checkpoint_id) {
        return Ok(json!({"ok": false, "error": error("INVALID_CHECKPOINT_ID")}));
    }
    let reply = match state
        .host_request(
            "resolve_checkpoint",
            json!({"checkpoint_id": checkpoint_id}),
            Duration::from_secs(5),
        )
        .await
    {
        Ok(v) => v,
        Err(e) => return Ok(json!({"ok": false, "error": e})),
    };
    if reply["ok"] != true {
        return Ok(json!({
            "ok": false,
            "error": reply.get("error").cloned().unwrap_or_else(|| error("NOT_FOUND"))
        }));
    }
    let Some(path_str) = reply["result"]["path"].as_str() else {
        return Ok(json!({"ok": false, "error": error("NOT_FOUND")}));
    };
    let path = std::path::PathBuf::from(path_str);
    let is_valid_dir = std::fs::symlink_metadata(&path)
        .map(|m| m.is_dir() && !m.file_type().is_symlink())
        .unwrap_or(false)
        && path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            == Some("update-checkpoints");
    if !is_valid_dir {
        return Ok(json!({"ok": false, "error": error("UPDATE_STATE_UNSAFE")}));
    }
    #[cfg(target_os = "windows")]
    {
        let status = std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", path.display()))
            .spawn();
        if status.is_err() {
            return Ok(json!({"ok": false, "error": error("REVEAL_FAILED")}));
        }
    }
    Ok(json!({"ok": true}))
}
#[tauri::command]
pub async fn update_list_orphans(
    w: tauri::Webview,
    state: tauri::State<'_, Updates>,
) -> Result<Value, Value> {
    state.owner(&w)?;
    match state
        .host_request("list_orphans", json!({}), Duration::from_secs(5))
        .await
    {
        Ok(reply) if reply["ok"] == true => {
            Ok(reply["result"].get("orphans").cloned().unwrap_or_else(|| json!([])))
        }
        _ => Ok(json!([])),
    }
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
            replies: HashMap::new(),
            prepare_attempt_id: None,
            prepare_progress: None,
            prepare_cancel_requested: false,
            capabilities_synced: false,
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
        let (input, receiver) = HostInput::test_queue();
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
    fn preparation_cancel_wins_before_dispatch_and_after_a_ready_reply() {
        let mut state = downloading();
        let installing = AtomicBool::new(false);
        state.begin_prepare();
        assert_eq!(state.request_prepare_cancel(), None);
        assert!(!state.commit_install(&installing));
        state.begin_prepare();
        state.prepare_attempt_id = Some("attempt-2".into());
        assert_eq!(state.request_prepare_cancel().as_deref(), Some("attempt-2"));
        state.prepare_attempt_id = None;
        assert!(!state.commit_install(&installing));
        assert!(!installing.load(Ordering::Acquire));
        state.begin_prepare();
        assert!(state.commit_install(&installing));
        assert!(installing.load(Ordering::Acquire));
        assert_eq!(state.view["phase"], "installing");
        assert!(state.cancel_selected().is_err());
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
    #[test]
    fn prepare_outcome_splits_blockers_from_errors_and_cancel() {
        let (phase, blockers, err) = classify_prepare_outcome(
            &json!({"ok":true,"result":{"ready":false,"blockers":[{"code":"ACTIVE_SESSION","count":1,"message":"busy"}]}}),
            false,
        );
        assert_eq!(phase, "deferred");
        assert_eq!(blockers.as_array().unwrap().len(), 1);
        assert_eq!(err.unwrap()["code"], "UPDATE_HOST_BUSY");

        let (phase, blockers, err) = classify_prepare_outcome(
            &json!({"ok":false,"error":{"code":"UPDATE_CHECKPOINT_VERIFY_FAILED","message":"failed","details":{"stage":"checksum","cause_code":"ENOSPC","cleanup":{"status":"removed"}}}}),
            false,
        );
        assert_eq!(phase, "error");
        assert!(blockers.as_array().unwrap().is_empty());
        assert_eq!(err.unwrap()["details"]["cause_code"], "ENOSPC");

        let (phase, _, err) = classify_prepare_outcome(
            &json!({"ok":false,"error":{"code":"UPDATE_CANCELLED","message":"cancelled","details":{"cleanup":{"status":"removed"}}}}),
            true,
        );
        assert_eq!(phase, "ready");
        assert!(err.is_none());

        let (phase, _, err) = classify_prepare_outcome(
            &json!({"ok":false,"error":{"code":"UPDATE_CANCELLED","message":"cancelled","details":{"cleanup":{"status":"failed","residual_paths":["C:\\x"]}}}}),
            true,
        );
        assert_eq!(phase, "error");
        assert_eq!(err.unwrap()["details"]["cleanup"]["status"], "failed");
    }
    #[test]
    fn cancellation_only_returns_ready_after_confirmed_release() {
        let released = json!({"ok":true,"result":{"phase":"idle"}});
        assert!(cancel_release_error(Some(&released)).is_none());
        let failed = json!({"ok":true,"result":{"phase":"idle","last_cleanup":{"status":"failed","residual_paths":["x"]}}});
        assert_eq!(cancel_release_error(Some(&failed)).unwrap()["details"]["cleanup"]["residual_paths"][0], "x");
        for reply in [None, Some(&json!({"ok":false})), Some(&json!({"ok":true,"result":{"phase":"checking"}}))] {
            assert_eq!(cancel_release_error(reply).unwrap()["details"]["cleanup"]["status"], "pending");
        }
    }
    #[test]
    fn checkpoint_id_validation_rejects_traversal() {
        assert!(valid_checkpoint_id("update_abc-123"));
        assert!(valid_checkpoint_id("update_abc-123.partial"));
        assert!(!valid_checkpoint_id("../update_abc"));
        assert!(!valid_checkpoint_id("update_abc/nested"));
        assert!(!valid_checkpoint_id("random_dir"));
    }
}
