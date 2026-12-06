//! Parent-owned terminal transports. Shell bytes never become control messages.
#[cfg(windows)]
mod windows;
#[cfg(target_os = "macos")]
mod macos;

fn main() {
    #[cfg(windows)]
    windows::main();
    #[cfg(target_os = "macos")]
    macos::main();
    #[cfg(not(any(windows, target_os = "macos")))]
    compile_error!("The native terminal helper supports Windows and macOS.");
}