from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from tz_ps_models import (
    ComponentKey,
    Framework,
    MapDescription,
    NetworkDocument,
    SeriesIdentity,
    TypeColumns,
    ValueKind,
    VersionId,
)
from tz_ps_models.values import is_series_value

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.errors import MapNotSupportedError

Columns = dict[str, list[Any] | dict[str, list[Any]]]


@dataclass(frozen=True)
class NetworkMap:
    version_id: VersionId
    sections: dict[str, Columns]
    """Keyed by url token, each column a list with one entry per component, in name
    order. A type with port families also holds ``ports``, a column per port it uses."""


def get_map_description(name: str, framework_name: str) -> MapDescription:
    """Raises MapNotSupportedError when the framework describes no map."""
    description = Framework.get(framework_name).map_description
    if description is None:
        raise MapNotSupportedError(name, framework_name)
    return description


def build_network_map(
    description: MapDescription,
    spellings: ComponentTypeSpellings,
    document: NetworkDocument,
    means: Mapping[SeriesIdentity, float | None],
) -> NetworkMap:
    """``means`` answers each series the document holds. A series, or a constant parameter,
    stands in for its attribute's value. Where two stored spellings of a type hold one name,
    the declared spelling wins, as in the series read."""
    held: dict[SeriesIdentity, Any] = {
        series.identity: means.get(series.identity) for series in document.series
    }
    for parameter in document.document.get("parameters", []):
        if parameter.get("value_kind") == ValueKind.CONSTANT.value:
            identity = SeriesIdentity(
                parameter["component_type"], parameter["component_name"], parameter["attribute"]
            )
            held[identity] = parameter["values"][0]
    components_by_type: dict[str, dict[str, Mapping[str, Any]]] = {}
    for component in document.document["components"]:
        declared = spellings.find_declared_type(component["component_type"])
        if declared is None:
            continue
        by_name = components_by_type.setdefault(declared.name, {})
        kept = by_name.get(component["name"])
        if kept is None or _build_spelling_order(component, declared.name) < _build_spelling_order(
            kept, declared.name
        ):
            by_name[component["name"]] = component
    sections: dict[str, Columns] = {}
    for layer in description.layers:
        declared = spellings.get_declared_type(layer.component_type)
        components = list(components_by_type.get(declared.name, {}).values())
        sections[declared.url_token] = {
            "name": [component["name"] for component in components],
            **{
                attribute: [_read_value(component, attribute, held) for component in components]
                for attribute in sorted(layer.attributes)
            },
            **(
                {
                    "ports": {
                        port: [component.get(port) or None for component in components]
                        for port in _list_used_ports(layer, components)
                    }
                }
                if layer.port_families
                else {}
            ),
        }
    return NetworkMap(document.record.version.version_id, sections)


def _build_spelling_order(component: Mapping[str, Any], declared_name: str) -> tuple[bool, str]:
    stored = component["component_type"]
    return (stored != declared_name, stored)


def _list_used_ports(layer: TypeColumns, components: list[Mapping[str, Any]]) -> list[str]:
    """Each port a component connects, by port number. The warehouse read kept no field but
    ``layer``'s attributes and ports."""
    used = {
        field
        for component in components
        for field, value in component.items()
        if field not in layer.attributes and field not in ComponentKey._fields and value
    }
    return sorted(used, key=lambda port: (len(port), port))


def _read_value(
    component: Mapping[str, Any], attribute: str, held: Mapping[SeriesIdentity, Any]
) -> Any:
    identity = SeriesIdentity(component["component_type"], component["name"], attribute)
    if identity in held:
        return held[identity]
    value = component.get(attribute)
    return None if is_series_value(value) else value
