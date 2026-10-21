"""What carried data references, by Sienna id, among the modelled and carried components."""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from typing import Any, NamedTuple

from tz_ps_models import CarriedItem, ComponentKey, NetworkModel
from tz_ps_models.errors import Inconsistency

from tz_ps_sienna.carried import (
    SUPPLEMENTAL_ATTRIBUTE,
    CarriedRecord,
    iterate_carried_records,
    read_carried,
)
from tz_ps_sienna.ids import find_id
from tz_ps_sienna.registry import load_registry


class _Holder(NamedTuple):
    item_type: str
    key: ComponentKey | None
    """The component's key, for a modelled one."""


class _Reference(NamedTuple):
    attribute: str
    sienna_id: int
    targets: list[str] | str


def list_carried_reference_problems(model: NetworkModel) -> list[Inconsistency]:
    """A carried item that names an id the network does not hold, or one of a type its
    attribute does not take. A reference whose target is any type is checked for the id
    alone."""
    records = list(iterate_carried_records(read_carried(model)))
    held = _list_holders(model, records)
    return [
        Inconsistency(record.item_type, record.label, reference.attribute, message)
        for record in records
        for reference in _iterate_references(record)
        if (message := _find_problem(reference, held)) is not None
    ]


def list_carried_items(model: NetworkModel) -> tuple[CarriedItem, ...]:
    held = _list_holders(model, [])
    return tuple(
        CarriedItem(
            item_type=record.item_type,
            source_id=record.sienna_id,
            references=tuple(
                key
                for reference in _iterate_references(record)
                if (holder := held.get(reference.sienna_id)) is not None
                and (key := holder.key) is not None
            ),
        )
        for record in iterate_carried_records(read_carried(model))
    )


def _list_holders(model: NetworkModel, records: list[CarriedRecord]) -> dict[int, _Holder]:
    held = {
        record.sienna_id: _Holder(record.item_type, None)
        for record in records
        if record.sienna_id is not None
    }
    for component in model.components:
        if (found := find_id(component)) is not None:
            held[found] = _Holder(component.component_type, component.component_key)
    return held


def _iterate_references(record: CarriedRecord) -> Iterator[_Reference]:
    described: Mapping[str, Any] = load_registry()["other_types"].get(record.item_type, {})
    for attribute, reference in described.get("references", {}).items():
        value = record.body.get(attribute)
        if isinstance(value, int) and not isinstance(value, bool):
            yield _Reference(attribute, value, reference["targets"])


def _find_problem(reference: _Reference, held: Mapping[int, _Holder]) -> str | None:
    holder = held.get(reference.sienna_id)
    if holder is None:
        return f"names Sienna id {reference.sienna_id}, which the network does not hold"
    # A supplemental attribute no association row types is of no known type.
    known = holder.item_type != SUPPLEMENTAL_ATTRIBUTE
    if known and isinstance(reference.targets, list) and holder.item_type not in reference.targets:
        return (
            f"names Sienna id {reference.sienna_id}, a {holder.item_type}, where it takes a "
            f"{' or '.join(reference.targets)}"
        )
    return None
