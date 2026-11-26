from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
import tz_ps_sienna  # noqa: F401  (registers the framework, as discovery would)

from tests.support.sienna_files import read_arrays
from tests.support.sienna_julia import compare_systems
from tz_ps_composer import Network, Project

_MODELLED_TYPES = frozenset(tz_ps_sienna.component_types.URL_TOKENS)
_EDITED_UNIT = "315_STEAM_2"
_EDITED_FUEL_COST = 0.02


@pytest.mark.julia
def test_rts_gmlc_validates_with_no_problem(rts_gmlc_document: Path) -> None:
    network = Network.load_network_file("Sienna", rts_gmlc_document)

    network.validate()


def _read(path: Path) -> dict[str, Any]:
    loaded: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    return loaded


def _list_carried(document: dict[str, Any]) -> dict[str, Any]:
    """The parts the import carries, with each row's start as written by power-openapi-models,
    which writes a timestamp without its milliseconds."""
    modelled = {
        record["id"]
        for component_type, records in document["components"].items()
        if component_type in _MODELLED_TYPES
        for record in records
    }
    rows = [
        {**row, "initial_timestamp": row["initial_timestamp"].replace(".000Z", "Z")}
        for row in document["time_series_associations"]
        if row["time_series_type"] != "SingleTimeSeries" or row["owner_id"] not in modelled
    ]
    return {
        "components": {
            component_type: sorted(records, key=lambda record: record["id"])
            for component_type, records in document["components"].items()
            if component_type not in _MODELLED_TYPES
        },
        "rows": sorted(rows, key=lambda row: row["association_id"]),
        **{
            key: value
            for key, value in document.items()
            if key not in ("components", "time_series_associations", "time_series_storage_file")
        },
    }


def _read_carried_arrays(document: dict[str, Any], directory: Path) -> dict[str, bytes]:
    arrays = dict(read_arrays(directory / document["time_series_storage_file"]))
    return {row["uri"]: arrays[row["uri"]].tobytes() for row in _list_carried(document)["rows"]}


@pytest.mark.julia
def test_rts_gmlc_round_trips_with_its_carried_data_unchanged(
    rts_gmlc_document: Path, tmp_path: Path
) -> None:
    # Arrange
    Project.create("rts")
    network = Network.load_network_file("Sienna", rts_gmlc_document, name="rts-gmlc")
    network.project_name = "rts"
    network.save(title="import")
    unit = network.find_component("ThermalStandard", _EDITED_UNIT)
    assert unit is not None
    cost = json.loads(str(unit.metadata["operation_cost"]))
    cost["variable_operation_cost"]["fuel_cost"] = _EDITED_FUEL_COST
    network.update_component(
        "ThermalStandard", _EDITED_UNIT, set={"operation_cost": json.dumps(cost)}
    )
    network.save(title="edit the fuel cost")
    target = tmp_path / "written" / "rts_gmlc.json"
    target.parent.mkdir()

    # Act
    network.write_network_file(target)

    # Assert
    assert compare_systems(rts_gmlc_document, target) == [
        f"attributes ThermalStandard {_EDITED_UNIT}"
    ]
    source, written = _read(rts_gmlc_document), _read(target)
    assert _list_carried(written) == _list_carried(source)
    assert _read_carried_arrays(written, target.parent) == _read_carried_arrays(
        source, rts_gmlc_document.parent
    )
    (record,) = [r for r in written["components"]["ThermalStandard"] if r["name"] == _EDITED_UNIT]
    assert record["operation_cost"]["variable_operation_cost"]["fuel_cost"] == _EDITED_FUEL_COST
