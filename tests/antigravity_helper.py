import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time

# Use a private SQLite database, disposable process and simulated keyring.
helper = Path(__file__).resolve().parents[1] / "src-tauri/resources/ag-account.py"
with tempfile.TemporaryDirectory(prefix="ag-profile-integration-") as directory:
    home = Path(directory)
    seed = home / "fake-keyring.json"
    seed.write_text("{}")
    log = home / "desktop-pids"
    app = home / "antigravity"
    source = home / "desktop.c"
    source.write_text(r'''
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
int main(void) {
    FILE *log = fopen(getenv("TEST_APP_LOG"), "a");
    if (!log) return 1;
    fprintf(log, "%d\n", getpid());
    fclose(log);
    for (;;) pause();
}
''')
    subprocess.run(["cc", "-o", str(app), str(source)], check=True)
    secret_tool = home / "secret-tool"
    secret_tool.write_text(r'''#!/usr/bin/python3
import json, os, sys
from pathlib import Path
path = Path(os.environ["TEST_KEYS"])
data = json.loads(path.read_text())
action, *args = sys.argv[1:]
if action == "store":
    args = args[1:]
key = "|".join(args)
if action == "lookup":
    if key not in data:
        sys.exit(1)
    print(data[key])
elif action == "clear":
    if key not in data:
        sys.exit(1)
    del data[key]
elif action == "store":
    fail_once = path.with_suffix(".fail")
    if fail_once.is_file() and key == "service|gemini|username|antigravity":
        fail_once.unlink()
        sys.exit(1)
    data[key] = sys.stdin.read()
path.write_text(json.dumps(data))
''')
    secret_tool.chmod(0o700)
    db = home / "state.vscdb"
    with sqlite3.connect(db) as connection:
        connection.execute("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB)")
        connection.execute("INSERT INTO ItemTable VALUES ('unrelated', 'kept')")
    env = dict(os.environ, HOME=str(home), AG_SWITCHER_APP=str(app), AG_SWITCHER_DB=str(db),
               TEST_KEYS=str(seed), TEST_APP_LOG=str(log), PATH=str(home) + os.pathsep + os.environ["PATH"])
    def invoke(*args, success=True):
        result = subprocess.run([sys.executable, str(helper), *args], env=env, text=True, capture_output=True, timeout=30)
        assert (result.returncode == 0) == success, result.stderr
        return result.stdout
    def profiles():
        return json.loads(invoke("profiles-json"))
    def sign_in(marker):
        data = json.loads(seed.read_text())
        data["service|gemini|username|antigravity"] = json.dumps({
            "auth_method": "oauth-v2", "token": {"refresh_token": f"test-only-{marker}"},
        })
        seed.write_text(json.dumps(data))
    def desktop_count():
        return len(log.read_text().splitlines()) if log.exists() else 0
    def await_launch(count):
        for _ in range(50):
            if desktop_count() == count:
                return
            time.sleep(.05)
        raise AssertionError(f"Expected {count} launches, got {desktop_count()}")
    try:
        assert profiles()["active"] == []
        invoke("prepare-login")
        await_launch(1)
        sign_in("first")
        invoke("capture", "first", "--close", "--launch")
        await_launch(2)
        assert profiles()["active"] == ["first"]
        invoke("prepare-login")
        await_launch(3)
        assert profiles()["names"] == ["first"] and not profiles()["signed_in"]
        sign_in("second")
        invoke("prepare-login", success=False)
        assert profiles()["signed_in"] and profiles()["active"] == []
        invoke("switch", "first", "--close", "--launch", "--require-saved", success=False)
        await_launch(4)
        assert profiles()["signed_in"] and profiles()["active"] == []
        invoke("capture", "second", "--close", "--launch")
        await_launch(5)
        assert profiles()["active"] == ["second"]

        # The standalone switcher used schema 1 before the unified session
        # fields were added. Keep this profile in its original format.
        keys = json.loads(seed.read_text())
        legacy_key = "application|antigravity-account-switcher|profile|first"
        legacy = json.loads(keys[legacy_key])
        del legacy["unified_keyring"]
        del legacy["unified_session"]
        keys[legacy_key] = json.dumps(legacy)
        seed.write_text(json.dumps(keys))

        invoke("switch", "first", "--close", "--launch", "--require-saved", "--graceful-only", "--from-profile", "second")
        await_launch(6)
        assert profiles()["active"] == ["first"]
        seed.with_suffix(".fail").touch()
        invoke("switch", "second", "--close", "--launch", "--require-saved", success=False)
        await_launch(7)
        assert profiles()["active"] == ["first"] and not profiles()["recovery_pending"]
        meta = home / ".local/share/antigravity-account-switcher/profiles.json"
        previous = meta.read_bytes()
        invoke("switch", "second", "--close", "--launch", "--graceful-only", "--require-saved", "--from-profile", "first", "--keep-last-used")
        await_launch(8)
        invoke("switch", "first", "--close", "--launch", "--graceful-only", "--require-saved", "--from-profile", "second", "--keep-last-used")
        await_launch(9)
        assert meta.read_bytes() == previous and profiles()["active"] == ["first"]
        assert json.loads(invoke("begin-scan", "first")) == {"reopen_desktop": True}
        invoke("switch", "second", "--require-saved", "--from-profile", "first", "--keep-last-used")
        assert profiles()["active"] == ["second"]
        assert desktop_count() == 9
        invoke("switch", "first", "--require-saved", "--from-profile", "second", "--keep-last-used")
        assert profiles()["active"] == ["first"]
        assert desktop_count() == 9
        invoke("finish-scan", "first")
        await_launch(10)
        assert meta.read_bytes() == previous
        assert json.loads(invoke("begin-scan", "first")) == {"reopen_desktop": True}
        invoke("begin-scan", "first", success=False)
        invoke("switch", "second", "--require-saved", "--from-profile", "first", "--keep-last-used")
        invoke("resume")
        await_launch(11)
        assert not profiles()["scan_pending"] and profiles()["active"] == ["first"]
        invoke("resume")
        assert desktop_count() == 11

        # Simulate another sign-in between steps. Never undo that login.
        invoke("begin-scan", "first")
        invoke("switch", "second", "--require-saved", "--from-profile", "first", "--keep-last-used")
        sign_in("external")
        invoke("resume", success=False)
        assert profiles()["active"] == [] and profiles()["scan_pending"]
        invoke("keep-current")
        assert profiles()["active"] == [] and not profiles()["scan_pending"]
        sign_in("second")
        assert profiles()["active"] == ["second"] and not profiles()["scan_pending"]
        assert json.loads(invoke("begin-scan", "second")) == {"reopen_desktop": False}
        invoke("switch", "first", "--require-saved", "--from-profile", "second", "--keep-last-used")
        invoke("finish-scan", "second")
        assert desktop_count() == 11 and profiles()["active"] == ["second"]

        # Seven profiles. Simulate process death at every possible destination.
        for n in range(3, 8):
            sign_in(str(n))
            invoke("capture", str(n))
        assert len(profiles()["names"]) == 7
        for target in profiles()["names"]:
            if target == "7":
                continue
            invoke("begin-scan", "7")
            invoke("switch", target, "--require-saved", "--from-profile", "7", "--keep-last-used")
            invoke("resume")
            assert profiles()["active"] == ["7"] and not profiles()["scan_pending"]
        print("PASS scan recovery, external login, closed desktop, seven profiles")
        invoke("remove", "first")
        assert "first" not in profiles()["names"]
        with sqlite3.connect(db) as connection:
            assert connection.execute("SELECT value FROM ItemTable WHERE key='unrelated'").fetchone() == ("kept",)
        print("PASS one graceful close, profile changes without starting desktop, and reopen only after restoring the original")
        print("PASS first login, adding and saving two profiles, restart, unsaved session protection, verified switch and failure rollback")
    finally:
        if log.exists():
            for pid in log.read_text().splitlines():
                try:
                    if Path(f"/proc/{pid}/exe").resolve() == app:
                        os.kill(int(pid), signal.SIGTERM)
                except ProcessLookupError:
                    pass
