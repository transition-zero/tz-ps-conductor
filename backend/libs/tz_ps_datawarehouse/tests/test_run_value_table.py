from __future__ import annotations

from pathlib import Path
from typing import Any

import duckdb
import pytest
from tz_ps_datawarehouse.adapters.outbound import _run_values
from tz_ps_datawarehouse.adapters.outbound._run_values import read_run_value_table
from tz_ps_datawarehouse.adapters.outbound._series_codec import _open_connection
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import RunValueGroup, RunValuesQuery


class _WatchedConnection:
    def __init__(self, connection: duckdb.DuckDBPyConnection, statements: list[str]) -> None:
        self._connection = connection
        self._statements = statements

    def __getattr__(self, name: str) -> Any:
        return getattr(self._connection, name)

    def __enter__(self) -> _WatchedConnection:
        return self

    def __exit__(self, *raised: object) -> None:
        self._connection.close()

    def execute(self, statement: str, *arguments: Any) -> Any:
        self._statements.append(statement)
        return self._connection.execute(statement, *arguments)

    def executemany(self, statement: str, *arguments: Any) -> Any:
        self._statements.append(statement)
        return self._connection.executemany(statement, *arguments)


def test_the_components_reach_duckdb_in_one_statement(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    held = tmp_path / "run_values.parquet"
    with duckdb.connect() as connection:
        connection.execute(
            "COPY (SELECT * FROM (VALUES "
            "('measure', 'supply', 'Generator', 'gas', NULL, NULL::INTEGER, 5.0), "
            "('measure', 'supply', 'Generator', 'ccgt', NULL, NULL, 3.0), "
            "('measure', 'supply', 'Generator', 'wind', NULL, NULL, 2.0)) "
            "AS held(kind, name, component_type, component_name, bus, timestep_index, value)) "
            f"TO '{held.as_posix()}' (FORMAT PARQUET)"
        )
    document = {
        "components": [
            {"component_type": "Generator", "name": "gas", "carrier": "gas"},
            {"component_type": "Generator", "name": "ccgt", "carrier": "gas"},
            {"component_type": "Generator", "name": "wind", "carrier": "wind"},
        ]
    }
    statements: list[str] = []
    monkeypatch.setattr(
        _run_values,
        "_open_connection",
        lambda limits: _WatchedConnection(_open_connection(limits), statements),
    )

    # Act
    table = read_run_value_table(
        held,
        document,
        RunValuesQuery(group_by=("carrier",)),
        DuckdbLimits.build_default(tmp_path),
    )

    # Assert
    assert table.groups == (
        RunValueGroup("supply", ("gas",), 8.0, None),
        RunValueGroup("supply", ("wind",), 2.0, None),
    )
    built = [
        statement
        for statement in statements
        if statement.upper().startswith(("CREATE TABLE COMPONENTS", "INSERT INTO COMPONENTS"))
    ]
    assert len(built) == 1
