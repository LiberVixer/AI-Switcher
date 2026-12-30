//! Linux desktop integration. No sign-in data, scans, or HTTP listener.
use super::{change, list, scan, Action, Profiles};
use crate::auth::get_config_dir;
use crate::providers::antigravity::{AntigravityQuota, STATE};
use crate::providers::storage::write_private_file;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{self, Read};
use std::os::linux::net::SocketAddrExt;
use std::os::unix::fs::MetadataExt;
use std::os::unix::net::{SocketAddr, UnixListener as StdListener};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::time::timeout;

const LIMIT: u64 = 128 * 1024;
const MAX_AGE: i64 = 5 * 3600;
const CACHE_FILE: &str = "antigravity-quota-cache-v1.json";
type Readings = BTreeMap<String, Reading>;
static QUOTAS: LazyLock<Mutex<Readings>> = LazyLock::new(|| {
    Mutex::new(cache_path().map_or_else(Readings::new, |path| load_readings(&path)))
});

#[derive(Deserialize, Serialize)]
struct Reading {
    captured_at: String,
    remaining: u32,
    read_at: i64,
    until: i64,
}

impl Reading {
    fn is_fresh(&self, now: i64) -> bool {
        self.remaining <= 100 && self.read_at > 0 && self.read_at <= now && now < self.until
            && self.until <= self.read_at.saturating_add(MAX_AGE)
    }

    fn matches_profile(&self, profiles: &Profiles, name: &str) -> bool {
        profiles.metadata.get(name).and_then(|row| row.captured_at.as_deref())
            == Some(self.captured_at.as_str())
    }
}

fn cache_path() -> Option<PathBuf> {
    Some(get_config_dir().ok()?.join(CACHE_FILE))
}

fn load_readings(path: &Path) -> Readings {
    let result = (|| {
        let file = File::open(path).ok()?;
        let mut contents = Vec::new();
        file.take(LIMIT + 1).read_to_end(&mut contents).ok()?;
        if contents.len() as u64 > LIMIT { return None; }
        serde_json::from_slice(&contents).ok()
    })();
    result.unwrap_or_default()
}

fn save_readings(path: &Path, readings: &Readings) -> anyhow::Result<()> {
    let contents = serde_json::to_vec(readings)?;
    anyhow::ensure!(contents.len() as u64 <= LIMIT, "Antigravity quota cache is too large");
    // Atomically replace just the summary, never the profiles or credentials.
    write_private_file(path, &contents)
}

fn five_hour_reading(quota: &AntigravityQuota) -> Option<(u32, i64)> {
    let mut windows = quota.windows.iter().filter(|w| w.window_minutes == Some(300)).peekable();
    windows.peek()?;
    let mut remaining = 100;
    let mut until = quota.read_at.saturating_add(MAX_AGE);
    for window in windows {
        let used = window.used_percent;
        if !used.is_finite() || !(0.0..=100.0).contains(&used) {
            return None;
        }
        remaining = remaining.min(if used == 0.0 { 100 } else { (100.0 - used).floor() as u32 });
        if let Some(reset) = window.resets_at {
            until = until.min(reset);
        }
    }
    Some((remaining, until))
}

fn update_readings(
    readings: &mut Readings, profiles: &Profiles, name: &str, quota: Option<&AntigravityQuota>, now: i64,
) {
    readings.retain(|name, value| profiles.names.contains(name)
        && value.matches_profile(profiles, name) && value.is_fresh(now));
    // An unsuccessful check must invalidate any previously cached result.
    readings.remove(name);
    let Some(quota) = quota else { return };
    if let (Some((remaining, until)), Some(captured_at)) = (five_hour_reading(quota),
        profiles.metadata.get(name).and_then(|row| row.captured_at.clone())) {
        let new = Reading { captured_at, remaining, until, read_at: quota.read_at };
        if new.is_fresh(now) {
            readings.insert(name.to_owned(), new);
        }
    }
}

pub(super) fn remember(profiles: &Profiles, name: &str, quota: Option<&AntigravityQuota>) {
    let Ok(mut readings) = QUOTAS.lock() else { return };
    update_readings(&mut readings, profiles, name, quota, chrono::Utc::now().timestamp());
    if let Some(path) = cache_path() {
        if save_readings(&path, &readings).is_err() {
            eprintln!("Could not save Antigravity quota cache");
        }
    }
}

fn can_switch(profiles: &Profiles) -> bool {
    profiles.desktop_available && !profiles.recovery_pending && !profiles.scan_pending
        && if profiles.signed_in { profiles.active.len() == 1 } else { profiles.active.is_empty() }
}

fn snapshot(profiles: &Profiles, now: i64) -> Value {
    let readings = QUOTAS.lock().ok();
    snapshot_with_readings(profiles, now, readings.as_deref())
}

fn snapshot_with_readings(profiles: &Profiles, now: i64, readings: Option<&Readings>) -> Value {
    let rows: Vec<_> = profiles.names.iter().enumerate().map(|(index, name)| {
        let reading = readings.and_then(|r| r.get(name)).filter(|r| {
            r.is_fresh(now) && r.matches_profile(profiles, name)
        });
        let active = profiles.active.contains(name);
        json!({
            "id": index + 1, "label": name, "active": active,
            "enabled": !active && can_switch(profiles),
            "five_hour_remaining": reading.map(|r| r.remaining)
        })
    }).collect();
    json!({
        "version": 1, "accounts": rows,
        "selection": {
            "profiles": profiles.names.iter().map(|name| (name, profiles.metadata.get(name)
                .and_then(|m| m.captured_at.as_deref()))).collect::<Vec<_>>(),
            "active": profiles.active, "signed_in": profiles.signed_in,
        }
    })
}

pub async fn current(helper: &Path) -> Option<Value> {
    if scan::is_running() { return None; }
    let _lock = STATE.try_lock().ok()?;
    let profiles = list(helper).await.ok()?;
    Some(snapshot(&profiles, chrono::Utc::now().timestamp()))
}

pub async fn request(helper: &Path, message: Value) -> Option<Value> {
    if message["op"] == "snapshot" { return current(helper).await; }
    if scan::is_running() { return None; }
    // Do not wait behind a scan, switch, or quota operation; UI can retry reading.
    let lock = STATE.try_lock().ok()?;
    let profiles = list(helper).await.ok()?;
    let current = snapshot(&profiles, chrono::Utc::now().timestamp());
    match message["op"].as_str()? {
        "switch" => {
            if !can_switch(&profiles) || message["selection"] != current["selection"] {
                return None;
            }
            let id = usize::try_from(message["target"].as_u64()?).ok()?.checked_sub(1)?;
            let name = profiles.names.get(id)?.clone();
            if profiles.active.contains(&name) { return None; }
            let from = profiles.active.first().cloned();
            let captured_at = profiles.metadata.get(&name).and_then(|row| row.captured_at.clone());
            drop(lock);
            change(helper, Action::CompanionSwitch { name, from, captured_at }).await.ok()?;
            Some(json!({"ok": true}))
        }
        _ => None,
    }
}

async fn serve(mut stream: UnixStream, uid: u32, helper: &Path) -> io::Result<()> {
    if stream.peer_cred()?.uid() != uid { return Ok(()); }
    let mut line = Vec::new();
    timeout(Duration::from_secs(2), BufReader::new(&mut stream).take(LIMIT + 1)
        .read_until(b'\n', &mut line)).await??;
    if line.len() as u64 > LIMIT || line.last() != Some(&b'\n') { return Ok(()); }
    let result = if let Ok(message) = serde_json::from_slice(&line) {
        request(helper, message).await
    } else { None };
    let mut reply = serde_json::to_vec(&result.unwrap_or_else(|| json!({"ok": false})))?;
    if reply.len() as u64 >= LIMIT { return Ok(()); }
    reply.push(b'\n');
    timeout(Duration::from_secs(2), stream.write_all(&reply)).await??;
    Ok(())
}

pub fn start(helper: PathBuf) -> io::Result<()> {
    let uid = fs::metadata("/proc/self")?.uid();
    let address = SocketAddr::from_abstract_name(format!("ai-switcher-ag-v1-{uid}"))?;
    let listener = StdListener::bind_addr(&address)?;
    listener.set_nonblocking(true)?;
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = UnixListener::from_std(listener) else { return };
        // One request at a time; no credential state is exposed to clients.
        while let Ok((stream, _)) = listener.accept().await {
            let _ = serve(stream, uid, &helper).await;
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::UsageWindow;

    fn quota() -> AntigravityQuota {
        AntigravityQuota { email: Some("not-in-cache@example.test".into()), read_at: 100, took: 0, sign_in: None,
            buckets: vec![], windows: vec![UsageWindow { id: String::new(), label: String::new(),
                used_percent: 0.0, window_minutes: Some(300), resets_at: Some(130) }] }
    }

    fn profiles() -> Profiles {
        serde_json::from_value(json!({
            "names": ["First", "Second"], "active": ["First"],
            "metadata": {
                "First": {"captured_at": "2026-01-01T00:00:00Z"},
                "Second": {"captured_at": "2026-01-01T00:00:01Z"}
            },
            "signed_in": true, "desktop_available": true, "recovery_pending": false
        })).unwrap()
    }

    #[test]
    fn full_means_every_known_five_hour_window_is_full() {
        let mut quota = quota();
        assert_eq!(five_hour_reading(&quota), Some((100, quota.read_at + 30)));
        let mut other = quota.windows[0].clone();
        other.used_percent = 0.1;
        quota.windows.push(other);
        assert_eq!(five_hour_reading(&quota), Some((99, quota.read_at + 30)));
        quota.windows.clear();
        assert_eq!(five_hour_reading(&quota), None);
    }

    #[test]
    fn loads_only_still_valid_quota_for_the_same_saved_profile() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(CACHE_FILE);
        assert!(load_readings(&path).is_empty());
        let mut profiles = profiles();
        let mut readings = Readings::new();
        let mut quota = quota();
        update_readings(&mut readings, &profiles, "First", Some(&quota), 100);
        quota.windows[0].resets_at = None;
        quota.windows[0].used_percent = 40.0;
        update_readings(&mut readings, &profiles, "Second", Some(&quota), 101);
        save_readings(&path, &readings).unwrap();
        assert!(!fs::read_to_string(&path).unwrap().contains("@example.test"));
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o600);
        drop(readings);

        let mut restored = load_readings(&path);
        let view = |cache: &Readings, profiles: &Profiles, now| snapshot_with_readings(profiles, now, Some(cache));
        let current = view(&restored, &profiles, 129);
        assert_eq!(current["accounts"][0]["five_hour_remaining"], 100);
        assert_eq!(current["accounts"][1]["five_hour_remaining"], 60);
        assert!(view(&restored, &profiles, 99)["accounts"][0]["five_hour_remaining"].is_null());
        let expired = view(&restored, &profiles, 130);
        assert!(expired["accounts"][0]["five_hour_remaining"].is_null());
        assert_eq!(expired["accounts"][1]["five_hour_remaining"], 60);
        assert!(view(&restored, &profiles, 100 + MAX_AGE)["accounts"][1]["five_hour_remaining"].is_null());

        profiles.metadata.get_mut("First").unwrap().captured_at = Some("new capture".into());
        assert!(view(&restored, &profiles, 129)["accounts"][0]["five_hour_remaining"].is_null());
        update_readings(&mut restored, &profiles, "Second", None, 129);
        save_readings(&path, &restored).unwrap();
        assert!(load_readings(&path).is_empty());
        fs::write(&path, b"incomplete JSON").unwrap();
        assert!(load_readings(&path).is_empty());
    }
}
