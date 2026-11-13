from __future__ import annotations

from collections.abc import Callable

import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_models import NetworkModel, ObjectKey
from tz_ps_ports import NetworkHandover, SolveRequest
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.input_handover import write_input_handover
from tz_ps_testing.paths import BACKEND

FIXTURES = BACKEND / "tests" / "fixtures" / "calliope"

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
    """One store, an input handover written from a model, and an output handover."""

    def build(
        model: NetworkModel, params: dict[str, object] | None = None, method: str = "plan"
    ) -> SolveRequest:
        store = InMemoryObjectStore()
        source = NetworkHandover(
            store, topology=ObjectKey("in/topology.json"), series=ObjectKey("in/series.parquet")
        )
        write_input_handover(source, model)
        output = NetworkHandover(
            store,
            topology=ObjectKey("out/topology.json"),
            series=ObjectKey("out/series.parquet"),
            run_values=ObjectKey("out/run_values.parquet"),
        )
        return SolveRequest("run-1", params or {}, source, output, method=method)

    return build
