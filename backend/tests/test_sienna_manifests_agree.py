from __future__ import annotations

import tomllib
from pathlib import Path
from typing import Any

_BACKEND = Path(__file__).resolve().parents[1]
_RUNTIME_MANIFEST = _BACKEND / "runtimes" / "sienna" / "Manifest.toml"
_TESTS_MANIFEST = _BACKEND / "tests" / "julia" / "Manifest.toml"

# The packages the test project reads Composer's documents with; the runtime solves with
# the same ones.
_PINNED_IN_BOTH = frozenset(
    {"PowerSystems", "InfrastructureSystems", "InfraStore", "PowerCoreOpenAPIModels"}
)


def _read_pins(path: Path) -> dict[str, tuple[str | None, str | None]]:
    with path.open("rb") as file:
        manifest: dict[str, Any] = tomllib.load(file)
    pins = {}
    for name, entries in manifest["deps"].items():
        (entry,) = entries
        pins[name] = (entry.get("version"), entry.get("git-tree-sha1"))
    return pins


def _list_disagreements(
    runtime: dict[str, tuple[str | None, str | None]],
    tests: dict[str, tuple[str | None, str | None]],
) -> list[str]:
    shared = runtime.keys() & tests.keys()
    missing = sorted(_PINNED_IN_BOTH - shared)
    differing = sorted(name for name in shared if runtime[name] != tests[name])
    return [f"{name} is not in both manifests" for name in missing] + [
        f"{name}: the runtime pins {runtime[name]}, the tests pin {tests[name]}"
        for name in differing
    ]


def test_the_runtime_and_the_test_project_pin_the_same_packages() -> None:
    # Act
    disagreements = _list_disagreements(_read_pins(_RUNTIME_MANIFEST), _read_pins(_TESTS_MANIFEST))

    # Assert
    assert disagreements == []


def test_a_package_pinned_at_another_tree_hash_is_named() -> None:
    # Arrange
    runtime = _read_pins(_RUNTIME_MANIFEST)
    tests = dict(runtime)
    version, _ = tests["PowerSystems"]
    tests["PowerSystems"] = (version, "0" * 40)

    # Act
    disagreements = _list_disagreements(runtime, tests)

    # Assert
    assert disagreements == [
        f"PowerSystems: the runtime pins {runtime['PowerSystems']}, the tests pin "
        f"{(version, '0' * 40)}"
    ]


def test_a_package_missing_from_one_manifest_is_named() -> None:
    # Arrange
    runtime = _read_pins(_RUNTIME_MANIFEST)
    tests = {name: pin for name, pin in runtime.items() if name != "PowerSystems"}

    # Act
    disagreements = _list_disagreements(runtime, tests)

    # Assert
    assert disagreements == ["PowerSystems is not in both manifests"]
