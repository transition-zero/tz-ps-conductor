from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from tz_ps_models import (
    Framework,
    MapDescription,
    MapLayer,
    NetworkDocument,
    SeriesIdentity,
    ValueKind,
    VersionId,
)
from tz_ps_models.values import is_series_value

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.errors import MapNotSupportedError

Columns = dict[str, list[Any]]


@dataclass(frozen=True)
class NetworkMap:
    version_id: VersionId
    sections: dict[str, Columns]
    """Keyed by url token, each column a list with one entry per component, in name
    order."""


def get_map_description(name: str, framework_name: str) -> MapDescription:
    """Raises MapNotSupportedError when this deployment registers no such framework, or
    the framework describes no map."""
    if not Framework.is_registered(framework_name):
        raise MapNotSupportedError(name, framework_name, is_installed=False)
    description = Framework.get(framework_name).map_description
    if description is None:
        raise MapNotSupportedError(name, framework_name, is_installed=True)
    return description


def build_network_map(
    description: MapDescription,
    spellings: ComponentTypeSpellings,
    document: NetworkDocument,
    means: Mapping[SeriesIdentity, float | None],
) -> NetworkMap:
    """``means`` answers each series the document holds. A series, or a constant parameter,
    stands in for its attribute's value."""
    held: dict[SeriesIdentity, Any] = {
        series.identity: means.get(series.identity) for series in document.series
    }
    for parameter in document.document.get("parameters", []):
        if parameter.get("value_kind") == ValueKind.CONSTANT.value:
            identity = SeriesIdentity(
                parameter["component_type"], parameter["component_name"], parameter["attribute"]
            )
            held[identity] = parameter["values"][0]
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
                attribute: [_read_value(component, attribute, held) for component in components]
                for attribute in layer.attributes
            },
            **{
                port: [component.get(port) or None for component in components]
                for port in _list_used_ports(layer, components)
            },
        }
    return NetworkMap(document.record.version.version_id, sections)


def _list_used_ports(layer: MapLayer, components: list[Mapping[str, Any]]) -> list[str]:
    """Each port a component connects, by port number. The warehouse read kept no field but
    ``layer``'s attributes and ports."""
    used = {
        field
        for component in components
        for field, value in component.items()
        if field not in layer.attributes and field not in _KEY_FIELDS and value
    }
    return sorted(used, key=lambda port: (len(port), port))


_KEY_FIELDS = ("name", "component_type")


def _read_value(
    component: Mapping[str, Any], attribute: str, held: Mapping[SeriesIdentity, Any]
) -> Any:
    identity = SeriesIdentity(component["component_type"], component["name"], attribute)
    if identity in held:
        return held[identity]
    value = component.get(attribute)
    return None if is_series_value(value) else value
