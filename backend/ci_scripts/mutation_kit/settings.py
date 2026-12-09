from __future__ import annotations

import tomllib
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any


class SettingsError(Exception):
    pass


@dataclass(frozen=True)
class Level:
    name: str
    patterns: tuple[str, ...]
    markers: tuple[str, ...]


@dataclass(frozen=True)
class Package:
    name: str
    path: Path
    source: str
    tests: tuple[str, ...]
    ignore_tests: tuple[str, ...]
    do_not_mutate: tuple[str, ...]

    @property
    def mutants(self) -> Path:
        return self.path / "mutants"

    @property
    def mutated_source(self) -> Path:
        return self.mutants / self.source


@dataclass(frozen=True)
class Limits:
    workers: int
    coverage_shards: int
    mutmut_minutes: float
    matrix_minutes: float
    matrix_timeout_multiplier: float
    matrix_timeout_seconds: float


@dataclass(frozen=True)
class Settings:
    root: Path
    command: tuple[str, ...]
    install: str
    limits: Limits
    test_root: Path
    test_paths: tuple[str, ...]
    import_paths: tuple[Path, ...]
    pytest_args: tuple[str, ...]
    coverage_args: tuple[str, ...]
    skip_patterns: tuple[str, ...]
    equivalents: Path
    levels: tuple[Level, ...]
    packages: tuple[Package, ...]

    @property
    def python(self) -> Path:
        from .processes import get_interpreter

        return get_interpreter(self.command, self.root)

    def get_package(self, name: str) -> Package:
        for package in self.packages:
            if package.name == name:
                return package
        raise SettingsError(f"no package is named {name!r} in the settings")


_SECTIONS = {"run", "tests", "mutation", "levels", "package_defaults", "packages"}


def load_settings(path: Path) -> Settings:
    root = path.resolve().parent
    document = tomllib.loads(path.read_text(encoding="utf-8"))
    _validate_keys("the settings", document, _SECTIONS)
    try:
        return _build_settings(root, document)
    except KeyError as missing:
        raise SettingsError(f"the settings name no {missing}") from None


def _build_settings(root: Path, document: Mapping[str, Any]) -> Settings:
    run, tests, mutation = document["run"], document["tests"], document["mutation"]
    return Settings(
        root=root,
        command=tuple(run["command"]),
        install=run["install"],
        limits=_build_limits(run),
        test_root=root / tests["root"],
        test_paths=tuple(tests["paths"]),
        import_paths=tuple(root / path for path in tests.get("import_paths", ())),
        pytest_args=tuple(tests.get("pytest_args", ())),
        coverage_args=tuple(tests.get("coverage_args", ())),
        skip_patterns=tuple(mutation.get("skip_patterns", ())),
        equivalents=root / mutation["equivalents"],
        levels=tuple(_build_level(level) for level in document["levels"]),
        packages=_build_packages(root, document),
    )


_RUN_KEYS = {
    "command",
    "install",
    "workers",
    "coverage_shards",
    "mutmut_minutes",
    "matrix_minutes",
    "matrix_timeout_multiplier",
    "matrix_timeout_seconds",
}


def _build_limits(run: Mapping[str, Any]) -> Limits:
    _validate_keys("[run]", run, _RUN_KEYS)
    return Limits(
        workers=int(run["workers"]),
        coverage_shards=_read_shard_count(run),
        mutmut_minutes=float(run["mutmut_minutes"]),
        matrix_minutes=float(run["matrix_minutes"]),
        matrix_timeout_multiplier=float(run.get("matrix_timeout_multiplier", 3.0)),
        matrix_timeout_seconds=float(run.get("matrix_timeout_seconds", 60.0)),
    )


def _read_shard_count(run: Mapping[str, Any]) -> int:
    """One part needs no ``--shard`` option from the project, so one is the default."""
    count = int(run.get("coverage_shards", 1))
    if count < 1:
        raise SettingsError(f"[run] coverage_shards is {count}; it must be 1 or more")
    return count


def _build_level(level: Mapping[str, Any]) -> Level:
    _validate_keys("a [[levels]] entry", level, {"name", "patterns", "markers"})
    return Level(
        name=level["name"],
        patterns=tuple(level.get("patterns", ())),
        markers=tuple(level.get("markers", ())),
    )


_PACKAGE_KEYS = {"name", "path", "source", "tests", "ignore_tests", "do_not_mutate"}


def _build_packages(root: Path, document: Mapping[str, Any]) -> tuple[Package, ...]:
    defaults = document.get("package_defaults", {})
    _validate_keys("[package_defaults]", defaults, _PACKAGE_KEYS - {"name", "path"})
    packages = tuple(_build_package(root, defaults | entry) for entry in document["packages"])
    _validate_unique_names(packages)
    return packages


def _build_package(root: Path, entry: Mapping[str, Any]) -> Package:
    _validate_keys("a [[packages]] entry", entry, _PACKAGE_KEYS)
    return Package(
        name=entry["name"],
        path=root / entry["path"],
        source=entry["source"],
        tests=tuple(entry["tests"]),
        ignore_tests=tuple(entry.get("ignore_tests", ())),
        do_not_mutate=tuple(entry.get("do_not_mutate", ())),
    )


def _validate_unique_names(packages: tuple[Package, ...]) -> None:
    names = [package.name for package in packages]
    repeated = sorted({name for name in names if names.count(name) > 1})
    if repeated:
        raise SettingsError(f"more than one package is named {', '.join(repeated)}")


def _validate_keys(where: str, table: Mapping[str, Any], allowed: set[str]) -> None:
    unknown = sorted(set(table) - allowed)
    if unknown:
        raise SettingsError(f"{where} holds unknown keys: {', '.join(unknown)}")
