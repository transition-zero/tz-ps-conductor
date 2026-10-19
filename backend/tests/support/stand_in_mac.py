from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

import pytest

MAC_STUB_GIT = "/usr/bin/git"


def pretend_to_be_a_mac(
    monkeypatch: pytest.MonkeyPatch, directory: Path, *, git: str, has_command_line_tools: bool
) -> Path:
    """`git` resolves to `git`, and an `xcode-select` first on PATH answers `-p` as a Mac
    with or without the Command Line Tools does. Returns the log of its calls."""
    if os.name == "nt":
        pytest.skip("the stand-in xcode-select is a shell script")
    bin_directory = directory / "stand-in-bin"
    bin_directory.mkdir()
    log = directory / "xcode-select.log"
    answer = f'echo "{directory}"; exit 0' if has_command_line_tools else "exit 2"
    xcode_select = bin_directory / "xcode-select"
    xcode_select.write_text(f'#!/bin/sh\nprintf "%s\\n" "$*" >> "{log}"\n{answer}\n')
    xcode_select.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_directory}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setattr(sys, "platform", "darwin")
    which = shutil.which
    monkeypatch.setattr(
        shutil,
        "which",
        lambda name, *args, **kwargs: git if name == "git" else which(name, *args, **kwargs),
    )
    return log
