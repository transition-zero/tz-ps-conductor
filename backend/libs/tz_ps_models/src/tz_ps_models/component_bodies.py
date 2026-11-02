from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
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


@dataclass(frozen=True)
class _KeyOrder:
    """The key order pydantic dumps a model in: the declared fields in class order, then the
    extras as held."""

    ranks: Mapping[str, int]
    is_strict: bool
    """The class refuses an extra, so a key it does not declare makes the load generic."""

    @classmethod
    def build_for(cls, model_class: type[ComponentModel]) -> _KeyOrder:
        ranks = {name: rank for rank, name in enumerate(model_class.model_fields)}
        return cls(ranks, model_class.model_config.get("extra") == "forbid")

    def build_ordered(self, body: Mapping[str, Any]) -> dict[str, Any]:
        is_generic = self.is_strict and not body.keys() <= self.ranks.keys()
        ranks = _GENERIC_ORDER.ranks if is_generic else self.ranks
        extra_rank = len(ranks)
        return {key: body[key] for key in sorted(body, key=lambda key: ranks.get(key, extra_rank))}


_GENERIC_ORDER = _KeyOrder.build_for(ComponentModel)


def serialize_write_bodies(document: Mapping[str, Any]) -> tuple[dict[str, Any], ...]:
    """``document`` as stored, as ``NetworkDocument.document`` holds it. A change to
    ``ComponentModel.serialize_write_body`` changes this too, and
    ``tests/test_component_bodies.py`` holds the two equal."""
    document = _build_document_as_loaded(document)
    components = list(document.get("components", ()))
    orders = _build_key_orders_by_type(document["framework_name"], components)
    curves = _build_curves_by_component(document.get("parameters", ()))
    return tuple(
        _serialize_write_body(
            component,
            orders[component["component_type"]],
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


def _build_key_orders_by_type(
    framework_name: str, components: Sequence[Mapping[str, Any]]
) -> dict[str, _KeyOrder]:
    """From the class a load gives each stored type, read from as few of its components as tell
    it: one, unless that one loads as a generic component."""
    framework = get_framework_or_fallback(framework_name)
    classes: dict[str, type[ComponentModel]] = {}
    for component in components:
        found = classes.get(component["component_type"])
        if found is None or found is ComponentModel:
            classes[component["component_type"]] = type(load_component(framework, dict(component)))
    return {component_type: _KeyOrder.build_for(found) for component_type, found in classes.items()}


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
    order: _KeyOrder,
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
    ordered = order.build_ordered(body)
    ordered.update(curves)
    return ordered


def _serialize_value(value: Any) -> Any:
    return serialize_json_number(normalise_metadata_value(value))
