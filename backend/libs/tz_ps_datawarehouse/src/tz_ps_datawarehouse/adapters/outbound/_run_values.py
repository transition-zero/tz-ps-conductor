"""A version's run values: one parquet file in ``RUN_VALUES_COLUMNS``, which the file-backed
warehouses keep beside the version's series and copy across without reading."""

from __future__ import annotations

import shutil
from pathlib import Path

from tz_ps_models import RunValueKind, RunValueName
from tz_ps_ports import ObjectNotFoundError, StoredObject

from tz_ps_datawarehouse.adapters.outbound._series_codec import _open_connection
from tz_ps_datawarehouse.adapters.outbound._sql import encode_sql_literal
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits

RUN_VALUES_FILE = "run_values.parquet"


def copy_run_values(source: StoredObject | Path | None, destination: Path) -> bool:
    """Whether ``source`` held run values, which are then at ``destination``. A handover
    written before run values existed holds no such object, and that is not a fault."""
    if source is None:
        return False
    if isinstance(source, Path):
        if not source.is_file():
            return False
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, destination)
        return True
    try:
        stream = source.open_for_read()
    except ObjectNotFoundError:
        return False
    destination.parent.mkdir(parents=True, exist_ok=True)
    with stream, destination.open("wb") as written:
        shutil.copyfileobj(stream, written)
    return True


def read_run_value_names(path: Path | None, limits: DuckdbLimits) -> list[RunValueName]:
    if path is None or not path.is_file():
        return []
    with _open_connection(limits) as connection:
        rows = connection.execute(
            "SELECT DISTINCT kind, name "
            f"FROM read_parquet({encode_sql_literal(path.as_posix())}) ORDER BY kind, name"
        ).fetchall()
    return [RunValueName(RunValueKind(kind), str(name)) for kind, name in rows]
