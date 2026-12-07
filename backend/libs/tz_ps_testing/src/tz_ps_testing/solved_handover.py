"""The output handover a solve writes, without running one.

A fake solver in any suite writes through this, so the shape of what a solver leaves
behind is stated once. The parquet is real parquet, because the warehouse authors a
version by reading it.
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from typing import Any

from tz_ps_models import NetworkStatus, SeriesIdentity
from tz_ps_ports import NetworkHandover
from tz_ps_testing.series_parquet import write_series_parquet


def write_solved_handover(
    handover: NetworkHandover,
    *,
    status: NetworkStatus = NetworkStatus.SUCCEEDED,
    metadata: dict[str, Any] | None = None,
    timesteps: tuple[str, ...] = (),
    statics: list[dict[str, Any]] | None = None,
    series: Mapping[SeriesIdentity, Sequence[float | None]] | None = None,
    framework_name: str | None = None,
) -> NetworkHandover:
    """Write both objects of ``handover`` and answer it, the way ``Solver.solve`` does.

    A caller passing ``statics`` must name ``framework_name``: the warehouse asks that
    framework which of them is an output, and drops every static of a document that names
    no framework.
    """
    _write_topology(handover, status, metadata or {}, timesteps, statics or [], framework_name)
    write_series_parquet(handover.series, series or {})
    return handover


def _write_topology(
    handover: NetworkHandover,
    status: NetworkStatus,
    metadata: dict[str, Any],
    timesteps: tuple[str, ...],
    statics: list[dict[str, Any]],
    framework_name: str | None,
) -> None:
    document: dict[str, Any] = {
        "status": status.value,
        "metadata": metadata,
        "timesteps": list(timesteps),
        "parameters": statics,
    }
    if framework_name is not None:
        document["framework_name"] = framework_name
    with handover.open_topology_for_write() as stream:
        stream.write(json.dumps(document).encode("utf-8"))
