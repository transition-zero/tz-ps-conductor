from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any

from tz_ps_models.component import serialize_curve
from tz_ps_models.float_array import normalise_metadata_value, serialize_json_number
from tz_ps_models.network import (
    STORAGE_TAGS,
    NetworkDocument,
    NetworkRecord,
    document_without_results,
)
from tz_ps_models.parameter import Parameter, ValueKind
from tz_ps_models.types import NetworkStatus
from tz_ps_models.values import is_series_value

_UNMAPPED = "unmapped"
_NOT_PARAMETER_KEYS = ("component_type", "component_name", *STORAGE_TAGS)

CurvesByComponent = dict[tuple[str, str], dict[str, dict[float, float]]]


@dataclass(frozen=True)
class ComponentBodies:
    """One stored version's components as ``ComponentModel.serialize_write_body`` writes
    them, read without a model of each. A change to that body changes this read too, and
    ``tests/test_component_bodies.py`` holds the two equal."""

    record: NetworkRecord
    bodies: tuple[dict[str, Any], ...]
    component_total: int | None = None
    """As ``NetworkDocument.component_total``."""


def parse_component_bodies(stored: NetworkDocument) -> ComponentBodies:
    return ComponentBodies(
        stored.record, serialize_write_bodies(stored.document), stored.component_total
    )


def serialize_write_bodies(document: Mapping[str, Any]) -> tuple[dict[str, Any], ...]:
    """``document`` as stored, as ``NetworkDocument.document`` holds it."""
    document = _build_document_as_loaded(document)
    curves = _build_curves_by_component(document.get("parameters", ()))
    return tuple(
        _serialize_write_body(component, curves.get(_build_component_key(component), {}))
        for component in document.get("components", ())
    )


def _build_document_as_loaded(document: Mapping[str, Any]) -> Mapping[str, Any]:
    """As ``NetworkModel``'s validator does on a load."""
    status = document.get("status", NetworkStatus.NOT_RUN.value)
    if status == NetworkStatus.NOT_RUN.value and not document.get("metadata"):
        return document_without_results(document)
    return document


def _build_curves_by_component(parameters: Iterable[Mapping[str, Any]]) -> CurvesByComponent:
    curves: CurvesByComponent = {}
    for stored in parameters:
        if stored.get("value_kind") != ValueKind.CURVE.value:
            continue
        body = {key: value for key, value in stored.items() if key not in _NOT_PARAMETER_KEYS}
        parameter = Parameter.model_validate(body)
        key = (stored["component_type"], stored["component_name"])
        curves.setdefault(key, {})[parameter.attribute] = serialize_curve(parameter)
    return curves


def _build_component_key(component: Mapping[str, Any]) -> tuple[str, str]:
    return (component["component_type"], component["name"])


def _serialize_write_body(
    component: Mapping[str, Any], curves: dict[str, dict[float, float]]
) -> dict[str, Any]:
    body = {
        attribute: _serialize_value(value)
        for attribute, value in component.items()
        if attribute != _UNMAPPED and value is not None and not is_series_value(value)
    }
    unmapped = {
        name: _serialize_value(value)
        for name, value in (component.get(_UNMAPPED) or {}).items()
        if value is not None
    }
    if unmapped:
        body[_UNMAPPED] = unmapped
    body.update(curves)
    return body


def _serialize_value(value: Any) -> Any:
    return serialize_json_number(normalise_metadata_value(value))
