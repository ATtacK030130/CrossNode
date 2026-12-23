use std::{
    collections::{HashMap, VecDeque},
    ffi::c_void,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::Manager;
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC,
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_PPAPI_BROKER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_PPAPI_PLUGIN_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
        COREWEBVIEW2_PROCESS_FAILED_KIND_SANDBOX_HELPER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED,
    },
    ProcessFailedEventHandler,
};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
    Graphics::{
        Dwm::{
            DWM_WINDOW_CORNER_PREFERENCE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
            DwmExtendFrameIntoClientArea, DwmSetWindowAttribute,
        },
        Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromRect},
    },
    UI::{
        Controls::MARGINS,
        HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
        Shell::{ABM_GETSTATE, ABS_AUTOHIDE, APPBARDATA, SHAppBarMessage},
        WindowsAndMessaging::{
            BringWindowToTop, CallWindowProcW, DefWindowProcW, GWL_STYLE, GWLP_WNDPROC,
            GetClientRect, GetWindowLongW, IsIconic, IsZoomed, NCCALCSIZE_PARAMS, SIZE_MINIMIZED,
            SM_CXFRAME, SM_CXPADDEDBORDER, SM_CYFRAME, SW_RESTORE, SWP_FRAMECHANGED,
            SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SetForegroundWindow,
            SetWindowLongPtrW, SetWindowPos, ShowWindow, WM_ACTIVATE, WM_NCACTIVATE,
            WM_NCCALCSIZE, WM_NCDESTROY, WM_SHOWWINDOW, WM_SIZE, WS_THICKFRAME,
        },
    },
};

const RECOVERY_MAX_ATTEMPTS: usize = 3;
const RECOVERY_WINDOW: Duration = Duration::from_secs(60);

struct FrameState {
    orig_proc: isize,
    app: tauri::AppHandle,
    label: String,
    webview_hidden: Arc<AtomicBool>,
    sync_scheduled: Arc<AtomicBool>,
}

static FRAME_STATES: OnceLock<Mutex<HashMap<isize, FrameState>>> = OnceLock::new();

fn frame_states() -> &'static Mutex<HashMap<isize, FrameState>> {
    FRAME_STATES.get_or_init(|| Mutex::new(HashMap::new()))
}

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
}

/// When the Windows top-level window regains OS focus (for example after Alt-Tab
/// or a screenshot overlay), WM_SETFOCUS can land on the outer frame HWND without
/// forwarding keyboard/IME focus into the owner WebView2 controller. Restore it,
/// leaving any focus already inside the webview (and its IME state) untouched.
pub fn ensure_owner_focus(app: &tauri::AppHandle, label: &str) {
    let Some(owner) = app.get_webview(label) else {
        return;
    };
    let _ = owner.with_webview(|native| unsafe {
        let _ = (|| -> windows::core::Result<()> {
            let controller = native.controller();
            let mut parent = HWND::default();
            controller.ParentWindow(&mut parent)?;
            // GA_ROOT
            let root = window_ancestor(parent, 2);
            if root.0.is_null() || foreground_window() != root {
                return Ok(());
            }
            let mut info = GuiThreadInfo {
                size: std::mem::size_of::<GuiThreadInfo>() as u32,
                ..Default::default()
            };
            if get_gui_thread_info(0, &mut info) == 0 {
                return Ok(());
            }
            if info.focus.0.is_null() || info.focus == parent || info.focus == root {
                controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC)?;
            }
            Ok(())
        })();
    });
}

/// Synchronizes WebView2 controller visibility and client bounds with the window's
/// current iconic (minimized) state. Hides WebView2 while minimized so Chromium
/// stops presenting stale frames, and restores visibility + reconciles controller
/// and `WRY_WEBVIEW` parent bounds when restored.
pub fn sync_webview_visibility(app: &tauri::AppHandle, label: &str) {
    let Some(window) = crate::browser_dock::shell_window(app, label) else {
        return;
    };
    let Ok(raw_hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(raw_hwnd.0);
    let hwnd_raw = hwnd.0 as isize;
    let iconic = unsafe { IsIconic(hwnd) }.as_bool();

    if let Some(state) = frame_states()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&hwnd_raw)
    {
        state.webview_hidden.store(iconic, Ordering::Release);
    }

    let _ = window.with_webview(move |native| unsafe {
        let hwnd = HWND(hwnd_raw as *mut c_void);
        let controller = native.controller();
        if iconic {
            let _ = controller.SetIsVisible(false);
        } else {
            let _ = controller.SetIsVisible(true);
            let mut client_rect = RECT::default();
            if GetClientRect(hwnd, &mut client_rect).is_ok() {
                let mut current = RECT::default();
                let current_bounds = controller
                    .Bounds(&mut current)
                    .ok()
                    .map(|()| [current.left, current.top, current.right, current.bottom]);
                if let Some(target) = target_bounds_for_reconcile(
                    [
                        client_rect.left,
                        client_rect.top,
                        client_rect.right,
                        client_rect.bottom,
                    ],
                    current_bounds,
                ) {
                    let target_rect = RECT {
                        left: target[0],
                        top: target[1],
                        right: target[2],
                        bottom: target[3],
                    };
                    let _ = controller.SetBounds(target_rect);
                    let mut parent = HWND::default();
                    if controller.ParentWindow(&mut parent).is_ok() && !parent.0.is_null() {
                        let _ = SetWindowPos(
                            parent,
                            None,
                            0,
                            0,
                            target_rect.right,
                            target_rect.bottom,
                            SWP_NOACTIVATE | SWP_NOZORDER,
                        );
                    }
                }
            }
        }
    });

    if let Some(viewer) = crate::browser_dock::shell_window(app, "browser-dock") {
        let show_viewer = !iconic && viewer.is_visible().unwrap_or(false);
        if iconic || show_viewer {
            let _ = viewer.with_webview(move |native| unsafe {
                let _ = native.controller().SetIsVisible(show_viewer);
            });
        }
    }
}

/// Restores a minimized or hidden window, synchronizes WebView2 visibility and bounds,
/// brings it to the foreground, and ensures WebView2 receives keyboard/IME focus.
pub fn restore_and_focus(app: &tauri::AppHandle, label: &str) {
    let Some(window) = crate::browser_dock::shell_window(app, label) else {
        return;
    };
    let Ok(raw_hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(raw_hwnd.0);
    if unsafe { IsIconic(hwnd) }.as_bool() {
        let _ = unsafe { ShowWindow(hwnd, SW_RESTORE) };
    }
    if !window.is_visible().unwrap_or(true) {
        let _ = window.show();
    }
    sync_webview_visibility(app, label);
    unsafe {
        let _ = BringWindowToTop(hwnd);
        let _ = SetForegroundWindow(hwnd);
    }
    let _ = window.set_focus();
    ensure_owner_focus(app, label);
}

/// Sliding-window rate limiter for automatic WebView2 crash recovery actions.
struct RecoveryLimiter {
    max_attempts: usize,
    window: Duration,
    attempts: VecDeque<Instant>,
}

impl RecoveryLimiter {
    fn new(max_attempts: usize, window: Duration) -> Self {
        Self {
            max_attempts,
            window,
            attempts: VecDeque::new(),
        }
    }

    fn record(&mut self) -> bool {
        self.record_at(Instant::now())
    }

    fn record_at(&mut self, now: Instant) -> bool {
        while let Some(&oldest) = self.attempts.front() {
            if now.saturating_duration_since(oldest) >= self.window {
                self.attempts.pop_front();
            } else {
                break;
            }
        }
        if self.attempts.len() >= self.max_attempts {
            return false;
        }
        self.attempts.push_back(now);
        true
    }
}

fn process_failed_kind_name(kind: i32) -> &'static str {
    match kind {
        k if k == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED.0 => {
            "browser_process_exited"
        }
        k if k == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED.0 => {
            "render_process_exited"
        }
        k if k == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE.0 => {
            "render_process_unresponsive"
        }
        k if k == COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED.0 => {
            "frame_render_process_exited"
        }
        k if k == COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED.0 => {
            "utility_process_exited"
        }
        k if k == COREWEBVIEW2_PROCESS_FAILED_KIND_SANDBOX_HELPER_PROCESS_EXITED.0 => {
            "sandbox_helper_process_exited"
        }
        k if k == COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED.0 => "gpu_process_exited",
        k if k == COREWEBVIEW2_PROCESS_FAILED_KIND_PPAPI_PLUGIN_PROCESS_EXITED.0 => {
            "ppapi_plugin_process_exited"
        }
        k if k == COREWEBVIEW2_PROCESS_FAILED_KIND_PPAPI_BROKER_PROCESS_EXITED.0 => {
            "ppapi_broker_process_exited"
        }
        k if k == COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED.0 => {
            "unknown_process_exited"
        }
        _ => "unknown",
    }
}

fn append_process_failed_log(
    log_path: &Path,
    label: &str,
    kind: i32,
    kind_name: &str,
    action: &str,
) {
    if let Some(parent) = log_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
    {
        let _ = writeln!(
            file,
            "{}",
            serde_json::json!({
                "lifecycle": "webview_process_failed",
                "window": label,
                "kind": kind,
                "kind_name": kind_name,
                "action": action,
            })
        );
    }
}

/// Registers a WebView2 `ProcessFailed` listener on `window` to automatically recover
/// from render-process exits (reload / fallback navigate) and GPU-process exits
/// (surface toggle without losing page state), with sliding-window rate limiting and
/// structured JSON diagnostic logging.
pub fn install_process_failed_recovery(
    window: &tauri::WebviewWindow,
    fallback_url: tauri::Url,
    log_path: PathBuf,
) {
    let app = window.app_handle().clone();
    let label = window.label().to_string();
    let render_limiter = Arc::new(Mutex::new(RecoveryLimiter::new(
        RECOVERY_MAX_ATTEMPTS,
        RECOVERY_WINDOW,
    )));
    let gpu_limiter = Arc::new(Mutex::new(RecoveryLimiter::new(
        RECOVERY_MAX_ATTEMPTS,
        RECOVERY_WINDOW,
    )));

    let _ = window.with_webview(move |native| {
        let Ok(core) = (unsafe { native.controller().CoreWebView2() }) else {
            return;
        };
        let handler = ProcessFailedEventHandler::create(Box::new(move |_sender, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED;
            if let Some(args) = args {
                let _ = unsafe { args.ProcessFailedKind(&mut kind) };
            }
            let kind_name = process_failed_kind_name(kind.0);
            let action = if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                let allowed = render_limiter
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .record();
                if allowed {
                    let app_clone = app.clone();
                    let label_clone = label.clone();
                    let fallback = fallback_url.clone();
                    let _ = app.run_on_main_thread(move || {
                        if let Some(win) = crate::browser_dock::shell_window(&app_clone, &label_clone) {
                            let win_for_reload = win.clone();
                            let fallback_for_reload = fallback.clone();
                            if win
                                .with_webview(move |native| {
                                    let reloaded = unsafe {
                                        native
                                            .controller()
                                            .CoreWebView2()
                                            .and_then(|core| core.Reload())
                                            .is_ok()
                                    };
                                    if !reloaded {
                                        let _ = win_for_reload.navigate(fallback_for_reload);
                                    }
                                })
                                .is_err()
                            {
                                let _ = win.navigate(fallback);
                            }
                            sync_webview_visibility(&app_clone, &label_clone);
                        }
                    });
                    "reload"
                } else {
                    "rate_limited"
                }
            } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED {
                let allowed = gpu_limiter
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .record();
                if allowed {
                    let app_clone = app.clone();
                    let label_clone = label.clone();
                    let _ = app.run_on_main_thread(move || {
                        if let Some(win) = crate::browser_dock::shell_window(&app_clone, &label_clone) {
                            if let Ok(raw_hwnd) = win.hwnd() {
                                let hwnd = HWND(raw_hwnd.0);
                                if !unsafe { IsIconic(hwnd) }.as_bool() {
                                    let _ = win.with_webview(|native| unsafe {
                                        let controller = native.controller();
                                        let _ = controller.SetIsVisible(false);
                                        let _ = controller.SetIsVisible(true);
                                    });
                                }
                            }
                            sync_webview_visibility(&app_clone, &label_clone);
                        }
                    });
                    "refresh_surface"
                } else {
                    "rate_limited"
                }
            } else {
                "logged_only"
            };

            let log_path = log_path.clone();
            let log_label = label.clone();
            let kind_code = kind.0;
            std::thread::spawn(move || {
                append_process_failed_log(&log_path, &log_label, kind_code, kind_name, action);
            });
            Ok(())
        }));
        let mut token: i64 = 0;
        let _ = unsafe { core.add_ProcessFailed(&handler, &mut token) };
    });
}

/// Invisible resize border kept on the left, right and bottom of a normal window.
pub fn resize_border(dpi: u32) -> (i32, i32) {
    unsafe {
        let padded = GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
        (GetSystemMetricsForDpi(SM_CXFRAME, dpi) + padded, GetSystemMetricsForDpi(SM_CYFRAME, dpi) + padded)
    }
}

/// Computes the client rectangle `[left, top, right, bottom]` for a normal (non-maximized)
/// borderless window: preserves native invisible resize borders on left, right, and bottom,
/// while leaving `top` untouched so WebView2 client origin `(0, 0)` starts at the exact top edge.
pub fn compute_normal_rect(rect: [i32; 4], frame_x: i32, frame_y: i32) -> [i32; 4] {
    let width = rect[2].saturating_sub(rect[0]).max(0);
    let height = rect[3].saturating_sub(rect[1]).max(0);
    let fx = frame_x.max(0).min(width / 2);
    let fy = frame_y.max(0).min(height);
    [rect[0] + fx, rect[1], rect[2] - fx, rect[3] - fy]
}

/// Computes the client rectangle `[left, top, right, bottom]` for a maximized window,
/// keeping it within `work` (taskbar-aware) and insetting the bottom by 1px when an
/// auto-hide taskbar covers the full monitor rect so it can still reveal on hover.
pub fn compute_maximized_rect(
    work: [i32; 4],
    monitor: [i32; 4],
    autohide_taskbar: bool,
) -> [i32; 4] {
    let mut rect = work;
    if autohide_taskbar && work == monitor && rect[3] > rect[1] {
        rect[3] -= 1;
    }
    rect
}

/// Returns `true` when `WM_SIZE` reports minimization (`SIZE_MINIMIZED`) and should be
/// suppressed before reaching `tao`.
fn should_suppress_wm_size(wparam: usize) -> bool {
    wparam == SIZE_MINIMIZED as usize
}

/// Returns `true` when a window message indicates the window may have become visible
/// or active again after minimization, so a hidden WebView2 should be synchronized.
fn should_sync_on_restore_message(msg: u32, wparam: usize) -> bool {
    match msg {
        WM_SIZE => !should_suppress_wm_size(wparam),
        WM_SHOWWINDOW => wparam != 0,
        WM_ACTIVATE => (wparam & 0xffff) != 0,
        _ => false,
    }
}

/// Computes the target WebView2 bounds `[left, top, right, bottom]` from a Win32
/// client rect and returns `Some(target)` when the client area is non-empty and
/// `current_bounds` is unavailable or differs from `target`.
fn target_bounds_for_reconcile(
    client_rect: [i32; 4],
    current_bounds: Option<[i32; 4]>,
) -> Option<[i32; 4]> {
    let width = client_rect[2].saturating_sub(client_rect[0]);
    let height = client_rect[3].saturating_sub(client_rect[1]);
    if width <= 0 || height <= 0 {
        return None;
    }
    let target = [0, 0, width, height];
    if current_bounds == Some(target) {
        None
    } else {
        Some(target)
    }
}

fn is_webview_hidden(hwnd: HWND) -> bool {
    frame_states()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&(hwnd.0 as isize))
        .is_some_and(|s| s.webview_hidden.load(Ordering::Acquire))
}

fn schedule_visibility_sync(hwnd: HWND) {
    let entry = {
        let states = frame_states().lock().unwrap_or_else(|e| e.into_inner());
        states.get(&(hwnd.0 as isize)).map(|state| {
            (
                state.app.clone(),
                state.label.clone(),
                Arc::clone(&state.sync_scheduled),
            )
        })
    };
    let Some((app, label, sync_scheduled)) = entry else {
        return;
    };
    if sync_scheduled.swap(true, Ordering::AcqRel) {
        return;
    }
    let app_for_task = app.clone();
    let scheduled_for_task = Arc::clone(&sync_scheduled);
    if app
        .run_on_main_thread(move || {
            scheduled_for_task.store(false, Ordering::Release);
            sync_webview_visibility(&app_for_task, &label);
        })
        .is_err()
    {
        sync_scheduled.store(false, Ordering::Release);
    }
}

pub fn install(window: &tauri::WebviewWindow) -> Result<(), String> {
    let raw_hwnd = window.hwnd().map_err(|e| format!("failed to get HWND: {e}"))?;
    let hwnd = HWND(raw_hwnd.0);
    let key = hwnd.0 as isize;

    // Best-effort Win11 rounded corners (gracefully ignored on Windows 10).
    let preference: DWM_WINDOW_CORNER_PREFERENCE = DWMWCP_ROUND;
    let _ = unsafe {
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &preference as *const DWM_WINDOW_CORNER_PREFERENCE as *const c_void,
            std::mem::size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
        )
    };

    // Extend a 1px DWM sheet at the top to retain native Win11 shadow and rounded corners
    // without turning the client surface transparent.
    let margins = MARGINS {
        cxLeftWidth: 0,
        cxRightWidth: 0,
        cyTopHeight: 1,
        cyBottomHeight: 0,
    };
    let _ = unsafe { DwmExtendFrameIntoClientArea(hwnd, &margins) };

    let already_installed = frame_states()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains_key(&key);
    if !already_installed {
        let new_proc = frame_wndproc as *const () as isize;
        let prev = unsafe { SetWindowLongPtrW(hwnd, GWLP_WNDPROC, new_proc) };
        if prev == 0 {
            return Err("SetWindowLongPtrW(GWLP_WNDPROC) failed".into());
        }
        if prev != new_proc {
            frame_states()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(
                    key,
                    FrameState {
                        orig_proc: prev,
                        app: window.app_handle().clone(),
                        label: window.label().to_string(),
                        webview_hidden: Arc::new(AtomicBool::new(false)),
                        sync_scheduled: Arc::new(AtomicBool::new(false)),
                    },
                );
        }
    }

    unsafe {
        SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
        )
        .map_err(|e| format!("SetWindowPos(SWP_FRAMECHANGED) failed: {e}"))?;
    }

    Ok(())
}

fn call_original(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let prev = frame_states()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&(hwnd.0 as isize))
        .map(|s| s.orig_proc);
    if let Some(proc_ptr) = prev.filter(|&p| p != 0) {
        let func: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT =
            unsafe { std::mem::transmute(proc_ptr) };
        unsafe { CallWindowProcW(Some(func), hwnd, msg, wparam, lparam) }
    } else {
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }
}

unsafe extern "system" fn frame_wndproc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_NCCALCSIZE if lparam.0 != 0 => {
            if unsafe { IsIconic(hwnd) }.as_bool() {
                return call_original(hwnd, msg, wparam, lparam);
            }
            let target_rect = if wparam.0 != 0 {
                unsafe { &mut (*(lparam.0 as *mut NCCALCSIZE_PARAMS)).rgrc[0] }
            } else {
                unsafe { &mut *(lparam.0 as *mut RECT) }
            };
            if unsafe { IsZoomed(hwnd) }.as_bool() {
                let monitor = unsafe {
                    MonitorFromRect(target_rect as *const RECT, MONITOR_DEFAULTTONEAREST)
                };
                let mut mi = MONITORINFO {
                    cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                    ..Default::default()
                };
                if unsafe { GetMonitorInfoW(monitor, &mut mi) }.as_bool() {
                    let work = [mi.rcWork.left, mi.rcWork.top, mi.rcWork.right, mi.rcWork.bottom];
                    let monitor_rect = [
                        mi.rcMonitor.left,
                        mi.rcMonitor.top,
                        mi.rcMonitor.right,
                        mi.rcMonitor.bottom,
                    ];
                    let autohide = if work == monitor_rect {
                        let mut abd = APPBARDATA {
                            cbSize: std::mem::size_of::<APPBARDATA>() as u32,
                            ..Default::default()
                        };
                        let state = unsafe { SHAppBarMessage(ABM_GETSTATE, &mut abd) };
                        (state & (ABS_AUTOHIDE as usize)) != 0
                    } else {
                        false
                    };
                    let updated = compute_maximized_rect(work, monitor_rect, autohide);
                    target_rect.left = updated[0];
                    target_rect.top = updated[1];
                    target_rect.right = updated[2];
                    target_rect.bottom = updated[3];
                    return LRESULT(0);
                }
                return call_original(hwnd, msg, wparam, lparam);
            }

            let style = unsafe { GetWindowLongW(hwnd, GWL_STYLE) } as u32;
            let (frame_x, frame_y) = if (style & WS_THICKFRAME.0) != 0 {
                let raw_dpi = unsafe { GetDpiForWindow(hwnd) };
                resize_border(if raw_dpi == 0 { 96 } else { raw_dpi })
            } else {
                (0, 0)
            };

            let updated = compute_normal_rect(
                [
                    target_rect.left,
                    target_rect.top,
                    target_rect.right,
                    target_rect.bottom,
                ],
                frame_x,
                frame_y,
            );
            target_rect.left = updated[0];
            target_rect.top = updated[1];
            target_rect.right = updated[2];
            target_rect.bottom = updated[3];
            LRESULT(0)
        }
        // Suppress WM_SIZE(SIZE_MINIMIZED) before it reaches tao so tao does not emit
        // Resized(0, 0) / clear MAXIMIZED and tauri-runtime-wry does not collapse the
        // main WebView2 viewport to 0x0 while minimized (tao tracks minimized state via
        // IsIconic / WM_SYSCOMMAND), while asynchronously hiding WebView2 on the main thread.
        WM_SIZE if should_suppress_wm_size(wparam.0) => {
            schedule_visibility_sync(hwnd);
            LRESULT(0)
        }
        WM_SIZE | WM_SHOWWINDOW | WM_ACTIVATE => {
            if should_sync_on_restore_message(msg, wparam.0) && is_webview_hidden(hwnd) {
                schedule_visibility_sync(hwnd);
            }
            call_original(hwnd, msg, wparam, lparam)
        }
        WM_NCACTIVATE => {
            if !unsafe { IsIconic(hwnd) }.as_bool() {
                // Forward to tao with lParam = -1 so tao updates WindowState::is_active
                // (required for WindowEvent::Focused / is_focused()) while instructing
                // DefWindowProcW not to repaint a native non-client border.
                call_original(hwnd, msg, wparam, LPARAM(-1))
            } else {
                call_original(hwnd, msg, wparam, lparam)
            }
        }
        WM_NCDESTROY => {
            let result = call_original(hwnd, msg, wparam, lparam);
            frame_states()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&(hwnd.0 as isize));
            result
        }
        _ => call_original(hwnd, msg, wparam, lparam),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normal_rect_insets_sides_and_bottom_while_leaving_top_untouched() {
        assert_eq!(
            compute_normal_rect([100, 50, 1460, 770], 8, 8),
            [108, 50, 1452, 762]
        );
        // Asymmetric / high-DPI border metrics
        assert_eq!(
            compute_normal_rect([0, 0, 2000, 1200], 12, 14),
            [12, 0, 1988, 1186]
        );
    }

    #[test]
    fn normal_rect_preserves_negative_multi_monitor_coordinates() {
        assert_eq!(
            compute_normal_rect([-1920, -200, -560, 520], 8, 8),
            [-1912, -200, -568, 512]
        );
    }

    #[test]
    fn normal_rect_handles_zero_negative_and_degenerate_bounds_safely() {
        assert_eq!(
            compute_normal_rect([10, 20, 800, 600], 0, 0),
            [10, 20, 800, 600]
        );
        assert_eq!(
            compute_normal_rect([10, 20, 800, 600], -4, -6),
            [10, 20, 800, 600]
        );
        assert_eq!(compute_normal_rect([0, 0, 0, 0], 8, 8), [0, 0, 0, 0]);
        assert_eq!(compute_normal_rect([10, 20, 14, 24], 8, 8), [12, 20, 12, 20]);
    }

    #[test]
    fn maximized_rect_uses_work_area_when_taskbar_is_visible() {
        let work = [0, 0, 1920, 1032];
        let monitor = [0, 0, 1920, 1080];
        assert_eq!(compute_maximized_rect(work, monitor, false), work);
        assert_eq!(compute_maximized_rect(work, monitor, true), work);
    }

    #[test]
    fn maximized_rect_insets_bottom_by_one_px_only_when_autohide_covers_full_monitor() {
        let monitor = [0, 0, 1920, 1080];
        assert_eq!(
            compute_maximized_rect(monitor, monitor, true),
            [0, 0, 1920, 1079]
        );
        assert_eq!(
            compute_maximized_rect(monitor, monitor, false),
            [0, 0, 1920, 1080]
        );
        // Secondary monitor with negative x coordinates
        let secondary = [-1920, 0, 0, 1080];
        assert_eq!(
            compute_maximized_rect(secondary, secondary, true),
            [-1920, 0, 0, 1079]
        );
        // Zero-height degenerate rect does not invert
        let empty = [0, 100, 1920, 100];
        assert_eq!(compute_maximized_rect(empty, empty, true), empty);
    }

    #[test]
    fn suppresses_only_size_minimized_wm_size() {
        use windows::Win32::UI::WindowsAndMessaging::{
            SIZE_MAXHIDE, SIZE_MAXIMIZED, SIZE_MAXSHOW, SIZE_RESTORED,
        };

        assert!(should_suppress_wm_size(SIZE_MINIMIZED as usize));
        assert!(!should_suppress_wm_size(SIZE_RESTORED as usize));
        assert!(!should_suppress_wm_size(SIZE_MAXIMIZED as usize));
        assert!(!should_suppress_wm_size(SIZE_MAXSHOW as usize));
        assert!(!should_suppress_wm_size(SIZE_MAXHIDE as usize));
    }

    #[test]
    fn should_sync_on_restore_message_matches_non_minimized_size_show_and_activate() {
        use windows::Win32::UI::WindowsAndMessaging::{SIZE_MAXIMIZED, SIZE_RESTORED};

        assert!(!should_sync_on_restore_message(WM_SIZE, SIZE_MINIMIZED as usize));
        assert!(should_sync_on_restore_message(WM_SIZE, SIZE_RESTORED as usize));
        assert!(should_sync_on_restore_message(WM_SIZE, SIZE_MAXIMIZED as usize));

        assert!(!should_sync_on_restore_message(WM_SHOWWINDOW, 0));
        assert!(should_sync_on_restore_message(WM_SHOWWINDOW, 1));

        assert!(!should_sync_on_restore_message(WM_ACTIVATE, 0));
        assert!(!should_sync_on_restore_message(WM_ACTIVATE, 0x0001_0000));
        assert!(should_sync_on_restore_message(WM_ACTIVATE, 1));
        assert!(should_sync_on_restore_message(WM_ACTIVATE, 2));

        assert!(!should_sync_on_restore_message(WM_NCACTIVATE, 1));
    }

    #[test]
    fn target_bounds_for_reconcile_detects_mismatch_and_ignores_matching_or_empty_client_rect() {
        assert_eq!(
            target_bounds_for_reconcile([0, 0, 1280, 720], Some([0, 0, 1280, 720])),
            None
        );
        assert_eq!(
            target_bounds_for_reconcile([0, 0, 1280, 720], Some([0, 0, 800, 600])),
            Some([0, 0, 1280, 720])
        );
        assert_eq!(
            target_bounds_for_reconcile([0, 0, 1280, 720], None),
            Some([0, 0, 1280, 720])
        );
        assert_eq!(
            target_bounds_for_reconcile([10, 20, 1290, 740], Some([0, 0, 1200, 700])),
            Some([0, 0, 1280, 720])
        );
        assert_eq!(target_bounds_for_reconcile([0, 0, 0, 0], None), None);
        assert_eq!(target_bounds_for_reconcile([10, 10, 10, 500], None), None);
        assert_eq!(target_bounds_for_reconcile([10, 10, 500, 5], None), None);
    }

    #[test]
    fn recovery_limiter_enforces_budget_and_recovers_after_window_expires() {
        let mut limiter = RecoveryLimiter::new(3, Duration::from_secs(60));
        let t0 = Instant::now();

        assert!(limiter.record_at(t0));
        assert!(limiter.record_at(t0 + Duration::from_secs(10)));
        assert!(limiter.record_at(t0 + Duration::from_secs(20)));
        assert!(!limiter.record_at(t0 + Duration::from_secs(30)));
        assert!(!limiter.record_at(t0 + Duration::from_secs(59)));

        // First attempt expires at t0 + 60s
        assert!(limiter.record_at(t0 + Duration::from_secs(60)));
        assert!(!limiter.record_at(t0 + Duration::from_secs(65)));

        // Second attempt expires at t0 + 70s
        assert!(limiter.record_at(t0 + Duration::from_secs(70)));

        let mut zero_limiter = RecoveryLimiter::new(0, Duration::from_secs(60));
        assert!(!zero_limiter.record_at(t0));
    }

    #[test]
    fn process_failed_kind_name_maps_all_known_kinds_and_unknown() {
        assert_eq!(
            process_failed_kind_name(COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED.0),
            "browser_process_exited"
        );
        assert_eq!(
            process_failed_kind_name(COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED.0),
            "render_process_exited"
        );
        assert_eq!(
            process_failed_kind_name(
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE.0
            ),
            "render_process_unresponsive"
        );
        assert_eq!(
            process_failed_kind_name(
                COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED.0
            ),
            "frame_render_process_exited"
        );
        assert_eq!(
            process_failed_kind_name(COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED.0),
            "utility_process_exited"
        );
        assert_eq!(
            process_failed_kind_name(
                COREWEBVIEW2_PROCESS_FAILED_KIND_SANDBOX_HELPER_PROCESS_EXITED.0
            ),
            "sandbox_helper_process_exited"
        );
        assert_eq!(
            process_failed_kind_name(COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED.0),
            "gpu_process_exited"
        );
        assert_eq!(
            process_failed_kind_name(
                COREWEBVIEW2_PROCESS_FAILED_KIND_PPAPI_PLUGIN_PROCESS_EXITED.0
            ),
            "ppapi_plugin_process_exited"
        );
        assert_eq!(
            process_failed_kind_name(
                COREWEBVIEW2_PROCESS_FAILED_KIND_PPAPI_BROKER_PROCESS_EXITED.0
            ),
            "ppapi_broker_process_exited"
        );
        assert_eq!(
            process_failed_kind_name(COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED.0),
            "unknown_process_exited"
        );
        assert_eq!(process_failed_kind_name(-1), "unknown");
        assert_eq!(process_failed_kind_name(99), "unknown");
    }

    #[test]
    fn append_process_failed_log_writes_valid_structured_json_line() {
        let dir =
            std::env::temp_dir().join(format!("crossnode-win-frame-log-{}", uuid::Uuid::new_v4()));
        let file = dir.join("desktop-host.log");
        append_process_failed_log(
            &file,
            "main",
            COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED.0,
            "gpu_process_exited",
            "refresh_surface",
        );
        let written = std::fs::read_to_string(&file).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(written.trim()).unwrap();
        assert_eq!(parsed["lifecycle"], "webview_process_failed");
        assert_eq!(parsed["window"], "main");
        assert_eq!(
            parsed["kind"],
            COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED.0
        );
        assert_eq!(parsed["kind_name"], "gpu_process_exited");
        assert_eq!(parsed["action"], "refresh_surface");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
