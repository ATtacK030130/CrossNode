# CrossNode Windows frame policy

Base: crates.io `wry 0.57.1`, archive SHA-256 `759c50ddad0ef9913bb5496cb9d509a50433a3b78cb0238d61105526589cf0e9`. Apache-2.0 OR MIT, see the two upstream license files. Retain the copyright headers. This is a project-local fork.

The source tree, build script, README and licenses come from the Cargo-verified crate. The normalized manifest omits the upstream example targets. All behavior changes are in `src/webview2/mod.rs`. Compare this file with the pinned crate when reviewing or upgrading. Do not carry the patch forward without checking the WebView labels, frame policy and IPC fallback in the new Tauri runtime.

Only Windows Owner windows (`main`, `browser-dock`) get bootstrap scripts. Scripts run behind a top-frame guard. The application still enforces the exact Owner origin in its navigation and capability configuration. Web messages use the top-level Core event, a committed navigation and the current source. Resource requests to the IPC protocol are refused locally because they lack authoritative frame identity. Tauri 2.12.5 falls back to the message transport. Popup requests require a native main-frame match and a current navigation before calling the application.

Same-origin frames can still access their parent under web platform rules. Do not execute untrusted content in an unsandboxed same-origin document. This change does not remove browser-owned globals or give third-party plugins a sandbox.

On Windows MSVC run `cargo run --locked --manifest-path native/desktop/Cargo.toml --example frame_boundary` from the repository root with CROSSNODE_NODE pointing to Node 24. The example uses a hidden window, synthetic loopback content, and a fresh profile. No actual user session is opened.
