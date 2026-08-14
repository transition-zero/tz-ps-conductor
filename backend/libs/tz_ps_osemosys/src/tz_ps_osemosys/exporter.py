"""A network written back out as otoole CSVs.

The inverse of the importer, driven by the same configuration and the same
placement rule.
"""

from __future__ import annotations

import csv
import os
import shutil
import tempfile
from collections import defaultdict
from pathlib import Path
from typing import Any

from tz_ps_models.component import ComponentModel
from tz_ps_models.network import NetworkModel
from tz_ps_models.parameter import Parameter, ValueKind
from tz_ps_models.types import NamedModel

from tz_ps_osemosys import FRAMEWORK_NAME
from tz_ps_osemosys.config import OsemosysConfig
from tz_ps_osemosys.errors import (
    ConfigDisagreesWithRegistryError,
    KindContradictsConfigError,
    MissingCoordinateError,
    MissingRegionError,
    MissingYearError,
    UndeclaredMemberError,
    UnwritableComponentError,
    UnwritableCoordinateError,
    UnwritableParameterError,
    WrongFrameworkError,
)
from tz_ps_osemosys.mapping import SINGLETON_TYPES, placement
from tz_ps_osemosys.registry import VALUE_COLUMN
from tz_ps_osemosys.validity import (
    METADATA_FILE,
    SET_ALIASES,
    SINGLETON_NAMES,
    YEAR_SET,
    component_type_for_set,
    reject_undeclared_files,
    write_metadata,
    year_of,
)

CsvFile = tuple[str, list[str], list[dict[str, str]] | None]


def export_folder(network: NetworkModel, config: OsemosysConfig, out_dir: str | Path) -> Path:
    """Write a network as a folder of otoole CSVs, and return the folder."""
    # A network stores its framework name normalised, so compare like with like
    # rather than against the display form.
    if network.framework_name != NamedModel.normalise_name(FRAMEWORK_NAME, "framework name"):
        raise WrongFrameworkError(
            f"{network.name!r} is a {network.framework_name} network; this writes "
            f"{FRAMEWORK_NAME} models."
        )

    # _parameter_files raises per parameter, so the destination must not be
    # touched until every file is built.
    network.validate_values()
    sets = _set_files(network, config)
    files = sets + _parameter_files(network, config, _declared(sets))
    _reject_a_model_the_importer_would_refuse(network)

    directory = Path(out_dir)
    reject_undeclared_files(directory, {*config.sets, *config.parameters})
    directory.mkdir(parents=True, exist_ok=True)

    # Staged in a sibling folder and moved in below, rather than written straight
    # into the destination: a write that fails part way would otherwise leave a
    # folder holding neither the model it had nor the one being written. The
    # sibling shares the destination's filesystem, so the moves are renames.
    staged = Path(tempfile.mkdtemp(dir=directory.parent, prefix=".osemosys-export-"))
    try:
        for name, columns, rows in files:
            # Sparse by design: a parameter no component states is simply absent,
            # exactly as it was in the source. Nothing is staged for it, so any
            # file a previous export left behind is removed when the swap runs,
            # or it would be read back as data the network no longer holds.
            if rows is not None:
                _write(staged / f"{name}.csv", columns, rows)
        write_metadata(staged, _metadata_records(network))
        _swap_into_place(directory, staged, [f"{name}.csv" for name, _, _ in files])
    finally:
        shutil.rmtree(staged, ignore_errors=True)
    return directory


def _swap_into_place(directory: Path, staged: Path, csv_names: list[str]) -> None:
    """Move the staged files in, or leave the destination exactly as it was.

    Only the files an export owns are touched, so anything else in the folder
    survives - which a wholesale folder swap would not manage.
    """
    owned = [*csv_names, METADATA_FILE]
    previous = {
        name: (directory / name).read_bytes() for name in owned if (directory / name).is_file()
    }
    try:
        for name in owned:
            source, destination = staged / name, directory / name
            if source.is_file():
                os.replace(source, destination)
            elif destination.is_file():
                destination.unlink()
    except OSError:
        for name in owned:
            destination = directory / name
            if destination.is_file():
                destination.unlink()
        for name, body in previous.items():
            (directory / name).write_bytes(body)
        raise


def _metadata_records(network: NetworkModel) -> list[dict[str, Any]]:
    return [
        {"component_type": c.component_type, "name": c.name, "metadata": c.metadata}
        for c in sorted(network.components, key=lambda c: (c.component_type, c.name))
        if c.metadata
    ]


def _reject_a_model_the_importer_would_refuse(network: NetworkModel) -> None:
    """The three things a folder must state to be read back at all.

    Each is checked on the way in, and writing a model that fails one produces a
    folder this package cannot read.
    """
    if not any(c.component_type == "region" for c in network.components):
        raise MissingRegionError(
            f"{network.name!r} declares no region: an OSeMOSYS model must declare "
            f"at least one, and the folder would not be readable."
        )
    if not network.timesteps:
        raise MissingYearError(
            f"{network.name!r} has no timesteps: the year axis is what a series "
            f"varies along, so the folder would not be readable."
        )
    for step in network.timesteps:
        year_of(step)


def _write(path: Path, columns: list[str], rows: list[dict[str, str]]) -> None:
    # utf-8 explicitly: the importer reads utf-8, so a platform defaulting to
    # anything else would write a file it could not read back.
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=columns)
        writer.writeheader()
        writer.writerows(rows)


def _set_files(network: NetworkModel, config: OsemosysConfig) -> list[CsvFile]:
    by_type: dict[str, list[str]] = defaultdict(list)
    for component in network.components:
        by_type[component.component_type].append(component.name)

    built: list[CsvFile] = []
    for set_name in config.sets:
        if set_name == YEAR_SET:
            members = list(network.timesteps)
        elif set_name in SET_ALIASES:
            # `_REGION` has no members of its own, and a conversion writes it empty.
            members = []
        else:
            members = sorted(by_type.get(component_type_for_set(set_name), []))
        built.append((set_name, [VALUE_COLUMN], [{VALUE_COLUMN: member} for member in members]))

    # A component reaches the output through its set file, or - where its type has
    # no set, as a trade link does not - through the rows of its own parameters.
    # One with neither is written nowhere, and the re-import is a member short.
    covered = {component_type_for_set(s) for s in config.sets} | set(SINGLETON_TYPES)

    def unwritable(component: ComponentModel) -> bool:
        if component.component_type in SINGLETON_TYPES:
            # A singleton's rows carry no name, so the import recreates it under
            # the canonical one and any other name is silently replaced.
            return component.name != SINGLETON_NAMES[component.component_type]
        return component.component_type not in covered and not component.has_parameters

    stray = sorted(
        f"{component.component_type} {component.name!r}"
        for component in network.components
        if unwritable(component)
    )
    if stray:
        raise UnwritableComponentError(
            f"{', '.join(stray)} would be written nowhere: no set this configuration "
            f"declares covers them, and they hold no parameters to carry them."
        )
    return built


def _declared(sets: list[CsvFile]) -> dict[str, set[str]]:
    """The members each set states, as the rows about to be written say them.

    `_REGION` is written empty - it is otoole's column for a trade link's second
    region, not a set of its own - so it takes the aliased set's members.
    """
    members = {name: {row[VALUE_COLUMN] for row in rows or []} for name, _, rows in sets}
    for alias, real in SET_ALIASES.items():
        members[alias] = members.get(real, set())
    return members


def _parameter_files(
    network: NetworkModel, config: OsemosysConfig, declared: dict[str, set[str]]
) -> list[CsvFile]:
    held: dict[str, list[dict[str, str]]] = defaultdict(list)

    for component in network.components:
        for parameter in component.parameters:
            spec = config.parameters.get(parameter.attribute)
            if spec is None:
                raise UnwritableParameterError(
                    f"{component.name!r} holds {parameter.attribute!r}, which the "
                    f"configuration does not declare, so there is no column to write "
                    f"it into."
                )
            owner = placement(parameter.attribute, spec.indices).component_type
            if owner != component.component_type:
                raise UnwritableParameterError(
                    f"{component.component_type} {component.name!r} holds "
                    f"{parameter.attribute!r}, which belongs to the {owner}: a row "
                    f"carries only the owner's name, so it would come back attached "
                    f"to a {owner} instead."
                )
            held[parameter.attribute].extend(
                _rows_for(network, component.name, parameter, spec.indices, declared)
            )

    for attribute in held:
        if attribute in config.lossy_parameters:
            # The importer counts a parameter's rows against the index positions
            # its declaration lists, and refuses the file when the declaration is
            # short. Writing it would produce a folder this package cannot read.
            raise ConfigDisagreesWithRegistryError(
                f"{attribute} is declared with {list(config.parameters[attribute].indices)} "
                f"- fewer index positions than it has - so the rows written for it could "
                f"not be read back."
            )

    built: list[CsvFile] = []
    for name, spec in config.parameters.items():
        rows = held.get(name)
        built.append((name, [*spec.indices, VALUE_COLUMN], rows or None))
    return built


def _rows_for(
    network: NetworkModel,
    component_name: str,
    parameter: Parameter,
    indices: tuple[str, ...],
    declared: dict[str, set[str]],
) -> list[dict[str, str]]:
    placed = placement(parameter.attribute, indices)
    coordinates = dict(parameter.coordinates)

    fixed: dict[str, str] = {}
    if placed.naming_column is not None:
        fixed[placed.naming_column] = component_name
    for column, coordinate in placed.coordinates:
        try:
            fixed[column] = coordinates[coordinate.lower()]
        except KeyError:
            raise MissingCoordinateError(
                f"{component_name}'s {parameter.attribute} carries no "
                f"{coordinate.lower()!r} coordinate, which this model indexes it by."
            ) from None

    # A coordinate with no column is what distinguishes this parameter from its
    # siblings, so writing without it produces rows that look complete and have
    # lost the distinction - both directions of a trade link collapsing into one.
    unwritable = sorted(set(coordinates) - {c.lower() for _, c in placed.coordinates})
    if unwritable:
        raise UnwritableCoordinateError(
            f"{component_name}'s {parameter.attribute} is held at {', '.join(unwritable)}, "
            f"which this configuration gives no column for, so writing it would lose "
            f"what that distinguishes."
        )

    # The configuration decides whether there is a year column to write into, so
    # the two must agree before any row is built. `validate_values` makes the same
    # check against the framework, but answers nothing when none is registered.
    if placed.varies_over_time is not (parameter.value_kind is ValueKind.SERIES):
        raise KindContradictsConfigError(
            f"{component_name}'s {parameter.attribute} is held as a "
            f"{parameter.value_kind.value}, but this model indexes it by "
            f"{list(indices)}."
        )

    # The importer refuses a row naming a member no set declares; writing one is
    # the same fault from the other side.
    for column, value in fixed.items():
        if column in declared and value not in declared[column]:
            raise UndeclaredMemberError(
                f"{component_name}'s {parameter.attribute} writes {value!r} into "
                f"{column}, which that set does not declare."
            )

    if parameter.value_kind is ValueKind.CONSTANT:
        return [{**fixed, VALUE_COLUMN: _number(parameter.values[0])}]
    return [
        {**fixed, YEAR_SET: year, VALUE_COLUMN: _number(value)}
        for year, value in zip(network.timesteps, parameter.values, strict=True)
    ]


def _number(value: object) -> str:
    """A value as otoole writes it: a whole number without a trailing ``.0``."""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)
