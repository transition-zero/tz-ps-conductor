"""Sienna system documents and their HDF5 series files, written in InfraStore's layout, as
PowerSystems.jl writes them.

A SingleTimeSeries is a column of a packed dataset ``sts_f64_s_<length>_<resolution>``,
beside a ``_h`` dataset holding each column's content hash. Any other array is a dataset
``arr_<hash>``. A row finds its values by the hash its ``uri`` gives.
"""

from __future__ import annotations

import copy
import hashlib
import json
import struct
from collections.abc import Iterator, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import h5py
import numpy as np
import power_openapi_models
from jsonschema import Draft7Validator

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "sienna"
C_SYS5 = FIXTURES / "c_sys5.json"
SINGLE = "time_series/single"
SINGLE_TIME_SERIES = "SingleTimeSeries"
ROOT_ATTRIBUTES = {
    "compression": "none",
    "data_format_version": "0.19.0",
    "storage_backend": "hdf5",
}
INITIAL = "2024-01-01T00:00:00.000Z"
_DTYPE_TAGS = {np.dtype("float64"): b"f64", np.dtype("int64"): b"i64"}


def hash_array(values: np.ndarray) -> str:
    """InfraStore's content hash: the dtype tag and a NUL, the rank and each dimension as
    little-endian u64, then the elements in little-endian row-major order."""
    digest = hashlib.sha256(_DTYPE_TAGS[values.dtype] + b"\0")
    digest.update(struct.pack("<Q", values.ndim))
    for dimension in values.shape:
        digest.update(struct.pack("<Q", dimension))
    digest.update(np.ascontiguousarray(values, dtype=values.dtype.newbyteorder("<")).tobytes())
    return digest.hexdigest()


@dataclass
class SiennaSystem:
    """A document and the arrays its series rows name, by content hash."""

    document: dict[str, Any]
    arrays: dict[str, np.ndarray] = field(default_factory=dict)

    def list_records(self, component_type: str) -> list[dict[str, Any]]:
        records: list[dict[str, Any]] = self.document["components"].setdefault(component_type, [])
        return records

    def find_record(self, component_type: str, name: str) -> dict[str, Any]:
        return next(r for r in self.list_records(component_type) if r.get("name") == name)

    def list_rows(self, series_type: str = SINGLE_TIME_SERIES) -> list[dict[str, Any]]:
        return [
            row
            for row in self.document["time_series_associations"]
            if row["time_series_type"] == series_type
        ]

    def build_with_new_id(self) -> int:
        held: list[int] = [
            record["id"] for records in self.document["components"].values() for record in records
        ]
        held += [attribute["id"] for attribute in self.document["supplemental_attributes"]]
        return max(held) + 1

    def add_series(
        self,
        owner: Mapping[str, Any],
        owner_type: str,
        name: str,
        values: np.ndarray,
        *,
        resolution: str = "PT1H",
        initial: str = INITIAL,
        series_type: str = SINGLE_TIME_SERIES,
        **fields: Any,
    ) -> dict[str, Any]:
        digest = hash_array(values)
        self.arrays[digest] = values
        association_ids = [r["association_id"] for r in self.document["time_series_associations"]]
        row: dict[str, Any] = {
            "association_id": max(association_ids, default=0) + 1,
            "owner_id": owner["id"],
            "owner_type": owner_type,
            "owner_category": "Component",
            "time_series_type": series_type,
            "name": name,
            "features": {},
            "uri": digest,
            "data_hash": digest,
            "element_type": "f64",
            "element_shape": [],
            "array_shape": list(values.shape),
            "time_reference": "zoneless",
            "initial_timestamp": initial,
            "resolution": resolution,
            **fields,
        }
        if series_type == SINGLE_TIME_SERIES:
            row["length"] = len(values)
        self.document["time_series_associations"].append(row)
        return row

    def write(self, directory: Path, stem: str = "system") -> Path:
        """Writes the document, and its series file when it names one, into
        ``directory``."""
        directory.mkdir(parents=True, exist_ok=True)
        series_file = self.document.get("time_series_storage_file")
        if series_file is not None:
            write_series_file(directory / series_file, self.list_rows(), self.arrays)
        path = directory / f"{stem}.json"
        path.write_text(json.dumps(self.document, indent=2), encoding="utf-8")
        return path


def read_c_sys5() -> SiennaSystem:
    document = json.loads(C_SYS5.read_text(encoding="utf-8"))
    return SiennaSystem(
        document, dict(read_arrays(FIXTURES / document["time_series_storage_file"]))
    )


def read_arrays(path: Path) -> Iterator[tuple[str, np.ndarray]]:
    with h5py.File(path, "r") as file:
        single = file[SINGLE]
        for name in single:
            if name.startswith("sts_") and not name.endswith("_h"):
                data = single[name][()]
                for column, digest in enumerate(single[f"{name}_h"][()]):
                    if digest.any():
                        yield bytes(digest).decode(), data[:, column]
            elif name.startswith("arr_"):
                yield name.removeprefix("arr_"), single[name][()]


def write_series_file(
    path: Path, rows: list[dict[str, Any]], arrays: Mapping[str, np.ndarray]
) -> None:
    packed = {row["uri"] for row in rows if arrays[row["uri"]].ndim == 1}
    pools: dict[tuple[int, str], list[str]] = {}
    for row in rows:
        if row["uri"] in packed and row["uri"] not in pools.get(_pool(row), []):
            pools.setdefault(_pool(row), []).append(row["uri"])
    with h5py.File(path, "w") as file:
        file.attrs.update(ROOT_ATTRIBUTES)
        single = file.create_group(SINGLE)
        file.create_group("time_series/timestamps")
        for (length, resolution), digests in pools.items():
            name = f"sts_f64_s_{length}_{resolution}"
            single.create_dataset(name, data=np.stack([arrays[d] for d in digests], axis=1))
            hashes = np.zeros((len(digests), 64), dtype=np.uint8)
            for column, digest in enumerate(digests):
                hashes[column] = np.frombuffer(digest.encode(), dtype=np.uint8)
            single.create_dataset(f"{name}_h", data=hashes)
        for digest, values in arrays.items():
            if digest not in packed:
                single.create_dataset(f"arr_{digest}", data=values)


def _pool(row: Mapping[str, Any]) -> tuple[int, str]:
    return row["length"], row["resolution"]


def list_schema_errors(document: dict[str, Any]) -> list[str]:
    """Each place ``document`` breaks the strict bundle of its schema version, as
    ``power-openapi-models`` ships it."""
    bundle = (
        Path(power_openapi_models.__file__).parent
        / "bundles"
        / document["schema_version"]
        / "SystemDocument.json"
    )
    validator = Draft7Validator(json.loads(bundle.read_text(encoding="utf-8")))
    return [
        f"{'/'.join(map(str, error.absolute_path))}: {error.message}"
        for error in validator.iter_errors(document)
    ]


def copy_system(system: SiennaSystem) -> SiennaSystem:
    return SiennaSystem(copy.deepcopy(system.document), dict(system.arrays))
