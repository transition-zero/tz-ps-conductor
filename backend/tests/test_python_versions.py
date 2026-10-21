"""Tests for the CI matrix derived from ``requires-python``.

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
_FLOOR = ">=3.12,<3.14"


def _load_python_versions() -> ModuleType:
    path = _BACKEND / "ci_scripts" / "python_versions.py"
    spec = importlib.util.spec_from_file_location("python_versions", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


versions = _load_python_versions()


class TestSupportedVersions:
    def test_spans_the_range_oldest_first(self) -> None:
        assert versions.supported_versions(">=3.11,<3.14") == ["3.11", "3.12", "3.13"]

    def test_a_single_version_range(self) -> None:
        assert versions.supported_versions(">=3.13,<3.14") == ["3.13"]

    def test_tolerates_whitespace_between_clauses(self) -> None:
        assert versions.supported_versions(">=3.11, <3.13") == ["3.11", "3.12"]

    def test_an_empty_range_raises(self) -> None:
        with pytest.raises(ValueError, match="admits no version"):
            versions.supported_versions(">=3.13,<3.13")

    @pytest.mark.parametrize("requires_python", [">=3.11", "<3.14", ">=3.11,<3.14,!=3.12", ""])
    def test_a_range_without_exactly_one_of_each_bound_raises(self, requires_python: str) -> None:
        with pytest.raises(ValueError):
            versions.supported_versions(requires_python)

    @pytest.mark.parametrize(
        "requires_python", [">=3.11,>=3.12,<3.14", ">=3.11,<3.13,<3.14", ">=3.11,>=3.11,<3.14"]
    )
    def test_a_repeated_bound_raises_rather_than_taking_the_last(
        self, requires_python: str
    ) -> None:
        # Left unchecked, the later clause silently wins and the matrix shrinks.
        with pytest.raises(ValueError, match="repeats"):
            versions.supported_versions(requires_python)

    @pytest.mark.parametrize("requires_python", [">=3.11,<=3.13", "~=3.11", ">=3.11,<4.0"])
    def test_an_unevaluatable_specifier_raises_rather_than_guessing(
        self, requires_python: str
    ) -> None:
        with pytest.raises(ValueError, match="unsupported requires-python clause"):
            versions.supported_versions(requires_python)


class TestReadRequiresPython:
    def test_reads_the_projects_own_specifier(self) -> None:
        # No literal version here: bumping requires-python must be the whole
        # edit, so this asserts the specifier parses, not what it currently says.
        assert versions.supported_versions(versions.read_requires_python())


def _read_toml(path: Path) -> dict[str, Any]:
    return tomllib.loads(path.read_text(encoding="utf-8"))


def test_every_member_requires_python_3_12_to_3_13() -> None:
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
    assert ruff["target-version"] == "py312"


@pytest.mark.parametrize("job", ["test", "bdd-git-sqlite"])
def test_the_ci_matrix_is_3_12_and_3_13_on_linux_and_the_latest_on_windows(job: str) -> None:
    assert versions.supported_versions(versions.read_requires_python()) == ["3.12", "3.13"]
    workflow = yaml.safe_load(
        (_REPO / ".github" / "workflows" / "backend.yml").read_text(encoding="utf-8")
    )
    matrix = workflow["jobs"][job]["strategy"]["matrix"]
    assert matrix["python-version"] == "${{ fromJSON(needs.versions.outputs.all) }}"
    windows = [leg for leg in matrix["include"] if leg["os"] == "windows-latest"]
    assert windows
    assert {leg["python-version"] for leg in windows} == {"${{ needs.versions.outputs.latest }}"}


# "3.11" as a version: no digit or "." before it (so 13.11 and 3.3.11 do not
# match) and no digit after it (so 3.110 does not).
_PYTHON_3_11 = re.compile(r"(?<![\d.])3\.11(?!\d)|py311|cp311")


def _may_name_python_3_11(path: str) -> bool:
    # The lock records wheels for every Python a dependency ships; dated specs
    # are history; this file's parser tests use 3.11 as an arbitrary bound.
    return (
        Path(path).name == "uv.lock"
        or path.startswith("docs/specs/2")
        or path == "backend/tests/test_python_versions.py"
    )


def test_no_tracked_file_names_python_3_11_outside_the_parser_tests() -> None:
    git = shutil.which("git")
    if git is None or not (_REPO / ".git").exists():
        pytest.skip("not a git checkout")
    tracked = subprocess.run(
        [git, "ls-files", "-z"], cwd=_REPO, capture_output=True, check=True
    ).stdout.decode("utf-8")
    offenders = []
    for path in filter(None, tracked.split("\0")):
        if _may_name_python_3_11(path):
            continue
        try:
            text = (_REPO / path).read_text(encoding="utf-8")
        except (UnicodeDecodeError, FileNotFoundError, IsADirectoryError):
            continue
        offenders += [
            f"{path}:{number}"
            for number, line in enumerate(text.splitlines(), start=1)
            if _PYTHON_3_11.search(line)
        ]
    assert offenders == []
