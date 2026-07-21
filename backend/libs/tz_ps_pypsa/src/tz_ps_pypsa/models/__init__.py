# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.2.4
# Registry hash: sha256:7b6b06d8bc228ae61fae81b952f3446b63c1ce4ffe09defed9657e058f2befb5
# Regenerate with `make models`; CI runs `make models-check`.

"""Generated component models and their discriminated union."""

from __future__ import annotations

from typing import Annotated, Any, TypeAlias

from pydantic import Field, TypeAdapter
from tz_ps_dw_models import ComponentModel, ComponentType

from tz_ps_pypsa._constants import FRAMEWORK_NAME
from tz_ps_pypsa.models.bus import Bus
from tz_ps_pypsa.models.carrier import Carrier
from tz_ps_pypsa.models.generator import Generator
from tz_ps_pypsa.models.global_constraint import GlobalConstraint
from tz_ps_pypsa.models.line import Line
from tz_ps_pypsa.models.line_type import LineType
from tz_ps_pypsa.models.link import Link
from tz_ps_pypsa.models.load import Load
from tz_ps_pypsa.models.process import Process
from tz_ps_pypsa.models.shape import Shape
from tz_ps_pypsa.models.shunt_impedance import ShuntImpedance
from tz_ps_pypsa.models.storage_unit import StorageUnit
from tz_ps_pypsa.models.store import Store
from tz_ps_pypsa.models.transformer import Transformer
from tz_ps_pypsa.models.transformer_type import TransformerType

Component: TypeAlias = Annotated[
    Bus
    | Carrier
    | Generator
    | GlobalConstraint
    | Line
    | LineType
    | Link
    | Load
    | Process
    | Shape
    | ShuntImpedance
    | StorageUnit
    | Store
    | Transformer
    | TransformerType,
    Field(discriminator="component_type"),
]
"""Any component write model, discriminated on `component_type`."""

_COMPONENT_ADAPTER: TypeAdapter[Component] = TypeAdapter(Component)


def create_component(metadata: dict[str, Any]) -> ComponentModel:
    """Factory method to make a typed PyPSA Component."""
    return _COMPONENT_ADAPTER.validate_python(metadata)


component_types = (
    ComponentType(
        name="Bus",
        framework_name=FRAMEWORK_NAME,
        list_name="buses",
        description="Fundamental node where all components attach.",  # noqa: E501
    ),
    ComponentType(
        name="Carrier",
        framework_name=FRAMEWORK_NAME,
        list_name="carriers",
        description='Energy carriers of buses (e.g. "AC" for alternating current, "DC" for direct current, "hydrogen", or "heat") or technologies of other components (e.g. "wind", "gas turbine", "electrolyser", or "heat pump")',  # noqa: E501
    ),
    ComponentType(
        name="Generator",
        framework_name=FRAMEWORK_NAME,
        list_name="generators",
        description="Power generator for the bus carrier it attaches to.",  # noqa: E501
    ),
    ComponentType(
        name="GlobalConstraint",
        framework_name=FRAMEWORK_NAME,
        list_name="global_constraints",
        description="Constraints in the optimisation problem that apply to multiple components at once.",  # noqa: E501
    ),
    ComponentType(
        name="Line",
        framework_name=FRAMEWORK_NAME,
        list_name="lines",
        description="Lines include distribution and transmission lines, overhead lines and cables.",  # noqa: E501
    ),
    ComponentType(
        name="LineType",
        framework_name=FRAMEWORK_NAME,
        list_name="line_types",
        description="Standard line types with per length values for impedances.",  # noqa: E501
    ),
    ComponentType(
        name="Link",
        framework_name=FRAMEWORK_NAME,
        list_name="links",
        description="Links are used for controllable directed flows between two or more buses with arbitrary energy carriers (e.g. HVDC links, converters, conversions between carriers).",  # noqa: E501
    ),
    ComponentType(
        name="Load",
        framework_name=FRAMEWORK_NAME,
        list_name="loads",
        description="Loads represent a demand at the bus they are connected to (e.g. PQ power consumer).",  # noqa: E501
    ),
    ComponentType(
        name="Process",
        framework_name=FRAMEWORK_NAME,
        list_name="processes",
        description="Processes are used for controllable conversion processes involving two or more buses with arbitrary energy carriers (e.g. conversions between carriers).",  # noqa: E501
    ),
    ComponentType(
        name="Shape",
        framework_name=FRAMEWORK_NAME,
        list_name="shapes",
        description="Geographical shapes of network components.",  # noqa: E501
    ),
    ComponentType(
        name="ShuntImpedance",
        framework_name=FRAMEWORK_NAME,
        list_name="shunt_impedances",
        description="Shunt with voltage-dependent admittance.",  # noqa: E501
    ),
    ComponentType(
        name="StorageUnit",
        framework_name=FRAMEWORK_NAME,
        list_name="storage_units",
        description="Storage units enable inter-temporal energy shifting with fixed nominal-energy-to-nominal-power ratio.",  # noqa: E501
    ),
    ComponentType(
        name="Store",
        framework_name=FRAMEWORK_NAME,
        list_name="stores",
        description="Stores provide fundamental inter-temporal storage functionality not limited in charging or discharging power.",  # noqa: E501
    ),
    ComponentType(
        name="Transformer",
        framework_name=FRAMEWORK_NAME,
        list_name="transformers",
        description="2-winding transformer.",  # noqa: E501
    ),
    ComponentType(
        name="TransformerType",
        framework_name=FRAMEWORK_NAME,
        list_name="transformer_types",
        description="Standard 2-winding transformer types.",  # noqa: E501
    ),
)

__all__ = [
    "Bus",
    "Carrier",
    "Generator",
    "GlobalConstraint",
    "Line",
    "LineType",
    "Link",
    "Load",
    "Process",
    "Shape",
    "ShuntImpedance",
    "StorageUnit",
    "Store",
    "Transformer",
    "TransformerType",
    "Component",
]
