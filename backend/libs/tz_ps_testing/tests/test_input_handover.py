from __future__ import annotations

import json

import duckdb
import pytest
import tz_ps_models.framework as framework_registry
from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem
from tz_ps_models import NetworkModel, ObjectKey
from tz_ps_models.framework import UnsupportedFramework
from tz_ps_ports import NetworkHandover
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.input_handover import write_input_handover


def test_every_series_leaves_the_document_for_the_parquet(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setitem(framework_registry._frameworks, "stub", UnsupportedFramework("stub"))
    model = NetworkModel.model_validate(
        {
            "name": "n",
            "framework_name": "stub",
            "timesteps": ["a", "b"],
            "components": [{"component_type": "Load", "name": "l", "p_set": [1.0, 2.5]}],
            "parameters": [
                {
                    "component_type": "Load",
                    "component_name": "l",
                    "attribute": "q",
                    "value_kind": "constant",
                    "values": [5.0],
                }
            ],
        }
    )
    handover = NetworkHandover(
        InMemoryObjectStore(), topology=ObjectKey("t.json"), series=ObjectKey("s.parquet")
    )

    # Act
    write_input_handover(handover, model)

    # Assert
    with handover.open_topology_for_read() as stream:
        document = json.loads(stream.read().decode("utf-8"))
    assert [parameter["attribute"] for parameter in document["parameters"]] == ["q"]
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=handover.series))
        rows = connection.execute(
            "SELECT component_type, component_name, attribute, timestep_index, value "
            f"FROM read_parquet('{SERIES_URL}') ORDER BY timestep_index"
        ).fetchall()
    assert rows == [("Load", "l", "p_set", 0, 1.0), ("Load", "l", "p_set", 1, 2.5)]
