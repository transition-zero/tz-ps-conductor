from __future__ import annotations

import math
import re
from collections.abc import Iterable, Sequence
from enum import StrEnum
from typing import Final, NamedTuple

from pydantic import BaseModel, ConfigDict, Field

from tz_ps_models.attribute_names import MemberName, find_member_name
from tz_ps_models.types import StorableText

WEIGHT: Final = "weight"

# A weight is a probability a person types as a decimal, so thirds written to five places
# must pass, and a solver's own check of the sum is no tighter.
_WEIGHT_SUM_TOLERANCE: Final = 1e-5

_KEY: Final = re.compile(r"[a-z0-9_-]{1,40}")


class DimensionRole(StrEnum):
    STOCHASTIC_SCENARIO = "stochastic_scenario"


class DimensionType(BaseModel):
    """A dimension a framework's networks can hold."""

    model_config = ConfigDict(frozen=True)

    name: str
    role: DimensionRole


class DimensionLabel(BaseModel):
    model_config = ConfigDict(frozen=True)

    key: StorableText
    """Names the label in a member name, so it never changes once a member holds it."""

    name: StorableText


class NetworkDimension(BaseModel):
    model_config = ConfigDict(frozen=True)

    name: StorableText
    labels: tuple[DimensionLabel, ...]
    data: dict[str, tuple[float, ...]] = Field(default_factory=dict)
    """Numbers held for the labels, one for each label in the labels' order, by name."""

    def find_label(self, key: str) -> DimensionLabel | None:
        return next((label for label in self.labels if label.key == key), None)


class DimensionProblem(NamedTuple):
    location: str
    """A dotted path from the dimension's name, as ``scenario.labels[1].key``."""

    message: str


def list_dimension_problems(
    dimensions: Sequence[NetworkDimension],
    *,
    framework_name: str,
    declared: Iterable[DimensionType],
) -> list[DimensionProblem]:
    types = {dimension_type.name: dimension_type for dimension_type in declared}
    problems: list[DimensionProblem] = []
    seen: set[str] = set()
    for dimension in dimensions:
        name = dimension.name
        if name in seen:
            problems.append(
                DimensionProblem(name, f"the network holds the dimension {name!r} twice")
            )
            continue
        seen.add(name)
        dimension_type = types.get(name)
        if dimension_type is None:
            problems.append(
                DimensionProblem(name, f"a {framework_name} network takes no dimension {name!r}")
            )
            continue
        problems.extend(_list_label_problems(dimension))
        if dimension_type.role is DimensionRole.STOCHASTIC_SCENARIO:
            problems.extend(_list_weight_problems(dimension))
    return problems


def find_member_problem(
    name: str, dimensions: Sequence[NetworkDimension], declared: Iterable[DimensionType]
) -> str | None:
    """What stops ``name`` being a member of a network that holds ``dimensions``, or None
    for a name that is no member and for a member the network can hold."""
    member = find_declared_member_name(name, declared)
    if member is None:
        return None
    held = {dimension.name: dimension for dimension in dimensions}
    for dimension_name, key in member.coordinates:
        dimension = held.get(dimension_name)
        if dimension is None:
            return f"names the dimension {dimension_name!r}, which the network does not hold"
        if dimension.find_label(key) is None:
            return f"names the label {key!r}, which the dimension {dimension_name!r} does not hold"
    return None


def find_declared_member_name(name: str, declared: Iterable[DimensionType]) -> MemberName | None:
    """``name`` as a member, when every dimension it names is one of ``declared``. A name
    that holds any other dimension is not a member, so a port family keeps its names."""
    member = find_member_name(name)
    if member is None:
        return None
    names = {dimension_type.name for dimension_type in declared}
    if any(dimension not in names for dimension, _ in member.coordinates):
        return None
    return member


def _list_label_problems(dimension: NetworkDimension) -> list[DimensionProblem]:
    problems: list[DimensionProblem] = []
    keys: set[str] = set()
    names: set[str] = set()
    for index, label in enumerate(dimension.labels):
        where = f"{dimension.name}.labels[{index}]"
        if not _KEY.fullmatch(label.key):
            problems.append(
                DimensionProblem(
                    f"{where}.key",
                    f"the key {label.key!r} must hold 1 to 40 of a-z, 0-9, '-' and '_'",
                )
            )
        elif label.key in keys:
            problems.append(
                DimensionProblem(
                    f"{where}.key", f"another label of the dimension has the key {label.key!r}"
                )
            )
        if label.name in names:
            problems.append(
                DimensionProblem(
                    f"{where}.name", f"another label of the dimension has the name {label.name!r}"
                )
            )
        keys.add(label.key)
        names.add(label.name)
    return problems


def _list_weight_problems(dimension: NetworkDimension) -> list[DimensionProblem]:
    where = f"{dimension.name}.data"
    problems = [
        DimensionProblem(f"{where}.{name}", "stochastic scenarios take no label data but weight")
        for name in dimension.data
        if name != WEIGHT
    ]
    weights = dimension.data.get(WEIGHT)
    if weights is None:
        return [
            *problems,
            DimensionProblem(
                f"{where}.{WEIGHT}", "stochastic scenarios need a weight for each label"
            ),
        ]
    if len(weights) != len(dimension.labels):
        count, labels = len(weights), len(dimension.labels)
        return [
            *problems,
            DimensionProblem(
                f"{where}.{WEIGHT}",
                f"the dimension has {count} weight{'' if count == 1 else 's'} for "
                f"{labels} label{'' if labels == 1 else 's'}",
            ),
        ]
    each = _list_each_weight_problems(f"{where}.{WEIGHT}", weights)
    if each:
        return [*problems, *each]
    total = math.fsum(weights)
    if abs(total - 1.0) > _WEIGHT_SUM_TOLERANCE:
        problems.append(
            DimensionProblem(
                f"{where}.{WEIGHT}", f"the weights must sum to 1, and they sum to {total:g}"
            )
        )
    return problems


def _list_each_weight_problems(where: str, weights: Sequence[float]) -> list[DimensionProblem]:
    problems = []
    for index, weight in enumerate(weights):
        if not math.isfinite(weight):
            problems.append(
                DimensionProblem(f"{where}[{index}]", "each weight must be a finite number")
            )
        elif weight < 0:
            problems.append(DimensionProblem(f"{where}[{index}]", "each weight must be 0 or more"))
    return problems
