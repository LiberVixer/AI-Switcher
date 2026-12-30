use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use anyhow::{bail, Context, Result};
use serde::Serialize;

use super::{run, Profiles};
use crate::providers::antigravity::{Agy, AntigravityQuota, STATE};

static RUNNING: AtomicBool = AtomicBool::new(false);
static CANCEL: AtomicBool = AtomicBool::new(false);
const PAUSE: Duration = Duration::from_secs(15);
const PROFILE_CHANGED: &str = "The active Antigravity profile changed";
const PROFILE_UNVERIFIED: &str = "Could not confirm Antigravity usage for the selected profile";

struct ScanGuard;

impl Drop for ScanGuard {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

pub fn is_running() -> bool {
    RUNNING.load(Ordering::SeqCst)
}

pub fn cancel() {
    CANCEL.store(true, Ordering::SeqCst);
}

#[derive(Clone, Serialize)]
pub struct Progress {
    profile: String,
    current: usize,
    total: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    reading: Option<AntigravityQuota>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Serialize)]
pub struct Reading {
    profile: String,
    quota: AntigravityQuota,
}

#[derive(Serialize)]
struct ProfileError {
    profile: String,
    message: String,
}

#[derive(Serialize, Default)]
struct Results {
    readings: Vec<Reading>,
    errors: Vec<ProfileError>,
}

#[derive(Serialize)]
pub struct Scan {
    #[serde(flatten)]
    results: Results,
    profiles: Profiles,
    cancelled: bool,
    problem: Option<String>,
    restored: bool,
    desktop_reopen_failed: bool,
}

#[derive(serde::Deserialize)]
struct BeginScan {
    reopen_desktop: bool,
}

/// Returns false when cancellation interrupts the pause between profiles.
async fn pause() -> bool {
    let end = tokio::time::Instant::now() + PAUSE;
    while tokio::time::Instant::now() < end {
        if CANCEL.load(Ordering::SeqCst) {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    !CANCEL.load(Ordering::SeqCst)
}

async fn switch(helper: &Path, from: &str, to: &str) -> Result<()> {
    // The helper requires the desktop to stay closed for a switch without --close.
    run(
        helper,
        &["switch", to, "--require-saved", "--from-profile", from, "--keep-last-used"],
    )
    .await?;
    Ok(())
}

async fn list(helper: &Path) -> Result<Profiles> {
    let mut result = super::list(helper).await;
    for delay in [250, 750] {
        if result.is_ok() || CANCEL.load(Ordering::SeqCst) { break; }
        tokio::time::sleep(Duration::from_millis(delay)).await;
        result = super::list(helper).await;
    }
    result
}

pub async fn check_all(helper: &Path, progress: impl Fn(Progress)) -> Result<Scan> {
    if RUNNING.swap(true, Ordering::SeqCst) {
        bail!("An Antigravity profile check is already running");
    }
    let _guard = ScanGuard;
    CANCEL.store(false, Ordering::SeqCst);
    super::super::claim_accounts()?;
    let agy = Agy::installed()?;
    let mut state = STATE.lock().await;
    let initial = list(helper).await?;
    if initial.recovery_pending || initial.scan_pending {
        bail!("Recover the previous Antigravity transaction before changing profiles");
    }
    let original = initial.active.first()
        .context("Save the current Antigravity account before checking all profiles")?;
    let targets: Vec<_> = initial.active.iter()
        .chain(initial.names.iter().filter(|name| !initial.active.contains(name)))
        .map(String::as_str)
        .collect();
    let reopen_desktop = if targets.len() > initial.active.len() {
        let reply = run(helper, &["begin-scan", original]).await?;
        serde_json::from_slice::<BeginScan>(&reply)
            .context("Could not read the Antigravity desktop status")?
            .reopen_desktop
    } else {
        false
    };

    let mut current = original.as_str();
    let mut results = Results::default();
    state.forget();
    state.failed_at = None;
    let problem = scan(helper, &agy, &targets, &mut current, &mut results, progress)
        .await
        .err()
        .map(|error| error.to_string());
    let cancelled = CANCEL.load(Ordering::SeqCst);

    // The persistent scan journal knows both sides of the last attempted
    // switch even if every post-switch read failed. The helper also verifies
    // the saved profile versions before changing the live login.
    let finished = targets.len() <= initial.active.len()
        || run(helper, &["finish-scan", original]).await.is_ok()
        || run(helper, &["resume"]).await.is_ok();
    let final_state = list(helper).await
        .context("Could not verify the active Antigravity profile after the check")?;
    let restored = has_profile(&final_state, original)
        && final_state.captured_at(original) == initial.captured_at(original);
    let desktop_reopen_failed = restored && reopen_desktop && !finished;
    if restored {
        if let Some(reading) = results.readings.iter().find(|reading| reading.profile == *original) {
            state.remember(&reading.quota);
        }
    }
    Ok(Scan { results, profiles: final_state.with_saved_quotas(), cancelled, problem, restored, desktop_reopen_failed })
}

fn has_profile(state: &Profiles, name: &str) -> bool {
    !state.recovery_pending && state.active.iter().any(|entry| entry == name)
}

async fn scan<'a>(
    helper: &Path,
    agy: &Agy,
    targets: &[&'a str],
    current: &mut &'a str,
    results: &mut Results,
    progress: impl Fn(Progress),
) -> Result<()> {
    for (index, &target) in targets.iter().enumerate() {
        if CANCEL.load(Ordering::SeqCst) || (index > 0 && !pause().await) {
            break;
        }
        let mut step = Progress {
            profile: target.to_string(),
            current: index + 1,
            total: targets.len(),
            reading: None,
            error: None,
        };
        progress(step.clone());

        let before = list(helper).await?;
        if !has_profile(&before, current) {
            bail!(PROFILE_CHANGED);
        }
        if !has_profile(&before, target) {
            let change = switch(helper, current, target).await;
            let after = list(helper).await?;
            if has_profile(&after, target) {
                *current = target;
            } else if !has_profile(&after, current) {
                bail!(PROFILE_CHANGED);
            }
            if let Some(error) = change.err().map(|error| error.to_string())
                .or_else(|| (*current != target).then(|| PROFILE_CHANGED.to_string()))
            {
                super::quota_cache::failed(&after, target).map_err(super::quota_cache::error_message)?;
                report_error(results, &mut step, error);
                progress(step);
                continue;
            }
        }
        if CANCEL.load(Ordering::SeqCst) {
            break;
        }

        let selected = list(helper).await?;
        if !has_profile(&selected, target) {
            bail!(PROFILE_CHANGED);
        }
        let quota = agy.quota_with(&["--no-server", "usage", "--json"]).await;
        let after = list(helper).await?;
        if !has_profile(&after, current) || !has_profile(&after, target)
            || selected.captured_at(target) != after.captured_at(target) {
            bail!(PROFILE_CHANGED);
        }
        match quota {
            Ok(quota) if quota.email.is_some() && !results.readings.iter().any(|reading| {
                reading.quota.email == quota.email && !after.active.contains(&reading.profile)
            }) => {
                if let Err(error) = super::quota_cache::remember(&after, &[target.to_owned()], &quota) {
                    report_error(results, &mut step, super::quota_cache::error_message(error).to_string());
                }
                #[cfg(target_os = "linux")]
                super::companion::remember(&after, target, Some(&quota));
                step.reading = Some(quota.clone());
                results.readings.push(Reading { profile: target.to_string(), quota });
            }
            other => {
                super::quota_cache::failed(&after, target).map_err(super::quota_cache::error_message)?;
                report_error(results, &mut step, other.err().map_or_else(
                    || PROFILE_UNVERIFIED.to_string(), |error| error.to_string()));
            }
        }
        progress(step);
    }
    Ok(())
}

fn report_error(results: &mut Results, step: &mut Progress, message: String) {
    step.error = Some(message.clone());
    results.errors.push(ProfileError { profile: step.profile.clone(), message });
}

#[cfg(all(test, target_os = "linux"))]
#[tokio::test]
async fn transient_list_error_after_switch_is_retried() {
    let dir = tempfile::tempdir().unwrap();
    let helper = dir.path().join("helper.py");
    std::fs::write(&helper, r#"
from pathlib import Path
import json
marker = Path(__file__).with_suffix(".failed")
if not marker.exists():
    marker.touch()
    raise SystemExit(1)
print(json.dumps(dict(names=["a", "b"], active=["b"], signed_in=True,
                      desktop_available=True, recovery_pending=False)))
"#).unwrap();
    let current = list(&helper).await.unwrap();
    assert!(has_profile(&current, "b"));
}
