//! Linux desktop profiles, managed by the bundled Antigravity Account Switcher.
pub mod scan;
mod quota_cache;
#[cfg(target_os = "linux")]
pub mod companion;

use anyhow::{bail, Context, Result};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use super::{Agy, AntigravityQuota, State, STATE};

#[derive(Debug, serde::Deserialize, Serialize)]
pub struct Profiles {
    names: Vec<String>,
    #[serde(default)]
    metadata: BTreeMap<String, ProfileMetadata>,
    active: Vec<String>,
    signed_in: bool,
    desktop_available: bool,
    recovery_pending: bool,
    #[serde(default)]
    scan_pending: bool,
    #[serde(default)]
    removal_pending: bool,
    #[serde(skip_deserializing)]
    quota_failures: BTreeMap<String, i64>,
    #[serde(skip_deserializing)]
    quota_readings: BTreeMap<String, AntigravityQuota>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    quota_error: Option<String>,
}

impl Profiles {
    fn captured_at(&self, name: &str) -> Option<&str> {
        self.metadata.get(name).and_then(|row| row.captured_at.as_deref())
    }

    pub fn with_saved_quotas(mut self) -> Self {
        quota_cache::restore(&mut self);
        self.recovery_pending |= self.scan_pending;
        self
    }

}

#[derive(Debug, serde::Deserialize, Serialize)]
struct ProfileMetadata {
    captured_at: Option<String>,
    last_used: Option<String>,
}

#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Action {
    Recover,
    KeepCurrent,
    Switch { name: String },
    AutoSwitch { name: String, from: String },
    #[serde(skip)]
    CompanionSwitch { name: String, from: Option<String>, captured_at: Option<String> },
    Save { name: String },
    Remove { name: String },
    Add,
}

async fn run(helper: &Path, args: &[&str]) -> Result<Vec<u8>> {
    if !cfg!(target_os = "linux") {
        bail!("Antigravity profiles are available only on Linux");
    }
    let read_only = args.first() == Some(&"profiles-json");
    // The helper journals scan steps, session writes and removals before mutation.
    let command = tokio::process::Command::new("/usr/bin/python3")
        .kill_on_drop(true)
        .arg(helper)
        .args(args)
        .stdin(Stdio::null())
        .output();
    let output = tokio::time::timeout(Duration::from_secs(if read_only { 20 } else { 120 }), command)
        .await.context("Antigravity took too long to respond. Check the keyring and try again.")?
        .context("Could not run the Antigravity profile helper")?;
    if output.status.code() == Some(4) {
        bail!("Antigravity took too long to respond. Check the keyring and try again.");
    }
    if output.status.code() == Some(3) {
        bail!("Close Antigravity after saving your work, then try again.");
    }
    if !output.status.success() {
        // The helper may quote backend diagnostics. Keep those out of the webview.
        bail!("Antigravity profile operation failed. Check the desktop app and GNOME Keyring.");
    }
    Ok(output.stdout)
}

pub async fn list(helper: &Path) -> Result<Profiles> {
    let output = run(helper, &["profiles-json"]).await?;
    serde_json::from_slice(&output).context("Could not read the Antigravity profile list")
}

pub async fn backups(helper: &Path, days: Option<u16>, preview: bool) -> Result<serde_json::Value> {
    let _guard = STATE.lock().await;
    if !preview { super::claim_accounts()?; }
    let value = days.map(|d| d.to_string()).unwrap_or_else(|| "current".into());
    let data = run(helper, &["backups", &value, if preview { "preview" } else { "apply" }]).await?;
    Ok(serde_json::from_slice(&data)?)
}

pub async fn recover_on_start(helper: &Path) -> Result<()> {
    let _guard = STATE.lock().await;
    if scan::is_running() { return Ok(()); }
    let dir = dirs::home_dir().context("No home directory")?.join(".local/state/antigravity-account-switcher");
    if ["ai-scan.json", "active-transaction.json", "ai-remove.json"].iter().any(|file| dir.join(file).exists()) {
        super::claim_accounts()?;
        run(helper, &["resume"]).await?;
    }
    Ok(())
}

pub async fn read_quota(helper: &Path) -> Result<AntigravityQuota> {
    super::claim_accounts()?;
    let mut state = STATE.lock().await;
    let before = list(helper).await?;
    anyhow::ensure!(!before.scan_pending, "Recover the previous Antigravity transaction before changing profiles");
    read_selected_quota(helper, &before, &mut state).await
}

async fn read_selected_quota(helper: &Path, before: &Profiles, state: &mut State) -> Result<AntigravityQuota> {
    let result = read_selected_inner(helper, before, state).await;
    if result.is_err() && !before.recovery_pending {
        for name in &before.active {
            quota_cache::failed(before, name).map_err(quota_cache::error_message)?;
        }
    }
    result
}

async fn read_selected_inner(helper: &Path, before: &Profiles, state: &mut State) -> Result<AntigravityQuota> {
    anyhow::ensure!(!before.recovery_pending, "Recover the previous Antigravity transaction before changing profiles");
    let read = Agy::installed()?.quota_with(&["--no-server", "usage", "--json"]).await;
    let quota = match read {
        Ok(quota) => quota,
        Err(error) => {
            if super::is_signed_out(&error) { state.forget(); }
            return Err(error);
        }
    };
    let after = list(helper).await?;
    anyhow::ensure!(
        !after.recovery_pending && before.active == after.active && before.signed_in == after.signed_in
            && before.active.iter().all(|name| before.captured_at(name) == after.captured_at(name)),
        "The active Antigravity profile changed"
    );
    if !after.active.is_empty() {
        anyhow::ensure!(quota.email.is_some(), "Could not confirm Antigravity usage for the selected profile");
        quota_cache::remember(&after, &after.active, &quota).map_err(quota_cache::error_message)?;
        #[cfg(target_os = "linux")]
        for name in &after.active {
            companion::remember(&after, name, Some(&quota));
        }
    }
    state.failed_at = None;
    state.remember(&quota);
    Ok(quota)
}

pub async fn change(helper: &Path, action: Action) -> Result<Profiles> {
    super::claim_accounts()?;
    // The CLI uses the same desktop sign-in. Wait for any running quota check
    // or warm-up before changing it, and discard readings from the old account.
    let mut state = super::STATE.lock().await;
    if matches!(action, Action::Recover | Action::KeepCurrent) {
        state.forget();
        run(helper, &[if matches!(action, Action::Recover) { "resume" } else { "keep-current" }]).await?;
        return list(helper).await;
    }
    let profiles = list(helper).await?;
    if profiles.recovery_pending || profiles.scan_pending {
        bail!("Recover the previous Antigravity transaction before changing profiles");
    }
    if let Action::Remove { name } = &action {
        if !profiles.names.contains(name) {
            bail!("Antigravity profile could not be found");
        }
        run(helper, &["remove", name]).await?;
        let mut current = list(helper).await?;
        current.quota_error = quota_cache::remove(&current).err().map(|e| quota_cache::error_message(e).to_string());
        return Ok(current);
    }
    if !profiles.desktop_available {
        bail!("Antigravity desktop is not available");
    }
    let args = match &action {
        Action::Switch { name } | Action::AutoSwitch { name, .. } | Action::CompanionSwitch { name, .. } => {
            if !profiles.names.contains(name) {
                bail!("Antigravity profile could not be found");
            }
            if profiles.signed_in && profiles.active.is_empty() {
                bail!("Save the current Antigravity account before switching");
            }
            let mut args = vec!["switch", name, "--close", "--launch", "--require-saved"];
            if matches!(action, Action::Switch { .. }) { args.push("--graceful-only"); }
            if let Action::CompanionSwitch { from, captured_at, .. } = &action {
                if scan::is_running() || profiles.active.first() != from.as_ref()
                    || profiles.active.len() > 1 || profiles.active.contains(name)
                    || profiles.metadata.get(name).and_then(|row| row.captured_at.as_ref()) != captured_at.as_ref()
                {
                    bail!("The Antigravity profile list changed");
                }
                args.push("--graceful-only");
                if let Some(from) = from {
                    args.extend(["--from-profile", from]);
                }
            }
            if let Action::AutoSwitch { from, .. } = &action {
                let mut latest = list(helper).await?.with_saved_quotas();
                let now = chrono::Utc::now().timestamp();
                let reading = latest.quota_readings.remove(name);
                if latest.quota_failures.contains_key(name)
                    || !reading.is_some_and(|q| {
                        q.email.is_some() && (0..=1800).contains(&now.saturating_sub(q.read_at))
                            && ["Gemini-5h", "Gemini-Weekly"].iter().all(|id| {
                                q.windows.iter().any(|w| w.id == *id && (0.0..99.5).contains(&w.used_percent)
                                    && w.resets_at.is_none_or(|reset| reset > now))
                            })
                    })
                    || latest.captured_at(name) != profiles.captured_at(name)
                    || !profiles.active.contains(from) || profiles.active.contains(name) {
                    bail!("The active Antigravity profile changed");
                }
                let quota = super::Agy::installed()?.read(&mut state).await?;
                if !quota.buckets.iter().any(|bucket| bucket.group == super::Group::Gemini && bucket.remaining <= 0.005) {
                    bail!("Gemini usage is below the switching threshold");
                }
                // Recheck local identity after agy finishes in case the user signed in meanwhile.
                let confirmed = list(helper).await?;
                if !confirmed.active.contains(from) || confirmed.captured_at(name) != profiles.captured_at(name) {
                    bail!("The active Antigravity profile changed");
                }
                args.extend(["--graceful-only", "--from-profile", from]);
            }
            args
        }
        Action::Save { name } => {
            if !profiles.signed_in {
                bail!("Sign in to Antigravity first");
            }
            if profiles.names.contains(name) {
                bail!("A profile with this name already exists");
            }
            let mut chars = name.bytes();
            if name.len() > 64
                || !chars.next().is_some_and(|c| c.is_ascii_alphanumeric())
                || !chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
            {
                bail!("Use Latin letters, digits, dots, underscores or hyphens for the profile name");
            }
            vec!["capture", name, "--close", "--launch"]
        }
        Action::Add => {
            if profiles.signed_in && profiles.active.is_empty() {
                bail!("Save the current Antigravity account before adding another");
            }
            vec!["prepare-login"]
        }
        Action::Recover | Action::KeepCurrent | Action::Remove { .. } => unreachable!("handled without changing the current sign-in"),
    };
    state.forget();
    state.failed_at = None;
    run(helper, &args).await?;
    let mut current = list(helper).await?;
    let switched_to = match &action {
        Action::Switch { name } | Action::AutoSwitch { name, .. } | Action::CompanionSwitch { name, .. } => Some(name),
        _ => None,
    };
    if let Some(name) = switched_to.filter(|name| current.active.contains(name) && super::is_installed()) {
        if matches!(action, Action::CompanionSwitch { .. }) {
            // Return the switch result to FriendsHub or the tray before starting the CLI.
            let helper = helper.to_path_buf();
            let captured_at = current.captured_at(name).map(str::to_owned);
            let name = name.clone();
            tauri::async_runtime::spawn(async move {
                let mut state = STATE.lock().await;
                let Ok(current) = list(&helper).await else { return };
                if current.active.contains(&name) && current.captured_at(&name) == captured_at.as_deref() {
                    let _ = refresh_after_switch(&helper, &current, &mut state).await;
                }
            });
        } else {
            current.quota_error = refresh_after_switch(helper, &current, &mut state)
                .await.err().map(|error| format!("{error:#}"));
        }
    }
    Ok(current)
}

async fn refresh_after_switch(helper: &Path, current: &Profiles, state: &mut State) -> Result<()> {
    // The console can briefly report no session after the desktop restarts.
    for delay in [0, 1000, 2000] {
        tokio::time::sleep(Duration::from_millis(delay)).await;
        match read_selected_quota(helper, current, state).await {
            Ok(_) => return Ok(()),
            Err(error) if super::is_signed_out(&error) => continue,
            Err(error) => return Err(error),
        }
    }
    tokio::time::sleep(Duration::from_secs(3)).await;
    read_selected_quota(helper, current, state).await.map(|_| ())
}
