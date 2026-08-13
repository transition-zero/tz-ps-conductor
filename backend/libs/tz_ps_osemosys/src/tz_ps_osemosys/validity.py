"""What a readable otoole folder must be true of, applied in both directions.

Anything a folder must satisfy to be read back belongs here rather than on the
importer or the exporter alone. A rule that lives on one side only lets a
network export successfully and then be refused by this package's own importer;
`tests/test_symmetry.py` is what catches that.
"""

from __future__ import annotations

from pathlib import Path

from tz_ps_osemosys.config import OsemosysConfig
from tz_ps_osemosys.errors import UndeclaredFileError, UndeclaredMemberError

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


def reject_undeclared_files(directory: Path, config: OsemosysConfig) -> None:
    """Refuse a folder holding files this configuration cannot read.

    Only declared sets and parameters are read, so anything else in the folder
    is data nobody would look at - and the import would report success without it.
    """
    declared = {*config.sets, *config.parameters}
    # Recursive: a subdirectory of data would otherwise be neither read nor
    # reported, which is the hole this guard exists to close.
    stray = sorted({p.stem for p in directory.rglob("*.csv") if p.stem not in declared})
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
