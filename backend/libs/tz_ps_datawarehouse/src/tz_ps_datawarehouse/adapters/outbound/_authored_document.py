"""How a version a run authored is built, from the parent version and what the solve
wrote.

The document form of ``tz_ps_runner.fold.apply_results``. The warehouse authors a run's
version without ever building a ``NetworkModel``, so the rule has to exist in this form;
``tz_ps_models`` keeps the two halves it owns, which are what counts as an output and what
a document without results holds.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from tz_ps_models import document_without_results, list_output_parameters

_PARAMETERS = "parameters"

_METADATA = "metadata"

_STATUS = "status"

_TIMESTEPS = "timesteps"


def build_authored_document(parent: Mapping[str, Any], solved: Mapping[str, Any]) -> dict[str, Any]:
    """The parent version's document carrying what one solve produced.

    ``solved`` is the handover's topology document. The status comes from it rather than
    from an outcome, because the warehouse never sees one: #208 §6 puts the network
    metadata, the status, the timesteps and the statics in that document.

    Only the solved document's *output* parameters are taken. A solver reads its results
    off frames carrying the inputs too, and an input written here would become the
    network's own, which no later edit would take back out.
    """
    document = document_without_results(parent)
    document[_PARAMETERS] = [*document[_PARAMETERS], *list_output_parameters(solved)]
    document[_METADATA] = dict(solved.get(_METADATA) or {})
    document[_STATUS] = solved[_STATUS]
    document[_TIMESTEPS] = _timesteps_of(parent, solved)
    return document


def _timesteps_of(parent: Mapping[str, Any], solved: Mapping[str, Any]) -> list[Any]:
    """The solver chose the axis when the network declared none, and the version has to
    carry it or the series it now holds index nothing."""
    declared = list(parent.get(_TIMESTEPS) or [])
    return declared or list(solved.get(_TIMESTEPS) or [])
