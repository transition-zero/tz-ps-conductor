from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).parents[1] / "ci_scripts" / "preview_plan.py"
_SHA = "0123456789abcdef0123456789abcdef01234567"
_REPOSITORY = "transition-zero/tz-ps-composer"
_PROVIDER = "projects/1/locations/global/workloadIdentityPools/p/providers/gh"
_CONFIGURED = {
    "--project": "tz-previews",
    "--region": "europe-west2",
    "--workload-identity-provider": _PROVIDER,
    "--service-account": "deployer@tz-previews.iam.gserviceaccount.com",
    "--access-domain": "transitionzero.org",
}


def _run(
    event: str = "issue_comment",
    *,
    comment: str = "/preview",
    pr: str = "354",
    sha: str = _SHA,
    **overrides: str,
) -> subprocess.CompletedProcess[str]:
    options = {
        "--state": "open",
        "--head-repository": _REPOSITORY,
        "--repository": _REPOSITORY,
        **_CONFIGURED,
    }
    options.update({f"--{name.replace('_', '-')}": value for name, value in overrides.items()})
    argv = ["--event", event, f"--comment={comment}", "--pr", pr, "--sha", sha]
    for option, value in options.items():
        argv += [option, value]
    return subprocess.run(
        [sys.executable, str(_SCRIPT), *argv], capture_output=True, text=True, check=False
    )


def _plan(event: str = "issue_comment", **overrides: str) -> dict[str, str]:
    completed = _run(event, **overrides)
    assert completed.returncode == 0, completed.stderr
    return dict(line.split("=", 1) for line in completed.stdout.splitlines())


@pytest.mark.parametrize(
    ("comment", "action"),
    [
        ("/preview", "deploy"),
        ("/preview\n", "deploy"),
        ("\t/preview\r\n", "deploy"),
        ("  /preview stop  ", "teardown"),
        ("/preview stop", "teardown"),
    ],
)
def test_a_comment_that_is_exactly_a_command_plans_its_action(comment: str, action: str) -> None:
    assert _plan(comment=comment)["action"] == action


@pytest.mark.parametrize(
    "comment",
    [
        "",
        "Can someone /preview this?",
        "> /preview",
        "```\n/preview\n```",
        "/preview now",
        "/preview stop please",
        "/previews",
        "/Preview",
        "/preview  stop",
        "/preview $(echo injected)",
        "/preview`echo injected`",
        '/preview"; echo injected; "',
        "${{ secrets.GITHUB_TOKEN }}",
        "/preview\necho injected",
        "\u00a0/preview",
        "--event",
    ],
)
def test_a_comment_that_is_not_exactly_a_command_plans_no_action(comment: str) -> None:
    assert _plan(comment=comment)["action"] == "none"


@pytest.mark.parametrize("state", ["open", "closed"])
def test_a_closed_pr_plans_a_teardown(state: str) -> None:
    plan = _plan("pull_request_target", comment="", state=state)

    assert plan["action"] == "teardown"
    assert plan["refusal"] == ""


@pytest.mark.parametrize("event", ["edited", "pull_request", "labeled"])
def test_an_event_the_workflow_does_not_handle_is_refused(event: str) -> None:
    completed = _run(event)

    assert completed.returncode == 2
    assert event in completed.stderr


def test_a_command_to_deploy_a_closed_pr_is_refused_as_closed() -> None:
    plan = _plan(state="closed")

    assert plan["action"] == "deploy"
    assert plan["refusal"] == "closed"


@pytest.mark.parametrize("head_repository", ["someone/tz-ps-composer", ""])
def test_a_command_to_deploy_a_pr_from_a_fork_is_refused_as_from_a_fork(
    head_repository: str,
) -> None:
    plan = _plan(head_repository=head_repository)

    assert plan["action"] == "deploy"
    assert plan["refusal"] == "fork"


def test_a_deploy_refusal_names_a_closed_pr_before_a_fork() -> None:
    assert _plan(state="closed", head_repository="someone/tz-ps-composer")["refusal"] == "closed"


def test_a_deploy_of_an_open_pr_in_this_repository_is_not_refused() -> None:
    assert _plan()["refusal"] == ""


@pytest.mark.parametrize(
    "overrides", [{"state": "closed"}, {"head_repository": "someone/tz-ps-composer"}, {"state": ""}]
)
def test_a_stop_command_is_not_refused_on_a_closed_or_fork_pr(overrides: dict[str, str]) -> None:
    plan = _plan(comment="/preview stop", **overrides)

    assert plan["action"] == "teardown"
    assert plan["refusal"] == ""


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


def test_the_access_domain_is_the_one_principal_that_may_open_the_preview() -> None:
    assert _plan()["access_member"] == "domain:transitionzero.org"


def test_the_iap_service_agent_is_named_from_the_project_number_in_the_provider() -> None:
    assert _plan()["iap_service_agent"] == "service-1@gcp-sa-iap.iam.gserviceaccount.com"


def test_a_provider_that_names_no_project_number_is_refused() -> None:
    completed = _run(workload_identity_provider="tz-previews/github/gh")

    assert completed.returncode == 2
    assert "GCP_WORKLOAD_IDENTITY_PROVIDER" in completed.stderr


def test_there_is_no_public_preview_option() -> None:
    completed = _run(public="true")

    assert completed.returncode == 2
    assert "--public" in completed.stderr


def test_a_fully_set_up_repository_is_configured() -> None:
    plan = _plan()

    assert plan["configured"] == "true"
    assert plan["missing"] == ""


def test_each_unset_variable_is_named_and_the_preview_is_not_configured() -> None:
    plan = _plan(project="", service_account="", access_domain="")

    assert plan["configured"] == "false"
    assert plan["missing"] == "GCP_PROJECT_ID GCP_SERVICE_ACCOUNT PREVIEW_ACCESS_DOMAIN"


def test_an_unconfigured_repository_names_no_image_account_or_principal() -> None:
    plan = _plan(region="", workload_identity_provider="")

    assert plan["image"] == ""
    assert plan["runtime_service_account"] == ""
    assert plan["iap_service_agent"] == ""
    assert plan["access_member"] == ""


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
