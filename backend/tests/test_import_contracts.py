"""Tests for the import-linter configuration in pyproject.toml."""

from __future__ import annotations

import tomllib
from pathlib import Path
from typing import Any

_PYPROJECT = Path(__file__).parents[1] / "pyproject.toml"


def _import_linter_config() -> dict[str, Any]:
    with _PYPROJECT.open("rb") as file:
        config: dict[str, Any] = tomllib.load(file)["tool"]["importlinter"]
    return config


def _layered_packages(config: dict[str, Any]) -> set[str]:
    layered = next(contract for contract in config["contracts"] if contract["type"] == "layers")
    return {package.strip() for layer in layered["layers"] for package in layer.split("|")}


def test_every_root_package_has_a_layer() -> None:
    # import-linter silently ignores a root package that no layer names, so an
    # unlisted package would be wholly unconstrained rather than fail the lint.
    config = _import_linter_config()
    assert set(config["root_packages"]) == _layered_packages(config)
