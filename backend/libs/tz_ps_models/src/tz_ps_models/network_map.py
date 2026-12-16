from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class MapLayer:
    """One component type a map reads: each of ``attributes`` as a column, and each member
    of each of ``port_families``, which the type declares, as a column of its own."""

    component_type: str
    attributes: tuple[str, ...]
    port_families: tuple[str, ...] = ()


@dataclass(frozen=True)
class NetworkMap:
    """What a map of a network reads. A component of ``placed_type`` sits at its
    ``longitude_attribute`` and ``latitude_attribute``, in degrees, and every other
    component is drawn where the ones it names sit. ``placed_type`` is the type of one of
    ``layers``, and both attributes are among that layer's. ``is_origin_unset`` true is a
    framework that writes (0, 0) for a place nobody set."""

    layers: tuple[MapLayer, ...]
    placed_type: str
    longitude_attribute: str
    latitude_attribute: str
    is_origin_unset: bool = False

    def is_placed(self, longitude: float | None, latitude: float | None) -> bool:
        """A missing coordinate reads as 0, as ``isPlausible`` in the frontend's
        ``features/map/network.ts`` reads it, so the two name the same components."""
        east = longitude or 0.0
        north = latitude or 0.0
        if self.is_origin_unset and east == 0 and north == 0:
            return False
        return -180 <= east <= 180 and -90 <= north <= 90
