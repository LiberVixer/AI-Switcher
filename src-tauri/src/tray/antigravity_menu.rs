use crate::providers::antigravity::profiles::companion;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{atomic::{AtomicBool, Ordering}, Mutex};
use std::time::Duration;
use tauri::{
    menu::{CheckMenuItemBuilder, Menu, MenuItemBuilder, Submenu},
    path::BaseDirectory,
    AppHandle, Manager,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

const PREFIX: &str = "ag-profile:";
static CONFIRMING: AtomicBool = AtomicBool::new(false);

struct TrayProfiles {
    submenu: Submenu<tauri::Wry>,
    snapshot: Mutex<Value>,
    helper: PathBuf,
}

pub(super) fn start(app: &AppHandle, root: &Menu<tauri::Wry>) -> tauri::Result<()> {
    let helper = app.path().resolve("ag-account.py", BaseDirectory::Resource)?;
    let submenu = Submenu::with_id(app, "antigravity-profiles", "Antigravity", true)?;
    // Keep Codex's rows as the first contiguous group, before the separator.
    let pos = root.items()?.len().saturating_sub(2);
    root.insert(&submenu, pos)?;
    app.manage(TrayProfiles { submenu, helper: helper.clone(), snapshot: Mutex::new(Value::Null) });
    rebuild(app, json!({"accounts": []}));
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            if let Some(snapshot) = companion::current(&helper).await {
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || rebuild(&handle, snapshot));
            }
            tokio::time::sleep(Duration::from_secs(15)).await;
        }
    });
    Ok(())
}

fn rebuild(app: &AppHandle, snapshot: Value) {
    let state = app.state::<TrayProfiles>();
    let Ok(mut previous) = state.snapshot.lock() else { return };
    if *previous == snapshot { return; }
    let result = (|| -> tauri::Result<()> {
        for item in state.submenu.items()? {
            state.submenu.remove(&item)?;
        }
        let rows = snapshot["accounts"].as_array().map(Vec::as_slice).unwrap_or_default();
        if rows.is_empty() {
            state.submenu.append(&MenuItemBuilder::new(crate::language::label("No saved profiles"))
                .enabled(false).build(app)?)?;
        }
        for row in rows {
            let Some(name) = row["label"].as_str() else { continue };
            let label = match row["five_hour_remaining"].as_u64() {
                Some(percent) => format!("{name}  —  5h:{percent}%"),
                None => name.to_owned(),
            };
            let id = format!("{PREFIX}{name}");
            state.submenu.append(&CheckMenuItemBuilder::with_id(id, label)
                .checked(row["active"] == true).enabled(row["enabled"] == true).build(app)?)?;
        }
        Ok(())
    })();
    *previous = if result.is_ok() { snapshot } else { Value::Null };
}

pub(super) fn handle(app: &AppHandle, item_id: &str) -> bool {
    let Some(name) = item_id.strip_prefix(PREFIX) else { return false };
    let state = app.state::<TrayProfiles>();
    let snapshot = state.snapshot.lock().map(|value| value.clone()).unwrap_or_default();
    let Some(row) = snapshot["accounts"].as_array().and_then(|rows| rows.iter()
        .find(|row| row["label"] == name && row["enabled"] == true)) else { return true };
    // Native GTK check items toggle optimistically. Restore until a switch succeeds.
    if let Ok(items) = state.submenu.items() {
        for item in items {
            if item.id().as_ref() == item_id {
                if let Some(check) = item.as_check_menuitem() { let _ = check.set_checked(false); }
            }
        }
    }
    if CONFIRMING.swap(true, Ordering::AcqRel) { return true; }
    let request = json!({"op": "switch", "target": row["id"], "selection": snapshot["selection"]});
    let helper = state.helper.clone();
    let handle = app.clone();
    let warning = crate::language::label("Antigravity will restart. Save any open work before continuing.");
    app.dialog().message(format!("{name}\n\n{warning}"))
        .title(crate::language::label("Switch Antigravity profile"))
        .buttons(MessageDialogButtons::YesNo)
        .show(move |confirmed| {
            if !confirmed {
                CONFIRMING.store(false, Ordering::Release);
                return;
            }
            tauri::async_runtime::spawn(async move {
                let success = companion::request(&helper, request).await.is_some();
                CONFIRMING.store(false, Ordering::Release);
                if !success {
                    handle.dialog().message(crate::language::label("The active Antigravity profile changed"))
                        .title("Antigravity").show(|_| {});
                }
                if let Some(snapshot) = companion::current(&helper).await {
                    let app = handle.clone();
                    let _ = handle.run_on_main_thread(move || rebuild(&app, snapshot));
                }
            });
        });
    true
}
