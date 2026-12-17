"""Not a copy of the solved network. A stored result holds only output fields, so an
input and an output stay distinguishable once written.
"""

from __future__ import annotations

from collections.abc import Mapping
from enum import StrEnum
from typing import cast

from pydantic import (
    BaseModel,
    ConfigDict,
    FieldSerializationInfo,
    field_serializer,
    field_validator,
)

from tz_ps_models.component import ComponentKey
from tz_ps_models.errors import UnknownAttributeError
from tz_ps_models.float_array import NON_FINITE_BY_SPELLING, serialize_json_number
from tz_ps_models.parameter import Parameter
from tz_ps_models.series_table import SolvedSeriesFile
from tz_ps_models.types import ExtendedFloat
from tz_ps_models.values import normalise_extended_float

OBJECTIVE = "objective"
"""A reader that publishes one objective number publishes ``find_total_objective``, not this
key: a solver can hold part of the objective apart, under ``OBJECTIVE_CONSTANT``."""
OBJECTIVE_CONSTANT = "objective_constant"
"""What to add to ``OBJECTIVE`` for the total. Zero, no key, or a value that is not a number
means ``OBJECTIVE`` is the total."""
SOLVE_TIME = "solve_time"
DUALS_NOT_REPORTED = "duals_not_reported"
"""A sentence saying why the solve reports no dual, as a problem with integer variables has
none. A solver that writes it writes no dual output. No key means the solve reports its
duals."""
RESULTS_RUN_ID = "run_id"
"""The run whose results the version holds. The runner writes it, so a solver never does;
every path that clears results clears the metadata, and this with it."""


def find_total_objective(metadata: Mapping[str, object]) -> ExtendedFloat | None:
    """A sum no number can hold comes back as its sentinel, so a constant that is not finite
    is never read as zero."""
    objective = _as_objective(metadata.get(OBJECTIVE))
    constant = _as_objective(metadata.get(OBJECTIVE_CONSTANT))
    if objective is None or constant is None:
        return objective
    return _as_objective(float(objective) + float(constant))


def _as_objective(value: object) -> ExtendedFloat | None:
    if value is None or isinstance(value, bool):
        return None
    normalised = normalise_extended_float(value)
    if isinstance(normalised, str):
        return cast(ExtendedFloat, normalised) if normalised in NON_FINITE_BY_SPELLING else None
    return float(normalised)


_FIX_APPLIED_PREFIX = "fix_applied:"

_CONSTRAINT_DUAL_PREFIX = "constraint_dual:"
_CONSTRAINT_BINDING_PREFIX = "constraint_binding:"
_CONSTRAINT_VALUE_PREFIX = "constraint_value:"
_CONSTRAINT_SLACK_PREFIX = "constraint_slack:"
_CONSTRAINT_NOT_APPLIED_PREFIX = "constraint_not_applied:"
_GLOBAL_PREFIX = "global:"
"""Leads a GlobalConstraint's keys, so a custom constraint and a GlobalConstraint of one
name, or a custom constraint whose name starts ``global:``, keep keys apart."""


def _build_key(prefix: str, name: str, *, is_global: bool) -> str:
    return f"{_GLOBAL_PREFIX if is_global else ''}{prefix}{name}"


def build_fix_applied_key(option: str) -> str:
    """The network metadata key a solver writes under a ``writes_inputs`` option it applied
    once the solve succeeded and that changed at least one input. Its value is what was
    fixed, one line naming it as a version title does, such as ``"capacities"``. A fix that
    changed nothing, or was skipped, writes no key."""
    return f"{_FIX_APPLIED_PREFIX}{option}"


def build_constraint_dual_key(name: str, *, is_global: bool = False) -> str:
    """The network metadata key a solver writes a single-row constraint's dual under, a
    custom constraint's or, with ``is_global``, a GlobalConstraint's. A solve that has no
    dual for it, as a MILP has none, writes no key."""
    return _build_key(_CONSTRAINT_DUAL_PREFIX, name, is_global=is_global)


def build_constraint_binding_key(name: str, *, is_global: bool = False) -> str:
    """The network metadata key a solver writes whether a single-row constraint binds under.
    A solver writes it for every constraint it applied."""
    return _build_key(_CONSTRAINT_BINDING_PREFIX, name, is_global=is_global)


def build_constraint_value_key(name: str, *, is_global: bool = False) -> str:
    """The network metadata key a solver writes a single-row constraint's value under: its
    left-hand side as written, constants and all, never as the solver moves them across."""
    return _build_key(_CONSTRAINT_VALUE_PREFIX, name, is_global=is_global)


def build_constraint_slack_key(name: str, *, is_global: bool = False) -> str:
    """The network metadata key a solver writes a single-row constraint's slack under: how
    far its value is from its bound, positive while it holds, and 0 for an equality."""
    return _build_key(_CONSTRAINT_SLACK_PREFIX, name, is_global=is_global)


def build_global_constraint_not_applied_key(name: str) -> str:
    """The network metadata key a solver writes, for a GlobalConstraint the framework built
    no row for, a sentence saying why. Such a constraint has no other key."""
    return _build_key(_CONSTRAINT_NOT_APPLIED_PREFIX, name, is_global=True)


def list_global_constraint_names(metadata: Mapping[str, object]) -> list[str]:
    """Each GlobalConstraint a solver reported, applied or not, sorted by name."""
    prefixes = (
        build_constraint_binding_key("", is_global=True),
        build_global_constraint_not_applied_key(""),
    )
    return sorted(
        key.removeprefix(prefix)
        for key in metadata
        for prefix in prefixes
        if key.startswith(prefix)
    )


class RunAttribute(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    value: float

    @field_serializer("value")
    def _serialize_value(self, value: float, info: FieldSerializationInfo) -> object:
        return serialize_json_number(value) if info.mode_is_json() else value


class Dimension(StrEnum):
    COMPONENTS = "components"
    TIME = "time"


class CellRow(BaseModel):
    """One component's cells, or the only row of a value with no components. ``values``
    are per timestep, aligned to the run's, where the value varies over time, with None
    for a cell the solve held no row for; ``total`` is their sum, NaN for a
    rolling window's row, which has none, or the value itself where it does not."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    component_type: str | None
    component: str | None
    total: float
    values: tuple[float | None, ...] | None


class CellValues(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    dimensions: tuple[Dimension, ...]
    rows: tuple[CellRow, ...]


class ConstraintResult(BaseModel):
    """A constraint with one row reports numbers and a flag. One with a row per cell
    reports each by cell: a binding cell holds 1 and any other 0, so a total counts the
    cells that bind. ``value`` and ``slack`` are None for a result solved before they were
    kept."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    value: float | CellValues | None
    slack: float | CellValues | None
    dual: float | CellValues | None
    binding: bool | CellValues


class GlobalConstraintResult(ConstraintResult):
    """One the framework built no row for is not applied: it has no numbers, does not bind,
    and ``detail`` says why."""

    is_applied: bool
    detail: str | None


class RunResult(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    framework_name: str = ""
    """Which framework the result parameters' component types belong to. Without it a
    stored result cannot be read on its own, since a component type name means nothing
    outside the framework that declares it."""

    timesteps: tuple[str, ...] = ()
    """The labels the result parameters are indexed by, chosen by the solver: a network
    that declares none is solved against the axis its framework invents."""

    attributes: tuple[RunAttribute, ...] = ()
    result_parameters: Mapping[ComponentKey, tuple[Parameter, ...]] = {}
    constraints: tuple[ConstraintResult, ...] = ()
    """In the network's order."""

    global_constraints: tuple[GlobalConstraintResult, ...] = ()
    """A framework's own constraint components, such as PyPSA's GlobalConstraint, by name."""

    series: SolvedSeriesFile | None = None
    """Where the solve wrote its per-timestep values, or None for a solver that writes
    none. The location travels, not the numbers: a year of hourly results is about 110
    million of them, and nothing above this needs one of them in memory."""

    @field_validator("result_parameters")
    @classmethod
    def _order_each_component_s_parameters(
        cls, parameters: Mapping[ComponentKey, tuple[Parameter, ...]]
    ) -> Mapping[ComponentKey, tuple[Parameter, ...]]:
        """The order a component's parameters come in carries no meaning, so it is
        canonical here rather than left to whatever a store happens to return."""
        return {
            key: tuple(sorted(component_parameters, key=lambda parameter: parameter.attribute))
            for key, component_parameters in parameters.items()
        }

    def attribute(self, name: str) -> float:
        for held in self.attributes:
            if held.name == name:
                return held.value
        raise UnknownAttributeError(f"this run produced no {name!r}")

    def find_total_objective(self) -> ExtendedFloat | None:
        # Reversed: ``attribute`` answers the first of a repeated name, so a later one of
        # the same name must not win here.
        return find_total_objective({held.name: held.value for held in reversed(self.attributes)})
