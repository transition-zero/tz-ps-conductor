from __future__ import annotations

import subprocess
import sys
from pathlib import Path

from tz_ps_testing.paths import BACKEND

from tests.support.waits import TIMEOUT_SECONDS

_SCRIPT = BACKEND / "ci_scripts" / "fixed_name_installers.py"
_INSTALLERS = ["pkg-{v}-win-x64.exe", "pkg-{v}-mac-arm64.dmg", "pkg-{v}-linux-x86_64.AppImage"]
_OTHERS = ["pkg-{v}-mac-arm64.zip", "pkg-{v}-win-x64.exe.blockmap", "latest.yml"]


def _run(tmp_path: Path, version: str, names: list[str]) -> subprocess.CompletedProcess[str]:
    desktop = tmp_path / "desktop"
    desktop.mkdir()
    for name in names:
        (desktop / name.format(v=version)).write_text(name, encoding="utf-8")
    return subprocess.run(
        [
            sys.executable,
            str(_SCRIPT),
            "--version",
            version,
            "--out",
            str(tmp_path / "fixed"),
            *sorted(str(path) for path in desktop.iterdir()),
        ],
        capture_output=True,
        text=True,
        check=False,
        timeout=TIMEOUT_SECONDS,
    )


def test_a_release_copies_each_installer_to_a_name_without_its_version(tmp_path: Path) -> None:
    # Act
    completed = _run(tmp_path, "1.2.3", _INSTALLERS + _OTHERS)

    # Assert
    assert completed.returncode == 0, completed.stderr
    fixed = tmp_path / "fixed"
    assert completed.stdout.splitlines() == [
        str(fixed / "pkg-win-x64.exe"),
        str(fixed / "pkg-mac-arm64.dmg"),
        str(fixed / "pkg-linux-x86_64.AppImage"),
    ]
    assert (fixed / "pkg-mac-arm64.dmg").read_text(encoding="utf-8") == "pkg-{v}-mac-arm64.dmg"
    assert sorted(path.name for path in fixed.iterdir()) == [
        "pkg-linux-x86_64.AppImage",
        "pkg-mac-arm64.dmg",
        "pkg-win-x64.exe",
    ]


def test_a_pre_release_gets_no_copies(tmp_path: Path) -> None:
    # Act
    completed = _run(tmp_path, "1.2.3-rc.1", _INSTALLERS + _OTHERS)

    # Assert
    assert completed.returncode == 0, completed.stderr
    assert completed.stdout == ""
    assert not (tmp_path / "fixed").exists()


def test_a_missing_installer_stops_the_release_before_anything_is_copied(tmp_path: Path) -> None:
    # Act
    completed = _run(tmp_path, "1.2.3", [_INSTALLERS[0], _INSTALLERS[2], *_OTHERS])

    # Assert
    assert completed.returncode != 0
    assert ".dmg" in completed.stderr
    assert not (tmp_path / "fixed").exists()


def test_a_release_copies_each_installers_sbom_to_its_fixed_name_too(tmp_path: Path) -> None:
    # Arrange
    sboms = [f"{name}.cdx.json" for name in _INSTALLERS]

    # Act
    completed = _run(tmp_path, "1.2.3", _INSTALLERS + sboms + _OTHERS)

    # Assert
    assert completed.returncode == 0, completed.stderr
    fixed = tmp_path / "fixed"
    assert str(fixed / "pkg-win-x64.exe.cdx.json") in completed.stdout.splitlines()
    assert (fixed / "pkg-mac-arm64.dmg.cdx.json").read_text(encoding="utf-8") == (
        "pkg-{v}-mac-arm64.dmg.cdx.json"
    )
    assert sorted(path.name for path in fixed.iterdir()) == [
        "pkg-linux-x86_64.AppImage",
        "pkg-linux-x86_64.AppImage.cdx.json",
        "pkg-mac-arm64.dmg",
        "pkg-mac-arm64.dmg.cdx.json",
        "pkg-win-x64.exe",
        "pkg-win-x64.exe.cdx.json",
    ]
