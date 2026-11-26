from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING

import pypsa

from tests.acceptance.drivers.interfaces import FileWarning
from tests.support.calliope_files import write_calliope_file
from tests.support.network_files import read_upload

if TYPE_CHECKING:
    from pathlib import Path

FRAMEWORK = "PyPSA"
CALLIOPE = "Calliope"
_STANDARD_TYPE = "standard_type"


@dataclass(frozen=True)
class FoundFileWarning:
    location: str
    message: str
    value_left_out: bool


def write_file(directory: Path, framework: str, file_name: str) -> Path:
    if framework == CALLIOPE:
        return write_calliope_file(directory, file_name)
    path = directory / file_name
    path.write_bytes(read_upload(file_name))
    return path


def read_file_contents(path: Path) -> tuple[dict[str, int], list[str]]:
    """The count of each component type and the snapshots PyPSA reads from the file,
    leaving out the standard types PyPSA holds in every network."""
    network = pypsa.Network(str(path))
    counts = {
        component.name: len(component.static)
        for component in network.components
        if len(component.static) and component.category != _STANDARD_TYPE
    }
    return counts, [str(snapshot) for snapshot in network.snapshots]


def confirm_contents(path: Path, counts: Mapping[str, int], snapshots: Sequence[str]) -> None:
    expected_counts, expected_snapshots = read_file_contents(path)
    if dict(counts) != expected_counts or list(snapshots) != expected_snapshots:
        raise AssertionError(
            f"expected the counts {expected_counts} and {len(expected_snapshots)} snapshots "
            f"from {path.name}, found {dict(counts)} and {len(snapshots)} snapshots"
            f" starting {list(snapshots)[:2]}"
        )


def confirm_warnings(expected: Sequence[FileWarning], found: Sequence[FoundFileWarning]) -> None:
    unmatched = list(found)
    for warning in expected:
        match = next(
            (
                candidate
                for candidate in unmatched
                if candidate.location == warning.location
                and candidate.value_left_out == warning.value_left_out
                and all(text in candidate.message for text in warning.texts)
            ),
            None,
        )
        if match is None:
            raise AssertionError(f"expected the import to warn of {warning}, found {list(found)}")
        unmatched.remove(match)
    if unmatched:
        raise AssertionError(f"expected the import to warn of nothing more, found {unmatched}")


def confirm_constraints(names: Sequence[str], found: Sequence[str]) -> None:
    if list(found) != list(names):
        raise AssertionError(f"expected the constraints {list(names)}, found {list(found)}")
