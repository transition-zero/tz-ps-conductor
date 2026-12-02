from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).parents[1] / "ci_scripts" / "next_version.py"


def _next_version(bump: str, tags: list[str]) -> str:
    completed = subprocess.run(
        [sys.executable, str(_SCRIPT), "--bump", bump],
        input="".join(f"{tag}\n" for tag in tags),
        capture_output=True,
        text=True,
        check=True,
    )
    return completed.stdout.strip()


@pytest.mark.parametrize(
    ("bump", "expected"), [("major", "1.0.0"), ("minor", "0.1.0"), ("patch", "0.0.1")]
)
def test_the_first_release_bumps_0_0_0(bump: str, expected: str) -> None:
    assert _next_version(bump, []) == expected


@pytest.mark.parametrize(
    ("bump", "expected"), [("major", "2.0.0"), ("minor", "1.3.0"), ("patch", "1.2.4")]
)
def test_each_bump_moves_on_from_the_newest_release_tag(bump: str, expected: str) -> None:
    assert _next_version(bump, ["v1.0.0", "v1.2.3", "v1.1.9"]) == expected


def test_the_newest_tag_is_chosen_by_number_not_by_text() -> None:
    assert _next_version("patch", ["v1.10.0", "v1.9.0"]) == "1.10.1"


def test_a_nightly_tag_is_not_a_release() -> None:
    tags = ["v0.1.0", "v0.1.0-nightly.20261001", "v9.0.0-nightly.20261002"]

    assert _next_version("patch", tags) == "0.1.1"


def test_nightly_tags_alone_still_give_the_first_release() -> None:
    assert _next_version("major", ["v0.1.0-nightly.20261001"]) == "1.0.0"


def test_a_tag_that_is_not_a_version_is_ignored() -> None:
    assert _next_version("patch", ["v1.2.3", "vnext", "v2", "1.5.0"]) == "1.2.4"


def test_no_bump_answers_the_newest_release_itself() -> None:
    assert _next_version("none", ["v1.0.0", "v1.10.2", "v1.9.0"]) == "1.10.2"


def test_no_bump_answers_0_0_0_before_the_first_release() -> None:
    assert _next_version("none", ["v0.0.0-nightly.20261001", "vnext"]) == "0.0.0"
