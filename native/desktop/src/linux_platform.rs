//! Linux platform layout and environment helpers, kept independent of GTK/WebKit for unit tests.
use std::{
    ffi::{OsStr, OsString},
    path::{Path, PathBuf},
};

/// Resolve the runtime root from an installed or source-built Linux binary path.
/// Supports:
/// - `<root>/dist/native/crossnode-desktop` (source build or Arch `/opt/crossnode`)
/// - `<root>/crossnode-desktop` alongside `<root>/dist/native/workbench-host.mjs`
/// - `<prefix>/bin/crossnode-desktop` with `<prefix>/lib/crossnode` or `<prefix>/share/crossnode`
pub fn installed_runtime(executable: &Path) -> Result<PathBuf, &'static str> {
    let bin_dir = executable
        .parent()
        .ok_or("Missing application executable directory")?;
    if bin_dir.file_name() == Some(OsStr::new("native"))
        && bin_dir.parent().and_then(Path::file_name) == Some(OsStr::new("dist"))
    {
        if let Some(root) = bin_dir.parent().and_then(Path::parent) {
            return Ok(root.to_path_buf());
        }
    }
    if bin_dir.join("runtime").is_dir() {
        return Ok(bin_dir.join("runtime"));
    }
    if bin_dir.join("dist/native/workbench-host.mjs").is_file()
        || bin_dir.join("dist/native/cn-boot.cjs").is_file()
    {
        return Ok(bin_dir.to_path_buf());
    }
    if bin_dir.file_name() == Some(OsStr::new("bin")) {
        if let Some(prefix) = bin_dir.parent() {
            for candidate in [
                prefix.join("lib/crossnode/runtime"),
                prefix.join("lib/crossnode"),
                prefix.join("share/crossnode"),
            ] {
                if candidate.is_dir() {
                    return Ok(candidate);
                }
            }
        }
    }
    Err("Could not locate the Crossnode runtime directory beside the Linux executable")
}

/// Resolve the runtime root for source/packaged Linux runs.
/// Checks explicit `CROSSNODE_ROOT`, then executable-relative layout (important when
/// built via `makepkg` and installed into `/opt/crossnode` after the build dir is deleted),
/// and finally the compile-time source checkout root.
pub fn resolve_runtime_root(
    executable: &Path,
    packaged: bool,
    explicit_root: Option<&OsStr>,
    compile_source_root: &Path,
) -> Result<PathBuf, &'static str> {
    if let Some(root) = explicit_root.filter(|value| !value.is_empty()) {
        if !root.to_string_lossy().starts_with('/') {
            return Err("CROSSNODE_ROOT must be an absolute path");
        }
        return Ok(PathBuf::from(root));
    }
    if packaged {
        return installed_runtime(executable);
    }
    if let Ok(resolved) = installed_runtime(executable) {
        return Ok(resolved);
    }
    Ok(compile_source_root.to_path_buf())
}

/// XDG Base Directory compliant data directory matching `packages/platform/src/paths.ts`.
pub fn application_data(home: &Path, xdg_data_home: Option<&OsStr>) -> PathBuf {
    if let Some(raw) = xdg_data_home {
        let text = raw.to_string_lossy();
        let trimmed = text.trim();
        if trimmed.starts_with('/') {
            return PathBuf::from(trimmed).join("CrossnodeWorkstation");
        }
    }
    home.join(".local/share/CrossnodeWorkstation")
}

pub fn control_root(storage: &Path, packaged: bool) -> PathBuf {
    if !packaged {
        return storage.to_path_buf();
    }
    let mut sibling = storage.as_os_str().to_os_string();
    sibling.push(".control");
    PathBuf::from(sibling)
}

/// Whether the runtime directory is an immutable system installation (e.g. `/opt/crossnode`, `/usr/...`)
/// whose state must live in user XDG data storage rather than `<root>/.crossnode`.
pub fn should_use_user_data_root(root: &Path, packaged: bool, has_explicit_data: bool) -> bool {
    if packaged || has_explicit_data {
        return true;
    }
    let text = root.to_string_lossy();
    text.starts_with("/opt/") || text.starts_with("/usr/")
}

/// A system package uses the distribution's Node. Never execute a build user's
/// embedded node path from an installed package after the build tree has gone.
#[cfg(target_os = "linux")]
pub fn launch_paths(root: &Path, home: &Path, packaged: bool) -> Result<(bool, PathBuf, PathBuf), &'static str> {
    let explicit = std::env::var_os("CROSSNODE_INSTALLED_DATA").filter(|v| !v.is_empty()).map(PathBuf::from);
    if explicit.as_ref().is_some_and(|path| !path.is_absolute()) {
        return Err("CROSSNODE_INSTALLED_DATA must be absolute");
    }
    let installed = should_use_user_data_root(root, packaged, explicit.is_some());
    let data = explicit.unwrap_or_else(|| if installed {
        application_data(home, std::env::var_os("XDG_DATA_HOME").as_deref()).join("installed/stable")
    } else { root.join(".crossnode") });
    let bundled = root.join("node");
    let node = if packaged {
        bundled
    } else if let Some(node) = std::env::var_os("CROSSNODE_NODE").filter(|v| !v.is_empty()) {
        PathBuf::from(node)
    } else if bundled.is_file() {
        bundled
    } else if installed {
        // Resolve via command_path (preserves user fnm/nvm/mise Node 24 ahead of /usr/bin/node).
        PathBuf::from("node")
    } else {
        option_env!("CROSSNODE_NODE").map(PathBuf::from).filter(|p| p.is_file()).unwrap_or_else(|| "node".into())
    };
    Ok((installed, data, node))
}

/// Desktop launchers (.desktop) often lack a login-shell PATH. Add standard Linux executable
/// directories explicitly without sourcing user shell startup files.
pub fn command_path(runtime: &Path, home: &Path, inherited: Option<&OsStr>) -> OsString {
    let mut parts = vec![runtime.to_path_buf()];
    if let Some(value) = inherited {
        for part in value
            .to_string_lossy()
            .split(':')
            .filter(|part| part.starts_with('/'))
        {
            let part = PathBuf::from(part);
            if !parts.contains(&part) {
                parts.push(part);
            }
        }
    }
    // Preserve a login shell's Node/CLI selection ahead of system fallbacks.
    for part in [home.join(".local/bin"), "/usr/local/bin".into(), "/usr/bin".into(), "/bin".into(),
                 "/usr/local/sbin".into(), "/usr/sbin".into(), "/sbin".into()] {
        if !parts.contains(&part) { parts.push(part); }
    }
    parts
        .iter()
        .map(|path| path.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join(":")
        .into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installed_runtime_resolves_dist_native_layout() {
        let exe = Path::new("/opt/crossnode/dist/native/crossnode-desktop");
        assert_eq!(installed_runtime(exe).unwrap(), PathBuf::from("/opt/crossnode"));
        assert_eq!(
            resolve_runtime_root(exe, false, None, Path::new("/tmp/deleted-build")).unwrap(),
            PathBuf::from("/opt/crossnode")
        );
        assert_eq!(
            resolve_runtime_root(exe, false, Some(OsStr::new("/srv/custom")), Path::new("/tmp/src"))
                .unwrap(),
            PathBuf::from("/srv/custom")
        );
        assert!(
            resolve_runtime_root(exe, false, Some(OsStr::new("relative/root")), Path::new("/tmp/src"))
                .is_err()
        );
    }

    #[test]
    fn control_root_stays_sibling_when_packaged() {
        let stable = Path::new("/home/archuser/.local/share/CrossnodeWorkstation/installed/stable");
        assert_eq!(
            control_root(stable, true).file_name(),
            Some(OsStr::new("stable.control"))
        );
        assert_eq!(control_root(stable, false), stable);
    }

    #[test]
    fn application_data_follows_xdg_data_home_and_ignores_relative_values() {
        let home = Path::new("/home/archuser");
        assert_eq!(
            application_data(home, None),
            home.join(".local/share/CrossnodeWorkstation")
        );
        assert_eq!(
            application_data(home, Some(OsStr::new("/var/data/xdg"))),
            Path::new("/var/data/xdg").join("CrossnodeWorkstation")
        );
        assert_eq!(
            application_data(home, Some(OsStr::new("relative/xdg"))),
            home.join(".local/share/CrossnodeWorkstation")
        );
    }

    #[test]
    fn system_install_roots_store_state_in_user_data_directory() {
        assert!(should_use_user_data_root(Path::new("/opt/crossnode"), false, false));
        assert!(should_use_user_data_root(Path::new("/usr/lib/crossnode"), false, false));
        assert!(should_use_user_data_root(Path::new("/home/u/work"), true, false));
        assert!(!should_use_user_data_root(Path::new("/home/u/work"), false, false));
    }

    #[test]
    fn desktop_path_keeps_runtime_first_and_excludes_relative_entries() {
        let home = Path::new("/home/archuser");
        let path = command_path(
            Path::new("/opt/crossnode"),
            home,
            Some(OsStr::new(".:relative:/home/archuser/.nvm/bin:/usr/bin:/home/archuser/.cargo/bin::/usr/bin")),
        );
        let value = path.to_string_lossy();
        assert!(value.starts_with("/opt/crossnode:/home/archuser/.nvm/bin:/usr/bin:"));
        assert!(value.contains(home.join(".local/bin").to_string_lossy().as_ref()));
        assert!(value.contains("/home/archuser/.cargo/bin"));
        assert_eq!(value.split(':').filter(|part| *part == "/usr/bin").count(), 1);
        assert!(!value.split(':').any(|part| part.is_empty() || part == "." || part == "relative"));
    }
}
