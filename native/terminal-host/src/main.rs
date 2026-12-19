//! Parent-owned terminal transports. Shell bytes never become control messages.
#[cfg(windows)]
mod windows;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod macos;

fn main() {
    #[cfg(windows)]
    windows::main();
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    macos::main();
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    compile_error!("The native terminal helper supports Windows, macOS, and Linux.");
}