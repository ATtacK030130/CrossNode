use std::{
    collections::HashMap,
    ffi::c_void,
    sync::{Mutex, OnceLock},
};
use tauri::Manager;
use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC;
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
    Graphics::{
        Dwm::{
            DWM_WINDOW_CORNER_PREFERENCE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
            DwmExtendFrameIntoClientArea, DwmSetWindowAttribute,
        },
        Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow},
    },
    UI::{
        Controls::MARGINS,
        HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
        Shell::{ABM_GETSTATE, ABS_AUTOHIDE, APPBARDATA, SHAppBarMessage},
        WindowsAndMessaging::{
            CallWindowProcW, DefWindowProcW, GWL_STYLE, GWLP_WNDPROC, GetWindowLongW, IsIconic,
            IsZoomed, NCCALCSIZE_PARAMS, SIZE_MINIMIZED, SM_CXFRAME, SM_CXPADDEDBORDER,
            SM_CYFRAME, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
            SetWindowLongPtrW, SetWindowPos, WM_NCACTIVATE, WM_NCCALCSIZE, WM_NCDESTROY, WM_SIZE,
            WS_THICKFRAME,
        },
    },
};

static ORIG_WNDPROCS: OnceLock<Mutex<HashMap<isize, isize>>> = OnceLock::new();

fn orig_wndprocs() -> &'static Mutex<HashMap<isize, isize>> {
    ORIG_WNDPROCS.get_or_init(|| Mutex::new(HashMap::new()))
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

    let already_installed = orig_wndprocs()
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
            orig_wndprocs()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(key, prev);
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
    let prev = orig_wndprocs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&(hwnd.0 as isize))
        .copied();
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
        WM_NCCALCSIZE if wparam.0 != 0 && lparam.0 != 0 => {
            if unsafe { IsIconic(hwnd) }.as_bool() {
                return call_original(hwnd, msg, wparam, lparam);
            }
            let params = unsafe { &mut *(lparam.0 as *mut NCCALCSIZE_PARAMS) };
            if unsafe { IsZoomed(hwnd) }.as_bool() {
                let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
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
                    params.rgrc[0].left = updated[0];
                    params.rgrc[0].top = updated[1];
                    params.rgrc[0].right = updated[2];
                    params.rgrc[0].bottom = updated[3];
                    return LRESULT(0);
                }
                return call_original(hwnd, msg, wparam, lparam);
            }

            let style = unsafe { GetWindowLongW(hwnd, GWL_STYLE) } as u32;
            let (frame_x, frame_y) = if (style & WS_THICKFRAME.0) != 0 {
                let raw_dpi = unsafe { GetDpiForWindow(hwnd) };
                let dpi = if raw_dpi == 0 { 96 } else { raw_dpi };
                let padded = unsafe { GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi) };
                let fx = unsafe { GetSystemMetricsForDpi(SM_CXFRAME, dpi) } + padded;
                let fy = unsafe { GetSystemMetricsForDpi(SM_CYFRAME, dpi) } + padded;
                (fx, fy)
            } else {
                (0, 0)
            };

            let r = &mut params.rgrc[0];
            let updated = compute_normal_rect([r.left, r.top, r.right, r.bottom], frame_x, frame_y);
            r.left = updated[0];
            r.top = updated[1];
            r.right = updated[2];
            r.bottom = updated[3];
            LRESULT(0)
        }
        // Suppress WM_SIZE(SIZE_MINIMIZED) before it reaches tao so tao does not emit
        // Resized(0, 0) / clear MAXIMIZED and tauri-runtime-wry does not collapse the
        // main WebView2 viewport to 0x0 while minimized (tao tracks minimized state via
        // IsIconic / WM_SYSCOMMAND).
        WM_SIZE if should_suppress_wm_size(wparam.0) => LRESULT(0),
        WM_NCACTIVATE => {
            if !unsafe { IsIconic(hwnd) }.as_bool() {
                LRESULT(1)
            } else {
                call_original(hwnd, msg, wparam, lparam)
            }
        }
        WM_NCDESTROY => {
            let result = call_original(hwnd, msg, wparam, lparam);
            orig_wndprocs()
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
}
