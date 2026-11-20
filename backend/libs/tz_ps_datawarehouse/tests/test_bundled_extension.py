import shutil
from collections.abc import Iterator
from pathlib import Path

import duckdb
import pytest
from tz_ps_datawarehouse.adapters.outbound.postgresql.bundled_extension import load_postgres

# Any download from here fails, so a test that passes downloaded nothing.
_UNREACHABLE_REPOSITORY = "http://127.0.0.1:9"


@pytest.fixture
def offline_connection() -> Iterator[duckdb.DuckDBPyConnection]:
    with duckdb.connect(
        config={"custom_extension_repository": _UNREACHABLE_REPOSITORY}
    ) as connection:
        yield connection


def _build_bundle(folder: Path) -> Path:
    """The home's ``~/.duckdb`` is one folder for each test process, so the download is
    once a process."""
    with duckdb.connect() as connection:
        connection.execute("INSTALL postgres")
    shutil.copytree(Path.home() / ".duckdb" / "extensions", folder)
    return folder


def test_a_bundled_extension_loads_from_the_bundle_with_no_download(
    tmp_path: Path, offline_connection: duckdb.DuckDBPyConnection
) -> None:
    # Arrange
    bundled = _build_bundle(tmp_path / "duckdb-extensions")

    # Act
    load_postgres(offline_connection, bundled)

    # Assert
    row = offline_connection.execute(
        "SELECT loaded, install_path FROM duckdb_extensions() "
        "WHERE extension_name = 'postgres_scanner'"
    ).fetchone()
    assert row is not None
    loaded, install_path = row
    assert loaded
    assert Path(install_path).is_relative_to(bundled)


def test_a_bundle_without_the_extension_fails_rather_than_downloading_it(
    tmp_path: Path, offline_connection: duckdb.DuckDBPyConnection
) -> None:
    # Arrange
    bundled = tmp_path / "duckdb-extensions"
    bundled.mkdir()

    # Act, Assert
    with pytest.raises(duckdb.IOException, match="not found"):
        load_postgres(offline_connection, bundled)
