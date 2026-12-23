//! The splash is drawn before any page can be read. The Owner page therefore reports the few
//! settings that change how it looks, and the next launch starts from the saved copy.
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::Manager;

use crate::window_state::{self, LIGHT_BG};

pub const CLASSIC_BG: tauri::window::Color = tauri::window::Color(247, 247, 245, 255);
const LOCALES: &[&str] = &["zh-CN", "zh-TW", "en"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Look {
    pub classic: bool,
    pub rail_open: bool,
    pub locale: &'static str,
}

impl Look {
    /// Only known values are kept: this text ends up inside the splash script.
    fn parse(palette: &str, rail_open: bool, locale: &str) -> Option<Self> {
        let classic = match palette {
            "classic" => true,
            "ivory" => false,
            _ => return None,
        };
        let locale = LOCALES.iter().copied().find(|known| *known == locale)?;
        Some(Self { classic, rail_open, locale })
    }

    fn json(&self) -> serde_json::Value {
        serde_json::json!({
            "light_palette": if self.classic { "classic" } else { "ivory" },
            "rail_open": self.rail_open,
            "locale": self.locale,
        })
    }
}

pub fn load(file: &Path) -> Option<Look> {
    let value: serde_json::Value = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    Look::parse(value["light_palette"].as_str()?, value["rail_open"].as_bool()?, value["locale"].as_str()?)
}

fn save(file: &Path, look: Look) -> std::io::Result<()> {
    if let Some(parent) = file.parent() { std::fs::create_dir_all(parent)?; }
    let temporary = file.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&temporary, look.json().to_string())?;
    std::fs::rename(temporary, file)
}

/// Parameters of `starting.js`. `waiting` means a previous window is still closing;
/// `page` is the logical size the page is expected to have when it is shown.
pub fn splash_parameters(dark: bool, look: Option<Look>, waiting: bool, page: (f64, f64)) -> String {
    serde_json::json!({
        "dark": dark,
        "classic": look.is_some_and(|look| look.classic),
        "railOpen": look.is_none_or(|look| look.rail_open),
        "locale": look.map(|look| look.locale),
        "waiting": waiting,
        "page": [page.0, page.1],
    }).to_string()
}

pub fn background(color: tauri::window::Color, look: Option<Look>) -> tauri::window::Color {
    if color == LIGHT_BG && look.is_some_and(|look| look.classic) { CLASSIC_BG } else { color }
}

#[derive(Clone)]
pub struct LookStore {
    file: PathBuf,
    saved: Arc<Mutex<Option<Look>>>,
}

impl LookStore {
    pub fn new(file: PathBuf, saved: Option<Look>) -> Self {
        Self { file, saved: Arc::new(Mutex::new(saved)) }
    }
    /// Holding the lock across the write keeps two quick changes in order.
    fn update(&self, look: Look) {
        let Ok(mut saved) = self.saved.lock() else { return; };
        if *saved != Some(look) && save(&self.file, look).is_ok() { *saved = Some(look); }
    }
    fn current(&self) -> Option<Look> {
        self.saved.lock().ok().and_then(|saved| *saved)
    }
}

pub fn background_for_theme(app: &tauri::AppHandle, theme: tauri::Theme) -> tauri::window::Color {
    let look = app.try_state::<LookStore>().and_then(|store| store.current());
    background(window_state::background_color_for_theme(theme), look)
}

#[tauri::command]
pub async fn startup_look(
    window: tauri::Webview, store: tauri::State<'_, LookStore>,
    light_palette: String, rail_open: bool, locale: String,
) -> Result<(), String> {
    if window.label() != "main" { return Ok(()); }
    let look = Look::parse(&light_palette, rail_open, &locale).ok_or("INVALID_LOOK")?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.update(look)).await.map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::window_state::DARK_BG;

    #[test]
    fn saved_look_round_trips_and_rejects_unknown_values() {
        let directory = std::env::temp_dir().join(format!("crossnode-startup-look-{}", uuid::Uuid::new_v4()));
        let file = directory.join("startup-look.json");
        assert_eq!(load(&file), None);
        let look = Look::parse("classic", false, "zh-TW").unwrap();
        let store = LookStore::new(file.clone(), None);
        store.update(look);
        assert_eq!((load(&file), store.current()), (Some(look), Some(look)));
        assert_eq!(Look::parse("sepia", true, "en"), None);
        assert_eq!(Look::parse("ivory", true, "</script>"), None);
        std::fs::write(&file, r#"{"light_palette":"ivory","rail_open":"yes","locale":"en"}"#).unwrap();
        assert_eq!(load(&file), None);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn splash_uses_saved_look_and_safe_defaults() {
        let value = |text: String| serde_json::from_str::<serde_json::Value>(&text).unwrap();
        assert_eq!(value(splash_parameters(true, None, false, (1360.0, 720.0))),
            serde_json::json!({"dark":true,"classic":false,"railOpen":true,"locale":null,"waiting":false,"page":[1360.0,720.0]}));
        let look = Look::parse("classic", false, "en");
        assert_eq!(value(splash_parameters(false, look, true, (1280.5, 700.0))),
            serde_json::json!({"dark":false,"classic":true,"railOpen":false,"locale":"en","waiting":true,"page":[1280.5,700.0]}));
        assert_eq!(background(LIGHT_BG, look), CLASSIC_BG);
        assert_eq!(background(DARK_BG, look), DARK_BG);
        assert_eq!(background(LIGHT_BG, None), LIGHT_BG);
    }
}
