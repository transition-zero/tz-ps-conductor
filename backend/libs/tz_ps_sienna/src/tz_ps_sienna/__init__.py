import logging
from functools import cache
from typing import Any

from tz_ps_models import CarriedItem, ComponentModel, ComponentType, NetworkModel, SolveOptions
from tz_ps_models.errors import Inconsistency
from tz_ps_models.framework import Framework

from tz_ps_sienna._constants import FRAMEWORK_NAME
from tz_ps_sienna.carried_references import list_carried_items
from tz_ps_sienna.component_classes import SiennaComponent, build_component_class
from tz_ps_sienna.component_types import build_component_types
from tz_ps_sienna.ids import build_with_new_id
from tz_ps_sienna.import_network import import_read_system
from tz_ps_sienna.preflight import list_solve_problems
from tz_ps_sienna.read_system import ReadSystem
from tz_ps_sienna.registry import load_registry, read_registry_version
from tz_ps_sienna.rules import list_network_problems
from tz_ps_sienna.solve_options import SIENNA_SOLVE_OPTIONS


class SiennaFramework(Framework):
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
        return SIENNA_SOLVE_OPTIONS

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

    def list_network_problems(self, model: NetworkModel) -> list[Inconsistency]:
        return list_network_problems(model)

    def build_added_component(
        self, model: NetworkModel, component: ComponentModel
    ) -> ComponentModel:
        return build_with_new_id(model, component)

    def list_carried(self, model: NetworkModel) -> tuple[CarriedItem, ...]:
        return list_carried_items(model)

    def list_solve_problems(self, model: NetworkModel) -> list[str]:
        return list_solve_problems(model)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        if not isinstance(network, ReadSystem):
            raise TypeError(f"a Sienna network is imported from a ReadSystem, not {network!r}")
        return import_read_system(network, self, name=name)


# Cached: the registry is fixed for the process, and building a class compiles its schema.
@cache
def _build_component_types() -> tuple[ComponentType, ...]:
    return build_component_types(load_registry())


@cache
def _build_component_class(type_name: str) -> type[SiennaComponent]:
    declared = next(t for t in _build_component_types() if t.name == type_name)
    return build_component_class(declared, load_registry())


Framework.register(SiennaFramework())

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = ["FRAMEWORK_NAME", "ReadSystem", "SiennaComponent", "SiennaFramework"]
