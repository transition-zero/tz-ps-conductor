from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
from types import ModuleType
from typing import Any

import pytest
import yaml
from tz_ps_testing.paths import REPOSITORY

_WORKFLOWS = REPOSITORY / ".github" / "workflows"
_SCRIPT = REPOSITORY / "backend" / "ci_scripts" / "ci_changes.py"
_SUITES = {
    "backend": "backend.yml",
    "frontend": "frontend.yml",
    "frontend_sdk": "frontend-sdk.yml",
    "e2e": "e2e.yml",
    "desktop": "desktop.yml",
}
_RULES = {**_SUITES, "backend": "backend-main.yml"}
# The workflows the suites call, which run with the suite's token.
_CALLED = ["backend-tests.yml", "backend-drift.yml"]
_POSIX_ONLY = pytest.mark.skipif(
    sys.platform == "win32", reason="the gate is a bash script that runs on ubuntu-latest"
)


def _load_ci_changes() -> ModuleType:
    spec = importlib.util.spec_from_file_location("ci_changes", _SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


ci_changes = _load_ci_changes()


def _load(name: str) -> dict[str, Any]:
    loaded: dict[str, Any] = yaml.safe_load((_WORKFLOWS / name).read_text(encoding="utf-8"))
    return loaded


def _triggers(workflow: dict[Any, Any]) -> dict[str, Any]:
    # PyYAML reads the bare key `on` as the boolean True.
    triggers: dict[str, Any] = workflow["on"] if "on" in workflow else workflow[True]
    return triggers


def _compact(expression: object) -> str:
    return "".join(str(expression).split())


def _ci_jobs() -> dict[str, Any]:
    jobs: dict[str, Any] = _load("ci.yml")["jobs"]
    return jobs


def _suite_jobs() -> dict[str, str]:
    return {
        name: job["uses"].removeprefix("./.github/workflows/")
        for name, job in _ci_jobs().items()
        if str(job.get("uses", "")).startswith("./.github/workflows/")
    }


def _selected(*paths: str) -> set[str]:
    chosen = ci_changes.select(list(paths), ci_changes.load_rules(REPOSITORY))
    return {suite for suite, needed in chosen.items() if needed}


@pytest.mark.parametrize(
    ("paths", "suites"),
    [
        (["frontend/src/app.tsx"], {"frontend", "e2e"}),
        (["README.md", "docs/specs/2026-12-01-x-design.md"], set()),
        (["frontend/README.md", "backend/CLAUDE.md"], set()),
        (["contracts/openapi/openapi.json"], {"backend", "frontend", "frontend_sdk", "e2e"}),
        (["backend/src/module.py", "docs/module.py"], {"backend", "e2e"}),
        (["docs/examples/pypsa/example.ipynb"], {"backend"}),
        (["docs/examples/pypsa/README.md"], set()),
        (["frontend/pnpm-lock.yaml"], {"frontend", "frontend_sdk", "e2e"}),
        (["frontend-sdk/src/index.ts"], {"frontend", "frontend_sdk", "e2e"}),
        (["desktop/src/main.ts"], {"desktop"}),
        ([".github/actions/desktop-build/action.yml"], {"desktop"}),
        ([".github/workflows/backend-tests.yml"], {"backend"}),
        ([".github/workflows/backend-drift.yml"], {"backend"}),
        ([".github/workflows/backend-main.yml"], {"backend"}),
        ([".github/workflows/ci.yml"], set(_SUITES)),
        (["backend/ci_scripts/ci_changes.py"], set(_SUITES)),
        ([], set()),
    ],
)
def test_a_pr_runs_only_the_suites_its_changed_files_need(
    paths: list[str], suites: set[str]
) -> None:
    assert _selected(*paths) == suites


@pytest.mark.parametrize("files", [_SUITES, _RULES], ids=["called", "rules"])
@pytest.mark.parametrize("suite", sorted(_SUITES))
@pytest.mark.parametrize(
    "patterns",
    [["unrelated/**"], ["unrelated/**", "!.github/workflows/**"]],
    ids=["left-out", "negated"],
)
def test_a_change_to_a_suites_workflow_runs_that_suite_whatever_its_paths_say(
    files: dict[str, str], suite: str, patterns: list[str]
) -> None:
    rules = {name: list(patterns) for name in _SUITES}

    chosen = ci_changes.select([f".github/workflows/{files[suite]}"], rules)

    assert {name for name, needed in chosen.items() if needed} == {suite}


def test_each_suite_reads_its_rules_from_its_workflows_push_paths() -> None:
    rules = ci_changes.load_rules(REPOSITORY)

    assert set(rules) == set(_SUITES)
    assert ci_changes.RULES == _RULES
    for suite, workflow in _RULES.items():
        assert rules[suite] == _triggers(_load(workflow))["push"]["paths"]


@pytest.mark.parametrize(
    ("path", "patterns", "matches"),
    [
        ("backend/a/b.py", ["backend/**"], True),
        ("backend/a/b.md", ["backend/**", "!backend/**/*.md"], False),
        ("backend/a/b.md", ["!backend/**/*.md", "backend/**"], True),
        ("backend/b.md", ["backend/**", "!backend/**/*.md"], False),
        ("a/b/c.md", ["a/*.md"], False),
        ("a/c.md", ["a/*.md"], True),
        ("backendx/a.py", ["backend/**"], False),
    ],
)
def test_a_pattern_matches_as_a_github_path_filter_does(
    path: str, patterns: list[str], matches: bool
) -> None:
    assert ci_changes.matches(path, patterns) is matches


@pytest.mark.parametrize("pattern", ["backend/?.py", "backend/[ab].py", "backend/a+.py"])
def test_a_pattern_this_cannot_read_is_refused(pattern: str) -> None:
    with pytest.raises(ValueError, match="pattern"):
        ci_changes.matches("backend/a.py", [pattern])


def test_the_script_reads_nul_separated_paths_and_writes_one_output_per_suite() -> None:
    completed = subprocess.run(
        [sys.executable, str(_SCRIPT)],
        input="frontend/src/app.tsx\0docs/notes.md\0",
        capture_output=True,
        text=True,
        check=True,
    )

    assert completed.stdout.splitlines() == [
        "backend=false",
        "frontend=true",
        "frontend_sdk=false",
        "e2e=true",
        "desktop=false",
    ]


def test_ci_runs_on_every_pull_request_and_nothing_else() -> None:
    triggers = _triggers(_load("ci.yml"))

    assert set(triggers) == {"pull_request"}
    assert set(triggers["pull_request"]) == {"types"}
    assert triggers["pull_request"]["types"] == [
        "opened",
        "synchronize",
        "reopened",
        "ready_for_review",
        "labeled",
    ]


@pytest.mark.parametrize("suite", sorted(_SUITES))
def test_a_suite_runs_on_a_pr_only_through_ci(suite: str) -> None:
    called = _triggers(_load(_SUITES[suite]))
    rules = _triggers(_load(_RULES[suite]))

    assert "pull_request" not in called
    assert "pull_request" not in rules
    assert "workflow_call" in called
    assert rules["push"]["branches"] == ["main"]
    for workflow in {_SUITES[suite], _RULES[suite]}:
        assert "labeled" not in (_WORKFLOWS / workflow).read_text(encoding="utf-8")


def test_the_backend_runs_on_main_only_through_its_wrapper() -> None:
    wrapper = _load("backend-main.yml")
    jobs = wrapper["jobs"]

    assert "push" not in _triggers(_load("backend.yml"))
    assert jobs["backend"]["uses"] == "./.github/workflows/backend.yml"
    assert jobs["backend"]["permissions"] == {"contents": "read"}
    assert {"tracking-issue", "alert"} <= set(jobs)
    assert "concurrency" not in _load("backend.yml")


def test_ci_calls_each_suite_only_when_its_changes_need_it() -> None:
    jobs = _ci_jobs()
    calls = _suite_jobs()

    assert sorted(calls.values()) == sorted(_SUITES.values())
    for name, workflow in calls.items():
        [suite] = [key for key, file in _SUITES.items() if file == workflow]
        assert jobs[name]["needs"] == "changes"
        assert _compact(jobs[name]["if"]) == f"needs.changes.outputs.{suite}=='true'"
        assert jobs[name].get("secrets") != "inherit"
    assert set(jobs["changes"]["outputs"]) == set(_SUITES)


def test_ci_lists_the_changes_from_the_merge_base_to_the_pr_head() -> None:
    changes = _ci_jobs()["changes"]
    [checkout] = [step for step in changes["steps"] if "actions/checkout" in step.get("uses", "")]
    select = next(step for step in changes["steps"] if step.get("id") == "select")

    assert "ref" not in checkout["with"]
    assert checkout["with"]["fetch-depth"] == 0
    assert _compact(select["env"]["HEAD_SHA"]) == "${{github.event.pull_request.head.sha}}"
    assert (
        'git diff --no-renames --name-only -z "$(git merge-base "origin/$BASE" "$HEAD_SHA")"'
        ' "$HEAD_SHA"' in select["run"]
    )
    assert "ci_changes.py" in select["run"]


def test_ci_builds_the_desktop_app_unsigned_with_only_the_token_it_needs() -> None:
    [name] = [name for name, workflow in _suite_jobs().items() if workflow == "desktop.yml"]
    job = _ci_jobs()[name]

    assert job["with"] == {"version": "", "wheel_version": "", "sign": False}
    assert {key: _compact(value) for key, value in job["secrets"].items()} == {
        "TZ_HIGHS_TOKEN": "${{secrets.TZ_HIGHS_TOKEN}}"
    }


_DRAFT_GUARD = "!github.event.pull_request.draft||github.event.pull_request.base.ref=='main'"
_HEAD_REPOSITORY = "github.event.pull_request.head.repo.full_name"


def test_a_fork_pr_runs_only_the_desktop_job_that_needs_no_secret() -> None:
    jobs = _load("desktop.yml")["jobs"]
    fork_checks = jobs["fork-checks"]

    assert _compact(jobs["package"]["if"]) == (
        f"(github.event_name!='pull_request'||{_DRAFT_GUARD})"
        f"&&(github.event_name!='pull_request'||{_HEAD_REPOSITORY}==github.repository)"
    )
    assert _compact(fork_checks["if"]) == (
        f"github.event_name=='pull_request'&&{_HEAD_REPOSITORY}!=github.repository"
        f"&&({_DRAFT_GUARD})"
    )
    assert "secrets." not in json.dumps(fork_checks)


def test_the_tests_gate_waits_for_every_suite_whatever_their_result() -> None:
    tests = _ci_jobs()["tests"]

    assert _compact(tests["if"]) == "always()"
    assert set(tests["needs"]) == {"changes", *_suite_jobs()}


def test_a_label_neither_rebuilds_nor_cancels_the_maintainability_report() -> None:
    # A `labeled` run of ci.yml cancels the run before it, so the report cannot live there.
    workflow = _load("maintainability.yml")
    [report] = workflow["jobs"].values()

    assert "maintainability" not in _ci_jobs()
    assert "labeled" not in _triggers(workflow)["pull_request"]["types"]
    assert _compact(workflow["concurrency"]["group"]) == (
        "maintainability-${{github.event.pull_request.number}}"
    )
    assert report["permissions"]["pull-requests"] == "write"
    assert "github.event.pull_request.head.repo.full_name==github.repository" in _compact(
        report["if"]
    )


@pytest.mark.parametrize("workflow", sorted({*_SUITES.values(), *_CALLED}))
def test_no_suite_asks_for_more_than_its_callers_token(workflow: str) -> None:
    # GitHub refuses the whole call when a called job asks for more than ci.yml grants,
    # before any job's `if` is read.
    loaded = _load(workflow)

    assert loaded.get("permissions", {"contents": "read"}) == {"contents": "read"}, workflow
    for name, job in loaded["jobs"].items():
        assert job.get("permissions", {"contents": "read"}) == {"contents": "read"}, name


def _needs(changes: str, suites: dict[str, tuple[str | None, str]]) -> dict[str, Any]:
    names = {workflow: name for name, workflow in _suite_jobs().items()}
    outputs = {suite: needed for suite, (needed, _) in suites.items() if needed is not None}
    needs: dict[str, Any] = {"changes": {"result": changes, "outputs": outputs}}
    for suite, (_, result) in suites.items():
        needs[names[_SUITES[suite]]] = {"result": result, "outputs": {}}
    return needs


def _gate(needs: dict[str, Any], draft: bool = False, base: str = "main") -> int:
    [step] = _ci_jobs()["tests"]["steps"]
    completed = subprocess.run(
        ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", step["run"]],
        env={
            "PATH": os.environ["PATH"],
            "NEEDS": json.dumps(needs),
            "DRAFT": "true" if draft else "false",
            "BASE": base,
        },
        capture_output=True,
        text=True,
        check=False,
    )
    return completed.returncode


_ALL_PASS: dict[str, tuple[str | None, str]] = {
    "backend": ("true", "success"),
    "frontend": ("false", "skipped"),
    "frontend_sdk": ("false", "skipped"),
    "e2e": ("true", "success"),
    "desktop": ("false", "skipped"),
}


@_POSIX_ONLY
@pytest.mark.parametrize(
    ("changes", "overrides", "draft", "base", "passes"),
    [
        ("success", {}, False, "main", True),
        ("failure", {}, False, "main", False),
        ("success", {"backend": ("true", "failure")}, False, "main", False),
        ("success", {"backend": ("true", "cancelled")}, False, "main", False),
        ("success", {"backend": ("true", "skipped")}, False, "main", False),
        ("success", {"backend": (None, "skipped")}, False, "main", False),
        ("success", {"desktop": ("false", "success")}, False, "main", False),
        ("success", {"backend": ("true", "skipped")}, True, "main", False),
        ("success", {"backend": ("true", "skipped")}, True, "feature", True),
        ("success", {"backend": ("true", "failure")}, True, "feature", False),
    ],
)
def test_the_tests_gate_passes_only_when_every_needed_suite_passed(
    changes: str,
    overrides: dict[str, tuple[str | None, str]],
    draft: bool,
    base: str,
    passes: bool,
) -> None:
    needs = _needs(changes, {**_ALL_PASS, **overrides})

    assert (_gate(needs, draft=draft, base=base) == 0) is passes


@_POSIX_ONLY
@pytest.mark.parametrize(("result", "passes"), [("success", True), ("failure", False)])
def test_the_tests_gate_judges_a_suite_it_does_not_name(result: str, passes: bool) -> None:
    needs = _needs("success", _ALL_PASS)
    needs["changes"]["outputs"]["load_tests"] = "true"
    needs["load-tests"] = {"result": result, "outputs": {}}

    assert (_gate(needs) == 0) is passes
