//! AI Switcher - Multi-account manager for Codex CLI

pub mod api;
#[cfg(desktop)]
pub mod app_menu;
pub mod auth;
pub mod auto_warmup;
mod cli;
pub use cli::run_cli;
pub mod commands;
mod language;
pub mod providers;
#[cfg(desktop)]
pub mod tray;
pub mod types;
pub mod web;
mod updates;
#[cfg(target_os = "linux")]
mod window_placement;

use commands::{
    ack_close_behavior_prompt, add_account_from_file, antigravity_auto,
    antigravity_check_processes, antigravity_close_app, antigravity_is_installed,
    antigravity_open_app, antigravity_read_quota, antigravity_stop_timed, antigravity_warmup,
    antigravity_warmup_on_time, cancel_codex_session_recovery, cancel_login, check_codex_processes,
    complete_close_behavior, complete_login, delete_account, export_accounts_full_encrypted_file,
    export_accounts_slim_text, get_account_reset_credits, get_account_usage_stats,
    get_active_account_info, get_dock_display_mode, get_masked_account_ids, get_only_app_tab,
    get_usage, hide_tray_window, import_accounts_full_encrypted_file, import_accounts_slim_text,
    kill_codex_processes, list_accounts, open_codex_recovery_conversation, open_main_window,
    prepare_codex_session_recovery, provider_auto_warmup, provider_check_processes,
    provider_clear_auth, provider_delete_account, provider_get_usage, provider_import_current,
    provider_import_file, provider_kill_processes, provider_list_accounts, provider_open_app,
    provider_rename_account, provider_switch_account, provider_warmup_account,
    provider_warmup_all_accounts, quit_app, refresh_account_metadata, refresh_all_accounts_usage,
    rename_account, report_usage, resume_codex_session_recovery, set_dock_display_mode,
    set_masked_account_ids, start_login, switch_account, warmup_account, warmup_all_accounts,
};
use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    #[cfg(target_os = "linux")]
    let saved_placement = window_placement::Placement::load();
    #[cfg(target_os = "linux")]
    let mut show_after_restore = false;
    #[cfg(desktop)]
    {
        #[derive(serde::Deserialize)]
        struct CodexSwitcherBase<'a> {
            version: &'a str,
        }

        let base: CodexSwitcherBase<'_> =
            serde_json::from_str(include_str!("../../codex-switcher-base.json"))
                .expect("valid Codex Switcher base metadata");
        let title = format!(
            "AI Switcher {} (CS {})",
            context.package_info().version,
            base.version
        );
        // Apply visibility before creating the webview to avoid a flash at login.
        let start_minimized = auth::load_app_settings()
            .is_ok_and(|settings| commands::should_start_minimized(&settings));
        if let Some(main) = context
            .config_mut()
            .app
            .windows
            .iter_mut()
            .find(|window| window.label == "main")
        {
            main.title = title;
            #[cfg(target_os = "linux")]
            let restoring = saved_placement.is_some();
            #[cfg(not(target_os = "linux"))]
            let restoring = false;
            #[cfg(target_os = "linux")]
            {
                show_after_restore = restoring && main.visible && !start_minimized;
            }
            if start_minimized || restoring {
                main.visible = false;
                main.focus = false;
            }
        }
    }
    let builder = tauri::Builder::default();
    #[cfg(target_os = "linux")]
    let builder = if gtk::gio::bus_get_sync(gtk::gio::BusType::Session, gtk::gio::Cancellable::NONE).is_ok() {
        builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            commands::restore_main_window(app);
        }))
    } else {
        builder
    };
    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .setup(move |app| {
            #[cfg(target_os = "linux")]
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(native) = window.gtk_window() {
                    window_placement::setup(&native, saved_placement);
                }
                if show_after_restore {
                    window.show()?;
                    let _ = window.set_focus();
                }
            }
            #[cfg(desktop)]
            {
                if let Err(error) = app.handle().plugin(tauri_plugin_autostart::init(
                    tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                    None,
                )) {
                    eprintln!("Launch at login unavailable: {error}");
                }
                if let Err(error) = language::initialize() {
                    eprintln!("Failed to initialize language: {error}");
                }
                app_menu::setup(app.handle())?;
                tray::setup(app.handle())?;
                #[cfg(target_os = "linux")]
                if let Ok(helper) = app.path().resolve("ag-account.py", tauri::path::BaseDirectory::Resource) {
                    let recovery_helper = helper.clone();
                    tauri::async_runtime::spawn(async move {
                        if providers::antigravity::profiles::recover_on_start(&recovery_helper).await.is_err() {
                            eprintln!("Antigravity recovery needs attention in the profiles tab");
                        }
                    });
                    if let Err(error) = providers::antigravity::profiles::companion::start(helper) {
                        eprintln!("Antigravity desktop integration unavailable: {error}");
                    }
                }
                tauri::async_runtime::spawn(auto_warmup::run_scheduler(Some(app.handle().clone())));
                providers::claude::auto::spawn_scheduler(app.handle().clone());
                providers::antigravity::auto::spawn_scheduler(app.handle().clone());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(desktop)]
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    #[cfg(target_os = "linux")]
                    commands::window::request_quit(window.app_handle());
                    #[cfg(not(target_os = "linux"))]
                    {
                        #[cfg(target_os = "macos")]
                        if commands::should_prompt_for_close_behavior() {
                            let payload = commands::window::next_close_behavior_prompt_payload();
                            let app_handle = tauri::Manager::app_handle(window);
                            commands::window::schedule_close_behavior_prompt_fallback(
                                app_handle.clone(),
                                payload.request_id,
                            );
                            let _ =
                                window.emit(commands::window::CLOSE_BEHAVIOR_REQUESTED_EVENT, payload);
                            return;
                        }
                        commands::hide_main_window(&tauri::Manager::app_handle(window));
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            updates::check_app_update,
            updates::install_app_update,
            commands::get_display_settings,
            commands::toggle_main_fullscreen,
            commands::set_start_minimized,
            commands::set_launch_at_login,
            commands::set_tray_display_mode,
            commands::set_tray_title,
            commands::select_tray_tab,
            commands::open_codex_app,
            commands::get_codex_reopen_info,
            commands::can_switch_codex_early,
            commands::reopen_closed_codex_desktop,
            // Account management
            language::get_ui_language,
            language::set_ui_language,
            list_accounts,
            commands::preview_account_recovery,
            commands::restore_account_list,
            get_active_account_info,
            add_account_from_file,
            switch_account,
            commands::switch_account_if_current,
            commands::get_live_active_account_info,
            delete_account,
            rename_account,
            export_accounts_slim_text,
            import_accounts_slim_text,
            export_accounts_full_encrypted_file,
            import_accounts_full_encrypted_file,
            // Masked accounts
            get_masked_account_ids,
            set_masked_account_ids,
            // OAuth
            start_login,
            complete_login,
            commands::finish_account_replacement,
            cancel_login,
            // Usage
            get_usage,
            get_account_usage_stats,
            get_account_reset_credits,
            refresh_account_metadata,
            refresh_all_accounts_usage,
            warmup_account,
            warmup_all_accounts,
            commands::get_warmup_state,
            commands::set_warmup_policy,
            // Process detection
            check_codex_processes,
            kill_codex_processes,
            prepare_codex_session_recovery,
            cancel_codex_session_recovery,
            resume_codex_session_recovery,
            open_codex_recovery_conversation,
            // Tray window
            hide_tray_window,
            open_main_window,
            quit_app,
            report_usage,
            get_dock_display_mode,
            set_dock_display_mode,
            complete_close_behavior,
            ack_close_behavior_prompt,
            // Antigravity
            antigravity_auto,
            commands::antigravity_backups,
            commands::antigravity_list_profiles,
            commands::antigravity_change_profile,
            commands::antigravity_check_all_profiles,
            commands::antigravity_stop_profile_check,
            antigravity_check_processes,
            antigravity_close_app,
            antigravity_is_installed,
            antigravity_open_app,
            antigravity_read_quota,
            antigravity_stop_timed,
            antigravity_warmup,
            antigravity_warmup_on_time,
            // Claude
            get_only_app_tab,
            provider_list_accounts,
            provider_import_current,
            provider_import_file,
            provider_switch_account,
            provider_clear_auth,
            provider_delete_account,
            provider_rename_account,
            provider_get_usage,
            provider_warmup_account,
            provider_warmup_all_accounts,
            provider_auto_warmup,
            provider_check_processes,
            provider_kill_processes,
            provider_open_app,
        ])
        .build(context)
        .expect("error while building tauri application")
        .run(|_app, _event| {
            #[cfg(target_os = "linux")]
            if let tauri::RunEvent::ExitRequested { api, .. } = &_event {
                if providers::antigravity::profiles::scan::is_running() {
                    api.prevent_exit();
                    providers::antigravity::profiles::scan::cancel();
                    commands::window::wait_for_scan_before_quit(_app);
                }
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                commands::restore_main_window(_app);
            }
        });
}
