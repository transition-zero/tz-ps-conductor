from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.import_store import SqliteImportStore
from tz_ps_models import ImportRequest

_REVISION_BEFORE_THE_FORMAT = "0022"


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def test_the_downgrade_removes_the_format_and_keeps_the_imports(database_url: str) -> None:
    # Arrange
    request = ImportRequest(
        project="acme",
        name="iberia",
        framework="PyPSA",
        format="pypsa-netcdf",
        file_name="iberia.nc",
        staged_file="0123.nc",
    )
    import_id = SqliteImportStore(database_url).submit(request).import_id

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_FORMAT)

    # Assert
    columns = inspect(create_engine(database_url)).get_columns("imports")
    assert "format" not in {column["name"] for column in columns}
    with create_engine(database_url).connect() as connection:
        import_ids = connection.execute(text("SELECT import_id FROM imports")).scalars().all()
    assert import_ids == [import_id]
