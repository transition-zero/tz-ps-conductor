"""Carried data: every part of a document Composer does not model, kept as attachments."""

from __future__ import annotations

import json
from collections.abc import Iterator, Mapping
from typing import Any, Final, NamedTuple

from tz_ps_models import NetworkModel

from tz_ps_sienna.component_types import SIENNA_ID, URL_TOKENS
from tz_ps_sienna.series import TIME_SERIES_ASSOCIATIONS, is_modelled_series, list_modelled_ids

CARRIED_JSON: Final = "sienna/carried.json"
CARRIED_H5: Final = "sienna/carried.h5"

# Each association table of a document, by the schema type of its rows.
ASSOCIATION_TABLES: Final[Mapping[str, str]] = {
    "supplemental_attribute_associations": "SupplementalAttributeAssociation",
    "plant_associations": "PlantAssociation",
    "combined_cycle_associations": "CombinedCycleAssociation",
    "service_associations": "ServiceAssociation",
    "trading_hub_associations": "TradingHubAssociation",
    "voltage_control_associations": "VoltageControlAssociation",
    "time_series_associations": "TimeSeriesAssociation",
}
SUPPLEMENTAL_ATTRIBUTE: Final = "SupplementalAttribute"


class CarriedRecord(NamedTuple):
    item_type: str
    label: str
    """Its name, else its Sienna id, else its table and row, as a problem locates it."""
    sienna_id: int | None
    body: Mapping[str, Any]


def build_carried(document: Mapping[str, Any]) -> dict[str, Any]:
    """The document with the components of every modelled type, and their series, left
    out."""
    carried = {
        **document,
        "components": {
            component_type: records
            for component_type, records in document.get("components", {}).items()
            if component_type not in URL_TOKENS
        },
    }
    if TIME_SERIES_ASSOCIATIONS in document:
        modelled_ids = list_modelled_ids(document)
        carried[TIME_SERIES_ASSOCIATIONS] = [
            row
            for row in document[TIME_SERIES_ASSOCIATIONS]
            if not is_modelled_series(row, modelled_ids)
        ]
    return carried


def encode_carried(carried: Mapping[str, Any]) -> bytes:
    return json.dumps(carried, sort_keys=True, separators=(",", ":")).encode("utf-8")


def read_carried(model: NetworkModel) -> dict[str, Any]:
    held = model.attachments.get(CARRIED_JSON)
    if held is None:
        return {}
    loaded: dict[str, Any] = json.loads(held)
    return loaded


def iterate_carried_records(carried: Mapping[str, Any]) -> Iterator[CarriedRecord]:
    for component_type, records in carried.get("components", {}).items():
        for record in records:
            yield _build_record(component_type, record, component_type)
    attribute_types = _find_attribute_types(carried)
    for record in carried.get("supplemental_attributes", ()):
        held = find_record_id(record)
        attribute_type = attribute_types.get(held, SUPPLEMENTAL_ATTRIBUTE)
        yield _build_record(attribute_type, record, "supplemental_attributes")
    for table, row_type in ASSOCIATION_TABLES.items():
        for index, row in enumerate(carried.get(table, ())):
            yield _build_record(row_type, row, f"{table}[{index}]")


def find_record_id(record: Mapping[str, Any]) -> int | None:
    found = record.get(SIENNA_ID)
    return found if isinstance(found, int) and not isinstance(found, bool) else None


def _build_record(item_type: str, record: Mapping[str, Any], place: str) -> CarriedRecord:
    sienna_id = find_record_id(record)
    name = record.get("name")
    if isinstance(name, str):
        label = name
    elif sienna_id is not None:
        label = f"id {sienna_id}"
    else:
        label = place
    return CarriedRecord(item_type, label, sienna_id, record)


def _find_attribute_types(carried: Mapping[str, Any]) -> dict[int | None, str]:
    return {
        row.get("attribute_id"): str(row.get("attribute_type"))
        for row in carried.get("supplemental_attribute_associations", ())
    }
