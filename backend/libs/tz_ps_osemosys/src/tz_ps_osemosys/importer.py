"""An otoole CSV model, read into components and parameters at coordinates.

No OSeMOSYS-specific model classes are created: every set member becomes a plain
``ComponentModel`` and every parameter row is placed by the rule in ``mapping``.
"""

from __future__ import annotations

import csv
import logging
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path

from tz_ps_models.component import ComponentKey, ComponentModel
from tz_ps_models.network import NetworkModel
from tz_ps_models.parameter import Parameter, ValueKind, normalise_coordinates

from tz_ps_osemosys import FRAMEWORK_NAME
from tz_ps_osemosys.capabilities import series_capable
from tz_ps_osemosys.config import OsemosysConfig, ParameterSpec
from tz_ps_osemosys.errors import (
    ConfigDisagreesWithRegistryError,
    DuplicateRowError,
    MalformedRowError,
    MissingRegionError,
    MissingSetError,
    MissingYearError,
    UndeclaredFileError,
    UndeclaredMemberError,
)
from tz_ps_osemosys.mapping import SINGLETON_TYPES, Placement, placement
from tz_ps_osemosys.registry import owners_of_param

logger = logging.getLogger(__name__)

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


def component_type_for_set(set_name: str) -> str:
    """The component type a set's members are stored as.

    Every declared set but the year axis becomes components, not just the five
    the registry treats as entities: a timeslice or a mode of operation appears
    only as a coordinate *value*, so without somewhere to keep the membership the
    set could not be written back and the exported model would be unreadable.
    """
    return ENTITY_SETS.get(set_name, set_name.lower())


# One of each per network, created up front so a parameter belonging to no
# entity has somewhere to land and re-opening a saved network finds the same one
# rather than making a second.
SINGLETON_NAMES = {"model": "MODEL", "time_definition": "TIME_DEFINITION"}

# A trade link has no set of its own: OSeMOSYS declares no TRADE, and the links
# that exist are whatever the trade parameters name. So a trade component is
# created when a row first needs it, identified by the commodity traded - the
# two regions it joins are coordinates, so several links for one commodity stay
# distinct.
CREATED_ON_DEMAND = ("trade",)


@dataclass
class ImportReport:
    name: str
    regions: list[str]
    year_count: int
    component_counts: dict[str, int] = field(default_factory=dict)
    parameter_count: int = 0
    unrecognised_parameters: list[str] = field(default_factory=list)
    """Parameters the file states that current OSeMOSYS no longer has.

    Their values are dropped, so this is the only record that they were there."""


@dataclass(frozen=True)
class ImportResult:
    network: NetworkModel
    report: ImportReport


def _read_rows(path: Path) -> list[dict[str, str]]:
    if not path.exists():
        return []
    # utf-8-sig: a spreadsheet writes a byte-order mark, which otherwise lands
    # in the first column's name and makes that column read as absent.
    with path.open(newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        # A repeated header collapses to its last occurrence, so the earlier
        # cells are read and thrown away - values land under a neighbouring
        # column's name and the import reports success.
        names = reader.fieldnames or []
        repeated = sorted({name for name in names if names.count(name) > 1})
        if repeated:
            raise MalformedRowError(
                f"{path.name} names {', '.join(repeated)} more than once; only the "
                f"last of each would be read."
            )
        return list(reader)


def _read_set(path: Path) -> list[str]:
    rows = _read_rows(path)
    for row in rows:
        if VALUE_COLUMN not in row:
            raise MalformedRowError(
                f"{path.name} has no {VALUE_COLUMN!r} column, so its members cannot be read."
            )
        surplus = sorted(column for column in row if column != VALUE_COLUMN)
        if surplus:
            raise MalformedRowError(
                f"{path.name} declares {', '.join(surplus)} beside {VALUE_COLUMN}; a set "
                f"states its members and nothing else, so that would be read and dropped."
            )
    return [row[VALUE_COLUMN] for row in rows]


def import_folder(csv_dir: str | Path, config: OsemosysConfig, *, name: str) -> ImportResult:
    """Read a folder of otoole CSVs into a network."""
    directory = Path(csv_dir)
    members = {set_name: _read_set(directory / f"{set_name}.csv") for set_name in config.sets}

    _reject_undeclared_files(directory, config)

    absent = sorted(s for s in config.sets if not (directory / f"{s}.csv").exists())
    if absent:
        raise MissingSetError(
            f"{directory} has no file for {', '.join(absent)}, which the configuration "
            f"declares. The set would empty while parameters still name its members."
        )

    regions = members.get(REGION_SET, [])
    if not regions:
        # Almost every OSeMOSYS parameter is region-indexed and the region is
        # read from each row rather than inferred, so a model declaring none
        # would import looking clean while its rows named regions the network
        # never declared.
        raise MissingRegionError(
            f"no {REGION_SET} members found in {directory}: an OSeMOSYS model must "
            f"declare at least one region."
        )

    years = sorted(members.get(YEAR_SET, []), key=int)
    if not years:
        raise MissingYearError(
            f"no {YEAR_SET} members found in {directory}: the year axis is what a "
            f"series varies along, so a model must declare at least one."
        )
    network = NetworkModel(name=name, framework_name=FRAMEWORK_NAME, timesteps=tuple(years))

    for set_name in config.sets:
        if set_name == YEAR_SET or set_name in SET_ALIASES:
            continue
        component_type = component_type_for_set(set_name)
        for member in members.get(set_name, []):
            network.add_or_replace(ComponentModel(name=member, component_type=component_type))
    for component_type in SINGLETON_TYPES:
        network.add_or_replace(
            ComponentModel(name=SINGLETON_NAMES[component_type], component_type=component_type)
        )

    parameter_count = 0
    unrecognised: list[str] = []
    for spec in config.parameters.values():
        rows = _read_rows(directory / f"{spec.name}.csv")
        if not rows:
            continue  # sparse by design: an all-default parameter is simply absent
        if not owners_of_param(spec.name):
            # A published file can carry a parameter current OSeMOSYS does not have,
            # and the model that reads such a file ignores it too, so it is dropped
            # rather than refused. The row count goes to the log because the report
            # names what went but not how much, and a misspelt configuration entry
            # reaches here looking exactly like a deprecated one.
            logger.warning(
                "%s: dropping %d row(s) - not a parameter the registry knows",
                spec.name,
                len(rows),
            )
            unrecognised.append(spec.name)
            continue
        if spec.name in config.lossy_parameters:
            raise ConfigDisagreesWithRegistryError(
                f"{spec.name} states {len(rows)} row(s), but the configuration declares it "
                f"with {list(spec.indices)} - fewer index positions than it has, so reading "
                f"it would drop what the missing one holds."
            )
        parameter_count += _attach(network, spec, rows, years, members)

    counts = Counter(component.component_type for component in network.components)
    report = ImportReport(
        name=name,
        regions=regions,
        year_count=len(years),
        component_counts=dict(counts),
        parameter_count=parameter_count,
        unrecognised_parameters=unrecognised,
    )
    return ImportResult(network=network, report=report)


def _reject_a_malformed_row(spec: ParameterSpec, row: dict[str, str]) -> None:
    """Refuse a row the parser cannot read, saying which column."""
    wanted = [*spec.indices, VALUE_COLUMN]
    for column in wanted:
        if row.get(column) in (None, ""):
            raise MalformedRowError(
                f"{spec.name}.csv has a row with no {column!r}: {row}. Every column the "
                f"configuration declares must carry a value."
            )
    if None in row:  # csv.DictReader files surplus cells under a None key
        raise MalformedRowError(
            f"{spec.name}.csv has a row with more cells than its header declares: {row}."
        )
    # A column nobody declared reads as a dimension this model does not have.
    # Every row still parses, so the import would report success having collapsed
    # every value that column distinguished onto a single slot.
    surplus = sorted(column for column in row if column not in wanted)
    if surplus:
        raise MalformedRowError(
            f"{spec.name}.csv declares {', '.join(surplus)}, which the configuration does "
            f"not index it by. Its values would be read and then dropped."
        )


def _reject_undeclared_files(directory: Path, config: OsemosysConfig) -> None:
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


def _attach(
    network: NetworkModel,
    spec: ParameterSpec,
    rows: list[dict[str, str]],
    years: list[str],
    members: dict[str, list[str]],
) -> int:
    """Group one parameter's rows into parameters and attach them."""
    placed = placement(spec.name, spec.indices)
    attached = 0
    for (name, coordinates), by_year in _group_rows(spec, placed, rows, years, members).items():
        parameter = _parameter(spec, placed, coordinates, by_year, years)
        key = ComponentKey(name=name, component_type=placed.component_type)
        component = network.get(key)
        if component is None:
            component = ComponentModel(name=name, component_type=placed.component_type)
            network.add_or_replace(component)
        # Capability comes straight from this package's own registry rather than
        # through the framework registry: a component cannot reach its framework,
        # and going via registration would make importing depend on whether the
        # framework happened to be registered first.
        component.set_parameter(parameter, capable=series_capable(placed.component_type))
        # Count what was kept, not what was offered: set_parameter discards an
        # empty series, and the report is the only signal a caller has that the
        # import was lossless.
        if component.get_parameter(parameter.attribute, parameter.coordinates) is not None:
            attached += 1
    return attached


def _group_rows(
    spec: ParameterSpec,
    placed: Placement,
    rows: list[dict[str, str]],
    years: list[str],
    members: dict[str, list[str]],
) -> dict[tuple[str, tuple[tuple[str, str], ...]], dict[str, float]]:
    """One parameter's rows, keyed by (component name, coordinates) then by year.

    Every name a row states is checked against the set that declares it. A
    coordinate naming an undeclared member would otherwise land a value at a
    region or timeslice no set declares, and export would write a model
    disagreeing with itself.
    """
    known_years = set(years)
    # `_REGION` is written empty, so its declared members are the aliased set's.
    declared = {
        column: set(members.get(SET_ALIASES.get(column, column), []))
        for column, _ in placed.coordinates
    }
    # A name is checked against the set that names it rather than against the
    # components built so far: a trade link has no set of its own and is created
    # on demand, so without this a mistyped commodity conjures a second link and
    # takes half the real one's data with it.
    named_by: set[str] = set()
    if placed.naming_column is not None:
        named_by = set(members.get(placed.naming_column, []))

    grouped: dict[tuple[str, tuple[tuple[str, str], ...]], dict[str, float]] = {}
    for row in rows:
        _reject_a_malformed_row(spec, row)
        if placed.naming_column is None:
            name = SINGLETON_NAMES[placed.component_type]
        else:
            name = row[placed.naming_column]
            if name not in named_by:
                raise UndeclaredMemberError(
                    f"{spec.name} names {placed.component_type} {name!r}, which "
                    f"{placed.naming_column} does not declare."
                )
        for column, coordinate in placed.coordinates:
            if row[column] not in declared[column]:
                raise UndeclaredMemberError(
                    f"{spec.name} names {coordinate.lower()} {row[column]!r}, which "
                    f"{column} does not declare."
                )
        coordinates = normalise_coordinates(
            {coordinate: row[column] for column, coordinate in placed.coordinates}
        )
        if placed.varies_over_time:
            year = row[YEAR_SET]
            if year not in known_years:
                raise UndeclaredMemberError(
                    f"{spec.name} states a value for year {year!r}, which the model does "
                    f"not declare, so it would be read and then dropped."
                )
        else:
            year = ""
        by_year = grouped.setdefault((name, coordinates), {})
        if year in by_year:
            raise DuplicateRowError(
                f"{spec.name} states {name!r} at {dict(coordinates) or 'no coordinates'}"
                f"{f' for {year}' if year else ''} more than once."
            )
        try:
            by_year[year] = float(row[VALUE_COLUMN])
        except ValueError as exc:
            raise MalformedRowError(
                f"{spec.name}.csv has {row[VALUE_COLUMN]!r} where a number belongs: {row}."
            ) from exc
    return grouped


def _parameter(
    spec: ParameterSpec,
    placed: Placement,
    coordinates: tuple[tuple[str, str], ...],
    by_year: dict[str, float],
    years: list[str],
) -> Parameter:
    if not placed.varies_over_time:
        return Parameter(
            attribute=spec.name,
            coordinates=coordinates,
            value_kind=ValueKind.CONSTANT,
            values=(next(iter(by_year.values())),),
        )
    # A sparse source states only the years that differ, so the ones it does not
    # state take the parameter's declared default rather than being left absent -
    # a series has to hold one value per year.
    return Parameter(
        attribute=spec.name,
        coordinates=coordinates,
        values=tuple(by_year.get(year, spec.default) for year in years),
    )
