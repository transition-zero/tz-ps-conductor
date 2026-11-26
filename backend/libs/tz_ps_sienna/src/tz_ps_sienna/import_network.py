"""A Sienna system document into a network: the modelled types become components, and the
rest is carried data."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final

from tz_ps_models import ComponentModel, NetworkModel
from tz_ps_models.framework import Framework

from tz_ps_sienna._constants import FRAMEWORK_NAME
from tz_ps_sienna.attribute_forms import build_attribute_values
from tz_ps_sienna.carried import CARRIED_H5, CARRIED_JSON, build_carried, encode_carried
from tz_ps_sienna.component_types import SIENNA_ID, URL_TOKENS
from tz_ps_sienna.ids import COUNTER, iterate_document_ids
from tz_ps_sienna.read_system import ReadSystem
from tz_ps_sienna.registry import load_registry

_Names = Mapping[int, tuple[str, str]]


def import_read_system(read: ReadSystem, framework: Framework, *, name: str | None) -> NetworkModel:
    document = read.document
    modelled = [
        (component_type, record)
        for component_type, records in document.get("components", {}).items()
        if component_type in URL_TOKENS
        for record in records
    ]
    names = {
        record[SIENNA_ID]: (component_type, _build_name(component_type, record))
        for component_type, record in modelled
    }
    model = NetworkModel(
        name=name or document.get("name") or "sienna", framework_name=FRAMEWORK_NAME
    )
    model.set_components(
        [_build(framework, component_type, record, names) for component_type, record in modelled]
    )
    model.id_counters = {COUNTER: max(iterate_document_ids(document), default=0)}
    carried_series = {CARRIED_H5: read.carried_series} if read.carried_series else {}
    model.attachments = {CARRIED_JSON: encode_carried(build_carried(document)), **carried_series}
    return model


_DANGLING_REFERENCE: Final = "id-{}"

# Types schema 0.2.0 gives no name, named from the Sienna id, which no other item holds.
_NAMES_BY_ID: Final = {"Arc": "arc-{}", "TransformerCircuit": "transformer-circuit-{}"}


def _build_name(component_type: str, record: Mapping[str, Any]) -> str:
    held = record.get("name")
    if held is None and component_type in _NAMES_BY_ID:
        return _NAMES_BY_ID[component_type].format(record.get(SIENNA_ID))
    if not isinstance(held, str):
        raise ValueError(
            f"{component_type} {record.get(SIENNA_ID)!r} has no name, which a component "
            "imported into Composer needs"
        )
    return held


def _build(
    framework: Framework, component_type: str, record: Mapping[str, Any], names: _Names
) -> ComponentModel:
    declared = framework.get_component_type(component_type)
    registry = load_registry()
    properties = registry["modelled_types"][component_type]["schema"]["properties"]
    attributes: dict[str, Any] = {}
    for attribute, value in record.items():
        reference = declared.find_reference(attribute)
        if reference is None or value is None:
            schema = properties.get(attribute, {})
            attributes |= build_attribute_values(attribute, value, schema, registry["definitions"])
            continue
        target_type, target = names.get(value, ("", ""))
        if target_type not in reference.component_types:
            # A dangling reference imports as it stands, as a PyPSA one does, and validate()
            # reports it. It has no name to hold, so it holds the id under this placeholder.
            target = _DANGLING_REFERENCE.format(value)
        attributes[attribute] = target
    name = _build_name(component_type, record)
    return framework.build_component({"component_type": component_type, **attributes, "name": name})
