"""The HDF5 series file, in InfraStore's layout (data format 0.19.0).

Every SingleTimeSeries of one element type, shape, length and resolution is a column of a
packed dataset ``sts_<dtype>_<shape>_<length>_<resolution>``. Its companion ``<name>_h``
holds each column's SHA-256 as 64 hex characters, and an all-zero row is a free column.
Any other array is a dataset ``arr_<sha256>``. A series row names its array by that hash.
"""

from __future__ import annotations

import io
from collections.abc import Collection, Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Final, NamedTuple

import h5py
from tz_ps_ports import LoadFailureReason, NetworkLoadError
from tz_ps_reader_support import as_load_failure

SINGLE: Final = "time_series/single"
_STANDALONE: Final = "arr_"
_PACKED: Final = "sts_"
_HASHES: Final = "_h"


class _Array(NamedTuple):
    dataset: h5py.Dataset
    column: int | None

    def read(self) -> Any:
        return self.dataset[()] if self.column is None else self.dataset[:, self.column]


class SeriesArrays(NamedTuple):
    values: dict[str, tuple[float, ...]]
    carried: bytes


def read_series_file(
    path: Path, modelled: Collection[str], carried: Collection[str]
) -> SeriesArrays:
    """The values of each ``modelled`` array, and an HDF5 file holding each ``carried``
    array, every one named by its hash."""
    with _open(path) as file:
        _validate_links(file)
        arrays = dict(_iterate_arrays(file))
        values = {
            digest: tuple(_get_array(arrays, digest, path).read().tolist()) for digest in modelled
        }
        held = {digest: _get_array(arrays, digest, path) for digest in carried}
        return SeriesArrays(values, _write_carried(file, held))


@contextmanager
def _open(path: Path) -> Iterator[h5py.File]:
    try:
        file = h5py.File(path, "r")
    except OSError as error:
        reason, detail = as_load_failure(error)
        raise NetworkLoadError(reason, detail or f"{path} is not an HDF5 file") from error
    with file:
        yield file


def _validate_links(file: h5py.File) -> None:
    """Refuses a link or a dataset that reads another file, before any dataset is read.
    Only hard links are walked; a soft link names a place in this file, which the walk
    reaches by its hard link."""
    pending: list[tuple[str, h5py.Group]] = [("", file)]
    visited: list[h5py.Group] = []
    while pending:
        prefix, group = pending.pop()
        if any(group == seen for seen in visited):
            continue
        visited.append(group)
        for name in group:
            place = prefix + name
            link = group.get(name, getlink=True)
            if isinstance(link, h5py.ExternalLink):
                raise _build_link_refusal(f"{place} is an external link to {link.filename}")
            if not isinstance(link, h5py.HardLink):
                continue
            held = group[name]
            if isinstance(held, h5py.Group):
                pending.append((place + "/", held))
            elif isinstance(held, h5py.Dataset) and (held.is_virtual or held.external):
                raise _build_link_refusal(f"{place} is a dataset whose values are in another file")


def _build_link_refusal(detail: str) -> NetworkLoadError:
    return NetworkLoadError(
        LoadFailureReason.UNREADABLE_CONTENT,
        f"the series file points at other files, which an import does not read: {detail}",
    )


def _iterate_arrays(file: h5py.File) -> Iterator[tuple[str, _Array]]:
    single = file.get(SINGLE)
    if not isinstance(single, h5py.Group):
        return
    for name in single:
        # None for a soft link that names nothing.
        held = single.get(name)
        if not isinstance(held, h5py.Dataset):
            continue
        if name.startswith(_STANDALONE):
            yield name.removeprefix(_STANDALONE), _Array(held, None)
        elif name.startswith(_PACKED) and not name.endswith(_HASHES):
            for column, digest in enumerate(single[name + _HASHES][()]):
                if digest.any():
                    yield bytes(digest).decode("ascii"), _Array(held, column)


def _get_array(arrays: Mapping[str, _Array], digest: str, path: Path) -> _Array:
    found = arrays.get(digest)
    if found is None:
        raise NetworkLoadError(
            LoadFailureReason.UNREADABLE_CONTENT,
            f"the series file {path.name} holds no array {digest}, which a series row names",
        )
    return found


def _write_carried(source: h5py.File, arrays: Mapping[str, _Array]) -> bytes:
    """Each carried array as ``arr_<hash>``. A standalone dataset is copied, so its bytes,
    and so its hash, are unchanged."""
    if not arrays:
        return b""
    buffer = io.BytesIO()
    with h5py.File(buffer, "w") as target:
        for key, value in source.attrs.items():
            target.attrs[key] = value
        group = target.create_group(SINGLE)
        for digest, array in sorted(arrays.items()):
            if array.column is None:
                source.copy(array.dataset, group, name=_STANDALONE + digest)
            else:
                group.create_dataset(_STANDALONE + digest, data=array.read())
    return buffer.getvalue()
