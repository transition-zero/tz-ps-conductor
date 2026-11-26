"""Revision 0020 records an import's series file in two nullable columns, so a previous
build can run again once the database is downgraded."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.import_store import SqliteImportStore
from tz_ps_models import ImportRequest

_SERIES_COLUMNS = {"staged_series_file", "series_file_name"}


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _list_import_columns(database_url: str) -> set[str]:
    return {
        column["name"] for column in inspect(create_engine(database_url)).get_columns("imports")
    }


def test_a_series_file_survives_a_round_trip_through_the_store(database_url: str) -> None:
    store = SqliteImportStore(database_url)
    request = ImportRequest(
        project="acme",
        name="baseline",
        framework="sienna",
        file_name="c_sys5.json",
        staged_file="a.nc",
        staged_series_file="b.nc",
        series_file_name="c_sys5.h5",
    )

    submitted = store.submit(request)

    assert store.get(submitted.import_id).request == request


def test_the_downgrade_drops_the_series_file_columns_and_keeps_the_import(
    database_url: str,
) -> None:
    store = SqliteImportStore(database_url)
    request = ImportRequest(
        project="acme", name="baseline", framework="pypsa", file_name="a.nc", staged_file="a.nc"
    )
    submitted = store.submit(request)

    command.downgrade(_configuration(database_url), "0019")

    assert _list_import_columns(database_url).isdisjoint(_SERIES_COLUMNS)
    assert SqliteImportStore(database_url).get(submitted.import_id).request == request
    assert _list_import_columns(database_url) >= _SERIES_COLUMNS
