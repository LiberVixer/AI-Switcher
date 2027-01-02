#!/usr/bin/env python3
"""Safe local account profile switcher for Google Antigravity on Linux.

Profile secrets are stored in GNOME Keyring.  The only persistent plaintext
copies are Antigravity's own state database and protected transaction backups.
"""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
from typing import Any


APP_EXE = Path(os.environ.get("AG_SWITCHER_APP") or next(
    (str(path) for path in (
        Path.home() / "Antigravity-x64/antigravity",
        Path(shutil.which("antigravity") or "/opt/antigravity/antigravity"),
    ) if path.is_file() and os.access(path, os.X_OK)),
    str(Path.home() / "Antigravity-x64/antigravity"),
)).resolve()
STATE_DB = Path(
    os.environ.get(
        "AG_SWITCHER_DB",
        str(Path.home() / ".config/Antigravity/User/globalStorage/state.vscdb"),
    )
)
DATA_DIR = Path.home() / ".local/share/antigravity-account-switcher"
STATE_DIR = Path.home() / ".local/state/antigravity-account-switcher"
BACKUP_DIR = STATE_DIR / "backups"
METADATA_PATH = DATA_DIR / "profiles.json"
JOURNAL_PATH = STATE_DIR / "active-transaction.json"

SCAN_PATH = STATE_DIR / "ai-scan.json"
REMOVE_PATH = STATE_DIR / "ai-remove.json"
RETENTION_PATH = STATE_DIR / "ai-retention.json"
AI_BACKUPS = BACKUP_DIR / "ai-switcher"

PROFILE_APP = "antigravity-account-switcher"
RECOVERY_APP = "antigravity-account-switcher-recovery"
OFFICIAL_SERVICE = "gemini"
OFFICIAL_USERNAME = "antigravity"
UNIFIED_USERNAME = "antigravity-unified"
UNIFIED_SESSION_FLAG = Path.home() / ".gemini/antigravity-unified-session"

PROFILE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
DB_KEYS = (
    "antigravityUnifiedStateSync.oauthToken",
    "antigravityUnifiedStateSync.userStatus",
    "antigravityAuthStatus",
    "antigravityOnboarding",
    "google.antigravity",
    "antigravity.profileUrl",
)


class SwitcherError(RuntimeError):
    pass


class DesktopBusy(SwitcherError):
    pass


def sync_directory(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def forget_file(path: Path) -> None:
    path.unlink(missing_ok=True)
    sync_directory(path.parent)


def secure_layout() -> None:
    os.umask(0o077)
    for path in (DATA_DIR, STATE_DIR, BACKUP_DIR):
        path.mkdir(parents=True, exist_ok=True, mode=0o700)
        path.chmod(0o700)


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def transaction_id() -> str:
    return dt.datetime.now().strftime("%Y%m%d-%H%M%S-%f")


def validate_profile(name: str) -> str:
    if not PROFILE_RE.fullmatch(name):
        raise SwitcherError(
            "Profile name must contain only ASCII letters, digits, dot, underscore or dash "
            "and be at most 64 characters."
        )
    return name


def atomic_json_write(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(data, stream, indent=2, sort_keys=True)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, 0o600)
        os.replace(temporary, path)
        sync_directory(path.parent)
    finally:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass


def load_json(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise SwitcherError(f"Cannot read {path}: {exc}") from exc


def load_metadata() -> dict[str, Any]:
    data = load_json(METADATA_PATH, {"schema": 1, "profiles": {}})
    if not isinstance(data, dict) or data.get("schema") != 1 or not isinstance(data.get("profiles"), dict):
        raise SwitcherError(f"Invalid metadata file: {METADATA_PATH}")
    return data


def secret_tool(args: list[str], secret: bytes | None = None, allow_missing: bool = False,
                strict_missing: bool = True) -> bytes | None:
    try:
        result = subprocess.run(
            ["secret-tool", *args],
            input=secret,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
            timeout=8,
        )
    except FileNotFoundError as exc:
        raise SwitcherError("secret-tool is not installed") from exc
    if result.returncode != 0:
        message = result.stderr.decode("utf-8", errors="replace").strip()
        if allow_missing and (not strict_missing or not message):
            return None
        raise SwitcherError(f"GNOME Keyring operation failed: {message or 'unknown error'}")
    output = result.stdout
    if output.endswith(b"\n"):
        output = output[:-1]
    return output


def keyring_lookup(application: str, attribute: str, value: str) -> bytes | None:
    return secret_tool(
        ["lookup", "application", application, attribute, value],
        allow_missing=True,
    )


def keyring_store(application: str, attribute: str, value: str, label: str, secret: bytes) -> None:
    secret_tool(
        ["store", f"--label={label}", "application", application, attribute, value],
        secret=secret,
    )


def keyring_clear(application: str, attribute: str, value: str) -> None:
    secret_tool(
        ["clear", "application", application, attribute, value],
        allow_missing=True,
    )


def official_lookup(username: str = OFFICIAL_USERNAME) -> bytes | None:
    return secret_tool(
        ["lookup", "service", OFFICIAL_SERVICE, "username", username],
        allow_missing=True,
    )


def official_store(secret: bytes | None, username: str = OFFICIAL_USERNAME) -> None:
    if secret is None:
        secret_tool(
            ["clear", "service", OFFICIAL_SERVICE, "username", username],
            allow_missing=True,
        )
        return
    secret_tool(
        [
            "store",
            "--label=gemini",
            "service",
            OFFICIAL_SERVICE,
            "username",
            username,
        ],
        secret=secret,
    )


def unified_session_flag() -> bool:
    if UNIFIED_SESSION_FLAG.is_symlink() or (
        UNIFIED_SESSION_FLAG.exists()
        and (not UNIFIED_SESSION_FLAG.is_file() or UNIFIED_SESSION_FLAG.stat().st_size != 0)
    ):
        raise SwitcherError("Unexpected Antigravity unified-session marker")
    return UNIFIED_SESSION_FLAG.is_file()


def write_unified_session_flag(enabled: bool) -> None:
    if unified_session_flag() == enabled:
        return
    if enabled:
        UNIFIED_SESSION_FLAG.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with UNIFIED_SESSION_FLAG.open("xb"):
            pass
    else:
        UNIFIED_SESSION_FLAG.unlink()


def matching_processes() -> list[tuple[int, list[str]]]:
    targets = {
        str(APP_EXE),
        str(APP_EXE.parent / "resources/bin/language_server"),
    }
    matches: list[tuple[int, list[str]]] = []
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit():
            continue
        try:
            raw = (entry / "cmdline").read_bytes()
            arguments = [part.decode(errors="replace") for part in raw.split(b"\0") if part]
        except (FileNotFoundError, PermissionError, ProcessLookupError):
            continue
        if arguments and arguments[0] in targets:
            matches.append((int(entry.name), arguments))
    return matches


def process_is_running() -> bool:
    return bool(matching_processes())


def signal_processes(processes: list[tuple[int, list[str]]], sent_signal: signal.Signals) -> None:
    for pid, _ in processes:
        try:
            os.kill(pid, sent_signal)
        except (ProcessLookupError, PermissionError):
            pass


def wait_until_stopped(timeout: float) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not matching_processes():
            return True
        time.sleep(0.2)
    return not matching_processes()


def stop_app() -> bool:
    processes = matching_processes()
    if not processes:
        return False
    main_processes = [
        item for item in processes
        if item[1][0] == str(APP_EXE) and not any(arg.startswith("--type=") for arg in item[1][1:])
    ]
    signal_processes(main_processes or processes, signal.SIGTERM)
    if not wait_until_stopped(12):
        raise DesktopBusy("Antigravity did not close in time")
    return True


def require_stopped() -> None:
    if process_is_running():
        raise DesktopBusy("Antigravity is running. Close it before capture, switch or recovery.")


def db_connection(read_only: bool = False) -> sqlite3.Connection:
    if not STATE_DB.is_file():
        raise SwitcherError(f"Antigravity state database not found: {STATE_DB}")
    if read_only:
        connection = sqlite3.connect(f"file:{STATE_DB}?mode=ro", uri=True, timeout=10)
    else:
        connection = sqlite3.connect(STATE_DB, timeout=30)
    connection.execute("PRAGMA busy_timeout=30000")
    return connection


def encode_sql_value(value: Any) -> dict[str, str]:
    if isinstance(value, str):
        kind = "text"
        raw = value.encode("utf-8")
    elif isinstance(value, bytes):
        kind = "blob"
        raw = value
    elif value is None:
        kind = "null"
        raw = b""
    else:
        raise SwitcherError(f"Unsupported SQLite value type: {type(value).__name__}")
    return {"kind": kind, "data": base64.b64encode(raw).decode("ascii")}


def decode_sql_value(encoded: dict[str, str]) -> Any:
    try:
        kind = encoded["kind"]
        raw = base64.b64decode(encoded["data"], validate=True)
    except (KeyError, TypeError, ValueError) as exc:
        raise SwitcherError("Invalid value in stored profile") from exc
    if kind == "text":
        return raw.decode("utf-8")
    if kind == "blob":
        return sqlite3.Binary(raw)
    if kind == "null":
        return None
    raise SwitcherError(f"Unsupported stored SQLite type: {kind}")


def capture_live(require_oauth: bool = True) -> dict[str, Any]:
    with db_connection(read_only=True) as connection:
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        if integrity != "ok":
            raise SwitcherError(f"Antigravity database integrity check failed: {integrity}")
        placeholders = ",".join("?" for _ in DB_KEYS)
        rows = {
            key: value
            for key, value in connection.execute(
                f"SELECT key, value FROM ItemTable WHERE key IN ({placeholders})", DB_KEYS
            )
        }
    credential = official_lookup()
    unified_credential = official_lookup(UNIFIED_USERNAME)
    unified_session = unified_session_flag()
    oauth = rows.get("antigravityUnifiedStateSync.oauthToken")
    if require_oauth:
        if unified_session and unified_credential is None:
            raise SwitcherError("Antigravity selected the unified session, but its credential is missing")
        if not unified_session and credential is None and oauth in (None, "", b""):
            raise SwitcherError("No active Antigravity OAuth session was found")
    return {
        "schema": 1,
        "captured_at": utc_now(),
        "database": {
            key: {"present": key in rows, "value": encode_sql_value(rows[key]) if key in rows else None}
            for key in DB_KEYS
        },
        "official_keyring": keyring_entry(credential),
        "unified_keyring": keyring_entry(unified_credential),
        "unified_session": unified_session,
    }


def validate_envelope(envelope: Any) -> dict[str, Any]:
    if not isinstance(envelope, dict) or envelope.get("schema") != 1:
        raise SwitcherError("Unsupported or invalid profile secret")
    database = envelope.get("database")
    credential = envelope.get("official_keyring")
    if not isinstance(database, dict) or not isinstance(credential, dict):
        raise SwitcherError("Incomplete profile secret")
    for key in DB_KEYS:
        item = database.get(key)
        if not isinstance(item, dict) or not isinstance(item.get("present"), bool):
            raise SwitcherError(f"Invalid database entry in profile: {key}")
        if item["present"]:
            decode_sql_value(item.get("value"))
    unified = envelope.get("unified_keyring", keyring_entry(None))
    for item in (credential, unified):
        if not isinstance(item, dict) or not isinstance(item.get("present"), bool):
            raise SwitcherError("Invalid keyring entry in profile")
        if item["present"]:
            try:
                base64.b64decode(item.get("data", ""), validate=True)
            except (TypeError, ValueError) as exc:
                raise SwitcherError("Invalid keyring secret in profile") from exc
    if not isinstance(envelope.get("unified_session", False), bool):
        raise SwitcherError("Invalid unified-session marker in profile")
    return envelope


def envelope_bytes(envelope: dict[str, Any]) -> bytes:
    return json.dumps(envelope, separators=(",", ":"), sort_keys=True).encode("utf-8")


def envelope_from_bytes(raw: bytes | None) -> dict[str, Any]:
    if raw is None:
        raise SwitcherError("Profile secret was not found in GNOME Keyring")
    try:
        envelope = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise SwitcherError("Stored profile secret is damaged") from exc
    return validate_envelope(envelope)


def fingerprint(envelope: dict[str, Any]) -> str:
    stable = {
        "database": envelope["database"],
        "official_keyring": envelope["official_keyring"],
    }
    unified = envelope.get("unified_keyring", keyring_entry(None))
    if unified["present"] or envelope.get("unified_session", False):
        stable["unified_keyring"] = unified
        stable["unified_session"] = envelope.get("unified_session", False)
    raw = json.dumps(stable, separators=(",", ":"), sort_keys=True).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def profile_lookup(name: str) -> dict[str, Any]:
    raw = keyring_lookup(PROFILE_APP, "profile", name)
    return envelope_from_bytes(raw)


def profile_store(name: str, envelope: dict[str, Any]) -> None:
    keyring_store(
        PROFILE_APP,
        "profile",
        name,
        f"Antigravity account profile: {name}",
        envelope_bytes(envelope),
    )


def backup_database(identifier: str) -> Path:
    if AI_BACKUPS.is_symlink():
        raise SwitcherError("Unexpected backup directory")
    AI_BACKUPS.mkdir(mode=0o700, exist_ok=True)
    destination = AI_BACKUPS / f"state-before-{identifier}.vscdb"
    if destination.exists():
        raise SwitcherError(f"Backup already exists: {destination}")
    source = db_connection(read_only=True)
    target = sqlite3.connect(destination)
    try:
        source.backup(target)
    finally:
        target.close()
        source.close()
    destination.chmod(0o600)
    return destination


def retention_days() -> int:
    return load_json(RETENTION_PATH, {"days": 30})["days"]


def prune_backups(days: int, apply: bool) -> int:
    if days not in (0, 7, 30, 90):
        raise SwitcherError("Invalid retention period")
    if not days or any(p.exists() for p in (JOURNAL_PATH, SCAN_PATH, REMOVE_PATH)):
        return 0
    # The shared parent also holds snapshots from the standalone switcher.
    if AI_BACKUPS.is_symlink():
        raise SwitcherError("Unexpected backup directory")
    copies = sorted((p for p in AI_BACKUPS.glob("state-before-*.vscdb")
                     if not p.is_symlink() and p.is_file()
                     and re.fullmatch(r"state-before-[0-9]{8}-[0-9]{6}-[0-9]{6}\.vscdb", p.name)),
                    reverse=True)
    cutoff = time.time() - days * 86400
    expired = [p for p in copies[3:] if p.stat().st_mtime < cutoff]
    if apply:
        for copy in expired:
            copy.unlink(missing_ok=True)
    return len(expired)


def automatic_cleanup() -> None:
    try:
        prune_backups(retention_days(), True)
    except (OSError, KeyError, TypeError, SwitcherError):
        # Housekeeping must never turn a completed switch into a failed one.
        print("Backup cleanup deferred", file=sys.stderr)


def cmd_backups(args: argparse.Namespace) -> None:
    days = retention_days() if args.days == "current" else int(args.days)
    count = prune_backups(days, False)
    if args.mode == "apply":
        atomic_json_write(RETENTION_PATH, {"days": days})
        prune_backups(days, True)
        count = prune_backups(days, False)
    print(json.dumps({"days": days, "count": count}))


def write_database(envelope: dict[str, Any]) -> None:
    connection = db_connection(read_only=False)
    try:
        connection.execute("BEGIN IMMEDIATE")
        for key in DB_KEYS:
            item = envelope["database"][key]
            if item["present"]:
                value = decode_sql_value(item["value"])
                connection.execute(
                    "INSERT INTO ItemTable(key, value) VALUES(?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                    (key, value),
                )
            else:
                connection.execute("DELETE FROM ItemTable WHERE key=?", (key,))
        connection.commit()
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        if integrity != "ok":
            raise SwitcherError(f"Database integrity check failed after switch: {integrity}")
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def keyring_entry(secret: bytes | None) -> dict[str, Any]:
    return {
        "present": secret is not None,
        "data": base64.b64encode(secret).decode("ascii") if secret is not None else None,
    }


def envelope_keyring_secret(envelope: dict[str, Any], slot: str = "official_keyring") -> bytes | None:
    item = envelope.get(slot)
    if item is None or not item["present"]:
        return None
    return base64.b64decode(item["data"], validate=True)


def account_identity(envelope: dict[str, Any]) -> str | None:
    """Return a stable, non-secret account identity when one is available.

    Antigravity refreshes its short-lived access token and expiry while it is
    running.  Those rotations must not make the active saved profile appear
    unknown.  The Google refresh token remains stable for the account and is
    compared only through a SHA-256 digest; the token itself is never written
    to metadata or printed.
    """
    slot = "unified_keyring" if envelope.get("unified_session", False) else "official_keyring"
    secret = envelope_keyring_secret(envelope, slot)
    if secret is None:
        return None
    try:
        credential = json.loads(secret.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    if not isinstance(credential, dict):
        return None
    token = credential.get("token")
    if not isinstance(token, dict):
        return None
    refresh_token = token.get("refresh_token")
    if not isinstance(refresh_token, str) or not refresh_token:
        return None
    return hashlib.sha256(refresh_token.encode("utf-8")).hexdigest()


def apply_envelope(envelope: dict[str, Any], require_oauth_after: bool = True) -> None:
    validate_envelope(envelope)
    official_store(envelope_keyring_secret(envelope))
    official_store(envelope_keyring_secret(envelope, "unified_keyring"), UNIFIED_USERNAME)
    write_unified_session_flag(envelope.get("unified_session", False))
    write_database(envelope)
    current = capture_live(require_oauth=require_oauth_after)
    if fingerprint(current) != fingerprint(envelope):
        raise SwitcherError("Round-trip verification failed after account switch")


def logged_out_envelope() -> dict[str, Any]:
    return {
        "schema": 1,
        "captured_at": utc_now(),
        "database": {
            key: {"present": False, "value": None}
            for key in DB_KEYS
        },
        "official_keyring": {"present": False, "data": None},
        "unified_keyring": {"present": False, "data": None},
        "unified_session": False,
    }


def matching_profiles(envelope: dict[str, Any]) -> list[str]:
    live_fingerprint = fingerprint(envelope)
    live_identity = account_identity(envelope)
    metadata = load_metadata()
    matches: list[str] = []
    for name in sorted(metadata["profiles"]):
        try:
            stored = profile_lookup(name)
            stored_identity = account_identity(stored)
            same_account = (
                live_identity is not None
                and stored_identity is not None
                and live_identity == stored_identity
            )
            if same_account or fingerprint(stored) == live_fingerprint:
                matches.append(name)
        except SwitcherError:
            pass
    return matches


def transactional_apply(target: dict[str, Any], require_oauth_after: bool = True) -> Path:
    if JOURNAL_PATH.exists():
        raise SwitcherError("An unfinished transaction exists; run 'ag-account recover' first")
    current = capture_live(require_oauth=False)
    identifier = transaction_id()
    backup = backup_database(identifier)
    keyring_store(
        RECOVERY_APP,
        "transaction",
        identifier,
        f"Antigravity switch recovery: {identifier}",
        envelope_bytes(current),
    )
    journal_create(identifier, backup, target)
    try:
        apply_envelope(target, require_oauth_after=require_oauth_after)
    except Exception as switch_error:
        try:
            apply_envelope(current, require_oauth_after=False)
            journal_clear(identifier)
        except Exception as rollback_error:
            raise SwitcherError(
                f"Switch failed and automatic rollback also failed. Run 'ag-account recover'. "
                f"Switch error: {switch_error}; rollback error: {rollback_error}"
            ) from rollback_error
        raise SwitcherError(f"Switch failed; previous session was restored: {switch_error}") from switch_error
    journal_clear(identifier)
    automatic_cleanup()
    return backup


def state_parts(envelope: dict[str, Any]) -> dict[str, str]:
    # Only compare states reachable during this transaction. Never overwrite
    # an independent sign-in made after a crash.
    # Older saved profiles only contained the classic keyring slot.
    # Compare missing fields as the empty slot and marker that applying
    # such a profile creates. Keep the saved profile itself unchanged.
    parts = {
        "database": envelope["database"],
        "official_keyring": envelope["official_keyring"],
        "unified_keyring": envelope.get("unified_keyring", keyring_entry(None)),
        "unified_session": envelope.get("unified_session", False),
    }
    return {
        key: hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()
        for key, value in parts.items()
    }


def journal_create(identifier: str, backup: Path, target: dict[str, Any]) -> None:
    atomic_json_write(
        JOURNAL_PATH,
        {
            "schema": 1,
            "transaction": identifier,
            "target_parts": state_parts(target),
            "backup": str(backup),
            "created_at": utc_now(),
        },
    )


def journal_clear(identifier: str) -> None:
    journal = load_json(JOURNAL_PATH)
    if not journal or journal.get("transaction") != identifier:
        raise SwitcherError("Transaction changed during cleanup")
    if not journal.get("completed"):
        journal["completed"] = True
        atomic_json_write(JOURNAL_PATH, journal)
    # Once committed, a crash at either step only requires retrying cleanup.
    keyring_clear(RECOVERY_APP, "transaction", identifier)
    forget_file(JOURNAL_PATH)


def launch_app() -> None:
    if not APP_EXE.is_file() or not os.access(APP_EXE, os.X_OK):
        raise SwitcherError(f"Antigravity executable not found: {APP_EXE}")
    subprocess.Popen(
        [str(APP_EXE)],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
        close_fds=True,
    )


def cmd_doctor(_: argparse.Namespace) -> None:
    secure_layout()
    if not APP_EXE.is_file() or not os.access(APP_EXE, os.X_OK):
        raise SwitcherError(f"Antigravity executable is missing or not executable: {APP_EXE}")
    with db_connection(read_only=True) as connection:
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
    if integrity != "ok":
        raise SwitcherError(f"Database integrity check failed: {integrity}")
    if shutil.which("secret-tool") is None:
        raise SwitcherError("secret-tool is not installed")
    print(f"Antigravity: {APP_EXE}")
    print(f"State DB: {STATE_DB}")
    print("Database integrity: ok")
    print(f"GNOME Keyring credential: {'present' if official_lookup() is not None else 'absent'}")
    print(f"Unified GNOME Keyring credential: {'present' if official_lookup(UNIFIED_USERNAME) is not None else 'absent'}")
    print(f"Pending recovery: {'yes' if JOURNAL_PATH.exists() else 'no'}")


def cmd_capture(args: argparse.Namespace) -> None:
    secure_layout()
    stopped_for_capture = False
    if args.close:
        stopped_for_capture = stop_app()
        if stopped_for_capture:
            print("Antigravity closed")
    else:
        require_stopped()
    name = validate_profile(args.profile)
    try:
        metadata = load_metadata()
        if name in metadata["profiles"] and not args.force:
            raise SwitcherError(f"Profile '{name}' already exists; use --force to replace it")
        envelope = capture_live()
        profile_store(name, envelope)
        round_trip = profile_lookup(name)
        if fingerprint(round_trip) != fingerprint(envelope):
            raise SwitcherError("GNOME Keyring round-trip verification failed")
        metadata["profiles"][name] = {
            "captured_at": envelope["captured_at"],
            "fingerprint": fingerprint(envelope)[:16],
            "has_official_keyring": envelope["official_keyring"]["present"],
        }
        atomic_json_write(METADATA_PATH, metadata)
        print(f"Saved profile: {name}")
        print("Secret storage: GNOME Keyring")
    except Exception:
        if args.launch and stopped_for_capture:
            launch_app()
        raise
    if args.launch:
        launch_app()
        print("Antigravity launched")


def cmd_list(_: argparse.Namespace) -> None:
    secure_layout()
    metadata = load_metadata()
    profiles = metadata["profiles"]
    if not profiles:
        print("No saved profiles")
        return
    for name in sorted(profiles):
        marker = "*" if keyring_lookup(PROFILE_APP, "profile", name) is not None else "!"
        print(f"{marker} {name}  captured={profiles[name].get('captured_at', 'unknown')}")


def cmd_status(_: argparse.Namespace) -> None:
    secure_layout()
    live = capture_live()
    live_fingerprint = fingerprint(live)
    matches = matching_profiles(live)
    print(f"Antigravity running: {'yes' if process_is_running() else 'no'}")
    print(f"Active saved profile: {', '.join(matches) if matches else 'not matched'}")
    print(f"Session fingerprint: {live_fingerprint[:16]}")


def session_present(envelope: dict[str, Any]) -> bool:
    if envelope.get("unified_session"):
        return envelope["unified_keyring"]["present"]
    oauth = envelope["database"]["antigravityUnifiedStateSync.oauthToken"]
    return envelope["official_keyring"]["present"] or bool(
        oauth["present"] and oauth["value"]["kind"] != "null" and oauth["value"]["data"]
    )


def cmd_profiles_json(_: argparse.Namespace) -> None:
    profiles = load_metadata()["profiles"]
    live = capture_live(require_oauth=False) if STATE_DB.is_file() else None
    signed_in = live is not None and session_present(live)
    print(json.dumps({
        "names": sorted(profiles),
        "metadata": {
            name: {
                key: details[key]
                for key in ("captured_at", "last_used")
                if isinstance(details.get(key), str)
            }
            for name, details in profiles.items() if isinstance(details, dict)
        },
        "active": matching_profiles(live) if signed_in else [],
        "signed_in": signed_in,
        "desktop_available": APP_EXE.is_file() and os.access(APP_EXE, os.X_OK),
        "recovery_pending": JOURNAL_PATH.exists() or REMOVE_PATH.exists(),
        "scan_pending": SCAN_PATH.exists(),
        "removal_pending": REMOVE_PATH.exists(),
    }))


def require_scan_profile(profile: str) -> None:
    if JOURNAL_PATH.exists():
        raise SwitcherError("Recover the previous Antigravity transaction before changing profiles")
    live = capture_live(require_oauth=False)
    if not session_present(live) or profile not in matching_profiles(live):
        raise SwitcherError("The active Antigravity profile changed")


def profile_version(name: str) -> dict[str, str]:
    record = load_metadata()["profiles"].get(validate_profile(name))
    if not record or not record.get("captured_at"):
        raise SwitcherError("Profile is missing or has no capture date")
    return {"name": name, "captured_at": record["captured_at"],
            "fingerprint": fingerprint(profile_lookup(name))}


def cmd_begin_scan(args: argparse.Namespace) -> None:
    require_scan_profile(args.profile)
    original = profile_version(args.profile)
    reopen = process_is_running()
    atomic_json_write(SCAN_PATH, {"original": original, "allowed": [original], "reopen": reopen})
    try:
        stop_app()
    except DesktopBusy:
        forget_file(SCAN_PATH)
        raise
    print(json.dumps({"reopen_desktop": reopen}))


def prepare_scan_step(source: str, target: str) -> None:
    scan = load_json(SCAN_PATH)
    current = profile_version(source)
    if current not in scan["allowed"]:
        raise SwitcherError("Unexpected active profile")
    scan["allowed"] = [current, profile_version(target)]
    atomic_json_write(SCAN_PATH, scan)


def restore_scan(expected: str | None = None) -> None:
    scan = load_json(SCAN_PATH)
    if not scan:
        if expected is not None:
            raise SwitcherError("Scan journal missing")
        return
    original = scan["original"]["name"]
    if (expected is not None and expected != original) or profile_version(original) != scan["original"]:
        raise SwitcherError("Original profile changed")
    if JOURNAL_PATH.exists():
        raise SwitcherError("Pending profile transaction")
    live = capture_live()
    active = matching_profiles(live)
    if original not in active:
        require_stopped()
        if not any(row["name"] in active and row == profile_version(row["name"])
                   for row in scan["allowed"]):
            raise SwitcherError("A different account is now active")
        transactional_apply(profile_lookup(original))
    require_scan_profile(original)
    if scan["reopen"] and not process_is_running():
        launch_app()
    forget_file(SCAN_PATH)
    automatic_cleanup()


def cmd_finish_scan(args: argparse.Namespace) -> None:
    restore_scan(args.profile)


def cmd_prepare_login(_: argparse.Namespace) -> None:
    if not APP_EXE.is_file() or not os.access(APP_EXE, os.X_OK):
        raise SwitcherError("Antigravity desktop is not available")
    if JOURNAL_PATH.exists():
        raise SwitcherError("Recover the previous Antigravity transaction before adding an account")
    if not STATE_DB.is_file():
        if not process_is_running():
            launch_app()
        return
    current = capture_live(require_oauth=False)
    if not session_present(current):
        if not process_is_running():
            launch_app()
        return
    if not matching_profiles(current):
        raise SwitcherError("The current account is not saved. Capture it before starting a fresh login.")
    cmd_fresh(argparse.Namespace(close=True, launch=True, force_unsaved=False))


def cmd_switch(args: argparse.Namespace) -> None:
    secure_layout()
    name = validate_profile(args.profile)
    target = profile_lookup(name)
    stopped = False
    if args.close:
        stopped = stop_app()
        if stopped:
            print("Antigravity closed")
    else:
        require_stopped()
    try:
        if args.require_saved or args.from_profile:
            live = capture_live(require_oauth=False)
            active = matching_profiles(live) if session_present(live) else []
            if args.from_profile and args.from_profile not in active:
                raise SwitcherError("The active Antigravity profile changed")
            if session_present(live) and not active:
                raise SwitcherError("Save the current Antigravity account before switching")
        if SCAN_PATH.exists():
            if not args.from_profile or not args.keep_last_used or args.close or args.launch:
                raise SwitcherError("A scan is pending")
            prepare_scan_step(args.from_profile, name)
        backup = transactional_apply(target)
        metadata = load_metadata()
        if not args.keep_last_used and name in metadata["profiles"]:
            metadata["profiles"][name]["last_used"] = utc_now()
            atomic_json_write(METADATA_PATH, metadata)
    except Exception:
        if stopped and args.launch and not JOURNAL_PATH.exists():
            launch_app()
        raise
    print(f"Switched to profile: {name}")
    print(f"Database backup: {backup}")
    print("Verification: database, GNOME Keyring and active credential slot match")
    if args.launch:
        launch_app()
        print("Antigravity launched")


def cmd_rename(args: argparse.Namespace) -> None:
    secure_layout()
    old_name = validate_profile(args.old_profile)
    new_name = validate_profile(args.new_profile)
    if old_name == new_name:
        raise SwitcherError("Old and new profile names are identical")
    metadata = load_metadata()
    if old_name not in metadata["profiles"]:
        raise SwitcherError(f"Profile '{old_name}' is not registered")
    if new_name in metadata["profiles"] or keyring_lookup(PROFILE_APP, "profile", new_name) is not None:
        raise SwitcherError(f"Profile '{new_name}' already exists")
    envelope = profile_lookup(old_name)
    profile_store(new_name, envelope)
    if fingerprint(profile_lookup(new_name)) != fingerprint(envelope):
        keyring_clear(PROFILE_APP, "profile", new_name)
        raise SwitcherError("Could not verify the renamed profile in GNOME Keyring")
    details = dict(metadata["profiles"].pop(old_name))
    details["renamed_at"] = utc_now()
    metadata["profiles"][new_name] = details
    atomic_json_write(METADATA_PATH, metadata)
    keyring_clear(PROFILE_APP, "profile", old_name)
    print(f"Renamed profile: {old_name} -> {new_name}")


def cmd_fresh(args: argparse.Namespace) -> None:
    secure_layout()
    if args.close:
        if stop_app():
            print("Antigravity closed")
    else:
        require_stopped()
    current = capture_live()
    matches = matching_profiles(current)
    if not matches and not args.force_unsaved:
        raise SwitcherError("The current account is not saved. Capture it before starting a fresh login.")
    backup = transactional_apply(logged_out_envelope(), require_oauth_after=False)
    print("Prepared a logged-out Antigravity session")
    print(f"Database backup: {backup}")
    print("Verification: OAuth removed from database + GNOME Keyring")
    if args.launch:
        launch_app()
        print("Antigravity launched")


def cmd_recover(args: argparse.Namespace) -> None:
    journal = load_json(JOURNAL_PATH)
    if not journal:
        return
    if journal.get("schema") != 1 or not isinstance(journal.get("transaction"), str):
        raise SwitcherError("Invalid recovery journal")
    identifier = journal["transaction"]
    if journal.get("completed"):
        journal_clear(identifier)
        return
    require_stopped()
    recovery = envelope_from_bytes(keyring_lookup(RECOVERY_APP, "transaction", identifier))
    if "unified_keyring" not in recovery and unified_session_flag():
        raise SwitcherError("Recovery record does not cover the current session")
    target = journal.get("target_parts")
    if target:
        before = state_parts(recovery)
        live = state_parts(capture_live(require_oauth=False))
        if any(value not in (before[key], target.get(key)) for key, value in live.items()):
            raise SwitcherError("Session changed after interruption")
    elif args.command == "resume":
        raise SwitcherError("Legacy recovery requires manual verification")
    apply_envelope(recovery, require_oauth_after=False)
    journal_clear(identifier)


def finish_remove() -> None:
    removal = load_json(REMOVE_PATH)
    if not removal:
        return
    name = validate_profile(removal["name"])
    metadata = load_metadata()
    record = metadata["profiles"].get(name)
    if record is not None:
        if record != removal["record"]:
            raise SwitcherError("Profile replaced during removal")
        raw = keyring_lookup(PROFILE_APP, "profile", name)
        if raw is not None:
            if hashlib.sha256(raw).hexdigest() != removal["fingerprint"]:
                raise SwitcherError("Profile changed during removal")
            keyring_clear(PROFILE_APP, "profile", name)
        del metadata["profiles"][name]
        atomic_json_write(METADATA_PATH, metadata)
    forget_file(REMOVE_PATH)


def cmd_remove(args: argparse.Namespace) -> None:
    name = validate_profile(args.profile)
    record = load_metadata()["profiles"].get(name)
    if record is None:
        raise SwitcherError("Unknown profile")
    raw = keyring_lookup(PROFILE_APP, "profile", name)
    # A damaged profile must still be removable without parsing its contents.
    stamp = hashlib.sha256(raw).hexdigest() if raw is not None else None
    atomic_json_write(REMOVE_PATH, {"name": name, "record": record, "fingerprint": stamp})
    finish_remove()


def cmd_resume(args: argparse.Namespace) -> None:
    finish_remove()
    cmd_recover(args)
    restore_scan()


def cmd_keep_current(_: argparse.Namespace) -> None:
    # An external login during a scan can be unsaved. Leave it intact.
    # A pending database write requires an exact saved state before discard.
    if REMOVE_PATH.exists():
        raise SwitcherError("Complete the pending removal first")
    live = capture_live()
    journal = load_json(JOURNAL_PATH)
    if journal:
        require_stopped()
        if not any(fingerprint(profile_lookup(n)) == fingerprint(live) for n in matching_profiles(live)):
            raise SwitcherError("Current state cannot be verified")
        journal_clear(journal["transaction"])
    if SCAN_PATH.exists():
        forget_file(SCAN_PATH)


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(
        prog="ag-account",
        description="Safely capture and switch Google Antigravity account profiles on Linux.",
    )
    result.add_argument("--version", action="version", version="ag-account 0.3.3")
    commands = result.add_subparsers(dest="command", required=True)

    doctor = commands.add_parser("doctor", help="check Antigravity, SQLite and GNOME Keyring")
    doctor.set_defaults(func=cmd_doctor)

    capture = commands.add_parser("capture", help="save the currently active account")
    capture.add_argument("profile")
    capture.add_argument("--force", action="store_true", help="replace an existing saved profile")
    capture.add_argument("--close", action="store_true", help="close a running Antigravity instance first")
    capture.add_argument("--launch", action="store_true", help="launch Antigravity after capture")
    capture.set_defaults(func=cmd_capture)

    listing = commands.add_parser("list", help="list saved profile names")
    listing.set_defaults(func=cmd_list)

    status = commands.add_parser("status", help="match the active session to a saved profile")
    status.set_defaults(func=cmd_status)

    profiles_json = commands.add_parser("profiles-json", help="return profile names and session status")
    profiles_json.set_defaults(func=cmd_profiles_json)

    begin_scan = commands.add_parser("begin-scan", help="close the desktop once for a console quota scan")
    begin_scan.add_argument("profile")
    begin_scan.set_defaults(func=cmd_begin_scan)

    finish_scan = commands.add_parser("finish-scan", help="reopen the desktop after its original profile is restored")
    finish_scan.add_argument("profile")
    finish_scan.set_defaults(func=cmd_finish_scan)

    prepare_login = commands.add_parser("prepare-login", help="open Antigravity for a new sign-in")
    prepare_login.set_defaults(func=cmd_prepare_login)

    switch = commands.add_parser("switch", help="activate a saved profile")
    switch.add_argument("profile")
    switch.add_argument("--close", action="store_true", help="close a running Antigravity instance first")
    switch.add_argument("--launch", action="store_true", help="launch Antigravity after switching")
    switch.add_argument("--graceful-only", action="store_true", help="abort if Antigravity does not close after SIGTERM")
    switch.add_argument("--require-saved", action="store_true", help="preserve an unsaved active account")
    switch.add_argument("--from-profile", help="require this profile to be active before switching")
    switch.add_argument("--keep-last-used", action="store_true", help="leave usage metadata unchanged")
    switch.set_defaults(func=cmd_switch)

    rename = commands.add_parser("rename", help="rename a saved profile")
    rename.add_argument("old_profile")
    rename.add_argument("new_profile")
    rename.set_defaults(func=cmd_rename)

    fresh = commands.add_parser("fresh", help="open Antigravity with no active account")
    fresh.add_argument("--close", action="store_true", help="close a running Antigravity instance first")
    fresh.add_argument("--launch", action="store_true", help="launch Antigravity after clearing the session")
    fresh.add_argument(
        "--force-unsaved",
        action="store_true",
        help="allow clearing an account that does not match a saved profile",
    )
    fresh.set_defaults(func=cmd_fresh)

    commands.add_parser("resume").set_defaults(func=cmd_resume)
    commands.add_parser("keep-current").set_defaults(func=cmd_keep_current)
    backups = commands.add_parser("backups")
    backups.add_argument("days", choices=["current", "0", "7", "30", "90"])
    backups.add_argument("mode", choices=["preview", "apply"])
    backups.set_defaults(func=cmd_backups)

    recover = commands.add_parser("recover", help="restore a transaction interrupted during switching")
    recover.set_defaults(func=cmd_recover)

    remove = commands.add_parser("remove", help="delete a saved profile from GNOME Keyring")
    remove.add_argument("profile")
    remove.set_defaults(func=cmd_remove)
    return result


def main() -> int:
    try:
        arguments = parser().parse_args()
        if arguments.command in ("profiles-json", "doctor", "list", "status"):
            arguments.func(arguments)
            return 0
        secure_layout()
        with (STATE_DIR / "ai-operation.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if arguments.command not in ("recover", "resume", "keep-current", "backups"):
                if JOURNAL_PATH.exists() or REMOVE_PATH.exists():
                    raise SwitcherError("Recovery required")
                if SCAN_PATH.exists() and arguments.command not in ("switch", "finish-scan"):
                    raise SwitcherError("A scan is pending")
            arguments.func(arguments)
        return 0
    except DesktopBusy:
        return 3
    except subprocess.TimeoutExpired:
        return 4
    except (SwitcherError, sqlite3.Error, subprocess.SubprocessError, OSError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
