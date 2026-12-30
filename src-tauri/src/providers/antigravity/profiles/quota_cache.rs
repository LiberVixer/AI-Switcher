use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use anyhow::Result;
use serde::{Deserialize, Serialize};

use super::{AntigravityQuota, Profiles};
use crate::{auth::get_config_dir, providers::storage::write_private_file};

const FILE: &str = "antigravity-profile-usage.json";
const SAVE_ERROR: &str = "Could not save Antigravity profile usage";

#[derive(Deserialize, Serialize)]
struct Reading {
    captured_at: Option<String>,
    quota: Option<AntigravityQuota>,
    #[serde(default)]
    failed_at: Option<i64>,
}

type Readings = BTreeMap<String, Reading>;

fn load(path: &Path) -> Readings {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn retain_profiles(readings: &mut Readings, profiles: &Profiles) {
    readings.retain(|name, reading| {
        profiles.names.contains(name) && profiles.captured_at(name) == reading.captured_at.as_deref()
    });
}

pub(super) fn restore(profiles: &mut Profiles) {
    let Ok(dir) = get_config_dir() else { return };
    let mut readings = load(&dir.join(FILE));
    retain_profiles(&mut readings, profiles);
    for (name, reading) in readings {
        if let Some(at) = reading.failed_at {
            profiles.quota_failures.insert(name.clone(), at);
        }
        if let Some(quota) = reading.quota {
            profiles.quota_readings.insert(name, quota);
        }
    }
}

pub(super) fn failed(profiles: &Profiles, name: &str) -> Result<()> {
    #[cfg(target_os = "linux")]
    super::companion::remember(profiles, name, None);
    mark_failed(&get_config_dir()?.join(FILE), profiles, name)
}

fn mark_failed(path: &Path, profiles: &Profiles, name: &str) -> Result<()> {
    let mut readings = load(path);
    retain_profiles(&mut readings, profiles);
    let entry = readings.entry(name.to_owned()).or_insert_with(|| Reading {
        captured_at: profiles.captured_at(name).map(str::to_owned),
        quota: None,
        failed_at: None,
    });
    entry.failed_at = Some(chrono::Utc::now().timestamp());
    write_private_file(path, &serde_json::to_vec(&readings)?)
}

// Writers hold Antigravity's STATE and the existing account-store process lock.
pub(super) fn remember(profiles: &Profiles, names: &[String], quota: &AntigravityQuota) -> Result<()> {
    if names.is_empty() || quota.windows.is_empty() {
        return Ok(());
    }
    let path = get_config_dir()?.join(FILE);
    save(&path, profiles, names, quota)
}

fn save(path: &Path, profiles: &Profiles, names: &[String], quota: &AntigravityQuota) -> Result<()> {
    let mut readings = load(path);
    retain_profiles(&mut readings, profiles);
    for name in names {
        readings.insert(name.clone(), Reading {
            captured_at: profiles.captured_at(name).map(str::to_owned),
            quota: Some(quota.clone()),
            failed_at: None,
        });
    }
    write_private_file(path, &serde_json::to_vec(&readings)?)
}

pub(super) fn remove(profiles: &Profiles) -> Result<()> {
    let path = get_config_dir()?.join(FILE);
    let mut readings = load(&path);
    let before = readings.len();
    retain_profiles(&mut readings, profiles);
    if before != readings.len() {
        write_private_file(&path, &serde_json::to_vec(&readings)?)?;
    }
    Ok(())
}

pub(super) fn error_message(_: anyhow::Error) -> anyhow::Error {
    anyhow::anyhow!(SAVE_ERROR)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn saved_windows_survive_reload_and_switch_with_their_original_reset_times() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);
        let mut profiles: Profiles = serde_json::from_value(json!({
            "names": ["one", "two"], "active": ["one"],
            "metadata": {
                "one": {"captured_at": "first capture"},
                "two": {"captured_at": "second capture"}
            },
            "signed_in": true, "desktop_available": true, "recovery_pending": false
        })).unwrap();
        let fixture = |name: &str, observed_at| serde_json::from_value::<AntigravityQuota>(json!({
            "email": format!("{name}@example.test"),
            "read_at": observed_at,
            "windows": [
                {"id": "Gemini-5h", "label": "Gemini (5h)", "used_percent": 54.0,
                 "window_minutes": 300, "resets_at": observed_at + 3600},
                {"id": "Gemini-Weekly", "label": "Gemini (Weekly)", "used_percent": 20.0,
                 "window_minutes": 10080, "resets_at": observed_at + 500000}
            ]
        })).unwrap();

        save(&path, &profiles, &profiles.active, &fixture("one", 200)).unwrap();
        profiles.active = vec!["two".into()];
        save(&path, &profiles, &profiles.active, &fixture("two", 400)).unwrap();

        let mut restored = load(&path);
        assert_eq!(restored["one"].quota.as_ref().unwrap().read_at, 200);
        assert_eq!(restored["one"].quota.as_ref().unwrap().windows[0].resets_at, Some(3800));
        assert_eq!(restored["two"].quota.as_ref().unwrap().windows[1].resets_at, Some(500400));
        profiles.metadata.get_mut("one").unwrap().captured_at = Some("new capture".into());
        retain_profiles(&mut restored, &profiles);
        assert!(!restored.contains_key("one"));
        assert!(restored.contains_key("two"));
    }
}
