//! A controlling PTY in a new POSIX session, owned by this helper's JSON parent.
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{ffi::CString, fs::File, io::{self, BufRead, Read, Write}, os::fd::FromRawFd,
    path::Path, ptr, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}, mpsc}, thread, time::Duration};

static STOP: AtomicBool = AtomicBool::new(false);
extern "C" fn stop(_: libc::c_int) { STOP.store(true, Ordering::Release); }
type Output = Arc<Mutex<io::Stdout>>;
fn emit(out: &Output, value: Value) {
    let mut out = out.lock().unwrap();
    if serde_json::to_writer(&mut *out, &value).map_err(io::Error::other)
        .and_then(|_| out.write_all(b"\n")).and_then(|_| out.flush()).is_err() {
        // Reap the terminal session before exiting on a broken parent pipe.
        STOP.store(true, Ordering::Release);
    }
}
fn invalid() -> io::Error { io::Error::new(io::ErrorKind::InvalidInput, "Invalid terminal request") }
fn line(reader: &mut impl BufRead) -> io::Result<Option<Value>> {
    let mut bytes = Vec::new();
    let n = reader.take(1_048_577).read_until(b'\n', &mut bytes)?;
    if n == 0 { return Ok(None); }
    if n > 1_048_576 || bytes.last() != Some(&b'\n') { return Err(invalid()); }
    serde_json::from_slice(&bytes).map(Some).map_err(io::Error::other)
}
fn size(value: &Value) -> io::Result<libc::winsize> {
    let cols = value["cols"].as_u64().filter(|n| *n > 0 && *n <= 32767).ok_or_else(invalid)?;
    let rows = value["rows"].as_u64().filter(|n| *n > 0 && *n <= 32767).ok_or_else(invalid)?;
    Ok(libc::winsize { ws_col: cols as u16, ws_row: rows as u16, ws_xpixel: 0, ws_ypixel: 0 })
}
fn absolute(value: &Value) -> io::Result<CString> {
    let text = value.as_str().filter(|s| Path::new(s).is_absolute()).ok_or_else(invalid)?;
    CString::new(text).map_err(io::Error::other)
}

/// Keep the leader unreaped while enumerating its session. Its reserved PID
/// prevents cleanup from mistaking a recycled session for our own one.
struct Session { pid: libc::pid_t, reaped: bool }
impl Session {
    fn exited(&self) -> io::Result<bool> {
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let result = unsafe { libc::waitid(libc::P_PID, self.pid as libc::id_t, &mut info,
            libc::WEXITED | libc::WNOHANG | libc::WNOWAIT) };
        if result == -1 {
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::Interrupted { return Ok(false); }
            return Err(error);
        }
        Ok(unsafe { info.si_pid() } == self.pid)
    }
    fn kill_members(&self) {
        // Interactive shells create foreground process groups per job. Kill
        // all members of this PTY session, not only the shell's process group.
        unsafe { libc::kill(-self.pid, libc::SIGKILL); libc::kill(self.pid, libc::SIGKILL); }
        #[cfg(target_os = "macos")]
        {
            let count = unsafe { libc::proc_listallpids(ptr::null_mut(), 0) };
            if count > 0 {
                let mut pids = vec![0 as libc::pid_t; count as usize + 256];
                let found = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(),
                    (pids.len() * std::mem::size_of::<libc::pid_t>()) as libc::c_int) };
                for pid in pids.into_iter().take(found.max(0) as usize) {
                    if pid > 1 && pid != self.pid && unsafe { libc::getsid(pid) } == self.pid {
                        unsafe { libc::kill(pid, libc::SIGKILL); }
                    }
                }
            }
        }
        #[cfg(target_os = "linux")]
        {
            if let Ok(entries) = std::fs::read_dir("/proc") {
                for entry in entries.flatten() {
                    if let Some(pid) = entry.file_name().to_str().and_then(|s| s.parse::<libc::pid_t>().ok()) {
                        if pid > 1 && pid != self.pid && unsafe { libc::getsid(pid) } == self.pid {
                            unsafe { libc::kill(pid, libc::SIGKILL); }
                        }
                    }
                }
            }
        }
        unsafe { libc::kill(-self.pid, libc::SIGKILL); libc::kill(self.pid, libc::SIGKILL); }
    }
    fn finish(&mut self) -> io::Result<i32> {
        self.kill_members();
        let mut status = 0;
        loop {
            let result = unsafe { libc::waitpid(self.pid, &mut status, 0) };
            if result == self.pid { self.reaped = true; break; }
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::Interrupted { return Err(error); }
        }
        Ok(if libc::WIFEXITED(status) { libc::WEXITSTATUS(status) }
            else { 128 + libc::WTERMSIG(status) })
    }
}
impl Drop for Session {
    fn drop(&mut self) { if !self.reaped { let _ = self.finish(); } }
}

fn run(out: Output) -> io::Result<()> {
    let init = line(&mut io::stdin().lock())?.ok_or_else(invalid)?;
    if init["type"] != "start" { return Err(invalid()); }
    // Allocate/validate before fork. The child uses only async-signal-safe calls
    // until execv replaces its process image.
    let executable = absolute(&init["executable"])?;
    let cwd = absolute(&init["cwd"])?;
    let args = init["args"].as_array().ok_or_else(invalid)?;
    let mut values = vec![executable.clone()];
    for arg in args { values.push(CString::new(arg.as_str().ok_or_else(invalid)?).map_err(io::Error::other)?); }
    let mut argv: Vec<*const libc::c_char> = values.iter().map(|arg| arg.as_ptr()).collect();
    argv.push(ptr::null());
    let mut dimensions = size(&init)?;
    let mut master = -1;
    let pid = unsafe { libc::forkpty(&mut master, ptr::null_mut(), ptr::null_mut(), &mut dimensions) };
    if pid == -1 { return Err(io::Error::last_os_error()); }
    if pid == 0 { unsafe {
        libc::signal(libc::SIGPIPE, libc::SIG_DFL);
        libc::signal(libc::SIGINT, libc::SIG_DFL);
        libc::signal(libc::SIGTERM, libc::SIG_DFL);
        if libc::chdir(cwd.as_ptr()) != 0 { libc::_exit(127); }
        libc::execv(executable.as_ptr(), argv.as_ptr());
        libc::_exit(127);
    } }
    let mut session = Session { pid, reaped: false };
    if unsafe { libc::fcntl(master, libc::F_SETFL, libc::O_NONBLOCK) } == -1 {
        let error = io::Error::last_os_error();
        unsafe { libc::close(master); }
        return Err(error);
    }
    let mut writer = unsafe { File::from_raw_fd(master) };
    let mut reader = writer.try_clone()?;
    let (drained_tx, drained) = mpsc::channel();
    let output = out.clone();
    thread::spawn(move || {
        let mut bytes = [0u8; 16384];
        loop { match reader.read(&mut bytes) {
            Ok(0) => break,
            Ok(n) => emit(&output, json!({"type":"data", "data":STANDARD.encode(&bytes[..n])})),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                let mut poll = libc::pollfd { fd: master, events: libc::POLLIN, revents: 0 };
                unsafe { libc::poll(&mut poll, 1, 25); }
            },
            Err(_) => break,
        } }
        let _ = drained_tx.send(());
    });
    // TERM and broken output trigger cleanup even while the JSON parent's next
    // line is incomplete. Shell output remains separate from this channel.
    let (send, receive) = mpsc::sync_channel(32);
    thread::spawn(move || {
        let stdin = io::stdin(); let mut reader = stdin.lock();
        loop {
            let value = match line(&mut reader) { Ok(Some(value)) => value, _ => json!({"type":"close"}) };
            let close = value["type"] == "close";
            if close { STOP.store(true, Ordering::Release); }
            if send.try_send(value).is_err() { STOP.store(true, Ordering::Release); break; }
            if close { break; }
        }
    });
    emit(&out, json!({"type":"ready", "pid":pid}));
    while !STOP.load(Ordering::Acquire) && !session.exited()? {
        let message = match receive.recv_timeout(Duration::from_millis(25)) {
            Ok(message) => message,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => break,
        };
        let id = message["id"].as_u64();
        let result = match message["type"].as_str() {
            Some("input") => message["data"].as_str().ok_or_else(invalid)
                .and_then(|data| STANDARD.decode(data).map_err(io::Error::other))
                .and_then(|bytes| write_input(&mut writer, master, &bytes)),
            Some("resize") => size(&message).and_then(|dimensions| {
                if unsafe { libc::ioctl(master, libc::TIOCSWINSZ, &dimensions) } == -1 {
                    Err(io::Error::last_os_error())
                } else { Ok(()) }
            }),
            Some("close") => break,
            _ => Err(invalid()),
        };
        match result {
            Ok(()) => emit(&out, json!({"type":"ack", "id":id})),
            Err(_) if STOP.load(Ordering::Acquire) => break,
            Err(error) => { emit(&out, json!({"type":"error", "id":id, "code":"PTY_IO_ERROR", "os_error":error.raw_os_error()})); break; }
        }
    }
    let code = session.finish()?;
    let _ = drained.recv_timeout(Duration::from_millis(1000));
    emit(&out, json!({"type":"exit", "code":code}));
    Ok(())
}
fn write_input(writer: &mut File, fd: libc::c_int, mut bytes: &[u8]) -> io::Result<()> {
    while !bytes.is_empty() {
        if STOP.load(Ordering::Acquire) { return Err(io::ErrorKind::Interrupted.into()); }
        match writer.write(bytes) {
            Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
            Ok(n) => bytes = &bytes[n..],
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                let mut poll = libc::pollfd { fd, events: libc::POLLOUT, revents: 0 };
                unsafe { libc::poll(&mut poll, 1, 25); }
            },
            Err(error) => return Err(error),
        }
    }
    Ok(())
}
pub fn main() {
    unsafe { libc::signal(libc::SIGTERM, stop as *const () as libc::sighandler_t); libc::signal(libc::SIGINT, stop as *const () as libc::sighandler_t); }
    let out = Arc::new(Mutex::new(io::stdout()));
    if let Err(error) = run(out.clone()) {
        emit(&out, json!({"type":"error", "code":"PTY_START_FAILED", "os_error":error.raw_os_error()}));
        std::process::exit(125);
    }
}
