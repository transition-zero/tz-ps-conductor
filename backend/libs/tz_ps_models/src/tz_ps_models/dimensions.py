from __future__ import annotations

import math
import re
from collections.abc import Collection, Iterable, Mapping, Sequence
from enum import StrEnum
from typing import Any, Final, NamedTuple, NoReturn, Self, override

from pydantic import BaseModel, ConfigDict, Field, field_validator

from tz_ps_models.attribute_names import MemberName, find_member_name
from tz_ps_models.types import StorableText

WEIGHT: Final = "weight"

# A weight is a probability a person types as a decimal, so thirds written to five places
# must pass, and a solver's own check of the sum is no tighter.
_WEIGHT_SUM_TOLERANCE: Final = 1e-5

_KEY_LENGTH: Final = 40
_KEY: Final = re.compile(rf"[a-z0-9_-]{{1,{_KEY_LENGTH}}}")
_NOT_OF_A_KEY: Final = re.compile(r"[^a-z0-9_-]+")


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


class _HeldData(dict[str, tuple[float, ...]]):
    """A dimension's data, which takes no write. A dimension is replaced whole through
    ``NetworkModel.set_dimensions``, which drops the results; a write in place would keep
    them."""

    @override
    def update(self, *args: Any, **kwargs: Any) -> NoReturn:
        raise TypeError("a dimension's data cannot change in place; set the dimensions again")

    __setitem__ = __delitem__ = update
    clear = pop = popitem = setdefault = __ior__ = update

    def __hash__(self) -> int:  # type: ignore[override]
        return hash(tuple(sorted(self.items())))

    def __copy__(self) -> Self:
        return self

    def __deepcopy__(self, memo: Mapping[int, Any]) -> Self:
        return self

    def __reduce__(self) -> tuple[type[_HeldData], tuple[dict[str, tuple[float, ...]]]]:
        return (type(self), (dict(self),))


class NetworkDimension(BaseModel):
    model_config = ConfigDict(frozen=True)

    name: StorableText
    labels: tuple[DimensionLabel, ...]
    data: dict[str, tuple[float, ...]] = Field(default_factory=dict, validate_default=True)
    """Numbers held for the labels, one for each label in the labels' order, by name."""

    @field_validator("data", mode="after")
    @classmethod
    def _build_held_data(cls, data: dict[str, tuple[float, ...]]) -> dict[str, tuple[float, ...]]:
        return _HeldData(data)

    @override
    def model_copy(self, *, update: Mapping[str, Any] | None = None, deep: bool = False) -> Self:
        # pydantic copies without validating, so new data would stay the caller's own dict.
        if update is not None and "data" in update:
            held = _HeldData({name: tuple(values) for name, values in update["data"].items()})
            update = {**update, "data": held}
        return super().model_copy(update=update, deep=deep)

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


def build_label_key(name: str, taken: Collection[str]) -> str:
    """A key for a new label named ``name``, which none of ``taken`` holds: the name in
    lower case with a dash for each run of other characters, cut to the key's length, and
    numbered where the key is taken or the name leaves none."""
    return build_label_keys([name], taken)[0]


def build_label_keys(names: Iterable[str], taken: Collection[str]) -> list[str]:
    """A key for each new label, in the order of ``names``, as ``build_label_key`` makes
    one. No two are equal, and none is in ``taken``."""
    made: set[str] = set()
    next_numbers: dict[str, int] = {}
    keys: list[str] = []
    for name in names:
        base = _NOT_OF_A_KEY.sub("-", name.lower()).strip("-")[:_KEY_LENGTH].rstrip("-")
        key = base
        # The next number of each base is kept, so labels whose names give one base do not
        # each count up from the first.
        number = next_numbers.get(base, 2 if base else 1)
        while not key or key in made or key in taken:
            suffix = f"-{number}" if base else str(number)
            key = base[: _KEY_LENGTH - len(suffix)].rstrip("-") + suffix
            number += 1
        next_numbers[base] = number
        made.add(key)
        keys.append(key)
    return keys


def find_member_problem(
    name: str, dimensions: Sequence[NetworkDimension], declared: Iterable[DimensionType]
) -> str | None:
    """What stops ``name`` being a member of a network that holds ``dimensions``, or None
    for a name that is no member and for a member the network can hold."""
    member = find_declared_member_name(name, declared)
    if member is None:
        return None
    return find_coordinates_problem(member.coordinates, dimensions)


def find_coordinates_problem(
    coordinates: Iterable[tuple[str, str]], dimensions: Sequence[NetworkDimension]
) -> str | None:
    """The first dimension of ``coordinates`` that ``dimensions`` does not hold, or the
    first label its dimension does not hold."""
    held = {dimension.name: dimension for dimension in dimensions}
    for dimension_name, key in coordinates:
        dimension = held.get(dimension_name)
        if dimension is None:
            return f"names the dimension {dimension_name!r}, which the network does not hold"
        if dimension.find_label(key) is None:
            return f"names the label {key!r}, which the dimension {dimension_name!r} does not hold"
    return None


def find_written_member_problem(
    name: str, dimensions: Sequence[NetworkDimension], declared: Iterable[DimensionType]
) -> str | None:
    """What stops a write of ``name`` to a network that holds ``dimensions``. Stricter
    than ``find_member_problem``: a name that puts a declared dimension in brackets and is
    not a member in full is refused too, because a later save could not read it as one."""
    if "[" not in name:
        return None
    names = {dimension_type.name for dimension_type in declared}
    member = find_member_name(name)
    if member is None:
        written = re.findall(r"[\[,]([^=,\[\]]*)=", name)
        is_meant_as_a_member = any(dimension in names for dimension in written)
    else:
        named = {dimension for dimension, _ in member.coordinates}
        if named <= names:
            return find_member_problem(name, dimensions, declared)
        is_meant_as_a_member = bool(named & names)
    return "is not a member name the network can hold" if is_meant_as_a_member else None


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
    try:
        total = math.fsum(weights)
    except OverflowError:
        total = math.inf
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
