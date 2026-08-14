from __future__ import annotations

import re
import tomllib
from pathlib import Path
from typing import Any

import pytest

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


def _sync_invocations(text: str) -> list[str]:
    """The `uv sync` commands a shell or Dockerfile actually runs.

    Comment lines are skipped: a commented-out `--extra` installs nothing, and
    counting it would let the guard pass on a deployment that ships without it.
    """
    joined = re.sub(r"\\\n\s*", " ", text)
    return [
        line
        for line in joined.splitlines()
        if "uv sync" in line and not line.lstrip().startswith("#")
    ]


def _extras_installed(root: Path, invocation: str) -> tuple[str, set[str]]:
    """The distributions an invocation installs, following `name[extra]` chains."""
    package = re.search(r"--package\s+([\w-]+)", invocation)
    extras = set(re.findall(r"--extra\s+([\w-]+)", invocation))
    assert package and extras, f"cannot read package/extras from: {invocation!r}"

    def optional(pyproject: Path) -> dict[str, list[str]]:
        with pyproject.open("rb") as handle:
            data = tomllib.load(handle)
        found: dict[str, list[str]] = data["project"].get("optional-dependencies", {})
        return found

    members = {
        _distribution(member / "pyproject.toml"): member / "pyproject.toml"
        for member in (root / "libs").iterdir()
        if (member / "pyproject.toml").is_file()
    }
    members[_distribution(root / "pyproject.toml")] = root / "pyproject.toml"

    installed: set[str] = set()
    pending = [(members[package.group(1)], extra) for extra in extras]
    while pending:
        pyproject, extra = pending.pop()
        for requirement in optional(pyproject).get(extra, []):
            name, _, rest = requirement.partition("[")
            installed.add(name.strip())
            if rest and name.strip() in members:
                pending.append((members[name.strip()], rest.rstrip("]").strip()))
    return package.group(1), installed


def _distribution(pyproject: Path) -> str:
    with pyproject.open("rb") as handle:
        return str(tomllib.load(handle)["project"]["name"])


def _framework_distributions(root: Path) -> list[str]:
    found = []
    for member in sorted((root / "libs").iterdir()):
        pyproject = member / "pyproject.toml"
        if not pyproject.is_file():
            continue
        with pyproject.open("rb") as handle:
            data = tomllib.load(handle)
        if "tz_ps_composer.frameworks" in data.get("project", {}).get("entry-points", {}):
            found.append(str(data["project"]["name"]))
    return found


@pytest.mark.parametrize("deployment", ["Dockerfile", "scripts/serve.sh"])
def test_every_framework_package_is_installed_by_the_deployment(deployment: str) -> None:
    """A framework installed but never discovered reads as having no component
    types at all: defaults resolve to nothing and no error says why.

    CI syncs every extra, so it cannot catch a framework a deployment does not
    install. This reads what the deployment actually runs.
    """
    root = Path(__file__).resolve().parents[1]
    invocations = _sync_invocations((root / deployment).read_text(encoding="utf-8"))
    assert invocations, f"no uv sync found in {deployment}; this test needs updating"

    for invocation in invocations:
        _, installed = _extras_installed(root, invocation)
        for distribution in _framework_distributions(root):
            assert distribution in installed, (
                f"{distribution} declares a framework entry point but {deployment} "
                f"does not install it, so a deployed service would silently have no "
                f"such framework."
            )
