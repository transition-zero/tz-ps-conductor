import inspect
from typing import Any

from tz_ps_dw_models import ComponentModel, ComponentType, NetworkModel
from tz_ps_dw_models.framework import Framework

import tz_ps_pypsa.models
from tz_ps_pypsa._constants import FRAMEWORK_NAME
from tz_ps_pypsa.models import create_component


class PyPSAFramework(Framework):
    @property
    def name(self) -> str:
        return FRAMEWORK_NAME

    @property
    def component_types(self) -> list[ComponentType]:
        """Gets a list of component types supported by this framework."""
        return [
            ComponentType(name=name, framework_name=FRAMEWORK_NAME)
            for name, clazz in inspect.getmembers(tz_ps_pypsa.models, inspect.isclass)
            if name not in ["Annotated", "Any", "ComponentModel", "TypeAdapter"]
        ]

    def make_component(self, data: dict[str, Any]) -> ComponentModel:
        component_type = data.get("component_type")
        if isinstance(component_type, ComponentType):
            component_type = component_type.name
            data = {**data, "component_type": component_type}
        if not isinstance(component_type, str):
            raise ValueError("`component_type` must be a string or ComponentType")
        return create_component(data)

    def import_network(self, network: Any) -> NetworkModel:
        """Import a PyPSA Network into the canonical NetworkModel.

        Imports tz_ps_pypsa.statics (and therefore pandas) lazily, so importing
        tz_ps_pypsa itself stays cheap for callers that only need model/registry
        registration.
        """
        from tz_ps_pypsa.statics import PyPSAMethods

        return PyPSAMethods.import_pypsa_network(network)


Framework.register(PyPSAFramework())

__all__ = ["FRAMEWORK_NAME"]
