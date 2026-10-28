"""A Sienna system document into a network: the modelled types become components, each
modelled series a series on its component, and the rest is carried data."""

from __future__ import annotations

import logging
from collections import defaultdict
from collections.abc import Mapping, Sequence
from typing import Any, Final

from tz_ps_models import ComponentModel, NetworkModel
from tz_ps_models.framework import Framework

from tz_ps_sienna._constants import FRAMEWORK_NAME
from tz_ps_sienna.attribute_forms import build_attribute_values
from tz_ps_sienna.carried import (
    ASSOCIATION_TABLES,
    CARRIED_H5,
    CARRIED_JSON,
    build_carried,
    encode_carried,
)
from tz_ps_sienna.component_types import SIENNA_ID, URL_TOKENS
from tz_ps_sienna.ids import COUNTER, iterate_document_ids
from tz_ps_sienna.read_system import ReadSystem
from tz_ps_sienna.registry import load_registry
from tz_ps_sienna.series import (
    FORECAST_TYPES,
    TIME_SERIES_ASSOCIATIONS,
    build_series_attributes,
    build_time_axis,
    list_modelled_series_rows,
)

logger = logging.getLogger(__name__)

_Names = Mapping[int, tuple[str, str]]
_Rows = Mapping[int, Sequence[Mapping[str, Any]]]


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
    rows = list_modelled_series_rows(document)
    model = NetworkModel(
        name=name or document.get("name") or "sienna", framework_name=FRAMEWORK_NAME
    )
    if rows:
        model.timesteps, model.resolution = build_time_axis(rows[0])
    series = _build_series_attributes(rows, read.series_values)
    model.set_components(
        [
            _build(framework, component_type, record, names, series)
            for component_type, record in modelled
        ]
    )
    model.id_counters = {COUNTER: max(iterate_document_ids(document), default=0)}
    carried = build_carried(document)
    _log_carried(carried)
    carried_series = {CARRIED_H5: read.carried_series} if read.carried_series else {}
    model.attachments = {CARRIED_JSON: encode_carried(carried), **carried_series}
    return model


def _log_carried(carried: Mapping[str, Any]) -> None:
    """Carried data is kept whole, so it is logged at INFO and is not an import warning."""
    for component_type, records in sorted(carried.get("components", {}).items()):
        if records:
            logger.info("the Sienna import carries %d %s", len(records), component_type)
    if attributes := carried.get("supplemental_attributes"):
        logger.info("the Sienna import carries %d supplemental attributes", len(attributes))
    for table in ASSOCIATION_TABLES:
        if table != TIME_SERIES_ASSOCIATIONS and (rows := carried.get(table)):
            logger.info(
                "the Sienna import carries the association table %s, %d rows", table, len(rows)
            )
    forecasts = [
        row
        for row in carried.get(TIME_SERIES_ASSOCIATIONS, ())
        if row.get("time_series_type") in FORECAST_TYPES
    ]
    if forecasts:
        logger.info("the Sienna import carries %d forecast series", len(forecasts))


def _build_series_attributes(
    rows: Sequence[Mapping[str, Any]], values: Mapping[str, tuple[float, ...]]
) -> dict[int, dict[str, Any]]:
    attached: defaultdict[int, dict[str, Any]] = defaultdict(dict)
    for row in rows:
        held = values.get(str(row.get("uri")))
        if held is None:
            raise ValueError(
                f"{row.get('owner_type')} {row.get('owner_id')!r} series {row.get('name')!r} "
                f"names the array {row.get('uri')!r}, whose values were not read"
            )
        attached[row["owner_id"]] |= build_series_attributes(row, held)
    return attached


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
    framework: Framework,
    component_type: str,
    record: Mapping[str, Any],
    names: _Names,
    series: Mapping[int, Mapping[str, Any]],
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
    attributes |= series.get(record[SIENNA_ID], {})
    name = _build_name(component_type, record)
    return framework.build_component({"component_type": component_type, **attributes, "name": name})
