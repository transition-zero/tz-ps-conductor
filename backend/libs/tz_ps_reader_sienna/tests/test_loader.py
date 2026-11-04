from __future__ import annotations

import io
import json
import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

import h5py
import pytest
from tz_ps_ports import LoadFailureReason, NetworkLoadError
from tz_ps_reader_sienna import load_sienna_system
from tz_ps_testing.paths import BACKEND

FIXTURES = BACKEND / "tests" / "fixtures" / "sienna"

Edit = Callable[[dict[str, Any]], None]


def _write_c_sys5(directory: Path, edit: Edit) -> Path:
    document = json.loads((FIXTURES / "c_sys5.json").read_text(encoding="utf-8"))
    edit(document)
    shutil.copy(FIXTURES / "c_sys5.h5", directory / "c_sys5.h5")
    path = directory / "c_sys5.json"
    path.write_text(json.dumps(document), encoding="utf-8")
    return path


def _set_first_row(**fields: Any) -> Edit:
    def edit(document: dict[str, Any]) -> None:
        document["time_series_associations"][0].update(fields)

    return edit


def _refuse(path: Path) -> NetworkLoadError:
    with pytest.raises(NetworkLoadError) as refused:
        load_sienna_system(path)
    assert refused.value.reason is LoadFailureReason.UNREADABLE_CONTENT
    return refused.value


def test_a_calendar_resolution_refuses_the_import(tmp_path: Path) -> None:
    edit = _set_first_row(resolution="P1M")
    for row_index in (1, 2):
        edit = _chain(edit, row_index, resolution="P1M")

    refusal = _refuse(_write_c_sys5(tmp_path, edit))

    assert str(refusal).startswith("unsupported-resolution:"), refusal
    assert "'P1M'" in str(refusal) and "max_active_power" in str(refusal)


@pytest.mark.parametrize("series", ["max active power", "max[1]", "a,b", "a=b"])
def test_a_series_name_that_breaks_the_label_rule_refuses_the_import(
    tmp_path: Path, series: str
) -> None:
    refusal = _refuse(_write_c_sys5(tmp_path, _set_first_row(name=series)))

    assert repr(series) in str(refusal), refusal


def test_two_series_of_one_name_on_one_component_refuse_the_import(tmp_path: Path) -> None:
    def edit(document: dict[str, Any]) -> None:
        rows = document["time_series_associations"]
        second = {**rows[0], "association_id": 99, "features": {"scenario": "high"}}
        rows.append(second)

    refusal = _refuse(_write_c_sys5(tmp_path, edit))

    assert "'max_active_power'" in str(refusal) and "Bus2" in str(refusal), refusal


def test_a_series_whose_array_the_file_lacks_refuses_the_import(tmp_path: Path) -> None:
    missing = "0" * 64

    refusal = _refuse(_write_c_sys5(tmp_path, _set_first_row(uri=missing, data_hash=missing)))

    assert missing in str(refusal) and "c_sys5.h5" in str(refusal), refusal


def _share_the_first_array_with_a_carried_load(document: dict[str, Any]) -> None:
    load = {"id": 99, "name": "standard-1", "available": True, "bus": 1}
    document["components"].setdefault("StandardLoad", []).append(load)
    rows = document["time_series_associations"]
    shared = {**rows[0], "association_id": 99, "owner_id": 99, "owner_type": "StandardLoad"}
    rows.append(shared)


def _read_carried_digests(carried: bytes) -> set[str]:
    if not carried:
        return set()
    with h5py.File(io.BytesIO(carried), "r") as file:
        return {name.removeprefix("arr_") for name in file["time_series/single"]}


def test_a_carried_series_that_shares_a_modelled_array_keeps_it(tmp_path: Path) -> None:
    # Arrange
    path = _write_c_sys5(tmp_path, _share_the_first_array_with_a_carried_load)
    shared = json.loads(path.read_text(encoding="utf-8"))["time_series_associations"][0]["uri"]

    # Act
    read = load_sienna_system(path)

    # Assert
    assert shared in read.series_values
    assert shared in _read_carried_digests(read.carried_series)


def _chain(first: Edit, row_index: int, **fields: Any) -> Edit:
    def edit(document: dict[str, Any]) -> None:
        first(document)
        document["time_series_associations"][row_index].update(fields)

    return edit
