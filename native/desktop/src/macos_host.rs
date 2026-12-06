use std::{io::{self, BufRead, Write}, path::PathBuf, process::{Child, ChildStdin},
    sync::Mutex, time::{Duration, Instant}};

pub const MAX_FRAME: usize = 8 * 1024 * 1024;

/// A macOS Owner shell does not expose WebView2/CDP. Its private child pipe is
/// still retained for graceful Host shutdown and consumed to prevent backpressure.
pub struct HostProcess {
    child: Mutex<Option<Child>>,
    input: Mutex<Option<ChildStdin>>,
    result: Mutex<Option<i32>>,
    log: PathBuf,
}
impl HostProcess {
    pub fn new(mut child: Child, log: PathBuf) -> Self {
        let input = child.stdin.take();
        Self { child: Mutex::new(Some(child)), input: Mutex::new(input), result: Mutex::new(None), log }
    }
    pub fn stop(&self) -> i32 { self.stop_with_timeout(Duration::from_secs(20)) }
    fn stop_with_timeout(&self, timeout: Duration) -> i32 {
        let mut owned = self.child.lock().unwrap();
        if let Some(mut child) = owned.take() {
            if let Some(input) = self.input.lock().unwrap().as_mut() {
                let _ = input.write_all(b"shutdown\n").and_then(|_| input.flush());
            }
            let deadline = Instant::now() + timeout;
            while Instant::now() < deadline {
                if let Ok(Some(status)) = child.try_wait() {
                    let code = status.code().unwrap_or(1);
                    *self.result.lock().unwrap() = Some(code);
                    self.input.lock().unwrap().take();
                    return code;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            if let Ok(mut log) = std::fs::OpenOptions::new().create(true).append(true).open(&self.log) {
                let _ = writeln!(log, "Desktop shutdown exceeded its deadline; stopping the owned Host process group. Cleanup may be incomplete.");
            }
            // The macOS launcher sets process_group(0) before spawning this exact
            // child; never signal a group derived from untrusted persisted state.
            #[cfg(target_os = "macos")]
            unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL); }
            #[cfg(not(target_os = "macos"))]
            let _ = child.kill();
            let _ = child.wait();
            self.input.lock().unwrap().take();
            *self.result.lock().unwrap() = Some(1);
        }
        self.result.lock().unwrap().unwrap_or(0)
    }
}
impl Drop for HostProcess { fn drop(&mut self) { self.stop(); } }

pub fn read_frame(reader: &mut impl BufRead) -> io::Result<Option<Vec<u8>>> {
    let mut frame = Vec::new();
    loop {
        let bytes = reader.fill_buf()?;
        if bytes.is_empty() {
            return if frame.is_empty() { Ok(None) } else {
                Err(io::Error::new(io::ErrorKind::UnexpectedEof, "Host pipe ended inside a frame"))
            };
        }
        let end = bytes.iter().position(|byte| *byte == b'\n');
        let count = end.map_or(bytes.len(), |index| index + 1);
        if frame.len() + count > MAX_FRAME {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "Host pipe frame too large"));
        }
        frame.extend_from_slice(&bytes[..count]);
        reader.consume(count);
        if end.is_some() { return Ok(Some(frame)); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Cursor, process::{Command, Stdio}};
    #[test]
    fn bootstrap_reader_preserves_subsequent_frames_and_rejects_truncation() {
        let mut input = Cursor::new(b"{\"desktop_launch\":\"http://127.0.0.1:1\"}\nnext\n");
        assert!(read_frame(&mut input).unwrap().unwrap().starts_with(b"{\"desktop_launch\""));
        assert_eq!(read_frame(&mut input).unwrap().unwrap(), b"next\n");
        assert_eq!(read_frame(&mut input).unwrap(), None);
        assert!(read_frame(&mut Cursor::new(b"unfinished")).is_err());
        assert!(read_frame(&mut Cursor::new(vec![b'x'; MAX_FRAME + 1])).is_err());
    }
    #[test]
    fn repeated_shutdown_keeps_the_actual_child_result() {
        let mut command = Command::new(env!("CROSSNODE_NODE"));
        command.args(["-e", "process.stdin.once('data',()=>process.exit(7))"])
            .stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
        #[cfg(target_os = "macos")]
        { use std::os::unix::process::CommandExt; command.process_group(0); }
        let child = command.spawn().unwrap();
        let host = HostProcess::new(child, std::env::temp_dir().join("crossnode-macos-host-test.log"));
        assert_eq!(host.stop_with_timeout(Duration::from_secs(5)), 7);
        assert_eq!(host.stop_with_timeout(Duration::from_millis(1)), 7);
    }
}
