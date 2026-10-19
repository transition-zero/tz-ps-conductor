"""The topology document of an input handover, as the model a solve runs on."""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any

from tz_ps_models import NetworkModel
from tz_ps_ports import NetworkHandover

_PARAMETERS = "parameters"

_TIMESTEPS = "timesteps"

_VALUES = "values"

_PARAMETER_FIELDS = (
    "component_type",
    "component_name",
    "attribute",
    "value_kind",
    "x_values",
    _VALUES,
)
"""An allow list, and not a list of the tags to drop.

A handover document is a stored network document, and the warehouse tags each series in
it with the form it took. Naming those tags here would put a solver's correctness in
the warehouse's hands, which #208 Part 1 forbids, and a tag added later would fail every
solve.
"""


@dataclass(frozen=True)
class InputDocument:
    """``timesteps`` are the document's labels as written, which ``read_wide_frames``
    indexes each frame by."""

    model: NetworkModel
    timesteps: list[str]


def read_input_document(handover: NetworkHandover) -> InputDocument:
    document = _read_topology(handover)
    return InputDocument(
        model=NetworkModel.model_validate(_build_document_without_series(document)),
        timesteps=list(document.get(_TIMESTEPS) or ()),
    )


def _read_topology(handover: NetworkHandover) -> dict[str, Any]:
    with handover.open_topology_for_read() as stream:
        loaded: dict[str, Any] = json.loads(stream.read().decode("utf-8"))
    return loaded


def _build_document_without_series(document: Mapping[str, Any]) -> dict[str, Any]:
    """Every series is in the parquet object, so an entry holding no values is residue."""
    entries: Iterable[Mapping[str, Any]] = document.get(_PARAMETERS) or ()
    return {
        **document,
        _PARAMETERS: [_build_kept_entry(entry) for entry in entries if entry.get(_VALUES)],
    }


def _build_kept_entry(entry: Mapping[str, Any]) -> dict[str, Any]:
    return {name: entry[name] for name in _PARAMETER_FIELDS if name in entry}
