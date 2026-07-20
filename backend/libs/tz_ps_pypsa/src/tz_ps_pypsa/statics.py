from typing import Any

import numpy as np
import pandas as pd
from pydantic import ValidationError
from tz_ps_dw_models import ComponentModel, NetworkModel

from tz_ps_pypsa._constants import FRAMEWORK_NAME
from tz_ps_pypsa.models import create_component


def _get_name(pypsa_object: Any, label: str, attribute: str = "name") -> str:
    """Helper method to safely get a name from an object."""
    name = getattr(pypsa_object, attribute, None)
    if name is None or not isinstance(name, str):
        raise TypeError(f"The {label} must have a '{attribute}' property returning a string.")
    return name


def _get_dataframe(pypsa_object: Any, attribute: str, label: str) -> pd.DataFrame:
    """Helper method to safely get a dataframe from an object."""
    df_result = getattr(pypsa_object, attribute, None)
    if df_result is None or not isinstance(df_result, pd.DataFrame):
        raise TypeError(f"The {label} must have a '{attribute}' property returning a DataFrame.")
    return df_result


def _read_component_defaults(components: Any, component_type: str) -> dict[str, Any]:
    """Helper method to safely read the default values from a components table"""
    defaults_df = _get_dataframe(components, "defaults", component_type)
    if "status" in defaults_df.columns:
        defaults_df = defaults_df[defaults_df["status"] != "Output"]
    defaults = {
        t[0]: t[1] for t in defaults_df[["default"]].itertuples(index=True) if t[0] != "name"
    }
    return defaults


def _to_python_scalar(value: Any) -> Any:
    """Coerce numpy scalar types (e.g. np.float64, np.int64, np.bool_) to native
    Python scalars, since ComponentModel only accepts bool | int | float | str."""
    item = getattr(value, "item", None)
    python_scalar = item() if callable(item) else value

    if isinstance(python_scalar, float):
        if np.isnan(python_scalar):
            return "NaN"
        elif np.isinf(python_scalar):
            return "Infinity" if python_scalar > 0 else "-Infinity"

    return python_scalar


def _check_non_default(meta: Any, field: str, default: Any) -> bool:
    if not hasattr(meta, field):
        return False

    raw_meta_value = getattr(meta, field)

    # Treat NaN/NA defaults as "equal" when the actual value is also NaN/NA.
    # Checked on the raw values, before _to_python_scalar stringifies NaN --
    # otherwise pd.isna() would never see a real NaN/NA to detect.
    if pd.isna(default):
        return not pd.isna(raw_meta_value)

    meta_value = _to_python_scalar(raw_meta_value)
    default_value = _to_python_scalar(default)
    return bool(meta_value != default_value)


class PyPSAMethods:
    FRAMEWORK_NAME = FRAMEWORK_NAME

    @classmethod
    def import_pypsa_network(cls, pypsa_network: Any) -> NetworkModel:
        name = _get_name(pypsa_network, "PyPSA.Network")
        base_model = NetworkModel(
            name=name,
            framework=FRAMEWORK_NAME,
        )

        network_components = getattr(pypsa_network, "components", None)
        if network_components is None:
            raise TypeError("The PyPSANetwork must have a 'components' property.")

        for components in network_components:
            ## Check if empty
            is_empty = getattr(components, "empty", None)
            if is_empty is None or not isinstance(is_empty, bool):
                raise TypeError("The PyPSA.Components must have an 'empty' boolean property.")
            if is_empty:
                continue

            component_type = _get_name(components, "PyPSA.Components", "name")

            ## Black list reading these types.
            if component_type in ("LineType", "TransformerType", "SubNetwork"):
                continue

            ## Build Defaults
            defaults = _read_component_defaults(components, component_type)

            ## Iterate over the components and add to NetworkModel
            statics = _get_dataframe(components, "static", component_type)
            for component in statics.itertuples(index=True):
                component_name = component[0]
                metadata = {
                    k: _to_python_scalar(getattr(component, k))
                    for k, d in defaults.items()
                    if _check_non_default(component, k, d)
                }

                ## Build and validate a component
                try:
                    metadata["name"] = component_name
                    metadata["component_type"] = component_type
                    new_component = create_component(metadata)
                except ValidationError:
                    ## Fallback to generic if validation failed.
                    ## Assumes that is a valid PyPSA object, so just store it.
                    new_component = ComponentModel(**metadata)

                base_model.add_or_replace(new_component)

        return base_model
