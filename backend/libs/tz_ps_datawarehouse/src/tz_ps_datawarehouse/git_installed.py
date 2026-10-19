from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

_MAC_STUB_GIT = Path("/usr/bin/git")


def is_git_installed(git: str = "git") -> bool:
    """Whether `git` names a git that runs, decided without running it. On macOS
    `/usr/bin/git` is a stub until the Command Line Tools are installed, and running it
    then asks the user to install them, so `xcode-select -p` is asked instead."""
    found = shutil.which(git)
    if found is None:
        return False
    if sys.platform == "darwin" and Path(found).resolve() == _MAC_STUB_GIT:
        return _has_developer_directory()
    return True


def _has_developer_directory() -> bool:
    xcode_select = shutil.which("xcode-select")
    if xcode_select is None:
        return False
    try:
        result = subprocess.run([xcode_select, "-p"], capture_output=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return False
    developer_directory = result.stdout.decode("utf-8", errors="replace").strip()
    return result.returncode == 0 and Path(developer_directory).is_dir()
