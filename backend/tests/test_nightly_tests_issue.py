from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).parents[1] / "ci_scripts" / "nightly_tests_issue.py"
_SHA = "a" * 40
_URL = "https://github.com/owner/repo/actions/runs/1"
_GREEN = {"Linux": "success", "Windows": "success", "macOS": "success"}


def _plan(
    tmp_path: Path,
    *,
    open_issues: list[dict[str, object]],
    legs: dict[str, str] | None = None,
    mac: str = "online",
    kind: str = "nightly",
    legs_the_release_does_not_wait_on: tuple[str, ...] = (),
) -> dict[str, str]:
    tmp_path.mkdir(parents=True, exist_ok=True)
    issues = tmp_path / "issues.json"
    issues.write_text(json.dumps(open_issues), encoding="utf-8")
    plan = tmp_path / "plan"
    completed = subprocess.run(
        [sys.executable, str(_SCRIPT), str(issues), str(plan)]
        + ["--sha", _SHA, "--run-url", _URL, "--mac", mac, "--kind", kind]
        + [f"--leg={name}={result}" for name, result in (legs or _GREEN).items()]
        + [
            f"--leg-the-release-does-not-wait-on={name}"
            for name in legs_the_release_does_not_wait_on
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    return {path.name: path.read_text(encoding="utf-8") for path in plan.iterdir()}


def _tracking_body(tmp_path: Path) -> str:
    return _plan(tmp_path / "first", open_issues=[], legs=_GREEN | {"Windows": "failure"})[
        "body.md"
    ]


def test_a_green_night_with_no_issue_changes_nothing(tmp_path: Path) -> None:
    # Act
    plan = _plan(tmp_path, open_issues=[])

    # Assert
    assert plan == {"action": "none"}


def test_a_green_night_closes_the_tracking_issue(tmp_path: Path) -> None:
    # Arrange
    tracked = {"number": 7, "body": _tracking_body(tmp_path)}

    # Act
    plan = _plan(tmp_path, open_issues=[tracked])

    # Assert
    assert plan["action"] == "close"
    assert plan["number"] == "7"
    assert _SHA in plan["comment.md"]
    assert _URL in plan["comment.md"]


def test_a_failing_leg_opens_an_issue_naming_it(tmp_path: Path) -> None:
    # Act
    plan = _plan(tmp_path, open_issues=[], legs=_GREEN | {"Windows": "failure"})

    # Assert
    assert plan["action"] == "create"
    assert "| Windows | failed |" in plan["body.md"]
    assert "| Linux | passed |" in plan["body.md"]
    assert _URL in plan["body.md"]
    assert "no nightly was released" in plan["body.md"]


def test_a_failing_frontend_suite_is_reported_as_a_failing_leg_of_the_nightlys_tests(
    tmp_path: Path,
) -> None:
    # Act
    plan = _plan(tmp_path, open_issues=[], legs=_GREEN | {"End-to-end": "failure"})

    # Assert
    assert plan["body.md"].startswith(f"The nightly tests of {_SHA} did not pass")
    assert "| Leg | Result |" in plan["body.md"]
    assert "| End-to-end | failed |" in plan["body.md"]
    assert "backend" not in plan["body.md"]


def test_a_night_whose_release_went_out_anyway_does_not_say_it_was_held_back(
    tmp_path: Path,
) -> None:
    """The nightly does not wait on every leg, and a reader told that no nightly exists
    looks for a release blocker that is not there. The sentence says nothing about whether
    a nightly was published, which this script is never told."""
    # Act
    plan = _plan(
        tmp_path,
        open_issues=[],
        legs=_GREEN | {"The last release's data": "failure"},
        legs_the_release_does_not_wait_on=("The last release's data",),
    )

    # Assert
    assert plan["action"] == "create"
    assert "| The last release's data | failed |" in plan["body.md"]
    assert "only a leg the release does not wait on failed" in plan["body.md"]
    assert "released" not in plan["body.md"]


def test_a_night_that_failed_a_leg_the_release_waits_on_says_it_was_held_back(
    tmp_path: Path,
) -> None:
    # Act
    plan = _plan(
        tmp_path,
        open_issues=[],
        legs=_GREEN | {"Windows": "failure", "The last release's data": "failure"},
        legs_the_release_does_not_wait_on=("The last release's data",),
    )

    # Assert
    assert "no nightly was released" in plan["body.md"]


@pytest.mark.parametrize("result", ["failure", "cancelled", "skipped"])
def test_any_leg_that_did_not_pass_counts_as_a_failure(tmp_path: Path, result: str) -> None:
    # Act
    plan = _plan(tmp_path, open_issues=[], legs=_GREEN | {"Linux": result})

    # Assert
    assert plan["action"] == "create"


def test_an_offline_mac_opens_an_issue_that_says_so(tmp_path: Path) -> None:
    # Act
    plan = _plan(tmp_path, open_issues=[], legs=_GREEN | {"macOS": "skipped"}, mac="offline")

    # Assert
    assert plan["action"] == "create"
    assert "| macOS | not run: the self-hosted Mac was offline |" in plan["body.md"]


def test_an_unchecked_mac_opens_an_issue_that_says_so(tmp_path: Path) -> None:
    # Act
    plan = _plan(tmp_path, open_issues=[], legs=_GREEN | {"macOS": "skipped"}, mac="unchecked")

    # Assert
    assert plan["action"] == "create"
    assert "could not be checked" in plan["body.md"]


def test_an_online_mac_whose_leg_passed_is_not_reported_offline(tmp_path: Path) -> None:
    # Act
    plan = _plan(tmp_path, open_issues=[], legs=_GREEN | {"Linux": "failure"})

    # Assert
    assert "| macOS | passed |" in plan["body.md"]


def test_each_further_failing_night_updates_the_issue_and_comments_on_it(tmp_path: Path) -> None:
    # Arrange
    tracked = {"number": 7, "body": _tracking_body(tmp_path)}

    # Act
    plan = _plan(tmp_path, open_issues=[tracked], legs=_GREEN | {"Windows": "failure"})

    # Assert
    assert plan["action"] == "edit"
    assert plan["number"] == "7"
    assert "| Windows | failed |" in plan["body.md"]
    assert "Windows" in plan["comment.md"]
    assert _URL in plan["comment.md"]


def test_an_issue_without_the_marker_is_never_edited_or_closed(tmp_path: Path) -> None:
    # Arrange
    persons = {"number": 3, "body": "The Windows leg looks slow."}

    # Act
    failing = _plan(tmp_path / "failing", open_issues=[persons], legs=_GREEN | {"Linux": "failure"})
    green = _plan(tmp_path / "green", open_issues=[persons])

    # Assert
    assert failing["action"] == "create"
    assert green == {"action": "none"}


def test_a_failure_on_main_opens_its_own_issue_beside_the_nightlys(tmp_path: Path) -> None:
    # Arrange
    nightly = {"number": 7, "body": _tracking_body(tmp_path)}

    # Act
    plan = _plan(
        tmp_path, open_issues=[nightly], legs={"Tests": "failure", "Drift": "success"}, kind="main"
    )

    # Assert
    assert plan["action"] == "create"
    assert "| Tests | failed |" in plan["body.md"]
    assert "nightly" not in plan["body.md"]


def test_a_green_main_closes_only_the_main_issue(tmp_path: Path) -> None:
    # Arrange
    nightly = {"number": 7, "body": _tracking_body(tmp_path)}
    failing = _plan(tmp_path / "main", open_issues=[], legs={"Tests": "failure"}, kind="main")
    main = {"number": 8, "body": failing["body.md"]}

    # Act
    plan = _plan(tmp_path, open_issues=[nightly, main], legs={"Tests": "success"}, kind="main")

    # Assert
    assert plan["action"] == "close"
    assert plan["number"] == "8"
