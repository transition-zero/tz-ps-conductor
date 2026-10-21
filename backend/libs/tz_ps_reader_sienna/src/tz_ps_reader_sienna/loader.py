from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
from typing import Any, Final

from tz_ps_ports import LoadFailureReason, NetworkLoadError
from tz_ps_sienna import ReadSystem
from tz_ps_sienna.series import TIME_SERIES_ASSOCIATIONS, list_modelled_series_rows

from tz_ps_reader_sienna._document import find_series_file_name, load_document
from tz_ps_reader_sienna._series_file import read_series_file


class SiennaFileLoader:
    def __call__(self, path: Path | str) -> ReadSystem:
        document = Path(path)
        raw = load_document(document)
        expected = find_series_file_name(raw)
        if expected is None:
            return _read_system(raw, None)
        series_file = document.parent / expected
        if not series_file.is_file():
            raise NetworkLoadError(
                LoadFailureReason.FILE_NOT_FOUND,
                f"missing-series-file: the document names the series file {expected!r}, "
                "which is not beside it",
            )
        return _read_system(raw, series_file)


load_sienna_system: Final = SiennaFileLoader()


def _read_system(raw: Mapping[str, Any], series_file: Path | None) -> ReadSystem:
    if series_file is None:
        return ReadSystem(raw)
    modelled = {str(row["uri"]) for row in list_modelled_series_rows(raw)}
    carried = {
        str(uri)
        for row in raw.get(TIME_SERIES_ASSOCIATIONS, ())
        for uri in (row.get("uri"), row.get("timestamps_uri"))
        if uri is not None
    } - modelled
    arrays = read_series_file(series_file, modelled, carried)
    return ReadSystem(raw, arrays.carried, arrays.values)
