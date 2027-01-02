//! Window and tray popup management commands.

use std::{
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    time::Duration,
};

use tauri::{AppHandle, Manager, Runtime};

use crate::{
    auth::{load_app_settings, mutate_app_settings},
    types::{DockDisplayMode, TrayApp, TrayDisplayMode, TrayTitle, UsageInfo},
};

/// Label of the borderless tray popup window.
pub const TRAY_WINDOW: &str = "tray";
pub const CLOSE_BEHAVIOR_REQUESTED_EVENT: &str = "close-behavior-requested";

static CLOSE_BEHAVIOR_PROMPT_SEQUENCE: AtomicU64 = AtomicU64::new(0);
static CLOSE_BEHAVIOR_PROMPT_ACKED: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseBehaviorRequestedPayload {
    pub request_id: u64,
}

/// Receive the main app's polled usage so the tray menu can show remaining quota
/// without doing its own fetching. The main window is the single usage poller.
#[tauri::command]
pub fn report_usage(app: AppHandle, usages: Vec<UsageInfo>) {
    #[cfg(desktop)]
    crate::tray::ingest_usage(&app, usages);
    #[cfg(not(desktop))]
    let _ = (app, usages);
}

/// Hide the tray popup window (called by the tray UI after an action).
#[tauri::command]
pub fn hide_tray_window(app: AppHandle) {
    if let Some(window) = app.get_webview_window(TRAY_WINDOW) {
        let _ = window.hide();
    }
}

/// Bring the main window to the foreground and hide the tray popup.
#[tauri::command]
pub fn open_main_window(app: AppHandle) {
    restore_main_window(&app);
}

pub fn hide_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(target_os = "linux")]
        {
            let handle = window.clone();
            if window
                .run_on_main_thread(move || {
                    if let Ok(native) = handle.gtk_window() {
                        crate::window_placement::hide_to_tray(&native);
                    } else {
                        let _ = handle.hide();
                    }
                })
                .is_ok()
            {
                return;
            }
        }
        let _ = window.hide();
    }
    #[cfg(target_os = "macos")]
    let _ = app.hide();
}

#[cfg(target_os = "macos")]
pub fn next_close_behavior_prompt_payload() -> CloseBehaviorRequestedPayload {
    CloseBehaviorRequestedPayload {
        request_id: CLOSE_BEHAVIOR_PROMPT_SEQUENCE.fetch_add(1, Ordering::Relaxed) + 1,
    }
}

#[cfg(target_os = "macos")]
pub fn schedule_close_behavior_prompt_fallback<R: Runtime>(app: AppHandle<R>, request_id: u64) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(750));
        if CLOSE_BEHAVIOR_PROMPT_ACKED.load(Ordering::SeqCst) >= request_id {
            return;
        }

        let app_handle = app.clone();
        if let Err(error) = app.run_on_main_thread(move || {
            hide_main_window(&app_handle);
        }) {
            eprintln!("Failed to schedule close prompt fallback: {error}");
        }
    });
}

/// Bring the main window to the foreground and hide the tray popup.
pub fn restore_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(tray) = app.get_webview_window(TRAY_WINDOW) {
        let _ = tray.hide();
    }
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(target_os = "linux")]
        {
            let handle = window.clone();
            if window
                .run_on_main_thread(move || {
                    if let Ok(native) = handle.gtk_window() {
                        crate::window_placement::show_from_tray(&native);
                    } else {
                        show_main_window(&handle);
                    }
                })
                .is_ok()
            {
                return;
            }
        }
        show_main_window(&window);
    }
}

fn show_main_window<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

/// Toggle full screen for the main Switcher window.
#[tauri::command]
pub fn toggle_main_fullscreen(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or("Main window is unavailable")?;
    #[cfg(target_os = "linux")]
    {
        let handle = window.clone();
        window
            .run_on_main_thread(move || {
                if let Ok(native) = handle.gtk_window() {
                    crate::window_placement::toggle_fullscreen(&native);
                }
            })
            .map_err(|error| error.to_string())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let fullscreen = window.is_fullscreen().map_err(|error| error.to_string())?;
        window
            .set_fullscreen(!fullscreen)
            .map_err(|error| error.to_string())
    }
}

const QUIT_TIMEOUT: Duration = Duration::from_secs(15);
static QUIT_REQUESTED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "linux")]
static QUIT_WAITING_FOR_SCAN: AtomicBool = AtomicBool::new(false);

/// Quit the entire Switcher from the main window or the tray.
#[tauri::command]
pub fn quit_app(app: AppHandle) {
    request_quit(&app);
}

pub fn request_quit<R: Runtime>(app: &AppHandle<R>) {
    if QUIT_REQUESTED.swap(true, Ordering::SeqCst) {
        return;
    }
    // A native thread keeps the deadline independent of the window event loop.
    std::thread::spawn(|| {
        std::thread::sleep(QUIT_TIMEOUT);
        force_quit();
    });

    #[cfg(target_os = "linux")]
    if let Some(window) = app.get_webview_window("main") {
        let handle = window.clone();
        let quitting = app.clone();
        if window.run_on_main_thread(move || {
            if let Ok(native) = handle.gtk_window() {
                crate::window_placement::record(&native);
            }
            quitting.exit(0);
        }).is_ok() {
            return;
        }
    }

    app.exit(0);
}

#[cfg(unix)]
fn force_quit() -> ! {
    // Skip exit handlers if the normal shutdown is stuck in one. This exits
    // this process only, so independent desktop applications keep running.
    unsafe { libc::_exit(124) }
}

#[cfg(not(unix))]
fn force_quit() -> ! {
    std::process::exit(124)
}

#[cfg(target_os = "linux")]
pub fn wait_for_scan_before_quit<R: Runtime>(app: &AppHandle<R>) {
    if !QUIT_REQUESTED.load(Ordering::SeqCst) {
        restore_main_window(app);
        return;
    }
    if QUIT_WAITING_FOR_SCAN.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        while crate::providers::antigravity::profiles::scan::is_running() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        QUIT_WAITING_FOR_SCAN.store(false, Ordering::SeqCst);
        app.exit(0);
    });
}

#[derive(serde::Serialize)]
pub struct DisplaySettings {
    // Read the OS registration directly. A user can change it outside Switcher.
    launch_at_login: Option<bool>,
    start_minimized: bool,
    tray_display_mode: TrayDisplayMode,
    dock_display_mode: Option<DockDisplayMode>,
    /// `None` on Windows, which shows no text next to the icon.
    tray_title: Option<TrayTitle>,
    /// The apps to choose from.
    tray_apps: Vec<TrayApp>,
}

fn tray_apps() -> Vec<TrayApp> {
    use crate::providers::{antigravity, storage::load_provider_accounts, types::ProviderKind};
    let has_codex = crate::auth::load_accounts().is_ok_and(|store| !store.accounts.is_empty());
    let has_claude =
        load_provider_accounts(ProviderKind::Claude).is_ok_and(|store| !store.accounts.is_empty());
    [
        (TrayApp::Codex, has_codex),
        (TrayApp::Claude, has_claude),
        (TrayApp::Antigravity, antigravity::is_installed()),
    ]
    .into_iter()
    .filter_map(|(app, is_here)| is_here.then_some(app))
    .collect()
}

#[tauri::command]
pub fn get_display_settings(app: AppHandle) -> Result<DisplaySettings, String> {
    let settings = load_app_settings().map_err(|error| error.to_string())?;
    Ok(DisplaySettings {
        launch_at_login: app
            .try_state::<tauri_plugin_autostart::AutoLaunchManager>()
            .and_then(|manager| manager.is_enabled().ok()),
        start_minimized: settings.start_minimized,
        tray_display_mode: settings.tray_display_mode,
        dock_display_mode: if cfg!(target_os = "macos") {
            Some(settings.dock_display_mode)
        } else {
            None
        },
        tray_title: cfg!(not(target_os = "windows")).then_some(settings.tray_title),
        tray_apps: tray_apps(),
    })
}

pub(crate) fn should_start_minimized(settings: &crate::types::AppSettings) -> bool {
    settings.start_minimized && settings.tray_display_mode != TrayDisplayMode::Hidden
}

#[tauri::command]
pub fn set_start_minimized(enabled: bool) -> Result<(), String> {
    mutate_app_settings(|settings| {
        settings.start_minimized = enabled;
        Ok(())
    })
    .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn set_launch_at_login(app: AppHandle, enabled: bool) -> Result<(), String> {
    let manager = app
        .try_state::<tauri_plugin_autostart::AutoLaunchManager>()
        .ok_or("Launch at login is unavailable on this system")?;
    if enabled {
        manager.enable()
    } else {
        manager.disable()
    }
    .map_err(|err| err.to_string())?;
    if manager.is_enabled().map_err(|err| err.to_string())? != enabled {
        return Err("The system did not apply your launch at login preference".into());
    }
    Ok(())
}

#[tauri::command]
pub fn set_tray_title(app: AppHandle, title: TrayTitle) -> Result<(), String> {
    mutate_app_settings(|settings| {
        settings.tray_title = title;
        Ok(())
    })
    .map_err(|error| error.to_string())?;
    #[cfg(desktop)]
    crate::tray::refresh(&app);
    #[cfg(not(desktop))]
    let _ = app;
    Ok(())
}

/// The windows tell which tab they show, for a tray text that follows it.
#[tauri::command]
pub fn select_tray_tab(app: AppHandle, tab: TrayApp, is_picked: bool) {
    #[cfg(desktop)]
    crate::tray::select_tab(&app, tab, is_picked);
    #[cfg(not(desktop))]
    let _ = (app, tab, is_picked);
}

#[tauri::command]
pub fn set_tray_display_mode(app: AppHandle, mode: TrayDisplayMode) -> Result<(), String> {
    #[cfg(desktop)]
    {
        crate::app_menu::set_tray_display_mode(&app, mode).map_err(|error| error.to_string())
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, mode);
        Err("Tray settings are only available on desktop".into())
    }
}

#[tauri::command]
pub fn get_dock_display_mode() -> Option<DockDisplayMode> {
    #[cfg(target_os = "macos")]
    {
        Some(
            crate::auth::load_app_settings()
                .unwrap_or_default()
                .dock_display_mode,
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

#[tauri::command]
pub fn set_dock_display_mode(
    app: AppHandle,
    mode: DockDisplayMode,
) -> Result<Option<DockDisplayMode>, String> {
    #[cfg(target_os = "macos")]
    {
        crate::app_menu::set_dock_display_mode(&app, mode)
            .map(|settings| Some(settings.dock_display_mode))
            .map_err(|error| error.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, mode);
        Ok(None)
    }
}

#[tauri::command]
pub fn complete_close_behavior(
    app: AppHandle,
    mode: DockDisplayMode,
    dont_ask_again: bool,
) -> Result<Option<DockDisplayMode>, String> {
    #[cfg(target_os = "macos")]
    {
        let settings = crate::app_menu::set_dock_display_mode(&app, mode)
            .map_err(|error| error.to_string())?;
        if dont_ask_again {
            mutate_app_settings(|settings| {
                settings.close_behavior_prompt_enabled = false;
                Ok(())
            })
            .map_err(|error| error.to_string())?;
        }
        hide_main_window(&app);
        Ok(Some(settings.dock_display_mode))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (mode, dont_ask_again);
        hide_main_window(&app);
        Ok(None)
    }
}

#[tauri::command]
pub fn ack_close_behavior_prompt(request_id: u64) {
    CLOSE_BEHAVIOR_PROMPT_ACKED.fetch_max(request_id, Ordering::SeqCst);
}

pub fn should_prompt_for_close_behavior() -> bool {
    #[cfg(target_os = "macos")]
    {
        load_app_settings()
            .unwrap_or_default()
            .close_behavior_prompt_enabled
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

#[cfg(test)]
mod startup_tests {
    use super::*;
    use crate::auth::test_support::TestHome;

    #[test]
    fn start_minimized_is_opt_in_and_always_has_a_visible_tray() {
        let _home = TestHome::new();
        let legacy: crate::types::AppSettings = serde_json::from_str("{}").unwrap();
        assert!(!should_start_minimized(&legacy));
        set_start_minimized(true).unwrap();
        let mut settings = load_app_settings().unwrap();
        assert!(should_start_minimized(&settings));
        settings.tray_display_mode = TrayDisplayMode::Hidden;
        assert!(!should_start_minimized(&settings));
        settings.tray_display_mode = TrayDisplayMode::IconAndSession;
        assert!(should_start_minimized(&settings));
        set_start_minimized(false).unwrap();
        assert_eq!(legacy, load_app_settings().unwrap());
    }
}
