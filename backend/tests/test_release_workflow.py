from __future__ import annotations

import fnmatch
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
import yaml
from tz_ps_testing.paths import REPOSITORY

_WORKFLOWS = Path(__file__).parents[2] / ".github" / "workflows"
_BUILD_WHEEL = "./.github/workflows/build-wheel.yml"
_PUBLISHING_WORKFLOWS = ["release.yml", "nightly-release.yml"]
_POSIX_ONLY = pytest.mark.skipif(
    sys.platform == "win32", reason="the steps are bash scripts that only run on ubuntu-latest"
)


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


def test_a_release_is_dispatched_with_a_bump_a_pre_release_label_and_an_opt_in_dry_run() -> None:
    inputs = _triggers(_load("release.yml"))["workflow_dispatch"]["inputs"]

    assert inputs["bump"]["type"] == "choice"
    assert inputs["bump"]["options"] == ["major", "minor", "patch"]
    assert inputs["prerelease"]["type"] == "choice"
    assert inputs["prerelease"]["options"] == ["none", "rc", "beta"]
    assert inputs["prerelease"]["default"] == "none"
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
def test_nothing_is_released_unless_the_wheel_and_each_installer_has_an_sbom(
    workflow: str,
) -> None:
    jobs = _load(workflow)["jobs"]
    steps = jobs[_job_running(jobs, "gh release create")]["steps"]
    runs = [str(step.get("run", "")) for step in steps]
    check = next(i for i, run in enumerate(runs) if "sbom.py check" in run)
    create = next(i for i, run in enumerate(runs) if "gh release create" in run)

    assert check < create
    assert '"$RUNNER_TEMP/release"/dist/*' in runs[check]
    assert '"$RUNNER_TEMP/release"/desktop/*' in runs[check]


_WHEEL_ARTIFACT = "tz-ps-conductor-${{ inputs.version }}"
_SBOM_ARTIFACT = "tz-ps-conductor-${{ inputs.version }}-sbom"


def test_the_wheel_sbom_is_kept_apart_from_the_files_pypi_uploads() -> None:
    # The pypi job uploads every file of the wheel artifact and runs no step of its own,
    # and twine refuses a `.cdx.json` as an unknown distribution format.
    makefile = (REPOSITORY / "backend" / "Makefile").read_text(encoding="utf-8")
    recipe = makefile.split("\nrelease-sbom:", 1)[1].split("\n\n", 1)[0]
    steps = _load("build-wheel.yml")["jobs"]["build"]["steps"]
    uploads = {
        step["with"]["name"]: step["with"]["path"]
        for step in steps
        if str(step.get("uses", "")).startswith("actions/upload-artifact")
    }

    assert "--output 'build/release/sbom/" in recipe
    assert uploads[_WHEEL_ARTIFACT] == "backend/build/release/dist/"
    assert uploads[_SBOM_ARTIFACT] == "backend/build/release/sbom/"


@pytest.mark.parametrize("workflow", _PUBLISHING_WORKFLOWS)
def test_a_github_release_takes_the_wheel_sbom_beside_the_wheel(workflow: str) -> None:
    jobs = _load(workflow)["jobs"]
    downloads = {
        _compact(step["with"]["name"]): step["with"]["path"]
        for step in _steps_using(jobs[_job_running(jobs, "gh release create")], _DOWNLOAD_ARTIFACT)
        if "name" in step["with"]
    }
    version = "${{needs.plan.outputs.version}}"

    assert downloads[f"tz-ps-conductor-{version}-sbom"] == downloads[f"tz-ps-conductor-{version}"]


def test_the_wheel_sbom_is_written_into_the_kept_folder_after_the_smoke_test() -> None:
    runs = [str(step.get("run", "")) for step in _load("build-wheel.yml")["jobs"]["build"]["steps"]]
    smoke = next(i for i, run in enumerate(runs) if "release-smoke" in run)

    assert any("make -C backend release-sbom" in run for run in runs[smoke + 1 :])


def test_the_desktop_build_writes_an_sbom_for_each_installer_after_building_it() -> None:
    steps = _desktop_build_steps()["steps"]
    runs = [str(step.get("run", "")) for step in steps]
    installer = next(i for i, step in enumerate(steps) if step.get("name") == "Build the installer")

    assert any("sbom.py installer" in run for run in runs[installer + 1 :])


@pytest.mark.parametrize("workflow", _PUBLISHING_WORKFLOWS)
def test_a_dry_run_releases_nothing(workflow: str) -> None:
    jobs = _load(workflow)["jobs"]

    for name in _publishing_jobs(jobs):
        assert "!inputs.dry_run" in _compact(jobs[name].get("if"))


@pytest.mark.parametrize("workflow", _PUBLISHING_WORKFLOWS)
def test_every_publishing_run_pre_releases_included_is_refused_off_main(workflow: str) -> None:
    jobs = _load(workflow)["jobs"]
    guard = "${{!inputs.dry_run&&github.ref!='refs/heads/main'}}"
    guarded = {
        name
        for name, job in jobs.items()
        for step in job.get("steps", [])
        if "exit 1" in str(step.get("run", "")) and _compact(step.get("if")) == guard
    }

    assert guarded, f"no step in {workflow} refuses a real release off main"
    for name in _publishing_jobs(jobs):
        assert guarded <= _ancestors(jobs, name)


def test_a_release_is_built_with_the_planned_versions() -> None:
    jobs = _load("release.yml")["jobs"]
    plan = _job_running(jobs, "ci_scripts/release_plan.py")
    builders = [job for job in jobs.values() if job.get("uses") == _BUILD_WHEEL]

    assert '--prerelease "$PRERELEASE"' in _run_line(jobs[plan], "release_plan.py")
    assert [_compact(job["with"]["version"]) for job in builders] == [
        f"${{{{needs.{plan}.outputs.version}}}}"
    ]


def test_only_a_pre_release_is_published_as_one() -> None:
    jobs = _load("release.yml")["jobs"]
    publish = _job_running(jobs, "gh release create")
    step = next(
        step for step in jobs[publish]["steps"] if "gh release create" in str(step.get("run", ""))
    )

    assert _compact(step["env"]["PRERELEASE"]) == (
        "${{inputs.prerelease!='none'&&'--prerelease'||''}}"
    )
    assert " $PRERELEASE " in _run_line(jobs[publish], "gh release create")


def test_a_release_uploads_its_installers_under_fixed_names_too() -> None:
    jobs = _load("release.yml")["jobs"]
    publish = _job_running(jobs, "gh release create")
    step = next(
        step for step in jobs[publish]["steps"] if "gh release create" in str(step.get("run", ""))
    )
    copy = _run_line(jobs[publish], "fixed_name_installers.py")

    assert _compact(step["env"]["APP_VERSION"]) == "${{needs.plan.outputs.app_version}}"
    assert '--version "$APP_VERSION"' in copy
    assert '"$RUNNER_TEMP/release"/desktop/*' in copy
    assert '> "$RUNNER_TEMP/fixed.txt"' in copy
    assert 'mapfile -t fixed < "$RUNNER_TEMP/fixed.txt"' in _runs(jobs[publish])
    assert ' "${fixed[@]}" ' in _run_line(jobs[publish], "gh release create")


def test_a_release_checks_the_sboms_of_its_fixed_name_installers_before_uploading() -> None:
    jobs = _load("release.yml")["jobs"]
    run = _runs(jobs[_job_running(jobs, "gh release create")])
    read = run.index('mapfile -t fixed < "$RUNNER_TEMP/fixed.txt"')
    check = run.index('sbom.py check "${fixed[@]}"')

    assert read < check < run.index("gh release create")
    assert "if ((${#fixed[@]}))" in run[read:check]


def test_a_releases_notes_start_at_the_planned_previous_tag() -> None:
    jobs = _load("release.yml")["jobs"]
    plan = _job_running(jobs, "ci_scripts/release_plan.py")
    publish = _job_running(jobs, "gh release create")
    step = next(
        step for step in jobs[publish]["steps"] if "gh release create" in str(step.get("run", ""))
    )

    assert _compact(step["env"]["PREVIOUS"]) == f"${{{{needs.{plan}.outputs.previous}}}}"
    assert '${PREVIOUS:+-f previous_tag_name="$PREVIOUS"}' in step["run"]


def test_a_release_prunes_its_own_pre_releases_only_once_it_is_published() -> None:
    jobs = _load("release.yml")["jobs"]
    publish = _job_running(jobs, "gh release create")
    prune = _job_running(jobs, "gh release delete")

    assert publish in _ancestors(jobs, prune)
    assert "inputs.prerelease=='none'" in _compact(jobs[prune]["if"])


# Answers as gh does: a release in GONE_RELEASES or a tag in GONE_TAGS is already deleted,
# and DENIED fails every tag deletion as GitHub refusing the token would.
_FAKE_GH = """#!/usr/bin/env bash
echo "$*" >> "$LOG"
if [[ $1 == release ]]; then
  [[ " $GONE_RELEASES " == *" $3 "* ]] && { echo "release not found" >&2; exit 1; }
else
  [[ -n $DENIED ]] && { echo "gh: Bad credentials (HTTP 401)" >&2; exit 1; }
  if [[ " $GONE_TAGS " == *" ${4##*/} "* ]]; then
    echo "gh: Reference does not exist (HTTP 422)" >&2
    exit 1
  fi
fi
exit 0
"""


def _prune(tmp_path: Path, prune: str, **env: str) -> tuple[int, list[str]]:
    jobs = _load("release.yml")["jobs"]
    job = jobs[_job_running(jobs, "gh release delete")]
    step = job["steps"][_step_index(job, "gh release delete")]
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log = tmp_path / "gh.log"
    gh = bin_dir / "gh"
    gh.write_text(_FAKE_GH, encoding="utf-8")
    gh.chmod(0o755)

    completed = _run_in(
        step["run"],
        tmp_path,
        {
            "PRUNE": prune,
            "GH_REPO": "owner/repo",
            "LOG": str(log),
            "PATH": f"{bin_dir}:{os.environ['PATH']}",
            **env,
        },
    )

    calls = log.read_text(encoding="utf-8").splitlines() if log.exists() else []
    return completed.returncode, calls


@_POSIX_ONLY
@pytest.mark.parametrize(
    ("prune", "touched"),
    [
        ("v1.3.0-rc.1 v1.3.0-beta.2", ["v1.3.0-rc.1", "v1.3.0-beta.2"]),
        ("v1.3.0-rc.1 v1.3.0", ["v1.3.0-rc.1"]),
        ("v1.2.4-nightly.20261101", []),
    ],
)
def test_the_prune_deletes_each_release_and_tag_of_pre_release_tags_only(
    tmp_path: Path, prune: str, touched: list[str]
) -> None:
    # Act
    code, calls = _prune(tmp_path, prune)

    # Assert
    assert (code == 0) == (len(touched) == len(prune.split()))
    assert calls == [
        call
        for tag in touched
        for call in (
            f"release delete {tag} --yes",
            f"api -X DELETE repos/owner/repo/git/refs/tags/{tag}",
        )
    ]


@_POSIX_ONLY
def test_a_rerun_prune_finishes_past_a_release_or_tag_already_deleted(tmp_path: Path) -> None:
    # Act
    code, calls = _prune(
        tmp_path,
        "v1.3.0-rc.1 v1.3.0-rc.2 v1.3.0-beta.1",
        GONE_RELEASES="v1.3.0-rc.1 v1.3.0-rc.2",
        GONE_TAGS="v1.3.0-rc.1",
    )

    # Assert
    assert code == 0
    assert calls[-1] == "api -X DELETE repos/owner/repo/git/refs/tags/v1.3.0-beta.1"


@_POSIX_ONLY
def test_a_prune_github_refuses_fails(tmp_path: Path) -> None:
    # Act
    code, calls = _prune(tmp_path, "v1.3.0-rc.1 v1.3.0-rc.2", DENIED="1")

    # Assert
    assert code != 0
    assert calls == [
        "release delete v1.3.0-rc.1 --yes",
        "api -X DELETE repos/owner/repo/git/refs/tags/v1.3.0-rc.1",
    ]


def test_the_built_wheel_and_sdist_are_kept_as_a_workflow_artifact() -> None:
    steps = _load("build-wheel.yml")["jobs"]["build"]["steps"]
    uploads = [step for step in steps if str(step.get("uses", "")).startswith("actions/upload-")]

    assert [step["with"]["path"] for step in uploads] == [
        "backend/build/release/dist/",
        "backend/build/release/sbom/",
    ]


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
    assert '-f previous_tag_name="$PREVIOUS"' in step["run"]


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


_APP_TOKEN_ACTION = "actions/create-github-app-token@"
_TAG_COMMANDS = ("gh release create", "gh release delete", "git/refs/tags")


def _writes_a_tag(step_or_job: dict[str, Any]) -> bool:
    text = _runs(step_or_job) if "steps" in step_or_job else str(step_or_job.get("run", ""))
    return any(command in text for command in _TAG_COMMANDS)


@pytest.mark.parametrize("workflow", _PUBLISHING_WORKFLOWS)
def test_every_tag_is_written_as_the_release_app_from_the_release_environment(
    workflow: str,
) -> None:
    # The v* tag ruleset lets the release app through and refuses github.token, and the
    # app's key is a secret of the release environment alone.
    jobs = _load(workflow)["jobs"]
    tag_jobs = [name for name, job in jobs.items() if _writes_a_tag(job)]

    assert len(tag_jobs) == 2
    for name in tag_jobs:
        job = jobs[name]
        mint = job["steps"][_step_index(job, _APP_TOKEN_ACTION)]
        assert job["environment"] == "release", name
        assert job["permissions"] == {"contents": "read"}, name
        assert mint["id"] == "app-token"
        assert mint["with"] == {
            "client-id": "${{ vars.RELEASE_APP_CLIENT_ID }}",
            "private-key": "${{ secrets.RELEASE_APP_PRIVATE_KEY }}",
            "permission-contents": "write",
        }
        writers = [index for index, step in enumerate(job["steps"]) if _writes_a_tag(step)]
        assert writers and min(writers) > _step_index(job, _APP_TOKEN_ACTION), name
        for index in writers:
            token = job["steps"][index]["env"]["GH_TOKEN"]
            assert _compact(token) == "${{steps.app-token.outputs.token}}", name


def test_only_a_job_that_writes_a_tag_reads_the_release_app_key() -> None:
    readers = {
        (path.name, name)
        for path in sorted(_WORKFLOWS.glob("*.yml"))
        for name, job in _load(path.name)["jobs"].items()
        if "RELEASE_APP_PRIVATE_KEY" in str(job)
    }

    assert readers == {
        ("release.yml", "release"),
        ("release.yml", "prune"),
        ("nightly-release.yml", "publish"),
        ("nightly-release.yml", "prune"),
    }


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
    assert _compact(jobs[deployers[0]].get("if")) == (
        "${{!inputs.dry_run&&inputs.prerelease=='none'}}"
    )
    assert {"pages": "write", "id-token": "write"}.items() <= jobs[deployers[0]][
        "permissions"
    ].items()


def test_a_nightly_never_deploys_pages() -> None:
    jobs = _load("nightly-release.yml")["jobs"]

    assert all(job.get("uses") != _DEPLOY_PAGES for job in jobs.values())


_PYPI_UPLOAD = "pypa/gh-action-pypi-publish"
_DOWNLOAD_ARTIFACT = "actions/download-artifact"


def _jobs_of_every_workflow() -> dict[tuple[str, str], dict[str, Any]]:
    # GitHub runs a workflow ending in .yaml as well as one ending in .yml.
    paths = sorted([*_WORKFLOWS.glob("*.yml"), *_WORKFLOWS.glob("*.yaml")])
    return {
        (path.name, name): job for path in paths for name, job in _load(path.name)["jobs"].items()
    }


def _name_the_environment(job: dict[str, Any]) -> object:
    environment = job.get("environment")
    return environment["name"] if isinstance(environment, dict) else environment


def test_only_a_release_uploads_to_pypi_and_a_nightly_never_does() -> None:
    uploaders = {key for key, job in _jobs_of_every_workflow().items() if _PYPI_UPLOAD in str(job)}

    assert uploaders == {("release.yml", "pypi")}


def test_a_release_and_a_pre_release_upload_to_pypi_once_the_github_release_exists() -> None:
    jobs = _load("release.yml")["jobs"]
    publish = _job_running(jobs, "gh release create")

    assert publish in _needs(jobs["pypi"])
    assert _compact(jobs["pypi"]["if"]) == "${{!inputs.dry_run}}"


def test_nothing_waits_on_the_upload_to_pypi() -> None:
    # A reviewer approves the upload, so a job that needed it would hold the pages and
    # the prune back until a person answered.
    jobs = _load("release.yml")["jobs"]

    assert [name for name in jobs if "pypi" in _ancestors(jobs, name)] == []


def test_only_the_upload_job_can_mint_a_pypi_credential() -> None:
    # PyPI trusts release.yml in the pypi environment, so any job that names the
    # environment and holds id-token could upload.
    every = _jobs_of_every_workflow()
    job = every[("release.yml", "pypi")]

    assert {key for key, other in every.items() if _name_the_environment(other) == "pypi"} == {
        ("release.yml", "pypi")
    }
    assert job["permissions"] == {"id-token": "write"}
    assert all("run" not in step for step in job["steps"])
    assert [str(step["uses"]).partition("@")[0] for step in job["steps"]] == [
        _DOWNLOAD_ARTIFACT,
        _PYPI_UPLOAD,
    ]


def test_pypi_takes_the_files_the_smoke_test_proved() -> None:
    jobs = _load("release.yml")["jobs"]
    [download] = _steps_using(jobs["pypi"], _DOWNLOAD_ARTIFACT)
    [upload] = _steps_using(jobs["pypi"], _PYPI_UPLOAD)
    [github] = [
        step
        for step in _steps_using(jobs[_job_running(jobs, "gh release create")], _DOWNLOAD_ARTIFACT)
        if "name" in step["with"] and not str(step["with"]["name"]).endswith("-sbom")
    ]

    assert download["with"]["name"] == github["with"]["name"]
    assert upload["with"] == {"packages-dir": download["with"]["path"], "skip-existing": True}


def test_every_build_asks_whether_pypi_would_take_its_files() -> None:
    # A nightly and a dry run upload nothing, so the build is where they find out.
    build = _load("build-wheel.yml")["jobs"]["build"]["steps"]
    order = [str(step.get("run", "")) for step in build]
    makefile = (REPOSITORY / "backend" / "Makefile").read_text(encoding="utf-8")

    release = next(i for i, run in enumerate(order) if "make -C backend release " in run)
    [check] = [i for i, run in enumerate(order) if "make -C backend release-metadata-check" in run]
    assert check > release
    assert "if" not in build[check]
    assert not build[check].get("continue-on-error", False)
    assert (
        "release-metadata-check:\n\tuv run twine check --strict build/release/dist/*\n" in makefile
    )


def test_the_site_is_built_under_the_repository_path_against_the_configured_api() -> None:
    job, index = _site_build(_load("deploy-pages.yml")["jobs"])
    build = job["steps"][index]

    assert build["env"]["VITE_BASE_PATH"] == "/tz-ps-conductor/"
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


_REPOSITORY_ROOT = Path(__file__).parents[2]
_CODEOWNERS = _REPOSITORY_ROOT / ".github" / "CODEOWNERS"
_TEAM = "@transition-zero/tz-conductor-admins"
# Previews moved to transition-zero/composer-previews (#815). The dated install-and-deploy
# spec keeps a one-line notice that names none of these.
_RETIRED_PREVIEW_NAMES = [
    "preview.yml",
    "preview_plan",
    "PREVIEW_APP_CLIENT_ID",
    "PREVIEW_APP_PRIVATE_KEY",
    "PREVIEW_ACCESS_DOMAIN",
    "GCP_PROJECT_ID",
    "GCP_REGION",
    "GCP_WORKLOAD_IDENTITY_PROVIDER",
    "GCP_SERVICE_ACCOUNT",
]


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


def test_codeowners_owns_itself() -> None:
    lines = [
        line.split()
        for line in _CODEOWNERS.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    ]
    owners = [fields[1:] for fields in lines if fields[0].lstrip("/") == ".github/CODEOWNERS"]

    assert owners
    assert owners[-1] == [_TEAM]


def test_no_tracked_file_names_the_retired_preview_path() -> None:
    tracked = subprocess.run(
        ["git", "ls-files", "-z"],
        cwd=_REPOSITORY_ROOT,
        capture_output=True,
        text=True,
        check=True,
    ).stdout.split("\0")
    this_file = Path(__file__).resolve().relative_to(_REPOSITORY_ROOT).as_posix()
    found: dict[str, list[str]] = {}
    for path in tracked:
        file = _REPOSITORY_ROOT / path
        if not path or path == this_file or not file.is_file():
            continue
        text = file.read_text(encoding="utf-8", errors="ignore")
        if names := [name for name in _RETIRED_PREVIEW_NAMES if name in text]:
            found[path] = names

    assert not found


_DESKTOP = "./.github/workflows/desktop.yml"
_ELECTRON_BUILDER = Path(__file__).parents[2] / "desktop" / "electron-builder.yml"
_DESKTOP_FILES = [
    "desktop/release/*.exe",
    "desktop/release/*.exe.blockmap",
    "desktop/release/*.dmg",
    "desktop/release/*.dmg.blockmap",
    "desktop/release/*.zip",
    "desktop/release/*.zip.blockmap",
    "desktop/release/*.AppImage",
    "desktop/release/*.cdx.json",
    "desktop/release/latest*.yml",
    "desktop/release/nightly*.yml",
    "desktop/release/rc*.yml",
    "desktop/release/beta*.yml",
]
_EVERY_OS = ["windows-latest", "ubuntu-22.04", "macos-self-hosted"]
_CHANNEL_CHECK = "Check the update metadata is for this version's channel"


def _desktop_caller(jobs: dict[str, Any]) -> str:
    named = [name for name, job in jobs.items() if job.get("uses") == _DESKTOP]
    assert len(named) == 1, f"expected one job calling desktop.yml, found {named}"
    return named[0]


_DESKTOP_BUILD = "./.github/actions/desktop-build"
_SIGNING_SECRETS_BY_JOB = {
    "sign-mac": [
        "CSC_LINK",
        "CSC_KEY_PASSWORD",
        "APPLE_ID",
        "APPLE_APP_SPECIFIC_PASSWORD",
        "APPLE_TEAM_ID",
    ],
    "sign-windows": ["AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET"],
}
_SIGNING_SECRETS = [name for names in _SIGNING_SECRETS_BY_JOB.values() for name in names]


def _package_job() -> dict[str, Any]:
    job: dict[str, Any] = _load("desktop.yml")["jobs"]["package"]
    return job


def _sign_mac_job() -> dict[str, Any]:
    job: dict[str, Any] = _load("desktop.yml")["jobs"]["sign-mac"]
    return job


def _sign_windows_job() -> dict[str, Any]:
    job: dict[str, Any] = _load("desktop.yml")["jobs"]["sign-windows"]
    return job


def _desktop_build() -> dict[str, Any]:
    action: dict[str, Any] = yaml.safe_load(
        (REPOSITORY / _DESKTOP_BUILD / "action.yml").read_text(encoding="utf-8")
    )
    return action


def _desktop_build_steps() -> dict[str, Any]:
    runs: dict[str, Any] = _desktop_build()["runs"]
    return runs


def _build_call(job: dict[str, Any]) -> dict[str, Any]:
    [call] = _steps_using(job, _DESKTOP_BUILD)
    return call


def _desktop_upload(job: dict[str, Any] | None = None) -> dict[str, Any]:
    uploads = [
        step
        for step in _steps_using(job or _package_job(), "actions/upload-artifact")
        if "if" not in step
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
        "sign": ("boolean", False),
    }
    assert inputs["macos"]["default"] is True
    assert inputs["sign"]["default"] is False


@pytest.mark.parametrize("job", ["package", "sign-mac", "sign-windows"])
def test_the_desktop_app_and_its_payload_carry_the_versions_the_caller_names(job: str) -> None:
    built = _load("desktop.yml")["jobs"][job]
    steps = _desktop_build_steps()

    assert _compact(built["env"]["APP_VERSION"]) == "${{inputs.version}}"
    assert _compact(built["env"]["WHEEL_VERSION"]) == "${{inputs.wheel_version}}"
    assert '${WHEEL_VERSION:+--version "$WHEEL_VERSION"}' in _run_line(steps, "scripts/payload.ts")
    assert '${APP_VERSION:+-c.extraMetadata.version="$APP_VERSION"}' in _run_line(
        steps, "pnpm package"
    )


def test_every_step_of_the_shared_desktop_build_runs_in_bash_in_its_subproject() -> None:
    for step in _desktop_build_steps()["steps"]:
        if "run" in step:
            assert step["shell"] == "bash", step["name"]
            assert step["working-directory"] in {"desktop", "frontend"}, step["name"]


@pytest.mark.parametrize("job", ["package", "sign-mac", "sign-windows"])
def test_a_nightly_or_unversioned_build_gets_no_userpilot_token(job: str) -> None:
    built = _load("desktop.yml")["jobs"][job]
    steps = _desktop_build_steps()

    release_jobs = _load("release.yml")["jobs"]
    release_secrets = release_jobs[_desktop_caller(release_jobs)]["secrets"]
    assert _compact(release_secrets["USER_PILOT_TOKEN"]) == "${{secrets.USER_PILOT_TOKEN}}"
    nightly_jobs = _load("nightly-release.yml")["jobs"]
    assert "USER_PILOT_TOKEN" not in nightly_jobs[_desktop_caller(nightly_jobs)]["secrets"]
    assert "secrets.USER_PILOT_TOKEN" not in _compact(built["env"])
    stamped = _build_call(built)["with"]["user_pilot_token"]
    assert _compact(stamped) == _compact(
        "${{ inputs.version != '' && !contains(inputs.version, '-nightly.')"
        " && secrets.USER_PILOT_TOKEN || '' }}"
    )
    # _compact deletes the whitespace inside the marker too, so a stray space there would
    # hand every nightly the token and still match the text above.
    assert "'-nightly.'" in stamped
    assert _compact(_step_named(steps, "Build the installer")["env"]["USER_PILOT_TOKEN"]) == (
        "${{inputs.user_pilot_token}}"
    )
    assert '${USER_PILOT_TOKEN:+-c.extraMetadata.userpilotToken="$USER_PILOT_TOKEN"}' in (
        _run_line(steps, "pnpm package")
    )


def test_the_matrix_leaves_windows_and_the_mac_to_the_signing_jobs_when_signing() -> None:
    matrix = _compact(_package_job()["strategy"]["matrix"]["os"])

    assert matrix == _compact(
        "${{ fromJSON(github.event_name == 'push'"
        ' && \'["windows-latest", "ubuntu-22.04", "macos-self-hosted"]\''
        " || (github.event_name == 'pull_request'"
        " && github.event.pull_request.head.repo.full_name == github.repository"
        " || github.event_name != 'pull_request' && inputs.macos && !inputs.sign)"
        ' && \'["windows-latest", "ubuntu-22.04", "macos-15"]\''
        " || github.event_name != 'pull_request' && inputs.sign"
        " && '[\"ubuntu-22.04\"]'"
        ' || \'["windows-latest", "ubuntu-22.04"]\') }}'
    )


def test_only_the_signing_jobs_name_the_release_environment() -> None:
    jobs = _load("desktop.yml")["jobs"]

    assert {name: job.get("environment") for name, job in jobs.items() if "environment" in job} == {
        "sign-mac": "release",
        "sign-windows": "release",
    }


def test_the_signing_job_runs_only_when_a_caller_asks_to_sign_the_mac_app() -> None:
    jobs = _load("desktop.yml")["jobs"]
    job = jobs["sign-mac"]

    assert _compact(job["if"]) == "inputs.sign&&inputs.macos"
    assert _compact(jobs["mac-runner"]["if"]) == "inputs.sign&&inputs.macos"
    assert _needs(job) == ["mac-runner"]
    assert job["runs-on"] == ["self-hosted", "macOS", "ARM64"]
    assert job["timeout-minutes"] == 240


def test_the_windows_signing_job_runs_only_when_a_caller_asks_to_sign() -> None:
    job = _sign_windows_job()

    assert _compact(job["if"]) == "inputs.sign"
    assert "needs" not in job
    assert job["runs-on"] == "windows-latest"


@pytest.mark.parametrize("signer", sorted(_SIGNING_SECRETS_BY_JOB))
def test_only_each_signing_job_reads_its_own_signing_secrets(signer: str) -> None:
    jobs = _load("desktop.yml")["jobs"]
    call = _build_call(jobs[signer])

    assert call["with"]["sign"] is True
    for name in _SIGNING_SECRETS_BY_JOB[signer]:
        assert _compact(call["with"][name.lower()]) == f"${{{{secrets.{name}}}}}"
    for other, job in jobs.items():
        if other != signer:
            for name in _SIGNING_SECRETS_BY_JOB[signer]:
                assert f"secrets.{name}" not in _compact(job), (other, name)
    assert _build_call(_package_job())["with"]["sign"] is False


@pytest.mark.parametrize("workflow", _PUBLISHING_WORKFLOWS)
def test_each_publishing_workflow_forwards_the_signing_secrets_by_name(workflow: str) -> None:
    # A called job reads an environment's secret only when the called workflow declares it
    # and the caller forwards it by name, as a run on #2873 showed; never `inherit`.
    declared = _triggers(_load("desktop.yml"))["workflow_call"]["secrets"]
    jobs = _load(workflow)["jobs"]
    secrets = jobs[_desktop_caller(jobs)]["secrets"]

    assert secrets != "inherit"
    for name in _SIGNING_SECRETS:
        assert declared[name]["required"] is False
        assert _compact(secrets[name]) == f"${{{{secrets.{name}}}}}"


def test_the_shared_build_hands_the_signing_secrets_only_to_the_installer_build() -> None:
    steps = _desktop_build_steps()["steps"]
    install = _step_named(_desktop_build_steps(), "Build the installer")

    for name in _SIGNING_SECRETS:
        assert _compact(install["env"][name]) == (
            f"${{{{inputs.sign=='true'&&inputs.{name.lower()}||''}}}}"
        )
        assert [step["name"] for step in steps if f"inputs.{name.lower()}" in _compact(step)] == [
            "Build the installer"
        ]


def test_the_signing_job_checks_gatekeeper_and_always_removes_its_keychain() -> None:
    steps = _desktop_build_steps()
    job = _sign_mac_job()
    gatekeeper = _step_named(steps, "Check Gatekeeper accepts the notarized app")
    keychain = _step_named(job, "Remove the intermediate keychain")

    assert gatekeeper["if"] == "inputs.sign == 'true' && runner.os == 'macOS'"
    assert keychain["if"] == "always()"
    assert job["steps"].index(keychain) > job["steps"].index(_build_call(job))


@pytest.mark.parametrize(
    ("signer", "artifact"),
    [("sign-mac", "desktop-app-macOS"), ("sign-windows", "desktop-app-Windows")],
)
def test_each_signing_job_uploads_its_signed_app_under_the_name_the_release_takes(
    signer: str, artifact: str
) -> None:
    upload = _desktop_upload(_load("desktop.yml")["jobs"][signer])

    assert upload["with"]["name"] == artifact
    assert upload["with"]["path"].split() == _DESKTOP_FILES
    assert upload["with"]["if-no-files-found"] == "error"


def test_the_signed_windows_app_is_kept_only_once_it_passed_its_smoke_test() -> None:
    job = _sign_windows_job()
    smoke = _step_index(job, "--project app")

    assert job["steps"].index(_desktop_upload(job)) > smoke
    assert job["steps"].index(_build_call(job)) < smoke


def test_a_signed_windows_build_checks_the_publisher_of_the_app_and_the_installer() -> None:
    steps = _desktop_build_steps()
    check = _step_named(steps, "Check the Windows app and installer are signed by the publisher")
    install = _step_named(steps, "Build the installer")
    windows = install["run"].split("$RUNNER_OS == Windows ]]; then", 1)[1].split("elif", 1)[0]
    options = windows.split("signing=(", 1)[1].split(")", 1)[0].split()

    assert check["if"] == "inputs.sign == 'true' && runner.os == 'Windows'"
    assert check["env"]["WIN_PUBLISHER"] == install["env"]["WIN_PUBLISHER"]
    assert options == [
        '-c.win.azureSignOptions.publisherName="$WIN_PUBLISHER"',
        "-c.win.azureSignOptions.endpoint=https://neu.codesigning.azure.net/",
        "-c.win.azureSignOptions.codeSigningAccountName=transitionzero",
        "-c.win.azureSignOptions.certificateProfileName=transitionzero-conductor",
        "-c.forceCodeSigning=true",
    ]


_PWSH = shutil.which("pwsh")
_FAKE_AUTHENTICODE = (
    "function Get-AuthenticodeSignature($FilePath) {"
    ' $signer = [pscustomobject]@{ Subject = "CN=$env:FAKE_SIGNER, O=Fake" };'
    ' $status = if ((Split-Path -Leaf $FilePath) -ceq $env:FAKE_UNSIGNED) { "NotSigned" }'
    ' else { "Valid" };'
    " [pscustomobject]@{ Status = $status; SignerCertificate = $signer } }"
)
_APP = "Conductor.exe"
_INSTALLER = "Conductor Setup 1.0.0.exe"
_PUBLISHED = "publisherName:\n  - TransitionZero\n"


@_POSIX_ONLY
@pytest.mark.skipif(_PWSH is None, reason="the check is a PowerShell script")
@pytest.mark.parametrize(
    ("unsigned", "signer", "installer", "update_config", "passes"),
    [
        ("", "TransitionZero", True, _PUBLISHED, True),
        (_APP, "TransitionZero", True, _PUBLISHED, False),
        (_INSTALLER, "TransitionZero", True, _PUBLISHED, False),
        ("", "TransitionZeroLtd", True, _PUBLISHED, False),
        ("", "transitionzero", True, _PUBLISHED, False),
        ("", "TransitionZero", False, _PUBLISHED, False),
        ("", "TransitionZero", True, "owner: transition-zero\n", False),
        ("", "TransitionZero", True, "PublisherName:\n  - TransitionZero\n", False),
    ],
    ids=[
        "signed",
        "app-unsigned",
        "installer-unsigned",
        "another-publisher",
        "publisher-in-another-case",
        "no-installer",
        "no-publisher-name",
        "publisher-key-in-another-case",
    ],
)
def test_the_windows_signature_check_fails_unless_the_publisher_signed_everything(
    tmp_path: Path, unsigned: str, signer: str, installer: bool, update_config: str, passes: bool
) -> None:
    # Arrange
    check = _step_named(
        _desktop_build_steps(), "Check the Windows app and installer are signed by the publisher"
    )
    # Get-AuthenticodeSignature exists only on Windows, so a pwsh ahead of the real one on
    # the PATH defines a fake in front of the script the step passes.
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake_pwsh = bin_dir / "pwsh"
    fake_pwsh.write_text(
        "#!/usr/bin/env bash\n"
        "args=()\n"
        'for arg in "$@"; do\n'
        "  if [[ $previous == -Command && $arg != - ]]; then\n"
        '    arg="$FAKE_AUTHENTICODE"$\'\\n\'"$arg"\n'
        "  fi\n"
        '  args+=("$arg"); previous=$arg\n'
        "done\n"
        f'exec "{_PWSH}" "${{args[@]}}"\n'
    )
    fake_pwsh.chmod(0o755)
    unpacked = tmp_path / "release" / "win-unpacked"
    (unpacked / "resources").mkdir(parents=True)
    (unpacked / _APP).write_bytes(b"MZ")
    if installer:
        (tmp_path / "release" / _INSTALLER).write_bytes(b"MZ")
    (unpacked / "resources" / "app-update.yml").write_text(update_config)

    # Act
    result = _run_in(
        check["run"],
        tmp_path,
        {
            "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
            "HOME": str(tmp_path),
            "WIN_PUBLISHER": check["env"]["WIN_PUBLISHER"],
            "FAKE_AUTHENTICODE": _FAKE_AUTHENTICODE,
            "FAKE_UNSIGNED": unsigned,
            "FAKE_SIGNER": signer,
        },
    )

    # Assert
    assert (result.returncode == 0) is passes, result.stdout + result.stderr


def test_the_desktop_build_keeps_its_installers_blockmaps_and_update_metadata() -> None:
    upload = _desktop_upload()

    assert upload["with"]["path"].split() == _DESKTOP_FILES
    assert upload["with"]["if-no-files-found"] == "error"


def test_the_desktop_build_keeps_its_files_only_once_the_app_passed_its_smoke_test() -> None:
    job = _package_job()
    smoke = _step_index(job, "--project app")

    assert job["steps"].index(_desktop_upload()) > smoke
    assert job["steps"].index(_build_call(job)) < smoke
    assert _step_named(_desktop_build_steps(), _CHANNEL_CHECK)


def test_the_macos_app_is_not_opened_on_the_self_hosted_mac() -> None:
    job = _package_job()
    smoke = job["steps"][_step_index(job, "--project app")]

    assert smoke["if"] == "runner.os != 'macOS'"
    assert "--project app" not in _runs(_sign_mac_job())


def test_the_update_metadata_is_named_for_the_channel_in_the_version() -> None:
    config = yaml.safe_load(_ELECTRON_BUILDER.read_text(encoding="utf-8"))

    assert config["publish"] == {
        "provider": "github",
        "owner": "transition-zero",
        "repo": "tz-ps-conductor",
        "channel": "${channel}",
    }


@_POSIX_ONLY
@pytest.mark.parametrize(
    ("version", "files", "passes"),
    [
        ("0.1.0", {"latest.yml": "0.1.0", "latest-mac.yml": "0.1.0"}, True),
        ("0.1.1-nightly.20261020", {"nightly-linux.yml": "0.1.1-nightly.20261020"}, True),
        ("0.1.1-nightly.20261020", {"latest-linux.yml": "0.1.1-nightly.20261020"}, False),
        ("0.2.0-rc.3", {"rc.yml": "0.2.0-rc.3", "rc-linux.yml": "0.2.0-rc.3"}, True),
        ("0.2.0-beta.1", {"beta-mac.yml": "0.2.0-beta.1"}, True),
        ("0.2.0-rc.3", {"latest.yml": "0.2.0-rc.3"}, False),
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
        _step_named(_desktop_build_steps(), _CHANNEL_CHECK)["run"],
        tmp_path,
        {"APP_VERSION": version, "GITHUB_ENV": str(github_env)},
    )

    assert (completed.returncode == 0) == passes, completed.stdout + completed.stderr
    channel = version.partition("-")[2].partition(".")[0] or "latest"
    expected = f"CHANNEL={channel}\n" if passes else ""
    assert github_env.read_text(encoding="utf-8") == expected


def test_only_a_nightly_copies_its_update_metadata_to_the_latest_names() -> None:
    step = _step_named(
        _desktop_build_steps(), "Copy a nightly's update metadata to the latest names"
    )

    assert "if" not in step
    assert step["run"].split("\n")[0] == "if [[ $CHANNEL == nightly ]]; then"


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

    assert downloads == [
        {
            "pattern": "desktop-app-*",
            "merge-multiple": True,
            "path": "${{ runner.temp }}/release/desktop",
        }
    ]
    assert fnmatch.fnmatch(_desktop_upload()["with"]["name"], "desktop-app-*")
    assert '"$RUNNER_TEMP/release"/dist/* "$RUNNER_TEMP/release"/desktop/*' in create
    assert "--generate-notes" not in create
    assert '--notes-file "$RUNNER_TEMP/notes.md"' in create


@pytest.mark.parametrize("workflow", _PUBLISHING_WORKFLOWS)
def test_the_release_globs_only_directories_the_checkout_does_not_fill(workflow: str) -> None:
    jobs = _load(workflow)["jobs"]
    job = jobs[_job_running(jobs, "gh release create")]
    downloads = [step["with"]["path"] for step in _steps_using(job, "actions/download-artifact")]
    globs = [word for word in _run_line(job, "gh release create").split() if "*" in word]
    notes_globs = [word for word in _run_line(job, "release_notes.py").split() if "*" in word]

    assert _steps_using(job, "actions/checkout")
    assert downloads
    assert all(path.startswith("${{ runner.temp }}/") for path in downloads)
    assert globs
    for word in globs + notes_globs:
        resolved = word.replace('"$RUNNER_TEMP', "${{ runner.temp }}").replace('"', "")
        assert any(resolved.startswith(f"{path}/") for path in downloads), word


def test_a_release_builds_the_desktop_app_on_every_platform() -> None:
    jobs = _load("release.yml")["jobs"]
    plan = _job_running(jobs, "release_plan.py")
    call = jobs[_desktop_caller(jobs)]

    assert {key: _compact(value) for key, value in call["with"].items()} == {
        "version": f"${{{{needs.{plan}.outputs.app_version}}}}",
        "wheel_version": f"${{{{needs.{plan}.outputs.version}}}}",
        "sign": "${{github.ref=='refs/heads/main'}}",
    }


def test_a_nightly_builds_the_desktop_app_as_its_tag_and_macos_as_planned() -> None:
    jobs = _load("nightly-release.yml")["jobs"]
    plan = _job_running(jobs, "ci_scripts/nightly_release.py")
    call = jobs[_desktop_caller(jobs)]

    assert {key: _compact(value) for key, value in call["with"].items()} == {
        "version": f"${{{{needs.{plan}.outputs.app_version}}}}",
        "wheel_version": f"${{{{needs.{plan}.outputs.version}}}}",
        "macos": "${{needs.mac.outputs.online=='true'}}",
        "sign": "${{github.ref=='refs/heads/main'}}",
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
    offline = check["run"].split('echo "online=false" >> "$GITHUB_OUTPUT"', 1)[1]
    assert offline.split()[:2] == ["exit", "1"]


def test_every_mac_check_lists_the_organisations_runners() -> None:
    # The Mac is an organisation runner, which the repository's own runners list leaves out.
    nightly = _load("nightly-release.yml")["jobs"]["mac"]["steps"]
    desktop = _load("desktop.yml")["jobs"]["mac-runner"]["steps"]

    for step in [*nightly, *desktop]:
        if "actions/runners" in step.get("run", ""):
            assert '"orgs/$GITHUB_REPOSITORY_OWNER/actions/runners"' in step["run"]
            assert '"repos/$GITHUB_REPOSITORY/actions/runners"' not in step["run"]
    assert sum("actions/runners" in step.get("run", "") for step in [*nightly, *desktop]) == 2


def test_no_pull_request_asks_for_the_self_hosted_mac() -> None:
    # The Mac's runner group admits only workflows running from main, so a PR job that asks
    # for it would queue until it times out.
    frontend = _compact(_load("frontend.yml")["jobs"]["check"]["strategy"]["matrix"]["os"])
    backend = _test_legs(_load("backend.yml")["jobs"])
    desktop = _compact(_package_job()["strategy"]["matrix"]["os"])
    pull_request_branch = desktop.split("github.event_name=='pull_request'", 1)[1]

    assert "macos-self-hosted" not in frontend
    assert "macos-self-hosted" not in backend.values()
    assert "macos-self-hosted" not in pull_request_branch
    assert "inputs.sign" in _compact(_sign_mac_job()["if"])


_BACKEND_TESTS = "./.github/workflows/backend-tests.yml"


def _test_legs(jobs: dict[str, Any]) -> dict[str, str]:
    return {
        name: job["with"]["os"] for name, job in jobs.items() if job.get("uses") == _BACKEND_TESTS
    }


@pytest.mark.parametrize("workflow", _PUBLISHING_WORKFLOWS)
def test_each_publishing_workflow_tests_the_backend_on_linux_windows_and_the_mac(
    workflow: str,
) -> None:
    jobs = _load(workflow)["jobs"]

    assert sorted(_test_legs(jobs).values()) == [
        "macos-15",
        "ubuntu-latest",
        "windows-latest",
    ]


def test_a_nightly_checks_the_mac_before_its_tests_and_tests_it_only_when_online() -> None:
    jobs = _load("nightly-release.yml")["jobs"]
    [mac_leg] = [name for name, os in _test_legs(jobs).items() if os == "macos-15"]
    plan = _job_running(jobs, "ci_scripts/nightly_release.py")

    assert _needs(jobs["mac"]) == [plan]
    assert "mac" in _needs(jobs[mac_leg])
    assert _compact(jobs[mac_leg]["if"]) == "${{needs.mac.outputs.online=='true'}}"


@pytest.mark.parametrize("workflow", _PUBLISHING_WORKFLOWS)
def test_nothing_is_built_unless_every_test_leg_passed(workflow: str) -> None:
    jobs = _load(workflow)["jobs"]
    [builder] = [name for name, job in jobs.items() if job.get("uses") == _BUILD_WHEEL]
    condition = _compact(jobs[builder].get("if"))

    assert set(_test_legs(jobs)) <= set(_needs(jobs[builder]))
    # Without a status function the implicit success() holds: a failed or skipped leg,
    # the Mac's when it is offline, skips the build.
    for status in ["always()", "failure()", "cancelled()", ".result"]:
        assert status not in condition


# What the nightly's gate holds that a release's does not, and the reverse. Each entry is a
# known difference; anything else a leg names in one gate, it names the same in the other.
_NIGHTLY_ONLY = {
    "tests-macos": {
        "needs": {"mac"},
        "if": "${{ needs.mac.outputs.online == 'true' }}",
    },
}
_RELEASE_ONLY_NEEDS = {"reads-the-last-release-data"}


def _get_builder(jobs: dict[str, Any]) -> str:
    [builder] = [name for name, job in jobs.items() if job.get("uses") == _BUILD_WHEEL]
    return builder


def _build_comparable_leg(job: dict[str, Any], left_out: dict[str, Any]) -> dict[str, Any]:
    leg = {key: value for key, value in job.items() if key not in {"needs", "if"}}
    leg["needs"] = sorted(set(_needs(job)) - set(left_out.get("needs", set())))
    if "if" in job and job["if"] != left_out.get("if"):
        leg["if"] = job["if"]
    return leg


def test_a_release_and_a_nightly_build_only_after_the_same_legs() -> None:
    nightly = _load("nightly-release.yml")["jobs"]
    release = _load("release.yml")["jobs"]
    nightly_needs = set(_needs(nightly[_get_builder(nightly)]))
    release_needs = set(_needs(release[_get_builder(release)]))

    assert release_needs - nightly_needs == _RELEASE_ONLY_NEEDS
    assert nightly_needs <= release_needs
    for name in release_needs - {"plan"}:
        assert _build_comparable_leg(release[name], {}) == _build_comparable_leg(
            nightly[name], _NIGHTLY_ONLY.get(name, {})
        ), name


def test_a_release_calls_the_backend_tests_with_the_nightlys_inputs() -> None:
    nightly = _load("nightly-release.yml")["jobs"]
    release = _load("release.yml")["jobs"]

    def build_backend_test_inputs(jobs: dict[str, Any]) -> dict[str, Any]:
        return {
            name: job["with"] for name, job in jobs.items() if job.get("uses") == _BACKEND_TESTS
        }

    assert build_backend_test_inputs(release) == build_backend_test_inputs(nightly)


def test_a_release_builds_only_after_the_frontend_suites_and_the_last_release_data_read() -> None:
    jobs = _load("release.yml")["jobs"]
    builder = jobs[_get_builder(jobs)]
    called = {
        job["uses"].removeprefix("./.github/workflows/"): name
        for name, job in jobs.items()
        if "uses" in job
    }

    for workflow in [
        "frontend.yml",
        "frontend-sdk.yml",
        "e2e.yml",
        "backend-reads-the-last-release-data.yml",
    ]:
        assert called[workflow] in _needs(builder), workflow
        assert "if" not in jobs[called[workflow]], workflow
        assert jobs[called[workflow]]["permissions"] == {"contents": "read"}, workflow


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
        other.get("permissions", {}).get("issues") != "write"
        for name, other in jobs.items()
        if name != plan
    )


def test_the_nightlys_issue_and_alert_name_every_leg_a_release_waits_on() -> None:
    jobs = _load("nightly-release.yml")["jobs"]
    legs = set(_needs(jobs[_get_builder(jobs)])) - {"plan"} | _RELEASE_ONLY_NEEDS
    issue = jobs[_job_running(jobs, "ci_scripts/nightly_tests_issue.py")]
    [step] = [step for step in issue["steps"] if "nightly_tests_issue.py" in step.get("run", "")]

    for leg in legs:
        [variable] = [
            name
            for name, value in step["env"].items()
            if _compact(value) == f"${{{{needs.{leg}.result}}}}"
        ]
        assert f'=${variable}"' in step["run"], leg
    assert legs <= set(_needs(issue))
    assert legs <= set(_needs(jobs["alert"]))


@pytest.mark.parametrize(("label", "os"), [("windows", "windows-latest"), ("macos", "macos-15")])
def test_a_labelled_pr_adds_its_platforms_leg_through_the_one_test_definition(
    label: str, os: str
) -> None:
    jobs = _load("backend.yml")["jobs"]
    [name] = [name for name, leg_os in _test_legs(jobs).items() if leg_os == os]
    condition = _compact(jobs[name]["if"])

    assert f"contains(github.event.pull_request.labels.*.name,'{label}')" in condition
    assert "labeled" not in condition
    assert "github.event.pull_request.head.repo.full_name==github.repository" in condition
    assert "(!github.event.pull_request.draft||github.event.pull_request.base.ref=='main')" in (
        condition
    )
    assert "calliope_python" not in jobs[name]["with"]
    assert all("pytest" not in _runs(job) for job in jobs.values())
