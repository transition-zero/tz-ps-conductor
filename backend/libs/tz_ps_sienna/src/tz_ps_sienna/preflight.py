"""What refuses a Sienna run before it starts, and never a save: the time axis, and carried
components that would take part in the dispatch."""

from __future__ import annotations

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
    return [*_list_time_axis_problems(model), *_list_carried_type_problems(model)]


def _list_time_axis_problems(model: NetworkModel) -> list[str]:
    if not model.timesteps:
        return ["the network has no time axis, so there is nothing to solve"]
    resolution = model.resolution or find_resolution(model.timesteps)
    duration = None if resolution is None else parse_fixed_duration(resolution)
    stamps = [parse_timestamp(label) for label in model.timesteps]
    if duration is None or any(stamp is None for stamp in stamps):
        return ["the time axis needs a resolution: set one with set_time_axis(..., resolution=...)"]
    held = [stamp for stamp in stamps if stamp is not None]
    return _list_irregular_gaps(model.timesteps, held, _Resolution(str(resolution), duration))


class _Resolution(NamedTuple):
    text: str
    duration: timedelta


def _list_irregular_gaps(
    labels: Sequence[str], stamps: Sequence[datetime], resolution: _Resolution
) -> list[str]:
    for index, (first, second) in enumerate(zip(stamps, stamps[1:], strict=False)):
        gap = second - first
        if gap != resolution.duration:
            return [
                f"the time axis is irregular: the gap from {labels[index]} to "
                f"{labels[index + 1]} is {serialize_duration(gap)}, not the resolution "
                f"{resolution.text}"
            ]
    return []


def _list_carried_type_problems(model: NetworkModel) -> list[str]:
    held = sorted(set(read_carried(model).get("components", {})) & DISPATCHED_CARRIED_TYPES)
    if not held:
        return []
    return [
        f"carried data holds {' and '.join(held)}, which take part in the dispatch but which "
        "this release does not solve"
    ]
