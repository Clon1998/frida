//! Quitting gives the UI a moment to save what it keeps in local state first: open tabs and
//! unsaved edits (PLAN.md M23). The UI saves those shortly after every change; this covers the
//! edits made just before quitting.
//!
//! Closing the window and the Quit menu item (⌘Q) don't end the app directly. They emit
//! [`QuitRequested`]; the UI saves and then calls [`quit_app`]. If the UI doesn't answer (it
//! hangs, or isn't loaded), the app quits anyway after [`UI_TIMEOUT`].

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_specta::Event;

/// The id of our own "Quit Frida" menu item, which replaces the native one on macOS.
pub const QUIT_MENU_ID: &str = "frida-quit";

/// How long quitting waits for the UI to save.
const UI_TIMEOUT: Duration = Duration::from_secs(3);

/// Set once quitting has started, so a second ⌘Q or close doesn't start another wait.
///
/// An `AtomicBool` is a `bool` that several threads can read and write safely without a lock
/// (like Java's `AtomicBoolean`). A `static` one is fine here: there is one app per process.
static QUITTING: AtomicBool = AtomicBool::new(false);

/// Emitted when the user closes the window or quits: the UI saves, then calls [`quit_app`].
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
pub struct QuitRequested {}

/// Asks the UI to save, then quits (see the module docs).
pub fn request_quit(app: &AppHandle) {
    // `swap` sets the flag and returns the old value in one step, so only the first caller
    // gets `false`.
    if QUITTING.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Err(err) = (QuitRequested {}).emit(app) {
        tracing::warn!(%err, "could not ask the UI to save before quitting");
        app.exit(0);
        return;
    }
    // The fallback: a plain thread that sleeps, because there is nothing to wait for but time.
    // `AppHandle` is cheap to clone and can be used from any thread.
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(UI_TIMEOUT);
        tracing::warn!("the UI did not finish saving in time; quitting anyway");
        app.exit(0);
    });
}

/// Called by the UI once it has saved: ends the app.
#[tauri::command]
#[specta::specta]
pub fn quit_app(app: AppHandle) {
    app.exit(0);
}

/// The default menu, with "Quit Frida" going through [`request_quit`]. The native Quit item
/// ends the app at once (macOS doesn't let it be delayed), so it is replaced by our own item
/// with the same shortcut.
#[cfg(target_os = "macos")]
pub fn menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind};

    let menu = Menu::default(app)?;
    // The first submenu is the app menu ("Frida"); its last item is the native Quit.
    if let Some(app_menu) = menu.items()?.first().and_then(MenuItemKind::as_submenu) {
        let items = app_menu.items()?;
        if let Some(MenuItemKind::Predefined(_)) = items.last() {
            app_menu.remove_at(items.len() - 1)?;
        }
        app_menu.append(&MenuItem::with_id(
            app,
            QUIT_MENU_ID,
            "Quit Frida",
            true,
            Some("CmdOrCtrl+Q"),
        )?)?;
    }
    Ok(menu)
}
