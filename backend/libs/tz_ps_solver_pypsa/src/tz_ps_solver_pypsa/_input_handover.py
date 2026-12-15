"""One input handover, as the pypsa.Network a solve runs on."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from tz_ps_files_pypsa.pypsa_network import build_pypsa_network, set_series
from tz_ps_models import NetworkModel
from tz_ps_ports import NetworkHandover, SolveLimits
from tz_ps_solver_support import open_connection, read_input_document, read_wide_frames

if TYPE_CHECKING:
    import pypsa


@dataclass(frozen=True)
class InputNetwork:
    model: NetworkModel
    network: pypsa.Network


def read_input_handover(handover: NetworkHandover, limits: SolveLimits | None) -> InputNetwork:
    """Both halves, because the document is read once and each half has a reader.

    ``build_solved_network`` asks the model which attribute the framework calls an output, and
    only the pypsa network can be optimized.
    """
    document = read_input_document(handover)
    network = build_pypsa_network(document.model)
    with open_connection(handover, limits) as connection:
        set_series(network, document.model, read_wide_frames(connection, document.timesteps))
    return InputNetwork(document.model, network)
