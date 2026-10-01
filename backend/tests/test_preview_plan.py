from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).parents[1] / "ci_scripts" / "preview_plan.py"
_SHA = "0123456789abcdef0123456789abcdef01234567"
_PROVIDER = "projects/1/locations/global/workloadIdentityPools/p/providers/gh"
_CONFIGURED = {
    "--project": "tz-previews",
    "--region": "europe-west2",
    "--workload-identity-provider": _PROVIDER,
    "--service-account": "deployer@tz-previews.iam.gserviceaccount.com",
}


def _run(
    event: str = "labeled", *, pr: str = "354", sha: str = _SHA, **overrides: str
) -> subprocess.CompletedProcess[str]:
    options = {**_CONFIGURED, "--public": ""}
    options.update({f"--{name.replace('_', '-')}": value for name, value in overrides.items()})
    argv = ["--event", event, "--pr", pr, "--sha", sha]
    for option, value in options.items():
        argv += [option, value]
    return subprocess.run(
        [sys.executable, str(_SCRIPT), *argv], capture_output=True, text=True, check=False
    )


def _plan(event: str = "labeled", **overrides: str) -> dict[str, str]:
    completed = _run(event, **overrides)
    assert completed.returncode == 0, completed.stderr
    return dict(line.split("=", 1) for line in completed.stdout.splitlines())


@pytest.mark.parametrize("event", ["labeled", "synchronize", "ready_for_review"])
def test_a_label_a_push_or_a_ready_draft_deploys(event: str) -> None:
    assert _plan(event)["action"] == "deploy"


@pytest.mark.parametrize("event", ["unlabeled", "closed"])
def test_removing_the_label_or_closing_the_pr_tears_the_preview_down(event: str) -> None:
    assert _plan(event)["action"] == "teardown"


def test_an_event_the_workflow_does_not_handle_is_refused() -> None:
    completed = _run("edited")

    assert completed.returncode == 2
    assert "edited" in completed.stderr


def test_the_service_and_the_image_are_named_for_the_pr() -> None:
    plan = _plan()

    assert plan["service"] == "tz-ps-composer-pr-354"
    assert plan["repository"] == "tz-ps-composer"
    assert plan["package"] == "tz-ps-composer-pr-354"
    assert (
        plan["image"]
        == "europe-west2-docker.pkg.dev/tz-previews/tz-ps-composer/tz-ps-composer-pr-354"
    )
    assert plan["pr_tag"] == "pr-354"
    assert plan["sha_tag"] == _SHA


def test_the_wheel_version_names_the_pr_and_the_short_sha() -> None:
    assert _plan()["version"] == "0.0.0+pr354.0123456"


def test_the_preview_runs_as_its_own_service_account_in_the_project() -> None:
    assert (
        _plan()["runtime_service_account"]
        == "tz-ps-composer-preview@tz-previews.iam.gserviceaccount.com"
    )


@pytest.mark.parametrize("value", ["", "false", "TRUE", "yes", "1"])
def test_a_preview_is_private_unless_public_access_is_set_to_true(value: str) -> None:
    assert _plan(public=value)["access_flag"] == "--no-allow-unauthenticated"


def test_a_preview_is_public_only_when_public_access_is_true() -> None:
    assert _plan(public="true")["access_flag"] == "--allow-unauthenticated"


def test_a_fully_set_up_repository_is_configured() -> None:
    plan = _plan()

    assert plan["configured"] == "true"
    assert plan["missing"] == ""


def test_each_unset_variable_is_named_and_the_preview_is_not_configured() -> None:
    plan = _plan(project="", service_account="")

    assert plan["configured"] == "false"
    assert plan["missing"] == "GCP_PROJECT_ID GCP_SERVICE_ACCOUNT"


def test_an_unconfigured_repository_names_no_image_or_service_account() -> None:
    plan = _plan(region="")

    assert plan["image"] == ""
    assert plan["runtime_service_account"] == ""


@pytest.mark.parametrize("pr", ["", "0", "-1", "35a"])
def test_a_pr_number_that_is_not_a_positive_integer_is_refused(pr: str) -> None:
    completed = _run(pr=pr)

    assert completed.returncode == 2
    assert "--pr" in completed.stderr


@pytest.mark.parametrize("sha", ["", "0123456", _SHA.upper(), _SHA + "0"])
def test_a_sha_that_is_not_a_full_lowercase_commit_id_is_refused(sha: str) -> None:
    completed = _run(sha=sha)

    assert completed.returncode == 2
    assert "--sha" in completed.stderr
