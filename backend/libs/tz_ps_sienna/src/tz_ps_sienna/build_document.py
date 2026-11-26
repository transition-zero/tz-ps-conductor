"""A network as a Sienna system document: the carried data, with each modelled component
rebuilt from its attributes."""

from __future__ import annotations

import json
from collections import defaultdict
from collections.abc import Mapping
from typing import Any, Final, NamedTuple

from tz_ps_models import ComponentModel, NetworkModel

from tz_ps_sienna.attribute_forms import build_leaf_name, find_pair_fields, find_value_type
from tz_ps_sienna.carried import read_carried
from tz_ps_sienna.component_types import SIENNA_ID, URL_TOKENS, build_name_reference
from tz_ps_sienna.ids import find_id
from tz_ps_sienna.registry import load_registry
from tz_ps_sienna.series import TIME_SERIES_ASSOCIATIONS
from tz_ps_sienna.series_rows import build_series_rows

SERIES_FILE: Final = "time_series_storage_file"
_EMPTY_TABLES: Final = (
    "supplemental_attributes",
    "supplemental_attribute_associations",
    "plant_associations",
    "combined_cycle_associations",
    "service_associations",
    "time_series_associations",
)

_Ids = Mapping[tuple[str, str], int]


class BuiltDocument(NamedTuple):
    document: dict[str, Any]
    """Its series file is null; the writer names the file it writes."""
    arrays: dict[str, tuple[float, ...]]
    """The values of each modelled series, by the content hash its row names."""
    modelled_rows: list[dict[str, Any]]


def build_document(model: NetworkModel, *, include_carried: bool = True) -> BuiltDocument:
    """Without the carried data, the document holds the modelled components alone, the
    network's name and a null frequency."""
    carried = read_carried(model) if include_carried else {}
    document = dict(carried) if carried else _build_bare_document(model)
    ids = {
        (component.component_type, component.name): held
        for component in model.components
        if (held := find_id(component)) is not None
    }
    document["components"] = {
        **document.get("components", {}),
        **_build_records(model, ids),
    }
    series = build_series_rows(model, document.get(TIME_SERIES_ASSOCIATIONS, ()))
    document[TIME_SERIES_ASSOCIATIONS] = series.rows
    document[SERIES_FILE] = None
    return BuiltDocument(document, series.arrays, series.modelled)


def _build_bare_document(model: NetworkModel) -> dict[str, Any]:
    registry = load_registry()
    return {
        "schema_version": str(registry["source"]["sienna_schema_version"]),
        "name": model.name,
        "frequency": None,
        "components": {},
        "ext": {},
        **{table: [] for table in _EMPTY_TABLES},
    }


def _build_records(model: NetworkModel, ids: _Ids) -> dict[str, list[dict[str, Any]]]:
    records: defaultdict[str, list[dict[str, Any]]] = defaultdict(list)
    for component in model.components:
        if component.component_type in URL_TOKENS:
            records[component.component_type].append(_build_record(component, ids))
    return {
        component_type: sorted(held, key=lambda record: record.get(SIENNA_ID, 0))
        for component_type, held in records.items()
    }


def _build_record(component: ComponentModel, ids: _Ids) -> dict[str, Any]:
    registry = load_registry()
    described = registry["modelled_types"][component.component_type]
    schema = described["schema"]
    required = frozenset(schema.get("required", ()))
    record: dict[str, Any] = {}
    for attribute, body in schema["properties"].items():
        if attribute == "name":
            value: Any = component.name
        else:
            value = _build_value(component, attribute, body, described, ids)
        if value is not None or attribute in required:
            record[attribute] = value
    return record


def _build_value(
    component: ComponentModel,
    attribute: str,
    body: Mapping[str, Any],
    described: Mapping[str, Any],
    ids: _Ids,
) -> Any:
    definitions = load_registry()["definitions"]
    held = component.metadata
    targets = described["references"].get(attribute, {}).get("targets")
    reference = None if targets is None else build_name_reference(targets)
    if reference is not None:
        name = held.get(attribute)
        found = (ids.get((target, str(name))) for target in reference.component_types)
        return None if name is None else next((i for i in found if i is not None), None)
    if find_value_type(body, definitions) is not None:
        return held.get(attribute)
    fields = find_pair_fields(body, definitions)
    if fields is not None:
        return _build_pair(held, attribute, fields, _find_required(body, definitions))
    text = held.get(attribute)
    return json.loads(text) if isinstance(text, str) else None


def _build_pair(
    held: Mapping[str, Any],
    attribute: str,
    fields: Mapping[str, Any],
    required: frozenset[str],
) -> dict[str, Any] | None:
    values = {field: held.get(build_leaf_name(attribute, field)) for field in fields}
    if all(value is None for value in values.values()):
        return None
    return {
        field: value for field, value in values.items() if value is not None or field in required
    }


def _find_required(body: Mapping[str, Any], definitions: Mapping[str, Any]) -> frozenset[str]:
    reference = str(body.get("$ref", "")).removeprefix("#/definitions/")
    return frozenset(definitions.get(reference, {}).get("required", ()))
