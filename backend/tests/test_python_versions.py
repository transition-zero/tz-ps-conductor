"""Tests for the CI Python version derived from ``requires-python``.

Loaded by file path because ci_scripts is not part of the installed package.
"""

from __future__ import annotations

import importlib.util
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
_FLOOR = ">=3.13,<3.14"


def _load_python_versions() -> ModuleType:
    path = _BACKEND / "ci_scripts" / "python_versions.py"
    spec = importlib.util.spec_from_file_location("python_versions", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


versions = _load_python_versions()


class TestSupportedVersion:
    def test_a_single_version_range(self) -> None:
        assert versions.supported_version(">=3.13,<3.14") == "3.13"

    def test_tolerates_whitespace_between_clauses(self) -> None:
        assert versions.supported_version(">=3.11, <3.12") == "3.11"

    @pytest.mark.parametrize("requires_python", [">=3.13,<3.13", ">=3.11,<3.14"])
    def test_a_range_of_other_than_one_version_raises(self, requires_python: str) -> None:
        with pytest.raises(ValueError, match="must admit exactly one"):
            versions.supported_version(requires_python)

    @pytest.mark.parametrize("requires_python", [">=3.11", "<3.14", ">=3.11,<3.12,!=3.12", ""])
    def test_a_range_without_exactly_one_of_each_bound_raises(self, requires_python: str) -> None:
        with pytest.raises(ValueError):
            versions.supported_version(requires_python)

    @pytest.mark.parametrize(
        "requires_python", [">=3.11,>=3.12,<3.13", ">=3.11,<3.12,<3.13", ">=3.11,>=3.11,<3.12"]
    )
    def test_a_repeated_bound_raises_rather_than_taking_the_last(
        self, requires_python: str
    ) -> None:
        # Left unchecked, the later clause silently wins.
        with pytest.raises(ValueError, match="repeats"):
            versions.supported_version(requires_python)

    @pytest.mark.parametrize("requires_python", [">=3.11,<=3.11", "~=3.11", ">=3.11,<4.0"])
    def test_an_unevaluatable_specifier_raises_rather_than_guessing(
        self, requires_python: str
    ) -> None:
        with pytest.raises(ValueError, match="unsupported requires-python clause"):
            versions.supported_version(requires_python)


class TestReadRequiresPython:
    def test_reads_the_projects_own_specifier(self) -> None:
        # No literal version here: bumping requires-python must be the whole
        # edit, so this asserts the specifier parses, not what it currently says.
        assert versions.supported_version(versions.read_requires_python())


def _read_toml(path: Path) -> dict[str, Any]:
    return tomllib.loads(path.read_text(encoding="utf-8"))


def test_every_member_requires_python_3_13() -> None:
    manifests = [
        _BACKEND / "pyproject.toml",
        _BACKEND / "release" / "pyproject.toml",
        *sorted((_BACKEND / "libs").glob("*/pyproject.toml")),
    ]
    found = {
        str(path.relative_to(_BACKEND)): _read_toml(path)["project"]["requires-python"]
        for path in manifests
    }
    assert found == dict.fromkeys(found, _FLOOR)
    ruff = _read_toml(_BACKEND / "pyproject.toml")["tool"]["ruff"]
    assert ruff["target-version"] == "py313"


@pytest.mark.parametrize("job", ["test", "bdd-git-sqlite"])
def test_the_ci_matrix_has_no_python_axis(job: str) -> None:
    workflow = yaml.safe_load(
        (_REPO / ".github" / "workflows" / "backend.yml").read_text(encoding="utf-8")
    )
    matrix = workflow["jobs"][job]["strategy"]["matrix"]
    assert "python-version" not in matrix
    assert all("python-version" not in leg for leg in matrix["include"])


# A Python minor in an image tag, a python-build-standalone build name, or a
# site-packages path: `python3.13`, `python:3.13`, `cpython-3.13.16`.
_SHIPPED_PYTHON = re.compile(r"(?:cpython-|python:?)(?P<minor>3\.\d+)")


@pytest.mark.parametrize("path", ["Dockerfile", "desktop/scripts/payload.ts"])
def test_every_shipped_build_runs_the_python_ci_tests(path: str) -> None:
    text = (_REPO / path).read_text(encoding="utf-8")
    shipped = {match["minor"] for match in _SHIPPED_PYTHON.finditer(text)}
    assert shipped == {versions.supported_version(versions.read_requires_python())}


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
