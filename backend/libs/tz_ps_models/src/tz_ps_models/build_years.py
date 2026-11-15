from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass

from tz_ps_models.component import ComponentKey
from tz_ps_models.values import MetadataValue


@dataclass(frozen=True)
class CarriedAsset:
    """A fixed copy of the asset that ``source`` names, which holds ``values`` in place of the
    asset's own."""

    source: ComponentKey
    values: Mapping[str, MetadataValue]
