from __future__ import annotations

import json
import subprocess
import sys
from typing import Any

from tz_ps_testing.paths import BACKEND

from tests.support.waits import TIMEOUT_SECONDS

_SCRIPT = BACKEND / "ci_scripts" / "release_downloads_slack_message.py"
_REPO = "acme/repo"


def _release(
    tag: str, published: str | None = "2026-12-01T00:00:00Z", *, draft: bool = False, **counts: int
) -> dict[str, Any]:
    names = {
        "exe": "app-1.0.0-win-x64.exe",
        "exe_map": "app-1.0.0-win-x64.exe.blockmap",
        "fixed_exe": "app-win-x64.exe",
        "dmg": "app-1.0.0-mac-arm64.dmg",
        "dmg_map": "app-1.0.0-mac-arm64.dmg.blockmap",
        "zip": "app-1.0.0-mac-arm64.zip",
        "zip_map": "app-1.0.0-mac-arm64.zip.blockmap",
        "appimage": "app-1.0.0-linux-x86_64.AppImage",
        "sbom": "app-1.0.0-win-x64.exe.cdx.json",
        "feed": "latest.yml",
        "wheel": "app-1.0.0-py3-none-any.whl",
        "sdist": "app-1.0.0.tar.gz",
    }
    return {
        "tag_name": tag,
        "draft": draft,
        "published_at": published,
        "assets": [{"name": names[key], "download_count": n} for key, n in counts.items()],
    }


def _raw_table(*pages: list[dict[str, Any]]) -> list[str]:
    completed = subprocess.run(
        [sys.executable, str(_SCRIPT), "--repo", _REPO],
        input=json.dumps(list(pages)),
        capture_output=True,
        text=True,
        check=True,
        timeout=TIMEOUT_SECONDS,
    )
    lines: list[str] = json.loads(completed.stdout)["text"].splitlines()
    return lines[2 : lines.index("```", 2)]


def _table(*pages: list[dict[str, Any]]) -> list[str]:
    return [" ".join(line.split()) for line in _raw_table(*pages)]


def test_the_header_names_and_aligns_each_column_of_a_row() -> None:
    # Arrange
    release = _release("v1.0.0", exe=1, dmg=2, appimage=3)

    # Act
    table = _raw_table([release])

    # Assert
    assert table[:2] == [
        "Release   Total   Down     Up  Windows d/u    macOS d/u    Linux d/u",
        "v1.0.0        6      6      0          1/0          2/0          3/0",
    ]


def test_a_release_counts_its_installers_down_and_its_blockmaps_up_by_os() -> None:
    # Arrange
    release = _release("v1.0.0", exe=3, fixed_exe=4, exe_map=5, dmg=6, zip=7, zip_map=8, appimage=9)

    # Act
    table = _table([release])

    # Assert
    assert table[1] == "v1.0.0 35 22 13 7/5 6/8 9/0"


def test_update_zips_dmg_blockmaps_sboms_feeds_and_python_packages_are_not_counted() -> None:
    # Arrange
    release = _release("v1.0.0", exe=1, zip=30, dmg_map=40, sbom=50, feed=60, wheel=70, sdist=80)

    # Act
    table = _table([release])

    # Assert
    assert table[1] == "v1.0.0 1 1 0 1/0 0/0 0/0"


def test_every_nightly_is_summed_in_one_row_below_the_named_releases() -> None:
    # Arrange
    pages = [
        [
            _release("v1.1.0-nightly.20261217", exe=1),
            _release("v1.1.0-rc.1", "2026-12-15T00:00:00Z", exe=2),
        ],
        [
            _release("v1.1.0-nightly.20261216", exe_map=3),
            _release("v1.0.0", "2026-12-10T00:00:00Z", exe=4),
        ],
    ]

    # Act
    table = _table(*pages)

    # Assert
    assert [line.split()[0] for line in table[1:-2]] == ["v1.1.0-rc.1", "v1.0.0", "Nightlies"]
    assert table[3] == "Nightlies (2) 4 1 3 1/3 0/0 0/0"
    assert table[-1] == "All 10 7 3 7/3 0/0 0/0"


def test_only_the_newest_published_releases_are_listed_but_all_of_them_are_summed() -> None:
    # Arrange
    releases = [_release(f"v1.0.{n}", f"2026-12-{n:02}T00:00:00Z", exe=1) for n in range(2, 13)]
    releases.append(_release("v1.0.1", "2026-12-31T00:00:00Z", exe=1))

    # Act
    table = _table(releases)

    # Assert
    listed = [line.split()[0] for line in table[1:-2]]
    assert listed == ["v1.0.1", *(f"v1.0.{n}" for n in range(12, 3, -1))]
    assert table[-1] == "All 12 12 0 12/0 0/0 0/0"


def test_drafts_and_tags_without_a_v_prefix_are_left_out() -> None:
    # Arrange
    releases = [
        _release("appimage-sources-1", appimage=5),
        _release("1.2.0", appimage=6),
        _release("v1.1.0", None, draft=True, appimage=7),
        _release("v1.0.0", appimage=1),
    ]

    # Act
    table = _table(releases)

    # Assert
    assert [line.split()[0] for line in table[1:-2]] == ["v1.0.0"]
    assert table[-1] == "All 1 1 0 0/0 0/0 1/0"
