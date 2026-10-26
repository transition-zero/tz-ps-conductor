"""Writing a Sienna network as a system document and, when it holds series, the HDF5 series
file beside it, named after the document. Both are written to temporary names in the
target directory, the series file first, and moved into place with ``os.replace``. A
series file already at the target is moved aside until the document is in place, so a
failure part-way leaves the previous pair, or nothing."""

from __future__ import annotations

import os
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Final

from power_openapi_models.document import SystemDocument, write_document
from tz_ps_models import NetworkModel
from tz_ps_ports import NetworkWriteError
from tz_ps_sienna.build_document import SERIES_FILE, build_document
from tz_ps_sienna.carried import CARRIED_H5
from tz_ps_sienna.preflight import NEEDS_RESOLUTION, find_irregular_gap
from tz_ps_sienna.series_rows import holds_series_without_axis
from tz_ps_sienna_hdf5 import find_missing_arrays, write_series_file

IRREGULAR_TIME_AXIS: Final = "irregular-time-axis"
MISSING_TIME_AXIS: Final = "missing-time-axis"
MISSING_SERIES_ARRAY: Final = "missing-series-array"
UNWRITABLE_TARGET: Final = "unwritable-target"
WRITE_FAILED: Final = "write-failed"


def write_sienna_network(model: NetworkModel, path: Path) -> None:
    if path.suffix.lower() == ".h5":
        raise NetworkWriteError(
            UNWRITABLE_TARGET, path, "the document path would name its own series file"
        )
    series_path = path.with_suffix(".h5")
    for target in (path, series_path):
        _validate_target(target, path)
    gap = find_irregular_gap(model)
    if gap is not None:
        raise NetworkWriteError(IRREGULAR_TIME_AXIS, path, gap)
    if holds_series_without_axis(model):
        raise NetworkWriteError(MISSING_TIME_AXIS, path, NEEDS_RESOLUTION)
    built = build_document(model)
    document = built.document
    carried = model.attachments.get(CARRIED_H5, b"")
    missing = find_missing_arrays(document["time_series_associations"], built.arrays, carried)
    if missing:
        detail = f"no array holds the values of {'; '.join(missing)}"
        raise NetworkWriteError(MISSING_SERIES_ARRAY, path, detail)
    document[SERIES_FILE] = series_path.name if document["time_series_associations"] else None
    validated = SystemDocument.model_validate(document)
    try:
        with (
            _hold_staged_path(path) as staged_document,
            _hold_staged_path(series_path) as staged_series,
        ):
            if document[SERIES_FILE] is not None:
                write_series_file(staged_series, built.modelled_rows, built.arrays, carried)
            write_document(validated, staged_document, schema_version="source")
            if document[SERIES_FILE] is None:
                os.replace(staged_document, path)
            else:
                with _hold_previous_file(series_path):
                    os.replace(staged_series, series_path)
                    os.replace(staged_document, path)
    except OSError as error:
        raise NetworkWriteError(WRITE_FAILED, path, str(error)) from error


def _validate_target(target: Path, path: Path) -> None:
    """``os.replace`` would replace a read-only file in a writable directory, so a file the
    process may not write is refused before anything is written."""
    if target.is_dir():
        reason = f"{target} is a directory"
    elif target.exists() and not os.access(target, os.W_OK):
        reason = f"{target} is read-only"
    elif not os.access(target.parent, os.W_OK | os.X_OK):
        reason = f"the directory {target.parent} cannot be written to"
    else:
        return
    raise NetworkWriteError(UNWRITABLE_TARGET, path, reason)


@contextmanager
def _hold_staged_path(path: Path) -> Iterator[Path]:
    staged = path.with_name(f".{path.name}.{uuid.uuid4().hex}.part")
    try:
        yield staged
    finally:
        staged.unlink(missing_ok=True)


@contextmanager
def _hold_previous_file(path: Path) -> Iterator[None]:
    """A file at ``path`` is moved aside for the block. It is put back if the block fails, and
    deleted if it succeeds. With no file there, a failure removes what the block placed."""
    previous = path.with_name(f".{path.name}.{uuid.uuid4().hex}.previous")
    is_held = path.exists()
    if is_held:
        os.replace(path, previous)
    try:
        yield
    except BaseException:
        if is_held:
            os.replace(previous, path)
        else:
            path.unlink(missing_ok=True)
        raise
    if is_held:
        previous.unlink(missing_ok=True)
