import logging
from collections.abc import Mapping, Sequence
from functools import cache
from typing import Any

from tz_ps_expressions import ValueLookup
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    ConstraintProblem,
    ConstraintVocabulary,
    CustomConstraint,
    DerivedValue,
    MethodPrecondition,
    NetworkModel,
    QuantityMatchCount,
    RunMethod,
    SolveOptions,
)
from tz_ps_models.errors import Inconsistency
from tz_ps_models.framework import Framework

from tz_ps_calliope._constants import FRAMEWORK_NAME
from tz_ps_calliope.capacities import has_cyclic_storage, is_every_capacity_fixed
from tz_ps_calliope.component_classes import CalliopeComponent, build_component_class
from tz_ps_calliope.component_types import build_component_types
from tz_ps_calliope.constraints import (
    MEASURE_KEYS,
    build_constraint_vocabulary,
    count_quantity_matches,
    list_constraint_problems,
)
from tz_ps_calliope.derived_values import ValueLookup as CalliopeValueLookup
from tz_ps_calliope.derived_values import list_derived_problems
from tz_ps_calliope.import_network import import_read_model
from tz_ps_calliope.methods import CALLIOPE_METHODS
from tz_ps_calliope.read_model import ReadModel
from tz_ps_calliope.registry import load_registry, read_registry_version
from tz_ps_calliope.rules import list_network_problems
from tz_ps_calliope.solve_options import CALLIOPE_SOLVE_OPTIONS


class CalliopeFramework(Framework):
    @property
    def name(self) -> str:
        return FRAMEWORK_NAME

    @property
    def version(self) -> str:
        return read_registry_version()

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return _build_component_types()

    @property
    def solve_options(self) -> SolveOptions:
        return CALLIOPE_SOLVE_OPTIONS

    @property
    def methods(self) -> tuple[RunMethod, ...]:
        return CALLIOPE_METHODS

    @property
    def supports_constraints(self) -> bool:
        return True

    @property
    def constraint_vocabulary(self) -> ConstraintVocabulary:
        return build_constraint_vocabulary()

    @property
    def measure_keys(self) -> Mapping[str, tuple[str, ...]]:
        return MEASURE_KEYS

    def check_constraints(
        self, network: NetworkModel, constraints: Sequence[CustomConstraint]
    ) -> list[ConstraintProblem]:
        return list_constraint_problems(network, constraints)

    def list_derived_value_problems(
        self, network: NetworkModel, derived_values: Sequence[DerivedValue]
    ) -> list[ConstraintProblem]:
        return list_derived_problems(network, derived_values)

    def find_value_lookup(self, network: NetworkModel) -> ValueLookup:
        return CalliopeValueLookup(network)

    def count_constraint_matches(
        self, network: NetworkModel, constraints: Sequence[CustomConstraint]
    ) -> list[QuantityMatchCount]:
        return count_quantity_matches(network, constraints)

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        component_type = data.get("component_type")
        if isinstance(component_type, ComponentType):
            component_type = component_type.name
            data = {**data, "component_type": component_type}
        if not isinstance(component_type, str):
            raise ValueError("`component_type` must be a string or ComponentType")
        declared = self.find_component_type(component_type) or self.get_component_type(
            component_type
        )
        return _build_component_class(declared.name).model_validate(data)

    def is_precondition_met(self, precondition: MethodPrecondition, model: NetworkModel) -> bool:
        if precondition is MethodPrecondition.FIXED_CAPACITIES:
            return is_every_capacity_fixed(model)
        if precondition is MethodPrecondition.NO_CYCLIC_STORAGE:
            return not has_cyclic_storage(model)
        return super().is_precondition_met(precondition, model)

    def list_network_problems(self, model: NetworkModel) -> list[Inconsistency]:
        return list_network_problems(model)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        if not isinstance(network, ReadModel):
            raise TypeError(f"a Calliope network is imported from a ReadModel, not {network!r}")
        return import_read_model(network, self.build_component, name=name)


# Cached: the registry is fixed for the process, and building a class compiles its schema.
@cache
def _build_component_types() -> tuple[ComponentType, ...]:
    return build_component_types(load_registry())


@cache
def _build_component_class(type_name: str) -> type[CalliopeComponent]:
    declared = next(t for t in _build_component_types() if t.name == type_name)
    return build_component_class(declared, load_registry())


Framework.register(CalliopeFramework())

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = ["FRAMEWORK_NAME", "CalliopeComponent", "CalliopeFramework", "ReadModel"]
