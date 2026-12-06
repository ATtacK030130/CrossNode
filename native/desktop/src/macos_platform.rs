//! Platform layout and environment are kept independent of Cocoa for unit tests.
use std::{ffi::{OsStr, OsString}, path::{Path, PathBuf}};

pub fn installed_runtime(executable: &Path) -> Result<PathBuf, &'static str> {
    let macos = executable.parent().ok_or("Missing application executable directory")?;
    let contents = macos.parent().ok_or("Missing application Contents directory")?;
    if macos.file_name() != Some(OsStr::new("MacOS"))
        || contents.file_name() != Some(OsStr::new("Contents")) {
        return Err("Installed macOS executable must be inside an application bundle");
    }
    Ok(contents.join("Resources/runtime"))
}

pub fn application_data(home: &Path) -> PathBuf {
    home.join("Library/Application Support/CrossnodeWorkstation")
}

pub fn control_root(storage: &Path, packaged: bool) -> PathBuf {
    if !packaged { return storage.to_path_buf(); }
    let mut sibling = storage.as_os_str().to_os_string();
    sibling.push(".control");
    PathBuf::from(sibling)
}

/// Finder has no login-shell PATH. Add known executable directories explicitly;
/// never source a user's shell startup files while launching the application.
pub fn command_path(runtime: &Path, home: &Path, inherited: Option<&OsStr>) -> OsString {
    let mut parts = vec![runtime.to_path_buf(), home.join(".local/bin"),
        PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/bin"), PathBuf::from("/bin"),
        PathBuf::from("/usr/sbin"), PathBuf::from("/sbin")];
    // Split using the target's delimiter even when this pure helper is unit-tested
    // on Windows. Relative/empty PATH entries would make CWD a command authority.
    if let Some(value) = inherited {
        for part in value.to_string_lossy().split(':').filter(|part| part.starts_with('/')) {
            let part = PathBuf::from(part);
            if !parts.contains(&part) { parts.push(part); }
        }
    }
    parts.iter().map(|path| path.as_os_str().to_string_lossy()).collect::<Vec<_>>().join(":").into()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bundle_resources_are_resolved_independently_of_cwd() {
        let bundle = std::env::temp_dir().join("Crossnode.app/Contents");
        assert_eq!(installed_runtime(&bundle.join("MacOS/crossnode-desktop")).unwrap(), bundle.join("Resources/runtime"));
        assert!(installed_runtime(Path::new("crossnode-desktop")).is_err());
        assert!(installed_runtime(&bundle.join("Resources/crossnode-desktop")).is_err());
    }
    #[test]
    fn first_install_logs_do_not_create_the_state_root() {
        let stable = std::env::temp_dir().join("CrossnodeWorkstation/installed/stable");
        let root = control_root(&stable, true);
        assert_eq!(root.parent(), stable.parent());
        assert_eq!(root.file_name(), Some(OsStr::new("stable.control")));
        assert_eq!(control_root(&stable, false), stable);
    }
    #[test]
    fn finder_path_keeps_bundled_node_first_and_excludes_cwd_entries() {
        let path = command_path(Path::new("/Applications/Crossnode.app/Contents/Resources/runtime"),
            Path::new("/Users/owner"), Some(OsStr::new(".:relative:/usr/bin:/custom/bin::/custom/bin")));
        let value = path.to_string_lossy();
        assert!(value.starts_with("/Applications/Crossnode.app/Contents/Resources/runtime:"));
        assert!(value.contains(Path::new("/Users/owner").join(".local/bin").to_string_lossy().as_ref()));
        assert_eq!(value.split(':').filter(|part| *part == "/usr/bin").count(), 1);
        assert_eq!(value.split(':').filter(|part| *part == "/custom/bin").count(), 1);
        assert!(!value.split(':').any(|part| part.is_empty() || part == "." || part == "relative"));
    }
    #[test]
    fn application_state_uses_application_support() {
        let home = std::env::temp_dir().join("owner");
        assert_eq!(application_data(&home), home.join("Library/Application Support/CrossnodeWorkstation"));
    }
}
