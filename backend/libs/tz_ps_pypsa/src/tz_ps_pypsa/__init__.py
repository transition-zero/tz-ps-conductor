import logging
from collections.abc import Sequence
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
    MapDescription,
    NetworkModel,
    QuantityMatchCount,
    RunMethod,
    SolveOptions,
    StandardType,
)
from tz_ps_models.framework import Framework
from tz_ps_models.parameter import ParameterType

from tz_ps_pypsa._constants import (
    ENERGY_WEIGHTING_NAME,
    FRAMEWORK_NAME,
    SNAPSHOT_WEIGHTING_NAMES,
)
from tz_ps_pypsa.constraint_check import (
    list_constraint_problems,
    list_derived_problems,
    list_quantity_match_counts,
)
from tz_ps_pypsa.constraint_forms import NetworkLookup
from tz_ps_pypsa.constraints import build_constraint_vocabulary
from tz_ps_pypsa.map_description import PYPSA_MAP_DESCRIPTION
from tz_ps_pypsa.methods import PYPSA_METHODS
from tz_ps_pypsa.models import component_types, parse_component
from tz_ps_pypsa.parameters import list_parameter_types
from tz_ps_pypsa.solve_options import PYPSA_SOLVE_OPTIONS


class PyPSAFramework(Framework):
    @property
    def name(self) -> str:
        return FRAMEWORK_NAME

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return component_types

    @property
    def version(self) -> str:
        # Imported here, as import_network imports statics: the registry pulls in pandas.
        from tz_ps_pypsa.registry import read_registry_version

        return read_registry_version()

    @property
    def solve_options(self) -> SolveOptions:
        return PYPSA_SOLVE_OPTIONS

    @property
    def methods(self) -> tuple[RunMethod, ...]:
        return PYPSA_METHODS

    @property
    def map_description(self) -> MapDescription:
        return PYPSA_MAP_DESCRIPTION

    @property
    def snapshot_weighting_names(self) -> tuple[str, ...]:
        return SNAPSHOT_WEIGHTING_NAMES

    @property
    def energy_weighting_name(self) -> str | None:
        return ENERGY_WEIGHTING_NAME

    @property
    def supports_constraints(self) -> bool:
        return True

    @property
    def constraint_vocabulary(self) -> ConstraintVocabulary:
        return build_constraint_vocabulary()

    def check_constraints(
        self, network: NetworkModel, constraints: Sequence[CustomConstraint]
    ) -> list[ConstraintProblem]:
        return list_constraint_problems(network, constraints)

    def list_derived_value_problems(
        self, network: NetworkModel, derived_values: Sequence[DerivedValue]
    ) -> list[ConstraintProblem]:
        return list_derived_problems(network, derived_values)

    def find_value_lookup(self, network: NetworkModel) -> ValueLookup:
        return NetworkLookup(network)

    def count_constraint_matches(
        self, network: NetworkModel, constraints: Sequence[CustomConstraint]
    ) -> list[QuantityMatchCount]:
        return list_quantity_match_counts(network, constraints)

    def list_standard_types(self, component_type: str) -> tuple[StandardType, ...]:
        return _list_standard_types(self.get_component_type(component_type).name)

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        component_type = data.get("component_type")
        if isinstance(component_type, ComponentType):
            component_type = component_type.name
            data = {**data, "component_type": component_type}
        if not isinstance(component_type, str):
            raise ValueError("`component_type` must be a string or ComponentType")
        return parse_component(data)

    def list_parameter_types(self, component_type: str | ComponentType) -> list[ParameterType]:
        if isinstance(component_type, str):
            component_type = self.get_component_type(component_type)
        elif not self.has_component_type(component_type):
            raise ValueError(f"Invalid component type for {self.name} framework")
        return list_parameter_types(component_type)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        """Import a PyPSA Network into the canonical NetworkModel.

        Imports tz_ps_pypsa.statics (and therefore pandas) lazily, so importing
        tz_ps_pypsa itself stays cheap for callers that only need model/registry
        registration.
        """
        from tz_ps_pypsa.statics import import_pypsa_network

        return import_pypsa_network(network, name=name)


# Cached: every caller shares each StandardType's values dict, so none may mutate it.
@cache
def _list_standard_types(component_type: str) -> tuple[StandardType, ...]:
    from tz_ps_pypsa.registry import build_standard_type_table

    table = build_standard_type_table(component_type).to_dict(orient="index")
    rows = {
        str(name): {str(key): value for key, value in row.items()} for name, row in table.items()
    }
    return tuple(StandardType(name=name, values=rows[name]) for name in sorted(rows))


Framework.register(PyPSAFramework())

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = ["FRAMEWORK_NAME"]
