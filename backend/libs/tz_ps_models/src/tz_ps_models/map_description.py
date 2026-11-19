from __future__ import annotations

from pydantic import BaseModel, ConfigDict

from tz_ps_models.component_selection import ColumnSelection, TypeColumns


class MapLayer(BaseModel):
    """Each of ``port_families`` names a port family of the type, whose members are the
    family's name and a port number, as Link's ``bus`` family grows ``bus2``."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    component_type: str
    attributes: tuple[str, ...]
    port_families: tuple[str, ...] = ()


class MapCoordinates(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    component_type: str
    longitude: str
    latitude: str


class MapDescription(BaseModel):
    """The map answers its types in the order of ``layers``."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    layers: tuple[MapLayer, ...]
    coordinates: MapCoordinates

    def build_column_selection(self) -> ColumnSelection:
        return ColumnSelection(
            tuple(
                TypeColumns(
                    layer.component_type,
                    frozenset(layer.attributes),
                    frozenset(layer.port_families),
                )
                for layer in self.layers
            )
        )
