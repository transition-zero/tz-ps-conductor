"""Sienna ids: one per component, given when it is added and never given twice."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterator, Mapping
from typing import Any, Final, NamedTuple

from tz_ps_models import ComponentModel, NetworkModel
from tz_ps_models.errors import Inconsistency

from tz_ps_sienna.carried import iterate_carried_records, read_carried
from tz_ps_sienna.component_types import SIENNA_ID

COUNTER: Final = "sienna"
"""The network's ``id_counters`` key for Sienna ids."""


def iterate_document_ids(document: Mapping[str, Any]) -> Iterator[int]:
    """Every id a component or a supplemental attribute of ``document`` holds."""
    records = [
        *(record for held in document.get("components", {}).values() for record in held),
        *document.get("supplemental_attributes", ()),
    ]
    for record in records:
        found = record.get(SIENNA_ID) if isinstance(record, Mapping) else None
        if isinstance(found, int) and not isinstance(found, bool):
            yield found


class _Holder(NamedTuple):
    item_type: str
    name: str
    carried: bool

    def build_description(self) -> str:
        return f'{"carried " if self.carried else ""}{self.item_type} "{self.name}"'


def list_shared_id_problems(model: NetworkModel) -> list[Inconsistency]:
    """One problem per modelled holder of an id two items hold, or one at the first carried
    holder where no modelled component holds it."""
    holders: defaultdict[int, list[_Holder]] = defaultdict(list)
    for component in model.components:
        if (found := find_id(component)) is not None:
            holders[found].append(_Holder(component.component_type, component.name, False))
    for record in iterate_carried_records(read_carried(model)):
        if record.sienna_id is not None:
            holders[record.sienna_id].append(_Holder(record.item_type, record.label, True))
    return [
        Inconsistency(
            holder.item_type, holder.name, SIENNA_ID, _build_sharing_text(sienna_id, held)
        )
        for sienna_id, held in sorted(holders.items())
        if len(held) > 1
        for holder in ([h for h in held if not h.carried] or held[:1])
    ]


def _build_sharing_text(sienna_id: int, held: list[_Holder]) -> str:
    return f"Sienna id {sienna_id} is held by {' and '.join(h.build_description() for h in held)}"


def find_id(component: ComponentModel) -> int | None:
    found = component.metadata.get(SIENNA_ID)
    return found if isinstance(found, int) and not isinstance(found, bool) else None


def build_with_new_id(model: NetworkModel, component: ComponentModel) -> ComponentModel:
    """The id of the component it replaces, if that holds one; otherwise one above the
    larger of the counter and every id the network's components hold. The counter already
    covers carried data, because an import sets it to the document's highest id."""
    if find_id(component) is not None:
        return component
    replaced = model.find_component(component.component_key)
    if replaced is not None and (kept := find_id(replaced)) is not None:
        keeping: ComponentModel = component.model_copy(update={SIENNA_ID: kept})
        return keeping
    held = (found for found in map(find_id, model.components) if found is not None)
    given = max(model.id_counters.get(COUNTER, 0), *held, 0) + 1
    model.id_counters[COUNTER] = given
    identified: ComponentModel = component.model_copy(update={SIENNA_ID: given})
    return identified
