//! Native macOS UserNotifications (UNUserNotificationCenter) bridge.
//!
//! Unlike the legacy NSUserNotificationCenter path in mac-notification-sys
//! (which omits `shouldPresentNotification:` and silently suppresses banners
//! whenever the app is still frontmost—such as after Cmd+M / minimizing without
//! switching apps), UNUserNotificationCenter with a delegate always presents
//! banners + sound and restores the main window when clicked.
use std::{
    cell::RefCell,
    fs,
    io::Write,
    path::PathBuf,
    ptr::NonNull,
    sync::{Mutex, OnceLock},
};

use block2::{DynBlock, RcBlock};
use objc2::{
    AnyThread, DefinedClass, MainThreadMarker, define_class, msg_send,
    rc::{Retained, autoreleasepool},
    runtime::{AnyClass, AnyObject, Bool, NSObject},
};
use objc2_app_kit::NSApplication;
use objc2_foundation::NSString;
use serde_json::json;
use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;
use uuid::Uuid;

#[link(name = "UserNotifications", kind = "framework")]
unsafe extern "C" {}

/// UNAuthorizationOptions: Badge (1<<0) | Sound (1<<1) | Alert (1<<2)
pub const AUTH_OPTIONS_BADGE_SOUND_ALERT: usize = (1 << 0) | (1 << 1) | (1 << 2);

/// UNNotificationPresentationOptions: Sound (1<<1) | List (1<<3) | Banner (1<<4)
pub const PRESENTATION_OPTIONS_BANNER_LIST_SOUND: usize = (1 << 1) | (1 << 3) | (1 << 4);

/// UNAuthorizationStatus values that do not allow posting. Every other status
/// (authorized, provisional, or one added later) is left for the system to judge.
const STATUS_NOT_DETERMINED: isize = 0;
const STATUS_DENIED: isize = 1;

/// How a notification ended when nothing went wrong. A failure is an `Err`, and
/// only a failure lets the page fall back to the legacy notification path.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Delivery {
    /// The system accepted it.
    Accepted,
    /// The user turned notifications off for Crossnode.
    Declined,
    /// The first-launch prompt has not been answered yet.
    AwaitingPermission,
}

impl Delivery {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Accepted => "accepted",
            Self::Declined => "declined",
            Self::AwaitingPermission => "awaiting_permission",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Next {
    Post,
    Skip(Delivery),
    Fail(String),
}

/// `refusal` is the error the system gave instead of an answer at startup.
fn next_step(status: isize, refusal: Option<String>) -> Next {
    match (status, refusal) {
        (STATUS_DENIED, _) => Next::Skip(Delivery::Declined),
        (STATUS_NOT_DETERMINED, Some(error)) => Next::Fail(error),
        (STATUS_NOT_DETERMINED, None) => Next::Skip(Delivery::AwaitingPermission),
        _ => Next::Post,
    }
}

static AUTHORIZATION_REFUSAL: Mutex<Option<String>> = Mutex::new(None);
static DIAGNOSTIC_LOG: OnceLock<PathBuf> = OnceLock::new();

/// Keeps the stage and error code only; notification text never reaches the log.
fn record_failure(stage: &str, error: &str) {
    let Some(path) = DIAGNOSTIC_LOG.get() else { return };
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{}", json!({"lifecycle":"macos_notification","stage":stage,"error":error}));
    }
}

/// `domain:code` of an NSError, or None when the call succeeded.
fn error_code(error: *mut AnyObject) -> Option<String> {
    let error = NonNull::new(error)?;
    // SAFETY: UserNotifications completion handlers pass a valid NSError or nil.
    unsafe {
        let domain: Retained<NSString> = msg_send![error.as_ptr(), domain];
        let code: isize = msg_send![error.as_ptr(), code];
        Some(format!("{domain}:{code}"))
    }
}

/// Completion blocks are `Fn`, while a oneshot sender can only be used once.
fn reply_once<T>(sender: oneshot::Sender<T>) -> impl Fn(T) {
    let slot = Mutex::new(Some(sender));
    move |value| {
        if let Some(sender) = slot.lock().ok().and_then(|mut slot| slot.take()) {
            let _ = sender.send(value);
        }
    }
}

struct DelegateIvars {
    on_activate: Box<dyn Fn() + Send + Sync>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "CrossnodeUNNotificationDelegate"]
    #[ivars = DelegateIvars]
    struct CrossnodeNotificationDelegate;

    impl CrossnodeNotificationDelegate {
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _center: *mut AnyObject,
            _notification: *mut AnyObject,
            completion_handler: &DynBlock<dyn Fn(usize)>,
        ) {
            completion_handler.call((PRESENTATION_OPTIONS_BANNER_LIST_SOUND,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive_response(
            &self,
            _center: *mut AnyObject,
            _response: *mut AnyObject,
            completion_handler: &DynBlock<dyn Fn()>,
        ) {
            (self.ivars().on_activate)();
            completion_handler.call(());
        }
    }
);

impl CrossnodeNotificationDelegate {
    fn new(on_activate: Box<dyn Fn() + Send + Sync>) -> Retained<Self> {
        let this = Self::alloc().set_ivars(DelegateIvars { on_activate });
        // SAFETY: CrossnodeNotificationDelegate inherits from NSObject and initializes its ivars above.
        unsafe { msg_send![super(this), init] }
    }
}

thread_local! {
    static NOTIFICATION_DELEGATE: RefCell<Option<Retained<CrossnodeNotificationDelegate>>> =
        const { RefCell::new(None) };
}

/// Returns true only when running inside a macOS .app bundle with a valid
/// CFBundleIdentifier. Calling `UNUserNotificationCenter.currentNotificationCenter`
/// from an unbundled executable (e.g. `cargo test` or raw binary) throws an
/// Objective-C exception, so callers must gate on this check first.
pub fn has_bundle_identifier() -> bool {
    let Some(bundle_cls) = AnyClass::get(c"NSBundle") else {
        return false;
    };
    // SAFETY: NSBundle.mainBundle and bundleIdentifier are standard read-only Foundation selectors.
    unsafe {
        let bundle: *mut AnyObject = msg_send![bundle_cls, mainBundle];
        if bundle.is_null() {
            return false;
        }
        let ident: *mut AnyObject = msg_send![bundle, bundleIdentifier];
        !ident.is_null()
    }
}

fn current_notification_center() -> Result<NonNull<AnyObject>, String> {
    if !has_bundle_identifier() {
        return Err("Not running inside a macOS app bundle".to_string());
    }
    let center_cls = AnyClass::get(c"UNUserNotificationCenter")
        .ok_or_else(|| "UNUserNotificationCenter class unavailable".to_string())?;
    // SAFETY: We verified a valid bundle identifier above before touching UNUserNotificationCenter.
    let center: *mut AnyObject = unsafe { msg_send![center_cls, currentNotificationCenter] };
    NonNull::new(center)
        .ok_or_else(|| "UNUserNotificationCenter.currentNotificationCenter returned null".to_string())
}

/// Installs the foreground/minimized presentation delegate and asks for banner
/// and sound permission. macOS shows that prompt on the first launch only; later
/// launches get the saved answer back.
pub fn install_notification_delegate(handle: AppHandle, log: PathBuf) {
    let _ = DIAGNOSTIC_LOG.set(log);
    if MainThreadMarker::new().is_none() {
        return;
    }
    let center = match current_notification_center() {
        Ok(center) => center,
        Err(error) => {
            record_failure("startup", &error);
            return;
        }
    };
    let activate_handle = handle.clone();
    let delegate = CrossnodeNotificationDelegate::new(Box::new(move || {
        let h = activate_handle.clone();
        let _ = activate_handle.run_on_main_thread(move || {
            if let Some(window) = h.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            if let Some(mtm) = MainThreadMarker::new() {
                let app = NSApplication::sharedApplication(mtm);
                #[allow(deprecated)]
                app.activateIgnoringOtherApps(true);
            }
        });
    }));

    let auth_block = RcBlock::new(|granted: Bool, error: *mut AnyObject| {
        if granted.as_bool() {
            return;
        }
        if let Some(error) = error_code(error) {
            record_failure("authorization", &error);
            if let Ok(mut refusal) = AUTHORIZATION_REFUSAL.lock() {
                *refusal = Some(error);
            }
        }
    });
    // SAFETY: `center` is a valid UNUserNotificationCenter and `delegate` is retained in thread-local storage.
    unsafe {
        let _: () = msg_send![center.as_ptr(), setDelegate: &*delegate];
        let _: () = msg_send![
            center.as_ptr(),
            requestAuthorizationWithOptions: AUTH_OPTIONS_BADGE_SOUND_ALERT,
            completionHandler: &*auth_block
        ];
    }
    NOTIFICATION_DELEGATE.with(|slot| {
        *slot.borrow_mut() = Some(delegate);
    });
}

/// Shows a banner with the default sound and reports what the system answered.
pub async fn deliver_notification(title: &str, body: &str) -> Result<Delivery, String> {
    let result = deliver(title, body).await;
    if let Err(error) = &result {
        record_failure("delivery", error);
    }
    result
}

async fn deliver(title: &str, body: &str) -> Result<Delivery, String> {
    const NO_ANSWER: &str = "UserNotifications dropped its completion handler";
    // Read it every time: the user can change this in System Settings while we run.
    let status = autoreleasepool(|_| request_status())?.await.map_err(|_| NO_ANSWER)?;
    let refusal = AUTHORIZATION_REFUSAL.lock().ok().and_then(|refusal| refusal.clone());
    match next_step(status, refusal) {
        Next::Skip(delivery) => Ok(delivery),
        Next::Fail(error) => Err(error),
        Next::Post => match autoreleasepool(|_| post(title, body))?.await.map_err(|_| NO_ANSWER)? {
            None => Ok(Delivery::Accepted),
            Some(error) => Err(error),
        },
    }
}

fn request_status() -> Result<oneshot::Receiver<isize>, String> {
    let center = current_notification_center()?;
    let (sender, receiver) = oneshot::channel();
    let reply = reply_once(sender);
    let completion = RcBlock::new(move |settings: NonNull<AnyObject>| {
        // SAFETY: the handler receives a valid UNNotificationSettings; authorizationStatus is an NSInteger.
        reply(unsafe { msg_send![settings.as_ptr(), authorizationStatus] });
    });
    // SAFETY: `center` is valid and copies the block before this call returns.
    unsafe {
        let _: () = msg_send![center.as_ptr(), getNotificationSettingsWithCompletionHandler: &*completion];
    }
    Ok(receiver)
}

/// Resolves to the system's error code, or None once the notification is accepted.
fn post(title: &str, body: &str) -> Result<oneshot::Receiver<Option<String>>, String> {
    let center = current_notification_center()?;
    let content_cls = AnyClass::get(c"UNMutableNotificationContent")
        .ok_or_else(|| "UNMutableNotificationContent class unavailable".to_string())?;
    let request_cls = AnyClass::get(c"UNNotificationRequest")
        .ok_or_else(|| "UNNotificationRequest class unavailable".to_string())?;
    let sound_cls = AnyClass::get(c"UNNotificationSound")
        .ok_or_else(|| "UNNotificationSound class unavailable".to_string())?;

    let ns_title = NSString::from_str(title);
    let ns_body = NSString::from_str(body);
    let ns_id = NSString::from_str(&format!("crossnode-{}", Uuid::new_v4()));
    let (sender, receiver) = oneshot::channel();
    let reply = reply_once(sender);
    let completion = RcBlock::new(move |error: *mut AnyObject| reply(error_code(error)));

    // SAFETY: All classes and selectors are standard UserNotifications APIs; retained objects live across msg_send.
    unsafe {
        let content: Option<Retained<AnyObject>> = msg_send![content_cls, new];
        let content = content.ok_or_else(|| "Failed to allocate UNMutableNotificationContent".to_string())?;
        let _: () = msg_send![&*content, setTitle: &*ns_title];
        let _: () = msg_send![&*content, setBody: &*ns_body];
        let sound: *mut AnyObject = msg_send![sound_cls, defaultSound];
        if !sound.is_null() {
            let _: () = msg_send![&*content, setSound: sound];
        }
        let trigger: *mut AnyObject = std::ptr::null_mut();
        let request: *mut AnyObject = msg_send![
            request_cls,
            requestWithIdentifier: &*ns_id,
            content: &*content,
            trigger: trigger
        ];
        if request.is_null() {
            return Err("Failed to construct UNNotificationRequest".to_string());
        }
        let _: () = msg_send![
            center.as_ptr(),
            addNotificationRequest: request,
            withCompletionHandler: &*completion
        ];
    }
    Ok(receiver)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notification_option_bitmasks_match_apple_sdk_constants() {
        assert_eq!(AUTH_OPTIONS_BADGE_SOUND_ALERT, 0x07);
        assert_eq!(PRESENTATION_OPTIONS_BANNER_LIST_SOUND, 0x1A);
    }

    #[test]
    fn unbundled_test_binary_refuses_un_center_cleanly_without_panicking() {
        assert!(!has_bundle_identifier());
        assert!(tauri::async_runtime::block_on(deliver_notification("Test", "Body")).is_err());
    }

    #[test]
    fn a_user_decision_is_respected_and_only_a_system_refusal_fails() {
        let refusal = || Some("UNErrorDomain:1".to_string());
        // Turned off by the user: stay quiet, even though the startup request also returned an error.
        assert_eq!(next_step(STATUS_DENIED, None), Next::Skip(Delivery::Declined));
        assert_eq!(next_step(STATUS_DENIED, refusal()), Next::Skip(Delivery::Declined));
        // The first-launch prompt is still open.
        assert_eq!(next_step(STATUS_NOT_DETERMINED, None), Next::Skip(Delivery::AwaitingPermission));
        // macOS would not even ask, so the page must be told to fall back.
        assert_eq!(next_step(STATUS_NOT_DETERMINED, refusal()), Next::Fail("UNErrorDomain:1".into()));
        // Authorized (2) or provisional (3), including when re-enabled after a failed start.
        for status in [2, 3] {
            assert_eq!(next_step(status, None), Next::Post);
            assert_eq!(next_step(status, refusal()), Next::Post);
        }
    }

    #[test]
    fn a_completion_handler_answers_once() {
        let (sender, receiver) = oneshot::channel();
        let reply = reply_once(sender);
        reply(1);
        reply(2);
        assert_eq!(tauri::async_runtime::block_on(receiver), Ok(1));
    }
}
