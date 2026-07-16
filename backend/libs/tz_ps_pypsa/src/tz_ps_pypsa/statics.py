from typing import Any

import pandas as pd
from tz_ps_dw_models import ComponentModel, NetworkModel


def _get_name(object: Any, label: str) -> str:
    """Helper method to safely get a name from an object"""
    name = getattr(object, "name", None)
    if name is None or type(name) is not str:
        raise TypeError(f"The {label} must have a 'name' property returning a string.")
    return name


def _read_component_defaults(components: Any) -> dict[str, Any]:
    """Helper method to safely read the default values from a components table"""
    defaults_df = getattr(components, "defaults", None)
    if defaults_df is None or type(defaults_df) is not pd.DataFrame:
        raise TypeError(
            "The PyPSA.Components must have a 'defaults' property returning a DataFrame."
        )

    defaults = {
        t[0]: t[1]
        for t in components.defaults[["default"]].itertuples(index=True)
        if t[0] != "name"
    }
    return defaults


class PyPSAMethods:
    """Global name used for PyPSA in TZ PS Composer"""

    FRAMEWORK_NAME = "PyPSA"

    @classmethod
    def import_pypsa_network(cls, pypsa_network: Any) -> NetworkModel:
        name = _get_name(pypsa_network, "PyPSA.Network")
        base_model = NetworkModel(
            name=name,
            framework=PyPSAMethods.FRAMEWORK_NAME,
        )

        network_components = getattr(pypsa_network, "network_components", None)
        if network_components is None:
            raise TypeError("The PyPSANetwork must have a 'components' property.")

        for components in network_components:
            component_type = _get_name(components, "PyPSA.Components")
            if component_type in ("LineType", "TransformerType"):
                continue

            ## Build Defaults
            defaults = _read_component_defaults(components)

            ## Iterate over the components and add to NetworkModel
            for component in components.static.itertuples(index=True):
                component_name = component[0]
                metadata = {
                    k: getattr(component, k)
                    for k, d in defaults.items()
                    if getattr(component, k, d) != d
                }

                new_component = ComponentModel(
                    name=component_name, component_type=component_type, **metadata
                )

                base_model.add_or_replace(new_component)

        return base_model
