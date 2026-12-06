use std::{fs, path::Path};
use tauri::WebviewWindow;
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowPlacement, SWP_NOACTIVATE, SWP_NOZORDER, SetWindowPos, WINDOWPLACEMENT,
};

/// Outer dimensions in logical pixels, including the title bar and frame.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SavedSize {
    pub width: f64,
    pub height: f64,
    pub maximized: bool,
}

pub fn load(file: &Path) -> Option<SavedSize> {
    let value: serde_json::Value = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
    let size = SavedSize {
        width: value["width"].as_f64()?,
        height: value["height"].as_f64()?,
        maximized: value["maximized"].as_bool()?,
    };
    (size.width.is_finite() && size.height.is_finite() && size.width > 0.0 && size.height > 0.0).then_some(size)
}

#[cfg(windows)]
pub fn capture(window: &WebviewWindow, last_maximized: bool) -> Result<SavedSize, Box<dyn std::error::Error>> {
    // Win32 retains normal bounds while maximized/minimized, so neither the
    // taskbar's minimized rectangle nor maximized bounds overwrite restore size.
    let mut placement = WINDOWPLACEMENT { length: std::mem::size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
    unsafe { GetWindowPlacement(windows::Win32::Foundation::HWND(window.hwnd()?.0), &mut placement)?; }
    let rect = placement.rcNormalPosition;
    let scale = window.scale_factor()?;
    let (width, height) = (
        f64::from(rect.right - rect.left) / scale,
        f64::from(rect.bottom - rect.top) / scale,
    );
    Ok(SavedSize { width, height, maximized: if window.is_minimized()? { last_maximized } else { window.is_maximized()? } })
}

#[cfg(target_os = "macos")]
pub fn capture(window: &WebviewWindow, last_maximized: bool) -> Result<SavedSize, Box<dyn std::error::Error>> {
    if window.is_minimized()? || window.is_maximized()? || window.is_fullscreen()? {
        return Err("Use the last normal window size while minimized, zoomed or fullscreen".into());
    }
    let dimensions = window.outer_size()?;
    let scale = window.scale_factor()?;
    Ok(SavedSize { width: f64::from(dimensions.width) / scale,
        height: f64::from(dimensions.height) / scale, maximized: last_maximized })
}

pub fn save(file: &Path, size: SavedSize) -> std::io::Result<()> {
    if let Some(parent) = file.parent() { fs::create_dir_all(parent)?; }
    let temporary = file.with_extension(format!("{}.tmp", std::process::id()));
    fs::write(&temporary, serde_json::json!({"width":size.width,"height":size.height,"maximized":size.maximized}).to_string())?;
    fs::rename(temporary, file)
}

fn inner_dimensions(work: (u32, u32), frame: (u32, u32), scale: f64, saved: Option<SavedSize>) -> (u32, u32) {
    let outer = saved.map(|size| (size.width * scale, size.height * scale))
        .unwrap_or((f64::from(work.0) * 0.89, f64::from(work.1) * 0.89));
    (
        (outer.0.round() as u32).min(work.0).saturating_sub(frame.0).max(1),
        (outer.1.round() as u32).min(work.1).saturating_sub(frame.1).max(1),
    )
}

pub fn place(window: &WebviewWindow, monitor: Option<&tauri::Monitor>, saved: Option<SavedSize>) -> tauri::Result<()> {
    let Some(monitor) = monitor else { return window.center(); };
    let work = monitor.work_area();
    // Apply the destination display's DPI before measuring its native frame.
    window.set_position(tauri::PhysicalPosition::new(work.position.x, work.position.y))?;
    let scale = window.scale_factor()?;
    let outer = window.outer_size()?;
    let inner = window.inner_size()?;
    let frame = (
        outer.width.saturating_sub(inner.width),
        outer.height.saturating_sub(inner.height),
    );
    let (width, height) = inner_dimensions((work.size.width, work.size.height), frame, scale, saved);
    window.set_min_size(Some(tauri::PhysicalSize::new(
        ((780.0 * scale).round() as u32).min(width),
        ((640.0 * scale).round() as u32).min(height),
    )))?;
    #[cfg(windows)]
    {
        // Set outer bounds directly so custom WM_NCCALCSIZE frames (zero top caption)
        // never suffer +caption height drift from Tao's AdjustWindowRectExForDpi call.
        let target_outer_w = width.saturating_add(frame.0).min(work.size.width).max(1);
        let target_outer_h = height.saturating_add(frame.1).min(work.size.height).max(1);
        let x = work.position.x + (work.size.width.saturating_sub(target_outer_w) / 2) as i32;
        let y = work.position.y + (work.size.height.saturating_sub(target_outer_h) / 2) as i32;
        if let Ok(raw_hwnd) = window.hwnd() {
            let hwnd = windows::Win32::Foundation::HWND(raw_hwnd.0);
            if unsafe {
                SetWindowPos(
                    hwnd,
                    None,
                    x,
                    y,
                    target_outer_w as i32,
                    target_outer_h as i32,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                )
            }
            .is_ok()
            {
                return Ok(());
            }
        }
    }
    window.set_size(tauri::PhysicalSize::new(width, height))?;
    let outer = window.outer_size()?;
    window.set_position(tauri::PhysicalPosition::new(
        work.position.x + (work.size.width.saturating_sub(outer.width) / 2) as i32,
        work.position.y + (work.size.height.saturating_sub(outer.height) / 2) as i32,
    ))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn first_launch_matches_reference_proportions() {
        assert_eq!(inner_dimensions((1920, 1032), (16, 39), 1.0, None), (1693, 879));
        assert_eq!(inner_dimensions((1920, 1032), (16, 39), 1.5, None), (1693, 879));
    }
    #[test]
    fn restored_size_tracks_dpi_and_fits_smaller_displays() {
        let saved = Some(SavedSize { width: 1400.0, height: 850.0, maximized: false });
        assert_eq!(inner_dimensions((2560, 1400), (20, 49), 1.25, saved), (1730, 1014));
        assert_eq!(inner_dimensions((1280, 720), (16, 39), 1.25, saved), (1264, 681));
    }
    #[test]
    fn settings_round_trip_and_invalid_preferences_use_default() {
        let directory = std::env::temp_dir().join(format!("crossnode-window-state-{}", uuid::Uuid::new_v4()));
        let file = directory.join("window-state.json");
        assert_eq!(load(&file), None);
        let size = SavedSize { width: 1368.0, height: 736.0, maximized: true };
        save(&file, size).unwrap(); assert_eq!(load(&file), Some(size));
        save(&file, SavedSize { maximized:false, ..size }).unwrap();
        assert!(!load(&file).unwrap().maximized);
        fs::write(&file, r#"{"width":0,"height":900,"maximized":false}"#).unwrap(); assert_eq!(load(&file), None);
        fs::write(&file, "incomplete").unwrap(); assert_eq!(load(&file), None);
        fs::remove_file(file).unwrap(); fs::remove_dir(directory).unwrap();
    }
}
