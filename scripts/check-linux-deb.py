#!/usr/bin/env python3
"""Reject private build paths and account files before distributing a Linux package."""
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

HOME_PATH = re.compile(rb"/(?:home|Users)/[A-Za-z0-9._-]+/")
PRIVATE_FILES = {
    "accounts.json", "auth.json", "claude_accounts.json", "profiles.json",
    "antigravity-profile-usage.json", ".credentials.json", "cookies",
}
CREDENTIAL = re.compile(
    rb"(?:gh[pousr]_[A-Za-z0-9]{32,}|github_pat_[A-Za-z0-9_]{40,}|"
    rb"sk-(?:proj-)?[A-Za-z0-9_-]{35,}|ya29\.[A-Za-z0-9_-]{40,}|"
    rb"eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{28,}\.[A-Za-z0-9_-]{28,})"
)


def main(package: Path) -> int:
    private_roots = [os.fsencode(p) + b"/" for p in (Path.home(), Path.cwd()) if p != Path("/")]
    findings = 0
    with tempfile.TemporaryDirectory(prefix="ai-switcher-package-check-") as directory:
        root = Path(directory)
        subprocess.run(["dpkg-deb", "--raw-extract", str(package), directory], check=True)
        for file in root.rglob("*"):
            if file.is_symlink() or not file.is_file():
                continue
            data = file.read_bytes()
            if (
                HOME_PATH.search(data)
                or any(prefix in data for prefix in private_roots)
                or file.name.lower() in PRIVATE_FILES
                or file.suffix.lower() in {".vscdb", ".bak", ".sqlite", ".sqlite3", ".key"}
                or CREDENTIAL.search(data)
            ):
                findings += 1
    if findings:
        print(f"Package privacy check failed in {findings} files.", file=sys.stderr)
        return 1
    print("Package privacy check passed.")
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: check-linux-deb.py PACKAGE.deb")
    sys.exit(main(Path(sys.argv[1])))
