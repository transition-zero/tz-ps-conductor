import logging
from collections.abc import Mapping
from functools import cache
from typing import Any

from tz_ps_models import (
    BuiltIn,
    CarriedAsset,
    ComponentKey,
    ComponentModel,
    ComponentType,
    ConstraintVocabulary,
    Figure,
    FrameworkGuide,
    GroupLook,
    Measure,
    MethodWarning,
    NetworkMap,
    NetworkModel,
    RunMethod,
    RunWarning,
    SolveOptions,
    StandardType,
    ViewPreset,
)
from tz_ps_models.framework import Framework
from tz_ps_models.parameter import ParameterType
from tz_ps_models.starting_views import StartingViews
from tz_ps_models.values import MetadataValue

from tz_ps_pypsa._constants import (
    ENERGY_WEIGHTING_NAME,
    FRAMEWORK_NAME,
    MONEY_WEIGHTING_NAME,
    SNAPSHOT_WEIGHTING_NAMES,
)
from tz_ps_pypsa.build_years import build_carried_assets, list_retired_assets
from tz_ps_pypsa.constraints import build_constraint_vocabulary
from tz_ps_pypsa.figures import FIGURES
from tz_ps_pypsa.guide import build_pypsa_guide
from tz_ps_pypsa.measures import BUILT_INS, MEASURES, MONEY_UNIT
from tz_ps_pypsa.method_warnings import list_method_warnings
from tz_ps_pypsa.methods import PYPSA_METHODS
from tz_ps_pypsa.models import component_types, parse_component
from tz_ps_pypsa.network_lookup import NetworkLookup
from tz_ps_pypsa.network_map import NETWORK_MAP
from tz_ps_pypsa.parameters import list_parameter_types
from tz_ps_pypsa.presets import VIEW_PRESETS
from tz_ps_pypsa.run_warnings import build_run_warnings
from tz_ps_pypsa.solve_options import PYPSA_SOLVE_OPTIONS
from tz_ps_pypsa.starting_views import read_starting_views

_EXTENDABLE_SWITCHES = ("p_nom_extendable", "s_nom_extendable", "e_nom_extendable")


def _is_switched_on(component: ComponentModel, switch: str) -> bool:
    # set_parameter keeps a constant in the parameter slot and empties the field beside it.
    parameter = component.find_parameter(switch)
    if parameter is None:
        return getattr(component, switch, None) is True
    return bool(parameter.values[0])


_CONSTRAINT_EXAMPLES = (
    "sum(Generator.p_nom) <= 2000",
    'sum(Generator[carrier="wind"].p_nom) >= 500',
    'sum(Generator[carrier in ("gas", "coal")].p) <= 1e6',
    'sum(Generator[bus="DE"].p, over=day) <= 24000',
    'sum(Line["DE-FR", "FR-DE"].p0, over=rolling(24)) <= 5000',
    'sum(Generator[carrier="solar"].p_nom) - 2 * sum(Generator[carrier="wind"].p_nom) >= 0',
)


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
    def view_presets(self) -> tuple[ViewPreset, ...]:
        return VIEW_PRESETS

    @property
    def starting_views(self) -> StartingViews:
        return read_starting_views()

    @property
    def group_looks(self) -> Mapping[str, GroupLook]:
        return {"carrier": GroupLook("Carrier", "color", "nice_name")}

    @property
    def network_map(self) -> NetworkMap:
        return NETWORK_MAP

    @property
    def guide(self) -> FrameworkGuide:
        return build_pypsa_guide(self.version)

    @property
    def snapshot_weighting_names(self) -> tuple[str, ...]:
        return SNAPSHOT_WEIGHTING_NAMES

    def list_method_warnings(self, method: RunMethod, model: NetworkModel) -> list[MethodWarning]:
        return list_method_warnings(method, model)

    def list_run_warnings(self, metadata: Mapping[str, MetadataValue]) -> tuple[RunWarning, ...]:
        return build_run_warnings(metadata)

    @property
    def energy_weighting_name(self) -> str | None:
        return ENERGY_WEIGHTING_NAME

    @property
    def money_weighting_name(self) -> str | None:
        return MONEY_WEIGHTING_NAME

    @property
    def is_zero_money_weighting_refused(self) -> bool:
        """PyPSA divides each bus price by this weighting, so a solve cannot price a
        snapshot it is 0 at."""
        return True

    @property
    def part_year_cost_attribute(self) -> str | None:
        return "overnight_cost"

    @property
    def unscaled_cost_attribute(self) -> str | None:
        return "capital_cost"

    @property
    def supports_chart_filters(self) -> bool:
        return True

    def is_extendable(self, component: ComponentModel) -> bool:
        if getattr(component, "active", None) is False:
            return False
        return any(_is_switched_on(component, switch) for switch in _EXTENDABLE_SWITCHES)

    @property
    def has_curve_start_rule(self) -> bool:
        return True

    @property
    def location_key(self) -> str:
        return "bus"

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
    def measures(self) -> tuple[Measure, ...]:
        return MEASURES

    @property
    def built_ins(self) -> tuple[BuiltIn, ...]:
        return BUILT_INS

    @property
    def figures(self) -> tuple[Figure, ...]:
        return FIGURES

    @property
    def money_unit(self) -> str:
        return MONEY_UNIT

    def find_value_lookup(self, network: NetworkModel | None) -> NetworkLookup:
        return NetworkLookup(network)

    def find_constraint_lookup(self, network: NetworkModel | None) -> NetworkLookup:
        return NetworkLookup(network)

    @property
    def supports_build_years(self) -> bool:
        return True

    def list_retired_assets(self, network: NetworkModel, year: int) -> list[ComponentKey]:
        return list_retired_assets(network, year)

    def build_carried_assets(self, solved: NetworkModel, year: int) -> list[CarriedAsset]:
        return build_carried_assets(solved, year)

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
