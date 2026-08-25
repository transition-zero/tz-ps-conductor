"""The pinned import fixture, described by a manifest rather than trusted.

Test-side only. Nothing here ships: the manifest exists so a large downloaded file
can be reproduced, and so the size claims made about it are checked against the file
rather than asserted in prose.
"""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass, replace
from functools import cache
from pathlib import Path
from typing import Any

import pypsa
import pytest

# An unset variable and one a CI template exported empty mean the same thing, so the
# value is tested for truth rather than presence.
OPT_IN_ENV = "TZ_PS_PINNED_IMPORT_FIXTURE"

_REQUIRED = (
    "source_url",
    "version",
    "sha256",
    "licence",
    "cache_path",
    "multi_period",
    "dimensions",
)


class FixtureChecksumError(RuntimeError): ...


class FixtureDimensionError(RuntimeError): ...


@dataclass(frozen=True)
class Dimensions:
    buses: int
    snapshots: int
    rows_by_component: dict[str, int]
    size_on_disk: int

    def as_mapping(self) -> dict[str, Any]:
        return {
            "buses": self.buses,
            "snapshots": self.snapshots,
            "rows_by_component": dict(self.rows_by_component),
            "size_on_disk": self.size_on_disk,
        }


@dataclass(frozen=True)
class Manifest:
    source_url: str
    version: str
    sha256: str
    licence: str
    cache_path: str
    multi_period: bool
    dimensions: Dimensions

    @classmethod
    def from_mapping(cls, body: dict[str, Any]) -> Manifest:
        missing = [name for name in _REQUIRED if name not in body]
        if missing:
            raise ValueError(f"manifest is missing {', '.join(missing)}")
        if body["multi_period"]:
            # Structured (MultiIndex) snapshots are refused outright, so a multi-period
            # source makes every scale scenario unrunnable. Refused at the manifest
            # rather than discovered when the scale tests fail.
            raise ValueError("a multi-period source cannot be the pinned import fixture")
        return cls(
            source_url=str(body["source_url"]),
            version=str(body["version"]),
            sha256=str(body["sha256"]),
            licence=str(body["licence"]),
            cache_path=str(body["cache_path"]),
            multi_period=False,
            dimensions=Dimensions(**body["dimensions"]),
        )

    @classmethod
    def from_json(cls, path: Path) -> Manifest:
        return cls.from_mapping(json.loads(path.read_text(encoding="utf-8")))

    def as_mapping(self) -> dict[str, Any]:
        return {
            "source_url": self.source_url,
            "version": self.version,
            "sha256": self.sha256,
            "licence": self.licence,
            "cache_path": self.cache_path,
            "multi_period": self.multi_period,
            "dimensions": self.dimensions.as_mapping(),
        }

    def with_dimension(self, name: str, value: Any) -> Manifest:
        changed: dict[str, Any] = {name: value}
        return replace(self, dimensions=replace(self.dimensions, **changed))

    def check_against(self, path: Path) -> None:
        """Raise on the first dimension that disagrees, naming it and both values."""
        measured = dimensions_of(path)
        for name, recorded in self.dimensions.as_mapping().items():
            found = getattr(measured, name)
            if found != recorded:
                raise FixtureDimensionError(
                    f"{name}: manifest records {recorded!r}, file has {found!r}"
                )


def dimensions_of(path: Path) -> Dimensions:
    network = pypsa.Network(str(path))
    return Dimensions(
        buses=len(network.buses),
        snapshots=len(network.snapshots),
        rows_by_component=_rows_by_component(network),
        size_on_disk=path.stat().st_size,
    )


# The standard-type tables PyPSA populates in an empty network. Their bundled rows are
# not model content, so counting them would make a PyPSA bump read as fixture drift -
# but a type the model defines itself is content, and is counted.
_BUNDLED_TYPE_TABLES = ("line_types", "transformer_types")


@cache
def _bundled_rows() -> dict[str, frozenset[str]]:
    empty = pypsa.Network()
    return {name: frozenset(empty.components[name].static.index) for name in _BUNDLED_TYPE_TABLES}


def _rows_by_component(network: pypsa.Network) -> dict[str, int]:
    """Only the groups that hold something, so an empty group appearing or disappearing
    between PyPSA versions is not recorded as a dimension change."""
    bundled = _bundled_rows()
    counts = {
        name: _row_count(component, bundled.get(name))
        for name, component in network.components.items()
    }
    return {name: count for name, count in sorted(counts.items()) if count}


def _row_count(component: Any, bundled: frozenset[str] | None) -> int:
    """Compared by index, not by count, so a bundled row the model replaced is counted
    rather than cancelling out against one it dropped."""
    if bundled is None:
        return len(component.static)
    return len(set(component.static.index) - bundled)


def verified(path: Path, manifest: Manifest) -> Path:
    """The file, once its bytes match the manifest. A file that is not there raises
    FileNotFoundError rather than a checksum error: a fetch that produced nothing and
    one that produced the wrong bytes need different fixes."""
    if not path.is_file():
        raise FileNotFoundError(f"the pinned fixture is not at {path}")
    found = hashlib.sha256(path.read_bytes()).hexdigest()
    if found != manifest.sha256:
        raise FixtureChecksumError(
            f"{path} does not match the manifest: recorded {manifest.sha256}, found {found}"
        )
    return path


def opted_in() -> bool:
    return bool(os.environ.get(OPT_IN_ENV))


MANIFEST = Manifest.from_json(Path(__file__).parent / "pinned_fixture_manifest.json")

# The repo root, three levels above this file: tests/ -> backend/ -> repo root. The
# fixture is 17 MB and gitignored, so it lives outside the tree the suite runs in.
_REPO_ROOT = Path(__file__).resolve().parents[2]


def pinned_fixture_path() -> Path:
    return _REPO_ROOT / MANIFEST.cache_path


# The condition is read once, when this module is imported, so setting the variable
# from inside a test does not enable a test this marker has already skipped. CI exports
# it before pytest starts, which is the only way it is meant to be turned on.
requires_pinned_fixture = pytest.mark.skipif(
    not opted_in(),
    reason=f"the pinned import fixture is opt-in: set {OPT_IN_ENV} to run it",
)
