//! Resolve a renamed Codex rollout and keep its existing continuation.

use super::{
    load_pending_receipt, read_resume_result, recovery_receipt_path, save_receipt, session_id,
    RecoveryReceipt, StoppedSession, CONTINUE_PROMPT,
};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

const STATE_DB: &str = "state_5.sqlite";
const QUEUE_DB: &str = "queue_1.sqlite";
const MARKER_PREFIX: &str = "[Codex Switcher recovery: ";

fn open_database(home: &Path, name: &str, flags: OpenFlags) -> Result<Option<Connection>, String> {
    let path = home.join(name);
    match fs::metadata(&path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(format!(
                "Could not inspect the Codex recovery database: {error}"
            ))
        }
        Ok(_) => {}
    }
    let db = Connection::open_with_flags(path, flags).map_err(database_error)?;
    db.busy_timeout(Duration::from_secs(2))
        .map_err(database_error)?;
    Ok(Some(db))
}

fn database_error(error: rusqlite::Error) -> String {
    format!("Could not verify or update the Codex recovery queue: {error}")
}

fn indexed_rollout(db: &Connection, id: &str) -> Result<Option<PathBuf>, String> {
    db.query_row(
        "SELECT rollout_path FROM threads WHERE id = ?1",
        [id],
        |row| row.get::<_, String>(0).map(PathBuf::from),
    )
    .optional()
    .map_err(database_error)
}

fn same_path(left: &Path, right: &Path) -> bool {
    left == right
        || fs::canonicalize(left).is_ok_and(|a| fs::canonicalize(right).is_ok_and(|b| a == b))
}

fn filename_id(rollout: &Path) -> Option<&str> {
    let stem = rollout.file_stem()?.to_str()?.strip_prefix("rollout-")?;
    let suffix = stem.get(stem.len().checked_sub(36)?..)?;
    uuid::Uuid::parse_str(suffix).ok()?;
    Some(suffix)
}

/// Open the ID indexed by Codex for this exact log, never a parent fork's ID.
pub(super) fn indexed_session(home: &Path, id: &str) -> Result<Option<StoppedSession>, String> {
    let Some(db) = open_database(home, STATE_DB, OpenFlags::SQLITE_OPEN_READ_ONLY)? else {
        return Ok(None);
    };
    if let Some(path) = indexed_rollout(&db, id)? {
        return Ok(session_id(&path)
            .filter(|canonical| canonical == id)
            .map(|id| StoppedSession {
                id,
                path,
                running: None,
            }));
    }
    let suffix = format!("{id}.jsonl");
    let mut statement = db
        .prepare(
            "SELECT id, rollout_path FROM threads WHERE substr(rollout_path, -length(?1)) = ?1",
        )
        .map_err(database_error)?;
    let entries = statement
        .query_map([suffix], |row| {
            Ok((
                row.get::<_, String>(0)?,
                PathBuf::from(row.get::<_, String>(1)?),
            ))
        })
        .map_err(database_error)?;
    let mut session = None;
    for row in entries {
        let (canonical, path) = row.map_err(database_error)?;
        if filename_id(&path) == Some(id) && session_id(&path).as_deref() == Some(&canonical) {
            if session.is_some() {
                return Err("Several Codex chats match the old conversation ID".into());
            }
            session = Some(StoppedSession {
                id: canonical,
                path,
                running: None,
            });
        }
    }
    Ok(session)
}

fn verified_alias(home: &Path, session: &StoppedSession) -> Result<Option<String>, String> {
    let Some(alias) = filename_id(&session.path).filter(|id| *id != session.id) else {
        return Ok(None);
    };
    let index = open_database(home, STATE_DB, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let verified = if let Some(db) = index {
        indexed_rollout(&db, &session.id)?.is_some_and(|path| same_path(&path, &session.path))
            && indexed_rollout(&db, alias)?.is_none()
            && session_id(&session.path).as_deref() == Some(&session.id)
    } else {
        false
    };
    if !verified {
        return Err("Codex could not verify the old and current IDs for this conversation".into());
    }
    Ok(Some(alias.to_owned()))
}

fn recovery_prompt(payload: &str) -> Option<String> {
    let value: Value = serde_json::from_str(payload).ok()?;
    let [item] = value["UserInput"]["content"].as_array()?.as_slice() else {
        return None;
    };
    if item["type"] != "text" {
        return None;
    }
    let text = item["text"].as_str()?;
    let marker = text.strip_prefix(CONTINUE_PROMPT)?.strip_prefix("\n\n")?;
    uuid::Uuid::parse_str(marker.strip_prefix(MARKER_PREFIX)?.strip_suffix(']')?).ok()?;
    Some(text.to_owned())
}

/// The receipt is saved before changing the queue, so either side of a crash can
/// resume the same item. A receipt without a visible queue item still blocks a retry.
pub(super) fn pending_delivery(
    home: &Path,
    session: &StoppedSession,
    length: u64,
) -> Result<Option<(PathBuf, RecoveryReceipt)>, String> {
    let alias = verified_alias(home, session)?;
    let canonical_receipt = recovery_receipt_path(home, &session.id);
    let alias_receipt = alias.as_ref().map(|id| recovery_receipt_path(home, id));
    let mut queue = open_database(home, QUEUE_DB, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    let transaction = queue
        .as_mut()
        .map(|db| db.transaction_with_behavior(TransactionBehavior::Immediate))
        .transpose()
        .map_err(database_error)?;
    let mut existing = None;
    if let Some(db) = transaction.as_ref() {
        let mut statement = db
            .prepare(
                "SELECT id, thread_id, payload_json FROM queued_items WHERE thread_id IN (?1, ?2)",
            )
            .map_err(database_error)?;
        let items = statement
            .query_map(params![session.id, alias], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(database_error)?;
        for item in items {
            let (item_id, owner, payload) = item.map_err(database_error)?;
            if let Some(prompt) = recovery_prompt(&payload) {
                if existing.is_some() {
                    return Err(
                        "More than one recovery message is already queued for this Codex chat"
                            .into(),
                    );
                }
                existing = Some((item_id, owner, prompt));
            }
        }
    }

    let mut receipts = Vec::new();
    for path in std::iter::once(&canonical_receipt).chain(alias_receipt.iter()) {
        // A queue item with its own receipt can outlive an older receipt for a
        // previous rollout of the canonical thread. Resolve the match first.
        receipts.push((path, super::read_receipt(path)?));
    }
    let Some((item_id, owner, prompt)) = existing else {
        for (path, _) in receipts {
            if let Some(receipt) = load_pending_receipt(path, &session.path, length)? {
                return Ok(Some((path.to_owned(), receipt)));
            }
        }
        return Ok(None);
    };

    let matched = receipts.iter().find_map(|(path, delivery)| {
        delivery
            .as_ref()
            .filter(|receipt| receipt.prompt == prompt)
            .map(|receipt| (*path, receipt))
    });
    let (path, mut delivery) = if let Some((path, previous)) = matched {
        if previous.offset > length || read_resume_result(&session.path, previous)?.is_some() {
            return Err(
                "This recovery message is queued but its receipt conflicts with the Codex chat log"
                    .into(),
            );
        }
        (path, previous.clone())
    } else {
        let path = receipts
            .iter()
            .find(|(_, previous)| previous.is_none())
            .map(|(path, _)| *path)
            .ok_or(
                "The queued Codex message could not be matched to an existing recovery receipt",
            )?;
        let mut receipt = RecoveryReceipt {
            offset: 0,
            prompt,
            queued: true,
            queue_error: None,
        };
        if read_resume_result(&session.path, &receipt)?.is_some() {
            return Err(
                "The queued Codex continuation already appears in the conversation log".into(),
            );
        }
        receipt.offset = length;
        (path, receipt)
    };
    delivery.queued = true;
    delivery.queue_error = None;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    save_receipt(path, &delivery)?;

    if let Some(db) = transaction {
        if owner != session.id {
            let changed = db.execute(
                "UPDATE queued_items SET thread_id = ?1,
                 queue_order = (SELECT COALESCE(MAX(queue_order), -1) + 1 FROM queued_items WHERE thread_id = ?1)
                 WHERE id = ?2 AND thread_id = ?3",
                params![session.id, item_id, owner],
            ).map_err(database_error)?;
            if changed != 1 {
                return Err("The queued Codex message changed during recovery".into());
            }
            // Codex's update trigger advances the destination revision only.
            db.execute(
                "UPDATE queued_thread_revisions SET revision =
                 (SELECT COALESCE(MAX(revision), 0) + 1 FROM queued_thread_revisions)
                 WHERE thread_id = ?1",
                [&owner],
            )
            .map_err(database_error)?;
        }
        db.commit().map_err(database_error)?;
    }
    Ok(Some((path.to_owned(), delivery)))
}
