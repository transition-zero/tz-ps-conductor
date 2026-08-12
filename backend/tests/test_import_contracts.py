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
        "tz_ps_durable_runner may only depend on tz_ps_models, tz_ps_ports, "
        "and tz_ps_datawarehouse",
    ):
        assert "tz_ps_osemosys" in _forbidden(config, name)["forbidden_modules"]


def test_every_framework_package_is_installed_by_the_deployment() -> None:
    """A framework installed but never discovered reads as having no component
    types at all: defaults resolve to nothing and no error says why.

    CI syncs every extra, so it cannot catch a framework the deployment does not
    install. This reads the extras the Dockerfile actually passes.
    """
    import re
    import tomllib

    root = Path(__file__).resolve().parents[1]
    dockerfile = (root / "Dockerfile").read_text(encoding="utf-8")
    synced = set(re.findall(r"--extra\s+([\w-]+)", dockerfile))
    assert synced, "no --extra found in the Dockerfile; this test needs updating"

    with (root / "pyproject.toml").open("rb") as handle:
        extras = tomllib.load(handle)["project"]["optional-dependencies"]
    installed = {
        requirement.split("[")[0].strip()
        for extra in synced
        for requirement in extras.get(extra, [])
    }

    # Every workspace member advertising a framework must be reachable from them.
    for member in sorted((root / "libs").iterdir()):
        pyproject = member / "pyproject.toml"
        if not pyproject.is_file():
            continue
        with pyproject.open("rb") as handle:
            data = tomllib.load(handle)
        entry_points = data.get("project", {}).get("entry-points", {})
        if "tz_ps_composer.frameworks" not in entry_points:
            continue
        distribution = data["project"]["name"]
        assert distribution in installed, (
            f"{distribution} declares a framework entry point but the Dockerfile's "
            f"extras ({', '.join(sorted(synced))}) do not install it, so a deployed "
            f"service would silently have no such framework."
        )
