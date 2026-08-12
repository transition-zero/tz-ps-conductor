"""Where a model file is read from - the only module that knows about otoole.

Published OSeMOSYS models are distributed as a single GNU MathProg datafile
rather than as a folder of CSVs, so that is the entry point for a model obtained
from outside the platform. otoole converts one to CSVs and the ordinary CSV
import runs on those, which keeps one importer rather than two parsers of the
same data.

otoole is confined here, and imported inside the function rather than at module
scope: it pulls in pandas, so the CSV path pays nothing for it, and if the
conversion is ever brought in-house only this module changes.
"""

from __future__ import annotations

import io
import tempfile
from contextlib import redirect_stdout
from pathlib import Path

from tz_ps_osemosys.config import load_config
from tz_ps_osemosys.errors import UnreadableDatafileError
from tz_ps_osemosys.importer import ImportResult, import_folder


def import_csv_folder(csv_dir: str | Path, config_path: str | Path, *, name: str) -> ImportResult:
    """Read a folder of otoole CSVs and its configuration into a network."""
    return import_folder(csv_dir, load_config(config_path), name=name)


def import_datafile(datafile: str | Path, config_path: str | Path, *, name: str) -> ImportResult:
    """Read a GNU MathProg datafile into a network.

    The configuration is loaded, and so validated, *before* otoole converts: a
    parameter this model cannot represent should be reported as that, rather
    than as whatever shape error otoole reaches first while parsing the same
    declaration.
    """
    from otoole import convert

    config = load_config(config_path)
    with tempfile.TemporaryDirectory(prefix="osemosys-datafile-") as workspace:
        csv_dir = Path(workspace) / "csv"
        try:
            # The parser prints the whole model file to stdout when it fails on a
            # truncated record, which for a real model is megabytes of the
            # caller's data into their logs. Captured, and kept only if the
            # conversion actually fails.
            noise = io.StringIO()
            with redirect_stdout(noise):
                convert(str(config_path), "datafile", "csv", str(datafile), str(csv_dir))
        except Exception as exc:
            # The tail only: the parser prints the whole model on failure, and
            # the last of it is where it stopped.
            printed = noise.getvalue()[-2000:].strip()
            detail = f" The parser printed:\n{printed}" if printed else ""
            raise UnreadableDatafileError(
                f"{datafile} could not be read as a GNU MathProg model: {exc}.{detail}"
            ) from exc
        return import_folder(csv_dir, config, name=name)
