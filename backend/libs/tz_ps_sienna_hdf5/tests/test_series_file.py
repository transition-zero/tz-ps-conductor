from __future__ import annotations

import io
from pathlib import Path
from typing import Any

import h5py
from tz_ps_sienna_hdf5 import ROOT_ATTRIBUTES, series_file, write_series_file

_FIRST = "a" * 64
_SECOND = "b" * 64
_CARRIED = "c" * 64


def _row(uri: str, length: int, resolution: str = "PT1H") -> dict[str, Any]:
    return {"uri": uri, "length": length, "resolution": resolution}


def _build_carried(**datasets: list[float]) -> bytes:
    buffer = io.BytesIO()
    with h5py.File(buffer, "w") as file:
        single = file.create_group("time_series/single")
        for name, values in datasets.items():
            single.create_dataset(name, data=values, dtype="<f8")
    return buffer.getvalue()


def test_rows_of_one_length_and_resolution_share_one_packed_dataset(tmp_path: Path) -> None:
    # Arrange
    rows = [_row(_FIRST, 3), _row(_SECOND, 3), _row(_FIRST, 3), _row(_CARRIED, 2, "PT30M")]
    arrays = {_FIRST: [1.0, 2.0, 3.0], _SECOND: [4.0, 5.0, 6.0], _CARRIED: [7.0, 8.0]}

    # Act
    write_series_file(tmp_path / "system.h5", rows, arrays, b"")

    # Assert
    with h5py.File(tmp_path / "system.h5", "r") as file:
        assert dict(file.attrs) == ROOT_ATTRIBUTES
        assert list(file["time_series/timestamps"]) == []
        single = file["time_series/single"]
        assert sorted(single) == [
            "sts_f64_s_2_PT30M",
            "sts_f64_s_2_PT30M_h",
            "sts_f64_s_3_PT1H",
            "sts_f64_s_3_PT1H_h",
        ]
        assert single["sts_f64_s_3_PT1H"][()].tolist() == [[1.0, 4.0], [2.0, 5.0], [3.0, 6.0]]
        held = [bytes(row).decode("ascii") for row in single["sts_f64_s_3_PT1H_h"][()]]
        assert held == [_FIRST, _SECOND]


def test_a_carried_array_is_copied_unless_a_modelled_series_holds_its_hash(
    tmp_path: Path,
) -> None:
    # Arrange
    carried = _build_carried(**{f"arr_{_CARRIED}": [9.0, 8.0], f"arr_{_FIRST}": [0.0, 0.0]})

    # Act
    write_series_file(tmp_path / "system.h5", [_row(_FIRST, 2)], {_FIRST: [1.0, 2.0]}, carried)

    # Assert
    with h5py.File(tmp_path / "system.h5", "r") as file:
        single = file["time_series/single"]
        assert sorted(single) == [f"arr_{_CARRIED}", "sts_f64_s_2_PT1H", "sts_f64_s_2_PT1H_h"]
        assert single[f"arr_{_CARRIED}"][()].tolist() == [9.0, 8.0]


def test_a_row_with_neither_a_written_nor_a_carried_array_is_missing() -> None:
    # Arrange
    rows = [
        {**_row(_FIRST, 2), "owner_id": 1, "name": "written"},
        {**_row(_CARRIED, 2), "owner_id": 2, "name": "carried"},
        {**_row(_SECOND, 2), "owner_id": 3, "name": "lost"},
    ]
    carried = _build_carried(**{f"arr_{_CARRIED}": [9.0, 8.0]})

    # Act
    missing = series_file.find_missing_arrays(rows, {_FIRST: [1.0, 2.0]}, carried)

    # Assert
    assert missing == [f"owner 3, series lost, array {_SECOND}"]


def test_no_row_is_missing_with_no_carried_file() -> None:
    rows = [{**_row(_FIRST, 2), "owner_id": 1, "name": "written"}]

    assert series_file.find_missing_arrays(rows, {_FIRST: [1.0, 2.0]}, b"") == []
