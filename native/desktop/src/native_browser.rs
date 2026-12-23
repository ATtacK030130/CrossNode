use super::native_browser_pipe::HostInput;
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet, VecDeque},
    fs, io,
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        mpsc,
    },
    time::Duration,
};
use tauri::{LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl};
use webview2_com::{
    BasicAuthenticationRequestedEventHandler, CallDevToolsProtocolMethodCompletedHandler,
    DevToolsProtocolEventReceivedEventHandler, DownloadStartingEventHandler,
    FocusChangedEventHandler, Microsoft::Web::WebView2::Win32::*, PermissionRequestedEventHandler,
    RasterizationScaleChangedEventHandler, WebResourceRequestedEventHandler,
    ZoomFactorChangedEventHandler, take_pwstr,
};
use windows::Win32::Foundation::{
    ERROR_ACCESS_DENIED, ERROR_DIR_NOT_EMPTY, ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION, HWND,
    RECT, WIN32_ERROR,
};
use windows::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE,
};
use windows::core::{HSTRING, Interface, PWSTR};

#[derive(Debug, Clone)]
pub struct NativeError {
    pub code: String,
    pub message: String,
}
impl NativeError {
    fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}
fn native_error(_: impl std::fmt::Display) -> NativeError {
    NativeError::new(
        "NATIVE_BROWSER_ERROR",
        "The native browser operation failed.",
    )
}
fn text(value: &Value, key: &str) -> Result<String, NativeError> {
    value[key]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 512 && !s.chars().any(char::is_control))
        .map(str::to_owned)
        .ok_or_else(|| {
            NativeError::new(
                "INVALID_REQUEST",
                "A required browser identifier is invalid.",
            )
        })
}
fn profile_slot(value: &Value) -> Result<&str, NativeError> {
    value
        .as_str()
        .filter(|slot| {
            slot.len() == 32 && slot.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        })
        .ok_or_else(|| NativeError::new("INVALID_REQUEST", "Invalid owner browser profile slot."))
}
fn create_profile_slot<'a>(value: &'a Value, mode: &str) -> Result<Option<&'a str>, NativeError> {
    if value.is_null() {
        return Ok(None);
    }
    if mode != "public_web" {
        return Err(NativeError::new(
            "INVALID_REQUEST",
            "Owner profiles are only available for public web pages.",
        ));
    }
    profile_slot(value).map(Some)
}
fn profile_busy() -> NativeError {
    NativeError::new(
        "BROWSER_PROFILE_BUSY",
        "The browser profile is in use. Close its pages and retry after cleanup finishes.",
    )
}
fn is_loopback_host(url: &tauri::Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    let trimmed = host.trim_start_matches('[').trim_end_matches(']');
    trimmed
        .parse::<std::net::IpAddr>()
        .is_ok_and(|ip| ip.is_loopback())
}

fn is_exact_service_origin(url: &tauri::Url, service_origin: Option<&str>) -> bool {
    let mut normalized = url.clone();
    if normalized.scheme() == "ws" {
        let _ = normalized.set_scheme("http");
    } else if normalized.scheme() == "wss" {
        let _ = normalized.set_scheme("https");
    }
    service_origin.is_some_and(|origin| normalized.origin().ascii_serialization() == origin)
}

fn resource_url_allowed(
    url: &tauri::Url,
    mode: &str,
    service_origin: Option<&str>,
    has_proxy: bool,
) -> bool {
    if url.as_str() == "about:blank" || matches!(url.scheme(), "data" | "blob") {
        return true;
    }
    if !matches!(url.scheme(), "http" | "https" | "ws" | "wss")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return false;
    }
    if mode == "public_web" {
        return true;
    } // The authenticated proxy pins public destination addresses.
    if mode != "service" {
        return false;
    }
    if is_exact_service_origin(url, service_origin) {
        return true;
    }
    // Only when backed by the authenticated loopback policy proxy (`--proxy-server` +
    // `--proxy-bypass-list=<-loopback>`): allow loopback subresources/WebSockets to reach
    // the proxy, which enforces control-port guards and same-project ownership.
    has_proxy
        && service_origin
            .and_then(|origin| tauri::Url::parse(origin).ok())
            .is_some_and(|origin| {
                matches!(origin.scheme(), "http" | "https") && is_loopback_host(&origin)
            })
        && is_loopback_host(url)
}

fn navigation_url_allowed(url: &tauri::Url, mode: &str, service_origin: Option<&str>) -> bool {
    if url.as_str() == "about:blank" {
        return true;
    }
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return false;
    }
    match mode {
        "public_web" => true,
        "service" => is_exact_service_origin(url, service_origin),
        _ => false,
    }
}
#[derive(Clone, PartialEq)]
struct Binding {
    project_id: String,
    target: Value,
}
impl Binding {
    fn parse(value: &Value) -> Result<Self, NativeError> {
        let project_id = text(value, "project_id")?;
        let kind = text(&value["target"], "kind")?;
        let id = text(&value["target"], "id")?;
        if !matches!(kind.as_str(), "conversation" | "team_conversation") {
            return Err(NativeError::new(
                "INVALID_REQUEST",
                "Invalid task browser target.",
            ));
        }
        Ok(Self {
            project_id,
            target: json!({"kind":kind,"id":id}),
        })
    }
}
#[derive(Clone)]
struct Proxy {
    origin: String,
    username: String,
    password: String,
}
#[derive(Clone)]
struct Attachment {
    mount_id: String,
    window_label: String,
    epoch: u64,
    sequence: u64,
    visible: bool,
}
struct Surface {
    id: String,
    label: String,
    binding: Binding,
    profile: PathBuf,
    owner_profile: Option<String>,
    proxy: Option<Proxy>,
    attachment: Mutex<Option<Attachment>>,
    retired: Mutex<(HashSet<String>, VecDeque<String>)>,
    focused: AtomicBool,
    input_epoch: AtomicU64,
    closed: AtomicBool,
    presented: AtomicBool,
    navigation_mode: String,
    service_origin: Option<String>,
    geometry: Mutex<(f64, f64, f64)>,
    target_id: Mutex<Option<String>>,
}
impl Surface {
    fn lease(&self) -> Result<Value, NativeError> {
        if self.closed.load(Ordering::Acquire) {
            return Err(NativeError::new("BROWSER_CLOSED", "Browser closed."));
        }
        if self.focused.load(Ordering::Acquire) {
            return Err(NativeError::new(
                "BROWSER_OWNER_CONTROLLED",
                "The user is interacting with this browser.",
            ));
        }
        let (width, height, dpr) = *self.geometry.lock().map_err(native_error)?;
        Ok(
            json!({"input_epoch":self.input_epoch.load(Ordering::Acquire),"focused":false,"width":width,"height":height,"device_scale_factor":dpr}),
        )
    }
    fn retire(&self, mount: &str) {
        if let Ok(mut retired) = self.retired.lock() {
            if retired.0.insert(mount.into()) {
                retired.1.push_back(mount.into());
            }
            while retired.1.len() > 512 {
                if let Some(old) = retired.1.pop_front() {
                    retired.0.remove(&old);
                }
            }
        }
    }
}
#[derive(Default)]
struct ProfileActivity {
    // A cancelled create can outlive its entry in surfaces while add_child is running.
    opening: HashMap<String, String>,
    clearing: HashSet<String>,
}
pub struct NativeBrowsers {
    owner_origin: String,
    profile_root: PathBuf,
    profile_cleanup: Mutex<Vec<std::thread::JoinHandle<()>>>,
    input: HostInput,
    surfaces: Mutex<HashMap<String, Arc<Surface>>>,
    epoch: AtomicU64,
    presentation: Mutex<()>,
    lifecycle: Mutex<ProfileActivity>,
    cancelled: Mutex<(HashSet<String>, VecDeque<String>)>,
    in_flight: AtomicUsize,
    closed: AtomicBool,
}
impl NativeBrowsers {
    pub fn new(owner_url: &tauri::Url, profile_root: PathBuf, input: HostInput) -> Self {
        Self {
            owner_origin: owner_url.origin().ascii_serialization(),
            profile_root,
            profile_cleanup: Mutex::new(Vec::new()),
            input,
            surfaces: Mutex::new(HashMap::new()),
            epoch: AtomicU64::new(0),
            presentation: Mutex::new(()),
            lifecycle: Mutex::default(),
            cancelled: Mutex::new((HashSet::new(), VecDeque::new())),
            in_flight: AtomicUsize::new(0),
            closed: AtomicBool::new(false),
        }
    }
    fn get(&self, id: &str) -> Result<Arc<Surface>, NativeError> {
        self.surfaces
            .lock()
            .map_err(native_error)?
            .get(id)
            .cloned()
            .filter(|s| !s.closed.load(Ordering::Acquire))
            .ok_or_else(|| NativeError::new("BROWSER_CLOSED", "Native browser is unavailable."))
    }
    fn owner(&self, source: &Webview) -> Result<(), NativeError> {
        if !matches!(source.label(), "main" | "browser-dock")
            || source.window().label() != source.label()
            || source
                .url()
                .map_err(native_error)?
                .origin()
                .ascii_serialization()
                != self.owner_origin
        {
            return Err(NativeError::new(
                "SCOPE_DENIED",
                "Only the Owner interface can attach native browser views.",
            ));
        }
        Ok(())
    }
    fn page(app: &tauri::AppHandle, surface: &Surface) -> Result<Webview, NativeError> {
        app.get_webview(&surface.label)
            .ok_or_else(|| NativeError::new("BROWSER_CLOSED", "Native browser surface closed."))
    }
    fn owner_profile_root(&self) -> PathBuf {
        self.profile_root.with_file_name("owner-browser-profiles")
    }
    fn clear_profile(&self, params: &Value) -> Result<Value, NativeError> {
        let slot = profile_slot(&params["owner_profile"])?;
        {
            let mut activity = self.lifecycle.lock().map_err(native_error)?;
            if activity.opening.values().any(|s| s == slot)
                || self
                    .surfaces
                    .lock()
                    .map_err(native_error)?
                    .values()
                    .any(|s| s.owner_profile.as_deref() == Some(slot))
                || !activity.clearing.insert(slot.to_owned())
            {
                return Err(profile_busy());
            }
        }
        let result = remove_owner_profile(&self.owner_profile_root(), slot);
        self.lifecycle
            .lock()
            .map_err(native_error)?
            .clearing
            .remove(slot);
        result?;
        Ok(json!({"cleared":true,"owner_profile":slot}))
    }
    fn create(&self, app: &tauri::AppHandle, params: Value) -> Result<Value, NativeError> {
        if self.closed.load(Ordering::Acquire) {
            return Err(NativeError::new(
                "NATIVE_BROWSER_CLOSED",
                "Native browser host is closing.",
            ));
        }
        let id = text(&params, "browser_id")?;
        let binding = Binding::parse(&params)?;
        let width = params["width"]
            .as_f64()
            .unwrap_or(1280.0)
            .clamp(240.0, 3840.0);
        let height = params["height"]
            .as_f64()
            .unwrap_or(800.0)
            .clamp(180.0, 2160.0);
        let mode = text(&params, "navigation_mode")?;
        if !matches!(mode.as_str(), "service" | "public_web") {
            return Err(NativeError::new(
                "INVALID_REQUEST",
                "Unknown browser navigation mode.",
            ));
        }
        let origin = params["origin"]
            .as_str()
            .and_then(|s| tauri::Url::parse(s).ok())
            .map(|u| u.origin());
        if mode == "service" && origin.is_none() {
            return Err(NativeError::new(
                "INVALID_REQUEST",
                "A local browser requires its service origin.",
            ));
        }
        // WebView2 environment overrides must not merge an isolated Page with the
        // Owner profile or replace the authenticated network policy proxy.
        for name in [
            "WEBVIEW2_USER_DATA_FOLDER",
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER",
        ] {
            if std::env::var_os(name).is_some() {
                return Err(NativeError::new(
                    "NATIVE_ENVIRONMENT_OVERRIDE",
                    "A global WebView2 override prevents browser isolation.",
                ));
            }
        }
        let proxy =
            if mode == "public_web" || params.get("proxy").is_some_and(|value| !value.is_null()) {
                let raw = text(&params["proxy"], "server")?;
                let parsed = tauri::Url::parse(&raw).map_err(native_error)?;
                if parsed.scheme() != "http"
                    || parsed.host_str() != Some("127.0.0.1")
                    || parsed.port().is_none()
                    || !parsed.username().is_empty()
                    || parsed.password().is_some()
                    || parsed.query().is_some()
                    || parsed.fragment().is_some()
                {
                    return Err(NativeError::new(
                        "SCOPE_DENIED",
                        "Native browsing requires its authenticated loopback policy proxy.",
                    ));
                }
                Some(Proxy {
                    origin: parsed.origin().ascii_serialization(),
                    username: text(&params["proxy"], "username")?,
                    password: text(&params["proxy"], "password")?,
                })
            } else {
                None
            };
        let leaf = uuid::Uuid::new_v4().simple().to_string();
        let label = format!("native-page-{leaf}");
        let owner_profile = create_profile_slot(&params["owner_profile"], &mode)?;
        let profile = match owner_profile {
            Some(slot) => self.owner_profile_root().join(slot),
            None => self.profile_root.join(&leaf),
        };
        let surface = Arc::new(Surface {
            id: id.clone(),
            label: label.clone(),
            binding,
            profile: profile.clone(),
            owner_profile: owner_profile.map(str::to_owned),
            proxy: proxy.clone(),
            attachment: Mutex::new(None),
            retired: Mutex::new((HashSet::new(), VecDeque::new())),
            focused: AtomicBool::new(false),
            input_epoch: AtomicU64::new(0),
            closed: AtomicBool::new(false),
            presented: AtomicBool::new(false),
            navigation_mode: mode.clone(),
            service_origin: origin.as_ref().map(|origin| origin.ascii_serialization()),
            geometry: Mutex::new((width, height, 1.0)),
            target_id: Mutex::new(None),
        });
        {
            let mut activity = self.lifecycle.lock().map_err(native_error)?;
            let mut surfaces = self.surfaces.lock().map_err(native_error)?;
            if self.closed.load(Ordering::Acquire)
                || self.cancelled.lock().map_err(native_error)?.0.contains(&id)
            {
                return Err(NativeError::new(
                    "BROWSER_CLOSED",
                    "Browser creation was cancelled.",
                ));
            }
            if surfaces.contains_key(&id) {
                return Err(NativeError::new(
                    "ALREADY_EXISTS",
                    "Browser identifier already exists.",
                ));
            }
            if surfaces.len() >= 16 {
                return Err(NativeError::new("BUSY", "Native browser capacity reached."));
            }
            if let Some(slot) = owner_profile {
                if activity.clearing.contains(slot) {
                    return Err(profile_busy());
                }
                activity.opening.insert(id.clone(), slot.to_owned());
            } else {
                fs::create_dir_all(&profile).map_err(native_error)?;
            }
            surfaces.insert(id.clone(), surface.clone());
        }
        let result = (|| {
            if surface.closed.load(Ordering::Acquire) {
                return Err(NativeError::new(
                    "BROWSER_CLOSED",
                    "Browser creation was cancelled.",
                ));
            }
            let _profile_dirs = if owner_profile.is_some() {
                let root = self.owner_profile_root();
                fs::create_dir_all(&root).map_err(native_error)?;
                let parent = open_profile_dir(&root).map_err(native_error)?;
                fs::create_dir_all(&profile).map_err(native_error)?;
                Some((parent, open_profile_dir(&profile).map_err(native_error)?))
            } else {
                None
            };
            let main = app
                .get_window("main")
                .ok_or_else(|| NativeError::new("NATIVE_BROWSER_CLOSED", "Main window closed."))?;
            let baseline = "--disable-features=CalculateNativeWinOcclusion --disable-quic --force-webrtc-ip-handling-policy=disable_non_proxied_udp --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";
            let args = match &proxy {
                Some(proxy) => format!(
                    "--proxy-server={} --proxy-bypass-list=<-loopback> {baseline}",
                    proxy.origin
                ),
                None => baseline.into(),
            };
            let mode = mode.clone();
            let navigation_origin = surface.service_origin.clone();
            let title_input = self.input.clone();
            let title_id = id.clone();
            let page = main
                .add_child(
                    tauri::webview::WebviewBuilder::new(
                        &label,
                        WebviewUrl::External("about:blank".parse().unwrap()),
                    )
                    .data_directory(profile)
                    .additional_browser_args(&args)
                    .disable_drag_drop_handler()
                    .on_document_title_changed(move |_, title| {
                        let title: String = title.chars().take(500).collect();
                        title_input.event(Some(&title_id), "title", json!({"title": title}));
                    })
                    .on_navigation(move |url| {
                        navigation_url_allowed(url, &mode, navigation_origin.as_deref())
                    })
                    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny),
                    LogicalPosition::new(-10000.0, -10000.0),
                    LogicalSize::new(width, height),
                )
                .map_err(native_error)?;
            // A cancelled add_child may already have lost its surface registration.
            // Close that page directly before any fallible initialization, including parking.
            if surface.closed.load(Ordering::Acquire) {
                if page.close().is_err() && owner_profile.is_some() {
                    self.surfaces
                        .lock()
                        .map_err(native_error)?
                        .insert(id.clone(), surface.clone());
                }
                return Err(NativeError::new(
                    "BROWSER_CLOSED",
                    "Browser creation was cancelled.",
                ));
            }
            park_page(&page)?;
            bind_com(&page, surface.clone(), self.input.clone())?;
            let target = call_cdp(
                &page,
                surface.clone(),
                "Target.getTargetInfo".into(),
                json!({}),
                None,
                "system".into(),
                None,
            )?;
            let version = call_cdp(
                &page,
                surface.clone(),
                "Browser.getVersion".into(),
                json!({}),
                None,
                "system".into(),
                None,
            )?;
            let target_id = target["targetInfo"]["targetId"]
                .as_str()
                .ok_or_else(|| {
                    NativeError::new("NATIVE_CDP_ERROR", "Native Page has no target identifier.")
                })?
                .to_owned();
            *surface.target_id.lock().map_err(native_error)? = Some(target_id.clone());
            // Advertise only after all-source native checks and this page's policy proxy
            // are installed. Hosts keep their route fallback for older desktop binaries.
            Ok(
                json!({"browser_id":id,"target_id":target_id,"browser_version":version["product"],"browser_version_info":version,"width":width,"height":height,"device_scale_factor":main.scale_factor().unwrap_or(1.0),
                "owner_profile":owner_profile,"resource_policy":surface.proxy.as_ref().map(|_|"native-proxy-v1")}),
            )
        })();
        if result.is_err() {
            let _ = self.close(app, &id);
        }
        if owner_profile.is_some() {
            self.lifecycle
                .lock()
                .map_err(native_error)?
                .opening
                .remove(&id);
        }
        result
    }
    fn close(&self, app: &tauri::AppHandle, id: &str) -> Result<Value, NativeError> {
        let _presentation = self.presentation.lock().map_err(native_error)?;
        let surface = {
            let _lifecycle = self.lifecycle.lock().map_err(native_error)?;
            let mut cancelled = self.cancelled.lock().map_err(native_error)?;
            if cancelled.0.insert(id.into()) {
                cancelled.1.push_back(id.into());
            }
            while cancelled.1.len() > 4096 {
                if let Some(old) = cancelled.1.pop_front() {
                    cancelled.0.remove(&old);
                }
            }
            self.surfaces.lock().map_err(native_error)?.get(id).cloned()
        };
        if let Some(surface) = surface {
            surface.closed.store(true, Ordering::Release);
            if let Ok(page) = Self::page(app, &surface) {
                let _ = return_focus_to_owner(app, &page);
                let label = surface.label.clone();
                let _ = page.with_webview(move |_| {
                    BINDINGS.with(|all| {
                        all.borrow_mut().remove(&label);
                    })
                });
                let closed = page.close();
                // A failed close must keep a live profile busy and allow native.close to retry.
                if surface.owner_profile.is_some() {
                    closed.map_err(native_error)?;
                }
            }
            self.surfaces.lock().map_err(native_error)?.remove(id);
            if surface.owner_profile.is_none() {
                let mut cleanup = self.profile_cleanup.lock().map_err(native_error)?;
                cleanup.retain(|task| !task.is_finished());
                cleanup.push(cleanup_profile(
                    self.profile_root.clone(),
                    surface.profile.clone(),
                ));
            }
            self.input.event(Some(id), "closed", json!({}));
        }
        Ok(json!({"closed":true}))
    }
    fn apply_view(
        &self,
        app: &tauri::AppHandle,
        source: &Webview,
        request: Value,
    ) -> Result<Value, NativeError> {
        self.owner(source)?;
        let _presentation = self.presentation.lock().map_err(native_error)?;
        let id = text(&request, "browser_id")?;
        let surface = self.get(&id)?;
        if surface.binding != Binding::parse(&request)? {
            return Err(NativeError::new(
                "SCOPE_DENIED",
                "Browser belongs to another task.",
            ));
        }
        let mount = text(&request, "mount_id")?;
        let sequence = request["sequence"]
            .as_u64()
            .ok_or_else(|| NativeError::new("INVALID_REQUEST", "Mount sequence is required."))?;
        let visible = request["visible"].as_bool().unwrap_or(false);
        let window = source.window();
        let rect = &request["rect"];
        let number = |key: &str| {
            rect[key]
                .as_f64()
                .filter(|n| n.is_finite())
                .ok_or_else(|| NativeError::new("INVALID_REQUEST", "Browser rectangle is invalid."))
        };
        let (x, y, width, height) = (
            number("x")?,
            number("y")?,
            number("width")?,
            number("height")?,
        );
        if x < 0.0 || y < 0.0 || width < 0.0 || height < 0.0 || width > 10000.0 || height > 10000.0
        {
            return Err(NativeError::new(
                "INVALID_REQUEST",
                "Browser rectangle is outside the view.",
            ));
        }
        let mut attachment = surface.attachment.lock().map_err(native_error)?;
        if surface
            .retired
            .lock()
            .map_err(native_error)?
            .0
            .contains(&mount)
        {
            return Err(NativeError::new(
                "STALE_BROWSER_VIEW",
                "This browser mount has been replaced.",
            ));
        }
        if let Some(old) = attachment.as_ref() {
            if old.mount_id == mount && old.window_label != source.label() {
                return Err(NativeError::new(
                    "SCOPE_DENIED",
                    "Browser mount belongs to another window.",
                ));
            }
            if old.mount_id == mount && sequence <= old.sequence {
                return Ok(view_result(&surface, old));
            }
            if old.mount_id != mount {
                surface.retire(&old.mount_id);
            }
        }
        let epoch = attachment
            .as_ref()
            .filter(|old| old.mount_id == mount)
            .map(|old| old.epoch)
            .unwrap_or_else(|| self.epoch.fetch_add(1, Ordering::AcqRel) + 1);
        let page = Self::page(app, &surface)?;
        // Hide older surfaces in this host before presenting the new one.
        let others: Vec<_> = self
            .surfaces
            .lock()
            .map_err(native_error)?
            .values()
            .filter(|other| other.id != id)
            .cloned()
            .collect();
        if visible {
            for other in others {
                if let Ok(mut slot) = other.attachment.lock() {
                    if let Some(old) = slot.as_mut() {
                        if old.window_label == source.label() && old.visible {
                            if let Ok(page) = Self::page(app, &other) {
                                park_surface(app, &page, &other, &self.input)?;
                            }
                            old.visible = false;
                        }
                    }
                }
            }
        }
        if page.window().label() != source.label() {
            park_surface(app, &page, &surface, &self.input)?;
            page.reparent(&window).map_err(native_error)?;
        }
        let viewport = window.inner_size().map_err(native_error)?;
        let scale = window.scale_factor().map_err(native_error)?;
        let owner_dpr = request["device_pixel_ratio"]
            .as_f64()
            .filter(|value| value.is_finite() && (0.5..=8.0).contains(value))
            .unwrap_or(scale);
        let width = width.min((f64::from(viewport.width) / owner_dpr - x).max(0.0));
        let height = height.min((f64::from(viewport.height) / owner_dpr - y).max(0.0));
        let visible = visible && width >= 1.0 && height >= 1.0;
        surface.presented.store(visible, Ordering::Release);
        if visible {
            page.set_bounds(tauri::Rect {
                position: tauri::PhysicalPosition::new(
                    (x * owner_dpr).round() as i32,
                    (y * owner_dpr).round() as i32,
                )
                .into(),
                size: tauri::PhysicalSize::new(
                    (width * owner_dpr).round() as u32,
                    (height * owner_dpr).round() as u32,
                )
                .into(),
            })
            .map_err(native_error)?;
            page.show().map_err(native_error)?;
        } else {
            park_surface(app, &page, &surface, &self.input)?;
        }
        let next = Attachment {
            mount_id: mount,
            window_label: source.label().into(),
            epoch,
            sequence,
            visible,
        };
        let result = view_result(&surface, &next);
        *attachment = Some(next);
        drop(attachment);
        let entry = surface.clone();
        let output = self.input.clone();
        let _ = page.with_webview(move |native| unsafe {
            let _ = report_bounds(&native.controller(), &entry, &output);
        });
        let _=source.eval(format!("window.dispatchEvent(new CustomEvent('crossnode:browser-view-state',{{detail:{{...{result},reason:'geometry'}}}}));"));
        Ok(result)
    }
    fn release_or_focus(
        &self,
        app: &tauri::AppHandle,
        source: &Webview,
        request: Value,
        focus: bool,
    ) -> Result<Value, NativeError> {
        self.owner(source)?;
        let mount = text(&request, "mount_id")?;
        let epoch = request["attachment_epoch"].as_u64().unwrap_or(0);
        let sequence = request["sequence"].as_u64().unwrap_or(0);
        let _presentation = self.presentation.lock().map_err(native_error)?;
        let surfaces: Vec<_> = self
            .surfaces
            .lock()
            .map_err(native_error)?
            .values()
            .cloned()
            .collect();
        for surface in surfaces {
            let mut slot = surface.attachment.lock().map_err(native_error)?;
            let Some(current) = slot.as_mut() else {
                continue;
            };
            if current.mount_id != mount
                || current.epoch != epoch
                || current.window_label != source.label()
            {
                continue;
            }
            if sequence < current.sequence {
                return Ok(json!({"released":false,"stale":true}));
            }
            if focus {
                if current.visible {
                    Self::page(app, &surface)?
                        .set_focus()
                        .map_err(native_error)?;
                }
                current.sequence = sequence;
                return Ok(view_result(&surface, current));
            }
            park_surface(app, &Self::page(app, &surface)?, &surface, &self.input)?;
            surface.retire(&mount);
            *slot = None;
            return Ok(json!({"released":true,"attachment_epoch":epoch,"sequence":sequence}));
        }
        Ok(json!({"released":false,"stale":true}))
    }
}
fn view_result(surface: &Surface, attachment: &Attachment) -> Value {
    json!({"browser_id":surface.id,"mount_id":attachment.mount_id,"attachment_epoch":attachment.epoch,"sequence":attachment.sequence,"visible":attachment.visible})
}
// WebView2 stays visible while parked, so logical focus flags alone cannot keep
// keystrokes out of the hidden page. Inspect actual foreground keyboard focus on
// the UI thread immediately before handing it to this window's Owner controller.
#[repr(C)]
#[derive(Default)]
struct GuiThreadInfo {
    size: u32,
    flags: u32,
    active: HWND,
    focus: HWND,
    capture: HWND,
    menu_owner: HWND,
    move_size: HWND,
    caret: HWND,
    caret_rect: RECT,
}
#[link(name = "user32")]
unsafe extern "system" {
    #[link_name = "GetGUIThreadInfo"]
    fn get_gui_thread_info(thread: u32, info: *mut GuiThreadInfo) -> i32;
    #[link_name = "GetForegroundWindow"]
    fn foreground_window() -> HWND;
    #[link_name = "GetAncestor"]
    fn window_ancestor(window: HWND, flags: u32) -> HWND;
    #[link_name = "IsChild"]
    fn is_child(parent: HWND, child: HWND) -> i32;
}
fn should_handoff_focus(
    foreground_matches: bool,
    same_owner_window: bool,
    native_has_focus: bool,
) -> bool {
    foreground_matches && same_owner_window && native_has_focus
}
fn return_focus_to_owner(app: &tauri::AppHandle, page: &Webview) -> Result<(), NativeError> {
    let window_label = page.window().label().to_owned();
    let owner = app.get_webview(&window_label).ok_or_else(|| {
        NativeError::new(
            "NATIVE_BROWSER_CLOSED",
            "The browser's Owner view is unavailable.",
        )
    })?;
    let label = page.label().to_owned();
    let (tx, rx) = mpsc::channel();
    owner
        .with_webview(move |native| unsafe {
            let result = (|| -> windows::core::Result<()> {
                let controller = BINDINGS.with(|all| {
                    all.borrow()
                        .get(&label)
                        .map(|bindings| bindings.controller.clone())
                });
                let Some(controller) = controller else {
                    return Ok(());
                };
                let mut page_parent = HWND::default();
                controller.ParentWindow(&mut page_parent)?;
                let owner_controller = native.controller();
                let mut owner_parent = HWND::default();
                owner_controller.ParentWindow(&mut owner_parent)?;
                let mut info = GuiThreadInfo {
                    size: std::mem::size_of::<GuiThreadInfo>() as u32,
                    ..Default::default()
                };
                // No foreground GUI thread means no live keyboard target to transfer.
                if get_gui_thread_info(0, &mut info) == 0 {
                    return Ok(());
                }
                let page_root = window_ancestor(page_parent, 2);
                let owner_root = window_ancestor(owner_parent, 2);
                let native_has_focus = !info.focus.0.is_null()
                    && (info.focus == page_parent || is_child(page_parent, info.focus) != 0);
                if should_handoff_focus(
                    !page_root.0.is_null() && foreground_window() == page_root,
                    page_root == owner_root,
                    native_has_focus,
                ) {
                    owner_controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC)?;
                }
                Ok(())
            })();
            let _ = tx.send(result.map_err(native_error));
        })
        .map_err(native_error)?;
    rx.recv_timeout(Duration::from_secs(5)).map_err(|_| {
        NativeError::new(
            "NATIVE_BROWSER_TIMEOUT",
            "Returning browser focus timed out.",
        )
    })?
}
fn park_surface(
    app: &tauri::AppHandle,
    page: &Webview,
    surface: &Surface,
    input: &HostInput,
) -> Result<(), NativeError> {
    return_focus_to_owner(app, page)?;
    surface.presented.store(false, Ordering::Release);
    clear_focus(surface, input);
    park_page(page)
}
fn park_page(page: &Webview) -> Result<(), NativeError> {
    // WebView2 IsVisible=false stops its compositor and can hang CDP screenshots.
    // Keep the same renderer alive outside its parent's clipped client area. It
    // occupies no visible pixels and cannot receive pointer hits or steal focus.
    page.set_position(tauri::PhysicalPosition::new(-1_000_000, -1_000_000))
        .map_err(native_error)?;
    page.show().map_err(native_error)
}
fn clear_focus(surface: &Surface, input: &HostInput) {
    if surface.focused.swap(false, Ordering::AcqRel) {
        let epoch = surface.input_epoch.fetch_add(1, Ordering::AcqRel) + 1;
        input.event(
            Some(&surface.id),
            "focus",
            json!({"focused":false,"input_epoch":epoch}),
        );
    }
}

// Inspect the directory itself, not a junction target. While held, the handle
// prevents the path being renamed out from under a child operation.
fn open_profile_dir(path: &Path) -> io::Result<fs::File> {
    let dir = fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES.0)
        .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE).0)
        .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0)
        .open(path)?;
    let metadata = dir.metadata()?;
    if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(dir)
}
fn remove_owner_profile(root: &Path, slot: &str) -> Result<(), NativeError> {
    let failed = || {
        NativeError::new(
            "BROWSER_PROFILE_CLEAR_FAILED",
            "Browser data could not be fully removed. Retry after closing the browser.",
        )
    };
    let _parent = match open_profile_dir(root) {
        Ok(dir) => dir,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(failed()),
    };
    let profile = root.join(slot);
    // WebView2 releases file locks asynchronously after the last controller closes.
    for attempt in 0..=12 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(500));
        }
        let result = match open_profile_dir(&profile) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) => Err(e),
            Ok(dir) => {
                drop(dir);
                // std removes nested links themselves without walking their targets.
                fs::remove_dir_all(&profile)
            }
        };
        if let Err(e) = result {
            match e.raw_os_error().map(|code| WIN32_ERROR(code as u32)) {
                Some(
                    ERROR_ACCESS_DENIED
                    | ERROR_SHARING_VIOLATION
                    | ERROR_LOCK_VIOLATION
                    | ERROR_DIR_NOT_EMPTY,
                ) => continue,
                _ if e.kind() == io::ErrorKind::NotFound => (),
                _ => return Err(failed()),
            }
        }
        if fs::symlink_metadata(&profile).is_err_and(|e| e.kind() == io::ErrorKind::NotFound) {
            return Ok(());
        }
    }
    Err(failed())
}
fn cleanup_profile(root: PathBuf, profile: PathBuf) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        // Only the generated browser-owned UUID leaf is eligible. Never the Owner profile.
        if profile.parent() != Some(root.as_path())
            || !profile.file_name().is_some_and(|name| {
                let s = name.to_string_lossy();
                s.len() == 32 && s.chars().all(|c| c.is_ascii_hexdigit())
            })
        {
            return;
        }
        for _ in 0..12 {
            std::thread::sleep(Duration::from_millis(500));
            let (Ok(root), Ok(target)) = (root.canonicalize(), profile.canonicalize()) else {
                return;
            };
            if target.parent() != Some(root.as_path()) || target.file_name() != profile.file_name()
            {
                return;
            }
            if std::fs::remove_dir_all(&target).is_ok() {
                return;
            }
        }
    })
}

const CDP_EVENTS: &[&str] = &[
    "Target.attachedToTarget",
    "Target.detachedFromTarget",
    "Target.targetCreated",
    "Target.targetDestroyed",
    "Target.targetInfoChanged",
    "Target.receivedMessageFromTarget",
    "Page.frameAttached",
    "Page.frameDetached",
    "Page.frameNavigated",
    "Page.frameRequestedNavigation",
    "Page.frameStartedLoading",
    "Page.frameStoppedLoading",
    "Page.navigatedWithinDocument",
    "Page.lifecycleEvent",
    "Page.loadEventFired",
    "Page.domContentEventFired",
    "Page.javascriptDialogOpening",
    "Page.javascriptDialogClosed",
    "Page.fileChooserOpened",
    "Page.screencastFrame",
    "Page.windowOpen",
    "Runtime.bindingCalled",
    "Runtime.consoleAPICalled",
    "Runtime.exceptionThrown",
    "Runtime.exceptionRevoked",
    "Runtime.executionContextCreated",
    "Runtime.executionContextDestroyed",
    "Runtime.executionContextsCleared",
    "Network.requestWillBeSent",
    "Network.requestWillBeSentExtraInfo",
    "Network.requestServedFromCache",
    "Network.responseReceived",
    "Network.responseReceivedExtraInfo",
    "Network.loadingFinished",
    "Network.loadingFailed",
    "Network.dataReceived",
    "Network.webSocketCreated",
    "Network.webSocketWillSendHandshakeRequest",
    "Network.webSocketHandshakeResponseReceived",
    "Network.webSocketFrameSent",
    "Network.webSocketFrameReceived",
    "Network.webSocketFrameError",
    "Network.webSocketClosed",
    "Fetch.requestPaused",
    "Fetch.authRequired",
    "Log.entryAdded",
    "Inspector.targetCrashed",
    "Inspector.targetReloadedAfterCrash",
    "Inspector.detached",
    "DOM.documentUpdated",
    "DOM.childNodeInserted",
    "DOM.childNodeRemoved",
    "DOM.attributeModified",
    "DOM.attributeRemoved",
    "DOM.setChildNodes",
    "DOM.characterDataModified",
    "Browser.downloadWillBegin",
    "Browser.downloadProgress",
    "Input.dragIntercepted",
    "Debugger.paused",
    "Debugger.resumed",
    "Debugger.scriptParsed",
    "Debugger.scriptFailedToParse",
    "ServiceWorker.workerRegistrationUpdated",
    "ServiceWorker.workerVersionUpdated",
];
struct ComBindings {
    core: ICoreWebView2,
    controller: ICoreWebView2Controller,
    receivers: Vec<(ICoreWebView2DevToolsProtocolEventReceiver, i64)>,
    got: i64,
    lost: i64,
    auth: i64,
    permission: i64,
    download: i64,
    resource: i64,
    zoom: i64,
    raster: i64,
}
impl Drop for ComBindings {
    fn drop(&mut self) {
        unsafe {
            for (receiver, token) in &self.receivers {
                let _ = receiver.remove_DevToolsProtocolEventReceived(*token);
            }
            let _ = self.controller.remove_GotFocus(self.got);
            let _ = self.controller.remove_LostFocus(self.lost);
            let _ = self.controller.remove_ZoomFactorChanged(self.zoom);
            if let Ok(controller) = self.controller.cast::<ICoreWebView2Controller3>() {
                let _ = controller.remove_RasterizationScaleChanged(self.raster);
            }
            if let Ok(core) = self.core.cast::<ICoreWebView2_10>() {
                let _ = core.remove_BasicAuthenticationRequested(self.auth);
            }
            let _ = self.core.remove_PermissionRequested(self.permission);
            let _ = self.core.remove_WebResourceRequested(self.resource);
            if let Ok(core) = self.core.cast::<ICoreWebView2_4>() {
                let _ = core.remove_DownloadStarting(self.download);
            }
        }
    }
}
thread_local! {static BINDINGS:RefCell<HashMap<String,ComBindings>>=RefCell::new(HashMap::new());}
unsafe fn report_bounds(
    controller: &ICoreWebView2Controller,
    surface: &Surface,
    input: &HostInput,
) -> windows::core::Result<()> {
    unsafe {
        let mut bounds = windows::Win32::Foundation::RECT::default();
        let mut zoom = 1.0;
        let mut scale = 1.0;
        controller.Bounds(&mut bounds)?;
        controller.ZoomFactor(&mut zoom)?;
        controller
            .cast::<ICoreWebView2Controller3>()?
            .RasterizationScale(&mut scale)?;
        let dpr = zoom * scale;
        if !dpr.is_finite() || dpr <= 0.0 {
            return Ok(());
        }
        let width = (f64::from(bounds.right - bounds.left) / dpr).max(1.0);
        let height = (f64::from(bounds.bottom - bounds.top) / dpr).max(1.0);
        if let Ok(mut geometry) = surface.geometry.lock() {
            *geometry = (width, height, dpr);
        }
        input.event(
            Some(&surface.id),
            "bounds",
            json!({"width":width,"height":height,"device_scale_factor":dpr}),
        );
        Ok(())
    }
}
fn bind_com(page: &Webview, surface: Arc<Surface>, input: HostInput) -> Result<(), NativeError> {
    let (tx, rx) = mpsc::channel();
    page.with_webview(move|native|unsafe{
        let result=(||->windows::core::Result<()> {
            let controller=native.controller();let core=controller.CoreWebView2()?;
            let settings=core.Settings()?;settings.SetAreDevToolsEnabled(false)?;
            let mut bindings=ComBindings{core:core.clone(),controller:controller.clone(),receivers:Vec::new(),got:0,lost:0,auth:0,permission:0,download:0,resource:0,zoom:0,raster:0};
            let zoom_surface=surface.clone();let zoom_input=input.clone();
            controller.add_ZoomFactorChanged(&ZoomFactorChangedEventHandler::create(Box::new(move|sender,_|{if let Some(controller)=sender{report_bounds(&controller,&zoom_surface,&zoom_input)?;}Ok(())})),&mut bindings.zoom)?;
            let raster_surface=surface.clone();let raster_input=input.clone();
            controller.cast::<ICoreWebView2Controller3>()?.add_RasterizationScaleChanged(&RasterizationScaleChangedEventHandler::create(Box::new(move|sender,_|{if let Some(controller)=sender{report_bounds(&controller,&raster_surface,&raster_input)?;}Ok(())})),&mut bindings.raster)?;
            report_bounds(&controller,&surface,&input)?;
            for &name in CDP_EVENTS {let receiver=core.GetDevToolsProtocolEventReceiver(&HSTRING::from(name))?;let event_surface=surface.clone();let output=input.clone();let mut token=0;
                receiver.add_DevToolsProtocolEventReceived(&DevToolsProtocolEventReceivedEventHandler::create(Box::new(move|_,args|{
                    if event_surface.closed.load(Ordering::Acquire){return Ok(());}if let Some(args)=args{
                        let mut raw=PWSTR::null();args.ParameterObjectAsJson(&mut raw)?;let raw=take_pwstr(raw);let mut session=PWSTR::null();let session=if let Ok(args)=args.cast::<ICoreWebView2DevToolsProtocolEventReceivedEventArgs2>(){args.SessionId(&mut session)?;take_pwstr(session)}else{String::new()};
                        if let Ok(params)=serde_json::from_str::<Value>(&raw){let mut event=json!({"method":name,"params":params});if !session.is_empty(){event["session_id"]=json!(session);}output.event(Some(&event_surface.id),"cdp",event);}
                    }Ok(())
                })),&mut token)?;bindings.receivers.push((receiver,token));
            }
            for (focused,token) in [(true,&mut bindings.got),(false,&mut bindings.lost)] {let entry=surface.clone();let output=input.clone();let handler=FocusChangedEventHandler::create(Box::new(move|_,_|{
                if focused&&!entry.presented.load(Ordering::Acquire){return Ok(());}
                entry.focused.store(focused,Ordering::Release);let epoch=entry.input_epoch.fetch_add(1,Ordering::AcqRel)+1;
                output.event(Some(&entry.id),"focus",json!({"focused":focused,"input_epoch":epoch}));Ok(())
            }));if focused{controller.add_GotFocus(&handler,token)?;}else{controller.add_LostFocus(&handler,token)?;}}
            let proxy=surface.proxy.clone();
            core.cast::<ICoreWebView2_10>()?.add_BasicAuthenticationRequested(&BasicAuthenticationRequestedEventHandler::create(Box::new(move|_,args|{
                if let Some(args)=args{let mut raw=PWSTR::null();let mut challenge=PWSTR::null();args.Uri(&mut raw)?;args.Challenge(&mut challenge)?;let uri=take_pwstr(raw);let challenge=take_pwstr(challenge);
                    let allowed=proxy.as_ref().filter(|proxy|challenge.to_ascii_lowercase().starts_with("basic ")&&tauri::Url::parse(&uri).ok().is_some_and(|url|url.origin().ascii_serialization()==proxy.origin));
                    if let Some(proxy)=allowed{let response=args.Response()?;response.SetUserName(&HSTRING::from(&proxy.username))?;response.SetPassword(&HSTRING::from(&proxy.password))?;}else{args.SetCancel(true)?;}
                }Ok(())
            })),&mut bindings.auth)?;
            core.add_PermissionRequested(&PermissionRequestedEventHandler::create(Box::new(|_,args|{if let Some(args)=args{args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;}Ok(())})),&mut bindings.permission)?;
            core.cast::<ICoreWebView2_4>()?.add_DownloadStarting(&DownloadStartingEventHandler::create(Box::new(|_,args|{if let Some(args)=args{args.SetCancel(true)?;}Ok(())})),&mut bindings.download)?;
            // Cover worker/service-worker requests as well as document resources.
            // Failure to install this native guard fails creation, never weakens policy.
            core.cast::<ICoreWebView2_22>()?.AddWebResourceRequestedFilterWithRequestSourceKinds(&HSTRING::from("*"),COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL)?;
            let policy=surface.clone();let policy_output=input.clone();let environment=native.environment();
            core.add_WebResourceRequested(&WebResourceRequestedEventHandler::create(Box::new(move|_,args|{
                if let Some(args)=args {let request=args.Request()?;let mut raw=PWSTR::null();request.Uri(&mut raw)?;let uri=take_pwstr(raw);
                    let mut resource_ctx=COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL;
                    let is_document=args.ResourceContext(&mut resource_ctx).map_or(true,|_|resource_ctx==COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT);
                    let parsed=tauri::Url::parse(&uri).ok();
                    let allowed=parsed.as_ref().is_some_and(|url|if is_document{
                        navigation_url_allowed(url,&policy.navigation_mode,policy.service_origin.as_deref())
                    }else{
                        resource_url_allowed(url,&policy.navigation_mode,policy.service_origin.as_deref(),policy.proxy.is_some())
                    });
                    if !allowed{let response=environment.CreateWebResourceResponse(None,403,&HSTRING::from("Blocked"),&HSTRING::from("Content-Type: text/plain\r\nContent-Length: 0"))?;args.SetResponse(&response)?;
                        policy_output.event(Some(&policy.id),"request.blocked",json!({"origin":parsed.as_ref().map(|url|url.origin().ascii_serialization()).unwrap_or_else(||"invalid".into())}));}
                }Ok(())
            })),&mut bindings.resource)?;
            BINDINGS.with(|all|all.borrow_mut().insert(surface.label.clone(),bindings));Ok(())
        })();let _=tx.send(result.map_err(native_error));
    }).map_err(native_error)?;
    rx.recv_timeout(Duration::from_secs(15)).map_err(|_| {
        NativeError::new("NATIVE_BROWSER_TIMEOUT", "Native browser setup timed out.")
    })?
}
fn needs_input_lease(method: &str) -> bool {
    method.starts_with("Input.")
        || matches!(
            method,
            "Page.navigate"
                | "Page.navigateToHistoryEntry"
                | "Page.reload"
                | "Page.stopLoading"
                | "Page.bringToFront"
                | "Page.handleJavaScriptDialog"
                | "Runtime.evaluate"
                | "Runtime.callFunctionOn"
                | "Runtime.runScript"
                | "DOM.focus"
                | "DOM.scrollIntoViewIfNeeded"
        )
        || method.starts_with("DOM.set")
        || method.starts_with("Emulation.")
}
type CdpReply = mpsc::Receiver<Result<Value, NativeError>>;
fn submit_cdp(
    page: &Webview,
    surface: Arc<Surface>,
    method: String,
    params: Value,
    session: Option<String>,
    lane: String,
    epoch: Option<u64>,
) -> Result<CdpReply, NativeError> {
    let (tx, rx) = mpsc::channel();
    page.with_webview(move |native| unsafe {
        if surface.closed.load(Ordering::Acquire) {
            let _ = tx.send(Err(NativeError::new(
                "BROWSER_CLOSED",
                "Native browser closed.",
            )));
            return;
        }
        if lane == "agent" && needs_input_lease(&method) {
            if surface.focused.load(Ordering::Acquire) {
                let _ = tx.send(Err(NativeError::new(
                    "BROWSER_OWNER_CONTROLLED",
                    "The user is interacting with this browser.",
                )));
                return;
            }
            if epoch != Some(surface.input_epoch.load(Ordering::Acquire)) {
                let _ = tx.send(Err(NativeError::new(
                    "PAGE_CHANGED",
                    "User interaction changed while the browser action was pending.",
                )));
                return;
            }
        }
        if method == "Page.bringToFront" && lane != "owner" {
            let _ = tx.send(Ok(json!({})));
            return;
        }
        let failure = tx.clone();
        let dispatched = (|| -> windows::core::Result<()> {
            let core = native.controller().CoreWebView2()?;
            let callback = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |status, response| {
                    let value = status.map_err(native_error).and_then(|_| {
                        serde_json::from_str::<Value>(&response).map_err(native_error)
                    });
                    let _ = tx.send(value);
                    Ok(())
                },
            ));
            if let Some(session) = session {
                core.cast::<ICoreWebView2_11>()?
                    .CallDevToolsProtocolMethodForSession(
                        &HSTRING::from(session),
                        &HSTRING::from(method),
                        &HSTRING::from(params.to_string()),
                        &callback,
                    )
            } else {
                core.CallDevToolsProtocolMethod(
                    &HSTRING::from(method),
                    &HSTRING::from(params.to_string()),
                    &callback,
                )
            }
        })();
        if let Err(error) = dispatched {
            let _ = failure.send(Err(native_error(error)));
        }
    })
    .map_err(native_error)?;
    Ok(rx)
}
fn wait_cdp(reply: CdpReply) -> Result<Value, NativeError> {
    reply.recv_timeout(Duration::from_secs(30)).map_err(|_| {
        NativeError::new(
            "NATIVE_BROWSER_TIMEOUT",
            "Native browser command timed out.",
        )
    })?
}
fn call_cdp(
    page: &Webview,
    surface: Arc<Surface>,
    method: String,
    params: Value,
    session: Option<String>,
    lane: String,
    epoch: Option<u64>,
) -> Result<Value, NativeError> {
    wait_cdp(submit_cdp(
        page, surface, method, params, session, lane, epoch,
    )?)
}
pub fn dispatch(
    app: tauri::AppHandle,
    input: HostInput,
    id: String,
    method: String,
    params: Value,
) {
    let state = app.state::<NativeBrowsers>();
    if state.in_flight.fetch_add(1, Ordering::AcqRel) >= 128 {
        state.in_flight.fetch_sub(1, Ordering::AcqRel);
        input.response(
            &id,
            Err(NativeError::new(
                "BUSY",
                "Too many native browser requests.",
            )),
        );
        return;
    }
    if method == "native.cdp" {
        // The pipe reader submits CDP calls in wire order. Starting one thread per
        // submission can enqueue mouseReleased before mousePressed. Only waiting
        // for replies is concurrent: a long evaluation must not stall Fetch or close.
        let pending = (|| {
            let surface = state.get(&text(&params, "browser_id")?)?;
            let page = NativeBrowsers::page(&app, &surface)?;
            let lane = params["lane"].as_str().unwrap_or("system");
            if !matches!(lane, "agent" | "owner" | "system") {
                return Err(NativeError::new(
                    "INVALID_REQUEST",
                    "Invalid native command lane.",
                ));
            }
            submit_cdp(
                &page,
                surface,
                text(&params, "method")?,
                params["params"]
                    .as_object()
                    .map(|_| params["params"].clone())
                    .unwrap_or(json!({})),
                params["session_id"].as_str().map(str::to_owned),
                lane.into(),
                params["input_epoch"].as_u64(),
            )
        })();
        drop(state);
        std::thread::spawn(move || {
            let result = pending.and_then(wait_cdp);
            app.state::<NativeBrowsers>()
                .in_flight
                .fetch_sub(1, Ordering::AcqRel);
            input.response(&id, result);
        });
        return;
    }
    drop(state);
    std::thread::spawn(move || {
        let state = app.state::<NativeBrowsers>();
        let result = (|| match method.as_str() {
            "native.create" => state.create(&app, params),
            "native.clearProfile" => state.clear_profile(&params),
            "native.close" => state.close(&app, &text(&params, "browser_id")?),
            "native.lease" => state.get(&text(&params, "browser_id")?)?.lease(),
            _ => Err(NativeError::new(
                "METHOD_NOT_FOUND",
                "Unknown native browser method.",
            )),
        })();
        state.in_flight.fetch_sub(1, Ordering::AcqRel);
        input.response(&id, result);
    });
}
pub fn park_window(app: &tauri::AppHandle, label: &str) {
    let Some(state) = app.try_state::<NativeBrowsers>() else {
        return;
    };
    let Some(main) = app.get_window("main") else {
        return;
    };
    let Ok(_presentation) = state.presentation.lock() else {
        return;
    };
    let surfaces = state
        .surfaces
        .lock()
        .map(|all| all.values().cloned().collect::<Vec<_>>())
        .unwrap_or_default();
    for surface in surfaces {
        let Ok(page) = NativeBrowsers::page(app, &surface) else {
            continue;
        };
        if page.window().label() != label {
            continue;
        }
        if park_surface(app, &page, &surface, &state.input).is_err() {
            continue;
        }
        if label != "main" {
            let _ = page.reparent(&main);
            let _ = park_page(&page);
        }
        if let Ok(mut slot) = surface.attachment.lock() {
            if let Some(old) = slot.take() {
                surface.retire(&old.mount_id);
            }
        }
    }
}
pub fn close_all(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<NativeBrowsers>() {
        state.closed.store(true, Ordering::Release);
        let ids = state
            .surfaces
            .lock()
            .map(|all| all.keys().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        for id in ids {
            let _ = state.close(app, &id);
        }
        // The main close worker and Host EOF both lead to process exit. Wait for
        // concurrent tab removal to register its cleanup before either can exit.
        let Ok(_presentation) = state.presentation.lock() else {
            return;
        };
        if let Ok(mut cleanup) = state.profile_cleanup.lock() {
            for task in cleanup.drain(..) {
                let _ = task.join();
            }
        }
    }
}
#[tauri::command]
pub async fn set_browser_view(
    app: tauri::AppHandle,
    webview: Webview,
    request: Value,
) -> Result<Value, Value> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<NativeBrowsers>()
            .apply_view(&app, &webview, request)
    })
    .await
    .map_err(|_| json!({"code":"NATIVE_BROWSER_ERROR","message":"Native operation failed."}))?
    .map_err(|e| json!({"code":e.code,"message":e.message}))
}
#[tauri::command]
pub async fn release_browser_view(
    app: tauri::AppHandle,
    webview: Webview,
    request: Value,
) -> Result<Value, Value> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<NativeBrowsers>()
            .release_or_focus(&app, &webview, request, false)
    })
    .await
    .map_err(|_| json!({"code":"NATIVE_BROWSER_ERROR","message":"Native operation failed."}))?
    .map_err(|e| json!({"code":e.code,"message":e.message}))
}
#[tauri::command]
pub async fn focus_browser_view(
    app: tauri::AppHandle,
    webview: Webview,
    request: Value,
) -> Result<Value, Value> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<NativeBrowsers>()
            .release_or_focus(&app, &webview, request, true)
    })
    .await
    .map_err(|_| json!({"code":"NATIVE_BROWSER_ERROR","message":"Native operation failed."}))?
    .map_err(|e| json!({"code":e.code,"message":e.message}))
}
#[cfg(test)]
mod tests {
    use super::*;
    const SLOT: &str = "0123456789abcdef0123456789abcdef";
    const OTHER: &str = "abcdef0123456789abcdef0123456789";

    fn browser_state(base: &Path) -> NativeBrowsers {
        NativeBrowsers::new(
            &tauri::Url::parse("https://example.org").unwrap(),
            base.join("browser-pages"),
            HostInput::test_queue().0,
        )
    }

    #[test]
    fn owner_profile_is_an_optional_public_web_slot_not_a_path() {
        let valid = json!(SLOT);
        assert_eq!(
            create_profile_slot(&valid, "public_web").unwrap(),
            Some(SLOT)
        );
        assert!(create_profile_slot(&valid, "service").is_err());
        for mode in ["service", "public_web"] {
            assert_eq!(create_profile_slot(&Value::Null, mode).unwrap(), None);
        }
        for invalid in [
            json!(""),
            json!("../owner-webview"),
            json!(SLOT.to_uppercase()),
            json!(format!("{SLOT}0")),
            json!(SLOT.replace('0', "g")),
            json!(123),
            Value::Null,
        ] {
            assert!(profile_slot(&invalid).is_err());
        }
    }

    #[test]
    fn owner_profile_clear_skips_opening_slots_and_other_directories() {
        let base = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let state = browser_state(&base);
        let root = base.join("owner-browser-profiles");
        let request = json!({"owner_profile": SLOT});
        assert_eq!(state.clear_profile(&request).unwrap()["cleared"], true);
        let other = root.join(OTHER);
        let temp = state.profile_root.join(SLOT);
        let owner = base.join("owner-webview");
        let profile = root.join(SLOT);
        for dir in [&other, &temp, &owner, &profile] {
            fs::create_dir_all(dir).unwrap();
            fs::write(dir.join("data"), "test").unwrap();
        }
        let opening = |slot: &str| {
            let mut activity = state.lifecycle.lock().unwrap();
            activity.opening.insert("tab".into(), slot.into());
        };
        opening(SLOT);
        assert_eq!(
            state.clear_profile(&request).unwrap_err().code,
            "BROWSER_PROFILE_BUSY"
        );
        assert!(profile.join("data").exists());
        opening(OTHER);
        let locked = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(profile.join("data"))
            .unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            drop(locked);
        });
        assert_eq!(
            state.clear_profile(&request).unwrap()["owner_profile"],
            SLOT
        );
        release.join().unwrap();
        assert!(!profile.exists());
        state.clear_profile(&request).unwrap();
        for dir in [&other, &temp, &owner] {
            assert!(dir.join("data").exists());
        }
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn owner_profile_clear_never_follows_junctions() {
        let base = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let state = browser_state(&base);
        let root = state.owner_profile_root();
        let request = json!({"owner_profile": SLOT});
        let outside = base.join("outside");
        fs::create_dir_all(outside.join(SLOT)).unwrap();
        let junction = |link: &str| {
            let result = std::process::Command::new("cmd.exe")
                .current_dir(&base)
                .args(["/d", "/c", "mklink", "/j", link, "outside"])
                .output()
                .unwrap();
            assert!(result.status.success(), "{result:?}");
        };
        junction("owner-browser-profiles");
        assert_eq!(
            state.clear_profile(&request).unwrap_err().code,
            "BROWSER_PROFILE_CLEAR_FAILED"
        );
        fs::remove_dir(&root).unwrap();
        fs::create_dir(&root).unwrap();
        junction(&format!("owner-browser-profiles\\{SLOT}"));
        assert_eq!(
            state.clear_profile(&request).unwrap_err().code,
            "BROWSER_PROFILE_CLEAR_FAILED"
        );
        fs::remove_dir(root.join(SLOT)).unwrap();
        fs::create_dir(root.join(SLOT)).unwrap();
        junction(&format!("owner-browser-profiles\\{SLOT}\\link"));
        assert!(root.join(SLOT).join("link").join(SLOT).is_dir());
        state.clear_profile(&request).unwrap();
        assert!(outside.join(SLOT).exists());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn cleanup_removes_only_the_generated_profile() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let page = root.join(uuid::Uuid::new_v4().simple().to_string());
        let owner = root.join("owner-webview");
        std::fs::create_dir_all(&page).unwrap();
        std::fs::create_dir_all(&owner).unwrap();
        cleanup_profile(root.clone(), owner.clone()).join().unwrap();
        cleanup_profile(root.clone(), page.clone()).join().unwrap();
        assert!(owner.is_dir());
        assert!(!page.exists());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn input_fence_covers_mixed_script_calls() {
        for method in [
            "Runtime.evaluate",
            "Runtime.callFunctionOn",
            "Input.dispatchMouseEvent",
            "Page.handleJavaScriptDialog",
            "Page.navigate",
            "DOM.setFileInputFiles",
        ] {
            assert!(needs_input_lease(method));
        }
        for method in [
            "Network.enable",
            "Fetch.continueRequest",
            "Page.captureScreenshot",
            "Runtime.getProperties",
        ] {
            assert!(!needs_input_lease(method));
        }
    }
    #[test]
    fn binding_is_structured_and_rejects_non_task() {
        assert!(
            Binding::parse(&json!({"project_id":"p","target":{"kind":"conversation","id":"c"}}))
                .is_ok()
        );
        assert!(
            Binding::parse(&json!({"project_id":"p","target":{"kind":"native","id":"c"}})).is_err()
        );
    }
    #[test]
    fn parking_focus_handoff_never_activates_a_background_or_unfocused_page() {
        for foreground in [false, true] {
            for same_window in [false, true] {
                for native_focused in [false, true] {
                    assert_eq!(
                        should_handoff_focus(foreground, same_window, native_focused),
                        foreground && same_window && native_focused
                    );
                }
            }
        }
        assert!(should_handoff_focus(true, true, true));
        assert!(
            !should_handoff_focus(false, true, true),
            "another app retains foreground focus"
        );
        assert!(
            !should_handoff_focus(true, false, true),
            "the destination cannot be another window's Owner"
        );
        assert!(
            !should_handoff_focus(true, true, false),
            "the user's current Owner control retains focus"
        );
    }
    #[test]
    fn gui_thread_info_layout_matches_windows_abi() {
        assert_eq!(std::mem::offset_of!(GuiThreadInfo, active), 8);
        assert_eq!(
            std::mem::offset_of!(GuiThreadInfo, focus),
            8 + std::mem::size_of::<HWND>()
        );
        assert_eq!(
            std::mem::size_of::<GuiThreadInfo>(),
            8 + 6 * std::mem::size_of::<HWND>() + std::mem::size_of::<RECT>()
        );
    }
    #[test]
    fn resource_policy_preserves_service_origin_and_websocket_mapping() {
        for allowed in ["http://127.0.0.1:8123/asset.js", "ws://127.0.0.1:8123/hmr"] {
            assert!(
                resource_url_allowed(
                    &tauri::Url::parse(allowed).unwrap(),
                    "service",
                    Some("http://127.0.0.1:8123"),
                    false
                ),
                "{allowed}"
            );
        }
        // Without a policy proxy, loopback cross-port and alias requests remain exact-origin only.
        for denied in [
            "http://127.0.0.1:8124/asset.js",
            "https://127.0.0.1:8123/asset.js",
            "wss://127.0.0.1:8123/hmr",
            "http://localhost:8123/asset.js",
            "file:///C:/secret.txt",
        ] {
            assert!(
                !resource_url_allowed(
                    &tauri::Url::parse(denied).unwrap(),
                    "service",
                    Some("http://127.0.0.1:8123"),
                    false
                ),
                "{denied}"
            );
        }
        // With the authenticated loopback policy proxy, loopback subresources/WS reach the proxy
        // for project-ownership checks, while navigation remains strictly exact-origin.
        for proxy_delegated in [
            "http://127.0.0.1:8000/api",
            "https://127.0.0.1:8443/api",
            "ws://localhost:8000/ws",
            "wss://[::1]:8443/ws",
            "http://localhost:8123/asset.js",
        ] {
            let url = tauri::Url::parse(proxy_delegated).unwrap();
            assert!(
                resource_url_allowed(&url, "service", Some("http://localhost:5173"), true),
                "proxy-backed loopback subresource allowed: {proxy_delegated}"
            );
            assert!(
                !navigation_url_allowed(&url, "service", Some("http://localhost:5173")),
                "navigation must stay exact-origin: {proxy_delegated}"
            );
        }
        // Exact-origin navigation is still allowed; non-loopback targets/origins and credentials are denied.
        assert!(navigation_url_allowed(
            &tauri::Url::parse("http://localhost:5173/dashboard").unwrap(),
            "service",
            Some("http://localhost:5173")
        ));
        for still_denied in [
            "http://192.168.1.10:8000/api",
            "http://10.0.0.1:8000/api",
            "https://example.com/api",
            "http://user:pass@127.0.0.1:8000/api",
            "file:///C:/secret.txt",
        ] {
            let url = tauri::Url::parse(still_denied).unwrap();
            assert!(
                !resource_url_allowed(&url, "service", Some("http://localhost:5173"), true),
                "must stay denied even with proxy: {still_denied}"
            );
        }
        // Non-loopback service origin never opens loopback companion ports.
        assert!(!resource_url_allowed(
            &tauri::Url::parse("http://127.0.0.1:8000/api").unwrap(),
            "service",
            Some("https://example.test"),
            true
        ));
        assert!(resource_url_allowed(
            &tauri::Url::parse("wss://example.test/hmr").unwrap(),
            "service",
            Some("https://example.test"),
            true
        ));
        assert!(!resource_url_allowed(
            &tauri::Url::parse("https://example.test/").unwrap(),
            "service",
            None,
            true
        ));
    }
    #[test]
    fn resource_policy_rejects_embedded_credentials_without_blocking_inline_resources() {
        for mode in ["service", "public_web"] {
            for denied in [
                "http://user@example.test/",
                "https://user:secret@example.test/",
                "ws://user@example.test/",
                "wss://:secret@example.test/",
            ] {
                let url = tauri::Url::parse(denied).unwrap();
                assert!(
                    !resource_url_allowed(&url, mode, Some("https://example.test"), true),
                    "{mode}: {denied}"
                );
                assert!(
                    !navigation_url_allowed(&url, mode, Some("https://example.test")),
                    "{mode}: {denied}"
                );
            }
            for inline in [
                "about:blank",
                "data:image/png;base64,AA==",
                "blob:https://example.test/asset",
            ] {
                let url = tauri::Url::parse(inline).unwrap();
                assert!(resource_url_allowed(&url, mode, None, true), "{mode}: {inline}");
                assert_eq!(
                    navigation_url_allowed(&url, mode, None),
                    inline == "about:blank"
                );
            }
        }
        for allowed in [
            "http://example.test/",
            "https://example.test/",
            "ws://example.test/",
            "wss://example.test/",
        ] {
            let url = tauri::Url::parse(allowed).unwrap();
            assert!(resource_url_allowed(&url, "public_web", None, true));
            assert_eq!(
                navigation_url_allowed(&url, "public_web", None),
                matches!(url.scheme(), "http" | "https")
            );
        }
    }
}
