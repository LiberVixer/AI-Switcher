use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rusqlite::{Connection, OpenFlags};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::path::Path;

#[derive(Deserialize)]
struct DesktopRoute {
    route: String,
}

pub(super) fn capture() -> Option<uuid::Uuid> {
    let tokens = crate::auth::read_current_auth().ok()??.tokens?;
    let home = crate::auth::get_codex_home().ok()?;
    let claims = serde_json::from_slice::<serde_json::Value>(
        &URL_SAFE_NO_PAD
            .decode(tokens.id_token.split('.').nth(1)?)
            .ok()?,
    )
    .ok()?;
    let auth = claims.get("https://api.openai.com/auth")?;
    let user_id = auth
        .get("user_id")
        .or_else(|| auth.get("chatgpt_user_id"))?
        .as_str()?;
    let account_id = auth
        .get("chatgpt_account_id")
        .and_then(|id| id.as_str())
        .or(tokens.account_id.as_deref())?;
    read_last_thread(&home, user_id, account_id)
}

fn route_scope(user_id: &str, account_id: &str) -> Option<String> {
    if user_id.is_empty() || account_id.is_empty() {
        return None;
    }
    // Match the owner scope of Codex Desktop's persisted navigation state.
    let owner = serde_json::to_vec(&[user_id, account_id]).ok()?;
    Some(format!("electron-owner-atoms:{:x}", Sha256::digest(owner)))
}

fn read_last_thread(home: &Path, user_id: &str, account_id: &str) -> Option<uuid::Uuid> {
    let db = Connection::open_with_flags(
        home.join(".codex-global-state.sqlite"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .ok()?;
    db.busy_timeout(std::time::Duration::from_millis(250))
        .ok()?;
    let scope = route_scope(user_id, account_id)?;
    let value: String = db
        .query_row(
            "SELECT value FROM settings WHERE scope = ?1 AND key = 'desktop-last-route-v1'",
            [scope],
            |row| row.get(0),
        )
        .ok()?;
    let saved: DesktopRoute = serde_json::from_str(&value).ok()?;
    let local_id = saved.route.strip_prefix("/local/")?;
    uuid::Uuid::try_parse(local_id).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_the_current_desktop_owners_local_thread() {
        let home = tempfile::tempdir().unwrap();
        let db = Connection::open(home.path().join(".codex-global-state.sqlite")).unwrap();
        db.execute_batch(
            "CREATE TABLE settings (scope TEXT, key TEXT, value TEXT, PRIMARY KEY (scope, key))",
        )
        .unwrap();
        let selected = uuid::Uuid::new_v4();
        let other = uuid::Uuid::new_v4();
        let write_route = |user, account, route: String| {
            db.execute(
                "INSERT OR REPLACE INTO settings VALUES (?1, 'desktop-last-route-v1', ?2)",
                rusqlite::params![
                    route_scope(user, account).unwrap(),
                    serde_json::json!({"route": route}).to_string()
                ],
            )
            .unwrap();
        };
        write_route("user", "current", format!("/local/{selected}"));
        write_route("user", "other", format!("/local/{other}"));
        assert_eq!(
            read_last_thread(home.path(), "user", "current"),
            Some(selected)
        );
        assert_eq!(read_last_thread(home.path(), "someone", "current"), None);
        write_route("user", "current", format!("/remote/{selected}"));
        assert_eq!(read_last_thread(home.path(), "user", "current"), None);
    }
}
