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
from tz_ps_osemosys.validity import (
    MODELLED_SETS,
    SET_ALIASES,
    YEAR_SET,
    component_type_for_set,
)

# A framework's list_name is the plural used to group components. OSeMOSYS's
# entity names do not all pluralise by adding "s" - "technologys" - so the
# irregular ones are named rather than derived.
_LIST_NAMES = {
    "commodity": "commodities",
    "mode_of_operation": "modes_of_operation",
    "storage": "storage",
    "technology": "technologies",
}


def _declared_types() -> dict[str, dict[str, Any]]:
    """Every component type, and the parameters each one owns.

    Two things become components: the registry's entities, which own parameters,
    and the members of every other set, which own none. A set member appears in
    the data only as a coordinate value, but the importer stores it as a
    component - so a type missing here is one the importer can build and the
    composer API then refuses to accept.
    """
    entities: dict[str, dict[str, Any]] = dict(load_registry()["entities"])
    for set_name in MODELLED_SETS:
        if set_name == YEAR_SET or set_name in SET_ALIASES:
            continue
        entities.setdefault(component_type_for_set(set_name), {})
    return entities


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
        for component_type, parameters in sorted(_declared_types().items())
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
