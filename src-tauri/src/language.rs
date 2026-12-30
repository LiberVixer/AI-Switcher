use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
};
use tauri::{AppHandle, Emitter};

use crate::auth::{get_accounts_file, get_settings_file, load_app_settings, mutate_app_settings};
use crate::types::UiLanguage;

const LANGUAGES: [(UiLanguage, &str, &str); 10] = [
    (UiLanguage::English, "en", "{}"),
    (
        UiLanguage::Arabic,
        "ar",
        include_str!("../../src/i18n/ar.json"),
    ),
    (
        UiLanguage::Belarusian,
        "be",
        include_str!("../../src/i18n/be.json"),
    ),
    (
        UiLanguage::Spanish,
        "es",
        include_str!("../../src/i18n/es.json"),
    ),
    (
        UiLanguage::French,
        "fr",
        include_str!("../../src/i18n/fr.json"),
    ),
    (
        UiLanguage::Hindi,
        "hi",
        include_str!("../../src/i18n/hi.json"),
    ),
    (
        UiLanguage::Japanese,
        "ja",
        include_str!("../../src/i18n/ja.json"),
    ),
    (
        UiLanguage::Russian,
        "ru",
        include_str!("../../src/i18n/ru.json"),
    ),
    (
        UiLanguage::Ukrainian,
        "uk",
        include_str!("../../src/i18n/uk.json"),
    ),
    (
        UiLanguage::SimplifiedChinese,
        "zh-CN",
        include_str!("../../src/i18n/zh-CN.json"),
    ),
];

static CURRENT: Mutex<UiLanguage> = Mutex::new(UiLanguage::English);
static CATALOGS: LazyLock<[HashMap<String, String>; LANGUAGES.len()]> = LazyLock::new(|| {
    LANGUAGES.map(|(_, _, catalog)| {
        serde_json::from_str(catalog).expect("UI catalog must be a JSON string map")
    })
});

fn parse_language(code: &str) -> Option<UiLanguage> {
    LANGUAGES
        .iter()
        .find(|(_, tag, _)| *tag == code)
        .map(|(language, _, _)| *language)
}

pub fn language_code(language: UiLanguage) -> &'static str {
    LANGUAGES
        .iter()
        .find(|(candidate, _, _)| *candidate == language)
        .map_or("en", |(_, code, _)| code)
}

pub fn resolve_locale(locale: &str) -> UiLanguage {
    let normalized = locale
        .split(['.', '@'])
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let mut parts = normalized.split(['-', '_']);
    let base = parts.next().unwrap_or("");
    if base == "zh" {
        return match parts.next() {
            None | Some("cn" | "sg" | "hans") => UiLanguage::SimplifiedChinese,
            _ => UiLanguage::English,
        };
    }
    parse_language(base).unwrap_or_default()
}

pub fn translated(language: UiLanguage, english: &'static str) -> &'static str {
    LANGUAGES
        .iter()
        .position(|(candidate, _, _)| *candidate == language)
        .and_then(|index| CATALOGS[index].get(english))
        .map_or(english, String::as_str)
}

pub fn label(english: &'static str) -> &'static str {
    translated(*CURRENT.lock().unwrap(), english)
}

fn resolved(mode: UiLanguage, system_language: UiLanguage) -> UiLanguage {
    if mode == UiLanguage::System {
        system_language
    } else {
        mode
    }
}

fn publish_menu_language(app: &AppHandle, mode: UiLanguage, system_language: &str) {
    let language = resolved(mode, parse_language(system_language).unwrap_or_default());
    let previous = {
        let mut current = CURRENT.lock().unwrap();
        std::mem::replace(&mut *current, language)
    };
    if previous != language {
        #[cfg(desktop)]
        {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                crate::tray::relabel(&handle);
                #[cfg(target_os = "macos")]
                if let Err(err) = crate::app_menu::refresh_labels(&handle) {
                    eprintln!("Menu translation failed: {err}");
                }
            });
        }
    }
}

// Decide once, before any menu can create settings. Legacy settings default to English.
pub fn initialize() -> anyhow::Result<()> {
    let mode = mutate_app_settings(|settings| {
        if !get_settings_file()?.exists() && !get_accounts_file()?.exists() {
            settings.ui_language_preference = UiLanguage::System;
        }
        Ok(settings.ui_language_preference)
    })?;
    let system = ["LC_ALL", "LC_MESSAGES", "LANG"]
        .into_iter()
        .filter_map(|key| std::env::var(key).ok())
        .find(|value| !value.is_empty())
        .map_or(UiLanguage::English, |locale| resolve_locale(&locale));
    *CURRENT.lock().unwrap() = resolved(mode, system);
    Ok(())
}

#[tauri::command]
pub fn get_ui_language(app: AppHandle, system_language: &str) -> Result<UiLanguage, String> {
    let mode = load_app_settings()
        .map_err(|e| e.to_string())?
        .ui_language_preference;
    publish_menu_language(&app, mode, system_language);
    Ok(mode)
}

fn save(mode: UiLanguage) -> anyhow::Result<()> {
    mutate_app_settings(|settings| {
        settings.ui_language_preference = mode;
        Ok(())
    })
}

#[tauri::command]
pub fn set_ui_language(
    app: AppHandle,
    preference: &str,
    system_language: &str,
) -> Result<(), String> {
    let mode = if preference == "system" {
        UiLanguage::System
    } else {
        parse_language(preference).ok_or("Unknown language")?
    };
    save(mode).map_err(|e| e.to_string())?;
    publish_menu_language(&app, mode, system_language);
    app.emit("ui-language-changed", mode)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::test_support::TestHome;
    use std::fs;

    #[test]
    fn fresh_install_follows_system_and_keeps_explicit_choice() {
        let _home = TestHome::new();
        initialize().unwrap();
        assert_eq!(
            load_app_settings().unwrap().ui_language_preference,
            UiLanguage::System
        );
        save(UiLanguage::SimplifiedChinese).unwrap();
        initialize().unwrap();
        assert_eq!(
            load_app_settings().unwrap().ui_language_preference,
            UiLanguage::SimplifiedChinese
        );
        assert!(!get_accounts_file().unwrap().exists());
    }

    #[test]
    fn legacy_and_unknown_preferences_fall_back_without_touching_accounts() {
        let _home = TestHome::new();
        let accounts = get_accounts_file().unwrap();
        fs::create_dir_all(accounts.parent().unwrap()).unwrap();
        fs::write(&accounts, "sentinel").unwrap();
        initialize().unwrap();
        assert_eq!(
            load_app_settings().unwrap().ui_language_preference,
            UiLanguage::English
        );
        let path = get_settings_file().unwrap();
        for input in [
            r#"{"close_behavior_prompt_enabled":false}"#,
            r#"{"ui_language_preference":"unknown","close_behavior_prompt_enabled":false}"#,
        ] {
            fs::write(&path, input).unwrap();
            initialize().unwrap();
            assert_eq!(
                load_app_settings().unwrap().ui_language_preference,
                UiLanguage::English
            );
            save(UiLanguage::SimplifiedChinese).unwrap();
            assert!(!load_app_settings().unwrap().close_behavior_prompt_enabled);
        }
        assert_eq!(fs::read_to_string(accounts).unwrap(), "sentinel");
    }
}
