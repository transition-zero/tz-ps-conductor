"""Not a copy of the solved network. A stored result holds only output fields, so an
input and an output stay distinguishable once written.
"""

from __future__ import annotations

from collections.abc import Mapping
from enum import StrEnum

from pydantic import (
    BaseModel,
    ConfigDict,
    FieldSerializationInfo,
    field_serializer,
    field_validator,
)

from tz_ps_models.component import ComponentKey
from tz_ps_models.errors import UnknownAttributeError
from tz_ps_models.float_array import serialize_json_number
from tz_ps_models.parameter import Parameter
from tz_ps_models.series_table import SolvedSeriesFile

OBJECTIVE = "objective"
OBJECTIVE_CONSTANT = "objective_constant"
"""PyPSA's fixed part of the objective, which ``OBJECTIVE`` leaves out when the run sets
``include_objective_constant``; their sum is the total. Zero otherwise, as ``OBJECTIVE``
then already holds the total. A solver whose framework has none writes no key."""
SOLVE_TIME = "solve_time"
RESULTS_RUN_ID = "run_id"
"""The run whose results the version holds. The runner writes it, so a solver never does;
every path that clears results clears the metadata, and this with it."""

_CONSTRAINT_DUAL_PREFIX = "constraint_dual:"
_CONSTRAINT_BINDING_PREFIX = "constraint_binding:"


def build_constraint_dual_key(name: str) -> str:
    """The network metadata key a solver writes a custom constraint's dual under. A solve
    that has no dual for it, as a MILP has none, writes no key."""
    return f"{_CONSTRAINT_DUAL_PREFIX}{name}"


def build_constraint_binding_key(name: str) -> str:
    """The network metadata key a solver writes whether a custom constraint binds under. A
    solver writes it for every constraint it applied."""
    return f"{_CONSTRAINT_BINDING_PREFIX}{name}"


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
    for a cell the solve held no row for; ``total`` is their sum, or the value itself
    where it does not."""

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
    """A constraint with one row reports a number and a flag. One with a row per cell
    reports both by cell: a binding cell holds 1 and any other 0, so a total counts the
    cells that bind."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    dual: float | CellValues | None
    binding: bool | CellValues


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
