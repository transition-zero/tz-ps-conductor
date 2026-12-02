from __future__ import annotations

import fnmatch
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
import yaml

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
def test_a_dry_run_releases_nothing(workflow: str) -> None:
    jobs = _load(workflow)["jobs"]

    for name in _publishing_jobs(jobs):
        assert "!inputs.dry_run" in _compact(jobs[name].get("if"))


@pytest.mark.parametrize(
    ("workflow", "guard"),
    [
        (
            "release.yml",
            "${{!inputs.dry_run&&inputs.prerelease=='none'&&github.ref!='refs/heads/main'}}",
        ),
        ("nightly-release.yml", "${{!inputs.dry_run&&github.ref!='refs/heads/main'}}"),
    ],
)
def test_a_real_release_is_refused_off_main(workflow: str, guard: str) -> None:
    jobs = _load(workflow)["jobs"]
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
    step = jobs[_job_running(jobs, "gh release delete")]["steps"][0]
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
    "desktop/release/*.AppImage",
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


def test_only_a_release_gives_the_desktop_app_its_userpilot_token() -> None:
    job = _package_job()

    for workflow in ("release.yml", "nightly-release.yml"):
        jobs = _load(workflow)["jobs"]
        secrets = jobs[_desktop_caller(jobs)]["secrets"]
        assert _compact(secrets["USER_PILOT_TOKEN"]) == "${{secrets.USER_PILOT_TOKEN}}"
    assert "secrets.USER_PILOT_TOKEN" not in _compact(job["env"])
    assert _compact(_step_named(job, "Build the installer")["env"]["USER_PILOT_TOKEN"]) == (
        "${{inputs.version!=''&&secrets.USER_PILOT_TOKEN||''}}"
    )
    assert '${USER_PILOT_TOKEN:+-c.extraMetadata.userpilotToken="$USER_PILOT_TOKEN"}' in (
        _run_line(job, "pnpm package")
    )


def test_every_desktop_build_reads_the_tz_highs_release_with_its_token() -> None:
    # Arrange
    declared = _triggers(_load("desktop.yml"))["workflow_call"]["secrets"]

    # Act
    payload_env = _step_named(_package_job(), "Build the payload")["env"]

    # Assert
    assert declared["TZ_HIGHS_TOKEN"]["required"] is False
    assert _compact(payload_env["GH_TOKEN"]) == "${{secrets.TZ_HIGHS_TOKEN}}"
    for workflow in ("release.yml", "nightly-release.yml"):
        jobs = _load(workflow)["jobs"]
        secrets = jobs[_desktop_caller(jobs)]["secrets"]
        assert _compact(secrets["TZ_HIGHS_TOKEN"]) == "${{secrets.TZ_HIGHS_TOKEN}}"


def test_the_macos_app_is_left_out_only_when_a_caller_asks() -> None:
    matrix = _compact(_package_job()["strategy"]["matrix"]["os"])

    assert matrix == _compact(
        "${{ fromJSON((github.event_name == 'push' || inputs.macos)"
        ' && \'["windows-latest", "ubuntu-22.04", "macos-self-hosted"]\''
        " || github.event_name == 'pull_request'"
        " && github.event.pull_request.head.repo.full_name == github.repository"
        ' && \'["windows-latest", "ubuntu-22.04", "macos-15"]\''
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
        _step_named(_package_job(), _CHANNEL_CHECK)["run"],
        tmp_path,
        {"APP_VERSION": version, "GITHUB_ENV": str(github_env)},
    )

    assert (completed.returncode == 0) == passes, completed.stdout + completed.stderr
    channel = version.partition("-")[2].partition(".")[0] or "latest"
    expected = f"CHANNEL={channel}\n" if passes else ""
    assert github_env.read_text(encoding="utf-8") == expected


def test_only_a_nightly_copies_its_update_metadata_to_the_latest_names() -> None:
    step = _step_named(_package_job(), "Copy a nightly's update metadata to the latest names")

    assert step["if"] == "env.CHANNEL == 'nightly'"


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
        other.get("permissions", {}).get("issues") != "write"
        for name, other in jobs.items()
        if name != plan
    )


@pytest.mark.parametrize(("label", "os"), [("windows", "windows-latest"), ("macos", "macos-15")])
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
