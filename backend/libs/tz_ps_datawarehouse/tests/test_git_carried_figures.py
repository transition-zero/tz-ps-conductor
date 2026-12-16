"""A git series save that carries part of the parent's files cannot read what it carried.

The save extracts only the files the series it writes sit in, so a figure over a carried
series must be stored as not worked out rather than as the sum of the cells the save did
read (#2801).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import NetworkWarehouse, SeriesChange
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_expressions import build_figure_key
from tz_ps_models import (
    ComponentModel,
    Figure,
    NetworkKey,
    NetworkModel,
    ObjectKey,
    Parameter,
    ProjectModel,
    SeriesIdentity,
)
from tz_ps_ports import StoredObject

# Registers the framework the components and the expression below need.
from tz_ps_pypsa import PyPSAFramework
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.series_parquet import write_series_parquet

KEY = NetworkKey(project="acme", name="baseline")

TIMESTEP_COUNT = 600
"""Longer than the inline limit, so every series goes to parquet."""

LOAD_COUNT = 3

LOAD_TOTAL = Figure(
    name="load_total",
    expression="sum(Load.p_set)",
    unit="MW",
    is_result_figure=False,
)

LOAD_VALUE = 2.0

WHOLE_LOAD_TOTAL = LOAD_VALUE * LOAD_COUNT * TIMESTEP_COUNT


@pytest.fixture(autouse=True)
def declare(monkeypatch: pytest.MonkeyPatch) -> None:
    """The one figure these tests read, declared on the framework every lookup reads."""
    monkeypatch.setattr(PyPSAFramework, "figures", property(lambda _: (LOAD_TOTAL,)))


def _build_component(name: str, component_type: str) -> ComponentModel:
    """A PyPSA generator and a PyPSA load each need a bus, which `ComponentModel` takes as
    an extra field."""
    body: dict[str, Any] = {"name": name, "component_type": component_type, "bus": "b0"}
    return ComponentModel(**body)


def _build_network() -> NetworkModel:
    """One generator holding a series, and three loads holding one each, so the two
    partitions are written apart and a save of one can carry the other."""
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name="pypsa",
        timesteps=tuple(f"t{index}" for index in range(TIMESTEP_COUNT)),
    )
    network.add_or_replace(ComponentModel(name="b0", component_type="Bus"))
    generator = _build_component("gas", "Generator")
    network.add_or_replace(generator)
    generator.set_parameter(
        Parameter(attribute="p_max_pu", values=tuple(0.5 for _ in range(TIMESTEP_COUNT))),
        check_capability=False,
    )
    for number in range(LOAD_COUNT):
        load = _build_component(f"load-{number}", "Load")
        network.add_or_replace(load)
        load.set_parameter(
            Parameter(attribute="p_set", values=tuple(LOAD_VALUE for _ in range(TIMESTEP_COUNT))),
            check_capability=False,
        )
    return network


@pytest.fixture()
def networks(tmp_path: Path) -> GitJsonNetworkWarehouse:
    warehouse = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, warehouse).create(ProjectModel(name=KEY.project))
    warehouse.add(_build_network(), "import")
    return warehouse


def _read_figure(networks: NetworkWarehouse) -> dict[str, Any]:
    held = networks.get_record(KEY).metadata[build_figure_key(LOAD_TOTAL.name)]
    parsed: dict[str, Any] = json.loads(str(held))
    return parsed


def _change_the_generator(networks: NetworkWarehouse) -> None:
    """A series save naming the generator's series alone, so the loads' partition is
    carried by blob sha and never extracted."""
    identity = SeriesIdentity("Generator", "gas", "p_max_pu")
    parquet = StoredObject(InMemoryObjectStore(), ObjectKey("upload/a-request/series.parquet"))
    write_series_parquet(parquet, {identity: tuple(0.25 for _ in range(TIMESTEP_COUNT))})
    networks.write_series(KEY, SeriesChange(parquet), "lower the availability")


class TestAFigureOverAPartitionTheSaveCarries:
    def test_the_import_stores_the_whole_number(self, networks: NetworkWarehouse) -> None:
        assert _read_figure(networks)["value"] == pytest.approx(WHOLE_LOAD_TOTAL)

    def test_the_series_save_stores_no_value(self, networks: NetworkWarehouse) -> None:
        _change_the_generator(networks)

        assert _read_figure(networks)["value"] is None

    def test_the_series_save_leaves_it_for_the_filling_job(
        self, networks: NetworkWarehouse
    ) -> None:
        _change_the_generator(networks)

        assert _read_figure(networks)["fillable"] is True
