"""Tests for the CI Python version derived from ``requires-python``.

Loaded by file path because ci_scripts is not part of the installed package.
"""

from __future__ import annotations

import importlib.util
import json
import re
import shutil
import subprocess
import sys
import tomllib
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
import yaml

_BACKEND = Path(__file__).parents[1]
_REPO = _BACKEND.parent
_RANGE = ">=3.13,<3.15"


def _load_python_versions() -> ModuleType:
    path = _BACKEND / "ci_scripts" / "python_versions.py"
    spec = importlib.util.spec_from_file_location("python_versions", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


versions = _load_python_versions()


class TestListSupportedVersions:
    def test_a_single_version_range(self) -> None:
        assert versions.list_supported_versions(">=3.13,<3.14") == ["3.13"]

    def test_a_wider_range_lists_every_minor_oldest_first(self) -> None:
        assert versions.list_supported_versions(">=3.13,<3.16") == ["3.13", "3.14", "3.15"]

    def test_tolerates_whitespace_between_clauses(self) -> None:
        assert versions.list_supported_versions(">=3.11, <3.12") == ["3.11"]

    @pytest.mark.parametrize("requires_python", [">=3.13,<3.13", ">=3.14,<3.13"])
    def test_a_range_that_admits_no_version_raises(self, requires_python: str) -> None:
        with pytest.raises(ValueError, match="admits no"):
            versions.list_supported_versions(requires_python)

    @pytest.mark.parametrize("requires_python", [">=3.11", "<3.14", ">=3.11,<3.12,!=3.12", ""])
    def test_a_range_without_exactly_one_of_each_bound_raises(self, requires_python: str) -> None:
        with pytest.raises(ValueError):
            versions.list_supported_versions(requires_python)

    @pytest.mark.parametrize(
        "requires_python", [">=3.11,>=3.12,<3.13", ">=3.11,<3.12,<3.13", ">=3.11,>=3.11,<3.12"]
    )
    def test_a_repeated_bound_raises_rather_than_taking_the_last(
        self, requires_python: str
    ) -> None:
        # Left unchecked, the later clause silently wins.
        with pytest.raises(ValueError, match="repeats"):
            versions.list_supported_versions(requires_python)

    @pytest.mark.parametrize("requires_python", [">=3.11,<=3.11", "~=3.11", ">=3.11,<4.0"])
    def test_an_unevaluatable_specifier_raises_rather_than_guessing(
        self, requires_python: str
    ) -> None:
        with pytest.raises(ValueError, match="unsupported requires-python clause"):
            versions.list_supported_versions(requires_python)


def _floor() -> str:
    floor: str = versions.list_supported_versions(versions.read_requires_python())[0]
    return floor


def test_the_script_writes_the_floor_and_every_version_for_github_output() -> None:
    # Arrange
    script = _BACKEND / "ci_scripts" / "python_versions.py"

    # Act
    completed = subprocess.run(
        [sys.executable, str(script)], capture_output=True, text=True, check=True
    )

    # Assert
    outputs = dict(line.split("=", 1) for line in completed.stdout.splitlines())
    assert outputs.keys() == {"version", "all"}
    assert json.loads(outputs["all"]) == versions.list_supported_versions(
        versions.read_requires_python()
    )
    assert outputs["version"] == _floor()


def _read_toml(path: Path) -> dict[str, Any]:
    return tomllib.loads(path.read_text(encoding="utf-8"))


def test_every_member_requires_the_same_pythons_and_ruff_targets_the_floor() -> None:
    manifests = [
        _BACKEND / "pyproject.toml",
        _BACKEND / "release" / "pyproject.toml",
        *sorted((_BACKEND / "libs").glob("*/pyproject.toml")),
    ]
    found = {
        str(path.relative_to(_BACKEND)): _read_toml(path)["project"]["requires-python"]
        for path in manifests
    }
    assert found == dict.fromkeys(found, _RANGE)
    ruff = _read_toml(_BACKEND / "pyproject.toml")["tool"]["ruff"]
    assert ruff["target-version"] == "py" + _floor().replace(".", "")


def test_a_local_environment_is_built_on_the_floor() -> None:
    # uv otherwise builds a new environment on the newest Python it finds in range.
    assert (_BACKEND / ".python-version").read_text(encoding="utf-8").strip() == _floor()


_WORKFLOWS = _REPO / ".github" / "workflows"
_BACKEND_TESTS = "./.github/workflows/backend-tests.yml"


def _load_workflow(name: str) -> dict[str, Any]:
    loaded: dict[str, Any] = yaml.safe_load((_WORKFLOWS / name).read_text(encoding="utf-8"))
    return loaded


def _compact(expression: object) -> str:
    return "".join(str(expression).split())


def _test_calls(workflow: str) -> dict[str, str]:
    return {
        name: _compact(job["with"]["pythons"])
        for name, job in _load_workflow(workflow)["jobs"].items()
        if job.get("uses") == _BACKEND_TESTS
    }


# A Python minor written as a version: no digit or "." before it and no digit after it.
_PYTHON_MINOR = re.compile(r"(?<![\d.])3\.1\d(?!\d)")


@pytest.mark.parametrize("path", sorted(_WORKFLOWS.glob("*.yml")), ids=lambda path: path.name)
def test_no_workflow_names_a_python_version(path: Path) -> None:
    offenders = [
        number
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1)
        if _PYTHON_MINOR.search(line)
    ]
    assert offenders == []


def test_every_backend_test_job_runs_on_the_pythons_its_caller_names() -> None:
    jobs = _load_workflow("backend-tests.yml")["jobs"]
    calliope = jobs.pop("calliope")
    jobs.pop("pypsa-weightings")

    for job in jobs.values():
        assert _compact(job["strategy"]["matrix"]["python"]) == "${{fromJSON(inputs.pythons)}}"
        assert _compact(job["env"]["UV_PYTHON"]) == "${{matrix.python}}"
    assert _compact(calliope["env"]["UV_PYTHON"]) == "${{inputs.calliope_python}}"


def test_the_pypsa_weightings_job_runs_on_the_linux_floor_alone() -> None:
    # python_versions.py lists the versions oldest first, so the first is the floor.
    job = _load_workflow("backend-tests.yml")["jobs"]["pypsa-weightings"]

    assert _compact(job["if"]) == "inputs.common&&inputs.os=='ubuntu-latest'"
    assert "strategy" not in job
    assert _compact(job["env"]["UV_PYTHON"]) == "${{fromJSON(inputs.pythons)[0]}}"


def test_only_a_linux_leg_on_the_floor_runs_the_calliope_tests() -> None:
    for workflow in ["backend.yml", "nightly-release.yml", "release.yml"]:
        jobs = _load_workflow(workflow)["jobs"]
        calls = [job for job in jobs.values() if job.get("uses") == _BACKEND_TESTS]
        by_os = {_compact(job["with"]["os"]): job["with"].get("calliope_python") for job in calls}

        assert {os: python for os, python in by_os.items() if python} == {
            "ubuntu-latest": "${{ needs.versions.outputs.version }}"
        }, workflow


def test_a_pull_request_tests_the_backend_on_the_floor_alone() -> None:
    calls = _test_calls("backend.yml")

    assert calls
    assert set(calls.values()) == {"${{format('[\"{0}\"]',needs.versions.outputs.version)}}"}


def test_the_nightly_tests_every_python_on_linux_and_the_floor_elsewhere() -> None:
    jobs = _load_workflow("nightly-release.yml")["jobs"]
    calls = _test_calls("nightly-release.yml")
    by_os = {_compact(jobs[name]["with"]["os"]): pythons for name, pythons in calls.items()}

    assert by_os == {
        "ubuntu-latest": "${{needs.versions.outputs.all}}",
        "windows-latest": "${{format('[\"{0}\"]',needs.versions.outputs.version)}}",
        "macos-15": "${{format('[\"{0}\"]',needs.versions.outputs.version)}}",
    }


# A Python minor in an image tag, a python-build-standalone build name, or a
# site-packages path: `python3.13`, `python:3.13`, `cpython-3.13.16`.
_SHIPPED_PYTHON = re.compile(r"(?:cpython-|python:?)(?P<minor>3\.\d+)")


@pytest.mark.parametrize("path", ["Dockerfile", "desktop/scripts/payload.ts"])
def test_every_shipped_build_runs_the_python_ci_tests(path: str) -> None:
    text = (_REPO / path).read_text(encoding="utf-8")
    shipped = {match["minor"] for match in _SHIPPED_PYTHON.finditer(text)}
    assert shipped == {_floor()}


# "3.11" or "3.12" as a version: no digit or "." before it (so 13.11 and 3.3.11
# do not match) and no digit after it (so 3.110 does not).
_RETIRED_PYTHON = re.compile(r"(?<![\d.])3\.1[12](?!\d)|py31[12]|cp31[12]")


def _may_name_a_retired_python(path: str) -> bool:
    # The lock records wheels for every Python a dependency ships; dated specs
    # are history; this file's parser tests use 3.11 as an arbitrary bound.
    return (
        Path(path).name == "uv.lock"
        or path.startswith("docs/specs/2")
        or path == "backend/tests/test_python_versions.py"
    )


def test_no_tracked_file_names_python_3_11_or_3_12_outside_the_parser_tests() -> None:
    git = shutil.which("git")
    if git is None or not (_REPO / ".git").exists():
        pytest.skip("not a git checkout")
    tracked = subprocess.run(
        [git, "ls-files", "-z"], cwd=_REPO, capture_output=True, check=True
    ).stdout.decode("utf-8")
    offenders = []
    for path in filter(None, tracked.split("\0")):
        if _may_name_a_retired_python(path):
            continue
        try:
            text = (_REPO / path).read_text(encoding="utf-8")
        except (UnicodeDecodeError, FileNotFoundError, IsADirectoryError):
            continue
        offenders += [
            f"{path}:{number}"
            for number, line in enumerate(text.splitlines(), start=1)
            if _RETIRED_PYTHON.search(line)
        ]
    assert offenders == []
