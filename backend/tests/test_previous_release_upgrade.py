"""A person who already has data takes the next build: everything must still open.

``scripts/seed-with-the-last-release.sh`` installs the last published release and fills a
storage root through its Python API, for each of the three warehouse kinds. The release
writes a manifest of what it left behind, and this branch's code opens that root and
reads it back. Nothing here hand-writes the stored shape, so a field added without a
default, or a layout no migration moves, fails here before the build publishes it.

The tests skip unless ``--previous-release`` is given.
"""

from __future__ import annotations

import importlib.util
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
_SEEDER = REPOSITORY / "scripts" / "seed_previous_release.py"
_SEED_TIMEOUT_SECONDS = 1800.0
_LOG_LINE_LIMIT = 50


def _load_the_seeder() -> Any:
    """The seeder runs under the last release, so its attribute list cannot be imported
    as a package; this build reads the same list from the file rather than repeating it."""
    specification = importlib.util.spec_from_file_location("seed_previous_release", _SEEDER)
    assert specification is not None and specification.loader is not None
    module = importlib.util.module_from_spec(specification)
    specification.loader.exec_module(module)
    return module


_RECORDED_ATTRIBUTES: tuple[str, ...] = _load_the_seeder().RECORDED_ATTRIBUTES


@dataclass(frozen=True)
class _Seeded:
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
    # The download, the install and the solve all run here, so this deadline is much
    # longer than the one `tests/support/waits.py` gives a call to a running server.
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


def test_each_project_the_last_release_wrote_holds_the_networks_it_wrote(
    opened_root: _Seeded,
) -> None:
    # Arrange
    expected = opened_root.manifest["projects"]

    # Act
    read = {project.name: _list_network_names(project) for project in Project.list_projects()}

    # Assert
    assert read == {name: sorted(networks) for name, networks in expected.items()}


def test_each_network_reads_back_with_the_components_the_last_release_wrote(
    opened_root: _Seeded,
) -> None:
    for project_name, networks in opened_root.manifest["projects"].items():
        project = Project.get(project_name)
        for network_name, expected in networks.items():
            # Act
            network = project.get_network(network_name)

            # Assert
            where = f"{project_name}/{network_name}"
            assert list(network.timesteps) == expected["timesteps"], where
            assert _describe_components(network) == expected["components"], where


def test_no_attribute_the_last_release_wrote_reads_back_as_an_extra(
    opened_root: _Seeded,
) -> None:
    """A renamed or deleted attribute still parses: ``ComponentModel`` allows an extra.
    The value then reads back, but no code of this build knows it."""
    for project_name, networks in opened_root.manifest["projects"].items():
        project = Project.get(project_name)
        for network_name, expected in networks.items():
            network = project.get_network(network_name)
            recorded = {
                (component["component_type"], component["name"]): component["attributes"]
                for component in expected["components"]
            }

            # Act
            extras = {
                (component.component_type, component.name): set(component.model_extra or {})
                & set(recorded[(component.component_type, component.name)])
                for component in network.components
            }

            # Assert
            assert not any(extras.values()), f"{project_name}/{network_name}: {extras}"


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
    view = runs.get_view(expected["run_id"])
    log = runs.read_log(expected["run_id"], limit=_LOG_LINE_LIMIT)

    # Assert
    assert view.run.run_id == expected["run_id"]
    assert view.latest_attempt.status.value == expected["status"]
    assert view.run.objective == pytest.approx(expected["objective"], rel=1e-6)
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


def _list_network_names(project: Project) -> list[str]:
    return sorted(record.key.name for record in project.list_network_records())


def _describe_components(network: Any) -> list[dict[str, Any]]:
    """The shape ``scripts/seed_previous_release.py`` records, read from this build."""
    described = [
        {
            "component_type": component.component_type,
            "name": component.name,
            "attributes": {
                attribute: getattr(component, attribute)
                for attribute in _RECORDED_ATTRIBUTES
                if _is_a_recorded_value(getattr(component, attribute, None))
            },
        }
        for component in network.components
    ]
    return sorted(described, key=lambda one: (one["component_type"], one["name"]))


def _is_a_recorded_value(value: object) -> bool:
    return isinstance(value, (str, int, float)) and not isinstance(value, bool)
