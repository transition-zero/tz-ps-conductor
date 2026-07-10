# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.2.4
# Registry hash: sha256:7b6b06d8bc228ae61fae81b952f3446b63c1ce4ffe09defed9657e058f2befb5
# Regenerate with `make models`; CI runs `make models-check`.

"""Generated component models and their discriminated union."""

from typing import Annotated, TypeAlias

from pydantic import Field

from tz_ps_composer.pypsa.models.bus import Bus
from tz_ps_composer.pypsa.models.carrier import Carrier
from tz_ps_composer.pypsa.models.generator import Generator
from tz_ps_composer.pypsa.models.global_constraint import GlobalConstraint
from tz_ps_composer.pypsa.models.line import Line
from tz_ps_composer.pypsa.models.line_type import LineType
from tz_ps_composer.pypsa.models.link import Link
from tz_ps_composer.pypsa.models.load import Load
from tz_ps_composer.pypsa.models.process import Process
from tz_ps_composer.pypsa.models.shape import Shape
from tz_ps_composer.pypsa.models.shunt_impedance import ShuntImpedance
from tz_ps_composer.pypsa.models.storage_unit import StorageUnit
from tz_ps_composer.pypsa.models.store import Store
from tz_ps_composer.pypsa.models.transformer import Transformer
from tz_ps_composer.pypsa.models.transformer_type import TransformerType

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
