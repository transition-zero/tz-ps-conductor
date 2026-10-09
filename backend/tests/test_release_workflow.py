from __future__ import annotations

import os
import re
import subprocess
import sys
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


_PREVIEW_EVENTS = {"labeled", "synchronize", "ready_for_review", "unlabeled", "closed"}
_PREVIEW_LABEL_GATE = (
    "${{github.event.label.name=='preview'"
    "||(github.event.action!='labeled'&&github.event.action!='unlabeled'"
    "&&contains(github.event.pull_request.labels.*.name,'preview'))}}"
)
_DRAFT_GUARD = (
    "github.event_name!='pull_request'||!github.event.pull_request.draft"
    "||github.event.pull_request.base.ref=='main'"
)
_STICKY_COMMENT = "marocchino/sticky-pull-request-comment"
_PREVIEW_VARIABLES = {
    "GCP_PROJECT_ID",
    "GCP_REGION",
    "GCP_WORKLOAD_IDENTITY_PROVIDER",
    "GCP_SERVICE_ACCOUNT",
    "PREVIEW_ACCESS_DOMAIN",
}


def _preview_jobs() -> dict[str, Any]:
    jobs: dict[str, Any] = _load("preview.yml")["jobs"]
    return jobs


def _preview_plan_job(jobs: dict[str, Any]) -> str:
    return _job_running(jobs, "ci_scripts/preview_plan.py")


def _step_index(job: dict[str, Any], text: str) -> int:
    found = [
        i
        for i, step in enumerate(job["steps"])
        if text in str(step.get("run", "")) or text in str(step.get("uses", ""))
    ]
    assert len(found) == 1, f"expected one step with {text!r}, found {len(found)}"
    return found[0]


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


def test_a_preview_runs_only_on_the_pr_events_it_plans() -> None:
    triggers = _triggers(_load("preview.yml"))

    assert set(triggers) == {"pull_request"}
    assert set(triggers["pull_request"]["types"]) == _PREVIEW_EVENTS
    assert "branches" not in triggers["pull_request"]


def test_a_pr_without_the_preview_label_runs_no_job() -> None:
    jobs = _preview_jobs()
    plan = _preview_plan_job(jobs)

    assert _compact(jobs[plan].get("if")) == _PREVIEW_LABEL_GATE
    for name in jobs.keys() - {plan}:
        assert plan in _ancestors(jobs, name)


def test_the_plan_reads_the_event_the_pr_head_and_every_repository_variable() -> None:
    jobs = _preview_jobs()
    job = jobs[_preview_plan_job(jobs)]
    env = job["steps"][_step_index(job, "ci_scripts/preview_plan.py")]["env"]

    assert _compact(env["EVENT"]) == "${{github.event.action}}"
    assert _compact(env["SHA"]) == "${{github.event.pull_request.head.sha}}"
    assert _compact(env["PR"]) == "${{github.event.pull_request.number}}"
    assert set(env) == {"EVENT", "SHA", "PR"} | _PREVIEW_VARIABLES
    for variable in _PREVIEW_VARIABLES:
        assert _compact(env[variable]) == f"${{{{vars.{variable}}}}}"


@pytest.mark.parametrize("action", ["deploy", "teardown"])
def test_nothing_reaches_google_cloud_until_every_variable_is_set(action: str) -> None:
    jobs = _preview_jobs()
    plan = _preview_plan_job(jobs)
    acting = [name for name, job in jobs.items() if "gcloud " in _runs(job)]
    summaries = [
        step
        for step in jobs[plan]["steps"]
        if "GITHUB_STEP_SUMMARY" in str(step.get("run", ""))
        and _compact(step.get("if")) == "${{steps.plan.outputs.configured!='true'}}"
    ]

    assert acting
    for name in acting:
        assert f"needs.{plan}.outputs.configured=='true'" in _compact(jobs[name].get("if"))
    assert summaries, "no step says in the job summary why no preview was touched"
    assert any(
        f"needs.{plan}.outputs.action=='{action}'" in _compact(jobs[name].get("if"))
        for name in acting
    )


def test_only_a_run_that_touches_the_preview_can_take_the_pending_place_in_its_queue() -> None:
    workflow = _load("preview.yml")
    jobs = workflow["jobs"]
    acting = {
        _job_running(jobs, "gcloud run deploy"),
        _job_running(jobs, "gcloud run services delete"),
    }

    assert "concurrency" not in workflow
    for name in jobs.keys() - acting:
        assert "concurrency" not in jobs[name]
    for name in acting:
        concurrency = jobs[name]["concurrency"]
        assert _compact(concurrency["group"]) == "preview-${{github.event.pull_request.number}}"
        assert concurrency["cancel-in-progress"] is False


def test_a_draft_onto_a_feature_branch_is_not_deployed_but_is_still_torn_down() -> None:
    jobs = _preview_jobs()
    deploy = _job_running(jobs, "gcloud run deploy")
    teardown = _job_running(jobs, "gcloud run services delete")

    assert _DRAFT_GUARD in _compact(jobs[deploy]["if"])
    assert "draft" not in _compact(jobs[teardown]["if"])


@pytest.mark.parametrize("command", ["gcloud run deploy", "gcloud run services delete"])
def test_google_credentials_come_only_from_workload_identity_federation(command: str) -> None:
    jobs = _preview_jobs()
    job = jobs[_job_running(jobs, command)]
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

    assert _compact(checkout[0]["with"]["ref"]) == "${{github.event.pull_request.head.sha}}"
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
    assert accessing < _step_index(job, _STICKY_COMMENT)


def test_one_sticky_comment_is_posted_on_deploy_and_deleted_on_teardown() -> None:
    jobs = _preview_jobs()
    deploy = _steps_using(jobs[_job_running(jobs, "gcloud run deploy")], _STICKY_COMMENT)
    teardown = _steps_using(jobs[_job_running(jobs, "gcloud run services delete")], _STICKY_COMMENT)

    assert len(deploy) == 1
    assert len(teardown) == 1
    assert deploy[0]["with"]["header"] == teardown[0]["with"]["header"] == "preview"
    assert "delete" not in deploy[0]["with"]
    assert teardown[0]["with"]["delete"] is True


def test_the_comment_names_the_url_and_the_sha_the_preview_was_built_from() -> None:
    jobs = _preview_jobs()
    job = jobs[_job_running(jobs, "gcloud run deploy")]
    message = _compact(_steps_using(job, _STICKY_COMMENT)[0]["with"]["message"])

    assert "${{steps.deploy.outputs.url}}" in message
    assert "${{github.event.pull_request.head.sha}}" in message


def test_the_comment_says_to_sign_in_with_the_access_domain_and_when_data_is_lost() -> None:
    jobs = _preview_jobs()
    job = jobs[_job_running(jobs, "gcloud run deploy")]
    message = _steps_using(job, _STICKY_COMMENT)[0]["with"]["message"]

    assert "Sign in with your" in message
    assert "${{ vars.PREVIEW_ACCESS_DOMAIN }}" in message
    assert "15 minutes" in message
    assert "proxy" not in message


def test_a_teardown_deletes_the_service_and_every_image_of_the_pr() -> None:
    jobs = _preview_jobs()
    job = jobs[_job_running(jobs, "gcloud run services delete")]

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
    jobs = _preview_jobs()
    job = jobs[_job_running(jobs, "gcloud run services delete")]

    step = next(step for step in job["steps"] if delete in step.get("run", ""))

    assert "2>&1" in step["run"]
    assert "NOT_FOUND|cannot find|not found" in step["run"]
    assert "exit 1" in step["run"]


def test_every_event_the_preview_runs_on_is_one_the_plan_accepts() -> None:
    script = Path(__file__).parents[1] / "ci_scripts" / "preview_plan.py"
    types = _triggers(_load("preview.yml"))["pull_request"]["types"]

    for event in types:
        completed = subprocess.run(
            [sys.executable, str(script), "--event", event, "--pr", "1", "--sha", "a" * 40],
            capture_output=True,
            text=True,
            check=False,
        )
        assert completed.returncode == 0, completed.stderr


def test_a_label_added_to_a_closed_pr_deploys_nothing() -> None:
    jobs = _preview_jobs()
    deploy = _job_running(jobs, "gcloud run deploy")

    assert "github.event.pull_request.state=='open'" in _compact(jobs[deploy]["if"])


_OUTPUT_CHECK = "Refuse a plan that names another PR's preview"
# Every plan output a job acts on once it holds Google credentials, each with a value an
# edited plan script could print to aim that job at something other than PR 354's preview,
# or to take the opposite action to the one its event asks for.
_TAMPERED_OUTPUTS = {
    "action": "teardown",
    "service": "tz-ps-composer-pr-355",
    "repository": "other-repository",
    "package": "tz-ps-composer-pr-355",
    "image": "europe-west4-docker.pkg.dev/model-builder-dev/tz-ps-composer/tz-ps-composer-pr-355",
    "pr_tag": "pr-355",
    "sha_tag": "b" * 40,
    "runtime_service_account": "other@model-builder-dev.iam.gserviceaccount.com",
    "iap_service_agent": "service-987654321@gcp-sa-iap.iam.gserviceaccount.com",
    "access_member": "allUsers",
}
_CHECKED_OUTPUTS = list(_TAMPERED_OUTPUTS)
_POSIX_ONLY = pytest.mark.skipif(
    sys.platform == "win32", reason="the check is a bash step that only runs on ubuntu-latest"
)


def _output_check_steps() -> dict[str, dict[str, Any]]:
    jobs = _preview_jobs()
    steps: dict[str, dict[str, Any]] = {}
    for command in ["gcloud run deploy", "gcloud run services delete"]:
        name = _job_running(jobs, command)
        named = [step for step in jobs[name]["steps"] if step.get("name") == _OUTPUT_CHECK]
        assert len(named) == 1, f"expected one step named {_OUTPUT_CHECK!r} in {name}"
        steps[name] = named[0]
    return steps


def _planned_outputs() -> dict[str, str]:
    script = Path(__file__).parents[1] / "ci_scripts" / "preview_plan.py"
    completed = subprocess.run(
        [
            sys.executable,
            str(script),
            *("--event", "labeled", "--pr", "354", "--sha", "a" * 40),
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
    step: dict[str, Any], outputs: dict[str, str]
) -> subprocess.CompletedProcess[str]:
    environment = {
        "PATH": os.environ["PATH"],
        "EVENT": "labeled",
        "PR": "354",
        "SHA": "a" * 40,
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
        assert step["env"]["EVENT"] == "${{ github.event.action }}"
        assert step["env"]["PR"] == "${{ github.event.pull_request.number }}"
        assert step["env"]["SHA"] == "${{ github.event.pull_request.head.sha }}"
        for output in _CHECKED_OUTPUTS:
            assert step["env"][output.upper()] == f"${{{{ needs.plan.outputs.{output} }}}}"


@_POSIX_ONLY
@pytest.mark.parametrize("job", ["deploy", "teardown"])
def test_the_output_check_accepts_the_outputs_the_plan_script_builds(job: str) -> None:
    completed = _run_output_check(_output_check_steps()[job], _planned_outputs())

    assert completed.returncode == 0, completed.stderr


@_POSIX_ONLY
@pytest.mark.parametrize("job", ["deploy", "teardown"])
@pytest.mark.parametrize("output", _CHECKED_OUTPUTS)
def test_the_output_check_refuses_an_output_not_built_from_the_pr_number(
    job: str, output: str
) -> None:
    outputs = {**_planned_outputs(), output: _TAMPERED_OUTPUTS[output]}

    completed = _run_output_check(_output_check_steps()[job], outputs)

    assert completed.returncode != 0
    assert f"{output}=" in completed.stderr
