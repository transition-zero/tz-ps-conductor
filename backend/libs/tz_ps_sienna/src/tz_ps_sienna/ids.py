"""Sienna ids: one per component, given when it is added and never given twice."""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from typing import Any, Final

from tz_ps_models import ComponentModel, NetworkModel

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


def find_id(component: ComponentModel) -> int | None:
    found = component.metadata.get(SIENNA_ID)
    return found if isinstance(found, int) and not isinstance(found, bool) else None


def build_with_new_id(model: NetworkModel, component: ComponentModel) -> ComponentModel:
    """One above the larger of the counter and every id the network's components hold. The
    counter already covers carried data, because an import sets it to the document's
    highest id."""
    if find_id(component) is not None:
        return component
    held = (found for found in map(find_id, model.components) if found is not None)
    given = max(model.id_counters.get(COUNTER, 0), *held, 0) + 1
    model.id_counters[COUNTER] = given
    identified: ComponentModel = component.model_copy(update={SIENNA_ID: given})
    return identified
