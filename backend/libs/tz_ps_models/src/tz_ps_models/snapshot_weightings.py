from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import Any, NamedTuple

SnapshotWeightings = dict[str, tuple[float, ...]]

HOURS_IN_A_YEAR = 8760.0
OBJECTIVE_WEIGHTING = "objective"
INVESTMENT_COST = "overnight_cost"
"""PyPSA charges this for the part of a year the summed objective weightings stand for."""
_LISTED_ZERO_OBJECTIVE_LIMIT = 20


class WeightingProblem(NamedTuple):
    location: str
    """The weighting's name, or the name and a 0-based snapshot index, as ``objective[3]``."""

    message: str


def normalise_snapshot_weightings(value: Any) -> SnapshotWeightings:
    """The stored form: each weighting's values as floats, in name order, leaving out a
    weighting that is 1 at every snapshot, because a weighting not held is 1."""
    if value is None:
        return {}
    if not isinstance(value, Mapping):
        raise ValueError("snapshot weightings must be a mapping of name to values")
    held: SnapshotWeightings = {}
    for name, values in sorted(value.items()):
        if isinstance(values, (str, bytes)) or not isinstance(values, Sequence):
            raise ValueError(f"snapshot weighting {name!r} must be a sequence of numbers")
        numbers = tuple(float(number) for number in values)
        if any(number != 1.0 for number in numbers):
            held[str(name)] = numbers
    return held


def list_snapshot_weighting_problems(
    weightings: Mapping[str, Sequence[float]],
    *,
    framework_name: str,
    declared: Sequence[str],
    snapshot_count: int,
) -> list[WeightingProblem]:
    problems: list[WeightingProblem] = []
    for name, values in weightings.items():
        if name not in declared:
            problems.append(
                WeightingProblem(name, _build_declared_message(framework_name, declared))
            )
            continue
        if len(values) != snapshot_count:
            problems.append(
                WeightingProblem(
                    name,
                    f"the weighting has {len(values)} values for {snapshot_count} snapshots",
                )
            )
            continue
        problems.extend(_list_value_problems(name, values))
    return problems


def list_zero_objective_problems(
    objective: Sequence[float], timesteps: Sequence[str]
) -> list[WeightingProblem]:
    """One problem for each snapshot whose objective weighting is 0, up to the first 20.
    PyPSA divides each bus price by the objective weighting, so a solve cannot price
    those snapshots."""
    zeros = [index for index, value in enumerate(objective) if value == 0]
    return [
        WeightingProblem(
            f"{OBJECTIVE_WEIGHTING}[{index}]",
            f"the objective weighting is 0 at snapshot {timesteps[index]}, "
            "and a solve needs it above 0",
        )
        for index in zeros[:_LISTED_ZERO_OBJECTIVE_LIMIT]
    ]


def _list_value_problems(name: str, values: Sequence[float]) -> list[WeightingProblem]:
    problems = []
    for index, value in enumerate(values):
        if not math.isfinite(value):
            problems.append(
                WeightingProblem(f"{name}[{index}]", "each weighting must be a finite number")
            )
        elif value < 0:
            problems.append(
                WeightingProblem(f"{name}[{index}]", "each weighting must be 0 or more")
            )
    return problems


def _build_declared_message(framework_name: str, declared: Sequence[str]) -> str:
    if not declared:
        return f"a {framework_name} network has no snapshot weightings"
    *others, last = declared
    listed = f"{', '.join(others)} and {last}" if others else last
    return f"a {framework_name} network's weightings are {listed}"


def build_full_snapshot_weightings(
    held: Mapping[str, tuple[float, ...]], declared: Sequence[str], snapshot_count: int
) -> SnapshotWeightings:
    """Every declared name, then any other name ``held`` holds, each with one value per
    snapshot."""
    names = [*declared, *(name for name in held if name not in declared)]
    return {name: held.get(name, (1.0,) * snapshot_count) for name in names}


def build_kept_snapshot_weightings(
    held: Mapping[str, Sequence[float]], kept: Sequence[int]
) -> SnapshotWeightings:
    return normalise_snapshot_weightings(
        {name: [values[index] for index in kept] for name, values in held.items()}
    )


class PartYearInvestment(NamedTuple):
    hours: float
    """The summed objective weighting, below a year."""

    @property
    def location(self) -> str:
        return f"snapshot_weightings.{OBJECTIVE_WEIGHTING}"

    @property
    def message(self) -> str:
        return (
            f"investment costs are charged for {self.hours:g} of the year's "
            f"{HOURS_IN_A_YEAR:g} hours"
        )
