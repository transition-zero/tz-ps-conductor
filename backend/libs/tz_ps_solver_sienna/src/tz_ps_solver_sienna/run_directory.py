"""The run directory: what the launcher gives the runtime, and where the runtime writes its
results and working files. It holds the whole document, so only its owner may read it, and
it is removed when the attempt ends, whatever the outcome."""

from __future__ import annotations

import json
import shutil
import tempfile
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Final

from tz_ps_models import FailureReason, NetworkModel
from tz_ps_ports import SolveError
from tz_ps_sienna.build_document import SERIES_FILE, build_document
from tz_ps_sienna_hdf5 import write_series_file

from tz_ps_solver_sienna.parameters import RunParameters

RUNS_DIRECTORY: Final = "sienna-runs"
SYSTEM_DOCUMENT: Final = "system.json"
SERIES_FILE_NAME: Final = "system.h5"
PARAMS: Final = "params.json"
_OWNER_ONLY: Final = 0o700


@contextmanager
def open_run_directory(spill_directory: Path | None) -> Iterator[Path]:
    """With no spill directory, the run directory goes under the system temp directory."""
    base = spill_directory or Path(tempfile.gettempdir()) / "tz-ps-composer"
    directory = base / RUNS_DIRECTORY / uuid.uuid4().hex
    try:
        directory.mkdir(parents=True, mode=_OWNER_ONLY)
        # The umask can only narrow mkdir's mode, so this states it whatever the umask.
        directory.chmod(_OWNER_ONLY)
    except OSError as error:
        raise _build_unwritable(base, error) from error
    try:
        yield directory
    finally:
        shutil.rmtree(directory, ignore_errors=True)


def write_inputs(directory: Path, model: NetworkModel, parameters: RunParameters) -> None:
    """The document holds the modelled components alone: carried data never reaches the
    runtime."""
    built = build_document(model, include_carried=False)
    document = built.document
    try:
        if document["time_series_associations"]:
            write_series_file(directory / SERIES_FILE_NAME, built.modelled_rows, built.arrays, b"")
            document[SERIES_FILE] = SERIES_FILE_NAME
        (directory / SYSTEM_DOCUMENT).write_text(json.dumps(document), encoding="utf-8")
        (directory / PARAMS).write_text(json.dumps(parameters.build_document()), encoding="utf-8")
    except OSError as error:
        raise _build_unwritable(directory, error) from error


def _build_unwritable(directory: Path, error: OSError) -> SolveError:
    return SolveError(
        FailureReason.SOLVER_ERROR,
        f"could not write the Sienna run directory in {directory}: {error}",
    )
