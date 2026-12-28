//! Native macOS UserNotifications (UNUserNotificationCenter) bridge.
//!
//! Unlike the legacy NSUserNotificationCenter path in mac-notification-sys
//! (which omits `shouldPresentNotification:` and silently suppresses banners
//! whenever the app is still frontmost—such as after Cmd+M / minimizing without
//! switching apps), UNUserNotificationCenter with a delegate always presents
//! banners + sound and restores the main window when clicked.
use std::{cell::RefCell, ptr::NonNull};

use block2::{DynBlock, RcBlock};
use objc2::{
    AnyThread, DefinedClass, MainThreadMarker, define_class, msg_send,
    rc::Retained,
    runtime::{AnyClass, AnyObject, Bool, NSObject},
};
use objc2_app_kit::NSApplication;
use objc2_foundation::NSString;
use tauri::{AppHandle, Manager};
use uuid::Uuid;

#[link(name = "UserNotifications", kind = "framework")]
unsafe extern "C" {}

/// UNAuthorizationOptions: Badge (1<<0) | Sound (1<<1) | Alert (1<<2)
pub const AUTH_OPTIONS_BADGE_SOUND_ALERT: usize = (1 << 0) | (1 << 1) | (1 << 2);

/// UNNotificationPresentationOptions: Sound (1<<1) | List (1<<3) | Banner (1<<4)
pub const PRESENTATION_OPTIONS_BANNER_LIST_SOUND: usize = (1 << 1) | (1 << 3) | (1 << 4);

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

/// Installs the foreground/minimized presentation delegate and requests macOS
/// banner + sound notification authorization once at app startup.
pub fn install_notification_delegate(handle: AppHandle) {
    if MainThreadMarker::new().is_none() {
        return;
    }
    let Ok(center) = current_notification_center() else {
        return;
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

    let auth_block = RcBlock::new(|_granted: Bool, _err: *mut AnyObject| {});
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

/// Schedules an immediate local macOS notification banner with default sound.
pub fn deliver_notification(title: &str, body: &str) -> Result<(), String> {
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
    let completion = RcBlock::new(|_err: *mut AnyObject| {});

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
    Ok(())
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
        assert!(deliver_notification("Test", "Body").is_err());
    }
}
