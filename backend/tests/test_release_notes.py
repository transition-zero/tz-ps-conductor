from __future__ import annotations

import subprocess
import sys
from pathlib import Path

from tz_ps_testing.paths import BACKEND

_SCRIPT = BACKEND / "ci_scripts" / "release_notes.py"
_REPO = "acme/repo"
_TAG = "v1.2.3"
_DOWNLOAD = f"https://github.com/{_REPO}/releases/download/{_TAG}"
_GENERATED = "## What's Changed\n* Add a thing by @ada in https://github.com/acme/repo/pull/7\n"
_WHEEL = "pkg-1.2.3-py3-none-any.whl"
_FEEDS = ["latest.yml", "pkg-1.2.3-win-x64.exe.blockmap"]
_EXE = "pkg-1.2.3-win-x64.exe"
_DMG = "pkg-1.2.3-mac-arm64.dmg"
_APPIMAGE = "pkg-1.2.3-linux-x86_64.AppImage"


def _notes(tmp_path: Path, *files: str) -> str:
    generated = tmp_path / "generated.md"
    generated.write_text(_GENERATED, encoding="utf-8")
    completed = subprocess.run(
        [
            sys.executable,
            str(_SCRIPT),
            "--repo",
            _REPO,
            "--tag",
            _TAG,
            "--notes",
            str(generated),
            *(f"desktop/{name}" for name in files),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return completed.stdout


def test_each_installer_is_linked_above_the_generated_notes(tmp_path: Path) -> None:
    # Arrange
    files = [_FEEDS[0], _WHEEL, _APPIMAGE, _FEEDS[1], _DMG, _EXE]

    # Act
    notes = _notes(tmp_path, *files)

    # Assert
    assert notes == (
        "## Download\n"
        "\n"
        f"- [Windows]({_DOWNLOAD}/{_EXE})\n"
        f"- [macOS (Apple silicon)]({_DOWNLOAD}/{_DMG})\n"
        f"- [Linux]({_DOWNLOAD}/{_APPIMAGE})\n"
        "\n" + _GENERATED
    )


def test_a_platform_without_an_installer_gets_no_line(tmp_path: Path) -> None:
    # Act
    notes = _notes(tmp_path, _EXE, _APPIMAGE, *_FEEDS)

    # Assert
    assert "[macOS" not in notes
    assert f"[Windows]({_DOWNLOAD}/{_EXE})" in notes
    assert f"[Linux]({_DOWNLOAD}/{_APPIMAGE})" in notes


def test_without_an_installer_the_notes_are_the_generated_ones(tmp_path: Path) -> None:
    # Act
    notes = _notes(tmp_path, _WHEEL, *_FEEDS)

    # Assert
    assert notes == _GENERATED
