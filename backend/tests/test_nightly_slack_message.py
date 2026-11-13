from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from typing import Any

_SCRIPT = Path(__file__).parents[1] / "ci_scripts" / "nightly_slack_message.py"
_REPO = "https://github.com/acme/repo"
_WHEEL = f"{_REPO}/releases/download/v1-nightly.20261014/pkg.whl"


def _pull(title: str, number: int, user: str = "ada") -> str:
    return f"* {title} by @{user} in {_REPO}/pull/{number}"


def _release(*pulls: str, changelog: bool = True) -> dict[str, Any]:
    body = "## What's Changed\n" + "\n".join(pulls) + "\n\n\n"
    if changelog:
        body += f"**Full Changelog**: {_REPO}/compare/v1-nightly.20261013...v1-nightly.20261014"
    return {
        "body": body,
        "url": f"{_REPO}/releases/tag/v1-nightly.20261014",
        "tagName": "v1-nightly.20261014",
        "assets": [
            {"name": "pkg.tar.gz", "url": f"{_REPO}/sdist"},
            {"name": "pkg.whl", "url": _WHEEL},
        ],
    }


def _message(release: dict[str, Any]) -> str:
    completed = subprocess.run(
        [sys.executable, str(_SCRIPT)],
        input=json.dumps(release),
        capture_output=True,
        text=True,
        check=True,
    )
    text: str = json.loads(completed.stdout)["text"]
    return text


def test_a_nightly_reads_as_a_linked_header_pull_bullets_changelog_and_install_hint() -> None:
    release = _release(_pull("Add a thing", 7), _pull("Fix it", 9, user="dependabot[bot]"))

    text = _message(release)

    assert text.splitlines() == [
        f"*Nightly <{_REPO}/releases/tag/v1-nightly.20261014|v1-nightly.20261014>*",
        f"• <{_REPO}/pull/7|#7> Add a thing — ada",
        f"• <{_REPO}/pull/9|#9> Fix it — dependabot[bot]",
        f"<{_REPO}/compare/v1-nightly.20261013...v1-nightly.20261014|Full changelog>",
        f"Install: `uv tool install {_WHEEL}`",
    ]


def test_a_title_cannot_inject_a_slack_link_or_break_the_json() -> None:
    text = _message(_release(_pull('Use "<!channel>" & more', 7)))

    expected = f'• <{_REPO}/pull/7|#7> Use "&lt;!channel&gt;" &amp; more — ada'
    assert expected in text.splitlines()


def test_more_than_forty_pull_requests_are_cut_with_a_count_of_the_rest() -> None:
    text = _message(_release(*(_pull(f"Change {n}", n) for n in range(1, 46))))

    bullets = [line for line in text.splitlines() if line.startswith("•")]
    assert len(bullets) == 40
    assert "…and 5 more" in text.splitlines()


def test_a_nightly_without_pull_requests_or_changelog_says_so() -> None:
    text = _message(_release(changelog=False))

    assert "No pull requests since the previous nightly." in text.splitlines()
    assert "Full changelog" not in text


def test_a_download_section_above_the_notes_does_not_change_the_message() -> None:
    release = _release(_pull("Add a thing", 7))
    plain = _message(release)
    section = f"## Download\n\n- [Windows]({_REPO}/releases/download/v1/pkg.exe)\n\n"

    text = _message({**release, "body": section + release["body"]})

    assert text == plain


def test_each_installer_in_the_assets_is_linked_before_the_install_hint() -> None:
    release = _release(_pull("Add a thing", 7))
    release["assets"] += [
        {"name": "app-win-x64.exe.blockmap", "url": f"{_REPO}/blockmap"},
        {"name": "app-linux-x86_64.AppImage", "url": f"{_REPO}/appimage"},
        {"name": "app-win-x64.exe", "url": f"{_REPO}/exe"},
        {"name": "app-mac-arm64.dmg", "url": f"{_REPO}/dmg"},
    ]

    lines = _message(release).splitlines()

    download = (
        f"Download: <{_REPO}/exe|Windows> · <{_REPO}/dmg|macOS (Apple silicon)>"
        f" · <{_REPO}/appimage|Linux>"
    )
    assert lines[-2:] == [download, f"Install: `uv tool install {_WHEEL}`"]
