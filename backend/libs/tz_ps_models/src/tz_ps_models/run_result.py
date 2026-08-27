"""What one solve produced: run-level numbers and the values it wrote per component.

Not a copy of the solved network. A stored result holds only output fields, so an
input and an output stay distinguishable once written.
"""

from __future__ import annotations

from collections.abc import Mapping

from pydantic import BaseModel, ConfigDict, field_validator

from tz_ps_models.component import ComponentKey
from tz_ps_models.errors import UnknownAttributeError
from tz_ps_models.parameter import Parameter
from tz_ps_models.solved_series import SolvedSeriesSet
from tz_ps_models.types import ExtendedFloat

OBJECTIVE = "objective"
SOLVE_TIME = "solve_time"


class RunAttribute(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    value: ExtendedFloat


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

    series: SolvedSeriesSet | None = None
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
            key: tuple(sorted(each, key=lambda one: (one.attribute, one.coordinates_key)))
            for key, each in parameters.items()
        }

    def attribute(self, name: str) -> ExtendedFloat:
        """Raises UnknownAttributeError rather than answering None, which a caller
        could not tell from an attribute whose value is absent."""
        for attribute in self.attributes:
            if attribute.name == name:
                return attribute.value
        raise UnknownAttributeError(f"this run produced no {name!r}")
