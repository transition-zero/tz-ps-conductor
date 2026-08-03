"""Tests for the CI matrix derived from ``requires-python``.

Loaded by file path because ci_scripts is not part of the installed package
(see test_generate_openapi_components.py for the same pattern).
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path
from types import ModuleType

import pytest


def _load_python_versions() -> ModuleType:
    path = Path(__file__).parents[1] / "ci_scripts" / "python_versions.py"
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
