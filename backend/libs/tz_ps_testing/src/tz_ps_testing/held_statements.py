from __future__ import annotations

import threading
from collections.abc import Callable
from typing import Any

import pytest


def set_duckdb_refusal_outside_held_statements(
    monkeypatch: pytest.MonkeyPatch, refuse: Callable[..., Any]
) -> None:
    """Calls ``refuse`` for every DuckDB connection but the one a statement over values
    held in memory opens, such as a figure a save works out. That statement reads no
    stored series, so a test that refuses series access still refuses the series reads."""
    # Imported inside the body: this package is a pytest11 plugin and loads for every
    # suite in the workspace, including ones with no duckdb dependency at all.
    import duckdb
    from tz_ps_datawarehouse import held_expressions

    real_connect = duckdb.connect
    real_read = held_expressions.read_rows_aggregate
    inside = threading.local()

    def read_held_rows(*args: Any, **kwargs: Any) -> Any:
        inside.is_held = True
        try:
            return real_read(*args, **kwargs)
        finally:
            inside.is_held = False

    def open_connection(*args: Any, **kwargs: Any) -> Any:
        if getattr(inside, "is_held", False):
            return real_connect(*args, **kwargs)
        return refuse(*args, **kwargs)

    monkeypatch.setattr(held_expressions, "read_rows_aggregate", read_held_rows)
    monkeypatch.setattr(duckdb, "connect", open_connection)
