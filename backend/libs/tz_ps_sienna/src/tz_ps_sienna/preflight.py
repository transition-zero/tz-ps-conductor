"""What refuses a Sienna run before it starts, and never a save: the time axis, a network
with no series, and carried components that would take part in the dispatch."""

from __future__ import annotations

import re
from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import Final, NamedTuple

from tz_ps_models import NetworkModel
from tz_ps_models.time_axis import (
    find_resolution,
    parse_fixed_duration,
    parse_timestamp,
    serialize_duration,
)

from tz_ps_sienna.carried import read_carried
from tz_ps_sienna.component_types import SERIES_FAMILY, URL_TOKENS

# The types of schema 0.2.0's Operations/StaticInjection, Operations/Branch and
# Operations/Service folders that Composer does not model. tests/test_preflight.py checks
# the list against the vendored schemas.
DISPATCHED_CARRIED_TYPES: Final = frozenset(
    {
        "AGC",
        "AreaInterchange",
        "DiscreteControlledACBranch",
        "ExponentialLoad",
        "FACTSControlDevice",
        "FixedAdmittance",
        "GenericArcImpedance",
        "GroupReserve",
        "HybridSystem",
        "HydroPumpTurbine",
        "HydroReservoir",
        "HydroTurbine",
        "InterconnectingConverter",
        "InterruptiblePowerLoad",
        "InterruptibleStandardLoad",
        "MotorLoad",
        "OfflineReserve",
        "OnlineReserve",
        "ShiftablePowerLoad",
        "Source",
        "StandardLoad",
        "SwitchedAdmittance",
        "SynchronousCondenser",
        "TModelHVDCLine",
        "ThermalMultiStart",
        "ThreeWindingTransformer",
        "TransmissionInterface",
        "TwoTerminalGenericHVDCLine",
        "TwoTerminalLCCLine",
        "TwoTerminalVSCLine",
    }
)


def list_solve_problems(model: NetworkModel) -> list[str]:
    return [
        *_list_time_axis_problems(model),
        *_list_series_problems(model),
        *_list_carried_type_problems(model),
    ]


NEEDS_RESOLUTION: Final = (
    "the time axis needs timestamps and a resolution: "
    "set them with set_time_axis(..., resolution=...)"
)


def _list_time_axis_problems(model: NetworkModel) -> list[str]:
    if not model.timesteps:
        return ["the network has no time axis, so there is nothing to solve"]
    axis = _read_axis(model)
    if axis is None:
        return [NEEDS_RESOLUTION]
    gap = _find_irregular_gap(model.timesteps, *axis)
    return [] if gap is None else [gap]


def find_irregular_gap(model: NetworkModel) -> str | None:
    """The first gap between two snapshots that is not the resolution, described; None for a
    regular axis, and for one that has no resolution or is not all timestamps."""
    axis = _read_axis(model) if model.timesteps else None
    return None if axis is None else _find_irregular_gap(model.timesteps, *axis)


def _list_series_problems(model: NetworkModel) -> list[str]:
    """The runtime builds its one forecast window from a series, so an axis alone gives it
    nothing to dispatch over."""
    if not model.timesteps or any(
        _SERIES_MEMBER.fullmatch(parameter.attribute) is not None
        for component in model.components
        if component.component_type in URL_TOKENS
        for parameter in component.parameters
    ):
        return []
    return ["the network holds no series, so there is nothing to solve"]


_SERIES_MEMBER: Final = re.compile(SERIES_FAMILY.pattern)


class _Resolution(NamedTuple):
    text: str
    duration: timedelta


def _read_axis(model: NetworkModel) -> tuple[list[datetime], _Resolution] | None:
    resolution = model.resolution or find_resolution(model.timesteps)
    duration = None if resolution is None else parse_fixed_duration(resolution)
    stamps = [parse_timestamp(label) for label in model.timesteps]
    if duration is None or any(stamp is None for stamp in stamps):
        return None
    held = [stamp for stamp in stamps if stamp is not None]
    return held, _Resolution(str(resolution), duration)


def _find_irregular_gap(
    labels: Sequence[str], stamps: Sequence[datetime], resolution: _Resolution
) -> str | None:
    # A naive and an aware timestamp cannot be subtracted, so the axis must keep one form.
    for index, (first, second) in enumerate(zip(stamps, stamps[1:], strict=False)):
        if (first.tzinfo is None) != (second.tzinfo is None):
            without, with_offset = labels[index], labels[index + 1]
            if first.tzinfo is not None:
                without, with_offset = with_offset, without
            return (
                "the time axis mixes timestamps with and without an offset from UTC: "
                f"{without} has none and {with_offset} has one"
            )
    for index, (first, second) in enumerate(zip(stamps, stamps[1:], strict=False)):
        gap = second - first
        if gap != resolution.duration:
            return (
                f"the time axis is irregular: the gap from {labels[index]} to "
                f"{labels[index + 1]} is {serialize_duration(gap)}, not the resolution "
                f"{resolution.text}"
            )
    return None


def _list_carried_type_problems(model: NetworkModel) -> list[str]:
    held = sorted(set(read_carried(model).get("components", {})) & DISPATCHED_CARRIED_TYPES)
    if not held:
        return []
    return [
        f"carried data holds {' and '.join(held)}, which take part in the dispatch but which "
        "this release does not solve"
    ]
