"""One input handover, as the pypsa.Network a solve runs on."""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from tz_ps_models import NetworkModel
from tz_ps_ports import NetworkHandover, SolveLimits

from tz_ps_solver_pypsa._duckdb import open_connection
from tz_ps_solver_pypsa._wide_frames import WideFrame, read_wide_frames
from tz_ps_solver_pypsa.statics import build_pypsa_network

if TYPE_CHECKING:
    import pypsa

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
it with the form it took. Naming those tags here would put this solver's correctness in
the warehouse's hands, which #208 Part 1 forbids, and a tag added later would fail every
solve.
"""


@dataclass(frozen=True)
class InputNetwork:
    model: NetworkModel
    network: pypsa.Network


def read_input_handover(handover: NetworkHandover, limits: SolveLimits | None) -> InputNetwork:
    """Both halves, because the document is read once and each half has a reader.

    ``build_solved_network`` asks the model which attribute the framework calls an output, and
    only the pypsa network can be optimized.
    """
    document = _read_topology(handover)
    model = NetworkModel.model_validate(_build_document_without_series(document))
    network = build_pypsa_network(model)
    with open_connection(handover, limits) as connection:
        for wide in read_wide_frames(connection, list(document.get(_TIMESTEPS) or ())):
            _add_series(network, wide)
    return InputNetwork(model, network)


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


def _add_series(network: pypsa.Network, wide: WideFrame) -> None:
    network.components[wide.component_type].dynamic[wide.attribute] = wide.frame
