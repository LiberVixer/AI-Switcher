"""Inject failures without using a desktop, network, or system keyring."""
import argparse
import importlib.util
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import unittest
from unittest.mock import patch

source = Path(__file__).resolve().parents[1] / "src-tauri/resources/ag-account.py"


class HelperTests(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        spec = importlib.util.spec_from_file_location("ag", source)
        self.ag = ag = importlib.util.module_from_spec(spec)
        with patch.dict(os.environ, HOME=home.name):
            spec.loader.exec_module(ag)
        ag.secure_layout()
        self.keys = {}
        ag.keyring_lookup = lambda app, attr, name: self.keys.get(name)
        ag.keyring_clear = lambda app, attr, name: self.keys.pop(name, None)
        ag.require_stopped = lambda: None
        ag.capture_live = lambda **kwargs: ag.logged_out_envelope()
        ag.apply_envelope = lambda *a, **kw: self.fail("unexpected rollback")
        ag.secret_tool = lambda *a, **kw: self.fail("unexpected real keyring call")

    def test_completed_journal_cleanup_retries_without_rollback(self):
        ag = self.ag
        self.keys["x"] = b"fixture"
        ag.journal_create("x", ag.BACKUP_DIR / "test", ag.logged_out_envelope())
        with patch.object(ag, "forget_file", side_effect=OSError("interrupted")):
            with self.assertRaises(OSError):
                ag.journal_clear("x")
        self.assertNotIn("x", self.keys)
        self.assertTrue(ag.load_json(ag.JOURNAL_PATH)["completed"])
        ag.cmd_resume(argparse.Namespace(command="resume"))
        self.assertFalse(ag.JOURNAL_PATH.exists())

    def test_unrelated_login_blocks_automatic_rollback(self):
        ag = self.ag
        original = ag.logged_out_envelope()
        self.keys["x"] = ag.envelope_bytes(original)
        ag.journal_create("x", ag.BACKUP_DIR / "test", original)
        ag.capture_live = lambda **kw: dict(original, official_keyring=ag.keyring_entry(b"different"))
        with self.assertRaises(ag.SwitcherError):
            ag.cmd_resume(argparse.Namespace(command="resume"))
        self.assertTrue(ag.JOURNAL_PATH.exists())

    def test_pending_remove_after_metadata_failure(self):
        ag = self.ag
        self.keys["test"] = ag.envelope_bytes(ag.logged_out_envelope())
        ag.atomic_json_write(ag.METADATA_PATH, {"schema": 1, "profiles": {"test": {"captured_at": "fixture"}}})
        write = ag.atomic_json_write

        def fail(path, data):
            if path == ag.METADATA_PATH:
                raise OSError("disk full")
            write(path, data)

        with patch.object(ag, "atomic_json_write", fail):
            with self.assertRaises(OSError):
                ag.cmd_remove(argparse.Namespace(profile="test"))
        self.assertTrue(ag.REMOVE_PATH.exists())
        self.assertNotIn("test", self.keys)
        ag.finish_remove()
        self.assertEqual(ag.load_metadata()["profiles"], {})
        self.assertFalse(ag.REMOVE_PATH.exists())

    def test_removal_does_not_require_a_parseable_profile(self):
        ag = self.ag
        self.keys["broken"] = b"unreadable"
        ag.atomic_json_write(ag.METADATA_PATH, {"schema": 1, "profiles": {"broken": {"captured_at": "fixture"}}})
        ag.cmd_remove(argparse.Namespace(profile="broken"))
        self.assertNotIn("broken", self.keys)
        self.assertFalse(ag.REMOVE_PATH.exists())

    def test_interrupted_write_rolls_back_once(self):
        ag = self.ag
        original = ag.logged_out_envelope()
        self.keys["x"] = ag.envelope_bytes(original)
        target = dict(original, official_keyring=ag.keyring_entry(b"new"))
        ag.journal_create("x", ag.BACKUP_DIR / "test", target)
        ag.capture_live = lambda **kw: target
        restored = []
        ag.apply_envelope = lambda data, **kw: restored.append(data)
        for _ in range(2):
            ag.cmd_resume(argparse.Namespace(command="resume"))
        self.assertEqual(restored, [original])
        self.assertFalse(ag.JOURNAL_PATH.exists())

    def test_busy_desktop_is_never_killed(self):
        ag = self.ag
        ag.matching_processes = lambda: [(1, ["fake"])]
        ag.wait_until_stopped = lambda seconds: False
        signals = []
        ag.signal_processes = lambda _, sig: signals.append(sig)
        with self.assertRaises(ag.DesktopBusy):
            ag.stop_app()
        self.assertEqual(signals, [signal.SIGTERM])

    def test_keyring_wait_bounded(self):
        spec = importlib.util.spec_from_file_location("ag", source)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with patch.object(subprocess, "run", side_effect=subprocess.TimeoutExpired("stub", 8)) as run:
            with self.assertRaises(subprocess.TimeoutExpired):
                module.secret_tool(["lookup"])
        self.assertEqual(run.call_args.kwargs["timeout"], 8)

    def test_cleanup_protects_shared_and_pending_backups(self):
        ag = self.ag
        ag.AI_BACKUPS.mkdir()
        shared = ag.BACKUP_DIR / "state-before-20260101-000000-000000.vscdb"
        shared.touch()
        for i in range(6):
            copy = ag.AI_BACKUPS / f"state-before-20260101-000000-{i:06}.vscdb"
            copy.touch()
            os.utime(copy, (1, 1))
        self.assertEqual(ag.prune_backups(30, False), 3)
        self.assertEqual(ag.prune_backups(0, True), 0)
        for pending in (ag.SCAN_PATH, ag.JOURNAL_PATH, ag.REMOVE_PATH):
            pending.touch()
            self.assertEqual(ag.prune_backups(30, True), 0)
            pending.unlink()
        self.assertEqual(ag.prune_backups(30, True), 3)
        self.assertEqual(len(list(ag.AI_BACKUPS.iterdir())), 3)
        self.assertTrue(shared.exists())


if __name__ == "__main__":
    unittest.main()
