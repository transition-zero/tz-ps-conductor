from __future__ import annotations

from pathlib import Path
from typing import Any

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
