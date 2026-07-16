# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.2.4
# Registry hash: sha256:7b6b06d8bc228ae61fae81b952f3446b63c1ce4ffe09defed9657e058f2befb5
# Regenerate with `make models`; CI runs `make models-check`.

"""Generated component models and their discriminated union."""

from __future__ import annotations

from typing import Annotated, Any, TypeAlias

from pydantic import Field, TypeAdapter
from tz_ps_dw_models import ComponentModel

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
    """Factory method to make a typed PyPSA Component,"""
    return _COMPONENT_ADAPTER.validate_python(metadata)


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
