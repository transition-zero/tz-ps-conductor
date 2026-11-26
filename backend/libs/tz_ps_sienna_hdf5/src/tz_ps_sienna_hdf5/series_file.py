"""The HDF5 series file, in InfraStore's layout (data format 0.19.0), which the reader reads.

Every modelled SingleTimeSeries of one length and resolution is a column of a packed
dataset ``sts_f64_s_<length>_<resolution>``, beside ``<name>_h`` holding each column's
content hash as 64 hex characters. A carried array is copied byte for byte from
``sienna/carried.h5``, where it is a dataset ``arr_<hash>``, so its hash is unchanged.
"""

from __future__ import annotations

import io
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, Final

import h5py

SINGLE: Final = "time_series/single"
TIMESTAMPS: Final = "time_series/timestamps"
_STANDALONE: Final = "arr_"
# PowerSystems.jl refuses a file without storage_backend; catalog_generation is left out,
# because it names the catalog of the file it was read from.
ROOT_ATTRIBUTES: Final = {
    "compression": "none",
    "data_format_version": "0.19.0",
    "storage_backend": "hdf5",
}


def write_series_file(
    path: Path,
    rows: Sequence[Mapping[str, Any]],
    arrays: Mapping[str, Sequence[float]],
    carried: bytes,
) -> None:
    """``rows`` are the modelled rows, whose ``uri`` names their values in ``arrays``."""
    with h5py.File(path, "w") as file:
        file.attrs.update(ROOT_ATTRIBUTES)
        single = file.create_group(SINGLE)
        file.create_group(TIMESTAMPS)
        for (length, resolution), digests in _build_pools(rows).items():
            _write_pool(single, f"sts_f64_s_{length}_{resolution}", digests, arrays)
        if carried:
            _copy_carried(carried, single, frozenset(arrays))


def find_missing_arrays(
    rows: Sequence[Mapping[str, Any]],
    arrays: Mapping[str, Sequence[float]],
    carried: bytes,
) -> list[str]:
    """Each row whose ``uri`` is neither in ``arrays`` nor a carried ``arr_<uri>``, described."""
    held = set(arrays) | _list_carried_hashes(carried)
    return [
        f"owner {row['owner_id']}, series {row['name']}, array {row['uri']}"
        for row in rows
        if row["uri"] not in held
    ]


def _list_carried_hashes(carried: bytes) -> set[str]:
    if not carried:
        return set()
    with h5py.File(io.BytesIO(carried), "r") as source:
        held = source.get(SINGLE)
        if not isinstance(held, h5py.Group):
            return set()
        return {name.removeprefix(_STANDALONE) for name in held if name.startswith(_STANDALONE)}


def _build_pools(rows: Sequence[Mapping[str, Any]]) -> dict[tuple[int, str], list[str]]:
    pools: dict[tuple[int, str], list[str]] = {}
    for row in rows:
        held = pools.setdefault((int(row["length"]), str(row["resolution"])), [])
        if row["uri"] not in held:
            held.append(str(row["uri"]))
    return pools


def _write_pool(
    group: h5py.Group, name: str, digests: Sequence[str], arrays: Mapping[str, Sequence[float]]
) -> None:
    columns = [arrays[digest] for digest in digests]
    group.create_dataset(
        name, data=[list(step) for step in zip(*columns, strict=True)], dtype="<f8"
    )
    hashes = [list(digest.encode("ascii")) for digest in digests]
    group.create_dataset(f"{name}_h", data=hashes, dtype="u1")


def _copy_carried(carried: bytes, target: h5py.Group, written: frozenset[str]) -> None:
    with h5py.File(io.BytesIO(carried), "r") as source:
        held = source.get(SINGLE)
        if not isinstance(held, h5py.Group):
            return
        for name in held:
            if name.removeprefix(_STANDALONE) not in written:
                source.copy(held[name], target, name=name)
