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
    layered = next((c for c in config["contracts"] if c["type"] == "layers"), None)
    assert layered is not None, "no layers contract in pyproject.toml"
    return {package.strip() for layer in layered["layers"] for package in layer.split("|")}


def test_every_root_package_has_a_layer() -> None:
    # import-linter does not flag a root package that no layer names: it is silently
    # unconstrained rather than a lint failure, so nothing but this test catches it.
    config = _import_linter_config()
    assert set(config["root_packages"]) == _layered_packages(config)


def _forbidden(config: dict[str, Any], name: str) -> dict[str, Any]:
    contract: dict[str, Any] | None = next(
        (c for c in config["contracts"] if c["name"] == name), None
    )
    assert contract is not None, f"no contract named {name!r}"
    return contract


def test_the_two_framework_packages_cannot_reach_each_other() -> None:
    # Siblings in one layer, separated by `|`: independent adapters onto the same
    # model, so neither may build on the other.
    config = _import_linter_config()
    assert "tz_ps_osemosys" in config["root_packages"]
    layered = next(c for c in config["contracts"] if c["type"] == "layers")
    siblings = next(layer for layer in layered["layers"] if "tz_ps_pypsa" in layer)
    assert "tz_ps_osemosys" in siblings


def test_nothing_above_a_framework_may_name_the_osemosys_package() -> None:
    config = _import_linter_config()
    for name in (
        "the runner does not know about frameworks",
        "tz_ps_http must not import the framework or solver packages",
    ):
        assert "tz_ps_osemosys" in _forbidden(config, name)["forbidden_modules"]
