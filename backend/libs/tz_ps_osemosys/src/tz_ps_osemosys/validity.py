"""What a readable otoole folder must be true of, applied in both directions.

Anything a folder must satisfy to be read back belongs here rather than on the
importer or the exporter alone. A rule that lives on one side only lets a
network export successfully and then be refused by this package's own importer;
`tests/test_symmetry.py` is what catches that.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from tz_ps_osemosys.errors import (
    MalformedRowError,
    MissingSetError,
    UndeclaredFileError,
    UndeclaredMemberError,
)

REGION_SET = "REGION"
YEAR_SET = "YEAR"
VALUE_COLUMN = "VALUE"

# The sets whose members are entities the registry knows. tz-osemosys names two
# of them by its own vocabulary; OSeMOSYS's own sets are what a data file uses.
ENTITY_SETS = {
    "REGION": "region",
    "TECHNOLOGY": "technology",
    "FUEL": "commodity",
    "EMISSION": "impact",
    "STORAGE": "storage",
}

# `_REGION` is otoole's column name for a trade link's second region; see
# `mapping.REGISTRY_NAMES`. It has no members of its own, so it is not stored.
SET_ALIASES = {"_REGION": "REGION"}

# A model states its regions and its years; nothing this package reads or writes
# makes sense without both, so a configuration declaring neither is unusable.
STRUCTURAL_SETS = (REGION_SET, YEAR_SET)

# One of each per network, created up front so a parameter belonging to no
# entity has somewhere to land and re-opening a saved network finds the same one
# rather than making a second.
SINGLETON_NAMES = {"model": "MODEL", "time_definition": "TIME_DEFINITION"}


def component_type_for_set(set_name: str) -> str:
    """The component type a set's members are stored as.

    Every declared set but the year axis becomes components, not just the five
    the registry treats as entities: a timeslice or a mode of operation appears
    only as a coordinate *value*, so without somewhere to keep the membership the
    set could not be written back and the exported model would be unreadable.
    """
    return ENTITY_SETS.get(set_name, set_name.lower())


def reject_undeclared_files(directory: Path, declared: set[str]) -> None:
    """Refuse a folder holding files this configuration cannot read.

    Only declared sets and parameters are read, so anything else in the folder
    is data nobody would look at - and the import would report success without it.
    """
    # Recursive, and by path rather than name: only the top level is read, so a
    # nested file is unread whether or not its name happens to be declared.
    stray = sorted(
        str(p.relative_to(directory))
        for p in directory.rglob("*.csv")
        if p.parent != directory or p.stem not in declared
    )
    if stray:
        raise UndeclaredFileError(
            f"{directory} holds {', '.join(stray)}, which the configuration does not "
            f"declare, so nothing would read them."
        )


def reject_an_undeclared_member(
    attribute: str, described_as: str, value: str, column: str, declared: set[str]
) -> None:
    """Refuse a value in a set-typed column that the set itself does not state.

    A name reaches a component through the set file that declares it, so a row
    naming something no set declares would either invent a component on import or
    silently attach to nothing. `described_as` is how the value is reported -
    the component type for a naming column, the coordinate name otherwise.
    """
    if value not in declared:
        raise UndeclaredMemberError(
            f"{attribute} names {described_as} {value!r}, which {column} does not declare."
        )


def year_of(step: str) -> int:
    """The year a timestep names.

    The one place a timestep becomes a number. `int` accepts less than a
    character-class test does - `"²".isdigit()` is true and `int("²")` raises -
    so both directions parse rather than approximate, and a bad step is reported
    here instead of surfacing as a bare ValueError naming nothing.
    """
    try:
        return int(step)
    except ValueError:
        raise MalformedRowError(
            f"{step!r} is not a year: an OSeMOSYS year axis is numeric."
        ) from None


def reject_a_configuration_missing_a_structural_set(declared: set[str], path: object) -> None:
    absent = [name for name in STRUCTURAL_SETS if name not in declared]
    if absent:
        raise MissingSetError(
            f"{path} declares no {' or '.join(absent)} set. Every model states its "
            f"regions and its years, so this configuration could read no folder and "
            f"write none that reads back."
        )


# otoole CSVs have a column per index and one for the value, and nowhere to put
# anything a component carries besides its parameters. Rather than drop that on
# the way out, it travels beside the CSVs in a file otoole neither writes nor
# reads - hence the leading underscore, and hence a name no set or parameter can
# take, so `reject_undeclared_files` cannot mistake it for data.
METADATA_FILE = "_metadata.json"


def read_metadata(directory: Path) -> list[dict[str, Any]]:
    """The metadata records beside a folder's CSVs, or none if there are none."""
    path = directory / METADATA_FILE
    if not path.exists():
        return []
    try:
        records = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise MalformedRowError(f"{path} is not readable as JSON: {exc}") from exc
    if not isinstance(records, list) or not all(isinstance(r, dict) for r in records):
        raise MalformedRowError(
            f"{path} holds {type(records).__name__}, not a list of component records."
        )
    return records


def write_metadata(directory: Path, records: list[dict[str, Any]]) -> None:
    """Write the sidecar, or remove it when there is nothing to say.

    A stale one left by an earlier export would be read back as metadata the
    network no longer holds.
    """
    path = directory / METADATA_FILE
    if not records:
        path.unlink(missing_ok=True)
        return
    path.write_text(json.dumps(records, indent=2, sort_keys=True) + "\n", encoding="utf-8")
