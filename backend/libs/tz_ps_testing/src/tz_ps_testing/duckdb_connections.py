from __future__ import annotations

from typing import Any

import duckdb
import pytest


def set_connection_recorder(monkeypatch: pytest.MonkeyPatch, opened: list[object]) -> None:
    """Appends to ``opened`` each DuckDB connection the process opens from this call on."""
    real_connect = duckdb.connect

    def open_and_record(*args: Any, **kwargs: Any) -> Any:
        connection = real_connect(*args, **kwargs)
        opened.append(connection)
        return connection

    monkeypatch.setattr(duckdb, "connect", open_and_record)
