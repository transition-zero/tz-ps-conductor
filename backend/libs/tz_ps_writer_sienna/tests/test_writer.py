from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import h5py
import pytest
from tz_ps_models import ComponentKey, ComponentModel, NetworkModel, Parameter
from tz_ps_ports import NetworkWriteError
from tz_ps_sienna import ReadSystem, SiennaFramework
from tz_ps_sienna.content_hash import hash_float_array
from tz_ps_writer_sienna import write_sienna_network


def _model_with_a_series(timesteps: tuple[str, ...], value: float = 0.5) -> NetworkModel:
    framework = SiennaFramework()
    model = NetworkModel(name="labels", framework_name="Sienna")
    model.timesteps = timesteps
    bus = framework.build_component({"component_type": "ACBus", "name": "b", "id": 1, "number": 1})
    load = framework.build_component(
        {
            "component_type": "PowerLoad",
            "name": "l",
            "id": 2,
            "bus": "b",
            "series[name=max_active_power]": (value,) * len(timesteps),
        }
    )
    model.set_components([bus, load])
    return model


_TABLES = (
    "supplemental_attributes",
    "supplemental_attribute_associations",
    "plant_associations",
    "combined_cycle_associations",
    "service_associations",
)


def _row(series_type: str, values: tuple[float, ...], **fields: Any) -> dict[str, Any]:
    digest = hash_float_array(values)
    return {
        "association_id": 1 if series_type == "SingleTimeSeries" else 2,
        "owner_id": 2,
        "owner_type": "PowerLoad",
        "owner_category": "Component",
        "time_series_type": series_type,
        "name": "max_active_power",
        "features": {},
        "uri": digest,
        "data_hash": digest,
        "element_type": "f64",
        "element_shape": [],
        "array_shape": [len(values)],
        "time_reference": "zoneless",
        "initial_timestamp": "2030-01-01T00:00:00.000Z",
        "resolution": "PT1H",
        **fields,
    }


_VALUES = (0.25, 0.5, 0.75, 1.0)


def _import_with_a_forecast_view() -> tuple[NetworkModel, ComponentModel]:
    values = _VALUES
    document = {
        "schema_version": "0.2.0",
        "components": {
            "ACBus": [{"id": 1, "name": "b", "available": True, "number": 1}],
            "PowerLoad": [{"id": 2, "name": "l", "available": True, "bus": 1}],
        },
        "time_series_associations": [
            _row("SingleTimeSeries", values, length=4),
            _row("DeterministicSingleTimeSeries", values, horizon="PT2H", interval="PT1H", count=3),
        ],
        "time_series_storage_file": "system.h5",
        **{table: [] for table in _TABLES},
    }
    read = ReadSystem(document, series_values={hash_float_array(values): values})
    model = SiennaFramework().import_network(read)
    load = model.find_component(ComponentKey(name="l", component_type="PowerLoad"))
    assert load is not None
    return model, load


def test_a_forecast_view_of_an_edited_series_is_pointed_at_its_new_array(tmp_path: Path) -> None:
    # Arrange
    model, load = _import_with_a_forecast_view()
    edited = (1.0, 2.0, 3.0, 4.0)
    load.set_parameter(Parameter(attribute="series[name=max_active_power]", values=edited))
    target = tmp_path / "out" / "system.json"
    target.parent.mkdir()

    # Act
    write_sienna_network(model, target)

    # Assert
    rows = json.loads(target.read_text(encoding="utf-8"))["time_series_associations"]
    uris = {row["time_series_type"]: row["uri"] for row in rows}
    assert (
        uris["DeterministicSingleTimeSeries"]
        == uris["SingleTimeSeries"]
        == hash_float_array(edited)
    )
    with h5py.File(target.with_suffix(".h5"), "r") as file:
        held = [bytes(row).decode() for row in file["time_series/single/sts_f64_s_4_PT1H_h"][()]]
    assert held == [hash_float_array(edited)]


def test_a_forecast_view_whose_series_was_removed_refuses_the_write(tmp_path: Path) -> None:
    # Arrange
    model, load = _import_with_a_forecast_view()
    load.remove_parameter("series[name=max_active_power]")
    target = tmp_path / "out" / "system.json"
    target.parent.mkdir()

    # Act
    with pytest.raises(NetworkWriteError) as refused:
        write_sienna_network(model, target)

    # Assert
    assert refused.value.slug == "missing-series-array"
    assert refused.value.path == target
    detail = refused.value.detail
    assert "owner 2" in detail, detail
    assert "max_active_power" in detail, detail
    assert hash_float_array(_VALUES) in detail, detail
    assert list(target.parent.iterdir()) == []


def test_a_series_on_an_axis_with_no_timestamps_refuses_the_write(tmp_path: Path) -> None:
    # Arrange
    model = _model_with_a_series(("t0", "t1"))
    target = tmp_path / "out" / "system.json"
    target.parent.mkdir()

    # Act
    with pytest.raises(NetworkWriteError) as refused:
        write_sienna_network(model, target)

    # Assert
    assert refused.value.slug == "missing-time-axis"
    assert "needs timestamps and a resolution" in refused.value.detail
    assert list(target.parent.iterdir()) == []


def test_an_axis_that_mixes_offsets_refuses_the_write(tmp_path: Path) -> None:
    # Arrange
    timesteps = ("2030-01-01T00:00:00", "2030-01-01T01:00:00", "2030-01-01T02:00:00+00:00")
    model = _model_with_a_series(timesteps)
    target = tmp_path / "out" / "system.json"
    target.parent.mkdir()

    # Act
    with pytest.raises(NetworkWriteError) as refused:
        write_sienna_network(model, target)

    # Assert
    assert refused.value.slug == "irregular-time-axis"
    assert "mixes timestamps with and without an offset" in refused.value.detail
    assert list(target.parent.iterdir()) == []


def test_a_document_path_that_names_its_own_series_file_refuses_the_write(tmp_path: Path) -> None:
    # Arrange
    model = _model_with_a_series(("2030-01-01T00:00:00", "2030-01-01T01:00:00"))
    target = tmp_path / "out" / "system.H5"
    target.parent.mkdir()

    # Act
    with pytest.raises(NetworkWriteError) as refused:
        write_sienna_network(model, target)

    # Assert
    assert refused.value.slug == "unwritable-target"
    assert refused.value.path == target
    assert refused.value.detail == "the document path would name its own series file"
    assert list(target.parent.iterdir()) == []


def test_a_series_on_a_timestamped_axis_is_written(tmp_path: Path) -> None:
    model = _model_with_a_series(("2030-01-01T00:00:00", "2030-01-01T01:00:00"))

    (tmp_path / "out").mkdir()
    write_sienna_network(model, tmp_path / "out" / "system.json")

    assert sorted(path.name for path in (tmp_path / "out").iterdir()) == [
        "system.h5",
        "system.json",
    ]


_HOURS = ("2030-01-01T00:00:00", "2030-01-01T01:00:00")


def _fail_the_document_replace(monkeypatch: pytest.MonkeyPatch) -> None:
    replace = os.replace

    def replace_unless_document(source: Path, target: Path) -> None:
        if Path(target).suffix == ".json":
            raise OSError(28, "No space left on device")
        replace(source, target)

    monkeypatch.setattr(os, "replace", replace_unless_document)


def test_a_failed_overwrite_keeps_the_previous_series_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    target = tmp_path / "out" / "system.json"
    target.parent.mkdir()
    write_sienna_network(_model_with_a_series(_HOURS), target)
    before = {path.name: path.read_bytes() for path in target.parent.iterdir()}
    _fail_the_document_replace(monkeypatch)

    # Act
    with pytest.raises(NetworkWriteError) as refused:
        write_sienna_network(_model_with_a_series(_HOURS, value=0.9), target)

    # Assert
    assert refused.value.slug == "write-failed"
    assert {path.name: path.read_bytes() for path in target.parent.iterdir()} == before


def test_a_failed_write_to_a_new_path_leaves_no_series_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    target = tmp_path / "out" / "system.json"
    target.parent.mkdir()
    _fail_the_document_replace(monkeypatch)

    # Act
    with pytest.raises(NetworkWriteError):
        write_sienna_network(_model_with_a_series(_HOURS), target)

    # Assert
    assert list(target.parent.iterdir()) == []


def test_an_axis_with_an_offset_is_written_from_its_start_in_utc(tmp_path: Path) -> None:
    # Arrange
    model = _model_with_a_series(("2030-01-01T00:00:00+01:00", "2030-01-01T01:00:00+01:00"))
    target = tmp_path / "out" / "system.json"
    target.parent.mkdir()

    # Act
    write_sienna_network(model, target)

    # Assert
    rows = json.loads(target.read_text(encoding="utf-8"))["time_series_associations"]
    assert [row["initial_timestamp"] for row in rows] == ["2029-12-31T23:00:00Z"]
