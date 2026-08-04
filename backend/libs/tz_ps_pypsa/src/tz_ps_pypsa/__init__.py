from typing import Any

from tz_ps_models import ComponentModel, ComponentType, NetworkModel
from tz_ps_models.framework import Framework
from tz_ps_models.parameter import ParameterType

from tz_ps_pypsa._constants import FRAMEWORK_NAME
from tz_ps_pypsa.models import component_types, create_component
from tz_ps_pypsa.network import PyPSANetwork
from tz_ps_pypsa.parameters import parameters_for_component_type


class PyPSAFramework(Framework):
    @property
    def name(self) -> str:
        return FRAMEWORK_NAME

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        """Gets a list of component types supported by this framework."""
        return component_types

    def make_component(self, data: dict[str, Any]) -> ComponentModel:
        component_type = data.get("component_type")
        if isinstance(component_type, ComponentType):
            component_type = component_type.name
            data = {**data, "component_type": component_type}
        if not isinstance(component_type, str):
            raise ValueError("`component_type` must be a string or ComponentType")
        return create_component(data)

    def parameters_by_type(self, component_type: str | ComponentType) -> list[ParameterType]:
        if isinstance(component_type, str):
            component_type = self.require_component_type(component_type)
        elif not self.owns_component_type(component_type):
            raise ValueError(f"Invalid component type for {self.name} framework")
        return parameters_for_component_type(component_type)

    def import_network(self, network: Any) -> NetworkModel:
        """Import a PyPSA Network into the canonical NetworkModel.

        Imports tz_ps_pypsa.statics (and therefore pandas) lazily, so importing
        tz_ps_pypsa itself stays cheap for callers that only need model/registry
        registration.
        """
        from tz_ps_pypsa.statics import PyPSAMethods

        return PyPSAMethods.import_pypsa_network(network)


Framework.register(PyPSAFramework())

__all__ = ["FRAMEWORK_NAME", "PyPSANetwork"]
