//! Tauri commands for the Antigravity tab

use tauri::{path::BaseDirectory, AppHandle, Emitter, Manager};

use crate::providers::antigravity::auto::{self, AntigravityAuto};
use crate::providers::antigravity::profiles::{self, Action, Profiles};
use crate::providers::antigravity::profiles::scan::{self, Scan};
use crate::providers::antigravity::{self, app, AntigravityQuota, AntigravityWarmup};
use crate::providers::types::ProviderProcessInfo;

#[tauri::command]
pub async fn antigravity_backups(app: AppHandle, days: Option<u16>, preview: bool) -> Result<serde_json::Value, String> {
    let helper = app.path().resolve("ag-account.py", BaseDirectory::Resource)
        .map_err(|error| error.to_string())?;
    profiles::backups(&helper, days, preview).await.map_err(|error| error.to_string())
}

/// Whether Google's `agy` is installed. Runs nothing.
#[tauri::command]
pub fn antigravity_is_installed() -> bool {
    antigravity::is_installed()
}

#[tauri::command]
pub async fn antigravity_list_profiles(app: AppHandle) -> Result<Profiles, String> {
    let helper = app.path().resolve("ag-account.py", BaseDirectory::Resource)
        .map_err(|error| error.to_string())?;
    profiles::list(&helper).await.map(Profiles::with_saved_quotas).map_err(|error| format!("{error:#}"))
}

#[tauri::command]
pub async fn antigravity_change_profile(app: AppHandle, action: Action) -> Result<Profiles, String> {
    let helper = app.path().resolve("ag-account.py", BaseDirectory::Resource)
        .map_err(|error| error.to_string())?;
    let result = profiles::change(&helper, action).await;
    refresh_title(&app);
    result.map(Profiles::with_saved_quotas).map_err(|error| format!("{error:#}"))
}

#[tauri::command]
pub async fn antigravity_check_all_profiles(app: AppHandle) -> Result<Scan, String> {
    let helper = app.path().resolve("ag-account.py", BaseDirectory::Resource)
        .map_err(|error| error.to_string())?;
    let result = scan::check_all(&helper, |progress| {
        let _ = app.emit("antigravity-profile-scan-progress", progress);
        refresh_title(&app);
    }).await;
    refresh_title(&app);
    result.map_err(|error| error.to_string())
}

#[tauri::command]
pub fn antigravity_stop_profile_check() {
    scan::cancel();
}

#[tauri::command]
pub async fn antigravity_read_quota(
    app: AppHandle,
    is_asked: bool,
) -> Result<AntigravityQuota, String> {
    let result = if is_asked && cfg!(target_os = "linux") {
        let helper = app.path().resolve("ag-account.py", BaseDirectory::Resource)
            .map_err(|error| error.to_string())?;
        profiles::read_quota(&helper).await
    } else {
        antigravity::read_quota(is_asked).await
    };
    // Also after an error: nobody may be signed in any more.
    refresh_title(&app);
    result.map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub async fn antigravity_warmup(
    app: AppHandle,
    email: String,
    with_partner: bool,
) -> Result<AntigravityWarmup, String> {
    let result = antigravity::warmup(&email, with_partner).await;
    // Also after an error: nobody may be signed in any more.
    refresh_title(&app);
    result.map_err(|e| format!("{e:#}"))
}

/// `email` is the account that the timer was switched on for.
#[tauri::command]
pub async fn antigravity_warmup_on_time(
    app: AppHandle,
    email: String,
) -> Result<AntigravityWarmup, String> {
    let result = antigravity::warmup_on_time(&email).await;
    // Also after an error: nobody may be signed in any more.
    refresh_title(&app);
    result.map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub fn antigravity_stop_timed() {
    antigravity::stop_timed();
}

fn refresh_title(app: &AppHandle) {
    #[cfg(desktop)]
    crate::tray::refresh(app);
    #[cfg(not(desktop))]
    let _ = app;
}

/// Read or change auto warm-up. `None` leaves a value as it is.
#[tauri::command]
pub fn antigravity_auto(
    app: AppHandle,
    enabled: Option<bool>,
    with_partner: Option<bool>,
    email: Option<String>,
) -> Result<AntigravityAuto, String> {
    let is_change = enabled.is_some() || with_partner.is_some();
    let auto = auto::configure(enabled, with_partner, email).map_err(|e| format!("{e:#}"))?;
    if is_change {
        // The main window and the tray both show it.
        let _ = app.emit("antigravity-auto-changed", &auto);
    }
    Ok(auto)
}

#[tauri::command]
pub async fn antigravity_check_processes() -> Result<ProviderProcessInfo, String> {
    blocking(app::check_processes).await
}

#[tauri::command]
pub async fn antigravity_close_app(force: bool) -> Result<(), String> {
    blocking(move || app::close(force)).await
}

#[tauri::command]
pub async fn antigravity_open_app() -> Result<(), String> {
    blocking(app::open).await
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> anyhow::Result<T> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{e:#}"))
}
