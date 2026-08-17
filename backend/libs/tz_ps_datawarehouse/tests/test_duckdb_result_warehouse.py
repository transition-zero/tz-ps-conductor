"""DuckDbResultWarehouse specifics: what is on disk, and what a failed write leaves.

The portable behaviour lives in test_result_warehouse_contract.py.
"""

from __future__ import annotations

from pathlib import Path

import duckdb
import pytest
from tz_ps_datawarehouse import ResultParameterQuery, RunRequest
from tz_ps_datawarehouse.adapters.outbound import duckdb_result_warehouse
from tz_ps_datawarehouse.adapters.outbound.duckdb_result_warehouse import DuckDbResultWarehouse
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_models import OBJECTIVE, ComponentKey, Parameter, RunAttribute, RunId, RunResult

RUN = RunId("run-1")
GAS = ComponentKey(name="gas", component_type="Generator")


def _results() -> RunResult:
    return RunResult(
        framework_name="pypsa",
        timesteps=("now", "later"),
        attributes=(RunAttribute(name=OBJECTIVE, value=1500.0),),
        result_parameters={GAS: (Parameter(attribute="p", values=(30.0, 20.0)),)},
    )


@pytest.fixture
def root(tmp_path: Path) -> Path:
    return tmp_path / "results"


def test_a_run_s_results_are_three_parquet_files(root: Path) -> None:
    DuckDbResultWarehouse(root).put(RUN, _results())

    assert sorted(each.name for each in (root / RUN).iterdir()) == [
        "attributes.parquet",
        "meta.parquet",
        "parameters.parquet",
    ]


def test_a_series_is_one_row_per_value(root: Path) -> None:
    """One row per number is what makes the timestep window a predicate DuckDB pushes
    into the parquet reader."""
    DuckDbResultWarehouse(root).put(RUN, _results())

    with duckdb.connect() as connection:
        rows = connection.execute(
            f"SELECT timestep_index, value FROM read_parquet("
            f"'{(root / RUN / 'parameters.parquet').as_posix()}') ORDER BY timestep_index"
        ).fetchall()
    assert rows == [(0, 30.0), (1, 20.0)]


def test_reading_one_attribute_reads_no_series(root: Path) -> None:
    """Deleting the parameters file is what proves it: the attribute still answers."""
    warehouse = DuckDbResultWarehouse(root)
    warehouse.put(RUN, _results())
    (root / RUN / "parameters.parquet").unlink()

    assert warehouse.attribute(RUN, OBJECTIVE) == 1500.0


def test_reading_the_timesteps_reads_no_series(root: Path) -> None:
    warehouse = DuckDbResultWarehouse(root)
    warehouse.put(RUN, _results())
    (root / RUN / "parameters.parquet").unlink()

    assert warehouse.timesteps(RUN) == ("now", "later")


@pytest.fixture
def failing_write(monkeypatch: pytest.MonkeyPatch) -> None:
    def _explode(*args: object, **kwargs: object) -> None:
        raise OSError("the disk filled up")

    monkeypatch.setattr(duckdb_result_warehouse, "_copy_out", _explode)


@pytest.mark.usefixtures("failing_write")
def test_a_write_that_fails_partway_stores_nothing(root: Path) -> None:
    """A half-stored run would report an objective against a missing series."""
    warehouse = DuckDbResultWarehouse(root)

    with pytest.raises(OSError):
        warehouse.put(RUN, _results())

    assert not warehouse.exists(RUN)


@pytest.mark.usefixtures("failing_write")
def test_a_write_that_fails_partway_leaves_no_staging_directory(root: Path) -> None:
    with pytest.raises(OSError):
        DuckDbResultWarehouse(root).put(RUN, _results())

    assert list(root.iterdir()) == []


def test_results_survive_a_fresh_warehouse_over_the_same_root(root: Path) -> None:
    """What a restarted process sees: the files are the state, not anything in memory."""
    DuckDbResultWarehouse(root).put(RUN, _results())

    assert DuckDbResultWarehouse(root).get(RUN) == _results()


def test_the_run_a_solve_recorded_finds_its_results(root: Path, database_url: str) -> None:
    """The run id is the only key, so nothing has to be threaded between the two."""
    run_id = SqliteRunStore(database_url).create(RunRequest()).run_id
    warehouse = DuckDbResultWarehouse(root)
    warehouse.put(run_id, _results())

    query = ResultParameterQuery(run_id=run_id, attribute="p")
    assert warehouse.result_parameters(query)[GAS][0].values == (30.0, 20.0)
