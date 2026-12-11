from __future__ import annotations

import math
from collections.abc import Iterable, Mapping, Sequence
from itertools import pairwise
from numbers import Real
from typing import Any, NamedTuple

from tz_ps_models.errors import InvalidSnapshotWeightingsError
from tz_ps_models.framework import Framework
from tz_ps_models.version import VersionId

SnapshotWeightings = dict[str, tuple[float, ...]]

HOURS_IN_A_YEAR = 8760.0
_LISTED_ZERO_LIMIT = 20

_ALL_WEIGHTINGS = "snapshot_weightings"


class WeightingProblem(NamedTuple):
    location: str
    """The weighting's name, the name and a 0-based snapshot index, as ``objective[3]``, or
    ``snapshot_weightings`` for the weightings as a whole."""

    message: str


def normalise_snapshot_weightings(value: Any) -> SnapshotWeightings:
    """The stored form: each weighting's values as floats, in name order, leaving out a
    weighting that is 1 at every snapshot, because a weighting not held is 1. Raises
    InvalidSnapshotWeightingsError for a value that is not a number."""
    if value is None:
        return {}
    if not isinstance(value, Mapping):
        raise InvalidSnapshotWeightingsError(
            [WeightingProblem(_ALL_WEIGHTINGS, "the weightings must map each name to values")]
        )
    problems = [
        problem
        for name, values in value.items()
        for problem in _list_shape_problems(str(name), values)
    ]
    if problems:
        raise InvalidSnapshotWeightingsError(problems)
    held: SnapshotWeightings = {}
    for name, values in sorted(value.items()):
        numbers = tuple(float(number) for number in values)
        if any(number != 1.0 for number in numbers):
            held[str(name)] = numbers
    return held


def list_snapshot_weighting_problems(
    weightings: Mapping[str, Any],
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
        if shape_problems := _list_shape_problems(name, values):
            problems.extend(shape_problems)
            continue
        if len(held := tuple(values)) != snapshot_count:
            problems.append(
                WeightingProblem(
                    name,
                    f"the weighting has {len(held)} values for {snapshot_count} snapshots",
                )
            )
            continue
        problems.extend(_list_value_problems(name, held))
    return problems


def list_zero_weighting_problems(
    name: str, values: Sequence[float], timesteps: Sequence[str]
) -> list[WeightingProblem]:
    """One problem for each snapshot the weighting is 0 at, up to the first 20. The caller
    counts the rest."""
    zeros = [index for index, value in enumerate(values) if value == 0]
    return [
        WeightingProblem(
            f"{name}[{index}]",
            f"the {name} weighting is 0 at snapshot {timesteps[index]}, "
            "and a solve needs it above 0",
        )
        for index in zeros[:_LISTED_ZERO_LIMIT]
    ]


def _list_shape_problems(name: str, values: object) -> list[WeightingProblem]:
    if isinstance(values, str | bytes | Mapping) or not isinstance(values, Iterable):
        return [WeightingProblem(name, "the weighting must be a sequence of numbers")]
    return [
        WeightingProblem(f"{name}[{index}]", "each weighting must be a number")
        for index, value in enumerate(values)
        if isinstance(value, bool) or not isinstance(value, Real)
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


def build_document_with_snapshot_weightings(
    document: Mapping[str, Any], weightings: Mapping[str, Sequence[float]]
) -> dict[str, Any]:
    """Raises InvalidSnapshotWeightingsError for a value that is not a number. Holds no
    weightings while every one is 1, as the model writes none."""
    held = normalise_snapshot_weightings(weightings)
    built = {key: value for key, value in document.items() if key != _ALL_WEIGHTINGS}
    if held:
        built[_ALL_WEIGHTINGS] = {name: list(values) for name, values in held.items()}
    return built


def list_declared_weighting_names(framework_name: str, held: Iterable[str]) -> list[str]:
    """Every name ``held`` holds when nothing registers ``framework_name``, so a network
    saved on another host keeps its weightings."""
    if not Framework.is_registered(framework_name):
        return list(held)
    return list(Framework.get(framework_name).snapshot_weighting_names)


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


class VersionSnapshotWeightings(NamedTuple):
    """One stored version's weightings and the version they were read at."""

    version_id: VersionId
    weightings: SnapshotWeightings


class PartYearInvestment(NamedTuple):
    hours: float
    """The summed weighting, below a year."""

    weighting_name: str

    @property
    def location(self) -> str:
        return f"snapshot_weightings.{self.weighting_name}"

    @property
    def message(self) -> str:
        return (
            f"investment costs are charged for {self.hours:g} of the year's "
            f"{HOURS_IN_A_YEAR:g} hours"
        )


class UnscaledInvestment(NamedTuple):
    hours: float
    """The summed weighting now."""

    hours_before: float

    weighting_name: str | None
    """None where the framework names no money weighting, and each snapshot counts 1."""

    @property
    def location(self) -> str:
        if self.weighting_name is None:
            return "timesteps"
        return f"snapshot_weightings.{self.weighting_name}"

    @property
    def message(self) -> str:
        return (
            f"investment costs are charged in full, and the timesteps now stand for "
            f"{self.hours:g} hours, down from {self.hours_before:g}"
        )


class TimestepGaps(NamedTuple):
    gap_count: int
    """The places where two kept timesteps that are now next to each other were not."""

    @property
    def location(self) -> str:
        return "timesteps"

    @property
    def message(self) -> str:
        places = "1 place" if self.gap_count == 1 else f"{self.gap_count} places"
        return (
            f"the kept timesteps leave a gap at {places}, so a limit that links one "
            "timestep to the next, such as a storage level or a ramp limit, links "
            "timesteps that were not next to each other"
        )


def find_gaps(kept: Sequence[int]) -> TimestepGaps | None:
    """A cut at the start or the end of the axis leaves no gap."""
    count = sum(1 for before, after in pairwise(kept) if after != before + 1)
    return TimestepGaps(count) if count else None
