"""What a Calliope model may hold for Composer to represent it, each refusal naming why.

The reader refuses; ``import_network`` then trusts the ReadModel it is given.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Collection, Mapping
from typing import Any, Final

import xarray as xr
from tz_ps_calliope import ReadModel
from tz_ps_calliope.attribute_names import AttributeNameError, validate_label
from tz_ps_calliope.component_types import FREE_TEXT
from tz_ps_calliope.import_network import list_tech_level_conflicts, list_tech_node_name_conflicts
from tz_ps_calliope.registry import EntryKind, load_registry, read_registry_version
from tz_ps_ports import LoadFailureReason, NetworkLoadError

# Inputs Calliope works out from the model itself, which Composer does not store.
DERIVED_INPUTS: Final[Mapping[str, str]] = {
    "active": "read for the techs active at each node, which the TechNodes hold",
    "timestep_resolution": "Calliope computes it from the timesteps",
}

_TIME_SETTINGS: Final = ("time_cluster", "resample")


def _refuse(detail: str) -> NetworkLoadError:
    return NetworkLoadError(LoadFailureReason.UNREADABLE_CONTENT, detail)


def validate_config(init: Mapping[str, Any], runtime: Mapping[str, Any]) -> None:
    for setting in _TIME_SETTINGS:
        if init.get(setting):
            raise _refuse(
                f"config.init.{setting} is set; Composer stores a model at its own timesteps, "
                f"so remove {setting} and write the file again"
            )
    mode = init.get("mode") or "base"
    if mode != "base":
        raise _refuse(f'config.init.mode is "{mode}"; Composer represents mode "base" only')
    _validate_version(init.get("calliope_version"), runtime.get("calliope_version_initialised"))


def _validate_version(declared: object, initialised: object) -> None:
    pinned = read_registry_version()
    if declared is not None and str(declared) != pinned:
        raise _refuse(
            f'the model is for Calliope "{declared}"; Composer reads Calliope "{pinned}" models'
        )
    if initialised is not None and not str(initialised).startswith(pinned):
        raise _refuse(
            f'the model was built by Calliope "{initialised}"; Composer reads Calliope '
            f'"{pinned}" models'
        )


def validate_labels(inputs: xr.Dataset) -> None:
    """A label becomes part of an attribute name, so it must follow the name grammar,
    and two labels of one dimension may not differ only by case."""
    for dimension, coordinate in inputs.coords.items():
        if dimension == "timesteps":
            continue
        by_lowered: defaultdict[str, list[str]] = defaultdict(list)
        for label in (str(value) for value in coordinate.to_numpy()):
            try:
                validate_label(label, str(dimension))
            except AttributeNameError as error:
                raise _refuse(f'the {dimension} label "{label}" cannot be named: {error}') from None
            by_lowered[label.lower()].append(label)
        for same in by_lowered.values():
            if len(same) > 1:
                named = " and ".join(f'"{label}"' for label in same)
                raise _refuse(f"the {dimension} labels {named} differ only by case")


def validate_inputs(inputs: xr.Dataset, custom: Collection[str]) -> None:
    for name, variable in inputs.data_vars.items():
        if name in custom and "timesteps" in variable.dims:
            raise _refuse(
                f'"{name}", which only the model\'s custom maths declares, varies over '
                "timesteps; Composer holds such a value as a constant only"
            )


def list_undeclared_inputs(inputs: xr.Dataset, custom: Collection[str]) -> list[str]:
    """The inputs neither Calliope nor the model's custom maths declares. The reader keeps
    them, as it keeps a custom input, and warns."""
    declared = {
        name
        for name, entry in load_registry().entries.items()
        if entry.kind in (EntryKind.PARAMETER, EntryKind.LOOKUP)
    }
    known = declared | set(custom) | FREE_TEXT | set(DERIVED_INPUTS)
    return [str(name) for name in inputs.data_vars if name not in known]


def validate_tech_level_values(read: ReadModel) -> None:
    """A transmission tech's values and the Tech-only inputs are stored once, on the Tech,
    so every active node of the tech must hold the same value."""
    conflicts = list_tech_level_conflicts(read)
    if conflicts:
        raise _refuse("; ".join(conflicts))


def validate_tech_node_names(read: ReadModel) -> None:
    conflicts = list_tech_node_name_conflicts(read)
    if conflicts:
        raise _refuse("; ".join(conflicts))
