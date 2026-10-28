from __future__ import annotations

import fnmatch
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, NamedTuple

import pytest
import yaml

_WORKFLOWS = Path(__file__).parents[2] / ".github" / "workflows"
_BUILD_WHEEL = "./.github/workflows/build-wheel.yml"
_PUBLISHING_WORKFLOWS = ["release.yml", "nightly-release.yml"]


def _load(name: str) -> dict[str, Any]:
    loaded: dict[str, Any] = yaml.safe_load((_WORKFLOWS / name).read_text(encoding="utf-8"))
    return loaded


def _triggers(workflow: dict[Any, Any]) -> dict[str, Any]:
    # PyYAML reads the bare key `on` as the boolean True.
    triggers: dict[str, Any] = workflow["on"] if "on" in workflow else workflow[True]
    return triggers


def _runs(job: dict[str, Any]) -> str:
    return "\n".join(str(step.get("run", "")) for step in job.get("steps", []))


def _needs(job: dict[str, Any]) -> list[str]:
    needs = job.get("needs", [])
    return [needs] if isinstance(needs, str) else list(needs)


def _ancestors(jobs: dict[str, Any], name: str) -> set[str]:
    found: set[str] = set()
    for needed in _needs(jobs[name]):
        found |= {needed, *_ancestors(jobs, needed)}
    return found


def _compact(expression: object) -> str:
    return "".join(str(expression).split())


def _publishing_jobs(jobs: dict[str, Any]) -> list[str]:
    publishing = [name for name, job in jobs.items() if "gh release" in _runs(job)]
    assert publishing, "no job runs `gh release`"
    return publishing


def _job_running(jobs: dict[str, Any], command: str) -> str:
    named = [name for name, job in jobs.items() if command in _runs(job)]
    assert len(named) == 1, f"expected one job running {command!r}, found {named}"
    return named[0]


def test_a_release_is_dispatched_with_a_bump_and_an_opt_in_dry_run() -> None:
    inputs = _triggers(_load("release.yml"))["workflow_dispatch"]["inputs"]

    assert inputs["bump"]["type"] == "choice"
    assert inputs["bump"]["options"] == ["major", "minor", "patch"]
    assert inputs["dry_run"]["type"] == "boolean"
    assert inputs["dry_run"]["default"] is False


@pytest.mark.parametrize("workflow", _PUBLISHING_WORKFLOWS)
def test_nothing_is_released_unless_the_wheel_built_and_passed_the_smoke_test(
    workflow: str,
) -> None:
    jobs = _load(workflow)["jobs"]
    builders = {name for name, job in jobs.items() if job.get("uses") == _BUILD_WHEEL}
    build = _load("build-wheel.yml")["jobs"]["build"]["steps"]
    order = [str(step.get("run", "")) for step in build]

    assert builders, f"{workflow} does not call build-wheel.yml"
    for name in _publishing_jobs(jobs):
        assert builders <= _ancestors(jobs, name)
    assert any("make -C backend release " in run for run in order)
    release = next(i for i, run in enumerate(order) if "make -C backend release " in run)
    assert any("release-smoke" in run for run in order[release + 1 :])


@pytest.mark.parametrize("workflow", _PUBLISHING_WORKFLOWS)
def test_a_dry_run_releases_nothing(workflow: str) -> None:
    jobs = _load(workflow)["jobs"]

    for name in _publishing_jobs(jobs):
        assert "!inputs.dry_run" in _compact(jobs[name].get("if"))


@pytest.mark.parametrize("workflow", _PUBLISHING_WORKFLOWS)
def test_a_real_release_is_refused_off_main(workflow: str) -> None:
    jobs = _load(workflow)["jobs"]
    guarded = {
        name
        for name, job in jobs.items()
        for step in job.get("steps", [])
        if "exit 1" in str(step.get("run", ""))
        and _compact(step.get("if")) == "${{!inputs.dry_run&&github.ref!='refs/heads/main'}}"
    }

    assert guarded, f"no step in {workflow} refuses a real release off main"
    for name in _publishing_jobs(jobs):
        assert guarded <= _ancestors(jobs, name)


def test_the_built_wheel_and_sdist_are_kept_as_a_workflow_artifact() -> None:
    steps = _load("build-wheel.yml")["jobs"]["build"]["steps"]
    uploads = [step for step in steps if str(step.get("uses", "")).startswith("actions/upload-")]

    assert [step["with"]["path"] for step in uploads] == ["backend/build/release/dist/"]


def test_a_nightly_runs_at_three_utc_and_on_dispatch_with_an_opt_in_dry_run() -> None:
    triggers = _triggers(_load("nightly-release.yml"))
    inputs = triggers["workflow_dispatch"]["inputs"]

    assert triggers["schedule"] == [{"cron": "0 3 * * *"}]
    assert list(inputs) == ["dry_run"]
    assert inputs["dry_run"]["type"] == "boolean"
    assert inputs["dry_run"]["default"] is False


def test_the_nightly_is_built_with_the_planned_version() -> None:
    jobs = _load("nightly-release.yml")["jobs"]
    plan = _job_running(jobs, "ci_scripts/nightly_release.py")
    builders = [job for job in jobs.values() if job.get("uses") == _BUILD_WHEEL]

    assert "next_version.py --bump none" in _runs(jobs[plan])
    assert [_compact(job["with"]["version"]) for job in builders] == [
        f"${{{{needs.{plan}.outputs.version}}}}"
    ]


def test_a_head_the_newest_nightly_already_holds_builds_and_publishes_nothing() -> None:
    jobs = _load("nightly-release.yml")["jobs"]
    plan = _job_running(jobs, "ci_scripts/nightly_release.py")
    builders = [name for name, job in jobs.items() if job.get("uses") == _BUILD_WHEEL]

    for name in builders + _publishing_jobs(jobs):
        assert f"needs.{plan}.outputs.skip!='true'" in _compact(jobs[name].get("if"))


def test_a_nightly_is_published_as_a_pre_release_once_its_assets_are_attached() -> None:
    jobs = _load("nightly-release.yml")["jobs"]
    runs = _runs(jobs[_job_running(jobs, "gh release create")])
    create = next(line for line in runs.splitlines() if "gh release create" in line)

    assert "--prerelease" in create
    assert "--draft" not in runs
    assert "dist/*" in create


def test_a_nightlys_notes_start_at_the_previous_nightly() -> None:
    jobs = _load("nightly-release.yml")["jobs"]
    plan = _job_running(jobs, "ci_scripts/nightly_release.py")
    publish = _job_running(jobs, "gh release create")
    step = next(
        step for step in jobs[publish]["steps"] if "gh release create" in str(step.get("run", ""))
    )

    assert _compact(jobs[plan]["outputs"]["previous"]) == "${{steps.plan.outputs.previous}}"
    assert _compact(step["env"]["PREVIOUS"]) == f"${{{{needs.{plan}.outputs.previous}}}}"
    assert '--notes-start-tag "$PREVIOUS"' in step["run"]


def test_only_a_dry_run_plans_past_a_nightly_already_on_the_date() -> None:
    jobs = _load("nightly-release.yml")["jobs"]
    runs = _runs(jobs[_job_running(jobs, "ci_scripts/nightly_release.py")])

    assert "${{ inputs.dry_run && '--dry-run' || '' }}" in runs


def test_older_nightlies_are_pruned_with_their_tags_only_after_tonights_is_published() -> None:
    jobs = _load("nightly-release.yml")["jobs"]
    publish = _job_running(jobs, "gh release create")
    prune = _job_running(jobs, "gh release delete")
    delete = next(line for line in _runs(jobs[prune]).splitlines() if "gh release delete" in line)

    assert publish in _ancestors(jobs, prune)
    assert "--cleanup-tag" in delete


_DEPLOY_PAGES = "./.github/workflows/deploy-pages.yml"


def _steps_using(job: dict[str, Any], action: str) -> list[dict[str, Any]]:
    return [step for step in job.get("steps", []) if str(step.get("uses", "")).startswith(action)]


def _site_build(jobs: dict[str, Any]) -> tuple[dict[str, Any], int]:
    name = _job_running(jobs, "make -C frontend build")
    steps = jobs[name]["steps"]
    index = next(
        i for i, step in enumerate(steps) if "make -C frontend build" in step.get("run", "")
    )
    return jobs[name], index


def test_pages_are_deployed_by_hand_or_by_a_workflow_that_calls_them() -> None:
    triggers = _triggers(_load("deploy-pages.yml"))

    assert set(triggers) == {"workflow_call", "workflow_dispatch"}


def test_pages_are_deployed_only_after_a_release_is_published() -> None:
    jobs = _load("release.yml")["jobs"]
    deployers = [name for name, job in jobs.items() if job.get("uses") == _DEPLOY_PAGES]
    publish = _job_running(jobs, "gh release create")

    assert len(deployers) == 1
    assert publish in _ancestors(jobs, deployers[0])
    assert "!inputs.dry_run" in _compact(jobs[deployers[0]].get("if"))
    assert {"pages": "write", "id-token": "write"}.items() <= jobs[deployers[0]][
        "permissions"
    ].items()


def test_a_nightly_never_deploys_pages() -> None:
    jobs = _load("nightly-release.yml")["jobs"]

    assert all(job.get("uses") != _DEPLOY_PAGES for job in jobs.values())


def test_the_site_is_built_under_the_repository_path_against_the_configured_api() -> None:
    job, index = _site_build(_load("deploy-pages.yml")["jobs"])
    build = job["steps"][index]

    assert build["env"]["VITE_BASE_PATH"] == "/tz-ps-composer/"
    assert _compact(build["env"]["PAGES_API_BASE_URL"]) == "${{vars.PAGES_API_BASE_URL}}"
    assert 'VITE_API_BASE_URL="$PAGES_API_BASE_URL"' in build["run"]


def test_a_deep_route_reload_lands_in_the_router() -> None:
    job, index = _site_build(_load("deploy-pages.yml")["jobs"])
    later = [str(step.get("run", "")) for step in job["steps"][index + 1 :]]
    upload = _steps_using(job, "actions/upload-pages-artifact")

    assert any("cp dist/index.html dist/404.html" in run for run in later)
    assert [step["with"]["path"] for step in upload] == ["frontend/dist/"]
    assert job["steps"].index(upload[0]) > next(
        i for i, step in enumerate(job["steps"]) if "404.html" in str(step.get("run", ""))
    )


def test_nothing_is_deployed_while_the_api_variable_is_unset() -> None:
    jobs = _load("deploy-pages.yml")["jobs"]
    deployers = [name for name, job in jobs.items() if _steps_using(job, "actions/deploy-pages")]
    build, _ = _site_build(jobs)
    summaries = [
        step
        for step in build["steps"]
        if "GITHUB_STEP_SUMMARY" in str(step.get("run", ""))
        and _compact(step.get("if")) == "${{vars.PAGES_API_BASE_URL==''}}"
    ]

    assert deployers
    for name in deployers:
        assert _compact(jobs[name].get("if")) == "${{vars.PAGES_API_BASE_URL!=''}}"
    assert summaries, "no step says in the job summary why the site was not deployed"


_PREVIEW_PLAN = "ci_scripts/preview_plan.py"
_PLAN_SCRIPT = Path(__file__).parents[1] / _PREVIEW_PLAN
_CODEOWNERS = Path(__file__).parents[2] / ".github" / "CODEOWNERS"
_TEAM = "@transition-zero/software-team"
_STICKY_COMMENT = "marocchino/sticky-pull-request-comment"
_POST_PREVIEW = "Post the preview on the PR"
_PREVIEW_VARIABLES = {
    "GCP_PROJECT_ID",
    "GCP_REGION",
    "GCP_WORKLOAD_IDENTITY_PROVIDER",
    "GCP_SERVICE_ACCOUNT",
    "PREVIEW_ACCESS_DOMAIN",
}
_OPEN = "${{steps.state.outputs.open=='true'}}"
_CLOSED = "${{steps.state.outputs.open=='false'}}"
_PR_NUMBER = "${{github.event.issue.number||github.event.pull_request.number}}"
_REPOSITORY = "transition-zero/tz-ps-composer"
_POSIX_ONLY = pytest.mark.skipif(
    sys.platform == "win32", reason="the steps are bash scripts that only run on ubuntu-latest"
)


def _preview_jobs() -> dict[str, Any]:
    jobs: dict[str, Any] = _load("preview.yml")["jobs"]
    return jobs


def _preview_plan_job(jobs: dict[str, Any]) -> str:
    return _job_running(jobs, _PREVIEW_PLAN)


def _deploy_job(jobs: dict[str, Any]) -> dict[str, Any]:
    job: dict[str, Any] = jobs[_job_running(jobs, "gcloud run deploy")]
    return job


def _teardown_job(jobs: dict[str, Any]) -> dict[str, Any]:
    job: dict[str, Any] = jobs["teardown"]
    return job


def _step_index(job: dict[str, Any], text: str) -> int:
    found = [
        i
        for i, step in enumerate(job["steps"])
        if text in str(step.get("run", "")) or text in str(step.get("uses", ""))
    ]
    assert len(found) == 1, f"expected one step with {text!r}, found {len(found)}"
    return found[0]


def _step_named(job: dict[str, Any], name: str) -> dict[str, Any]:
    named = [step for step in job["steps"] if step.get("name") == name]
    assert len(named) == 1, f"expected one step named {name!r}, found {len(named)}"
    step: dict[str, Any] = named[0]
    return step


def _index_named(job: dict[str, Any], name: str) -> int:
    return list(job["steps"]).index(_step_named(job, name))


def _run_line(job: dict[str, Any], command: str) -> str:
    lines = [line for line in _runs(job).splitlines() if command in line]
    assert len(lines) == 1, f"expected one line running {command!r}, found {lines}"
    index = _runs(job).splitlines().index(lines[0])
    joined = []
    for line in _runs(job).splitlines()[index:]:
        joined.append(line.rstrip("\\").strip())
        if not line.rstrip().endswith("\\"):
            break
    return " ".join(joined)


def _checkouts(jobs: dict[str, Any]) -> dict[str, list[str]]:
    return {
        name: [_compact(step["with"]["ref"]) for step in _steps_using(job, "actions/checkout")]
        for name, job in jobs.items()
    }


class _Ran(NamedTuple):
    completed: subprocess.CompletedProcess[str]
    outputs: dict[str, str]
    summary: str
    calls: list[str]


def _run_step(
    step: dict[str, Any], tmp_path: Path, *, env: dict[str, str], gh: str = "exit 0"
) -> _Ran:
    """Run a step's script as GitHub does, with a fake `gh` that logs each call."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "gh"
    fake.write_text(f'#!/bin/bash\necho "$*" >> "$GH_LOG"\n{gh}\n', encoding="utf-8")
    fake.chmod(0o755)
    files = {name: tmp_path / name for name in ["output", "summary", "gh.log"]}
    for file in files.values():
        file.touch()
    environment = {
        "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
        "GITHUB_OUTPUT": str(files["output"]),
        "GITHUB_STEP_SUMMARY": str(files["summary"]),
        "GH_LOG": str(files["gh.log"]),
        **env,
    }
    completed = subprocess.run(
        ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", step["run"]],
        env=environment,
        capture_output=True,
        text=True,
        check=False,
    )
    outputs = dict(
        line.split("=", 1) for line in files["output"].read_text().splitlines() if "=" in line
    )
    return _Ran(
        completed,
        outputs,
        files["summary"].read_text(),
        files["gh.log"].read_text().splitlines(),
    )


def test_a_preview_runs_only_on_a_new_comment_or_a_closed_pr() -> None:
    triggers = _triggers(_load("preview.yml"))

    assert triggers == {
        "issue_comment": {"types": ["created"]},
        "pull_request_target": {"types": ["closed"]},
    }


def test_a_comment_names_a_command_only_when_it_is_the_whole_comment() -> None:
    jobs = _preview_jobs()
    job = jobs[_preview_plan_job(jobs)]
    env = job["steps"][_step_index(job, _PREVIEW_PLAN)]["env"]

    assert _compact(env["COMMENT"]) == "${{github.event.comment.body}}"
    assert '--comment="$COMMENT"' in _run_line(job, _PREVIEW_PLAN)
    assert "contains(github.event.comment.body,'/preview')" in _compact(job["if"])
    for name, each in jobs.items():
        condition = _compact(each.get("if", ""))
        assert "github.event.comment.body==" not in condition, name
        assert "startsWith(github.event.comment.body" not in condition, name


def test_a_comment_on_an_issue_that_is_not_a_pr_runs_no_job() -> None:
    jobs = _preview_jobs()
    plan = _preview_plan_job(jobs)

    assert "github.event.issue.pull_request" in _compact(jobs[plan]["if"])
    for name in jobs.keys() - {plan}:
        assert plan in _ancestors(jobs, name)


def test_a_comment_from_a_bot_runs_no_job() -> None:
    jobs = _preview_jobs()

    assert "github.event.comment.user.type!='Bot'" in _compact(jobs[_preview_plan_job(jobs)]["if"])


def test_the_comment_text_reaches_scripts_only_through_env() -> None:
    jobs = _preview_jobs()
    text = (_WORKFLOWS / "preview.yml").read_text(encoding="utf-8")

    for name, job in jobs.items():
        for step in job["steps"]:
            assert "${{" not in str(step.get("run", "")), (name, step.get("name"))
            for key, value in step.get("env", {}).items():
                if "github.event.comment.body" in str(value):
                    assert key == "COMMENT", (name, step.get("name"), key)
            assert "github.event.comment.body" not in str(step.get("with", "")), name
    for expression in [
        "github.event.issue.title",
        "github.event.issue.body",
        "github.event.pull_request.title",
        "github.event.pull_request.body",
        "github.event.pull_request.head.ref",
        "github.head_ref",
    ]:
        assert expression not in text


def _lookup_step() -> dict[str, Any]:
    return _step_named(_preview_jobs()["authorise"], "Look up the commenter's membership")


def _decide_step() -> dict[str, Any]:
    return _step_named(_preview_jobs()["authorise"], "Accept or refuse the command")


_DECIDE_ENV = {
    "GH_TOKEN": "github-token",
    "REPO": _REPOSITORY,
    "COMMENT_ID": "9",
    "COMMENTER": "octocat",
    "PR": "354",
    "REFUSAL": "",
}


def test_no_command_runs_without_an_active_software_team_membership() -> None:
    jobs = _preview_jobs()
    deploy, teardown = _deploy_job(jobs), _teardown_job(jobs)
    lookup = _lookup_step()

    assert {"plan", "authorise"} <= set(_needs(deploy))
    assert "needs.authorise.outputs.accepted=='true'" in _compact(deploy["if"])
    assert (
        "github.event_name=='pull_request_target'"
        "||(needs.authorise.result=='success'&&needs.authorise.outputs.accepted=='true')"
    ) in _compact(teardown["if"])
    assert (
        'gh api "orgs/transition-zero/teams/software-team/memberships/$COMMENTER"' in lookup["run"]
    )
    assert _compact(lookup["env"]["COMMENTER"]) == "${{github.event.comment.user.login}}"
    assert set(lookup["env"]) == {"GH_TOKEN", "COMMENTER"}
    assert (
        _compact(jobs["authorise"]["outputs"]["accepted"]) == "${{steps.decide.outputs.accepted}}"
    )


@_POSIX_ONLY
@pytest.mark.parametrize(
    ("membership", "refusal", "accepted"),
    [("active", "", "true"), ("pending", "", "false"), ("none", "", "false")],
)
def test_only_an_active_team_membership_authorises_a_command(
    tmp_path: Path, membership: str, refusal: str, accepted: str
) -> None:
    env = {**_DECIDE_ENV, "MEMBERSHIP": membership, "REFUSAL": refusal}

    ran = _run_step(_decide_step(), tmp_path, env=env)

    assert ran.completed.returncode == 0, ran.completed.stderr
    assert ran.outputs == {"accepted": accepted}
    assert any("content=eyes" in call for call in ran.calls) == (accepted == "true")


@_POSIX_ONLY
@pytest.mark.parametrize(
    ("gh", "state"),
    [
        ("echo active", "active"),
        ("echo pending", "pending"),
        ('echo "gh: Not Found (HTTP 404)" >&2; exit 1', "none"),
    ],
)
def test_the_membership_lookup_reports_active_pending_or_not_found(
    tmp_path: Path, gh: str, state: str
) -> None:
    env = {"GH_TOKEN": "app-token", "COMMENTER": "octocat"}

    ran = _run_step(_lookup_step(), tmp_path, env=env, gh=gh)

    assert ran.completed.returncode == 0, ran.completed.stderr
    assert ran.outputs == {"state": state}
    assert ran.calls == [
        "api orgs/transition-zero/teams/software-team/memberships/octocat --jq .state"
    ]


@_POSIX_ONLY
@pytest.mark.parametrize(
    "gh",
    [
        'echo "gh: Server Error (HTTP 502)" >&2; exit 1',
        'echo "gh: Forbidden (HTTP 403)" >&2; exit 1',
        "echo removed",
        "exit 1",
    ],
)
def test_a_run_that_cannot_check_the_membership_deploys_and_deletes_nothing(
    tmp_path: Path, gh: str
) -> None:
    jobs = _preview_jobs()
    env = {"GH_TOKEN": "app-token", "COMMENTER": "octocat"}

    ran = _run_step(_lookup_step(), tmp_path, env=env, gh=gh)

    assert ran.completed.returncode != 0
    assert ran.outputs == {}
    assert "always()" not in _compact(_deploy_job(jobs)["if"])
    assert "always()" not in _compact(_teardown_job(jobs)["if"])
    assert _index_named(jobs["authorise"], "Mint a token that can read team membership") < (
        _index_named(jobs["authorise"], "Look up the commenter's membership")
    )


def test_the_app_token_is_minted_and_used_only_in_a_job_that_runs_no_pr_code() -> None:
    jobs = _preview_jobs()
    authorise = jobs["authorise"]
    mint = _steps_using(authorise, "actions/create-github-app-token")
    text = (_WORKFLOWS / "preview.yml").read_text(encoding="utf-8")

    assert [name for name, job in jobs.items() if "environment" in job] == ["authorise"]
    assert authorise["environment"] == "preview"
    assert len(mint) == 1
    arguments = mint[0]["with"]
    assert {key for key in arguments if key.startswith("permission-")} == {"permission-members"}
    assert arguments["permission-members"] == "read"
    assert arguments["owner"] == "transition-zero"
    assert _compact(arguments["client-id"]) == "${{vars.PREVIEW_APP_CLIENT_ID}}"
    assert _compact(arguments["private-key"]) == "${{secrets.PREVIEW_APP_PRIVATE_KEY}}"
    assert not _steps_using(authorise, "actions/checkout")
    assert "id-token" not in authorise["permissions"]
    assert "app-token" not in str(authorise["outputs"])
    assert text.count("steps.app-token.outputs.token") == 1
    assert _compact(_lookup_step()["env"]["GH_TOKEN"]) == "${{steps.app-token.outputs.token}}"
    for name, job in jobs.items():
        if name != "authorise":
            assert "PREVIEW_APP" not in str(job), name
        for step in job["steps"]:
            if "memberships" in str(step.get("run", "")):
                assert step.get("name") == "Look up the commenter's membership", step


def test_the_authorise_job_can_react_to_a_comment_on_a_pr() -> None:
    # A GITHUB_TOKEN with only issues: write gets HTTP 403 reacting to a comment on a PR.
    assert _preview_jobs()["authorise"]["permissions"] == {
        "issues": "write",
        "pull-requests": "write",
    }


def test_a_failed_preview_job_says_so_on_the_pr() -> None:
    jobs = _preview_jobs()

    for name, job in (
        ("authorise", jobs["authorise"]),
        ("deploy", jobs["deploy"]),
        ("teardown", _teardown_job(jobs)),
    ):
        step = job["steps"][-1]
        assert step["name"] == "Say the preview run failed", name
        assert _compact(step["if"]) == "${{failure()}}", name
        assert _compact(step["env"]["GH_TOKEN"]) == "${{github.token}}", name
        assert "issues/$PR/comments" in step["run"], name
        assert "actions/runs/$RUN_ID" in step["run"], name


def test_only_a_run_that_touches_the_preview_can_take_the_pending_place_in_its_queue() -> None:
    workflow = _load("preview.yml")
    jobs = workflow["jobs"]
    acting = {"deploy", "teardown"}

    assert "concurrency" not in workflow
    for name in jobs.keys() - acting:
        assert "concurrency" not in jobs[name]
    for name in acting:
        concurrency = jobs[name]["concurrency"]
        assert _compact(concurrency["group"]) == f"preview-{_PR_NUMBER}"
        assert concurrency["cancel-in-progress"] is False


def test_deploy_and_teardown_of_one_pr_share_one_queue_whichever_event_started_them() -> None:
    jobs = _preview_jobs()
    deploy, teardown = _deploy_job(jobs)["concurrency"], _teardown_job(jobs)["concurrency"]

    assert deploy == teardown
    assert "github.event.issue.number" in deploy["group"]
    assert "github.event.pull_request.number" in deploy["group"]


@_POSIX_ONLY
@pytest.mark.parametrize(
    ("refusal", "reason"),
    [
        ("closed", "PR 354 is closed"),
        ("fork", "a PR from a fork is not deployed"),
    ],
)
def test_a_command_the_plan_refuses_is_marked_refused_even_from_a_member(
    tmp_path: Path, refusal: str, reason: str
) -> None:
    env = {**_DECIDE_ENV, "MEMBERSHIP": "active", "REFUSAL": refusal}

    ran = _run_step(_decide_step(), tmp_path, env=env)

    assert ran.outputs == {"accepted": "false"}
    assert reason in ran.summary
    assert any("content=-1" in call for call in ran.calls)


@_POSIX_ONLY
@pytest.mark.parametrize(
    ("membership", "reason"),
    [
        ("none", "they are not a member of software-team"),
        ("pending", "they are not an active member of software-team"),
    ],
)
def test_a_refused_command_is_marked_refused_with_its_reason(
    tmp_path: Path, membership: str, reason: str
) -> None:
    env = {**_DECIDE_ENV, "MEMBERSHIP": membership}

    ran = _run_step(_decide_step(), tmp_path, env=env)

    assert ran.completed.returncode == 0, ran.completed.stderr
    assert ran.outputs == {"accepted": "false"}
    assert "`octocat`" in ran.summary
    assert reason in ran.summary
    assert ran.calls == [
        "api -X POST repos/transition-zero/tz-ps-composer/issues/comments/9/reactions -f content=-1"
    ]


def test_an_accepted_command_is_marked_seen_and_then_done() -> None:
    jobs = _preview_jobs()
    deploy, teardown = _deploy_job(jobs), _teardown_job(jobs)
    rocket = "Mark the command done"

    assert "content=rocket" in _step_named(deploy, rocket)["run"]
    assert _index_named(deploy, rocket) == _index_named(deploy, _POST_PREVIEW) + 1
    assert _compact(_step_named(deploy, rocket)["if"]) == _OPEN
    assert "content=rocket" in _step_named(teardown, rocket)["run"]
    assert teardown["steps"][-2]["name"] == rocket
    assert (
        _compact(_step_named(teardown, rocket)["if"]) == "${{github.event_name=='issue_comment'}}"
    )
    assert "authorise" in _needs(deploy) and "authorise" in _needs(teardown)


@_POSIX_ONLY
@pytest.mark.parametrize(
    ("labels", "added"),
    [("bug\npreview\n", "false"), ("bug\n", "true"), ("", "true")],
)
def test_the_label_step_adds_the_label_only_when_the_pr_lacks_it(
    tmp_path: Path, labels: str, added: str
) -> None:
    step = _step_named(_deploy_job(_preview_jobs()), "Add the preview label")
    gh = 'if [[ "$*" == *--paginate* ]]; then printf "%s" "$FAKE_LABELS"; fi'
    env = {"GH_TOKEN": "t", "REPO": _REPOSITORY, "PR": "354", "FAKE_LABELS": labels}

    ran = _run_step(step, tmp_path, env=env, gh=gh)

    assert ran.completed.returncode == 0, ran.completed.stderr
    assert ran.outputs == {"added": added}
    posted = [call for call in ran.calls if "-X POST" in call]
    assert posted == (
        ["api -X POST repos/transition-zero/tz-ps-composer/issues/354/labels -f labels[]=preview"]
        if added == "true"
        else []
    )


def test_the_label_is_added_before_the_build_and_removed_if_the_deploy_fails() -> None:
    job = _deploy_job(_preview_jobs())
    label = _index_named(job, "Add the preview label")
    state = _index_named(job, "Read the PR state again")
    cleanup = _step_named(job, "Remove the label this deploy added")

    assert label < state < _step_index(job, "docker build")
    assert job["steps"][_index_named(job, "Add the preview label")]["id"] == "label"
    assert _step_named(job, "Push the image")["id"] == "push"
    assert _compact(cleanup["if"]) == (
        "${{(failure()||cancelled())&&steps.label.outputs.added=='true'"
        "&&steps.push.outcome=='skipped'&&steps.state.outputs.open!='false'}}"
    )
    assert job["steps"][-2] is cleanup
    assert "-X DELETE" in cleanup["run"]


def test_the_comment_names_the_url_and_the_sha_the_preview_was_built_from() -> None:
    jobs = _preview_jobs()
    message = _compact(_step_named(_deploy_job(jobs), _POST_PREVIEW)["with"]["message"])

    assert "${{steps.deploy.outputs.url}}" in message
    assert "${{needs.plan.outputs.sha_tag}}" in message


def test_one_sticky_comment_is_posted_on_deploy_and_deleted_on_teardown() -> None:
    jobs = _preview_jobs()
    deploy = [
        step
        for step in _steps_using(_deploy_job(jobs), _STICKY_COMMENT)
        if step["name"] == _POST_PREVIEW
    ]
    teardown = _steps_using(_teardown_job(jobs), _STICKY_COMMENT)

    assert len(deploy) == 1
    assert len(teardown) == 1
    assert deploy[0]["with"]["header"] == teardown[0]["with"]["header"] == "preview"
    assert "delete" not in deploy[0]["with"]
    assert teardown[0]["with"]["delete"] is True
    for step in [deploy[0], teardown[0]]:
        assert "github.event.issue.number" in step["with"]["number"]


def test_the_deploy_builds_the_head_read_when_the_command_was_authorised() -> None:
    jobs = _preview_jobs()
    plan = jobs[_preview_plan_job(jobs)]
    env = plan["steps"][_step_index(plan, _PREVIEW_PLAN)]["env"]
    reading = _step_named(plan, "Read the PR")
    state = _step_named(_deploy_job(jobs), "Read the PR state again")

    assert _compact(env["SHA"]) == "${{steps.pr.outputs.sha||github.event.pull_request.head.sha}}"
    assert "head.sha" in reading["run"]
    assert "head.sha" not in state["run"]
    assert "--jq .state" in state["run"]
    assert _checkouts(jobs)["deploy"] == ["${{needs.plan.outputs.sha_tag}}"]


def test_a_teardown_deletes_the_service_and_every_image_then_the_label() -> None:
    job = _teardown_job(_preview_jobs())
    removal = _index_named(job, "Remove the preview label")

    assert removal > _step_index(job, "gcloud run services delete")
    assert removal > _step_index(job, "gcloud artifacts packages delete")
    assert removal > _step_index(job, _STICKY_COMMENT)


@_POSIX_ONLY
@pytest.mark.parametrize(
    ("job", "name"),
    [("teardown", "Remove the preview label"), ("deploy", "Remove the label this deploy added")],
)
@pytest.mark.parametrize(
    ("gh", "succeeds"),
    [
        ("exit 0", True),
        ('echo "gh: Label does not exist (HTTP 404)" >&2; exit 1', True),
        ('echo "gh: Server Error (HTTP 500)" >&2; exit 1', False),
    ],
)
def test_the_label_is_removed_only_after_the_service_and_images_are_deleted(
    tmp_path: Path, job: str, name: str, gh: str, succeeds: bool
) -> None:
    jobs = _preview_jobs()
    step = _step_named(_teardown_job(jobs) if job == "teardown" else _deploy_job(jobs), name)
    env = {"GH_TOKEN": "t", "REPO": _REPOSITORY, "PR": "354"}

    ran = _run_step(step, tmp_path, env=env, gh=gh)

    assert (ran.completed.returncode == 0) is succeeds
    assert ran.calls == [
        "api -X DELETE repos/transition-zero/tz-ps-composer/issues/354/labels/preview"
    ]


def test_a_closed_pr_is_torn_down_only_while_it_carries_the_label() -> None:
    jobs = _preview_jobs()
    plan = jobs[_preview_plan_job(jobs)]
    teardown = _teardown_job(jobs)

    assert (
        "github.event_name=='pull_request_target'"
        "&&contains(github.event.pull_request.labels.*.name,'preview')"
    ) in _compact(plan["if"])
    assert "github.event_name=='pull_request_target'||" in _compact(teardown["if"])
    assert "needs.plan.outputs.action=='teardown'" in _compact(teardown["if"])


def test_a_command_on_a_closed_pr_deploys_nothing() -> None:
    jobs = _preview_jobs()
    plan = jobs[_preview_plan_job(jobs)]
    reading = _step_named(plan, "Read the PR")
    env = plan["steps"][_step_index(plan, _PREVIEW_PLAN)]["env"]

    assert "state=" in reading["run"]
    assert _compact(env["STATE"]) == "${{steps.pr.outputs.state}}"
    assert '--state "$STATE"' in _run_line(plan, _PREVIEW_PLAN)
    assert "needs.authorise.outputs.accepted=='true'" in _compact(_deploy_job(jobs)["if"])


@_POSIX_ONLY
def test_a_stop_command_on_a_closed_pr_still_tears_down(tmp_path: Path) -> None:
    teardown = _teardown_job(_preview_jobs())
    env = {**_DECIDE_ENV, "MEMBERSHIP": "active", "REFUSAL": ""}

    ran = _run_step(_decide_step(), tmp_path, env=env)

    assert ran.outputs == {"accepted": "true"}
    assert "state" not in _compact(teardown["if"])
    assert "closed" not in _compact(teardown["if"])


def test_a_command_deploys_an_open_pr_draft_or_not() -> None:
    jobs = _preview_jobs()
    text = (_WORKFLOWS / "preview.yml").read_text(encoding="utf-8")

    for name, job in jobs.items():
        assert "draft" not in _compact(job.get("if", "")), name
    assert "pull_request.draft" not in text


@_POSIX_ONLY
@pytest.mark.parametrize(("state", "open_"), [("open", "true"), ("closed", "false")])
def test_a_deploy_that_starts_after_its_pr_closed_deploys_nothing(
    tmp_path: Path, state: str, open_: str
) -> None:
    job = _deploy_job(_preview_jobs())
    step = _step_named(job, "Read the PR state again")
    env = {"GH_TOKEN": "t", "REPO": _REPOSITORY, "PR": "354", "FAKE_STATE": state}

    ran = _run_step(step, tmp_path, env=env, gh='echo "$FAKE_STATE"')

    assert ran.completed.returncode == 0, ran.completed.stderr
    assert ran.outputs == {"open": open_}
    assert step["id"] == "state"
    assert _index_named(job, "Add the preview label") < _index_named(job, "Read the PR state again")
    for name in ["Build the image", "Push the image", "Deploy the service"]:
        assert _compact(_step_named(job, name).get("if", "")) == _OPEN, name
    checkout = job["steps"][_step_index(job, "actions/checkout")]
    assert _compact(checkout["if"]) == _OPEN
    assert _index_named(job, "Read the PR state again") < _step_index(job, "actions/checkout")


@pytest.mark.parametrize("action", ["deploy", "teardown"])
def test_nothing_reaches_google_cloud_until_every_variable_is_set(action: str) -> None:
    jobs = _preview_jobs()
    plan = _preview_plan_job(jobs)
    acting = [name for name, job in jobs.items() if "gcloud " in _runs(job)]
    summaries = [
        step
        for step in jobs[plan]["steps"]
        if "GITHUB_STEP_SUMMARY" in str(step.get("run", ""))
        and _compact(step.get("if"))
        == "${{steps.plan.outputs.configured!='true'&&steps.plan.outputs.action!='none'}}"
    ]

    assert acting
    for name in acting:
        assert f"needs.{plan}.outputs.configured=='true'" in _compact(jobs[name].get("if"))
    assert "needs.plan.outputs.configured=='true'" in _compact(jobs["authorise"].get("if"))
    assert summaries, "no step says in the job summary why no preview was touched"
    assert any(
        f"needs.{plan}.outputs.action=='{action}'" in _compact(jobs[name].get("if"))
        for name in acting
    )


def test_the_plan_reads_the_event_the_comment_the_pr_and_every_repository_variable() -> None:
    jobs = _preview_jobs()
    job = jobs[_preview_plan_job(jobs)]
    env = job["steps"][_step_index(job, _PREVIEW_PLAN)]["env"]

    assert _compact(env["EVENT"]) == "${{github.event_name}}"
    assert _compact(env["PR"]) == _PR_NUMBER
    assert _compact(env["REPOSITORY"]) == "${{github.repository}}"
    assert _compact(env["HEAD_REPOSITORY"]) == "${{steps.pr.outputs.head_repository}}"
    assert (
        set(env)
        == {
            "EVENT",
            "COMMENT",
            "PR",
            "SHA",
            "STATE",
            "HEAD_REPOSITORY",
            "REPOSITORY",
        }
        | _PREVIEW_VARIABLES
    )
    for variable in _PREVIEW_VARIABLES:
        assert _compact(env[variable]) == f"${{{{vars.{variable}}}}}"


def test_a_closed_pr_run_checks_out_no_pr_code() -> None:
    jobs = _preview_jobs()
    checkouts = _checkouts(jobs)
    text = (_WORKFLOWS / "preview.yml").read_text(encoding="utf-8")

    assert checkouts["plan"] == ["${{github.sha}}"]
    assert checkouts["teardown"] == []
    assert checkouts["authorise"] == []
    assert "refs/pull/" not in text.split("\non:\n")[1]
    assert "head.ref" not in text
    for name, job in jobs.items():
        for step in job["steps"]:
            for key in ["run", "with", "env"]:
                assert "./" not in str(step.get(key, "")).replace("ci_scripts/", ""), (name, step)
    for step in _teardown_job(jobs)["steps"]:
        assert "github.event.pull_request.head" not in str(step), step


def test_the_plan_script_runs_from_the_workflow_commit_not_the_pr_head() -> None:
    jobs = _preview_jobs()
    plan = jobs[_preview_plan_job(jobs)]
    deploy = _deploy_job(jobs)

    assert _checkouts(jobs)["plan"] == ["${{github.sha}}"]
    assert _step_index(plan, "actions/checkout") < _step_index(plan, _PREVIEW_PLAN)
    assert _step_named(deploy, _OUTPUT_CHECK) is deploy["steps"][0]
    assert _step_index(deploy, "actions/checkout") > 0
    for name, refs in _checkouts(jobs).items():
        if name != "deploy":
            assert refs in ([], ["${{github.sha}}"]), name


@_POSIX_ONLY
def test_a_pr_from_a_fork_is_not_deployed(tmp_path: Path) -> None:
    jobs = _preview_jobs()
    plan = jobs[_preview_plan_job(jobs)]
    env = {**_DECIDE_ENV, "MEMBERSHIP": "active", "REFUSAL": "fork"}

    ran = _run_step(_decide_step(), tmp_path, env=env)

    assert '--head-repository "$HEAD_REPOSITORY"' in _run_line(plan, _PREVIEW_PLAN)
    assert '--repository "$REPOSITORY"' in _run_line(plan, _PREVIEW_PLAN)
    assert ran.outputs == {"accepted": "false"}
    assert "a PR from a fork is not deployed" in ran.summary


def _header() -> str:
    text = (_WORKFLOWS / "preview.yml").read_text(encoding="utf-8")
    comments = [line[1:] for line in text.split("\non:\n")[0].splitlines() if line.startswith("#")]
    return "\n".join(comments)


def test_the_setup_commands_admit_only_preview_yml_on_main() -> None:
    header = _header()
    condition = re.findall(r'--attribute-condition\s+"([^"]*)"', header)

    assert [_compact(each) for each in condition] == [
        _compact(
            "assertion.repository == 'transition-zero/tz-ps-composer' && "
            "assertion.job_workflow_ref == "
            "'transition-zero/tz-ps-composer/.github/workflows/preview.yml@refs/heads/main'"
        )
    ]
    assert "refs/pull/" not in header
    for named in [
        "GitHub App",
        "Members: read",
        "`preview`",
        "only `main`",
        "PREVIEW_APP_CLIENT_ID",
        "PREVIEW_APP_PRIVATE_KEY",
        "software-team",
    ]:
        assert named in header


def test_codeowners_gives_the_preview_workflow_and_plan_script_to_software_team() -> None:
    owned = {".github/workflows/preview.yml": None, "backend/ci_scripts/preview_plan.py": None}
    lines = [
        line.split()
        for line in _CODEOWNERS.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    ]

    for path in owned:
        owners = [
            fields[1:]
            for fields in lines
            if fnmatch.fnmatch(path, fields[0].lstrip("/"))
            or (fields[0].endswith("/") and path.startswith(fields[0].lstrip("/")))
        ]
        assert owners, path
        assert owners[-1] == [_TEAM], path


def test_every_event_the_preview_runs_on_is_one_the_plan_accepts() -> None:
    for event in _triggers(_load("preview.yml")):
        completed = subprocess.run(
            [sys.executable, str(_PLAN_SCRIPT), "--event", event, "--pr", "1", "--sha", "a" * 40],
            capture_output=True,
            text=True,
            check=False,
        )
        assert completed.returncode == 0, completed.stderr


_OUTPUT_CHECK = "Refuse a plan that names another PR's preview"
_COMMENT_FOR = {"deploy": "/preview", "teardown": "/preview stop"}
# Every plan output a job acts on once it holds Google credentials, each with a value an
# edited plan script could print to aim that job at something other than PR 354's preview,
# or to take the opposite action to the one its event asks for.
_TAMPERED_OUTPUTS = {
    "action": "none",
    "service": "tz-ps-composer-pr-355",
    "repository": "other-repository",
    "package": "tz-ps-composer-pr-355",
    "image": "europe-west4-docker.pkg.dev/model-builder-dev/tz-ps-composer/tz-ps-composer-pr-355",
    "pr_tag": "pr-355",
    "sha_tag": "main",
    "runtime_service_account": "other@model-builder-dev.iam.gserviceaccount.com",
    "iap_service_agent": "service-987654321@gcp-sa-iap.iam.gserviceaccount.com",
    "access_member": "allUsers",
}
_CHECKED_OUTPUTS = list(_TAMPERED_OUTPUTS)


def _output_check_steps() -> dict[str, dict[str, Any]]:
    jobs = _preview_jobs()
    steps: dict[str, dict[str, Any]] = {}
    for name in ["deploy", "teardown"]:
        named = [step for step in jobs[name]["steps"] if step.get("name") == _OUTPUT_CHECK]
        assert len(named) == 1, f"expected one step named {_OUTPUT_CHECK!r} in {name}"
        steps[name] = named[0]
    return steps


def _planned_outputs(event: str = "issue_comment", comment: str = "/preview") -> dict[str, str]:
    completed = subprocess.run(
        [
            sys.executable,
            str(_PLAN_SCRIPT),
            *("--event", event, f"--comment={comment}", "--pr", "354", "--sha", "a" * 40),
            *("--state", "open", "--head-repository", _REPOSITORY, "--repository", _REPOSITORY),
            *("--project", "model-builder-dev", "--region", "europe-west4"),
            "--workload-identity-provider",
            "projects/123456789/locations/global/workloadIdentityPools/github/providers/tz",
            *("--service-account", "deployer@model-builder-dev.iam.gserviceaccount.com"),
            *("--access-domain", "transitionzero.org"),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return dict(line.split("=", 1) for line in completed.stdout.splitlines())


def _run_output_check(
    step: dict[str, Any],
    outputs: dict[str, str],
    *,
    event: str = "issue_comment",
    comment: str = "/preview",
) -> subprocess.CompletedProcess[str]:
    environment = {
        "PATH": os.environ["PATH"],
        "EVENT": event,
        "COMMENT": comment,
        "PR": "354",
        "GCP_PROJECT_ID": "model-builder-dev",
        "GCP_REGION": "europe-west4",
        "GCP_WORKLOAD_IDENTITY_PROVIDER": (
            "projects/123456789/locations/global/workloadIdentityPools/github/providers/tz"
        ),
        "PREVIEW_ACCESS_DOMAIN": "transitionzero.org",
        **{output.upper(): outputs[output] for output in _CHECKED_OUTPUTS},
    }
    return subprocess.run(
        ["bash", "-c", step["run"]],
        env=environment,
        capture_output=True,
        text=True,
        check=False,
    )


def test_the_output_check_is_the_first_step_of_each_job_that_holds_credentials() -> None:
    jobs = _preview_jobs()
    steps = _output_check_steps()

    assert len({step["run"] for step in steps.values()}) == 1
    for name, step in steps.items():
        assert jobs[name]["steps"][0]["name"] == _OUTPUT_CHECK
        assert step["env"]["EVENT"] == "${{ github.event_name }}"
        assert step["env"]["COMMENT"] == "${{ github.event.comment.body }}"
        assert (
            step["env"]["PR"]
            == "${{ github.event.issue.number || github.event.pull_request.number }}"
        )
        for output in _CHECKED_OUTPUTS:
            assert step["env"][output.upper()] == f"${{{{ needs.plan.outputs.{output} }}}}"


@_POSIX_ONLY
@pytest.mark.parametrize("job", ["deploy", "teardown"])
def test_the_output_check_accepts_the_outputs_the_plan_script_builds(job: str) -> None:
    comment = _COMMENT_FOR[job]

    completed = _run_output_check(
        _output_check_steps()[job], _planned_outputs(comment=comment), comment=comment
    )

    assert completed.returncode == 0, completed.stderr


@_POSIX_ONLY
def test_the_output_check_accepts_a_close_only_as_a_teardown() -> None:
    steps = _output_check_steps()
    closed = _planned_outputs("pull_request_target", comment="")

    for step in steps.values():
        accepted = _run_output_check(step, closed, event="pull_request_target", comment="")
        deploying = _run_output_check(
            step, {**closed, "action": "deploy"}, event="pull_request_target", comment=""
        )
        assert accepted.returncode == 0, accepted.stderr
        assert deploying.returncode != 0


@_POSIX_ONLY
@pytest.mark.parametrize("job", ["deploy", "teardown"])
@pytest.mark.parametrize("output", _CHECKED_OUTPUTS)
def test_the_output_check_refuses_an_output_not_built_from_the_pr_number(
    job: str, output: str
) -> None:
    comment = _COMMENT_FOR[job]
    outputs = {**_planned_outputs(comment=comment), output: _TAMPERED_OUTPUTS[output]}

    completed = _run_output_check(_output_check_steps()[job], outputs, comment=comment)

    assert completed.returncode != 0
    assert f"{output}=" in completed.stderr


_COMMENTS = [
    "/preview",
    "/preview\n",
    "  /preview stop  ",
    "\t/preview stop\r\n\v\f",
    "",
    "/Preview",
    "/preview now",
    "/preview  stop",
    "> /preview",
    "/preview\necho injected",
    " /preview",
    " /preview stop",
    "/preview ",
]


@_POSIX_ONLY
@pytest.mark.parametrize("comment", _COMMENTS)
def test_the_output_check_and_the_plan_agree_on_what_is_a_command(comment: str) -> None:
    planned = _planned_outputs(comment=comment)["action"]
    steps = _output_check_steps()

    for job, action in [("deploy", "deploy"), ("teardown", "teardown")]:
        outputs = {**_planned_outputs(comment="/preview"), "action": action}
        completed = _run_output_check(steps[job], outputs, comment=comment)
        assert (completed.returncode == 0) is (planned == action), (comment, job)


@pytest.mark.parametrize("name", ["deploy", "teardown"])
def test_google_credentials_come_only_from_workload_identity_federation(name: str) -> None:
    job = _preview_jobs()[name]
    auth = _steps_using(job, "google-github-actions/auth")

    assert job["permissions"]["id-token"] == "write"
    assert len(auth) == 1
    assert set(auth[0]["with"]) == {"workload_identity_provider", "service_account"}
    assert (
        _compact(auth[0]["with"]["workload_identity_provider"])
        == "${{vars.GCP_WORKLOAD_IDENTITY_PROVIDER}}"
    )
    assert _compact(auth[0]["with"]["service_account"]) == "${{vars.GCP_SERVICE_ACCOUNT}}"


def test_the_image_is_built_before_the_job_holds_google_credentials() -> None:
    jobs = _preview_jobs()
    job = jobs[_job_running(jobs, "docker build")]

    assert _step_index(job, "docker build") < _step_index(job, "google-github-actions/auth")


def test_the_pr_head_is_built_from_the_root_with_its_pr_version_and_pushed_with_both_tags() -> None:
    jobs = _preview_jobs()
    plan = _preview_plan_job(jobs)
    job = jobs[_job_running(jobs, "docker build")]
    build = _run_line(job, "docker build")
    env = job["steps"][_step_index(job, "docker build")]["env"]
    checkout = _steps_using(job, "actions/checkout")

    assert _compact(checkout[0]["with"]["ref"]) == "${{needs.plan.outputs.sha_tag}}"
    assert '--build-arg VERSION="$VERSION"' in build
    assert '-t "$IMAGE:$PR_TAG"' in build
    assert '-t "$IMAGE:$SHA_TAG"' in build
    assert build.endswith(" .")
    for key, output in {
        "VERSION": "version",
        "IMAGE": "image",
        "PR_TAG": "pr_tag",
        "SHA_TAG": "sha_tag",
    }.items():
        assert _compact(env[key]) == f"${{{{needs.{plan}.outputs.{output}}}}}"
    assert 'docker push --all-tags "$IMAGE"' in _runs(job)


def test_the_service_runs_one_seeded_4gib_1cpu_instance_at_most_with_cpu_outside_requests() -> None:
    jobs = _preview_jobs()
    deploy = _run_line(jobs[_job_running(jobs, "gcloud run deploy")], "gcloud run deploy")

    for flag in [
        'gcloud run deploy "$SERVICE"',
        '--image "$IMAGE:$SHA_TAG"',
        '--service-account "$RUNTIME_SERVICE_ACCOUNT"',
        "--max-instances 1",
        "--min-instances 0",
        "--memory 4Gi",
        "--cpu 1",
        "--no-cpu-throttling",
        "--set-env-vars TZ_PS_COMPOSER_SEED=1",
    ]:
        assert flag in deploy


def test_a_preview_requires_sign_in_through_iap() -> None:
    jobs = _preview_jobs()
    deploy = _run_line(jobs[_job_running(jobs, "gcloud run deploy")], "gcloud run deploy")

    assert "--no-allow-unauthenticated" in deploy
    assert re.search(r"--iap(?![\w-])", deploy)
    for name, job in jobs.items():
        assert not re.search(r"(?<![\w-])--allow-unauthenticated", _runs(job)), name
        assert "--no-iap" not in _runs(job), name
        assert "allUsers" not in _runs(job), name
        assert "allAuthenticatedUsers" not in _runs(job), name


def test_only_iap_may_invoke_the_service_and_only_the_access_domain_may_pass_iap() -> None:
    jobs = _preview_jobs()
    plan = _preview_plan_job(jobs)
    job = jobs[_job_running(jobs, "gcloud run deploy")]
    invoker = _run_line(job, "gcloud run services add-iam-policy-binding")
    accessor = _run_line(job, "gcloud iap web add-iam-policy-binding")
    invoking = _step_index(job, "gcloud run services add-iam-policy-binding")
    accessing = _step_index(job, "gcloud iap web add-iam-policy-binding")
    invoker_env = job["steps"][invoking]["env"]
    accessor_env = job["steps"][accessing]["env"]

    assert 'gcloud run services add-iam-policy-binding "$SERVICE"' in invoker
    assert '--member "serviceAccount:$IAP_SERVICE_AGENT"' in invoker
    assert "--role roles/run.invoker" in invoker
    assert '--member "$ACCESS_MEMBER"' in accessor
    assert "--role roles/iap.httpsResourceAccessor" in accessor
    assert "--resource-type cloud-run" in accessor
    assert '--service "$SERVICE"' in accessor
    assert (
        _compact(invoker_env["IAP_SERVICE_AGENT"])
        == f"${{{{needs.{plan}.outputs.iap_service_agent}}}}"
    )
    assert _compact(accessor_env["ACCESS_MEMBER"]) == f"${{{{needs.{plan}.outputs.access_member}}}}"
    assert accessing < _index_named(job, _POST_PREVIEW)


def test_the_comment_says_to_sign_in_with_the_access_domain_and_when_data_is_lost() -> None:
    jobs = _preview_jobs()
    job = jobs[_job_running(jobs, "gcloud run deploy")]
    message = _step_named(job, _POST_PREVIEW)["with"]["message"]

    assert "Sign in with your" in message
    assert "${{ vars.PREVIEW_ACCESS_DOMAIN }}" in message
    assert "15 minutes" in message
    assert "proxy" not in message


def test_a_teardown_deletes_the_service_and_every_image_of_the_pr() -> None:
    job = _teardown_job(_preview_jobs())

    assert 'gcloud run services delete "$SERVICE"' in _run_line(job, "gcloud run services delete")
    assert 'gcloud artifacts packages delete "$PACKAGE"' in _run_line(
        job, "gcloud artifacts packages delete"
    )


@pytest.mark.parametrize(
    "delete", ["gcloud run services delete", "gcloud artifacts packages delete"]
)
def test_a_teardown_skips_only_what_is_not_found_and_fails_on_any_other_error(
    delete: str,
) -> None:
    job = _teardown_job(_preview_jobs())

    step = next(step for step in job["steps"] if delete in step.get("run", ""))

    assert "2>&1" in step["run"]
    assert "NOT_FOUND|cannot find|not found" in step["run"]
    assert "exit 1" in step["run"]


@_POSIX_ONLY
@pytest.mark.parametrize(
    ("state", "refusal", "outcome"),
    [
        ("active", "", "accepted"),
        ("pending", "", "refused"),
        ("none", "", "refused"),
        ("", "", "failed"),
        ("maintainer", "", "failed"),
        ("", "closed", "failed"),
        ("active", "closed", "refused"),
        ("active", "fork", "refused"),
        ("active", "weird-new-reason", "refused"),
    ],
)
def test_the_membership_decision_accepts_only_active_with_no_refusal(
    tmp_path: Path, state: str, refusal: str, outcome: str
) -> None:
    env = {**_DECIDE_ENV, "MEMBERSHIP": state, "REFUSAL": refusal}

    ran = _run_step(_decide_step(), tmp_path, env=env)

    assert (ran.completed.returncode != 0) is (outcome == "failed"), ran.completed.stderr
    assert ran.outputs.get("accepted") == {"accepted": "true", "refused": "false"}.get(outcome)
    assert any("content=eyes" in call for call in ran.calls) is (outcome == "accepted")
    if refusal == "weird-new-reason" and state == "active":
        assert "weird-new-reason" in ran.summary


def test_the_membership_lookup_cannot_fail_silently() -> None:
    authorise = _preview_jobs()["authorise"]
    lookup = _lookup_step()

    assert lookup["id"] == "membership"
    assert "continue-on-error" not in lookup
    assert "continue-on-error" not in authorise
    assert _compact(_decide_step()["env"]["MEMBERSHIP"]) == "${{steps.membership.outputs.state}}"
    assert [step["id"] for step in authorise["steps"] if step.get("id") == "membership"] == [
        "membership"
    ]


def test_the_plan_script_runs_in_isolated_mode() -> None:
    jobs = _preview_jobs()
    plan = jobs[_preview_plan_job(jobs)]

    assert "python3 -I backend/ci_scripts/preview_plan.py " in _run_line(plan, _PREVIEW_PLAN)


def test_codeowners_owns_itself() -> None:
    lines = [
        line.split()
        for line in _CODEOWNERS.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    ]
    owners = [fields[1:] for fields in lines if fields[0].lstrip("/") == ".github/CODEOWNERS"]

    assert owners
    assert owners[-1] == [_TEAM]


_TEARDOWN_STEPS = [
    "Delete the service",
    "Delete the PR's images",
    "Delete the preview comment",
    "Remove the preview label",
]
_CLOSED_COMMENT = (
    "The preview was not deployed: this PR closed before the deploy started, "
    "so its preview has been removed."
)


def test_a_deploy_that_finds_its_pr_closed_tears_the_preview_down() -> None:
    jobs = _preview_jobs()
    deploy, teardown = _deploy_job(jobs), _teardown_job(jobs)
    credentials = _index_named(deploy, "Set up gcloud")

    for name in _TEARDOWN_STEPS:
        closed = {key: value for key, value in _step_named(deploy, name).items() if key != "if"}
        assert closed == _step_named(teardown, name), name
        assert _compact(_step_named(deploy, name)["if"]) == _CLOSED, name
        assert _index_named(deploy, name) > credentials
    for name in ["Authenticate to Google Cloud", "Set up gcloud"]:
        assert "if" not in _step_named(deploy, name)
    assert _index_named(deploy, "Delete the service") < _index_named(
        deploy, "Delete the PR's images"
    )
    assert _index_named(deploy, "Delete the PR's images") < _index_named(
        deploy, "Delete the preview comment"
    )
    assert _index_named(deploy, "Delete the preview comment") < _index_named(
        deploy, "Remove the preview label"
    )
    assert _compact(_steps_using(deploy, "actions/checkout")[0]["if"]) == _OPEN
    assert _compact(_step_named(deploy, "Build the image")["if"]) == _OPEN


@_POSIX_ONLY
def test_a_deploy_that_finds_its_pr_closed_marks_the_command_confused_and_says_why(
    tmp_path: Path,
) -> None:
    job = _deploy_job(_preview_jobs())
    confused = _step_named(job, "Mark the command confused")
    saying = _step_named(job, "Say the preview was not deployed")
    env = {"GH_TOKEN": "t", "REPO": _REPOSITORY, "COMMENT_ID": "9", "PR": "354"}

    (tmp_path / "a").mkdir()
    (tmp_path / "b").mkdir()
    reacted = _run_step(confused, tmp_path / "a", env=env)
    said = _run_step(saying, tmp_path / "b", env=env)

    assert reacted.calls == [
        "api -X POST repos/transition-zero/tz-ps-composer/issues/comments/9/reactions "
        "-f content=confused"
    ]
    assert said.calls == [
        "api -X POST repos/transition-zero/tz-ps-composer/issues/354/comments "
        f"-f body={_CLOSED_COMMENT}"
    ]
    assert "closed before the deploy" in said.summary
    for step in [confused, saying]:
        assert _compact(step["if"]) == _CLOSED
    assert _index_named(job, "Remove the preview label") < _index_named(job, confused["name"])
    assert _index_named(job, confused["name"]) < _index_named(job, saying["name"])
    closed_runs = "".join(
        str(step.get("run", "")) for step in job["steps"] if _compact(step.get("if", "")) == _CLOSED
    )
    assert "content=rocket" not in closed_runs
    assert _compact(_step_named(job, "Mark the command done")["if"]) == _OPEN


_DESKTOP = "./.github/workflows/desktop.yml"
_ELECTRON_BUILDER = Path(__file__).parents[2] / "desktop" / "electron-builder.yml"
_DESKTOP_FILES = [
    "desktop/release/*.exe",
    "desktop/release/*.exe.blockmap",
    "desktop/release/*.dmg",
    "desktop/release/*.dmg.blockmap",
    "desktop/release/*.AppImage",
    "desktop/release/latest*.yml",
    "desktop/release/nightly*.yml",
]
_EVERY_OS = ["windows-latest", "ubuntu-22.04", "macos-self-hosted"]
_CHANNEL_CHECK = "Check the update metadata is for this version's channel"


def _desktop_caller(jobs: dict[str, Any]) -> str:
    named = [name for name, job in jobs.items() if job.get("uses") == _DESKTOP]
    assert len(named) == 1, f"expected one job calling desktop.yml, found {named}"
    return named[0]


def _package_job() -> dict[str, Any]:
    job: dict[str, Any] = _load("desktop.yml")["jobs"]["package"]
    return job


def _desktop_upload() -> dict[str, Any]:
    uploads = [
        step for step in _steps_using(_package_job(), "actions/upload-artifact") if "if" not in step
    ]
    assert len(uploads) == 1, uploads
    return uploads[0]


def _run_in(script: str, cwd: Path, env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", script],
        cwd=cwd,
        env={"PATH": os.environ["PATH"], **env},
        capture_output=True,
        text=True,
        check=False,
    )


def test_the_desktop_build_can_be_called_with_the_versions_it_stamps() -> None:
    inputs = _triggers(_load("desktop.yml"))["workflow_call"]["inputs"]

    assert {name: (spec["type"], spec.get("required", False)) for name, spec in inputs.items()} == {
        "version": ("string", True),
        "wheel_version": ("string", True),
        "macos": ("boolean", False),
    }
    assert inputs["macos"]["default"] is True


def test_the_desktop_app_and_its_payload_carry_the_versions_the_caller_names() -> None:
    job = _package_job()

    assert _compact(job["env"]["APP_VERSION"]) == "${{inputs.version}}"
    assert _compact(job["env"]["WHEEL_VERSION"]) == "${{inputs.wheel_version}}"
    assert '${WHEEL_VERSION:+--version "$WHEEL_VERSION"}' in _run_line(job, "scripts/payload.ts")
    assert '${APP_VERSION:+-c.extraMetadata.version="$APP_VERSION"}' in _run_line(
        job, "pnpm package"
    )


def test_the_macos_app_is_left_out_only_when_a_caller_asks() -> None:
    matrix = _compact(_package_job()["strategy"]["matrix"]["os"])

    assert matrix == _compact(
        "${{ fromJSON((github.event_name == 'push' || github.event_name == 'pull_request'"
        " && github.event.pull_request.head.repo.full_name == github.repository"
        ' || inputs.macos) && \'["windows-latest", "ubuntu-22.04", "macos-self-hosted"]\''
        ' || \'["windows-latest", "ubuntu-22.04"]\') }}'
    )


def test_the_desktop_build_keeps_its_installers_blockmaps_and_update_metadata() -> None:
    upload = _desktop_upload()

    assert upload["with"]["path"].split() == _DESKTOP_FILES
    assert upload["with"]["if-no-files-found"] == "error"


def test_the_desktop_build_keeps_its_files_only_once_the_app_passed_its_smoke_test() -> None:
    job = _package_job()
    smoke = _step_index(job, "--project app")

    assert job["steps"].index(_desktop_upload()) > smoke
    assert _index_named(job, _CHANNEL_CHECK) < smoke


def test_the_macos_app_is_not_opened_on_the_self_hosted_mac() -> None:
    job = _package_job()
    smoke = job["steps"][_step_index(job, "--project app")]

    assert smoke["if"] == "runner.os != 'macOS'"


def test_the_update_metadata_is_named_for_the_channel_in_the_version() -> None:
    config = yaml.safe_load(_ELECTRON_BUILDER.read_text(encoding="utf-8"))

    assert config["publish"] == {
        "provider": "github",
        "owner": "transition-zero",
        "repo": "tz-ps-composer",
        "channel": "${channel}",
    }


@_POSIX_ONLY
@pytest.mark.parametrize(
    ("version", "files", "passes"),
    [
        ("0.1.0", {"latest.yml": "0.1.0", "latest-mac.yml": "0.1.0"}, True),
        ("0.1.1-nightly.20261020", {"nightly-linux.yml": "0.1.1-nightly.20261020"}, True),
        ("0.1.1-nightly.20261020", {"latest-linux.yml": "0.1.1-nightly.20261020"}, False),
        ("0.1.0", {"nightly.yml": "0.1.0"}, False),
        ("0.1.0", {"latest.yml": "0.0.0"}, False),
        ("0.1.0", {}, False),
    ],
)
def test_a_desktop_build_without_update_metadata_for_its_channel_fails(
    tmp_path: Path, version: str, files: dict[str, str], passes: bool
) -> None:
    release = tmp_path / "release"
    release.mkdir()
    (release / "builder-debug.yml").write_text(f"version: {version}\n", encoding="utf-8")
    for name, written in files.items():
        (release / name).write_text(f"version: {written}\nfiles: []\n", encoding="utf-8")

    github_env = tmp_path / "github_env"
    github_env.touch()

    completed = _run_in(
        _step_named(_package_job(), _CHANNEL_CHECK)["run"],
        tmp_path,
        {"APP_VERSION": version, "GITHUB_ENV": str(github_env)},
    )

    assert (completed.returncode == 0) == passes, completed.stdout + completed.stderr
    expected = f"CHANNEL={'nightly' if 'nightly' in version else 'latest'}\n" if passes else ""
    assert github_env.read_text(encoding="utf-8") == expected


@pytest.mark.parametrize("workflow", _PUBLISHING_WORKFLOWS)
def test_the_desktop_app_is_built_only_once_the_wheel_built(workflow: str) -> None:
    jobs = _load(workflow)["jobs"]
    builders = {name for name, job in jobs.items() if job.get("uses") == _BUILD_WHEEL}

    assert builders <= _ancestors(jobs, _desktop_caller(jobs))


@pytest.mark.parametrize("workflow", _PUBLISHING_WORKFLOWS)
def test_nothing_is_released_unless_every_desktop_build_passed(workflow: str) -> None:
    jobs = _load(workflow)["jobs"]

    for name in _publishing_jobs(jobs):
        assert _desktop_caller(jobs) in _ancestors(jobs, name)


@pytest.mark.parametrize("workflow", _PUBLISHING_WORKFLOWS)
def test_a_dry_run_still_builds_the_desktop_app(workflow: str) -> None:
    jobs = _load(workflow)["jobs"]

    assert "dry_run" not in _compact(jobs[_desktop_caller(jobs)].get("if", ""))


@pytest.mark.parametrize("workflow", _PUBLISHING_WORKFLOWS)
def test_the_release_carries_every_desktop_file_beside_the_wheel(workflow: str) -> None:
    jobs = _load(workflow)["jobs"]
    publish = _job_running(jobs, "gh release create")
    downloads = [
        step["with"]
        for step in _steps_using(jobs[publish], "actions/download-artifact")
        if "pattern" in step["with"]
    ]
    create = _run_line(jobs[publish], "gh release create")

    assert downloads == [{"pattern": "desktop-app-*", "merge-multiple": True, "path": "desktop"}]
    assert fnmatch.fnmatch(_desktop_upload()["with"]["name"], "desktop-app-*")
    assert "dist/* desktop/*" in create


def test_a_release_builds_the_desktop_app_on_every_platform() -> None:
    jobs = _load("release.yml")["jobs"]
    version = _job_running(jobs, "next_version.py")
    call = jobs[_desktop_caller(jobs)]

    assert {key: _compact(value) for key, value in call["with"].items()} == {
        "version": f"${{{{needs.{version}.outputs.version}}}}",
        "wheel_version": f"${{{{needs.{version}.outputs.version}}}}",
    }


def test_a_nightly_builds_the_desktop_app_as_its_tag_and_macos_as_planned() -> None:
    jobs = _load("nightly-release.yml")["jobs"]
    plan = _job_running(jobs, "ci_scripts/nightly_release.py")
    call = jobs[_desktop_caller(jobs)]

    assert {key: _compact(value) for key, value in call["with"].items()} == {
        "version": f"${{{{needs.{plan}.outputs.app_version}}}}",
        "wheel_version": f"${{{{needs.{plan}.outputs.version}}}}",
        "macos": "${{needs.mac.outputs.online=='true'}}",
    }
    assert f"needs.{plan}.outputs.skip!='true'" in _compact(call["if"])
    assert _compact(jobs[plan]["outputs"]["app_version"]) == "${{steps.plan.outputs.app_version}}"


def test_a_nightly_builds_the_macos_app_whenever_the_self_hosted_mac_is_online() -> None:
    jobs = _load("nightly-release.yml")["jobs"]
    mac = jobs["mac"]
    [check] = mac["steps"]

    assert _compact(mac["outputs"]["online"]) == "${{steps.check.outputs.online}}"
    assert "mac" in jobs[_desktop_caller(jobs)]["needs"]
    assert "if" not in check
    assert _compact(check["env"]["GH_TOKEN"]) == "${{secrets.RUNNER_STATUS_TOKEN}}"
    assert 'select(.status == "online")' in check["run"]
    assert 'select(["self-hosted", "macOS", "ARM64"] - [.labels[].name] == [])' in check["run"]
    assert 'echo "online=true" >> "$GITHUB_OUTPUT"' in check["run"]
    assert 'echo "online=false" >> "$GITHUB_OUTPUT"' in check["run"]


_BACKEND_TESTS = "./.github/workflows/backend-tests.yml"


def _test_legs(jobs: dict[str, Any]) -> dict[str, str]:
    return {
        name: job["with"]["os"] for name, job in jobs.items() if job.get("uses") == _BACKEND_TESTS
    }


def test_a_nightly_tests_the_backend_on_linux_windows_and_the_mac() -> None:
    jobs = _load("nightly-release.yml")["jobs"]

    assert sorted(_test_legs(jobs).values()) == [
        "macos-self-hosted",
        "ubuntu-latest",
        "windows-latest",
    ]


def test_a_nightly_checks_the_mac_before_its_tests_and_tests_it_only_when_online() -> None:
    jobs = _load("nightly-release.yml")["jobs"]
    [mac_leg] = [name for name, os in _test_legs(jobs).items() if os == "macos-self-hosted"]
    plan = _job_running(jobs, "ci_scripts/nightly_release.py")

    assert _needs(jobs["mac"]) == [plan]
    assert "mac" in _needs(jobs[mac_leg])
    assert _compact(jobs[mac_leg]["if"]) == "${{needs.mac.outputs.online=='true'}}"


def test_nothing_is_built_unless_every_test_leg_passed() -> None:
    jobs = _load("nightly-release.yml")["jobs"]
    [builder] = [name for name, job in jobs.items() if job.get("uses") == _BUILD_WHEEL]
    condition = _compact(jobs[builder]["if"])

    assert set(_test_legs(jobs)) <= set(_needs(jobs[builder]))
    # Without a status function the implicit success() holds: a failed or skipped leg,
    # the Mac's when it is offline, skips the build.
    for status in ["always()", "failure()", "cancelled()", ".result"]:
        assert status not in condition


def test_a_failing_night_files_its_issue_only_from_a_real_run_on_main_that_ran() -> None:
    jobs = _load("nightly-release.yml")["jobs"]
    plan = _job_running(jobs, "ci_scripts/nightly_tests_issue.py")
    job = jobs[plan]
    condition = _compact(job["if"])

    assert set(_test_legs(jobs)) | {"mac"} <= set(_needs(job))
    assert condition.startswith("${{!cancelled()&&")
    assert "github.ref=='refs/heads/main'" in condition
    assert "!inputs.dry_run" in condition
    assert "needs.plan.outputs.skip!='true'" in condition
    assert job["permissions"] == {"contents": "read", "issues": "write"}
    assert all(
        "issues" not in other.get("permissions", {}) for name, other in jobs.items() if name != plan
    )


@pytest.mark.parametrize(
    ("label", "os"), [("windows", "windows-latest"), ("macos", "macos-self-hosted")]
)
def test_a_labelled_pr_adds_its_platforms_leg_through_the_one_test_definition(
    label: str, os: str
) -> None:
    jobs = _load("backend.yml")["jobs"]
    [name] = [name for name, leg_os in _test_legs(jobs).items() if leg_os == os]
    condition = _compact(jobs[name]["if"])

    assert f"contains(github.event.pull_request.labels.*.name,'{label}')" in condition
    assert f"(github.event.action!='labeled'||github.event.label.name=='{label}')" in condition
    assert "github.event.pull_request.head.repo.full_name==github.repository" in condition
    assert "(!github.event.pull_request.draft||github.event.pull_request.base.ref=='main')" in (
        condition
    )
    assert "calliope_python" not in jobs[name]["with"]
    assert all("pytest" not in _runs(job) for job in jobs.values())
