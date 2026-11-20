from __future__ import annotations

import subprocess
import sys

import pytest
from tz_ps_testing.paths import BACKEND

from tests.support.waits import TIMEOUT_SECONDS

_SCRIPT = BACKEND / "ci_scripts" / "release_plan.py"


def _plan(bump: str, prerelease: str, tags: list[str]) -> dict[str, str]:
    completed = subprocess.run(
        [sys.executable, str(_SCRIPT), "--bump", bump, "--prerelease", prerelease],
        input="".join(f"{tag}\n" for tag in tags),
        capture_output=True,
        text=True,
        check=True,
        timeout=TIMEOUT_SECONDS,
    )
    return dict(line.split("=", 1) for line in completed.stdout.splitlines())


def test_a_release_is_the_bumped_version_and_starts_its_notes_at_the_newest_release() -> None:
    # Arrange
    tags = ["v1.2.3", "v1.2.2", "v1.2.4-nightly.20261101", "v1.3.0-rc.1"]

    # Act
    plan = _plan("minor", "none", tags)

    # Assert
    assert plan == {
        "tag": "v1.3.0",
        "version": "1.3.0",
        "app_version": "1.3.0",
        "previous": "v1.2.3",
        "prune": "v1.3.0-rc.1",
    }


def test_a_release_prunes_every_pre_release_of_its_version_and_no_other() -> None:
    # Arrange
    tags = [
        "v1.2.3",
        "v1.3.0-beta.1",
        "v1.3.0-rc.1",
        "v1.3.0-rc.2",
        "v1.3.1-rc.1",
        "v1.2.4-nightly.20261101",
    ]

    # Act
    plan = _plan("minor", "none", tags)

    # Assert
    assert plan["prune"].split() == ["v1.3.0-beta.1", "v1.3.0-rc.1", "v1.3.0-rc.2"]


def test_the_first_release_has_no_previous_tag() -> None:
    assert _plan("patch", "none", [])["previous"] == ""


@pytest.mark.parametrize(
    ("prerelease", "tag", "version"),
    [("rc", "v1.3.0-rc.1", "1.3.0rc1"), ("beta", "v1.3.0-beta.1", "1.3.0b1")],
)
def test_the_first_pre_release_of_a_version_is_number_one_after_the_newest_release(
    prerelease: str, tag: str, version: str
) -> None:
    # Act
    plan = _plan("minor", prerelease, ["v1.2.3", "v1.2.4-nightly.20261101"])

    # Assert
    assert plan == {
        "tag": tag,
        "version": version,
        "app_version": tag.removeprefix("v"),
        "previous": "v1.2.3",
        "prune": "",
    }


def test_the_next_pre_release_counts_on_from_its_own_label_and_version() -> None:
    # Arrange
    tags = ["v1.2.3", "v1.3.0-rc.1", "v1.3.0-rc.2", "v1.3.0-rc.10", "v1.3.0-beta.4", "v1.4.0-rc.7"]

    # Act
    plan = _plan("minor", "rc", tags)

    # Assert
    assert (plan["tag"], plan["version"], plan["previous"]) == (
        "v1.3.0-rc.11",
        "1.3.0rc11",
        "v1.3.0-rc.10",
    )


def test_a_pre_release_before_the_first_release_starts_from_it() -> None:
    plan = _plan("major", "beta", ["v0.0.1-nightly.20261001"])

    assert (plan["tag"], plan["previous"]) == ("v0.1.0-beta.1", "")
