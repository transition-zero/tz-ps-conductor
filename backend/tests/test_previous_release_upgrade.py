"""A person who already has data takes the next build: everything must still open.

``scripts/seed-with-the-last-release.sh`` installs the last published release and fills a
storage root through its Python API. This branch's code then opens that root and reads
back what the release wrote, for each of the three warehouse kinds. Nothing here
hand-writes the stored shape, so a field added without a default, or a layout no
migration moves, fails here before the build publishes it.

The tests skip unless ``--previous-release`` is given. Only the nightly's
``previous-release`` job passes it, because the download and the install cost minutes.
"""

from __future__ import annotations

import json
import subprocess
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import WarehouseKind
from tz_ps_testing.paths import REPOSITORY

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies, get_persistence
from tz_ps_conductor.series_patch import SeriesItem

pytestmark = pytest.mark.previous_release

_SCRIPT = REPOSITORY / "scripts" / "seed-with-the-last-release.sh"
_SEED_TIMEOUT_SECONDS = 1800.0
_LOG_LINE_LIMIT = 50


@dataclass(frozen=True)
class _Seeded:
    """What the last release left behind, as the manifest it wrote reports it."""

    manifest: dict[str, Any]
    database_url: str | None

    @property
    def project(self) -> str:
        return str(self.manifest["project"])


@pytest.fixture(scope="session")
def previous_release_work(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """One directory for the downloaded wheel and the virtualenv, shared by every kind."""
    return tmp_path_factory.mktemp("previous-release")


@pytest.fixture(scope="session", params=list(WarehouseKind), ids=lambda kind: kind.value)
def seeded_root(request: pytest.FixtureRequest, previous_release_work: Path) -> Iterator[_Seeded]:
    """One root filled by the last release, kept for every test of this module: the
    download, the install and the solve cost minutes, and no test here writes."""
    kind: WarehouseKind = request.param
    database: Iterator[str] | None = None
    url = None
    if kind is WarehouseKind.POSTGRESQL:
        from tz_ps_testing.postgresql import create_test_database

        database = create_test_database(str(request.getfixturevalue("postgresql_server")))
        url = next(database)
    try:
        yield _seed(previous_release_work, kind, url)
    finally:
        if database is not None:
            next(database, None)


@pytest.fixture
def opened_root(seeded_root: _Seeded, monkeypatch: pytest.MonkeyPatch) -> _Seeded:
    """The seeded root, opened by this branch's code. On PostgreSQL the open migrates the
    database the last release migrated and filled, so every read below needs head."""
    storage: dict[str, object] = {
        "root_path": seeded_root.manifest["root"],
        "warehouse_kind": seeded_root.manifest["kind"],
    }
    if seeded_root.database_url is not None:
        storage["warehouse_settings"] = {"url": seeded_root.database_url}
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": storage}))
    clear_dependencies()
    return seeded_root


def _seed(work: Path, kind: WarehouseKind, database_url: str | None) -> _Seeded:
    command = [str(_SCRIPT), "--work", str(work), "--kind", kind.value]
    if database_url is not None:
        command += ["--database-url", database_url]
    subprocess.run(command, check=True, timeout=_SEED_TIMEOUT_SECONDS)
    manifest = json.loads((work / kind.value / "seeded.json").read_text(encoding="utf-8"))
    if "skipped" in manifest:
        pytest.skip(str(manifest["skipped"]))
    return _Seeded(manifest, database_url)


def test_the_project_the_last_release_created_is_listed(opened_root: _Seeded) -> None:
    # Act
    names = [project.name for project in Project.list_projects()]

    # Assert
    assert opened_root.project in names


def test_each_network_the_last_release_wrote_reads_at_its_current_version(
    opened_root: _Seeded,
) -> None:
    # Arrange
    project = Project.get(opened_root.project)

    # Act
    read = {name: project.get_network(name) for name in opened_root.manifest["networks"]}

    # Assert
    assert sorted(read) == sorted(opened_root.manifest["networks"])
    for name, network in read.items():
        assert network.components, name
        assert network.timesteps, name


def test_the_inline_series_reads_back_with_the_values_the_last_release_wrote(
    opened_root: _Seeded,
) -> None:
    # Arrange
    expected = opened_root.manifest["inline_series"]

    # Act
    values = _read_series(opened_root, expected)

    # Assert
    assert values == expected["values"]


def test_a_window_of_a_parquet_series_reads_back_with_the_values_of_that_window(
    opened_root: _Seeded,
) -> None:
    # Arrange
    expected = opened_root.manifest["sliced_series"]

    # Act
    values = _read_series(opened_root, expected, offset=expected["offset"], limit=expected["limit"])

    # Assert
    assert values == expected["values"]


def test_the_run_and_its_solver_log_read_back_from_the_run_store(opened_root: _Seeded) -> None:
    # Arrange
    expected = opened_root.manifest["run"]
    runs = get_persistence().run_store

    # Act
    run = runs.get(expected["run_id"])
    log = runs.read_log(expected["run_id"], limit=_LOG_LINE_LIMIT)

    # Assert
    assert run.run_id == expected["run_id"]
    assert [line.text for line in log.lines][:1] == [expected["first_log_line"]]


def _read_series(
    seeded: _Seeded, expected: dict[str, Any], *, offset: int = 0, limit: int | None = None
) -> list[float]:
    project = Project.get(seeded.project)
    item = SeriesItem(
        url_token=expected["url_token"],
        attribute=expected["attribute"],
        component_name=expected["component_name"],
    )
    read = project.read_series_item(expected["network"], item, offset=offset, limit=limit)
    body = json.loads(b"".join(read.iterate_json()))
    series: list[float] = body["series"][item.url_token][item.attribute][item.component_name]
    return series
