from __future__ import annotations

import json
import subprocess
import sys
from typing import Any

import pytest
from tz_ps_testing.paths import BACKEND

_SCRIPT = BACKEND / "ci_scripts" / "ci_alert.py"
_RUN_URL = "https://github.com/acme/repo/actions/runs/7"
_OPEN = {"number": 12, "url": "https://github.com/acme/repo/issues/12", "state": "OPEN"}
_CLOSED = {**_OPEN, "state": "CLOSED"}


def _needs(*results: str) -> str:
    return json.dumps({f"job{n}": {"result": result} for n, result in enumerate(results)})


def _alert(
    needs: str,
    previous: str = "",
    issues: list[dict[str, Any]] | None = None,
    *extra: str,
) -> str | None:
    completed = subprocess.run(
        [
            sys.executable,
            str(_SCRIPT),
            "--workflow",
            "Nightly release",
            "--run-url",
            _RUN_URL,
            "--needs",
            needs,
            "--previous",
            previous,
            *extra,
        ],
        input=json.dumps(issues or []),
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(completed.stdout)["text"] if completed.stdout else None


def test_a_failed_run_names_the_workflow_the_run_and_the_open_issue() -> None:
    # Arrange
    needs = _needs("success", "failure", "skipped")

    # Act
    text = _alert(needs, "success", [_CLOSED, _OPEN])

    # Assert
    assert text == (
        f":x: *Nightly release* failed: <{_RUN_URL}|run> · <{_OPEN['url']}|#12> · failed: job1"
    )


def test_a_failed_run_posts_even_after_a_failure_and_without_an_issue() -> None:
    # Arrange
    needs = _needs("failure")

    # Act
    text = _alert(needs, "failure", [_CLOSED])

    # Assert
    assert text == f":x: *Nightly release* failed: <{_RUN_URL}|run> · failed: job0"


def test_a_failed_run_names_each_failing_job_in_order_and_no_passing_one() -> None:
    # Arrange
    needs = json.dumps(
        {
            "frontend": {"result": "success"},
            "frontend-sdk": {"result": "failure"},
            "build": {"result": "skipped"},
            "e2e": {"result": "failure"},
        }
    )

    # Act
    text = _alert(needs, "success")

    # Assert
    assert text is not None
    assert text.endswith(" · failed: e2e, frontend-sdk")
    assert "frontend," not in text
    assert "build" not in text


def test_a_pass_after_a_failure_is_a_recovery_naming_the_issue_just_closed() -> None:
    # Arrange
    needs = _needs("success", "skipped")

    # Act
    text = _alert(needs, "failure", [_CLOSED])

    # Assert
    prefix = ":white_check_mark: *Nightly release* recovered"
    assert text == f"{prefix}: <{_RUN_URL}|run> · <{_OPEN['url']}|#12>"


@pytest.mark.parametrize("previous", ["success", ""])
def test_a_pass_after_a_pass_or_with_no_history_posts_nothing(previous: str) -> None:
    assert _alert(_needs("success"), previous) is None


def test_a_cancelled_run_posts_nothing() -> None:
    assert _alert(_needs("success", "cancelled"), "failure") is None


def test_a_skipped_night_posts_nothing_even_after_a_failure() -> None:
    assert _alert(_needs("success", "skipped"), "failure", None, "--skipped") is None
