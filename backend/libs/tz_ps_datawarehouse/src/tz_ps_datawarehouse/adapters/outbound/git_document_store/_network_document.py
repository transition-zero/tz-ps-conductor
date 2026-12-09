from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from tz_ps_models import (
    ColumnSelection,
    ComponentKey,
    ComponentSelection,
    NetworkDocument,
    NetworkRecord,
    build_column_document,
    build_component_page_document,
    list_component_keys,
)

from tz_ps_datawarehouse.adapters.outbound.git_document_store._selected_series import (
    list_held_inputs,
)


def build_network_document(
    record: NetworkRecord,
    document: dict[str, Any],
    components: ComponentSelection | ColumnSelection | None,
) -> NetworkDocument:
    if components is None:
        return NetworkDocument(record, document, tuple(list_held_inputs(document)))
    if isinstance(components, ColumnSelection):
        kept, total = build_column_document(document, components)
        return NetworkDocument(record, kept, tuple(list_held_inputs(kept)), total)
    page = components.build_page(_list_keys(document))
    paged = build_component_page_document(document, page)
    return NetworkDocument(record, paged, tuple(list_held_inputs(paged)), page.total)


def _list_keys(document: Mapping[str, Any]) -> list[ComponentKey]:
    return [
        ComponentKey(name=name, component_type=component_type)
        for component_type, name in list_component_keys(document)
    ]
