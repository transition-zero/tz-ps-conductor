from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from tz_ps_models.component import ComponentModel, serialize_curve
from tz_ps_models.float_array import normalise_metadata_value, serialize_json_number
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_models.network import (
    STORAGE_TAGS,
    document_without_results,
    load_component,
)
from tz_ps_models.parameter import Parameter, ValueKind
from tz_ps_models.types import NetworkStatus
from tz_ps_models.values import is_series_value

_UNMAPPED = "unmapped"
_NOT_PARAMETER_KEYS = ("component_type", "component_name", *STORAGE_TAGS)

CurvesByComponent = dict[tuple[str, str], dict[str, dict[float, float]]]
ClassesByType = dict[str, type[ComponentModel]]


def serialize_write_bodies(document: Mapping[str, Any]) -> tuple[dict[str, Any], ...]:
    """``document`` as stored, as ``NetworkDocument.document`` holds it. A change to
    ``ComponentModel.serialize_write_body`` changes this too, and
    ``tests/test_component_bodies.py`` holds the two equal."""
    document = _build_document_as_loaded(document)
    components = list(document.get("components", ()))
    classes = _build_classes_by_type(document["framework_name"], components)
    curves = _build_curves_by_component(document.get("parameters", ()))
    return tuple(
        _serialize_write_body(
            component,
            classes[component["component_type"]],
            curves.get(_build_component_key(component), {}),
        )
        for component in components
    )


def _build_document_as_loaded(document: Mapping[str, Any]) -> Mapping[str, Any]:
    """As ``NetworkModel``'s validator does on a load."""
    status = document.get("status", NetworkStatus.NOT_RUN.value)
    if status == NetworkStatus.NOT_RUN.value and not document.get("metadata"):
        return document_without_results(document)
    return document


def _build_classes_by_type(
    framework_name: str, components: Sequence[Mapping[str, Any]]
) -> ClassesByType:
    """The class a load gives each stored type, from as few of its components as tell it: one,
    unless that one loads as a generic component."""
    framework = get_framework_or_fallback(framework_name)
    classes: ClassesByType = {}
    for component in components:
        found = classes.get(component["component_type"])
        if found is None or found is ComponentModel:
            built = type(load_component(framework, dict(component)))
            classes[component["component_type"]] = built
    return classes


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
    component: Mapping[str, Any],
    model_class: type[ComponentModel],
    curves: dict[str, dict[float, float]],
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
    ordered = _build_body_in_model_order(body, model_class)
    ordered.update(curves)
    return ordered


def _build_body_in_model_order(
    body: Mapping[str, Any], model_class: type[ComponentModel]
) -> dict[str, Any]:
    """As pydantic dumps a model: the declared fields in class order, then the extras as held.
    A key that a class refusing extras does not declare makes the load a generic model."""
    is_generic = model_class.model_config.get("extra") == "forbid" and any(
        key not in model_class.model_fields for key in body
    )
    fields = ComponentModel.model_fields if is_generic else model_class.model_fields
    ordered = {name: body[name] for name in fields if name in body}
    ordered.update((key, value) for key, value in body.items() if key not in ordered)
    return ordered


def _serialize_value(value: Any) -> Any:
    return serialize_json_number(normalise_metadata_value(value))
