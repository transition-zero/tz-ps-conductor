"""The OSeMOSYS Framework implementation.

Its component types are built from the registry rather than from generated
classes: OSeMOSYS spreads eighty-odd mostly multi-dimensional parameters over
eight component types, so a generated ``Technology`` would carry a
dimension-suffixed field name per parameter - names that read nothing like the
data - or would wrap the coordinates mechanism that has to exist anyway.

Reached the way PyPSA's is - by ``Framework.get(framework_name)`` after
registration - so nothing above this package names it.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Any

from tz_ps_models.component import ComponentModel, ComponentType
from tz_ps_models.framework import Framework
from tz_ps_models.network import NetworkModel
from tz_ps_models.parameter import ParameterType, ValueType

from tz_ps_osemosys import FRAMEWORK_NAME
from tz_ps_osemosys.capabilities import varies_over_time
from tz_ps_osemosys.registry import default_for_param, load_registry

# A framework's list_name is the plural used to group components. OSeMOSYS's
# entity names do not all pluralise by adding "s" - "technologys" - so the
# irregular ones are named rather than derived.
_LIST_NAMES = {
    "commodity": "commodities",
    "storage": "storage",
    "technology": "technologies",
}


@lru_cache(maxsize=1)
def _component_types() -> tuple[ComponentType, ...]:
    return tuple(
        ComponentType(
            name=component_type,
            framework_name=FRAMEWORK_NAME,
            list_name=_LIST_NAMES.get(component_type, f"{component_type}s"),
            parameter_types=tuple(
                ParameterType(
                    name=parameter,
                    framework_name=FRAMEWORK_NAME,
                    value_type=ValueType.FLOAT,
                    display_name=parameter,
                    is_output_field=False,
                    supports_series=varies_over_time(parameter),
                    default=default_for_param(parameter),
                )
                for parameter in sorted(parameters)
            ),
        )
        for component_type, parameters in sorted(load_registry()["entities"].items())
    )


class OsemosysFramework(Framework):
    @property
    def name(self) -> str:
        return FRAMEWORK_NAME

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return _component_types()

    def make_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any) -> NetworkModel:
        # Reading a real OSeMOSYS model is the importer's job, and it takes a
        # file path plus a configuration rather than an in-memory object.
        raise NotImplementedError("use tz_ps_osemosys.io to read an OSeMOSYS model")
