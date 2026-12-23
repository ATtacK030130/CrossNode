use serde_json::{Value, json};
use std::{
    io::{self, BufRead, Write},
    path::PathBuf,
    process::ChildStdin,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc,
    },
};

pub const MAX_FRAME: usize = 8 * 1024 * 1024;
const MAX_QUEUED_BYTES: usize = 16 * 1024 * 1024;
const CONTROL_RESERVE_BYTES: usize = 64 * 1024;
type FailureCallback = Arc<dyn Fn(&'static str) + Send + Sync>;
struct OutputState {
    queued: AtomicUsize,
    failed: AtomicBool,
    reason: Mutex<Option<&'static str>>,
    on_failure: Mutex<Option<FailureCallback>>,
}
#[derive(Clone)]
pub struct HostInput {
    queue: mpsc::Sender<Vec<u8>>,
    state: Arc<OutputState>,
}
/// The writing half of a `HostInput` whose Host has not been spawned yet.
pub struct PendingHostInput {
    receiver: mpsc::Receiver<Vec<u8>>,
    state: Arc<OutputState>,
}
impl PendingHostInput {
    pub fn connect(self, mut input: ChildStdin) {
        let Self { receiver, state } = self;
        std::thread::spawn(move || {
            while let Ok(bytes) = receiver.recv() {
                let result = input.write_all(&bytes).and_then(|_| input.flush());
                state.queued.fetch_sub(bytes.len(), Ordering::AcqRel);
                if result.is_err() {
                    HostInput::fail(&state, "NATIVE_PIPE_WRITE_FAILED");
                    break;
                }
            }
        });
    }
}
impl HostInput {
    #[cfg(test)]
    pub fn test_queue() -> (Self, mpsc::Receiver<Vec<u8>>) {
        let (queue, reader) = mpsc::channel();
        (
            Self {
                queue,
                state: Arc::new(OutputState {
                    queued: AtomicUsize::new(0),
                    failed: AtomicBool::new(false),
                    reason: Mutex::new(None),
                    on_failure: Mutex::new(None),
                }),
            },
            reader,
        )
    }
    #[cfg(test)]
    pub fn new(input: ChildStdin) -> Self {
        let (host, pending) = Self::pending();
        pending.connect(input);
        host
    }
    pub fn pending() -> (Self, PendingHostInput) {
        // Bound bytes, not the number of small CDP events in a page-load burst.
        let (queue, receiver) = mpsc::channel::<Vec<u8>>();
        let state = Arc::new(OutputState {
            queued: AtomicUsize::new(0),
            failed: AtomicBool::new(false),
            reason: Mutex::new(None),
            on_failure: Mutex::new(None),
        });
        (Self { queue, state: state.clone() }, PendingHostInput { receiver, state })
    }
    fn fail(state: &Arc<OutputState>, reason: &'static str) -> bool {
        if state.failed.swap(true, Ordering::AcqRel) {
            return false;
        }
        if let Ok(mut saved) = state.reason.lock() {
            *saved = Some(reason);
        }
        let callback = state
            .on_failure
            .lock()
            .ok()
            .and_then(|callback| callback.clone());
        if let Some(callback) = callback {
            std::thread::spawn(move || callback(reason));
        }
        true
    }
    pub fn on_failure(&self, callback: impl Fn(&'static str) + Send + Sync + 'static) {
        let callback: FailureCallback = Arc::new(callback);
        if let Ok(mut slot) = self.state.on_failure.lock() {
            *slot = Some(callback.clone());
        }
        if self.state.failed.load(Ordering::Acquire) {
            let reason = self
                .state
                .reason
                .lock()
                .ok()
                .and_then(|reason| *reason)
                .unwrap_or("NATIVE_PIPE_CLOSED");
            std::thread::spawn(move || callback(reason));
        }
    }
    fn enqueue(&self, bytes: Vec<u8>, browser: bool) -> Result<(), String> {
        if browser && self.state.failed.load(Ordering::Acquire) {
            return Err("NATIVE_PIPE_CLOSED".into());
        }
        let length = bytes.len();
        let budget = MAX_QUEUED_BYTES + if browser { 0 } else { CONTROL_RESERVE_BYTES };
        if self
            .state
            .queued
            .try_update(Ordering::AcqRel, Ordering::Acquire, |size| {
                size.checked_add(length).filter(|size| *size <= budget)
            })
            .is_err()
        {
            self.disconnect("NATIVE_PIPE_BACKPRESSURE");
            return Err("NATIVE_PIPE_BACKPRESSURE".into());
        }
        if self.queue.send(bytes).is_err() {
            self.state.queued.fetch_sub(length, Ordering::AcqRel);
            Self::fail(&self.state, "NATIVE_PIPE_WRITE_FAILED");
            return Err("NATIVE_PIPE_CLOSED".into());
        }
        Ok(())
    }
    fn disconnect(&self, reason: &'static str) {
        if !Self::fail(&self.state, reason) {
            return;
        }
        // One bounded reserved frame rejects pending browser calls. Control for
        // shutdown/update remains usable even though browser delivery is closed.
        let mut frame = serde_json::to_vec(
            &json!({"native_browser":1,"type":"event","event":"disconnected",
            "params":{"reason":format!("Native browser transport disconnected: {reason}")}}),
        )
        .unwrap();
        frame.push(b'\n');
        self.state.queued.fetch_add(frame.len(), Ordering::AcqRel);
        if let Err(error) = self.queue.send(frame) {
            self.state.queued.fetch_sub(error.0.len(), Ordering::AcqRel);
        }
    }
    pub fn write(&self, value: Value) -> Result<(), String> {
        let browser = value["native_browser"] == 1;
        let mut bytes = serde_json::to_vec(&value).map_err(|_| "NATIVE_FRAME_INVALID")?;
        if bytes.len() > MAX_FRAME {
            return Err("NATIVE_FRAME_TOO_LARGE".into());
        }
        bytes.push(b'\n');
        self.enqueue(bytes, browser)
    }
    pub fn shutdown(&self) {
        let _ = self.enqueue(b"shutdown\n".to_vec(), false);
    }
    pub fn response(&self, id: &str, result: Result<Value, super::native_browser::NativeError>) {
        let frame = match result {
            Ok(value) => {
                json!({"native_browser":1,"type":"response","id":id,"ok":true,"result":value})
            }
            Err(error) => {
                json!({"native_browser":1,"type":"response","id":id,"ok":false,"error":{"code":error.code,"message":error.message}})
            }
        };
        if self.write(frame).is_err() {
            let _=self.write(json!({"native_browser":1,"type":"response","id":id,"ok":false,"error":{"code":"NATIVE_RESPONSE_TOO_LARGE","message":"The native browser response exceeded its transport bound or the transport closed."}}));
        }
    }
    pub fn event(&self, browser_id: Option<&str>, event: &str, params: Value) {
        let _=self.write(json!({"native_browser":1,"type":"event","browser_id":browser_id,"event":event,"params":params}));
    }
}
pub fn read_frame(reader: &mut impl BufRead) -> io::Result<Option<Vec<u8>>> {
    let mut frame = Vec::new();
    loop {
        let bytes = reader.fill_buf()?;
        if bytes.is_empty() {
            return if frame.is_empty() {
                Ok(None)
            } else {
                Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "Native pipe ended inside a frame",
                ))
            };
        }
        let length = bytes
            .iter()
            .position(|byte| *byte == b'\n')
            .map(|i| i + 1)
            .unwrap_or(bytes.len());
        if frame.len() + length > MAX_FRAME {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Native request exceeds frame limit",
            ));
        }
        let finished = bytes[length - 1] == b'\n';
        frame.extend_from_slice(&bytes[..length]);
        reader.consume(length);
        if finished {
            return Ok(Some(frame));
        }
    }
}
pub fn start(
    app: tauri::AppHandle,
    mut reader: impl BufRead + Send + 'static,
    input: HostInput,
    log: PathBuf,
) {
    let failure_app = app.clone();
    input.on_failure(move |reason| {
        if let Ok(mut log) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log)
        {
            let at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis();
            let _ = writeln!(
                log,
                "{}",
                json!({"native_browser_transport":"disconnected","reason":reason,"time_ms":at})
            );
        }
        super::native_browser::close_all(&failure_app);
        // Browser transport failure is not proof that the Host exited. Keep the
        // Owner window and unrelated sessions alive; EOF below handles real exit.
    });
    input.event(None, "ready", json!({"protocol":1,"owner_profiles":true}));
    std::thread::spawn(move || {
        loop {
            let frame = match read_frame(&mut reader) {
                Ok(Some(frame)) => frame,
                _ => break,
            };
            let Ok(message) = serde_json::from_slice::<Value>(&frame) else {
                continue;
            };
            if message["native_update"] == 1 && message["type"] == "response" {
                super::updater::response(&app, message);
                continue;
            }
            if message["native_update"] == 1 && message["type"] == "progress" {
                super::updater::progress(&app, message);
                continue;
            }
            if message["native_browser"] != 1 || message["type"] != "request" {
                continue;
            }
            let Some(id) = message["id"]
                .as_str()
                .filter(|id| !id.is_empty() && id.len() <= 160)
                .map(str::to_owned)
            else {
                continue;
            };
            let Some(method) = message["method"].as_str().map(str::to_owned) else {
                continue;
            };
            super::native_browser::dispatch(
                app.clone(),
                input.clone(),
                id,
                method,
                message["params"].clone(),
            );
        }
        // The sole trusted Host owns these surfaces; orphaned native Pages are not usable.
        super::native_browser::close_all(&app);
        if !super::updater::suppress_exit(&app) {
            app.exit(0);
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_messages_buffered_after_launch_line() {
        let mut cursor = io::Cursor::new(b"one\n{\"native_browser\":1}\n".to_vec());
        assert_eq!(read_frame(&mut cursor).unwrap().unwrap(), b"one\n");
        assert_eq!(
            read_frame(&mut cursor).unwrap().unwrap(),
            b"{\"native_browser\":1}\n"
        );
        assert!(read_frame(&mut cursor).unwrap().is_none());
    }
    #[test]
    fn bounded_and_truncated_frames_fail_closed() {
        assert!(read_frame(&mut io::Cursor::new(vec![b'a'; MAX_FRAME + 1])).is_err());
        assert!(read_frame(&mut io::Cursor::new(b"partial".to_vec())).is_err());
    }
    fn output() -> (HostInput, mpsc::Receiver<Vec<u8>>) {
        HostInput::test_queue()
    }
    #[test]
    fn small_page_event_bursts_preserve_all_frames_without_disconnect() {
        let (output, reader) = output();
        for _ in 0..20 {
            for number in 0u32..2048 {
                output.enqueue(number.to_le_bytes().to_vec(), true).unwrap();
            }
            assert!(!output.state.failed.load(Ordering::Acquire));
            for number in 0u32..2048 {
                let bytes = reader.recv().unwrap();
                assert_eq!(bytes, number.to_le_bytes());
                output.state.queued.fetch_sub(bytes.len(), Ordering::AcqRel);
            }
            assert_eq!(output.state.queued.load(Ordering::Acquire), 0);
        }
    }
    #[test]
    fn byte_overflow_reports_disconnect_once_and_preserves_shutdown() {
        let (output, reader) = output();
        output
            .state
            .queued
            .store(MAX_QUEUED_BYTES, Ordering::Release);
        assert_eq!(
            output.enqueue(vec![1], true),
            Err("NATIVE_PIPE_BACKPRESSURE".into())
        );
        assert!(output.state.failed.load(Ordering::Acquire));
        let failure: Value = serde_json::from_slice(&reader.recv().unwrap()).unwrap();
        assert_eq!(failure["event"], "disconnected");
        for _ in 0..20 {
            assert_eq!(
                output.enqueue(vec![2], true),
                Err("NATIVE_PIPE_CLOSED".into())
            );
        }
        assert!(reader.try_recv().is_err());
        output
            .write(json!({"native_update":1,"type":"request","id":"check","method":"status"}))
            .unwrap();
        let control: Value = serde_json::from_slice(&reader.recv().unwrap()).unwrap();
        assert_eq!(control["native_update"], 1);
        output.shutdown();
        assert_eq!(reader.recv().unwrap(), b"shutdown\n");
        assert!(
            output.state.queued.load(Ordering::Acquire) <= MAX_QUEUED_BYTES + CONTROL_RESERVE_BYTES
        );
    }
    #[test]
    fn actual_writer_loss_rejects_instead_of_acknowledging_delivery() {
        let (output, reader) = output();
        drop(reader);
        assert_eq!(
            output.enqueue(vec![1], true),
            Err("NATIVE_PIPE_CLOSED".into())
        );
        assert_eq!(output.state.queued.load(Ordering::Acquire), 0);
        assert_eq!(
            *output.state.reason.lock().unwrap(),
            Some("NATIVE_PIPE_WRITE_FAILED")
        );
    }
}
