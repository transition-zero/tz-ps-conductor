import logging
from collections.abc import Mapping
from functools import cache
from typing import Any

from tz_ps_models import (
    ComponentModel,
    ComponentType,
    ConstraintVocabulary,
    Measure,
    MethodPrecondition,
    NetworkModel,
    RunMethod,
    RunWarning,
    SolveOptions,
)
from tz_ps_models.errors import Inconsistency, InvalidNetworkFileError
from tz_ps_models.framework import Framework
from tz_ps_models.starting_views import StartingViews
from tz_ps_models.values import MetadataValue

from tz_ps_calliope._constants import FRAMEWORK_NAME
from tz_ps_calliope.capacities import has_cyclic_storage, is_every_capacity_fixed
from tz_ps_calliope.component_classes import CalliopeComponent, build_component_class
from tz_ps_calliope.component_types import build_component_types
from tz_ps_calliope.constraints import (
    MEASURE_KEYS,
    ConstraintLookup,
    build_constraint_vocabulary,
)
from tz_ps_calliope.derived_values import ValueLookup
from tz_ps_calliope.import_network import import_read_model
from tz_ps_calliope.measures import MEASURES, MONEY_UNIT
from tz_ps_calliope.methods import CALLIOPE_METHODS, FIXED_CAPACITIES, NO_CYCLIC_STORAGE
from tz_ps_calliope.read_model import ReadModel
from tz_ps_calliope.registry import load_registry, read_registry_version
from tz_ps_calliope.rules import list_network_problems
from tz_ps_calliope.run_warnings import build_run_warnings
from tz_ps_calliope.solve_options import CALLIOPE_SOLVE_OPTIONS
from tz_ps_calliope.starting_views import read_starting_views

_CONSTRAINT_EXAMPLES = (
    "sum(TechNode.flow_cap) <= 5000",
    'sum(Tech[techs="ccgt"].flow_out, over=month) <= 1e5',
    'sum(TechNode[nodes="region1", techs="pv"].flow_cap) >= 100',
)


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
    def constraint_examples(self) -> tuple[str, ...]:
        return _CONSTRAINT_EXAMPLES

    @property
    def measure_keys(self) -> Mapping[str, tuple[str, ...]]:
        return MEASURE_KEYS

    @property
    def measures(self) -> tuple[Measure, ...]:
        return MEASURES

    @property
    def money_unit(self) -> str:
        return MONEY_UNIT

    @property
    def starting_views(self) -> StartingViews:
        return read_starting_views()

    def find_value_lookup(self, network: NetworkModel | None) -> ValueLookup:
        return ValueLookup(network)

    def find_constraint_lookup(self, network: NetworkModel | None) -> ConstraintLookup:
        return ConstraintLookup(network)

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        component_type = data.get("component_type")
        if isinstance(component_type, ComponentType):
            component_type = component_type.name
            data = {**data, "component_type": component_type}
        if not isinstance(component_type, str):
            raise InvalidNetworkFileError(
                detail="`component_type` must be a string or ComponentType"
            )
        declared = self.find_component_type(component_type) or self.get_component_type(
            component_type
        )
        return _build_component_class(declared.name).model_validate(data)

    def is_precondition_met(self, precondition: MethodPrecondition, model: NetworkModel) -> bool:
        if precondition.name == FIXED_CAPACITIES.name:
            return is_every_capacity_fixed(model)
        if precondition.name == NO_CYCLIC_STORAGE.name:
            return not has_cyclic_storage(model)
        return super().is_precondition_met(precondition, model)

    def list_run_warnings(self, metadata: Mapping[str, MetadataValue]) -> tuple[RunWarning, ...]:
        return build_run_warnings(metadata)

    def list_network_problems(self, model: NetworkModel) -> list[Inconsistency]:
        return list_network_problems(model)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        if not isinstance(network, ReadModel):
            raise InvalidNetworkFileError(
                detail=f"a Calliope network is imported from a ReadModel, not {network!r}"
            )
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
