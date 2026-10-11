from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_models import NetworkModel, ObjectKey, SeriesIdentity
from tz_ps_ports import NetworkHandover, SolveRequest
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.series_parquet import write_series_parquet

FIXTURES = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "calliope"

BuildRequest = Callable[..., SolveRequest]
LoadFixture = Callable[[str], NetworkModel]


@pytest.fixture
def load_calliope_fixture() -> LoadFixture:
    def load(name: str) -> NetworkModel:
        from tz_ps_reader_calliope.loader import load_calliope_model

        return CalliopeFramework().import_network(load_calliope_model(FIXTURES / f"{name}.nc"))

    return load


@pytest.fixture
def build_solve_request() -> BuildRequest:
    """One store, an input handover written from a model, and an output handover. The
    warehouse's side of the handover is spelt out here because a solver may not import
    the warehouse: every series leaves the document for the parquet."""

    def build(model: NetworkModel, params: dict[str, object] | None = None) -> SolveRequest:
        store = InMemoryObjectStore()
        source = NetworkHandover(
            store, topology=ObjectKey("in/topology.json"), series=ObjectKey("in/series.parquet")
        )
        _write_input(source, model)
        output = NetworkHandover(
            store, topology=ObjectKey("out/topology.json"), series=ObjectKey("out/series.parquet")
        )
        return SolveRequest("run-1", params or {}, source, output)

    return build


def _write_input(handover: NetworkHandover, model: NetworkModel) -> None:
    document = model.model_dump(mode="json")
    parameters: list[dict[str, Any]] = document["parameters"]
    series = [parameter for parameter in parameters if parameter.get("value_kind") is None]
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
            for parameter in series
        },
    )
