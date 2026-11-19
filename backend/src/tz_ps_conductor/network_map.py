from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from tz_ps_models import MapDescription, MapLayer, NetworkDocument, SeriesIdentity, VersionId
from tz_ps_models.values import is_series_value

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings

Columns = dict[str, list[Any]]


@dataclass(frozen=True)
class NetworkMap:
    version_id: VersionId
    sections: dict[str, Columns]
    """Keyed by url token, each column a list with one entry per component, in name
    order."""


def build_network_map(
    description: MapDescription,
    spellings: ComponentTypeSpellings,
    document: NetworkDocument,
    means: Mapping[SeriesIdentity, float | None],
) -> NetworkMap:
    """``means`` answers each series the document holds, and the series stands in for its
    attribute's value."""
    held = {series.identity for series in document.series}
    components_by_type: dict[str, list[Mapping[str, Any]]] = {}
    for component in document.document["components"]:
        declared = spellings.find_declared_type(component["component_type"])
        if declared is not None:
            components_by_type.setdefault(declared.name, []).append(component)
    sections = {}
    for layer in description.layers:
        declared = spellings.get_declared_type(layer.component_type)
        components = components_by_type.get(declared.name, [])
        sections[declared.url_token] = {
            "name": [component["name"] for component in components],
            **{
                attribute: [
                    _read_value(component, attribute, held, means) for component in components
                ]
                for attribute in layer.attributes
            },
            **{
                port: [component.get(port) or None for component in components]
                for port in _list_used_ports(layer, components)
            },
        }
    return NetworkMap(document.record.version.version_id, sections)


def _list_used_ports(layer: MapLayer, components: list[Mapping[str, Any]]) -> list[str]:
    """Each port beyond those ``layer`` names that a component connects, by port number."""
    used = {
        field
        for component in components
        for field, value in component.items()
        if field not in layer.attributes
        and value
        and any(field.startswith(family) for family in layer.port_families)
    }
    return sorted(used, key=lambda port: (len(port), port))


def _read_value(
    component: Mapping[str, Any],
    attribute: str,
    held: set[SeriesIdentity],
    means: Mapping[SeriesIdentity, float | None],
) -> Any:
    identity = SeriesIdentity(component["component_type"], component["name"], attribute)
    if identity in held:
        return means.get(identity)
    value = component.get(attribute)
    return None if is_series_value(value) else value
