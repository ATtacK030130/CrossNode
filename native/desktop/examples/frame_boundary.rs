//! Local-only Windows smoke test. This example never opens the real workbench.
#[cfg(not(windows))]
fn main() {}

#[cfg(windows)]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use std::{io::{Read,Write},net::TcpListener,sync::{Arc,atomic::{AtomicUsize,Ordering}},thread,time::Duration};
    use tauri::{Manager, WebviewWindowBuilder, WebviewUrl, webview::NewWindowResponse};
    // The browser may hold its data directory until the UI process exits.
    // Only the parent owns cleanup of the unique directory it created.
    let Some(profile) = std::env::var_os("CN_FRAME_EXAMPLE_CHILD") else {
        let dir = std::env::temp_dir().join(format!("cn-frame-smoke-{}",uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir)?;
        let status = std::process::Command::new(std::env::current_exe()?)
            .env("CN_FRAME_EXAMPLE_CHILD", &dir).status();
        for _ in 0..80 {
            if std::fs::remove_dir_all(&dir).is_ok() || !dir.exists() {break;}
            thread::sleep(Duration::from_millis(100));
        }
        if dir.exists() || !status?.success() {return Err("frame smoke or cleanup failed".into());}
        return Ok(());
    };
    let profile = std::path::PathBuf::from(profile);
    let server = TcpListener::bind("127.0.0.1:0")?;
    let origin = format!("http://{}", server.local_addr()?);
    thread::spawn(move || {
        for conn in server.incoming().flatten() {
            thread::spawn(move || {
                let mut conn = conn;
                let _ = conn.set_read_timeout(Some(Duration::from_secs(4)));
                let mut req = [0;2048];
                if let Ok(n) = conn.read(&mut req) {
                    let html = if req[..n].starts_with(b"GET / HTTP/") { PAGE } else { "" };
                    let _ = write!(conn,"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",html.len(),html);
                }
            });
        }
    });
    let result = Arc::new(AtomicUsize::new(2));
    let done = result.clone();
    tauri::Builder::default().setup(move |app| {
        app.add_capability(tauri::ipc::CapabilityBuilder::new("frame-smoke")
            .local(false).webview("main").remote(format!("{origin}/*"))
            .permission("core:window:allow-title"))?;
        let popups = Arc::new(AtomicUsize::new(0));
        let count = popups.clone();
        let handle = app.handle().clone();
        thread::spawn(move || { thread::sleep(Duration::from_secs(18)); handle.exit(2); });
        WebviewWindowBuilder::new(app,"main",WebviewUrl::External(origin.parse()?))
            .data_directory(profile).visible(false).title("frame-check")
            .initialization_script("window.crossnodeTestBridge = true;")
            .on_navigation(move |url| url.origin().ascii_serialization() == origin)
            .on_new_window(move |url,_| {
                count.fetch_add(if url.path()=="/owner" {1} else {100},Ordering::SeqCst);
                NewWindowResponse::Deny
            })
            .on_document_title_changed(move |w,title| {
                if !title.starts_with("result-") {return;}
                let n=popups.load(Ordering::SeqCst);
                println!("{title} popup-score={n}");
                let code=usize::from(title!="result-true-true-true" || n!=1);
                done.store(code,Ordering::SeqCst);
                w.app_handle().exit(code as i32);
            }).build()?;
        Ok(())
    }).build(tauri::generate_context!())?.run_return(|_,_|{});
    if result.load(Ordering::SeqCst)!=0 { return Err("frame smoke failed".into()); }
    Ok(())
}

#[cfg(windows)]
const PAGE: &str = r#"<!doctype html><body><script>
(async () => {
  const main = window.crossnodeTestBridge === true;
  let ipc=false;
  try { ipc=(await window.__TAURI_INTERNALS__.invoke('plugin:window|title',{label:'main'}))==='frame-check' } catch {}
  const check=(sandbox)=>new Promise(resolve=>{
    const f=document.createElement('iframe');
    if (sandbox) f.sandbox='allow-scripts allow-popups';
    addEventListener('message',e=>{if(e.source===f.contentWindow) resolve(e.data===true)});
    f.srcdoc="<script>window.open('/child');parent.postMessage(!window.crossnodeTestBridge && !window.isTauri && !window.ipc && !window.__TAURI_INTERNALS__, '*')<\/script>";
    document.body.append(f);
    setTimeout(()=>resolve(false),3000);
  });
  const sub=(await check(true)) && (await check(false));
  window.open('/owner');
  setTimeout(()=>{document.title=['result',main,ipc,sub].join('-')},600);
})();
</script>"#;
