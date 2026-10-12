"""Writes the input handover as the runner does from the warehouse, without importing either.

A solver may not import the warehouse, so a solver's suite writes its input through this.
Every series leaves the document for the parquet, as the warehouse's handover does.
"""

from __future__ import annotations

import json
from typing import Any

from tz_ps_models import NetworkModel, SeriesIdentity
from tz_ps_ports import NetworkHandover
from tz_ps_testing.series_parquet import write_series_parquet


def write_input_handover(handover: NetworkHandover, model: NetworkModel) -> None:
    document = model.model_dump(mode="json")
    parameters: list[dict[str, Any]] = document["parameters"]
    document["parameters"] = [
        parameter for parameter in parameters if parameter.get("value_kind") is not None
    ]
    with handover.open_topology_for_write() as stream:
        stream.write(json.dumps(document).encode("utf-8"))
    write_series_parquet(
        handover.series,
        {
            SeriesIdentity(
                parameter["component_type"], parameter["component_name"], parameter["attribute"]
            ): [float(value) for value in parameter["values"]]
            for parameter in parameters
            if parameter.get("value_kind") is None
        },
    )
